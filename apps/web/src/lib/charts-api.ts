/**
 * Cliente da API temporal de gráficos (F2). Usa exclusivamente `/api/charts/v1/*`: o Web nunca monta consulta fora do catálogo.
 * Erros HTTP viram `ChartsApiError` com status e código, para a tela distinguir sessão expirada (401), perfil sem acesso (403),
 * operadora errada (409) e indisponibilidade (503).
 */
import type {
  ChartCatalogResponse,
  ChartQueryRequest,
  ChartQueryResponse,
  ChartResolveRequest,
  ChartResolveResponse,
  ChartVariableResponse,
  VirtualInterfaceBackfillSummary,
  VirtualInterfaceCadenceMode,
  VirtualInterfaceConversionApplyResponse,
  VirtualInterfaceConversionCandidate,
  VirtualInterfaceConversionValidation,
  VirtualInterfaceListResponse,
  VirtualInterfaceMemberInput,
  VirtualInterfaceView,
} from '@gmj/shared';
import { apiUrl } from './api';

export class ChartsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'ChartsApiError';
  }
}

async function chartsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${apiUrl()}${path}`, { ...init, credentials: 'include', headers, cache: 'no-store' });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new ChartsApiError(0, 'NETWORK', 'Não foi possível contatar a API.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { code?: unknown; message?: unknown } | null;
    const code = typeof body?.code === 'string' ? body.code : null;
    const message = typeof body?.message === 'string' ? body.message : `API ${response.status}`;
    throw new ChartsApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

export function fetchChartCatalog(signal?: AbortSignal): Promise<ChartCatalogResponse> {
  return chartsRequest('/api/charts/v1/catalog', signal ? { signal } : undefined);
}

export function queryCharts(body: ChartQueryRequest, signal?: AbortSignal): Promise<ChartQueryResponse> {
  return chartsRequest('/api/charts/v1/query', { method: 'POST', body: JSON.stringify(body), ...(signal ? { signal } : {}) });
}

export function resolveChartEntities(body: ChartResolveRequest, signal?: AbortSignal): Promise<ChartResolveResponse> {
  return chartsRequest('/api/charts/v1/resolve', { method: 'POST', body: JSON.stringify(body), ...(signal ? { signal } : {}) });
}

export type ChartVariableKind = ChartVariableResponse['kind'];

export interface ChartVariableParams {
  q?: string;
  site?: string;
  deviceId?: string[];
  ids?: string[];
  limit?: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Interfaces virtuais (métricas calculadas) — CRUD ADMIN, leitura para os demais papéis, conversão assistida
// ---------------------------------------------------------------------------------------------------------------------

export interface VirtualInterfaceListParams {
  q?: string;
  includeArchived?: boolean;
  enabledOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface CreateVirtualInterfaceInput {
  name: string;
  description?: string | null;
  members: VirtualInterfaceMemberInput[];
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
}

export interface UpdateVirtualInterfaceInput {
  version: number;
  name?: string;
  description?: string | null;
  members?: VirtualInterfaceMemberInput[];
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
  enabled?: boolean;
}

export interface VirtualInterfaceBackfillJobResponse {
  id: string;
  virtualInterfaceId: string;
  mode: string;
  fromAt: string;
  toAt: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  processedBuckets: number;
  insertedBuckets: number;
  skippedBuckets: number;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface VirtualInterfaceBackfillResponse {
  job: VirtualInterfaceBackfillJobResponse;
  interface: VirtualInterfaceView;
}

export function fetchVirtualInterfaces(params: VirtualInterfaceListParams = {}, signal?: AbortSignal): Promise<VirtualInterfaceListResponse> {
  const search = new URLSearchParams();
  if (params.q?.trim()) search.set('q', params.q.trim().slice(0, 80));
  if (params.includeArchived) search.set('includeArchived', 'true');
  if (params.enabledOnly) search.set('enabledOnly', 'true');
  search.set('limit', String(params.limit ?? 100));
  search.set('offset', String(params.offset ?? 0));
  return chartsRequest(`/api/charts/v1/virtual-interfaces?${search.toString()}`, signal ? { signal } : undefined);
}

export function fetchVirtualInterface(id: string, signal?: AbortSignal): Promise<VirtualInterfaceView> {
  return chartsRequest(`/api/charts/v1/virtual-interfaces/${encodeURIComponent(id)}`, signal ? { signal } : undefined);
}

export function createVirtualInterface(input: CreateVirtualInterfaceInput, signal?: AbortSignal): Promise<VirtualInterfaceView> {
  return chartsRequest('/api/charts/v1/virtual-interfaces', { method: 'POST', body: JSON.stringify(input), ...(signal ? { signal } : {}) });
}

export function updateVirtualInterface(id: string, input: UpdateVirtualInterfaceInput, signal?: AbortSignal): Promise<VirtualInterfaceView> {
  return chartsRequest(`/api/charts/v1/virtual-interfaces/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input), ...(signal ? { signal } : {}) });
}

export function archiveVirtualInterface(id: string, version: number, signal?: AbortSignal): Promise<VirtualInterfaceView> {
  return chartsRequest(`/api/charts/v1/virtual-interfaces/${encodeURIComponent(id)}?version=${version}`, { method: 'DELETE', ...(signal ? { signal } : {}) });
}

export function backfillVirtualInterface(id: string, input: { from: string; to?: string }, signal?: AbortSignal): Promise<VirtualInterfaceBackfillResponse> {
  return chartsRequest(`/api/charts/v1/virtual-interfaces/${encodeURIComponent(id)}/backfill`, {
    method: 'POST',
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
}

export function fetchVirtualInterfaceConversionCandidates(signal?: AbortSignal): Promise<{ operator: string; candidates: VirtualInterfaceConversionCandidate[] }> {
  return chartsRequest('/api/charts/v1/virtual-interfaces/conversion/candidates', signal ? { signal } : undefined);
}

export function validateVirtualInterfaceConversion(candidateKey: string, signal?: AbortSignal): Promise<VirtualInterfaceConversionValidation> {
  return chartsRequest('/api/charts/v1/virtual-interfaces/conversion/validate', {
    method: 'POST',
    body: JSON.stringify({ candidateKey }),
    ...(signal ? { signal } : {}),
  });
}

export interface ApplyVirtualInterfaceConversionInput {
  candidateKey: string;
  confirm: true;
  virtualInterfaceId?: string;
  name?: string;
  description?: string | null;
  dashboardIds?: string[];
}

export function applyVirtualInterfaceConversion(input: ApplyVirtualInterfaceConversionInput, signal?: AbortSignal): Promise<VirtualInterfaceConversionApplyResponse> {
  return chartsRequest('/api/charts/v1/virtual-interfaces/conversion/apply', {
    method: 'POST',
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
}

export function describeVirtualInterfaceStatus(status: Pick<VirtualInterfaceView['status'], 'state' | 'fresh' | 'ageSeconds' | 'message'>): string {
  if (status.message) return status.message;
  if (status.state === 'READY') return 'Coletando normalmente.';
  if (status.state === 'STALE') return 'Amostra fora da janela de frescor.';
  if (status.state === 'DEGRADED') return 'Há lacunas na última avaliação.';
  if (status.state === 'DISABLED') return 'Desativada ou arquivada.';
  return status.state;
}

export function describeBackfillSummary(summary: VirtualInterfaceBackfillSummary): string {
  if (summary.status === 'IDLE') return 'Sem backfill registrado.';
  const parts = [`${summary.status}`, `${summary.processedBuckets} intervalo(s)`, `${summary.insertedBuckets} gravado(s)`];
  if (summary.skippedBuckets > 0) parts.push(`${summary.skippedBuckets} ignorado(s)`);
  return parts.join(' · ');
}

export function fetchChartVariables(kind: ChartVariableKind, params: ChartVariableParams = {}, signal?: AbortSignal): Promise<ChartVariableResponse> {
  const search = new URLSearchParams();
  if (params.q?.trim()) search.set('q', params.q.trim().slice(0, 64));
  if (params.site) search.set('site', params.site);
  if (params.deviceId?.length) search.set('deviceId', params.deviceId.slice(0, 20).join(','));
  if (params.ids?.length) {
    const ids = params.ids.map((id) => id.trim()).filter(Boolean).slice(0, 200);
    if (ids.length) search.set('ids', ids.join(','));
  }
  search.set('limit', String(params.limit ?? 200));
  const query = search.toString();
  return chartsRequest(`/api/charts/v1/variables/${kind}${query ? `?${query}` : ''}`, signal ? { signal } : undefined);
}

/** Mensagem para o operador a partir de um erro da API de gráficos. */
export function describeChartsError(error: unknown): { title: string; detail: string; status: number | null } {
  if (error instanceof ChartsApiError) {
    switch (error.status) {
      case 401:
        return { title: 'Sessão expirada', detail: 'Entre novamente para ver os gráficos.', status: 401 };
      case 403:
        return { title: 'Sem permissão', detail: 'Seu perfil não tem acesso ao módulo de gráficos.', status: 403 };
      case 409:
        return { title: 'Operadora fora do escopo', detail: error.message, status: 409 };
      case 400:
        return { title: 'Consulta recusada', detail: error.message, status: 400 };
      case 503:
        return { title: 'Serviço indisponível', detail: 'A API de gráficos está indisponível no momento. Tente novamente em instantes.', status: 503 };
      case 0:
        return { title: 'Sem conexão', detail: error.message, status: null };
      default:
        return { title: 'Falha ao consultar', detail: error.message, status: error.status };
    }
  }
  return { title: 'Falha ao consultar', detail: 'Erro inesperado.', status: null };
}
