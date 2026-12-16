import { describe, expect, it } from 'vitest';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardSectionSizeIssue,
  jsonbTextByteLength,
  splitChartDashboardSections,
  validateChartDashboard,
  type ChartResolveResponse,
} from '@gmj/shared';
import { CLIENTS_CATALOGS } from '../clients/catalogs';
import { clientsCatalogSelectors, type ClientsCatalog } from '../clients/clients-catalog';
import { IMPLANTAR_BGP_PEERS_FIXTURE } from '../uplinks/uplinks-implantar.fixture';
import { IMPLANTAR_UPLINKS_BGP_PROFILE, UPLINKS_PRIMARY_HOST_ORDER } from '../uplinks/catalogs/implantar';
import { buildUplinksSessions, resolveUplinksGroups, uplinksResolveSelectors } from '../uplinks/uplinks-model';
import {
  OPERATOR_DASHBOARD_TAGS,
  buildClientsDashboardDefinition,
  buildUplinksDashboardDefinition,
  catalogKeyForTags,
  operatorCatalogKeys,
} from './operator-dashboard-seed';

const NOW = Date.parse('2026-12-16T16:35:00.000Z');

function resolutionFor(
  devices: string[],
  interfaces: Array<{ hostname: string; name: string }>,
  ppp?: { hostname: string; online: number; updatedAt: string },
): ChartResolveResponse {
  return {
    operator: 'IMPLANTAR',
    devices: devices.map((hostname, index) => ({
      selector: hostname,
      id: `cmdev${String(index).padStart(6, '0')}`,
      hostname,
      displayName: hostname,
      vendor: null,
      model: null,
      site: null,
      status: 'UP',
      lastPollingAt: new Date(NOW - 60_000).toISOString(),
      pppSupported: hostname === ppp?.hostname,
      pppOnline: hostname === ppp?.hostname ? ppp?.online ?? null : null,
      pppUpdatedAt: hostname === ppp?.hostname ? ppp?.updatedAt ?? null : null,
    })),
    interfaces: interfaces.map((selector, index) => ({
      selector,
      id: `cmif${String(index).padStart(6, '0')}`,
      deviceId: 'cmdev000000',
      hostname: selector.hostname,
      name: selector.name,
      alias: null,
      speedBps: 100e9,
      operStatus: 'UP',
      adminStatus: 'UP',
      rxPowerDbm: -3.2,
      txPowerDbm: -2.1,
      opticalUpdatedAt: new Date(NOW - 120_000).toISOString(),
    })),
    missing: { devices: [], interfaces: [] },
  };
}

function assertValidAndBounded(definition: ReturnType<typeof buildClientsDashboardDefinition>, label: string) {
  const checked = validateChartDashboard(definition);
  expect(checked.ok, label).toBe(true);
  if (!checked.ok) return null;
  const sections = splitChartDashboardSections(checked.dashboard);
  expect(sections.length, `${label} seções`).toBeLessThanOrEqual(96);
  expect(checked.dashboard.panels.length, `${label} painéis`).toBeLessThanOrEqual(512);
  for (const section of sections) {
    expect(chartDashboardSectionSizeIssue(section), `${label} ${section.id}`).toBeNull();
    expect(jsonbTextByteLength(section)).toBeLessThanOrEqual(CHART_DASHBOARD_STORAGE_LIMITS.maxSectionBytes);
  }
  expect(jsonbTextByteLength(checked.dashboard)).toBeLessThanOrEqual(CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes);
  expect(new Set(checked.dashboard.panels.map((panel) => panel.id)).size).toBe(checked.dashboard.panels.length);
  return checked.dashboard;
}

describe('configuração inicial dos dashboards da operadora', () => {
  it('declara CLIENTES e UPLINKS BGP apenas para a operadora com catálogo e identifica as tags', () => {
    expect(operatorCatalogKeys('IMPLANTAR')).toEqual(['clients', 'uplinks-bgp']);
    expect(operatorCatalogKeys('implantar')).toEqual(['clients', 'uplinks-bgp']);
    expect(operatorCatalogKeys('SPEEDYWAY')).toEqual([]);
    expect(catalogKeyForTags([OPERATOR_DASHBOARD_TAGS.clients])).toBe('clients');
    expect(catalogKeyForTags([OPERATOR_DASHBOARD_TAGS['uplinks-bgp']])).toBe('uplinks-bgp');
    expect(catalogKeyForTags(['outra'])).toBeNull();
  });

  it('gera CLIENTES V2 válido, com seções, gauges, widgets PPPoE/pendências e limites respeitados', () => {
    const catalog = CLIENTS_CATALOGS.IMPLANTAR as ClientsCatalog;
    const selectors = clientsCatalogSelectors(catalog);
    const resolution = resolutionFor(
      selectors.devices,
      selectors.interfaces.map((selector) => ({ hostname: selector.host, name: selector.interface })),
      { hostname: catalog.pppoeHost ?? 'BHE-VTA-NE40-BRAS-01', online: 22_920, updatedAt: new Date(NOW - 900_000).toISOString() },
    );
    const definition = buildClientsDashboardDefinition('IMPLANTAR', catalog, resolution);
    const valid = assertValidAndBounded(definition, 'CLIENTES');
    expect(valid).not.toBeNull();
    if (!valid) return;
    expect(valid.title).toBe('CLIENTES');
    expect(valid.compare24h).toBe(true);
    expect(valid.refresh).toBe('1m');
    expect(valid.time).toEqual({ from: 'now-24h', to: 'now' });
    expect(valid.tags).toEqual([OPERATOR_DASHBOARD_TAGS.clients]);
    expect(valid.catalogOrigin).toEqual({ key: 'clients', version: '1' });
    expect(valid.sections?.map((section) => section.id)).toEqual([
      'clients-resumo',
      'clients-enlaces',
      'clients-clientes',
      'clients-soma',
      'clients-row48',
      'clients-pendencias',
    ]);
    const row48 = valid.sections?.find((section) => section.id === 'clients-row48');
    expect(row48).toMatchObject({ collapsible: true, collapsedByDefault: true });
    expect(valid.panels.filter((panel) => panel.type === 'gauge').length).toBeGreaterThan(0);
    expect(valid.panels.filter((panel) => panel.type === 'widget').some((panel) => panel.widget?.kind === 'clients-pppoe')).toBe(true);
    expect(valid.panels.some((panel) => panel.widget?.kind === 'clients-pending' && (panel.widget.items?.length ?? 0) > 0)).toBe(true);
    // Gauges com múltiplos thresholds usam a cor automática por faixa; com um threshold guardam a cor base.
    const gauges = valid.panels.filter((panel) => panel.type === 'gauge');
    for (const gauge of gauges) {
      const thresholds = gauge.gauge?.thresholds ?? [];
      if (thresholds.length > 1) expect(gauge.gauge?.color).toBeUndefined();
      else expect(gauge.gauge?.color).toMatch(/^#[0-9a-f]{6}$/);
    }
    // Agregações multi-interface da soma total permanecem no seed.
    const total = valid.panels.find((panel) => (panel.aggregates?.length ?? 0) > 0 && (panel.aggregates?.reduce((sum, item) => sum + item.sources.length, 0) ?? 0) === 48);
    expect(total).toBeTruthy();
    expect(valid.panels.some((panel) => panel.type === 'widget' && panel.widget?.kind === 'clients-status')).toBe(true);
  });

  it('gera UPLINKS BGP V2 válido com todas as 221 séries, seções por grupo, prioridades e widgets', () => {
    const sessions = buildUplinksSessions(IMPLANTAR_BGP_PEERS_FIXTURE, IMPLANTAR_UPLINKS_BGP_PROFILE, NOW, UPLINKS_PRIMARY_HOST_ORDER);
    const grouped = resolveUplinksGroups(IMPLANTAR_UPLINKS_BGP_PROFILE, sessions);
    const selectors = uplinksResolveSelectors(grouped.groups);
    const resolution = resolutionFor(selectors.devices, selectors.interfaces);
    const peersResponse = { devices: [{ deviceId: 'd1', deviceHostname: 'BHE-VTA-NE40-BRAS-01', peers: IMPLANTAR_BGP_PEERS_FIXTURE }] } as unknown as Parameters<typeof buildUplinksDashboardDefinition>[2];
    const definition = buildUplinksDashboardDefinition('IMPLANTAR', IMPLANTAR_UPLINKS_BGP_PROFILE, peersResponse, resolution);
    const valid = assertValidAndBounded(definition, 'UPLINKS BGP');
    expect(valid).not.toBeNull();
    if (!valid) return;
    expect(valid.title).toBe('UPLINKS BGP');
    expect(valid.compare24h).toBe(true);
    expect(valid.refresh).toBe('1m');
    expect(valid.tags).toEqual([OPERATOR_DASHBOARD_TAGS['uplinks-bgp']]);
    expect(valid.catalogOrigin).toEqual({ key: 'uplinks-bgp', version: '1' });
    expect(valid.panels.filter((panel) => panel.type === 'widget').length).toBeGreaterThan(0);
    expect(valid.panels.filter((panel) => panel.type !== 'widget').length).toBe(221);
    expect(valid.panels.filter((panel) => panel.type !== 'widget').every((panel) => (panel.queries.length + (panel.aggregates?.length ?? 0)) <= 60)).toBe(true);
    const sections = valid.sections ?? [];
    expect(sections[0]).toMatchObject({ id: 'uplinks-resumo', collapsible: false });
    const groupSections = sections.filter((section) => section.id.startsWith('g-'));
    expect(groupSections.length).toBeGreaterThan(0);
    expect(groupSections.slice(0, 4).map((section) => section.title)).toEqual(['TUDDO', 'COMPUTIZE / CPTZ', 'CIRION / LEVEL3', 'SEABORN']);
    expect(groupSections.slice(0, 4).every((section) => section.collapsedByDefault !== true)).toBe(true);
    const ix = groupSections.filter((section) => section.title.startsWith('IX.'));
    expect(ix.length).toBeGreaterThanOrEqual(3);
    expect(ix.every((section) => section.collapsedByDefault !== true)).toBe(true);
    const pni = groupSections.filter((section) => section.title.startsWith('PNI') || section.title.startsWith('GGC') || section.title.startsWith('OCA'));
    expect(pni.length).toBeGreaterThan(0);
    expect(pni.every((section) => section.collapsedByDefault === true)).toBe(true);
    expect(sections.find((section) => section.id === 'uplinks-interno')).toMatchObject({ collapsible: true, collapsedByDefault: true });
    expect(sections.find((section) => section.id === 'uplinks-admin')).toMatchObject({ collapsible: true, collapsedByDefault: true });
    const widgetKinds = new Set(valid.panels.filter((panel) => panel.type === 'widget').map((panel) => panel.widget?.kind));
    expect(widgetKinds.has('uplinks-summary')).toBe(true);
    expect(widgetKinds.has('uplinks-links')).toBe(true);
    expect(widgetKinds.has('uplinks-sessions')).toBe(true);
    expect(widgetKinds.has('uplinks-quality')).toBe(true);
    // Nenhuma sessão é inventada: cada grupo com sessões tem um widget de sessões com o groupId declarado.
    const sessionWidgets = valid.panels.filter((panel) => panel.widget?.kind === 'uplinks-sessions');
    expect(sessionWidgets.length).toBeGreaterThanOrEqual(grouped.groups.filter((group) => group.sessions.length > 0 || group.spec.sessionsUnavailableReason).length);
    expect(sessionWidgets.every((panel) => panel.widget?.groupId || panel.widget?.scope === 'internal')).toBe(true);
  });
});
