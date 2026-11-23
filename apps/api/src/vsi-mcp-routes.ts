import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthUser } from '@gmj/shared';
import { z } from 'zod';
import type { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { VSI_MCP_TOOLS, approvalScope, hostIdSchema, vsiNameSchema, type VsiMcpToolName } from './infrastructure/mpls/vsi-mcp/contracts';
import { VsiMcpToolError, type VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import { vsiMcpDeniedHosts, vsiMcpEnabled, vsiMcpServiceAccounts } from './infrastructure/mpls/vsi-mcp/access-profile';
import { isVsiMcpServiceAccount, vsiMcpServiceAccountIds } from './infrastructure/mpls/vsi-mcp/service-account-guard';

/**
 * Rotas do diagnostico VSI/MPLS para MCP.
 *
 *   GET  /api/vsi-mcp/status              estado do recurso (sempre registrada)
 *   POST /api/vsi-mcp/approvals           ADMIN: cria aprovacao one-shot (host + VSI)
 *   POST /api/vsi-mcp/tools/:tool         executa uma das 8 ferramentas
 *
 * Default DESLIGADO (VSI_MCP_ENABLED != true): so /status responde; as demais
 * devolvem 503 e nenhum coletor e criado.
 */
/** Identificador de correlacao opcional (cabecalho `x-correlation-id`): so acompanha a auditoria, nunca decide acesso. */
const CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/;
export function correlationIdOf(headers: Record<string, unknown>): string | undefined {
  const raw = headers['x-correlation-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && CORRELATION_ID.test(value) ? value : undefined;
}

export function registerVsiMcpRoutes(
  app: FastifyInstance,
  tools: VsiMcpTools | null,
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>,
  approvals: VsiDiagnosticApprovalStore,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const enabled = vsiMcpEnabled(env) && tools !== null;

  app.get('/api/vsi-mcp/status', async (request, reply) => {
    const user = await currentUser(request);
    if (!user) return reply.code(401).send({ message: 'Sessão operacional obrigatória' });
    // `liveSessions`: sessoes SSH de diagnostico abertas agora (0 = nenhuma execucao anterior pode estar ativa).
    // `reason`: flag ligada mas motor NAO criado (politica de seguranca ausente/invalida) => falha fechada.
    return reply.send({
      enabled,
      tools: Object.keys(VSI_MCP_TOOLS),
      liveSessions: enabled ? tools!.liveSessions() : 0,
      // R3.3: o bloqueio central de rotas da conta de servico esta configurado (usernames/ids) e o chamador e reconhecido como tal.
      serviceAccountGuard: {
        enforced: vsiMcpServiceAccounts(env).size + vsiMcpServiceAccountIds(env).size > 0,
        accounts: vsiMcpServiceAccounts(env).size,
        ids: vsiMcpServiceAccountIds(env).size,
        callerIsServiceAccount: isVsiMcpServiceAccount(user, env),
      },
      ...(vsiMcpEnabled(env) && tools === null ? { reason: 'POLICY_INCOMPLETE' } : {}),
    });
  });

  if (!enabled) {
    const disabled = async (_request: FastifyRequest, reply: import('fastify').FastifyReply) =>
      reply.code(503).send({
        message: vsiMcpEnabled(env)
          ? 'Diagnostico VSI por MCP indisponivel: politica de seguranca ausente ou invalida (falha fechada).'
          : 'Diagnostico VSI por MCP desabilitado (VSI_MCP_ENABLED!=true).',
        enabled: false,
      });
    app.post('/api/vsi-mcp/approvals', disabled);
    app.post('/api/vsi-mcp/tools/:tool', disabled);
    return;
  }

  app.post('/api/vsi-mcp/approvals', async (request, reply) => {
    const user = await currentUser(request);
    if (!user) return reply.code(401).send({ message: 'Sessão operacional obrigatória' });
    if (user.role !== 'ADMIN') return reply.code(403).send({ message: 'Criação de aprovação exige ADMIN' });
    // Conta de SERVICO (ex.: MCP) nunca aprova: aprovar e executar sao funcoes separadas.
    if (vsiMcpServiceAccounts(env).has(user.username))
      return reply.code(403).send({ message: 'Conta de servico nao pode criar aprovacao' });
    const body = z
      .object({ hostId: hostIdSchema, vsiName: vsiNameSchema.optional(), ttlSeconds: z.number().int().min(30).max(900).optional() })
      .strict()
      .parse(request.body ?? {});
    // Equipamento excluido (ex.: o roteador do AUTO): nem aprovacao se cria.
    if (vsiMcpDeniedHosts(env).has(body.hostId)) return reply.code(403).send({ message: 'Equipamento excluido do diagnostico VSI', code: 'HOST_DENIED' });
    return reply
      .code(201)
      .send(approvals.create({ hostId: body.hostId, vsiId: approvalScope(body.vsiName), createdBy: user.username, ttlSeconds: body.ttlSeconds }));
  });

  app.post('/api/vsi-mcp/tools/:tool', async (request, reply) => {
    const user = await currentUser(request);
    if (!user) return reply.code(401).send({ message: 'Sessão operacional obrigatória' });
    const { tool } = z
      .object({ tool: z.enum(Object.keys(VSI_MCP_TOOLS) as [VsiMcpToolName, ...VsiMcpToolName[]]) })
      .strict()
      .parse(request.params);
    z.object({}).strict().parse(request.query ?? {});
    // Cancelamento efetivo: se o cliente desconecta antes da resposta, a sessao SSH e derrubada pela API.
    const cancel = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) cancel.abort('CLIENT_DISCONNECTED');
    });
    const correlationId = correlationIdOf(request.headers);
    if (correlationId) request.log.info({ correlationId, userId: user.id, tool }, 'vsi-mcp: chamada de ferramenta correlacionada');
    try {
      return reply.send(await tools!.call(tool, request.body, user, cancel.signal, { correlationId }));
    } catch (error) {
      if (error instanceof VsiMcpToolError)
        return reply.code(error.httpStatus).send({ message: error.message, code: error.code });
      throw error;
    }
  });
}
