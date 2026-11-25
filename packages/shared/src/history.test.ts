import { describe, expect, it } from 'vitest';
import { aggregateMetricHistory, combineHourlyHistory, historyBucketMilliseconds, type HourlyTrendRow } from './history';
import type { MetricPoint } from './types';

function point(timestamp: string, value: number, deltas = value): MetricPoint {
  return {
    timestamp,
    rxBps: value,
    txBps: value * 2,
    rxErrors: deltas,
    txErrors: deltas + 1,
    rxDiscards: deltas + 2,
    txDiscards: deltas + 3,
  };
}

describe('historical metric aggregation', () => {
  it('aggregates 1h history into one-minute buckets with average and max traffic', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:05.000Z', 10),
      point('2026-08-23T12:00:45.000Z', 30),
      point('2026-08-23T12:01:05.000Z', 50),
    ], '1h');

    expect(historyBucketMilliseconds('1h')).toBe(60_000);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      timestamp: '2026-08-23T12:00:00.000Z',
      rxBps: 20,
      txBps: 40,
      rxBpsMax: 30,
      txBpsMax: 60,
      sampleCount: 2,
    });
    expect(result[1]?.timestamp).toBe('2026-08-23T12:01:00.000Z');
  });

  it('aggregates 6h history into five-minute buckets without filling gaps', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T10:01:00.000Z', 10),
      point('2026-08-23T10:04:59.000Z', 20),
      point('2026-08-23T10:11:00.000Z', 30),
    ], '6h');

    expect(historyBucketMilliseconds('6h')).toBe(5 * 60_000);
    expect(result.map((item) => item.timestamp)).toEqual([
      '2026-08-23T10:00:00.000Z',
      '2026-08-23T10:10:00.000Z',
    ]);
    expect(result[0]?.rxBps).toBe(15);
  });

  it('sums error and discard deltas inside each bucket', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:05.000Z', 10, 1),
      point('2026-08-23T12:00:45.000Z', 20, 4),
    ], '1h');

    expect(result[0]).toMatchObject({
      rxErrors: 5,
      txErrors: 7,
      rxDiscards: 9,
      txDiscards: 11,
    });
  });

  it('keeps 15m samples raw with their original timestamps', () => {
    const input = [point('2026-08-23T12:00:05.123Z', 10)];
    expect(aggregateMetricHistory(input, '15m')).toEqual([{
      ...input[0],
      rxBpsMax: 10,
      txBpsMax: 20,
      sampleCount: 1,
    }]);
  });

  it('coalesces an exact duplicate raw timestamp without losing either sample', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:05.123Z', 10),
      point('2026-08-23T12:00:05.123Z', 30),
    ], '15m');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      timestamp: '2026-08-23T12:00:05.123Z',
      rxBps: 20,
      rxBpsMax: 30,
      sampleCount: 2,
    });
  });

  it('uses every irregular poll exactly once and produces unique bucket timestamps', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:01.000Z', 10),
      point('2026-08-23T12:00:47.000Z', 50),
      point('2026-08-23T12:01:19.000Z', 90),
    ], '1h');

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ rxBps: 30, rxBpsMax: 50, sampleCount: 2 });
    expect(result[1]).toMatchObject({ rxBps: 90, rxBpsMax: 90, sampleCount: 1 });
    expect(new Set(result.map((item) => item.timestamp)).size).toBe(result.length);
    expect(result.reduce((sum, item) => sum + (item.sampleCount ?? 0), 0)).toBe(3);
  });

  it('assigns samples on a bucket boundary to exactly one non-overlapping bucket', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:59.999Z', 10),
      point('2026-08-23T12:01:00.000Z', 30),
    ], '1h');

    expect(result.map((item) => [item.timestamp, item.sampleCount])).toEqual([
      ['2026-08-23T12:00:00.000Z', 1],
      ['2026-08-23T12:01:00.000Z', 1],
    ]);
  });

  it('preserves temporal gaps without creating empty traffic buckets', () => {
    const result = aggregateMetricHistory([
      point('2026-08-23T12:00:01.000Z', 10),
      point('2026-08-23T12:05:01.000Z', 20),
    ], '1h');

    expect(result.map((item) => item.timestamp)).toEqual([
      '2026-08-23T12:00:00.000Z',
      '2026-08-23T12:05:00.000Z',
    ]);
  });
});

describe('History + Trends: períodos longos e combinação consistente', () => {
  const row = (iso: string, count: number, avg: number, min: number, max: number, errors = 0): HourlyTrendRow => ({
    bucketStart: new Date(iso),
    sampleCount: count,
    rxBpsAvg: avg,
    rxBpsMin: min,
    rxBpsMax: max,
    txBpsAvg: avg * 2,
    txBpsMin: min * 2,
    txBpsMax: max * 2,
    rxErrors: errors,
    txErrors: errors + 1,
    rxDiscards: 0,
    txDiscards: 0,
  });

  it('buckets dos períodos longos e mínimo só neles (os períodos curtos mantêm a saída anterior)', () => {
    expect(historyBucketMilliseconds('30d')).toBe(3_600_000);
    expect(historyBucketMilliseconds('90d')).toBe(3 * 3_600_000);
    expect(historyBucketMilliseconds('180d')).toBe(6 * 3_600_000);
    expect(historyBucketMilliseconds('365d')).toBe(12 * 3_600_000);
    expect(aggregateMetricHistory([point('2026-08-23T12:00:05.000Z', 10)], '7d')[0]).not.toHaveProperty('rxBpsMin');
    expect(aggregateMetricHistory([point('2026-08-23T12:00:05.000Z', 10)], '30d')[0]).toHaveProperty('rxBpsMin', 10);
  });

  it('90d: agrega horas em buckets de 3 h com média PONDERADA pela quantidade de amostras, mínimo e máximo reais e somas', () => {
    const rows = [
      row('2026-10-01T00:00:00Z', 60, 100, 10, 500, 2),
      row('2026-10-01T01:00:00Z', 20, 400, 50, 900, 3),
      row('2026-10-01T04:00:00Z', 10, 7, 7, 7), // outro bucket (3 h)
    ];
    const out = combineHourlyHistory(rows, [], Number.POSITIVE_INFINITY, '90d');
    expect(out).toHaveLength(2);
    expect(out[0]!.timestamp).toBe('2026-10-01T00:00:00.000Z');
    expect(out[0]!.sampleCount).toBe(80);
    expect(out[0]!.rxBps).toBeCloseTo((60 * 100 + 20 * 400) / 80, 9);
    expect(out[0]!.rxBpsMin).toBe(10);
    expect(out[0]!.rxBpsMax).toBe(900);
    expect(out[0]!.rxErrors).toBe(5);
    expect(out[1]!.sampleCount).toBe(10);
  });

  it('virada dos 7 dias: antes da fronteira só agregados, depois só as horas calculadas do bruto — linha duplicada na fronteira é ignorada', () => {
    const boundary = Date.parse('2026-11-13T12:00:00Z');
    const trends = [row('2026-11-13T10:00:00Z', 6, 10, 1, 20), row('2026-11-13T11:00:00Z', 6, 20, 2, 30), row('2026-11-13T12:00:00Z', 6, 999, 999, 999)];
    const raw = [row('2026-11-13T12:00:00Z', 6, 30, 3, 40), row('2026-11-13T09:00:00Z', 6, 777, 777, 777)];
    const out = combineHourlyHistory(trends, raw, boundary, '30d');
    expect(out.map((p) => [p.timestamp, p.rxBps])).toEqual([
      ['2026-11-13T10:00:00.000Z', 10],
      ['2026-11-13T11:00:00.000Z', 20],
      ['2026-11-13T12:00:00.000Z', 30],
    ]);
  });

  it('sem interpolação: horas ausentes continuam ausentes e hora sem amostra utilizável (estatística NULL) não vira ponto', () => {
    const empty: HourlyTrendRow = { ...row('2026-11-01T01:00:00Z', 0, 0, 0, 0), sampleCount: 0, rxBpsAvg: null, rxBpsMin: null, rxBpsMax: null, txBpsAvg: null, txBpsMin: null, txBpsMax: null };
    const out = combineHourlyHistory([row('2026-11-01T00:00:00Z', 5, 10, 1, 19), empty, row('2026-11-01T03:00:00Z', 5, 30, 3, 39)], [], Number.POSITIVE_INFINITY, '30d');
    expect(out.map((p) => p.timestamp)).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-01T03:00:00.000Z']);
  });
});
