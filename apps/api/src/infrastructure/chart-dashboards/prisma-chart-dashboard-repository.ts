/**
 * Repositório Prisma dos dashboards (tabela "ChartDashboard", migration 20261213120000_chart_dashboards).
 * Só o cliente tipado; toda consulta filtra por operadora; update/delete condicionados à versão.
 */
import type { ChartDashboardVisibility } from '@gmj/shared';
import { Prisma, type PrismaClient } from '../../generated/prisma';
import {
  ChartDashboardUidConflictError,
  type ChartDashboardCreateInput,
  type ChartDashboardListFilter,
  type ChartDashboardPatch,
  type ChartDashboardRepository,
  type StoredChartDashboard,
} from './chart-dashboard-repository';

type Db = Pick<PrismaClient, 'chartDashboard' | '$transaction'>;

const SELECT = {
  id: true,
  operator: true,
  uid: true,
  title: true,
  description: true,
  visibility: true,
  ownerId: true,
  definition: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { name: true } },
} as const;

type Row = {
  id: string;
  operator: string;
  uid: string;
  title: string;
  description: string | null;
  visibility: ChartDashboardVisibility;
  ownerId: string | null;
  definition: unknown;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  owner: { name: string } | null;
};

function toStored(row: Row): StoredChartDashboard {
  const { owner, ...rest } = row;
  return { ...rest, ownerName: owner?.name ?? null };
}

export class PrismaChartDashboardRepository implements ChartDashboardRepository {
  constructor(private readonly db: Db) {}

  async list(operator: string, filter: ChartDashboardListFilter): Promise<StoredChartDashboard[]> {
    const or: Prisma.ChartDashboardWhereInput[] = [{ ownerId: filter.ownerId }];
    if (filter.includeShared) or.push({ visibility: 'SHARED' });
    if (filter.includeOrphans) or.push({ ownerId: null });
    const rows = await this.db.chartDashboard.findMany({ where: { operator, OR: or }, orderBy: { updatedAt: 'desc' }, take: 1000, select: SELECT });
    return (rows as Row[]).map(toStored);
  }

  async get(operator: string, id: string): Promise<StoredChartDashboard | null> {
    const row = await this.db.chartDashboard.findFirst({ where: { id, operator }, select: SELECT });
    return row ? toStored(row as Row) : null;
  }

  countOwned(operator: string, ownerId: string): Promise<number> {
    return this.db.chartDashboard.count({ where: { operator, ownerId } });
  }

  countShared(operator: string): Promise<number> {
    return this.db.chartDashboard.count({ where: { operator, visibility: 'SHARED' } });
  }

  async create(input: ChartDashboardCreateInput): Promise<StoredChartDashboard> {
    try {
      const row = await this.db.chartDashboard.create({
        data: { ...input, definition: input.definition as Prisma.InputJsonValue },
        select: SELECT,
      });
      return toStored(row as Row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ChartDashboardUidConflictError();
      throw error;
    }
  }

  async update(operator: string, id: string, expectedVersion: number, patch: ChartDashboardPatch): Promise<StoredChartDashboard | null> {
    return this.db.$transaction(async (tx) => {
      const result = await tx.chartDashboard.updateMany({
        where: { id, operator, version: expectedVersion },
        data: {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
          ...(patch.definition !== undefined ? { definition: patch.definition as Prisma.InputJsonValue } : {}),
          version: { increment: 1 },
        },
      });
      if (result.count !== 1) return null;
      const row = await tx.chartDashboard.findFirst({ where: { id, operator }, select: SELECT });
      return row ? toStored(row as Row) : null;
    });
  }

  async delete(operator: string, id: string, expectedVersion: number): Promise<boolean> {
    const result = await this.db.chartDashboard.deleteMany({ where: { id, operator, version: expectedVersion } });
    return result.count === 1;
  }
}
