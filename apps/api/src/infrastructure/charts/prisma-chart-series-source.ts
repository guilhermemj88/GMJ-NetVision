/**
 * Séries do módulo GRÁFICOS a partir das tabelas de amostra existentes. SOMENTE LEITURA.
 *
 * - SQL fixo por família; identificadores são constantes deste arquivo; valores (id, período, intervalo, origem) por parâmetro.
 * - Agregação no PostgreSQL (`date_bin`): volta uma linha por intervalo COM dado, nunca as amostras brutas.
 * - Tráfego usa a MESMA regra de validade dos demais leitores (`USABLE_TRAFFIC_SAMPLE_SQL`), inclusive a dos agregados horários.
 * - Agregados horários: reutiliza `readHourlyRange` (livro-razão, dias não verificados, limite de leitura bruta).
 */
import { readHourlyRange } from '../metrics-retention/history-reader';
import { tsParam } from '../metrics-retention/retention-calendar';
import { USABLE_TRAFFIC_SAMPLE_BASE_SQL, USABLE_TRAFFIC_SAMPLE_SQL } from '../persistence/traffic-sample-sql';
import type { ChartDb } from './chart-db';
import type {
  BgpBucket,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartWindow,
  GaugeBucket,
  OpticalBucket,
  TrafficBucket,
  TrafficHourlyResult,
  VirtualTrafficBucket,
  VirtualTrafficResult,
} from './chart-source';

/** $1 = id, $2 = início, $3 = fim (exclusivo), $4 = intervalo em segundos, $5 = origem. */
const BUCKET = `date_bin($4::int * interval '1 second', m."timestamp", $5::timestamp)`;
const WINDOW = `m."timestamp" >= $2::timestamp AND m."timestamp" < $3::timestamp`;
const TRAFFIC_USABLE = `(${USABLE_TRAFFIC_SAMPLE_SQL})`;
const NON_TRAFFIC_USABLE = `(${USABLE_TRAFFIC_SAMPLE_BASE_SQL})`;

export const CHART_SQL = {
  trafficRaw: `SELECT ${BUCKET} AS "t",
  (CASE WHEN count(*) FILTER (WHERE ${TRAFFIC_USABLE}) > 0
        THEN count(*) FILTER (WHERE ${TRAFFIC_USABLE})
        ELSE count(*) FILTER (WHERE ${NON_TRAFFIC_USABLE}) END)::int AS "samples",
  (avg(m."rxBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "rxAvg",
  (min(m."rxBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "rxMin",
  (max(m."rxBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "rxMax",
  (avg(m."txBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "txAvg",
  (min(m."txBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "txMin",
  (max(m."txBps") FILTER (WHERE ${TRAFFIC_USABLE}))::float8 AS "txMax",
  COALESCE(sum(m."inErrorsDelta") FILTER (WHERE ${NON_TRAFFIC_USABLE}), 0)::float8 AS "rxErrors",
  COALESCE(sum(m."outErrorsDelta") FILTER (WHERE ${NON_TRAFFIC_USABLE}), 0)::float8 AS "txErrors",
  COALESCE(sum(m."inDiscardsDelta") FILTER (WHERE ${NON_TRAFFIC_USABLE}), 0)::float8 AS "rxDiscards",
  COALESCE(sum(m."outDiscardsDelta") FILTER (WHERE ${NON_TRAFFIC_USABLE}), 0)::float8 AS "txDiscards"
FROM "InterfaceMetricSample" m JOIN "Interface" i ON i."id" = m."interfaceId"
WHERE m."interfaceId" = $1 AND ${WINDOW} AND ${NON_TRAFFIC_USABLE}
GROUP BY 1 ORDER BY 1`,
  optical: `SELECT ${BUCKET} AS "t",
  count(m."rxPowerDbm")::int AS "rxSamples", avg(m."rxPowerDbm")::float8 AS "rxAvg", min(m."rxPowerDbm")::float8 AS "rxMin", max(m."rxPowerDbm")::float8 AS "rxMax",
  count(m."txPowerDbm")::int AS "txSamples", avg(m."txPowerDbm")::float8 AS "txAvg", min(m."txPowerDbm")::float8 AS "txMin", max(m."txPowerDbm")::float8 AS "txMax"
FROM "InterfaceOpticalSample" m
WHERE m."interfaceId" = $1 AND ${WINDOW}
GROUP BY 1 ORDER BY 1`,
  bgpPeer: `SELECT ${BUCKET} AS "t", count(*)::int AS "samples",
  count(m."receivedPrefixes")::int AS "prefixSamples", avg(m."receivedPrefixes")::float8 AS "prefixAvg",
  min(m."receivedPrefixes")::float8 AS "prefixMin", max(m."receivedPrefixes")::float8 AS "prefixMax",
  (100.0 * avg(CASE WHEN m."established" THEN 1 ELSE 0 END))::float8 AS "establishedPercent"
FROM "BgpPeerSample" m
WHERE m."bgpPeerId" = $1 AND ${WINDOW}
GROUP BY 1 ORDER BY 1`,
  deviceUptime: `SELECT ${BUCKET} AS "t", count(m."uptimeSeconds")::int AS "samples",
  avg(m."uptimeSeconds")::float8 AS "avg", min(m."uptimeSeconds")::float8 AS "min", max(m."uptimeSeconds")::float8 AS "max"
FROM "DeviceMetricSample" m
WHERE m."deviceId" = $1 AND ${WINDOW}
GROUP BY 1 ORDER BY 1`,
  /** Agregados de 5 min do PPPoE: só intervalos com leitura válida (`validSamples > 0`). */
  pppOnline: `SELECT date_bin($4::int * interval '1 second', m."bucketStart", $5::timestamp) AS "t", sum(m."validSamples")::int AS "samples",
  avg(m."onlineLast")::float8 AS "avg", min(m."onlineMin")::float8 AS "min", max(m."onlineMax")::float8 AS "max"
FROM "PppoeOnlineSample" m
WHERE m."deviceId" = $1 AND m."bucketStart" >= $2::timestamp AND m."bucketStart" < $3::timestamp AND m."validSamples" > 0
GROUP BY 1 ORDER BY 1`,
  virtualRaw: `SELECT date_bin($4::int * interval '1 second', s."timestamp", $5::timestamp) AS "t", count(*)::int AS "samples",
  avg(s."rxBps")::float8 AS "rxAvg", min(s."rxBps")::float8 AS "rxMin", max(s."rxBps")::float8 AS "rxMax",
  avg(s."txBps")::float8 AS "txAvg", min(s."txBps")::float8 AS "txMin", max(s."txBps")::float8 AS "txMax"
FROM "VirtualInterfaceSample" s
WHERE s."virtualInterfaceId" = $1 AND s."timestamp" >= $2::timestamp AND s."timestamp" < $3::timestamp
GROUP BY 1 ORDER BY 1`,
  virtualHourly: `SELECT date_bin($4::int * interval '1 second', h."bucketStart", $5::timestamp) AS "t", sum(h."sampleCount")::int AS "samples",
  (sum(h."rxBpsAvg" * h."sampleCount") / NULLIF(sum(CASE WHEN h."rxBpsAvg" IS NOT NULL THEN h."sampleCount" ELSE 0 END), 0))::float8 AS "rxAvg",
  min(h."rxBpsMin")::float8 AS "rxMin", max(h."rxBpsMax")::float8 AS "rxMax",
  (sum(h."txBpsAvg" * h."sampleCount") / NULLIF(sum(CASE WHEN h."txBpsAvg" IS NOT NULL THEN h."sampleCount" ELSE 0 END), 0))::float8 AS "txAvg",
  min(h."txBpsMin")::float8 AS "txMin", max(h."txBpsMax")::float8 AS "txMax"
FROM "VirtualInterfaceHourly" h
WHERE h."virtualInterfaceId" = $1 AND h."bucketStart" >= $2::timestamp AND h."bucketStart" < $3::timestamp AND h."sampleCount" > 0
GROUP BY 1
HAVING sum(CASE WHEN h."rxBpsAvg" IS NOT NULL THEN h."sampleCount" ELSE 0 END) > 0
    OR sum(CASE WHEN h."txBpsAvg" IS NOT NULL THEN h."sampleCount" ELSE 0 END) > 0
ORDER BY 1`,
  capabilities: `SELECT (to_regclass('"InterfaceMetricHourly"') IS NOT NULL AND to_regclass('"InterfaceMetricRetentionDay"') IS NOT NULL) AS "hourly",
  to_regclass('"PppoeOnlineSample"') IS NOT NULL AS "pppoe",
  (to_regclass('"VirtualInterfaceSample"') IS NOT NULL AND to_regclass('"VirtualInterfaceHourly"') IS NOT NULL) AS "virtualInterfaces"`,
} as const;

type Row = Record<string, unknown>;

const n = (value: unknown): number => (typeof value === 'bigint' ? Number(value) : Number(value ?? 0));
const nullable = (value: unknown): number | null => (value === null || value === undefined ? null : n(value));
const nullableRate = (value: unknown): number | null => {
  const rate = nullable(value);
  return rate !== null && Number.isFinite(rate) ? rate : null;
};
const time = (value: unknown): number => (value instanceof Date ? value.getTime() : Date.parse(`${String(value).replace(' ', 'T')}${String(value).endsWith('Z') ? '' : 'Z'}`));

function params(id: string, window: ChartWindow): unknown[] {
  return [id, tsParam(new Date(window.fromMs)), tsParam(new Date(window.toMs)), Math.round(window.bucketMs / 1000), tsParam(new Date(window.originMs))];
}

function gauge(row: Row, prefix: '' | 'rx' | 'tx' | 'prefix', samplesKey: string): GaugeBucket {
  const key = (name: string) => (prefix ? `${prefix}${name[0]!.toUpperCase()}${name.slice(1)}` : name);
  return { t: time(row.t), samples: n(row[samplesKey]), avg: nullable(row[key('avg')]), min: nullable(row[key('min')]), max: nullable(row[key('max')]) };
}

const CAPABILITY_TTL_MS = 60_000;

export class PrismaChartSeriesSource implements ChartSeriesSource {
  private capabilityCache: { at: number; value: ChartSourceCapabilities } | null = null;

  constructor(
    private readonly db: ChartDb,
    private readonly now: () => number = Date.now,
  ) {}

  async trafficRaw(interfaceId: string, window: ChartWindow): Promise<TrafficBucket[]> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.trafficRaw, params(interfaceId, window)));
    return rows.map((row) => ({
      t: time(row.t),
      samples: n(row.samples),
      rxAvg: nullableRate(row.rxAvg),
      rxMin: nullableRate(row.rxMin),
      rxMax: nullableRate(row.rxMax),
      txAvg: nullableRate(row.txAvg),
      txMin: nullableRate(row.txMin),
      txMax: nullableRate(row.txMax),
      rxErrors: n(row.rxErrors),
      txErrors: n(row.txErrors),
      rxDiscards: n(row.rxDiscards),
      txDiscards: n(row.txDiscards),
    }));
  }

  async trafficHourly(interfaceId: string, window: ChartWindow): Promise<TrafficHourlyResult> {
    const result = await readHourlyRange(this.db.retentionDb(), {
      interfaceId,
      fromMs: window.fromMs,
      toMs: window.toMs,
      bucketMs: window.bucketMs,
      originMs: window.originMs,
    });
    return {
      skipped: result.skipped.map((range) => ({ fromMs: range.from.getTime(), toMs: range.to.getTime() })),
      buckets: result.points.map((point) => ({
        t: Date.parse(point.timestamp),
        samples: point.sampleCount ?? 0,
        rxAvg: point.rxBps,
        rxMin: point.rxBpsMin ?? point.rxBps,
        rxMax: point.rxBpsMax ?? point.rxBps,
        txAvg: point.txBps,
        txMin: point.txBpsMin ?? point.txBps,
        txMax: point.txBpsMax ?? point.txBps,
        rxErrors: point.rxErrors ?? 0,
        txErrors: point.txErrors ?? 0,
        rxDiscards: point.rxDiscards ?? 0,
        txDiscards: point.txDiscards ?? 0,
      })),
    };
  }

  async optical(interfaceId: string, window: ChartWindow): Promise<OpticalBucket[]> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.optical, params(interfaceId, window)));
    return rows.map((row) => ({ t: time(row.t), rx: gauge(row, 'rx', 'rxSamples'), tx: gauge(row, 'tx', 'txSamples') }));
  }

  async bgpPeer(peerId: string, window: ChartWindow): Promise<BgpBucket[]> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.bgpPeer, params(peerId, window)));
    return rows.map((row) => ({
      t: time(row.t),
      samples: n(row.samples),
      prefixes: gauge(row, 'prefix', 'prefixSamples'),
      establishedPercent: n(row.establishedPercent),
    }));
  }

  async deviceUptime(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.deviceUptime, params(deviceId, window)));
    return rows.map((row) => gauge(row, '', 'samples'));
  }

  async pppOnlineHistory(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.pppOnline, params(deviceId, window)));
    return rows.map((row) => gauge(row, '', 'samples'));
  }

  async virtualTrafficRaw(virtualInterfaceId: string, window: ChartWindow): Promise<VirtualTrafficResult> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.virtualRaw, params(virtualInterfaceId, window)));
    return { skipped: [], buckets: rows.map((row) => this.virtualBucket(row)) };
  }

  async virtualTrafficHourly(virtualInterfaceId: string, window: ChartWindow): Promise<VirtualTrafficResult> {
    const rows = await this.db.read((reader) => reader.query<Row>(CHART_SQL.virtualHourly, params(virtualInterfaceId, window)));
    return { skipped: [], buckets: rows.map((row) => this.virtualBucket(row)) };
  }

  private virtualBucket(row: Row): VirtualTrafficBucket {
    return {
      t: time(row.t),
      samples: n(row.samples),
      rxAvg: nullable(row.rxAvg),
      rxMin: nullable(row.rxMin),
      rxMax: nullable(row.rxMax),
      txAvg: nullable(row.txAvg),
      txMin: nullable(row.txMin),
      txMax: nullable(row.txMax),
    };
  }

  async capabilities(): Promise<ChartSourceCapabilities> {
    const cached = this.capabilityCache;
    if (cached && this.now() - cached.at < CAPABILITY_TTL_MS) return cached.value;
    const row = (await this.db.read((reader) => reader.query<{ hourly: boolean; pppoe: boolean; virtualInterfaces: boolean }>(CHART_SQL.capabilities)))[0];
    const value: ChartSourceCapabilities = {
      hourlyTraffic: Boolean(row?.hourly),
      pppoeHistoryTable: Boolean(row?.pppoe),
      demo: false,
      virtualInterfaces: Boolean(row?.virtualInterfaces),
    };
    this.capabilityCache = { at: this.now(), value };
    return value;
  }
}
