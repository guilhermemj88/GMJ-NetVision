import { describe, expect, it, vi } from 'vitest';
import { ChartQueryService, type ChartQueryServiceOptions, type NormalizedChartRequest } from './chart-query-service';
import type {
  ChartInventory,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartVirtualInterfaceLookup,
  ChartWindow,
  VirtualInterfaceTarget,
  VirtualTrafficBucket,
  VirtualTrafficResult,
} from './chart-source';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 86_400_000;

const VIRTUAL: VirtualInterfaceTarget = {
  id: 'vif-1',
  name: 'SEABORN-TOTAL',
  description: 'Soma das duas interfaces SEABORN',
  cadenceSeconds: 300,
  revisionVersion: 2,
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

function virtualBuckets(window: ChartWindow, overrides: Partial<VirtualTrafficBucket> = {}): VirtualTrafficBucket[] {
  const out: VirtualTrafficBucket[] = [];
  for (let t = window.fromMs; t < window.toMs; t += window.bucketMs) {
    out.push({
      t,
      samples: 2,
      rxAvg: 3000,
      rxMin: 2000,
      rxMax: 4000,
      txAvg: 9000,
      txMin: 8000,
      txMax: 10_000,
      ...overrides,
    });
  }
  return out;
}

function fakeSource(caps: Partial<ChartSourceCapabilities> = {}, overrides: Partial<ChartSeriesSource> = {}) {
  const source: ChartSeriesSource = {
    trafficRaw: vi.fn(async () => []),
    trafficHourly: vi.fn(async () => ({ buckets: [], skipped: [] })),
    optical: vi.fn(async () => []),
    bgpPeer: vi.fn(async () => []),
    deviceUptime: vi.fn(async () => []),
    pppOnlineHistory: vi.fn(async () => []),
    virtualTrafficRaw: vi.fn(async (_id: string, window: ChartWindow): Promise<VirtualTrafficResult> => ({ buckets: virtualBuckets(window), skipped: [] })),
    virtualTrafficHourly: vi.fn(async (_id: string, window: ChartWindow): Promise<VirtualTrafficResult> => ({ buckets: virtualBuckets(window), skipped: [] })),
    capabilities: vi.fn(async () => ({ hourlyTraffic: true, pppoeHistoryTable: false, demo: false, virtualInterfaces: true, ...caps })),
    ...overrides,
  };
  return source;
}

function lookup(target: VirtualInterfaceTarget | null = VIRTUAL): ChartVirtualInterfaceLookup {
  return { getQueryTarget: vi.fn(async (id: string) => (target && target.id === id ? target : null)) };
}

function service(source = fakeSource(), options: Partial<ChartQueryServiceOptions> = {}) {
  return new ChartQueryService({
    source,
    inventory,
    operator: 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
    virtualInterfaces: lookup(),
    now: () => NOW,
    ...options,
  });
}

const request = (queries: NormalizedChartRequest['queries'], spanMs = HOUR, extra: Partial<NormalizedChartRequest> = {}): NormalizedChartRequest => ({
  fromMs: NOW - spanMs,
  toMs: NOW,
  tzOffsetMinutes: 0,
  maxDataPoints: 500,
  queries,
  ...extra,
});

describe('ChartQueryService — interfaces virtuais', () => {
  it('consulta RX/TX virtuais com uma única leitura, cadência própria e sem notas técnicas no painel', async () => {
    const source = fakeSource();
    const response = await service(source).query(
      request([
        { refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } },
        { refId: 'TX', metric: 'virtual_interface.traffic.tx_bps', target: { virtualInterfaceId: 'vif-1' } },
      ]),
    );
    expect(source.virtualTrafficRaw).toHaveBeenCalledTimes(1);
    expect(source.virtualTrafficHourly).not.toHaveBeenCalled();
    expect(source.trafficRaw).not.toHaveBeenCalled();
    expect(response.results[0]).toMatchObject({
      refId: 'RX',
      metric: 'virtual_interface.traffic.rx_bps',
      status: 'OK',
      source: 'RAW',
      bucketSeconds: 300,
      resolutionSeconds: 300,
      target: { kind: 'VIRTUAL_INTERFACE', id: 'vif-1', label: 'SEABORN-TOTAL', deviceId: null, hostname: null, site: null },
      virtual: {
        virtualInterfaceId: 'vif-1',
        name: 'SEABORN-TOTAL',
        cadenceSeconds: 300,
        revisionVersion: 2,
        state: 'READY',
        fresh: true,
        membersExpected: 2,
        membersPresent: 2,
        alignedMembers: 0,
        sourceQuality: 'COMPLETE',
      },
      notes: [],
    });
    expect(response.results[0]!.aggregate).toBeUndefined();
    expect(response.results[0]!.points).toHaveLength(12);
    expect(response.results[0]!.points[0]![1]).toBe(3000);
    expect(response.results[1]!.points[0]![1]).toBe(9000);
    expect(response.results[1]!.notes).toEqual([]);
  });

  it('usa histórico horário próprio além de 7 dias e respeita a flag de histórico longo', async () => {
    const source = fakeSource();
    const long = await service(source).query(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }], 30 * DAY),
    );
    expect(source.virtualTrafficHourly).toHaveBeenCalledTimes(1);
    expect(long.results[0]).toMatchObject({ status: 'OK', source: 'HOURLY', notes: [] });
    expect(long.results[0]!.bucketSeconds! % 3600).toBe(0);

    const hourly = fakeSource();
    const disabled = await service(hourly, { longHistoryEnabled: false }).query(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }], 30 * DAY),
    );
    expect(disabled.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'LONG_HISTORY_DISABLED', points: [] });
    expect(hourly.virtualTrafficHourly).not.toHaveBeenCalled();
  });

  it('não transforma mínimo/máximo ausente de agregado aproximado em zero', async () => {
    const source = fakeSource({}, {
      virtualTrafficHourly: vi.fn(async (_id: string, window: ChartWindow): Promise<VirtualTrafficResult> => ({
        buckets: virtualBuckets(window, { rxMin: null, rxMax: null, txMin: null, txMax: null }),
        skipped: [],
      })),
    });
    const response = await service(source).query(
      request(
        [
          { refId: 'MIN', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' }, reducer: 'min' },
          { refId: 'AVG', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' }, reducer: 'avg' },
        ],
        30 * DAY,
      ),
    );
    expect(response.results[0]).toMatchObject({ status: 'NO_DATA', points: [] });
    expect(response.results[1]!.status).toBe('OK');
    expect(response.results[1]!.points.every(([, value]) => value === 3000)).toBe(true);
  });

  it('devolve indisponibilidade explícita para interface desativada/arquivada ou sem capacidade', async () => {
    const source = fakeSource();
    const disabled = await service(source, { virtualInterfaces: lookup({ ...VIRTUAL, enabled: false }) }).query(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }]),
    );
    expect(disabled.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'VIRTUAL_INTERFACE_UNAVAILABLE' });
    expect(source.virtualTrafficRaw).not.toHaveBeenCalled();

    const noCapability = fakeSource({ virtualInterfaces: false });
    const unavailable = await service(noCapability).query(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }]),
    );
    expect(unavailable.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'VIRTUAL_INTERFACE_UNAVAILABLE' });
    expect(noCapability.virtualTrafficRaw).not.toHaveBeenCalled();

    const demo = fakeSource({ demo: true, virtualInterfaces: false });
    const demoResult = await service(demo).query(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }]),
    );
    expect(demoResult.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'DEMO_MODE_UNSUPPORTED' });
  });

  it('catálogo expõe métricas virtuais sem alterar o catálogo físico', async () => {
    const available = await service(fakeSource()).catalog();
    const virtualEntries = available.metrics.filter((metric) => metric.entity === 'VIRTUAL_INTERFACE');
    expect(virtualEntries.map((entry) => entry.id)).toEqual(['virtual_interface.traffic.rx_bps', 'virtual_interface.traffic.tx_bps']);
    expect(virtualEntries.every((entry) => entry.available && entry.effectiveMaxRangeMs === 366 * DAY)).toBe(true);
    expect(available.metrics.filter((metric) => metric.entity !== 'VIRTUAL_INTERFACE')).toHaveLength(16);

    const noHistory = await service(fakeSource(), { longHistoryEnabled: false }).catalog();
    expect(noHistory.metrics.find((entry) => entry.id === 'virtual_interface.traffic.rx_bps')?.effectiveMaxRangeMs).toBe(7 * DAY);

    const demo = await service(fakeSource({ demo: true, virtualInterfaces: false })).catalog();
    expect(demo.metrics.find((entry) => entry.id === 'virtual_interface.traffic.rx_bps')).toMatchObject({ available: false, reason: 'DEMO_MODE_UNSUPPORTED' });
  });

  it('valida que métricas virtuais exigem exatamente o alvo virtualInterfaceId', async () => {
    const svc = service();
    const wrong = svc.validate(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }]),
    );
    expect(wrong).toEqual([{ path: 'queries.0.target', message: 'A métrica virtual_interface.traffic.rx_bps exige exatamente o alvo virtualInterfaceId.' }]);
    const right = svc.validate(
      request([{ refId: 'RX', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif-1' } }]),
    );
    expect(right).toEqual([]);
    const aggregate = svc.validate(
      request([], HOUR, {
        aggregates: [
          {
            refId: 'AGG',
            operation: 'sum',
            metric: 'virtual_interface.traffic.rx_bps',
            sources: [{ interfaceId: 'if-1' }],
          },
        ],
      }),
    );
    expect(aggregate.some((issue) => issue.path === 'aggregates.0.metric')).toBe(true);
  });
});
