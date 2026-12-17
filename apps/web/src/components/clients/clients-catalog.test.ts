import { describe, expect, it } from 'vitest';
import type { ChartResolveResponse } from '@gmj/shared';
import { CLIENTS_CATALOGS } from './catalogs';
import {
  clientsCatalogFor,
  clientsCatalogSelectors,
  resolveClientsCatalog,
  type ClientsCatalog,
} from './clients-catalog';

const catalog = CLIENTS_CATALOGS.IMPLANTAR as ClientsCatalog;

describe('catálogo declarativo CLIENTES — IMPLANTAR', () => {
  it('mantém o catálogo isolado por operadora e reutilizável por perfil', () => {
    expect(clientsCatalogFor('IMPLANTAR', CLIENTS_CATALOGS)).toBe(catalog);
    expect(clientsCatalogFor('implantar', CLIENTS_CATALOGS)).toBe(catalog);
    expect(clientsCatalogFor('SPEEDYWAY', CLIENTS_CATALOGS)).toBeNull();
    expect(Object.keys(CLIENTS_CATALOGS)).toEqual(['IMPLANTAR']);
  });

  it('cobre os 95 painéis reproduzíveis/parciais e mantém os 4 dependentes fora da página', () => {
    expect(catalog.panels).toHaveLength(95);
    expect(catalog.panels.filter((panel) => panel.section === 'summary')).toHaveLength(12);
    expect(catalog.panels.filter((panel) => panel.section === 'top')).toHaveLength(8);
    expect(catalog.panels.filter((panel) => panel.section === 'links')).toHaveLength(74);
    expect(catalog.panels.filter((panel) => panel.section === 'footer')).toHaveLength(1);
    expect(catalog.row48).toHaveLength(26);
    expect(catalog.pending).toHaveLength(39);
    const ids = new Set(catalog.panels.map((panel) => panel.id));
    for (const dependent of ['244', '212', '246', '277']) expect(ids.has(dependent)).toBe(false);
    expect(ids.has('301')).toBe(true);
    expect(catalog.pppoeHost).toBe('BHE-VTA-NE40-BRAS-01');
    expect(catalog.defaults).toEqual({ time: { from: 'now-24h', to: 'now' }, refresh: '1m' });
  });

  it('não substitui sumSeries pelo lado ativo: 301, 149, 112 e 271 são agregações reais com fontes distintas', () => {
    const byId = new Map(catalog.panels.map((panel) => [panel.id, panel]));
    for (const id of ['301', '149', '112', '271']) {
      const panel = byId.get(id)!;
      expect(panel.aggregates?.length, `agregados de ${id}`).toBeGreaterThan(0);
      for (const aggregate of panel.aggregates ?? []) {
        expect(aggregate.operation).toBe('sum');
        const keys = aggregate.sources.map((source) => `${source.host}\u0000${source.interface}`);
        expect(new Set(keys).size).toBe(keys.length);
      }
    }
    const total = byId.get('301')!;
    expect(total.aggregates?.map((item) => item.metric)).toEqual(['interface.traffic.rx_bps', 'interface.traffic.tx_bps']);
    for (const aggregate of total.aggregates ?? []) expect(aggregate.sources).toHaveLength(24);
    expect(byId.get('149')!.aggregates![0]!.sources).toHaveLength(4);
    expect(byId.get('112')!.aggregates![0]!.metric).toBe('interface.traffic.tx_bps');
    expect(byId.get('112')!.aggregates![0]!.sources).toHaveLength(4);
    expect(byId.get('271')!.aggregates![0]!.metric).toBe('interface.traffic.tx_bps');
    expect(byId.get('271')!.aggregates![0]!.sources).toHaveLength(4);
  });

  it('mantém os 6 painéis timeShift como parciais e sem o alvo -24h', () => {
    const byId = new Map(catalog.panels.map((panel) => [panel.id, panel]));
    for (const id of ['299', '297', '81', '148', '300', '106']) {
      const panel = byId.get(id)!;
      expect(panel.compatibility).toBe('PARTIAL');
      expect(panel.limitation).toMatch(/timeShift/);
      const metrics = [...(panel.queries ?? []).map((query) => query.metric), ...(panel.aggregates ?? []).map((aggregate) => aggregate.metric)];
      expect(metrics.length).toBeGreaterThan(0);
      expect(metrics.every((metric) => metric === 'interface.traffic.rx_bps' || metric === 'interface.traffic.tx_bps')).toBe(true);
    }
  });

  it('resolve todos os seletores reais da operadora e não inventa ID para interface ausente', () => {
    const selectors = clientsCatalogSelectors(catalog);
    expect(selectors.devices).toHaveLength(17);
    expect(selectors.interfaces).toHaveLength(144);
    expect(selectors.devices.length + selectors.interfaces.length).toBeLessThanOrEqual(256);
    const resolution: ChartResolveResponse = {
      operator: 'IMPLANTAR',
      devices: selectors.devices.map((hostname, index) => ({
        selector: hostname,
        id: `dev-${index}`,
        hostname,
        displayName: hostname,
        vendor: null,
        model: null,
        site: null,
        status: 'UP',
        lastPollingAt: '2026-12-16T16:30:00.000Z',
        pppSupported: hostname === 'BHE-VTA-NE40-BRAS-01',
        pppOnline: hostname === 'BHE-VTA-NE40-BRAS-01' ? 22_920 : null,
        pppUpdatedAt: '2026-12-16T16:17:00.000Z',
      })),
      interfaces: selectors.interfaces.map((selector, index) => ({
        selector: { hostname: selector.host, name: selector.interface },
        id: `if-${index}`,
        deviceId: 'dev-0',
        hostname: selector.host,
        name: selector.interface,
        alias: null,
        speedBps: 100e9,
        operStatus: 'UP',
        adminStatus: 'UP',
        rxPowerDbm: null,
        txPowerDbm: null,
        opticalUpdatedAt: null,
      })),
      missing: { devices: [], interfaces: [] },
    };
    const resolved = resolveClientsCatalog(catalog, resolution, '2026-12-16T16:35:00.000Z');
    expect(resolved.operator).toBe('IMPLANTAR');
    expect(resolved.pppoeDeviceId).toBe(`dev-${selectors.devices.indexOf('BHE-VTA-NE40-BRAS-01')}`);
    expect(resolved.panels.every((panel) => !panel.missing?.length)).toBe(true);
    const total = resolved.footer[0]!;
    expect(total.chartPanel?.queries).toEqual([]);
    expect(total.chartPanel?.aggregates).toHaveLength(2);
    expect(total.chartPanel?.aggregates?.[0]!.sources).toHaveLength(24);
    const ppp = resolved.links.find((panel) => panel.spec.id === '26')!;
    expect(ppp.chartPanel?.type).toBe('stat');
    expect(ppp.chartPanel?.queries[0]!.target.deviceId).toBe(resolved.pppoeDeviceId);
    expect(resolved.row48.filter((panel) => panel.spec.kind === 'status')).toHaveLength(18);
    expect(resolved.row48.filter((panel) => panel.spec.pppoe)).toHaveLength(1);
    expect(resolved.row48.filter((panel) => panel.spec.compatibility === 'DEPENDENT')).toHaveLength(7);

    const withoutFirstInterface = {
      ...resolution,
      interfaces: resolution.interfaces.slice(1),
      missing: { devices: [], interfaces: [resolution.interfaces[0]!.selector] },
    };
    const partial = resolveClientsCatalog(catalog, withoutFirstInterface);
    expect(partial.panels.some((panel) => (panel.missing?.length ?? 0) > 0)).toBe(true);
  });
});
