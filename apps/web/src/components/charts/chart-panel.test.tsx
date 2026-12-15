// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartPanelDefinition, ChartQueryRequest, ChartSeriesResult } from '@gmj/shared';

vi.mock('./uplot-chart', () => ({
  UPlotChart: ({ ariaLabel }: { ariaLabel: string }) => createElement('div', { 'data-uplot': ariaLabel }),
}));

vi.mock('@/lib/charts-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/charts-api')>();
  return {
    ...actual,
    queryCharts: vi.fn(async (request: ChartQueryRequest) => ({
      operator: 'IMPLANTAR',
      generatedAt: new Date(Date.parse('2026-12-13T12:00:00Z')).toISOString(),
      from: new Date(Number(request.from)).toISOString(),
      to: new Date(Number(request.to)).toISOString(),
      maxDataPoints: request.maxDataPoints,
      results: request.queries.map<ChartSeriesResult>((query) => ({
        refId: query.refId,
        metric: query.metric,
        status: 'OK',
        reason: null,
        message: null,
        unit: 'bps',
        reducer: 'avg',
        target: { kind: 'INTERFACE', id: String(Object.values(query.target)[0]), label: 'BHE-VTA · cmif1', deviceId: 'cmdev1', hostname: 'BHE-VTA', site: 'VTA' },
        source: 'RAW',
        bucketSeconds: 300,
        resolutionSeconds: 360,
        points: [[Date.parse('2026-12-13T11:00:00Z'), 1000]],
        gaps: [],
        coverage: null,
        current: null,
        skipped: [],
        notes: [],
        cached: false,
      })),
    })),
  };
});

import { queryCharts } from '@/lib/charts-api';
import { CHART_PANEL_CACHE } from '@/lib/charts-panel-cache';
import { ChartPanel, type ChartPanelProps } from './chart-panel';

const queryCount = () => vi.mocked(queryCharts).mock.calls.length;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const panel: ChartPanelDefinition = {
  id: 'p1',
  type: 'timeseries',
  title: 'Tráfego',
  gridPos: { x: 0, y: 0, w: 12, h: 8 },
  queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
let observed: Array<{ callback: IntersectionObserverCallback; element: Element }> = [];

beforeEach(() => {
  observed = [];
  vi.mocked(queryCharts).mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        observed.push({ callback: this.callback, element });
      }
      disconnect() {}
    },
  );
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
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
}

async function intersect(isIntersecting: boolean) {
  await act(async () => {
    observed.at(-1)!.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
  await flush();
}

describe('virtualização do painel (F3c)', () => {
  it('monta o gráfico perto da tela e desmonta quando sai, mantendo os dados em cache', async () => {
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ChartPanel, {
            dashboardUid: 'dash',
            panel,
            instanceId: 'p1',
            time: { from: 'now-1h', to: 'now' },
            values: {},
            multi: false,
            refreshMs: null,
            syncKey: 'charts-dash',
            onZoom: vi.fn(),
          }),
        ),
      );
    });
    await flush();
    expect(observed).toHaveLength(1);
    // Antes de entrar na tela: sem gráfico e sem consultar.
    expect(container.querySelector('[data-uplot]')).toBeNull();
    await intersect(true);
    expect(container.querySelector('[data-uplot]')).not.toBeNull();
    expect(container.querySelector('[data-virtualized="true"]')).toBeNull();
    const inFlight = queryCount();
    await intersect(false);
    expect(container.querySelector('[data-uplot]')).toBeNull();
    expect(container.querySelector('[data-virtualized="true"]')).not.toBeNull();
    // Ao voltar, o gráfico remonta com os dados em cache (mesma consulta, sem novo pedido).
    await intersect(true);
    expect(container.querySelector('[data-uplot]')).not.toBeNull();
    expect(queryCount()).toBe(inFlight);
  });
});

function renderPanel(overrides: Partial<ChartPanelProps> = {}) {
  return createElement(ChartPanel, {
    dashboardUid: 'dash',
    panel,
    instanceId: 'p1',
    time: { from: 'now-1h', to: 'now' },
    values: {},
    multi: false,
    refreshMs: null,
    syncKey: 'charts-dash',
    onZoom: vi.fn(),
    ...overrides,
  });
}

async function render(children: ReturnType<typeof createElement> | null) {
  await act(async () => {
    root.render(children ? createElement(QueryClientProvider, { client }, children) : null);
  });
  await flush();
}

describe('cache das consultas de painel (F3c — P1)', () => {
  it('painéis duplicados/compatíveis partilham a mesma consulta (a chave não inclui o id do painel nem do dashboard)', async () => {
    const twin: ChartPanelDefinition = { ...panel, id: 'p2', title: 'Tráfego (cópia)' };
    await render(
      createElement(
        'div',
        null,
        renderPanel({ dashboardUid: 'dash', panel, instanceId: 'p1' }),
        renderPanel({ dashboardUid: 'outro-dashboard', panel: twin, instanceId: 'p2' }),
      ) as unknown as ReturnType<typeof createElement>,
    );
    expect(observed).toHaveLength(2);
    await act(async () => {
      for (const item of observed) item.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await flush();
    expect(container.querySelectorAll('[data-uplot]')).toHaveLength(2);
    expect(queryCount()).toBe(1);
  });

  it('remontar dentro da validade não consulta de novo; mudar o período muda a chave e consulta', async () => {
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(queryCount()).toBe(1);
    // desmonta e volta a montar com os mesmos parâmetros (ex.: painel virtualizado que sai e volta à tela)
    await render(null);
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(container.querySelector('[data-uplot]')).not.toBeNull();
    expect(queryCount()).toBe(1);
    // período diferente → nova consulta
    await render(renderPanel({ instanceId: 'p1', time: { from: 'now-24h', to: 'now' } }));
    await intersect(true);
    expect(queryCount()).toBe(2);
  });

  it('dados expirados (validade de 60 s) → nova consulta ao remontar; nunca serve cache vencido silenciosamente', async () => {
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(queryCount()).toBe(1);
    // simula a passagem da validade (60 s): a entrada em cache fica vencida
    const cached = client.getQueryCache().findAll({ queryKey: ['charts', 'panel'] });
    expect(cached).toHaveLength(1);
    cached[0]!.state.dataUpdatedAt = Date.now() - CHART_PANEL_CACHE.defaultStaleMs - 1_000;
    await render(null);
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(queryCount()).toBe(2);
  });

  it('atualização manual (invalidar) obriga a nova consulta ao remontar; variáveis mudam a chave', async () => {
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(queryCount()).toBe(1);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['charts', 'panel'], refetchType: 'none' });
    });
    await render(null);
    await render(renderPanel({ instanceId: 'p1' }));
    await intersect(true);
    expect(queryCount()).toBe(2);
    // variável selecionada (alvo expandido) → nova chave → nova consulta
    const variablePanel: ChartPanelDefinition = { ...panel, id: 'pvar', queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }] };
    await render(renderPanel({ instanceId: 'pvar', panel: variablePanel, values: { interface: ['if1'] } }));
    await intersect(true);
    expect(queryCount()).toBe(3);
  });
});
