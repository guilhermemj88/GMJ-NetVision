// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartPanelDefinition, ChartQueryRequest, ChartQueryResponse, ChartSeriesResult } from '@gmj/shared';
import type { UPlotChartProps } from './uplot-chart';

const plotState = vi.hoisted(() => ({ props: null as UPlotChartProps | null }));
vi.mock('./uplot-chart', () => ({
  UPlotChart: (props: UPlotChartProps) => {
    plotState.props = props;
    return createElement('div', { 'data-uplot': props.ariaLabel });
  },
}));
vi.mock('@/lib/charts-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/charts-api')>();
  return { ...actual, queryCharts: vi.fn() };
});

import { queryCharts } from '@/lib/charts-api';
import { ChartPanel, type ChartPanelProps } from './chart-panel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-16T12:00:00Z');
const VIRTUAL_INFO: NonNullable<ChartSeriesResult['virtual']> = {
  virtualInterfaceId: 'vif-1',
  name: 'SEABORN-TOTAL',
  description: 'Soma das interfaces SEABORN',
  cadenceSeconds: 300,
  revisionVersion: 2,
  state: 'READY',
  fresh: true,
  lastSampleAt: new Date(NOW - 300_000).toISOString(),
  lastCompleteBucketStart: new Date(NOW - 300_000).toISOString(),
  membersExpected: 2,
  membersPresent: 2,
  alignedMembers: 0,
  sourceQuality: 'COMPLETE',
};

const virtualPanel: ChartPanelDefinition = {
  id: 'pv',
  type: 'timeseries',
  title: 'Tráfego SEABORN',
  description: 'Descrição técnica que não deve aparecer no painel',
  gridPos: { x: 0, y: 0, w: 12, h: 8 },
  compare: 'on',
  queries: [
    { refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' }, legend: 'SEABORN RX' },
    { refId: 'TX', metric: 'virtual_interface.traffic.tx_bps', target: { virtualInterfaceId: 'vif-1' }, legend: 'SEABORN TX' },
  ],
  fieldConfig: { series: [{ refId: 'RX', color: '#336699' }, { refId: 'TX', color: '#669933' }] },
};

function responseFor(request: ChartQueryRequest): ChartQueryResponse {
  const from = Number(request.from);
  return {
    operator: 'IMPLANTAR',
    generatedAt: new Date(NOW).toISOString(),
    from: new Date(from).toISOString(),
    to: new Date(Number(request.to)).toISOString(),
    maxDataPoints: request.maxDataPoints ?? 480,
    results: request.queries.map((query, index) => ({
      refId: query.refId,
      metric: query.metric,
      status: 'OK',
      reason: null,
      message: null,
      unit: 'bps',
      reducer: 'avg',
      target: { kind: 'VIRTUAL_INTERFACE', id: 'vif-1', label: 'SEABORN-TOTAL', deviceId: null, hostname: null, site: null },
      source: 'RAW',
      bucketSeconds: 300,
      resolutionSeconds: 300,
      points: [[from, 3000 + index * 1000], [from + 300_000, 4000 + index * 1000]],
      gaps: [],
      coverage: { percent: 100, bucketsWithData: 2, bucketsExpected: 2 },
      current: null,
      skipped: [],
      notes: ['Nota técnica que não deve aparecer no painel virtual'],
      cached: false,
      virtual: VIRTUAL_INFO,
    })),
  };
}

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
let observed: IntersectionObserverCallback[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  plotState.props = null;
  observed = [];
  vi.mocked(queryCharts).mockReset();
  vi.mocked(queryCharts).mockImplementation(async (request) => responseFor(request));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe() {
        observed.push(this.callback);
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

async function renderPanel(overrides: Partial<ChartPanelProps> = {}) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ChartPanel, {
          dashboardUid: 'dash',
          panel: virtualPanel,
          instanceId: 'pv',
          time: { from: 'now-24h', to: 'now' },
          values: {},
          multi: false,
          refreshMs: null,
          syncKey: 'charts-dash',
          onZoom: vi.fn(),
          compare: true,
          ...overrides,
        }),
      ),
    );
  });
  await flush();
  const callback = observed.at(-1);
  if (callback) {
    await act(async () => {
      callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
  }
  await flush();
}

describe('ChartPanel — interface virtual', () => {
  it('mantém a aparência limpa: sem descrição/qualidade/notas no painel e sem círculos de alinhamento', async () => {
    await renderPanel();
    expect(queryCharts).toHaveBeenCalledTimes(2);
    const text = container.textContent ?? '';
    expect(text).toContain('Tráfego SEABORN');
    expect(text).toContain('SEABORN-TOTAL');
    expect(text).not.toContain('Descrição técnica');
    expect(text).not.toContain('Nota técnica');
    expect(text).not.toContain('alinhados pela retenção');
    expect(container.querySelector('.charts-quality')).toBeNull();
    expect(container.querySelector('.charts-virtual-details')).toBeNull();
    expect(container.querySelector('.charts-panel__footer')).toBeNull();
    expect(container.querySelector('h3')?.getAttribute('title')).toBeNull();

    const model = plotState.props?.model;
    expect(model).toBeTruthy();
    expect(model!.series).toHaveLength(4);
    const current = model!.series.filter((series) => series.comparison === 'current');
    const previous = model!.series.filter((series) => series.comparison === 'previous');
    expect(current.every((series) => series.label.endsWith(' · atual'))).toBe(true);
    expect(previous.every((series) => series.label.endsWith(' · 24 h antes'))).toBe(true);
    expect(previous.every((series) => Boolean(series.dash?.length))).toBe(true);
    expect(previous.every((series) => series.color === '#f59e0b')).toBe(true);
    expect(model!.series.every((series) => (series.alignedPoints?.length ?? 0) === 0)).toBe(true);
  });

  it('mostra qualidade, frescor e descrição somente quando ampliado (detalhes)', async () => {
    await renderPanel({ showDetails: true });
    const details = container.querySelector('.charts-virtual-details');
    expect(details).not.toBeNull();
    expect(details!.textContent).toContain('SEABORN-TOTAL');
    expect(details!.textContent).toContain('Soma das interfaces SEABORN');
    expect(details!.textContent).toContain('READY');
    expect(details!.textContent).toContain('2 / 2');
    expect(details!.textContent).toContain('COMPLETE');
    expect(container.querySelector('.charts-quality')).not.toBeNull();
    // Informações técnicas ficam restritas aos detalhes do painel.
    const footer = container.querySelector('.charts-panel__footer');
    expect(footer).not.toBeNull();
    expect(footer!.textContent).toContain('Nota técnica');
    expect(footer!.textContent).toContain('Comparação: série histórica em laranja pontilhado');
  });

  it('não consulta enquanto a interface virtual não foi selecionada', async () => {
    await renderPanel({
      panel: {
        ...virtualPanel,
        queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: '' } }],
      },
    });
    expect(queryCharts).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Selecione a interface virtual');
  });
});
