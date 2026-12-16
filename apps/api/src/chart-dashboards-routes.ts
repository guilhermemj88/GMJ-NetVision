/**
 * Módulo GRÁFICOS — dashboards guardados (F3b).
 *
 *   GET    /api/charts/v1/dashboards                    lista (meus + partilhados [+ órfãos p/ ADMIN])
 *   POST   /api/charts/v1/dashboards                    cria (uid gerado no servidor)
 *   POST   /api/charts/v1/dashboards/validate           valida um rascunho; NADA é gravado (editor e futura AION)
 *   GET    /api/charts/v1/dashboards/:id                lê (ETag = versão)
 *   PUT    /api/charts/v1/dashboards/:id                altera com `version` (409 se outra sessão gravou antes)
 *   POST   /api/charts/v1/dashboards/:id/duplicate      cópia pessoal (ou partilhada, se o papel permitir)
 *   DELETE /api/charts/v1/dashboards/:id?version=N      elimina com controle de versão
 *
 * Sempre exige usuário autenticado (até em DEMO_MODE: o dono é o usuário). Validação estrita, sem eco de entrada,
 * isolamento por operadora (409 OPERATOR_SCOPE_VIOLATION), corpo limitado, `Cache-Control: no-store`.
 * Só a definição declarativa é aceita: não há SQL, comandos ou configuração de rede nesta API.
 */
import { CHART_DASHBOARD_STORAGE_LIMITS, CHART_DASHBOARD_VISIBILITIES } from '@gmj/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ChartDashboardError, type ChartDashboardService, type ChartDashboardUser } from './infrastructure/chart-dashboards/chart-dashboard-service';

export interface ChartDashboardsRoutesDeps {
  service: ChartDashboardService;
  currentUser: (request: FastifyRequest) => Promise<ChartDashboardUser | null>;
}

const OPERATOR = z.string().trim().min(1).max(40).optional();
const ID = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const TITLE = z.string().trim().min(1).max(120);
const DESCRIPTION = z.string().trim().max(500).nullable();
const VISIBILITY = z.enum(CHART_DASHBOARD_VISIBILITIES as unknown as ['PRIVATE', 'SHARED']);
const VERSION = z.number().int().min(1).max(2_147_483_647);
/** Corpo: a definição chega como JSON e é validada pelo modelo partilhado (não pelo zod) para mensagens precisas. */
const BODY_LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes + 16 * 1024;

const createSchema = z.object({ title: TITLE, description: DESCRIPTION.optional(), visibility: VISIBILITY.default('PRIVATE'), definition: z.unknown(), operator: OPERATOR }).strict();
const catalogEnsureSchema = z.object({ catalogKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), definition: z.unknown(), operator: OPERATOR }).strict();
const updateSchema = z
  .object({ version: VERSION, title: TITLE.optional(), description: DESCRIPTION.optional(), visibility: VISIBILITY.optional(), definition: z.unknown().optional(), operator: OPERATOR })
  .strict();
const duplicateSchema = z.object({ title: TITLE.optional(), visibility: VISIBILITY.optional(), operator: OPERATOR }).strict();
const validateSchema = z.object({ definition: z.unknown(), operator: OPERATOR }).strict();
const operatorQuery = z.object({ operator: OPERATOR }).strict();
const deleteQuery = z.object({ version: z.coerce.number().int().min(1).max(2_147_483_647), operator: OPERATOR }).strict();

const ISSUE_MESSAGES: Record<string, string> = {
  invalid_type: 'Tipo inválido.',
  too_big: 'Acima do limite permitido.',
  too_small: 'Abaixo do mínimo permitido.',
  invalid_format: 'Formato inválido.',
  invalid_value: 'Valor não permitido.',
  unrecognized_keys: 'Campo não permitido.',
  invalid_union: 'Formato inválido.',
};

function issuesOf(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join('.') || '(corpo)', message: ISSUE_MESSAGES[issue.code] ?? 'Valor inválido.' }));
}

export function registerChartDashboardsRoutes(app: FastifyInstance, deps: ChartDashboardsRoutesDeps): void {
  const { service } = deps;

  const userOf = async (request: FastifyRequest, reply: FastifyReply): Promise<ChartDashboardUser | null> => {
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

  const invalid = (reply: FastifyReply, error: z.ZodError) => reply.code(400).send({ code: 'CHARTS_DASHBOARD_REQUEST_INVALID', message: 'Pedido inválido', issues: issuesOf(error) });

  const run = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      reply.header('cache-control', 'no-store');
      return await work();
    } catch (error) {
      if (error instanceof ChartDashboardError) return reply.code(error.status).send({ code: error.code, message: error.message, ...error.extra });
      throw error;
    }
  };

  const idOf = (request: FastifyRequest) => ID.safeParse((request.params as { id?: unknown } | undefined)?.id);

  app.get('/api/charts/v1/dashboards', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => service.list(user));
  });

  app.post('/api/charts/v1/dashboards/validate', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = validateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => service.validateDraft(user, body.data.definition));
  });

  app.post('/api/charts/v1/dashboards/catalog', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = catalogEnsureSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => {
      const result = await service.ensureCatalog(user, { catalogKey: body.data.catalogKey, definition: body.data.definition });
      reply.code(result.created ? 201 : 200).header('etag', `"${result.record.version}"`);
      return result.record;
    });
  });

  app.post('/api/charts/v1/dashboards', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = createSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    const { title, description, visibility, definition } = body.data;
    return run(reply, async () => {
      const record = await service.create(user, { title, description: description || null, visibility, definition });
      reply.code(201).header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.get('/api/charts/v1/dashboards/:id', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request);
    if (!id.success) return reply.code(404).send({ code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'Dashboard não encontrado' });
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, async () => {
      const record = await service.get(user, id.data);
      reply.header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.put('/api/charts/v1/dashboards/:id', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request);
    if (!id.success) return reply.code(404).send({ code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'Dashboard não encontrado' });
    const body = updateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    const { operator: _operator, description, ...rest } = body.data;
    return run(reply, async () => {
      const record = await service.update(user, id.data, { ...rest, ...(description !== undefined ? { description: description || null } : {}) });
      reply.header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.post('/api/charts/v1/dashboards/:id/duplicate', { bodyLimit: 4 * 1024 }, async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request);
    if (!id.success) return reply.code(404).send({ code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'Dashboard não encontrado' });
    const body = duplicateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    const { operator: _operator, ...input } = body.data;
    return run(reply, async () => {
      const record = await service.duplicate(user, id.data, input);
      reply.code(201).header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.delete('/api/charts/v1/dashboards/:id', async (request, reply) => {
    const user = await userOf(request, reply);
    if (!user) return reply;
    const id = idOf(request);
    if (!id.success) return reply.code(404).send({ code: 'CHARTS_DASHBOARD_NOT_FOUND', message: 'Dashboard não encontrado' });
    const query = deleteQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, async () => {
      await service.remove(user, id.data, query.data.version);
      return reply.code(204).send();
    });
  });
}
