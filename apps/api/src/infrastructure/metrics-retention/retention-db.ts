/**
 * Acesso mínimo ao PostgreSQL para a retenção. Prisma só como transporte de SQL (`$queryRawUnsafe`/`$executeRawUnsafe`): todo SQL deste módulo é
 * montado com identificadores fixos (constantes de `retention-calendar.ts`, validados por `quoteIdent`) e valores SEMPRE por parâmetro.
 * Importante: DDL como `DETACH PARTITION ... CONCURRENTLY` não pode rodar dentro de transação — por isso `exec` fora de `tx` é uma instrução isolada.
 */
export interface RetentionDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<number>;
  tx<T>(fn: (db: RetentionDb) => Promise<T>, options?: { timeoutMs?: number }): Promise<T>;
}

interface PrismaLike {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $transaction?<T>(fn: (tx: PrismaLike) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}

export class PrismaRetentionDb implements RetentionDb {
  constructor(private readonly prisma: PrismaLike) {}

  query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.prisma.$queryRawUnsafe<T[]>(sql, ...params);
  }

  exec(sql: string, params: unknown[] = []): Promise<number> {
    return this.prisma.$executeRawUnsafe(sql, ...params);
  }

  async tx<T>(fn: (db: RetentionDb) => Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
    const run = this.prisma.$transaction;
    if (!run) return fn(this); // já dentro de uma transação
    const timeout = options.timeoutMs ?? 120_000;
    return (run as NonNullable<PrismaLike['$transaction']>).call(this.prisma, (tx: PrismaLike) => fn(new PrismaRetentionDb(tx)), { maxWait: 10_000, timeout }) as Promise<T>;
  }
}

export const num = (value: unknown): number => (typeof value === 'bigint' ? Number(value) : Number(value ?? 0));
