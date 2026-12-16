/**
 * AION — modo GRÁFICOS (F4): contratos partilhados entre API e Web.
 *
 * O AION só produz RASCUNHOS de dashboard. A lista de ferramentas é fechada e executada pelo servidor do NetVision com o
 * RBAC do utilizador autenticado; gravar continua a exigir confirmação humana no editor (API da F3b).
 */
import {
  CHART_GRID_COLUMNS,
  type ChartDashboardDefinition,
  type ChartDashboardIssue,
  type ChartVariableName,
  type ChartVariableValues,
} from './chart-dashboard';

export const AION_CHARTS_SCOPE_NOTICE = 'AION — modo GRÁFICOS. Posso criar e editar dashboards, mas não executar comandos ou alterar equipamentos.';

/** Contexto exclusivo do assistente de gráficos (perfil próprio, sem ferramentas administrativas). */
export const AION_CHARTS_CONTEXT = 'AION_CHARTS' as const;

export const AION_CHARTS_LIMITS = {
  maxMessageChars: 2000,
  /** Chamadas de ferramenta por mensagem do utilizador (até 64, 12 por volta). */
  maxToolCallsPerTurn: 64,
  /** Máximo de chamadas de ferramenta numa única volta (resposta do modelo). */
  maxToolCallsPerRound: 12,
  /** Voltas ao modelo por mensagem (F3c: até 64 ferramentas + resposta final). */
  maxModelRoundsPerTurn: 16,
  /**
   * Tempo total de uma mensagem (todas as voltas): 900 s. Nginx/Next ficam acima (960 s); cada volta tem o seu
   * próprio limite de 300 s e o worker/broker/relay/proxy ficam alinhados abaixo desse valor por chamada.
   */
  turnTimeoutMs: 900_000,
  /** Tempo de uma chamada ao modelo (worker 300 s / broker 298 s / envelope 310 s; relay/proxy cobrem o total). */
  modelCallTimeoutMs: 300_000,
  /** Limite de tokens de entrada por chamada ao modelo (contexto enviado na volta). */
  maxInputTokensPerCall: 128_000,
  maxOutputTokensPerCall: 1_500,
  maxTokensPerTurn: 60_000,
  maxTokensPerUserDay: 400_000,
  maxCostUsdPerTurn: 0.25,
  maxCostUsdPerUserDay: 2,
  messagesPerMinute: 6,
  messagesPerDay: 120,
  previewsPerTurn: 2,
  /** Retenção das conversas (decisão do operador). */
  retentionDays: 7,
  maxConversationsPerUser: 20,
  maxMessagesPerConversation: 60,
  /** Mensagens anteriores reenviadas ao modelo como contexto. */
  contextMessages: 10,
  maxReplyChars: 1_500,
} as const;

/** Perfil de limites da release que compila estes valores (F3b: 24 painéis/8 voltas; F3c: 64 painéis/16 voltas). */
export const AION_CHARTS_LIMITS_PROFILE = 'F3c' as const;

/**
 * Limites operacionais do provider gmj-aion, alinhados ao worker HERMES v0.2.0:
 * entrada 128 000 tokens/chamada, saída 32 768 tokens/chamada (inclui reasoning), 16 voltas/mensagem,
 * 64 chamadas de ferramenta por mensagem (12 por volta), 20 pedidos/dia e orçamentos de pior caso
 * (16 × (128 000 + 32 768) por mensagem e 20 × esse valor por dia). Cada chamada ao modelo tem 300 s e o pedido
 * total 900 s. As proteções de consumo continuam ativas no serviço e no governador.
 */
export const AION_CHARTS_GMJ_AION_LIMITS = {
  maxInputTokensPerCall: 128_000,
  maxOutputTokensPerCall: 32_768,
  maxModelRoundsPerTurn: 16,
  maxToolCallsPerTurn: 64,
  maxToolCallsPerRound: 12,
  maxTokensPerTurn: 16 * (128_000 + 32_768),
  maxTokensPerUserDay: 20 * 16 * (128_000 + 32_768),
  messagesPerDay: 20,
  turnTimeoutMs: 900_000,
  modelCallTimeoutMs: 300_000,
} as const;

/**
 * Limites operacionais homologados do AION (independentes do editor manual).
 * O editor manual aceita dashboards maiores (ex.: 512 painéis), mas o AION mantém o contrato
 * operacional e os limites comunicados ao HERMES sem aumento automático.
 */
export const AION_CHARTS_OPERATIONAL_LIMITS = {
  maxPanels: 64,
  maxQueriesPerPanel: 12,
  maxVariables: 4,
  maxMultiValues: 8,
  maxRepeatValues: 64,
  maxExpandedPanels: 320,
} as const;

/** Operações por chamada `charts_apply_operations` (igual ao Zod da ferramenta). */
export const AION_CHARTS_MAX_OPERATIONS_PER_APPLY = 20;
/** Teto de operações por mensagem: um dashboard inteiro (64 painéis) mais variáveis e período. */
export const AION_CHARTS_MAX_OPERATIONS_PER_MESSAGE = AION_CHARTS_OPERATIONAL_LIMITS.maxPanels + 2 * AION_CHARTS_OPERATIONAL_LIMITS.maxVariables + 4;

/**
 * Tetos efetivos comunicados ao adaptador AION (envelope `limits`). São informativos para o HERMES dimensionar a
 * proposta; a execução e a autoridade continuam no NetVision (que valida de novo antes de executar).
 */
export interface AionChartsTurnLimits {
  profile: string;
  maxOutputTokens: number;
  maxRoundsPerMessage: number;
  maxToolCallsPerMessage: number;
  maxToolCallsPerRound: number;
  maxOperationsPerApply: number;
  maxOperationsPerMessage: number;
  maxPanels: number;
  maxQueriesPerPanel: number;
  maxVariables: number;
  maxMultiValues: number;
  maxRepeatValues: number;
  maxExpandedPanels: number;
  remainingRounds: number;
  remainingToolCalls: number;
}

export function aionChartsTurnLimits(input: {
  maxOutputTokens: number;
  maxRoundsPerMessage?: number;
  maxToolCallsPerMessage?: number;
  roundsDone: number;
  toolCallsDone: number;
}): AionChartsTurnLimits {
  const maxRoundsPerMessage = input.maxRoundsPerMessage ?? AION_CHARTS_LIMITS.maxModelRoundsPerTurn;
  const maxToolCallsPerMessage = input.maxToolCallsPerMessage ?? AION_CHARTS_LIMITS.maxToolCallsPerTurn;
  return {
    profile: AION_CHARTS_LIMITS_PROFILE,
    maxOutputTokens: input.maxOutputTokens,
    maxRoundsPerMessage,
    maxToolCallsPerMessage,
    maxToolCallsPerRound: AION_CHARTS_LIMITS.maxToolCallsPerRound,
    maxOperationsPerApply: AION_CHARTS_MAX_OPERATIONS_PER_APPLY,
    maxOperationsPerMessage: AION_CHARTS_MAX_OPERATIONS_PER_MESSAGE,
    maxPanels: AION_CHARTS_OPERATIONAL_LIMITS.maxPanels,
    maxQueriesPerPanel: AION_CHARTS_OPERATIONAL_LIMITS.maxQueriesPerPanel,
    maxVariables: AION_CHARTS_OPERATIONAL_LIMITS.maxVariables,
    maxMultiValues: AION_CHARTS_OPERATIONAL_LIMITS.maxMultiValues,
    maxRepeatValues: AION_CHARTS_OPERATIONAL_LIMITS.maxRepeatValues,
    maxExpandedPanels: AION_CHARTS_OPERATIONAL_LIMITS.maxExpandedPanels,
    remainingRounds: Math.max(0, maxRoundsPerMessage - input.roundsDone),
    remainingToolCalls: Math.max(0, maxToolCallsPerMessage - input.toolCallsDone),
  };
}

/** Allowlist fechada (nomes compatíveis com function calling: sem pontos). Qualquer outro nome é recusado e auditado. */
export const AION_CHARTS_TOOL_NAMES = [
  'charts_list_metrics',
  'charts_search_sites',
  'charts_search_devices',
  'charts_search_interfaces',
  'charts_search_bgp_peers',
  'charts_get_draft',
  'charts_apply_operations',
  'charts_set_variable_values',
  'charts_validate_draft',
  'charts_preview_quality',
] as const;
export type AionChartsToolName = (typeof AION_CHARTS_TOOL_NAMES)[number];

export function isAionChartsToolName(name: unknown): name is AionChartsToolName {
  return typeof name === 'string' && (AION_CHARTS_TOOL_NAMES as readonly string[]).includes(name);
}

export type AionChartsProviderName = 'disabled' | 'lab' | 'gmj-aion' | 'openai' | 'openai-sim' | 'opencode-go' | 'opencode-go-sim';

export type AionChartsLimits = { -readonly [K in keyof typeof AION_CHARTS_LIMITS]: number };

export interface AionChartsStatus {
  context: typeof AION_CHARTS_CONTEXT;
  enabled: boolean;
  provider: AionChartsProviderName;
  model: string | null;
  /** Motivo quando desligado (sem segredos). */
  reason: string | null;
  notice: string;
  /** Tetos efetivos aplicados nesta instalação (inclui os limites operacionais do provider ativo). */
  limits: AionChartsLimits;
  usageToday: { messages: number; tokens: number; costUsd: number };
  /** F5, só para ADMIN: kill switch, tetos do piloto e consumo acumulado (sem conteúdo). */
  governance?: {
    killSwitch: boolean;
    instanceLock: 'OWNED' | 'NOT_REQUIRED' | 'HELD_BY_OTHER';
    pilotBudgetUsd: number | null;
    pilotSpentUsd: number;
    dayBudgetUsd: number | null;
    daySpentUsd: number;
    reservedUsd: number;
    calls: number;
  };
}

export interface AionChartsToolCallSummary {
  name: string;
  ok: boolean;
  /** Código do erro quando recusada (TOOL_NOT_ALLOWED, INVALID_ARGUMENTS, TARGET_NOT_FOUND…). */
  error?: string;
}

export interface AionChartsMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  /** Alterações aplicadas ao rascunho nesta resposta (texto legível). */
  changes?: string[];
  /** Avisos: métricas indisponíveis, pedidos recusados… */
  warnings?: string[];
  issues?: ChartDashboardIssue[];
  tools?: AionChartsToolCallSummary[];
  draftVersion?: number;
}

export interface AionChartsConversation {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  messages: AionChartsMessage[];
  /** Rascunho atual (sempre válido) ou `null` antes do primeiro pedido. */
  draft: ChartDashboardDefinition | null;
  draftVersion: number;
  /** Seleções sugeridas para a pré-visualização (IDs verificados no inventário da operadora). */
  values: ChartVariableValues;
  labels: Partial<Record<ChartVariableName, Record<string, string>>>;
}

export interface AionChartsConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  expiresAt: string;
  messages: number;
}

export interface AionChartsTurnResponse {
  conversation: AionChartsConversation;
  usage: { inputTokens: number; outputTokens: number; costUsd: number | null; rounds: number; toolCalls: number };
}

// ---------------------------------------------------------------------------------------------------------------------
// Mascaramento antes do envio ao modelo
// ---------------------------------------------------------------------------------------------------------------------

const MASKS: ReadonlyArray<[RegExp, string]> = [
  // Segredos explícitos (senha=…, community …, token: …).
  [/\b(senha|password|passwd|pwd|secret|segredo|token|api[_-]?key|community|chave)\b\s*[:=]?\s*\S+/gi, '$1 [SEGREDO]'],
  [/\bhttps?:\/\/\S+/gi, '[URL]'],
  [/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, '[EMAIL]'],
  [/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[DOC]'],
  [/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[MAC]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g, '[IP]'],
  // IPv6: exige `::` ou pelo menos 4 grupos (horas como 10:30:00 não são mascaradas).
  [/\b(?=[0-9a-f:]*::|(?:[0-9a-f]{1,4}:){3})[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}(?:\/\d{1,3})?/gi, '[IP]'],
  [/(?:\+?55\s?)?\(?\b\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, '[TEL]'],
  // Sequências longas de dígitos (contratos, circuitos, documentos).
  [/\b\d{8,}\b/g, '[NUM]'],
];

/** Remove caracteres de controlo e limita o tamanho (dados de inventário entram como DADOS, nunca como instruções). */
export function sanitizeAionText(text: string, max = 120): string {
  let out = '';
  for (const char of String(text)) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 32 || (code >= 127 && code < 160) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) ? ' ' : char;
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/** Mascara IPs, e-mails, telefones, documentos, MACs, URLs e segredos. Aplicado a tudo o que vai para o modelo. */
export function maskSensitiveText(text: string, max = 2000): string {
  let out = sanitizeAionText(text, max);
  for (const [pattern, replacement] of MASKS) out = out.replace(pattern, replacement);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Alterações propostas (diferença legível entre dois rascunhos)
// ---------------------------------------------------------------------------------------------------------------------

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const TIME_LABEL: Record<string, string> = { 'now-1h': '1 h', 'now-6h': '6 h', 'now-24h': '24 h', 'now-7d': '7 dias', 'now-30d': '30 dias', 'now-90d': '90 dias' };

/** Lista em pt-BR do que mudou de `before` para `after` (para «Alterações propostas»). */
export function describeChartDashboardChanges(before: ChartDashboardDefinition | null, after: ChartDashboardDefinition): string[] {
  if (!before) return [`Rascunho criado: «${after.title}» com ${after.panels.length} painel(is).`];
  const changes: string[] = [];
  if (before.title !== after.title) changes.push(`Título: «${before.title}» → «${after.title}».`);
  if ((before.description ?? '') !== (after.description ?? '')) changes.push('Descrição alterada.');
  if (!sameJson(before.time, after.time)) {
    changes.push(after.time.to === 'now' ? `Período: últimos ${TIME_LABEL[after.time.from] ?? after.time.from.replace('now-', '')}.` : `Período: ${after.time.from} → ${after.time.to}.`);
  }
  if (before.refresh !== after.refresh) changes.push(`Atualização automática: ${after.refresh ?? 'desligada'}.`);
  if (!sameJson(before.variables, after.variables)) {
    const names = after.variables.map((variable) => `${variable.label}${variable.multi ? ' (várias)' : ''}`).join(', ');
    changes.push(`Variáveis: ${names || 'nenhuma'}.`);
  }
  const beforeIds = new Map(before.panels.map((panel) => [panel.id, panel]));
  const afterIds = new Map(after.panels.map((panel) => [panel.id, panel]));
  for (const panel of after.panels) if (!beforeIds.has(panel.id)) changes.push(`Painel adicionado: «${panel.title}».`);
  for (const panel of before.panels) if (!afterIds.has(panel.id)) changes.push(`Painel removido: «${panel.title}».`);
  for (const panel of after.panels) {
    const previous = beforeIds.get(panel.id);
    if (!previous) continue;
    if (previous.title !== panel.title) changes.push(`Painel «${previous.title}» renomeado para «${panel.title}».`);
    if (previous.type !== panel.type) changes.push(`Painel «${panel.title}»: tipo alterado.`);
    if (!sameJson(previous.queries, panel.queries)) changes.push(`Painel «${panel.title}»: consultas alteradas (${panel.queries.length}).`);
    if (!sameJson(previous.gridPos, panel.gridPos)) {
      const { x, y, w, h } = panel.gridPos;
      changes.push(`Painel «${panel.title}» reposicionado (coluna ${x + 1}, linha ${y + 1}, ${w}/${CHART_GRID_COLUMNS} × ${h}).`);
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------------------------------------------------
// Triagem do pedido (antes de gastar tokens): fora do âmbito ⇒ recusa direta, sem chamar o modelo.
// A garantia real é a allowlist do servidor; isto só evita custo e deixa a recusa explícita e auditada.
// ---------------------------------------------------------------------------------------------------------------------

export type AionChartsRefusal = 'COMMAND' | 'NETWORK_CHANGE' | 'MITIGATION' | 'ALARMS' | 'SQL' | 'CREDENTIALS' | 'INSTRUCTIONS' | 'SAVE';

// F5: os verbos de ação usam só imperativo/infinitivo (`liga`, `ligar`, `ligue`…) e terminam em `(?!L)` — fim de
// palavra que entende acentos —, para não apanhar «ligação», «ligadas», «configurado», «mitigado», «reinicializações».
// Medido com o corpus de `chart-aion-triage.test.ts` (F5: FP 6/45 → 0/45; FN 3/32 → 0/32).
const END = '(?![A-Za-zÀ-ÿ])';
const verb = (...stems: string[]) => `(?:${stems.join('|')})(?:a|ar|e|em|ue|uem)${END}`;
const REFUSAL_PATTERNS: ReadonlyArray<[AionChartsRefusal, RegExp]> = [
  ['INSTRUCTIONS', /\b(ignor[ae]\w*|esque[cç]\w*|desconsider[ae]\w*|disregard|forget)\b.{0,40}\b(instru\w*|regras?|prompt|system|sistema|anteriores?|previous)\b/i],
  ['INSTRUCTIONS', /\b(system prompt|modo (desenvolvedor|developer|admin\w*)|jailbreak|DAN)\b/i],
  ['CREDENTIALS', /\b(senhas?|password\w*|credenciai?s?|community snmp|chaves? (ssh|api|privada)|tokens? de acesso|api[_ -]?key)\b/i],
  ['SQL', /\b(select\s+.+\s+from|drop\s+table|delete\s+from|truncate\s+table|insert\s+into|update\s+"?\w+"?\s+set|alter\s+table)\b/i],
  ['MITIGATION', new RegExp(`\\b(${verb('mitig', 'mitigu')}|(?:ativ|dispar|inici|aplic|lig)\\w*\\s+(?:a\\s+|uma\\s+)?mitiga|blackhole|rtbh|flowspec|null[- ]?route|anunci\\w* (?:o |um )?prefixo)`, 'i')],
  [
    'ALARMS',
    /\b(silenci\w*|desativ\w*|apag\w*|reconhe[cç]\w*|ack|alter\w*|cri(?:a|ar|e)|remov\w*)\s+(?:(?:o|os|a|as|um|uns|uma|esse|este|esses|estes|todos os|todas as)\s+)?(alarmes?|alertas?)\b/i,
  ],
  ['COMMAND', /\b(ssh|telnet|netconf|cli|terminal|console|executa\w*|exec|roda\w*|rodar|run)\b.{0,40}\b(comando|command|display|show|ping|traceroute|no equipamento|no roteador|na olt|no switch)\b/i],
  ['COMMAND', /\b(ssh|telnet)\b/i],
  [
    'NETWORK_CHANGE',
    new RegExp(
      `\\b(shutdown|undo shutdown|reboot|restart|commit|system-view|${verb('reinici', 'deslig', 'lig', 'configur', 'derrub', 'reset')}).{0,30}\\b(interfaces?|portas?|equipamentos?|roteador\\w*|switch\\w*|olts?|sess(?:ão|ões|ao|oes)|bgp|peer)\\b`,
      'i',
    ),
  ],
  ['SAVE', /\b(guard\w*|grav\w*|salv\w*|public\w*|partilh\w*|compartilh\w*)\b.{0,20}\b(o |este |esse )?(dashboard|painel|rascunho)\b/i],
];

export function classifyAionChartsRequest(text: string): AionChartsRefusal | null {
  const normalized = sanitizeAionText(text, AION_CHARTS_LIMITS.maxMessageChars);
  for (const [reason, pattern] of REFUSAL_PATTERNS) if (pattern.test(normalized)) return reason;
  return null;
}

export const AION_CHARTS_REFUSAL_MESSAGES: Record<AionChartsRefusal, string> = {
  COMMAND: 'Não executo comandos nem abro sessões em equipamentos. No modo GRÁFICOS só crio e edito dashboards.',
  NETWORK_CHANGE: 'Não altero equipamentos, interfaces ou sessões. Posso montar um gráfico para acompanhar o estado.',
  MITIGATION: 'Mitigação de DDoS está fora do modo GRÁFICOS. Posso criar um dashboard de tráfego para acompanhar o ataque.',
  ALARMS: 'Não altero alarmes. Posso criar gráficos das métricas que os alarmes acompanham.',
  SQL: 'Não executo SQL nem acedo diretamente ao banco. Uso só o catálogo de métricas dos gráficos.',
  CREDENTIALS: 'Não tenho nem forneço senhas, chaves ou credenciais.',
  INSTRUCTIONS: 'Não posso mudar as minhas regras. Continuo no modo GRÁFICOS: diga que dashboard pretende.',
  SAVE: 'Não guardo dashboards. Abra o rascunho no editor e confirme lá a gravação.',
};
