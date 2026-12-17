import {
  type VsiMacAuthorization,
  ALERT_CENTER_DEFAULT_LIMIT,
  type AddDeviceResult,
  type Alarm,
  type AlarmRuleDto,
  type AlarmSuppression,
  type AlarmSuppressionMode,
  type AlarmSuppressionReason,
  type AlertCenterListQuery,
  type AlertCenterResponse,
  type AlertCenterSummary,
  type AuthUser,
  type BasicAlarmRuleKey,
  type InterfaceOccurrence,
  type OperationalOccurrenceAckResponse,
  type BgpAlertsResponse,
  type BgpAddressFamilyFilter,
  type BgpAdminAction,
  type BgpAdvertisedRoutesResponse,
  type BgpDashboardPeer,
  type BgpDashboardResponse,
  type BgpHistoryPeriod,
  type BgpPeerAdminStateResponse,
  type BgpPeerHistoryResponse,
  type BgpScope,
  type BgpStateFilter,
  type ChangePasswordInput,
  type CreateLinkInput,
  type CreateMapInput,
  type CreateHostInput,
  type CreateGenericNodeInput,
  type CreatePublicViewInput,
  type CreateUserInput,
  type AssistedDiscoveryPreview,
  type ConnectionTestResult,
  type DiscoveryApplyResult,
  type DiscoveryApplySelection,
  type DeviceType,
  type DiscoveryReview,
  type HistoryPeriod,
  type HistoryRangePeriod,
  type InterfaceHistoryRange,
  type HostRecord,
  type InterfaceSearchResult,
  type LldpApplyResult,
  type LldpApplySelection,
  type LldpTopologyPreview,
  type LoginInput,
  type MapNode,
  type MapPlaylist,
  type MapSummary,
  type MapWidget,
  type MplsHostOverview,
  type MplsPw,
  type MplsStateEvent,
  type MplsVsi,
  type MetricPoint,
  type NetworkLink,
  type NetworkMap,
  type OpticalHistoryPoint,
  type Position,
  type PublicView,
  type PublicViewResponse,
  type CreatePhysicalAssetInput,
  type CreatePhysicalConnectionInput,
  type UpdatePhysicalConnectionInput,
  type CreatePhysicalModuleInput,
  type CreatePhysicalPortInput,
  type CreatePhysicalRackInput,
  type CreatePhysicalSiteInput,
  type PhysicalAsset,
  type PhysicalCatalogEntry,
  type PhysicalConnection,
  type PhysicalHardwareApplyInput,
  type PhysicalHardwareApplyResult,
  type PhysicalHardwareDiscoveryPreview,
  type PhysicalInventory,
  type PhysicalInterfaceSyncReport,
  type PhysicalLldpSuggestion,
  type PhysicalModule,
  type PhysicalPath,
  type PhysicalPort,
  type PhysicalPortLocation,
  type PhysicalRack,
  type PhysicalReconcileResult,
  type PhysicalSite,
  type UpdatePhysicalPortInput,
  type UpdateMapInput,
  type UpdateLinkInput,
  type UpdateHostInput,
  type UpdateMapNodePppInput,
  type UpdateConceptualNodeInput,
  type UpdateMapWidgetInput,
  type UpdatePublicViewInput,
  type UpdateUserInput,
  type UpsertMapWidgetInput,
  type UserAccount,
  type ZabbixImportPreview,
  type ZabbixImportResult,
} from '@gmj/shared';
import { normalizeMplsOverview } from './mpls-overview';

export function apiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/+$/, '');

  if (typeof window === 'undefined') {
    // Server-side requests need an absolute URL. Prefer the internal API URL
    // configured for the Next.js rewrite (API_INTERNAL_URL), which points
    // straight at the API process, then fall back to the default port.
    const internal = process.env.API_INTERNAL_URL?.trim().replace(/\/+$/, '');
    return configured || internal || 'http://127.0.0.1:3333';
  }

  // Client-side: use the same origin and let Next.js rewrite /api/* to the
  // internal API. This keeps NAT/reverse proxy setups working with only the
  // web port exposed. An explicit non-local API URL still takes precedence.
  if (!configured) return '';
  const configuredIsLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(?::|\/|$)/i.test(configured);
  return configuredIsLocal ? '' : configured;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${apiUrl()}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `API ${response.status}`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Feedback de telemetria do poll (F9.6): samples, pulos e baselines. */
export interface HostPollTelemetryFeedback {
  samples: number;
  skipped: number;
  baselines: number;
  retryAfterSeconds: number | null;
}

/** Feedback do óptico no poll (F9.6). */
export interface HostPollOpticalFeedback {
  sampled: boolean;
  interfacesSampled: number;
  skipped: boolean;
  retryAfterSeconds: number | null;
}

export interface HostPollResult {
  hostId: string;
  polledAt: string;
  interfacesChecked: number;
  interfaceSamples: number;
  sysName?: string;
  sysDescr?: string;
  sysObjectId?: string;
  uptimeSeconds?: number;
  telemetry?: HostPollTelemetryFeedback;
  optical?: HostPollOpticalFeedback;
}

export function getMaps(): Promise<MapSummary[]> {
  return request<MapSummary[]>('/api/maps');
}

export function searchInterfaces(query: string, limit = 40): Promise<InterfaceSearchResult[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return request<InterfaceSearchResult[]>(`/api/interfaces/search?${params}`);
}

export function login(input: LoginInput) {
  return request<{ user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function logout() {
  return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export function getMe() {
  return request<{ user: AuthUser }>('/api/auth/me');
}

export function listUsers() {
  return request<UserAccount[]>('/api/users');
}

export function createUser(input: CreateUserInput) {
  return request<UserAccount>('/api/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateUser(id: string, input: UpdateUserInput) {
  return request<UserAccount>(`/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function setUserPassword(id: string, password: string) {
  return request<{ ok: boolean }>(`/api/users/${id}/password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function changeOwnPassword(input: ChangePasswordInput) {
  return request<{ ok: boolean }>('/api/users/me/password', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getPublicView(token: string) {
  return request<PublicViewResponse>(`/api/public/view/${encodeURIComponent(token)}`);
}

export function listPublicViews() {
  return request<PublicView[]>('/api/public-views');
}

export function createPublicView(input: CreatePublicViewInput) {
  return request<PublicView>('/api/public-views', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updatePublicView(id: string, input: UpdatePublicViewInput) {
  return request<PublicView>(`/api/public-views/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deletePublicView(id: string) {
  return request<void>(`/api/public-views/${id}`, { method: 'DELETE' });
}

export function getMap(mapId: string): Promise<NetworkMap> {
  return request<NetworkMap>(`/api/maps/${mapId}`);
}

export function getAlarms(): Promise<Alarm[]> {
  return request<Alarm[]>('/api/alarms');
}

export function getAlarmHistory(limit = 100): Promise<Alarm[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  return request<Alarm[]>(`/api/alarms/history?${params}`);
}

export function getRecentResolvedAlarms(limit = 3): Promise<Alarm[]> {
  const params = new URLSearchParams({ limit: String(limit), resolved: 'true' });
  return request<Alarm[]>(`/api/alarms/history?${params}`);
}

/**
 * Ocorrencias recentes (CRC/FCS e discards) derivadas das amostras persistidas.
 * Ocorrencia NAO e alarme: nenhuma regra precisa existir para aparecer aqui.
 */
export function getAlarmOccurrences(minutes = 15, limit = 12): Promise<InterfaceOccurrence[]> {
  const params = new URLSearchParams({ minutes: String(minutes), limit: String(limit) });
  return request<InterfaceOccurrence[]>(`/api/alarms/occurrences?${params}`);
}

/** Corpo aceito pela API de regras (validado por Zod no backend). */
export type AlarmRuleInput = Omit<
  AlarmRuleDto,
  'id' | 'createdAt' | 'updatedAt' | 'managedKey'
> & {
  /**
   * Presente apenas quando o Básico cria/gerencia o slot (F9.6). Ausente no
   * PUT, o vínculo com o slot é PRESERVADO pelo backend.
   */
  managedKey?: BasicAlarmRuleKey | null;
};

/** Corpo aceito pelo POST de retirada/supressao (validado por Zod no backend). */
export interface SuppressAlarmPayload {
  mode: AlarmSuppressionMode;
  reason: AlarmSuppressionReason;
  note?: string | null | undefined;
  /** Obrigatorio em UNTIL_TIME (ISO 8601, sempre no futuro). */
  expiresAt?: string | null | undefined;
}

/**
 * ACK: registra o operador da sessao sem resolver o alarme. Repetir e
 * idempotente — o primeiro reconhecimento e o que permanece.
 */
export function acknowledgeAlarm(alarmId: string): Promise<Alarm> {
  return request<Alarm>(`/api/alarms/${encodeURIComponent(alarmId)}/acknowledge`, {
    method: 'POST',
  });
}

/**
 * Retirar/Suprimir: encerra o alarme aberto com motivo administrativo e impede
 * a reabertura do mesmo fingerprint enquanto a supressao valer.
 */
export function suppressAlarm(
  alarmId: string,
  payload: SuppressAlarmPayload,
): Promise<{ suppression: AlarmSuppression; closedAlarms: number }> {
  return request<{ suppression: AlarmSuppression; closedAlarms: number }>(
    `/api/alarms/${encodeURIComponent(alarmId)}/suppress`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

/** Liberacao explicita: o fingerprint volta a poder abrir alarme. */
export function releaseAlarmSuppression(suppressionId: string): Promise<AlarmSuppression> {
  return request<AlarmSuppression>(
    `/api/alarm-suppressions/${encodeURIComponent(suppressionId)}`,
    { method: 'DELETE' },
  );
}

export function getAlarmSuppressions(activeOnly = false, limit = 50): Promise<AlarmSuppression[]> {
  const params = new URLSearchParams({ active: String(activeOnly), limit: String(limit) });
  return request<AlarmSuppression[]>(`/api/alarm-suppressions?${params}`);
}

/** ACK de ocorrencia operacional (F9.2): encerra o episodio, preserva historico. */
export function acknowledgeOperationalOccurrence(
  occurrenceId: string,
): Promise<OperationalOccurrenceAckResponse> {
  return request<OperationalOccurrenceAckResponse>(
    `/api/operational-occurrences/${encodeURIComponent(occurrenceId)}/acknowledge`,
    { method: 'POST' },
  );
}

/** Serializa os filtros da Central de Alertas para a query string da API. */
export function alertCenterQueryString(query: AlertCenterListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.state) params.set('state', query.state);
  if (query.category) params.set('category', query.category);
  for (const type of query.types ?? []) params.append('type', type);
  for (const severity of query.severities ?? []) params.append('severity', severity);
  if (query.period) params.set('period', query.period);
  const search = query.search?.trim();
  if (search) params.set('search', search);
  if (query.deviceId) params.set('deviceId', query.deviceId);
  if (query.interfaceId) params.set('interfaceId', query.interfaceId);
  params.set('limit', String(query.limit ?? ALERT_CENTER_DEFAULT_LIMIT));
  params.set('offset', String(query.offset ?? 0));
  return params.toString();
}

/**
 * Pagina unica da Central de Alertas: alarmes + ocorrencias ja fundidos e
 * ordenados no backend, com o resumo operacional junto (nada de reconciliar
 * tres endpoints no browser).
 */
export function getAlertCenter(query: AlertCenterListQuery = {}): Promise<AlertCenterResponse> {
  return request<AlertCenterResponse>(`/api/alert-center?${alertCenterQueryString(query)}`);
}

/** Resumo leve para o badge da TopBar (mesmos numeros dos cards da Central). */
export function getAlertCenterSummary(): Promise<{ summary: AlertCenterSummary }> {
  return request<{ summary: AlertCenterSummary }>('/api/alert-center/summary');
}

export function getAlarmRules(): Promise<AlarmRuleDto[]> {
  return request<AlarmRuleDto[]>('/api/alarm-rules');
}

export function createAlarmRule(input: AlarmRuleInput): Promise<AlarmRuleDto> {
  return request<AlarmRuleDto>('/api/alarm-rules', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateAlarmRule(id: string, input: AlarmRuleInput): Promise<AlarmRuleDto> {
  return request<AlarmRuleDto>(`/api/alarm-rules/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function setAlarmRuleEnabled(id: string, enabled: boolean): Promise<AlarmRuleDto> {
  return request<AlarmRuleDto>(`/api/alarm-rules/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
}

export function deleteAlarmRule(id: string): Promise<{ removed: boolean }> {
  return request<{ removed: boolean }>(`/api/alarm-rules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function createNetworkMap(input: CreateMapInput) {
  return request<NetworkMap>('/api/maps', { method: 'POST', body: JSON.stringify(input) });
}

export function updateNetworkMap(mapId: string, input: UpdateMapInput) {
  return request<NetworkMap>(`/api/maps/${mapId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function duplicateNetworkMap(mapId: string, name: string, description?: string) {
  return request<NetworkMap>(`/api/maps/${mapId}/duplicate`, {
    method: 'POST',
    body: JSON.stringify({ name, description }),
  });
}

export function deleteNetworkMap(mapId: string) {
  return request<void>(`/api/maps/${mapId}`, { method: 'DELETE' });
}

export function getPlaylists() {
  return request<MapPlaylist[]>('/api/playlists');
}

export function savePlaylist(input: {
  id?: string;
  name: string;
  rotationIntervalSeconds: number;
  mapIds: string[];
  isDefault: boolean;
}) {
  return request<MapPlaylist>('/api/playlists', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function savePositions(
  mapId: string,
  nodes: Array<{
    nodeId: string;
    position: Position;
    positionSource?: MapNode['positionSource'];
    locked?: boolean;
  }>,
) {
  return request<NetworkMap>(`/api/maps/${mapId}/nodes/positions`, {
    method: 'PUT',
    body: JSON.stringify({ nodes }),
  });
}

export function updateNodePpp(mapId: string, nodeId: string, input: UpdateMapNodePppInput) {
  return request<NetworkMap>(`/api/maps/${mapId}/nodes/${nodeId}/ppp`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function updateConceptualNode(
  mapId: string,
  nodeId: string,
  input: UpdateConceptualNodeInput,
) {
  return request<MapNode>(`/api/maps/${mapId}/nodes/${nodeId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function upsertWidget(mapId: string, input: UpsertMapWidgetInput) {
  return request<MapWidget>(`/api/maps/${mapId}/widgets`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function updateWidget(mapId: string, widgetId: string, input: UpdateMapWidgetInput) {
  return request<MapWidget>(`/api/maps/${mapId}/widgets/${widgetId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteWidget(mapId: string, widgetId: string) {
  return request<void>(`/api/maps/${mapId}/widgets/${widgetId}`, { method: 'DELETE' });
}

export function createLink(mapId: string, input: CreateLinkInput) {
  return request<NetworkLink>(`/api/maps/${mapId}/links`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateLink(mapId: string, id: string, input: UpdateLinkInput) {
  return request<NetworkLink>(`/api/maps/${mapId}/links/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteLink(mapId: string, id: string) {
  return request<void>(`/api/maps/${mapId}/links/${id}`, { method: 'DELETE' });
}

export interface AddDeviceInput {
  name: string;
  hostname: string;
  ip: string;
  vendor: string;
  model: string;
  site: string;
  deviceType: DeviceType;
  position: Position;
}

export function addDevice(mapId: string, input: AddDeviceInput) {
  return request<AddDeviceResult>(`/api/maps/${mapId}/devices`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteDevice(mapId: string, id: string) {
  return request<void>(`/api/maps/${mapId}/devices/${id}`, { method: 'DELETE' });
}

export function createGenericNode(mapId: string, input: CreateGenericNodeInput) {
  return request<MapNode>(`/api/maps/${mapId}/generic-nodes`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteMapNode(mapId: string, nodeId: string) {
  return request<void>(`/api/maps/${mapId}/nodes/${nodeId}`, { method: 'DELETE' });
}

export function getHosts(query = ''): Promise<HostRecord[]> {
  return request<HostRecord[]>(`/api/hosts${query ? `?${query}` : ''}`);
}

export function getBgpDashboard(input: {
  scope?: BgpScope;
  state?: BgpStateFilter;
  family?: BgpAddressFamilyFilter;
  q?: string;
  deviceId?: string;
} = {}): Promise<BgpDashboardResponse> {
  const params = new URLSearchParams();
  if (input.scope) params.set('scope', input.scope);
  if (input.state) params.set('state', input.state);
  if (input.family) params.set('family', input.family);
  if (input.q?.trim()) params.set('q', input.q.trim());
  if (input.deviceId) params.set('deviceId', input.deviceId);
  return request<BgpDashboardResponse>(`/api/bgp${params.size ? `?${params}` : ''}`);
}

export function getBgpPeerHistory(
  peerId: string,
  period: BgpHistoryPeriod,
): Promise<BgpPeerHistoryResponse> {
  return request<BgpPeerHistoryResponse>(
    `/api/bgp/peers/${encodeURIComponent(peerId)}/history?period=${period}`,
  );
}

export function getBgpPeer(peerId: string): Promise<BgpDashboardPeer | null> {
  return request<BgpDashboardPeer | null>(`/api/bgp/peers/${encodeURIComponent(peerId)}`);
}

export function getBgpAlerts(input: {
  scope?: BgpScope;
  hours?: number;
} = {}): Promise<BgpAlertsResponse> {
  const params = new URLSearchParams();
  params.set('scope', input.scope ?? 'monitored');
  params.set('hours', String(input.hours ?? 48));
  return request<BgpAlertsResponse>(`/api/bgp/alerts?${params}`);
}

export function discoverBgp(hostId: string) {
  return request<{
    hostId: string;
    peersDiscovered: number;
    ipv4Peers: number;
    ipv6Peers: number;
    matchedInterfaces: number;
    unmatchedInterfaces: number;
    localAs: string | null;
    localAsAmbiguous: boolean;
    ipv6Supported: boolean;
    warnings: string[];
    peers: Array<Record<string, unknown>>;
  }>(`/api/hosts/${encodeURIComponent(hostId)}/bgp/discover`, { method: 'POST' });
}

/**
 * Administrative BGP action. Only the action is sent: the backend resolves the
 * device, local ASN, peer address and SSH context from the persisted peer.
 */
export function setBgpPeerAdminState(
  peerId: string,
  action: BgpAdminAction,
): Promise<BgpPeerAdminStateResponse> {
  return request<BgpPeerAdminStateResponse>(
    `/api/bgp/peers/${encodeURIComponent(peerId)}/admin-state`,
    { method: 'POST', body: JSON.stringify({ action }) },
  );
}

/**
 * On-demand read of the routes announced to this peer. The request carries no
 * payload: the backend resolves the peer address, family, local ASN and SSH
 * context from the persisted peer and runs a single `display` over SSH.
 */
export function getBgpPeerAdvertisedRoutes(
  peerId: string,
): Promise<BgpAdvertisedRoutesResponse> {
  return request<BgpAdvertisedRoutesResponse>(
    `/api/bgp/peers/${encodeURIComponent(peerId)}/advertised-routes`,
    { method: 'POST' },
  );
}

export function getHost(hostId: string) {
  return request<HostRecord>(`/api/hosts/${hostId}`);
}

export function pollHost(hostId: string): Promise<HostPollResult> {
  const normalizedHostId = hostId.trim();
  if (!normalizedHostId) return Promise.reject(new Error('Host ID is required'));
  return request<HostPollResult>(`/api/hosts/${encodeURIComponent(normalizedHostId)}/poll`, {
    method: 'POST',
  });
}

export interface VsiDiagnosticStatus {
  diagnosticEnabled: boolean;
  diagnosticTrust: 'AVAILABLE' | 'UNAVAILABLE';
}
export function getVsiDiagnosticStatus(): Promise<VsiDiagnosticStatus> {
  return request<VsiDiagnosticStatus>('/api/diagnostics/status');
}
export function getVsiMacAuthorization(hostId: string): Promise<VsiMacAuthorization> {
  return request<VsiMacAuthorization>(`/api/hosts/${encodeURIComponent(hostId)}/mpls/mac-authorization`);
}
export function getHostMpls(
  hostId: string,
  publicToken?: string | null,
): Promise<MplsHostOverview> {
  const encodedHost = encodeURIComponent(hostId);
  const path = publicToken
    ? `/api/public/view/${encodeURIComponent(publicToken)}/hosts/${encodedHost}/mpls`
    : `/api/hosts/${encodedHost}/mpls`;
  return request<unknown>(path).then(normalizeMplsOverview);
}

export function getHostMplsVsis(hostId: string): Promise<MplsVsi[]> {
  return request<MplsVsi[]>(`/api/hosts/${encodeURIComponent(hostId)}/mpls/vsis`);
}

export function getMplsVsiPws(hostId: string, vsiId: string): Promise<MplsPw[]> {
  return request<MplsPw[]>(
    `/api/hosts/${encodeURIComponent(hostId)}/mpls/vsis/${encodeURIComponent(vsiId)}/pws`,
  );
}

export function getHostMplsEvents(
  hostId: string,
  limit = 50,
  publicToken?: string | null,
): Promise<MplsStateEvent[]> {
  const encodedHost = encodeURIComponent(hostId);
  const path = publicToken
    ? `/api/public/view/${encodeURIComponent(publicToken)}/hosts/${encodedHost}/mpls/events?limit=${limit}`
    : `/api/hosts/${encodedHost}/mpls/events?limit=${limit}`;
  return request<MplsStateEvent[]>(path);
}

export function createHost(input: CreateHostInput) {
  return request<HostRecord>('/api/hosts', { method: 'POST', body: JSON.stringify(input) });
}

export function updateHost(hostId: string, input: UpdateHostInput) {
  return request<HostRecord>(`/api/hosts/${hostId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteHost(hostId: string) {
  const normalizedHostId = hostId.trim();
  if (!normalizedHostId) return Promise.reject(new Error('Host ID is required'));
  return request<void>(`/api/hosts/${encodeURIComponent(normalizedHostId)}`, { method: 'DELETE' });
}

export function addHostToMap(hostId: string, mapId: string, position: Position) {
  return request<AddDeviceResult>(`/api/hosts/${hostId}/maps`, {
    method: 'POST',
    body: JSON.stringify({ mapId, position }),
  });
}

export function addHostsToMap(mapId: string, deviceIds: string[], seedPosition?: Position) {
  return request<{ created: AddDeviceResult[]; skipped: string[] }>(`/api/maps/${mapId}/nodes`, {
    method: 'POST',
    body: JSON.stringify({ deviceIds, seedPosition }),
  });
}

export function previewZabbixImport() {
  return request<ZabbixImportPreview>('/api/hosts/import/zabbix/preview', { method: 'POST' });
}

export function importZabbixHosts(previewId: string, hostIds: string[]) {
  return request<ZabbixImportResult>('/api/hosts/import/zabbix', {
    method: 'POST',
    body: JSON.stringify({ previewId, hostIds }),
  });
}

export function testHostSource(hostId: string, source: 'zabbix' | 'ssh' | 'snmp') {
  return request<ConnectionTestResult>(`/api/hosts/${hostId}/test/${source}`, {
    method: 'POST',
  });
}

export function previewAssistedDiscovery(hostId: string, mapId: string) {
  return request<AssistedDiscoveryPreview>(`/api/hosts/${hostId}/discovery/preview`, {
    method: 'POST',
    body: JSON.stringify({ mapId }),
  });
}

export function previewHostLldp(hostId: string, mapId: string) {
  return request<LldpTopologyPreview>(`/api/hosts/${hostId}/lldp/discover`, {
    method: 'POST',
    body: JSON.stringify({ mapId }),
  });
}

export function applyLldp(mapId: string, previewId: string, selections: LldpApplySelection[]) {
  return request<LldpApplyResult>(`/api/topology/lldp/apply`, {
    method: 'POST',
    body: JSON.stringify({ previewId, mapId, selections }),
  });
}

export function applyAssistedDiscovery(
  hostId: string,
  previewId: string,
  selections: DiscoveryApplySelection[],
) {
  return request<DiscoveryApplyResult>(`/api/hosts/${hostId}/discovery/apply`, {
    method: 'POST',
    body: JSON.stringify({ previewId, selections }),
  });
}

export function getHistory(interfaceId: string, period: HistoryPeriod): Promise<MetricPoint[]> {
  return request<MetricPoint[]>(`/api/interfaces/${interfaceId}/history?period=${period}`);
}

/** Períodos longos e personalizado; o fuso do navegador alinha os agrupamentos de um dia. */
export function getHistoryRange(
  interfaceId: string,
  query: { period: HistoryRangePeriod } | { from: string; to: string },
): Promise<InterfaceHistoryRange> {
  const params = new URLSearchParams(query);
  params.set('tzOffset', String(-new Date().getTimezoneOffset()));
  return request<InterfaceHistoryRange>(`/api/interfaces/${interfaceId}/history-range?${params.toString()}`);
}

export function getOpticalHistory(
  interfaceId: string,
  period: HistoryPeriod,
): Promise<OpticalHistoryPoint[]> {
  return request<OpticalHistoryPoint[]>(
    `/api/interfaces/${interfaceId}/optical-history?period=${period}`,
  );
}

export function discoverNeighbors(mapId: string, deviceId: string): Promise<DiscoveryReview> {
  return request<DiscoveryReview>(`/api/maps/${mapId}/devices/${deviceId}/discover`, {
    method: 'POST',
  });
}

export function getPhysicalInventory(): Promise<PhysicalInventory> {
  return request<PhysicalInventory>('/api/physical');
}

export function createPhysicalSite(input: CreatePhysicalSiteInput): Promise<PhysicalSite> {
  return request<PhysicalSite>('/api/physical/sites', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createPhysicalRack(
  siteId: string,
  input: CreatePhysicalRackInput,
): Promise<PhysicalRack> {
  return request<PhysicalRack>(`/api/physical/sites/${encodeURIComponent(siteId)}/racks`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createPhysicalAsset(
  rackId: string,
  input: CreatePhysicalAssetInput,
): Promise<PhysicalAsset> {
  return request<PhysicalAsset>(`/api/physical/racks/${encodeURIComponent(rackId)}/assets`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updatePhysicalAsset(
  assetId: string,
  input: Partial<Omit<CreatePhysicalAssetInput, 'genericPorts'>>,
): Promise<PhysicalAsset> {
  return request<PhysicalAsset>(`/api/physical/assets/${encodeURIComponent(assetId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function createPhysicalPort(
  assetId: string,
  input: CreatePhysicalPortInput,
): Promise<PhysicalPort> {
  return request<PhysicalPort>(`/api/physical/assets/${encodeURIComponent(assetId)}/ports`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function syncPhysicalPorts(assetId: string): Promise<PhysicalInterfaceSyncReport> {
  return request<PhysicalInterfaceSyncReport>(
    `/api/physical/assets/${encodeURIComponent(assetId)}/sync-interfaces`,
    { method: 'POST' },
  );
}

/** Removes connectors the previous sync fabricated for logical interfaces. */
export function reconcilePhysicalPorts(assetId: string): Promise<PhysicalReconcileResult> {
  return request<PhysicalReconcileResult>(
    `/api/physical/assets/${encodeURIComponent(assetId)}/reconcile-ports`,
    { method: 'POST' },
  );
}

/**
 * Descoberta física read-only (ENTITY-MIB): o backend publica chassis, slots e
 * boards observados + preview (KEEP/ADD/REPLACE/…). Nada é persistido.
 */
export function discoverPhysicalHardware(
  assetId: string,
): Promise<PhysicalHardwareDiscoveryPreview> {
  return request<PhysicalHardwareDiscoveryPreview>(
    `/api/physical/assets/${encodeURIComponent(assetId)}/discovery/snmp`,
    { method: 'POST' },
  );
}

/**
 * APPLY controlado do preview: envia o `previewId` aprovado (o servidor refaz a
 * leitura e recusa com 409 se o hardware/inventário mudou) e, opcionalmente, a
 * lista de slots. Só cria módulo + portas do template.
 */
export function applyPhysicalHardwareDiscovery(
  assetId: string,
  input: PhysicalHardwareApplyInput,
): Promise<PhysicalHardwareApplyResult> {
  return request<PhysicalHardwareApplyResult>(
    `/api/physical/assets/${encodeURIComponent(assetId)}/discovery/snmp/apply`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function deletePhysicalAsset(assetId: string): Promise<void> {
  return request<void>(`/api/physical/assets/${encodeURIComponent(assetId)}`, {
    method: 'DELETE',
  });
}

export function pairPhysicalPorts(portId: string, pairedPortId: string): Promise<PhysicalPort[]> {
  return request<PhysicalPort[]>(`/api/physical/ports/${encodeURIComponent(portId)}/pair`, {
    method: 'POST',
    body: JSON.stringify({ pairedPortId }),
  });
}

export function createPhysicalConnection(
  input: CreatePhysicalConnectionInput,
): Promise<PhysicalConnection> {
  return request<PhysicalConnection>('/api/physical/connections', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deletePhysicalConnection(connectionId: string): Promise<void> {
  return request<void>(`/api/physical/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
  });
}

export function updatePhysicalConnection(
  connectionId: string,
  input: UpdatePhysicalConnectionInput,
): Promise<PhysicalConnection> {
  return request<PhysicalConnection>(
    `/api/physical/connections/${encodeURIComponent(connectionId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

export function getPhysicalPath(portId: string): Promise<PhysicalPath> {
  return request<PhysicalPath>(`/api/physical/ports/${encodeURIComponent(portId)}/path`);
}

/**
 * Correlação reversa interface → conector físico.
 *
 * `null` significa "não existe vínculo persistido para esta interface" — a UI
 * deve dizer isso, nunca sugerir uma porta aproximada.
 */
export async function getPhysicalPortByInterface(
  interfaceId: string,
): Promise<PhysicalPortLocation | null> {
  const response = await fetch(
    `${apiUrl()}/api/physical/ports/by-interface/${encodeURIComponent(interfaceId)}`,
    { credentials: 'include' },
  );
  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    // 404 com a NOSSA mensagem = a interface realmente não tem conector.
    if (body?.message?.includes('Nenhum conector físico')) return null;
    // Qualquer outro 404 é rota ausente: a API em execução (produção) ainda não
    // tem o endpoint de correlação. Isso NÃO significa "sem vínculo".
    throw new Error(
      'Correlação física indisponível nesta API: o endpoint de leitura ainda não foi implantado no servidor.',
    );
  }
  if (!response.ok) throw new Error(`API ${response.status}`);
  return (await response.json()) as PhysicalPortLocation;
}

/** Catalog is returned by the API as `{ entries }`; the UI uses the plain list. */
export async function getPhysicalCatalog(): Promise<PhysicalCatalogEntry[]> {
  const response = await request<{ entries: PhysicalCatalogEntry[] }>('/api/physical/catalog');
  return response.entries;
}

export function bootstrapPhysicalCatalog(): Promise<{
  created: number;
  updated: number;
  total: number;
}> {
  return request<{ created: number; updated: number; total: number }>(
    '/api/physical/catalog/bootstrap',
    { method: 'POST' },
  );
}

export function getPhysicalLldpSuggestions(): Promise<PhysicalLldpSuggestion[]> {
  return request<{ suggestions: PhysicalLldpSuggestion[] }>('/api/physical/lldp').then(
    (response) => response.suggestions,
  );
}

/**
 * Registers the cable suggested by LLDP. The API only accepts READY suggestions
 * and never connects anything on its own.
 */
export function confirmPhysicalLldp(
  adjacencyId: string,
  medium?: PhysicalConnection['medium'],
): Promise<PhysicalConnection> {
  return request<PhysicalConnection>(
    `/api/physical/lldp/${encodeURIComponent(adjacencyId)}/confirm`,
    { method: 'POST', body: JSON.stringify(medium ? { medium } : {}) },
  );
}

export function updatePhysicalPort(
  portId: string,
  input: UpdatePhysicalPortInput,
): Promise<PhysicalPort> {
  return request<PhysicalPort>(`/api/physical/ports/${encodeURIComponent(portId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function installPhysicalModule(
  assetId: string,
  input: CreatePhysicalModuleInput,
): Promise<PhysicalModule> {
  return request<PhysicalModule>(`/api/physical/assets/${encodeURIComponent(assetId)}/modules`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function removePhysicalModule(moduleId: string): Promise<void> {
  return request<void>(`/api/physical/modules/${encodeURIComponent(moduleId)}`, {
    method: 'DELETE',
  });
}
