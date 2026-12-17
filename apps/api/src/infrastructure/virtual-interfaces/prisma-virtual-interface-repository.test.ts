import { describe, expect, it } from 'vitest';
import { PrismaVirtualInterfaceRepository } from './prisma-virtual-interface-repository';

function fakeDb() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    virtualInterface: { findFirst: async () => ({ id: 'vi1' }) },
    $executeRawUnsafe: async (sql: string, ...params: unknown[]) => {
      calls.push({ sql, params });
      return 1;
    },
  };
  return { db, calls };
}

describe('PrismaVirtualInterfaceRepository — SQL bruto', () => {
  it('faz cast explícito de timestamp em todos os parâmetros temporais de upsertSamples', async () => {
    const { db, calls } = fakeDb();
    const repo = new PrismaVirtualInterfaceRepository(db as never);
    await repo.upsertSamples('IMPLANTAR', 'vi1', [
      {
        timestamp: new Date('2026-12-16T12:00:00.000Z'),
        revisionVersion: 1,
        rxBps: 100,
        txBps: 200,
        memberCount: 2,
        membersPresent: 2,
        alignedMembers: 0,
        quality: 'COMPLETE',
        source: 'BACKFILL_RAW',
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain('$2::timestamp');
    expect(calls[0]!.sql).toContain('$11::timestamp');
    expect(calls[0]!.sql).not.toMatch(/\$11(?!::timestamp)/);
  });

  it('faz cast explícito de timestamp em upsertHourly e mantenha min/max nulos', async () => {
    const { db, calls } = fakeDb();
    const repo = new PrismaVirtualInterfaceRepository(db as never);
    await repo.upsertHourly('IMPLANTAR', 'vi1', [
      {
        bucketStart: new Date('2026-12-16T12:00:00.000Z'),
        sampleCount: 1,
        rxBpsAvg: 100,
        rxBpsMin: null,
        rxBpsMax: null,
        txBpsAvg: 200,
        txBpsMin: null,
        txBpsMax: null,
        quality: 'HOURLY_APPROX',
        source: 'BACKFILL_HOURLY',
        firstSampleAt: null,
        lastSampleAt: null,
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain('$2::timestamp');
    expect(calls[0]!.sql).toContain('$12::timestamp');
    expect(calls[0]!.sql).toContain('$13::timestamp');
    expect(calls[0]!.params.some((value) => value === null)).toBe(true);
  });
});
