/**
 * Medição de tempo, WAL e armazenamento da retenção SNMP (History + Trends) em PostgreSQL 18 REAL e DESCARTÁVEL (pg-lab.sh), com perfil de produção
 * medido em 25/11/2026: 2.545 interfaces ativas, ~8,5 amostras/h/interface (~21,7 mil linhas/h), ids de 25 caracteres, ids monotônicos com o relógio.
 *   cd apps/api && RETENTION_TEST_DATABASE_URL=... npx tsx ../../deploy/snmp-retention-lab/perf-measure.ts [dias=10]
 */
import { PrismaClient } from '../../apps/api/src/generated/prisma/index.js';
import { PrismaRetentionDb } from '../../apps/api/src/infrastructure/metrics-retention/retention-db';
import { MetricRetentionService } from '../../apps/api/src/infrastructure/metrics-retention/retention-service';
import { readLongInterfaceHistory } from '../../apps/api/src/infrastructure/metrics-retention/history-reader';
import { DAY_MS, TABLES, addDays, floorDay, tsParam } from '../../apps/api/src/infrastructure/metrics-retention/retention-calendar';

const url = process.env.RETENTION_TEST_DATABASE_URL;
if (!url) throw new Error('RETENTION_TEST_DATABASE_URL ausente');
const parsed = new URL(url);
if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55440' || parsed.pathname !== '/netvision_retention_test') throw new Error('somente o PostgreSQL descartável de laboratório');

const DAYS = Number(process.argv[2] ?? 10);
const INTERFACES = 2545;
const STEP_S = 420;
const NOW = new Date('2026-11-20T12:30:00.000Z');
const prisma = new PrismaClient({ datasources: { db: { url: `${url}?connection_limit=1` } } });
const db = new PrismaRetentionDb(prisma as never);
const x = (sql: string, p: unknown[] = []) => db.exec(sql, p);
const q = <T>(sql: string, p: unknown[] = []) => db.query<T>(sql, p);
const lsn = async () => (await q<{ l: string }>('SELECT pg_current_wal_lsn()::text AS l'))[0]!.l;
const walMiB = async (from: string) => Number((await q<{ b: string }>('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn)::text AS b', [from]))[0]!.b) / 1048576;
const sizeMiB = async (rel: string) => Number((await q<{ s: string }>(`SELECT pg_total_relation_size('"${rel}"'::regclass)::text AS s`))[0]!.s) / 1048576;
const partsMiB = async () => Number((await q<{ s: string }>(`SELECT COALESCE(sum(pg_total_relation_size(inhrelid)),0)::text AS s FROM pg_inherits WHERE inhparent = '"InterfaceMetricSample"'::regclass`))[0]!.s) / 1048576;
const timed = async <T>(label: string, fn: () => Promise<T>, out: Record<string, unknown>): Promise<T> => {
  const t0 = Date.now();
  const w0 = await lsn();
  const r = await fn();
  out[label] = { seconds: +((Date.now() - t0) / 1000).toFixed(2), walMiB: +(await walMiB(w0)).toFixed(1) };
  return r;
};
const pct = (a: number[], p: number) => a.sort((m, n) => m - n)[Math.min(a.length - 1, Math.floor(a.length * p))]!;

async function main() {
  const out: Record<string, unknown> = { days: DAYS, interfaces: INTERFACES, stepSeconds: STEP_S };
  for (const t of [TABLES.legacy, TABLES.raw, TABLES.shadow]) await x(`DROP TABLE IF EXISTS "${t}" CASCADE`);
  await x(`DROP SEQUENCE IF EXISTS "InterfaceMetricSample_id_seq"`);
  await x(`DELETE FROM "${TABLES.hourly}"`);
  await x(`DELETE FROM "${TABLES.ledger}"`);
  await x(`DELETE FROM "Device" WHERE id = 'perf-dev'`);
  await prisma.device.create({ data: { id: 'perf-dev', name: 'perf', displayName: 'perf', hostname: 'perf', ip: '127.0.0.1', managementIp: '127.0.0.1', deviceType: 'ROUTER', source: 'MANUAL' } });
  await x(
    `INSERT INTO "Interface" ("id","deviceId","name","ifIndex","adminStatus","operStatus","speedBps","updatedAt")
     SELECT substr(md5('if' || g::text) || md5('x' || g::text), 1, 25), 'perf-dev', 'if-' || g, g, 'UP', 'UP', CASE WHEN g % 2 = 0 THEN 10000000000 ELSE NULL END, now() FROM generate_series(1, $1::int) g`,
    [INTERFACES],
  );
  await x(`CREATE TABLE "InterfaceMetricSample" (
    "id" BIGSERIAL NOT NULL, "interfaceId" TEXT NOT NULL, "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "inOctets" BIGINT NOT NULL, "outOctets" BIGINT NOT NULL, "rxBps" DOUBLE PRECISION NOT NULL, "txBps" DOUBLE PRECISION NOT NULL,
    "inErrors" BIGINT NOT NULL DEFAULT 0, "outErrors" BIGINT NOT NULL DEFAULT 0, "inDiscards" BIGINT NOT NULL DEFAULT 0, "outDiscards" BIGINT NOT NULL DEFAULT 0,
    "operStatus" "InterfaceStatus" NOT NULL DEFAULT 'UNKNOWN',
    "inErrorsDelta" BIGINT NOT NULL DEFAULT 0, "outErrorsDelta" BIGINT NOT NULL DEFAULT 0, "inDiscardsDelta" BIGINT NOT NULL DEFAULT 0, "outDiscardsDelta" BIGINT NOT NULL DEFAULT 0,
    "fcsErrors" BIGINT, "fcsErrorsDelta" BIGINT, CONSTRAINT "InterfaceMetricSample_pkey" PRIMARY KEY ("id"))`);
  await x(`CREATE INDEX "InterfaceMetricSample_interfaceId_timestamp_idx" ON "InterfaceMetricSample"("interfaceId", "timestamp")`);
  await x(`ALTER TABLE "InterfaceMetricSample" ADD CONSTRAINT "InterfaceMetricSample_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "Interface"("id") ON DELETE CASCADE ON UPDATE CASCADE`);

  // 1) carga sintética com perfil de produção (ordem de inserção = ordem do tempo)
  const t0 = Date.now();
  for (let d = DAYS; d >= 1; d--) {
    const from = addDays(floorDay(NOW), -d);
    await x(
      `INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","inErrorsDelta","outErrorsDelta","operStatus")
       SELECT i."id", ts, (extract(epoch from ts))::bigint, (extract(epoch from ts))::bigint,
              (1e6 + 9e8 * abs(sin(i."ifIndex" + extract(epoch from ts) / 3600.0)))::float8, (5e5 + 4e8 * abs(cos(i."ifIndex" + extract(epoch from ts) / 5400.0)))::float8,
              (i."ifIndex" % 97 = 0 AND extract(minute from ts)::int % 30 = 0)::int, 0, 'UP'
       FROM generate_series($1::timestamp, $2::timestamp - interval '1 millisecond', $3::int * interval '1 second') ts CROSS JOIN "Interface" i WHERE i."deviceId" = 'perf-dev'
       ORDER BY ts, i."id"`,
      [tsParam(from), tsParam(addDays(from, 1)), STEP_S],
    );
  }
  await x(`INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","operStatus")
           SELECT i."id", ts, 1, 1, 1e6, 1e6, 'UP' FROM generate_series($1::timestamp, $2::timestamp, $3::int * interval '1 second') ts CROSS JOIN "Interface" i ORDER BY ts, i."id"`, [tsParam(floorDay(NOW)), tsParam(NOW), STEP_S]);
  await x('ANALYZE "InterfaceMetricSample"');
  const rawRows = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM "InterfaceMetricSample"`))[0]!.n);
  out.seed = { seconds: +((Date.now() - t0) / 1000).toFixed(1), rows: rawRows, rowsPerDay: Math.round(rawRows / (DAYS + 0.5)), totalMiB: +(await sizeMiB('InterfaceMetricSample')).toFixed(0), bytesPerRow: Math.round((await sizeMiB('InterfaceMetricSample')) * 1048576 / rawRows) };

  const svc = new MetricRetentionService(db, { now: () => NOW, sleep: async () => undefined });
  const hotStart = floorDay(new Date(NOW.getTime() - 8 * DAY_MS));
  // 2) migração
  await timed('prepare', () => svc.prepareShadow(hotStart), out);
  await timed('backfillHot', () => svc.backfillHot(hotStart, 200_000), out);
  const baselineBytes = await partsMiB();
  out.hotCopy = { partitionsMiB: +baselineBytes.toFixed(0) };
  await timed('cutover', () => svc.cutover(), out);
  await timed('drainLegacy', () => svc.drainLegacy(hotStart), out);
  await timed('verifyLegacy', async () => (out.verifyLegacy = (await svc.verifyLegacy(hotStart, 100)).checks), out);
  await timed('maintainAtNow', () => svc.maintain({ allowDrop: false }), out);
  const hourlyRows = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM "${TABLES.hourly}"`))[0]!.n);
  out.trends = { rows: hourlyRows, totalMiB: +(await sizeMiB(TABLES.hourly)).toFixed(1), bytesPerRow: Math.round((await sizeMiB(TABLES.hourly)) * 1048576 / hourlyRows), rawToTrendRowsRatio: +(rawRows / hourlyRows).toFixed(2) };
  const legacyMiB = await sizeMiB(TABLES.legacy);
  await timed('dropLegacy', async () => svc.dropLegacy(hotStart, Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM "${TABLES.legacy}"`))[0]!.n)), out);
  out.spaceRecovered = { legacyMiB: +legacyMiB.toFixed(0), afterPartitionsMiB: +(await partsMiB()).toFixed(0), trendsMiB: +(await sizeMiB(TABLES.hourly)).toFixed(1) };

  // 3) consultas: histórico longo (agregados + bruto recente) x consulta bruta de 7d
  const ids = (await q<{ id: string }>(`SELECT id FROM "Interface" ORDER BY random() LIMIT 25`)).map((r) => r.id);
  const bench = async (label: string, fn: (id: string) => Promise<unknown>) => {
    await fn(ids[0]!);
    const ms: number[] = [];
    for (const id of ids) {
      const s = Date.now();
      await fn(id);
      ms.push(Date.now() - s);
    }
    out[label] = { p50ms: pct([...ms], 0.5), p95ms: pct([...ms], 0.95), maxMs: Math.max(...ms) };
  };
  await bench('query7dRaw', (id) => q(`SELECT "timestamp","rxBps","txBps" FROM "InterfaceMetricSample" WHERE "interfaceId" = $1 AND "timestamp" >= $2::timestamp ORDER BY "timestamp"`, [id, tsParam(new Date(NOW.getTime() - 7 * DAY_MS))]));
  await bench('history30d', (id) => readLongInterfaceHistory(db, id, '30d', NOW));
  // escala de 1 ano de agregados para 100 interfaces (consulta por intervalo na PK composta)
  await x(
    `INSERT INTO "${TABLES.hourly}" ("interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","txBpsAvg","txBpsMin","txBpsMax")
     SELECT i."id", h, 8, 8, 1e6, 5e5, 2e6, 1e6, 5e5, 2e6 FROM (SELECT id FROM "Interface" ORDER BY id LIMIT 100) i CROSS JOIN generate_series($1::timestamp, $2::timestamp, interval '1 hour') h ON CONFLICT DO NOTHING`,
    [tsParam(new Date(NOW.getTime() - 400 * DAY_MS)), tsParam(new Date(NOW.getTime() - 10 * DAY_MS))],
  );
  const heavy = (await q<{ id: string }>(`SELECT id FROM "Interface" ORDER BY id LIMIT 25`)).map((r) => r.id);
  for (const period of ['90d', '365d'] as const) {
    await readLongInterfaceHistory(db, heavy[0]!, period, NOW);
    const ms: number[] = [];
    let points = 0;
    for (const id of heavy) {
      const s = Date.now();
      points = (await readLongInterfaceHistory(db, id, period, NOW)).length;
      ms.push(Date.now() - s);
    }
    out[`history${period}With400dTrends`] = { p50ms: pct([...ms], 0.5), p95ms: pct([...ms], 0.95), points };
  }

  // 4) retenção: daqui a 4 dias as partições mais antigas expiram — tempo e espaço devolvido
  const later = new MetricRetentionService(db, { now: () => new Date(NOW.getTime() + 4 * DAY_MS), sleep: async () => undefined });
  const before = await partsMiB();
  await timed('maintainLater(allowDrop)', () => later.maintain({ allowDrop: true }), out);
  out.retentionDrop = { beforeMiB: +before.toFixed(0), afterMiB: +(await partsMiB()).toFixed(0) };
  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
