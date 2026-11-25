import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SPACE_OPTIONS, computeSpacePlan, formatSpacePlan, type SpaceInputs } from './space-plan';
import { RETENTION_MIGRATION, splitStatements } from './migration-apply';

const GIB = 1024 ** 3;
// Produção medida em 25/11/2026 (somente leitura): 27,16 GB, 85,7 M linhas, ~544 mil linhas/dia, 101 dias, 2.625 interfaces, max_wal_size 1 GiB.
const PROD: SpaceInputs = { legacyTotalBytes: 27_159_879_680, legacyRows: 85_699_960, rowsPerDay: 544_290, historyDays: 101, interfaces: 2625, maxWalBytes: GIB, freeBytes: 5.57 * GIB };
const OPTS = { ...DEFAULT_SPACE_OPTIONS, floorBytes: 5 * GIB };

describe('plano de espaço da migração de retenção', () => {
  it('com os números de produção, 5,57 GiB livres NÃO bastam para respeitar o piso de 5 GiB', () => {
    const plan = computeSpacePlan(PROD, OPTS);
    expect(plan.verdict).toBe('INSUFICIENTE');
    expect(plan.components.hotCopyBytes / GIB).toBeGreaterThan(0.9); // 5 dias + 1 de folga (era 8,5 dias = 1,4 GiB)
    expect(plan.components.hotCopyBytes / GIB).toBeLessThan(1.2);
    expect(plan.components.trendsBytes / GIB).toBeLessThan(2.0); // cota superior de 101 dias
    expect(plan.requiredFreeToStartBytes / GIB).toBeGreaterThan(9.5);
    expect(plan.requiredFreeToStartBytes / GIB).toBeLessThan(10.2);
    expect(plan.shortfallBytes! / GIB).toBeGreaterThan(4);
  });

  it('a limpeza de 1,1 GiB isolada continua insuficiente; +5 GiB de volume basta', () => {
    expect(computeSpacePlan({ ...PROD, freeBytes: (5.57 + 1.1) * GIB }, OPTS).verdict).toBe('INSUFICIENTE');
    expect(computeSpacePlan({ ...PROD, freeBytes: (5.57 + 4.75) * GIB }, OPTS).verdict).toBe('OK');
    // só o LV +5 GiB (VG existente), medido: livre 5,0 + 4,67 = 9,67 — apertado no cenário conservador, folgado com janela curta
    expect(computeSpacePlan({ ...PROD, freeBytes: 9.67 * GIB }, { ...OPTS, windowDays: 0.25, otherGrowthBytes: 100 * 1024 ** 2 }).verdict).toBe('OK');
  });

  it('o livre exigido diminui fase a fase e o descarte da legada devolve espaço', () => {
    const plan = computeSpacePlan(PROD, OPTS);
    const byPhase = Object.fromEntries(plan.phases.map((p) => [p.phase, p]));
    expect(byPhase['backfill-hot']!.requiredFreeToStartBytes).toBeGreaterThan(byPhase['drain-legacy']!.requiredFreeToStartBytes);
    expect(byPhase['drain-legacy']!.requiredFreeToStartBytes).toBeGreaterThan(byPhase['verify-legacy']!.requiredFreeToStartBytes);
    expect(byPhase['verify-legacy']!.requiredFreeToStartBytes).toBe(5 * GIB);
    expect(byPhase['drop-legacy']!.extraBytes).toBeLessThan(-25 * GIB);
  });

  it('livre desconhecido não inventa veredito', () => {
    expect(computeSpacePlan({ ...PROD, freeBytes: null }, OPTS).verdict).toBe('DESCONHECIDO');
    expect(formatSpacePlan(computeSpacePlan(PROD, OPTS)).join('\n')).toContain('veredito: INSUFICIENTE');
  });
});

describe('migration aditiva da retenção', () => {
  const sql = readFileSync(path.resolve(__dirname, '../../../prisma/migrations', RETENTION_MIGRATION, 'migration.sql'), 'utf8');

  it('divide em instruções DDL e só cria tabelas/índices/FK novos (nenhum DML, DROP ou ALTER em tabela existente)', () => {
    const statements = splitStatements(sql);
    expect(statements).toHaveLength(4);
    expect(statements.map((s) => s.split(/\s+/).slice(0, 2).join(' '))).toEqual(['CREATE TABLE', 'CREATE TABLE', 'CREATE INDEX', 'ALTER TABLE']);
    expect(statements.join('\n').replace(/ON (DELETE|UPDATE) CASCADE/g, '')).not.toMatch(/\b(DROP|DELETE|UPDATE|INSERT|TRUNCATE)\b/i);
    const alter = statements[3]!;
    expect(alter).toContain('"InterfaceMetricHourly"'); // a única ALTER é na tabela NOVA
  });
});
