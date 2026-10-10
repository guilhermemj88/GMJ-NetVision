import type { PhysicalCatalogEntry, PhysicalHardwareDiscoveryPreview, PhysicalInventory } from '@gmj/shared';
import { findAsset } from '../infrastructure/physical/physical-domain';
import { PhysicalInventoryError } from '../infrastructure/physical/physical-repository';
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
 * Descoberta física read-only (ENTITY-MIB → chassis/slot/board → PREVIEW).
 *
 * Nenhuma escrita: as dependências só expõem leitura (inventário, catálogo,
 * credencial resolvida) e a fase C1 termina em `buildHardwarePreview`. A
 * aplicação (installModule/PhysicalPort) é explicitamente fora de escopo.
 */
export interface PhysicalHardwareDiscoverySnmpTarget {
  host: string;
  port: number;
  community: string;
}

export interface PhysicalHardwareDiscoveryDeps {
  loadInventory(): Promise<PhysicalInventory>;
  loadCatalog(): readonly PhysicalCatalogEntry[];
  /** Resolve host/porta/community do Device (sem vazar credencial nos logs). */
  resolveSnmpTarget(deviceId: string): Promise<PhysicalHardwareDiscoverySnmpTarget>;
  walk: EntityMibWalkClient['walk'];
  now?: () => Date;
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
    if (!catalogKey || !catalogKey.startsWith(MA5800_DISCOVERY_CATALOG_PREFIX)) {
      throw new PhysicalInventoryError(
        `Descoberta física ENTITY-MIB disponível apenas para a família MA5800 (modelo atual: ${catalogKey ?? 'sem template'})`,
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
    const observation = observeHardware(tree);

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
}
