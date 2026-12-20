/**
 * Coleta SNMP seletiva de tráfego por interface — configuração pela Web (somente configuração; não
 * executa SNMP/SSH nem altera equipamentos).
 *
 *   GET  /api/snmp/collection/settings                  configuração global + carga + limites (leitura)
 *   PUT  /api/snmp/collection/settings                  override global (ADMIN)
 *   GET  /api/snmp/collection/interfaces                inventário paginado/filtrado + cadência efetiva/observada
 *   GET  /api/snmp/collection/devices                   resumo por equipamento (herança)
 *   PUT  /api/snmp/collection/devices/:deviceId         override por equipamento (ADMIN)
 *   POST /api/snmp/collection/assignments               atribuição em lote / retorno ao padrão (ADMIN)
 *
 * Isolamento por operadora (409 OPERATOR_SCOPE_VIOLATION), RBAC (escrita somente ADMIN), corpo limitado,
 * `Cache-Control: no-store`. Enquanto a migration não está aplicada (tabelas ausentes) responde 503.
 */
import { SNMP_COLLECTION_LIMITS } from '@gmj/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SnmpCollectionError,
  type SnmpCollectionService,
  type SnmpCollectionUser,
} from './infrastructure/snmp/snmp-collection-service';

export interface SnmpCollectionRoutesDeps {
  /** `null` em DEMO_MODE (sem banco). */
  service: SnmpCollectionService | null;
  currentUser: (request: FastifyRequest) => Promise<SnmpCollectionUser | null>;
  /** Verificação opcional de disponibilidade (migration aplicada) antes de tocar no banco. */
  available?: () => Promise<boolean>;
}

const OPERATOR = z.string().trim().min(1).max(40).optional();
const DEVICE_ID = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/);
const INTERFACE_ID = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/);
const CADENCE = z.number().int().min(SNMP_COLLECTION_LIMITS.minCadenceSeconds).max(SNMP_COLLECTION_LIMITS.maxCadenceSeconds);
const CADENCE_NULLABLE = CADENCE.nullable();
const NOTE = z.string().max(SNMP_COLLECTION_LIMITS.maxNoteLength).nullable().optional();

const settingsSchema = z.object({ cadenceSeconds: CADENCE_NULLABLE, operator: OPERATOR }).strict();
const deviceSchema = z.object({ cadenceSeconds: CADENCE_NULLABLE, note: NOTE, operator: OPERATOR }).strict();
const assignSchema = z
  .object({
    items: z
      .array(z.object({ interfaceId: INTERFACE_ID, cadenceSeconds: CADENCE_NULLABLE, note: NOTE }).strict())
      .min(1)
      .max(SNMP_COLLECTION_LIMITS.maxBatchSize),
    operator: OPERATOR,
  })
  .strict();
const listQuery = z
  .object({
    q: z.string().trim().max(120).optional(),
    deviceId: z.string().trim().min(1).max(64).optional(),
    cadenceSeconds: z.coerce.number().int().min(SNMP_COLLECTION_LIMITS.minCadenceSeconds).max(SNMP_COLLECTION_LIMITS.maxCadenceSeconds).optional(),
    scope: z.enum(['ALL', 'SELECTIVE', 'INTERFACE', 'DEVICE', 'GLOBAL', 'DEFAULT']).optional(),
    family: z.string().trim().min(1).max(40).optional(),
    limit: z.coerce.number().int().min(1).max(SNMP_COLLECTION_LIMITS.maxPageSize).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    operator: OPERATOR,
  })
  .strict();
const operatorQuery = z.object({ operator: OPERATOR }).strict();
const deviceParams = z.object({ deviceId: DEVICE_ID }).strict();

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
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.join('.') || '(corpo)',
    message: ISSUE_MESSAGES[issue.code] ?? 'Valor inválido.',
  }));
}

export function registerSnmpCollectionRoutes(app: FastifyInstance, deps: SnmpCollectionRoutesDeps): void {
  const service = deps.service;

  const unavailable = (reply: FastifyReply) =>
    reply.code(503).send({
      code: 'SNMP_COLLECTION_UNAVAILABLE',
      message: 'A coleta seletiva não está disponível nesta instalação (migration não aplicada ou modo demonstração).',
    });

  const ready = async (reply: FastifyReply): Promise<SnmpCollectionService | null> => {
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

  const userOf = async (request: FastifyRequest, reply: FastifyReply): Promise<SnmpCollectionUser | null> => {
    const user = await deps.currentUser(request);
    if (!user) {
      await reply.code(401).send({ message: 'Não autenticado' });
      return null;
    }
    return user;
  };

  const scopeOk = async (operator: string | undefined, reply: FastifyReply): Promise<boolean> => {
    const own = service?.getOperator() ?? '';
    if (!operator || operator.trim().toUpperCase() === own.trim().toUpperCase()) return true;
    await reply.code(409).send({
      code: 'OPERATOR_SCOPE_VIOLATION',
      message: `Esta instalação atende apenas a operadora ${own}`,
    });
    return false;
  };

  const invalid = (reply: FastifyReply, error: z.ZodError) =>
    reply.code(400).send({ code: 'SNMP_COLLECTION_REQUEST_INVALID', message: 'Pedido inválido', issues: issuesOf(error) });

  const run = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      reply.header('cache-control', 'no-store');
      return await work();
    } catch (error) {
      if (error instanceof SnmpCollectionError) {
        return reply.code(error.status).send({ code: error.code, message: error.message, ...error.extra });
      }
      throw error;
    }
  };

  app.get('/api/snmp/collection/settings', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => svc.getSettings(user));
  });

  app.put('/api/snmp/collection/settings', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = settingsSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, () => svc.updateSettings(user, { cadenceSeconds: body.data.cadenceSeconds }));
  });

  app.get('/api/snmp/collection/interfaces', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = listQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () =>
      svc.listInterfaces(user, {
        limit: query.data.limit,
        offset: query.data.offset,
        ...(query.data.q ? { q: query.data.q } : {}),
        ...(query.data.deviceId ? { deviceId: query.data.deviceId } : {}),
        ...(query.data.cadenceSeconds !== undefined ? { cadenceSeconds: query.data.cadenceSeconds } : {}),
        ...(query.data.scope ? { scope: query.data.scope } : {}),
        ...(query.data.family ? { family: query.data.family } : {}),
      }),
    );
  });

  app.get('/api/snmp/collection/devices', async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const query = operatorQuery.safeParse(request.query ?? {});
    if (!query.success) return invalid(reply, query.error);
    if (!(await scopeOk(query.data.operator, reply))) return reply;
    return run(reply, () => svc.listDevices());
  });

  app.put('/api/snmp/collection/devices/:deviceId', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const params = deviceParams.safeParse(request.params ?? {});
    if (!params.success) return reply.code(404).send({ code: 'SNMP_COLLECTION_DEVICE_NOT_FOUND', message: 'Equipamento não encontrado.' });
    const body = deviceSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, () =>
      svc.setDevicePolicy(user, params.data.deviceId, {
        cadenceSeconds: body.data.cadenceSeconds,
        ...(body.data.note !== undefined ? { note: body.data.note } : {}),
      }),
    );
  });

  app.post('/api/snmp/collection/assignments', { bodyLimit: 128 * 1024 }, async (request, reply) => {
    const svc = await ready(reply);
    if (!svc) return reply;
    const user = await userOf(request, reply);
    if (!user) return reply;
    const body = assignSchema.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    if (!(await scopeOk(body.data.operator, reply))) return reply;
    return run(reply, () =>
      svc.assignInterfaces(
        user,
        body.data.items.map((item) => ({
          interfaceId: item.interfaceId,
          cadenceSeconds: item.cadenceSeconds,
          ...(item.note !== undefined ? { note: item.note } : {}),
        })),
      ),
    );
  });
}
