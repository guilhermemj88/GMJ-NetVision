import { Prisma, type PrismaClient } from '../../generated/prisma/index.js';
import { prismaClient } from '../persistence/prisma-client.js';
import {
  PppoeRoleSchemaUnavailableError,
  type PppoeConfirmedRole,
  type PppoeRoleAssignment,
  type PppoeRoleAssignmentInput,
  type PppoeRoleAssignments,
  type PppoeRoleEvent,
  type PppoeRoleRepository,
} from './pppoe-role-repository';

function isMissingRoleSchema(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2021' || error.code === 'P2022';
  }
  const message = error instanceof Error ? error.message : '';
  return /PppoeDeviceRole/.test(message) && /does not exist|no such table/i.test(message);
}

function isRetryableConflict(error: unknown): boolean {
  // P2034 = write conflict/deadlock: seguro repetir a transação interativa.
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
}

/**
 * Confirmação de função PPPoE em PostgreSQL.
 *
 * - leitura tolera a migration ausente (`schemaReady=false`, todos UNKNOWN);
 * - escrita roda em **transação interativa**: lê o papel anterior, faz o upsert
 *   e insere o evento com `previousRole` no mesmo commit. Ou tudo acontece, ou
 *   nada acontece;
 * - conflito de escrita (P2034) é repetido uma vez antes de falhar.
 */
export class PrismaPppoeRoleRepository implements PppoeRoleRepository {
  constructor(private readonly prisma: PrismaClient = prismaClient) {}

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async listAssignments(): Promise<PppoeRoleAssignments> {
    try {
      const rows = await this.prisma.pppoeDeviceRoleAssignment.findMany();
      const assignments = new Map<string, PppoeRoleAssignment>();
      for (const row of rows) {
        assignments.set(row.deviceId, {
          deviceId: row.deviceId,
          role: row.role as PppoeConfirmedRole,
          confirmedBy: row.confirmedBy,
          confirmedAt: row.confirmedAt,
          evidence: row.evidence,
        });
      }
      return { assignments, schemaReady: true };
    } catch (error) {
      if (isMissingRoleSchema(error)) return { assignments: new Map(), schemaReady: false };
      throw error;
    }
  }

  async confirm(input: PppoeRoleAssignmentInput): Promise<PppoeRoleAssignment> {
    return this.withRetry(async (tx) => {
      const before = await tx.pppoeDeviceRoleAssignment.findUnique({
        where: { deviceId: input.deviceId },
        select: { role: true },
      });
      const assignment = await tx.pppoeDeviceRoleAssignment.upsert({
        where: { deviceId: input.deviceId },
        create: {
          deviceId: input.deviceId,
          role: input.role,
          confirmedBy: input.confirmedBy,
          evidence: input.evidence,
        },
        update: {
          role: input.role,
          confirmedBy: input.confirmedBy,
          confirmedAt: new Date(),
          evidence: input.evidence,
        },
      });
      await tx.pppoeDeviceRoleEvent.create({
        data: {
          deviceId: input.deviceId,
          action: 'CONFIRM',
          role: input.role,
          previousRole: before?.role ?? null,
          evidence: input.evidence,
          actor: input.confirmedBy,
        },
      });
      return {
        deviceId: assignment.deviceId,
        role: assignment.role as PppoeConfirmedRole,
        confirmedBy: assignment.confirmedBy,
        confirmedAt: assignment.confirmedAt,
        evidence: assignment.evidence,
      };
    });
  }

  async clear(deviceId: string, actor: string, evidence: string | null): Promise<void> {
    await this.withRetry(async (tx) => {
      const before = await tx.pppoeDeviceRoleAssignment.findUnique({
        where: { deviceId },
        select: { role: true },
      });
      await tx.pppoeDeviceRoleAssignment.deleteMany({ where: { deviceId } });
      await tx.pppoeDeviceRoleEvent.create({
        data: {
          deviceId,
          action: 'CLEAR',
          role: null,
          previousRole: before?.role ?? null,
          evidence,
          actor,
        },
      });
    });
  }

  async listEvents(deviceId: string, limit: number): Promise<PppoeRoleEvent[]> {
    try {
      const rows = await this.prisma.pppoeDeviceRoleEvent.findMany({
        where: { deviceId },
        orderBy: { at: 'desc' },
        take: limit,
      });
      return rows.map((row) => ({
        deviceId: row.deviceId,
        action: row.action as PppoeRoleEvent['action'],
        role: row.role as PppoeConfirmedRole | null,
        previousRole: row.previousRole as PppoeConfirmedRole | null,
        evidence: row.evidence,
        actor: row.actor,
        at: row.at,
      }));
    } catch (error) {
      if (isMissingRoleSchema(error)) return [];
      throw error;
    }
  }

  /** Transação interativa com repetição única em conflito de escrita (P2034). */
  private async withRetry<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.prisma.$transaction(run, { isolationLevel: 'ReadCommitted' });
      } catch (error) {
        if (isMissingRoleSchema(error)) throw new PppoeRoleSchemaUnavailableError();
        if (attempt === 0 && isRetryableConflict(error)) continue;
        throw error;
      }
    }
    // Inalcançável: o laço repete uma vez e relança o erro na segunda tentativa.
    throw new Error('Falha inesperada ao gravar a função PPPoE');
  }
}
