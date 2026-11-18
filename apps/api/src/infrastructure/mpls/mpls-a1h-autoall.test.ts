import { describe, expect, it, vi } from 'vitest';
import { makeHost } from '../../test-fixtures';
import type { HuaweiVplsSnmpCollector } from './huawei-vpls-snmp';
import type { HuaweiVsiSshService } from './huawei-vsi-ssh';
import type { MplsRepository } from './mpls-repository';
import { MplsPollingService } from './mpls-polling-service';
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
    ldpPeers: [],
    l2vcs: [],
    l2vcSummary: { total: 0, up: 0, down: 0 },
    warnings: [],
    errorSafe: null,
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
describe('A1-h â€” AUTO-ALL bloqueia sessao CLI no proprio polling', () => {
  it('opt-in antigo gravado nao abre sessao em equipamento protegido', async () => {
    const ssh = { readVsi: vi.fn().mockResolvedValue(vpwsReading()) } as unknown as HuaweiVsiSshService;
    const repo = repository({ isSshFallbackEnabled: vi.fn().mockResolvedValue(true) });
    const service = new MplsPollingService(collectorWithVsi(), repo, ssh, {
      isAutoAllProtected: async () => true,
    });

    const outcome = await service.poll(host(), 'community');

    expect(ssh.readVsi).not.toHaveBeenCalled();
    expect(outcome.sshDeniedReason).toBe('PROTECTED_BY_AUTO_ALL');
    expect(repo.acquireSshLease).not.toHaveBeenCalled();
  });

  it('falha na verificacao de protecao e fail-closed (nao abre sessao)', async () => {
    const ssh = { readVsi: vi.fn().mockResolvedValue(vpwsReading()) } as unknown as HuaweiVsiSshService;
    const repo = repository();
    const service = new MplsPollingService(collectorWithVsi(), repo, ssh, {
      isAutoAllProtected: async () => {
        throw new Error('banco indisponivel');
      },
    });

    const outcome = await service.poll(host(), 'community');

    expect(ssh.readVsi).not.toHaveBeenCalled();
    expect(outcome.sshDeniedReason).toBe('PROTECTED_BY_AUTO_ALL');
  });

  it('equipamento NAO protegido segue com o fallback normal', async () => {
    const ssh = { readVsi: vi.fn().mockResolvedValue(vpwsReading()) } as unknown as HuaweiVsiSshService;
    const repo = repository();
    const service = new MplsPollingService(collectorWithVsi(), repo, ssh, {
      isAutoAllProtected: async () => false,
    });

    await service.poll(host(), 'community');

    expect(ssh.readVsi).toHaveBeenCalledTimes(1);
  });
});
