import { isLongHistoryPeriod, type HistoryPeriod, type MetricPoint } from './types';

const HISTORY_BUCKET_MILLISECONDS: Record<HistoryPeriod, number | null> = {
  '15m': null,
  '1h': 60_000,
  '6h': 5 * 60_000,
  '24h': 15 * 60_000,
  '7d': 60 * 60_000,
  // Períodos longos: pontos já vêm agregados por HORA (History + Trends); o bucket só reduz a quantidade de pontos (~720 por gráfico).
  '30d': 60 * 60_000,
  '90d': 3 * 60 * 60_000,
  '180d': 6 * 60 * 60_000,
  '365d': 12 * 60 * 60_000,
};

export function historyBucketMilliseconds(period: HistoryPeriod): number | null {
  return HISTORY_BUCKET_MILLISECONDS[period];
}

/**
 * Reduces historical samples without filling empty buckets. Traffic is averaged
 * for the main series and its maximum is retained separately; interval error and
 * discard deltas are summed. Bucket timestamps always identify the bucket start.
 */
export function aggregateMetricHistory(
  points: MetricPoint[],
  period: HistoryPeriod,
): MetricPoint[] {
  const bucketMilliseconds = historyBucketMilliseconds(period);

  type Bucket = {
    timestamp: number;
    count: number;
    rxBps: number;
    txBps: number;
    rxBpsMax: number;
    txBpsMax: number;
    rxBpsMin: number;
    txBpsMin: number;
    rxErrors: number;
    txErrors: number;
    rxDiscards: number;
    txDiscards: number;
  };

  const buckets = new Map<number, Bucket>();
  const ordered = [...points].sort(
    (left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp),
  );

  for (const point of ordered) {
    const pointTimestamp = Date.parse(point.timestamp);
    if (!Number.isFinite(pointTimestamp)) continue;
    const timestamp = bucketMilliseconds === null
      ? pointTimestamp
      : Math.floor(pointTimestamp / bucketMilliseconds) * bucketMilliseconds;
    const bucket = buckets.get(timestamp) ?? {
      timestamp,
      count: 0,
      rxBps: 0,
      txBps: 0,
      rxBpsMax: 0,
      txBpsMax: 0,
      rxBpsMin: Number.POSITIVE_INFINITY,
      txBpsMin: Number.POSITIVE_INFINITY,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
    };
    const sampleCount = point.sampleCount ?? 1;
    bucket.count += sampleCount;
    bucket.rxBps += point.rxBps * sampleCount;
    bucket.txBps += point.txBps * sampleCount;
    bucket.rxBpsMax = Math.max(bucket.rxBpsMax, point.rxBpsMax ?? point.rxBps);
    bucket.txBpsMax = Math.max(bucket.txBpsMax, point.txBpsMax ?? point.txBps);
    bucket.rxBpsMin = Math.min(bucket.rxBpsMin, point.rxBpsMin ?? point.rxBps);
    bucket.txBpsMin = Math.min(bucket.txBpsMin, point.txBpsMin ?? point.txBps);
    bucket.rxErrors += point.rxErrors;
    bucket.txErrors += point.txErrors;
    bucket.rxDiscards += point.rxDiscards;
    bucket.txDiscards += point.txDiscards;
    buckets.set(timestamp, bucket);
  }

  const withMin = isLongHistoryPeriod(period);
  return [...buckets.values()].map((bucket) => ({
    timestamp: new Date(bucket.timestamp).toISOString(),
    rxBps: bucket.rxBps / bucket.count,
    txBps: bucket.txBps / bucket.count,
    rxBpsMax: bucket.rxBpsMax,
    txBpsMax: bucket.txBpsMax,
    ...(withMin ? { rxBpsMin: bucket.rxBpsMin, txBpsMin: bucket.txBpsMin } : {}),
    sampleCount: bucket.count,
    rxErrors: bucket.rxErrors,
    txErrors: bucket.txErrors,
    rxDiscards: bucket.rxDiscards,
    txDiscards: bucket.txDiscards,
  }));
}

/** Uma linha horária (History + Trends): estatística de RX/TX das amostras UTILIZÁVEIS da hora. Hora sem amostra utilizável não gera ponto. */
export interface HourlyTrendRow {
  bucketStart: Date | string;
  sampleCount: number;
  rxBpsAvg: number | null;
  rxBpsMin: number | null;
  rxBpsMax: number | null;
  txBpsAvg: number | null;
  txBpsMin: number | null;
  txBpsMax: number | null;
  rxErrors: number;
  txErrors: number;
  rxDiscards: number;
  txDiscards: number;
}

/**
 * Combina, de forma CONSISTENTE, as horas vindas dos agregados (antes de `rawFromMs`) com as horas calculadas das amostras originais
 * (a partir de `rawFromMs`) e reduz para o bucket do período. Sem interpolação: horas ausentes continuam ausentes; as duas fontes nunca se sobrepõem
 * (uma linha agregada com `bucketStart >= rawFromMs` é ignorada — a fonte original manda nessa faixa).
 */
export function combineHourlyHistory(
  trendRows: HourlyTrendRow[],
  rawHourlyRows: HourlyTrendRow[],
  rawFromMs: number,
  period: HistoryPeriod,
): MetricPoint[] {
  const toPoint = (row: HourlyTrendRow): MetricPoint | null => {
    const timestamp = row.bucketStart instanceof Date ? row.bucketStart.toISOString() : new Date(row.bucketStart).toISOString();
    if (!(row.sampleCount > 0) || row.rxBpsAvg === null || row.txBpsAvg === null) return null;
    return {
      timestamp,
      rxBps: row.rxBpsAvg,
      txBps: row.txBpsAvg,
      rxBpsMax: row.rxBpsMax ?? row.rxBpsAvg,
      txBpsMax: row.txBpsMax ?? row.txBpsAvg,
      rxBpsMin: row.rxBpsMin ?? row.rxBpsAvg,
      txBpsMin: row.txBpsMin ?? row.txBpsAvg,
      sampleCount: row.sampleCount,
      rxErrors: row.rxErrors,
      txErrors: row.txErrors,
      rxDiscards: row.rxDiscards,
      txDiscards: row.txDiscards,
    };
  };
  const points: MetricPoint[] = [];
  for (const row of trendRows) {
    const ms = row.bucketStart instanceof Date ? row.bucketStart.getTime() : Date.parse(row.bucketStart);
    if (ms >= rawFromMs) continue;
    const point = toPoint(row);
    if (point) points.push(point);
  }
  for (const row of rawHourlyRows) {
    const ms = row.bucketStart instanceof Date ? row.bucketStart.getTime() : Date.parse(row.bucketStart);
    if (ms < rawFromMs) continue;
    const point = toPoint(row);
    if (point) points.push(point);
  }
  return aggregateMetricHistory(points, period);
}
