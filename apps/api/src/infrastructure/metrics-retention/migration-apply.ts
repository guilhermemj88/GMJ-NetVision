/**
 * Aplica a migration ADITIVA da retenção (`20261125000000_snmp_history_trends`) sem depender da CLI do Prisma (que não vai no pacote de produção, podado de
 * devDependencies) e a REGISTRA em `_prisma_migrations` com o mesmo checksum (sha256 do arquivo) que `prisma migrate deploy` usaria — assim um `migrate deploy`
 * futuro a reconhece como aplicada. Tudo numa transação: ou cria as duas tabelas e registra, ou nada muda. Só cria tabelas novas (nenhuma linha existente é tocada).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { quoteIdent, TABLES } from './retention-calendar';
import type { RetentionDb } from './retention-db';

export const RETENTION_MIGRATION = '20261125000000_snmp_history_trends';

/** Divide o SQL da migration em instruções (a migration só tem DDL simples; comentários `--` são descartados). */
export function splitStatements(sql: string): string[] {
  const body = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  return body
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

export interface MigrationResult {
  migration: string;
  status: 'aplicada' | 'ja_aplicada';
  checksum: string;
  statements: number;
}

export async function applyRetentionMigration(db: RetentionDb, migrationsDir: string, log: (line: string) => void = () => undefined): Promise<MigrationResult> {
  const file = path.join(migrationsDir, RETENTION_MIGRATION, 'migration.sql');
  const raw = readFileSync(file);
  const checksum = createHash('sha256').update(raw).digest('hex');
  const statements = splitStatements(raw.toString('utf8'));
  const registered = await db.query<{ checksum: string; finished_at: Date | null }>(`SELECT "checksum", "finished_at" FROM "_prisma_migrations" WHERE "migration_name" = $1`, [RETENTION_MIGRATION]);
  const existing = await db.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = current_schema() AND tablename IN ($1, $2)`, [TABLES.hourly, TABLES.ledger]);
  if (registered.length) {
    if (registered[0]!.checksum !== checksum) throw new Error(`migration já registrada com checksum diferente (${registered[0]!.checksum.slice(0, 12)}… ≠ ${checksum.slice(0, 12)}…): não alterar`);
    return { migration: RETENTION_MIGRATION, status: 'ja_aplicada', checksum, statements: 0 };
  }
  if (existing.length) throw new Error(`as tabelas ${existing.map((r) => r.t).join(', ')} já existem sem registro da migration: verificar manualmente (nada foi alterado)`);
  await db.tx(async (tx) => {
    for (const statement of statements) {
      log(`  ${statement.split('\n')[0]!.slice(0, 90)}`);
      await tx.exec(statement);
    }
    await tx.exec(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count") VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1)`,
      [checksum, RETENTION_MIGRATION],
    );
  });
  // sanidade pós-aplicação
  for (const table of [TABLES.hourly, TABLES.ledger]) await db.query(`SELECT 1 FROM ${quoteIdent(table)} LIMIT 1`);
  return { migration: RETENTION_MIGRATION, status: 'aplicada', checksum, statements: statements.length };
}
