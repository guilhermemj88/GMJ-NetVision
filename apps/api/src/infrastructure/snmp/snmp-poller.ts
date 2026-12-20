import type { ConnectionTestResult, HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpService } from './snmp-service';
import { ParallelSnmpPoller } from './snmp-parallel-poller';
import type { HostSlotLimiter } from './snmp-host-limiter';

export interface SnmpPollerOptions {
  /** Feature flag SNMP_POLL_PARALLEL_ENABLED; ausente/false preserva a varredura sequencial original. */
  parallelEnabled?: boolean;
  concurrency?: number;
  hostTimeoutMs?: number;
  maxBackoffMs?: number;
  maxFailures?: number;
  jitterRatio?: number;
  priorityHostIds?: readonly string[];
  /** Hosts reservados ao ParallelSnmpPoller (piloto); o poller sequencial os ignora. */
  hostExcludeIds?: readonly string[];
  /** Com o modo paralelo ligado, a descoberta IF-MIB horária roda como tarefa própria, fora do poll de contadores. */
  separateDiscovery?: boolean;
  discoveryIntervalMs?: number;
  discoveryConcurrency?: number;
  /** Lease PostgreSQL por host no caminho legado (default: habilitado se o repositório suportar). */
  leaseEnabled?: boolean;
  leaseTtlMs?: number;
  leaseRetryMs?: number;
  ownerId?: string;
  /** Limite global de workers compartilhado com o ParallelSnmpPoller. */
  hostLimiter?: HostSlotLimiter;
  now?: () => number;
  random?: () => number;
  log?: (message: string, meta: Record<string, unknown>) => void;
  onHostRun?: (metric: SnmpHostRunMetric) => void;
}

export interface SnmpHostRunMetric {
  hostId: string;
  hostname: string;
  task: 'POLL' | 'DISCOVERY';
  startedAt: number;
  plannedDueAt: number;
  dueAt: number;
  durationMs: number;
  delayMs: number;
  queueDelayMs: number;
  governorWaitMs: number;
  collectionMs: number;
  observedIntervalMs: number | null;
  outcome: 'OK' | 'ERROR' | 'TIMEOUT';
  failures: number;
}

export interface SnmpPollerHostSnapshot {
  hostId: string;
  hostname: string;
  nextDueAt: number;
  discoveryDueAt: number;
  busy: boolean;
  failures: number;
  discoveryFailures: number;
  lastOutcome: SnmpHostRunMetric['outcome'] | null;
  lastTask: SnmpHostRunMetric['task'] | null;
  lastDurationMs: number | null;
  lastRunAt: number | null;
}

interface HostState {
  nextDueAt: number;
  discoveryDueAt: number;
  busy: boolean;
  failures: number;
  discoveryFailures: number;
  lastOutcome: SnmpHostRunMetric['outcome'] | null;
  lastTask: SnmpHostRunMetric['task'] | null;
  lastDurationMs: number | null;
  lastRunAt: number | null;
}

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_HOST_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_BACKOFF_MS = 900_000;
const DEFAULT_MAX_FAILURES = 3;
const DEFAULT_JITTER_RATIO = 0.01;
const MAX_RESIDUAL_JITTER_RATIO = 0.05;
const DEFAULT_DISCOVERY_INTERVAL_MS = 3_600_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class SnmpPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly parallelEnabled: boolean;
  private readonly concurrency: number;
  private readonly hostTimeoutMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxFailures: number;
  private readonly jitterRatio: number;
  private readonly priorityHostIds: Set<string>;
  private readonly hostExcludeIds: Set<string>;
  private readonly separateDiscovery: boolean;
  private readonly discoveryIntervalMs: number;
  private readonly discoveryConcurrency: number;
  private readonly leaseEnabled: boolean;
  private readonly leaseTtlMs: number | undefined;
  private readonly leaseRetryMs: number | undefined;
  private readonly ownerId: string | undefined;
  private readonly hostLimiter: HostSlotLimiter | undefined;
  private scheduler: ParallelSnmpPoller | null = null;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: SnmpPollerOptions['log'];
  private readonly onHostRun: SnmpPollerOptions['onHostRun'];
  private hostsCache: { at: number; hosts: HostRecord[] } | null = null;
  private readonly hostStates = new Map<string, HostState>();
  private readonly runningTasks = new Set<Promise<void>>();
  private active = 0;
  private activeDiscovery = 0;
  private tickBusy = false;

  constructor(
    private readonly repository: HostRepository,
    private readonly service: SnmpService,
    private readonly intervalMs: number,
    options: SnmpPollerOptions = {},
  ) {
    this.parallelEnabled = options.parallelEnabled === true;
    this.concurrency = clamp(Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY), 1, 8);
    this.hostTimeoutMs = clamp(Math.floor(options.hostTimeoutMs ?? DEFAULT_HOST_TIMEOUT_MS), 10, 600_000);
    this.maxBackoffMs = clamp(Math.floor(options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS), this.intervalMs, 3_600_000);
    this.maxFailures = clamp(Math.floor(options.maxFailures ?? DEFAULT_MAX_FAILURES), 1, 20);
    this.jitterRatio = clamp(options.jitterRatio ?? DEFAULT_JITTER_RATIO, 0, MAX_RESIDUAL_JITTER_RATIO);
    this.priorityHostIds = new Set(options.priorityHostIds ?? []);
    this.hostExcludeIds = new Set(options.hostExcludeIds ?? []);
    this.separateDiscovery = options.separateDiscovery !== false;
    this.discoveryIntervalMs = clamp(
      Math.floor(options.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS),
      this.intervalMs,
      24 * 3_600_000,
    );
    this.discoveryConcurrency = clamp(Math.floor(options.discoveryConcurrency ?? 1), 1, this.concurrency);
    this.leaseEnabled =
      options.leaseEnabled ??
      typeof (repository as unknown as { acquireSnmpHostLease?: unknown }).acquireSnmpHostLease === 'function';
    this.leaseTtlMs = options.leaseTtlMs;
    this.leaseRetryMs = options.leaseRetryMs;
    this.ownerId = options.ownerId;
    this.hostLimiter = options.hostLimiter;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.log = options.log;
    this.onHostRun = options.onHostRun;
  }

  private getScheduler(): ParallelSnmpPoller {
    if (this.scheduler) return this.scheduler;
    const onHostRun = this.onHostRun
      ? (metric: {
          hostId: string;
          hostname: string;
          task: 'POLL' | 'DISCOVERY' | 'OPTICAL' | 'MPLS' | 'PPP' | 'BGP';
          startedAt: number;
          plannedDueAt: number;
          dueAt: number;
          durationMs: number;
          delayMs: number;
          queueDelayMs: number;
          governorWaitMs: number;
          collectionMs: number;
          observedIntervalMs: number | null;
          outcome: 'OK' | 'ERROR' | 'TIMEOUT' | 'SKIPPED';
          failures: number;
        }) => {
          if (metric.task === 'OPTICAL' || metric.task === 'MPLS' || metric.task === 'PPP' || metric.task === 'BGP') {
            return;
          }
          this.onHostRun?.({
            hostId: metric.hostId,
            hostname: metric.hostname,
            task: metric.task,
            startedAt: metric.startedAt,
            plannedDueAt: metric.plannedDueAt,
            dueAt: metric.dueAt,
            durationMs: metric.durationMs,
            delayMs: metric.delayMs,
            queueDelayMs: metric.queueDelayMs,
            governorWaitMs: metric.governorWaitMs,
            collectionMs: metric.collectionMs,
            observedIntervalMs: metric.observedIntervalMs,
            outcome: metric.outcome === 'SKIPPED' ? 'ERROR' : metric.outcome,
            failures: metric.failures,
          });
        }
      : undefined;
    this.scheduler = new ParallelSnmpPoller(
      this.repository,
      this.service,
      this.intervalMs,
      {
        // O caminho legado mantém um único worker (varredura sequencial) e não
        // separa tarefas auxiliares; a cadência é individual por host.
        concurrency: this.parallelEnabled ? this.concurrency : 1,
        trafficIntervalMs: this.intervalMs,
        auxiliaryIntervalMs: this.intervalMs,
        discoveryIntervalMs: this.discoveryIntervalMs,
        hostTimeoutMs: this.hostTimeoutMs,
        maxBackoffMs: this.maxBackoffMs,
        maxFailures: this.maxFailures,
        jitterRatio: this.jitterRatio,
        priorityHostIds: [...this.priorityHostIds],
        hostExcludeIds: [...this.hostExcludeIds],
        ...(this.hostLimiter ? { hostLimiter: this.hostLimiter } : {}),
        separateDiscovery: this.parallelEnabled && this.separateDiscovery,
        discoveryConcurrency: this.discoveryConcurrency,
        separateAuxiliary: false,
        leaseEnabled: this.leaseEnabled,
        ...(this.leaseTtlMs !== undefined ? { leaseTtlMs: this.leaseTtlMs } : {}),
        ...(this.leaseRetryMs !== undefined ? { leaseRetryMs: this.leaseRetryMs } : {}),
        ...(this.ownerId ? { ownerId: this.ownerId } : {}),
        alwaysPassPollOptions: this.parallelEnabled,
        now: this.now,
        random: this.random,
        ...(this.log ? { log: this.log } : {}),
        ...(onHostRun ? { onHostRun } : {}),
      },
    );
    return this.scheduler;
  }

  start(): void {
    this.getScheduler().start();
  }

  async stop(): Promise<void> {
    await this.scheduler?.stop();
  }

  /**
   * Compatibilidade: sempre usa o agendador por host (cadência explícita,
   * timeout, lease, backoff e proteção contra sobreposição). No modo legado a
   * concorrência é 1 e as tarefas auxiliares continuam inline no poll.
   */
  async runOnce(): Promise<void> {
    await this.getScheduler().runOnce();
  }

  /** Dispara os hosts cujo prazo venceu sem esperar os que continuam em voo (usado pelo ticker). */
  async pollDue(now = this.now()): Promise<void> {
    await this.getScheduler().pollDue(now);
  }

  async waitForIdle(): Promise<void> {
    await this.scheduler?.waitForIdle();
  }

  snapshot(): { parallelEnabled: boolean; concurrency: number; active: number; hosts: SnmpPollerHostSnapshot[] } {
    const inner = this.scheduler?.snapshot();
    return {
      parallelEnabled: this.parallelEnabled,
      concurrency: inner?.concurrency ?? (this.parallelEnabled ? this.concurrency : 1),
      active: inner?.active ?? 0,
      hosts: (inner?.hosts ?? []).map((host) => ({
        hostId: host.hostId,
        hostname: host.hostname,
        nextDueAt: host.tasks.POLL.nextDueAt,
        discoveryDueAt: host.tasks.DISCOVERY.nextDueAt,
        busy: host.busy,
        failures: host.failures,
        discoveryFailures: host.discoveryFailures,
        lastOutcome:
          host.lastOutcome === 'SKIPPED' ? 'ERROR' : (host.lastOutcome as SnmpHostRunMetric['outcome'] | null),
        lastTask:
          host.lastTask === 'DISCOVERY' || host.lastTask === 'POLL'
            ? host.lastTask
            : host.lastTask === null
              ? null
              : 'POLL',
        lastDurationMs: host.lastDurationMs,
        lastRunAt: host.lastRunAt,
      })),
    };
  }

  private async runLegacyOnce(): Promise<void> {
    // A varredura completa pode levar mais que o intervalo configurado.
    // Nunca permita ciclos sobrepostos: eles multiplicam consultas ao banco
    // e requisições SNMP e acabam bloqueando a API de inventário.
    if (this.running) return;
    this.running = true;

    try {
      const hosts = await this.repository.listHosts();
      for (const host of hosts) {
        if (!host.snmpEnabled || !host.snmp?.credentialConfigured) continue;
        if (this.hostExcludeIds.has(host.id)) continue;
        try {
          await this.service.pollHost(host);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const result: ConnectionTestResult = {
            source: 'SNMP',
            state: message.toLowerCase().includes('timeout') ? 'TIMEOUT' : 'FAILED',
            message,
            checkedAt: new Date().toISOString(),
          };
          await this.repository.updateSourceHealth(host.id, result);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private isEligible(host: HostRecord): boolean {
    if (this.hostExcludeIds.has(host.id)) return false;
    return host.snmpEnabled && Boolean(host.snmp?.credentialConfigured);
  }

  private ensureStates(hosts: readonly HostRecord[], now: number): void {
    const present = new Set(hosts.map((host) => host.id));
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      if (!this.hostStates.has(host.id)) {
        const lastDiscoveryAt = host.lastDiscoveryAt ? Date.parse(host.lastDiscoveryAt) : Number.NaN;
        this.hostStates.set(host.id, {
          nextDueAt: now,
          discoveryDueAt: this.separateDiscovery && Number.isFinite(lastDiscoveryAt) && now - lastDiscoveryAt < this.discoveryIntervalMs
            ? lastDiscoveryAt + this.discoveryIntervalMs
            : now,
          busy: false,
          failures: 0,
          discoveryFailures: 0,
          lastOutcome: null,
          lastTask: null,
          lastDurationMs: null,
          lastRunAt: null,
        });
      }
    }
    for (const id of [...this.hostStates.keys()]) {
      if (!present.has(id)) this.hostStates.delete(id);
    }
  }

  private jittered(baseMs: number, allowNegative = true): number {
    const span = this.jitterRatio * baseMs;
    const offset = allowNegative ? (this.random() * 2 - 1) * span : this.random() * span;
    return Math.max(1, Math.round(baseMs + offset));
  }

  private backoffMs(failures: number): number {
    const exponent = Math.max(0, Math.min(failures - 1, this.maxFailures + 2));
    return Math.min(this.maxBackoffMs, this.intervalMs * 2 ** exponent);
  }

  private pickDueHost(now: number, discoverySlotAvailable: boolean): { host: HostRecord; runDiscovery: boolean } | null {
    const hosts = this.hostsCache?.hosts ?? [];
    const candidates: Array<{ host: HostRecord; runDiscovery: boolean }> = [];
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id);
      if (!state || state.busy) continue;
      const pollDue = state.nextDueAt <= now;
      const discoveryDue = this.separateDiscovery && state.discoveryDueAt <= now;
      if (!pollDue && !discoveryDue) continue;
      if (discoveryDue && !discoverySlotAvailable && !pollDue) continue;
      candidates.push({ host, runDiscovery: discoveryDue && (discoverySlotAvailable || !pollDue) });
    }
    if (candidates.length === 0) return null;
    candidates.sort((left, right) => {
      const priorityLeft = this.priorityHostIds.has(left.host.id) ? 0 : 1;
      const priorityRight = this.priorityHostIds.has(right.host.id) ? 0 : 1;
      if (priorityLeft !== priorityRight) return priorityLeft - priorityRight;
      const leftState = this.hostStates.get(left.host.id)!;
      const rightState = this.hostStates.get(right.host.id)!;
      const leftDue = Math.min(leftState.nextDueAt, leftState.discoveryDueAt);
      const rightDue = Math.min(rightState.nextDueAt, rightState.discoveryDueAt);
      return leftDue - rightDue || left.host.hostname.localeCompare(right.host.hostname);
    });
    return candidates[0] ?? null;
  }

  private async dispatchDue(now: number, waitForAll: boolean): Promise<void> {
    const launch = (): void => {
      while (this.active < this.concurrency) {
        const candidate = this.pickDueHost(now, this.activeDiscovery < this.discoveryConcurrency);
        if (!candidate) break;
        this.launchHost(candidate.host, this.hostStates.get(candidate.host.id)!, candidate.runDiscovery, now);
      }
    };
    launch();
    if (!waitForAll) return;
    while (this.runningTasks.size > 0) {
      await Promise.race([...this.runningTasks].map((task) => task.catch(() => undefined)));
      launch();
    }
  }

  private launchHost(host: HostRecord, state: HostState, runDiscovery: boolean, now: number): void {
    state.busy = true;
    this.active += 1;
    if (runDiscovery) this.activeDiscovery += 1;
    const startedAt = this.now();
    const raw: Promise<void> = runDiscovery
      ? Promise.resolve().then(() => this.service.discoverAndPersistInterfaces(host)).then(() => undefined)
      : Promise.resolve()
          .then(() => this.service.pollHost(host, this.separateDiscovery ? { skipInterfaceDiscovery: true } : {}))
          .then(() => undefined);
    const settled = raw.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    state.busy = true;
    void settled.then(() => {
      state.busy = false;
    });
    let timeoutHandle: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ timedOut: true }>((resolve) => {
      timeoutHandle = setTimeout(() => resolve({ timedOut: true }), this.hostTimeoutMs);
      timeoutHandle.unref?.();
    });
    const task: Promise<void> = (async () => {
      const outcome = await Promise.race([settled, timeout]);
      if (timeoutHandle) clearTimeout(timeoutHandle);
      const finishedAt = this.now();
      const durationMs = Math.max(0, finishedAt - startedAt);
      state.lastRunAt = finishedAt;
      state.lastDurationMs = durationMs;
      state.lastTask = runDiscovery ? 'DISCOVERY' : 'POLL';
      if ('timedOut' in outcome) {
        state.lastOutcome = 'TIMEOUT';
        if (runDiscovery) {
          state.discoveryFailures += 1;
          state.discoveryDueAt = finishedAt + this.backoffMs(state.discoveryFailures);
          state.nextDueAt = finishedAt;
        } else {
          state.failures += 1;
          state.nextDueAt = finishedAt + this.backoffMs(state.failures);
        }
        this.log?.('timeout de coleta SNMP por host', { hostId: host.id, task: state.lastTask, durationMs, timeoutMs: this.hostTimeoutMs });
        await this.recordSourceHealth(host, { state: 'TIMEOUT', message: `Timeout de polling SNMP (${this.hostTimeoutMs} ms)` });
        this.emitMetric(host, state, runDiscovery, startedAt, durationMs, 'TIMEOUT');
        return;
      }
      if (outcome.ok) {
        state.lastOutcome = 'OK';
        if (runDiscovery) {
          state.discoveryFailures = 0;
          state.discoveryDueAt = finishedAt + this.jittered(this.discoveryIntervalMs);
          // Próximo tick coleta contadores imediatamente após a descoberta.
          state.nextDueAt = finishedAt;
        } else {
          state.failures = 0;
          state.nextDueAt = finishedAt + this.jittered(this.intervalMs);
        }
      } else {
        state.lastOutcome = 'ERROR';
        const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
        if (runDiscovery) {
          state.discoveryFailures += 1;
          state.discoveryDueAt = finishedAt + this.backoffMs(state.discoveryFailures);
          state.nextDueAt = finishedAt + (state.failures > 0 ? this.backoffMs(state.failures) : 0);
        } else {
          state.failures += 1;
          state.nextDueAt = finishedAt + this.backoffMs(state.failures);
        }
        await this.recordSourceHealth(host, {
          state: message.toLowerCase().includes('timeout') ? 'TIMEOUT' : 'FAILED',
          message,
        });
        this.log?.('falha de coleta SNMP por host', { hostId: host.id, task: state.lastTask, failures: runDiscovery ? state.discoveryFailures : state.failures });
      }
      if (state.lastOutcome === 'OK' && durationMs > this.intervalMs) {
        this.log?.('ciclo SNMP lento', { hostId: host.id, task: state.lastTask, durationMs, intervalMs: this.intervalMs });
      }
      this.emitMetric(host, state, runDiscovery, startedAt, durationMs, state.lastOutcome);
    })().finally(() => {
      this.active -= 1;
      if (runDiscovery) this.activeDiscovery -= 1;
      this.runningTasks.delete(task);
    });
    this.runningTasks.add(task);
    void task.catch(() => undefined);
  }

  private emitMetric(
    host: HostRecord,
    state: HostState,
    runDiscovery: boolean,
    startedAt: number,
    durationMs: number,
    outcome: SnmpHostRunMetric['outcome'],
  ): void {
    this.onHostRun?.({
      hostId: host.id,
      hostname: host.hostname,
      task: runDiscovery ? 'DISCOVERY' : 'POLL',
      startedAt,
      plannedDueAt: startedAt,
      dueAt: startedAt,
      durationMs,
      delayMs: 0,
      queueDelayMs: 0,
      governorWaitMs: 0,
      collectionMs: durationMs,
      observedIntervalMs: null,
      outcome,
      failures: runDiscovery ? state.discoveryFailures : state.failures,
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
