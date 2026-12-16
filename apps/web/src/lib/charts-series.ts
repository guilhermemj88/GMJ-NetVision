/**
 * Converte resultados da F2 para o formato alinhado do uPlot SEM inventar dados:
 * - instantes em que uma série não tem ponto, mas que não estão em lacuna declarada pela API, ficam `undefined` (o uPlot liga
 *   a linha: é só cadência diferente entre séries);
 * - o primeiro instante de cada lacuna declarada vira `null` (o uPlot QUEBRA a linha). Nada é interpolado nem zerado.
 */
import { chartLegendText, chartMetricDefinition, type ChartSeriesResult, type ChartUnit } from '@gmj/shared';

export interface PlotSeriesMeta {
  refId: string;
  label: string;
  unit: ChartUnit;
  color: string;
}

export interface PlotModel {
  /** [timestamps em segundos, ...valores por série]. */
  data: Array<Array<number | null | undefined>>;
  series: PlotSeriesMeta[];
  units: ChartUnit[];
  /** Lacunas (ms) de qualquer série plotada, já mescladas, para sombreamento. */
  gaps: Array<{ fromMs: number; toMs: number }>;
}

export const CHART_PALETTE = ['#45b7d9', '#43c59e', '#d9a24b', '#b07ff0', '#e57f9b', '#7fb3f0', '#c7d36b', '#f0a36b'];

export interface PlotInput {
  result: ChartSeriesResult;
  legend: string | null;
  multi: boolean;
}

export function buildPlotModel(inputs: readonly PlotInput[]): PlotModel {
  const plotted = inputs.filter((input) => input.result.status === 'OK' && input.result.points.length > 0);
  const stamps = new Set<number>();
  const gapStarts: Array<Set<number>> = [];
  const rawGaps: Array<{ fromMs: number; toMs: number }> = [];

  for (const { result } of plotted) {
    const starts = new Set<number>();
    for (const [t] of result.points) stamps.add(t);
    for (const gap of result.gaps) {
      const fromMs = Date.parse(gap.from);
      const toMs = Date.parse(gap.to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) continue;
      rawGaps.push({ fromMs, toMs });
      // Só lacunas ENTRE pontos precisam de quebra explícita; nas bordas simplesmente não há linha.
      stamps.add(fromMs);
      starts.add(fromMs);
    }
    gapStarts.push(starts);
  }

  const timeline = [...stamps].sort((left, right) => left - right);
  const index = new Map(timeline.map((t, position) => [t, position]));
  const data: Array<Array<number | null | undefined>> = [timeline.map((t) => t / 1000)];
  const series: PlotSeriesMeta[] = [];
  const units: ChartUnit[] = [];

  plotted.forEach(({ result, legend, multi }, position) => {
    const values: Array<number | null | undefined> = new Array(timeline.length).fill(undefined);
    for (const [t, value] of result.points) values[index.get(t)!] = Number.isFinite(value) ? value : null;
    for (const start of gapStarts[position]!) {
      const slot = index.get(start)!;
      if (values[slot] === undefined) values[slot] = null;
    }
    data.push(values);
    const fallback = chartMetricDefinition(result.metric)?.label ?? result.metric;
    series.push({
      refId: result.refId,
      label: chartLegendText(legend, fallback, result.target?.label ?? null, multi),
      unit: result.unit,
      color: CHART_PALETTE[position % CHART_PALETTE.length]!,
    });
    if (!units.includes(result.unit)) units.push(result.unit);
  });

  return { data, series, units, gaps: mergeGaps(rawGaps) };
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
