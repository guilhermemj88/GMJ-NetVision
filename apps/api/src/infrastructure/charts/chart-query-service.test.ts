import { describe, expect, it, vi } from 'vitest';
import { ChartCache } from './chart-cache';
import { ChartQueryService, type ChartQueryServiceOptions, type NormalizedChartRequest } from './chart-query-service';
import type {
  BgpPeerTarget,
  ChartInventory,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartWindow,
  DeviceTarget,
  InterfaceTarget,
  TrafficBucket,
} from './chart-source';
import { HistoryBusyError, createHistoryQueryLimiter } from '../metrics-retention/history-query-guard';
import { HistoryStructureMissingError } from '../metrics-retention/history-reader';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const IFACE: InterfaceTarget = { id: 'if-1', name: '100GE0/3/0', alias: 'UPLINK', speedBps: 100e9, deviceId: 'dev-1', hostname: 'NE40-BRAS-01', site: 'VTA' };
const IFACE_NO_SPEED: InterfaceTarget = { ...IFACE, id: 'if-2', speedBps: null };
const DEVICE: DeviceTarget = {
  id: 'dev-1', hostname: 'NE40-BRAS-01', displayName: 'BRAS VTA', site: 'VTA', vendor: 'Huawei', model: 'NE40',
  cpuPercent: 17, lastPollingAt: new Date(NOW - 90_000), pppSupported: true, pppOnline: 22_938, pppUpdatedAt: new Date(NOW - 111_000),
};
const SWITCH: DeviceTarget = { ...DEVICE, id: 'dev-2', hostname: 'S6730', cpuPercent: null, pppSupported: false, pppOnline: null, pppUpdatedAt: null };
const PEER: BgpPeerTarget = { id: 'peer-1', peerAddress: '203.0.113.1', description: 'TRANSITO', deviceId: 'dev-1', hostname: 'NE40-BRAS-01', site: 'VTA' };

function trafficBuckets(window: ChartWindow, every = window.bucketMs): TrafficBucket[] {
  const out: TrafficBucket[] = [];
  for (let t = window.fromMs; t < window.toMs; t += every) {
    out.push({ t, samples: 1, rxAvg: 10e9, rxMin: 8e9, rxMax: 12e9, txAvg: 2e9, txMin: 1e9, txMax: 3e9, rxErrors: 1, txErrors: 0, rxDiscards: 2, txDiscards: 0 });
  }
  return out;
}

function fakeSource(overrides: Partial<ChartSeriesSource> = {}, caps: Partial<ChartSourceCapabilities> = {}) {
  const source: ChartSeriesSource = {
    trafficRaw: vi.fn(async (_id: string, window: ChartWindow) => trafficBuckets(window)),
    trafficHourly: vi.fn(async (_id: string, window: ChartWindow) => ({ buckets: trafficBuckets(window), skipped: [] })),
    optical: vi.fn(async () => []),
    bgpPeer: vi.fn(async (_id: string, window: ChartWindow) => [
      { t: window.fromMs, samples: 10, prefixes: { t: window.fromMs, samples: 10, avg: 950_000, min: 949_000, max: 951_000 }, establishedPercent: 90 },
    ]),
    deviceUptime: vi.fn(async () => []),
    pppOnlineHistory: vi.fn(async () => []),
    capabilities: vi.fn(async () => ({ hourlyTraffic: true, pppoeHistoryTable: false, demo: false, ...caps })),
    ...overrides,
  };
  return source;
}

const inventory: ChartInventory = {
  getInterface: async (id) => (id === IFACE.id ? IFACE : id === IFACE_NO_SPEED.id ? IFACE_NO_SPEED : null),
  getDevice: async (id) => (id === DEVICE.id ? DEVICE : id === SWITCH.id ? SWITCH : null),
  getBgpPeer: async (id) => (id === PEER.id ? PEER : null),
  listSites: async () => ({ items: [], total: 0 }),
  listHosts: async () => ({ items: [], total: 0 }),
  listInterfaces: async () => ({ items: [], total: 0 }),
  listBgpPeers: async () => ({ items: [], total: 0 }),
};

function service(source = fakeSource(), options: Partial<ChartQueryServiceOptions> = {}) {
  return new ChartQueryService({
    source,
    inventory,
    operator: 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
    now: () => NOW,
    ...options,
  });
}

const request = (queries: NormalizedChartRequest['queries'], spanMs = 6 * HOUR, extra: Partial<NormalizedChartRequest> = {}): NormalizedChartRequest => ({
  fromMs: NOW - spanMs,
  toMs: NOW,
  tzOffsetMinutes: -180,
  maxDataPoints: 500,
  queries,
  ...extra,
});

describe('ChartQueryService — planejamento', () => {
  it('até 7 dias: amostras originais (RAW); RX e TX da mesma interface = UMA leitura', async () => {
    const source = fakeSource();
    const response = await service(source).query(
      request([
        { refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } },
        { refId: 'B', metric: 'interface.traffic.tx_bps', target: { interfaceId: 'if-1' } },
        { refId: 'C', metric: 'interface.utilization.rx_percent', target: { interfaceId: 'if-1' } },
      ]),
    );
    expect(source.trafficRaw).toHaveBeenCalledTimes(1);
    expect(source.trafficHourly).not.toHaveBeenCalled();
    expect(response.results.map((result) => result.source)).toEqual(['RAW', 'RAW', 'RAW']);
    expect(response.results[0]!.points[0]![1]).toBe(10e9);
    expect(response.results[1]!.points[0]![1]).toBe(2e9);
    expect(response.results[2]!.points[0]![1]).toBeCloseTo(10, 6);
    expect(response.operator).toBe('IMPLANTAR');
  });

  it('além de 7 dias: agregados horários com intervalo múltiplo de 1 h', async () => {
    const source = fakeSource();
    const response = await service(source).query(request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }], 90 * DAY));
    expect(source.trafficHourly).toHaveBeenCalledTimes(1);
    expect(response.results[0]).toMatchObject({ source: 'HOURLY', status: 'OK' });
    expect(response.results[0]!.bucketSeconds! % 3600).toBe(0);
    expect(response.results[0]!.points.length).toBeLessThanOrEqual(500);
  });

  it('histórico longo desligado: indisponível com motivo (nenhuma leitura)', async () => {
    const source = fakeSource();
    const response = await service(source, { longHistoryEnabled: false }).query(
      request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }], 30 * DAY),
    );
    expect(response.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'LONG_HISTORY_DISABLED', points: [] });
    expect(source.trafficHourly).not.toHaveBeenCalled();
  });

  it('agregados ausentes no banco: HISTORY_STRUCTURE_MISSING', async () => {
    const response = await service(fakeSource({}, { hourlyTraffic: false })).query(
      request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }], 30 * DAY),
    );
    expect(response.results[0]!.reason).toBe('HISTORY_STRUCTURE_MISSING');
  });

  it('óptica/BGP/uptime acima de 30 dias: RANGE_EXCEEDS_METRIC_LIMIT, sem tocar no banco', async () => {
    const source = fakeSource();
    const response = await service(source).query(
      request(
        [
          { refId: 'A', metric: 'interface.optical.rx_dbm', target: { interfaceId: 'if-1' } },
          { refId: 'B', metric: 'bgp.peer.received_prefixes', target: { bgpPeerId: 'peer-1' } },
          { refId: 'C', metric: 'device.uptime.seconds', target: { deviceId: 'dev-1' } },
        ],
        31 * DAY,
      ),
    );
    expect(response.results.map((result) => result.reason)).toEqual(['RANGE_EXCEEDS_METRIC_LIMIT', 'RANGE_EXCEEDS_METRIC_LIMIT', 'RANGE_EXCEEDS_METRIC_LIMIT']);
    expect(source.optical).not.toHaveBeenCalled();
    expect(source.bgpPeer).not.toHaveBeenCalled();
  });

  it('óptica nunca agrupa abaixo da cadência óptica (300 s)', async () => {
    const source = fakeSource();
    await service(source).query(request([{ refId: 'A', metric: 'interface.optical.rx_dbm', target: { interfaceId: 'if-1' } }], HOUR));
    expect((source.optical as ReturnType<typeof vi.fn>).mock.calls[0]![1].bucketMs).toBe(300_000);
  });
});

describe('ChartQueryService — valores atuais e indisponibilidade explícita', () => {
  it('CPU: valor atual com idade, fonte CURRENT, nota de que não há histórico', async () => {
    const response = await service().query(request([{ refId: 'A', metric: 'device.cpu.percent', target: { deviceId: 'dev-1' } }]));
    expect(response.results[0]).toMatchObject({ status: 'OK', source: 'CURRENT', current: { value: 17, ageSeconds: 90 }, points: [] });
    expect(response.results[0]!.notes.join(' ')).toMatch(/sem histórico/i);
  });

  it('CPU nunca coletada: METRIC_NOT_COLLECTED (não 0)', async () => {
    const response = await service().query(request([{ refId: 'A', metric: 'device.cpu.percent', target: { deviceId: 'dev-2' } }]));
    expect(response.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'METRIC_NOT_COLLECTED', current: null });
  });

  it('PPP atual: valor do concentrador; switch sem contador → PPP_NOT_SUPPORTED', async () => {
    const response = await service().query(
      request([
        { refId: 'A', metric: 'device.ppp.online', target: { deviceId: 'dev-1' } },
        { refId: 'B', metric: 'device.ppp.online', target: { deviceId: 'dev-2' } },
      ]),
    );
    expect(response.results[0]!.current).toMatchObject({ value: 22_938, ageSeconds: 111 });
    expect(response.results[1]!.reason).toBe('PPP_NOT_SUPPORTED');
  });

  it('PPP histórico: flag desligada e migration pendente têm motivos distintos', async () => {
    const query = [{ refId: 'A', metric: 'device.ppp.online_history' as const, target: { deviceId: 'dev-1' } }];
    expect((await service().query(request(query))).results[0]!.reason).toBe('PPPOE_HISTORY_DISABLED');
    expect((await service(fakeSource(), { pppoeHistoryEnabled: true }).query(request(query))).results[0]!.reason).toBe('PPPOE_HISTORY_MIGRATION_PENDING');
  });

  it('utilização sem velocidade conhecida: NO_INTERFACE_SPEED (nunca divide por zero)', async () => {
    const response = await service().query(request([{ refId: 'A', metric: 'interface.utilization.tx_percent', target: { interfaceId: 'if-2' } }]));
    expect(response.results[0]!.reason).toBe('NO_INTERFACE_SPEED');
  });

  it('alvo inexistente (ou de outra instalação): TARGET_NOT_FOUND', async () => {
    const response = await service().query(request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'nao-existe' } }]));
    expect(response.results[0]).toMatchObject({ status: 'UNAVAILABLE', reason: 'TARGET_NOT_FOUND', target: null });
  });

  it('sem amostra no período: NO_DATA com lacuna cobrindo o período (nunca zeros)', async () => {
    const response = await service(fakeSource({ trafficRaw: vi.fn(async () => []) })).query(
      request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }]),
    );
    expect(response.results[0]).toMatchObject({ status: 'NO_DATA', points: [], coverage: { percent: 0 } });
    expect(response.results[0]!.gaps).toHaveLength(1);
  });

  it('BGP: prefixos e percentual Established da mesma leitura', async () => {
    const source = fakeSource();
    const response = await service(source).query(
      request([
        { refId: 'A', metric: 'bgp.peer.received_prefixes', target: { bgpPeerId: 'peer-1' }, reducer: 'min' },
        { refId: 'B', metric: 'bgp.peer.established_percent', target: { bgpPeerId: 'peer-1' } },
      ]),
    );
    expect(source.bgpPeer).toHaveBeenCalledTimes(1);
    expect(response.results[0]!.points[0]![1]).toBe(949_000);
    expect(response.results[1]!.points[0]![1]).toBe(90);
    expect(response.results[0]!.target!.label).toContain('203.0.113.1');
  });
});

describe('ChartQueryService — carga, cache e falhas', () => {
  it('cache: segunda consulta igual dentro do TTL não lê o banco', async () => {
    const source = fakeSource();
    const svc = service(source, { cache: new ChartCache({ now: () => NOW }) });
    const query = request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }]);
    await svc.query(query);
    const second = await svc.query(query);
    expect(source.trafficRaw).toHaveBeenCalledTimes(1);
    expect(second.results[0]!.cached).toBe(true);
  });

  it('falha NÃO entra no cache', async () => {
    let calls = 0;
    const source = fakeSource({
      trafficRaw: vi.fn(async (_id: string, window: ChartWindow) => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('canceling statement due to statement timeout'), { meta: { code: '57014' } });
        return trafficBuckets(window);
      }),
    });
    const svc = service(source);
    const query = request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }]);
    expect((await svc.query(query)).results[0]).toMatchObject({ status: 'ERROR', reason: 'TIMEOUT' });
    expect((await svc.query(query)).results[0]!.status).toBe('OK');
  });

  it('limitador cheio: BUSY por série, sem derrubar as demais', async () => {
    const limiter = { run: vi.fn(async () => { throw new HistoryBusyError(); }) };
    const response = await service(fakeSource(), { limiter }).query(
      request([
        { refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } },
        { refId: 'B', metric: 'device.cpu.percent', target: { deviceId: 'dev-1' } },
      ]),
    );
    expect(response.results[0]!.reason).toBe('BUSY');
    expect(response.results[1]!.status).toBe('OK');
  });

  it('estrutura de agregados ausente detectada na leitura: indisponível', async () => {
    const source = fakeSource({ trafficHourly: vi.fn(async () => { throw new HistoryStructureMissingError(); }) });
    const response = await service(source).query(request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }], 30 * DAY));
    expect(response.results[0]!.reason).toBe('HISTORY_STRUCTURE_MISSING');
  });

  it('erro inesperado: READ_FAILED sem detalhes do erro na resposta', async () => {
    const log = vi.fn();
    const source = fakeSource({ trafficRaw: vi.fn(async () => { throw new Error('relation "X" ... SELECT secret'); }) });
    const response = await service(source, { log }).query(request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }]));
    expect(response.results[0]).toMatchObject({ status: 'ERROR', reason: 'READ_FAILED' });
    expect(JSON.stringify(response)).not.toContain('SELECT');
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('concorrência real: nunca mais que 3 leituras simultâneas', async () => {
    let active = 0;
    let peak = 0;
    const source = fakeSource({
      trafficRaw: vi.fn(async (_id: string, window: ChartWindow) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return trafficBuckets(window);
      }),
    });
    const ids = Array.from({ length: 12 }, (_, index) => `if-${index}`);
    const local: ChartInventory = { ...inventory, getInterface: async (id) => ({ ...IFACE, id }) };
    const svc = service(source, { inventory: local, limiter: createHistoryQueryLimiter({ maxConcurrent: 3, maxQueued: 100, queueTimeoutMs: 5_000 }) });
    await svc.query(request(ids.map((id, index) => ({ refId: `R${index}`, metric: 'interface.traffic.rx_bps' as const, target: { interfaceId: id } }))));
    expect(peak).toBeLessThanOrEqual(3);
    expect(source.trafficRaw).toHaveBeenCalledTimes(12);
  });
});

describe('ChartQueryService — validação semântica', () => {
  it('período fora dos limites, agregação inválida, alvo errado e refId repetido', () => {
    const svc = service();
    const issues = svc.validate({
      fromMs: NOW - 400 * DAY,
      toMs: NOW,
      tzOffsetMinutes: 0,
      maxDataPoints: 500,
      queries: [
        { refId: 'A', metric: 'interface.errors.rx', target: { interfaceId: 'if-1' }, reducer: 'avg' },
        { refId: 'A', metric: 'interface.traffic.rx_bps', target: { deviceId: 'dev-1' } },
        { refId: 'C', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1', deviceId: 'dev-1' } },
      ],
    });
    const paths = issues.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(['from', 'queries.0.reducer', 'queries.1.refId', 'queries.1.target', 'queries.2.target']));
  });

  it('período mínimo de 15 min', () => {
    expect(service().validate(request([{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-1' } }], 5 * MIN)).map((issue) => issue.path)).toEqual(['from']);
  });

  it('catálogo reflete a capacidade da instalação', async () => {
    const catalog = await service(fakeSource({}, { hourlyTraffic: false })).catalog();
    const rx = catalog.metrics.find((metric) => metric.id === 'interface.traffic.rx_bps')!;
    const ppp = catalog.metrics.find((metric) => metric.id === 'device.ppp.online_history')!;
    expect(rx).toMatchObject({ available: true, effectiveMaxRangeMs: 7 * DAY });
    expect(ppp).toMatchObject({ available: false, reason: 'PPPOE_HISTORY_DISABLED' });
    expect(catalog.operator).toBe('IMPLANTAR');
  });
});
