import { describe, expect, it } from 'vitest';
import {
  PPPOE_HISTORY_BUCKET_SECONDS,
  PPPOE_HISTORY_PERIODS,
  classifyPppoeSampleQuality,
  groupPppoeHistoryBuckets,
  pppoeBucketStart,
  pppoeHistoryWindow,
  sumPppoeHistoryPoints,
  type PppoeHistoryRawBucket,
} from './pppoe-history';

type RowInput = Omit<Partial<PppoeHistoryRawBucket>, 'bucketStart'> & { bucketStart: string };

function row(input: RowInput): PppoeHistoryRawBucket {
  const { bucketStart, ...overrides } = input;
  return {
    deviceId: 'ne40-bras-01',
    onlineLast: 1_000,
    onlineMin: 1_000,
    onlineMax: 1_000,
    validSamples: 1,
    failedSamples: 0,
    ...overrides,
    bucketStart: new Date(bucketStart),
  };
}

describe('PPPoE history bucketing', () => {
  it('truncates the instant to the bucket start (UTC epoch)', () => {
    expect(pppoeBucketStart(new Date('2026-12-11T12:07:30.000Z')).toISOString()).toBe(
      '2026-12-11T12:05:00.000Z',
    );
    expect(PPPOE_HISTORY_BUCKET_SECONDS).toBe(300);
    expect(pppoeBucketStart(new Date('2026-12-11T12:07:30.000Z'), 900).toISOString()).toBe(
      '2026-12-11T12:00:00.000Z',
    );
  });

  it('maps each period to a bounded bucket size', () => {
    expect(PPPOE_HISTORY_PERIODS['6h'].bucketSeconds).toBe(300);
    expect(PPPOE_HISTORY_PERIODS['24h'].bucketSeconds).toBe(300);
    expect(PPPOE_HISTORY_PERIODS['7d'].bucketSeconds).toBe(900);
    expect(PPPOE_HISTORY_PERIODS['30d'].bucketSeconds).toBe(3_600);
    const now = Date.parse('2026-12-11T12:00:00.000Z');
    const window = pppoeHistoryWindow('6h', now);
    expect(window.from.toISOString()).toBe('2026-12-11T06:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-12-11T12:00:00.000Z');
  });

  it('classifies sample quality from valid/failed counts', () => {
    expect(classifyPppoeSampleQuality(3, 0)).toBe('OK');
    expect(classifyPppoeSampleQuality(3, 2)).toBe('DEGRADED');
    expect(classifyPppoeSampleQuality(0, 4)).toBe('NO_DATA');
    expect(classifyPppoeSampleQuality(0, 0)).toBe('NO_DATA');
  });

  it('regroups 5-minute rows into the period bucket keeping extremes', () => {
    const points = groupPppoeHistoryBuckets(
      [
        row({ bucketStart: '2026-12-11T12:00:00.000Z', onlineLast: 1_000, onlineMin: 1_000, onlineMax: 1_000 }),
        row({ bucketStart: '2026-12-11T12:05:00.000Z', onlineLast: 900, onlineMin: 800, onlineMax: 950 }),
        row({ bucketStart: '2026-12-11T12:10:00.000Z', onlineLast: 850, onlineMin: 850, onlineMax: 850 }),
        row({
          bucketStart: '2026-12-11T12:15:00.000Z',
          onlineLast: null,
          onlineMin: null,
          onlineMax: null,
          validSamples: 0,
          failedSamples: 3,
        }),
      ],
      900,
    );

    expect(points).toHaveLength(2);
    expect(points[0]).toEqual({
      bucketStart: '2026-12-11T12:00:00.000Z',
      onlineLast: 850,
      onlineMin: 800,
      onlineMax: 1_000,
      validSamples: 3,
      failedSamples: 0,
      quality: 'OK',
      devicesReporting: 1,
    });
    expect(points[1]).toMatchObject({
      bucketStart: '2026-12-11T12:15:00.000Z',
      onlineLast: null,
      quality: 'NO_DATA',
      failedSamples: 3,
    });
  });

  it('marks a bucket with both valid and failed samples as DEGRADED', () => {
    const points = groupPppoeHistoryBuckets(
      [
        row({ bucketStart: '2026-12-11T12:00:00.000Z' }),
        row({
          bucketStart: '2026-12-11T12:05:00.000Z',
          onlineLast: null,
          onlineMin: null,
          onlineMax: null,
          validSamples: 0,
          failedSamples: 1,
        }),
      ],
      600,
    );
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ quality: 'DEGRADED', validSamples: 1, failedSamples: 1 });
  });
});

describe('PPPoE fleet series', () => {
  it('sums only the BNGs that reported in the bucket', () => {
    const first = groupPppoeHistoryBuckets([
      row({ bucketStart: '2026-12-11T12:00:00.000Z', onlineLast: 1_000, onlineMin: 900, onlineMax: 1_000 }),
      row({ bucketStart: '2026-12-11T12:05:00.000Z', onlineLast: 950, onlineMin: 950, onlineMax: 950 }),
    ]);
    const second = groupPppoeHistoryBuckets([
      row({
        deviceId: 'mx-01',
        bucketStart: '2026-12-11T12:00:00.000Z',
        onlineLast: 500,
        onlineMin: 480,
        onlineMax: 500,
      }),
    ]);

    const fleet = sumPppoeHistoryPoints([first, second]);
    expect(fleet[0]).toMatchObject({
      bucketStart: '2026-12-11T12:00:00.000Z',
      onlineLast: 1_500,
      onlineMin: 1_380,
      onlineMax: 1_500,
      devicesReporting: 2,
      quality: 'OK',
    });
    // Balde seguinte: só um BNG reportou; o outro não é inventado nem zerado.
    expect(fleet[1]).toMatchObject({
      bucketStart: '2026-12-11T12:05:00.000Z',
      onlineLast: 950,
      devicesReporting: 1,
      quality: 'OK',
    });
  });

  it('reports a bucket with no reporting BNG as NO_DATA instead of zero', () => {
    const onlyFailures = groupPppoeHistoryBuckets([
      row({
        bucketStart: '2026-12-11T12:00:00.000Z',
        onlineLast: null,
        onlineMin: null,
        onlineMax: null,
        validSamples: 0,
        failedSamples: 2,
      }),
    ]);
    const fleet = sumPppoeHistoryPoints([onlyFailures]);
    expect(fleet[0]).toMatchObject({
      onlineLast: null,
      devicesReporting: 0,
      quality: 'NO_DATA',
      failedSamples: 2,
    });
  });
});
