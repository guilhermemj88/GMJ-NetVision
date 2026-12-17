import { describe, expect, it } from 'vitest';
import { compareConversionSeries, previewPointsForValidation } from './virtual-interface-conversion-service';

const HOUR = 3_600_000;

function series(start: number, end: number, stepMs: number, fn: (t: number) => number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let t = start; t < end; t += stepMs) out.push([t, fn(t)]);
  return out;
}

describe('compareConversionSeries — equivalência por médias horárias', () => {
  const to = Date.UTC(2026, 11, 17, 0, 0, 0);
  const from = to - 6 * HOUR;

  it('compara resoluções incomensuráveis (60 s × 380 s) sem retornar SKIPPED', () => {
    const aggregate = series(from, to, 60_000, (t) => 1000 + Math.floor((t - from) / HOUR) * 10);
    const virtual = series(from + 10_000, to, 380_000, (t) => 1000 + Math.floor((t - from) / HOUR) * 10);
    const result = compareConversionSeries(virtual, aggregate, from, to);
    expect(result.status).toBe('OK');
    expect(result.pointsCompared).toBe(6);
  });

  it('reprova desvio sistemático acima dos limites e horas ausentes', () => {
    const aggregate = series(from, to, 60_000, () => 1000);
    const shifted = series(from, to, 380_000, () => 1080);
    const mismatch = compareConversionSeries(shifted, aggregate, from, to);
    expect(mismatch.status).toBe('MISMATCH');
    expect(mismatch.maxAbsDifference).toBe(80);

    const withGap = series(from, to - HOUR, 380_000, () => 1000);
    expect(compareConversionSeries(withGap, aggregate, from, to).status).toBe('MISMATCH');
  });

  it('trata ausência total de dados como NO_DATA e não inventa zero', () => {
    const result = compareConversionSeries([], series(from, to, 60_000, () => 0), from, to);
    expect(result.status).toBe('NO_DATA');
    expect(result.pointsCompared).toBe(0);
  });

  it('reagrupa pré-visualização de 380 s no mesmo bucket de 600 s usado pela consulta da virtual persistida', () => {
    const buckets = series(from, to, 380_000, (t) => 1000 + Math.floor((t - from) / HOUR) * 10)
      .map(([bucketStart, rxBps], index) => ({ bucketStart, rxBps, txBps: rxBps + index }));
    const preview = previewPointsForValidation(buckets, from, to, 380);

    expect(preview.rx.length).toBeGreaterThan(0);
    expect(preview.tx.length).toBe(preview.rx.length);
    for (const [timestamp] of preview.rx) {
      expect(timestamp % 600_000).toBe(0);
      expect(timestamp).toBeGreaterThanOrEqual(from);
      expect(timestamp).toBeLessThan(to);
    }
    const firstBucketStart = preview.rx[0]![0];
    const inFirstBucket = buckets.filter((bucket) =>
      bucket.bucketStart >= from
      && bucket.bucketStart < to
      && Math.floor(bucket.bucketStart / 600_000) * 600_000 === firstBucketStart);
    const expectedRx = inFirstBucket.reduce((sum, bucket) => sum + bucket.rxBps, 0) / inFirstBucket.length;
    expect(preview.rx[0]![1]).toBeCloseTo(expectedRx, 6);
  });
});
