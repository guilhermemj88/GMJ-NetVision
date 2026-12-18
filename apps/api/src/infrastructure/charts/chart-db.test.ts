import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChartStatementRejectedError, PrismaChartDb, translateRetentionStatement, type PrismaRawLike } from './chart-db';
import { CHART_SQL, PrismaChartSeriesSource } from './prisma-chart-series-source';

function recordingPrisma(rows: unknown[] = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = (async (sql: string, ...params: unknown[]) => {
    calls.push({ sql, params });
    return /set_config|to_regclass/.test(sql) ? [{ hourly: true, pppoe: false }] : rows;
  }) as PrismaRawLike['$queryRawUnsafe'];
  // Sem $executeRawUnsafe de propósito: qualquer tentativa de escrita bruta quebraria o teste.
  const client = { $queryRawUnsafe: query } as PrismaRawLike;
  client.$transaction = (async (fn: (tx: PrismaRawLike) => Promise<unknown>) => fn(client)) as NonNullable<PrismaRawLike['$transaction']>;
  return { client, calls };
}

describe('acesso somente leitura ao banco', () => {
  it('cada leitura abre a transação com read-only + timeouts via set_config ANTES da consulta', async () => {
    const { client, calls } = recordingPrisma();
    await new PrismaChartDb(client).read((reader) => reader.query('SELECT 1'));
    expect(calls[0]!.sql).toMatch(/set_config\('transaction_read_only', 'on', true\)/);
    expect(calls[0]!.sql).toMatch(/statement_timeout/);
    expect(calls[0]!.params).toEqual(['4000', '1000']);
    expect(calls[1]!.sql).toBe('SELECT 1');
  });

  it('o adaptador do leitor de agregados só aceita os SET conhecidos (traduzidos para set_config)', () => {
    expect(translateRetentionStatement('SET TRANSACTION READ ONLY').sql).toMatch(/transaction_read_only/);
    expect(translateRetentionStatement('SET LOCAL statement_timeout = 4000')).toEqual({ sql: 'SELECT set_config($1::text, $2::text, true)', params: ['statement_timeout', '4000'] });
    for (const sql of ['SET LOCAL search_path = public', 'DELETE FROM "Device"', 'SET TRANSACTION READ WRITE', 'SET LOCAL statement_timeout = 0; DROP TABLE x', 'VACUUM']) {
      expect(() => translateRetentionStatement(sql)).toThrow(ChartStatementRejectedError);
    }
  });

  it('id malicioso vai SOMENTE como parâmetro; o texto SQL é sempre uma das constantes', async () => {
    const { client, calls } = recordingPrisma();
    const source = new PrismaChartSeriesSource(new PrismaChartDb(client));
    const evil = `x'); DROP TABLE "Device"; --`;
    const window = { fromMs: Date.UTC(2026, 11, 12), toMs: Date.UTC(2026, 11, 13), bucketMs: 300_000, originMs: 0 };
    await source.trafficRaw(evil, window);
    await source.optical(evil, window);
    await source.bgpPeer(evil, window);
    await source.deviceUptime(evil, window);
    await source.pppOnlineHistory(evil, window);
    const constants = new Set<string>(Object.values(CHART_SQL));
    const dataCalls = calls.filter((call) => !/set_config/.test(call.sql));
    expect(dataCalls).toHaveLength(5);
    for (const call of dataCalls) {
      expect(constants.has(call.sql)).toBe(true);
      expect(call.sql).not.toContain('DROP');
      expect(call.params[0]).toBe(evil);
      expect(call.params.slice(1)).toEqual(['2026-12-12T00:00:00.000', '2026-12-13T00:00:00.000', 300, '1970-01-01T00:00:00.000']);
    }
  });

  it('nenhum arquivo do módulo usa executeRaw, $executeRaw, Prisma.raw ou monta SQL com entrada', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    for (const name of files) {
      // Só o código: comentários explicativos podem citar o que é proibido.
      const text = readFileSync(join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(text, name).not.toMatch(/\$executeRaw|executeRawUnsafe\(|Prisma\.raw|prisma\.\w+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/);
    }
  });

  it('SQL do tráfego aplica a mesma regra de amostra utilizável dos demais leitores', () => {
    expect(CHART_SQL.trafficRaw).toContain('m."rxBps" > -1');
    expect(CHART_SQL.trafficRaw).toContain('m."quarantinedAt" IS NULL');
    expect(CHART_SQL.trafficRaw).toContain('sum(m."inErrorsDelta") FILTER (WHERE (m."rxBps" > -1');
  });
});
