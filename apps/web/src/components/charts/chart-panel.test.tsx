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
import { ChartPanel } from './chart-panel';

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
