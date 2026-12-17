// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_METRICS,
  CHART_QUERY_LIMITS,
  chartMetricDefinition,
  type ChartQueryRequest,
  type ChartResolveRequest,
  type ChartResolveResponse,
  type ChartSeriesResult,
} from '@gmj/shared';

vi.mock('../charts/uplot-chart', () => ({
  UPlotChart: ({ ariaLabel }: { ariaLabel: string }) => createElement('div', { 'data-uplot': ariaLabel }),
}));

let mockUser: { id: string; role: string } | null = { id: 'u-viewer', role: 'VIEWER' };
vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/providers')>();
  return {
    ...actual,
    useAuth: () => ({ user: mockUser, loading: false, signIn: async () => {}, logout: async () => {} }),
  };
});

import { ClientsWorkspace } from './clients-workspace';
import { softGaugeColor } from './clients-gauge';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-16T16:35:00.000Z');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const selectorKey = (hostname: string, name: string) => `${hostname}\u0000${name}`;

let operator = 'IMPLANTAR';
let resolveImplementations: ((request: ChartResolveRequest) => ChartResolveResponse) | null = null;
let queryBodies: ChartQueryRequest[] = [];
let resolveBodies: ChartResolveRequest[] = [];
let inFlight = 0;
let maxInFlight = 0;
let aggregateIncomplete = false;

function defaultResolution(request: ChartResolveRequest): ChartResolveResponse {
  const devices = [...new Set([...(request.devices ?? []), ...(request.interfaces ?? []).map((item) => item.hostname)])];
  return {
    operator,
    devices: devices.map((hostname, index) => ({
      selector: hostname,
      id: `dev-${index}`,
      hostname,
      displayName: hostname,
      vendor: null,
      model: null,
      site: null,
      status: 'UP',
      lastPollingAt: new Date(NOW - 60_000).toISOString(),
      pppSupported: hostname === 'BHE-VTA-NE40-BRAS-01',
      pppOnline: hostname === 'BHE-VTA-NE40-BRAS-01' ? 22_920 : null,
      pppUpdatedAt: hostname === 'BHE-VTA-NE40-BRAS-01' ? new Date(NOW - 120_000).toISOString() : null,
    })),
    interfaces: (request.interfaces ?? []).map((selector, index) => ({
      selector,
      id: `if-${index}`,
      deviceId: 'dev-0',
      hostname: selector.hostname,
      name: selector.name,
      alias: selector.name,
      speedBps: 100e9,
      operStatus: index % 17 === 0 ? 'DOWN' : 'UP',
      adminStatus: 'UP',
      rxPowerDbm: index % 5 === 0 ? -3.5 : null,
      txPowerDbm: index % 5 === 0 ? -2.1 : null,
      opticalUpdatedAt: null,
    })),
    missing: { devices: [], interfaces: [] },
  };
}

function makeResult(item: ChartQueryRequest['queries'][number] | NonNullable<ChartQueryRequest['aggregates']>[number], from: number): ChartSeriesResult {
  const metric = chartMetricDefinition(item.metric)!;
  const aggregate = 'sources' in item;
  const seriesBase = metric.unit === 'bps' ? 50_000_000_000 : 1_000_000_000;
  const base: ChartSeriesResult = {
    refId: item.refId,
    metric: item.metric,
    status: 'OK',
    reason: null,
    message: null,
    unit: metric.unit,
    reducer: item.reducer ?? metric.defaultReducer,
    target: aggregate ? null : { kind: 'INTERFACE', id: String((item as { target: { interfaceId?: string; deviceId?: string } }).target.interfaceId ?? 'dev'), label: 'Equipamento · interface', deviceId: null, hostname: null, site: null },
    source: metric.history === 'CURRENT_ONLY' ? 'CURRENT' : 'RAW',
    bucketSeconds: metric.history === 'CURRENT_ONLY' ? null : 60,
    resolutionSeconds: metric.history === 'CURRENT_ONLY' ? null : 60,
    points: metric.history === 'CURRENT_ONLY' ? [] : [[from, seriesBase], [from + 60_000, seriesBase + 500_000_000]],
    gaps: [],
    coverage: metric.history === 'CURRENT_ONLY' ? null : { percent: 100, bucketsWithData: 2, bucketsExpected: 2 },
    current: metric.history === 'CURRENT_ONLY' ? { value: metric.id === 'device.ppp.online' ? 22_920 : 10, at: new Date(NOW - 120_000).toISOString(), ageSeconds: 120 } : null,
    skipped: [],
    notes: aggregate ? ['Soma multi-interface com alinhamento temporal.'] : [],
    cached: false,
    ...(aggregate
      ? {
          aggregate: {
            operation: 'sum' as const,
            memberCount: (item as { sources: unknown[] }).sources.length,
            duplicateSourcesRemoved: 0,
            completeBuckets: 2,
            incompleteBuckets: aggregateIncomplete ? 1 : 0,
            emptyBuckets: 0,
            noDataMembers: 0,
          },
        }
      : {}),
  };
  return base;
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  if (url.pathname === '/api/charts/v1/catalog') {
    return json(200, {
      operator,
      generatedAt: new Date(NOW).toISOString(),
      limits: CHART_QUERY_LIMITS,
      metrics: CHART_METRICS.map((metric) => ({ ...metric, available: true, reason: null, effectiveMaxRangeMs: metric.maxRangeMs })),
    });
  }
  if (url.pathname === '/api/charts/v1/resolve') {
    const body = JSON.parse(String(init?.body)) as ChartResolveRequest;
    resolveBodies.push(body);
    return json(200, (resolveImplementations ?? defaultResolution)(body));
  }
  if (url.pathname === '/api/charts/v1/query') {
    const body = JSON.parse(String(init?.body)) as ChartQueryRequest;
    queryBodies.push(body);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 0));
    inFlight -= 1;
    const from = Number(body.from);
    const results = [
      ...(body.queries ?? []).map((query) => makeResult(query, from)),
      ...(body.aggregates ?? []).map((aggregate) => makeResult(aggregate, from)),
    ];
    return json(200, {
      operator,
      generatedAt: new Date(NOW).toISOString(),
      from: new Date(from).toISOString(),
      to: new Date(Number(body.to)).toISOString(),
      maxDataPoints: body.maxDataPoints,
      results,
    });
  }
  return json(404, { message: 'rota inesperada' });
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function renderWorkspace() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(ClientsWorkspace)));
  });
  await flush(10);
  await flush(10);
  await flush(10);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('tempo esgotado aguardando condição do teste');
    await flush(5);
  }
}

const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<T>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.trim().includes(text));

beforeEach(() => {
  operator = 'IMPLANTAR';
  resolveImplementations = null;
  queryBodies = [];
  resolveBodies = [];
  inFlight = 0;
  maxInFlight = 0;
  aggregateIncomplete = false;
  mockUser = { id: 'u-viewer', role: 'VIEWER' };
  window.localStorage.clear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('IntersectionObserver', undefined);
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

describe('aba CLIENTES — integração da página', () => {
  it('renderiza resumo, gauges, 83 gráficos, Row 48 expansível e esconde os 4 dependentes', async () => {
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('Inventário resolvido em') === true && $$('.charts-panel').length === 83);
    await waitFor(() => inFlight === 0);
    await waitFor(() => queryBodies.length >= 80);

    expect(resolveBodies[0]!.devices).toHaveLength(17);
    expect(resolveBodies[0]!.interfaces).toHaveLength(144);
    expect($$('.clients-gauge')).toHaveLength(12);
    expect($$('.charts-panel')).toHaveLength(83);
    expect($$('.clients-grid')).toHaveLength(3);
    expect($('.clients-pppoe')?.textContent).toContain('22.920 sessões');
    expect(container.textContent).toContain('BHE-VTA-NE40-BRAS-01');

    // Isolamento: painéis completamente indisponíveis não entram na página principal.
    for (const id of ['244', '212', '246', '277']) {
      expect(container.querySelector(`[data-panel-id="${id}"]`)).toBeNull();
    }
    expect(container.textContent).not.toContain('PROBLEMAS GERAIS');

    // Parciais exibem indicação discreta; a descrição técnica fica fora da visão padrão limpa.
    expect($$('.charts-panel__badge').some((badge) => badge.textContent?.includes('Parcial'))).toBe(true);
    expect(container.textContent).not.toContain('timeShift');

    // Linha recolhida presente em seção expansível com status atual e pendências.
    const row48 = $('.clients-row48');
    expect(row48).toBeTruthy();
    expect(row48?.textContent).toContain('Linha recolhida (Row 48)');
    expect($$('.clients-status-card').length).toBe(25);
    expect(row48?.textContent).toContain('Clientes PPPoE conectados');

    // Relação administrativa não aparece para VIEWER.
    expect($('.clients-pending')).toBeNull();

    // Consultas de agregação reais: 301 tem 24 fontes em RX e 24 em TX; 149 tem 4 fontes; sem interface "ativa" escolhida.
    expect(queryBodies.some((body) => body.queries?.length === 0 && body.aggregates?.length === 2 && body.aggregates.every((item) => item.sources.length === 24))).toBe(true);
    expect(queryBodies.some((body) => body.aggregates?.some((item) => item.sources.length === 4 && item.metric === 'interface.traffic.rx_bps'))).toBe(true);
    expect(queryBodies.some((body) => body.aggregates?.some((item) => item.sources.length === 4 && item.metric === 'interface.traffic.tx_bps'))).toBe(true);
    expect(queryBodies.every((body) => (body.queries ?? []).length + (body.aggregates ?? []).reduce((total, item) => total + item.sources.length, 0) <= 60)).toBe(true);
    // Cards usam janela de 30 min com 10 pontos (5 min por bucket) para alinhar a cadência SNMP real.
    expect(queryBodies.some((body) => body.maxDataPoints === 10 && Number(body.to) - Number(body.from) <= 31 * 60_000)).toBe(true);

    // Limite de três consultas simultâneas do chartQueryGate.
    expect(maxInFlight).toBeLessThanOrEqual(3);
  });

  it('mostra a relação administrativa de pendências apenas para ADMIN', async () => {
    mockUser = { id: 'u-admin', role: 'ADMIN' };
    await renderWorkspace();
    await waitFor(() => $('.clients-pending') !== null);
    const details = $('.clients-pending')!;
    expect(details.textContent).toContain('Relação administrativa de pendências (39)');
    expect(details.querySelectorAll('tbody tr')).toHaveLength(39);
    expect(details.textContent).toContain('SEABORN 100G');
    expect(details.textContent).toContain('PROBLEMAS GERAIS');
  });

  it('amplia um gráfico individualmente reutilizando o cache, sem nova consulta', async () => {
    await renderWorkspace();
    await waitFor(() => $$('.charts-panel').length === 83 && queryBodies.length >= 80);
    await waitFor(() => inFlight === 0);
    await flush(10);
    const before = queryBodies.length;
    const expand = $('button[aria-label^="Ampliar gráfico:"]');
    expect(expand).toBeTruthy();
    await act(async () => {
      expand!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush(10);
    expect($('.clients-modal')).toBeTruthy();
    expect(container.textContent).toContain('Ampliação individual usa a mesma consulta e o mesmo cache do painel');
    // O ChartPanel do modal usa a mesma chave de cache do painel original.
    await flush(10);
    expect(queryBodies.length).toBe(before);
    const close = $('.clients-modal button[aria-label="Fechar gráfico ampliado"]');
    await act(async () => {
      close!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect($('.clients-modal')).toBeNull();
  });

  it('altera o período global de 24h para 7 dias e dispara novas consultas dos painéis', async () => {
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('Inventário resolvido em') === true);
    await waitFor(() => queryBodies.length > 0 && inFlight === 0);
    const before = queryBodies.length;
    const picker = $('button[aria-haspopup="dialog"]');
    expect(picker).toBeTruthy();
    await act(async () => {
      picker!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    const preset = byText('.charts-time__presets button', '7 dias');
    expect(preset).toBeTruthy();
    await act(async () => {
      preset!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await waitFor(() =>
      queryBodies.slice(before).some((body) => {
        const span = Number(body.to) - Number(body.from);
        return span > 6.8 * 86_400_000 && span < 7.2 * 86_400_000;
      }),
    );
    expect(queryBodies.length).toBeGreaterThan(before);
  });

  it('isola outra operadora: sem catálogo não resolve inventário nem consulta séries', async () => {
    operator = 'SPEEDYWAY';
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('Catálogo CLIENTES não configurado para SPEEDYWAY') === true);
    expect(resolveBodies).toHaveLength(0);
    expect(queryBodies).toHaveLength(0);
    expect($$('.charts-panel')).toHaveLength(0);
    expect($$('.clients-gauge')).toHaveLength(0);
  });

  it('usa paleta suave por padrão e permite escolher/restaurar a cor de cada indicador', async () => {
    expect(softGaugeColor('blue')).toBe('#7896b8');
    expect(softGaugeColor('red')).toBe('#c08080');
    expect(softGaugeColor('yellow')).toBe('#c2ad75');
    expect(softGaugeColor('#EAB839')).toBe('#c2a56b');
    expect(softGaugeColor('#6ED0E0')).toBe('#79aeb8');

    await renderWorkspace();
    await waitFor(() =>
      container.querySelector('[data-panel-id="217"] .clients-gauge__value') !== null
      && container.querySelector('[data-panel-id="132"] .clients-gauge__value') !== null
      && container.querySelector('[data-panel-id="185"] .clients-gauge__value') !== null,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="color"][aria-label="Cor de SEMPRE TOTAL"]');
    expect(input).toBeTruthy();
    expect(input!.value).toBe('#7896b8');
    expect(container.querySelector<HTMLInputElement>('input[type="color"][aria-label="Cor de Tuddo Telecom"]')!.value).toBe('#c08080');
    expect(container.querySelector<HTMLInputElement>('input[type="color"][aria-label="Cor de PNI GOOGLE"]')!.value).toBe('#c2a56b');
    expect(container.querySelector('button[aria-label="Restaurar cor padrão de SEMPRE TOTAL"]')).toBeNull();

    // A barra e o valor deixam de usar o azul puro e passam a usar a paleta suave.
    const valueEl = container.querySelector<HTMLElement>('[data-panel-id="217"] .clients-gauge__value')!;
    const barEl = container.querySelector<HTMLElement>('[data-panel-id="217"] .clients-gauge__track > span')!;
    expect(valueEl.style.color).toMatch(/#7896b8|rgb\(120,\s*150,\s*184\)/i);
    expect(barEl.style.background).toMatch(/#7896b8|rgb\(120,\s*150,\s*184\)/i);

    // Escolha manual da cor, persistida apenas como preferência visual local.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, '#8fb7a8');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
      input!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(input!.value).toBe('#8fb7a8');
    expect(window.localStorage.getItem('netvision.clients.gaugeColor.IMPLANTAR.217')).toBe('#8fb7a8');
    expect(valueEl.style.color).toMatch(/#8fb7a8|rgb\(143,\s*183,\s*168\)/i);
    expect(barEl.style.background).toMatch(/#8fb7a8|rgb\(143,\s*183,\s*168\)/i);
    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Restaurar cor padrão de SEMPRE TOTAL"]');
    expect(reset).toBeTruthy();

    await act(async () => {
      reset!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(input!.value).toBe('#7896b8');
    expect(window.localStorage.getItem('netvision.clients.gaugeColor.IMPLANTAR.217')).toBeNull();
    expect(container.querySelector('button[aria-label="Restaurar cor padrão de SEMPRE TOTAL"]')).toBeNull();
  });

  it('seletor ausente vira indisponibilidade explícita, sem inventar ID ou consulta', async () => {
    resolveImplementations = (request) => {
      const resolution = defaultResolution(request);
      const removed = resolution.interfaces.shift();
      return {
        ...resolution,
        missing: { devices: [], interfaces: removed ? [removed.selector] : [] },
      };
    };
    await renderWorkspace();
    await waitFor(() => container.textContent?.includes('Inventário resolvido em') === true);
    await waitFor(() => $('.clients-unavailable') !== null);
    expect(container.textContent).toContain('Seletor não encontrado:');
    expect(container.textContent).toContain('seletor(es) sem correspondência');
    expect($$('.charts-panel')).toHaveLength(83);
    expect($$('.clients-unavailable').length).toBeGreaterThan(0);
    // Nenhuma consulta é disparada para o seletor ausente: as consultas usam apenas IDs resolvidos.
    for (const body of queryBodies) {
      for (const aggregate of body.aggregates ?? []) expect(aggregate.sources.every((source) => source.interfaceId.startsWith('if-'))).toBe(true);
    }
  });
});
