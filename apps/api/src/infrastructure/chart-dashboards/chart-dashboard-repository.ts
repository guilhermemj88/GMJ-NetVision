/**
 * Persistência dos dashboards do módulo GRÁFICOS (F3b).
 *
 * Fica FORA de `infrastructure/charts` de propósito: aquele diretório é só leitura e um teste estático
 * proíbe escrita lá. Aqui só há CRUD da tabela "ChartDashboard" pelo cliente Prisma tipado
 * (sem SQL cru, sem $executeRaw) e TODA operação leva a operadora no filtro (isolamento).
 *
 * Concorrência otimista: update/delete só acontecem quando `version` ainda é a que o cliente editou
 * (`WHERE id AND operator AND version`); a gravação incrementa a versão na mesma instrução.
 */
import { randomUUID } from 'node:crypto';
import type { ChartDashboardVisibility } from '@gmj/shared';

export interface StoredChartDashboard {
  id: string;
  operator: string;
  uid: string;
  title: string;
  description: string | null;
  visibility: ChartDashboardVisibility;
  ownerId: string | null;
  ownerName: string | null;
  definition: unknown;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChartDashboardCreateInput {
  operator: string;
  uid: string;
  title: string;
  description: string | null;
  visibility: ChartDashboardVisibility;
  ownerId: string;
  definition: unknown;
}

export interface ChartDashboardPatch {
  title?: string;
  description?: string | null;
  visibility?: ChartDashboardVisibility;
  definition?: unknown;
}

export interface ChartDashboardListFilter {
  /** Dashboards deste usuário (pessoais e partilhados). */
  ownerId: string;
  /** Incluir todos os partilhados da operadora. */
  includeShared: boolean;
  /** Incluir os órfãos (dono removido) — só administradores. */
  includeOrphans: boolean;
}

/** uid repetido na mesma operadora (índice único). */
export class ChartDashboardUidConflictError extends Error {
  constructor() {
    super('uid já existe nesta operadora');
  }
}

export interface ChartDashboardRepository {
  list(operator: string, filter: ChartDashboardListFilter): Promise<StoredChartDashboard[]>;
  get(operator: string, id: string): Promise<StoredChartDashboard | null>;
  countOwned(operator: string, ownerId: string): Promise<number>;
  countShared(operator: string): Promise<number>;
  create(input: ChartDashboardCreateInput): Promise<StoredChartDashboard>;
  /** `null` quando o registro não existe ou a versão mudou (o chamador distingue relendo). */
  update(operator: string, id: string, expectedVersion: number, patch: ChartDashboardPatch): Promise<StoredChartDashboard | null>;
  /** `false` quando o registro não existe ou a versão mudou. */
  delete(operator: string, id: string, expectedVersion: number): Promise<boolean>;
}

/** Demonstração e testes: mesmo contrato, em memória, com as mesmas regras de versão e unicidade. */
export class InMemoryChartDashboardRepository implements ChartDashboardRepository {
  private readonly rows = new Map<string, StoredChartDashboard>();

  constructor(private readonly ownerNames: (ownerId: string) => string | null = () => null) {}

  private clone(row: StoredChartDashboard): StoredChartDashboard {
    return { ...row, ownerName: row.ownerId ? this.ownerNames(row.ownerId) ?? row.ownerName : null, definition: structuredClone(row.definition), createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
  }

  async list(operator: string, filter: ChartDashboardListFilter): Promise<StoredChartDashboard[]> {
    return [...this.rows.values()]
      .filter((row) => row.operator === operator)
      .filter((row) => row.ownerId === filter.ownerId || (filter.includeShared && row.visibility === 'SHARED') || (filter.includeOrphans && row.ownerId === null))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((row) => this.clone(row));
  }

  async get(operator: string, id: string): Promise<StoredChartDashboard | null> {
    const row = this.rows.get(id);
    return row && row.operator === operator ? this.clone(row) : null;
  }

  async countOwned(operator: string, ownerId: string): Promise<number> {
    return [...this.rows.values()].filter((row) => row.operator === operator && row.ownerId === ownerId).length;
  }

  async countShared(operator: string): Promise<number> {
    return [...this.rows.values()].filter((row) => row.operator === operator && row.visibility === 'SHARED').length;
  }

  async create(input: ChartDashboardCreateInput): Promise<StoredChartDashboard> {
    if ([...this.rows.values()].some((row) => row.operator === input.operator && row.uid === input.uid)) throw new ChartDashboardUidConflictError();
    const now = new Date();
    const row: StoredChartDashboard = { id: `cd-${randomUUID()}`, ...input, ownerName: null, definition: structuredClone(input.definition), version: 1, createdAt: now, updatedAt: now };
    this.rows.set(row.id, row);
    return this.clone(row);
  }

  async update(operator: string, id: string, expectedVersion: number, patch: ChartDashboardPatch): Promise<StoredChartDashboard | null> {
    const row = this.rows.get(id);
    if (!row || row.operator !== operator || row.version !== expectedVersion) return null;
    const next: StoredChartDashboard = {
      ...row,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
      ...(patch.definition !== undefined ? { definition: structuredClone(patch.definition) } : {}),
      version: row.version + 1,
      updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)),
    };
    this.rows.set(id, next);
    return this.clone(next);
  }

  async delete(operator: string, id: string, expectedVersion: number): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.operator !== operator || row.version !== expectedVersion) return false;
    this.rows.delete(id);
    return true;
  }

  /** Simula a remoção do usuário dono (FK ON DELETE SET NULL). Só para testes. */
  orphanOwner(ownerId: string): void {
    for (const row of this.rows.values()) if (row.ownerId === ownerId) row.ownerId = null;
  }
}
