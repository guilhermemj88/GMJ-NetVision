/**
 * Agendador da coleta seletiva de tráfego por interface.
 *
 * Reutiliza o MESMO governador SNMP global (categoria POLL), o MESMO pool de workers (HostSlotLimiter),
 * a MESMA trava por host (HostBusyLock) e o MESMO lease/fencing do poller paralelo homologado.
 * Cada grupo (host, cadência) tem grade absoluta determinística própria (`phase + k*interval`), com
 * jitter residual determinístico de 1% por slot e descarte de slots perdidos — sem deriva e sem rajadas.
 *
 * Não faz WALK: cada execução chama `SnmpService.pollSelectiveTraffic`, que consulta apenas os OIDs
 * dos contadores das interfaces do grupo, agrupados em GETs.
 */
import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import { MIN_COUNTER_SAMPLE_SECONDS, type SelectivePollResult, type SnmpService } from './snmp-service';
import { SnmpLeaseLostError, type SnmpLeaseGuard } from './snmp-lease';
import type { HostBusyLock, HostSlotLimiter } from './snmp-host-limiter';
import { runWithSnmpWaitMetrics, type SnmpGovernorWaitMetrics } from './snmp-governor';
import {
  DEFAULT_RESIDUAL_JITTER_RATIO,
  MAX_RESIDUAL_JITTER_RATIO,
  nextDeterministicSlot,
  residualJitterMs,
  type SnmpTaskOutcome,
} from './snmp-parallel-poller';
import type { SelectiveCollectionRegistry } from './selective-collection-registry';

export const SELECTIVE_TASK = 'POLL_SELECTIVE' as const;

/**
 * Antecedência com que o poller normal deixa de iniciar tarefas longas (auxiliares) em um host que
 * tem grupo seletivo a vencer, para não segurar a trava do host (e o lease) na hora do grupo vencer.
 */
export const DEFAULT_SELECTIVE_AUX_HOLD_LEAD_MS = 30_000;

export interface SelectiveHostRunMetric {
  hostId: string;
  hostname: string;
  task: typeof SELECTIVE_TASK;
  cadenceSeconds: number;
  interfaces: number;
  startedAt: number;
  /** Slot planejado na grade determinística do grupo (estável entre ciclos e reinícios). */
  plannedDueAt: number;
  /** Instante em que o grupo passou a estar elegível (slot + jitter residual). */
  dueAt: number;
  durationMs: number;
  delayMs: number;
  queueDelayMs: number;
  governorWaitMs: number;
  collectionMs: number;
  observedIntervalMs: number | null;
  outcome: SnmpTaskOutcome;
  failures: number;
  requests: number | null;
  samples: number | null;
  baselines: number | null;
  skipped: number | null;
}

export interface SelectiveSnmpPollerOptions {
  concurrency?: number;
  hostTimeoutMs?: number;
  maxBackoffMs?: number;
  errorBackoffBaseMs?: number;
  maxFailures?: number;
  jitterRatio?: number;
  /** Pool global de workers compartilhado com o poller paralelo. */
  hostLimiter?: HostSlotLimiter;
  /** Trava por host compartilhada com o poller paralelo (POLL x seletivo nunca simultâneos no host). */
  hostLock?: HostBusyLock;
  /** Piloto: quando não vazio, apenas estes hostIds podem ser coletados. */
  hostAllowlist?: readonly string[];
  /** Antecedência (ms) em que tarefas longas normais são adiadas em hosts com grupo seletivo a vencer. */
  auxLeadMs?: number;
  leaseEnabled?: boolean;
  leaseTtlMs?: number;
  leaseRetryMs?: number;
  leaseRenewIntervalMs?: number;
  ownerId?: string;
  now?: () => number;
  log?: (message: string, meta: Record<string, unknown>) => void;
  onHostRun?: (metric: SelectiveHostRunMetric) => void;
}

export interface SelectiveGroupSnapshot {
  cadenceSeconds: number;
  interfaces: number;
  nextDueAt: number;
  plannedDueAt: number;
  slotIndex: number;
  failures: number;
  lastOutcome: SnmpTaskOutcome | null;
  lastDurationMs: number | null;
  lastDelayMs: number | null;
  lastGovernorWaitMs: number | null;
  lastObservedIntervalMs: number | null;
  lastStartedAt: number | null;
  lastRunAt: number | null;
  lastRequests: number | null;
  lastSamples: number | null;
  lastBaselines: number | null;
  lastSkipped: number | null;
}

export interface SelectiveHostSnapshot {
  hostId: string;
  hostname: string;
  busy: boolean;
  activeCadenceSeconds: number | null;
  interfaces: number;
  groups: SelectiveGroupSnapshot[];
}

export interface SelectivePollerSnapshot {
  enabled: true;
  concurrency: number;
  active: number;
  groups: number;
  hosts: SelectiveHostSnapshot[];
}

interface GroupState extends Omit<SelectiveGroupSnapshot, 'interfaces'> {
  interfaceIds: string[];
}

interface HostState {
  busy: boolean;
  activeCadenceSeconds: number | null;
  groups: Map<number, GroupState>;
  planVersion: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export class SelectiveSnmpPoller {
  private timer: NodeJS.Timeout | null = null;
  private readonly concurrency: number;
  private readonly hostTimeoutMs: number;
  private readonly maxBackoffMs: number;
  private readonly errorBackoffBaseMs: number;
  private readonly maxFailures: number;
  private readonly jitterRatio: number;
  private readonly hostLimiter: HostSlotLimiter | null;
  private readonly hostLock: HostBusyLock | null;
  private readonly hostAllowlist: Set<string>;
  private readonly auxLeadMs: number;
  private readonly leaseEnabled: boolean;
  private readonly leaseTtlMs: number;
  private readonly leaseRetryMs: number;
  private readonly leaseRenewIntervalMs: number;
  private readonly ownerId: string;
  private readonly now: () => number;
  private readonly log: SelectiveSnmpPollerOptions['log'];
  private readonly onHostRun: SelectiveSnmpPollerOptions['onHostRun'];
  private leaseSequence = 0;
  private hostsCache: { at: number; hosts: HostRecord[] } | null = null;
  private readonly hostStates = new Map<string, HostState>();
  private readonly runningTasks = new Set<Promise<void>>();
  private readonly activeLeaseContexts = new Map<
    string,
    { ownerId: string; invalidate: () => void; cancel: () => void; release: () => Promise<void> }
  >();
  private active = 0;
  private tickBusy = false;
  private stopped = false;

  constructor(
    private readonly repository: HostRepository,
    private readonly service: SnmpService,
    private readonly registry: SelectiveCollectionRegistry,
    options: SelectiveSnmpPollerOptions = {},
  ) {
    this.concurrency = clamp(Math.floor(options.concurrency ?? 2), 1, 8);
    this.hostTimeoutMs = clamp(Math.floor(options.hostTimeoutMs ?? 60_000), 10, 600_000);
    this.maxBackoffMs = clamp(Math.floor(options.maxBackoffMs ?? 900_000), 100, 3_600_000);
    const computedErrorBackoff = Math.min(15_000, Math.max(1_000, Math.round(60_000 / 12)));
    this.errorBackoffBaseMs = clamp(Math.floor(options.errorBackoffBaseMs ?? computedErrorBackoff), 100, this.maxBackoffMs);
    this.maxFailures = clamp(Math.floor(options.maxFailures ?? 3), 1, 20);
    this.jitterRatio = clamp(options.jitterRatio ?? DEFAULT_RESIDUAL_JITTER_RATIO, 0, MAX_RESIDUAL_JITTER_RATIO);
    this.hostLimiter = options.hostLimiter ?? null;
    this.hostLock = options.hostLock ?? null;
    this.hostAllowlist = new Set(options.hostAllowlist ?? []);
    this.auxLeadMs = clamp(
      Math.floor(options.auxLeadMs ?? DEFAULT_SELECTIVE_AUX_HOLD_LEAD_MS),
      0,
      600_000,
    );
    this.leaseEnabled = options.leaseEnabled !== false;
    this.leaseTtlMs = clamp(Math.floor(options.leaseTtlMs ?? 60_000), 100, 3_600_000);
    this.leaseRetryMs = clamp(Math.floor(options.leaseRetryMs ?? 5_000), 10, 60_000);
    const defaultRenewMs = Math.max(1_000, Math.min(30_000, Math.floor(this.leaseTtlMs / 3)));
    this.leaseRenewIntervalMs = clamp(Math.floor(options.leaseRenewIntervalMs ?? defaultRenewMs), 10, 60_000);
    this.ownerId = options.ownerId ?? `snmp-selective:${process.pid}:${Math.random().toString(36).slice(2, 10)}`;
    this.now = options.now ?? Date.now;
    this.log = options.log;
    this.onHostRun = options.onHostRun;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.pollDue().catch((error) => {
      this.log?.('falha no disparo do poller seletivo SNMP', { error: error instanceof Error ? error.name : 'unknown' });
    });
    this.timer = setInterval(() => {
      void this.pollDue().catch((error) => {
        this.log?.('falha no tick do poller seletivo SNMP', { error: error instanceof Error ? error.name : 'unknown' });
      });
    }, 1_000);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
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

  /** Uma passagem: carrega plano/hosts, marca todos os grupos como vencidos e executa até esvaziar. */
  async runOnce(): Promise<void> {
    await this.registry.refresh();
    const now = this.now();
    const hosts = await this.repository.listHosts();
    this.hostsCache = { at: now, hosts };
    this.reconcile(hosts, now);
    for (const state of this.hostStates.values()) {
      if (state.busy) continue;
      for (const group of state.groups.values()) {
        group.nextDueAt = now;
        group.plannedDueAt = now;
        group.slotIndex = 0;
      }
    }
    await this.dispatchDue(now, true);
  }

  async pollDue(now = this.now()): Promise<void> {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      await this.registry.refreshIfDue(now);
      const version = this.registry.getVersion();
      let hosts = this.hostsCache?.hosts ?? null;
      if (!hosts || !this.hostsCache || now - this.hostsCache.at >= 60_000 || this.needsHostReload(version)) {
        hosts = await this.repository.listHosts();
        this.hostsCache = { at: now, hosts };
      }
      this.reconcile(hosts, now);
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

  snapshot(): SelectivePollerSnapshot {
    let groups = 0;
    const hosts: SelectiveHostSnapshot[] = [...this.hostStates.entries()].map(([hostId, state]) => {
      const host = this.hostsCache?.hosts.find((item) => item.id === hostId);
      const groupList = [...state.groups.values()].map((group) => {
        groups += 1;
        const { interfaceIds, ...rest } = group;
        return { ...rest, interfaces: interfaceIds.length };
      });
      return {
        hostId,
        hostname: host?.hostname ?? hostId,
        busy: state.busy,
        activeCadenceSeconds: state.activeCadenceSeconds,
        interfaces: groupList.reduce((total, group) => total + group.interfaces, 0),
        groups: groupList,
      };
    });
    return { enabled: true, concurrency: this.concurrency, active: this.active, groups, hosts };
  }

  /**
   * Demanda imediata de prioridade para o poller normal: quantas vagas do pool global devem ficar
   * livres, quais hosts têm grupo seletivo vencido (o poller normal não inicia nenhuma tarefa neles)
   * e quais têm grupo a vencer dentro de `auxLeadMs` (não inicia tarefa longa/auxiliar neles, para
   * não segurar a trava do host e o lease na hora do grupo vencer). Sem isso, a fila de tarefas
   * auxiliares (que esperam token AUX do governador segurando o worker) ocupa os 4 slots por
   * minutos e mata de fome a coleta seletiva.
   */
  higherPriorityDemand(now = this.now()): { slots: number; hostIds: Set<string>; auxHoldHostIds: Set<string> } {
    const hostIds = new Set<string>();
    const auxHoldHostIds = new Set<string>();
    if (this.stopped) return { slots: 0, hostIds, auxHoldHostIds };
    const capacity = Math.max(0, this.concurrency - this.active);
    const hosts = this.hostsCache?.hosts ?? [];
    let dueHosts = 0;
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id);
      if (!state) continue;
      let dueNow = false;
      let dueSoon = false;
      for (const group of state.groups.values()) {
        if (group.nextDueAt <= now) {
          dueNow = true;
          dueSoon = true;
          break;
        }
        if (group.nextDueAt <= now + this.auxLeadMs) dueSoon = true;
      }
      if (!dueSoon) continue;
      auxHoldHostIds.add(host.id);
      if (!dueNow) continue;
      if (state.busy || this.hostLock?.isLocked(host.id)) continue;
      hostIds.add(host.id);
      dueHosts += 1;
    }
    return { slots: Math.min(capacity, dueHosts), hostIds, auxHoldHostIds };
  }

  private needsHostReload(version: number): boolean {
    for (const state of this.hostStates.values()) {
      if (state.planVersion !== version) return true;
    }
    return false;
  }

  private isEligible(host: HostRecord): boolean {
    if (this.hostAllowlist.size > 0 && !this.hostAllowlist.has(host.id)) return false;
    return host.snmpEnabled && Boolean(host.snmp?.credentialConfigured);
  }

  private initialGroup(host: HostRecord, cadenceSeconds: number, interfaceIds: string[], now: number): GroupState {
    const interval = cadenceSeconds * 1_000;
    const seed = `${host.id}:SELECTIVE:${cadenceSeconds}`;
    const { slot, slotIndex } = nextDeterministicSlot(now, seed, interval);
    const residual = residualJitterMs(seed, slotIndex, interval, this.jitterRatio);
    return {
      cadenceSeconds,
      interfaceIds,
      nextDueAt: Math.max(now, slot + residual),
      plannedDueAt: slot,
      slotIndex,
      failures: 0,
      lastOutcome: null,
      lastDurationMs: null,
      lastDelayMs: null,
      lastGovernorWaitMs: null,
      lastObservedIntervalMs: null,
      lastStartedAt: null,
      lastRunAt: null,
      lastRequests: null,
      lastSamples: null,
      lastBaselines: null,
      lastSkipped: null,
    };
  }

  /**
   * Reconcilia o estado com o plano vigente do registro. Hosts ocupados são reconciliados no próximo
   * tick (a task em voo recebeu a lista de interfaces no momento do disparo). Grupos com a mesma
   * cadência e mesma membresia preservam a grade; mudança de membresia mantém a grade e antecipa a
   * próxima execução; cadências removidas deixam de existir.
   */
  private reconcile(hosts: readonly HostRecord[], now: number): void {
    const version = this.registry.getVersion();
    const planHosts = new Map(this.registry.hosts().map((host) => [host.hostId, host]));
    const hostById = new Map(hosts.map((host) => [host.id, host]));
    for (const [hostId, state] of [...this.hostStates.entries()]) {
      if (state.busy) continue;
      const planHost = planHosts.get(hostId);
      const host = hostById.get(hostId);
      if (!planHost || !host || !this.isEligible(host)) {
        this.hostStates.delete(hostId);
        continue;
      }
      if (state.planVersion === version) continue;
      const nextGroups = new Map<number, GroupState>();
      for (const planGroup of planHost.groups) {
        const cadence = Math.round(planGroup.cadenceSeconds);
        if (!(cadence > 0)) continue;
        const ids = [...new Set(planGroup.interfaceIds)].sort();
        if (!ids.length) continue;
        const existing = state.groups.get(cadence);
        if (existing && sameIds(existing.interfaceIds, ids)) {
          nextGroups.set(cadence, existing);
          continue;
        }
        if (existing) {
          existing.interfaceIds = ids;
          existing.nextDueAt = Math.min(existing.nextDueAt, now + 1);
          nextGroups.set(cadence, existing);
          continue;
        }
        nextGroups.set(cadence, this.initialGroup(host, cadence, ids, now));
      }
      state.groups = nextGroups;
      state.planVersion = version;
      if (!nextGroups.size) this.hostStates.delete(hostId);
    }
    for (const [hostId, planHost] of planHosts) {
      if (this.hostStates.has(hostId)) continue;
      const host = hostById.get(hostId);
      if (!host || !this.isEligible(host)) continue;
      const groups = new Map<number, GroupState>();
      for (const planGroup of planHost.groups) {
        const cadence = Math.round(planGroup.cadenceSeconds);
        if (!(cadence > 0)) continue;
        const ids = [...new Set(planGroup.interfaceIds)].sort();
        if (!ids.length) continue;
        groups.set(cadence, this.initialGroup(host, cadence, ids, now));
      }
      if (!groups.size) continue;
      this.hostStates.set(hostId, { busy: false, activeCadenceSeconds: null, groups, planVersion: version });
    }
  }

  private backoffMs(failures: number): number {
    const exponent = Math.max(0, Math.min(failures - 1, this.maxFailures + 2));
    return Math.min(this.maxBackoffMs, this.errorBackoffBaseMs * 2 ** exponent);
  }

  private pickDue(now: number): { host: HostRecord; state: HostState; group: GroupState } | null {
    const hosts = this.hostsCache?.hosts ?? [];
    let best: { host: HostRecord; state: HostState; group: GroupState; dueAt: number } | null = null;
    for (const host of hosts) {
      if (!this.isEligible(host)) continue;
      const state = this.hostStates.get(host.id);
      if (!state || state.busy) continue;
      if (this.hostLock?.isLocked(host.id)) continue;
      for (const group of state.groups.values()) {
        if (group.nextDueAt > now) continue;
        if (
          !best ||
          group.nextDueAt < best.dueAt ||
          (group.nextDueAt === best.dueAt && group.cadenceSeconds < best.group.cadenceSeconds) ||
          (group.nextDueAt === best.dueAt &&
            group.cadenceSeconds === best.group.cadenceSeconds &&
            host.hostname.localeCompare(best.host.hostname) < 0)
        ) {
          best = { host, state, group, dueAt: group.nextDueAt };
        }
      }
    }
    return best ? { host: best.host, state: best.state, group: best.group } : null;
  }

  private async dispatchDue(now: number, waitForAll: boolean): Promise<void> {
    const launch = (): void => {
      while (this.active < this.concurrency) {
        if (this.hostLimiter && !this.hostLimiter.hasCapacity()) break;
        const candidate = this.pickDue(now);
        if (!candidate) break;
        if (!this.launchGroup(candidate.host, candidate.state, candidate.group)) break;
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

  private launchGroup(host: HostRecord, state: HostState, group: GroupState): boolean {
    const releaseHostLock = this.hostLock?.tryLock(host.id) ?? null;
    if (this.hostLock && !releaseHostLock) return false;
    const releaseSlot = this.hostLimiter?.tryAcquire() ?? null;
    if (this.hostLimiter && !releaseSlot) {
      releaseHostLock?.();
      return false;
    }
    state.busy = true;
    state.activeCadenceSeconds = group.cadenceSeconds;
    this.active += 1;
    const interfaceIds = [...group.interfaceIds];
    const taskPromise = this.runGroupTask(host, state, group, interfaceIds).finally(() => {
      this.active -= 1;
      state.busy = false;
      if (state.activeCadenceSeconds === group.cadenceSeconds) state.activeCadenceSeconds = null;
      this.runningTasks.delete(taskPromise);
      releaseSlot?.();
      releaseHostLock?.();
    });
    this.runningTasks.add(taskPromise);
    void taskPromise.catch(() => undefined);
    return true;
  }

  private async runGroupTask(
    host: HostRecord,
    _state: HostState,
    group: GroupState,
    interfaceIds: readonly string[],
  ): Promise<void> {
    const cadenceSeconds = group.cadenceSeconds;
    const seed = `${host.id}:SELECTIVE:${cadenceSeconds}`;
    const startedAt = this.now();
    const plannedDueAt = group.plannedDueAt;
    const dueAt = group.nextDueAt;
    const delayMs = Math.max(0, startedAt - dueAt);
    const observedIntervalMs = group.lastStartedAt === null ? null : Math.max(0, startedAt - group.lastStartedAt);
    group.lastStartedAt = startedAt;
    const governorMetrics: SnmpGovernorWaitMetrics = { governorWaitMs: 0 };
    let leaseHeld = false;
    let leaseValid = !this.leaseEnabled;
    let leaseOwnerId: string | null = null;
    let leaseHeartbeat: NodeJS.Timeout | undefined;
    let renewInFlight = false;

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
      this.log?.('lease SNMP perdido; cancelando coleta seletiva do host', {
        hostId: host.id,
        cadenceSeconds,
        reason,
      });
      cancelActiveSnmp();
    };

    const renewLease = async (): Promise<boolean> => {
      if (!leaseOwnerId || !leaseHeld || !leaseValid) return false;
      try {
        const ok = await this.repository.renewSnmpHostLease(host.id, leaseOwnerId, this.leaseTtlMs);
        if (!ok) markLeaseLost('renew-rejected');
        return ok;
      } catch (error) {
        this.log?.('falha ao renovar lease SNMP (coleta seletiva)', {
          hostId: host.id,
          cadenceSeconds,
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
        this.log?.('falha ao liberar lease SNMP (coleta seletiva)', {
          hostId: host.id,
          cadenceSeconds,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    };

    if (this.leaseEnabled) {
      leaseOwnerId = `${this.ownerId}:SELECTIVE:${cadenceSeconds}:${++this.leaseSequence}`;
      let acquired = false;
      try {
        acquired = await this.repository.acquireSnmpHostLease(host.id, leaseOwnerId, this.leaseTtlMs);
      } catch (error) {
        this.log?.('falha ao adquirir lease SNMP (coleta seletiva)', {
          hostId: host.id,
          cadenceSeconds,
          error: error instanceof Error ? error.name : 'unknown',
        });
        acquired = false;
      }
      if (!acquired) {
        const now = this.now();
        group.nextDueAt = now + this.leaseRetryMs;
        group.lastRunAt = now;
        group.lastDurationMs = Math.max(0, now - startedAt);
        group.lastDelayMs = delayMs;
        group.lastOutcome = 'SKIPPED';
        this.emitMetric(host, group, {
          startedAt,
          plannedDueAt,
          dueAt,
          durationMs: group.lastDurationMs,
          delayMs,
          governorWaitMs: 0,
          observedIntervalMs: null,
          outcome: 'SKIPPED',
          result: null,
        });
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

    const raw = runWithSnmpWaitMetrics(governorMetrics, () =>
      this.service.pollSelectiveTraffic(host, interfaceIds, leaseGuard ? { leaseGuard } : {}),
    );
    const settled = raw.then(
      (result) => ({ ok: true as const, result }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let rawSettled = false;
    void settled.then(() => {
      rawSettled = true;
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
    group.lastRunAt = finishedAt;
    group.lastDurationMs = durationMs;
    group.lastDelayMs = delayMs;

    if ('timedOut' in outcome) {
      leaseValid = false;
      cancelActiveSnmp();
      await releaseLease();
      group.lastOutcome = 'TIMEOUT';
      group.failures += 1;
      group.nextDueAt = finishedAt + this.backoffMs(group.failures);
      const graceMs = Math.max(1_000, Math.min(10_000, this.hostTimeoutMs));
      const hardRelease = setTimeout(() => {
        if (rawSettled) return;
        cancelActiveSnmp();
        this.log?.('coleta seletiva SNMP não encerrou após o timeout; fence invalidado', {
          hostId: host.id,
          cadenceSeconds,
          graceMs,
        });
      }, graceMs);
      hardRelease.unref?.();
      this.log?.('timeout de coleta seletiva SNMP por host', {
        hostId: host.id,
        cadenceSeconds,
        durationMs,
        timeoutMs: this.hostTimeoutMs,
      });
      this.emitMetric(host, group, {
        startedAt,
        plannedDueAt,
        dueAt,
        durationMs,
        delayMs,
        governorWaitMs: governorMetrics.governorWaitMs,
        observedIntervalMs,
        outcome: 'TIMEOUT',
        result: null,
      });
      return;
    }

    try {
      if (outcome.ok) {
        const result = outcome.result;
        const noop = result.requests === 0 && result.samples === 0 && result.skipped > 0;
        group.lastOutcome = noop ? 'SKIPPED' : 'OK';
        group.failures = 0;
        const interval = cadenceSeconds * 1_000;
        const guard = Math.min(1_000, Math.max(0, Math.floor(interval / 10)));
        // O serviço descarta amostra quando o intervalo desde a última é < MIN_COUNTER_SAMPLE_SECONDS.
        // Se o próximo slot da grade chegar antes desse mínimo (ciclo anterior atrasado), ele seria
        // descartado e a amostra seguinte só viria ~2 intervalos depois; nesse caso descarta-se o slot
        // e reancora-se a grade em finishedAt + interval (cadência nominal preservada, sem rajada e sem
        // deriva acumulada).
        const minSampleGap = Math.min(interval, MIN_COUNTER_SAMPLE_SECONDS * 1_000 + 1_000);
        let nextSlotIndex = group.slotIndex + 1;
        let nextSlot = group.plannedDueAt + interval;
        if (nextSlot <= finishedAt + guard) {
          // Descarta slots perdidos (host ocupado/ciclo lento) sem rajada de recuperação.
          const steps = Math.floor((finishedAt + guard - nextSlot) / interval) + 1;
          nextSlot += steps * interval;
          nextSlotIndex += steps;
        } else if (nextSlot - finishedAt < minSampleGap) {
          nextSlot = finishedAt + interval;
        }
        group.slotIndex = nextSlotIndex;
        group.plannedDueAt = nextSlot;
        const residual = residualJitterMs(seed, nextSlotIndex, interval, this.jitterRatio);
        group.nextDueAt = Math.max(finishedAt + 1, nextSlot + residual);
        if (durationMs > interval) {
          this.log?.('ciclo de coleta seletiva lento', {
            hostId: host.id,
            cadenceSeconds,
            durationMs,
            intervalMs: interval,
          });
        }
        this.emitMetric(host, group, {
          startedAt,
          plannedDueAt,
          dueAt,
          durationMs,
          delayMs,
          governorWaitMs: governorMetrics.governorWaitMs,
          observedIntervalMs,
          outcome: group.lastOutcome,
          result,
        });
        return;
      }
      group.lastOutcome = 'ERROR';
      group.failures += 1;
      group.nextDueAt = finishedAt + this.backoffMs(group.failures);
      const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
      this.log?.('falha de coleta seletiva SNMP por host', {
        hostId: host.id,
        cadenceSeconds,
        failures: group.failures,
        error: message,
      });
      this.emitMetric(host, group, {
        startedAt,
        plannedDueAt,
        dueAt,
        durationMs,
        delayMs,
        governorWaitMs: governorMetrics.governorWaitMs,
        observedIntervalMs,
        outcome: 'ERROR',
        result: null,
      });
    } finally {
      await releaseLease();
    }
  }

  private emitMetric(
    host: HostRecord,
    group: GroupState,
    input: {
      startedAt: number;
      plannedDueAt: number;
      dueAt: number;
      durationMs: number;
      delayMs: number;
      governorWaitMs: number;
      observedIntervalMs: number | null;
      outcome: SnmpTaskOutcome;
      result: SelectivePollResult | null;
    },
  ): void {
    const durationMs = Math.max(0, input.durationMs);
    const governorWaitMs = Math.min(durationMs, Math.max(0, Math.round(input.governorWaitMs)));
    const queueDelayMs = Math.max(0, input.delayMs);
    group.lastGovernorWaitMs = governorWaitMs;
    group.lastObservedIntervalMs = input.observedIntervalMs;
    group.lastRequests = input.result?.requests ?? null;
    group.lastSamples = input.result?.samples ?? null;
    group.lastBaselines = input.result?.baselines ?? null;
    group.lastSkipped = input.result?.skipped ?? null;
    this.onHostRun?.({
      hostId: host.id,
      hostname: host.hostname,
      task: SELECTIVE_TASK,
      cadenceSeconds: group.cadenceSeconds,
      interfaces: group.interfaceIds.length,
      startedAt: input.startedAt,
      plannedDueAt: input.plannedDueAt,
      dueAt: input.dueAt,
      durationMs,
      delayMs: queueDelayMs,
      queueDelayMs,
      governorWaitMs,
      collectionMs: Math.max(0, durationMs - governorWaitMs),
      observedIntervalMs: input.observedIntervalMs,
      outcome: input.outcome,
      failures: group.failures,
      requests: input.result?.requests ?? null,
      samples: input.result?.samples ?? null,
      baselines: input.result?.baselines ?? null,
      skipped: input.result?.skipped ?? null,
    });
  }
}
