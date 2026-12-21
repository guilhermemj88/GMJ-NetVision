import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface FakeSinkLike extends EventEmitter {
  setEncoding(encoding?: string): void;
}

interface FakeExecStream extends EventEmitter {
  closed: boolean;
  stderr: FakeSinkLike;
  setEncoding(encoding?: string): void;
  close(): void;
}

type ExecHandler = (
  command: string,
  callback: (error: Error | undefined, stream: FakeExecStream) => void,
) => void;

const state = vi.hoisted(() => ({
  connects: [] as Array<Record<string, unknown>>,
  endCalls: 0,
  execCommands: [] as string[],
  execHandler: null as ExecHandler | null,
  connectErrors: [] as Error[],
  createStream: null as null | (() => FakeExecStream),
}));

vi.mock('ssh2', async () => {
  const { EventEmitter: Emitter } = await import('node:events');

  class FakeSink extends Emitter {
    setEncoding() {}
  }

  class FakeChannel extends Emitter {
    closed = false;
    stderr = new FakeSink();
    setEncoding() {}
    close() {
      this.closed = true;
    }
  }

  class FakeClient extends Emitter {
    connect(config: Record<string, unknown>) {
      state.connects.push(config);
      const failure = state.connectErrors.shift();
      if (failure) {
        queueMicrotask(() => this.emit('error', failure));
        return;
      }
      queueMicrotask(() => this.emit('ready'));
    }
    exec(command: string, callback: (error: Error | undefined, stream: FakeChannel) => void) {
      state.execCommands.push(command);
      const handler = state.execHandler;
      if (!handler) {
        callback(new Error('exec channel not scripted'), new FakeChannel());
        return;
      }
      queueMicrotask(() => handler(command, callback));
    }
    shell() {
      throw new Error('executeExec must not open an interactive shell');
    }
    end() {
      state.endCalls += 1;
    }
  }

  state.createStream = () => new FakeChannel();
  return { Client: FakeClient };
});

import { SshClientImpl } from './ssh-client-impl';

type ClientOptions = ConstructorParameters<typeof SshClientImpl>[0];

function client(options: Partial<ClientOptions> = {}): SshClientImpl {
  return new SshClientImpl({ port: 2222, username: 'guilherme', password: 'p', ...options });
}

describe('SshClientImpl.executeExec — canal exec (RouterOS)', () => {
  afterEach(() => {
    state.connects.length = 0;
    state.endCalls = 0;
    state.execCommands.length = 0;
    state.execHandler = null;
    state.connectErrors.length = 0;
  });

  it('retorna stdout, stderr e exit code do canal exec', async () => {
    state.execHandler = (_command, callback) => {
      const stream = state.createStream!();
      callback(undefined, stream);
      stream.emit('data', '  name: DMZ SERVIDORES E TELEFONIA\r\n');
      stream.emit('data', '\r\n');
      stream.stderr.emit('data', 'aviso');
      stream.emit('close', 0);
    };

    await expect(client().executeExec('172.20.0.1', 'system identity print')).resolves.toEqual({
      stdout: '  name: DMZ SERVIDORES E TELEFONIA\r\n\r\n',
      stderr: 'aviso',
      exitCode: 0,
    });
    expect(state.execCommands).toEqual(['system identity print']);
    expect(state.connects[0]).toMatchObject({
      host: '172.20.0.1',
      port: 2222,
      username: 'guilherme',
    });
    expect(state.endCalls).toBe(1);
  });

  it('preserva exit code diferente de zero e nao usa o shell', async () => {
    state.execHandler = (_command, callback) => {
      const stream = state.createStream!();
      callback(undefined, stream);
      stream.emit('data', 'bad command name print (line 1 column 12)\r\n');
      stream.emit('close', 1);
    };

    await expect(client().executeExec('172.20.0.1', 'system identity print')).resolves.toEqual({
      stdout: 'bad command name print (line 1 column 12)\r\n',
      stderr: '',
      exitCode: 1,
    });
  });

  it('rejeita comando vazio, multilinha ou excessivamente longo sem conectar', async () => {
    await expect(client().executeExec('10.0.0.1', '   ')).rejects.toThrow('SSH command rejected');
    await expect(client().executeExec('10.0.0.1', 'a\nb')).rejects.toThrow('SSH command rejected');
    await expect(client().executeExec('10.0.0.1', 'a\rb')).rejects.toThrow('SSH command rejected');
    await expect(client().executeExec('10.0.0.1', 'x'.repeat(513))).rejects.toThrow(
      'SSH command rejected',
    );
    expect(state.connects).toHaveLength(0);
  });

  it('nao permite exec em sessao com politica de diagnostico', async () => {
    const diagnostic: Partial<ClientOptions> = {
      diagnostic: {
        fingerprint: 'SHA256:0000000000000000000000000000000000000000000',
        initialPrompt: '<A>',
        expectedPrompt: '<A>',
        allowedCommands: [],
        outputBytes: 1024,
        signal: new AbortController().signal,
        onCommand: () => undefined,
      },
    };
    await expect(
      client(diagnostic).executeExec('10.0.0.1', 'system identity print'),
    ).rejects.toThrow('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    expect(state.connects).toHaveLength(0);
  });

  it('aplica timeout do canal exec e fecha o canal', async () => {
    let opened: FakeExecStream | null = null;
    state.execHandler = (_command, callback) => {
      opened = state.createStream!();
      callback(undefined, opened);
    };

    await expect(
      client({ execTimeoutMs: 25 }).executeExec('10.0.0.1', 'system identity print'),
    ).rejects.toThrow('SSH command timeout');
    expect(opened).not.toBeNull();
    expect((opened as unknown as FakeExecStream).closed).toBe(true);
    expect(state.endCalls).toBe(1);
  });

  it('classifica falhas de conexao (auth, timeout de handshake, refused)', async () => {
    state.connectErrors.push(
      Object.assign(new Error('All configured authentication methods failed'), {
        level: 'client-authentication',
      }),
    );
    await expect(client().executeExec('10.0.0.1', 'system identity print')).rejects.toThrow(
      'SSH authentication failed',
    );

    state.connectErrors.push(
      Object.assign(new Error('Timed out while waiting for handshake'), {
        level: 'client-timeout',
      }),
    );
    await expect(client().executeExec('10.0.0.1', 'system identity print')).rejects.toThrow(
      'SSH connection timeout',
    );

    state.connectErrors.push(
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:2222'), {
        code: 'ECONNREFUSED',
        level: 'client-socket',
      }),
    );
    await expect(client().executeExec('10.0.0.1', 'system identity print')).rejects.toThrow(
      'SSH host is unreachable',
    );
  });

  it('mapeia erro do canal exec para falha de transporte', async () => {
    state.execHandler = (_command, callback) => {
      callback(new Error('Channel open failure'), state.createStream!());
    };

    await expect(client().executeExec('10.0.0.1', 'system identity print')).rejects.toThrow(
      'SSH transport failed',
    );
  });

  it('nao envia keepalive por padrao (RouterOS ignora keepalive@openssh.com)', async () => {
    state.execHandler = (_command, callback) => {
      const stream = state.createStream!();
      callback(undefined, stream);
      stream.emit('close', 0);
    };

    await client().executeExec('10.0.0.1', 'system identity print');

    expect(state.connects[0]).not.toHaveProperty('keepaliveInterval');
    expect(state.connects[0]).not.toHaveProperty('keepaliveCountMax');
  });

  it('envia keepalive somente quando configurado explicitamente', async () => {
    state.execHandler = (_command, callback) => {
      const stream = state.createStream!();
      callback(undefined, stream);
      stream.emit('close', 0);
    };

    await client({ keepaliveIntervalMs: 5_000, keepaliveCountMax: 3 }).executeExec(
      '10.0.0.1',
      'system identity print',
    );

    expect(state.connects[0]).toMatchObject({ keepaliveInterval: 5_000, keepaliveCountMax: 3 });
  });

  it('emite metricas da execucao exec', async () => {
    state.execHandler = (_command, callback) => {
      const stream = state.createStream!();
      callback(undefined, stream);
      stream.emit('close', 0);
    };
    const metrics = vi.fn();

    await client({ metrics }).executeExec('10.0.0.1', 'system identity print');

    expect(metrics).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, timeout: false, retries: 0 }),
    );
  });
});
