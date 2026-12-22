import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BgpDashboardPeer, HostRecord, NetworkInterface } from '@gmj/shared';
import type { SnmpClient, SnmpVarBind } from '../domain/ports';
import type { BgpRepository } from '../infrastructure/bgp/bgp-repository';
import { JUNIPER_PEER_STATE_OID } from '../infrastructure/bgp/juniper-bgp-snmp';
import type { HostRepository } from '../infrastructure/persistence/host-repository';
import {
  MAX_SNMP_WALKS_PER_RESOLVE,
  CircuitResolverService,
  CircuitSnmpCache,
  IP_MIB_ADDRESS_ENTRY,
  IP_MIB_IP_ADDRESS_ENTRY,
  IPV6_MIB_ADDR_ENTRY,
  buildCapacityEvidence,
  buildTrafficEvidence,
  buildVlanEvidence,
  circuitQueryTokens,
  detectIntent,
  isPrivateVlanId,
  logicalUnitFromName,
  maskToPrefix,
  networkOf,
  parseIpAddressTable,
  parseIpAddressTableRfc4293,
  parseIpv6AddressTable,
  prefixToMask,
  scorePeer,
  type CircuitResolverDeps,
} from './circuit-resolver-service';

const NOW = '2026-12-22T16:00:00.000Z';

function ipv4Bytes(address: string): number[] {
  return address.split('.').map(Number);
}

function ipv6Bytes(address: string): number[] {
  const [head, tail] = address.split('::');
  const headGroups = head ? head.split(':').filter(Boolean) : [];
  const tailGroups = tail !== undefined ? (tail ? tail.split(':').filter(Boolean) : []) : [];
  const fill = address.includes('::') ? 8 - headGroups.length - tailGroups.length : 0;
  const groups = [...headGroups, ...Array.from({ length: fill }, () => '0'), ...tailGroups];
  return groups.flatMap((group) => {
    const value = parseInt(group, 16);
    return [(value >> 8) & 255, value & 255];
  });
}

function juniperStateOid(local: string, remote: string, routingInstance = 0): string {
  return `${JUNIPER_PEER_STATE_OID}.${routingInstance}.1.${ipv4Bytes(local).join('.')}.1.${ipv4Bytes(remote).join('.')}`;
}

function juniperStateOidV6(local: string, remote: string, routingInstance = 0): string {
  return `${JUNIPER_PEER_STATE_OID}.${routingInstance}.2.${ipv6Bytes(local).join('.')}.2.${ipv6Bytes(remote).join('.')}`;
}

function iface(overrides: Partial<NetworkInterface> = {}): NetworkInterface {
  return {
    id: 'if-730',
    deviceId: 'mx204',
    name: 'ae0.3045',
    alias: 'ITOP',
    description: 'ITOP',
    ifIndex: 730,
    mac: '',
    mtu: 1500,
    speedBps: 0,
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
    telemetryAvailable: false,
    telemetryUpdatedAt: null,
    ...overrides,
  };
}

/** Fixture SANITIZADA do caso de referencia ITOP no MX204 (dados ficticios, sem segredos). */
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
    receivedPrefixes: 12,
    establishedSince: '2026-12-11T00:00:00.000Z',
    lastPollingAt: '2026-12-22T15:54:18.000Z',
    lastDiscoveryAt: '2026-12-22T15:58:34.000Z',
    peerDescription: 'ITOP',
    interface: {
      id: 'if-730',
      name: 'ae0.3045',
      alias: 'ITOP',
      description: 'ITOP',
      rxBps: 59_300_000,
      txBps: 616_000_000,
      speedBps: 400_000_000_000,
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
    managementIp: '10.10.10.1',
    snmpEnabled: true,
    snmp: { version: 'SNMP_V2C', host: '198.51.100.10', port: 161, username: '', securityLevel: 'NO_AUTH_NO_PRIV', authProtocol: null, privacyProtocol: null, credentialConfigured: true },
    interfaces: [iface({ speedBps: 400_000_000_000, telemetryAvailable: true, telemetryUpdatedAt: '2026-12-22T15:55:00.000Z', rxBps: 59_300_000, txBps: 616_000_000 })],
    ...overrides,
  } as unknown as HostRecord;
}

/** Fixture Huawei NE40(e.g. NE8000 F1A) com Eth-Trunk + subinterfaces (roteador de borda). */
function huaweiNe8000Peer(overrides: Partial<BgpDashboardPeer> = {}): BgpDashboardPeer {
  return {
    id: 'peer-ne8000-tuddo',
    deviceId: 'ne8000',
    deviceHostname: 'BHE-NE8000-BGP-01',
    deviceDisplayName: 'NE8000-BGP-01',
    bgpMonitoringEnabled: true,
    peerAddress: '198.51.100.65',
    displayName: 'TUDDO-01',
    addressFamily: 'IPV4',
    localAs: '268568',
    remoteAs: '65001',
    role: 'PEER',
    monitoringEnabled: true,
    stateCode: 6,
    state: 'ESTABLISHED',
    established: true,
    adminState: 'UNKNOWN',
    adminStateCheckedAt: null,
    receivedPrefixes: 4,
    establishedSince: '2026-12-01T00:00:00.000Z',
    lastPollingAt: '2026-12-22T15:50:00.000Z',
    lastDiscoveryAt: '2026-12-22T15:51:00.000Z',
    peerDescription: 'TUDDO-01',
    interface: {
      id: 'if-ne-1',
      name: 'Eth-Trunk1.3045',
      alias: 'TUDDO-01',
      description: 'TUDDO-01',
      rxBps: 10_000_000,
      txBps: 20_000_000,
      speedBps: 10_000_000_000,
      operStatus: 'UP',
      adminStatus: 'UP',
      rxPowerDbm: null,
      txPowerDbm: null,
      opticalUpdatedAt: null,
    },
    ...overrides,
  };
}

/** Fixture Huawei S6730/S6750: switch L2 com VSI/VPLS (sem BGP). */
function huaweiSwitchInterface(): NetworkInterface {
  return iface({
    id: 'if-s6730-1',
    deviceId: 's6730',
    name: 'Eth-Trunk1.3045',
    alias: 'CIRION-L2',
    description: 'CIRION-L2',
    ifIndex: 42,
    speedBps: 1_000_000_000,
    telemetryAvailable: true,
    telemetryUpdatedAt: '2026-12-22T15:56:00.000Z',
    rxBps: 0,
    txBps: 0,
  });
}

function huaweiSwitchHost(): HostRecord {
  return {
    id: 's6730',
    hostname: 'BHE-VTA-S6730-MPLS-01',
    displayName: 'S6730-MPLS-01',
    vendor: 'Huawei',
    model: 'S6730-H24X6C',
    managementIp: '10.10.10.2',
    snmpEnabled: true,
    snmp: { version: 'SNMP_V2C', host: '198.51.100.20', port: 161, username: '', securityLevel: 'NO_AUTH_NO_PRIV', authProtocol: null, privacyProtocol: null, credentialConfigured: true },
    interfaces: [huaweiSwitchInterface()],
  } as unknown as HostRecord;
}

/** Fixture MikroTik RouterOS: circuito sem BGP, interface sem trafego. */
function mikrotikHost(): HostRecord {
  return {
    id: 'mikrotik',
    hostname: 'CCR1036-CLIENTE-X',
    displayName: 'CCR1036',
    vendor: 'MikroTik',
    model: 'CCR 1036',
    managementIp: '10.10.10.3',
    snmpEnabled: true,
    snmp: { version: 'SNMP_V2C', host: '198.51.100.30', port: 161, username: '', securityLevel: 'NO_AUTH_NO_PRIV', authProtocol: null, privacyProtocol: null, credentialConfigured: true },
    interfaces: [
      iface({
        id: 'if-mk-1',
        deviceId: 'mikrotik',
        name: 'ether1',
        alias: 'ELETRONET',
        description: 'ELETRONET',
        ifIndex: 1,
        speedBps: 1_000_000_000,
        telemetryAvailable: true,
        telemetryUpdatedAt: '2026-12-22T15:58:00.000Z',
        rxBps: 0,
        txBps: 0,
      }),
    ],
  } as unknown as HostRecord;
}

interface SetupOptions {
  peers?: BgpDashboardPeer[];
  hosts?: Record<string, HostRecord | null>;
  searchInterfaces?: Array<{ interfaceId: string; deviceId: string; hostname: string; deviceName: string; interfaceName: string; alias: string; description: string; ifIndex: number; status: string; ip: string; vlan: number | null; maps: string[]; adminStatus?: string; speedBps?: number; updatedAt?: string }>;
  snmpWalk?: (host: string, oid: string) => Promise<SnmpVarBind[]>;
  community?: string | null;
  alarms?: CircuitResolverDeps['alarms'];
  mpls?: CircuitResolverDeps['mpls'];
  history?: { peerSamples: number; transitions: number; drops: number; recoveries: number } | null;
  cache?: CircuitSnmpCache;
  operatorName?: string;
  now?: string;
}

function setup(options: SetupOptions = {}) {
  const peers = options.peers ?? [mx204Peer()];
  const hosts = options.hosts ?? { mx204: mx204Host() };
  const listDashboardPeers = vi.fn(async () => peers);
  const getHost = vi.fn(async (id: string) => hosts[id] ?? null);
  const getDecryptedSnmpCredentials = vi.fn(async () => (options.community === null ? null : { community: options.community ?? 'segredo' }));
  const searchInterfaces = vi.fn(async () => options.searchInterfaces ?? []);
  const walk = vi.fn(options.snmpWalk ?? (async () => [] as SnmpVarBind[]));
  const snmp = { walk, get: vi.fn(async () => [] as SnmpVarBind[]) } as unknown as SnmpClient;
  const getPeerHistory = options.history
    ? vi.fn(async () => ({
        peerId: peers[0]?.id ?? 'peer',
        samples: Array.from({ length: options.history!.peerSamples }, (_, i) => ({
          timestamp: new Date(Date.parse(NOW) - (options.history!.peerSamples - i) * 60_000).toISOString(),
          state: 'ESTABLISHED' as const,
          established: true,
          receivedPrefixes: 1,
        })),
        events: Array.from({ length: options.history!.transitions }, (_, i) => ({
          previousStateCode: 6,
          previousState: 'ESTABLISHED' as const,
          currentStateCode: 1,
          currentState: 'IDLE' as const,
          occurredAt: new Date(Date.parse(NOW) - (i + 1) * 3_600_000).toISOString(),
        })),
      }))
    : undefined;
  const listFlapSummary = options.history
    ? vi.fn(async () => [
        {
          peerId: peers[0]?.id ?? 'peer',
          drops: options.history!.drops,
          recoveries: options.history!.recoveries,
          transitions: options.history!.transitions,
          lastEventAt: '2026-12-22T12:00:00.000Z',
          lastPreviousState: 'ESTABLISHED' as const,
          lastCurrentState: 'IDLE' as const,
        },
      ])
    : undefined;
  const service = new CircuitResolverService({
    bgp: {
      listDashboardPeers,
      ...(getPeerHistory ? { getPeerHistory } : {}),
      ...(listFlapSummary ? { listFlapSummary } : {}),
    } as unknown as Pick<BgpRepository, 'listDashboardPeers'>,
    hosts: { getHost, getDecryptedSnmpCredentials, searchInterfaces } as unknown as Pick<HostRepository, 'getHost' | 'getDecryptedSnmpCredentials' | 'searchInterfaces'>,
    ...(options.alarms ? { alarms: options.alarms } : {}),
    ...(options.mpls ? { mpls: options.mpls } : {}),
    snmp,
    now: () => new Date(options.now ?? NOW),
    operatorName: options.operatorName ?? 'IMPLANTAR',
    // Cache NOVO por teste: o cache compartilhado do processo nao pode vazar estado entre cenarios.
    cache: options.cache ?? new CircuitSnmpCache(),
  });
  return { service, listDashboardPeers, getHost, getDecryptedSnmpCredentials, searchInterfaces, walk, snmp };
}

const ipMibRows = (ifIndex: number, address: string, mask: string): SnmpVarBind[] => [
  { oid: `${IP_MIB_IP_ADDRESS_ENTRY}.1.${ipv4Bytes(address).join('.')}`, value: address },
  { oid: `${IP_MIB_IP_ADDRESS_ENTRY}.2.${ipv4Bytes(address).join('.')}`, value: ifIndex },
  { oid: `${IP_MIB_IP_ADDRESS_ENTRY}.3.${ipv4Bytes(address).join('.')}`, value: mask },
];

const ipAddressTableRows = (ifIndex: number, address: string, family: 'IPV4' | 'IPV6' = 'IPV4'): SnmpVarBind[] => {
  const bytes = family === 'IPV4' ? ipv4Bytes(address) : ipv6Bytes(address);
  const type = family === 'IPV4' ? 1 : 2;
  const suffix = `${type}.${bytes.join('.')}`;
  const value = family === 'IPV4' ? new Uint8Array(bytes) : new Uint8Array(bytes);
  return [
    { oid: `${IP_MIB_ADDRESS_ENTRY}.1.${suffix}`, value: type },
    { oid: `${IP_MIB_ADDRESS_ENTRY}.2.${suffix}`, value },
    { oid: `${IP_MIB_ADDRESS_ENTRY}.3.${suffix}`, value: ifIndex },
    { oid: `${IP_MIB_ADDRESS_ENTRY}.4.${suffix}`, value: 1 },
  ];
};

const ipv6MibRows = (address: string, prefixLength: number): SnmpVarBind[] => {
  const bytes = ipv6Bytes(address);
  return [
    { oid: `${IPV6_MIB_ADDR_ENTRY}.1.${bytes.join('.')}`, value: new Uint8Array(bytes) },
    { oid: `${IPV6_MIB_ADDR_ENTRY}.2.${bytes.join('.')}`, value: prefixLength },
  ];
};

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Normalizacao, intencao, unidade logica x VLAN, mascaras
// ---------------------------------------------------------------------------

describe('utilitarios do resolvedor', () => {
  it('remove palavras de comando e preserva nomes de cliente', () => {
    expect(circuitQueryTokens('Pinga o circuito da ITOP')).toEqual(['itop']);
    expect(circuitQueryTokens('Quais são os circuitos da TUDDO?')).toEqual(['tuddo']);
    expect(circuitQueryTokens('Qual o IP de transporte da CIRION?')).toEqual(['cirion']);
    expect(circuitQueryTokens('   ')).toEqual([]);
  });

  it('detecta a intencao das perguntas do Hermes', () => {
    expect(detectIntent('Pinga o circuito da ITOP')).toBe('PING');
    expect(detectIntent('Qual o IP de transporte da CIRION?')).toBe('TRANSPORT_IP');
    expect(detectIntent('Quais são os circuitos da TUDDO?')).toBe('LIST_CIRCUITS');
    expect(detectIntent('Verifica se a ELETRONET está transportando tráfego.')).toBe('TRAFFIC_CHECK');
    expect(detectIntent('Qual circuito desse cliente está ativo?')).toBe('ACTIVE_CIRCUIT');
    expect(detectIntent('Qual o equipamento e a VLAN de entrega desse cliente?')).toBe('DELIVERY_EQUIPMENT_VLAN');
    expect(detectIntent('Qual é a origem correta para testar o peer BGP?')).toBe('BGP_TEST_ORIGIN');
    expect(detectIntent('ITOP')).toBe('GENERAL');
  });

  it('unidade logica NAO e VLAN: ae0.100 -> parent ae0, unit 100, subinterface', () => {
    expect(logicalUnitFromName('ae0.100')).toEqual({ parentName: 'ae0', unit: 100, isLogical: true, isSubinterface: true });
    expect(logicalUnitFromName('Eth-Trunk1.3045')).toEqual({ parentName: 'Eth-Trunk1', unit: 3045, isLogical: true, isSubinterface: true });
    expect(logicalUnitFromName('ae0')).toEqual({ parentName: null, unit: null, isLogical: false, isSubinterface: false });
    expect(logicalUnitFromName('ge-0/0/0.0')).toEqual({ parentName: 'ge-0/0/0', unit: 0, isLogical: true, isSubinterface: false });
  });

  it('mascara/prefixo: converte sem inventar quando nao e contigua', () => {
    expect(maskToPrefix('255.255.255.252')).toBe(30);
    expect(maskToPrefix('255.255.0.0')).toBe(16);
    expect(maskToPrefix('255.0.255.0')).toBeNull();
    expect(maskToPrefix('x')).toBeNull();
    expect(prefixToMask(30)).toBe('255.255.255.252');
    expect(prefixToMask(32)).toBe('255.255.255.255');
    expect(prefixToMask(33)).toBeNull();
    expect(networkOf('10.200.200.229', 30)).toBe('10.200.200.228');
    expect(networkOf('10.200.200.229', 33)).toBeNull();
  });

  it('VLAN privada 1..4094 e classificada; fora disso nao e VLAN', () => {
    expect(isPrivateVlanId(3045)).toBe(true);
    expect(isPrivateVlanId(4094)).toBe(true);
    expect(isPrivateVlanId(0)).toBe(false);
    expect(isPrivateVlanId(4095)).toBe(false);
    expect(isPrivateVlanId(50000)).toBe(false);
  });

  it('VLAN: unidade logica vira apenas INFERENCIA (nunca confirmada)', () => {
    const vlan = buildVlanEvidence({
      id: 'if-730',
      name: 'ae0.100',
      alias: null,
      description: null,
      roles: { physicalName: 'ae0', logicalName: 'ae0.100', parentName: 'ae0', isLogical: true, isSubinterface: true, logicalUnit: 100, ifIndex: 730, logicalIndex: null },
      adminStatus: { value: 'UP', source: 'DB', at: null },
      operStatus: { value: 'UP', source: 'DB', at: null },
      speedBps: null,
      evidence: 'DB',
    });
    expect(vlan.outer.status).toBe('UNKNOWN');
    expect(vlan.outer.id).toBeNull();
    expect(vlan.inner.status).toBe('UNKNOWN');
    expect(vlan.qinq).toBe('UNKNOWN');
    expect(vlan.inference).toMatchObject({ candidateOuterVlanId: 100, basis: 'LOGICAL_UNIT_ONLY', confidence: 'LOW' });
    expect(vlan.inference?.note).toContain('NAO comprova VLAN');
    // Ae0.100 pode transportar VLAN 3045: a unidade nao e usada como VLAN confirmada.
  });

  it('QinQ: unidade unica nao comprova tag externo nem interno (qinq/outer/inner UNKNOWN)', () => {
    const vlan = buildVlanEvidence({
      id: 'if-qinq',
      name: 'Eth-Trunk1.500',
      alias: null,
      description: null,
      roles: { physicalName: 'Eth-Trunk1', logicalName: 'Eth-Trunk1.500', parentName: 'Eth-Trunk1', isLogical: true, isSubinterface: true, logicalUnit: 500, ifIndex: 77, logicalIndex: null },
      adminStatus: { value: 'UP', source: 'DB', at: null },
      operStatus: { value: 'UP', source: 'DB', at: null },
      speedBps: null,
      evidence: 'DB',
    });
    expect(vlan.qinq).toBe('UNKNOWN');
    expect(vlan.outer).toMatchObject({ id: null, status: 'UNKNOWN', source: 'NONE' });
    expect(vlan.inner).toMatchObject({ id: null, status: 'UNKNOWN', source: 'NONE' });
    // 500 pode ser apenas a unidade: outer/inner sao desconhecidos, nunca 500/500.
    expect(vlan.inference?.candidateOuterVlanId).toBe(500);
    expect(vlan.inference?.note).toContain('QinQ');
  });
});

// ---------------------------------------------------------------------------
// PARSE SNMP (IP-MIB / IPV6-MIB) — colunas reais
// ---------------------------------------------------------------------------

describe('parse das tabelas SNMP', () => {
  it('ipAddrTable (RFC 1213): coluna primeiro, indice = 4 octetos do IP', () => {
    const rows = parseIpAddressTable(ipMibRows(730, '10.200.200.229', '255.255.255.252'));
    expect(rows).toEqual([{ address: '10.200.200.229', family: 'IPV4', ifIndex: 730, mask: '255.255.255.252', prefixLength: 30 }]);
    // Linha sem a coluna 2 (ifIndex): ifIndex null, nunca inventado.
    const partial = parseIpAddressTable([{ oid: `${IP_MIB_IP_ADDRESS_ENTRY}.1.10.0.0.1`, value: '10.0.0.1' }]);
    expect(partial).toEqual([{ address: '10.0.0.1', family: 'IPV4', ifIndex: null, mask: null, prefixLength: null }]);
  });

  it('ipAddressTable (RFC 4293): index = addrType + octetos; vincula IPv4 e IPv6 ao ifIndex', () => {
    const rows = [
      ...parseIpAddressTableRfc4293(ipAddressTableRows(730, '10.200.200.229', 'IPV4')),
    ];
    expect(rows).toEqual([{ address: '10.200.200.229', family: 'IPV4', ifIndex: 730, mask: null, prefixLength: null }]);
    const v6 = parseIpAddressTableRfc4293(ipAddressTableRows(730, '2804:532c:0:1::149', 'IPV6'));
    expect(v6).toEqual([{ address: '2804:532c:0:1::149', family: 'IPV6', ifIndex: 730, mask: null, prefixLength: null }]);
    // Linha sem ifIndex (coluna 3) e descartada: nao inventa vinculo.
    expect(parseIpAddressTableRfc4293([])).toEqual([]);
  });

  it('ipv6AddrTable (IPV6-MIB): colunas 1 endereco / 2 prefixo; NAO tem ifIndex', () => {
    const rows = parseIpv6AddressTable(ipv6MibRows('2804:532c:0:1::149', 126));
    expect(rows).toEqual([{ address: '2804:532c:0:1::149', family: 'IPV6', ifIndex: null, mask: null, prefixLength: 126 }]);
    expect(rows[0]?.address).toBe('2804:532c:0:1::149');
  });
});

// ---------------------------------------------------------------------------
// CAPACIDADE (fisica x LAG x logica x contratada) e TRAFEGO
// ---------------------------------------------------------------------------

describe('capacidade x banda contratada (melhoria Hermes: 616 Mbps sobre 400 Gbps do LAG)', () => {
  it('LAG ae0.3045: referencia = LAG 400 Gbps; contratada DESCONHECIDA; RX/TX absolutos preservados', () => {
    const peer = mx204Peer();
    const persisted = mx204Host().interfaces[0]!;
    const capacity = buildCapacityEvidence(peer, persisted, null);
    expect(capacity.lag.status).toBe('KNOWN');
    expect(capacity.lag.bps).toBe(400_000_000_000);
    expect(capacity.physical.status).toBe('UNKNOWN');
    expect(capacity.logical.status).toBe('UNKNOWN');
    expect(capacity.contracted.status).toBe('UNKNOWN');
    expect(capacity.contracted.bps).toBeNull();
    expect(capacity.reference.kind).toBe('LAG');
    expect(capacity.reference.bps).toBe(400_000_000_000);
    expect(capacity.reference.note).toContain('Nao e banda contratada');

    const traffic = buildTrafficEvidence(peer, persisted, Date.parse(NOW));
    expect(traffic.rxBps).toBe(59_300_000);
    expect(traffic.txBps).toBe(616_000_000);
    // (59.3M + 616M) / 400G * 100 = 0.17% -> arredondado 0.17
    expect(traffic.utilizationPercent).toBeCloseTo(0.17, 2);
    expect(traffic.utilizationBasis).toBe('LAG');
    expect(traffic.utilizationOfContractedPercent).toBeNull();
    expect(traffic.note).toContain('NAO representa a banda contratada');
  });

  it('interface fisica: referencia = velocidade fisica; banda contratada continua UNKNOWN', () => {
    const peer = mx204Peer({
      interface: { id: 'if-1', name: 'xe-0/0/0', alias: 'X', description: 'X', rxBps: 5_000_000, txBps: 5_000_000, speedBps: 10_000_000_000, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
    });
    const capacity = buildCapacityEvidence(peer, null, null);
    expect(capacity.physical.status).toBe('KNOWN');
    expect(capacity.physical.bps).toBe(10_000_000_000);
    expect(capacity.lag.status).toBe('UNKNOWN');
    expect(capacity.contracted.status).toBe('UNKNOWN');
    expect(capacity.reference.kind).toBe('PHYSICAL');
    const traffic = buildTrafficEvidence(peer, null, Date.parse(NOW));
    expect(traffic.utilizationPercent).toBeCloseTo(0.1, 4);
    expect(traffic.utilizationBasis).toBe('PHYSICAL');
  });

  it('sem velocidade persistida: percentual NAO e calculado e RX/TX absolutos ficam', () => {
    const peer = mx204Peer({
      interface: { id: 'if-2', name: 'ge-0/0/1', alias: null, description: 'X', rxBps: 10_000_000, txBps: 20_000_000, speedBps: null, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
    });
    const traffic = buildTrafficEvidence(peer, null, Date.parse(NOW));
    expect(traffic.utilizationPercent).toBeNull();
    expect(traffic.utilizationBasis).toBe('UNKNOWN');
    expect(traffic.rxBps).toBe(10_000_000);
    expect(traffic.txBps).toBe(20_000_000);
    expect(traffic.note).toContain('Capacidade da interface desconhecida');
  });

  it('subinterface de LAG (Eth-Trunk1.3045): referencia e a do LAG; fisica/logica/contratada UNKNOWN', () => {
    const peer = huaweiNe8000Peer();
    const capacity = buildCapacityEvidence(peer, null, null);
    expect(capacity.lag).toMatchObject({ status: 'KNOWN', bps: 10_000_000_000 });
    expect(capacity.physical.status).toBe('UNKNOWN');
    expect(capacity.logical.status).toBe('UNKNOWN');
    expect(capacity.contracted.status).toBe('UNKNOWN');
    expect(capacity.reference.kind).toBe('LAG');
  });
});

// ---------------------------------------------------------------------------
// CASO DE REFERENCIA ITOP / JUNIPER MX204 — resolucao v2
// ---------------------------------------------------------------------------

describe('CircuitResolverService — ITOP no Juniper MX204 (caso de referencia)', () => {
  it('resolve "Pinga o circuito da ITOP" e confirma local/RT/ifIndex por SNMP; nunca confirma VLAN pela unidade', async () => {
    const { service } = setup({
      history: { peerSamples: 24, transitions: 1, drops: 1, recoveries: 1 },
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) {
          return [
            { oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 },
            { oid: juniperStateOid('10.200.200.221', '10.200.200.222'), value: 2 },
          ];
        }
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
        if (oid === IP_MIB_ADDRESS_ENTRY) {
          return [
            ...ipAddressTableRows(730, '10.200.200.229', 'IPV4'),
            ...ipAddressTableRows(730, '2804:532c:0:1::149', 'IPV6'),
          ];
        }
        if (oid === IPV6_MIB_ADDR_ENTRY) return ipv6MibRows('2804:532c:0:1::149', 126);
        return [];
      },
    });
    const result = await service.resolve({ query: 'Pinga o circuito da ITOP' });

    expect(result.status).toBe('RESOLVED');
    expect(result.intent).toBe('PING');
    expect(result.operator).toEqual({ name: 'IMPLANTAR', isolated: true, scope: 'INSTALLATION_ONLY' });
    expect(result.resolvedAt).toBe(NOW);
    expect(result.cache.snmp).toBe('MISS');
    expect(result.circuits).toHaveLength(1);
    const circuit = result.circuits[0]!;

    expect(circuit.circuitId).toBe('bgp:mx204:10.200.200.230');
    expect(circuit.device).toMatchObject({ hostname: 'BHE-VTA-MX204-BGP-01', vendor: 'Juniper', model: 'MX204' });
    expect(circuit.client.name).toBe('ITOP');
    expect(circuit.interface).toMatchObject({ name: 'ae0.3045' });
    expect(circuit.interface?.roles).toMatchObject({
      physicalName: 'ae0',
      logicalName: 'ae0.3045',
      parentName: 'ae0',
      isLogical: true,
      isSubinterface: true,
      logicalUnit: 3045,
      ifIndex: 730,
      logicalIndex: null,
    });
    // Unidade 3045 NAO e VLAN confirmada: apenas inferencia de baixa confianca.
    expect(circuit.vlan.outer).toMatchObject({ id: null, status: 'UNKNOWN' });
    expect(circuit.vlan.inner).toMatchObject({ id: null, status: 'UNKNOWN' });
    expect(circuit.vlan.qinq).toBe('UNKNOWN');
    expect(circuit.vlan.inference).toMatchObject({ candidateOuterVlanId: 3045, basis: 'LOGICAL_UNIT_ONLY', confidence: 'LOW' });

    // Transporte L3 comprovado por BGP + subinterface; encapsulamento nao persistido.
    expect(circuit.transport).toMatchObject({ kind: 'L3', source: 'DB' });
    expect(circuit.transport.basis.join(' ')).toContain('BGP');
    expect(circuit.encapsulation.tagging).toBe('UNKNOWN');

    // Enderecamento: local de INTERFACE via IP-MIB (com mascara) e remoto = peer BGP.
    expect(circuit.addressing.family).toBe('IPV4');
    expect(circuit.addressing.ipv4.local).toMatchObject({
      address: '10.200.200.229',
      prefixLength: 30,
      mask: '255.255.255.252',
      network: '10.200.200.228',
      role: 'LOCAL_INTERFACE',
      source: 'SNMP_LIVE',
    });
    expect(circuit.addressing.ipv4.remote).toMatchObject({ address: '10.200.200.230', role: 'REMOTE_PEER', source: 'DB' });
    expect(circuit.addressing.ipv6.local).toMatchObject({ address: '2804:532c:0:1::149', prefixLength: 126, role: 'LOCAL_INTERFACE' });

    // Routing-instance 0 -> master pela homologacao; nome nao vem da MIB (nota explicita).
    expect(circuit.routingInstance).toMatchObject({ id: 0, name: 'master', kind: 'DEFAULT_MASTER', source: 'SNMP_LIVE' });
    expect(circuit.routingInstance.note).toContain('inferido');

    // BGP
    expect(circuit.bgp).toMatchObject({
      present: true,
      peerAddress: '10.200.200.230',
      state: 'ESTABLISHED',
      established: true,
      localAs: '268568',
      remoteAs: '264385',
    });
    expect(circuit.verification.snmp).toMatchObject({
      attempted: true,
      ok: true,
      peerStateCode: 6,
      localAddress: '10.200.200.229',
      routingInstanceId: 0,
      ipv4LocalAddress: '10.200.200.229',
      ipv4Mask: '255.255.255.252',
      ipv6LocalAddress: '2804:532c:0:1::149',
      ipv6PrefixLength: 126,
    });
    expect(circuit.verification.ssh).toMatchObject({ used: false });
    expect(circuit.verification.ssh.reason).toContain('nao abre SSH');

    // Trafego/capacidade: percentual sobre o LAG, nunca sobre banda contratada.
    expect(circuit.traffic.rxBps).toBe(59_300_000);
    expect(circuit.traffic.txBps).toBe(616_000_000);
    expect(circuit.traffic.utilizationBasis).toBe('LAG');
    expect(circuit.traffic.utilizationOfContractedPercent).toBeNull();
    expect(circuit.capacity.contracted.status).toBe('UNKNOWN');
    expect(circuit.capacity.lag.bps).toBe(400_000_000_000);

    // Runtime ACTIVE com base explicita; historico e alarmes com fonte.
    expect(circuit.runtime.state).toBe('ACTIVE');
    expect(circuit.runtime.basis.join(' ')).toContain('BGP ESTABLISHED');
    expect(circuit.history).toMatchObject({ source: 'DB', peerSamples: 24, transitions: 1, drops: 1, recoveries: 1 });
    expect(circuit.history.lastEventAt).toBeTruthy();
    expect(circuit.freshness.state).toBe('FRESH');

    // Prova de origem em cada campo-chave.
    const fields = new Map(circuit.evidence.map((item) => [item.field, item]));
    expect(fields.get('bgp')).toMatchObject({ source: 'DB' });
    expect(fields.get('interface')).toMatchObject({ source: 'DB' });
    expect(fields.get('snmp')).toMatchObject({ source: 'SNMP_LIVE' });
    expect(fields.get('traffic')).toMatchObject({ source: 'DB' });

    // Resposta pronta para o Hermes.
    expect(result.answer.transportIps).toEqual([
      {
        deviceHostname: 'BHE-VTA-MX204-BGP-01',
        interfaceName: 'ae0.3045',
        family: 'IPV4',
        local: '10.200.200.229',
        localSource: 'SNMP_LIVE',
        remote: '10.200.200.230',
        remoteSource: 'DB',
      },
    ]);
    expect(result.answer.delivery[0]).toMatchObject({
      outerVlanId: null,
      outerVlanStatus: 'UNKNOWN',
      innerVlanId: null,
      inference: 3045,
    });
    expect(result.answer.activeCircuit).toMatchObject({ peerAddress: '10.200.200.230', state: 'ACTIVE' });
    expect(result.answer.bgpTestOrigin).toMatchObject({ address: '10.200.200.229', source: 'SNMP_LIVE' });
    expect(result.answer.bgpTestOrigin?.note).toContain('Endereco local da interface');
    expect(result.answer.recommendedTest).toMatchObject({
      tool: 'ssh_read_host',
      hostId: 'mx204',
      operation: 'PING',
      params: { target: '10.200.200.230', source: '10.200.200.229', routingInstance: 'master', count: 3 },
      requiresExplicitExecution: true,
    });
    expect(result.answer.capacity[0]).toMatchObject({
      lagCapacityBps: 400_000_000_000,
      contractedStatus: 'UNKNOWN',
      contractedBps: null,
      referenceKind: 'LAG',
      utilizationBasis: 'LAG',
      utilizationOfContractedPercent: null,
    });
    expect(result.answer.limitations.join(' ')).toContain('NAO comprova ausencia de perda');
    expect(result.answer.limitations.join(' ')).toContain('banda contratada');
    expect(result.notes.join(' ')).toContain('nenhuma sessao SSH foi aberta');

    // Nenhuma credencial ou segredo na resposta.
    expect(JSON.stringify(result)).not.toContain('segredo');
    expect(JSON.stringify(result)).not.toContain('community');
    expect(result.answer.summary).toContain('Teste sugerido: PING 10.200.200.230 source 10.200.200.229');
  });

  it('router Juniper com peer em DUAS routing-instances: SNMP ambiguo -> INCOMPLETE com motivo (sem escolher VRF)', async () => {
    const { service } = setup({
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) {
          return [
            { oid: juniperStateOid('10.200.200.229', '10.200.200.230', 0), value: 6 },
            { oid: juniperStateOid('10.200.200.229', '10.200.200.230', 3), value: 3 },
          ];
        }
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
        return [];
      },
    });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('INCOMPLETE');
    const circuit = result.circuits[0]!;
    expect(circuit.verification.snmp).toMatchObject({ attempted: true, ok: false });
    expect(circuit.verification.snmp.error).toContain('ambigu');
    expect(circuit.routingInstance.kind).toBe('UNKNOWN');
    expect(circuit.verification.snmp.localAddress).toBeNull();
    expect(result.missing.join(' ')).toContain('routing-instance/VRF');
    expect(result.missing.join(' ')).toContain('mais de uma routing-instance');
  });

  it('mesmo peer em VRFs distintas: so a entrada da routing-instance correta e usada quando nao ha duplicidade do mesmo IP', async () => {
    // Peer .230 so existe na instancia 0; .230 na instancia 5 e outro endereco remoto diferente -> nao e ambiguo.
    const { service } = setup({
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) {
          return [
            { oid: juniperStateOid('10.200.200.229', '10.200.200.230', 0), value: 6 },
            { oid: juniperStateOid('10.200.200.229', '10.200.200.234', 5), value: 6 },
          ];
        }
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
        return [];
      },
    });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('RESOLVED');
    expect(result.circuits[0]!.routingInstance).toMatchObject({ id: 0, kind: 'DEFAULT_MASTER' });
    expect(result.circuits[0]!.verification.snmp.routingInstanceId).toBe(0);
  });

  it('peer IPv6: endereco local no indice jnxBgpM2Peer (LOCAL_SESSION) e IPV6-MIB pelo ifIndex', async () => {
    const v6Peer = mx204Peer({
      id: 'peer-itop-v6',
      peerAddress: '2804:532c:0:1::14a',
      addressFamily: 'IPV6',
      displayName: 'ITOP-v6',
      peerDescription: 'ITOP',
    });
    const { service } = setup({
      peers: [v6Peer],
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) {
          return [{ oid: juniperStateOidV6('2804:532c:0:1::149', '2804:532c:0:1::14a'), value: 6 }];
        }
        if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '2804:532c:0:1::149', 'IPV6');
        if (oid === IPV6_MIB_ADDR_ENTRY) return ipv6MibRows('2804:532c:0:1::149', 126);
        return [];
      },
    });
    const result = await service.resolve({ query: 'ITOP', family: 'IPV6' });
    expect(result.status).toBe('RESOLVED');
    const circuit = result.circuits[0]!;
    expect(circuit.addressing.family).toBe('IPV6');
    expect(circuit.addressing.ipv6.local).toMatchObject({ address: '2804:532c:0:1::149', prefixLength: 126, role: 'LOCAL_INTERFACE' });
    expect(circuit.addressing.ipv6.remote).toMatchObject({ address: '2804:532c:0:1::14a', role: 'REMOTE_PEER' });
    expect(circuit.addressing.ipv4.local).toBeNull();
    expect(result.answer.recommendedTest?.params).toMatchObject({ target: '2804:532c:0:1::14a', source: '2804:532c:0:1::149', routingInstance: 'master' });
  });
});

// ---------------------------------------------------------------------------
// FABRICANTES: Huawei NE40/NE8000, Huawei S6730/S6750, MikroTik
// ---------------------------------------------------------------------------

describe('CircuitResolverService — multi-fabricante', () => {
  it('Huawei NE8000: router de borda por BGP; sem BGP4-V2-MIB homologada nao tenta jnxBgpM2Peer', async () => {
    const ne8000Host = {
      ...mx204Host(),
      id: 'ne8000',
      hostname: 'BHE-NE8000-BGP-01',
      displayName: 'NE8000-BGP-01',
      vendor: 'Huawei',
      model: 'NE8000 F1A',
      snmp: { version: 'SNMP_V2C', host: '198.51.100.40', port: 161, username: '', securityLevel: 'NO_AUTH_NO_PRIV', authProtocol: null, privacyProtocol: null, credentialConfigured: true },
      interfaces: [iface({ id: 'if-ne-1', deviceId: 'ne8000', name: 'Eth-Trunk1.3045', alias: 'TUDDO-01', description: 'TUDDO-01', ifIndex: 1200, speedBps: 10_000_000_000, telemetryAvailable: true, telemetryUpdatedAt: '2026-12-22T15:55:00.000Z', rxBps: 10_000_000, txBps: 20_000_000 })],
    } as unknown as HostRecord;
    const { service, walk } = setup({
      peers: [huaweiNe8000Peer()],
      hosts: { ne8000: ne8000Host },
      snmpWalk: async (_host, oid) => {
        if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(1200, '198.51.100.64', 'IPV4');
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(1200, '198.51.100.64', '255.255.255.252');
        return [];
      },
    });
    const result = await service.resolve({ query: 'circuitos da TUDDO' });

    expect(result.status).toBe('RESOLVED');
    const circuit = result.circuits[0]!;
    expect(circuit.device).toMatchObject({ vendor: 'Huawei', model: 'NE8000 F1A' });
    expect(circuit.interface?.roles).toMatchObject({ parentName: 'Eth-Trunk1', logicalUnit: 3045, ifIndex: 1200 });
    // A unidade 3045 do Huawei tambem NAO e VLAN confirmada (pode ser QinQ ou mapa diferente).
    expect(circuit.vlan.outer.status).toBe('UNKNOWN');
    expect(circuit.vlan.inference?.candidateOuterVlanId).toBe(3045);
    const walkedOids = walk.mock.calls.map((call) => call[1]);
    expect(walkedOids).not.toContain(JUNIPER_PEER_STATE_OID);
    expect(circuit.addressing.ipv4.local).toMatchObject({ address: '198.51.100.64', prefixLength: 30, role: 'LOCAL_INTERFACE' });
    expect(circuit.verification.snmp.note).toContain('sem BGP4-V2-MIB homologada');
    expect(circuit.routingInstance.kind).toBe('UNKNOWN');
    // Huawei nao exige routing-instance para RESOLVED (so Juniper exige confirmacao).
    expect(result.status).toBe('RESOLVED');
    // Eth-Trunk1.3045 e subinterface de LAG: referencia = capacidade do LAG (nao fisica).
    expect(circuit.capacity.reference.kind).toBe('LAG');
    expect(circuit.capacity.lag).toMatchObject({ status: 'KNOWN', bps: 10_000_000_000 });
  });

  it('Huawei S6730 (switch L2, sem BGP): resolve por interface + VSI/VPLS; VLAN confirmada so quando ha fonte (VSI)', async () => {
    const listVsis = vi.fn(async () => [
      {
        name: 'vsi-cirion-100',
        vcType: 'vpls',
        status: 'UP',
        vlanId: 3045,
        localInterfaceId: 'if-s6730-1',
        lastSeenAt: '2026-12-22T15:57:00.000Z',
        pws: [{ remoteIp: '198.51.100.99' }],
      },
    ]);
    const sm = {
      interfaceId: 'if-s6730-1',
      deviceId: 's6730',
      hostname: 'BHE-VTA-S6730-MPLS-01',
      deviceName: 'S6730-MPLS-01',
      interfaceName: 'Eth-Trunk1.3045',
      alias: 'CIRION-L2',
      description: 'CIRION-L2',
      ifIndex: 42,
      status: 'UP',
      ip: '198.51.100.90',
      vlan: null,
      maps: ['Mapa L2'],
      adminStatus: 'UP',
      speedBps: 1_000_000_000,
      updatedAt: '2026-12-22T15:55:00.000Z',
    };
    const { service } = setup({
      peers: [],
      hosts: { s6730: huaweiSwitchHost() },
      searchInterfaces: [sm],
      mpls: { listVsis } as unknown as CircuitResolverDeps['mpls'],
    });
    const result = await service.resolve({ query: 'circuitos da CIRION' });

    expect(result.status).toBe('RESOLVED');
    const circuit = result.circuits[0]!;
    expect(circuit.circuitId).toBe('interface:s6730:if-s6730-1');
    expect(circuit.bgp.present).toBe(false);
    expect(circuit.transport.kind).toBe('MPLS_L2VPN');
    expect(circuit.transport.basis.join(' ')).toContain('VSI');
    expect(circuit.l2).toMatchObject({ present: true, vsiName: 'vsi-cirion-100', vcType: 'vpls', status: 'UP', vlanId: 3045, remoteIp: '198.51.100.99', source: 'DB' });
    // A VLAN do VSI fica no bloco L2; a VLAN de entrega da interface continua nao confirmada (unidade != VLAN).
    expect(circuit.vlan.outer.status).toBe('UNKNOWN');
    expect(circuit.vlan.inference?.candidateOuterVlanId).toBe(3045);
    expect(circuit.traffic.state).toBe('ZERO');
    expect(circuit.runtime.state).toBe('ACTIVE');
    expect(circuit.runtime.basis.join(' ')).toContain('VSI/VPLS vsi-cirion-100 status UP');
    expect(circuit.runtime.note).toContain('trafego zero');
    expect(result.answer.delivery[0]).toMatchObject({ outerVlanId: null, outerVlanStatus: 'UNKNOWN', inference: 3045 });
  });

  it('MikroTik RouterOS: interface sem BGP com trafego zero -> ZERO, nao indisponivel; address family UNKNOWN', async () => {
    const sm = {
      interfaceId: 'if-mk-1',
      deviceId: 'mikrotik',
      hostname: 'CCR1036-CLIENTE-X',
      deviceName: 'CCR1036',
      interfaceName: 'ether1',
      alias: 'ELETRONET',
      description: 'ELETRONET',
      ifIndex: 1,
      status: 'UP',
      ip: '198.51.100.70',
      vlan: null,
      maps: [],
      adminStatus: 'UP',
      speedBps: 1_000_000_000,
      updatedAt: '2026-12-22T15:55:00.000Z',
    };
    const { service, walk } = setup({
      peers: [],
      hosts: { mikrotik: mikrotikHost() },
      searchInterfaces: [sm],
      snmpWalk: async (_host, oid) => {
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(1, '198.51.100.70', '255.255.255.252');
        return [];
      },
    });
    const result = await service.resolve({ query: 'ELETRONET' });
    const circuit = result.circuits[0]!;
    expect(circuit.interface).toMatchObject({ name: 'ether1' });
    expect(circuit.transport.kind).toBe('UNKNOWN');
    expect(circuit.traffic).toMatchObject({ state: 'ZERO', rxBps: 0, txBps: 0, utilizationBasis: 'PHYSICAL', utilizationPercent: 0 });
    expect(circuit.traffic.note).toContain('Trafego zero na ultima amostra');
    // Sem BGP, sem VSI/VPLS e sem trafego observado: nao inventa ACTIVE.
    expect(circuit.runtime.state).toBe('UNKNOWN');
    const walkedOids = walk.mock.calls.map((call) => call[1]);
    expect(walkedOids).not.toContain(JUNIPER_PEER_STATE_OID);
  });
});

// ---------------------------------------------------------------------------
// STATUS: MULTIPLE_CIRCUITS, AMBIGUOUS, NOT_FOUND, INCOMPLETE, STALE
// ---------------------------------------------------------------------------

describe('CircuitResolverService — multiplicidade x ambiguidade x ausencia', () => {
  it('cliente com DOIS circuitos (mesmo rotulo, peers distintos) -> MULTIPLE_CIRCUITS com os dois circuitos resolvidos', async () => {
    const peerA = mx204Peer({ id: 'peer-a', peerAddress: '10.200.200.230', peerDescription: 'TUDDO', displayName: 'TUDDO' });
    const peerB = mx204Peer({
      id: 'peer-b',
      deviceId: 'mx204b',
      deviceHostname: 'BHE-VTA-MX204-BGP-02',
      deviceDisplayName: 'VTA-MX204-BGP-02',
      peerAddress: '10.200.201.230',
      peerDescription: 'TUDDO',
      displayName: 'TUDDO',
      interface: { id: 'if-731', name: 'ae1.4000', alias: 'TUDDO-BKP', description: 'TUDDO-BKP', rxBps: 1_000_000_000, txBps: 1_000_000_000, speedBps: 100_000_000_000, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
    });
    const hostB = {
      ...mx204Host(),
      id: 'mx204b',
      hostname: 'BHE-VTA-MX204-BGP-02',
      displayName: 'VTA-MX204-BGP-02',
      interfaces: [iface({ id: 'if-731', deviceId: 'mx204b', name: 'ae1.4000', alias: 'TUDDO-BKP', description: 'TUDDO-BKP', ifIndex: 731, speedBps: 100_000_000_000, telemetryAvailable: true, telemetryUpdatedAt: '2026-12-22T15:55:00.000Z', rxBps: 1_000_000_000, txBps: 1_000_000_000 })],
    } as unknown as HostRecord;
    const { service } = setup({
      peers: [peerA, peerB],
      hosts: { mx204: mx204Host(), mx204b: hostB },
      snmpWalk: async (_host, oid) => {
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
        return [];
      },
    });
    const result = await service.resolve({ query: 'circuitos da TUDDO' });
    expect(result.status).toBe('MULTIPLE_CIRCUITS');
    expect(result.circuits).toHaveLength(2);
    expect(result.circuits.map((circuit) => circuit.device.hostname).sort()).toEqual(['BHE-VTA-MX204-BGP-01', 'BHE-VTA-MX204-BGP-02']);
    expect(result.answer.summary).toContain('2 circuitos distintos');
    expect(result.notes.join(' ')).toContain('redundancia/contingencia legitima');
    // Nao executa teste automatico em nenhum dos dois.
    expect(result.answer.recommendedTest).toBeNull();
    expect(result.answer.activeCircuit).toBeNull();
  });

  it('dois candidatos com rotulos DIVERGENTES -> AMBIGUOUS, nenhum circuito escolhido', async () => {
    const peerA = mx204Peer({ id: 'peer-a', peerAddress: '10.200.200.230', peerDescription: 'ITOP', displayName: 'ITOP' });
    const peerB = mx204Peer({
      id: 'peer-b',
      peerAddress: '10.200.200.234',
      peerDescription: 'ITOP-BACKUP-LEGADO',
      displayName: 'ITOP-BACKUP-LEGADO',
      interface: { id: 'if-732', name: 'ae0.4001', alias: 'ITOP-BACKUP', description: 'ITOP-BACKUP', rxBps: null, txBps: null, speedBps: null, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
    });
    const { service, walk } = setup({ peers: [peerA, peerB] });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.circuits).toEqual([]);
    expect(result.candidates).toHaveLength(2);
    expect(result.missing.join(' ')).toContain('desambiguacao');
    expect(walk).not.toHaveBeenCalled();
    expect(result.answer.recommendedTest).toBeNull();
  });

  it('mesmo peer em dois equipamentos (busca por IP exato) -> AMBIGUOUS sem SNMP', async () => {
    const peerA = mx204Peer({ id: 'peer-a', peerAddress: '10.200.200.230' });
    const peerB = mx204Peer({ id: 'peer-b', deviceId: 'mx204b', deviceHostname: 'BHE-VTA-MX204-BGP-02', deviceDisplayName: 'VTA-MX204-BGP-02', peerAddress: '10.200.200.230' });
    const { service, walk } = setup({ peers: [peerA, peerB] });
    const result = await service.resolve({ peerAddress: '10.200.200.230' });
    expect(result.status).toBe('AMBIGUOUS');
    expect(walk).not.toHaveBeenCalled();
    // Com deviceId resolve o unico peer daquele equipamento.
    const scoped = await service.resolve({ peerAddress: '10.200.200.230', deviceId: 'mx204b' });
    expect(scoped.status).toBe('INCOMPLETE'); // sem SNMP/interface correlacionada no host B
    expect(scoped.circuits[0]!.device.hostname).toBe('BHE-VTA-MX204-BGP-02');
  });

  it('termo sem correspondencia no inventario -> NOT_FOUND sem inventar por proximidade', async () => {
    const { service, walk, searchInterfaces } = setup({ peers: [], searchInterfaces: [] });
    const result = await service.resolve({ query: 'CLIENTE-QUE-NAO-EXISTE' });
    expect(result.status).toBe('NOT_FOUND');
    expect(result.circuits).toEqual([]);
    expect(result.candidates).toEqual([]);
    expect(result.missing.join(' ')).toContain('circuito correspondente');
    expect(searchInterfaces).toHaveBeenCalled();
    expect(walk).not.toHaveBeenCalled();
    expect(result.answer.summary).toContain('Nenhum circuito encontrado');
  });

  it('query vazia/sem tokens uteis -> NOT_FOUND com nota de entrada', async () => {
    const { service, listDashboardPeers } = setup();
    const result = await service.resolve({ query: 'pinga o circuito' });
    expect(result.status).toBe('NOT_FOUND');
    expect(result.notes.join(' ')).toContain('Informe um nome');
    expect(listDashboardPeers).not.toHaveBeenCalled();
  });

  it('telemetria antiga (BGP e trafego vencidos) -> STALE e nao RESOLVED', async () => {
    const oldPeer = mx204Peer({ lastPollingAt: '2026-12-22T10:00:00.000Z', lastDiscoveryAt: '2026-12-22T10:00:00.000Z' });
    const oldHost = mx204Host({
      interfaces: [iface({ speedBps: 400_000_000_000, telemetryAvailable: true, telemetryUpdatedAt: '2026-12-22T10:00:00.000Z', rxBps: 1, txBps: 1 })],
    });
    const { service } = setup({ peers: [oldPeer], hosts: { mx204: oldHost } });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('STALE');
    const circuit = result.circuits[0]!;
    expect(circuit.freshness.state).toBe('STALE');
    const fields = new Map(circuit.freshness.fields.map((field) => [field.field, field]));
    expect(fields.get('bgp.lastPollingAt')).toMatchObject({ state: 'STALE' });
    expect(fields.get('traffic.at')).toMatchObject({ state: 'STALE' });
    expect(result.answer.limitations.join(' ')).toContain('STALE');
    expect(circuit.traffic.note).toContain('desatualizado');
  });

  it('interface sem trafego NAO e indisponivel; interface UP nao comprova trafego; BGP IDLE nao e falha', async () => {
    const idlePeer = mx204Peer({
      stateCode: 1,
      state: 'IDLE',
      established: false,
      interface: { id: 'if-730', name: 'ae0.3045', alias: 'ITOP', description: 'ITOP', rxBps: 0, txBps: 0, speedBps: 400_000_000_000, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
    });
    const zeroHost = mx204Host({
      interfaces: [iface({ speedBps: 400_000_000_000, telemetryAvailable: true, telemetryUpdatedAt: '2026-12-22T15:55:00.000Z', rxBps: 0, txBps: 0 })],
    });
    const { service } = setup({ peers: [idlePeer], hosts: { mx204: zeroHost } });
    const result = await service.resolve({ query: 'ITOP' });
    const circuit = result.circuits[0]!;
    expect(circuit.bgp.state).toBe('IDLE');
    expect(circuit.bgp.established).toBe(false);
    expect(circuit.runtime.state).toBe('IDLE_OR_STANDBY');
    expect(circuit.runtime.note).toContain('nao comprova falha');
    expect(circuit.traffic.state).toBe('ZERO');
    expect(circuit.freshness.state).toBe('FRESH');
  });

  it('dados contraditorios (IP-MIB x ipAddressTable divergentes) sao reportados, nao escondidos', async () => {
    const { service } = setup({
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
        if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.225', '255.255.255.252');
        if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '10.200.200.229', 'IPV4');
        return [];
      },
    });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('INCOMPLETE');
    const circuit = result.circuits[0]!;
    expect(circuit.verification.snmp.error).toContain('divergem');
    expect(circuit.verification.snmp.ipv4LocalAddress).toBe('10.200.200.229');
    expect(result.status).not.toBe('RESOLVED');
    expect(result.missing.join(' ')).toContain('divergentes');
  });

  it('ausencia de mascara: endereco local confirmado, prefixo unknown e missing explicito (nao estimado)', async () => {
    const { service } = setup({
      snmpWalk: async (_host, oid) => {
        if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
        if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '10.200.200.229', 'IPV4');
        return [];
      },
    });
    const result = await service.resolve({ query: 'ITOP' });
    expect(result.status).toBe('INCOMPLETE');
    const circuit = result.circuits[0]!;
    expect(circuit.addressing.ipv4.local).toMatchObject({ address: '10.200.200.229', prefixLength: null, mask: null, network: null });
    expect(circuit.addressing.ipv4.local?.note).toContain('prefixo desconhecido');
    expect(result.missing.join(' ')).toContain('prefixo/mascara');
  });

  it('coleta indisponivel (SNMP falha): nao cacheia falha, mantem dados persistidos e registra missing', async () => {
    const cache = new CircuitSnmpCache();
    const walk = vi.fn(async () => {
      throw new Error('SNMP timeout');
    });
    const { service } = setup({ snmpWalk: walk, cache });
    const first = await service.resolve({ query: 'ITOP' });
    expect(first.status).toBe('INCOMPLETE');
    expect(first.cache.snmp).toBe('MISS');
    expect(first.circuits[0]!.verification.snmp).toMatchObject({ attempted: true, ok: false });
    expect(first.circuits[0]!.verification.snmp.error).toContain('SNMP timeout');
    expect(first.missing.join(' ')).toContain('consulta SNMP');
    // Dados persistidos continuam respondendo.
    expect(first.circuits[0]!.bgp.state).toBe('ESTABLISHED');
    expect(first.circuits[0]!.interface?.name).toBe('ae0.3045');
    expect(cache.size).toBe(0);
    // Segunda chamada tenta de novo (falha nao e cacheada, sem cache hit): mesmo numero de walks por resolucao.
    const second = await service.resolve({ query: 'ITOP' });
    expect(second.cache.snmp).toBe('MISS');
    expect(walk.mock.calls.length).toBe(8);
    expect(walk).toHaveBeenCalledTimes(8);
  });

  it('sem credencial SNMP / SNMP desabilitado: somente datos persistidos, sem missing de SNMP e sem cache', async () => {
    const { service, walk, getDecryptedSnmpCredentials } = setup({ community: null });
    const result = await service.resolve({ query: 'ITOP' });
    expect(walk).not.toHaveBeenCalled();
    expect(result.cache.snmp).toBe('SKIPPED');
    const circuit = result.circuits[0]!;
    expect(circuit.verification.snmp).toMatchObject({ attempted: false, note: expect.stringContaining('Credencial SNMP indisponivel') });
    expect(result.status).toBe('INCOMPLETE');
    expect(getDecryptedSnmpCredentials).toHaveBeenCalledWith('mx204');
    // Endereco local cai para LOCAL_SESSION? Nao ha localAddress SNMP -> ausente e reportado.
    expect(circuit.addressing.ipv4.local).toBeNull();
    expect(result.missing.join(' ')).toContain('endereco IPv4 local');
  });

  it('cliente sem BGP e sem trafego persistido -> INCOMPLETE (nao RESOLVED)', async () => {
    const sm = {
      interfaceId: 'if-mk-1',
      deviceId: 'mikrotik',
      hostname: 'CCR1036-CLIENTE-X',
      deviceName: 'CCR1036',
      interfaceName: 'ether1',
      alias: 'ELETRONET',
      description: 'ELETRONET',
      ifIndex: 1,
      status: 'UP',
      ip: '198.51.100.70',
      vlan: null,
      maps: [],
      updatedAt: '2026-12-22T15:55:00.000Z',
    };
    const noMetricsHost = { ...mikrotikHost(), interfaces: [iface({ id: 'if-mk-1', deviceId: 'mikrotik', name: 'ether1', alias: 'ELETRONET', description: 'ELETRONET', ifIndex: 1, telemetryAvailable: false })] } as unknown as HostRecord;
    const { service } = setup({ peers: [], hosts: { mikrotik: noMetricsHost }, searchInterfaces: [sm] });
    const result = await service.resolve({ query: 'ELETRONET' });
    expect(result.status).toBe('INCOMPLETE');
    expect(result.circuits[0]!.traffic.state).toBe('UNKNOWN');
    expect(result.missing.join(' ')).toContain('L2/VSI ou amostra de trafego');
  });

  it('duas interfaces sem BGP casando com o termo -> AMBIGUOUS (nao executa SNMP)', async () => {
    const base = {
      hostname: 'BHE-VTA-S6730-MPLS-01',
      deviceName: 'S6730-MPLS-01',
      alias: 'CIRION',
      description: 'CIRION',
      ifIndex: 42,
      status: 'UP',
      ip: '198.51.100.90',
      vlan: null,
      maps: [],
      updatedAt: '2026-12-22T15:55:00.000Z',
    };
    const { service, walk } = setup({
      peers: [],
      searchInterfaces: [
        { ...base, interfaceId: 'if-1', deviceId: 's6730', interfaceName: 'Eth-Trunk1.3045' },
        { ...base, interfaceId: 'if-2', deviceId: 's6730', interfaceName: 'Eth-Trunk2.3046' },
      ],
    });
    const result = await service.resolve({ query: 'CIRION' });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.candidates).toHaveLength(2);
    expect(walk).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// SNMP: cache, deduplicacao in-flight, orcamento e isolamento
// ---------------------------------------------------------------------------

describe('CircuitResolverService — cache SNMP, deduplicacao, orcamento e isolamento', () => {
  it('cache hit na segunda chamada: SNMP_CACHED, sem novo walk; expiracao por cacheSeconds volta a consultar', async () => {
    const cache = new CircuitSnmpCache();
    let tick = Date.parse(NOW);
    const walk = vi.fn(async (_host: string, oid: string) => {
      if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
      if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
      if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '10.200.200.229', 'IPV4');
      return [];
    });
    const service = new CircuitResolverService({
      bgp: { listDashboardPeers: async () => [mx204Peer()] } as unknown as Pick<BgpRepository, 'listDashboardPeers'>,
      hosts: { getHost: async (id: string) => (id === 'mx204' ? mx204Host() : null), getDecryptedSnmpCredentials: async () => ({ community: 'segredo' }), searchInterfaces: async () => [] } as unknown as Pick<HostRepository, 'getHost' | 'getDecryptedSnmpCredentials' | 'searchInterfaces'>,
      snmp: { walk, get: async () => [] } as unknown as SnmpClient,
      cache,
      now: () => new Date(tick),
      operatorName: 'IMPLANTAR',
    });

    const first = await service.resolve({ query: 'ITOP', cacheSeconds: 300 });
    expect(first.cache.snmp).toBe('MISS');
    const callsAfterFirst = walk.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(first.circuits[0]!.verification.snmp.fromCache).toBe(false);
    expect(first.circuits[0]!.addressing.ipv4.local?.source).toBe('SNMP_LIVE');

    tick += 60_000; // 60 s < 300 s: dentro do TTL
    const second = await service.resolve({ query: 'ITOP', cacheSeconds: 300 });
    expect(second.cache.snmp).toBe('HIT');
    expect(walk.mock.calls.length).toBe(callsAfterFirst);
    expect(second.circuits[0]!.verification.snmp.fromCache).toBe(true);
    expect(second.circuits[0]!.addressing.ipv4.local?.source).toBe('SNMP_CACHED');
    expect(second.circuits[0]!.routingInstance.source).toBe('SNMP_CACHED');
    expect(cache.stats.hits).toBeGreaterThan(0);

    tick += 301_000; // expirou
    const third = await service.resolve({ query: 'ITOP', cacheSeconds: 300 });
    expect(third.cache.snmp).toBe('MISS');
    expect(walk.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    expect(third.circuits[0]!.verification.snmp.fromCache).toBe(false);
  });

  it('cacheSeconds 0 desliga o cache (duas chamadas = dois walks)', async () => {
    const cache = new CircuitSnmpCache();
    const walk = vi.fn(async (_host: string, oid: string) => {
      if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
      return [];
    });
    const { service } = setup({ snmpWalk: walk, cache });
    await service.resolve({ query: 'ITOP', cacheSeconds: 0 });
    const firstCount = walk.mock.calls.length;
    const second = await service.resolve({ query: 'ITOP', cacheSeconds: 0 });
    expect(second.cache.snmp).toBe('MISS');
    expect(walk.mock.calls.length).toBe(firstCount * 2);
    expect(cache.size).toBe(0);
  });

  it('consultas simultaneas da mesma chave compartilham UM walk (deduplicacao in-flight)', async () => {
    const cache = new CircuitSnmpCache();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let walks = 0;
    const walk = vi.fn(async (_host: string, oid: string) => {
      walks += 1;
      await gate;
      if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
      if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
      if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '10.200.200.229', 'IPV4');
      return [];
    });
    const { service } = setup({ snmpWalk: walk, cache });
    const first = service.resolve({ query: 'ITOP' });
    const second = service.resolve({ query: 'ITOP' });
    await vi.waitFor(() => expect(walks).toBeGreaterThan(0));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe('RESOLVED');
    expect(b.status).toBe('RESOLVED');
    // 4 OIDs distintos no maximo (bgp4v2, ip-mib-address, ip-mib, ipv6-mib), nunca duplicados.
    expect(walks).toBeLessThanOrEqual(4);
    expect(cache.stats.inFlightDedup).toBeGreaterThan(0);
  });

  it('limite de walks por resolucao: muitos circuitos nao geram varredura ilimitada', async () => {
    const peers = Array.from({ length: MAX_SNMP_WALKS_PER_RESOLVE + 5 }, (_, i) =>
      mx204Peer({
        id: `peer-${i}`,
        peerAddress: `10.200.200.${10 + i}`,
        peerDescription: 'TUDDO',
        displayName: 'TUDDO',
        interface: { id: `if-${i}`, name: `ae0.${1000 + i}`, alias: 'TUDDO', description: 'TUDDO', rxBps: 1, txBps: 1, speedBps: 10_000_000_000, operStatus: 'UP', adminStatus: 'UP', rxPowerDbm: null, txPowerDbm: null, opticalUpdatedAt: null },
      }),
    );
    const hosts: Record<string, HostRecord> = {
      mx204: { ...mx204Host(), interfaces: [] } as unknown as HostRecord,
    };
    let walks = 0;
    const { service } = setup({
      peers,
      hosts,
      cache: new CircuitSnmpCache(),
      snmpWalk: async () => {
        walks += 1;
        return [];
      },
    });
    const result = await service.resolve({ query: 'circuitos da TUDDO' });
    expect(result.status).toBe('MULTIPLE_CIRCUITS');
    expect(walks).toBeLessThanOrEqual(MAX_SNMP_WALKS_PER_RESOLVE);
    expect(walks).toBeGreaterThan(0);
  });

  it('isolamento por operadora: cada servico responde apenas pelo proprio inventario e identificacao', async () => {
    const resolvedWalk = async (_host: string, oid: string): Promise<SnmpVarBind[]> => {
      if (oid === JUNIPER_PEER_STATE_OID) return [{ oid: juniperStateOid('10.200.200.229', '10.200.200.230'), value: 6 }];
      if (oid === IP_MIB_IP_ADDRESS_ENTRY) return ipMibRows(730, '10.200.200.229', '255.255.255.252');
      if (oid === IP_MIB_ADDRESS_ENTRY) return ipAddressTableRows(730, '10.200.200.229', 'IPV4');
      return [];
    };
    const implantar = setup({ operatorName: 'IMPLANTAR', snmpWalk: resolvedWalk });
    const vnt = setup({ peers: [], hosts: {}, searchInterfaces: [], operatorName: 'VNT' });
    const implantarResult = await implantar.service.resolve({ query: 'ITOP' });
    const vntResult = await vnt.service.resolve({ query: 'ITOP' });
    expect(implantarResult.operator).toEqual({ name: 'IMPLANTAR', isolated: true, scope: 'INSTALLATION_ONLY' });
    expect(vntResult.operator).toEqual({ name: 'VNT', isolated: true, scope: 'INSTALLATION_ONLY' });
    expect(implantarResult.status).toBe('RESOLVED');
    expect(vntResult.status).toBe('NOT_FOUND');
    expect(vntResult.circuits).toEqual([]);
  });

  it('collector ocupado: lease do portao por host em uso bloqueia e libera sem marcar falha (estado de execucao)', async () => {
    const { getSharedSshHostGate, sshHostGateFor, SSH_HOST_CONCURRENCY_JUNIPER } = await import('../infrastructure/ssh/ssh-host-gate');
    getSharedSshHostGate().reset();
    const mx = { id: 'mx204', vendor: 'Juniper' };
    const descriptor = sshHostGateFor(mx)!;
    expect(descriptor.limit).toBe(SSH_HOST_CONCURRENCY_JUNIPER);
    const release = getSharedSshHostGate().tryAcquire(descriptor.key, descriptor.limit);
    expect(release).not.toBeNull();
    // Ocupado: segunda aquisicao falha rapido (sem fila/retry).
    expect(getSharedSshHostGate().tryAcquire(descriptor.key, descriptor.limit)).toBeNull();
    release!();
    expect(getSharedSshHostGate().activeFor('mx204')).toBe(0);
    const again = getSharedSshHostGate().tryAcquire(descriptor.key, descriptor.limit);
    expect(again).not.toBeNull();
    again!();
    getSharedSshHostGate().reset();
  });

  it('scorePeer: exige TODOS os tokens no mesmo peer e exige match textual (sem proximidade de IP)', () => {
    const peer = mx204Peer();
    expect(scorePeer(peer, ['itop'], null)).toMatchObject({ score: expect.any(Number), matchedOn: expect.arrayContaining(['peerDescription']) });
    expect(scorePeer(peer, ['itop', 'inexistente'], null)).toBeNull();
    expect(scorePeer(peer, ['10.200.200'], null)).toBeNull();
    expect(scorePeer(peer, [], '10.200.200.230')).toMatchObject({ score: 100, matchedOn: ['peerAddress'] });
    expect(scorePeer(peer, [], '10.200.200.231')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// historico e alarmes
// ---------------------------------------------------------------------------

describe('CircuitResolverService — historico e alarmes com proveniencia', () => {
  it('historico BGP: amostras/transicoes/quedas/recuperacoes e ultimo evento com horario', async () => {
    const { service } = setup({ history: { peerSamples: 12, transitions: 2, drops: 1, recoveries: 1 } });
    const result = await service.resolve({ query: 'ITOP' });
    const history = result.circuits[0]!.history;
    expect(history).toMatchObject({
      windowHours: 24,
      peerSamples: 12,
      transitions: 2,
      drops: 1,
      recoveries: 1,
      source: 'DB',
    });
    expect(history.lastEventAt).toBeTruthy();
    expect(history.at).toBeTruthy();
  });

  it('alarmes ativos e da janela do circuito sao agregados sem duplicar', async () => {
    const listActive = vi.fn(async () => [
      { id: 'al-1', deviceId: 'mx204', interfaceId: 'if-730', type: 'IF_DOWN', severity: 'CRITICAL', message: 'Interface down', startedAt: '2026-12-22T14:00:00.000Z', endedAt: null },
    ]);
    const listHistory = vi.fn(async () => [
      { id: 'al-1', deviceId: 'mx204', interfaceId: 'if-730', type: 'IF_DOWN', severity: 'CRITICAL', message: 'Interface down', startedAt: '2026-12-22T14:00:00.000Z', endedAt: null },
      { id: 'al-2', deviceId: 'mx204', interfaceId: 'if-730', type: 'OPTICAL_LOW', severity: 'WARNING', message: 'RX baixo', startedAt: '2026-12-22T12:00:00.000Z', endedAt: '2026-12-22T12:30:00.000Z' },
    ]);
    const { service } = setup({ alarms: { listActive, listHistory } as unknown as CircuitResolverDeps['alarms'] });
    const result = await service.resolve({ query: 'ITOP' });
    const alarms = result.circuits[0]!.alarms;
    expect(alarms).toMatchObject({ active: 1, window: 2, source: 'DB' });
    expect(alarms.items.map((item) => item.id)).toEqual(['al-1', 'al-2']);
    expect(alarms.items[0]).toMatchObject({ severity: 'CRITICAL', message: 'Interface down' });
    expect(alarms.at).toBe(NOW);
    expect(listActive).toHaveBeenCalledWith({ deviceId: 'mx204', interfaceId: 'if-730' });
    expect(listHistory).toHaveBeenCalledWith(10, expect.objectContaining({ deviceId: 'mx204', interfaceId: 'if-730' }));
  });
});
