import { CHART_QUERY_LIMITS, type ChartPanelDefinition, type ChartPanelQuery } from '@gmj/shared';
import type { UplinksResolvedGroup, UplinksResolvedLink, UplinksSession } from './uplinks-model';

export interface UplinksGroupPanels {
  group: UplinksResolvedGroup;
  traffic: ChartPanelDefinition[];
  utilization: ChartPanelDefinition[];
  prefix: ChartPanelDefinition[];
}

function panelBase(id: string, title: string, description?: string): Pick<ChartPanelDefinition, 'id' | 'type' | 'title' | 'gridPos'> & { description?: string } {
  return {
    id,
    type: 'timeseries',
    title,
    ...(description ? { description } : {}),
    gridPos: { x: 0, y: 0, w: 12, h: 8 },
  };
}

export function buildLinkTrafficPanel(
  group: UplinksResolvedGroup,
  link: UplinksResolvedLink,
): ChartPanelDefinition | null {
  if (!link.interface || link.spec.traffic === false) return null;
  const prefix = `${group.spec.title} · ${link.spec.label}`;
  const queries: ChartPanelQuery[] = [
    {
      refId: 'rx',
      metric: 'interface.traffic.rx_bps',
      target: { interfaceId: link.interface.id },
      reducer: 'avg',
      legend: `${prefix} · RX`,
    },
    {
      refId: 'tx',
      metric: 'interface.traffic.tx_bps',
      target: { interfaceId: link.interface.id },
      reducer: 'avg',
      legend: `${prefix} · TX`,
    },
  ];
  const description = [
    link.spec.note,
    link.spec.role === 'TEST' ? 'LAG nomeado como teste no equipamento; exibido separadamente.' : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    ...panelBase(`traffic-${group.spec.id}-${link.spec.id}`, `Tráfego RX/TX · ${link.spec.label}`, description || undefined),
    queries,
  };
}

export function buildLinkUtilizationPanel(
  group: UplinksResolvedGroup,
  link: UplinksResolvedLink,
): ChartPanelDefinition | null {
  if (!link.interface || !link.utilizationAllowed) return null;
  const prefix = `${group.spec.title} · ${link.spec.label}`;
  const queries: ChartPanelQuery[] = [
    {
      refId: 'util_rx',
      metric: 'interface.utilization.rx_percent',
      target: { interfaceId: link.interface.id },
      reducer: 'avg',
      legend: `${prefix} · Utilização RX`,
    },
    {
      refId: 'util_tx',
      metric: 'interface.utilization.tx_percent',
      target: { interfaceId: link.interface.id },
      reducer: 'avg',
      legend: `${prefix} · Utilização TX`,
    },
  ];
  return {
    ...panelBase(
      `util-${group.spec.id}-${link.spec.id}`,
      `Utilização · ${link.spec.label}`,
      'Calculada pelo NetVision sobre a velocidade atual da interface canônica; membros físicos não são somados.',
    ),
    queries,
  };
}

export function buildAggregateTrafficPanel(group: UplinksResolvedGroup): ChartPanelDefinition | null {
  if (!group.spec.aggregate) return null;
  const sources = group.links
    .filter((link) => link.spec.traffic !== false && link.interface)
    .map((link) => ({ interfaceId: link.interface!.id }));
  if (sources.length < 2) return null;
  return {
    ...panelBase(
      `aggregate-${group.spec.id}`,
      `Tráfego agregado · ${group.spec.title}`,
      'Soma real dos LAGs canônicos com alinhamento temporal do NetVision; ausência de amostra não vira zero. Membros físicos e observações correlacionadas não entram na soma.',
    ),
    queries: [],
    aggregates: [
      {
        refId: 'agg_rx',
        operation: 'sum',
        metric: 'interface.traffic.rx_bps',
        sources,
        reducer: 'avg',
        legend: `${group.spec.title} · RX agregado`,
      },
      {
        refId: 'agg_tx',
        operation: 'sum',
        metric: 'interface.traffic.tx_bps',
        sources,
        reducer: 'avg',
        legend: `${group.spec.title} · TX agregado`,
      },
    ],
  };
}

function prefixQuery(session: UplinksSession, index: number): ChartPanelQuery {
  const label =
    session.interfaceAlias || session.peerDescription || session.interfaceName || session.displayName || session.peerAddress;
  return {
    refId: `p${index + 1}`,
    metric: 'bgp.peer.received_prefixes',
    target: { bgpPeerId: session.peerId },
    reducer: 'avg',
    legend: `${label} · ${session.hostname} · ${session.peerAddress}`,
  };
}

function buildPrefixPanels(
  group: UplinksResolvedGroup,
  family: 'IPV4' | 'IPV6',
): ChartPanelDefinition[] {
  // Séries por sessão observada (não por endpoint): sessões distintas no mesmo peer
  // em roteadores diferentes continuam visíveis; os totais é que evitam dupla contagem.
  const sessions = [...group.sessions]
    .filter((session) => session.addressFamily === family && session.classification.category !== 'INTERNAL')
    .sort((left, right) => Number(right.canonical) - Number(left.canonical) || left.hostname.localeCompare(right.hostname) || left.peerAddress.localeCompare(right.peerAddress));
  if (sessions.length === 0) return [];
  const chunkSize = CHART_QUERY_LIMITS.maxQueriesPerRequest;
  const chunks: UplinksSession[][] = [];
  for (let index = 0; index < sessions.length; index += chunkSize) chunks.push(sessions.slice(index, index + chunkSize));
  const familyLabel = family === 'IPV4' ? 'IPv4' : 'IPv6';
  return chunks.map((chunk, chunkIndex) => {
    const suffix = chunks.length > 1 ? ` (parte ${chunkIndex + 1})` : '';
    const idSuffix = chunks.length > 1 ? `-${chunkIndex + 1}` : '';
    return {
      ...panelBase(
        `prefix-${group.spec.id}-${family.toLowerCase()}${idSuffix}`,
        `Prefixos recebidos (${familyLabel}) · ${group.spec.title}${suffix}`,
        'Série histórica por sessão observada (cada roteador e família BGP têm sua própria linha, mesmo quando o peer compartilha endereço/ASN). Ausência de amostra é exibida como lacuna, nunca como zero.',
      ),
      queries: chunk.map(prefixQuery),
    };
  });
}

export function buildUplinksGroupPanels(group: UplinksResolvedGroup): UplinksGroupPanels {
  const traffic: ChartPanelDefinition[] = [];
  const utilization: ChartPanelDefinition[] = [];
  for (const link of group.links) {
    const trafficPanel = buildLinkTrafficPanel(group, link);
    if (trafficPanel) traffic.push(trafficPanel);
    const utilizationPanel = buildLinkUtilizationPanel(group, link);
    if (utilizationPanel) utilization.push(utilizationPanel);
  }
  const aggregate = buildAggregateTrafficPanel(group);
  if (aggregate) traffic.push(aggregate);
  const prefix = [...buildPrefixPanels(group, 'IPV4'), ...buildPrefixPanels(group, 'IPV6')];
  return { group, traffic, utilization, prefix };
}

export function buildAllUplinksPanels(groups: readonly UplinksResolvedGroup[]): {
  byGroup: Map<string, UplinksGroupPanels>;
  all: ChartPanelDefinition[];
} {
  const byGroup = new Map<string, UplinksGroupPanels>();
  const all: ChartPanelDefinition[] = [];
  for (const group of groups) {
    const panels = buildUplinksGroupPanels(group);
    byGroup.set(group.spec.id, panels);
    all.push(...panels.traffic, ...panels.utilization, ...panels.prefix);
  }
  return { byGroup, all };
}
