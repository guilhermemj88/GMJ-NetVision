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
const tabs = () => [...container.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];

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

describe('Diagnostico VSI — mecanismo explicito', () => {
  it('abre no MCP DEDICADO (novo) e oferece o LEGADO como alternativa identificada; o legado nao aparece ate ser escolhido', async () => {
    await render();
    const [mcpTab, legacyTab] = tabs();
    expect(mcpTab?.textContent).toBe('MCP DEDICADO — novo diagnóstico');
    expect(legacyTab?.textContent).toBe('LEGADO — diagnóstico anterior');
    expect(mcpTab?.getAttribute('aria-selected')).toBe('true');
    expect(legacyTab?.getAttribute('aria-selected')).toBe('false');
    expect(container.textContent).not.toContain('Preparar janela');
    expect(container.textContent).toContain('Selecione o equipamento para verificar a autorização MCP');
  });

  it('anota os equipamentos: com perfil MCP vs sem perfil (decisao do backend)', async () => {
    await render();
    const options = [...container.querySelectorAll('select')[0]!.querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toContain('BHE-VTA-6730-MPLS-01 · MCP autorizado');
    expect(options).toContain('BHE-VTA-S6750-MPLS-01 · sem perfil MCP');
    expect(options).toContain('BHE-VTA-F1A-BGP-01 · sem perfil MCP');
  });

  it('host autorizado: ferramentas reais e botao de execucao; VSI selecionada aparece como parametro', async () => {
    await render();
    await choose(container.querySelectorAll('select')[0] as HTMLSelectElement, 'host-pilot');
    await choose(container.querySelectorAll('select')[1] as HTMLSelectElement, 'vsi-1');
    expect(container.textContent).toContain('Autorizado para MCP');
    expect(container.querySelectorAll('input[name="mcp-tool"]')).toHaveLength(8);
    expect(mcp.host).toHaveBeenCalledWith('host-pilot', expect.anything());
  });

  it.each([
    ['host-s6750', 'Sem perfil MCP', 'Coleta MCP não autorizada'],
    ['host-f1a', 'HOST_DENIED', 'excluído do diagnóstico VSI'],
  ])('%s: mostra "%s" sem trocar para o legado e sem nenhuma requisicao de execucao', async (hostId, label, detail) => {
    await render();
    await choose(container.querySelectorAll('select')[0] as HTMLSelectElement, hostId);
    expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true'); // continua no MCP: nenhum fallback silencioso
    expect(container.textContent).toContain(label);
    expect(container.textContent).toContain(detail);
    expect(container.textContent).not.toContain('Preparar janela');
    expect(mcp.start).not.toHaveBeenCalled();
    expect(mcp.createApproval).not.toHaveBeenCalled();
    expect(rawFetch).not.toHaveBeenCalled(); // nem o legado nem qualquer endpoint foi chamado
  });

  it('LEGADO: identificado como LEGADO, mantem o painel anterior e nao dispara nada ao ser aberto', async () => {
    await render();
    await choose(container.querySelectorAll('select')[0] as HTMLSelectElement, 'host-pilot');
    await choose(container.querySelectorAll('select')[1] as HTMLSelectElement, 'vsi-1');
    await act(async () => tabs()[1]!.click());
    await settle();
    expect(tabs()[1]?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('LEGADO — diagnóstico anterior');
    expect(container.textContent).toContain('Depende de PW indexado');
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Preparar janela')).toBe(true);
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Diagnosticar')).toBe(true);
    expect(rawFetch).not.toHaveBeenCalled();
    expect(mcp.start).not.toHaveBeenCalled();
    // voltar ao MCP nao carrega o legado
    await act(async () => tabs()[0]!.click());
    await settle();
    expect(container.textContent).not.toContain('Preparar janela');
  });

  it('VIEWER: nao consulta o backend MCP e ve a restricao', async () => {
    await render('VIEWER');
    await choose(container.querySelectorAll('select')[0] as HTMLSelectElement, 'host-pilot');
    expect(mcp.status).not.toHaveBeenCalled();
    expect(mcp.host).not.toHaveBeenCalled();
    expect(container.textContent).toContain('exige perfil ADMIN ou OPERATOR');
  });
});
