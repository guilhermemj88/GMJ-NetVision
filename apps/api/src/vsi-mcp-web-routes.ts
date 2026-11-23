import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  VSI_MCP_TOOL_NAMES,
  VSI_MCP_WEB_TOOL_NAMES,
  type AuthUser,
  type VsiMcpCoverageHost,
  type VsiMcpCoverageStatus,
  type VsiMcpCoverageSummary,
  VSI_MCP_COVERAGE_STATUSES,
  type VsiMcpWebExecutorState,
  type VsiMcpWebOutcome,
  type VsiMcpWebStatus,
} from '@gmj/shared';
import { VSI_APPROVAL_DEFAULT_TTL_SECONDS, VSI_APPROVAL_MAX_TTL_SECONDS, VSI_APPROVAL_MIN_TTL_SECONDS, type VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { approvalScope, hostIdSchema, interfaceNameSchema, vsiNameSchema } from './infrastructure/mpls/vsi-mcp/contracts';
import {
  readVsiMcpProfiles,
  vsiMcpDeniedHosts,
  vsiMcpEnabled,
  vsiMcpExecutorAllowed,
  vsiMcpServiceAccounts,
  type VsiMcpAccessProfile,
} from './infrastructure/mpls/vsi-mcp/access-profile';
import { COVERAGE_MESSAGES } from './infrastructure/mpls/vsi-mcp/coverage-policy';
import type { VsiMcpCoverageSnapshot } from './infrastructure/mpls/vsi-mcp/profile-source';
import { isVsiMcpServiceAccount, vsiMcpServiceAccountIds } from './infrastructure/mpls/vsi-mcp/service-account-guard';
import { WebExecutionError, type VsiMcpWebExecutions } from './infrastructure/mpls/vsi-mcp/web-executions';
import { OUTCOME_MESSAGES, approvalOutcome, hostCapability, isLiveExecution, toolInfos, toolMode } from './infrastructure/mpls/vsi-mcp/web-policy';

/**
 * Diagnostico VSI iniciado pela WEB atraves do MCP DEDICADO (127.0.0.1:3343). A API e INTERMEDIARIA: valida sessao, papel, perfil/host
 * e aprovacao e DELEGA ao dedicado; ela nao executa a ferramenta nem abre SSH neste fluxo. Rotas:
 *
 *   GET  /api/vsi-mcp/web/status                    executor (conta de servico), equipamentos autorizados, limites
 *   GET  /api/vsi-mcp/web/hosts/:hostId             situacao do equipamento e ferramentas realmente disponiveis
 *   GET  /api/vsi-mcp/web/coverage                  cobertura por equipamento do inventario (elegivel / nao suportado + motivo)
 *   POST /api/vsi-mcp/web/approvals                 ADMIN: aprovacao one-shot SOMENTE para equipamento autorizado
 *   POST /api/vsi-mcp/web/executions                ADMIN/OPERATOR: inicia a ferramenta (202 + executionId)
 *   GET  /api/vsi-mcp/web/executions                resumo das execucoes (proprias; ADMIN ve todas)
 *   GET  /api/vsi-mcp/web/executions/:id            estado, comandos enviados e envelope integral
 *   POST /api/vsi-mcp/web/executions/:id/cancel     cancela (derruba a sessao SSH)
 *
 * SEGURANCA (deny-by-default, tudo no backend):
 *  - a execucao passa pelo socket do MCP dedicado, que se autentica na API como a conta de servico (`svc-mcp-vsi`); o token do
 *    cliente MCP e lido de arquivo no backend. O navegador nao recebe senha, token nem acesso a porta 3343, e a propria conta de
 *    servico nao alcanca estas rotas (bloqueio central R3.3). Dedicado indisponivel => falha explicita, SEM execucao direta;
 *  - so equipamento com perfil MCP VIGENTE e fora de VSI_MCP_DENIED_HOST_IDS; nenhuma ampliacao automatica;
 *  - ferramentas ao vivo exigem aprovacao ADMIN one-shot do host/VSI, validada (sem consumir) ANTES de abrir qualquer coisa;
 *  - `homologation`, comandos livres e ferramentas de escrita nao existem neste contrato (schema `.strict()`);
 *  - cada camada reavalia: Web (perfil/F1A/aprovacao), MCP dedicado (allowlist/F1A/concorrencia/papel) e API (executor, host excluido, perfil, broker);
 *  - um `correlationId` (`web-<uuid>`) liga usuario, aprovacao, chamada MCP e cada comando SSH nos logs.
 * Nada aqui toca o diagnostico legado nem as rotas /api/vsi-mcp/{status,approvals,tools}.
 */

export interface VsiMcpWebRoutesDeps {
  /** `null` = motor MCP da API nao criado (desligado ou politica incompleta): o dedicado nao teria o que chamar. */
  executions: VsiMcpWebExecutions | null;
  /** Estado do MCP dedicado (configuracao + /health); nunca executa nada. */
  mcp: { readonly configured: boolean; health(): Promise<boolean> };
  approvals: VsiDiagnosticApprovalStore;
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>;
  /** Resolve a identidade operacional da conta de servico pelo username exato (sem credencial). */
  resolveServiceAccount: (username: string) => Promise<AuthUser | null>;
  env?: NodeJS.ProcessEnv;
  /** Substituivel em teste; padrao le o arquivo de perfis do MCP (`VSI_MCP_ACCESS_FILE`). */
  readProfiles?: () => Promise<readonly VsiMcpAccessProfile[]>;
  /** Avaliacao de cobertura por equipamento (fonte unica de perfis: `createVsiMcpProfileSource`). Ausente = rota 404. */
  coverage?: () => Promise<VsiMcpCoverageSnapshot>;
  now?: () => number;
}

const executionBody = z
  .object({
    tool: z.enum(VSI_MCP_WEB_TOOL_NAMES),
    hostId: hostIdSchema,
    vsiName: vsiNameSchema.optional(),
    source: z.enum(['PERSISTED', 'LIVE']).optional(),
    approvalId: z.uuid().optional(),
    includeMac: z.boolean().optional(),
    interfaces: z.array(interfaceNameSchema).min(1).max(8).optional(),
    vlanId: z.number().int().min(1).max(4094).optional(),
    carrierInterfaces: z.array(interfaceNameSchema).min(1).max(4).optional(),
    eTrunkIds: z.array(z.number().int().min(1).max(16)).min(1).max(4).optional(),
    maxEntries: z.number().int().min(1).max(500).optional(),
  })
  .strict();

const approvalBody = z
  .object({ hostId: hostIdSchema, vsiName: vsiNameSchema.optional(), ttlSeconds: z.number().int().min(VSI_APPROVAL_MIN_TTL_SECONDS).max(VSI_APPROVAL_MAX_TTL_SECONDS).optional() })
  .strict();

const executionIdParams = z.object({ id: z.uuid() }).strict();
const hostParams = z.object({ hostId: hostIdSchema }).strict();
const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).optional() }).strict();

type Executor = Pick<AuthUser, 'id' | 'username'>;

export function registerVsiMcpWebRoutes(app: FastifyInstance, deps: VsiMcpWebRoutesDeps): void {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const profiles = deps.readProfiles ?? (() => readVsiMcpProfiles(env.VSI_MCP_ACCESS_FILE));

  const refuse = (reply: FastifyReply, status: number, code: VsiMcpWebOutcome | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND', message?: string) =>
    reply
      .code(status)
      .header('Cache-Control', 'no-store')
      .send({ code, message: message ?? (code in OUTCOME_MESSAGES ? OUTCOME_MESSAGES[code as VsiMcpWebOutcome] : code) });

  /** Humano autenticado com papel permitido. A conta de servico nunca usa estas rotas (alem do bloqueio central R3.3). */
  async function authorize(request: FastifyRequest, reply: FastifyReply, roles: ReadonlyArray<AuthUser['role']>): Promise<AuthUser | null> {
    const user = await deps.currentUser(request);
    if (!user) {
      void refuse(reply, 401, 'UNAUTHENTICATED', 'Sessão operacional obrigatória');
      return null;
    }
    if (!roles.includes(user.role) || isVsiMcpServiceAccount(user, env)) {
      void refuse(reply, 403, 'FORBIDDEN', 'Esta ação exige ADMIN ou OPERATOR humano.');
      return null;
    }
    return user;
  }

  async function executorState(): Promise<{ state: VsiMcpWebExecutorState; executor: Executor | null }> {
    const names = [...vsiMcpServiceAccounts(env)];
    const base = { engineEnabled: deps.executions !== null };
    if (!vsiMcpEnabled(env)) return { state: { ...base, available: false, username: null, reason: 'ENGINE_DISABLED' }, executor: null };
    if (deps.executions === null) return { state: { ...base, available: false, username: null, reason: 'POLICY_INCOMPLETE' }, executor: null };
    if (!deps.mcp.configured) return { state: { ...base, available: false, username: null, reason: 'MCP_NOT_CONFIGURED' }, executor: null };
    if (names.length !== 1) return { state: { ...base, available: false, username: null, reason: 'SERVICE_ACCOUNT_NOT_CONFIGURED' }, executor: null };
    const username = names[0]!;
    const unavailable = { state: { ...base, available: false, username, reason: 'SERVICE_ACCOUNT_UNAVAILABLE' as const }, executor: null };
    const account = await deps.resolveServiceAccount(username);
    // OPERATOR (nunca ADMIN), habilitada, vinculada por id ao bloqueio central e aceita pela politica de executores.
    if (!account || account.role !== 'OPERATOR') return unavailable;
    const ids = vsiMcpServiceAccountIds(env);
    if (ids.size > 0 && !ids.has(account.id)) return unavailable;
    if (!vsiMcpExecutorAllowed(account, env)) return unavailable;
    // O dedicado precisa estar de pe: sem ele nao ha execucao (nenhuma alternativa direta na API).
    if (!(await deps.mcp.health())) return { state: { ...base, available: false, username, reason: 'MCP_UNAVAILABLE' as const }, executor: null };
    return { state: { ...base, available: true, username, reason: null }, executor: { id: account.id, username: account.username } };
  }

  app.get('/api/vsi-mcp/web/status', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const list = await profiles();
    const denied = vsiMcpDeniedHosts(env);
    const authorized = [...new Set(list.map((p) => p.hostId))].filter((id) => hostCapability(list, id, denied, now()).status === 'AUTHORIZED');
    const body: VsiMcpWebStatus = {
      executor: (await executorState()).state,
      authorizedHostCount: authorized.length,
      authorizedHostIds: authorized,
      publishedTools: [...VSI_MCP_TOOL_NAMES],
      limits: {
        approvalTtlSeconds: { min: VSI_APPROVAL_MIN_TTL_SECONDS, default: VSI_APPROVAL_DEFAULT_TTL_SECONDS, max: VSI_APPROVAL_MAX_TTL_SECONDS },
        deadlineSeconds: 90,
      },
    };
    return reply.header('Cache-Control', 'no-store').send(body);
  });

  app.get('/api/vsi-mcp/web/hosts/:hostId', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const params = hostParams.safeParse(request.params);
    if (!params.success) return refuse(reply, 400, 'INVALID_REQUEST');
    return reply.header('Cache-Control', 'no-store').send(hostCapability(await profiles(), params.data.hostId, vsiMcpDeniedHosts(env), now()));
  });

  if (deps.coverage) {
    const coverage = deps.coverage;
    app.get('/api/vsi-mcp/web/coverage', async (request, reply) => {
      const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
      if (!user) return reply;
      const { hosts, assessments } = await coverage();
      const byId = new Map(hosts.map((h) => [h.id, h]));
      const rows: VsiMcpCoverageHost[] = assessments.map((a) => {
        const host = byId.get(a.hostId)!;
        const eligible = a.status === 'ELIGIBLE' && a.profile !== null;
        const family = a.profile?.family ?? null;
        return {
          hostId: a.hostId,
          name: host.name,
          vendor: host.vendor || null,
          model: a.model ?? (host.model || null),
          family: a.family,
          release: a.release,
          status: a.status,
          reason: a.reason,
          message: COVERAGE_MESSAGES[a.reason],
          operations: eligible ? [...a.profile!.operations] : [],
          tools: toolInfos(eligible ? 'AUTHORIZED' : vsiMcpDeniedHosts(env).has(a.hostId) ? 'HOST_DENIED' : 'NO_PROFILE', eligible ? a.profile!.operations : [], family as never),
        };
      });
      const byStatus = Object.fromEntries(VSI_MCP_COVERAGE_STATUSES.map((s) => [s, 0])) as Record<VsiMcpCoverageStatus, number>;
      for (const row of rows) byStatus[row.status] += 1;
      const body: VsiMcpCoverageSummary = { total: rows.length, sshConfigured: hosts.filter((h) => h.sshEnabled).length, byStatus, hosts: rows };
      return reply.header('Cache-Control', 'no-store').send(body);
    });
  }

  if (deps.executions === null) {
    const disabled = async (_request: FastifyRequest, reply: FastifyReply) =>
      refuse(reply, 503, 'EXECUTOR_UNAVAILABLE', vsiMcpEnabled(env) ? 'Diagnóstico MCP indisponível: política de segurança ausente ou inválida (falha fechada).' : 'Diagnóstico MCP desabilitado (VSI_MCP_ENABLED!=true).');
    app.post('/api/vsi-mcp/web/approvals', disabled);
    app.post('/api/vsi-mcp/web/executions', disabled);
    app.get('/api/vsi-mcp/web/executions', disabled);
    app.get('/api/vsi-mcp/web/executions/:id', disabled);
    app.post('/api/vsi-mcp/web/executions/:id/cancel', disabled);
    return;
  }
  const executions = deps.executions;

  /** Equipamento autorizado ou recusa explicita (403) — usado por aprovacao e execucao. */
  async function requireAuthorizedHost(hostId: string, reply: FastifyReply) {
    const cap = hostCapability(await profiles(), hostId, vsiMcpDeniedHosts(env), now());
    if (cap.status === 'HOST_DENIED') {
      void refuse(reply, 403, 'HOST_DENIED');
      return null;
    }
    if (cap.status !== 'AUTHORIZED') {
      void refuse(reply, 403, 'HOST_NOT_AUTHORIZED', cap.status === 'PROFILE_EXPIRED' ? 'Perfil MCP deste equipamento expirou: coleta MCP não autorizada.' : 'Equipamento sem perfil MCP: coleta MCP não autorizada.');
      return null;
    }
    return cap;
  }

  app.post('/api/vsi-mcp/web/approvals', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN']);
    if (!user) return reply;
    const body = approvalBody.safeParse(request.body ?? {});
    if (!body.success) return refuse(reply, 400, 'INVALID_REQUEST');
    if (!(await requireAuthorizedHost(body.data.hostId, reply))) return reply;
    const approval = deps.approvals.create({
      hostId: body.data.hostId,
      vsiId: approvalScope(body.data.vsiName),
      createdBy: user.username,
      ttlSeconds: body.data.ttlSeconds,
      now: now(),
    });
    return reply.code(201).header('Cache-Control', 'no-store').send(approval);
  });

  app.post('/api/vsi-mcp/web/executions', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const parsed = executionBody.safeParse(request.body ?? {});
    if (!parsed.success) return refuse(reply, 400, 'INVALID_REQUEST', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 240));
    const b = parsed.data;
    const cap = await requireAuthorizedHost(b.hostId, reply);
    if (!cap) return reply;

    const mode = toolMode(b.tool);
    if (mode === 'LIVE_ALWAYS' && b.source === 'PERSISTED') return refuse(reply, 400, 'INVALID_REQUEST', 'Esta ferramenta só existe ao vivo (SSH).');
    const source: 'PERSISTED' | 'LIVE' = mode === 'LIVE_ALWAYS' ? 'LIVE' : (b.source ?? 'PERSISTED');
    if (b.tool !== 'list_vsi' && !b.vsiName) return refuse(reply, 400, 'INVALID_REQUEST', 'vsiName é obrigatório para esta ferramenta.');
    const live = isLiveExecution(b.tool, source);
    const info = cap.tools.find((t) => t.name === b.tool);
    if (!info || !info.available || (live && !info.liveAvailable)) return refuse(reply, 403, 'HOST_NOT_AUTHORIZED', 'A operação não está autorizada no perfil MCP deste equipamento.');

    const { state, executor } = await executorState();
    if (!executor) {
      const mcpDown = state.reason === 'MCP_NOT_CONFIGURED' || state.reason === 'MCP_UNAVAILABLE';
      const code = mcpDown ? 'MCP_UNAVAILABLE' : 'EXECUTOR_UNAVAILABLE';
      return refuse(reply, 503, code, `${OUTCOME_MESSAGES[code]} (${state.reason ?? 'indisponível'})`);
    }

    if (live) {
      // Aprovacao validada SEM consumir (inclusive "nao foi criada pelo executor"): a recusa chega antes de qualquer job.
      if (!b.approvalId) return refuse(reply, 423, 'APPROVAL_MISSING');
      try {
        deps.approvals.peek(b.approvalId, b.hostId, approvalScope(b.tool === 'list_vsi' ? undefined : b.vsiName), now(), executor.username);
      } catch (error) {
        return refuse(reply, 423, approvalOutcome((error as Error).message));
      }
    }

    const input = toolInput(b, source);
    try {
      const started = executions.start({
        requester: { id: user.id, username: user.username, role: user.role as 'ADMIN' | 'OPERATOR' },
        executor: { id: executor.id, username: executor.username },
        tool: b.tool,
        source,
        hostId: b.hostId,
        vsiName: b.tool === 'list_vsi' ? null : (b.vsiName ?? null),
        approvalId: live ? (b.approvalId ?? null) : null,
        input,
      });
      return reply.code(202).header('Cache-Control', 'no-store').send(started);
    } catch (error) {
      if (error instanceof WebExecutionError) return refuse(reply, error.httpStatus, 'BUSY', error.message);
      throw error;
    }
  });

  app.get('/api/vsi-mcp/web/executions', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const query = listQuery.safeParse(request.query ?? {});
    if (!query.success) return refuse(reply, 400, 'INVALID_REQUEST');
    return reply.header('Cache-Control', 'no-store').send({ executions: executions.list(user, query.data.limit ?? 20) });
  });

  app.get('/api/vsi-mcp/web/executions/:id', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const params = executionIdParams.safeParse(request.params);
    if (!params.success) return refuse(reply, 404, 'NOT_FOUND', 'Execução não encontrada.');
    try {
      return reply.header('Cache-Control', 'no-store').send(executions.get(params.data.id, user));
    } catch (error) {
      if (error instanceof WebExecutionError) return refuse(reply, error.httpStatus, 'NOT_FOUND', error.message);
      throw error;
    }
  });

  app.post('/api/vsi-mcp/web/executions/:id/cancel', async (request, reply) => {
    const user = await authorize(request, reply, ['ADMIN', 'OPERATOR']);
    if (!user) return reply;
    const params = executionIdParams.safeParse(request.params);
    if (!params.success) return refuse(reply, 404, 'NOT_FOUND', 'Execução não encontrada.');
    try {
      return reply.header('Cache-Control', 'no-store').send(executions.cancel(params.data.id, user));
    } catch (error) {
      if (error instanceof WebExecutionError) return refuse(reply, error.httpStatus, 'NOT_FOUND', error.message);
      throw error;
    }
  });
}

/** Entrada da ferramenta MCP a partir do corpo da Web: so campos do contrato `.strict()` dela; `homologation` nunca e enviado. */
function toolInput(b: z.infer<typeof executionBody>, source: 'PERSISTED' | 'LIVE'): Record<string, unknown> {
  const pick = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (b.tool) {
    case 'list_vsi':
      return pick({ hostId: b.hostId, source, approvalId: source === 'LIVE' ? b.approvalId : undefined, limit: 200 });
    case 'get_vsi_details':
    case 'get_vsi_ac_bindings':
    case 'get_vsi_pseudowires':
      return pick({ hostId: b.hostId, vsiName: b.vsiName, source, approvalId: source === 'LIVE' ? b.approvalId : undefined });
    case 'get_vsi_mac_table':
      return pick({ hostId: b.hostId, vsiName: b.vsiName, approvalId: b.approvalId, maxEntries: b.maxEntries });
    case 'get_vsi_vlan_encapsulation':
      return pick({ hostId: b.hostId, vsiName: b.vsiName, approvalId: b.approvalId, interfaces: b.interfaces, vlanId: b.vlanId, carrierInterfaces: b.carrierInterfaces });
    case 'diagnose_vsi':
      return pick({ hostId: b.hostId, vsiName: b.vsiName, approvalId: b.approvalId, includeMac: b.includeMac, interfaces: b.interfaces, vlanId: b.vlanId, carrierInterfaces: b.carrierInterfaces, eTrunkIds: b.eTrunkIds });
  }
}
