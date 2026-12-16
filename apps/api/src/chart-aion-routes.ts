/**
 * Módulo GRÁFICOS — AION (F4), contexto exclusivo AION_CHARTS.
 *
 *   GET    /api/charts/v1/aion/status                       estado (ligado/desligado, provedor, limites, consumo do dia)
 *   GET    /api/charts/v1/aion/conversations                as minhas conversas (retenção de 7 dias)
 *   POST   /api/charts/v1/aion/conversations                nova conversa (rascunho base opcional, validado)
 *   GET    /api/charts/v1/aion/conversations/:id            conversa (só o dono)
 *   POST   /api/charts/v1/aion/conversations/:id/messages   pedido em linguagem natural ⇒ rascunho proposto
 *   DELETE /api/charts/v1/aion/conversations/:id            apaga a conversa
 *   DELETE /api/charts/v1/aion/conversations                apaga TODAS as minhas conversas (F5)
 *   PUT    /api/charts/v1/aion/admin/kill-switch            F5, só ADMIN: liga/desliga o kill switch (auditado)
 *
 * NÃO GRAVA DASHBOARDS: não há rota, ferramenta nem dependência para o serviço de dashboards guardados. A gravação
 * continua a ser feita pelo utilizador no editor (F3b), com confirmação. Sempre exige utilizador autenticado,
 * papéis ADMIN/OPERATOR/VIEWER, isolamento por operadora (409) e `Cache-Control: no-store`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AION_CHARTS_LIMITS, CHART_DASHBOARD_STORAGE_LIMITS } from '@gmj/shared';
import { ChartAionError, type ChartAionService, type ChartAionUser } from './infrastructure/chart-aion/chart-aion-service';

export interface ChartAionRoutesDeps {
  service: ChartAionService;
  currentUser: (request: FastifyRequest) => Promise<ChartAionUser | null>;
  /** F5: kill switch (só existe com o governador do piloto). */
  killSwitch?: { set(engaged: boolean, by: string): void; engaged(): boolean } | null;
  /** Auditoria das ações administrativas (sem conteúdo). */
  adminAudit?: (event: { action: 'KILL_SWITCH'; engaged: boolean; userId: string }) => void;
}

const OPERATOR = z.string().trim().min(1).max(40).optional();
const ID = z.string().uuid();
const BODY_LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes + 16 * 1024;

const createSchema = z.object({ draft: z.unknown().optional(), operator: OPERATOR }).strict();
const messageSchema = z.object({ text: z.string().trim().min(1).max(AION_CHARTS_LIMITS.maxMessageChars), draft: z.unknown().optional(), operator: OPERATOR }).strict();
const operatorQuery = z.object({ operator: OPERATOR }).strict();
const killSwitchSchema = z.object({ engaged: z.boolean() }).strict();

function issuesOf(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join('.') || '(corpo)', message: issue.code === 'unrecognized_keys' ? 'Campo não permitido.' : 'Valor inválido.' }));
}

export function registerChartAionRoutes(app: FastifyInstance, deps: ChartAionRoutesDeps): void {
  const { service } = deps;

  const userOf = async (request: FastifyRequest, reply: FastifyReply): Promise<ChartAionUser | null> => {
    const user = await deps.currentUser(request);
    if (!user) {
      await reply.code(401).send({ message: 'Não autenticado' });
      return null;
    }
    return user;
  };

  const scopeOk = async (operator: string | undefined, reply: FastifyReply): Promise<boolean> => {
    if (!operator || operator.trim().toUpperCase() === service.operator.trim().toUpperCase()) return true;
    await reply.code(409).send({ code: 'OPERATOR_SCOPE_VIOLATION', message: `Esta instalação atende apenas a operadora ${service.operator}` });
    return false;
  };

  const invalid = (reply: FastifyReply, error: z.ZodError) => reply.code(400).send({ code: 'AION_CHARTS_REQUEST_INVALID', message: 'Pedido inválido', issues: issuesOf(error) });

  const run = async (reply: FastifyReply, work: () => Promise<unknown> | unknown) => {
    reply.header('cache-control', 'no-store');
    try {
      return await work();
    } catch (error) {
      if (error instanceof ChartAionError) {
        return reply.code(error.status).send({ code: error.code, message: error.message, ...(error.issues.length ? { issues: error.issues } : {}) });
      }
      throw error;
    }
  };

  const idOf = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const parsed = z.object({ id: ID }).safeParse(request.params);
    if (!parsed.success) {
      void reply.code(404).send({ code: 'AION_CHARTS_NOT_FOUND', message: 'Conversa não encontrada.' });
      return null;
    }
    return parsed.data.id;
  };

  app.get('/api/charts/v1/aion/status', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => service.status(user));
  });

  app.get('/api/charts/v1/aion/conversations', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => ({ operator: service.operator, items: service.listConversations(user) }));
  });

  app.post('/api/charts/v1/aion/conversations', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = createSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => reply.code(201).send(await service.createConversation(user, { draft: body.data.draft })));
  });

  app.get('/api/charts/v1/aion/conversations/:id', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request, reply);
    if (!id) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => service.getConversation(user, id));
  });

  app.post('/api/charts/v1/aion/conversations/:id/messages', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request, reply);
    if (!id) return reply;
    const body = messageSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    // G07-A: se o cliente fechar o pedido (botão Cancelar), a chamada ao modelo é abortada e nada é gravado.
    const controller = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableFinished) controller.abort();
    };
    reply.raw.on('close', onClose);
    try {
      return await run(reply, () => service.sendMessage(user, id, { text: body.data.text, draft: body.data.draft }, { signal: controller.signal }));
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  app.delete('/api/charts/v1/aion/conversations/:id', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request, reply);
    if (!id) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => {
      service.deleteConversation(user, id);
      return reply.code(204).send();
    });
  });

  app.delete('/api/charts/v1/aion/conversations', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => ({ deleted: service.deleteAllConversations(user) }));
  });

  app.put('/api/charts/v1/aion/admin/kill-switch', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    reply.header('cache-control', 'no-store');
    if (user.role !== 'ADMIN') return reply.code(403).send({ code: 'AION_CHARTS_FORBIDDEN', message: 'Só administradores controlam o kill switch.' });
    if (!deps.killSwitch) return reply.code(409).send({ code: 'AION_CHARTS_NO_GOVERNOR', message: 'Kill switch indisponível: o provedor atual não usa o governador do piloto.' });
    const body = killSwitchSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    deps.killSwitch.set(body.data.engaged, user.id);
    deps.adminAudit?.({ action: 'KILL_SWITCH', engaged: body.data.engaged, userId: user.id });
    return { engaged: deps.killSwitch.engaged() };
  });
}
