/**
 * CLI da retenção SNMP (History + Trends). Roda no servidor, fora do processo da API: `node dist/snmp-retention-main.cjs <comando> [opções]`.
 *
 * SEGURANÇA: tudo que ESCREVE exige `--execute` (sem ele, mostra o plano e sai). Nunca imprime a URL do banco. Uma única conexão, `statement_timeout`/`lock_timeout`
 * definidos, trava consultiva (duas execuções simultâneas são impedidas), lotes com pausa, limite de WAL/s e parada retomável por falta de espaço livre.
 * O CLI NÃO apaga linhas (sem DELETE em massa): o descarte é DROP de partição/tabela inteira, só depois de o agregado correspondente ser persistido e verificado.
 */
import { statfsSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from './generated/prisma/index.js';
import { PrismaRetentionDb } from './infrastructure/metrics-retention/retention-db';
import { MetricRetentionService, RetentionError } from './infrastructure/metrics-retention/retention-service';
import { DAY_MS, floorDay } from './infrastructure/metrics-retention/retention-calendar';
import { applyRetentionMigration } from './infrastructure/metrics-retention/migration-apply';
import { DEFAULT_SPACE_OPTIONS, computeSpacePlan, formatSpacePlan, gatherSpaceInputs } from './infrastructure/metrics-retention/space-plan';

const READ_ONLY = new Set(['status', 'preflight', 'verify-legacy', 'help']);
const COMMANDS = ['status', 'preflight', 'migrate', 'prepare', 'backfill-hot', 'cutover', 'cutover-rollback', 'drain-legacy', 'verify-legacy', 'drop-legacy', 'maintain', 'help'];
const HELP = `uso: snmp-retention <comando> [--execute] [opções]
  status                       estado: tabelas, partições, livro-razão, agregados (somente leitura)
  preflight                    plano de espaço por fase (somente leitura): livre exigido x livre atual, piso operacional, WAL; rc 75 se insuficiente
  migrate                      cria as 2 tabelas novas (migration aditiva) e a registra em _prisma_migrations (checksum do Prisma); nada existente é tocado
  prepare                      cria a tabela-sombra particionada e as partições (DDL leve; não move dados)
  backfill-hot                 copia (não move) a janela quente para a sombra, em lotes (retomável)
  cutover                      troca as tabelas numa transação curta (lock ACCESS EXCLUSIVE de segundos)
  cutover-rollback             desfaz o cutover enquanto a tabela legada existir
  drain-legacy                 agrega a tabela legada dia a dia em InterfaceMetricHourly (retomável, idempotente)
  verify-legacy                verificação independente (contagem exata + amostras pelo índice) — somente leitura
  drop-legacy --confirm-rows N DROP da tabela legada (devolve o espaço de uma vez); exige verify ok e N exato
  maintain [--allow-drop]      rodada contínua: partições à frente, agregação, fechamento/verificação, descarte de partições expiradas
opções: --hot-days 8 --chunk-ids 100000 --max-days N --min-free-gb 5 (piso operacional) --max-wal-mb-s 8 --window-days 1 --other-growth-mb 300 --statement-timeout-s 1800 --batch-sleep-ms 200 --data-path /var/lib/postgresql`;

function opt(args: string[], name: string, fallback?: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}

export async function main(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const [command = 'help', ...args] = argv;
  if (!COMMANDS.includes(command) || command === 'help') {
    out(HELP);
    return command === 'help' ? 0 : 2;
  }
  const execute = args.includes('--execute');
  const url = process.env.DATABASE_URL;
  if (!url) {
    out('ERRO: DATABASE_URL ausente');
    return 2;
  }
  const dataPath = opt(args, 'data-path', '/var/lib/postgresql')!;
  const freeBytes = () => {
    try {
      const s = statfsSync(dataPath);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return null;
    }
  };
  const sep = url.includes('?') ? '&' : '?';
  const prisma = new PrismaClient({ datasources: { db: { url: `${url}${sep}connection_limit=1&pool_timeout=30` } } });
  const db = new PrismaRetentionDb(prisma as never);
  const svc = new MetricRetentionService(db, {
    freeBytes,
    minFreeBytes: Number(opt(args, 'min-free-gb', '5')) * 1024 ** 3,
    maxWalBytesPerSec: Number(opt(args, 'max-wal-mb-s', '8')) * 1024 ** 2,
    batchSleepMs: Number(opt(args, 'batch-sleep-ms', '200')),
    log: out,
  });
  try {
    await db.exec(`SET statement_timeout = '${Math.max(60, Number(opt(args, 'statement-timeout-s', '1800')))}s'`); // verify/drop fazem count(*) exato (varredura de ~16 GB)
    await db.exec(`SET lock_timeout = '10s'`);
    if (!READ_ONLY.has(command) && !execute) {
      out(`PLANO (nada foi alterado): "${command}" exige --execute. Rode "status" para ver o estado atual.`);
      return 0;
    }
    if (!(await svc.acquireLock())) {
      out('ERRO: outra execução da retenção está em andamento (trava consultiva)');
      return 3;
    }
    const hotDays = Number(opt(args, 'hot-days', String(svc.policy.rawRetentionDays + 1)));
    const hotStart = (await svc.hotStartDay()) ?? floorDay(new Date(Date.now() - hotDays * DAY_MS));
    switch (command) {
      case 'status':
        out(JSON.stringify(await svc.status(), null, 2));
        break;
      case 'preflight': {
        const inputs = await gatherSpaceInputs(db, svc, freeBytes());
        const plan = computeSpacePlan(inputs, {
          ...DEFAULT_SPACE_OPTIONS,
          floorBytes: Number(opt(args, 'min-free-gb', '5')) * 1024 ** 3,
          hotDays: hotDays,
          windowDays: Number(opt(args, 'window-days', String(DEFAULT_SPACE_OPTIONS.windowDays))),
          otherGrowthBytes: Number(opt(args, 'other-growth-mb', '300')) * 1024 ** 2,
        });
        for (const line of formatSpacePlan(plan)) out(line);
        return plan.verdict === 'OK' ? 0 : 75;
      }
      case 'migrate':
        out(JSON.stringify(await applyRetentionMigration(db, opt(args, 'migrations-dir') ?? path.resolve(__dirname, '..', 'prisma', 'migrations'), out), null, 2));
        break;
      case 'prepare':
        out(JSON.stringify(await svc.prepareShadow(floorDay(new Date(Date.now() - hotDays * DAY_MS))), null, 2));
        break;
      case 'backfill-hot':
        out(JSON.stringify(await svc.backfillHot(hotStart, Number(opt(args, 'chunk-ids', '100000'))), null, 2));
        break;
      case 'cutover':
        out(JSON.stringify(await svc.cutover(Number(opt(args, 'max-delta-rows', '200000'))), null, 2));
        break;
      case 'cutover-rollback':
        out(JSON.stringify(await svc.rollbackCutover(), null, 2));
        break;
      case 'drain-legacy':
        out(JSON.stringify(await svc.drainLegacy(hotStart, Number(opt(args, 'max-days', 'Infinity'))), null, 2));
        break;
      case 'verify-legacy':
        out(JSON.stringify(await svc.verifyLegacy(hotStart), null, 2));
        break;
      case 'drop-legacy': {
        const confirm = Number(opt(args, 'confirm-rows', 'NaN'));
        if (!Number.isFinite(confirm)) throw new RetentionError('CONFIRM_REQUIRED', 'informe --confirm-rows com a contagem EXATA mostrada por verify-legacy');
        out(JSON.stringify(await svc.dropLegacy(hotStart, confirm), null, 2));
        break;
      }
      case 'maintain':
        out(JSON.stringify(await svc.maintain({ allowDrop: args.includes('--allow-drop') }), null, 2));
        break;
    }
    return 0;
  } catch (error) {
    out(error instanceof RetentionError ? `PARADO [${error.code}]: ${error.message}` : `ERRO: ${(error as Error).message.split('\n').slice(-2).join(' ')}`);
    return error instanceof RetentionError && error.code === 'DISK_LOW' ? 75 : 1;
  } finally {
    await svc.releaseLock().catch(() => undefined);
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
