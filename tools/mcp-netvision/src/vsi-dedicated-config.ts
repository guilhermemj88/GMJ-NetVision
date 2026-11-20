import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Configuracao da instancia MCP DEDICADA ao diagnostico VSI/VPLS (arquitetura B2).
 *
 * Principios (todos fail-closed: configuracao incompleta ou perigosa => o processo NAO sobe):
 *  - segredos (senha da conta de servico e token do cliente MCP) so entram por ARQUIVO de credencial
 *    (systemd `LoadCredential=` => `$CREDENTIALS_DIRECTORY`), nunca por variavel de ambiente, unit file, codigo ou log;
 *  - a instancia NAO herda o `.env` compartilhado: variaveis como DATABASE_URL, CREDENTIAL_ENCRYPTION_KEY e a senha do MCP
 *    principal fazem a subida ser RECUSADA (sinal de que a unit foi montada errada);
 *  - escuta e fala com a API somente em loopback;
 *  - allowlist de equipamentos OBRIGATORIA e nao vazia; a F1A (AUTO) e sempre excluida e nao pode estar na allowlist.
 */

/** Roteador do AUTO CONTINUO (BHE-VTA-F1A-BGP-01): excluido de forma explicita e permanente desta instancia. */
export const F1A_HOST_ID = "host-377c554a-8d1e-47c4-baa4-f258693b4d91";

/** Porta do MCP principal e da API: a instancia dedicada nunca pode reutiliza-las. */
export const RESERVED_PORTS: ReadonlySet<number> = new Set([3333, 3334]);

/** Variaveis que NUNCA podem existir neste processo (herdadas do `.env` compartilhado por engano). */
export const FORBIDDEN_ENV: readonly string[] = [
  "NETVISION_MCP_PASSWORD",
  "NETVISION_MCP_USERNAME",
  "DATABASE_URL",
  "CREDENTIAL_ENCRYPTION_KEY",
  "ZABBIX_TOKEN",
  "MCP_VSI_PASSWORD",
  "MCP_VSI_CLIENT_TOKEN",
];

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
  | "HOST_NOT_LOOPBACK"
  | "API_URL_INVALID"
  | "LIMIT_INVALID";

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
  readonly clientToken: string;
  readonly allowedHostIds: ReadonlySet<string>;
  readonly deniedHostIds: ReadonlySet<string>;
  readonly maxConcurrentLive: number;
  readonly toolTimeoutMs: number;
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

function readCredential(env: NodeJS.ProcessEnv, name: string, reader: CredentialReader, platform: string): string {
  const dir = env.CREDENTIALS_DIRECTORY?.trim();
  const viaFile = env[`MCP_VSI_${name.toUpperCase().replace(/-/g, "_")}_FILE`]?.trim();
  const file = dir ? path.join(dir, name) : viaFile;
  if (!file) throw new ConfigError("CREDENTIAL_MISSING", `credencial '${name}' ausente (use LoadCredential= do systemd)`);
  let info;
  try {
    info = reader.read(file);
  } catch {
    throw new ConfigError("CREDENTIAL_MISSING", `credencial '${name}' ilegivel`);
  }
  // Arquivo regular, nao-symlink e pequeno. Nunca ecoa o conteudo. Via `$CREDENTIALS_DIRECTORY` o systemd JA garante a
  // confidencialidade (diretorio 0500 + ACL do usuario dinamico; os arquivos chegam como 0440 com ACL), entao o modo POSIX
  // so e exigido (sem grupo/outros) no caminho alternativo `MCP_VSI_*_FILE` (desenvolvimento/testes).
  const modeUnsafe = !dir && platform !== "win32" && (info.mode & 0o077) !== 0;
  if (!info.isFile || info.isSymlink || info.size > 512 || modeUnsafe)
    throw new ConfigError("CREDENTIAL_UNSAFE", `credencial '${name}' com tipo, tamanho ou permissao inseguros`);
  const value = info.text.replace(/\r?\n$/, "");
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
  const port = Number(env.MCP_VSI_PORT ?? 3335);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ConfigError("PORT_INVALID", "MCP_VSI_PORT invalida");
  if (RESERVED_PORTS.has(port)) throw new ConfigError("PORT_RESERVED", "MCP_VSI_PORT conflita com a API ou o MCP principal");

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

  const maxConcurrentLive = Number(env.MCP_VSI_MAX_CONCURRENT_LIVE ?? 1);
  if (!Number.isInteger(maxConcurrentLive) || maxConcurrentLive < 1 || maxConcurrentLive > 2) throw new ConfigError("LIMIT_INVALID", "MCP_VSI_MAX_CONCURRENT_LIVE deve ser 1 ou 2");
  const toolTimeoutMs = Number(env.MCP_VSI_TOOL_TIMEOUT_MS ?? 120_000);
  if (!Number.isInteger(toolTimeoutMs) || toolTimeoutMs < 200 || toolTimeoutMs > 180_000) throw new ConfigError("LIMIT_INVALID", "MCP_VSI_TOOL_TIMEOUT_MS fora de 200..180000");

  const servicePassword = readCredential(env, "api-password", reader, platform);
  const clientToken = readCredential(env, "client-token", reader, platform);
  if (clientToken === servicePassword) throw new ConfigError("CREDENTIAL_UNSAFE", "token do cliente e senha da API nao podem ser iguais");

  return Object.freeze({
    host, port, apiBaseUrl, serviceUsername, servicePassword, clientToken,
    allowedHostIds: new Set(allowed), deniedHostIds: denied, maxConcurrentLive, toolTimeoutMs,
  });
}

/** Resumo SEGURO para log de partida: nunca inclui senha, token nem ids de equipamento. */
export function describeConfig(c: DedicatedConfig): Record<string, unknown> {
  return { host: c.host, port: c.port, apiBaseUrl: c.apiBaseUrl, serviceUsername: c.serviceUsername, allowedHosts: c.allowedHostIds.size, deniedHosts: c.deniedHostIds.size, maxConcurrentLive: c.maxConcurrentLive, toolTimeoutMs: c.toolTimeoutMs };
}
