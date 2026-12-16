import { describe, expect, it } from 'vitest';
import {
  CHART_DASHBOARD_DEFAULT_SECTION_ID,
  CHART_DASHBOARD_LIMITS,
  CHART_DASHBOARD_SCHEMA_VERSION,
  splitChartDashboardSections,
  validateChartDashboard,
  type ChartDashboardDefinition,
} from './chart-dashboard';
import { applyChartDraftOperation, createChartPanel, type ChartDraftOperation } from './chart-dashboard-editor';

function base(): ChartDashboardDefinition {
  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: 'teste-v2',
    title: 'Teste V2',
    time: { from: 'now-24h', to: 'now' },
    refresh: '1m',
    variables: [{ name: 'interface', label: 'Interfaces' }],
    sections: [
      { id: 'resumo', title: 'Resumo', collapsible: true },
      { id: 'detalhe', title: 'Detalhe', category: 'Operação', collapsible: true, collapsedByDefault: true },
    ],
    panels: [
      {
        id: 'trafego',
        type: 'timeseries',
        title: 'Tráfego',
        sectionId: 'resumo',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
      },
      {
        id: 'fila',
        type: 'timeseries',
        title: 'Fila',
        sectionId: 'detalhe',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        queries: [{ refId: 'B', metric: 'interface.traffic.tx_bps', target: { interfaceId: '$interface' } }],
      },
    ],
  };
}

const issuesOf = (input: unknown) => {
  const result = validateChartDashboard(input);
  return result.ok ? [] : result.issues;
};

const apply = (draft: ChartDashboardDefinition, operation: ChartDraftOperation): ChartDashboardDefinition => {
  const result = applyChartDraftOperation(draft, operation);
  if (!result.ok) throw new Error(result.message);
  const valid = validateChartDashboard(result.dashboard);
  if (!valid.ok) throw new Error(`${valid.issues[0]?.path}: ${valid.issues[0]?.message}`);
  return valid.dashboard;
};

describe('dashboard V2 — seções, estilos, widgets e comparação', () => {
  it('valida período e atualização próprios do painel e preserva na normalização', () => {
    const dashboard = base();
    dashboard.panels[0] = {
      ...dashboard.panels[0]!,
      time: { from: 'now-6h', to: 'now' },
      refresh: '5m',
    };
    const valid = validateChartDashboard(dashboard);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.dashboard.panels[0]!.time).toEqual({ from: 'now-6h', to: 'now' });
      expect(valid.dashboard.panels[0]!.refresh).toBe('5m');
    }
    const disabled = validateChartDashboard({ ...dashboard, panels: [{ ...dashboard.panels[0]!, refresh: null }] });
    expect(disabled.ok).toBe(true);
    if (disabled.ok) expect(disabled.dashboard.panels[0]!.refresh).toBeNull();

    const badRefresh = validateChartDashboard({ ...dashboard, panels: [{ ...dashboard.panels[0]!, refresh: '2m' }] });
    expect(badRefresh.ok).toBe(false);
    if (!badRefresh.ok) expect(badRefresh.issues.some((issue) => issue.path === '$.panels[0].refresh')).toBe(true);
    const badTime = validateChartDashboard({ ...dashboard, panels: [{ ...dashboard.panels[0]!, time: { from: 'now-1h', to: 'now-2h' } }] });
    expect(badTime.ok).toBe(false);
    if (!badTime.ok) expect(badTime.issues.some((issue) => issue.path === '$.panels[0].time')).toBe(true);
  });

  it('aceita V1 e normaliza para schemaVersion 2', () => {
    const legacy = { ...base(), schemaVersion: 1 } as unknown as Record<string, unknown>;
    delete legacy.sections;
    delete legacy.panels;
    (legacy as { panels: unknown[] }).panels = [
      {
        id: 'trafego',
        type: 'timeseries',
        title: 'Tráfego',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
      },
    ];
    const result = validateChartDashboard(legacy);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dashboard.schemaVersion).toBe(2);
      expect(result.dashboard.sections).toBeUndefined();
      expect(result.dashboard.panels).toHaveLength(1);
    }
  });

  it('valida sobreposição e limite de grade no âmbito de cada seção', () => {
    expect(validateChartDashboard(base()).ok).toBe(true);

    const crossSectionOverlap = base();
    crossSectionOverlap.panels[1]!.gridPos = { x: 0, y: 0, w: 12, h: 8 };
    expect(validateChartDashboard(crossSectionOverlap).ok).toBe(true);

    const sameSectionOverlap = base();
    sameSectionOverlap.panels.push({
      ...sameSectionOverlap.panels[0]!,
      id: 'outro',
      sectionId: 'resumo',
      gridPos: { x: 6, y: 4, w: 12, h: 8 },
    });
    expect(issuesOf(sameSectionOverlap).some((issue) => issue.message.includes('Sobrepõe'))).toBe(true);

    const tooFar = base();
    tooFar.panels[0]!.gridPos = { x: 0, y: CHART_DASHBOARD_LIMITS.maxGridY + 1, w: 12, h: 8 };
    expect(issuesOf(tooFar)[0]?.path).toBe('$.panels[0].gridPos');

    const unknownSection = base();
    unknownSection.panels[0]!.sectionId = 'nao-existe';
    expect(issuesOf(unknownSection)[0]?.path).toBe('$.panels[0].sectionId');

    const duplicateSection = base();
    duplicateSection.sections!.push({ id: 'resumo', title: 'Repetida' });
    expect(issuesOf(duplicateSection)[0]?.path).toBe('$.sections[2].id');

    const manySections = base();
    manySections.sections = Array.from({ length: CHART_DASHBOARD_LIMITS.maxSections + 1 }, (_, index) => ({ id: `s${index}`, title: `Seção ${index}` }));
    manySections.panels[0]!.sectionId = 's0';
    manySections.panels[1]!.sectionId = 's1';
    expect(issuesOf(manySections)[0]?.path).toBe('$.sections');
  });

  it('aceita estilos persistidos e recusa cores/unidades inválidas', () => {
    const styled = base();
    styled.compare24h = true;
    styled.panels[0]!.compare = 'on';
    styled.panels[0]!.fieldConfig = {
      unit: 'Mbps',
      min: 0,
      max: 1000,
      decimals: 2,
      series: [{ refId: 'A', color: '#38bdf8', legend: 'RX atual', lineStyle: 'dashed', lineWidth: 2, hidden: false }],
    };
    const valid = validateChartDashboard(styled);
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.dashboard.panels[0]!.fieldConfig?.series?.[0]?.color).toBe('#38bdf8');

    const badColor = base();
    badColor.panels[0]!.fieldConfig = { series: [{ refId: 'A', color: 'red' }] };
    expect(issuesOf(badColor)[0]?.path).toBe('$.panels[0].fieldConfig.series[0].color');

    const badSeries = base();
    badSeries.panels[0]!.fieldConfig = { series: [{ refId: 'Z', color: '#ffffff' }] };
    expect(issuesOf(badSeries)[0]?.path).toBe('$.panels[0].fieldConfig.series[0].refId');

    const badUnit = base();
    badUnit.panels[0]!.fieldConfig = { unit: 'dBm' };
    expect(issuesOf(badUnit).some((issue) => issue.message.includes('incompatível'))).toBe(true);

    const badRange = base();
    badRange.panels[0]!.fieldConfig = { min: 10, max: 5 };
    expect(issuesOf(badRange)[0]?.path).toBe('$.panels[0].fieldConfig.min');

    const badCompare = base();
    (badCompare.panels[0] as { compare?: string }).compare = 'sempre';
    expect(issuesOf(badCompare)[0]?.path).toBe('$.panels[0].compare');
  });

  it('valida gauge com cor e thresholds persistidos', () => {
    const gauge = base();
    gauge.panels[0]!.type = 'gauge';
    gauge.panels[0]!.gauge = {
      min: 0,
      max: 100,
      color: '#22c55e',
      thresholds: [
        { value: null, color: '#22c55e' },
        { value: 80, color: '#f59e0b' },
      ],
    };
    const result = validateChartDashboard(gauge);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard.panels[0]!.gauge?.thresholds).toHaveLength(2);

    const badGaugeColor = base();
    badGaugeColor.panels[0]!.type = 'gauge';
    badGaugeColor.panels[0]!.gauge = { color: 'blue' };
    expect(issuesOf(badGaugeColor)[0]?.path).toBe('$.panels[0].gauge.color');

    const gaugeOnSeries = base();
    gaugeOnSeries.panels[0]!.gauge = { max: 100 };
    expect(issuesOf(gaugeOnSeries)[0]?.path).toBe('$.panels[0].gauge');
  });

  it('valida widgets sem consultas e com configuração permitida', () => {
    const widget = base();
    widget.panels[0] = {
      id: 'status',
      type: 'widget',
      title: 'Status',
      sectionId: 'resumo',
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      queries: [],
      widget: {
        kind: 'clients-status',
        targets: [{ kind: 'device', host: 'BHE-VTA-NE40-BRAS-01' }],
      },
    };
    widget.panels.push({
      id: 'pendencias',
      type: 'widget',
      title: 'Pendências',
      sectionId: 'detalhe',
      gridPos: { x: 0, y: 8, w: 12, h: 8 },
      queries: [],
      widget: { kind: 'clients-pending', items: [{ id: '1', title: 'Parcial', compatibility: 'PARTIAL', limitation: 'Limitação' }] },
    });
    const result = validateChartDashboard(widget);
    expect(result.ok).toBe(true);

    const withQueries = JSON.parse(JSON.stringify(widget)) as ChartDashboardDefinition;
    (withQueries.panels[0]!.queries as unknown[]).push({ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } });
    expect(issuesOf(withQueries)[0]?.path).toBe('$.panels[0].queries');

    const unknownKind = JSON.parse(JSON.stringify(widget)) as ChartDashboardDefinition;
    (unknownKind.panels[0]!.widget as { kind: string }).kind = 'inventado';
    expect(issuesOf(unknownKind)[0]?.path).toBe('$.panels[0].widget.kind');
  });

  it('divide seções preservando painéis sem seção na seção implícita Geral', () => {
    const legacy = base();
    delete legacy.sections;
    delete legacy.panels[0]!.sectionId;
    delete legacy.panels[1]!.sectionId;
    legacy.panels[1]!.gridPos = { x: 12, y: 0, w: 12, h: 8 };
    const valid = validateChartDashboard(legacy);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const sections = splitChartDashboardSections(valid.dashboard);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.id).toBe(CHART_DASHBOARD_DEFAULT_SECTION_ID);
    expect(sections[0]!.panels).toHaveLength(2);

    const withDefaultAndDeclared = base();
    delete withDefaultAndDeclared.panels[1]!.sectionId;
    const split = splitChartDashboardSections(withDefaultAndDeclared);
    expect(split.map((section) => section.id)).toEqual([CHART_DASHBOARD_DEFAULT_SECTION_ID, 'resumo', 'detalhe']);
    expect(split.find((section) => section.id === 'detalhe')!.panels).toHaveLength(0);
    expect(split.find((section) => section.id === CHART_DASHBOARD_DEFAULT_SECTION_ID)!.panels[0]!.id).toBe('fila');
  });

  it('cria e ordena seções, persiste comparação e estilos pelo editor', () => {
    let draft = base();
    draft = apply(draft, { op: 'set_compare24h', compare24h: true });
    expect(draft.compare24h).toBe(true);
    draft = apply(draft, { op: 'add_section', section: { id: 'nova', title: 'Nova seção', collapsible: true } });
    draft = apply(draft, { op: 'update_section', sectionId: 'nova', title: 'Nova', category: 'Operação', collapsedByDefault: true });
    draft = apply(draft, { op: 'reorder_sections', sectionIds: ['detalhe', 'nova', 'resumo'] });
    expect(draft.sections?.map((section) => section.id)).toEqual(['detalhe', 'nova', 'resumo']);
    expect(draft.sections?.find((section) => section.id === 'nova')).toMatchObject({ title: 'Nova', category: 'Operação', collapsedByDefault: true });

    draft = apply(draft, {
      op: 'update_panel',
      panelId: 'trafego',
      compare: 'off',
      fieldConfig: { unit: 'Gbps', decimals: 1, series: [{ refId: 'A', color: '#f59e0b', lineStyle: 'dotted' }] },
    });
    expect(draft.panels[0]!.compare).toBe('off');
    expect(draft.panels[0]!.fieldConfig?.series?.[0]?.color).toBe('#f59e0b');

    draft = apply(draft, {
      op: 'update_panel',
      panelId: 'trafego',
      sectionId: 'detalhe',
    });
    expect(draft.panels.find((panel) => panel.id === 'trafego')!.sectionId).toBe('detalhe');

    draft = apply(draft, { op: 'remove_section', sectionId: 'nova' });
    expect(draft.sections?.some((section) => section.id === 'nova')).toBe(false);
  });

  it('move painel entre seções sem sobrepor painéis existentes', () => {
    const draft = base();
    draft.panels.push({
      ...draft.panels[0]!,
      id: 'resumo-2',
      sectionId: 'resumo',
      gridPos: { x: 12, y: 0, w: 12, h: 8 },
    });
    const moved = apply(draft, { op: 'update_panel', panelId: 'fila', sectionId: 'resumo' });
    const valid = validateChartDashboard(moved);
    expect(valid.ok).toBe(true);
    const sectionPanels = moved.panels.filter((panel) => panel.sectionId === 'resumo');
    expect(sectionPanels.map((panel) => panel.id).sort()).toEqual(['fila', 'resumo-2', 'trafego']);
    for (let left = 0; left < sectionPanels.length; left += 1) {
      for (let right = left + 1; right < sectionPanels.length; right += 1) {
        const a = sectionPanels[left]!.gridPos;
        const b = sectionPanels[right]!.gridPos;
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
  });

  it('cria gauge e widget pelo editor e persiste cores no modelo', () => {
    const draft = base();
    const gauge = apply(draft, { op: 'add_panel', panel: createChartPanel('gauge', draft.panels) });
    const gaugeId = gauge.panels[gauge.panels.length - 1]!.id;
    const withGauge = apply(gauge, {
      op: 'update_panel',
      panelId: gaugeId,
      gauge: { min: 0, max: 100, color: '#64748b', thresholds: [{ value: 0, color: '#64748b' }, { value: 90, color: '#ef4444' }] },
    });
    expect(withGauge.panels.find((panel) => panel.id === gaugeId)!.gauge?.thresholds?.[1]?.color).toBe('#ef4444');

    const widget = apply(draft, {
      op: 'update_panel',
      panelId: 'trafego',
      type: 'widget',
      widget: { kind: 'clients-pppoe', deviceId: 'cmdev1', hostName: 'BHE-VTA-NE40-BRAS-01' },
    });
    const panel = widget.panels.find((item) => item.id === 'trafego')!;
    expect(panel.type).toBe('widget');
    expect(panel.queries).toEqual([]);
    expect(panel.widget?.deviceId).toBe('cmdev1');
  });

  it('aplica agregações multi-interface pelo editor', () => {
    const draft = base();
    const withAggregate = apply(draft, {
      op: 'set_panel_aggregates',
      panelId: 'trafego',
      aggregates: [
        {
          refId: 'S1',
          operation: 'sum',
          metric: 'interface.traffic.rx_bps',
          sources: [{ interfaceId: 'if1' }, { interfaceId: 'if2' }],
          legend: 'Soma RX',
        },
      ],
    });
    expect(withAggregate.panels[0]!.aggregates?.[0]!.sources).toHaveLength(2);
    const cleared = apply(withAggregate, { op: 'set_panel_aggregates', panelId: 'trafego', aggregates: [] });
    expect(cleared.panels[0]!.aggregates).toBeUndefined();
  });
});
