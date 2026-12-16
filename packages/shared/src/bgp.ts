export type BgpPeerRole = 'UPSTREAM' | 'PEER' | 'OTHER';

/** Motivo da exclusao preventiva (mesmo vocabulario do modulo DDoS). */
export type BgpPeerMitigationExclusionReason =
  | 'UPLINK'
  | 'TRANSIT'
  | 'IX'
  | 'BACKBONE'
  | 'MANUAL';

/**
 * Exclusao PREVENTIVA da mitigacao DDoS por peer ("nunca mitigar este peer").
 *
 * Independente de existir profile: o peer continua protegido mesmo sem entrar
 * no escopo da mitigacao (uplink/transit/IX/backbone sem banda declarada).
 */
export interface BgpPeerMitigationExclusionDto {
  peerId: string;
  excluded: boolean;
  reason: BgpPeerMitigationExclusionReason | null;
  note: string | null;
  deviceId: string;
  peerAddress: string;
  addressFamily: BgpAddressFamily;
  updatedAt: string | null;
  /** false = guardado apenas em memoria (migration da tabela ainda nao aplicada). */
  persisted: boolean;
}

export type BgpPeerState =
  | 'IDLE'
  | 'CONNECT'
  | 'ACTIVE'
  | 'OPENSENT'
  | 'OPENCONFIRM'
  | 'ESTABLISHED'
  | 'UNKNOWN';
export type BgpScope = 'monitored' | 'all';
export type BgpStateFilter = 'all' | 'up' | 'down';
export type BgpHistoryPeriod = '1h' | '6h' | '24h' | '7d';
/** Address family of a persisted peer. Both families share the same models. */
export type BgpAddressFamily = 'IPV4' | 'IPV6';
export type BgpAddressFamilyFilter = 'all' | BgpAddressFamily;
/**
 * Administrative state confirmed by the last SSH read-back. `UNKNOWN` means the
 * peer was never verified, so a session in ACTIVE/IDLE must not be displayed as
 * administratively ignored.
 */
export type BgpAdminState = 'UNKNOWN' | 'ENABLED' | 'IGNORED';
export type BgpAdminAction = 'DISABLE' | 'ENABLE';

export interface BgpPeerInterfaceDto {
  id: string | null;
  name: string | null;
  alias: string | null;
  description: string | null;
  rxBps: number | null;
  txBps: number | null;
  speedBps?: number | null;
  operStatus?: string | null;
  adminStatus?: string | null;
  rxPowerDbm?: number | null;
  txPowerDbm?: number | null;
  opticalUpdatedAt?: string | null;
}

export interface BgpDashboardPeer {
  id: string;
  deviceId: string;
  deviceHostname: string;
  deviceDisplayName: string;
  bgpMonitoringEnabled: boolean;
  peerAddress: string;
  /** Derived at runtime: alias -> description -> interface.name -> peerAddress. */
  displayName: string;
  addressFamily: BgpAddressFamily;
  /** Local ASN of the BGP process on the device; learned via SSH discovery. */
  localAs: string | null;
  remoteAs: string | null;
  role: BgpPeerRole;
  monitoringEnabled: boolean;
  stateCode: number;
  state: BgpPeerState;
  established: boolean;
  /** Confirmed by read-back only; never inferred from the session state. */
  adminState: BgpAdminState;
  adminStateCheckedAt: string | null;
  receivedPrefixes: number | null;
  establishedSince: string | null;
  lastStateChangedAt?: string | null;
  lastPollingAt: string | null;
  lastDiscoveryAt: string | null;
  peerDescription?: string | null;
  interface: BgpPeerInterfaceDto | null;
  /** Exclusao preventiva da mitigacao DDoS ("nunca mitigar este peer"). */
  mitigationExcluded?: boolean;
  mitigationExclusionReason?: BgpPeerMitigationExclusionReason | null;
  mitigationExclusionNote?: string | null;
}

export type BgpPeerDetail = BgpDashboardPeer;

export interface BgpDashboardSummary {
  peers: number;
  established: number;
  down: number;
  /**
   * `null` = nenhum peer estabelecido informou prefixos (N/D), conforme o
   * contrato de `summarizeBgpPeers`: zero só quando o equipamento devolveu zero.
   */
  receivedPrefixes: number | null;
  /** Small dual-stack breakdown of the peer count. */
  byFamily: Record<BgpAddressFamily, number>;
}

/** O que o equipamento permite fazer nesta versão (Juniper é read-only). */
export interface BgpDeviceCapabilities {
  platform: 'HUAWEI_VRP' | 'JUNIPER_JUNOS' | 'UNSUPPORTED';
  adminActions: boolean;
  advertisedRoutes: boolean;
  mitigation: boolean;
}

export interface BgpDashboardDevice {
  id: string;
  hostname: string;
  displayName: string;
  bgpMonitoringEnabled: boolean;
  /** Ausente em respostas antigas/test doubles: a UI assume "não suportado". */
  capabilities?: BgpDeviceCapabilities;
  peers: BgpDashboardPeer[];
}

export interface BgpDashboardResponse {
  summary: BgpDashboardSummary;
  devices: BgpDashboardDevice[];
}

export interface BgpPeerHistoryPoint {
  timestamp: string;
  state: BgpPeerState;
  established: boolean;
  receivedPrefixes: number | null;
}

export interface BgpPeerStateEventDto {
  previousStateCode: number;
  previousState: BgpPeerState;
  currentStateCode: number;
  currentState: BgpPeerState;
  occurredAt: string;
}

export interface BgpPeerHistoryResponse {
  peerId: string;
  samples: BgpPeerHistoryPoint[];
  events: BgpPeerStateEventDto[];
}

/** Resumo agregado de transições de estado de um peer na janela consultada. */
export interface BgpFlapSummaryDto {
  peerId: string;
  /** Transições ESTABLISHED -> outro estado. */
  drops: number;
  /** Transições outro estado -> ESTABLISHED. */
  recoveries: number;
  transitions: number;
  lastEventAt: string | null;
  lastPreviousState: BgpPeerState | null;
  lastCurrentState: BgpPeerState | null;
}

export interface BgpFlapSummaryResponse {
  hours: number;
  since: string;
  generatedAt: string;
  peers: BgpFlapSummaryDto[];
}

export interface BgpAlertDto {
  peerId: string;
  deviceId: string;
  deviceName: string;
  peerAddress: string;
  displayName: string;
  addressFamily: BgpAddressFamily;
  previousState: BgpPeerState | null;
  currentState: BgpPeerState;
  startedAt: string | null;
  resolvedAt?: string | null;
  durationSeconds?: number | null;
}

export interface BgpAlertsResponse {
  active: BgpAlertDto[];
  resolved: BgpAlertDto[];
}

/**
 * Administrative action result. The request never carries CLI, addresses, ASNs
 * or the SSH context: the backend resolves everything from the persisted peer.
 */
export interface BgpPeerAdminStateResponse {
  peerId: string;
  deviceId: string;
  peerAddress: string;
  addressFamily: BgpAddressFamily;
  action: BgpAdminAction;
  /** False whenever the CLI failed or the read-back could not confirm the change. */
  success: boolean;
  /** Administrative state confirmed by the SSH read-back after the change. */
  adminState: BgpAdminState;
  verified: boolean;
  message: string;
  executedAt: string;
}
