import { describe, expect, it } from 'vitest';
import {
  assessUplinksFreshness,
  buildUplinksSessions,
  formatAgeSeconds,
  formatBps,
  formatPrefixCount,
  resolveUplinksGroups,
  summarizeUplinks,
  UPLINKS_STALE_AFTER_SECONDS,
} from './uplinks-model';
import { IMPLANTAR_UPLINKS_BGP_PROFILE, UPLINKS_PRIMARY_HOST_ORDER } from './catalogs/implantar';
import { IMPLANTAR_BGP_PEERS_FIXTURE } from './uplinks-implantar.fixture';

const NOW = Date.parse('2026-12-16T16:35:00.000Z');

function build() {
  const sessions = buildUplinksSessions(IMPLANTAR_BGP_PEERS_FIXTURE, IMPLANTAR_UPLINKS_BGP_PROFILE, NOW, UPLINKS_PRIMARY_HOST_ORDER);
  const resolved = resolveUplinksGroups(IMPLANTAR_UPLINKS_BGP_PROFILE, sessions);
  return { sessions: resolved.sessions, groups: resolved.groups };
}

describe('UPLINKS BGP — classificação do universo completo', () => {
  it('classifica todos os 313 peers sem deixar nenhum UNKNOWN', () => {
    const { sessions } = build();
    expect(sessions).toHaveLength(313);
    expect(sessions.filter((session) => session.classification.category === 'UNKNOWN')).toHaveLength(0);
    expect(sessions.filter((session) => session.classification.category === 'INTERNAL')).toHaveLength(47);
    expect(sessions.filter((session) => session.classification.category === 'TRANSIT')).toHaveLength(20);
    expect(sessions.filter((session) => session.classification.category === 'IX_ROUTE_SERVER')).toHaveLength(12);
    expect(sessions.filter((session) => session.classification.category === 'IX_BILATERAL')).toHaveLength(38);
    expect(sessions.filter((session) => session.classification.category === 'PNI')).toHaveLength(19);
    expect(sessions.filter((session) => session.classification.category === 'CUSTOMER')).toHaveLength(161);
    expect(sessions.filter((session) => session.classification.category === 'EXTERNAL_PEERING')).toHaveLength(16);
  });

  it('atribui cada sessão externa a exatamente um grupo e preserva TUDDO/COMPUTIZE/CIRION/SEABORN', () => {
    const { sessions, groups } = build();
    const external = sessions.filter((session) => session.classification.category !== 'INTERNAL');
    expect(external.every((session) => session.groupId)).toBe(true);
    const assigned = new Map<string, number>();
    for (const group of groups) {
      for (const session of group.sessions) assigned.set(session.peerId, (assigned.get(session.peerId) ?? 0) + 1);
    }
    expect(assigned.size).toBe(external.length);
    expect([...assigned.values()].every((count) => count === 1)).toBe(true);

    const byId = new Map(groups.map((group) => [group.spec.id, group]));
    for (const id of ['transit-tuddo', 'transit-computize', 'transit-cirion', 'transit-seaborn']) {
      expect(byId.get(id)?.sessions.length ?? 0).toBeGreaterThan(0);
    }
    expect(byId.get('transit-tuddo')?.sessions.every((session) => session.remoteAs === '268696')).toBe(true);
    expect(byId.get('transit-computize')?.sessions.every((session) => session.remoteAs === '270735')).toBe(true);
    expect(byId.get('transit-cirion')?.sessions.every((session) => session.remoteAs === '3356')).toBe(true);
    expect(byId.get('transit-seaborn')?.sessions.every((session) => session.remoteAs === '13786')).toBe(true);
    expect(byId.get('transit-seaborn')?.sessions.some((session) => session.interfaceAlias === 'IP-SEABORN')).toBe(true);
    expect(byId.get('transit-seaborn')?.sessions.some((session) => session.interfaceAlias === 'SEABORN-BH')).toBe(true);
    // Observações MX204 sem interface herdam o grupo do endpoint (não formam grupo "sem interface").
    expect(groups.some((group) => group.spec.id.includes('mx204'))).toBe(false);
    expect(groups.filter((group) => group.sessions.length === 0).map((group) => group.spec.id)).toEqual(
      expect.arrayContaining(['transit-eletronet', 'physical-century']),
    );
  });

  it('atribui as observações MX204 dos clientes ao mesmo grupo do endpoint F1A', () => {
    const { groups } = build();
    const auto = groups.find((group) => group.spec.id === 'auto-customer-uay-net');
    expect(auto).toBeDefined();
    expect(auto?.sessions.filter((session) => session.hostname === 'BHE-VTA-F1A-BGP-01')).toHaveLength(2);
    expect(auto?.sessions.filter((session) => session.hostname === 'VTA-MX204-BGP-01')).toHaveLength(2);
    expect(auto?.sessions.filter((session) => session.hostname === 'BHE-VTA-F1A-BGP-01').every((session) => session.interfaceAlias === 'UAY_NET')).toBe(true);
    expect(auto?.sessions.filter((session) => session.hostname === 'VTA-MX204-BGP-01').every((session) => session.interfaceAlias === null)).toBe(true);
    const iptop = groups.find((group) => group.spec.id === 'auto-customer-itop');
    expect(iptop?.sessions.filter((session) => session.hostname === 'BHE-VTA-F1A-BGP-01')).toHaveLength(2);
    expect(iptop?.sessions.filter((session) => session.hostname === 'VTA-MX204-BGP-01')).toHaveLength(2);
  });

  it('classifica todos os IXs, route servers, peerings bilaterais e PNIs', () => {
    const { groups } = build();
    const byId = new Map(groups.map((group) => [group.spec.id, group]));
    const ixSp = byId.get('ix-sp')!;
    const ixRj = byId.get('ix-rj')!;
    const ixBh = byId.get('ix-bh')!;
    expect(ixSp.sessions.filter((session) => session.classification.category === 'IX_ROUTE_SERVER').length).toBeGreaterThan(0);
    expect(ixSp.sessions.filter((session) => session.classification.category === 'IX_BILATERAL').length).toBeGreaterThan(0);
    expect(ixSp.sessions.some((session) => session.peerAddress === '200.219.139.253')).toBe(true);
    expect(ixRj.sessions.filter((session) => session.classification.category === 'IX_ROUTE_SERVER').length).toBeGreaterThan(0);
    expect(ixRj.sessions.filter((session) => session.classification.category === 'IX_BILATERAL').length).toBeGreaterThan(0);
    expect(ixBh.sessions.every((session) => session.classification.category === 'IX_ROUTE_SERVER')).toBe(true);
    for (const id of ['pni-google', 'pni-meta', 'pni-ggc', 'pni-netflix', 'pni-globo', 'pni-cdn-une']) {
      expect(byId.get(id)?.sessions.length ?? 0).toBeGreaterThan(0);
    }
    expect(byId.get('transit-eletronet')?.sessions).toHaveLength(0);
    expect(byId.get('transit-eletronet')?.spec.sessionsUnavailableReason).toMatch(/Nenhuma sessão BGP/);
  });

  it('correlaciona observações MX204 sem dupla contagem e soma prefixos por endpoint único', () => {
    const { sessions } = build();
    const seaborn = sessions.filter((session) => session.remoteAs === '13786');
    expect(seaborn.some((session) => session.hostname === 'BHE-VTA-F1A-BGP-01')).toBe(true);
    expect(seaborn.some((session) => session.hostname === 'VTA-MX204-BGP-01')).toBe(true);
    const mx = seaborn.find((session) => session.hostname === 'VTA-MX204-BGP-01' && session.peerAddress === '198.18.1.152')!;
    expect(mx.flags).toContain('NO_INTERFACE');
    expect(mx.flags).toContain('NO_DESCRIPTION');
    expect(mx.correlatedPeerIds.length).toBeGreaterThan(0);
    expect(mx.canonical).toBe(true);
    const f1a = seaborn.find((session) => session.hostname === 'BHE-VTA-F1A-BGP-01' && session.peerAddress === '198.18.1.152')!;
    expect(f1a.canonical).toBe(false);

    const summary = summarizeUplinks(sessions);
    const allPrefixes = sessions.filter((session) => session.remoteAs !== '268568').reduce((sum, session) => sum + (session.receivedPrefixes ?? 0), 0);
    expect(summary.prefixTotal).not.toBeNull();
    expect(summary.prefixTotal!).toBeLessThan(allPrefixes);
    expect(summary.endpoints).toBeLessThan(summary.observations);
  });

  it('não considera saudável sessão Established sem lastPollingAt ou com coleta antiga', () => {
    const { sessions } = build();
    const noPoll = sessions.find((session) => session.peerAddress === '2804:532c:0:1::3002')!;
    expect(noPoll.established).toBe(true);
    expect(noPoll.freshness).toBe('NEVER_POLLED');
    expect(noPoll.health).toBe('UNVERIFIED');
    expect(noPoll.flags).toContain('ESTABLISHED_WITHOUT_POLL');

    const stale = sessions.find((session) => session.peerAddress === '10.200.201.226')!;
    expect(stale.freshness).toBe('STALE');
    expect(stale.health).not.toBe('HEALTHY');
    expect(stale.flags).toContain('STALE_POLL');
  });

  it('sinaliza divergência interface DOWN × sessão Established', () => {
    const { sessions } = build();
    const divergence = sessions.find(
      (session) => session.hostname === 'NE8-IXBR' && session.peerAddress === '2001:12f8::208:188',
    )!;
    expect(divergence.established).toBe(true);
    expect(divergence.interfaceOperStatus).toBe('DOWN');
    expect(divergence.flags).toContain('INTERFACE_DOWN_SESSION_UP');
    expect(divergence.flags).toContain('ESTABLISHED_WITHOUT_POLL');
  });

  it('aplica a política de frescor', () => {
    const now = Date.parse('2026-12-16T12:00:00.000Z');
    expect(assessUplinksFreshness(null, now)).toEqual({ freshness: 'NEVER_POLLED', ageSeconds: null });
    expect(assessUplinksFreshness(new Date(now - 60_000).toISOString(), now)).toEqual({ freshness: 'FRESH', ageSeconds: 60 });
    expect(
      assessUplinksFreshness(new Date(now - (UPLINKS_STALE_AFTER_SECONDS + 1) * 1000).toISOString(), now),
    ).toEqual({ freshness: 'STALE', ageSeconds: UPLINKS_STALE_AFTER_SECONDS + 1 });
  });

  it('formata valores para exibição sem inventar dados ausentes', () => {
    expect(formatBps(50_000_000_000)).toMatch(/50.*Gbps/);
    expect(formatBps(null)).toBe('N/D');
    expect(formatPrefixCount(1_099_625)).toMatch(/1\.099\.625/);
    expect(formatPrefixCount(null)).toBe('N/D');
    expect(formatAgeSeconds(125)).toBe('2 min');
    expect(formatAgeSeconds(null)).toBe('N/D');
  });
});
