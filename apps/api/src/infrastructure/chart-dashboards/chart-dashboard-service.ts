/**
 * Regras dos dashboards guardados (F3b): RBAC, isolamento por operadora, limites e concorrência otimista.
 *
 * Papéis:
 *  - VIEWER   — vê os partilhados e os seus; cria/edita/elimina apenas dashboards PESSOAIS seus; nunca altera partilhados.
 *  - OPERATOR — além disso partilha e edita os partilhados que criou.
 *  - ADMIN    — além disso edita/elimina qualquer partilhado e vê/elimina órfãos (dono removido).
 * Dashboards pessoais de outro usuário não existem para quem pergunta (404, nem confirmamos que existem).
 *
 * A definição gravada é sempre a reconstruída por `validateChartDashboard` (nunca o JSON recebido), com uid gerado
 * no servidor, título/descrição sincronizados com o registro e sem `readOnly`. Não há SQL nem configuração de rede.
 */
import { randomBytes } from 'node:crypto';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardDefinitionSizeIssue,
  chartDashboardSectionSizeIssue,
  chartDashboardUidFromTitle,
  splitChartDashboardSections,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardIssue,
  type ChartDashboardListResponse,
  type ChartDashboardPermissions,
  type ChartDashboardRecord,
  type ChartDashboardStorageLimits,
  type ChartDashboardSummary,
  type ChartDashboardValidateResponse,
  type ChartDashboardVisibility,
} from '@gmj/shared';
import { ChartDashboardUidConflictError, type ChartDashboardPatch, type ChartDashboardRepository, type StoredChartDashboard } from './chart-dashboard-repository';

export interface ChartDashboardUser {
  id: string;
  role: string;
  name?: string;
}

export type ChartDashboardAuditAction = 'create' | 'update' | 'duplicate' | 'delete';

export class ChartDashboardError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface ChartDashboardServiceOptions {
  repository: ChartDashboardRepository;
  operator: string;
  now?: () => number;
  audit?: (event: { action: ChartDashboardAuditAction; operator: string; userId: string; dashboardId: string; version: number; visibility: ChartDashboardVisibility }) => void;
  limits?: Partial<ChartDashboardStorageLimits> | undefined;
}

const ROLES = new Set(['ADMIN', 'OPERATOR', 'VIEWER']);

export function canShareCharts(role: string): boolean {
  return role === 'ADMIN' || role === 'OPERATOR';
}

/** O que `user` pode fazer com `row` (sem acesso ⇒ `null`). */
export function chartDashboardAccess(user: ChartDashboardUser, row: Pick<StoredChartDashboard, 'ownerId' | 'visibility'>): ChartDashboardPermissions | null {
  const own = row.ownerId !== null && row.ownerId === user.id;
  const admin = user.role === 'ADMIN';
  const visible = own || row.visibility === 'SHARED' || (admin && row.ownerId === null);
  if (!visible) return null;
  let canEdit: boolean;
  if (admin) canEdit = own || row.visibility === 'SHARED' || row.ownerId === null;
  else if (user.role === 'OPERATOR') canEdit = own;
  else canEdit = own && row.visibility === 'PRIVATE';
  return { canEdit, canDelete: canEdit, canShare: canEdit && canShareCharts(user.role) };
}

function definitionOf(row: StoredChartDashboard): ChartDashboardDefinition | null {
  const result = validateChartDashboard(row.definition);
  return result.ok ? result.dashboard : null;
}

export class ChartDashboardService {
  readonly operator: string;
  private readonly repository: ChartDashboardRepository;
  private readonly now: () => number;
  private readonly limits: ChartDashboardStorageLimits;

  constructor(private readonly options: ChartDashboardServiceOptions) {
    this.operator = options.operator;
    this.repository = options.repository;
    this.now = options.now ?? Date.now;
    this.limits = { ...CHART_DASHBOARD_STORAGE_LIMITS, ...(options.limits ?? {}) };
  }

  private assertUser(user: ChartDashboardUser): void {
    if (!ROLES.has(user.role)) throw new ChartDashboardError(403, 'CHARTS_FORBIDDEN', 'Papel sem acesso ao módulo de gráficos');
  }

  private summary(user: ChartDashboardUser, row: StoredChartDashboard, permissions: ChartDashboardPermissions): ChartDashboardSummary {
    const definition = row.definition as Partial<ChartDashboardDefinition> | null;
    return {
      id: row.id,
      uid: row.uid,
      title: row.title,
      description: row.description,
      visibility: row.visibility,
      owner: row.ownerId ? { id: row.ownerId, name: row.ownerName ?? (row.ownerId === user.id ? user.name ?? '' : '') } : null,
      version: row.version,
      panelCount: row.panelCount ?? (Array.isArray(definition?.panels) ? definition.panels.length : 0),
      tags: Array.isArray(definition?.tags) ? definition.tags.filter((tag): tag is string => typeof tag === 'string') : [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      permissions,
    };
  }

  private record(user: ChartDashboardUser, row: StoredChartDashboard, permissions: ChartDashboardPermissions): ChartDashboardRecord {
    const definition = definitionOf(row);
    // Registro gravado que deixou de ser válido (ex.: catálogo mudou): não devolve conteúdo não validado.
    if (!definition) throw new ChartDashboardError(422, 'CHARTS_DASHBOARD_STORED_INVALID', 'A definição guardada não é mais válida; elimine ou recrie este dashboard');
    return { ...this.summary(user, row, permissions), definition };
  }

  /** Validação de rascunho (editor e, no futuro, AION): nada é gravado. */
  validateDraft(user: ChartDashboardUser, definition: unknown): ChartDashboardValidateResponse {
    this.assertUser(user);
    const sizeIssue = this.sizeIssue(definition);
    if (sizeIssue) return { ok: false, issues: [sizeIssue], dashboard: null };
    const result = validateChartDashboard(definition, { nowMs: this.now() });
    if (!result.ok) return { ok: false, issues: result.issues, dashboard: null };
    const sectionIssues = this.sectionSizeIssues(result.dashboard);
    if (sectionIssues.length) return { ok: false, issues: sectionIssues, dashboard: null };
    const { readOnly: _readOnly, ...dashboard } = result.dashboard;
    return { ok: true, issues: [], dashboard };
  }

  private sizeIssue(definition: unknown): ChartDashboardIssue | null {
    return chartDashboardDefinitionSizeIssue(definition, this.limits.maxDefinitionBytes);
  }

  private sectionSizeIssues(definition: ChartDashboardDefinition): ChartDashboardIssue[] {
    const issues: ChartDashboardIssue[] = [];
    for (const section of splitChartDashboardSections(definition)) {
      const issue = chartDashboardSectionSizeIssue(section, this.limits.maxSectionBytes);
      if (issue) issues.push({ path: `$.sections[${section.id}]`, message: issue.message });
    }
    return issues;
  }

  /** Valida e normaliza a definição recebida para gravação com uid/título/descrição do registro. */
  private normalize(definition: unknown, meta: { uid: string; title: string; description: string | null }): ChartDashboardDefinition {
    const sizeIssue = this.sizeIssue(definition);
    if (sizeIssue) throw new ChartDashboardError(413, 'CHARTS_DASHBOARD_TOO_LARGE', sizeIssue.message);
    const first = validateChartDashboard(definition, { nowMs: this.now() });
    if (!first.ok) throw new ChartDashboardError(400, 'CHARTS_DASHBOARD_INVALID', 'Definição de dashboard inválida', { issues: first.issues.slice(0, 50) });
    const { readOnly: _readOnly, description: _description, ...rest } = first.dashboard;
    const candidate: ChartDashboardDefinition = { ...rest, uid: meta.uid, title: meta.title, ...(meta.description ? { description: meta.description } : {}) };
    const second = validateChartDashboard(candidate, { nowMs: this.now() });
    if (!second.ok) throw new ChartDashboardError(400, 'CHARTS_DASHBOARD_INVALID', 'Definição de dashboard inválida', { issues: second.issues.slice(0, 50) });
    // O que é gravado é `second.dashboard` (com uid/título/descrição do registro): o teto mede-se sobre o objeto final.
    const storedIssue = this.sizeIssue(second.dashboard);
    if (storedIssue) throw new ChartDashboardError(413, 'CHARTS_DASHBOARD_TOO_LARGE', storedIssue.message);
    const sectionIssues = this.sectionSizeIssues(second.dashboard);
    if (sectionIssues.length > 0) throw new ChartDashboardError(413, 'CHARTS_DASHBOARD_TOO_LARGE', sectionIssues[0]!.message, { issues: sectionIssues });
    return second.dashboard;
  }

  private async visibleRow(user: ChartDashboardUser, id: string): Promise<{ row: StoredChartDashboard; permissions: ChartDashboardPermissions }> {
    const row = await this.repository.get(this.operator, id);
    const permissions = row ? chartDashboardAccess(user, row) : null;
    if (!row || !permissions) throw new ChartDashboardError(404, 'CHARTS_DASHBOARD_NOT_FOUND', 'Dashboard não encontrado');
    return { row, permissions };
  }

  async list(user: ChartDashboardUser): Promise<ChartDashboardListResponse> {
    this.assertUser(user);
    const rows = await this.repository.list(this.operator, { ownerId: user.id, includeShared: true, includeOrphans: user.role === 'ADMIN' });
    const dashboards: ChartDashboardSummary[] = [];
    for (const row of rows) {
      const permissions = chartDashboardAccess(user, row);
      if (permissions) dashboards.push(this.summary(user, row, permissions));
    }
    return { operator: this.operator, dashboards, limits: { ...this.limits }, capabilities: { canCreate: true, canShare: canShareCharts(user.role) } };
  }

  async get(user: ChartDashboardUser, id: string): Promise<ChartDashboardRecord> {
    this.assertUser(user);
    const { row, permissions } = await this.visibleRow(user, id);
    return this.record(user, row, permissions);
  }

  private async assertCanStore(user: ChartDashboardUser, visibility: ChartDashboardVisibility): Promise<void> {
    if (visibility === 'SHARED' && !canShareCharts(user.role)) {
      throw new ChartDashboardError(403, 'CHARTS_DASHBOARD_SHARE_FORBIDDEN', 'Seu papel só pode guardar dashboards pessoais');
    }
    if ((await this.repository.countOwned(this.operator, user.id)) >= this.limits.maxPerOwner) {
      throw new ChartDashboardError(409, 'CHARTS_DASHBOARD_LIMIT', `Limite de ${this.limits.maxPerOwner} dashboards por usuário atingido`);
    }
    if (visibility === 'SHARED' && (await this.repository.countShared(this.operator)) >= this.limits.maxSharedPerOperator) {
      throw new ChartDashboardError(409, 'CHARTS_DASHBOARD_LIMIT', `Limite de ${this.limits.maxSharedPerOperator} dashboards partilhados atingido`);
    }
  }

  private async insert(user: ChartDashboardUser, input: { title: string; description: string | null; visibility: ChartDashboardVisibility; definition: unknown }): Promise<StoredChartDashboard> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const uid = chartDashboardUidFromTitle(input.title, randomBytes(4).toString('hex'));
      const definition = this.normalize(input.definition, { uid, title: input.title, description: input.description });
      try {
        return await this.repository.create({
          operator: this.operator,
          uid,
          title: input.title,
          description: input.description,
          visibility: input.visibility,
          ownerId: user.id,
          definition,
        });
      } catch (error) {
        if (!(error instanceof ChartDashboardUidConflictError)) throw error;
      }
    }
    throw new ChartDashboardError(503, 'CHARTS_DASHBOARD_UID_EXHAUSTED', 'Não foi possível gerar um identificador; tente novamente');
  }

  async create(user: ChartDashboardUser, input: { title: string; description: string | null; visibility: ChartDashboardVisibility; definition: unknown }): Promise<ChartDashboardRecord> {
    this.assertUser(user);
    await this.assertCanStore(user, input.visibility);
    const row = await this.insert(user, input);
    this.audit('create', user, row);
    return this.record(user, row, chartDashboardAccess(user, row)!);
  }

  /**
   * Inicialização idempotente de um dashboard de catálogo (ADMIN): a unicidade `(operator, uid)` do banco
   * garante um único registro mesmo com dois ADMINs concorrentes; o perdedor relê o registro vencedor sem sobrescrever.
   */
  async ensureCatalog(user: ChartDashboardUser, input: { catalogKey: string; definition: unknown }): Promise<{ record: ChartDashboardRecord; created: boolean }> {
    this.assertUser(user);
    if (user.role !== 'ADMIN') throw new ChartDashboardError(403, 'CHARTS_FORBIDDEN', 'Somente administradores inicializam dashboards de catálogo');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(input.catalogKey)) throw new ChartDashboardError(400, 'CHARTS_DASHBOARD_REQUEST_INVALID', 'Chave de catálogo inválida');
    const sizeIssue = this.sizeIssue(input.definition);
    if (sizeIssue) throw new ChartDashboardError(413, 'CHARTS_DASHBOARD_TOO_LARGE', sizeIssue.message);
    const first = validateChartDashboard(input.definition, { nowMs: this.now() });
    if (!first.ok) throw new ChartDashboardError(400, 'CHARTS_DASHBOARD_INVALID', 'Definição de dashboard inválida', { issues: first.issues.slice(0, 50) });
    if (first.dashboard.catalogOrigin?.key !== input.catalogKey) {
      throw new ChartDashboardError(400, 'CHARTS_DASHBOARD_INVALID', 'A origem do catálogo não corresponde à chave informada');
    }
    const uid = first.dashboard.uid;
    const title = first.dashboard.title;
    const description = first.dashboard.description ?? null;
    const definition = this.normalize(first.dashboard, { uid, title, description });
    const existing = await this.repository.getByUid(this.operator, uid);
    if (existing) return this.existingCatalogRecord(user, existing, input.catalogKey);
    await this.assertCanStore(user, 'SHARED');
    try {
      const row = await this.repository.create({
        operator: this.operator,
        uid,
        title,
        description,
        visibility: 'SHARED',
        ownerId: user.id,
        definition,
      });
      this.audit('create', user, row);
      return { record: this.record(user, row, chartDashboardAccess(user, row)!), created: true };
    } catch (error) {
      if (!(error instanceof ChartDashboardUidConflictError)) throw error;
      const raced = await this.repository.getByUid(this.operator, uid);
      if (raced) return this.existingCatalogRecord(user, raced, input.catalogKey);
      throw error;
    }
  }

  private existingCatalogRecord(user: ChartDashboardUser, row: StoredChartDashboard, catalogKey: string): { record: ChartDashboardRecord; created: boolean } {
    const permissions = chartDashboardAccess(user, row);
    const existingDefinition = definitionOf(row);
    if (!permissions || row.visibility !== 'SHARED' || existingDefinition?.catalogOrigin?.key !== catalogKey) {
      throw new ChartDashboardError(409, 'CHARTS_DASHBOARD_UID_CONFLICT', 'Já existe um dashboard com este identificador');
    }
    return { record: this.record(user, row, permissions), created: false };
  }

  async duplicate(user: ChartDashboardUser, id: string, input: { title?: string | undefined; visibility?: ChartDashboardVisibility | undefined }): Promise<ChartDashboardRecord> {
    this.assertUser(user);
    const { row } = await this.visibleRow(user, id);
    const source = definitionOf(row);
    if (!source) throw new ChartDashboardError(422, 'CHARTS_DASHBOARD_STORED_INVALID', 'A definição guardada não é mais válida');
    // Cópia de dashboard padrão da operadora não herda a origem de catálogo nem as etiquetas de catálogo.
    const { catalogOrigin: _catalogOrigin, tags: sourceTags, ...sourceRest } = source;
    const copiedSource: ChartDashboardDefinition = {
      ...sourceRest,
      ...(sourceTags ? { tags: sourceTags.filter((tag) => !tag.startsWith('catalogo:')) } : {}),
    };
    const visibility = input.visibility ?? 'PRIVATE';
    await this.assertCanStore(user, visibility);
    const title = input.title ?? `${row.title} (cópia)`.slice(0, 120);
    const copy = await this.insert(user, { title, description: row.description, visibility, definition: copiedSource });
    this.audit('duplicate', user, copy);
    return this.record(user, copy, chartDashboardAccess(user, copy)!);
  }

  async update(
    user: ChartDashboardUser,
    id: string,
    input: { version: number; title?: string | undefined; description?: string | null | undefined; visibility?: ChartDashboardVisibility | undefined; definition?: unknown },
  ): Promise<ChartDashboardRecord> {
    this.assertUser(user);
    const { row, permissions } = await this.visibleRow(user, id);
    if (!permissions.canEdit) throw new ChartDashboardError(403, 'CHARTS_DASHBOARD_READ_ONLY', 'Sem permissão para alterar este dashboard');
    if (row.version !== input.version) throw this.conflict(row.version);
    const visibility = input.visibility ?? row.visibility;
    if (visibility !== row.visibility) {
      if (!permissions.canShare) throw new ChartDashboardError(403, 'CHARTS_DASHBOARD_SHARE_FORBIDDEN', 'Seu papel não pode alterar a partilha');
      if (visibility === 'SHARED' && (await this.repository.countShared(this.operator)) >= this.limits.maxSharedPerOperator) {
        throw new ChartDashboardError(409, 'CHARTS_DASHBOARD_LIMIT', `Limite de ${this.limits.maxSharedPerOperator} dashboards partilhados atingido`);
      }
    }
    const title = input.title ?? row.title;
    const description = input.description === undefined ? row.description : input.description;
    const patch: ChartDashboardPatch = {};
    if (input.title !== undefined) patch.title = title;
    if (input.description !== undefined) patch.description = description;
    if (visibility !== row.visibility) patch.visibility = visibility;
    // Título/descrição vivem também dentro da definição: sempre regravada normalizada.
    const baseDefinition = input.definition !== undefined ? input.definition : definitionOf(row);
    if (!baseDefinition) throw new ChartDashboardError(422, 'CHARTS_DASHBOARD_STORED_INVALID', 'A definição guardada não é mais válida; envie uma nova definição');
    patch.definition = this.normalize(baseDefinition, { uid: row.uid, title, description });
    const updated = await this.repository.update(this.operator, id, input.version, patch);
    if (!updated) {
      const current = await this.repository.get(this.operator, id);
      if (!current || !chartDashboardAccess(user, current)) throw new ChartDashboardError(404, 'CHARTS_DASHBOARD_NOT_FOUND', 'Dashboard não encontrado');
      throw this.conflict(current.version);
    }
    this.audit('update', user, updated);
    return this.record(user, updated, chartDashboardAccess(user, updated)!);
  }

  async remove(user: ChartDashboardUser, id: string, version: number): Promise<void> {
    this.assertUser(user);
    const { row, permissions } = await this.visibleRow(user, id);
    if (!permissions.canDelete) throw new ChartDashboardError(403, 'CHARTS_DASHBOARD_READ_ONLY', 'Sem permissão para eliminar este dashboard');
    if (row.version !== version) throw this.conflict(row.version);
    if (!(await this.repository.delete(this.operator, id, version))) {
      const current = await this.repository.get(this.operator, id);
      if (!current) throw new ChartDashboardError(404, 'CHARTS_DASHBOARD_NOT_FOUND', 'Dashboard não encontrado');
      throw this.conflict(current.version);
    }
    this.audit('delete', user, row);
  }

  private conflict(currentVersion: number | null): ChartDashboardError {
    return new ChartDashboardError(409, 'CHARTS_DASHBOARD_VERSION_CONFLICT', 'O dashboard foi alterado por outra sessão. Recarregue ou guarde uma cópia.', { currentVersion });
  }

  private audit(action: ChartDashboardAuditAction, user: ChartDashboardUser, row: StoredChartDashboard): void {
    this.options.audit?.({ action, operator: this.operator, userId: user.id, dashboardId: row.id, version: row.version, visibility: row.visibility });
  }
}
