import { describe, expect, it, vi } from 'vitest';
import {
  DDOS_LIBERAR_REAL_OUTPUT,
  DDOS_LIBERAR_REAL_ROWS,
  REVIEWED_SHA,
  checksumOutput,
} from './juniper-ddos-liberar.fixtures';
import { DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256 } from './juniper-ddos-liberar-parser';
import {
  JuniperDdosLiberarBlockedError,
  JuniperDdosLiberarCooldownError,
  JuniperDdosLiberarService,
  diffDdosLiberarRows,
  loadJuniperDdosLiberarConfig,
  loadJuniperDdosLiberarConfigSafe,
  type JuniperDdosLiberarConfig,
} from './juniper-ddos-liberar-service';
import { JunosExecError, type JunosExecResult, type JunosExecSessionFactory, type JunosExecTarget } from './junos-exec-session';
import { PrivateKeyFileError } from './ssh-private-key-file';

const KEY_PATH = '/etc/netvision/keys/mx204-ddos/id_ed25519';
const HOST_KEY = `SHA256:${'A'.repeat(43)}`;

/** ENV completa, como ficará no drop-in (sem nenhum segredo: só caminho e impressões digitais). */
const FULL_ENV = {
  DDOS_JUNIPER_LIBERAR_ENABLED: 'true',
  DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256,
  DDOS_JUNIPER_LIBERAR_SSH_HOST: '45.168.203.250',
  DDOS_JUNIPER_LIBERAR_SSH_PORT: '2222',
  DDOS_JUNIPER_LIBERAR_SSH_USERNAME: 'guilherme',
  DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH: KEY_PATH,
  DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256: 'SHA256:j/Wt/UTm9xujIUPP//bPpRiB1FFrFp8J3aj56Rz7NZs',
};

function config(overrides: Partial<JuniperDdosLiberarConfig> = {}): JuniperDdosLiberarConfig {
  return {
    enabled: true,
    deviceLabel: 'BHE-VTA-MX204-BGP-01',
    sshHost: '192.0.2.204',
    sshPort: 2222,
    sshUsername: 'netvision',
    privateKeyPath: KEY_PATH,
    reviewedScriptSha256: REVIEWED_SHA,
    scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
    hostKeySha256: HOST_KEY,
    cooldownMs: 30_000,
    evidenceBytes: 64 * 1024,
    ...overrides,
  };
}

/** Sessão falsa: registra alvos e comandos e responde por roteiro. */
function fakeSession(responder: (command: string) => Partial<JunosExecResult> | Error) {
  const commands: string[] = [];
  const targets: JunosExecTarget[] = [];
  const keysSeen: string[] = [];
  const session: JunosExecSessionFactory = async (target, work) => {
    targets.push(target);
    keysSeen.push(target.privateKey.toString('utf8'));
    return work(async (command) => {
      commands.push(command);
      const response = responder(command);
      if (response instanceof Error) throw response;
      return { command, stdout: '', stderr: '', exitCode: 0, ...response };
    });
  };
  return { session, commands, targets, keysSeen };
}

const happy = (command: string) =>
  command.startsWith('file checksum')
    ? { stdout: checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_SHA) }
    : { stdout: DDOS_LIBERAR_REAL_OUTPUT };

const keyReader = () => vi.fn(async (_path: string) => Buffer.from('CHAVE-DE-TESTE'));

function service(
  fake: ReturnType<typeof fakeSession>,
  overrides: Partial<ConstructorParameters<typeof JuniperDdosLiberarService>[0]> = {},
) {
  return new JuniperDdosLiberarService({ config: config(), session: fake.session, readPrivateKey: keyReader(), ...overrides });
}

describe('ddos_liberar: configuração e bloqueio por padrão', () => {
  it('ENV vazia: tudo bloqueado e nenhuma sessão/leitura de chave', async () => {
    const fake = fakeSession(happy);
    const read = keyReader();
    const svc = new JuniperDdosLiberarService({ config: loadJuniperDdosLiberarConfig({}), session: fake.session, readPrivateKey: read });
    const status = await svc.status();
    expect(status.state).toBe('BLOCKED');
    expect(status.blockedReasons).toEqual([
      'DISABLED',
      'SCRIPT_NOT_REVIEWED',
      'TARGET_NOT_CONFIGURED',
      'PRIVATE_KEY_NOT_CONFIGURED',
      'HOST_KEY_NOT_PINNED',
    ]);
    await expect(svc.refresh({ username: 'op' })).rejects.toBeInstanceOf(JuniperDdosLiberarBlockedError);
    expect(fake.targets).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('ENV completa: porta 2222 por padrão, usuário e caminho da chave, sem inventário', () => {
    const cfg = loadJuniperDdosLiberarConfig({ ...FULL_ENV, DDOS_JUNIPER_LIBERAR_SSH_PORT: undefined });
    expect(cfg).toMatchObject({
      enabled: true,
      sshHost: '45.168.203.250',
      sshPort: 2222,
      sshUsername: 'guilherme',
      privateKeyPath: KEY_PATH,
      reviewedScriptSha256: REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256,
    });
    expect(cfg.configError).toBeUndefined();
  });

  it.each([
    ['sem host key fixada', { DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256: undefined }, 'HOST_KEY_NOT_PINNED'],
    ['sem caminho da chave', { DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH: undefined }, 'PRIVATE_KEY_NOT_CONFIGURED'],
    ['sem host', { DDOS_JUNIPER_LIBERAR_SSH_HOST: undefined }, 'TARGET_NOT_CONFIGURED'],
    ['sem usuário', { DDOS_JUNIPER_LIBERAR_SSH_USERNAME: undefined }, 'TARGET_NOT_CONFIGURED'],
    ['sem hash revisado', { DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: undefined }, 'SCRIPT_NOT_REVIEWED'],
  ])('%s: bloqueado (%s)', async (_name, env, reason) => {
    const fake = fakeSession(happy);
    const svc = new JuniperDdosLiberarService({
      config: loadJuniperDdosLiberarConfig({ ...FULL_ENV, ...env }),
      session: fake.session,
      readPrivateKey: keyReader(),
    });
    await expect(svc.refresh({ username: 'op' })).rejects.toMatchObject({ reasons: [reason] });
    expect(fake.targets).toEqual([]);
  });

  it.each([
    ['hash diferente do revisado no código', { DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: 'b'.repeat(64) }],
    ['hash malformado', { DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256: 'xyz' }],
    ['host key em outro formato', { DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256: 'md5:aa' }],
    ['caminho da chave relativo', { DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH: 'keys/id_ed25519' }],
    [
      'CONTEÚDO da chave no lugar do caminho',
      { DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH: '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA' },
    ],
    ['usuário root', { DDOS_JUNIPER_LIBERAR_SSH_USERNAME: 'root' }],
    ['usuário com espaço', { DDOS_JUNIPER_LIBERAR_SSH_USERNAME: 'a b' }],
    ['host com comando', { DDOS_JUNIPER_LIBERAR_SSH_HOST: '1.2.3.4;ls' }],
    ['porta inválida', { DDOS_JUNIPER_LIBERAR_SSH_PORT: '70000' }],
    ['caminho do script fora da allowlist', { DDOS_JUNIPER_LIBERAR_SCRIPT_PATH: '/tmp/ddos_liberar.py' }],
    ['intervalo mínimo curto demais', { DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS: '1' }],
  ])('ENV inválida (%s): recusada; a versão tolerante bloqueia com CONFIG_INVALID', (_name, env) => {
    expect(() => loadJuniperDdosLiberarConfig({ ...FULL_ENV, ...env })).toThrow();
    const safe = loadJuniperDdosLiberarConfigSafe({ ...FULL_ENV, ...env });
    expect(safe.enabled).toBe(false);
    expect(safe.configError).toBeTruthy();
    // A mensagem de erro nunca repete o valor recebido (que poderia ser a chave colada).
    expect(safe.configError).not.toContain('BEGIN');
  });

  it('só `true` exato liga', () => {
    for (const value of ['1', 'TRUE', 'yes', ' true']) {
      expect(loadJuniperDdosLiberarConfig({ ...FULL_ENV, DDOS_JUNIPER_LIBERAR_ENABLED: value }).enabled).toBe(false);
    }
  });

  it('variável antiga DDOS_JUNIPER_LIBERAR_DEVICE_ID não altera o destino', () => {
    const cfg = loadJuniperDdosLiberarConfig({ ...FULL_ENV, DDOS_JUNIPER_LIBERAR_DEVICE_ID: 'host-x' });
    expect(cfg.sshHost).toBe('45.168.203.250');
    expect(cfg.sshPort).toBe(2222);
  });
});

describe('ddos_liberar: coleta manual por chave', () => {
  it('lê a chave, usa o destino da ENV, confere o hash e só então envia `op ddos_liberar.py`', async () => {
    const fake = fakeSession(happy);
    const read = keyReader();
    const svc = service(fake, { readPrivateKey: read });
    expect((await svc.status()).state).toBe('NEVER_COLLECTED');
    const status = await svc.refresh({ username: 'operador1' });
    expect(read).toHaveBeenCalledWith(KEY_PATH);
    expect(fake.targets).toHaveLength(1);
    expect(fake.targets[0]).toMatchObject({ host: '192.0.2.204', port: 2222, username: 'netvision', hostKeySha256: HOST_KEY });
    expect(Object.keys(fake.targets[0]!).sort()).toEqual(['host', 'hostKeySha256', 'port', 'privateKey', 'username']);
    expect(fake.keysSeen).toEqual(['CHAVE-DE-TESTE']);
    expect(fake.commands).toEqual(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py', 'op ddos_liberar.py']);
    expect(status.state).toBe('OK');
    expect(status.authentication).toBe('PUBLICKEY');
    expect(status.device).toEqual({ label: 'BHE-VTA-MX204-BGP-01', host: '192.0.2.204', port: 2222, username: 'netvision' });
    expect(status.lastSuccess?.parse.rows).toEqual(DDOS_LIBERAR_REAL_ROWS);
    expect(status.lastSuccess?.rawOutput).toBe(DDOS_LIBERAR_REAL_OUTPUT);
    expect(status.lastSuccess?.scriptSha256).toBe(REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256);
    expect(status.lastSuccess?.requestedBy).toBe('operador1');
  });

  it('a chave é apagada da memória ao fim da sessão (sucesso ou falha)', async () => {
    const buffers: Buffer[] = [];
    const read = vi.fn(async () => {
      const buffer = Buffer.from('CHAVE-DE-TESTE');
      buffers.push(buffer);
      return buffer;
    });
    let now = 1_000;
    let fail = false;
    const fake = fakeSession((command) => (fail ? new JunosExecError('TIMEOUT', 'Tempo esgotado') : happy(command)));
    const svc = service(fake, { readPrivateKey: read, now: () => now });
    await svc.refresh({ username: 'op' });
    now += 31_000;
    fail = true;
    await svc.refresh({ username: 'op' });
    expect(buffers).toHaveLength(2);
    for (const buffer of buffers) expect([...buffer].every((byte) => byte === 0)).toBe(true);
  });

  it.each([
    ['inexistente', new PrivateKeyFileError('Arquivo da chave privada inexistente ou inacessível'), 'inexistente'],
    ['permissão aberta', new PrivateKeyFileError('Permissões abertas demais na chave privada (exige 0600 ou 0400)'), '0600'],
    ['erro inesperado', new Error('EACCES /etc/x conteudo-secreto'), 'indisponível'],
  ])('chave %s: PRIVATE_KEY_UNAVAILABLE sem abrir sessão', async (_name, error, fragment) => {
    const fake = fakeSession(happy);
    const svc = service(fake, { readPrivateKey: vi.fn(async () => Promise.reject(error)) });
    const status = await svc.refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure?.code).toBe('PRIVATE_KEY_UNAVAILABLE');
    expect(status.lastFailure?.message).toContain(fragment);
    expect(JSON.stringify(status)).not.toContain('conteudo-secreto');
    expect(fake.targets).toEqual([]);
  });

  it('equipamento recusou a chave: AUTH_FAILED (sem fallback)', async () => {
    const fake = fakeSession(() => new JunosExecError('AUTH_FAILED', 'O equipamento recusou a chave SSH dedicada'));
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.lastFailure?.code).toBe('AUTH_FAILED');
  });

  it('host key diferente: HOST_KEY_MISMATCH', async () => {
    const fake = fakeSession(() => new JunosExecError('HOST_KEY_MISMATCH', 'Chave SSH do equipamento diferente da fixada'));
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.lastFailure?.code).toBe('HOST_KEY_MISMATCH');
  });

  it('script diferente do revisado: NÃO executa o script (SCRIPT_CHANGED)', async () => {
    const fake = fakeSession((command) =>
      command.startsWith('file checksum')
        ? { stdout: checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, 'b'.repeat(64)) }
        : { stdout: DDOS_LIBERAR_REAL_OUTPUT },
    );
    const status = await service(fake).refresh({ username: 'op' });
    expect(fake.commands).toEqual(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py']);
    expect(status.lastFailure?.code).toBe('SCRIPT_CHANGED');
    expect(status.lastFailure?.rawOutput).toContain(REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256);
  });

  it('hash ilegível (arquivo ausente/erro): NÃO executa o script', async () => {
    const fake = fakeSession(() => ({ stdout: 'error: could not resolve file: /var/db/scripts/op/ddos_liberar.py\n' }));
    const status = await service(fake).refresh({ username: 'op' });
    expect(fake.commands).toHaveLength(1);
    expect(status.lastFailure?.code).toBe('SCRIPT_CHECKSUM_UNAVAILABLE');
    expect(status.lastFailure?.rawOutput).toContain('could not resolve file');
  });

  it('equipamento indisponível: FAILED com SSH_UNAVAILABLE e sem lastSuccess', async () => {
    const fake = fakeSession(() => new JunosExecError('SSH_UNAVAILABLE', 'connect ETIMEDOUT'));
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure?.message).toContain('indisponível');
    expect(status.lastSuccess).toBeNull();
  });

  it('falha depois de um sucesso: estado FAILED, mas o último resultado bom continua visível', async () => {
    let now = 1_000_000;
    let fail = false;
    const fake = fakeSession((command) => (fail ? new JunosExecError('TIMEOUT', 'Tempo esgotado') : happy(command)));
    const svc = service(fake, { now: () => now });
    await svc.refresh({ username: 'op' });
    now += 31_000;
    fail = true;
    const status = await svc.refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.lastFailure?.code).toBe('TIMEOUT');
    expect(status.lastSuccess?.parse.rows).toEqual(DDOS_LIBERAR_REAL_ROWS);
  });

  it('erro do script: COMMAND_ERROR com a saída original como evidência', async () => {
    const fake = fakeSession((command) =>
      command.startsWith('file checksum') ? happy(command) : { stdout: 'error: invalid command: ddos_liberar.py\n' },
    );
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.lastFailure).toMatchObject({ code: 'COMMAND_ERROR' });
    expect(status.lastFailure?.rawOutput).toContain('invalid command');
  });

  it('saída sem cabeçalho: OUTPUT_UNRECOGNIZED (nada é inferido), saída original preservada', async () => {
    const fake = fakeSession((command) => (command.startsWith('file checksum') ? happy(command) : { stdout: 'formato novo\n' }));
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.lastFailure).toMatchObject({ code: 'OUTPUT_UNRECOGNIZED', rawOutput: 'formato novo\n' });
  });

  it('evidência grande é truncada e sinalizada; o parse usa a saída completa', async () => {
    const fake = fakeSession(happy);
    const status = await service(fake, { config: config({ evidenceBytes: 64 }) }).refresh({ username: 'op' });
    expect(status.lastSuccess?.rawOutputTruncated).toBe(true);
    expect(status.lastSuccess?.rawOutput.length).toBe(64);
    expect(status.lastSuccess?.parse.rows).toEqual(DDOS_LIBERAR_REAL_ROWS);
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
    const svc = new JuniperDdosLiberarService({ config: config(), session, readPrivateKey: keyReader(), now: () => now });
    const first = svc.refresh({ username: 'a' });
    const second = svc.refresh({ username: 'b' });
    await vi.waitFor(() => expect(sessions).toBe(1));
    expect((await svc.status()).running).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(sessions).toBe(1);

    now += 10_000;
    await expect(svc.refresh({ username: 'a' })).rejects.toBeInstanceOf(JuniperDdosLiberarCooldownError);
    expect((await svc.status()).cooldownRemainingSeconds).toBe(20);
    now += 20_000;
    await svc.refresh({ username: 'a' });
    expect(sessions).toBe(2);
  });

  it('status() nunca abre sessão nem lê a chave', async () => {
    const fake = fakeSession(happy);
    const read = keyReader();
    const svc = service(fake, { readPrivateKey: read });
    for (let index = 0; index < 5; index++) await svc.status();
    expect(fake.targets).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('ddos_liberar: situação alterada entre coletas', () => {
  const row = (cliente: string, situacao: string, modo = 'desviar', iface = `ae0.${cliente.length}`) => ({
    cliente,
    interface: iface,
    modo,
    situacao,
  });

  it('diff literal: situação, modo, cliente novo e removido', () => {
    const before = [row('CETRO', 'normal'), row('SUPERNET', 'normal'), row('TITAMNET', 'normal', 'observar')];
    const after = [
      row('CETRO', 'DESVIADO (mitigacao)'),
      row('SUPERNET', 'normal'),
      row('TITAMNET', 'normal', 'desviar'),
      row('NOVO', 'normal'),
    ];
    expect(diffDdosLiberarRows(before, after)).toEqual([
      { cliente: 'CETRO', interface: 'ae0.5', kind: 'SITUACAO', from: 'normal', to: 'DESVIADO (mitigacao)' },
      { cliente: 'TITAMNET', interface: 'ae0.8', kind: 'MODO', from: 'observar', to: 'desviar' },
      { cliente: 'NOVO', interface: 'ae0.4', kind: 'ADDED', from: null, to: 'normal' },
    ]);
    expect(diffDdosLiberarRows(after, before)).toContainEqual({
      cliente: 'NOVO',
      interface: 'ae0.4',
      kind: 'REMOVED',
      from: 'normal',
      to: null,
    });
    expect(diffDdosLiberarRows(before, before)).toEqual([]);
  });

  it('status mostra a mudança só a partir da segunda coleta, comparando com a anterior', async () => {
    let now = 9_000_000;
    let output = DDOS_LIBERAR_REAL_OUTPUT;
    const fake = fakeSession((command) => (command.startsWith('file checksum') ? happy(command) : { stdout: output }));
    const svc = service(fake, { now: () => now });
    const first = await svc.refresh({ username: 'op' });
    expect(first.changes).toBeNull();

    now += 31_000;
    output = DDOS_LIBERAR_REAL_OUTPUT.replace(/^(CETRO\s+ae0\.3530\s+desviar\s+)normal$/m, '$1DESVIADO (mitigacao)');
    expect(output).not.toBe(DDOS_LIBERAR_REAL_OUTPUT);
    const second = await svc.refresh({ username: 'op' });
    expect(second.changes).toEqual({
      comparedWith: first.lastSuccess!.finishedAt,
      items: [{ cliente: 'CETRO', interface: 'ae0.3530', kind: 'SITUACAO', from: 'normal', to: 'DESVIADO (mitigacao)' }],
    });
    expect(second.lastSuccess?.parse.rows.find((item) => item.cliente === 'CETRO')?.situacao).toBe('DESVIADO (mitigacao)');
  });

  it('falha depois de uma mudança não apaga a comparação nem o último resultado bom', async () => {
    let now = 9_000_000;
    let fail = false;
    const fake = fakeSession((command) => (fail ? new JunosExecError('SSH_UNAVAILABLE', 'x') : happy(command)));
    const svc = service(fake, { now: () => now });
    await svc.refresh({ username: 'op' });
    now += 31_000;
    await svc.refresh({ username: 'op' });
    now += 31_000;
    fail = true;
    const status = await svc.refresh({ username: 'op' });
    expect(status.state).toBe('FAILED');
    expect(status.changes?.items).toEqual([]);
    expect(status.lastSuccess).not.toBeNull();
  });

  it('saída vazia do script: OUTPUT_UNRECOGNIZED (nenhum cliente inventado)', async () => {
    const fake = fakeSession((command) => (command.startsWith('file checksum') ? happy(command) : { stdout: '' }));
    const status = await service(fake).refresh({ username: 'op' });
    expect(status.lastFailure?.code).toBe('OUTPUT_UNRECOGNIZED');
    expect(status.lastSuccess).toBeNull();
  });
});
