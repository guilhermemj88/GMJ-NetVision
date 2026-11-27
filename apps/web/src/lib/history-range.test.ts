import { describe, expect, it } from 'vitest';
import type { InterfaceHistoryRange, MetricPoint } from '@gmj/shared';
import {
  axisLabel,
  bucketDescription,
  buildRangeSeries,
  dataGaps,
  formatDuration,
  fromLocalInputValue,
  partialBuckets,
  rangeCoverage,
  rangeNotices,
  timeTicks,
  toLocalInputValue,
  toStepRows,
} from './history-range';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-09-01T00:00:00.000Z');
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();

const point = (hours: number, hoursWithData = 2, rx = 1_000_000_000): MetricPoint => ({
  timestamp: at(hours),
  rxBps: rx,
  txBps: rx / 2,
  rxBpsMin: rx / 4,
  rxBpsMax: rx * 2,
  txBpsMin: rx / 8,
  txBpsMax: rx,
  sampleCount: hoursWithData * 9,
  hoursWithData,
  rxErrors: 3,
  txErrors: 0,
  rxDiscards: 0,
  txDiscards: 5,
});

/** 20 h em intervalos de 2 h (10 intervalos). */
const range = (points: MetricPoint[], overrides: Partial<InterfaceHistoryRange> = {}): InterfaceHistoryRange => ({
  source: 'HOURLY',
  bucketSeconds: 7200,
  from: at(0),
  to: at(20),
  requestedFrom: at(0),
  requestedTo: at(20),
  availableFrom: at(0),
  skipped: [],
  points,
  ...overrides,
});

describe('grade do histórico por intervalo', () => {
  const data = buildRangeSeries(range([point(0), point(2), point(8), point(18, 1)]));

  it('cria TODOS os intervalos do período; sem dado fica nulo (nunca zero nem valor vizinho)', () => {
    expect(data).toHaveLength(10);
    expect(data.map((d) => d.gap)).toEqual([false, false, true, true, false, true, true, true, true, false]);
    const hole = data[2]!;
    expect([hole.rxGbps, hole.txGbps, hole.rxMaxGbps, hole.rxMinGbps, hole.rxErrors, hole.txDiscards, hole.point]).toEqual([null, null, null, null, null, null, null]);
    expect(data[0]).toMatchObject({ rxGbps: 1, txGbps: 0.5, rxMinGbps: 0.25, rxMaxGbps: 2, rxErrors: 3, txDiscards: 5, until: at(2) });
  });

  it('cada intervalo é um degrau na própria largura; um ponto nulo interrompe a linha em cada intervalo sem dado', () => {
    const rows = toStepRows(data);
    expect(rows.slice(0, 4).map((r) => [(r.x - T0) / HOUR < 0, r.rxGbps])).toEqual([[false, 1], [false, 1], [false, 1], [false, 1]]);
    expect(rows[0]!.x).toBe(T0);
    expect(rows[1]!.x).toBe(T0 + 2 * HOUR - 1);
    // intervalos 3 e 4 sem dado: um ponto nulo no meio de cada um
    expect(rows.slice(4, 6).map((r) => [r.x, r.rxGbps])).toEqual([[T0 + 5 * HOUR, null], [T0 + 7 * HOUR, null]]);
    expect(rows).toHaveLength(4 * 2 + 6);
    expect(rows.every((row, i) => i === 0 || row.x > rows[i - 1]!.x)).toBe(true);
  });

  it('lista os trechos sem dados, do maior para o menor', () => {
    expect(dataGaps(data)).toEqual([
      { from: Date.parse(at(10)), to: Date.parse(at(18)) },
      { from: Date.parse(at(4)), to: Date.parse(at(8)) },
    ]);
  });

  it('o que é anterior ao primeiro dado não conta como falha de coleta', () => {
    const partial = buildRangeSeries(range([point(8), point(10), point(12), point(14), point(16), point(18)], { availableFrom: at(8) }));
    expect(partial.filter((d) => d.beforeHistory)).toHaveLength(4);
    expect(dataGaps(partial)).toEqual([]);
  });

  it('o último intervalo termina no fim do período', () => {
    const cut = buildRangeSeries(range([point(0)], { to: at(3) }));
    expect(cut.map((d) => d.until)).toEqual([at(2), at(3)]);
  });

  it('aponta intervalos com horas faltando (a falta menor que o agrupamento não fica escondida)', () => {
    expect(data.map((d) => d.expectedHours)).toEqual(Array(10).fill(2));
    expect(partialBuckets(data)).toBe(1); // só o último tem 1 de 2 h
    // o começo do histórico no meio de um intervalo não é falta
    const starting = buildRangeSeries(range([point(0, 1)], { availableFrom: at(1), to: at(2) }));
    expect(starting[0]!.expectedHours).toBe(1);
    expect(partialBuckets(starting)).toBe(0);
  });

  it('resposta incoerente não quebra o gráfico', () => {
    expect(buildRangeSeries(range([], { to: at(0) }))).toEqual([]);
    expect(buildRangeSeries(range([], { from: 'x' }))).toEqual([]);
  });
});

describe('cobertura e avisos', () => {
  it('cobertura conta horas com dado dentro do histórico disponível e só chega a 100% sem falta', () => {
    expect(rangeCoverage(range([point(0), point(2)]))).toEqual({ hoursWithData: 4, expectedHours: 20, percent: 20 });
    expect(rangeCoverage(range([point(10, 10)], { availableFrom: at(10) }))).toEqual({ hoursWithData: 10, expectedHours: 10, percent: 100 });
    expect(rangeCoverage(range([point(0, 199)], { to: at(200), requestedTo: at(200) }))!.percent).toBe(99);
    expect(rangeCoverage(range([], { availableFrom: null }))).toBeNull();
    expect(rangeCoverage(range([], { source: 'RAW' }))).toBeNull();
  });

  it('período dentro do histórico não gera aviso', () => {
    expect(rangeNotices(range([point(0)]))).toEqual([]);
    expect(rangeNotices(range([point(0)], { availableFrom: at(0.5) }))).toEqual([]);
  });

  it('avisa interface sem histórico, período anterior ao histórico, histórico que começa no meio e período vazio', () => {
    expect(rangeNotices(range([], { availableFrom: null }))).toEqual(['Esta interface ainda não tem histórico gravado.']);
    expect(rangeNotices(range([], { availableFrom: at(30) }))[0]).toContain('Período fora do histórico disponível');
    const partial = rangeNotices(range([point(8)], { availableFrom: at(8) }));
    expect(partial).toHaveLength(1);
    expect(partial[0]).toContain('começa em');
    expect(rangeNotices(range([]))).toEqual(['Não há dados no período selecionado.']);
  });

  it('avisa o trecho que não foi consultado', () => {
    const notices = rangeNotices(range([point(10)], { skipped: [{ from: at(0), to: at(8) }] }));
    expect(notices[0]).toContain('ainda não foi agregado');
  });
});

describe('formatação', () => {
  it('rótulos mudam com o tamanho do período', () => {
    const t = new Date(2026, 8, 5, 14, 30).getTime();
    expect(axisLabel(t, 6 * HOUR)).toBe('14:30');
    expect(axisLabel(t, 72 * HOUR)).toBe('05/09 14:30');
    expect(axisLabel(t, 30 * 24 * HOUR)).toBe('05/09');
    expect(axisLabel(t, 365 * 24 * HOUR)).toBe('05/09/26');
  });

  it('durações, agrupamento e marcas do eixo', () => {
    expect([formatDuration(HOUR), formatDuration(25 * HOUR), formatDuration(48 * HOUR)]).toEqual(['1 h', '1 d 1 h', '2 d']);
    expect([null, 60, 7200, 86_400].map((s) => bucketDescription(s))).toEqual(['amostra a amostra', 'intervalos de 1 min', 'intervalos de 2 h', 'intervalos de 1 dia']);
    expect(timeTicks(0, 100, 4)).toEqual([13, 38, 63, 88]);
    expect(timeTicks(10, 10)).toEqual([]);
  });

  it('campo de data e hora usa a hora local, ida e volta', () => {
    const t = new Date(2026, 0, 7, 8, 5).getTime();
    expect(toLocalInputValue(t)).toBe('2026-01-07T08:05');
    expect(fromLocalInputValue('2026-01-07T08:05')).toBe(t);
    expect(fromLocalInputValue('')).toBeNaN();
    expect(fromLocalInputValue('07/01/2026')).toBeNaN();
  });
});
