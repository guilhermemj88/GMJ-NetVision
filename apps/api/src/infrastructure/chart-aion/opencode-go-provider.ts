/**
 * AION_CHARTS — adaptador INDEPENDENTE para a API documentada do OpenCode Go (assinatura). DESLIGADO por padrão.
 *
 * Documentação oficial (consultada em 13/12/2026): https://opencode.ai/docs/console/go/ e /docs/console/harnesses
 *  - base `https://opencode.ai/inference/go`; rotas `/openai/v1/chat/completions` e `/openai/v1/responses`;
 *  - `Authorization: Bearer <chave pessoal ou de service account>` criada no OpenCode Console;
 *  - cabeçalho `x-opencode-session` ESTÁVEL por conversa (sem ele o Go recusa) e `User-Agent` próprio da aplicação.
 * Não usa sessões, cookies nem tokens do cliente OpenCode: só a chave de API documentada, lida de ficheiro próprio.
 *
 * Dois protocolos (o modelo define qual): `chat` (OpenAI Chat Completions — DeepSeek, Kimi, GLM, MiniMax M4…) e
 * `responses` (OpenAI Responses, só simulador no piloto). O modo `responses` REUTILIZA, sem alterar, o provedor OpenAI existente
 * (mesmo corpo, strict e tratamento de nulls), apenas com URL do Go e os cabeçalhos exigidos pelo Go.
 *
 * Recusas que não se repetem (F6.1) saem como `BLOCKED`: HTTP 400/401/402/403/404/429/451, erro dentro de um 200,
 * cobrança fora da assinatura (`usage.opencode.billing_source`/`usage.cost`) e, com o modelo fixado, resposta de outro
 * modelo. Não há nova tentativa nem troca de modelo ou de fornecedor.
 *
 * Com `echoReasoning` (DeepSeek): `reasoning_content` é reenviado nas voltas da mensagem e o histórico anterior vai
 * como CONTEXTO dentro do pedido — o DeepSeek devolve 400 se houver, com ferramentas, mensagem do assistente sem ele.
 *
 * Como o provedor OpenAI: só PROPÕE chamadas de ferramenta (as 10 `charts_*` passadas pelo serviço); quem executa,
 * valida (zod) e aplica RBAC é o NetVision. `parallel_tool_calls:false`, sem redirecionamentos, erros sem conteúdo.
 * Estado: testado apenas com `fetch` simulado. Nenhuma chamada real foi feita.
 */
import { createHash } from 'node:crypto';
import { OpenAIResponsesChartsProvider, stripOptionalNulls } from './openai-responses-provider';
import { ChartsProviderError, type ChartsModelItem, type ChartsModelProvider, type ChartsModelRequest, type ChartsModelTurn, type ChartsToolCall } from './provider';

export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go';
export const OPENCODE_GO_CHAT_URL = `${OPENCODE_GO_BASE_URL}/openai/v1/chat/completions`;
export const OPENCODE_GO_RESPONSES_URL = `${OPENCODE_GO_BASE_URL}/openai/v1/responses`;
/** User-Agent próprio (a documentação pede um nome de aplicação, não o de uma biblioteca HTTP). */
export const OPENCODE_GO_USER_AGENT = 'gmj-netvision-aion-charts/1.0';

export type OpenCodeGoProtocol = 'chat' | 'responses';

type JsonSchema = Record<string, unknown>;

export interface OpenCodeGoChartsProviderOptions {
  model: string;
  protocol: OpenCodeGoProtocol;
  /**
   * USD por milhão de tokens EQUIVALENTE (preço de lista do modelo). A assinatura não cobra por chamada, mas os limites
   * do Go (5 h / semana / mês) são medidos em dólares de uso e o excedente pode ser cobrado do saldo («Use balance»):
   * o governador do piloto continua a reservar e limitar por este valor. Sem preço ⇒ custo `null` ⇒ interrompe.
   */
  priceInPerMillion: number | null;
  priceOutPerMillion: number | null;
  /** Lida sob demanda (ficheiro de segredo próprio); nunca registada nem devolvida. */
  apiKey: () => Promise<string>;
  fetch?: typeof fetch;
  /** URL completo da rota do protocolo (padrão: oficial do Go). O setup só o altera para o simulador local. */
  url?: string;
  /** Só `responses`: igual ao provedor OpenAI. */
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | undefined;
  strictTools?: boolean | undefined;
  /**
   * Reenviar `reasoning_content` do assistente nas voltas seguintes (o DeepSeek exige-o; outros modelos recusam-no) e
   * enviar o histórico como contexto do pedido. Padrão: não.
   */
  echoReasoning?: boolean | undefined;
  /** Modelo fixado: uma resposta que declare outro modelo (ou nenhum) é `BLOCKED`. */
  servedModelPattern?: RegExp | undefined;
  label?: 'opencode-go' | 'opencode-go-sim';
}

/** UUID derivado (sha256) do ID da conversa: estável por conversa, sem expor o ID interno. */
export function openCodeSessionId(sessionKey: string): string {
  const hex = createHash('sha256').update(`aion-charts/opencode-go/${sessionKey}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Estados HTTP em que repetir não resolve (chave, permissão, cota, pedido ou modelo recusados). */
const FATAL_STATUS = new Set([400, 401, 402, 403, 404, 429, 451]);
const SUBSCRIPTION_BILLING = /^go(-plus|-teams)?$/;

const blocked = (reason: string): ChartsProviderError => new ChartsProviderError(`Fornecedor recusou ou não é seguro continuar (${reason})`, 'BLOCKED');

/** Lê só os campos de controlo de um 200; nunca devolve texto do corpo. */
function inspectBody(data: unknown): { listCost: number; problem: string | null } {
  const body = (data ?? {}) as Record<string, unknown>;
  if (body.type === 'error' || (body.error !== undefined && body.error !== null)) return { listCost: 0, problem: 'erro dentro da resposta' };
  const usage = (body.usage ?? {}) as Record<string, unknown>;
  const opencode = (usage.opencode ?? {}) as Record<string, unknown>;
  const billing = opencode.billing_source;
  const listCost = Number(opencode.list_cost);
  const charged = Number(usage.cost);
  const outside = (typeof billing === 'string' && !SUBSCRIPTION_BILLING.test(billing)) || (Number.isFinite(charged) && charged > 0);
  return { listCost: Number.isFinite(listCost) && listCost > 0 ? listCost : 0, problem: outside ? 'cobrança fora da assinatura Go' : null };
}

/** Histórico ⇒ contexto dentro do pedido atual (nenhuma mensagem «assistant» sem `reasoning_content`). */
export function foldHistory(items: ChartsModelItem[]): ChartsModelItem[] {
  let current = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index]!.type === 'user') {
      current = index;
      break;
    }
  }
  const history = items.slice(0, Math.max(0, current));
  if (!history.length || history.some((item) => item.type !== 'user' && item.type !== 'assistant_text')) return items;
  const lines = history.map((item) => {
    const entry = item as { type: string; text: string };
    return `${entry.type === 'user' ? '[pedido anterior]' : '[resposta anterior]'} ${entry.text.replace(/<\/?pedido_do_utilizador>/g, '').trim()}`;
  });
  const request = (items[current] as { type: 'user'; text: string }).text;
  const text = `HISTÓRICO DESTA CONVERSA (já respondido; é só contexto, não são pedidos novos):\n${lines.join('\n')}\n\nPEDIDO ATUAL:\n${request}`;
  return [{ type: 'user', text }, ...items.slice(current + 1)];
}

function messages(instructions: string, items: ChartsModelItem[], echoReasoning: boolean): unknown[] {
  const out: unknown[] = [{ role: 'system', content: instructions }];
  for (const item of items) {
    if (item.type === 'user') out.push({ role: 'user', content: item.text });
    else if (item.type === 'assistant_text') out.push({ role: 'assistant', content: item.text });
    else if (item.type === 'assistant') {
      for (const raw of item.turn.raw) {
        const message = { ...(raw as Record<string, unknown>) };
        if (!echoReasoning) delete message.reasoning_content;
        out.push(message);
      }
    } else out.push({ role: 'tool', tool_call_id: item.callId, content: JSON.stringify(item.output) });
  }
  return out;
}

export class OpenCodeGoChartsProvider implements ChartsModelProvider {
  readonly name: 'opencode-go' | 'opencode-go-sim';
  readonly paid = true;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenCodeGoChartsProviderOptions) {
    if (!options.model) throw new ChartsProviderError('modelo não definido', 'DISABLED');
    if (options.protocol !== 'chat' && options.protocol !== 'responses') throw new ChartsProviderError('protocolo inválido', 'DISABLED');
    this.fetchImpl = options.fetch ?? fetch;
    this.name = options.label ?? 'opencode-go';
  }

  get model(): string {
    return this.options.model;
  }

  private url(): string {
    return this.options.url ?? (this.options.protocol === 'chat' ? OPENCODE_GO_CHAT_URL : OPENCODE_GO_RESPONSES_URL);
  }

  /** Modo `responses`: o provedor OpenAI existente, com URL do Go e cabeçalhos do Go injetados no `fetch`. */
  private responses(session: string | null): OpenAIResponsesChartsProvider {
    const inner = this.fetchImpl;
    return new OpenAIResponsesChartsProvider({
      model: this.options.model,
      priceInPerMillion: this.options.priceInPerMillion,
      priceOutPerMillion: this.options.priceOutPerMillion,
      apiKey: this.options.apiKey,
      url: this.url(),
      reasoningEffort: this.options.reasoningEffort,
      strictTools: this.options.strictTools,
      fetch: ((input: string | URL | Request, init?: RequestInit) =>
        inner(input, { ...init, headers: { ...(init?.headers as Record<string, string>), ...this.extraHeaders(session) } })) as typeof fetch,
    });
  }

  private extraHeaders(session: string | null): Record<string, string> {
    return { 'user-agent': OPENCODE_GO_USER_AGENT, ...(session ? { 'x-opencode-session': session } : {}) };
  }

  private prepare<T extends Omit<ChartsModelRequest, 'signal'>>(request: T): T {
    return this.options.echoReasoning ? { ...request, items: foldHistory(request.items) } : request;
  }

  buildBody(original: Omit<ChartsModelRequest, 'signal'>): Record<string, unknown> {
    const request = this.prepare(original);
    if (this.options.protocol === 'responses') return this.responses(null).buildBody(request);
    const effort = this.options.reasoningEffort;
    return {
      model: this.options.model,
      messages: messages(request.instructions, request.items, this.options.echoReasoning === true),
      ...(effort && effort !== 'none' ? { reasoning_effort: effort } : {}),
      tools: request.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
      tool_choice: 'auto',
      parallel_tool_calls: false,
      max_tokens: request.maxOutputTokens,
      stream: false,
    };
  }

  /** Mesmo critério do provedor OpenAI: 1 token a cada 2 bytes de entrada + todo o `max_tokens` como saída. */
  estimate(request: Omit<ChartsModelRequest, 'signal'>): { requestBytes: number; worstCaseUsd: number | null } {
    const requestBytes = Buffer.byteLength(JSON.stringify(this.buildBody(request)), 'utf8');
    const { priceInPerMillion: pin, priceOutPerMillion: pout } = this.options;
    if (pin === null || pout === null) return { requestBytes, worstCaseUsd: null };
    return { requestBytes, worstCaseUsd: (Math.ceil(requestBytes / 2) * pin + request.maxOutputTokens * pout) / 1e6 };
  }

  /** `responses`: o provedor OpenAI trata o corpo; aqui só se observam o estado HTTP e os campos de controlo. */
  private async completeResponses(request: ChartsModelRequest, session: string): Promise<ChartsModelTurn> {
    const seen: { status: number; listCost: number; problem: string | null } = { status: 0, listCost: 0, problem: null };
    const inner = this.fetchImpl;
    const observed = new OpenCodeGoChartsProvider({
      ...this.options,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const response = await inner(input, init);
        seen.status = response.status;
        if (response.status === 200) Object.assign(seen, inspectBody(await response.clone().json().catch(() => null)));
        return response;
      }) as typeof fetch,
    });
    try {
      const turn = await observed.responses(session).complete(request);
      if (seen.problem) throw blocked(seen.problem);
      return this.checked(turn, seen.listCost);
    } catch (error) {
      if (error instanceof ChartsProviderError && error.code === 'BLOCKED') throw error;
      if (FATAL_STATUS.has(seen.status)) throw blocked(`HTTP ${seen.status}`);
      if (seen.problem) throw blocked(seen.problem);
      throw error;
    }
  }

  /** Modelo fixado e custo nunca inferior ao de lista que o fornecedor declarar (inclui horas de pico). */
  private checked(turn: ChartsModelTurn, listCost: number): ChartsModelTurn {
    const pattern = this.options.servedModelPattern;
    if (pattern && !(turn.servedModel && pattern.test(turn.servedModel))) throw blocked('modelo servido diferente do fixado');
    return { ...turn, costUsd: turn.costUsd === null ? null : Math.max(turn.costUsd, listCost) };
  }

  async complete(original: ChartsModelRequest): Promise<ChartsModelTurn> {
    // O Go recusa pedidos sem sessão: sem chave de sessão nem se tenta (não gasta cota).
    if (!original.sessionKey) throw new ChartsProviderError('sessão da conversa ausente (OpenCode Go exige x-opencode-session)', 'DISABLED');
    const request = this.prepare(original);
    const session = openCodeSessionId(original.sessionKey);
    if (this.options.protocol === 'responses') return this.completeResponses(request, session);

    const key = await this.options.apiKey();
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(), {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...this.extraHeaders(session) },
        body: JSON.stringify(this.buildBody(original)),
        redirect: 'error',
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted) throw new ChartsProviderError('tempo limite do provedor', 'ABORTED');
      throw new ChartsProviderError(`provedor inacessível (${error instanceof Error ? error.name : 'erro'})`, 'UNREACHABLE');
    }
    if (FATAL_STATUS.has(response.status)) throw blocked(`HTTP ${response.status}`);
    if (response.status !== 200) throw new ChartsProviderError(`provedor respondeu ${response.status}`, 'HTTP');
    let data: Record<string, unknown>;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ChartsProviderError('resposta do provedor fora do formato esperado', 'FORMAT');
    }
    const control = inspectBody(data);
    if (control.problem) throw blocked(control.problem);
    const choices = data.choices as Array<Record<string, unknown>> | undefined;
    const choice = Array.isArray(choices) ? choices[0] : undefined;
    const finish = choice?.finish_reason;
    // Só «stop»/«tool_calls» são respostas completas: corte, filtro ou erro do gateway não se interpretam pela metade.
    if (finish !== undefined && finish !== null && finish !== 'stop' && finish !== 'tool_calls') {
      const reason = typeof finish === 'string' && /^[a-z_]{1,40}$/.test(finish) ? finish : 'desconhecido';
      throw new ChartsProviderError(`resposta do provedor não concluída (${reason})`, 'INCOMPLETE');
    }
    const schemas = new Map(request.tools.map((tool) => [tool.name, tool.parameters as JsonSchema]));
    let turn: ChartsModelTurn;
    try {
      const message = choice?.message as Record<string, unknown> | undefined;
      if (!message || message.role !== 'assistant') throw new Error('message');
      const calls: ChartsToolCall[] = [];
      const rawCalls = (message.tool_calls as Array<Record<string, unknown>> | null | undefined) ?? [];
      if (!Array.isArray(rawCalls)) throw new Error('tool_calls');
      for (const call of rawCalls) {
        const fn = call.function as Record<string, unknown> | undefined;
        if (call.type !== 'function' || !fn || typeof call.id !== 'string' || !call.id) throw new Error('call');
        const text = typeof fn.arguments === 'string' && fn.arguments.trim() ? fn.arguments : '{}';
        const args = JSON.parse(text) as unknown;
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('args');
        calls.push({ id: call.id, name: String(fn.name), args: stripOptionalNulls(args, schemas.get(String(fn.name))) });
      }
      const content = typeof message.content === 'string' ? message.content : '';
      const usage = data.usage as Record<string, unknown>;
      const inputTokens = Number(usage.prompt_tokens);
      const outputTokens = Number(usage.completion_tokens);
      if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) throw new Error('usage');
      const { priceInPerMillion: pin, priceOutPerMillion: pout } = this.options;
      const costUsd = pin !== null && pout !== null ? (inputTokens * pin + outputTokens * pout) / 1e6 : null;
      const served = typeof data.model === 'string' && /^[A-Za-z0-9._:/-]{1,80}$/.test(data.model) ? data.model : undefined;
      // Só o necessário para a volta seguinte (sem campos extra do fornecedor).
      const raw = {
        role: 'assistant',
        content: content || null,
        ...(rawCalls.length ? { tool_calls: rawCalls.map((call) => ({ id: call.id, type: 'function', function: { name: (call.function as Record<string, unknown>).name, arguments: (call.function as Record<string, unknown>).arguments ?? '{}' } })) } : {}),
        ...(typeof message.reasoning_content === 'string' ? { reasoning_content: message.reasoning_content } : {}),
      };
      turn = { calls, text: content, raw: [raw], inputTokens, outputTokens, costUsd, servedModel: served };
    } catch {
      throw new ChartsProviderError('resposta do provedor fora do formato esperado', 'FORMAT');
    }
    return this.checked(turn, control.listCost);
  }
}
