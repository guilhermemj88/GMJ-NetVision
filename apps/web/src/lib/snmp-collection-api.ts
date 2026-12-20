/**
 * Cliente da coleta SNMP seletiva por interface (`/api/snmp/collection/*`). Somente configuração e leitura:
 * nenhuma função aqui executa SNMP/SSH. Convenção de erros: `SnmpCollectionApiError` com status/código da API.
 */
import type {
  SnmpCollectionAssignItem,
  SnmpCollectionAssignResponse,
  SnmpCollectionDeviceListResponse,
  SnmpCollectionDeviceView,
  SnmpCollectionInterfacePage,
  SnmpCollectionSettingsView,
} from '@gmj/shared';
import { apiUrl } from './api';

export class SnmpCollectionApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'SnmpCollectionApiError';
  }
}

export interface SnmpCollectionInterfaceQuery {
  q?: string;
  deviceId?: string;
  cadenceSeconds?: number;
  scope?: 'ALL' | 'SELECTIVE' | 'INTERFACE' | 'DEVICE' | 'GLOBAL' | 'DEFAULT';
  family?: string;
  limit: number;
  offset: number;
}

export interface SnmpCollectionDeviceInput {
  cadenceSeconds: number | null;
  note?: string | null;
}

/** Monta a query string canônica da listagem (omitindo vazios). Pura para ser testável. */
export function buildSnmpCollectionInterfaceQuery(query: SnmpCollectionInterfaceQuery): string {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.deviceId) params.set('deviceId', query.deviceId);
  if (typeof query.cadenceSeconds === 'number') params.set('cadenceSeconds', String(query.cadenceSeconds));
  if (query.scope && query.scope !== 'ALL') params.set('scope', query.scope);
  if (query.family?.trim()) params.set('family', query.family.trim());
  params.set('limit', String(query.limit));
  params.set('offset', String(query.offset));
  return params.toString();
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${apiUrl()}${path}`, { ...init, credentials: 'include', headers, cache: 'no-store' });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new SnmpCollectionApiError(0, 'NETWORK', 'Não foi possível contatar a API.');
  }
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const code = typeof body?.code === 'string' ? body.code : null;
    const message = typeof body?.message === 'string' ? body.message : `API ${response.status}`;
    const extra: Record<string, unknown> = {};
    for (const key of ['issues', 'load', 'limits', 'hosts', 'interfaceIds', 'field']) {
      if (body && key in body) extra[key] = body[key];
    }
    throw new SnmpCollectionApiError(response.status, code, message, extra);
  }
  return (await response.json()) as T;
}

const BASE = '/api/snmp/collection';

export function getSnmpCollectionSettings(signal?: AbortSignal): Promise<SnmpCollectionSettingsView> {
  return request(`${BASE}/settings`, signal ? { signal } : undefined);
}

export function updateSnmpCollectionSettings(cadenceSeconds: number | null): Promise<SnmpCollectionSettingsView> {
  return request(`${BASE}/settings`, { method: 'PUT', body: JSON.stringify({ cadenceSeconds }) });
}

export function listSnmpCollectionInterfaces(
  query: SnmpCollectionInterfaceQuery,
  signal?: AbortSignal,
): Promise<SnmpCollectionInterfacePage> {
  return request(`${BASE}/interfaces?${buildSnmpCollectionInterfaceQuery(query)}`, signal ? { signal } : undefined);
}

export function listSnmpCollectionDevices(signal?: AbortSignal): Promise<SnmpCollectionDeviceListResponse> {
  return request(`${BASE}/devices`, signal ? { signal } : undefined);
}

export function updateSnmpCollectionDevice(
  deviceId: string,
  input: SnmpCollectionDeviceInput,
): Promise<SnmpCollectionDeviceView> {
  return request(`${BASE}/devices/${encodeURIComponent(deviceId)}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function assignSnmpCollectionInterfaces(items: readonly SnmpCollectionAssignItem[]): Promise<SnmpCollectionAssignResponse> {
  return request(`${BASE}/assignments`, { method: 'POST', body: JSON.stringify({ items }) });
}
