import type {
  ConnectionTestResult,
  CreateHostInput,
  HistoryPeriod,
  HistoryRangePlan,
  InterfaceHistoryRange,
  HostRecord,
  InterfaceSearchResult,
  MetricPoint,
  NetworkInterface,
  OpticalHistoryPoint,
  OpticalLaneReading,
  OpticalThresholdSource,
  OpticalThresholdsV1,
  UpdateHostInput,
} from '@gmj/shared';

export interface SnmpCredentialSecret {
  community?: string;
  authPassword?: string;
  privacyPassword?: string;
}

export interface SshCredentialSecret {
  password?: string;
}

export interface InterfaceCounterSnapshot {
  interfaceId: string;
  ifIndex: number;
  timestamp: Date;
  inOctets: bigint;
  outOctets: bigint;
  inErrors: bigint;
  outErrors: bigint;
  inDiscards: bigint;
  outDiscards: bigint;
  /** FCS/CRC (EtherLike-MIB); ausente/null = nao coletado ou sem suporte. */
  fcsErrors?: bigint | null | undefined;
}

/** Linha crua da janela do motor de alarmes (deltas persistidos por par). */
export interface InterfaceMetricWindowRow {
  interfaceId: string;
  timestamp: Date;
  inErrors: bigint;
  outErrors: bigint;
  inDiscards: bigint;
  outDiscards: bigint;
  inErrorsDelta: bigint;
  outErrorsDelta: bigint;
  inDiscardsDelta: bigint;
  outDiscardsDelta: bigint;
  fcsErrors: bigint | null;
  fcsErrorsDelta: bigint | null;
}

/**
 * Intervalo persistido COM ocorrencia (delta > 0) de CRC/FCS ou discards, com a
 * identidade necessaria para o read model de ocorrencias recentes.
 */
export interface InterfaceOccurrenceRow {
  interfaceId: string;
  deviceId: string;
  deviceName: string;
  interfaceName: string;
  interfaceDescription: string | null;
  interfaceAlias: string | null;
  ifIndex: number;
  timestamp: Date;
  fcsErrorsDelta: bigint | null;
  inDiscardsDelta: bigint;
  outDiscardsDelta: bigint;
}

/** Amostra optica persistida usada pelo motor (janela do RX por lane/scalar). */
export interface InterfaceOpticalWindowRow {
  interfaceId: string;
  timestamp: Date;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  opticalLanes: OpticalLaneReading[];
}

export interface InterfaceMetricSampleInput extends InterfaceCounterSnapshot {
  rxBps: number;
  txBps: number;
  inErrorsDelta: bigint;
  outErrorsDelta: bigint;
  inDiscardsDelta: bigint;
  outDiscardsDelta: bigint;
  /** NULL = metrica nao suportada/nao coletada; 0 = coletada e sem erro. */
  fcsErrors?: bigint | null | undefined;
  fcsErrorsDelta?: bigint | null | undefined;
  operStatus: NetworkInterface['operStatus'];
}

export interface InterfaceStatusUpdate {
  ifIndex: number;
  adminStatus?: NetworkInterface['adminStatus'];
  operStatus?: NetworkInterface['operStatus'];
}

/** Thresholds opticos persistidos de uma interface (SNMP primario + janela do slow path SSH). */
export interface InterfaceOpticalThresholdRecord {
  interfaceId: string;
  thresholds: OpticalThresholdsV1 | null;
  source: OpticalThresholdSource | null;
  updatedAt: Date | null;
  refreshAfter: Date | null;
}

export interface InterfaceOpticalThresholdUpdateInput {
  interfaceId: string;
  thresholds: OpticalThresholdsV1 | null;
  source: OpticalThresholdSource | null;
  updatedAt: Date;
  /**
   * Janela do slow path SSH (quem a renova e a leitura SSH). O SNMP atualiza o
   * valor DEVICE e preserva o que estiver gravado aqui; `null` = verificacao
   * de origem pendente.
   */
  refreshAfter: Date | null;
}

export interface InterfaceStatusTransition {
  deviceId: string;
  interfaceId: string;
  ifIndex: number;
  previousStatus: NetworkInterface['operStatus'];
  newStatus: NetworkInterface['operStatus'];
}

export interface DeviceMetricSampleInput {
  timestamp: Date;
  uptimeSeconds?: bigint;
  sysName?: string;
  sysDescr?: string;
  sysObjectId?: string;
  cpuPercent?: number;
}

/** Plataforma observada pelo SNMP (somente leitura; nao e credencial). Usada pela cobertura do diagnostico MCP para identificar a familia. */
export interface DetectedPlatform {
  sysName: string | null;
  sysDescr: string | null;
}

export interface HostRepository {
  listHosts(): Promise<HostRecord[]>;
  /**
   * Ultimo `sysName`/`sysDescr` observado por equipamento (ultimos 7 dias; ausente = nunca observado). Opcional: repositorios
   * sem amostras SNMP nao identificam familia (a cobertura trata como nao verificada, nunca como suportada).
   */
  listDetectedPlatforms?(hostIds: readonly string[]): Promise<Record<string, DetectedPlatform>>;
  searchInterfaces(query: string, limit: number): Promise<InterfaceSearchResult[]>;
  getHost(hostId: string): Promise<HostRecord | null>;
  createHost(input: CreateHostInput, interfaces?: NetworkInterface[]): Promise<HostRecord>;
  updateHost(hostId: string, input: UpdateHostInput): Promise<HostRecord | null>;
  deleteHost(hostId: string): Promise<boolean>;
  updateSourceHealth(hostId: string, result: ConnectionTestResult): Promise<void>;
  getDecryptedSnmpCredentials(hostId: string): Promise<SnmpCredentialSecret | null>;
  getDecryptedSshCredentials(hostId: string): Promise<SshCredentialSecret | null>;
  replaceInterfaces(hostId: string, interfaces: NetworkInterface[]): Promise<NetworkInterface[]>;
  updateInterfaceStatuses(
    hostId: string,
    statuses: InterfaceStatusUpdate[],
  ): Promise<InterfaceStatusTransition[]>;
  updateInterfaceOptics(
    hostId: string,
    interfaces: NetworkInterface[],
    collectedAfter?: Date,
  ): Promise<void>;
  /** Thresholds persistidos de todas as interfaces do device (slow path). */
  getInterfaceOpticalThresholds(deviceId: string): Promise<InterfaceOpticalThresholdRecord[]>;
  updateInterfaceOpticalThresholds(
    deviceId: string,
    entries: InterfaceOpticalThresholdUpdateInput[],
  ): Promise<void>;
  getLatestCounterSnapshots(hostId: string): Promise<Map<number, InterfaceCounterSnapshot>>;
  /** Amostras recentes do device (janela do motor de alarmes), ordem crescente. */
  getRecentInterfaceMetricSamples(deviceId: string, since: Date): Promise<InterfaceMetricWindowRow[]>;
  /**
   * Intervalos com ocorrencia (delta > 0) de CRC/FCS ou discards em TODOS os
   * devices, ordem decrescente — a base do read model de ocorrencias recentes.
   */
  getRecentInterfaceOccurrenceRows(since: Date): Promise<InterfaceOccurrenceRow[]>;
  /** Amostras opticas recentes do device (janela do motor optico), ordem crescente. */
  getRecentInterfaceOpticalSamples(deviceId: string, since: Date): Promise<InterfaceOpticalWindowRow[]>;
  saveSnmpPoll(
    hostId: string,
    deviceSample: DeviceMetricSampleInput,
    samples: InterfaceMetricSampleInput[],
  ): Promise<void>;
  getInterfaceHistory(interfaceId: string, period: HistoryPeriod): Promise<MetricPoint[]>;
  /** Histórico por intervalo (períodos longos e personalizado). `null` = interface inexistente. */
  getInterfaceHistoryRange(interfaceId: string, plan: HistoryRangePlan): Promise<InterfaceHistoryRange | null>;
  getInterfaceOpticalHistory(
    interfaceId: string,
    period: HistoryPeriod,
  ): Promise<OpticalHistoryPoint[]>;
  getInterfaceMetrics(interfaceId: string): Promise<Record<string, number | string> | null>;
}
