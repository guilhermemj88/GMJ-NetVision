import { describe, expect, it } from 'vitest';
import type { ChartSeriesResult } from '@gmj/shared';
import {
  buildComparisonPlotModel,
  buildPlotModel,
  CHART_COMPARE_COLOR,
  CHART_PREVIOUS_DASHES,
  mergeGaps,
  plotPointOriginalTime,
  summarizeAggregateAlignment,
  summarizeQuality,
} from './charts-series';
import { describeSeriesStatus, formatChartAxis, formatChartDuration, formatChartValue } from './charts-format';

const T0 = Date.parse('2026-12-13T00:00:00Z');
const MIN = 60_000;

function series(partial: Partial<ChartSeriesResult> & Pick<ChartSeriesResult, 'refId'>): ChartSeriesResult {
  return {
    metric: 'interface.traffic.rx_bps',
    status: 'OK',
    reason: null,
    message: null,
    unit: 'bps',
    reducer: 'avg',
    target: { kind: 'INTERFACE', id: 'if1', label: 'GE0/0/1', deviceId: 'd1', hostname: 'PE-1', site: 'VTA' },
    source: 'RAW',
    bucketSeconds: 300,
    resolutionSeconds: 360,
    points: [],
    gaps: [],
    coverage: { percent: 100, bucketsWithData: 0, bucketsExpected: 0 },
    current: null,
    skipped: [],
    notes: [],
    cached: false,
    ...partial,
  };
}

describe('buildPlotModel', () => {
  it('quebra a linha no início de cada lacuna declarada (null) e não inventa valores', () => {
    const result = series({
      refId: 'A',
      points: [[T0, 10], [T0 + 5 * MIN, 12], [T0 + 60 * MIN, 30]],
      gaps: [{ from: new Date(T0 + 10 * MIN).toISOString(), to: new Date(T0 + 60 * MIN).toISOString() }],
    });
    const model = buildPlotModel([{ result, legend: null, multi: false }]);
    expect(model.data[0]).toEqual([T0, T0 + 5 * MIN, T0 + 10 * MIN, T0 + 60 * MIN].map((t) => t / 1000));
    expect(model.data[1]).toEqual([10, 12, null, 30]);
    // Nenhum zero foi criado.
    expect(model.data[1]).not.toContain(0);
    expect(model.gaps).toEqual([{ fromMs: T0 + 10 * MIN, toMs: T0 + 60 * MIN }]);
  });

  it('instantes de outra série sem lacuna ficam undefined (linha contínua, cadências diferentes)', () => {
    const a = series({ refId: 'A', points: [[T0, 1], [T0 + 10 * MIN, 2]] });
    const b = series({ refId: 'B', points: [[T0 + 5 * MIN, 7]] });
    const model = buildPlotModel([
      { result: a, legend: 'RX {{target}}', multi: true },
      { result: b, legend: null, multi: true },
    ]);
    expect(model.data[1]).toEqual([1, undefined, 2]);
    expect(model.data[2]).toEqual([undefined, 7, undefined]);
    expect(model.series.map((item) => item.label)).toEqual(['RX GE0/0/1', 'Tráfego RX · GE0/0/1']);
    expect(model.series[0]!.color).not.toBe(model.series[1]!.color);
  });

  it('não plota séries indisponíveis, sem dados ou com erro', () => {
    const model = buildPlotModel([
      { result: series({ refId: 'A', status: 'UNAVAILABLE', reason: 'NO_INTERFACE_SPEED' }), legend: null, multi: false },
      { result: series({ refId: 'B', status: 'NO_DATA' }), legend: null, multi: false },
      { result: series({ refId: 'C', status: 'ERROR', reason: 'TIMEOUT' }), legend: null, multi: false },
    ]);
    expect(model.series).toEqual([]);
    expect(model.data).toEqual([[]]);
  });

  it('agrupa unidades para os eixos (no máximo duas por painel)', () => {
    const model = buildPlotModel([
      { result: series({ refId: 'A', points: [[T0, 1]] }), legend: null, multi: false },
      { result: series({ refId: 'B', unit: 'percent', metric: 'interface.utilization.rx_percent', points: [[T0, 50]] }), legend: null, multi: false },
    ]);
    expect(model.units).toEqual(['bps', 'percent']);
  });

  it('ignora lacunas malformadas e mescla sobrepostas', () => {
    const result = series({ refId: 'A', points: [[T0, 1]], gaps: [{ from: 'x', to: 'y' }, { from: new Date(T0 + MIN).toISOString(), to: new Date(T0).toISOString() }] });
    expect(buildPlotModel([{ result, legend: null, multi: false }]).gaps).toEqual([]);
    expect(mergeGaps([{ fromMs: 0, toMs: 10 }, { fromMs: 5, toMs: 20 }, { fromMs: 30, toMs: 40 }])).toEqual([
      { fromMs: 0, toMs: 20 },
      { fromMs: 30, toMs: 40 },
    ]);
  });
});

describe('comparação 24 h e estilos persistidos', () => {
  const SHIFT = 24 * 60 * MIN;

  it('desloca a série histórica 24 h, usa laranja pontilhado e mantém RX/TX distinguíveis', () => {
    const currentRx = series({ refId: 'RX', points: [[T0, 100], [T0 + 5 * MIN, 110]] });
    const currentTx = series({ refId: 'TX', metric: 'interface.traffic.tx_bps', points: [[T0, 50]] });
    const previousRx = series({ refId: 'RX', points: [[T0 - SHIFT, 90], [T0 + 5 * MIN - SHIFT, 95]], gaps: [{ from: new Date(T0 + 1 * MIN - SHIFT).toISOString(), to: new Date(T0 + 2 * MIN - SHIFT).toISOString() }] });
    const previousTx = series({ refId: 'TX', metric: 'interface.traffic.tx_bps', points: [[T0 - SHIFT, 40]] });
    const model = buildComparisonPlotModel(
      [
        { result: currentRx, legend: 'RX {{target}}', multi: true },
        { result: currentTx, legend: 'TX {{target}}', multi: true },
      ],
      [
        { result: previousRx, legend: 'RX {{target}}', multi: true },
        { result: previousTx, legend: 'TX {{target}}', multi: true },
      ],
      { shiftMs: SHIFT },
    );
    expect(model.series.map((item) => item.label)).toEqual([
      'RX GE0/0/1 · atual',
      'TX GE0/0/1 · atual',
      'RX GE0/0/1 · 24 h antes',
      'TX GE0/0/1 · 24 h antes',
    ]);
    expect(model.series.map((item) => item.comparison)).toEqual(['current', 'current', 'previous', 'previous']);
    const previous = model.series.filter((item) => item.comparison === 'previous');
    expect(previous.every((item) => item.color === CHART_COMPARE_COLOR)).toBe(true);
    expect(previous.every((item) => Boolean(item.dash) && item.dash!.length === 2)).toBe(true);
    expect(previous[0]!.dash).not.toEqual(previous[1]!.dash);
    expect(previous[0]!.dash).toEqual(CHART_PREVIOUS_DASHES[0]);
    expect(previous[1]!.dash).toEqual(CHART_PREVIOUS_DASHES[1]);
    // A amostra histórica é desenhada no instante atual correspondente, mas o horário original é recuperável.
    const shiftedIndex = model.data[0]!.indexOf(T0 / 1000);
    expect(shiftedIndex).toBeGreaterThanOrEqual(0);
    expect(model.data[3]![shiftedIndex]).toBe(90);
    expect(plotPointOriginalTime(model, previous[0]!, T0 / 1000)).toBe(T0 - SHIFT);
    // Lacuna histórica não vira zero nem se mistura com as lacunas atuais.
    expect(model.data[3]).not.toContain(0);
    expect(model.previousGaps?.some((gap) => gap.fromMs === T0 + 1 * MIN)).toBe(true);
  });

  it('marca pontos históricos alinhados pela retenção e não inventa amostras', () => {
    const aggregateBase = { operation: 'sum' as const, memberCount: 2, duplicateSourcesRemoved: 0, completeBuckets: 1, incompleteBuckets: 0, emptyBuckets: 0, noDataMembers: 0 };
    const current = series({ refId: 'S', points: [[T0, 10]], aggregate: { ...aggregateBase, heldBuckets: 0, alignedPoints: [] } });
    const previous = series({
      refId: 'S',
      points: [[T0 - SHIFT, 8]],
      aggregate: { ...aggregateBase, heldBuckets: 1, alignedPoints: [T0 - SHIFT] },
    });
    const model = buildComparisonPlotModel([{ result: current, legend: null, multi: false }], [{ result: previous, legend: null, multi: false }], { shiftMs: SHIFT });
    const previousMeta = model.series.find((item) => item.comparison === 'previous')!;
    expect(previousMeta.alignedPoints).toEqual([T0]);
    // Sem pontos históricos não há série histórica inventada; a atual mantém-se.
    const empty = buildComparisonPlotModel([{ result: current, legend: null, multi: false }], [{ result: { ...previous, points: [] }, legend: null, multi: false }], { shiftMs: SHIFT });
    expect(empty.series).toHaveLength(1);
    expect(empty.series[0]!.label).toContain('· atual');
  });

  it('aplica cores, legenda, estilo de linha, ocultação e limites/unidades persistidos', () => {
    const rx = series({ refId: 'RX', points: [[T0, 1e9]] });
    const tx = series({ refId: 'TX', metric: 'interface.traffic.tx_bps', points: [[T0, 2e9]] });
    const model = buildPlotModel(
      [
        { result: rx, legend: 'RX configurado', multi: false },
        { result: tx, legend: 'TX não usada', multi: false },
      ],
      {
        unit: 'Mbps',
        min: 0,
        max: 1000,
        decimals: 2,
        series: [{ refId: 'RX', color: '#38bdf8', legend: 'RX personalizado', lineStyle: 'dashed', lineWidth: 3 }],
      },
    );
    expect(model.series).toHaveLength(2);
    expect(model.series[0]).toMatchObject({ color: '#38bdf8', label: 'RX personalizado', dash: [6, 4], width: 3 });
    expect(model.displayUnit).toBe('Mbps');
    expect(model.decimals).toBe(2);
    expect(model.axisMin).toBe(0);
    expect(model.axisMax).toBe(1e9);

    const hidden = buildPlotModel([{ result: rx, legend: null, multi: false }, { result: tx, legend: null, multi: false }], {
      series: [{ refId: 'TX', hidden: true }],
    });
    expect(hidden.series.map((item) => item.refId)).toEqual(['RX']);
  });
});

describe('summarizeQuality', () => {
  it('usa a pior cobertura, a maior resolução e soma as lacunas', () => {
    const summary = summarizeQuality([
      series({ refId: 'A', coverage: { percent: 99, bucketsWithData: 1, bucketsExpected: 1 }, resolutionSeconds: 300, gaps: [{ from: 'a', to: 'b' }] }),
      series({ refId: 'B', coverage: { percent: 80.5, bucketsWithData: 1, bucketsExpected: 1 }, resolutionSeconds: 3600, source: 'HOURLY', gaps: [] }),
      series({ refId: 'C', status: 'UNAVAILABLE', reason: 'TARGET_NOT_FOUND' }),
    ]);
    expect(summary).toMatchObject({ coverage: 80.5, resolution: 3600, gaps: 1, sources: ['RAW', 'HOURLY'], plotted: 2, total: 3 });
  });
});

describe('formatação', () => {
  it('formata por unidade', () => {
    expect(formatChartValue(2_500_000_000, 'bps')).toBe('2,5 Gbps');
    expect(formatChartValue(950, 'bps')).toBe('950 bps');
    expect(formatChartValue(73.456, 'percent')).toBe('73,5%');
    expect(formatChartValue(-7.123, 'dBm')).toBe('-7,12 dBm');
    expect(formatChartValue(90_061, 'seconds')).toBe('1d 1h');
    expect(formatChartValue(950_312, 'prefixes')).toBe('950.312 prefixos');
    expect(formatChartValue(20_001, 'sessions')).toBe('20.001 sessões');
    expect(formatChartValue(null, 'bps')).toBe('—');
    expect(formatChartValue(Number.NaN, 'bps')).toBe('—');
    expect(formatChartAxis(950_000, 'prefixes')).toBe('950 k');
    expect(formatChartDuration(45)).toBe('45s');
  });

  it('descreve indisponibilidade sem confundir com "sem dados"', () => {
    expect(describeSeriesStatus({ status: 'OK', reason: null, message: null })).toBeNull();
    expect(describeSeriesStatus({ status: 'NO_DATA', reason: null, message: null })).toBe('Sem dados coletados no período.');
    expect(describeSeriesStatus({ status: 'UNAVAILABLE', reason: 'PPPOE_HISTORY_DISABLED', message: null })).toContain('desabilitado');
    expect(describeSeriesStatus({ status: 'ERROR', reason: 'TIMEOUT', message: null })).toContain('tempo limite');
  });
});

describe('summarizeAggregateAlignment', () => {
  it('separa cobertura medida de intervalos alinhados pela última amostra', () => {
    const aggregate = series({
      refId: 'agg_rx',
      coverage: { percent: 80, bucketsWithData: 8, bucketsExpected: 10 },
      aggregate: {
        operation: 'sum',
        memberCount: 3,
        duplicateSourcesRemoved: 0,
        completeBuckets: 8,
        incompleteBuckets: 1,
        emptyBuckets: 1,
        noDataMembers: 0,
        heldBuckets: 2,
      },
    });
    expect(summarizeAggregateAlignment([aggregate])).toEqual({
      measuredCoverage: 60,
      heldBuckets: 2,
      completeBuckets: 8,
      expectedBuckets: 10,
    });
    expect(summarizeAggregateAlignment([series({ refId: 'query' })])).toBeNull();
  });

  it('usa a pior cobertura medida e o maior alinhamento entre séries do painel', () => {
    const base = {
      operation: 'sum' as const,
      memberCount: 2,
      duplicateSourcesRemoved: 0,
      incompleteBuckets: 0,
      emptyBuckets: 0,
      noDataMembers: 0,
    };
    const rx = series({
      refId: 'agg_rx',
      coverage: { percent: 90, bucketsWithData: 9, bucketsExpected: 10 },
      aggregate: { ...base, completeBuckets: 9, heldBuckets: 1 },
    });
    const tx = series({
      refId: 'agg_tx',
      coverage: { percent: 100, bucketsWithData: 10, bucketsExpected: 10 },
      aggregate: { ...base, completeBuckets: 10, heldBuckets: 4 },
    });
    expect(summarizeAggregateAlignment([rx, tx])).toEqual({
      measuredCoverage: 60,
      heldBuckets: 4,
      completeBuckets: 10,
      expectedBuckets: 10,
    });
  });
});
