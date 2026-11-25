import { combineHourlyHistory, type HistoryPeriod, type HourlyTrendRow, type LongHistoryPeriod, type MetricPoint } from '@gmj/shared';
import { num, type RetentionDb } from './retention-db';
import { DAY_MS, TABLES, floorHour, quoteIdent, tsParam } from './retention-calendar';
import { hourlySelectSql } from './retention-service';

const PERIOD_MS: Record<LongHistoryPeriod, number> = {
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
  '180d': 180 * DAY_MS,
  '365d': 365 * DAY_MS,
};

/** Fronteira entre as duas fontes: horas >= esta vêm das amostras ORIGINAIS; anteriores, dos agregados horários. */
export function rawBoundary(now: Date, rawRetentionDays = 7): Date {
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
 * Histórico de período LONGO: agregados horários (History + Trends) para o que é mais antigo que a janela de amostras originais e as próprias
 * amostras originais (agregadas por hora na hora da consulta, com a MESMA regra de validade) para a janela recente. As duas faixas não se sobrepõem.
 * Sem interpolação: horas sem dado ficam ausentes.
 */
export async function readLongInterfaceHistory(db: RetentionDb, interfaceId: string, period: LongHistoryPeriod, now: Date = new Date()): Promise<MetricPoint[]> {
  const boundary = rawBoundary(now);
  const startHour = floorHour(new Date(now.getTime() - PERIOD_MS[period]));
  const trends = await db.query<HourlyDbRow>(
    `SELECT "bucketStart", "sampleCount", "rxBpsAvg", "rxBpsMin", "rxBpsMax", "txBpsAvg", "txBpsMin", "txBpsMax", "rxErrors", "txErrors", "rxDiscards", "txDiscards"
     FROM ${quoteIdent(TABLES.hourly)} WHERE "interfaceId" = $1 AND "bucketStart" >= $2::timestamp AND "bucketStart" < $3::timestamp ORDER BY "bucketStart"`,
    [interfaceId, tsParam(startHour), tsParam(boundary)],
  );
  const raw = await db.query<HourlyDbRow>(
    `SELECT s."bucketStart", s."sampleCount", s."rxBpsAvg", s."rxBpsMin", s."rxBpsMax", s."txBpsAvg", s."txBpsMin", s."txBpsMax", s."rxErrors", s."txErrors", s."rxDiscards", s."txDiscards"
     FROM (${hourlySelectSql(TABLES.raw, `m."interfaceId" = $1 AND m."timestamp" >= $2::timestamp AND m."timestamp" <= $3::timestamp`)}) s ORDER BY s."bucketStart"`,
    [interfaceId, tsParam(boundary), tsParam(now)],
  );
  return combineHourlyHistory(trends.map(toTrend), raw.map(toTrend), boundary.getTime(), period as HistoryPeriod);
}
