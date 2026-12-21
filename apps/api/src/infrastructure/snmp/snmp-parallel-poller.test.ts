import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpService } from './snmp-service';
import {
  deterministicPhaseMs,
  nextDeterministicSlot,
  ParallelSnmpPoller,
  residualJitterMs,
  type SnmpHostRunMetric,
} from './snmp-parallel-poller';
import { HostBusyLock, HostSlotLimiter } from './snmp-host-limiter';
import { runWithSnmpCategory, SnmpRequestGovernor } from './snmp-governor';

function host(id: string, overrides: Record<string, unknown> = {}): HostRecord {
  return {
    id,
    hostname: `${id}.example.net`,
    snmpEnabled: true,
    snmp: { credentialConfigured: true },
    interfaces: [{ id: `if-${id}`, name: 'GE0/0/1', ifIndex: 1 }],
    lastDiscoveryAt: null,
    bgpMonitoringEnabled: false,
    ...overrides,
  } as unknown as HostRecord;
}

function createRepository(hosts: HostRecord[]): HostRepository & {
  acquireSnmpHostLease: ReturnType<typeof vi.fn>;
  renewSnmpHostLease: ReturnType<typeof vi.fn>;
  releaseSnmpHostLease: ReturnType<typeof vi.fn>;
} {
  return {
    listHosts: vi.fn(async () => hosts),
    updateSourceHealth: vi.fn(async () => undefined),
    acquireSnmpHostLease: vi.fn(async () => true),
    renewSnmpHostLease: vi.fn(async () => true),
    releaseSnmpHostLease: vi.fn(async () => undefined),
  } as unknown as HostRepository & {
    acquireSnmpHostLease: ReturnType<typeof vi.fn>;
    renewSnmpHostLease: ReturnType<typeof vi.fn>;
    releaseSnmpHostLease: ReturnType<typeof vi.fn>;
  };
}

function createService(handlers: {
  pollHost?: (...args: unknown[]) => Promise<unknown>;
  discoverAndPersistInterfaces?: (...args: unknown[]) => Promise<unknown>;
  pollAuxiliaryTask?: (...args: unknown[]) => Promise<unknown>;
}): SnmpService & { cancelHost: ReturnType<typeof vi.fn> } {
  return {
    pollHost: vi.fn(handlers.pollHost ?? (async () => ({}))),
    discoverAndPersistInterfaces: vi.fn(handlers.discoverAndPersistInterfaces ?? (async () => [])),
    pollAuxiliaryTask: vi.fn(handlers.pollAuxiliaryTask ?? (async () => null)),
    cancelHost: vi.fn(),
  } as unknown as SnmpService & { cancelHost: ReturnType<typeof vi.fn> };
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('ParallelSnmpPoller — pool, agendamento e lease', () => {
  it('limita concorrência a 2, não sobrepõe o mesmo host e registra métricas de duração/atraso', async () => {
    const hosts = [host('h1'), host('h2'), host('h3'), host('h4'), host('h5')];
    let active = 0;
    let maxActive = 0;
    const activePerHost = new Map<string, number>();
    const maxPerHost = new Map<string, number>();
    const metrics: SnmpHostRunMetric[] = [];
    const service = createService({
      pollHost: async (item) => {
        const target = item as HostRecord;
        active += 1;
        maxActive = Math.max(maxActive, active);
        activePerHost.set(target.id, (activePerHost.get(target.id) ?? 0) + 1);
        maxPerHost.set(target.id, Math.max(maxPerHost.get(target.id) ?? 0, activePerHost.get(target.id) ?? 0));
        await delay(10);
        activePerHost.set(target.id, (activePerHost.get(target.id) ?? 1) - 1);
        active -= 1;
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 2,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.runOnce();
    expect(maxActive).toBe(2);
    expect([...maxPerHost.values()].every((value) => value <= 1)).toBe(true);
    expect(metrics).toHaveLength(5);
    expect(metrics.every((metric) => metric.task === 'POLL' && metric.outcome === 'OK')).toBe(true);
    expect(metrics.every((metric) => metric.durationMs >= 5 && metric.delayMs >= 0)).toBe(true);
  });

  it('nega coleta quando outro processo detém o lease e reagenda sem contar falha', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    repo.acquireSnmpHostLease.mockResolvedValue(false);
    const service = createService({});
    const poller = new ParallelSnmpPoller(repo, service, 1_000, {
      concurrency: 1,
      trafficIntervalMs: 200,
      separateDiscovery: false,
      separateAuxiliary: false,
      leaseRetryMs: 50,
      jitterRatio: 0,
      now: () => clock,
    });
    await poller.runOnce();
    expect(service.pollHost).not.toHaveBeenCalled();
    expect(repo.releaseSnmpHostLease).not.toHaveBeenCalled();
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.lastOutcome).toBe('SKIPPED');
    expect(snapshot.failures).toBe(0);
    expect(snapshot.tasks.POLL.nextDueAt).toBe(1_050);

    repo.acquireSnmpHostLease.mockResolvedValue(true);
    clock = 1_060;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    expect(repo.releaseSnmpHostLease).toHaveBeenCalledWith('h1', expect.any(String));
    expect(poller.snapshot().hosts[0]!.lastOutcome).toBe('OK');
  });

  it('isola host lento por timeout, cancela a tarefa e libera o lease com fence de persistência', async () => {
    let clock = 1_000;
    let releaseSlow: (() => void) | null = null;
    let slowGuard: { assertHeld(): Promise<void> } | undefined;
    const calls = new Map<string, number>();
    const hosts = [host('slow'), host('fast')];
    const repo = createRepository(hosts);
    const service = createService({
      pollHost: async (item, options) => {
        const target = item as HostRecord;
        const attempt = (calls.get(target.id) ?? 0) + 1;
        calls.set(target.id, attempt);
        if (target.id === 'slow' && attempt === 1) {
          slowGuard = (options as { leaseGuard?: { assertHeld(): Promise<void> } }).leaseGuard;
          await new Promise<void>((resolve) => {
            releaseSlow = resolve;
          });
        }
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(repo, service, 1_000, {
      concurrency: 2,
      trafficIntervalMs: 200,
      hostTimeoutMs: 20,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    expect(calls.get('fast')).toBe(1);
    expect(calls.get('slow')).toBe(1);
    const slowOwner = repo.releaseSnmpHostLease.mock.calls.find((call) => call[0] === 'slow')?.[1];
    expect(slowOwner).toEqual(expect.stringContaining(':POLL:'));
    expect(service.cancelHost).toHaveBeenCalledWith(expect.objectContaining({ id: 'slow' }));
    expect(poller.snapshot().hosts.find((item) => item.hostId === 'slow')).toMatchObject({
      lastOutcome: 'TIMEOUT',
      failures: 1,
      busy: true,
    });
    expect(repo.updateSourceHealth).toHaveBeenCalledWith('slow', expect.objectContaining({ state: 'TIMEOUT' }));
    await expect(slowGuard!.assertHeld()).rejects.toThrow();

    releaseSlow!();
    await tick();
    const slow = poller.snapshot().hosts.find((item) => item.hostId === 'slow')!;
    expect(slow.busy).toBe(false);
    clock = 5_000;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(calls.get('slow')).toBe(2);
    const owners = repo.acquireSnmpHostLease.mock.calls
      .filter((call) => call[0] === 'slow')
      .map((call) => call[1]);
    expect(new Set(owners).size).toBe(2);
  });

  it('renova o lease por heartbeat durante tarefa longa', async () => {
    const repo = createRepository([host('h1')]);
    const service = createService({
      pollHost: async (_item, options) => {
        await delay(70);
        await (options as { leaseGuard?: { assertHeld(): Promise<void> } }).leaseGuard?.assertHeld();
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(repo, service, 1_000, {
      concurrency: 1,
      separateDiscovery: false,
      separateAuxiliary: false,
      leaseRenewIntervalMs: 20,
      leaseTtlMs: 5_000,
      jitterRatio: 0,
    });
    await poller.runOnce();
    expect(repo.renewSnmpHostLease.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(service.cancelHost).not.toHaveBeenCalled();
    expect(poller.snapshot().hosts[0]!.lastOutcome).toBe('OK');
  });

  it('lease recusado/perdido no meio da tarefa cancela a coleta e bloqueia a persistência', async () => {
    const repo = createRepository([host('h1')]);
    repo.renewSnmpHostLease.mockResolvedValue(false);
    const service = createService({
      pollHost: async (_item, options) => {
        await delay(30);
        await (options as { leaseGuard?: { assertHeld(): Promise<void> } }).leaseGuard?.assertHeld();
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(repo, service, 1_000, {
      concurrency: 1,
      separateDiscovery: false,
      separateAuxiliary: false,
      leaseRenewIntervalMs: 10,
      leaseTtlMs: 5_000,
      jitterRatio: 0,
      hostTimeoutMs: 200,
    });
    await poller.runOnce();
    expect(service.cancelHost).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1' }));
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.lastOutcome).toBe('ERROR');
    expect(snapshot.failures).toBe(1);
    expect(repo.releaseSnmpHostLease).toHaveBeenCalledTimes(1);
  });

  it('separa descoberta e tarefas auxiliares do poll de contadores', async () => {
    const target = host('h1', { interfaces: [], lastDiscoveryAt: '2020-01-01T00:00:00.000Z', bgpMonitoringEnabled: true });
    const order: string[] = [];
    const service = createService({
      discoverAndPersistInterfaces: async () => {
        order.push('DISCOVERY');
        await delay(1);
        return [];
      },
      pollHost: async (_item, options) => {
        order.push('POLL');
        expect(options).toEqual(
          expect.objectContaining({ skipInterfaceDiscovery: true, skipAuxiliary: true }),
        );
        await delay(1);
        return {};
      },
      pollAuxiliaryTask: async (_item, task) => {
        order.push(String(task));
        await delay(1);
        return null;
      },
    });
    const poller = new ParallelSnmpPoller(createRepository([target]), service, 1_000, {
      concurrency: 1,
      separateDiscovery: true,
      separateAuxiliary: true,
      trafficIntervalMs: 200,
      auxiliaryIntervalMs: 500,
      jitterRatio: 0,
      now: () => 1_000,
    });
    await poller.runOnce();
    expect(order[0]).toBe('DISCOVERY');
    expect(order[1]).toBe('POLL');
    expect(order.slice(2).sort()).toEqual(['BGP', 'MPLS', 'OPTICAL', 'PPP']);
    expect(service.pollAuxiliaryTask).toHaveBeenCalledTimes(4);
  });

  it('tarefas auxiliares têm cadência própria e não são repetidas na cadência de tráfego', async () => {
    let clock = 1_000;
    const target = host('h1', { bgpMonitoringEnabled: true });
    const service = createService({});
    const poller = new ParallelSnmpPoller(createRepository([target]), service, 1_000, {
      concurrency: 1,
      separateDiscovery: false,
      separateAuxiliary: true,
      trafficIntervalMs: 200,
      auxiliaryIntervalMs: 1_500,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    expect(service.pollAuxiliaryTask).toHaveBeenCalledTimes(4);

    clock = 1_250;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(2);
    expect(service.pollAuxiliaryTask).toHaveBeenCalledTimes(4);

    clock = 2_700;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(3);
    expect(service.pollAuxiliaryTask).toHaveBeenCalledTimes(4);
    // O ticker é não bloqueante: as auxiliares vencidas são despachadas nos
    // ticks seguintes, uma por vaga liberada, sem rajada.
    for (let tick = 0; tick < 4; tick += 1) {
      await poller.pollDue(clock);
      await poller.waitForIdle();
    }
    expect(service.pollAuxiliaryTask).toHaveBeenCalledTimes(8);
  });

  it('descoberta independente não antecipa o próximo poll de tráfego', async () => {
    const target = host('h1', { lastDiscoveryAt: '2020-01-01T00:00:00.000Z' });
    const service = createService({});
    const poller = new ParallelSnmpPoller(createRepository([target]), service, 1_000, {
      concurrency: 1,
      separateDiscovery: true,
      separateAuxiliary: false,
      trafficIntervalMs: 200,
      discoveryIntervalMs: 3_600,
      jitterRatio: 0,
      now: () => 1_000,
      random: () => 0,
    });
    await poller.runOnce();
    expect(service.discoverAndPersistInterfaces).toHaveBeenCalledTimes(1);
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.tasks.DISCOVERY.nextDueAt).toBe(4_600);
    expect(snapshot.tasks.POLL.nextDueAt).toBe(1_200);
  });

  it('prioriza hosts críticos e respeita a concorrência', async () => {
    const hosts = [host('h1'), host('h2'), host('critical')];
    const order: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        order.push((item as HostRecord).id);
        await delay(1);
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 1,
      separateDiscovery: false,
      separateAuxiliary: false,
      priorityHostIds: ['critical'],
      jitterRatio: 0,
    });
    await poller.runOnce();
    expect(order[0]).toBe('critical');
    expect(order).toHaveLength(3);
  });

  it('expõe snapshot com tarefas, próximo prazo e contadores de falha', async () => {
    const poller = new ParallelSnmpPoller(createRepository([host('h1')]), createService({}), 1_000, {
      separateDiscovery: false,
      separateAuxiliary: false,
    });
    await poller.runOnce();
    expect(poller.snapshot()).toMatchObject({ parallelEnabled: true, concurrency: 4, active: 0 });
    expect(poller.snapshot().hosts[0]!.tasks.POLL).toMatchObject({ failures: 0, lastOutcome: 'OK' });
  });

  it('restrição de piloto coleta somente os hosts da allowlist', async () => {
    const hosts = [host('h1'), host('h2'), host('h3')];
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        calls.push((item as HostRecord).id);
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 4,
      separateDiscovery: false,
      separateAuxiliary: false,
      hostAllowlist: ['h2'],
      jitterRatio: 0,
    });
    await poller.runOnce();
    expect(calls).toEqual(['h2']);
  });

  it('stop cancela tarefa em voo, invalida o fence e libera o lease para recuperação imediata', async () => {
    let releaseSlow: (() => void) | null = null;
    let started = false;
    let guard: { assertHeld(): Promise<void> } | undefined;
    const repo = createRepository([host('h1')]);
    const service = createService({
      pollHost: async (_item, options) => {
        started = true;
        guard = (options as { leaseGuard?: { assertHeld(): Promise<void> } }).leaseGuard;
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(repo, service, 1_000, {
      concurrency: 1,
      separateDiscovery: false,
      separateAuxiliary: false,
      leaseTtlMs: 60_000,
      jitterRatio: 0,
    });
    const run = poller.runOnce();
    for (let i = 0; i < 20 && !started; i++) await tick();
    expect(started).toBe(true);
    await poller.stop();
    expect(service.cancelHost).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1' }));
    expect(repo.releaseSnmpHostLease).toHaveBeenCalledTimes(1);
    await expect(guard!.assertHeld()).rejects.toThrow();
    releaseSlow!();
    await run;
  });

  it('aceita opções padrão seguras do modo paralelo (concorrência 4, lease ligado)', async () => {
    const repo = createRepository([host('h1')]);
    const poller = new ParallelSnmpPoller(repo, createService({}), 1_000);
    await poller.runOnce();
    expect(repo.acquireSnmpHostLease).toHaveBeenCalled();
    expect(poller.snapshot()).toMatchObject({ parallelEnabled: true, concurrency: 4, active: 0 });
  });

  it('distribui o primeiro ciclo em grade absoluta determinística e ancora o próximo vencimento no slot planejado', async () => {
    const clock = 1_000;
    const interval = 10_000;
    const primary = host('phase-host', {
      interfaces: [{ id: 'if-phase', name: 'GE0/0/1', ifIndex: 1 }],
    });
    const seed = `${primary.id}:POLL`;
    const expected = nextDeterministicSlot(clock, seed, interval);
    expect(expected.slot).toBeGreaterThan(clock);
    expect(expected.slot).toBeLessThanOrEqual(clock + interval);
    expect(expected.slot % interval).toBe(deterministicPhaseMs(seed, interval) % interval);
    const service = createService({});
    const poller = new ParallelSnmpPoller(createRepository([primary]), service, interval, {
      concurrency: 1,
      trafficIntervalMs: interval,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
    });
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).not.toHaveBeenCalled();
    expect(poller.snapshot().hosts[0]!.tasks.POLL.plannedDueAt).toBe(expected.slot);

    await poller.pollDue(expected.slot);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.tasks.POLL.plannedDueAt).toBe(expected.slot + interval);
    expect(snapshot.tasks.POLL.nextDueAt).toBe(expected.slot + interval);
    expect(snapshot.tasks.POLL.slotIndex).toBe(expected.slotIndex + 1);
  });

  it('descarta ciclos perdidos sem rajada de recuperação', async () => {
    let clock = 1_000;
    const service = createService({});
    const poller = new ParallelSnmpPoller(createRepository([host('h1')]), service, 2_000, {
      concurrency: 1,
      trafficIntervalMs: 2_000,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    expect(poller.snapshot().hosts[0]!.tasks.POLL).toMatchObject({
      plannedDueAt: 3_000,
      nextDueAt: 3_000,
    });

    // Quatro ciclos inteiros perdidos: apenas uma coleta, sem catch-up.
    clock = 10_000;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(2);
    expect(service.pollHost).not.toHaveBeenCalledTimes(5);
    expect(poller.snapshot().hosts[0]!.tasks.POLL).toMatchObject({
      plannedDueAt: 11_000,
      nextDueAt: 11_000,
    });
  });

  it('aplica backoff curto e progressivo em falhas sem acelerar os demais hosts', async () => {
    let clock = 1_000;
    const service = createService({
      pollHost: vi.fn(async (item) => {
        if ((item as HostRecord).id === 'bad') throw new Error('timeout');
        return {};
      }),
    });
    const poller = new ParallelSnmpPoller(createRepository([host('bad'), host('good')]), service, 12_000, {
      concurrency: 1,
      trafficIntervalMs: 12_000,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    const bad1 = poller.snapshot().hosts.find((h) => h.hostId === 'bad')!;
    const good1 = poller.snapshot().hosts.find((h) => h.hostId === 'good')!;
    expect(bad1.tasks.POLL.nextDueAt).toBe(clock + 1_000);
    expect(good1.tasks.POLL.nextDueAt).toBe(clock + 12_000);

    clock = 2_000;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    const bad2 = poller.snapshot().hosts.find((h) => h.hostId === 'bad')!;
    expect(bad2.tasks.POLL.failures).toBe(2);
    expect(bad2.tasks.POLL.nextDueAt).toBe(clock + 2_000);
  });

  it('compartilha o limite global de workers entre pollers no mesmo processo', async () => {
    const limiter = new HostSlotLimiter(4);
    let active = 0;
    let maxActive = 0;
    const service = createService({
      pollHost: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(10);
        active -= 1;
        return {};
      },
    });
    const hostsA = [host('a1'), host('a2'), host('a3'), host('a4'), host('a5')];
    const hostsB = [host('b1'), host('b2'), host('b3'), host('b4'), host('b5')];
    const a = new ParallelSnmpPoller(createRepository(hostsA), service, 1_000, {
      concurrency: 4,
      hostLimiter: limiter,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
    });
    const b = new ParallelSnmpPoller(createRepository(hostsB), service, 1_000, {
      concurrency: 4,
      hostLimiter: limiter,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
    });
    await Promise.all([a.runOnce(), b.runOnce()]);
    expect(maxActive).toBe(4);
  });

  it('não inicia tarefa em host cuja trava (hostLock) está com a coleta seletiva e retoma após liberar', async () => {
    const clock = { value: 1_000 };
    const hosts = [host('h1')];
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        calls.push((item as HostRecord).id);
        return {};
      },
    });
    const lock = new HostBusyLock();
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 1,
      trafficIntervalMs: 200,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      hostLock: lock,
      leaseEnabled: false,
      now: () => clock.value,
    });
    const release = lock.tryLock('h1')!;
    clock.value = 5_000;
    await poller.pollDue(clock.value);
    await poller.waitForIdle();
    expect(calls).toEqual([]);
    release();
    clock.value = 6_000;
    await poller.pollDue(clock.value);
    await poller.waitForIdle();
    expect(calls).toEqual(['h1']);
    expect(lock.isLocked('h1')).toBe(false);
  });

  it('cede vaga no pool e adia hosts com demanda de maior prioridade (coleta seletiva)', async () => {
    const limiter = new HostSlotLimiter(4);
    const lock = new HostBusyLock();
    const hosts = [host('h1'), host('h2'), host('h3'), host('h4'), host('h5'), host('h6'), host('pilot')];
    let active = 0;
    let maxActive = 0;
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        calls.push((item as HostRecord).id);
        await delay(15);
        active -= 1;
        return {};
      },
    });
    let demand = { slots: 1, hostIds: new Set<string>(['h6', 'pilot']) };
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 4,
      hostLimiter: limiter,
      hostLock: lock,
      higherPriorityDemand: () => demand,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      leaseEnabled: false,
    });
    await poller.pollDue(1_000); // apenas agenda a primeira grade (fase determinística)
    expect(limiter.snapshot().active).toBe(0);
    await poller.pollDue(2_500); // todos os hosts vencidos: demanda ativa reserva 1 vaga e 2 hosts
    expect(active).toBe(3);
    expect(maxActive).toBe(3);
    expect(calls).not.toContain('h6');
    expect(calls).not.toContain('pilot');
    expect(limiter.freeCount).toBe(1);
    await poller.waitForIdle();
    expect(limiter.snapshot().active).toBe(0);
    demand = { slots: 0, hostIds: new Set() };
    await poller.pollDue(3_000);
    await poller.waitForIdle();
    expect([...new Set(calls)].sort()).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pilot']);
    expect(calls).toHaveLength(7);
    expect(limiter.snapshot().active).toBe(0);
  });

  it('limita tarefas longas a auxiliaryConcurrency vagas e mantém vaga livre para POLL', async () => {
    const limiter = new HostSlotLimiter(4);
    const hosts = [host('a1'), host('a2'), host('a3'), host('a4'), host('p1')];
    let activeLong = 0;
    let maxLong = 0;
    let pollWhileLongFull = 0;
    const service = createService({
      pollHost: async () => {
        if (activeLong === 3) pollWhileLongFull += 1;
        await delay(5);
        return {};
      },
      pollAuxiliaryTask: async () => {
        activeLong += 1;
        maxLong = Math.max(maxLong, activeLong);
        await delay(40);
        activeLong -= 1;
        return null;
      },
    });
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 3_600_000, {
      concurrency: 4,
      auxiliaryConcurrency: 3,
      trafficIntervalMs: 3_600_000,
      auxiliaryIntervalMs: 1_000,
      hostLimiter: limiter,
      separateDiscovery: false,
      separateAuxiliary: true,
      jitterRatio: 0,
      leaseEnabled: false,
    });
    await poller.pollDue(1_000); // agenda: auxiliares vencem em ~1 s; POLL só em ~1 h
    await poller.pollDue(2_500);
    expect(activeLong).toBe(3);
    expect(maxLong).toBe(3);
    expect(limiter.snapshot().active).toBe(3); // 1 das 4 vagas fica livre para tarefas curtas

    // Torna o POLL de um host livre vencido: ele usa a vaga reservada mesmo com as 3 tarefas longas em voo.
    const internal = poller as unknown as {
      hostStates: Map<string, { tasks: Record<string, { nextDueAt: number }> }>;
    };
    const idleHostId = poller.snapshot().hosts.find((item) => !item.busy)!.hostId;
    internal.hostStates.get(idleHostId)!.tasks.POLL!.nextDueAt = 2_500;
    await poller.pollDue(2_500);
    expect(activeLong).toBe(3);
    expect(limiter.snapshot().active).toBe(4);
    await poller.waitForIdle();
    expect(pollWhileLongFull).toBe(1);
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    expect(limiter.snapshot().active).toBe(0);
  });

  it('adia apenas tarefas longas em hosts de auxHoldHostIds; POLL continua', async () => {
    const hosts = [host('h1'), host('h2')];
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        calls.push('POLL:' + (item as HostRecord).id);
        return {};
      },
      pollAuxiliaryTask: async (item, kind) => {
        calls.push(String(kind) + ':' + (item as HostRecord).id);
        return null;
      },
    });
    let auxHold = new Set<string>(['h1']);
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 4,
      separateDiscovery: false,
      separateAuxiliary: true,
      trafficIntervalMs: 1_000,
      auxiliaryIntervalMs: 1_000,
      jitterRatio: 0,
      leaseEnabled: false,
      higherPriorityDemand: () => ({ slots: 0, hostIds: new Set(), auxHoldHostIds: auxHold }),
    });
    await poller.pollDue(1_000);
    await poller.pollDue(2_500);
    await poller.waitForIdle();
    await poller.pollDue(2_600); // POLL já terminou: agora as auxiliares de h2 (h1 retido) podem rodar
    await poller.waitForIdle();
    // POLL rodou nos dois hosts; auxiliares só no host fora de auxHoldHostIds.
    expect(calls.filter((c) => c === 'POLL:h1' || c === 'POLL:h2')).toHaveLength(2);
    expect(calls.some((c) => !c.startsWith('POLL:') && c.endsWith(':h2'))).toBe(true);
    expect(calls.some((c) => !c.startsWith('POLL:') && c.endsWith(':h1'))).toBe(false);

    auxHold = new Set();
    await poller.pollDue(3_000);
    await poller.waitForIdle();
    expect(calls.some((c) => !c.startsWith('POLL:') && c.endsWith(':h1'))).toBe(true);
  });

  it('exclui hosts reservados a outro poller sem afetar a allowlist', async () => {
    const hosts = [host('pilot'), host('legacy'), host('other')];
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        calls.push((item as HostRecord).id);
        return {};
      },
    });
    const poller = new ParallelSnmpPoller(createRepository(hosts), service, 1_000, {
      concurrency: 4,
      separateDiscovery: false,
      separateAuxiliary: false,
      hostAllowlist: ['pilot', 'legacy'],
      hostExcludeIds: ['legacy'],
      jitterRatio: 0,
    });
    await poller.runOnce();
    expect(calls).toEqual(['pilot']);
  });
});

interface SimulationOptions {
  hosts: HostRecord[];
  durationMs: number;
  startClock?: number;
  intervalMs?: number;
  tickMs?: number;
  concurrency?: number;
  jitterRatio?: number;
  pollDurations?: (host: HostRecord) => number;
  failing?: Set<string>;
}

interface SimulationResult {
  metrics: SnmpHostRunMetric[];
  maxActive: number;
  overlap: number;
  startClock: number;
  endClock: number;
  plannedByHost: Map<string, number[]>;
}

async function simulatePolling(options: SimulationOptions): Promise<SimulationResult> {
  const intervalMs = options.intervalMs ?? 180_000;
  const tickMs = options.tickMs ?? 1_000;
  const concurrency = options.concurrency ?? 4;
  const startClock = options.startClock ?? 1_000_000;
  let clock = startClock;
  const metrics: SnmpHostRunMetric[] = [];
  const pending: Array<{ doneAt: number; settle: () => void }> = [];
  let active = 0;
  let maxActive = 0;
  let overlap = 0;
  const inFlight = new Map<string, number>();
  const service = createService({
    pollHost: (item) => {
      const target = item as HostRecord;
      if ((inFlight.get(target.id) ?? 0) > 0) overlap += 1;
      inFlight.set(target.id, (inFlight.get(target.id) ?? 0) + 1);
      active += 1;
      maxActive = Math.max(maxActive, active);
      const duration = options.pollDurations?.(target) ?? 2_000;
      return new Promise((resolve, reject) => {
        pending.push({
          doneAt: clock + duration,
          settle: () => {
            active -= 1;
            inFlight.set(target.id, (inFlight.get(target.id) ?? 1) - 1);
            if (options.failing?.has(target.id)) reject(new Error('timeout'));
            else resolve({});
          },
        });
      });
    },
  });
  const poller = new ParallelSnmpPoller(createRepository(options.hosts), service, intervalMs, {
    concurrency,
    trafficIntervalMs: intervalMs,
    separateDiscovery: false,
    separateAuxiliary: false,
    jitterRatio: options.jitterRatio ?? 0.01,
    maxBackoffMs: 900_000,
    now: () => clock,
    onHostRun: (metric) => metrics.push(metric),
  });
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  };
  await poller.pollDue(clock);
  await flush();
  const plannedByHost = new Map<string, number[]>();
  for (const snap of poller.snapshot().hosts) plannedByHost.set(snap.hostId, [snap.tasks.POLL.plannedDueAt]);
  const endClock = startClock + options.durationMs;
  while (clock < endClock) {
    clock = Math.min(endClock, clock + tickMs);
    const due = pending.filter((item) => item.doneAt <= clock);
    for (const item of due) {
      pending.splice(pending.indexOf(item), 1);
      item.settle();
    }
    await flush();
    await poller.pollDue(clock);
    await flush();
  }
  for (const item of pending) item.settle();
  await flush();
  await poller.waitForIdle();
  await flush();
  for (const snap of poller.snapshot().hosts) plannedByHost.set(snap.hostId, [snap.tasks.POLL.plannedDueAt]);
  return { metrics, maxActive, overlap, startClock, endClock, plannedByHost };
}

function intervalStats(metrics: SnmpHostRunMetric[], hostId: string): { count: number; mean: number; p95: number; max: number } {
  const rows = metrics
    .filter((metric) => metric.task === 'POLL' && metric.hostId === hostId && metric.outcome === 'OK')
    .sort((left, right) => left.startedAt - right.startedAt);
  const intervals = rows
    .map((row) => row.observedIntervalMs)
    .filter((value): value is number => typeof value === 'number');
  const mean = intervals.reduce((sum, value) => sum + value, 0) / Math.max(1, intervals.length);
  const sorted = [...intervals].sort((left, right) => left - right);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]! : 0;
  return { count: rows.length, mean, p95, max: sorted.length ? sorted[sorted.length - 1]! : 0 };
}

describe('ParallelSnmpPoller — agendamento determinístico (P0/P1 finais)', () => {
  it('mantém grade absoluta estável entre reinícios, distribuída e sem rajada de startup', async () => {
    const interval = 180_000;
    const hosts = Array.from({ length: 18 }, (_, index) => host(`grid-${String(index).padStart(2, '0')}`));
    const clock = 1_000_000;
    const first = new ParallelSnmpPoller(createRepository(hosts), createService({}), interval, {
      concurrency: 4,
      trafficIntervalMs: interval,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
    });
    await first.pollDue(clock);
    const firstSlots = first.snapshot().hosts.flatMap((item) => item.tasks.POLL.plannedDueAt);
    expect(firstSlots.every((slot) => slot > clock && slot <= clock + interval)).toBe(true);
    expect(new Set(firstSlots).size).toBeGreaterThan(12);
    const maxInTenSeconds = Math.max(
      ...firstSlots.map((slot) => firstSlots.filter((other) => other >= slot && other < slot + 10_000).length),
    );
    expect(maxInTenSeconds).toBeLessThanOrEqual(Math.ceil((18 * 10_000) / interval) + 3);

    const restartClock = clock + 37_000;
    const second = new ParallelSnmpPoller(createRepository(hosts), createService({}), interval, {
      concurrency: 4,
      trafficIntervalMs: interval,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => restartClock,
    });
    await second.pollDue(restartClock);
    const secondSlots = second.snapshot().hosts.map((item) => item.tasks.POLL.plannedDueAt);
    const firstByHost = new Map(first.snapshot().hosts.map((item) => [item.hostId, item.tasks.POLL.plannedDueAt]));
    for (const snap of second.snapshot().hosts) {
      const previous = firstByHost.get(snap.hostId)!;
      const current = snap.tasks.POLL.plannedDueAt;
      expect(current).toBeGreaterThanOrEqual(restartClock);
      expect((current - previous) % interval).toBe(0);
    }
    const nearAfterRestart = secondSlots.filter((slot) => slot - restartClock <= 10_000).length;
    expect(nearAfterRestart).toBeLessThanOrEqual(Math.ceil((18 * 10_000) / interval) + 3);
  });

  it('aplica jitter residual determinístico por slot, sem variância entre ciclos e sem deriva', async () => {
    const interval = 180_000;
    const target = host('residual-host');
    let clock = 1_000_000;
    const metrics: SnmpHostRunMetric[] = [];
    const poller = new ParallelSnmpPoller(createRepository([target]), createService({}), interval, {
      concurrency: 1,
      trafficIntervalMs: interval,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0.01,
      now: () => clock,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.pollDue(clock);
    await poller.waitForIdle();
    for (let cycle = 0; cycle < 12; cycle += 1) {
      const task = poller.snapshot().hosts[0]!.tasks.POLL;
      expect(task.nextDueAt).toBe(
        task.plannedDueAt + residualJitterMs(`${target.id}:POLL`, task.slotIndex, interval, 0.01),
      );
      expect(Math.abs(task.nextDueAt - task.plannedDueAt)).toBeLessThanOrEqual(0.01 * interval);
      clock = task.nextDueAt + 25;
      await poller.pollDue(clock);
      await poller.waitForIdle();
    }
    const plans = metrics.map((metric) => metric.plannedDueAt);
    for (let index = 1; index < plans.length; index += 1) {
      expect(plans[index]! - plans[index - 1]!).toBe(interval);
    }
    const starts = metrics.map((metric) => metric.startedAt);
    const intervals = starts.slice(1).map((value, index) => value - starts[index]!);
    expect(Math.max(...intervals.map((value) => Math.abs(value - interval)))).toBeLessThanOrEqual(
      2 * 0.01 * interval + 100,
    );
    expect(metrics.every((metric) => metric.queueDelayMs <= 30)).toBe(true);
    expect(metrics.every((metric) => metric.governorWaitMs === 0)).toBe(true);
    expect(metrics.every((metric) => metric.collectionMs === metric.durationMs)).toBe(true);
    expect(metrics[0]!.observedIntervalMs).toBeNull();
    for (let index = 1; index < metrics.length; index += 1) {
      expect(metrics[index]!.observedIntervalMs).toBe(starts[index]! - starts[index - 1]!);
    }
  });

  it('mantém cadência, distribuição e concorrência para 4, 8, 12, 16 e 18 equipamentos (60 min simulados)', async () => {
    const summary: Record<string, unknown> = {};
    for (const count of [4, 8, 12, 16, 18]) {
      const hosts = Array.from({ length: count }, (_, index) => host(`sched-${String(index).padStart(2, '0')}`));
      const run = await simulatePolling({
        hosts,
        durationMs: 3_600_000,
        pollDurations: (target) =>
          target.id === 'sched-03' ? 20_000 : 1_000 + (Number(target.id.slice(-2)) % 5) * 1_000,
      });
      expect(run.maxActive).toBeLessThanOrEqual(4);
      expect(run.overlap).toBe(0);
      const perHost = hosts.map((item) => intervalStats(run.metrics, item.id));
      summary[String(count)] = {
        maxActive: run.maxActive,
        minCount: Math.min(...perHost.map((item) => item.count)),
        maxCount: Math.max(...perHost.map((item) => item.count)),
        meanRange: [Math.round(Math.min(...perHost.map((item) => item.mean))), Math.round(Math.max(...perHost.map((item) => item.mean)))],
        p95Max: Math.round(Math.max(...perHost.map((item) => item.p95))),
        maxMax: Math.round(Math.max(...perHost.map((item) => item.max))),
      };
      for (const item of hosts) {
        const stats = intervalStats(run.metrics, item.id);
        expect(stats.count).toBeGreaterThanOrEqual(18);
        expect(stats.count).toBeLessThanOrEqual(22);
        expect(stats.mean).toBeGreaterThan(170_000);
        expect(stats.mean).toBeLessThan(190_000);
        expect(stats.p95).toBeLessThanOrEqual(230_000);
        const rows = run.metrics.filter((metric) => metric.task === 'POLL' && metric.hostId === item.id && metric.outcome === 'OK');
        for (let index = 1; index < rows.length; index += 1) {
          expect(rows[index]!.plannedDueAt - rows[index - 1]!.plannedDueAt).toBe(180_000);
          expect(rows[index]!.observedIntervalMs!).toBeGreaterThan(45_000);
        }
      }
      const starts = run.metrics.filter((metric) => metric.task === 'POLL').map((metric) => metric.startedAt).sort((a, b) => a - b);
      const maxInTenSeconds = Math.max(
        ...starts.map((slot) => starts.filter((other) => other >= slot && other < slot + 10_000).length),
      );
      expect(maxInTenSeconds).toBeLessThanOrEqual(3);
      expect(run.metrics.filter((metric) => metric.outcome !== 'OK')).toHaveLength(0);
    }
  });

  it('isola host inacessível com backoff, preserva OLT lenta e não gera rajada após reinício', async () => {
    const hosts = Array.from({ length: 12 }, (_, index) => host(`iso-${String(index).padStart(2, '0')}`));
    const failing = new Set(['iso-05']);
    const durations = (target: HostRecord): number =>
      target.id === 'iso-02' ? 20_000 : target.id === 'iso-05' ? 1_000 : 2_000;
    const firstHalf = await simulatePolling({
      hosts,
      durationMs: 1_800_000,
      failing,
      pollDurations: durations,
    });
    expect(firstHalf.maxActive).toBeLessThanOrEqual(4);
    expect(firstHalf.overlap).toBe(0);
    const badAttempts = firstHalf.metrics
      .filter((metric) => metric.hostId === 'iso-05' && metric.task === 'POLL')
      .sort((left, right) => left.startedAt - right.startedAt);
    expect(badAttempts.length).toBeGreaterThanOrEqual(3);
    expect(badAttempts.every((metric) => metric.outcome === 'ERROR')).toBe(true);
    expect(badAttempts[1]!.startedAt - badAttempts[0]!.startedAt).toBeGreaterThanOrEqual(14_000);
    expect(badAttempts[badAttempts.length - 1]!.startedAt - badAttempts[badAttempts.length - 2]!.startedAt).toBeGreaterThanOrEqual(
      badAttempts[1]!.startedAt - badAttempts[0]!.startedAt,
    );
    const oltStats = intervalStats(firstHalf.metrics, 'iso-02');
    expect(oltStats.count).toBeGreaterThanOrEqual(9);
    expect(oltStats.p95).toBeLessThanOrEqual(230_000);
    for (const item of hosts.filter((entry) => entry.id !== 'iso-05')) {
      const stats = intervalStats(firstHalf.metrics, item.id);
      expect(stats.mean).toBeGreaterThan(170_000);
      expect(stats.mean).toBeLessThan(190_000);
      expect(stats.p95).toBeLessThanOrEqual(230_000);
    }

    const restartAt = firstHalf.endClock;
    const secondHalf = await simulatePolling({
      hosts,
      durationMs: 1_800_000,
      startClock: restartAt,
      pollDurations: durations,
    });
    const lateStarts = secondHalf.metrics
      .filter((metric) => metric.task === 'POLL' && metric.startedAt - restartAt <= 10_000)
      .map((metric) => metric.startedAt);
    expect(lateStarts.length).toBeLessThanOrEqual(3);
    for (const item of hosts) {
      const before = firstHalf.metrics
        .filter((metric) => metric.task === 'POLL' && metric.hostId === item.id && metric.startedAt < restartAt)
        .sort((left, right) => left.startedAt - right.startedAt)
        .pop();
      const after = secondHalf.metrics
        .filter((metric) => metric.task === 'POLL' && metric.hostId === item.id)
        .sort((left, right) => left.startedAt - right.startedAt)[0];
      expect(before).toBeDefined();
      expect(after).toBeDefined();
      // A grade absoluta continua a mesma: o primeiro slot pós-reinício é o
      // próximo múltiplo do intervalo a partir do último slot planejado.
      expect((after!.plannedDueAt - before!.plannedDueAt) % 180_000).toBe(0);
      expect(after!.observedIntervalMs).toBeNull();
    }
  });

  it('separa vencimento planejado, atraso de fila, espera pelo governador, duração e intervalo real', async () => {
    let shift = 0;
    const now = (): number => Date.now() + shift;
    const target = host('metrics-host');
    const governor = new SnmpRequestGovernor(
      {
        enabled: true,
        maxRequestsPerSecond: 20,
        maxBurst: 1,
        maxInFlightGlobal: 8,
        maxInFlightPerHost: 2,
        categoryShares: { POLL: 45, AUXILIARY: 20, DISCOVERY: 10, FAST: 25 },
        budgetFile: null,
        budgetFileRequired: false,
        budgetFileMode: 0o600,
        reservationTtlMs: 30_000,
      },
      { now: Date.now },
    );
    const service = createService({
      pollHost: async (item) => {
        const entry = item as HostRecord;
        await runWithSnmpCategory('POLL', async () => {
          for (let round = 0; round < 2; round += 1) {
            const release = await governor.acquire(entry.id, 'POLL');
            await delay(5);
            release();
          }
        });
        return {};
      },
    });
    const metrics: SnmpHostRunMetric[] = [];
    const poller = new ParallelSnmpPoller(createRepository([target]), service, 180_000, {
      concurrency: 1,
      trafficIntervalMs: 180_000,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.pollDue(now());
    const firstDue = poller.snapshot().hosts[0]!.tasks.POLL.nextDueAt;
    shift = firstDue + 3_000 - Date.now();
    await poller.pollDue(now());
    await poller.waitForIdle();
    expect(metrics).toHaveLength(1);
    const first = metrics[0]!;
    expect(first.plannedDueAt).toBe(firstDue);
    expect(first.dueAt).toBe(firstDue);
    expect(first.queueDelayMs).toBeGreaterThanOrEqual(2_900);
    expect(first.delayMs).toBe(first.queueDelayMs);
    expect(first.governorWaitMs).toBeGreaterThanOrEqual(25);
    expect(first.durationMs).toBeGreaterThanOrEqual(first.governorWaitMs);
    expect(first.collectionMs).toBe(first.durationMs - first.governorWaitMs);
    expect(first.observedIntervalMs).toBeNull();

    const secondDue = poller.snapshot().hosts[0]!.tasks.POLL.nextDueAt;
    expect(secondDue).toBeGreaterThan(firstDue);
    shift = secondDue + 500 - Date.now();
    await poller.pollDue(now());
    await poller.waitForIdle();
    expect(metrics).toHaveLength(2);
    const second = metrics[1]!;
    expect(second.plannedDueAt - first.plannedDueAt).toBe(180_000);
    expect(second.queueDelayMs).toBeGreaterThanOrEqual(400);
    expect(second.observedIntervalMs).toBe(second.startedAt - first.startedAt);
    expect(second.observedIntervalMs!).toBeGreaterThan(170_000);
    expect(second.governorWaitMs).toBeGreaterThanOrEqual(25);
  });
});
