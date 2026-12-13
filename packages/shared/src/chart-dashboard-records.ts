/**
 * Dashboards guardados (F3b): contratos da API CRUD e formato de importação/exportação.
 * A definição guardada é SEMPRE um `ChartDashboardDefinition` aprovado por `validateChartDashboard`.
 */
import { validateChartDashboard, type ChartDashboardDefinition, type ChartDashboardIssue } from './chart-dashboard';

export type ChartDashboardVisibility = 'PRIVATE' | 'SHARED';
export const CHART_DASHBOARD_VISIBILITIES: readonly ChartDashboardVisibility[] = ['PRIVATE', 'SHARED'];

export type ChartDashboardStorageLimits = { [K in 'maxPerOwner' | 'maxSharedPerOperator' | 'maxDefinitionBytes' | 'maxImportBytes']: number };

export const CHART_DASHBOARD_STORAGE_LIMITS = {
  /** Dashboards por usuário (pessoais + partilhados que ele criou). */
  maxPerOwner: 100,
  /** Dashboards partilhados por operadora. */
  maxSharedPerOperator: 500,
  /** Tamanho da definição serializada. */
  maxDefinitionBytes: 128 * 1024,
  /** Tamanho de um arquivo de importação. */
  maxImportBytes: 256 * 1024,
} as const;

export interface ChartDashboardOwner {
  id: string;
  name: string;
}

export interface ChartDashboardPermissions {
  canEdit: boolean;
  canDelete: boolean;
  /** Pode tornar partilhado (ou voltar a pessoal). */
  canShare: boolean;
}

export interface ChartDashboardSummary {
  id: string;
  uid: string;
  title: string;
  description: string | null;
  visibility: ChartDashboardVisibility;
  owner: ChartDashboardOwner | null;
  /** Versão para controle de concorrência otimista (cada gravação incrementa). */
  version: number;
  panelCount: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  permissions: ChartDashboardPermissions;
}

export interface ChartDashboardRecord extends ChartDashboardSummary {
  definition: ChartDashboardDefinition;
}

export interface ChartDashboardListResponse {
  operator: string;
  dashboards: ChartDashboardSummary[];
  limits: ChartDashboardStorageLimits;
  /** O que o usuário atual pode fazer de forma geral (a API continua decidindo caso a caso). */
  capabilities: { canCreate: boolean; canShare: boolean };
}

export interface ChartDashboardCreateRequest {
  title: string;
  description?: string | null;
  visibility: ChartDashboardVisibility;
  definition: unknown;
}

export interface ChartDashboardUpdateRequest {
  /** Versão que o cliente editou; diferente da atual ⇒ 409. */
  version: number;
  title?: string;
  description?: string | null;
  visibility?: ChartDashboardVisibility;
  definition?: unknown;
}

export interface ChartDashboardDuplicateRequest {
  title?: string;
  visibility?: ChartDashboardVisibility;
}

export interface ChartDashboardValidateResponse {
  ok: boolean;
  issues: ChartDashboardIssue[];
  /** Definição normalizada (somente campos conhecidos) quando `ok`. */
  dashboard: ChartDashboardDefinition | null;
}

/** Erro 409 de versão: devolve a versão atual para o cliente decidir (recarregar ou salvar cópia). */
export interface ChartDashboardConflict {
  code: 'CHARTS_DASHBOARD_VERSION_CONFLICT';
  message: string;
  currentVersion: number | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Importação / exportação
// ---------------------------------------------------------------------------------------------------------------------

export const CHART_DASHBOARD_EXPORT_KIND = 'gmj-netvision.chart-dashboard' as const;
export const CHART_DASHBOARD_EXPORT_VERSION = 1 as const;

export interface ChartDashboardExport {
  kind: typeof CHART_DASHBOARD_EXPORT_KIND;
  exportVersion: typeof CHART_DASHBOARD_EXPORT_VERSION;
  exportedAt: string;
  dashboard: ChartDashboardDefinition;
}

/** Envelope de exportação. Nunca leva dono, ID interno, versão ou permissões. */
export function exportChartDashboard(dashboard: ChartDashboardDefinition, nowMs = Date.now()): ChartDashboardExport {
  const { readOnly: _readOnly, ...definition } = dashboard;
  return {
    kind: CHART_DASHBOARD_EXPORT_KIND,
    exportVersion: CHART_DASHBOARD_EXPORT_VERSION,
    exportedAt: new Date(nowMs).toISOString(),
    dashboard: definition,
  };
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

export type ChartDashboardImportResult =
  | { ok: true; dashboard: ChartDashboardDefinition }
  | { ok: false; issues: ChartDashboardIssue[] };

/**
 * Lê um arquivo/colagem de dashboard. Aceita o envelope de exportação ou a definição pura. Tudo é tratado como entrada
 * NÃO confiável: limite de tamanho antes do parse, JSON inválido sem eco do conteúdo, envelope estrito e o validador
 * completo do modelo. O resultado nunca é somente leitura (vira rascunho editável).
 */
export function parseChartDashboardImport(text: unknown, options: { nowMs?: number } = {}): ChartDashboardImportResult {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, issues: [{ path: '$', message: 'Arquivo vazio.' }] };
  if (utf8ByteLength(text) > CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes) {
    return { ok: false, issues: [{ path: '$', message: `Arquivo maior que ${CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes / 1024} KiB.` }] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, issues: [{ path: '$', message: 'JSON inválido.' }] };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, issues: [{ path: '$', message: 'O arquivo deve conter um objeto.' }] };
  }
  const record = parsed as Record<string, unknown>;
  let candidate: unknown = record;
  let prefix = '';
  if ('kind' in record || 'exportVersion' in record) {
    const issues: ChartDashboardIssue[] = [];
    for (const key of Object.keys(record)) {
      if (!['kind', 'exportVersion', 'exportedAt', 'dashboard'].includes(key)) issues.push({ path: `$.${key.slice(0, 40)}`, message: 'Campo não permitido.' });
    }
    if (record.kind !== CHART_DASHBOARD_EXPORT_KIND) issues.push({ path: '$.kind', message: 'Não é uma exportação de dashboard do NetVision.' });
    if (record.exportVersion !== CHART_DASHBOARD_EXPORT_VERSION) issues.push({ path: '$.exportVersion', message: 'Versão de exportação não suportada.' });
    if (record.exportedAt !== undefined && typeof record.exportedAt !== 'string') issues.push({ path: '$.exportedAt', message: 'Data inválida.' });
    if (issues.length) return { ok: false, issues };
    candidate = record.dashboard;
    prefix = '.dashboard';
  }
  const result = validateChartDashboard(candidate, options.nowMs !== undefined ? { nowMs: options.nowMs } : {});
  if (!result.ok) return { ok: false, issues: result.issues.map((issue) => ({ ...issue, path: issue.path.replace(/^\$/, `$${prefix}`) })) };
  const { readOnly: _readOnly, ...dashboard } = result.dashboard;
  return { ok: true, dashboard };
}

/** Identificador estável a partir do título (a API acrescenta um sufixo aleatório para não colidir). */
export function chartDashboardUidFromTitle(title: string, suffix: string): string {
  const base = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const tail = suffix.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
  return [base || 'dashboard', tail].filter(Boolean).join('-').slice(0, 64);
}
