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

import { ChartsApiError, queryCharts } from '@/lib/charts-api';
import { ChartPanel, type ChartPanelProps } from './chart-panel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-13T12:00:00Z');
const SHIFT = 86_400_000;

const panel: ChartPanelDefinition = {
  id: 'p1',
  type: 'timeseries',
  title: 'Tráfego',
  gridPos: { x: 0, y: 0, w: 12, h: 8 },
  queries: [{ refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' }, legend: 'RX' }],
};

function responseFor(request: ChartQueryRequest, series: (query: ChartQueryRequest['queries'][number], index: number) => Partial<ChartSeriesResult> = () => ({})): ChartQueryResponse {
  const from = Number(request.from);
  return {
    operator: 'IMPLANTAR',
    generatedAt: new Date(NOW).toISOString(),
    from: new Date(from).toISOString(),
    to: new Date(Number(request.to)).toISOString(),
    maxDataPoints: request.maxDataPoints ?? 480,
    results: request.queries.map((query, index) => {
      const base: ChartSeriesResult = {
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
        points: [[from, 1000], [from + 300_000, 2000]],
        gaps: [],
        coverage: { percent: 100, bucketsWithData: 2, bucketsExpected: 2 },
        current: null,
        skipped: [],
        notes: [],
        cached: false,
      };
      return { ...base, ...series(query, index) };
    }),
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
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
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
          panel,
          instanceId: 'p1',
          time: { from: 'now-24h', to: 'now' },
          values: {},
          multi: false,
          refreshMs: null,
          syncKey: 'charts-dash',
          onZoom: vi.fn(),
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
    await flush();
  }
}

describe('ChartPanel V2 — comparação 24 h, gauges e limites', () => {
  it('consulta exatamente 24 h antes e desenha a série histórica em laranja pontilhado', async () => {
    vi.mocked(queryCharts).mockImplementation(async (request) => {
      const isPrevious = Number(request.to) === NOW - SHIFT;
      return responseFor(request, (query) => ({
        points: isPrevious ? [[Number(request.from), 800], [Number(request.from) + 300_000, 900]] : [[Number(request.from), 1000], [Number(request.from) + 300_000, 2000]],
        gaps: isPrevious ? [{ from: new Date(Number(request.from) + 60_000).toISOString(), to: new Date(Number(request.from) + 120_000).toISOString() }] : [],
      }));
    });
    await renderPanel({ compare: true });
    expect(queryCharts).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(queryCharts).mock.calls.map(([request]) => request);
    const current = calls.find((request) => Number(request.to) === NOW)!;
    const previous = calls.find((request) => Number(request.to) === NOW - SHIFT)!;
    expect(current.from).toBe(NOW - SHIFT);
    expect(previous.from).toBe(NOW - 2 * SHIFT);
    expect(previous.to).toBe(NOW - SHIFT);
    expect(previous.queries).toEqual(current.queries);

    expect(plotState.props).not.toBeNull();
    const model = plotState.props!.model;
    expect(model.series.map((item) => item.comparison)).toEqual(['current', 'previous']);
    expect(model.series[0]!.label).toContain('· atual');
    expect(model.series[1]!.label).toContain('· 24 h antes');
    expect(model.series[1]!.color).toBe('#f59e0b');
    expect(model.series[1]!.dash).toBeTruthy();
    expect(model.previousGaps?.length).toBe(1);
    expect(model.gaps).toEqual([]);
    // O histórico foi deslocado para o eixo atual: o mesmo índice temporal tem os dois valores, não zero.
    const plotIndex = model.data[0]!.indexOf((NOW - SHIFT) / 1000);
    expect(model.data[1]![plotIndex]).toBe(1000);
    expect(model.data[2]![plotIndex]).toBe(800);
    expect(container.querySelector('.charts-panel__footer')).toBeNull();
    expect(container.querySelector('.charts-quality')).toBeNull();
    expect(container.textContent).not.toContain('Comparação: série histórica em laranja pontilhado');
  });

  it('mantém qualidade, notas e explicação da comparação somente nos detalhes do painel', async () => {
    vi.mocked(queryCharts).mockImplementation(async (request) =>
      responseFor(request, () => ({ notes: ['Nota técnica de cobertura e alinhamento'], coverage: { percent: 52.5, bucketsWithData: 1, bucketsExpected: 2 } })),
    );
    await renderPanel({ compare: true, showDetails: true });
    const quality = container.querySelector('.charts-quality')?.textContent ?? '';
    expect(quality).toContain('Resolução');
    expect(quality).toContain('Cobertura');
    const footer = container.querySelector('.charts-panel__footer')?.textContent ?? '';
    expect(footer).toContain('Nota técnica de cobertura e alinhamento');
    expect(footer).toContain('Comparação: série histórica em laranja pontilhado');
  });

  it('não consulta o histórico quando a comparação está desligada', async () => {
    await renderPanel({ compare: false });
    expect(queryCharts).toHaveBeenCalledTimes(1);
    expect(plotState.props!.model.series.map((item) => item.comparison)).toEqual(['current']);
    expect(plotState.props!.model.series[0]!.label).not.toContain('· atual');
  });

  it('mostra erro da comparação sem inventar histórico e mantém a série atual', async () => {
    vi.mocked(queryCharts).mockImplementation(async (request) => {
      if (Number(request.to) === NOW - SHIFT) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', 'falha histórica');
      return responseFor(request);
    });
    await renderPanel({ compare: true, showDetails: true });
    expect(plotState.props!.model.series.map((item) => item.comparison)).toEqual(['current']);
    expect(container.textContent).toContain('Comparação 24 h indisponível');
  });

  it('aplica cor por threshold e respeita a cor personalizada persistida no gauge', async () => {
    vi.mocked(queryCharts).mockImplementation(async (request) =>
      responseFor(request, () => ({ points: [[Number(request.from), 90]], coverage: { percent: 100, bucketsWithData: 1, bucketsExpected: 1 } })),
    );
    const gauge: ChartPanelDefinition = {
      ...panel,
      id: 'g1',
      type: 'gauge',
      title: 'Utilização',
      queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
      gauge: {
        min: 0,
        max: 100,
        thresholds: [
          { value: null, color: '#22c55e' },
          { value: 80, color: '#f59e0b' },
        ],
      },
    };
    await renderPanel({ panel: gauge, instanceId: 'g1' });
    const bar = container.querySelector<HTMLElement>('.charts-gauge__bar span')!;
    expect(bar.style.background.toLowerCase()).toMatch(/#f59e0b|rgb\(245, 158, 11\)/i);
    expect(container.textContent).toContain('2 limite(s)');

    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    await renderPanel({ panel: { ...gauge, gauge: { ...gauge.gauge!, color: '#38bdf8' } }, instanceId: 'g1' });
    const customBar = container.querySelector<HTMLElement>('.charts-gauge__bar span')!;
    expect(customBar.style.background.toLowerCase()).toMatch(/#38bdf8|rgb\(56, 189, 248\)/i);
  });

  it('formata gauge com unidade e casas decimais configuradas', async () => {
    vi.mocked(queryCharts).mockImplementation(async (request) =>
      responseFor(request, () => ({ points: [[Number(request.from), 1_234_560_000]], unit: 'bps', coverage: { percent: 100, bucketsWithData: 1, bucketsExpected: 1 } })),
    );
    const gauge: ChartPanelDefinition = {
      ...panel,
      id: 'g2',
      type: 'gauge',
      queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
      fieldConfig: { unit: 'Mbps', decimals: 1 },
      gauge: { max: 2_000_000_000 },
    };
    await renderPanel({ panel: gauge, instanceId: 'g2' });
    expect(container.querySelector('.charts-gauge__value')?.textContent).toBe('1.234,6 Mbps');
  });
});
