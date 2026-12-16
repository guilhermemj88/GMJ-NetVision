import {
  CHART_DASHBOARD_SCHEMA_VERSION,
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardSectionSizeIssue,
  splitChartDashboardSections,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardSection,
  type ChartPanelDefinition,
  type ChartPanelQuery,
  type ChartResolveResponse,
  type BgpDashboardResponse,
} from '@gmj/shared';
import { resolveChartEntities } from '@/lib/charts-api';
import { fetchBgpPeers } from '@/lib/uplinks-api';
import { CLIENTS_CATALOGS } from '../clients/catalogs';
import {
  clientsCatalogSelectors,
  resolveClientsCatalog,
  type ClientsCatalog,
  type ClientsPanelSpec,
} from '../clients/clients-catalog';
import { softGaugeColor } from '../clients/clients-gauge';
import { UPLINKS_BGP_PROFILES, UPLINKS_PRIMARY_HOST_ORDER } from '../uplinks/catalogs/implantar';
import {
  buildUplinksSessions,
  resolveUplinksGroups,
  resolveUplinksLinks,
  uplinksResolveSelectors,
  type UplinksBgpProfile,
  type UplinksResolvedGroup,
} from '../uplinks/uplinks-model';
import { buildAllUplinksPanels } from '../uplinks/uplinks-panels';

export type OperatorDashboardKey = 'clients' | 'uplinks-bgp';

export const OPERATOR_DASHBOARD_TAGS: Record<OperatorDashboardKey, string> = {
  clients: 'catalogo:clientes',
  'uplinks-bgp': 'catalogo:uplinks-bgp',
};

export const OPERATOR_DASHBOARD_TITLES: Record<OperatorDashboardKey, string> = {
  clients: 'CLIENTES',
  'uplinks-bgp': 'UPLINKS BGP',
};

function truncate(value: string | undefined | null, max: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function safeId(prefix: string, value: string, used: Set<string>): string {
  const base = `${prefix}${value}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '') || `${prefix}painel`;
  let id = base.slice(0, 32).replace(/-+$/g, '');
  if (!/^[a-z0-9]/.test(id)) id = `p-${id}`.slice(0, 32);
  let suffix = 2;
  while (used.has(id)) {
    const tail = `-${suffix}`;
    id = `${base.slice(0, 32 - tail.length).replace(/-+$/g, '')}${tail}`;
    suffix += 1;
  }
  used.add(id);
  return id;
}

type DraftPanel = Omit<ChartPanelDefinition, 'gridPos'> & { gridPosW?: number; gridPosH?: number };

function draftW(draft: DraftPanel): number {
  return Math.min(24, Math.max(1, draft.gridPosW ?? 12));
}
function draftH(draft: DraftPanel): number {
  return Math.min(20, Math.max(2, draft.gridPosH ?? 8));
}
function stripLayout(draft: DraftPanel): Omit<ChartPanelDefinition, 'gridPos'> {
  const { gridPosW: _w, gridPosH: _h, ...rest } = draft;
  return rest;
}

function packPanels(drafts: DraftPanel[], sectionId: string): ChartPanelDefinition[] {
  const result: ChartPanelDefinition[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const draft of drafts) {
    const w = draftW(draft);
    const h = draftH(draft);
    if (x + w > 24) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    result.push({ ...stripLayout(draft), sectionId, gridPos: { x, y, w, h } });
    x += w;
    rowHeight = Math.max(rowHeight, h);
    if (x >= 24) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
  }
  return result;
}

function normalizeQuery(query: ChartPanelQuery): ChartPanelQuery {
  const legend = truncate(query.legend, 80);
  return {
    ...query,
    ...(legend !== undefined ? { legend } : {}),
    target: { ...query.target },
  };
}

function makePanelDraft(panel: Omit<ChartPanelDefinition, 'gridPos'>, width: number, height: number): DraftPanel {
  const title = truncate(panel.title, 120) ?? panel.id;
  const description = panel.description !== undefined ? truncate(panel.description, 500) : undefined;
  const normalized: Omit<ChartPanelDefinition, 'gridPos'> = {
    ...panel,
    title,
    ...(description !== undefined ? { description } : {}),
    queries: panel.queries.map(normalizeQuery),
    ...(panel.aggregates
      ? {
          aggregates: panel.aggregates.map((aggregate) => {
            const legend = truncate(aggregate.legend, 80);
            return {
              ...aggregate,
              ...(legend !== undefined ? { legend } : {}),
              sources: aggregate.sources.map((source) => ({ ...source })),
            };
          }),
        }
      : {}),
  };
  return { ...normalized, gridPosW: width, gridPosH: height };
}

function gaugeColor(raw: string | undefined): string {
  if (raw && /^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  return softGaugeColor(raw ?? 'blue');
}

function clientsPanelToDraft(
  spec: ClientsPanelSpec,
  resolvedPanel: ReturnType<typeof resolveClientsCatalog>['panels'][number],
  usedIds: Set<string>,
): DraftPanel | null {
  if (spec.kind === 'gauge') {
    const chartPanel = resolvedPanel.chartPanel ?? resolvedPanel.gauge?.panel;
    if (!chartPanel || resolvedPanel.missing?.length) return null;
    const thresholds = (spec.gauge?.thresholds ?? []).map((threshold) => ({
      ...(threshold.value !== undefined ? { value: threshold.value } : { value: null }),
      color: gaugeColor(threshold.color),
    }));
    // Com vários thresholds a cor é automática por faixa; um valor fixo em `color` sobreporia os thresholds.
    const fixedColor = thresholds.length <= 1 ? thresholds[0]?.color ?? gaugeColor('blue') : undefined;
    const description = spec.description ?? spec.limitation;
    return makePanelDraft(
      {
        id: safeId('cl-', spec.id, usedIds),
        type: 'gauge',
        title: spec.title,
        ...(description ? { description } : {}),
        queries: chartPanel.queries,
        ...(chartPanel.aggregates ? { aggregates: chartPanel.aggregates } : {}),
        compare: 'inherit',
        gauge: {
          ...(spec.gauge?.max !== undefined && spec.gauge?.max !== null ? { max: spec.gauge.max } : {}),
          ...(fixedColor !== undefined ? { color: fixedColor } : {}),
          ...(thresholds.length ? { thresholds } : {}),
        },
      },
      Math.min(24, Math.max(1, spec.span)),
      Math.min(20, Math.max(2, spec.height)),
    );
  }
  if (spec.kind === 'status') return clientsStatusDraft(spec, usedIds);
  if (spec.kind === 'unavailable' || spec.compatibility === 'DEPENDENT') return null;
  const chartPanel = resolvedPanel.chartPanel;
  if (!chartPanel || resolvedPanel.missing?.length) return null;
  const description = spec.description ?? spec.limitation;
  return makePanelDraft(
    {
      id: safeId('cl-', spec.id, usedIds),
      type: chartPanel.type === 'stat' ? 'stat' : 'timeseries',
      title: spec.title,
      ...(description ? { description } : {}),
      queries: chartPanel.queries,
      ...(chartPanel.aggregates ? { aggregates: chartPanel.aggregates } : {}),
      compare: 'inherit',
    },
    Math.min(24, Math.max(1, spec.span)),
    Math.min(20, Math.max(2, spec.height)),
  );
}

function clientsStatusDraft(spec: ClientsPanelSpec, usedIds: Set<string>): DraftPanel {
  const description = spec.description ?? spec.limitation;
  return makePanelDraft(
    {
      id: safeId('cl-status-', spec.id, usedIds),
      type: 'widget',
      title: spec.title,
      ...(description ? { description } : {}),
      queries: [],
      widget: {
        kind: 'clients-status',
        ...(spec.statusTargets?.length
          ? {
              targets: spec.statusTargets.map((target) => ({
                kind: target.kind,
                host: target.host,
                ...(target.interface !== undefined ? { interface: target.interface } : {}),
              })),
            }
          : {}),
      },
    },
    Math.min(24, Math.max(1, spec.span)),
    Math.min(20, Math.max(2, spec.height)),
  );
}

interface PendingItem {
  id: string;
  title: string;
  section?: string;
  compatibility?: string;
  limitation?: string;
}

export function buildClientsDashboardDefinition(
  operator: string,
  catalog: ClientsCatalog,
  resolution: ChartResolveResponse,
): ChartDashboardDefinition {
  const resolved = resolveClientsCatalog(catalog, resolution);
  const usedIds = new Set<string>();
  const sections: ChartDashboardSection[] = [];
  const panels: ChartPanelDefinition[] = [];
  const pendingItems: PendingItem[] = resolved.pending.map((item) => ({
    id: item.id,
    title: item.title,
    section: item.section,
    compatibility: item.compatibility,
    limitation: item.limitation,
  }));

  const addSection = (
    id: string,
    title: string,
    drafts: DraftPanel[],
    options: { category?: string; collapsible?: boolean; collapsedByDefault?: boolean; description?: string } = {},
  ) => {
    if (drafts.length === 0) return;
    sections.push({
      id,
      title,
      ...(options.description ? { description: options.description } : {}),
      ...(options.category ? { category: options.category } : {}),
      ...(options.collapsible !== undefined ? { collapsible: options.collapsible } : {}),
      ...(options.collapsedByDefault !== undefined ? { collapsedByDefault: options.collapsedByDefault } : {}),
    });
    panels.push(...packPanels(drafts, id));
  };

  const collect = (items: ReturnType<typeof resolveClientsCatalog>['panels'], target: DraftPanel[]) => {
    for (const item of items) {
      const draft = clientsPanelToDraft(item.spec, item, usedIds);
      if (draft) target.push(draft);
      else if (item.missing?.length) {
        pendingItems.push({
          id: item.spec.id,
          title: item.spec.title,
          section: item.spec.section,
          compatibility: 'PARTIAL',
          limitation: `Seletor não encontrado no inventário: ${item.missing.join(', ')}`,
        });
      }
    }
  };

  const summaryDrafts: DraftPanel[] = [];
  collect(resolved.summary, summaryDrafts);
  addSection('clients-resumo', 'Resumo e indicadores de tráfego', summaryDrafts, { category: 'CLIENTES', collapsible: true });

  const topDrafts: DraftPanel[] = [];
  collect(resolved.top, topDrafts);
  addSection('clients-enlaces', 'Enlaces e trânsitos', topDrafts, { category: 'CLIENTES', collapsible: true });

  const linkDrafts: DraftPanel[] = [];
  collect(resolved.links, linkDrafts);
  addSection('clients-clientes', 'Clientes e enlaces', linkDrafts, { category: 'CLIENTES', collapsible: true });

  const footerDrafts: DraftPanel[] = [];
  collect(resolved.footer, footerDrafts);
  addSection('clients-soma', 'Soma total dos links', footerDrafts, { category: 'CLIENTES', collapsible: true });

  const row48Drafts: DraftPanel[] = [];
  for (const item of resolved.row48) {
    if (item.spec.pppoe) {
      row48Drafts.push(
        makePanelDraft(
          {
            id: safeId('cl-row-', item.spec.id, usedIds),
            type: 'widget',
            title: item.spec.title,
            description: item.spec.limitation ?? 'Indicador atual de clientes PPPoE conectados',
            queries: [],
            widget: {
              kind: 'clients-pppoe',
              ...(resolved.pppoeDeviceId ? { deviceId: resolved.pppoeDeviceId } : {}),
              ...(catalog.pppoeHost ? { hostName: catalog.pppoeHost } : {}),
            },
          },
          Math.min(24, Math.max(1, item.spec.span)),
          Math.min(20, Math.max(2, item.spec.height)),
        ),
      );
    } else if (item.spec.kind === 'status') {
      row48Drafts.push(clientsStatusDraft(item.spec, usedIds));
    }
  }
  addSection('clients-row48', 'Linha recolhida (Row 48)', row48Drafts, {
    category: 'Operação',
    collapsible: true,
    collapsedByDefault: true,
    description: 'Status operacional atual, equipamentos e indicador PPPoE.',
  });

  if (pendingItems.length > 0) {
    sections.push({
      id: 'clients-pendencias',
      title: `Relação administrativa de pendências (${pendingItems.length})`,
      category: 'Administração',
      collapsible: true,
      collapsedByDefault: true,
      description: 'Visível apenas para ADMIN; itens persistidos na configuração inicial.',
    });
    panels.push(
      ...packPanels(
        [
          makePanelDraft(
            {
              id: safeId('cl-pend-', 'lista', usedIds),
              type: 'widget',
              title: 'Pendências de reprodução do dashboard CLIENTES',
              queries: [],
              widget: {
                kind: 'clients-pending',
                items: pendingItems.map((item) => ({
                  id: item.id,
                  title: item.title,
                  ...(item.section ? { section: item.section } : {}),
                  ...(item.compatibility ? { compatibility: item.compatibility } : {}),
                  ...(item.limitation ? { limitation: truncate(item.limitation, 500) ?? '' } : {}),
                })),
              },
            },
            24,
            8,
          ),
        ],
        'clients-pendencias',
      ),
    );
  }

  const upper = operator.trim().toUpperCase();
  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: `clientes-${upper.toLowerCase()}`.slice(0, 64),
    title: OPERATOR_DASHBOARD_TITLES.clients,
    description: truncate(catalog.description, 500) ?? 'Dashboard CLIENTES da operadora.',
    tags: [OPERATOR_DASHBOARD_TAGS.clients],
    time: catalog.defaults.time,
    refresh: catalog.defaults.refresh,
    variables: [],
    compare24h: true,
    catalogOrigin: { key: 'clients', version: '1' },
    sections,
    panels,
  };
}

function uplinksCategory(group: UplinksResolvedGroup): string {
  const kind = group.spec.kind;
  if (kind === 'TRANSIT' && group.spec.featured) return 'Trânsitos prioritários';
  if (kind === 'IX') return 'IXs e route servers';
  if ((kind === 'TRANSIT' && !group.spec.featured) || kind === 'OTHER') return 'Demais trânsitos e enlaces externos';
  if (kind === 'PNI') return 'PNIs e CDNs';
  return 'Peerings privados e clientes';
}

const UPLINKS_CATEGORY_ORDER = [
  'Trânsitos prioritários',
  'IXs e route servers',
  'Demais trânsitos e enlaces externos',
  'PNIs e CDNs',
  'Peerings privados e clientes',
];

function sortUplinksGroups(groups: readonly UplinksResolvedGroup[]): UplinksResolvedGroup[] {
  return [...groups].sort((left, right) => {
    const categoryDiff = UPLINKS_CATEGORY_ORDER.indexOf(uplinksCategory(left)) - UPLINKS_CATEGORY_ORDER.indexOf(uplinksCategory(right));
    if (categoryDiff !== 0) return categoryDiff;
    if (left.auto !== right.auto) return left.auto ? 1 : -1;
    return left.spec.order - right.spec.order || left.spec.title.localeCompare(right.spec.title);
  });
}

export function buildUplinksDashboardDefinition(
  operator: string,
  profile: UplinksBgpProfile,
  peersResponse: BgpDashboardResponse,
  resolution: ChartResolveResponse,
): ChartDashboardDefinition {
  const nowMs = Date.now();
  const peers = peersResponse.devices.flatMap((device) => device.peers);
  const sessions = buildUplinksSessions(peers, profile, nowMs, UPLINKS_PRIMARY_HOST_ORDER);
  const grouped = resolveUplinksGroups(profile, sessions);
  const groups = resolveUplinksLinks(grouped.groups, resolution);
  const builtPanels = buildAllUplinksPanels(groups);
  const usedIds = new Set<string>();
  const sections: ChartDashboardSection[] = [];
  const panels: ChartPanelDefinition[] = [];
  const operatorLabel = operator.trim().toUpperCase();

  sections.push({
    id: 'uplinks-resumo',
    title: 'Resumo geral da borda BGP',
    category: 'Visão geral',
    collapsible: false,
  });
  panels.push(
    ...packPanels(
      [
        makePanelDraft(
          {
            id: safeId('up-', 'resumo', usedIds),
            type: 'widget',
            title: 'Resumo geral da borda BGP',
            description: profile.description ?? 'Resumo da borda BGP.',
            queries: [],
            widget: { kind: 'uplinks-summary' },
          },
          24,
          8,
        ),
      ],
      'uplinks-resumo',
    ),
  );

  const orderedGroups = sortUplinksGroups(groups);
  orderedGroups.forEach((group, groupIndex) => {
    const category = uplinksCategory(group);
    const sectionId = `g-${String(groupIndex + 1).padStart(2, '0')}`;
    const sectionDrafts: DraftPanel[] = [];
    if (group.links.length > 0) {
      sectionDrafts.push(
        makePanelDraft(
          {
            id: safeId('up-', `l-${groupIndex + 1}`, usedIds),
            type: 'widget',
            title: `Enlaces · ${group.spec.title}`,
            description: [group.spec.subtitle, group.spec.locality, group.spec.note].filter(Boolean).join(' · '),
            queries: [],
            widget: { kind: 'uplinks-links', groupId: group.spec.id },
          },
          24,
          4,
        ),
      );
    }
    const groupPanels = builtPanels.byGroup.get(group.spec.id);
    const chartPanels = groupPanels ? [...groupPanels.traffic, ...groupPanels.utilization, ...groupPanels.prefix] : [];
    chartPanels.forEach((chartPanel, chartIndex) => {
      sectionDrafts.push(
        makePanelDraft(
          {
            id: safeId('up-', `${groupIndex + 1}-${chartIndex + 1}`, usedIds),
            type: 'timeseries',
            title: chartPanel.title,
            ...(chartPanel.description ? { description: chartPanel.description } : {}),
            queries: chartPanel.queries,
            ...(chartPanel.aggregates ? { aggregates: chartPanel.aggregates } : {}),
            compare: 'inherit',
          },
          12,
          8,
        ),
      );
    });
    if (group.sessions.length > 0 || group.spec.sessionsUnavailableReason) {
      sectionDrafts.push(
        makePanelDraft(
          {
            id: safeId('up-', `s-${groupIndex + 1}`, usedIds),
            type: 'widget',
            title: `Sessões BGP · ${group.spec.title}`,
            ...(group.spec.note ?? group.spec.subtitle ? { description: group.spec.note ?? group.spec.subtitle } : {}),
            queries: [],
            widget: { kind: 'uplinks-sessions', groupId: group.spec.id },
          },
          24,
          9,
        ),
      );
    }
    if (sectionDrafts.length === 0) return;
    const groupDescription = truncate([group.spec.subtitle, group.spec.locality, group.spec.note].filter(Boolean).join(' · '), 500);
    sections.push({
      id: sectionId,
      title: truncate(group.spec.title, 120) ?? sectionId,
      ...(groupDescription ? { description: groupDescription } : {}),
      category,
      collapsible: true,
      collapsedByDefault: group.spec.kind === 'PNI' || group.spec.kind === 'PRIVATE',
    });
    panels.push(...packPanels(sectionDrafts, sectionId));
  });

  const internalSessions = sessions.filter((session) => session.classification.category === 'INTERNAL');
  sections.push({
    id: 'uplinks-interno',
    title: `Inventário interno / iBGP — ${internalSessions.length} peer(s)`,
    category: 'Visão interna e administração',
    collapsible: true,
    collapsedByDefault: true,
  });
  panels.push(
    ...packPanels(
      [
        makePanelDraft(
          {
            id: safeId('up-', 'interno', usedIds),
            type: 'widget',
            title: 'Inventário interno / iBGP',
            queries: [],
            widget: { kind: 'uplinks-sessions', scope: 'internal' },
          },
          24,
          9,
        ),
      ],
      'uplinks-interno',
    ),
  );

  sections.push({
    id: 'uplinks-admin',
    title: 'Qualidade BGP e pendências (ADMIN)',
    category: 'Visão interna e administração',
    collapsible: true,
    collapsedByDefault: true,
  });
  panels.push(
    ...packPanels(
      [
        makePanelDraft(
          {
            id: safeId('up-', 'qualidade', usedIds),
            type: 'widget',
            title: 'Qualidade e frescor das sessões BGP (ADMIN)',
            queries: [],
            widget: { kind: 'uplinks-quality' },
          },
          24,
          9,
        ),
      ],
      'uplinks-admin',
    ),
  );

  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: `uplinks-bgp-${operatorLabel.toLowerCase()}`.slice(0, 64),
    title: OPERATOR_DASHBOARD_TITLES['uplinks-bgp'],
    description: truncate(profile.description, 500) ?? 'Dashboard UPLINKS BGP da operadora.',
    tags: [OPERATOR_DASHBOARD_TAGS['uplinks-bgp']],
    time: { from: 'now-24h', to: 'now' },
    refresh: '1m',
    variables: [],
    compare24h: true,
    catalogOrigin: { key: 'uplinks-bgp', version: '1' },
    sections,
    panels,
  };
}

export async function buildOperatorDashboardDefinition(key: OperatorDashboardKey, operator: string): Promise<ChartDashboardDefinition> {
  const upper = operator.trim().toUpperCase();
  if (key === 'clients') {
    const catalog = CLIENTS_CATALOGS[upper];
    if (!catalog) throw new Error(`Operadora ${upper} sem catálogo CLIENTES declarativo.`);
    const selectors = clientsCatalogSelectors(catalog);
    const resolution = await resolveChartEntities({
      devices: selectors.devices,
      interfaces: selectors.interfaces.map((item) => ({ hostname: item.host, name: item.interface })),
    });
    const definition = buildClientsDashboardDefinition(upper, catalog, resolution);
    assertValidSeed(definition, 'CLIENTES');
    return definition;
  }
  const profile = UPLINKS_BGP_PROFILES[upper];
  if (!profile) throw new Error(`Operadora ${upper} sem perfil UPLINKS BGP declarativo.`);
  const peersResponse = await fetchBgpPeers();
  const peers = peersResponse.devices.flatMap((device) => device.peers);
  const sessions = buildUplinksSessions(peers, profile, Date.now(), UPLINKS_PRIMARY_HOST_ORDER);
  const grouped = resolveUplinksGroups(profile, sessions);
  const selectors = uplinksResolveSelectors(grouped.groups);
  const resolution = await resolveChartEntities({ devices: selectors.devices, interfaces: selectors.interfaces });
  const definition = buildUplinksDashboardDefinition(upper, profile, peersResponse, resolution);
  assertValidSeed(definition, 'UPLINKS BGP');
  return definition;
}

function assertValidSeed(definition: ChartDashboardDefinition, label: string): void {
  const result = validateChartDashboard(definition);
  if (!result.ok) {
    const first = result.issues[0];
    throw new Error(`Configuração inicial ${label} inválida: ${first ? `${first.path} ${first.message}` : 'erro de validação'}`);
  }
  for (const section of splitChartDashboardSections(result.dashboard)) {
    const issue = chartDashboardSectionSizeIssue(section, CHART_DASHBOARD_STORAGE_LIMITS.maxSectionBytes);
    if (issue) throw new Error(`Configuração inicial ${label} inválida: ${issue.message} (${section.id})`);
  }
}

export function catalogKeyForTags(tags: readonly string[] | undefined): OperatorDashboardKey | null {
  if (!tags) return null;
  if (tags.includes(OPERATOR_DASHBOARD_TAGS.clients)) return 'clients';
  if (tags.includes(OPERATOR_DASHBOARD_TAGS['uplinks-bgp'])) return 'uplinks-bgp';
  return null;
}

/** Catálogos declarativos disponíveis para a operadora autenticada (nenhuma outra operadora é tocada). */
export function operatorCatalogKeys(operator: string): OperatorDashboardKey[] {
  const upper = operator.trim().toUpperCase();
  const keys: OperatorDashboardKey[] = [];
  if (CLIENTS_CATALOGS[upper]) keys.push('clients');
  if (UPLINKS_BGP_PROFILES[upper]) keys.push('uplinks-bgp');
  return keys;
}
