import { describe, expect, it, vi } from 'vitest';
import type { ChartDashboardDefinition, ChartPanelDefinition } from '@gmj/shared';
import { ChartDashboardService } from '../chart-dashboards/chart-dashboard-service';
import { InMemoryChartDashboardRepository } from '../chart-dashboards/chart-dashboard-repository';
import type { ChartInventory, ChartSeriesSource, InterfaceTarget, VirtualTrafficResult } from '../charts/chart-source';
import { ChartQueryService } from '../charts/chart-query-service';
import { InMemoryVirtualInterfaceRepository } from './in-memory-virtual-interface-repository';
import type { VirtualInterfaceDataSource, VirtualMemberHourlySample, VirtualMemberTrafficSample } from './virtual-interface-data-source';
import { VirtualInterfaceService, type VirtualInterfaceUser } from './virtual-interface-service';
import { VirtualInterfaceConversionService } from './virtual-interface-conversion-service';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const HOUR = 3_600_000;
const CADENCE = 300_000;
const ADMIN: VirtualInterfaceUser = { id: 'admin-1', role: 'ADMIN', name: 'Admin' };
const VIEWER: VirtualInterfaceUser = { id: 'viewer-1', role: 'VIEWER', name: 'Viewer' };

class FakeSource implements VirtualInterfaceDataSource {
  raw = new Map<string, VirtualMemberTrafficSample[]>();

  add(interfaceId: string, rxBps: number, txBps: number, fromMs = NOW - 3 * 24 * HOUR, toMs = NOW + 2 * HOUR): void {
    const rows: VirtualMemberTrafficSample[] = [];
    for (let t = Math.ceil(fromMs / CADENCE) * CADENCE; t < toMs; t += CADENCE) rows.push({ interfaceId, timestamp: t, rxBps, txBps });
    this.raw.set(interfaceId, rows);
  }

  async memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit = 250_000): Promise<VirtualMemberTrafficSample[]> {
    const ids = new Set(interfaceIds);
    return [...this.raw.entries()]
      .filter(([id]) => ids.has(id))
      .flatMap(([, rows]) => rows)
      .filter((row) => row.timestamp >= fromMs && row.timestamp < toMs)
      .sort((left, right) => left.timestamp - right.timestamp)
      .slice(0, limit);
  }

  async memberHourlyRows(_interfaceIds: readonly string[], _fromMs: number, _toMs: number, _rawCutoffMs: number): Promise<VirtualMemberHourlySample[]> {
    return [];
  }
}

const INTERFACES: Record<string, InterfaceTarget> = {
  'if-1': { id: 'if-1', name: '100GE0/1', alias: 'TUDDO-A', description: 'TUDDO', speedBps: 100e9, deviceId: 'dev-1', hostname: 'MX204-1', site: 'VTA' },
  'if-2': { id: 'if-2', name: '100GE0/2', alias: 'TUDDO-B', description: 'TUDDO', speedBps: 100e9, deviceId: 'dev-2', hostname: 'MX204-2', site: 'VTA' },
  'if-3': { id: 'if-3', name: '100GE0/3', alias: 'SEABORN-A', description: 'SEABORN', speedBps: 100e9, deviceId: 'dev-1', hostname: 'MX204-1', site: 'VTA' },
};

const inventory: ChartInventory = {
  getInterface: async (id) => INTERFACES[id] ?? null,
  getDevice: async () => null,
  getBgpPeer: async () => null,
  listSites: async () => ({ items: [], total: 0 }),
  listHosts: async () => ({ items: [], total: 0 }),
  listInterfaces: async () => ({ items: [], total: 0 }),
  listBgpPeers: async () => ({ items: [], total: 0 }),
};

const MEMBER_VALUES: Record<string, { rx: number; tx: number }> = {
  'if-1': { rx: 1000, tx: 4000 },
  'if-2': { rx: 2000, tx: 5000 },
  'if-3': { rx: 7000, tx: 8000 },
};

function makePhysicalSource(aggregateOverrides: Record<string, number> = {}) {
  const source: ChartSeriesSource = {
    trafficRaw: vi.fn(async (interfaceId: string, window) => {
      const values = MEMBER_VALUES[interfaceId] ?? { rx: 0, tx: 0 };
      const out = [];
      for (let t = window.fromMs; t < window.toMs; t += window.bucketMs) {
        out.push({
          t,
          samples: 1,
          rxAvg: values.rx + (aggregateOverrides[interfaceId] ?? 0),
          rxMin: values.rx + (aggregateOverrides[interfaceId] ?? 0),
          rxMax: values.rx + (aggregateOverrides[interfaceId] ?? 0),
          txAvg: values.tx + (aggregateOverrides[interfaceId] ?? 0),
          txMin: values.tx + (aggregateOverrides[interfaceId] ?? 0),
          txMax: values.tx + (aggregateOverrides[interfaceId] ?? 0),
          rxErrors: 0,
          txErrors: 0,
          rxDiscards: 0,
          txDiscards: 0,
        });
      }
      return out;
    }),
    trafficHourly: vi.fn(async () => ({ buckets: [], skipped: [] })),
    optical: vi.fn(async () => []),
    bgpPeer: vi.fn(async () => []),
    deviceUptime: vi.fn(async () => []),
    pppOnlineHistory: vi.fn(async () => []),
    virtualTrafficRaw: vi.fn(async (virtualInterfaceId: string, window): Promise<VirtualTrafficResult> => {
      const samples = await repository.listSamples('IMPLANTAR', virtualInterfaceId, new Date(window.fromMs), new Date(window.toMs));
      const buckets = samples.map((sample) => ({
        t: sample.timestamp.getTime(),
        samples: 1,
        rxAvg: sample.rxBps,
        rxMin: sample.rxBps,
        rxMax: sample.rxBps,
        txAvg: sample.txBps,
        txMin: sample.txBps,
        txMax: sample.txBps,
      }));
      return { buckets, skipped: [] };
    }),
    virtualTrafficHourly: vi.fn(async () => ({ buckets: [], skipped: [] })),
    capabilities: vi.fn(async () => ({ hourlyTraffic: true, pppoeHistoryTable: false, demo: false, virtualInterfaces: true })),
  };
  return source;
}

let repository: InMemoryVirtualInterfaceRepository;

function panel(id: string, title: string, memberIds: string[], extra: Partial<ChartPanelDefinition> = {}): ChartPanelDefinition {
  return {
    id,
    type: 'timeseries',
    title,
    gridPos: { x: 0, y: 2, w: 12, h: 6 },
    sectionId: 'sec-1',
    compare: 'on',
    time: { from: 'now-12h', to: 'now' },
    refresh: '5m',
    queries: [],
    aggregates: [
      { refId: 'RX', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: memberIds.map((interfaceId) => ({ interfaceId })), legend: `${title} RX` },
      { refId: 'TX', operation: 'sum', metric: 'interface.traffic.tx_bps', sources: memberIds.map((interfaceId) => ({ interfaceId })), legend: `${title} TX` },
    ],
    fieldConfig: { unit: 'bps', decimals: 2, series: [{ refId: 'RX', color: '#123456', lineWidth: 2 }, { refId: 'TX', color: '#654321' }] },
    ...extra,
  };
}

function definition(title: string, panels: ChartPanelDefinition[]): ChartDashboardDefinition {
  return {
    schemaVersion: 2,
    uid: 'dash-1',
    title,
    time: { from: 'now-24h', to: 'now' },
    refresh: '1m',
    compare24h: true,
    variables: [],
    sections: [{ id: 'sec-1', title: 'TUDDO', collapsible: true }],
    panels,
  };
}

async function setup(options: { aggregateOverrides?: Record<string, number>; createVirtual?: boolean } = {}) {
  repository = new InMemoryVirtualInterfaceRepository();
  const source = new FakeSource();
  source.add('if-1', 1000, 4000);
  source.add('if-2', 2000, 5000);
  source.add('if-3', 7000, 8000);
  const virtualService = new VirtualInterfaceService({
    repository,
    source,
    inventory,
    operator: 'IMPLANTAR',
    pollIntervalSeconds: 60,
    now: () => NOW,
  });
  const physicalSource = makePhysicalSource(options.aggregateOverrides);
  const query = new ChartQueryService({
    source: physicalSource,
    inventory,
    operator: 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
    virtualInterfaces: virtualService,
    now: () => NOW,
  });
  const dashboards = new ChartDashboardService({
    repository: new InMemoryChartDashboardRepository(),
    operator: 'IMPLANTAR',
    now: () => NOW,
  });
  const conversion = new VirtualInterfaceConversionService({
    operator: 'IMPLANTAR',
    dashboards,
    virtualInterfaces: virtualService,
    inventory,
    query,
    now: () => NOW,
  });
  const dashboard = await dashboards.create(ADMIN, {
    title: 'UPLINKS BGP',
    description: null,
    visibility: 'SHARED',
    definition: definition('UPLINKS BGP', [
      panel('p-tuddo', 'Tráfego agregado · TUDDO', ['if-1', 'if-2']),
      {
        id: 'p-other',
        type: 'timeseries',
        title: 'Outro painel',
        gridPos: { x: 0, y: 8, w: 12, h: 6 },
        sectionId: 'sec-1',
        queries: [{ refId: 'Q', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-3' } }],
      },
    ]),
  });
  const seededVirtual = options.createVirtual
    ? await virtualService.create(ADMIN, { name: 'TUDDO-TOTAL', members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }] })
    : null;
  return { source, virtualService, physicalSource, query, dashboards, conversion, dashboard, seededVirtual };
}

describe('VirtualInterfaceConversionService', () => {
  it('lista candidatos agrupados, priorizados e sem duplicar agregações idênticas', async () => {
    const { conversion, dashboards, dashboard: baseDashboard } = await setup();
    const second = await dashboards.create(ADMIN, {
      title: 'CLIENTES',
      description: null,
      visibility: 'SHARED',
      definition: definition('CLIENTES', [panel('p-tuddo-2', 'Tráfego TUDDO', ['if-2', 'if-1'])]),
    });

    const result = await conversion.candidates(ADMIN);
    expect(result.operator).toBe('IMPLANTAR');
    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    expect(candidate.membersKey).toBe(candidate.key);
    expect(candidate.priority).toBe('PRIORITY');
    expect(candidate.priorityProvider).toBe('TUDDO');
    expect(candidate.suggestedName).toBe('TUDDO-TOTAL');
    expect(candidate.memberIds).toEqual(['if-1', 'if-2']);
    expect(candidate.dashboardCount).toBe(2);
    expect(candidate.panelCount).toBe(4);
    expect(new Set(candidate.panels.map((item) => item.dashboardId))).toEqual(new Set([second.id, baseDashboard.id]));
    expect(candidate.existingVirtualInterface).toBeNull();
    await expect(conversion.candidates(VIEWER)).rejects.toMatchObject({ status: 403, code: 'CHARTS_FORBIDDEN' });
  });

  it('valida equivalência sem criar nada e aplica somente com confirmação preservando o painel', async () => {
    const { conversion, dashboards, virtualService, dashboard } = await setup();
    const candidate = (await conversion.candidates(ADMIN)).candidates[0]!;

    const validation = await conversion.validate(ADMIN, candidate.key);
    expect(validation).toMatchObject({ ok: true, virtualInterfaceId: null });
    expect(validation.checks.map((check) => check.status)).toEqual(['OK', 'OK']);
    expect((await virtualService.list(ADMIN)).interfaces).toHaveLength(0);

    await expect(conversion.apply(ADMIN, { candidateKey: candidate.key, confirm: false as unknown as true })).rejects.toMatchObject({
      status: 400,
      code: 'VIRTUAL_CONVERSION_CONFIRM_REQUIRED',
    });

    const applied = await conversion.apply(ADMIN, { candidateKey: candidate.key, confirm: true });
    expect(applied.virtualInterface.name).toBe('TUDDO-TOTAL');
    expect(applied.validation.ok).toBe(true);
    expect(applied.updatedDashboards).toEqual([{ id: dashboard.id, title: 'UPLINKS BGP', version: 2, panelsConverted: 2 }]);
    expect(applied.skippedDashboards).toEqual([]);

    const updated = await dashboards.get(ADMIN, dashboard.id);
    const convertedPanel = updated.definition.panels.find((item) => item.id === 'p-tuddo')!;
    const untouched = updated.definition.panels.find((item) => item.id === 'p-other')!;
    expect(convertedPanel.aggregates).toBeUndefined();
    expect(convertedPanel.queries.map((queryItem) => queryItem.metric)).toEqual(['virtual_interface.traffic.rx_bps', 'virtual_interface.traffic.tx_bps']);
    expect(convertedPanel.queries.every((queryItem) => queryItem.target.virtualInterfaceId === applied.virtualInterface.id)).toBe(true);
    expect(convertedPanel.queries.map((queryItem) => queryItem.refId)).toEqual(['RX', 'TX']);
    expect(convertedPanel.fieldConfig).toEqual({
      unit: 'bps',
      decimals: 2,
      series: [{ refId: 'RX', color: '#123456', lineWidth: 2 }, { refId: 'TX', color: '#654321' }],
    });
    expect(convertedPanel.title).toBe('Tráfego agregado · TUDDO');
    expect(convertedPanel.gridPos).toEqual({ x: 0, y: 2, w: 12, h: 6 });
    expect(convertedPanel.sectionId).toBe('sec-1');
    expect(convertedPanel.compare).toBe('on');
    expect(convertedPanel.time).toEqual({ from: 'now-12h', to: 'now' });
    expect(convertedPanel.refresh).toBe('5m');
    expect(untouched).toEqual(dashboard.definition.panels.find((item) => item.id === 'p-other'));

    // Depois de convertido não há mais candidato (e reaproveitar não cria virtual duplicada).
    expect((await conversion.candidates(ADMIN)).candidates).toHaveLength(0);
    // O mesmo conjunto pode ser reutilizado explicitamente se a agregação voltar a existir.
    const reused = await virtualService.findActiveByMembersKey(candidate.membersKey);
    expect(reused?.id).toBe(applied.virtualInterface.id);
  });

  it('reaproveita interface virtual ativa equivalente em vez de criar duplicata', async () => {
    const { conversion, dashboard, seededVirtual } = await setup({ createVirtual: true });
    const candidate = (await conversion.candidates(ADMIN)).candidates[0]!;
    expect(candidate.existingVirtualInterface).toMatchObject({ id: seededVirtual!.id, status: 'READY' });
    const validation = await conversion.validate(ADMIN, candidate.key);
    expect(validation).toMatchObject({ ok: true, virtualInterfaceId: seededVirtual!.id });
    const applied = await conversion.apply(ADMIN, { candidateKey: candidate.key, confirm: true, virtualInterfaceId: seededVirtual!.id });
    expect(applied.virtualInterface.id).toBe(seededVirtual!.id);
    expect(applied.updatedDashboards[0]).toMatchObject({ id: dashboard.id, panelsConverted: 2 });
  });

  it('não converte quando a equivalência falha, arquiva a interface criada e mantém o dashboard intacto', async () => {
    const { conversion, dashboards, dashboard } = await setup({ aggregateOverrides: { 'if-2': 500 } });
    const candidate = (await conversion.candidates(ADMIN)).candidates[0]!;
    const validation = await conversion.validate(ADMIN, candidate.key);
    expect(validation.ok).toBe(false);
    expect(validation.checks.every((check) => check.status === 'MISMATCH')).toBe(true);
    expect(validation.checks[0]!.maxAbsDifference).toBeGreaterThan(0);

    await expect(conversion.apply(ADMIN, { candidateKey: candidate.key, confirm: true })).rejects.toMatchObject({
      status: 422,
      code: 'VIRTUAL_CONVERSION_NOT_EQUIVALENT',
    });
    const unchanged = await dashboards.get(ADMIN, dashboard.id);
    expect(unchanged.version).toBe(1);
    expect(unchanged.definition.panels.find((item) => item.id === 'p-tuddo')!.aggregates).toHaveLength(2);
    const active = await conversion.candidates(ADMIN);
    expect(active.candidates[0]?.existingVirtualInterface).toBeNull();
  });

  it('rejeita virtualInterfaceId que não corresponde à composição e exige ADMIN', async () => {
    const { conversion, seededVirtual } = await setup({ createVirtual: true });
    const candidate = (await conversion.candidates(ADMIN)).candidates[0]!;
    await expect(conversion.validate(VIEWER, candidate.key)).rejects.toMatchObject({ status: 403, code: 'CHARTS_FORBIDDEN' });
    await expect(conversion.apply(ADMIN, { candidateKey: candidate.key, confirm: true, virtualInterfaceId: 'vif-outra' })).rejects.toMatchObject({
      status: 409,
      code: 'VIRTUAL_CONVERSION_VIRTUAL_MISMATCH',
    });
    expect(seededVirtual).not.toBeNull();
  });
});
