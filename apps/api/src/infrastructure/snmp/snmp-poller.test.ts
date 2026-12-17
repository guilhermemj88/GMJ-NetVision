import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SnmpService } from './snmp-service';
import { SnmpPoller, type SnmpHostRunMetric } from './snmp-poller';

function host(id: string, overrides: Record<string, unknown> = {}): HostRecord {
  return {
    id,
    hostname: `${id}.example.net`,
    snmpEnabled: true,
    snmp: { credentialConfigured: true },
    interfaces: [],
    lastDiscoveryAt: null,
    ...overrides,
  } as unknown as HostRecord;
}

function createRepository(hosts: HostRecord[]): HostRepository {
  return {
    listHosts: vi.fn(async () => hosts),
    updateSourceHealth: vi.fn(async () => undefined),
  } as unknown as HostRepository;
}

function createService(handlers: {
  pollHost?: (host: HostRecord, options?: unknown) => Promise<unknown>;
  discoverAndPersistInterfaces?: (host: HostRecord) => Promise<unknown>;
}): SnmpService {
  return {
    pollHost: vi.fn(handlers.pollHost ?? (async () => ({}))),
    discoverAndPersistInterfaces: vi.fn(handlers.discoverAndPersistInterfaces ?? (async () => [])),
  } as unknown as SnmpService;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('SnmpPoller', () => {
  it('mantém a varredura sequencial original quando a feature flag está desligada', async () => {
    const hosts = [host('h1'), host('h2'), host('h3')];
    let active = 0;
    let maxActive = 0;
    const calls: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        calls.push(item.id);
        await delay(5);
        active -= 1;
        return {};
      },
    });
    const poller = new SnmpPoller(createRepository(hosts), service, 100, { parallelEnabled: false });
    await poller.runOnce();
    expect(maxActive).toBe(1);
    expect(calls).toEqual(['h1', 'h2', 'h3']);
    expect(service.pollHost).toHaveBeenCalledWith(hosts[0]);
  });

  it('limita a concorrência por host sem sobrepor o mesmo equipamento', async () => {
    const hosts = [host('h1'), host('h2'), host('h3'), host('h4'), host('h5')];
    let active = 0;
    let maxActive = 0;
    const activePerHost = new Map<string, number>();
    const maxPerHost = new Map<string, number>();
    const metrics: SnmpHostRunMetric[] = [];
    const service = createService({
      pollHost: async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const current = (activePerHost.get(item.id) ?? 0) + 1;
        activePerHost.set(item.id, current);
        maxPerHost.set(item.id, Math.max(maxPerHost.get(item.id) ?? 0, current));
        await delay(10);
        activePerHost.set(item.id, (activePerHost.get(item.id) ?? 1) - 1);
        active -= 1;
        return {};
      },
    });
    const poller = new SnmpPoller(createRepository(hosts), service, 100, {
      parallelEnabled: true,
      separateDiscovery: false,
      concurrency: 2,
      jitterRatio: 0,
      onHostRun: (metric) => metrics.push(metric),
    });
    await poller.runOnce();
    expect(maxActive).toBe(2);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect([...activePerHost.values()].every((value) => value === 0)).toBe(true);
    expect([...maxPerHost.values()].every((value) => value <= 1)).toBe(true);
    expect(metrics).toHaveLength(5);
    expect(metrics.every((metric) => metric.task === 'POLL' && metric.outcome === 'OK')).toBe(true);
    expect(metrics.every((metric) => typeof metric.durationMs === 'number')).toBe(true);
  });

  it('isola host lento por timeout, marca falha e aguarda o poll bruto antes de repetir', async () => {
    let clock = 1_000;
    let releaseSlow: (() => void) | null = null;
    const hosts = [host('slow'), host('fast')];
    const calls = new Map<string, number>();
    const service = createService({
      pollHost: async (item) => {
        const attempt = (calls.get(item.id) ?? 0) + 1;
        calls.set(item.id, attempt);
        if (item.id === 'slow' && attempt === 1) {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve;
          });
        }
        return {};
      },
    });
    const repository = createRepository(hosts);
    const poller = new SnmpPoller(repository, service, 100, {
      parallelEnabled: true,
      separateDiscovery: false,
      concurrency: 2,
      hostTimeoutMs: 20,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    expect(calls.get('fast')).toBe(1);
    expect(calls.get('slow')).toBe(1);
    const slow = poller.snapshot().hosts.find((item) => item.hostId === 'slow');
    expect(slow).toMatchObject({ lastOutcome: 'TIMEOUT', failures: 1, busy: true });
    expect(repository.updateSourceHealth).toHaveBeenCalledWith(
      'slow',
      expect.objectContaining({ source: 'SNMP', state: 'TIMEOUT' }),
    );

    clock = 2_000;
    await poller.pollDue(clock);
    expect(calls.get('slow')).toBe(1);

    expect(releaseSlow).not.toBeNull();
    releaseSlow!();
    await waitTick();
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(calls.get('slow')).toBe(2);
    expect(poller.snapshot().hosts.find((item) => item.hostId === 'slow')).toMatchObject({
      lastOutcome: 'OK',
      failures: 0,
      busy: false,
    });
  });

  it('separa a descoberta IF-MIB do poll de contadores no modo paralelo', async () => {
    const target = host('h1', { lastDiscoveryAt: '2020-01-01T00:00:00.000Z' });
    const order: string[] = [];
    const service = createService({
      discoverAndPersistInterfaces: async () => {
        order.push('discovery');
        await delay(1);
        return [];
      },
      pollHost: async (_item, options) => {
        order.push('poll');
        expect(options).toEqual({ skipInterfaceDiscovery: true });
        return {};
      },
    });
    const poller = new SnmpPoller(createRepository([target]), service, 60_000, {
      parallelEnabled: true,
      separateDiscovery: true,
      jitterRatio: 0,
      now: () => 1_000,
    });
    await poller.runOnce();
    expect(order).toEqual(['discovery', 'poll']);
    expect(service.discoverAndPersistInterfaces).toHaveBeenCalledTimes(1);
    expect(service.pollHost).toHaveBeenCalledTimes(1);
  });

  it('prioriza hosts críticos configurados sem exceder a concorrência', async () => {
    const hosts = [host('h1'), host('h2'), host('critical')];
    const order: string[] = [];
    const service = createService({
      pollHost: async (item) => {
        order.push(item.id);
        await delay(1);
        return {};
      },
    });
    const poller = new SnmpPoller(createRepository(hosts), service, 100, {
      parallelEnabled: true,
      separateDiscovery: false,
      concurrency: 1,
      priorityHostIds: ['critical'],
      jitterRatio: 0,
    });
    await poller.runOnce();
    expect(order[0]).toBe('critical');
    expect(order).toHaveLength(3);
  });

  it('agenda cada host de forma independente respeitando o próximo prazo', async () => {
    let clock = 1_000;
    const hosts = [host('h1')];
    const service = createService({
      pollHost: async () => {
        await delay(1);
        return {};
      },
    });
    const poller = new SnmpPoller(createRepository(hosts), service, 100, {
      parallelEnabled: true,
      separateDiscovery: false,
      jitterRatio: 0,
      now: () => clock,
      random: () => 0,
    });
    await poller.runOnce();
    expect(service.pollHost).toHaveBeenCalledTimes(1);

    clock = 1_050;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(1);

    clock = 1_200;
    await poller.pollDue(clock);
    await poller.waitForIdle();
    expect(service.pollHost).toHaveBeenCalledTimes(2);
  });

  it('expõe opções default seguras: paralelo desligado e concorrência limitada', () => {
    const poller = new SnmpPoller(createRepository([]), createService({}), 60_000);
    expect(poller.snapshot()).toMatchObject({ parallelEnabled: false, concurrency: 4, active: 0 });
  });

  it('ignora hosts sem SNMP habilitado ou credencial', async () => {
    const hosts = [
      host('off', { snmpEnabled: false }),
      host('nocred', { snmp: { credentialConfigured: false } }),
      host('ok'),
    ];
    const service = createService({});
    const poller = new SnmpPoller(createRepository(hosts), service, 100, {
      parallelEnabled: true,
      separateDiscovery: false,
    });
    await poller.runOnce();
    expect(service.pollHost).toHaveBeenCalledTimes(1);
    expect(service.pollHost).toHaveBeenCalledWith(hosts[2], {});
  });
});
