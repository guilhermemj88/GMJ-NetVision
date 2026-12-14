/**
 * AION_CHARTS — OpenAI Responses API (porte de `GMJ-AI-NOC/core/providers/openai.py`). DESLIGADO por padrão.
 *
 * Só é construído quando `AION_CHARTS_PROVIDER=openai`, `AION_CHARTS_ALLOW_PAID_AI=true`, modelo e preços definidos e a
 * chave lida de um ficheiro PRÓPRIO deste módulo (`AION_CHARTS_OPENAI_API_KEY_FILE`): não reutiliza a chave nem a sessão
 * do agente AION principal. As ferramentas são executadas no NetVision (o provedor só recebe as definições).
 * `store:false` (a OpenAI não guarda a conversa), `parallel_tool_calls:false`, esquemas `strict`, sem redirecionamentos.
 * Estado: testado apenas com `fetch` simulado. Nenhuma chamada real foi feita.
 */
import { ChartsProviderError, type ChartsModelItem, type ChartsModelProvider, type ChartsModelRequest, type ChartsModelTurn, type ChartsToolCall } from './provider';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

type JsonSchema = Record<string, unknown>;

/** strict exige todos os campos em `required` e `additionalProperties:false`; o opcional passa a aceitar `null`. */
export function strictSchema(schema: JsonSchema): JsonSchema {
  if (Array.isArray(schema.anyOf)) return { ...schema, anyOf: (schema.anyOf as JsonSchema[]).map(strictSchema) };
  if (schema.type === 'object') {
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const properties: Record<string, JsonSchema> = {};
    for (const [key, value] of Object.entries((schema.properties as Record<string, JsonSchema> | undefined) ?? {})) {
      let next = strictSchema(value);
      if (!required.has(key)) {
        if (Array.isArray(next.anyOf)) next = { ...next, anyOf: [...(next.anyOf as JsonSchema[]), { type: 'null' }] };
        else next = { ...next, type: [next.type, 'null'] };
        if (Array.isArray(next.enum)) next = { ...next, enum: [...(next.enum as unknown[]), null] };
      }
      properties[key] = next;
    }
    const { required: _required, additionalProperties: _additional, ...rest } = schema;
    return { ...rest, type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
  }
  if (schema.type === 'array' && schema.items) return { ...schema, items: strictSchema(schema.items as JsonSchema) };
  return { ...schema };
}

/**
 * No modo strict o opcional ausente chega como `null`. Guiado pelo esquema ORIGINAL: só descarta `null` de campos
 * que eram opcionais; um `null` obrigatório (ex.: `set_description {description:null}` = limpar) é preservado.
 * Em `anyOf` escolhe o ramo pelo discriminador `op`.
 */
export function stripOptionalNulls(value: unknown, schema: JsonSchema | undefined): unknown {
  if (!schema) return stripNull(value);
  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as JsonSchema[];
    const op = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).op : undefined;
    const branch = branches.find((candidate) => {
      const opSchema = (candidate.properties as Record<string, JsonSchema> | undefined)?.op;
      return Array.isArray(opSchema?.enum) && (opSchema.enum as unknown[]).includes(op);
    });
    return branch ? stripOptionalNulls(value, branch) : stripNull(value);
  }
  if (Array.isArray(value)) return value.map((item) => stripOptionalNulls(item, schema.items as JsonSchema | undefined));
  if (value && typeof value === 'object') {
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const properties = (schema.properties as Record<string, JsonSchema> | undefined) ?? {};
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === null && !required.has(key)) continue;
      out[key] = item === null ? null : stripOptionalNulls(item, properties[key]);
    }
    return out;
  }
  return value;
}

/** Remoção cega (sem esquema): só para ferramentas desconhecidas, que o executor recusa de qualquer forma. */
export function stripNull(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNull);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== null).map(([key, item]) => [key, stripNull(item)]));
  }
  return value;
}

export interface OpenAIResponsesChartsProviderOptions {
  model: string;
  /** USD por milhão de tokens. Sem preço ⇒ custo `null` ⇒ o orquestrador interrompe. */
  priceInPerMillion: number | null;
  priceOutPerMillion: number | null;
  /** Lida sob demanda (ficheiro de segredo próprio); nunca registada nem devolvida. */
  apiKey: () => Promise<string>;
  fetch?: typeof fetch;
  url?: string;
  /**
   * Esforço de raciocínio (modelos de raciocínio). Definido ⇒ envia `reasoning.effort` e pede
   * `reasoning.encrypted_content` (necessário com `store:false` para continuar entre voltas). Indefinido ⇒ nenhum dos dois
   * (modelos sem raciocínio rejeitam o parâmetro).
   */
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | undefined;
  /**
   * Ferramentas com `strict:true` (Structured Outputs). `false` = recurso para modelos que rejeitem o modo strict:
   * envia o esquema original; o executor revalida tudo com zod de qualquer forma.
   */
  strictTools?: boolean | undefined;
  /** Rótulo exposto em `name` (ex.: simulador local). */
  label?: 'openai' | 'openai-sim';
}

function input(items: ChartsModelItem[]): unknown[] {
  const out: unknown[] = [];
  for (const item of items) {
    if (item.type === 'user') out.push({ role: 'user', content: item.text });
    else if (item.type === 'assistant_text') out.push({ role: 'assistant', content: item.text });
    else if (item.type === 'assistant') out.push(...item.turn.raw);
    else out.push({ type: 'function_call_output', call_id: item.callId, output: JSON.stringify(item.output) });
  }
  return out;
}

export class OpenAIResponsesChartsProvider implements ChartsModelProvider {
  readonly name: 'openai' | 'openai-sim';
  readonly paid: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenAIResponsesChartsProviderOptions) {
    if (!options.model) throw new ChartsProviderError('modelo não definido', 'DISABLED');
    this.fetchImpl = options.fetch ?? fetch;
    this.name = options.label ?? 'openai';
    // O simulador contabiliza tokens e custo como o real (valida limites e ledger), mas é identificado como «sem IA».
    this.paid = true;
  }

  get model(): string {
    return this.options.model;
  }

  /**
   * Por excesso: 1 token a cada 2 bytes do corpo JSON (texto PT + JSON costuma dar 3–4 bytes/token) e todo o
   * `max_output_tokens` faturado como saída (inclui raciocínio).
   */
  estimate(request: Omit<ChartsModelRequest, 'signal'>): { requestBytes: number; worstCaseUsd: number | null } {
    const requestBytes = Buffer.byteLength(JSON.stringify(this.buildBody(request)), 'utf8');
    const { priceInPerMillion: pin, priceOutPerMillion: pout } = this.options;
    if (pin === null || pout === null) return { requestBytes, worstCaseUsd: null };
    return { requestBytes, worstCaseUsd: (Math.ceil(requestBytes / 2) * pin + request.maxOutputTokens * pout) / 1e6 };
  }

  buildBody(request: Omit<ChartsModelRequest, 'signal'>): Record<string, unknown> {
    return {
      model: this.options.model,
      instructions: request.instructions,
      input: input(request.items),
      store: false,
      parallel_tool_calls: false,
      // `none` desliga o raciocínio (gpt-6-luna): não há itens de raciocínio para reenviar.
      ...(this.options.reasoningEffort
        ? { reasoning: { effort: this.options.reasoningEffort }, ...(this.options.reasoningEffort !== 'none' ? { include: ['reasoning.encrypted_content'] } : {}) }
        : {}),
      max_output_tokens: request.maxOutputTokens,
      tools: request.tools.map((tool) =>
        this.options.strictTools === false
          ? { type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }
          : { type: 'function', name: tool.name, description: tool.description, parameters: strictSchema(tool.parameters), strict: true },
      ),
    };
  }

  async complete(request: ChartsModelRequest): Promise<ChartsModelTurn> {
    const key = await this.options.apiKey();
    let response: Response;
    try {
      response = await this.fetchImpl(this.options.url ?? OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(this.buildBody(request)),
        redirect: 'error',
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted) throw new ChartsProviderError('tempo limite do provedor', 'ABORTED');
      throw new ChartsProviderError(`provedor inacessível (${error instanceof Error ? error.name : 'erro'})`, 'UNREACHABLE');
    }
    if (response.status !== 200) throw new ChartsProviderError(`provedor respondeu ${response.status}`, 'HTTP');
    let data: Record<string, unknown>;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ChartsProviderError('resposta do provedor fora do formato esperado', 'FORMAT');
    }
    // Cortada por limite, falhada ou cancelada: não interpretar pela metade.
    if (data.status !== undefined && data.status !== null && data.status !== 'completed') {
      const reason = (data.incomplete_details as Record<string, unknown> | null | undefined)?.reason;
      const detail = typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? `: ${reason}` : '';
      throw new ChartsProviderError(`resposta do provedor não concluída (${String(data.status).slice(0, 20)}${detail})`, 'INCOMPLETE');
    }
    const schemas = new Map(request.tools.map((tool) => [tool.name, tool.parameters as JsonSchema]));
    try {
      const output = data.output as Array<Record<string, unknown>>;
      if (!Array.isArray(output)) throw new Error('output');
      const calls: ChartsToolCall[] = [];
      const text: string[] = [];
      for (const item of output) {
        if (item.type === 'function_call') {
          const args = JSON.parse(String(item.arguments)) as unknown;
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('args');
          calls.push({ id: String(item.call_id), name: String(item.name), args: stripOptionalNulls(args, schemas.get(String(item.name))) });
        } else if (item.type === 'message') {
          for (const content of (item.content as Array<Record<string, unknown>> | undefined) ?? []) if (content.type === 'output_text') text.push(String(content.text ?? ''));
        }
      }
      const usage = data.usage as Record<string, unknown>;
      const inputTokens = Number(usage.input_tokens);
      const outputTokens = Number(usage.output_tokens);
      if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) throw new Error('usage');
      const { priceInPerMillion: pin, priceOutPerMillion: pout } = this.options;
      const costUsd = pin !== null && pout !== null ? (inputTokens * pin + outputTokens * pout) / 1e6 : null;
      const served = typeof data.model === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(data.model) ? data.model : undefined;
      return { calls, text: text.join('\n'), raw: output, inputTokens, outputTokens, costUsd, servedModel: served };
    } catch {
      throw new ChartsProviderError('resposta do provedor fora do formato esperado', 'FORMAT');
    }
  }
}
