// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHART_METRICS, CHART_QUERY_LIMITS, type ChartQueryRequest } from '@gmj/shared';
import { createQueryGate } from '@/lib/charts-query-gate';

vi.mock('./uplot-chart', () => ({ UPlotChart: () => createElement('div', { 'data-testid': 'plot' }) }));

import { ChartsWorkspace } from './charts-workspace';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-13T12:00:00Z');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const COUNT = 40;
const interfaces = Array.from({ length: COUNT }, (_, index) => ({
  value: `cmif${index + 1}`,
  text: `100GE0/0/${index + 1} (ENLACE ${index + 1})`,
  meta: { deviceId: 'cmdev1', hostname: 'BHE-VTA' },
}));

let queries: ChartQueryRequest[] = [];
let inFlight = 0;
let peak = 0;
/** Pedidos de série presos até o teste os libertar (para medir a concorrência). */
let held: Array<() => void> = [];
let hold = false;

/** Série vazia mas com o alvo identificado, como a API devolve. */
function series(query: ChartQueryRequest['queries'][number]) {
  const metric = CHART_METRICS.find((item) => item.id === query.metric)!;
  const id = String(Object.values(query.target)[0]);
  return {
    refId: query.refId, metric: query.metric, status: 'OK', reason: null, message: null, unit: metric.unit, reducer: metric.defaultReducer,
    target: { kind: metric.entity, id, label: `BHE-VTA · ${id}`, deviceId: 'cmdev1', hostname: 'BHE-VTA', site: 'VTA' },
    source: 'RAW', bucketSeconds: 300, resolutionSeconds: 360, points: [], gaps: [], coverage: null, current: null, skipped: [], notes: [], cached: false,
  };
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  if (url.pathname === '/api/charts/v1/catalog') {
    return json(200, { operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), limits: CHART_QUERY_LIMITS, metrics: CHART_METRICS.map((metric) => ({ ...metric, available: true, reason: null, effectiveMaxRangeMs: metric.maxRangeMs })) });
  }
  if (url.pathname.startsWith('/api/charts/v1/variables/')) {
    const kind = url.pathname.split('/').pop();
    const options = kind === 'hosts' ? [{ value: 'cmdev1', text: 'BHE-VTA', meta: { hostname: 'BHE-VTA' } }] : kind === 'interfaces' ? interfaces : [];
    return json(200, { operator: 'IMPLANTAR', kind, options, pagination: { limit: 200, offset: 0, returned: options.length, total: options.length, hasMore: false } });
  }
  if (url.pathname === '/api/charts/v1/query') {
    const body = JSON.parse(String(init?.body)) as ChartQueryRequest;
    queries.push(body);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    if (hold) await new Promise<void>((resolve) => held.push(resolve));
    inFlight -= 1;
    return json(200, { operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), from: new Date(Number(body.from)).toISOString(), to: new Date(Number(body.to)).toISOString(), maxDataPoints: body.maxDataPoints, results: body.queries.map(series) });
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
const labelled = (label: string) => $<HTMLButtonElement>(`button[aria-label="${label}"]`);
const panelIds = () => $$('.charts-panel').map((element) => element.dataset.panelId!);

async function click(element: Element | null | undefined) {
  expect(element, 'elemento a clicar').toBeTruthy();
  await act(async () => {
    (element as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
  await flush();
}

const option = (text: string) => $$('[role="option"]').find((element) => element.querySelector('span')?.textContent === text);
const toggle = () => $('button[aria-labelledby="var-interface"]');
const action = (text: string) => byText('.charts-selection-actions button', text);
const listbox = () => $('[role="listbox"][aria-label="Interfaces"]');

async function chooseDevice() {
  await click($('button[aria-labelledby="var-device"]'));
  await click(byText('[role="option"]', 'BHE-VTA'));
}

async function choose(...numbers: number[]) {
  await click(toggle());
  for (const number of numbers) await click(option(`100GE0/0/${number} (ENLACE ${number})`));
  await click(action('Aplicar seleção'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('fetch', fetchMock);
  queries = [];
  inFlight = 0;
  peak = 0;
  held = [];
  hold = false;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  held.splice(0).forEach((release) => release());
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  fetchMock.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('seletores com confirmação', () => {
  it('nada é aplicado antes de «Aplicar seleção»; aplicar fecha o menu e mostra a quantidade', async () => {
    await render();
    await chooseDevice();
    await click(toggle());
    await click(option('100GE0/0/1 (ENLACE 1)'));
    await click(option('100GE0/0/2 (ENLACE 2)'));
    expect($('.charts-variable__popover')?.textContent).toContain('2 selecionada(s) · máximo 64');
    expect(queries).toHaveLength(0);
    await click(action('Aplicar seleção'));
    expect(listbox()).toBeNull();
    expect(toggle()?.textContent).toContain('2 selecionadas');
    expect(queries.length).toBeGreaterThan(0);
  });

  it.each(['Cancelar', 'clique fora', 'Esc'])('%s fecha o menu e conserva a seleção anterior', async (how) => {
    await render();
    await chooseDevice();
    await choose(1);
    const before = queries.length;
    await click(toggle());
    await click(option('100GE0/0/2 (ENLACE 2)'));
    await act(async () => {
      if (how === 'Cancelar') (action('Cancelar') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
      else if (how === 'clique fora') document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(listbox()).toBeNull();
    expect(toggle()?.textContent).toContain('100GE0/0/1 (ENLACE 1)');
    expect(queries).toHaveLength(before);
    await click(toggle());
    expect(option('100GE0/0/2 (ENLACE 2)')?.getAttribute('aria-selected')).toBe('false');
  });

  it('«Limpar» só esvazia o rascunho; «Marcar listadas» marca tudo o que a busca mostra', async () => {
    await render();
    await chooseDevice();
    await choose(1);
    await click(toggle());
    await click(action('Limpar'));
    expect($('.charts-variable__popover')?.textContent).toContain('0 selecionada(s)');
    expect(toggle()?.textContent).toContain('100GE0/0/1');
    await click(action('Marcar listadas'));
    expect($('.charts-variable__popover')?.textContent).toContain(`${COUNT} selecionada(s)`);
  });

  it('o seletor de período e o de equipamento também fecham com Esc', async () => {
    await render();
    for (const open of ['.charts-time > button', 'button[aria-labelledby="var-device"]']) {
      await click($(open));
      expect($(open)?.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect($(open)?.getAttribute('aria-expanded')).toBe('false');
    }
  });
});

describe('muitas interfaces', () => {
  it('cria um painel por interface e métrica sem passar de 3 consultas simultâneas', async () => {
    await render();
    await chooseDevice();
    hold = true;
    await click(toggle());
    await click(action('Marcar listadas'));
    await click(action('Aplicar seleção'));
    expect($$('.charts-panel')).toHaveLength(COUNT * 5);
    expect(queries).toHaveLength(3);
    // Liberta em rodadas: a fila anda, e nunca há mais de 3 em voo.
    for (let round = 0; round < 5; round += 1) {
      held.splice(0).forEach((release) => release());
      await flush();
      await flush();
    }
    expect(queries.length).toBeGreaterThan(3);
    expect(peak).toBe(3);
  });

  it('só consulta os painéis que entram na tela', async () => {
    const observed: Array<{ element: Element; callback: IntersectionObserverCallback }> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) { observed.push({ element, callback: this.callback }); }
      disconnect() {}
    });
    await render();
    await chooseDevice();
    await click(toggle());
    await click(action('Marcar listadas'));
    await click(action('Aplicar seleção'));
    expect(queries).toHaveLength(0);
    expect($$('[aria-label="Carrega ao aparecer na tela"]').length).toBe(COUNT * 5);
    const cards = $$('.charts-panel');
    await act(async () => {
      for (const card of cards.slice(0, 4)) {
        const entry = observed.find((item) => item.element === card)!;
        entry.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      }
    });
    await flush();
    await flush();
    expect(queries).toHaveLength(4);
  });

  it('a seleção passa dos 8 do modo comparar; comparar usa as 8 primeiras', async () => {
    await render();
    await chooseDevice();
    await choose(...Array.from({ length: 10 }, (_, index) => index + 1));
    expect($$('.charts-panel')).toHaveLength(50);
    await click(byText('.charts-segmented button', 'Comparar'));
    expect($$('.charts-panel')).toHaveLength(4);
    const last = queries.at(-1)!;
    expect(new Set(last.queries.map((query) => query.target.interfaceId)).size).toBe(8);
  });
});

describe('montagem temporária', () => {
  const traffic = (n: number) => `trafego|interface.traffic|cmif${n}`;

  async function onlyTraffic(...numbers: number[]) {
    await render();
    await chooseDevice();
    await choose(...numbers);
    await click(byText('.charts-metric-picker button', 'Métricas'));
    await click(byText('.charts-selection-actions button', 'Limpar'));
    await click(byText('.charts-check', 'Tráfego RX / TX')?.querySelector('input'));
    await click(byText('.charts-selection-actions button', 'Aplicar seleção'));
  }

  it('o seletor de métricas reduz os painéis e identifica equipamento, interface, descrição e unidade', async () => {
    await onlyTraffic(1, 2);
    expect(panelIds()).toEqual([traffic(1), traffic(2)]);
    expect($('.charts-panel__identity')?.textContent).toBe('BHE-VTA · 100GE0/0/1 · ENLACE 1 · bps');
  });

  it('comparar com métricas escondidas empilha os painéis, sem buracos na grade', async () => {
    await onlyTraffic(1, 2);
    await click(byText('.charts-segmented button', 'Comparar'));
    expect($$('.charts-panel')).toHaveLength(1);
    expect($('.charts-grid')?.className).toContain('charts-grid--flow');
    expect($('.charts-panel')?.style.getPropertyValue('--panel-span')).toBe('24');
    // Duas interfaces sobrepostas: o cabeçalho não pode dizer que o painel é de uma delas.
    expect($('.charts-panel__identity')?.textContent).toBe('bps');
  });

  it('remove, duplica, reordena e restaura painéis sem gravar nada', async () => {
    await onlyTraffic(1, 2, 3);
    await click(labelled('Mover para depois: Tráfego RX / TX — 100GE0/0/1'));
    expect(panelIds()).toEqual([traffic(2), traffic(1), traffic(3)]);
    await click(labelled('Remover painel: Tráfego RX / TX — 100GE0/0/2'));
    expect(panelIds()).toEqual([traffic(1), traffic(3)]);
    const before = queries.length;
    await click(labelled('Duplicar painel: Tráfego RX / TX — 100GE0/0/3'));
    expect(panelIds()).toEqual([traffic(1), traffic(3), `${traffic(3)}~1`]);
    // A cópia reaproveita a consulta já feita.
    expect(queries).toHaveLength(before);
    await click(byText('.charts-builder button', 'Restaurar painéis'));
    expect(panelIds()).toEqual([traffic(1), traffic(2), traffic(3)]);
    // A lista de dashboards guardados é lida; nada é escrito sem o utilizador confirmar no editor.
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/dashboards') && ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET')).toEqual([]);
  });

  it('arrastar um painel sobre outro troca a posição; colunas mudam a largura', async () => {
    await onlyTraffic(1, 2, 3);
    const cards = () => $$<HTMLElement>('.charts-panel');
    await act(async () => {
      cards()[2]!.querySelector('.charts-panel__grip')!.dispatchEvent(new Event('dragstart', { bubbles: true }));
      cards()[0]!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });
    expect(panelIds()).toEqual([traffic(3), traffic(1), traffic(2)]);
    const select = $<HTMLSelectElement>('select[aria-label="Colunas"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '3');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(cards()[0]!.style.getPropertyValue('--panel-span')).toBe('8');
  });
});

describe('fila de consultas', () => {
  it('respeita o limite e descarta quem é cancelado na espera', async () => {
    const gate = createQueryGate(1);
    let release!: () => void;
    const first = gate.run(() => new Promise<string>((resolve) => { release = () => resolve('a'); }));
    const controller = new AbortController();
    const work = vi.fn(async () => 'b');
    const second = gate.run(work, controller.signal);
    expect(gate.stats()).toEqual({ active: 1, waiting: 1 });
    controller.abort();
    await expect(second).rejects.toThrow('Consulta cancelada');
    release();
    await expect(first).resolves.toBe('a');
    expect(work).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(gate.stats()).toEqual({ active: 0, waiting: 0 }));
  });
});
