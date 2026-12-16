import { describe, expect, it } from 'vitest';
import {
  assembleSumAggregateSeries,
  dedupeAggregateSources,
  type ChartBucketValue,
} from './charts';
import { validateChartDashboard } from './chart-dashboard';

const bucket = (t: number, value: number): ChartBucketValue => ({ t, value, samples: 1 });

describe('agregação multi-interface — helpers puros', () => {
  const window = { fromMs: 0, toMs: 4 * 60_000, bucketMs: 60_000, originMs: 0, minResolutionMs: 60_000 };

  it('soma somente intervalos com todos os membros e registra lacunas sem confundir ausência com zero', () => {
    const a = [bucket(0, 10), bucket(60_000, 10), bucket(120_000, 10), bucket(180_000, 10)];
    const b = [bucket(0, 5), bucket(60_000, 0), bucket(120_000, 5)]; // falta 180s; 0 em 60s é amostra válida
    const result = assembleSumAggregateSeries([a, b], window);
    expect(result.points).toEqual([[0, 15], [60_000, 10], [120_000, 15]]);
    expect(result.completeBuckets).toBe(3);
    expect(result.incompleteBuckets).toBe(1);
    expect(result.emptyBuckets).toBe(0);
    expect(result.gaps).toEqual([{ fromMs: 180_000, toMs: 240_000 }]);
    expect(result.coverage.bucketsWithData).toBe(3);
    expect(result.coverage.bucketsExpected).toBe(4);
  });

  it('intervalo em que um membro tem dado e outro não tem vira lacuna explícita (nunca soma parcial)', () => {
    const a = [bucket(0, 10), bucket(60_000, 10), bucket(120_000, 10)];
    const b = [bucket(0, 5), bucket(120_000, 5)];
    const result = assembleSumAggregateSeries([a, b], window);
    expect(result.points).toEqual([[0, 15], [120_000, 15]]);
    expect(result.incompleteBuckets).toBe(1);
    expect(result.emptyBuckets).toBe(1);
    expect(result.gaps).toEqual([{ fromMs: 60_000, toMs: 120_000 }, { fromMs: 180_000, toMs: 240_000 }]);
  });

  it('membro sem nenhuma amostra não vira zero e zera os pontos', () => {
    const a = [bucket(0, 10), bucket(60_000, 10)];
    const result = assembleSumAggregateSeries([a, []], window);
    expect(result.points).toEqual([]);
    expect(result.noDataMembers).toBe(1);
    expect(result.completeBuckets).toBe(0);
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
