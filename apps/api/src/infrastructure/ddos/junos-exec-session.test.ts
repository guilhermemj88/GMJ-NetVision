import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Server, utils } from 'ssh2';
import { DDOS_LIBERAR_PIPE_OUTPUT } from './juniper-ddos-liberar.fixtures';
import { JunosExecError, createJunosExecSessionFactory, type JunosExecTarget } from './junos-exec-session';

// SOMENTE loopback, com chave de host gerada no teste: nenhum equipamento real.

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

/**
 * `utils.generateKeyPairSync('ed25519')` do ssh2 às vezes produz uma chave que o
 * próprio `Server` recusa ("Malformed OpenSSH private key"); repete até obter
 * uma chave que o parser aceita (instabilidade do gerador, não do código testado).
 */
function hostKeyPair(): { private: string; public: string } {
  for (let attempt = 0; attempt < 10; attempt++) {
    const pair = utils.generateKeyPairSync('ed25519');
    const parsed = utils.parseKey(pair.private);
    if (!(parsed instanceof Error)) return pair;
  }
  throw new Error('não foi possível gerar chave de teste válida');
}

interface Events {
  execs: string[];
  ptyRequests: number;
  shellRequests: number;
  stdinEof: number;
  stdinBytes: number;
}

async function fakeJunos(reply: (command: string) => { stdout?: string; stderr?: string; code?: number; hang?: boolean }) {
  const pair = hostKeyPair();
  const events: Events = { execs: [], ptyRequests: 0, shellRequests: 0, stdinEof: 0, stdinBytes: 0 };
  const server = new Server({ hostKeys: [pair.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'netvision' && ctx.password === 'senha') ctx.accept();
      else ctx.reject(['password']);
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
          // Simula um script que lê o stdin até o fim antes de responder:
          // só responde se o cliente mandar EOF.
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
  const parsed = utils.parseKey(pair.public);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de teste inválida');
  const fingerprint = 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
  return { port: (server.address() as AddressInfo).port, events, fingerprint };
}

const factory = createJunosExecSessionFactory({ timeoutMs: 5_000, readyTimeoutMs: 3_000, maxOutputBytes: 4_096 });

function target(port: number, extra: Partial<JunosExecTarget> = {}): JunosExecTarget {
  return { host: '127.0.0.1', port, username: 'netvision', password: 'senha', hostKeySha256: null, ...extra };
}

describe('sessão exec Junos (loopback)', () => {
  it('usa canal EXEC sem PTY/shell, envia o comando exato e fecha o stdin (EOF) sem digitar nada', async () => {
    const junos = await fakeJunos(() => ({ stdout: DDOS_LIBERAR_PIPE_OUTPUT }));
    const result = await factory(target(junos.port), (exec) => exec('op ddos_liberar.py'));
    expect(result.stdout).toBe(DDOS_LIBERAR_PIPE_OUTPUT);
    expect(result.exitCode).toBe(0);
    expect(junos.events.execs).toEqual(['op ddos_liberar.py']);
    expect(junos.events.ptyRequests).toBe(0);
    expect(junos.events.shellRequests).toBe(0);
    expect(junos.events.stdinEof).toBe(1);
    expect(junos.events.stdinBytes).toBe(0);
  });

  it('dois comandos na mesma conexão (checksum + script), cada um no seu canal', async () => {
    const junos = await fakeJunos((command) => ({ stdout: `ok:${command}\n` }));
    const outputs = await factory(target(junos.port), async (exec) => [
      (await exec('file checksum sha-256 /var/db/scripts/op/ddos_liberar.py')).stdout,
      (await exec('op ddos_liberar.py')).stdout,
    ]);
    expect(outputs).toEqual([
      'ok:file checksum sha-256 /var/db/scripts/op/ddos_liberar.py\n',
      'ok:op ddos_liberar.py\n',
    ]);
    expect(junos.events.stdinBytes).toBe(0);
  });

  it.each(['op ddos_liberar.py cliente CETRO', 'op ddos_liberar.py | no-more', 'configure'])(
    'comando fora da allowlist é recusado ANTES de sair pelo canal: %s',
    async (command) => {
      const junos = await fakeJunos(() => ({ stdout: 'x' }));
      await expect(factory(target(junos.port), (exec) => exec(command))).rejects.toThrow(/allowlist/);
      expect(junos.events.execs).toEqual([]);
    },
  );

  it('chave do host fixada e igual: conecta', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }));
    const result = await factory(target(junos.port, { hostKeySha256: junos.fingerprint }), (exec) => exec('op ddos_liberar.py'));
    expect(result.stdout).toBe('ok');
  });

  it('chave do host diferente da fixada: HOST_KEY_MISMATCH e nada é executado', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }));
    await expect(
      factory(target(junos.port, { hostKeySha256: `SHA256:${'A'.repeat(43)}` }), (exec) => exec('op ddos_liberar.py')),
    ).rejects.toMatchObject({ code: 'HOST_KEY_MISMATCH' });
    expect(junos.events.execs).toEqual([]);
  });

  it('senha errada: SSH_UNAVAILABLE', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'ok' }));
    await expect(
      factory(target(junos.port, { password: 'errada' }), (exec) => exec('op ddos_liberar.py')),
    ).rejects.toBeInstanceOf(JunosExecError);
  });

  it('script que não termina: TIMEOUT (a conexão é destruída, nada é digitado)', async () => {
    const junos = await fakeJunos(() => ({ hang: true }));
    const quick = createJunosExecSessionFactory({ timeoutMs: 400, readyTimeoutMs: 3_000, maxOutputBytes: 4_096 });
    await expect(quick(target(junos.port), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(junos.events.stdinBytes).toBe(0);
  });

  it('saída acima do limite: OUTPUT_TOO_LARGE', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'x'.repeat(10_000) }));
    await expect(factory(target(junos.port), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'OUTPUT_TOO_LARGE',
    });
  });

  it('porta fechada: SSH_UNAVAILABLE', async () => {
    const junos = await fakeJunos(() => ({ stdout: 'x' }));
    closers.pop()!();
    await expect(factory(target(junos.port), (exec) => exec('op ddos_liberar.py'))).rejects.toMatchObject({
      code: 'SSH_UNAVAILABLE',
    });
  });
});
