/**
 * Acesso ao PostgreSQL do módulo GRÁFICOS — SOMENTE LEITURA por construção.
 *
 * - Toda consulta roda numa transação marcada como read-only, com `statement_timeout`, `lock_timeout` e sem workers paralelos.
 * - Os parâmetros de sessão são aplicados com `SELECT set_config(...)` (uma leitura), e nunca com `$executeRaw`: a instância em modo
 *   `NETVISION_READ_ONLY` bloqueia `executeRaw*` e o módulo continua funcionando nela.
 * - O adaptador para o leitor de agregados existente (`readHourlyRange`) só aceita os quatro `SET` que ele emite; qualquer outra instrução
 *   é recusada antes de chegar ao banco.
 * - Todo SQL do módulo é texto fixo; valores vão SEMPRE por parâmetro.
 */
import type { RetentionDb } from '../metrics-retention/retention-db';

export const CHART_STATEMENT_TIMEOUT_MS = 4_000;
export const CHART_LOCK_TIMEOUT_MS = 1_000;

export interface PrismaRawLike {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $transaction?<T>(fn: (tx: PrismaRawLike) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}

export interface ChartReader {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface ChartDb {
  /** Executa `fn` numa transação somente leitura com limites de tempo. */
  read<T>(fn: (reader: ChartReader) => Promise<T>, options?: { statementTimeoutMs?: number }): Promise<T>;
  /** Adaptador para `readHourlyRange` (mesma transação protegida). */
  retentionDb(): RetentionDb;
}

const SESSION_SETTINGS_SQL = `SELECT set_config('transaction_read_only', 'on', true),
  set_config('statement_timeout', $1::text, true),
  set_config('lock_timeout', $2::text, true),
  set_config('max_parallel_workers_per_gather', '0', true)`;

const ALLOWED_SET = /^SET LOCAL (statement_timeout|lock_timeout|max_parallel_workers_per_gather) = (\d{1,7})$/;

export class ChartStatementRejectedError extends Error {
  constructor() {
    super('instrução recusada pelo acesso somente leitura do módulo de gráficos');
    this.name = 'ChartStatementRejectedError';
  }
}

/** Traduz os `SET` do leitor de agregados para `set_config` (leitura). Exportado para teste. */
export function translateRetentionStatement(sql: string): { sql: string; params: unknown[] } {
  const normalized = sql.trim().replace(/\s+/g, ' ');
  if (normalized === 'SET TRANSACTION READ ONLY') return { sql: `SELECT set_config('transaction_read_only', 'on', true)`, params: [] };
  const match = ALLOWED_SET.exec(normalized);
  if (match) return { sql: `SELECT set_config($1::text, $2::text, true)`, params: [match[1], match[2]] };
  throw new ChartStatementRejectedError();
}

class TxReader implements ChartReader {
  constructor(private readonly client: PrismaRawLike) {}

  query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.client.$queryRawUnsafe<T[]>(sql, ...params);
  }
}

class ChartRetentionDb implements RetentionDb {
  constructor(private readonly client: PrismaRawLike) {}

  query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.client.$queryRawUnsafe<T[]>(sql, ...params);
  }

  async exec(sql: string): Promise<number> {
    const translated = translateRetentionStatement(sql);
    await this.client.$queryRawUnsafe(translated.sql, ...translated.params);
    return 0;
  }

  async tx<T>(fn: (db: RetentionDb) => Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
    const run = this.client.$transaction;
    if (!run) return fn(this);
    return (run as NonNullable<PrismaRawLike['$transaction']>).call(
      this.client,
      (tx: PrismaRawLike) => fn(new ChartRetentionDb(tx)),
      { maxWait: 5_000, timeout: options.timeoutMs ?? CHART_STATEMENT_TIMEOUT_MS * 4 },
    ) as Promise<T>;
  }
}

export class PrismaChartDb implements ChartDb {
  constructor(private readonly prisma: PrismaRawLike) {}

  async read<T>(fn: (reader: ChartReader) => Promise<T>, options: { statementTimeoutMs?: number } = {}): Promise<T> {
    const timeout = Math.max(100, Math.floor(options.statementTimeoutMs ?? CHART_STATEMENT_TIMEOUT_MS));
    const run = this.prisma.$transaction;
    const body = async (client: PrismaRawLike) => {
      await client.$queryRawUnsafe(SESSION_SETTINGS_SQL, String(timeout), String(CHART_LOCK_TIMEOUT_MS));
      return fn(new TxReader(client));
    };
    if (!run) return body(this.prisma);
    return (run as NonNullable<PrismaRawLike['$transaction']>).call(this.prisma, body, { maxWait: 5_000, timeout: timeout * 2 }) as Promise<T>;
  }

  retentionDb(): RetentionDb {
    return new ChartRetentionDb(this.prisma);
  }
}
