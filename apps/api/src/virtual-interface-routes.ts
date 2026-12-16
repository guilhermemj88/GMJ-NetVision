/**
 * Módulo GRÁFICOS — interfaces virtuais (métricas calculadas).
 *
 *   GET    /api/charts/v1/virtual-interfaces                     lista (todos os papéis de leitura)
 *   POST   /api/charts/v1/virtual-interfaces                     cria (ADMIN)
 *   GET    /api/charts/v1/virtual-interfaces/:id                 detalhe/status
 *   PUT    /api/charts/v1/virtual-interfaces/:id                 edita com version (ADMIN)
 *   DELETE /api/charts/v1/virtual-interfaces/:id?version=N       arquiva (ADMIN)
 *   POST   /api/charts/v1/virtual-interfaces/:id/backfill        backfill manual em lote (ADMIN)
 *
 * Isolamento por operadora, controle de versão, corpo limitado, `Cache-Control: no-store`.
 * Nenhuma rota executa SNMP/SSH, altera inventário físico ou mexe em dashboards automaticamente.
 */
import { VIRTUAL_INTERFACE_LIMITS } from '@gmj/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  VirtualInterfaceConflictError,
  VirtualInterfaceUidConflictError,
} from './infrastructure/virtual-interfaces/virtual-interface-repository';
import {
  VirtualInterfaceError,
  type VirtualInterfaceService,
  type VirtualInterfaceUser,
} from './infrastructure/virtual-interfaces/virtual-interface-service';
import {
  VirtualInterfaceConversionError,
  type VirtualInterfaceConversionService,
} from './infrastructure/virtual-interfaces/virtual-interface-conversion-service';

export interface VirtualInterfaceRoutesDeps {
  /** `null` quando a instalação não possui as tabelas/estrutura de interfaces virtuais. */
  service: VirtualInterfaceService | null;
  /** Conversão assistida de agregações existentes (opcional; presente com o módulo GRÁFICOS completo). */
  conversion?: VirtualInterfaceConversionService | null;
  currentUser: (request: FastifyRequest) => Promise<VirtualInterfaceUser | null>;
  /** Verificação opcional de capacidade (migration aplicada) antes de tocar no banco. */
  available?: () => Promise<boolean>;
}

const OPERATOR = z.string().trim().min(1).max(40).optional();
const ID = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const INSTANT = z.union([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/),
  z.number().int().min(946_684_800_000).max(4_102_444_800_000),
]);
const MEMBERS = z
  .array(z.object({ interfaceId: ID }).strict())
  .min(1)
  .max(VIRTUAL_INTERFACE_LIMITS.maxMembers);
const CADENCE_MODE = z.enum(['AUTO', 'MANUAL']);
const CADENCE_SECONDS = z.number().int().min(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds).max(VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds);
const DESCRIPTION = z.string().trim().max(VIRTUAL_INTERFACE_LIMITS.maxDescriptionLength).nullable();
const VERSION = z.number().int().min(1).max(2_147_483_647);

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(VIRTUAL_INTERFACE_LIMITS.maxNameLength),
    description: DESCRIPTION.optional(),
    members: MEMBERS,
    cadenceMode: CADENCE_MODE.optional(),
    cadenceSeconds: CADENCE_SECONDS.optional(),
    operator: OPERATOR,
  })
  .strict();
const updateSchema = z
  .object({
    version: VERSION,
    name: z.string().trim().min(1).max(VIRTUAL_INTERFACE_LIMITS.maxNameLength).optional(),
    description: DESCRIPTION.optional(),
    members: MEMBERS.optional(),
    cadenceMode: CADENCE_MODE.optional(),
    cadenceSeconds: CADENCE_SECONDS.optional(),
    enabled: z.boolean().optional(),
    operator: OPERATOR,
  })
  .strict();
const backfillSchema = z
  .object({ from: INSTANT, to: INSTANT.optional(), operator: OPERATOR })
  .strict();
const conversionCandidateSchema = z.object({ candidateKey: z.string().trim().min(1).max(80), operator: OPERATOR }).strict();
const conversionApplySchema = z
  .object({
    candidateKey: z.string().trim().min(1).max(80),
    confirm: z.literal(true),
    virtualInterfaceId: ID.optional(),
    name: z.string().trim().min(1).max(VIRTUAL_INTERFACE_LIMITS.maxNameLength).optional(),
    description: DESCRIPTION.optional(),
    cadenceMode: CADENCE_MODE.optional(),
    cadenceSeconds: CADENCE_SECONDS.optional(),
    dashboardIds: z.array(ID).min(1).max(64).optional(),
    operator: OPERATOR,
  })
  .strict();
const listQuery = z
  .object({
    q: z.string().trim().max(80).optional(),
    includeArchived: z.enum(['true', 'false']).optional(),
    enabledOnly: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    operator: OPERATOR,
  })
  .strict();
const operatorQuery = z.object({ operator: OPERATOR }).strict();
const deleteQuery = z.object({ version: z.coerce.number().int().min(1).max(2_147_483_647), operator: OPERATOR }).strict();
const idParams = z.object({ id: ID }).strict();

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

function toDate(value: string | number): Date {
  return typeof value === 'number' ? new Date(value) : new Date(value);
}

export function registerVirtualInterfaceRoutes(app: FastifyInstance, deps: VirtualInterfaceRoutesDeps): void {
  const service = deps.service;

  const unavailable = (reply: FastifyReply) =>
    reply.code(503).send({ code: 'VIRTUAL_INTERFACE_UNAVAILABLE', message: 'Interfaces virtuais não estão disponíveis nesta instalação.' });

  const ready = async (reply: FastifyReply): Promise<VirtualInterfaceService | null> => {
    if (!service) {
      await unavailable(reply);
      return null;
    }
    if (deps.available && !(await deps.available())) {
      await unavailable(reply);
      return null;
    }
    return service;
  };

  const operatorOf = (): string => service?.operator ?? '';

  const userOf = async (request: FastifyRequest, reply: FastifyReply): Promise<VirtualInterfaceUser | null> => {
    const user = await deps.currentUser(request);
    if (!user) {
      await reply.code(401).send({ message: 'Não autenticado' });
      return null;
    }
    return user;
  };

  const scopeOk = async (operator: string | undefined, reply: FastifyReply): Promise<boolean> => {
    if (!operator || operator.trim().toUpperCase() === operatorOf().trim().toUpperCase()) return true;
    await reply.code(409).send({ code: 'OPERATOR_SCOPE_VIOLATION', message: `Esta instalação atende apenas a operadora ${operatorOf()}` });
    return false;
  };

  const invalid = (reply: FastifyReply, error: z.ZodError) =>
    reply.code(400).send({ code: 'VIRTUAL_INTERFACE_REQUEST_INVALID', message: 'Pedido inválido', issues: issuesOf(error) });

  const run = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      reply.header('cache-control', 'no-store');
      return await work();
    } catch (error) {
      if (error instanceof VirtualInterfaceError) return reply.code(error.status).send({ code: error.code, message: error.message, ...error.extra });
      if (error instanceof VirtualInterfaceConversionError) return reply.code(error.status).send({ code: error.code, message: error.message, ...error.extra });
      if (error instanceof VirtualInterfaceUidConflictError) {
        return reply.code(409).send({ code: 'VIRTUAL_INTERFACE_UID_CONFLICT', message: 'Já existe uma interface virtual com este identificador. Tente novamente.' });
      }
      if (error instanceof VirtualInterfaceConflictError) {
        return reply.code(409).send({ code: 'VIRTUAL_INTERFACE_VERSION_CONFLICT', message: 'A interface virtual foi alterada por outra sessão. Recarregue e tente novamente.' });
      }
      throw error;
    }
  };

  app.get('/api/charts/v1/virtual-interfaces', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = listQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () =>
      svc.list(user, {
        limit: query.data.limit,
        offset: query.data.offset,
        ...(query.data.q ? { q: query.data.q } : {}),
        includeArchived: query.data.includeArchived === 'true',
        enabledOnly: query.data.enabledOnly === 'true',
      }),
    );
  });

  app.post('/api/charts/v1/virtual-interfaces', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = createSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => {
      const record = await svc.create(user, {
        name: body.data.name,
        members: body.data.members,
        ...(body.data.description !== undefined ? { description: body.data.description } : {}),
        ...(body.data.cadenceMode !== undefined ? { cadenceMode: body.data.cadenceMode } : {}),
        ...(body.data.cadenceSeconds !== undefined ? { cadenceSeconds: body.data.cadenceSeconds } : {}),
      });
      reply.code(201).header('etag', `"${record.version}"`);
      return record;
    });
  });

  const conversionOf = (reply: FastifyReply): VirtualInterfaceConversionService | null => {
    if (!deps.conversion) {
      unavailable(reply);
      return null;
    }
    return deps.conversion;
  };

  app.get('/api/charts/v1/virtual-interfaces/conversion/candidates', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const conversion = conversionOf(reply);
    if (!conversion) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => conversion.candidates(user));
  });

  app.post('/api/charts/v1/virtual-interfaces/conversion/validate', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const conversion = conversionOf(reply);
    if (!conversion) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = conversionCandidateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, () => conversion.validate(user, body.data.candidateKey));
  });

  app.post('/api/charts/v1/virtual-interfaces/conversion/apply', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const conversion = conversionOf(reply);
    if (!conversion) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = conversionApplySchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, () =>
      conversion.apply(user, {
        candidateKey: body.data.candidateKey,
        confirm: body.data.confirm,
        ...(body.data.virtualInterfaceId !== undefined ? { virtualInterfaceId: body.data.virtualInterfaceId } : {}),
        ...(body.data.name !== undefined ? { name: body.data.name } : {}),
        ...(body.data.description !== undefined ? { description: body.data.description } : {}),
        ...(body.data.cadenceMode !== undefined ? { cadenceMode: body.data.cadenceMode } : {}),
        ...(body.data.cadenceSeconds !== undefined ? { cadenceSeconds: body.data.cadenceSeconds } : {}),
        ...(body.data.dashboardIds !== undefined ? { dashboardIds: body.data.dashboardIds } : {}),
      }),
    );
  });

  app.get('/api/charts/v1/virtual-interfaces/:id', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const params = idParams.safeParse(request.params ?? {});
    if (!params.success) return reply.code(404).send({ code: 'VIRTUAL_INTERFACE_NOT_FOUND', message: 'Interface virtual não encontrada.' });
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => svc.get(user, params.data.id));
  });

  app.put('/api/charts/v1/virtual-interfaces/:id', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const params = idParams.safeParse(request.params ?? {});
    if (!params.success) return reply.code(404).send({ code: 'VIRTUAL_INTERFACE_NOT_FOUND', message: 'Interface virtual não encontrada.' });
    const body = updateSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => {
      const record = await svc.update(user, params.data.id, {
        version: body.data.version,
        ...(body.data.name !== undefined ? { name: body.data.name } : {}),
        ...(body.data.description !== undefined ? { description: body.data.description } : {}),
        ...(body.data.members !== undefined ? { members: body.data.members } : {}),
        ...(body.data.cadenceMode !== undefined ? { cadenceMode: body.data.cadenceMode } : {}),
        ...(body.data.cadenceSeconds !== undefined ? { cadenceSeconds: body.data.cadenceSeconds } : {}),
        ...(body.data.enabled !== undefined ? { enabled: body.data.enabled } : {}),
      });
      reply.header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.delete('/api/charts/v1/virtual-interfaces/:id', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const params = idParams.safeParse(request.params ?? {});
    if (!params.success) return reply.code(404).send({ code: 'VIRTUAL_INTERFACE_NOT_FOUND', message: 'Interface virtual não encontrada.' });
    const query = deleteQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, async () => {
      const record = await svc.archive(user, params.data.id, query.data.version);
      reply.header('etag', `"${record.version}"`);
      return record;
    });
  });

  app.post('/api/charts/v1/virtual-interfaces/:id/backfill', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const params = idParams.safeParse(request.params ?? {});
    if (!params.success) return reply.code(404).send({ code: 'VIRTUAL_INTERFACE_NOT_FOUND', message: 'Interface virtual não encontrada.' });
    const body = backfillSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, async () => {
      const result = await svc.startBackfill(user, params.data.id, {
        from: toDate(body.data.from),
        ...(body.data.to !== undefined ? { to: toDate(body.data.to) } : {}),
      });
      reply.code(202);
      return result;
    });
  });
}
