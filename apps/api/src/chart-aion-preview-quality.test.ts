import { describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { emptyAionDraft, executeChartAionTool, type ChartAionToolContext, type ChartAionWorkingDraft } from './infrastructure/chart-aion/tools';
import { makeHost, makeInterface } from './test-fixtures';

const HOSTS: HostRecord[] = [
  makeHost({
    id: 'dev-agg',
    hostname: 'AGG-CENTRO-01',
    site: 'Centro',
    interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })],
  }),
];

describe('charts_preview_quality — coveragePercent em percentagem (0–100)', () => {
  function previewCtx(coverage: { percent: number } | null): ChartAionToolContext {
    const demo = new DemoChartSource(async () => HOSTS);
    const query = {
      catalog: async () => ({ metrics: [] }),
      validate: () => [],
      query: async () => ({
        results: [{ refId: 'A', metric: 'interface.traffic.rx_bps', status: 'OK', reason: null, points: [{ t: 1, v: 2 }], resolutionSeconds: 60, coverage }],
      }),
    } as unknown as ChartQueryService;
    const state: ChartAionWorkingDraft = { draft: emptyAionDraft(), version: 0, values: {}, labels: {}, operations: 0, previews: 0, warnings: [] };
    return { inventory: demo, query, state, now: () => Date.now() };
  }

  async function prepare(ctx: ChartAionToolContext) {
    const applied = await executeChartAionTool(
      'charts_apply_operations',
      {
        baseVersion: 0,
        operations: [
          { op: 'set_time', time: { from: 'now-7d', to: 'now' } },
          { op: 'set_variables', variables: [{ name: 'interface', label: 'Interface', multi: true }] },
          {
            op: 'add_panel',
            panel: {
              id: 'trafego',
              type: 'timeseries',
              title: 'Tráfego RX',
              gridPos: { x: 0, y: 0, w: 12, h: 8 },
              queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
            },
          },
        ],
      },
      ctx,
    );
    expect(applied.ok).toBe(true);
    const selected = await executeChartAionTool('charts_set_variable_values', { interface: ['if-up1'] }, ctx);
    expect(selected.ok).toBe(true);
  }

  it.each([
    [100, 100],
    [87.56, 87.6],
    [0, 0],
    [33.3, 33.3],
  ])('cobertura %s%% → coveragePercent %s (nunca em base points)', async (percent, expected) => {
    const ctx = previewCtx({ percent });
    await prepare(ctx);
    const preview = await executeChartAionTool('charts_preview_quality', { panelId: 'trafego' }, ctx);
    expect(preview.ok).toBe(true);
    const series = preview.output.series as Array<{ coveragePercent: number | null }>;
    expect(series).toHaveLength(1);
    expect(series[0]!.coveragePercent).toBe(expected);
    expect(series[0]!.coveragePercent!).toBeLessThanOrEqual(100);
  });

  it('sem cobertura (NO_DATA) → coveragePercent null', async () => {
    const ctx = previewCtx(null);
    await prepare(ctx);
    const preview = await executeChartAionTool('charts_preview_quality', { panelId: 'trafego' }, ctx);
    expect(preview.ok).toBe(true);
    expect((preview.output.series as Array<{ coveragePercent: number | null }>)[0]!.coveragePercent).toBeNull();
  });
});
