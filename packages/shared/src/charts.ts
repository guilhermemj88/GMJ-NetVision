/**
 * Módulo GRÁFICOS — contrato compartilhado (API, Web e exportação Grafana).
 *
 * Regras puras: catálogo de métricas, limites de consulta, escolha do intervalo de agrupamento e montagem honesta da série
 * (lacunas explícitas, cobertura e resolução efetiva). Nada aqui interpola, preenche com zero ou inventa valor.
 */

const MINUTE_S = 60;
const HOUR_S = 3_600;
const DAY_S = 86_400;
const DAY_MS = DAY_S * 1000;

// ---------------------------------------------------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------------------------------------------------

export type ChartEntityKind = 'INTERFACE' | 'DEVICE' | 'BGP_PEER' | 'VIRTUAL_INTERFACE';

export type ChartUnit = 'bps' | 'percent' | 'dBm' | 'count' | 'seconds' | 'prefixes' | 'sessions';

/** Como a métrica existe no banco. */
export type ChartHistoryKind =
  /** Série temporal gravada pela coleta. */
  | 'SERIES'
  /** Só o último valor (sem histórico gravado). */
  | 'CURRENT_ONLY';

/** Agregação de cada intervalo. `sum` só para contadores de eventos (erros/descartes). `last` só em valores atuais. */
export type ChartReducer = 'avg' | 'min' | 'max' | 'sum' | 'last';

export type ChartMetricGroup = 'INTERFACE' | 'OPTICAL' | 'BGP' | 'DEVICE' | 'PPPOE' | 'VIRTUAL_INTERFACE';

/**
 * IDs físicos/históricos já homologados. Esta lista é também o contrato fechado do AION/HERMES:
 * não acrescentar métricas virtuais aqui — elas vivem em `CHART_VIRTUAL_METRIC_IDS` e não alteram o digest das tools.
 */
export const CHART_METRIC_IDS = [
  'interface.traffic.rx_bps',
  'interface.traffic.tx_bps',
  'interface.utilization.rx_percent',
  'interface.utilization.tx_percent',
  'interface.errors.rx',
  'interface.errors.tx',
  'interface.discards.rx',
  'interface.discards.tx',
  'interface.optical.rx_dbm',
  'interface.optical.tx_dbm',
  'bgp.peer.received_prefixes',
  'bgp.peer.established_percent',
  'device.uptime.seconds',
  'device.cpu.percent',
  'device.ppp.online',
  'device.ppp.online_history',
] as const;

export const CHART_VIRTUAL_METRIC_IDS = ['virtual_interface.traffic.rx_bps', 'virtual_interface.traffic.tx_bps'] as const;
export type ChartVirtualMetricId = (typeof CHART_VIRTUAL_METRIC_IDS)[number];
export const CHART_ALL_METRIC_IDS = [...CHART_METRIC_IDS, ...CHART_VIRTUAL_METRIC_IDS] as const;

export type ChartMetricId = (typeof CHART_METRIC_IDS)[number] | ChartVirtualMetricId;

export function isChartVirtualMetric(id: string): id is ChartVirtualMetricId {
  return (CHART_VIRTUAL_METRIC_IDS as readonly string[]).includes(id);
}

export interface ChartMetricDefinition {
  id: ChartMetricId;
  label: string;
  group: ChartMetricGroup;
  entity: ChartEntityKind;
  unit: ChartUnit;
  history: ChartHistoryKind;
  reducers: readonly ChartReducer[];
  defaultReducer: ChartReducer;
  /** Maior período consultável desta métrica (independente da capacidade detectada na instalação). */
  maxRangeMs: number;
  /** Observação exibida ao operador (ex.: derivação, limitação conhecida). */
  note?: string;
}

/** Óptica, BGP, uptime e PPPoE não têm agregados horários: o período é limitado para proteger o banco (§2.2 da Fase 1). */
export const CHART_RAW_ONLY_MAX_RANGE_MS = 30 * DAY_MS;
/** Tráfego: amostras originais até 7 dias e agregados horários até 366 dias. */
export const CHART_TRAFFIC_MAX_RANGE_MS = 366 * DAY_MS;

const TRAFFIC_REDUCERS = ['avg', 'min', 'max'] as const;
const EVENT_REDUCERS = ['sum'] as const;
const GAUGE_REDUCERS = ['avg', 'min', 'max'] as const;
const CURRENT_REDUCERS = ['last'] as const;

export const CHART_METRICS: readonly ChartMetricDefinition[] = [
  { id: 'interface.traffic.rx_bps', label: 'Tráfego RX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'bps', history: 'SERIES', reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  { id: 'interface.traffic.tx_bps', label: 'Tráfego TX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'bps', history: 'SERIES', reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  {
    id: 'interface.utilization.rx_percent', label: 'Utilização RX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'percent', history: 'SERIES',
    reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS,
    note: 'Calculada sobre a velocidade ATUAL da interface: se a velocidade mudou, o passado é recalculado com o valor novo.',
  },
  {
    id: 'interface.utilization.tx_percent', label: 'Utilização TX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'percent', history: 'SERIES',
    reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS,
    note: 'Calculada sobre a velocidade ATUAL da interface: se a velocidade mudou, o passado é recalculado com o valor novo.',
  },
  { id: 'interface.errors.rx', label: 'Erros RX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'count', history: 'SERIES', reducers: EVENT_REDUCERS, defaultReducer: 'sum', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  { id: 'interface.errors.tx', label: 'Erros TX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'count', history: 'SERIES', reducers: EVENT_REDUCERS, defaultReducer: 'sum', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  { id: 'interface.discards.rx', label: 'Descartes RX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'count', history: 'SERIES', reducers: EVENT_REDUCERS, defaultReducer: 'sum', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  { id: 'interface.discards.tx', label: 'Descartes TX', group: 'INTERFACE', entity: 'INTERFACE', unit: 'count', history: 'SERIES', reducers: EVENT_REDUCERS, defaultReducer: 'sum', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  {
    id: 'interface.optical.rx_dbm', label: 'Potência óptica RX', group: 'OPTICAL', entity: 'INTERFACE', unit: 'dBm', history: 'SERIES',
    reducers: GAUGE_REDUCERS, defaultReducer: 'min', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
    note: 'Valor total da interface. A média de dBm é aritmética (escala logarítmica); para degradação use mínimo.',
  },
  {
    id: 'interface.optical.tx_dbm', label: 'Potência óptica TX', group: 'OPTICAL', entity: 'INTERFACE', unit: 'dBm', history: 'SERIES',
    reducers: GAUGE_REDUCERS, defaultReducer: 'min', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
    note: 'Valor total da interface. A média de dBm é aritmética (escala logarítmica); para degradação use mínimo.',
  },
  {
    id: 'bgp.peer.received_prefixes', label: 'Prefixos recebidos', group: 'BGP', entity: 'BGP_PEER', unit: 'prefixes', history: 'SERIES',
    reducers: GAUGE_REDUCERS, defaultReducer: 'min', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
  },
  {
    id: 'bgp.peer.established_percent', label: 'Sessão BGP estabelecida', group: 'BGP', entity: 'BGP_PEER', unit: 'percent', history: 'SERIES',
    reducers: ['avg'], defaultReducer: 'avg', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
    note: 'Percentual das amostras do intervalo em que a sessão estava Established.',
  },
  {
    id: 'device.uptime.seconds', label: 'Uptime', group: 'DEVICE', entity: 'DEVICE', unit: 'seconds', history: 'SERIES',
    reducers: ['max', 'min'], defaultReducer: 'max', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
    note: 'Uma queda brusca indica reinício do equipamento.',
  },
  {
    id: 'device.cpu.percent', label: 'CPU (valor atual)', group: 'DEVICE', entity: 'DEVICE', unit: 'percent', history: 'CURRENT_ONLY',
    reducers: CURRENT_REDUCERS, defaultReducer: 'last', maxRangeMs: 0,
    note: 'Sem histórico: a coleta grava apenas o último valor.',
  },
  {
    id: 'device.ppp.online', label: 'PPP online (valor atual)', group: 'PPPOE', entity: 'DEVICE', unit: 'sessions', history: 'CURRENT_ONLY',
    reducers: CURRENT_REDUCERS, defaultReducer: 'last', maxRangeMs: 0,
  },
  {
    id: 'device.ppp.online_history', label: 'PPP online (histórico)', group: 'PPPOE', entity: 'DEVICE', unit: 'sessions', history: 'SERIES',
    reducers: ['avg', 'min', 'max'], defaultReducer: 'max', maxRangeMs: CHART_RAW_ONLY_MAX_RANGE_MS,
    note: 'Agregados de 5 min do módulo PPPoE; disponível só com a migration e a flag de histórico habilitadas.',
  },
  { id: 'virtual_interface.traffic.rx_bps', label: 'Tráfego RX', group: 'VIRTUAL_INTERFACE', entity: 'VIRTUAL_INTERFACE', unit: 'bps', history: 'SERIES', reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
  { id: 'virtual_interface.traffic.tx_bps', label: 'Tráfego TX', group: 'VIRTUAL_INTERFACE', entity: 'VIRTUAL_INTERFACE', unit: 'bps', history: 'SERIES', reducers: TRAFFIC_REDUCERS, defaultReducer: 'avg', maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS },
];

const METRIC_INDEX = new Map(CHART_METRICS.map((metric) => [metric.id, metric]));

export function chartMetricDefinition(id: string): ChartMetricDefinition | null {
  return METRIC_INDEX.get(id as ChartMetricId) ?? null;
}

/** Motivos de indisponibilidade: sempre explícitos (uma série vazia nunca pode ser confundida com "não aconteceu nada"). */
export type ChartUnavailableReason =
  | 'METRIC_NOT_COLLECTED'
  | 'NO_HISTORY_CURRENT_ONLY'
  | 'RANGE_EXCEEDS_METRIC_LIMIT'
  | 'LONG_HISTORY_DISABLED'
  | 'HISTORY_STRUCTURE_MISSING'
  | 'PPPOE_HISTORY_DISABLED'
  | 'PPPOE_HISTORY_MIGRATION_PENDING'
  | 'PPP_NOT_SUPPORTED'
  | 'NO_INTERFACE_SPEED'
  | 'TARGET_NOT_FOUND'
  | 'DEMO_MODE_UNSUPPORTED'
  | 'VIRTUAL_INTERFACE_UNAVAILABLE'
  | 'BUSY'
  | 'TIMEOUT'
  | 'READ_FAILED';

export interface ChartCatalogEntry extends ChartMetricDefinition {
  /** Capacidade detectada NESTA instalação. */
  available: boolean;
  reason: ChartUnavailableReason | null;
  /** Período máximo efetivo nesta instalação (pode ser menor que `maxRangeMs`, ex.: sem histórico longo). */
  effectiveMaxRangeMs: number;
}

export interface ChartCatalogResponse {
  operator: string;
  generatedAt: string;
  limits: ChartQueryLimits;
  metrics: ChartCatalogEntry[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Limites
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartQueryLimits {
  maxQueriesPerRequest: number;
  maxDataPoints: number;
  minDataPoints: number;
  minRangeMs: number;
  maxRangeMs: number;
  /** Amostras originais de tráfego garantidas pela retenção. */
  rawTrafficWindowMs: number;
  /** Agregações multi-interface (soma) por pedido. */
  maxAggregatesPerRequest: number;
  /** Membros distintos por agregação. */
  maxAggregateMembers: number;
  /** Soma de consultas + fontes de agregação por pedido. */
  maxAggregateSourcesPerRequest: number;
  /** Seletores por pedido de resolução de inventário. */
  maxResolveSelectors: number;
}

export const CHART_QUERY_LIMITS: ChartQueryLimits = {
  maxQueriesPerRequest: 60,
  maxDataPoints: 1000,
  minDataPoints: 10,
  minRangeMs: 15 * MINUTE_S * 1000,
  maxRangeMs: CHART_TRAFFIC_MAX_RANGE_MS,
  rawTrafficWindowMs: 7 * DAY_MS,
  maxAggregatesPerRequest: 12,
  maxAggregateMembers: 32,
  maxAggregateSourcesPerRequest: 60,
  maxResolveSelectors: 256,
};

export const CHART_VARIABLE_LIMITS = { maxLimit: 200, defaultLimit: 50, maxOffset: 10_000, minQueryLength: 1 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Agrupamento
// ---------------------------------------------------------------------------------------------------------------------

/** Intervalos "redondos" (segundos), como no Grafana. */
export const CHART_BUCKET_LADDER_SECONDS = [
  MINUTE_S, 2 * MINUTE_S, 5 * MINUTE_S, 10 * MINUTE_S, 15 * MINUTE_S, 30 * MINUTE_S,
  HOUR_S, 2 * HOUR_S, 3 * HOUR_S, 6 * HOUR_S, 12 * HOUR_S, DAY_S,
] as const;

/** Agregados horários: só múltiplos de 1 h. */
export const CHART_HOURLY_BUCKET_LADDER_SECONDS = [HOUR_S, 2 * HOUR_S, 3 * HOUR_S, 6 * HOUR_S, 12 * HOUR_S, DAY_S] as const;

/**
 * Menor intervalo da escada que mantém o período em no máximo `maxDataPoints` pontos e não fica abaixo de `minBucketSeconds`
 * (a cadência da fonte: agrupar abaixo dela só fabricaria intervalos vazios).
 */
export function chooseChartBucketSeconds(
  spanMs: number,
  maxDataPoints: number,
  options: { minBucketSeconds?: number; ladder?: readonly number[] } = {},
): number {
  const ladder = options.ladder ?? CHART_BUCKET_LADDER_SECONDS;
  const points = Math.max(1, Math.floor(maxDataPoints));
  const needed = Math.max(spanMs / 1000 / points, options.minBucketSeconds ?? 0);
  return ladder.find((size) => size >= needed) ?? ladder[ladder.length - 1]!;
}

/** Alinha ao início do intervalo a partir de uma origem (ms). */
export function alignChartBucket(ms: number, bucketMs: number, originMs: number): number {
  return originMs + Math.floor((ms - originMs) / bucketMs) * bucketMs;
}

// ---------------------------------------------------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartQueryTarget {
  interfaceId?: string;
  deviceId?: string;
  bgpPeerId?: string;
  virtualInterfaceId?: string;
}

export interface ChartQueryItem {
  refId: string;
  metric: ChartMetricId;
  target: ChartQueryTarget;
  reducer?: ChartReducer;
}

/** Agregação multi-interface genérica: cada membro é resolvido pelo inventário da operadora. */
export type ChartAggregateOperation = 'sum';

export interface ChartAggregateSource {
  interfaceId: string;
}

/**
 * Soma séries de várias interfaces com o mesmo alinhamento temporal do pedido.
 * Um intervalo só recebe valor quando TODOS os membros têm amostra válida; ausência de amostra nunca vira zero.
 */
export interface ChartAggregateItem {
  refId: string;
  operation: ChartAggregateOperation;
  metric: ChartMetricId;
  sources: ChartAggregateSource[];
  reducer?: ChartReducer;
}

export const CHART_SUM_AGGREGATE_METRICS = ['interface.traffic.rx_bps', 'interface.traffic.tx_bps'] as const;
export type ChartSumAggregateMetricId = (typeof CHART_SUM_AGGREGATE_METRICS)[number];
export function isChartSumAggregateMetric(id: string): id is ChartSumAggregateMetricId {
  return (CHART_SUM_AGGREGATE_METRICS as readonly string[]).includes(id);
}

export interface ChartQueryRequest {
  /** ISO com fuso ou epoch em ms. */
  from: string | number;
  to: string | number;
  /** Minutos (local − UTC); alinha intervalos de 1 dia ao fuso de quem consulta. Brasília = −180. */
  tzOffsetMinutes?: number;
  maxDataPoints?: number;
  operator?: string;
  queries: ChartQueryItem[];
  aggregates?: ChartAggregateItem[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Resolução de inventário (catálogos declarativos por operadora)
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartResolveDeviceSelector {
  hostname: string;
}

export interface ChartResolveInterfaceSelector {
  hostname: string;
  name: string;
}

export interface ChartResolveRequest {
  devices?: string[];
  interfaces?: ChartResolveInterfaceSelector[];
}

export interface ChartResolvedDevice {
  selector: string;
  id: string;
  hostname: string;
  displayName: string | null;
  vendor: string | null;
  model: string | null;
  site: string | null;
  status: string;
  lastPollingAt: string | null;
  pppSupported: boolean;
  pppOnline: number | null;
  pppUpdatedAt: string | null;
}

export interface ChartResolvedInterface {
  selector: ChartResolveInterfaceSelector;
  id: string;
  deviceId: string;
  hostname: string;
  name: string;
  alias: string | null;
  speedBps: number | null;
  operStatus: string;
  adminStatus: string;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  opticalUpdatedAt: string | null;
}

export interface ChartResolveResponse {
  operator: string;
  devices: ChartResolvedDevice[];
  interfaces: ChartResolvedInterface[];
  missing: {
    devices: string[];
    interfaces: ChartResolveInterfaceSelector[];
  };
}

export type ChartSeriesSource = 'RAW' | 'HOURLY' | 'BUCKETED' | 'CURRENT';

export interface ChartTargetInfo {
  kind: ChartEntityKind;
  id: string;
  label: string;
  deviceId: string | null;
  hostname: string | null;
  site: string | null;
}

export interface ChartGap {
  from: string;
  to: string;
}

export interface ChartCoverage {
  /** Tempo coberto por dado (ms) ÷ duração do período. */
  percent: number;
  bucketsWithData: number;
  bucketsExpected: number;
}

export type ChartResultStatus = 'OK' | 'NO_DATA' | 'UNAVAILABLE' | 'ERROR';

/** Metadados de uma agregação multi-interface; sempre explícitos para o operador. */
export interface ChartAggregateInfo {
  operation: ChartAggregateOperation;
  /** Membros distintos considerados (fontes duplicadas removidas). */
  memberCount: number;
  duplicateSourcesRemoved: number;
  /** Intervalos em que todos os membros tinham amostra válida. */
  completeBuckets: number;
  /** Intervalos com pelo menos um membro com dado e outro sem dado: não foram somados. */
  incompleteBuckets: number;
  /** Intervalos do período sem nenhum membro com dado. */
  emptyBuckets: number;
  /** Membros sem nenhuma amostra válida no período. */
  noDataMembers: number;
  /** Intervalos completos alinhados pela última amostra dentro da cadência observada. */
  heldBuckets?: number;
  /** Início (epoch ms) dos intervalos completos que usaram ao menos uma amostra alinhada pela retenção. */
  alignedPoints?: number[];
}

export interface ChartVirtualInfo {
  virtualInterfaceId: string;
  name: string;
  description: string | null;
  cadenceSeconds: number;
  revisionVersion: number;
  state: string;
  fresh: boolean;
  lastSampleAt: string | null;
  lastCompleteBucketStart: string | null;
  membersExpected: number;
  membersPresent: number | null;
  alignedMembers: number | null;
  sourceQuality: 'COMPLETE' | 'ALIGNED' | 'HOURLY_APPROX' | null;
}

export interface ChartSeriesResult {
  refId: string;
  metric: ChartMetricId;
  status: ChartResultStatus;
  reason: ChartUnavailableReason | null;
  message: string | null;
  unit: ChartUnit;
  reducer: ChartReducer;
  target: ChartTargetInfo | null;
  source: ChartSeriesSource | null;
  /** Intervalo de agrupamento usado (null = valor atual). */
  bucketSeconds: number | null;
  /** Resolução real dos dados: maior entre o intervalo e a cadência observada da coleta. */
  resolutionSeconds: number | null;
  /** Somente intervalos COM dado: [epochMs do início do intervalo, valor]. */
  points: Array<[number, number]>;
  /** Trechos sem dado dentro do período (nunca preenchidos). */
  gaps: ChartGap[];
  coverage: ChartCoverage | null;
  /** Valor atual (métricas CURRENT_ONLY). */
  current: { value: number | null; at: string | null; ageSeconds: number | null } | null;
  /** Trechos que o leitor de agregados não leu (limite de leitura das amostras originais não agregadas). */
  skipped: ChartGap[];
  notes: string[];
  cached: boolean;
  /** Presente apenas em resultados de agregação multi-interface. */
  aggregate?: ChartAggregateInfo | null;
  /** Presente apenas em resultados de interface virtual. */
  virtual?: ChartVirtualInfo | null;
}

export interface ChartQueryResponse {
  operator: string;
  generatedAt: string;
  from: string;
  to: string;
  maxDataPoints: number;
  results: ChartSeriesResult[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Montagem honesta da série
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartBucketValue {
  /** Início do intervalo (ms). */
  t: number;
  value: number;
  /** Amostras que entraram no intervalo. */
  samples: number;
}

export interface AssembledChartSeries {
  points: Array<[number, number]>;
  gaps: Array<{ fromMs: number; toMs: number }>;
  coverage: ChartCoverage;
  resolutionSeconds: number;
}

/** Mediana do espaçamento entre intervalos com dado (cadência observada). `null` com menos de 2 pontos. */
export function observedSpacingMs(timestamps: readonly number[]): number | null {
  if (timestamps.length < 2) return null;
  const deltas: number[] = [];
  for (let index = 1; index < timestamps.length; index += 1) deltas.push(timestamps[index]! - timestamps[index - 1]!);
  deltas.sort((left, right) => left - right);
  return deltas[Math.floor((deltas.length - 1) / 2)]!;
}

/** Fator sobre a resolução a partir do qual a distância entre dois pontos é lacuna (e não cadência normal). */
export const CHART_GAP_FACTOR = 2.5;

/**
 * Ordena, descarta valores não finitos e calcula lacunas e cobertura. A resolução efetiva é o maior entre o intervalo e a cadência
 * observada: com coleta a cada ~6 min e intervalo de 1 min, cada ponto representa 6 min (e não 5 lacunas de 1 min).
 * Uma lacuna é qualquer trecho maior que `CHART_GAP_FACTOR × resolução` sem dado, inclusive no início e no fim do período.
 */
export function assembleChartSeries(
  buckets: readonly ChartBucketValue[],
  window: { fromMs: number; toMs: number; bucketMs: number; minResolutionMs?: number },
): AssembledChartSeries {
  const valid = buckets
    .filter((bucket) => Number.isFinite(bucket.value) && bucket.samples > 0 && bucket.t >= window.fromMs - window.bucketMs && bucket.t < window.toMs)
    .sort((left, right) => left.t - right.t);
  const points: Array<[number, number]> = valid.map((bucket) => [bucket.t, bucket.value]);
  const spacing = observedSpacingMs(points.map(([t]) => t));
  const resolutionMs = Math.max(window.bucketMs, window.minResolutionMs ?? 0, spacing ?? 0);
  const threshold = resolutionMs * CHART_GAP_FACTOR;
  const span = Math.max(1, window.toMs - window.fromMs);
  const gaps: Array<{ fromMs: number; toMs: number }> = [];

  if (!points.length) {
    gaps.push({ fromMs: window.fromMs, toMs: window.toMs });
  } else {
    const first = Math.max(points[0]![0], window.fromMs);
    if (first - window.fromMs > threshold) gaps.push({ fromMs: window.fromMs, toMs: first });
    for (let index = 1; index < points.length; index += 1) {
      const previousEnd = points[index - 1]![0] + window.bucketMs;
      const next = points[index]![0];
      if (next - points[index - 1]![0] > threshold) gaps.push({ fromMs: previousEnd, toMs: next });
    }
    const lastEnd = points[points.length - 1]![0] + window.bucketMs;
    if (window.toMs - lastEnd > threshold) gaps.push({ fromMs: lastEnd, toMs: window.toMs });
  }

  const missing = gaps.reduce((total, gap) => total + Math.max(0, Math.min(gap.toMs, window.toMs) - Math.max(gap.fromMs, window.fromMs)), 0);
  const expected = Math.max(1, Math.ceil(span / Math.max(window.bucketMs, resolutionMs)));
  return {
    points,
    gaps,
    coverage: {
      percent: Math.round(Math.max(0, Math.min(1, 1 - missing / span)) * 1000) / 10,
      bucketsWithData: points.length,
      bucketsExpected: expected,
    },
    resolutionSeconds: Math.round(resolutionMs / 1000),
  };
}

/** Remove fontes repetidas da agregação sem alterar a ordem; devolve a contagem descartada. */
export function dedupeAggregateSources<T extends { interfaceId: string }>(sources: readonly T[]): { unique: T[]; duplicatesRemoved: number } {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const source of sources) {
    if (!source.interfaceId || seen.has(source.interfaceId)) continue;
    seen.add(source.interfaceId);
    unique.push(source);
  }
  return { unique, duplicatesRemoved: sources.length - unique.length };
}

export interface AssembledAggregateSeries extends AssembledChartSeries {
  completeBuckets: number;
  incompleteBuckets: number;
  emptyBuckets: number;
  noDataMembers: number;
  /** Intervalos completos em que ao menos um membro usou a última amostra dentro da cadência observada. */
  heldBuckets: number;
  /** Início (epoch ms) de cada intervalo completo que usou ao menos uma amostra alinhada pela retenção. */
  alignedPoints: number[];
}

/**
 * Limite superior de retenção da última amostra para alinhar membros com cadências/offsets diferentes.
 * Evita transformar uma parada real (sem coleta por período prolongado) em série contínua.
 */
export const CHART_AGGREGATE_MAX_HOLD_MS = 15 * 60_000;

/**
 * Soma multi-interface com alinhamento temporal:
 * - todos os membros usam o mesmo intervalo/origem do pedido (o serviço já garante o mesmo plano);
 * - o valor do intervalo é a amostra do próprio intervalo ou, quando o membro tem cadência maior/offset
 *   diferente, a última amostra anterior dentro da cadência observada (limitada a 15 min);
 * - ausência real de amostra (além da tolerância) nunca vira zero: o intervalo fica incompleto e vira lacuna explícita;
 * - amostras com valor 0 são válidas e contribuem como zero.
 */
export function assembleSumAggregateSeries(
  members: readonly (readonly ChartBucketValue[])[],
  window: { fromMs: number; toMs: number; bucketMs: number; originMs: number; minResolutionMs?: number },
): AssembledAggregateSeries {
  const span = Math.max(1, window.toMs - window.fromMs);
  const bucketMs = Math.max(1, window.bucketMs);
  const resolutionMs = Math.max(bucketMs, window.minResolutionMs ?? 0);
  const gaps: Array<{ fromMs: number; toMs: number }> = [];
  const points: Array<[number, number]> = [];
  const baseToleranceMs = Math.max(bucketMs, window.minResolutionMs ?? 0);
  const maxHoldMs = Math.max(bucketMs, CHART_AGGREGATE_MAX_HOLD_MS);
  const memberSeries: Array<{ buckets: ChartBucketValue[]; toleranceMs: number }> = [];
  let noDataMembers = 0;

  for (const buckets of members) {
    const valid = buckets
      .filter((bucket) => Number.isFinite(bucket.value) && bucket.samples > 0 && bucket.t >= window.fromMs - bucketMs && bucket.t < window.toMs)
      .sort((left, right) => left.t - right.t);
    if (valid.length === 0) noDataMembers += 1;
    const spacing = observedSpacingMs(valid.map((bucket) => bucket.t));
    const toleranceMs = spacing === null
      ? baseToleranceMs
      : Math.max(baseToleranceMs, Math.min(spacing, maxHoldMs));
    memberSeries.push({ buckets: valid, toleranceMs });
  }

  const firstBucket = alignChartBucket(window.fromMs, bucketMs, window.originMs);
  const lastBucket = window.toMs;
  let completeBuckets = 0;
  let incompleteBuckets = 0;
  let emptyBuckets = 0;
  let heldBuckets = 0;
  let completeMs = 0;
  const alignedPoints: number[] = [];
  const addGap = (fromMs: number, toMs: number) => {
    const from = Math.max(fromMs, window.fromMs);
    const to = Math.min(toMs, window.toMs);
    if (to <= from) return;
    const last = gaps[gaps.length - 1];
    if (last && from <= last.toMs) last.toMs = Math.max(last.toMs, to);
    else gaps.push({ fromMs: from, toMs: to });
  };

  if (memberSeries.length === 0) {
    return {
      points: [],
      gaps: [{ fromMs: window.fromMs, toMs: window.toMs }],
      coverage: { percent: 0, bucketsWithData: 0, bucketsExpected: 0 },
      resolutionSeconds: Math.round(resolutionMs / 1000),
      completeBuckets: 0,
      incompleteBuckets: 0,
      emptyBuckets: 0,
      noDataMembers: 0,
      heldBuckets: 0,
      alignedPoints: [],
    };
  }

  const pointers = memberSeries.map(() => -1);
  let expectedBuckets = 0;
  for (let t = firstBucket; t < lastBucket; t += bucketMs) {
    expectedBuckets += 1;
    let present = 0;
    let sum = 0;
    let heldInSlot = 0;
    for (let index = 0; index < memberSeries.length; index += 1) {
      const member = memberSeries[index]!;
      let pointer = pointers[index]!;
      while (pointer + 1 < member.buckets.length && member.buckets[pointer + 1]!.t <= t) pointer += 1;
      pointers[index] = pointer;
      const bucket = pointer >= 0 ? member.buckets[pointer]! : null;
      if (!bucket) continue;
      if (bucket.t === t) {
        present += 1;
        sum += bucket.value;
      } else if (t - bucket.t <= member.toleranceMs) {
        present += 1;
        heldInSlot += 1;
        sum += bucket.value;
      }
    }
    const slotStart = Math.max(t, window.fromMs);
    const slotEnd = Math.min(t + bucketMs, window.toMs);
    if (present === memberSeries.length) {
      completeBuckets += 1;
      if (heldInSlot > 0) {
        heldBuckets += 1;
        alignedPoints.push(t);
      }
      completeMs += Math.max(0, slotEnd - slotStart);
      points.push([t, sum]);
    } else {
      if (present > 0) incompleteBuckets += 1;
      else emptyBuckets += 1;
      addGap(t, t + bucketMs);
    }
  }

  return {
    points,
    gaps,
    coverage: {
      percent: Math.round(Math.max(0, Math.min(1, completeMs / span)) * 1000) / 10,
      bucketsWithData: points.length,
      bucketsExpected: expectedBuckets,
    },
    resolutionSeconds: Math.round(resolutionMs / 1000),
    completeBuckets,
    incompleteBuckets,
    emptyBuckets,
    noDataMembers,
    heldBuckets,
    alignedPoints,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Variáveis (POP, equipamento, interface, peer)
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartVariableOption {
  value: string;
  text: string;
  /** Contexto mínimo para exibição (nunca credenciais nem endereços de gerência). */
  meta?: Record<string, string | number | boolean | null>;
}

export interface ChartVariableResponse {
  operator: string;
  kind: 'sites' | 'hosts' | 'interfaces' | 'bgp-peers' | 'virtual-interfaces';
  options: ChartVariableOption[];
  pagination: { limit: number; offset: number; returned: number; total: number; hasMore: boolean };
}
