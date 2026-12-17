import type { ConnectionTestResult, HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpService } from './snmp-service';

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
  durationMs: number;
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
const DEFAULT_JITTER_RATIO = 0.15;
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
    this.jitterRatio = clamp(options.jitterRatio ?? DEFAULT_JITTER_RATIO, 0, 0.5);
    this.priorityHostIds = new Set(options.priorityHostIds ?? []);
    this.hostExcludeIds = new Set(options.hostExcludeIds ?? []);
    this.separateDiscovery = options.separateDiscovery !== false;
    this.discoveryIntervalMs = clamp(
      Math.floor(options.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS),
      this.intervalMs,
      24 * 3_600_000,
    );
    this.discoveryConcurrency = clamp(Math.floor(options.discoveryConcurrency ?? 1), 1, this.concurrency);
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.log = options.log;
    this.onHostRun = options.onHostRun;
  }

  start(): void {
    if (this.timer) return;
    if (!this.parallelEnabled) {
      void this.runLegacyOnce();
      this.timer = setInterval(() => {
        void this.runLegacyOnce();
      }, this.intervalMs);
      this.timer.unref?.();
      return;
    }
    void this.pollDue().catch((error) => {
      this.log?.('falha no disparo do poller SNMP paralelo', { error: error instanceof Error ? error.name : 'unknown' });
    });
    const tickMs = clamp(Math.floor(this.intervalMs / 10), 100, 1_000);
    this.timer = setInterval(() => {
      void this.pollDue().catch((error) => {
        this.log?.('falha no tick do poller SNMP paralelo', { error: error instanceof Error ? error.name : 'unknown' });
      });
    }, tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Compatibilidade: no modo padrão executa a varredura sequencial original.
   * No modo paralelo executa uma passagem completa (todos os hosts elegíveis), respeitando o pool.
   */
  async runOnce(): Promise<void> {
    if (!this.parallelEnabled) return this.runLegacyOnce();
    const now = this.now();
    const hosts = await this.repository.listHosts();
    this.hostsCache = { at: now, hosts };
    this.ensureStates(hosts, now);
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id)!;
      state.nextDueAt = now;
      if (this.separateDiscovery) state.discoveryDueAt = now;
    }
    await this.dispatchDue(now, true);
  }

  /** Dispara os hosts cujo prazo venceu sem esperar os que continuam em voo (usado pelo ticker). */
  async pollDue(now = this.now()): Promise<void> {
    if (!this.parallelEnabled) return this.runLegacyOnce();
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      let hosts = this.hostsCache?.hosts;
      if (!hosts || now - this.hostsCache!.at >= this.intervalMs) {
        hosts = await this.repository.listHosts();
        this.hostsCache = { at: now, hosts };
      }
      this.ensureStates(hosts, now);
      await this.dispatchDue(now, false);
    } finally {
      this.tickBusy = false;
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.runningTasks.size > 0) {
      await Promise.race([...this.runningTasks].map((task) => task.catch(() => undefined)));
    }
  }

  snapshot(): { parallelEnabled: boolean; concurrency: number; active: number; hosts: SnmpPollerHostSnapshot[] } {
    return {
      parallelEnabled: this.parallelEnabled,
      concurrency: this.concurrency,
      active: this.active,
      hosts: [...this.hostStates.entries()].map(([hostId, state]) => ({
        hostId,
        hostname: this.hostsCache?.hosts.find((host) => host.id === hostId)?.hostname ?? hostId,
        nextDueAt: state.nextDueAt,
        discoveryDueAt: state.discoveryDueAt,
        busy: state.busy,
        failures: state.failures,
        discoveryFailures: state.discoveryFailures,
        lastOutcome: state.lastOutcome,
        lastTask: state.lastTask,
        lastDurationMs: state.lastDurationMs,
        lastRunAt: state.lastRunAt,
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
      durationMs,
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
