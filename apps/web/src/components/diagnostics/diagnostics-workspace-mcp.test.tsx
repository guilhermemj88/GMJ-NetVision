// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MplsHostOverview } from '@gmj/shared';

const api = vi.hoisted(() => ({ getVsiDiagnosticStatus: vi.fn(), getHosts: vi.fn(), getHostMpls: vi.fn() }));
const mcp = vi.hoisted(() => ({ status: vi.fn(), host: vi.fn(), createApproval: vi.fn(), start: vi.fn(), get: vi.fn(), cancel: vi.fn(), list: vi.fn() }));
const auth = vi.hoisted(() => ({ useAuth: vi.fn() }));

vi.mock('@/lib/api', () => api);
vi.mock('@/app/providers', () => auth);
vi.mock('@/lib/vsi-mcp-web-api', () => ({ vsiMcpWebApi: mcp, VsiMcpWebApiError: class extends Error {} }));
// Central de diagnostico: estado da coleta por MCP e resultados guardados (somente leitura) tem testes proprios.
vi.mock('@/lib/vsi-mcp-status', () => ({ getVsiMcpStatus: vi.fn(async () => ({ enabled: false })) }));
vi.mock('@/lib/vsi-service-api', () => ({ vsiServiceClient: { status: vi.fn(async () => ({ enabled: false })), list: vi.fn(async () => []), get: vi.fn() } }));

import { DiagnosticsWorkspace } from './diagnostics-workspace';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const overview = {
  supported: true,
  capabilities: { vsi: true, pw: true, ac: true },
  source: 'SNMP',
  lastPollingAt: new Date().toISOString(),
  lastSuccessAt: new Date().toISOString(),
  lastErrorSafe: null,
  summary: {},
  vsis: [{ id: 'vsi-1', hostId: 'host-pilot', name: 'SERVICE-A', status: 'UP', pws: [], acs: [] }],
} as unknown as MplsHostOverview;

const capability = (hostId: string, status: 'AUTHORIZED' | 'NO_PROFILE' | 'HOST_DENIED') => ({
  hostId, status, family: status === 'AUTHORIZED' ? 'S6730_V200' : null, validFrom: null, expiresAt: status === 'AUTHORIZED' ? '2026-11-30T14:58:49.000Z' : null,
  operations: status === 'AUTHORIZED' ? ['VERSION', 'VSI_VERBOSE'] : [],
  tools: ['list_vsi', 'get_vsi_details', 'get_vsi_ac_bindings', 'get_vsi_pseudowires', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi', 'compare_vsi_endpoints'].map((name) => ({
    name, mode: 'LIVE_ALWAYS', requiredOperations: ['VERSION'], available: status === 'AUTHORIZED' && name !== 'compare_vsi_endpoints', liveAvailable: status === 'AUTHORIZED', unavailableReason: status === 'AUTHORIZED' ? null : 'HOST_NOT_AUTHORIZED',
  })),
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
let rawFetch: ReturnType<typeof vi.fn>;

async function settle() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}
async function render(role: 'ADMIN' | 'OPERATOR' | 'VIEWER' = 'ADMIN') {
  auth.useAuth.mockReturnValue({ user: { id: 'u', name: 'QA', email: 'q@l', username: 'qa', role }, logout: vi.fn() });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(DiagnosticsWorkspace)));
  });
  await settle();
}
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}
async function pickHost(id: string) {
  await act(async () => container.querySelector<HTMLButtonElement>(`[data-host-id="${id}"]`)!.click());
  await settle();
}
const vsiSelect = () => container.querySelector('select[aria-label="VSI"]') as HTMLSelectElement;
const adminSelects = () => adminArea()!.querySelectorAll('select');
const adminArea = () => container.querySelector('details[aria-label="Administração do MCP para agentes"]') as HTMLDetailsElement | null;
async function openAdmin() {
  await act(async () => {
    const details = adminArea()!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  await settle();
}

beforeEach(() => {
  api.getVsiDiagnosticStatus.mockResolvedValue({ diagnosticEnabled: true, diagnosticTrust: 'AVAILABLE' });
  api.getHosts.mockResolvedValue([
    { id: 'host-pilot', name: 'BHE-VTA-6730-MPLS-01' },
    { id: 'host-s6750', name: 'BHE-VTA-S6750-MPLS-01' },
    { id: 'host-f1a', name: 'BHE-VTA-F1A-BGP-01' },
  ]);
  api.getHostMpls.mockResolvedValue(overview);
  mcp.status.mockResolvedValue({ executor: { engineEnabled: true, available: true, username: 'svc-mcp-vsi', reason: null }, authorizedHostCount: 1, authorizedHostIds: ['host-pilot'], publishedTools: [], limits: {} });
  mcp.host.mockImplementation(async (id: string) => capability(id, id === 'host-pilot' ? 'AUTHORIZED' : id === 'host-f1a' ? 'HOST_DENIED' : 'NO_PROFILE'));
  rawFetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', rawFetch);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Diagnostico VSI/VPLS — humano separado do MCP para agentes', () => {
  it('a experiencia principal e o diagnostico humano: sem abas, sem ferramentas MCP, botao "Executar diagnóstico VSI"', async () => {
    await render('OPERATOR');
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.textContent).not.toContain('LEGADO');
    expect(container.textContent).not.toContain('MCP DEDICADO');
    await pickHost('host-pilot');
    await choose(vsiSelect(), 'vsi-1');
    expect(container.querySelectorAll('input[name="mcp-tool"]')).toHaveLength(0);
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Executar diagnóstico VSI')).toBe(true);
    expect(container.textContent).toContain('Inventário incompleto limita a conclusão, mas não impede a investigação');
  });

  it('a lista de equipamentos do operador nao carrega anotacoes do MCP e o diagnostico humano nao consulta o MCP', async () => {
    await render('ADMIN');
    const options = [...container.querySelectorAll('[data-host-id]')].map((o) => o.textContent ?? '');
    expect(options.some((o) => o.startsWith('BHE-VTA-6730-MPLS-01'))).toBe(true);
    expect(options.some((o) => /MCP (autorizado)|perfil MCP/.test(o))).toBe(false);
    expect(mcp.status).not.toHaveBeenCalled();
    expect(mcp.host).not.toHaveBeenCalled();
  });

  it('indisponibilidade do MCP nao afeta o diagnostico humano (independencia)', async () => {
    mcp.status.mockRejectedValue(new Error('MCP indisponivel'));
    mcp.host.mockRejectedValue(new Error('MCP indisponivel'));
    await render('ADMIN');
    await pickHost('host-pilot');
    await choose(vsiSelect(), 'vsi-1');
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Executar diagnóstico VSI')).toBe(true);
    expect(container.textContent).not.toContain('MCP indisponivel');
  });

  it.each(['OPERATOR', 'VIEWER'] as const)('%s nao ve a area administrativa do MCP', async (role) => {
    await render(role);
    expect(adminArea()).toBeNull();
    expect(container.textContent).not.toContain('Administração');
  });

  it('ADMIN ve a area administrativa fechada; nenhuma consulta ao MCP ate abri-la', async () => {
    await render('ADMIN');
    expect(adminArea()).not.toBeNull();
    expect(adminArea()!.open).toBe(false);
    expect(container.textContent).toContain('Administração · testes do MCP dedicado (agentes de IA)');
    expect(mcp.status).not.toHaveBeenCalled();
    expect(mcp.host).not.toHaveBeenCalled();
    expect(adminSelects()).toHaveLength(0);
  });

  it('area administrativa aberta: seletores proprios com anotacao de perfil e as 8 ferramentas preservadas', async () => {
    await render('ADMIN');
    await openAdmin();
    expect(mcp.status).toHaveBeenCalled();
    expect(adminSelects()).toHaveLength(2);
    const options = [...adminSelects()[0]!.querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toContain('BHE-VTA-6730-MPLS-01 · MCP autorizado');
    expect(options).toContain('BHE-VTA-S6750-MPLS-01 · sem perfil MCP');
    await choose(adminSelects()[0] as HTMLSelectElement, 'host-pilot');
    await choose(adminSelects()[1] as HTMLSelectElement, 'vsi-1');
    expect(container.textContent).toContain('Autorizado para MCP');
    expect(container.querySelectorAll('input[name="mcp-tool"]')).toHaveLength(8);
    expect(mcp.host).toHaveBeenCalledWith('host-pilot', expect.anything());
  });

  it.each([
    ['host-s6750', 'Sem perfil MCP', 'Coleta MCP não autorizada'],
    ['host-f1a', 'HOST_DENIED', 'excluído do diagnóstico VSI'],
  ])('admin: %s mostra "%s" e nenhuma requisicao de execucao (sem fallback)', async (hostId, label, detail) => {
    await render('ADMIN');
    await openAdmin();
    await choose(adminSelects()[0] as HTMLSelectElement, hostId);
    expect(container.textContent).toContain(label);
    expect(container.textContent).toContain(detail);
    expect(mcp.start).not.toHaveBeenCalled();
    expect(mcp.createApproval).not.toHaveBeenCalled();
    expect(rawFetch).not.toHaveBeenCalled();
  });
});
