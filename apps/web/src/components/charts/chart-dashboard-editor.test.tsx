// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_DASHBOARD_TEMPLATES,
  CHART_METRICS,
  CHART_QUERY_LIMITS,
  createBlankChartDashboard,
  exportChartDashboard,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardRecord,
  type ChartQueryRequest,
} from '@gmj/shared';
import type { UPlotChartProps } from './uplot-chart';

vi.mock('./uplot-chart', () => ({ UPlotChart: (props: UPlotChartProps) => createElement('div', { 'data-testid': 'plot', 'data-series': props.model.series.length }) }));
const auth = vi.hoisted(() => ({ user: { id: 'u-op', role: 'OPERATOR', name: 'Operador' } as { id: string; role: string; name: string } }));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ user: auth.user, loading: false }) }));

import { ChartsWorkspace } from './charts-workspace';
import { describeIssuePath } from './chart-dashboard-editor';
import { pointerDeltaToGrid } from './chart-editor-canvas';
import { ensureVariables, metricsForPanelType } from './chart-editor-inspector';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-13T12:00:00Z');
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Server {
  records: ChartDashboardRecord[];
  conflictOnPut: boolean;
  listStatus: number;
  /** Segunda interface na lista de opções (testes de montagem a partir da tela). */
  twoInterfaces?: boolean;
  calls: Array<{ method: string; path: string; body: unknown }>;
  queries: ChartQueryRequest[];
}
let server: Server;

function makeRecord(input: { id: string; title: string; visibility: 'PRIVATE' | 'SHARED'; ownerId: string | null; ownerName?: string; definition: ChartDashboardDefinition; canEdit: boolean }): ChartDashboardRecord {
  const { readOnly: _readOnly, ...definition } = input.definition;
  return {
    id: input.id,
    uid: `${input.id}-uid`,
    title: input.title,
    description: null,
    visibility: input.visibility,
    owner: input.ownerId ? { id: input.ownerId, name: input.ownerName ?? 'Alguém' } : null,
    version: 1,
    panelCount: definition.panels.length,
    tags: [],
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    permissions: { canEdit: input.canEdit, canDelete: input.canEdit, canShare: input.canEdit && auth.user.role !== 'VIEWER' },
    definition: { ...definition, uid: `${input.id}-uid`, title: input.title },
  };
}

const summary = ({ definition: _definition, ...rest }: ChartDashboardRecord) => rest;

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  if (url.pathname.startsWith('/api/charts/v1/dashboards')) server.calls.push({ method, path: url.pathname + url.search, body });
  if (url.pathname === '/api/charts/v1/catalog') {
    return json(200, { operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), limits: CHART_QUERY_LIMITS, metrics: CHART_METRICS.map((metric) => ({ ...metric, available: metric.id !== 'device.ppp.online_history', reason: null, effectiveMaxRangeMs: metric.maxRangeMs })) });
  }
  if (url.pathname.startsWith('/api/charts/v1/variables/')) {
    const kind = url.pathname.split('/').pop();
    const options = kind === 'hosts' ? [{ value: 'cmdev1', text: 'PE-VTA-01' }] : kind === 'interfaces' ? [{ value: 'cmif1', text: '100GE0/0/1' }, ...(server.twoInterfaces ? [{ value: 'cmif2', text: '100GE0/0/2' }] : [])] : [];
    return json(200, { operator: 'IMPLANTAR', kind, options, pagination: { limit: 200, offset: 0, returned: options.length, total: options.length, hasMore: false } });
  }
  if (url.pathname === '/api/charts/v1/query') {
    const request = JSON.parse(String(init?.body)) as ChartQueryRequest;
    server.queries.push(request);
    return json(200, { operator: 'IMPLANTAR', generatedAt: new Date(NOW).toISOString(), from: new Date(Number(request.from)).toISOString(), to: new Date(Number(request.to)).toISOString(), maxDataPoints: request.maxDataPoints, results: [] });
  }
  if (url.pathname === '/api/charts/v1/dashboards' && method === 'GET') {
    if (server.listStatus !== 200) return json(server.listStatus, { message: 'fora' });
    return json(200, { operator: 'IMPLANTAR', dashboards: server.records.map(summary), limits: { maxPerOwner: 100, maxSharedPerOperator: 500, maxDefinitionBytes: 131072, maxImportBytes: 262144 }, capabilities: { canCreate: true, canShare: auth.user.role !== 'VIEWER' } });
  }
  if (url.pathname === '/api/charts/v1/dashboards' && method === 'POST') {
    const validation = validateChartDashboard({ ...body.definition, uid: 'novo-uid' });
    if (!validation.ok) return json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'Definição de dashboard inválida', issues: validation.issues });
    const record = makeRecord({ id: `d${server.records.length + 10}`, title: body.title, visibility: body.visibility, ownerId: auth.user.id, ownerName: auth.user.name, definition: validation.dashboard, canEdit: true });
    server.records.push(record);
    return json(201, record);
  }
  const match = /^\/api\/charts\/v1\/dashboards\/([^/]+)(\/duplicate)?$/.exec(url.pathname);
  const record = match ? server.records.find((item) => item.id === match[1]) : undefined;
  if (match && !record) return json(404, { code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'Dashboard não encontrado' });
  if (record && match?.[2] && method === 'POST') {
    const copy = makeRecord({ id: `d${server.records.length + 10}`, title: `${record.title} (cópia)`, visibility: 'PRIVATE', ownerId: auth.user.id, ownerName: auth.user.name, definition: record.definition, canEdit: true });
    server.records.push(copy);
    return json(201, copy);
  }
  if (record && method === 'GET') return json(200, record);
  if (record && method === 'PUT') {
    if (server.conflictOnPut || body.version !== record.version) return json(409, { code: 'CHARTS_DASHBOARD_VERSION_CONFLICT', message: 'O dashboard foi alterado por outra sessão.', currentVersion: record.version + 1 });
    const definition = body.definition ?? record.definition;
    const updated: ChartDashboardRecord = { ...record, title: body.title ?? record.title, visibility: body.visibility ?? record.visibility, version: record.version + 1, definition: { ...definition, title: body.title ?? record.title }, panelCount: definition.panels.length };
    server.records = server.records.map((item) => (item.id === record.id ? updated : item));
    return json(200, updated);
  }
  if (record && method === 'DELETE') {
    server.records = server.records.filter((item) => item.id !== record.id);
    return json(204, null);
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

async function render(props: Record<string, unknown> = {}) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(ChartsWorkspace, props)));
  });
  await flush(10);
}

const buttons = () => [...container.querySelectorAll('button')];
function button(text: string | RegExp, scope: ParentNode = container): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((item) => (typeof text === 'string' ? item.textContent?.trim() === text || item.getAttribute('aria-label') === text : text.test(item.textContent?.trim() ?? '') || text.test(item.getAttribute('aria-label') ?? '')));
  if (!found) throw new Error(`botão não encontrado: ${String(text)} — ${buttons().map((item) => item.textContent?.trim() || item.getAttribute('aria-label')).join(' | ')}`);
  return found as HTMLButtonElement;
}
async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush(10);
}
async function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
  await flush(10);
}
async function blur(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await flush(10);
}
function searchInput(label: string) {
  return container.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`)!;
}
async function searchOptions(label: string): Promise<string[]> {
  const input = searchInput(label);
  await act(async () => {
    input.focus();
  });
  await flush(10);
  const list = container.querySelector(`[role="listbox"][aria-label="Opções de ${label}"]`)!;
  return [...list.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim() ?? '');
}
async function chooseSearchOption(label: string, text: string) {
  await searchOptions(label);
  const list = container.querySelector(`[role="listbox"][aria-label="Opções de ${label}"]`)!;
  const option = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes(text));
  if (!option) throw new Error(`opção não encontrada em ${label}: ${text}`);
  await click(option);
}
async function pointer(element: Element, type: string, x: number, y: number) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  });
}
const editPanels = () => [...container.querySelectorAll<HTMLElement>('[data-edit-panel]')];
const gridOf = (id: string) => container.querySelector(`[data-edit-panel="${id}"]`)?.getAttribute('data-grid');
const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  auth.user = { id: 'u-op', role: 'OPERATOR', name: 'Operador' };
  server = {
    records: [
      makeRecord({ id: 'd1', title: 'Meus uplinks', visibility: 'PRIVATE', ownerId: 'u-op', ownerName: 'Operador', definition: CHART_DASHBOARD_TEMPLATES[0]!, canEdit: true }),
      makeRecord({ id: 'd2', title: 'NOC partilhado', visibility: 'SHARED', ownerId: 'u-admin', ownerName: 'Admin', definition: CHART_DASHBOARD_TEMPLATES[1]!, canEdit: false }),
    ],
    conflictOnPut: false,
    listStatus: 200,
    calls: [],
    queries: [],
  };
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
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
  vi.useRealTimers();
});

describe('lista de dashboards', () => {
  it('separa Meus, Partilhados e Templates; partilhado de outro dono é só leitura', async () => {
    await render();
    const sections = [...container.querySelectorAll('.charts-sidebar__section')].map((section) => section.getAttribute('aria-label'));
    expect(sections).toEqual(['Dashboards da operadora', 'Meus dashboards', 'Partilhados', 'Templates']);
    expect(container.querySelector('[aria-label="Meus dashboards"]')!.textContent).toContain('Meus uplinks');
    expect(container.querySelector('[aria-label="Partilhados"]')!.textContent).toContain('NOC partilhado');
    expect(container.querySelector('[aria-label="Partilhados"]')!.textContent).toContain('Admin');
    await click(button(/NOC partilhado/));
    expect(container.querySelector('.charts-toolbar__title')!.textContent).toContain('NOC partilhado');
    expect(() => button('Editar')).toThrow();
    expect(() => button('Eliminar')).toThrow();
    expect(button('Duplicar')).toBeTruthy();
    await click(button(/Meus uplinks/));
    expect(button('Editar')).toBeTruthy();
    expect(button('Eliminar')).toBeTruthy();
  });

  it('API de dashboards indisponível não derruba os templates', async () => {
    server.records = [];
    server.listStatus = 503;
    await render();
    expect(container.textContent).toContain('Dashboards guardados indisponíveis');
    expect(container.querySelector('.charts-toolbar__title')!.textContent).toContain(CHART_DASHBOARD_TEMPLATES[0]!.title);
    expect(button('Novo').disabled).toBe(true);
  });

  it('renomear, duplicar e eliminar usam a versão atual', async () => {
    await render();
    await click(button(/Meus uplinks/));
    await click(button('Renomear'));
    await setValue(dialog()!.querySelector('input')!, 'Uplinks POA');
    await click(button('Renomear', dialog()!));
    expect(server.calls.find((call) => call.method === 'PUT')!.body).toEqual({ version: 1, title: 'Uplinks POA' });
    expect(container.querySelector('.charts-toolbar__title')!.textContent).toContain('Uplinks POA');

    await click(button('Duplicar'));
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/charts/v1/dashboards/d1/duplicate')).toBe(true);
    expect(container.querySelector('.charts-toolbar__title')!.textContent).toContain('Uplinks POA (cópia)');

    await click(button('Eliminar'));
    expect(dialog()!.textContent).toContain('será eliminado');
    await click(button('Eliminar', dialog()!));
    expect(server.calls.some((call) => call.method === 'DELETE' && /version=1$/.test(call.path))).toBe(true);
    expect(server.records.map((record) => record.title)).not.toContain('Uplinks POA (cópia)');
  });
});

describe('editor', () => {
  async function openTemplateCopy() {
    await render();
    await click(button(/Duplicar para editar/));
    expect(container.querySelector('.charts-editor')).toBeTruthy();
  }

  it('template continua somente leitura: duplicar abre um rascunho editável sem gravar nada', async () => {
    await openTemplateCopy();
    expect(container.textContent).toContain('Cópia de template (rascunho)');
    expect(server.calls.filter((call) => call.method !== 'GET')).toEqual([]);
    expect(CHART_DASHBOARD_TEMPLATES[0]!.readOnly).toBe(true);
  });

  it('adiciona, remove e duplica painéis com desfazer/refazer (botões e Ctrl+Z / Ctrl+Shift+Z)', async () => {
    await openTemplateCopy();
    const initial = editPanels().length;
    await click(button(/^Série$/));
    expect(editPanels()).toHaveLength(initial + 1);
    await click(button('Gauge'));
    expect(editPanels()).toHaveLength(initial + 2);
    await click(button('Widget'));
    expect(editPanels()).toHaveLength(initial + 3);
    expect(container.querySelector('.charts-issues')!.textContent).toContain('Definição válida');
    await click(button('Desfazer'));
    await click(button('Desfazer'));
    expect(editPanels()).toHaveLength(initial + 1);
    await click(button(/Remover Tráfego RX \/ TX/));
    expect(editPanels()).toHaveLength(initial);
    await click(button('Desfazer'));
    expect(editPanels()).toHaveLength(initial + 1);
    await click(button('Desfazer'));
    expect(editPanels()).toHaveLength(initial);
    await click(button('Refazer'));
    expect(editPanels()).toHaveLength(initial + 1);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    });
    expect(editPanels()).toHaveLength(initial);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true }));
    });
    expect(editPanels()).toHaveLength(initial + 1);
    await click(button(/Duplicar Utilização/));
    expect(editPanels().map((panel) => panel.dataset.editPanel)).toContain('utilizacao-1');
  });

  it('arrastar move e o canto redimensiona, encaixando na grade de 24 colunas sem sobrepor', async () => {
    await openTemplateCopy();
    expect(gridOf('trafego')).toBe('0,0,24,8');
    const column = (960 + 8) / 24;
    // Redimensiona o tráfego para meia largura (−12 colunas).
    const resize = container.querySelector('[aria-label="Redimensionar Tráfego RX / TX"]')!;
    await pointer(resize, 'pointerdown', 900, 300);
    await pointer(resize, 'pointermove', 900 - 12 * column, 300);
    await pointer(resize, 'pointerup', 900 - 12 * column, 300);
    await flush(10);
    expect(gridOf('trafego')).toBe('0,0,12,8');
    // Move a utilização para a direita do tráfego (x=12, y=0).
    const before = gridOf('utilizacao')!.split(',').map(Number);
    const handle = container.querySelector('[aria-label="Mover Utilização"]')!;
    await pointer(handle, 'pointerdown', 100, 500);
    await pointer(handle, 'pointermove', 100 + (12 - before[0]!) * column, 500 - before[1]! * 42);
    expect(container.querySelector('.charts-edit-ghost')).toBeTruthy();
    await pointer(handle, 'pointerup', 100 + (12 - before[0]!) * column, 500 - before[1]! * 42);
    await flush(10);
    expect(gridOf('utilizacao')).toMatch(/^12,0,/);
    const boxes = editPanels().map((panel) => panel.dataset.grid!.split(',').map(Number));
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1) {
        const [a, b] = [boxes[i]!, boxes[j]!];
        expect(a[0]! < b[0]! + b[2]! && b[0]! < a[0]! + a[2]! && a[1]! < b[1]! + b[3]! && b[1]! < a[1]! + a[3]!).toBe(false);
      }
    expect(container.querySelector('.charts-issues')!.textContent).toContain('Definição válida');
    await click(button('Desfazer'));
    expect(gridOf('utilizacao')).not.toMatch(/^12,0,/);
  });

  it('teclado: setas movem e Shift+setas redimensionam o painel focado', async () => {
    await openTemplateCopy();
    const panel = container.querySelector<HTMLElement>('[data-edit-panel="trafego"]')!;
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    });
    expect(gridOf('trafego')).toBe('0,0,23,8');
    await act(async () => {
      container.querySelector<HTMLElement>('[data-edit-panel="trafego"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(gridOf('trafego')).toBe('1,0,23,8');
    expect(pointerDeltaToGrid(41, 43, 960)).toEqual({ cols: 1, rows: 1 });
  });

  it('inspetor: métricas por tipo de painel (CPU/PPPoE nunca em série), alvo fixo e validação inline', async () => {
    await openTemplateCopy();
    await act(async () => {
      (container.querySelector('[data-edit-panel="trafego"]') as HTMLElement).focus();
    });
    await flush(10);
    const metricTexts = await searchOptions('Métrica RX');
    expect(metricTexts.join(' ')).not.toContain('CPU (valor atual)');
    expect(metricTexts.join(' ')).not.toContain('PPP online (valor atual)');
    expect(metricTexts.join(' ')).toContain('Tráfego RX');
    await chooseSearchOption('Métrica RX', 'Tráfego RX');

    await setValue(container.querySelector<HTMLSelectElement>('select[aria-label="Alvo RX"]')!, 'fixed');
    expect(container.querySelector('.charts-issues')!.textContent).toMatch(/problema\(s\) impedem guardar/);
    expect(button(/Guardar…/).disabled).toBe(true);
    expect(container.querySelector('[data-edit-panel="trafego"]')!.classList.contains('is-invalid')).toBe(true);
    await chooseSearchOption('Equipamento do alvo', 'PE-VTA-01');
    await flush(10);
    await chooseSearchOption('Interface fixa', '100GE0/0/1');
    // TX continua na variável; RX fixo na interface escolhida.
    expect(container.querySelector('.charts-issues')!.textContent).toContain('Definição válida');

    await setValue(container.querySelector<HTMLSelectElement>('select[aria-label="Tipo do painel"]')!, 'stat');
    const statTexts = await searchOptions('Métrica A');
    const statLabels = metricsForPanelType('stat').map((metric) => metric.label);
    expect(statTexts.length).toBeGreaterThan(0);
    expect(statTexts.every((text) => statLabels.some((label) => text.includes(label)))).toBe(true);
    expect(statTexts.join(' ')).not.toMatch(/Tráfego RX/);
    expect(container.querySelector('.charts-issues')!.textContent).toContain('Definição válida');
  });

  it('guarda com pré-visualização e confirmação; o registro aparece em Meus dashboards', async () => {
    await openTemplateCopy();
    await click(button(/Pré-visualizar/));
    expect(container.textContent).toContain('Pré-visualização do rascunho com dados reais. Nada foi guardado.');
    expect(container.querySelector('.charts-variables')).toBeTruthy();
    await click(button(/^Editar$/));
    await click(button('Dashboard'));
    const title = container.querySelector<HTMLInputElement>('input[aria-label="Título"]')!;
    await setValue(title, 'Uplinks VTA');
    await blur(title);
    await click(container.querySelector<HTMLInputElement>('input[name="charts-visibility"]:not(:checked)')!);
    await click(button(/Guardar…/));
    expect(dialog()!.textContent).toContain('Partilhado com a operadora');
    expect(dialog()!.querySelector('.charts-miniature')).toBeTruthy();
    expect(server.calls.filter((call) => call.method === 'POST')).toEqual([]);
    await click(button(/Confirmar e guardar/));
    const post = server.calls.find((call) => call.method === 'POST')!;
    expect(post.body).toMatchObject({ title: 'Uplinks VTA', visibility: 'SHARED', definition: { title: 'Uplinks VTA' } });
    expect((post.body as { definition: { readOnly?: boolean } }).definition.readOnly).toBeUndefined();
    expect(container.querySelector('.charts-editor')).toBeNull();
    expect(container.querySelector('[aria-label="Meus dashboards"]')!.textContent).toContain('Uplinks VTA');
  });

  it('conflito de versão: nada é sobrescrito; permite guardar como cópia', async () => {
    await render();
    await click(button(/Meus uplinks/));
    await click(button('Editar'));
    await click(button(/^Série$/));
    server.conflictOnPut = true;
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    expect(dialog()!.textContent).toContain('Outra sessão alterou este dashboard');
    expect(dialog()!.textContent).toContain('versão 2');
    await click(button('Guardar como cópia', dialog()!));
    const post = server.calls.find((call) => call.method === 'POST' && call.path === '/api/charts/v1/dashboards')!;
    expect(post.body).toMatchObject({ title: 'Meus uplinks (cópia)' });
    expect(server.records.find((record) => record.id === 'd1')!.version).toBe(1);
  });

  it('fechar com alterações pede confirmação', async () => {
    await render();
    await click(button(/Meus uplinks/));
    await click(button('Editar'));
    await click(button(/Fechar/));
    expect(container.querySelector('.charts-editor')).toBeNull();
    await click(button('Editar'));
    await click(button(/Valor atual/));
    await click(button(/Fechar/));
    expect(dialog()!.textContent).toContain('Descartar alterações?');
    await click(button('Continuar editando', dialog()!));
    expect(container.querySelector('.charts-editor')).toBeTruthy();
    await click(button(/Fechar/));
    await click(button('Descartar', dialog()!));
    expect(container.querySelector('.charts-editor')).toBeNull();
    expect(server.calls.filter((call) => call.method === 'PUT')).toEqual([]);
  });

  it('VIEWER: guarda só pessoal (partilhar desabilitado)', async () => {
    auth.user = { id: 'u-viewer', role: 'VIEWER', name: 'Leitor' };
    server.records = [];
    await render();
    await click(button('Novo'));
    await click(button('Dashboard'));
    const shared = [...container.querySelectorAll<HTMLInputElement>('input[name="charts-visibility"]')][1]!;
    expect(shared.disabled).toBe(true);
  });
});

describe('importação JSON', () => {
  async function paste(text: string) {
    await render();
    await click(button(/Importar/));
    await setValue(dialog()!.querySelector('textarea')!, text);
    await click(button('Validar', dialog()!));
  }

  it('recusa JSON inválido e malicioso sem ecoar o conteúdo e sem abrir o editor', async () => {
    await paste('{"schemaVersion": 1, <script>');
    const issuesText = () => dialog()!.querySelector('.charts-issues')!.textContent ?? '';
    expect(issuesText()).toContain('JSON inválido');
    expect(issuesText()).not.toContain('<script>');
    expect(button('Abrir como rascunho', dialog()!).disabled).toBe(true);

    const evil = structuredClone(CHART_DASHBOARD_TEMPLATES[0]!) as unknown as Record<string, unknown> & { panels: Array<Record<string, unknown>> };
    evil.panels[0]!.queries = [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: "x'; DROP TABLE x; --" } }];
    evil.sql = 'SELECT 1';
    await setValue(dialog()!.querySelector('textarea')!, JSON.stringify({ kind: 'gmj-netvision.chart-dashboard', exportVersion: 1, dashboard: evil }));
    await click(button('Validar', dialog()!));
    expect(issuesText()).toContain('nada foi importado');
    expect(issuesText()).not.toContain('DROP');
    expect(issuesText()).not.toContain('SELECT');
    expect(button('Abrir como rascunho', dialog()!).disabled).toBe(true);
  });

  it('JSON válido abre como rascunho importado, sem gravar', async () => {
    await paste(JSON.stringify(exportChartDashboard(CHART_DASHBOARD_TEMPLATES[2]!)));
    expect(dialog()!.textContent).toContain('válido');
    await click(button('Abrir como rascunho', dialog()!));
    expect(container.textContent).toContain('Importado (rascunho)');
    expect(server.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('rascunho declarativo passado por propriedade (base da futura AION) só abre se válido', async () => {
    await render({ initialDraft: { ...CHART_DASHBOARD_TEMPLATES[1]!, title: 'Proposta' } });
    expect(container.textContent).toContain('Importado (rascunho)');
    expect(container.querySelector('.charts-toolbar__title')!.textContent).toContain('Proposta');
    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ initialDraft: { schemaVersion: 1, panels: 'x' } });
    expect(container.querySelector('.charts-editor')).toBeNull();
  });
});

describe('funções auxiliares', () => {
  it('descreve problemas por painel/consulta e garante variáveis dependentes', () => {
    const draft = structuredClone(CHART_DASHBOARD_TEMPLATES[0]!) as ChartDashboardDefinition;
    const refId = draft.panels[1]!.queries[0]!.refId;
    expect(describeIssuePath({ path: '$.panels[1].queries[0].target', message: 'Alvo inválido.' }, draft)).toEqual({ text: `Painel «Utilização» · consulta ${refId}: Alvo inválido.`, panelId: 'utilizacao' });
    expect(describeIssuePath({ path: '$.time', message: 'x' }, draft).text).toBe('Período: x');
    expect(ensureVariables([], 'interface').map((variable) => variable.name)).toEqual(['device', 'interface']);
    expect(metricsForPanelType('timeseries').some((metric) => metric.history === 'CURRENT_ONLY')).toBe(false);
  });
});

describe('guardar a montagem da tela e reabrir', () => {
  const shownPanels = () => [...container.querySelectorAll<HTMLElement>('.charts-panel')];
  const titles = () => shownPanels().map((element) => element.querySelector('h3')!.textContent);
  const spans = () => shownPanels().map((element) => element.style.gridColumn);
  const select = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const posts = () => server.calls.filter((call) => call.method === 'POST' && call.path === '/api/charts/v1/dashboards');
  const puts = () => server.calls.filter((call) => call.method === 'PUT');
  const hasButton = (text: string) => buttons().some((item) => item.textContent?.trim() === text);

  async function pick(variable: string, ...options: string[]) {
    await click(container.querySelector(`button[aria-labelledby="var-${variable}"]`)!);
    for (const option of options) await click([...container.querySelectorAll('[role="option"]')].find((item) => item.textContent?.includes(option))!);
    if (variable === 'interface') await click(button('Aplicar seleção'));
  }

  /** Recarregar a página: nada do que estava em memória sobrevive, só o que a API guardou. */
  async function reload() {
    await act(async () => root.unmount());
    client.clear();
    root = createRoot(container);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await render();
  }

  async function confirmSave() {
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
  }

  it('um painel por interface e métrica é guardado, sobrevive à recarga e pode ser editado e duplicado', async () => {
    server.twoInterfaces = true;
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1', '100GE0/0/2');
    expect(shownPanels()).toHaveLength(10);
    await setValue(select('Colunas'), '3');
    await setValue(select('Atualização automática'), '5m');
    await click(button(/^Remover painel: .*100GE0\/0\/2/));
    const onScreen = shownPanels().length;
    expect(onScreen).toBe(9);

    await click(button('Guardar como dashboard'));
    // Abrir o editor não grava nada.
    expect(posts()).toEqual([]);
    await confirmSave();
    const definition = (posts()[0]!.body as { definition: ChartDashboardDefinition }).definition;
    expect(definition.panels).toHaveLength(9);
    expect(definition.refresh).toBe('5m');
    expect(definition.variables).toEqual([]);
    expect(definition.panels.every((item) => item.gridPos.w === 8)).toBe(true);
    const targets = definition.panels.map((item) => new Set(item.queries.map((query) => query.target.interfaceId)));
    expect(targets.every((set) => set.size === 1)).toBe(true);
    expect([...new Set(targets.map((set) => [...set][0]))]).toEqual(['cmif1', 'cmif2']);

    const saved = { titles: titles(), spans: spans() };
    await reload();
    await click(button(/Interface — visão geral \(cópia\)/));
    expect(titles()).toEqual(saved.titles);
    expect(spans()).toEqual(saved.spans);
    expect(select('Atualização automática').value).toBe('5m');
    // Sem ajustes, não há nada para gravar.
    expect(hasButton('Guardar alterações')).toBe(false);

    await click(button(/^Duplicar painel: /));
    expect(shownPanels()).toHaveLength(10);
    await click(button('Guardar alterações'));
    expect(puts()).toEqual([]);
    await confirmSave();
    expect(puts()).toHaveLength(1);
    expect((puts()[0]!.body as { version: number; definition: ChartDashboardDefinition }).version).toBe(1);
    await reload();
    await click(button(/Interface — visão geral \(cópia\)/));
    expect(shownPanels()).toHaveLength(10);
  });

  it('remover um painel de um dashboard guardado em 3 colunas não o passa para 2', async () => {
    server.twoInterfaces = true;
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1', '100GE0/0/2');
    await setValue(select('Colunas'), '3');
    await click(button('Guardar como dashboard'));
    await confirmSave();
    await reload();
    await click(button(/Interface — visão geral \(cópia\)/));
    expect(select('Colunas').value).toBe('3');
    await click(button(/^Remover painel: /));
    await click(button('Guardar alterações'));
    await confirmSave();
    const definition = (puts()[0]!.body as { definition: ChartDashboardDefinition }).definition;
    expect(definition.panels).toHaveLength(9);
    expect(definition.panels.every((item) => item.gridPos.w === 8)).toBe(true);
  });

  it('reordenar um dashboard guardado mantém a nova ordem depois da recarga', async () => {
    server.twoInterfaces = true;
    await render();
    await pick('device', 'PE-VTA-01');
    await pick('interface', '100GE0/0/1', '100GE0/0/2');
    await click(button('Guardar como dashboard'));
    await confirmSave();
    const before = titles();
    await click(button(/^Mover para depois: /));
    const moved = titles();
    expect(moved).not.toEqual(before);
    expect([...moved].sort()).toEqual([...before].sort());
    await click(button('Guardar alterações'));
    await confirmSave();
    await reload();
    await click(button(/Interface — visão geral \(cópia\)/));
    expect(titles()).toEqual(moved);
  });

  it('menu do painel no visualizador: editar abre o painel, duplicar e remover guardam com controle de versão', async () => {
    await render();
    await click(button(/Meus uplinks/));
    const panelTitle = 'Tráfego RX / TX';
    const menuButton = () => container.querySelector<HTMLButtonElement>(`button[aria-label="Ações do painel: ${panelTitle}"]`)!;
    const menuItem = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === label)!;

    await click(menuButton());
    await click(menuItem('Editar painel'));
    expect(container.querySelector('.charts-editor')).toBeTruthy();
    expect(container.querySelector('[aria-label="Configurações do painel Tráfego RX / TX"]')).toBeTruthy();
    await click(button('Fechar'));
    expect(container.querySelector('.charts-editor')).toBeNull();

    const before = server.records.find((record) => record.id === 'd1')!.definition.panels.length;
    await click(menuButton());
    await click(menuItem('Duplicar painel'));
    const afterDuplicate = server.records.find((record) => record.id === 'd1')!;
    expect(afterDuplicate.definition.panels).toHaveLength(before + 1);
    expect(afterDuplicate.version).toBe(2);
    expect(afterDuplicate.definition.panels.some((panel) => panel.title === `${panelTitle} (cópia)`)).toBe(true);
    expect(shownPanels()).toHaveLength(before + 1);

    const copyTitle = `${panelTitle} (cópia)`;
    await click(container.querySelector<HTMLButtonElement>(`button[aria-label="Ações do painel: ${copyTitle}"]`)!);
    await click(menuItem('Remover painel'));
    expect(dialog()!.textContent).toContain('Remover painel?');
    await click(button('Remover painel', dialog()!));
    const afterRemove = server.records.find((record) => record.id === 'd1')!;
    expect(afterRemove.definition.panels).toHaveLength(before);
    expect(afterRemove.version).toBe(3);
  });

  it('copiar painel e colar noutro dashboard: cria ID novo, garante variáveis e guarda na seção do painel selecionado', async () => {
    const target = createBlankChartDashboard('Destino editável', 'destino-editavel');
    target.variables = [];
    target.panels = [{
      id: 'local',
      type: 'timeseries',
      title: 'Painel local',
      gridPos: { x: 0, y: 0, w: 24, h: 8 },
      queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
    }];
    server.records.push(makeRecord({ id: 'd3', title: 'Destino editável', visibility: 'PRIVATE', ownerId: 'u-op', ownerName: 'Operador', definition: target, canEdit: true }));

    await render();
    await click(button(/Meus uplinks/));
    await click(button('Editar'));
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Copiar Tráfego RX / TX"]')!);
    await click(button('Fechar'));

    await click(button(/Destino editável/));
    await click(button('Editar'));
    const paste = button('Colar painel');
    expect(paste.disabled).toBe(false);
    const before = editPanels().length;
    await click(paste);
    expect(editPanels()).toHaveLength(before + 1);
    expect(editPanels().some((panel) => panel.dataset.editPanel === 'colado-1')).toBe(true);
    expect(container.querySelector('[aria-label="Configurações do painel Tráfego RX / TX"]')).toBeTruthy();
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    const saved = server.records.find((record) => record.id === 'd3')!;
    expect(saved.definition.panels.map((panel) => panel.id)).toContain('colado-1');
    expect(saved.definition.panels.find((panel) => panel.id === 'colado-1')!.queries[0]!.target.interfaceId).toBe('$interface');
    expect(saved.definition.variables.map((variable) => variable.name)).toEqual(expect.arrayContaining(['device', 'interface']));
  });

  it('agregação multi-interface usa seletor pesquisável, resolve nomes sem expor IDs e guarda apenas IDs', async () => {
    await render();
    await click(button(/Duplicar para editar/));
    await act(async () => {
      (container.querySelector('[data-edit-panel="trafego"]') as HTMLElement).focus();
    });
    await flush(10);
    await click(button('Agregação'));
    const aggregateRef = container.querySelector('[data-aggregate]')!.getAttribute('data-aggregate')!;
    const label = `Interfaces da agregação ${aggregateRef}`;
    const input = searchInput(label);
    await act(async () => {
      input.focus();
    });
    await flush(10);
    await setValue(input, '100GE');
    await flush(300);
    const urls = fetchMock.mock.calls.map(([argument]) => String(argument));
    expect(urls.some((url) => url.includes('/api/charts/v1/variables/interfaces?') && url.includes('q=100GE'))).toBe(true);
    await chooseSearchOption(label, '100GE0/0/1');
    const selected = container.querySelector(`[aria-label="Interfaces selecionadas na agregação ${aggregateRef}"]`)!;
    expect(selected.textContent).toContain('100GE0/0/1');
    expect(selected.textContent).not.toContain('cmif1');
    const resolved = fetchMock.mock.calls.map(([argument]) => String(argument)).find((url) => url.includes('/api/charts/v1/variables/interfaces?') && url.includes('ids=cmif1'));
    expect(resolved).toBeTruthy();
    expect(container.textContent).not.toContain('cmif1');

    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    const definition = (server.calls.find((call) => call.method === 'POST' && call.path === '/api/charts/v1/dashboards')!.body as { definition: ChartDashboardDefinition }).definition;
    const aggregate = definition.panels[0]!.aggregates!.find((item) => item.refId === aggregateRef)!;
    expect(aggregate.sources).toEqual([{ interfaceId: 'cmif1' }]);
  });

  it('widget PPPoE escolhe equipamento por seletor pesquisável e guarda deviceId + hostName sem pedir ID', async () => {
    const def = createBlankChartDashboard('Widget PPPoE', 'widget-pppoe');
    def.panels = [{
      id: 'pppoe',
      type: 'widget',
      title: 'PPPoE online',
      gridPos: { x: 0, y: 0, w: 12, h: 6 },
      queries: [],
      widget: { kind: 'clients-pppoe' },
    }];
    server.records.push(makeRecord({ id: 'd4', title: 'Widget PPPoE', visibility: 'PRIVATE', ownerId: 'u-op', ownerName: 'Operador', definition: def, canEdit: true }));
    await render();
    await click(button(/Widget PPPoE/));
    await click(button('Editar'));
    await act(async () => {
      (container.querySelector('[data-edit-panel="pppoe"]') as HTMLElement).focus();
    });
    await flush(10);
    expect(container.textContent).not.toContain('Equipamento (ID)');
    await chooseSearchOption('Equipamento do widget', 'PE-VTA-01');
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    const saved = server.records.find((record) => record.id === 'd4')!;
    expect(saved.definition.panels[0]!.widget).toMatchObject({ kind: 'clients-pppoe', deviceId: 'cmdev1', hostName: 'PE-VTA-01' });
  });

  it('inspetor persiste período e atualização próprios do painel e permite voltar a herdar do dashboard', async () => {
    await render();
    await click(button(/Meus uplinks/));
    await click(button('Editar'));
    const timeSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Período do painel"]')!;
    expect(timeSelect.value).toBe('inherit');
    await setValue(timeSelect, 'custom');
    expect(container.querySelector('.charts-editor .charts-time button')).toBeTruthy();
    const refreshSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Atualização do painel"]')!;
    expect(refreshSelect.value).toBe('inherit');
    await setValue(refreshSelect, '5m');
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Atualização do painel"]')!.value).toBe('5m');
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    const saved = server.records.find((record) => record.id === 'd1')!;
    expect(saved.definition.panels[0]!.refresh).toBe('5m');
    expect(saved.definition.panels[0]!.time).toBeTruthy();

    await click(button('Editar'));
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Período do painel"]')!.value).toBe('custom');
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Atualização do painel"]')!.value).toBe('5m');
    await click(button('Usar dashboard'));
    await setValue(container.querySelector<HTMLSelectElement>('select[aria-label="Atualização do painel"]')!, 'inherit');
    await click(button(/Guardar…/));
    await click(button(/Confirmar e guardar/));
    const inherited = server.records.find((record) => record.id === 'd1')!;
    expect(inherited.definition.panels[0]!.time).toBeUndefined();
    expect(inherited.definition.panels[0]!.refresh).toBeUndefined();
  });

  it('partilhado de outro dono: os ajustes só podem virar um dashboard próprio', async () => {
    await render();
    await click(button(/NOC partilhado/));
    expect(hasButton('Guardar como meu')).toBe(false);
    await setValue(select('Atualização automática'), '15m');
    expect(hasButton('Guardar alterações')).toBe(false);
    await click(button('Guardar como meu'));
    await confirmSave();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toMatchObject({ visibility: 'PRIVATE', definition: { refresh: '15m' } });
    expect(puts()).toEqual([]);
    expect(server.records.find((record) => record.id === 'd2')!.version).toBe(1);
  });
});
