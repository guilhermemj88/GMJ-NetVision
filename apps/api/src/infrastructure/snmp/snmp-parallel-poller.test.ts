import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpService } from './snmp-service';
import {
  deterministicPhaseMs,
  ParallelSnmpPoller,
  type SnmpHostRunMetric,
} from './snmp-parallel-poller';
import { HostSlotLimiter } from './snmp-host-limiter';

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

  it('distribui o primeiro ciclo por fase determinística e ancora o próximo vencimento no slot planejado', async () => {
    const clock = 1_000;
    const interval = 10_000;
    const primary = host('phase-host', {
      interfaces: [{ id: 'if-phase', name: 'GE0/0/1', ifIndex: 1 }],
    });
    const phase = deterministicPhaseMs(`${primary.id}:POLL`, interval);
    expect(phase).toBeGreaterThan(0);
    const service = createService({});
    const poller = new ParallelSnmpPoller(createRepository([primary]), service, interval, {
      concurrency: 1,
      trafficIntervalMs: interval,
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).not.toHaveBeenCalled();

    const firstDue = clock + phase;
    await poller.pollDue(firstDue);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.tasks.POLL.plannedDueAt).toBe(firstDue + interval);
    expect(snapshot.tasks.POLL.nextDueAt).toBe(firstDue + interval);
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
