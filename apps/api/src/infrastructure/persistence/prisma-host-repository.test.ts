import { describe, expect, it, vi } from 'vitest';
import type { HostRecord, NetworkInterface } from '@gmj/shared';
import { PrismaHostRepository } from './prisma-host-repository';

function existingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'iface-1', ifIndex: 1, name: 'Eth-Trunk1', alias: null, description: null,
    mac: null, mtu: 1500, speedBps: 1_000_000_000n, adminStatus: 'UP', operStatus: 'UP',
    rxPowerDbm: null, txPowerDbm: null, opticalLanes: null, opticalLaneSource: null,
    opticalLanesUpdatedAt: null, opticalSource: null, opticalUpdatedAt: null,
    dataSources: ['SNMP'], ...overrides,
  };
}

function networkInterface(overrides: Partial<NetworkInterface> = {}): NetworkInterface {
  return {
    id: 'temp-id', deviceId: 'device-1', name: 'Eth-Trunk1', alias: '', description: '',
    ifIndex: 1, mac: '', mtu: 1500, speedBps: 1_000_000_000,
    adminStatus: 'UP', operStatus: 'UP', rxBps: 0, txBps: 0,
    rxUtilization: 0, txUtilization: 0, rxErrors: 0, txErrors: 0,
    rxDiscards: 0, txDiscards: 0, dataSources: ['SNMP'], ...overrides,
  };
}

function opticalInterface(): NetworkInterface {
  return {
    id: 'if-40ge', deviceId: 'device-1', name: '40GE0/0/1', alias: '', description: '',
    ifIndex: 1, mac: '', mtu: 1500, speedBps: 40_000_000_000,
    adminStatus: 'UP', operStatus: 'UP', rxBps: 0, txBps: 0,
    rxUtilization: 0, txUtilization: 0, rxErrors: 0, txErrors: 0,
    rxDiscards: 0, txDiscards: 0,
    rxPowerDbm: -12.01, txPowerDbm: 0.17,
    opticalSource: 'SNMP', opticalUpdatedAt: '2026-08-23T12:00:01.000Z',
    opticalLaneSource: 'SSH', opticalLanesUpdatedAt: '2026-08-23T12:00:02.000Z',
    opticalLanes: [0, 1, 2, 3].map((lane) => ({
      lane,
      rxPowerDbm: -12 + lane,
      txPowerDbm: 0.2 + lane,
    })),
    dataSources: ['SNMP', 'SSH'],
  };
}

describe('PrismaHostRepository optical persistence', () => {
  it('persists one combined SNMP scalar plus SSH lane sample per interface and execution', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const transactionClient = {
      interface: { updateMany },
      interfaceOpticalSample: { createMany },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    const networkInterface = opticalInterface();

    await repository.updateInterfaceOptics(
      'device-1',
      [networkInterface, { ...networkInterface, id: 'duplicate-id-for-same-ifindex' }],
      new Date('2026-08-23T12:00:00.000Z'),
    );

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledTimes(1);
    const data = createMany.mock.calls[0]?.[0]?.data;
    expect(data).toHaveLength(1);
    expect(data?.[0]).toMatchObject({
      interfaceId: 'if-40ge',
      rxPowerDbm: -12.01,
      txPowerDbm: 0.17,
      opticalLanes: expect.arrayContaining([
        expect.objectContaining({ lane: 3, rxPowerDbm: -9, txPowerDbm: 3.2 }),
      ]),
    });
  });

  it('does not persist a history sample when this execution collected no useful optics', async () => {
    const transactionClient = {
      interface: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      interfaceOpticalSample: { createMany: vi.fn() },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    const stale = {
      ...opticalInterface(),
      opticalUpdatedAt: '2026-08-23T11:00:00.000Z',
      opticalLanesUpdatedAt: '2026-08-23T11:00:00.000Z',
    };

    await repository.updateInterfaceOptics(
      'device-1',
      [stale],
      new Date('2026-08-23T12:00:00.000Z'),
    );

    expect(transactionClient.interfaceOpticalSample.createMany).not.toHaveBeenCalled();
  });

  it('returns every stored SNMP lane through the optical-history repository contract', async () => {
    const prisma = {
      interfaceOpticalSample: {
        findMany: vi.fn().mockResolvedValue([{
          timestamp: new Date('2026-08-23T12:00:05.000Z'),
          rxPowerDbm: -3.71,
          txPowerDbm: 0.77,
          opticalLanes: [
            { lane: 0, rxPowerDbm: -3.71, txPowerDbm: 0.77 },
            { lane: 2, rxPowerDbm: -3.09, txPowerDbm: 0.62 },
            { lane: 5, rxPowerDbm: -2.98, txPowerDbm: 1.19 },
          ],
        }]),
      },
    };
    const repository = new PrismaHostRepository(prisma as never, null);

    const [point] = await repository.getInterfaceOpticalHistory('if-100ge', '15m');

    expect(point?.lanes.map((lane) => lane.lane)).toEqual([0, 2, 5]);
    expect(point?.lanes[2]).toMatchObject({
      lane: 5,
      rxAvg: -2.98,
      txAvg: 1.19,
    });
  });

  it('returns all four lanes of a recent multi-lane sample', async () => {
    const prisma = {
      interfaceOpticalSample: {
        findMany: vi.fn().mockResolvedValue([{
          timestamp: new Date(Date.now() - 5 * 60_000),
          rxPowerDbm: -3.71,
          txPowerDbm: 0.77,
          opticalLanes: [0, 1, 2, 3].map((lane) => ({
            lane,
            rxPowerDbm: -3.71 + lane,
            txPowerDbm: 0.77 + lane,
          })),
        }]),
      },
    };
    const repository = new PrismaHostRepository(prisma as never, null);

    const [point] = await repository.getInterfaceOpticalHistory('if-100ge', '1h');

    expect(point?.lanes.map((lane) => lane.lane)).toEqual([0, 1, 2, 3]);
  });

  it('queries each optical history period with a rolling window relative to now', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = { interfaceOpticalSample: { findMany } };
    const repository = new PrismaHostRepository(prisma as never, null);

    const cases = [
      { period: '15m' as const, ms: 15 * 60_000 },
      { period: '1h' as const, ms: 60 * 60_000 },
      { period: '6h' as const, ms: 6 * 60 * 60_000 },
    ];
    for (const { period, ms } of cases) {
      const started = Date.now();
      await repository.getInterfaceOpticalHistory('if-100ge', period);
      const finished = Date.now();
      const gte = findMany.mock.calls.at(-1)?.[0]?.where?.timestamp?.gte?.getTime();
      expect(typeof gte).toBe('number');
      expect(gte).toBeGreaterThanOrEqual(started - ms - 1_000);
      expect(gte).toBeLessThanOrEqual(finished - ms + 1_000);
    }
  });
});

describe('PrismaHostRepository interface status persistence', () => {
  it('updates statuses by host and ifIndex without overwriting a missing operStatus', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue([
      { id: 'iface-23', ifIndex: 23, operStatus: 'UP' },
      { id: 'iface-24', ifIndex: 24, operStatus: 'DOWN' },
    ]);
    const transactionClient = { interface: { updateMany, findMany } };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<unknown>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);

    const transitions = await repository.updateInterfaceStatuses('device-1', [
      { ifIndex: 23, adminStatus: 'UP', operStatus: 'UP' },
      { ifIndex: 24, adminStatus: 'UP' },
    ]);

    expect(transitions).toEqual([]);
    expect(updateMany).toHaveBeenNthCalledWith(1, {
      where: { deviceId: 'device-1', ifIndex: 23n },
      data: { adminStatus: 'UP', operStatus: 'UP' },
    });
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: { deviceId: 'device-1', ifIndex: 24n },
      data: { adminStatus: 'UP' },
    });
  });

  it('reports operStatus transitions comparing the persisted value before the update', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue([
      { id: 'iface-23', ifIndex: 23, operStatus: 'UP' },
      { id: 'iface-24', ifIndex: 24, operStatus: 'DOWN' },
    ]);
    const transactionClient = { interface: { updateMany, findMany } };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<unknown>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);

    const transitions = await repository.updateInterfaceStatuses('device-1', [
      { ifIndex: 23, operStatus: 'DOWN' },
      { ifIndex: 24, operStatus: 'UP' },
    ]);

    expect(transitions).toEqual([
      { deviceId: 'device-1', interfaceId: 'iface-23', ifIndex: 23, previousStatus: 'UP', newStatus: 'DOWN' },
      { deviceId: 'device-1', interfaceId: 'iface-24', ifIndex: 24, previousStatus: 'DOWN', newStatus: 'UP' },
    ]);
  });
});

describe('PrismaHostRepository interface replacement persistence', () => {
  it('preserves the persistent id of an existing interface matched by hostId + ifIndex', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'abc', ifIndex: 23 });
    const findMany = vi.fn().mockResolvedValue([{
      id: 'abc', ifIndex: 23, name: 'Eth-Trunk23', alias: null, description: null,
      mac: null, mtu: 1500, speedBps: 1000000000n,
      rxPowerDbm: null, txPowerDbm: null,
      opticalLanes: null, opticalLaneSource: null, opticalLanesUpdatedAt: null,
      opticalSource: null, opticalUpdatedAt: null, dataSources: ['SNMP'],
    }]);
    const transactionClient = {
      interface: { findMany, upsert },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({
      interfaces: [{ id: 'abc', ifIndex: 23 }],
    } as HostRecord);

    const input: NetworkInterface = {
      id: 'abc', deviceId: 'device-1', name: 'Eth-Trunk23', alias: '', description: '',
      ifIndex: 23, mac: '', mtu: 1500, speedBps: 1_000_000_000,
      adminStatus: 'UP', operStatus: 'UP', rxBps: 0, txBps: 0,
      rxUtilization: 0, txUtilization: 0, rxErrors: 0, txErrors: 0,
      rxDiscards: 0, txDiscards: 0, dataSources: ['SNMP'],
    };

    const result = await repository.replaceInterfaces('device-1', [input]);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { deviceId_ifIndex: { deviceId: 'device-1', ifIndex: 23n } },
    }));
    const upsertArgs = upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create).not.toHaveProperty('id');
    expect(upsertArgs.update).not.toHaveProperty('id');
    expect(result[0]?.id).toBe('abc');
  });

  it('adds a new interface and does not delete interfaces that are no longer seen', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'new-id', ifIndex: 2193 });
    const findMany = vi.fn().mockResolvedValue([]);
    const deleteMany = vi.fn();
    const transactionClient = {
      interface: { findMany, upsert, deleteMany },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({
      interfaces: [{ id: 'new-id', ifIndex: 2193 }],
    } as HostRecord);

    await repository.replaceInterfaces('device-1', [{
      id: 'temp-id', deviceId: 'device-1', name: 'Eth-Trunk1.2193', alias: '', description: '',
      ifIndex: 2193, mac: '', mtu: 1500, speedBps: 0,
      adminStatus: 'DOWN', operStatus: 'DOWN', rxBps: 0, txBps: 0,
      rxUtilization: 0, txUtilization: 0, rxErrors: 0, txErrors: 0,
      rxDiscards: 0, txDiscards: 0, dataSources: ['SNMP'],
    }]);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { deviceId_ifIndex: { deviceId: 'device-1', ifIndex: 2193n } },
    }));
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('marks interfaces absent from a complete discovery as UNKNOWN without deleting them', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-23', ifIndex: 23 });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const deleteMany = vi.fn();
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'iface-23', ifIndex: 23, name: 'Eth-Trunk23', operStatus: 'UP', adminStatus: 'UP' }),
      existingRow({ id: 'iface-309', ifIndex: 309, name: 'Eth-Trunk1.2193', operStatus: 'UP', adminStatus: 'UP' }),
    ]);
    const transactionClient = {
      interface: { findMany, upsert, updateMany, deleteMany },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 23, name: 'Eth-Trunk23' })], { reconcileMissing: true });

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['iface-309'] } },
      data: { operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' },
    });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('does not reconcile when discovery is incomplete or not confirmed', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-23', ifIndex: 23 });
    const updateMany = vi.fn();
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'iface-309', ifIndex: 309, name: 'Eth-Trunk1.2193', operStatus: 'UP', adminStatus: 'UP' }),
    ]);
    const transactionClient = {
      interface: { findMany, upsert, updateMany },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 23, name: 'Eth-Trunk23' })]);
    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 23, name: 'Eth-Trunk23' })], { reconcileMissing: false });

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('recovers a UNKNOWN interface status when it reappears in discovery', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-309', ifIndex: 309 });
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'iface-309', ifIndex: 309, name: 'Eth-Trunk1.2193', operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' }),
    ]);
    const transactionClient = {
      interface: { findMany, upsert },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 309, name: 'Eth-Trunk1.2193', operStatus: 'UP', adminStatus: 'UP' })], { reconcileMissing: true });

    const update = upsert.mock.calls[0]?.[0]?.update;
    expect(update).toMatchObject({ operStatus: 'UP', adminStatus: 'UP' });
  });

  it('does not treat a fallback if<index> name as ifIndex reuse', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-1', ifIndex: 1 });
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'iface-1', ifIndex: 1, name: '100GE0/0/1', operStatus: 'UP', adminStatus: 'UP' }),
    ]);
    const transactionClient = { interface: { findMany, upsert }, device: { update: vi.fn() } };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 1, name: 'if1' })]);

    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('does not let a reused ifIndex inherit history from a different interface identity', async () => {
    const upsert = vi.fn();
    const update = vi.fn().mockResolvedValue({ id: 'old-id' });
    const create = vi.fn().mockResolvedValue({ id: 'new-id' });
    const updateMany = vi.fn();
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'old-id', ifIndex: 309, name: 'Eth-Trunk1.2193', operStatus: 'UP', adminStatus: 'UP' }),
    ]);
    const transactionClient = {
      interface: { findMany, upsert, update, create, updateMany },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: 309, name: 'Eth-Trunk100.2193', operStatus: 'DOWN', adminStatus: 'DOWN' })], { reconcileMissing: true });

    expect(upsert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: { id: 'old-id' },
      data: expect.objectContaining({ ifIndex: expect.any(BigInt), operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' }),
    });
    expect(update.mock.calls[0]?.[0]?.data.ifIndex).toBeLessThan(0n);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ deviceId: 'device-1', ifIndex: 309n, name: 'Eth-Trunk100.2193', operStatus: 'DOWN' }),
    });
  });

  it('stores and queries ifIndex above INT4 as BIGINT without truncation', async () => {
    const high = 4194312192;
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-high', ifIndex: BigInt(high) });
    const findMany = vi.fn().mockResolvedValue([]);
    const transactionClient = {
      interface: { findMany, upsert },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [networkInterface({ ifIndex: high, name: 'GPON 0/1/0' })]);

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { deviceId_ifIndex: { deviceId: 'device-1', ifIndex: BigInt(high) } },
      create: expect.objectContaining({ ifIndex: BigInt(high) }),
    }));
  });

  it('updates statuses above INT4 with BIGINT and returns the transition with a number', async () => {
    const high = 4194312192;
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue([{ id: 'iface-high', ifIndex: BigInt(high), operStatus: 'DOWN' }]);
    const transactionClient = { interface: { updateMany, findMany } };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<unknown>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);

    const transitions = await repository.updateInterfaceStatuses('device-1', [{ ifIndex: high, operStatus: 'UP' }]);

    expect(updateMany).toHaveBeenCalledWith({
      where: { deviceId: 'device-1', ifIndex: BigInt(high) },
      data: { operStatus: 'UP' },
    });
    expect(transitions).toEqual([{
      deviceId: 'device-1',
      interfaceId: 'iface-high',
      ifIndex: high,
      previousStatus: 'DOWN',
      newStatus: 'UP',
    }]);
    expect(JSON.parse(JSON.stringify(transitions))).toEqual([{
      deviceId: 'device-1',
      interfaceId: 'iface-high',
      ifIndex: high,
      previousStatus: 'DOWN',
      newStatus: 'UP',
    }]);
  });
});

describe('PrismaHostRepository SNMP host lease', () => {
  it('adquire renovando lease expirado, cria quando não existe e recusa P2002/P2021', async () => {
    const updateMany = vi.fn();
    const create = vi.fn();
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = { snmpHostLease: { updateMany, create, deleteMany } };
    const repository = new PrismaHostRepository(prisma as never, null);

    updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(repository.acquireSnmpHostLease('host-1', 'owner-1', 60_000)).resolves.toBe(true);
    expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { hostId: 'host-1', OR: [{ ownerId: 'owner-1' }, { expiresAt: { lte: expect.any(Date) } }] },
      data: expect.objectContaining({ ownerId: 'owner-1', expiresAt: expect.any(Date) }),
    }));

    updateMany.mockResolvedValueOnce({ count: 0 });
    create.mockResolvedValueOnce({});
    await expect(repository.acquireSnmpHostLease('host-1', 'owner-1', 60_000)).resolves.toBe(true);

    updateMany.mockResolvedValueOnce({ count: 0 });
    create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(repository.acquireSnmpHostLease('host-1', 'owner-2', 60_000)).resolves.toBe(false);

    updateMany.mockRejectedValueOnce({ code: 'P2021' });
    await expect(repository.acquireSnmpHostLease('host-1', 'owner-1', 60_000)).resolves.toBe(false);

    await repository.releaseSnmpHostLease('host-1', 'owner-1');
    expect(deleteMany).toHaveBeenCalledWith({ where: { hostId: 'host-1', ownerId: 'owner-1' } });
  });

  it('renova somente lease válido do mesmo dono e falha fechado se a tabela não existir', async () => {
    const updateMany = vi.fn();
    const repository = new PrismaHostRepository({ snmpHostLease: { updateMany } } as never, null);

    updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(repository.renewSnmpHostLease('host-1', 'owner-1', 60_000)).resolves.toBe(true);
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { hostId: 'host-1', ownerId: 'owner-1', expiresAt: { gt: expect.any(Date) } },
        data: expect.objectContaining({ expiresAt: expect.any(Date), updatedAt: expect.any(Date) }),
      }),
    );

    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(repository.renewSnmpHostLease('host-1', 'owner-2', 60_000)).resolves.toBe(false);

    updateMany.mockRejectedValueOnce({ code: 'P2021' });
    await expect(repository.renewSnmpHostLease('host-1', 'owner-1', 60_000)).resolves.toBe(false);
  });
});

describe('PrismaHostRepository dynamic PPPoE session exclusion', () => {
  it('não persiste sessões PPPoE dinâmicas na descoberta e mantém apenas interfaces monitoráveis', async () => {
    const upsert = vi.fn().mockResolvedValue({ id: 'iface-1' });
    const findMany = vi.fn().mockResolvedValue([]);
    const transactionClient = {
      interface: { findMany, upsert },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) =>
        operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [
      networkInterface({ ifIndex: 1, name: 'Eth-Trunk1' }),
      networkInterface({ ifIndex: 2, name: '<pppoe-luizalmeida>', description: '<pppoe-luizalmeida>' }),
      networkInterface({ ifIndex: 3, name: 'pp0.12345', description: 'pp0.12345' }),
    ], { reconcileMissing: true });

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { deviceId_ifIndex: { deviceId: 'device-1', ifIndex: 1n } },
    }));
  });

  it('preserva linha legada dinâmica em colisão de ifIndex (sem apagar histórico) e cria nova identidade', async () => {
    const upsert = vi.fn();
    const update = vi.fn().mockResolvedValue({ id: 'legacy-dyn' });
    const create = vi.fn().mockResolvedValue({ id: 'new-if' });
    const updateMany = vi.fn();
    const findMany = vi.fn().mockResolvedValue([
      existingRow({ id: 'legacy-dyn', ifIndex: 23, name: '<pppoe-old-login>', description: '<pppoe-old-login>' }),
    ]);
    const transactionClient = {
      interface: { findMany, upsert, update, create, updateMany },
      device: { update: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (tx: typeof transactionClient) => Promise<void>) => operation(transactionClient)),
    };
    const repository = new PrismaHostRepository(prisma as never, null);
    vi.spyOn(repository, 'getHost').mockResolvedValue({ interfaces: [] } as unknown as HostRecord);

    await repository.replaceInterfaces('device-1', [
      networkInterface({ ifIndex: 23, name: 'Eth-Trunk23', description: 'Eth-Trunk23', operStatus: 'UP', adminStatus: 'UP' }),
    ], { reconcileMissing: true });

    expect(upsert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: { id: 'legacy-dyn' },
      data: expect.objectContaining({ ifIndex: expect.any(BigInt), operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' }),
    });
    expect(update.mock.calls[0]?.[0]?.data.ifIndex).toBeLessThan(0n);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ deviceId: 'device-1', ifIndex: 23n, name: 'Eth-Trunk23' }),
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('ignora sessões PPPoE dinâmicas ao carregar o último snapshot de contadores do poll', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new PrismaHostRepository({ $queryRaw: queryRaw } as never, null);

    await repository.getLatestCounterSnapshots('device-1');

    const query = queryRaw.mock.calls[0]?.[0] as { strings?: string[] };
    const text = Array.isArray(query?.strings) ? query.strings.join('?') : '';
    expect(text).toContain(`LIKE '<pppoe-%'`);
    expect(text).toContain('pp0');
  });
});
