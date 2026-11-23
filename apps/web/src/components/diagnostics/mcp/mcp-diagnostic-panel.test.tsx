// @vitest-environment jsdom

import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VsiMcpCoverageHost, VsiMcpCoverageSummary, VsiMcpWebExecution, VsiMcpWebHostCapability, VsiMcpWebStatus, VsiMcpWebToolInfo } from '@gmj/shared';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  host: vi.fn(),
  createApproval: vi.fn(),
  start: vi.fn(),
  get: vi.fn(),
  cancel: vi.fn(),
  list: vi.fn(),
  coverage: vi.fn(),
}));
vi.mock('@/lib/vsi-mcp-web-api', () => {
  class VsiMcpWebApiError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return { vsiMcpWebApi: api, VsiMcpWebApiError };
});

import { VsiMcpWebApiError } from '@/lib/vsi-mcp-web-api';
import { McpDiagnosticPanel } from './mcp-diagnostic-panel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const HOST = 'host-pilot';
const APPROVAL_ID = '11111111-2222-4333-8444-555555555555';
const OPS = ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'];

const info = (name: VsiMcpWebToolInfo['name'], mode: VsiMcpWebToolInfo['mode'], over: Partial<VsiMcpWebToolInfo> = {}): VsiMcpWebToolInfo => ({
  name, mode, requiredOperations: ['VERSION'], available: true, liveAvailable: true, unavailableReason: null, ...over,
});
const authorized = (over: Partial<VsiMcpWebHostCapability> = {}): VsiMcpWebHostCapability => ({
  hostId: HOST,
  status: 'AUTHORIZED',
  family: 'S6730_V200',
  validFrom: '2026-11-23T14:58:49.000Z',
  expiresAt: '2026-11-30T14:58:49.000Z',
  operations: OPS as never,
  tools: [
    info('list_vsi', 'LIVE_OPTIONAL'),
    info('get_vsi_details', 'LIVE_OPTIONAL'),
    info('get_vsi_ac_bindings', 'LIVE_OPTIONAL'),
    info('get_vsi_pseudowires', 'LIVE_OPTIONAL'),
    info('get_vsi_mac_table', 'LIVE_ALWAYS'),
    info('get_vsi_vlan_encapsulation', 'LIVE_ALWAYS'),
    info('diagnose_vsi', 'LIVE_ALWAYS'),
    info('compare_vsi_endpoints', 'LIVE_ALWAYS', { available: false, liveAvailable: false, unavailableReason: 'NOT_OFFERED_BY_WEB' }),
  ],
  ...over,
});
const denied = (status: 'NO_PROFILE' | 'HOST_DENIED' | 'PROFILE_EXPIRED'): VsiMcpWebHostCapability => ({
  hostId: HOST, status, family: null, validFrom: null, expiresAt: null, operations: [],
  tools: authorized().tools.map((t) => ({ ...t, available: false, liveAvailable: false, unavailableReason: 'HOST_NOT_AUTHORIZED' })),
});
const status = (over: Partial<VsiMcpWebStatus['executor']> = {}): VsiMcpWebStatus => ({
  executor: { engineEnabled: true, available: true, username: 'svc-mcp-vsi', reason: null, ...over },
  authorizedHostCount: 1,
  authorizedHostIds: [HOST],
  publishedTools: [],
  limits: { approvalTtlSeconds: { min: 30, default: 600, max: 900 }, deadlineSeconds: 90 },
});
const execution = (over: Partial<VsiMcpWebExecution> = {}): VsiMcpWebExecution => ({
  executionId: 'e0000000-0000-4000-8000-000000000001',
  mechanism: 'MCP_DEDICADO',
  tool: 'diagnose_vsi',
  source: 'LIVE',
  hostId: HOST,
  vsiName: 'VLAN3049-TOPUM',
  requester: { username: 'admin', role: 'ADMIN' },
  executor: { username: 'svc-mcp-vsi' },
  correlationId: 'web-e0000000-0000-4000-8000-000000000001',
  approvalId: APPROVAL_ID,
  state: 'FINISHED',
  stage: 'Concluído',
  startedAt: '2026-11-23T20:00:00.000Z',
  completedAt: '2026-11-23T20:00:07.000Z',
  durationMs: 7000,
  outcome: 'COMPLETED',
  message: 'Operação concluída.',
  commandsSent: [
    { command: 'display version', at: '2026-11-23T20:00:01.000Z' },
    { command: 'display vsi name VLAN3049-TOPUM verbose', at: '2026-11-23T20:00:03.000Z' },
  ],
  result: {
    tool: 'diagnose_vsi', status: 'OK', generatedAt: '2026-11-23T20:00:07.000Z', hostId: HOST, vsiName: 'VLAN3049-TOPUM',
    data: { diagnosis: { status: 'OK', dimensions: { VSI_STATE: 'OK', AC_STATE: 'OK' }, findings: [{ code: 'X', severity: 'INFO', certainty: 'CONFIRMED', impactCertainty: 'PROBABLE', title: 'AC em uso', explanation: 'Explicação do achado', caveat: null }], notVerified: ['Cliente final não avaliado'] } },
    evidence: [{ id: 'ev1', source: 'LIVE_SSH', hostId: HOST, hostName: 'PE', collectedAt: '2026-11-23T20:00:03.000Z', observedAt: null, command: 'display version', sha256: 'ab'.repeat(32), bytes: 120, complete: true, excerpt: null }],
    skipped: [], warnings: [], errors: [], collectionIssues: [],
  },
  ...over,
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}
async function mount(props: Partial<{ role: 'ADMIN' | 'OPERATOR' | 'VIEWER'; vsiName: string | null }> = {}) {
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client }, createElement(McpDiagnosticPanel, { hostId: HOST, hostName: 'BHE-VTA-6730-MPLS-01', vsiName: props.vsiName === undefined ? 'VLAN3049-TOPUM' : props.vsiName, role: props.role ?? 'ADMIN' })),
    );
  });
  await settle();
}
const buttonByText = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const radio = (name: string) => container.querySelector(`input[name="mcp-tool"][value="${name}"]`) as HTMLInputElement;
async function click(el: Element | undefined | null) {
  await act(async () => (el as HTMLElement).click());
  await settle();
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  api.status.mockResolvedValue(status());
  api.host.mockResolvedValue(authorized());
  api.coverage.mockRejectedValue(new Error('cobertura indisponivel'));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.clearAllMocks();
});

describe('McpDiagnosticPanel — host autorizado', () => {
  it('identifica o mecanismo, mostra perfil/validade/10 operacoes e as 8 ferramentas reais (compare nao oferecida)', async () => {
    await mount();
    const text = container.textContent ?? '';
    expect(text).toContain('MCP DEDICADO — novo diagnóstico');
    expect(text).toContain('Autorizado para MCP');
    expect(text).toContain('S6730_V200');
    expect(text).toContain('2026-11-30 14:58:49 UTC');
    expect(text).toContain('Operações somente leitura do perfil (10)');
    const radios = [...container.querySelectorAll('input[name="mcp-tool"]')] as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(['list_vsi', 'get_vsi_details', 'get_vsi_ac_bindings', 'get_vsi_pseudowires', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi', 'compare_vsi_endpoints']);
    expect(radio('compare_vsi_endpoints').disabled).toBe(true);
    expect(text).toContain('ainda não oferecida pela interface');
    expect(radio('diagnose_vsi').checked).toBe(true);
    expect(radio('diagnose_vsi').disabled).toBe(false);
  });

  it('nunca expoe credencial, token nem a porta 3343', async () => {
    await mount();
    expect(container.textContent).not.toMatch(/password|senha d|bearer|client-token|3343|api-password/i);
    expect(container.innerHTML).not.toMatch(/3343/);
  });
});

describe('McpDiagnosticPanel — equipamento nao autorizado (sem fallback ao legado)', () => {
  it.each([
    ['NO_PROFILE', 'Sem perfil MCP', 'Coleta MCP não autorizada'],
    ['HOST_DENIED', 'HOST_DENIED', 'excluído do diagnóstico VSI'],
    ['PROFILE_EXPIRED', 'Perfil MCP expirado', 'não está vigente'],
  ] as const)('%s: mostra o motivo, bloqueia a execucao e nao chama o backend', async (st, label, detail) => {
    api.host.mockResolvedValue(denied(st));
    await mount();
    expect(container.textContent).toContain(label);
    expect(container.textContent).toContain(detail);
    expect([...container.querySelectorAll('input[name="mcp-tool"]')].every((r) => (r as HTMLInputElement).disabled)).toBe(true);
    const run = buttonByText('Executar pelo MCP dedicado');
    expect(run?.disabled).toBe(true);
    await click(run);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.createApproval).not.toHaveBeenCalled();
    // sem selecionar o legado: o painel nem sabe da existencia dele
    expect(container.textContent).not.toContain('LEGADO —');
    expect(container.textContent).not.toContain('Preparar janela'); // botao do legado
  });
});

describe('McpDiagnosticPanel — conta de servico e permissao', () => {
  it('MCP dedicado fora do ar: avisa o motivo, sem alternativa direta, e nao inicia', async () => {
    api.status.mockResolvedValue(status({ available: false, reason: 'MCP_UNAVAILABLE' }));
    await mount();
    expect(container.textContent).toContain('O MCP dedicado não está respondendo');
    expect(container.textContent).toContain('não há alternativa direta na API');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
    expect(api.start).not.toHaveBeenCalled();
  });

  it('conta de servico indisponivel: avisa o motivo e nao inicia', async () => {
    api.status.mockResolvedValue(status({ available: false, reason: 'SERVICE_ACCOUNT_UNAVAILABLE' }));
    await mount();
    expect(container.textContent).toContain('Execução pelo MCP indisponível');
    await click(buttonByText('Preparar aprovação'));
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
    expect(api.start).not.toHaveBeenCalled();
  });

  it('VIEWER: mensagem de permissao e nenhuma consulta ao backend MCP', async () => {
    await mount({ role: 'VIEWER' });
    expect(container.textContent).toContain('exige perfil ADMIN ou OPERATOR');
    expect(api.status).not.toHaveBeenCalled();
    expect(api.host).not.toHaveBeenCalled();
  });
});

describe('McpDiagnosticPanel — aprovacao ADMIN', () => {
  it('ao vivo: sem aprovacao a execucao fica bloqueada; ADMIN prepara a aprovacao especifica da VSI e executa', async () => {
    const now = Date.now();
    api.createApproval.mockResolvedValue({ approvalId: APPROVAL_ID, hostId: HOST, vsiId: 'vsi-name:VLAN3049-TOPUM', createdBy: 'admin', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString() });
    api.start.mockResolvedValue(execution());
    await mount();
    const run = () => buttonByText('Executar pelo MCP dedicado')!;
    expect(run().disabled).toBe(true);
    expect(container.textContent).toContain('prepare a aprovação ADMIN');

    await click(buttonByText('Preparar aprovação'));
    expect(api.createApproval).toHaveBeenCalledWith({ hostId: HOST, vsiName: 'VLAN3049-TOPUM' });
    expect(container.textContent).toContain(APPROVAL_ID);
    expect(container.textContent).toContain('vsi-name:VLAN3049-TOPUM');
    expect(run().disabled).toBe(false);

    await click(run());
    expect(api.start).toHaveBeenCalledWith({ tool: 'diagnose_vsi', hostId: HOST, vsiName: 'VLAN3049-TOPUM', approvalId: APPROVAL_ID });
    // uso unico: a janela e descartada e a execucao fica bloqueada de novo
    expect(container.textContent).not.toContain('Aprovação válida por');
    expect(run().disabled).toBe(true);
  });

  it('aprovacao expira na tela: botao volta a bloquear', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    const now = Date.now();
    api.createApproval.mockResolvedValue({ approvalId: APPROVAL_ID, hostId: HOST, vsiId: 'vsi-name:V', createdBy: 'admin', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_000).toISOString() });
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(McpDiagnosticPanel, { hostId: HOST, hostName: 'PE', vsiName: 'V', role: 'ADMIN' })));
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    await act(async () => buttonByText('Preparar aprovação')!.click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    expect(buttonByText('Executar pelo MCP dedicado')!.disabled).toBe(false);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_500)));
    expect(container.textContent).toContain('Aprovação expirada');
    expect(buttonByText('Executar pelo MCP dedicado')!.disabled).toBe(true);
  });

  it('OPERATOR nao prepara aprovacao: informa o identificador emitido pelo ADMIN (uuid valido) para liberar a execucao', async () => {
    api.start.mockResolvedValue(execution({ requester: { username: 'op', role: 'OPERATOR' } }));
    await mount({ role: 'OPERATOR' });
    expect(buttonByText('Preparar aprovação')).toBeUndefined();
    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    await type(input, 'nao-e-uuid');
    expect(container.textContent).toContain('Formato inválido');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
    await type(input, APPROVAL_ID);
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(false);
    await click(buttonByText('Executar pelo MCP dedicado'));
    expect(api.start).toHaveBeenCalledWith(expect.objectContaining({ approvalId: APPROVAL_ID, tool: 'diagnose_vsi' }));
  });

  it.each([
    ['APPROVAL_USED', 'Aprovação já utilizada'],
    ['APPROVAL_EXPIRED', 'Aprovação expirada'],
    ['APPROVAL_MISSING', 'Aprovação ausente'],
    ['HOST_DENIED', 'HOST_DENIED'],
    ['HOST_NOT_AUTHORIZED', 'Coleta MCP não autorizada'],
    ['EXECUTOR_UNAVAILABLE', 'Conta de serviço indisponível'],
    ['MCP_UNAVAILABLE', 'MCP dedicado indisponível'],
  ])('recusa do backend %s e apresentada com o rotulo proprio', async (code, label) => {
    api.start.mockRejectedValue(new VsiMcpWebApiError(code === 'HOST_DENIED' ? 403 : 423, code, 'detalhe do backend'));
    await mount({ role: 'OPERATOR' });
    await type(container.querySelector('input[type="text"]') as HTMLInputElement, APPROVAL_ID);
    await click(buttonByText('Executar pelo MCP dedicado'));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(label);
    expect(alert?.textContent).toContain('detalhe do backend');
  });
});

describe('McpDiagnosticPanel — StrictMode (dev do Next)', () => {
  it('o ciclo montar/desmontar/montar do StrictMode nao trava o botao em ocupado: a aprovacao aparece e a execucao fica habilitada', async () => {
    api.createApproval.mockResolvedValue({ approvalId: APPROVAL_ID, hostId: HOST, vsiId: 'vsi-name:V', createdBy: 'admin', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
    await act(async () => {
      root.render(createElement(StrictMode, null, createElement(QueryClientProvider, { client }, createElement(McpDiagnosticPanel, { hostId: HOST, hostName: 'PE', vsiName: 'V', role: 'ADMIN' }))));
    });
    await settle();
    await click(buttonByText('Preparar aprovação'));
    expect(container.textContent).toContain('Aprovação válida por');
    expect(buttonByText('Preparar aprovação')?.disabled).toBe(false);
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(false);
  });
});

describe('McpDiagnosticPanel — consulta persistida (sem SSH, sem aprovacao)', () => {
  it('get_vsi_details persistido: nao exige aprovacao e nao envia approvalId', async () => {
    api.start.mockResolvedValue(execution({ tool: 'get_vsi_details', source: 'PERSISTED', approvalId: null, commandsSent: [], outcome: 'COMPLETED', result: { ...execution().result!, tool: 'get_vsi_details', data: { name: 'VLAN3049-TOPUM', state: 'UP' } } }));
    await mount();
    await click(radio('get_vsi_details'));
    expect(container.textContent).not.toContain('Aprovação ADMIN (uso único');
    const run = buttonByText('Executar pelo MCP dedicado')!;
    expect(run.disabled).toBe(false);
    await click(run);
    expect(api.start).toHaveBeenCalledWith({ tool: 'get_vsi_details', hostId: HOST, vsiName: 'VLAN3049-TOPUM', source: 'PERSISTED' });
    expect(container.textContent).toContain('Consulta persistida: nenhum SSH, nenhum comando.');
    expect(container.textContent).toContain('não exigida (consulta persistida)');
  });

  it('alternar para ao vivo passa a exigir aprovacao; fora do perfil o modo ao vivo fica indisponivel', async () => {
    await mount();
    await click(radio('get_vsi_details'));
    await click(container.querySelector('input[name="mcp-source"][type="radio"]:not(:checked)'));
    expect(container.textContent).toContain('Aprovação ADMIN (uso único');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);

    api.host.mockResolvedValue(authorized({ tools: authorized().tools.map((t) => (t.name === 'get_vsi_details' ? { ...t, liveAvailable: false, unavailableReason: 'OPERATION_NOT_IN_PROFILE' as const } : t)) }));
    client.clear();
    await mount();
    await click(radio('get_vsi_details'));
    const live = [...container.querySelectorAll('input[name="mcp-source"]')][1] as HTMLInputElement;
    expect(live.disabled).toBe(true);
  });

  it('list_vsi nao exige VSI selecionada', async () => {
    api.start.mockResolvedValue(execution({ tool: 'list_vsi', source: 'PERSISTED', approvalId: null, vsiName: null, commandsSent: [], result: { ...execution().result!, tool: 'list_vsi', data: { total: 0 } } }));
    await mount({ vsiName: null });
    await click(radio('list_vsi'));
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(false);
    await click(buttonByText('Executar pelo MCP dedicado'));
    expect(api.start).toHaveBeenCalledWith({ tool: 'list_vsi', hostId: HOST, source: 'PERSISTED' });
  });

  it('ferramenta que precisa de VSI bloqueia sem VSI selecionada', async () => {
    await mount({ vsiName: null });
    expect(container.textContent).toContain('Selecione uma VSI.');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
  });
});

describe('McpDiagnosticPanel — acompanhamento, resultado e erros', () => {
  it('acompanha RUNNING -> FINISHED, mostra comandos, evidencias, resultado interpretado e o executor', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    api.createApproval.mockResolvedValue({ approvalId: APPROVAL_ID, hostId: HOST, vsiId: 'vsi-name:V', createdBy: 'admin', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
    api.start.mockResolvedValue(execution({ state: 'RUNNING', stage: 'Executando no equipamento: display version', outcome: null, completedAt: null, durationMs: null, message: null, commandsSent: [{ command: 'display version', at: '2026-11-23T20:00:01.000Z' }], result: null }));
    api.get.mockResolvedValueOnce(execution({ state: 'RUNNING', outcome: null, completedAt: null, durationMs: null, message: null, result: null })).mockResolvedValue(execution());
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(McpDiagnosticPanel, { hostId: HOST, hostName: 'PE', vsiName: 'VLAN3049-TOPUM', role: 'ADMIN' })));
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    await act(async () => buttonByText('Preparar aprovação')!.click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    await act(async () => buttonByText('Executar pelo MCP dedicado')!.click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    expect(container.textContent).toContain('Em execução');
    expect(buttonByText('Cancelar execução')).toBeDefined();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_500)));
    const text = container.textContent ?? '';
    expect(api.get.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(text).toContain('Operação concluída');
    expect(text).toContain('display vsi name VLAN3049-TOPUM verbose');
    expect(text).toContain('Veredito da ponta: OK');
    expect(text).toContain('AC em uso');
    expect(text).toContain('Cliente final não avaliado');
    expect(text).toContain('abababababab…'); // sha256 truncado
    expect(text).toContain('svc-mcp-vsi — conta de serviço usada pelo MCP dedicado');
    expect(text).toContain('web-e0000000-0000-4000-8000-000000000001');
    expect(text).toContain('admin (ADMIN)');
    expect(text).toContain(APPROVAL_ID);
    expect(text).toContain('7.0 s');
    expect(text).toContain('MCP DEDICADO — novo diagnóstico');
    expect(buttonByText('Cancelar execução')).toBeUndefined();
  });

  it.each([
    ['SSH_NO_CONCLUSIVE_EVIDENCE', 'SSH executado sem evidência conclusiva'],
    ['SSH_NOT_STARTED', 'SSH não iniciado'],
    ['PARSER_ERROR', 'Erro do parser'],
    ['VSI_NOT_FOUND', 'VSI não encontrada'],
    ['TIMEOUT', 'Tempo limite'],
    ['CANCELLED', 'Cancelada'],
    ['COMPLETED_NO_DATA', 'Concluída sem dados'],
  ])('resultado %s tem rotulo proprio e NAO e apresentado como falha confirmada do equipamento', async (outcome, label) => {
    api.start.mockResolvedValue(execution({ outcome: outcome as never, commandsSent: [], result: { ...execution().result!, status: 'INCONCLUSIVE', data: null, evidence: [] } }));
    await mount();
    await click(radio('get_vsi_details'));
    await click(buttonByText('Executar pelo MCP dedicado'));
    // o resultado so aparece com a execucao (nao e preciso aprovacao: persistido)
    const badge = container.querySelector('[data-outcome]');
    expect(badge?.textContent).toContain(label);
    expect(container.textContent).toMatch(/Nenhum comando foi enviado ao equipamento.|Consulta persistida: nenhum SSH/);
    expect(container.textContent).toContain('Nenhuma evidência foi produzida.');
    expect(container.textContent).not.toMatch(/falha confirmada|equipamento com defeito/i);
  });

  it('cancelamento: chama o backend e passa a mostrar CANCELLED', async () => {
    api.start.mockResolvedValue(execution({ state: 'RUNNING', outcome: null, completedAt: null, durationMs: null, message: null, result: null, commandsSent: [], source: 'PERSISTED', tool: 'get_vsi_details', approvalId: null }));
    api.get.mockImplementation(() => new Promise(() => {}));
    api.cancel.mockResolvedValue(execution({ outcome: 'CANCELLED', message: 'Execução cancelada pelo operador; a sessão SSH foi encerrada.', commandsSent: [], result: null }));
    await mount();
    await click(radio('get_vsi_details'));
    await click(buttonByText('Executar pelo MCP dedicado'));
    expect(container.textContent).toContain('Em execução');
    await click(buttonByText('Cancelar execução'));
    expect(api.cancel).toHaveBeenCalledWith('e0000000-0000-4000-8000-000000000001');
    expect(container.querySelector('[data-outcome="CANCELLED"]')).not.toBeNull();
  });

  it('trocar de VSI descarta resultado, aprovacao e erro (a aprovacao e do host/VSI exatos)', async () => {
    api.createApproval.mockResolvedValue({ approvalId: APPROVAL_ID, hostId: HOST, vsiId: 'vsi-name:A', createdBy: 'admin', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
    await mount({ vsiName: 'A' });
    await click(buttonByText('Preparar aprovação'));
    expect(container.textContent).toContain('Aprovação válida por');
    await mount({ vsiName: 'B' });
    expect(container.textContent).not.toContain('Aprovação válida por');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
  });
});

describe('Cliente: so a propria origem e o contrato /api/vsi-mcp/web', () => {
  it('nenhum arquivo do fluxo referencia a porta 3343, token do cliente ou senha da conta de servico', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files = [
      join(__dirname, '..', '..', '..', 'lib', 'vsi-mcp-web-api.ts'),
      ...readdirSync(__dirname).filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes('.test.')).map((f) => join(__dirname, f)),
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/3343|client-token|api-password|MCP_VSI_|Authorization|Bearer|NEXT_PUBLIC_[A-Z_]*TOKEN/);
    }
    const client = readFileSync(join(__dirname, '..', '..', '..', 'lib', 'vsi-mcp-web-api.ts'), 'utf8');
    expect(client).toContain("const BASE = '/api/vsi-mcp/web';");
  });
});

describe('McpDiagnosticPanel — cobertura do inventario (equipamentos nao elegiveis aparecem com motivo claro)', () => {
  const row = (over: Partial<VsiMcpCoverageHost> = {}): VsiMcpCoverageHost => ({
    hostId: HOST, name: 'BHE-VTA-6730-MPLS-01', vendor: 'Huawei', model: 'S6730', family: 'S6730_V200', release: 'V200R022C00SPC500',
    status: 'ELIGIBLE', reason: 'DERIVED_PROFILE', message: 'Elegível: perfil derivado do inventário pela política de cobertura vigente.', operations: ['VERSION'], tools: [], ...over,
  });
  const summary = (hosts: VsiMcpCoverageHost[]): VsiMcpCoverageSummary => ({
    total: hosts.length, sshConfigured: hosts.length,
    byStatus: { ELIGIBLE: hosts.filter((h) => h.status === 'ELIGIBLE').length, NOT_ENROLLED: 0, NEEDS_VALIDATION: 0, NOT_SUPPORTED: hosts.filter((h) => h.status === 'NOT_SUPPORTED').length, NOT_APPLICABLE: 0, BLOCKED: 0, NOT_CONFIGURED: 0 },
    hosts,
  });

  it('equipamento NAO SUPORTADO: mostra a situacao e o motivo do backend, bloqueia a execucao e nao oferece alternativa', async () => {
    api.host.mockResolvedValue(denied('NO_PROFILE'));
    api.coverage.mockResolvedValue(summary([row({ status: 'NOT_SUPPORTED', reason: 'VENDOR_NOT_SUPPORTED', vendor: 'JUNIPER', model: 'MX204', family: null, release: null, operations: [], message: 'Fabricante sem suporte: o diagnóstico MCP só envia comandos Huawei VRP.' })]));
    await mount();
    const section = container.querySelector('[data-coverage-reason="VENDOR_NOT_SUPPORTED"]');
    expect(section?.textContent).toContain('Não suportado');
    expect(section?.textContent).toContain('só envia comandos Huawei VRP');
    expect(container.textContent).toContain('Não suportado: Fabricante sem suporte');
    expect(buttonByText('Executar pelo MCP dedicado')?.disabled).toBe(true);
    expect(api.start).not.toHaveBeenCalled();
    expect(container.textContent).toContain('legado NÃO é usado automaticamente');
    expect(buttonByText('Executar pelo legado')).toBeUndefined();
  });

  it('lista de cobertura: totais e uma linha por equipamento com situacao e motivo', async () => {
    api.coverage.mockResolvedValue(summary([
      row(),
      row({ hostId: 'h-2', name: 'RNS-UAY-6720-MPLS-01', model: 'S6720', family: null, release: null, status: 'NOT_SUPPORTED', reason: 'FAMILY_NOT_SUPPORTED', operations: [], message: 'Família/modelo Huawei sem suporte nas ferramentas VSI (sem comandos homologados).' }),
    ]));
    await mount();
    const box = container.querySelector('[data-testid="mcp-coverage"]');
    expect(box?.textContent).toContain('1 elegível(is) de 2 equipamentos (2 com SSH)');
    const rows = [...(box?.querySelectorAll('tr[data-coverage-host]') ?? [])];
    expect(rows.map((r) => r.getAttribute('data-coverage-status'))).toEqual(['ELIGIBLE', 'NOT_SUPPORTED']);
    expect(rows[1]?.textContent).toContain('RNS-UAY-6720-MPLS-01');
    expect(rows[1]?.textContent).toContain('sem comandos homologados');
  });

  it('a cobertura e so informativa: se a consulta falhar, o painel continua decidindo pelo backend (host autorizado segue utilizavel)', async () => {
    await mount();
    expect(container.querySelector('[data-testid="mcp-coverage"]')).toBeNull();
    expect(container.textContent).toContain('Autorizado para MCP');
  });

  it('ferramenta ao vivo sem homologacao na familia recebe motivo explicito', async () => {
    api.host.mockResolvedValue(authorized({
      tools: authorized().tools.map((t) => (t.name === 'diagnose_vsi' ? { ...t, available: false, liveAvailable: false, unavailableReason: 'OPERATION_NOT_HOMOLOGATED' as const } : t)),
    }));
    await mount();
    expect(container.textContent).toContain('sem captura real homologada');
  });
});
