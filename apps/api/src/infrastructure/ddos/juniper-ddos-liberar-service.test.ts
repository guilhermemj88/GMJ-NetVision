import { describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { makeHost } from '../../test-fixtures';
import {
  DDOS_LIBERAR_PIPE_OUTPUT,
  OPERATOR_ROWS,
  REVIEWED_SHA,
  checksumOutput,
} from './juniper-ddos-liberar.fixtures';
import { DEFAULT_DDOS_LIBERAR_SCRIPT_PATH } from './juniper-ddos-liberar-parser';
import {
  JuniperDdosLiberarBlockedError,
  JuniperDdosLiberarCooldownError,
  JuniperDdosLiberarService,
  loadJuniperDdosLiberarConfig,
  loadJuniperDdosLiberarConfigSafe,
  type JuniperDdosLiberarConfig,
  type JuniperDdosLiberarHosts,
} from './juniper-ddos-liberar-service';
import { JunosExecError, type JunosExecResult, type JunosExecSessionFactory } from './junos-exec-session';

const PASSWORD = 'segredo-de-teste-123';

function mx204(overrides: Partial<HostRecord> = {}): HostRecord {
  return makeHost({
    id: 'host-mx204',
    hostname: 'BHE-VTA-MX204-BGP-01',
    vendor: 'Juniper',
    model: 'MX204',
    sshEnabled: true,
    ssh: { host: '192.0.2.204', port: 22, username: 'netvision', credentialConfigured: true, authenticationType: 'PASSWORD' },
    ...overrides,
  });
}

function config(overrides: Partial<JuniperDdosLiberarConfig> = {}): JuniperDdosLiberarConfig {
  return {
    enabled: true,
    deviceId: 'host-mx204',
    reviewedScriptSha256: REVIEWED_SHA,
    scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
    hostKeySha256: null,
    cooldownMs: 30_000,
    evidenceBytes: 64 * 1024,
    ...overrides,
  };
}

function hosts(device: HostRecord | null = mx204(), password: string | null = PASSWORD): JuniperDdosLiberarHosts {
  return {
    getHost: vi.fn().mockResolvedValue(device),
    getDecryptedSshCredentials: vi.fn().mockResolvedValue(password ? { username: 'netvision', password } : null),
  } as unknown as JuniperDdosLiberarHosts;
}

/** Sessão falsa: registra os comandos e responde por roteiro. */
function fakeSession(responder: (command: string) => Partial<JunosExecResult> | Error) {
  const commands: string[] = [];
  const targets: unknown[] = [];
  const session: JunosExecSessionFactory = async (target, work) => {
    targets.push(target);
    return work(async (command) => {
      commands.push(command);
      const response = responder(command);
      if (response instanceof Error) throw response;
      return { command, stdout: '', stderr: '', exitCode: 0, ...response };
    });
  };
  return { session, commands, targets };
}

const happy = (command: string) =>
  command.startsWith('file checksum')
    ? { stdout: checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_SHA) }
    : { stdout: DDOS_LIBERAR_PIPE_OUTPUT };

describe('ddos_liberar: bloqueado por padrão', () => {
  it('ENV vazio: desligado, sem hash revisado e sem equipamento — nenhuma sessão é aberta', async () => {
    const cfg = loadJuniperDdosLiberarConfig({});
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({ config: cfg, hosts: hosts(), session: fake.session });
    const status = await service.status();
    expect(status.state).toBe('BLOCKED');
    expect(status.blockedReasons).toEqual(['DISABLED', 'SCRIPT_NOT_REVIEWED', 'DEVICE_NOT_CONFIGURED']);
    await expect(service.refresh({ username: 'op' })).rejects.toBeInstanceOf(JuniperDdosLiberarBlockedError);
    expect(fake.commands).toEqual([]);
  });

  it('ligado mas sem o SHA-256 da versão revisada: continua bloqueado', async () => {
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({
      config: config({ reviewedScriptSha256: null }),
      hosts: hosts(),
      session: fake.session,
    });
    await expect(service.refresh({ username: 'op' })).rejects.toMatchObject({ reasons: ['SCRIPT_NOT_REVIEWED'] });
    expect(fake.commands).toEqual([]);
  });

  it('ENV malformada: a versão tolerante não derruba a API e bloqueia com CONFIG_INVALID', () => {
    expect(() => loadJuniperDdosLiberarConfig({ DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: 'xyz' })).toThrow();
    const cfg = loadJuniperDdosLiberarConfigSafe({
      DDOS_JUNIPER_LIBERAR_ENABLED: 'true',
      DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: 'xyz',
    });
    expect(cfg.enabled).toBe(false);
    expect(cfg.configError).toBeTruthy();
  });

  it.each([
    [{ DDOS_JUNIPER_LIBERAR_SCRIPT_PATH: '/tmp/ddos_liberar.py' }],
    [{ DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256: 'md5:aa' }],
    [{ DDOS_JUNIPER_LIBERAR_DEVICE_ID: 'x y' }],
    [{ DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS: '1' }],
  ])('ENV inválida é recusada: %j', (env) => {
    expect(() => loadJuniperDdosLiberarConfig(env)).toThrow();
  });

  it('só `true` exato liga', () => {
    for (const value of ['1', 'TRUE', 'yes', ' true']) {
      expect(loadJuniperDdosLiberarConfig({ DDOS_JUNIPER_LIBERAR_ENABLED: value }).enabled).toBe(false);
    }
  });
});

describe('ddos_liberar: coleta manual', () => {
  it('confere o hash do script ANTES e depois envia somente `op ddos_liberar.py`', async () => {
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    expect((await service.status()).state).toBe('NEVER_COLLECTED');
    const status = await service.refresh({ username: 'operador1' });
    expect(fake.commands).toEqual([
      'file checksum sha-256 /var/db/scripts/op/ddos_liberar.py',
      'op ddos_liberar.py',
    ]);
    expect(status.state).toBe('OK');
    expect(status.device).toEqual({ id: 'host-mx204', hostname: 'BHE-VTA-MX204-BGP-01' });
    expect(status.lastSuccess?.parse.rows).toEqual(OPERATOR_ROWS);
    expect(status.lastSuccess?.rawOutput).toBe(DDOS_LIBERAR_PIPE_OUTPUT);
    expect(status.lastSuccess?.scriptSha256).toBe(REVIEWED_SHA);
    expect(status.lastSuccess?.requestedBy).toBe('operador1');
    expect(status.lastSuccess?.command).toBe('op ddos_liberar.py');
    expect(status.lastAttemptAt).toBeTruthy();
  });

  it('script diferente do revisado: NÃO executa o script (SCRIPT_CHANGED)', async () => {
    const fake = fakeSession((command) =>
      command.startsWith('file checksum')
        ? { stdout: checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, 'b'.repeat(64)) }
        : { stdout: DDOS_LIBERAR_PIPE_OUTPUT },
    );
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(fake.commands).toEqual(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py']);
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure?.code).toBe('SCRIPT_CHANGED');
  });

  it('hash ilegível (arquivo ausente/erro): NÃO executa o script', async () => {
    const fake = fakeSession(() => ({ stdout: 'error: could not resolve file: /var/db/scripts/op/ddos_liberar.py\n' }));
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(fake.commands).toHaveLength(1);
    expect(status.lastFailure?.code).toBe('SCRIPT_CHECKSUM_UNAVAILABLE');
    expect(status.lastFailure?.rawOutput).toContain('could not resolve file');
  });

  it('equipamento indisponível: FAILED com SSH_UNAVAILABLE e sem lastSuccess', async () => {
    const fake = fakeSession(() => new JunosExecError('SSH_UNAVAILABLE', 'connect ETIMEDOUT'));
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure).toMatchObject({ code: 'SSH_UNAVAILABLE' });
    expect(status.lastFailure?.message).toContain('indisponível');
    expect(status.lastSuccess).toBeNull();
  });

  it('falha depois de um sucesso: estado FAILED, mas o último resultado bom continua visível', async () => {
    let now = 1_000_000;
    let fail = false;
    const fake = fakeSession((command) => (fail ? new JunosExecError('TIMEOUT', 'Tempo esgotado') : happy(command)));
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session, now: () => now });
    await service.refresh({ username: 'op' });
    now += 31_000;
    fail = true;
    const status = await service.refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure?.code).toBe('TIMEOUT');
    expect(status.lastSuccess?.parse.rows).toEqual(OPERATOR_ROWS);
  });

  it('erro do script: COMMAND_ERROR com a saída original como evidência', async () => {
    const fake = fakeSession((command) =>
      command.startsWith('file checksum') ? happy(command) : { stdout: 'error: invalid command: ddos_liberar.py\n' },
    );
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(status.lastFailure).toMatchObject({ code: 'COMMAND_ERROR' });
    expect(status.lastFailure?.rawOutput).toContain('invalid command');
  });

  it('saída sem cabeçalho: OUTPUT_UNRECOGNIZED (nada é inferido), saída original preservada', async () => {
    const fake = fakeSession((command) => (command.startsWith('file checksum') ? happy(command) : { stdout: 'formato novo\n' }));
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(status.lastFailure).toMatchObject({ code: 'OUTPUT_UNRECOGNIZED', rawOutput: 'formato novo\n' });
  });

  it('a senha nunca aparece na evidência', async () => {
    const fake = fakeSession((command) =>
      command.startsWith('file checksum') ? happy(command) : { stdout: `${DDOS_LIBERAR_PIPE_OUTPUT}eco ${PASSWORD}\n` },
    );
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(JSON.stringify(status)).not.toContain(PASSWORD);
    expect(status.lastSuccess?.rawOutput).toContain('[REMOVIDO]');
  });

  it('evidência grande é truncada e sinalizada', async () => {
    const big = `${DDOS_LIBERAR_PIPE_OUTPUT}${'x'.repeat(100)}\n`;
    const fake = fakeSession((command) => (command.startsWith('file checksum') ? happy(command) : { stdout: big }));
    const service = new JuniperDdosLiberarService({
      config: config({ evidenceBytes: 64 }),
      hosts: hosts(),
      session: fake.session,
    });
    const status = await service.refresh({ username: 'op' });
    expect(status.lastSuccess?.rawOutputTruncated).toBe(true);
    expect(status.lastSuccess?.rawOutput.length).toBe(64);
    // O parse usa a saída completa; só a evidência exibida é limitada.
    expect(status.lastSuccess?.parse.rows).toEqual(OPERATOR_ROWS);
  });

  it.each([
    ['inexistente', null, 'DEVICE_NOT_FOUND'],
    ['não-Juniper', mx204({ vendor: 'Huawei', model: 'NE8000' }), 'DEVICE_NOT_JUNIPER'],
    ['sem vendor', mx204({ vendor: '' }), 'DEVICE_NOT_JUNIPER'],
    ['SSH desligado', mx204({ sshEnabled: false }), 'SSH_NOT_CONFIGURED'],
    [
      'com comando de contexto',
      mx204({
        ssh: { host: '192.0.2.204', port: 22, username: 'n', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: 'x' },
      }),
      'SSH_NOT_CONFIGURED',
    ],
  ] as const)('equipamento %s: falha fechada sem abrir sessão (%s)', async (_name, device, code) => {
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(device as HostRecord | null), session: fake.session });
    const status = await service.refresh({ username: 'op' });
    expect(status.lastFailure?.code).toBe(code);
    expect(fake.targets).toEqual([]);
  });

  it('sem credencial: CREDENTIAL_MISSING sem abrir sessão', async () => {
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(mx204(), null), session: fake.session });
    expect((await service.refresh({ username: 'op' })).lastFailure?.code).toBe('CREDENTIAL_MISSING');
    expect(fake.targets).toEqual([]);
  });

  it('pedidos simultâneos compartilham UMA coleta; intervalo mínimo entre coletas', async () => {
    let now = 5_000_000;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sessions = 0;
    const session: JunosExecSessionFactory = async (_target, work) => {
      sessions++;
      await gate;
      return work(async (command) => ({ command, stdout: happy(command).stdout, stderr: '', exitCode: 0 }));
    };
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session, now: () => now });
    const first = service.refresh({ username: 'a' });
    const second = service.refresh({ username: 'b' });
    await vi.waitFor(() => expect(sessions).toBe(1));
    expect((await service.status()).running).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(sessions).toBe(1);

    now += 10_000;
    await expect(service.refresh({ username: 'a' })).rejects.toBeInstanceOf(JuniperDdosLiberarCooldownError);
    expect((await service.status()).cooldownRemainingSeconds).toBe(20);
    now += 20_000;
    await service.refresh({ username: 'a' });
    expect(sessions).toBe(2);
  });

  it('status() nunca abre sessão', async () => {
    const fake = fakeSession(happy);
    const service = new JuniperDdosLiberarService({ config: config(), hosts: hosts(), session: fake.session });
    for (let index = 0; index < 5; index++) await service.status();
    expect(fake.targets).toEqual([]);
  });

  it('pin de chave do host é repassado à sessão', async () => {
    const fake = fakeSession(happy);
    const pin = `SHA256:${'A'.repeat(43)}`;
    const service = new JuniperDdosLiberarService({ config: config({ hostKeySha256: pin }), hosts: hosts(), session: fake.session });
    await service.refresh({ username: 'op' });
    expect(fake.targets[0]).toMatchObject({ host: '192.0.2.204', port: 22, username: 'netvision', hostKeySha256: pin });
    expect((await service.status()).hostKeyPinned).toBe(true);
  });
});
