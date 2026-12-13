import { createHash, timingSafeEqual } from 'node:crypto';
import { Client, type ConnectConfig } from 'ssh2';
import { assertDdosLiberarCommand } from './juniper-ddos-liberar-parser';

/**
 * Sessão SSH Junos por canal EXEC (não interativo) para o `ddos_liberar.py`.
 *
 * Por que `exec` e não o shell interativo do `SshClientImpl`:
 *  - nada é DIGITADO no equipamento além do comando: o stdin do canal é
 *    fechado (EOF) logo após abrir. Se o script, por qualquer motivo, pedir
 *    entrada, recebe EOF — nunca um `quit`, `y` ou nome de cliente;
 *  - sem PTY o Junos não pagina (`---(more)---`), então nenhuma tecla precisa
 *    ser enviada para continuar a saída;
 *  - não há prompt a reconhecer, nem `quit` ao final.
 *
 * Cada comando passa pela allowlist fechada (`assertDdosLiberarCommand`) aqui
 * dentro, além de já ter passado no serviço (defesa em profundidade).
 *
 * Autenticação: SOMENTE chave pública (Ed25519 dedicada). O cliente não tem
 * senha, não tenta `keyboard-interactive`, não usa agente e não tem fallback:
 * se o equipamento recusar a chave, a sessão falha com `AUTH_FAILED`.
 *
 * Host key: verificação ESTRITA e obrigatória. Só o algoritmo `ssh-ed25519` é
 * negociado e a impressão digital precisa ser igual à fixada.
 */

export interface JunosExecTarget {
  host: string;
  port: number;
  username: string;
  /** Conteúdo da chave privada Ed25519 (lido do arquivo no momento da coleta). */
  privateKey: Buffer;
  /** `SHA256:<base64 sem padding>` da host key Ed25519 do equipamento (obrigatório). */
  hostKeySha256: string;
}

export interface JunosExecResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export type JunosExecErrorCode =
  | 'AUTH_FAILED'
  | 'HOST_KEY_MISMATCH'
  | 'SSH_UNAVAILABLE'
  | 'TIMEOUT'
  | 'OUTPUT_TOO_LARGE';

export class JunosExecError extends Error {
  constructor(
    readonly code: JunosExecErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'JunosExecError';
  }
}

export interface JunosExecSessionOptions {
  /** Tempo total da sessão (conexão + comandos). */
  timeoutMs: number;
  readyTimeoutMs: number;
  /** Limite de bytes por comando (stdout + stderr); acima disso a sessão é abortada. */
  maxOutputBytes: number;
}

export type JunosExec = (command: string) => Promise<JunosExecResult>;

/** Única host key aceita: a fixada é Ed25519 (impede o servidor de oferecer outro tipo). */
const HOST_KEY_ALGORITHMS = ['ssh-ed25519'] as const;

/** Abre UMA conexão, entrega um `exec` controlado ao chamador e sempre fecha ao final. */
export type JunosExecSessionFactory = <T>(
  target: JunosExecTarget,
  work: (exec: JunosExec) => Promise<T>,
) => Promise<T>;

function fingerprintOf(key: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
}

function sameFingerprint(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected.replace(/=+$/, ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'Falha SSH sem detalhe').slice(0, 240);
}

export function createJunosExecSessionFactory(options: JunosExecSessionOptions): JunosExecSessionFactory {
  return async <T>(target: JunosExecTarget, work: (exec: JunosExec) => Promise<T>): Promise<T> => {
    const connection = new Client();
    let hostKeyRejected = false;
    let failSession: (error: JunosExecError) => void = () => undefined;
    const sessionFailure = new Promise<never>((_resolve, reject) => {
      failSession = reject;
    });
    sessionFailure.catch(() => undefined);

    const timer = setTimeout(() => {
      failSession(new JunosExecError('TIMEOUT', 'Tempo esgotado na consulta ao Juniper'));
      connection.destroy();
    }, options.timeoutMs);

    connection.on('error', (error: Error & { level?: string }) => {
      failSession(
        hostKeyRejected
          ? new JunosExecError('HOST_KEY_MISMATCH', 'Chave SSH do equipamento diferente da fixada')
          : error.level === 'client-authentication'
            ? new JunosExecError('AUTH_FAILED', 'O equipamento recusou a chave SSH dedicada (sem fallback para senha)')
            : new JunosExecError('SSH_UNAVAILABLE', safeMessage(error)),
      );
    });
    connection.once('close', () =>
      failSession(new JunosExecError('SSH_UNAVAILABLE', 'Conexão SSH encerrada pelo equipamento')),
    );

    if (!target.hostKeySha256) {
      clearTimeout(timer);
      throw new JunosExecError('HOST_KEY_MISMATCH', 'Host key do equipamento não fixada: conexão recusada');
    }
    const pinnedHostKey = target.hostKeySha256;
    const config: ConnectConfig = {
      host: target.host,
      port: target.port,
      username: target.username,
      privateKey: target.privateKey,
      // Só publickey: nenhum outro método é tentado (nem `none`, senha ou teclado).
      authHandler: ['publickey'],
      tryKeyboard: false,
      // sem `agent`: nenhuma identidade além da chave dedicada.
      readyTimeout: options.readyTimeoutMs,
      keepaliveInterval: 5_000,
      keepaliveCountMax: 2,
      algorithms: { serverHostKey: [...HOST_KEY_ALGORITHMS] },
      hostVerifier: (key: Buffer) => {
        const matches = sameFingerprint(fingerprintOf(key), pinnedHostKey);
        hostKeyRejected = !matches;
        return matches;
      },
    };

    const exec: JunosExec = (command) => {
      assertDdosLiberarCommand(command);
      const run = new Promise<JunosExecResult>((resolve, reject) => {
        // Sem `pty`: canal não interativo.
        connection.exec(command, (error, stream) => {
          if (error) {
            reject(new JunosExecError('SSH_UNAVAILABLE', safeMessage(error)));
            return;
          }
          // EOF imediato no stdin: o script nunca recebe entrada.
          stream.end();
          let stdout = '';
          let stderr = '';
          let bytes = 0;
          let exitCode: number | null = null;
          let aborted = false;
          const account = (chunk: Buffer): boolean => {
            bytes += chunk.length;
            if (bytes > options.maxOutputBytes && !aborted) {
              aborted = true;
              stream.close();
              reject(new JunosExecError('OUTPUT_TOO_LARGE', 'Saída acima do limite configurado'));
            }
            return !aborted;
          };
          stream.on('data', (chunk: Buffer) => {
            if (account(chunk)) stdout += chunk.toString('utf8');
          });
          stream.stderr.on('data', (chunk: Buffer) => {
            if (account(chunk)) stderr += chunk.toString('utf8');
          });
          stream.on('exit', (code: number | null) => {
            exitCode = typeof code === 'number' ? code : null;
          });
          stream.on('close', () => {
            if (!aborted) resolve({ command, stdout, stderr, exitCode });
          });
        });
      });
      return Promise.race([run, sessionFailure]);
    };

    try {
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          connection.once('ready', resolve);
          try {
            connection.connect(config);
          } catch {
            // O ssh2 recusa a chave localmente (formato/cifrada). A mensagem dele não é repassada.
            reject(new JunosExecError('AUTH_FAILED', 'Chave privada dedicada recusada pelo cliente SSH'));
          }
        }),
        sessionFailure,
      ]);
      return await Promise.race([work(exec), sessionFailure]);
    } finally {
      clearTimeout(timer);
      connection.end();
    }
  };
}
