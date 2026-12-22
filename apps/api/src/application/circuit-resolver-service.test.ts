import { describe, expect, it, vi } from 'vitest';
import type { BgpDashboardPeer, HostRecord } from '@gmj/shared';
import type { SnmpClient, SnmpVarBind } from '../domain/ports';
import type { BgpRepository } from '../infrastructure/bgp/bgp-repository';
import { JUNIPER_PEER_STATE_OID } from '../infrastructure/bgp/juniper-bgp-snmp';
import type { HostRepository } from '../infrastructure/persistence/host-repository';
import {
  CircuitResolverService,
  circuitQueryTokens,
  maskFromPrefix,
  prefixLengthFromMask,
} from './circuit-resolver-service';

function ipv4Bytes(address: string): number[] {
  return address.split('.').map(Number);
}

function juniperStateOid(local: string, remote: string, routingInstance = 0): string {
  return `${JUNIPER_PEER_STATE_OID}.${routingInstance}.1.${ipv4Bytes(local).join('.')}.1.${ipv4Bytes(remote).join('.')}`;
}

function mx204Peer(overrides: Partial<BgpDashboardPeer> = {}): BgpDashboardPeer {
  return {
    id: 'peer-itop',
    deviceId: 'mx204',
    deviceHostname: 'BHE-VTA-MX204-BGP-01',
    deviceDisplayName: 'VTA-MX204-BGP-01',
    bgpMonitoringEnabled: true,
    peerAddress: '10.200.200.230',
    displayName: 'ITOP',
    addressFamily: 'IPV4',
    localAs: '268568',
    remoteAs: '264385',
    role: 'PEER',
    monitoringEnabled: true,
    stateCode: 6,
    state: 'ESTABLISHED',
    established: true,
    adminState: 'UNKNOWN',
    adminStateCheckedAt: null,
    receivedPrefixes: 1,
    establishedSince: '2026-12-11T00:00:00.000Z',
    lastPollingAt: '2026-12-22T13:54:18.000Z',
    lastDiscoveryAt: '2026-12-22T13:58:34.000Z',
    peerDescription: 'ITOP',
    interface: {
      id: 'if-730',
      name: 'ae0.3045',
      alias: 'ITOP',
      description: 'ITOP',
      rxBps: null,
      txBps: null,
      speedBps: null,
      operStatus: 'UP',
      adminStatus: 'UP',
      rxPowerDbm: null,
      txPowerDbm: null,
      opticalUpdatedAt: null,
    },
    ...overrides,
  };
}

function mx204Host(overrides: Partial<HostRecord> = {}): HostRecord {
  return {
    id: 'mx204',
    hostname: 'BHE-VTA-MX204-BGP-01',
    displayName: 'VTA-MX204-BGP-01',
    vendor: 'Juniper',
    model: 'MX204',
    snmpEnabled: true,
    snmp: { version: 'SNMP_V2C', host: '45.168.203.250', port: 161, username: '', securityLevel: 'NO_AUTH_NO_PRIV', authProtocol: null, privacyProtocol: null, credentialConfigured: true },
    interfaces: [
      {
        id: 'if-730',
        deviceId: 'mx204',
        name: 'ae0.3045',
        alias: 'ITOP',
        description: 'ITOP',
        ifIndex: 730,
        adminStatus: 'UP',
        operStatus: 'UP',
      },
    ],
    ...overrides,
  } as unknown as HostRecord;
}

function setup(options: {
  peers?: BgpDashboardPeer[];
  host?: HostRecord | null;
  snmpWalk?: (host: string, oid: string) => Promise<SnmpVarBind[]>;
  community?: string | null;
} = {}) {
  const peers = options.peers ?? [mx204Peer()];
  const listDashboardPeers = vi.fn(async () => peers);
  const getHost = vi.fn(async (id: string) => (options.host === undefined ? (id === 'mx204' ? mx204Host() : null) : options.host));
  const getDecryptedSnmpCredentials = vi.fn(async () => (options.community === null ? null : { community: options.community ?? 'segredo' }));
  const walk = vi.fn(options.snmpWalk ?? (async () => [] as SnmpVarBind[]));
  const snmp = { walk, get: vi.fn(async () => [] as SnmpVarBind[]) } as unknown as SnmpClient;
  const service = new CircuitResolverService({
    bgp: { listDashboardPeers } as unknown as Pick<BgpRepository, 'listDashboardPeers'>,
    hosts: { getHost, getDecryptedSnmpCredentials } as unknown as Pick<HostRepository, 'getHost' | 'getDecryptedSnmpCredentials'>,
    snmp,
    now: () => new Date('2026-12-22T16:00:00.000Z'),
    operatorName: 'IMPLANTAR',
  });
  return { service, listDashboardPeers, getHost, getDecryptedSnmpCredentials, walk };
}

describe('circuitQueryTokens / mascara', () => {
  it('remove palavras de comando e mantem nomes do cliente', () => {
    expect(circuitQueryTokens('Pinga o circuito da ITOP')).toEqual(['itop']);
    expect(circuitQueryTokens('Qual o circuito do cliente VTA Telecom?')).toEqual(['vta', 'telecom']);
    expect(circuitQueryTokens('   ')).toEqual([]);
  });

  it('converte prefixo e mascara IPv4 sem inventar quando nao e contigua', () => {
    expect(prefixLengthFromMask('255.255.255.252')).toBe(30);
    expect(prefixLengthFromMask('255.255.0.0')).toBe(16);
    expect(prefixLengthFromMask('255.0.255.0')).toBeNull();
    expect(prefixLengthFromMask('x')).toBeNull();
    expect(maskFromPrefix(30)).toBe('255.255.255.252');
    expect(maskFromPrefix(0)).toBeNull();
  });
});

describe('CircuitResolverService — circuito ITOP homologado no MX204 (2026-12-22)', () => {
  it('resolve "circuito da ITOP" pelo unico candidato persistido e confirma local/RT por SNMP read-only', async () => {
    const { service, walk, getDecryptedSnmpCredentials } = setup({
      snmpWalk: async () => [
        { oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 },
        { oid: juniperStateOid('10.200.200.221', '10.200.200.222'), value: 2 },
      ],
    });
    const result = await service.resolve({ query: 'Pinga o circuito da ITOP' });

    expect(result.status).toBe('FOUND');
    expect(result.operator).toEqual({ name: 'IMPLANTAR', isolated: true, scope: 'INSTALLATION_ONLY' });
    expect(result.resolvedAt).toBe('2026-12-22T16:00:00.000Z');
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      deviceId: 'mx204',
      peerAddress: '10.200.200.230',
      state: 'ESTABLISHED',
      matchedOn: expect.arrayContaining(['peerDescription', 'interface.description']),
    });

    const circuit = result.circuit!;
    expect(circuit.device).toMatchObject({ id: 'mx204', hostname: 'BHE-VTA-MX204-BGP-01', vendor: 'Juniper', model: 'MX204' });
    expect(circuit.interface).toMatchObject({
      name: 'ae0.3045',
      description: 'ITOP',
      ifIndex: 730,
      isLogical: true,
      parentName: 'ae0',
      logicalUnit: 3045,
      vlan: 3045,
      vlanEvidence: 'JUNOS_UNIT_TAG',
    });
    expect(circuit.addressing.family).toBe('IPV4');
    expect(circuit.addressing.local).toMatchObject({ address: '10.200.200.229', source: 'SNMP', prefixLength: null, mask: null });
    expect(circuit.addressing.remote).toMatchObject({ address: '10.200.200.230', source: 'DB' });
    expect(circuit.routingInstance).toMatchObject({ id: 0, name: 'master', kind: 'DEFAULT_MASTER', source: 'SNMP' });
    expect(circuit.bgp).toMatchObject({
      state: 'ESTABLISHED',
      stateCode: 6,
      localAs: '268568',
      remoteAs: '264385',
      receivedPrefixes: 1,
      source: 'DB',
    });
    expect(circuit.verification.snmp).toMatchObject({ attempted: true, ok: true, peerStateCode: 6, localAddress: '10.200.200.229', routingInstanceId: 0 });
    expect(circuit.verification.ssh).toMatchObject({ used: false });
    expect(walk).toHaveBeenCalledWith('45.168.203.250', JUNIPER_PEER_STATE_OID, expect.objectContaining({ version: 'v2c', port: 161 }));
    expect(getDecryptedSnmpCredentials).toHaveBeenCalledWith('mx204');
    expect(JSON.stringify(result)).not.toContain('segredo');
    expect(JSON.stringify(result)).not.toContain('credential');
  });

  it('sem SNMP disponivel: resolve com dados persistidos e nao inventa endereco local', async () => {
    const { service, getDecryptedSnmpCredentials } = setup({ community: null });
    const result = await service.resolve({ query: 'circuito da ITOP' });
    expect(result.status).toBe('FOUND');
    expect(result.circuit!.addressing.local).toMatchObject({ address: null, prefixLength: null });
    expect(result.circuit!.routingInstance).toMatchObject({ id: null, name: null, kind: 'UNKNOWN' });
    expect(result.circuit!.verification.snmp).toMatchObject({ attempted: false, ok: null });
    expect(result.circuit!.verification.ssh.used).toBe(false);
    expect(getDecryptedSnmpCredentials).toHaveBeenCalledWith('mx204');
    expect(JSON.stringify(result)).not.toContain('credential');
  });

  it('SNMP com falha (timeout) devolve ok=false com o erro, sem zero artificial e sem SSH', async () => {
    const { service } = setup({ snmpWalk: async () => { throw new Error('SNMP timeout'); } });
    const result = await service.resolve({ query: 'circuito da ITOP' });
    expect(result.status).toBe('FOUND');
    expect(result.circuit!.verification.snmp).toMatchObject({ attempted: true, ok: false, localAddress: null, routingInstanceId: null });
    expect(result.circuit!.verification.snmp.error).toContain('SNMP timeout');
    expect(result.circuit!.addressing.local.address).toBeNull();
  });

  it('peer com mais de uma entrada SNMP (routing-instances distintas) e ambiguo nao escolhe nenhuma', async () => {
    const { service } = setup({
      snmpWalk: async () => [
        { oid: juniperStateOid('10.200.200.229', '10.200.200.230', 0), value: 6 },
        { oid: juniperStateOid('10.200.200.229', '10.200.200.230', 3), value: 6 },
      ],
    });
    const result = await service.resolve({ query: 'circuito da ITOP' });
    expect(result.circuit!.verification.snmp.ok).toBe(false);
    expect(result.circuit!.verification.snmp.error).toContain('ambigu');
    expect(result.circuit!.routingInstance.kind).toBe('UNKNOWN');
  });

  it('routing-instance nao padrao nao recebe nome inventado', async () => {
    const { service } = setup({ snmpWalk: async () => [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230', 7), value: 6 }] });
    const result = await service.resolve({ query: 'circuito da ITOP' });
    expect(result.circuit!.routingInstance).toMatchObject({ id: 7, name: null, kind: 'UNKNOWN_ID', source: 'SNMP' });
  });

  it('dois circuitos com o mesmo nome em equipamentos diferentes => AMBIGUOUS, sem escolher', async () => {
    const f1a = mx204Peer({
      id: 'peer-f1a',
      deviceId: 'f1a',
      deviceHostname: 'BHE-VTA-F1A-BGP-01',
      deviceDisplayName: 'VTA-F1A-BGP-01',
      stateCode: 2,
      state: 'IDLE',
      established: false,
      establishedSince: null,
      peerDescription: 'ITOP',
      interface: null,
    });
    const { service, getHost } = setup({ peers: [mx204Peer(), f1a], host: null });
    const result = await service.resolve({ query: 'circuito da ITOP' });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.circuit).toBeNull();
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((candidate) => candidate.deviceId).sort()).toEqual(['f1a', 'mx204']);
    // O candidato ESTABLISHED vem primeiro (desempate de apresentacao), mas nao e escolhido.
    expect(result.candidates[0]!.deviceId).toBe('mx204');
    expect(getHost).not.toHaveBeenCalled();
  });

  it('query so com o nome do cliente NAO casa por proximidade; hostname/IP sem evidencia fica NOT_FOUND', async () => {
    const { service, walk } = setup();
    const notFound = await service.resolve({ query: 'cliente-inexistente' });
    expect(notFound.status).toBe('NOT_FOUND');
    expect(notFound.circuit).toBeNull();
    expect(notFound.candidates).toEqual([]);
    expect(walk).not.toHaveBeenCalled();
  });

  it('busca por peerAddress exato dispensa o texto e restringe a deviceId quando informado', async () => {
    const { service } = setup();
    const found = await service.resolve({ peerAddress: '10.200.200.230', deviceId: 'mx204' });
    expect(found.status).toBe('FOUND');
    const wrongDevice = await service.resolve({ peerAddress: '10.200.200.230', deviceId: 'outro' });
    expect(wrongDevice.status).toBe('NOT_FOUND');
  });

  it('descricao de interface isolada (sem peerDescription) ainda resolve; interface sem unidade nao ganha VLAN', async () => {
    const peer = mx204Peer({
      peerDescription: null,
      displayName: '2001:db8::1',
      peerAddress: '2001:db8::1',
      addressFamily: 'IPV6',
      interface: { ...mx204Peer().interface!, name: 'ge-0/0/1', description: 'CLIENTE CIRION', alias: null },
    });
    const host = mx204Host({ interfaces: [] });
    const { service } = setup({ peers: [peer], host, snmpWalk: async () => [] });
    const result = await service.resolve({ query: 'CIRION' });
    expect(result.status).toBe('FOUND');
    expect(result.circuit!.addressing.family).toBe('IPV6');
    expect(result.circuit!.interface).toMatchObject({ name: 'ge-0/0/1', vlan: null, vlanEvidence: null, isLogical: false, logicalUnit: null });
    expect(result.circuit!.client.name).toBe('CLIENTE CIRION');
  });

  it('Huawei nao recebe verificacao SNMP de endereco local (BGP4-MIB sem endereco local) e nao abre SSH', async () => {
    const peer = mx204Peer({
      deviceId: 'ne40',
      deviceHostname: 'NE40-BGP-01',
      deviceDisplayName: 'NE40 BGP',
      peerAddress: '10.0.0.2',
      addressFamily: 'IPV4',
      interface: { ...mx204Peer().interface!, name: 'Eth-Trunk1.3066', description: 'TO FAST TELECOM', alias: 'TO FAST TELECOM' },
    });
    const host = mx204Host({ id: 'ne40', vendor: 'Huawei', model: 'NE40E-M2K-B', snmp: { ...mx204Host().snmp!, host: '10.0.0.1' }, interfaces: [] });
    const { service, walk } = setup({ peers: [peer], host });
    const result = await service.resolve({ query: 'FAST TELECOM' });
    expect(result.status).toBe('FOUND');
    expect(result.circuit!.verification.snmp.attempted).toBe(false);
    expect(result.circuit!.verification.snmp.error).toContain('BGP4-MIB');
    expect(result.circuit!.interface!.vlan).toBeNull();
    expect(walk).not.toHaveBeenCalled();
  });
});
