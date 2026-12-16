/**
 * Motor genérico da aba UPLINKS BGP.
 *
 * Não conhece a IMPLANTAR nem o Grafana: recebe o perfil declarativo da operadora
 * (categorias, ASNs, grupos e seletores de enlace), classifica o inventário real
 * de peers BGP e resolve os grupos sem inventar interfaces ou capacidades.
 */
import type {
  BgpAddressFamily,
  BgpDashboardPeer,
  BgpPeerState,
  ChartResolveResponse,
  ChartResolvedInterface,
} from '@gmj/shared';

export const UPLINKS_STALE_AFTER_SECONDS = 15 * 60;

export type UplinksBgpCategory =
  | 'TRANSIT'
  | 'IX_ROUTE_SERVER'
  | 'IX_BILATERAL'
  | 'PNI'
  | 'EXTERNAL_PEERING'
  | 'CUSTOMER'
  | 'INTERNAL'
  | 'UNKNOWN';

export type UplinksConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type UplinksFreshness = 'FRESH' | 'STALE' | 'NEVER_POLLED';
export type UplinksHealth = 'HEALTHY' | 'UNVERIFIED' | 'DOWN' | 'DOWN_UNVERIFIED';

export type UplinksQualityFlag =
  | 'NO_INTERFACE'
  | 'NO_DESCRIPTION'
  | 'NO_REMOTE_AS'
  | 'ESTABLISHED_WITHOUT_POLL'
  | 'STALE_POLL'
  | 'INTERFACE_DOWN_SESSION_UP'
  | 'CORRELATED_OBSERVATION'
  | 'MONITORING_DISABLED';

export interface UplinksClassification {
  category: UplinksBgpCategory;
  confidence: UplinksConfidence;
  evidence: string[];
  provider: string | null;
}

export interface UplinksSession {
  peerId: string;
  deviceId: string;
  hostname: string;
  deviceDisplayName: string;
  peerAddress: string;
  addressFamily: BgpAddressFamily;
  remoteAs: string | null;
  localAs: string | null;
  displayName: string;
  peerDescription: string | null;
  interfaceId: string | null;
  interfaceName: string | null;
  interfaceAlias: string | null;
  interfaceOperStatus: string | null;
  interfaceAdminStatus: string | null;
  interfaceSpeedBps: number | null;
  rxBps: number | null;
  txBps: number | null;
  state: BgpPeerState;
  established: boolean;
  adminState: string;
  monitoringEnabled: boolean;
  receivedPrefixes: number | null;
  establishedSince: string | null;
  lastStateChangedAt: string | null;
  lastPollingAt: string | null;
  lastDiscoveryAt: string | null;
  classification: UplinksClassification;
  freshness: UplinksFreshness;
  pollingAgeSeconds: number | null;
  uptimeSeconds: number | null;
  health: UplinksHealth;
  flags: UplinksQualityFlag[];
  endpointKey: string;
  correlatedPeerIds: string[];
  canonical: boolean;
  groupId: string | null;
}

export interface UplinksGroupMatch {
  categories?: UplinksBgpCategory[];
  asns?: string[];
  aliases?: string[];
  aliasContains?: string[];
  peerAddresses?: string[];
  hosts?: string[];
}

export type UplinksGroupKind = 'TRANSIT' | 'IX' | 'PNI' | 'PRIVATE' | 'OTHER';

export interface UplinksLinkSpec {
  id: string;
  label: string;
  host: string;
  interface: string;
  role?: 'PRIMARY' | 'BACKUP' | 'TEST' | 'PHYSICAL_MEMBER' | 'L2';
  /** false = resolve apenas status/óptica, sem gráficos de tráfego. */
  traffic?: boolean;
  /** false = não exibir utilização (ex.: subinterface/VLAN sem capacidade própria). */
  utilization?: boolean;
  /** true = velocidade herdada do agregado; nunca usar como capacidade do serviço. */
  inheritedCapacity?: boolean;
  note?: string;
  /** Membros físicos usados apenas para leitura óptica individual (nunca somados). */
  opticalMembers?: Array<{ host: string; interface: string }>;
}

export interface UplinksGroupSpec {
  id: string;
  title: string;
  subtitle?: string;
  kind: UplinksGroupKind;
  locality?: string;
  order: number;
  /** Grupo prioritário no topo da visão padrão (ex.: trânsitos principais e IXs). */
  featured?: boolean;
  match?: UplinksGroupMatch;
  links?: UplinksLinkSpec[];
  aggregate?: boolean;
  /** Exibido quando o grupo existe no inventário físico mas não há sessão BGP coletada. */
  sessionsUnavailableReason?: string;
  note?: string;
}

export interface UplinksTransitDefinition {
  name: string;
  confidence: UplinksConfidence;
  note?: string;
}

export interface UplinksBgpProfile {
  operator: string;
  title: string;
  description?: string;
  staleAfterSeconds?: number;
  internalAsns: string[];
  ownHostnames: string[];
  internalAliases?: Array<{ host: string; alias: string }>;
  ownPeerAddresses: string[];
  transitAsns: Record<string, UplinksTransitDefinition>;
  routeServerAsns: string[];
  ixAliasPrefixes: string[];
  pniAliasTerms: string[];
  peeringHosts: string[];
  customerHosts: string[];
  inheritedCapacityHosts: string[];
  groups: UplinksGroupSpec[];
}

export interface UplinksResolvedLink {
  spec: UplinksLinkSpec;
  interface: ChartResolvedInterface | null;
  opticalMembers: Array<{ label: string; interface: ChartResolvedInterface }>;
  capacityReliable: boolean;
  utilizationAllowed: boolean;
}

export interface UplinksResolvedGroup {
  spec: UplinksGroupSpec;
  sessions: UplinksSession[];
  endpoints: UplinksSession[];
  prefixTotal: number | null;
  counts: {
    observations: number;
    endpoints: number;
    established: number;
    healthy: number;
    unverified: number;
    down: number;
    issues: number;
  };
  links: UplinksResolvedLink[];
  auto: boolean;
}

export interface UplinksSummary {
  observations: number;
  endpoints: number;
  healthy: number;
  establishedUnverified: number;
  downFresh: number;
  downUnverified: number;
  staleObservations: number;
  neverPolled: number;
  qualityIssues: number;
  prefixTotal: number | null;
  endpointsWithPrefixes: number;
  byFamily: Record<BgpAddressFamily, number>;
  byCategory: Record<UplinksBgpCategory, number>;
}

const upper = (value: string | null | undefined) => (value ?? '').trim().toUpperCase();

export function uplinksEndpointKey(peer: Pick<BgpDashboardPeer, 'addressFamily' | 'peerAddress' | 'remoteAs'>): string {
  // O mesmo endereço pode aparecer em VRFs/roteadores diferentes com AS remoto distinto.
  return `${peer.addressFamily}|${peer.peerAddress}|${peer.remoteAs ?? ''}`;
}

export function assessUplinksFreshness(
  lastPollingAt: string | null | undefined,
  nowMs: number,
  staleAfterSeconds = UPLINKS_STALE_AFTER_SECONDS,
): { freshness: UplinksFreshness; ageSeconds: number | null } {
  if (!lastPollingAt) return { freshness: 'NEVER_POLLED', ageSeconds: null };
  const at = Date.parse(lastPollingAt);
  if (!Number.isFinite(at)) return { freshness: 'NEVER_POLLED', ageSeconds: null };
  const ageSeconds = Math.max(0, Math.round((nowMs - at) / 1000));
  return { freshness: ageSeconds > staleAfterSeconds ? 'STALE' : 'FRESH', ageSeconds };
}

function rawCategory(peer: BgpDashboardPeer, profile: UplinksBgpProfile): UplinksBgpCategory {
  const remoteAs = peer.remoteAs ?? '';
  const alias = upper(peer.interface?.alias);
  const interfaceName = upper(peer.interface?.name);
  if (
    profile.ownHostnames.includes(peer.deviceHostname) ||
    profile.internalAsns.includes(remoteAs) ||
    profile.ownPeerAddresses.includes(peer.peerAddress) ||
    (profile.internalAliases ?? []).some(
      (item) => item.host === peer.deviceHostname && item.alias.toUpperCase() === alias,
    )
  ) {
    return 'INTERNAL';
  }
  if (profile.transitAsns[remoteAs]) return 'TRANSIT';
  if (profile.routeServerAsns.includes(remoteAs)) return 'IX_ROUTE_SERVER';
  if (profile.ixAliasPrefixes.some((prefix) => alias.startsWith(prefix.toUpperCase()))) {
    return 'IX_BILATERAL';
  }
  const haystack = `${alias} ${upper(peer.peerDescription)}`.trim();
  if (profile.pniAliasTerms.some((term) => haystack.includes(term.toUpperCase()))) return 'PNI';
  if (profile.peeringHosts.includes(peer.deviceHostname)) return 'EXTERNAL_PEERING';
  if (profile.customerHosts.includes(peer.deviceHostname)) return 'CUSTOMER';
  if (!peer.remoteAs && !alias && interfaceName.startsWith('VIRTUAL-ETHERNET')) return 'INTERNAL';
  return 'UNKNOWN';
}

function endpointCategory(peers: BgpDashboardPeer[], profile: UplinksBgpProfile): UplinksBgpCategory {
  const categories = peers.map((peer) => rawCategory(peer, profile));
  if (categories.includes('TRANSIT')) return 'TRANSIT';
  const fromPrimary = peers
    .filter((peer) => !profile.ownHostnames.includes(peer.deviceHostname) && peer.interface?.id)
    .map((peer) => rawCategory(peer, profile))
    .find((category) => category !== 'UNKNOWN');
  return fromPrimary ?? categories.find((category) => category !== 'UNKNOWN') ?? 'UNKNOWN';
}

function classify(
  peer: BgpDashboardPeer,
  category: UplinksBgpCategory,
  profile: UplinksBgpProfile,
  correlated: boolean,
): UplinksClassification {
  const alias = peer.interface?.alias ?? null;
  const iface = peer.interface?.name ?? null;
  const remoteAs = peer.remoteAs ?? null;
  const baseEvidence = [alias ? `Interface ${iface ?? '?'} (${alias})` : iface ? `Interface ${iface}` : 'Sem interface correlacionada'];
  const hostEvidence = `${peer.deviceHostname} · ${peer.peerAddress}`;
  switch (category) {
    case 'TRANSIT': {
      const definition = remoteAs ? profile.transitAsns[remoteAs] : undefined;
      if (definition) {
        return {
          category,
          confidence: definition.confidence,
          provider: definition.name,
          evidence: [
            `ASN remoto ${remoteAs} declarado como trânsito (${definition.name})`,
            ...(definition.note ? [definition.note] : []),
            hostEvidence,
            ...baseEvidence,
          ],
        };
      }
      return {
        category,
        confidence: 'MEDIUM',
        provider: remoteAs ? `AS${remoteAs}` : null,
        evidence: [`Sessão full-table/trânsito observada em ${peer.deviceHostname}`, hostEvidence, ...baseEvidence],
      };
    }
    case 'IX_ROUTE_SERVER':
      return {
        category,
        confidence: 'HIGH',
        provider: alias ? `Route server · ${alias}` : 'Route server do IX',
        evidence: [`ASN ${remoteAs ?? 'N/D'} é route server do IX`, ...baseEvidence, hostEvidence],
      };
    case 'IX_BILATERAL':
      return {
        category,
        confidence: 'HIGH',
        provider: alias,
        evidence: [`Sessão bilateral em VLAN de IX (${alias ?? 'sem alias'})`, hostEvidence],
      };
    case 'PNI':
      return {
        category,
        confidence: 'HIGH',
        provider: alias,
        evidence: [`PNI/peering privado identificado por interface/descrição (${alias ?? iface ?? 'N/D'})`, hostEvidence],
      };
    case 'EXTERNAL_PEERING':
      return {
        category,
        confidence: 'MEDIUM',
        provider: alias,
        evidence: [
          `Sessão eBGP privada em ${peer.deviceHostname} fora de VLAN de IX (${alias ?? 'sem alias'})`,
          hostEvidence,
        ],
      };
    case 'CUSTOMER':
      return {
        category,
        confidence: 'MEDIUM',
        provider: alias,
        evidence: [
          `Sessão eBGP ponto a ponto em ${peer.deviceHostname} (${alias ?? iface ?? 'sem descrição'})`,
          peer.receivedPrefixes !== null && peer.receivedPrefixes <= 50
            ? `Recebe ${peer.receivedPrefixes} prefixo(s) do peer; sem contrato/role de cliente no NetVision`
            : 'Classificação por topologia privada; o NetVision não possui role de cliente/peering preenchido',
          hostEvidence,
        ],
      };
    case 'INTERNAL':
      return {
        category,
        confidence: 'HIGH',
        provider: 'Rede própria',
        evidence: [
          profile.internalAsns.includes(remoteAs ?? '')
            ? `ASN ${remoteAs} é o AS local da operadora`
            : profile.ownPeerAddresses.includes(peer.peerAddress)
              ? 'Endereço de roteador próprio da operadora'
              : profile.ownHostnames.includes(peer.deviceHostname)
                ? 'Equipamento de rede própria'
                : 'Alias de equipamento interno da operadora',
          ...baseEvidence,
        ],
      };
    default:
      return {
        category: 'UNKNOWN',
        confidence: 'LOW',
        provider: null,
        evidence: [
          `Sessão sem correlação de interface/descrição${correlated ? ' (observação correlacionada)' : ''}`,
          hostEvidence,
          ...baseEvidence,
        ],
      };
  }
}

function sessionScore(session: Omit<UplinksSession, 'canonical'>, hostOrder: string[]): number {
  const index = hostOrder.indexOf(session.hostname);
  const hostRank = index >= 0 ? hostOrder.length - index : 0;
  const prefixes = session.receivedPrefixes ?? 0;
  return (
    (session.established ? 8 : 0) +
    (session.freshness === 'FRESH' ? 4 : 0) +
    (prefixes > 0 ? Math.log10(prefixes + 1) / 100 : 0) +
    hostRank * 0.000001
  );
}

export function buildUplinksSessions(
  peers: readonly BgpDashboardPeer[],
  profile: UplinksBgpProfile,
  nowMs: number,
  primaryHostOrder: string[] = [],
): UplinksSession[] {
  const staleAfter = profile.staleAfterSeconds ?? UPLINKS_STALE_AFTER_SECONDS;
  const byEndpoint = new Map<string, BgpDashboardPeer[]>();
  for (const peer of peers) {
    const key = uplinksEndpointKey(peer);
    const list = byEndpoint.get(key) ?? [];
    list.push(peer);
    byEndpoint.set(key, list);
  }
  const categoryByEndpoint = new Map<string, UplinksBgpCategory>();
  for (const [key, observations] of byEndpoint) {
    categoryByEndpoint.set(key, endpointCategory(observations, profile));
  }

  const sessions: UplinksSession[] = [];
  for (const peer of peers) {
    const endpointKey = uplinksEndpointKey(peer);
    const category = categoryByEndpoint.get(endpointKey) ?? 'UNKNOWN';
    const correlated = (byEndpoint.get(endpointKey)?.length ?? 1) > 1;
    const classification = classify(peer, category, profile, correlated);
    const { freshness, ageSeconds } = assessUplinksFreshness(peer.lastPollingAt, nowMs, staleAfter);
    const establishedSinceMs = peer.establishedSince ? Date.parse(peer.establishedSince) : NaN;
    const uptimeSeconds =
      peer.established && Number.isFinite(establishedSinceMs)
        ? Math.max(0, Math.round((nowMs - establishedSinceMs) / 1000))
        : null;
    const flags: UplinksQualityFlag[] = [];
    if (!peer.interface?.id) flags.push('NO_INTERFACE');
    if (!peer.peerDescription && !peer.interface?.alias) flags.push('NO_DESCRIPTION');
    if (!peer.remoteAs) flags.push('NO_REMOTE_AS');
    if (peer.established && freshness === 'NEVER_POLLED') flags.push('ESTABLISHED_WITHOUT_POLL');
    if (freshness === 'STALE') flags.push('STALE_POLL');
    if (peer.established && peer.interface?.operStatus && peer.interface.operStatus !== 'UP') {
      flags.push('INTERFACE_DOWN_SESSION_UP');
    }
    if (correlated) flags.push('CORRELATED_OBSERVATION');
    if (!peer.monitoringEnabled) flags.push('MONITORING_DISABLED');
    const health: UplinksHealth = peer.established
      ? freshness === 'FRESH'
        ? 'HEALTHY'
        : 'UNVERIFIED'
      : freshness === 'FRESH'
        ? 'DOWN'
        : 'DOWN_UNVERIFIED';
    sessions.push({
      peerId: peer.id,
      deviceId: peer.deviceId,
      hostname: peer.deviceHostname,
      deviceDisplayName: peer.deviceDisplayName,
      peerAddress: peer.peerAddress,
      addressFamily: peer.addressFamily,
      remoteAs: peer.remoteAs,
      localAs: peer.localAs,
      displayName: peer.displayName,
      peerDescription: peer.peerDescription ?? null,
      interfaceId: peer.interface?.id ?? null,
      interfaceName: peer.interface?.name ?? null,
      interfaceAlias: peer.interface?.alias ?? null,
      interfaceOperStatus: peer.interface?.operStatus ?? null,
      interfaceAdminStatus: peer.interface?.adminStatus ?? null,
      interfaceSpeedBps: peer.interface?.speedBps ?? null,
      rxBps: peer.interface?.rxBps ?? null,
      txBps: peer.interface?.txBps ?? null,
      state: peer.state,
      established: peer.established,
      adminState: peer.adminState,
      monitoringEnabled: peer.monitoringEnabled,
      receivedPrefixes: peer.receivedPrefixes,
      establishedSince: peer.establishedSince,
      lastStateChangedAt: peer.lastStateChangedAt ?? null,
      lastPollingAt: peer.lastPollingAt,
      lastDiscoveryAt: peer.lastDiscoveryAt,
      classification,
      freshness,
      pollingAgeSeconds: ageSeconds,
      uptimeSeconds,
      health,
      flags,
      endpointKey,
      correlatedPeerIds: (byEndpoint.get(endpointKey) ?? []).map((item) => item.id).filter((id) => id !== peer.id),
      canonical: false,
      groupId: null,
    });
  }

  const byKey = new Map<string, UplinksSession[]>();
  for (const session of sessions) {
    const list = byKey.get(session.endpointKey) ?? [];
    list.push(session);
    byKey.set(session.endpointKey, list);
  }
  for (const list of byKey.values()) {
    const best = [...list].sort((left, right) => sessionScore(right, primaryHostOrder) - sessionScore(left, primaryHostOrder))[0];
    if (best) best.canonical = true;
  }
  return sessions;
}

export function summarizeUplinks(sessions: readonly UplinksSession[]): UplinksSummary {
  const external = sessions.filter((session) => session.classification.category !== 'INTERNAL');
  const endpoints = external.filter((session) => session.canonical);
  const byCategory = {
    TRANSIT: 0,
    IX_ROUTE_SERVER: 0,
    IX_BILATERAL: 0,
    PNI: 0,
    EXTERNAL_PEERING: 0,
    CUSTOMER: 0,
    INTERNAL: 0,
    UNKNOWN: 0,
  } satisfies Record<UplinksBgpCategory, number>;
  for (const session of sessions) byCategory[session.classification.category] += 1;
  // Total atual só usa amostras recentes: valor antigo não é apresentado como atual.
  const prefixSessions = endpoints.filter(
    (session) => session.freshness === 'FRESH' && session.receivedPrefixes !== null,
  );
  const prefixTotal = prefixSessions.length
    ? prefixSessions.reduce((sum, session) => sum + (session.receivedPrefixes ?? 0), 0)
    : null;
  const byFamily: Record<BgpAddressFamily, number> = { IPV4: 0, IPV6: 0 };
  for (const endpoint of endpoints) byFamily[endpoint.addressFamily] += 1;
  return {
    observations: external.length,
    endpoints: endpoints.length,
    healthy: external.filter((session) => session.health === 'HEALTHY').length,
    establishedUnverified: external.filter((session) => session.health === 'UNVERIFIED').length,
    downFresh: external.filter((session) => session.health === 'DOWN').length,
    downUnverified: external.filter((session) => session.health === 'DOWN_UNVERIFIED').length,
    staleObservations: external.filter((session) => session.freshness === 'STALE').length,
    neverPolled: external.filter((session) => session.freshness === 'NEVER_POLLED').length,
    qualityIssues: external.filter((session) => session.flags.length > 0).length,
    prefixTotal,
    endpointsWithPrefixes: prefixSessions.length,
    byFamily,
    byCategory,
  };
}

function slugify(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'sem-nome'
  );
}

function matchesGroup(spec: UplinksGroupSpec, session: UplinksSession): boolean {
  const match = spec.match;
  if (!match) return false;
  const checks: boolean[] = [];
  if (match.categories) checks.push(match.categories.includes(session.classification.category));
  if (match.asns) checks.push(Boolean(session.remoteAs && match.asns.includes(session.remoteAs)));
  if (match.aliases) {
    checks.push(match.aliases.some((alias) => alias.toUpperCase() === upper(session.interfaceAlias)));
  }
  if (match.peerAddresses) checks.push(match.peerAddresses.includes(session.peerAddress));
  if (match.hosts) checks.push(match.hosts.includes(session.hostname));
  if (match.aliasContains) {
    const haystack = `${upper(session.interfaceAlias)} ${upper(session.peerDescription)} ${upper(session.displayName)}`;
    checks.push(match.aliasContains.some((term) => haystack.includes(term.toUpperCase())));
  }
  // Campos de um mesmo grupo funcionam como OR (ex.: IX.SP combina alias das VLANs + IPs dos route servers).
  return checks.length > 0 && checks.some(Boolean);
}

function groupCounts(sessions: UplinksSession[]): UplinksResolvedGroup['counts'] {
  const endpoints = sessions.filter((session) => session.canonical);
  return {
    observations: sessions.length,
    endpoints: endpoints.length,
    established: endpoints.filter((session) => session.established).length,
    healthy: sessions.filter((session) => session.health === 'HEALTHY').length,
    unverified: sessions.filter((session) => session.health === 'UNVERIFIED').length,
    down: endpoints.filter((session) => !session.established).length,
    issues: sessions.filter((session) => session.flags.length > 0).length,
  };
}

function groupPrefixTotal(sessions: UplinksSession[]): number | null {
  const endpoints = sessions.filter(
    (session) => session.canonical && session.freshness === 'FRESH' && session.receivedPrefixes !== null,
  );
  return endpoints.length ? endpoints.reduce((sum, session) => sum + (session.receivedPrefixes ?? 0), 0) : null;
}

function sortSessions(sessions: UplinksSession[]): UplinksSession[] {
  return [...sessions].sort(
    (left, right) =>
      left.hostname.localeCompare(right.hostname) ||
      left.addressFamily.localeCompare(right.addressFamily) ||
      left.peerAddress.localeCompare(right.peerAddress),
  );
}

/** Classifica, atribui cada sessão a um único grupo declarativo e resolve os grupos. */
export function resolveUplinksGroups(
  profile: UplinksBgpProfile,
  sessions: UplinksSession[],
): { sessions: UplinksSession[]; groups: UplinksResolvedGroup[] } {
  const external = sessions.filter((session) => session.classification.category !== 'INTERNAL');
  const groupByPeer = new Map<string, string>();
  const groupSpecs = new Map<string, UplinksGroupSpec>();
  for (const spec of profile.groups) groupSpecs.set(spec.id, spec);

  for (const spec of profile.groups) {
    for (const session of external) {
      if (groupByPeer.has(session.peerId)) continue;
      if (matchesGroup(spec, session)) groupByPeer.set(session.peerId, spec.id);
    }
  }
  // Observações correlacionadas (ex.: MX204 sem interface) herdam o grupo do endpoint.
  const groupByEndpoint = new Map<string, string>();
  for (const session of external) {
    const gid = groupByPeer.get(session.peerId);
    if (gid && !groupByEndpoint.has(session.endpointKey)) groupByEndpoint.set(session.endpointKey, gid);
  }
  for (const session of external) {
    if (groupByPeer.has(session.peerId)) continue;
    const inherited = groupByEndpoint.get(session.endpointKey);
    if (inherited) groupByPeer.set(session.peerId, inherited);
  }

  const autoGroups = new Map<string, UplinksSession[]>();
  const autoClusterByEndpoint = new Map<string, UplinksSession[]>();
  for (const session of external) {
    if (groupByPeer.has(session.peerId)) continue;
    const cluster = autoClusterByEndpoint.get(session.endpointKey) ?? [];
    cluster.push(session);
    autoClusterByEndpoint.set(session.endpointKey, cluster);
  }
  for (const cluster of autoClusterByEndpoint.values()) {
    // Um endpoint pode ter observação no MX204 sem interface; o grupo é definido pela
    // observação mais descritiva (F1A/NE8) e todos os membros entram no mesmo grupo.
    const representative = [...cluster].sort((left, right) => {
      const score = (item: UplinksSession) =>
        (item.interfaceAlias?.trim() ? 4 : 0) +
        (item.interfaceName?.trim() ? 2 : 0) +
        (item.hostname.includes('MX204') ? 0 : 1);
      return score(right) - score(left) || left.hostname.localeCompare(right.hostname) || left.peerAddress.localeCompare(right.peerAddress);
    })[0]!;
    const alias = representative.interfaceAlias?.trim();
    const category = representative.classification.category;
    const baseKey = alias
      ? `auto-${slugify(category)}-${slugify(alias)}`
      : representative.interfaceName
        ? `auto-${slugify(category)}-${slugify(representative.hostname)}-${slugify(representative.interfaceName)}`
        : `auto-${slugify(category)}-${slugify(representative.hostname)}-sem-interface`;
    const members = autoGroups.get(baseKey) ?? [];
    members.push(...cluster);
    autoGroups.set(baseKey, members);
    for (const session of cluster) groupByPeer.set(session.peerId, baseKey);
  }
  for (const [baseKey, members] of autoGroups) {
    const first = members[0]!;
    const alias = first.interfaceAlias?.trim();
    const category = first.classification.category;
    const links: UplinksLinkSpec[] = [];
    const seen = new Set<string>();
    for (const member of members) {
      if (!member.interfaceName) continue;
      const key = `${member.hostname}\u0000${member.interfaceName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({
        id: `link-${slugify(member.hostname)}-${slugify(member.interfaceName)}`,
        label: `${member.hostname} · ${member.interfaceName}${member.interfaceAlias ? ` (${member.interfaceAlias})` : ''}`,
        host: member.hostname,
        interface: member.interfaceName,
        traffic: true,
        utilization: false,
        inheritedCapacity: profile.inheritedCapacityHosts.includes(member.hostname),
      });
    }
    groupSpecs.set(baseKey, {
      id: baseKey,
      title:
        alias ||
        (first.interfaceName
          ? `${first.hostname} · ${first.interfaceName}`
          : `Sem interface/descrição · ${first.hostname}`),
      subtitle:
        category === 'CUSTOMER'
          ? 'Cliente / peering privado (F1A)'
          : category === 'EXTERNAL_PEERING'
            ? 'Peering externo privado'
            : category === 'UNKNOWN'
              ? 'Sessão sem classificação validada'
              : 'Peering externo',
      kind: 'PRIVATE',
      order: 900,
      links,
      ...(category === 'UNKNOWN'
        ? { note: 'Sessão sem interface/descrição suficiente; classificação pendente de validação.' }
        : {}),
    });
  }

  for (const session of sessions) {
    session.groupId = groupByPeer.get(session.peerId) ?? null;
  }

  const byGroup = new Map<string, UplinksSession[]>();
  for (const session of external) {
    const gid = groupByPeer.get(session.peerId);
    if (!gid) continue;
    const list = byGroup.get(gid) ?? [];
    list.push(session);
    byGroup.set(gid, list);
  }

  const groups: UplinksResolvedGroup[] = [];
  for (const spec of groupSpecs.values()) {
    const members = byGroup.get(spec.id) ?? [];
    const sorted = sortSessions(members);
    const endpoints = sorted.filter((session) => session.canonical);
    groups.push({
      spec,
      sessions: sorted,
      endpoints,
      prefixTotal: groupPrefixTotal(sorted),
      counts: groupCounts(sorted),
      links: [],
      auto: spec.id.startsWith('auto-'),
    });
  }
  groups.sort((left, right) => left.spec.order - right.spec.order || left.spec.title.localeCompare(right.spec.title));
  return { sessions, groups };
}

export function uplinksResolveSelectors(groups: readonly UplinksResolvedGroup[]): {
  devices: string[];
  interfaces: Array<{ hostname: string; name: string }>;
} {
  const devices = new Set<string>();
  const interfaces = new Map<string, { hostname: string; name: string }>();
  const add = (host: string, name: string) => {
    if (!host || !name) return;
    devices.add(host);
    interfaces.set(`${host}\u0000${name}`, { hostname: host, name });
  };
  for (const group of groups) {
    for (const link of group.spec.links ?? []) {
      add(link.host, link.interface);
      for (const member of link.opticalMembers ?? []) add(member.host, member.interface);
    }
  }
  return { devices: [...devices], interfaces: [...interfaces.values()] };
}

export function resolveUplinksLinks(
  groups: readonly UplinksResolvedGroup[],
  resolution: ChartResolveResponse,
): UplinksResolvedGroup[] {
  const interfaces = new Map(
    resolution.interfaces.map((item) => [`${item.selector.hostname}\u0000${item.selector.name}`, item]),
  );
  return groups.map((group) => ({
    ...group,
    links: (group.spec.links ?? []).map((spec): UplinksResolvedLink => {
      const iface = interfaces.get(`${spec.host}\u0000${spec.interface}`) ?? null;
      const opticalMembers = (spec.opticalMembers ?? [])
        .map((member) => {
          const resolved = interfaces.get(`${member.host}\u0000${member.interface}`);
          return resolved ? { label: `${member.host} · ${member.interface}`, interface: resolved } : null;
        })
        .filter((item): item is { label: string; interface: ChartResolvedInterface } => item !== null);
      const capacityReliable = Boolean(
        iface && !spec.inheritedCapacity && typeof iface.speedBps === 'number' && iface.speedBps > 0,
      );
      return {
        spec,
        interface: iface,
        opticalMembers,
        capacityReliable,
        utilizationAllowed: capacityReliable && spec.utilization !== false,
      };
    }),
  }));
}

export const CATEGORY_LABELS: Record<UplinksBgpCategory, string> = {
  TRANSIT: 'Trânsito IP',
  IX_ROUTE_SERVER: 'IX · route server',
  IX_BILATERAL: 'IX · bilateral',
  PNI: 'PNI',
  EXTERNAL_PEERING: 'Peering externo',
  CUSTOMER: 'Cliente / privado',
  INTERNAL: 'Interno',
  UNKNOWN: 'Não classificado',
};

export const FRESHNESS_LABELS: Record<UplinksFreshness, string> = {
  FRESH: 'Amostra recente',
  STALE: 'Amostra desatualizada',
  NEVER_POLLED: 'Sem horário de coleta',
};

export function formatBps(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'];
  let scaled = Math.max(0, value);
  let index = 0;
  while (scaled >= 1000 && index < units.length - 1) {
    scaled /= 1000;
    index += 1;
  }
  return `${scaled.toLocaleString('pt-BR', { maximumFractionDigits: scaled >= 100 ? 0 : 1 })} ${units[index]}`;
}

export function formatPrefixCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  return Math.round(value).toLocaleString('pt-BR');
}

export function formatAgeSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 'N/D';
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
  return `${Math.floor(seconds / 86400)} d ${Math.floor((seconds % 86400) / 3600)} h`;
}
