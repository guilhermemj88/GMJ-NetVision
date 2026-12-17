/**
 * AION_CHARTS — provedor de LABORATÓRIO (sem IA, sem rede, sem custo). Equivalente a `GMJ-AI-NOC/core/providers/lab.py`.
 *
 * Planeador determinístico de pedidos em português que emite AS MESMAS chamadas de ferramenta que o modelo real emitiria:
 * passa pela mesma allowlist, validação e auditoria. Serve para demonstração, testes e homologação sem chave da OpenAI.
 * Reconhece um conjunto limitado de pedidos (criar dashboard por POP/uplinks, acrescentar métricas, comparar interfaces,
 * trocar período, reordenar e remover painéis) e responde com honestidade quando não percebe ou a métrica não existe.
 */
import {
  AION_CHARTS_OPERATIONAL_LIMITS,
  CHART_DASHBOARD_LIMITS,
  findFreeChartSlot,
  type ChartDashboardVariable,
  type ChartGridPos,
  type ChartPanelDefinition,
  type ChartPanelQuery,
  type ChartVariableName,
} from '@gmj/shared';
import type { ChartsModelItem, ChartsModelProvider, ChartsModelRequest, ChartsModelTurn, ChartsToolCall } from './provider';

export const LAB_PREFIX = 'Modo laboratório (sem IA).';
export const USER_OPEN = '<pedido_do_utilizador>';
export const USER_CLOSE = '</pedido_do_utilizador>';

type Family = 'traffic' | 'utilization' | 'discards' | 'errors' | 'crc' | 'optical' | 'bgp' | 'cpu' | 'uptime' | 'ppp';

const FAMILY_PATTERNS: ReadonlyArray<[Family, RegExp]> = [
  ['traffic', /\b(trafego|trafico|banda|throughput)\b/],
  ['utilization', /\b(utiliza\w*|ocupa\w*)\b/],
  ['discards', /\b(descart\w*|drops?)\b/],
  ['crc', /\bcrc\b/],
  ['errors', /\berros?\b/],
  ['optical', /\b(optic\w*|potencia|dbm|luz|sfp)\b/],
  ['bgp', /\b(bgp|peers?|prefixos?)\b/],
  ['cpu', /\b(cpu|processador)\b/],
  ['uptime', /\b(uptime|tempo ligado)\b/],
  ['ppp', /\b(pppoe|ppp|assinantes online|sessoes ppp)\b/],
];

const UNKNOWN_METRICS: ReadonlyArray<[string, RegExp]> = [
  ['temperatura', /\btemperatura\b/],
  ['memória', /\bmemoria\b/],
  ['latência', /\blatencia\b/],
  ['jitter', /\bjitter\b/],
  ['perda de pacotes', /\bperda de pacotes\b/],
  ['ventoinhas', /\b(ventoinha|fans?|cooler)\w*\b/],
  ['fontes de energia', /\b(fonte de energia|fontes|psu|energia)\b/],
];

const ALL_VARIABLES: Record<ChartVariableName, ChartDashboardVariable> = {
  site: { name: 'site', label: 'POP' },
  device: { name: 'device', label: 'Equipamento' },
  interface: { name: 'interface', label: 'Interfaces', multi: true },
  bgpPeer: { name: 'bgpPeer', label: 'Peers BGP', multi: true },
};

function timeText(from: string): string {
  const match = /^now-(\d+)([mhdw])$/.exec(from);
  if (!match) return from;
  const amount = Number(match[1]);
  const unit = { m: ['minuto', 'minutos'], h: ['hora', 'horas'], d: ['dia', 'dias'], w: ['semana', 'semanas'] }[match[2] as 'm' | 'h' | 'd' | 'w'];
  return amount === 1 ? `o último ${unit[0]}` : `${amount} ${unit[1]}`;
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function stripQuotes(value: unknown): string {
  return typeof value === 'string' ? value.replace(/^«|»$/g, '') : '';
}

const q = (refId: string, metric: ChartPanelQuery['metric'], target: ChartPanelQuery['target'], legend: string, reducer?: ChartPanelQuery['reducer']): ChartPanelQuery => ({
  refId,
  metric,
  target,
  legend,
  ...(reducer ? { reducer } : {}),
});
const IF = { interfaceId: '$interface' };
const DEV = { deviceId: '$device' };
const PEER = { bgpPeerId: '$bgpPeer' };

interface PanelBlueprint {
  id: string;
  type: ChartPanelDefinition['type'];
  title: string;
  description?: string;
  w: number;
  h: number;
  queries: ChartPanelQuery[];
  variables: ChartVariableName[];
}

const BLUEPRINTS: Record<Family, PanelBlueprint> = {
  traffic: { id: 'trafego', type: 'timeseries', title: 'Tráfego RX / TX', w: 24, h: 8, variables: ['interface'], queries: [q('RX', 'interface.traffic.rx_bps', IF, 'RX {{target}}'), q('TX', 'interface.traffic.tx_bps', IF, 'TX {{target}}')] },
  utilization: {
    id: 'utilizacao', type: 'timeseries', title: 'Utilização', w: 12, h: 7, variables: ['interface'],
    queries: [q('RX', 'interface.utilization.rx_percent', IF, 'RX {{target}}'), q('TX', 'interface.utilization.tx_percent', IF, 'TX {{target}}')],
  },
  discards: { id: 'descartes', type: 'timeseries', title: 'Descartes', w: 12, h: 7, variables: ['interface'], queries: [q('DRX', 'interface.discards.rx', IF, 'Descartes RX {{target}}'), q('DTX', 'interface.discards.tx', IF, 'Descartes TX {{target}}')] },
  errors: { id: 'erros', type: 'timeseries', title: 'Erros RX / TX', w: 12, h: 7, variables: ['interface'], queries: [q('ERX', 'interface.errors.rx', IF, 'Erros RX {{target}}'), q('ETX', 'interface.errors.tx', IF, 'Erros TX {{target}}')] },
  crc: {
    id: 'erros-crc', type: 'timeseries', title: 'Erros de entrada (inclui CRC)', description: 'ifInErrors: inclui CRC, alinhamento e quadros inválidos (não há contador CRC separado).', w: 12, h: 7, variables: ['interface'],
    queries: [q('CRC', 'interface.errors.rx', IF, 'Erros de entrada {{target}}')],
  },
  optical: {
    id: 'optica', type: 'timeseries', title: 'Potência óptica', description: 'Mínimo de cada intervalo: evidencia degradação.', w: 24, h: 7, variables: ['interface'],
    queries: [q('ORX', 'interface.optical.rx_dbm', IF, 'RX {{target}}', 'min'), q('OTX', 'interface.optical.tx_dbm', IF, 'TX {{target}}', 'min')],
  },
  bgp: { id: 'bgp', type: 'timeseries', title: 'Sessões BGP', w: 24, h: 7, variables: ['bgpPeer'], queries: [q('PFX', 'bgp.peer.received_prefixes', PEER, 'Prefixos {{target}}'), q('EST', 'bgp.peer.established_percent', PEER, 'Estabelecida {{target}}')] },
  cpu: { id: 'cpu', type: 'stat', title: 'CPU (valor atual)', w: 6, h: 4, variables: ['device'], queries: [q('CPU', 'device.cpu.percent', DEV, 'CPU {{target}}')] },
  uptime: { id: 'uptime', type: 'timeseries', title: 'Uptime', w: 12, h: 7, variables: ['device'], queries: [q('UP', 'device.uptime.seconds', DEV, 'Uptime {{target}}')] },
  ppp: { id: 'ppp-atual', type: 'stat', title: 'PPP online (valor atual)', w: 6, h: 4, variables: ['device'], queries: [q('PPP', 'device.ppp.online', DEV, 'PPP {{target}}')] },
};

const FAMILY_LABEL: Record<Family, string> = {
  traffic: 'tráfego', utilization: 'utilização', discards: 'descartes', errors: 'erros', crc: 'erros CRC', optical: 'potência óptica', bgp: 'BGP', cpu: 'CPU', uptime: 'uptime', ppp: 'PPP online',
};

function panelFamilies(panel: { title: unknown; queries: Array<{ metric: string }> }): Set<Family> {
  const families = new Set<Family>();
  const title = normalize(stripQuotes(panel.title));
  for (const query of panel.queries) {
    if (query.metric.includes('.traffic.')) families.add('traffic');
    if (query.metric.includes('.utilization.')) families.add('utilization');
    if (query.metric.includes('.discards.')) families.add('discards');
    if (query.metric.includes('.errors.')) families.add('errors');
    if (query.metric.includes('.optical.')) families.add('optical');
    if (query.metric.startsWith('bgp.')) families.add('bgp');
    if (query.metric === 'device.cpu.percent') families.add('cpu');
    if (query.metric === 'device.uptime.seconds') families.add('uptime');
    if (query.metric.startsWith('device.ppp')) families.add('ppp');
  }
  if (title.includes('crc')) families.add('crc');
  return families;
}

export interface LabIntent {
  create: boolean;
  pop: string | null;
  uplink: boolean;
  families: Family[];
  unknown: string[];
  time: { from: string; to: string } | null;
  compare: boolean;
  remove: boolean;
  move: boolean;
  add: boolean;
  title: string | null;
  /** «Um painel por interface», «todas as portas 100GE…». */
  perInterface: boolean;
  /** Tipo de porta pedido (`100GE`, `10GE`, `Eth-Trunk`…). */
  port: string | null;
  /** Termos que parecem nomes de equipamento (`S6750`, `BHE-VTA`). */
  deviceTerms: string[];
  columns: number;
}

const PORT_TYPE = /\b(\d{1,3}ge|xge|eth-trunk|gigabitethernet)\b/i;
const DEVICE_TERM = /\b(?:[A-Za-z]{1,6}\d{3,5}[A-Za-z0-9-]*|[A-Z]{2,}(?:-[A-Z0-9]+)+)\b/g;

export function parseLabIntent(original: string): LabIntent {
  const text = normalize(original);
  const families = FAMILY_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([family]) => family);
  // «erros CRC» pede só o painel de CRC (não erros RX/TX separados).
  const finalFamilies = families.includes('crc') ? families.filter((family) => family !== 'errors') : families;
  let time: LabIntent['time'] = null;
  const amount = /(\d{1,3})\s*(minutos?|min|horas?|h|dias?|d|semanas?|meses|mes)\b/.exec(text);
  if (amount) {
    const value = Number(amount[1]);
    const unit = amount[2]!;
    const expr = unit.startsWith('min') ? `${value}m` : unit.startsWith('h') ? `${value}h` : unit.startsWith('d') ? `${value}d` : unit.startsWith('sem') ? `${value * 7}d` : `${value * 30}d`;
    time = { from: `now-${expr}`, to: 'now' };
  } else if (/\b(ultima|uma) semana\b/.test(text)) time = { from: 'now-7d', to: 'now' };
  else if (/\b(ultimo|um) mes\b/.test(text)) time = { from: 'now-30d', to: 'now' };
  else if (/\b(ultimo|um) dia\b|\bhoje\b/.test(text)) time = { from: 'now-24h', to: 'now' };
  const popMatch = /\b(?:pop|site)\s+(?:de\s+|do\s+|da\s+)?([A-Za-zÀ-ÿ0-9][\wÀ-ÿ-]{0,30}(?:\s+(?!nas?\b|nos?\b|com\b|e\b|para\b|em\b|ultim)[A-Za-zÀ-ÿ][\wÀ-ÿ-]{0,30})?)/i.exec(original);
  const titleMatch = /(?:título|titulo|nome)\s*(?:para|de|:)?\s*["«“]([^"»”]{1,100})["»”]/i.exec(original);
  const remove = /\b(remove|remova|tira|tire|retira|retire|apaga|apague|elimina|elimine)\b/.test(text);
  const move = /\b(acima|em cima|no topo|para o topo|primeiro lugar|antes dos outros)\b/.test(text);
  return {
    create: /\b(cria|crie|criar|monta|monte|gera|gere|novo dashboard|faz um dashboard|faca um dashboard)\b/.test(text),
    pop: popMatch ? popMatch[1]!.trim() : null,
    uplink: /\buplinks?\b/.test(text),
    families: finalFamilies,
    unknown: UNKNOWN_METRICS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label),
    time,
    compare: /\bcompar\w*\b/.test(text),
    remove,
    move: move && !remove,
    add: !remove && !move && /\b(acrescenta|acrescente|adiciona|adicione|inclui|inclua|coloca|coloque|poe|ponha|mostra|mostre|quero)\b/.test(text),
    title: titleMatch ? titleMatch[1]!.trim() : null,
    perInterface: /\b(todas as (portas|interfaces)|cada (interface|porta)|um painel por (interface|porta)|separad\w*|separando)\b/.test(text),
    port: PORT_TYPE.exec(original)?.[1] ?? null,
    deviceTerms: (original.match(DEVICE_TERM) ?? []).filter((term) => !PORT_TYPE.test(term) && !/^(RX|TX|RX-TX)$/i.test(term)),
    columns: /\b(uma|1) coluna\b/.test(text) ? 1 : /\b(tres|3) colunas\b/.test(text) ? 3 : 2,
  };
}

/** Métricas de interface que sabem virar um painel por porta. */
const PER_INTERFACE: ReadonlyArray<Family> = ['traffic', 'utilization', 'discards', 'errors', 'crc', 'optical'];
// 14 operações mantêm a resposta estimada abaixo de `maxOutputTokensPerCall` (1500) no modo laboratório.
const BATCH = 14;

interface FoundInterface {
  id: string;
  name: string;
  alias: string;
}

/** Painel de UMA interface, com alvo literal e sem o nome do alvo nas legendas. */
function interfacePanel(family: Family, id: string, iface: FoundInterface, gridPos: ChartGridPos): Record<string, unknown> {
  const blueprint = BLUEPRINTS[family];
  return {
    op: 'add_panel',
    panel: {
      id,
      type: blueprint.type,
      title: `${iface.name} — ${blueprint.title}`.slice(0, CHART_DASHBOARD_LIMITS.maxTitleLength),
      ...(iface.alias ? { description: iface.alias.slice(0, CHART_DASHBOARD_LIMITS.maxDescriptionLength) } : {}),
      gridPos,
      queries: blueprint.queries.map((query) => ({
        ...query,
        target: { interfaceId: iface.id },
        legend: (query.legend ?? '').replace(/\s*\{\{target\}\}/, '').trim() || blueprint.title,
      })),
    },
  };
}

interface ToolOutput {
  name: string;
  args: Record<string, unknown>;
  output: Record<string, unknown>;
}

interface DraftView {
  version: number;
  draft: { title: string; variables: ChartDashboardVariable[]; panels: Array<{ id: string; title: string; gridPos: ChartGridPos; queries: ChartPanelQuery[] }> } | null;
  selected: Partial<Record<ChartVariableName, string[]>>;
}

function readDraft(outputs: ToolOutput[]): DraftView | null {
  const entry = [...outputs].reverse().find((item) => item.name === 'charts_get_draft');
  if (!entry) return null;
  const output = entry.output as { version: number; draft: DraftView['draft']; selectedValues?: Record<string, string[]> };
  const selected: DraftView['selected'] = {};
  for (const [name, values] of Object.entries(output.selectedValues ?? {})) selected[name as ChartVariableName] = values.map((value) => value.split(' ')[0]!);
  return { version: output.version, draft: output.draft, selected };
}

function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

export class LabChartsProvider implements ChartsModelProvider {
  readonly name = 'lab' as const;
  readonly model = 'laboratorio-deterministico';
  readonly paid = false;
  private counter = 0;

  async complete(request: ChartsModelRequest): Promise<ChartsModelTurn> {
    if (request.signal.aborted) throw new Error('aborted');
    const lastUser = request.items.map((item, index) => ({ item, index })).filter(({ item }) => item.type === 'user').pop();
    const raw = lastUser?.item.type === 'user' ? lastUser.item.text : '';
    const start = raw.indexOf(USER_OPEN);
    const end = raw.lastIndexOf(USER_CLOSE);
    const userText = start >= 0 && end > start ? raw.slice(start + USER_OPEN.length, end).trim() : raw;
    const outputs = this.outputsSince(request.items, lastUser?.index ?? 0);
    const step = this.plan(userText, outputs);
    const inputTokens = estimateTokens(request.items) + estimateTokens(request.instructions);
    if ('text' in step) return { calls: [], text: `${LAB_PREFIX} ${step.text}`, raw: [], inputTokens, outputTokens: estimateTokens(step.text), costUsd: 0 };
    this.counter += 1;
    const call: ChartsToolCall = { id: `lab-${this.counter}`, name: step.call, args: step.args };
    return { calls: [call], text: '', raw: [], inputTokens, outputTokens: estimateTokens(call), costUsd: 0 };
  }

  private outputsSince(items: ChartsModelItem[], index: number): ToolOutput[] {
    const calls = new Map<string, ChartsToolCall>();
    const outputs: ToolOutput[] = [];
    for (const item of items.slice(index)) {
      if (item.type === 'assistant') for (const call of item.turn.calls) calls.set(call.id, call);
      if (item.type === 'tool') outputs.push({ name: item.name, args: (calls.get(item.callId)?.args as Record<string, unknown>) ?? {}, output: (item.output as Record<string, unknown>) ?? {} });
    }
    return outputs;
  }

  /** Um passo de cada vez: devolve a próxima chamada de ferramenta ou a resposta final. */
  plan(userText: string, outputs: ToolOutput[]): { call: string; args: Record<string, unknown> } | { text: string } {
    const intent = parseLabIntent(userText);
    const draftView = readDraft(outputs);
    if (!draftView) return { call: 'charts_get_draft', args: {} };
    const failed = outputs.find((item) => item.output.ok === false && item.name !== 'charts_validate_draft');
    if (failed) return { text: `Não consegui aplicar o pedido: ${String(failed.output.message ?? failed.output.error)}` };
    const notes: string[] = [];
    if (intent.unknown.length) notes.push(`Não existe métrica de ${intent.unknown.join(', ')} no catálogo dos gráficos; não acrescentei esse painel.`);
    if (intent.families.includes('crc')) notes.push('Não há contador CRC separado: usei «Erros RX» (ifInErrors), que inclui os erros de CRC.');
    if (intent.families.includes('cpu')) notes.push('CPU não tem histórico gravado: entra como valor atual.');

    const creating = !draftView.draft || intent.create;
    if (creating && (intent.perInterface || intent.port) && intent.deviceTerms.length) return this.planPerInterface(intent, draftView, outputs, notes);
    return creating ? this.planCreate(intent, draftView, outputs, notes) : this.planModify(intent, draftView, outputs, notes);
  }

  private find(outputs: ToolOutput[], name: string, predicate: (item: ToolOutput) => boolean = () => true): ToolOutput | undefined {
    return outputs.find((item) => item.name === name && predicate(item));
  }

  private finish(outputs: ToolOutput[], text: string): { call: string; args: Record<string, unknown> } | { text: string } {
    if (!this.find(outputs, 'charts_validate_draft')) return { call: 'charts_validate_draft', args: {} };
    const validation = this.find(outputs, 'charts_validate_draft')!.output;
    if (validation.ok === false) return { text: `${text} Atenção: o rascunho tem problemas de validação.` };
    return { text };
  }

  private blueprintOps(families: Family[], existing: Array<{ id: string; gridPos: ChartGridPos }>): Array<Record<string, unknown>> {
    const placed = existing.map((panel) => ({ id: panel.id, gridPos: panel.gridPos }));
    const ops: Array<Record<string, unknown>> = [];
    for (const family of families) {
      const blueprint = BLUEPRINTS[family];
      if (placed.length >= AION_CHARTS_OPERATIONAL_LIMITS.maxPanels) break;
      const gridPos = findFreeChartSlot(placed, blueprint.w, blueprint.h);
      const id = placed.some((panel) => panel.id === blueprint.id) ? `${blueprint.id}-${placed.length + 1}` : blueprint.id;
      placed.push({ id, gridPos });
      ops.push({ op: 'add_panel', panel: { id, type: blueprint.type, title: blueprint.title, ...(blueprint.description ? { description: blueprint.description } : {}), gridPos, queries: blueprint.queries } });
    }
    return ops;
  }

  private neededVariables(families: Family[], current: ChartDashboardVariable[]): ChartDashboardVariable[] | null {
    const names = new Set(current.map((variable) => variable.name));
    const before = names.size;
    for (const family of families) {
      const vars = BLUEPRINTS[family].variables;
      if (vars.length) names.add('site');
      if (vars.length) names.add('device');
      for (const name of vars) names.add(name);
    }
    if (names.size === before) return null;
    const order: ChartVariableName[] = ['site', 'device', 'interface', 'bgpPeer'];
    return order.filter((name) => names.has(name)).map((name) => current.find((variable) => variable.name === name) ?? ALL_VARIABLES[name]);
  }

  private planCreate(intent: LabIntent, view: DraftView, outputs: ToolOutput[], notes: string[]) {
    let families = intent.families.length ? intent.families : intent.uplink || intent.pop ? (['traffic', 'utilization'] as Family[]) : [];
    if (!families.length) {
      if (intent.unknown.length) return { text: notes.join(' ') };
      return { text: 'Não percebi que dashboard pretende. Exemplo: «Cria um dashboard com o tráfego dos uplinks do POP Centro nas últimas 24 horas».' };
    }
    // Tráfego sempre primeiro quando pedido com outras métricas de interface.
    families = [...new Set(families)].sort((a, b) => Number(b === 'traffic') - Number(a === 'traffic'));
    const interfaceFamilies = families.some((family) => BLUEPRINTS[family].variables.includes('interface'));

    let site: string | null = null;
    if (intent.pop) {
      const search = this.find(outputs, 'charts_search_sites', (item) => item.args.query === intent.pop);
      if (!search) return { call: 'charts_search_sites', args: { query: intent.pop } };
      const items = (search.output.items as Array<{ value: string }> | undefined) ?? [];
      const exact = items.find((item) => normalize(item.value) === normalize(intent.pop!)) ?? (items.length === 1 ? items[0] : undefined);
      if (exact) site = exact.value;
      else {
        const all = this.find(outputs, 'charts_search_sites', (item) => item.args.query === undefined);
        if (!all) return { call: 'charts_search_sites', args: {} };
        const names = ((all.output.items as Array<{ value: string }> | undefined) ?? []).map((item) => item.value);
        notes.unshift(`Não encontrei o POP «${intent.pop}» no inventário desta operadora (POPs disponíveis: ${names.join(', ') || 'nenhum'}). Deixei as variáveis por selecionar.`);
      }
    }
    let devices: Array<{ id: string; name: string }> = [];
    if (site) {
      const search = this.find(outputs, 'charts_search_devices');
      if (!search) return { call: 'charts_search_devices', args: { site } };
      devices = ((search.output.items as Array<{ id: string; name: string }> | undefined) ?? []).map((item) => ({ id: item.id, name: stripQuotes(item.name) }));
    }
    let chosen: { deviceId: string; ids: string[]; names: string[] } | null = null;
    if (devices.length && interfaceFamilies) {
      const search = this.find(outputs, 'charts_search_interfaces');
      const deviceIds = devices.slice(0, 5).map((device) => device.id);
      if (!search) return { call: 'charts_search_interfaces', args: { deviceIds, ...(intent.uplink ? { query: 'uplink' } : {}) } };
      const items = (search.output.items as Array<{ id: string; deviceId: string; name: string }> | undefined) ?? [];
      const first = items[0];
      if (first) {
        const sameDevice = items.filter((item) => item.deviceId === first.deviceId).slice(0, intent.uplink ? AION_CHARTS_OPERATIONAL_LIMITS.maxMultiValues : 2);
        chosen = { deviceId: first.deviceId, ids: sameDevice.map((item) => item.id), names: sameDevice.map((item) => stripQuotes(item.name)) };
      } else if (intent.uplink) notes.push('Não encontrei interfaces de uplink nos equipamentos deste POP; selecione as interfaces no editor.');
    }

    const apply = this.find(outputs, 'charts_apply_operations');
    if (!apply) {
      const what = families.map((family) => FAMILY_LABEL[family]).join(', ');
      const where = site ? ` — ${intent.uplink ? 'uplinks ' : ''}POP ${site}` : intent.pop ? ` — POP ${intent.pop}` : '';
      const title = (intent.title ?? `${what.charAt(0).toUpperCase()}${what.slice(1)}${where}`).slice(0, CHART_DASHBOARD_LIMITS.maxTitleLength);
      const variables = this.neededVariables(families, []) ?? [];
      const ops: Array<Record<string, unknown>> = [
        { op: 'set_title', title },
        { op: 'set_description', description: 'Criado pelo AION (modo GRÁFICOS). Revise antes de guardar.' },
        { op: 'set_time', time: intent.time ?? { from: 'now-24h', to: 'now' } },
        { op: 'set_variables', variables },
        ...this.blueprintOps(families, []),
      ];
      // Partindo de outro rascunho («cria» com rascunho existente): substitui os painéis antigos.
      for (const panel of view.draft?.panels ?? []) ops.push({ op: 'remove_panel', panelId: panel.id });
      return { call: 'charts_apply_operations', args: { baseVersion: view.version, operations: reorderRemovals(ops) } };
    }
    if (site && !this.find(outputs, 'charts_set_variable_values')) {
      const values: Record<string, string[]> = { site: [site] };
      const deviceId = chosen?.deviceId ?? devices[0]?.id;
      if (deviceId) values.device = [deviceId];
      if (chosen) values.interface = chosen.ids;
      return { call: 'charts_set_variable_values', args: values };
    }
    const deviceName = chosen ? devices.find((device) => device.id === chosen!.deviceId)?.name : null;
    const summary = `Criei o rascunho com ${families.length} painel(is): ${families.map((family) => FAMILY_LABEL[family]).join(', ')}.`;
    const selection = chosen ? ` Pré-visualização com ${chosen.names.join(' e ')} de ${deviceName}.` : '';
    return this.finish(outputs, `${summary}${selection} ${notes.join(' ')} Reveja e abra no editor para guardar.`.replace(/\s+/g, ' ').trim());
  }

  private planPerInterface(intent: LabIntent, view: DraftView, outputs: ToolOutput[], notes: string[]) {
    const terms = intent.deviceTerms.map(normalize);
    // O termo com hífen é o mais específico (o nome do local); os restantes filtram o resultado.
    const main = intent.deviceTerms.find((term) => term.includes('-')) ?? intent.deviceTerms[0]!;
    const devicesFound = this.find(outputs, 'charts_search_devices');
    if (!devicesFound) return { call: 'charts_search_devices', args: { query: main, limit: 50 } };
    const devices = ((devicesFound.output.items as Array<{ id: string; name: string }> | undefined) ?? [])
      .map((item) => ({ id: item.id, name: stripQuotes(item.name) }))
      .filter((item) => terms.every((term) => normalize(item.name).includes(term)));
    if (!devices.length) return { text: `Não encontrei nenhum equipamento com «${intent.deviceTerms.join(' ')}» no inventário desta operadora. Nada foi criado.` };
    if (devices.length > 1) return { text: `Há ${devices.length} equipamentos possíveis (${devices.slice(0, 6).map((item) => item.name).join(', ')}). Indique qual. Nada foi criado.` };
    const device = devices[0]!;

    const interfacesFound = this.find(outputs, 'charts_search_interfaces');
    if (!interfacesFound) return { call: 'charts_search_interfaces', args: { deviceIds: [device.id], ...(intent.port ? { query: intent.port } : {}), limit: 50 } };
    const listed = (interfacesFound.output.items as Array<{ id: string; name: string; alias: string | null }> | undefined) ?? [];
    const matching: FoundInterface[] = listed
      .map((item) => ({ id: item.id, name: stripQuotes(item.name), alias: stripQuotes(item.alias) }))
      // A busca também olha a descrição: aqui o tipo de porta tem de estar no NOME, e subinterfaces ficam de fora.
      .filter((item) => (!intent.port || normalize(item.name).startsWith(normalize(intent.port))) && !item.name.includes('.'));
    if (!matching.length) return { text: `Não encontrei portas ${intent.port ?? ''} em ${device.name}. Nada foi criado.`.replace('  ', ' ') };

    const requested = intent.families.filter((family) => PER_INTERFACE.includes(family));
    const families = [...new Set<Family>(requested.length ? requested : ['traffic'])].sort((a, b) => Number(b === 'traffic') - Number(a === 'traffic'));
    const room = Math.floor(AION_CHARTS_OPERATIONAL_LIMITS.maxPanels / families.length);
    const chosen = matching.slice(0, room);
    const columns = intent.columns;
    const width = 24 / columns;
    const old = view.draft?.panels ?? [];
    const adds = chosen.flatMap((iface, row) =>
      families.map((family, index) => {
        const position = row * families.length + index;
        const gridPos = { x: (position % columns) * width, y: Math.floor(position / columns) * 7, w: width, h: 7 };
        return interfacePanel(family, `v${view.version}-${row + 1}-${BLUEPRINTS[family].id}`, iface, gridPos);
      }),
    );
    // Troca um por um, para o rascunho nunca passar do teto nem ficar vazio entre lotes.
    const swaps: Array<Record<string, unknown>> = [];
    for (let index = 0; index < Math.max(old.length, adds.length); index += 1) {
      if (old[index]) swaps.push({ op: 'remove_panel', panelId: old[index]!.id });
      if (adds[index]) swaps.push(adds[index]!);
    }
    const what = families.map((family) => FAMILY_LABEL[family]).join(' e ');
    const operations: Array<Record<string, unknown>> = [
      { op: 'set_title', title: (intent.title ?? `${device.name}: ${what} por interface${intent.port ? ` ${intent.port}` : ''}`).slice(0, CHART_DASHBOARD_LIMITS.maxTitleLength) },
      { op: 'set_description', description: 'Criado pelo AION (modo GRÁFICOS). Revise antes de usar.' },
      { op: 'set_time', time: intent.time ?? { from: 'now-24h', to: 'now' } },
      ...swaps,
      { op: 'set_variables', variables: [] },
    ];
    if (operations.length > 8 * BATCH) return { text: 'Este rascunho já tem muitos painéis para substituir de uma vez: comece uma nova conversa e repita o pedido.' };

    const applied = outputs.filter((item) => item.name === 'charts_apply_operations');
    if (applied.length * BATCH < operations.length) {
      const last = applied.at(-1)?.output as { version?: number } | undefined;
      return { call: 'charts_apply_operations', args: { baseVersion: last?.version ?? view.version, operations: operations.slice(applied.length * BATCH, (applied.length + 1) * BATCH) } };
    }
    if (matching.length > chosen.length) notes.push(`${matching.length - chosen.length} porta(s) ficaram de fora: um dashboard tem no máximo ${AION_CHARTS_OPERATIONAL_LIMITS.maxPanels} painéis.`);
    const total = (interfacesFound.output.total as number | undefined) ?? listed.length;
    if (total > listed.length) notes.push(`A busca devolveu ${listed.length} de ${total} interfaces; refine o pedido para ver as restantes.`);
    const summary = `Criei ${adds.length} painel(is) em ${columns} coluna(s): ${what} de ${chosen.length} porta(s)${intent.port ? ` ${intent.port}` : ''} de ${device.name}, um painel por interface.`;
    return this.finish(outputs, `${summary} ${notes.join(' ')} Nada foi guardado.`.replace(/\s+/g, ' ').trim());
  }

  private planModify(intent: LabIntent, view: DraftView, outputs: ToolOutput[], notes: string[]) {
    const draft = view.draft!;
    const ops: Array<Record<string, unknown>> = [];
    const done: string[] = [];
    let needsValues: Record<string, string[]> | null = null;

    if (intent.title) {
      ops.push({ op: 'set_title', title: intent.title });
      done.push('troquei o título');
    }
    if (intent.time) {
      ops.push({ op: 'set_time', time: intent.time });
      done.push(`período alterado para ${timeText(intent.time.from)}`);
    }
    const matching = (family: Family) => draft.panels.filter((panel) => panelFamilies(panel).has(family));
    if (intent.remove) {
      const targets = intent.families.flatMap((family) => matching(family));
      if (!targets.length) notes.push(`Não há painel de ${intent.families.map((family) => FAMILY_LABEL[family]).join(', ') || 'esse tipo'} neste rascunho.`);
      for (const panel of new Set(targets)) ops.push({ op: 'remove_panel', panelId: panel.id });
      if (targets.length) done.push(`removi ${targets.length} painel(is)`);
    }
    if (intent.move) {
      const family = intent.families[0];
      const targets = family ? matching(family) : [];
      if (targets.length) {
        const ids = [...targets.map((panel) => panel.id), ...draft.panels.filter((panel) => !targets.includes(panel)).map((panel) => panel.id)];
        ops.push({ op: 'reorder_panels', panelIds: ids });
        done.push(`coloquei ${FAMILY_LABEL[family!]} no topo`);
      } else notes.push('Não encontrei esse painel no rascunho.');
    }
    // Rascunho «um painel por interface»: a métrica nova entra para cada interface que já lá está.
    const literals = new Map<string, FoundInterface>();
    if (!draft.variables.some((variable) => variable.name === 'interface')) {
      for (const panel of draft.panels) {
        const id = panel.queries[0]?.target.interfaceId;
        if (id && !id.startsWith('$')) literals.set(id, { id, name: stripQuotes(panel.title).split(' — ')[0]!, alias: '' });
      }
    }
    const adding = intent.add || (!intent.remove && !intent.move && !intent.compare && !intent.time && intent.families.length > 0);
    if (adding && literals.size) {
      const families = intent.families.filter((family) => PER_INTERFACE.includes(family) && !matching(family).length);
      const placed = draft.panels.map((panel) => ({ id: panel.id, gridPos: panel.gridPos }));
      const width = draft.panels[0]?.gridPos.w ?? 12;
      let skipped = 0;
      let serial = 0;
      for (const family of families) {
        for (const iface of literals.values()) {
          if (placed.length >= AION_CHARTS_OPERATIONAL_LIMITS.maxPanels || ops.length >= BATCH) {
            skipped += 1;
            continue;
          }
          serial += 1;
          const id = `v${view.version}-${serial}-${BLUEPRINTS[family].id}`;
          const gridPos = findFreeChartSlot(placed, width, 7);
          placed.push({ id, gridPos });
          ops.push(interfacePanel(family, id, iface, gridPos));
        }
      }
      if (families.length) done.push(`acrescentei ${families.map((family) => FAMILY_LABEL[family]).join(', ')} em cada interface`);
      if (skipped) notes.push(`${skipped} painel(is) ficaram de fora pelo limite de ${AION_CHARTS_OPERATIONAL_LIMITS.maxPanels}.`);
    } else if (adding) {
      const missingFamilies = intent.families.filter((family) => family === 'crc' || !matching(family).length);
      const already = intent.families.filter((family) => !missingFamilies.includes(family));
      if (already.length) notes.push(`Já existe painel de ${already.map((family) => FAMILY_LABEL[family]).join(', ')}.`);
      const variables = this.neededVariables(missingFamilies, draft.variables);
      if (variables) ops.push({ op: 'set_variables', variables });
      ops.push(...this.blueprintOps(missingFamilies, draft.panels));
      if (missingFamilies.length) done.push(`acrescentei ${missingFamilies.map((family) => FAMILY_LABEL[family]).join(', ')}`);
    }
    if (intent.compare) {
      const iface = draft.variables.find((variable) => variable.name === 'interface');
      if (!iface) notes.push('Este rascunho não tem a variável de interfaces.');
      else {
        if (!iface.multi) ops.push({ op: 'set_variables', variables: draft.variables.map((variable) => (variable.name === 'interface' ? { ...variable, multi: true } : variable)) });
        const traffic = matching('traffic')[0];
        if (traffic && !normalize(traffic.title).includes('comparacao')) ops.push({ op: 'update_panel', panelId: traffic.id, title: 'Tráfego RX / TX — comparação' });
        const selected = view.selected.interface ?? [];
        if (selected.length >= 2) needsValues = { interface: selected.slice(0, 2) };
        else {
          const device = view.selected.device?.[0];
          if (!device) notes.push('Selecione um equipamento para eu escolher as interfaces a comparar.');
          else {
            const search = this.find(outputs, 'charts_search_interfaces');
            if (!search) return { call: 'charts_search_interfaces', args: { deviceIds: [device], query: 'uplink' } };
            const items = (search.output.items as Array<{ id: string }> | undefined) ?? [];
            if (items.length >= 2) needsValues = { interface: items.slice(0, 2).map((item) => item.id) };
            else notes.push('Não encontrei duas interfaces de uplink nesse equipamento.');
          }
        }
        done.push('as interfaces passam a ser comparadas lado a lado em cada painel');
      }
    }

    const apply = this.find(outputs, 'charts_apply_operations');
    if (ops.length && !apply) return { call: 'charts_apply_operations', args: { baseVersion: view.version, operations: ops } };
    if (needsValues && !this.find(outputs, 'charts_set_variable_values')) return { call: 'charts_set_variable_values', args: needsValues };
    if (!ops.length && !needsValues) {
      if (notes.length) return { text: notes.join(' ') };
      return { text: 'Não percebi a alteração. Exemplos: «Acrescenta os erros CRC», «Troca o período para 7 dias», «Remove o painel BGP».' };
    }
    const text = `${done.length ? `${done.join('; ')}.` : ''} ${notes.join(' ')}`.trim();
    return this.finish(outputs, `${text.charAt(0).toUpperCase()}${text.slice(1)}`);
  }
}

/** Remoções dos painéis antigos antes de acrescentar os novos (evita colisão de ids e excesso de painéis). */
function reorderRemovals(ops: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const removals = ops.filter((op) => op.op === 'remove_panel');
  const others = ops.filter((op) => op.op !== 'remove_panel');
  const firstPanel = others.findIndex((op) => op.op === 'add_panel');
  if (firstPanel < 0) return [...others, ...removals];
  return [...others.slice(0, firstPanel), ...removals, ...others.slice(firstPanel)];
}
