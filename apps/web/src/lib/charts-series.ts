/**
 * Converte resultados da F2 para o formato alinhado do uPlot SEM inventar dados:
 * - instantes em que uma série não tem ponto, mas que não estão em lacuna declarada pela API, ficam `undefined` (o uPlot liga
 *   a linha: é só cadência diferente entre séries);
 * - o primeiro instante de cada lacuna declarada vira `null` (o uPlot QUEBRA a linha). Nada é interpolado nem zerado.
 */
import {
  chartLegendText,
  chartMetricDefinition,
  type ChartDisplayUnit,
  type ChartPanelFieldConfig,
  type ChartPanelSeriesConfig,
  type ChartSeriesResult,
  type ChartUnit,
} from '@gmj/shared';
import { canonicalValue } from './charts-format';

export interface PlotSeriesMeta {
  refId: string;
  label: string;
  unit: ChartUnit;
  color: string;
  /** Tracejado uPlot ([traço, intervalo]); ausente = linha contínua. */
  dash?: number[];
  width?: number;
  comparison?: 'current' | 'previous';
  /** Deslocamento aplicado aos timestamps (ms); usado no tooltip para mostrar o horário original. */
  shiftMs?: number;
  /** Timestamps (ms, já no eixo atual) de amostras alinhadas por retenção temporal. */
  alignedPoints?: number[];
  /** RefId original do painel (para legenda/estilo). */
  sourceRefId?: string;
}

export interface PlotModel {
  /** [timestamps em segundos, ...valores por série]. */
  data: Array<Array<number | null | undefined>>;
  series: PlotSeriesMeta[];
  units: ChartUnit[];
  /** Lacunas (ms) das séries atuais, já mescladas, para sombreamento. */
  gaps: Array<{ fromMs: number; toMs: number }>;
  /** Lacunas (ms) das séries históricas deslocadas (não são lacunas da série atual). */
  previousGaps?: Array<{ fromMs: number; toMs: number }>;
  displayUnit?: ChartDisplayUnit;
  decimals?: number;
  /** Limites do eixo primário já na unidade canónica da métrica. */
  axisMin?: number;
  axisMax?: number;
}

export const CHART_PALETTE = ['#45b7d9', '#43c59e', '#d9a24b', '#b07ff0', '#e57f9b', '#7fb3f0', '#c7d36b', '#f0a36b'];
export const CHART_COMPARE_COLOR = '#f59e0b';
export const CHART_PREVIOUS_DASHES: readonly number[][] = [
  [2, 4],
  [6, 3],
  [8, 3],
  [4, 3],
  [3, 2],
  [1, 4],
];

export interface PlotInput {
  result: ChartSeriesResult;
  legend: string | null;
  multi: boolean;
  /** refId configurado no painel (para casar estilo quando a consulta foi expandida para A_1, A_2…). */
  sourceRefId?: string;
}

interface BuildEntry extends PlotInput {
  comparison: 'current' | 'previous';
  shiftMs: number;
  color: string;
  dash?: number[];
  width?: number;
  labelSuffix?: string;
  alignedPoints?: number[];
}

function styleFor(style: ChartPanelFieldConfig | undefined, input: PlotInput): ChartPanelSeriesConfig | undefined {
  const list = style?.series;
  if (!list || list.length === 0) return undefined;
  const exact = list.find((item) => item.refId === input.result.refId);
  if (exact) return exact;
  if (input.sourceRefId) return list.find((item) => item.refId === input.sourceRefId);
  return list.find((item) => item.refId === input.result.refId.replace(/_\d+$/, ''));
}

function lineDash(style: 'solid' | 'dashed' | 'dotted' | undefined): number[] | undefined {
  if (style === 'dashed') return [6, 4];
  if (style === 'dotted') return [2, 4];
  return undefined;
}

function buildModel(entries: readonly BuildEntry[], style?: ChartPanelFieldConfig): PlotModel {
  const plotted = entries.filter((entry) => entry.result.status === 'OK' && entry.result.points.length > 0);
  const stamps = new Set<number>();
  const gapStarts: Array<Set<number>> = [];
  const rawGaps: Array<{ fromMs: number; toMs: number }> = [];
  const rawPreviousGaps: Array<{ fromMs: number; toMs: number }> = [];

  for (const entry of plotted) {
    const { result, shiftMs, comparison } = entry;
    const starts = new Set<number>();
    for (const [t] of result.points) stamps.add(t + shiftMs);
    for (const gap of result.gaps) {
      const fromMs = Date.parse(gap.from);
      const toMs = Date.parse(gap.to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) continue;
      const shifted = { fromMs: fromMs + shiftMs, toMs: toMs + shiftMs };
      if (comparison === 'previous') rawPreviousGaps.push(shifted);
      else rawGaps.push(shifted);
      // Só lacunas ENTRE pontos precisam de quebra explícita; nas bordas simplesmente não há linha.
      stamps.add(shifted.fromMs);
      starts.add(shifted.fromMs);
    }
    for (const aligned of entry.alignedPoints ?? []) stamps.add(aligned + shiftMs);
    gapStarts.push(starts);
  }

  const timeline = [...stamps].sort((left, right) => left - right);
  const index = new Map(timeline.map((t, position) => [t, position]));
  const data: Array<Array<number | null | undefined>> = [timeline.map((t) => t / 1000)];
  const series: PlotSeriesMeta[] = [];
  const units: ChartUnit[] = [];

  plotted.forEach((entry, position) => {
    const { result, legend, multi, shiftMs, comparison } = entry;
    const values: Array<number | null | undefined> = new Array(timeline.length).fill(undefined);
    for (const [t, value] of result.points) values[index.get(t + shiftMs)!] = Number.isFinite(value) ? value : null;
    for (const start of gapStarts[position]!) {
      const slot = index.get(start)!;
      if (values[slot] === undefined) values[slot] = null;
    }
    data.push(values);
    const fallback = chartMetricDefinition(result.metric)?.label ?? result.metric;
    const baseLabel = chartLegendText(legend, fallback, result.target?.label ?? null, multi);
    const alignedPoints = (entry.alignedPoints ?? []).map((t) => t + shiftMs);
    series.push({
      refId: result.refId,
      label: `${baseLabel}${entry.labelSuffix ?? ''}`,
      unit: result.unit,
      color: entry.color,
      ...(entry.dash ? { dash: entry.dash } : {}),
      ...(entry.width !== undefined ? { width: entry.width } : {}),
      comparison,
      shiftMs,
      ...(alignedPoints.length ? { alignedPoints } : {}),
      sourceRefId: entry.sourceRefId ?? result.refId,
    });
    if (!units.includes(result.unit)) units.push(result.unit);
  });

  const displayUnit = style?.unit && style.unit !== 'auto' ? style.unit : undefined;
  let axisMin: number | undefined;
  let axisMax: number | undefined;
  const primaryUnit = units[0];
  if (primaryUnit && units.length === 1) {
    if (style?.min !== undefined) axisMin = canonicalValue(style.min, primaryUnit, displayUnit);
    if (style?.max !== undefined) axisMax = canonicalValue(style.max, primaryUnit, displayUnit);
  }
  return {
    data,
    series,
    units,
    gaps: mergeGaps(rawGaps),
    ...(rawPreviousGaps.length ? { previousGaps: mergeGaps(rawPreviousGaps) } : {}),
    ...(displayUnit ? { displayUnit } : {}),
    ...(style?.decimals !== undefined ? { decimals: style.decimals } : {}),
    ...(axisMin !== undefined ? { axisMin } : {}),
    ...(axisMax !== undefined ? { axisMax } : {}),
  };
}

export function buildPlotModel(inputs: readonly PlotInput[], style?: ChartPanelFieldConfig): PlotModel {
  const entries: BuildEntry[] = [];
  let colorIndex = 0;
  for (const input of inputs) {
    const seriesStyle = styleFor(style, input);
    if (seriesStyle?.hidden) continue;
    const dash = lineDash(seriesStyle?.lineStyle);
    entries.push({
      ...input,
      legend: seriesStyle?.legend ?? input.legend,
      comparison: 'current',
      shiftMs: 0,
      color: seriesStyle?.color ?? CHART_PALETTE[colorIndex % CHART_PALETTE.length]!,
      ...(dash ? { dash } : {}),
      ...(seriesStyle?.lineWidth !== undefined ? { width: seriesStyle.lineWidth } : {}),
      alignedPoints: input.result.aggregate?.alignedPoints ?? [],
    });
    colorIndex += 1;
  }
  return buildModel(entries, style);
}

/**
 * Modelo com comparação de exatamente 24 h antes: as séries históricas são deslocadas por `shiftMs`
 * no eixo temporal atual, em laranja pontilhado e com tracejados distintos para RX/TX. Nenhum ponto
 * é inventado: lacunas continuam lacunas e amostras alinhadas por retenção são marcadas.
 */
export function buildComparisonPlotModel(
  currentInputs: readonly PlotInput[],
  previousInputs: readonly PlotInput[],
  options: { shiftMs: number; style?: ChartPanelFieldConfig },
): PlotModel {
  const entries: BuildEntry[] = [];
  let colorIndex = 0;
  const previousVisible: Array<{ input: PlotInput; style: ReturnType<typeof styleFor> }> = [];
  for (const input of previousInputs) {
    const seriesStyle = styleFor(options.style, input);
    if (seriesStyle?.hidden) continue;
    previousVisible.push({ input, style: seriesStyle });
  }
  for (const input of currentInputs) {
    const seriesStyle = styleFor(options.style, input);
    if (seriesStyle?.hidden) continue;
    const dash = lineDash(seriesStyle?.lineStyle);
    entries.push({
      ...input,
      legend: seriesStyle?.legend ?? input.legend,
      comparison: 'current',
      shiftMs: 0,
      color: seriesStyle?.color ?? CHART_PALETTE[colorIndex % CHART_PALETTE.length]!,
      ...(dash ? { dash } : {}),
      ...(seriesStyle?.lineWidth !== undefined ? { width: seriesStyle.lineWidth } : {}),
      ...(previousVisible.length > 0 ? { labelSuffix: ' · atual' } : {}),
      alignedPoints: input.result.aggregate?.alignedPoints ?? [],
    });
    colorIndex += 1;
  }
  previousVisible.forEach(({ input, style: seriesStyle }, index) => {
    entries.push({
      ...input,
      legend: seriesStyle?.legend ?? input.legend,
      comparison: 'previous',
      shiftMs: options.shiftMs,
      color: CHART_COMPARE_COLOR,
      dash: CHART_PREVIOUS_DASHES[index % CHART_PREVIOUS_DASHES.length]!,
      width: seriesStyle?.lineWidth ?? 1.2,
      labelSuffix: ' · 24 h antes',
      alignedPoints: input.result.aggregate?.alignedPoints ?? [],
    });
  });
  return buildModel(entries, options.style);
}

export function plotPointOriginalTime(model: PlotModel, series: PlotSeriesMeta, plotTimestampSeconds: number): number {
  const shift = series.shiftMs ?? 0;
  return plotTimestampSeconds * 1000 - shift;
}

export function mergeGaps(gaps: ReadonlyArray<{ fromMs: number; toMs: number }>): Array<{ fromMs: number; toMs: number }> {
  const sorted = [...gaps].sort((left, right) => left.fromMs - right.fromMs);
  const merged: Array<{ fromMs: number; toMs: number }> = [];
  for (const gap of sorted) {
    const last = merged[merged.length - 1];
    if (last && gap.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, gap.toMs);
    else merged.push({ ...gap });
  }
  return merged;
}

/** Resumo de qualidade de um painel: pior cobertura, maior resolução, total de lacunas e origens. */
export function summarizeQuality(results: readonly ChartSeriesResult[]) {
  const ok = results.filter((result) => result.status === 'OK');
  const coverage = ok.length ? Math.min(...ok.map((result) => result.coverage?.percent ?? 0)) : null;
  const resolution = ok.reduce<number | null>((max, result) => (result.resolutionSeconds && (!max || result.resolutionSeconds > max) ? result.resolutionSeconds : max), null);
  const gaps = ok.reduce((total, result) => total + result.gaps.length, 0);
  const sources = [...new Set(ok.map((result) => result.source).filter((source): source is NonNullable<typeof source> => Boolean(source)))];
  const cached = ok.length > 0 && ok.every((result) => result.cached);
  return { coverage, resolution, gaps, sources, cached, plotted: ok.length, total: results.length };
}

export interface AggregateAlignmentSummary {
  /** Cobertura medida: somente intervalos com todos os membros amostrados no próprio intervalo. */
  measuredCoverage: number | null;
  /** Intervalos completos em que ao menos um membro usou a última amostra dentro da cadência. */
  heldBuckets: number;
  completeBuckets: number;
  expectedBuckets: number;
}

/**
 * Separa cobertura medida de pontos alinhados pela última amostra em painéis de
 * agregação. `coverage.percent` continua sendo a cobertura operacional (com
 * alinhamento); aqui a cobertura medida desconta os intervalos `heldBuckets`.
 */
export function summarizeAggregateAlignment(
  results: readonly ChartSeriesResult[],
): AggregateAlignmentSummary | null {
  const aggregates = results.filter(
    (result): result is ChartSeriesResult & { aggregate: NonNullable<ChartSeriesResult['aggregate']> } =>
      result.status === 'OK' && Boolean(result.aggregate) && Boolean(result.coverage),
  );
  if (aggregates.length === 0) return null;
  let measuredCoverage: number | null = null;
  let heldBuckets = 0;
  let completeBuckets = 0;
  let expectedBuckets = 0;
  for (const result of aggregates) {
    const aggregate = result.aggregate;
    const expected = result.coverage?.bucketsExpected ?? 0;
    const held = aggregate.heldBuckets ?? 0;
    const measured = Math.max(0, aggregate.completeBuckets - held);
    if (expected > 0) {
      const percent = Math.round((measured / expected) * 1000) / 10;
      measuredCoverage = measuredCoverage === null ? percent : Math.min(measuredCoverage, percent);
    }
    heldBuckets = Math.max(heldBuckets, held);
    completeBuckets = Math.max(completeBuckets, aggregate.completeBuckets);
    expectedBuckets = Math.max(expectedBuckets, expected);
  }
  return { measuredCoverage, heldBuckets, completeBuckets, expectedBuckets };
}
