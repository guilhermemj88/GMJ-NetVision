/**
 * Cliente do AION GRÁFICOS (F4): `/api/charts/v1/aion/*`. Só conversa e rascunho; não há chamada de gravação aqui
 * (guardar continua a ser feito pelo editor, com `charts-dashboards-api`, após confirmação do utilizador).
 */
import type { AionChartsConversation, AionChartsStatus, AionChartsTurnResponse, ChartDashboardDefinition, ChartDashboardIssue } from '@gmj/shared';
import { apiUrl } from './api';
import { ChartsApiError } from './charts-api';

export class AionChartsApiError extends ChartsApiError {
  constructor(
    status: number,
    code: string | null,
    message: string,
    readonly issues: ChartDashboardIssue[] = [],
  ) {
    super(status, code, message);
    this.name = 'AionChartsApiError';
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
    throw new AionChartsApiError(0, 'NETWORK', 'Não foi possível contatar a API.');
  }
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { code?: unknown; message?: unknown; issues?: unknown } | null;
    const issues = Array.isArray(body?.issues)
      ? body.issues.filter((issue): issue is ChartDashboardIssue => typeof issue?.path === 'string' && typeof issue?.message === 'string').slice(0, 20)
      : [];
    throw new AionChartsApiError(response.status, typeof body?.code === 'string' ? body.code : null, typeof body?.message === 'string' ? body.message : `API ${response.status}`, issues);
  }
  return (await response.json()) as T;
}

const BASE = '/api/charts/v1/aion';

export function fetchAionChartsStatus(signal?: AbortSignal): Promise<AionChartsStatus> {
  return request(`${BASE}/status`, signal ? { signal } : undefined);
}

export function createAionChartsConversation(draft?: ChartDashboardDefinition | null, signal?: AbortSignal): Promise<AionChartsConversation> {
  return request(`${BASE}/conversations`, { method: 'POST', body: JSON.stringify(draft ? { draft } : {}), ...(signal ? { signal } : {}) });
}

export function sendAionChartsMessage(id: string, text: string, draft?: ChartDashboardDefinition | null, signal?: AbortSignal): Promise<AionChartsTurnResponse> {
  return request(`${BASE}/conversations/${encodeURIComponent(id)}/messages`, {
    method: 'POST',
    body: JSON.stringify(draft ? { text, draft } : { text }),
    ...(signal ? { signal } : {}),
  });
}

export function deleteAionChartsConversation(id: string): Promise<void> {
  return request(`${BASE}/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Mensagem legível para os erros do AION (limites, tempo, modelo, desligado). */
export function describeAionError(error: unknown): string {
  if (error instanceof ChartsApiError) {
    switch (error.code) {
      case 'AION_CHARTS_RATE_LIMITED':
      case 'AION_CHARTS_BUSY':
      case 'AION_CHARTS_BUDGET_EXCEEDED':
      case 'AION_CHARTS_TIMEOUT':
      case 'AION_CHARTS_PROVIDER_FAILED':
      case 'AION_CHARTS_PROVIDER_BLOCKED':
      case 'AION_CHARTS_DISABLED':
      case 'AION_CHARTS_INVALID_DRAFT':
      case 'AION_CHARTS_CONVERSATION_FULL':
      case 'OPERATOR_SCOPE_VIOLATION':
        return error.message;
      case 'AION_CHARTS_NOT_FOUND':
        return 'A conversa expirou ou foi apagada. Comece uma nova.';
      default:
        if (error.status === 401) return 'Sessão expirada: entre novamente.';
        if (error.status === 403) return 'O seu perfil não tem acesso ao AION GRÁFICOS.';
        if (!error.code && error.status === 504) return 'O tempo limite da solicitação foi excedido (900 s). O rascunho não foi alterado.';
        if (!error.code && error.status === 502) return 'O adaptador AION não respondeu corretamente. O rascunho não foi alterado.';
        if (!error.code && error.status === 413) return 'O pedido excedeu o limite de tamanho aceite pela API.';
        return error.message;
    }
  }
  return 'Erro inesperado.';
}
