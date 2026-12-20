/**
 * Coleta SNMP seletiva de tráfego por interface — contrato puro partilhado entre API, Web e testes.
 *
 * A cadência efetiva de tráfego de cada interface resolve-se por herança:
 *   override individual da interface → override do equipamento → padrão global da instalação → cadência normal do coletor.
 * Quando a cadência efetiva difere da cadência normal, a interface pertence à faixa seletiva (dono único do tráfego);
 * caso contrário continua na coleta normal. Nenhuma configuração inventa velocidade, OID ou capacidade.
 */

/** Perfis iniciais disponibilizados na interface Web (segundos). */
export const SNMP_COLLECTION_CADENCE_PROFILES = [60, 120, 180, 300, 600] as const;
export type SnmpCollectionProfileSeconds = (typeof SNMP_COLLECTION_CADENCE_PROFILES)[number];

export const SNMP_COLLECTION_LIMITS = {
  /** Menor cadência homologada para tráfego seletivo (segundos). */
  minCadenceSeconds: 60,
  /** Maior cadência seletiva aceita (segundos). */
  maxCadenceSeconds: 3_600,
  /** Intervalos personalizados são aceitos apenas em múltiplos deste passo (alinhamento com a grade de coleta). */
  customCadenceStepSeconds: 60,
  /** Tetos absolutos de segurança (a instalação pode configurar valores menores por ambiente). */
  maxSelectiveInterfaces: 256,
  maxSelectiveInterfacesPerHost: 48,
  /** Teto absoluto de requisições SNMP/s atribuíveis à coleta seletiva. */
  maxSelectiveRequestsPerSecond: 4,
  /** Agrupamento de OIDs: interfaces por requisição GET. */
  maxInterfacesPerRequest: 8,
  defaultInterfacesPerRequest: 4,
  /** Janela de medição da cadência observada (segundos). */
  observedWindowSeconds: 2 * 3_600,
  observedMinSamples: 3,
  maxNoteLength: 200,
  maxBatchSize: 200,
  maxPageSize: 200,
} as const;

export type SnmpCollectionSource = 'INTERFACE' | 'DEVICE' | 'GLOBAL' | 'DEFAULT';

export interface SnmpCollectionCadenceResolution {
  effectiveCadenceSeconds: number;
  source: SnmpCollectionSource;
  /** `true` quando a interface é dona única do tráfego na faixa seletiva (cadência ≠ normal). */
  selective: boolean;
  interfaceCadenceSeconds: number | null;
  deviceCadenceSeconds: number | null;
  globalCadenceSeconds: number | null;
  normalCadenceSeconds: number;
}

/** Normaliza uma cadência candidata: inteiro (s), >= mínimo, <= máximo e múltiplo do passo. `null` se inválida. */
export function normalizeSnmpCollectionCadence(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded !== value) return null;
  if (rounded < SNMP_COLLECTION_LIMITS.minCadenceSeconds || rounded > SNMP_COLLECTION_LIMITS.maxCadenceSeconds) return null;
  if (rounded % SNMP_COLLECTION_LIMITS.customCadenceStepSeconds !== 0) return null;
  return rounded;
}

export function isSnmpCollectionCadenceAllowed(value: unknown): value is number {
  return normalizeSnmpCollectionCadence(value) !== null;
}

export function isSnmpCollectionProfileSeconds(value: unknown): value is SnmpCollectionProfileSeconds {
  return typeof value === 'number' && (SNMP_COLLECTION_CADENCE_PROFILES as readonly number[]).includes(value);
}

/** Resolve a cadência efetiva de tráfego de uma interface (mesma função usada por API, coletor e UI). */
export function resolveSnmpCollectionCadence(input: {
  normalCadenceSeconds: number;
  globalCadenceSeconds?: number | null;
  deviceCadenceSeconds?: number | null;
  interfaceCadenceSeconds?: number | null;
}): SnmpCollectionCadenceResolution {
  const normal = Math.max(1, Math.round(input.normalCadenceSeconds));
  const interfaceCadence = normalizeSnmpCollectionCadence(input.interfaceCadenceSeconds ?? null);
  const deviceCadence = normalizeSnmpCollectionCadence(input.deviceCadenceSeconds ?? null);
  const globalCadence = normalizeSnmpCollectionCadence(input.globalCadenceSeconds ?? null);
  const base = {
    interfaceCadenceSeconds: interfaceCadence,
    deviceCadenceSeconds: deviceCadence,
    globalCadenceSeconds: globalCadence,
    normalCadenceSeconds: normal,
  };
  if (interfaceCadence !== null) {
    return { ...base, effectiveCadenceSeconds: interfaceCadence, source: 'INTERFACE', selective: interfaceCadence !== normal };
  }
  if (deviceCadence !== null) {
    return { ...base, effectiveCadenceSeconds: deviceCadence, source: 'DEVICE', selective: deviceCadence !== normal };
  }
  if (globalCadence !== null) {
    return { ...base, effectiveCadenceSeconds: globalCadence, source: 'GLOBAL', selective: globalCadence !== normal };
  }
  return { ...base, effectiveCadenceSeconds: normal, source: 'DEFAULT', selective: false };
}

/** Família/tipo da interface derivada do nome padronizado (ex.: `Eth-Trunk1.30` → `Eth-Trunk`, `100GE1/0/1` → `100GE`). */
export function snmpInterfaceFamily(name: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '';
  const match = /^(\d+[A-Za-z]+|[A-Za-z][A-Za-z-]*)/.exec(trimmed);
  return (match?.[1] ?? trimmed).replace(/-$/, '');
}

export interface SnmpSelectivePlanGroup {
  cadenceSeconds: number;
  interfaceIds: string[];
}

export interface SnmpSelectivePlanHost {
  hostId: string;
  groups: SnmpSelectivePlanGroup[];
}

/** Plano de coleta seletiva derivado da configuração (consumido pelo agendador e pela UI). */
export interface SnmpSelectivePlan {
  operator: string;
  generatedAtMs: number;
  normalCadenceSeconds: number;
  hosts: SnmpSelectivePlanHost[];
}

export interface SnmpSelectiveLoadEstimate {
  interfaces: number;
  hosts: number;
  groups: number;
  requestsPerMinute: number;
  requestsPerSecond: number;
  perCadence: Record<string, { interfaces: number; requestsPerMinute: number }>;
}

/**
 * Estimativa conservadora de carga: cada grupo (host, cadência) gasta `ceil(alvos / interfacesPorRequisição)`
 * requisições GET por tick. O custo real é este ou menor (interfaces do grupo viajam na mesma PDU).
 */
export function estimateSnmpSelectiveLoad(
  hosts: ReadonlyArray<{ groups: ReadonlyArray<{ cadenceSeconds: number; interfaceIds: readonly string[] }> }>,
  options: { interfacesPerRequest?: number } = {},
): SnmpSelectiveLoadEstimate {
  const perRequest = Math.max(1, Math.round(options.interfacesPerRequest ?? SNMP_COLLECTION_LIMITS.defaultInterfacesPerRequest));
  const perCadence: Record<string, { interfaces: number; requestsPerMinute: number }> = {};
  let interfaces = 0;
  let groups = 0;
  let requestsPerMinute = 0;
  let hostsWithTargets = 0;
  for (const host of hosts) {
    let used = false;
    for (const group of host.groups) {
      const targets = group.interfaceIds.length;
      if (targets === 0) continue;
      const cadence = Math.max(1, Math.round(group.cadenceSeconds));
      const requests = Math.ceil(targets / perRequest) * (60 / cadence);
      interfaces += targets;
      groups += 1;
      requestsPerMinute += requests;
      used = true;
      const key = String(cadence);
      const bucket = perCadence[key] ?? { interfaces: 0, requestsPerMinute: 0 };
      bucket.interfaces += targets;
      bucket.requestsPerMinute += requests;
      perCadence[key] = bucket;
    }
    if (used) hostsWithTargets += 1;
  }
  return {
    interfaces,
    hosts: hostsWithTargets,
    groups,
    requestsPerMinute: round3(requestsPerMinute),
    requestsPerSecond: round3(requestsPerMinute / 60),
    perCadence: Object.fromEntries(
      Object.entries(perCadence)
        .sort(([left], [right]) => Number(left) - Number(right))
        .map(([key, value]) => [key, { interfaces: value.interfaces, requestsPerMinute: round3(value.requestsPerMinute) }]),
    ),
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** True quando a cadência está dentro dos limites de segurança e do orçamento configurado. */
export function snmpCollectionWithinBudget(estimate: SnmpSelectiveLoadEstimate, limits: { maxRequestsPerSecond: number }): boolean {
  return estimate.requestsPerSecond <= Math.max(0, limits.maxRequestsPerSecond) + 1e-9;
}

/** Vista agregada da configuração da instalação (GET settings). */
export interface SnmpCollectionSettingsView {
  operator: string;
  /** `false` = flag do servidor desligada (coleta seletiva não é executada; a configuração pode ser preparada). */
  enabled: boolean;
  normalCadenceSeconds: number;
  globalCadenceSeconds: number;
  globalOverrideSeconds: number | null;
  profiles: readonly number[];
  limits: {
    minCadenceSeconds: number;
    maxCadenceSeconds: number;
    stepSeconds: number;
    maxSelectiveInterfaces: number;
    maxSelectiveInterfacesPerHost: number;
    maxRequestsPerSecond: number;
    interfacesPerRequest: number;
  };
  load: SnmpSelectiveLoadEstimate;
  updatedAt: string | null;
  updatedById: string | null;
  permissions: { canManage: boolean };
}

export interface SnmpCollectionInterfaceView {
  interfaceId: string;
  deviceId: string;
  deviceName: string;
  hostname: string;
  interfaceName: string;
  alias: string;
  description: string;
  ifIndex: number;
  speedBps: number | null;
  operStatus: string;
  adminStatus: string;
  family: string;
  interfaceCadenceSeconds: number | null;
  deviceCadenceSeconds: number | null;
  globalCadenceSeconds: number | null;
  effectiveCadenceSeconds: number;
  source: SnmpCollectionSource;
  selective: boolean;
  observedCadenceSeconds: number | null;
  lastSampleAt: string | null;
  note: string | null;
  updatedAt: string | null;
}

export interface SnmpCollectionInterfacePage {
  operator: string;
  total: number;
  limit: number;
  offset: number;
  items: SnmpCollectionInterfaceView[];
  load: SnmpSelectiveLoadEstimate;
}

export interface SnmpCollectionDeviceView {
  deviceId: string;
  deviceName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  interfaces: number;
  selectiveInterfaces: number;
  deviceCadenceSeconds: number | null;
  /** Cadência que os filhos do equipamento herdam (equipamento → global → normal). */
  inheritedCadenceSeconds: number;
  inheritedSource: 'DEVICE' | 'GLOBAL' | 'DEFAULT';
  note: string | null;
  updatedAt: string | null;
  load: SnmpSelectiveLoadEstimate;
}

export interface SnmpCollectionDeviceListResponse {
  operator: string;
  devices: SnmpCollectionDeviceView[];
  load: SnmpSelectiveLoadEstimate;
}

export interface SnmpCollectionAssignItem {
  interfaceId: string;
  /** `null` = remover override individual (volta a herdar). */
  cadenceSeconds: number | null;
  note?: string | null;
}

export interface SnmpCollectionAssignResponse {
  operator: string;
  updated: number;
  removed: number;
  unchanged: number;
  load: SnmpSelectiveLoadEstimate;
}
