/**
 * Modelo nativo de dashboard do módulo GRÁFICOS (F3a).
 *
 * Um dashboard é DADO declarativo: painéis em grade de 24 colunas (mesmo `gridPos` do Grafana), consultas do catálogo da F2 e
 * variáveis (POP, equipamento, interface, peer BGP). Não há SQL, expressão nem código: o validador abaixo é a única porta de
 * entrada e é o mesmo para templates embutidos, editor manual (F3b) e qualquer gerador automático futuro (que deve ser tratado
 * como entrada não confiável). Sem dependências: roda igual no navegador e na API.
 */
import {
  CHART_QUERY_LIMITS,
  chartMetricDefinition,
  isChartSumAggregateMetric,
  type ChartEntityKind,
  type ChartMetricId,
  type ChartQueryItem,
  type ChartReducer,
  type ChartSumAggregateMetricId,
  type ChartUnit,
} from './charts';

export const CHART_DASHBOARD_SCHEMA_VERSION = 2 as const;
export const CHART_DASHBOARD_SCHEMA_VERSION_V1 = 1 as const;
export const CHART_GRID_COLUMNS = 24;

export type ChartVariableName = 'site' | 'device' | 'interface' | 'bgpPeer';
export const CHART_VARIABLE_NAMES: readonly ChartVariableName[] = ['site', 'device', 'interface', 'bgpPeer'];

export type ChartRefreshInterval = '30s' | '1m' | '5m' | '15m';
export const CHART_REFRESH_INTERVALS: Readonly<Record<ChartRefreshInterval, number>> = {
  '30s': 30_000,
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
};

export type ChartPanelType = 'timeseries' | 'stat' | 'gauge' | 'widget';
export type ChartCompareMode = 'inherit' | 'on' | 'off';
export const CHART_COMPARE_MODES: readonly ChartCompareMode[] = ['inherit', 'on', 'off'];
export type ChartLineStyle = 'solid' | 'dashed' | 'dotted';
export const CHART_LINE_STYLES: readonly ChartLineStyle[] = ['solid', 'dashed', 'dotted'];

export const CHART_DISPLAY_UNITS = [
  'auto',
  'bps',
  'Kbps',
  'Mbps',
  'Gbps',
  'Tbps',
  'percent',
  'dBm',
  'count',
  'seconds',
  'minutes',
  'hours',
  'prefixes',
  'sessions',
] as const;
export type ChartDisplayUnit = (typeof CHART_DISPLAY_UNITS)[number];

export type ChartWidgetKind =
  | 'clients-status'
  | 'clients-pppoe'
  | 'clients-pending'
  | 'uplinks-summary'
  | 'uplinks-links'
  | 'uplinks-sessions'
  | 'uplinks-quality';
export const CHART_WIDGET_KINDS: readonly ChartWidgetKind[] = [
  'clients-status',
  'clients-pppoe',
  'clients-pending',
  'uplinks-summary',
  'uplinks-links',
  'uplinks-sessions',
  'uplinks-quality',
];

export interface ChartGridPos {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Alvo de uma consulta: ID literal ou referência de variável (`$interface`, `$device`, `$bgpPeer`). */
export interface ChartPanelTarget {
  interfaceId?: string;
  deviceId?: string;
  bgpPeerId?: string;
  virtualInterfaceId?: string;
}

export interface ChartPanelQuery {
  refId: string;
  metric: ChartMetricId;
  target: ChartPanelTarget;
  reducer?: ChartReducer;
  /** Legenda. `{{target}}` é substituído pelo nome do alvo. */
  legend?: string;
}

/** Soma multi-interface declarada no painel (linear; sem variáveis). */
export interface ChartPanelAggregate {
  refId: string;
  operation: 'sum';
  metric: ChartSumAggregateMetricId;
  sources: Array<{ interfaceId: string }>;
  reducer?: ChartReducer;
  legend?: string;
}

/** Variáveis que podem repetir um painel: um painel por valor selecionado (F3c). */
export type ChartRepeatVariable = 'interface' | 'bgpPeer';
export const CHART_REPEAT_VARIABLES: readonly ChartRepeatVariable[] = ['interface', 'bgpPeer'];

/** Repetição do painel por variável (F3c): cada valor selecionado gera um painel próprio na tela. */
export interface ChartPanelRepeat {
  variable: ChartRepeatVariable;
}

export interface ChartPanelSeriesConfig {
  refId: string;
  color?: string;
  legend?: string;
  lineStyle?: ChartLineStyle;
  lineWidth?: number;
  hidden?: boolean;
}

export interface ChartPanelFieldConfig {
  /** Unidade de exibição (conversão permitida por família de unidade). */
  unit?: ChartDisplayUnit;
  min?: number;
  max?: number;
  decimals?: number;
  series?: ChartPanelSeriesConfig[];
}

export interface ChartGaugeThreshold {
  value?: number | null;
  color: string;
}

export interface ChartGaugeConfig {
  min?: number;
  max?: number | null;
  color?: string;
  thresholds?: ChartGaugeThreshold[];
}

export interface ChartWidgetStatusTarget {
  kind: 'interface' | 'device';
  host: string;
  interface?: string;
}

export interface ChartWidgetPendingItem {
  id: string;
  title: string;
  section?: string;
  compatibility?: string;
  limitation?: string;
}

export interface ChartWidgetConfig {
  kind: ChartWidgetKind;
  /** Para widgets BGP: identificador declarativo do grupo (ex.: transit-tuddo, internal). */
  groupId?: string;
  scope?: string;
  deviceId?: string;
  hostName?: string;
  targets?: ChartWidgetStatusTarget[];
  items?: ChartWidgetPendingItem[];
}

export interface ChartPanelDefinition {
  id: string;
  type: ChartPanelType;
  title: string;
  description?: string;
  gridPos: ChartGridPos;
  queries: ChartPanelQuery[];
  /** Agregações multi-interface (soma) do painel; independentes das consultas. */
  aggregates?: ChartPanelAggregate[];
  /** Só em painéis cujas consultas usam todas a variável indicada (declarada com seleção múltipla). */
  repeat?: ChartPanelRepeat;
  /** Seção do painel (quando o dashboard declara seções). Ausente = seção implícita «Geral». */
  sectionId?: string;
  compare?: ChartCompareMode;
  /** Período próprio do painel; ausente herda o período do dashboard. */
  time?: ChartDashboardTime;
  /** Atualização própria do painel; ausente herda do dashboard; `null` desliga neste painel. */
  refresh?: ChartRefreshInterval | null;
  fieldConfig?: ChartPanelFieldConfig;
  gauge?: ChartGaugeConfig;
  widget?: ChartWidgetConfig;
}

export interface ChartDashboardSection {
  id: string;
  title: string;
  description?: string;
  /** Agrupamento visual (ex.: «Trânsitos prioritários», «IXs»). */
  category?: string;
  collapsible?: boolean;
  collapsedByDefault?: boolean;
}

export interface ChartDashboardCatalogOrigin {
  /** `clients`, `uplinks-bgp` ou outro catálogo declarativo da operadora. */
  key: string;
  version: string;
}

export interface ChartDashboardVariable {
  name: ChartVariableName;
  label: string;
  /** Seleção múltipla (só interface e peer BGP): cada consulta que usa a variável é repetida por valor. */
  multi?: boolean;
}

export interface ChartDashboardTime {
  /** `now`, `now-24h`, `now-7d`… ou ISO 8601 com fuso. */
  from: string;
  to: string;
}

export interface ChartDashboardDefinition {
  schemaVersion: typeof CHART_DASHBOARD_SCHEMA_VERSION | typeof CHART_DASHBOARD_SCHEMA_VERSION_V1;
  uid: string;
  title: string;
  description?: string;
  tags?: string[];
  /** Templates embutidos são sempre somente leitura. */
  readOnly?: boolean;
  time: ChartDashboardTime;
  refresh: ChartRefreshInterval | null;
  variables: ChartDashboardVariable[];
  panels: ChartPanelDefinition[];
  /** Seções nomeadas e recolhíveis (modelo V2). */
  sections?: ChartDashboardSection[];
  /** Comparação com exatamente 24 h antes, ativada por padrão no dashboard. */
  compare24h?: boolean;
  /** Origem declarativa (dashboards padrão da operadora) para restauração idempotente. */
  catalogOrigin?: ChartDashboardCatalogOrigin;
}

export const CHART_DASHBOARD_LIMITS = {
  /** Painéis declarados num dashboard guardado (V2: até 512). */
  maxPanels: 512,
  maxSections: 96,
  maxQueriesPerPanel: 60,
  maxVariables: 4,
  /** Valores simultâneos de uma variável múltipla (comparação de interfaces/peers). */
  maxMultiValues: 8,
  /** Valores simultâneos de uma variável repetida por painel (`repeat`). */
  maxRepeatValues: 64,
  /** Teto de painéis depois de expandir a repetição por variável na tela (limite de recursos do navegador). */
  maxExpandedPanels: 512,
  maxTitleLength: 120,
  maxDescriptionLength: 500,
  maxLegendLength: 80,
  maxTags: 10,
  maxTagLength: 32,
  maxPanelHeight: 20,
  minPanelHeight: 2,
  maxGridY: 640,
  /** Unidades distintas num painel de série (um eixo de cada lado). */
  maxUnitsPerPanel: 2,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Tempo
// ---------------------------------------------------------------------------------------------------------------------

const RELATIVE_TIME = /^now(?:-(\d{1,4})([mhdw]))?$/;
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
/** ISO 8601 com fuso obrigatório (Z ou ±hh:mm): sem fuso o instante seria ambíguo. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function isRelativeChartTime(expression: string): boolean {
  return RELATIVE_TIME.test(expression);
}

/** Converte uma expressão de tempo em epoch ms. `null` se inválida. */
export function parseChartTime(expression: string, nowMs: number): number | null {
  if (typeof expression !== 'string') return null;
  const relative = RELATIVE_TIME.exec(expression);
  if (relative) {
    if (!relative[1]) return nowMs;
    const amount = Number(relative[1]);
    if (amount <= 0) return null;
    return nowMs - amount * UNIT_MS[relative[2]!]!;
  }
  if (!ISO_WITH_ZONE.test(expression)) return null;
  const parsed = Date.parse(expression);
  return Number.isFinite(parsed) ? parsed : null;
}

export type ChartTimeRangeResult =
  | { ok: true; fromMs: number; toMs: number; relative: boolean }
  | { ok: false; message: string };

/** Resolve e valida um período contra os limites da F2. */
export function resolveChartTimeRange(time: ChartDashboardTime, nowMs: number): ChartTimeRangeResult {
  const fromMs = parseChartTime(time.from, nowMs);
  const toMs = parseChartTime(time.to, nowMs);
  if (fromMs === null) return { ok: false, message: 'Início do período inválido.' };
  if (toMs === null) return { ok: false, message: 'Fim do período inválido.' };
  if (toMs <= fromMs) return { ok: false, message: 'O fim do período deve ser posterior ao início.' };
  const span = toMs - fromMs;
  if (span < CHART_QUERY_LIMITS.minRangeMs) return { ok: false, message: 'Período mínimo: 15 minutos.' };
  if (span > CHART_QUERY_LIMITS.maxRangeMs) return { ok: false, message: 'Período máximo: 366 dias.' };
  return { ok: true, fromMs, toMs, relative: isRelativeChartTime(time.to) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartDashboardIssue {
  path: string;
  message: string;
}

export type ChartDashboardValidation =
  | { ok: true; dashboard: ChartDashboardDefinition }
  | { ok: false; issues: ChartDashboardIssue[] };

const UID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PANEL_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const REF_ID = /^[A-Za-z0-9_-]{1,12}$/;
const ENTITY_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const VARIABLE_REF = /^\$(site|device|interface|bgpPeer)$/;
const PANEL_TYPES: readonly ChartPanelType[] = ['timeseries', 'stat', 'gauge', 'widget'];
const SECTION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const CATALOG_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DISPLAY_UNIT_COMPAT: Record<ChartUnit, readonly ChartDisplayUnit[]> = {
  bps: ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'],
  percent: ['percent'],
  dBm: ['dBm'],
  count: ['count'],
  seconds: ['seconds', 'minutes', 'hours'],
  prefixes: ['prefixes'],
  sessions: ['sessions'],
};

const TARGET_KEY_BY_ENTITY: Record<ChartEntityKind, keyof ChartPanelTarget> = {
  INTERFACE: 'interfaceId',
  DEVICE: 'deviceId',
  BGP_PEER: 'bgpPeerId',
  VIRTUAL_INTERFACE: 'virtualInterfaceId',
};
const VARIABLE_BY_TARGET_KEY: Partial<Record<keyof ChartPanelTarget, ChartVariableName>> = {
  interfaceId: 'interface',
  deviceId: 'device',
  bgpPeerId: 'bgpPeer',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const hasControlChars = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, issues: ChartDashboardIssue[]) {
  for (const key of Object.keys(value)) {
    // Nunca ecoa o conteúdo recebido, só o nome do campo (limitado).
    if (!allowed.includes(key)) issues.push({ path: `${path}.${key.slice(0, 40)}`, message: 'Campo não permitido.' });
  }
}

function checkText(
  value: unknown,
  path: string,
  issues: ChartDashboardIssue[],
  options: { required: boolean; max: number },
): value is string {
  if (value === undefined && !options.required) return false;
  if (typeof value !== 'string' || (options.required && !value.trim())) {
    issues.push({ path, message: 'Texto obrigatório.' });
    return false;
  }
  if (value.length > options.max) issues.push({ path, message: `Máximo de ${options.max} caracteres.` });
  if (hasControlChars(value)) issues.push({ path, message: 'Caracteres de controle não são permitidos.' });
  return true;
}

/**
 * Valida um dashboard recebido de QUALQUER origem. Estrito: campo desconhecido é erro. Devolve o objeto reconstruído
 * apenas com campos conhecidos (nunca a referência recebida).
 */
export function validateChartDashboard(input: unknown, options: { nowMs?: number } = {}): ChartDashboardValidation {
  const issues: ChartDashboardIssue[] = [];
  if (!isRecord(input)) return { ok: false, issues: [{ path: '$', message: 'O dashboard deve ser um objeto.' }] };
  checkKeys(
    input,
    ['schemaVersion', 'uid', 'title', 'description', 'tags', 'readOnly', 'time', 'refresh', 'variables', 'panels', 'sections', 'compare24h', 'catalogOrigin'],
    '$',
    issues,
  );

  if (input.schemaVersion !== CHART_DASHBOARD_SCHEMA_VERSION && input.schemaVersion !== CHART_DASHBOARD_SCHEMA_VERSION_V1) {
    issues.push({ path: '$.schemaVersion', message: 'Versão de esquema não suportada.' });
  }
  if (input.compare24h !== undefined && typeof input.compare24h !== 'boolean') {
    issues.push({ path: '$.compare24h', message: 'Deve ser verdadeiro ou falso.' });
  }
  if (input.catalogOrigin !== undefined) {
    if (!isRecord(input.catalogOrigin)) {
      issues.push({ path: '$.catalogOrigin', message: 'Origem inválida.' });
    } else {
      checkKeys(input.catalogOrigin, ['key', 'version'], '$.catalogOrigin', issues);
      if (typeof input.catalogOrigin.key !== 'string' || !CATALOG_KEY.test(input.catalogOrigin.key)) {
        issues.push({ path: '$.catalogOrigin.key', message: 'Chave de catálogo inválida.' });
      }
      checkText(input.catalogOrigin.version, '$.catalogOrigin.version', issues, { required: true, max: 40 });
    }
  }
  if (typeof input.uid !== 'string' || !UID.test(input.uid)) issues.push({ path: '$.uid', message: 'Identificador inválido (a-z, 0-9 e hífen).' });
  checkText(input.title, '$.title', issues, { required: true, max: CHART_DASHBOARD_LIMITS.maxTitleLength });
  checkText(input.description, '$.description', issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxDescriptionLength });
  if (input.readOnly !== undefined && typeof input.readOnly !== 'boolean') issues.push({ path: '$.readOnly', message: 'Deve ser verdadeiro ou falso.' });

  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > CHART_DASHBOARD_LIMITS.maxTags) {
      issues.push({ path: '$.tags', message: `Lista de até ${CHART_DASHBOARD_LIMITS.maxTags} etiquetas.` });
    } else {
      input.tags.forEach((tag, index) => checkText(tag, `$.tags[${index}]`, issues, { required: true, max: CHART_DASHBOARD_LIMITS.maxTagLength }));
    }
  }

  // Período
  if (!isRecord(input.time)) {
    issues.push({ path: '$.time', message: 'Período obrigatório.' });
  } else {
    checkKeys(input.time, ['from', 'to'], '$.time', issues);
    if (typeof input.time.from !== 'string' || typeof input.time.to !== 'string') {
      issues.push({ path: '$.time', message: 'Início e fim são obrigatórios.' });
    } else {
      const range = resolveChartTimeRange({ from: input.time.from, to: input.time.to }, options.nowMs ?? Date.now());
      if (!range.ok) issues.push({ path: '$.time', message: range.message });
    }
  }

  if (input.refresh !== null && !(typeof input.refresh === 'string' && input.refresh in CHART_REFRESH_INTERVALS)) {
    issues.push({ path: '$.refresh', message: 'Atualização automática inválida.' });
  }

  // Variáveis
  const declared = new Map<ChartVariableName, { multi: boolean }>();
  if (!Array.isArray(input.variables) || input.variables.length > CHART_DASHBOARD_LIMITS.maxVariables) {
    issues.push({ path: '$.variables', message: `Lista de até ${CHART_DASHBOARD_LIMITS.maxVariables} variáveis.` });
  } else {
    input.variables.forEach((variable, index) => {
      const path = `$.variables[${index}]`;
      if (!isRecord(variable)) return issues.push({ path, message: 'Variável inválida.' });
      checkKeys(variable, ['name', 'label', 'multi'], path, issues);
      const name = variable.name as ChartVariableName;
      if (!CHART_VARIABLE_NAMES.includes(name)) return issues.push({ path: `${path}.name`, message: 'Variável desconhecida.' });
      if (declared.has(name)) issues.push({ path: `${path}.name`, message: 'Variável repetida.' });
      checkText(variable.label, `${path}.label`, issues, { required: true, max: 40 });
      if (variable.multi !== undefined && typeof variable.multi !== 'boolean') issues.push({ path: `${path}.multi`, message: 'Deve ser verdadeiro ou falso.' });
      if (variable.multi === true && name !== 'interface' && name !== 'bgpPeer') {
        issues.push({ path: `${path}.multi`, message: 'Seleção múltipla só para interface e peer BGP.' });
      }
      declared.set(name, { multi: variable.multi === true });
    });
  }

  // Seções (V2)
  const sectionIds = new Set<string>();
  if (input.sections !== undefined) {
    if (!Array.isArray(input.sections) || input.sections.length < 1 || input.sections.length > CHART_DASHBOARD_LIMITS.maxSections) {
      issues.push({ path: '$.sections', message: `De 1 a ${CHART_DASHBOARD_LIMITS.maxSections} seções.` });
    } else {
      input.sections.forEach((section, index) => {
        const path = `$.sections[${index}]`;
        if (!isRecord(section)) return issues.push({ path, message: 'Seção inválida.' });
        checkKeys(section, ['id', 'title', 'description', 'category', 'collapsible', 'collapsedByDefault'], path, issues);
        if (typeof section.id !== 'string' || !SECTION_ID.test(section.id)) issues.push({ path: `${path}.id`, message: 'Identificador de seção inválido.' });
        else if (sectionIds.has(section.id)) issues.push({ path: `${path}.id`, message: 'Identificador de seção repetido.' });
        else sectionIds.add(section.id);
        checkText(section.title, `${path}.title`, issues, { required: true, max: CHART_DASHBOARD_LIMITS.maxTitleLength });
        checkText(section.description, `${path}.description`, issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxDescriptionLength });
        checkText(section.category, `${path}.category`, issues, { required: false, max: 80 });
        for (const flag of ['collapsible', 'collapsedByDefault'] as const) {
          if (section[flag] !== undefined && typeof section[flag] !== 'boolean') issues.push({ path: `${path}.${flag}`, message: 'Deve ser verdadeiro ou falso.' });
        }
      });
    }
  }

  // Painéis
  if (!Array.isArray(input.panels) || input.panels.length < 1 || input.panels.length > CHART_DASHBOARD_LIMITS.maxPanels) {
    issues.push({ path: '$.panels', message: `De 1 a ${CHART_DASHBOARD_LIMITS.maxPanels} painéis.` });
  } else {
    const panelIds = new Set<string>();
    const placedBySection = new Map<string, Array<{ path: string; pos: ChartGridPos }>>();
    input.panels.forEach((panel, index) => {
      const path = `$.panels[${index}]`;
      if (!isRecord(panel)) return issues.push({ path, message: 'Painel inválido.' });
      checkKeys(panel, ['id', 'type', 'title', 'description', 'gridPos', 'queries', 'aggregates', 'repeat', 'sectionId', 'compare', 'time', 'refresh', 'fieldConfig', 'gauge', 'widget'], path, issues);
      if (typeof panel.id !== 'string' || !PANEL_ID.test(panel.id)) issues.push({ path: `${path}.id`, message: 'Identificador de painel inválido.' });
      else if (panelIds.has(panel.id)) issues.push({ path: `${path}.id`, message: 'Identificador de painel repetido.' });
      else panelIds.add(panel.id);
      const type = panel.type as ChartPanelType;
      if (!PANEL_TYPES.includes(type)) issues.push({ path: `${path}.type`, message: 'Tipo de painel desconhecido.' });
      checkText(panel.title, `${path}.title`, issues, { required: true, max: CHART_DASHBOARD_LIMITS.maxTitleLength });
      checkText(panel.description, `${path}.description`, issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxDescriptionLength });

      let sectionKey = '';
      if (panel.sectionId !== undefined) {
        if (typeof panel.sectionId !== 'string' || !SECTION_ID.test(panel.sectionId)) issues.push({ path: `${path}.sectionId`, message: 'Seção inválida.' });
        else if (!sectionIds.has(panel.sectionId)) issues.push({ path: `${path}.sectionId`, message: 'Seção não declarada no dashboard.' });
        else sectionKey = panel.sectionId;
      }
      if (panel.compare !== undefined && (typeof panel.compare !== 'string' || !CHART_COMPARE_MODES.includes(panel.compare as ChartCompareMode))) {
        issues.push({ path: `${path}.compare`, message: 'Modo de comparação inválido.' });
      }
      if (panel.time !== undefined) {
        if (!isRecord(panel.time)) {
          issues.push({ path: `${path}.time`, message: 'Período inválido.' });
        } else {
          checkKeys(panel.time, ['from', 'to'], `${path}.time`, issues);
          if (typeof panel.time.from !== 'string' || typeof panel.time.to !== 'string') {
            issues.push({ path: `${path}.time`, message: 'Início e fim são obrigatórios.' });
          } else {
            const range = resolveChartTimeRange({ from: panel.time.from, to: panel.time.to }, options.nowMs ?? Date.now());
            if (!range.ok) issues.push({ path: `${path}.time`, message: range.message });
          }
        }
      }
      if (panel.refresh !== undefined && panel.refresh !== null && !(typeof panel.refresh === 'string' && panel.refresh in CHART_REFRESH_INTERVALS)) {
        issues.push({ path: `${path}.refresh`, message: 'Atualização automática inválida.' });
      }

      const pos = validateGridPos(panel.gridPos, `${path}.gridPos`, issues);
      if (pos) {
        const placed = placedBySection.get(sectionKey) ?? [];
        const overlap = placed.find((other) => overlaps(other.pos, pos));
        if (overlap) issues.push({ path: `${path}.gridPos`, message: `Sobrepõe o painel em ${overlap.path}.` });
        placed.push({ path, pos });
        placedBySection.set(sectionKey, placed);
      }

      const queries = Array.isArray(panel.queries) ? panel.queries : null;
      const aggregates = panel.aggregates === undefined ? [] : Array.isArray(panel.aggregates) ? panel.aggregates : null;
      if (!queries || queries.length > CHART_DASHBOARD_LIMITS.maxQueriesPerPanel) {
        issues.push({ path: `${path}.queries`, message: `No máximo ${CHART_DASHBOARD_LIMITS.maxQueriesPerPanel} consultas por painel.` });
        return;
      }
      if (aggregates === null || aggregates.length > CHART_DASHBOARD_LIMITS.maxQueriesPerPanel) {
        issues.push({ path: `${path}.aggregates`, message: `No máximo ${CHART_DASHBOARD_LIMITS.maxQueriesPerPanel} agregações por painel.` });
        return;
      }
      if (type === 'widget') {
        if (queries.length > 0 || aggregates.length > 0) {
          issues.push({ path: `${path}.queries`, message: 'Widget não aceita consultas de gráfico.' });
        }
        if (panel.repeat !== undefined) issues.push({ path: `${path}.repeat`, message: 'Widget não aceita repetição.' });
        validateWidget(panel.widget, `${path}.widget`, issues);
        return;
      }
      if (panel.widget !== undefined) issues.push({ path: `${path}.widget`, message: 'Campo widget só é permitido em painel do tipo widget.' });
      if (queries.length === 0 && aggregates.length === 0) {
        issues.push({ path: `${path}.queries`, message: 'Informe ao menos uma consulta ou agregação.' });
        return;
      }
      const refIds = new Set<string>();
      const units = new Set<ChartUnit>();
      queries.forEach((query, queryIndex) => {
        const queryPath = `${path}.queries[${queryIndex}]`;
        if (!isRecord(query)) return issues.push({ path: queryPath, message: 'Consulta inválida.' });
        checkKeys(query, ['refId', 'metric', 'target', 'reducer', 'legend'], queryPath, issues);
        if (typeof query.refId !== 'string' || !REF_ID.test(query.refId)) issues.push({ path: `${queryPath}.refId`, message: 'refId inválido.' });
        else if (refIds.has(query.refId)) issues.push({ path: `${queryPath}.refId`, message: 'refId repetido no painel.' });
        else refIds.add(query.refId);
        checkText(query.legend, `${queryPath}.legend`, issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxLegendLength });

        const metric = typeof query.metric === 'string' ? chartMetricDefinition(query.metric) : null;
        if (!metric) return issues.push({ path: `${queryPath}.metric`, message: 'Métrica fora do catálogo.' });
        units.add(metric.unit);
        if ((type === 'timeseries' || type === 'gauge') && metric.history === 'CURRENT_ONLY') {
          issues.push({ path: `${queryPath}.metric`, message: 'Métrica sem histórico: use um painel de valor atual (stat).' });
        }
        if (type === 'stat' && metric.history !== 'CURRENT_ONLY') {
          issues.push({ path: `${queryPath}.metric`, message: 'O painel de valor atual aceita só métricas de valor atual.' });
        }
        if (query.reducer !== undefined && !metric.reducers.includes(query.reducer as ChartReducer)) {
          issues.push({ path: `${queryPath}.reducer`, message: 'Agregação não permitida para esta métrica.' });
        }

        if (!isRecord(query.target)) return issues.push({ path: `${queryPath}.target`, message: 'Alvo obrigatório.' });
        const expectedKey = TARGET_KEY_BY_ENTITY[metric.entity];
        const keys = Object.keys(query.target);
        if (keys.length !== 1 || keys[0] !== expectedKey) {
          issues.push({ path: `${queryPath}.target`, message: `Esta métrica exige exatamente o alvo ${expectedKey}.` });
          return;
        }
        const value = query.target[expectedKey];
        if (typeof value !== 'string') return issues.push({ path: `${queryPath}.target`, message: 'Alvo inválido.' });
        const reference = VARIABLE_REF.exec(value);
        if (reference) {
          const variable = reference[1] as ChartVariableName;
          const expectedVariable = VARIABLE_BY_TARGET_KEY[expectedKey];
          if (!expectedVariable || variable !== expectedVariable) {
            issues.push({ path: `${queryPath}.target`, message: 'A variável não corresponde ao tipo do alvo.' });
          } else if (!declared.has(variable)) {
            issues.push({ path: `${queryPath}.target`, message: 'Variável não declarada no dashboard.' });
          }
        } else if (!ENTITY_ID.test(value)) {
          issues.push({ path: `${queryPath}.target`, message: 'Identificador de alvo inválido.' });
        }
      });
      let aggregateSourceCost = 0;
      aggregates.forEach((aggregate, aggregateIndex) => {
        const aggregatePath = `${path}.aggregates[${aggregateIndex}]`;
        if (!isRecord(aggregate)) return issues.push({ path: aggregatePath, message: 'Agregação inválida.' });
        checkKeys(aggregate, ['refId', 'operation', 'metric', 'sources', 'reducer', 'legend'], aggregatePath, issues);
        if (typeof aggregate.refId !== 'string' || !REF_ID.test(aggregate.refId)) issues.push({ path: `${aggregatePath}.refId`, message: 'refId inválido.' });
        else if (refIds.has(aggregate.refId)) issues.push({ path: `${aggregatePath}.refId`, message: 'refId repetido no painel.' });
        else refIds.add(aggregate.refId);
        checkText(aggregate.legend, `${aggregatePath}.legend`, issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxLegendLength });
        if (aggregate.operation !== 'sum') issues.push({ path: `${aggregatePath}.operation`, message: 'Operação de agregação não permitida.' });
        const metric = typeof aggregate.metric === 'string' && isChartSumAggregateMetric(aggregate.metric) ? chartMetricDefinition(aggregate.metric) : null;
        if (!metric) {
          issues.push({ path: `${aggregatePath}.metric`, message: 'Métrica sem agregação multi-interface permitida.' });
        } else {
          units.add(metric.unit);
          if (type !== 'timeseries' && type !== 'gauge') issues.push({ path: `${aggregatePath}.metric`, message: 'Agregação só em painel de série temporal ou gauge.' });
          if (aggregate.reducer !== undefined && !metric.reducers.includes(aggregate.reducer as ChartReducer)) {
            issues.push({ path: `${aggregatePath}.reducer`, message: 'Agregação não permitida para esta métrica.' });
          }
        }
        if (!Array.isArray(aggregate.sources) || aggregate.sources.length < 1 || aggregate.sources.length > CHART_QUERY_LIMITS.maxAggregateMembers) {
          issues.push({ path: `${aggregatePath}.sources`, message: `De 1 a ${CHART_QUERY_LIMITS.maxAggregateMembers} interfaces por agregação.` });
          return;
        }
        aggregateSourceCost += aggregate.sources.length;
        const uniqueSources = new Set<string>();
        aggregate.sources.forEach((source, sourceIndex) => {
          const sourcePath = `${aggregatePath}.sources[${sourceIndex}]`;
          if (!isRecord(source)) return issues.push({ path: sourcePath, message: 'Fonte inválida.' });
          checkKeys(source, ['interfaceId'], sourcePath, issues);
          if (typeof source.interfaceId !== 'string' || !ENTITY_ID.test(source.interfaceId)) {
            issues.push({ path: `${sourcePath}.interfaceId`, message: 'interfaceId inválido.' });
            return;
          }
          uniqueSources.add(source.interfaceId);
        });
        if (aggregate.sources.length > 0 && uniqueSources.size === 0) {
          issues.push({ path: `${aggregatePath}.sources`, message: 'Informe ao menos uma interface válida.' });
        }
      });
      if (aggregates.length > 0 && queries.length + aggregateSourceCost > CHART_QUERY_LIMITS.maxAggregateSourcesPerRequest) {
        issues.push({ path: `${path}.aggregates`, message: `Consultas e fontes de agregação somam no máximo ${CHART_QUERY_LIMITS.maxAggregateSourcesPerRequest} por painel.` });
      }
      if (units.size > CHART_DASHBOARD_LIMITS.maxUnitsPerPanel) {
        issues.push({ path: `${path}.queries`, message: `No máximo ${CHART_DASHBOARD_LIMITS.maxUnitsPerPanel} unidades por painel.` });
      }

      if (panel.repeat !== undefined) {
        const repeatPath = `${path}.repeat`;
        if (!isRecord(panel.repeat)) {
          issues.push({ path: repeatPath, message: 'Repetição inválida.' });
        } else {
          checkKeys(panel.repeat, ['variable'], repeatPath, issues);
          const variable = panel.repeat.variable as ChartVariableName;
          if (!CHART_REPEAT_VARIABLES.includes(variable as ChartRepeatVariable)) {
            issues.push({ path: `${repeatPath}.variable`, message: 'Repetição só para interface e peer BGP.' });
          } else {
            const declaration = declared.get(variable);
            if (!declaration) issues.push({ path: `${repeatPath}.variable`, message: 'Variável não declarada no dashboard.' });
            else if (!declaration.multi) issues.push({ path: `${repeatPath}.variable`, message: 'A variável repetida tem de permitir seleção múltipla.' });
            else {
              const uses = queries.filter((query) => isRecord(query) && isRecord(query.target) && Object.values(query.target).includes(`$${variable}`)).length;
              if (uses === 0) issues.push({ path: repeatPath, message: `Nenhuma consulta usa $${variable}.` });
              else if (uses !== queries.length) issues.push({ path: repeatPath, message: `Todas as consultas do painel repetido têm de usar $${variable}.` });
            }
          }
        }
      }
      validateFieldConfig(panel.fieldConfig, `${path}.fieldConfig`, issues, refIds, units);
      if (type === 'gauge') validateGaugeConfig(panel.gauge, `${path}.gauge`, issues);
      else if (panel.gauge !== undefined) issues.push({ path: `${path}.gauge`, message: 'Campo gauge só é permitido em painel do tipo gauge.' });
    });
  }

  if (issues.length) return { ok: false, issues };
  return { ok: true, dashboard: rebuild(input) };
}

function validateFieldConfig(
  value: unknown,
  path: string,
  issues: ChartDashboardIssue[],
  refIds: ReadonlySet<string>,
  units: ReadonlySet<ChartUnit>,
): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push({ path, message: 'Configuração de estilo inválida.' });
    return;
  }
  checkKeys(value, ['unit', 'min', 'max', 'decimals', 'series'], path, issues);
  if (value.unit !== undefined) {
    if (typeof value.unit !== 'string' || !CHART_DISPLAY_UNITS.includes(value.unit as ChartDisplayUnit)) {
      issues.push({ path: `${path}.unit`, message: 'Unidade de exibição inválida.' });
    } else if (value.unit !== 'auto') {
      if (units.size !== 1) issues.push({ path: `${path}.unit`, message: 'Unidade por painel exige uma única unidade nas séries.' });
      else {
        const unit = [...units][0]!;
        if (!DISPLAY_UNIT_COMPAT[unit].includes(value.unit as ChartDisplayUnit)) {
          issues.push({ path: `${path}.unit`, message: 'Unidade incompatível com a métrica do painel.' });
        }
      }
    }
  }
  for (const key of ['min', 'max'] as const) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) {
      issues.push({ path: `${path}.${key}`, message: 'Limite inválido.' });
    }
  }
  if (typeof value.min === 'number' && typeof value.max === 'number' && value.min >= value.max) {
    issues.push({ path: `${path}.min`, message: 'O mínimo deve ser menor que o máximo.' });
  }
  if (value.decimals !== undefined && (!isInt(value.decimals) || value.decimals < 0 || value.decimals > 6)) {
    issues.push({ path: `${path}.decimals`, message: 'Casas decimais entre 0 e 6.' });
  }
  if (value.series !== undefined) {
    if (!Array.isArray(value.series) || value.series.length > 64) {
      issues.push({ path: `${path}.series`, message: 'Lista de até 64 séries.' });
    } else {
      const seen = new Set<string>();
      value.series.forEach((series, index) => {
        const itemPath = `${path}.series[${index}]`;
        if (!isRecord(series)) return issues.push({ path: itemPath, message: 'Série inválida.' });
        checkKeys(series, ['refId', 'color', 'legend', 'lineStyle', 'lineWidth', 'hidden'], itemPath, issues);
        if (typeof series.refId !== 'string' || !refIds.has(series.refId)) issues.push({ path: `${itemPath}.refId`, message: 'Série não pertence ao painel.' });
        else if (seen.has(series.refId)) issues.push({ path: `${itemPath}.refId`, message: 'Série repetida.' });
        else seen.add(series.refId);
        if (series.color !== undefined && (typeof series.color !== 'string' || !COLOR.test(series.color))) {
          issues.push({ path: `${itemPath}.color`, message: 'Cor deve ser hexadecimal #RRGGBB.' });
        }
        checkText(series.legend, `${itemPath}.legend`, issues, { required: false, max: CHART_DASHBOARD_LIMITS.maxLegendLength });
        if (series.lineStyle !== undefined && (typeof series.lineStyle !== 'string' || !CHART_LINE_STYLES.includes(series.lineStyle as ChartLineStyle))) {
          issues.push({ path: `${itemPath}.lineStyle`, message: 'Estilo de linha inválido.' });
        }
        if (series.lineWidth !== undefined && (typeof series.lineWidth !== 'number' || !Number.isFinite(series.lineWidth) || series.lineWidth < 0.5 || series.lineWidth > 6)) {
          issues.push({ path: `${itemPath}.lineWidth`, message: 'Largura entre 0.5 e 6.' });
        }
        if (series.hidden !== undefined && typeof series.hidden !== 'boolean') issues.push({ path: `${itemPath}.hidden`, message: 'Deve ser verdadeiro ou falso.' });
      });
    }
  }
}

function validateGaugeConfig(value: unknown, path: string, issues: ChartDashboardIssue[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push({ path, message: 'Configuração de gauge inválida.' });
    return;
  }
  checkKeys(value, ['min', 'max', 'color', 'thresholds'], path, issues);
  for (const key of ['min', 'max'] as const) {
    if (value[key] !== undefined && value[key] !== null && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) {
      issues.push({ path: `${path}.${key}`, message: 'Limite inválido.' });
    }
  }
  if (typeof value.min === 'number' && typeof value.max === 'number' && value.min >= value.max) {
    issues.push({ path: `${path}.min`, message: 'O mínimo deve ser menor que o máximo.' });
  }
  if (value.color !== undefined && (typeof value.color !== 'string' || !COLOR.test(value.color))) {
    issues.push({ path: `${path}.color`, message: 'Cor deve ser hexadecimal #RRGGBB.' });
  }
  if (value.thresholds !== undefined) {
    if (!Array.isArray(value.thresholds) || value.thresholds.length > 16) {
      issues.push({ path: `${path}.thresholds`, message: 'Lista de até 16 thresholds.' });
    } else {
      value.thresholds.forEach((threshold, index) => {
        const itemPath = `${path}.thresholds[${index}]`;
        if (!isRecord(threshold)) return issues.push({ path: itemPath, message: 'Threshold inválido.' });
        checkKeys(threshold, ['value', 'color'], itemPath, issues);
        if (threshold.value !== undefined && threshold.value !== null && (typeof threshold.value !== 'number' || !Number.isFinite(threshold.value))) {
          issues.push({ path: `${itemPath}.value`, message: 'Valor inválido.' });
        }
        if (typeof threshold.color !== 'string' || !COLOR.test(threshold.color)) issues.push({ path: `${itemPath}.color`, message: 'Cor deve ser hexadecimal #RRGGBB.' });
      });
    }
  }
}

function validateWidget(value: unknown, path: string, issues: ChartDashboardIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Configuração do widget obrigatória.' });
    return;
  }
  checkKeys(value, ['kind', 'groupId', 'scope', 'deviceId', 'hostName', 'targets', 'items'], path, issues);
  if (typeof value.kind !== 'string' || !CHART_WIDGET_KINDS.includes(value.kind as ChartWidgetKind)) {
    issues.push({ path: `${path}.kind`, message: 'Tipo de widget desconhecido.' });
  }
  for (const key of ['groupId', 'scope', 'deviceId', 'hostName'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 128 || hasControlChars(value[key])) {
        issues.push({ path: `${path}.${key}`, message: 'Texto inválido.' });
      }
    }
  }
  if (value.targets !== undefined) {
    if (!Array.isArray(value.targets) || value.targets.length > 64) issues.push({ path: `${path}.targets`, message: 'Lista de até 64 alvos.' });
    else {
      value.targets.forEach((target, index) => {
        const itemPath = `${path}.targets[${index}]`;
        if (!isRecord(target)) return issues.push({ path: itemPath, message: 'Alvo inválido.' });
        checkKeys(target, ['kind', 'host', 'interface'], itemPath, issues);
        if (target.kind !== 'interface' && target.kind !== 'device') issues.push({ path: `${itemPath}.kind`, message: 'Tipo de alvo inválido.' });
        checkText(target.host, `${itemPath}.host`, issues, { required: true, max: 128 });
        checkText(target.interface, `${itemPath}.interface`, issues, { required: target.kind === 'interface', max: 128 });
      });
    }
  }
  if (value.items !== undefined) {
    if (!Array.isArray(value.items) || value.items.length > 512) issues.push({ path: `${path}.items`, message: 'Lista de até 512 itens.' });
    else {
      value.items.forEach((item, index) => {
        const itemPath = `${path}.items[${index}]`;
        if (!isRecord(item)) return issues.push({ path: itemPath, message: 'Item inválido.' });
        checkKeys(item, ['id', 'title', 'section', 'compatibility', 'limitation'], itemPath, issues);
        checkText(item.id, `${itemPath}.id`, issues, { required: true, max: 64 });
        checkText(item.title, `${itemPath}.title`, issues, { required: true, max: 120 });
        checkText(item.section, `${itemPath}.section`, issues, { required: false, max: 40 });
        checkText(item.compatibility, `${itemPath}.compatibility`, issues, { required: false, max: 20 });
        checkText(item.limitation, `${itemPath}.limitation`, issues, { required: false, max: 500 });
      });
    }
  }
}

function validateGridPos(value: unknown, path: string, issues: ChartDashboardIssue[]): ChartGridPos | null {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Posição obrigatória.' });
    return null;
  }
  checkKeys(value, ['x', 'y', 'w', 'h'], path, issues);
  const { x, y, w, h } = value;
  if (!isInt(x) || !isInt(y) || !isInt(w) || !isInt(h)) {
    issues.push({ path, message: 'x, y, w e h devem ser inteiros.' });
    return null;
  }
  const limits = CHART_DASHBOARD_LIMITS;
  if (x < 0 || w < 1 || x + w > CHART_GRID_COLUMNS) issues.push({ path, message: `Largura fora da grade de ${CHART_GRID_COLUMNS} colunas.` });
  if (y < 0 || y > limits.maxGridY) issues.push({ path, message: 'Linha fora do limite.' });
  if (h < limits.minPanelHeight || h > limits.maxPanelHeight) issues.push({ path, message: `Altura entre ${limits.minPanelHeight} e ${limits.maxPanelHeight}.` });
  return { x, y, w, h };
}

function overlaps(left: ChartGridPos, right: ChartGridPos): boolean {
  return left.x < right.x + right.w && right.x < left.x + left.w && left.y < right.y + right.h && right.y < left.y + left.h;
}

/** Reconstrói só com campos conhecidos (chamado após a validação). */
function rebuild(input: Record<string, unknown>): ChartDashboardDefinition {
  const source = input as unknown as ChartDashboardDefinition;
  return {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: source.uid,
    title: source.title,
    ...(source.description !== undefined ? { description: source.description } : {}),
    ...(source.tags !== undefined ? { tags: [...source.tags] } : {}),
    ...(source.readOnly !== undefined ? { readOnly: source.readOnly } : {}),
    time: { from: source.time.from, to: source.time.to },
    refresh: source.refresh,
    variables: source.variables.map((variable) => ({
      name: variable.name,
      label: variable.label,
      ...(variable.multi !== undefined ? { multi: variable.multi } : {}),
    })),
    panels: source.panels.map((panel) => ({
      id: panel.id,
      type: panel.type,
      title: panel.title,
      ...(panel.description !== undefined ? { description: panel.description } : {}),
      gridPos: { x: panel.gridPos.x, y: panel.gridPos.y, w: panel.gridPos.w, h: panel.gridPos.h },
      ...(panel.sectionId !== undefined ? { sectionId: panel.sectionId } : {}),
      ...(panel.compare !== undefined ? { compare: panel.compare } : {}),
      ...(panel.time !== undefined ? { time: { from: panel.time.from, to: panel.time.to } } : {}),
      ...(panel.refresh !== undefined ? { refresh: panel.refresh } : {}),
      ...(panel.repeat ? { repeat: { variable: panel.repeat.variable } } : {}),
      queries: panel.queries.map((query) => ({
        refId: query.refId,
        metric: query.metric,
        target: { ...query.target },
        ...(query.reducer !== undefined ? { reducer: query.reducer } : {}),
        ...(query.legend !== undefined ? { legend: query.legend } : {}),
      })),
      ...(panel.aggregates !== undefined
        ? {
            aggregates: panel.aggregates.map((aggregate) => ({
              refId: aggregate.refId,
              operation: aggregate.operation,
              metric: aggregate.metric,
              sources: aggregate.sources.map((source) => ({ interfaceId: source.interfaceId })),
              ...(aggregate.reducer !== undefined ? { reducer: aggregate.reducer } : {}),
              ...(aggregate.legend !== undefined ? { legend: aggregate.legend } : {}),
            })),
          }
        : {}),
      ...(panel.fieldConfig !== undefined
        ? {
            fieldConfig: {
              ...(panel.fieldConfig.unit !== undefined ? { unit: panel.fieldConfig.unit } : {}),
              ...(panel.fieldConfig.min !== undefined ? { min: panel.fieldConfig.min } : {}),
              ...(panel.fieldConfig.max !== undefined ? { max: panel.fieldConfig.max } : {}),
              ...(panel.fieldConfig.decimals !== undefined ? { decimals: panel.fieldConfig.decimals } : {}),
              ...(panel.fieldConfig.series !== undefined
                ? {
                    series: panel.fieldConfig.series.map((series) => ({
                      refId: series.refId,
                      ...(series.color !== undefined ? { color: series.color } : {}),
                      ...(series.legend !== undefined ? { legend: series.legend } : {}),
                      ...(series.lineStyle !== undefined ? { lineStyle: series.lineStyle } : {}),
                      ...(series.lineWidth !== undefined ? { lineWidth: series.lineWidth } : {}),
                      ...(series.hidden !== undefined ? { hidden: series.hidden } : {}),
                    })),
                  }
                : {}),
            },
          }
        : {}),
      ...(panel.gauge !== undefined
        ? {
            gauge: {
              ...(panel.gauge.min !== undefined ? { min: panel.gauge.min } : {}),
              ...(panel.gauge.max !== undefined ? { max: panel.gauge.max } : {}),
              ...(panel.gauge.color !== undefined ? { color: panel.gauge.color } : {}),
              ...(panel.gauge.thresholds !== undefined
                ? {
                    thresholds: panel.gauge.thresholds.map((threshold) => ({
                      ...(threshold.value !== undefined ? { value: threshold.value } : {}),
                      color: threshold.color,
                    })),
                  }
                : {}),
            },
          }
        : {}),
      ...(panel.widget !== undefined
        ? {
            widget: {
              kind: panel.widget.kind,
              ...(panel.widget.groupId !== undefined ? { groupId: panel.widget.groupId } : {}),
              ...(panel.widget.scope !== undefined ? { scope: panel.widget.scope } : {}),
              ...(panel.widget.deviceId !== undefined ? { deviceId: panel.widget.deviceId } : {}),
              ...(panel.widget.hostName !== undefined ? { hostName: panel.widget.hostName } : {}),
              ...(panel.widget.targets !== undefined
                ? { targets: panel.widget.targets.map((target) => ({ kind: target.kind, host: target.host, ...(target.interface !== undefined ? { interface: target.interface } : {}) })) }
                : {}),
              ...(panel.widget.items !== undefined
                ? {
                    items: panel.widget.items.map((item) => ({
                      id: item.id,
                      title: item.title,
                      ...(item.section !== undefined ? { section: item.section } : {}),
                      ...(item.compatibility !== undefined ? { compatibility: item.compatibility } : {}),
                      ...(item.limitation !== undefined ? { limitation: item.limitation } : {}),
                    })),
                  }
                : {}),
            },
          }
        : {}),
    })),
    ...(source.sections !== undefined
      ? {
          sections: source.sections.map((section) => ({
            id: section.id,
            title: section.title,
            ...(section.description !== undefined ? { description: section.description } : {}),
            ...(section.category !== undefined ? { category: section.category } : {}),
            ...(section.collapsible !== undefined ? { collapsible: section.collapsible } : {}),
            ...(section.collapsedByDefault !== undefined ? { collapsedByDefault: section.collapsedByDefault } : {}),
          })),
        }
      : {}),
    ...(source.compare24h !== undefined ? { compare24h: source.compare24h } : {}),
    ...(source.catalogOrigin !== undefined ? { catalogOrigin: { key: source.catalogOrigin.key, version: source.catalogOrigin.version } } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Seções (V2): divisão estável entre metadados e payload persistido por seção
// ---------------------------------------------------------------------------------------------------------------------

export interface ChartDashboardSectionPayload {
  id: string;
  title: string;
  description?: string;
  category?: string;
  collapsible?: boolean;
  collapsedByDefault?: boolean;
  panels: ChartPanelDefinition[];
}

export const CHART_DASHBOARD_DEFAULT_SECTION_ID = '__default__';

/** Agrupa os painéis por seção declarada (ou seção implícita «Geral»), preservando a ordem relativa. */
export function splitChartDashboardSections(dashboard: ChartDashboardDefinition): ChartDashboardSectionPayload[] {
  const declared = dashboard.sections ?? [];
  const byId = new Map<string, ChartPanelDefinition[]>();
  for (const section of declared) byId.set(section.id, []);
  const defaultPanels: ChartPanelDefinition[] = [];
  for (const panel of dashboard.panels) {
    if (panel.sectionId && byId.has(panel.sectionId)) byId.get(panel.sectionId)!.push(panel);
    else defaultPanels.push(panel);
  }
  const payloads: ChartDashboardSectionPayload[] = [];
  if (defaultPanels.length > 0 || declared.length === 0) {
    payloads.push({ id: CHART_DASHBOARD_DEFAULT_SECTION_ID, title: 'Geral', panels: defaultPanels });
  }
  for (const section of declared) {
    payloads.push({
      id: section.id,
      title: section.title,
      ...(section.description !== undefined ? { description: section.description } : {}),
      ...(section.category !== undefined ? { category: section.category } : {}),
      ...(section.collapsible !== undefined ? { collapsible: section.collapsible } : {}),
      ...(section.collapsedByDefault !== undefined ? { collapsedByDefault: section.collapsedByDefault } : {}),
      panels: byId.get(section.id) ?? [],
    });
  }
  return payloads;
}

// ---------------------------------------------------------------------------------------------------------------------
// Variáveis → consultas da F2
// ---------------------------------------------------------------------------------------------------------------------

export type ChartVariableValues = Partial<Record<ChartVariableName, string[]>>;

export interface ExpandedPanelQuery extends ChartQueryItem {
  /** refId do painel que originou esta consulta. */
  sourceRefId: string;
  legend: string | null;
}

export interface ExpandedPanel {
  queries: ExpandedPanelQuery[];
  /** Variáveis exigidas pelo painel e ainda sem valor. */
  missing: ChartVariableName[];
  /** Valores descartados por excesso (acima de `maxMultiValues`, ou `maxRepeatValues` na variável repetida). */
  truncated: boolean;
}

/** Troca `$variável` pelos valores selecionados; variável múltipla repete a consulta por valor (refId `A_1`, `A_2`…). */
export function expandPanelQueries(panel: ChartPanelDefinition, values: ChartVariableValues): ExpandedPanel {
  const queries: ExpandedPanelQuery[] = [];
  const missing = new Set<ChartVariableName>();
  let truncated = false;
  for (const query of panel.queries) {
    const [key, raw] = Object.entries(query.target)[0] as [keyof ChartPanelTarget, string];
    const reference = VARIABLE_REF.exec(raw);
    let ids: string[];
    if (reference) {
      const selected = (values[reference[1] as ChartVariableName] ?? []).filter((id) => ENTITY_ID.test(id));
      if (!selected.length) {
        missing.add(reference[1] as ChartVariableName);
        continue;
      }
      const cap = panel.repeat?.variable === reference[1] ? CHART_DASHBOARD_LIMITS.maxRepeatValues : CHART_DASHBOARD_LIMITS.maxMultiValues;
      if (selected.length > cap) truncated = true;
      ids = selected.slice(0, cap);
    } else {
      ids = [raw];
    }
    ids.forEach((id, index) => {
      queries.push({
        refId: ids.length > 1 ? `${query.refId}_${index + 1}` : query.refId,
        sourceRefId: query.refId,
        metric: query.metric,
        target: { [key]: id },
        ...(query.reducer ? { reducer: query.reducer } : {}),
        legend: query.legend ?? null,
      });
    });
  }
  if (queries.length > CHART_QUERY_LIMITS.maxQueriesPerRequest) {
    truncated = true;
    queries.length = CHART_QUERY_LIMITS.maxQueriesPerRequest;
  }
  return { queries, missing: [...missing], truncated };
}

/** Variáveis efetivamente usadas pelos painéis (para destacar o que falta selecionar). */
export function dashboardReferencedVariables(dashboard: ChartDashboardDefinition): ChartVariableName[] {
  const used = new Set<ChartVariableName>();
  for (const panel of dashboard.panels) {
    for (const query of panel.queries) {
      for (const value of Object.values(query.target)) {
        const reference = typeof value === 'string' ? VARIABLE_REF.exec(value) : null;
        if (reference) used.add(reference[1] as ChartVariableName);
      }
    }
  }
  return CHART_VARIABLE_NAMES.filter((name) => used.has(name));
}

/** Monta o texto da legenda de uma série. */
export function chartLegendText(legend: string | null, fallback: string, targetLabel: string | null, multi: boolean): string {
  const target = targetLabel ?? '';
  if (legend) return legend.replace(/\{\{\s*target\s*\}\}/g, target).trim() || fallback;
  return multi && target ? `${fallback} · ${target}` : fallback;
}
