/**
 * CLI da retenção SNMP (History + Trends). Roda no servidor, fora do processo da API: `node dist/snmp-retention-main.cjs <comando> [opções]`.
 *
 * SEGURANÇA: tudo que ESCREVE exige `--execute` (sem ele, mostra o plano e sai). Nunca imprime a URL do banco. Uma única conexão, `statement_timeout`/`lock_timeout`
 * definidos, trava consultiva (duas execuções simultâneas são impedidas), lotes com pausa, limite de WAL/s e parada retomável por falta de espaço livre.
 * O CLI NÃO apaga linhas (sem DELETE em massa): o descarte é DROP de partição/tabela inteira, só depois de o agregado correspondente ser persistido e verificado.
 *
 * Códigos de saída: 0 ok · 1 falha · 2 uso · 3 outra execução em andamento · 4 rodada concluída com pendências (atenção) · 75 falta de espaço.
 */
import { statfsSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from './generated/prisma/index.js';
import { PrismaRetentionDb } from './infrastructure/metrics-retention/retention-db';
import { MetricRetentionService, RetentionError, type MaintainReport, type RetentionHealthCheck } from './infrastructure/metrics-retention/retention-service';
import { DAY_MS, HOUR_MS, floorDay } from './infrastructure/metrics-retention/retention-calendar';
import { applyRetentionMigration } from './infrastructure/metrics-retention/migration-apply';
import { DEFAULT_SPACE_OPTIONS, computeSpacePlan, formatSpacePlan, gatherSpaceInputs } from './infrastructure/metrics-retention/space-plan';
import { EXIT_CODES, readLastSuccess, redact, writeRunRecord, type RunOutcome } from './infrastructure/metrics-retention/run-report';

const COMMANDS = ['status', 'preflight', 'plan', 'health', 'migrate', 'prepare', 'backfill-hot', 'cutover', 'cutover-rollback', 'drain-legacy', 'verify-legacy', 'drop-legacy', 'maintain', 'help'];
const READ_ONLY = new Set(['status', 'preflight', 'plan', 'health', 'verify-legacy', 'help']);
/** Consultas curtas que podem rodar enquanto a manutenção está em andamento. */
const WITHOUT_LOCK = new Set(['status', 'preflight', 'plan', 'health']);
const HELP = `uso: snmp-retention <comando> [--execute] [opções]
  status                       estado: tabelas, partições, livro-razão, agregados (somente leitura)
  preflight                    plano de espaço por fase (somente leitura): livre exigido x livre atual, piso operacional, WAL; rc 75 se insuficiente
  plan                         o que a próxima rodada de "maintain" faria: partições, dias a fechar, partições expiradas (somente leitura)
  health                       verificações da retenção (somente leitura); rc 4 se alguma reprovar. Com --state-dir confere a idade do último sucesso
  migrate                      cria as 2 tabelas novas (migration aditiva) e a registra em _prisma_migrations (checksum do Prisma); nada existente é tocado
  prepare                      cria a tabela-sombra particionada e as partições (DDL leve; não move dados)
  backfill-hot                 copia (não move) a janela quente para a sombra, em lotes (retomável)
  cutover                      troca as tabelas numa transação curta (lock ACCESS EXCLUSIVE de segundos)
  cutover-rollback             desfaz o cutover enquanto a tabela legada existir
  drain-legacy                 agrega a tabela legada dia a dia em InterfaceMetricHourly (retomável, idempotente)
  verify-legacy                verificação independente (contagem exata + amostras pelo índice) — somente leitura
  drop-legacy --confirm-rows N DROP da tabela legada (devolve o espaço de uma vez); exige verify ok e N exato
  maintain [--allow-drop]      rodada contínua: partições à frente, agregação, fechamento/verificação, descarte de partições expiradas
opções: --hot-days 8 --chunk-ids 100000 --max-days N --min-free-gb 5 (piso operacional) --max-wal-mb-s 8 --window-days 1 --other-growth-mb 300 --statement-timeout-s 1800 --batch-sleep-ms 200 --data-path /var/lib/postgresql
        --report-dir DIR --state-dir DIR (registro de resultados de "maintain") --max-success-age-h 3 (saúde)`;

function opt(args: string[], name: string, fallback?: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}

/** Resultado de uma rodada concluída: o que exige atenção do operador nunca sai como sucesso. */
export function maintainOutcome(report: MaintainReport): RunOutcome {
  if (report.diskLow) return 'disk_low';
  const skipped = report.dropSkipped.filter((s) => !s.reason.startsWith('bloqueio não obtido'));
  return report.problems.length > 0 || report.dropBlocked !== null || skipped.length > 0 ? 'attention' : 'ok';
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
  const minFreeBytes = Number(opt(args, 'min-free-gb', '5')) * 1024 ** 3;
  const reportDir = opt(args, 'report-dir');
  const stateDir = opt(args, 'state-dir');

  // Só a rodada de manutenção executada de verdade é registrada (é a que o timer dispara).
  const recording = command === 'maintain' && execute;
  const startedAt = new Date();
  let recorded = false;
  const record = (outcome: RunOutcome, extra: { error?: string; report?: unknown } = {}): number => {
    const exitCode = EXIT_CODES[outcome];
    if (recording && !recorded) {
      recorded = true;
      const finishedAt = new Date();
      try {
        writeRunRecord(
          { startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), durationMs: finishedAt.getTime() - startedAt.getTime(), command, outcome, exitCode, freeBytes: freeBytes(), ...extra },
          { reportDir, stateDir },
        );
      } catch (error) {
        out(`AVISO: não foi possível registrar o resultado: ${redact((error as Error).message)}`);
        return exitCode === 0 ? EXIT_CODES.attention : exitCode;
      }
    }
    return exitCode;
  };
  const onSignal = (signal: NodeJS.Signals) => {
    out(`PARADO: sinal ${signal} recebido; a rodada é retomável`);
    process.exit(record('interrupted', { error: signal }));
  };

  const sep = url.includes('?') ? '&' : '?';
  const prisma = new PrismaClient({ datasources: { db: { url: `${url}${sep}connection_limit=1&pool_timeout=30` } } });
  const db = new PrismaRetentionDb(prisma as never);
  const svc = new MetricRetentionService(db, {
    freeBytes,
    minFreeBytes,
    maxWalBytesPerSec: Number(opt(args, 'max-wal-mb-s', '8')) * 1024 ** 2,
    batchSleepMs: Number(opt(args, 'batch-sleep-ms', '200')),
    log: out,
  });
  let locked = false;
  if (recording) {
    process.once('SIGTERM', onSignal);
    process.once('SIGINT', onSignal);
  }
  try {
    await db.exec(`SET statement_timeout = '${Math.max(60, Number(opt(args, 'statement-timeout-s', '1800')))}s'`); // verify/drop fazem count(*) exato (varredura de ~16 GB)
    await db.exec(`SET lock_timeout = '10s'`);
    // Se este processo morrer, o servidor percebe e encerra a consulta em andamento (libera a trava consultiva para a próxima rodada).
    await db.exec(`SET client_connection_check_interval = '10s'`).catch(() => undefined);
    if (!READ_ONLY.has(command) && !execute) {
      out(`PLANO (nada foi alterado): "${command}" exige --execute. Rode "status" para ver o estado atual${command === 'maintain' ? ' e "plan" para ver o que a rodada faria' : ''}.`);
      return 0;
    }
    if (!WITHOUT_LOCK.has(command)) {
      locked = await svc.acquireLock();
      if (!locked) {
        out('ERRO: outra execução da retenção está em andamento (trava consultiva)');
        record('skipped_locked');
        return EXIT_CODES.skipped_locked;
      }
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
          floorBytes: minFreeBytes,
          hotDays: hotDays,
          windowDays: Number(opt(args, 'window-days', String(DEFAULT_SPACE_OPTIONS.windowDays))),
          otherGrowthBytes: Number(opt(args, 'other-growth-mb', '300')) * 1024 ** 2,
        });
        for (const line of formatSpacePlan(plan)) out(line);
        return plan.verdict === 'OK' ? 0 : 75;
      }
      case 'plan':
        out(JSON.stringify(await svc.plan(), null, 2));
        break;
      case 'health': {
        const checks: RetentionHealthCheck[] = await svc.health();
        const free = freeBytes();
        checks.push({ name: 'espaco_livre', ok: free !== null && free >= minFreeBytes, detail: free === null ? 'desconhecido' : `${Math.round(free / 1048576)} MiB (piso ${Math.round(minFreeBytes / 1048576)} MiB)` });
        if (stateDir) {
          const maxAge = Number(opt(args, 'max-success-age-h', '3'));
          const last = readLastSuccess(stateDir);
          const ageH = last ? (Date.now() - last.getTime()) / HOUR_MS : null;
          checks.push({ name: 'ultimo_sucesso', ok: ageH !== null && ageH <= maxAge, detail: ageH === null ? 'nenhum registro' : `há ${ageH.toFixed(1)} h (máximo ${maxAge} h)` });
        }
        const ok = checks.every((c) => c.ok);
        out(JSON.stringify({ ok, checks }, null, 2));
        return ok ? 0 : EXIT_CODES.attention;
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
      case 'maintain': {
        const maxDays = opt(args, 'max-days');
        const report = await svc.maintain({ allowDrop: args.includes('--allow-drop'), ...(maxDays === undefined ? {} : { maxCloseDays: Number(maxDays) }) });
        const outcome = maintainOutcome(report);
        out(JSON.stringify({ outcome, ...report }, null, 2));
        return record(outcome, { report });
      }
    }
    return 0;
  } catch (error) {
    const message = redact(error instanceof RetentionError ? `PARADO [${error.code}]: ${error.message}` : `ERRO: ${(error as Error).message.split('\n').slice(-2).join(' ')}`);
    out(message);
    const outcome: RunOutcome = error instanceof RetentionError && error.code === 'DISK_LOW' ? 'disk_low' : 'failed';
    record(outcome, { error: message });
    return EXIT_CODES[outcome];
  } finally {
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
    if (locked) await svc.releaseLock().catch(() => undefined);
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main(process.argv.slice(2)).then((code) => process.exit(code));
}
