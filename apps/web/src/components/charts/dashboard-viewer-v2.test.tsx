// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_METRICS,
  CHART_QUERY_LIMITS,
  type ChartDashboardDefinition,
  type ChartQueryRequest,
  type ChartQueryResponse,
  type ChartSeriesResult,
} from '@gmj/shared';
import type { UPlotChartProps } from './uplot-chart';

const state = vi.hoisted(() => ({
  role: 'ADMIN',
  plot: null as UPlotChartProps | null,
}));

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'u', email: 'u@example.invalid', name: 'Usuário', role: state.role }, loading: false }),
}));
vi.mock('./uplot-chart', () => ({
  UPlotChart: (props: UPlotChartProps) => {
    state.plot = props;
    return createElement('div', { 'data-uplot': props.ariaLabel });
  },
}));
vi.mock('./dashboard-widget', () => ({
  DashboardWidget: ({ panel }: { panel: { id: string } }) => createElement('div', { 'data-widget': panel.id }),
  UplinksLiveProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/lib/charts-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/charts-api')>();
  return {
    ...actual,
    fetchChartCatalog: vi.fn(async () => ({
      operator: 'IMPLANTAR',
      generatedAt: '2026-12-16T12:00:00Z',
      limits: CHART_QUERY_LIMITS,
      metrics: CHART_METRICS.map((metric) => ({ ...metric, available: true, reason: null, effectiveMaxRangeMs: metric.maxRangeMs })),
    })),
    queryCharts: vi.fn(async (request: ChartQueryRequest): Promise<ChartQueryResponse> => {
      const from = Number(request.from);
      return {
        operator: 'IMPLANTAR',
        generatedAt: '2026-12-16T12:00:00Z',
        from: new Date(from).toISOString(),
        to: new Date(Number(request.to)).toISOString(),
        maxDataPoints: request.maxDataPoints ?? 480,
        results: request.queries.map<ChartSeriesResult>((query) => ({
          refId: query.refId,
          metric: query.metric,
          status: 'OK',
          reason: null,
          message: null,
          unit: 'bps',
          reducer: 'avg',
          target: { kind: 'INTERFACE', id: 'cmif1', label: 'BHE-VTA · cmif1', deviceId: 'cmdev1', hostname: 'BHE-VTA', site: 'VTA' },
          source: 'RAW',
          bucketSeconds: 300,
          resolutionSeconds: 360,
          points: [[from, 1000]],
          gaps: [],
          coverage: { percent: 100, bucketsWithData: 1, bucketsExpected: 1 },
          current: null,
          skipped: [],
          notes: [],
          cached: false,
        })),
      };
    }),
  };
});

import { queryCharts } from '@/lib/charts-api';
import { DashboardViewer } from './dashboard-viewer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-16T12:00:00Z');

function dashboard(overrides: Partial<ChartDashboardDefinition> = {}): ChartDashboardDefinition {
  return {
    schemaVersion: 2,
    uid: 'v2-viewer',
    title: 'Dashboard V2',
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [],
    compare24h: true,
    sections: [
      { id: 'resumo', title: 'Resumo', collapsible: true },
      { id: 'admin', title: 'Administração', collapsible: true, collapsedByDefault: true },
    ],
    panels: [
      {
        id: 'p1',
        type: 'timeseries',
        title: 'Tráfego',
        sectionId: 'resumo',
        compare: 'inherit',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [{ refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
      },
      {
        id: 'pend',
        type: 'widget',
        title: 'Pendências (ADMIN)',
        sectionId: 'admin',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [],
        widget: { kind: 'clients-pending', items: [{ id: '1', title: 'Painel parcial' }] },
      },
    ],
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
let callbacks: IntersectionObserverCallback[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  state.role = 'ADMIN';
  state.plot = null;
  callbacks = [];
  vi.mocked(queryCharts).mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe() {
        callbacks.push(this.callback);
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function render(def: ChartDashboardDefinition) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DashboardViewer, {
          dashboard: def,
          values: {},
          labels: {},
          onChangeVariable: vi.fn(),
        }),
      ),
    );
  });
  await flush();
}

async function intersectAll() {
  await act(async () => {
    for (const callback of callbacks) callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
  await flush();
}

describe('DashboardViewer V2 — seções, comparação global e administração', () => {
  it('monta apenas seções expandidas, recolhe por padrão e libera o conteúdo ao expandir', async () => {
    await render(dashboard());
    expect(container.querySelector('[data-section-id="resumo"]')).not.toBeNull();
    expect(container.querySelector('[data-section-id="admin"]')).not.toBeNull();
    // Seção recolhida por padrão: o widget não é montado nem consultado.
    expect(container.querySelector('[data-widget="pend"]')).toBeNull();
    expect(container.textContent).toContain('Seção recolhida');
    const toggle = container.querySelector<HTMLButtonElement>('[data-section-id="admin"] button')!;
    await act(async () => toggle.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(container.querySelector('[data-widget="pend"]')).not.toBeNull();
  });

  it('oculta seções exclusivamente administrativas para não-ADMIN', async () => {
    state.role = 'VIEWER';
    await render(dashboard());
    expect(container.querySelector('[data-section-id="resumo"]')).not.toBeNull();
    expect(container.querySelector('[data-section-id="admin"]')).toBeNull();
    expect(container.querySelector('[data-widget="pend"]')).toBeNull();
  });

  it('alterna a comparação global de 24 h e respeita a desativação individual do painel', async () => {
    await render(dashboard());
    expect(queryCharts).not.toHaveBeenCalled();
    await intersectAll();
    expect(queryCharts).toHaveBeenCalledTimes(2);
    expect(state.plot!.model.series.map((item) => item.comparison)).toEqual(['current', 'previous']);
    const checkbox = container.querySelector<HTMLInputElement>('input[aria-label="Comparação 24 h"]')!;
    expect(checkbox.checked).toBe(true);
    await act(async () => checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(checkbox.checked).toBe(false);
    expect(state.plot!.model.series.map((item) => item.comparison)).toEqual(['current']);

    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    state.plot = null;
    vi.mocked(queryCharts).mockClear();
    callbacks = [];
    const off = dashboard();
    off.panels[0]!.compare = 'off';
    await render(off);
    await intersectAll();
    // Mesmo com a comparação global ligada, o painel com compare='off' faz apenas a consulta atual.
    expect(queryCharts).toHaveBeenCalledTimes(1);
    expect(state.plot!.model.series.map((item) => item.comparison)).toEqual(['current']);
  });
});
