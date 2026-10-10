import type {
  PhysicalCatalogEntry,
  PhysicalHardwareDiscoveryBoard,
  PhysicalHardwareDiscoveryCounts,
  PhysicalHardwareDiscoveryPreview,
  PhysicalHardwareDiscoverySlot,
  PhysicalHardwareDiscoveryStructuralEntity,
  PhysicalHardwarePreviewAction,
} from '@gmj/shared';
import { compareEntityIndex, toEntityInteger } from './entity-mib';
import type { EntityTreeResult, PhysicalEntityNode } from './entity-tree';
import {
  MA5800_DISCOVERY_PROFILE,
  type PhysicalDiscoveryProfile,
} from './discovery-profile';
import { classifyPhysicalEntity } from './ma5800-entity-classification';
import { resolveSlotIdentity } from './ma5800-slot-identity';
import { hardwarePreviewFingerprint } from './preview-identity';
import {
  boardTemplateTokenSources,
  matchBoardTemplate,
  type BoardTemplateMatch,
  type BoardTemplateTokenSource,
} from './board-template-match';

/** Board como o equipamento publicou (nada inferido do catálogo). */
export interface ObservedBoard {
  entityIndex: string;
  name: string;
  modelName: string;
  descr: string;
  isFru: boolean | null;
}

export interface ObservedHardwareSlot {
  containerIndex: string;
  slotNumber: number;
  /** Papel declarado pelo perfil do equipamento (ex.: `PIC`), quando houver. */
  role: string | null;
  board: ObservedBoard | null;
  evidence: string[];
}

export interface ObservedHardware {
  entities: number;
  ports: number;
  chassis: { entityIndex: string; name: string; model: string; descr: string } | null;
  slots: ObservedHardwareSlot[];
  structuralEntities: PhysicalHardwareDiscoveryStructuralEntity[];
  warnings: string[];
}

function parseFru(value: string): boolean | null {
  const parsed = toEntityInteger(value);
  if (parsed === 1) return true;
  if (parsed === 2) return false;
  return null;
}

function toObservedBoard(node: PhysicalEntityNode): ObservedBoard {
  return {
    entityIndex: node.index,
    name: node.row.name,
    modelName: node.row.modelName,
    descr: node.row.descr,
    isFru: parseFru(node.row.isFru),
  };
}

/**
 * Camada OBSERVED: percorre a árvore classificada e produz o que o equipamento
 * publicou por slot — sem consultar catálogo nem inventário. Estruturais
 * (chassi, rack, fan tray, sub-slots, sensores) ficam separados de boards.
 */
export function observeHardware(
  tree: EntityTreeResult,
  profile: PhysicalDiscoveryProfile = MA5800_DISCOVERY_PROFILE,
): ObservedHardware {
  const warnings = [...tree.warnings];
  const slots: ObservedHardwareSlot[] = [];
  const structural: PhysicalHardwareDiscoveryStructuralEntity[] = [];
  let ports = 0;
  let chassis: ObservedHardware['chassis'] = null;

  const nodes = [...tree.byIndex.values()].sort((a, b) => compareEntityIndex(a.index, b.index));

  for (const node of nodes) {
    if (node.orphaned || node.inCycle) continue;
    const parent = tree.byIndex.get(node.parentIndex) ?? null;
    const classification = classifyPhysicalEntity(node, parent, profile);
    const structuralEntry = (reason: string): PhysicalHardwareDiscoveryStructuralEntity => ({
      entityIndex: node.index,
      kind: classification.kind,
      name: node.row.name,
      modelName: node.row.modelName,
      descr: node.row.descr,
      reason,
    });

    switch (classification.kind) {
      case 'CHASSIS': {
        if (chassis === null) {
          chassis = {
            entityIndex: node.index,
            name: node.row.name,
            model: node.row.modelName,
            descr: node.row.descr,
          };
        } else {
          structural.push(structuralEntry(`${classification.reason} (chassi adicional)`));
        }
        break;
      }
      case 'SLOT': {
        const identity = resolveSlotIdentity(node, parent, profile);
        if (!identity) {
          warnings.push(
            `container de slot idx ${node.index} sem identidade resolvida pelo perfil ${profile.key} — slot não resolvido (diagnóstico)`,
          );
          structural.push(structuralEntry(`${classification.reason}; slot não resolvido`));
          break;
        }
        const boards = node.children.filter(
          (child) => classifyPhysicalEntity(child, node, profile).kind === 'BOARD',
        );
        if (boards.length > 1) {
          warnings.push(
            `container ${node.row.name} idx ${node.index} publica ${boards.length} módulos; usando o primeiro (idx ${boards[0]!.index})`,
          );
        }
        const board = boards.length ? toObservedBoard(boards[0]!) : null;
        const evidence = identity.evidence.map((entry) => entry.detail);
        if (board) {
          evidence.push(
            `board idx ${board.entityIndex} entPhysicalClass=module(9) name="${board.name}" modelName="${board.modelName}" isFru=${String(board.isFru)}`,
          );
        }
        slots.push({
          containerIndex: node.index,
          slotNumber: identity.observedSlotNumber,
          role: profile.slotRole(node),
          board,
          evidence,
        });
        break;
      }
      case 'PORT': {
        ports += 1;
        break;
      }
      case 'BOARD': {
        // coletada a partir do container do slot
        break;
      }
      default: {
        structural.push(structuralEntry(classification.reason));
        break;
      }
    }
  }

  slots.sort((a, b) => a.slotNumber - b.slotNumber);
  return {
    entities: tree.byIndex.size,
    ports,
    chassis,
    slots,
    structuralEntities: structural,
    warnings,
  };
}

export interface PersistedSlotModule {
  moduleId: string;
  model: string;
  templateKey: string | null;
  hasCable: boolean;
  hasMapping: boolean;
}

export interface HardwarePreviewInput {
  assetId: string;
  deviceId: string | null;
  discoveredAt: string;
  durationMs: number;
  observation: ObservedHardware;
  catalogEntry: PhysicalCatalogEntry | null;
  /** slots aceitos quando o catálogo não traz a entrada do modelo (fallback do template persistido). */
  fallbackSlots: Array<{ index: number; moduleKeys: string[]; role: string | null }>;
  persistedSlots: Array<{ index: number; module: PersistedSlotModule | null }>;
}

function boardDto(board: ObservedBoard, match: BoardTemplateMatch): PhysicalHardwareDiscoveryBoard {
  return {
    entityIndex: board.entityIndex,
    name: board.name,
    modelName: board.modelName,
    descr: board.descr,
    isFru: board.isFru,
    templateKey: match.templateKey,
    match: match.kind,
    matchStage: match.matchStage,
    candidates: match.candidates,
  };
}

/**
 * Camada PREVIEW: compara OBSERVED × catálogo × inventário persistido e decide
 * a ação conceitual de cada slot. Nenhuma escrita acontece aqui — e nenhuma
 * remoção é planejada (EMPTY é observação, não ordem de DELETE).
 */
export function buildHardwarePreview(input: HardwarePreviewInput): PhysicalHardwareDiscoveryPreview {
  const warnings = [...input.observation.warnings];
  const sources: BoardTemplateTokenSource[] = input.catalogEntry
    ? boardTemplateTokenSources(input.catalogEntry.modules)
    : [];
  const templatePorts = new Map<string, number>(
    (input.catalogEntry?.modules ?? []).map((module) => [module.key, module.ports.length]),
  );
  if (!input.catalogEntry) {
    warnings.push('catálogo sem entrada para este modelo — todas as boards observadas serão UNKNOWN');
  }

  const slotDefs =
    input.catalogEntry && input.catalogEntry.slots.length
      ? input.catalogEntry.slots.map((slot) => ({
          index: slot.index,
          moduleKeys: slot.moduleKeys,
          role: slot.slotRole ?? null,
        }))
      : input.fallbackSlots;
  const sortedDefs = [...slotDefs].sort((a, b) => a.index - b.index);

  const observedBySlot = new Map(input.observation.slots.map((slot) => [slot.slotNumber, slot]));
  const persistedBySlot = new Map(input.persistedSlots.map((slot) => [slot.index, slot.module]));
  for (const observed of input.observation.slots) {
    if (!sortedDefs.some((def) => def.index === observed.slotNumber)) {
      warnings.push(
        `slot observado ${observed.slotNumber} (container idx ${observed.containerIndex}) fora do catálogo do modelo`,
      );
    }
  }

  const slots: PhysicalHardwareDiscoverySlot[] = [];
  const unknownEntities: PhysicalHardwareDiscoveryStructuralEntity[] = [];
  let boards = 0;
  let boardsMapped = 0;
  let boardsUnknown = 0;

  for (const def of sortedDefs) {
    const observed = observedBySlot.get(def.index) ?? null;
    const persisted = persistedBySlot.get(def.index) ?? null;
    const evidence = observed ? [...observed.evidence] : [];

    if (!observed || !observed.board) {
      /**
       * Ausência ≠ "slot vazio confirmado": no NE40E-M2K-B o equipamento não
       * publica container para PIC vazia, então a posição existe APENAS no
       * catálogo. A evidência registra o que faltou no ENTITY-MIB — nunca
       * "o equipamento publicou o slot e informou que está vazio".
       */
      evidence.push(
        `CATALOG_SLOT: posição ${def.index}${def.role ? ` (${def.role})` : ''} declarada pelo catálogo ${
          input.catalogEntry?.catalogKey ?? 'do template do equipamento'
        }`,
      );
      evidence.push(
        observed
          ? `ENTITY_MIB_ABSENCE: container idx ${observed.containerIndex} publicado sem board — nenhuma placa observada dentro do slot`
          : `ENTITY_MIB_ABSENCE: nenhum container nem board publicados para a posição ${def.index} — ausência no ENTITY-MIB não confirma slot vazio`,
      );
      const absence = observed
        ? 'o equipamento publicou o container do slot sem board'
        : 'o equipamento não publicou container nem board para esta posição';
      if (persisted) {
        const blocked = persisted.hasCable || persisted.hasMapping;
        evidence.push(
          `inventário tem ${persisted.model}${persisted.hasCable ? ' com cabo conectado' : ''}${
            persisted.hasMapping ? ' com interface mapeada' : ''
          }`,
        );
        const removalHint = observed
          ? 'possível remoção física'
          : 'possível remoção física ou posição simplesmente não publicada pelo equipamento';
        warnings.push(
          blocked
            ? `slot ${def.index}: ${absence}, mas o inventário tem ${persisted.model} com dependência física (cabo/mapeamento) — remoção exige revisão manual (fase C2, sem DELETE nesta fase)`
            : `slot ${def.index}: ${absence}, mas o inventário tem ${persisted.model} — ${removalHint}; aplicação fica para a fase C2 (sem DELETE nesta fase)`,
        );
        slots.push({
          slotKey: `slot-${def.index}`,
          slotNumber: def.index,
          role: def.role ?? observed?.role ?? null,
          moduleKeys: def.moduleKeys,
          observedContainerIndex: observed?.containerIndex ?? null,
          board: null,
          persisted,
          action: blocked ? 'CONFLICT' : 'EMPTY',
          reason: blocked
            ? `${absence}; inventário tem ${persisted.model} com cabo/mapeamento — remoção automática bloqueada`
            : `${absence}; inventário tem ${persisted.model} (divergência — sem remoção nesta fase)`,
          plannedPortCount: null,
          evidence,
        });
        continue;
      }
      slots.push({
        slotKey: `slot-${def.index}`,
        slotNumber: def.index,
        role: def.role ?? observed?.role ?? null,
        moduleKeys: def.moduleKeys,
        observedContainerIndex: observed?.containerIndex ?? null,
        board: null,
        persisted,
        action: 'EMPTY',
        reason: observed
          ? 'slot vazio no equipamento e no inventário'
          : `Slot definido pelo catálogo ${input.catalogEntry?.manufacturer ?? 'do modelo'}; nenhuma PIC foi observada via ENTITY-MIB`,
        plannedPortCount: null,
        evidence,
      });
      continue;
    }

    boards += 1;
    const match = matchBoardTemplate(observed.board, sources);
    const board = boardDto(observed.board, match);
    evidence.push(`match ${match.matchStage ?? '-'} (${match.kind}) → ${match.templateKey ?? 'sem template'}`);
    evidence.push(
      persisted
        ? `inventário: ${persisted.model} (${persisted.templateKey ?? 'sem template'})${
            persisted.hasCable ? ' com cabo conectado' : ''
          }${persisted.hasMapping ? ' com interface mapeada' : ''}`
        : 'inventário: slot vazio',
    );

    let action: PhysicalHardwarePreviewAction;
    let reason: string;
    let plannedPortCount: number | null = null;

    if (match.kind === 'AMBIGUOUS') {
      action = 'AMBIGUOUS';
      reason = `match ambíguo entre: ${match.candidates.join(', ')}`;
      boardsUnknown += 1;
      unknownEntities.push({
        entityIndex: observed.board.entityIndex,
        kind: 'BOARD',
        name: observed.board.name,
        modelName: observed.board.modelName,
        descr: observed.board.descr,
        reason,
      });
    } else if (match.kind === 'UNKNOWN' || !match.templateKey) {
      action = 'UNKNOWN';
      reason = `board "${observed.board.name}" (model ${observed.board.modelName || '-'}) sem template no catálogo`;
      boardsUnknown += 1;
      unknownEntities.push({
        entityIndex: observed.board.entityIndex,
        kind: 'BOARD',
        name: observed.board.name,
        modelName: observed.board.modelName,
        descr: observed.board.descr,
        reason,
      });
      if (persisted) {
        warnings.push(
          `slot ${def.index}: board observada sem template, inventário tem ${persisted.model} — revisão manual`,
        );
      }
    } else if (def.moduleKeys.length > 0 && !def.moduleKeys.includes(match.templateKey)) {
      action = 'INCOMPATIBLE';
      reason = `template ${match.templateKey} não é aceito pelo slot (papel ${def.role ?? '-'})`;
      plannedPortCount = templatePorts.get(match.templateKey) ?? null;
      boardsMapped += 1;
    } else {
      plannedPortCount = templatePorts.get(match.templateKey) ?? null;
      boardsMapped += 1;
      if (!persisted) {
        action = 'ADD';
        reason = `board ${match.templateKey} observada; slot vazio no inventário`;
      } else if (persisted.templateKey === match.templateKey) {
        action = 'KEEP';
        reason = `board observada confere com o inventário (${match.templateKey})`;
      } else {
        plannedPortCount = templatePorts.get(match.templateKey) ?? null;
        const blocked = persisted.hasCable || persisted.hasMapping;
        action = blocked ? 'CONFLICT' : 'REPLACE';
        reason = blocked
          ? `observada ${match.templateKey}; inventário tem ${persisted.model} com cabo/mapeamento — substituição automática bloqueada`
          : `observada ${match.templateKey}; inventário tem ${persisted.model} (${persisted.templateKey ?? 'sem template'})`;
      }
    }

    slots.push({
      slotKey: `slot-${def.index}`,
      slotNumber: def.index,
      role: def.role ?? observed.role ?? null,
      moduleKeys: def.moduleKeys,
      observedContainerIndex: observed.containerIndex,
      board,
      persisted,
      action,
      reason,
      plannedPortCount,
      evidence,
    });
  }

  const counts: PhysicalHardwareDiscoveryCounts = {
    entities: input.observation.entities,
    slots: sortedDefs.length,
    boards,
    boardsMapped,
    boardsUnknown,
    structural: input.observation.structuralEntities.length,
    ports: input.observation.ports,
  };

  const preview: Omit<PhysicalHardwareDiscoveryPreview, 'previewId'> = {
    assetId: input.assetId,
    deviceId: input.deviceId,
    discoveredAt: input.discoveredAt,
    source: 'SNMP_ENTITY_MIB',
    durationMs: input.durationMs,
    chassis: input.observation.chassis,
    counts,
    slots,
    structuralEntities: input.observation.structuralEntities,
    unknownEntities,
    warnings,
  };
  return { ...preview, previewId: hardwarePreviewFingerprint(preview) };
}
