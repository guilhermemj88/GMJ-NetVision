import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { maintainOutcome } from '../../snmp-retention-main';
import { EXIT_CODES, readLastSuccess, redact, writeRunRecord, type RunRecord } from './run-report';
import type { MaintainReport } from './retention-service';

const record = (patch: Partial<RunRecord> = {}): RunRecord => ({
  startedAt: '2026-11-27T03:17:00.000Z', finishedAt: '2026-11-27T03:17:09.000Z', durationMs: 9000, command: 'maintain', outcome: 'ok', exitCode: 0, freeBytes: 1, ...patch,
});
const report = (patch: Partial<MaintainReport> = {}): MaintainReport => ({
  createdPartitions: [], liveHours: 4, closedDays: [], pendingDays: [], dropped: [], dropSkipped: [], dropEnabled: false, dropBlocked: null, diskLow: null, problems: [], ...patch,
});

describe('registro das rodadas de retenção', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'snmp-run-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const dirs = () => ({ reportDir: path.join(dir, 'log'), stateDir: path.join(dir, 'state') });
  const lines = (file = 'runs.jsonl') => readFileSync(path.join(dir, 'log', file), 'utf8').trim().split('\n');

  it('acrescenta uma linha por rodada e só atualiza o último sucesso quando o resultado é ok', () => {
    writeRunRecord(record({ outcome: 'attention', exitCode: 4 }), dirs());
    expect(readLastSuccess(path.join(dir, 'state'))).toBeNull();
    writeRunRecord(record(), dirs());
    writeRunRecord(record({ outcome: 'failed', exitCode: 1, finishedAt: '2026-11-27T05:00:00.000Z' }), dirs());
    expect(lines()).toHaveLength(3);
    expect(JSON.parse(readFileSync(path.join(dir, 'log', 'last-run.json'), 'utf8'))).toMatchObject({ outcome: 'failed' });
    expect(readLastSuccess(path.join(dir, 'state'))?.toISOString()).toBe('2026-11-27T03:17:09.000Z');
  });

  it('rotaciona o arquivo ao passar do tamanho máximo', () => {
    for (let i = 0; i < 4; i++) writeRunRecord(record(), dirs(), 300);
    expect(existsSync(path.join(dir, 'log', 'runs.jsonl.1'))).toBe(true);
    expect(lines()).toHaveLength(1);
  });

  it('sem diretórios não grava nada', () => {
    writeRunRecord(record(), {});
    expect(existsSync(path.join(dir, 'log'))).toBe(false);
  });

  it('nunca registra a URL nem a senha do banco', () => {
    const dirty = 'ERRO: postgresql://netvision:abc123@127.0.0.1:5432/netvision password=abc123';
    expect(redact(dirty)).not.toContain('abc123');
    writeRunRecord(record({ outcome: 'failed', exitCode: 1, error: dirty }), dirs());
    expect(lines()[0]).not.toContain('abc123');
    expect(() => JSON.parse(lines()[0]!)).not.toThrow();
  });

  it('classifica o resultado: pendência nunca sai como sucesso; espera por bloqueio não é pendência', () => {
    expect(maintainOutcome(report())).toBe('ok');
    expect(maintainOutcome(report({ pendingDays: ['2026-11-20'] }))).toBe('ok'); // limite por rodada
    expect(maintainOutcome(report({ problems: [{ step: 'close', message: 'x' }] }))).toBe('attention');
    expect(maintainOutcome(report({ dropBlocked: 'LEGACY_PRESENT' }))).toBe('attention');
    expect(maintainOutcome(report({ dropSkipped: [{ name: 'p', reason: 'dia não verificado no livro-razão' }] }))).toBe('attention');
    expect(maintainOutcome(report({ dropSkipped: [{ name: 'p', reason: 'bloqueio não obtido (nova tentativa na próxima rodada)' }] }))).toBe('ok');
    expect(maintainOutcome(report({ diskLow: 'cheio', problems: [{ step: 'close', message: 'x' }] }))).toBe('disk_low');
    expect(EXIT_CODES).toMatchObject({ ok: 0, failed: 1, skipped_locked: 3, attention: 4, disk_low: 75 });
  });
});
