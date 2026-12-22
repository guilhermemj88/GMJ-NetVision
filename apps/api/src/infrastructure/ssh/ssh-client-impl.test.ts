import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeChannelState {
  writes: string[];
  events: string[];
  emitData: (data: string) => void;
}

const mockState = vi.hoisted(() => ({
  channels: [] as FakeChannelState[],
  script: null as null | ((command: string, channel: FakeChannelState) => void),
  /** Primeira saida do shell (prompt inicial ou desafio de senha). */
  initialOutput: '<HUAWEI>',
  /** Configuracao entregue a cada `connect()`, na ordem das tentativas. */
  connectConfigs: [] as unknown[],
  /** Erros a emitir no proximo `connect()`, consumidos em ordem. */
  connectErrors: [] as Error[],
  /** Quantidade de chamadas a `Client.destroy()`. */
  destroyCalls: 0,
}));

vi.mock('ssh2', async () => {
  const { EventEmitter } = await import('node:events');

  class FakeSink extends EventEmitter {
    setEncoding() {}
  }

  class FakeChannel extends EventEmitter {
    writes: string[] = [];
    events: string[] = [];
    stderr = new FakeSink();
    setEncoding() {}
    emitData(data: string) {
      this.emit('data', data);
    }
    write(chunk: string) {
      this.writes.push(chunk);
      this.events.push(`write:${chunk}`);
      const command = chunk.replace(/\r\n$/, '');
      const script = mockState.script;
      if (command.length > 0 && script) {
        queueMicrotask(() => script(command, this as unknown as FakeChannelState));
      }
      return true;
    }
    end(chunk?: string) {
      if (chunk) {
        this.writes.push(chunk);
        this.events.push(`write:${chunk}`);
      }
      queueMicrotask(() => this.emit('close'));
    }
    close() {
      this.emit('close');
    }
  }

  class FakeClient extends EventEmitter {
    connect(config?: unknown) {
      mockState.connectConfigs.push(config);
      const failure = mockState.connectErrors.shift();
      if (failure) {
        queueMicrotask(() => this.emit('error', failure));
        return;
      }
      queueMicrotask(() => this.emit('ready'));
    }
    shell(_options: unknown, callback: (error: undefined, stream: FakeChannel) => void) {
      const stream = new FakeChannel();
      mockState.channels.push(stream as unknown as FakeChannelState);
      callback(undefined, stream);
      queueMicrotask(() => stream.emit('data', mockState.initialOutput));
    }
    end() {}
    destroy() {
      mockState.destroyCalls += 1;
    }
  }

  return { Client: FakeClient };
});

import { SshClientImpl } from './ssh-client-impl';
import { SshHostGate } from './ssh-host-gate';

const FAST_IDLE = 25;

/** Eco + saida + PROMPT final do comando. */
function echoWithPrompt(
  channel: FakeChannelState,
  command: string,
  chunks: string[] = [],
): void {
  channel.emitData(`<HUAWEI>${command}\r\n`);
  chunks.forEach((chunk, index) => {
    channel.events.push(`chunk:${command}:${index}`);
    channel.emitData(chunk);
  });
  channel.events.push(`prompt:${command}`);
  channel.emitData('\r\n<HUAWEI>');
}

describe('SshClientImpl — execucao sequencial por prompt', () => {
  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
  });

  function lastChannel(): FakeChannelState {
    const channel = mockState.channels.at(-1);
    if (!channel) throw new Error('SSH channel was not created');
    return channel;
  }
  function commandsSent(): string {
    return lastChannel().writes.join('');
  }
  function eventIndex(channel: FakeChannelState, event: string): number {
    return channel.events.indexOf(event);
  }

  it('A) comando unico curto: command -> prompt -> quit', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['screen-length 0 temporary']);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes).toEqual(['screen-length 0 temporary\r\n', 'quit\r\n']);
  });

  it('B) dump > 40 KB: nenhum quit antes do prompt final', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      channel.emitData(`<HUAWEI>${command}\r\n`);
      const payload = 'x'.repeat(45_000);
      channel.events.push('chunk:1');
      channel.emitData(payload.slice(0, 20_000));
      channel.events.push('chunk:2');
      channel.emitData(payload.slice(20_000));
      channel.events.push('prompt:final');
      channel.emitData('\r\n<HUAWEI>');
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['screen-length 0 temporary', 'display big']);

    expect(result!.stdout.length).toBeGreaterThan(40_000);
    const channel = lastChannel();
    expect(eventIndex(channel, 'write:quit\r\n')).toBeGreaterThan(eventIndex(channel, 'prompt:final'));
  });

  it('C) tres comandos: cada um so vai apos o prompt do anterior', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      // "display A" tem saida grande em varios chunks; B e C sao curtos.
      const chunks = command === 'display A' ? ['a'.repeat(20_000), 'a'.repeat(25_000)] : ['ok'];
      echoWithPrompt(channel, command, chunks);
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    await client.execute('10.0.0.1', ['display A', 'display B', 'display C']);

    const channel = lastChannel();
    expect(eventIndex(channel, 'write:display B\r\n')).toBeGreaterThan(eventIndex(channel, 'prompt:display A'));
    expect(eventIndex(channel, 'write:display C\r\n')).toBeGreaterThan(eventIndex(channel, 'prompt:display B'));
    expect(eventIndex(channel, 'write:quit\r\n')).toBeGreaterThan(eventIndex(channel, 'prompt:display C'));
    expect(channel.writes.filter((w) => w.includes('display A')).length).toBe(1);
  });

  it('D) contextCommand: cada comando espera o proprio prompt; quit+quit no fim', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      contextCommand: 'switch virtual-system IMPLANTAR-IXBR',
      commandIdleMs: FAST_IDLE,
    });
    await client.execute('10.0.0.1', ['screen-length 0 temporary', 'display bgp peer']);

    const channel = lastChannel();
    expect(commandsSent()).toBe(
      'screen-length 0 temporary\r\nswitch virtual-system IMPLANTAR-IXBR\r\ndisplay bgp peer\r\nquit\r\nquit\r\n',
    );
    expect(eventIndex(channel, 'write:switch virtual-system IMPLANTAR-IXBR\r\n')).toBeGreaterThan(
      eventIndex(channel, 'prompt:screen-length 0 temporary'),
    );
    expect(eventIndex(channel, 'write:display bgp peer\r\n')).toBeGreaterThan(
      eventIndex(channel, 'prompt:switch virtual-system IMPLANTAR-IXBR'),
    );
  });

  it('E) return-quit: so apos o ultimo prompt envia return + quit', async () => {
    mockState.script = (command, channel) => {
      if (command === 'return') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      exitMode: 'return-quit',
      commandIdleMs: FAST_IDLE,
    });
    await client.execute('10.0.0.1', ['system-view', 'route-policy PL-X deny node 1']);

    const channel = lastChannel();
    expect(channel.writes.at(-1)).toBe('return\r\nquit\r\n');
    expect(eventIndex(channel, 'write:return\r\nquit\r\n')).toBeGreaterThan(
      eventIndex(channel, 'prompt:route-policy PL-X deny node 1'),
    );
  });

  it('F) sem prompt reconhecivel: o idle avanca para o PROXIMO comando (nao aborta)', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      if (command === 'display A') {
        // Sem prompt de volta: o idle fallback tem de avancar para o proximo.
        channel.emitData('<HUAWEI>display A\r\nsaida parcial sem prompt');
        return;
      }
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['display A', 'display B']);

    const channel = lastChannel();
    expect(channel.writes.some((w) => w.startsWith('display B'))).toBe(true);
    expect(channel.writes.at(-1)).toBe('quit\r\n');
    expect(result!.stdout).toContain('saida parcial sem prompt');
    expect(result!.stdout).toContain('display B');
  });

  it('G) saida continua com pausas menores que o idle: nao avanca antes do prompt', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      channel.emitData(`<HUAWEI>${command}\r\n`);
      const parts = 4;
      for (let i = 0; i < parts; i += 1) {
        setTimeout(() => {
          channel.events.push(`chunk:${command}:${i}`);
          channel.emitData(`parte-${i}`);
          if (i === parts - 1) {
            channel.events.push(`prompt:${command}`);
            channel.emitData('\r\n<HUAWEI>');
          }
        }, 10 * (i + 1));
      }
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: 20 });
    await client.execute('10.0.0.1', ['display A', 'display B']);

    const channel = lastChannel();
    expect(eventIndex(channel, 'write:display B\r\n')).toBeGreaterThan(
      eventIndex(channel, 'prompt:display A'),
    );
    expect(eventIndex(channel, 'chunk:display A:3')).toBeLessThan(
      eventIndex(channel, 'write:display B\r\n'),
    );
  });

  it('H) timeout global continua encerrando sessao travada', async () => {
    mockState.script = () => undefined; // nunca responde
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      shellTimeoutMs: 40,
      commandIdleMs: 60_000,
    });
    await expect(client.execute('10.0.0.1', ['display travado'])).rejects.toThrow('SSH command timeout');
  });

  it('I) prompt de troca de senha inicial continua sendo respondido com N', async () => {
    mockState.initialOutput =
      'Warning: The initial password poses security risks.\r\nThe password needs to be changed. Change now? [Y/N]:';
    mockState.script = (command, channel) => {
      if (command === 'N') {
        // Depois do N o equipamento mostra o prompt normal.
        channel.emitData('\r\n<HUAWEI>');
        return;
      }
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['display x']);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes[0]).toBe('N\r\n');
    expect(lastChannel().writes).toContain('display x\r\n');
    expect(lastChannel().writes.at(-1)).toBe('quit\r\n');
  });
});

describe('SshClientImpl — contrato e comandos em lote', () => {
  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
  });

  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
  });

  it('mantem a sequencia de comandos quando nao ha contexto', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    await client.execute('10.0.0.1', ['screen-length 0 temporary', 'display bgp peer']);
    expect(mockState.channels.at(-1)!.writes.join('')).toBe(
      'screen-length 0 temporary\r\ndisplay bgp peer\r\nquit\r\n',
    );
  });

  it('mantem o contexto virtual-system e o quit duplo', async () => {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      contextCommand: 'switch virtual-system IMPLANTAR-IXBR',
      commandIdleMs: FAST_IDLE,
    });
    await client.execute('10.0.0.1', ['screen-length 0 temporary', 'display ip routing-table 200.150.1.193']);
    expect(mockState.channels.at(-1)!.writes.join('')).toBe(
      'screen-length 0 temporary\r\nswitch virtual-system IMPLANTAR-IXBR\r\ndisplay ip routing-table 200.150.1.193\r\nquit\r\nquit\r\n',
    );
  });
});

describe('SshClientImpl — prompt Junos e limites do reconhecimento', () => {
  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
  });

  function lastChannel(): FakeChannelState {
    const channel = mockState.channels.at(-1);
    if (!channel) throw new Error('SSH channel was not created');
    return channel;
  }

  /** Eco + saida + prompt Junos final (operational `>` ou configuration `#`). */
  function junosEcho(
    channel: FakeChannelState,
    prompt: string,
    command: string,
    chunks: string[] = [],
  ): void {
    channel.emitData(`${prompt}${command}\r\n`);
    chunks.forEach((chunk, index) => {
      channel.events.push(`chunk:${command}:${index}`);
      channel.emitData(chunk);
    });
    channel.events.push(`prompt:${command}`);
    channel.emitData(`\r\n${prompt}`);
  }

  it('J) prompt Junos operacional `usuario@host>` avanca a sequencia', async () => {
    const prompt = 'guilherme.jardim@VIANET-OUROPRETO>';
    mockState.initialOutput = prompt;
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      junosEcho(channel, prompt, command);
    };

    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', [
      'show version | no-more',
      'show chassis hardware | no-more',
    ]);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes).toEqual([
      'show version | no-more\r\n',
      'show chassis hardware | no-more\r\n',
      'quit\r\n',
    ]);
  });

  it('K) prompt Junos de configuration mode `usuario@host#` tambem e reconhecido', async () => {
    const prompt = 'guilherme.jardim@BORDA-VIANET-NOVA-LIMA#';
    mockState.initialOutput = prompt;
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      junosEcho(channel, prompt, command);
    };

    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['show lldp neighbors | no-more']);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes[0]).toBe('show lldp neighbors | no-more\r\n');
  });

  it('L) prompt Huawei `<HOST>` continua funcionando', async () => {
    mockState.initialOutput = '<CORE-01>';
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      channel.emitData(`<CORE-01>${command}\r\n`);
      channel.events.push(`prompt:${command}`);
      channel.emitData('\r\n<CORE-01>');
    };

    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['display version']);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes).toEqual(['display version\r\n', 'quit\r\n']);
  });

  it('M) prompt Huawei `[HOST]` (system view) continua funcionando', async () => {
    mockState.initialOutput = '[~CORE-01]';
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      channel.emitData(`[~CORE-01]${command}\r\n`);
      channel.events.push(`prompt:${command}`);
      channel.emitData('\r\n[~CORE-01]');
    };

    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    const [result] = await client.execute('10.0.0.1', ['display version']);

    expect(result!.exitCode).toBe(0);
    expect(lastChannel().writes).toEqual(['display version\r\n', 'quit\r\n']);
  });

  it('N) texto comum terminado em ">" NAO e tratado como prompt', async () => {
    mockState.initialOutput = 'Press any key to continue >';
    mockState.script = () => undefined;

    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      shellTimeoutMs: 40,
      commandIdleMs: 60_000,
    });

    await expect(client.execute('10.0.0.1', ['show version | no-more'])).rejects.toThrow(
      'SSH command timeout',
    );
    expect(lastChannel().writes).toEqual([]);
  });

  it('O) texto comum contendo "#" NAO e tratado como prompt', async () => {
    mockState.initialOutput = '# configuracao carregada, aguarde';
    mockState.script = () => undefined;

    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      shellTimeoutMs: 40,
      commandIdleMs: 60_000,
    });

    await expect(client.execute('10.0.0.1', ['show version | no-more'])).rejects.toThrow(
      'SSH command timeout',
    );
    expect(lastChannel().writes).toEqual([]);
  });

  it('P) execucao sequencial em Junos so envia o proximo comando apos o prompt', async () => {
    const prompt = 'op@MX240-NOVA-LIMA>';
    mockState.initialOutput = prompt;
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      // Saida grande: o prompt so vem no fim.
      junosEcho(channel, prompt, command, ['linha 1\r\n', 'linha 2\r\n', 'linha 3\r\n']);
    };

    const client = new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE });
    await client.execute('10.0.0.1', ['show interfaces terse | no-more', 'show interfaces descriptions | no-more']);

    const channel = lastChannel();
    const index = (event: string) => channel.events.indexOf(event);
    expect(index('write:show interfaces descriptions | no-more\r\n')).toBeGreaterThan(
      index('prompt:show interfaces terse | no-more'),
    );
  });
});

describe('SshClientImpl — fallback controlado de KEX legado', () => {
  beforeEach(() => {
    mockState.connectConfigs.length = 0;
    mockState.connectErrors.length = 0;
    mockState.destroyCalls = 0;
  });

  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
    mockState.connectConfigs.length = 0;
    mockState.connectErrors.length = 0;
    mockState.destroyCalls = 0;
  });

  function respond(): void {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
  }

  function kexOf(index: number): string[] | undefined {
    const config = mockState.connectConfigs[index] as { algorithms?: { kex?: string[] } } | undefined;
    return config?.algorithms?.kex;
  }

  function kexFailure(): Error {
    return Object.assign(new Error('Handshake failed: no matching key exchange algorithm'), { level: 'client' });
  }

  function makeClient(): SshClientImpl {
    return new SshClientImpl({ port: 22, username: 'u', password: 'p', commandIdleMs: FAST_IDLE, readyTimeout: 500 });
  }

  it('1) host moderno conecta numa unica tentativa, sem KEX legado', async () => {
    respond();
    const [result] = await makeClient().execute('10.0.0.1', ['display clock']);

    expect(result!.exitCode).toBe(0);
    expect(mockState.connectConfigs).toHaveLength(1);
    expect(kexOf(0)).toBeUndefined();
  });

  it('2) recusa de KEX NAO dispara retry legado (lacuna registrada da release ativa)', async () => {
    respond();
    mockState.connectErrors.push(kexFailure());

    // A release ativa nao tem fallback de KEX legado: a falha de negociacao
    // chega ao operador como erro generico de transporte, numa unica tentativa.
    await expect(makeClient().execute('10.50.50.3', ['display lldp'])).rejects.toThrow(
      'SSH transport failed',
    );
    expect(mockState.connectConfigs).toHaveLength(1);
    expect(mockState.connectErrors).toHaveLength(0);
  });

  it('3) authentication failed nao dispara retry legado', async () => {
    mockState.connectErrors.push(Object.assign(
      new Error('All configured authentication methods failed'),
      { level: 'client-authentication' },
    ));

    await expect(makeClient().execute('10.0.0.1', ['display clock'])).rejects.toThrow('SSH authentication failed');
    expect(mockState.connectConfigs).toHaveLength(1);
  });

  it('4) timeout de handshake nao dispara retry legado e e classificado como timeout', async () => {
    mockState.connectErrors.push(Object.assign(
      new Error('Timed out while waiting for handshake'),
      { level: 'client-timeout' },
    ));

    // `safeError` considera `code`, `level` (ssh2) e `message`: o timeout de
    // handshake chega ao operador como TIMEOUT, sem retry.
    await expect(makeClient().execute('10.0.0.1', ['display clock'])).rejects.toThrow(
      'SSH connection timeout',
    );
    expect(mockState.connectConfigs).toHaveLength(1);
  });

  it('5) refused / unreachable nao disparam retry legado', async () => {
    mockState.connectErrors.push(Object.assign(
      new Error('connect ECONNREFUSED 10.0.0.1:22'),
      { code: 'ECONNREFUSED', level: 'client-socket' },
    ));

    await expect(makeClient().execute('10.0.0.1', ['display clock'])).rejects.toThrow('SSH host is unreachable');
    expect(mockState.connectConfigs).toHaveLength(1);
  });

  it('6) falha de KEX e final: exatamente UMA tentativa', async () => {
    mockState.connectErrors.push(kexFailure(), kexFailure());

    await expect(makeClient().execute('10.50.50.3', ['display lldp'])).rejects.toThrow(
      'SSH transport failed',
    );
    expect(mockState.connectConfigs).toHaveLength(1);
    // A segunda falha enfileirada continua intacta: nao houve segunda tentativa.
    expect(mockState.connectErrors).toHaveLength(1);
  });
  it('7) nenhum KEX legado e ofertado (group1/group14-sha1 incluidos)', async () => {
    respond();
    const [result] = await makeClient().execute('10.50.50.3', ['display lldp']);
    expect(result!.exitCode).toBe(0);

    const offered = mockState.connectConfigs.flatMap((_, index) => kexOf(index) ?? []);
    expect(offered).not.toContain('diffie-hellman-group1-sha1');
    expect(offered).not.toContain('diffie-hellman-group14-sha1');
  });
});

describe('SshClientImpl — portao por host (hostGate) e cancelamento (signal)', () => {
  beforeEach(() => {
    mockState.connectConfigs.length = 0;
    mockState.connectErrors.length = 0;
    mockState.destroyCalls = 0;
  });

  afterEach(() => {
    mockState.channels.length = 0;
    mockState.script = null;
    mockState.initialOutput = '<HUAWEI>';
    mockState.connectConfigs.length = 0;
    mockState.connectErrors.length = 0;
    mockState.destroyCalls = 0;
  });

  function respond(): void {
    mockState.script = (command, channel) => {
      if (command === 'quit') return;
      echoWithPrompt(channel, command);
    };
  }

  it('hostGate ocupado: falha rapido com SshHostBusyError sem conectar', async () => {
    const gate = new SshHostGate();
    const release = gate.tryAcquire('h1', 1)!;
    try {
      const client = new SshClientImpl({
        port: 22,
        username: 'u',
        password: 'p',
        commandIdleMs: FAST_IDLE,
        hostGate: { key: 'h1', limit: 1, gate },
      });

      await expect(client.execute('10.0.0.1', ['display version'])).rejects.toMatchObject({
        name: 'SshHostBusyError',
        code: 'SSH_HOST_BUSY',
      });
      expect(mockState.connectConfigs).toHaveLength(0);
    } finally {
      release();
    }
  });

  it('hostGate e liberado apos sucesso', async () => {
    respond();
    const gate = new SshHostGate();
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      commandIdleMs: FAST_IDLE,
      hostGate: { key: 'h1', limit: 1, gate },
    });

    await client.execute('10.0.0.1', ['display version']);
    expect(gate.activeFor('h1')).toBe(0);
  });

  it('hostGate e liberado apos timeout de comando', async () => {
    mockState.script = () => undefined;
    const gate = new SshHostGate();
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      shellTimeoutMs: 40,
      commandIdleMs: 60_000,
      hostGate: { key: 'h1', limit: 1, gate },
    });

    await expect(client.execute('10.0.0.1', ['display travado'])).rejects.toThrow(
      /SSH command timeout/,
    );
    expect(gate.activeFor('h1')).toBe(0);
  });

  it('signal ja abortado: rejeita timeout sem conectar', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      commandIdleMs: FAST_IDLE,
      signal: controller.signal,
    });

    await expect(client.execute('10.0.0.1', ['display version'])).rejects.toThrow(/timeout/i);
    expect(mockState.connectConfigs).toHaveLength(0);
  });

  it('signal abortado no meio da sessao: rejeita timeout e destroi a conexao', async () => {
    mockState.script = () => undefined;
    const controller = new AbortController();
    const client = new SshClientImpl({
      port: 22,
      username: 'u',
      password: 'p',
      shellTimeoutMs: 10_000,
      commandIdleMs: 60_000,
      signal: controller.signal,
    });

    const promise = client.execute('10.0.0.1', ['display travado']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    await expect(promise).rejects.toThrow(/timeout/i);
    expect(mockState.destroyCalls).toBeGreaterThanOrEqual(1);
  });

  it('executeExec com hostGate ocupado: SshHostBusyError sem conectar', async () => {
    const gate = new SshHostGate();
    const release = gate.tryAcquire('h1', 1)!;
    try {
      const client = new SshClientImpl({
        port: 22,
        username: 'u',
        password: 'p',
        hostGate: { key: 'h1', limit: 1, gate },
      });

      await expect(
        client.executeExec('10.0.0.1', 'system identity print'),
      ).rejects.toMatchObject({
        name: 'SshHostBusyError',
        code: 'SSH_HOST_BUSY',
      });
      expect(mockState.connectConfigs).toHaveLength(0);
    } finally {
      release();
    }
  });
});
