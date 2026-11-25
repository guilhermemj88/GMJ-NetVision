import { combineHourlyHistory, type HistoryPeriod, type HourlyTrendRow, type LongHistoryPeriod, type MetricPoint } from '@gmj/shared';
import { num, type RetentionDb } from './retention-db';
import { DAY_MS, DEFAULT_POLICY, TABLES, floorDay, floorHour, quoteIdent, tsParam } from './retention-calendar';
import { hourlySelectSql } from './retention-service';

/** Períodos servidos por esta leitura híbrida: os longos e o '7d' (aceito pela mesma leitura; com 7 dias de bruto a fronteira coincide com o início do período). */
export type TrendReadPeriod = LongHistoryPeriod | '7d';

const PERIOD_MS: Record<TrendReadPeriod, number> = {
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
  '180d': 180 * DAY_MS,
  '365d': 365 * DAY_MS,
};

/** Fronteira entre as duas fontes: horas >= esta vêm das amostras ORIGINAIS; anteriores, dos agregados horários. */
export function rawBoundary(now: Date, rawRetentionDays = DEFAULT_POLICY.rawRetentionDays): Date {
  return floorHour(new Date(now.getTime() - rawRetentionDays * DAY_MS));
}

interface HourlyDbRow {
  bucketStart: Date;
  sampleCount: number;
  rxBpsAvg: number | null;
  rxBpsMin: number | null;
  rxBpsMax: number | null;
  txBpsAvg: number | null;
  txBpsMin: number | null;
  txBpsMax: number | null;
  rxErrors: unknown;
  txErrors: unknown;
  rxDiscards: unknown;
  txDiscards: unknown;
}

const toTrend = (row: HourlyDbRow): HourlyTrendRow => ({
  bucketStart: new Date(row.bucketStart),
  sampleCount: num(row.sampleCount),
  rxBpsAvg: row.rxBpsAvg,
  rxBpsMin: row.rxBpsMin,
  rxBpsMax: row.rxBpsMax,
  txBpsAvg: row.txBpsAvg,
  txBpsMin: row.txBpsMin,
  txBpsMax: row.txBpsMax,
  rxErrors: num(row.rxErrors),
  txErrors: num(row.txErrors),
  rxDiscards: num(row.rxDiscards),
  txDiscards: num(row.txDiscards),
});

/**
 * Existe a estrutura da retenção (migration aplicada)? Antes dela o '7d' continua lido só das amostras originais (caminho antigo, inalterado).
 * Resultado em cache por 60 s para não somar uma consulta de catálogo a cada gráfico.
 */
let readyCache: { at: number; ready: boolean } | null = null;
export async function retentionStructureReady(db: RetentionDb, nowMs = Date.now()): Promise<boolean> {
  if (readyCache && nowMs - readyCache.at < 60_000) return readyCache.ready;
  const rows = await db.query<{ ok: boolean }>(`SELECT (to_regclass('${quoteIdent(TABLES.hourly)}') IS NOT NULL AND to_regclass('${quoteIdent(TABLES.ledger)}') IS NOT NULL) AS ok`);
  readyCache = { at: nowMs, ready: rows[0]?.ok === true };
  return readyCache.ready;
}
export function resetRetentionReadyCache(): void {
  readyCache = null;
}

const SELECT_COLUMNS = (alias: string) =>
  ['bucketStart', 'sampleCount', 'rxBpsAvg', 'rxBpsMin', 'rxBpsMax', 'txBpsAvg', 'txBpsMin', 'txBpsMax', 'rxErrors', 'txErrors', 'rxDiscards', 'txDiscards'].map((c) => `${alias}."${c}"`).join(', ');

/**
 * Histórico HÍBRIDO (History + Trends): para o que é mais antigo que a janela de amostras originais (7 dias), os agregados horários de dias JÁ VERIFICADOS
 * no livro-razão; para dias ainda não verificados (migração em andamento) as próprias amostras originais, agregadas por hora na hora da consulta com a MESMA
 * regra de validade (elas só deixam de existir depois da verificação); e, a partir da fronteira, as amostras originais. As faixas nunca se sobrepõem.
 * Sem interpolação: horas sem dado ficam ausentes.
 */
export async function readLongInterfaceHistory(db: RetentionDb, interfaceId: string, period: TrendReadPeriod, now: Date = new Date()): Promise<MetricPoint[]> {
  const boundary = rawBoundary(now);
  const startHour = floorHour(new Date(now.getTime() - PERIOD_MS[period]));
  const verifiedDays = (
    await db.query<{ d: Date }>(`SELECT "dayStart" AS d FROM ${quoteIdent(TABLES.ledger)} WHERE "verifiedAt" IS NOT NULL AND "dayStart" >= $1::timestamp AND "dayStart" < $2::timestamp`, [tsParam(floorDay(startHour)), tsParam(boundary)])
  ).map((r) => floorDay(new Date(r.d)).getTime());
  const verified = new Set(verifiedDays);
  const trendsAll = await db.query<HourlyDbRow>(
    `SELECT ${SELECT_COLUMNS('h')} FROM ${quoteIdent(TABLES.hourly)} h WHERE h."interfaceId" = $1 AND h."bucketStart" >= $2::timestamp AND h."bucketStart" < $3::timestamp ORDER BY h."bucketStart"`,
    [interfaceId, tsParam(startHour), tsParam(boundary)],
  );
  const trends = trendsAll.filter((row) => verified.has(floorDay(new Date(row.bucketStart)).getTime()));
  // dias anteriores à fronteira ainda sem verificação: o bruto ainda existe (o descarte exige verificação) — agrega na hora
  let unverifiedFrom: Date | null = null;
  for (let day = floorDay(startHour); day.getTime() < boundary.getTime(); day = new Date(day.getTime() + DAY_MS)) {
    if (!verified.has(day.getTime())) {
      unverifiedFrom = day;
      break;
    }
  }
  const rawPre: HourlyDbRow[] = [];
  if (unverifiedFrom) {
    const from = new Date(Math.max(unverifiedFrom.getTime(), startHour.getTime()));
    // durante a migração (entre o cutover e o descarte da legada) os dias antigos ainda estão SÓ na tabela legada; depois dela, na própria tabela principal
    const legacyExists = (await db.query<{ ok: boolean }>(`SELECT to_regclass('${quoteIdent(TABLES.legacy)}') IS NOT NULL AS ok`))[0]?.ok === true;
    const rows = await db.query<HourlyDbRow>(
      `SELECT ${SELECT_COLUMNS('s')} FROM (${hourlySelectSql(legacyExists ? TABLES.legacy : TABLES.raw, `m."interfaceId" = $1 AND m."timestamp" >= $2::timestamp AND m."timestamp" < $3::timestamp`)}) s ORDER BY s."bucketStart"`,
      [interfaceId, tsParam(from), tsParam(boundary)],
    );
    rawPre.push(...rows.filter((row) => !verified.has(floorDay(new Date(row.bucketStart)).getTime())));
  }
  const raw = await db.query<HourlyDbRow>(
    `SELECT ${SELECT_COLUMNS('s')} FROM (${hourlySelectSql(TABLES.raw, `m."interfaceId" = $1 AND m."timestamp" >= $2::timestamp AND m."timestamp" <= $3::timestamp`)}) s ORDER BY s."bucketStart"`,
    [interfaceId, tsParam(boundary), tsParam(now)],
  );
  return combineHourlyHistory([...trends, ...rawPre].map(toTrend), raw.map(toTrend), boundary.getTime(), period as HistoryPeriod);
}
