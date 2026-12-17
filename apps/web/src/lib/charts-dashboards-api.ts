/**
 * Cliente dos dashboards guardados (F3b): `/api/charts/v1/dashboards*`. Mesma convenção de erros de `charts-api`
 * (`ChartsApiError` com status e código). O 409 de versão traz `currentVersion` para o diálogo de conflito.
 */
import {
  exportChartDashboard,
  type ChartDashboardCatalogEnsureRequest,
  type ChartDashboardCreateRequest,
  type ChartDashboardDefinition,
  type ChartDashboardDuplicateRequest,
  type ChartDashboardListResponse,
  type ChartDashboardRecord,
  type ChartDashboardUpdateRequest,
  type ChartDashboardValidateResponse,
} from '@gmj/shared';
import { apiUrl } from './api';
import { ChartsApiError } from './charts-api';

export class ChartDashboardConflictError extends ChartsApiError {
  constructor(
    message: string,
    readonly currentVersion: number | null,
  ) {
    super(409, 'CHARTS_DASHBOARD_VERSION_CONFLICT', message);
    this.name = 'ChartDashboardConflictError';
  }
}

export interface ChartDashboardApiIssue {
  path: string;
  message: string;
}

/** Erro 400 com a lista de problemas (sem eco de conteúdo: a API só devolve caminho e mensagem). */
export class ChartDashboardInvalidError extends ChartsApiError {
  constructor(
    message: string,
    readonly issues: ChartDashboardApiIssue[],
  ) {
    super(400, 'CHARTS_DASHBOARD_INVALID', message);
    this.name = 'ChartDashboardInvalidError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${apiUrl()}${path}`, { ...init, credentials: 'include', headers, cache: 'no-store' });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new ChartsApiError(0, 'NETWORK', 'Não foi possível contatar a API.');
  }
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { code?: unknown; message?: unknown; currentVersion?: unknown; issues?: unknown } | null;
    const code = typeof body?.code === 'string' ? body.code : null;
    const message = typeof body?.message === 'string' ? body.message : `API ${response.status}`;
    if (response.status === 409 && code === 'CHARTS_DASHBOARD_VERSION_CONFLICT') {
      throw new ChartDashboardConflictError(message, typeof body?.currentVersion === 'number' ? body.currentVersion : null);
    }
    if (response.status === 400 && Array.isArray(body?.issues)) {
      const issues = body.issues
        .filter((issue): issue is ChartDashboardApiIssue => typeof issue?.path === 'string' && typeof issue?.message === 'string')
        .slice(0, 50);
      throw new ChartDashboardInvalidError(message, issues);
    }
    throw new ChartsApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

const BASE = '/api/charts/v1/dashboards';

export function listChartDashboards(signal?: AbortSignal): Promise<ChartDashboardListResponse> {
  return request(BASE, signal ? { signal } : undefined);
}

export function getChartDashboard(id: string, signal?: AbortSignal): Promise<ChartDashboardRecord> {
  return request(`${BASE}/${encodeURIComponent(id)}`, signal ? { signal } : undefined);
}

export function createChartDashboard(body: ChartDashboardCreateRequest): Promise<ChartDashboardRecord> {
  return request(BASE, { method: 'POST', body: JSON.stringify(body) });
}

/** Inicialização idempotente de dashboard de catálogo (o servidor garante unicidade por operadora e uid). */
export function ensureCatalogChartDashboard(body: ChartDashboardCatalogEnsureRequest): Promise<ChartDashboardRecord> {
  return request(`${BASE}/catalog`, { method: 'POST', body: JSON.stringify(body) });
}

export function updateChartDashboard(id: string, body: ChartDashboardUpdateRequest): Promise<ChartDashboardRecord> {
  return request(`${BASE}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
}

export function duplicateChartDashboard(id: string, body: ChartDashboardDuplicateRequest = {}): Promise<ChartDashboardRecord> {
  return request(`${BASE}/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: JSON.stringify(body) });
}

export function deleteChartDashboard(id: string, version: number): Promise<void> {
  return request(`${BASE}/${encodeURIComponent(id)}?version=${version}`, { method: 'DELETE' });
}

/** Validação no servidor sem gravar (rascunhos importados e, no futuro, gerados pela AION). */
export function validateChartDashboardDraft(definition: unknown): Promise<ChartDashboardValidateResponse> {
  return request(`${BASE}/validate`, { method: 'POST', body: JSON.stringify({ definition }) });
}

/** Nome de arquivo seguro para a exportação. */
export function chartDashboardFileName(dashboard: Pick<ChartDashboardDefinition, 'uid'>): string {
  return `dashboard-${dashboard.uid.replace(/[^a-z0-9-]/g, '').slice(0, 64) || 'netvision'}.json`;
}

/** Baixa o envelope de exportação (sem dono, id interno, versão ou permissões). */
export function downloadChartDashboard(dashboard: ChartDashboardDefinition): void {
  const text = JSON.stringify(exportChartDashboard(dashboard), null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = chartDashboardFileName(dashboard);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
