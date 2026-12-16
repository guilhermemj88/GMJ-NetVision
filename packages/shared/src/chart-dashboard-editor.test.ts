import { describe, expect, it } from 'vitest';
import { CHART_DASHBOARD_LIMITS, validateChartDashboard, type ChartDashboardDefinition, type ChartPanelDefinition } from './chart-dashboard';
import { CHART_DASHBOARD_TEMPLATES } from './chart-dashboard-templates';
import {
  applyChartDraftOperation,
  chartPanelsCollide,
  clampChartGridPos,
  compactChartLayout,
  createBlankChartDashboard,
  createChartEditHistory,
  createChartPanel,
  findFreeChartSlot,
  placeChartPanel,
  pushChartEdit,
  redoChartEdit,
  reorderChartPanels,
  undoChartEdit,
} from './chart-dashboard-editor';
import {
  CHART_DASHBOARD_EXPORT_KIND,
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardUidFromTitle,
  exportChartDashboard,
  parseChartDashboardImport,
  utf8ByteLength,
} from './chart-dashboard-records';

const NOW = Date.parse('2026-12-13T12:00:00Z');
const template = CHART_DASHBOARD_TEMPLATES[0]!;

function noOverlap(panels: readonly Pick<ChartPanelDefinition, 'gridPos'>[]) {
  for (let i = 0; i < panels.length; i += 1) {
    for (let j = i + 1; j < panels.length; j += 1) {
      if (chartPanelsCollide(panels[i]!.gridPos, panels[j]!.gridPos)) return false;
    }
  }
  return true;
}

const box = (id: string, x: number, y: number, w: number, h: number) => ({ id, gridPos: { x, y, w, h } });

describe('layout', () => {
  it('limita posição/tamanho à grade de 24 colunas e às alturas', () => {
    expect(clampChartGridPos({ x: 30, y: -5, w: 40, h: 99 })).toEqual({ x: 0, y: 0, w: 24, h: 20 });
    expect(clampChartGridPos({ x: 20, y: 1.6, w: 8, h: 1 })).toEqual({ x: 16, y: 2, w: 8, h: 2 });
  });

  it('compacta para cima sem sobrepor', () => {
    const result = compactChartLayout([box('a', 0, 5, 12, 4), box('b', 12, 9, 12, 4), box('c', 0, 20, 24, 3)]);
    expect(result.map((panel) => [panel.id, panel.gridPos.y])).toEqual([['a', 0], ['b', 0], ['c', 4]]);
    expect(noOverlap(result)).toBe(true);
  });

  it('mover para cima de outro painel empurra o outro para baixo (sem sobreposição)', () => {
    const panels = [box('a', 0, 0, 24, 8), box('b', 0, 8, 12, 6), box('c', 12, 8, 12, 6)];
    const moved = placeChartPanel(panels, 'c', { x: 0, y: 0, w: 24, h: 6 });
    expect(moved.find((panel) => panel.id === 'c')!.gridPos).toEqual({ x: 0, y: 0, w: 24, h: 6 });
    expect(moved.find((panel) => panel.id === 'a')!.gridPos.y).toBe(6);
    expect(noOverlap(moved)).toBe(true);
  });

  it('redimensionar alarga e reorganiza; arrastar para baixo troca a ordem', () => {
    const panels = [box('a', 0, 0, 12, 8), box('b', 12, 0, 12, 8)];
    const wide = placeChartPanel(panels, 'a', { x: 0, y: 0, w: 24, h: 8 });
    expect(wide.find((panel) => panel.id === 'b')!.gridPos.y).toBe(8);
    expect(noOverlap(wide)).toBe(true);
    const stacked = [box('a', 0, 0, 24, 4), box('b', 0, 4, 24, 4)];
    const swapped = placeChartPanel(stacked, 'a', { x: 0, y: 6, w: 24, h: 4 });
    expect(swapped.find((panel) => panel.id === 'b')!.gridPos.y).toBe(0);
    expect(swapped.find((panel) => panel.id === 'a')!.gridPos.y).toBe(4);
  });

  it('sobreposição é impossível em sequências aleatórias de movimentos', () => {
    let panels = template.panels.map((panel) => ({ id: panel.id, gridPos: { ...panel.gridPos } }));
    let seed = 7;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % max;
    };
    for (let step = 0; step < 300; step += 1) {
      const target = panels[rand(panels.length)]!;
      panels = placeChartPanel(panels, target.id, { x: rand(24), y: rand(30), w: 1 + rand(24), h: 2 + rand(19) });
      expect(noOverlap(panels)).toBe(true);
      expect(panels.every((panel) => panel.gridPos.x + panel.gridPos.w <= 24)).toBe(true);
    }
  });

  it('encontra posição livre e reordena preservando tamanhos', () => {
    expect(findFreeChartSlot([box('a', 0, 0, 12, 8)], 12, 8)).toEqual({ x: 12, y: 0, w: 12, h: 8 });
    const reordered = reorderChartPanels([box('a', 0, 0, 24, 4), box('b', 0, 4, 24, 6)], ['b', 'a']);
    expect(reordered.map((panel) => [panel.id, panel.gridPos.y, panel.gridPos.h])).toEqual([['a', 6, 4], ['b', 0, 6]]);
  });
});

describe('operações de rascunho', () => {
  const draft = (): ChartDashboardDefinition => structuredClone(template) as ChartDashboardDefinition;

  it('adiciona painel numa posição livre, com id único, e o resultado continua válido', () => {
    const base = draft();
    const panel = createChartPanel('timeseries', base.panels);
    const result = applyChartDraftOperation(base, { op: 'add_panel', panel });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dashboard.panels).toHaveLength(base.panels.length + 1);
    expect(noOverlap(result.dashboard.panels)).toBe(true);
    expect(validateChartDashboard({ ...result.dashboard, readOnly: false }, { nowMs: NOW }).ok).toBe(true);
    // Imutável: o rascunho original não mudou.
    expect(base.panels).toHaveLength(4);
  });

  it('remove, duplica, renomeia, troca período e métricas', () => {
    let current = draft();
    const apply = (operation: Parameters<typeof applyChartDraftOperation>[1]) => {
      const result = applyChartDraftOperation(current, operation);
      if (!result.ok) throw new Error(result.message);
      current = result.dashboard;
    };
    apply({ op: 'remove_panel', panelId: 'erros-descartes' });
    apply({ op: 'duplicate_panel', panelId: 'trafego' });
    apply({ op: 'update_panel', panelId: 'trafego', title: 'Uplinks', description: 'Tráfego dos uplinks' });
    apply({ op: 'set_time', time: { from: 'now-7d', to: 'now' } });
    apply({ op: 'set_title', title: 'Meu dashboard' });
    apply({ op: 'set_panel_queries', panelId: 'utilizacao', queries: [{ refId: 'U', metric: 'interface.utilization.rx_percent', target: { interfaceId: '$interface' } }] });
    expect(current.panels.map((panel) => panel.id)).toEqual(['trafego', 'utilizacao', 'optica', 'trafego-1']);
    expect(current.panels.find((panel) => panel.id === 'trafego-1')!.title).toBe('Tráfego RX / TX (cópia)');
    expect(current.time).toEqual({ from: 'now-7d', to: 'now' });
    expect(noOverlap(current.panels)).toBe(true);
    expect(validateChartDashboard({ ...current, readOnly: false }, { nowMs: NOW }).ok).toBe(true);
  });

  it('recusa painel inexistente e limites, sem alterar o rascunho', () => {
    const base = draft();
    expect(applyChartDraftOperation(base, { op: 'remove_panel', panelId: 'nao-existe' })).toMatchObject({ ok: false });
    const full = { ...base, panels: Array.from({ length: CHART_DASHBOARD_LIMITS.maxPanels }, (_, index) => ({ ...base.panels[0]!, id: `p${index}`, gridPos: { x: 0, y: index * 8, w: 24, h: 8 } })) };
    expect(applyChartDraftOperation(full, { op: 'add_panel', panel: createChartPanel('stat', full.panels) })).toMatchObject({ ok: false });
    expect(applyChartDraftOperation(base, { op: 'set_panel_queries', panelId: 'trafego', queries: Array.from({ length: CHART_DASHBOARD_LIMITS.maxQueriesPerPanel + 1 }, (_, index) => ({ refId: `Q${index}`, metric: 'interface.traffic.rx_bps' as const, target: { interfaceId: '$interface' } })) })).toMatchObject({ ok: false });
    expect(applyChartDraftOperation(base, { op: 'nope' } as never)).toMatchObject({ ok: false });
  });

  it('dashboard em branco e painel stat já nascem válidos (stat só com valor atual)', () => {
    const blank = createBlankChartDashboard('Teste', 'teste');
    expect(validateChartDashboard(blank, { nowMs: NOW }).ok).toBe(true);
    const stat = applyChartDraftOperation(blank, { op: 'add_panel', panel: createChartPanel('stat', blank.panels) });
    expect(stat.ok).toBe(true);
    if (!stat.ok) return;
    const withDevice = { ...stat.dashboard, variables: [...stat.dashboard.variables] };
    expect(validateChartDashboard(withDevice, { nowMs: NOW }).ok).toBe(true);
  });
});

describe('desfazer / refazer', () => {
  it('percorre o histórico e um novo estado apaga o refazer', () => {
    let history = createChartEditHistory('a');
    history = pushChartEdit(history, 'b');
    history = pushChartEdit(history, 'c');
    history = undoChartEdit(history);
    expect(history.present).toBe('b');
    history = undoChartEdit(history);
    expect(history.present).toBe('a');
    expect(undoChartEdit(history)).toBe(history);
    history = redoChartEdit(history);
    expect(history.present).toBe('b');
    history = pushChartEdit(history, 'd');
    expect(history.future).toEqual([]);
    expect(redoChartEdit(history)).toBe(history);
  });

  it('limita o tamanho do histórico', () => {
    let history = createChartEditHistory(0);
    for (let index = 1; index <= 150; index += 1) history = pushChartEdit(history, index);
    expect(history.past).toHaveLength(100);
    expect(history.past[0]).toBe(50);
  });
});

describe('importação e exportação', () => {
  it('exporta sem somente leitura e reimporta igual', () => {
    const exported = exportChartDashboard(template, NOW);
    expect(exported.kind).toBe(CHART_DASHBOARD_EXPORT_KIND);
    expect('readOnly' in exported.dashboard).toBe(false);
    const result = parseChartDashboardImport(JSON.stringify(exported), { nowMs: NOW });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard).toEqual(exported.dashboard);
  });

  it('aceita a definição pura', () => {
    const result = parseChartDashboardImport(JSON.stringify(template), { nowMs: NOW });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dashboard.readOnly).toBeUndefined();
  });

  it.each([
    ['vazio', '   ', 'vazio'],
    ['JSON quebrado', '{"schemaVersion": 1,', 'JSON inválido'],
    ['array', '[1,2]', 'objeto'],
    ['número', '42', 'objeto'],
  ])('recusa %s', (_name, text, message) => {
    const result = parseChartDashboardImport(text, { nowMs: NOW });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.message).toContain(message);
  });

  it('recusa arquivo grande antes do parse', () => {
    const huge = JSON.stringify({ ...template, description: 'x'.repeat(CHART_DASHBOARD_STORAGE_LIMITS.maxImportBytes) });
    const result = parseChartDashboardImport(huge, { nowMs: NOW });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]!.message).toContain('KiB');
  });

  it('recusa envelope estranho, __proto__, SQL e scripts sem ecoar o conteúdo', () => {
    const envelope = parseChartDashboardImport(JSON.stringify({ kind: 'grafana', exportVersion: 1, dashboard: template, extra: 1 }), { nowMs: NOW });
    expect(envelope.ok).toBe(false);
    if (!envelope.ok) expect(envelope.issues.map((issue) => issue.path)).toEqual(expect.arrayContaining(['$.kind', '$.extra']));

    const polluted = `{"__proto__":{"isAdmin":true},${JSON.stringify(template).slice(1)}`;
    const pollution = parseChartDashboardImport(polluted, { nowMs: NOW });
    expect(pollution.ok).toBe(false);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();

    const malicious = structuredClone(template) as unknown as Record<string, unknown> & { panels: Array<Record<string, unknown>> };
    malicious.panels[0]!.queries = [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: "1'; DROP TABLE \"ChartDashboard\"; --" } }];
    malicious.panels[1]!.title = '<script>alert(1)</script>';
    (malicious.panels[2] as Record<string, unknown>).sql = 'SELECT * FROM "User"';
    const result = parseChartDashboardImport(JSON.stringify({ kind: CHART_DASHBOARD_EXPORT_KIND, exportVersion: 1, dashboard: malicious }), { nowMs: NOW });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = JSON.stringify(result.issues);
      expect(text).not.toContain('DROP');
      expect(text).not.toContain('SELECT');
      expect(result.issues.map((issue) => issue.path)).toEqual(expect.arrayContaining(['$.dashboard.panels[0].queries[0].target', '$.dashboard.panels[2].sql']));
    }
  });

  it('recusa histórico inventado de CPU vindo de importação', () => {
    const fake = structuredClone(template) as ChartDashboardDefinition;
    fake.variables.push({ name: 'device', label: 'Eq' } as never);
    fake.panels[0]!.queries = [{ refId: 'C', metric: 'device.cpu.percent', target: { deviceId: '$device' } }];
    expect(parseChartDashboardImport(JSON.stringify(fake), { nowMs: NOW }).ok).toBe(false);
  });

  it('gera uid seguro a partir do título e mede bytes UTF-8', () => {
    expect(chartDashboardUidFromTitle('Tráfego — POP Vitória!', 'Ab12')).toBe('trafego-pop-vitoria-ab12');
    expect(chartDashboardUidFromTitle('###', 'x9')).toBe('dashboard-x9');
    expect(utf8ByteLength('aé€😀')).toBe(1 + 2 + 3 + 4);
  });
});

describe('repetição por variável nas operações (F3c)', () => {
  it('define e limpa a repetição com update_panel e a cópia conserva o campo', () => {
    const blank = createBlankChartDashboard('Repetir', 'repetir');
    const set = applyChartDraftOperation(blank, { op: 'update_panel', panelId: 'trafego', repeat: { variable: 'interface' } });
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(set.dashboard.panels[0]!.repeat).toEqual({ variable: 'interface' });
    expect(validateChartDashboard(set.dashboard, { nowMs: NOW }).ok).toBe(true);
    const copy = applyChartDraftOperation(set.dashboard, { op: 'duplicate_panel', panelId: 'trafego' });
    expect(copy.ok).toBe(true);
    if (copy.ok) expect(copy.dashboard.panels.filter((panel) => panel.repeat?.variable === 'interface')).toHaveLength(2);
    const cleared = applyChartDraftOperation(set.dashboard, { op: 'update_panel', panelId: 'trafego', repeat: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.dashboard.panels[0]!.repeat).toBeUndefined();
  });

  it('período e atualização próprios do painel: define, herda, desliga e a cópia conserva', () => {
    const blank = createBlankChartDashboard('Por painel', 'por-painel');
    const set = applyChartDraftOperation(blank, {
      op: 'update_panel',
      panelId: 'trafego',
      time: { from: 'now-6h', to: 'now' },
      refresh: '5m',
    });
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(set.dashboard.panels[0]!.time).toEqual({ from: 'now-6h', to: 'now' });
    expect(set.dashboard.panels[0]!.refresh).toBe('5m');
    expect(validateChartDashboard(set.dashboard, { nowMs: NOW }).ok).toBe(true);
    const copy = applyChartDraftOperation(set.dashboard, { op: 'duplicate_panel', panelId: 'trafego' });
    expect(copy.ok).toBe(true);
    if (copy.ok) {
      const duplicated = copy.dashboard.panels.find((panel) => panel.id !== 'trafego')!;
      expect(duplicated.time).toEqual({ from: 'now-6h', to: 'now' });
      expect(duplicated.refresh).toBe('5m');
    }
    const disabled = applyChartDraftOperation(set.dashboard, { op: 'update_panel', panelId: 'trafego', refresh: null });
    expect(disabled.ok).toBe(true);
    if (disabled.ok) expect(disabled.dashboard.panels[0]!.refresh).toBeNull();
    const inherit = applyChartDraftOperation(set.dashboard, { op: 'update_panel', panelId: 'trafego', time: null, refresh: 'inherit' });
    expect(inherit.ok).toBe(true);
    if (inherit.ok) {
      expect(inherit.dashboard.panels[0]!.time).toBeUndefined();
      expect(inherit.dashboard.panels[0]!.refresh).toBeUndefined();
    }
  });

  it('recusa painéis além do limite de 512 sem alterar o rascunho', () => {
    const draft = createBlankChartDashboard('Muitos', 'muitos');
    const full = {
      ...draft,
      panels: Array.from({ length: CHART_DASHBOARD_LIMITS.maxPanels }, (_, index) => ({
        ...createChartPanel('stat', draft.panels.slice(0, index)),
        id: `p${index}`,
        gridPos: { x: (index % 2) * 12, y: Math.floor(index / 2) * 8, w: 12, h: 8 },
      })),
    };
    const result = applyChartDraftOperation(full, { op: 'add_panel', panel: createChartPanel('stat', full.panels) });
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.message).toContain('512');
    expect(full.panels).toHaveLength(CHART_DASHBOARD_LIMITS.maxPanels);
  });
});
