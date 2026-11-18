import type { HostRecord, MplsDiscoveryState, MplsSource } from '@gmj/shared';
import { mergeMplsDiscovery } from './mpls-discovery-service';
import type { HuaweiVplsSnmpCollector, HuaweiVplsCollection } from './huawei-vpls-snmp';
import type { HuaweiVsiSshReading, HuaweiVsiSshService } from './huawei-vsi-ssh';
import type { MplsRepository } from './mpls-repository';
import {
  decideMplsSsh,
  hasMplsSshCredentials,
  MplsSshGovernor,
  type MplsSshDenyReason,
} from './mpls-ssh-policy';

export interface MplsPollOutcome {
  supported: boolean | null;
  discoveryState: MplsDiscoveryState;
  sources: MplsSource[];
  collectedAt: string;
  error: string | null;
  /** A1: por que o fallback CLI (SSH) nao rodou nesta rodada. */
  sshDeniedReason?: MplsSshDenyReason | null;
}

export interface MplsPollingOptions {
  /** Orcamento de sessoes SSH (concorrencia, teto por hora, timeout). */
  governor?: MplsSshGovernor;
  /** Habilitação explícita por equipamento; default = repositório, senão OFF. */
  isSshEnabledForDevice?: (hostId: string) => Promise<boolean>;
}

/** Fallback CLI quando a MIB nao entrega VSI: fonte unica, mas com cadencia. */
const SSH_FALLBACK_INTERVAL_MS = 2 * 60_000;
/** Com VSI na MIB, o CLI roda so para evidenciar divergencia SNMP x SSH. */
const SSH_CONFLICT_INTERVAL_MS = 10 * 60_000;

/**
 * Coleta MPLS do equipamento.
 *
 * Nenhuma das fontes derruba a outra: a MIB pode estar vazia, o CLI pode nao
 * reconhecer o comando, e o resultado ainda assim precisa dizer o que foi
 * comprovado. Quem decide o estado final e o `mergeMplsDiscovery` — nunca a
 * tabela SNMP sozinha.
 */
export class MplsPollingService {
  private readonly activePolls = new Map<string, Promise<MplsPollOutcome>>();
  private readonly lastSshAt = new Map<string, number>();
  private readonly governor: MplsSshGovernor;

  constructor(
    private readonly collector: HuaweiVplsSnmpCollector,
    private readonly repository: MplsRepository,
    private readonly ssh?: HuaweiVsiSshService,
    private readonly options: MplsPollingOptions = {},
  ) {
    this.governor = options.governor ?? new MplsSshGovernor();
  }

  /**
   * Habilitação do CLI por equipamento. Fail-closed: repositório sem o método,
   * leitura que falha ou valor diferente de `true` mantêm o fallback desligado.
   */
  private async isSshEnabledFor(hostId: string): Promise<boolean> {
    if (this.options.isSshEnabledForDevice) {
      return (await this.options.isSshEnabledForDevice(hostId)) === true;
    }
    const probe = this.repository.isSshFallbackEnabled;
    if (!probe) return false;
    try {
      return (await probe.call(this.repository, hostId)) === true;
    } catch {
      return false;
    }
  }

  /**
   * O polling SNMP roda a cada minuto; abrir uma sessao CLI nesse ritmo seria
   * abusivo com o equipamento. O SSH roda como fallback quando a MIB nao tem
   * VSI, e com cadencia maior quando ela tem (so para evidenciar divergencia).
   */
  private shouldReadSsh(deviceId: string, snmp: HuaweiVplsCollection | null): boolean {
    if (!this.ssh) return false;
    const last = this.lastSshAt.get(deviceId) ?? 0;
    const interval =
      !snmp || snmp.vsis.length === 0 ? SSH_FALLBACK_INTERVAL_MS : SSH_CONFLICT_INTERVAL_MS;
    return Date.now() - last >= interval;
  }

  async poll(device: HostRecord, community: string): Promise<MplsPollOutcome> {
    const running = this.activePolls.get(device.id);
    if (running) return running;
    const poll = this.pollUnlocked(device, community).finally(() => {
      if (this.activePolls.get(device.id) === poll) this.activePolls.delete(device.id);
    });
    this.activePolls.set(device.id, poll);
    return poll;
  }

  private async pollUnlocked(device: HostRecord, community: string): Promise<MplsPollOutcome> {
    const attemptedAt = new Date();
    const snmpConfig = device.snmp;
    const snmpAvailable = Boolean(
      device.snmpEnabled && snmpConfig?.host && snmpConfig.version === 'SNMP_V2C',
    );
    // A1: o fallback CLI exige politica (plataforma Huawei VRP + opt-in por
    // equipamento). `sshEnabled` sozinho nunca libera comando Huawei.
    const sshConfigured = hasMplsSshCredentials(device);
    const policy = sshConfigured
      ? await decideMplsSsh({ device, isEnabledForDevice: (id) => this.isSshEnabledFor(id) })
      : ({ allowed: false, reason: 'SSH_NOT_CONFIGURED' } as const);
    const sshAvailable = policy.allowed && Boolean(this.ssh);
    const sshDeniedReason = policy.allowed ? null : policy.reason;

    if (!snmpAvailable && !sshAvailable) {
      return {
        supported: null,
        discoveryState: 'UNKNOWN',
        sources: [],
        collectedAt: attemptedAt.toISOString(),
        error: null,
        sshDeniedReason,
      };
    }

    const [snmp, ssh, sshAttempted] = await this.readBoth(
      device,
      community,
      snmpAvailable,
      sshAvailable,
    );
    if (snmp.errorSafe) {
      await this.safeSaveFailure(device.id, attemptedAt, snmp.errorSafe);
    }

    const noServiceEvidence =
      !snmp.collection ||
      (snmp.collection.vsis.length === 0 &&
        !(snmp.collection.l2vcCircuits?.length) &&
        !(snmp.collection.ldpPeers?.length));

    // (a) CLI liberada, mas ainda dentro do intervalo de cadencia.
    const cadenceSkip =
      Boolean(this.ssh) && policy.allowed && !sshAttempted && noServiceEvidence;
    // (b) CLI NEGADA pela politica num equipamento que TEM SSH configurado: a
    // rodada SNMP nao trouxe evidencia de servico, entao NAO rebaixa o estado
    // que veio do CLI numa coleta anterior (FOUND_L2VC nao vira INCOMPLETE).
    const policySkip = sshConfigured && !policy.allowed && noServiceEvidence;
    if (cadenceSkip || policySkip) {
      await this.repository.touchPolling(device.id, attemptedAt);
      return {
        supported: null,
        discoveryState: 'UNKNOWN',
        sources: [],
        collectedAt: attemptedAt.toISOString(),
        error: snmp.errorSafe,
        sshDeniedReason,
      };
    }

    const result = mergeMplsDiscovery({ snmp: snmp.collection, ssh: ssh.reading });
    await this.repository.saveCollection(device.id, result.collection);

    const partialError = result.collection.errors.length
      ? `Falha parcial na coleta MPLS: ${result.collection.errors.join('; ')}`
      : null;
    if (partialError) {
      await this.safeSaveFailure(device.id, result.collection.collectedAt, partialError);
    }

    return {
      supported: result.collection.supported,
      discoveryState: result.discoveryState,
      sources: result.sources,
      collectedAt: result.collection.collectedAt.toISOString(),
      error: snmp.errorSafe ?? partialError,
      sshDeniedReason,
    };
  }

  private async readBoth(
    device: HostRecord,
    community: string,
    snmpAvailable: boolean,
    sshAvailable: boolean,
  ): Promise<
    [
      { collection: HuaweiVplsCollection | null; errorSafe: string | null },
      { reading: HuaweiVsiSshReading | null },
      boolean,
    ]
  > {
    // SNMP primeiro: ele decide se o CLI precisa entrar como fallback agora.
    const snmp = await this.readSnmp(device, community, snmpAvailable);
    if (!sshAvailable || !this.shouldReadSsh(device.id, snmp.collection)) {
      return [snmp, { reading: null }, false];
    }
    this.lastSshAt.set(device.id, Date.now());
    return [snmp, await this.readSsh(device), true];
  }

  private async readSnmp(
    device: HostRecord,
    community: string,
    available: boolean,
  ): Promise<{ collection: HuaweiVplsCollection | null; errorSafe: string | null }> {
    if (!available || !device.snmp?.host) return { collection: null, errorSafe: null };
    try {
      const collection = await this.collector.collect(device.snmp.host, {
        community,
        version: 'v2c',
        port: device.snmp.port,
      });
      return { collection, errorSafe: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha na coleta MPLS via SNMP';
      return { collection: null, errorSafe: message };
    }
  }

  /**
   * Leitura CLI dentro do orcamento de sessoes (A1): concorrencia, teto por
   * hora e timeout. Estourar o orcamento devolve "sem evidencia" — nunca deixa
   * o polling preso nem abre sessao em rajada nas VTY do equipamento.
   */
  private async readSsh(device: HostRecord): Promise<{ reading: HuaweiVsiSshReading | null }> {
    const ssh = this.ssh;
    if (!ssh) return { reading: null };
    return this.governor.run(
      async () => {
        try {
          return { reading: await ssh.readVsi(device) };
        } catch {
          // O SSH falhou por inteiro: a leitura SNMP (se houver) continua
          // valendo e o estado vira INCOMPLETE em vez de "MPLS indisponivel".
          return { reading: null };
        }
      },
      () => ({ reading: null }),
    );
  }

  private async safeSaveFailure(hostId: string, occurredAt: Date, message: string): Promise<void> {
    try {
      await this.repository.saveFailure(hostId, occurredAt, message);
    } catch {
      // O erro de persistencia do aviso nao pode apagar a coleta em si.
    }
  }
}
