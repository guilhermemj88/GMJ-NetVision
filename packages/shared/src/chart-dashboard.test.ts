import { describe, expect, it } from 'vitest';
import {
  CHART_DASHBOARD_LIMITS,
  CHART_DASHBOARD_SCHEMA_VERSION,
  chartLegendText,
  dashboardReferencedVariables,
  expandPanelQueries,
  parseChartTime,
  resolveChartTimeRange,
  validateChartDashboard,
  type ChartDashboardDefinition,
} from './chart-dashboard';
import { CHART_DASHBOARD_TEMPLATES, findChartDashboardTemplate } from './chart-dashboard-templates';

const NOW = Date.parse('2026-12-13T12:00:00Z');

function base(): ChartDashboardDefinition {
  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: 'teste',
    title: 'Teste',
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [{ name: 'interface', label: 'Interfaces', multi: true }],
    panels: [
      {
        id: 'trafego',
        type: 'timeseries',
        title: 'Tráfego',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
      },
    ],
  };
}

const issuesOf = (input: unknown) => {
  const result = validateChartDashboard(input, { nowMs: NOW });
  return result.ok ? [] : result.issues;
};

describe('tempo do dashboard', () => {
  it('interpreta expressões relativas e ISO com fuso', () => {
    expect(parseChartTime('now', NOW)).toBe(NOW);
    expect(parseChartTime('now-24h', NOW)).toBe(NOW - 86_400_000);
    expect(parseChartTime('now-7d', NOW)).toBe(NOW - 7 * 86_400_000);
    expect(parseChartTime('now-15m', NOW)).toBe(NOW - 900_000);
    expect(parseChartTime('2026-12-13T09:00:00-03:00', NOW)).toBe(NOW);
  });

  it('rejeita ISO sem fuso, expressões arbitrárias e zero', () => {
    for (const bad of ['2026-12-13T12:00:00', 'now-0h', 'now+1h', 'now-1y', 'ontem', 'now-24h; DROP', '']) {
      expect(parseChartTime(bad, NOW)).toBeNull();
    }
  });

  it('aplica os limites de período da F2', () => {
    expect(resolveChartTimeRange({ from: 'now-5m', to: 'now' }, NOW)).toMatchObject({ ok: false });
    expect(resolveChartTimeRange({ from: 'now-400d', to: 'now' }, NOW)).toMatchObject({ ok: false });
    expect(resolveChartTimeRange({ from: 'now', to: 'now-1h' }, NOW)).toMatchObject({ ok: false });
    expect(resolveChartTimeRange({ from: 'now-1h', to: 'now' }, NOW)).toEqual({ ok: true, fromMs: NOW - 3_600_000, toMs: NOW, relative: true });
    expect(resolveChartTimeRange({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }, NOW)).toMatchObject({ ok: true, relative: false });
  });
});

describe('validateChartDashboard', () => {
  it('aceita todos os templates embutidos', () => {
    for (const template of CHART_DASHBOARD_TEMPLATES) {
      expect(issuesOf(template), template.uid).toEqual([]);
      expect(template.readOnly).toBe(true);
    }
    expect(new Set(CHART_DASHBOARD_TEMPLATES.map((template) => template.uid)).size).toBe(CHART_DASHBOARD_TEMPLATES.length);
    expect(findChartDashboardTemplate('interface-visao-geral')?.title).toContain('Interface');
    expect(findChartDashboardTemplate('nao-existe')).toBeNull();
  });

  it('devolve cópia reconstruída, sem campos extras', () => {
    const input = base();
    const result = validateChartDashboard(input, { nowMs: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dashboard).toEqual(input);
    expect(result.dashboard).not.toBe(input);
    expect(result.dashboard.panels[0]).not.toBe(input.panels[0]);
  });

  it('rejeita campos desconhecidos em todos os níveis (sem ecoar o valor)', () => {
    const input = base() as unknown as Record<string, unknown> & { panels: Array<Record<string, unknown>> };
    input.sql = 'SELECT * FROM "User"';
    input.panels[0]!.script = 'alert(1)';
    (input.panels[0]!.queries as Array<Record<string, unknown>>)[0]!.raw = 'DROP TABLE';
    const issues = issuesOf(input);
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['$.sql', '$.panels[0].script', '$.panels[0].queries[0].raw']),
    );
    expect(JSON.stringify(issues)).not.toContain('DROP');
    expect(JSON.stringify(issues)).not.toContain('SELECT');
  });

  it('exige métrica do catálogo, alvo do tipo certo e agregação permitida', () => {
    const wrongMetric = base();
    (wrongMetric.panels[0]!.queries[0] as { metric: string }).metric = 'device.memory.percent';
    expect(issuesOf(wrongMetric)[0]?.message).toContain('catálogo');

    const wrongTarget = base();
    wrongTarget.panels[0]!.queries[0]!.target = { deviceId: 'cmdev1' };
    expect(issuesOf(wrongTarget)[0]?.message).toContain('interfaceId');

    const twoTargets = base();
    twoTargets.panels[0]!.queries[0]!.target = { interfaceId: 'a', deviceId: 'b' };
    expect(issuesOf(twoTargets)).not.toEqual([]);

    const badReducer = base();
    badReducer.panels[0]!.queries[0]!.reducer = 'sum';
    expect(issuesOf(badReducer)[0]?.path).toBe('$.panels[0].queries[0].reducer');
  });

  it('rejeita IDs de alvo com caracteres perigosos e variáveis não declaradas ou trocadas', () => {
    const injected = base();
    injected.panels[0]!.queries[0]!.target = { interfaceId: "x' OR 1=1 --" };
    expect(issuesOf(injected)[0]?.message).toContain('Identificador de alvo');

    const undeclared = base();
    undeclared.variables = [];
    expect(issuesOf(undeclared)[0]?.message).toContain('não declarada');

    const mismatched = base();
    mismatched.panels[0]!.queries[0]!.target = { interfaceId: '$device' };
    expect(issuesOf(mismatched)[0]?.message).toContain('não corresponde');
  });

  it('não permite histórico de métrica que só tem valor atual (nada de série inventada)', () => {
    const cpuSeries = base();
    cpuSeries.variables.push({ name: 'device', label: 'Equipamento' });
    cpuSeries.panels[0]!.queries = [{ refId: 'C', metric: 'device.cpu.percent', target: { deviceId: '$device' } }];
    expect(issuesOf(cpuSeries)[0]?.message).toContain('sem histórico');

    const statWithSeries = base();
    statWithSeries.panels[0]!.type = 'stat';
    expect(issuesOf(statWithSeries)[0]?.message).toContain('valor atual');
  });

  it('valida grade de 24 colunas, alturas e sobreposição', () => {
    const outside = base();
    outside.panels[0]!.gridPos = { x: 12, y: 0, w: 13, h: 8 };
    expect(issuesOf(outside)[0]?.message).toContain('24 colunas');

    const tooTall = base();
    tooTall.panels[0]!.gridPos.h = 50;
    expect(issuesOf(tooTall)).not.toEqual([]);

    const overlap = base();
    overlap.panels.push({ ...overlap.panels[0]!, id: 'outro', gridPos: { x: 10, y: 4, w: 4, h: 4 } });
    expect(issuesOf(overlap).some((issue) => issue.message.includes('Sobrepõe'))).toBe(true);

    const fractional = base();
    fractional.panels[0]!.gridPos.x = 1.5;
    expect(issuesOf(fractional)).not.toEqual([]);
  });

  it('limita painéis, consultas, unidades, textos e identificadores', () => {
    const many = base();
    many.panels = Array.from({ length: CHART_DASHBOARD_LIMITS.maxPanels + 1 }, (_, index) => ({
      ...base().panels[0]!,
      id: `p${index}`,
      gridPos: { x: 0, y: index * 8, w: 24, h: 8 },
    }));
    expect(issuesOf(many)[0]?.path).toBe('$.panels');

    const queries = base();
    queries.panels[0]!.queries = Array.from({ length: CHART_DASHBOARD_LIMITS.maxQueriesPerPanel + 1 }, (_, index) => ({
      refId: `Q${index}`,
      metric: 'interface.traffic.rx_bps' as const,
      target: { interfaceId: '$interface' },
    }));
    expect(issuesOf(queries)[0]?.path).toBe('$.panels[0].queries');

    const units = base();
    units.panels[0]!.queries.push(
      { refId: 'U', metric: 'interface.utilization.rx_percent', target: { interfaceId: '$interface' } },
      { refId: 'O', metric: 'interface.optical.rx_dbm', target: { interfaceId: '$interface' } },
    );
    expect(issuesOf(units)[0]?.message).toContain('unidades');

    const longTitle = base();
    longTitle.title = 'x'.repeat(500);
    expect(issuesOf(longTitle)[0]?.path).toBe('$.title');

    const control = base();
    control.panels[0]!.title = 'a\u0000b';
    expect(issuesOf(control)[0]?.message).toContain('controle');

    const badUid = base();
    badUid.uid = '../etc/passwd';
    expect(issuesOf(badUid)[0]?.path).toBe('$.uid');

    const repeatedRef = base();
    repeatedRef.panels[0]!.queries.push({ ...repeatedRef.panels[0]!.queries[0]! });
    expect(issuesOf(repeatedRef)[0]?.message).toContain('repetido');
  });

  it('rejeita entradas que não são objeto, versão errada, período e atualização inválidos', () => {
    expect(issuesOf(null)[0]?.path).toBe('$');
    expect(issuesOf([])[0]?.path).toBe('$');
    expect(issuesOf({ ...base(), schemaVersion: 3 })[0]?.path).toBe('$.schemaVersion');
    expect(issuesOf({ ...base(), time: { from: 'now-500d', to: 'now' } })[0]?.path).toBe('$.time');
    expect(issuesOf({ ...base(), refresh: '1s' })[0]?.path).toBe('$.refresh');
    expect(issuesOf({ ...base(), variables: [{ name: 'device', label: 'Eq', multi: true }] }).some((issue) => issue.path.endsWith('.multi'))).toBe(true);
  });
});

describe('expandPanelQueries', () => {
  const panel = base().panels[0]!;

  it('repete a consulta por valor da variável múltipla', () => {
    const expanded = expandPanelQueries(panel, { interface: ['if1', 'if2'] });
    expect(expanded.missing).toEqual([]);
    expect(expanded.queries.map((query) => [query.refId, query.sourceRefId, query.target.interfaceId])).toEqual([
      ['A_1', 'A', 'if1'],
      ['A_2', 'A', 'if2'],
    ]);
  });

  it('mantém o refId com um único valor e informa variável faltando', () => {
    expect(expandPanelQueries(panel, { interface: ['if1'] }).queries[0]?.refId).toBe('A');
    expect(expandPanelQueries(panel, {})).toEqual({ queries: [], missing: ['interface'], truncated: false });
  });

  it('descarta valores inválidos e corta acima do limite de comparação', () => {
    const expanded = expandPanelQueries(panel, { interface: ["x' or 1=1", ...Array.from({ length: 10 }, (_, index) => `if${index}`)] });
    expect(expanded.queries).toHaveLength(CHART_DASHBOARD_LIMITS.maxMultiValues);
    expect(expanded.truncated).toBe(true);
    expect(expanded.queries.every((query) => /^if\d$/.test(query.target.interfaceId ?? ''))).toBe(true);
  });

  it('lista as variáveis usadas pelos painéis', () => {
    expect(dashboardReferencedVariables(findChartDashboardTemplate('interface-visao-geral')!)).toEqual(['interface']);
    expect(dashboardReferencedVariables(findChartDashboardTemplate('equipamento-saude')!)).toEqual(['device']);
  });

  it('monta legendas', () => {
    expect(chartLegendText('RX {{target}}', 'Tráfego RX', 'GE0/0/1', true)).toBe('RX GE0/0/1');
    expect(chartLegendText(null, 'Tráfego RX', 'GE0/0/1', true)).toBe('Tráfego RX · GE0/0/1');
    expect(chartLegendText(null, 'Tráfego RX', 'GE0/0/1', false)).toBe('Tráfego RX');
  });
});

describe('repetição por variável e limites F3c', () => {
  const repeated = (): ChartDashboardDefinition => {
    const dashboard = base();
    dashboard.panels[0]!.repeat = { variable: 'interface' };
    return dashboard;
  };

  it('aceita painel repetido por variável múltipla declarada e preserva o campo', () => {
    const result = validateChartDashboard(repeated(), { nowMs: NOW });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard.panels[0]!.repeat).toEqual({ variable: 'interface' });
  });

  it('recusa repetição sobre variável não declarada, sem seleção múltipla ou fora da allowlist', () => {
    const undeclared = base();
    undeclared.variables = [];
    undeclared.panels[0]!.repeat = { variable: 'interface' };
    expect(issuesOf(undeclared).some((issue) => issue.path === '$.panels[0].repeat.variable')).toBe(true);

    const single = base();
    single.variables = [{ name: 'interface', label: 'Interfaces' }];
    single.panels[0]!.repeat = { variable: 'interface' };
    expect(issuesOf(single).some((issue) => issue.message.includes('seleção múltipla'))).toBe(true);

    const device = base();
    device.panels[0]!.repeat = { variable: 'device' as never };
    expect(issuesOf(device).some((issue) => issue.path === '$.panels[0].repeat.variable')).toBe(true);

    const extra = { ...repeated(), panels: [{ ...repeated().panels[0]!, repeat: { variable: 'interface', extra: true } }] };
    expect(issuesOf(extra).some((issue) => (issue.path ?? '').startsWith('$.panels[0].repeat.'))).toBe(true);
  });

  it('exige que todas as consultas do painel usem a variável repetida', () => {
    const literal = base();
    literal.panels[0]!.queries = [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if1' } }];
    literal.panels[0]!.repeat = { variable: 'interface' };
    expect(issuesOf(literal).some((issue) => issue.message.includes('Nenhuma consulta'))).toBe(true);

    const mixed = base();
    mixed.panels[0]!.queries.push({ refId: 'B', metric: 'interface.traffic.tx_bps', target: { interfaceId: 'if1' } });
    mixed.panels[0]!.repeat = { variable: 'interface' };
    expect(issuesOf(mixed).some((issue) => issue.message.includes('Todas as consultas'))).toBe(true);
  });

  it('mantém o teto de comparação (8) fora da repetição e sobe para 64 na variável repetida', () => {
    const many = Array.from({ length: 70 }, (_, index) => `if${index}`);
    expect(expandPanelQueries(base().panels[0]!, { interface: many }).queries).toHaveLength(CHART_DASHBOARD_LIMITS.maxMultiValues);
    // 64 valores na variável repetida; um único pedido leva no máximo 60 consultas (limite da F2).
    const expanded = expandPanelQueries(repeated().panels[0]!, { interface: many });
    expect(CHART_DASHBOARD_LIMITS.maxRepeatValues).toBe(64);
    expect(expanded.queries.length).toBeGreaterThan(CHART_DASHBOARD_LIMITS.maxMultiValues);
    expect(expanded.queries.length).toBeLessThanOrEqual(60);
    expect(expanded.queries).toHaveLength(60);
    expect(expanded.truncated).toBe(true);
  });

  it('aceita 512 painéis, 96 seções e grade até 640 linhas', () => {
    expect(CHART_DASHBOARD_LIMITS.maxPanels).toBe(512);
    expect(CHART_DASHBOARD_LIMITS.maxSections).toBe(96);
    expect(CHART_DASHBOARD_LIMITS.maxGridY).toBe(640);
    expect(CHART_DASHBOARD_LIMITS.maxExpandedPanels).toBe(512);
    const far = validateChartDashboard({ ...base(), panels: [{ ...base().panels[0]!, gridPos: { x: 0, y: 630, w: 24, h: 8 } }] }, { nowMs: NOW });
    expect(far.ok).toBe(true);
    const tooFar = validateChartDashboard({ ...base(), panels: [{ ...base().panels[0]!, gridPos: { x: 0, y: 641, w: 24, h: 8 } }] }, { nowMs: NOW });
    expect(tooFar.ok).toBe(false);
  });

  it('guarda cinco painéis repetidos (5 × 64 = 320 na tela) sem exceder o teto de expansão', () => {
    const panels = Array.from({ length: 5 }, (_, index) => ({ ...base().panels[0]!, id: `r${index}`, gridPos: { x: 0, y: index * 8, w: 24, h: 8 }, repeat: { variable: 'interface' as const } }));
    const result = validateChartDashboard({ ...base(), panels }, { nowMs: NOW });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard.panels.every((panel) => panel.repeat?.variable === 'interface')).toBe(true);
    expect(Math.min(panels.length * CHART_DASHBOARD_LIMITS.maxRepeatValues, CHART_DASHBOARD_LIMITS.maxExpandedPanels)).toBe(320);
  });
});
