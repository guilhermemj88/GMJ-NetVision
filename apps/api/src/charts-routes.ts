/**
 * Módulo GRÁFICOS — API temporal (Fase 2). SOMENTE LEITURA.
 *
 *   GET  /api/charts/v1/catalog                      métricas + capacidade detectada nesta instalação
 *   POST /api/charts/v1/query                        lote de consultas declarativas (POST só pelo corpo; nada é gravado)
 *   GET  /api/charts/v1/variables/:kind              opções paginadas para POP, equipamento, interface e peer BGP
 *
 * Segurança: autenticação global de `/api/*` + checagem explícita do usuário e do papel aqui (defesa em profundidade);
 * validação estrita (objetos fechados, sem campos livres, sem SQL); isolamento por operadora (409 em escopo divergente);
 * limites de séries, pontos e período; respostas sem IP de gerência ou credenciais; `Cache-Control: no-store`.
 */
import {
  CHART_ALL_METRIC_IDS,
  CHART_QUERY_LIMITS,
  CHART_SUM_AGGREGATE_METRICS,
  CHART_VARIABLE_LIMITS,
  type ChartVariableOption,
  type ChartVariableResponse,
} from '@gmj/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ChartInventory, ChartResolver } from './infrastructure/charts/chart-source';
import type { ChartQueryService, NormalizedChartRequest } from './infrastructure/charts/chart-query-service';

export const CHARTS_READ_ROLES = ['ADMIN', 'OPERATOR', 'VIEWER'] as const;

export interface ChartsUser {
  id: string;
  role: string;
}

export interface ChartsRoutesDeps {
  service: ChartQueryService;
  inventory: ChartInventory;
  resolver: ChartResolver;
  /** `true` em produção: sem usuário autenticado ⇒ 401 (mesmo com o hook global). */
  requireAuth: boolean;
  currentUser: (request: FastifyRequest) => Promise<ChartsUser | null>;
  /** Seletor de interfaces virtuais (presente apenas quando a instalação suporta o recurso). */
  virtualInterfaces?: {
    variableOptions(options: { q?: string; ids?: string[]; limit?: number; offset?: number }): Promise<ChartVariableResponse>;
  };
  virtualInterfacesAvailable?: () => Promise<boolean>;
}

/** Data/hora ISO COM fuso (`Z` ou `±hh:mm`) ou epoch em ms. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const INSTANT = z.union([z.string().regex(ISO_WITH_ZONE), z.number().int().min(946_684_800_000).max(4_102_444_800_000)]);
/** Ids do banco (cuid) e ids de demonstração: alfanumérico, hífen, sublinhado, ponto e dois-pontos. */
const ENTITY_ID = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/);
const OPERATOR = z.string().trim().min(1).max(40).optional();

const targetSchema = z
  .object({
    interfaceId: ENTITY_ID.optional(),
    deviceId: ENTITY_ID.optional(),
    bgpPeerId: ENTITY_ID.optional(),
    virtualInterfaceId: ENTITY_ID.optional(),
  })
  .strict();

export const chartQueryBodySchema = z
  .object({
    from: INSTANT,
    to: INSTANT,
    tzOffsetMinutes: z.number().int().min(-840).max(840).default(0),
    maxDataPoints: z.number().int().min(CHART_QUERY_LIMITS.minDataPoints).max(CHART_QUERY_LIMITS.maxDataPoints).default(500),
    operator: OPERATOR,
    queries: z
      .array(
        z
          .object({
            refId: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/),
            metric: z.enum(CHART_ALL_METRIC_IDS),
            target: targetSchema,
            reducer: z.enum(['avg', 'min', 'max', 'sum', 'last']).optional(),
          })
          .strict(),
      )
      .max(CHART_QUERY_LIMITS.maxQueriesPerRequest)
      .default([]),
    aggregates: z
      .array(
        z
          .object({
            refId: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/),
            operation: z.literal('sum'),
            metric: z.enum(CHART_SUM_AGGREGATE_METRICS),
            sources: z
              .array(z.object({ interfaceId: ENTITY_ID }).strict())
              .min(1)
              .max(CHART_QUERY_LIMITS.maxAggregateMembers),
            reducer: z.enum(['avg', 'min', 'max', 'sum', 'last']).optional(),
          })
          .strict(),
      )
      .max(CHART_QUERY_LIMITS.maxAggregatesPerRequest)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const aggregateSources = (value.aggregates ?? []).reduce((total, aggregate) => total + aggregate.sources.length, 0);
    if (value.queries.length === 0 && (value.aggregates ?? []).length === 0) {
      ctx.addIssue({ code: 'custom', path: ['queries'], message: 'Informe ao menos uma consulta ou agregação.' });
      return;
    }
    if (value.queries.length + aggregateSources > CHART_QUERY_LIMITS.maxAggregateSourcesPerRequest) {
      ctx.addIssue({ code: 'custom', path: ['aggregates'], message: 'Consultas e fontes de agregação excedem o limite do pedido.' });
    }
  });

const resolveBodySchema = z
  .object({
    devices: z.array(z.string().trim().min(1).max(128)).max(CHART_QUERY_LIMITS.maxResolveSelectors).optional(),
    interfaces: z
      .array(z.object({ hostname: z.string().trim().min(1).max(128), name: z.string().trim().min(1).max(128) }).strict())
      .max(CHART_QUERY_LIMITS.maxResolveSelectors)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.devices?.length ?? 0) + (value.interfaces?.length ?? 0) > CHART_QUERY_LIMITS.maxResolveSelectors) {
      ctx.addIssue({ code: 'custom', path: ['devices'], message: 'Seletores excedem o limite do pedido.' });
    }
  });

const variableQuerySchema = z
  .object({
    q: z.string().trim().max(64).optional(),
    site: z.string().trim().max(128).optional(),
    /** Lista separada por vírgula (até 20 equipamentos). */
    deviceId: z.string().max(20 * 129).optional(),
    /** IDs exatos já escolhidos (até 200), para reexibir rótulos sem obrigar o utilizador a conhecer IDs. */
    ids: z.string().max(200 * 129).optional(),
    limit: z.coerce.number().int().min(1).max(CHART_VARIABLE_LIMITS.maxLimit).default(CHART_VARIABLE_LIMITS.defaultLimit),
    offset: z.coerce.number().int().min(0).max(CHART_VARIABLE_LIMITS.maxOffset).default(0),
    operator: OPERATOR,
  })
  .strict();

const VARIABLE_KINDS = ['sites', 'hosts', 'interfaces', 'bgp-peers', 'virtual-interfaces'] as const;

const ISSUE_MESSAGES: Record<string, string> = {
  invalid_type: 'Tipo inválido.',
  too_big: 'Acima do limite permitido.',
  too_small: 'Abaixo do mínimo permitido.',
  invalid_format: 'Formato inválido.',
  invalid_value: 'Valor não permitido.',
  unrecognized_keys: 'Campo não permitido.',
  invalid_union: 'Formato inválido.',
};

/** Erros de validação SEM ecoar o valor recebido (só o caminho e o tipo do problema). */
function issuesOf(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join('.') || '(corpo)', message: ISSUE_MESSAGES[issue.code] ?? 'Valor inválido.' }));
}

function operatorMismatch(requested: string | undefined, scope: string): boolean {
  if (!requested) return false;
  return requested.trim().toUpperCase() !== scope.trim().toUpperCase();
}

function toMs(value: string | number): number {
  return typeof value === 'number' ? value : Date.parse(value);
}

export function registerChartsRoutes(app: FastifyInstance, deps: ChartsRoutesDeps): void {
  const { service, inventory } = deps;

  const authorize = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!deps.requireAuth) return true;
    const user = await deps.currentUser(request);
    if (!user) {
      await reply.code(401).send({ message: 'Não autenticado' });
      return false;
    }
    if (!(CHARTS_READ_ROLES as readonly string[]).includes(user.role)) {
      await reply.code(403).send({ code: 'CHARTS_FORBIDDEN', message: 'Papel sem acesso ao módulo de gráficos' });
      return false;
    }
    return true;
  };

  const scopeViolation = (reply: FastifyReply) =>
    reply.code(409).send({ code: 'OPERATOR_SCOPE_VIOLATION', message: `Esta instalação atende apenas a operadora ${service.operator}` });

  app.get('/api/charts/v1/catalog', async (request, reply) => {
    if (!(await authorize(request, reply))) return reply;
    const parsed = z.object({ operator: OPERATOR }).strict().safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Parâmetros inválidos', issues: issuesOf(parsed.error) });
    if (operatorMismatch(parsed.data.operator, service.operator)) return scopeViolation(reply);
    reply.header('cache-control', 'no-store');
    return service.catalog();
  });

  app.post('/api/charts/v1/resolve', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    if (!(await authorize(request, reply))) return reply;
    const parsed = resolveBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Seletores inválidos', issues: issuesOf(parsed.error) });
    const resolved = await deps.resolver.resolve({
      ...(parsed.data.devices !== undefined ? { devices: parsed.data.devices } : {}),
      ...(parsed.data.interfaces !== undefined ? { interfaces: parsed.data.interfaces } : {}),
    });
    reply.header('cache-control', 'no-store');
    return { ...resolved, operator: service.operator };
  });

  app.post('/api/charts/v1/query', { bodyLimit: 64 * 1024 }, async (request, reply) => {
    if (!(await authorize(request, reply))) return reply;
    const parsed = chartQueryBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Consulta inválida', issues: issuesOf(parsed.error) });
    const body = parsed.data;
    if (operatorMismatch(body.operator, service.operator)) return scopeViolation(reply);
    const normalized: NormalizedChartRequest = {
      fromMs: toMs(body.from),
      toMs: toMs(body.to),
      tzOffsetMinutes: body.tzOffsetMinutes,
      maxDataPoints: body.maxDataPoints,
      queries: body.queries.map((query) => ({
        refId: query.refId,
        metric: query.metric,
        target: {
          ...(query.target.interfaceId ? { interfaceId: query.target.interfaceId } : {}),
          ...(query.target.deviceId ? { deviceId: query.target.deviceId } : {}),
          ...(query.target.bgpPeerId ? { bgpPeerId: query.target.bgpPeerId } : {}),
          ...(query.target.virtualInterfaceId ? { virtualInterfaceId: query.target.virtualInterfaceId } : {}),
        },
        ...(query.reducer ? { reducer: query.reducer } : {}),
      })),
      ...(body.aggregates?.length
        ? {
            aggregates: body.aggregates.map((aggregate) => ({
              refId: aggregate.refId,
              operation: 'sum' as const,
              metric: aggregate.metric,
              sources: aggregate.sources.map((source) => ({ interfaceId: source.interfaceId })),
              ...(aggregate.reducer ? { reducer: aggregate.reducer } : {}),
            })),
          }
        : {}),
    };
    const issues = service.validate(normalized);
    if (issues.length) return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Consulta inválida', issues });
    reply.header('cache-control', 'no-store');
    return service.query(normalized);
  });

  app.get('/api/charts/v1/variables/:kind', async (request, reply) => {
    if (!(await authorize(request, reply))) return reply;
    const kindParsed = z.object({ kind: z.enum(VARIABLE_KINDS) }).safeParse(request.params);
    if (!kindParsed.success) return reply.code(404).send({ message: 'Tipo de variável desconhecido' });
    const parsed = variableQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Parâmetros inválidos', issues: issuesOf(parsed.error) });
    const query = parsed.data;
    if (operatorMismatch(query.operator, service.operator)) return scopeViolation(reply);
    const deviceIds = (query.deviceId ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (deviceIds.length > 20 || deviceIds.some((id) => !ENTITY_ID.safeParse(id).success)) {
      return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Parâmetros inválidos', issues: [{ path: 'deviceId', message: 'Até 20 equipamentos válidos.' }] });
    }
    const ids = (query.ids ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length > 200 || ids.some((id) => !ENTITY_ID.safeParse(id).success)) {
      return reply.code(400).send({ code: 'CHARTS_QUERY_INVALID', message: 'Parâmetros inválidos', issues: [{ path: 'ids', message: 'Até 200 identificadores válidos.' }] });
    }
    const page = { limit: query.limit, offset: query.offset, ...(query.q ? { q: query.q } : {}), ...(ids.length ? { ids } : {}) };
    const kind = kindParsed.data.kind;
    let options: ChartVariableOption[];
    let total: number;
    if (kind === 'sites') {
      const result = await inventory.listSites(page);
      options = result.items.map((item) => ({ value: item.site, text: item.site, meta: { devices: item.devices } }));
      total = result.total;
    } else if (kind === 'hosts') {
      const result = await inventory.listHosts({ ...page, ...(query.site ? { site: query.site } : {}) });
      options = result.items.map((item) => ({
        value: item.id,
        text: item.displayName || item.hostname,
        meta: { hostname: item.hostname, site: item.site, vendor: item.vendor, model: item.model, pppSupported: item.pppSupported },
      }));
      total = result.total;
    } else if (kind === 'interfaces') {
      const result = await inventory.listInterfaces({ ...page, deviceIds });
      options = result.items.map((item) => ({
        value: item.id,
        text: item.alias ? `${item.name} (${item.alias})` : item.name,
        meta: {
          deviceId: item.deviceId,
          hostname: item.hostname,
          deviceDisplayName: item.deviceDisplayName ?? null,
          alias: item.alias,
          description: item.description ?? null,
          speedBps: item.speedBps,
        },
      }));
      total = result.total;
    } else if (kind === 'virtual-interfaces') {
      if (!deps.virtualInterfaces || (deps.virtualInterfacesAvailable && !(await deps.virtualInterfacesAvailable()))) {
        return reply.code(503).send({ code: 'VIRTUAL_INTERFACE_UNAVAILABLE', message: 'Interfaces virtuais não estão disponíveis nesta instalação.' });
      }
      const result = await deps.virtualInterfaces.variableOptions({
        limit: query.limit,
        offset: query.offset,
        ...(query.q ? { q: query.q } : {}),
        ...(ids.length ? { ids } : {}),
      });
      reply.header('cache-control', 'no-store');
      return result;
    } else {
      const result = await inventory.listBgpPeers({ ...page, deviceIds });
      options = result.items.map((item) => ({
        value: item.id,
        text: item.description ? `${item.peerAddress} (${item.description})` : item.peerAddress,
        meta: { deviceId: item.deviceId, hostname: item.hostname },
      }));
      total = result.total;
    }
    const response: ChartVariableResponse = {
      operator: service.operator,
      kind,
      options,
      pagination: { limit: query.limit, offset: query.offset, returned: options.length, total, hasMore: query.offset + options.length < total },
    };
    reply.header('cache-control', 'no-store');
    return response;
  });
}
