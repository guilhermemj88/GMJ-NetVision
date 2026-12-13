import type { HostRepository } from '../../persistence/host-repository';
import type { MplsRepository } from '../mpls-repository';
import type { VsiDiagnosticApprovalStore } from '../vsi-diagnostic-approval';
import { readVsiMcpProfiles, vsiMcpDeniedHosts, vsiMcpExecutorAllowed, vsiMcpServiceAccounts, type VsiMcpAccessProfile } from './access-profile';
import { SshVsiMcpLiveCollector } from './live-collector';
import { evaluateVsiMcpPolicy, type VsiMcpPolicy } from './policy';
import { SshCredentialBroker } from './ssh-credential-broker';
import type { VsiMcpToolName } from './contracts';
import { VsiMcpTools } from './tools';

/**
 * UNICO ponto que monta o motor VSI por MCP (usado pela API de producao e pela API de laboratorio dos testes).
 *
 * Sem `VSI_MCP_ENABLED=true`: nada e criado. Com a flag mas SEM politica de seguranca completa
 * (`evaluateVsiMcpPolicy`): nada e criado e o motivo (so codigos) vai para o log de erro => falha fechada.
 */
export interface VsiMcpEngineLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface VsiMcpCommandEvent {
  tool: VsiMcpToolName;
  operatorId: string;
  hostId: string;
  command: string;
  correlationId?: string;
}

export interface VsiMcpEngine {
  readonly policy: VsiMcpPolicy;
  readonly broker: SshCredentialBroker | null;
  readonly tools: VsiMcpTools | null;
  /**
   * Observa cada comando somente-leitura enviado (a MESMA trilha auditavel do log `vsi-mcp: comando somente leitura`).
   * Usado pela Web para mostrar os comandos efetivamente enviados; o listener nao altera nem bloqueia a coleta.
   * Devolve a funcao que remove o listener.
   */
  onCommand(listener: (event: VsiMcpCommandEvent) => void): () => void;
}

export interface VsiMcpEngineDeps {
  env: NodeJS.ProcessEnv;
  hosts: Pick<HostRepository, 'getHost' | 'getDecryptedSshCredentials'>;
  mpls: Pick<MplsRepository, 'listVsis'>;
  approvals: VsiDiagnosticApprovalStore;
  log: VsiMcpEngineLog;
  /** Fonte de perfis (padrao: so o arquivo explicito). Em producao: `createVsiMcpProfileSource().profiles` (explicito + derivado do inventario). */
  profiles?: () => Promise<VsiMcpAccessProfile[]>;
}

export function createVsiMcpEngine(deps: VsiMcpEngineDeps): VsiMcpEngine {
  const { env, log } = deps;
  const policy = evaluateVsiMcpPolicy(env);
  const listeners = new Set<(event: VsiMcpCommandEvent) => void>();
  const onCommand: VsiMcpEngine['onCommand'] = (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  if (!policy.enabled) return { policy, broker: null, tools: null, onCommand };
  if (!policy.ok) {
    log.error({ problems: policy.problems }, 'vsi-mcp: politica de seguranca ausente ou invalida; motor NAO criado (falha fechada)');
    return { policy, broker: null, tools: null, onCommand };
  }
  const broker = new SshCredentialBroker({
    hosts: deps.hosts,
    // Fonte AUTORITATIVA dos perfis: o broker le o arquivo; o coletor nao entrega nem escolhe perfil.
    profiles: deps.profiles ?? (() => readVsiMcpProfiles(env.VSI_MCP_ACCESS_FILE)),
    consumeApproval: (approvalId, hostId, scope, executor) => deps.approvals.consume(approvalId, hostId, scope, Date.now(), executor),
    serviceAccounts: () => vsiMcpServiceAccounts(env),
    deniedHosts: () => vsiMcpDeniedHosts(env),
    audit: (event) => log.info(event, 'ssh-credential-broker'),
  });
  const tools = new VsiMcpTools({
    hosts: deps.hosts,
    mpls: deps.mpls,
    live: new SshVsiMcpLiveCollector(deps.hosts, broker),
    // A aprovacao one-shot so e consumida pelo broker, que registra o grant exigido para descriptografar.
    consumeApproval: (approvalId, hostId, scope, operator) => broker.consumeApproval(approvalId, hostId, scope, operator),
    peekApproval: (approvalId, hostId, scope, operator) => void deps.approvals.peek(approvalId, hostId, scope, Date.now(), operator.username),
    audit: (event) => {
      log.info(event, 'vsi-mcp: comando somente leitura');
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          /* observador nunca interfere na coleta */
        }
      }
    },
    executorAllowed: (operator) => vsiMcpExecutorAllowed(operator, env),
    hostDenied: (hostId) => vsiMcpDeniedHosts(env).has(hostId),
    deny: (event) => log.warn(event, 'vsi-mcp: execucao ao vivo recusada pela politica'),
  });
  return { policy, broker, tools, onCommand };
}
