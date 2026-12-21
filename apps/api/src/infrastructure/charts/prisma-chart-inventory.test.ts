import { describe, expect, it, vi } from 'vitest';
import { PrismaChartInventory } from './prisma-chart-inventory';

describe('PrismaChartInventory dynamic PPPoE exclusion', () => {
  const row = {
    id: 'iface-1',
    name: 'Eth-Trunk1',
    alias: null,
    description: 'Eth-Trunk1',
    speedBps: 1_000_000_000n,
    deviceId: 'device-1',
    device: { hostname: 'RTR-01', displayName: 'RTR 01', site: 'CWB', vendor: 'Huawei', model: 'NE40' },
  };

  it('não resolve sessão PPPoE dinâmica como alvo de gráfico', async () => {
    for (const name of ['<pppoe-luizalmeida>', 'pp0.12345']) {
      const prisma = {
        interface: {
          findUnique: vi.fn().mockResolvedValue({ ...row, name, description: name }),
        },
      };
      const inventory = new PrismaChartInventory(prisma as never);
      await expect(inventory.getInterface('iface-1')).resolves.toBeNull();
    }
    const prisma = { interface: { findUnique: vi.fn().mockResolvedValue(row) } };
    await expect(new PrismaChartInventory(prisma as never).getInterface('iface-1')).resolves.toMatchObject({
      id: 'iface-1',
      name: 'Eth-Trunk1',
    });
  });

  it('exclui interfaces dinâmicas na listagem automática mantendo paginação/contagem no mesmo filtro', async () => {
    const findMany = vi.fn().mockResolvedValue([row]);
    const count = vi.fn().mockResolvedValue(1);
    const prisma = { interface: { findMany, count } };
    const inventory = new PrismaChartInventory(prisma as never);

    const page = await inventory.listInterfaces({ deviceIds: ['device-1'], limit: 10, offset: 0 });

    expect(page.total).toBe(1);
    expect(page.items.map((item) => item.name)).toEqual(['Eth-Trunk1']);
    const where = findMany.mock.calls[0]?.[0]?.where;
    expect(JSON.stringify(where)).toContain('<pppoe-');
    expect(where).toEqual(count.mock.calls[0]?.[0]?.where);
  });
});
