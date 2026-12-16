/**
 * Edição de dashboards (F3b): operações tipadas sobre um rascunho, layout na grade de 24 colunas e histórico de
 * desfazer/refazer. É o MESMO motor para o editor manual e para geradores futuros (AION): qualquer alteração é uma
 * `ChartDraftOperation`; o resultado é validado com `validateChartDashboard` antes de gravar. Sem JSON Patch genérico.
 */
import {
  CHART_DASHBOARD_LIMITS,
  CHART_DASHBOARD_SCHEMA_VERSION,
  CHART_GRID_COLUMNS,
  type ChartCompareMode,
  type ChartDashboardDefinition,
  type ChartDashboardSection,
  type ChartDashboardTime,
  type ChartDashboardVariable,
  type ChartGaugeConfig,
  type ChartGridPos,
  type ChartPanelAggregate,
  type ChartPanelDefinition,
  type ChartPanelFieldConfig,
  type ChartPanelQuery,
  type ChartPanelRepeat,
  type ChartPanelType,
  type ChartRefreshInterval,
  type ChartWidgetConfig,
} from './chart-dashboard';

// ---------------------------------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------------------------------

type Placed = Pick<ChartPanelDefinition, 'id' | 'gridPos'>;

export function chartPanelsCollide(left: ChartGridPos, right: ChartGridPos): boolean {
  return left.x < right.x + right.w && right.x < left.x + left.w && left.y < right.y + right.h && right.y < left.y + left.h;
}

/** Limita posição e tamanho à grade e às alturas permitidas. */
export function clampChartGridPos(pos: ChartGridPos): ChartGridPos {
  const w = Math.min(CHART_GRID_COLUMNS, Math.max(1, Math.round(pos.w)));
  const h = Math.min(CHART_DASHBOARD_LIMITS.maxPanelHeight, Math.max(CHART_DASHBOARD_LIMITS.minPanelHeight, Math.round(pos.h)));
  const x = Math.min(CHART_GRID_COLUMNS - w, Math.max(0, Math.round(pos.x)));
  const y = Math.min(CHART_DASHBOARD_LIMITS.maxGridY, Math.max(0, Math.round(pos.y)));
  return { x, y, w, h };
}

/** Sobe cada painel até encostar em outro (como o Grafana), mantendo a ordem vertical. */
export function compactChartLayout<T extends Placed>(panels: readonly T[]): T[] {
  const order = [...panels].map((panel, index) => ({ panel, index })).sort((a, b) => a.panel.gridPos.y - b.panel.gridPos.y || a.panel.gridPos.x - b.panel.gridPos.x || a.index - b.index);
  const placed: Array<{ index: number; panel: T }> = [];
  for (const { panel, index } of order) {
    let pos = { ...panel.gridPos };
    while (pos.y > 0 && !placed.some((other) => chartPanelsCollide({ ...pos, y: pos.y - 1 }, other.panel.gridPos))) pos = { ...pos, y: pos.y - 1 };
    while (placed.some((other) => chartPanelsCollide(pos, other.panel.gridPos))) pos = { ...pos, y: pos.y + 1 };
    placed.push({ index, panel: { ...panel, gridPos: pos } });
  }
  return placed.sort((a, b) => a.index - b.index).map((item) => item.panel);
}

/**
 * Coloca um painel numa posição (mover ou redimensionar): o painel movido tem prioridade e os que colidem descem,
 * em cascata; depois a grade é compactada. Nunca deixa sobreposição.
 */
export function placeChartPanel<T extends Placed>(panels: readonly T[], id: string, target: ChartGridPos): T[] {
  const moved = panels.find((panel) => panel.id === id);
  if (!moved) return [...panels];
  const fixed: T = { ...moved, gridPos: clampChartGridPos(target) };
  const placed: T[] = [fixed];
  const others = panels
    .filter((panel) => panel.id !== id)
    .sort((a, b) => a.gridPos.y - b.gridPos.y || a.gridPos.x - b.gridPos.x);
  for (const panel of others) {
    const pos = { ...panel.gridPos };
    // Se o movido desceu sobre um painel que começa acima dele, o painel sobe para o espaço livre (troca de lugar).
    if (pos.y < fixed.gridPos.y && chartPanelsCollide(pos, fixed.gridPos)) {
      const above = { ...pos, y: Math.max(0, fixed.gridPos.y - pos.h) };
      if (!placed.some((other) => chartPanelsCollide(above, other.gridPos))) pos.y = above.y;
    }
    // Desce até não colidir com nada já posicionado (o movido tem prioridade).
    for (let collider = placed.find((other) => chartPanelsCollide(pos, other.gridPos)); collider; collider = placed.find((other) => chartPanelsCollide(pos, other.gridPos))) {
      pos.y = collider.gridPos.y + collider.gridPos.h;
    }
    placed.push({ ...panel, gridPos: pos });
  }
  const index = new Map(panels.map((panel, position) => [panel.id, position]));
  return compactChartLayout(placed.sort((a, b) => index.get(a.id)! - index.get(b.id)!));
}

/** Primeira posição livre (de cima para baixo, esquerda para direita) para um painel w×h. */
export function findFreeChartSlot(panels: readonly Placed[], w: number, h: number): ChartGridPos {
  const width = Math.min(CHART_GRID_COLUMNS, Math.max(1, w));
  for (let y = 0; y <= CHART_DASHBOARD_LIMITS.maxGridY; y += 1) {
    for (let x = 0; x + width <= CHART_GRID_COLUMNS; x += 1) {
      const pos = { x, y, w: width, h };
      if (!panels.some((panel) => chartPanelsCollide(pos, panel.gridPos))) return pos;
    }
  }
  return { x: 0, y: CHART_DASHBOARD_LIMITS.maxGridY, w: width, h };
}

/** Reorganiza na ordem pedida (a ordem define a prioridade de posição), preservando os tamanhos. */
export function reorderChartPanels<T extends Placed>(panels: readonly T[], orderedIds: readonly string[]): T[] {
  const byId = new Map(panels.map((panel) => [panel.id, panel]));
  const ordered = [...orderedIds.filter((id) => byId.has(id)).map((id) => byId.get(id)!), ...panels.filter((panel) => !orderedIds.includes(panel.id))];
  const placed: T[] = [];
  for (const panel of ordered) placed.push({ ...panel, gridPos: findFreeChartSlot(placed, panel.gridPos.w, panel.gridPos.h) });
  const index = new Map(panels.map((panel, position) => [panel.id, position]));
  return placed.sort((a, b) => index.get(a.id)! - index.get(b.id)!);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rascunho novo / painel novo
// ---------------------------------------------------------------------------------------------------------------------

export function nextChartPanelId(panels: readonly Placed[], base = 'painel'): string {
  const used = new Set(panels.map((panel) => panel.id));
  for (let index = 1; index < 1000; index += 1) {
    const id = `${base}-${index}`;
    if (!used.has(id)) return id;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function createChartPanel(type: ChartPanelType, panels: readonly Placed[]): ChartPanelDefinition {
  const id = nextChartPanelId(panels);
  const size = type === 'stat' ? { w: 6, h: 4 } : { w: 12, h: 8 };
  const gridPos = findFreeChartSlot(panels, size.w, size.h);
  const queries: ChartPanelQuery[] = type === 'stat'
    ? [{ refId: 'A', metric: 'device.cpu.percent', target: { deviceId: '$device' } }]
    : [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' }];
  return { id, type, title: type === 'stat' ? 'Novo indicador' : 'Novo gráfico', gridPos, queries };
}

/** Dashboard novo: variáveis de POP/equipamento/interface e um painel de tráfego. */
export function createBlankChartDashboard(title = 'Novo dashboard', uid = 'novo-dashboard'): ChartDashboardDefinition {
  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid,
    title,
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [
      { name: 'site', label: 'POP' },
      { name: 'device', label: 'Equipamento' },
      { name: 'interface', label: 'Interfaces', multi: true },
    ],
    panels: [
      {
        id: 'trafego',
        type: 'timeseries',
        title: 'Tráfego RX / TX',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [
          { refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
          { refId: 'TX', metric: 'interface.traffic.tx_bps', target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Operações
// ---------------------------------------------------------------------------------------------------------------------

export type ChartDraftOperation =
  | { op: 'set_title'; title: string }
  | { op: 'set_description'; description: string | null }
  | { op: 'set_time'; time: ChartDashboardTime }
  | { op: 'set_refresh'; refresh: ChartRefreshInterval | null }
  | { op: 'set_compare24h'; compare24h: boolean }
  | { op: 'set_variables'; variables: ChartDashboardVariable[] }
  | { op: 'add_section'; section: ChartDashboardSection }
  | { op: 'update_section'; sectionId: string; title?: string; description?: string | null; category?: string | null; collapsible?: boolean; collapsedByDefault?: boolean }
  | { op: 'remove_section'; sectionId: string }
  | { op: 'reorder_sections'; sectionIds: string[] }
  | { op: 'add_panel'; panel: ChartPanelDefinition }
  | {
      op: 'update_panel';
      panelId: string;
      title?: string;
      description?: string | null;
      type?: ChartPanelType;
      repeat?: ChartPanelRepeat | null;
      sectionId?: string | null;
      compare?: ChartCompareMode | null;
      time?: ChartDashboardTime | null;
      refresh?: ChartRefreshInterval | null | 'inherit';
      fieldConfig?: ChartPanelFieldConfig | null;
      gauge?: ChartGaugeConfig | null;
      widget?: ChartWidgetConfig | null;
    }
  | { op: 'set_panel_queries'; panelId: string; queries: ChartPanelQuery[] }
  | { op: 'set_panel_aggregates'; panelId: string; aggregates: ChartPanelAggregate[] }
  | { op: 'move_panel'; panelId: string; gridPos: ChartGridPos }
  | { op: 'remove_panel'; panelId: string }
  | { op: 'duplicate_panel'; panelId: string }
  | { op: 'reorder_panels'; panelIds: string[] };

/** Painéis do mesmo âmbito de seção (para compactar/mover sem colidir com outra seção). */
function sameSection(panel: ChartPanelDefinition, sectionId: string | undefined): boolean {
  return (panel.sectionId ?? '') === (sectionId ?? '');
}

/** Aplica `placeChartPanel` somente aos painéis da mesma seção e devolve a lista completa na ordem original. */
function placePanelInSection(panels: readonly ChartPanelDefinition[], id: string, target: ChartGridPos): ChartPanelDefinition[] {
  const moved = panels.find((panel) => panel.id === id);
  if (!moved) return [...panels];
  const scope = panels.filter((panel) => sameSection(panel, moved.sectionId));
  const placed = placeChartPanel(scope, id, target);
  const byId = new Map(placed.map((panel) => [panel.id, panel]));
  return panels.map((panel) => byId.get(panel.id) ?? panel);
}

function compactPanelSections(panels: readonly ChartPanelDefinition[]): ChartPanelDefinition[] {
  const result = [...panels];
  const sections = new Set(result.map((panel) => panel.sectionId ?? ''));
  for (const section of sections) {
    const scope = result.filter((panel) => sameSection(panel, section || undefined));
    const compacted = compactChartLayout(scope);
    const byId = new Map(compacted.map((panel) => [panel.id, panel]));
    for (let index = 0; index < result.length; index += 1) {
      const replaced = byId.get(result[index]!.id);
      if (replaced) result[index] = replaced;
    }
  }
  return result;
}

export type ChartDraftResult = { ok: true; dashboard: ChartDashboardDefinition } | { ok: false; message: string };

/**
 * Aplica UMA operação de forma estrutural (imutável). Não valida o dashboard inteiro: rascunhos intermediários podem
 * estar incompletos; a gravação exige `validateChartDashboard`. Falhas estruturais (painel inexistente, limite) recusam.
 */
export function applyChartDraftOperation(draft: ChartDashboardDefinition, operation: ChartDraftOperation): ChartDraftResult {
  const panels = draft.panels;
  const find = (id: string) => panels.find((panel) => panel.id === id);
  const missing = (id: string): ChartDraftResult => ({ ok: false, message: `Painel inexistente: ${id.slice(0, 32)}` });
  switch (operation.op) {
    case 'set_title':
      return { ok: true, dashboard: { ...draft, title: operation.title } };
    case 'set_description': {
      const { description: _old, ...rest } = draft;
      return { ok: true, dashboard: operation.description ? { ...rest, description: operation.description } : rest };
    }
    case 'set_time':
      return { ok: true, dashboard: { ...draft, time: { from: operation.time.from, to: operation.time.to } } };
    case 'set_refresh':
      return { ok: true, dashboard: { ...draft, refresh: operation.refresh } };
    case 'set_compare24h':
      return { ok: true, dashboard: { ...draft, compare24h: operation.compare24h } };
    case 'set_variables':
      return { ok: true, dashboard: { ...draft, variables: operation.variables.map((variable) => ({ ...variable })) } };
    case 'add_section': {
      const sections = draft.sections ?? [];
      if (sections.length >= CHART_DASHBOARD_LIMITS.maxSections) return { ok: false, message: `Limite de ${CHART_DASHBOARD_LIMITS.maxSections} seções.` };
      if (sections.some((section) => section.id === operation.section.id)) return { ok: false, message: 'Identificador de seção repetido.' };
      return { ok: true, dashboard: { ...draft, sections: [...sections, { ...operation.section }] } };
    }
    case 'update_section': {
      const sections = draft.sections ?? [];
      const current = sections.find((section) => section.id === operation.sectionId);
      if (!current) return { ok: false, message: 'Seção inexistente.' };
      const next: ChartDashboardSection = { ...current };
      if (operation.title !== undefined) next.title = operation.title;
      if (operation.description !== undefined) {
        if (operation.description) next.description = operation.description;
        else delete next.description;
      }
      if (operation.category !== undefined) {
        if (operation.category) next.category = operation.category;
        else delete next.category;
      }
      if (operation.collapsible !== undefined) next.collapsible = operation.collapsible;
      if (operation.collapsedByDefault !== undefined) next.collapsedByDefault = operation.collapsedByDefault;
      return { ok: true, dashboard: { ...draft, sections: sections.map((section) => (section.id === current.id ? next : section)) } };
    }
    case 'remove_section': {
      const sections = draft.sections ?? [];
      if (!sections.some((section) => section.id === operation.sectionId)) return { ok: false, message: 'Seção inexistente.' };
      const nextSections = sections.filter((section) => section.id !== operation.sectionId);
      const nextPanels = compactPanelSections(
        panels.map((panel) => {
          if (panel.sectionId !== operation.sectionId) return panel;
          const { sectionId: _sectionId, ...rest } = panel;
          return rest;
        }),
      );
      if (nextSections.length > 0) return { ok: true, dashboard: { ...draft, sections: nextSections, panels: nextPanels } };
      const { sections: _sections, ...withoutSections } = draft;
      return { ok: true, dashboard: { ...withoutSections, panels: nextPanels } };
    }
    case 'reorder_sections': {
      const sections = draft.sections ?? [];
      const byId = new Map(sections.map((section) => [section.id, section]));
      const ordered = [...operation.sectionIds.filter((id) => byId.has(id)).map((id) => byId.get(id)!), ...sections.filter((section) => !operation.sectionIds.includes(section.id))];
      return { ok: true, dashboard: { ...draft, sections: ordered } };
    }
    case 'add_panel': {
      if (panels.length >= CHART_DASHBOARD_LIMITS.maxPanels) return { ok: false, message: `Limite de ${CHART_DASHBOARD_LIMITS.maxPanels} painéis.` };
      const id = find(operation.panel.id) ? nextChartPanelId(panels) : operation.panel.id;
      const panel = { ...operation.panel, id, gridPos: clampChartGridPos(operation.panel.gridPos) };
      return { ok: true, dashboard: { ...draft, panels: placePanelInSection([...panels, panel], id, panel.gridPos) } };
    }
    case 'update_panel': {
      const current = find(operation.panelId);
      if (!current) return missing(operation.panelId);
      const next: ChartPanelDefinition = { ...current };
      if (operation.title !== undefined) next.title = operation.title;
      if (operation.type !== undefined) {
        next.type = operation.type;
        if (operation.type !== 'widget') delete next.widget;
        if (operation.type !== 'gauge') delete next.gauge;
        if (operation.type === 'widget') {
          next.queries = [];
          delete next.aggregates;
          delete next.repeat;
        }
      }
      if (operation.description !== undefined) {
        if (operation.description) next.description = operation.description;
        else delete next.description;
      }
      if (operation.repeat !== undefined) {
        if (operation.repeat) next.repeat = { variable: operation.repeat.variable };
        else delete next.repeat;
      }
      if (operation.sectionId !== undefined) {
        if (operation.sectionId) next.sectionId = operation.sectionId;
        else delete next.sectionId;
      }
      if (operation.compare !== undefined) {
        if (operation.compare) next.compare = operation.compare;
        else delete next.compare;
      }
      if (operation.time !== undefined) {
        if (operation.time) next.time = { from: operation.time.from, to: operation.time.to };
        else delete next.time;
      }
      if (operation.refresh !== undefined) {
        if (operation.refresh === 'inherit') delete next.refresh;
        else next.refresh = operation.refresh;
      }
      if (operation.fieldConfig !== undefined) {
        if (operation.fieldConfig) next.fieldConfig = JSON.parse(JSON.stringify(operation.fieldConfig)) as ChartPanelFieldConfig;
        else delete next.fieldConfig;
      }
      if (operation.gauge !== undefined) {
        if (operation.gauge) next.gauge = JSON.parse(JSON.stringify(operation.gauge)) as ChartGaugeConfig;
        else delete next.gauge;
      }
      if (operation.widget !== undefined) {
        if (operation.widget) next.widget = JSON.parse(JSON.stringify(operation.widget)) as ChartWidgetConfig;
        else delete next.widget;
      }
      if (operation.sectionId !== undefined && (current.sectionId ?? '') !== (operation.sectionId ?? '')) {
        const others = compactPanelSections(panels.filter((panel) => panel.id !== current.id));
        const scope = others.filter((panel) => sameSection(panel, next.sectionId));
        const placed: ChartPanelDefinition = { ...next, gridPos: findFreeChartSlot(scope, next.gridPos.w, next.gridPos.h) };
        return {
          ok: true,
          dashboard: {
            ...draft,
            panels: panels.map((panel) => (panel.id === current.id ? placed : others.find((item) => item.id === panel.id) ?? panel)),
          },
        };
      }
      return {
        ok: true,
        dashboard: {
          ...draft,
          panels: panels.map((panel) => (panel.id === current.id ? next : panel)),
        },
      };
    }
    case 'set_panel_queries': {
      if (!find(operation.panelId)) return missing(operation.panelId);
      if (operation.queries.length > CHART_DASHBOARD_LIMITS.maxQueriesPerPanel) return { ok: false, message: `Limite de ${CHART_DASHBOARD_LIMITS.maxQueriesPerPanel} consultas.` };
      return {
        ok: true,
        dashboard: { ...draft, panels: panels.map((panel) => (panel.id === operation.panelId ? { ...panel, queries: operation.queries.map((query) => ({ ...query, target: { ...query.target } })) } : panel)) },
      };
    }
    case 'set_panel_aggregates': {
      if (!find(operation.panelId)) return missing(operation.panelId);
      if (operation.aggregates.length > CHART_DASHBOARD_LIMITS.maxQueriesPerPanel) return { ok: false, message: `Limite de ${CHART_DASHBOARD_LIMITS.maxQueriesPerPanel} agregações.` };
      return {
        ok: true,
        dashboard: {
          ...draft,
          panels: panels.map((panel) => {
            if (panel.id !== operation.panelId) return panel;
            if (operation.aggregates.length === 0) {
              const { aggregates: _aggregates, ...rest } = panel;
              return rest;
            }
            return { ...panel, aggregates: operation.aggregates.map((item) => ({ ...item, sources: item.sources.map((source) => ({ ...source })) })) };
          }),
        },
      };
    }
    case 'move_panel':
      if (!find(operation.panelId)) return missing(operation.panelId);
      return { ok: true, dashboard: { ...draft, panels: placePanelInSection(panels, operation.panelId, operation.gridPos) } };
    case 'remove_panel':
      if (!find(operation.panelId)) return missing(operation.panelId);
      return { ok: true, dashboard: { ...draft, panels: compactPanelSections(panels.filter((panel) => panel.id !== operation.panelId)) } };
    case 'duplicate_panel': {
      const source = find(operation.panelId);
      if (!source) return missing(operation.panelId);
      if (panels.length >= CHART_DASHBOARD_LIMITS.maxPanels) return { ok: false, message: `Limite de ${CHART_DASHBOARD_LIMITS.maxPanels} painéis.` };
      const copy: ChartPanelDefinition = {
        ...source,
        id: nextChartPanelId(panels, source.id.replace(/-\d+$/, '').slice(0, 24) || 'painel'),
        title: `${source.title} (cópia)`.slice(0, CHART_DASHBOARD_LIMITS.maxTitleLength),
        gridPos: { ...source.gridPos, y: source.gridPos.y + source.gridPos.h },
        queries: source.queries.map((query) => ({ ...query, target: { ...query.target } })),
        ...(source.aggregates ? { aggregates: source.aggregates.map((item) => ({ ...item, sources: item.sources.map((s) => ({ ...s })) })) } : {}),
        ...(source.fieldConfig ? { fieldConfig: JSON.parse(JSON.stringify(source.fieldConfig)) } : {}),
        ...(source.gauge ? { gauge: JSON.parse(JSON.stringify(source.gauge)) } : {}),
        ...(source.widget ? { widget: JSON.parse(JSON.stringify(source.widget)) } : {}),
      };
      return { ok: true, dashboard: { ...draft, panels: placePanelInSection([...panels, copy], copy.id, copy.gridPos) } };
    }
    case 'reorder_panels': {
      const result = [...panels];
      const sections = new Set(panels.map((panel) => panel.sectionId ?? ''));
      for (const section of sections) {
        const scope = panels.filter((panel) => (panel.sectionId ?? '') === section);
        const ordered = operation.panelIds.filter((id) => scope.some((panel) => panel.id === id));
        if (ordered.length === 0) continue;
        const reordered = reorderChartPanels(scope, ordered);
        const byId = new Map(reordered.map((panel) => [panel.id, panel]));
        for (let index = 0; index < result.length; index += 1) {
          const replaced = byId.get(result[index]!.id);
          if (replaced) result[index] = replaced;
        }
      }
      return { ok: true, dashboard: { ...draft, panels: result } };
    }
    default:
      return { ok: false, message: 'Operação desconhecida.' };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Desfazer / refazer
// ---------------------------------------------------------------------------------------------------------------------

export const CHART_EDIT_HISTORY_LIMIT = 100;

export interface ChartEditHistory<T> {
  past: T[];
  present: T;
  future: T[];
}

export function createChartEditHistory<T>(present: T): ChartEditHistory<T> {
  return { past: [], present, future: [] };
}

/** Novo estado: entra no histórico e apaga o "refazer". Estados iguais (mesma referência) são ignorados. */
export function pushChartEdit<T>(history: ChartEditHistory<T>, next: T, limit = CHART_EDIT_HISTORY_LIMIT): ChartEditHistory<T> {
  if (next === history.present) return history;
  const past = [...history.past, history.present];
  return { past: past.slice(Math.max(0, past.length - limit)), present: next, future: [] };
}

export function undoChartEdit<T>(history: ChartEditHistory<T>): ChartEditHistory<T> {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return history;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redoChartEdit<T>(history: ChartEditHistory<T>): ChartEditHistory<T> {
  const [next, ...future] = history.future;
  if (next === undefined) return history;
  return { past: [...history.past, history.present], present: next, future };
}
