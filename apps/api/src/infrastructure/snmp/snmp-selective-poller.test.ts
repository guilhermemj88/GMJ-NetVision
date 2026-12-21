import { describe, expect, it, vi } from 'vitest';
import type { HostRecord, SnmpSelectivePlan } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SelectivePollResult, SnmpService } from './snmp-service';
import { HostBusyLock, HostSlotLimiter } from './snmp-host-limiter';
import { ParallelSnmpPoller } from './snmp-parallel-poller';
import { SelectiveCollectionRegistry } from './selective-collection-registry';
import { SelectiveSnmpPoller, type SelectiveHostRunMetric } from './snmp-selective-poller';

function host(id: string, overrides: Record<string, unknown> = {}): HostRecord {
  return {
    id,
    hostname: `${id}.example.net`,
    snmpEnabled: true,
    snmp: { credentialConfigured: true },
    interfaces: [],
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
    acquireSnmpHostLease: vi.fn(async () => true),
    renewSnmpHostLease: vi.fn(async () => true),
    releaseSnmpHostLease: vi.fn(async () => undefined),
  } as unknown as HostRepository & {
    acquireSnmpHostLease: ReturnType<typeof vi.fn>;
    renewSnmpHostLease: ReturnType<typeof vi.fn>;
    releaseSnmpHostLease: ReturnType<typeof vi.fn>;
  };
}

function okResult(hostId: string, interfaces: number): SelectivePollResult {
  return {
    hostId,
    polledAt: new Date().toISOString(),
    interfacesRequested: interfaces,
    interfacesSampled: interfaces,
    samples: interfaces,
    baselines: 0,
    skipped: 0,
    requests: Math.ceil(interfaces / 4),
    retryAfterSeconds: null,
  };
}

function createService(handler?: (target: HostRecord, interfaceIds: readonly string[], options: unknown) => Promise<SelectivePollResult>) {
  const pollSelectiveTraffic = vi.fn(
    handler ?? (async (target: HostRecord, interfaceIds: readonly string[]) => okResult(target.id, interfaceIds.length)),
  );
  const service = {
    pollSelectiveTraffic,
    cancelHost: vi.fn(),
  } as unknown as SnmpService & { pollSelectiveTraffic: typeof pollSelectiveTraffic; cancelHost: ReturnType<typeof vi.fn> };
  return service;
}

function plan(hosts: SnmpSelectivePlan['hosts'], normalCadenceSeconds = 180): SnmpSelectivePlan {
  return { operator: 'IMPLANTAR', generatedAtMs: 1, normalCadenceSeconds, hosts };
}

function registryFor(current: () => SnmpSelectivePlan, now: () => number) {
  return new SelectiveCollectionRegistry({ load: async () => current(), refreshIntervalMs: 60_000, now });
}

/** Avança o relógio virtual em passos de `stepMs`, chamando `pollDue` e aguardando o poller ficar ocioso. */
async function drive(
  poller: SelectiveSnmpPoller,
  clock: { value: number },
  opts: { from: number; to: number; stepMs?: number },
): Promise<void> {
  const step = opts.stepMs ?? 1_000;
  for (let t = opts.from; t <= opts.to; t += step) {
    clock.value = t;
    await poller.pollDue(t);
    await poller.waitForIdle();
  }
}

describe('SelectiveCollectionRegistry — plano e ownership', () => {
  it('carrega, revalida por intervalo e preserva o último plano válido em falha', async () => {
    let clock = 1_000;
    let current = plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a', 'b'] }] }]);
    let fail = false;
    const registry = new SelectiveCollectionRegistry({
      load: async () => {
        if (fail) throw new Error('banco indisponível');
        return current;
      },
      refreshIntervalMs: 10_000,
      now: () => clock,
    });
    expect(registry.ownedInterfaceIds('h1').size).toBe(0);
    await registry.refreshIfDue(clock);
    expect([...registry.ownedInterfaceIds('h1')].sort()).toEqual(['a', 'b']);
    expect(registry.ownedInterfaceIds('h2').size).toBe(0);
    expect(registry.snapshot()).toMatchObject({ operator: 'IMPLANTAR', hosts: 1, groups: 1, interfaces: 2, lastError: null });

    // Antes do intervalo não recarrega.
    current = plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]);
    clock = 5_000;
    await registry.refreshIfDue(clock);
    expect(registry.ownedInterfaceIds('h1').size).toBe(2);

    // Depois do intervalo recarrega.
    clock = 12_000;
    await registry.refreshIfDue(clock);
    expect([...registry.ownedInterfaceIds('h1')]).toEqual(['a']);

    // Falha mantém o último plano conhecido (nunca esvazia a propriedade).
    fail = true;
    await registry.refresh();
    expect([...registry.ownedInterfaceIds('h1')]).toEqual(['a']);
    expect(registry.snapshot().lastError).toContain('banco indisponível');

    fail = false;
    await registry.refresh();
    expect(registry.snapshot().lastError).toBeNull();
  });
});

describe('SelectiveSnmpPoller — grade determinística por (host, cadência)', () => {
  it('executa cada grupo na sua cadência (60 s), sem sobreposição no mesmo host e com fase distribuída', async () => {
    let clock = 1_000;
    const hosts = [host('h1'), host('h2'), host('h3')];
    const repo = createRepository(hosts);
    const service = createService();
    const registry = registryFor(
      () =>
        plan([
          { hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] },
          { hostId: 'h2', groups: [{ cadenceSeconds: 60, interfaceIds: ['b'] }] },
          { hostId: 'h3', groups: [{ cadenceSeconds: 60, interfaceIds: ['c'] }] },
        ]),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 4,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    const starts: number[] = [];
    const original = service.pollSelectiveTraffic.getMockImplementation()!;
    service.pollSelectiveTraffic.mockImplementation(async (target, ids) => {
      starts.push(now.value);
      return original(target, ids, {});
    });

    await drive(poller, now, { from: 1_000, to: 181_000 });
    expect(starts).toHaveLength(9); // 3 hosts × 3 ciclos em 180 s
    const byHost = new Map<string, number[]>();
    for (const call of service.pollSelectiveTraffic.mock.calls) {
      const list = byHost.get((call[0] as HostRecord).id) ?? [];
      list.push(starts[service.pollSelectiveTraffic.mock.calls.indexOf(call)]!);
      byHost.set((call[0] as HostRecord).id, list);
    }
    for (const [, times] of byHost) {
      expect(times).toHaveLength(3);
      expect(times[1]! - times[0]!).toBe(60_000);
      expect(times[2]! - times[1]!).toBe(60_000);
    }
    // Fases determinísticas distintas espalham o primeiro ciclo entre os hosts.
    const firsts = [...byHost.values()].map((times) => times[0]!);
    expect(new Set(firsts).size).toBe(3);

    const snapshot = poller.snapshot();
    expect(snapshot.groups).toBe(3);
    expect(snapshot.hosts.every((item) => item.interfaces === 1)).toBe(true);
  });

  it('mantém grupos de cadências distintas no mesmo host (60 s e 120 s) sem sobrepor', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    let active = 0;
    let maxActive = 0;
    const calls: Array<{ cadence: number; ids: string[]; at: number }> = [];
    const service = createService(async (target, ids) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const cadence = ids.includes('a') ? 60 : 120;
      calls.push({ cadence, ids: [...ids], at: clock });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      active -= 1;
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(
      () =>
        plan([
          {
            hostId: 'h1',
            groups: [
              { cadenceSeconds: 60, interfaceIds: ['a'] },
              { cadenceSeconds: 120, interfaceIds: ['b', 'c'] },
            ],
          },
        ]),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 2,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    await drive(poller, now, { from: 1_000, to: 241_000 });
    expect(maxActive).toBe(1);
    const fast = calls.filter((call) => call.cadence === 60);
    const slow = calls.filter((call) => call.cadence === 120);
    expect(fast).toHaveLength(4);
    expect(slow).toHaveLength(2);
    expect(slow.every((call) => call.ids.join(',') === 'b,c')).toBe(true);
    for (const call of calls) expect(service.pollSelectiveTraffic.mock.calls.length).toBeGreaterThan(0);
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.groups.map((group) => group.cadenceSeconds).sort((x, y) => x - y)).toEqual([60, 120]);
    expect(snapshot.interfaces).toBe(3);
  });

  it('nunca sobrepõe a coleta do mesmo host quando o POLL normal detém a trava (hostLock)', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    const service = createService();
    const lock = new HostBusyLock();
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      hostLock: lock,
      now: () => now.value,
    });
    const release = lock.tryLock('h1');
    expect(release).not.toBeNull();
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).not.toHaveBeenCalled();
    const due = poller.snapshot().hosts[0]!.groups[0]!.nextDueAt;
    expect(due).toBeGreaterThan(now.value);

    release!();
    now.value = due;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(1);
  });

  it('limita a concorrência pelo pool global de workers', async () => {
    let clock = 1_000;
    const hosts = [host('h1'), host('h2'), host('h3'), host('h4')];
    const repo = createRepository(hosts);
    let active = 0;
    let maxActive = 0;
    const service = createService(async (target, ids) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return okResult(target.id, ids.length);
    });
    const limiter = new HostSlotLimiter(2);
    const registry = registryFor(
      () => plan(hosts.map((item) => ({ hostId: item.id, groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }))),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 2,
      hostLimiter: limiter,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(maxActive).toBe(2);
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(4);
    expect(limiter.snapshot().active).toBe(0);
  });

  it('emite métricas de execução com cadência, interfaces, requisições e amostras', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    const service = createService(async (target, ids) => ({
      hostId: target.id,
      polledAt: '2026-12-20T12:00:00.000Z',
      interfacesRequested: ids.length,
      interfacesSampled: ids.length,
      samples: ids.length,
      baselines: 1,
      skipped: 0,
      requests: 2,
      retryAfterSeconds: null,
    }));
    const metrics: SelectiveHostRunMetric[] = [];
    const registry = registryFor(
      () => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a', 'b', 'c', 'd', 'e'] }] }]),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      hostId: 'h1',
      task: 'POLL_SELECTIVE',
      cadenceSeconds: 60,
      interfaces: 5,
      outcome: 'OK',
      failures: 0,
      requests: 2,
      samples: 5,
      baselines: 1,
      skipped: 0,
      observedIntervalMs: null,
    });
    const snapshot = poller.snapshot().hosts[0]!;
    expect(snapshot.groups[0]).toMatchObject({ lastRequests: 2, lastSamples: 5, lastBaselines: 1, lastOutcome: 'OK' });
    expect(snapshot.groups[0]!.nextDueAt).toBeGreaterThan(metrics[0]!.startedAt);
  });

  it('respeita a allowlist de hosts do piloto', async () => {
    const clock = { value: 1_000 };
    const hosts = [host('h1'), host('h2')];
    const repo = createRepository(hosts);
    const service = createService();
    const registry = registryFor(
      () =>
        plan([
          { hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] },
          { hostId: 'h2', groups: [{ cadenceSeconds: 60, interfaceIds: ['b'] }] },
        ]),
      () => clock.value,
    );
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 2,
      jitterRatio: 0,
      leaseEnabled: false,
      hostAllowlist: ['h1'],
      now: () => clock.value,
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(1);
    expect((service.pollSelectiveTraffic.mock.calls[0]![0] as HostRecord).id).toBe('h1');
    expect(poller.snapshot().hosts.map((item) => item.hostId)).toEqual(['h1']);
  });
});

describe('SelectiveSnmpPoller — falhas, slots perdidos e lease', () => {
  it('descarta slots perdidos após um ciclo lento, sem rajada de recuperação', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    let calls = 0;
    let releaseSlow: (() => void) | null = null;
    const service = createService(async (target, ids) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
      }
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    const startedAt = now.value;
    const running = poller.runOnce();
    for (let i = 0; i < 50 && !releaseSlow; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(releaseSlow).not.toBeNull();
    // O ciclo começa no slot T0; o host fica ocupado por 150 s (2,5 intervalos).
    now.value = startedAt + 150_000;
    releaseSlow!();
    await running;
    await poller.waitForIdle();
    const group = poller.snapshot().hosts[0]!.groups[0]!;
    // Próximo slot = primeiro múltiplo da grade estritamente após finishedAt + guarda (1 s).
    expect(group.nextDueAt).toBeGreaterThanOrEqual(now.value + 1_000);
    expect(group.nextDueAt).toBeLessThanOrEqual(now.value + 60_000 + 1_000);
    expect(group.nextDueAt % 60_000).toBe(group.plannedDueAt % 60_000);
    // Nada é disparado no mesmo instante (sem rajada).
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(calls).toBe(1);
    // No slot seguinte executa normalmente.
    now.value = group.nextDueAt;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(calls).toBe(2);
  });

  it('reancora a grade quando o ciclo atrasa e o próximo slot cairia antes do intervalo mínimo de amostra', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    let calls = 0;
    let releaseSlow: (() => void) | null = null;
    const service = createService(async (target, ids) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
      }
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    const running = poller.runOnce();
    for (let i = 0; i < 50 && !releaseSlow; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    // Ciclo atrasa 20 s (ex.: espera por vaga): o próximo slot da grade cairia só 40 s após esta amostra,
    // abaixo do mínimo de 45 s do serviço (a amostra seria descartada e o intervalo dobraria).
    now.value += 20_000;
    releaseSlow!();
    await running;
    await poller.waitForIdle();
    const group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.plannedDueAt).toBe(now.value + 60_000);
    expect(group.nextDueAt).toBe(now.value + 60_000);
  });

  it('mantém a grade absoluta quando o atraso é pequeno (próximo slot segue acima do mínimo de amostra)', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    let calls = 0;
    let releaseSlow: (() => void) | null = null;
    const service = createService(async (target, ids) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
      }
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    const startedAt = now.value;
    const running = poller.runOnce();
    for (let i = 0; i < 50 && !releaseSlow; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    now.value += 10_000; // 10 s de atraso: próximo slot fica 50 s após a amostra (≥ 45 s) → grade preservada
    releaseSlow!();
    await running;
    await poller.waitForIdle();
    const group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.plannedDueAt).toBe(startedAt + 60_000);
    expect(group.nextDueAt).toBe(startedAt + 60_000);
  });

  it('aplica backoff em erro e retoma a grade determinística no sucesso', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    const metrics: SelectiveHostRunMetric[] = [];
    let fail = true;
    const service = createService(async (target, ids) => {
      if (fail) throw new Error('timeout SNMP');
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      errorBackoffBaseMs: 5_000,
      maxBackoffMs: 40_000,
      now: () => now.value,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(metrics[0]).toMatchObject({ outcome: 'ERROR', failures: 1 });
    let group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.nextDueAt).toBe(now.value + 5_000);
    expect(group.failures).toBe(1);

    // Segunda falha: backoff dobra (10 s).
    now.value = group.nextDueAt;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.failures).toBe(2);
    expect(group.nextDueAt).toBe(now.value + 10_000);

    // Sucesso zera falhas e volta à grade de 60 s.
    fail = false;
    now.value = group.nextDueAt;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.failures).toBe(0);
    expect(group.lastOutcome).toBe('OK');
    expect(group.nextDueAt).toBeGreaterThanOrEqual(now.value + 1);
  });

  it('nega coleta quando outro processo detém o lease (SKIPPED, sem falha) e libera o lease no sucesso', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    repo.acquireSnmpHostLease.mockResolvedValueOnce(false).mockResolvedValue(true);
    const metrics: SelectiveHostRunMetric[] = [];
    const service = createService();
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseRetryMs: 5_000,
      errorBackoffBaseMs: 2_000,
      now: () => now.value,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).not.toHaveBeenCalled();
    expect(repo.releaseSnmpHostLease).not.toHaveBeenCalled();
    expect(metrics[0]).toMatchObject({ outcome: 'SKIPPED', failures: 0 });
    const groupAfterSkip = poller.snapshot().hosts[0]!.groups[0]!;
    expect(groupAfterSkip.nextDueAt).toBe(now.value + 5_000);

    now.value = groupAfterSkip.nextDueAt;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(1);
    const owner = repo.releaseSnmpHostLease.mock.calls[0]![1] as string;
    expect(owner).toContain(':SELECTIVE:60:');
    expect(repo.releaseSnmpHostLease).toHaveBeenCalledWith('h1', owner);
  });

  it('isola timeout: cancela a consulta, invalida o fence e libera o lease', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    let capturedGuard: { assertHeld(): Promise<void> } | undefined;
    const service = createService(async () => {
      await new Promise<void>(() => undefined);
      throw new Error('inalcançável');
    });
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      hostTimeoutMs: 25,
      now: () => now.value,
    });
    const original = service.pollSelectiveTraffic.getMockImplementation()!;
    service.pollSelectiveTraffic.mockImplementation(async (target, ids, options) => {
      capturedGuard = (options as { leaseGuard?: { assertHeld(): Promise<void> } }).leaseGuard;
      return original(target, ids, options);
    });
    await poller.runOnce();
    await poller.waitForIdle();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const group = poller.snapshot().hosts[0]!.groups[0]!;
    expect(group.lastOutcome).toBe('TIMEOUT');
    expect(group.failures).toBe(1);
    expect(service.cancelHost).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1' }));
    expect(repo.releaseSnmpHostLease).toHaveBeenCalledWith('h1', expect.stringContaining(':SELECTIVE:60:'));
    expect(capturedGuard).toBeDefined();
    await expect(capturedGuard!.assertHeld()).rejects.toThrow();
  });
});

describe('SelectiveSnmpPoller — reconciliação com o plano', () => {
  it('aplica mudanças de membros, remoção de grupo/host e inclusão de novo host sem reiniciar', async () => {
    let clock = 1_000;
    const hosts = [host('h1'), host('h2'), host('h3')];
    const repo = createRepository(hosts);
    const service = createService();
    let current = plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]);
    const registry = registryFor(() => current, () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 2,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    await poller.runOnce();
    await poller.waitForIdle();
    expect(poller.snapshot().hosts.map((item) => item.hostId)).toEqual(['h1']);
    expect(service.pollSelectiveTraffic.mock.calls[0]![1]).toEqual(['a']);

    // Novo membro no grupo existente: mesma grade, próxima execução antecipada, com a lista nova.
    current = plan([
      { hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a', 'a2'] }] },
      { hostId: 'h2', groups: [{ cadenceSeconds: 120, interfaceIds: ['b'] }] },
    ]);
    await registry.refresh();
    now.value += 1_000;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    const afterReconcile = poller.snapshot();
    expect(afterReconcile.hosts.map((item) => item.hostId).sort()).toEqual(['h1', 'h2']);
    expect(afterReconcile.hosts.find((item) => item.hostId === 'h1')!.groups[0]!.interfaces).toBe(2);
    // A membresia nova mantém a grade, mas é consultada no próximo tick (antecipação limitada a now+1).
    const due = afterReconcile.hosts.find((item) => item.hostId === 'h1')!.groups[0]!.nextDueAt;
    now.value = Math.max(now.value, due);
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic.mock.calls.at(-1)![1]).toEqual(['a', 'a2']);

    // Remoção do host h2 e do grupo de h1: estado é limpo no próximo tick.
    current = plan([{ hostId: 'h3', groups: [{ cadenceSeconds: 60, interfaceIds: ['c'] }] }]);
    await registry.refresh();
    now.value += 1_000;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    const afterRemove = poller.snapshot();
    expect(afterRemove.hosts.map((item) => item.hostId)).toEqual(['h3']);
    expect(registry.ownedInterfaceIds('h1').size).toBe(0);
    expect([...registry.ownedInterfaceIds('h3')]).toEqual(['c']);
  });

  it('executa o host existente com o mesmo grupo sem perturbar a grade quando o plano não muda', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const repo = createRepository(hosts);
    const service = createService();
    const registry = registryFor(() => plan([{ hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]), () => clock);
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    await poller.runOnce();
    await poller.waitForIdle();
    const firstNext = poller.snapshot().hosts[0]!.groups[0]!.nextDueAt;
    // Plano revalidado (mesmo conteúdo) não altera nextDueAt.
    await registry.refresh();
    now.value += 1_000;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(poller.snapshot().hosts[0]!.groups[0]!.nextDueAt).toBe(firstNext);
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(1);
  });
});

describe('SelectiveSnmpPoller — prioridade sobre o poller normal (anti-starvation)', () => {
  it('informa vagas, hosts vencidos e hosts com grupo a vencer ao poller normal; zera após executar ou parar', async () => {
    let clock = 1_000;
    const hosts = [host('h1'), host('h2'), host('h3')];
    const repo = createRepository(hosts);
    const service = createService();
    const lock = new HostBusyLock();
    const registry = registryFor(
      () => plan(hosts.map((item) => ({ hostId: item.id, groups: [{ cadenceSeconds: 60, interfaceIds: [item.id] }] }))),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 2,
      jitterRatio: 0,
      leaseEnabled: false,
      hostLock: lock,
      auxLeadMs: 0,
      now: () => now.value,
    });
    await poller.pollDue(now.value);
    expect(poller.higherPriorityDemand(now.value)).toEqual({
      slots: 0,
      hostIds: new Set(),
      auxHoldHostIds: new Set(),
    });

    now.value = 120_000; // todos os grupos vencidos
    expect(poller.higherPriorityDemand(now.value)).toEqual({
      slots: 2,
      hostIds: new Set(['h1', 'h2', 'h3']),
      auxHoldHostIds: new Set(['h1', 'h2', 'h3']),
    });
    const release = lock.tryLock('h2')!;
    expect(poller.higherPriorityDemand(now.value)).toEqual({
      slots: 2,
      hostIds: new Set(['h1', 'h3']),
      auxHoldHostIds: new Set(['h1', 'h2', 'h3']),
    });
    release();

    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(2); // concorrência 2; o 3º host segue vencido
    const pending = poller.higherPriorityDemand(now.value);
    expect(pending.slots).toBe(1);
    expect(pending.hostIds.size).toBe(1);
    expect(pending.auxHoldHostIds.size).toBe(1);
    now.value += 1;
    await poller.pollDue(now.value);
    await poller.waitForIdle();
    expect(service.pollSelectiveTraffic).toHaveBeenCalledTimes(3);
    expect(poller.higherPriorityDemand(now.value + 1)).toEqual({
      slots: 0,
      hostIds: new Set(),
      auxHoldHostIds: new Set(),
    });

    await poller.stop();
    expect(poller.higherPriorityDemand(now.value + 120_000)).toEqual({
      slots: 0,
      hostIds: new Set(),
      auxHoldHostIds: new Set(),
    });
  });

  it('antecipa em auxHoldHostIds os hosts com grupo a vencer dentro de auxLeadMs (sem bloquear o host inteiro)', async () => {
    let clock = 1_000;
    const hosts = [host('h1'), host('h2')];
    const repo = createRepository(hosts);
    const service = createService();
    const registry = registryFor(
      () =>
        plan([
          { hostId: 'h1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] },
          { hostId: 'h2', groups: [{ cadenceSeconds: 60, interfaceIds: ['b'] }] },
        ]),
      () => clock,
    );
    const now = { value: clock };
    const poller = new SelectiveSnmpPoller(repo, service, registry, {
      concurrency: 1,
      jitterRatio: 0,
      leaseEnabled: false,
      auxLeadMs: 20_000,
      now: () => now.value,
    });
    await poller.pollDue(now.value);
    const due = Object.fromEntries(
      poller.snapshot().hosts.map((item) => [item.hostId, item.groups[0]!.nextDueAt]),
    ) as Record<string, number>;
    const earliestHost = due.h1! <= due.h2! ? 'h1' : 'h2';
    const earliestDue = Math.min(due.h1!, due.h2!);
    // Faltando 25 s para o vencimento mais próximo: ninguém está retido nem há vaga reservada.
    const before = poller.higherPriorityDemand(earliestDue - 25_000);
    expect(before.slots).toBe(0);
    expect(before.hostIds.size).toBe(0);
    expect(before.auxHoldHostIds.size).toBe(0);
    // Faltando 19 s: o host mais próximo entra em auxHoldHostIds (tarefas longas adiadas), sem vaga/host bloqueado.
    const near = poller.higherPriorityDemand(earliestDue - 19_000);
    expect(near.slots).toBe(0);
    expect(near.hostIds.size).toBe(0);
    expect(near.auxHoldHostIds.has(earliestHost)).toBe(true);
    // No vencimento: host reservado e vaga pedida.
    const dueNow = poller.higherPriorityDemand(earliestDue + 1);
    expect(dueNow.hostIds.has(earliestHost)).toBe(true);
    expect(dueNow.slots).toBe(1);
  });

  it('não sofre starvation quando o poller normal satura o pool: roda na vaga cedida antes da fila normal', async () => {
    let clock = 1_000;
    const normalHosts = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'p1'].map((id) => host(id));
    const limiter = new HostSlotLimiter(4);
    const lock = new HostBusyLock();
    let normalActive = 0;
    const normalCalls: string[] = [];
    const normalService = {
      pollHost: vi.fn(async (item: HostRecord) => {
        normalActive += 1;
        normalCalls.push(item.id);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        normalActive -= 1;
        return {};
      }),
      discoverAndPersistInterfaces: vi.fn(async () => []),
      pollAuxiliaryTask: vi.fn(async () => null),
      cancelHost: vi.fn(),
    } as unknown as SnmpService;
    const selCalls: string[] = [];
    const selService = createService(async (target, ids) => {
      selCalls.push(target.id);
      return okResult(target.id, ids.length);
    });
    const registry = registryFor(
      () =>
        plan([
          { hostId: 'p1', groups: [{ cadenceSeconds: 60, interfaceIds: ['x'] }] },
          { hostId: 'n5', groups: [{ cadenceSeconds: 60, interfaceIds: ['y'] }] },
        ]),
      () => clock,
    );
    const now = { value: clock };
    const sel = new SelectiveSnmpPoller(createRepository([host('p1'), host('n5')]), selService, registry, {
      concurrency: 2,
      jitterRatio: 0,
      leaseEnabled: false,
      hostLimiter: limiter,
      hostLock: lock,
      now: () => now.value,
    });
    const normal = new ParallelSnmpPoller(createRepository(normalHosts), normalService, 1_000, {
      concurrency: 4,
      trafficIntervalMs: 1_000,
      hostLimiter: limiter,
      hostLock: lock,
      higherPriorityDemand: (t) => sel.higherPriorityDemand(t),
      separateDiscovery: false,
      separateAuxiliary: false,
      jitterRatio: 0,
      leaseEnabled: false,
      now: () => now.value,
    });
    await sel.pollDue(now.value);
    await normal.pollDue(now.value);
    expect(limiter.snapshot().active).toBe(0);

    const dueAt = Math.max(
      ...sel.snapshot().hosts.map((item) => item.groups[0]!.nextDueAt),
      2_500,
    );
    now.value = dueAt;
    await normal.pollDue(now.value);
    // Demanda seletiva vencida: poller normal usa só 2 dos 4 workers e não toca nos hosts reservados.
    expect(normalActive).toBe(2);
    expect(limiter.snapshot().active).toBe(2);
    expect(normalCalls).not.toContain('p1');
    expect(normalCalls).not.toContain('n5');

    // Sem esperar a fila normal esvaziar, a coleta seletiva roda imediatamente nas vagas reservadas.
    await sel.pollDue(now.value);
    await sel.waitForIdle();
    expect(selCalls.sort()).toEqual(['n5', 'p1']);
    expect(normalCalls.length).toBe(2);

    await normal.waitForIdle();
    for (let i = 0; i < 4; i += 1) {
      await normal.pollDue(now.value);
      await normal.waitForIdle();
    }
    expect(normalCalls).toHaveLength(8);
    expect([...normalCalls].sort()).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'p1']);
    expect(limiter.snapshot().active).toBe(0);
    expect(lock.snapshot().locked).toEqual([]);
  });
});
