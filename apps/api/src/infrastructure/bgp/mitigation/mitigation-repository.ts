import type { MitigationAutoTrafficDirection } from '@gmj/shared';
import type {
  BandwidthSource,
  MitigationExclusionReason,
  MitigationProfileMode,
  MitigationState,
  SimulationResult,
} from './mitigation-types';

export type MitigationAddressFamily = 'IPV4' | 'IPV6';

export interface MitigationProfileRecord {
  id: string;
  deviceId: string;
  policyName: string;
  interfaceId: string | null;
  /** Familia do alvo: IPv4 e IPv6 sao targets independentes. */
  addressFamily: MitigationAddressFamily;
  detectedBandwidthBps: bigint | null;
  bandwidthSource: BandwidthSource;
  bandwidthOverrideBps: bigint | null;
  prefixLimit: number;
  mode: MitigationProfileMode;
  enabled: boolean;
  triggerPercent: number;
  recoveryPercent: number;
  triggerSamples: number;
  recoverySamples: number;
  checkIntervalSeconds: number;
  mitigationRt: string;
  /**
   * Direção configurada pelo OPERADOR para a telemetria do AUTO. Reconstruído
   * dos produtores/consumidores desta linhagem: `in-memory` grava null na
   * criação e preserva o valor no update; `mitigation-service` copia para o DTO
   * e aplica o fallback `?? null`; `mitigation-telemetry` resolve a direção
   * efetiva a partir daqui.
   */
  autoTrafficDirection: MitigationAutoTrafficDirection | null;
  /** Direção herdada da interface quando o perfil não define a sua. */
  interfaceTrafficDirection: MitigationAutoTrafficDirection | null;
  /** Exceção manual do AUTO: o sweep nunca promove um perfil marcado. */
  autoModeExempt: boolean;
  /** Proveniência: perfil promovido automaticamente pelo sweep. */
  autoPromotedBySweep: boolean;
  /** Exclusao administrativa: "nunca mitigar este peer" (por target). */
  mitigationExcluded: boolean;
  mitigationExclusionReason: MitigationExclusionReason | null;
  mitigationExclusionNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MitigationProfileInput {
  deviceId: string;
  policyName: string;
  /** O alvo sempre tem interface: e a chave do target junto com a familia. */
  interfaceId: string;
  addressFamily?: MitigationAddressFamily;
  detectedBandwidthBps?: bigint | null;
  bandwidthSource?: BandwidthSource;
  bandwidthOverrideBps?: bigint | null;
  prefixLimit?: number;
  mode?: MitigationProfileMode;
  enabled?: boolean;
  triggerPercent?: number;
  recoveryPercent?: number;
  triggerSamples?: number;
  recoverySamples?: number;
  checkIntervalSeconds?: number;
  mitigationRt?: string;
  /** Campos aceitos na criação (ver `MitigationProfileRecord`). */
  autoTrafficDirection?: MitigationAutoTrafficDirection | null;
  interfaceTrafficDirection?: MitigationAutoTrafficDirection | null;
  autoModeExempt?: boolean;
  autoPromotedBySweep?: boolean;
  mitigationExcluded?: boolean;
  mitigationExclusionReason?: MitigationExclusionReason | null;
  mitigationExclusionNote?: string | null;
}

export interface MitigationProfilePeerRecord {
  id: string;
  profileId: string;
  peerId: string | null;
  peerAddress: string;
  addressFamily: MitigationAddressFamily;
  primary: boolean;
}

export interface MitigationPeerInput {
  peerId?: string | null;
  peerAddress: string;
  addressFamily?: MitigationAddressFamily;
  primary?: boolean;
}

export interface MitigationRuntimeRecord {
  profileId: string;
  state: MitigationState;
  currentTrafficBps: bigint | null;
  peakTrafficBps: bigint | null;
  triggerCounter: number;
  recoveryCounter: number;
  /** Node de PERMIT que aplica a RT (compatibilidade). */
  plannedNode: number | null;
  /** Node de DENY (BOGONS) do par planejado. */
  plannedBogonNode: number | null;
  /** Node de PERMIT (PREFIX8to24 + RT) do par planejado. */
  plannedMitigationNode: number | null;
  lastSampleAt: Date | null;
  lastValidatedAt: Date | null;
  lastReconciledAt: Date | null;
  safeError: string | null;
  updatedAt: Date;
}

export interface MitigationRuntimePatch {
  state?: MitigationState;
  currentTrafficBps?: bigint | null;
  peakTrafficBps?: bigint | null;
  triggerCounter?: number;
  recoveryCounter?: number;
  plannedNode?: number | null;
  plannedBogonNode?: number | null;
  plannedMitigationNode?: number | null;
  lastSampleAt?: Date | null;
  lastValidatedAt?: Date | null;
  lastReconciledAt?: Date | null;
  safeError?: string | null;
}

export interface MitigationSimulationRecord {
  id: string;
  profileId: string;
  userId: string | null;
  simulatedTrafficBps: bigint | null;
  simulatedUtilizationPercent: number | null;
  simulatedSamples: number | null;
  simulatedPrefixCount: number | null;
  calculatedThresholdBps: bigint | null;
  result: SimulationResult;
  plannedNode: number | null;
  plannedPolicy: string | null;
  plannedRt: string | null;
  affectedPeers: string[] | null;
  commandPreview: string[] | null;
  notificationPublished: boolean;
  createdAt: Date;
}

export interface MitigationSimulationInput {
  profileId: string;
  userId?: string | null;
  simulatedTrafficBps?: bigint | null;
  simulatedUtilizationPercent?: number | null;
  simulatedSamples?: number | null;
  simulatedPrefixCount?: number | null;
  calculatedThresholdBps?: bigint | null;
  result: SimulationResult;
  plannedNode?: number | null;
  plannedPolicy?: string | null;
  plannedRt?: string | null;
  affectedPeers?: string[] | null;
  commandPreview?: string[] | null;
  notificationPublished?: boolean;
}

export interface MitigationEventRecord {
  id: bigint;
  profileId: string;
  simulationId: string | null;
  type: string;
  previousState: MitigationState | null;
  newState: MitigationState | null;
  trafficBps: bigint | null;
  thresholdBps: bigint | null;
  plannedNode: number | null;
  policyName: string | null;
  success: boolean;
  verified: boolean;
  safeError: string | null;
  createdAt: Date;
}

export interface MitigationEventInput {
  profileId: string;
  simulationId?: string | null;
  type: string;
  previousState?: MitigationState | null;
  newState?: MitigationState | null;
  trafficBps?: bigint | null;
  thresholdBps?: bigint | null;
  plannedNode?: number | null;
  policyName?: string | null;
  success?: boolean;
  verified?: boolean;
  safeError?: string | null;
}

export interface MitigationExclusionInput {
  excluded: boolean;
  reason?: MitigationExclusionReason | null;
  note?: string | null;
}

/**
 * Exclusao PREVENTIVA por PEER BGP ("nunca mitigar este peer").
 *
 * Guarda a identidade estavel do peer (independente de profile) para que a
 * protecao valha mesmo antes de existir BgpMitigationProfile para o target.
 */
export interface MitigationPeerExclusionRecord {
  id: string;
  bgpPeerId: string;
  deviceId: string;
  peerAddress: string;
  addressFamily: MitigationAddressFamily;
  interfaceId: string | null;
  reason: MitigationExclusionReason;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Identidade resolvida do peer + decisao do operador. */
export interface MitigationPeerExclusionInput {
  peerId: string;
  deviceId: string;
  peerAddress: string;
  addressFamily: MitigationAddressFamily;
  interfaceId: string | null;
  excluded: boolean;
  reason?: MitigationExclusionReason | null;
  note?: string | null;
}

/** Filtro read-only usado pelo gate e pela lista de peers do BGP. */
export interface MitigationPeerExclusionFilter {
  deviceId?: string;
  peerAddresses?: string[];
}

export interface MitigationProfileListFilter {
  deviceId?: string;
  enabled?: boolean;
}

/**
 * Porta de persistência do motor de mitigação. O worker e a API dependem desta
 * interface — nunca do Prisma diretamente.
 */
export interface MitigationRepository {
  upsertProfile(input: MitigationProfileInput): Promise<MitigationProfileRecord>;
  getProfile(id: string): Promise<MitigationProfileRecord | null>;
  listProfiles(filter?: MitigationProfileListFilter): Promise<MitigationProfileRecord[]>;
  setProfileMode(id: string, mode: MitigationProfileMode): Promise<void>;
  setProfileEnabled(id: string, enabled: boolean): Promise<void>;
  setProfileBandwidthOverride(id: string, bandwidthOverrideBps: bigint | null): Promise<void>;
  /**
   * Métodos reconstruídos a partir das duas implementações desta linhagem
   * (`prisma-mitigation-repository`, `in-memory-mitigation-repository`) e do
   * roteador que apenas delega (`mitigation-repository-router`).
   */
  setProfileAutoTrafficDirection(
    id: string,
    direction: MitigationAutoTrafficDirection | null,
  ): Promise<void>;
  setInterfaceAutoTrafficDirection(
    interfaceId: string,
    direction: MitigationAutoTrafficDirection | null,
  ): Promise<void>;
  setProfileAutoModeExempt(id: string, exempt: boolean): Promise<void>;
  setProfileAutoPromotedBySweep(id: string, promoted: boolean): Promise<void>;
  clearProfileDetectedBandwidth(id: string): Promise<void>;
  /**
   * Aplica patch de runtime só se o registro ainda for o esperado (CAS).
   *
   * **Opcional de propósito.** A release ativa chama o método com optional
   * chaining (`repository.reconcileDiscoveryRuntime?.(...)`) e o roteador
   * `RoutingMitigationRepository` **não** o implementa — no caminho roteado a
   * chamada é um no-op deliberado. Tornar o método obrigatório e delegá-lo
   * transformaria esse no-op em escrita real de runtime: mudança de
   * comportamento em produção.
   */
  reconcileDiscoveryRuntime?(
    profileId: string,
    patch: MitigationRuntimePatch,
    expected: MitigationRuntimeRecord | null,
  ): Promise<void>;
  /**
   * Exclusao administrativa da mitigacao. Bloqueia NOVO ACTIVATE no caminho
   * canonico; REMOVE de mitigacao ativa continua permitido.
   */
  setProfileExclusion(id: string, input: MitigationExclusionInput): Promise<void>;
  /**
   * Exclusao PREVENTIVA por peer BGP. `excluded=false` remove a linha e devolve
   * null; nunca depende de existir profile para o peer.
   */
  setPeerExclusion(
    input: MitigationPeerExclusionInput,
  ): Promise<MitigationPeerExclusionRecord | null>;
  getPeerExclusion(peerId: string): Promise<MitigationPeerExclusionRecord | null>;
  listPeerExclusions(
    filter?: MitigationPeerExclusionFilter,
  ): Promise<MitigationPeerExclusionRecord[]>;
  replaceProfilePeers(
    profileId: string,
    peers: MitigationPeerInput[],
  ): Promise<MitigationProfilePeerRecord[]>;
  listProfilePeers(profileId: string): Promise<MitigationProfilePeerRecord[]>;
  upsertRuntime(profileId: string, patch: MitigationRuntimePatch): Promise<MitigationRuntimeRecord>;
  getRuntime(profileId: string): Promise<MitigationRuntimeRecord | null>;
  listRuntimeByState(states: MitigationState[]): Promise<MitigationRuntimeRecord[]>;
  createSimulation(input: MitigationSimulationInput): Promise<MitigationSimulationRecord>;
  listSimulations(profileId: string, limit?: number): Promise<MitigationSimulationRecord[]>;
  createEvent(input: MitigationEventInput): Promise<MitigationEventRecord>;
  listEvents(profileId: string, limit?: number): Promise<MitigationEventRecord[]>;
  deleteProfile(id: string): Promise<void>;
}
