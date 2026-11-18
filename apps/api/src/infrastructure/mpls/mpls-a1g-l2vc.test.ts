import { describe, expect, it, vi } from 'vitest';
import { makeHost } from '../../test-fixtures';
import type { HuaweiVplsSnmpCollector } from './huawei-vpls-snmp';
import type { HuaweiVsiSshService } from './huawei-vsi-ssh';
import type { MplsRepository } from './mpls-repository';
import { MplsPollingService } from './mpls-polling-service';
import { parseHuaweiL2vc } from './huawei-vsi-ssh-parser';
import { mergeMplsDiscovery } from './mpls-discovery-service';

const COLLECTED_AT = new Date('2026-11-18T12:00:00.000Z');

function host() {
  return makeHost({
    id: 'huawei-mpls',
    hostname: 'ELOI MENDES - SW MPLS',
    vendor: 'Huawei',
    model: 'S6730-H48X6C',
    sshEnabled: true,
    ssh: {
      host: '10.100.101.8',
      port: 22,
      username: 'operator',
      credentialConfigured: true,
      authenticationType: 'PASSWORD',
    },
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
  } as never);
}

/** MIB com uma VSI: existe evidencia de servico no SNMP. */
function collectorWithVsi(): HuaweiVplsSnmpCollector {
  return {
    collect: vi.fn().mockResolvedValue({
      supported: true,
      collectedAt: COLLECTED_AT,
      errors: [],
      capabilities: { vsi: true, ac: true, pw: true },
      collectedColumns: { vsi: [1, 2], ac: [], pw: [] },
      vsis: [
        {
          name: 'CLIENTE_A',
          vsiId: 10,
          signalingType: 'LDP',
          rd: null,
          status: 'UP',
          operationalStatus: 'UP',
          adminStatus: 'UP',
          mtu: 1500,
          vcType: 'VLAN',
          tunnelPolicy: null,
          description: null,
          memberDiscovery: null,
          vlanId: null,
          localInterfaceId: null,
          acs: [],
          pws: [],
        },
      ],
    }),
  } as unknown as HuaweiVplsSnmpCollector;
}

function vpwsReading() {
  return {
    available: true,
    supported: true,
    collectedAt: COLLECTED_AT,
    vsis: [],
    ldpPeers: [
      {
        peerLdpId: '10.0.0.5:0',
        state: 'UP',
        statusText: 'Operational',
        localLdpId: '10.0.0.1:0',
        role: null,
        name: 'PE-REMOTO',
        sessionAgeSeconds: 100,
        source: 'SSH',
      },
    ],
    l2vcs: parseHuaweiL2vc(` *client interface       : Vlanif900 is up
  session state          : up
  AC status              : up
  VC state               : up
  VC ID                  : 900
  destination            : 10.0.0.5`),
    l2vcSummary: { total: 1, up: 1, down: 0 },
    warnings: [],
    errorSafe: null,
  };
}

function failedReading(message = 'SSH authentication failed') {
  return {
    available: false,
    supported: null,
    collectedAt: COLLECTED_AT,
    vsis: [],
    ldpPeers: [],
    l2vcs: [],
    l2vcSummary: { total: 0, up: 0, down: 0 },
    warnings: [],
    errorSafe: message,
  };
}

function repository(overrides: Record<string, unknown> = {}) {
  return {
    saveCollection: vi.fn().mockResolvedValue(undefined),
    touchPolling: vi.fn().mockResolvedValue(undefined),
    saveFailure: vi.fn().mockResolvedValue(undefined),
    isSshFallbackEnabled: vi.fn().mockResolvedValue(true),
    acquireSshLease: vi.fn().mockResolvedValue({ ok: true, leaseId: 'l1' }),
    releaseSshLease: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as MplsRepository;
}

describe('A1-g Ã¢â‚¬â€ falha de SSH nao apaga L2VC quando o SNMP tem VSI', () => {
  it('merge: leitura sem evidencia deixa L2VC/LDP/conflicts como "nao consultado"', () => {
    const snmp = {
      supported: true,
      collectedAt: COLLECTED_AT,
      errors: [],
      capabilities: { vsi: true, ac: null, pw: null },
      collectedColumns: { vsi: [1], ac: [], pw: [] },
      vsis: [],
    };
    const result = mergeMplsDiscovery({ snmp, ssh: failedReading() as never });

    expect(result.collection.l2vcCircuits).toBeUndefined();
    expect(result.collection.ldpPeers).toBeUndefined();
    expect(result.collection.conflicts).toBeUndefined();
  });

  it('merge: leitura COM evidencia continua entregando os circuitos', () => {
    const result = mergeMplsDiscovery({ snmp: null, ssh: vpwsReading() as never });

    expect(result.collection.l2vcCircuits).toHaveLength(1);
    expect(result.discoveryState).toBe('FOUND_L2VC');
  });

  it('polling: VSI na MIB + falha de SSH nao envia l2vcCircuits ao repositorio', async () => {
    const ssh = { readVsi: vi.fn().mockResolvedValue(failedReading()) } as unknown as HuaweiVsiSshService;
    const repo = repository();
    const service = new MplsPollingService(collectorWithVsi(), repo, ssh);

    const outcome = await service.poll(host(), 'community');

    // A rodada tem evidencia SNMP (VSI), entao grava o que provou...
    expect(repo.saveCollection).toHaveBeenCalledTimes(1);
    expect(outcome.discoveryState).toBe('FOUND_UP');
    // ...e o L2VC ja comprovado nao e sobrescrito por lista vazia.
    const [, collection] = vi.mocked(repo.saveCollection).mock.calls[0]!;
    expect(collection.l2vcCircuits).toBeUndefined();
    expect(collection.ldpPeers).toBeUndefined();
  });

  it('polling: VPWS comprovado antes + VSI na MIB + falha de SSH preserva a evidencia', async () => {
    const ssh = {
      readVsi: vi
        .fn()
        .mockResolvedValueOnce(vpwsReading())
        .mockResolvedValue(failedReading()),
    } as unknown as HuaweiVsiSshService;
    const repo = repository();
    const service = new MplsPollingService(collectorWithVsi(), repo, ssh);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T12:00:00.000Z'));
    try {
      const primeiro = await service.poll(host(), 'community');
      expect(primeiro.discoveryState).toBe('FOUND_UP');
      expect(vi.mocked(repo.saveCollection).mock.calls[0]![1].l2vcCircuits).toHaveLength(1);

      vi.setSystemTime(new Date('2026-11-18T12:11:00.000Z'));
      const segundo = await service.poll(host(), 'community');

      const ultima = vi.mocked(repo.saveCollection).mock.calls.at(-1)!;
      // Sem a correcao, aqui chegaria `[]` e o repositorio apagaria o circuito.
      expect(ultima[1].l2vcCircuits).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
