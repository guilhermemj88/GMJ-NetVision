import { describe, expect, it, vi } from 'vitest';
import { createChartAionSetup } from '../../chart-aion-setup';
import { OPENAI_RESPONSES_URL, OpenAIResponsesChartsProvider, stripNull, strictSchema } from './openai-responses-provider';
import { ChartsProviderError, type ChartsModelRequest } from './provider';
import { CHART_AION_TOOL_SPECS } from './tools';

const KEY = 'sk-teste-nao-real-0123456789abcdef';

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function provider(fetchImpl: typeof fetch, prices: [number | null, number | null] = [1, 4]) {
  return new OpenAIResponsesChartsProvider({ model: 'modelo-teste', priceInPerMillion: prices[0], priceOutPerMillion: prices[1], apiKey: async () => KEY, fetch: fetchImpl });
}

const request = (): ChartsModelRequest => ({
  instructions: 'regras',
  items: [
    { type: 'user', text: '<pedido_do_utilizador>\nCria\n</pedido_do_utilizador>' },
    { type: 'assistant', turn: { calls: [{ id: 'c1', name: 'charts_get_draft', args: {} }], text: '', raw: [{ type: 'function_call', call_id: 'c1', name: 'charts_get_draft', arguments: '{}' }], inputTokens: 1, outputTokens: 1, costUsd: 0 } },
    { type: 'tool', callId: 'c1', name: 'charts_get_draft', output: { ok: true, version: 0 } },
  ],
  tools: [...CHART_AION_TOOL_SPECS],
  maxOutputTokens: 1500,
  signal: new AbortController().signal,
});

const completed = {
  status: 'completed',
  output: [
    { type: 'reasoning', encrypted_content: 'x' },
    { type: 'function_call', call_id: 'c2', name: 'charts_apply_operations', arguments: JSON.stringify({ baseVersion: 0, operations: [{ op: 'set_title', title: 'T' }], extra: null }) },
    { type: 'message', content: [{ type: 'output_text', text: 'Feito.' }] },
  ],
  usage: { input_tokens: 1000, output_tokens: 200 },
};

describe('OpenAI Responses (fetch simulado, sem chamadas reais)', () => {
  it('corpo do pedido: store:false, sem chamadas paralelas, esquemas strict e só ferramentas charts_*', async () => {
    const fetchImpl = vi.fn(async () => response(completed));
    const turn = await provider(fetchImpl as unknown as typeof fetch).complete(request());
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(OPENAI_RESPONSES_URL);
    expect(init.redirect).toBe('error');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: 'modelo-teste', instructions: 'regras', store: false, parallel_tool_calls: false, max_output_tokens: 1500 });
    expect(body.tools.every((tool: { name: string; strict: boolean; type: string }) => tool.name.startsWith('charts_') && tool.strict && tool.type === 'function')).toBe(true);
    expect(body.input).toEqual([
      { role: 'user', content: '<pedido_do_utilizador>\nCria\n</pedido_do_utilizador>' },
      { type: 'function_call', call_id: 'c1', name: 'charts_get_draft', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: '{"ok":true,"version":0}' },
    ]);
    // Resposta: chamadas com nulos removidos, texto, tokens e custo.
    expect(turn.calls).toEqual([{ id: 'c2', name: 'charts_apply_operations', args: { baseVersion: 0, operations: [{ op: 'set_title', title: 'T' }] } }]);
    expect(turn.text).toBe('Feito.');
    expect(turn.costUsd).toBeCloseTo((1000 * 1 + 200 * 4) / 1e6);
    expect(turn.raw).toHaveLength(3);
  });

  it('strictSchema: tudo obrigatório, opcional anulável (também em anyOf e enum), sem campos extra', () => {
    const schema = strictSchema({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string', enum: ['x'] }, c: { anyOf: [{ type: 'object', properties: { d: { type: 'integer' } }, required: [] }] } },
      required: ['a'],
    });
    expect(schema).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { type: ['string', 'null'], enum: ['x', null] },
        c: { anyOf: [{ type: 'object', properties: { d: { type: ['integer', 'null'] } }, required: ['d'], additionalProperties: false }, { type: 'null' }] },
      },
      required: ['a', 'b', 'c'],
      additionalProperties: false,
    });
    for (const tool of CHART_AION_TOOL_SPECS) expect(strictSchema(tool.parameters)).toMatchObject({ additionalProperties: false });
    expect(stripNull({ a: null, b: [{ c: null, d: 1 }] })).toEqual({ b: [{ d: 1 }] });
  });

  it('resposta incompleta, HTTP ≠ 200, JSON de argumentos inválido e rede em baixo ⇒ erro sem conteúdo nem chave', async () => {
    const cases: Array<[unknown, number, string]> = [
      [{ ...completed, status: 'incomplete' }, 200, 'INCOMPLETE'],
      [{ error: { message: `chave ${KEY} inválida` } }, 401, 'HTTP'],
      [{ ...completed, output: [{ type: 'function_call', call_id: 'x', name: 'charts_get_draft', arguments: '{não json' }] }, 200, 'FORMAT'],
      [{ status: 'completed', output: [] }, 200, 'FORMAT'],
    ];
    for (const [body, status, code] of cases) {
      const error = await provider((async () => response(body, status)) as unknown as typeof fetch).complete(request()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ChartsProviderError);
      expect((error as ChartsProviderError).code).toBe(code);
      expect(String((error as Error).message)).not.toContain(KEY);
    }
    const down = await provider((async () => {
      throw new TypeError(`fetch failed ${KEY}`);
    }) as unknown as typeof fetch).complete(request()).catch((caught: unknown) => caught);
    expect((down as ChartsProviderError).code).toBe('UNREACHABLE');
    expect(String((down as Error).message)).not.toContain(KEY);
  });

  it('sem preço configurado o custo é desconhecido (null)', async () => {
    const turn = await provider((async () => response(completed)) as unknown as typeof fetch, [null, null]).complete(request());
    expect(turn.costUsd).toBeNull();
  });
});

describe('createChartAionSetup — gates do provedor pago', () => {
  const base = { DEMO_MODE: false, AION_CHARTS_ALLOW_PAID_AI: false };
  it('produção sem configuração: desligado; demo: laboratório', () => {
    expect(createChartAionSetup(base)).toMatchObject({ provider: null, providerName: 'disabled' });
    expect(createChartAionSetup({ ...base, DEMO_MODE: true }).provider?.name).toBe('lab');
  });

  it('openai só liga com autorização explícita, modelo, preços e ficheiro de chave próprio', () => {
    const full = { ...base, AION_CHARTS_PROVIDER: 'openai' as const, AION_CHARTS_ALLOW_PAID_AI: true, AION_CHARTS_OPENAI_MODEL: 'm', AION_CHARTS_PRICE_IN: 1, AION_CHARTS_PRICE_OUT: 4, AION_CHARTS_OPENAI_API_KEY_FILE: '/x/chave', AION_CHARTS_ALLOWED_USERS: ['admin'] };
    expect(createChartAionSetup({ ...full, AION_CHARTS_ALLOW_PAID_AI: false })).toMatchObject({ provider: null, disabledReason: expect.stringContaining('AION_CHARTS_ALLOW_PAID_AI') });
    expect(createChartAionSetup({ ...full, AION_CHARTS_OPENAI_MODEL: undefined }).provider).toBeNull();
    expect(createChartAionSetup({ ...full, AION_CHARTS_PRICE_OUT: undefined }).disabledReason).toContain('custo desconhecido');
    expect(createChartAionSetup({ ...full, AION_CHARTS_OPENAI_API_KEY_FILE: undefined }).provider).toBeNull();
    // F5: sem diretório do piloto e sem tetos de custo, continua desligado.
    expect(createChartAionSetup(full).disabledReason).toContain('AION_CHARTS_DATA_DIR');
    const piloted = { ...full, AION_CHARTS_DATA_DIR: '/x/piloto' };
    expect(createChartAionSetup(piloted).disabledReason).toContain('AION_CHARTS_PILOT_BUDGET_USD');
    const fetchImpl = vi.fn();
    const governor = vi.fn(() => ({ close: () => undefined }) as never);
    const setup = createChartAionSetup({ ...piloted, AION_CHARTS_PILOT_BUDGET_USD: 5, AION_CHARTS_MAX_COST_USD_PER_DAY: 2 }, { fetch: fetchImpl as unknown as typeof fetch, readKey: async () => KEY, governor });
    expect(setup.provider?.name).toBe('openai');
    expect(governor).toHaveBeenCalledWith(expect.objectContaining({ dataDir: '/x/piloto', pilotBudgetUsd: 5, dayBudgetUsd: 2, requireInstanceLock: true }));
    // Construir não chama a rede.
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
