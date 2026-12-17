import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SPACE_OPTIONS, computeRegime, computeSpacePlan, formatSpacePlan, type SpaceInputs } from './space-plan';
import { RETENTION_MIGRATION, splitStatements } from './migration-apply';

const GIB = 1024 ** 3;
// Produção medida em 25/11/2026 (somente leitura): 27,16 GB, 85,7 M linhas, ~544 mil linhas/dia, 101 dias, 2.625 interfaces, max_wal_size 1 GiB.
const PROD: SpaceInputs = { legacyTotalBytes: 27_159_879_680, legacyRows: 85_699_960, rowsPerDay: 544_290, historyDays: 101, interfaces: 2625, maxWalBytes: GIB, freeBytes: 5.57 * GIB };
const OPTS = { ...DEFAULT_SPACE_OPTIONS, floorBytes: 5 * GIB };

// Cenários medidos em 25/11 (somente leitura): livre 5,0 GiB; `lvextend -L +5G` (VG existente) rende ≈ +4,67 GiB; limpeza já mapeada ≈ 1,1 GiB.
const LV_PLUS_5G = 5.0 + 4.67;
const CLEANUP = 1.1;

describe('retenção de 7 dias: cenários de espaço com LV +5 GiB e limpeza', () => {
  it('política: 7 dias + folga ⇒ janela quente padrão de 8 dias; cópia quente ≈ 1,37 GiB; pico extra ≈ 4,7 GiB', () => {
    expect(DEFAULT_SPACE_OPTIONS.hotDays).toBe(8);
    const plan = computeSpacePlan(PROD, OPTS);
    expect(plan.components.hotCopyBytes / GIB).toBeGreaterThan(1.3);
    expect(plan.components.peakExtraBytes / GIB).toBeGreaterThan(4.6);
    expect(plan.components.peakExtraBytes / GIB).toBeLessThan(4.8);
  });

  it('só o LV +5 GiB NÃO basta (menor livre no pico < 5 GiB); LV +5 GiB + limpeza de 1,1 GiB basta, com ≈ 6 GiB no pico', () => {
    const onlyLv = computeSpacePlan({ ...PROD, freeBytes: LV_PLUS_5G * GIB }, OPTS);
    expect(onlyLv.verdict).toBe('INSUFICIENTE');
    expect((LV_PLUS_5G * GIB - onlyLv.components.peakExtraBytes) / GIB).toBeLessThan(5);
    const withCleanup = computeSpacePlan({ ...PROD, freeBytes: (LV_PLUS_5G + CLEANUP) * GIB }, OPTS);
    expect(withCleanup.verdict).toBe('OK');
    const minFree = (withCleanup.inputs.freeBytes! - withCleanup.components.peakExtraBytes) / GIB;
    expect(minFree).toBeGreaterThan(5.9);
    expect(minFree).toBeLessThan(6.3);
    // mesmo com janela curta e outras tabelas quietas, só o LV continua insuficiente (a limpeza é obrigatória)
    expect(computeSpacePlan({ ...PROD, freeBytes: LV_PLUS_5G * GIB }, { ...OPTS, windowDays: 0.25, otherGrowthBytes: 100 * 1024 ** 2 }).verdict).toBe('INSUFICIENTE');
  });
});

describe('regime permanente e agregados de 365 dias (projeção, sem descarte)', () => {
  it('365 dias de agregados custam ≈ 6 GiB (≈ 17,5 MiB/dia) e o regime total fica muito abaixo da tabela legada', () => {
    const r = computeRegime(PROD, { rawRetentionDays: 7, aggregateDays: 365, trendBytesPerRow: DEFAULT_SPACE_OPTIONS.trendBytesPerRow });
    expect(r.trendBytesPerDay / 1024 ** 2).toBeGreaterThan(17);
    expect(r.trendBytesPerDay / 1024 ** 2).toBeLessThan(19);
    expect(r.trendsBytes / GIB).toBeGreaterThan(6);
    expect(r.trendsBytes / GIB).toBeLessThan(6.8);
    expect(r.rawBytes / GIB).toBeLessThan(1.6);
    expect(r.savedBytes / GIB).toBeGreaterThan(16); // 25,3 GiB da legada − ≈ 8 GiB
  });
});

describe('plano de espaço da migração de retenção', () => {
  it('com os números de produção, 5,57 GiB livres NÃO bastam para respeitar o piso de 5 GiB', () => {
    const plan = computeSpacePlan(PROD, OPTS);
    expect(plan.verdict).toBe('INSUFICIENTE');
    expect(plan.components.hotCopyBytes / GIB).toBeGreaterThan(1.3);
    expect(plan.components.hotCopyBytes / GIB).toBeLessThan(1.8);
    expect(plan.components.trendsBytes / GIB).toBeLessThan(2.0); // cota superior de 101 dias
    expect(plan.requiredFreeToStartBytes / GIB).toBeGreaterThan(9);
    expect(plan.requiredFreeToStartBytes / GIB).toBeLessThan(11);
    expect(plan.shortfallBytes! / GIB).toBeGreaterThan(3);
  });

  it('a limpeza de 1,1 GiB isolada continua insuficiente; +5 GiB de volume basta', () => {
    expect(computeSpacePlan({ ...PROD, freeBytes: (5.57 + 1.1) * GIB }, OPTS).verdict).toBe('INSUFICIENTE');
    expect(computeSpacePlan({ ...PROD, freeBytes: (5.57 + 4.75) * GIB }, OPTS).verdict).toBe('OK');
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
