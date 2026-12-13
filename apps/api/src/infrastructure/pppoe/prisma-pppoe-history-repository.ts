import { Prisma, type PrismaClient } from '../../generated/prisma/index.js';
import { prismaClient } from '../persistence/prisma-client.js';
import { pppoeBucketStart, type PppoeHistoryRawBucket } from '@gmj/shared';
import {
  PppoeHistoryUnavailableError,
  type PppoeHistoryReadResult,
  type PppoeHistoryReaderQuery,
  type PppoeHistoryRecorderInput,
  type PppoeHistoryRepository,
} from './pppoe-history-repository';

/**
 * Histórico PPPoE em PostgreSQL.
 *
 * - escrita: um UPSERT atômico no balde de 5 min (`ON CONFLICT`), somando
 *   leituras válidas/falhas e mantendo LEAST/GREATEST de mínimo/máximo;
 * - leitura: `findMany` limitado por `maxRows + 1` para detectar truncamento;
 * - migration ausente nunca derruba o poll: `recordSample` engole P2021/P2022
 *   (uma vez, com um aviso) e `readBuckets` sinaliza a indisponibilidade.
 */
export class PrismaPppoeHistoryRepository implements PppoeHistoryRepository {
  private unavailableWarned = false;

  constructor(private readonly prisma: PrismaClient = prismaClient) {}

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async recordSample(input: PppoeHistoryRecorderInput): Promise<void> {
    const bucketStart = pppoeBucketStart(input.at);
    const online = input.failure ? null : input.online;
    const validSamples = online === null ? 0 : 1;
    const failedSamples = online === null ? 1 : 0;
    try {
      await this.prisma.$executeRaw`
        INSERT INTO "PppoeOnlineSample"
          ("deviceId", "bucketStart", "onlineLast", "onlineMin", "onlineMax",
           "validSamples", "failedSamples", "source", "updatedAt")
        VALUES (${input.deviceId}, ${bucketStart}, ${online}, ${online}, ${online},
                ${validSamples}, ${failedSamples}, ${input.source}, ${input.at})
        ON CONFLICT ("deviceId", "bucketStart") DO UPDATE SET
          "onlineLast" = COALESCE(EXCLUDED."onlineLast", "PppoeOnlineSample"."onlineLast"),
          "onlineMin" = LEAST("PppoeOnlineSample"."onlineMin", EXCLUDED."onlineMin"),
          "onlineMax" = GREATEST("PppoeOnlineSample"."onlineMax", EXCLUDED."onlineMax"),
          "validSamples" = "PppoeOnlineSample"."validSamples" + EXCLUDED."validSamples",
          "failedSamples" = "PppoeOnlineSample"."failedSamples" + EXCLUDED."failedSamples",
          "source" = COALESCE(EXCLUDED."source", "PppoeOnlineSample"."source"),
          "updatedAt" = EXCLUDED."updatedAt"
      `;
    } catch (error) {
      if (!isMissingHistoryTable(error)) throw error;
      if (!this.unavailableWarned) {
        this.unavailableWarned = true;
        console.warn(
          'Histórico PPPoE: tabela PppoeOnlineSample ausente (migration pendente); amostras não serão gravadas.',
        );
      }
    }
  }

  async readBuckets(query: PppoeHistoryReaderQuery): Promise<PppoeHistoryReadResult> {
    if (query.deviceIds.length === 0) {
      return { rows: [], truncated: false, lastCollectedAt: null };
    }
    try {
      const rows = await this.prisma.pppoeOnlineSample.findMany({
        where: {
          deviceId: { in: query.deviceIds },
          bucketStart: { gte: query.from, lte: query.to },
        },
        orderBy: [{ deviceId: 'asc' }, { bucketStart: 'asc' }],
        take: query.maxRows + 1,
        select: {
          deviceId: true,
          bucketStart: true,
          onlineLast: true,
          onlineMin: true,
          onlineMax: true,
          validSamples: true,
          failedSamples: true,
          updatedAt: true,
        },
      });
      const truncated = rows.length > query.maxRows;
      const bounded = truncated ? rows.slice(0, query.maxRows) : rows;
      const lastCollectedAt = bounded.reduce<Date | null>(
        (latest, row) => (!latest || row.updatedAt > latest ? row.updatedAt : latest),
        null,
      );
      return {
        rows: bounded.map(
          (row): PppoeHistoryRawBucket => ({
            deviceId: row.deviceId,
            bucketStart: row.bucketStart,
            onlineLast: row.onlineLast,
            onlineMin: row.onlineMin,
            onlineMax: row.onlineMax,
            validSamples: row.validSamples,
            failedSamples: row.failedSamples,
          }),
        ),
        truncated,
        lastCollectedAt,
      };
    } catch (error) {
      if (isMissingHistoryTable(error)) {
        throw new PppoeHistoryUnavailableError(
          'A tabela PppoeOnlineSample ainda não existe nesta instalação',
        );
      }
      throw error;
    }
  }
}

function isMissingHistoryTable(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2021' || error.code === 'P2022';
  }
  const message = error instanceof Error ? error.message : '';
  return /PppoeOnlineSample/.test(message) && /does not exist|no such table/i.test(message);
}
