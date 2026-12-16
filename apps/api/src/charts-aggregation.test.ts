import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerChartsRoutes } from './charts-routes';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { isReadOnlyRequestBlocked } from './read-only';
import type {
  BgpPeerTarget,
  ChartInventory,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartWindow,
  DeviceTarget,
  InterfaceTarget,
  TrafficBucket,
} from './infrastructure/charts/chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const HOUR = 3_600_000;

function interfaceTarget(id: string, name = id): InterfaceTarget {
  return { id, name, alias: name.toUpperCase(), speedBps: 10e9, deviceId: 'dev-1', hostname: 'RTR-1', site: 'VTA' };
}

function bucket(t: number, rx: number, tx: number, samples = 1): TrafficBucket {
  return { t, samples, rxAvg: rx, rxMin: rx, rxMax: rx, txAvg: tx, txMin: tx, txMax: tx, rxErrors: 0, txErrors: 0, rxDiscards: 0, txDiscards: 0 };
}

function fixture(mode: 'normal' | 'missing-b' | 'zero-b' | 'no-c' = 'normal') {
  const targets: Record<string, InterfaceTarget> = {
    a: interfaceTarget('a'),
    b: interfaceTarget('b'),
    c: interfaceTarget('c'),
  };
  const readBuckets = (id: string, window: ChartWindow): TrafficBucket[] => {
    const out: TrafficBucket[] = [];
    let index = 0;
    for (let t = window.fromMs; t < window.toMs; t += window.bucketMs, index += 1) {
      if (id === 'c' && mode === 'no-c') continue;
      if (id === 'b' && mode === 'missing-b' && (index === 7 || index === 8 || index === 9)) continue;
      const value = id === 'a' ? 10 : id === 'b' ? (mode === 'zero-b' ? 0 : 5) : 100;
      out.push(bucket(t, value, id === 'a' ? 1 : id === 'b' ? 2 : 9));
    }
    return out;
  };
  const source: ChartSeriesSource = {
    trafficRaw: vi.fn(async (id: string, window: ChartWindow) => readBuckets(id, window)),
    trafficHourly: vi.fn(async (_id: string, window: ChartWindow) => ({ buckets: readBuckets(_id, window), skipped: [] })),
    optical: vi.fn(async () => []),
    bgpPeer: vi.fn(async () => []),
    deviceUptime: vi.fn(async () => []),
    pppOnlineHistory: vi.fn(async () => []),
    capabilities: vi.fn(async (): Promise<ChartSourceCapabilities> => ({ hourlyTraffic: true, pppoeHistoryTable: false, demo: false })),
  };
  const inventory: ChartInventory = {
    getInterface: async (id) => targets[id] ?? null,
    getDevice: async (): Promise<DeviceTarget | null> => null,
    getBgpPeer: async (): Promise<BgpPeerTarget | null> => null,
    listSites: async () => ({ items: [], total: 0 }),
    listHosts: async () => ({ items: [], total: 0 }),
    listInterfaces: async () => ({ items: [], total: 0 }),
    listBgpPeers: async () => ({ items: [], total: 0 }),
  };
  const service = new ChartQueryService({
    source,
    inventory,
    operator: 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
    now: () => NOW,
  });
  return { source, service, request: (aggregates: Parameters<ChartQueryService['validate']>[0]['aggregates']) => ({
    fromMs: NOW - HOUR,
    toMs: NOW,
    tzOffsetMinutes: 0,
    maxDataPoints: 60,
    queries: [],
    ...(aggregates ? { aggregates } : {}),
  }) };
}

const aggregate = (sources: string[], metric: 'interface.traffic.rx_bps' | 'interface.traffic.tx_bps' = 'interface.traffic.rx_bps', refId = 'S1') => ({
  refId,
  operation: 'sum' as const,
  metric,
  sources: sources.map((interfaceId) => ({ interfaceId })),
});

describe('agregação multi-interface (soma real)', () => {
  it('soma RX e TX alinhados, remove fontes duplicadas e lê cada interface uma única vez', async () => {
    const { source, service, request } = fixture();
    const response = await service.query(
      request([
        aggregate(['a', 'b', 'a']),
        aggregate(['a', 'b'], 'interface.traffic.tx_bps', 'S2'),
      ]),
    );
    expect(source.trafficRaw).toHaveBeenCalledTimes(2);
    const [rx, tx] = response.results;
    expect(rx!.status).toBe('OK');
    expect(rx!.aggregate).toMatchObject({ operation: 'sum', memberCount: 2, duplicateSourcesRemoved: 1, noDataMembers: 0, incompleteBuckets: 0 });
    expect(rx!.points.length).toBeGreaterThan(0);
    expect(rx!.points.every(([, value]) => value === 15)).toBe(true);
    expect(tx!.points.every(([, value]) => value === 3)).toBe(true);
    expect(rx!.notes.join(' ')).toMatch(/duplicada/);
  });

  it('ausência de amostra vira lacuna, nunca zero; valor zero com amostra é válido', async () => {
    const missing = fixture('missing-b');
    const response = await missing.service.query(missing.request([aggregate(['a', 'b'])]));
    const result = response.results[0]!;
    expect(result.status).toBe('OK');
    expect(result.aggregate).toMatchObject({ memberCount: 2, incompleteBuckets: 2, emptyBuckets: 0, noDataMembers: 0, heldBuckets: 1 });
    expect(result.points.every(([, value]) => value === 15)).toBe(true);
    expect(result.gaps.length).toBeGreaterThanOrEqual(1);
    expect(result.coverage!.percent).toBeLessThan(100);
    expect(result.notes.join(' ')).toMatch(/cadência observada/);

    const zero = fixture('zero-b');
    const zeroResponse = await zero.service.query(zero.request([aggregate(['a', 'b'])]));
    const zeroResult = zeroResponse.results[0]!;
    expect(zeroResult.status).toBe('OK');
    expect(zeroResult.aggregate).toMatchObject({ incompleteBuckets: 0 });
    expect(zeroResult.points.every(([, value]) => value === 10)).toBe(true);
  });

  it('membro sem nenhuma amostra não é tratado como zero: sem pontos e motivo explícito', async () => {
    const { service, request } = fixture('no-c');
    const response = await service.query(request([aggregate(['a', 'b', 'c'])]));
    const result = response.results[0]!;
    expect(result.status).toBe('NO_DATA');
    expect(result.points).toEqual([]);
    expect(result.aggregate).toMatchObject({ memberCount: 3, noDataMembers: 1 });
    expect(result.aggregate!.incompleteBuckets).toBeGreaterThan(0);
    expect(result.notes.join(' ')).toMatch(/sem amostra/);
  });

  it('alvo ausente: UNAVAILABLE TARGET_NOT_FOUND sem soma parcial', async () => {
    const { service, request } = fixture();
    const response = await service.query(request([aggregate(['a', 'missing'])]));
    expect(response.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'TARGET_NOT_FOUND', points: [] });
  });

  it('validação rejeita métrica sem soma, agregação vazia, refId repetido e excesso de fontes', () => {
    const { service, request } = fixture();
    const base = request([aggregate(['a'])]);
    expect(service.validate({ ...base, aggregates: [{ ...aggregate(['a']), metric: 'interface.utilization.rx_percent' as never }] }).map((i) => i.path)).toContain('aggregates.0.metric');
    expect(service.validate({ ...base, aggregates: [{ ...aggregate([]), sources: [] }] }).map((i) => i.path)).toContain('aggregates.0.sources');
    expect(service.validate({ ...base, queries: [{ refId: 'S1', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'a' } }] }).map((i) => i.path)).toContain('aggregates.0.refId');
    const many = Array.from({ length: 32 }, (_, index) => ({ interfaceId: `i${index}` }));
    const tooMany = request([
      { refId: 'S1', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: many },
      { refId: 'S2', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: many },
    ]);
    expect(service.validate(tooMany).map((i) => i.path)).toContain('aggregates');
  });

  it('rota /resolve devolve IDs reais da instalação, sem IP de gerência, e /query aceita agregação', async () => {
    const hosts = [
      makeHost({
        id: 'dev-bras',
        hostname: 'NE40-BRAS-01',
        displayName: 'BRAS VTA',
        site: 'VTA',
        pppSupported: true,
        pppOnline: 22_938,
        pppUpdatedAt: new Date(NOW - 100_000).toISOString(),
        interfaces: [
          makeInterface({ id: 'if-up', deviceId: 'dev-bras', name: '100GE0/3/0', ifIndex: 10, alias: 'UPLINK', speedBps: 100e9 }),
          makeInterface({ id: 'if-cli', deviceId: 'dev-bras', name: '100GE0/3/1', ifIndex: 11, speedBps: 100e9 }),
        ],
      }),
    ];
    const demo = new DemoChartSource(async () => hosts);
    const service = new ChartQueryService({
      source: demo,
      inventory: demo,
      operator: 'IMPLANTAR',
      longHistoryEnabled: true,
      pppoeHistoryEnabled: false,
      pollIntervalSeconds: 60,
      opticalIntervalSeconds: 300,
    });
    const app = Fastify();
    registerChartsRoutes(app, { service, inventory: demo, resolver: demo, requireAuth: true, currentUser: async () => ({ id: 'u1', role: 'VIEWER' }) });
    await app.ready();
    const resolve = await app.inject({
      method: 'POST',
      url: '/api/charts/v1/resolve',
      payload: {
        devices: ['NE40-BRAS-01', 'NAO-EXISTE'],
        interfaces: [{ hostname: 'NE40-BRAS-01', name: '100GE0/3/0' }, { hostname: 'NE40-BRAS-01', name: 'NAO-EXISTE' }],
      },
    });
    expect(resolve.statusCode).toBe(200);
    expect(resolve.json()).toMatchObject({ operator: 'IMPLANTAR', missing: { devices: ['NAO-EXISTE'], interfaces: [{ hostname: 'NE40-BRAS-01', name: 'NAO-EXISTE' }] } });
    expect(resolve.json().interfaces[0]).toMatchObject({ id: 'if-up', hostname: 'NE40-BRAS-01', name: '100GE0/3/0', speedBps: 100e9, operStatus: 'UP' });
    expect(resolve.body).not.toContain('10.250.1.');

    const query = await app.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: {
        from: new Date(NOW - HOUR).toISOString(),
        to: new Date(NOW).toISOString(),
        tzOffsetMinutes: 0,
        maxDataPoints: 120,
        queries: [],
        aggregates: [aggregate(['if-up', 'if-cli'])],
      },
    });
    expect(query.statusCode).toBe(200);
    const result = query.json().results[0];
    expect(result).toMatchObject({ refId: 'S1', status: 'OK', aggregate: { operation: 'sum', memberCount: 2 } });
    expect(result.points.length).toBeGreaterThan(0);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: { from: new Date(NOW - HOUR).toISOString(), to: new Date(NOW).toISOString(), queries: [], aggregates: [{ ...aggregate(['if-up']), metric: 'interface.traffic.rx_bps' }], extra: 1 },
    });
    expect(invalid.statusCode).toBe(400);
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/resolve')).toBe(false);
    await app.close();
  });
});
