import { describe, expect, it } from 'vitest';
import { CHART_DASHBOARD_LIMITS, type ChartDashboardDefinition, type ChartPanelDefinition } from '@gmj/shared';
import { buildPanelInstances, buildPanelInstancesReport, dashboardFromView, draftFromPanels, type ChartPanelInstance } from './charts-layout';

function repeatDashboard(panels = 1): ChartDashboardDefinition {
  return {
    schemaVersion: 1,
    uid: 'repeticao',
    title: 'Repetição',
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [{ name: 'interface', label: 'Interfaces', multi: true }],
    panels: Array.from({ length: panels }, (_, index) => ({
      id: `trafego-${index}`,
      type: 'timeseries' as const,
      title: 'Tráfego',
      gridPos: { x: 0, y: index * 8, w: 24, h: 8 },
      repeat: { variable: 'interface' as const },
      queries: [
        { refId: 'RX', metric: 'interface.traffic.rx_bps' as const, target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
        { refId: 'TX', metric: 'interface.traffic.tx_bps' as const, target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
      ],
    })),
  };
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => `cmif${index + 1}`);

function literalPanels(count: number): ChartPanelInstance[] {
  return Array.from({ length: count }, (_, index) => {
    const panel: ChartPanelDefinition = {
      id: `p${index}`,
      type: 'timeseries',
      title: `Painel ${index}`,
      gridPos: { x: 0, y: index * 8, w: 24, h: 8 },
      queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'cmif1' } }],
    };
    return { key: panel.id, panel, targetId: null, split: false, identity: null };
  });
}

describe('repetição por variável na tela (F3c)', () => {
  it('um painel repetido gera um painel por interface selecionada, até 64 valores', () => {
    const report = buildPanelInstancesReport(repeatDashboard(1), { mode: 'separate', values: { interface: ids(64) }, labels: {} });
    expect(report.truncated).toBe(false);
    expect(report.instances).toHaveLength(64);
    expect(report.instances.every((item) => item.split && item.targetId !== null && item.panel.queries.length === 2)).toBe(true);
    expect(report.instances[0]!.panel.queries.map((query) => query.target.interfaceId)).toEqual(['cmif1', 'cmif1']);
    expect(buildPanelInstances(repeatDashboard(1), { mode: 'separate', values: { interface: ids(64) }, labels: {} })).toHaveLength(64);
  });

  it('corta a expansão no teto de 512 painéis e sinaliza a seleção reduzida', () => {
    expect(CHART_DASHBOARD_LIMITS.maxExpandedPanels).toBe(512);
    const report = buildPanelInstancesReport(repeatDashboard(9), { mode: 'separate', values: { interface: ids(64) }, labels: {} });
    expect(report.instances).toHaveLength(512);
    expect(report.truncated).toBe(true);
    const inside = buildPanelInstancesReport(repeatDashboard(8), { mode: 'separate', values: { interface: ids(64) }, labels: {} });
    expect(inside.instances).toHaveLength(512);
    expect(inside.truncated).toBe(false);
  });

  it('no modo comparar não expande: um painel por painel declarado', () => {
    const report = buildPanelInstancesReport(repeatDashboard(2), { mode: 'compare', values: { interface: ids(20) }, labels: {} });
    expect(report.instances).toHaveLength(2);
    expect(report.truncated).toBe(false);
    expect(report.instances.every((item) => !item.split && item.panel.repeat?.variable === 'interface')).toBe(true);
  });

  it('o rascunho feito da tela não herda a repetição (os alvos já estão resolvidos)', () => {
    const base = repeatDashboard(1);
    const instances = buildPanelInstances(base, { mode: 'separate', values: { interface: ids(2) }, labels: {} });
    const draft = draftFromPanels(base, instances, 2);
    expect(draft).not.toBeNull();
    expect(draft!.panels).toHaveLength(2);
    expect(draft!.panels.every((panel) => panel.repeat === undefined)).toBe(true);
  });

  it('guardar a montagem da tela aceita mais de 24 painéis e recusa acima de 512', () => {
    const base = repeatDashboard(1);
    const panels = buildPanelInstances(base, { mode: 'separate', values: { interface: ids(40) }, labels: {} });
    const view = dashboardFromView(base, panels, { time: base.time, refresh: null, values: { interface: ids(40) }, columns: 2, flowing: true, stacked: false, rowPerTarget: false });
    expect(view.ok).toBe(true);
    if (view.ok) {
      expect(view.dashboard.panels).toHaveLength(40);
      expect(view.dashboard.panels.every((panel) => panel.repeat === undefined)).toBe(true);
      expect(view.dashboard.panels.every((panel) => panel.queries.every((query) => !String(Object.values(query.target)[0]).startsWith('$')))).toBe(true);
    }
    const tooMany = dashboardFromView(base, literalPanels(513), { time: base.time, refresh: null, values: {}, columns: 1, flowing: false, stacked: false, rowPerTarget: false });
    expect(tooMany).toMatchObject({ ok: false });
    if (!tooMany.ok) expect(tooMany.reason).toContain('512');
  });

  it('guardar a montagem preserva seções, widgets, gauges, agregações, estilos e comparação (V2)', () => {
    const base: ChartDashboardDefinition = {
      schemaVersion: 2,
      uid: 'v2-preserva',
      title: 'V2',
      time: { from: 'now-24h', to: 'now' },
      refresh: '1m',
      variables: [],
      compare24h: true,
      sections: [
        { id: 'resumo', title: 'Resumo', collapsible: true },
        { id: 'detalhe', title: 'Detalhe', collapsible: true, collapsedByDefault: true },
      ],
      panels: [
        {
          id: 'soma',
          type: 'timeseries',
          title: 'Soma',
          sectionId: 'resumo',
          compare: 'inherit',
          gridPos: { x: 0, y: 0, w: 12, h: 8 },
          queries: [],
          aggregates: [{ refId: 'S', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: [{ interfaceId: 'if1' }, { interfaceId: 'if2' }], legend: 'Soma RX' }],
          fieldConfig: { unit: 'Mbps', decimals: 2, min: 0, max: 1000, series: [{ refId: 'S', color: '#38bdf8', lineStyle: 'dotted' }] },
        },
        {
          id: 'medidor',
          type: 'gauge',
          title: 'Medidor',
          sectionId: 'resumo',
          gridPos: { x: 12, y: 0, w: 12, h: 8 },
          queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if1' } }],
          gauge: { max: 100, thresholds: [{ value: null, color: '#22c55e' }, { value: 80, color: '#f59e0b' }] },
        },
        {
          id: 'status',
          type: 'widget',
          title: 'Status',
          sectionId: 'detalhe',
          gridPos: { x: 0, y: 0, w: 24, h: 8 },
          queries: [],
          widget: { kind: 'clients-pppoe', deviceId: 'dev1', hostName: 'BHE-VTA-NE40-BRAS-01' },
        },
      ],
    };
    const instances = buildPanelInstances(base, { mode: 'separate', values: {}, labels: {} });
    expect(instances).toHaveLength(3);
    const view = dashboardFromView(base, instances, {
      time: { from: 'now-7d', to: 'now' },
      refresh: '5m',
      values: {},
      compare24h: false,
      columns: 2,
      flowing: false,
      stacked: false,
      rowPerTarget: false,
    });
    expect(view.ok).toBe(true);
    if (!view.ok) return;
    expect(view.dashboard.compare24h).toBe(false);
    expect(view.dashboard.sections?.map((section) => section.id)).toEqual(['resumo', 'detalhe']);
    const soma = view.dashboard.panels.find((panel) => panel.id === 'soma')!;
    expect(soma.sectionId).toBe('resumo');
    expect(soma.aggregates?.[0]?.sources).toHaveLength(2);
    expect(soma.fieldConfig?.series?.[0]?.color).toBe('#38bdf8');
    expect(soma.compare).toBe('inherit');
    const gauge = view.dashboard.panels.find((panel) => panel.id === 'medidor')!;
    expect(gauge.sectionId).toBe('resumo');
    expect(gauge.type).toBe('gauge');
    expect(gauge.gauge?.thresholds).toHaveLength(2);
    const widget = view.dashboard.panels.find((panel) => panel.id === 'status')!;
    expect(widget.type).toBe('widget');
    expect(widget.widget?.kind).toBe('clients-pppoe');
    expect(widget.widget?.deviceId).toBe('dev1');
    expect(widget.sectionId).toBe('detalhe');
  });
});
