import type {
  PhysicalCatalogEntry,
  CreatePhysicalModuleInput,
  PhysicalHardwareApplyInput,
  PhysicalHardwareApplyResult,
  PhysicalHardwareApplySlotResult,
  PhysicalHardwareDiscoveryPreview,
  PhysicalHardwareDiscoverySlot,
  PhysicalInventory,
} from '@gmj/shared';
import { findAsset } from '../infrastructure/physical/physical-domain';
import {
  discoveryFamilyLabels,
  resolveDiscoveryProfile,
} from '../infrastructure/physical/discovery/discovery-profile';
import {
  PhysicalInventoryError,
  type PhysicalModuleBatchResult,
  type PhysicalModuleChange,
} from '../infrastructure/physical/physical-repository';
import {
  readEntityTable,
  type EntityMibWalkClient,
} from '../infrastructure/physical/discovery/entity-mib';
import { buildEntityTree } from '../infrastructure/physical/discovery/entity-tree';
import {
  buildHardwarePreview,
  observeHardware,
  type PersistedSlotModule,
} from '../infrastructure/physical/discovery/hardware-preview';

/**
 * Descoberta física read-only (ENTITY-MIB → chassis/slot/board → PREVIEW) e,
 * na fase C2, aplicação CONTROLADA do preview aprovado.
 *
 * `discover()` continua sem nenhuma escrita: as dependências de leitura
 * (inventário, catálogo, credencial resolvida) são as mesmas. Já `apply()` só
 * existe quando as dependências de escrita são injetadas, exige o `previewId`
 * conferido contra uma nova leitura (guard TOCTOU) e só materializa módulo +
 * portas do template — nunca cabos, mapeamentos ou remoções.
 */
export interface PhysicalHardwareDiscoverySnmpTarget {
  host: string;
  port: number;
  community: string;
}

/** Dependências de escrita usadas exclusivamente pelo APPLY controlado. */
export interface PhysicalHardwareDiscoveryWriteDeps {
  /**
   * Lote ATÔMICO (uma transação): ou todas as mudanças entram, ou nenhuma.
   * O serviço chama isto UMA vez por apply, depois do walk SNMP e da
   * validação do preview — nunca dentro de uma transação.
   */
  applyModuleChanges(
    assetId: string,
    changes: readonly PhysicalModuleChange[],
  ): Promise<PhysicalModuleBatchResult>;
}

export interface PhysicalHardwareDiscoveryDeps {
  loadInventory(): Promise<PhysicalInventory>;
  loadCatalog(): readonly PhysicalCatalogEntry[];
  /** Resolve host/porta/community do Device (sem vazar credencial nos logs). */
  resolveSnmpTarget(deviceId: string): Promise<PhysicalHardwareDiscoverySnmpTarget>;
  walk: EntityMibWalkClient['walk'];
  now?: () => Date;
  /** Sem estas dependências a descoberta continua disponível e o APPLY fica desabilitado. */
  write?: PhysicalHardwareDiscoveryWriteDeps;
}

/** Família atendida pelo perfil de descoberta desta fase. */
export const MA5800_DISCOVERY_CATALOG_PREFIX = 'huawei-ma5800';

export class PhysicalHardwareDiscoveryService {
  constructor(private readonly deps: PhysicalHardwareDiscoveryDeps) {}

  async discover(assetId: string): Promise<PhysicalHardwareDiscoveryPreview> {
    const started = Date.now();
    const inventory = await this.deps.loadInventory();
    const asset = findAsset(inventory, assetId);
    if (!asset) throw new PhysicalInventoryError('Equipamento físico não encontrado', 404);
    if (!asset.deviceId) {
      throw new PhysicalInventoryError(
        'Equipamento sem Device vinculado — a descoberta física usa o SNMP do Device',
        422,
      );
    }
    const catalogKey = asset.template?.catalogKey ?? null;
    const profile = resolveDiscoveryProfile(catalogKey);
    if (!profile) {
      throw new PhysicalInventoryError(
        `Descoberta física ENTITY-MIB não tem perfil para este modelo (${catalogKey ?? 'sem template'}). Famílias atendidas: ${discoveryFamilyLabels()}`,
        422,
      );
    }

    const target = await this.deps.resolveSnmpTarget(asset.deviceId);
    const table = await readEntityTable({ walk: this.deps.walk }, target.host, {
      community: target.community,
      port: target.port,
    });
    if (!table.rows.length) {
      const detail = table.walkStatus.find((status) => !status.ok)?.error ?? 'tabela vazia';
      throw new PhysicalInventoryError(
        `ENTITY-MIB não retornou entidades para ${asset.name} (${detail})`,
        502,
      );
    }

    const tree = buildEntityTree(table.rows);
    const observation = observeHardware(tree, profile);

    const catalogEntry = this.deps.loadCatalog().find((entry) => entry.catalogKey === catalogKey) ?? null;
    const templateSlots = asset.template?.slots ?? [];
    const fallbackSlots = templateSlots.map((slot) => ({
      index: slot.index,
      moduleKeys: slot.moduleKeys,
      role: null,
    }));
    const templateKeyByModuleTemplateId = new Map(
      (asset.template?.modules ?? []).map((module) => [module.id, module.catalogKey ?? null]),
    );
    const persistedSlots = asset.slots.map((slot) => {
      const module = slot.module;
      if (!module) return { index: slot.index, module: null };
      const modulePorts = asset.ports.filter((port) => port.moduleId === module.id);
      const persisted: PersistedSlotModule = {
        moduleId: module.id,
        model: module.model,
        templateKey: module.moduleTemplateId
          ? (templateKeyByModuleTemplateId.get(module.moduleTemplateId) ?? null)
          : null,
        hasCable: modulePorts.some((port) => port.connectionId !== null),
        hasMapping: modulePorts.some((port) => port.mappedInterfaceId !== null),
      };
      return { index: slot.index, module: persisted };
    });

    const preview = buildHardwarePreview({
      assetId,
      deviceId: asset.deviceId,
      discoveredAt: (this.deps.now?.() ?? new Date()).toISOString(),
      durationMs: Date.now() - started,
      observation,
      catalogEntry,
      fallbackSlots,
      persistedSlots,
    });

    const failed = table.walkStatus.filter((status) => !status.ok);
    for (const status of failed) {
      preview.warnings.push(`coluna ${status.field} (${status.column}) falhou no walk: ${status.error}`);
    }
    if (failed.length) {
      preview.warnings.push(`${failed.length} coluna(s) sem dados — preview parcial`);
    }
    return preview;
  }

  /**
   * APPLY controlado do preview aprovado (fase C2).
   *
   * Regras duras:
   * - exige `previewId` e confere contra uma NOVA leitura ENTITY-MIB (guard
   *   contra TOCTOU): divergiu → 409 e nenhuma escrita;
   * - só materializa `ADD` e `REPLACE` sem dependência física (cabo/interface
   *   mapeada). KEEP/EMPTY/UNKNOWN/AMBIGUOUS/INCOMPATIBLE/CONFLICT nunca são
   *   aplicados — inclusive REMOVE, que não existe nesta fase;
   * - cada slot vai para o repositório com `installModule`/`replaceModule`
   *   transacionais (módulo + portas do template juntos). Nenhum cabo,
   *   mapeamento ou interface lógica é criado.
   */
  async apply(assetId: string, input: PhysicalHardwareApplyInput): Promise<PhysicalHardwareApplyResult> {
    const started = Date.now();
    const write = this.deps.write;
    if (!write) {
      throw new PhysicalInventoryError(
        'Aplicação de descoberta física não está habilitada nesta instância',
        501,
      );
    }
    if (!input.previewId) {
      throw new PhysicalInventoryError('previewId é obrigatório para aplicar a descoberta', 422);
    }

    const preview = await this.discover(assetId);
    if (preview.previewId !== input.previewId) {
      throw new PhysicalInventoryError(
        `Preview desatualizado (PREVIEW_STALE): o equipamento ou o inventário mudou desde a descoberta aprovada (${input.previewId.slice(0, 12)}… ≠ ${preview.previewId.slice(0, 12)}…)`,
        409,
      );
    }
    if (!preview.deviceId) {
      throw new PhysicalInventoryError('Equipamento sem Device vinculado', 422);
    }

    const inventory = await this.deps.loadInventory();
    const asset = findAsset(inventory, assetId);
    if (!asset) throw new PhysicalInventoryError('Equipamento físico não encontrado', 404);

    const requested = input.slots ? new Set(input.slots) : null;
    if (requested) {
      const unknown = [...requested].filter(
        (slotNumber) => !preview.slots.some((slot) => slot.slotNumber === slotNumber),
      );
      if (unknown.length) {
        throw new PhysicalInventoryError(
          `Slot(ns) não observado(s) no equipamento: ${unknown.join(', ')}`,
          422,
        );
      }
    }

    const results: PhysicalHardwareApplySlotResult[] = [];
    const plan: Array<{
      slotNumber: number;
      action: 'ADD' | 'REPLACE';
      moduleKey: string;
      templateKey: string;
      change: PhysicalModuleChange;
    }> = [];
    for (const slot of preview.slots) {
      if (requested && (slot.slotNumber === null || !requested.has(slot.slotNumber))) continue;
      const planned = this.planSlot(asset, slot);
      if (planned.kind === 'SKIP') results.push(planned.result);
      else plan.push(planned.entry);
    }

    // Nenhuma mudança: nada a escrever — nenhuma transação é aberta.
    if (!plan.length) {
      return {
        assetId,
        deviceId: preview.deviceId,
        previewId: preview.previewId,
        appliedAt: (this.deps.now?.() ?? new Date()).toISOString(),
        durationMs: Date.now() - started,
        slots: results,
        applied: 0,
        skipped: results.filter((slot) => slot.outcome === 'SKIPPED').length,
        failed: results.filter((slot) => slot.outcome === 'FAILED').length,
      };
    }

    /**
     * LOTE ATÔMICO: uma única transação de banco para todas as mudanças
     * selecionadas. O walk SNMP e toda a validação acima já terminaram — a
     * transação só abre depois que o plano está fechado.
     */
    const batch = await write.applyModuleChanges(
      asset.id,
      plan.map((entry) => entry.change),
    );
    if (!batch.ok) {
      throw new PhysicalInventoryError(
        `Aplicação cancelada e revertida (lote atômico; nada foi gravado): ${batch.reason}. Rode a descoberta novamente.`,
        409,
      );
    }
    if (batch.outcomes.length !== plan.length) {
      // Contrato do repositório: um outcome por mudança, na mesma ordem.
      throw new PhysicalInventoryError(
        'Resposta inconsistente do repositório ao aplicar o lote: nenhum resultado é confiável',
        502,
      );
    }

    for (let index = 0; index < plan.length; index += 1) {
      const entry = plan[index]!;
      const outcome = batch.outcomes[index]!;
      const ports = outcome.module?.ports ?? [];
      results.push({
        slotNumber: entry.slotNumber,
        action: entry.action,
        outcome: 'APPLIED',
        reason:
          entry.action === 'ADD'
            ? `board ${entry.templateKey} instalada no slot ${entry.slotNumber}`
            : `board substituída por ${entry.templateKey} no slot ${entry.slotNumber}`,
        moduleId: outcome.moduleId,
        moduleKey: entry.moduleKey,
        portsCreated: ports.length,
        portNames: ports.map((port) => port.name),
      });
    }

    results.sort((left, right) => (left.slotNumber ?? 0) - (right.slotNumber ?? 0));
    return {
      assetId,
      deviceId: preview.deviceId,
      previewId: preview.previewId,
      appliedAt: (this.deps.now?.() ?? new Date()).toISOString(),
      durationMs: Date.now() - started,
      slots: results,
      applied: results.filter((slot) => slot.outcome === 'APPLIED').length,
      skipped: results.filter((slot) => slot.outcome === 'SKIPPED').length,
      failed: results.filter((slot) => slot.outcome === 'FAILED').length,
    };
  }

  /**
   * Planeja UMA mudança sem escrever nada. Devolve `SKIP` (com o motivo) para
   * tudo que não é aplicável nesta fase — KEEP/EMPTY/UNKNOWN/AMBIGUOUS/
   * INCOMPATIBLE/CONFLICT, slot fora do template, template não sincronizado.
   */
  private planSlot(
    asset: PhysicalInventory['sites'][number]['racks'][number]['assets'][number],
    slot: PhysicalHardwareDiscoverySlot,
  ):
    | { kind: 'SKIP'; result: PhysicalHardwareApplySlotResult }
    | {
        kind: 'PLAN';
        entry: {
          slotNumber: number;
          action: 'ADD' | 'REPLACE';
          moduleKey: string;
          templateKey: string;
          change: PhysicalModuleChange;
        };
      } {
    const base = {
      slotNumber: slot.slotNumber,
      action: slot.action,
      moduleKey: slot.board?.templateKey ?? null,
    };
    const skip = (reason: string): { kind: 'SKIP'; result: PhysicalHardwareApplySlotResult } => ({
      kind: 'SKIP',
      result: { ...base, outcome: 'SKIPPED', reason, moduleId: null, portsCreated: 0, portNames: [] },
    });

    if (slot.slotNumber === null) return skip('slot sem identidade resolvida');
    if (slot.action !== 'ADD' && slot.action !== 'REPLACE') {
      return skip(`ação ${slot.action} não é aplicável nesta fase (${slot.reason})`);
    }
    const templateKey = slot.board?.templateKey ?? null;
    if (!templateKey) return skip(`board sem template determinístico no catálogo (${slot.reason})`);

    const slotRow = asset.slots.find((candidate) => candidate.index === slot.slotNumber);
    if (!slotRow) return skip(`slot ${slot.slotNumber} não existe no inventário deste equipamento`);
    const moduleTemplate = asset.template?.modules.find(
      (candidate) => candidate.catalogKey === templateKey,
    );
    if (!moduleTemplate) {
      return skip(
        `template ${templateKey} ainda não está sincronizado no inventário — rode o bootstrap do catálogo`,
      );
    }

    const moduleInput: CreatePhysicalModuleInput = {
      slotId: slotRow.id,
      moduleTemplateId: moduleTemplate.id,
      name: moduleTemplate.name,
      model: moduleTemplate.model,
      serial: '',
    };
    const entryBase = {
      slotNumber: slot.slotNumber,
      moduleKey: templateKey,
      templateKey,
    };

    if (slot.action === 'ADD') {
      return {
        kind: 'PLAN',
        entry: {
          ...entryBase,
          action: 'ADD',
          change: { kind: 'INSTALL', slotId: slotRow.id, input: moduleInput },
        },
      };
    }

    const persisted = slot.persisted;
    if (!persisted) return skip('REPLACE sem módulo persistido para substituir');
    if (persisted.hasCable || persisted.hasMapping) {
      return skip(
        `módulo instalado tem ${persisted.hasCable ? 'cabo' : 'interface mapeada'} — substituição exige revisão manual`,
      );
    }
    return {
      kind: 'PLAN',
      entry: {
        ...entryBase,
        action: 'REPLACE',
        change: { kind: 'REPLACE', moduleId: persisted.moduleId, input: moduleInput },
      },
    };
  }
}
