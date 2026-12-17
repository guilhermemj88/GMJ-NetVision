/**
 * Plano de espaço da migração de retenção (somente leitura). `computeSpacePlan` é PURO (testável sem banco): recebe medidas reais da tabela legada e do
 * volume e devolve, por fase, o espaço EXTRA no disco e o espaço livre exigido para INICIAR a fase sem romper o piso operacional.
 *
 * Premissas (todas medidas ou limitadas por construção):
 *  - copia quente: (hotDays + dia corrente) × linhas/dia × bytes/linha da tabela legada (dados + índices, mesma estrutura nas partições);
 *  - agregados: no máximo interfaces × 24 h × dias de histórico linhas (cota SUPERIOR: toda interface com amostra em toda hora) × bytes/linha do agregado;
 *  - WAL: limitado por max_wal_size (checkpoints solicitados reciclam); orçado inteiro, pois o pg_wal pode estar vazio agora e crescer até o teto;
 *  - crescimento natural durante a janela: tabela legada (linhas/dia × bytes/linha × dias de janela) + outras tabelas (margem fixa);
 *  - nada é recuperado antes do `drop-legacy` (a legada não é apagada, por decisão do responsável).
 */
import { num, type RetentionDb } from './retention-db';
import { DAY_MS, TABLES, quoteIdent } from './retention-calendar';
import type { MetricRetentionService } from './retention-service';

export interface SpaceInputs {
  legacyTotalBytes: number;
  legacyRows: number;
  rowsPerDay: number;
  historyDays: number;
  interfaces: number;
  maxWalBytes: number;
  freeBytes: number | null;
}

export interface SpaceOptions {
  floorBytes: number;
  hotDays: number;
  windowDays: number;
  trendBytesPerRow: number;
  otherGrowthBytes: number;
  marginPct: number;
  walFactor: number;
}

export const DEFAULT_SPACE_OPTIONS: Omit<SpaceOptions, 'floorBytes'> = {
  hotDays: 8,
  windowDays: 1,
  trendBytesPerRow: 300, // medido: 280 B/linha (dados + PK + índice por hora)
  otherGrowthBytes: 300 * 1024 ** 2,
  marginPct: 10,
  walFactor: 1.1,
};

export interface SpacePhase {
  phase: string;
  /** Espaço extra (bytes) que a fase acrescenta ao disco (positivo) ou devolve (negativo). */
  extraBytes: number;
  /** Livre exigido para INICIAR a fase e concluí-la e as seguintes até o pico, mantendo o piso. */
  requiredFreeToStartBytes: number;
  ok: boolean | null;
}

export interface SpacePlan {
  inputs: SpaceInputs;
  options: SpaceOptions;
  components: { hotCopyBytes: number; trendsBytes: number; walBytes: number; legacyGrowthBytes: number; otherGrowthBytes: number; peakExtraBytes: number };
  phases: SpacePhase[];
  /** Livre mínimo para iniciar a migração (fase backfill-hot) respeitando o piso e a margem. */
  requiredFreeToStartBytes: number;
  /** Quanto falta (bytes, > 0) ou sobra (< 0) em relação ao livre atual; `null` se o livre é desconhecido. */
  shortfallBytes: number | null;
  verdict: 'OK' | 'INSUFICIENTE' | 'DESCONHECIDO';
}

export function computeSpacePlan(inputs: SpaceInputs, options: SpaceOptions): SpacePlan {
  const bytesPerRow = inputs.legacyRows > 0 ? inputs.legacyTotalBytes / inputs.legacyRows : 320;
  const hotCopyBytes = Math.ceil((options.hotDays + 0.5) * inputs.rowsPerDay * bytesPerRow);
  const trendRows = inputs.interfaces * 24 * Math.max(inputs.historyDays, 1);
  const trendsBytes = Math.ceil(trendRows * options.trendBytesPerRow);
  const walBytes = Math.ceil(inputs.maxWalBytes * options.walFactor);
  const legacyGrowthBytes = Math.ceil(options.windowDays * inputs.rowsPerDay * bytesPerRow);
  const otherGrowthBytes = options.otherGrowthBytes;
  const margin = 1 + options.marginPct / 100;
  // fase → extra de disco (a WAL é cobrada na primeira fase que a gera; é um teto, não se soma de novo)
  const extras: Array<[string, number]> = [
    ['migrate', 0],
    ['prepare', 0],
    ['backfill-hot', hotCopyBytes + walBytes + legacyGrowthBytes + otherGrowthBytes],
    ['cutover', 0],
    ['drain-legacy', trendsBytes],
    ['verify-legacy', 0],
  ];
  const peakExtraBytes = extras.reduce((sum, [, extra]) => sum + extra, 0);
  const free = inputs.freeBytes;
  let remaining = peakExtraBytes;
  const phases: SpacePhase[] = extras.map(([phase, extra]) => {
    const required = Math.ceil(options.floorBytes + remaining * margin);
    remaining -= extra;
    return { phase, extraBytes: extra, requiredFreeToStartBytes: required, ok: free === null ? null : free >= required };
  });
  phases.push({ phase: 'drop-legacy', extraBytes: -inputs.legacyTotalBytes, requiredFreeToStartBytes: Math.ceil(options.floorBytes), ok: free === null ? null : free >= options.floorBytes });
  const requiredFreeToStartBytes = phases.find((p) => p.phase === 'backfill-hot')!.requiredFreeToStartBytes;
  return {
    inputs,
    options,
    components: { hotCopyBytes, trendsBytes, walBytes, legacyGrowthBytes, otherGrowthBytes, peakExtraBytes },
    phases,
    requiredFreeToStartBytes,
    shortfallBytes: free === null ? null : requiredFreeToStartBytes - free,
    verdict: free === null ? 'DESCONHECIDO' : free >= requiredFreeToStartBytes ? 'OK' : 'INSUFICIENTE',
  };
}

export interface RegimePlan {
  aggregateDays: number;
  rawBytes: number;
  trendsBytes: number;
  totalBytes: number;
  trendBytesPerDay: number;
  /** Quanto a base ocupa a menos do que a tabela legada atual (positivo = economia). */
  savedBytes: number;
}

/**
 * Regime permanente (cota SUPERIOR): amostras originais em partições diárias (retenção + folga de 24 h + dia corrente = rawDays + 2 dias, no máximo)
 * mais agregados horários de `aggregateDays` dias (interfaces × 24 h × dias × bytes/linha, supondo amostra em toda hora). Somente projeção: o descarte de
 * agregados antigos NÃO é implementado (exigiria autorização própria).
 */
export function computeRegime(inputs: SpaceInputs, options: { rawRetentionDays: number; aggregateDays: number; trendBytesPerRow: number }): RegimePlan {
  const bytesPerRow = inputs.legacyRows > 0 ? inputs.legacyTotalBytes / inputs.legacyRows : 320;
  const rawBytes = Math.ceil((options.rawRetentionDays + 2) * inputs.rowsPerDay * bytesPerRow);
  const trendBytesPerDay = Math.ceil(inputs.interfaces * 24 * options.trendBytesPerRow);
  const trendsBytes = trendBytesPerDay * options.aggregateDays;
  const totalBytes = rawBytes + trendsBytes;
  return { aggregateDays: options.aggregateDays, rawBytes, trendsBytes, totalBytes, trendBytesPerDay, savedBytes: inputs.legacyTotalBytes - totalBytes };
}

/** Coleta as medidas (somente leitura; sem varredura da tabela: ids monotônicos + estatísticas do catálogo). */
export async function gatherSpaceInputs(db: RetentionDb, svc: MetricRetentionService, freeBytes: number | null, now = new Date()): Promise<SpaceInputs> {
  const t = quoteIdent(TABLES.raw);
  const size = (await db.query<{ total: unknown; est: unknown }>(`SELECT pg_total_relation_size(to_regclass($1)) AS total, (SELECT reltuples FROM pg_class WHERE oid = to_regclass($1)) AS est`, [t]))[0];
  const bounds = (await db.query<{ lo: unknown; hi: unknown }>(`SELECT min("id") AS lo, max("id") AS hi FROM ${t}`))[0];
  const lo = num(bounds?.lo);
  const hi = num(bounds?.hi);
  const estimated = num(size?.est);
  const legacyRows = estimated > 0 ? estimated : hi - lo + 1;
  const since24h = await svc.firstIdAtOrAfter(TABLES.raw, new Date(now.getTime() - DAY_MS));
  const rowsPerDay = since24h === null ? Math.round(legacyRows / 30) : hi - since24h + 1;
  const oldest = (await db.query<{ ts: Date | null }>(`SELECT "timestamp" AS ts FROM ${t} WHERE "id" = $1::bigint`, [lo]))[0]?.ts;
  const historyDays = oldest ? Math.max(1, Math.ceil((now.getTime() - new Date(oldest).getTime()) / DAY_MS)) : 1;
  const interfaces = num((await db.query<{ n: unknown }>(`SELECT count(*) AS n FROM "Interface"`))[0]?.n);
  const maxWalBytes = num((await db.query<{ b: unknown }>(`SELECT pg_size_bytes(current_setting('max_wal_size')) AS b`))[0]?.b);
  return { legacyTotalBytes: num(size?.total), legacyRows, rowsPerDay, historyDays, interfaces, maxWalBytes, freeBytes };
}

const gib = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;

export function formatSpacePlan(plan: SpacePlan): string[] {
  const c = plan.components;
  const lines = [
    `tabela legada: ${gib(plan.inputs.legacyTotalBytes)} (${Math.round(plan.inputs.legacyRows / 1e6)} M linhas), ${Math.round(plan.inputs.rowsPerDay / 1000)} mil linhas/dia, ${plan.inputs.historyDays} dias de histórico, ${plan.inputs.interfaces} interfaces`,
    `extra no pico: cópia quente ${gib(c.hotCopyBytes)} + agregados (cota superior) ${gib(c.trendsBytes)} + WAL (teto) ${gib(c.walBytes)} + crescimento da legada ${gib(c.legacyGrowthBytes)} + outras tabelas ${gib(c.otherGrowthBytes)} = ${gib(c.peakExtraBytes)}`,
    `livre atual: ${plan.inputs.freeBytes === null ? 'desconhecido' : gib(plan.inputs.freeBytes)}; piso operacional: ${gib(plan.options.floorBytes)}; margem ${plan.options.marginPct}%`,
  ];
  for (const p of plan.phases) lines.push(`  ${p.phase.padEnd(14)} ${p.extraBytes >= 0 ? '+' : '-'}${gib(Math.abs(p.extraBytes)).padStart(10)}   livre exigido para iniciar: ${gib(p.requiredFreeToStartBytes).padStart(10)}   ${p.ok === null ? '?' : p.ok ? 'OK' : 'FALTA'}`);
  const r = computeRegime(plan.inputs, { rawRetentionDays: 7, aggregateDays: 365, trendBytesPerRow: plan.options.trendBytesPerRow });
  lines.push(`regime com agregados de ${r.aggregateDays} d (cota superior): bruto ${gib(r.rawBytes)} + agregados ${gib(r.trendsBytes)} (${(r.trendBytesPerDay / 1024 ** 2).toFixed(1)} MiB/dia) = ${gib(r.totalBytes)}; economia sobre a legada ${gib(r.savedBytes)}`);
  lines.push(`veredito: ${plan.verdict}${plan.shortfallBytes !== null && plan.shortfallBytes > 0 ? ` — faltam ${gib(plan.shortfallBytes)} para iniciar` : ''}`);
  return lines;
}
