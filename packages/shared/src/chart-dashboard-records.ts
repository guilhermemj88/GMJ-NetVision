/**
 * Dashboards guardados (F3b): contratos da API CRUD e formato de importação/exportação.
 * A definição guardada é SEMPRE um `ChartDashboardDefinition` aprovado por `validateChartDashboard`.
 */
import { validateChartDashboard, type ChartDashboardDefinition, type ChartDashboardIssue } from './chart-dashboard';

export type ChartDashboardVisibility = 'PRIVATE' | 'SHARED';
export const CHART_DASHBOARD_VISIBILITIES: readonly ChartDashboardVisibility[] = ['PRIVATE', 'SHARED'];

export type ChartDashboardStorageLimits = { [K in 'maxPerOwner' | 'maxSharedPerOperator' | 'maxDefinitionBytes' | 'maxSectionBytes' | 'maxImportBytes']: number };

export const CHART_DASHBOARD_STORAGE_LIMITS = {
  /** Dashboards por usuário (pessoais + partilhados que ele criou). */
  maxPerOwner: 100,
  /** Dashboards partilhados por operadora. */
  maxSharedPerOperator: 500,
  /** Tamanho total da definição serializada (V2: até 1 MiB, persistida em seções). */
  maxDefinitionBytes: 1024 * 1024,
  /** Tamanho máximo do JSON de cada seção persistida. */
  maxSectionBytes: 64 * 1024,
  /** Tamanho de um arquivo de importação (definição + envelope). */
  maxImportBytes: 2 * 1024 * 1024,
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

/** Inicialização idempotente de dashboard de catálogo (somente ADMIN, visibilidade SHARED). */
export interface ChartDashboardCatalogEnsureRequest {
  catalogKey: string;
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

function jsonbKeyOrder(a: string, b: string): number {
  const lengthDiff = utf8ByteLength(a) - utf8ByteLength(b);
  if (lengthDiff !== 0) return lengthDiff;
  const ai = a[Symbol.iterator]();
  const bi = b[Symbol.iterator]();
  for (;;) {
    const an = ai.next();
    const bn = bi.next();
    if (an.done || bn.done) return an.done && bn.done ? 0 : an.done ? -1 : 1;
    const ac = an.value.codePointAt(0) ?? 0;
    const bc = bn.value.codePointAt(0) ?? 0;
    if (ac !== bc) return ac - bc;
  }
}

/** Escape do `escape_json` do PostgreSQL: não escapa não-ASCII; controles usam as formas curtas ou `\u00xx`. */
function jsonbEscapeText(text: string): string {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += text[index];
  }
  return out;
}

/** O `numeric` do PostgreSQL não guarda expoente: `1e-7` vira `0.0000001` e `1e+21` vira 22 dígitos. */
function jsonbNumberText(value: number): string {
  if (!Number.isFinite(value)) return 'null';
  if (Object.is(value, -0)) return '0';
  const raw = String(value);
  if (!/[eE]/.test(raw)) return raw;
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!match) return raw;
  const sign = match[1] ?? '';
  const digits = `${match[2] ?? ''}${match[3] ?? ''}`;
  const point = (match[2] ?? '').length + Number(match[4]);
  const integerPart = point <= 0 ? '0' : digits.slice(0, point).padEnd(point, '0');
  const fraction = point >= digits.length ? '' : point <= 0 ? `${'0'.repeat(-point)}${digits}` : digits.slice(point);
  return `${sign}${integerPart}${fraction ? `.${fraction}` : ''}`;
}

function writeJsonbText(value: unknown, seen: unknown[]): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return jsonbNumberText(value);
  if (typeof value === 'string') return `"${jsonbEscapeText(value)}"`;
  if (typeof value !== 'object') return 'null';
  if (seen.includes(value)) throw new TypeError('valor circular não pode ser convertido em jsonb');
  seen.push(value);
  let text: string;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => writeJsonbText(item, seen)).join(', ')}]`;
  } else {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => typeof item !== 'function' && typeof item !== 'symbol' && item !== undefined)
      .sort(([a], [b]) => jsonbKeyOrder(a, b));
    text = `{${entries.map(([key, item]) => `"${jsonbEscapeText(key)}": ${writeJsonbText(item, seen)}`).join(', ')}}`;
  }
  seen.pop();
  return text;
}

/**
 * Texto que o PostgreSQL produz para um valor `jsonb` (`valor::text`): chaves ordenadas por comprimento em bytes UTF-8
 * e depois pelos bytes; `", "` entre elementos e `": "` entre chave e valor; strings com o escape do `escape_json`;
 * números em notação decimal sem expoente. É este texto — não o JSON compacto do `JSON.stringify` — que o CHECK
 * `octet_length(definition::text) <= 131072` mede.
 */
export function jsonbValueText(value: unknown): string {
  return writeJsonbText(value, []);
}

/** Tamanho em bytes do texto `jsonb` canónico (o mesmo que `octet_length(definition::text)` no PostgreSQL). */
export function jsonbTextByteLength(value: unknown): number {
  return utf8ByteLength(jsonbValueText(value));
}

/**
 * Validação do teto de armazenamento da definição pelo tamanho do texto `jsonb` (compatível com o CHECK da tabela
 * `ChartDashboard`): uma definição que passa aqui é aceite pelo PostgreSQL sem erro interno; acima devolve o problema
 * que a API converte em 413.
 */
export function chartDashboardDefinitionSizeIssue(definition: unknown, maxBytes: number = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes): ChartDashboardIssue | null {
  let bytes: number;
  try {
    bytes = jsonbTextByteLength(definition);
  } catch {
    return { path: '$', message: 'Definição inválida.' };
  }
  return bytes > maxBytes ? { path: '$', message: `Definição maior que ${maxBytes / 1024} KiB.` } : null;
}

/** Validação do teto de uma seção persistida (o CHECK da tabela mede o texto jsonb canónico). */
export function chartDashboardSectionSizeIssue(section: unknown, maxBytes: number = CHART_DASHBOARD_STORAGE_LIMITS.maxSectionBytes): ChartDashboardIssue | null {
  let bytes: number;
  try {
    bytes = jsonbTextByteLength(section);
  } catch {
    return { path: '$', message: 'Seção inválida.' };
  }
  return bytes > maxBytes ? { path: '$', message: `Seção maior que ${maxBytes / 1024} KiB.` } : null;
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
