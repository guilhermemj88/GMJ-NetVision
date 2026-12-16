import { describe, expect, it } from 'vitest';
import {
  CHART_AGGREGATE_MAX_HOLD_MS,
  assembleSumAggregateSeries,
  dedupeAggregateSources,
  type ChartBucketValue,
} from './charts';
import { validateChartDashboard } from './chart-dashboard';

const bucket = (t: number, value: number): ChartBucketValue => ({ t, value, samples: 1 });

describe('agregação multi-interface — helpers puros', () => {
  const window = { fromMs: 0, toMs: 4 * 60_000, bucketMs: 60_000, originMs: 0, minResolutionMs: 60_000 };

  it('soma com zero válido e alinha ausência de um único intervalo pela cadência observada', () => {
    const a = [bucket(0, 10), bucket(60_000, 10), bucket(120_000, 10), bucket(180_000, 10)];
    const b = [bucket(0, 5), bucket(60_000, 0), bucket(120_000, 5)]; // 0 em 60s é amostra válida; 180s fica dentro da cadência de 60s
    const result = assembleSumAggregateSeries([a, b], window);
    expect(result.points).toEqual([[0, 15], [60_000, 10], [120_000, 15], [180_000, 15]]);
    expect(result.completeBuckets).toBe(4);
    expect(result.incompleteBuckets).toBe(0);
    expect(result.emptyBuckets).toBe(0);
    expect(result.heldBuckets).toBe(1);
    expect(result.alignedPoints).toEqual([180_000]);
    expect(result.gaps).toEqual([]);
    expect(result.coverage.bucketsWithData).toBe(4);
    expect(result.coverage.bucketsExpected).toBe(4);
  });

  it('cadência assíncrona: preenche lacunas de offset dentro da cadência observada sem deixar faixas falsas', () => {
    const a = [bucket(0, 10), bucket(60_000, 10), bucket(120_000, 10), bucket(180_000, 10), bucket(240_000, 10)];
    const b = [bucket(0, 5), bucket(120_000, 5), bucket(240_000, 5)]; // cadência de 120s
    const result = assembleSumAggregateSeries([a, b], { ...window, toMs: 300_000 });
    expect(result.points).toEqual([[0, 15], [60_000, 15], [120_000, 15], [180_000, 15], [240_000, 15]]);
    expect(result.completeBuckets).toBe(5);
    expect(result.incompleteBuckets).toBe(0);
    expect(result.heldBuckets).toBe(2);
    expect(result.gaps).toEqual([]);
  });

  it('lacuna real além da tolerância vira lacuna explícita (nunca soma parcial nem zero)', () => {
    const a = [bucket(0, 10), bucket(60_000, 10), bucket(120_000, 10), bucket(180_000, 10), bucket(240_000, 10)];
    const b = [bucket(0, 5)]; // sem cadência observada: tolerância de apenas 1 intervalo
    const result = assembleSumAggregateSeries([a, b], { ...window, toMs: 300_000 });
    expect(result.points).toEqual([[0, 15], [60_000, 15]]);
    expect(result.incompleteBuckets).toBe(3);
    expect(result.heldBuckets).toBe(1);
    expect(result.gaps).toEqual([{ fromMs: 120_000, toMs: 300_000 }]);
    expect(result.coverage.percent).toBe(40);
  });

  it('limita a retenção da última amostra a 15 minutos para não esconder parada prolongada', () => {
    const longWindow = { ...window, fromMs: 0, toMs: 20 * 60_000, bucketMs: 60_000 };
    const a = Array.from({ length: 20 }, (_, index) => bucket(index * 60_000, 10));
    const b = [bucket(0, 5), bucket(19 * 60_000, 5)];
    const result = assembleSumAggregateSeries([a, b], longWindow);
    expect(CHART_AGGREGATE_MAX_HOLD_MS).toBe(15 * 60_000);
    expect(result.points[0]).toEqual([0, 15]);
    expect(result.points.some(([t]) => t === 15 * 60_000)).toBe(true);
    expect(result.points.some(([t]) => t === 16 * 60_000)).toBe(false);
    expect(result.incompleteBuckets).toBeGreaterThan(0);
    expect(result.gaps.length).toBeGreaterThan(0);
  });

  it('membro sem nenhuma amostra não vira zero e zera os pontos', () => {
    const a = [bucket(0, 10), bucket(60_000, 10)];
    const result = assembleSumAggregateSeries([a, []], window);
    expect(result.points).toEqual([]);
    expect(result.noDataMembers).toBe(1);
    expect(result.completeBuckets).toBe(0);
    expect(result.heldBuckets).toBe(0);
    expect(result.gaps).toEqual([{ fromMs: 0, toMs: 240_000 }]);
    expect(result.coverage.percent).toBe(0);
  });

  it('remove fontes duplicadas para evitar dupla contagem', () => {
    const deduped = dedupeAggregateSources([
      { interfaceId: 'if-1' },
      { interfaceId: 'if-2' },
      { interfaceId: 'if-1' },
      { interfaceId: '' },
    ]);
    expect(deduped.unique).toEqual([{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }]);
    expect(deduped.duplicatesRemoved).toBe(2);
  });
});

describe('contrato de painel com agregação', () => {
  const dashboard = (panel: Record<string, unknown>) => ({
    schemaVersion: 1,
    uid: 'clientes-teste',
    title: 'Teste',
    time: { from: 'now-24h', to: 'now' },
    refresh: '1m',
    variables: [],
    panels: [panel],
  });

  it('aceita painel só com agregação e reconstrói as fontes', () => {
    const result = validateChartDashboard(
      dashboard({
        id: 'p1',
        type: 'timeseries',
        title: 'Soma',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        queries: [],
        aggregates: [
          {
            refId: 'A',
            operation: 'sum',
            metric: 'interface.traffic.rx_bps',
            sources: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
            legend: 'Soma RX',
          },
        ],
      }),
      { nowMs: Date.parse('2026-12-16T12:00:00Z') },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard.panels[0]!.aggregates).toHaveLength(1);
  });

  it('rejeita agregação sem fontes, com métrica não somável ou sem consulta/agregação', () => {
    const cases: Array<Record<string, unknown>> = [
      { id: 'p1', type: 'timeseries', title: 'Vazio', gridPos: { x: 0, y: 0, w: 12, h: 8 }, queries: [] },
      {
        id: 'p1', type: 'timeseries', title: 'Métrica errada', gridPos: { x: 0, y: 0, w: 12, h: 8 }, queries: [],
        aggregates: [{ refId: 'A', operation: 'sum', metric: 'interface.utilization.rx_percent', sources: [{ interfaceId: 'if-1' }] }],
      },
      {
        id: 'p1', type: 'timeseries', title: 'Sem fontes', gridPos: { x: 0, y: 0, w: 12, h: 8 }, queries: [],
        aggregates: [{ refId: 'A', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: [] }],
      },
    ];
    for (const panel of cases) {
      expect(validateChartDashboard(dashboard(panel), { nowMs: Date.parse('2026-12-16T12:00:00Z') }).ok).toBe(false);
    }
  });
});
