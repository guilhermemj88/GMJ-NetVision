import { entityPhysicalClassLabel, type EntityMibRow } from './entity-mib';
import type { PhysicalEntityNode } from './entity-tree';

/**
 * Classificação estrutural da árvore ENTITY da MA5800-X15 (perfil desta fase).
 *
 * Prioridade: `entPhysicalClass` primeiro; dados Huawei (name/descr) apenas
 * para desambiguar o que a classe sozinha não distingue — fan tray Huawei é
 * anunciado como `module(9)`, por exemplo.
 */
export type PhysicalEntityKind =
  | 'CHASSIS'
  | 'RACK'
  | 'SLOT'
  | 'SUB_SLOT'
  | 'BOARD'
  | 'FAN'
  | 'POWER'
  | 'PORT'
  | 'SENSOR'
  | 'OTHER';

export interface EntityClassification {
  kind: PhysicalEntityKind;
  reason: string;
  /** true apenas para candidato a placa instalável (BOARD dentro de slot). */
  installableBoard: boolean;
}

const SLOT_CONTAINER_NAME = /^SLOT-\d+$/i;
const SUB_SLOT_CONTAINER_NAME = /^SUB-SLOT/i;
const FAN_NAME = /FML/i;
const FAN_DESCR = /fan/i;

/** Container de slot do chassi (ex.: `SLOT-300`). */
export function isSlotContainer(node: PhysicalEntityNode): boolean {
  return node.physicalClass === 5 && SLOT_CONTAINER_NAME.test(node.row.name.trim());
}

/** Container interno de módulo (ex.: `SUB-SLOT-300` dentro do MPLB). */
export function isSubSlotContainer(node: PhysicalEntityNode): boolean {
  return node.physicalClass === 5 && SUB_SLOT_CONTAINER_NAME.test(node.row.name.trim());
}

function classEvidence(row: EntityMibRow): string {
  const parsed = Number.parseInt(row.physicalClass, 10);
  const label = Number.isFinite(parsed) ? entityPhysicalClassLabel(parsed) : null;
  return label ? `entPhysicalClass=${label}(${row.physicalClass})` : 'entPhysicalClass ausente';
}

export function classifyPhysicalEntity(
  node: PhysicalEntityNode,
  parent: PhysicalEntityNode | null,
): EntityClassification {
  const { row } = node;
  const parsedClass = Number.parseInt(row.physicalClass, 10);

  if (parsedClass === 3) {
    return { kind: 'CHASSIS', reason: classEvidence(row), installableBoard: false };
  }
  if (parsedClass === 11) {
    return {
      kind: 'RACK',
      reason: `${classEvidence(row)} — raiz estrutural publicada pela Huawei (RACK)`,
      installableBoard: false,
    };
  }
  if (parsedClass === 5) {
    if (isSubSlotContainer(node)) {
      return {
        kind: 'SUB_SLOT',
        reason: `${classEvidence(row)} + name ${row.name} (container interno de módulo)`,
        installableBoard: false,
      };
    }
    if (isSlotContainer(node)) {
      return {
        kind: 'SLOT',
        reason: `${classEvidence(row)} + name ${row.name} (container de slot do chassi)`,
        installableBoard: false,
      };
    }
    return {
      kind: 'OTHER',
      reason: `${classEvidence(row)} + name ${row.name || 'sem nome'} (container genérico)`,
      installableBoard: false,
    };
  }
  if (parsedClass === 9) {
    if (parent && isSlotContainer(parent)) {
      return {
        kind: 'BOARD',
        reason: `${classEvidence(row)} dentro do container de slot ${parent.row.name} (idx ${parent.index})`,
        installableBoard: true,
      };
    }
    if (FAN_NAME.test(row.name) || FAN_DESCR.test(row.descr)) {
      return {
        kind: 'FAN',
        reason: `${classEvidence(row)} fora do chassi + descr "${row.descr || row.name}" (fan tray — estrutura, não placa instalável)`,
        installableBoard: false,
      };
    }
    return {
      kind: 'OTHER',
      reason: `${classEvidence(row)} fora de container de slot (módulo estrutural)`,
      installableBoard: false,
    };
  }
  if (parsedClass === 10) {
    return { kind: 'PORT', reason: classEvidence(row), installableBoard: false };
  }
  if (parsedClass === 6) {
    return { kind: 'POWER', reason: classEvidence(row), installableBoard: false };
  }
  if (parsedClass === 7) {
    return { kind: 'FAN', reason: classEvidence(row), installableBoard: false };
  }
  if (parsedClass === 8) {
    return { kind: 'SENSOR', reason: classEvidence(row), installableBoard: false };
  }
  return { kind: 'OTHER', reason: classEvidence(row), installableBoard: false };
}
