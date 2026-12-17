/**
 * Montagem TEMPORÁRIA dos painéis no navegador (nada é gravado; a persistência é a F3b).
 *
 * Modo «separado» (padrão): um painel por alvo (interface/peer) e por métrica; RX e TX da mesma interface ficam juntos.
 * Modo «comparar»: os painéis do dashboard como são, com as interfaces sobrepostas (limite de comparação do contrato).
 * Funções puras: nada aqui consulta a API.
 */
import {
  CHART_DASHBOARD_LIMITS,
  chartMetricDefinition,
  expandPanelQueries,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardTime,
  type ChartRefreshInterval,
  type ChartPanelDefinition,
  type ChartPanelQuery,
  type ChartPanelTarget,
  type ChartUnit,
  type ChartVariableName,
  type ChartVariableValues,
} from '@gmj/shared';

export type ChartViewMode = 'separate' | 'compare';

/** Teto de alvos no modo separado. Cada painel consulta só quando aparece na tela, com concorrência limitada. */
export const CHART_SEPARATE_MAX_TARGETS = 64;
export const CHART_GRID_UNITS = 24;
export const CHART_COLUMN_CHOICES = [1, 2, 3] as const;

const VARIABLE_REF = /^\$(site|device|interface|bgpPeer)$/;

/** Métrica sem a direção: `interface.errors.rx` e `.tx` são a mesma família. */
export function chartMetricFamily(metric: string): string {
  return metric.replace(/\.(rx|tx)(_[a-z]+)?$/, '');
}

const FAMILY_LABEL: Record<string, string> = {
  'interface.traffic': 'Tráfego RX / TX',
  'interface.utilization': 'Utilização RX / TX',
  'interface.errors': 'Erros RX / TX',
  'interface.discards': 'Descartes RX / TX',
  'interface.optical': 'Potência óptica RX / TX',
  'virtual_interface.traffic': 'Tráfego RX / TX',
};

export function chartFamilyLabel(family: string): string {
  return FAMILY_LABEL[family] ?? chartMetricDefinition(family)?.label ?? family;
}

const UNIT_LABEL: Record<ChartUnit, string> = {
  bps: 'bps', percent: '%', dBm: 'dBm', count: 'contagem', seconds: 'tempo', prefixes: 'prefixos', sessions: 'sessões',
};

export function chartUnitsText(panel: ChartPanelDefinition): string {
  const units = [
    ...panel.queries.map((query) => chartMetricDefinition(query.metric)?.unit),
    ...(panel.aggregates ?? []).map((aggregate) => chartMetricDefinition(aggregate.metric)?.unit),
  ].filter((unit): unit is ChartUnit => Boolean(unit));
  return [...new Set(units)].map((unit) => UNIT_LABEL[unit]).join(' · ');
}

/** Famílias presentes no dashboard, na ordem em que aparecem (para o seletor «Métricas»). */
export function dashboardFamilies(dashboard: ChartDashboardDefinition): string[] {
  return [...new Set(dashboard.panels.flatMap((panel) => panel.queries.map((query) => chartMetricFamily(query.metric))))];
}

export interface ChartPanelIdentity {
  device: string | null;
  target: string | null;
  description: string | null;
}

export interface ChartPanelInstance {
  /** Estável entre renderizações: usado para remover, duplicar e reordenar. */
  key: string;
  panel: ChartPanelDefinition;
  /** Alvo único deste painel no modo separado. */
  targetId: string | null;
  /** O painel nasceu da separação de um painel do dashboard. */
  split: boolean;
  identity: ChartPanelIdentity | null;
}

/** `"100GE0/0/1 (UPLINK OPERADORA)"` → nome e descrição. */
export function splitOptionText(text: string): { name: string; description: string | null } {
  const match = /^(.*?) \((.*)\)$/.exec(text);
  return match ? { name: match[1]!, description: match[2]! } : { name: text, description: null };
}

export interface ChartInstanceOptions {
  mode: ChartViewMode;
  values: ChartVariableValues;
  labels: Partial<Record<ChartVariableName, Record<string, string>>>;
  /** Famílias escondidas no seletor «Métricas». */
  hiddenFamilies?: ReadonlySet<string>;
}

interface Expanded {
  targetKey: keyof ChartPanelTarget;
  targetId: string | null;
  query: ChartPanelQuery;
  fromVariable: boolean;
}

function expandQuery(query: ChartPanelQuery, values: ChartVariableValues): Expanded[] {
  const [targetKey, raw] = Object.entries(query.target)[0] as [keyof ChartPanelTarget, string];
  const reference = VARIABLE_REF.exec(raw);
  if (!reference) return [{ targetKey, targetId: raw, query, fromVariable: false }];
  const selected = values[reference[1] as ChartVariableName] ?? [];
  if (!selected.length) return [{ targetKey, targetId: null, query, fromVariable: true }];
  return selected.slice(0, CHART_SEPARATE_MAX_TARGETS).map((id) => ({ targetKey, targetId: id, query, fromVariable: true }));
}

/** Legenda sem o nome do alvo: o painel já diz de quem é. */
function shortLegend(query: ChartPanelQuery): ChartPanelQuery {
  if (!query.legend) return query;
  const legend = query.legend.replace(/\{\{\s*target\s*\}\}/g, '').trim();
  return { ...query, legend: legend || (chartMetricDefinition(query.metric)?.label ?? query.metric) };
}

export interface ChartPanelInstances {
  instances: ChartPanelInstance[];
  /** A seleção atual produziria mais painéis do que o teto da tela (`maxExpandedPanels`). */
  truncated: boolean;
}

export function buildPanelInstancesReport(dashboard: ChartDashboardDefinition, options: ChartInstanceOptions): ChartPanelInstances {
  const hidden = options.hiddenFamilies ?? new Set<string>();
  const panels = dashboard.panels
    .map((panel) => ({ ...panel, queries: panel.queries.filter((query) => !hidden.has(chartMetricFamily(query.metric))) }))
    .filter((panel) => panel.type === 'widget' || panel.queries.length > 0 || (panel.aggregates?.length ?? 0) > 0);
  const whole = (panel: ChartPanelDefinition): ChartPanelInstance => ({ key: panel.id, panel, targetId: null, split: false, identity: null });
  if (options.mode === 'compare') return { instances: panels.map(whole), truncated: false };

  const device = options.values.device?.[0];
  const deviceName = device ? options.labels.device?.[device] ?? null : null;
  const fixed: ChartPanelInstance[] = [];
  const perTarget = new Map<string, ChartPanelInstance[]>();

  for (const panel of panels) {
    const expanded = panel.queries.flatMap((query) => expandQuery(query, options.values));
    const targeted = expanded.filter((item) => item.targetId !== null);
    const groups = new Map<string, Expanded[]>();
    for (const item of targeted) {
      const key = `${item.targetId}|${chartMetricFamily(item.query.metric)}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    const perInterface = targeted.some((item) => item.fromVariable && item.targetKey !== 'deviceId');
    // Sem seleção, ou só alvos fixos (escolha de quem montou o dashboard): o painel fica como está.
    if (!groups.size || !targeted.some((item) => item.fromVariable) || (groups.size === 1 && !perInterface)) {
      fixed.push(whole(panel));
      continue;
    }
    for (const items of groups.values()) {
      const first = items[0]!;
      const targetId = first.targetId!;
      const family = chartMetricFamily(first.query.metric);
      const variable = first.targetKey === 'interfaceId' ? 'interface' : first.targetKey === 'bgpPeerId' ? 'bgpPeer' : 'device';
      const text = options.labels[variable]?.[targetId] ?? null;
      const parsed = text ? splitOptionText(text) : null;
      const key = `${panel.id}|${family}|${targetId}`;
      const instance: ChartPanelInstance = {
        key,
        panel: {
          ...panel,
          id: key,
          title: first.fromVariable ? chartFamilyLabel(family) : panel.title,
          gridPos: { ...panel.gridPos, h: Math.max(panel.gridPos.h, 7) },
          queries: items.map((item) => ({ ...(item.fromVariable ? shortLegend(item.query) : item.query), target: { [item.targetKey]: targetId } })),
        },
        targetId,
        split: true,
        identity: parsed ? { device: deviceName, target: parsed.name, description: parsed.description } : null,
      };
      perTarget.set(targetId, [...(perTarget.get(targetId) ?? []), instance]);
    }
  }

  // Ordem das interfaces = ordem da seleção; alvos fixos (rascunhos) mantêm a ordem em que aparecem.
  const selected = [...(options.values.interface ?? []), ...(options.values.bgpPeer ?? [])];
  const rank = (id: string) => (selected.includes(id) ? selected.indexOf(id) : selected.length);
  const targets = [...perTarget.keys()].sort((left, right) => rank(left) - rank(right));
  const instances = [...fixed, ...targets.flatMap((id) => perTarget.get(id)!)];
  const limit = CHART_DASHBOARD_LIMITS.maxExpandedPanels;
  if (instances.length > limit) return { instances: instances.slice(0, limit), truncated: true };
  return { instances, truncated: false };
}

export function buildPanelInstances(dashboard: ChartDashboardDefinition, options: ChartInstanceOptions): ChartPanelInstance[] {
  return buildPanelInstancesReport(dashboard, options).instances;
}

/**
 * O rascunho tal como está na tela (removidos, duplicados, ordem e colunas), para o AION continuar a partir dele.
 * `null` quando deixou de ser um dashboard válido (vazio ou acima do limite de painéis).
 */
export function draftFromPanels(draft: ChartDashboardDefinition, panels: readonly ChartPanelInstance[], columns: number): ChartDashboardDefinition | null {
  const width = CHART_GRID_UNITS / columns;
  const used = new Set<string>();
  const next = panels.map((instance, index) => {
    let id = instance.panel.id;
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || used.has(id)) {
      let serial = index + 1;
      while (used.has(`copia-${serial}`)) serial += 1;
      id = `copia-${serial}`;
    }
    used.add(id);
    const h = instance.panel.gridPos.h;
    // Os painéis da tela já têm alvos resolvidos: a repetição por variável não os acompanha no rascunho.
    const { repeat: _repeat, ...panel } = instance.panel;
    return { ...panel, id, gridPos: { x: (index % columns) * width, y: Math.floor(index / columns) * h, w: width, h } };
  });
  const result = validateChartDashboard({ ...draft, panels: next });
  return result.ok ? result.dashboard : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ajustes do utilizador (temporários)
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartLayoutState {
  order: string[];
  removed: string[];
  copies: Array<{ key: string; of: string }>;
}

export const EMPTY_CHART_LAYOUT: ChartLayoutState = { order: [], removed: [], copies: [] };

export function isCustomLayout(layout: ChartLayoutState): boolean {
  return layout.order.length > 0 || layout.removed.length > 0 || layout.copies.length > 0;
}

export function applyPanelLayout(instances: readonly ChartPanelInstance[], layout: ChartLayoutState): ChartPanelInstance[] {
  const list: ChartPanelInstance[] = [];
  const push = (instance: ChartPanelInstance) => {
    list.push(instance);
    for (const copy of layout.copies) {
      if (copy.of === instance.key) push({ ...instance, key: copy.key });
    }
  };
  instances.forEach(push);
  const visible = list.filter((instance) => !layout.removed.includes(instance.key));
  if (!layout.order.length) return visible;
  const position = new Map(layout.order.map((key, index) => [key, index]));
  return visible
    .map((instance, index) => ({ instance, sort: position.get(instance.key) ?? layout.order.length + index }))
    .sort((left, right) => left.sort - right.sort)
    .map((item) => item.instance);
}

/** Move `key` para a posição de `targetKey` (arraste) ou `delta` posições (botões). */
export function movePanel(layout: ChartLayoutState, visibleKeys: readonly string[], key: string, to: { delta: number } | { targetKey: string }): ChartLayoutState {
  const from = visibleKeys.indexOf(key);
  if (from < 0) return layout;
  const destination = 'delta' in to ? from + to.delta : visibleKeys.indexOf(to.targetKey);
  if (destination < 0 || destination >= visibleKeys.length || destination === from) return layout;
  const order = [...visibleKeys];
  order.splice(from, 1);
  order.splice(destination, 0, key);
  return { ...layout, order };
}

export function duplicatePanel(layout: ChartLayoutState, visibleKeys: readonly string[], key: string): ChartLayoutState {
  let index = layout.copies.length + 1;
  while (layout.copies.some((copy) => copy.key === `${key}~${index}`)) index += 1;
  const copy = { key: `${key}~${index}`, of: key };
  const order = layout.order.length ? visibleKeys.flatMap((item) => (item === key ? [item, copy.key] : [item])) : [];
  return { ...layout, copies: [...layout.copies, copy], order };
}

export function removePanel(layout: ChartLayoutState, key: string): ChartLayoutState {
  return { ...layout, removed: [...layout.removed, key] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Guardar o que está na tela (F3b)
// ---------------------------------------------------------------------------------------------------------------------

/** Painéis de cima para baixo e da esquerda para a direita. */
export function byReadingOrder(panels: readonly ChartPanelDefinition[]): ChartPanelDefinition[] {
  return [...panels].sort((left, right) => left.gridPos.y - right.gridPos.y || left.gridPos.x - right.gridPos.x);
}

/** Nº de colunas de um dashboard em que todos os painéis têm a mesma largura; `null` se as larguras variam. */
export function uniformColumns(panels: readonly ChartPanelDefinition[]): number | null {
  const width = panels[0]?.gridPos.w;
  if (!width || panels.some((panel) => panel.gridPos.w !== width)) return null;
  return CHART_COLUMN_CHOICES.find((choice) => choice === CHART_GRID_UNITS / width) ?? null;
}

export interface ChartViewSnapshot {
  time: ChartDashboardTime;
  refresh: ChartRefreshInterval | null;
  values: ChartVariableValues;
  compare24h?: boolean;
  columns: number;
  /** Painéis em fluxo (separados ou ajustados); sem isto conservam a grade do dashboard. */
  flowing: boolean;
  /** «Comparar» com métricas escondidas: empilhados a toda a largura. */
  stacked: boolean;
  /** Cada interface começa numa linha nova. */
  rowPerTarget: boolean;
}

export type ChartViewDefinition = { ok: true; dashboard: ChartDashboardDefinition } | { ok: false; reason: string };

/**
 * A montagem da tela como definição de dashboard: interfaces escolhidas ficam fixas nas consultas, métricas escondidas e
 * painéis removidos ficam de fora, e posições, período e atualização são os que se veem. O contrato não muda: o resultado
 * passa pelo mesmo validador (512 painéis, 60 consultas por painel) e só é gravado depois de o utilizador confirmar no editor.
 */
export function dashboardFromView(base: ChartDashboardDefinition, panels: readonly ChartPanelInstance[], view: ChartViewSnapshot): ChartViewDefinition {
  const { maxPanels, maxQueriesPerPanel, maxTitleLength, maxDescriptionLength } = CHART_DASHBOARD_LIMITS;
  if (!panels.length) return { ok: false, reason: 'Não há painéis para guardar.' };
  if (panels.length > maxPanels) {
    return { ok: false, reason: `Um dashboard guardado tem no máximo ${maxPanels} painéis e há ${panels.length}. Remova painéis ou reduza interfaces e métricas.` };
  }
  const usedIds = new Set<string>();
  const referenced = new Set<string>();
  const next: ChartPanelDefinition[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const [index, instance] of panels.entries()) {
    const panel = instance.panel;
    let id = panel.id;
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || usedIds.has(id)) {
      let serial = index + 1;
      while (usedIds.has(`painel-${serial}`)) serial += 1;
      id = `painel-${serial}`;
    }
    usedIds.add(id);

    let gridPos = panel.gridPos;
    if (view.flowing || view.stacked) {
      const w = view.stacked ? CHART_GRID_UNITS : CHART_GRID_UNITS / view.columns;
      const newRow = view.rowPerTarget && instance.split && panels[index - 1]?.targetId !== instance.targetId;
      if ((newRow && x > 0) || x + w > CHART_GRID_UNITS) {
        y += rowHeight;
        x = 0;
        rowHeight = 0;
      }
      gridPos = { x, y, w, h: panel.gridPos.h };
      x += w;
      rowHeight = Math.max(rowHeight, panel.gridPos.h);
    }

    const target = instance.split ? instance.identity?.target ?? null : null;
    // Num painel separado, o que identifica é o nome do enlace (é o que se via na tela); sem ele, a nota do painel.
    const description = (instance.split ? instance.identity?.description : null) ?? panel.description;
    const title = (target ? `${target} — ${panel.title}` : panel.title).slice(0, maxTitleLength);
    if (panel.type === 'widget') {
      next.push({
        ...panel,
        id,
        title,
        ...(description ? { description: description.slice(0, maxDescriptionLength) } : {}),
        gridPos,
        ...(panel.widget ? { widget: JSON.parse(JSON.stringify(panel.widget)) } : {}),
      });
      continue;
    }
    const queries = expandPanelQueries(panel, view.values);
    // Consultas de variável ainda sem seleção continuam a apontar para a variável.
    const pending = panel.queries.filter((query) => {
      const reference = VARIABLE_REF.exec(Object.values(query.target)[0] as string);
      if (!reference || view.values[reference[1] as ChartVariableName]?.length) return false;
      referenced.add(reference[1]!);
      return true;
    });
    const resolved: ChartPanelQuery[] = [
      ...queries.queries.map(({ refId, metric, target, reducer, legend }) => ({ refId, metric, target, ...(reducer ? { reducer } : {}), ...(legend ? { legend } : {}) })),
      ...pending,
    ];
    if (resolved.length > maxQueriesPerPanel) {
      return { ok: false, reason: `O painel «${panel.title}» tem ${resolved.length} séries e um painel guardado aceita ${maxQueriesPerPanel}. Use o modo Separado ou menos interfaces.` };
    }
    next.push({
      id,
      type: panel.type,
      title,
      ...(description ? { description: description.slice(0, maxDescriptionLength) } : {}),
      gridPos,
      queries: resolved,
      ...(panel.sectionId ? { sectionId: panel.sectionId } : {}),
      ...(panel.compare ? { compare: panel.compare } : {}),
      ...(panel.fieldConfig ? { fieldConfig: JSON.parse(JSON.stringify(panel.fieldConfig)) } : {}),
      ...(panel.gauge ? { gauge: JSON.parse(JSON.stringify(panel.gauge)) } : {}),
      ...(!instance.split && panel.aggregates
        ? { aggregates: panel.aggregates.map((aggregate) => ({ ...aggregate, sources: aggregate.sources.map((source) => ({ ...source })) })) }
        : {}),
    });
  }
  // Uma variável que continua por escolher mantém os seletores de que depende (POP → equipamento → interfaces/peers).
  if (referenced.has('interface') || referenced.has('bgpPeer')) referenced.add('device');
  if (referenced.has('device')) referenced.add('site');
  const { readOnly: _readOnly, ...rest } = base;
  const result = validateChartDashboard({
    ...rest,
    time: view.time,
    refresh: view.refresh,
    ...(view.compare24h !== undefined ? { compare24h: view.compare24h } : {}),
    variables: base.variables.filter((variable) => referenced.has(variable.name)),
    panels: next,
  });
  return result.ok ? { ok: true, dashboard: result.dashboard } : { ok: false, reason: result.issues[0]?.message ?? 'Montagem inválida.' };
}

/** A tela difere do que está guardado? (identificador e marca de somente leitura não contam). */
export function viewDiffers(stored: ChartDashboardDefinition, view: ChartDashboardDefinition): boolean {
  const checked = validateChartDashboard(stored);
  // A ordem na lista não conta: o que se vê é a posição na grade.
  const body = (item: ChartDashboardDefinition) => JSON.stringify([item.time, item.refresh, item.variables, item.compare24h === true, byReadingOrder(item.panels)]);
  return !checked.ok || body(checked.dashboard) !== body(view);
}
