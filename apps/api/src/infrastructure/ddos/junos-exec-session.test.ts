import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Server, utils, type ParsedKey } from 'ssh2';
import { DDOS_LIBERAR_REAL_OUTPUT } from './juniper-ddos-liberar.fixtures';
import { JunosExecError, createJunosExecSessionFactory, type JunosExecTarget } from './junos-exec-session';

// SOMENTE loopback, com chaves geradas no teste: nenhum equipamento real.

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

/**
 * `utils.generateKeyPairSync('ed25519')` do ssh2 às vezes produz uma chave que o
 * próprio parser recusa ("Malformed OpenSSH private key"); repete até obter uma
 * válida (instabilidade do gerador, não do código testado).
 */
function keyPair(type: 'ed25519' | 'rsa' = 'ed25519'): { private: string; public: string } {
  for (let attempt = 0; attempt < 10; attempt++) {
    const pair = type === 'rsa' ? utils.generateKeyPairSync('rsa', { bits: 2048 }) : utils.generateKeyPairSync('ed25519');
    if (!(utils.parseKey(pair.private) instanceof Error)) return pair;
  }
  throw new Error('não foi possível gerar chave de teste válida');
}

function parsed(key: string): ParsedKey {
  const result = utils.parseKey(key);
  if (result instanceof Error || Array.isArray(result)) throw new Error('chave de teste inválida');
  return result;
}

function fingerprint(publicKey: string): string {
  return 'SHA256:' + createHash('sha256').update(parsed(publicKey).getPublicSSH()).digest('base64').replace(/=+$/, '');
}

/** Chave do cliente autorizada no servidor falso (como a instalada na conta Junos). */
const CLIENT = keyPair();

interface Events {
  authMethods: string[];
  passwordAttempts: number;
  execs: string[];
  ptyRequests: number;
  shellRequests: number;
  stdinEof: number;
  stdinBytes: number;
}

async function fakeJunos(
  reply: (command: string) => { stdout?: string; stderr?: string; code?: number; hang?: boolean },
  options: { hostKeyType?: 'ed25519' | 'rsa'; authorizedKey?: string } = {},
) {
  const host = keyPair(options.hostKeyType ?? 'ed25519');
  const authorized = parsed(options.authorizedKey ?? CLIENT.public);
  const events: Events = {
    authMethods: [],
    passwordAttempts: 0,
    execs: [],
    ptyRequests: 0,
    shellRequests: 0,
    stdinEof: 0,
    stdinBytes: 0,
  };
  const server = new Server({ hostKeys: [host.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      events.authMethods.push(ctx.method);
      if (ctx.method === 'password') events.passwordAttempts++;
      if (
        ctx.method === 'publickey' &&
        ctx.username === 'netvision' &&
        ctx.key.algo === authorized.type &&
        ctx.key.data.equals(authorized.getPublicSSH())
      ) {
        if (!ctx.signature) return ctx.accept();
        if (ctx.blob && authorized.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
      }
      // Anuncia senha e teclado também, como o Junos: o cliente NÃO pode tentar.
      return ctx.reject(['publickey', 'password', 'keyboard-interactive']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => {
          events.ptyRequests++;
          acceptPty?.();
        });
        session.on('shell', (acceptShell) => {
          events.shellRequests++;
          acceptShell().end();
        });
        session.on('exec', (acceptExec, _reject, info) => {
          events.execs.push(info.command);
          const stream = acceptExec();
          const response = reply(info.command);
          stream.on('data', (chunk: Buffer) => {
            events.stdinBytes += chunk.length;
          });
          // Simula um script que lê o stdin até o fim antes de responder.
          stream.on('end', () => {
            events.stdinEof++;
            if (response.hang) return;
            if (response.stdout) stream.write(response.stdout);
            if (response.stderr) stream.stderr.write(response.stderr);
            stream.exit(response.code ?? 0);
            stream.end();
          });
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  return { port: (server.address() as AddressInfo).port, events, hostKey: fingerprint(host.public) };
}

const factory = createJunosExecSessionFactory({ timeoutMs: 5_000, readyTimeoutMs: 3_000, maxOutputBytes: 4_096 });

function target(port: number, hostKeySha256: string, extra: Partial<JunosExecTarget> = {}): JunosExecTarget {
  return {
    host: '127.0.0.1',
    port,
    username: 'netvision',
    privateKey: Buffer.from(CLIENT.private),
    hostKeySha256,
    ...extra,
  };
}

describe('sessão exec Junos por chave (loopback)', () => {
  it('autentica SÓ por publickey, usa canal EXEC sem PTY e fecha o stdin sem digitar nada', async () => {
    const junos = await fakeJunos(() => ({ stdout: DDOS_LIBERAR_REAL_OUTPUT }));
    const result = await factory(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'));
    expect(result.stdout).toBe(DDOS_LIBERAR_REAL_OUTPUT);
    expect(result.exitCode).toBe(0);
    expect(junos.events.authMethods.length).toBeGreaterThan(0);
    expect(new Set(junos.events.authMethods)).toEqual(new Set(['publickey']));
    expect(junos.events.passwordAttempts).toBe(0);
    expect(junos.events.execs).toEqual(['op ddos_liberar.py']);
    expect(junos.events.ptyRequests).toBe(0);
    expect(junos.events.shellRequests).toBe(0);
    expect(junos.events.stdinEof).toBe(1);
    expect(junos.events.stdinBytes).toBe(0);
  });

  it('dois comandos na mesma conexão (checksum + script), cada um no seu canal', async () => {
    const junos = await fakeJunos((command) => ({ stdout: `ok:${command}\n` }));
    const outputs = await factory(target(junos.port, junos.hostKey), async (exec) => [
      (await exec('file checksum sha-256 /var/db/scripts/op/ddos_liberar.py')).stdout,
      (await exec('op ddos_liberar.py')).stdout,
    ]);
    expect(outputs).toEqual(['ok:file checksum sha-256 /var/db/scripts/op/ddos_liberar.py\n', 'ok:op ddos_liberar.py\n']);
    expect(junos.events.stdinBytes).toBe(0);
  });

  it('chave do cliente não autorizada: AUTH_FAILED, sem tentar senha nem teclado (sem fallback)', async () => {
    const other = keyPair();
    const junos = await fakeJunos(() => ({ stdout: 'x' }), { authorizedKey: other.public });
    await expect(factory(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    });
    expect(junos.events.authMethods).not.toContain('password');
    expect(junos.events.authMethods).not.toContain('keyboard-interactive');
    expect(junos.events.passwordAttempts).toBe(0);
    expect(junos.events.execs).toEqual([]);
  });

  it('chave privada inválida no buffer: falha sem conectar a sessão de comando', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'x' }));
    await expect(
      factory(target(junos.port, junos.hostKey, { privateKey: Buffer.from('nao-e-chave') }), (exec) => exec('op ddos_liberar.py')),
    ).rejects.toMatchObject({ code: 'AUTH_FAILED', message: 'Chave privada dedicada recusada pelo cliente SSH' });
    expect(junos.events.passwordAttempts).toBe(0);
    expect(junos.events.execs).toEqual([]);
  });

  it.each(['op ddos_liberar.py cliente CETRO', 'op ddos_liberar.py | no-more', 'configure', 'show version'])(
    'comando fora da allowlist é recusado ANTES de sair pelo canal: %s',
    async (command) => {
      const junos = await fakeJunos(() => ({ stdout: 'x' }));
      await expect(factory(target(junos.port, junos.hostKey), (exec) => exec(command))).rejects.toThrow(/allowlist/);
      expect(junos.events.execs).toEqual([]);
    },
  );

  it('host key diferente da fixada: HOST_KEY_MISMATCH, sem autenticar e sem executar', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }));
    await expect(
      factory(target(junos.port, `SHA256:${'A'.repeat(43)}`), (exec) => exec('op ddos_liberar.py')),
    ).rejects.toMatchObject({ code: 'HOST_KEY_MISMATCH' });
    expect(junos.events.authMethods).toEqual([]);
    expect(junos.events.execs).toEqual([]);
  });

  it('servidor só com host key RSA: recusado (apenas ssh-ed25519 é negociado)', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }), { hostKeyType: 'rsa' });
    await expect(factory(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'))).rejects.toBeInstanceOf(
      JunosExecError,
    );
    expect(junos.events.authMethods).toEqual([]);
    expect(junos.events.execs).toEqual([]);
  });

  it('host key não fixada: recusa antes de abrir conexão', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }));
    await expect(factory(target(junos.port, ''), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'HOST_KEY_MISMATCH',
    });
    expect(junos.events.authMethods).toEqual([]);
  });

  it('script que não termina: TIMEOUT (a conexão é destruída, nada é digitado)', async () => {
    const junos = await fakeJunos(() => ({ hang: true }));
    const quick = createJunosExecSessionFactory({ timeoutMs: 400, readyTimeoutMs: 3_000, maxOutputBytes: 4_096 });
    await expect(quick(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    expect(junos.events.stdinBytes).toBe(0);
  });

  it('saída acima do limite: OUTPUT_TOO_LARGE', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'x'.repeat(10_000) }));
    await expect(factory(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'OUTPUT_TOO_LARGE',
    });
  });

  it('porta fechada: SSH_UNAVAILABLE', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'x' }));
    closers.pop()!();
    await expect(factory(target(junos.port, junos.hostKey), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'SSH_UNAVAILABLE',
    });
  });
});
