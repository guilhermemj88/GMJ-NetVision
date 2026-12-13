import { Prisma, type PrismaClient } from '../../generated/prisma/index.js';
import { prismaClient } from '../persistence/prisma-client.js';
import {
  PppoeSessionInventoryUnavailableError,
  normalizeMacInput,
  type PppoeSessionPage,
  type PppoeSessionQuery,
  type PppoeSessionRepository,
  type PppoeSessionRow,
} from './pppoe-session-repository';

function whereFor(query: PppoeSessionQuery): Prisma.PppoeSessionWhereInput {
  const conditions: Prisma.PppoeSessionWhereInput[] = [];
  if (query.q) {
    const mac = normalizeMacInput(query.q);
    conditions.push({
      OR: [
        { subscriberId: { equals: query.q } },
        { ipAddress: { equals: query.q } },
        { macAddress: { equals: query.q } },
        ...(mac && mac !== query.q ? [{ macAddress: { equals: mac } }] : []),
        { sessionHandle: { startsWith: query.q } },
      ],
    });
  }
  return {
    ...(query.hostId ? { deviceId: query.hostId } : {}),
    ...(query.state ? { state: query.state } : {}),
    ...(conditions.length ? { AND: conditions } : {}),
  };
}

function isMissingInventory(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // P2021 = tabela ausente, P2022 = coluna ausente: em ambos a migration está pendente.
    return error.code === 'P2021' || error.code === 'P2022';
  }
  const message = error instanceof Error ? error.message : '';
  return /PppoeSession/.test(message) && /does not exist|no such table/i.test(message);
}

/**
 * Leitura do inventário de sessões PPPoE. Não há escrita: o coletor é o único
 * produtor de linhas e roda em outro módulo.
 */
export class PrismaPppoeSessionRepository implements PppoeSessionRepository {
  constructor(private readonly prisma: PrismaClient = prismaClient) {}

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async search(query: PppoeSessionQuery): Promise<PppoeSessionPage> {
    const where = whereFor(query);
    try {
      const [rows, total, aggregate] = await this.prisma.$transaction([
        this.prisma.pppoeSession.findMany({
          where,
          orderBy: [{ lastSeenAt: 'desc' }, { sessionHandle: 'asc' }],
          skip: query.offset,
          take: query.limit,
          include: { device: { select: { hostname: true, displayName: true } } },
        }),
        this.prisma.pppoeSession.count({ where }),
        this.prisma.pppoeSession.aggregate({ where, _max: { collectedAt: true } }),
      ]);
      return {
        rows: rows.map(
          (row): PppoeSessionRow => ({
            id: row.id,
            deviceId: row.deviceId,
            hostname: row.device?.hostname ?? null,
            deviceName: row.device?.displayName ?? null,
            sessionHandle: row.sessionHandle,
            clientType: row.clientType,
            state: row.state,
            subscriberId: row.subscriberId,
            ipAddress: row.ipAddress,
            macAddress: row.macAddress,
            upSince: row.upSince,
            firstSeenAt: row.firstSeenAt,
            lastSeenAt: row.lastSeenAt,
            collectedAt: row.collectedAt,
          }),
        ),
        total,
        lastCollectedAt: aggregate._max.collectedAt ?? null,
      };
    } catch (error) {
      if (isMissingInventory(error)) {
        throw new PppoeSessionInventoryUnavailableError(
          'A tabela PppoeSession ainda não existe nesta instalação',
        );
      }
      throw error;
    }
  }
}
