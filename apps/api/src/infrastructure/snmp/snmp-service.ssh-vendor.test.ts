import { describe, expect, it, vi } from 'vitest';
import type { HostRecord, NetworkInterface } from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { SshInterfaceService } from '../ssh/ssh-interface-service';
import { SnmpService } from './snmp-service';

function networkInterface(name: string, ifIndex: number): NetworkInterface {
  return {
    id: `if-${ifIndex}`,
    deviceId: 'host-1',
    name,
    alias: '',
    description: name,
    ifIndex,
    mac: '',
    mtu: 1500,
    speedBps: 1_000_000_000,
    adminStatus: 'UP',
    operStatus: 'UP',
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

function device(vendor: string, interfaces: NetworkInterface[]): HostRecord {
  return {
    id: 'host-1',
    name: 'Host 1',
    vendor,
    sshEnabled: true,
    ssh: { host: '10.0.0.1', port: 22, username: 'operator' },
    interfaces,
  } as HostRecord;
}

interface DiscoveryInternals {
  discoverInterfacesDetailed: (
    device: HostRecord,
  ) => Promise<{ interfaces: NetworkInterface[]; complete: boolean }>;
  discoverAndPersist: (
    device: HostRecord,
    mode: 'FULL' | 'METADATA_ONLY',
  ) => Promise<NetworkInterface[]>;
}

function setup(vendor: string) {
  const interfaces = [networkInterface('ether1', 1)];
  const repository = {
    updateSourceHealth: vi.fn().mockResolvedValue(undefined),
    replaceInterfaces: vi.fn().mockImplementation(async (_id, replaced) => replaced),
  } as unknown as HostRepository;
  const sshInterfaces = {
    enrichInterfaces: vi.fn().mockResolvedValue(interfaces),
    enrichInterfaceMetadata: vi.fn().mockResolvedValue(interfaces),
  };
  const service = new SnmpService(repository, sshInterfaces as unknown as SshInterfaceService);
  const internals = service as unknown as DiscoveryInternals;
  internals.discoverInterfacesDetailed = vi.fn().mockResolvedValue({ interfaces, complete: true });
  return { device: device(vendor, interfaces), internals, repository, sshInterfaces };
}

describe('SnmpService — enriquecimento SSH de interfaces por vendor', () => {
  it('pula o enriquecimento SSH para MikroTik (sem comandos Huawei e sem marcar SSH como falho)', async () => {
    const { device: host, internals, repository, sshInterfaces } = setup('Mikrotik');

    await internals.discoverAndPersist(host, 'FULL');

    expect(sshInterfaces.enrichInterfaces).not.toHaveBeenCalled();
    expect(sshInterfaces.enrichInterfaceMetadata).not.toHaveBeenCalled();
    expect(repository.updateSourceHealth).not.toHaveBeenCalled();
    expect(repository.replaceInterfaces).toHaveBeenCalledTimes(1);
  });

  it.each(['Huawei', 'Juniper', 'unknown'])(
    'mantem o enriquecimento SSH para %s',
    async (vendor) => {
      const { device: host, internals, repository, sshInterfaces } = setup(vendor);

      await internals.discoverAndPersist(host, 'FULL');

      expect(sshInterfaces.enrichInterfaces).toHaveBeenCalledTimes(1);
      expect(repository.updateSourceHealth).toHaveBeenCalledWith(
        'host-1',
        expect.objectContaining({ source: 'SSH', state: 'CONNECTED' }),
      );
    },
  );
});
