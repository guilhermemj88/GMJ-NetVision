import type {
  HostRecord,
  InterfaceStatus,
  NetworkInterface,
  SourceConnectionState,
} from '@gmj/shared';
import { opticalSampleFromInterface } from '@gmj/shared';
import type {
  DeviceMetricSampleInput,
  HostRepository,
  InterfaceMetricSampleInput,
  InterfaceStatusUpdate,
} from '../persistence/host-repository';
import { SnmpClientImpl } from './snmp-client-impl';
import { SnmpV2cDiscoveryAdapter, type SnmpInterfaceDiscoveryResult } from './snmpv2c-discovery-adapter';
import { SnmpLeaseLostError, type SnmpLeaseGuard } from './snmp-lease';
import type { SshInterfaceService } from '../ssh/ssh-interface-service';
import { supportsSshInterfaceDiscovery } from '../ssh/ssh-driver-select';
import type { OpticalThresholdService } from '../ssh/optical-threshold-service';
import { SnmpProfileMetricService } from './profile-metric-service';
import type { SnmpProfileDiagnostic } from './profiles/types';
import { calculateCounterDelta, calculateFcsErrorsDelta } from './counter-delta';
import { ETHERLIKE_FCS_OIDS } from './etherlike-oids';
import { BASELINE_ONLY_RATE_BPS, evaluateTrafficRate } from './traffic-rate';
import { resolveInterfaceCapacityEvidence } from './interface-capacity';
import { runWithSnmpCategory } from './snmp-governor';
import { decodeSnmpText } from './snmp-text';
import {
  mergeOpticalThresholds,
  summaryOpticalThresholdSource,
} from '../topology/optical-thresholds';
import {
  GENERIC_INTERFACE_OIDS,
  GENERIC_LEGACY_COUNTER_OIDS,
  GENERIC_SYSTEM_OIDS,
} from './profiles/generic-oids';
import { selectOpticalScalarSemantics } from './profiles/catalog';
import { snmpIdentityFor } from './snmpv2c-discovery-adapter';
import type { OpticalCapabilitySnapshot } from './optical-capability';
import type { MplsPollingService } from '../mpls/mpls-polling-service';
import type { PppPollingService } from '../ppp/ppp-polling-service';
import type { BgpPollingService } from '../bgp/bgp-polling-service';
import type { AlarmService } from '../../application/alarm-service';
import type { AlarmEngine } from '../../application/alarm-engine';
import type {
  OperationalOccurrenceIngestSample,
  OperationalOccurrenceService,
} from '../../application/operational-occurrence-service';

// Consolidated GENERIC SNMP base (SNMPv2-MIB / IF-MIB). Vendor profiles
// complement this set; they never duplicate it.
const SYSTEM_OIDS = GENERIC_SYSTEM_OIDS;

const INTERFACE_OIDS = {
  adminStatus: GENERIC_INTERFACE_OIDS.ifAdminStatus,
  operStatus: GENERIC_INTERFACE_OIDS.ifOperStatus,
  hcInOctets: GENERIC_INTERFACE_OIDS.ifHCInOctets,
  hcOutOctets: GENERIC_INTERFACE_OIDS.ifHCOutOctets,
  inOctets: GENERIC_LEGACY_COUNTER_OIDS.ifInOctets,
  outOctets: GENERIC_LEGACY_COUNTER_OIDS.ifOutOctets,
  inErrors: GENERIC_INTERFACE_OIDS.ifInErrors,
  outErrors: GENERIC_INTERFACE_OIDS.ifOutErrors,
  inDiscards: GENERIC_INTERFACE_OIDS.ifInDiscards,
  outDiscards: GENERIC_INTERFACE_OIDS.ifOutDiscards,
} as const;

const MIN_COUNTER_SAMPLE_SECONDS = 45;
/** PostgreSQL BIGINT (int8) é assinado; Counter64 acima disso (ex.: 2^64-1 sentinela de indisponível no MA5800) não é persistível nem deve virar zero/tráfego falso. */
export const MAX_PERSISTABLE_COUNTER = 9223372036854775807n;
const INTERFACE_REFRESH_MILLISECONDS = 60 * 60 * 1000;
const INTERFACE_DISCOVERY_COOLDOWN_MILLISECONDS = 5 * 60 * 1000;

/**
 * Anti-spam do óptico quando o poll é MANUAL (`forceOptical`): o intervalo de
 * 300 s é ignorado para dar feedback imediato, mas dois cliques seguidos não
 * martelam o transceptor/DDM.
 */
export const MANUAL_OPTICAL_MIN_INTERVAL_SECONDS = 15;

interface CounterRow {
  ifIndex: number;
  inOctets: bigint;
  outOctets: bigint;
  /** Proveniencia do contador IF-MIB usada neste poll (HC=64 bits, LEGACY=32 bits). */
  counterWidth?: 32 | 64;
  counterSource?: 'HC' | 'LEGACY';
  inErrors: bigint;
  outErrors: bigint;
  inDiscards: bigint;
  outDiscards: bigint;
  /** FCS/CRC por ifIndex (EtherLike-MIB); ausente/null = nao coletado. */
  fcsErrors?: bigint | null;
  timestamp: Date;
}

type VarBind = { oid: string; value: string | number | Uint8Array };

/**
 * Feedback de TELEMETRIA do poll (F9.6): o que foi e o que NÃO foi coletado.
 * O botão VERIFICAR AGORA usa isso para explicar o resultado real ao operador
 * (nada de "verificado" quando nenhuma amostra nova foi criada).
 */
export interface SnmpPollTelemetryFeedback {
  /** Amostras de tráfego persistidas com taxa válida. */
  samples: number;
  /** Interfaces puladas por `MIN_COUNTER_SAMPLE_SECONDS` (poll anterior muito recente). */
  skipped: number;
  /** Amostras persistidas apenas como BASELINE (rebase/descontinuidade/gap longo). */
  baselines: number;
  /** Menor espera (s) até uma nova taxa poder ser medida; `null` quando não há espera. */
  retryAfterSeconds: number | null;
}

/** Feedback do óptico no poll: se rodou, se amostrou e quando pode tentar de novo. */
export interface SnmpPollOpticalFeedback {
  /** Ao menos uma interface ganhou leitura óptica nova persistida neste poll. */
  sampled: boolean;
  interfacesSampled: number;
  /** O passo óptico foi ignorado (anti-spam manual ou intervalo automático). */
  skipped: boolean;
  retryAfterSeconds: number | null;
}

export interface SnmpPollResult {
  hostId: string;
  polledAt: string;
  interfacesChecked: number;
  interfaceSamples: number;
  sysName?: string;
  sysDescr?: string;
  sysObjectId?: string;
  uptimeSeconds?: number;
  /** F9.6: feedback do tráfego (samples/skips/baselines). */
  telemetry: SnmpPollTelemetryFeedback;
  /** F9.6: feedback do óptico (force manual, anti-spam, sem dado). */
  optical: SnmpPollOpticalFeedback;
}

/** Tarefas auxiliares que o coletor paralelo pode agendar separadamente do tráfego. */
export type SnmpAuxiliaryTask = 'OPTICAL' | 'MPLS' | 'PPP' | 'BGP';

/** Opções do poll: o caminho MANUAL (botão) força o óptico; o automático não. */
export interface SnmpPollOptions {
  forceOptical?: boolean;
  /** Poller paralelo: descoberta IF-MIB roda em tarefa separada por host. */
  skipInterfaceDiscovery?: boolean;
  /** Poller paralelo: óptica/MPLS/PPP/BGP rodam em tarefas próprias, não inline no tráfego. */
  skipAuxiliary?: boolean;
  /** Fence de persistência: verifica posse/validade do lease antes de cada gravação. */
  leaseGuard?: SnmpLeaseGuard;
}

export class SnmpService {
  private readonly client: SnmpClientImpl;
  private readonly discoveryAdapter: SnmpV2cDiscoveryAdapter;
  private readonly activePolls = new Map<string, Promise<SnmpPollResult>>();
  private readonly activeAuxiliary = new Map<string, Promise<unknown>>();
  private readonly lastSystemByHost = new Map<string, { system: DeviceMetricSampleInput; at: number }>();
  private readonly profileMetrics: SnmpProfileMetricService;
  private readonly lastOpticalAttempts = new Map<string, number>();
  private readonly lastInterfaceDiscoveryAttempts = new Map<string, number>();

  constructor(
    private readonly repository: HostRepository,
    private readonly sshInterfaces?: SshInterfaceService,
    private readonly opticalIntervalMs: number = 300_000,
    private readonly mpls?: MplsPollingService,
    private readonly ppp?: PppPollingService,
    private readonly alarms?: AlarmService,
    private readonly bgp?: BgpPollingService,
    private readonly alarmEngine?: AlarmEngine,
    private readonly opticalThresholds?: OpticalThresholdService,
    private readonly operationalOccurrences?: OperationalOccurrenceService,
  ) {
    this.client = new SnmpClientImpl(3000, 1);
    this.discoveryAdapter = new SnmpV2cDiscoveryAdapter(repository);
    this.profileMetrics = new SnmpProfileMetricService(this.client);
  }

  getProfileDiagnostic(deviceId: string): SnmpProfileDiagnostic | null {
    return this.profileMetrics.getDiagnostic(deviceId);
  }

  /**
   * Capability optica confirmada pela sonda (cacheada) para diagnostico/QA.
   * `null` = a sonda ainda nao rodou para este device.
   */
  getOpticalDiagnostic(deviceId: string): OpticalCapabilitySnapshot | null {
    return this.discoveryAdapter.getOpticalCapability(deviceId);
  }

  async testConnectivity(device: HostRecord): Promise<{
    state: Exclude<SourceConnectionState, 'CONFIGURED'>;
    message: string;
  }> {
    if (!device.snmp?.host || !device.snmp.port || !device.snmpEnabled) {
      return { state: 'DISABLED', message: 'SNMP não está habilitado para este host' };
    }
    if (device.snmp.version !== 'SNMP_V2C') {
      return {
        state: 'FAILED',
        message: 'SNMPv3 ainda não está implementado no coletor NetVision',
      };
    }

    try {
      const community = await this.requireCommunity(device.id);
      const result = await this.client.get(device.snmp.host, [SYSTEM_OIDS.sysDescr], {
        community,
        version: 'v2c',
        port: device.snmp.port,
      });
      return result.length
        ? { state: 'CONNECTED', message: `Conectado ao ${device.snmp.host}:${device.snmp.port}` }
        : { state: 'FAILED', message: 'Resposta vazia do equipamento' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.toLowerCase().includes('credential')) {
        return { state: 'AUTH_INVALID', message: 'Credencial SNMP não configurada para este host' };
      }
      if (message.toLowerCase().includes('timeout')) {
        return {
          state: 'TIMEOUT',
          message: `Timeout ao conectar a ${device.snmp.host}:${device.snmp.port}`,
        };
      }
      if (
        message.toLowerCase().includes('unreachable') ||
        message.toLowerCase().includes('refused')
      ) {
        return {
          state: 'UNREACHABLE',
          message: `Equipamento ${device.snmp.host}:${device.snmp.port} não está acessível`,
        };
      }
      if (
        message.toLowerCase().includes('authentication') ||
        message.toLowerCase().includes('community')
      ) {
        return {
          state: 'AUTH_INVALID',
          message: 'Falha de autenticação SNMP - verifique community/versão',
        };
      }
      return { state: 'FAILED', message: `Erro ao conectar: ${message}` };
    }
  }

  async discoverInterfaces(device: HostRecord): Promise<NetworkInterface[]> {
    return (await this.discoverInterfacesDetailed(device)).interfaces;
  }

  private async discoverInterfacesDetailed(device: HostRecord): Promise<SnmpInterfaceDiscoveryResult> {
    if (!device.snmpEnabled || !device.snmp?.host || device.snmp.version !== 'SNMP_V2C') return { interfaces: [], complete: false };
    const community = await this.requireCommunity(device.id);
    return this.discoveryAdapter.discoverInterfacesDetailed(device, community);
  }

  /** Igual ao discoverInterfaces, porem 100% metadata (sem entity-extent/optical). */
  async discoverInterfaceMetadata(device: HostRecord): Promise<NetworkInterface[]> {
    return (await this.discoverInterfaceMetadataDetailed(device)).interfaces;
  }

  private async discoverInterfaceMetadataDetailed(device: HostRecord): Promise<SnmpInterfaceDiscoveryResult> {
    if (!device.snmpEnabled || !device.snmp?.host || device.snmp.version !== 'SNMP_V2C') return { interfaces: [], complete: false };
    const community = await this.requireCommunity(device.id);
    return this.discoveryAdapter.discoverInterfaceMetadataDetailed(device, community);
  }

  async discoverAndPersistInterfaces(
    device: HostRecord,
    options: { leaseGuard?: SnmpLeaseGuard } = {},
  ): Promise<NetworkInterface[]> {
    // Rediscovery explicito: a capability optica pode ter mudado (view/versao).
    this.discoveryAdapter.invalidateOpticalCapability(device.id);
    return runWithSnmpCategory('DISCOVERY', () =>
      this.discoverAndPersist(device, 'FULL', options.leaseGuard),
    );
  }

  /**
   * Refresh de METADATA (IF-MIB + `display interface description`), SEM
   * coleta optica por interface: e o que o DESCOBRIR CLIENTES precisa para
   * nome/descricao/alias/velocidade frescos sem pagar DDM nem route lookup.
   */
  async discoverAndPersistInterfaceMetadata(device: HostRecord): Promise<NetworkInterface[]> {
    return runWithSnmpCategory('DISCOVERY', () => this.discoverAndPersist(device, 'METADATA_ONLY'));
  }

  private async assertLease(guard?: SnmpLeaseGuard): Promise<void> {
    if (guard) await guard.assertHeld();
  }

  /** Cancela sessões SNMP ativas do host (timeout/lease perdido). */
  cancelHost(device: HostRecord): void {
    if (!device.snmp?.host) return;
    this.client.cancelHost(device.snmp.host);
    this.discoveryAdapter.cancelHost(device.snmp.host);
  }

  private async discoverAndPersist(
    device: HostRecord,
    mode: 'FULL' | 'METADATA_ONLY',
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<NetworkInterface[]> {
    const discovery = mode === 'FULL'
      ? await this.discoverInterfacesDetailed(device)
      : await this.discoverInterfaceMetadataDetailed(device);
    const discovered = discovery.interfaces;
    if (!discovered.length) throw new Error('SNMP IF-MIB returned no valid interfaces');
    let merged = discovered;
    if (device.sshEnabled && this.sshInterfaces && supportsSshInterfaceDiscovery(device.vendor)) {
      try {
        merged = mode === 'FULL'
          ? await this.sshInterfaces.enrichInterfaces(device, discovered)
          : await this.sshInterfaces.enrichInterfaceMetadata(device, discovered);
        await this.assertLease(leaseGuard);
        await this.repository.updateSourceHealth(device.id, {
          source: 'SSH',
          state: 'CONNECTED',
          message: mode === 'FULL'
            ? 'Descrições de interfaces complementadas via SSH Huawei'
            : 'Descrições de interfaces atualizadas via SSH Huawei (sem coleta optica)',
          checkedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof SnmpLeaseLostError) throw error;
        await this.assertLease(leaseGuard);
        await this.repository.updateSourceHealth(device.id, {
          source: 'SSH',
          state: 'FAILED',
          message: error instanceof Error ? error.message : 'SSH interface enrichment failed',
          checkedAt: new Date().toISOString(),
        });
      }
    }
    await this.assertLease(leaseGuard);
    return this.repository.replaceInterfaces(device.id, merged, { reconcileMissing: discovery.complete });
  }

  async pollHost(device: HostRecord, options: SnmpPollOptions = {}): Promise<SnmpPollResult> {
    const auxiliary = this.activeAuxiliary.get(device.id);
    if (auxiliary) await auxiliary.catch(() => undefined);
    /**
     * Dedupe por device: um clique manual durante o poll agendado reaproveita o
     * poll em andamento (e devolve o feedback dele) — nunca dois ciclos SNMP
     * paralelos no mesmo equipamento.
     */
    const running = this.activePolls.get(device.id);
    if (running) return running;

    const poll = runWithSnmpCategory('POLL', () => this.pollHostUnlocked(device, options)).finally(() => {
      if (this.activePolls.get(device.id) === poll) this.activePolls.delete(device.id);
    });
    this.activePolls.set(device.id, poll);
    return poll;
  }

  /**
   * Executa uma tarefa auxiliar isolada (óptica/MPLS/PPP/BGP) sem repetir
   * status/contadores. O scheduler paralelo garante um único job por host;
   * aqui ainda se evita sobrepor um poll de tráfego/manual em andamento.
   */
  async pollAuxiliaryTask(
    device: HostRecord,
    task: SnmpAuxiliaryTask,
    options: { forceOptical?: boolean; leaseGuard?: SnmpLeaseGuard } = {},
  ): Promise<SnmpPollOpticalFeedback | null> {
    if (!device.snmpEnabled || !device.snmp?.host) {
      throw new Error('SNMP não está habilitado para este host');
    }
    if (device.snmp.version !== 'SNMP_V2C') throw new Error('SNMPv3 ainda não está implementado');
    if (this.activePolls.has(device.id) || this.activeAuxiliary.has(device.id)) return null;
    if (task === 'BGP' && device.bgpMonitoringEnabled !== true) return null;

    const work = runWithSnmpCategory('AUXILIARY', async (): Promise<SnmpPollOpticalFeedback | null> => {
      const community = await this.requireCommunity(device.id);
      let system: DeviceMetricSampleInput | undefined;
      const cached = this.lastSystemByHost.get(device.id);
      if (cached && Date.now() - cached.at <= 15 * 60 * 1000) system = cached.system;
      if (!system && (task === 'OPTICAL' || task === 'PPP')) {
        system = await this.collectSystem(device, community);
        this.lastSystemByHost.set(device.id, { system, at: Date.now() });
      }
      switch (task) {
        case 'OPTICAL':
          return this.refreshOpticalPower(
            device,
            community,
            system,
            { force: options.forceOptical === true },
            options.leaseGuard,
          );
        case 'MPLS':
          await this.refreshMpls(device, community, options.leaseGuard);
          return null;
        case 'PPP':
          await this.refreshPpp(device, community, system ?? {}, options.leaseGuard);
          return null;
        case 'BGP':
          await this.refreshBgp(device, community, options.leaseGuard);
          return null;
      }
    });
    const tracked = work.finally(() => {
      if (this.activeAuxiliary.get(device.id) === tracked) this.activeAuxiliary.delete(device.id);
    });
    this.activeAuxiliary.set(device.id, tracked);
    return tracked;
  }

  private async pollHostUnlocked(
    device: HostRecord,
    options: SnmpPollOptions = {},
  ): Promise<SnmpPollResult> {
    if (!device.snmpEnabled || !device.snmp?.host)
      throw new Error('SNMP não está habilitado para este host');
    if (device.snmp.version !== 'SNMP_V2C') throw new Error('SNMPv3 ainda não está implementado');
    const community = await this.requireCommunity(device.id);

    let currentDevice = device;
    const lastDiscovery = currentDevice.lastDiscoveryAt
      ? new Date(currentDevice.lastDiscoveryAt).getTime()
      : 0;
    const shouldRefreshInterfaces =
      options.skipInterfaceDiscovery !== true &&
      (!currentDevice.interfaces.length ||
        Date.now() - lastDiscovery >= INTERFACE_REFRESH_MILLISECONDS);
    if (shouldRefreshInterfaces) {
      try {
        await this.discoverAndPersistInterfaces(currentDevice, { ...(options.leaseGuard ? { leaseGuard: options.leaseGuard } : {}) });
        currentDevice = (await this.repository.getHost(device.id)) ?? currentDevice;
      } catch (error) {
        if (error instanceof SnmpLeaseLostError) throw error;
        if (!currentDevice.interfaces.length) throw error;
      }
    }

    const snmp = currentDevice.snmp;
    if (!snmp) throw new Error('SNMP não está habilitado para este host');

    const statuses = await this.collectInterfaceStatuses(currentDevice, community);
    await this.assertLease(options.leaseGuard);
    const transitions = await this.repository.updateInterfaceStatuses(currentDevice.id, [
      ...statuses.values(),
    ]);
    if (this.alarms) {
      try {
        await this.alarms.processTransitions(transitions);
      } catch (error) {
        console.error(
          `Falha ao processar alarmes de status para ${currentDevice.id}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    const previousPromise = this.repository.getLatestCounterSnapshots(currentDevice.id);
    const system = await this.collectSystem(currentDevice, community);
    this.lastSystemByHost.set(currentDevice.id, { system, at: Date.now() });
    try {
      const profile = await this.profileMetrics.collect(
        currentDevice.id,
        snmp.host,
        { community, version: 'v2c', port: snmp.port },
        {
          vendor: currentDevice.vendor,
          model: currentDevice.model,
          ...(system.sysObjectId ? { sysObjectId: system.sysObjectId } : {}),
          ...(system.sysDescr ? { sysDescr: system.sysDescr } : {}),
          ...(system.sysName ? { sysName: system.sysName } : {}),
        },
      );
      if (profile.cpuPercent !== undefined) system.cpuPercent = profile.cpuPercent;
    } catch {
      // A vendor metric is optional and must never stop IF-MIB traffic polling.
    }
    const counters = await this.collectCounters(currentDevice, community);
    const previous = await previousPromise;

    const knownIfIndexes = new Set(currentDevice.interfaces.map((item) => item.ifIndex));
    const unknownIfIndexes = new Set<number>();
    for (const ifIndex of [...statuses.keys(), ...counters.keys()]) {
      if (!knownIfIndexes.has(ifIndex)) unknownIfIndexes.add(ifIndex);
    }

    const byIndex = new Map(currentDevice.interfaces.map((item) => [item.ifIndex, item]));
    const capacityByIndex = new Map(
      currentDevice.interfaces.map((item) => [
        item.ifIndex,
        resolveInterfaceCapacityEvidence(item, { interfaces: currentDevice.interfaces }),
      ]),
    );
    const samples: InterfaceMetricSampleInput[] = [];
    const occurrenceSamples: OperationalOccurrenceIngestSample[] = [];
    let skippedByInterval = 0;
    let skippedRetryAfterSeconds: number | null = null;
    let baselineSamples = 0;
    for (const counter of counters.values()) {
      const networkInterface = byIndex.get(counter.ifIndex);
      if (!networkInterface) continue;
      const prior = previous.get(counter.ifIndex);
      const seconds = prior ? (counter.timestamp.getTime() - prior.timestamp.getTime()) / 1000 : 0;

      // Several network platforms cache interface counters for a short interval.
      // A manual poll right after the scheduled poll can therefore return the same
      // counters and create a false zero-rate sample. Skip rate samples until there
      // is enough elapsed time for the counter delta to be meaningful.
      if (prior && seconds > 0 && seconds < MIN_COUNTER_SAMPLE_SECONDS) {
        // F9.6: o pulo é reportado no resultado — o operador precisa saber que
        // "verificado" não significa "sample novo" nesse caso.
        skippedByInterval += 1;
        const retry = Math.max(1, Math.ceil(MIN_COUNTER_SAMPLE_SECONDS - seconds));
        skippedRetryAfterSeconds =
          skippedRetryAfterSeconds === null ? retry : Math.min(skippedRetryAfterSeconds, retry);
        continue;
      }
      if (prior && counter.timestamp <= prior.timestamp) continue;

      /**
       * Fail-safe de contador SNMP (ver `traffic-rate.ts`): descontinuidade
       * (contador voltando) e taxa fisicamente impossível viram amostra de
       * BASELINE (rebase), nunca valor de tráfego. O contador atual sempre vira
       * o novo baseline, então o próximo poll não continua comparando com um
       * valor antigo — e a linha de rebase é filtrada dos consumidores.
       */
      const capacity = capacityByIndex.get(counter.ifIndex);
      const currentHasProvenance = counter.counterWidth === 32 || counter.counterWidth === 64;
      const provenance = currentHasProvenance
        ? {
            counterWidth: counter.counterWidth,
            counterSource: counter.counterSource ?? null,
            previousCounterWidth: prior?.counterWidth ?? null,
            previousCounterSource: prior?.counterSource ?? null,
          }
        : {};
      const rate = evaluateTrafficRate({
        currentInOctets: counter.inOctets,
        currentOutOctets: counter.outOctets,
        previousInOctets: prior?.inOctets,
        previousOutOctets: prior?.outOctets,
        seconds,
        speedBps: networkInterface.speedBps,
        capacityLimitBps: capacity?.limitBps ?? undefined,
        ...provenance,
      });
      const fcsErrorsDelta = calculateFcsErrorsDelta(counter.fcsErrors ?? null, prior?.fcsErrors);
      const inDiscardsDelta = calculateCounterDelta(counter.inDiscards, prior?.inDiscards);
      const outDiscardsDelta = calculateCounterDelta(counter.outDiscards, prior?.outDiscards);
      if (!rate.usable) baselineSamples += 1;
      samples.push({
        interfaceId: networkInterface.id,
        ifIndex: counter.ifIndex,
        timestamp: counter.timestamp,
        inOctets: counter.inOctets,
        outOctets: counter.outOctets,
        counterWidth: counter.counterWidth ?? null,
        counterSource: counter.counterSource ?? null,
        rxBps: rate.usable ? rate.rxBps : BASELINE_ONLY_RATE_BPS,
        txBps: rate.usable ? rate.txBps : BASELINE_ONLY_RATE_BPS,
        inErrors: counter.inErrors,
        outErrors: counter.outErrors,
        inDiscards: counter.inDiscards,
        outDiscards: counter.outDiscards,
        inErrorsDelta: calculateCounterDelta(counter.inErrors, prior?.inErrors),
        outErrorsDelta: calculateCounterDelta(counter.outErrors, prior?.outErrors),
        inDiscardsDelta,
        outDiscardsDelta,
        fcsErrors: counter.fcsErrors ?? null,
        fcsErrorsDelta,
        operStatus: statuses.get(counter.ifIndex)?.operStatus ?? networkInterface.operStatus,
      });
      occurrenceSamples.push({
        interfaceId: networkInterface.id,
        timestampMs: counter.timestamp.getTime(),
        fcsErrorsDelta,
        inDiscardsDelta,
        outDiscardsDelta,
        // Base real do intervalo: o delta acima foi medido contra este snapshot.
        previousSampleTimestampMs: prior ? prior.timestamp.getTime() : null,
      });
    }

    await this.assertLease(options.leaseGuard);
    await this.repository.saveSnmpPoll(currentDevice.id, system, samples);

    // Motor metrico roda DEPOIS da persistencia e e fail-safe: nenhuma falha
    // dele pode invalidar o polling SNMP concluido.
    await this.assertLease(options.leaseGuard);
    if (this.alarmEngine) {
      try {
        await this.alarmEngine.processDeviceMetrics({
          deviceId: currentDevice.id,
          deviceName: currentDevice.displayName || currentDevice.name,
          interfaces: currentDevice.interfaces,
        });
      } catch (error) {
        console.error(
          `Falha ao avaliar alarmes metricos de ${currentDevice.id}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    // Ocorrencias operacionais (F9.2) tambem rodam DEPOIS da persistencia e sao
    // fail-safe: a ingestao de CRC/discard nunca invalida o polling SNMP concluido.
    await this.assertLease(options.leaseGuard);
    if (this.operationalOccurrences && occurrenceSamples.length) {
      try {
        await this.operationalOccurrences.processSamples({
          deviceId: currentDevice.id,
          samples: occurrenceSamples,
        });
      } catch (error) {
        console.error(
          `Falha ao registrar ocorrências operacionais de ${currentDevice.id}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    if (options.skipInterfaceDiscovery !== true) {
      await this.discoverUnknownInterfaces(currentDevice, unknownIfIndexes, options.leaseGuard);
    }
    const optical: SnmpPollOpticalFeedback =
      options.skipAuxiliary === true
        ? { sampled: false, interfacesSampled: 0, skipped: true, retryAfterSeconds: null }
        : await this.refreshOpticalPower(
            currentDevice,
            community,
            system,
            { force: options.forceOptical === true },
            options.leaseGuard,
          );
    if (options.skipAuxiliary !== true) {
      await this.refreshMpls(currentDevice, community, options.leaseGuard);
      await this.refreshPpp(currentDevice, community, system, options.leaseGuard);
      await this.refreshBgp(currentDevice, community, options.leaseGuard);
    }
    await this.assertLease(options.leaseGuard);
    await this.repository.updateSourceHealth(currentDevice.id, {
      source: 'SNMP',
      state: 'CONNECTED',      message: `Polling SNMP concluído com ${statuses.size} interfaces verificadas e ${samples.length} amostras`,
      checkedAt: system.timestamp.toISOString(),
    });

    return {
      hostId: currentDevice.id,
      polledAt: system.timestamp.toISOString(),
      interfacesChecked: statuses.size,
      interfaceSamples: samples.length,
      telemetry: {
        samples: samples.length - baselineSamples,
        skipped: skippedByInterval,
        baselines: baselineSamples,
        retryAfterSeconds: skippedRetryAfterSeconds,
      },
      optical,
      ...(system.sysName ? { sysName: system.sysName } : {}),
      ...(system.sysDescr ? { sysDescr: system.sysDescr } : {}),
      ...(system.sysObjectId ? { sysObjectId: system.sysObjectId } : {}),
      ...(system.uptimeSeconds !== undefined
        ? { uptimeSeconds: Number(system.uptimeSeconds) }
        : {}),
    };
  }

  private async discoverUnknownInterfaces(
    device: HostRecord,
    unknownIfIndexes: Set<number>,
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<void> {
    if (!unknownIfIndexes.size) return;
    const now = Date.now();
    const lastAttempt = this.lastInterfaceDiscoveryAttempts.get(device.id) ?? 0;
    if (now - lastAttempt < INTERFACE_DISCOVERY_COOLDOWN_MILLISECONDS) return;
    this.lastInterfaceDiscoveryAttempts.set(device.id, now);

    const indexes = [...unknownIfIndexes].sort((a, b) => a - b).join(', ');
    console.log(
      `SNMP detectou ${unknownIfIndexes.size} novo(s) ifIndex; discovery de interfaces solicitada — Novos ifIndex detectados: ${indexes}`,
    );

    try {
      await this.assertLease(leaseGuard);
      await this.discoverAndPersistInterfaces(device, { ...(leaseGuard ? { leaseGuard } : {}) });
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      // Best-effort refresh triggered by unknown ifIndex; never invalidates IF-MIB polling.
    }
  }

  private async refreshMpls(
    device: HostRecord,
    community: string,
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<void> {
    if (!this.mpls) return;
    try {
      await this.assertLease(leaseGuard);
      if (leaseGuard) await this.mpls.poll(device, community, leaseGuard);
      else await this.mpls.poll(device, community);
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      // MPLS is an independent optional module and never invalidates IF-MIB polling.
    }
  }

  private async refreshPpp(
    device: HostRecord,
    community: string,
    system: { sysObjectId?: string; sysDescr?: string; sysName?: string },
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<void> {
    if (!this.ppp) return;
    try {
      await this.assertLease(leaseGuard);
      const identity = {
        vendor: device.vendor,
        model: device.model,
        ...(system.sysObjectId ? { sysObjectId: system.sysObjectId } : {}),
        ...(system.sysDescr ? { sysDescr: system.sysDescr } : {}),
        ...(system.sysName ? { sysName: system.sysName } : {}),
      };
      if (leaseGuard) await this.ppp.poll(device, community, identity, leaseGuard);
      else await this.ppp.poll(device, community, identity);
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      // PPP is an independent optional capability and never invalidates IF-MIB polling.
    }
  }

  private async refreshBgp(
    device: HostRecord,
    community: string,
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<void> {
    if (!this.bgp) return;
    if (device.bgpMonitoringEnabled !== true) return;
    try {
      await this.assertLease(leaseGuard);
      if (leaseGuard) await this.bgp.poll(device, community, leaseGuard);
      else await this.bgp.poll(device, community);
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      // BGP is an independent optional module and never invalidates IF-MIB polling.
    }
  }

  /**
   * Coleta óptica do poll. O AUTOMÁTICO respeita `opticalIntervalMs` (300 s por
   * padrão); o MANUAL (`force`, botão VERIFICAR AGORA) ignora esse intervalo —
   * mantendo apenas um anti-spam curto para não martelar o DDM.
   *
   * Devolve o feedback do passo (F9.6) para o operador saber se houve leitura
   * nova, se foi ignorado por anti-spam ou se o equipamento não informou nada.
   */
  private async refreshOpticalPower(
    device: HostRecord,
    community: string,
    system?: { sysObjectId?: string; sysDescr?: string; sysName?: string },
    options: { force?: boolean } = {},
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<SnmpPollOpticalFeedback> {
    const now = Date.now();
    const lastAttempt = this.lastOpticalAttempts.get(device.id) ?? 0;
    const elapsed = now - lastAttempt;
    const minIntervalMs = options.force
      ? MANUAL_OPTICAL_MIN_INTERVAL_SECONDS * 1000
      : this.opticalIntervalMs;
    if (elapsed < minIntervalMs) {
      return {
        sampled: false,
        interfacesSampled: 0,
        skipped: true,
        retryAfterSeconds: Math.max(1, Math.ceil((minIntervalMs - elapsed) / 1000)),
      };
    }
    this.lastOpticalAttempts.set(device.id, now);
    const startedAt = new Date(now);

    try {
      let interfaces = await this.discoveryAdapter.enrichOpticalPower(
        device,
        device.interfaces,
        community,
        system,
      );
      const scalarSemantics = system
        ? selectOpticalScalarSemantics(snmpIdentityFor(device, system))
        : selectOpticalScalarSemantics(snmpIdentityFor(device));
      if (device.sshEnabled && this.sshInterfaces) {
        try {
          interfaces = await this.sshInterfaces.enrichOpticalPower(device, interfaces, startedAt);
        } catch {
          // SSH DDM is a per-interface fallback; its failure does not affect SNMP.
        }
      }

      await this.assertLease(leaseGuard);
      await this.repository.updateInterfaceOptics(device.id, interfaces, startedAt);
      // MESMO predicado da persistência: só conta leitura FRESCA deste ciclo.
      const interfacesSampled = interfaces.filter(
        (item) => item.deviceId === device.id
          && opticalSampleFromInterface(item, startedAt, startedAt) !== null,
      ).length;

      // Thresholds SNMP (.13-.16) sao a fonte PRIMARIA: persistidos depois da
      // potencia e SEMPRE best-effort (falha nao bloqueia potencia nem motor).
      try {
        await this.assertLease(leaseGuard);
        await this.persistSnmpOpticalThresholds(device.id, interfaces, startedAt, leaseGuard);
      } catch (error) {
        if (error instanceof SnmpLeaseLostError) throw error;
        // Threshold e opcional; o ciclo de potencia/SNMP permanece valido.
      }

      // Motor optico roda DEPOIS de persistir as amostras e e fail-safe. A
      // semantica do scalar vem do profile: `AGGREGATED_LANES` (F1A) impede o
      // motor de comparar o agregado com thresholds por lane.
      await this.assertLease(leaseGuard);
      if (this.alarmEngine) {
        try {
          await this.alarmEngine.processOpticalReadings({
            deviceId: device.id,
            deviceName: device.displayName || device.name,
            interfaces,
            ...(scalarSemantics ? { scalarSemantics } : {}),
          });
        } catch (error) {
          console.error(
            `Falha ao avaliar alarmes opticos de ${device.id}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }

      // Slow path de thresholds opticos: roda depois da potencia, com
      // validade de 24h por interface e nunca derruba o polling.
      await this.assertLease(leaseGuard);
      if (this.opticalThresholds) {
        try {
          await this.opticalThresholds.refreshOpticalThresholds(device);
        } catch (error) {
          if (error instanceof SnmpLeaseLostError) throw error;
          // Threshold e opcional; o ciclo de potencia/SNMP permanece valido.
        }
      }

      return {
        sampled: interfacesSampled > 0,
        interfacesSampled,
        skipped: false,
        retryAfterSeconds: null,
      };
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      // Optional DDM enrichment must never fail the traffic poll.
      return { sampled: false, interfacesSampled: 0, skipped: false, retryAfterSeconds: null };
    }
  }

  /**
   * Thresholds lidos por SNMP (.13-.16) sao a fonte PRIMARIA do valor DEVICE:
   * merge com o que ja esta persistido (valor valido novo vence; lado
   * ausente/invalido NUNCA apaga valor valido) com autoridade PARTIAL — o SNMP
   * nao distingue USER SET de DEVICE/DEFAULT, entao nunca sobrescreve um USER
   * persistido. `refreshAfter` NAO e renovado aqui: a janela pertence ao slow
   * path SSH, que revalida a origem (USER SET) dentro dela; renovar no SNMP
   * adiaria essa verificacao para sempre.
   */
  private async persistSnmpOpticalThresholds(
    deviceId: string,
    interfaces: readonly NetworkInterface[],
    collectedAt: Date,
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<void> {
    const incoming = interfaces.flatMap((item) =>
      item.opticalThresholds ? [{ item, thresholds: item.opticalThresholds }] : [],
    );
    if (!incoming.length) return;

    const existing = new Map(
      (await this.repository.getInterfaceOpticalThresholds(deviceId))
        .map((record) => [record.interfaceId, record]),
    );
    await this.assertLease(leaseGuard);
    await this.repository.updateInterfaceOpticalThresholds(
      deviceId,
      incoming.map(({ item, thresholds }) => {
        const previous = existing.get(item.id) ?? null;
        const merged = mergeOpticalThresholds(previous?.thresholds ?? null, thresholds, 'PARTIAL');
        return {
          interfaceId: item.id,
          thresholds: merged,
          source: summaryOpticalThresholdSource(merged),
          updatedAt: collectedAt,
          refreshAfter: previous?.refreshAfter ?? null,
        };
      }),
    );
  }

  async collectInterfaceStatuses(
    device: HostRecord,
    community?: string,
  ): Promise<Map<number, InterfaceStatusUpdate>> {
    const statuses = new Map<number, InterfaceStatusUpdate>();
    if (!device.snmpEnabled || !device.snmp?.host) return statuses;
    const snmpCommunity = community ?? (await this.requireCommunity(device.id));
    const options = { community: snmpCommunity, version: 'v2c' as const, port: device.snmp.port };
    const [adminRows, operRows] = await Promise.all([
      this.safeWalk(device.snmp.host, INTERFACE_OIDS.adminStatus, options),
      this.safeWalk(device.snmp.host, INTERFACE_OIDS.operStatus, options),
    ]);
    const adminByIndex = this.toRawIndexMap(adminRows);
    const operByIndex = this.toRawIndexMap(operRows);
    const ifIndexes = new Set([...adminByIndex.keys(), ...operByIndex.keys()]);

    for (const ifIndex of ifIndexes) {
      const adminStatus = this.parseAdminStatus(adminByIndex.get(ifIndex));
      const operStatus = this.parseOperStatus(operByIndex.get(ifIndex));
      if (adminStatus === undefined && operStatus === undefined) continue;
      statuses.set(ifIndex, {
        ifIndex,
        ...(adminStatus !== undefined ? { adminStatus } : {}),
        ...(operStatus !== undefined ? { operStatus } : {}),
      });
    }
    return statuses;
  }

  async collectCounters(device: HostRecord, community?: string): Promise<Map<number, CounterRow>> {
    const counters = new Map<number, CounterRow>();
    if (!device.snmpEnabled || !device.snmp?.host) return counters;
    const snmpCommunity = community ?? (await this.requireCommunity(device.id));
    const options = { community: snmpCommunity, version: 'v2c' as const, port: device.snmp.port };

    // IF-MIB HC (Counter64) e obrigatorio quando disponivel. Erro de walk NAO
    // pode virar fallback silencioso para 32 bits: apenas tabelas ausentes
    // (ambos os sentidos vazios, sem erro) usam o caminho legado, e a
    // proveniencia viaja ate a persistencia para nunca comparar larguras
    // diferentes.
    let hcInRows: VarBind[];
    let hcOutRows: VarBind[];
    try {
      [hcInRows, hcOutRows] = await Promise.all([
        this.client.walk(device.snmp.host, INTERFACE_OIDS.hcInOctets, options),
        this.client.walk(device.snmp.host, INTERFACE_OIDS.hcOutOctets, options),
      ]);
    } catch {
      throw new Error('SNMP HC counter walk failed');
    }

    let inOctets = this.toBigIntIndexMap(hcInRows, 64);
    let outOctets = this.toBigIntIndexMap(hcOutRows, 64);
    let counterWidth: 32 | 64 = 64;
    let counterSource: 'HC' | 'LEGACY' = 'HC';

    if (hcInRows.length === 0 && hcOutRows.length === 0) {
      // Equipamento sem tabela HC: fallback legado explicito (32 bits).
      const [legacyInRows, legacyOutRows] = await Promise.all([
        this.client.walk(device.snmp.host, INTERFACE_OIDS.inOctets, options),
        this.client.walk(device.snmp.host, INTERFACE_OIDS.outOctets, options),
      ]);
      const legacyIn = this.toBigIntIndexMap(legacyInRows, 32);
      const legacyOut = this.toBigIntIndexMap(legacyOutRows, 32);
      if (!legacyIn.size && !legacyOut.size) return counters;
      inOctets = legacyIn;
      outOctets = legacyOut;
      counterWidth = 32;
      counterSource = 'LEGACY';
    } else if (!inOctets.size || !outOctets.size) {
      throw new Error('SNMP HC counter table incomplete');
    }

    const inErrors = await this.safeWalk(device.snmp.host, INTERFACE_OIDS.inErrors, options);
    const outErrors = await this.safeWalk(device.snmp.host, INTERFACE_OIDS.outErrors, options);
    const inDiscards = await this.safeWalk(device.snmp.host, INTERFACE_OIDS.inDiscards, options);
    const outDiscards = await this.safeWalk(device.snmp.host, INTERFACE_OIDS.outDiscards, options);

    // EtherLike-MIB e OPCIONAL: HC (Counter64) primeiro, fallback Counter32.
    // Falha/ausencia vira ausencia de metrica (null) e nunca quebra o IF-MIB.
    let fcsRows = await this.safeWalk(device.snmp.host, ETHERLIKE_FCS_OIDS.hcFcsErrors, options);
    if (!fcsRows.length) {
      fcsRows = await this.safeWalk(device.snmp.host, ETHERLIKE_FCS_OIDS.fcsErrors, options);
    }
    const fcsByIndex = this.toBigIntIndexMap(fcsRows);

    const inErrorsMap = this.toBigIntIndexMap(inErrors);
    const outErrorsMap = this.toBigIntIndexMap(outErrors);
    const inDiscardsMap = this.toBigIntIndexMap(inDiscards);
    const outDiscardsMap = this.toBigIntIndexMap(outDiscards);
    const now = new Date();

    // Somente ifIndex com os DOIS sentidos presentes: nunca inventar zero para
    // uma direcao ausente.
    for (const ifIndex of inOctets.keys()) {
      const out = outOctets.get(ifIndex);
      if (out === undefined) continue;
      counters.set(ifIndex, {
        ifIndex,
        inOctets: inOctets.get(ifIndex)!,
        outOctets: out,
        counterWidth,
        counterSource,
        inErrors: inErrorsMap.get(ifIndex) ?? 0n,
        outErrors: outErrorsMap.get(ifIndex) ?? 0n,
        inDiscards: inDiscardsMap.get(ifIndex) ?? 0n,
        outDiscards: outDiscardsMap.get(ifIndex) ?? 0n,
        fcsErrors: fcsByIndex.get(ifIndex) ?? null,
        timestamp: now,
      });
    }
    return counters;
  }

  private async safeWalk(
    host: string,
    oid: string,
    options: { community: string; version: 'v2c'; port: number },
  ): Promise<VarBind[]> {
    try {
      return await this.client.walk(host, oid, options);
    } catch {
      return [];
    }
  }

  private async collectSystem(
    device: HostRecord,
    community: string,
  ): Promise<DeviceMetricSampleInput> {
    const values = await this.client.get(device.snmp!.host, Object.values(SYSTEM_OIDS), {
      community,
      version: 'v2c',
      port: device.snmp!.port,
    });
    if (!values.length) throw new Error('SNMP system request returned no valid values');
    const byOid = new Map(values.map((value) => [value.oid, value.value]));
    const uptimeHundredths = this.parseCounter(byOid.get(SYSTEM_OIDS.sysUpTime) ?? 0);
    return {
      timestamp: new Date(),
      uptimeSeconds: uptimeHundredths / 100n,
      sysName: this.textValue(byOid.get(SYSTEM_OIDS.sysName)),
      sysDescr: this.textValue(byOid.get(SYSTEM_OIDS.sysDescr)),
      sysObjectId: this.textValue(byOid.get(SYSTEM_OIDS.sysObjectId)),
    };
  }

  private async requireCommunity(hostId: string): Promise<string> {
    const credentials = await this.repository.getDecryptedSnmpCredentials(hostId);
    if (!credentials?.community) throw new Error('SNMP credential not configured');
    return credentials.community;
  }

  private toBigIntIndexMap(varbinds: VarBind[], maxWidth?: 32 | 64): Map<number, bigint> {
    const result = new Map<number, bigint>();
    for (const varbind of varbinds) {
      const index = this.extractIfIndex(varbind.oid);
      if (index === null) continue;
      const value = this.tryParseCounter(varbind.value);
      if (value === null) continue;
      // Counter64 acima de int8 (tipicamente 2^64-1 em interfaces sem contador)
      // é indisponível: não persistir, não truncar e não inventar zero/tráfego.
      if (value < 0n || value > MAX_PERSISTABLE_COUNTER) continue;
      if (maxWidth === 32 && value > 0xffff_ffffn) continue;
      result.set(index, value);
    }
    return result;
  }

  private toRawIndexMap(varbinds: VarBind[]): Map<number, VarBind['value']> {
    const result = new Map<number, VarBind['value']>();
    for (const varbind of varbinds) {
      const index = this.extractIfIndex(varbind.oid);
      if (index !== null) result.set(index, varbind.value);
    }
    return result;
  }

  private extractIfIndex(oid: string): number | null {
    const value = parseInt(oid.split('.').at(-1) ?? '', 10);
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  private tryParseCounter(value: string | number | Uint8Array): bigint | null {
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null;
      return BigInt(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!/^\d+$/.test(trimmed)) return null;
      try {
        return BigInt(trimmed);
      } catch {
        return null;
      }
    }
    if (value instanceof Uint8Array) {
      let result = 0n;
      for (const byte of value) result = (result << 8n) | BigInt(byte);
      return result;
    }
    return null;
  }

  private parseCounter(value: string | number | Uint8Array): bigint {
    return this.tryParseCounter(value) ?? 0n;
  }

  private parseAdminStatus(
    value: string | number | Uint8Array | undefined,
  ): NetworkInterface['adminStatus'] | undefined {
    const numeric = typeof value === 'number' ? value : parseInt(this.textValue(value), 10);
    if (numeric === 1) return 'UP';
    if (numeric === 2 || numeric === 3) return 'DOWN';
    return undefined;
  }

  private parseOperStatus(
    value: string | number | Uint8Array | undefined,
  ): InterfaceStatus | undefined {
    const numeric = typeof value === 'number' ? value : parseInt(this.textValue(value), 10);
    if (numeric === 1) return 'UP';
    if (numeric === 2) return 'DOWN';
    if (numeric === 3 || numeric === 4 || numeric === 5) return 'UNKNOWN';
    if (numeric === 6) return 'DISABLED';
    if (numeric === 7) return 'DOWN';
    return undefined;
  }

  private textValue(value: string | number | Uint8Array | undefined): string {
    return decodeSnmpText(value);
  }
}
