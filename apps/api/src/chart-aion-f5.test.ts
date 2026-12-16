/**
 * F5 — endurecimento do AION GRÁFICOS para o piloto: governador (kill switch, ledger persistente, tetos, instância
 * única), provedor OpenAI com nulls obrigatórios, simulador, chave e rotas administrativas. Sem rede, sem chave real.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHART_DASHBOARD_TEMPLATES, type HostRecord } from '@gmj/shared';
import { envSchema } from './config';
import { CHART_AION_LEDGER_FILE, FileChartAionGovernor } from './chart-aion-governor';
import { registerChartAionRoutes } from './chart-aion-routes';
import { CHART_AION_SIM_KEY, chartAionKeyPathProblem, createChartAionSetup, readChartAionApiKey } from './chart-aion-setup';
import { ChartAionError, ChartAionService, type ChartAionAuditEvent } from './infrastructure/chart-aion/chart-aion-service';
import type { ChartAionModelCallEvent } from './infrastructure/chart-aion/guard';
import { LabChartsProvider } from './infrastructure/chart-aion/lab-provider';
import { OpenAIResponsesChartsProvider, stripOptionalNulls } from './infrastructure/chart-aion/openai-responses-provider';
import type { ChartsModelProvider } from './infrastructure/chart-aion/provider';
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
const OPERATOR = { id: 'u-op', role: 'OPERATOR' };

const dirs: string[] = [];
const governors: FileChartAionGovernor[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aion-f5-'));
  dirs.push(dir);
  return dir;
}
function governor(options: Partial<ConstructorParameters<typeof FileChartAionGovernor>[0]> & { dataDir: string }): FileChartAionGovernor {
  const created = new FileChartAionGovernor({ pilotBudgetUsd: 5, dayBudgetUsd: 2, requireInstanceLock: true, ...options });
  governors.push(created);
  return created;
}
afterEach(() => {
  for (const item of governors.splice(0)) item.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function service(provider: ChartsModelProvider, guard: FileChartAionGovernor | null, extra: { calls?: ChartAionModelCallEvent[]; audits?: ChartAionAuditEvent[] } = {}) {
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  return new ChartAionService({
    provider,
    providerName: provider.name === 'lab' ? 'lab' : 'openai',
    inventory: demo,
    query,
    operator: 'IMPLANTAR',
    guard,
    limits: { messagesPerMinute: 50 },
    audit: (event) => extra.audits?.push(event),
    auditModelCall: (event) => extra.calls?.push(event),
  });
}

const responseOf = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fnCall = (name: string, args: unknown, id = 'c1') => ({ status: 'completed', output: [{ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) }], usage: { input_tokens: 900, output_tokens: 80 } });
const message = (text: string) => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 1000, output_tokens: 30 } });

/** Simula a OpenAI devolvendo um guião de respostas; regista os corpos enviados. */
function scriptedFetch(steps: unknown[]) {
  const bodies: Array<Record<string, unknown>> = [];
  const headers: string[] = [];
  let index = 0;
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    headers.push(String((init.headers as Record<string, string>).authorization));
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    return responseOf(step);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, bodies, headers, spy: fetchImpl };
}

function openai(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof OpenAIResponsesChartsProvider>[0]> = {}) {
  return new OpenAIResponsesChartsProvider({ model: 'modelo-teste', priceInPerMillion: 0.25, priceOutPerMillion: 2, apiKey: async () => 'sk-teste-nao-real-0123456789abcdef', fetch: fetchImpl, ...extra });
}

describe('F5 — provedor OpenAI: nulls obrigatórios, raciocínio e estimativa', () => {
  const operations = CHART_AION_TOOL_SPECS.find((tool) => tool.name === 'charts_apply_operations')!.parameters;

  it('remove null só de campos opcionais; preserva null obrigatório (set_description, set_refresh)', () => {
    const args = {
      baseVersion: 0,
      operations: [
        { op: 'set_description', description: null },
        { op: 'set_refresh', refresh: null },
        { op: 'update_panel', panelId: 'p', title: null, description: null, type: 'stat' },
      ],
    };
    expect(stripOptionalNulls(args, operations as Record<string, unknown>)).toEqual({
      baseVersion: 0,
      operations: [{ op: 'set_description', description: null }, { op: 'set_refresh', refresh: null }, { op: 'update_panel', panelId: 'p', type: 'stat' }],
    });
  });

  it('ponta a ponta: limpar descrição e refresh pelo caminho OpenAI deixa de dar INVALID_ARGUMENTS', async () => {
    const { fetchImpl } = scriptedFetch([
      fnCall('charts_apply_operations', { baseVersion: 1, operations: [{ op: 'set_title', title: 'Teste' }, { op: 'set_description', description: null }, { op: 'set_refresh', refresh: null }] }),
      message('Feito.'),
    ]);
    const audits: ChartAionAuditEvent[] = [];
    const aion = service(openai(fetchImpl), null, { audits });
    const { readOnly: _readOnly, ...template } = structuredClone(CHART_DASHBOARD_TEMPLATES[0]!);
    const conversation = await aion.createConversation(ADMIN, { draft: { ...template, description: 'antiga', refresh: '1m' } });
    const result = await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard sem descrição nem atualização automática' });
    expect(audits.at(-1)!.tools).toEqual([{ name: 'charts_apply_operations', ok: true }]);
    expect(result.conversation.draft).toMatchObject({ title: 'Teste', refresh: null });
    expect(result.conversation.draft?.description ?? null).toBeNull();
    expect(audits.at(-1)!.operationKinds).toEqual(['set_title', 'set_description', 'set_refresh']);
  });

  it('reasoning e include só quando configurados; motivo de «incomplete» sem conteúdo', async () => {
    const request = { instructions: 'x', items: [], tools: [...CHART_AION_TOOL_SPECS], maxOutputTokens: 1500 };
    const plain = openai(vi.fn() as unknown as typeof fetch).buildBody(request);
    expect(plain).not.toHaveProperty('include');
    expect(plain).not.toHaveProperty('reasoning');
    expect(openai(vi.fn() as unknown as typeof fetch, { reasoningEffort: 'low' }).buildBody(request)).toMatchObject({ reasoning: { effort: 'low' }, include: ['reasoning.encrypted_content'] });
    const { fetchImpl } = scriptedFetch([{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: { input_tokens: 1, output_tokens: 1 } }]);
    await expect(openai(fetchImpl).complete({ ...request, signal: new AbortController().signal })).rejects.toMatchObject({ code: 'INCOMPLETE', message: expect.stringContaining('max_output_tokens') });
  });

  it('gpt-6-luna: effort «none» sem include; strict desligável; modelo servido registado', async () => {
    const request = { instructions: 'x', items: [], tools: [...CHART_AION_TOOL_SPECS], maxOutputTokens: 1500 };
    const none = openai(vi.fn() as unknown as typeof fetch, { reasoningEffort: 'none' }).buildBody(request);
    expect(none).toMatchObject({ reasoning: { effort: 'none' } });
    expect(none).not.toHaveProperty('include');
    const loose = openai(vi.fn() as unknown as typeof fetch, { strictTools: false }).buildBody(request) as { tools: Array<{ strict: boolean; parameters: unknown }> };
    expect(loose.tools.every((tool) => tool.strict === false)).toBe(true);
    expect(loose.tools[0]!.parameters).toEqual(CHART_AION_TOOL_SPECS[0]!.parameters);
    const { fetchImpl } = scriptedFetch([{ ...message('ok'), model: 'gpt-6-luna-2026-09-22' }]);
    const turn = await openai(fetchImpl).complete({ ...request, signal: new AbortController().signal });
    expect(turn.servedModel).toBe('gpt-6-luna-2026-09-22');
    const { fetchImpl: odd } = scriptedFetch([{ ...message('ok'), model: 'x y <script>' }]);
    expect((await openai(odd).complete({ ...request, signal: new AbortController().signal })).servedModel).toBeUndefined();
  });

  it('estimativa do pior custo: bytes do corpo/2 de entrada + max_output inteiro', () => {
    const request = { instructions: 'x', items: [], tools: [...CHART_AION_TOOL_SPECS], maxOutputTokens: 1500 };
    const estimate = openai(vi.fn() as unknown as typeof fetch).estimate(request);
    expect(estimate.requestBytes).toBeGreaterThan(5000);
    expect(estimate.worstCaseUsd).toBeCloseTo((Math.ceil(estimate.requestBytes / 2) * 0.25 + 1500 * 2) / 1e6, 10);
    expect(new OpenAIResponsesChartsProvider({ model: 'm', priceInPerMillion: null, priceOutPerMillion: 2, apiKey: async () => 'k' }).estimate(request).worstCaseUsd).toBeNull();
  });
});

describe('F5 — governador do piloto', () => {
  const call = (costUsd: number | null, extra: Partial<ChartAionModelCallEvent> = {}): ChartAionModelCallEvent => ({
    context: 'AION_CHARTS',
    at: new Date().toISOString(),
    operator: 'IMPLANTAR',
    userId: 'u1',
    conversationId: 'c',
    messageSha256: 'h',
    round: 1,
    provider: 'openai',
    model: 'm',
    servedModel: null,
    status: 'OK',
    errorCode: null,
    latencyMs: 10,
    requestBytes: 100,
    reservedUsd: 0.01,
    inputTokens: 1000,
    outputTokens: 100,
    costUsd,
    toolCallsRequested: 0,
    ...extra,
  });

  it('ledger sem conteúdo, persistente: tetos e consumo do dia sobrevivem a reinício', () => {
    const dataDir = tempDir();
    const first = governor({ dataDir, pilotBudgetUsd: 1 });
    first.recordMessage('u1', new Date().toISOString().slice(0, 10));
    first.recordCall(call(0.4));
    first.recordCall(call(null, { status: 'TIMEOUT', errorCode: 'ABORTED', reservedUsd: 0.05 }));
    first.close();
    const ledger = readFileSync(join(dataDir, CHART_AION_LEDGER_FILE), 'utf8');
    expect(ledger.trim().split('\n')).toHaveLength(3);
    expect(ledger).not.toMatch(/"(text|prompt|instructions|content|input)"|sk-|tráfego/i);
    const second = governor({ dataDir, pilotBudgetUsd: 1 });
    // Falha sem custo conhecido conta pela reserva (pior caso).
    expect(second.snapshot()).toMatchObject({ pilotSpentUsd: 0.45, calls: 2, instanceLock: 'OWNED' });
    expect(second.userDay('u1', new Date().toISOString().slice(0, 10))).toEqual({ messages: 1, tokens: 2200, costUsd: 0.45 });
  });

  it('reserva o pior custo; teto do piloto esgotado ⇒ bloqueia sozinho', () => {
    const g = governor({ dataDir: tempDir(), pilotBudgetUsd: 0.1, dayBudgetUsd: null });
    const a = g.reserve('u1', 0.06);
    expect(a.ok).toBe(true);
    // Reserva pendente conta: a segunda não cabe.
    expect(g.reserve('u1', 0.06)).toMatchObject({ ok: false, reason: expect.stringContaining('piloto') });
    expect(g.reserve('u1', null)).toMatchObject({ ok: false });
    if (a.ok) a.release();
    g.recordCall(call(0.1));
    expect(g.blockedReason()).toContain('Teto de custo do piloto esgotado');
  });

  it('teto diário da instalação', () => {
    const g = governor({ dataDir: tempDir(), pilotBudgetUsd: 10, dayBudgetUsd: 0.05 });
    g.recordCall(call(0.04));
    expect(g.reserve('u1', 0.02)).toMatchObject({ ok: false, reason: expect.stringContaining('diário') });
    g.recordCall(call(0.01));
    expect(g.blockedReason()).toContain('diário');
  });

  it('kill switch imediato (ficheiro), auditado no ledger; erro ao verificar ⇒ ligado', () => {
    const dataDir = tempDir();
    const g = governor({ dataDir });
    expect(g.blockedReason()).toBeNull();
    g.setKillSwitch(true, 'u-admin');
    expect(g.blockedReason()).toContain('kill switch');
    g.setKillSwitch(false, 'u-admin');
    expect(g.blockedReason()).toBeNull();
    writeFileSync(join(dataDir, 'KILL_SWITCH'), 'manual');
    expect(g.snapshot().killSwitch).toBe(true);
    expect(readFileSync(join(dataDir, CHART_AION_LEDGER_FILE), 'utf8')).toContain('"t":"kill"');
  });

  it('instância única: a segunda API fica bloqueada; lock abandonado é retomado', async () => {
    const dataDir = tempDir();
    const first = governor({ dataDir, heartbeatMs: 20 });
    const second = governor({ dataDir });
    expect(second.snapshot().instanceLock).toBe('HELD_BY_OTHER');
    expect(second.blockedReason()).toContain('Outra instância');
    // Uma terceira, com o relógio 5 min à frente, vê o lock como abandonado e retoma-o; a primeira percebe no heartbeat.
    const third = governor({ dataDir, now: () => Date.now() + 300_000 });
    expect(third.snapshot().instanceLock).toBe('OWNED');
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    expect(first.blockedReason()).toContain('Outra instância');
  });

  it('queda sem encerrar: a API que arranca cedo assume o lock quando ele caduca e relê o ledger', async () => {
    const dataDir = tempDir();
    let clock = Date.now();
    const now = () => clock;
    // «Morta»: nunca bate nem encerra, mas gastou depois de a nova já ter arrancado.
    const dead = governor({ dataDir, now, heartbeatMs: 3_600_000 });
    const next = governor({ dataDir, now, heartbeatMs: 20 });
    expect(next.snapshot().instanceLock).toBe('HELD_BY_OTHER');
    dead.recordCall(call(0.2));
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    // Ainda dentro da validade do lock: continua bloqueada.
    expect(next.snapshot().instanceLock).toBe('HELD_BY_OTHER');
    clock += 91_000;
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    expect(next.snapshot().instanceLock).toBe('OWNED');
    expect(next.blockedReason()).toBeNull();
    expect(next.snapshot().pilotSpentUsd).toBe(0.2);
  });

  it('linha cortada por queda é removida antes de voltar a escrever (não vira corrupção no meio)', () => {
    const dataDir = tempDir();
    const valid = JSON.stringify({ v: 1, t: 'call', ...call(0.01) });
    writeFileSync(join(dataDir, CHART_AION_LEDGER_FILE), `${valid}\n{"v":1,"t":"ca`);
    const first = governor({ dataDir });
    first.recordCall(call(0.02));
    first.recordCall(call(0.03));
    first.close();
    const again = governor({ dataDir });
    expect(again.blockedReason()).toBeNull();
    expect(again.snapshot().pilotSpentUsd).toBeCloseTo(0.06, 12);
  });

  it('ledger corrompido no meio ⇒ bloqueado; última linha cortada (queda) ⇒ tolerada', () => {
    const valid = JSON.stringify({ v: 1, t: 'call', ...call(0.01) });
    const corrupt = tempDir();
    writeFileSync(join(corrupt, CHART_AION_LEDGER_FILE), `lixo\n${valid}\n`);
    expect(governor({ dataDir: corrupt }).blockedReason()).toContain('corrompido');
    const torn = tempDir();
    writeFileSync(join(torn, CHART_AION_LEDGER_FILE), `${valid}\n{"v":1,"t":"ca`);
    const g = governor({ dataDir: torn });
    expect(g.blockedReason()).toBeNull();
    expect(g.snapshot().pilotSpentUsd).toBe(0.01);
  });
});

describe('F5 — serviço com o governador', () => {
  it('kill switch ligado a meio da mensagem interrompe antes da volta seguinte', async () => {
    const dataDir = tempDir();
    const g = governor({ dataDir });
    const fetchImpl = vi.fn(async () => {
      g.setKillSwitch(true, 'u-admin');
      return responseOf(fnCall('charts_get_draft', {}));
    });
    const calls: ChartAionModelCallEvent[] = [];
    const audits: ChartAionAuditEvent[] = [];
    const aion = service(openai(fetchImpl as unknown as typeof fetch), g, { calls, audits });
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' })).rejects.toMatchObject({ code: 'AION_CHARTS_DISABLED' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(audits.at(-1)!.outcome).toBe('KILL_SWITCH');
    expect(calls).toHaveLength(1);
    // Mensagens seguintes recusadas sem chamar o modelo.
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Outra' })).rejects.toBeInstanceOf(ChartAionError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('teto insuficiente para o pior caso ⇒ nenhuma chamada é feita', async () => {
    const { fetchImpl, spy } = scriptedFetch([message('ok')]);
    const aion = service(openai(fetchImpl), governor({ dataDir: tempDir(), pilotBudgetUsd: 0.003 }));
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' })).rejects.toMatchObject({ code: 'AION_CHARTS_BUDGET_EXCEEDED' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('um evento por chamada (tokens, custo, latência, bytes) e consumo reposto após reinício', async () => {
    const dataDir = tempDir();
    const { fetchImpl } = scriptedFetch([fnCall('charts_get_draft', {}), message('Pronto.')]);
    const calls: ChartAionModelCallEvent[] = [];
    const first = governor({ dataDir });
    const aion = service(openai(fetchImpl), first, { calls });
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard de tráfego' });
    expect(calls.map((event) => [event.round, event.status, event.inputTokens, event.outputTokens])).toEqual([
      [1, 'OK', 900, 80],
      [2, 'OK', 1000, 30],
    ]);
    expect(calls[0]!.requestBytes).toBeGreaterThan(1000);
    expect(calls[0]!.reservedUsd).toBeGreaterThan(calls[0]!.costUsd!);
    expect(JSON.stringify(calls)).not.toContain('tráfego');
    const before = aion.status(ADMIN).usageToday;
    first.close();
    // «Reinício»: novo governador e novo serviço sobre o mesmo diretório.
    const restarted = service(openai(fetchImpl), governor({ dataDir }));
    const after = restarted.status(ADMIN);
    expect(after.usageToday).toEqual(before);
    expect(after.governance).toMatchObject({ calls: 2, killSwitch: false });
    expect(restarted.status(OPERATOR).governance).toBeUndefined();
  });
});

describe('F5 — setup: simulador e chave', () => {
  it('openai-sim usa a chave fictícia e NUNCA lê o ficheiro da chave; não pode apontar para a OpenAI', async () => {
    const readKey = vi.fn(async () => 'nunca');
    const { fetchImpl, headers } = scriptedFetch([message('ok')]);
    const base = { DEMO_MODE: false, AION_CHARTS_ALLOW_PAID_AI: false, AION_CHARTS_PROVIDER: 'openai-sim' as const, AION_CHARTS_OPENAI_API_KEY_FILE: '/fora/chave' };
    expect(createChartAionSetup({ ...base, AION_CHARTS_SIM_URL: 'https://api.openai.com/v1/responses', AION_CHARTS_DATA_DIR: tempDir() }).provider).toBeNull();
    const setup = createChartAionSetup({ ...base, AION_CHARTS_SIM_URL: 'http://aion-sim:8080/v1/responses', AION_CHARTS_DATA_DIR: tempDir() }, { fetch: fetchImpl, readKey });
    governors.push(setup.governor!);
    expect(setup).toMatchObject({ providerName: 'openai-sim', disabledReason: null });
    expect(setup.provider!.name).toBe('openai-sim');
    await setup.provider!.complete({ instructions: 'x', items: [], tools: [], maxOutputTokens: 300, signal: new AbortController().signal });
    expect(headers).toEqual([`Bearer ${CHART_AION_SIM_KEY}`]);
    expect(readKey).not.toHaveBeenCalled();
  });

  it('limites configuráveis chegam ao serviço', () => {
    const setup = createChartAionSetup({ DEMO_MODE: true, AION_CHARTS_ALLOW_PAID_AI: false, AION_CHARTS_MAX_OUTPUT_TOKENS: 3000, AION_CHARTS_MODEL_TIMEOUT_MS: 60000, AION_CHARTS_TURN_TIMEOUT_MS: 90000 });
    expect(setup.limits).toEqual({ maxOutputTokensPerCall: 3000, modelCallTimeoutMs: 60000, turnTimeoutMs: 90000 });
  });

  it('schema Zod aceita os tetos operacionais do worker HERMES (saída 32768; chamada 300000; turno 900000)', () => {
    const parsed = envSchema.parse({ AION_CHARTS_MAX_OUTPUT_TOKENS: '32768', AION_CHARTS_MODEL_TIMEOUT_MS: '300000', AION_CHARTS_TURN_TIMEOUT_MS: '900000' });
    expect(parsed.AION_CHARTS_MAX_OUTPUT_TOKENS).toBe(32_768);
    expect(parsed.AION_CHARTS_MODEL_TIMEOUT_MS).toBe(300_000);
    expect(parsed.AION_CHARTS_TURN_TIMEOUT_MS).toBe(900_000);
    expect(() => envSchema.parse({ AION_CHARTS_MAX_OUTPUT_TOKENS: '32769' })).toThrow();
    expect(() => envSchema.parse({ AION_CHARTS_MODEL_TIMEOUT_MS: '300001' })).toThrow();
    expect(() => envSchema.parse({ AION_CHARTS_TURN_TIMEOUT_MS: '900001' })).toThrow();
  });

  it('caminho da chave: recusa pastas de outros agentes, .env e o próprio repositório', () => {
    const root = resolve(__dirname, '..', '..', '..');
    expect(chartAionKeyPathProblem('/home/x/.netvision-implantar-tools/chave', root)).toContain('outro agente');
    expect(chartAionKeyPathProblem('/srv/hermes/openai.key', root)).toContain('outro agente');
    expect(chartAionKeyPathProblem('/srv/GMJ-AI-NOC/key', root)).toContain('outro agente');
    expect(chartAionKeyPathProblem('/etc/netvision/.env', root)).toContain('.env');
    expect(chartAionKeyPathProblem(join(root, 'apps', 'api', 'chave'), root)).toContain('repositório');
    expect(chartAionKeyPathProblem('/etc/netvision-aion-charts/openai.key', root)).toBeNull();
  });

  it('Linux: chave com permissões abertas é recusada', async () => {
    const file = join(tempDir(), 'openai.key');
    writeFileSync(file, 'sk-teste-nao-real-0123456789abcdef', { mode: 0o644 });
    await expect(readChartAionApiKey(file, { platform: 'linux', root: '/repo-inexistente' })).rejects.toMatchObject({ message: expect.stringContaining('permissões') });
    await expect(readChartAionApiKey(file, { platform: 'win32', root: '/repo-inexistente' })).resolves.toBe('sk-teste-nao-real-0123456789abcdef');
  });
});

describe('F5 — rotas: kill switch e apagar conversas', () => {
  async function app(withGovernor: boolean) {
    const g = withGovernor ? governor({ dataDir: tempDir() }) : null;
    const aion = service(new LabChartsProvider(), g);
    const users: Record<string, { id: string; role: string }> = { admin: ADMIN, op: OPERATOR };
    const admin: Array<{ engaged: boolean; userId: string }> = [];
    const fastify = Fastify();
    registerChartAionRoutes(fastify, {
      service: aion,
      currentUser: async (request) => users[String(request.headers['x-user'])] ?? null,
      killSwitch: g ? { set: (engaged, by) => g.setKillSwitch(engaged, by), engaged: () => g.killSwitchEngaged() } : null,
      adminAudit: (event) => admin.push(event),
    });
    await fastify.ready();
    return { fastify, aion, admin };
  }

  it('só ADMIN liga/desliga; efeito imediato nas mensagens; sem governador ⇒ 409', async () => {
    const { fastify, admin } = await app(true);
    const put = (user: string, engaged: boolean) => fastify.inject({ method: 'PUT', url: '/api/charts/v1/aion/admin/kill-switch', headers: { 'x-user': user }, payload: { engaged } });
    expect((await put('op', true)).statusCode).toBe(403);
    expect((await put('admin', true)).json()).toEqual({ engaged: true });
    const created = await fastify.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { 'x-user': 'op' }, payload: {} });
    const sent = await fastify.inject({ method: 'POST', url: `/api/charts/v1/aion/conversations/${created.json().id}/messages`, headers: { 'x-user': 'op' }, payload: { text: 'Cria um dashboard' } });
    expect(sent.statusCode).toBe(503);
    expect((await put('admin', false)).json()).toEqual({ engaged: false });
    expect(admin).toEqual([
      { action: 'KILL_SWITCH', engaged: true, userId: 'u-admin' },
      { action: 'KILL_SWITCH', engaged: false, userId: 'u-admin' },
    ]);
    await fastify.close();
    const plain = await app(false);
    expect((await plain.fastify.inject({ method: 'PUT', url: '/api/charts/v1/aion/admin/kill-switch', headers: { 'x-user': 'admin' }, payload: { engaged: true } })).statusCode).toBe(409);
    await plain.fastify.close();
  });

  it('DELETE /conversations apaga todas as minhas (e só as minhas)', async () => {
    const { fastify, aion } = await app(false);
    await aion.createConversation(OPERATOR);
    await aion.createConversation(OPERATOR);
    await aion.createConversation(ADMIN);
    const removed = await fastify.inject({ method: 'DELETE', url: '/api/charts/v1/aion/conversations', headers: { 'x-user': 'op' } });
    expect(removed.json()).toEqual({ deleted: 2 });
    expect(aion.listConversations(OPERATOR)).toHaveLength(0);
    expect(aion.listConversations(ADMIN)).toHaveLength(1);
    await fastify.close();
  });
});

