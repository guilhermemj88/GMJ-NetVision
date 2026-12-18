import type { ConnectionTestResult, HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpAuxiliaryTask, SnmpService } from './snmp-service';
import { SnmpLeaseLostError, type SnmpLeaseGuard } from './snmp-lease';
import type { HostSlotLimiter } from './snmp-host-limiter';

export type SnmpPollTaskKind = 'POLL' | 'DISCOVERY' | SnmpAuxiliaryTask;
const TASK_ORDER: readonly SnmpPollTaskKind[] = ['POLL', 'DISCOVERY', 'OPTICAL', 'MPLS', 'PPP', 'BGP'];
const TASK_RANK: Record<SnmpPollTaskKind, number> = { POLL: 0, DISCOVERY: 1, OPTICAL: 2, MPLS: 3, PPP: 4, BGP: 5 };

export interface ParallelSnmpPollerOptions {
  concurrency?: number;
  trafficIntervalMs?: number;
  auxiliaryIntervalMs?: number;
  discoveryIntervalMs?: number;
  hostTimeoutMs?: number;
  maxBackoffMs?: number;
  /** Base do backoff curto de erro/timeout (15 s em produção; proporcional em testes). */
  errorBackoffBaseMs?: number;
  maxFailures?: number;
  jitterRatio?: number;
  priorityHostIds?: readonly string[];
  /** Piloto: quando não vazio, apenas estes hostIds são coletados pelo modo paralelo. */
  hostAllowlist?: readonly string[];
  /** Hosts reservados a outro poller (ex.: allowlist no coletor legado). */
  hostExcludeIds?: readonly string[];
  /** Limite global de workers compartilhado entre pollers do processo. */
  hostLimiter?: HostSlotLimiter;
  /** Compatibilidade: chama pollHost(host, {}) mesmo sem opções (SnmpPoller paralelo). */
  alwaysPassPollOptions?: boolean;
  separateDiscovery?: boolean;
  discoveryConcurrency?: number;
  separateAuxiliary?: boolean;
  /** Lease PostgreSQL por host (SnmpHostLease) para impedir coleta duplicada entre processos. */
  leaseEnabled?: boolean;
  leaseTtlMs?: number;
  leaseRetryMs?: number;
  /** Intervalo do heartbeat de renovação; default min(30s, ttl/3). */
  leaseRenewIntervalMs?: number;
  ownerId?: string;
  now?: () => number;
  random?: () => number;
  log?: (message: string, meta: Record<string, unknown>) => void;
  onHostRun?: (metric: SnmpHostRunMetric) => void;
}

export type SnmpTaskOutcome = 'OK' | 'ERROR' | 'TIMEOUT' | 'SKIPPED';

export interface SnmpHostRunMetric {
  hostId: string;
  hostname: string;
  task: SnmpPollTaskKind;
  startedAt: number;
  durationMs: number;
  delayMs: number;
  outcome: SnmpTaskOutcome;
  failures: number;
}

export interface SnmpTaskSnapshot {
  nextDueAt: number;
  plannedDueAt: number;
  originAt: number;
  failures: number;
  lastOutcome: SnmpTaskOutcome | null;
  lastDurationMs: number | null;
  lastDelayMs: number | null;
  lastRunAt: number | null;
}

export interface ParallelSnmpPollerHostSnapshot {
  hostId: string;
  hostname: string;
  nextDueAt: number;
  discoveryDueAt: number;
  busy: boolean;
  activeTask: SnmpPollTaskKind | null;
  failures: number;
  discoveryFailures: number;
  lastOutcome: SnmpTaskOutcome | null;
  lastTask: SnmpPollTaskKind | null;
  lastDurationMs: number | null;
  lastRunAt: number | null;
  tasks: Record<SnmpPollTaskKind, SnmpTaskSnapshot>;
}

type TaskState = SnmpTaskSnapshot;

interface HostState {
  busy: boolean;
  activeTask: SnmpPollTaskKind | null;
  tasks: Record<SnmpPollTaskKind, TaskState>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function emptyTaskState(nextDueAt: number, plannedDueAt = nextDueAt, originAt = nextDueAt): TaskState {
  return {
    nextDueAt,
    plannedDueAt,
    originAt,
    failures: 0,
    lastOutcome: null,
    lastDurationMs: null,
    lastDelayMs: null,
    lastRunAt: null,
  };
}

/** Fase determinística em [0, interval) para distribuir o primeiro ciclo entre hosts/tarefas. */
export function deterministicPhaseMs(seed: string, intervalMs: number): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  const fraction = hash / 0x1_0000_0000;
  return Math.floor(fraction * Math.max(1, intervalMs));
}

export class ParallelSnmpPoller {
  private timer: NodeJS.Timeout | null = null;
  private readonly concurrency: number;
  private readonly trafficIntervalMs: number;
  private readonly auxiliaryIntervalMs: number;
  private readonly discoveryIntervalMs: number;
  private readonly hostTimeoutMs: number;
  private readonly maxBackoffMs: number;
  private readonly errorBackoffBaseMs: number;
  private readonly maxFailures: number;
  private readonly jitterRatio: number;
  private readonly priorityHostIds: Set<string>;
  private readonly hostAllowlist: Set<string>;
  private readonly hostExcludeIds: Set<string>;
  private readonly hostLimiter: HostSlotLimiter | null;
  private readonly alwaysPassPollOptions: boolean;
  private readonly separateDiscovery: boolean;
  private readonly discoveryConcurrency: number;
  private readonly separateAuxiliary: boolean;
  private readonly leaseEnabled: boolean;
  private readonly leaseTtlMs: number;
  private readonly leaseRetryMs: number;
  private readonly leaseRenewIntervalMs: number;
  private readonly ownerId: string;
  private leaseSequence = 0;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: ParallelSnmpPollerOptions['log'];
  private readonly onHostRun: ParallelSnmpPollerOptions['onHostRun'];
  private hostsCache: { at: number; hosts: HostRecord[] } | null = null;
  private readonly hostStates = new Map<string, HostState>();
  private readonly runningTasks = new Set<Promise<void>>();
  private readonly activeLeaseContexts = new Map<
    string,
    { ownerId: string; invalidate: () => void; cancel: () => void; release: () => Promise<void> }
  >();
  private active = 0;
  private activeDiscovery = 0;
  private tickBusy = false;

  constructor(
    private readonly repository: HostRepository,
    private readonly service: SnmpService,
    private readonly intervalMs: number,
    options: ParallelSnmpPollerOptions = {},
  ) {
    this.concurrency = clamp(Math.floor(options.concurrency ?? 4), 1, 8);
    this.trafficIntervalMs = clamp(Math.floor(options.trafficIntervalMs ?? intervalMs), 100, 24 * 3_600_000);
    this.auxiliaryIntervalMs = clamp(Math.floor(options.auxiliaryIntervalMs ?? this.trafficIntervalMs), 100, 24 * 3_600_000);
    this.discoveryIntervalMs = clamp(Math.floor(options.discoveryIntervalMs ?? 3_600_000), this.trafficIntervalMs, 24 * 3_600_000);
    this.hostTimeoutMs = clamp(Math.floor(options.hostTimeoutMs ?? 90_000), 10, 600_000);
    this.maxBackoffMs = clamp(Math.floor(options.maxBackoffMs ?? 900_000), 100, 3_600_000);
    const computedErrorBackoff = Math.min(
      15_000,
      Math.max(1_000, Math.round(this.trafficIntervalMs / 12)),
    );
    this.errorBackoffBaseMs = clamp(
      Math.floor(options.errorBackoffBaseMs ?? computedErrorBackoff),
      100,
      this.maxBackoffMs,
    );
    this.maxFailures = clamp(Math.floor(options.maxFailures ?? 3), 1, 20);
    this.jitterRatio = clamp(options.jitterRatio ?? 0.15, 0, 0.5);
    this.priorityHostIds = new Set(options.priorityHostIds ?? []);
    this.hostAllowlist = new Set(options.hostAllowlist ?? []);
    this.hostExcludeIds = new Set(options.hostExcludeIds ?? []);
    this.hostLimiter = options.hostLimiter ?? null;
    this.alwaysPassPollOptions = options.alwaysPassPollOptions === true;
    this.separateDiscovery = options.separateDiscovery !== false;
    this.discoveryConcurrency = clamp(Math.floor(options.discoveryConcurrency ?? 1), 1, this.concurrency);
    this.separateAuxiliary = options.separateAuxiliary !== false;
    this.leaseEnabled = options.leaseEnabled !== false;
    this.leaseTtlMs = clamp(Math.floor(options.leaseTtlMs ?? 60_000), 100, 3_600_000);
    this.leaseRetryMs = clamp(Math.floor(options.leaseRetryMs ?? Math.min(5_000, this.trafficIntervalMs)), 10, 60_000);
    const defaultRenewMs = Math.max(1_000, Math.min(30_000, Math.floor(this.leaseTtlMs / 3)));
    this.leaseRenewIntervalMs = clamp(
      Math.floor(options.leaseRenewIntervalMs ?? defaultRenewMs),
      10,
      60_000,
    );
    this.ownerId = options.ownerId ?? `snmp-poller:${process.pid}:${Math.random().toString(36).slice(2, 10)}`;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.log = options.log;
    this.onHostRun = options.onHostRun;
  }

  start(): void {
    if (this.timer) return;
    void this.pollDue().catch((error) => {
      this.log?.('falha no disparo do poller SNMP paralelo', { error: error instanceof Error ? error.name : 'unknown' });
    });
    const tickMs = clamp(Math.floor(this.trafficIntervalMs / 10), 100, 1_000);
    this.timer = setInterval(() => {
      void this.pollDue().catch((error) => {
        this.log?.('falha no tick do poller SNMP paralelo', { error: error instanceof Error ? error.name : 'unknown' });
      });
    }, tickMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const contexts = [...this.activeLeaseContexts.values()];
    for (const context of contexts) {
      context.invalidate();
      context.cancel();
    }
    await Promise.all(contexts.map((context) => context.release().catch(() => undefined)));
  }

  /** Uma passagem completa (todos os hosts/tarefas elegíveis), respeitando pool/lease. */
  async runOnce(): Promise<void> {
    const now = this.now();
    const hosts = await this.repository.listHosts();
    this.hostsCache = { at: now, hosts };
    this.ensureStates(hosts, now);
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id)!;
      for (const task of TASK_ORDER) {
        if (!this.isTaskEnabled(host, task)) continue;
        state.tasks[task].nextDueAt = now;
        state.tasks[task].plannedDueAt = now;
        state.tasks[task].originAt = now;
      }
    }
    await this.dispatchDue(now, true);
  }

  /** Dispara tarefas vencidas sem bloquear nas que continuam em voo (ticker). */
  async pollDue(now = this.now()): Promise<void> {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      let hosts = this.hostsCache?.hosts;
      if (!hosts || now - this.hostsCache!.at >= this.intervalMs) {
        hosts = await this.repository.listHosts();
        this.hostsCache = { at: now, hosts };
      }
      this.ensureStates(hosts, now);
      await this.dispatchDue(now, true);
    } finally {
      this.tickBusy = false;
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.runningTasks.size > 0) {
      await Promise.race([...this.runningTasks].map((task) => task.catch(() => undefined)));
    }
  }

  snapshot(): { parallelEnabled: boolean; concurrency: number; active: number; hosts: ParallelSnmpPollerHostSnapshot[] } {
    return {
      parallelEnabled: true,
      concurrency: this.concurrency,
      active: this.active,
      hosts: [...this.hostStates.entries()].map(([hostId, state]) => {
        const host = this.hostsCache?.hosts.find((item) => item.id === hostId);
        const latest = this.latestTask(state);
        const tasks = Object.fromEntries(
          TASK_ORDER.map((task) => [task, { ...state.tasks[task] }]),
        ) as Record<SnmpPollTaskKind, SnmpTaskSnapshot>;
        return {
          hostId,
          hostname: host?.hostname ?? hostId,
          nextDueAt: state.tasks.POLL.nextDueAt,
          discoveryDueAt: state.tasks.DISCOVERY.nextDueAt,
          busy: state.busy,
          activeTask: state.activeTask,
          failures: state.tasks.POLL.failures,
          discoveryFailures: state.tasks.DISCOVERY.failures,
          lastOutcome: latest?.outcome ?? null,
          lastTask: latest?.task ?? null,
          lastDurationMs: latest?.durationMs ?? null,
          lastRunAt: latest?.lastRunAt ?? null,
          tasks,
        };
      }),
    };
  }

  private latestTask(state: HostState): { task: SnmpPollTaskKind; outcome: SnmpTaskOutcome | null; durationMs: number | null; lastRunAt: number | null } | null {
    let best: { task: SnmpPollTaskKind; outcome: SnmpTaskOutcome | null; durationMs: number | null; lastRunAt: number | null } | null = null;
    for (const task of TASK_ORDER) {
      const candidate = state.tasks[task];
      if (candidate.lastRunAt === null) continue;
      if (!best || candidate.lastRunAt > (best.lastRunAt ?? -1)) {
        best = { task, outcome: candidate.lastOutcome, durationMs: candidate.lastDurationMs, lastRunAt: candidate.lastRunAt };
      }
    }
    return best;
  }

  private isEligible(host: HostRecord): boolean {
    if (this.hostAllowlist.size > 0 && !this.hostAllowlist.has(host.id)) return false;
    if (this.hostExcludeIds.has(host.id)) return false;
    return host.snmpEnabled && Boolean(host.snmp?.credentialConfigured);
  }

  private isTaskEnabled(host: HostRecord, task: SnmpPollTaskKind): boolean {
    if (!this.isEligible(host)) return false;
    if (task === 'POLL') return true;
    if (task === 'DISCOVERY') return this.separateDiscovery;
    if (!this.separateAuxiliary) return false;
    if (task === 'BGP') return host.bgpMonitoringEnabled === true;
    return true;
  }

  private ensureStates(hosts: readonly HostRecord[], now: number): void {
    const present = new Set(hosts.map((host) => host.id));
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      if (this.hostStates.has(host.id)) continue;
      const lastDiscoveryAt = host.lastDiscoveryAt ? Date.parse(host.lastDiscoveryAt) : Number.NaN;
      const taskState = (task: SnmpPollTaskKind): TaskState => {
        const interval = this.baseIntervalMs(task);
        if (
          task === 'DISCOVERY' &&
          this.separateDiscovery &&
          Number.isFinite(lastDiscoveryAt) &&
          now - lastDiscoveryAt < this.discoveryIntervalMs
        ) {
          const planned = lastDiscoveryAt + this.discoveryIntervalMs;
          return emptyTaskState(planned, planned, lastDiscoveryAt);
        }
        // Fase inicial determinística: espalha os hosts/tarefas no intervalo,
        // eliminando a rajada de startup e mantendo a grade ancorada no slot.
        const planned = now + deterministicPhaseMs(`${host.id}:${task}`, interval);
        return emptyTaskState(planned, planned, now);
      };
      this.hostStates.set(host.id, {
        busy: false,
        activeTask: null,
        tasks: {
          POLL: taskState('POLL'),
          DISCOVERY: taskState('DISCOVERY'),
          OPTICAL: taskState('OPTICAL'),
          MPLS: taskState('MPLS'),
          PPP: taskState('PPP'),
          BGP: taskState('BGP'),
        },
      });
    }
    for (const id of [...this.hostStates.keys()]) {
      if (!present.has(id)) this.hostStates.delete(id);
    }
  }

  private jitterOffset(intervalMs: number): number {
    return Math.round((this.random() * 2 - 1) * this.jitterRatio * intervalMs);
  }

  private baseIntervalMs(task: SnmpPollTaskKind): number {
    if (task === 'POLL') return this.trafficIntervalMs;
    if (task === 'DISCOVERY') return this.discoveryIntervalMs;
    return this.auxiliaryIntervalMs;
  }

  private backoffMs(_task: SnmpPollTaskKind, failures: number): number {
    const exponent = Math.max(0, Math.min(failures - 1, this.maxFailures + 2));
    return Math.min(this.maxBackoffMs, this.errorBackoffBaseMs * 2 ** exponent);
  }

  private pickDue(
    now: number,
    discoverySlotAvailable: boolean,
  ): { host: HostRecord; state: HostState; task: SnmpPollTaskKind } | null {
    const hosts = this.hostsCache?.hosts ?? [];
    const candidates: Array<{ host: HostRecord; state: HostState; task: SnmpPollTaskKind; dueAt: number }> = [];
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id);
      if (!state || state.busy) continue;
      const feasible = TASK_ORDER.filter((task) => {
        if (!this.isTaskEnabled(host, task)) return false;
        if (task === 'DISCOVERY' && !discoverySlotAvailable) return false;
        return state.tasks[task].nextDueAt <= now;
      });
      if (!feasible.length) continue;
      let task = feasible[0]!;
      if (host.interfaces.length === 0 && feasible.includes('DISCOVERY')) task = 'DISCOVERY';
      candidates.push({ host, state, task, dueAt: state.tasks[task].nextDueAt });
    }
    if (!candidates.length) return null;
    candidates.sort((left, right) => {
      const priorityLeft = this.priorityHostIds.has(left.host.id) ? 0 : 1;
      const priorityRight = this.priorityHostIds.has(right.host.id) ? 0 : 1;
      if (priorityLeft !== priorityRight) return priorityLeft - priorityRight;
      const rank = TASK_RANK[left.task] - TASK_RANK[right.task];
      if (rank !== 0) return rank;
      if (left.dueAt !== right.dueAt) return left.dueAt - right.dueAt;
      return left.host.hostname.localeCompare(right.host.hostname);
    });
    const best = candidates[0]!;
    return { host: best.host, state: best.state, task: best.task };
  }

  private async dispatchDue(now: number, waitForAll: boolean): Promise<void> {
    const launch = (): void => {
      while (this.active < this.concurrency) {
        if (this.hostLimiter && !this.hostLimiter.hasCapacity()) break;
        const candidate = this.pickDue(now, this.activeDiscovery < this.discoveryConcurrency);
        if (!candidate) break;
        if (!this.launchHost(candidate.host, candidate.state, candidate.task)) break;
      }
    };
    launch();
    if (!waitForAll) return;
    while (this.runningTasks.size > 0 || (this.hostLimiter && !this.hostLimiter.hasCapacity())) {
      if (this.runningTasks.size > 0) {
        await Promise.race([...this.runningTasks].map((task) => task.catch(() => undefined)));
      } else if (this.hostLimiter) {
        await this.hostLimiter.waitForCapacity();
      }
      launch();
    }
  }

  private launchHost(host: HostRecord, state: HostState, taskKind: SnmpPollTaskKind): boolean {
    const releaseSlot = this.hostLimiter?.tryAcquire() ?? null;
    if (this.hostLimiter && !releaseSlot) return false;
    state.busy = true;
    state.activeTask = taskKind;
    this.active += 1;
    if (taskKind === 'DISCOVERY') this.activeDiscovery += 1;
    const taskPromise = this.runHostTask(host, state, taskKind).finally(() => {
      this.active -= 1;
      if (taskKind === 'DISCOVERY') this.activeDiscovery -= 1;
      if (state.activeTask === taskKind) state.activeTask = null;
      this.runningTasks.delete(taskPromise);
      releaseSlot?.();
    });
    this.runningTasks.add(taskPromise);
    void taskPromise.catch(() => undefined);
    return true;
  }

  private async runHostTask(host: HostRecord, state: HostState, taskKind: SnmpPollTaskKind): Promise<void> {
    const taskState = state.tasks[taskKind];
    const startedAt = this.now();
    const delayMs = Math.max(0, startedAt - taskState.nextDueAt);
    let leaseHeld = false;
    let leaseValid = !this.leaseEnabled;
    let leaseOwnerId: string | null = null;
    let leaseHeartbeat: NodeJS.Timeout | undefined;
    let renewInFlight = false;
    let leaseLostLogged = false;

    const cancelActiveSnmp = (): void => {
      try {
        if (typeof this.service.cancelHost === 'function') this.service.cancelHost(host);
      } catch {
        // Cancelamento é best-effort; o fence de persistência continua bloqueando.
      }
    };

    const markLeaseLost = (reason: string): void => {
      if (!leaseHeld || !leaseValid) return;
      leaseValid = false;
      if (!leaseLostLogged) {
        leaseLostLogged = true;
        this.log?.('lease SNMP perdido; cancelando coleta do host', {
          hostId: host.id,
          task: taskKind,
          reason,
        });
      }
      cancelActiveSnmp();
    };

    const renewLease = async (): Promise<boolean> => {
      if (!leaseOwnerId || !leaseHeld || !leaseValid) return false;
      try {
        const ok = await this.repository.renewSnmpHostLease(host.id, leaseOwnerId, this.leaseTtlMs);
        if (!ok) markLeaseLost('renew-rejected');
        return ok;
      } catch (error) {
        this.log?.('falha ao renovar lease SNMP', {
          hostId: host.id,
          task: taskKind,
          error: error instanceof Error ? error.name : 'unknown',
        });
        markLeaseLost('renew-error');
        return false;
      }
    };

    const releaseLease = async (): Promise<void> => {
      if (leaseHeartbeat) {
        clearInterval(leaseHeartbeat);
        leaseHeartbeat = undefined;
      }
      if (!leaseHeld || !leaseOwnerId) return;
      leaseHeld = false;
      leaseValid = false;
      const owner = leaseOwnerId;
      if (this.activeLeaseContexts.get(host.id)?.ownerId === owner) {
        this.activeLeaseContexts.delete(host.id);
      }
      try {
        await this.repository.releaseSnmpHostLease(host.id, owner);
      } catch (error) {
        this.log?.('falha ao liberar lease SNMP', {
          hostId: host.id,
          task: taskKind,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    };

    if (this.leaseEnabled) {
      // Dono único por tarefa: um poll antigo que termina depois do timeout
      // nunca libera o lease de uma tarefa nova do mesmo processo.
      leaseOwnerId = `${this.ownerId}:${taskKind}:${++this.leaseSequence}`;
      let acquired = false;
      try {
        acquired = await this.repository.acquireSnmpHostLease(host.id, leaseOwnerId, this.leaseTtlMs);
      } catch (error) {
        this.log?.('falha ao adquirir lease SNMP', { hostId: host.id, task: taskKind, error: error instanceof Error ? error.name : 'unknown' });
        acquired = false;
      }
      if (!acquired) {
        const now = this.now();
        state.busy = false;
        taskState.nextDueAt = now + this.leaseRetryMs;
        taskState.lastRunAt = now;
        taskState.lastDurationMs = Math.max(0, now - startedAt);
        taskState.lastDelayMs = delayMs;
        taskState.lastOutcome = 'SKIPPED';
        this.emitMetric(host, taskState, taskKind, startedAt, taskState.lastDurationMs, delayMs, 'SKIPPED');
        return;
      }
      leaseHeld = true;
      leaseValid = true;
      this.activeLeaseContexts.set(host.id, {
        ownerId: leaseOwnerId,
        invalidate: () => {
          leaseValid = false;
        },
        cancel: cancelActiveSnmp,
        release: async () => {
          await releaseLease();
        },
      });
      leaseHeartbeat = setInterval(() => {
        if (!leaseValid || renewInFlight) return;
        renewInFlight = true;
        void renewLease().finally(() => {
          renewInFlight = false;
        });
      }, this.leaseRenewIntervalMs);
      leaseHeartbeat.unref?.();
    }

    const leaseGuard: SnmpLeaseGuard | undefined = this.leaseEnabled
      ? {
          assertHeld: async () => {
            if (!leaseValid || !leaseHeld) throw new SnmpLeaseLostError();
            const ok = await renewLease();
            if (!ok) throw new SnmpLeaseLostError();
          },
        }
      : undefined;
    const options = {
      ...(taskKind === 'POLL' && this.separateDiscovery ? { skipInterfaceDiscovery: true } : {}),
      ...(taskKind === 'POLL' && this.separateAuxiliary ? { skipAuxiliary: true } : {}),
      ...(leaseGuard ? { leaseGuard } : {}),
    };
    const hasPollOptions = this.alwaysPassPollOptions || Object.keys(options).length > 0;
    const raw: Promise<void> =
      taskKind === 'POLL'
        ? Promise.resolve()
            .then(() => (hasPollOptions ? this.service.pollHost(host, options) : this.service.pollHost(host)))
            .then(() => undefined)
        : taskKind === 'DISCOVERY'
          ? Promise.resolve()
              .then(() => this.service.discoverAndPersistInterfaces(host, leaseGuard ? { leaseGuard } : {}))
              .then(() => undefined)
          : Promise.resolve()
              .then(() => this.service.pollAuxiliaryTask(host, taskKind, leaseGuard ? { leaseGuard } : {}))
              .then(() => undefined);
    const settled = raw.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let rawSettled = false;
    let hardReleaseTimer: NodeJS.Timeout | undefined;
    void settled.then(() => {
      rawSettled = true;
      if (hardReleaseTimer) clearTimeout(hardReleaseTimer);
      state.busy = false;
    });
    let timeoutHandle: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ timedOut: true }>((resolve) => {
      timeoutHandle = setTimeout(() => resolve({ timedOut: true }), this.hostTimeoutMs);
      timeoutHandle.unref?.();
    });
    const outcome = await Promise.race([settled, timeout]);
    if (timeoutHandle) clearTimeout(timeoutHandle);
    const finishedAt = this.now();
    const durationMs = Math.max(0, finishedAt - startedAt);
    taskState.lastRunAt = finishedAt;
    taskState.lastDurationMs = durationMs;
    taskState.lastDelayMs = delayMs;

    if ('timedOut' in outcome) {
      let leaseStillOwned = !this.leaseEnabled;
      if (this.leaseEnabled && leaseHeld && leaseValid && leaseOwnerId) {
        try {
          leaseStillOwned = await this.repository.renewSnmpHostLease(host.id, leaseOwnerId, this.leaseTtlMs);
        } catch {
          leaseStillOwned = false;
        }
      }
      // Invalida o fence antes de cancelar: o poll bruto que ainda está
      // terminando não pode mais persistir nada; libera o lease para recuperação.
      leaseValid = false;
      cancelActiveSnmp();
      await releaseLease();
      taskState.lastOutcome = 'TIMEOUT';
      taskState.failures += 1;
      taskState.nextDueAt = finishedAt + this.backoffMs(taskKind, taskState.failures);
      // Se a operação bruta ignorar o cancelamento, libera o host após uma
      // carência (o fence já está inválido e nada poderá ser persistido).
      const graceMs = Math.max(1_000, Math.min(10_000, this.hostTimeoutMs));
      hardReleaseTimer = setTimeout(() => {
        if (rawSettled) return;
        cancelActiveSnmp();
        state.busy = false;
        this.log?.('operação SNMP bruta não encerrou após o timeout; host liberado com fence invalidado', {
          hostId: host.id,
          task: taskKind,
          graceMs,
        });
      }, graceMs);
      hardReleaseTimer.unref?.();
      this.log?.('timeout de coleta SNMP por host', { hostId: host.id, task: taskKind, durationMs, timeoutMs: this.hostTimeoutMs });
      if (taskKind === 'POLL' && leaseStillOwned) {
        await this.recordSourceHealth(host, { state: 'TIMEOUT', message: `Timeout de polling SNMP (${this.hostTimeoutMs} ms)` });
      }
      this.emitMetric(host, taskState, taskKind, startedAt, durationMs, delayMs, 'TIMEOUT');
      return;
    }

    try {
      if (outcome.ok) {
        taskState.lastOutcome = 'OK';
        taskState.failures = 0;
        const interval = this.baseIntervalMs(taskKind);
        const guard = Math.min(1_000, Math.max(0, Math.floor(interval / 10)));
        let nextSlot = taskState.plannedDueAt + interval;
        // Descarta slots perdidos (ciclo lento/ocupado) sem rajada de recuperação.
        while (nextSlot <= finishedAt + guard) nextSlot += interval;
        taskState.plannedDueAt = nextSlot;
        taskState.nextDueAt = Math.max(finishedAt + 1, nextSlot + this.jitterOffset(interval));
        if (durationMs > interval) {
          this.log?.('ciclo SNMP lento', { hostId: host.id, task: taskKind, durationMs, intervalMs: interval });
        }
        this.emitMetric(host, taskState, taskKind, startedAt, durationMs, delayMs, 'OK');
        return;
      }
      taskState.lastOutcome = 'ERROR';
      taskState.failures += 1;
      taskState.nextDueAt = finishedAt + this.backoffMs(taskKind, taskState.failures);
      const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
      if (taskKind === 'POLL' && (leaseValid || !this.leaseEnabled)) {
        await this.recordSourceHealth(host, {
          state: message.toLowerCase().includes('timeout') ? 'TIMEOUT' : 'FAILED',
          message,
        });
      }
      this.log?.('falha de coleta SNMP por host', { hostId: host.id, task: taskKind, failures: taskState.failures });
      this.emitMetric(host, taskState, taskKind, startedAt, durationMs, delayMs, 'ERROR');
    } finally {
      await releaseLease();
    }
  }

  private emitMetric(
    host: HostRecord,
    taskState: TaskState,
    task: SnmpPollTaskKind,
    startedAt: number,
    durationMs: number,
    delayMs: number,
    outcome: SnmpTaskOutcome,
  ): void {
    this.onHostRun?.({
      hostId: host.id,
      hostname: host.hostname,
      task,
      startedAt,
      durationMs,
      delayMs,
      outcome,
      failures: taskState.failures,
    });
  }

  private async recordSourceHealth(host: HostRecord, input: { state: 'TIMEOUT' | 'FAILED'; message: string }): Promise<void> {
    const result: ConnectionTestResult = {
      source: 'SNMP',
      state: input.state,
      message: input.message,
      checkedAt: new Date().toISOString(),
    };
    await this.repository.updateSourceHealth(host.id, result).catch(() => undefined);
  }
}
