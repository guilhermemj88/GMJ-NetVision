// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHART_METRICS, createBlankChartDashboard, type ChartPanelDefinition } from '@gmj/shared';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }),
  });
});

const api = vi.hoisted(() => ({ fetchChartVariables: vi.fn() }));
vi.mock('@/lib/charts-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/charts-api')>();
  return { ...actual, fetchChartVariables: api.fetchChartVariables };
});

import { PanelSettings, defaultQueryFor, ENTITY_TARGET, metricsForPanelType } from './chart-editor-inspector';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const virtualRx = CHART_METRICS.find((metric) => metric.id === 'virtual_interface.traffic.rx_bps')!;

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  api.fetchChartVariables.mockReset();
  api.fetchChartVariables.mockImplementation(async (kind: string, params: { ids?: string[]; q?: string }) => {
    if (kind !== 'virtual-interfaces') return { operator: 'IMPLANTAR', kind, options: [], pagination: { limit: 50, offset: 0, returned: 0, total: 0, hasMore: false } };
    const options = [
      { value: 'vif-1', text: 'SEABORN-TOTAL', meta: { description: 'Soma SEABORN', state: 'READY', fresh: true, cadenceSeconds: 300 } },
      { value: 'vif-2', text: 'TUDDO-TOTAL', meta: { description: 'Soma TUDDO', state: 'STALE', fresh: false, cadenceSeconds: 300 } },
    ].filter((option) => !params.q || option.text.toLowerCase().includes(params.q.toLowerCase()) || option.meta.description.toLowerCase().includes(params.q.toLowerCase()));
    return {
      operator: 'IMPLANTAR',
      kind,
      options: params.ids?.length ? options.filter((option) => params.ids!.includes(option.value)) : options,
      pagination: { limit: 50, offset: 0, returned: options.length, total: options.length, hasMore: false },
    };
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

describe('Editor GRÁFICOS — interfaces virtuais', () => {
  it('inclui as métricas virtuais para série/gauge e não cria variável de dashboard', () => {
    expect(metricsForPanelType('timeseries').map((metric) => metric.id)).toEqual(
      expect.arrayContaining(['virtual_interface.traffic.rx_bps', 'virtual_interface.traffic.tx_bps']),
    );
    expect(metricsForPanelType('gauge').map((metric) => metric.id)).toEqual(
      expect.arrayContaining(['virtual_interface.traffic.rx_bps', 'virtual_interface.traffic.tx_bps']),
    );
    expect(metricsForPanelType('stat').map((metric) => metric.id)).not.toContain('virtual_interface.traffic.rx_bps');
    expect(ENTITY_TARGET.VIRTUAL_INTERFACE).toEqual({ key: 'virtualInterfaceId', variable: null, label: 'interface virtual' });
    expect(defaultQueryFor(virtualRx, 'A')).toEqual({
      refId: 'A',
      metric: 'virtual_interface.traffic.rx_bps',
      target: { virtualInterfaceId: '' },
    });
  });

  it('mostra o seletor pesquisável de interface virtual e resolve o rótulo pelo ID', async () => {
    const draft = createBlankChartDashboard('Teste', 'rascunho');
    const panel: ChartPanelDefinition = {
      id: 'p-virtual',
      type: 'timeseries',
      title: 'Tráfego SEABORN',
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' }, legend: 'SEABORN RX' }],
    };
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PanelSettings, {
            draft,
            panel,
            catalog: [],
            apply: vi.fn(),
            applyMany: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    const input = Array.from(container.querySelectorAll('input')).find((item) => item.getAttribute('aria-label') === 'Interface virtual fixa') as HTMLInputElement | undefined;
    expect(input).toBeTruthy();
    expect(input!.value).toBe('SEABORN-TOTAL');
    expect(api.fetchChartVariables).toHaveBeenCalledWith('virtual-interfaces', expect.objectContaining({ limit: 50 }), expect.anything());
    // Nenhuma variável de dashboard é oferecida para interfaces virtuais.
    expect(container.textContent).not.toContain('Variável $virtual');
    expect(container.textContent).not.toContain('Variável $interface');
  });

  it('mantém o seletor de interface virtual sem dados quando a API informa indisponibilidade', async () => {
    api.fetchChartVariables.mockRejectedValue(new Error('unavailable'));
    const draft = createBlankChartDashboard('Teste', 'rascunho');
    const panel: ChartPanelDefinition = {
      id: 'p-virtual',
      type: 'timeseries',
      title: 'Tráfego',
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: '' } }],
    };
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PanelSettings, { draft, panel, catalog: [], apply: vi.fn(), applyMany: vi.fn() }),
        ),
      );
    });
    await flush();
    const input = Array.from(container.querySelectorAll('input')).find((item) => item.getAttribute('aria-label') === 'Interface virtual fixa') as HTMLInputElement | undefined;
    expect(input).toBeTruthy();
    expect(input!.value).toBe('');
  });
});
