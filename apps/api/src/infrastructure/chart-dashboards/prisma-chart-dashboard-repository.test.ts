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
  const chartDashboardSection = {
    createMany: vi.fn(async (_args?: unknown) => ({ count: 0 })),
    deleteMany: vi.fn(async (_args?: unknown) => ({ count: 0 })),
  };
  const db = { chartDashboard, chartDashboardSection, $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work({ chartDashboard, chartDashboardSection })) };
  return { db, chartDashboard, chartDashboardSection };
}

function validDefinition() {
  return {
    schemaVersion: 2 as const,
    uid: 'a',
    title: 'A',
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [],
    sections: [{ id: 's1', title: 'Seção 1' }],
    panels: [
      {
        id: 'p1',
        type: 'timeseries' as const,
        title: 'Tráfego',
        sectionId: 's1',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps' as const, target: { interfaceId: 'if1' } }],
      },
    ],
  };
}

const row = { id: 'd1', operator: 'IMPLANTAR', uid: 'a', title: 'A', description: null, visibility: 'PRIVATE', ownerId: 'u1', definition: {}, version: 2, createdAt: new Date(), updatedAt: new Date(), owner: { name: 'Ana' }, sections: [] };

describe('PrismaChartDashboardRepository', () => {
  it('toda consulta filtra pela operadora', async () => {
    const { db, chartDashboard } = fakeDb();
    const repository = new PrismaChartDashboardRepository(db as never);
    await repository.list('IMPLANTAR', { ownerId: 'u1', includeShared: true, includeOrphans: false });
    expect(chartDashboard.findMany.mock.calls[0]![0]).toMatchObject({ where: { operator: 'IMPLANTAR', OR: [{ ownerId: 'u1' }, { visibility: 'SHARED' }] } });
    await repository.get('IMPLANTAR', 'd1');
    expect(chartDashboard.findFirst.mock.calls[0]![0]).toMatchObject({ where: { id: 'd1', operator: 'IMPLANTAR' } });
    await repository.getByUid('IMPLANTAR', 'catalogo-a');
    expect(chartDashboard.findFirst.mock.calls[1]![0]).toMatchObject({ where: { operator: 'IMPLANTAR', uid: 'catalogo-a' } });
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
    await expect(repository.create({ operator: 'IMPLANTAR', uid: 'a', title: 'A', description: null, visibility: 'PRIVATE', ownerId: 'u1', definition: validDefinition() })).rejects.toBeInstanceOf(ChartDashboardUidConflictError);
  });

  it('grava metadados e seções e remonta a definição sem painéis no metadado', async () => {
    const { db, chartDashboard, chartDashboardSection } = fakeDb();
    const definition = validDefinition();
    chartDashboard.create.mockResolvedValueOnce({ id: 'd1' });
    chartDashboard.findFirst.mockResolvedValueOnce({
      ...row,
      definition: { ...definition, panels: undefined },
      sections: [{ sectionKey: 's1', position: 0, panelCount: 1, definition: { id: 's1', title: 'Seção 1', panels: [{ ...definition.panels[0], sectionId: undefined }] } }],
    });
    const repository = new PrismaChartDashboardRepository(db as never);
    const created = await repository.create({ operator: 'IMPLANTAR', uid: 'a', title: 'A', description: null, visibility: 'PRIVATE', ownerId: 'u1', definition });
    expect(chartDashboard.create.mock.calls[0]![0]).toMatchObject({ data: { definition: expect.not.objectContaining({ panels: expect.anything() }) } });
    expect(chartDashboardSection.createMany.mock.calls[0]![0]).toMatchObject({
      data: [{ sectionKey: 's1', position: 0, panelCount: 1, dashboardId: 'd1' }],
    });
    expect((created.definition as typeof definition).panels[0]!.sectionId).toBe('s1');
    expect(created.panelCount).toBe(1);

    chartDashboard.findFirst.mockResolvedValueOnce({
      ...row,
      version: 3,
      sections: [{ sectionKey: 's1', position: 0, panelCount: 1, definition: { id: 's1', title: 'Seção 1', panels: [{ ...definition.panels[0], sectionId: undefined }] } }],
    });
    await repository.update('IMPLANTAR', 'd1', 2, { definition });
    expect(chartDashboard.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: 'd1', operator: 'IMPLANTAR', version: 2 } });
    expect(chartDashboardSection.deleteMany).toHaveBeenCalledWith({ where: { dashboardId: 'd1' } });
    expect(chartDashboardSection.createMany.mock.calls[1]![0]).toMatchObject({ data: [{ sectionKey: 's1', dashboardId: 'd1' }] });
  });
});
