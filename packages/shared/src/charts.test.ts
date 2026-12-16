import { describe, expect, it } from 'vitest';
import {
  CHART_BUCKET_LADDER_SECONDS,
  CHART_HOURLY_BUCKET_LADDER_SECONDS,
  CHART_ALL_METRIC_IDS,
  CHART_METRICS,
  CHART_METRIC_IDS,
  CHART_QUERY_LIMITS,
  CHART_RAW_ONLY_MAX_RANGE_MS,
  alignChartBucket,
  assembleChartSeries,
  chartMetricDefinition,
  chooseChartBucketSeconds,
  observedSpacingMs,
} from './charts';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('catálogo de métricas', () => {
  it('tem uma definição para cada id e nenhum id repetido', () => {
    expect(new Set(CHART_METRICS.map((metric) => metric.id)).size).toBe(CHART_METRICS.length);
    expect(CHART_METRICS.map((metric) => metric.id).sort()).toEqual([...CHART_ALL_METRIC_IDS].sort());
    // O contrato físico/AION continua sem as métricas virtuais.
    expect(CHART_METRIC_IDS).not.toContain('virtual_interface.traffic.rx_bps');
  });

  it('agregação padrão é sempre uma das permitidas', () => {
    for (const metric of CHART_METRICS) expect(metric.reducers).toContain(metric.defaultReducer);
  });

  it('CPU e PPP atual são declarados SEM histórico (nada promete série que não existe)', () => {
    expect(chartMetricDefinition('device.cpu.percent')).toMatchObject({ history: 'CURRENT_ONLY', maxRangeMs: 0, reducers: ['last'] });
    expect(chartMetricDefinition('device.ppp.online')).toMatchObject({ history: 'CURRENT_ONLY' });
  });

  it('memória e temperatura não aparecem no catálogo (não são coletadas)', () => {
    expect(CHART_METRIC_IDS.some((id) => /memory|temperature/.test(id))).toBe(false);
  });

  it('óptica, BGP, uptime e PPP histórico limitados a 30 dias (sem agregados horários)', () => {
    for (const id of ['interface.optical.rx_dbm', 'bgp.peer.received_prefixes', 'device.uptime.seconds', 'device.ppp.online_history'] as const) {
      expect(chartMetricDefinition(id)!.maxRangeMs).toBe(CHART_RAW_ONLY_MAX_RANGE_MS);
    }
    expect(CHART_RAW_ONLY_MAX_RANGE_MS).toBe(30 * DAY);
  });

  it('erros e descartes só aceitam soma', () => {
    expect(chartMetricDefinition('interface.errors.rx')!.reducers).toEqual(['sum']);
  });

  it('id desconhecido devolve null', () => {
    expect(chartMetricDefinition('x.y')).toBeNull();
  });
});

describe('escolha do intervalo de agrupamento', () => {
  it('menor intervalo da escada que respeita maxDataPoints', () => {
    expect(chooseChartBucketSeconds(HOUR, 1000)).toBe(60);
    expect(chooseChartBucketSeconds(24 * HOUR, 500)).toBe(300);
    expect(chooseChartBucketSeconds(7 * DAY, 1000)).toBe(900);
    expect(chooseChartBucketSeconds(30 * DAY, 1000)).toBe(3600);
  });

  it('nunca abaixo da cadência da fonte', () => {
    expect(chooseChartBucketSeconds(HOUR, 1000, { minBucketSeconds: 300 })).toBe(300);
  });

  it('nunca passa de maxDataPoints em toda a escada', () => {
    for (const span of [15 * MIN, HOUR, 6 * HOUR, DAY, 7 * DAY, 30 * DAY]) {
      for (const points of [10, 100, 400, 1000]) {
        const bucket = chooseChartBucketSeconds(span, points);
        if (bucket < CHART_BUCKET_LADDER_SECONDS.at(-1)!) expect(Math.ceil(span / (bucket * 1000))).toBeLessThanOrEqual(points);
      }
    }
  });

  it('escada horária só tem múltiplos de 1 h', () => {
    for (const size of CHART_HOURLY_BUCKET_LADDER_SECONDS) expect(size % 3600).toBe(0);
    expect(chooseChartBucketSeconds(365 * DAY, 1000, { ladder: CHART_HOURLY_BUCKET_LADDER_SECONDS })).toBe(12 * 3600);
  });

  it('alinha ao início do intervalo a partir da origem', () => {
    expect(alignChartBucket(Date.UTC(2026, 11, 13, 10, 7), 5 * MIN, 0)).toBe(Date.UTC(2026, 11, 13, 10, 5));
  });

  it('limites publicados', () => {
    expect(CHART_QUERY_LIMITS).toMatchObject({ maxQueriesPerRequest: 60, maxDataPoints: 1000, minDataPoints: 10 });
  });
});

describe('montagem honesta da série', () => {
  const from = Date.UTC(2026, 11, 13, 0, 0);
  const to = from + 6 * HOUR;

  it('sem dado: um único trecho de lacuna cobrindo o período, cobertura 0 — nunca zeros', () => {
    const series = assembleChartSeries([], { fromMs: from, toMs: to, bucketMs: 5 * MIN });
    expect(series.points).toEqual([]);
    expect(series.gaps).toEqual([{ fromMs: from, toMs: to }]);
    expect(series.coverage.percent).toBe(0);
  });

  it('série contínua: sem lacunas, cobertura 100 %', () => {
    const buckets = Array.from({ length: 72 }, (_, index) => ({ t: from + index * 5 * MIN, value: index, samples: 5 }));
    const series = assembleChartSeries(buckets, { fromMs: from, toMs: to, bucketMs: 5 * MIN });
    expect(series.gaps).toEqual([]);
    expect(series.coverage.percent).toBe(100);
    expect(series.points).toHaveLength(72);
  });

  it('buraco real vira lacuna explícita; os pontos ao redor não são ligados nem preenchidos', () => {
    const buckets = Array.from({ length: 72 }, (_, index) => ({ t: from + index * 5 * MIN, value: 10, samples: 5 })).filter(
      (bucket) => bucket.t < from + 2 * HOUR || bucket.t >= from + 3 * HOUR,
    );
    const series = assembleChartSeries(buckets, { fromMs: from, toMs: to, bucketMs: 5 * MIN });
    expect(series.gaps).toEqual([{ fromMs: from + 2 * HOUR, toMs: from + 3 * HOUR }]);
    expect(series.points.some(([t]) => t >= from + 2 * HOUR && t < from + 3 * HOUR)).toBe(false);
    expect(series.coverage.percent).toBeCloseTo(83.3, 1);
  });

  it('cadência real (6 min) com intervalo de 1 min NÃO vira lacunas: resolução efetiva = 6 min', () => {
    const buckets = Array.from({ length: 60 }, (_, index) => ({ t: from + index * 6 * MIN, value: 1, samples: 1 }));
    const series = assembleChartSeries(buckets, { fromMs: from, toMs: to, bucketMs: MIN });
    expect(series.resolutionSeconds).toBe(360);
    expect(series.gaps).toEqual([]);
  });

  it('falta no fim do período é lacuna (coleta parou)', () => {
    const buckets = Array.from({ length: 24 }, (_, index) => ({ t: from + index * 5 * MIN, value: 1, samples: 1 }));
    const series = assembleChartSeries(buckets, { fromMs: from, toMs: to, bucketMs: 5 * MIN });
    expect(series.gaps).toEqual([{ fromMs: from + 2 * HOUR, toMs: to }]);
  });

  it('descarta valores não finitos e intervalos sem amostra; ordena', () => {
    const series = assembleChartSeries(
      [
        { t: from + 10 * MIN, value: 2, samples: 1 },
        { t: from, value: 1, samples: 1 },
        { t: from + 5 * MIN, value: Number.NaN, samples: 1 },
        { t: from + 15 * MIN, value: 3, samples: 0 },
      ],
      { fromMs: from, toMs: from + 20 * MIN, bucketMs: 5 * MIN },
    );
    expect(series.points).toEqual([
      [from, 1],
      [from + 10 * MIN, 2],
    ]);
  });

  it('valor 0 legítimo é preservado (zero real ≠ ausência)', () => {
    const series = assembleChartSeries([{ t: from, value: 0, samples: 3 }], { fromMs: from, toMs: from + 15 * MIN, bucketMs: 5 * MIN });
    expect(series.points).toEqual([[from, 0]]);
  });

  it('espaçamento observado = mediana', () => {
    expect(observedSpacingMs([0, 10, 20, 100])).toBe(10);
    expect(observedSpacingMs([0])).toBeNull();
  });
});
