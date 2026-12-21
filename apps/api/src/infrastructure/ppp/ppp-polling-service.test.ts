import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { makeHost, makeInterface } from '../../test-fixtures';
import type { PppRepository } from './ppp-repository';
import { PppPollingService } from './ppp-polling-service';

function makeClient(rows: Array<{ oid: string; value: string | number | Uint8Array }>) {
  return { get: vi.fn().mockResolvedValue(rows) };
}

function makeRepository(): PppRepository & {
  saveReading: ReturnType<typeof vi.fn>;
  markUnsupported: ReturnType<typeof vi.fn>;
  saveFailure: ReturnType<typeof vi.fn>;
} {
  return {
    saveReading: vi.fn().mockResolvedValue(undefined),
    markUnsupported: vi.fn().mockResolvedValue(undefined),
    saveFailure: vi.fn().mockResolvedValue(undefined),
  };
}

function huaweiHost(): HostRecord {
  return makeHost({
    id: 'huawei-ppp',
    hostname: 'NE40-BRAS-01',
    vendor: 'Huawei',
    model: 'NE40E-X8A',
    snmpEnabled: true,
    snmp: {
      version: 'SNMP_V2C',
      host: '10.100.101.8',
      port: 161,
      username: '',
      securityLevel: 'NO_AUTH_NO_PRIV',
      authProtocol: null,
      privacyProtocol: null,
      credentialConfigured: true,
    },
  });
}

describe('PppPollingService', () => {
  it('reads the Huawei PPP online OID and persists a valid reading', async () => {
    const client = makeClient([{ oid: '1.3.6.1.4.1.2011.5.2.1.14.1.2.0', value: 12_438 }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', {
      vendor: 'Huawei',
      model: 'NE40E-X8A',
      sysObjectId: '1.3.6.1.4.1.2011.2.62.30',
    });

    expect(result).toMatchObject({ supported: true, error: null });
    expect(client.get).toHaveBeenCalledWith(
      '10.100.101.8',
      ['1.3.6.1.4.1.2011.5.2.1.14.1.2.0'],
      expect.objectContaining({ community: 'community' }),
    );
    expect(repository.saveReading).toHaveBeenCalledWith('huawei-ppp', {
      supported: true,
      online: 12_438,
      source: 'SNMP_HUAWEI',
      updatedAt: expect.any(Date),
    });
  });

  it('reads the MikroTik PPP online OID and tags the source as SNMP_MIKROTIK', async () => {
    const client = makeClient([{ oid: '1.3.6.1.4.1.9.9.150.1.1.1.0', value: 2_048 }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);
    const host = makeHost({
      id: 'mikrotik-ppp',
      hostname: 'CCR-BNG-01',
      vendor: 'MikroTik',
      model: 'CCR1036',
      snmpEnabled: true,
      snmp: {
        version: 'SNMP_V2C',
        host: '10.100.101.9',
        port: 161,
        username: '',
        securityLevel: 'NO_AUTH_NO_PRIV',
        authProtocol: null,
        privacyProtocol: null,
        credentialConfigured: true,
      },
    });

    await service.poll(host, 'community', {
      vendor: 'MikroTik',
      sysDescr: 'RouterOS CCR1036-8G-2S+',
    });

    expect(repository.saveReading).toHaveBeenCalledWith('mikrotik-ppp', {
      supported: true,
      online: 2_048,
      source: 'SNMP_MIKROTIK',
      updatedAt: expect.any(Date),
    });
  });

  it('treats zero as a valid reading (never a timeout)', async () => {
    const client = makeClient([{ oid: '1.3.6.1.4.1.2011.5.2.1.14.1.2.0', value: 0 }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Huawei', model: 'NE40E-X8A' });

    expect(result.supported).toBe(true);
    expect(repository.saveReading).toHaveBeenCalledWith('huawei-ppp', {
      supported: true,
      online: 0,
      source: 'SNMP_HUAWEI',
      updatedAt: expect.any(Date),
    });
    expect(repository.saveFailure).not.toHaveBeenCalled();
  });

  it('marks unsupported when the device answers NoSuchObject (net-snmp returns empty varbinds)', async () => {
    const client = makeClient([]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Huawei', model: 'NE40E-X8A' });

    expect(result).toMatchObject({ supported: false, error: null });
    expect(repository.markUnsupported).toHaveBeenCalledWith('huawei-ppp', expect.any(Date));
    expect(repository.saveFailure).not.toHaveBeenCalled();
    expect(repository.saveReading).not.toHaveBeenCalled();
  });

  it('marks unsupported when a client returns textual No Such Object', async () => {
    const client = makeClient([{
      oid: '1.3.6.1.4.1.2011.5.2.1.14.1.2.0',
      value: 'No Such Object available on this agent at this OID',
    }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Huawei', model: 'NE40E-X8A' });

    expect(result).toMatchObject({ supported: false, error: null });
    expect(repository.markUnsupported).toHaveBeenCalledWith('huawei-ppp', expect.any(Date));
    expect(repository.saveReading).not.toHaveBeenCalled();
  });

  it('preserva o último valor válido em valor inválido (não trata como zero)', async () => {
    const client = makeClient([{ oid: '1.3.6.1.4.1.2011.5.2.1.14.1.2.0', value: 'not-a-number' }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Huawei', model: 'NE40E-X8A' });

    expect(result).toMatchObject({ supported: null, error: 'invalid value' });
    expect(repository.saveFailure).toHaveBeenCalledWith('huawei-ppp', expect.any(Date), 'Valor PPP inválido via SNMP');
    expect(repository.saveReading).not.toHaveBeenCalled();
  });

  it('MikroTik com sessões PPP não-PPPoE no inventário: marca limitação sem consultar OID ou inventar total', async () => {
    const client = makeClient([{ oid: '1.3.6.1.4.1.9.9.150.1.1.1.0', value: 3 }]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);
    const host = makeHost({
      id: 'mikrotik-mixed',
      hostname: 'RB1016-NOC',
      vendor: 'MikroTik',
      model: 'RB1016',
      snmpEnabled: true,
      snmp: {
        version: 'SNMP_V2C',
        host: '10.100.101.11',
        port: 161,
        username: '',
        securityLevel: 'NO_AUTH_NO_PRIV',
        authProtocol: null,
        privacyProtocol: null,
        credentialConfigured: true,
      },
    });
    host.interfaces = [makeInterface({
      id: 'if-pptp',
      deviceId: host.id,
      name: '<pptp-josenoc>',
      description: '<pptp-josenoc>',
      ifIndex: 23,
    })];

    const result = await service.poll(host, 'community', {
      vendor: 'MikroTik',
      sysDescr: 'RouterOS CCR1016-12G',
    });

    expect(result).toMatchObject({ supported: false, error: 'non-pppoe-ppp-sessions' });
    expect(repository.markUnsupported).toHaveBeenCalledWith('mikrotik-mixed', expect.any(Date));
    expect(client.get).not.toHaveBeenCalled();
    expect(repository.saveReading).not.toHaveBeenCalled();
  });

  it('preserves the last valid value on timeout (never turns it into zero)', async () => {
    const client = { get: vi.fn().mockRejectedValue(new Error('SNMP timeout')) };
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Huawei', model: 'NE40E-X8A' });

    expect(result).toMatchObject({ supported: null, error: 'SNMP timeout' });
    expect(repository.saveReading).not.toHaveBeenCalled();
    expect(repository.saveFailure).toHaveBeenCalledWith('huawei-ppp', expect.any(Date), 'SNMP timeout');
  });

  it('marks unsupported when the selected profile has no PPP OID', async () => {
    const client = makeClient([]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);

    const result = await service.poll(huaweiHost(), 'community', { vendor: 'Juniper' });

    expect(result).toMatchObject({ supported: false, error: null });
    expect(repository.markUnsupported).toHaveBeenCalledWith('huawei-ppp', expect.any(Date));
    expect(repository.saveReading).not.toHaveBeenCalled();
  });

  it('Juniper MX: registra limitação sem WALK periódico da subscriber table e sem GET escalar inventado', async () => {
    const client = makeClient([]);
    const repository = makeRepository();
    const service = new PppPollingService(client, repository);
    const host = makeHost({
      id: 'juniper-mx',
      hostname: 'MX-BNG-01',
      vendor: 'Juniper',
      model: 'MX204',
      snmpEnabled: true,
      snmp: {
        version: 'SNMP_V2C',
        host: '10.100.101.10',
        port: 161,
        username: '',
        securityLevel: 'NO_AUTH_NO_PRIV',
        authProtocol: null,
        privacyProtocol: null,
        credentialConfigured: true,
      },
    });

    const result = await service.poll(host, 'community', {
      vendor: 'Juniper',
      model: 'MX204',
      sysDescr: 'Juniper Networks MX204 Junos',
    });

    expect(result).toMatchObject({ supported: false, error: null });
    expect(repository.markUnsupported).toHaveBeenCalledWith('juniper-mx', expect.any(Date));
    expect(client.get).not.toHaveBeenCalled();
    expect(repository.saveReading).not.toHaveBeenCalled();
  });
});
