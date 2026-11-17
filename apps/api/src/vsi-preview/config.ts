/**
 * Configuracao do preview de conformidade. Fail-closed: qualquer ambiente que traga segredo ou recurso
 * operacional da producao faz o processo recusar a iniciar, ANTES de ler dados.
 *
 * O preview nao usa DATABASE_URL (que e a conta dona/gravadora da producao): so aceita
 * NETVISION_PREVIEW_DATABASE_URL, e apenas para a conta dedicada e somente leitura (camada D).
 */

/** Nomes (nunca valores) que NAO podem existir no ambiente do preview. */
export const FORBIDDEN_ENV_PATTERNS: readonly RegExp[] = [
  /^CREDENTIAL_ENCRYPTION_KEY$/, // sem a chave o processo e incapaz de decifrar
  /^DATABASE_URL$/, // credencial de producao (dona/gravadora)
  /^MITIGATION_/, // mitigacao BGP, AUTO-ALL, fast-observer
  /^TELEGRAM/,
  /^ZABBIX_/,
  /^SNMP_/,
  /^VSI_MCP_ENABLED$/, // sem motor VSI e sem broker
  /^VSI_DIAGNOSTIC_/,
  /^VSI_SERVICE_/,
];

export function forbiddenEnvNames(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env)
    .filter((name) => env[name] !== undefined && FORBIDDEN_ENV_PATTERNS.some((p) => p.test(name)))
    .sort();
}

export const PREVIEW_ROLE = /^nvvsipreview(?:_[a-z0-9]{1,16})?$/;
const SAFE_URL_PARAMS = new Set(['host', 'schema', 'connection_limit', 'pool_timeout', 'connect_timeout', 'socket_timeout']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1', '']);

export class PreviewConfigError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'PreviewConfigError';
  }
}

export interface PreviewConfig {
  source: 'synthetic' | 'database';
  maxSeconds: number;
  profileFile: string | undefined;
  /** URL ja validada e endurecida (connection_limit=1, connect_timeout curto). Nunca e impressa. */
  databaseUrl: string | undefined;
}

/** Valida a URL do banco do preview sem jamais devolver ou registrar seu conteudo no erro. */
export function validatePreviewDatabaseUrl(raw: string | undefined): string {
  if (!raw) throw new PreviewConfigError('NETVISION_PREVIEW_DATABASE_URL ausente');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PreviewConfigError('NETVISION_PREVIEW_DATABASE_URL invalida');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw new PreviewConfigError('protocolo do banco invalido');
  if (!PREVIEW_ROLE.test(decodeURIComponent(url.username)))
    throw new PreviewConfigError('o banco do preview exige a conta dedicada somente leitura (nvvsipreview)');
  for (const key of url.searchParams.keys())
    if (!SAFE_URL_PARAMS.has(key)) throw new PreviewConfigError('parametro de conexao nao permitido');
  const socket = url.searchParams.get('host');
  if (socket !== null) {
    if (!socket.startsWith('/')) throw new PreviewConfigError('host= so aceita diretorio de socket Unix');
  } else if (!LOCAL_HOSTS.has(url.hostname.toLowerCase())) {
    throw new PreviewConfigError('o banco do preview so pode ser local (socket Unix ou loopback)');
  }
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('connect_timeout', '5');
  url.searchParams.set('pool_timeout', '5');
  return url.toString();
}

export function parsePreviewConfig(env: NodeJS.ProcessEnv): PreviewConfig {
  const source = (env.NETVISION_PREVIEW_SOURCE ?? 'synthetic').trim().toLowerCase();
  if (source !== 'synthetic' && source !== 'database') throw new PreviewConfigError('NETVISION_PREVIEW_SOURCE invalida');
  const raw = Number(env.NETVISION_PREVIEW_MAX_SECONDS ?? 60);
  if (!Number.isFinite(raw)) throw new PreviewConfigError('NETVISION_PREVIEW_MAX_SECONDS invalida');
  const maxSeconds = Math.min(300, Math.max(5, Math.trunc(raw)));
  return {
    source,
    maxSeconds,
    profileFile: env.VSI_MCP_ACCESS_FILE?.trim() || undefined,
    databaseUrl: source === 'database' ? validatePreviewDatabaseUrl(env.NETVISION_PREVIEW_DATABASE_URL) : undefined,
  };
}
