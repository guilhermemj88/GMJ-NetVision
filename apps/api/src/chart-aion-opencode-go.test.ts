/**
 * AION GRÁFICOS — adaptador OpenCode Go (Chat Completions e Responses). Sem rede, sem chave real: `fetch` simulado.
 * Prova: cabeçalhos documentados do Go, sessão estável por conversa sem expor o ID, as 10 ferramentas `charts_*`
 * inalteradas, allowlist/RBAC/governador do serviço intactos e o bloqueio por configuração sem autorização escrita.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { FileChartAionGovernor } from './chart-aion-governor';
import { CHART_AION_SIM_KEY, createChartAionSetup, type ChartAionSetupConfig } from './chart-aion-setup';
import { ChartAionService, type ChartAionAuditEvent } from './infrastructure/chart-aion/chart-aion-service';
import type { ChartAionModelCallEvent } from './infrastructure/chart-aion/guard';
import { OpenAIResponsesChartsProvider } from './infrastructure/chart-aion/openai-responses-provider';
import {
  OPENCODE_GO_CHAT_URL,
  OPENCODE_GO_RESPONSES_URL,
  OPENCODE_GO_USER_AGENT,
  OpenCodeGoChartsProvider,
  openCodeSessionId,
  type OpenCodeGoChartsProviderOptions,
} from './infrastructure/chart-aion/opencode-go-provider';
import { CHART_AION_TOOL_SPECS } from './infrastructure/chart-aion/tools';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const HOSTS: HostRecord[] = [
  makeHost({
    id: 'dev-agg',
    hostname: 'AGG-CENTRO-01',
    managementIp: '10.250.1.8',
    site: 'Centro',
    interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })],
  }),
];
const ADMIN = { id: 'u-admin', role: 'ADMIN' };
const FAKE_KEY = 'oc_sk_teste_nao_real_0123456789abcdef';

const dirs: string[] = [];
const governors: FileChartAionGovernor[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aion-ocgo-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const item of governors.splice(0)) item.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const chatCall = (name: string, args: unknown, id = 'call_1') => ({
  model: 'deepseek-v4.1-flash',
  choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: 'pensei', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 900, completion_tokens: 80 },
});
const chatText = (text: string) => ({
  model: 'deepseek-v4.1-flash',
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
  usage: { prompt_tokens: 1000, completion_tokens: 30 },
});

function scripted(steps: Array<unknown | Response>) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  let index = 0;
  const spy = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    return step instanceof Response ? step : ok(step);
  });
  return { fetchImpl: spy as unknown as typeof fetch, calls, spy };
}

function goProvider(fetchImpl: typeof fetch, extra: Partial<OpenCodeGoChartsProviderOptions> = {}) {
  return new OpenCodeGoChartsProvider({ model: 'deepseek-v4.1-flash', protocol: 'chat', priceInPerMillion: 0.14, priceOutPerMillion: 0.28, apiKey: async () => FAKE_KEY, fetch: fetchImpl, ...extra });
}

function service(provider: OpenCodeGoChartsProvider, guard: FileChartAionGovernor | null, extra: { calls?: ChartAionModelCallEvent[]; audits?: ChartAionAuditEvent[] } = {}) {
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  return new ChartAionService({
    provider,
    providerName: 'opencode-go',
    inventory: demo,
    query,
    operator: 'IMPLANTAR',
    guard,
    limits: { messagesPerMinute: 50 },
    audit: (event) => extra.audits?.push(event),
    auditModelCall: (event) => extra.calls?.push(event),
  });
}

const request = { instructions: 'instrucoes', items: [], tools: [...CHART_AION_TOOL_SPECS], maxOutputTokens: 1500 };

describe('OpenCode Go — Chat Completions', () => {
  it('corpo: system + 10 ferramentas charts_* como functions, sem paralelismo, sem streaming', () => {
    const body = goProvider(vi.fn() as unknown as typeof fetch).buildBody(request) as { messages: unknown[]; tools: Array<{ type: string; function: { name: string; parameters: unknown } }> };
    expect(body).toMatchObject({ model: 'deepseek-v4.1-flash', tool_choice: 'auto', parallel_tool_calls: false, max_tokens: 1500, stream: false });
    expect(body.messages).toEqual([{ role: 'system', content: 'instrucoes' }]);
    expect(body.tools).toHaveLength(10);
    expect(body.tools.map((tool) => tool.function.name)).toEqual(CHART_AION_TOOL_SPECS.map((tool) => tool.name));
    expect(body.tools.every((tool) => tool.type === 'function' && tool.function.name.startsWith('charts_'))).toBe(true);
    expect(body.tools[0]!.function.parameters).toEqual(CHART_AION_TOOL_SPECS[0]!.parameters);
  });

  it('cabeçalhos documentados: Bearer, x-opencode-session estável por conversa (sem o ID interno), User-Agent próprio', async () => {
    const { fetchImpl, calls } = scripted([chatText('a'), chatText('b'), chatText('c')]);
    const provider = goProvider(fetchImpl);
    const signal = new AbortController().signal;
    await provider.complete({ ...request, signal, sessionKey: 'conv-123' });
    await provider.complete({ ...request, signal, sessionKey: 'conv-123' });
    await provider.complete({ ...request, signal, sessionKey: 'conv-456' });
    expect(calls[0]!.url).toBe(OPENCODE_GO_CHAT_URL);
    expect(calls[0]!.headers).toMatchObject({ authorization: `Bearer ${FAKE_KEY}`, 'user-agent': OPENCODE_GO_USER_AGENT, 'content-type': 'application/json' });
    const sessions = calls.map((call) => call.headers['x-opencode-session']);
    expect(sessions[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sessions[0]).toBe(sessions[1]);
    expect(sessions[2]).not.toBe(sessions[0]);
    expect(sessions[0]).toBe(openCodeSessionId('conv-123'));
    expect(JSON.stringify(calls)).not.toContain('conv-123');
  });

  it('sem sessão: recusa antes de chamar (não gasta cota)', async () => {
    const { fetchImpl, spy } = scripted([chatText('x')]);
    await expect(goProvider(fetchImpl).complete({ ...request, signal: new AbortController().signal })).rejects.toMatchObject({ code: 'DISABLED' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('interpreta tool_calls, remove null opcional, custo pelo preço equivalente e modelo servido', async () => {
    const { fetchImpl } = scripted([chatCall('charts_search_sites', { query: 'Centro', limit: null })]);
    const turn = await goProvider(fetchImpl).complete({ ...request, signal: new AbortController().signal, sessionKey: 's' });
    expect(turn.calls).toEqual([{ id: 'call_1', name: 'charts_search_sites', args: { query: 'Centro' } }]);
    expect(turn).toMatchObject({ inputTokens: 900, outputTokens: 80, servedModel: 'deepseek-v4.1-flash' });
    expect(turn.costUsd).toBeCloseTo((900 * 0.14 + 80 * 0.28) / 1e6, 12);
  });

  it('reasoning_content: não reenviado por padrão; reenviado só com echoReasoning', async () => {
    for (const echo of [false, true]) {
      const { fetchImpl, calls } = scripted([chatCall('charts_get_draft', {}), chatText('ok')]);
      const provider = goProvider(fetchImpl, { echoReasoning: echo });
      const signal = new AbortController().signal;
      const first = await provider.complete({ ...request, signal, sessionKey: 's' });
      await provider.complete({ ...request, signal, sessionKey: 's', items: [{ type: 'user', text: 'oi' }, { type: 'assistant', turn: first }, { type: 'tool', callId: 'call_1', name: 'charts_get_draft', output: { ok: true } }] });
      const sent = calls[1]!.body.messages as Array<Record<string, unknown>>;
      expect(sent.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'tool']);
      expect(sent[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' });
      expect('reasoning_content' in sent[2]!).toBe(echo);
    }
  });

  it('erros sem conteúdo: HTTP, corte por limite, formato', async () => {
    const signal = new AbortController().signal;
    const secret = (status: number) => new Response('{"error":{"message":"SEGREDO-NA-RESPOSTA"}}', { status });
    await expect(goProvider(scripted([secret(503)]).fetchImpl).complete({ ...request, signal, sessionKey: 's' })).rejects.toMatchObject({ code: 'HTTP', message: 'provedor respondeu 503' });
    await expect(goProvider(scripted([secret(403)]).fetchImpl).complete({ ...request, signal, sessionKey: 's' })).rejects.toMatchObject({ code: 'BLOCKED', message: 'Fornecedor recusou ou não é seguro continuar (HTTP 403)' });
    const cut = { ...chatText('meia'), choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'meia' } }] };
    await expect(goProvider(scripted([cut]).fetchImpl).complete({ ...request, signal, sessionKey: 's' })).rejects.toMatchObject({ code: 'INCOMPLETE' });
    await expect(goProvider(scripted([{ choices: [] }]).fetchImpl).complete({ ...request, signal, sessionKey: 's' })).rejects.toMatchObject({ code: 'FORMAT' });
    const badArgs = chatCall('charts_get_draft', {});
    (badArgs.choices[0]!.message.tool_calls[0]!.function as { arguments: string }).arguments = '[1,2]';
    await expect(goProvider(scripted([badArgs]).fetchImpl).complete({ ...request, signal, sessionKey: 's' })).rejects.toMatchObject({ code: 'FORMAT' });
  });

  it('estimativa do pior custo pelo mesmo critério do provedor OpenAI', () => {
    const provider = goProvider(vi.fn() as unknown as typeof fetch);
    const estimate = provider.estimate(request);
    expect(estimate.worstCaseUsd).toBeCloseTo((Math.ceil(estimate.requestBytes / 2) * 0.14 + 1500 * 0.28) / 1e6, 12);
    expect(goProvider(vi.fn() as unknown as typeof fetch, { priceInPerMillion: null }).estimate(request).worstCaseUsd).toBeNull();
  });
});

describe('OpenCode Go — Responses (reutiliza o provedor OpenAI sem o alterar)', () => {
  it('mesmo corpo do provedor OpenAI; URL e cabeçalhos do Go', async () => {
    const { fetchImpl, calls } = scripted([{ status: 'completed', model: 'deepseek-v4.1-flash', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }], usage: { input_tokens: 10, output_tokens: 2 } }]);
    const provider = goProvider(fetchImpl, { protocol: 'responses', reasoningEffort: 'none' });
    const reference = new OpenAIResponsesChartsProvider({ model: 'deepseek-v4.1-flash', priceInPerMillion: 0.14, priceOutPerMillion: 0.28, apiKey: async () => 'x', reasoningEffort: 'none' });
    expect(provider.buildBody(request)).toEqual(reference.buildBody(request));
    const turn = await provider.complete({ ...request, signal: new AbortController().signal, sessionKey: 'conv-9' });
    expect(turn.text).toBe('ok');
    expect(calls[0]!.url).toBe(OPENCODE_GO_RESPONSES_URL);
    expect(calls[0]!.headers).toMatchObject({ authorization: `Bearer ${FAKE_KEY}`, 'x-opencode-session': openCodeSessionId('conv-9'), 'user-agent': OPENCODE_GO_USER_AGENT });
    expect(calls[0]!.body).toMatchObject({ store: false, parallel_tool_calls: false });
  });
});

describe('OpenCode Go — serviço: allowlist, RBAC e governador intactos', () => {
  it('ferramenta fora da allowlist é recusada; ferramenta permitida executa; sessão = conversa', async () => {
    const { fetchImpl, calls } = scripted([chatCall('ssh_exec', { cmd: 'id' }, 'c1'), chatCall('charts_get_draft', {}, 'c2'), chatText('Pronto.')]);
    const audits: ChartAionAuditEvent[] = [];
    const events: ChartAionModelCallEvent[] = [];
    const guard = new FileChartAionGovernor({ dataDir: tempDir(), pilotBudgetUsd: 5, dayBudgetUsd: 2, requireInstanceLock: true });
    governors.push(guard);
    const aion = service(goProvider(fetchImpl), guard, { audits, calls: events });
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' });
    expect(audits.at(-1)!.tools).toEqual([
      { name: 'ssh_exec', ok: false, error: 'TOOL_NOT_ALLOWED' },
      { name: 'charts_get_draft', ok: true },
    ]);
    expect(new Set(calls.map((call) => call.headers['x-opencode-session']))).toEqual(new Set([openCodeSessionId(conversation.id)]));
    expect(events.map((event) => [event.provider, event.status])).toEqual([
      ['opencode-go', 'OK'],
      ['opencode-go', 'OK'],
      ['opencode-go', 'OK'],
    ]);
    // Nenhuma ferramenta além das 10 charts_* é oferecida ao modelo.
    for (const call of calls) expect((call.body.tools as unknown[]).length).toBe(10);
  });

  it('RBAC: perfil sem permissão é recusado sem chamar o modelo', async () => {
    const { fetchImpl, spy } = scripted([chatText('x')]);
    const aion = service(goProvider(fetchImpl), null);
    await expect(aion.createConversation({ id: 'g', role: 'GUEST' })).rejects.toMatchObject({ code: 'AION_CHARTS_FORBIDDEN' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('teto insuficiente para o pior caso ⇒ nenhuma chamada ao Go', async () => {
    const { fetchImpl, spy } = scripted([chatText('ok')]);
    const guard = new FileChartAionGovernor({ dataDir: tempDir(), pilotBudgetUsd: 0.0001, dayBudgetUsd: 2, requireInstanceLock: true });
    governors.push(guard);
    const aion = service(goProvider(fetchImpl), guard);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard' })).rejects.toMatchObject({ code: 'AION_CHARTS_BUDGET_EXCEEDED' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('OpenCode Go — setup', () => {
  const full = (): ChartAionSetupConfig => ({
    DEMO_MODE: false,
    AION_CHARTS_PROVIDER: 'opencode-go',
    AION_CHARTS_ALLOW_PAID_AI: true,
    AION_CHARTS_OPENCODE_USE_AUTHORIZED: true,
    AION_CHARTS_OPENCODE_MODEL: 'deepseek-v4.1-flash',
    AION_CHARTS_OPENCODE_API_KEY_FILE: join(tmpdir(), 'fora-do-repo', 'opencode-go.key'),
    AION_CHARTS_PRICE_IN: 0.3,
    AION_CHARTS_PRICE_OUT: 1.2,
    AION_CHARTS_DATA_DIR: tempDir(),
    AION_CHARTS_PILOT_BUDGET_USD: 5,
    AION_CHARTS_MAX_COST_USD_PER_DAY: 1,
    AION_CHARTS_ALLOWED_USERS: ['admin'],
  });

  it('bloqueado sem autorização escrita, sem pago, outro modelo, sem preço, com a chave da OpenAI', () => {
    const cases: Array<[Partial<ChartAionSetupConfig>, RegExp]> = [
      [{ AION_CHARTS_OPENCODE_USE_AUTHORIZED: false }, /agentes de programação/],
      [{ AION_CHARTS_ALLOW_PAID_AI: false }, /pago não autorizado/],
      [{ AION_CHARTS_OPENCODE_MODEL: 'gpt-6-luna' }, /Modelo recusado/],
      [{ AION_CHARTS_PRICE_OUT: undefined }, /Preços/],
      [{ AION_CHARTS_OPENAI_API_KEY_FILE: full().AION_CHARTS_OPENCODE_API_KEY_FILE }, /mesmo ficheiro/],
      [{ AION_CHARTS_OPENCODE_API_KEY_FILE: '/srv/hermes/chave' }, /outro agente/],
      [{ AION_CHARTS_PILOT_BUDGET_USD: undefined }, /Tetos/],
      [{ AION_CHARTS_ALLOWED_USERS: [] }, /AION_CHARTS_ALLOWED_USERS/],
    ];
    for (const [patch, reason] of cases) {
      const setup = createChartAionSetup({ ...full(), ...patch });
      expect(setup.provider).toBeNull();
      expect(setup.providerName).toBe('opencode-go');
      expect(setup.disabledReason).toMatch(reason);
    }
  });

  it('completo: URL oficial fixo, chave lida só na chamada, governador ativo', async () => {
    const readKey = vi.fn(async () => FAKE_KEY);
    const { fetchImpl, calls } = scripted([chatText('ok')]);
    const setup = createChartAionSetup(full(), { fetch: fetchImpl, readKey });
    governors.push(setup.governor!);
    expect(setup).toMatchObject({ providerName: 'opencode-go', disabledReason: null });
    expect(readKey).not.toHaveBeenCalled();
    await setup.provider!.complete({ ...request, signal: new AbortController().signal, sessionKey: 'c' });
    expect(readKey).toHaveBeenCalledTimes(1);
    expect(calls[0]!.url).toBe(OPENCODE_GO_CHAT_URL);
    expect(setup.provider!.model).toBe('deepseek-v4.1-flash');
  });

  it('simulador: chave fictícia, nunca lê a chave real, não pode apontar para opencode.ai', async () => {
    const readKey = vi.fn(async () => 'nunca');
    const base = { DEMO_MODE: false, AION_CHARTS_ALLOW_PAID_AI: false, AION_CHARTS_PROVIDER: 'opencode-go-sim' as const, AION_CHARTS_OPENCODE_API_KEY_FILE: '/fora/chave' };
    expect(createChartAionSetup({ ...base, AION_CHARTS_SIM_URL: 'https://opencode.ai/inference/go/openai/v1/chat/completions', AION_CHARTS_DATA_DIR: tempDir() }).provider).toBeNull();
    const { fetchImpl, calls } = scripted([chatText('ok')]);
    const setup = createChartAionSetup({ ...base, AION_CHARTS_SIM_URL: 'http://aion-sim:8080/v1/chat/completions', AION_CHARTS_DATA_DIR: tempDir() }, { fetch: fetchImpl, readKey });
    governors.push(setup.governor!);
    expect(setup.provider!.name).toBe('opencode-go-sim');
    await setup.provider!.complete({ ...request, signal: new AbortController().signal, sessionKey: 'c' });
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${CHART_AION_SIM_KEY}`);
    expect(readKey).not.toHaveBeenCalled();
  });
});

describe('OpenCode Go — falhas e limites no serviço (mocks)', () => {
  type Extra = { limits?: Record<string, number>; audits?: ChartAionAuditEvent[]; calls?: ChartAionModelCallEvent[] };
  function build(fetchImpl: typeof fetch, extra: Extra = {}, protocol: 'chat' | 'responses' = 'chat') {
    const demo = new DemoChartSource(async () => HOSTS);
    const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
    const guard = new FileChartAionGovernor({ dataDir: tempDir(), pilotBudgetUsd: 5, dayBudgetUsd: 2, requireInstanceLock: true });
    governors.push(guard);
    return new ChartAionService({
      provider: goProvider(fetchImpl, { protocol }),
      providerName: 'opencode-go',
      inventory: demo,
      query,
      operator: 'IMPLANTAR',
      guard,
      limits: { messagesPerMinute: 50, ...extra.limits },
      audit: (event) => extra.audits?.push(event),
      auditModelCall: (event) => extra.calls?.push(event),
    });
  }
  async function send(aion: ChartAionService, text = 'Cria um dashboard de tráfego') {
    const conversation = await aion.createConversation(ADMIN);
    return { id: conversation.id, turn: aion.sendMessage(ADMIN, conversation.id, { text }) };
  }
  const http = (status: number) => new Response('{"error":{"message":"SEGREDO-NA-RESPOSTA"}}', { status });

  it.each([[401, 'AION_CHARTS_PROVIDER_BLOCKED'], [403, 'AION_CHARTS_PROVIDER_BLOCKED'], [429, 'AION_CHARTS_PROVIDER_BLOCKED'], [500, 'AION_CHARTS_PROVIDER_FAILED']])('HTTP %i ⇒ %s: erro sanitizado, uma só chamada (sem repetição), rascunho intacto', async (status, code) => {
    for (const protocol of ['chat', 'responses'] as const) {
      const { fetchImpl, spy } = scripted([http(status)]);
      const audits: ChartAionAuditEvent[] = [];
      const calls: ChartAionModelCallEvent[] = [];
      const aion = build(fetchImpl, { audits, calls }, protocol);
      const { id, turn } = await send(aion);
      const error = await turn.then(() => null, (reason: Error & { code?: string }) => reason);
      expect(error?.code).toBe(code);
      expect(JSON.stringify([error?.message, audits, calls])).not.toContain('SEGREDO');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(aion.getConversation(ADMIN, id).draft).toBeNull();
      // A chamada falhada conserva a reserva como custo provável (conservador).
      expect(calls[0]!.costUsd).toBeGreaterThan(0);
    }
  });

  it('tempo limite da chamada ao modelo ⇒ AION_CHARTS_TIMEOUT e pedido abortado', async () => {
    let signal: AbortSignal | null | undefined;
    const hang = vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal;
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;
    const audits: ChartAionAuditEvent[] = [];
    const { turn } = await send(build(hang, { limits: { modelCallTimeoutMs: 30 }, audits }));
    await expect(turn).rejects.toMatchObject({ code: 'AION_CHARTS_TIMEOUT' });
    expect(signal?.aborted).toBe(true);
    expect(audits.at(-1)!.outcome).toBe('TIMEOUT');
  });

  it('limites de voltas, ferramentas, tokens e custo por mensagem param o ciclo', async () => {
    const loop = chatCall('charts_get_draft', {});
    const burst = chatCall('charts_get_draft', {});
    burst.choices[0]!.message.tool_calls = Array.from({ length: 15 }, (_, index) => ({ id: `c${index}`, type: 'function', function: { name: 'charts_get_draft', arguments: '{}' } }));
    const heavy = { ...chatCall('charts_get_draft', {}), usage: { prompt_tokens: 70_000, completion_tokens: 10 } };
    const cases: Array<[unknown, Record<string, number>, string, number]> = [
      [loop, { maxModelRoundsPerTurn: 8 }, 'LIMIT_ROUNDS', 8],
      [burst, {}, 'LIMIT_TOOL_CALLS', 1],
      [heavy, {}, 'LIMIT_TOKENS', 1],
      [{ ...chatCall('charts_get_draft', {}), usage: { prompt_tokens: 50_000, completion_tokens: 10 } }, { maxCostUsdPerTurn: 0.006 }, 'LIMIT_COST', 1],
    ];
    for (const [step, limits, outcome, requests] of cases) {
      const { fetchImpl, spy } = scripted([step]);
      const audits: ChartAionAuditEvent[] = [];
      const { turn } = await send(build(fetchImpl, { limits, audits }));
      const response = await turn;
      expect(response.conversation.messages.at(-1)!.text).toMatch(/^Parei antes de terminar/);
      expect(audits.at(-1)!.outcome).toBe(outcome);
      expect(spy).toHaveBeenCalledTimes(requests);
    }
  });

  it('finish_reason desconhecido (ex.: «error» de um gateway) não é tratado como resposta válida', async () => {
    const broken = { ...chatText(''), choices: [{ finish_reason: 'error', message: { role: 'assistant', content: '' } }] };
    const { turn } = await send(build(scripted([broken]).fetchImpl));
    await expect(turn).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED' });
  });

  it('resposta vazia sem ferramentas não diz que o rascunho foi atualizado', async () => {
    const { turn } = await send(build(scripted([chatText('')]).fetchImpl));
    const last = (await turn).conversation.messages.at(-1)!;
    expect(last.text).toBe('O modelo não devolveu resposta. O rascunho não foi alterado.');
  });
});

