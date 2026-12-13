import { isIP } from 'node:net';
import {
  JUNIPER_DDOS_LIBERAR_COMMAND,
  type JuniperDdosLiberarBlockedReason,
  type JuniperDdosLiberarChangeDto,
  type JuniperDdosLiberarChangesDto,
  type JuniperDdosLiberarCollectionDto,
  type JuniperDdosLiberarRow,
  type JuniperDdosLiberarErrorCode,
  type JuniperDdosLiberarFailureDto,
  type JuniperDdosLiberarStatusDto,
} from '@gmj/shared';
import {
  DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
  JuniperDdosLiberarCommandError,
  REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256,
  assertDdosLiberarCommand,
  assertDdosLiberarScriptPath,
  buildDdosLiberarChecksumCommand,
  parseDdosLiberarOutput,
  parseJunosSha256,
} from './juniper-ddos-liberar-parser';
import { JunosExecError, type JunosExecSessionFactory } from './junos-exec-session';
import { PrivateKeyFileError, assertPrivateKeyPath, readDedicatedPrivateKey } from './ssh-private-key-file';

/**
 * Consulta SOMENTE LEITURA ao `ddos_liberar.py` do Juniper (seção DoS/DDoS).
 *
 * Garantias:
 *  - DESLIGADA por padrão. Só executa com tudo configurado: `..._ENABLED=true`,
 *    o SHA-256 da versão REVISADA do script (igual ao fixado no código), o
 *    destino SSH, o caminho da chave dedicada e a host key fixada;
 *  - autenticação SOMENTE por chave Ed25519 dedicada (arquivo no servidor).
 *    Não usa o inventário nem o cofre de senhas do NetVision, e não existe
 *    fallback para senha;
 *  - antes de cada execução confere o hash do script no equipamento; se o
 *    arquivo mudou, NÃO executa (`SCRIPT_CHANGED`);
 *  - envia apenas `op ddos_liberar.py` (sem argumentos), por canal exec com
 *    stdin fechado;
 *  - só por pedido manual: sem polling, sem execução na subida da API;
 *  - uma coleta por vez e intervalo mínimo entre coletas;
 *  - resultado só em memória (sem migration, sem escrita em banco);
 *  - não importa nada de mitigação/AUTO/executor e não altera estado de rede.
 */

export const DEFAULT_DDOS_LIBERAR_SSH_PORT = 2222;
export const DEFAULT_DDOS_LIBERAR_DEVICE_LABEL = 'BHE-VTA-MX204-BGP-01';

export interface JuniperDdosLiberarConfig {
  enabled: boolean;
  /** Nome exibido na tela (não é usado para localizar o equipamento). */
  deviceLabel: string;
  sshHost: string | null;
  sshPort: number;
  sshUsername: string | null;
  /** Caminho ABSOLUTO da chave privada Ed25519 dedicada (o conteúdo nunca fica na configuração). */
  privateKeyPath: string | null;
  /** SHA-256 (hex minúsculo) da versão revisada do script; null = não informada. */
  reviewedScriptSha256: string | null;
  scriptPath: string;
  /** `SHA256:<base64>` da host key Ed25519 do equipamento; null = não fixada (bloqueia). */
  hostKeySha256: string | null;
  cooldownMs: number;
  /** Limite da evidência guardada/exibida (a saída inteira ainda é lida até `maxOutputBytes` do executor). */
  evidenceBytes: number;
  /** Erro de configuração (ENV malformada): bloqueia a consulta sem derrubar a API. */
  configError?: string | null;
}

export class JuniperDdosLiberarConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JuniperDdosLiberarConfigError';
  }
}

function boundedInt(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new JuniperDdosLiberarConfigError(`${name} fora da faixa ${min}..${max}`);
  }
  return value;
}

const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const JUNOS_USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Lê a configuração do ambiente. Valor malformado = erro (falha fechada e visível). */
export function loadJuniperDdosLiberarConfig(
  env: Record<string, string | undefined> = process.env,
): JuniperDdosLiberarConfig {
  const value = (name: string): string | null => env[name]?.trim() || null;

  const sha = value('DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256')?.toLowerCase() ?? null;
  if (sha !== null && !/^[0-9a-f]{64}$/.test(sha)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256 deve ter 64 hexadecimais');
  }
  if (sha !== null && sha !== REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256) {
    throw new JuniperDdosLiberarConfigError(
      'DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256 não corresponde à versão revisada nesta release',
    );
  }

  const hostKey = value('DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256');
  if (hostKey !== null && !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(hostKey)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256 deve ser SHA256:<base64>');
  }

  const scriptPath = value('DDOS_JUNIPER_LIBERAR_SCRIPT_PATH') ?? DEFAULT_DDOS_LIBERAR_SCRIPT_PATH;
  try {
    assertDdosLiberarScriptPath(scriptPath);
  } catch {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SCRIPT_PATH fora da allowlist');
  }

  const sshHost = value('DDOS_JUNIPER_LIBERAR_SSH_HOST');
  if (sshHost !== null && isIP(sshHost) === 0 && !HOSTNAME.test(sshHost)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SSH_HOST inválido');
  }

  const sshUsername = value('DDOS_JUNIPER_LIBERAR_SSH_USERNAME');
  if (sshUsername !== null && !JUNOS_USERNAME.test(sshUsername)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SSH_USERNAME inválido');
  }
  if (sshUsername === 'root') {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SSH_USERNAME não pode ser root');
  }

  const privateKeyPath = value('DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH');
  if (privateKeyPath !== null) {
    if (/-----BEGIN|PRIVATE KEY/.test(privateKeyPath) || privateKeyPath.length > 1024) {
      // Proteção contra colar o CONTEÚDO da chave na variável: só o caminho é aceito.
      throw new JuniperDdosLiberarConfigError(
        'DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH deve conter só o caminho do arquivo',
      );
    }
    try {
      assertPrivateKeyPath(privateKeyPath);
    } catch {
      throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH deve ser absoluto');
    }
  }

  const deviceLabel = value('DDOS_JUNIPER_LIBERAR_DEVICE_LABEL') ?? DEFAULT_DDOS_LIBERAR_DEVICE_LABEL;
  if (!/^[A-Za-z0-9 ._:-]{1,80}$/.test(deviceLabel)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_DEVICE_LABEL inválido');
  }

  return {
    enabled: env.DDOS_JUNIPER_LIBERAR_ENABLED === 'true',
    deviceLabel,
    sshHost,
    sshPort: boundedInt('DDOS_JUNIPER_LIBERAR_SSH_PORT', env.DDOS_JUNIPER_LIBERAR_SSH_PORT, DEFAULT_DDOS_LIBERAR_SSH_PORT, 1, 65_535),
    sshUsername,
    privateKeyPath,
    reviewedScriptSha256: sha,
    scriptPath,
    hostKeySha256: hostKey,
    cooldownMs:
      boundedInt('DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS', env.DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS, 30, 10, 3_600) *
      1_000,
    evidenceBytes: 64 * 1024,
  };
}

/**
 * Versão tolerante para a subida da API: ENV malformada NÃO derruba o processo
 * (a API atende todo o resto); a consulta fica bloqueada com `CONFIG_INVALID`.
 */
export function loadJuniperDdosLiberarConfigSafe(
  env: Record<string, string | undefined> = process.env,
): JuniperDdosLiberarConfig {
  try {
    return loadJuniperDdosLiberarConfig(env);
  } catch (error) {
    return {
      enabled: false,
      deviceLabel: DEFAULT_DDOS_LIBERAR_DEVICE_LABEL,
      sshHost: null,
      sshPort: DEFAULT_DDOS_LIBERAR_SSH_PORT,
      sshUsername: null,
      privateKeyPath: null,
      reviewedScriptSha256: null,
      scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
      hostKeySha256: null,
      cooldownMs: 30_000,
      evidenceBytes: 64 * 1024,
      configError: error instanceof Error ? error.message : 'Configuração inválida',
    };
  }
}

export function blockedReasonsOf(config: JuniperDdosLiberarConfig): JuniperDdosLiberarBlockedReason[] {
  const reasons: JuniperDdosLiberarBlockedReason[] = [];
  if (config.configError) reasons.push('CONFIG_INVALID');
  if (!config.enabled) reasons.push('DISABLED');
  if (config.reviewedScriptSha256 !== REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256) reasons.push('SCRIPT_NOT_REVIEWED');
  if (!config.sshHost || !config.sshUsername) reasons.push('TARGET_NOT_CONFIGURED');
  if (!config.privateKeyPath) reasons.push('PRIVATE_KEY_NOT_CONFIGURED');
  if (!config.hostKeySha256) reasons.push('HOST_KEY_NOT_PINNED');
  return reasons;
}

export interface JuniperDdosLiberarLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export class JuniperDdosLiberarBlockedError extends Error {
  constructor(readonly reasons: JuniperDdosLiberarBlockedReason[]) {
    super('Consulta ao ddos_liberar bloqueada');
    this.name = 'JuniperDdosLiberarBlockedError';
  }
}

export class JuniperDdosLiberarCooldownError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Aguarde o intervalo mínimo entre atualizações');
    this.name = 'JuniperDdosLiberarCooldownError';
  }
}

class CollectionFailure extends Error {
  constructor(
    readonly code: JuniperDdosLiberarErrorCode,
    message: string,
    readonly rawOutput: string | null = null,
  ) {
    super(message);
  }
}

interface Requester {
  username: string;
}

/** Resultado de UMA coleta (manual ou agendada), entregue aos ouvintes depois de registrado no estado. */
export type JuniperDdosLiberarCollectionOutcome =
  | { ok: true; collection: JuniperDdosLiberarCollectionDto }
  | { ok: false; failure: JuniperDdosLiberarFailureDto };

export type JuniperDdosLiberarCollectionListener = (outcome: JuniperDdosLiberarCollectionOutcome) => Promise<void> | void;

/**
 * Diferenças entre duas coletas, comparando os valores LITERAIS por
 * (cliente, interface). Nada é interpretado: só "era X, agora é Y".
 */
export function diffDdosLiberarRows(
  previous: readonly JuniperDdosLiberarRow[],
  current: readonly JuniperDdosLiberarRow[],
): JuniperDdosLiberarChangeDto[] {
  const key = (row: JuniperDdosLiberarRow) => `${row.cliente} ${row.interface}`;
  const before = new Map(previous.map((row) => [key(row), row]));
  const after = new Map(current.map((row) => [key(row), row]));
  const items: JuniperDdosLiberarChangeDto[] = [];
  for (const row of current) {
    const old = before.get(key(row));
    if (!old) {
      items.push({ cliente: row.cliente, interface: row.interface, kind: 'ADDED', from: null, to: row.situacao });
      continue;
    }
    if (old.situacao !== row.situacao) {
      items.push({ cliente: row.cliente, interface: row.interface, kind: 'SITUACAO', from: old.situacao, to: row.situacao });
    }
    if (old.modo !== row.modo) {
      items.push({ cliente: row.cliente, interface: row.interface, kind: 'MODO', from: old.modo, to: row.modo });
    }
  }
  for (const row of previous) {
    if (!after.has(key(row))) {
      items.push({ cliente: row.cliente, interface: row.interface, kind: 'REMOVED', from: row.situacao, to: null });
    }
  }
  return items;
}

export class JuniperDdosLiberarService {
  private lastSuccess: JuniperDdosLiberarCollectionDto | null = null;
  private lastFailure: JuniperDdosLiberarFailureDto | null = null;
  private changes: JuniperDdosLiberarChangesDto | null = null;
  private lastAttemptStartedMs: number | null = null;
  private lastAttemptAt: string | null = null;
  private inFlight: Promise<JuniperDdosLiberarStatusDto> | null = null;
  private readonly listeners: JuniperDdosLiberarCollectionListener[] = [];

  constructor(
    private readonly dependencies: {
      config: JuniperDdosLiberarConfig;
      session: JunosExecSessionFactory;
      /** Leitura da chave privada (padrão: arquivo, com as checagens de permissão). */
      readPrivateKey?: (path: string) => Promise<Buffer>;
      now?: () => number;
      log?: JuniperDdosLiberarLogger;
    },
  ) {}

  private now(): number {
    return this.dependencies.now?.() ?? Date.now();
  }

  /** Estado atual — NUNCA abre SSH nem lê a chave. */
  async status(): Promise<JuniperDdosLiberarStatusDto> {
    const { config } = this.dependencies;
    const blockedReasons = blockedReasonsOf(config);
    const state: JuniperDdosLiberarStatusDto['state'] =
      blockedReasons.length > 0
        ? 'BLOCKED'
        : this.lastAttemptAt === null
          ? 'NEVER_COLLECTED'
          : this.lastFailure && (!this.lastSuccess || this.lastFailure.at >= this.lastSuccess.finishedAt)
            ? 'FAILED'
            : 'OK';
    return {
      state,
      enabled: config.enabled,
      blockedReasons,
      command: JUNIPER_DDOS_LIBERAR_COMMAND,
      device: {
        label: config.deviceLabel,
        host: config.sshHost,
        port: config.sshPort,
        username: config.sshUsername,
      },
      authentication: 'PUBLICKEY',
      reviewedScriptSha256: config.reviewedScriptSha256,
      hostKeyPinned: config.hostKeySha256 !== null,
      running: this.inFlight !== null,
      cooldownRemainingSeconds: this.cooldownRemainingSeconds(),
      lastSuccess: this.lastSuccess,
      lastFailure: this.lastFailure,
      lastAttemptAt: this.lastAttemptAt,
      changes: this.changes,
    };
  }

  private cooldownRemainingSeconds(): number {
    if (this.lastAttemptStartedMs === null) return 0;
    const remaining = this.lastAttemptStartedMs + this.dependencies.config.cooldownMs - this.now();
    return remaining > 0 ? Math.ceil(remaining / 1_000) : 0;
  }

  /**
   * Atualização MANUAL. Pedido concorrente reaproveita a coleta em andamento
   * (nunca abre uma segunda sessão).
   */
  async refresh(requester: Requester | null): Promise<JuniperDdosLiberarStatusDto> {
    const blockedReasons = blockedReasonsOf(this.dependencies.config);
    if (blockedReasons.length > 0) throw new JuniperDdosLiberarBlockedError(blockedReasons);
    if (this.inFlight) return this.inFlight;
    const cooldown = this.cooldownRemainingSeconds();
    if (cooldown > 0) throw new JuniperDdosLiberarCooldownError(cooldown);

    this.lastAttemptStartedMs = this.now();
    this.inFlight = this.collect(requester?.username ?? null)
      .then(() => this.status())
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /**
   * Registra um ouvinte de coletas (ex.: monitor de transições). Falha do
   * ouvinte NUNCA afeta a coleta nem o estado da consulta.
   */
  onCollection(listener: JuniperDdosLiberarCollectionListener): void {
    this.listeners.push(listener);
  }

  /**
   * Coleta AGENDADA (monitor periódico): mesma consulta somente leitura, mesma
   * conferência de hash/host key, uma por vez (reaproveita a coleta em curso).
   * Não consome o intervalo mínimo do botão manual. Consulta bloqueada = nada
   * é executado (retorna null).
   */
  async collectScheduled(): Promise<JuniperDdosLiberarStatusDto | null> {
    if (blockedReasonsOf(this.dependencies.config).length > 0) return null;
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.collect('monitor')
      .then(() => this.status())
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  private async notify(outcome: JuniperDdosLiberarCollectionOutcome): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener(outcome);
      } catch {
        this.dependencies.log?.warn({ event: 'juniper-ddos-liberar', outcome: 'LISTENER_FAILED' }, 'ouvinte da coleta falhou');
      }
    }
  }

  private async collect(requestedBy: string | null): Promise<void> {
    const startedMs = this.now();
    const startedAt = new Date(startedMs).toISOString();
    this.lastAttemptAt = startedAt;
    try {
      const collection = await this.runCollection(startedMs, requestedBy);
      const previous = this.lastSuccess;
      if (previous) {
        this.changes = {
          comparedWith: previous.finishedAt,
          items: diffDdosLiberarRows(previous.parse.rows, collection.parse.rows),
        };
      }
      this.lastSuccess = collection;
      await this.notify({ ok: true, collection });
      this.dependencies.log?.info(
        {
          event: 'juniper-ddos-liberar',
          outcome: 'OK',
          requestedBy,
          rows: collection.parse.rows.length,
          parse: collection.parse.status,
          durationMs: collection.durationMs,
        },
        'consulta ddos_liberar concluída (somente leitura)',
      );
    } catch (error) {
      const failure =
        error instanceof CollectionFailure
          ? error
          : new CollectionFailure('INTERNAL_ERROR', 'Falha interna na consulta');
      this.lastFailure = {
        at: new Date(this.now()).toISOString(),
        code: failure.code,
        message: failure.message,
        requestedBy,
        rawOutput: failure.rawOutput,
      };
      this.dependencies.log?.warn(
        { event: 'juniper-ddos-liberar', outcome: failure.code, requestedBy },
        'consulta ddos_liberar falhou',
      );
      await this.notify({ ok: false, failure: this.lastFailure });
    }
  }

  private async readKey(): Promise<Buffer> {
    const { config } = this.dependencies;
    const read = this.dependencies.readPrivateKey ?? ((path: string) => readDedicatedPrivateKey(path));
    try {
      return await read(config.privateKeyPath!);
    } catch (error) {
      throw new CollectionFailure(
        'PRIVATE_KEY_UNAVAILABLE',
        error instanceof PrivateKeyFileError ? error.message : 'Chave privada dedicada indisponível',
      );
    }
  }

  private async runCollection(startedMs: number, requestedBy: string | null): Promise<JuniperDdosLiberarCollectionDto> {
    const { config, session } = this.dependencies;
    const checksumCommand = buildDdosLiberarChecksumCommand(config.scriptPath);
    assertDdosLiberarCommand(checksumCommand);
    assertDdosLiberarCommand(JUNIPER_DDOS_LIBERAR_COMMAND);
    const privateKey = await this.readKey();

    try {
      return await session(
        {
          host: config.sshHost!,
          port: config.sshPort,
          username: config.sshUsername!,
          privateKey,
          hostKeySha256: config.hostKeySha256!,
        },
        async (exec) => {
          // 1) Prova de que o script é a versão revisada.
          const checksum = await exec(checksumCommand);
          const actualSha = parseJunosSha256(checksum.stdout, config.scriptPath);
          if (!actualSha) {
            throw new CollectionFailure(
              'SCRIPT_CHECKSUM_UNAVAILABLE',
              'Não foi possível conferir o hash do script: execução não realizada',
              this.evidence(checksum.stdout + checksum.stderr).text,
            );
          }
          if (actualSha !== config.reviewedScriptSha256 || actualSha !== REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256) {
            throw new CollectionFailure(
              'SCRIPT_CHANGED',
              'O script no equipamento difere da versão revisada: execução não realizada',
              `SHA-256 no equipamento: ${actualSha}\nSHA-256 revisado: ${REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256}`,
            );
          }

          // 2) A única chamada do script: sem argumentos.
          const result = await exec(JUNIPER_DDOS_LIBERAR_COMMAND);
          const evidence = this.evidence(result.stdout);
          const parse = parseDdosLiberarOutput(result.stdout);
          if (parse.status === 'COMMAND_ERROR') {
            throw new CollectionFailure('COMMAND_ERROR', parse.errorText ?? 'O script reportou erro', evidence.text);
          }
          if (parse.status === 'UNRECOGNIZED') {
            throw new CollectionFailure(
              'OUTPUT_UNRECOGNIZED',
              'Saída sem o cabeçalho CLIENTE INTERFACE MODO SITUACAO',
              evidence.text,
            );
          }
          const finishedMs = this.now();
          return {
            startedAt: new Date(startedMs).toISOString(),
            finishedAt: new Date(finishedMs).toISOString(),
            durationMs: Math.max(0, finishedMs - startedMs),
            command: JUNIPER_DDOS_LIBERAR_COMMAND,
            scriptSha256: actualSha,
            parse,
            rawOutput: evidence.text,
            rawOutputTruncated: evidence.truncated,
            stderr: this.evidence(result.stderr).text.slice(0, 4_096),
            exitCode: result.exitCode,
            requestedBy,
          };
        },
      );
    } catch (error) {
      if (error instanceof CollectionFailure) throw error;
      if (error instanceof JunosExecError) {
        throw new CollectionFailure(
          error.code,
          error.code === 'SSH_UNAVAILABLE' ? `Equipamento indisponível: ${error.message}` : error.message,
        );
      }
      if (error instanceof JuniperDdosLiberarCommandError) {
        throw new CollectionFailure('INTERNAL_ERROR', error.message);
      }
      throw new CollectionFailure('INTERNAL_ERROR', 'Falha interna na consulta');
    } finally {
      // A chave não fica em memória além da sessão.
      privateKey.fill(0);
    }
  }

  private evidence(text: string): { text: string; truncated: boolean } {
    const limit = this.dependencies.config.evidenceBytes;
    const buffer = Buffer.from(text, 'utf8');
    if (buffer.length <= limit) return { text, truncated: false };
    return { text: buffer.subarray(0, limit).toString('utf8'), truncated: true };
  }
}
