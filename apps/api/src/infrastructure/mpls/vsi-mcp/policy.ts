import { vsiMcpDeniedHosts, vsiMcpEnabled, vsiMcpExecutorAccounts, vsiMcpServiceAccounts } from './access-profile';
import { vsiMcpServiceAccountIdsInvalid } from './service-account-guard';

/**
 * Politica de seguranca OBRIGATORIA do motor VSI por MCP (R3.2, arquitetura B2).
 *
 * Quando `VSI_MCP_ENABLED=true`, o motor SO e criado se a configuracao de seguranca estiver completa e consistente.
 * Ausente, invalida ou inconsistente => FALHA FECHADA: nenhum broker, nenhum coletor, nenhuma credencial aberta, nenhum SSH
 * (rotas respondem 503; a API e o AUTO continuam normalmente: a falha e do recurso, nunca do processo).
 *
 * Regras (cada violacao vira um CODIGO; nenhum valor de configuracao entra na mensagem ou no log):
 *  - `VSI_MCP_ACCESS_FILE` definido;
 *  - `VSI_MCP_EXECUTOR_ACCOUNTS`: 1..4 usernames validos (so estes executam ao vivo; ADMIN nunca executa);
 *  - `VSI_MCP_DENIED_HOST_IDS`: 1..16 hostIds validos (equipamentos excluidos, ex.: o roteador do AUTO);
 *  - `VSI_MCP_SERVICE_ACCOUNTS` contem TODOS os executores (conta de servico nunca cria aprovacao: aprovar e executar sao
 *    funcoes separadas, e o broker recusa conta de servico com papel ADMIN);
 *  - `VSI_MCP_SERVICE_ACCOUNT_IDS` (opcional, R3.3: ids persistentes das contas de servico), se presente, so com ids validos.
 */
export type VsiMcpPolicyProblem =
  | 'ACCESS_FILE_MISSING'
  | 'EXECUTOR_ACCOUNTS_MISSING'
  | 'EXECUTOR_ACCOUNTS_INVALID'
  | 'DENIED_HOST_IDS_MISSING'
  | 'DENIED_HOST_IDS_INVALID'
  | 'EXECUTORS_NOT_SERVICE_ACCOUNTS'
  | 'SERVICE_ACCOUNT_IDS_INVALID';

export interface VsiMcpPolicy {
  /** Motor habilitado pela flag. */
  readonly enabled: boolean;
  /** Politica completa e consistente (so faz sentido com `enabled`). */
  readonly ok: boolean;
  readonly problems: readonly VsiMcpPolicyProblem[];
}

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const HOST_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

export function evaluateVsiMcpPolicy(env: NodeJS.ProcessEnv = process.env): VsiMcpPolicy {
  const enabled = vsiMcpEnabled(env);
  if (!enabled) return { enabled, ok: false, problems: [] };
  const problems: VsiMcpPolicyProblem[] = [];
  if (!(env.VSI_MCP_ACCESS_FILE ?? '').trim()) problems.push('ACCESS_FILE_MISSING');
  const executors = vsiMcpExecutorAccounts(env);
  if (executors.size === 0) problems.push('EXECUTOR_ACCOUNTS_MISSING');
  else if (executors.size > 4 || [...executors].some((u) => !USERNAME.test(u))) problems.push('EXECUTOR_ACCOUNTS_INVALID');
  const denied = vsiMcpDeniedHosts(env);
  if (denied.size === 0) problems.push('DENIED_HOST_IDS_MISSING');
  else if (denied.size > 16 || [...denied].some((id) => !HOST_ID.test(id))) problems.push('DENIED_HOST_IDS_INVALID');
  const service = vsiMcpServiceAccounts(env);
  if (executors.size > 0 && [...executors].some((u) => !service.has(u))) problems.push('EXECUTORS_NOT_SERVICE_ACCOUNTS');
  if (vsiMcpServiceAccountIdsInvalid(env)) problems.push('SERVICE_ACCOUNT_IDS_INVALID');
  return { enabled, ok: problems.length === 0, problems };
}
