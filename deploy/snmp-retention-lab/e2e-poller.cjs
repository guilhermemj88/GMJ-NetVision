/* eslint-disable no-undef, @typescript-eslint/no-require-imports -- script CommonJS de laboratorio */
/**
 * Simulador de polling para o laboratório E2E da retenção. Usa o cliente Prisma GERADO DA API EM PRODUÇÃO (pacote 5a9a44e, extraído em /old): prova que
 * a API existente continua funcionando antes, durante e depois do cutover. Grava como o poller (createMany) e lê como a API (último sample por LATERAL,
 * janela de alarme e histórico de 24 h). Cada linha gravada leva outOctets = MARK para que a contagem final prove que nada foi perdido.
 * Saída: uma linha JSON por evento relevante (erros, lentidão) e um resumo no SIGTERM. Nunca imprime a URL do banco.
 */
const path = require('node:path');
const { PrismaClient } = require(path.join(process.env.OLD_API || '/old/apps/api', 'src/generated/prisma/index.js'));
const MARK = 424242n;
const RATE = Number(process.env.ROWS_PER_SEC || 40); // produção ≈ 6 linhas/s; aqui 6x
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
const stats = { writesOk: 0, writesFailed: 0, rowsWritten: 0, readsOk: 0, readsFailed: 0, maxWriteMs: 0, maxReadMs: 0, maxGapMs: 0, firstError: null, slowWrites: [] };
let lastOk = Date.now();
let seq = 0;
let ids = [];
const t0 = Date.now();
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

async function writeBatch() {
  const now = new Date();
  const rows = [];
  for (let i = 0; i < RATE; i++) {
    const interfaceId = ids[(seq * 7 + i * 13) % ids.length];
    seq++;
    rows.push({ interfaceId, timestamp: now, inOctets: BigInt(seq), outOctets: MARK, rxBps: 1000 + (seq % 500), txBps: 500 + (seq % 300), operStatus: 'UP' });
  }
  const s = Date.now();
  try {
    const r = await prisma.interfaceMetricSample.createMany({ data: rows });
    const ms = Date.now() - s;
    stats.writesOk++;
    stats.rowsWritten += r.count;
    stats.maxWriteMs = Math.max(stats.maxWriteMs, ms);
    stats.maxGapMs = Math.max(stats.maxGapMs, Date.now() - lastOk);
    lastOk = Date.now();
    if (ms > 1000) {
      stats.slowWrites.push(ms);
      log({ ev: 'write_slow', ms });
    }
  } catch (e) {
    stats.writesFailed++;
    stats.firstError ??= String(e.message).split('\n').slice(-2).join(' ');
    log({ ev: 'write_error', err: String(e.message).split('\n').slice(-2).join(' ') });
  }
}

async function readBatch() {
  const s = Date.now();
  try {
    const sample = ids.slice(0, 20);
    // último sample por interface (tráfego atual dos enlaces/mapas)
    await prisma.$queryRawUnsafe(
      `SELECT i."id", s."rxBps", s."txBps", s."timestamp" FROM "Interface" i LEFT JOIN LATERAL (SELECT "rxBps","txBps","timestamp" FROM "InterfaceMetricSample" WHERE "interfaceId" = i."id" ORDER BY "timestamp" DESC LIMIT 1) s ON TRUE WHERE i."id" = ANY($1::text[])`,
      sample,
    );
    // janela de alarme (30 min) e histórico de 24 h
    await prisma.interfaceMetricSample.findMany({ where: { interfaceId: { in: sample }, timestamp: { gte: new Date(Date.now() - 30 * 60_000) } }, orderBy: { timestamp: 'asc' }, take: 5000 });
    await prisma.interfaceMetricSample.findMany({ where: { interfaceId: sample[0], timestamp: { gte: new Date(Date.now() - 24 * 3600_000) } }, orderBy: { timestamp: 'asc' }, take: 5000 });
    const ms = Date.now() - s;
    stats.readsOk++;
    stats.maxReadMs = Math.max(stats.maxReadMs, ms);
  } catch (e) {
    stats.readsFailed++;
    stats.firstError ??= String(e.message).split('\n').slice(-2).join(' ');
    log({ ev: 'read_error', err: String(e.message).split('\n').slice(-2).join(' ') });
  }
}

async function main() {
  ids = (await prisma.interface.findMany({ select: { id: true }, take: 2545 })).map((r) => r.id);
  if (!ids.length) throw new Error('sem interfaces');
  log({ ev: 'start', interfaces: ids.length, rowsPerSec: RATE });
  let running = true;
  const stop = async () => {
    if (!running) return;
    running = false;
    clearInterval(w);
    clearInterval(r);
    await new Promise((res) => setTimeout(res, 1500));
    log({ ev: 'summary', seconds: Math.round((Date.now() - t0) / 1000), ...stats });
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const w = setInterval(() => void writeBatch(), 1000);
  const r = setInterval(() => void readBatch(), 1000);
}
main().catch((e) => {
  log({ ev: 'fatal', err: String(e.message).slice(0, 300) });
  process.exit(1);
});
