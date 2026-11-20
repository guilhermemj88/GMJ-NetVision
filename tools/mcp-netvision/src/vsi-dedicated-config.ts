import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Configuracao da instancia MCP DEDICADA ao diagnostico VSI/VPLS (arquitetura B2, R3.2).
 *
 * Principios (todos fail-closed: configuracao incompleta ou perigosa => o processo NAO sobe):
 *  - segredos (senha da conta de servico e tokens do cliente MCP) so entram por ARQUIVO de credencial
 *    (systemd `LoadCredential=` => `$CREDENTIALS_DIRECTORY`), nunca por variavel de ambiente, unit file, codigo ou log;
 *  - a instancia NAO herda o `.env` compartilhado: variaveis como DATABASE_URL, CREDENTIAL_ENCRYPTION_KEY e a senha do MCP
 *    principal fazem a subida ser RECUSADA (sinal de que a unit foi montada errada);
 *  - escuta e fala com a API somente em loopback;
 *  - allowlist de equipamentos OBRIGATORIA e nao vazia; a F1A (AUTO) e sempre excluida e nao pode estar na allowlist;
 *  - tokens de cliente com >= 32 caracteres; ate 2 aceitos ao mesmo tempo (rotacao sem indisponibilidade).
 */

/** Roteador do AUTO CONTINUO (BHE-VTA-F1A-BGP-01): excluido de forma explicita e permanente desta instancia. */
export const F1A_HOST_ID = "host-377c554a-8d1e-47c4-baa4-f258693b4d91";

/** PORTA DEFINITIVA do MCP dedicado (loopback). Em producao (`NODE_ENV=production`) nenhuma outra e aceita. */
export const DEDICATED_PORT = 3343;
/** Porta do MCP PRINCIPAL em producao (`MCP_PORT=3335`): exclusiva dele. */
export const MAIN_MCP_PORT = 3335;
/** API (3333), padrao de codigo do MCP principal (3334) e MCP principal em producao (3335): o dedicado nunca pode usa-las. */
export const RESERVED_PORTS: ReadonlySet<number> = new Set([3333, 3334, MAIN_MCP_PORT]);

/** Variaveis que NUNCA podem existir neste processo (herdadas do `.env` compartilhado por engano). */
export const FORBIDDEN_ENV: readonly string[] = [
  "NETVISION_MCP_PASSWORD",
  "NETVISION_MCP_USERNAME",
  "DATABASE_URL",
  "CREDENTIAL_ENCRYPTION_KEY",
  "ZABBIX_TOKEN",
  "MCP_VSI_PASSWORD",
  "MCP_VSI_CLIENT_TOKEN",
  "MCP_VSI_CLIENT_TOKEN_NEXT",
];

export const MIN_SECRET_LENGTH = 32;

export type ConfigErrorCode =
  | "FORBIDDEN_ENV"
  | "CREDENTIAL_MISSING"
  | "CREDENTIAL_UNSAFE"
  | "CREDENTIAL_EMPTY"
  | "USERNAME_MISSING"
  | "ALLOWLIST_EMPTY"
  | "ALLOWLIST_INVALID"
  | "ALLOWLIST_DENIED_OVERLAP"
  | "PORT_INVALID"
  | "PORT_RESERVED"
  | "PORT_MISMATCH"
  | "PORT_IN_USE"
  | "LISTEN_INVALID"
  | "HOST_NOT_LOOPBACK"
  | "API_URL_INVALID"
  | "LIMIT_INVALID"
  | "SANDBOX_NOT_EFFECTIVE";

export class ConfigError extends Error {
  constructor(readonly code: ConfigErrorCode, message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface DedicatedConfig {
  readonly host: string;
  readonly port: number;
  readonly apiBaseUrl: string;
  readonly serviceUsername: string;
  readonly servicePassword: string;
  /** 1 ou 2 tokens aceitos (o 2o existe so durante a rotacao). */
  readonly clientTokens: readonly string[];
  readonly allowedHostIds: ReadonlySet<string>;
  readonly deniedHostIds: ReadonlySet<string>;
  readonly maxConcurrentLive: number;
  readonly toolTimeoutMs: number;
  /** Idade maxima da sessao na API: acima disso a instancia faz logout e novo login. */
  readonly sessionMaxAgeMs: number;
  /** Apos timeout/cancelamento, a vaga so e liberada quando a API confirma 0 sessoes SSH ativas, ou apos este teto. */
  readonly cancelHoldMs: number;
  /** `required` (padrao): sandbox de rede/recursos e VERIFICADO na subida; `off` so em desenvolvimento/testes. */
  readonly sandboxCheck: "required" | "off";
  /** `NODE_ENV=production`: porta travada em 3343 e escuta SOMENTE por socket do systemd (sem bind TCP proprio). */
  readonly production: boolean;
}

/** Leitura de arquivo injetavel (testes). Devolve conteudo e modo POSIX. */
export interface CredentialReader {
  read(file: string): { text: string; mode: number; isFile: boolean; isSymlink: boolean; size: number };
}

export const fsCredentialReader: CredentialReader = {
  read(file) {
    const st = lstatSync(file);
    return { text: st.isFile() && !st.isSymbolicLink() ? readFileSync(file, "utf8") : "", mode: st.mode, isFile: st.isFile(), isSymlink: st.isSymbolicLink(), size: st.size };
  },
};

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const HOST_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const USERNAME = /^[A-Za-z0-9_.@-]{1,64}$/;

function csv(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

function intInRange(raw: string | undefined, def: number, min: number, max: number, what: string): number {
  const n = Number(raw ?? def);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError("LIMIT_INVALID", `${what} fora de ${min}..${max}`);
  return n;
}

function credentialFile(env: NodeJS.ProcessEnv, name: string): { file: string | undefined; dir: boolean } {
  const dir = env.CREDENTIALS_DIRECTORY?.trim();
  const viaFile = env[`MCP_VSI_${name.toUpperCase().replace(/-/g, "_")}_FILE`]?.trim();
  return { file: dir ? path.join(dir, name) : viaFile, dir: Boolean(dir) };
}

/** `required=false`: arquivo ausente ou vazio => `undefined` (ex.: token de rotacao). Presente mas inseguro => recusa. */
function readCredential(env: NodeJS.ProcessEnv, name: string, reader: CredentialReader, platform: string, required: boolean): string | undefined {
  const { file, dir } = credentialFile(env, name);
  if (!file) {
    if (!required) return undefined;
    throw new ConfigError("CREDENTIAL_MISSING", `credencial '${name}' ausente (use LoadCredential= do systemd)`);
  }
  let info;
  try {
    info = reader.read(file);
  } catch {
    if (!required) return undefined;
    throw new ConfigError("CREDENTIAL_MISSING", `credencial '${name}' ilegivel`);
  }
  // Arquivo regular, nao-symlink e pequeno. Nunca ecoa o conteudo. Via `$CREDENTIALS_DIRECTORY` o systemd JA garante a
  // confidencialidade (diretorio 0500 + ACL do usuario dinamico; os arquivos chegam como 0440 com ACL), entao o modo POSIX
  // so e exigido (sem grupo/outros) no caminho alternativo `MCP_VSI_*_FILE` (desenvolvimento/testes).
  const modeUnsafe = !dir && platform !== "win32" && (info.mode & 0o077) !== 0;
  if (!info.isFile || info.isSymlink || info.size > 512 || modeUnsafe)
    throw new ConfigError("CREDENTIAL_UNSAFE", `credencial '${name}' com tipo, tamanho ou permissao inseguros`);
  const value = info.text.replace(/\r?\n$/, "");
  if (value.length === 0 && !required) return undefined;
  if (value.length < 8) throw new ConfigError("CREDENTIAL_EMPTY", `credencial '${name}' vazia ou curta demais`);
  return value;
}

export function loadDedicatedConfig(
  env: NodeJS.ProcessEnv,
  reader: CredentialReader = fsCredentialReader,
  platform: string = process.platform,
): DedicatedConfig {
  const leaked = FORBIDDEN_ENV.filter((k) => env[k] !== undefined && env[k] !== "");
  if (leaked.length) throw new ConfigError("FORBIDDEN_ENV", `variaveis proibidas presentes (a unit nao pode herdar o .env compartilhado): ${leaked.join(", ")}`);

  const host = (env.MCP_VSI_HOST ?? "127.0.0.1").trim();
  if (!LOOPBACK.has(host)) throw new ConfigError("HOST_NOT_LOOPBACK", "MCP_VSI_HOST deve ser loopback");
  const production = (env.NODE_ENV ?? "").trim() === "production";
  const port = Number(env.MCP_VSI_PORT ?? DEDICATED_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ConfigError("PORT_INVALID", "MCP_VSI_PORT invalida");
  if (RESERVED_PORTS.has(port)) throw new ConfigError("PORT_RESERVED", "MCP_VSI_PORT conflita com a API ou o MCP principal (3333/3334/3335 sao deles)");
  if (production && port !== DEDICATED_PORT) throw new ConfigError("PORT_RESERVED", `em producao o dedicado usa SOMENTE a porta ${DEDICATED_PORT}`);

  const apiBaseUrl = (env.NETVISION_API_URL ?? "http://127.0.0.1:3333").trim().replace(/\/+$/, "");
  let api: URL;
  try {
    api = new URL(apiBaseUrl);
  } catch {
    throw new ConfigError("API_URL_INVALID", "NETVISION_API_URL invalida");
  }
  if (!["http:", "https:"].includes(api.protocol) || !LOOPBACK.has(api.hostname.replace(/^\[|\]$/g, "")))
    throw new ConfigError("API_URL_INVALID", "a API deve ser alcancada somente por loopback");

  const serviceUsername = (env.NETVISION_MCP_VSI_USERNAME ?? "").trim();
  if (!USERNAME.test(serviceUsername)) throw new ConfigError("USERNAME_MISSING", "NETVISION_MCP_VSI_USERNAME ausente ou invalido");

  const allowed = csv(env.MCP_VSI_ALLOWED_HOST_IDS);
  if (allowed.length === 0) throw new ConfigError("ALLOWLIST_EMPTY", "MCP_VSI_ALLOWED_HOST_IDS vazia: nenhum equipamento autorizado");
  if (allowed.length > 16 || allowed.some((id) => !HOST_ID.test(id))) throw new ConfigError("ALLOWLIST_INVALID", "allowlist invalida (maximo 16 ids validos)");
  const denied = new Set<string>([F1A_HOST_ID, ...csv(env.MCP_VSI_DENIED_HOST_IDS)]);
  const overlap = allowed.filter((id) => denied.has(id));
  if (overlap.length) throw new ConfigError("ALLOWLIST_DENIED_OVERLAP", "a allowlist contem equipamento excluido (a F1A nunca pode constar)");

  const maxConcurrentLive = intInRange(env.MCP_VSI_MAX_CONCURRENT_LIVE, 1, 1, 2, "MCP_VSI_MAX_CONCURRENT_LIVE");
  const toolTimeoutMs = intInRange(env.MCP_VSI_TOOL_TIMEOUT_MS, 120_000, 200, 180_000, "MCP_VSI_TOOL_TIMEOUT_MS");
  const sessionMaxAgeMs = intInRange(env.MCP_VSI_SESSION_MAX_AGE_MS, 6 * 3_600_000, 1_000, 86_400_000, "MCP_VSI_SESSION_MAX_AGE_MS");
  const cancelHoldMs = intInRange(env.MCP_VSI_CANCEL_HOLD_MS, 120_000, 200, 600_000, "MCP_VSI_CANCEL_HOLD_MS");
  const sandboxRaw = (env.MCP_VSI_SANDBOX_CHECK ?? "required").trim();
  if (sandboxRaw !== "required" && sandboxRaw !== "off") throw new ConfigError("LIMIT_INVALID", "MCP_VSI_SANDBOX_CHECK deve ser required|off");

  const servicePassword = readCredential(env, "api-password", reader, platform, true)!;
  const tokens = [readCredential(env, "client-token", reader, platform, true)!];
  const next = readCredential(env, "client-token-next", reader, platform, false);
  if (next !== undefined) tokens.push(next);
  if (tokens.some((t) => t.length < MIN_SECRET_LENGTH)) throw new ConfigError("CREDENTIAL_EMPTY", `token do cliente com menos de ${MIN_SECRET_LENGTH} caracteres`);
  if (new Set([...tokens, servicePassword]).size !== tokens.length + 1)
    throw new ConfigError("CREDENTIAL_UNSAFE", "tokens do cliente e senha da API devem ser todos diferentes");

  return Object.freeze({
    host, port, apiBaseUrl, serviceUsername, servicePassword, clientTokens: Object.freeze(tokens),
    allowedHostIds: new Set(allowed), deniedHostIds: denied, maxConcurrentLive, toolTimeoutMs, sessionMaxAgeMs, cancelHoldMs,
    sandboxCheck: sandboxRaw, production,
  });
}

/** Resumo SEGURO para log de partida: nunca inclui senha, token nem ids de equipamento. */
export function describeConfig(c: DedicatedConfig): Record<string, unknown> {
  return {
    host: c.host, port: c.port, apiBaseUrl: c.apiBaseUrl, serviceUsername: c.serviceUsername, allowedHosts: c.allowedHostIds.size,
    deniedHosts: c.deniedHostIds.size, clientTokens: c.clientTokens.length, maxConcurrentLive: c.maxConcurrentLive, toolTimeoutMs: c.toolTimeoutMs,
    sessionMaxAgeMs: c.sessionMaxAgeMs, cancelHoldMs: c.cancelHoldMs, sandboxCheck: c.sandboxCheck, production: c.production,
  };
}
