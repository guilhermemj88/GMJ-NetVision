import type {
  VsiMcpCoverageSummary,
  VsiMcpWebApproval,
  VsiMcpWebExecution,
  VsiMcpWebExecutionRequest,
  VsiMcpWebExecutionSummary,
  VsiMcpWebHostCapability,
  VsiMcpWebStatus,
} from '@gmj/shared';

/**
 * Cliente do diagnostico VSI pelo MCP DEDICADO, iniciado pela interface.
 *
 * SEGURANCA: so chama `/api/vsi-mcp/web/*` na PROPRIA origem (proxy da Web -> API). A conta de servico (`svc-mcp-vsi`) e o
 * token do cliente MCP existem somente no backend: este modulo nao conhece senha, token nem a porta do MCP dedicado e nunca monta
 * comando. Cada chamada usa a sessao do operador humano (cookie).
 */
const BASE = '/api/vsi-mcp/web';

export class VsiMcpWebApiError extends Error {
  constructor(
    readonly status: number,
    /** Codigo de classificacao do backend (ex.: HOST_DENIED, APPROVAL_USED) ou HTTP_<status>. */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VsiMcpWebApiError';
  }
}

async function call<T>(path: string, init?: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const method = init?.method ?? 'GET';
  const response = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    cache: 'no-store',
    ...(init?.signal ? { signal: init.signal } : {}),
    ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init?.body ?? {}) } : {}),
  });
  const body = (await response.json().catch(() => null)) as ({ message?: string; code?: string } & Record<string, unknown>) | null;
  if (!response.ok) throw new VsiMcpWebApiError(response.status, body?.code ?? `HTTP_${response.status}`, body?.message ?? `Falha HTTP ${response.status}`);
  return body as T;
}

export const vsiMcpWebApi = {
  status: (signal?: AbortSignal) => call<VsiMcpWebStatus>('/status', signal ? { signal } : {}),
  coverage: (signal?: AbortSignal) => call<VsiMcpCoverageSummary>('/coverage', signal ? { signal } : {}),
  host: (hostId: string, signal?: AbortSignal) => call<VsiMcpWebHostCapability>(`/hosts/${encodeURIComponent(hostId)}`, signal ? { signal } : {}),
  createApproval: (input: { hostId: string; vsiName?: string; ttlSeconds?: number }) => call<VsiMcpWebApproval>('/approvals', { method: 'POST', body: input }),
  start: (input: VsiMcpWebExecutionRequest) => call<VsiMcpWebExecution>('/executions', { method: 'POST', body: input }),
  get: (executionId: string, signal?: AbortSignal) => call<VsiMcpWebExecution>(`/executions/${encodeURIComponent(executionId)}`, signal ? { signal } : {}),
  cancel: (executionId: string) => call<VsiMcpWebExecution>(`/executions/${encodeURIComponent(executionId)}/cancel`, { method: 'POST' }),
  list: (limit = 20) => call<{ executions: VsiMcpWebExecutionSummary[] }>(`/executions?limit=${limit}`),
};
