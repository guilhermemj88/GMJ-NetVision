/**
 * Leitura do histórico por INTERVALO a partir dos agregados horários (History + Trends). SOMENTE LEITURA: não altera coleta nem retenção.
 *
 * Fonte de cada dia (UTC):
 *  - dia VERIFICADO no livro-razão → `InterfaceMetricHourly`;
 *  - dia ainda NÃO verificado (a rotina de retenção ainda não passou por ele) → amostras originais, agregadas por hora na consulta com a MESMA
 *    regra de validade. Durante a janela em que a tabela legada existe, dias anteriores ao início da janela quente vêm dela; os demais, da ativa.
 * As fontes nunca se sobrepõem e nada é interpolado: hora sem dado fica ausente.
 *
 * Proteção do banco: uma transação somente leitura, com `statement_timeout`, `lock_timeout` e sem workers paralelos; agrupamento feito no
 * PostgreSQL (no máximo algumas centenas de linhas voltam para a API); leitura de amostras originais limitada a `MAX_RAW_TAIL_DAYS` dias.
 */
import { historyBucketMilliseconds, isLongHistoryPeriod, type LongHistoryPeriod, type MetricPoint } from '@gmj/shared';
import { num, type RetentionDb } from './retention-db';
import { DAY_MS, HOUR_MS, TABLES, floorDay, floorHour, quoteIdent, tsParam } from './retention-calendar';
import { hourlySelectSql } from './retention-service';

export const MAX_RAW_TAIL_DAYS = 45;
export const HISTORY_STATEMENT_TIMEOUT_MS = 4_000;
const LOCK_TIMEOUT_MS = 1_000;

/** A migration da retenção não foi aplicada neste banco. */
export class HistoryStructureMissingError extends Error {
  constructor() {
    super('estrutura de histórico agregado ausente');
    this.name = 'HistoryStructureMissingError';
  }
}

export interface HourlyRangeInput {
  interfaceId: string;
  /** Início (inclusive), já alinhado ao agrupamento por quem planejou. */
  fromMs: number;
  /** Fim (exclusivo). */
  toMs: number;
  bucketMs: number;
  /** Origem do agrupamento (alinha os dias ao fuso de quem consulta). */
  originMs: number;
}

export interface HourlyRangeResult {
  availableFrom: Date | null;
  skipped: Array<{ from: Date; to: Date }>;
  points: MetricPoint[];
}

interface BucketRow {
  bucket: Date;
  sampleCount: unknown;
  hoursWithData: unknown;
  rxSum: number | null;
  rxBpsMin: number | null;
  rxBpsMax: number | null;
  txSum: number | null;
  txBpsMin: number | null;
  txBpsMax: number | null;
  rxErrors: unknown;
  txErrors: unknown;
  rxDiscards: unknown;
  txDiscards: unknown;
}

interface Accumulator {
  sampleCount: number;
  hoursWithData: number;
  rxSum: number;
  rxMin: number;
  rxMax: number;
  txSum: number;
  txMin: number;
  txMax: number;
  rxErrors: number;
  txErrors: number;
  rxDiscards: number;
  txDiscards: number;
}

const HOUR_COLUMNS = ['bucketStart', 'sampleCount', 'rxBpsAvg', 'rxBpsMin', 'rxBpsMax', 'txBpsAvg', 'txBpsMin', 'txBpsMax', 'rxErrors', 'txErrors', 'rxDiscards', 'txDiscards']
  .map((column) => `h."${column}"`)
  .join(', ');

/** Reduz linhas horárias (`inner`) ao agrupamento pedido; $4 = segundos do intervalo, $5 = origem. Média ponderada pela contagem de amostras. */
function bucketSql(inner: string): string {
  return `SELECT date_bin($4::int * interval '1 second', s."bucketStart", $5::timestamp) AS "bucket",
  sum(s."sampleCount")::bigint AS "sampleCount", (count(*) FILTER (WHERE s."sampleCount" > 0))::int AS "hoursWithData",
  sum(s."rxBpsAvg" * s."sampleCount") AS "rxSum", min(s."rxBpsMin") AS "rxBpsMin", max(s."rxBpsMax") AS "rxBpsMax",
  sum(s."txBpsAvg" * s."sampleCount") AS "txSum", min(s."txBpsMin") AS "txBpsMin", max(s."txBpsMax") AS "txBpsMax",
  sum(s."rxErrors")::bigint AS "rxErrors", sum(s."txErrors")::bigint AS "txErrors",
  sum(s."rxDiscards")::bigint AS "rxDiscards", sum(s."txDiscards")::bigint AS "txDiscards"
FROM (${inner}) s
GROUP BY 1
HAVING sum(s."sampleCount") > 0`;
}

function accumulate(target: Map<number, Accumulator>, rows: BucketRow[]): void {
  for (const row of rows) {
    const key = new Date(row.bucket).getTime();
    const sampleCount = num(row.sampleCount);
    if (!(sampleCount > 0) || row.rxSum === null || row.txSum === null) continue;
    const bucket = target.get(key) ?? {
      sampleCount: 0, hoursWithData: 0, rxSum: 0, rxMin: Infinity, rxMax: -Infinity, txSum: 0, txMin: Infinity, txMax: -Infinity,
      rxErrors: 0, txErrors: 0, rxDiscards: 0, txDiscards: 0,
    };
    bucket.sampleCount += sampleCount;
    bucket.hoursWithData += num(row.hoursWithData);
    bucket.rxSum += row.rxSum;
    bucket.txSum += row.txSum;
    bucket.rxMin = Math.min(bucket.rxMin, row.rxBpsMin ?? Infinity);
    bucket.rxMax = Math.max(bucket.rxMax, row.rxBpsMax ?? -Infinity);
    bucket.txMin = Math.min(bucket.txMin, row.txBpsMin ?? Infinity);
    bucket.txMax = Math.max(bucket.txMax, row.txBpsMax ?? -Infinity);
    bucket.rxErrors += num(row.rxErrors);
    bucket.txErrors += num(row.txErrors);
    bucket.rxDiscards += num(row.rxDiscards);
    bucket.txDiscards += num(row.txDiscards);
    target.set(key, bucket);
  }
}

/** Junta dias consecutivos (início de cada dia, em ms) em faixas [início, fim). */
function contiguousDays(days: number[]): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const day of days) {
    const last = out.at(-1);
    if (last && last.to === day) last.to = day + DAY_MS;
    else out.push({ from: day, to: day + DAY_MS });
  }
  return out;
}

export async function readHourlyRange(
  db: RetentionDb,
  input: HourlyRangeInput,
  options: { maxRawDays?: number; statementTimeoutMs?: number } = {},
): Promise<HourlyRangeResult> {
  const maxRawDays = options.maxRawDays ?? MAX_RAW_TAIL_DAYS;
  const statementTimeout = Math.max(100, Math.floor(options.statementTimeoutMs ?? HISTORY_STATEMENT_TIMEOUT_MS));
  const hourly = quoteIdent(TABLES.hourly);
  const ledger = quoteIdent(TABLES.ledger);
  const raw = quoteIdent(TABLES.raw);
  const legacy = quoteIdent(TABLES.legacy);

  return db.tx(async (tx) => {
    await tx.exec('SET TRANSACTION READ ONLY');
    await tx.exec(`SET LOCAL statement_timeout = ${statementTimeout}`);
    await tx.exec(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
    await tx.exec('SET LOCAL max_parallel_workers_per_gather = 0');

    const state = (
      await tx.query<{ ready: boolean; legacy: boolean; comment: string | null }>(
        `SELECT (to_regclass('${hourly}') IS NOT NULL AND to_regclass('${ledger}') IS NOT NULL) AS ready,
           to_regclass('${legacy}') IS NOT NULL AS legacy, obj_description(to_regclass('${raw}'), 'pg_class') AS comment`,
      )
    )[0];
    if (!state?.ready) throw new HistoryStructureMissingError();

    // Primeiro dado existente desta interface (uma busca por índice em cada fonte).
    const sources = [`(SELECT min("bucketStart") FROM ${hourly} WHERE "interfaceId" = $1)`, `(SELECT min("timestamp") FROM ${raw} WHERE "interfaceId" = $1)`];
    if (state.legacy) sources.push(`(SELECT min("timestamp") FROM ${legacy} WHERE "interfaceId" = $1)`);
    const first = (await tx.query<{ t: Date | null }>(`SELECT LEAST(${sources.join(', ')}) AS t`, [input.interfaceId]))[0]?.t ?? null;
    const availableFrom = first ? new Date(first) : null;
    const result: HourlyRangeResult = { availableFrom, skipped: [], points: [] };
    if (!availableFrom) return result;

    const startMs = Math.max(floorHour(new Date(input.fromMs)).getTime(), floorHour(availableFrom).getTime());
    if (startMs >= input.toMs) return result;
    const bucketParams = [Math.round(input.bucketMs / 1000), tsParam(new Date(input.originMs))];
    const buckets = new Map<number, Accumulator>();

    accumulate(
      buckets,
      await tx.query<BucketRow>(
        bucketSql(
          `SELECT ${HOUR_COLUMNS} FROM ${hourly} h WHERE h."interfaceId" = $1 AND h."bucketStart" >= $2::timestamp AND h."bucketStart" < $3::timestamp
             AND EXISTS (SELECT 1 FROM ${ledger} d WHERE d."verifiedAt" IS NOT NULL AND d."dayStart" = date_trunc('day', h."bucketStart"))`,
        ),
        [input.interfaceId, tsParam(new Date(startMs)), tsParam(new Date(input.toMs)), ...bucketParams],
      ),
    );

    const verified = new Set(
      (
        await tx.query<{ d: Date }>(
          `SELECT "dayStart" AS d FROM ${ledger} WHERE "verifiedAt" IS NOT NULL AND "dayStart" >= $1::timestamp AND "dayStart" < $2::timestamp`,
          [tsParam(floorDay(new Date(startMs))), tsParam(new Date(input.toMs))],
        )
      ).map((row) => floorDay(new Date(row.d)).getTime()),
    );
    let pending: number[] = [];
    for (let day = floorDay(new Date(startMs)).getTime(); day < input.toMs; day += DAY_MS) {
      if (!verified.has(day)) pending.push(day);
    }
    if (pending.length > maxRawDays) {
      const skipped = pending.slice(0, pending.length - maxRawDays);
      pending = pending.slice(pending.length - maxRawDays);
      result.skipped = contiguousDays(skipped).map((range) => ({ from: new Date(Math.max(range.from, startMs)), to: new Date(Math.min(range.to, input.toMs)) }));
    }

    // Com a legada presente, o que é anterior ao início da janela quente (comentário gravado pela migração) só existe nela.
    const hotMatch = state.legacy ? /hotStart=(\d{4}-\d{2}-\d{2})/.exec(state.comment ?? '') : null;
    const hotStartMs = hotMatch ? Date.parse(`${hotMatch[1]}T00:00:00.000Z`) : null;
    for (const range of contiguousDays(pending)) {
      const from = Math.max(range.from, startMs);
      const to = Math.min(range.to, input.toMs);
      const parts: Array<{ table: string; from: number; to: number }> =
        hotStartMs === null
          ? [{ table: TABLES.raw, from, to }]
          : [
              { table: TABLES.legacy, from, to: Math.min(to, hotStartMs) },
              { table: TABLES.raw, from: Math.max(from, hotStartMs), to },
            ];
      for (const part of parts) {
        if (part.to <= part.from) continue;
        accumulate(
          buckets,
          await tx.query<BucketRow>(
            bucketSql(hourlySelectSql(part.table, `m."interfaceId" = $1 AND m."timestamp" >= $2::timestamp AND m."timestamp" < $3::timestamp`)),
            [input.interfaceId, tsParam(new Date(part.from)), tsParam(new Date(part.to)), ...bucketParams],
          ),
        );
      }
    }

    result.points = [...buckets.entries()]
      .sort(([left], [right]) => left - right)
      .map(([timestamp, b]) => ({
        timestamp: new Date(timestamp).toISOString(),
        rxBps: b.rxSum / b.sampleCount,
        txBps: b.txSum / b.sampleCount,
        rxBpsMax: b.rxMax,
        txBpsMax: b.txMax,
        rxBpsMin: b.rxMin,
        txBpsMin: b.txMin,
        sampleCount: b.sampleCount,
        hoursWithData: b.hoursWithData,
        rxErrors: b.rxErrors,
        txErrors: b.txErrors,
        rxDiscards: b.rxDiscards,
        txDiscards: b.txDiscards,
      }));
    return result;
  }, { timeoutMs: statementTimeout * 4 });
}

/** Períodos fixos usados pelos testes da retenção (equivalência entre bruto, agregados e legada). */
export type TrendReadPeriod = LongHistoryPeriod | '7d';

const PERIOD_MS: Record<TrendReadPeriod, number> = {
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
  '180d': 180 * DAY_MS,
  '365d': 365 * DAY_MS,
};

export async function readLongInterfaceHistory(db: RetentionDb, interfaceId: string, period: TrendReadPeriod, now: Date = new Date()): Promise<MetricPoint[]> {
  const { points } = await readHourlyRange(db, {
    interfaceId,
    fromMs: floorHour(new Date(now.getTime() - PERIOD_MS[period])).getTime(),
    toMs: now.getTime() + 1,
    bucketMs: historyBucketMilliseconds(period) ?? HOUR_MS,
    originMs: 0,
  });
  return points.map(({ hoursWithData: _hours, rxBpsMin, txBpsMin, ...point }) =>
    isLongHistoryPeriod(period) && rxBpsMin !== undefined && txBpsMin !== undefined ? { ...point, rxBpsMin, txBpsMin } : point,
  );
}
