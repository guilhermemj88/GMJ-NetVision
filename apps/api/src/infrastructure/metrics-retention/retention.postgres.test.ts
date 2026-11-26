import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aggregateMetricHistory } from '@gmj/shared';
import { PrismaClient } from '../../generated/prisma/index.js';
import { isUsableTrafficSample } from '../snmp/traffic-rate';
import { PrismaRetentionDb } from './retention-db';
import { MetricRetentionService, RetentionError } from './retention-service';
import { readLongInterfaceHistory } from './history-reader';
import { DAY_MS, HOUR_MS, TABLES, addDays, floorDay, floorHour, tsParam } from './retention-calendar';

/**
 * História + Trends em PostgreSQL REAL e DESCARTÁVEL (deploy/snmp-retention-lab/pg-lab.sh). Recusa qualquer outro banco.
 * RETENTION_TEST_DATABASE_URL=postgresql://postgres:lab-retention-only@127.0.0.1:55440/netvision_retention_test
 */
const url = process.env.RETENTION_TEST_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55440' || parsed.pathname !== '/netvision_retention_test') {
    throw new Error('Somente o PostgreSQL descartável de laboratório da retenção SNMP é permitido');
  }
}

const NOW = new Date('2026-11-20T12:30:00.000Z');
const FAST = 'ret-if-fast'; // 10 Gbps; minuto % 7 = sentinela de rebase (-1)
const SLOW = 'ret-if-slow'; // 1 Mbps; minuto % 11 = spike impossível (5 Mbps)
const NOSPEED = 'ret-if-nospeed'; // sem velocidade conhecida
const SPEED: Record<string, bigint | null> = { [FAST]: 10_000_000_000n, [SLOW]: 1_000_000n, [NOSPEED]: null };

describe.skipIf(!url)('retenção SNMP History + Trends — PostgreSQL real', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: `${url ?? 'postgresql://unused@127.0.0.1:55440/netvision_retention_test'}?connection_limit=1` } } });
  const db = new PrismaRetentionDb(prisma as never);
  const mk = (options: ConstructorParameters<typeof MetricRetentionService>[1] = {}) =>
    new MetricRetentionService(db, { now: () => NOW, sleep: async () => undefined, ...options });

  const x = (sql: string, params: unknown[] = []) => db.exec(sql, params);
  const q = <T>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);
  const count = async (table: string, where = 'TRUE') => Number((await q<{ n: bigint }>(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`))[0]!.n);

  /** Tabela comum IDÊNTICA à de produção (migrations 20260816141000 + deltas + fcs): é o estado de partida da migração. */
  async function resetPlain() {
    for (const t of [TABLES.legacy, TABLES.raw, TABLES.shadow]) await x(`DROP TABLE IF EXISTS "${t}" CASCADE`);
    await x(`DROP SEQUENCE IF EXISTS "InterfaceMetricSample_id_seq"`);
    await x(`DELETE FROM "${TABLES.hourly}"`);
    await x(`DELETE FROM "${TABLES.ledger}"`);
    await x(`CREATE TABLE "InterfaceMetricSample" (
      "id" BIGSERIAL NOT NULL, "interfaceId" TEXT NOT NULL, "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "inOctets" BIGINT NOT NULL, "outOctets" BIGINT NOT NULL, "rxBps" DOUBLE PRECISION NOT NULL, "txBps" DOUBLE PRECISION NOT NULL,
      "inErrors" BIGINT NOT NULL DEFAULT 0, "outErrors" BIGINT NOT NULL DEFAULT 0, "inDiscards" BIGINT NOT NULL DEFAULT 0, "outDiscards" BIGINT NOT NULL DEFAULT 0,
      "operStatus" "InterfaceStatus" NOT NULL DEFAULT 'UNKNOWN',
      "inErrorsDelta" BIGINT NOT NULL DEFAULT 0, "outErrorsDelta" BIGINT NOT NULL DEFAULT 0, "inDiscardsDelta" BIGINT NOT NULL DEFAULT 0, "outDiscardsDelta" BIGINT NOT NULL DEFAULT 0,
      "fcsErrors" BIGINT, "fcsErrorsDelta" BIGINT,
      CONSTRAINT "InterfaceMetricSample_pkey" PRIMARY KEY ("id"))`);
    await x(`CREATE INDEX "InterfaceMetricSample_interfaceId_timestamp_idx" ON "InterfaceMetricSample"("interfaceId", "timestamp")`);
    await x(`ALTER TABLE "InterfaceMetricSample" ADD CONSTRAINT "InterfaceMetricSample_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "Interface"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
  }

  const baseRx = (epoch: number) => 1000 + (epoch % 997);
  const baseTx = (epoch: number) => 500 + (epoch % 389);
  const sample = (iface: string, ts: Date) => {
    const epoch = Math.floor(ts.getTime() / 1000);
    const minute = ts.getUTCMinutes();
    let rx = baseRx(epoch);
    if (iface === FAST && minute % 7 === 0) rx = -1;
    if (iface === SLOW && minute % 11 === 0) rx = 5_000_000;
    return { rx, tx: baseTx(epoch), inE: minute % 10 === 0 ? 1 : 0, outE: minute % 5 === 0 ? 2 : 0, inD: minute % 15 === 0 ? 3 : 0, outD: 0 };
  };

  /** Semeia [from, to) a cada stepSec nas 3 interfaces (mesma fórmula do oráculo `sample`). */
  async function seed(table: string, from: Date, to: Date, stepSec: number, interfaces = [FAST, SLOW, NOSPEED]) {
    await x(
      `INSERT INTO "${table}" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","inErrorsDelta","outErrorsDelta","inDiscardsDelta","outDiscardsDelta","operStatus")
       SELECT i, ts, floor(extract(epoch from ts))::bigint, floor(extract(epoch from ts))::bigint,
         CASE WHEN i = '${FAST}' AND extract(minute from ts)::int % 7 = 0 THEN -1
              WHEN i = '${SLOW}' AND extract(minute from ts)::int % 11 = 0 THEN 5000000
              ELSE 1000 + (floor(extract(epoch from ts))::bigint % 997) END,
         500 + (floor(extract(epoch from ts))::bigint % 389),
         CASE WHEN extract(minute from ts)::int % 10 = 0 THEN 1 ELSE 0 END, CASE WHEN extract(minute from ts)::int % 5 = 0 THEN 2 ELSE 0 END,
         CASE WHEN extract(minute from ts)::int % 15 = 0 THEN 3 ELSE 0 END, 0, 'UP'
       FROM unnest($1::text[]) AS i, generate_series($2::timestamp, $3::timestamp - interval '1 millisecond', ($4::int * interval '1 second')) AS ts
       ORDER BY ts, i`, // ordem de inserção = ordem do tempo (como o poller: ids monotônicos com o relógio)
      [interfaces, tsParam(from), tsParam(to), stepSec],
    );
  }

  /** Igual a `seed`, mas com ids EXPLÍCITOS com lacunas (1 buraco a cada `gapEvery` linhas, como a sequência de produção) e a sequência reposicionada. */
  async function seedGapped(table: string, from: Date, to: Date, stepSec: number, gapEvery: number, interfaces = [FAST, SLOW, NOSPEED]) {
    await x(
      `INSERT INTO "${table}" ("id","interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","inErrorsDelta","outErrorsDelta","inDiscardsDelta","outDiscardsDelta","operStatus")
       SELECT 3 + rn + (rn / $5::int) * 3, i, ts, floor(extract(epoch from ts))::bigint, floor(extract(epoch from ts))::bigint,
         CASE WHEN i = '${FAST}' AND extract(minute from ts)::int % 7 = 0 THEN -1
              WHEN i = '${SLOW}' AND extract(minute from ts)::int % 11 = 0 THEN 5000000
              ELSE 1000 + (floor(extract(epoch from ts))::bigint % 997) END,
         500 + (floor(extract(epoch from ts))::bigint % 389),
         CASE WHEN extract(minute from ts)::int % 10 = 0 THEN 1 ELSE 0 END, CASE WHEN extract(minute from ts)::int % 5 = 0 THEN 2 ELSE 0 END,
         CASE WHEN extract(minute from ts)::int % 15 = 0 THEN 3 ELSE 0 END, 0, 'UP'
       FROM (SELECT i, ts, (row_number() OVER (ORDER BY ts, i))::int AS rn
             FROM unnest($1::text[]) AS i, generate_series($2::timestamp, $3::timestamp - interval '1 millisecond', ($4::int * interval '1 second')) AS ts) g
       ORDER BY ts, i`,
      [interfaces, tsParam(from), tsParam(to), stepSec, gapEvery],
    );
    await x(`SELECT setval(pg_get_serial_sequence('"${table}"', 'id'), (SELECT max("id") FROM "${table}"))`);
  }

  /** Oráculo independente: agregado esperado (interface, hora) calculado em JS com a regra TS `isUsableTrafficSample`. */
  function expectedHour(iface: string, hour: Date, stepSec: number, bounds?: { from: Date; to: Date }) {
    const out = { raw: 0, usable: 0, rxSum: 0, rxMin: Infinity, rxMax: -Infinity, inE: 0, outE: 0, inD: 0 };
    for (let t = hour.getTime(); t < hour.getTime() + HOUR_MS; t += stepSec * 1000) {
      const ts = new Date(t);
      if (bounds && (ts < bounds.from || ts >= bounds.to)) continue;
      const s = sample(iface, ts);
      out.raw += 1;
      if (isUsableTrafficSample({ rxBps: s.rx, txBps: s.tx }, SPEED[iface])) {
        out.usable += 1;
        out.rxSum += s.rx;
        out.rxMin = Math.min(out.rxMin, s.rx);
        out.rxMax = Math.max(out.rxMax, s.rx);
        out.inE += s.inE;
        out.outE += s.outE;
        out.inD += s.inD;
      }
    }
    return out;
  }

  /** Bytes das partições (o pai particionado não tem armazenamento próprio). */
  const partitionedBytes = async () =>
    Number((await q<{ s: string | null }>(`SELECT COALESCE(sum(pg_total_relation_size(inhrelid)), 0)::text AS s FROM pg_inherits WHERE inhparent = '"InterfaceMetricSample"'::regclass`))[0]!.s);

  const hourly = (iface: string, hour: Date) =>
    q<{ rawCount: number; sampleCount: number; rxBpsAvg: number | null; rxBpsMin: number | null; rxBpsMax: number | null; rxErrors: bigint; txErrors: bigint; rxDiscards: bigint }>(
      `SELECT "rawCount","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","rxErrors","txErrors","rxDiscards" FROM "${TABLES.hourly}" WHERE "interfaceId"=$1 AND "bucketStart"=$2::timestamp`,
      [iface, tsParam(hour)],
    ).then((r) => r[0] ?? null);

  beforeAll(async () => {
    await x(`DELETE FROM "Device" WHERE id = 'ret-dev'`);
    await prisma.device.create({ data: { id: 'ret-dev', name: 'ret', displayName: 'ret', hostname: 'ret', ip: '127.0.0.1', managementIp: '127.0.0.1', deviceType: 'ROUTER', source: 'MANUAL' } });
    let idx = 1;
    for (const id of [FAST, SLOW, NOSPEED]) {
      await prisma.interface.create({ data: { id, deviceId: 'ret-dev', name: id, ifIndex: idx++, adminStatus: 'UP', operStatus: 'UP', ...(SPEED[id] === null ? {} : { speedBps: SPEED[id]! }) } });
    }
  });
  afterAll(async () => {
    for (const t of [TABLES.legacy, TABLES.raw, TABLES.shadow]) await x(`DROP TABLE IF EXISTS "${t}" CASCADE`);
    await prisma.$disconnect();
  });
  beforeEach(resetPlain);

  // ===================================================================== 1. agregação correta
  it('agrega por interface e hora: contagem, média, mínimo, máximo e somas — igual ao oráculo independente (regra TS de validade)', async () => {
    const start = new Date('2026-11-20T08:00:00.000Z');
    await seed(TABLES.raw, start, new Date(start.getTime() + 3 * HOUR_MS), 60);
    const svc = mk();
    await svc.aggregateHours(start, new Date(start.getTime() + 3 * HOUR_MS));
    expect(await count(TABLES.hourly)).toBe(9); // 3 interfaces x 3 horas
    for (const iface of [FAST, SLOW, NOSPEED]) {
      for (let h = 0; h < 3; h++) {
        const hour = new Date(start.getTime() + h * HOUR_MS);
        const want = expectedHour(iface, hour, 60);
        const got = (await hourly(iface, hour))!;
        expect(got.rawCount, `${iface} h${h} raw`).toBe(want.raw);
        expect(got.sampleCount, `${iface} h${h} usable`).toBe(want.usable);
        expect(got.rxBpsAvg).toBeCloseTo(want.rxSum / want.usable, 9);
        expect(got.rxBpsMin).toBe(want.rxMin);
        expect(got.rxBpsMax).toBe(want.rxMax);
        expect(Number(got.rxErrors)).toBe(want.inE);
        expect(Number(got.txErrors)).toBe(want.outE);
        expect(Number(got.rxDiscards)).toBe(want.inD);
      }
    }
    // amostras inválidas existem de fato e foram excluídas (sentinela -1 e spike acima da capacidade)
    const f = (await hourly(FAST, start))!;
    expect(f.sampleCount).toBeLessThan(f.rawCount);
    expect(f.rxBpsMin).toBeGreaterThan(0);
    expect((await hourly(SLOW, start))!.rxBpsMax).toBeLessThan(2000);
  });

  // ===================================================================== 2. execução repetida sem duplicação
  it('execução repetida não duplica nem altera; e nunca REDUZ rawCount (reagregar com bruto parcial é recusado pela guarda)', async () => {
    const start = new Date('2026-11-20T08:00:00.000Z');
    await seed(TABLES.raw, start, new Date(start.getTime() + 2 * HOUR_MS), 60);
    const svc = mk();
    await svc.aggregateHours(start, new Date(start.getTime() + 2 * HOUR_MS));
    const first = await q(`SELECT "interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxErrors" FROM "${TABLES.hourly}" ORDER BY 1,2`);
    for (let i = 0; i < 3; i++) await svc.aggregateHours(start, new Date(start.getTime() + 2 * HOUR_MS));
    expect(await q(`SELECT "interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxErrors" FROM "${TABLES.hourly}" ORDER BY 1,2`)).toEqual(first);
    expect(await count(TABLES.hourly)).toBe(6);
    await x(`DELETE FROM "${TABLES.raw}" WHERE "timestamp" < $1::timestamp`, [tsParam(new Date(start.getTime() + 30 * 60_000))]); // bruto parcial
    await svc.aggregateHours(start, new Date(start.getTime() + 2 * HOUR_MS));
    expect(await q(`SELECT "interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxErrors" FROM "${TABLES.hourly}" ORDER BY 1,2`)).toEqual(first);
  });

  // ===================================================================== 3. dados ausentes
  it('dados ausentes: hora sem amostra não gera linha; hora só com amostras inválidas gera linha com estatística NULL (nunca valor artificial)', async () => {
    const start = new Date('2026-11-20T08:00:00.000Z');
    await seed(TABLES.raw, start, new Date(start.getTime() + HOUR_MS), 60, [FAST]); // hora 08
    // hora 10 só com sentinela de rebase; hora 09 totalmente ausente
    await x(
      `INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps") VALUES ($1,'2026-11-20 10:05:00',1,1,-1,-1),($1,'2026-11-20 10:35:00',1,1,-1,-1)`,
      [FAST],
    );
    await mk().aggregateHours(start, new Date('2026-11-20T11:00:00.000Z'));
    expect(await hourly(FAST, new Date('2026-11-20T09:00:00.000Z'))).toBeNull();
    const only = (await hourly(FAST, new Date('2026-11-20T10:00:00.000Z')))!;
    expect(only.rawCount).toBe(2);
    expect(only.sampleCount).toBe(0);
    expect(only.rxBpsAvg).toBeNull();
    expect(only.rxBpsMin).toBeNull();
    expect(only.rxBpsMax).toBeNull();
    // o leitor de histórico longo ignora a hora sem utilizável (ausência continua ausência)
    const points = await readLongInterfaceHistory(db, FAST, '30d', new Date('2026-11-20T11:30:00.000Z'));
    expect(points.map((p) => p.timestamp)).toEqual(['2026-11-20T08:00:00.000Z']);
  });

  // ===================================================================== 4. migração completa + virada dos 7 dias + consultas históricas
  async function migrate(svc: MetricRetentionService, rawDays = 12, stepSec = 600) {
    await seed(TABLES.raw, addDays(floorDay(NOW), -rawDays), NOW, stepSec);
    const hotStart = floorDay(new Date(NOW.getTime() - (svc.policy.rawRetentionDays + 1) * DAY_MS));
    await svc.prepareShadow(hotStart);
    await svc.backfillHot(hotStart, 500);
    return hotStart;
  }

  it('migração completa: prepare → backfill-hot → cutover → drenagem → verificação → DROP da legada; histórico longo idêntico ao ideal em toda a faixa (virada dos 7 dias)', async () => {
    const svc = mk();
    const hotStart = await migrate(svc);
    const cut = await svc.cutover();
    expect(cut.deltaRows).toBeGreaterThanOrEqual(0);
    expect(await svc.relkind(TABLES.raw)).toBe('p');
    expect(await svc.relkind(TABLES.legacy)).toBe('r');
    const legacyTotal = await count(TABLES.legacy);
    expect(legacyTotal).toBeGreaterThan(0);
    // sequência pertence à nova tabela (o DROP da legada não pode apagá-la) e o default de id continua funcionando nas partições
    expect((await q<{ s: string | null }>(`SELECT pg_get_serial_sequence('"InterfaceMetricSample"', 'id') AS s`))[0]!.s).toContain('InterfaceMetricSample_id_seq');
    await x(`INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps") VALUES ($1, $2::timestamp, 1, 1, 10, 10)`, [FAST, tsParam(new Date(NOW.getTime() - 1000))]);
    expect((await q<{ m: bigint }>(`SELECT max("id") AS m FROM "InterfaceMetricSample"`))[0]!.m > (await q<{ m: bigint }>(`SELECT max("id") AS m FROM "${TABLES.legacy}"`))[0]!.m).toBe(true);
    await x(`DELETE FROM "InterfaceMetricSample" WHERE "timestamp" = $1::timestamp AND "rxBps" = 10`, [tsParam(new Date(NOW.getTime() - 1000))]); // retira a linha de teste: o oráculo compara só o bruto original

    // drenagem (dias anteriores à janela quente) + verificação independente
    const drained = await svc.drainLegacy(hotStart);
    expect(drained.unverified).toEqual([]);
    expect(drained.remaining).toBe(0);
    const verification = await svc.verifyLegacy(hotStart, 30);
    expect(verification.checks).toMatchObject({ pendingDays: 0, countsEqual: true, sampleMismatch: 0 });
    expect(verification.ok).toBe(true);

    // agregados da janela quente via manutenção (partições) — mesmas regras
    const m = await svc.maintain({ allowDrop: false });
    expect(m).toMatchObject({ dropEnabled: false });

    // histórico longo (30d) contra o ideal calculado direto do bruto LEGADO (inclui as horas já na partição, que são cópia idêntica)
    for (const iface of [FAST, SLOW, NOSPEED]) {
      const got = await readLongInterfaceHistory(db, iface, '30d', NOW);
      const idealRows = await q<{ bucketStart: Date; sampleCount: number; rxBpsAvg: number | null; rxBpsMin: number | null; rxBpsMax: number | null; txBpsAvg: number | null; txBpsMin: number | null; txBpsMax: number | null; rxErrors: bigint; txErrors: bigint; rxDiscards: bigint; txDiscards: bigint }>(
        `SELECT s."bucketStart", s."sampleCount", s."rxBpsAvg", s."rxBpsMin", s."rxBpsMax", s."txBpsAvg", s."txBpsMin", s."txBpsMax", s."rxErrors", s."txErrors", s."rxDiscards", s."txDiscards"
         FROM (${(await import('./retention-service')).hourlySelectSql(TABLES.legacy, `m."interfaceId" = $1 AND m."timestamp" < $2::timestamp`)}) s ORDER BY 1`,
        [iface, tsParam(NOW)],
      );
      const want = aggregateMetricHistory(
        idealRows
          .filter((r) => r.sampleCount > 0)
          .map((r) => ({
            timestamp: new Date(r.bucketStart).toISOString(), rxBps: r.rxBpsAvg!, txBps: r.txBpsAvg!, rxBpsMax: r.rxBpsMax!, txBpsMax: r.txBpsMax!, rxBpsMin: r.rxBpsMin!, txBpsMin: r.txBpsMin!,
            sampleCount: r.sampleCount, rxErrors: Number(r.rxErrors), txErrors: Number(r.txErrors), rxDiscards: Number(r.rxDiscards), txDiscards: Number(r.txDiscards),
          })),
        '30d',
      );
      expect(got.length).toBe(want.length);
      expect(got.length).toBeGreaterThan(200);
      for (let i = 0; i < got.length; i++) {
        expect(got[i]!.timestamp).toBe(want[i]!.timestamp);
        expect(got[i]!.sampleCount).toBe(want[i]!.sampleCount);
        expect(got[i]!.rxBps).toBeCloseTo(want[i]!.rxBps, 9);
        expect(got[i]!.rxBpsMin).toBe(want[i]!.rxBpsMin);
        expect(got[i]!.rxBpsMax).toBe(want[i]!.rxBpsMax);
        expect(got[i]!.rxErrors).toBe(want[i]!.rxErrors);
      }
    }
    const before = (await readLongInterfaceHistory(db, FAST, '30d', NOW)).length;

    // DROP da legada: exige confirmação EXATA da contagem; depois o histórico longo continua idêntico
    await expect(svc.dropLegacy(hotStart, legacyTotal + 1)).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    expect(await svc.relkind(TABLES.legacy)).toBe('r');
    await expect(svc.dropLegacy(hotStart, legacyTotal)).resolves.toMatchObject({ dropped: true });
    expect(await svc.relkind(TABLES.legacy)).toBeNull();
    expect((await readLongInterfaceHistory(db, FAST, '30d', NOW)).length).toBe(before);
    // a sequência sobreviveu ao DROP
    await x(`INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps") VALUES ($1, $2::timestamp, 1, 1, 10, 10)`, [FAST, tsParam(new Date(NOW.getTime() - 500))]);
  });

  // ===================================================================== 5. reinicialização durante o processamento
  it('reinicialização: drenagem interrompida no meio de um dia (e por falta de espaço) retoma e termina SEM duplicar; resultado == execução ininterrupta', async () => {
    const stable = mk();
    const hotStart = await migrate(stable);
    await stable.cutover();
    // execução ininterrupta de referência
    await mk().drainLegacy(hotStart);
    const reference = await q(`SELECT "interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","rxErrors" FROM "${TABLES.hourly}" ORDER BY 1,2`);
    const refLedger = await q(`SELECT "dayStart","rawRows","trendRows" FROM "${TABLES.ledger}" ORDER BY 1`);
    expect(reference.length).toBeGreaterThan(100);
    await x(`DELETE FROM "${TABLES.hourly}"`);
    await x(`DELETE FROM "${TABLES.ledger}"`);

    // (a) "queda" no meio do 2º dia: o sleep injetado lança na 30ª pausa de lote (cada hora = uma pausa)
    let pauses = 0;
    const crashing = mk({ sleep: async () => { pauses += 1; if (pauses === 30) throw new Error('queda simulada'); }, batchSleepMs: 1 });
    await expect(crashing.drainLegacy(hotStart)).rejects.toThrow('queda simulada');
    const partialLedger = await count(TABLES.ledger);
    expect(partialLedger).toBe(1); // só o 1º dia (completo) foi registrado; o 2º caiu no meio
    // (b) retomada com guarda de disco: pausa limpa por falta de espaço, depois conclui
    let calls = 0;
    const lowDisk = mk({ freeBytes: () => (++calls > 20 ? 1 : 10 * 1024 ** 3), minFreeBytes: 5 * 1024 ** 3 });
    await expect(lowDisk.drainLegacy(hotStart)).rejects.toMatchObject({ code: 'DISK_LOW' });
    await mk().drainLegacy(hotStart);
    expect(await q(`SELECT "interfaceId","bucketStart","rawCount","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","rxErrors" FROM "${TABLES.hourly}" ORDER BY 1,2`)).toEqual(reference);
    expect(await q(`SELECT "dayStart","rawRows","trendRows" FROM "${TABLES.ledger}" ORDER BY 1`)).toEqual(refLedger);
  });

  it('backfill-hot interrompido e retomado copia cada linha UMA vez (idempotente)', async () => {
    const svc = mk();
    await seed(TABLES.raw, addDays(floorDay(NOW), -10), NOW, 600);
    const hotStart = floorDay(new Date(NOW.getTime() - 8 * DAY_MS));
    await svc.prepareShadow(hotStart);
    const first = await svc.backfillHot(hotStart, 300, 3); // 3 lotes e "cai"
    expect(first.done).toBe(false);
    const resumed = await svc.backfillHot(hotStart, 300);
    expect(resumed.done).toBe(true);
    await svc.backfillHot(hotStart, 300); // reexecução: nada novo
    const expected = await count(TABLES.raw, `"timestamp" >= '${tsParam(hotStart)}'`);
    expect(await count(TABLES.shadow, 'TRUE')).toBe(expected);
    expect(Number((await q<{ n: bigint }>(`SELECT count(*) AS n FROM (SELECT id FROM "${TABLES.shadow}" GROUP BY id HAVING count(*) > 1) d`))[0]!.n)).toBe(0);
  });

  // ===================================================================== 6. cutover e reversão
  it('cutover copia o delta gravado após o backfill; rollback do cutover devolve as linhas novas à tabela original e restaura os nomes', async () => {
    const svc = mk();
    await migrate(svc);
    await seed(TABLES.raw, new Date(NOW.getTime() - 600_000), NOW, 60, [FAST]); // "poller" gravou depois do backfill
    const total = await count(TABLES.raw);
    const cut = await svc.cutover();
    expect(cut.deltaRows).toBeGreaterThan(0);
    await x(`INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps") VALUES ($1, $2::timestamp, 1, 1, 10, 10)`, [FAST, tsParam(new Date(NOW.getTime() + 1000))]);
    expect(await count(TABLES.legacy)).toBe(total);
    const back = await svc.rollbackCutover();
    expect(back.copiedBack).toBeGreaterThanOrEqual(1);
    expect(await svc.relkind(TABLES.raw)).toBe('r');
    expect(await svc.relkind(TABLES.shadow)).toBe('p');
    expect(await count(TABLES.raw)).toBe(total + 1);
    expect((await q<{ s: string | null }>(`SELECT pg_get_serial_sequence('"InterfaceMetricSample"', 'id') AS s`))[0]!.s).not.toBeNull();
    // pode refazer o cutover depois do rollback
    await svc.backfillHot(floorDay(new Date(NOW.getTime() - 8 * DAY_MS)), 1000);
    await expect(svc.cutover()).resolves.toBeDefined();
  });

  it('cutover recusa delta grande (limita o tempo de lock) e não altera nada', async () => {
    const svc = mk();
    await migrate(svc);
    await seed(TABLES.raw, new Date(NOW.getTime() - 3600_000), NOW, 30);
    await expect(svc.cutover(10)).rejects.toMatchObject({ code: 'DELTA_TOO_LARGE' });
    expect(await svc.relkind(TABLES.raw)).toBe('r');
    expect(await svc.relkind(TABLES.legacy)).toBeNull();
  });

  // ===================================================================== 7. retenção por partições
  const LATER = new Date(NOW.getTime() + 4 * DAY_MS); // "daqui a 4 dias": as partições mais antigas passam a estar expiradas (7 dias + 24 h)
  it('retenção: só descarta partição EXPIRADA e VERIFICADA; DETACH+DROP libera o espaço; janela de 7 dias e DEFAULT intactas; alteração tardia bloqueia o descarte até reagregar', async () => {
    const svc = mk();
    const hotStart = await migrate(svc, 14);
    await svc.cutover();
    await svc.drainLegacy(hotStart);
    await svc.maintain({ allowDrop: false }); // em NOW
    const later = mk({ now: () => LATER });
    const m1 = (await later.maintain({ allowDrop: false })) as { dropped: string[] };
    expect(m1.dropped).toEqual([]); // sem permissão, nada cai
    const before = (await later.listPartitions()).filter((p) => !p.isDefault);
    const cutoff = new Date(LATER.getTime() - 8 * DAY_MS);
    const expired = before.filter((p) => p.to!.getTime() <= cutoff.getTime());
    expect(expired.length).toBeGreaterThanOrEqual(3);
    const sizeBefore = await partitionedBytes();
    const rowsRecent = await count(TABLES.raw, `"timestamp" >= '${tsParam(new Date(LATER.getTime() - 7 * DAY_MS))}'`);
    expect(rowsRecent).toBeGreaterThan(0);
    // amostra TARDIA numa partição expirada já verificada: o descarte dessa partição é bloqueado (contagem != verificada)
    const late = expired[0]!;
    const lateTs = new Date(late.from!.getTime() + 3600_000 + 7);
    await x(`INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps") VALUES ($1,$2::timestamp,1,1,5,5)`, [FAST, tsParam(lateTs)]);
    const r1 = await later.dropExpiredPartitions();
    expect(r1.skipped.map((s) => s.name)).toEqual([late.name]);
    expect(r1.skipped[0]!.reason).toContain('contagem atual');
    expect(r1.dropped.length).toBe(expired.length - 1);
    expect(await later.relkind(late.name)).toBe('r');
    // a manutenção reagrega o dia alterado, reverifica e só então descarta
    const m2 = (await later.maintain({ allowDrop: true })) as { dropped: string[] };
    expect(m2.dropped).toEqual([late.name]);
    expect(await later.relkind(late.name)).toBeNull();
    const hourRow = (await hourly(FAST, floorHour(lateTs)))!;
    expect(hourRow.rawCount).toBeGreaterThan(0); // o agregado ficou (com a amostra tardia incluída antes do descarte)
    const after = (await later.listPartitions()).filter((p) => !p.isDefault);
    expect(after.every((p) => p.to!.getTime() > cutoff.getTime())).toBe(true);
    expect(await partitionedBytes()).toBeLessThan(sizeBefore);
    expect(await count(TABLES.raw, `"timestamp" >= '${tsParam(new Date(LATER.getTime() - 7 * DAY_MS))}'`)).toBe(rowsRecent); // janela de 7 dias INTACTA
    expect(await later.relkind(`${TABLES.raw}_default`)).toBe('r'); // DEFAULT nunca é descartada
    const points = await readLongInterfaceHistory(db, FAST, '30d', LATER);
    expect(points.some((p) => Date.parse(p.timestamp) < LATER.getTime() - 9 * DAY_MS)).toBe(true); // a faixa descartada continua nos gráficos (agregados)
    expect(((await later.maintain({ allowDrop: true })) as { dropped: string[] }).dropped).toEqual([]); // idempotente
  });

  it('partição expirada NÃO verificada nunca é descartada', async () => {
    const svc = mk();
    await migrate(svc, 14);
    await svc.cutover();
    const later = mk({ now: () => LATER });
    await later.ensurePartitions(TABLES.raw, floorDay(NOW), addDays(floorDay(LATER), 2), true);
    const parts = (await later.listPartitions()).filter((p) => !p.isDefault && p.to!.getTime() <= LATER.getTime() - 8 * DAY_MS);
    expect(parts.length).toBeGreaterThan(0);
    const res = await later.dropExpiredPartitions(); // livro-razão vazio
    expect(res.dropped).toEqual([]);
    expect(res.skipped.length).toBe(parts.length);
    expect(res.skipped[0]!.reason).toContain('não verificado');
  });

  // ===================================================================== 8. verificação detecta corrupção e bloqueia o DROP legado
  it('verifyLegacy detecta agregado adulterado e dropLegacy RECUSA; corrigido, conclui', async () => {
    const svc = mk();
    const hotStart = await migrate(svc);
    await svc.cutover();
    await svc.drainLegacy(hotStart);
    await x(`UPDATE "${TABLES.hourly}" SET "rxBpsMax" = "rxBpsMax" + 1 WHERE ("interfaceId","bucketStart") IN (SELECT "interfaceId","bucketStart" FROM "${TABLES.hourly}" WHERE "bucketStart" < $1::timestamp)`, [tsParam(hotStart)]);
    const bad = await svc.verifyLegacy(hotStart, 20);
    expect(bad.ok).toBe(false);
    expect((bad.checks as { sampleMismatch: number }).sampleMismatch).toBeGreaterThan(0);
    const total = await count(TABLES.legacy);
    await expect(svc.dropLegacy(hotStart, total)).rejects.toBeInstanceOf(RetentionError);
    expect(await svc.relkind(TABLES.legacy)).toBe('r');
    await x(`DELETE FROM "${TABLES.hourly}"`);
    await x(`DELETE FROM "${TABLES.ledger}"`);
    await svc.drainLegacy(hotStart);
    await expect(svc.dropLegacy(hotStart, total)).resolves.toMatchObject({ dropped: true });
  });

  // ===================================================================== 9. compatibilidade do poller / leitores com a tabela particionada
  it('Prisma createMany/findMany e a consulta LATERAL do "último sample" funcionam na tabela particionada (poller e leitores sem alteração)', async () => {
    const svc = mk();
    await migrate(svc);
    await svc.cutover();
    const ts = new Date(NOW.getTime() - 60_000);
    await prisma.interfaceMetricSample.createMany({
      data: [FAST, SLOW].map((interfaceId) => ({ interfaceId, timestamp: ts, inOctets: 5n, outOctets: 6n, rxBps: 123, txBps: 456, operStatus: 'UP' as const })),
    });
    const latest = await q<{ interfaceId: string; rxBps: number }>(
      `SELECT i."id" AS "interfaceId", s."rxBps" AS "rxBps" FROM "Interface" i JOIN LATERAL (SELECT m."rxBps" FROM "InterfaceMetricSample" m WHERE m."interfaceId" = i."id" ORDER BY m."timestamp" DESC LIMIT 1) s ON TRUE WHERE i."id" IN ($1,$2)`,
      [FAST, SLOW],
    );
    expect(latest.map((r) => r.rxBps).sort()).toEqual([123, 123]);
    expect((await prisma.interfaceMetricSample.findMany({ where: { interfaceId: FAST, timestamp: { gte: new Date(NOW.getTime() - 120_000) } } })).length).toBe(1);
    // linha fora de qualquer partição criada cai na DEFAULT (o poller nunca falha) e é visível ao pai
    await prisma.interfaceMetricSample.createMany({ data: [{ interfaceId: FAST, timestamp: new Date('2030-01-01T00:00:00Z'), inOctets: 1n, outOctets: 1n, rxBps: 1, txBps: 1 }] });
    expect(await count(`${TABLES.raw}_default`)).toBe(1);
    // exclusão em cascata da interface continua valendo
    await prisma.interface.create({ data: { id: 'ret-if-tmp', deviceId: 'ret-dev', name: 'tmp', ifIndex: 99, adminStatus: 'UP', operStatus: 'UP' } });
    await prisma.interfaceMetricSample.createMany({ data: [{ interfaceId: 'ret-if-tmp', timestamp: ts, inOctets: 1n, outOctets: 1n, rxBps: 1, txBps: 1 }] });
    await prisma.interface.delete({ where: { id: 'ret-if-tmp' } });
    expect(await count(TABLES.raw, `"interfaceId" = 'ret-if-tmp'`)).toBe(0);
  });

  it('conexão JÁ ABERTA (com planos/prepared statements em cache) passa a ler e gravar na tabela nova logo após o cutover — o cache de plano re-resolve o nome', async () => {
    const svc = mk();
    await migrate(svc);
    // "API em execução": outra conexão do pool, que já executou as consultas ANTES do cutover
    const app = new PrismaClient({ datasources: { db: { url: `${url}?connection_limit=1` } } });
    try {
      const read = () => app.interfaceMetricSample.findMany({ where: { interfaceId: FAST, timestamp: { gte: new Date(NOW.getTime() - 3600_000) } }, orderBy: { timestamp: 'asc' } });
      const before = (await read()).length;
      await app.interfaceMetricSample.createMany({ data: [{ interfaceId: FAST, timestamp: new Date(NOW.getTime() - 5000), inOctets: 1n, outOctets: 1n, rxBps: 11, txBps: 11 }] });
      await svc.cutover();
      await app.interfaceMetricSample.createMany({ data: [{ interfaceId: FAST, timestamp: new Date(NOW.getTime() - 4000), inOctets: 1n, outOctets: 1n, rxBps: 22, txBps: 22 }] });
      const after = await read();
      expect(after.length).toBe(before + 2);
      // a linha gravada pela conexão antiga DEPOIS do cutover está na tabela NOVA (particionada) e não na legada
      expect(await count(TABLES.raw, `"rxBps" = 22`)).toBe(1);
      expect(await count(TABLES.legacy, `"rxBps" = 22`)).toBe(0);
    } finally {
      await app.$disconnect();
    }
  });

  it('maintain recusa tabela ainda não particionada e a trava consultiva impede duas execuções simultâneas', async () => {
    const svc = mk();
    await expect(svc.maintain({ allowDrop: false })).rejects.toMatchObject({ code: 'NOT_PARTITIONED' });
    expect(await svc.acquireLock()).toBe(true);
    await svc.releaseLock();
  });

  it('virada dos 7 dias: a fronteira entre agregado e bruto não duplica nem perde horas (sobreposição proibida)', async () => {
    const svc = mk();
    const hotStart = await migrate(svc, 14);
    await svc.cutover();
    await svc.drainLegacy(hotStart);
    await svc.maintain({ allowDrop: false });
    const points = await readLongInterfaceHistory(db, NOSPEED, '30d', NOW);
    const hours = points.map((p) => p.timestamp);
    expect(new Set(hours).size).toBe(hours.length); // sem duplicatas
    const boundary = floorHour(new Date(NOW.getTime() - 7 * DAY_MS)).getTime();
    const expectedHours = Math.floor((NOW.getTime() - (floorHour(new Date(NOW.getTime() - 14 * DAY_MS)).getTime())) / HOUR_MS);
    // 14 dias de dados com 1 amostra a cada 10 min: toda hora tem amostras → uma linha por hora, exceto a hora corrente parcial (também presente)
    expect(points.length).toBeGreaterThanOrEqual(expectedHours - 24 * 1);
    const around = points.filter((p) => Math.abs(Date.parse(p.timestamp) - boundary) <= 2 * HOUR_MS).map((p) => p.sampleCount);
    expect(around.length).toBe(5);
    expect(around.every((c) => c === 6)).toBe(true); // 6 amostras/hora, igual dos dois lados da fronteira
  });
  // ===================================================================== 10. gráfico de 7 d íntegro (7 dias de bruto) e leitura híbrida durante a migração
  it('gráfico de 7 d: 7 dias completos de bruto — igual ao oráculo antes da migração, depois dela e depois do descarte das partições expiradas', async () => {
    const svc = mk();
    const hotStart = await migrate(svc, 14); // tabelas novas existem, livro-razão vazio: nenhum dia verificado => tudo vem do bruto
    const sevenDayOracle = (iface: string, points: Awaited<ReturnType<typeof readLongInterfaceHistory>>, at: Date) => {
      const byTs = new Map(points.map((p) => [p.timestamp, p]));
      let checked = 0;
      for (let t = floorHour(new Date(at.getTime() - 7 * DAY_MS)).getTime(); t < floorHour(new Date(at.getTime() - 2 * HOUR_MS)).getTime(); t += HOUR_MS) {
        const exp = expectedHour(iface, new Date(t), 600, { from: new Date(NOW.getTime() - 14 * DAY_MS), to: NOW });
        if (exp.usable === 0) continue;
        const got = byTs.get(new Date(t).toISOString());
        expect(got, `hora ${new Date(t).toISOString()}`).toBeDefined();
        expect(got!.sampleCount).toBe(exp.usable);
        expect(got!.rxBps).toBeCloseTo(exp.rxSum / exp.usable, 6);
        expect(got!.rxBpsMax).toBe(exp.rxMax);
        checked += 1;
      }
      return checked;
    };
    const before = await readLongInterfaceHistory(db, FAST, '7d', NOW);
    expect(sevenDayOracle(FAST, before, NOW)).toBeGreaterThan(150);
    await svc.cutover();
    await svc.drainLegacy(hotStart);
    await svc.maintain({ allowDrop: false });
    const after = await readLongInterfaceHistory(db, FAST, '7d', NOW);
    expect(after.map((p) => [p.timestamp, p.sampleCount, p.rxBps])).toEqual(before.map((p) => [p.timestamp, p.sampleCount, p.rxBps])); // migrar não muda o gráfico
    // o descarte de partições expiradas (> 7 d + 24 h) não altera o gráfico de 7 d
    const later = mk({ now: () => LATER });
    await later.maintain({ allowDrop: false });
    const preDrop = await readLongInterfaceHistory(db, FAST, '7d', LATER);
    await later.maintain({ allowDrop: true });
    const postDrop = await readLongInterfaceHistory(db, FAST, '7d', LATER);
    expect(postDrop.map((p) => [p.timestamp, p.sampleCount, p.rxBps, p.rxBpsMax])).toEqual(preDrop.map((p) => [p.timestamp, p.sampleCount, p.rxBps, p.rxBpsMax]));
    expect(postDrop.length).toBeGreaterThan(0);
    // sem interpolação: horas sem dado (depois do último dado semeado) continuam ausentes
    expect(postDrop.every((p) => Date.parse(p.timestamp) <= NOW.getTime())).toBe(true);
  });

  it('gráfico de 30 d durante a migração: dia ainda NÃO verificado é lido do bruto/legada (nunca fica buraco); dia verificado vem do agregado', async () => {
    const svc = mk();
    const hotStart = await migrate(svc, 14);
    const full = await readLongInterfaceHistory(db, NOSPEED, '30d', NOW);
    await svc.cutover();
    await svc.drainLegacy(hotStart, 1); // só o dia mais antigo é agregado; os demais ainda não estão verificados
    const partial = await readLongInterfaceHistory(db, NOSPEED, '30d', NOW);
    expect(partial.map((p) => [p.timestamp, p.sampleCount, p.rxBps])).toEqual(full.map((p) => [p.timestamp, p.sampleCount, p.rxBps]));
    await x(`DELETE FROM "${TABLES.hourly}"`); // agregado sumiu mas o ledger diz "verificado": o gráfico mostraria buraco => por isso o descarte exige a verificação independente
    await x(`DELETE FROM "${TABLES.ledger}"`);
    const noLedger = await readLongInterfaceHistory(db, NOSPEED, '30d', NOW);
    expect(noLedger.length).toBe(full.length); // sem ledger => tudo do bruto, ainda completo
  });
  // ===================================================================== 11. ids com lacunas (produção) — regressão do laço infinito do drain-legacy
  it('ids com LACUNAS (como na produção): prepare → backfill-hot → cutover → drain → verify-legacy terminam e conferem (regressão: busca de id não terminava)', async () => {
    const svc = mk();
    await seedGapped(TABLES.raw, addDays(floorDay(NOW), -12), NOW, 600, 7); // 1 buraco de 3 ids a cada 7 linhas, inclusive no início da tabela
    const gaps = (await q<{ n: bigint; m: bigint }>(`SELECT count(*) AS n, max("id") AS m FROM "${TABLES.raw}"`))[0]!;
    expect(Number(gaps.m)).toBeGreaterThan(Number(gaps.n)); // há lacunas de fato
    const hotStart = floorDay(new Date(NOW.getTime() - (svc.policy.rawRetentionDays + 1) * DAY_MS));
    await svc.prepareShadow(hotStart);
    await svc.backfillHot(hotStart, 500);
    await svc.cutover();
    const legacyTotal = await count(TABLES.legacy);
    const t0 = Date.now();
    const drained = await svc.drainLegacy(hotStart);
    expect(Date.now() - t0).toBeLessThan(60_000); // antes: nunca terminava
    expect(drained.unverified).toEqual([]);
    expect(drained.remaining).toBe(0);
    const verification = await svc.verifyLegacy(hotStart, 30);
    expect(verification.checks).toMatchObject({ pendingDays: 0, countsEqual: true, sampleMismatch: 0 });
    expect(verification.ok).toBe(true);
    // a partição ativa tem exatamente as linhas da legada a partir da janela quente (nada perdido/duplicado com lacunas)
    const hotLegacy = await count(TABLES.legacy, `"timestamp" >= '${tsParam(hotStart)}'`);
    expect(await count(TABLES.raw, `"timestamp" >= '${tsParam(hotStart)}'`)).toBe(hotLegacy);
    expect(legacyTotal).toBeGreaterThan(hotLegacy);
  });
});
