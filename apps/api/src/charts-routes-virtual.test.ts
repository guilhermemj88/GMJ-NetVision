import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartVariableResponse } from '@gmj/shared';
import { registerChartsRoutes } from './charts-routes';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import type {
  ChartInventory,
  ChartSeriesSource,
  ChartVirtualInterfaceLookup,
  ChartWindow,
  VirtualInterfaceTarget,
  VirtualTrafficResult,
} from './infrastructure/charts/chart-source';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const HOUR = 3_600_000;

const VIRTUAL: VirtualInterfaceTarget = {
  id: 'vif-1',
  name: 'TUDDO-TOTAL',
  description: null,
  cadenceSeconds: 300,
  revisionVersion: 1,
  enabled: true,
  archived: false,
  membersExpected: 2,
  state: 'READY',
  fresh: true,
  lastSampleAt: new Date(NOW - 300_000).toISOString(),
  lastCompleteBucketStart: new Date(NOW - 300_000).toISOString(),
  membersPresent: 2,
  alignedMembers: 0,
  sourceQuality: 'COMPLETE',
};

const inventory: ChartInventory = {
  getInterface: async () => null,
  getDevice: async () => null,
  getBgpPeer: async () => null,
  listSites: async () => ({ items: [], total: 0 }),
  listHosts: async () => ({ items: [], total: 0 }),
  listInterfaces: async () => ({ items: [], total: 0 }),
  listBgpPeers: async () => ({ items: [], total: 0 }),
};

function source(caps: { virtualInterfaces?: boolean; demo?: boolean } = {}): ChartSeriesSource {
  const virtual = (window: ChartWindow): VirtualTrafficResult => ({
    skipped: [],
    buckets: [{ t: window.fromMs, samples: 2, rxAvg: 3000, rxMin: 3000, rxMax: 3000, txAvg: 9000, txMin: 9000, txMax: 9000 }],
  });
  return {
    trafficRaw: vi.fn(async () => []),
    trafficHourly: vi.fn(async () => ({ buckets: [], skipped: [] })),
    optical: vi.fn(async () => []),
    bgpPeer: vi.fn(async () => []),
    deviceUptime: vi.fn(async () => []),
    pppOnlineHistory: vi.fn(async () => []),
    virtualTrafficRaw: vi.fn(async (_id: string, window: ChartWindow) => virtual(window)),
    virtualTrafficHourly: vi.fn(async (_id: string, window: ChartWindow) => virtual(window)),
    capabilities: vi.fn(async () => ({ hourlyTraffic: true, pppoeHistoryTable: false, demo: false, virtualInterfaces: true, ...caps })),
  };
}

const lookup: ChartVirtualInterfaceLookup = { getQueryTarget: async (id) => (id === VIRTUAL.id ? VIRTUAL : null) };

let app: FastifyInstance | null = null;

async function build(options: { caps?: { virtualInterfaces?: boolean; demo?: boolean }; virtualInterfaces?: boolean } = {}) {
  const svc = new ChartQueryService({
    source: source(options.caps),
    inventory,
    operator: 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
    virtualInterfaces: lookup,
    now: () => NOW,
  });
  app = Fastify();
  const variableResponse: ChartVariableResponse = {
    operator: 'IMPLANTAR',
    kind: 'virtual-interfaces',
    options: [{ value: VIRTUAL.id, text: VIRTUAL.name, meta: { state: 'READY', fresh: true, cadenceSeconds: 300 } }],
    pagination: { limit: 50, offset: 0, returned: 1, total: 1, hasMore: false },
  };
  registerChartsRoutes(app, {
    service: svc,
    inventory,
    resolver: {
      resolve: async () => ({ operator: 'IMPLANTAR', devices: [], interfaces: [], missing: { devices: [], interfaces: [] } }),
    },
    requireAuth: true,
    currentUser: async () => ({ id: 'u-1', role: 'VIEWER' }),
    ...(options.virtualInterfaces === false
      ? {}
      : {
          virtualInterfaces: { variableOptions: async () => variableResponse },
          virtualInterfacesAvailable: async () => true,
        }),
  });
  await app.ready();
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

const queryBody = (extra: Record<string, unknown> = {}) => ({
  from: new Date(NOW - HOUR).toISOString(),
  to: new Date(NOW).toISOString(),
  tzOffsetMinutes: 0,
  maxDataPoints: 300,
  queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }],
  ...extra,
});

describe('Rotas GRÁFICOS — interfaces virtuais', () => {
  it('aceita consulta virtual e rejeita alvo/agregação inválidos', async () => {
    const instance = await build();
    const ok = await instance.inject({ method: 'POST', url: '/api/charts/v1/query', payload: queryBody() });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().results[0]).toMatchObject({
      refId: 'RX',
      status: 'OK',
      target: { kind: 'VIRTUAL_INTERFACE', id: 'vif-1' },
      virtual: { virtualInterfaceId: 'vif-1', name: 'TUDDO-TOTAL' },
      notes: [],
    });
    expect(ok.json().results[0].points[0]).toEqual([NOW - HOUR, 3000]);

    const wrongTarget = await instance.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: queryBody({ queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }] }),
    });
    expect(wrongTarget.statusCode).toBe(400);
    expect(wrongTarget.json().issues[0]).toMatchObject({ path: 'queries.0.target' });

    const badAggregate = await instance.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: queryBody({
        queries: [],
        aggregates: [{ refId: 'A', operation: 'sum', metric: 'virtual_interface.traffic.rx_bps', sources: [{ interfaceId: 'if-1' }] }],
      }),
    });
    expect(badAggregate.statusCode).toBe(400);

    const extraTarget = await instance.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: queryBody({ queries: [{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1', deviceId: 'dev-1' } }] }),
    });
    expect(extraTarget.statusCode).toBe(400);

    const providerDown = await instance.inject({ method: 'POST', url: '/api/charts/v1/query', payload: queryBody({ operator: 'VNT' }) });
    expect(providerDown.statusCode).toBe(409);
  });

  it('expõe seletor pesquisável de interfaces virtuais com paginação e indisponibilidade explícita', async () => {
    const instance = await build();
    const listed = await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/virtual-interfaces?q=TUDDO&limit=10' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      operator: 'IMPLANTAR',
      kind: 'virtual-interfaces',
      options: [{ value: 'vif-1', text: 'TUDDO-TOTAL', meta: { state: 'READY', fresh: true, cadenceSeconds: 300 } }],
      pagination: { limit: 50, offset: 0, returned: 1, total: 1, hasMore: false },
    });
    expect(listed.headers['cache-control']).toBe('no-store');

    const invalidIds = await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/virtual-interfaces?ids=invalido%20com%20espaco' });
    expect(invalidIds.statusCode).toBe(400);

    await instance.close();
    app = null;
    const unavailable = await build({ virtualInterfaces: false });
    const missing = await unavailable.inject({ method: 'GET', url: '/api/charts/v1/variables/virtual-interfaces' });
    expect(missing.statusCode).toBe(503);
    expect(missing.json().code).toBe('VIRTUAL_INTERFACE_UNAVAILABLE');
  });

  it('mantém o catálogo físico e acrescenta as duas métricas virtuais', async () => {
    const instance = await build();
    const catalog = await instance.inject({ method: 'GET', url: '/api/charts/v1/catalog' });
    expect(catalog.statusCode).toBe(200);
    const metrics = catalog.json().metrics as Array<{ id: string; entity: string; available: boolean }>;
    expect(metrics.filter((item) => item.entity === 'VIRTUAL_INTERFACE')).toHaveLength(2);
    expect(metrics.filter((item) => item.entity !== 'VIRTUAL_INTERFACE')).toHaveLength(16);
    expect(metrics.find((item) => item.id === 'virtual_interface.traffic.rx_bps')).toMatchObject({ available: true });
  });
});
