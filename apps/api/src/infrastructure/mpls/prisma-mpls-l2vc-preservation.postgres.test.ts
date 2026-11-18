import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../generated/prisma/index.js';
import { PrismaMplsRepository } from './prisma-mpls-repository';
import type { HuaweiVplsCollection } from './huawei-vpls-snmp';

// Opt-in explicito: nunca aceitar URL de banco operacional.
const url = process.env.MPLS_SSH_LEASE_TEST_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55077')
    throw Error('DISPOSABLE_BASELINE_DATABASE_REQUIRED');
}

const HOST = 'h-l2vc';

function collection(overrides: Partial<HuaweiVplsCollection> = {}): HuaweiVplsCollection {
  return {
    supported: true,
    collectedAt: new Date('2026-11-18T12:00:00.000Z'),
    errors: [],
    capabilities: { vsi: true, ac: true, pw: true },
    collectedColumns: { vsi: [1, 2, 3], ac: [1, 2], pw: [1, 2] },
    discoveryState: 'FOUND_UP',
    sources: ['SNMP', 'SSH'],
    vsis: [],
    ...overrides,
  };
}

const CIRCUITS = [
  {
    name: 'Vlanif900',
    vcId: 900,
    destination: '10.0.0.5',
    state: 'UP' as const,
    acState: 'UP' as const,
    sessionState: 'UP' as const,
    vcType: 'VLAN',
    mtu: 1500,
    localLabel: 1024,
    remoteLabel: 1024,
    tunnelPolicy: null,
    source: 'SSH' as const,
  },
  {
    name: 'Vlanif901',
    vcId: 901,
    destination: '10.0.0.6',
    state: 'UP' as const,
    acState: 'UP' as const,
    sessionState: 'UP' as const,
    vcType: 'VLAN',
    mtu: 1500,
    localLabel: 1025,
    remoteLabel: 1025,
    tunnelPolicy: null,
    source: 'SSH' as const,
  },
];

const LDP_PEERS = [
  {
    peerLdpId: '10.0.0.5:0',
    state: 'UP' as const,
    statusText: 'Operational',
    localLdpId: '10.0.0.1:0',
    role: null,
    name: 'PE-REMOTO',
    sessionAgeSeconds: 100,
    source: 'SSH' as const,
  },
];

describe.skipIf(!url)('A1-g — L2VC comprovado sobrevive a falha de SSH (PostgreSQL real)', () => {
  const db = new PrismaClient({
    datasources: { db: { url: url ?? 'postgresql://invalid/unused' } },
  });
  const repository = () => new PrismaMplsRepository(db);

  beforeEach(async () => {
    await db.mplsAc.deleteMany({ where: { hostId: HOST } });
    await db.mplsPw.deleteMany({ where: { hostId: HOST } });
    await db.mplsVsi.deleteMany({ where: { hostId: HOST } });
    await db.mplsDeviceState.deleteMany({ where: { hostId: HOST } });
    await db.device.upsert({
      where: { id: HOST },
      create: {
        id: HOST,
        name: 'PE-L2VC',
        displayName: 'PE-L2VC',
        hostname: 'pe-l2vc',
        ip: '192.0.2.44',
        managementIp: '192.0.2.44',
        deviceType: 'ROUTER',
        source: 'MANUAL',
      },
      update: {},
    });
  });

  afterAll(async () => {
    await db.mplsDeviceState.deleteMany({ where: { hostId: HOST } });
    await db.device.deleteMany({ where: { id: HOST } });
    await db.$disconnect();
  });

  it('leitura seguinte sem evidencia de SSH nao apaga circuitos nem sessoes LDP', async () => {
    await repository().saveCollection(
      HOST,
      collection({ l2vcCircuits: CIRCUITS, ldpPeers: LDP_PEERS, conflicts: [] }),
    );
    const primeira = await repository().getHostOverview(HOST);
    expect(primeira.l2vcCircuits).toHaveLength(2);
    expect(primeira.ldpPeers).toHaveLength(1);

    // Mesma rodada em que o SNMP ainda entrega VSI, mas a CLI falhou: o merge
    // devolve `undefined` (fonte nao consultada) em vez de lista vazia.
    await repository().saveCollection(
      HOST,
      collection({
        sources: ['SNMP'],
        discoveryState: 'FOUND_UP',
        l2vcCircuits: undefined,
        ldpPeers: undefined,
        conflicts: undefined,
      }),
    );

    const segunda = await repository().getHostOverview(HOST);
    expect(segunda.l2vcCircuits).toHaveLength(2);
    expect(segunda.ldpPeers).toHaveLength(1);
    expect(segunda.l2vcCircuits.map((circuit) => circuit.vcId)).toEqual([900, 901]);
  });

  it('leitura COM evidencia substitui a lista (nao acumula lixo)', async () => {
    await repository().saveCollection(
      HOST,
      collection({ l2vcCircuits: CIRCUITS, ldpPeers: LDP_PEERS, conflicts: [] }),
    );

    await repository().saveCollection(
      HOST,
      collection({ l2vcCircuits: [CIRCUITS[0]!], ldpPeers: LDP_PEERS, conflicts: [] }),
    );

    const overview = await repository().getHostOverview(HOST);
    expect(overview.l2vcCircuits).toHaveLength(1);
    expect(overview.l2vcCircuits[0]?.vcId).toBe(900);
  });
});
