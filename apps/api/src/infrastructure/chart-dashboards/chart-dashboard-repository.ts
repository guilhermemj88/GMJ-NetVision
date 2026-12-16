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
import {
  CHART_DASHBOARD_DEFAULT_SECTION_ID,
  splitChartDashboardSections,
  type ChartDashboardDefinition,
  type ChartDashboardSectionPayload,
  type ChartDashboardVisibility,
} from '@gmj/shared';

export interface StoredChartDashboardSection {
  sectionKey: string;
  position: number;
  panelCount: number;
  definition: unknown;
}

export interface StoredChartDashboard {
  id: string;
  operator: string;
  uid: string;
  title: string;
  description: string | null;
  visibility: ChartDashboardVisibility;
  ownerId: string | null;
  ownerName: string | null;
  /** Para registros V2 é reconstruído a partir das seções; para legados é a definição completa. */
  definition: unknown;
  /** Total de painéis (calculado das seções ou do JSON legado). */
  panelCount?: number;
  sections?: StoredChartDashboardSection[];
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Metadados do dashboard (sem painéis) + seções persistidas separadamente. */
export function splitStoredDashboard(definition: ChartDashboardDefinition): {
  meta: Record<string, unknown>;
  sections: StoredChartDashboardSection[];
} {
  const { panels: _panels, ...meta } = definition;
  const payloads = splitChartDashboardSections(definition);
  const sections = payloads.map((payload, position) => {
    const panels = payload.panels.map((panel) => {
      const { sectionId: _sectionId, ...rest } = panel;
      return rest;
    });
    const storedPayload: ChartDashboardSectionPayload = { ...payload, panels };
    if (payload.id === CHART_DASHBOARD_DEFAULT_SECTION_ID) {
      const { title: _title, ...rest } = storedPayload;
      return { sectionKey: payload.id, position, panelCount: payload.panels.length, definition: { ...rest, title: 'Geral' } };
    }
    return { sectionKey: payload.id, position, panelCount: payload.panels.length, definition: storedPayload };
  });
  return { meta, sections };
}

/** Junta metadados e linhas de seção na definição declarativa completa. */
export function assembleStoredDefinition(meta: unknown, sections: readonly StoredChartDashboardSection[] | undefined): unknown {
  if (!sections || sections.length === 0) return meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return meta;
  const record = meta as Record<string, unknown>;
  const declared = Array.isArray(record.sections) ? (record.sections as Array<{ id?: string }>) : null;
  const panels: unknown[] = [];
  for (const section of [...sections].sort((a, b) => a.position - b.position)) {
    const payload = section.definition && typeof section.definition === 'object' && !Array.isArray(section.definition)
      ? (section.definition as Record<string, unknown>)
      : {};
    const sectionPanels = Array.isArray(payload.panels) ? payload.panels : [];
    for (const panel of sectionPanels) {
      if (section.sectionKey === CHART_DASHBOARD_DEFAULT_SECTION_ID) panels.push(panel);
      else if (panel && typeof panel === 'object' && !Array.isArray(panel)) panels.push({ ...(panel as Record<string, unknown>), sectionId: section.sectionKey });
      else panels.push(panel);
    }
  }
  if (!declared) return { ...record, panels };
  return { ...record, panels };
}

export function storedPanelCount(definition: unknown, sections?: readonly StoredChartDashboardSection[]): number {
  if (sections && sections.length > 0) return sections.reduce((total, section) => total + section.panelCount, 0);
  const panels = (definition as { panels?: unknown } | null)?.panels;
  return Array.isArray(panels) ? panels.length : 0;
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
  getByUid(operator: string, uid: string): Promise<StoredChartDashboard | null>;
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

  async getByUid(operator: string, uid: string): Promise<StoredChartDashboard | null> {
    const row = [...this.rows.values()].find((item) => item.operator === operator && item.uid === uid);
    return row ? this.clone(row) : null;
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
