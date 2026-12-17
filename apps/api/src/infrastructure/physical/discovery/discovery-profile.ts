import { toEntityInteger } from './entity-mib';
import type { PhysicalEntityNode } from './entity-tree';

/**
 * Perfil de descoberta física por FAMÍLIA de equipamento.
 *
 * A regra de negócio (qual container é slot, como o número do slot é derivado,
 * o que é placa instalável e o que é conjunto fixo do chassi) não é universal:
 * cada família Huawei publica a árvore ENTITY de um jeito. Em vez de espalhar
 * `if (family === …)` pelo pipeline, cada família registra um perfil — e o
 * pipeline (árvore → observação → preview → apply) continua único.
 *
 * Toda decisão do perfil carrega evidência textual: ela aparece no preview para
 * o operador conferir contra o equipamento.
 */
export interface PhysicalDiscoveryEvidence {
  source: string;
  detail: string;
}

export interface PhysicalDiscoverySlotIdentity {
  slotNumber: number;
  rule: string;
  evidence: PhysicalDiscoveryEvidence[];
}

export type PhysicalDiscoveryContainerKind = 'SLOT' | 'SUB_SLOT' | null;

export interface PhysicalDiscoveryProfile {
  /** Identificador do perfil (aparece no preview/relatório). */
  key: string;
  /** Prefixos de `catalogKey` atendidos por este perfil. */
  catalogPrefixes: readonly string[];
  /** Nome legível da família, para mensagens de erro. */
  familyLabel: string;
  /** Container de slot do chassi: `SLOT`, `SUB_SLOT` ou nada (estrutural). */
  containerKind(node: PhysicalEntityNode): PhysicalDiscoveryContainerKind;
  /** Papel do slot no catálogo (SERVICE/CONTROL/PIC/POWER…), quando declarado. */
  slotRole(node: PhysicalEntityNode): string | null;
  /** Número do slot no catálogo + a regra aplicada. `null` = não resolvido. */
  slotIdentity(
    node: PhysicalEntityNode,
    parent: PhysicalEntityNode | null,
  ): PhysicalDiscoverySlotIdentity | null;
  /**
   * A placa publicada dentro do container é um módulo INSTALÁVEL?
   * Conjunto integrado do chassi (ex.: IPU do NE40E-M2K-B) não é módulo.
   */
  isInstallableBoard(node: PhysicalEntityNode, parent: PhysicalEntityNode | null): boolean;
}

/* ------------------------------------------------------------------ MA5800 */

const MA5800_SLOT_CONTAINER_NAME = /^SLOT-\d+$/i;
const MA5800_SUB_SLOT_CONTAINER_NAME = /^SUB-SLOT/i;

/**
 * MA5800 (X15/X17…): containers `SLOT-300` numerados por `parentRelPos - 1`
 * — regra comprovada na captura ENTITY-MIB da X15 real (2026-10-09).
 */
export const MA5800_DISCOVERY_PROFILE: PhysicalDiscoveryProfile = {
  key: 'huawei-ma5800',
  catalogPrefixes: ['huawei-ma5800'],
  familyLabel: 'Huawei MA5800',
  containerKind(node) {
    const name = node.row.name.trim();
    if (node.physicalClass !== 5) return null;
    if (MA5800_SUB_SLOT_CONTAINER_NAME.test(name)) return 'SUB_SLOT';
    if (MA5800_SLOT_CONTAINER_NAME.test(name)) return 'SLOT';
    return null;
  },
  slotRole() {
    return null;
  },
  slotIdentity(node, parent) {
    if (this.containerKind(node) !== 'SLOT') return null;
    const relPos = node.parentRelPos;
    if (relPos === null) return null;
    const parentLabel = parent
      ? `${parent.row.name || parent.row.modelName || 'chassi'} (idx ${parent.index})`
      : 'raiz desconhecida';
    return {
      slotNumber: relPos - 1,
      rule: 'parentRelPos-1',
      evidence: [
        {
          source: 'PARENT_REL_POS',
          detail:
            `container "${node.row.name}" idx ${node.index} parentRelPos=${relPos} ` +
            `sob ${parentLabel} → slot observado ${relPos - 1} (parentRelPos-1)`,
        },
      ],
    };
  },
  isInstallableBoard(node, parent) {
    if (node.physicalClass !== 9 || !parent) return false;
    return this.containerKind(parent) === 'SLOT';
  },
};

/* ------------------------------------------------------------ NE40E-M2K-B */

/**
 * NE40E-M2K-B: chassi de conjunto INTEGRADO.
 *
 * Captura ENTITY-MIB real (2026-10-10, `BHE-VTA-NE40-BRAS-01`):
 * `NE40E-M2K-B frame` → `IPU slot 3` (conjunto fixo, `CR5B0BKP0393`,
 * `isFru=2`) → `CX68E4NLAXF0` (bateria integrada de portas); além de
 * `POWER slot 4/5`, `FAN slot 6`, `CLK slot 7` e `CFCARD slot 3/0`
 * (cartão interno, `isFru=1`).
 *
 * Regras do perfil:
 * - só containers `PIC slot N` são slots instaláveis (slot = N do próprio nome);
 * - `IPU`/`CFCARD`/`POWER`/`FAN`/`CLK` são estrutura do chassi — nunca viram
 *   módulo, mesmo quando publicam `class 9`;
 * - qualquer `class 9` com `isFru=2` (não substituível em campo) é estrutura,
 *   mesmo dentro de um slot.
 */
const NE40E_M2K_B_SLOT_CONTAINER_NAME = /^(PIC|FIC) slot[ /]?(\d+)/i;
const NE40E_M2K_B_STRUCTURAL_CONTAINER_NAME = /^(IPU|CFCARD|POWER|FAN|CLK) slot/i;

export const NE40E_M2K_B_DISCOVERY_PROFILE: PhysicalDiscoveryProfile = {
  key: 'huawei-ne40e-m2k-b',
  catalogPrefixes: ['huawei-ne40e-m2k'],
  familyLabel: 'Huawei NE40E-M2K-B',
  containerKind(node) {
    if (node.physicalClass !== 5) return null;
    const name = node.row.name.trim();
    if (NE40E_M2K_B_STRUCTURAL_CONTAINER_NAME.test(name)) return null;
    if (NE40E_M2K_B_SLOT_CONTAINER_NAME.test(name)) return 'SLOT';
    return null;
  },
  slotRole(node) {
    const match = NE40E_M2K_B_SLOT_CONTAINER_NAME.exec(node.row.name.trim());
    return match ? (match[1] ?? 'PIC').toUpperCase() : null;
  },
  slotIdentity(node, parent) {
    if (this.containerKind(node) !== 'SLOT') return null;
    const name = node.row.name.trim();
    const match = NE40E_M2K_B_SLOT_CONTAINER_NAME.exec(name);
    if (!match) return null;
    const slotNumber = Number(match[2]);
    if (!Number.isFinite(slotNumber)) return null;
    const parentLabel = parent
      ? `${parent.row.name || parent.row.modelName || 'chassi'} (idx ${parent.index})`
      : 'raiz desconhecida';
    return {
      slotNumber,
      rule: 'nome-do-container',
      evidence: [
        {
          source: 'CONTAINER_NAME',
          detail:
            `container "${name}" idx ${node.index} sob ${parentLabel} → slot observado ` +
            `${slotNumber} (número do próprio container: "${match[1]} slot ${match[2]}")`,
        },
      ],
    };
  },
  isInstallableBoard(node, parent) {
    if (node.physicalClass !== 9 || !parent) return false;
    if (this.containerKind(parent) !== 'SLOT') return false;
    // `isFru=2` = não substituível em campo (conjunto integrado do chassi).
    return toEntityInteger(node.row.isFru) !== 2;
  },
};

/* ---------------------------------------------------------------- registry */

export const DISCOVERY_PROFILES: readonly PhysicalDiscoveryProfile[] = [
  MA5800_DISCOVERY_PROFILE,
  NE40E_M2K_B_DISCOVERY_PROFILE,
];

/** Perfil que atende um `catalogKey` (o mais específico vence). */
export function resolveDiscoveryProfile(catalogKey: string | null | undefined): PhysicalDiscoveryProfile | null {
  if (!catalogKey) return null;
  const matches = DISCOVERY_PROFILES.filter((profile) =>
    profile.catalogPrefixes.some((prefix) => catalogKey.startsWith(prefix)),
  ).sort((left, right) => {
    const leftLongest = Math.max(...left.catalogPrefixes.map((prefix) => prefix.length));
    const rightLongest = Math.max(...right.catalogPrefixes.map((prefix) => prefix.length));
    return rightLongest - leftLongest;
  });
  return matches[0] ?? null;
}

/** Lista legível das famílias atendidas (mensagens de erro). */
export function discoveryFamilyLabels(): string {
  return DISCOVERY_PROFILES.map((profile) => `${profile.key} (${profile.familyLabel})`).join(', ');
}
