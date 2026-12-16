// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  CHART_METRICS,
  CHART_QUERY_LIMITS,
  validateChartDashboard,
  type ChartDashboardCatalogEnsureRequest,
  type ChartDashboardCreateRequest,
  type ChartDashboardDefinition,
  type ChartDashboardRecord,
  type ChartResolveRequest,
} from '@gmj/shared';
import { IMPLANTAR_BGP_PEERS_FIXTURE } from '../uplinks/uplinks-implantar.fixture';

const authState = vi.hoisted(() => ({
  user: { id: 'u-admin', username: 'admin', email: 'admin@example.invalid', name: 'Admin', role: 'ADMIN' } as { id: string; username: string; email: string; name: string; role: string },
}));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ user: authState.user, loading: false }) }));
vi.mock('./uplot-chart', () => ({ UPlotChart: () => createElement('div', { 'data-testid': 'plot' }) }));

import { ChartsWorkspace } from './charts-workspace';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-16T16:35:00.000Z');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface ServerState {
  records: ChartDashboardRecord[];
  posts: ChartDashboardCatalogEnsureRequest[];
  puts: Array<{ id: string; body: { version: number; definition?: ChartDashboardDefinition; title?: string } }>;
  resolves: number;
  bgpCalls: number;
}

let server: ServerState;

function resolveResponse(body: ChartResolveRequest) {
  const devices = (body.devices ?? []).map((hostname, index) => ({
    selector: hostname,
    id: `cmdev${String(index).padStart(6, '0')}`,
    hostname,
    displayName: hostname,
    vendor: null,
    model: null,
    site: null,
    status: 'UP',
    lastPollingAt: new Date(NOW - 60_000).toISOString(),
    pppSupported: hostname === 'BHE-VTA-NE40-BRAS-01',
    pppOnline: hostname === 'BHE-VTA-NE40-BRAS-01' ? 22_920 : null,
    pppUpdatedAt: hostname === 'BHE-VTA-NE40-BRAS-01' ? new Date(NOW - 900_000).toISOString() : null,
  }));
  const deviceIdByHost = new Map(devices.map((device) => [device.hostname, device.id]));
  const interfaces = (body.interfaces ?? []).map((selector, index) => ({
    selector,
    id: `cmif${String(index).padStart(6, '0')}`,
    deviceId: deviceIdByHost.get(selector.hostname) ?? 'cmdev000000',
    hostname: selector.hostname,
    name: selector.name,
    alias: null,
    speedBps: 100e9,
    operStatus: 'UP',
    adminStatus: 'UP',
    rxPowerDbm: -3.2,
    txPowerDbm: -2.1,
    opticalUpdatedAt: new Date(NOW - 120_000).toISOString(),
  }));
  return { operator: 'IMPLANTAR', devices, interfaces, missing: { devices: [], interfaces: [] } };
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://web.local');
  const method = (init?.method ?? 'GET').toUpperCase();
  if (url.pathname === '/api/charts/v1/resolve' && method === 'POST') {
    server.resolves += 1;
    return json(200, resolveResponse(JSON.parse(String(init?.body)) as ChartResolveRequest));
  }
  if (url.pathname === '/api/bgp' && method === 'GET') {
    server.bgpCalls += 1;
    return json(200, { devices: [{ deviceId: 'd1', deviceHostname: 'BHE-VTA-NE40-BRAS-01', peers: IMPLANTAR_BGP_PEERS_FIXTURE }] });
  }
  if (url.pathname === '/api/charts/v1/catalog') {
    return json(200, {
      operator: 'IMPLANTAR',
      generatedAt: new Date(NOW).toISOString(),
      limits: CHART_QUERY_LIMITS,
      metrics: CHART_METRICS.map((metric) => ({ ...metric, available: true, reason: null, effectiveMaxRangeMs: metric.maxRangeMs })),
    });
  }
  if (url.pathname === '/api/charts/v1/dashboards' && method === 'GET') {
    return json(200, {
      operator: 'IMPLANTAR',
      dashboards: server.records.map(({ definition: _definition, ...summary }) => summary),
      limits: CHART_DASHBOARD_STORAGE_LIMITS,
      capabilities: { canCreate: true, canShare: true },
    });
  }
  if (url.pathname === '/api/charts/v1/dashboards/catalog' && method === 'POST') {
    const body = JSON.parse(String(init?.body)) as ChartDashboardCatalogEnsureRequest;
    const checked = validateChartDashboard(body.definition);
    if (!checked.ok) return json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'inválido', issues: checked.issues });
    if (checked.dashboard.catalogOrigin?.key !== body.catalogKey) return json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'origem inválida' });
    const existing = server.records.find((item) => item.visibility === 'SHARED' && item.uid === checked.dashboard.uid);
    if (existing) return json(200, existing);
    server.posts.push(body);
    const definition = { ...checked.dashboard, uid: checked.dashboard.uid, title: checked.dashboard.title };
    const record: ChartDashboardRecord = {
      id: `seed-${server.records.length + 1}`,
      uid: definition.uid,
      title: definition.title,
      description: definition.description ?? null,
      visibility: 'SHARED',
      owner: { id: authState.user.id, name: authState.user.name },
      version: 1,
      panelCount: definition.panels.length,
      tags: definition.tags ?? [],
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
      permissions: { canEdit: true, canDelete: true, canShare: true },
      definition,
    };
    server.records.push(record);
    return json(201, record);
  }
  if (url.pathname === '/api/charts/v1/dashboards' && method === 'POST') {
    const body = JSON.parse(String(init?.body)) as ChartDashboardCreateRequest;
    const checked = validateChartDashboard(body.definition);
    if (!checked.ok) return json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'inválido', issues: checked.issues });
    const id = `seed-${server.records.length + 1}`;
    const definition = { ...checked.dashboard, uid: `seed-${server.records.length + 1}-uid`, title: body.title };
    const record: ChartDashboardRecord = {
      id,
      uid: definition.uid,
      title: body.title,
      description: body.description ?? null,
      visibility: body.visibility,
      owner: { id: authState.user.id, name: authState.user.name },
      version: 1,
      panelCount: definition.panels.length,
      tags: definition.tags ?? [],
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
      permissions: { canEdit: true, canDelete: true, canShare: true },
      definition,
    };
    server.records.push(record);
    return json(201, record);
  }
  if (url.pathname.startsWith('/api/charts/v1/dashboards/')) {
    const id = decodeURIComponent(url.pathname.slice('/api/charts/v1/dashboards/'.length));
    const record = server.records.find((item) => item.id === id);
    if (!record) return json(404, { code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'não encontrado' });
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as { version: number; definition?: ChartDashboardDefinition; title?: string };
      server.puts.push({ id, body });
      const checked = body.definition ? validateChartDashboard(body.definition) : null;
      if (checked && !checked.ok) return json(400, { code: 'CHARTS_DASHBOARD_INVALID', message: 'inválido', issues: checked.issues });
      const definition = checked && checked.ok ? { ...checked.dashboard, uid: record.uid, title: body.title ?? record.title } : record.definition;
      const updated: ChartDashboardRecord = { ...record, title: body.title ?? record.title, definition, version: record.version + 1, panelCount: definition.panels.length, tags: definition.tags ?? [] };
      server.records = server.records.map((item) => (item.id === id ? updated : item));
      return json(200, updated);
    }
    return json(200, record);
  }
  return json(404, { message: 'rota inesperada' });
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  server = { records: [], posts: [], puts: [], resolves: 0, bgpCalls: 0 };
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
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

async function settle(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) await flush();
}

async function mount() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(ChartsWorkspace)));
  });
  await settle();
}

const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<T>(selector)];
const byText = (selector: string, text: string) => $$(selector).find((element) => element.textContent?.includes(text));

describe('inicialização automática CLIENTES e UPLINKS BGP', () => {
  it('ADMIN inicializa os dois dashboards uma única vez e nunca sobrescreve personalizações', async () => {
    await mount();
    const posted = server.posts.map((post) => post.definition as ChartDashboardDefinition);
    expect(posted.map((definition) => definition.title)).toEqual(['CLIENTES', 'UPLINKS BGP']);
    expect(server.records.every((record) => record.visibility === 'SHARED')).toBe(true);
    expect(posted[0]!.tags).toEqual(['catalogo:clientes']);
    expect(posted[1]!.tags).toEqual(['catalogo:uplinks-bgp']);
    expect(posted[0]!.sections?.length).toBeGreaterThan(0);
    expect(posted[1]!.sections?.length).toBeGreaterThan(0);
    expect(posted[1]!.panels.length).toBeLessThanOrEqual(512);
    expect(server.resolves).toBeGreaterThanOrEqual(2);
    expect(server.bgpCalls).toBe(1);
    expect(byText('.charts-dashboards button', 'CLIENTES')).toBeTruthy();
    expect(byText('.charts-dashboards button', 'UPLINKS BGP')).toBeTruthy();

    // Personalização feita por um ADMIN não é substituída numa nova abertura (inicialização idempotente).
    const clients = server.records.find((record) => record.tags.includes('catalogo:clientes'))!;
    clients.title = 'CLIENTES personalizado';
    clients.definition = { ...clients.definition, title: 'CLIENTES personalizado', compare24h: false };
    server.posts = [];
    server.puts = [];
    server.resolves = 0;
    server.bgpCalls = 0;
    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    await mount();
    expect(server.posts).toHaveLength(0);
    expect(server.puts).toHaveLength(0);
    expect(server.resolves).toBe(0);
    expect(server.bgpCalls).toBe(0);
    expect(server.records.find((record) => record.id === clients.id)!.title).toBe('CLIENTES personalizado');
  });

  it('restaura a configuração original somente após confirmação no diálogo', async () => {
    // Primeiro cria os dashboards padrão; depois personaliza o CLIENTES e usa «Restaurar original».
    await mount();
    const clients = server.records.find((record) => record.tags.includes('catalogo:clientes'))!;
    clients.definition = { ...clients.definition, compare24h: false, title: clients.title };
    server.puts = [];
    server.resolves = 0;
    await act(async () => {
      (byText('.charts-dashboards button', 'CLIENTES') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    const restore = byText('.charts-toolbar__actions button', 'Restaurar original');
    expect(restore).toBeTruthy();
    await act(async () => {
      (restore as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle(4);
    // Sem confirmar, nada é gravado.
    expect(server.puts).toHaveLength(0);
    const confirm = byText('.charts-dialog button', 'Restaurar e substituir');
    expect(confirm).toBeTruthy();
    await act(async () => {
      (confirm as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.id).toBe(clients.id);
    expect(server.puts[0]!.body.version).toBe(clients.version);
    expect(server.puts[0]!.body.definition?.compare24h).toBe(true);
    expect(server.puts[0]!.body.definition?.catalogOrigin).toEqual({ key: 'clients', version: '1' });
  });
});
