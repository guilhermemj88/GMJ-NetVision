import {
  JUNIPER_DDOS_LIBERAR_COMMAND,
  type HostRecord,
  type JuniperDdosLiberarBlockedReason,
  type JuniperDdosLiberarCollectionDto,
  type JuniperDdosLiberarErrorCode,
  type JuniperDdosLiberarFailureDto,
  type JuniperDdosLiberarStatusDto,
} from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import { isJuniperVendor } from '../ssh/ssh-driver-select';
import {
  DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
  JuniperDdosLiberarCommandError,
  assertDdosLiberarCommand,
  assertDdosLiberarScriptPath,
  buildDdosLiberarChecksumCommand,
  parseDdosLiberarOutput,
  parseJunosSha256,
} from './juniper-ddos-liberar-parser';
import { JunosExecError, type JunosExecSessionFactory } from './junos-exec-session';

/**
 * Consulta SOMENTE LEITURA ao `ddos_liberar.py` do Juniper (seção DoS/DDoS).
 *
 * Garantias:
 *  - DESLIGADA por padrão. Só executa com as três condições juntas:
 *    `DDOS_JUNIPER_LIBERAR_ENABLED=true`, equipamento definido e o SHA-256 da
 *    versão do script cujo conteúdo foi REVISADO (`..._SCRIPT_SHA256`);
 *  - antes de cada execução confere o hash do script no equipamento; se o
 *    arquivo mudou, NÃO executa (`SCRIPT_CHANGED`);
 *  - envia apenas `op ddos_liberar.py` (sem argumentos), por canal exec com
 *    stdin fechado;
 *  - só por pedido manual: sem polling, sem execução na subida da API;
 *  - uma coleta por vez e intervalo mínimo entre coletas;
 *  - resultado só em memória (sem migration, sem escrita em banco);
 *  - não importa nada de mitigação/AUTO/executor e não altera estado de rede.
 */

export interface JuniperDdosLiberarConfig {
  enabled: boolean;
  deviceId: string | null;
  /** SHA-256 (hex minúsculo) da versão revisada do script; null = não revisada. */
  reviewedScriptSha256: string | null;
  scriptPath: string;
  /** `SHA256:<base64>` da chave SSH do equipamento; null = não fixada. */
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

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new JuniperDdosLiberarConfigError(`Valor fora da faixa ${min}..${max}: ${raw}`);
  }
  return value;
}

/** Lê a configuração do ambiente. Valor malformado = erro na subida (falha fechada e visível). */
export function loadJuniperDdosLiberarConfig(
  env: Record<string, string | undefined> = process.env,
): JuniperDdosLiberarConfig {
  const sha = env.DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256?.trim() || null;
  if (sha !== null && !/^[0-9a-fA-F]{64}$/.test(sha)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256 deve ter 64 hexadecimais');
  }
  const hostKey = env.DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256?.trim() || null;
  if (hostKey !== null && !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(hostKey)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256 deve ser SHA256:<base64>');
  }
  const scriptPath = env.DDOS_JUNIPER_LIBERAR_SCRIPT_PATH?.trim() || DEFAULT_DDOS_LIBERAR_SCRIPT_PATH;
  try {
    assertDdosLiberarScriptPath(scriptPath);
  } catch {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_SCRIPT_PATH fora da allowlist');
  }
  const deviceId = env.DDOS_JUNIPER_LIBERAR_DEVICE_ID?.trim() || null;
  if (deviceId !== null && !/^[A-Za-z0-9_.:-]{1,160}$/.test(deviceId)) {
    throw new JuniperDdosLiberarConfigError('DDOS_JUNIPER_LIBERAR_DEVICE_ID inválido');
  }
  return {
    enabled: env.DDOS_JUNIPER_LIBERAR_ENABLED === 'true',
    deviceId,
    reviewedScriptSha256: sha?.toLowerCase() ?? null,
    scriptPath,
    hostKeySha256: hostKey,
    cooldownMs: boundedInt(env.DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS, 30, 10, 3_600) * 1_000,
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
      deviceId: null,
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
  if (!config.reviewedScriptSha256) reasons.push('SCRIPT_NOT_REVIEWED');
  if (!config.deviceId) reasons.push('DEVICE_NOT_CONFIGURED');
  return reasons;
}

export type JuniperDdosLiberarHosts = Pick<HostRepository, 'getHost' | 'getDecryptedSshCredentials'>;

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

export class JuniperDdosLiberarService {
  private lastSuccess: JuniperDdosLiberarCollectionDto | null = null;
  private lastFailure: JuniperDdosLiberarFailureDto | null = null;
  private lastAttemptStartedMs: number | null = null;
  private lastAttemptAt: string | null = null;
  private inFlight: Promise<JuniperDdosLiberarStatusDto> | null = null;

  constructor(
    private readonly dependencies: {
      config: JuniperDdosLiberarConfig;
      hosts: JuniperDdosLiberarHosts;
      session: JunosExecSessionFactory;
      now?: () => number;
      log?: JuniperDdosLiberarLogger;
    },
  ) {}

  private now(): number {
    return this.dependencies.now?.() ?? Date.now();
  }

  /** Estado atual — NUNCA abre SSH. */
  async status(): Promise<JuniperDdosLiberarStatusDto> {
    const { config } = this.dependencies;
    const blockedReasons = blockedReasonsOf(config);
    let hostname: string | null = null;
    if (config.deviceId) {
      hostname = (await this.dependencies.hosts.getHost(config.deviceId).catch(() => null))?.hostname ?? null;
    }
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
      device: { id: config.deviceId, hostname },
      reviewedScriptSha256: config.reviewedScriptSha256,
      hostKeyPinned: config.hostKeySha256 !== null,
      running: this.inFlight !== null,
      cooldownRemainingSeconds: this.cooldownRemainingSeconds(),
      lastSuccess: this.lastSuccess,
      lastFailure: this.lastFailure,
      lastAttemptAt: this.lastAttemptAt,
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

  private async collect(requestedBy: string | null): Promise<void> {
    const startedMs = this.now();
    const startedAt = new Date(startedMs).toISOString();
    this.lastAttemptAt = startedAt;
    try {
      const collection = await this.runCollection(startedMs, requestedBy);
      this.lastSuccess = collection;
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
    }
  }

  private async resolveTarget(): Promise<{ device: HostRecord; password: string }> {
    const { config, hosts } = this.dependencies;
    if (!config.deviceId) throw new CollectionFailure('DEVICE_NOT_CONFIGURED', 'Equipamento não definido');
    const device = await hosts.getHost(config.deviceId);
    if (!device) throw new CollectionFailure('DEVICE_NOT_FOUND', 'Equipamento não encontrado no inventário');
    if (!isJuniperVendor(device.vendor)) {
      throw new CollectionFailure('DEVICE_NOT_JUNIPER', 'O equipamento configurado não é Juniper');
    }
    if (!device.sshEnabled || !device.ssh?.host || !device.ssh.username) {
      throw new CollectionFailure('SSH_NOT_CONFIGURED', 'SSH não está habilitado para este equipamento');
    }
    if (device.ssh.contextCommand && device.ssh.contextCommand.trim() !== '') {
      // Comando de contexto é recurso do VRP; num Junos seria texto extra enviado ao equipamento.
      throw new CollectionFailure('SSH_NOT_CONFIGURED', 'Equipamento com comando de contexto SSH: recusado');
    }
    const credentials = await hosts.getDecryptedSshCredentials(device.id);
    if (!credentials?.password) throw new CollectionFailure('CREDENTIAL_MISSING', 'Credencial SSH não configurada');
    return { device, password: credentials.password };
  }

  private async runCollection(startedMs: number, requestedBy: string | null): Promise<JuniperDdosLiberarCollectionDto> {
    const { config, session } = this.dependencies;
    const { device, password } = await this.resolveTarget();
    const redact = (text: string): string => (password ? text.split(password).join('[REMOVIDO]') : text);
    const checksumCommand = buildDdosLiberarChecksumCommand(config.scriptPath);
    assertDdosLiberarCommand(checksumCommand);
    assertDdosLiberarCommand(JUNIPER_DDOS_LIBERAR_COMMAND);

    try {
      return await session(
        {
          host: device.ssh!.host,
          port: device.ssh!.port,
          username: device.ssh!.username,
          password,
          hostKeySha256: config.hostKeySha256,
        },
        async (exec) => {
          // 1) Prova de que o script é a versão revisada.
          const checksum = await exec(checksumCommand);
          const actualSha = parseJunosSha256(checksum.stdout, config.scriptPath);
          if (!actualSha) {
            throw new CollectionFailure(
              'SCRIPT_CHECKSUM_UNAVAILABLE',
              'Não foi possível conferir o hash do script: execução não realizada',
              this.evidence(redact(checksum.stdout + checksum.stderr)).text,
            );
          }
          if (actualSha !== config.reviewedScriptSha256) {
            throw new CollectionFailure(
              'SCRIPT_CHANGED',
              'O script no equipamento difere da versão revisada: execução não realizada',
              `SHA-256 no equipamento: ${actualSha}\nSHA-256 revisado: ${config.reviewedScriptSha256}`,
            );
          }

          // 2) A única chamada do script: sem argumentos.
          const result = await exec(JUNIPER_DDOS_LIBERAR_COMMAND);
          const stdout = redact(result.stdout);
          const evidence = this.evidence(stdout);
          const parse = parseDdosLiberarOutput(stdout);
          if (parse.status === 'COMMAND_ERROR') {
            throw new CollectionFailure(
              'COMMAND_ERROR',
              parse.errorText ?? 'O script reportou erro',
              evidence.text,
            );
          }
          if (parse.status === 'UNRECOGNIZED') {
            throw new CollectionFailure(
              'OUTPUT_UNRECOGNIZED',
              'Saída sem o cabeçalho CLIENTE | INTERFACE | MODO | SITUACAO',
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
            stderr: this.evidence(redact(result.stderr)).text.slice(0, 4_096),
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
          error.code === 'SSH_UNAVAILABLE' ? `Equipamento indisponível: ${redact(error.message)}` : redact(error.message),
        );
      }
      if (error instanceof JuniperDdosLiberarCommandError) {
        throw new CollectionFailure('INTERNAL_ERROR', error.message);
      }
      throw new CollectionFailure('INTERNAL_ERROR', 'Falha interna na consulta');
    }
  }

  private evidence(text: string): { text: string; truncated: boolean } {
    const limit = this.dependencies.config.evidenceBytes;
    const buffer = Buffer.from(text, 'utf8');
    if (buffer.length <= limit) return { text, truncated: false };
    return { text: buffer.subarray(0, limit).toString('utf8'), truncated: true };
  }
}
