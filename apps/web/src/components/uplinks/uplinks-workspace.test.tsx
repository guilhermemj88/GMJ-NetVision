// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BgpDashboardPeer, ChartResolveRequest, ChartResolveResponse } from '@gmj/shared';

vi.mock('../charts/chart-panel', () => ({
  ChartPanel: ({
    panel,
    onExpand,
  }: {
    panel: { id: string; title: string; queries: unknown[]; aggregates?: unknown[] };
    onExpand?: () => void;
  }) =>
    createElement(
      'div',
      { 'data-panel-id': panel.id, 'data-queries': panel.queries.length, 'data-aggregates': panel.aggregates?.length ?? 0 },
      createElement('strong', null, panel.title),
      onExpand
        ? createElement('button', { type: 'button', 'data-expand': panel.id, onClick: onExpand }, 'Ampliar')
        : null,
    ),
}));

let mockUser: { id: string; role: string } | null = { id: 'u-viewer', role: 'VIEWER' };
vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/providers')>();
  return {
    ...actual,
    useAuth: () => ({ user: mockUser, loading: false, signIn: async () => {}, logout: async () => {} }),
  };
});

import { UplinksWorkspace } from './uplinks-workspace';
import { IMPLANTAR_BGP_PEERS_FIXTURE } from './uplinks-implantar.fixture';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let operator = 'IMPLANTAR';
let emptyPeers = false;
let resolveBodies: ChartResolveRequest[] = [];
let fetchCalls: Array<{ url: string; method: string }> = [];
let historyCalls = 0;
let container: HTMLDivElement;
let root: Root;
let client: QueryClient | null = null;

function peersForResponse(): BgpDashboardPeer[] {
  const fresh = new Date(Date.now() - 60_000).toISOString();
  return IMPLANTAR_BGP_PEERS_FIXTURE.map((peer) =>
    peer.deviceHostname === 'VTA-MX204-BGP-01' ? { ...peer, lastPollingAt: fresh } : peer,
  ) as BgpDashboardPeer[];
}

function resolutionFor(request: ChartResolveRequest): ChartResolveResponse {
  return {
    operator,
    devices: (request.devices ?? []).map((hostname, index) => ({
      selector: hostname,
      id: `dev-${index}`,
      hostname,
      displayName: hostname,
      vendor: null,
      model: null,
      site: null,
      status: 'UP',
      lastPollingAt: new Date().toISOString(),
      pppSupported: false,
      pppOnline: null,
      pppUpdatedAt: null,
    })),
    interfaces: (request.interfaces ?? []).map((selector, index) => ({
      selector,
      id: `${selector.hostname}::${selector.name}`,
      deviceId: `dev-${index}`,
      hostname: selector.hostname,
      name: selector.name,
      alias: selector.name,
      speedBps: selector.hostname.includes('NE8') || selector.hostname.includes('F1A') ? 300e9 : 100e9,
      operStatus: 'UP',
      adminStatus: 'UP',
      rxPowerDbm: -3.2,
      txPowerDbm: -2.1,
      opticalUpdatedAt: new Date().toISOString(),
    })),
    missing: { devices: [], interfaces: [] },
  };
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  const method = (init?.method ?? 'GET').toUpperCase();
  fetchCalls.push({ url: url.pathname + url.search, method });
  if (url.pathname === '/api/charts/v1/catalog') {
    return json(200, {
      operator,
      generatedAt: new Date().toISOString(),
      limits: {},
      metrics: [],
    });
  }
  if (url.pathname === '/api/bgp') {
    const peers = emptyPeers ? [] : peersForResponse();
    return json(200, {
      summary: { peers: peers.length, established: 0, down: 0, receivedPrefixes: null, byFamily: { IPV4: 0, IPV6: 0 } },
      devices: peers.length
        ? [
            {
              id: 'all',
              hostname: 'all',
              displayName: 'all',
              bgpMonitoringEnabled: true,
              peers,
            },
          ]
        : [],
    });
  }
  if (url.pathname === '/api/bgp/flap-summary') {
    const sample = IMPLANTAR_BGP_PEERS_FIXTURE.find(
      (peer) => peer.deviceHostname === 'NE8-IXBR' && peer.peerAddress === '2001:12f8::208:188',
    )!;
    return json(200, {
      hours: Number(url.searchParams.get('hours') ?? '24'),
      since: new Date(Date.now() - 24 * 3600_000).toISOString(),
      generatedAt: new Date().toISOString(),
      peers: [
        {
          peerId: sample.id,
          drops: 2,
          recoveries: 1,
          transitions: 3,
          lastEventAt: new Date(Date.now() - 3600_000).toISOString(),
          lastPreviousState: 'IDLE',
          lastCurrentState: 'ESTABLISHED',
        },
      ],
    });
  }
  if (url.pathname.startsWith('/api/bgp/peers/') && url.pathname.endsWith('/history')) {
    historyCalls += 1;
    return json(200, {
      peerId: decodeURIComponent(url.pathname.split('/')[4] ?? ''),
      samples: [],
      events: [
        {
          previousStateCode: 6,
          previousState: 'ESTABLISHED',
          currentStateCode: 1,
          currentState: 'IDLE',
          occurredAt: new Date().toISOString(),
        },
      ],
    });
  }
  if (url.pathname === '/api/charts/v1/resolve') {
    const body = JSON.parse(String(init?.body ?? '{}')) as ChartResolveRequest;
    resolveBodies.push(body);
    return json(200, resolutionFor(body));
  }
  return json(404, { message: `unexpected ${method} ${url.pathname}` });
});

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function renderWorkspace() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client = queryClient;
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(UplinksWorkspace)));
  });
  await flush(10);
  await flush(10);
  await flush(10);
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('tempo esgotado aguardando condição do teste');
    await flush(5);
  }
}

const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<T>(selector)];

beforeEach(() => {
  operator = 'IMPLANTAR';
  emptyPeers = false;
  resolveBodies = [];
  fetchCalls = [];
  historyCalls = 0;
  mockUser = { id: 'u-viewer', role: 'VIEWER' };
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client?.clear();
  vi.unstubAllGlobals();
});

describe('aba UPLINKS BGP — integração da página', () => {
  it('renderiza resumo, grupos, sessões IPv4/IPv6, frescor e painéis sem duplicar prefixos', async () => {
    await renderWorkspace();
    await waitFor(() => $$('[data-group-id]').length > 0 && $('.uplinks-summary') !== null);
    await waitFor(() => resolveBodies.length === 1);
    await flush(10);

    expect(container.textContent).toContain('Uplinks BGP — IMPLANTAR');
    expect(container.textContent).toContain('Endpoints externos');
    expect(container.textContent).toMatch(/194/);
    expect(container.textContent).toContain('Prefixos recebidos');
    expect($$('[data-group-id]').length).toBe(75);

    for (const id of [
      'transit-tuddo',
      'transit-computize',
      'transit-cirion',
      'transit-seaborn',
      'transit-titam',
      'transit-eletronet',
      'ix-sp',
      'ix-rj',
      'ix-bh',
      'pni-google',
      'pni-meta',
      'pni-ggc',
      'pni-netflix',
      'pni-globo',
      'pni-cdn-une',
      'physical-century',
      'private-sempre',
      'auto-customer-itop',
    ]) {
      expect($(`[data-group-id="${id}"]`)).not.toBeNull();
    }

    // Ordem padrão: trânsitos prioritários, IXs, demais trânsitos, PNIs/CDNs e privados/clientes.
    const sectionTitles = $$('.uplinks-section__header h2').map((item) => item.textContent);
    expect(sectionTitles.slice(0, 5)).toEqual([
      'Trânsitos prioritários',
      'IXs e route servers',
      'Demais trânsitos e enlaces externos',
      'PNIs e CDNs',
      'Peerings privados e clientes',
    ]);
    for (const id of ['transit-tuddo', 'transit-computize', 'transit-cirion', 'transit-seaborn', 'ix-sp', 'ix-rj', 'ix-bh', 'transit-titam', 'transit-eletronet', 'physical-century']) {
      expect($(`[data-group-id="${id}"]`)?.getAttribute('data-group-open')).toBe('true');
    }
    for (const id of ['pni-google', 'pni-meta', 'pni-ggc', 'pni-netflix', 'pni-globo', 'pni-cdn-une', 'private-sempre', 'private-falconnet', 'private-vnt', 'auto-customer-itop']) {
      expect($(`[data-group-id="${id}"]`)?.getAttribute('data-group-open')).toBe('false');
    }
    // Carregamento sob demanda: apenas os grupos expandidos montam painéis por padrão.
    const initialPanels = $$('[data-panel-id]').length;
    expect(initialPanels).toBeGreaterThan(20);
    expect(initialPanels).toBeLessThan(70);
    expect($('[data-panel-id^="traffic-pni-google"]')).toBeNull();
    expect($('[data-panel-id^="traffic-auto-customer-itop"]')).toBeNull();

    // Sessões separadas por família e com estado de frescor explícito (grupos prioritários/IX expandidos).
    expect(container.textContent).toContain('Sessões IPv4');
    expect(container.textContent).toContain('Sessões IPv6');
    expect(container.textContent).toContain('ESTABLISHED · sem coleta recente');
    expect(container.textContent).toContain('Established sem lastPollingAt');
    expect(container.textContent).toContain('Observação correlacionada');
    expect(container.textContent).toContain('Sessão canônica');
    expect(container.textContent).toContain('2 queda(s) · 1 restabelecimento(s)');
    expect(container.textContent).toContain('Nenhuma sessão BGP localizada nos 313 peers');

    // Painéis de tráfego, agregado e prefixos.
    expect($('[data-panel-id="aggregate-transit-tuddo"]')).not.toBeNull();
    expect($('[data-panel-id="prefix-transit-seaborn-ipv4"]')?.getAttribute('data-queries')).toBe('3');
    expect($('[data-panel-id="prefix-transit-seaborn-ipv6"]')?.getAttribute('data-queries')).toBe('3');
    expect($('[data-panel-id="util-ix-sp-ixsp-spo-10"]')).not.toBeNull();
    expect($('[data-panel-id="util-ix-sp-ixsp-ne8-3893"]')).toBeNull();
    expect(resolveBodies[0]?.interfaces?.some((item) => item.name === 'Eth-Trunk11')).toBe(true);

    // iBGP/internos não ocupam a visão principal, mas permanecem no inventário recolhido.
    const internal = $('.uplinks-internal');
    expect(internal?.textContent).toContain('Inventário interno / iBGP');
    expect(internal?.textContent).toContain('47 peer(s)');
    expect(internal?.querySelectorAll('.uplinks-session-row').length).toBeGreaterThan(0);

    // Expandir um PNI recolhido carrega enlaces, gráficos e sessões sob demanda.
    await act(async () => {
      ($('[data-group-id="pni-google"] .uplinks-group__toggle') as HTMLButtonElement).click();
    });
    expect($('[data-group-id="pni-google"]')?.getAttribute('data-group-open')).toBe('true');
    expect($('[data-panel-id="traffic-pni-google-google-ne8-4005"]')).not.toBeNull();
    expect($('[data-group-id="pni-google"]')?.textContent).toContain('142.251.195.224');

    // Expandir um cliente recolhido preserva todas as observações (F1A e MX204 correlacionado).
    await act(async () => {
      ($('[data-group-id="auto-customer-itop"] .uplinks-group__toggle') as HTMLButtonElement).click();
    });
    expect($('[data-group-id="auto-customer-itop"]')?.getAttribute('data-group-open')).toBe('true');
    expect($('[data-panel-id^="traffic-auto-customer-itop"]')).not.toBeNull();
    expect($('[data-group-id="auto-customer-itop"]')?.textContent).toContain('VTA-MX204-BGP-01');
    expect($('[data-group-id="auto-customer-itop"]')?.textContent).toContain('Sessão canônica');
    expect($('[data-group-id="auto-customer-itop"]')?.textContent).toContain('Observação correlacionada');

    // Nenhuma ferramenta administrativa é chamada ou exibida.
    expect(fetchCalls.some((call) => /admin-state|advertised-routes|\/discover/.test(call.url))).toBe(false);
    expect(fetchCalls.filter((call) => call.method !== 'GET').every((call) => call.url === '/api/charts/v1/resolve')).toBe(true);
    for (const forbidden of ['Desligar sessão', 'Habilitar peer', 'Mitigação', 'Reset']) {
      expect(container.textContent).not.toContain(forbidden);
    }

    // Ampliação individual abre modal usando o mesmo painel.
    const expand = $('[data-expand="aggregate-transit-tuddo"]') as HTMLButtonElement | null;
    expect(expand).not.toBeNull();
    await act(async () => expand?.click());
    expect($('.uplinks-modal')?.textContent).toContain('Tráfego agregado · TUDDO');
    await act(async () => {
      ($('.uplinks-modal button[aria-label="Fechar gráfico ampliado"]') as HTMLButtonElement | null)?.click();
    });
    expect($('.uplinks-modal')).toBeNull();
  });

  it('exibe histórico de quedas sob demanda usando somente GET', async () => {
    await renderWorkspace();
    await waitFor(() => $$('.uplinks-link-button').length > 0);
    const button = $$('.uplinks-link-button').find((item) => item.textContent?.includes('Ver histórico')) as HTMLButtonElement;
    await act(async () => button.click());
    await waitFor(() => historyCalls > 0);
    await flush(10);
    expect(container.textContent).toContain('ESTABLISHED → IDLE');
    expect(fetchCalls.filter((call) => call.method !== 'GET').every((call) => call.url === '/api/charts/v1/resolve')).toBe(true);
  });

  it('mostra pendências administrativas apenas para ADMIN', async () => {
    mockUser = { id: 'u-admin', role: 'ADMIN' };
    await renderWorkspace();
    await waitFor(() => $('.uplinks-admin') !== null);
    expect($('.uplinks-admin')?.textContent).toContain('Pendências de qualidade BGP (admin)');
    expect($('.uplinks-admin')?.textContent).toContain('Universo classificado: 313 peer(s)');
  });

  it('oculta pendências administrativas para VIEWER', async () => {
    await renderWorkspace();
    await waitFor(() => $('.uplinks-summary') !== null);
    expect($('.uplinks-admin')).toBeNull();
  });

  it('preserva isolamento por operadora: SPEEDYWAY não consulta BGP nem dados da IMPLANTAR', async () => {
    operator = 'SPEEDYWAY';
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('UPLINKS BGP indisponível para esta operadora') === true);
    expect(fetchCalls.some((call) => call.url.startsWith('/api/bgp'))).toBe(false);
    expect(container.textContent).toContain('SPEEDYWAY');
    expect(container.textContent).not.toContain('TUDDO');
  });

  it('exibe indisponibilidade explícita quando o inventário BGP não tem peers', async () => {
    emptyPeers = true;
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('Nenhum peer BGP externo foi coletado') === true);
    expect(container.textContent).toContain('Nenhum valor foi inventado');
  });
});
