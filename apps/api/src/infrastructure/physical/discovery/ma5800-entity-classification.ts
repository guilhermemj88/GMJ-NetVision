import { entityPhysicalClassLabel, type EntityMibRow } from './entity-mib';
import {
  MA5800_DISCOVERY_PROFILE,
  type PhysicalDiscoveryProfile,
} from './discovery-profile';
import type { PhysicalEntityNode } from './entity-tree';

/**
 * Classificação estrutural da árvore ENTITY.
 *
 * A classe (`entPhysicalClass`) vem primeiro; dados Huawei (name/descr) só
 * desambiguam o que a classe sozinha não distingue (fan tray Huawei é anunciado
 * como `module(9)`, por exemplo). O que é "container de slot" e o que é "placa
 * instalável" depende da FAMÍLIA e vem do perfil (ver `discovery-profile.ts`).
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

const FAN_NAME = /FML/i;
const FAN_DESCR = /fan/i;

/** Container de slot do chassi da MA5800 (ex.: `SLOT-300`). */
export function isSlotContainer(node: PhysicalEntityNode): boolean {
  return MA5800_DISCOVERY_PROFILE.containerKind(node) === 'SLOT';
}

/** Container interno de módulo da MA5800 (ex.: `SUB-SLOT-300`). */
export function isSubSlotContainer(node: PhysicalEntityNode): boolean {
  return MA5800_DISCOVERY_PROFILE.containerKind(node) === 'SUB_SLOT';
}

function classEvidence(row: EntityMibRow): string {
  const parsed = Number.parseInt(row.physicalClass, 10);
  const label = Number.isFinite(parsed) ? entityPhysicalClassLabel(parsed) : null;
  return label ? `entPhysicalClass=${label}(${row.physicalClass})` : 'entPhysicalClass ausente';
}

export function classifyPhysicalEntity(
  node: PhysicalEntityNode,
  parent: PhysicalEntityNode | null,
  profile: PhysicalDiscoveryProfile = MA5800_DISCOVERY_PROFILE,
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
    const containerKind = profile.containerKind(node);
    if (containerKind === 'SUB_SLOT') {
      return {
        kind: 'SUB_SLOT',
        reason: `${classEvidence(row)} + name ${row.name} (container interno de módulo)`,
        installableBoard: false,
      };
    }
    if (containerKind === 'SLOT') {
      return {
        kind: 'SLOT',
        reason: `${classEvidence(row)} + name ${row.name} (container de slot do chassi)`,
        installableBoard: false,
      };
    }
    return {
      kind: 'OTHER',
      reason: `${classEvidence(row)} + name ${row.name || 'sem nome'} (container estrutural — não recebe módulo)`,
      installableBoard: false,
    };
  }
  if (parsedClass === 9) {
    if (profile.isInstallableBoard(node, parent)) {
      return {
        kind: 'BOARD',
        reason: `${classEvidence(row)} dentro do container de slot ${parent?.row.name} (idx ${parent?.index}) isFru=${row.isFru || '-'}`,
        installableBoard: true,
      };
    }
    if (parent && profile.containerKind(parent) === 'SLOT') {
      return {
        kind: 'OTHER',
        reason: `${classEvidence(row)} dentro do slot ${parent.row.name} mas isFru=${row.isFru || '-'} (conjunto integrado/não substituível — estrutura)`,
        installableBoard: false,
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
      reason: `${classEvidence(row)} fora de container de slot (módulo estrutural${
        row.isFru ? ` — isFru=${row.isFru}${row.isFru === '2' ? ' = conjunto integrado do chassi' : ''}` : ''
      })`,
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
