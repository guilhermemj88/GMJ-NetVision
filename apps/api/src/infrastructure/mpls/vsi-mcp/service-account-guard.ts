import { VSI_MCP_TOOLS } from './contracts';
import { vsiMcpServiceAccounts } from './access-profile';

/**
 * R3.3 — BLOQUEIO CENTRAL DA CONTA DE SERVICO DO MCP DEDICADO (deny-by-default).
 *
 * Problema (achado da analise de ativacao): o papel OPERATOR limita o que a conta faz no MCP/VSI, mas NAO o que ela pode chamar na API.
 * O hook global so exige sessao valida e a maioria das rotas de escrita (hosts, mapas, fisico, LLDP, ...) nao checa papel nenhum.
 * `VSI_MCP_SERVICE_ACCOUNTS` so impedia aprovar/executar como ADMIN: nao restringia rotas.
 *
 * Regra: uma identidade marcada como CONTA DE SERVICO so alcanca a lista fechada abaixo. Qualquer outra combinacao
 * (metodo, rota, valor de parametro, forma do caminho) e recusada com 403 ANTES de qualquer handler.
 *
 * Identidade (sem migration): o schema `User` nao tem atributo de tipo de conta. A conta e reconhecida por
 *   - `VSI_MCP_SERVICE_ACCOUNTS`    (username; unico e IMUTAVEL pela API: o `updateUserSchema` nao aceita `username`), e/ou
 *   - `VSI_MCP_SERVICE_ACCOUNT_IDS` (id persistente do registro `User`, cuid imutavel).
 * Basta UM dos dois (uniao = mais restritivo, falha fechada). A ativacao configura os dois (o id e lido do banco e conferido
 * contra username/papel). Outra conta OPERATOR so e afetada se o username/id dela constar nas listas — nao ha heuristica por papel.
 *
 * Fora do escopo desta correcao (de proposito): privilegios dos operadores HUMANOS nao mudam.
 */

export interface ServiceAccountRoute {
  readonly method: 'GET' | 'POST';
  /** Padrao da rota como registrado no Fastify (nunca a URL crua). */
  readonly pattern: string;
}

/** As unicas rotas que o MCP dedicado usa (conferido em `tools/mcp-netvision/src/vsi-dedicated.ts`). Login e publico (sem sessao). */
export const SERVICE_ACCOUNT_ALLOWED_ROUTES: readonly ServiceAccountRoute[] = Object.freeze([
  { method: 'POST', pattern: '/api/auth/logout' },
  { method: 'GET', pattern: '/api/auth/me' },
  { method: 'GET', pattern: '/api/vsi-mcp/status' },
  { method: 'POST', pattern: '/api/vsi-mcp/tools/:tool' },
]);

const TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(VSI_MCP_TOOLS));
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Ids persistentes (`User.id`) das contas de servico, em `VSI_MCP_SERVICE_ACCOUNT_IDS` (virgulas). Entradas invalidas sao descartadas. */
export function vsiMcpServiceAccountIds(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  return new Set(
    (env.VSI_MCP_SERVICE_ACCOUNT_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => ID_PATTERN.test(s)),
  );
}

export function vsiMcpServiceAccountIdsInvalid(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.VSI_MCP_SERVICE_ACCOUNT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((s) => !ID_PATTERN.test(s));
}

export function isVsiMcpServiceAccount(user: { id: string; username: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  return vsiMcpServiceAccounts(env).has(user.username) || vsiMcpServiceAccountIds(env).has(user.id);
}

export interface GuardRequestView {
  readonly method: string;
  /** URL crua (caminho + query). */
  readonly url: string;
  /** Padrao da rota casada pelo roteador (`undefined` = nenhuma rota casou). */
  readonly routePattern: string | undefined;
  readonly params: unknown;
}

export type GuardDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const DENY = (reason: string): GuardDecision => ({ allowed: false, reason });

/**
 * Decide para uma conta de servico ja identificada. Verifica, nesta ordem: rota casada, metodo EXATO, padrao na lista fechada,
 * valor do parametro `:tool` na lista fechada de ferramentas e FORMA CANONICA do caminho (sem codificacao %, ponto-ponto, barra
 * dupla, barra final, ponto-e-virgula nem diferenca de caixa): o caminho cru tem de ser identico ao caminho montado a partir do padrao.
 */
export function decideServiceAccountRoute(request: GuardRequestView): GuardDecision {
  if (!request.routePattern) return DENY('NO_ROUTE');
  const rule = SERVICE_ACCOUNT_ALLOWED_ROUTES.find((r) => r.pattern === request.routePattern);
  if (!rule) return DENY('ROUTE_NOT_ALLOWED');
  if (request.method !== rule.method) return DENY('METHOD_NOT_ALLOWED');
  const params = (request.params ?? {}) as Record<string, unknown>;
  let canonical = rule.pattern;
  if (rule.pattern.includes(':tool')) {
    const tool = params.tool;
    if (typeof tool !== 'string' || !TOOL_NAMES.has(tool)) return DENY('TOOL_NOT_ALLOWED');
    canonical = rule.pattern.replace(':tool', tool);
  }
  const rawPath = request.url.split('?')[0] ?? '';
  if (rawPath !== canonical) return DENY('NON_CANONICAL_PATH');
  return { allowed: true };
}

export const SERVICE_ACCOUNT_DENIED_CODE = 'SERVICE_ACCOUNT_ROUTE_DENIED';

/** Campos do log de recusa: SOMENTE metodo, padrao da rota, motivo e id do usuario (nunca cookie, corpo, query, username nem credencial). */
export function denialLogFields(
  user: { id: string },
  request: { method: string; routePattern: string | undefined },
  reason: string,
): Record<string, string | null> {
  return { event: 'service-account-route-denied', reason, method: request.method, route: request.routePattern ?? null, userId: user.id };
}
