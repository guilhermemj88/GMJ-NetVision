/**
 * Evidências de capacidade para interfaces cujo `speedBps` do IF-MIB é 0/nulo
 * (tipicamente interfaces lógicas: Eth-Trunk, subinterfaces, Vlanif, LoopBack).
 *
 * A regra nunca inventa uma velocidade: usa, em ordem, a capacidade explícita
 * da interface, a do pai (subinterface), o token de taxa do nome padronizado
 * (100GE, 400GE, GigabitEthernet, ...) ou, como limite superior conservador,
 * a soma das capacidades físicas positivas do próprio equipamento. Sem nenhuma
 * evidência, não aplica teto absoluto — a proteção continua sendo a largura e a
 * origem do contador. Interfaces de 10G, 40G, 100G, 200G, 400G e superiores
 * são reconhecidas sem teto arbitrário.
 *
 * Exceção por evidência: em `Vlanif`/`Vlan` o `speedBps` do IF-MIB é nominal
 * (ex.: 1 Gbps em Vlanif3048 que transporta ~5 Gbps). Para essas interfaces o
 * teto passa a ser a soma das capacidades físicas do equipamento (sem tolerância)
 * quando ela é maior que o valor explícito — o limite físico real continua
 * protegendo contra valores impossíveis.
 */

export type CapacityEvidenceKind =
  | 'SPEED_BPS'
  | 'PARENT_SPEED_BPS'
  | 'NAME_TOKEN'
  | 'PARENT_NAME_TOKEN'
  | 'DEVICE_PHYSICAL_SUM'
  /** `Vlanif`/`Vlan`: o `speedBps` do IF-MIB é nominal (ex.: 1 Gbps) e não limita o tráfego da VLAN. */
  | 'VLAN_DEVICE_PHYSICAL_SUM'
  | 'NONE';

export interface CapacityInterfaceLike {
  name: string;
  speedBps?: bigint | number | string | null;
}

export interface InterfaceCapacityContext {
  interfaces?: readonly CapacityInterfaceLike[];
}

export interface InterfaceCapacityEvidence {
  kind: CapacityEvidenceKind;
  capacityBps: bigint | null;
  /** Limite aceito (bps) já com a tolerância da evidência; null quando não há evidência. */
  limitBps: number | null;
  toleranceRatio: number;
  evidence: string | null;
}

const GIGA = 1_000_000_000n;
const MEGA = 1_000_000n;
const EXPLICIT_TOLERANCE = 0.1;
const LOGICAL_RE =
  /^(?:eth-trunk|port-?channel|po\d|ae\d|lo\d*(?:\.|$)|loopback|inloopback|null|tunnel|vlanif|vlan|br-|bond|bridge|meth|management|mgmt|pfh-|fti\d|tap\d*|dsc\d*|rbeb|pime|cbp\d*|pfe-|lsi\d*|mtun|lc-|demux|irb|em\d|fxp\d)/i;

export function toPositiveBigInt(value: bigint | number | string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed = typeof value === 'bigint' ? value : BigInt(typeof value === 'number' ? Math.trunc(value) : value.trim());
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

function isLogicalName(name: string): boolean {
  return name.includes('.') || LOGICAL_RE.test(name.trim());
}

/** Interfaces VLAN (`Vlanif3048`, `Vlan4005`) — o `speedBps` reportado é nominal e não é a capacidade real. */
export function isVlanLogicalName(name: string): boolean {
  return /^vlan(?:if)?\d/i.test(name.trim());
}

/** Soma das capacidades físicas positivas conhecidas do equipamento (0 quando não há inventário). */
export function devicePhysicalCapacitySum(interfaces: readonly CapacityInterfaceLike[] | undefined): bigint {
  let sum = 0n;
  for (const item of interfaces ?? []) {
    if (isLogicalName(item.name)) continue;
    const speed = toPositiveBigInt(item.speedBps);
    if (speed !== null) sum += speed;
  }
  return sum;
}

/** Remove o sufixo de subinterface (`Eth-Trunk1.3023` → `Eth-Trunk1`). */
export function parentInterfaceName(name: string): string | null {
  const match = /^(.*)\.\d+$/.exec(name.trim());
  return match && match[1] ? match[1] : null;
}

/**
 * Taxa explícita em nomes padronizados de porta. Não interpreta interfaces
 * lógicas sem taxa no nome (Eth-Trunk, Vlanif, Tunnel, LoopBack). Retorna null
 * quando o nome não contém evidência inequívoca.
 */
export function capacityFromInterfaceName(name: string): { bps: bigint; token: string } | null {
  const base = (parentInterfaceName(name) ?? name).trim().toUpperCase();
  if (!base || LOGICAL_RE.test(base)) return null;
  const numericGe = /(?:^|[^A-Z0-9])(\d{1,4})GE(?![A-Z])/.exec(base);
  if (numericGe) {
    const n = Number(numericGe[1]);
    if (Number.isInteger(n) && n > 0) return { bps: BigInt(n) * GIGA, token: `${n}GE` };
  }
  const numericG = /(?:^|[^A-Z0-9])(\d{1,4})G(?![A-Z])/.exec(base);
  if (numericG) {
    const n = Number(numericG[1]);
    if (Number.isInteger(n) && n > 0) return { bps: BigInt(n) * GIGA, token: `${n}G` };
  }
  if (/HUNDREDGIGABITETHERNET|HUNDREDGIGE|HUNDREDGE/.test(base)) return { bps: 100n * GIGA, token: 'HUNDREDGIGE' };
  if (/FORTYGIGABITETHERNET|FORTYGIGE|FORTYGE/.test(base)) return { bps: 40n * GIGA, token: 'FORTYGIGE' };
  if (/TWENTYFIVEGIGABITETHERNET|TWENTYFIVEGIGE|TWENTYFIVEGE/.test(base)) return { bps: 25n * GIGA, token: 'TWENTYFIVEGIGE' };
  if (/TEN-?GIGABITETHERNET|TENGIGABITETHERNET|XGIGABITETHERNET|(?:^|[^A-Z0-9])XGE(?![A-Z0-9])/.test(base)) {
    return { bps: 10n * GIGA, token: 'TENGIGABITETHERNET' };
  }
  if (/GIGABITETHERNET/.test(base) || /^(?:GE|GI|GIG)\d/.test(base)) return { bps: GIGA, token: 'GIGABITETHERNET' };
  if (/FASTETHERNET/.test(base) || /^(?:FA|FE)\d/.test(base)) return { bps: 100n * MEGA, token: 'FASTETHERNET' };
  return null;
}

function toLimit(capacityBps: bigint, toleranceRatio: number): number | null {
  const numeric = Number(capacityBps);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric * (1 + toleranceRatio);
}

export function resolveInterfaceCapacityEvidence(
  iface: CapacityInterfaceLike,
  context: InterfaceCapacityContext = {},
): InterfaceCapacityEvidence {
  const explicit = toPositiveBigInt(iface.speedBps);
  if (explicit !== null) {
    if (isVlanLogicalName(iface.name)) {
      // Evidência: em `Vlanif`/`Vlan` o IF-MIB costuma reportar uma taxa nominal (ex.: 1 Gbps)
      // mesmo quando a VLAN transporta vários Gbps. O teto físico do equipamento (soma das portas
      // físicas) é o limite superior conservador; a proteção contra valores impossíveis continua
      // ativa (nada acima da capacidade física do equipamento é aceito) e nenhuma velocidade é inventada.
      const physicalSum = devicePhysicalCapacitySum(context.interfaces);
      if (physicalSum > explicit) {
        return {
          kind: 'VLAN_DEVICE_PHYSICAL_SUM',
          capacityBps: physicalSum,
          limitBps: toLimit(physicalSum, 0),
          toleranceRatio: 0,
          evidence: `vlan:sum(physical.speedBps)=${physicalSum}>speedBps=${explicit}`,
        };
      }
    }
    return {
      kind: 'SPEED_BPS',
      capacityBps: explicit,
      limitBps: toLimit(explicit, EXPLICIT_TOLERANCE),
      toleranceRatio: EXPLICIT_TOLERANCE,
      evidence: 'speedBps',
    };
  }

  const parentName = parentInterfaceName(iface.name);
  const parent = parentName
    ? context.interfaces?.find((item) => item.name === parentName)
    : undefined;
  if (parent) {
    const parentSpeed = toPositiveBigInt(parent.speedBps);
    if (parentSpeed !== null) {
      return {
        kind: 'PARENT_SPEED_BPS',
        capacityBps: parentSpeed,
        limitBps: toLimit(parentSpeed, EXPLICIT_TOLERANCE),
        toleranceRatio: EXPLICIT_TOLERANCE,
        evidence: `parent:${parentName}:speedBps`,
      };
    }
    const parentNameRate = capacityFromInterfaceName(parent.name);
    if (parentNameRate) {
      return {
        kind: 'PARENT_NAME_TOKEN',
        capacityBps: parentNameRate.bps,
        limitBps: toLimit(parentNameRate.bps, EXPLICIT_TOLERANCE),
        toleranceRatio: EXPLICIT_TOLERANCE,
        evidence: `parent:${parentName}:${parentNameRate.token}`,
      };
    }
  }

  const ownNameRate = capacityFromInterfaceName(iface.name);
  if (ownNameRate) {
    return {
      kind: 'NAME_TOKEN',
      capacityBps: ownNameRate.bps,
      limitBps: toLimit(ownNameRate.bps, EXPLICIT_TOLERANCE),
      toleranceRatio: EXPLICIT_TOLERANCE,
      evidence: `name:${ownNameRate.token}`,
    };
  }

  // Limite superior derivado do inventário: um agregado/lógico não pode
  // exceder a soma das capacidades físicas conhecidas do próprio equipamento.
  // Sem tolerância: é um teto conservador, não uma velocidade inventada.
  const physicalSum = devicePhysicalCapacitySum(context.interfaces);
  if (physicalSum > 0n) {
    return {
      kind: 'DEVICE_PHYSICAL_SUM',
      capacityBps: physicalSum,
      limitBps: toLimit(physicalSum, 0),
      toleranceRatio: 0,
      evidence: 'sum(physical.speedBps)',
    };
  }

  return { kind: 'NONE', capacityBps: null, limitBps: null, toleranceRatio: 0, evidence: null };
}
