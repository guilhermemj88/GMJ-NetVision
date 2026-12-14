/**
 * F6.1 — piloto OpenCode Go: modelo fixo (DeepSeek Flash), regra de `reasoning_content`, paragem em recusa do
 * fornecedor e modo real preparado. Sem rede e sem chave real: `fetch` simulado.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { createChartAionSetup, type ChartAionSetup, type ChartAionSetupConfig } from './chart-aion-setup';
import { ChartAionService, type ChartAionAuditEvent } from './infrastructure/chart-aion/chart-aion-service';
import type { FileChartAionGovernor } from './chart-aion-governor';
import { foldHistory } from './infrastructure/chart-aion/opencode-go-provider';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const MODEL = 'deepseek-v4.1-flash';
const KEY = 'oc_sk_teste_nao_real_0123456789abcdef';
const ADMIN = { id: 'u-admin', role: 'ADMIN' };
const HOSTS: HostRecord[] = [
  makeHost({ id: 'dev-agg', hostname: 'AGG-CENTRO-01', site: 'Centro', interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })] }),
];

const dirs: string[] = [];
const governors: FileChartAionGovernor[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aion-pilot-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const item of governors.splice(0)) item.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Configuração do modo REAL (autorização e chave só existem no teste). */
function real(patch: Partial<ChartAionSetupConfig> = {}): ChartAionSetupConfig {
  return {
    DEMO_MODE: false,
    AION_CHARTS_PROVIDER: 'opencode-go',
    AION_CHARTS_ALLOW_PAID_AI: true,
    AION_CHARTS_OPENCODE_USE_AUTHORIZED: true,
    AION_CHARTS_OPENCODE_MODEL: MODEL,
    AION_CHARTS_OPENCODE_API_KEY_FILE: join(tmpdir(), 'fora-do-repo', 'opencode-go.key'),
    AION_CHARTS_PRICE_IN: 0.3,
    AION_CHARTS_PRICE_OUT: 1.2,
    AION_CHARTS_DATA_DIR: tempDir(),
    AION_CHARTS_PILOT_BUDGET_USD: 3,
    AION_CHARTS_MAX_COST_USD_PER_DAY: 2,
    AION_CHARTS_ALLOWED_USERS: ['admin'],
    ...patch,
  };
}

type Message = Record<string, unknown>;
const reply = (message: Message, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({ model: MODEL, choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: { role: 'assistant', reasoning_content: 'R', ...message } }], usage: { prompt_tokens: 900, completion_tokens: 40 }, ...extra }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
const toolCall = (name: string, id: string): Message => ({ content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: '{}' } }] });

function mockFetch(handler: (body: { messages: Message[] } & Record<string, unknown>, call: number) => Response) {
  const bodies: Array<{ messages: Message[] } & Record<string, unknown>> = [];
  const spy = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { messages: Message[] } & Record<string, unknown>;
    bodies.push(body);
    return handler(body, bodies.length);
  });
  return { fetchImpl: spy as unknown as typeof fetch, spy, bodies };
}

/** A regra documentada do DeepSeek: com ferramentas, toda a mensagem do assistente leva `reasoning_content`. */
const deepSeekRule = (body: { messages: Message[] }): Response | null =>
  body.messages.some((message) => message.role === 'assistant' && typeof message.reasoning_content !== 'string') ? new Response('{}', { status: 400 }) : null;

function build(setup: ChartAionSetup, audits: ChartAionAuditEvent[] = []) {
  if (!setup.provider) throw new Error(setup.disabledReason ?? 'sem provedor');
  if (setup.governor) governors.push(setup.governor);
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  return new ChartAionService({ provider: setup.provider, providerName: setup.providerName, inventory: demo, query, operator: 'IMPLANTAR', guard: setup.governor, limits: { messagesPerMinute: 50 }, audit: (event) => audits.push(event) });
}

const fromSetup = (fetchImpl: typeof fetch, patch: Partial<ChartAionSetupConfig> = {}) => createChartAionSetup(real(patch), { fetch: fetchImpl, readKey: async () => KEY });

describe('DeepSeek Flash — contrato de raciocínio', () => {
  it('duas mensagens com ferramentas não violam a regra de reasoning_content do DeepSeek', async () => {
    const script = [toolCall('charts_get_draft', 'c1'), { content: 'Feito.' }, toolCall('charts_get_draft', 'c2'), { content: 'Feito outra vez.' }];
    const { fetchImpl, bodies } = mockFetch((body, call) => deepSeekRule(body) ?? reply(script[call - 1] ?? { content: 'ok' }));
    const aion = build(fromSetup(fetchImpl));
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' });
    const second = await aion.sendMessage(ADMIN, conversation.id, { text: 'Altera o período para 7 dias' });
    expect(second.conversation.messages.at(-1)!.text).toBe('Feito outra vez.');
    expect(bodies).toHaveLength(4);
    // O histórico vai como contexto dentro do pedido, nunca como mensagens do assistente sem raciocínio.
    expect(bodies[2]!.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(String(bodies[2]!.messages[1]!.content)).toContain('PEDIDO ATUAL:');
    expect(String(bodies[2]!.messages[1]!.content).match(/<pedido_do_utilizador>/g)).toHaveLength(1);
    expect(bodies[3]!.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(bodies[3]!.messages[2]!.reasoning_content).toBe('R');
    expect(bodies.every((body) => body.model === MODEL && body.reasoning_effort === 'low')).toBe(true);
  });
});

const fail = (status: number) => new Response('{"error":{"message":"SEGREDO-NA-RESPOSTA"}}', { status });
const done = () => reply({ content: 'ok' });

async function firstMessage(aion: ChartAionService) {
  const conversation = await aion.createConversation(ADMIN);
  const send = () => aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' });
  return { send, error: await send().then(() => null, (error: unknown) => error as { code: string; message: string; status: number }) };
}

describe('paragem imediata em recusa do fornecedor', () => {
  const cases: Array<[string, () => Response]> = [
    ['400', () => fail(400)],
    ['401 (chave)', () => fail(401)],
    ['402', () => fail(402)],
    ['403 (EntitlementError)', () => fail(403)],
    ['404 (modelo retirado)', () => fail(404)],
    ['429 (cota esgotada)', () => fail(429)],
    ['451', () => fail(451)],
    ['cobrança pelo saldo', () => reply({ content: 'ok' }, { usage: { prompt_tokens: 1, completion_tokens: 1, opencode: { billing_source: 'balance' } } })],
    ['custo debitado no saldo', () => reply({ content: 'ok' }, { usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.01 } })],
    ['outro modelo na resposta', () => reply({ content: 'ok' }, { model: 'deepseek-v4-pro' })],
    ['resposta sem modelo', () => reply({ content: 'ok' }, { model: undefined })],
    ['erro dentro de um 200', () => new Response('{"error":{"message":"SEGREDO-NA-RESPOSTA"}}', { status: 200 })],
  ];

  it.each(cases)('%s: uma chamada, kill switch persistente, sem repetição nem fallback', async (_label, answer) => {
    const { fetchImpl, spy } = mockFetch(answer);
    const setup = fromSetup(fetchImpl);
    const audits: ChartAionAuditEvent[] = [];
    const aion = build(setup, audits);
    const { send, error } = await firstMessage(aion);
    expect(error).toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED', status: 503 });
    expect(error!.message).not.toContain('SEGREDO');
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_BLOCKED');
    expect(setup.governor!.killSwitchEngaged()).toBe(true);
    expect(setup.governor!.blockedReason()).toContain('suspenso automaticamente');
    await expect(send()).rejects.toMatchObject({ code: 'AION_CHARTS_DISABLED' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('a suspensão sobrevive ao reinício; só o ADMIN a liberta', async () => {
    const dir = tempDir();
    const { fetchImpl, spy } = mockFetch((_body, call) => (call === 1 ? fail(429) : done()));
    const before = fromSetup(fetchImpl, { AION_CHARTS_DATA_DIR: dir });
    await firstMessage(build(before));
    before.governor!.close();
    const after = fromSetup(fetchImpl, { AION_CHARTS_DATA_DIR: dir });
    const aion = build(after);
    const blocked = await firstMessage(aion);
    expect(blocked.error).toMatchObject({ code: 'AION_CHARTS_DISABLED' });
    expect(spy).toHaveBeenCalledTimes(1);
    after.governor!.setKillSwitch(false, ADMIN.id);
    await blocked.send();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('500 é falha simples: não suspende', async () => {
    const { fetchImpl } = mockFetch(() => fail(500));
    const setup = fromSetup(fetchImpl);
    const { error } = await firstMessage(build(setup));
    expect(error).toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED' });
    expect(setup.governor!.killSwitchEngaged()).toBe(false);
  });

  it('nome canónico datado do mesmo modelo é aceite', async () => {
    for (const model of ['deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash-1214']) {
      const { fetchImpl } = mockFetch(() => reply({ content: 'ok' }, { model }));
      expect((await firstMessage(build(fromSetup(fetchImpl)))).error).toBeNull();
    }
  });

  it('chave de outro fornecedor nunca sai da máquina', async () => {
    const { fetchImpl, spy } = mockFetch(done);
    const setup = createChartAionSetup(real(), { fetch: fetchImpl, readKey: async () => 'sk-proj-chave-de-outro-fornecedor-0000' });
    const { error } = await firstMessage(build(setup));
    expect(error).toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('modelo fixo e modo real preparado', () => {
  const refused = (patch: Partial<ChartAionSetupConfig>) => {
    const setup = createChartAionSetup(real(patch), { readKey: async () => KEY });
    if (setup.governor) governors.push(setup.governor);
    expect(setup.provider).toBeNull();
    expect(setup.providerName).toBe('opencode-go');
    return setup.disabledReason!;
  };

  it('modo real completo: DeepSeek Flash, chat, teto persistente, URL oficial', async () => {
    const calls: string[] = [];
    const { fetchImpl } = mockFetch(done);
    const spied = (async (url: string, init: RequestInit) => {
      calls.push(url);
      return fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const setup = fromSetup(spied, { AION_CHARTS_OPENCODE_MODEL: undefined });
    expect(setup.provider).toMatchObject({ name: 'opencode-go', model: MODEL, paid: true });
    expect(setup.governor).not.toBeNull();
    await firstMessage(build(setup));
    expect(calls).toEqual(['https://opencode.ai/inference/go/openai/v1/chat/completions']);
  });

  it.each(['gpt-6-luna', 'deepseek-v4-pro', 'deepseek-v4-flash', 'kimi-k3'])('modelo %s: módulo desligado, sem substituição', (model) => {
    expect(refused({ AION_CHARTS_OPENCODE_MODEL: model })).toContain('Modelo recusado');
  });

  it('protocolo responses, esforço diferente de low e preço abaixo do pico são recusados', () => {
    expect(refused({ AION_CHARTS_OPENCODE_PROTOCOL: 'responses' })).toContain('só o protocolo chat');
    expect(refused({ AION_CHARTS_REASONING_EFFORT: 'none' })).toContain('só pode ser «low»');
    expect(refused({ AION_CHARTS_PRICE_IN: 0.15, AION_CHARTS_PRICE_OUT: 0.6 })).toContain('pico');
  });

  it('configuração incompleta desliga o módulo: nunca cai no lab nem na OpenAI', () => {
    for (const patch of [
      { AION_CHARTS_ALLOW_PAID_AI: false },
      { AION_CHARTS_OPENCODE_USE_AUTHORIZED: false },
      { AION_CHARTS_OPENCODE_API_KEY_FILE: undefined },
      { AION_CHARTS_PILOT_BUDGET_USD: undefined },
      // Mesmo com tudo o que a OpenAI exigiria, o fornecedor continua a ser só o escolhido.
      { AION_CHARTS_OPENCODE_USE_AUTHORIZED: false, AION_CHARTS_OPENAI_MODEL: 'gpt-6-luna', AION_CHARTS_OPENAI_API_KEY_FILE: join(tmpdir(), 'fora-do-repo', 'openai.key') },
    ] satisfies Array<Partial<ChartAionSetupConfig>>) {
      refused(patch);
    }
  });

  it('a sessão guardada pelo cliente OpenCode não serve de chave', () => {
    const file = join(tmpdir(), 'u', '.local', 'share', 'opencode', 'auth.json');
    expect(refused({ AION_CHARTS_OPENCODE_API_KEY_FILE: file })).toContain('sessão do cliente OpenCode');
  });
});

describe('foldHistory', () => {
  it('sem histórico não muda nada; com histórico fica um só pedido, sem marcas antigas', () => {
    const current = { type: 'user' as const, text: '<pedido_do_utilizador>\nagora\n</pedido_do_utilizador>' };
    expect(foldHistory([current])).toEqual([current]);
    const [folded, ...rest] = foldHistory([
      { type: 'user', text: '<pedido_do_utilizador>\nantes\n</pedido_do_utilizador>' },
      { type: 'assistant_text', text: 'feito' },
      current,
    ]);
    expect(rest).toHaveLength(0);
    const text = (folded as { text: string }).text;
    expect(text).toContain('[pedido anterior] antes');
    expect(text).toContain('[resposta anterior] feito');
    expect(text.match(/<pedido_do_utilizador>/g)).toHaveLength(1);
    expect(text.endsWith(current.text)).toBe(true);
  });
});
