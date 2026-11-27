/**
 * `GET /api/interfaces/:interfaceId/history-range` — histórico por intervalo (30d, 90d, 180d, 1 ano e personalizado).
 * A autenticação é a global das rotas `/api/*`. Os botões de 15m a 7d continuam em `/history`, inalterados.
 */
import {
  HISTORY_RANGE_ERROR_MESSAGES,
  HISTORY_RANGE_PERIODS,
  HISTORY_RANGE_PERIOD_MS,
  planHistoryRange,
  validateHistoryRange,
  type HistoryRangePlan,
  type InterfaceHistoryRange,
} from '@gmj/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  HistoryBusyError,
  createHistoryQueryLimiter,
  isHistoryTimeoutError,
  type HistoryQueryLimiter,
} from './infrastructure/metrics-retention/history-query-guard';
import { HistoryStructureMissingError } from './infrastructure/metrics-retention/history-reader';

/** Data/hora ISO COM fuso (`Z` ou `±hh:mm`): sem fuso o resultado dependeria do relógio do servidor. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const querySchema = z.object({
  period: z.enum(HISTORY_RANGE_PERIODS).optional(),
  from: z.string().regex(ISO_WITH_ZONE).optional(),
  to: z.string().regex(ISO_WITH_ZONE).optional(),
  tzOffset: z.coerce.number().int().min(-840).max(840).default(0),
});

export type ParsedHistoryRange = { ok: true; plan: HistoryRangePlan } | { ok: false; message: string };

export function parseHistoryRangeQuery(query: unknown, nowMs: number): ParsedHistoryRange {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) return { ok: false, message: 'Parâmetros de período inválidos' };
  const { period, from, to, tzOffset } = parsed.data;
  const custom = from !== undefined || to !== undefined;
  if ((period !== undefined) === custom || (custom && (from === undefined || to === undefined))) {
    return { ok: false, message: 'Informe um período (30d, 90d, 180d, 365d) ou as datas inicial e final' };
  }
  const fromMs = period ? nowMs - HISTORY_RANGE_PERIOD_MS[period] : Date.parse(from!);
  const toMs = period ? nowMs : Date.parse(to!);
  const error = validateHistoryRange(fromMs, toMs, nowMs);
  if (error) return { ok: false, message: HISTORY_RANGE_ERROR_MESSAGES[error] };
  return { ok: true, plan: planHistoryRange({ fromMs, toMs, nowMs, offsetMinutes: tzOffset }) };
}

export interface HistoryRangeRouteDeps {
  /** Históricos longos ligados (`SNMP_LONG_HISTORY_ENABLED`); só afeta intervalos que usam agregados. */
  longHistoryEnabled: boolean;
  /** Interfaces com histórico próprio no NetVision (fora: demonstração e Zabbix). */
  supports: (interfaceId: string) => boolean;
  load: (interfaceId: string, plan: HistoryRangePlan) => Promise<InterfaceHistoryRange | null>;
  limiter?: HistoryQueryLimiter;
  now?: () => number;
}

export function registerHistoryRangeRoute(app: FastifyInstance, deps: HistoryRangeRouteDeps): void {
  const limiter = deps.limiter ?? createHistoryQueryLimiter();
  const now = deps.now ?? Date.now;

  app.get('/api/interfaces/:interfaceId/history-range', async (request, reply) => {
    const { interfaceId } = z.object({ interfaceId: z.string() }).parse(request.params);
    const parsed = parseHistoryRangeQuery(request.query, now());
    if (!parsed.ok) return reply.code(400).send({ code: 'HISTORY_RANGE_INVALID', message: parsed.message });
    if (!deps.supports(interfaceId)) {
      return reply.code(400).send({ code: 'HISTORY_RANGE_UNSUPPORTED', message: 'Histórico por período não está disponível para esta interface/ambiente' });
    }
    const { plan } = parsed;
    if (plan.source === 'HOURLY' && !deps.longHistoryEnabled) {
      return reply.code(400).send({ code: 'LONG_HISTORY_DISABLED', message: 'Histórico de longo prazo não está habilitado para esta interface/ambiente' });
    }
    try {
      const load = () => deps.load(interfaceId, plan);
      // Só as consultas de agregados entram no limitador; o intervalo curto custa o mesmo que o gráfico de 7 dias.
      const result = plan.source === 'HOURLY' ? await limiter.run(load) : await load();
      return result ?? reply.code(404).send({ message: 'Interface não encontrada' });
    } catch (error) {
      if (error instanceof HistoryBusyError) {
        return reply.code(503).header('retry-after', '5').send({ code: 'HISTORY_BUSY', message: 'Muitas consultas de histórico em andamento. Tente novamente em instantes.' });
      }
      if (error instanceof HistoryStructureMissingError) {
        return reply.code(400).send({ code: 'HISTORY_RANGE_UNAVAILABLE', message: 'Histórico agregado ainda não está disponível nesta instalação' });
      }
      if (isHistoryTimeoutError(error)) {
        request.log.warn({ interfaceId, bucketMs: plan.bucketMs }, 'consulta de histórico excedeu o tempo');
        return reply.code(503).header('retry-after', '10').send({ code: 'HISTORY_TIMEOUT', message: 'A consulta excedeu o tempo limite. Tente um período menor.' });
      }
      throw error;
    }
  });
}
