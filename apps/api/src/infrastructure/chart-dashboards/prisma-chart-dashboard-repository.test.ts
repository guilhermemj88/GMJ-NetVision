import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma';
import { ChartDashboardUidConflictError } from './chart-dashboard-repository';
import { PrismaChartDashboardRepository } from './prisma-chart-dashboard-repository';

function fakeDb() {
  const chartDashboard = {
    findMany: vi.fn(async (_args?: unknown) => []),
    findFirst: vi.fn(async (_args?: unknown) => null as unknown),
    count: vi.fn(async (_args?: unknown) => 0),
    create: vi.fn(async (_args?: unknown) => ({})),
    updateMany: vi.fn(async (_args?: unknown) => ({ count: 1 })),
    deleteMany: vi.fn(async (_args?: unknown) => ({ count: 1 })),
  };
  const db = { chartDashboard, $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work({ chartDashboard })) };
  return { db, chartDashboard };
}

const row = { id: 'd1', operator: 'IMPLANTAR', uid: 'a', title: 'A', description: null, visibility: 'PRIVATE', ownerId: 'u1', definition: {}, version: 2, createdAt: new Date(), updatedAt: new Date(), owner: { name: 'Ana' } };

describe('PrismaChartDashboardRepository', () => {
  it('toda consulta filtra pela operadora', async () => {
    const { db, chartDashboard } = fakeDb();
    const repository = new PrismaChartDashboardRepository(db as never);
    await repository.list('IMPLANTAR', { ownerId: 'u1', includeShared: true, includeOrphans: false });
    expect(chartDashboard.findMany.mock.calls[0]![0]).toMatchObject({ where: { operator: 'IMPLANTAR', OR: [{ ownerId: 'u1' }, { visibility: 'SHARED' }] } });
    await repository.get('IMPLANTAR', 'd1');
    expect(chartDashboard.findFirst.mock.calls[0]![0]).toMatchObject({ where: { id: 'd1', operator: 'IMPLANTAR' } });
    await repository.countOwned('IMPLANTAR', 'u1');
    await repository.countShared('IMPLANTAR');
    expect(chartDashboard.count.mock.calls.map((call) => (call as unknown as [{ where: object }])[0].where)).toEqual([{ operator: 'IMPLANTAR', ownerId: 'u1' }, { operator: 'IMPLANTAR', visibility: 'SHARED' }]);
  });

  it('update e delete condicionados à versão, com incremento atômico', async () => {
    const { db, chartDashboard } = fakeDb();
    chartDashboard.findFirst.mockResolvedValueOnce(row);
    const repository = new PrismaChartDashboardRepository(db as never);
    const updated = await repository.update('IMPLANTAR', 'd1', 1, { title: 'B' });
    expect(chartDashboard.updateMany.mock.calls[0]![0]).toEqual({ where: { id: 'd1', operator: 'IMPLANTAR', version: 1 }, data: { title: 'B', version: { increment: 1 } } });
    expect(updated).toMatchObject({ id: 'd1', ownerName: 'Ana' });
    chartDashboard.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await repository.update('IMPLANTAR', 'd1', 1, { title: 'C' })).toBeNull();
    expect(await repository.delete('IMPLANTAR', 'd1', 3)).toBe(true);
    expect(chartDashboard.deleteMany.mock.calls[0]![0]).toEqual({ where: { id: 'd1', operator: 'IMPLANTAR', version: 3 } });
    chartDashboard.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect(await repository.delete('IMPLANTAR', 'd1', 3)).toBe(false);
  });

  it('uid repetido vira erro de domínio', async () => {
    const { db, chartDashboard } = fakeDb();
    chartDashboard.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }));
    const repository = new PrismaChartDashboardRepository(db as never);
    await expect(repository.create({ operator: 'IMPLANTAR', uid: 'a', title: 'A', description: null, visibility: 'PRIVATE', ownerId: 'u1', definition: {} })).rejects.toBeInstanceOf(ChartDashboardUidConflictError);
  });
});
