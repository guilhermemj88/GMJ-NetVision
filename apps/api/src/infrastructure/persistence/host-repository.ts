import type {
  ConnectionTestResult,
  CreateHostInput,
  HistoryPeriod,
  HostRecord,
  InterfaceSearchPage,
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
  /** Proveniencia do contador IF-MIB; ausente/null em linhas historicas. */
  counterWidth?: 32 | 64 | null | undefined;
  counterSource?: string | null | undefined;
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

/**
 * Plataforma detectada por SNMP (último `DeviceMetricSample` com `sysDescr`).
 * Reconstruído a partir do único produtor desta linhagem
 * (`PrismaHostRepository.listDetectedPlatforms`) e dos consumidores
 * (`vsi-diagnostic-batch/inventory-source`, `vsi-mcp/profile-source`): o `select`
 * traz apenas `sysName` e `sysDescr`, ambos anuláveis no schema.
 */
export interface DetectedPlatform {
  sysName: string | null;
  sysDescr: string | null;
}

export interface ReplaceInterfacesOptions {
  /**
   * Somente true quando a descoberta IF-MIB foi completa e bem-sucedida.
   * Marca como UNKNOWN as interfaces ausentes do snapshot (nunca exclui).
   */
  reconcileMissing?: boolean;
}

export interface HostRepository {
  listHosts(): Promise<HostRecord[]>;
  /** Plataforma detectada por host (ver `DetectedPlatform`). */
  listDetectedPlatforms(hostIds: readonly string[]): Promise<Record<string, DetectedPlatform>>;
  /**
   * Busca paginada com total. Presente nas duas implementações
   * (`PrismaHostRepository` e `DemoHostRepositoryAdapter`) e usada por
   * `host-routes` quando `withTotal=1`.
   */
  searchInterfacesPage(
    query: string,
    limit: number,
    offset: number,
  ): Promise<InterfaceSearchPage>;
  searchInterfaces(query: string, limit: number): Promise<InterfaceSearchResult[]>;
  getHost(hostId: string): Promise<HostRecord | null>;
  createHost(input: CreateHostInput, interfaces?: NetworkInterface[]): Promise<HostRecord>;
  updateHost(hostId: string, input: UpdateHostInput): Promise<HostRecord | null>;
  deleteHost(hostId: string): Promise<boolean>;
  updateSourceHealth(hostId: string, result: ConnectionTestResult): Promise<void>;
  /** Lease por host do coletor SNMP paralelo (tabela SnmpHostLease); false = outro processo detém o host. */
  acquireSnmpHostLease(hostId: string, ownerId: string, ttlMs: number): Promise<boolean>;
  /** Renova somente lease ainda válido e do mesmo dono; false = lease expirou ou pertence a outro worker. */
  renewSnmpHostLease(hostId: string, ownerId: string, ttlMs: number): Promise<boolean>;
  releaseSnmpHostLease(hostId: string, ownerId: string): Promise<void>;
  getDecryptedSnmpCredentials(hostId: string): Promise<SnmpCredentialSecret | null>;
  getDecryptedSshCredentials(hostId: string): Promise<SshCredentialSecret | null>;
  replaceInterfaces(
    hostId: string,
    interfaces: NetworkInterface[],
    options?: ReplaceInterfacesOptions,
  ): Promise<NetworkInterface[]>;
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
  /**
   * Persiste apenas amostras de `InterfaceMetricSample` (coleta seletiva de tráfego): não cria
   * `DeviceMetricSample`, não atualiza `lastPollingAt` e não altera o status do device.
   * Opcional na porta para não quebrar adaptadores/fakes antigos; o coletor seletivo exige presença.
   */
  saveInterfaceMetricSamples?(hostId: string, samples: InterfaceMetricSampleInput[]): Promise<void>;
  getInterfaceHistory(interfaceId: string, period: HistoryPeriod): Promise<MetricPoint[]>;
  getInterfaceOpticalHistory(
    interfaceId: string,
    period: HistoryPeriod,
  ): Promise<OpticalHistoryPoint[]>;
  getInterfaceMetrics(interfaceId: string): Promise<Record<string, number | string> | null>;
}
