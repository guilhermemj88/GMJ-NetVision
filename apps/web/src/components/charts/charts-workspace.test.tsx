// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHART_METRICS, CHART_QUERY_LIMITS, type ChartQueryItem, type ChartQueryRequest, type ChartSeriesResult } from '@gmj/shared';
import type { UPlotChartProps } from './uplot-chart';

// uPlot desenha em canvas (indisponível no jsdom): o gráfico vira um marcador com o que receberia.
vi.mock('./uplot-chart', () => ({
  UPlotChart: (props: UPlotChartProps) =>
    createElement(
      'div',
      {
        'data-testid': 'plot',
        'data-series': props.model.series.map((series) => series.label).join('|'),
        'data-gaps': String(props.model.gaps.length),
        'data-nulls': String(props.model.data.slice(1).flat().filter((value) => value === null).length),
        'data-zeros': String(props.model.data.slice(1).flat().filter((value) => value === 0).length),
        'data-sync': props.syncKey,
      },
      createElement('button', { type: 'button', onClick: () => props.onZoom?.(props.fromMs + 3_600_000, props.fromMs + 7_200_000) }, 'simular arraste'),
    ),
}));

import { ChartsWorkspace } from './charts-workspace';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-13T12:00:00Z');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const hosts = [
  { value: 'cmdev1', text: 'PE-VTA-01', meta: { hostname: 'PE-VTA-01', site: 'VTA' } },
  { value: 'cmdev2', text: 'PE-VTA-02', meta: { hostname: 'PE-VTA-02', site: 'VTA' } },
];
const interfaces = [
  { value: 'cmif1', text: '100GE0/0/1', meta: { deviceId: 'cmdev1', hostname: 'PE-VTA-01' } },
  { value: 'cmif2', text: '100GE0/0/2', meta: { deviceId: 'cmdev1', hostname: 'PE-VTA-01' } },
];

function result(query: ChartQueryItem, from: number, to: number): ChartSeriesResult {
  const metric = CHART_METRICS.find((item) => item.id === query.metric)!;
  const id = Object.values(query.target)[0]!;
  const label = interfaces.find((item) => item.value === id)?.text ?? hosts.find((item) => item.value === id)?.text ?? id;
  const base: ChartSeriesResult = {
    refId: query.refId, metric: query.metric, status: 'OK', reason: null, message: null, unit: metric.unit, reducer: metric.defaultReducer,
    target: { kind: metric.entity, id, label, deviceId: 'cmdev1', hostname: 'PE-VTA-01', site: 'VTA' },
    source: 'RAW', bucketSeconds: 300, resolutionSeconds: 360, points: [], gaps: [], coverage: null, current: null, skipped: [], notes: [], cached: false,
  };
  if (metric.history === 'CURRENT_ONLY') {
    return { ...base, source: 'CURRENT', bucketSeconds: null, resolutionSeconds: null, current: query.metric === 'device.cpu.percent' ? { value: 37, at: new Date(NOW - 240_000).toISOString(), ageSeconds: 240 } : { value: 20123, at: new Date(NOW - 7_200_000).toISOString(), ageSeconds: 7200 } };
  }
  if (query.metric === 'device.ppp.online_history') return { ...base, status: 'UNAVAILABLE', reason: 'PPPOE_HISTORY_DISABLED', source: null };
  if (query.metric === 'device.uptime.seconds') return { ...base, status: 'NO_DATA', coverage: { percent: 0, bucketsWithData: 0, bucketsExpected: 10 }, gaps: [{ from: new Date(from).toISOString(), to: new Date(to).toISOString() }] };
  const gapFrom = from + (to - from) / 2;
  return {
    ...base,
    points: [[from, 1e9], [from + 300_000, 1.1e9], [gapFrom + 600_000, 1.2e9]],
    gaps: [{ from: new Date(from + 600_000).toISOString(), to: new Date(gapFrom + 600_000).toISOString() }],
    coverage: { percent: 52.5, bucketsWithData: 3, bucketsExpected: 288 },
  };
}

interface Server {
  catalogStatus: number;
  queryStatus: number;
  queries: ChartQueryRequest[];
}
let server: Server;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  if (url.pathname === '/api/charts/v1/catalog') {
    if (server.catalogStatus !== 200) return json(server.catalogStatus, { code: 'X', message: server.catalogStatus === 409 ? 'Esta instalação atende apenas a operadora IMPLANTAR' : 'negado' });
    return json(200, {
      operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), limits: CHART_QUERY_LIMITS,
      metrics: CHART_METRICS.map((metric) => ({ ...metric, available: metric.id !== 'device.ppp.online_history', reason: metric.id === 'device.ppp.online_history' ? 'PPPOE_HISTORY_DISABLED' : null, effectiveMaxRangeMs: metric.maxRangeMs })),
    });
  }
  if (url.pathname.startsWith('/api/charts/v1/variables/')) {
    const kind = url.pathname.split('/').pop();
    const options = kind === 'hosts' ? hosts : kind === 'interfaces' ? interfaces : kind === 'sites' ? [{ value: 'VTA', text: 'VTA' }, { value: 'CTA', text: 'CTA' }] : [];
    return json(200, { operator: 'IMPLANTAR', kind, options, pagination: { limit: 200, offset: 0, returned: options.length, total: options.length, hasMore: false } });
  }
  if (url.pathname === '/api/charts/v1/query') {
    const body = JSON.parse(String(init?.body)) as ChartQueryRequest;
    server.queries.push(body);
    if (server.queryStatus !== 200) return json(server.queryStatus, { code: 'X', message: 'indisponível' });
    const from = Number(body.from);
    const to = Number(body.to);
    return json(200, { operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), from: new Date(from).toISOString(), to: new Date(to).toISOString(), maxDataPoints: body.maxDataPoints, results: body.queries.map((query) => result(query, from, to)) });
  }
  return json(404, { message: 'rota inesperada' });
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function render() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(ChartsWorkspace)));
  });
  await flush();
  await flush();
}

const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<T>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.trim().includes(text));

async function click(element: Element | null | undefined) {
  expect(element, 'elemento a clicar').toBeTruthy();
  await act(async () => {
    (element as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
  await flush();
}

async function pick(variable: string, ...options: string[]) {
  await click($(`button[aria-labelledby="var-${variable}"]`));
  for (const option of options) await click(byText('[role="option"]', option));
  if (variable === 'interface' || variable === 'bgpPeer') await click($(`button[aria-labelledby="var-${variable}"]`));
}

async function selectValue(select: HTMLSelectElement | null, value: string) {
  expect(select).toBeTruthy();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(select, value);
    select!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
  await flush();
}

const panel = (id: string) => $(`[data-panel-id="${id}"]`)!;
const queriesFor = (metric: string) => server.queries.filter((body) => body.queries.some((query) => query.metric === metric));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('fetch', fetchMock);
  server = { catalogStatus: 200, queryStatus: 200, queries: [] };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  fetchMock.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ChartsWorkspace (F3a)', () => {
  it('lista os templates somente leitura e abre o primeiro pedindo as variáveis', async () => {
    await render();
    expect($$('.charts-dashboards button').map((button) => button.querySelector('strong')?.textContent)).toEqual([
      'Interface — visão geral',
      'Equipamento — saúde',
      'BGP — sessões',
    ]);
    expect($('.charts-toolbar__title')?.textContent).toContain('somente leitura');
    expect($$('.charts-panel')).toHaveLength(4);
    expect(panel('trafego').textContent).toContain('Selecione interface');
    // Nenhuma consulta de série sem alvo escolhido.
    expect(server.queries).toHaveLength(0);
    expect($('.charts-availability summary')?.textContent).toContain('1 métricas indisponíveis');
  });

  it('seleção de equipamento e várias interfaces consulta cada painel com a repetição por interface', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    expect($('button[aria-labelledby="var-interface"]')?.hasAttribute('disabled')).toBe(false);
    await pick('interface', '100GE0/0/1', '100GE0/0/2');

    // Uma rodada por mudança de seleção (1ª interface, depois a 2ª): a última reflete a seleção final.
    expect(server.queries).toHaveLength(8);
    const traffic = queriesFor('interface.traffic.rx_bps').at(-1)!;
    expect(traffic.queries.map((query) => [query.refId, query.target.interfaceId])).toEqual([
      ['RX_1', 'cmif1'], ['RX_2', 'cmif2'], ['TX_1', 'cmif1'], ['TX_2', 'cmif2'],
    ]);
    expect(traffic.to as number - (traffic.from as number)).toBe(86_400_000);
    expect(traffic.maxDataPoints).toBeLessThanOrEqual(1000);
    const plot = panel('trafego').querySelector('[data-testid="plot"]')!;
    expect(plot.getAttribute('data-series')).toBe('RX 100GE0/0/1|RX 100GE0/0/2|TX 100GE0/0/1|TX 100GE0/0/2');
    // Cursor sincronizado entre os painéis do mesmo dashboard.
    expect(new Set($$('[data-testid="plot"]').map((element) => element.getAttribute('data-sync')))).toEqual(new Set(['charts-interface-visao-geral']));
  });

  it('mostra lacunas reais sem preenchê-las, com resolução e cobertura', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    const plot = panel('trafego').querySelector('[data-testid="plot"]')!;
    expect(Number(plot.getAttribute('data-nulls'))).toBeGreaterThan(0);
    expect(plot.getAttribute('data-zeros')).toBe('0');
    expect(plot.getAttribute('data-gaps')).toBe('1');
    const quality = panel('trafego').querySelector('.charts-quality')!.textContent!;
    expect(quality).toContain('Resolução');
    expect(quality).toContain('6min');
    expect(quality).toContain('52,5%');
    expect(quality).toContain('amostras originais');
  });

  it('troca de período relativo refaz as consultas com a nova janela', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    const before = server.queries.length;
    await click(byText('.charts-time button', 'Últimos 24 h'));
    await click(byText('.charts-time__presets button', '7 dias'));
    expect($('.charts-time > button')?.textContent).toContain('Últimos 7 dias');
    const after = server.queries.slice(before);
    expect(after).toHaveLength(4);
    expect(after.every((body) => (body.to as number) - (body.from as number) === 7 * 86_400_000)).toBe(true);
  });

  it('período absoluto inválido é recusado antes de consultar', async () => {
    await render();
    await click($('.charts-time > button'));
    const [fromInput, toInput] = $$<HTMLInputElement>('.charts-time__absolute input');
    const setInput = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await setInput(fromInput!, '2026-12-13T10:00');
    await setInput(toInput!, '2026-12-13T10:05');
    await click(byText('.charts-time__absolute button', 'Aplicar'));
    expect($('.charts-time__error')?.textContent).toContain('15 minutos');
  });

  it('arraste no gráfico aplica período absoluto e "Voltar" restaura o anterior', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    const back = byText('.charts-toolbar__actions button', 'Voltar') as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    await click(panel('trafego').querySelector('[data-testid="plot"] button'));
    expect($('.charts-time > button')?.textContent).toContain('→');
    const zoomed = server.queries[server.queries.length - 1]!;
    expect((zoomed.to as number) - (zoomed.from as number)).toBe(3_600_000);
    expect(back.disabled).toBe(false);
    await click(back);
    expect($('.charts-time > button')?.textContent).toContain('Últimos 24 h');
  });

  it('valores atuais (CPU, PPPoE) não viram histórico; ausência de histórico e sem dados são explícitos', async () => {
    await render();
    await click(byText('.charts-dashboards button', 'Equipamento — saúde'));
    await pick('device', 'PE-VTA-01');
    const cpu = panel('cpu');
    expect(cpu.querySelector('.charts-stat__value')?.textContent).toBe('37%');
    expect(cpu.textContent).toContain('sem histórico');
    expect(cpu.textContent).toContain('há 4min');
    expect(cpu.querySelector('[data-testid="plot"]')).toBeNull();
    expect(cpu.textContent).not.toContain('desatualizado');
    expect(panel('ppp-atual').querySelector('.charts-stat__value')?.textContent).toBe('20.123 sessões');
    // Leitura de 2 h atrás: exibida, mas marcada como desatualizada.
    expect(panel('ppp-atual').querySelector('.charts-stat__meta.is-stale')?.textContent).toContain('há 2h 0min · desatualizado');
    expect(panel('ppp-historico').textContent).toContain('Histórico PPPoE desabilitado');
    expect(panel('ppp-historico').querySelector('[data-testid="plot"]')).toBeNull();
    expect(panel('uptime').textContent).toContain('Sem dados coletados no período.');
    // Nenhuma consulta histórica de CPU foi feita: o painel stat só pede o valor atual.
    expect(queriesFor('device.cpu.percent').every((body) => body.queries.every((query) => query.metric !== 'device.uptime.seconds'))).toBe(true);
  });

  it.each([
    [401, 'Sessão expirada'],
    [403, 'Sem permissão'],
    [409, 'Esta instalação atende apenas a operadora IMPLANTAR'],
  ])('HTTP %i no catálogo bloqueia a aba sem consultar séries', async (status, text) => {
    server.catalogStatus = status;
    await render();
    expect($('.charts-blocking')?.textContent).toContain(text);
    expect($('.charts-blocking')?.getAttribute('data-status')).toBe(String(status));
    expect($$('.charts-panel')).toHaveLength(0);
    expect(server.queries).toHaveLength(0);
  });

  it('HTTP 503 na consulta aparece no painel sem derrubar a aba', async () => {
    server.queryStatus = 503;
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    // 503 pode ser transitório: uma nova tentativa antes de exibir o erro.
    await flush(5_000);
    await flush();
    const alert = panel('trafego').querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('Serviço indisponível');
    expect(alert.getAttribute('data-status')).toBe('503');
    expect($$('.charts-panel')).toHaveLength(4);
    expect(queriesFor('interface.traffic.rx_bps')).toHaveLength(2);
  });

  it('atualização automática repete as consultas no intervalo e pausa em período absoluto', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    await selectValue($<HTMLSelectElement>('select[aria-label="Atualização automática"]'), '30s');
    const before = server.queries.length;
    await flush(30_500);
    await flush();
    expect(server.queries.length - before).toBe(4);
    // A janela relativa avança junto com o relógio.
    const latest = server.queries[server.queries.length - 1]!;
    expect(latest.to as number).toBeGreaterThan(NOW);

    await click(panel('trafego').querySelector('[data-testid="plot"] button'));
    expect($('.charts-main')?.textContent).toContain('Atualização automática pausada');
    const paused = server.queries.length;
    await flush(120_000);
    expect(server.queries.length).toBe(paused);
  });

  it('trocar o POP limpa equipamento e interfaces dependentes', async () => {
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1');
    expect(panel('trafego').querySelector('[data-testid="plot"]')).toBeTruthy();
    await pick('site', 'CTA');
    expect($('button[aria-labelledby="var-device"]')?.textContent).toContain('Selecionar');
    expect($('button[aria-labelledby="var-interface"]')?.hasAttribute('disabled')).toBe(true);
    expect(panel('trafego').textContent).toContain('Selecione interface');
  });

  it('carrega dashboard com vários painéis e mantém a posição da grade de 24 colunas', async () => {
    await render();
    const styles = $$<HTMLElement>('.charts-panel').map((element) => [element.dataset.panelId, element.style.getPropertyValue('--panel-x'), element.style.getPropertyValue('--panel-w')]);
    expect(styles).toEqual([
      ['trafego', '1', '24'],
      ['utilizacao', '1', '12'],
      ['erros-descartes', '13', '12'],
      ['optica', '1', '24'],
    ]);
    // Seletor compacto para telas estreitas.
    expect($('.charts-sidebar__select select')).toBeTruthy();
  });
});
