import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import type { DeviceMetricSampleInput, HostRepository, InterfaceMetricSampleInput } from '../persistence/host-repository';
import { SnmpService, type SelectiveTrafficOwnership } from './snmp-service';
import { SnmpLeaseLostError } from './snmp-lease';
import { BASELINE_ONLY_RATE_BPS } from './traffic-rate';
import { ETHERLIKE_FCS_OIDS } from './etherlike-oids';
import { GENERIC_INTERFACE_OIDS, GENERIC_LEGACY_COUNTER_OIDS } from './profiles/generic-oids';

function host(overrides: Partial<HostRecord> = {}): HostRecord {
  const timestamp = new Date().toISOString();
  return {
    id: 'test-1',
    name: 'Test Device',
    hostname: 'test.example.com',
    ip: '192.168.1.1',
    vendor: 'Generic',
    model: 'Device',
    status: 'UP',
    deviceType: 'router',
    site: 'Test Site',
    source: 'MANUAL',
    discoveryMethod: 'MANUAL',
    uptimeSeconds: 0,
    updatedAt: timestamp,
    displayName: 'Test Device',
    managementIp: '192.168.1.1',
    description: 'Test',
    notes: '',
    origin: 'MANUAL',
    useZabbix: false,
    zabbix: null,
    sshEnabled: false,
    ssh: null,
    snmpEnabled: false,
    snmp: null,
    sourceHealth: {
      ZABBIX: { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
      SSH: { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
      SNMP: { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
    },
    lastPollingAt: null,
    lastDiscoveryAt: null,
    mapIds: [],
    mapCount: 0,
    createdAt: timestamp,
    interfaces: [],
    ...overrides,
  } as HostRecord;
}

function networkInterface(name: string, ifIndex: number, speedBps = 10_000_000_000) {
  return {
    id: `if-${ifIndex}`,
    deviceId: 'test-1',
    name,
    alias: '',
    description: name,
    ifIndex,
    mac: '',
    mtu: 1500,
    speedBps,
    adminStatus: 'UP' as const,
    operStatus: 'UP' as const,
    rxBps: 0,
    txBps: 0,
    rxUtilization: 0,
    txUtilization: 0,
    rxErrors: 0,
    txErrors: 0,
    rxDiscards: 0,
    txDiscards: 0,
    dataSources: ['SNMP' as const],
  };
}

function snmpHost(interfaces: HostRecord['interfaces'], overrides: Partial<HostRecord> = {}): HostRecord {
  return host({
    interfaces,
    lastDiscoveryAt: new Date().toISOString(),
    snmpEnabled: true,
    snmp: {
      version: 'SNMP_V2C',
      host: '192.168.1.1',
      port: 161,
      username: '',
      securityLevel: 'NO_AUTH_NO_PRIV',
      authProtocol: null,
      privacyProtocol: null,
      credentialConfigured: true,
    },
    ...overrides,
  });
}

function repository(credentials: { community?: string } | null = { community: 'public' }): HostRepository {
  return {
    listHosts: vi.fn().mockResolvedValue([]),
    getHost: vi.fn().mockResolvedValue(null),
    updateSourceHealth: vi.fn().mockResolvedValue(undefined),
    getDecryptedSnmpCredentials: vi.fn().mockResolvedValue(credentials),
    getLatestCounterSnapshots: vi.fn().mockResolvedValue(new Map()),
    updateInterfaceStatuses: vi.fn().mockResolvedValue([]),
    saveSnmpPoll: vi.fn().mockResolvedValue(undefined),
    saveInterfaceMetricSamples: vi.fn().mockResolvedValue(undefined),
  } as unknown as HostRepository;
}

function stubInternals(service: SnmpService): void {
  const internals = service as unknown as Record<string, unknown> & {
    profileMetrics?: { collect?: (...args: unknown[]) => Promise<unknown> };
  };
  if (typeof internals.profileMetrics?.collect === 'function') internals.profileMetrics.collect = async () => ({});
  internals.refreshOpticalPower = async () => null;
  internals.refreshMpls = async () => undefined;
  internals.refreshPpp = async () => undefined;
  internals.refreshBgp = async () => undefined;
  internals.discoverAndPersistInterfaces = async () => undefined;
}

type FakeClient = {
  get: ReturnType<typeof vi.fn>;
  walk: ReturnType<typeof vi.fn>;
};

function fakeClient(handler: (oids: string[]) => Array<{ oid: string; value: unknown }>): FakeClient {
  return {
    get: vi.fn(async (_host: string, oids: string[]) => handler(oids)),
    walk: vi.fn(async () => []),
  };
}

function installClient(service: SnmpService, client: FakeClient): FakeClient {
  (service as unknown as { client: unknown }).client = client;
  return client;
}

/** Octetos para sustentar `bps` em `seconds`. */
function octetsFor(bps: number, seconds = 60): bigint {
  return BigInt(Math.round((bps * seconds) / 8));
}

function previousSnapshot(ifIndex: number, timestamp: Date, overrides: Record<string, unknown> = {}) {
  return {
    interfaceId: `if-${ifIndex}`,
    ifIndex,
    timestamp,
    inOctets: 0n,
    outOctets: 0n,
    counterWidth: 64 as const,
    counterSource: 'HC',
    inErrors: 0n,
    outErrors: 0n,
    inDiscards: 0n,
    outDiscards: 0n,
    fcsErrors: null,
    ...overrides,
  };
}

const HC_IN = GENERIC_INTERFACE_OIDS.ifHCInOctets;
const HC_OUT = GENERIC_INTERFACE_OIDS.ifHCOutOctets;
const LEG_IN = GENERIC_LEGACY_COUNTER_OIDS.ifInOctets;
const LEG_OUT = GENERIC_LEGACY_COUNTER_OIDS.ifOutOctets;

describe('SnmpService.pollSelectiveTraffic — GET direcionado, agrupado e sem WALK', () => {
  it('agrupa até 4 interfaces por GET (6 OIDs cada), calcula a taxa e grava apenas InterfaceMetricSample', async () => {
    const now = new Date();
    const interfaces = [1, 2, 3, 4, 5].map((ifIndex) => networkInterface(`Eth-Trunk${ifIndex}`, ifIndex));
    const repo = repository();
    const previous = new Map(
      [1, 2, 3, 4, 5].map((ifIndex) => [ifIndex, previousSnapshot(ifIndex, new Date(now.getTime() - 60_000))]),
    );
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(previous);
    const inputOctets = octetsFor(1_000_000_000);
    const client = fakeClient((oids) =>
      oids.map((oid) => {
        if (oid.startsWith(`${HC_IN}.`)) return { oid, value: inputOctets.toString() };
        if (oid.startsWith(`${HC_OUT}.`)) return { oid, value: (inputOctets * 2n).toString() };
        return { oid, value: 0 };
      }),
    );
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      4,
    );
    installClient(service, client);
    const device = snmpHost(interfaces);

    const result = await service.pollSelectiveTraffic(device, ['if-1', 'if-2', 'if-3', 'if-4', 'if-5']);

    expect(client.walk).not.toHaveBeenCalled();
    expect(client.get).toHaveBeenCalledTimes(2); // 4 + 1 interfaces
    const firstOids = client.get.mock.calls[0]![1] as string[];
    const secondOids = client.get.mock.calls[1]![1] as string[];
    expect(firstOids).toHaveLength(24); // 4 interfaces × 6 OIDs
    expect(secondOids).toHaveLength(6);
    expect(firstOids).toContain(`${HC_IN}.1`);
    expect(firstOids).toContain(`${GENERIC_INTERFACE_OIDS.ifOutDiscards}.4`);
    expect(firstOids.some((oid) => oid.includes('FcsErrors'))).toBe(false);

    expect(result).toMatchObject({
      hostId: 'test-1',
      interfacesRequested: 5,
      interfacesSampled: 5,
      samples: 5,
      baselines: 0,
      skipped: 0,
      requests: 2,
    });
    expect(repo.saveSnmpPoll).not.toHaveBeenCalled();
    expect(repo.saveInterfaceMetricSamples).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    expect(saved).toHaveLength(5);
    expect(saved.map((sample) => sample.interfaceId)).toEqual(['if-1', 'if-2', 'if-3', 'if-4', 'if-5']);
    for (const sample of saved) {
      expect(sample.counterWidth).toBe(64);
      expect(sample.counterSource).toBe('HC');
      expect(sample.rxBps).toBeGreaterThan(900_000_000);
      expect(sample.rxBps).toBeLessThan(1_100_000_000);
      expect(sample.txBps).toBeGreaterThan(1_900_000_000);
      expect(sample.txBps).toBeLessThan(2_100_000_000);
    }
  });

  it('primeira leitura sem baseline estabelece o baseline com 0 bps (mesma semântica do POLL normal)', async () => {
    const repo = repository();
    const client = fakeClient((oids) =>
      oids.map((oid) => ({
        oid,
        value: oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`) ? '500000000' : 0,
      })),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([networkInterface('Eth-Trunk1', 1), networkInterface('Eth-Trunk2', 2)]);

    const result = await service.pollSelectiveTraffic(device, ['if-1', 'if-2']);

    expect(result).toMatchObject({ interfacesSampled: 2, samples: 2, baselines: 0, requests: 1 });
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    for (const sample of saved) {
      expect(sample.rxBps).toBe(0);
      expect(sample.txBps).toBe(0);
      expect(sample.inOctets).toBe(500_000_000n); // baseline = contador atual
    }
  });

  it('delta acima da capacidade (evidência) vira baseline sentinela, nunca tráfego impossível', async () => {
    const now = new Date();
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([[1, previousSnapshot(1, new Date(now.getTime() - 60_000))]]),
    );
    // 500 Gbps em 60 s numa interface de 10G.
    const huge = octetsFor(500_000_000_000);
    const client = fakeClient((oids) =>
      oids.map((oid) => ({ oid, value: oid.startsWith(`${HC_IN}.`) ? huge.toString() : oid.startsWith(`${HC_OUT}.`) ? '0' : 0 })),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const result = await service.pollSelectiveTraffic(snmpHost([networkInterface('Eth-Trunk1', 1, 10_000_000_000)]), ['if-1']);
    expect(result).toMatchObject({ samples: 1, baselines: 1 });
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    expect(saved[0]).toMatchObject({ rxBps: BASELINE_ONLY_RATE_BPS, txBps: BASELINE_ONLY_RATE_BPS });
  });

  it('sem Counter64 em nenhum alvo cai para o fallback legado explícito (Counter32/LEGACY)', async () => {
    const now = new Date();
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([[1, previousSnapshot(1, new Date(now.getTime() - 60_000), { counterWidth: 32, counterSource: 'LEGACY' })]]),
    );
    const client = fakeClient((oids) =>
      oids.map((oid) => {
        if (oid.startsWith(`${LEG_IN}.`)) return { oid, value: octetsFor(100_000_000).toString() };
        if (oid.startsWith(`${LEG_OUT}.`)) return { oid, value: octetsFor(50_000_000).toString() };
        if (oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`)) return { oid, value: null };
        return { oid, value: 0 };
      }),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([networkInterface('Eth-Trunk1', 1)]);

    const result = await service.pollSelectiveTraffic(device, ['if-1']);

    expect(result).toMatchObject({ interfacesSampled: 1, samples: 1, requests: 2 });
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    expect(saved[0]).toMatchObject({ counterWidth: 32, counterSource: 'LEGACY' });
    expect(saved[0]!.rxBps).toBeGreaterThan(90_000_000);
    expect(saved[0]!.rxBps).toBeLessThan(110_000_000);
  });

  it('ignora interfaces sem os dois sentidos; sem nenhum HC válido o fallback legado vazio não gera amostra', async () => {
    const now = new Date();
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [1, previousSnapshot(1, new Date(now.getTime() - 60_000))],
        [2, previousSnapshot(2, new Date(now.getTime() - 60_000))],
      ]),
    );
    const client = fakeClient((oids) =>
      oids
        .filter((oid) => !(oid === `${HC_OUT}.1`)) // interface 1 sem saída
        .map((oid) => {
          if (oid === `${HC_IN}.2`) return { oid, value: '18446744073709551615' }; // 2^64-1 (não persistível)
          if (oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`)) return { oid, value: octetsFor(1_000_000_000).toString() };
          return { oid, value: null }; // legado ausente também
        }),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([networkInterface('Eth-Trunk1', 1), networkInterface('Eth-Trunk2', 2)]);

    const result = await service.pollSelectiveTraffic(device, ['if-1', 'if-2']);
    expect(result).toMatchObject({ interfacesRequested: 2, interfacesSampled: 0, samples: 0, requests: 2 });
    expect(repo.saveInterfaceMetricSamples).not.toHaveBeenCalled();
  });

  it('com um alvo HC válido, ignora o alvo sem os dois sentidos ou com sentinela 2^64-1 (sem fallback nem zero falso)', async () => {
    const now = new Date();
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [1, previousSnapshot(1, new Date(now.getTime() - 60_000))],
        [2, previousSnapshot(2, new Date(now.getTime() - 60_000))],
        [3, previousSnapshot(3, new Date(now.getTime() - 60_000))],
      ]),
    );
    const client = fakeClient((oids) =>
      oids.map((oid) => {
        if (oid === `${HC_OUT}.2`) return { oid, value: null }; // interface 2 sem saída
        if (oid === `${HC_IN}.3`) return { oid, value: '18446744073709551615' }; // interface 3 sentinela
        if (oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`)) return { oid, value: octetsFor(1_000_000_000).toString() };
        return { oid, value: 0 };
      }),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([
      networkInterface('Eth-Trunk1', 1),
      networkInterface('Eth-Trunk2', 2),
      networkInterface('Eth-Trunk3', 3),
    ]);
    const result = await service.pollSelectiveTraffic(device, ['if-1', 'if-2', 'if-3']);
    expect(result).toMatchObject({ interfacesRequested: 3, interfacesSampled: 1, samples: 1, requests: 1 });
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    expect(saved.map((sample) => sample.interfaceId)).toEqual(['if-1']);
  });

  it('consulta FCS somente quando o histórico da interface suporta e calcula o delta', async () => {
    const now = new Date();
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([[1, previousSnapshot(1, new Date(now.getTime() - 60_000), { fcsErrors: 5n })]]),
    );
    const client = fakeClient((oids) =>
      oids.map((oid) => {
        if (oid.startsWith(`${ETHERLIKE_FCS_OIDS.hcFcsErrors}.`)) return { oid, value: '9' };
        if (oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`)) return { oid, value: octetsFor(1_000_000_000).toString() };
        return { oid, value: 0 };
      }),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([networkInterface('Eth-Trunk1', 1)]);
    const result = await service.pollSelectiveTraffic(device, ['if-1']);
    expect(result.requests).toBe(2); // contadores + FCS
    const saved = vi.mocked(repo.saveInterfaceMetricSamples!).mock.calls[0]![1] as InterfaceMetricSampleInput[];
    expect(saved[0]).toMatchObject({ fcsErrors: 9n, fcsErrorsDelta: 4n });
  });

  it('respeita o fence de lease: sem posse, nada é persistido', async () => {
    const repo = repository();
    const client = fakeClient((oids) =>
      oids.map((oid) => ({ oid, value: oid.startsWith(`${HC_IN}.`) || oid.startsWith(`${HC_OUT}.`) ? '1000000' : 0 })),
    );
    const service = new SnmpService(repo);
    installClient(service, client);
    const device = snmpHost([networkInterface('Eth-Trunk1', 1)]);
    await expect(
      service.pollSelectiveTraffic(device, ['if-1'], {
        leaseGuard: {
          assertHeld: async () => {
            throw new SnmpLeaseLostError();
          },
        },
      }),
    ).rejects.toBeInstanceOf(SnmpLeaseLostError);
    expect(repo.saveInterfaceMetricSamples).not.toHaveBeenCalled();
  });

  it('não consulta nada quando nenhuma interface pertence ao host', async () => {
    const repo = repository();
    const client = fakeClient(() => []);
    const service = new SnmpService(repo);
    installClient(service, client);
    const result = await service.pollSelectiveTraffic(snmpHost([networkInterface('Eth-Trunk1', 1)]), ['if-x']);
    expect(result).toMatchObject({ interfacesRequested: 1, interfacesSampled: 0, requests: 0 });
    expect(client.get).not.toHaveBeenCalled();
  });
});

describe('SnmpService.pollHost — propriedade única do tráfego (coleta seletiva x POLL normal)', () => {
  async function runPoll(ownership?: SelectiveTrafficOwnership) {
    const now = new Date();
    const interfaces = [networkInterface('Eth-Trunk1', 1), networkInterface('Eth-Trunk2', 2)];
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [1, previousSnapshot(1, new Date(now.getTime() - 60_000))],
        [2, previousSnapshot(2, new Date(now.getTime() - 60_000))],
      ]),
    );
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ownership,
    );
    stubInternals(service);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, { ifIndex: 1, adminStatus: 'UP', operStatus: 'UP' }],
        [2, { ifIndex: 2, adminStatus: 'UP', operStatus: 'UP' }],
      ]),
    );
    vi.spyOn(service as unknown as { collectSystem: () => Promise<DeviceMetricSampleInput> }, 'collectSystem').mockResolvedValue({
      timestamp: now,
    } as DeviceMetricSampleInput);
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            timestamp: now,
            inOctets: octetsFor(1_000_000_000),
            outOctets: octetsFor(1_000_000_000),
            counterWidth: 64,
            counterSource: 'HC',
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
            fcsErrors: null,
          },
        ],
        [
          2,
          {
            ifIndex: 2,
            timestamp: now,
            inOctets: octetsFor(2_000_000_000),
            outOctets: octetsFor(2_000_000_000),
            counterWidth: 64,
            counterSource: 'HC',
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
            fcsErrors: null,
          },
        ],
      ]),
    );
    const device = snmpHost(interfaces);
    const result = await service.pollHost(device, { skipInterfaceDiscovery: true, skipAuxiliary: true });
    const saved = vi.mocked(repo.saveSnmpPoll).mock.calls[0]![2] as InterfaceMetricSampleInput[];
    return { result, saved };
  }

  it('sem coleta seletiva, o POLL normal grava as duas interfaces', async () => {
    const { saved, result } = await runPoll();
    expect(saved.map((sample) => sample.interfaceId)).toEqual(['if-1', 'if-2']);
    expect(result.interfaceSamples).toBe(2);
  });

  it('com if-2 atribuída à coleta seletiva, o POLL normal não persiste tráfego dela (sem duplicidade nem rebase)', async () => {
    const ownership: SelectiveTrafficOwnership = {
      ownedInterfaceIds: (hostId) => (hostId === 'test-1' ? new Set(['if-2']) : new Set()),
    };
    const { saved, result } = await runPoll(ownership);
    expect(saved.map((sample) => sample.interfaceId)).toEqual(['if-1']);
    expect(result.interfaceSamples).toBe(1);
    expect(result.telemetry.samples).toBe(1);
  });

  it('quando todas as interfaces do host são seletivas, o POLL normal não grava amostra de tráfego', async () => {
    const ownership: SelectiveTrafficOwnership = {
      ownedInterfaceIds: () => new Set(['if-1', 'if-2']),
    };
    const { saved, result } = await runPoll(ownership);
    expect(saved).toEqual([]);
    expect(result.interfaceSamples).toBe(0);
  });
});
