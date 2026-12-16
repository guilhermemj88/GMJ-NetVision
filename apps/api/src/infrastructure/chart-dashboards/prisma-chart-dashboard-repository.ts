/**
 * Repositório Prisma dos dashboards (tabelas "ChartDashboard" + "ChartDashboardSection", V2).
 * Metadados e seções são gravados na mesma transação; leitura monta a definição completa.
 * Toda consulta filtra por operadora; update/delete condicionados à versão.
 */
import type { ChartDashboardDefinition, ChartDashboardVisibility } from '@gmj/shared';
import { Prisma, type PrismaClient } from '../../generated/prisma';
import {
  ChartDashboardUidConflictError,
  assembleStoredDefinition,
  splitStoredDashboard,
  storedPanelCount,
  type ChartDashboardCreateInput,
  type ChartDashboardListFilter,
  type ChartDashboardPatch,
  type ChartDashboardRepository,
  type StoredChartDashboard,
  type StoredChartDashboardSection,
} from './chart-dashboard-repository';

type Db = Pick<PrismaClient, 'chartDashboard' | 'chartDashboardSection' | '$transaction'>;

const BASE_SELECT = {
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

const SELECT = {
  ...BASE_SELECT,
  sections: { select: { sectionKey: true, position: true, panelCount: true, definition: true }, orderBy: { position: 'asc' as const } },
} as const;

const LIST_SELECT = {
  ...BASE_SELECT,
  sections: { select: { sectionKey: true, position: true, panelCount: true }, orderBy: { position: 'asc' as const } },
} as const;

type RawSection = { sectionKey: string; position: number; panelCount: number; definition?: unknown };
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
  sections?: RawSection[];
};

function rowSections(row: Row): StoredChartDashboardSection[] {
  return (row.sections ?? []).map((section) => ({
    sectionKey: section.sectionKey,
    position: section.position,
    panelCount: section.panelCount,
    definition: section.definition ?? {},
  }));
}

function toStored(row: Row, withDefinition = true): StoredChartDashboard {
  const { owner, sections, ...rest } = row;
  const rows = rowSections(row);
  const definition = withDefinition ? assembleStoredDefinition(rest.definition, rows) : rest.definition;
  return {
    ...rest,
    definition,
    ownerName: owner?.name ?? null,
    panelCount: storedPanelCount(rest.definition, rows),
    ...(withDefinition ? { sections: rows } : {}),
  };
}

function sectionRows(definition: ChartDashboardDefinition) {
  return splitStoredDashboard(definition).sections.map((section) => ({
    sectionKey: section.sectionKey,
    position: section.position,
    panelCount: section.panelCount,
    definition: section.definition as Prisma.InputJsonValue,
  }));
}

export class PrismaChartDashboardRepository implements ChartDashboardRepository {
  constructor(private readonly db: Db) {}

  async list(operator: string, filter: ChartDashboardListFilter): Promise<StoredChartDashboard[]> {
    const or: Prisma.ChartDashboardWhereInput[] = [{ ownerId: filter.ownerId }];
    if (filter.includeShared) or.push({ visibility: 'SHARED' });
    if (filter.includeOrphans) or.push({ ownerId: null });
    const rows = await this.db.chartDashboard.findMany({ where: { operator, OR: or }, orderBy: { updatedAt: 'desc' }, take: 1000, select: LIST_SELECT });
    return (rows as Row[]).map((row) => toStored(row, false));
  }

  async get(operator: string, id: string): Promise<StoredChartDashboard | null> {
    const row = await this.db.chartDashboard.findFirst({ where: { id, operator }, select: SELECT });
    return row ? toStored(row as Row) : null;
  }

  async getByUid(operator: string, uid: string): Promise<StoredChartDashboard | null> {
    const row = await this.db.chartDashboard.findFirst({ where: { operator, uid }, select: SELECT });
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
      const definition = input.definition as ChartDashboardDefinition;
      const { meta } = splitStoredDashboard(definition);
      const sections = sectionRows(definition);
      return await this.db.$transaction(async (tx) => {
        const row = await tx.chartDashboard.create({
          data: { ...input, definition: meta as Prisma.InputJsonValue },
          select: BASE_SELECT,
        });
        if (sections.length > 0) {
          await tx.chartDashboardSection.createMany({
            data: sections.map((section) => ({ ...section, dashboardId: row.id })),
          });
        }
        const full = await tx.chartDashboard.findFirst({ where: { id: row.id, operator: input.operator }, select: SELECT });
        return toStored(full as Row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ChartDashboardUidConflictError();
      throw error;
    }
  }

  async update(operator: string, id: string, expectedVersion: number, patch: ChartDashboardPatch): Promise<StoredChartDashboard | null> {
    return this.db.$transaction(async (tx) => {
      const nextDefinition = patch.definition as ChartDashboardDefinition | undefined;
      const split = nextDefinition ? splitStoredDashboard(nextDefinition) : null;
      const sections = nextDefinition ? sectionRows(nextDefinition) : [];
      const result = await tx.chartDashboard.updateMany({
        where: { id, operator, version: expectedVersion },
        data: {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
          ...(split ? { definition: split.meta as Prisma.InputJsonValue } : {}),
          version: { increment: 1 },
        },
      });
      if (result.count !== 1) return null;
      if (split) {
        await tx.chartDashboardSection.deleteMany({ where: { dashboardId: id } });
        if (sections.length > 0) {
          await tx.chartDashboardSection.createMany({ data: sections.map((section) => ({ ...section, dashboardId: id })) });
        }
      }
      const row = await tx.chartDashboard.findFirst({ where: { id, operator }, select: SELECT });
      return row ? toStored(row as Row) : null;
    });
  }

  async delete(operator: string, id: string, expectedVersion: number): Promise<boolean> {
    const result = await this.db.chartDashboard.deleteMany({ where: { id, operator, version: expectedVersion } });
    return result.count === 1;
  }
}
