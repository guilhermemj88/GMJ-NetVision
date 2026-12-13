import type { PppSource } from './types';
import type { PppoeDeviceRole, PppoePagination } from './pppoe';

/**
 * Série temporal das contagens PPPoE online por BNG.
 *
 * A amostra bruta é gravada em baldes de 5 min (`PPPOE_HISTORY_BUCKET_SECONDS`)
 * com último valor, mínimo, máximo e contagem de leituras válidas/falhas. O
 * período longo só reagrupa esses baldes — nenhum valor é interpolado e nenhum
 * ponto sem coleta é preenchido.
 */

export type PppoeHistoryPeriod = '6h' | '24h' | '7d' | '30d';

/** Balde de gravação. 288 pontos/dia/BNG. */
export const PPPOE_HISTORY_BUCKET_SECONDS = 300;

/** Teto de linhas lidas por chamada: evita varredura profunda sem paginação. */
export const PPPOE_HISTORY_MAX_ROWS = 50_000;

export const PPPOE_HISTORY_PERIODS: Record<
  PppoeHistoryPeriod,
  { durationMs: number; bucketSeconds: number }
> = {
  '6h': { durationMs: 6 * 3_600_000, bucketSeconds: 300 },
  '24h': { durationMs: 24 * 3_600_000, bucketSeconds: 300 },
  '7d': { durationMs: 7 * 86_400_000, bucketSeconds: 900 },
  '30d': { durationMs: 30 * 86_400_000, bucketSeconds: 3_600 },
};

export function pppoeHistoryWindow(
  period: PppoeHistoryPeriod,
  now: number = Date.now(),
): { from: Date; to: Date; bucketSeconds: number } {
  const config = PPPOE_HISTORY_PERIODS[period];
  return {
    from: new Date(now - config.durationMs),
    to: new Date(now),
    bucketSeconds: config.bucketSeconds,
  };
}

/** Trunca o instante para o início do balde (época UTC). */
export function pppoeBucketStart(at: Date, bucketSeconds: number = PPPOE_HISTORY_BUCKET_SECONDS): Date {
  const size = Math.max(1, Math.trunc(bucketSeconds)) * 1000;
  return new Date(Math.floor(at.getTime() / size) * size);
}

/**
 * Qualidade de uma amostra agregada. `DEGRADED` significa que parte das coletas
 * do balde falhou — o valor existe, mas a série tem buraco.
 */
export type PppoeSampleQuality = 'OK' | 'DEGRADED' | 'NO_DATA';

export function classifyPppoeSampleQuality(
  validSamples: number,
  failedSamples: number,
): PppoeSampleQuality {
  if (validSamples > 0) return failedSamples > 0 ? 'DEGRADED' : 'OK';
  return 'NO_DATA';
}

export interface PppoeHistoryRawBucket {
  deviceId: string;
  bucketStart: Date;
  onlineLast: number | null;
  onlineMin: number | null;
  onlineMax: number | null;
  validSamples: number;
  failedSamples: number;
}

export interface PppoeHistoryPoint {
  bucketStart: string;
  onlineLast: number | null;
  onlineMin: number | null;
  onlineMax: number | null;
  validSamples: number;
  failedSamples: number;
  quality: PppoeSampleQuality;
  /** Quantos BNGs contribuíram com valor neste balde (1 em série por device). */
  devicesReporting: number;
}

/**
 * Reagrupa baldes de 5 min para o balde do período e devolve os pontos em ordem
 * cronológica. `onlineLast` é o valor do balde mais recente; mínimo/máximo são
 * os extremos do intervalo.
 */
export function groupPppoeHistoryBuckets(
  rows: PppoeHistoryRawBucket[],
  bucketSeconds: number = PPPOE_HISTORY_BUCKET_SECONDS,
): PppoeHistoryPoint[] {
  const groups = new Map<number, PppoeHistoryRawBucket[]>();
  for (const row of rows) {
    const key = pppoeBucketStart(row.bucketStart, bucketSeconds).getTime();
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([key, bucket]) => {
      const ordered = [...bucket].sort(
        (left, right) => left.bucketStart.getTime() - right.bucketStart.getTime(),
      );
      const withValue = ordered.filter((row) => row.onlineLast !== null);
      const validSamples = ordered.reduce((sum, row) => sum + row.validSamples, 0);
      const failedSamples = ordered.reduce((sum, row) => sum + row.failedSamples, 0);
      const mins = ordered
        .map((row) => row.onlineMin)
        .filter((value): value is number => value !== null);
      const maxes = ordered
        .map((row) => row.onlineMax)
        .filter((value): value is number => value !== null);
      return {
        bucketStart: new Date(key).toISOString(),
        onlineLast: withValue.at(-1)?.onlineLast ?? null,
        onlineMin: mins.length ? Math.min(...mins) : null,
        onlineMax: maxes.length ? Math.max(...maxes) : null,
        validSamples,
        failedSamples,
        quality: classifyPppoeSampleQuality(validSamples, failedSamples),
        devicesReporting: new Set(ordered.map((row) => row.deviceId)).size,
      };
    });
}

/**
 * Soma várias séries por balde (visão de frota). Um BNG sem valor no balde não
 * é inventado: ele apenas não entra em `devicesReporting` e o total reflete só
 * quem reportou — por isso a qualidade e a contagem de reportantes acompanham.
 */
export function sumPppoeHistoryPoints(series: PppoeHistoryPoint[][]): PppoeHistoryPoint[] {
  const byBucket = new Map<string, PppoeHistoryPoint[]>();
  for (const points of series) {
    for (const point of points) {
      const bucket = byBucket.get(point.bucketStart);
      if (bucket) bucket.push(point);
      else byBucket.set(point.bucketStart, [point]);
    }
  }
  return [...byBucket.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([bucketStart, points]) => {
      const withValue = points.filter((point) => point.onlineLast !== null);
      const validSamples = points.reduce((sum, point) => sum + point.validSamples, 0);
      const failedSamples = points.reduce((sum, point) => sum + point.failedSamples, 0);
      const mins = points
        .map((point) => point.onlineMin)
        .filter((value): value is number => value !== null);
      const maxes = points
        .map((point) => point.onlineMax)
        .filter((value): value is number => value !== null);
      return {
        bucketStart,
        onlineLast: withValue.length
          ? withValue.reduce((sum, point) => sum + (point.onlineLast ?? 0), 0)
          : null,
        onlineMin: mins.length ? mins.reduce((sum, value) => sum + value, 0) : null,
        onlineMax: maxes.length ? maxes.reduce((sum, value) => sum + value, 0) : null,
        validSamples,
        failedSamples,
        quality: classifyPppoeSampleQuality(validSamples, failedSamples),
        devicesReporting: withValue.length,
      };
    });
}

export interface PppoeHistorySeries {
  /** `null` na série de frota (soma de todos os BNGs do escopo). */
  hostId: string | null;
  hostname: string | null;
  deviceName: string | null;
  vendor: string | null;
  model: string | null;
  site: string | null;
  pppSource: PppSource | null;
  points: PppoeHistoryPoint[];
}

export type PppoeHistoryUnavailableReason =
  | 'HISTORY_DISABLED'
  | 'HISTORY_MIGRATION_PENDING'
  | 'NO_DATA'
  | 'NO_MATCH';

export interface PppoeHistoryResponse {
  operator: string;
  readOnly: true;
  generatedAt: string;
  available: boolean;
  reason: PppoeHistoryUnavailableReason | null;
  scope: 'DEVICE' | 'FLEET';
  /** Escopo de papel aplicado às séries (padrão CONCENTRATOR). */
  role: PppoeDeviceRole | 'ALL';
  period: PppoeHistoryPeriod;
  bucketSeconds: number;
  from: string;
  to: string;
  /** `true` quando o teto de linhas foi atingido: a série está incompleta. */
  truncated: boolean;
  series: PppoeHistorySeries[];
  pagination: PppoePagination;
}
