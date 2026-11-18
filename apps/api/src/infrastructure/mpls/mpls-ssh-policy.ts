import type { HostRecord } from '@gmj/shared';
import { isHuaweiVrpDevice } from '../bgp/bgp-vendor';

/**
 * A1 (auditoria): politica do fallback CLI (SSH) do modulo MPLS.
 *
 * `sshEnabled` no host significa apenas "existe credencial e o host aceita
 * SSH" — NAO significa "pode receber comando da CLI Huawei". Sem esta politica,
 * o polling abria sessao em qualquer equipamento com SSH habilitado (Juniper,
 * OLT, servidor) e enviava `display vsi` / `display mpls ldp ...`.
 *
 * Tres condicoes, todas obrigatorias:
 *  1. SSH configurado (host + usuario);
 *  2. plataforma Huawei VRP (nao OLT, nao Juniper, nao desconhecida);
 *  3. habilitacao EXPLICITA por equipamento (desligada por padrao).
 */
export type MplsSshDenyReason =
  | 'SSH_NOT_CONFIGURED'
  | 'PLATFORM_NOT_HUAWEI_VRP'
  | 'NOT_ENABLED_FOR_DEVICE';

export type MplsSshDecision =
  | { allowed: true; reason: 'ALLOWED' }
  | { allowed: false; reason: MplsSshDenyReason };

/**
 * Modelos Huawei que NAO sao VRP de switch/roteador: OLT (MA5600/MA5800) e
 * BRAS/CX respondem a comandos diferentes e nao devem receber CLI de MPLS.
 */
export function mplsSshPlatform(
  device: Pick<HostRecord, 'vendor' | 'model' | 'deviceType'>,
): 'HUAWEI_VRP' | 'UNSUPPORTED' {
  return isHuaweiVrpDevice(device) ? 'HUAWEI_VRP' : 'UNSUPPORTED';
}

export function hasMplsSshCredentials(
  device: Pick<HostRecord, 'sshEnabled' | 'ssh'>,
): boolean {
  return Boolean(device.sshEnabled && device.ssh?.host && device.ssh.username);
}

export async function decideMplsSsh(params: {
  device: Pick<HostRecord, 'id' | 'vendor' | 'model' | 'deviceType' | 'sshEnabled' | 'ssh'>;
  /** Habilitacao explicita por equipamento (default false em qualquer duvida). */
  isEnabledForDevice: (hostId: string) => Promise<boolean>;
}): Promise<MplsSshDecision> {
  if (!hasMplsSshCredentials(params.device)) {
    return { allowed: false, reason: 'SSH_NOT_CONFIGURED' };
  }
  if (mplsSshPlatform(params.device) !== 'HUAWEI_VRP') {
    return { allowed: false, reason: 'PLATFORM_NOT_HUAWEI_VRP' };
  }
  const enabled = await params.isEnabledForDevice(params.device.id);
  if (!enabled) return { allowed: false, reason: 'NOT_ENABLED_FOR_DEVICE' };
  return { allowed: true, reason: 'ALLOWED' };
}

export interface MplsSshGovernorLimits {
  /** Sessoes CLI simultaneas em toda a instalacao (protege as VTY). */
  maxConcurrentSessions: number;
  /** Teto de sessoes na janela de uma hora, por processo. */
  sessionBudgetPerHour: number;
  /** Tempo maximo de uma leitura CLI antes de devolver "sem evidencia". */
  sessionTimeoutMs: number;
}

export const MPLS_SSH_GOVERNOR_DEFAULTS: MplsSshGovernorLimits = {
  maxConcurrentSessions: 2,
  sessionBudgetPerHour: 12,
  sessionTimeoutMs: 45_000,
};

export type MplsSshGovernorDenial = 'CONCURRENCY' | 'BUDGET';

const BUDGET_WINDOW_MS = 3_600_000;

/**
 * Orcamento de sessoes SSH do modulo MPLS.
 *
 * O polling roda a cada minuto; o fallback CLI tem cadencia propria (2 min sem
 * VSI na MIB, 10 min com VSI). Ainda assim, varios equipamentos podem coincidir
 * no mesmo ciclo — daí o limite de concorrencia e o teto por hora, para nao
 * competir com as sessoes VTY que a mitigacao usa.
 */
export class MplsSshGovernor {
  private active = 0;
  private readonly starts: number[] = [];
  private readonly limits: MplsSshGovernorLimits;

  constructor(
    limits: Partial<MplsSshGovernorLimits> = {},
    private readonly now: () => number = () => Date.now(),
  ) {
    this.limits = { ...MPLS_SSH_GOVERNOR_DEFAULTS, ...limits };
  }

  get timeoutMs(): number {
    return this.limits.sessionTimeoutMs;
  }

  get activeSessions(): number {
    return this.active;
  }

  get sessionsLastHour(): number {
    this.prune(this.now());
    return this.starts.length;
  }

  private prune(now: number): void {
    while (this.starts.length > 0) {
      const oldest = this.starts[0];
      if (oldest === undefined || now - oldest < BUDGET_WINDOW_MS) return;
      this.starts.shift();
    }
  }

  /** Reserva uma sessao. `null` = liberado; caso contrario, o motivo da recusa. */
  tryAcquire(): MplsSshGovernorDenial | null {
    const now = this.now();
    this.prune(now);
    if (this.active >= this.limits.maxConcurrentSessions) return 'CONCURRENCY';
    if (this.starts.length >= this.limits.sessionBudgetPerHour) return 'BUDGET';
    this.active += 1;
    this.starts.push(now);
    return null;
  }

  release(): void {
    if (this.active > 0) this.active -= 1;
  }

  /**
   * Executa a leitura dentro do orcamento.
   *
   * No timeout devolve `onTimeout()` sem esperar o transporte; a vaga volta
   * quando a sessao realmente encerra (nunca antes), para que um SSH travado
   * nao libere espaco para outra sessao no mesmo equipamento.
   */
  async run<T>(task: () => Promise<T>, onTimeout: () => T): Promise<T> {
    if (this.tryAcquire() !== null) return onTimeout();
    const running = task();
    // A vaga e liberada pelo resultado real da tarefa, nao pelo timeout.
    running.then(
      () => this.release(),
      () => this.release(),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(onTimeout()), this.limits.sessionTimeoutMs);
    });
    try {
      return await Promise.race([running, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
