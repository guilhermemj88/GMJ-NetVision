import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { getSharedSshHostGate } from './ssh-host-gate';
import {
  SSH_READONLY_CONCURRENCY_LIMIT,
  SSH_READONLY_OUTPUT_LIMITS,
  SSH_READONLY_TOTAL_BUDGET_MS,
  SshReadonlyError,
  SshReadonlyService,
  redactSshReadonlyOutput,
  type SshReadonlyClient,
  type SshReadonlyClientConfig,
  type SshReadonlyCommandResult,
} from './ssh-readonly-service';

function host(overrides: Partial<HostRecord> = {}): HostRecord {
  return {
    id: 'host-1',
    hostname: 'BHE-VTA-S6750-MPLS-01',
    vendor: 'Huawei',
    model: 'S6750',
    deviceType: 'switch',
    sshEnabled: true,
    ssh: { host: '10.0.0.1', port: 22, username: 'operator', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null },
    ...overrides,
  } as HostRecord;
}

function result(partial: Partial<SshReadonlyCommandResult> = {}): SshReadonlyCommandResult {
  return { stdout: '', stderr: '', exitCode: 0, ...partial };
}

function makeClient(options: {
  execute?: (host: string, commands: string[]) => Promise<SshReadonlyCommandResult[]>;
  executeExec?: (host: string, command: string) => Promise<SshReadonlyCommandResult>;
} = {}) {
  const execute = vi.fn(options.execute ?? (async () => [result({ stdout: 'unused' })]));
  const executeExec = vi.fn(options.executeExec ?? (async () => result()));
  const client: SshReadonlyClient = { execute, executeExec };
  const configs: SshReadonlyClientConfig[] = [];
  const factory = vi.fn((config: SshReadonlyClientConfig) => {
    configs.push(config);
    return client;
  });
  return { client, execute, executeExec, configs, factory };
}

function makeRepo(device: HostRecord | null, password: string | null = 's3cr3t-pass') {
  const updateSourceHealth = vi.fn(async () => undefined);
  const getDecryptedSshCredentials = vi.fn(async () => (password === null ? null : { password }));
  const getHost = vi.fn(async () => device);
  return {
    repository: { getHost, getDecryptedSshCredentials, updateSourceHealth } as unknown as ConstructorParameters<typeof SshReadonlyService>[0],
    updateSourceHealth,
    getDecryptedSshCredentials,
    getHost,
  };
}

async function expectReadonlyError(promise: Promise<unknown>): Promise<SshReadonlyError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SshReadonlyError) return error;
    throw error;
  }
  throw new Error('expected SshReadonlyError');
}

describe('SshReadonlyService — transporte por fabricante', () => {
  it('Huawei VRP: shell curto com screen-length 0 temporary + 1 comando, sem canal exec', async () => {
    const device = host();
    const { repository, updateSourceHealth } = makeRepo(device);
    const fake = makeClient({
      execute: async (_h, commands) =>
        commands.length === 2
          ? [result({ stdout: 'screen-length echo' }), result({ stdout: 'Huawei Versatile Routing Platform Software\nVRP (R) software, Version 8.180\n' })]
          : [],
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const response = await service.read('host-1', { operation: 'VERSION' });

    expect(fake.configs[0]).toMatchObject({
      vendor: 'HUAWEI_VRP',
      port: 22,
      username: 'operator',
      password: 's3cr3t-pass',
      contextCommand: null,
      timeoutMs: 20_000,
    });
    // Huawei mantem o readyTimeout padrao do ssh2 (8 s): so o Juniper recebe o prazo estendido de handshake.
    expect(fake.configs[0]!.readyTimeoutMs).toBeUndefined();
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.1', ['screen-length 0 temporary', 'display version']);
    expect(fake.executeExec).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      hostId: 'host-1',
      hostname: 'BHE-VTA-S6750-MPLS-01',
      platform: 'HUAWEI_VRP',
      operation: 'VERSION',
    });
    expect(response.sections).toEqual([
      expect.objectContaining({ name: 'version', ok: true, exitCode: 0, truncated: false }),
    ]);
    expect(response.sections[0]!.output).toContain('Versatile Routing Platform');
    expect(JSON.stringify(response)).not.toContain('s3cr3t-pass');
    expect(JSON.stringify(response)).not.toContain('operator');
    expect(updateSourceHealth).toHaveBeenCalledWith(
      'host-1',
      expect.objectContaining({ source: 'SSH', state: 'CONNECTED', message: 'SSH somente leitura (VERSION)' }),
    );
  });

  it('Juniper Junos: shell curto com o comando ja paginado (| no-more)', async () => {
    const device = host({ vendor: 'Juniper', model: 'MX204', deviceType: 'router', ssh: { host: '10.0.0.2', port: 22, username: 'op', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: 'cli' } });
    const { repository } = makeRepo(device);
    const fake = makeClient({ execute: async () => [result({ stdout: 'Hostname: VTA-MX204-BGP-01\nModel: mx204\n' })] });
    const service = new SshReadonlyService(repository, fake.factory);
    const response = await service.read('host-1', { operation: 'VERSION' });

    expect(fake.configs[0]).toMatchObject({ vendor: 'JUNIPER_JUNOS', contextCommand: 'cli', timeoutMs: 20_000, readyTimeoutMs: 60_000 });
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.2', ['show version | no-more']);
    expect(fake.executeExec).not.toHaveBeenCalled();
    expect(response.platform).toBe('JUNIPER_JUNOS');
    expect(response.sections[0]).toMatchObject({ name: 'version', ok: true });
  });

  it('Juniper Junos: PING com source/routingInstance usa o template homologado no MX204', async () => {
    const device = host({ vendor: 'Juniper', model: 'MX204', deviceType: 'router', ssh: { host: '10.0.0.2', port: 2222, username: 'op', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null } });
    const { repository } = makeRepo(device);
    const fake = makeClient({ execute: async () => [result({ stdout: 'PING 10.200.200.230: 3 packets transmitted, 3 received\n' })] });
    const service = new SshReadonlyService(repository, fake.factory);
    const response = await service.read('host-1', {
      operation: 'PING',
      params: { target: '10.200.200.230', count: 2, source: '10.200.200.229', routingInstance: 'mgmt_junos' },
    });
    expect(fake.configs[0]).toMatchObject({ vendor: 'JUNIPER_JUNOS', port: 2222, timeoutMs: 45_000, readyTimeoutMs: 60_000 });
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.2', [
      'ping 10.200.200.230 count 2 source 10.200.200.229 routing-instance mgmt_junos | no-more',
    ]);
    expect(response.sections[0]).toMatchObject({ name: 'ping', ok: true });
  });

  it('MikroTik RouterOS: canal exec, uma secao por comando print, sem shell interativo', async () => {
    const device = host({ vendor: 'Mikrotik', model: 'CCR 1036', deviceType: 'router', ssh: { host: '10.0.0.3', port: 2222, username: 'op', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null } });
    const { repository } = makeRepo(device);
    const fake = makeClient({
      execute: async () => {
        throw new Error('execute (shell) must not be used on RouterOS');
      },
      executeExec: async (_h, command) =>
        command === '/system identity print' ? result({ stdout: 'name: DMZ SERVIDORES E TELEFONIA\n' }) : result({ stdout: 'version: 6.46.1 (stable)\nuptime: 39d\n' }),
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const response = await service.read('host-1', { operation: 'VERSION' });

    expect(fake.configs[0]).toMatchObject({ vendor: 'MIKROTIK_ROUTEROS', port: 2222, timeoutMs: 20_000 });
    expect(fake.execute).not.toHaveBeenCalled();
    expect(fake.executeExec.mock.calls.map((call) => call[1])).toEqual(['/system identity print', '/system resource print']);
    expect(response.sections.map((section) => section.name)).toEqual(['identity', 'resource']);
    expect(response.sections.every((section) => section.ok)).toBe(true);
    expect(response.sections[0]!.output).toContain('DMZ SERVIDORES E TELEFONIA');
  });

  it('timeout maior para PING/TRACEROUTE', async () => {
    const { repository } = makeRepo(host());
    const fake = makeClient({ execute: async () => [result({ stdout: '' }), result({ stdout: 'PING 8.8.8.8: 56 data bytes\n' })] });
    const service = new SshReadonlyService(repository, fake.factory);
    await service.read('host-1', { operation: 'PING', params: { target: '8.8.8.8', count: 2 } });
    expect(fake.configs[0]!.timeoutMs).toBe(45_000);
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.1', ['screen-length 0 temporary', 'ping -c 2 8.8.8.8']);
  });
});

describe('SshReadonlyService — recusas antes de qualquer SSH', () => {
  it('host inexistente -> 404 HOST_NOT_FOUND', async () => {
    const { repository } = makeRepo(null);
    const fake = makeClient();
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-x', { operation: 'VERSION' }));
    expect([error.status, error.code]).toEqual([404, 'HOST_NOT_FOUND']);
    expect(fake.factory).not.toHaveBeenCalled();
  });

  it('SSH desabilitado -> 409 SSH_DISABLED sem ler credencial nem abrir sessao', async () => {
    const { repository, getDecryptedSshCredentials } = makeRepo(host({ sshEnabled: false }));
    const fake = makeClient();
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'VERSION' }));
    expect([error.status, error.code, error.message]).toEqual([409, 'SSH_DISABLED', 'SSH não está habilitado para este host']);
    expect(getDecryptedSshCredentials).not.toHaveBeenCalled();
    expect(fake.factory).not.toHaveBeenCalled();
  });

  it('fabrico nao suportado (ex.: OLT Huawei / Cisco) -> 422 VENDOR_NOT_SUPPORTED', async () => {
    for (const device of [
      host({ vendor: 'Huawei', model: 'MA5800-X15', deviceType: 'olt' }),
      host({ vendor: 'Cisco', model: 'ASR9001', deviceType: 'router' }),
    ]) {
      const { repository, getDecryptedSshCredentials } = makeRepo(device);
      const fake = makeClient();
      const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'VERSION' }));
      expect([error.status, error.code]).toEqual([422, 'VENDOR_NOT_SUPPORTED']);
      expect(getDecryptedSshCredentials).not.toHaveBeenCalled();
      expect(fake.factory).not.toHaveBeenCalled();
    }
  });

  it('operacao nao suportada no fabricante -> 422 OPERATION_NOT_SUPPORTED_FOR_VENDOR', async () => {
    const { repository } = makeRepo(host({ vendor: 'Mikrotik', model: 'CCR 1036' }));
    const fake = makeClient();
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'ALARMS' }));
    expect([error.status, error.code]).toEqual([422, 'OPERATION_NOT_SUPPORTED_FOR_VENDOR']);
    expect(fake.factory).not.toHaveBeenCalled();
  });

  it('parametros invalidos/ausentes -> 400 sem abrir sessao', async () => {
    const { repository } = makeRepo(host());
    const fake = makeClient();
    const service = new SshReadonlyService(repository, fake.factory);
    expect(await expectReadonlyError(service.read('host-1', { operation: 'INTERFACE_DETAIL' }))).toMatchObject({ status: 400, code: 'PARAM_REQUIRED' });
    expect(await expectReadonlyError(service.read('host-1', { operation: 'INTERFACE_DETAIL', params: { interfaceName: 'eth1; reboot' } }))).toMatchObject({ status: 400, code: 'PARAM_INVALID' });
    expect(await expectReadonlyError(service.read('host-1', { operation: 'PING', params: { target: '8.8.8.8; reboot' } }))).toMatchObject({ status: 400, code: 'PARAM_INVALID' });
    expect(await expectReadonlyError(service.read('host-1', { operation: 'VERSION', params: { target: '8.8.8.8' } }))).toMatchObject({ status: 400, code: 'PARAM_NOT_ALLOWED' });
    expect(fake.factory).not.toHaveBeenCalled();
  });

  it('credencial SSH ausente -> 409 SSH_CREDENTIAL_NOT_CONFIGURED sem abrir sessao', async () => {
    const { repository } = makeRepo(host(), null);
    const fake = makeClient();
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'VERSION' }));
    expect([error.status, error.code]).toEqual([409, 'SSH_CREDENTIAL_NOT_CONFIGURED']);
    expect(fake.factory).not.toHaveBeenCalled();
  });
});

describe('SshReadonlyService — falhas de comando e de transporte', () => {
  it('erro de CLI Huawei (exit 0 com "Error:") vira secao ok=false sem derrubar a leitura', async () => {
    const { repository, updateSourceHealth } = makeRepo(host({ model: 'S6730' }));
    const fake = makeClient({
      execute: async (_h, commands) => {
        const command = commands.at(-1);
        if (command === 'display cpu-usage') return [result({ stdout: '' }), result({ stdout: 'CPU Usage Stat. Cycle: 60 (Second)\n' })];
        if (command === 'display memory-usage') return [result({ stdout: '' }), result({ stdout: "Error: Unrecognized command found at '^' position.\n" })];
        return [];
      },
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'SYSTEM_RESOURCES' });
    expect(response.sections[0]).toMatchObject({ name: 'cpu', ok: true });
    expect(response.sections[1]).toMatchObject({ name: 'memory', ok: false, exitCode: 0 });
    expect(response.sections[1]!.error).toContain('Unrecognized command');
    expect(updateSourceHealth).toHaveBeenCalledWith('host-1', expect.objectContaining({ state: 'CONNECTED' }));
  });

  it('exitCode diferente de zero com stderr vira secao ok=false com erro seguro', async () => {
    const { repository } = makeRepo(host({ vendor: 'Juniper', model: 'MX204' }));
    const fake = makeClient({ execute: async () => [result({ stdout: '', stderr: 'error: syntax error, expecting <command>', exitCode: 1 })] });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'ARP_TABLE' });
    expect(response.sections[0]).toMatchObject({ name: 'arp', ok: false, exitCode: 1 });
    expect(response.sections[0]!.error).toContain('syntax error');
  });

  it('RouterOS "syntax error" (exit 0) vira secao ok=false', async () => {
    const { repository } = makeRepo(host({ vendor: 'Mikrotik', model: 'CCR 1036' }));
    const fake = makeClient({ executeExec: async () => result({ stdout: 'syntax error (line 1 column 1)\n' }) });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'ARP_TABLE' });
    expect(response.sections[0]).toMatchObject({ name: 'arp', ok: false });
    expect(response.sections[0]!.error).toContain('syntax error');
  });

  it('timeout de transporte -> 502 SSH_TIMEOUT e fonte SSH marcada TIMEOUT (sem vazar senha)', async () => {
    const { repository, updateSourceHealth } = makeRepo(host());
    const fake = makeClient({
      execute: async () => {
        throw new Error('SSH connection timeout for user operator with password s3cr3t-pass');
      },
    });
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'VERSION' }));
    expect([error.status, error.code, error.message]).toEqual([502, 'SSH_TIMEOUT', 'Tempo esgotado na leitura SSH']);
    expect(JSON.stringify(error)).not.toContain('s3cr3t-pass');
    expect(updateSourceHealth).toHaveBeenCalledWith('host-1', expect.objectContaining({ state: 'TIMEOUT', source: 'SSH' }));
    expect(JSON.stringify(updateSourceHealth.mock.calls)).not.toContain('s3cr3t-pass');
  });

  it('falha de autenticacao -> 502 SSH_AUTH_FAILED e fonte AUTH_INVALID', async () => {
    const fake = makeClient({
      executeExec: async () => {
        throw new Error('SSH authentication failed');
      },
    });
    const device = host({ vendor: 'Mikrotik', model: 'CCR 1036' });
    const { repository, updateSourceHealth } = makeRepo(device);
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'INTERFACES_STATUS' }));
    expect([error.status, error.code]).toEqual([502, 'SSH_AUTH_FAILED']);
    expect(updateSourceHealth).toHaveBeenCalledWith('host-1', expect.objectContaining({ state: 'AUTH_INVALID' }));
  });
});

describe('SshReadonlyService — redacao, linhas e truncamento', () => {
  it('redige segredos que aparecam na saida (password/community/cipher)', async () => {
    const { repository } = makeRepo(host());
    const output = [
      '2026-12-21 user admin password=SuperSecreta123 logged in',
      'snmp-agent community read cipher PublicCommunityXYZ',
      'local-user test password cipher SimpleCipher987',
      'set system login password: OutraSenha456',
    ].join('\n');
    const fake = makeClient({ execute: async () => [result({ stdout: '' }), result({ stdout: output })] });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'LOGS' });
    const text = response.sections[0]!.output;
    expect(text).not.toContain('SuperSecreta123');
    expect(text).not.toContain('PublicCommunityXYZ');
    expect(text).not.toContain('SimpleCipher987');
    expect(text).not.toContain('OutraSenha456');
    expect(text).toContain('password=***');
    expect(text).toContain('***');
  });

  it('redactSshReadonlyOutput nao altera linhas comuns', () => {
    const plain = 'BGP peer 200.150.1.193 state Established\nInterface Eth-Trunk23 current state UP\n';
    expect(redactSshReadonlyOutput(plain)).toBe(plain);
  });

  it('LOGS mantem apenas as ultimas N linhas pedidas', async () => {
    const { repository } = makeRepo(host());
    const lines = Array.from({ length: 500 }, (_, index) => `log line ${index + 1}`);
    const fake = makeClient({ execute: async () => [result({ stdout: '' }), result({ stdout: lines.join('\n') })] });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'LOGS', params: { lines: 5 } });
    expect(response.sections[0]!.output.split('\n')).toEqual(['log line 496', 'log line 497', 'log line 498', 'log line 499', 'log line 500']);
  });

  it('saida grande e truncada no limite por secao com flag truncated', async () => {
    const { repository } = makeRepo(host());
    const big = Array.from({ length: 12_000 }, (_, index) => `100GE1/0/${index} up up description ${index}`).join('\n');
    const fake = makeClient({ execute: async () => [result({ stdout: '' }), result({ stdout: big })] });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'INTERFACES_STATUS' });
    const section = response.sections[0]!;
    expect(section.truncated).toBe(true);
    expect(section.output.endsWith('[truncado]')).toBe(true);
    expect(Buffer.byteLength(section.output, 'utf8')).toBeLessThanOrEqual(SSH_READONLY_OUTPUT_LIMITS.maxSectionBytes + 20);
    expect(section.output.length).toBeLessThan(big.length);
  });

  it('orcamento total de 64 KiB e respeitado entre secoes', async () => {
    const { repository } = makeRepo(host({ model: 'S6730' }));
    const big = 'x'.repeat(50_000);
    const fake = makeClient({
      execute: async (_h, commands) => [result({ stdout: '' }), result({ stdout: `${commands.at(-1)} ${big}` })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'SYSTEM_RESOURCES' });
    const total = response.sections.reduce((sum, section) => sum + Buffer.byteLength(section.output, 'utf8'), 0);
    expect(total).toBeLessThanOrEqual(SSH_READONLY_OUTPUT_LIMITS.maxTotalBytes + 64);
    expect(response.sections.every((section) => section.truncated)).toBe(true);
  });

  it('limita leituras SSH simultaneas (429 SSH_READ_BUSY) e libera a vaga ao terminar', async () => {
    const { repository } = makeRepo(host());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const fake = makeClient({
      execute: async () => {
        started += 1;
        await gate;
        return [result({ stdout: '' }), result({ stdout: 'ok' })];
      },
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const first = service.read('host-1', { operation: 'VERSION' });
    const second = service.read('host-1', { operation: 'VERSION' });
    await vi.waitFor(() => expect(started).toBe(SSH_READONLY_CONCURRENCY_LIMIT));
    const third = await expectReadonlyError(service.read('host-1', { operation: 'VERSION' }));
    expect(third.status).toBe(429);
    expect(third.code).toBe('SSH_READ_BUSY');
    release();
    await Promise.all([first, second]);
    const again = await service.read('host-1', { operation: 'VERSION' });
    expect(again.sections[0]!.ok).toBe(true);
  });
});

describe('SshReadonlyService — compatibilidade por familia/firmware (homologacao 2026-12-21)', () => {
  it('S6750 (V600): ARP_TABLE e OPTICAL_TRANSCEIVERS retornam 422 OPERATION_NOT_SUPPORTED_FOR_PLATFORM sem abrir SSH', async () => {
    const { repository, getDecryptedSshCredentials } = makeRepo(host({ model: 'S6750' }));
    const fake = makeClient();
    const service = new SshReadonlyService(repository, fake.factory);
    for (const operation of ['ARP_TABLE', 'OPTICAL_TRANSCEIVERS'] as const) {
      const error = await expectReadonlyError(service.read('host-1', { operation }));
      expect(error.status).toBe(422);
      expect(error.code).toBe('OPERATION_NOT_SUPPORTED_FOR_PLATFORM');
    }
    expect(getDecryptedSshCredentials).not.toHaveBeenCalled();
    expect(fake.factory).not.toHaveBeenCalled();
  });

  it('S6750 (V600): SYSTEM_RESOURCES executa somente display cpu-usage', async () => {
    const { repository } = makeRepo(host({ model: 'S6750-H' }));
    const fake = makeClient({
      execute: async (_h, commands) => [result({ stdout: '' }), result({ stdout: `CPU ${commands.at(-1)}` })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'SYSTEM_RESOURCES' });
    expect(response.sections.map((section) => section.name)).toEqual(['cpu']);
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.1', ['screen-length 0 temporary', 'display cpu-usage']);
  });

  it('NE8000 (V800): OPTICAL_TRANSCEIVERS retorna 422 de plataforma; ARP_TABLE usa display arp all', async () => {
    const { repository } = makeRepo(host({ model: 'NE8000 F1A', hostname: 'NE8-IXBR' }));
    const fake = makeClient({
      execute: async (_h, commands) => [result({ stdout: '' }), result({ stdout: commands.at(-1) === 'display arp all' ? 'IP ADDRESS MAC' : '' })],
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const optical = await expectReadonlyError(service.read('host-1', { operation: 'OPTICAL_TRANSCEIVERS' }));
    expect(optical.status).toBe(422);
    expect(optical.code).toBe('OPERATION_NOT_SUPPORTED_FOR_PLATFORM');
    const arp = await service.read('host-1', { operation: 'ARP_TABLE' });
    expect(arp.sections[0]).toMatchObject({ name: 'arp', ok: true });
    expect(fake.execute).toHaveBeenCalledWith('10.0.0.1', ['screen-length 0 temporary', 'display arp all']);
  });

  it('S6730 (V200): mantem ARP_TABLE e OPTICAL_TRANSCEIVERS com interface', async () => {
    const { repository } = makeRepo(host({ model: 'S6730-H24X6C' }));
    const fake = makeClient({
      execute: async (_h, commands) => [result({ stdout: '' }), result({ stdout: commands.at(-1) ?? '' })],
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const arp = await service.read('host-1', { operation: 'ARP_TABLE' });
    expect(arp.sections[0]).toMatchObject({ name: 'arp', ok: true });
    expect(fake.execute).toHaveBeenLastCalledWith('10.0.0.1', ['screen-length 0 temporary', 'display arp all']);
    const optical = await service.read('host-1', { operation: 'OPTICAL_TRANSCEIVERS', params: { interfaceName: '100GE0/0/2' } });
    expect(optical.sections[0]).toMatchObject({ name: 'optical', ok: true });
    expect(fake.execute).toHaveBeenLastCalledWith('10.0.0.1', ['screen-length 0 temporary', 'display transceiver diagnosis interface 100GE0/0/2']);
  });

  it('RouterOS: "bad command name mpls" vira erro explicito de funcionalidade ausente', async () => {
    const { repository } = makeRepo(host({ vendor: 'Mikrotik', model: 'CCR 1036', hostname: 'CCR 1036 - SERVIDOR' }));
    const fake = makeClient({ executeExec: async () => result({ stdout: 'bad command name mpls (line 1 column 7)\n' }) });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-1', { operation: 'MPLS_LDP' });
    expect(response.sections[0]).toMatchObject({ name: 'ldp_neighbor', ok: false });
    expect(response.sections[0]!.error).toContain('MPLS nao suportado neste RouterOS');
  });
});

describe('SshReadonlyService — orcamento total e sinal de cancelamento', () => {
  afterEach(() => {
    getSharedSshHostGate().reset();
  });

  it('SSH_READONLY_TOTAL_BUDGET_MS fica entre o timeout do MCP e o teto de 90 s', () => {
    expect(SSH_READONLY_TOTAL_BUDGET_MS).toBe(85_000);
    expect(SSH_READONLY_TOTAL_BUDGET_MS).toBeGreaterThan(60_000);
    expect(SSH_READONLY_TOTAL_BUDGET_MS).toBeLessThan(90_000);
  });

  it('leitura bem-sucedida passa um AbortSignal nao abortado ao clientFactory', async () => {
    const { repository } = makeRepo(host({ id: 'host-signal' }));
    const fake = makeClient({ execute: async () => [result({ stdout: '' }), result({ stdout: 'Huawei Versatile Routing Platform Software\n' })] });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-signal', { operation: 'VERSION' });
    expect(response.sections[0]!.ok).toBe(true);
    const signal = fake.configs[0]!.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
  });

  it('timeoutMs do cliente e limitado pelo orcamento restante (nao espera 20 s se restam 5 s)', async () => {
    const { repository } = makeRepo(host({ id: 'host-shrink' }));
    const fake = makeClient();
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1_000_000); // startedAt
    nowSpy.mockReturnValue(1_080_000); // 80 s depois: restam 5 s
    try {
      await new SshReadonlyService(repository, fake.factory).read('host-shrink', { operation: 'VERSION' });
    } finally {
      nowSpy.mockRestore();
    }
    expect(fake.configs[0]!.timeoutMs).toBe(5_000);
    expect(fake.configs[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('orcamento esgotado entre secoes: secao seguinte fica NOT_EXECUTED e budgetExhausted=true (nunca completa)', async () => {
    const { repository, updateSourceHealth } = makeRepo(host({ id: 'host-budget', model: 'S6730' }));
    let clock = 1_000_000;
    const fake = makeClient({
      execute: async (_h, commands) => {
        // 82 s consumidos na primeira secao: restam 3 s (< minimo de 5 s para iniciar a proxima).
        clock += 82_000;
        return [result({ stdout: '' }), result({ stdout: `ok ${commands.at(-1)}` })];
      },
    });
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let response;
    try {
      response = await new SshReadonlyService(repository, fake.factory).read('host-budget', { operation: 'MPLS_LDP' });
    } finally {
      nowSpy.mockRestore();
    }
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect(response.sections).toHaveLength(2);
    expect(response.sections[0]).toMatchObject({ name: 'ldp_peer', status: 'COMPLETE' });
    expect(response.sections[1]).toMatchObject({ name: 'ldp_session', ok: false, status: 'NOT_EXECUTED' });
    expect(response.sections[1]!.note).toContain('Orcamento total de 85 s esgotado');
    expect(response.budgetExhausted).toBe(true);
    expect(response.budgetNote).toContain('NAO e completo');
    expect(updateSourceHealth).toHaveBeenCalledWith('host-budget', expect.objectContaining({ state: 'CONNECTED' }));
  });

  it('SSH_READ_BUSY nao e registrado como falha de saude da fonte SSH (estado de execucao, nao indisponibilidade)', async () => {
    const { repository, updateSourceHealth } = makeRepo(host({ id: 'host-busy-health', vendor: 'Juniper', model: 'MX204', deviceType: 'router' }));
    const { SshHostBusyError } = await import('./ssh-host-gate');
    const fake = makeClient({
      execute: async () => {
        throw new SshHostBusyError('host-busy-health');
      },
    });
    const error = await expectReadonlyError(new SshReadonlyService(repository, fake.factory).read('host-busy-health', { operation: 'VERSION' }));
    expect(error.status).toBe(429);
    expect(error.code).toBe('SSH_READ_BUSY');
    expect(updateSourceHealth).not.toHaveBeenCalled();
  });
});

describe('SshReadonlyService — portao por host (Juniper)', () => {
  afterEach(() => {
    getSharedSshHostGate().reset();
  });

  it('Juniper MX204: segunda leitura simultanea no mesmo host -> 429 SSH_READ_BUSY sem abrir nova sessao', async () => {
    const device = host({ id: 'mx-gate', vendor: 'Juniper', model: 'MX204', deviceType: 'router' });
    const { repository } = makeRepo(device);
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const fake = makeClient({
      execute: async () => {
        started += 1;
        await deferred;
        return [result({ stdout: 'Hostname: VTA-MX204-BGP-01\n' })];
      },
    });
    const service = new SshReadonlyService(repository, fake.factory);

    const first = service.read('mx-gate', { operation: 'VERSION' });
    await vi.waitFor(() => expect(started).toBe(1));
    const busy = await expectReadonlyError(service.read('mx-gate', { operation: 'VERSION' }));
    expect(busy.status).toBe(429);
    expect(busy.code).toBe('SSH_READ_BUSY');
    expect(fake.factory).toHaveBeenCalledTimes(1);
    expect(started).toBe(1);

    release();
    const firstResponse = await first;
    expect(firstResponse.sections[0]!).toMatchObject({ name: 'version', ok: true });

    const third = await service.read('mx-gate', { operation: 'VERSION' });
    expect(third.sections[0]!.ok).toBe(true);
  });

  it('Huawei S6730: duas leituras simultaneas no mesmo host iniciam (sem portao por host)', async () => {
    const device = host({ id: 'host-1', vendor: 'Huawei', model: 'S6730' });
    const { repository } = makeRepo(device);
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const fake = makeClient({
      execute: async () => {
        started += 1;
        await deferred;
        return [result({ stdout: '' }), result({ stdout: 'Huawei Versatile Routing Platform Software\n' })];
      },
    });
    const service = new SshReadonlyService(repository, fake.factory);

    const first = service.read('host-1', { operation: 'VERSION' });
    const second = service.read('host-1', { operation: 'VERSION' });
    await vi.waitFor(() => expect(started).toBe(2));
    expect(fake.execute).toHaveBeenCalledTimes(2);
    release();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    expect(firstResponse.sections[0]!.ok).toBe(true);
    expect(secondResponse.sections[0]!.ok).toBe(true);
  });

  it('timeout de transporte libera a vaga do portao (activeFor volta a 0)', async () => {
    const device = host({ id: 'mx-timeout', vendor: 'Juniper', model: 'MX204', deviceType: 'router' });
    const { repository } = makeRepo(device);
    const fake = makeClient({
      execute: async () => {
        throw new Error('SSH operation timeout');
      },
    });
    const service = new SshReadonlyService(repository, fake.factory);
    const error = await expectReadonlyError(service.read('mx-timeout', { operation: 'VERSION' }));
    expect(error.status).toBe(502);
    expect(error.code).toBe('SSH_TIMEOUT');
    expect(getSharedSshHostGate().activeFor('mx-timeout')).toBe(0);
  });
});

describe('SshReadonlyService — ROUTING_TABLE Juniper MX204 e status de secao', () => {
  afterEach(() => {
    getSharedSshHostGate().reset();
  });

  const mxHost = (overrides: Partial<HostRecord> = {}) =>
    host({
      id: 'mx-route',
      vendor: 'Juniper',
      model: 'MX204',
      deviceType: 'router',
      ssh: { host: '10.0.0.2', port: 22, username: 'op', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: 'cli' },
      ...overrides,
    });

  it('MX204 ROUTING_TABLE sem params: show route summary marcado PARTIAL com nota', async () => {
    const { repository } = makeRepo(mxHost());
    const fake = makeClient({
      execute: async () => [result({ stdout: 'inet.0: 1102739 destinations, 4808922 routes\n' })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('mx-route', { operation: 'ROUTING_TABLE' });
    expect(response.sections[0]).toMatchObject({
      name: 'routing_table',
      partial: true,
      status: 'PARTIAL',
      truncated: false,
    });
    expect(response.sections[0]!.note).toContain('prefix');
    expect(fake.execute).toHaveBeenLastCalledWith('10.0.0.2', ['show route summary | no-more']);
  });

  it('MX204 ROUTING_TABLE com prefix: comando especifico e status COMPLETE', async () => {
    const { repository } = makeRepo(mxHost());
    const fake = makeClient({
      execute: async () => [result({ stdout: '10.200.200.228/30 *[BGP/170] 00:12:34, MED 100\n' })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('mx-route', {
      operation: 'ROUTING_TABLE',
      params: { prefix: '10.200.200.228/30' },
    });
    expect(fake.execute).toHaveBeenLastCalledWith('10.0.0.2', ['show route 10.200.200.228/30 | no-more']);
    expect(response.sections[0]!.status).toBe('COMPLETE');
    expect(response.sections[0]!.partial).toBeUndefined();
  });

  it('saida Huawei grande (50_000 chars) tem status TRUNCATED', async () => {
    const { repository } = makeRepo(host({ id: 'host-trunc', model: 'S6730' }));
    const big = 'x'.repeat(50_000);
    const fake = makeClient({
      execute: async () => [result({ stdout: '' }), result({ stdout: big })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('host-trunc', { operation: 'VERSION' });
    expect(response.sections[0]).toMatchObject({ name: 'version', ok: true, status: 'TRUNCATED', truncated: true });
  });

  it('erro de CLI Junos ("error:") tem status ERROR e ok=false', async () => {
    const { repository } = makeRepo(mxHost({ id: 'mx-err' }));
    const fake = makeClient({
      execute: async () => [result({ stdout: 'error: syntax error, expecting <command>\n' })],
    });
    const response = await new SshReadonlyService(repository, fake.factory).read('mx-err', { operation: 'ARP_TABLE' });
    expect(response.sections[0]).toMatchObject({ name: 'arp', ok: false, status: 'ERROR' });
  });
});
