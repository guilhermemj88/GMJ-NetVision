/**
 * Interfaces virtuais (métricas calculadas) — contrato puro partilhado entre API, Web e testes.
 *
 * Uma interface virtual é uma entidade própria, separada do inventário físico. Cada revisão tem membros
 * explícitos de interfaces reais; o histórico é materializado periodicamente e nunca substitui uma interface
 * física em topologia, descoberta SNMP ou inventário.
 */
import type { ChartPanelAggregate, ChartPanelDefinition, ChartPanelQuery } from './chart-dashboard';

export const VIRTUAL_INTERFACE_LIMITS = {
  maxPerOperator: 128,
  maxMembers: 32,
  minCadenceSeconds: 15,
  maxCadenceSeconds: 3_600,
  maxNameLength: 80,
  maxDescriptionLength: 500,
  /** Backfill automático inicial (horas completas/parciais disponíveis nos membros). */
  autoBackfillHours: 48,
  /** Retenção das amostras virtuais em resolução de cálculo: mesmo 7 dias + 24 h de folga do histórico bruto. */
  rawRetentionHours: 8 * 24,
  /** Período máximo de consulta/backfill (igual ao histórico longo de tráfego). */
  maxHistoryDays: 366,
  /** Tamanho máximo de um lote de backfill manual. */
  backfillBatchBuckets: 2_880,
  /** Tolerância máxima de alinhamento pela última amostra válida (15 min, como na agregação atual). */
  maxAlignmentToleranceMs: 15 * 60_000,
  /** Limite de amostras lidas por lote para manter o custo do backfill previsível. */
  backfillMaxMemberSamplesPerBatch: 250_000,
} as const;

export type VirtualInterfaceCadenceMode = 'AUTO' | 'MANUAL';
export type VirtualInterfaceCalculation = 'SUM_TRAFFIC';
export type VirtualInterfaceAlignmentMode = 'HOLD_WITHIN_CADENCE';
export type VirtualInterfaceSource = 'SCHEDULER' | 'BACKFILL_RAW' | 'BACKFILL_HOURLY';
export type VirtualInterfaceQuality = 'COMPLETE' | 'ALIGNED' | 'HOURLY_APPROX';
export type VirtualInterfaceState =
  | 'READY'
  | 'STALE'
  | 'NO_DATA'
  | 'DEGRADED'
  | 'BACKFILLING'
  | 'DISABLED'
  | 'BROKEN_MEMBERS'
  | 'PENDING';

export interface VirtualInterfaceMemberInput {
  interfaceId: string;
}

export interface VirtualInterfaceMemberSnapshot {
  interfaceId: string;
  deviceId: string;
  hostname: string;
  interfaceName: string;
  alias: string | null;
  description: string | null;
  order: number;
}

export interface VirtualInterfaceRevisionView {
  version: number;
  effectiveFrom: string;
  members: VirtualInterfaceMemberSnapshot[];
  alignmentMode: VirtualInterfaceAlignmentMode;
  createdAt: string;
  createdById: string | null;
  memberCount: number;
}

export interface VirtualInterfaceBackfillSummary {
  status: 'IDLE' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  from: string | null;
  to: string | null;
  processedBuckets: number;
  insertedBuckets: number;
  skippedBuckets: number;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface VirtualInterfaceAutoCadenceAudit {
  status: 'STABLE' | 'CANDIDATE' | 'CHANGED' | 'DATA_GAP' | 'CONFLICT';
  observedMemberSeconds: Record<string, number | null>;
  observedSeconds: number | null;
  proposedSeconds: number | null;
  candidateSeconds: number | null;
  candidateConfirmations: number;
  evaluations: number;
  windowMs: number;
  lastEvaluatedAt: string | null;
  lastChangedAt: string | null;
  /** Primeiro bucket da nova grade; buckets anteriores pertencem ao histórico e não são reescritos. */
  effectiveFrom: string | null;
  currentSeconds: number;
}

export interface VirtualInterfaceStatusView {
  state: VirtualInterfaceState;
  fresh: boolean;
  cadenceSeconds: number;
  observedCadenceSeconds?: number | null;
  cadenceAuto?: VirtualInterfaceAutoCadenceAudit | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastComputedBucketStart: string | null;
  lastCompleteBucketStart: string | null;
  lastSampleAt: string | null;
  ageSeconds: number | null;
  membersExpected: number;
  membersPresent: number | null;
  alignedMembers: number | null;
  errorCode: string | null;
  message: string | null;
  backfill: VirtualInterfaceBackfillSummary;
}

export interface VirtualInterfaceView {
  id: string;
  uid: string;
  operator: string;
  name: string;
  description: string | null;
  calculation: VirtualInterfaceCalculation;
  cadenceMode: VirtualInterfaceCadenceMode;
  cadenceSeconds: number;
  enabled: boolean;
  archived: boolean;
  version: number;
  currentRevision: VirtualInterfaceRevisionView;
  membersKey: string;
  status: VirtualInterfaceStatusView;
  createdAt: string;
  updatedAt: string;
  permissions: { canManage: boolean };
}

export interface VirtualInterfaceListResponse {
  operator: string;
  interfaces: VirtualInterfaceView[];
  pagination: { limit: number; offset: number; returned: number; total: number; hasMore: boolean };
  limits: typeof VIRTUAL_INTERFACE_LIMITS;
}

export interface VirtualInterfaceCandidatePanel {
  dashboardId: string;
  dashboardTitle: string;
  panelId: string;
  panelTitle: string;
  aggregateRefId: string;
  metric: 'virtual_interface.traffic.rx_bps' | 'virtual_interface.traffic.tx_bps';
  legend: string | null;
  reducer: string | null;
}

export interface VirtualInterfaceConversionCandidate {
  /** Hash estável do conjunto de interfaces (ordem normalizada). */
  key: string;
  membersKey: string;
  memberIds: string[];
  members: VirtualInterfaceMemberSnapshot[];
  suggestedName: string;
  priority: 'PRIORITY' | 'STANDARD';
  priorityProvider: string | null;
  panels: VirtualInterfaceCandidatePanel[];
  dashboardCount: number;
  panelCount: number;
  existingVirtualInterface: { id: string; name: string; status: VirtualInterfaceState } | null;
}

export interface VirtualInterfaceConversionValidation {
  ok: boolean;
  candidateKey: string;
  virtualInterfaceId: string | null;
  checks: Array<{
    metric: 'virtual_interface.traffic.rx_bps' | 'virtual_interface.traffic.tx_bps';
    refId: string;
    status: 'OK' | 'MISMATCH' | 'NO_DATA' | 'UNAVAILABLE' | 'SKIPPED';
    message: string;
    pointsCompared: number;
    maxAbsDifference: number | null;
  }>;
  message: string;
}

export interface VirtualInterfaceConversionApplyResponse {
  virtualInterface: VirtualInterfaceView;
  validation: VirtualInterfaceConversionValidation;
  updatedDashboards: Array<{ id: string; title: string; version: number; panelsConverted: number }>;
  skippedDashboards: Array<{ id: string; title: string; reason: string }>;
}

export interface VirtualInterfaceMemberSample {
  interfaceId: string;
  /** Epoch em ms. */
  timestamp: number;
  rxBps: number;
  txBps: number;
}

export interface VirtualInterfaceBucket {
  bucketStart: number;
  rxBps: number;
  txBps: number;
  memberCount: number;
  membersPresent: number;
  alignedMembers: number;
  quality: Exclude<VirtualInterfaceQuality, 'HOURLY_APPROX'>;
}

export interface VirtualInterfaceIncompleteBucket {
  bucketStart: number;
  membersPresent: number;
  missingMembers: string[];
}

export interface VirtualInterfaceCalcResult {
  buckets: VirtualInterfaceBucket[];
  incompleteBuckets: VirtualInterfaceIncompleteBucket[];
  completeBuckets: number;
  incompleteBucketCount: number;
  emptyBucketCount: number;
  noDataMembers: number;
}

const EPSILON = 1e-9;

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Arredonda para baixo ao início do bucket virtual (UTC, cadência fixa). */
export function alignVirtualBucketStart(timestampMs: number, cadenceSeconds: number): number {
  const cadenceMs = Math.max(1, Math.round(cadenceSeconds)) * 1000;
  return Math.floor(timestampMs / cadenceMs) * cadenceMs;
}

export function virtualInterfaceCadenceMs(cadenceSeconds: number): number {
  return Math.max(1, Math.round(cadenceSeconds)) * 1000;
}

/** Escada canônica da cadência das interfaces virtuais; inclui 60 s para a futura coleta seletiva. */
export const VIRTUAL_CADENCE_LADDER = [15, 30, 60, 120, 180, 240, 300, 360, 600, 900, 1_800, 3_600] as const;

export const VIRTUAL_AUTO_CADENCE_DEFAULTS = {
  /** Intervalo mínimo entre reavaliações da cadência automática. */
  evaluationIntervalMs: 10 * 60_000,
  /** Número de avaliações consecutivas com a mesma proposta antes de aplicar. */
  confirmations: 3,
  /** Variação mínima para considerar mudança entre degraus canônicos. */
  minChangeRatio: 0.15,
  /** Cooldown após uma mudança para evitar oscilações. */
  cooldownMs: 60 * 60_000,
  minWindowMs: 2 * 60 * 60_000,
  maxWindowMs: 24 * 60 * 60_000,
} as const;

/** Normaliza uma cadência para o degrau canônico mais próximo (empate favorece o menor). */
export function snapVirtualCadenceSeconds(seconds: number): number {
  const clamped = Math.min(
    VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds,
    Math.max(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds, seconds),
  );
  let best: number = VIRTUAL_CADENCE_LADDER[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const step of VIRTUAL_CADENCE_LADDER) {
    const distance = Math.abs(step - clamped);
    if (distance < bestDistance) {
      best = step;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Mediana robusta do espaçamento efetivo (segundos) a partir de timestamps válidos; null se houver menos de 2.
 * Lacunas maiores que 2,5x a mediana inicial (paradas/restarts) são descartadas para não distorcer a cadência.
 */
export function observedCadenceSeconds(timestamps: readonly number[]): number | null {
  const unique = [...new Set(timestamps.filter((value) => Number.isFinite(value)).map((value) => Math.round(value)))].sort((left, right) => left - right);
  if (unique.length < 2) return null;
  const deltas: number[] = [];
  for (let index = 1; index < unique.length; index += 1) {
    const delta = unique[index]! - unique[index - 1]!;
    if (delta > 0) deltas.push(delta);
  }
  if (deltas.length === 0) return null;
  const medianOf = (values: number[]): number => {
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.floor((sorted.length - 1) / 2)]!;
  };
  const initial = medianOf(deltas);
  const filtered = deltas.filter((delta) => delta <= initial * 2.5);
  // A mediana é sempre um dos deltas, portanto `filtered` nunca fica vazio.
  const median = medianOf(filtered);
  return Math.max(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds, Math.ceil(median / 1000));
}

/**
 * Cadência automática: usa a cadência efetiva mais lenta entre os membros (snap para a escada canônica)
 * para não criar pontos artificiais quando um membro coleta a cada 5 min, por exemplo.
 * Sem histórico observado, usa a cadência configurada do poller.
 */
export function chooseVirtualCadenceSeconds(
  memberEffectiveSeconds: ReadonlyArray<number | null | undefined>,
  fallbackSeconds: number,
): number {
  const known = memberEffectiveSeconds.filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
  const raw = known.length > 0 ? Math.max(...known) : fallbackSeconds;
  return snapVirtualCadenceSeconds(Math.ceil(raw));
}

/** Tolerância de alinhamento justificada pela cadência real do membro e limitada a 15 min. */
export function memberAlignmentToleranceMs(cadenceSeconds: number, memberEffectiveSeconds?: number | null): number {
  const cadenceMs = virtualInterfaceCadenceMs(cadenceSeconds);
  const memberMs = memberEffectiveSeconds ? virtualInterfaceCadenceMs(memberEffectiveSeconds) : cadenceMs;
  return Math.min(VIRTUAL_INTERFACE_LIMITS.maxAlignmentToleranceMs, Math.max(cadenceMs, memberMs));
}

/**
 * Cálculo determinístico de uma interface virtual de soma de tráfego.
 *
 * - Cada membro contribui com a média das amostras válidas dentro do bucket;
 * - Se o membro não tem amostra no bucket, aceita a última amostra válida anterior dentro da tolerância,
 *   marcando o bucket como alinhado (`alignedMembers`);
 * - Só existe bucket completo quando todos os membros têm valor; ausência vira lacuna, nunca zero;
 * - Zero finito é uma amostra válida.
 */
export function computeVirtualTrafficBuckets(input: {
  members: readonly string[];
  cadenceSeconds: number;
  fromMs: number;
  toMs: number;
  samples: readonly VirtualInterfaceMemberSample[];
  /** Tolerância por membro (ms); padrão: tolerância derivada da cadência. */
  memberTolerancesMs?: Readonly<Record<string, number>>;
}): VirtualInterfaceCalcResult {
  const members = [...new Set(input.members.filter(Boolean))];
  const cadenceMs = virtualInterfaceCadenceMs(input.cadenceSeconds);
  const fromMs = alignVirtualBucketStart(input.fromMs, input.cadenceSeconds);
  const toMs = Math.min(input.toMs, Number.MAX_SAFE_INTEGER);
  const result: VirtualInterfaceCalcResult = {
    buckets: [],
    incompleteBuckets: [],
    completeBuckets: 0,
    incompleteBucketCount: 0,
    emptyBucketCount: 0,
    noDataMembers: 0,
  };
  if (members.length === 0 || toMs <= fromMs) return result;

  const byMember = new Map<string, VirtualInterfaceMemberSample[]>();
  for (const member of members) byMember.set(member, []);
  for (const sample of input.samples) {
    const list = byMember.get(sample.interfaceId);
    if (!list || !Number.isFinite(sample.timestamp) || !isFiniteNumber(sample.rxBps) || !isFiniteNumber(sample.txBps)) continue;
    list.push(sample);
  }
  for (const list of byMember.values()) list.sort((left, right) => left.timestamp - right.timestamp);
  const tolerances = new Map<string, number>();
  for (const member of members) {
    tolerances.set(member, input.memberTolerancesMs?.[member] ?? memberAlignmentToleranceMs(input.cadenceSeconds));
  }
  const membersWithSamples = new Set<string>();
  for (const member of members) if ((byMember.get(member)?.length ?? 0) > 0) membersWithSamples.add(member);
  result.noDataMembers = members.filter((member) => !membersWithSamples.has(member)).length;

  const pointers = new Map<string, number>();
  for (const member of members) pointers.set(member, -1);

  for (let bucketStart = fromMs; bucketStart + cadenceMs <= toMs; bucketStart += cadenceMs) {
    const bucketEnd = bucketStart + cadenceMs;
    const values: Array<{ rx: number; tx: number; aligned: boolean }> = [];
    const missing: string[] = [];
    let alignedMembers = 0;
    for (const member of members) {
      const samples = byMember.get(member)!;
      let pointer = pointers.get(member)!;
      while (pointer + 1 < samples.length && samples[pointer + 1]!.timestamp < bucketStart) pointer += 1;
      pointers.set(member, pointer);
      let ownRx = 0;
      let ownTx = 0;
      let ownCount = 0;
      let scan = pointer + 1;
      while (scan < samples.length && samples[scan]!.timestamp < bucketEnd) {
        if (samples[scan]!.timestamp >= bucketStart) {
          ownRx += samples[scan]!.rxBps;
          ownTx += samples[scan]!.txBps;
          ownCount += 1;
        }
        scan += 1;
      }
      if (ownCount > 0) {
        values.push({ rx: ownRx / ownCount, tx: ownTx / ownCount, aligned: false });
        continue;
      }
      const previous = pointer >= 0 ? samples[pointer] ?? null : null;
      if (previous && bucketStart - previous.timestamp <= tolerances.get(member)!) {
        values.push({ rx: previous.rxBps, tx: previous.txBps, aligned: true });
        alignedMembers += 1;
        continue;
      }
      missing.push(member);
    }
    if (missing.length === 0) {
      const rx = values.reduce((total, item) => total + item.rx, 0);
      const tx = values.reduce((total, item) => total + item.tx, 0);
      result.buckets.push({
        bucketStart,
        rxBps: rx,
        txBps: tx,
        memberCount: members.length,
        membersPresent: members.length,
        alignedMembers,
        quality: alignedMembers > 0 ? 'ALIGNED' : 'COMPLETE',
      });
      result.completeBuckets += 1;
    } else {
      const membersPresent = members.length - missing.length;
      result.incompleteBucketCount += 1;
      if (membersPresent === 0) result.emptyBucketCount += 1;
      result.incompleteBuckets.push({ bucketStart, membersPresent, missingMembers: missing });
    }
  }
  return result;
}

/** Garante que um `reducer` do painel seja compatível com a validação de equivalência (só avg por agora). */
export function isVirtualInterfaceEquivalentReducer(reducer: string | null | undefined): boolean {
  return reducer === undefined || reducer === null || reducer === '' || reducer === 'avg';
}

/** Hash estável (64 hex) de um conjunto de IDs ordenado; usado para identificar agregações idênticas. */
export function virtualMembersKey(memberIds: readonly string[]): string {
  const canonical = [...new Set(memberIds.filter(Boolean))].sort().join('\u0000');
  // FNV-1a de 64 bits em duas metades para não depender de API de criptografia no browser.
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let index = 0; index < canonical.length; index += 1) {
    const code = BigInt(canonical.charCodeAt(index));
    h1 ^= code;
    h1 = BigInt.asUintN(64, h1 * 0x100000001b3n);
    h2 = BigInt.asUintN(64, h2 * 0x100000001b3n) ^ code;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

export function virtualMembersKeyFromSnapshot(members: readonly VirtualInterfaceMemberSnapshot[]): string {
  return virtualMembersKey(members.map((member) => member.interfaceId));
}

/** Validação de tamanho de diferença para equivalência de séries (valores em bps). */
export function virtualSeriesValuesEquivalent(left: number, right: number): boolean {
  const tolerance = Math.max(1e-6, Math.max(Math.abs(left), Math.abs(right)) * 1e-9);
  return Math.abs(left - right) <= tolerance;
}

export function virtualSeriesInsideEpsilon(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1, Math.abs(left) * 1e-6) + EPSILON;
}

const PRIORITY_PROVIDERS: ReadonlyArray<{ provider: string; pattern: RegExp }> = [
  { provider: 'TUDDO', pattern: /\bTUDDO\b/i },
  { provider: 'CIRION', pattern: /\b(?:CIRION|LEVEL3|LEVEL\s*3)\b/i },
  { provider: 'SEABORN', pattern: /\bSEABORN\b/i },
  { provider: 'COMPUTIZE', pattern: /\b(?:COMPUTIZE|CPTZ)\b/i },
  { provider: 'NETFLIX', pattern: /\bNETFLIX\b/i },
];

export function virtualProviderPriority(text: string): { priority: 'PRIORITY' | 'STANDARD'; provider: string | null } {
  for (const entry of PRIORITY_PROVIDERS) if (entry.pattern.test(text)) return { priority: 'PRIORITY', provider: entry.provider };
  return { priority: 'STANDARD', provider: null };
}

/** Nome sugerido estável para candidato de conversão; nunca substitui um nome escolhido pelo ADMIN. */
export function suggestVirtualInterfaceName(input: { provider: string | null; panelTitles: readonly string[]; legends: readonly string[]; memberIds: readonly string[] }): string {
  if (input.provider) return `${input.provider}-TOTAL`.slice(0, VIRTUAL_INTERFACE_LIMITS.maxNameLength);
  const base = [...input.panelTitles, ...input.legends].find((text) => text.trim()) ?? `VIRTUAL-${input.memberIds.length}`;
  const normalized = base
    .replace(/^Tráfego agregado\s*·\s*/i, '')
    .replace(/\b(?:RX|TX|agregado|soma|total)\b/gi, '')
    .replace(/[^A-Za-z0-9À-ÿ]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase();
  const prefix = normalized || `VIRTUAL-${input.memberIds.length}`;
  return (prefix.endsWith('-TOTAL') ? prefix : `${prefix}-TOTAL`).slice(0, VIRTUAL_INTERFACE_LIMITS.maxNameLength);
}

export function virtualMetricForAggregate(metric: ChartPanelAggregate['metric']): 'virtual_interface.traffic.rx_bps' | 'virtual_interface.traffic.tx_bps' {
  return metric === 'interface.traffic.tx_bps' ? 'virtual_interface.traffic.tx_bps' : 'virtual_interface.traffic.rx_bps';
}

/**
 * Converte, num painel, apenas as agregações cujo conjunto de membros coincide com o candidato.
 * Preserva título, descrição, posição, seção, períodos, cores, estilos, limites e todas as demais consultas.
 */
export function convertPanelAggregatesToVirtual(
  panel: ChartPanelDefinition,
  virtualInterfaceId: string,
  membersKey: string,
): { panel: ChartPanelDefinition; converted: number } {
  const aggregates = panel.aggregates ?? [];
  if (aggregates.length === 0) return { panel, converted: 0 };
  const convertedQueries: ChartPanelQuery[] = [];
  const kept: ChartPanelAggregate[] = [];
  for (const aggregate of aggregates) {
    const key = virtualMembersKey(aggregate.sources.map((source) => source.interfaceId));
    if (key !== membersKey) {
      kept.push(aggregate);
      continue;
    }
    convertedQueries.push({
      refId: aggregate.refId,
      metric: virtualMetricForAggregate(aggregate.metric),
      target: { virtualInterfaceId },
      ...(aggregate.reducer ? { reducer: aggregate.reducer } : {}),
      ...(aggregate.legend ? { legend: aggregate.legend } : {}),
    });
  }
  if (convertedQueries.length === 0) return { panel, converted: 0 };
  const { aggregates: _aggregates, ...rest } = panel;
  return {
    panel: {
      ...rest,
      queries: [...panel.queries, ...convertedQueries],
      ...(kept.length > 0 ? { aggregates: kept } : {}),
    },
    converted: convertedQueries.length,
  };
}

export function virtualMemberSetKeyFromIds(memberIds: readonly string[]): string {
  return virtualMembersKey(memberIds);
}
