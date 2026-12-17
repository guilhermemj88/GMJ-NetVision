import { describe, expect, it } from 'vitest';
import type { ChartResolveResponse } from '@gmj/shared';
import {
  buildUplinksSessions,
  resolveUplinksGroups,
  resolveUplinksLinks,
  summarizeUplinks,
  uplinksResolveSelectors,
  type UplinksResolvedGroup,
} from './uplinks-model';
import { buildAllUplinksPanels, buildUplinksGroupPanels } from './uplinks-panels';
import { IMPLANTAR_UPLINKS_BGP_PROFILE, UPLINKS_PRIMARY_HOST_ORDER } from './catalogs/implantar';
import { IMPLANTAR_BGP_PEERS_FIXTURE } from './uplinks-implantar.fixture';

const NOW = Date.parse('2026-12-16T16:35:00.000Z');

function buildResolvedGroups(): UplinksResolvedGroup[] {
  const sessions = buildUplinksSessions(IMPLANTAR_BGP_PEERS_FIXTURE, IMPLANTAR_UPLINKS_BGP_PROFILE, NOW, UPLINKS_PRIMARY_HOST_ORDER);
  const grouped = resolveUplinksGroups(IMPLANTAR_UPLINKS_BGP_PROFILE, sessions);
  const selectors = uplinksResolveSelectors(grouped.groups);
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
      lastPollingAt: new Date(NOW - 60_000).toISOString(),
      pppSupported: false,
      pppOnline: null,
      pppUpdatedAt: null,
    })),
    interfaces: selectors.interfaces.map((selector, index) => ({
      selector,
      id: `${selector.hostname}::${selector.name}`,
      deviceId: `dev-${index}`,
      hostname: selector.hostname,
      name: selector.name,
      alias: selector.name,
      speedBps: selector.hostname.includes('NE8') || selector.hostname.includes('F1A') ? 300e9 : 100e9,
      operStatus: 'UP',
      adminStatus: 'UP',
      rxPowerDbm: -3.2,
      txPowerDbm: -2.1,
      opticalUpdatedAt: new Date(NOW - 120_000).toISOString(),
    })),
    missing: { devices: [], interfaces: [] },
  };
  return resolveUplinksLinks(grouped.groups, resolution);
}

describe('UPLINKS BGP — painéis declarativos', () => {
  const groups = buildResolvedGroups();
  const byId = new Map(groups.map((group) => [group.spec.id, group]));

  it('TUDDO soma apenas os três LAGs canônicos, sem membros físicos', () => {
    const group = byId.get('transit-tuddo')!;
    const panels = buildUplinksGroupPanels(group);
    const aggregate = panels.traffic.find((panel) => panel.id === 'aggregate-transit-tuddo')!;
    expect(aggregate.aggregates).toHaveLength(2);
    expect(aggregate.aggregates?.every((item) => item.sources.length === 3)).toBe(true);
    expect(panels.traffic.filter((panel) => panel.id.startsWith('traffic-'))).toHaveLength(3);
    expect(panels.utilization).toHaveLength(3);
    expect(panels.prefix).toHaveLength(2);
    const sourceIds = aggregate.aggregates?.[0]?.sources.map((source) => source.interfaceId).sort();
    expect(sourceIds).toEqual([
      'BHE-VTA-S6750-MPLS-01::Eth-Trunk23',
      'BHE-VTA-S6750-MPLS-01::Eth-Trunk24',
      'SPO-EQUINIX-6750-MPLS-01::Eth-Trunk2',
    ]);
  });

  it('SEABORN tem tráfego individual, agregado e prefixos sem duplicar observações correlacionadas', () => {
    const group = byId.get('transit-seaborn')!;
    const panels = buildUplinksGroupPanels(group);
    expect(panels.traffic.filter((panel) => panel.id.startsWith('traffic-'))).toHaveLength(2);
    expect(panels.traffic.find((panel) => panel.id === 'aggregate-transit-seaborn')?.aggregates?.[0]?.sources).toHaveLength(2);
    expect(panels.traffic.find((panel) => panel.id === 'aggregate-transit-seaborn')?.aggregates?.[0]?.sources.map((source) => source.interfaceId).sort()).toEqual([
      'BHE-VTA-S6750-MPLS-01::Eth-Trunk37',
      'SPO-EQUINIX-6750-MPLS-01::Eth-Trunk11',
    ]);
    expect(panels.utilization).toHaveLength(2);
    expect(panels.prefix).toHaveLength(2);
    const sessionIds = new Set(group.sessions.map((session) => session.peerId));
    const prefixQueries = panels.prefix.flatMap((panel) => panel.queries);
    // Cada sessão observada (F1A e MX204, IPv4 e IPv6) tem sua própria linha; não há deduplicação que oculte sessão.
    expect(prefixQueries.length).toBe(group.sessions.length);
    expect(prefixQueries.length).toBeGreaterThan(group.endpoints.length);
    expect(prefixQueries.every((query) => query.metric === 'bgp.peer.received_prefixes')).toBe(true);
    expect(prefixQueries.every((query) => sessionIds.has(query.target.bgpPeerId ?? ''))).toBe(true);
    expect(new Set(prefixQueries.map((query) => query.target.bgpPeerId)).size).toBe(prefixQueries.length);
    const ipv4 = panels.prefix.find((panel) => panel.id === 'prefix-transit-seaborn-ipv4')!;
    const ipv6 = panels.prefix.find((panel) => panel.id === 'prefix-transit-seaborn-ipv6')!;
    expect(ipv4.queries).toHaveLength(3);
    expect(ipv6.queries).toHaveLength(3);
    expect(group.prefixTotal).toBe(1_339_828);
  });

  it('SEABORN preserva redundâncias, localidades, VLANs e IPv4/IPv6 no inventário', () => {
    const group = byId.get('transit-seaborn')!;
    const rows = group.sessions.map((session) => ({
      host: session.hostname,
      address: session.peerAddress,
      family: session.addressFamily,
      iface: session.interfaceName,
      alias: session.interfaceAlias,
    }));
    expect(rows).toEqual(
      expect.arrayContaining([
        { host: 'BHE-VTA-F1A-BGP-01', address: '198.18.1.152', family: 'IPV4', iface: 'Eth-Trunk1.2593', alias: 'IP-SEABORN' },
        { host: 'BHE-VTA-F1A-BGP-01', address: '2605:4a40:ff0a::254', family: 'IPV6', iface: 'Eth-Trunk1.2593', alias: 'IP-SEABORN' },
        { host: 'BHE-VTA-F1A-BGP-01', address: '198.18.36.26', family: 'IPV4', iface: 'Eth-Trunk1.2596', alias: 'SEABORN-BH' },
        { host: 'BHE-VTA-F1A-BGP-01', address: '2605:4a40:b00::20', family: 'IPV6', iface: 'Eth-Trunk1.2596', alias: 'SEABORN-BH' },
        { host: 'VTA-MX204-BGP-01', address: '198.18.1.152', family: 'IPV4', iface: null, alias: null },
        { host: 'VTA-MX204-BGP-01', address: '2605:4a40:ff0a::254', family: 'IPV6', iface: null, alias: null },
      ]),
    );
    expect(group.sessions).toHaveLength(6);
    expect(group.endpoints).toHaveLength(4);
    expect(group.links.map((link) => link.spec.label)).toEqual([
      'SEABORN-BH · S6750 Eth-Trunk37 (200G)',
      'SEABORN · SPO Equinix Eth-Trunk11 (100G)',
    ]);
  });

  it('IX.SP não cria utilização para subinterfaces com capacidade herdada', () => {
    const group = byId.get('ix-sp')!;
    const panels = buildUplinksGroupPanels(group);
    expect(panels.traffic).toHaveLength(1);
    expect(panels.traffic[0]?.title).toContain('SPO Equinix Eth-Trunk10');
    expect(panels.utilization).toHaveLength(1);
    expect(panels.utilization[0]?.title).toContain('SPO Equinix Eth-Trunk10');
    expect(panels.prefix.flatMap((panel) => panel.queries).length).toBe(group.endpoints.length);
    expect(panels.prefix.every((panel) => panel.queries.length <= 60)).toBe(true);
  });

  it('VNT usa subinterfaces sem painel de utilização e sem inventar capacidade', () => {
    const group = byId.get('private-vnt')!;
    const panels = buildUplinksGroupPanels(group);
    expect(panels.utilization).toHaveLength(0);
    expect(panels.traffic).toHaveLength(1);
    expect(group.links.some((link) => link.utilizationAllowed)).toBe(false);
  });

  it('ELETRONET e CENTURY são exibidos sem sessões BGP e sem gráficos de prefixos', () => {
    for (const id of ['transit-eletronet', 'physical-century']) {
      const group = byId.get(id)!;
      expect(group.sessions).toHaveLength(0);
      expect(group.spec.sessionsUnavailableReason).toBeTruthy();
      const panels = buildUplinksGroupPanels(group);
      expect(panels.prefix).toHaveLength(0);
      expect(panels.traffic.length).toBeGreaterThan(0);
    }
  });

  it('todos os painéis respeitam os limites de consulta do gateway', () => {
    const built = buildAllUplinksPanels(groups);
    expect(built.all.length).toBeGreaterThan(50);
    for (const panel of built.all) {
      expect(panel.queries.length).toBeLessThanOrEqual(60);
      const sources = (panel.aggregates ?? []).flatMap((item) => item.sources);
      expect(sources.length).toBeLessThanOrEqual(60);
      for (const aggregate of panel.aggregates ?? []) expect(aggregate.sources.length).toBeLessThanOrEqual(32);
      expect(panel.type).toBe('timeseries');
    }
    const allowedMetrics = new Set([
      'interface.traffic.rx_bps',
      'interface.traffic.tx_bps',
      'interface.utilization.rx_percent',
      'interface.utilization.tx_percent',
      'bgp.peer.received_prefixes',
    ]);
    for (const panel of built.all) {
      for (const query of panel.queries) expect(allowedMetrics.has(query.metric)).toBe(true);
      for (const aggregate of panel.aggregates ?? []) expect(allowedMetrics.has(aggregate.metric)).toBe(true);
    }
  });

  it('resumo geral não conta prefixos duplicados', () => {
    const sessions = buildUplinksSessions(IMPLANTAR_BGP_PEERS_FIXTURE, IMPLANTAR_UPLINKS_BGP_PROFILE, NOW, UPLINKS_PRIMARY_HOST_ORDER);
    const summary = summarizeUplinks(sessions);
    expect(summary.endpoints).toBe(194);
    expect(summary.observations).toBe(266);
    expect(summary.byFamily).toEqual({ IPV4: 103, IPV6: 91 });
    expect(summary.byCategory.UNKNOWN).toBe(0);
    expect(summary.endpointsWithPrefixes).toBe(65);
    expect(summary.prefixTotal).toBe(5_339_080);
  });
});
