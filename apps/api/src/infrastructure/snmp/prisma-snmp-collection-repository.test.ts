import { describe, expect, it, vi } from 'vitest';
import { PrismaSnmpCollectionRepository } from './prisma-snmp-collection-repository';

function sqlText(value: unknown): string {
  const sql = value as { strings?: string[]; sql?: string };
  return Array.isArray(sql.strings) ? sql.strings.join('?') : String(sql.sql ?? '');
}

describe('PrismaSnmpCollectionRepository PPPoE dynamic exclusion', () => {
  it('aplica a exclusão de sessões dinâmicas no CTE usado por inventário, resumos e plano seletivo', async () => {
    const queries: unknown[] = [];
    const prisma = {
      $queryRaw: vi.fn(async (query: unknown) => {
        queries.push(query);
        return [];
      }),
    };
    const repository = new PrismaSnmpCollectionRepository(prisma as never);

    await repository.listEffectiveSelectiveRows('VNT', 180);
    await repository.listDeviceSummaries('VNT', 180);
    await repository.listInventory('VNT', 180, {
      limit: 50,
      offset: 0,
    } as never);

    expect(queries).toHaveLength(4);
    for (const query of queries) {
      const text = sqlText(query);
      expect(text).toContain("LIKE '<pppoe-%'");
      expect(text).toContain('pp0');
    }
  });

  it('não aceita interface dinâmica como alvo de política seletiva', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: 'physical', deviceId: 'dev-1', name: 'Eth-Trunk1', description: 'Eth-Trunk1' },
      { id: 'dynamic', deviceId: 'dev-1', name: '<pppoe-user>', description: '<pppoe-user>' },
      { id: 'junos', deviceId: 'dev-1', name: 'pp0.99', description: 'pp0.99' },
    ]);
    const repository = new PrismaSnmpCollectionRepository({
      interface: { findMany },
    } as never);

    await expect(repository.findInterfaces(['physical', 'dynamic', 'junos'])).resolves.toEqual([
      { interfaceId: 'physical', deviceId: 'dev-1' },
    ]);
  });
});
