/**
 * Registro dos resultados de cada rodada de manutenção da retenção SNMP: uma linha JSON por execução (`runs.jsonl`, rotacionado por tamanho),
 * a última execução (`last-run.json`) e o último sucesso (`last-success.json`). Nunca grava URL/senha do banco.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type RunOutcome = 'ok' | 'attention' | 'disk_low' | 'failed' | 'skipped_locked' | 'interrupted';

/** Códigos de saída do CLI (o systemd usa para marcar a unidade). */
export const EXIT_CODES: Record<RunOutcome, number> = { ok: 0, failed: 1, skipped_locked: 3, attention: 4, disk_low: 75, interrupted: 143 };

export const MAX_RUNS_BYTES = 5 * 1024 * 1024;

export interface RunRecord {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  command: string;
  outcome: RunOutcome;
  exitCode: number;
  freeBytes: number | null;
  error?: string;
  report?: unknown;
}

/** Remove credenciais de URLs de conexão que possam aparecer em mensagens de erro. */
export function redact(text: string): string {
  return text.replace(/\b(postgres(?:ql)?:\/\/)[^\s"'`]+/gi, '$1***').replace(/(password|senha)\s*[=:]\s*[^\s,;"']+/gi, '$1=***');
}

const writeAtomic = (file: string, content: string) => {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, content, { mode: 0o640 });
  renameSync(tmp, file);
};

export function writeRunRecord(record: RunRecord, dirs: { reportDir?: string | undefined; stateDir?: string | undefined }, maxBytes = MAX_RUNS_BYTES): void {
  const line = redact(JSON.stringify(record));
  if (dirs.reportDir) {
    mkdirSync(dirs.reportDir, { recursive: true });
    const runs = path.join(dirs.reportDir, 'runs.jsonl');
    try {
      if (statSync(runs).size + line.length > maxBytes) renameSync(runs, `${runs}.1`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    appendFileSync(runs, `${line}\n`, { mode: 0o640 });
    writeAtomic(path.join(dirs.reportDir, 'last-run.json'), `${line}\n`);
  }
  if (dirs.stateDir && record.outcome === 'ok') {
    mkdirSync(dirs.stateDir, { recursive: true });
    writeAtomic(path.join(dirs.stateDir, 'last-success.json'), `${JSON.stringify({ finishedAt: record.finishedAt })}\n`);
  }
}

/** Instante do último sucesso registrado, ou `null` quando não há registro legível. */
export function readLastSuccess(stateDir: string): Date | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(stateDir, 'last-success.json'), 'utf8')) as { finishedAt?: unknown };
    const date = new Date(String(parsed.finishedAt));
    return Number.isFinite(date.getTime()) ? date : null;
  } catch {
    return null;
  }
}
