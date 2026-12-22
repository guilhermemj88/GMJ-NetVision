import { Client, type ConnectConfig, type ClientChannel } from 'ssh2';
import { createHash, timingSafeEqual } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import type { CommandResult, SshClient } from '../../domain/ports';
import { getSharedSshHostGate, SshHostBusyError, type SshHostGate } from './ssh-host-gate';
import { isDiagnosticSshContext, withSshContext } from './ssh-context';
import {
  TEMPORARY_DIAGNOSTIC_PAGING,
  confirmedDiagnosticPreparation,
} from './diagnostic-session-preparation';

/** Nome do algoritmo no blob SSH da chave publica do servidor (uint32 + string); so informativo para o registro TOFU. */
function hostKeyAlgorithm(key: Buffer): string {
  try {
    const length = key.readUInt32BE(0);
    const name = key.subarray(4, 4 + length).toString('latin1');
    return /^[A-Za-z0-9@._-]{1,64}$/.test(name) ? name : 'unknown';
  } catch {
    return 'unknown';
  }
}

const diagnosticLoginNotice = 'Info: Lastest accessed IP: -  Time: -  Password will expire in: -';

/**
 * Pedido de confirmacao/paginacao do equipamento. Numa sessao de ESCRITA isso e
 * sempre anomalia: nenhum comando canonico de mitigacao pergunta nada, e
 * responder `Y` commitaria configuracao nao revisada.
 */
const INTERACTIVE_PROMPT =
  /\[Y\/N(?:\/[A-Z])?\]|\(y\/n\)|----\s*More\s*----|--More--|press\s+any\s+key/i;

/** Erro de CLI do VRP8 dentro da saida de UM comando. */
const CLI_ERROR =
  /(?:^|[\r\n])\s*(?:Error:|%\s*(?:Error|Unrecognized|Incomplete|Wrong|Too many|Ambiguous)|Info:\s+(?:Unrecognized|Wrong|Incomplete|Too many))/i;

export interface SshExecutionMetrics {
  connectionMs: number | null;
  commandMs: number | null;
  totalMs: number;
  ok: boolean;
  timeout: boolean;
  retries: 0;
}
export type SshHostGateOption = { key: string; limit: number; gate?: SshHostGate };

export interface SshClientOptions {
  metrics?: (metrics: SshExecutionMetrics) => void;
  port: number;
  username: string;
  password: string;
  readyTimeout?: number;
  /**
   * Portao compartilhado por host (politica de concorrencia SSH). Para Juniper
   * e `{ key: hostId, limit: 1 }`: uma sessao por host entre todos os
   * consumidores do processo. Sem a opcao, o consumidor nao e limitado aqui.
   */
  hostGate?: SshHostGateOption;
  /**
   * Prazo total da operacao (conexao + comando). Quando `abort()` dispara, a
   * conexao e destruida imediatamente e o erro vira timeout de transporte.
   * Usado pelo orcamento unico de `SshReadonlyService`.
   */
  signal?: AbortSignal;
  /**
   * Keepalive do ssh2 (`keepalive@openssh.com`), em ms. 0/ausente = desligado
   * (default): servidores que ignoram global requests — RouterOS, por exemplo —
   * nao respondem ao keepalive e o ssh2 derruba a sessao com "Keepalive timeout"
   * ~6 s apos o handshake. O tempo da sessao ja e limitado por `readyTimeout`,
   * `shellTimeoutMs` e `execTimeoutMs`.
   */
  keepaliveIntervalMs?: number;
  keepaliveCountMax?: number;
  /** Timeout do canal `exec` (ms). Default: `shellTimeoutMs ?? readyTimeout + 7000`. */
  execTimeoutMs?: number;
  /** Optional host context command executed before the real commands. */
  contextCommand?: string | null;
  /**
   * Finalizacao da sessao depois dos comandos (nunca faz parte da lista
   * canonica de configuracao):
   *
   *  - 'quit' (default): sessao que termina em USER VIEW (todo READ-ONLY) — o
   *    proprio `quit` encerra a sessao.
   *
   *  - 'return-quit': sessao de ESCRITA, que termina em SYSTEM-VIEW depois do
   *    `commit`: `return` volta para a user view e `quit` encerra. Sem isso o
   *    canal fica aberto, o cliente espera o timeout e uma escrita JA aplicada
   *    e reportada como falha.
   */
  exitMode?: 'quit' | 'return-quit';
  /** Timeout do shell depois da conexao (escrita com commit pode demorar). */
  shellTimeoutMs?: number;
  /**
   * Ocioso (ms) sem dados depois do comando para considerar a saida terminada
   * quando o PROMPT nao volta a aparecer. O `quit` so e enviado depois disso.
   * Nao se aplica a sessoes com `requirePromptCompletion`.
   */
  commandIdleMs?: number;
  /**
   * Sessao de ESCRITA: aborta fail-closed se o equipamento abrir um prompt
   * interativo (`[Y/N]`, `[Y/N/C]`, `(y/n)`, `--More--`) — inclusive ANTES do
   * primeiro comando.
   *
   * Nunca responde ao prompt: um `Y` automatico ja commitou configuracao nao
   * revisada numa sessao de operador. A sessao e encerrada sem responder, mas
   * ENCERRAR O CANAL NAO GARANTE DESCARTO: o estado do equipamento fica
   * indeterminado e o chamador precisa tratar como reconciliacao obrigatoria.
   * Sessoes READ-ONLY nao ligam esta opcao.
   */
  abortOnInteractivePrompt?: boolean;
  /**
   * Sessao de ESCRITA: verifica a saida de CADA comando e, ao encontrar erro de
   * CLI do VRP, aborta a sequencia imediatamente.
   *
   * Garante que o `commit` (ultimo comando da lista canonica) NUNCA seja
   * enviado depois de um comando rejeitado — nao existe "commit parcial" por
   * arrastar de comandos invalidos.
   */
  abortOnCommandError?: boolean;
  /**
   * Sessao de ESCRITA: o comando ATUAL so termina quando o prompt normal do
   * equipamento aparecer. Silencio NUNCA significa "concluido" — sem prompt a
   * sequencia e interrompida (`SSH_PROMPT_NOT_CONFIRMED`) e nada mais e
   * enviado, em particular o `commit`.
   */
  requirePromptCompletion?: boolean;
  /** Ocioso (ms) sem prompt em sessao de escrita antes de abortar. */
  promptIdleMs?: number;
  /** Opt-in on-demand diagnostics; legacy/configuration callers are unchanged. */
  diagnostic?: {
    /** Chave de host fixada (pin). Exatamente UM entre `fingerprint` e `hostKeyTrust`. */
    fingerprint?: string;
    /**
     * TOFU do diagnostico humano em lote: o veredito vem do armazem de chaves (grava na 1a vez, exige identica depois). O callback
     * roda no handshake, ANTES de qualquer senha; se falhar/negar, a conexao e recusada (fail-closed). Nao e usado pelo MCP.
     */
    hostKeyTrust?: {
      verifyOrRecord(presented: {
        fingerprint: string;
        algorithm: string;
      }): Promise<'RECORDED' | 'MATCH' | 'MISMATCH' | 'ENDPOINT_MISMATCH'>;
    };
    initialPrompt: string;
    expectedPrompt: string;
    allowedCommands: readonly string[];
    outputBytes: number;
    signal: AbortSignal;
    onCommand: (command: string) => void;
    /** Bounded, password-redacted partial stdout for private homologation evidence. */
    onOutput?: (stdout: string) => void;
    /** Private evidence callback after an approved prompt; failure prevents the next command. */
    onCommandComplete?: (result: { command: string; stdout: string; completedAt: string }) => void;
    /** Private conditional AC read, after a completed VSI only; exact allowlist still applies. */
    interfaceAfterVsi?: (result: {
      command: string;
      stdout: string;
      completedAt: string;
    }) => string | null;
    sessionPreparation?: 'screen-length 0 temporary';
  };
}

export class SshClientImpl implements SshClient {
  constructor(private readonly options: SshClientOptions) {}

  async execute(host: string, commands: string[]): Promise<CommandResult[]> {
    const start = Date.now();
    let connectionMs: number | null = null,
      commandStarted: number | null = null,
      ok = false,
      timeout = false;
    const diagnostic = this.options.diagnostic;
    if (
      diagnostic &&
      (this.options.exitMode === 'return-quit' ||
        (this.options.contextCommand != null &&
          !isDiagnosticSshContext(this.options.contextCommand)) ||
        (diagnostic.hostKeyTrust
          ? diagnostic.fingerprint !== undefined
          : !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(diagnostic.fingerprint ?? '')) ||
        ![diagnostic.initialPrompt, diagnostic.expectedPrompt].every((p) =>
          /^<[A-Za-z0-9_.:-]{1,120}>$/.test(p),
        ) ||
        commands.some(
          (c) =>
            !diagnostic.allowedCommands.includes(c) ||
            !/^(?:display |ping -a |tracert -a )/.test(c) ||
            /[\r\n;|&]/.test(c),
        ))
    )
      throw new Error('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    diagnostic?.signal.throwIfAborted();
    if (
      diagnostic?.sessionPreparation !== undefined &&
      diagnostic.sessionPreparation !== 'screen-length 0 temporary'
    )
      throw new Error('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    const preparedCommands = withSshContext(
      diagnostic?.sessionPreparation ? [diagnostic.sessionPreparation, ...commands] : commands,
      this.options.contextCommand,
    );
    const hostGate = this.options.hostGate;
    const gate = hostGate ? (hostGate.gate ?? getSharedSshHostGate()) : null;
    const externalSignal = this.options.signal;
    let releaseHostLease: (() => void) | null = null;
    if (hostGate && gate) {
      // Fail-fast: nunca enfileira sessao contra o sshd do equipamento.
      releaseHostLease = gate.tryAcquire(hostGate.key, hostGate.limit);
      if (!releaseHostLease) throw new SshHostBusyError(hostGate.key);
    }
    if (externalSignal?.aborted) {
      releaseHostLease?.();
      throw new Error('SSH operation timeout');
    }
    let diagnosticKeyRejected = false;
    let diagnosticKeyStoreFailed = false;
    const connection = new Client();
    const config: ConnectConfig = {
      ...this.connectConfig(host),
      ...(diagnostic
        ? {
            tryKeyboard: false,
            hostVerifier: (key: Buffer, verify: (permitted: boolean) => void) => {
              const presented =
                'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
              const trust = diagnostic.hostKeyTrust;
              if (trust) {
                // TOFU (so diagnostico humano em lote): veredito assincrono do armazem; retorno indefinido = ssh2 aguarda `verify`.
                trust
                  .verifyOrRecord({ fingerprint: presented, algorithm: hostKeyAlgorithm(key) })
                  .then((verdict) => {
                    diagnosticKeyRejected =
                      verdict === 'MISMATCH' || verdict === 'ENDPOINT_MISMATCH';
                    verify(!diagnosticKeyRejected);
                  })
                  .catch(() => {
                    // Sem poder consultar/gravar a chave: recusa (nunca conecta sem conseguir registrar).
                    diagnosticKeyStoreFailed = true;
                    verify(false);
                  });
                return undefined;
              }
              const actual = Buffer.from(presented);
              const expected = Buffer.from((diagnostic.fingerprint ?? '').replace(/=+$/, ''));
              const matches =
                actual.length === expected.length && timingSafeEqual(actual, expected);
              diagnosticKeyRejected = !matches;
              return matches;
            },
          }
        : {}),
    };

    let rejectConnectionFailure: (error: Error) => void = () => undefined;
    const connectionFailure = new Promise<never>((_resolve, reject) => {
      rejectConnectionFailure = reject;
    });

    connection.on('error', (error) => {
      rejectConnectionFailure(
        diagnosticKeyRejected
          ? new Error('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH')
          : diagnosticKeyStoreFailed
            ? new Error('SSH_DIAGNOSTIC_HOST_KEY_STORE_UNAVAILABLE')
            : this.safeError(error),
      );
    });
    const abort = () => {
      rejectConnectionFailure(
        new Error(
          diagnostic?.signal.reason === 'COMMAND_TIMEOUT'
            ? 'SSH_DIAGNOSTIC_TIMEOUT'
            : diagnostic?.signal.reason === 'PROFILE_EXPIRED'
              ? 'PROFILE_EXPIRED'
              : 'SSH_DIAGNOSTIC_CANCELLED',
        ),
      );
      connection.destroy();
    };
    diagnostic?.signal.addEventListener('abort', abort, { once: true });
    const abortExternal = () => {
      rejectConnectionFailure(new Error('SSH operation timeout'));
      connection.destroy();
    };
    externalSignal?.addEventListener('abort', abortExternal, { once: true });
    connection.once('close', () => rejectConnectionFailure(new Error('SSH transport closed')));

    const ready = new Promise<void>((resolve) => {
      connection.once('ready', resolve);
      connection.connect(config);
    });

    try {
      await Promise.race([ready, connectionFailure]);
      connectionMs = Date.now() - start;
      commandStarted = Date.now();
      const result = await Promise.race([
        this.executeShell(connection, preparedCommands),
        connectionFailure,
      ]);
      ok = true;
      return [result];
    } catch (error) {
      timeout = error instanceof Error && /timeout/i.test(error.message);
      throw error;
    } finally {
      releaseHostLease?.();
      diagnostic?.signal.removeEventListener('abort', abort);
      externalSignal?.removeEventListener('abort', abortExternal);
      // Sessao cancelada/timeout e DESTRUIDA (nao apenas `end()`): libera o socket e a vaga do sshd do equipamento.
      if (diagnostic || externalSignal?.aborted) connection.destroy();
      else connection.end();
      try {
        this.options.metrics?.({
          connectionMs,
          commandMs: commandStarted === null ? null : Date.now() - commandStarted,
          totalMs: Date.now() - start,
          ok,
          timeout,
          retries: 0,
        });
      } catch {
        /* Observability must not affect a completed SSH operation. */
      }
    }
  }

  private executeShell(connection: Client, commands: string[]): Promise<CommandResult> {
    const contextIndex = this.options.contextCommand
      ? commands.indexOf(this.options.contextCommand.trim())
      : -1;
    const interactivePromptGuard = this.options.abortOnInteractivePrompt === true;
    const commandErrorGuard = this.options.abortOnCommandError === true;
    const promptCompletionGuard = this.options.requirePromptCompletion === true;
    return new Promise((resolve, reject) => {
      connection.shell({ term: 'vt100', rows: 200, cols: 240 }, (error, stream: ClientChannel) => {
        if (error) {
          reject(this.safeError(error));
          return;
        }

        let stdout = '';
        let stderr = '';
        let settled = false;
        let declinedInitialPasswordChange = false;
        let exiting = false;
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        /** Indice do PROXIMO comando a enviar; 0 = nada enviado ainda. */
        let commandIndex = 0;
        let conditionalInterfaceAdded = false;
        /** Offset em stdout onde o comando atual comecou (echo + saida). */
        let commandStartOffset = 0;

        const timeout = setTimeout(
          () => {
            if (settled) return;
            if (this.options.diagnostic) {
              failDiagnostic('SSH_DIAGNOSTIC_TIMEOUT');
              return;
            }
            settled = true;
            if (idleTimer) clearTimeout(idleTimer);
            stream.close();
            reject(new Error('SSH command timeout'));
          },
          this.options.shellTimeoutMs ?? (this.options.readyTimeout ?? 8_000) + 7_000,
        );

        const initialPasswordPrompt =
          /(initial password poses security risks|password needs to be changed|change now\?\s*\[y\/n\]\s*:)/i;
        /**
         * Prompt de linha de comando reconhecido no FIM da linha:
         *
         *  - Huawei VRP: `<HOST>` (user view) e `[HOST]` (system view);
         *  - Juniper Junos: `usuario@host>` (operational) e `usuario@host#`
         *    (configuration).
         *
         * O Junos EXIGE o formato `algo@algo` antes do `>`/`#`. Sem essa
         * ancora, `/[#>]$/` casaria com saida comum (uma linha de texto
         * terminada em `>`, um `#` em comentario), fazendo o cliente achar que
         * o comando terminou e enviar o proximo cedo demais.
         */
        const cliPrompt =
          /(?:^|[\r\n])\s*(?:<[^>\r\n]+>|\[[^\]\r\n]+\]|[A-Za-z0-9._-]+@[A-Za-z0-9._-]+[>#])\s*$/;
        const quitSequence =
          this.options.exitMode === 'return-quit'
            ? 'return\r\nquit\r\n'
            : this.options.contextCommand
              ? 'quit\r\nquit\r\n'
              : 'quit\r\n';
        const idleMs = this.options.commandIdleMs ?? 2_500;
        const promptIdleMs = this.options.promptIdleMs ?? 10_000;
        const diagnostic = this.options.diagnostic;
        const captureOutput = (): void => {
          diagnostic?.onOutput?.(
            stripVTControlCharacters(stdout).split(this.options.password).join('[REMOVIDO]'),
          );
        };
        const failDiagnostic = (message: string): void => {
          if (settled) return;
          try {
            captureOutput();
          } catch {
            message = 'SSH_DIAGNOSTIC_AUDIT_FAILED';
          }
          settled = true;
          clearTimeout(timeout);
          clearIdle();
          stream.close();
          reject(new Error(message));
        };

        const clearIdle = (): void => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
        };

        /**
         * Escrita interrompida: nada mais e enviado ao equipamento (em especial
         * o `commit`) e o estado fisico passa a ser INDETERMINADO. Encerrar o
         * canal NAO e prova de que a configuracao candidata foi descartada.
         */
        const abortWrite = (message: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          clearIdle();
          stream.close();
          reject(new Error(message));
        };

        // O VRP ABORTA a saida que ainda esta sendo impressa quando recebe o
        // PROXIMO comando. Por isso a lista e enviada UMA POR VEZ: cada comando
        // so vai depois que o prompt do comando anterior volta.
        const armIdle = (): void => {
          clearIdle();
          idleTimer = setTimeout(
            () => {
              if (diagnostic) {
                failDiagnostic('SSH_DIAGNOSTIC_INCOMPLETE');
                return;
              }
              // ESCRITA: silencio NAO e conclusao. Sem o prompt normal nao ha
              // como afirmar que o comando terminou — a sequencia para aqui.
              if (promptCompletionGuard) {
                abortWrite('SSH_PROMPT_NOT_CONFIRMED');
                return;
              }
              advance();
            },
            promptCompletionGuard ? promptIdleMs : idleMs,
          );
        };

        // EXITING/DONE: so depois do ULTIMO comando terminar.
        const sendQuit = (): void => {
          if (exiting || settled) return;
          exiting = true;
          clearIdle();
          if (diagnostic) {
            try {
              captureOutput();
            } catch {
              failDiagnostic('SSH_DIAGNOSTIC_AUDIT_FAILED');
              return;
            }
            settled = true;
            clearTimeout(timeout);
            // The final approved prompt is completion evidence. Do not race it with
            // a remote transport disconnect caused by closing the shell channel.
            resolve({ stdout, stderr, exitCode: 0 });
            stream.close();
            return;
          }
          stream.end(quitSequence);
        };

        /**
         * Proximo passo: ainda ha comando -> envia SOMENTE ele e espera o
         * prompt; acabaram -> envia o quitSequence.
         */
        const advance = (): void => {
          if (settled || exiting) return;
          clearIdle();
          if (commandIndex >= commands.length) {
            sendQuit();
            return;
          }
          const command = commands[commandIndex] ?? '';
          if (diagnostic) {
            try {
              diagnostic.onCommand(command);
            } catch {
              failDiagnostic('SSH_DIAGNOSTIC_AUDIT_FAILED');
              return;
            }
          }
          commandStartOffset = stdout.length;
          stream.write(`${command}\r\n`);
          commandIndex += 1;
          armIdle();
        };

        /**
         * O comando ATUAL terminou? Aceita apenas um prompt que apareca depois
         * do echo do proprio comando (nunca um prompt antigo) e somente com o
         * stdout recebido depois do envio dele.
         */
        const commandFinished = (): boolean => {
          if (commandIndex === 0 || exiting) return false;
          const current = commands[commandIndex - 1] ?? '';
          const slice = stdout.slice(commandStartOffset);
          if (current.length > 0 && !slice.includes(current)) return false;
          return cliPrompt.test(slice);
        };

        const onCommandOutput = (): void => {
          if (settled || exiting) return;
          if (!commandFinished()) {
            armIdle();
            return;
          }
          // (Erro de CLI ja foi detectado em `handleStdout`, antes de qualquer
          // avanco: aqui o comando terminou com prompt normal.)
          if (diagnostic) {
            const command = commands[commandIndex - 1]!;
            const output = stripVTControlCharacters(stdout.slice(commandStartOffset));
            if (
              command === TEMPORARY_DIAGNOSTIC_PAGING &&
              !confirmedDiagnosticPreparation(output, diagnostic.initialPrompt)
            ) {
              failDiagnostic('SSH_DIAGNOSTIC_PREPARATION_UNCONFIRMED');
              return;
            }
            try {
              diagnostic.onCommandComplete?.({
                command,
                stdout: output.split(this.options.password).join('[REMOVIDO]'),
                completedAt: new Date().toISOString(),
              });
            } catch {
              failDiagnostic('SSH_DIAGNOSTIC_AUDIT_FAILED');
              return;
            }
            if (diagnostic.interfaceAfterVsi) {
              try {
                const next = diagnostic.interfaceAfterVsi({
                  command,
                  stdout: output.split(this.options.password).join('[REMOVIDO]'),
                  completedAt: new Date().toISOString(),
                });
                if (next !== null) {
                  if (
                    conditionalInterfaceAdded ||
                    commandIndex !== commands.length ||
                    !/^display vsi name [A-Za-z0-9_.:-]{1,64} verbose$/.test(command) ||
                    !/^display interface [A-Za-z][A-Za-z0-9/.-]{1,63}$/.test(next) ||
                    !diagnostic.allowedCommands.includes(next) ||
                    commands.includes(next)
                  )
                    throw new Error('CONDITIONAL_COMMAND_BLOCKED');
                  commands.push(next);
                  conditionalInterfaceAdded = true;
                }
              } catch {
                failDiagnostic('SSH_DIAGNOSTIC_POLICY_BLOCKED');
                return;
              }
            }
          }
          advance();
        };

        const handleStdout = (chunk: string): void => {
          if (settled) return;
          if (diagnostic && Buffer.byteLength(stdout + stderr + chunk) > diagnostic.outputBytes) {
            failDiagnostic('SSH_DIAGNOSTIC_OUTPUT_LIMIT');
            return;
          }
          stdout += chunk;
          // ESCRITA: prompt interativo em QUALQUER ponto (inclusive antes do
          // primeiro comando) = abortar sem responder. Nenhum byte novo vai
          // para o canal depois disto.
          if (
            interactivePromptGuard &&
            !diagnostic &&
            !exiting &&
            INTERACTIVE_PROMPT.test(stdout.slice(-400))
          ) {
            abortWrite('SSH_INTERACTIVE_PROMPT_BLOCKED');
            return;
          }
          // ESCRITA: erro de CLI detectado no acumulado — vale tambem quando o
          // texto do erro chega dividido em varios chunks SSH. A sequencia para
          // ANTES do `commit`.
          if (commandErrorGuard && !diagnostic && commandIndex > 0) {
            if (CLI_ERROR.test(stdout.slice(commandStartOffset))) {
              abortWrite('SSH_COMMAND_REJECTED');
              return;
            }
          }
          if (diagnostic) {
            const slice = stripVTControlCharacters(stdout.slice(commandStartOffset));
            // Exact, noninteractive notice observed on BHE-VTA, only before the first command.
            // Unknown password text and any interactive suffix remain blocked.
            const passwordText =
              commandIndex === 0
                ? slice
                    .split(/\r?\n/)
                    .map((line, index, lines) => {
                      const pending = line.replace(/\r$/, '');
                      return line === diagnosticLoginNotice ||
                        (index === lines.length - 1 && diagnosticLoginNotice.startsWith(pending))
                        ? ''
                        : line;
                    })
                    .join('\n')
                : slice;
            // Empty diagnostic sessions cannot write anything, including context/preparation.
            // Let a passive banner observation distinguish notices from credential prompts.
            const passwordInteraction =
              commands.length === 0
                ? initialPasswordPrompt.test(slice) ||
                  /(?:^|[\r\n])[^\r\n]*password[^\r\n]*[:?]\s*$/i.test(slice)
                : /password/i.test(passwordText);
            if (
              passwordInteraction ||
              /----\s*More\s*----|--More--|\[Y\/N\]|\(y\/n\)|^\s*(?:Error:|%\s*Error)/im.test(slice)
            ) {
              failDiagnostic('SSH_DIAGNOSTIC_INTERACTION_OR_ERROR');
              return;
            }
            const last = slice.trimEnd().split(/\r?\n/).at(-1)?.trim() ?? '';
            if (/^(?:<[^>]+>|\[[^\]]+\])$/.test(last)) {
              const expected =
                commandIndex === 0 || (contextIndex >= 0 && commandIndex <= contextIndex)
                  ? diagnostic.initialPrompt
                  : diagnostic.expectedPrompt;
              if (last !== expected) {
                failDiagnostic('SSH_DIAGNOSTIC_CONTEXT_MISMATCH');
                return;
              }
            }
          }

          if (
            !promptCompletionGuard &&
            !declinedInitialPasswordChange &&
            initialPasswordPrompt.test(stdout)
          ) {
            declinedInitialPasswordChange = true;
            stream.write('N\r\n');
            return;
          }

          // WAIT_INITIAL_PROMPT: nada foi enviado ainda.
          if (commandIndex === 0) {
            if (!exiting && cliPrompt.test(stdout)) advance();
            return;
          }

          onCommandOutput();
        };

        stream.setEncoding('utf8');
        stream.on('data', (data: string | Buffer) => handleStdout(data.toString()));
        stream.stderr.setEncoding('utf8');
        stream.stderr.on('data', (data: string | Buffer) => {
          if (diagnostic) {
            failDiagnostic('SSH_DIAGNOSTIC_STDERR');
            return;
          }
          stderr += data.toString();
        });

        stream.once('close', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          clearIdle();
          if (diagnostic) {
            try {
              captureOutput();
            } catch {
              reject(new Error('SSH_DIAGNOSTIC_AUDIT_FAILED'));
              return;
            }
          }
          if (diagnostic && !exiting) {
            reject(new Error('SSH_DIAGNOSTIC_INCOMPLETE'));
            return;
          }
          resolve({ stdout, stderr, exitCode: 0 });
        });

        stream.once('error', (streamError: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          reject(this.safeError(streamError));
        });
      });
    });
  }

  /**
   * Executa UM comando pelo canal `exec` (sem shell interativo, sem prompt).
   *
   * Necessario para equipamentos cujo CLI nao responde ao shell de canal cru do
   * ssh2 — o RouterOS imprime banner/ajuda e pede posicao de cursor (ESC[6n)
   * sem nunca devolver prompt. `contextCommand` nao se aplica: cada `exec` e um
   * processo independente no equipamento.
   */
  async executeExec(host: string, command: string): Promise<CommandResult> {
    const start = Date.now();
    if (this.options.diagnostic) throw new Error('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    const normalized = command.trim();
    if (!normalized || normalized.length > 512 || /[\r\n\0]/.test(normalized)) {
      throw new Error('SSH command rejected');
    }
    let connectionMs: number | null = null,
      commandStarted: number | null = null,
      ok = false,
      timeout = false;
    const hostGate = this.options.hostGate;
    const gate = hostGate ? (hostGate.gate ?? getSharedSshHostGate()) : null;
    let releaseHostLease: (() => void) | null = null;
    if (hostGate && gate) {
      releaseHostLease = gate.tryAcquire(hostGate.key, hostGate.limit);
      if (!releaseHostLease) throw new SshHostBusyError(hostGate.key);
    }
    const externalSignal = this.options.signal;
    if (externalSignal?.aborted) {
      releaseHostLease?.();
      throw new Error('SSH operation timeout');
    }
    const connection = new Client();
    let rejectConnectionFailure: (error: Error) => void = () => undefined;
    const connectionFailure = new Promise<never>((_resolve, reject) => {
      rejectConnectionFailure = reject;
    });
    connection.on('error', (error) => rejectConnectionFailure(this.safeError(error)));
    const abortExternal = () => {
      rejectConnectionFailure(new Error('SSH operation timeout'));
      connection.destroy();
    };
    externalSignal?.addEventListener('abort', abortExternal, { once: true });
    connection.once('close', () => rejectConnectionFailure(new Error('SSH transport closed')));
    const ready = new Promise<void>((resolve) => {
      connection.once('ready', resolve);
      connection.connect(this.connectConfig(host));
    });
    const timeoutMs =
      this.options.execTimeoutMs ??
      this.options.shellTimeoutMs ??
      (this.options.readyTimeout ?? 8_000) + 7_000;
    try {
      await Promise.race([ready, connectionFailure]);
      connectionMs = Date.now() - start;
      commandStarted = Date.now();
      const result = await Promise.race([
        this.executeExecChannel(connection, normalized, timeoutMs),
        connectionFailure,
      ]);
      ok = true;
      return result;
    } catch (error) {
      timeout = error instanceof Error && /timeout/i.test(error.message);
      throw error;
    } finally {
      releaseHostLease?.();
      externalSignal?.removeEventListener('abort', abortExternal);
      if (externalSignal?.aborted) connection.destroy();
      else connection.end();
      try {
        this.options.metrics?.({
          connectionMs,
          commandMs: commandStarted === null ? null : Date.now() - commandStarted,
          totalMs: Date.now() - start,
          ok,
          timeout,
          retries: 0,
        });
      } catch {
        /* Observability must not affect a completed SSH operation. */
      }
    }
  }

  private executeExecChannel(
    connection: Client,
    command: string,
    timeoutMs: number,
  ): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (settle: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        settle();
      };
      connection.exec(command, (error, stream: ClientChannel) => {
        if (error) {
          finish(() => reject(this.safeError(error)));
          return;
        }
        let stdout = '';
        let stderr = '';
        timer = setTimeout(() => {
          finish(() => {
            stream.close();
            reject(new Error('SSH command timeout'));
          });
        }, timeoutMs);
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string | Buffer) => {
          stdout += chunk.toString();
        });
        stream.stderr.setEncoding('utf8');
        stream.stderr.on('data', (chunk: string | Buffer) => {
          stderr += chunk.toString();
        });
        stream.once('close', (code?: number | null) => {
          finish(() => resolve({ stdout, stderr, exitCode: typeof code === 'number' ? code : 0 }));
        });
        stream.once('error', (streamError: Error) => {
          finish(() => reject(this.safeError(streamError)));
        });
      });
    });
  }

  private connectConfig(host: string): ConnectConfig {
    const keepaliveInterval = Math.max(0, Math.floor(this.options.keepaliveIntervalMs ?? 0));
    return {
      host,
      port: this.options.port,
      username: this.options.username,
      password: this.options.password,
      readyTimeout: this.options.readyTimeout ?? 8_000,
      ...(keepaliveInterval > 0
        ? { keepaliveInterval, keepaliveCountMax: this.options.keepaliveCountMax ?? 2 }
        : {}),
    };
  }

  private safeError(error: Error & { code?: unknown; level?: unknown }): Error {
    const code = String(error.code ?? '').toLowerCase();
    const level = String(error.level ?? '').toLowerCase();
    const message = String(error.message ?? '').toLowerCase();
    if (code.includes('auth') || level.includes('auth') || message.includes('authentication')) {
      return new Error('SSH authentication failed');
    }
    if (
      code.includes('timeout') ||
      level.includes('timeout') ||
      message.includes('timeout') ||
      message.includes('timed out')
    )
      return new Error('SSH connection timeout');
    if (
      code.includes('refused') ||
      message.includes('refused') ||
      message.includes('unreachable')
    ) {
      return new Error('SSH host is unreachable');
    }
    return new Error('SSH transport failed');
  }
}
