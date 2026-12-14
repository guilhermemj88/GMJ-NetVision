/**
 * AION GRÁFICOS — provedor `gmj-aion` (GMJ AION / HERMES): integração completa com o simulador local do protocolo
 * `/v1/aion/charts/turn`. O NetVision valida e executa localmente as chamadas charts_* propostas; o simulador só
 * propõe. Sem rede externa, sem chamadas pagas e sem chaves reais.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { createChartAionSetup, type ChartAionSetup, type ChartAionSetupConfig } from './chart-aion-setup';
import type { FileChartAionGovernor } from './chart-aion-governor';
import { ChartAionService, type ChartAionAuditEvent, type ChartAionLimits } from './infrastructure/chart-aion/chart-aion-service';
import { CHART_AION_TOOL_SPECS, emptyAionDraft, executeChartAionTool, type ChartAionToolContext, type ChartAionWorkingDraft } from './infrastructure/chart-aion/tools';
import {
  GMJ_AION_PROTOCOL_VERSION,
  GMJ_AION_TURN_PATH,
  aionUserSubject,
  buildGmjAionEnvelope,
  canonicalJson,
  contractDigestOf,
  sha256Hex,
  signatureOf,
  type GmjAionEnvelope,
} from './infrastructure/chart-aion/gmj-aion-provider';
import { startGmjAionSimulator, type GmjAionSimulator, type SimulatorStep } from './test-support/gmj-aion-simulator';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const KEY = 'nv_aion_app_chave_de_teste_0123456789';
const ADMIN = { id: 'u-admin', role: 'ADMIN', username: 'admin' };
const VIEWER = { id: 'u-viewer', role: 'VIEWER', username: 'Engenharia' };
const HOSTS: HostRecord[] = [
  makeHost({
    id: 'dev-agg',
    hostname: 'AGG-CENTRO-01',
    site: 'Centro',
    interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })],
  }),
];

const dirs: string[] = [];
const governors: FileChartAionGovernor[] = [];
const simulators: GmjAionSimulator[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aion-gmj-'));
  dirs.push(dir);
  return dir;
}
function track<T extends GmjAionSimulator>(simulator: T): T {
  simulators.push(simulator);
  return simulator;
}
afterEach(async () => {
  for (const item of governors.splice(0)) item.close();
  for (const simulator of simulators.splice(0)) await simulator.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function labConfig(simulator: GmjAionSimulator, patch: Partial<ChartAionSetupConfig> = {}): ChartAionSetupConfig {
  const dir = tempDir();
  return {
    DEMO_MODE: true,
    AION_CHARTS_PROVIDER: 'gmj-aion',
    AION_CHARTS_ALLOW_PAID_AI: false,
    AION_CHARTS_GMJ_AION_URL: simulator.url,
    AION_CHARTS_GMJ_AION_KEY_FILE: join(dir, 'app.key'),
    AION_CHARTS_DATA_DIR: join(dir, 'data'),
    AION_CHARTS_ALLOWED_USERS: ['admin'],
    ...patch,
  };
}

function setupOf(config: ChartAionSetupConfig): ChartAionSetup {
  const setup = createChartAionSetup(config, { readKey: async () => KEY });
  if (setup.governor) governors.push(setup.governor);
  return setup;
}

function serviceOf(setup: ChartAionSetup, audits: ChartAionAuditEvent[], limits: Partial<ChartAionLimits> = {}, operator = 'IMPLANTAR'): ChartAionService {
  if (!setup.provider) throw new Error(setup.disabledReason ?? 'sem provedor');
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator, longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  return new ChartAionService({
    provider: setup.provider,
    providerName: setup.providerName,
    inventory: demo,
    query,
    operator,
    guard: setup.governor,
    allowedUsers: setup.allowedUsers,
    limits: { messagesPerMinute: 50, ...limits },
    audit: (event) => audits.push(event),
  });
}

async function lab(steps: SimulatorStep[], options: { limits?: Partial<ChartAionLimits>; operator?: string; apiKey?: string; patch?: Partial<ChartAionSetupConfig> } = {}) {
  const simulator = track(await startGmjAionSimulator({ apiKey: options.apiKey ?? KEY, steps }));
  const setup = setupOf(labConfig(simulator, options.patch));
  const audits: ChartAionAuditEvent[] = [];
  const aion = serviceOf(setup, audits, options.limits, options.operator);
  return { simulator, setup, audits, aion };
}

const CREATE_CALLS = [
  {
    operationId: 'op-1',
    name: 'charts_apply_operations',
    arguments: {
      baseVersion: 0,
      operations: [
        { op: 'set_title', title: 'Tráfego agregado' },
        { op: 'set_time', time: { from: 'now-7d', to: 'now' } },
        { op: 'set_variables', variables: [{ name: 'interface', label: 'Interface', multi: true }] },
        {
          op: 'add_panel',
          panel: {
            id: 'trafego',
            type: 'timeseries',
            title: 'Tráfego RX',
            gridPos: { x: 0, y: 0, w: 12, h: 8 },
            queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
          },
        },
      ],
    },
  },
  { operationId: 'op-2', name: 'charts_set_variable_values', arguments: { interface: ['if-up1'] } },
];

describe('gmj-aion — ciclo completo com o executor local charts_*', () => {
  it('proposta → execução local → resultado devolvido → rascunho final confirmado pelo digest', async () => {
    const { simulator, aion, audits } = await lab([
      { status: 'proposes_operations', text: 'Vou criar o painel.', calls: CREATE_CALLS },
      { status: 'final_draft', text: 'Dashboard pronto: 1 painel.', draftDigest: 'auto' },
    ]);
    const conversation = await aion.createConversation(ADMIN);
    const result = await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um dashboard do tráfego da interface UPLINK-PRIMARY do AGG-CENTRO-01' });

    expect(result.conversation.messages.at(-1)!.text).toBe('Dashboard pronto: 1 painel.');
    expect(result.conversation.draft).toMatchObject({ title: 'Tráfego agregado', panels: [{ id: 'trafego', title: 'Tráfego RX' }] });
    expect(result.conversation.draftVersion).toBe(1);
    expect(result.conversation.values.interface).toEqual(['if-up1']);
    expect(result.usage).toMatchObject({ rounds: 2, toolCalls: 2, inputTokens: 240, outputTokens: 80 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'OK', provider: 'gmj-aion', operations: 4, draftVersionAfter: 1 });
    expect(audits.at(-1)!.tools).toEqual([
      { name: 'charts_apply_operations', ok: true },
      { name: 'charts_set_variable_values', ok: true },
    ]);

    const [first, second] = simulator.requests;
    expect(simulator.requests).toHaveLength(2);
    expect(first!.authorizationOk && first!.signatureOk && first!.envelopeOk).toBe(true);
    expect(first!.path).toBe(GMJ_AION_TURN_PATH);
    const env1 = first!.envelope!;
    const env2 = second!.envelope!;
    expect(env1).toMatchObject({ protocolVersion: '0.1.0', conversationId: conversation.id, operator: 'IMPLANTAR', draftRevision: 0, draft: null, toolResults: [] });
    expect(env1.contractDigest).toBe(contractDigestOf(CHART_AION_TOOL_SPECS));
    expect(env1.allowedToolSchemas.map((tool) => tool.name)).toEqual(CHART_AION_TOOL_SPECS.map((tool) => tool.name));
    expect(env1.intent.text).toContain('UPLINK-PRIMARY');
    expect(env1.userSubject).toBe(aionUserSubject('IMPLANTAR', ADMIN.id));
    expect(env1.userSubject).not.toContain('u-admin');

    // Segunda volta: o AION recebe o resultado sanitizado das ferramentas que o NetVision executou.
    expect(env2.requestId).not.toBe(env1.requestId);
    expect(env2.draftRevision).toBe(1);
    expect(env2.draft).toMatchObject({ title: 'Tráfego agregado' });
    expect(env2.selections).toMatchObject({ interface: { 'if-up1': 'AGG-CENTRO-01 100GE1/0/1 (UPLINK-PRIMARY)' } });
    expect(env2.toolResults).toEqual([
      expect.objectContaining({ requestId: env1.requestId, stepId: env1.requestId, operationId: 'op-1', name: 'charts_apply_operations', status: 'ok', output: expect.objectContaining({ ok: true, version: 1 }) }),
      expect.objectContaining({ requestId: env1.requestId, operationId: 'op-2', name: 'charts_set_variable_values', status: 'ok' }),
    ]);
    expect(env2.intent.history).toHaveLength(0);
  });

  it('ferramenta fora da allowlist e argumentos inválidos são recusados localmente; o rascunho não muda', async () => {
    const { simulator, aion, audits } = await lab([
      {
        status: 'proposes_operations',
        calls: [
          { operationId: 'bad-1', name: 'charts_delete_everything', arguments: { force: true } },
          { operationId: 'bad-2', name: 'charts_apply_operations', arguments: { baseVersion: 0, operations: [{ op: 'add_panel', panel: { id: 'p1', type: 'timeseries', title: 'Sem consultas', gridPos: { x: 0, y: 0, w: 12, h: 8 }, queries: [] } }] } },
          { operationId: 'bad-3', name: 'charts_set_variable_values', arguments: { interface: ['if-de-outra-operadora'] } },
        ],
      },
      { status: 'final_draft', text: 'Não consegui aplicar as operações.' },
    ]);
    const conversation = await aion.createConversation(ADMIN);
    const result = await aion.sendMessage(ADMIN, conversation.id, { text: 'Apaga tudo' });

    expect(result.conversation.draft).toBeNull();
    expect(result.conversation.draftVersion).toBe(0);
    expect(audits.at(-1)!.tools).toEqual([
      { name: 'charts_delete_everything', ok: false, error: 'TOOL_NOT_ALLOWED' },
      { name: 'charts_apply_operations', ok: false, error: 'INVALID_ARGUMENTS' },
      { name: 'charts_set_variable_values', ok: false, error: 'NO_DRAFT' },
    ]);
    const feedback = simulator.requests[1]!.envelope!.toolResults;
    expect(feedback.map((item) => [item.operationId, item.status, item.error])).toEqual([
      ['bad-1', 'error', 'TOOL_NOT_ALLOWED'],
      ['bad-2', 'error', 'INVALID_ARGUMENTS'],
      ['bad-3', 'error', 'NO_DRAFT'],
    ]);
    expect(feedback.every((item) => item.output === undefined)).toBe(true);
    expect(simulator.requests[1]!.envelope!.intent.text).toContain('Apaga tudo');
  });

  it('propostas acima do teto por volta são rejeitadas sem executar nenhuma', async () => {
    const calls = Array.from({ length: 21 }, (_, index) => ({ operationId: `c-${index}`, name: 'charts_get_draft', arguments: {} }));
    const { simulator, aion, audits } = await lab([{ status: 'proposes_operations', calls }]);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Lê o rascunho' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'PROVIDER_ERROR', tools: [] });
    expect(simulator.requests).toHaveLength(1);
  });

  it('needs_input devolve a pergunta ao utilizador sem executar ferramentas', async () => {
    const { aion } = await lab([{ status: 'needs_input', question: 'Qual interface devo usar?' }]);
    const conversation = await aion.createConversation(ADMIN);
    const result = await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria um gráfico' });
    expect(result.conversation.messages.at(-1)!.text).toBe('Qual interface devo usar?');
    expect(result.conversation.draft).toBeNull();
    expect(result.usage.toolCalls).toBe(0);
  });

  it('final_draft com draftDigest divergente é rejeitado (rascunho local não é substituído pelo do AION)', async () => {
    const { aion, audits } = await lab([{ status: 'final_draft', text: 'Pronto', draftDigest: `sha256:${sha256Hex('outro-rascunho')}` }]);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_ERROR');
  });
});

describe('gmj-aion — falhas, timeout, recusa e kill switch', () => {
  it('simulador pendurado: timeout do modelo interrompe com AION_CHARTS_TIMEOUT e não altera o rascunho', async () => {
    const { simulator, aion, audits } = await lab([{ status: 'final_draft', hang: true }], { limits: { modelCallTimeoutMs: 120, turnTimeoutMs: 3000 } });
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_TIMEOUT', status: 504 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'TIMEOUT', draftVersionAfter: 0 });
    expect(audits.at(-1)!.tools).toEqual([]);
    expect(simulator.accepted()).toHaveLength(0);
    expect((await aion.getConversation(ADMIN, conversation.id)).draft).toBeNull();
  });

  it.each([
    ['HTTP 500 do adaptador', { status: 'final_draft' as const, httpStatus: 500 } satisfies SimulatorStep],
    ['JSON inválido', { status: 'final_draft' as const, invalidJson: true } satisfies SimulatorStep],
    ['estado desconhecido', { status: 'inventado' as unknown as SimulatorStep['status'] } satisfies SimulatorStep],
    ['eco com contractDigest errado', { status: 'final_draft' as const, wrongEcho: { contractDigest: 'sha256:outro' } } satisfies SimulatorStep],
    ['status error', { status: 'error' as const, error: { code: 'MODEL_REFUSED' } } satisfies SimulatorStep],
  ])('%s → PROVIDER_FAILED (502), sem repetição nem fallback', async (_label, step) => {
    const { simulator, aion, audits } = await lab([step]);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_ERROR');
    expect(simulator.requests).toHaveLength(1);
    expect((await aion.getConversation(ADMIN, conversation.id)).draft).toBeNull();
  });

  it('credencial recusada (401): PROVIDER_BLOCKED, kill switch persistente e nenhuma chamada seguinte', async () => {
    const simulator = track(await startGmjAionSimulator({ apiKey: 'outra_chave_que_nao_confere_0000', steps: [{ status: 'final_draft', text: 'nunca' }] }));
    const setup = setupOf(labConfig(simulator));
    const audits: ChartAionAuditEvent[] = [];
    const aion = serviceOf(setup, audits);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED', status: 503 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_BLOCKED');
    expect(setup.governor!.blockedReason()).toContain('credencial');
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Outra vez' })).rejects.toMatchObject({ code: 'AION_CHARTS_DISABLED', status: 503 });
    expect(simulator.requests).toHaveLength(1);
    expect(simulator.requests[0]!.authorizationOk).toBe(false);
  });

  it('AION recusa o pedido (denied): PROVIDER_BLOCKED sem executar operações', async () => {
    const { aion, audits, simulator } = await lab([{ status: 'denied' }]);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED', status: 503 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_BLOCKED');
    expect(simulator.requests).toHaveLength(1);
  });

  it('AION cancela (cancelled): encerra como TIMEOUT sem executar operações', async () => {
    const { aion, audits } = await lab([{ status: 'cancelled' }]);
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_TIMEOUT', status: 504 });
    expect(audits.at(-1)!.outcome).toBe('TIMEOUT');
    expect(audits.at(-1)!.tools).toEqual([]);
  });

  it('kill switch presente: bloqueia antes de qualquer chamada ao AION', async () => {
    const simulator = track(await startGmjAionSimulator({ apiKey: KEY, steps: [{ status: 'final_draft' }] }));
    const dir = tempDir();
    const killSwitch = join(dir, 'KILL_SWITCH');
    writeFileSync(killSwitch, 'engaged\n', 'utf8');
    const setup = setupOf(labConfig(simulator, { AION_CHARTS_KILL_SWITCH_FILE: killSwitch, AION_CHARTS_DATA_DIR: join(dir, 'data') }));
    const audits: ChartAionAuditEvent[] = [];
    const aion = serviceOf(setup, audits);
    expect(aion.status(ADMIN).reason).toContain('kill switch');
    const conversation = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_DISABLED', status: 503 });
    expect(simulator.requests).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });
});

describe('gmj-aion — isolamento por utilizador e operadora', () => {
  it('allowlist: só o administrador autorizado usa o módulo; os restantes não chegam ao adaptador', async () => {
    const { aion, simulator } = await lab([{ status: 'final_draft', text: 'Pronto' }]);
    expect(aion.status(ADMIN)).toMatchObject({ enabled: true, provider: 'gmj-aion', model: 'gmj-aion' });
    expect(aion.status(VIEWER)).toMatchObject({ enabled: false, provider: 'disabled', model: null });
    await expect(aion.createConversation(VIEWER)).rejects.toMatchObject({ code: 'AION_CHARTS_FORBIDDEN', status: 403 });
    await expect(aion.createConversation({ id: 'u-sem-username', role: 'ADMIN' })).rejects.toMatchObject({ code: 'AION_CHARTS_FORBIDDEN', status: 403 });
    expect(simulator.requests).toHaveLength(0);
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' });
    expect(simulator.requests).toHaveLength(1);
  });

  it('o envelope leva a operadora autenticada e um identificador opaco por utilizador, sem dados internos', async () => {
    const { simulator, aion } = await lab([{ status: 'final_draft', text: 'Pronto A' }, { status: 'final_draft', text: 'Pronto B' }]);
    const first = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, first.id, { text: 'Pedido do primeiro administrador' });
    const OTHER = { id: 'u-admin-2', role: 'ADMIN', username: 'admin' };
    const second = await aion.createConversation(OTHER);
    await aion.sendMessage(OTHER, second.id, { text: 'Pedido do segundo administrador' });

    const [envA, envB] = simulator.requests.map((item) => item.envelope!);
    expect(envA!.operator).toBe('IMPLANTAR');
    expect(envB!.operator).toBe('IMPLANTAR');
    expect(envA!.conversationId).toBe(first.id);
    expect(envB!.conversationId).toBe(second.id);
    expect(envA!.userSubject).not.toBe(envB!.userSubject);
    expect(envA!.userSubject).toMatch(/^nv-[0-9a-f]{32}$/);
    for (const env of [envA!, envB!]) {
      const raw = JSON.stringify(env);
      expect(raw).not.toContain('u-admin');
      expect(raw).not.toContain('u-admin-2');
      expect(raw).not.toMatch(/"username"|"userId"|"email"|"password"/);
    }
  });

  it('operadora diferente usa envelope próprio e conversas isoladas', async () => {
    const { simulator, aion, audits } = await lab([{ status: 'final_draft', text: 'Pronto VNT' }], { operator: 'VNT' });
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria no VNT' });
    expect(simulator.requests[0]!.envelope!.operator).toBe('VNT');
    expect(simulator.requests[0]!.envelope!.userSubject).toBe(aionUserSubject('VNT', ADMIN.id));
    expect(audits.at(-1)!.operator).toBe('VNT');
    expect(simulator.requests[0]!.envelope!.operator).not.toBe('IMPLANTAR');
  });
});

describe('gmj-aion — configuração (gates de setup)', () => {
  const base = (patch: Partial<ChartAionSetupConfig>): ChartAionSetupConfig => ({
    DEMO_MODE: true,
    AION_CHARTS_PROVIDER: 'gmj-aion',
    AION_CHARTS_ALLOW_PAID_AI: false,
    AION_CHARTS_GMJ_AION_URL: 'http://127.0.0.1:8642',
    AION_CHARTS_GMJ_AION_KEY_FILE: '/etc/netvision/aion-charts/app.key',
    AION_CHARTS_DATA_DIR: '/var/lib/netvision/aion-charts',
    AION_CHARTS_ALLOWED_USERS: ['admin'],
    ...patch,
  });
  const setupOfNoRead = () => {
    const setup = createChartAionSetup(base({}), { readKey: async () => KEY });
    if (setup.governor) governors.push(setup.governor);
    return setup;
  };

  it('configuração de laboratório válida (loopback + DEMO_MODE): provedor gmj-aion não pago, sem fallback', () => {
    const setup = setupOfNoRead();
    expect(setup).toMatchObject({ providerName: 'gmj-aion', disabledReason: null, allowedUsers: ['admin'] });
    expect(setup.provider).toMatchObject({ name: 'gmj-aion', model: 'gmj-aion', paid: false });
    expect(setup.governor).not.toBeNull();
  });

  it('em produção só aceita o túnel WireGuard (10.253.100.1)', () => {
    const loopback = setupOf(base({ DEMO_MODE: false, AION_CHARTS_GMJ_AION_URL: 'http://127.0.0.1:8642' }));
    expect(loopback.provider).toBeNull();
    expect(loopback.disabledReason).toContain('túnel');
    const other = setupOf(base({ DEMO_MODE: false, AION_CHARTS_GMJ_AION_URL: 'http://189.12.112.206:8642' }));
    expect(other.provider).toBeNull();
    expect(other.disabledReason).toContain('túnel');
    const tunnel = setupOf(base({ DEMO_MODE: false, AION_CHARTS_GMJ_AION_URL: 'http://10.253.100.1:8642' }));
    expect(tunnel).toMatchObject({ providerName: 'gmj-aion', disabledReason: null });
    expect(tunnel.provider).not.toBeNull();
  });

  it('em laboratório recusa endereços que não sejam loopback', () => {
    const setup = setupOf(base({ AION_CHARTS_GMJ_AION_URL: 'http://10.0.0.5:8642' }));
    expect(setup.provider).toBeNull();
    expect(setup.disabledReason).toContain('loopback');
  });

  it('exige URL, lista de autorizados, credencial fora do repositório e diretório do piloto', () => {
    expect(setupOf(base({ AION_CHARTS_GMJ_AION_URL: undefined })).disabledReason).toContain('AION_CHARTS_GMJ_AION_URL');
    expect(setupOf(base({ AION_CHARTS_GMJ_AION_URL: 'ftp://127.0.0.1' })).disabledReason).toContain('http(s)');
    expect(setupOf(base({ AION_CHARTS_ALLOWED_USERS: [] })).disabledReason).toContain('AION_CHARTS_ALLOWED_USERS');
    expect(setupOf(base({ AION_CHARTS_GMJ_AION_KEY_FILE: undefined })).disabledReason).toContain('AION_CHARTS_GMJ_AION_KEY_FILE');
    expect(setupOf(base({ AION_CHARTS_GMJ_AION_KEY_FILE: join(tmpdir(), 'hermes', 'chave.key') })).disabledReason).toContain('Credencial do AION recusada');
    expect(setupOf(base({ AION_CHARTS_GMJ_AION_KEY_FILE: join(tmpdir(), '.env') })).disabledReason).toContain('Credencial do AION recusada');
    expect(setupOf(base({ AION_CHARTS_DATA_DIR: undefined })).disabledReason).toContain('AION_CHARTS_DATA_DIR');
  });

  it('não regista a credencial no envelope nem no estado do módulo', async () => {
    const simulator = track(await startGmjAionSimulator({ apiKey: KEY, steps: [{ status: 'final_draft', text: 'Pronto' }] }));
    const setup = setupOf(labConfig(simulator));
    const audits: ChartAionAuditEvent[] = [];
    const aion = serviceOf(setup, audits);
    const conversation = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conversation.id, { text: 'Cria' });
    expect(JSON.stringify(simulator.requests[0]!.envelope)).not.toContain(KEY);
    expect(JSON.stringify(audits)).not.toContain(KEY);
    expect(JSON.stringify(aion.status(ADMIN))).not.toContain(KEY);
  });
});

describe('simulador do protocolo /v1/aion/charts/turn', () => {
  const envelopeFor = (requestId: string, nonce: string): GmjAionEnvelope =>
    buildGmjAionEnvelope(
      {
        instructions: 'regras',
        items: [
          { type: 'assistant_text', text: 'Contexto anterior' },
          { type: 'user', text: 'Pedido anterior' },
          { type: 'user', text: 'Pedido atual' },
          { type: 'assistant', turn: { calls: [{ id: 'c-1', name: 'charts_get_draft', args: {} }], text: '', raw: [{ kind: 'gmj-aion', protocolVersion: '0.1.0', requestId: 'req-0', status: 'proposes_operations', calls: [{ id: 'c-1', name: 'charts_get_draft' }] }], inputTokens: 1, outputTokens: 1, costUsd: null } },
          { type: 'tool', callId: 'c-1', name: 'charts_get_draft', output: { ok: true, draft: null } },
        ],
        tools: [...CHART_AION_TOOL_SPECS],
        maxOutputTokens: 1000,
        signal: new AbortController().signal,
        context: { conversationId: 'conv-1', operator: 'IMPLANTAR', userId: 'u-admin', draftRevision: 3, draft: null, selections: {} },
      },
      { now: Date.now(), requestId, nonce },
    );

  const post = (simulator: GmjAionSimulator, body: string, headers: Record<string, string> = {}) =>
    fetch(`${simulator.url}${GMJ_AION_TURN_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'x-netvision-signature': signatureOf(KEY, body), ...headers },
      body,
    });

  it('envelope: histórico, resultado das ferramentas e digest do contrato', () => {
    const envelope = envelopeFor('req-1', 'nonce-1');
    expect(envelope.intent).toEqual({ text: 'Pedido atual', history: [{ role: 'assistant', text: 'Contexto anterior' }, { role: 'user', text: 'Pedido anterior' }] });
    expect(envelope.toolResults).toEqual([{ requestId: 'req-0', stepId: 'req-0', operationId: 'c-1', name: 'charts_get_draft', status: 'ok', output: { ok: true, draft: null } }]);
    expect(envelope.contractDigest).toBe(`sha256:${sha256Hex(canonicalJson([...CHART_AION_TOOL_SPECS]))}`);
    expect(envelope.expiresAt).toBe(new Date(Date.parse(envelope.expiresAt)).toISOString());
    expect(Date.parse(envelope.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('aceita, responde e é idempotente no reenvio exato; reenvio com corpo diferente é conflito', async () => {
    const simulator = track(await startGmjAionSimulator({ apiKey: KEY, steps: [{ status: 'final_draft', text: 'Pronto', draftDigest: 'auto' }] }));
    const body = JSON.stringify(envelopeFor('req-1', 'nonce-1'));
    const first = await post(simulator, body);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-hermes-replay')).toBeNull();
    const parsed = (await first.json()) as Record<string, unknown>;
    expect(parsed).toMatchObject({ protocolVersion: '0.1.0', requestId: 'req-1', conversationId: 'conv-1', draftRevision: 3, status: 'final_draft', draftDigest: `sha256:${sha256Hex(canonicalJson(null))}` });

    const replay = await post(simulator, body);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-hermes-replay')).toBe('1');
    expect(simulator.accepted()).toHaveLength(2);
    expect(simulator.requests[1]).toMatchObject({ replay: true, step: null });

    const mutated = JSON.stringify({ ...JSON.parse(body), draftRevision: 99 });
    const conflict = await post(simulator, mutated);
    expect(conflict.status).toBe(409);
  });

  it('recusa assinatura inválida (401), envelope inválido (400) e método/rota errados (404)', async () => {
    const simulator = track(await startGmjAionSimulator({ apiKey: KEY }));
    const body = JSON.stringify(envelopeFor('req-2', 'nonce-2'));
    const badSignature = await post(simulator, body, { 'x-netvision-signature': 'sha256=deadbeef' });
    expect(badSignature.status).toBe(401);
    const badKey = await post(simulator, body, { authorization: 'Bearer outra-chave-qualquer-0000000' });
    expect(badKey.status).toBe(401);
    const expired = await post(simulator, JSON.stringify({ ...JSON.parse(body), expiresAt: new Date(Date.now() - 60_000).toISOString() }));
    expect(expired.status).toBe(400);
    expect(((await expired.json()) as { detail: string }).detail).toBe('expiresAt');
    const wrongVersion = await post(simulator, JSON.stringify({ ...JSON.parse(body), protocolVersion: '9.9.9' }));
    expect(wrongVersion.status).toBe(400);
    const wrongPath = await fetch(`${simulator.url}/v1/chat/completions`, { method: 'POST', body: '{}' });
    expect(wrongPath.status).toBe(404);
    expect(simulator.accepted()).toHaveLength(0);
  });
});

describe('charts_preview_quality — coveragePercent em percentagem (0–100)', () => {
  function previewCtx(coverage: { percent: number } | null): ChartAionToolContext {
    const demo = new DemoChartSource(async () => HOSTS);
    const query = {
      catalog: async () => ({ metrics: [] }),
      validate: () => [],
      query: async () => ({
        results: [{ refId: 'A', metric: 'interface.traffic.rx_bps', status: 'OK', reason: null, points: [{ t: 1, v: 2 }], resolutionSeconds: 60, coverage }],
      }),
    } as unknown as ChartQueryService;
    const state: ChartAionWorkingDraft = { draft: emptyAionDraft(), version: 0, values: {}, labels: {}, operations: 0, previews: 0, warnings: [] };
    return { inventory: demo, query, state, now: () => Date.now() };
  }

  async function prepare(ctx: ChartAionToolContext) {
    const applied = await executeChartAionTool(
      'charts_apply_operations',
      {
        baseVersion: 0,
        operations: [
          { op: 'set_time', time: { from: 'now-7d', to: 'now' } },
          { op: 'set_variables', variables: [{ name: 'interface', label: 'Interface', multi: true }] },
          {
            op: 'add_panel',
            panel: {
              id: 'trafego',
              type: 'timeseries',
              title: 'Tráfego RX',
              gridPos: { x: 0, y: 0, w: 12, h: 8 },
              queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }],
            },
          },
        ],
      },
      ctx,
    );
    expect(applied.ok).toBe(true);
    const selected = await executeChartAionTool('charts_set_variable_values', { interface: ['if-up1'] }, ctx);
    expect(selected.ok).toBe(true);
  }

  it.each([
    [100, 100],
    [87.56, 87.6],
    [0, 0],
    [33.3, 33.3],
  ])('cobertura %s%% → coveragePercent %s (nunca em base points)', async (percent, expected) => {
    const ctx = previewCtx({ percent });
    await prepare(ctx);
    const preview = await executeChartAionTool('charts_preview_quality', { panelId: 'trafego' }, ctx);
    expect(preview.ok).toBe(true);
    const series = preview.output.series as Array<{ coveragePercent: number | null }>;
    expect(series).toHaveLength(1);
    expect(series[0]!.coveragePercent).toBe(expected);
    expect(series[0]!.coveragePercent!).toBeLessThanOrEqual(100);
  });

  it('sem cobertura (NO_DATA) → coveragePercent null', async () => {
    const ctx = previewCtx(null);
    await prepare(ctx);
    const preview = await executeChartAionTool('charts_preview_quality', { panelId: 'trafego' }, ctx);
    expect(preview.ok).toBe(true);
    expect((preview.output.series as Array<{ coveragePercent: number | null }>)[0]!.coveragePercent).toBeNull();
  });
});

describe('constantes do protocolo', () => {
  it('versão 0.1.0 e rota /v1/aion/charts/turn fixas', () => {
    expect(GMJ_AION_PROTOCOL_VERSION).toBe('0.1.0');
    expect(GMJ_AION_TURN_PATH).toBe('/v1/aion/charts/turn');
  });
});
