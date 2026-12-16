/**
 * G04-B — homologação cruzada: provider REAL do NetVision (0.2.0: Bearer e HMAC separados, turnId estável entre
 * voltas, limits efetivos) × worker de laboratório do HERMES (G04-A, wire 0.1.0, inalterado) através de uma PONTE
 * DE LABORATÓRIO (`hermes-lab/v02-bridge.mjs`) em loopback. Modelo simulado; sem rede externa, sem custo.
 *
 * O worker e a ponte vivem fora do repositório (pasta `hermes-lab/` do laboratório); o teste só corre quando os
 * artefactos do laboratório existem (`G04B_HERMES_LAB`, `G04B_CONTRACT_SNAPSHOT`, `G04B_SKILL`, `G04B_HERMES_DEPS`).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { createChartAionSetup } from './chart-aion-setup';
import { ChartAionService, type ChartAionAuditEvent } from './infrastructure/chart-aion/chart-aion-service';
import type { GmjAionHmacKey } from './infrastructure/chart-aion/gmj-aion-provider';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const LAB_DIR = process.env.G04B_HERMES_LAB ?? resolve(__dirname, '../../../..', 'hermes-lab');
const SNAPSHOT = process.env.G04B_CONTRACT_SNAPSHOT ?? resolve(__dirname, '../../../../..', '_g04b', 'contract-v0.1.0', 'gmj-aion-netvision-contract-v0.1.0');
const SKILL = process.env.G04B_SKILL ?? resolve(__dirname, '../../../../..', '_g04b', 'SKILL.md');
const DEPS = process.env.G04B_HERMES_DEPS ?? resolve(__dirname, '../../../../..', '_g04b', 'hermes-deps', 'node_modules');
const AVAILABLE =
  existsSync(join(LAB_DIR, 'server.mjs')) &&
  existsSync(join(LAB_DIR, 'v02-bridge.mjs')) &&
  existsSync(join(SNAPSHOT, 'fixtures', 'allowed-tool-schemas.json')) &&
  existsSync(SKILL) &&
  existsSync(join(DEPS, 'ajv'));

const WORKER_KEY = 'nv_aion_chave_ficticia_de_teste_0001';
const BEARER = 'nv_aion_app_chave_de_teste_0123456789';
const BEARER_OLD = 'nv_aion_app_chave_anterior_de_teste_012345';
const HMAC: GmjAionHmacKey = { keyId: 'nv-hmac-1', secret: 'nv_hmac_segredo_de_teste_0123456789abcdef' };
const HMAC_OLD: GmjAionHmacKey = { keyId: 'nv-hmac-0', secret: 'nv_hmac_segredo_anterior_de_teste_0123456789' };
const ADMIN = { id: 'u-admin', role: 'ADMIN', username: 'admin' };
const ADMIN2 = { id: 'u-admin2', role: 'ADMIN', username: 'admin2' };
const HOSTS: HostRecord[] = [
  makeHost({
    id: 'dev-agg',
    hostname: 'AGG-CENTRO-01',
    site: 'Centro',
    interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })],
  }),
];

type StartServer = (config: Record<string, unknown>) => Promise<{ url: string; worker: { stop: () => void; resume: () => void; stats: () => Record<string, unknown> }; close: () => Promise<void> }>;
type StartBridge = (config: Record<string, unknown>) => Promise<{ url: string; close: () => Promise<void> }>;
let startServer: StartServer;
let startBridge: StartBridge;

beforeAll(async () => {
  process.env.G03_SNAPSHOT = SNAPSHOT;
  process.env.G03_SKILL = SKILL;
  process.env.G03_DEPS = DEPS;
  const server = (await import(pathToFileURL(join(LAB_DIR, 'server.mjs')).href)) as { startServer: StartServer };
  const bridge = (await import(pathToFileURL(join(LAB_DIR, 'v02-bridge.mjs')).href)) as { startBridge: StartBridge };
  startServer = server.startServer;
  startBridge = bridge.startBridge;
});

const dirs: string[] = [];
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    try {
      await close();
    } catch {
      /* teardown */
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'g04b-cross-'));
  dirs.push(dir);
  return dir;
};

const CALLS = [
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
          panel: { id: 'trafego', type: 'timeseries', title: 'Tráfego RX', gridPos: { x: 0, y: 0, w: 12, h: 8 }, queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }] },
        },
      ],
    },
  },
  { operationId: 'op-2', name: 'charts_set_variable_values', arguments: { interface: ['if-up1'] } },
];

interface LabOptions {
  serverKey?: string;
  workerTimeoutMs?: number;
  bridgeBearers?: string[];
  bridgeHmacs?: GmjAionHmacKey[];
  providerBearer?: string;
  providerHmac?: GmjAionHmacKey;
}

async function lab(model: (input: any, signal?: AbortSignal) => Promise<any>, opts: LabOptions = {}) {
  const dir = tmp();
  const calls: any[] = [];
  const worker = await startServer({
    source: SNAPSHOT,
    skillPath: SKILL,
    dbPath: join(dir, 'turns.sqlite'),
    operator: 'IMPLANTAR',
    key: WORKER_KEY,
    timeoutMs: opts.workerTimeoutMs ?? 30000,
    simulate: async (input: any, signal?: AbortSignal) => {
      calls.push(input);
      return model(input, signal);
    },
  });
  closers.push(() => worker.close());
  const seen: Array<{ envelope: any; headers: Record<string, unknown> }> = [];
  const bridge = await startBridge({
    workerUrl: worker.url,
    workerKey: WORKER_KEY,
    bearers: opts.bridgeBearers ?? [BEARER],
    hmacKeys: opts.bridgeHmacs ?? [HMAC],
    onRequest: (request: { envelope: any; headers: Record<string, unknown> }) => seen.push(request),
  });
  closers.push(() => bridge.close());
  const setup = createChartAionSetup(
    {
      DEMO_MODE: true,
      AION_CHARTS_PROVIDER: 'gmj-aion',
      AION_CHARTS_ALLOW_PAID_AI: false,
      AION_CHARTS_GMJ_AION_URL: bridge.url,
      AION_CHARTS_GMJ_AION_KEY_FILE: join(dir, 'app.key'),
      AION_CHARTS_GMJ_AION_HMAC_KEY_FILE: join(dir, 'hmac.key'),
      AION_CHARTS_DATA_DIR: join(dir, 'data'),
      AION_CHARTS_ALLOWED_USERS: ['admin', 'admin2'],
    },
    { readKey: async () => opts.providerBearer ?? BEARER, readHmacKey: async () => opts.providerHmac ?? HMAC },
  );
  if (setup.governor) closers.push(() => setup.governor!.close());
  if (!setup.provider) throw new Error(setup.disabledReason ?? 'sem provider');
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  const audits: ChartAionAuditEvent[] = [];
  const aion = new ChartAionService({
    provider: setup.provider,
    providerName: setup.providerName,
    inventory: demo,
    query,
    operator: 'IMPLANTAR',
    guard: setup.governor,
    allowedUsers: setup.allowedUsers,
    limits: { messagesPerMinute: 50 },
    audit: (event: ChartAionAuditEvent) => audits.push(event),
  });
  return { worker, bridge, setup, aion, audits, calls, seen };
}

const scripted = async (input: any) =>
  input.toolResults.length === 0
    ? { status: 'proposes_operations', text: 'Vou criar o painel.', calls: CALLS, usage: { inputTokens: 120, outputTokens: 40 }, model: 'modelo-simulado' }
    : { status: 'final_draft', text: 'Dashboard pronto: 1 painel.', usage: { inputTokens: 120, outputTokens: 40 }, model: 'modelo-simulado' };

describe.runIf(AVAILABLE)('G04-B — provider NetVision 0.2.0 × worker HERMES (ponte de laboratório) × modelo simulado', () => {
  it('ciclo completo: proposta → executor local → toolResults → final_draft com draftDigest; turnId estável nas duas voltas', async () => {
    const { aion, audits, calls, seen, worker } = await lab(scripted);
    const conv = await aion.createConversation(ADMIN);
    const result = await aion.sendMessage(ADMIN, conv.id, { text: 'Cria um dashboard do tráfego da interface UPLINK-PRIMARY do AGG-CENTRO-01' });
    expect(result.conversation.messages.at(-1)!.text).toBe('Dashboard pronto: 1 painel.');
    expect(result.conversation.draft).toMatchObject({ title: 'Tráfego agregado', panels: [{ id: 'trafego' }] });
    expect(result.conversation.draftVersion).toBe(1);
    expect(result.conversation.values.interface).toEqual(['if-up1']);
    expect(result.usage).toMatchObject({ rounds: 2, toolCalls: 2, inputTokens: 240, outputTokens: 80 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'OK', provider: 'gmj-aion', draftVersionAfter: 1 });
    expect(audits.at(-1)!.tools).toEqual([
      { name: 'charts_apply_operations', ok: true },
      { name: 'charts_set_variable_values', ok: true },
    ]);
    expect(calls[1].toolResults.map((item: any) => [item.name, item.status])).toEqual([
      ['charts_apply_operations', 'ok'],
      ['charts_set_variable_values', 'ok'],
    ]);
    expect(calls[1].draftRevision).toBe(1);
    for (const call of calls) {
      expect(Object.keys(call)).not.toContain('guardrails');
      expect(Object.keys(call)).not.toContain('userSubject');
      expect(call.skill).toMatchObject({ name: 'netvision-graficos', version: '0.1.0' });
    }
    // Envelopes 0.2.0 vistos pela ponte: turnId estável, round ordinal, credenciais separadas.
    expect(seen).toHaveLength(2);
    expect(seen[0]!.envelope).toMatchObject({ protocolVersion: '0.2.0', round: 1 });
    expect(seen[1]!.envelope).toMatchObject({ protocolVersion: '0.2.0', round: 2, turnId: seen[0]!.envelope.turnId });
    expect(seen[1]!.envelope.requestId).not.toBe(seen[0]!.envelope.requestId);
    expect(seen[1]!.envelope.limits).toMatchObject({ profile: 'F3c', maxPanels: 64, maxOperationsPerMessage: 76, remainingRounds: 15, remainingToolCalls: 62 });
    expect(seen[0]!.headers['x-netvision-key-id']).toBe(HMAC.keyId);
    expect(worker.worker.stats()).toMatchObject({ rounds: 2, active: 0 });
  });

  it('HMAC divergente: a ponte recusa (401) → PROVIDER_BLOCKED + kill switch persistente e o modelo nunca é chamado', async () => {
    const { aion, audits, calls, setup } = await lab(scripted, { providerHmac: { keyId: HMAC.keyId, secret: 'outro_segredo_hmac_de_teste_0123456789abcd' } });
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED', status: 503 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_BLOCKED');
    expect(setup.governor!.blockedReason()).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('Bearer divergente: a ponte recusa (401) → PROVIDER_BLOCKED, sem inferência', async () => {
    const { aion, audits, calls, setup } = await lab(scripted, { providerBearer: 'nv_aion_token_de_outro_servico_00000000' });
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_BLOCKED', status: 503 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_BLOCKED');
    expect(setup.governor!.blockedReason()).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('rotação independente: Bearer anterior aceite durante a transição e HMAC anterior aceite; a troca de um não invalida o outro', async () => {
    const { aion, calls } = await lab(scripted, { bridgeBearers: [BEARER, BEARER_OLD], bridgeHmacs: [HMAC, HMAC_OLD] });
    const conv = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conv.id, { text: 'Cria A' });
    expect(calls).toHaveLength(2);
  });

  it('rotação: provedor com Bearer anterior e HMAC novo continua aceite (credenciais independentes)', async () => {
    const { aion, calls } = await lab(scripted, { bridgeBearers: [BEARER, BEARER_OLD], bridgeHmacs: [HMAC], providerBearer: BEARER_OLD, providerHmac: HMAC });
    const conv = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conv.id, { text: 'Cria B' });
    expect(calls).toHaveLength(2);
  });

  it('rotação: provedor com HMAC anterior (keyId antigo) e Bearer novo é aceite', async () => {
    const { aion, calls } = await lab(scripted, { bridgeBearers: [BEARER], bridgeHmacs: [HMAC, HMAC_OLD], providerBearer: BEARER, providerHmac: HMAC_OLD });
    const conv = await aion.createConversation(ADMIN);
    await aion.sendMessage(ADMIN, conv.id, { text: 'Cria C' });
    expect(calls).toHaveLength(2);
  });

  it('ferramenta fora da allowlist proposta pelo modelo: nada executa no NetVision (502)', async () => {
    const { aion, audits, calls } = await lab(async () => ({ status: 'proposes_operations', calls: [{ name: 'terminal', arguments: { cmd: 'id' } }] }));
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'PROVIDER_ERROR', tools: [] });
    expect(calls).toHaveLength(1);
  });

  it('modelo sem resposta no limite do worker: worker devolve cancelled → ponte repõe eco → AION_CHARTS_TIMEOUT (504)', async () => {
    const { aion, audits, setup } = await lab(() => new Promise(() => {}), { workerTimeoutMs: 150 });
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_TIMEOUT', status: 504 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'TIMEOUT' });
    expect(setup.governor!.blockedReason()).toBeFalsy();
  });

  it('pausa administrativa do worker (503 worker_paused): PROVIDER_FAILED (502), sem bloqueio persistente', async () => {
    const { aion, audits, worker, calls, setup } = await lab(scripted);
    worker.worker.stop();
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)).toMatchObject({ outcome: 'PROVIDER_ERROR', tools: [] });
    expect(calls).toHaveLength(0);
    expect(setup.governor!.blockedReason()).toBeFalsy();
  });

  it('resposta inválida do modelo (texto solto): erro controlado MODEL_FORMAT → 502', async () => {
    const { aion, audits, setup } = await lab(async () => 'texto solto');
    const conv = await aion.createConversation(ADMIN);
    await expect(aion.sendMessage(ADMIN, conv.id, { text: 'Cria' })).rejects.toMatchObject({ code: 'AION_CHARTS_PROVIDER_FAILED', status: 502 });
    expect(audits.at(-1)!.outcome).toBe('PROVIDER_ERROR');
    expect(setup.governor!.blockedReason()).toBeFalsy();
  });

  it('users concorrentes ficam isolados; o NetVision recusa a 2.ª mensagem simultânea do mesmo utilizador', async () => {
    const { aion, worker } = await lab(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return scripted(input);
    });
    const [c1, c2, c3] = await Promise.all([aion.createConversation(ADMIN), aion.createConversation(ADMIN2), aion.createConversation(ADMIN)]);
    const first = aion.sendMessage(ADMIN, c1.id, { text: 'Cria A' });
    await expect(aion.sendMessage(ADMIN, c3.id, { text: 'Cria C' })).rejects.toThrow(/processamento/);
    const [r1, r2] = await Promise.all([first, aion.sendMessage(ADMIN2, c2.id, { text: 'Cria B' })]);
    expect(r1.conversation.id).not.toBe(r2.conversation.id);
    expect(r1.conversation.draftVersion).toBe(1);
    expect(r2.conversation.draftVersion).toBe(1);
    expect(worker.worker.stats().rounds).toBe(4);
  });
});