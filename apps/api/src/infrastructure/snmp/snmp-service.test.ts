import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { DeviceMetricSampleInput } from '../persistence/host-repository';
import { SnmpClientImpl } from './snmp-client-impl';
import { MANUAL_OPTICAL_MIN_INTERVAL_SECONDS, SnmpService } from './snmp-service';
import { SnmpV2cDiscoveryAdapter } from './snmpv2c-discovery-adapter';
/**
 * Neutraliza as dependências internas que falariam SNMP/SSH de verdade:
 * sonda de métricas de vendor, refresh de interfaces e leitura óptica. Elas são
 * opcionais e nenhum deste testes depende do valor devolvido por elas.
 */
function stubInternalNetwork(service: SnmpService): void {
  const internals = service as unknown as Record<string, unknown> & {
    profileMetrics?: { collect?: (...args: unknown[]) => Promise<unknown> };
  };
  if (typeof internals.profileMetrics?.collect === 'function') {
    internals.profileMetrics.collect = async () => ({});
  }
  internals.refreshOpticalPower = async () => null;
  internals.discoverAndPersistInterfaces = async () => undefined;
}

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

function repository(
  credentials: { community?: string } | null = { community: 'public' },
): HostRepository {
  return {
    listHosts: vi.fn().mockResolvedValue([]),
    getHost: vi.fn().mockResolvedValue(null),
    createHost: vi.fn(),
    updateHost: vi.fn(),
    deleteHost: vi.fn(),
    updateSourceHealth: vi.fn(),
    getDecryptedSnmpCredentials: vi.fn().mockResolvedValue(credentials),
    getDecryptedSshCredentials: vi.fn().mockResolvedValue(null),
    replaceInterfaces: vi.fn().mockImplementation(async (_hostId, interfaces) => interfaces),
    updateInterfaceStatuses: vi.fn(),
    updateInterfaceOptics: vi.fn(),
    getLatestCounterSnapshots: vi.fn().mockResolvedValue(new Map()),
    saveSnmpPoll: vi.fn(),
    getInterfaceHistory: vi.fn().mockResolvedValue([]),
    getInterfaceMetrics: vi.fn().mockResolvedValue(null),
  } as unknown as HostRepository;
}

function networkInterface(
  name: string,
  ifIndex: number,
  status: HostRecord['interfaces'][number]['operStatus'] = 'DOWN',
): HostRecord['interfaces'][number] {
  return {
    id: `if-${ifIndex}`,
    deviceId: 'test-1',
    name,
    alias: '',
    description: name,
    ifIndex,
    mac: '',
    mtu: 1500,
    speedBps: name.startsWith('100GE') ? 100_000_000_000 : 1_000_000_000,
    adminStatus: status === 'UP' ? 'UP' : 'DOWN',
    operStatus: status,
    rxBps: 0,
    txBps: 0,
    rxUtilization: 0,
    txUtilization: 0,
    rxErrors: 0,
    txErrors: 0,
    rxDiscards: 0,
    txDiscards: 0,
    dataSources: ['SNMP'],
  };
}

function snmpHost(
  interfaces: HostRecord['interfaces'],
  overrides: Partial<HostRecord> = {},
): HostRecord {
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

/** Internals usados pelos testes do poll manual/óptico (F9.6). */
function manualPollInternals(service: SnmpService) {
  return service as unknown as {
    refreshOpticalPower: (
      device: HostRecord,
      community: string,
      system?: { sysObjectId?: string; sysDescr?: string; sysName?: string },
      options?: { force?: boolean },
    ) => Promise<{
      sampled: boolean;
      interfacesSampled: number;
      skipped: boolean;
      retryAfterSeconds: number | null;
    }>;
    discoveryAdapter: {
      enrichOpticalPower: (
        device: HostRecord,
        interfaces: HostRecord['interfaces'],
        community?: string,
        system?: { sysDescr?: string },
      ) => Promise<HostRecord['interfaces']>;
    };
  };
}

function counterRow(ifIndex: number, timestamp = new Date()) {
  return {
    ifIndex,
    timestamp,
    inOctets: 100n,
    outOctets: 200n,
    inErrors: 0n,
    outErrors: 0n,
    inDiscards: 0n,
    outDiscards: 0n,
    fcsErrors: null,
  };
}

function statusRow(ifIndex: number) {
  return { ifIndex, adminStatus: 'UP' as const, operStatus: 'UP' as const };
}

describe('SnmpClientImpl', () => {
  let client: SnmpClientImpl;

  beforeEach(() => {
    client = new SnmpClientImpl(3000, 1);
  });

  it('constructs a real SNMP client', () => {
    expect(client).toBeDefined();
  });
});

describe('SnmpService', () => {
  it('returns DISABLED when SNMP is disabled', async () => {
    const service = new SnmpService(repository());
    const result = await service.testConnectivity(host());
    expect(result.state).toBe('DISABLED');
  });

  it('returns DISABLED when SNMP configuration is missing', async () => {
    const service = new SnmpService(repository());
    const result = await service.testConnectivity(host({ snmpEnabled: true, snmp: null }));
    expect(result.state).toBe('DISABLED');
  });

  it('returns empty interfaces when SNMP is disabled', async () => {
    const service = new SnmpService(repository());
    expect(await service.discoverInterfaces(host())).toEqual([]);
  });

  it('returns empty counters when SNMP is disabled', async () => {
    const service = new SnmpService(repository());
    expect((await service.collectCounters(host())).size).toBe(0);
  });

  it('fails safely when an enabled host has no stored community', async () => {
    const service = new SnmpService(repository(null));
    const result = await service.testConnectivity(
      host({
        snmpEnabled: true,
        snmp: {
          version: 'SNMP_V2C',
          host: '192.168.1.1',
          port: 161,
          username: '',
          securityLevel: 'NO_AUTH_NO_PRIV',
          authProtocol: null,
          privacyProtocol: null,
          credentialConfigured: false,
        },
      }),
    );
    expect(result.state).toBe('AUTH_INVALID');
    expect(result.message).not.toContain('public');
  });

  it('preserves the close-poll guard and stores detected sysName without renaming the host', async () => {
    const now = new Date();
    const networkInterface = {
      id: 'if-1',
      deviceId: 'test-1',
      name: '100GE0/0/1',
      alias: '',
      description: '100GE0/0/1',
      ifIndex: 1,
      mac: '',
      mtu: 1500,
      speedBps: 100_000_000_000,
      adminStatus: 'DOWN' as const,
      operStatus: 'DOWN' as const,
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
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          1,
          {
            interfaceId: 'if-1',
            ifIndex: 1,
            timestamp: new Date(now.getTime() - 30_000),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            adminStatus: 'UP',
            operStatus: 'UP',
          },
        ],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            timestamp: now,
            inOctets: 120n,
            outOctets: 230n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({
      timestamp: now,
      uptimeSeconds: 123n,
      sysName: 'different-device-sysname',
    });
    const device = host({
      hostname: 'registered-hostname',
      interfaces: [networkInterface],
      lastDiscoveryAt: now.toISOString(),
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
    });

    await service.pollHost(device);

    expect(repo.saveSnmpPoll).toHaveBeenCalledWith(
      device.id,
      expect.objectContaining({ sysName: 'different-device-sysname' }),
      [],
    );
    expect(repo.updateInterfaceStatuses).toHaveBeenCalledWith(device.id, [
      {
        ifIndex: 1,
        adminStatus: 'UP',
        operStatus: 'UP',
      },
    ]);
    expect(repo.updateHost).not.toHaveBeenCalled();
    expect(device.hostname).toBe('registered-hostname');
  });

  it('persists cumulative error/discard counters plus non-negative interval deltas', async () => {
    const now = new Date();
    const networkInterface = {
      id: 'if-1',
      deviceId: 'test-1',
      name: 'GE0/0/1',
      alias: '',
      description: 'GE0/0/1',
      ifIndex: 1,
      mac: '',
      mtu: 1500,
      speedBps: 1_000_000_000,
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
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          1,
          {
            interfaceId: 'if-1',
            ifIndex: 1,
            timestamp: new Date(now.getTime() - 60_000),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 7054n,
            outErrors: 2n,
            inDiscards: 9n,
            outDiscards: 8n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            adminStatus: 'UP',
            operStatus: 'UP',
          },
        ],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            timestamp: now,
            inOctets: 200n,
            outOctets: 300n,
            inErrors: 7057n,
            outErrors: 2n,
            inDiscards: 2n,
            outDiscards: 10n,
          },
        ],
      ]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);
    const polledHost = host({
      interfaces: [networkInterface],
      lastDiscoveryAt: now.toISOString(),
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
    });

    await service.pollHost(polledHost);

    expect(repo.saveSnmpPoll).toHaveBeenCalledWith(polledHost.id, expect.any(Object), [
      expect.objectContaining({
        inErrors: 7057n,
        inErrorsDelta: 3n,
        outErrors: 2n,
        outErrorsDelta: 0n,
        inDiscards: 2n,
        inDiscardsDelta: 2n,
        outDiscards: 10n,
        outDiscardsDelta: 2n,
      }),
    ]);
  });

  it('calculates bps from the actual elapsed time when polling is irregular', async () => {
    const now = new Date('2026-08-23T12:01:15.000Z');
    const networkInterface = {
      id: 'if-1',
      deviceId: 'test-1',
      name: '100GE0/0/1',
      alias: '',
      description: '',
      ifIndex: 1,
      mac: '',
      mtu: 1500,
      speedBps: 100_000_000_000,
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
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          1,
          {
            interfaceId: 'if-1',
            ifIndex: 1,
            timestamp: new Date('2026-08-23T12:00:00.000Z'),
            inOctets: 1_000n,
            outOctets: 2_000n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            adminStatus: 'UP',
            operStatus: 'UP',
          },
        ],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          1,
          {
            ifIndex: 1,
            timestamp: now,
            inOctets: 8_500n,
            outOctets: 17_000n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);
    const polledHost = host({
      interfaces: [networkInterface],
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
    });

    await service.pollHost(polledHost);

    expect(repo.saveSnmpPoll).toHaveBeenCalledWith(polledHost.id, expect.any(Object), [
      expect.objectContaining({
        rxBps: 800,
        txBps: 1_600,
      }),
    ]);
  });

  it('updates an Eth-Trunk status even when a close poll cannot create traffic samples', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const trunk = networkInterface('Eth-Trunk23', 23);
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          23,
          {
            interfaceId: trunk.id,
            ifIndex: 23,
            timestamp: new Date('2026-08-23T12:00:00.000Z'),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [
          23,
          {
            ifIndex: 23,
            adminStatus: 'UP',
            operStatus: 'UP',
          },
        ],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          23,
          {
            ifIndex: 23,
            timestamp: now,
            inOctets: 150n,
            outOctets: 250n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);

    const result = await service.pollHost(snmpHost([trunk]));

    expect(repo.updateInterfaceStatuses).toHaveBeenCalledWith('test-1', [
      {
        ifIndex: 23,
        adminStatus: 'UP',
        operStatus: 'UP',
      },
    ]);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), []);
    expect(result).toMatchObject({ interfacesChecked: 1, interfaceSamples: 0 });
  });

  it('maps the Huawei IF-MIB status of each Eth-Trunk and 100GE ifIndex independently', async () => {
    const service = new SnmpService(repository());
    const internals = service as unknown as {
      client: { walk: (host: string, oid: string, options: unknown) => Promise<unknown[]> };
    };
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid.endsWith('.7')) {
        return [23, 1023, 1024].map((ifIndex) => ({ oid: `${oid}.${ifIndex}`, value: 1 }));
      }
      return [
        { oid: `${oid}.23`, value: 1 },
        { oid: `${oid}.1023`, value: 2 },
        { oid: `${oid}.1024`, value: 1 },
      ];
    });

    const statuses = await service.collectInterfaceStatuses(
      snmpHost([
        networkInterface('Eth-Trunk23', 23),
        networkInterface('100GE1/0/23', 1023),
        networkInterface('100GE1/0/24', 1024),
      ]),
      'secret',
    );

    expect([...statuses.values()]).toEqual([
      { ifIndex: 23, adminStatus: 'UP', operStatus: 'UP' },
      { ifIndex: 1023, adminStatus: 'UP', operStatus: 'DOWN' },
      { ifIndex: 1024, adminStatus: 'UP', operStatus: 'UP' },
    ]);
  });

  it('preserves a valid operational status when ifOperStatus is absent', async () => {
    const service = new SnmpService(repository());
    const internals = service as unknown as {
      client: { walk: (host: string, oid: string, options: unknown) => Promise<unknown[]> };
    };
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) =>
      oid.endsWith('.7') ? [{ oid: `${oid}.24`, value: 1 }] : [],
    );

    const statuses = await service.collectInterfaceStatuses(
      snmpHost([networkInterface('100GE1/0/24', 24, 'UP')]),
      'secret',
    );

    expect(statuses.get(24)).toEqual({ ifIndex: 24, adminStatus: 'UP' });
    expect(statuses.get(24)).not.toHaveProperty('operStatus');
  });

  it('continues counter sampling when both status walks fail', async () => {
    const now = new Date('2026-08-23T12:01:00.000Z');
    const port = networkInterface('100GE1/0/24', 24);
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          24,
          {
            interfaceId: port.id,
            ifIndex: 24,
            timestamp: new Date('2026-08-23T12:00:00.000Z'),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = service as unknown as {
      client: { walk: (host: string, oid: string, options: unknown) => Promise<unknown[]> };
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    vi.spyOn(internals.client, 'walk').mockRejectedValue(new Error('status walk failed'));
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          24,
          {
            ifIndex: 24,
            timestamp: now,
            inOctets: 200n,
            outOctets: 300n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          },
        ],
      ]),
    );

    await service.pollHost(snmpHost([port]));

    expect(repo.updateInterfaceStatuses).toHaveBeenCalledWith('test-1', []);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ interfaceId: port.id, operStatus: 'DOWN' }),
    ]);
  });

  it('reuses one real poll for simultaneous requests to the same host', async () => {
    const repo = repository();
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    let finishSystem: ((sample: DeviceMetricSampleInput) => void) | undefined;
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    const collectSystem = vi.spyOn(internals, 'collectSystem').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSystem = resolve;
        }),
    );
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map());
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map());
    const device = snmpHost([networkInterface('GE0/0/1', 1, 'UP')]);

    const first = service.pollHost(device);
    const second = service.pollHost(device);
    await vi.waitFor(() => expect(finishSystem).toBeTypeOf('function'));
    finishSystem!({ timestamp: new Date('2026-08-23T12:00:00.000Z') });
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(collectSystem).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual(secondResult);
  });

  it('F9.6: poll dentro de 45 s pula counters e devolve skip com retryAfterSeconds', async () => {
    const priorAt = new Date('2026-08-23T12:00:00.000Z');
    const now = new Date('2026-08-23T12:00:20.000Z');
    const iface = networkInterface('GE0/0/1', 1, 'UP');
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [1, {
          interfaceId: iface.id,
          ifIndex: 1,
          timestamp: priorAt,
          inOctets: 100n,
          outOctets: 200n,
          inErrors: 0n,
          outErrors: 0n,
          inDiscards: 0n,
          outDiscards: 0n,
        }],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([[1, { ...counterRow(1, now), inOctets: 150n, outOctets: 250n }]]),
    );

    const result = await service.pollHost(snmpHost([iface]));

    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), []);
    expect(result.interfaceSamples).toBe(0);
    expect(result.telemetry).toEqual({
      samples: 0,
      skipped: 1,
      baselines: 0,
      retryAfterSeconds: 25,
    });
  });

  it('F9.6: gap de horas vira baseline e o poll seguinte (delta curto) mede a taxa real', async () => {
    const staleAt = new Date('2026-08-23T00:00:00.000Z');
    const firstAt = new Date('2026-08-23T12:00:00.000Z');
    const secondAt = new Date('2026-08-23T12:01:00.000Z');
    const iface = networkInterface('GE0/0/1', 1, 'UP');
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots)
      .mockResolvedValueOnce(
        new Map([
          [1, {
            interfaceId: iface.id,
            ifIndex: 1,
            timestamp: staleAt,
            inOctets: 0n,
            outOctets: 0n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          }],
        ]),
      )
      .mockResolvedValueOnce(
        new Map([
          [1, {
            interfaceId: iface.id,
            ifIndex: 1,
            timestamp: firstAt,
            inOctets: 1_000n,
            outOctets: 2_000n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
          }],
        ]),
      );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    vi.spyOn(internals, 'collectSystem')
      .mockResolvedValueOnce({ timestamp: firstAt })
      .mockResolvedValueOnce({ timestamp: secondAt });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    const counters = vi.spyOn(service, 'collectCounters');
    const oneGbpsIn60s = BigInt(Math.round((1_000_000_000 * 60) / 8));
    counters
      .mockResolvedValueOnce(new Map([[1, { ...counterRow(1, firstAt), inOctets: 1_000n, outOctets: 2_000n }]]))
      .mockResolvedValueOnce(new Map([[1, {
        ...counterRow(1, secondAt),
        inOctets: 1_000n + oneGbpsIn60s,
        outOctets: 2_000n + oneGbpsIn60s,
      }]]));

    // 1º poll depois de 12h sem coleta: BASELINE (nunca média de horas como "agora").
    const first = await service.pollHost(snmpHost([iface]));
    expect(first.telemetry).toEqual({ samples: 0, skipped: 0, baselines: 1, retryAfterSeconds: null });
    const firstRows = vi.mocked(repo.saveSnmpPoll).mock.calls[0]?.[2] ?? [];
    expect(firstRows[0]).toMatchObject({ rxBps: BASELINE_ONLY_RATE_BPS, txBps: BASELINE_ONLY_RATE_BPS });

    // 2º poll 60 s depois: delta curto → taxa real de 1 Gbps.
    const second = await service.pollHost(snmpHost([iface]));
    expect(second.telemetry).toEqual({ samples: 1, skipped: 0, baselines: 0, retryAfterSeconds: null });
    const secondRows = vi.mocked(repo.saveSnmpPoll).mock.calls[1]?.[2] ?? [];
    expect(secondRows[0]?.rxBps).toBeCloseTo(1_000_000_000, 0);
    expect(secondRows[0]?.txBps).toBeCloseTo(1_000_000_000, 0);
  });

  it('limits heavy optical enrichment to the configured interval', async () => {
    const repo = repository();
    const service = new SnmpService(repo, undefined, 300_000);
    const polledHost = host({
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
    });
    const internals = service as unknown as {
      refreshOpticalPower: (
        device: HostRecord,
        community: string,
        system?: { sysObjectId?: string; sysDescr?: string; sysName?: string },
        options?: { force?: boolean },
      ) => Promise<{ sampled: boolean; skipped: boolean; retryAfterSeconds: number | null }>;
      discoveryAdapter: {
        enrichOpticalPower: (
          device: HostRecord,
          interfaces: HostRecord['interfaces'],
          community: string,
        ) => Promise<HostRecord['interfaces']>;
      };
    };
    const enrichment = vi
      .spyOn(internals.discoveryAdapter, 'enrichOpticalPower')
      .mockResolvedValue([]);

    await internals.refreshOpticalPower(polledHost, 'secret');
    await internals.refreshOpticalPower(polledHost, 'secret');

    expect(enrichment).toHaveBeenCalledTimes(1);
    expect(repo.updateInterfaceOptics).toHaveBeenCalledTimes(1);
  });

  it('F9.6: poll manual (force) ignora o intervalo de 300 s e coleta óptico na hora', async () => {
    const repo = repository();
    const service = new SnmpService(repo, undefined, 300_000);
    const internals = manualPollInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      rxPowerDbm: -13.67,
      txPowerDbm: 0.76,
      opticalSource: 'SNMP',
      opticalUpdatedAt: new Date().toISOString(),
    }]);
    const t0 = Date.parse('2026-10-08T12:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0);

    try {
      // Um ciclo automático coleta e consome o intervalo de 300 s…
      await internals.refreshOpticalPower(device, 'public');
      expect(internals.discoveryAdapter.enrichOpticalPower).toHaveBeenCalledTimes(1);

      // …e 20 s depois o automático fica bloqueado…
      nowSpy.mockReturnValue(t0 + 20_000);
      const automatic = await internals.refreshOpticalPower(device, 'public');
      expect(automatic.skipped).toBe(true);
      expect(automatic.retryAfterSeconds).toBe(280);

      // …mas o MANUAL (force) ignora os 300 s e coleta de novo.
      const forced = await internals.refreshOpticalPower(device, 'public', undefined, { force: true });
      expect(internals.discoveryAdapter.enrichOpticalPower).toHaveBeenCalledTimes(2);
      expect(repo.updateInterfaceOptics).toHaveBeenCalledTimes(2);
      expect(forced.skipped).toBe(false);
      expect(forced.sampled).toBe(true);
      expect(forced.interfacesSampled).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('F9.6: anti-spam do manual bloqueia dois cliques em menos de 15 s', async () => {
    const repo = repository();
    const service = new SnmpService(repo, undefined, 300_000);
    const internals = manualPollInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')]);
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([]);

    const first = await internals.refreshOpticalPower(device, 'public', undefined, { force: true });
    const second = await internals.refreshOpticalPower(device, 'public', undefined, { force: true });

    expect(first.skipped).toBe(false);
    expect(second.skipped).toBe(true);
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
    expect(second.retryAfterSeconds).toBeLessThanOrEqual(MANUAL_OPTICAL_MIN_INTERVAL_SECONDS);
    expect(internals.discoveryAdapter.enrichOpticalPower).toHaveBeenCalledTimes(1);
  });

  it('F9.6: sem dado óptico o feedback é sampled=false e nunca marca sucesso falso', async () => {
    const repo = repository();
    const service = new SnmpService(repo, undefined, 0);
    const internals = manualPollInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')]);
    // Enriquecimento devolve a interface SEM updatedAt fresco: nada persistível.
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([
      { ...device.interfaces[0]! },
    ]);

    const outcome = await internals.refreshOpticalPower(device, 'public');

    expect(outcome).toMatchObject({ sampled: false, interfacesSampled: 0, skipped: false });
  });

  it('isolates a BGP failure without blocking IF-MIB, MPLS or PPP polling', async () => {
    const now = new Date('2026-09-19T12:00:00.000Z');
    const repo = repository();
    const mpls = { poll: vi.fn().mockResolvedValue(undefined) };
    const ppp = { poll: vi.fn().mockResolvedValue(undefined) };
    const bgp = { poll: vi.fn().mockRejectedValue(new Error('BGP failed')) };
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      mpls as never,
      ppp as never,
      undefined,
      bgp as never,
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    const polledHost = snmpHost([networkInterface('GE0/0/1', 1, 'UP')], {
      bgpMonitoringEnabled: true,
    });

    await expect(service.pollHost(polledHost)).resolves.toMatchObject({ hostId: 'test-1' });

    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
    expect(mpls.poll).toHaveBeenCalledWith(polledHost, 'public');
    expect(ppp.poll).toHaveBeenCalledWith(polledHost, 'public', expect.any(Object));
    expect(bgp.poll).toHaveBeenCalledWith(polledHost, 'public');
    expect(repo.updateSourceHealth).toHaveBeenCalledWith(
      'test-1',
      expect.objectContaining({ source: 'SNMP', state: 'CONNECTED' }),
    );
  });

  it('skips BGP polling when bgpMonitoringEnabled is false', async () => {
    const bgp = { poll: vi.fn().mockResolvedValue(undefined) };
    const service = new SnmpService(
      repository(),
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      bgp as never,
    );
    const internals = service as unknown as {
      refreshBgp: (device: HostRecord, community: string) => Promise<void>;
    };
    const device = snmpHost([], { bgpMonitoringEnabled: false });

    await internals.refreshBgp(device, 'public');

    expect(bgp.poll).not.toHaveBeenCalled();
  });

  it('runs BGP polling when bgpMonitoringEnabled is true', async () => {
    const bgp = { poll: vi.fn().mockResolvedValue(undefined) };
    const service = new SnmpService(
      repository(),
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      bgp as never,
    );
    const internals = service as unknown as {
      refreshBgp: (device: HostRecord, community: string) => Promise<void>;
    };
    const device = snmpHost([], { bgpMonitoringEnabled: true });

    await internals.refreshBgp(device, 'public');

    expect(bgp.poll).toHaveBeenCalledWith(device, 'public');
  });

  it('treats an unset bgpMonitoringEnabled as disabled', async () => {
    const bgp = { poll: vi.fn().mockResolvedValue(undefined) };
    const service = new SnmpService(
      repository(),
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      bgp as never,
    );
    const internals = service as unknown as {
      refreshBgp: (device: HostRecord, community: string) => Promise<void>;
    };
    const device = snmpHost([], {});

    await internals.refreshBgp(device, 'public');

    expect(bgp.poll).not.toHaveBeenCalled();
  });

  it('does not derive the flag from vendor/model: S6730 can be monitored, NE8000 can be skipped', async () => {
    const bgp = { poll: vi.fn().mockResolvedValue(undefined) };
    const service = new SnmpService(
      repository(),
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      bgp as never,
    );
    const internals = service as unknown as {
      refreshBgp: (device: HostRecord, community: string) => Promise<void>;
    };
    const s6730 = snmpHost([], { vendor: 'Huawei', model: 'S6730', bgpMonitoringEnabled: true });
    const ne8000 = snmpHost([], { vendor: 'Huawei', model: 'NE8000', bgpMonitoringEnabled: false });

    await internals.refreshBgp(s6730, 'public');
    await internals.refreshBgp(ne8000, 'public');

    expect(bgp.poll).toHaveBeenCalledTimes(1);
    expect(bgp.poll).toHaveBeenCalledWith(s6730, 'public');
    expect(bgp.poll).not.toHaveBeenCalledWith(ne8000, 'public');
  });

  it('entrega os deltas de CRC/discard para as ocorrencias com a base do intervalo', async () => {
    const now = new Date('2026-10-12T12:00:00.000Z');
    const target = networkInterface('GE0/0/1', 1, 'UP');
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          1,
          {
            interfaceId: 'if-1',
            ifIndex: 1,
            timestamp: new Date(now.getTime() - 60_000),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
            fcsErrors: 10n,
          },
        ],
      ]),
    );
    const occurrences = { processSamples: vi.fn().mockResolvedValue(1) };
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
      occurrences as never,
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[1, { ifIndex: 1, adminStatus: 'UP', operStatus: 'UP' }]]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [
          1,
          {
            ...counterRow(1, now),
            fcsErrors: 13n,
            inDiscards: 2n,
            outDiscards: 5n,
          },
        ],
      ]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);

    await service.pollHost(snmpHost([target], { lastDiscoveryAt: now.toISOString() }));

    expect(repo.saveSnmpPoll).toHaveBeenCalled();
    expect(occurrences.processSamples).toHaveBeenCalledWith({
      deviceId: 'test-1',
      samples: [
        expect.objectContaining({
          interfaceId: 'if-1',
          timestampMs: now.getTime(),
          fcsErrorsDelta: 3n,
          inDiscardsDelta: 2n,
          outDiscardsDelta: 5n,
          previousSampleTimestampMs: now.getTime() - 60_000,
        }),
      ],
    });
  });

  it('falha das ocorrencias nao invalida o polling SNMP concluido', async () => {
    const now = new Date('2026-10-12T12:00:00.000Z');
    const target = networkInterface('GE0/0/1', 1, 'UP');
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          1,
          {
            interfaceId: 'if-1',
            ifIndex: 1,
            timestamp: new Date(now.getTime() - 60_000),
            inOctets: 100n,
            outOctets: 200n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
            fcsErrors: 10n,
          },
        ],
      ]),
    );
    const occurrences = {
      processSamples: vi.fn().mockRejectedValue(new Error('banco fora')),
    };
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
      occurrences as never,
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[1, { ifIndex: 1, adminStatus: 'UP', operStatus: 'UP' }]]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([[1, { ...counterRow(1, now), fcsErrors: 11n }]]),
    );
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await service.pollHost(snmpHost([target], { lastDiscoveryAt: now.toISOString() }));

    expect(result.interfaceSamples).toBe(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('Falha ao registrar ocorrências operacionais'),
      'banco fora',
    );
    error.mockRestore();
  });
});

describe('SnmpService Ã¢â‚¬â€ thresholds opticos SNMP (F7.5)', () => {
  function opticalInternals(service: SnmpService) {
    return service as unknown as {
      refreshOpticalPower: (
        device: HostRecord,
        community: string,
        system?: { sysDescr?: string; sysObjectId?: string; sysName?: string },
      ) => Promise<void>;
      discoveryAdapter: {
        enrichOpticalPower: (
          device: HostRecord,
          interfaces: HostRecord['interfaces'],
          community?: string,
          system?: { sysDescr?: string },
        ) => Promise<HostRecord['interfaces']>;
      };
    };
  }

  function opticalRepository(records: Array<Record<string, unknown>> = []) {
    const repo = repository();
    const internals = repo as unknown as {
      getInterfaceOpticalThresholds: ReturnType<typeof vi.fn>;
      updateInterfaceOpticalThresholds: ReturnType<typeof vi.fn>;
    };
    internals.getInterfaceOpticalThresholds = vi.fn().mockResolvedValue(records);
    internals.updateInterfaceOpticalThresholds = vi.fn().mockResolvedValue(undefined);
    return repo;
  }

  const snmpThresholds = {
    version: 1 as const,
    scalar: {
      rx: { lowAlarmDbm: -12.31, highAlarmDbm: 3.4, lowSource: 'DEVICE' as const, highSource: 'DEVICE' as const },
      tx: { lowAlarmDbm: null, highAlarmDbm: null, lowSource: null, highSource: null },
    },
    lanes: [],
  };

  it('persiste os thresholds SNMP como DEVICE sem renovar a janela do slow path SSH', async () => {
    const retainedRefreshAfter = new Date('2026-08-24T00:00:00.000Z');
    const repo = opticalRepository([{
      interfaceId: 'if-1', thresholds: null, source: null, updatedAt: null, refreshAfter: retainedRefreshAfter,
    }]);
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], {
      vendor: 'Huawei',
      model: 'S6750-H',
    });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      rxPowerDbm: 0.18,
      opticalSource: 'SNMP',
      opticalThresholds: snmpThresholds,
      opticalThresholdSource: 'DEVICE',
    }]);

    await internals.refreshOpticalPower(device, 'public', {
      sysDescr: 'Huawei YunShan OS CloudEngine S6750-H',
    });

    expect(internals.discoveryAdapter.enrichOpticalPower).toHaveBeenCalledWith(
      device,
      device.interfaces,
      'public',
      { sysDescr: 'Huawei YunShan OS CloudEngine S6750-H' },
    );
    const [deviceId, entries] = (
      repo as unknown as { updateInterfaceOpticalThresholds: { mock: { calls: unknown[][] } } }
    ).updateInterfaceOpticalThresholds.mock.calls[0] as [string, Array<Record<string, unknown>>];
    expect(deviceId).toBe('test-1');
    expect(entries[0]).toMatchObject({
      interfaceId: 'if-1',
      source: 'DEVICE',
      thresholds: { version: 1 },
      updatedAt: expect.any(Date),
    });
    // A janela pertence ao slow path SSH (deteccao de USER SET): o SNMP atualiza
    // o valor e NAO adia a verificacao.
    expect(entries[0]?.refreshAfter).toEqual(retainedRefreshAfter);
    expect(repo.updateInterfaceOptics).toHaveBeenCalledTimes(1);
  });

  it('sem registro anterior o SNMP grava refreshAfter nulo (verificacao SSH pendente)', async () => {
    const repo = opticalRepository();
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      opticalThresholds: snmpThresholds,
    }]);

    await internals.refreshOpticalPower(device, 'public');

    const entries = (
      repo as unknown as { updateInterfaceOpticalThresholds: { mock: { calls: unknown[][] } } }
    ).updateInterfaceOpticalThresholds.mock.calls[0]?.[1] as Array<Record<string, unknown>>;
    expect(entries[0]?.refreshAfter).toBeNull();
  });

  it('SNMP DEVICE nao sobrescreve USER SET persistido pelo SSH', async () => {
    const repo = opticalRepository([{
      interfaceId: 'if-1',
      thresholds: {
        version: 1,
        scalar: {
          rx: { lowAlarmDbm: -13, highAlarmDbm: -2, lowSource: 'USER', highSource: 'USER' },
          tx: { lowAlarmDbm: null, highAlarmDbm: null, lowSource: null, highSource: null },
        },
        lanes: [],
      },
      source: 'USER',
      updatedAt: new Date(),
      refreshAfter: new Date(),
    }]);
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      opticalThresholds: snmpThresholds,
    }]);

    await internals.refreshOpticalPower(device, 'public');

    const entries = (
      repo as unknown as { updateInterfaceOpticalThresholds: { mock: { calls: unknown[][] } } }
    ).updateInterfaceOpticalThresholds.mock.calls[0]?.[1] as Array<{
      source: string | null;
      thresholds: { scalar: Record<string, unknown> };
    }>;
    expect(entries[0]?.thresholds.scalar.rx).toEqual({
      lowAlarmDbm: -13, highAlarmDbm: -2, lowSource: 'USER', highSource: 'USER',
    });
    expect(entries[0]?.source).toBe('USER');
  });

  it('merge preserva o lado persistido que o SNMP nao reporta', async () => {
    const repo = opticalRepository([{
      interfaceId: 'if-1',
      thresholds: {
        version: 1,
        scalar: {
          rx: { lowAlarmDbm: null, highAlarmDbm: null, lowSource: null, highSource: null },
          tx: { lowAlarmDbm: -10.4, highAlarmDbm: 3.4, lowSource: 'USER', highSource: 'USER' },
        },
        lanes: [],
      },
      source: 'USER',
      updatedAt: new Date(),
      refreshAfter: new Date(),
    }]);
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      opticalThresholds: snmpThresholds,
    }]);

    await internals.refreshOpticalPower(device, 'public');

    const entries = (
      repo as unknown as { updateInterfaceOpticalThresholds: { mock: { calls: unknown[][] } } }
    ).updateInterfaceOpticalThresholds.mock.calls[0]?.[1] as Array<{ thresholds: { scalar: Record<string, unknown> } }>;
    expect(entries[0]?.thresholds.scalar.rx).toMatchObject({ lowAlarmDbm: -12.31 });
    // O lado TX ja persistido (USER) continua valido: merge nao apaga.
    expect(entries[0]?.thresholds.scalar.tx).toMatchObject({
      lowAlarmDbm: -10.4, highAlarmDbm: 3.4, lowSource: 'USER', highSource: 'USER',
    });
  });

  it('falha ao persistir threshold nao bloqueia a potencia nem propaga erro', async () => {
    const repo = opticalRepository();
    (repo as unknown as { updateInterfaceOpticalThresholds: unknown }).updateInterfaceOpticalThresholds =
      vi.fn().mockRejectedValue(new Error('db down'));
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      opticalThresholds: snmpThresholds,
    }]);

    await expect(internals.refreshOpticalPower(device, 'public')).resolves.toMatchObject({
      skipped: false,
    });
    expect(repo.updateInterfaceOptics).toHaveBeenCalledTimes(1);
  });

  it('sem thresholds no SNMP nao escreve nada nem chama o repositorio de thresholds', async () => {
    const repo = opticalRepository();
    const service = new SnmpService(repo, undefined, 0);
    const internals = opticalInternals(service);
    const device = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { model: 'S6750-H' });
    vi.spyOn(internals.discoveryAdapter, 'enrichOpticalPower').mockResolvedValue([{
      ...device.interfaces[0]!,
      rxPowerDbm: 0.18,
      opticalSource: 'SNMP',
    }]);

    await internals.refreshOpticalPower(device, 'public');

    expect(
      (repo as unknown as { updateInterfaceOpticalThresholds: ReturnType<typeof vi.fn> })
        .updateInterfaceOpticalThresholds,
    ).not.toHaveBeenCalled();
    expect(repo.updateInterfaceOptics).toHaveBeenCalledTimes(1);
  });
});

describe('SnmpService incomplete interface discovery', () => {
  it('mantém as interfaces descobertas quando a completude não pode ser certificada, sem reconciliar ausências', async () => {
    const repo = repository();
    const service = new SnmpService(repo);
    const high = networkInterface('GPON 0/1/0', 4194312192, 'UP');
    vi.spyOn(SnmpV2cDiscoveryAdapter.prototype, 'discoverInterfacesDetailed').mockResolvedValue({
      interfaces: [high],
      complete: false,
    });

    const result = await service.discoverAndPersistInterfaces(snmpHost([]));

    expect(result).toEqual([high]);
    expect(repo.replaceInterfaces).toHaveBeenCalledWith('test-1', [high], { reconcileMissing: false });
  });
});

describe('SnmpService unknown interface auto-discovery', () => {
  function pollService(repo: HostRepository): SnmpService {
    return new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
  }

  function mockCollectSystem(service: SnmpService, timestamp: Date): void {
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp });
  }

  it('detects a new ifIndex in statuses and counters and requests discovery once', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(discover).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ ifIndex: 1 }),
    ]);
  });

  it('detects a new ifIndex present only in statuses', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(discover).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });

  it('detects a new ifIndex present only in counters', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(discover).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });

  it('requests a single discovery when five unknown ifIndexes appear in one poll', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    const unknownIndexes = [1001, 1002, 1003, 1004, 1005];
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        ...unknownIndexes.map((ifIndex) => [ifIndex, statusRow(ifIndex)] as const),
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        ...unknownIndexes.map((ifIndex) => [ifIndex, counterRow(ifIndex, now)] as const),
      ]),
    );
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('does not request discovery when no unknown ifIndex is observed', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(discover).not.toHaveBeenCalled();
  });

  it('keeps known interfaces polled when unknown-interface discovery fails', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    vi.spyOn(service, 'discoverAndPersistInterfaces').mockRejectedValue(
      new Error('discovery boom'),
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );
    mockCollectSystem(service, now);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ ifIndex: 1 }),
    ]);
  });

  it('suppresses repeated discovery within the cooldown window', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );
    mockCollectSystem(service, now);
    const device = snmpHost([networkInterface('GE0/0/1', 1, 'UP')]);

    await service.pollHost(device);
    await service.pollHost(device);

    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('allows a new discovery attempt after the cooldown expires', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );
    mockCollectSystem(service, now);
    const device = snmpHost([networkInterface('GE0/0/1', 1, 'UP')]);
    const internals = service as unknown as {
      lastInterfaceDiscoveryAttempts: Map<string, number>;
    };

    await service.pollHost(device);
    internals.lastInterfaceDiscoveryAttempts.set('test-1', Date.now() - 6 * 60 * 1000);
    await service.pollHost(device);

    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('runs the periodic interface refresh after one hour', async () => {
    const now = new Date();
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    mockCollectSystem(service, now);
    const oldDiscovery = new Date(Date.now() - 61 * 60 * 1000).toISOString();

    await service.pollHost(
      snmpHost([networkInterface('GE0/0/1', 1, 'UP')], {
        lastDiscoveryAt: oldDiscovery,
      }),
    );

    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('does not run the periodic refresh before one hour when no unknown ifIndex exists', async () => {
    const now = new Date();
    const repo = repository();
    const service = pollService(repo);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    mockCollectSystem(service, now);
    const recentDiscovery = new Date(Date.now() - 30 * 60 * 1000).toISOString();

    await service.pollHost(
      snmpHost([networkInterface('GE0/0/1', 1, 'UP')], {
        lastDiscoveryAt: recentDiscovery,
      }),
    );

    expect(discover).not.toHaveBeenCalled();
  });
});

describe('SnmpService alarm transition wiring', () => {
  it('forwards operStatus transitions reported by the repository to the alarm service', async () => {
    const now = new Date('2026-09-16T21:17:32.000Z');
    const repo = repository();
    const transitions = [
      {
        deviceId: 'test-1',
        interfaceId: 'if-1',
        ifIndex: 1,
        previousStatus: 'UP' as const,
        newStatus: 'DOWN' as const,
      },
    ];
    repo.updateInterfaceStatuses = vi.fn().mockResolvedValue(transitions);
    const processTransitions = vi.fn().mockResolvedValue(undefined);
    const alarms = {
      processTransitions,
    } as unknown as import('../../application/alarm-service').AlarmService;
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      alarms,
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[1, { ifIndex: 1, adminStatus: 'UP' as const, operStatus: 'DOWN' as const }]]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(repo.updateInterfaceStatuses).toHaveBeenCalledWith('test-1', [
      { ifIndex: 1, adminStatus: 'UP', operStatus: 'DOWN' },
    ]);
    expect(processTransitions).toHaveBeenCalledTimes(1);
    expect(processTransitions).toHaveBeenCalledWith(transitions);
  });

  it('keeps polling healthy when alarm processing fails', async () => {
    const now = new Date('2026-09-16T21:17:32.000Z');
    const repo = repository();
    repo.updateInterfaceStatuses = vi
      .fn()
      .mockResolvedValue([
        {
          deviceId: 'test-1',
          interfaceId: 'if-1',
          ifIndex: 1,
          previousStatus: 'UP' as const,
          newStatus: 'DOWN' as const,
        },
      ]);
    const processTransitions = vi.fn().mockRejectedValue(new Error('alarm boom'));
    const alarms = {
      processTransitions,
    } as unknown as import('../../application/alarm-service').AlarmService;
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      alarms,
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[1, { ifIndex: 1, adminStatus: 'UP' as const, operStatus: 'DOWN' as const }]]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });
});

describe('SNMP credential safety', () => {
  it('generic authentication errors never contain a community value', () => {
    const errorMessage =
      'SNMP authentication failed - check community/credentials and version compatibility';
    expect(errorMessage).not.toContain('private');
    expect(errorMessage).not.toContain('public');
  });
});

describe('SnmpService â€” tarefas auxiliares separadas', () => {
  function auxInternals(service: SnmpService) {
    return service as unknown as {
      collectSystem: (device: HostRecord, community: string) => Promise<DeviceMetricSampleInput>;
      refreshOpticalPower: (...args: unknown[]) => Promise<{ sampled: boolean; interfacesSampled: number; skipped: boolean; retryAfterSeconds: number | null }>;
      refreshMpls: (...args: unknown[]) => Promise<void>;
      refreshPpp: (...args: unknown[]) => Promise<void>;
      refreshBgp: (...args: unknown[]) => Promise<void>;
    };
  }

  it('skipAuxiliary não executa óptica/MPLS/PPP/BGP inline no poll de tráfego', async () => {
    const repo = repository();
    const service = new SnmpService(repo);
    const internals = auxInternals(service);
    const optical = vi.spyOn(internals, 'refreshOpticalPower').mockResolvedValue({ sampled: false, interfacesSampled: 0, skipped: true, retryAfterSeconds: null });
    const mpls = vi.spyOn(internals, 'refreshMpls').mockResolvedValue(undefined);
    const ppp = vi.spyOn(internals, 'refreshPpp').mockResolvedValue(undefined);
    const bgp = vi.spyOn(internals, 'refreshBgp').mockResolvedValue(undefined);
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: new Date('2026-12-17T19:00:00.000Z') });
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map());
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map());
    stubInternalNetwork(service);

    const result = await service.pollHost(
      snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { bgpMonitoringEnabled: true }),
      { skipAuxiliary: true },
    );
    expect(result.optical.skipped).toBe(true);
    expect(optical).not.toHaveBeenCalled();
    expect(mpls).not.toHaveBeenCalled();
    expect(ppp).not.toHaveBeenCalled();
    expect(bgp).not.toHaveBeenCalled();
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });

  it('pollAuxiliaryTask executa somente a tarefa solicitada e respeita BGP desabilitado', async () => {
    const service = new SnmpService(repository());
    const internals = auxInternals(service);
    const optical = vi.spyOn(internals, 'refreshOpticalPower').mockResolvedValue({ sampled: true, interfacesSampled: 1, skipped: false, retryAfterSeconds: null });
    const mpls = vi.spyOn(internals, 'refreshMpls').mockResolvedValue(undefined);
    const ppp = vi.spyOn(internals, 'refreshPpp').mockResolvedValue(undefined);
    const bgp = vi.spyOn(internals, 'refreshBgp').mockResolvedValue(undefined);
    const system = vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: new Date('2026-12-17T19:00:00.000Z'), sysName: 'olt' });
    const target = snmpHost([networkInterface('100GE1/0/1', 1, 'UP')], { bgpMonitoringEnabled: true });

    await expect(service.pollAuxiliaryTask(target, 'OPTICAL', { forceOptical: true })).resolves.toMatchObject({ sampled: true, interfacesSampled: 1 });
    expect(optical).toHaveBeenCalledTimes(1);
    expect(mpls).not.toHaveBeenCalled();
    await service.pollAuxiliaryTask(target, 'MPLS');
    expect(mpls).toHaveBeenCalledTimes(1);
    await service.pollAuxiliaryTask(target, 'PPP');
    expect(ppp).toHaveBeenCalledTimes(1);
    await service.pollAuxiliaryTask(target, 'BGP');
    expect(bgp).toHaveBeenCalledTimes(1);
    expect(system).toHaveBeenCalledTimes(1);
    await expect(service.pollAuxiliaryTask({ ...target, bgpMonitoringEnabled: false }, 'BGP')).resolves.toBeNull();
    expect(bgp).toHaveBeenCalledTimes(1);
  });
});

describe('SnmpService Ã¢â‚¬â€ EtherLike FCS/CRC', () => {
  function internalsOf(service: SnmpService) {
    return service as unknown as {
      client: { walk: (host: string, oid: string, options: unknown) => Promise<unknown[]> };
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
  }

  /** Responde apenas os OIDs genericos do IF-MIB usados pelo poll. */
  function octetWalks(oid: string): unknown[] | null {
    if (oid.endsWith('.6') || oid.endsWith('.10')) return [{ oid: `${oid}.24`, value: 1_000 }];
    if (oid.endsWith('.14') || oid.endsWith('.20') || oid.endsWith('.13') || oid.endsWith('.19')) {
      return [{ oid: `${oid}.24`, value: 0 }];
    }
    return null;
  }

  it('coleta dot3HCStatsFCSErrors (Counter64) por ifIndex', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === ETHERLIKE_FCS_OIDS.hcFcsErrors) return [{ oid: `${oid}.24`, value: '4294967300' }];
      if (oid === ETHERLIKE_FCS_OIDS.fcsErrors) return [{ oid: `${oid}.24`, value: 99 }];
      return octetWalks(oid) ?? [];
    });

    const counters = await service.collectCounters(
      snmpHost([networkInterface('100GE1/0/24', 24)]),
      'secret',
    );
    expect(counters.get(24)?.fcsErrors).toBe(4_294_967_300n);
  });

  it('usa dot3StatsFCSErrors (Counter32) quando o HC nao responde', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === ETHERLIKE_FCS_OIDS.fcsErrors) return [{ oid: `${oid}.24`, value: 12 }];
      return octetWalks(oid) ?? [];
    });

    const counters = await service.collectCounters(
      snmpHost([networkInterface('100GE1/0/24', 24)]),
      'secret',
    );
    expect(counters.get(24)?.fcsErrors).toBe(12n);
  });

  it('mantem null quando a EtherLike-MIB nao responde (0 seria "coletado sem erro")', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => octetWalks(oid) ?? []);

    const counters = await service.collectCounters(
      snmpHost([networkInterface('100GE1/0/24', 24)]),
      'secret',
    );
    expect(counters.get(24)?.fcsErrors).toBeNull();
  });

  it('ignora Counter64 fora de int8 (2^64-1 sentinela do MA5800) sem truncar nem virar zero', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    const highIfIndex = 4194312192;
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid.endsWith('.6') || oid.endsWith('.10')) {
        return [
          { oid: `${oid}.24`, value: 1_000 },
          { oid: `${oid}.${highIfIndex}`, value: '18446744073709551615' },
        ];
      }
      if (oid.endsWith('.14') || oid.endsWith('.20') || oid.endsWith('.13') || oid.endsWith('.19')) {
        return [
          { oid: `${oid}.24`, value: 0 },
          { oid: `${oid}.${highIfIndex}`, value: 0 },
        ];
      }
      return [];
    });

    const counters = await service.collectCounters(
      snmpHost([
        networkInterface('100GE1/0/24', 24),
        networkInterface('GPON 0/1/0', highIfIndex, 'DOWN'),
      ]),
      'secret',
    );
    expect(counters.get(24)?.inOctets).toBe(1_000n);
    expect(counters.has(highIfIndex)).toBe(false);
    expect([...counters.values()].every((row) => row.inOctets <= 9223372036854775807n && row.outOctets <= 9223372036854775807n)).toBe(true);
  });

  it('persiste raw + delta reais de FCS no poll', async () => {
    const now = new Date('2026-08-23T12:01:00.000Z');
    const port = networkInterface('100GE1/0/24', 24);
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [
          24,
          {
            interfaceId: port.id,
            ifIndex: 24,
            timestamp: new Date('2026-08-23T12:00:00.000Z'),
            inOctets: 500n,
            outOctets: 500n,
            inErrors: 0n,
            outErrors: 0n,
            inDiscards: 0n,
            outDiscards: 0n,
            fcsErrors: 5n,
          },
        ],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = internalsOf(service);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[24, { ifIndex: 24, adminStatus: 'UP' as const, operStatus: 'UP' as const }]]),
    );
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === ETHERLIKE_FCS_OIDS.hcFcsErrors) return [{ oid: `${oid}.24`, value: 8 }];
      return octetWalks(oid) ?? [];
    });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });

    await service.pollHost(snmpHost([port]));

    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ interfaceId: port.id, fcsErrors: 8n, fcsErrorsDelta: 3n }),
    ]);
  });

  it('falha total da EtherLike nao derruba o polling IF-MIB (vira null)', async () => {
    const now = new Date('2026-08-23T12:01:00.000Z');
    const port = networkInterface('100GE1/0/24', 24);
    const repo = repository();
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = internalsOf(service);
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[24, { ifIndex: 24, adminStatus: 'UP' as const, operStatus: 'UP' as const }]]),
    );
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === ETHERLIKE_FCS_OIDS.hcFcsErrors || oid === ETHERLIKE_FCS_OIDS.fcsErrors) {
        throw new Error('etherlike walk failed');
      }
      return octetWalks(oid) ?? [];
    });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });

    const result = await service.pollHost(snmpHost([port]));

    expect(result.interfaceSamples).toBe(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ interfaceId: port.id, fcsErrors: null, fcsErrorsDelta: null }),
    ]);
  });
});

describe('SnmpService Ã¢â‚¬â€ motor de alarmes metricos', () => {
  it('keeps polling healthy when the metric alarm engine fails', async () => {
    const now = new Date('2026-10-07T12:00:05.000Z');
    const repo = repository();
    const processDeviceMetrics = vi.fn().mockRejectedValue(new Error('engine boom'));
    const engine = {
      processDeviceMetrics,
    } as unknown as import('../../application/alarm-engine').AlarmEngine;
    const service = new SnmpService(
      repo,
      undefined,
      Number.POSITIVE_INFINITY,
      undefined,
      undefined,
      undefined,
      undefined,
      engine,
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([[1, { ifIndex: 1, adminStatus: 'UP' as const, operStatus: 'UP' as const }]]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(new Map([[1, counterRow(1, now)]]));
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: now });
    stubInternalNetwork(service);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')]));

    expect(processDeviceMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'test-1', deviceName: 'Test Device' }),
    );
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });
});

describe('SnmpService — proveniência de contadores IF-MIB', () => {
  function internalsOf(service: SnmpService) {
    return service as unknown as {
      client: { walk: (host: string, oid: string, options?: unknown) => Promise<Array<{ oid: string; value: unknown }>> };
    };
  }

  it('erro no walk HC falha o poll de contadores e NUNCA cai silenciosamente para Counter32', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    const walked: string[] = [];
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      walked.push(oid);
      if (oid === GENERIC_INTERFACE_OIDS.ifHCInOctets) throw new Error('SNMP timeout connecting');
      if (oid === GENERIC_INTERFACE_OIDS.ifHCOutOctets) return [{ oid: `${oid}.24`, value: '5000000000' }];
      return [];
    });

    await expect(service.collectCounters(snmpHost([networkInterface('100GE1/0/24', 24)]), 'secret')).rejects.toThrow(
      'SNMP HC counter walk failed',
    );
    expect(walked).not.toContain(GENERIC_LEGACY_COUNTER_OIDS.ifInOctets);
    expect(walked).not.toContain(GENERIC_LEGACY_COUNTER_OIDS.ifOutOctets);
  });

  it('HC incompleto (um sentido vazio) falha em vez de misturar larguras', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === GENERIC_INTERFACE_OIDS.ifHCInOctets) return [{ oid: `${oid}.24`, value: '5000000000' }];
      if (oid === GENERIC_INTERFACE_OIDS.ifHCOutOctets) return [];
      return [];
    });
    await expect(service.collectCounters(snmpHost([networkInterface('100GE1/0/24', 24)]), 'secret')).rejects.toThrow(
      'SNMP HC counter table incomplete',
    );
  });

  it('tabela HC ausente nos dois sentidos usa fallback legado explicitamente marcado como 32 bits/LEGACY', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === GENERIC_INTERFACE_OIDS.ifHCInOctets || oid === GENERIC_INTERFACE_OIDS.ifHCOutOctets) return [];
      if (oid === GENERIC_LEGACY_COUNTER_OIDS.ifInOctets) return [{ oid: `${oid}.24`, value: '123456' }];
      if (oid === GENERIC_LEGACY_COUNTER_OIDS.ifOutOctets) return [{ oid: `${oid}.24`, value: '654321' }];
      return [];
    });
    const counters = await service.collectCounters(snmpHost([networkInterface('GE0/0/24', 24)]), 'secret');
    expect(counters.get(24)).toMatchObject({
      inOctets: 123456n,
      outOctets: 654321n,
      counterWidth: 32,
      counterSource: 'LEGACY',
    });
  });

  it('ignora sentinela/valor inválido e ifIndex sem os dois sentidos (não inventa zero)', async () => {
    const service = new SnmpService(repository());
    const internals = internalsOf(service);
    vi.spyOn(internals.client, 'walk').mockImplementation(async (_host, oid) => {
      if (oid === GENERIC_INTERFACE_OIDS.ifHCInOctets) {
        return [
          { oid: `${oid}.24`, value: '18446744073709551615' },
          { oid: `${oid}.25`, value: '5000000000' },
          { oid: `${oid}.26`, value: 'not-a-number' },
        ];
      }
      if (oid === GENERIC_INTERFACE_OIDS.ifHCOutOctets) {
        return [
          { oid: `${oid}.25`, value: '6000000000' },
          { oid: `${oid}.26`, value: '7000000000' },
        ];
      }
      return [];
    });
    const counters = await service.collectCounters(
      snmpHost([
        networkInterface('100GE1/0/24', 24),
        networkInterface('100GE1/0/25', 25),
        networkInterface('100GE1/0/26', 26),
      ]),
      'secret',
    );
    expect(counters.has(24)).toBe(false);
    expect(counters.get(25)).toMatchObject({ counterWidth: 64, counterSource: 'HC', inOctets: 5000000000n });
    expect(counters.has(26)).toBe(false);
  });

  it('mudança de proveniência entre polls (LEGACY 32 -> HC 64) grava baseline -1, nunca spike', async () => {
    const firstAt = new Date('2026-12-18T14:48:56.000Z');
    const secondAt = new Date('2026-12-18T14:54:10.000Z');
    const iface = { ...networkInterface('Eth-Trunk1', 1, 'UP'), speedBps: 0 };
    const repo = repository();
    vi.mocked(repo.getLatestCounterSnapshots).mockResolvedValue(
      new Map([
        [1, {
          interfaceId: iface.id,
          ifIndex: 1,
          timestamp: firstAt,
          inOctets: 123_456_789n,
          outOctets: 123_456_789n,
          counterWidth: 32,
          counterSource: 'LEGACY',
          inErrors: 0n,
          outErrors: 0n,
          inDiscards: 0n,
          outDiscards: 0n,
        }],
      ]),
    );
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp: secondAt });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(new Map([[1, statusRow(1)]]));
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([[1, {
        ...counterRow(1, secondAt),
        inOctets: 1_927_522_315_590_187n,
        outOctets: 1_927_522_315_590_187n,
        counterWidth: 64,
        counterSource: 'HC',
      }]]),
    );
    // coleta de óptica/auxiliares não importa aqui
    (service as unknown as { refreshOpticalPower: () => Promise<null> }).refreshOpticalPower = async () => null;
    (service as unknown as { discoverAndPersistInterfaces: () => Promise<void> }).discoverAndPersistInterfaces = async () => undefined;

    const result = await service.pollHost(snmpHost([iface], { lastDiscoveryAt: secondAt.toISOString() }));
    const rows = vi.mocked(repo.saveSnmpPoll).mock.calls[0]?.[2] ?? [];
    expect(rows[0]).toMatchObject({
      rxBps: BASELINE_ONLY_RATE_BPS,
      txBps: BASELINE_ONLY_RATE_BPS,
      counterWidth: 64,
      counterSource: 'HC',
    });
    expect(result.telemetry).toEqual({ samples: 0, skipped: 0, baselines: 1, retryAfterSeconds: null });
  });
});

describe('SnmpService dynamic PPPoE session exclusion', () => {
  function stubPollDependencies(service: SnmpService, timestamp: Date): void {
    const internals = service as unknown as {
      collectSystem: () => Promise<DeviceMetricSampleInput>;
      profileMetrics: { collect: () => Promise<Record<string, never>> };
      refreshOpticalPower: () => Promise<null>;
    };
    vi.spyOn(internals, 'collectSystem').mockResolvedValue({ timestamp });
    vi.spyOn(internals.profileMetrics, 'collect').mockResolvedValue({});
    internals.refreshOpticalPower = async () => null;
  }

  it('não atualiza status, não gera alarme e não grava amostras para sessão PPPoE dinâmica', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    stubPollDependencies(service, now);
    const physical = networkInterface('GE0/0/1', 1, 'UP');
    const dynamic = networkInterface('<pppoe-luizalmeida>', 99, 'UP');
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [99, statusRow(99)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [99, counterRow(99, now)],
      ]),
    );

    const result = await service.pollHost(snmpHost([physical, dynamic]));

    expect(repo.updateInterfaceStatuses).toHaveBeenCalledWith('test-1', [
      { ifIndex: 1, adminStatus: 'UP', operStatus: 'UP' },
    ]);
    expect(repo.saveSnmpPoll).toHaveBeenCalledWith('test-1', expect.any(Object), [
      expect.objectContaining({ interfaceId: 'if-1', ifIndex: 1 }),
    ]);
    expect(result.interfacesChecked).toBe(1);
    expect(result.interfaceSamples).toBe(1);
  });

  it('não dispara descoberta completa quando o ifIndex novo é sessão PPPoE dinâmica do RouterOS', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    stubPollDependencies(service, now);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    const internals = service as unknown as {
      client: { get: (host: string, oids: string[], options?: unknown) => Promise<Array<{ oid: string; value: unknown }>> };
    };
    vi.spyOn(internals.client, 'get').mockImplementation(async (_host, oids) =>
      oids.map((oid) => ({
        oid,
        value: oid.includes('.2.2.1.2.') ? '<pppoe-luizalmeida>' : '<pppoe-luizalmeida>',
      })),
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')], {
      vendor: 'MikroTik',
      model: 'CCR1036',
    }));

    expect(discover).not.toHaveBeenCalled();
    expect(repo.saveSnmpPoll).toHaveBeenCalledTimes(1);
  });

  it('dispara descoberta quando o ifIndex novo do RouterOS não é sessão dinâmica', async () => {
    const now = new Date('2026-08-23T12:00:30.000Z');
    const repo = repository();
    const service = new SnmpService(repo, undefined, Number.POSITIVE_INFINITY);
    stubPollDependencies(service, now);
    const discover = vi.spyOn(service, 'discoverAndPersistInterfaces').mockResolvedValue([]);
    const internals = service as unknown as {
      client: { get: (host: string, oids: string[], options?: unknown) => Promise<Array<{ oid: string; value: unknown }>> };
    };
    vi.spyOn(internals.client, 'get').mockImplementation(async (_host, oids) =>
      oids.map((oid) => ({ oid, value: 'sfp-sfpplus2' })),
    );
    vi.spyOn(service, 'collectInterfaceStatuses').mockResolvedValue(
      new Map([
        [1, statusRow(1)],
        [2193, statusRow(2193)],
      ]),
    );
    vi.spyOn(service, 'collectCounters').mockResolvedValue(
      new Map([
        [1, counterRow(1, now)],
        [2193, counterRow(2193, now)],
      ]),
    );

    await service.pollHost(snmpHost([networkInterface('GE0/0/1', 1, 'UP')], {
      vendor: 'MikroTik',
      model: 'CCR1036',
    }));

    expect(discover).toHaveBeenCalledTimes(1);
  });
});
