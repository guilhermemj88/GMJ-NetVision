// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHART_METRICS, CHART_QUERY_LIMITS, type AionChartsConversation, type ChartDashboardDefinition, type ChartDashboardRecord } from '@gmj/shared';

vi.mock('./uplot-chart', () => ({ UPlotChart: () => createElement('div', { 'data-testid': 'plot' }) }));
vi.mock('../clients/clients-workspace', () => ({
  ClientsWorkspace: () => createElement('div', { id: 'clients-dashboard', className: 'clients-main' }, 'Dashboard CLIENTES'),
}));
vi.mock('../uplinks/uplinks-workspace', () => ({
  UplinksWorkspace: () => createElement('div', { id: 'uplinks-dashboard', className: 'uplinks-main' }, 'Dashboard UPLINKS BGP'),
}));
const authState = vi.hoisted(() => ({
  user: { id: 'u-admin', username: 'admin', email: 'admin@example.invalid', name: 'Admin', role: 'ADMIN' } as { id: string; username: string; email: string; name: string; role: string },
}));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ user: authState.user, loading: false }) }));

import { ChartsWorkspace } from './charts-workspace';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const panel = (n: number, x: number, y: number) => ({
  id: `p${n}`,
  type: 'timeseries' as const,
  title: `100GE0/0/${n} — Tráfego RX / TX`,
  description: `ENLACE ${n}`,
  gridPos: { x, y, w: 12, h: 7 },
  queries: [
    { refId: 'RX', metric: 'interface.traffic.rx_bps' as const, target: { interfaceId: `cmif${n}` }, legend: 'RX' },
    { refId: 'TX', metric: 'interface.traffic.tx_bps' as const, target: { interfaceId: `cmif${n}` }, legend: 'TX' },
  ],
});
const draft: ChartDashboardDefinition = {
  schemaVersion: 1,
  uid: 'aion-abc',
  title: 'BHE: tráfego por interface',
  time: { from: 'now-6h', to: 'now' },
  refresh: null,
  variables: [],
  panels: [panel(1, 0, 0), panel(2, 12, 0)],
};

function seededRecord(key: 'clients' | 'uplinks-bgp'): ChartDashboardRecord {
  const title = key === 'clients' ? 'CLIENTES' : 'UPLINKS BGP';
  const uid = `seed-${key}`;
  const definition: ChartDashboardDefinition = {
    schemaVersion: 2,
    uid,
    title,
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [],
    sections: [{ id: 'principal', title: 'Principal' }],
    panels: [{ ...panel(1, 0, 0), id: `${key}-panel`, title: `${title} — tráfego`, sectionId: 'principal' }],
  };
  return {
    id: `d-${key}`,
    uid,
    title,
    description: null,
    visibility: 'SHARED',
    owner: { id: 'u-admin', name: 'Admin' },
    version: 1,
    panelCount: definition.panels.length,
    tags: [key === 'clients' ? 'catalogo:clientes' : 'catalogo:uplinks-bgp'],
    createdAt: '2026-12-14T00:00:00Z',
    updatedAt: '2026-12-14T00:00:00Z',
    permissions: { canEdit: true, canDelete: true, canShare: true },
    definition,
  };
}

interface Server {
  status: number;
  enabled: boolean;
  provider: string;
  hang: boolean;
  aborted: number;
  sent: Array<{ text: string; draft?: ChartDashboardDefinition }>;
  saved: Array<Record<string, unknown>>;
  created: ChartDashboardRecord | null;
  other: string[];
}
let server: Server;

const conversation = (messages: number): AionChartsConversation =>
  ({
    id: '6f1e9a55-7a8e-4a1f-9d6a-1b2c3d4e5f60',
    draft: messages ? draft : null,
    draftVersion: messages ? 1 : 0,
    values: {},
    labels: {},
    messages: messages ? [{ id: 'm1', role: 'assistant', text: 'Criei 2 painéis. Nada foi guardado.', at: '2026-12-14T00:00:00Z' }] : [],
  }) as unknown as AionChartsConversation;

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  const path = url.pathname;
  if (path === '/api/charts/v1/catalog') {
    return json(200, { operator: 'IMPLANTAR', generatedAt: '2026-12-14T00:00:00Z', limits: CHART_QUERY_LIMITS, metrics: CHART_METRICS.map((metric) => ({ ...metric, available: true, reason: null, effectiveMaxRangeMs: metric.maxRangeMs })) });
  }
  if (path === '/api/charts/v1/query') {
    const body = JSON.parse(String(init?.body)) as { from: number; to: number; queries: Array<{ refId: string; metric: string; target: { interfaceId: string } }> };
    return json(200, {
      operator: 'IMPLANTAR', generatedAt: '2026-12-14T00:00:00Z', from: new Date(body.from).toISOString(), to: new Date(body.to).toISOString(), maxDataPoints: 480,
      results: body.queries.map((query) => ({
        refId: query.refId, metric: query.metric, status: 'NO_DATA', reason: null, message: null, unit: 'bps', reducer: 'avg',
        target: { kind: 'INTERFACE', id: query.target.interfaceId, label: `S6750-BHE-VTA · 100GE0/0/${query.target.interfaceId.slice(4)}`, deviceId: 'd', hostname: 'S6750-BHE-VTA', site: 'BHE' },
        source: 'RAW', bucketSeconds: 300, resolutionSeconds: 360, points: [], gaps: [], coverage: null, current: null, skipped: [], notes: [], cached: false,
      })),
    });
  }
  if (path === '/api/charts/v1/aion/status') {
    if (server.status !== 200) return json(server.status, { message: 'Not Found' });
    return json(200, { context: 'AION_CHARTS', enabled: server.enabled, provider: server.provider, model: null, reason: server.enabled ? null : 'AION GRÁFICOS desligado nesta instalação.' });
  }
  if (path === '/api/charts/v1/dashboards') {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') {
      const records = [seededRecord('clients'), seededRecord('uplinks-bgp')];
      return json(200, { operator: 'IMPLANTAR', capabilities: { canCreate: true, canShare: true }, dashboards: records.map(({ definition: _definition, ...summary }) => summary) });
    }
    const body = JSON.parse(String(init?.body)) as { title: string; description?: string | null; visibility: 'PRIVATE' | 'SHARED'; definition: ChartDashboardDefinition };
    server.saved.push(body);
    server.created = {
      id: 'd-aion-1',
      uid: 'd-aion-1-uid',
      title: body.title,
      description: body.description ?? null,
      visibility: body.visibility,
      owner: { id: 'u-admin', name: 'Admin' },
      version: 1,
      panelCount: body.definition.panels.length,
      tags: [],
      createdAt: '2026-12-14T00:00:00Z',
      updatedAt: '2026-12-14T00:00:00Z',
      permissions: { canEdit: true, canDelete: true, canShare: true },
      definition: { ...body.definition, uid: 'd-aion-1-uid', title: body.title },
    };
    return json(201, server.created);
  }
  if (path === '/api/charts/v1/dashboards/d-aion-1' && server.created) return json(200, server.created);
  if (path === '/api/charts/v1/dashboards/d-clients') return json(200, seededRecord('clients'));
  if (path === '/api/charts/v1/dashboards/d-uplinks-bgp') return json(200, seededRecord('uplinks-bgp'));
  if (path === '/api/charts/v1/aion/conversations') return json(201, conversation(0));
  if (path.endsWith('/messages')) {
    server.sent.push(JSON.parse(String(init?.body)));
    if (server.hang) {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          server.aborted += 1;
          reject(Object.assign(new Error('cancelado'), { name: 'AbortError' }));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
    }
    return json(200, { conversation: conversation(1), usage: { inputTokens: 120, outputTokens: 60, costUsd: null, rounds: 1, toolCalls: 0 } });
  }
  server.other.push(path);
  return json(404, { message: 'rota inesperada' });
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function settle() {
  for (let round = 0; round < 6; round += 1) await flush();
}
const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<T>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.includes(text));
async function click(element: Element | null | undefined) {
  expect(element, 'elemento a clicar').toBeTruthy();
  await act(async () => {
    (element as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}
async function ask(text: string) {
  const input = $<HTMLTextAreaElement>('#aion-input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(byText('.charts-aion__composer button', 'Enviar'));
}
const workspaceProps: Record<string, unknown> = { autoSeed: false };
async function mount() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(ChartsWorkspace, workspaceProps)));
  });
  await settle();
}
async function open() {
  await mount();
  await click(byText('.charts-sidebar__aion', 'Criar com AION'));
}

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('NEXT_PUBLIC_AION_CHARTS_UI', 'true');
  authState.user = { id: 'u-admin', username: 'admin', email: 'admin@example.invalid', name: 'Admin', role: 'ADMIN' };
  server = { status: 200, enabled: true, provider: 'lab', hang: false, aborted: 0, sent: [], saved: [], created: null, other: [] };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('entrada «Criar com AION»', () => {
  it('continua acessível a partir de CLIENTES e devolve o dashboard ao selecioná-lo novamente', async () => {
    await mount();
    await click(byText('.charts-dashboards button', 'CLIENTES'));
    expect($('.charts-toolbar__title')?.textContent).toContain('CLIENTES');
    expect($$('.charts-panel').length).toBeGreaterThan(0);
    await click(byText('.charts-sidebar__aion', 'Criar com AION'));
    expect($('#aion-input')).toBeTruthy();
    await click(byText('.charts-dashboards button', 'CLIENTES'));
    expect($('#aion-input')).toBeNull();
    expect($('.charts-toolbar__title')?.textContent).toContain('CLIENTES');
    expect($$('.charts-panel').length).toBeGreaterThan(0);
  });

  it('identifica a demonstração simulada sem margem para dúvida', async () => {
    await open();
    expect($('.charts-aion__simulated')?.textContent).toContain('DEMONSTRAÇÃO SIMULADA');
    expect($('.charts-aion__header .charts-badge')?.textContent).toContain('sem IA');
  });

  it('com a IA desativada não há como enviar e a tela diz o porquê (sem mensagens do antigo OpenCode)', async () => {
    server.enabled = false;
    server.provider = 'disabled';
    await open();
    const alert = $('.charts-aion [role="alert"]')?.textContent ?? '';
    expect(alert).toContain('AION GRÁFICOS desligado nesta instalação.');
    expect(alert).not.toContain('OpenCode');
    expect(alert).not.toContain('deepseek-v4.1-flash');
    expect(alert).not.toContain('Chamadas a IA real desativadas');
    expect($<HTMLTextAreaElement>('#aion-input')?.disabled).toBe(true);
    expect($('.charts-aion__simulated')).toBeNull();
  });

  it('feature flag desligada: a entrada não aparece e o AION não é consultado', async () => {
    vi.stubEnv('NEXT_PUBLIC_AION_CHARTS_UI', 'false');
    await mount();
    expect($('.charts-sidebar__aion')).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/aion/'))).toBe(false);
    expect($$('.charts-panel').length).toBeGreaterThan(0);
  });

  it('conta não ADMIN não vê «Criar com AION» mesmo com a flag ligada', async () => {
    authState.user = { ...authState.user, role: 'OPERATOR' };
    await mount();
    expect($('.charts-sidebar__aion')).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/aion/'))).toBe(false);
  });

  it('cancelar durante o pedido aborta a chamada, mantém o texto e não altera o rascunho', async () => {
    server.hang = true;
    await open();
    const input = $<HTMLTextAreaElement>('#aion-input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'um painel por interface');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(byText('.charts-aion__composer button', 'Enviar'));
    expect($('.charts-aion__pending')?.textContent).toContain('a preparar a proposta');
    expect($('.charts-aion__pending')?.textContent).toContain('Tempo decorrido: 0 s');
    expect($('.charts-aion__pending-hint')?.textContent).toContain('16 voltas');
    expect(byText('.charts-aion__composer button', 'Cancelar')).toBeTruthy();
    await click(byText('.charts-aion__composer button', 'Cancelar'));
    expect(server.aborted).toBe(1);
    expect($('.charts-aion__pending')).toBeNull();
    expect(byText('.charts-aion__message--error', 'cancelado')).toBeTruthy();
    expect($<HTMLTextAreaElement>('#aion-input')?.value).toBe('um painel por interface');
    expect($('.charts-aion__preview .charts-aion__title')).toBeNull();
    expect(server.saved).toHaveLength(0);
  });

  it('mostra o resultado do rascunho (voltas, ferramentas e revisão) após a proposta', async () => {
    await open();
    await ask('um painel por interface');
    expect($('.charts-aion__result')?.textContent).toContain('1 volta(s)');
    expect($('.charts-aion__result')?.textContent).toContain('0 ferramenta(s)');
    expect($('.charts-aion__result')?.textContent).toContain('revisão 1');
    expect($('.charts-aion__preview .charts-aion__title')?.textContent).toBe('BHE: tráfego por interface');
  });

  it('o rascunho do AION só é gravado após confirmação humana no editor', async () => {
    await open();
    await ask('um painel por interface');
    await click(byText('.charts-aion__preview button', 'Usar como rascunho temporário'));
    expect($('.charts-editor')).toBeNull();
    expect(server.saved).toHaveLength(0);
    await click(byText('button', 'Guardar como dashboard'));
    expect($('.charts-editor')).toBeTruthy();
    expect(server.saved).toHaveLength(0);
    await click(byText('.charts-editor button', 'Guardar…'));
    expect($('[role="dialog"]')?.textContent ?? '').toContain('Guardar dashboard');
    expect(server.saved).toHaveLength(0);
    await click(byText('[role="dialog"] button', 'Confirmar e guardar'));
    expect(server.saved).toHaveLength(1);
    expect(server.saved[0]).toMatchObject({ title: 'BHE: tráfego por interface', definition: { panels: expect.any(Array) } });
    expect($('.charts-editor')).toBeNull();
  });

  it('API sem o módulo: aviso claro, sem derrubar os gráficos', async () => {
    server.status = 404;
    await open();
    expect($('.charts-aion [role="alert"]')?.textContent).toContain('ainda não tem o módulo');
    expect($$('.charts-panel').length).toBeGreaterThan(0);
  });

  it('a proposta vira rascunho temporário, editável, e nunca é gravada', async () => {
    await open();
    await ask('um painel por interface');
    expect($('.charts-aion__preview')?.textContent).toContain('BHE: tráfego por interface');
    // Nada muda na área de gráficos antes de o utilizador aceitar.
    expect($('.charts-toolbar__title')?.textContent).not.toContain('rascunho do AION');
    await click(byText('.charts-aion__preview button', 'Usar como rascunho temporário'));
    expect($('.charts-aion')).toBeNull();
    expect($('.charts-toolbar__title')?.textContent).toContain('rascunho do AION · não guardado');
    expect($$('.charts-panel')).toHaveLength(2);
    expect($('.charts-variables')).toBeNull();
    expect($('.charts-panel__identity')?.textContent).toBe('S6750-BHE-VTA · 100GE0/0/1 · ENLACE 1 · bps');
    expect($<HTMLSelectElement>('select[aria-label="Colunas"]')?.value).toBe('2');
    await click($('button[aria-label^="Remover painel: 100GE0/0/1"]'));
    expect($$('.charts-panel')).toHaveLength(1);

    // O pedido seguinte leva o rascunho como o utilizador o deixou.
    await click(byText('.charts-sidebar__aion', 'Criar com AION'));
    await ask('acrescente descartes');
    expect(server.sent.at(-1)!.draft?.panels.map((item) => item.id)).toEqual(['p2']);
    // Só a leitura da lista de guardados além do próprio AION.
    expect(server.other.filter((url) => url !== '/api/charts/v1/dashboards')).toEqual([]);
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/dashboards') && ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET')).toEqual([]);
  });
});
