/**
 * Leitura das amostras reais dos membros para o avaliador/backfill das interfaces virtuais.
 * Somente leitura; nenhuma consulta SNMP/SSH é feita aqui.
 */
import type { PrismaClient } from '../../generated/prisma';
import { USABLE_TRAFFIC_SAMPLE_SQL } from '../persistence/traffic-sample-sql';
import { tsParam } from '../metrics-retention/retention-calendar';

export interface VirtualMemberTrafficSample {
  interfaceId: string;
  timestamp: number;
  rxBps: number;
  txBps: number;
}

export interface VirtualMemberHourlySample {
  interfaceId: string;
  bucketStart: number;
  sampleCount: number;
  rawCount: number;
  rxBpsAvg: number;
  txBpsAvg: number;
}

export interface VirtualInterfaceDataSource {
  /** Amostras válidas de tráfego (USABLE_TRAFFIC_SAMPLE_SQL) dos membros no intervalo [fromMs, toMs). */
  memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit?: number): Promise<VirtualMemberTrafficSample[]>;
  /** Agregados horários válidos dos membros; usados apenas no backfill de histórico antigo (médias). */
  memberHourlyRows(interfaceIds: readonly string[], fromMs: number, toMs: number, rawCutoffMs: number): Promise<VirtualMemberHourlySample[]>;
}

type RawLike = Pick<PrismaClient, '$queryRawUnsafe'>;

const asTime = (value: unknown): number => {
  if (value instanceof Date) return value.getTime();
  const text = String(value ?? '');
  return Date.parse(`${text.includes('T') ? text : text.replace(' ', 'T')}${text.endsWith('Z') ? '' : 'Z'}`);
};
const num = (value: unknown): number => (typeof value === 'bigint' ? Number(value) : Number(value));

export class PrismaVirtualInterfaceDataSource implements VirtualInterfaceDataSource {
  constructor(private readonly db: RawLike) {}

  async memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit = 250_000): Promise<VirtualMemberTrafficSample[]> {
    const ids = [...new Set(interfaceIds.filter(Boolean))].slice(0, 64);
    if (ids.length === 0 || toMs <= fromMs) return [];
    const placeholders = ids.map((_, index) => `$${index + 3}`).join(', ');
    const sql = `SELECT m."interfaceId", m."timestamp", m."rxBps", m."txBps"
      FROM "InterfaceMetricSample" m JOIN "Interface" i ON i."id" = m."interfaceId"
      WHERE m."interfaceId" IN (${placeholders})
        AND m."timestamp" >= $1::timestamp AND m."timestamp" < $2::timestamp
        AND (${USABLE_TRAFFIC_SAMPLE_SQL})
      ORDER BY m."interfaceId" ASC, m."timestamp" ASC
      LIMIT $${ids.length + 3}`;
    const rows = await this.db.$queryRawUnsafe<Array<Record<string, unknown>>>(sql, tsParam(new Date(fromMs)), tsParam(new Date(toMs)), ...ids, Math.max(1, Math.floor(limit)));
    return rows
      .map((row) => ({
        interfaceId: String(row.interfaceId),
        timestamp: asTime(row.timestamp),
        rxBps: num(row.rxBps),
        txBps: num(row.txBps),
      }))
      .filter((sample) => Number.isFinite(sample.timestamp) && Number.isFinite(sample.rxBps) && Number.isFinite(sample.txBps));
  }

  async memberHourlyRows(interfaceIds: readonly string[], fromMs: number, toMs: number, rawCutoffMs: number): Promise<VirtualMemberHourlySample[]> {
    const ids = [...new Set(interfaceIds.filter(Boolean))].slice(0, 64);
    if (ids.length === 0 || toMs <= fromMs) return [];
    const placeholders = ids.map((_, index) => `$${index + 4}`).join(', ');
    const sql = `SELECT h."interfaceId", h."bucketStart", h."sampleCount", h."rawCount", h."rxBpsAvg", h."txBpsAvg"
      FROM "InterfaceMetricHourly" h
      WHERE h."interfaceId" IN (${placeholders})
        AND h."bucketStart" >= $1::timestamp AND h."bucketStart" < $2::timestamp
        AND h."sampleCount" > 0 AND h."rxBpsAvg" IS NOT NULL AND h."txBpsAvg" IS NOT NULL
        AND (h."bucketStart" >= $3::timestamp OR EXISTS (
          SELECT 1 FROM "InterfaceMetricRetentionDay" d
          WHERE d."dayStart" = date_trunc('day', h."bucketStart") AND d."verifiedAt" IS NOT NULL
        ))
      ORDER BY h."interfaceId" ASC, h."bucketStart" ASC
      LIMIT $${ids.length + 4}`;
    const rows = await this.db.$queryRawUnsafe<Array<Record<string, unknown>>>(sql, tsParam(new Date(fromMs)), tsParam(new Date(toMs)), tsParam(new Date(rawCutoffMs)), ...ids, 250_000);
    return rows
      .map((row) => ({
        interfaceId: String(row.interfaceId),
        bucketStart: asTime(row.bucketStart),
        sampleCount: num(row.sampleCount),
        rawCount: num(row.rawCount),
        rxBpsAvg: num(row.rxBpsAvg),
        txBpsAvg: num(row.txBpsAvg),
      }))
      .filter((row) => Number.isFinite(row.bucketStart) && Number.isFinite(row.rxBpsAvg) && Number.isFinite(row.txBpsAvg));
  }
}
