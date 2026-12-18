/**
 * Consulta temporal declarativa do módulo GRÁFICOS.
 *
 * Fluxo: valida → resolve alvos (inventário) → planeja fonte e intervalo por família → lê (deduplicado, com cache e limitador) →
 * monta a série honesta (só intervalos com dado, lacunas explícitas, cobertura e resolução efetiva).
 * Nenhum valor é interpolado ou preenchido com zero; toda ausência tem motivo.
 */
import {
  CHART_HOURLY_BUCKET_LADDER_SECONDS,
  CHART_QUERY_LIMITS,
  HISTORY_RANGE_ERROR_MESSAGES,
  alignChartBucket,
  assembleChartSeries,
  assembleSumAggregateSeries,
  chartMetricDefinition,
  chooseChartBucketSeconds,
  dedupeAggregateSources,
  historyBucketOrigin,
  isChartSumAggregateMetric,
  validateHistoryRange,
  type ChartAggregateItem,
  type ChartBucketValue,
  type ChartCatalogEntry,
  type ChartCatalogResponse,
  type ChartMetricDefinition,
  type ChartMetricId,
  type ChartQueryItem,
  type ChartQueryResponse,
  type ChartReducer,
  type ChartSeriesResult,
  type ChartSeriesSource as ChartSeriesSourceKind,
  type ChartTargetInfo,
  type ChartUnavailableReason,
  type ChartVirtualInfo,
  CHART_METRICS,
} from '@gmj/shared';
import { HistoryBusyError, createHistoryQueryLimiter, isHistoryTimeoutError, type HistoryQueryLimiter } from '../metrics-retention/history-query-guard';
import { HistoryStructureMissingError } from '../metrics-retention/history-reader';
import { ChartCache } from './chart-cache';
import type {
  BgpBucket,
  BgpPeerTarget,
  ChartInventory,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartVirtualInterfaceLookup,
  ChartWindow,
  DeviceTarget,
  GaugeBucket,
  InterfaceTarget,
  OpticalBucket,
  TrafficBucket,
  VirtualInterfaceTarget,
  VirtualTrafficBucket,
  VirtualTrafficResult,
} from './chart-source';

const HOUR_MS = 3_600_000;
/** Janela das amostras originais de tráfego + a mesma folga do histórico por período. */
const RAW_TRAFFIC_WINDOW_MS = CHART_QUERY_LIMITS.rawTrafficWindowMs + HOUR_MS;

export const CHART_MAX_CONCURRENT = 3;
export const CHART_MAX_QUEUED = 48;
export const CHART_QUEUE_TIMEOUT_MS = 5_000;

type Family = 'traffic' | 'virtual-traffic' | 'optical' | 'bgp' | 'uptime' | 'ppp-history' | 'current';

const FAMILY: Record<ChartMetricId, Family> = {
  'interface.traffic.rx_bps': 'traffic',
  'interface.traffic.tx_bps': 'traffic',
  'interface.utilization.rx_percent': 'traffic',
  'interface.utilization.tx_percent': 'traffic',
  'interface.errors.rx': 'traffic',
  'interface.errors.tx': 'traffic',
  'interface.discards.rx': 'traffic',
  'interface.discards.tx': 'traffic',
  'interface.optical.rx_dbm': 'optical',
  'interface.optical.tx_dbm': 'optical',
  'bgp.peer.received_prefixes': 'bgp',
  'bgp.peer.established_percent': 'bgp',
  'device.uptime.seconds': 'uptime',
  'device.cpu.percent': 'current',
  'device.ppp.online': 'current',
  'device.ppp.online_history': 'ppp-history',
  'virtual_interface.traffic.rx_bps': 'virtual-traffic',
  'virtual_interface.traffic.tx_bps': 'virtual-traffic',
};

export interface ChartQueryServiceOptions {
  source: ChartSeriesSource;
  inventory: ChartInventory;
  operator: string;
  /** `SNMP_LONG_HISTORY_ENABLED`: agregados horários (períodos além de 7 dias). */
  longHistoryEnabled: boolean;
  /** `PPPOE_HISTORY_ENABLED`. */
  pppoeHistoryEnabled: boolean;
  /** Cadência configurada do poll SNMP (s): menor intervalo para tráfego, BGP e uptime. */
  pollIntervalSeconds: number;
  /** Cadência da óptica (s). */
  opticalIntervalSeconds: number;
  /** Alvos de interfaces virtuais da operadora (somente leitura). */
  virtualInterfaces?: ChartVirtualInterfaceLookup;
  limiter?: HistoryQueryLimiter;
  cache?: ChartCache;
  now?: () => number;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export interface NormalizedChartRequest {
  fromMs: number;
  toMs: number;
  tzOffsetMinutes: number;
  maxDataPoints: number;
  queries: ChartQueryItem[];
  aggregates?: ChartAggregateItem[];
}

export interface ChartRequestIssue {
  path: string;
  message: string;
}

const REASON_MESSAGES: Record<ChartUnavailableReason, string> = {
  METRIC_NOT_COLLECTED: 'A coleta não grava esta métrica para este alvo.',
  NO_HISTORY_CURRENT_ONLY: 'Métrica sem histórico: apenas o valor atual é conhecido.',
  RANGE_EXCEEDS_METRIC_LIMIT: 'O período pedido excede o limite desta métrica. Reduza o período.',
  LONG_HISTORY_DISABLED: 'Períodos além de 7 dias exigem o histórico de longo prazo, que não está habilitado nesta instalação.',
  HISTORY_STRUCTURE_MISSING: 'Os agregados horários não existem neste banco.',
  PPPOE_HISTORY_DISABLED: 'O histórico de PPP online não está habilitado nesta instalação.',
  PPPOE_HISTORY_MIGRATION_PENDING: 'A estrutura do histórico de PPP online ainda não foi criada neste banco.',
  PPP_NOT_SUPPORTED: 'Este equipamento não tem contador PPP coletado.',
  NO_INTERFACE_SPEED: 'A interface não tem velocidade conhecida: não há como calcular a utilização.',
  TARGET_NOT_FOUND: 'Alvo não encontrado (removido ou de outra instalação).',
  DEMO_MODE_UNSUPPORTED: 'Indisponível no modo de demonstração.',
  BUSY: 'Muitas consultas de gráficos em andamento. Tente novamente em instantes.',
  TIMEOUT: 'A consulta excedeu o tempo limite. Reduza o período ou o número de séries.',
  READ_FAILED: 'Falha ao ler a série. Tente novamente; se persistir, verifique o log da API.',
  VIRTUAL_INTERFACE_UNAVAILABLE: 'A interface virtual não está disponível nesta instalação ou foi arquivada/desativada.',
};

interface Plan {
  family: Family;
  source: Exclude<ChartSeriesSourceKind, 'CURRENT'>;
  bucketMs: number;
  originMs: number;
  fromAlignedMs: number;
  minResolutionMs: number;
}

interface TargetBundle {
  iface?: InterfaceTarget | null;
  device?: DeviceTarget | null;
  peer?: BgpPeerTarget | null;
  virtual?: VirtualInterfaceTarget | null;
}

type FetchOutcome<T> = { ok: true; value: T; cached: boolean } | { ok: false; reason: ChartUnavailableReason; error: boolean };

export class ChartQueryService {
  private readonly limiter: HistoryQueryLimiter;
  readonly cache: ChartCache;
  private readonly now: () => number;

  constructor(private readonly options: ChartQueryServiceOptions) {
    this.limiter = options.limiter ?? createHistoryQueryLimiter({ maxConcurrent: CHART_MAX_CONCURRENT, maxQueued: CHART_MAX_QUEUED, queueTimeoutMs: CHART_QUEUE_TIMEOUT_MS });
    this.cache = options.cache ?? new ChartCache();
    this.now = options.now ?? Date.now;
  }

  get operator(): string {
    return this.options.operator;
  }

  // ------------------------------------------------------------------ catálogo

  async catalog(): Promise<ChartCatalogResponse> {
    const caps = await this.options.source.capabilities();
    return {
      operator: this.options.operator,
      generatedAt: new Date(this.now()).toISOString(),
      limits: CHART_QUERY_LIMITS,
      metrics: CHART_METRICS.map((metric) => this.catalogEntry(metric, caps)),
    };
  }

  private catalogEntry(metric: ChartMetricDefinition, caps: ChartSourceCapabilities): ChartCatalogEntry {
    const entry = (available: boolean, reason: ChartUnavailableReason | null, effectiveMaxRangeMs = metric.maxRangeMs): ChartCatalogEntry => ({
      ...metric,
      available,
      reason,
      effectiveMaxRangeMs,
    });
    const family = FAMILY[metric.id];
    if (family === 'traffic') {
      const long = this.options.longHistoryEnabled && caps.hourlyTraffic;
      return entry(true, null, long ? metric.maxRangeMs : CHART_QUERY_LIMITS.rawTrafficWindowMs);
    }
    if (family === 'virtual-traffic') {
      if (caps.demo) return entry(false, 'DEMO_MODE_UNSUPPORTED', 0);
      if (!caps.virtualInterfaces || !this.options.source.virtualTrafficRaw || !this.options.source.virtualTrafficHourly) {
        return entry(false, 'VIRTUAL_INTERFACE_UNAVAILABLE', 0);
      }
      return entry(true, null, this.options.longHistoryEnabled ? metric.maxRangeMs : CHART_QUERY_LIMITS.rawTrafficWindowMs);
    }
    if (family === 'ppp-history') {
      if (!this.options.pppoeHistoryEnabled) return entry(false, 'PPPOE_HISTORY_DISABLED', 0);
      if (!caps.pppoeHistoryTable) return entry(false, 'PPPOE_HISTORY_MIGRATION_PENDING', 0);
    }
    return entry(true, null);
  }

  // ------------------------------------------------------------------ validação

  /** Regras que dependem do catálogo (o formato já foi validado pela rota). */
  validate(request: NormalizedChartRequest): ChartRequestIssue[] {
    const issues: ChartRequestIssue[] = [];
    const rangeError = validateHistoryRange(request.fromMs, request.toMs, this.now());
    if (rangeError) issues.push({ path: 'from', message: HISTORY_RANGE_ERROR_MESSAGES[rangeError] });
    const refIds = new Set<string>();
    request.queries.forEach((query, index) => {
      const definition = chartMetricDefinition(query.metric);
      if (!definition) {
        issues.push({ path: `queries.${index}.metric`, message: 'Métrica desconhecida.' });
        return;
      }
      if (refIds.has(query.refId)) issues.push({ path: `queries.${index}.refId`, message: 'refId repetido.' });
      refIds.add(query.refId);
      const reducer = query.reducer ?? definition.defaultReducer;
      if (!definition.reducers.includes(reducer)) {
        issues.push({ path: `queries.${index}.reducer`, message: `Agregação inválida para ${definition.id}: use ${definition.reducers.join(', ')}.` });
      }
      const expected =
        definition.entity === 'INTERFACE'
          ? 'interfaceId'
          : definition.entity === 'DEVICE'
            ? 'deviceId'
            : definition.entity === 'VIRTUAL_INTERFACE'
              ? 'virtualInterfaceId'
              : 'bgpPeerId';
      const given = Object.entries(query.target).filter(([, value]) => typeof value === 'string' && value.length > 0).map(([key]) => key);
      if (given.length !== 1 || given[0] !== expected) {
        issues.push({ path: `queries.${index}.target`, message: `A métrica ${definition.id} exige exatamente o alvo ${expected}.` });
      }
    });
    const aggregates = request.aggregates ?? [];
    if (request.queries.length === 0 && aggregates.length === 0) {
      issues.push({ path: 'queries', message: 'Informe ao menos uma consulta ou agregação.' });
    }
    if (aggregates.length > CHART_QUERY_LIMITS.maxAggregatesPerRequest) {
      issues.push({ path: 'aggregates', message: `No máximo ${CHART_QUERY_LIMITS.maxAggregatesPerRequest} agregações por pedido.` });
    }
    let aggregateSourceCount = 0;
    aggregates.forEach((aggregate, index) => {
      const definition = chartMetricDefinition(aggregate.metric);
      if (!definition) {
        issues.push({ path: `aggregates.${index}.metric`, message: 'Métrica desconhecida.' });
        return;
      }
      if (!isChartSumAggregateMetric(aggregate.metric)) {
        issues.push({ path: `aggregates.${index}.metric`, message: 'Só tráfego RX/TX pode ser somado entre interfaces.' });
      }
      if (definition.entity !== 'INTERFACE') {
        issues.push({ path: `aggregates.${index}.metric`, message: 'A agregação exige uma métrica de interface.' });
      }
      if (aggregate.operation !== 'sum') {
        issues.push({ path: `aggregates.${index}.operation`, message: 'Operação de agregação não permitida.' });
      }
      if (refIds.has(aggregate.refId)) issues.push({ path: `aggregates.${index}.refId`, message: 'refId repetido.' });
      refIds.add(aggregate.refId);
      const reducer = aggregate.reducer ?? definition.defaultReducer;
      if (!definition.reducers.includes(reducer)) {
        issues.push({ path: `aggregates.${index}.reducer`, message: `Agregação inválida para ${definition.id}: use ${definition.reducers.join(', ')}.` });
      }
      if (!Array.isArray(aggregate.sources) || aggregate.sources.length < 1 || aggregate.sources.length > CHART_QUERY_LIMITS.maxAggregateMembers) {
        issues.push({ path: `aggregates.${index}.sources`, message: `De 1 a ${CHART_QUERY_LIMITS.maxAggregateMembers} interfaces por agregação.` });
        return;
      }
      aggregateSourceCount += aggregate.sources.length;
      const unique = new Set(aggregate.sources.map((source) => source.interfaceId).filter((id) => typeof id === 'string' && id.length > 0));
      if (unique.size === 0) issues.push({ path: `aggregates.${index}.sources`, message: 'Informe ao menos uma interface válida.' });
    });
    if (request.queries.length + aggregateSourceCount > CHART_QUERY_LIMITS.maxAggregateSourcesPerRequest) {
      issues.push({ path: 'aggregates', message: `Consultas e fontes de agregação somam no máximo ${CHART_QUERY_LIMITS.maxAggregateSourcesPerRequest} por pedido.` });
    }
    return issues;
  }

  // ------------------------------------------------------------------ consulta

  async query(request: NormalizedChartRequest): Promise<ChartQueryResponse> {
    const nowMs = this.now();
    const toMs = Math.min(request.toMs, nowMs);
    const caps = await this.options.source.capabilities();
    const aggregates = request.aggregates ?? [];
    const targets = await this.resolveTargets(request.queries, aggregates);
    const inflight = new Map<string, Promise<FetchOutcome<unknown>>>();

    const [queryResults, aggregateResults] = await Promise.all([
      Promise.all(request.queries.map((query) => this.runOne(query, { ...request, toMs }, nowMs, caps, targets, inflight))),
      Promise.all(aggregates.map((aggregate) => this.runAggregate(aggregate, { ...request, toMs }, nowMs, caps, targets, inflight))),
    ]);
    return {
      operator: this.options.operator,
      generatedAt: new Date(nowMs).toISOString(),
      from: new Date(request.fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      maxDataPoints: request.maxDataPoints,
      results: [...queryResults, ...aggregateResults],
    };
  }

  private async resolveTargets(queries: ChartQueryItem[], aggregates: ChartAggregateItem[] = []): Promise<Map<string, TargetBundle>> {
    const out = new Map<string, TargetBundle>();
    const pending: Array<Promise<void>> = [];
    const add = (key: string | null, load: ((bundle: TargetBundle) => Promise<void>) | null) => {
      if (!key || out.has(key) || !load) return;
      const bundle: TargetBundle = {};
      out.set(key, bundle);
      pending.push(load(bundle));
    };
    for (const query of queries) {
      const { interfaceId, deviceId, bgpPeerId, virtualInterfaceId } = query.target;
      if (interfaceId) add(`i:${interfaceId}`, async (bundle) => { bundle.iface = await this.options.inventory.getInterface(interfaceId); });
      if (deviceId) add(`d:${deviceId}`, async (bundle) => { bundle.device = await this.options.inventory.getDevice(deviceId); });
      if (bgpPeerId) add(`p:${bgpPeerId}`, async (bundle) => { bundle.peer = await this.options.inventory.getBgpPeer(bgpPeerId); });
      if (virtualInterfaceId) {
        add(`v:${virtualInterfaceId}`, async (bundle) => {
          bundle.virtual = this.options.virtualInterfaces ? await this.options.virtualInterfaces.getQueryTarget(virtualInterfaceId) : null;
        });
      }
    }
    for (const aggregate of aggregates) {
      for (const source of aggregate.sources) {
        add(`i:${source.interfaceId}`, async (bundle) => { bundle.iface = await this.options.inventory.getInterface(source.interfaceId); });
      }
    }
    await Promise.all(pending);
    return out;
  }

  private async runOne(
    query: ChartQueryItem,
    request: NormalizedChartRequest,
    nowMs: number,
    caps: ChartSourceCapabilities,
    targets: Map<string, TargetBundle>,
    inflight: Map<string, Promise<FetchOutcome<unknown>>>,
  ): Promise<ChartSeriesResult> {
    const definition = chartMetricDefinition(query.metric)!;
    const reducer: ChartReducer = query.reducer ?? definition.defaultReducer;
    const family = FAMILY[definition.id];
    const { interfaceId, deviceId, bgpPeerId, virtualInterfaceId } = query.target;
    const bundle =
      targets.get(
        interfaceId
          ? `i:${interfaceId}`
          : deviceId
            ? `d:${deviceId}`
            : bgpPeerId
              ? `p:${bgpPeerId}`
              : `v:${virtualInterfaceId}`,
      ) ?? {};
    const target = describeTarget(bundle);
    const base: ChartSeriesResult = {
      refId: query.refId,
      metric: definition.id,
      status: 'OK',
      reason: null,
      message: null,
      unit: definition.unit,
      reducer,
      target,
      source: null,
      bucketSeconds: null,
      resolutionSeconds: null,
      points: [],
      gaps: [],
      coverage: null,
      current: null,
      skipped: [],
      notes: family === 'virtual-traffic' ? [] : [...(definition.note ? [definition.note] : []), ...(caps.demo ? ['Dados sintéticos do modo de demonstração.'] : [])],
      cached: false,
      ...(bundle.virtual ? { virtual: virtualInfo(bundle.virtual) } : {}),
    };
    const unavailable = (reason: ChartUnavailableReason, status: 'UNAVAILABLE' | 'ERROR' = 'UNAVAILABLE'): ChartSeriesResult => ({
      ...base,
      status,
      reason,
      message: REASON_MESSAGES[reason],
    });

    if (!target) return unavailable('TARGET_NOT_FOUND');
    const spanMs = request.toMs - request.fromMs;

    // ---- valores atuais (sem histórico)
    if (family === 'current') {
      const device = bundle.device!;
      if (definition.id === 'device.ppp.online' && !device.pppSupported) return unavailable('PPP_NOT_SUPPORTED');
      const value = definition.id === 'device.cpu.percent' ? device.cpuPercent : device.pppOnline;
      const at = definition.id === 'device.cpu.percent' ? device.lastPollingAt : device.pppUpdatedAt;
      if (value === null || value === undefined) return unavailable('METRIC_NOT_COLLECTED');
      return {
        ...base,
        source: 'CURRENT',
        current: { value, at: at?.toISOString() ?? null, ageSeconds: at ? Math.max(0, Math.round((nowMs - at.getTime()) / 1000)) : null },
        notes: [...base.notes, REASON_MESSAGES.NO_HISTORY_CURRENT_ONLY],
      };
    }

    if (spanMs > definition.maxRangeMs) return unavailable('RANGE_EXCEEDS_METRIC_LIMIT');
    if (family === 'ppp-history') {
      if (!this.options.pppoeHistoryEnabled) return unavailable('PPPOE_HISTORY_DISABLED');
      if (!caps.pppoeHistoryTable) return unavailable('PPPOE_HISTORY_MIGRATION_PENDING');
      if (!bundle.device!.pppSupported) return unavailable('PPP_NOT_SUPPORTED');
    }
    if ((definition.id === 'interface.utilization.rx_percent' || definition.id === 'interface.utilization.tx_percent') && !(bundle.iface!.speedBps! > 0)) {
      return unavailable('NO_INTERFACE_SPEED');
    }
    if (family === 'virtual-traffic') {
      if (caps.demo) return unavailable('DEMO_MODE_UNSUPPORTED');
      if (!caps.virtualInterfaces || !this.options.source.virtualTrafficRaw || !this.options.source.virtualTrafficHourly) {
        return unavailable('VIRTUAL_INTERFACE_UNAVAILABLE');
      }
      if (!bundle.virtual || !bundle.virtual.enabled || bundle.virtual.archived) return unavailable('VIRTUAL_INTERFACE_UNAVAILABLE');
    }

    const plan = this.plan(family, request, nowMs, bundle.virtual?.cadenceSeconds);
    if (plan.source === 'HOURLY') {
      if (!this.options.longHistoryEnabled) return unavailable('LONG_HISTORY_DISABLED');
      if (family === 'virtual-traffic' ? !caps.virtualInterfaces : !caps.hourlyTraffic) return unavailable('HISTORY_STRUCTURE_MISSING');
    }
    const window: ChartWindow = { fromMs: plan.fromAlignedMs, toMs: request.toMs, bucketMs: plan.bucketMs, originMs: plan.originMs };
    const targetId = (interfaceId ?? deviceId ?? bgpPeerId ?? virtualInterfaceId)!;
    const outcome = await this.fetch(plan, targetId, window, inflight);
    if (!outcome.ok) return unavailable(outcome.reason, outcome.error ? 'ERROR' : 'UNAVAILABLE');

    const { buckets, skipped } = extract(definition.id, reducer, outcome.value, bundle.iface ?? null);
    const assembled = assembleChartSeries(buckets, {
      fromMs: request.fromMs,
      toMs: request.toMs,
      bucketMs: plan.bucketMs,
      minResolutionMs: plan.minResolutionMs,
    });
    const notes = [...base.notes];
    if (plan.source === 'HOURLY' && family !== 'virtual-traffic') notes.push('Período além de 7 dias: agregados horários (média ponderada, mínimo e máximo por hora).');
    return {
      ...base,
      status: assembled.points.length ? 'OK' : 'NO_DATA',
      message: assembled.points.length ? null : family === 'virtual-traffic' ? 'Nenhuma amostra válida da interface virtual no período.' : 'Nenhuma amostra válida no período.',
      source: plan.source,
      bucketSeconds: plan.bucketMs / 1000,
      resolutionSeconds: assembled.resolutionSeconds,
      points: assembled.points,
      gaps: assembled.gaps.map((gap) => ({ from: new Date(gap.fromMs).toISOString(), to: new Date(gap.toMs).toISOString() })),
      coverage: assembled.coverage,
      skipped: skipped.map((range) => ({ from: new Date(range.fromMs).toISOString(), to: new Date(range.toMs).toISOString() })),
      notes,
      cached: outcome.cached,
    };
  }

  /** Soma multi-interface com o mesmo plano temporal dos membros e sem transformar ausência em zero. */
  private async runAggregate(
    aggregate: ChartAggregateItem,
    request: NormalizedChartRequest,
    nowMs: number,
    caps: ChartSourceCapabilities,
    targets: Map<string, TargetBundle>,
    inflight: Map<string, Promise<FetchOutcome<unknown>>>,
  ): Promise<ChartSeriesResult> {
    const definition = chartMetricDefinition(aggregate.metric)!;
    const reducer = aggregate.reducer ?? definition.defaultReducer;
    const deduped = dedupeAggregateSources(aggregate.sources);
    const memberCount = deduped.unique.length;
    const aggregateMeta = {
      operation: aggregate.operation,
      memberCount,
      duplicateSourcesRemoved: deduped.duplicatesRemoved,
      completeBuckets: 0,
      incompleteBuckets: 0,
      emptyBuckets: 0,
      noDataMembers: 0,
      heldBuckets: 0,
      alignedPoints: [] as number[],
    } as const;
    const base: ChartSeriesResult = {
      refId: aggregate.refId,
      metric: definition.id,
      status: 'OK',
      reason: null,
      message: null,
      unit: definition.unit,
      reducer,
      target: null,
      source: null,
      bucketSeconds: null,
      resolutionSeconds: null,
      points: [],
      gaps: [],
      coverage: null,
      current: null,
      skipped: [],
      notes: [...(definition.note ? [definition.note] : []), ...(caps.demo ? ['Dados sintéticos do modo de demonstração.'] : [])],
      cached: false,
      aggregate: { ...aggregateMeta },
    };
    const unavailable = (reason: ChartUnavailableReason, status: 'UNAVAILABLE' | 'ERROR' = 'UNAVAILABLE'): ChartSeriesResult => ({
      ...base,
      status,
      reason,
      message: REASON_MESSAGES[reason],
    });
    if (memberCount === 0) return unavailable('TARGET_NOT_FOUND');
    for (const source of deduped.unique) {
      if (!targets.get(`i:${source.interfaceId}`)?.iface) return unavailable('TARGET_NOT_FOUND');
    }
    const spanMs = request.toMs - request.fromMs;
    if (spanMs > definition.maxRangeMs) return unavailable('RANGE_EXCEEDS_METRIC_LIMIT');
    const family = FAMILY[definition.id];
    const plan = this.plan(family, request, nowMs);
    if (plan.source === 'HOURLY') {
      if (!this.options.longHistoryEnabled) return unavailable('LONG_HISTORY_DISABLED');
      if (!caps.hourlyTraffic) return unavailable('HISTORY_STRUCTURE_MISSING');
    }
    const window: ChartWindow = { fromMs: plan.fromAlignedMs, toMs: request.toMs, bucketMs: plan.bucketMs, originMs: plan.originMs };
    const memberBuckets: ChartBucketValue[][] = [];
    const skippedRanges: Array<{ fromMs: number; toMs: number }> = [];
    let allCached = true;
    for (const source of deduped.unique) {
      const outcome = await this.fetch(plan, source.interfaceId, window, inflight);
      if (!outcome.ok) return unavailable(outcome.reason, outcome.error ? 'ERROR' : 'UNAVAILABLE');
      if (!outcome.cached) allCached = false;
      const iface = targets.get(`i:${source.interfaceId}`)!.iface ?? null;
      const extracted = extract(definition.id, reducer, outcome.value, iface);
      memberBuckets.push(extracted.buckets);
      skippedRanges.push(...extracted.skipped);
    }
    const assembled = assembleSumAggregateSeries(memberBuckets, {
      fromMs: request.fromMs,
      toMs: request.toMs,
      bucketMs: plan.bucketMs,
      originMs: plan.originMs,
      minResolutionMs: plan.minResolutionMs,
    });
    const notes = [...base.notes];
    if (plan.source === 'HOURLY') notes.push('Período além de 7 dias: agregados horários (média ponderada, mínimo e máximo por hora).');
    notes.push(`Soma de ${memberCount} interface(s) com alinhamento temporal: cada membro usa a amostra do intervalo ou a última amostra dentro da cadência observada; ausência real vira lacuna, nunca zero.`);
    if (deduped.duplicatesRemoved > 0) notes.push(`${deduped.duplicatesRemoved} fonte(s) duplicada(s) ignorada(s) para evitar dupla contagem.`);
    if (assembled.noDataMembers > 0) notes.push(`${assembled.noDataMembers} membro(s) sem amostra no período.`);
    if (assembled.heldBuckets > 0) notes.push(`${assembled.heldBuckets} intervalo(s) alinhados pela última amostra dentro da cadência observada.`);
    if (assembled.incompleteBuckets > 0) notes.push(`${assembled.incompleteBuckets} intervalo(s) sem todos os membros amostrados não foram somados.`);
    return {
      ...base,
      status: assembled.points.length ? 'OK' : 'NO_DATA',
      message: assembled.points.length ? null : 'Nenhum intervalo com todos os membros amostrados no período.',
      source: plan.source,
      bucketSeconds: plan.bucketMs / 1000,
      resolutionSeconds: assembled.resolutionSeconds,
      points: assembled.points,
      gaps: assembled.gaps.map((gap) => ({ from: new Date(gap.fromMs).toISOString(), to: new Date(gap.toMs).toISOString() })),
      coverage: assembled.coverage,
      skipped: mergeRanges(skippedRanges).map((range) => ({ from: new Date(range.fromMs).toISOString(), to: new Date(range.toMs).toISOString() })),
      notes,
      cached: allCached,
      aggregate: {
        operation: aggregate.operation,
        memberCount,
        duplicateSourcesRemoved: deduped.duplicatesRemoved,
        completeBuckets: assembled.completeBuckets,
        incompleteBuckets: assembled.incompleteBuckets,
        emptyBuckets: assembled.emptyBuckets,
        noDataMembers: assembled.noDataMembers,
        heldBuckets: assembled.heldBuckets,
        alignedPoints: [...assembled.alignedPoints],
      },
    };
  }

  private plan(family: Family, request: NormalizedChartRequest, nowMs: number, virtualCadenceSeconds?: number): Plan {
    const spanMs = request.toMs - request.fromMs;
    const originMs = historyBucketOrigin(request.tzOffsetMinutes);
    const poll = Math.max(1, this.options.pollIntervalSeconds);
    let source: Plan['source'] = 'BUCKETED';
    let bucketSeconds: number;
    let minResolutionMs = poll * 1000;
    if (family === 'virtual-traffic') {
      const cadence = Math.max(poll, virtualCadenceSeconds ?? poll);
      minResolutionMs = cadence * 1000;
      if (request.fromMs >= nowMs - RAW_TRAFFIC_WINDOW_MS) {
        source = 'RAW';
        bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { minBucketSeconds: cadence });
      } else {
        source = 'HOURLY';
        bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { ladder: CHART_HOURLY_BUCKET_LADDER_SECONDS });
        minResolutionMs = Math.max(HOUR_MS, cadence * 1000);
      }
    } else if (family === 'traffic') {
      if (request.fromMs >= nowMs - RAW_TRAFFIC_WINDOW_MS) {
        source = 'RAW';
        bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { minBucketSeconds: poll });
      } else {
        source = 'HOURLY';
        bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { ladder: CHART_HOURLY_BUCKET_LADDER_SECONDS });
        minResolutionMs = HOUR_MS;
      }
    } else if (family === 'optical') {
      const optical = Math.max(poll, this.options.opticalIntervalSeconds);
      bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { minBucketSeconds: optical });
      minResolutionMs = optical * 1000;
    } else if (family === 'ppp-history') {
      bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { minBucketSeconds: 300 });
      minResolutionMs = 300_000;
    } else {
      bucketSeconds = chooseChartBucketSeconds(spanMs, request.maxDataPoints, { minBucketSeconds: poll });
    }
    const bucketMs = bucketSeconds * 1000;
    return { family, source, bucketMs, originMs, fromAlignedMs: alignChartBucket(request.fromMs, bucketMs, originMs), minResolutionMs };
  }

  private fetch(plan: Plan, targetId: string, window: ChartWindow, inflight: Map<string, Promise<FetchOutcome<unknown>>>): Promise<FetchOutcome<unknown>> {
    const key = [plan.family, plan.source, targetId, window.bucketMs, window.fromMs, this.cache.quantize(window.toMs)].join('|');
    const running = inflight.get(key);
    if (running) return running;
    const promise = this.fetchUncached(key, plan, targetId, window);
    inflight.set(key, promise);
    return promise;
  }

  private async fetchUncached(key: string, plan: Plan, targetId: string, window: ChartWindow): Promise<FetchOutcome<unknown>> {
    const hit = this.cache.get<unknown>(key);
    if (hit !== undefined) return { ok: true, value: hit, cached: true };
    const source = this.options.source;
    const read = (): Promise<unknown> => {
      switch (plan.family) {
        case 'traffic':
          return plan.source === 'HOURLY' ? source.trafficHourly(targetId, window) : source.trafficRaw(targetId, window).then((buckets) => ({ buckets, skipped: [] }));
        case 'virtual-traffic':
          return plan.source === 'HOURLY' ? source.virtualTrafficHourly!(targetId, window) : source.virtualTrafficRaw!(targetId, window);
        case 'optical':
          return source.optical(targetId, window);
        case 'bgp':
          return source.bgpPeer(targetId, window);
        case 'uptime':
          return source.deviceUptime(targetId, window);
        case 'ppp-history':
          return source.pppOnlineHistory(targetId, window);
        default:
          return Promise.resolve([]);
      }
    };
    try {
      const value = await this.limiter.run(read);
      this.cache.set(key, value);
      return { ok: true, value, cached: false };
    } catch (error) {
      if (error instanceof HistoryBusyError) return { ok: false, reason: 'BUSY', error: false };
      if (error instanceof HistoryStructureMissingError) return { ok: false, reason: 'HISTORY_STRUCTURE_MISSING', error: false };
      if (isHistoryTimeoutError(error)) return { ok: false, reason: 'TIMEOUT', error: true };
      // Sem detalhes do erro na resposta (pode conter SQL/estrutura); o log leva só a família e o intervalo.
      this.options.log?.('falha na leitura de série do módulo de gráficos', { family: plan.family, source: plan.source, bucketMs: window.bucketMs });
      return { ok: false, reason: 'READ_FAILED', error: true };
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------

function describeTarget(bundle: TargetBundle): ChartTargetInfo | null {
  if (bundle.iface) {
    const iface = bundle.iface;
    return { kind: 'INTERFACE', id: iface.id, label: `${iface.hostname} · ${iface.name}`, deviceId: iface.deviceId, hostname: iface.hostname, site: iface.site };
  }
  if (bundle.device) {
    const device = bundle.device;
    return { kind: 'DEVICE', id: device.id, label: device.displayName || device.hostname, deviceId: device.id, hostname: device.hostname, site: device.site };
  }
  if (bundle.peer) {
    const peer = bundle.peer;
    return {
      kind: 'BGP_PEER',
      id: peer.id,
      label: `${peer.hostname} · ${peer.peerAddress}${peer.description ? ` (${peer.description})` : ''}`,
      deviceId: peer.deviceId,
      hostname: peer.hostname,
      site: peer.site,
    };
  }
  if (bundle.virtual) {
    const virtual = bundle.virtual;
    return { kind: 'VIRTUAL_INTERFACE', id: virtual.id, label: virtual.name, deviceId: null, hostname: null, site: null };
  }
  return null;
}

function virtualInfo(target: VirtualInterfaceTarget): ChartVirtualInfo {
  return {
    virtualInterfaceId: target.id,
    name: target.name,
    description: target.description,
    cadenceSeconds: target.cadenceSeconds,
    revisionVersion: target.revisionVersion,
    state: target.state,
    fresh: target.fresh,
    lastSampleAt: target.lastSampleAt,
    lastCompleteBucketStart: target.lastCompleteBucketStart,
    membersExpected: target.membersExpected,
    membersPresent: target.membersPresent,
    alignedMembers: target.alignedMembers,
    sourceQuality: target.sourceQuality,
  };
}

const pick = (bucket: GaugeBucket, reducer: ChartReducer): number | null =>
  reducer === 'min' ? bucket.min : reducer === 'max' ? bucket.max : bucket.avg;

function trafficValue(metric: ChartMetricId, reducer: ChartReducer, bucket: TrafficBucket, speedBps: number | null): number | null {
  const rx = reducer === 'min' ? bucket.rxMin : reducer === 'max' ? bucket.rxMax : bucket.rxAvg;
  const tx = reducer === 'min' ? bucket.txMin : reducer === 'max' ? bucket.txMax : bucket.txAvg;
  const utilization = (value: number | null): number | null =>
    value === null || speedBps === null || !Number.isFinite(speedBps) || speedBps <= 0 ? null : (value / speedBps) * 100;
  switch (metric) {
    case 'interface.traffic.rx_bps':
      return rx;
    case 'interface.traffic.tx_bps':
      return tx;
    case 'interface.utilization.rx_percent':
      return utilization(rx);
    case 'interface.utilization.tx_percent':
      return utilization(tx);
    case 'interface.errors.rx':
      return bucket.rxErrors;
    case 'interface.errors.tx':
      return bucket.txErrors;
    case 'interface.discards.rx':
      return bucket.rxDiscards;
    default:
      return bucket.txDiscards;
  }
}

function virtualTrafficValue(bucket: VirtualTrafficBucket, rx: boolean, reducer: ChartReducer): number | null {
  if (bucket.samples <= 0) return null;
  const avg = rx ? bucket.rxAvg : bucket.txAvg;
  const min = rx ? bucket.rxMin : bucket.txMin;
  const max = rx ? bucket.rxMax : bucket.txMax;
  const value = reducer === 'min' ? min : reducer === 'max' ? max : avg;
  return value === null || !Number.isFinite(value) ? null : value;
}

function extract(
  metric: ChartMetricId,
  reducer: ChartReducer,
  value: unknown,
  iface: InterfaceTarget | null,
): { buckets: ChartBucketValue[]; skipped: Array<{ fromMs: number; toMs: number }> } {
  const family = FAMILY[metric];
  if (family === 'traffic') {
    const traffic = value as { buckets: TrafficBucket[]; skipped: Array<{ fromMs: number; toMs: number }> };
    const buckets: ChartBucketValue[] = [];
    for (const bucket of traffic.buckets) {
      const value = trafficValue(metric, reducer, bucket, iface?.speedBps ?? null);
      if (value !== null && Number.isFinite(value) && bucket.samples > 0) {
        buckets.push({ t: bucket.t, samples: bucket.samples, value });
      }
    }
    return { skipped: traffic.skipped, buckets };
  }
  if (family === 'virtual-traffic') {
    const result = value as VirtualTrafficResult;
    const rx = metric === 'virtual_interface.traffic.rx_bps';
    const buckets: ChartBucketValue[] = [];
    for (const bucket of result.buckets) {
      const value = virtualTrafficValue(bucket, rx, reducer);
      if (value !== null) buckets.push({ t: bucket.t, samples: bucket.samples, value });
    }
    return { skipped: result.skipped, buckets };
  }
  if (family === 'optical') {
    const side = metric === 'interface.optical.rx_dbm' ? 'rx' : 'tx';
    return { skipped: [], buckets: (value as OpticalBucket[]).map((bucket) => gaugeValue(bucket[side], reducer)).filter(isBucket) };
  }
  if (family === 'bgp') {
    const rows = value as BgpBucket[];
    if (metric === 'bgp.peer.established_percent') {
      return { skipped: [], buckets: rows.map((row) => ({ t: row.t, samples: row.samples, value: row.establishedPercent })) };
    }
    return { skipped: [], buckets: rows.map((row) => gaugeValue(row.prefixes, reducer)).filter(isBucket) };
  }
  return { skipped: [], buckets: (value as GaugeBucket[]).map((bucket) => gaugeValue(bucket, reducer)).filter(isBucket) };
}

function gaugeValue(bucket: GaugeBucket, reducer: ChartReducer): ChartBucketValue | null {
  const value = pick(bucket, reducer);
  return value === null || bucket.samples <= 0 ? null : { t: bucket.t, samples: bucket.samples, value };
}

const isBucket = (value: ChartBucketValue | null): value is ChartBucketValue => value !== null;

function mergeRanges(ranges: ReadonlyArray<{ fromMs: number; toMs: number }>): Array<{ fromMs: number; toMs: number }> {
  const sorted = [...ranges].sort((left, right) => left.fromMs - right.fromMs);
  const merged: Array<{ fromMs: number; toMs: number }> = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, range.toMs);
    else merged.push({ ...range });
  }
  return merged;
}

