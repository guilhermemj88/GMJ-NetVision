/**
 * Histórico por INTERVALO (30d, 90d, 180d, 1 ano e personalizado). Regras puras, usadas pela API (planejar a consulta) e pela Web
 * (validar o formulário e desenhar a grade). Nada aqui interpola: intervalo sem dado continua sem dado.
 */
import type { MetricPoint } from './types';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export const HISTORY_RANGE_LIMITS = {
  /** Máximo de pontos por série em um gráfico. */
  maxPoints: 400,
  minSpanMs: 15 * MINUTE,
  /** 366 dias: cobre "1 ano" inclusive em ano bissexto. */
  maxSpanMs: 366 * DAY,
  /** Janela com amostras originais garantidas pela retenção. */
  rawWindowMs: 7 * DAY,
  /** Folga para um período personalizado "últimos 7 dias" digitado com precisão de minuto. */
  rawWindowToleranceMs: HOUR,
  /** Acima disso, um ponto por dia: agrupamentos menores viram um borrão (o ciclo dia/noite ocupa menos de um pixel). */
  dailyAboveSpanMs: 60 * DAY,
} as const;

export const HISTORY_RANGE_PERIODS = ['30d', '90d', '180d', '365d'] as const;
export type HistoryRangePeriod = (typeof HISTORY_RANGE_PERIODS)[number];

export const HISTORY_RANGE_PERIOD_MS: Record<HistoryRangePeriod, number> = {
  '30d': 30 * DAY,
  '90d': 90 * DAY,
  '180d': 180 * DAY,
  '365d': 365 * DAY,
};

/** Tamanhos de intervalo abaixo de um dia (os agregados são horários: sempre múltiplos de 1 h). */
const SUB_DAY_BUCKETS_MS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR];

/** RAW = amostras originais (até 7 dias); HOURLY = agregados horários (History + Trends). */
export type HistoryRangeSource = 'RAW' | 'HOURLY';

export interface HistoryRangePlan {
  source: HistoryRangeSource;
  /** `null` = sem agrupamento (amostra a amostra). */
  bucketMs: number | null;
  /** Origem do agrupamento: alinha os dias ao fuso de quem consulta. */
  originMs: number;
  /** Início efetivo (alinhado ao intervalo nos agregados). */
  fromMs: number;
  toMs: number;
  requestedFromMs: number;
  requestedToMs: number;
}

export type HistoryRangeError = 'INVALID_DATE' | 'END_BEFORE_START' | 'START_IN_FUTURE' | 'SPAN_TOO_SHORT' | 'SPAN_TOO_LONG';

export const HISTORY_RANGE_ERROR_MESSAGES: Record<HistoryRangeError, string> = {
  INVALID_DATE: 'Informe data e hora inicial e final válidas.',
  END_BEFORE_START: 'A data final precisa ser posterior à data inicial.',
  START_IN_FUTURE: 'A data inicial está no futuro.',
  SPAN_TOO_SHORT: 'O período mínimo é de 15 minutos.',
  SPAN_TOO_LONG: 'O período máximo é de 366 dias.',
};

/** Valida o intervalo pedido. O fim no futuro é cortado em "agora" (não é erro). */
export function validateHistoryRange(fromMs: number, toMs: number, nowMs: number): HistoryRangeError | null {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs < Date.UTC(2000, 0, 1)) return 'INVALID_DATE';
  if (toMs <= fromMs) return 'END_BEFORE_START';
  if (fromMs >= nowMs) return 'START_IN_FUTURE';
  const end = Math.min(toMs, nowMs);
  if (end - fromMs < HISTORY_RANGE_LIMITS.minSpanMs) return 'SPAN_TOO_SHORT';
  if (end - fromMs > HISTORY_RANGE_LIMITS.maxSpanMs) return 'SPAN_TOO_LONG';
  return null;
}

/** Deslocamento do fuso em horas inteiras (os agregados são por hora). `offsetMinutes` = local − UTC (Brasília: −180). */
export function historyBucketOrigin(offsetMinutes: number): number {
  const hours = Number.isFinite(offsetMinutes) ? Math.floor(offsetMinutes / 60) : 0;
  return Date.UTC(2000, 0, 1) - hours * HOUR;
}

export function alignToBucket(ms: number, bucketMs: number, originMs: number): number {
  return originMs + Math.floor((ms - originMs) / bucketMs) * bucketMs;
}

function rawBucket(spanMs: number): number | null {
  if (spanMs <= 15 * MINUTE) return null;
  if (spanMs <= HOUR) return MINUTE;
  if (spanMs <= 6 * HOUR) return 5 * MINUTE;
  if (spanMs <= DAY) return 15 * MINUTE;
  return HOUR;
}

/**
 * Decide fonte e agrupamento. Intervalo inteiro dentro dos últimos 7 dias ⇒ amostras originais (mesmos agrupamentos dos botões curtos);
 * caso contrário ⇒ agregados horários, agrupados para nunca passar de `maxPoints`. Presume intervalo já validado.
 */
export function planHistoryRange(input: { fromMs: number; toMs: number; nowMs: number; offsetMinutes?: number }): HistoryRangePlan {
  const requestedFromMs = input.fromMs;
  const requestedToMs = Math.min(input.toMs, input.nowMs);
  const originMs = historyBucketOrigin(input.offsetMinutes ?? 0);
  const span = requestedToMs - requestedFromMs;
  const rawStart = input.nowMs - HISTORY_RANGE_LIMITS.rawWindowMs - HISTORY_RANGE_LIMITS.rawWindowToleranceMs;
  if (requestedFromMs >= rawStart) {
    return { source: 'RAW', bucketMs: rawBucket(span), originMs: 0, fromMs: requestedFromMs, toMs: requestedToMs, requestedFromMs, requestedToMs };
  }
  const fits = (size: number) => Math.ceil((requestedToMs - alignToBucket(requestedFromMs, size, originMs)) / size) <= HISTORY_RANGE_LIMITS.maxPoints;
  const bucketMs = span > HISTORY_RANGE_LIMITS.dailyAboveSpanMs ? DAY : (SUB_DAY_BUCKETS_MS.find(fits) ?? DAY);
  return { source: 'HOURLY', bucketMs, originMs, fromMs: alignToBucket(requestedFromMs, bucketMs, originMs), toMs: requestedToMs, requestedFromMs, requestedToMs };
}

/** Resposta de `GET /api/interfaces/:id/history-range`. */
export interface InterfaceHistoryRange {
  source: HistoryRangeSource;
  bucketSeconds: number | null;
  from: string;
  to: string;
  requestedFrom: string;
  requestedTo: string;
  /** Primeiro dado existente desta interface (null = não há histórico nenhum). */
  availableFrom: string | null;
  /** Trechos que ainda não foram agregados pela retenção e ficaram fora desta consulta (limite de leitura das amostras originais). */
  skipped: Array<{ from: string; to: string }>;
  /** Somente intervalos COM dado utilizável. */
  points: MetricPoint[];
}
