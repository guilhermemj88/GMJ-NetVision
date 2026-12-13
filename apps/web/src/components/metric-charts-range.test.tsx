// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterfaceHistoryRange, NetworkInterface } from '@gmj/shared';

vi.mock('@/lib/api', () => ({ getHistory: vi.fn(), getHistoryRange: vi.fn() }));

import { getHistory, getHistoryRange } from '@/lib/api';
import { toLocalInputValue } from '@/lib/history-range';
import { MetricCharts } from './metric-charts';
import { HistoryRangeTooltip } from './history-range-view';

const HOUR = 3_600_000;
const NETWORK_INTERFACE = {
  id: 'if-1',
  deviceId: 'dev-1',
  name: '100GE0/0/2',
  rxBps: 0,
  txBps: 0,
  telemetryUpdatedAt: '2026-10-08T00:39:58.000Z',
} as unknown as NetworkInterface;

const response = (overrides: Partial<InterfaceHistoryRange> = {}): InterfaceHistoryRange => ({
  source: 'HOURLY',
  bucketSeconds: 7200,
  from: '2026-10-01T00:00:00.000Z',
  to: '2026-10-02T00:00:00.000Z',
  requestedFrom: '2026-10-01T00:00:00.000Z',
  requestedTo: '2026-10-02T00:00:00.000Z',
  availableFrom: '2026-08-16T00:00:00.000Z',
  skipped: [],
  points: [
    { timestamp: '2026-10-01T00:00:00.000Z', rxBps: 2_000_000_000, txBps: 1_000_000_000, rxBpsMin: 1, rxBpsMax: 3_000_000_000, txBpsMin: 1, txBpsMax: 2, sampleCount: 18, hoursWithData: 2, rxErrors: 0, txErrors: 0, rxDiscards: 0, txDiscards: 0 },
    { timestamp: '2026-10-01T12:00:00.000Z', rxBps: 1_000_000_000, txBps: 1_000_000_000, sampleCount: 18, hoursWithData: 2, rxErrors: 1, txErrors: 0, rxDiscards: 0, txDiscards: 0 },
  ],
  ...overrides,
});

describe('gráfico da interface — períodos longos e personalizado', () => {
  let container: HTMLDivElement;
  let root: Root;

  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
  };
  const button = (label: string) => {
    const found = [...container.querySelectorAll('button')].find((item) => item.textContent === label);
    if (!found) throw new Error(`botão ${label} não encontrado`);
    return found;
  };
  const click = async (label: string) => {
    await act(async () => button(label).click());
    await flush();
  };
  const type = async (name: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const text = () => container.textContent ?? '';

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as typeof globalThis & { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    vi.mocked(getHistory).mockResolvedValue([]);
    vi.mocked(getHistoryRange).mockResolvedValue(response());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MetricCharts networkInterface={NETWORK_INTERFACE} />
        </QueryClientProvider>,
      );
    });
    await flush();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('mantém 15m–7d e acrescenta 30d, 90d, 180d, 1 ano e Personalizado', () => {
    const labels = [...container.querySelectorAll('.period-picker button')].map((item) => item.textContent);
    expect(labels).toEqual(['15m', '1h', '6h', '24h', '7d', '30d', '90d', '180d', '1 ano', 'Personalizado']);
    expect(button('1h').getAttribute('aria-pressed')).toBe('true');
  });

  it('até 7 dias continua na rota de sempre, sem usar a rota por intervalo', async () => {
    for (const period of ['15m', '6h', '24h', '7d']) await click(period);
    expect(vi.mocked(getHistory).mock.calls.map((call) => call[1])).toEqual(['1h', '15m', '6h', '24h', '7d']);
    expect(getHistoryRange).not.toHaveBeenCalled();
  });

  it('período longo consulta a rota por intervalo e mostra cobertura, trechos sem dados e os contadores', async () => {
    await click('30d');
    expect(getHistoryRange).toHaveBeenCalledWith('if-1', { period: '30d' });
    expect(vi.mocked(getHistory)).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Agrupado em intervalos de 2 h');
    expect(text()).toContain('16% das horas com dados (4 de 24)');
    expect(text()).toContain('Sem dados:');
    expect(text()).not.toContain('horas faltando'); // os dois intervalos com dado estão completos
    expect(text()).toContain('MÁXIMO · tracejado');
    expect(text()).toContain('Erros');
    expect(text()).toContain('Discards');
    await click('1 ano');
    expect(getHistoryRange).toHaveBeenLastCalledWith('if-1', { period: '365d' });
  });

  it('período fora do histórico mostra o aviso e nenhum gráfico vazio enganoso', async () => {
    vi.mocked(getHistoryRange).mockResolvedValue(response({ availableFrom: '2026-11-01T00:00:00.000Z', points: [] }));
    await click('90d');
    expect(text()).toContain('Período fora do histórico disponível');
    expect(text()).not.toContain('Agrupado em');
    expect(container.querySelector('.chart-block')).toBeNull();
  });

  it('erro da API aparece com opção de tentar novamente', async () => {
    vi.mocked(getHistoryRange).mockRejectedValue(new Error('Histórico de longo prazo não está habilitado para esta interface/ambiente'));
    await click('180d');
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('não está habilitado');
    vi.mocked(getHistoryRange).mockResolvedValue(response());
    await click('Tentar novamente');
    expect(text()).toContain('Agrupado em');
  });

  it('personalizado: só consulta depois de Aplicar, com as datas locais convertidas para ISO', async () => {
    await click('Personalizado');
    expect(getHistoryRange).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLInputElement>('input[name="history-from"]')!.value).not.toBe('');
    const from = new Date(2026, 8, 1, 8, 0).getTime();
    const to = new Date(2026, 8, 15, 18, 30).getTime();
    await type('history-from', toLocalInputValue(from));
    await type('history-to', toLocalInputValue(to));
    await click('Aplicar');
    expect(getHistoryRange).toHaveBeenCalledWith('if-1', { from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  });

  it('personalizado inválido mostra o motivo e não consulta', async () => {
    await click('Personalizado');
    const now = Date.now();
    await type('history-from', toLocalInputValue(now - HOUR));
    await type('history-to', toLocalInputValue(now - 2 * HOUR));
    await click('Aplicar');
    expect(text()).toContain('A data final precisa ser posterior à data inicial.');
    await type('history-from', toLocalInputValue(now - 400 * 24 * HOUR));
    await type('history-to', toLocalInputValue(now));
    await click('Aplicar');
    expect(text()).toContain('O período máximo é de 366 dias.');
    await type('history-from', '');
    await click('Aplicar');
    expect(text()).toContain('Informe data e hora inicial e final válidas.');
    expect(getHistoryRange).not.toHaveBeenCalled();
  });

  it('personalizado dentro de 7 dias usa o gráfico original (amostras)', async () => {
    vi.mocked(getHistoryRange).mockResolvedValue(
      response({
        source: 'RAW',
        bucketSeconds: 900,
        points: [{ timestamp: '2026-10-01T00:00:00.000Z', rxBps: 1_000_000, txBps: 2_000_000, rxErrors: 0, txErrors: 0, rxDiscards: 0, txDiscards: 0 }],
      }),
    );
    await click('Personalizado');
    await type('history-from', toLocalInputValue(Date.now() - 24 * HOUR));
    await type('history-to', toLocalInputValue(Date.now()));
    await click('Aplicar');
    expect(text()).toContain('HISTÓRICO · última amostra');
    expect(text()).toContain('PICO · marcador isolado');
    expect(text()).not.toContain('Agrupado em');
  });

  it('voltar a um período curto fecha o formulário', async () => {
    await click('Personalizado');
    expect(container.querySelector('form.history-custom')).not.toBeNull();
    await click('1h');
    expect(container.querySelector('form.history-custom')).toBeNull();
    expect(button('1h').getAttribute('aria-pressed')).toBe('true');
  });
});

describe('dica do histórico por intervalo', () => {
  const row = {
    x: 0,
    timestamp: '2026-10-01T00:00:00.000Z',
    until: '2026-10-01T02:00:00.000Z',
    gap: false,
    beforeHistory: false,
    expectedHours: 2,
    rxGbps: 1,
    txGbps: 1,
    rxMaxGbps: 1,
    txMaxGbps: 1,
    rxMinGbps: 1,
    txMinGbps: 1,
    rxErrors: 0,
    txErrors: 0,
    rxDiscards: 0,
    txDiscards: 0,
    point: response().points[0]!,
  };

  it('mostra média, mínimo, máximo e contagem', () => {
    const html = renderToStaticMarkup(<HistoryRangeTooltip active payload={[{ payload: row }]} />);
    for (const label of ['RX média', 'RX mín.', 'RX máx.', 'TX média', 'TX mín.', 'TX máx.', '18 amostras', '2 de 2 h com dados']) expect(html).toContain(label);
  });

  it('diz claramente quando não há dados', () => {
    const gap = { ...row, gap: true, point: null };
    expect(renderToStaticMarkup(<HistoryRangeTooltip active payload={[{ payload: gap }]} />)).toContain('Sem dados neste intervalo');
    expect(renderToStaticMarkup(<HistoryRangeTooltip active payload={[{ payload: { ...gap, beforeHistory: true } }]} />)).toContain('Antes do início do histórico');
    expect(renderToStaticMarkup(<HistoryRangeTooltip active={false} payload={[{ payload: gap }]} />)).toBe('');
  });
});
