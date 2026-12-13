import type { HostRecord, PppSource } from './types';

/**
 * Contrato de leitura das sessões PPPoE do NetVision.
 *
 * O NetVision coleta hoje o contador de PPP online por equipamento (SNMP) e não
 * possui inventário de sessões individuais. Este módulo define o contorno de
 * leitura usado pela API e pelo MCP: filtros, paginação limitada, frescor,
 * classificação de função e mascaramento obrigatório de identificadores. Nada
 * aqui escreve ou dispara coleta.
 */

/** Mesma janela usada pelo widget PPP TOTAL: 3 min, acima do ciclo de poll de 60 s. */
export const PPPOE_FRESHNESS_WINDOW_MS = 180_000;

/**
 * Janela efetiva por fonte. O Juniper coleta a subscriber table a cada 300 s e
 * por isso tem janela própria — sem isso a leitura ficaria "velha" em metade do
 * ciclo e o resumo mentiria para baixo. O widget PPP TOTAL mantém a janela
 * única de 180 s: esta regra vale só para o resumo/histórico do MCP.
 */
export const PPPOE_JUNIPER_FRESHNESS_WINDOW_MS = 660_000;

/**
 * Janela por fonte em segundos, definida pela implantação. Existe porque o ciclo
 * real de poll é operacional: na IMPLANTAR o ciclo medido é ~6 min, então a
 * janela fixa de 180 s marcaria a leitura como velha na maior parte do tempo.
 * Sem override valem as janelas padrão acima.
 */
export type PppoeFreshnessOverrides = Partial<Record<PppSource, number>>;

export function pppoeFreshnessWindowMs(
  source: PppSource | null | undefined,
  overrides?: PppoeFreshnessOverrides | null,
): number {
  const override = source ? overrides?.[source] : undefined;
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.round(override * 1000);
  }
  return source === 'SNMP_JUNIPER' ? PPPOE_JUNIPER_FRESHNESS_WINDOW_MS : PPPOE_FRESHNESS_WINDOW_MS;
}

export const PPPOE_FRESHNESS_WINDOWS_SECONDS: Record<PppSource, number> = {
  SNMP_HUAWEI: Math.round(PPPOE_FRESHNESS_WINDOW_MS / 1000),
  SNMP_MIKROTIK: Math.round(PPPOE_FRESHNESS_WINDOW_MS / 1000),
  SNMP_JUNIPER: Math.round(PPPOE_JUNIPER_FRESHNESS_WINDOW_MS / 1000),
};

/** Janelas efetivas por fonte, já com os overrides da implantação aplicados. */
export function pppoeFreshnessWindowsSeconds(
  overrides?: PppoeFreshnessOverrides | null,
): Record<PppSource, number> {
  return {
    SNMP_HUAWEI: Math.round(pppoeFreshnessWindowMs('SNMP_HUAWEI', overrides) / 1000),
    SNMP_MIKROTIK: Math.round(pppoeFreshnessWindowMs('SNMP_MIKROTIK', overrides) / 1000),
    SNMP_JUNIPER: Math.round(pppoeFreshnessWindowMs('SNMP_JUNIPER', overrides) / 1000),
  };
}

export const PPPOE_SUMMARY_DEFAULT_LIMIT = 50;
export const PPPOE_SUMMARY_MAX_LIMIT = 200;
export const PPPOE_SESSIONS_DEFAULT_LIMIT = 25;
export const PPPOE_SESSIONS_MAX_LIMIT = 100;

/** Teto de deslocamento: impede varredura profunda por paginação em uma rota pública. */
export const PPPOE_MAX_OFFSET = 10_000;

export const PPPOE_SOURCES: readonly PppSource[] = [
  'SNMP_HUAWEI',
  'SNMP_MIKROTIK',
  'SNMP_JUNIPER',
];

export type PppoeUnavailableReason =
  | 'SESSION_INVENTORY_DISABLED'
  | 'SESSION_INVENTORY_MIGRATION_PENDING'
  | 'SESSION_INVENTORY_UNAVAILABLE';

export interface PppoePagination {
  limit: number;
  offset: number;
  returned: number;
  total: number;
  hasMore: boolean;
}

export function clampPppoeLimit(
  value: number | undefined,
  fallback = PPPOE_SUMMARY_DEFAULT_LIMIT,
  max = PPPOE_SUMMARY_MAX_LIMIT,
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

export function clampPppoeOffset(value: number | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(Math.trunc(parsed), PPPOE_MAX_OFFSET);
}

export function pppoePagination(
  limit: number,
  offset: number,
  returned: number,
  total: number,
): PppoePagination {
  return {
    limit,
    offset,
    returned,
    total,
    hasMore: offset + returned < total,
  };
}

export function isPppoeReadingFresh(
  updatedAt: string | null | undefined,
  now: number = Date.now(),
  source?: PppSource | null,
  overrides?: PppoeFreshnessOverrides | null,
): boolean {
  if (!updatedAt) return false;
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return false;
  return now - timestamp <= pppoeFreshnessWindowMs(source, overrides);
}

export function pppoeReadingAgeSeconds(
  updatedAt: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (!updatedAt) return null;
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.trunc((now - timestamp) / 1000));
}

export interface PppoeHostFilter {
  q?: string;
  vendor?: string;
  site?: string;
  source?: PppSource;
  /** `true` (padrão da rota) devolve apenas equipamentos com contador PPP válido. */
  onlySupported?: boolean;
  /** Papel exigido; `ALL` serve para auditoria. Padrão: CONCENTRATOR. */
  role?: PppoeDeviceRole | 'ALL';
  /** Papel resolvido por equipamento (confirmação persistida). Sem mapa, tudo é UNKNOWN. */
  roleByHostId?: ReadonlyMap<string, PppoeDeviceRole>;
}

/**
 * Filtro de hosts para o resumo PPPoE. A busca textual é feita em memória sobre
 * um conjunto já carregado pelo inventário; nunca amplia o escopo além dos
 * hosts da própria implantação (isolamento por operadora).
 */
export function filterPppoeHosts(hosts: HostRecord[], filter: PppoeHostFilter = {}): HostRecord[] {
  const text = filter.q?.trim().toLowerCase();
  const vendor = filter.vendor?.trim().toLowerCase();
  const site = filter.site?.trim().toLowerCase();
  const role = filter.role ?? 'CONCENTRATOR';
  return hosts.filter((host) => {
    if (filter.onlySupported !== false && !host.pppSupported) return false;
    if (role !== 'ALL' && (filter.roleByHostId?.get(host.id) ?? 'UNKNOWN') !== role) return false;
    if (vendor && (host.vendor ?? '').toLowerCase() !== vendor) return false;
    if (site && (host.site ?? '').toLowerCase() !== site) return false;
    if (filter.source && host.pppSource !== filter.source) return false;
    if (!text) return true;
    return [host.hostname, host.displayName, host.managementIp, host.vendor, host.model, host.site]
      .join(' ')
      .toLowerCase()
      .includes(text);
  });
}

/** Função do equipamento no PPPoE. UNKNOWN = nunca confirmado pelo operador. */
export type PppoeDeviceRole = 'CONCENTRATOR' | 'OTHER' | 'UNKNOWN';

/** `CONFIRMED` = existe confirmação persistida; `PENDING` = ausente/inválida. */
export type PppoeRoleDecision = 'CONFIRMED' | 'PENDING';

export type PppoePendingReason =
  | 'NOT_CONFIRMED'
  | 'ROLE_SCHEMA_PENDING'
  | 'ASSIGNMENT_INVALID';

export interface PppoeRoleConfirmation {
  deviceId: string;
  role: 'CONCENTRATOR' | 'OTHER';
  confirmedBy: string;
  confirmedAt: string;
  evidence: string | null;
}

export interface PppoeRoleResolution {
  role: PppoeDeviceRole;
  decision: PppoeRoleDecision;
  pendingReason: PppoePendingReason | null;
  /** Pistas para o operador decidir. Nunca confirmam nada por si só. */
  evidence: string[];
  confirmation: PppoeRoleConfirmation | null;
}

/**
 * Pistas de função. Nenhuma delas confirma o papel: `deviceType` router/edge/core
 * também descreve PE e core sem PPPoE, e o perfil SNMP declara o OID por família
 * (Huawei genérico casa com switch). A confirmação é sempre explícita e
 * auditável — ver `resolvePppoeDeviceRole`.
 */
export function buildPppoeRoleEvidence(
  host: Pick<HostRecord, 'vendor' | 'model' | 'hostname' | 'displayName' | 'deviceType'> &
    Partial<Pick<HostRecord, 'pppSupported' | 'pppSource'>>,
): string[] {
  const evidence: string[] = [];
  const nameText = [host.hostname, host.displayName, host.model].filter(Boolean).join(' ');
  if (/\b(bng|bras)\b/i.test(nameText)) evidence.push('nome/modelo contém BNG/BRAS');
  const type = String(host.deviceType ?? '').toLowerCase();
  if (type === 'router' || type === 'edge' || type === 'core') {
    evidence.push(`deviceType=${type} (pode ser PE/core sem PPPoE)`);
  }
  const modelText = `${host.vendor ?? ''} ${host.model ?? ''}`;
  if (/\b(ne40e?|me60|ne8000)\b/i.test(modelText)) {
    evidence.push('linha Huawei de BNG/BRAS — confirmar se termina sessões');
  }
  if (/\bmx\d+/i.test(modelText)) {
    evidence.push('plataforma Juniper MX — confirmar se é BNG ou apenas PE');
  }
  if (/\b(s6730|s6750|s5732|s6730s)\b/i.test(modelText)) {
    evidence.push('switch de agregação — contador PPPoE não é esperado');
  }
  if (host.pppSupported === true) evidence.push('perfil SNMP declara contador PPP válido');
  if (host.pppSource) evidence.push(`fonte coletada: ${host.pppSource}`);
  return evidence;
}

/**
 * Resolve a função PPPoE **somente** a partir da confirmação persistida.
 * Sem confirmação → UNKNOWN, com motivo e evidências para o operador decidir.
 */
export function resolvePppoeDeviceRole(
  host: Parameters<typeof buildPppoeRoleEvidence>[0] & { id: string },
  confirmation: PppoeRoleConfirmation | null | undefined,
  roleSchemaReady = true,
): PppoeRoleResolution {
  const evidence = buildPppoeRoleEvidence(host);
  if (confirmation) {
    return {
      role: confirmation.role,
      decision: 'CONFIRMED',
      pendingReason: null,
      evidence,
      confirmation,
    };
  }
  return {
    role: 'UNKNOWN',
    decision: 'PENDING',
    pendingReason: roleSchemaReady ? 'NOT_CONFIRMED' : 'ROLE_SCHEMA_PENDING',
    evidence,
    confirmation: null,
  };
}

export interface PppoeDeviceSummary {
  hostId: string;
  hostname: string;
  displayName: string;
  managementIp: string;
  vendor: string;
  model: string;
  site: string;
  deviceType: string;
  pppSupported: boolean;
  pppOnline: number;
  pppUpdatedAt: string | null;
  pppSource: PppSource | null;
  /** Função confirmada; UNKNOWN quando não há confirmação. */
  role: PppoeDeviceRole;
  roleDecision: PppoeRoleDecision;
  /** Presente apenas quando `roleDecision = PENDING`. */
  pendingReason: PppoePendingReason | null;
  /** Pistas auxiliares; nunca substituem a confirmação. */
  evidence: string[];
  confirmation: PppoeRoleConfirmation | null;
  fresh: boolean;
  stale: boolean;
  ageSeconds: number | null;
  /** Janela aplicada a esta fonte (Juniper usa 660 s). */
  freshnessWindowSeconds: number;
}

export function toPppoeDeviceSummary(
  host: HostRecord,
  resolution: PppoeRoleResolution,
  now: number = Date.now(),
  freshnessOverrides?: PppoeFreshnessOverrides | null,
): PppoeDeviceSummary {
  const freshnessWindowSeconds = Math.round(
    pppoeFreshnessWindowMs(host.pppSource, freshnessOverrides) / 1000,
  );
  const fresh =
    host.pppSupported &&
    isPppoeReadingFresh(host.pppUpdatedAt, now, host.pppSource, freshnessOverrides);
  return {
    hostId: host.id,
    hostname: host.hostname,
    displayName: host.displayName,
    managementIp: host.managementIp,
    vendor: host.vendor ?? '',
    model: host.model ?? '',
    site: host.site ?? '',
    deviceType: host.deviceType,
    pppSupported: host.pppSupported,
    pppOnline: Math.max(0, Math.trunc(host.pppOnline ?? 0)),
    pppUpdatedAt: host.pppUpdatedAt,
    pppSource: host.pppSource,
    role: resolution.role,
    roleDecision: resolution.decision,
    pendingReason: resolution.pendingReason,
    evidence: resolution.evidence,
    confirmation: resolution.confirmation,
    fresh,
    stale: host.pppSupported && !fresh,
    ageSeconds: pppoeReadingAgeSeconds(host.pppUpdatedAt, now),
    freshnessWindowSeconds,
  };
}

export interface PppoeTotals {
  /** Equipamentos no escopo filtrado (página não conta: sempre o escopo inteiro). */
  devices: number;
  concentratorDevices: number;
  otherDevices: number;
  unknownDevices: number;
  /** Concentradores com leitura dentro da janela de frescor. */
  concentratorFresh: number;
  /** Concentradores com leitura válida, porém fora da janela. */
  concentratorStale: number;
  /**
   * Soma padrão: **somente CONCENTRATOR com leitura válida e atual**. UNKNOWN e
   * OTHER nunca entram aqui, e leitura velha não é apresentada como atual.
   */
  onlineTotal: number;
  /** Soma dos CONCENTRATOR com leitura válida de qualquer idade (rotulado). */
  onlineTotalIncludingStale: number;
  /** Soma dos UNKNOWN com leitura válida — informativo, nunca somado ao total. */
  onlineUnknown: number;
  /** Soma dos OTHER com leitura válida — informativo, nunca somado ao total. */
  onlineOther: number;
}

export function summarizePppoeDevices(devices: PppoeDeviceSummary[]): PppoeTotals {
  const concentrators = devices.filter((device) => device.role === 'CONCENTRATOR');
  const unknowns = devices.filter((device) => device.role === 'UNKNOWN');
  const others = devices.filter((device) => device.role === 'OTHER');
  const concentratorFresh = concentrators.filter((device) => device.fresh);
  const sum = (list: PppoeDeviceSummary[]) =>
    list.reduce((total, device) => total + device.pppOnline, 0);
  return {
    devices: devices.length,
    concentratorDevices: concentrators.length,
    otherDevices: others.length,
    unknownDevices: unknowns.length,
    concentratorFresh: concentratorFresh.length,
    concentratorStale: concentrators.length - concentratorFresh.length,
    onlineTotal: sum(concentratorFresh),
    onlineTotalIncludingStale: sum(concentrators),
    onlineUnknown: sum(unknowns),
    onlineOther: sum(others),
  };
}

export interface PppoeUnclassifiedDevice {
  hostId: string;
  hostname: string;
  displayName: string;
  vendor: string;
  model: string;
  site: string;
  deviceType: string;
  pppSupported: boolean;
  pppSource: PppSource | null;
  pppOnline: number;
  pppUpdatedAt: string | null;
  pendingReason: PppoePendingReason;
  evidence: string[];
}

export const PPPOE_UNCLASSIFIED_MAX = 50;

/**
 * Bloco de classificação: sempre presente, independente do filtro `role`, para
 * que UNKNOWN apareça separado com contagem e motivo (nunca diluído no total).
 */
export interface PppoeClassification {
  /** `false` quando a tabela de confirmação ainda não existe nesta instalação. */
  roleSchemaReady: boolean;
  concentrators: number;
  other: number;
  unknown: number;
  /** UNKNOWN com contador PPP válido: são os que precisam de decisão. */
  unknownWithPpp: number;
  pending: PppoeUnclassifiedDevice[];
  pendingTruncated: boolean;
}

export function buildPppoeClassification(
  devices: PppoeDeviceSummary[],
  roleSchemaReady: boolean,
): PppoeClassification {
  const unknowns = devices.filter((device) => device.role === 'UNKNOWN' && device.pppSupported);
  const pending: PppoeUnclassifiedDevice[] = unknowns
    .slice(0, PPPOE_UNCLASSIFIED_MAX)
    .map((device) => ({
      hostId: device.hostId,
      hostname: device.hostname,
      displayName: device.displayName,
      vendor: device.vendor,
      model: device.model,
      site: device.site,
      deviceType: device.deviceType,
      pppSupported: device.pppSupported,
      pppSource: device.pppSource,
      pppOnline: device.pppOnline,
      pppUpdatedAt: device.pppUpdatedAt,
      pendingReason: device.pendingReason ?? 'NOT_CONFIRMED',
      evidence: device.evidence,
    }));
  return {
    roleSchemaReady,
    concentrators: devices.filter((device) => device.role === 'CONCENTRATOR').length,
    other: devices.filter((device) => device.role === 'OTHER').length,
    unknown: devices.filter((device) => device.role === 'UNKNOWN').length,
    unknownWithPpp: unknowns.length,
    pending,
    pendingTruncated: unknowns.length > pending.length,
  };
}

export interface PppoeFreshnessRange {
  newestUpdatedAt: string | null;
  oldestUpdatedAt: string | null;
}

export function pppoeFreshnessRange(devices: PppoeDeviceSummary[]): PppoeFreshnessRange {
  const timestamps = devices
    .map((device) => device.pppUpdatedAt)
    .filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    .sort();
  return {
    newestUpdatedAt: timestamps.at(-1) ?? null,
    oldestUpdatedAt: timestamps[0] ?? null,
  };
}

/**
 * Mascaramento de identificadores. É aplicado na API (servidor) para que
 * nenhum cliente — inclusive o MCP — receba o valor completo. A busca aceita o
 * valor em claro, mas a resposta nunca o devolve.
 */
export function maskSubscriberId(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const local = trimmed.includes('@') ? trimmed.slice(0, trimmed.indexOf('@')) : trimmed;
  if (local.length <= 2) return '***';
  if (local.length <= 4) return `${local[0]}***`;
  return `${local.slice(0, 2)}***${local.slice(-1)}`;
}

export function maskIpAddress(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon >= 0) {
    // IPv4 mapeado em IPv6 (::ffff:187.100.20.30): preserva o prefixo e mascara o IPv4 interno.
    const tail = trimmed.slice(lastColon + 1);
    if (tail.includes('.')) {
      return `${trimmed.slice(0, lastColon + 1)}${maskIpAddress(tail)}`;
    }
    const groups = trimmed.split(':');
    const head = groups.slice(0, 2).filter(Boolean).join(':');
    return head ? `${head}:***` : '***';
  }
  const octets = trimmed.split('.');
  if (octets.length !== 4) return '***';
  return `${octets[0]}.${octets[1]}.***.***`;
}

export function maskMacAddress(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const compact = value.replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (compact.length < 6) return null;
  const oui = compact.slice(0, 6);
  return `${oui.slice(0, 2)}:${oui.slice(2, 4)}:${oui.slice(4, 6)}:**:**:**`;
}

export interface PppoeSessionIdentifiers {
  subscriberId?: string | null;
  ipAddress?: string | null;
  macAddress?: string | null;
}

export interface PppoeMaskedIdentifiers {
  subscriberIdMasked: string | null;
  ipAddressMasked: string | null;
  macAddressMasked: string | null;
}

export function maskPppoeSessionIdentifiers(
  source: PppoeSessionIdentifiers,
): PppoeMaskedIdentifiers {
  return {
    subscriberIdMasked: maskSubscriberId(source.subscriberId),
    ipAddressMasked: maskIpAddress(source.ipAddress),
    macAddressMasked: maskMacAddress(source.macAddress),
  };
}

/** Campos sensíveis que nunca saem em claro pela API/MCP. */
export const PPPOE_MASKED_FIELDS = ['subscriberId', 'ipAddress', 'macAddress'] as const;

export interface PppoeSessionSummary extends PppoeMaskedIdentifiers {
  /** Identificador estável da sessão no equipamento (não sensível). */
  sessionId: string;
  hostId: string;
  hostname: string | null;
  deviceName: string | null;
  state: string | null;
  clientType: string | null;
  upSince: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  collectedAt: string;
  fresh: boolean;
}

export interface PppoeCollectionMetadata {
  source: 'SNMP';
  pollIntervalSeconds: number;
  freshnessWindowSeconds: number;
  freshnessWindowsSeconds: Record<PppSource, number>;
  supportedSources: PppSource[];
  /** `false` enquanto não houver coletor de sessões individuais habilitado. */
  individualSessions: boolean;
}

/**
 * Motivo explícito de indisponibilidade do resumo. Uma lista vazia nunca deve
 * ser lida como "nenhuma sessão online".
 */
export type PppoeSummaryUnavailableReason =
  | 'NO_PPP_CAPABLE_DEVICE'
  | 'ROLE_SCHEMA_PENDING'
  | 'NO_CONFIRMED_CONCENTRATOR'
  | 'NO_MATCH'
  | 'NO_READING';

export interface PppoeSummaryAvailability {
  available: boolean;
  reason: PppoeSummaryUnavailableReason | null;
  /** `true` quando existe ao menos um CONCENTRATOR com leitura dentro da janela. */
  current: boolean;
}

export interface PppoeAvailabilityInput {
  /** Equipamentos do inventário cujo perfil SNMP declara contador PPP. */
  pppCapableDevices: number;
  roleSchemaReady: boolean;
  /** Confirmações persistidas com papel CONCENTRATOR. */
  confirmedConcentrators: number;
  /** Equipamentos no escopo filtrado (devices da resposta). */
  scopedDevices: PppoeDeviceSummary[];
}

export function pppoeSummaryAvailability(input: PppoeAvailabilityInput): PppoeSummaryAvailability {
  const { pppCapableDevices, roleSchemaReady, confirmedConcentrators, scopedDevices } = input;
  if (pppCapableDevices <= 0) {
    return { available: false, reason: 'NO_PPP_CAPABLE_DEVICE', current: false };
  }
  if (!roleSchemaReady) {
    // Sem a tabela de confirmação nada pode ser confirmado: todos são UNKNOWN.
    return { available: false, reason: 'ROLE_SCHEMA_PENDING', current: false };
  }
  if (confirmedConcentrators <= 0) {
    return { available: false, reason: 'NO_CONFIRMED_CONCENTRATOR', current: false };
  }
  if (scopedDevices.length === 0) {
    return { available: false, reason: 'NO_MATCH', current: false };
  }
  if (!scopedDevices.some((device) => device.pppUpdatedAt !== null)) {
    return { available: false, reason: 'NO_READING', current: false };
  }
  return {
    available: true,
    reason: null,
    current: scopedDevices.some((device) => device.role === 'CONCENTRATOR' && device.fresh),
  };
}

export interface PppoeSummaryResponse extends PppoeSummaryAvailability {
  operator: string;
  readOnly: true;
  generatedAt: string;
  /** Escopo de papel aplicado à lista e aos totais (padrão CONCENTRATOR). */
  role: PppoeDeviceRole | 'ALL';
  /** Sempre presente: UNKNOWN aparece separado, com motivo e contagem. */
  classification: PppoeClassification;
  collection: PppoeCollectionMetadata;
  totals: PppoeTotals;
  freshness: PppoeFreshnessRange;
  pagination: PppoePagination;
  devices: PppoeDeviceSummary[];
}

export interface PppoeSessionInventoryMetadata {
  enabled: boolean;
  lastCollectedAt: string | null;
  /** Idade da coleta mais recente no escopo filtrado (o dado é um retrato, não um stream). */
  lastCollectedAgeSeconds: number | null;
  maskedFields: string[];
}

export interface PppoeSessionsResponse {
  operator: string;
  readOnly: true;
  generatedAt: string;
  available: boolean;
  reason: PppoeUnavailableReason | null;
  inventory: PppoeSessionInventoryMetadata;
  pagination: PppoePagination;
  sessions: PppoeSessionSummary[];
}
