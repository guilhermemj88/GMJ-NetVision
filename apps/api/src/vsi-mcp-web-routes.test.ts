import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthUser, VsiMcpWebExecution } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { approvalScope } from './infrastructure/mpls/vsi-mcp/contracts';
import { vsiMcpDeniedHosts, vsiMcpExecutorAllowed, type VsiMcpAccessProfile } from './infrastructure/mpls/vsi-mcp/access-profile';
import { fakeCollector, host } from './infrastructure/mpls/vsi-mcp/__fixtures__/harness';
import { VsiMcpLiveError } from './infrastructure/mpls/vsi-mcp/live-collector';
import * as S from './infrastructure/mpls/vsi-mcp/__fixtures__/synthetic';
import { VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import { VsiMcpWebExecutions } from './infrastructure/mpls/vsi-mcp/web-executions';
import { registerVsiMcpWebRoutes } from './vsi-mcp-web-routes';

const SVC_ID = 'cmsvcaccount000000000001';
const ENV = {
  VSI_MCP_ENABLED: 'true',
  VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_SERVICE_ACCOUNT_IDS: SVC_ID,
  VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_DENIED_HOST_IDS: 'h-f1a',
} as NodeJS.ProcessEnv;
const NOW = Date.parse('2026-11-23T20:00:00.000Z');
const ALL_OPS = ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'];

const profile = (hostId: string, over: Record<string, unknown> = {}) =>
  ({
    hostId,
    family: 'S6730_V200',
    validFrom: '2026-11-23T14:58:49.000Z',
    expiresAt: '2026-11-30T14:58:49.000Z',
    operations: ALL_OPS,
    ...over,
  }) as unknown as VsiMcpAccessProfile;

const user = (role: AuthUser['role'], username = role.toLowerCase()): AuthUser => ({ id: `id-${username}`, username, email: '', name: username, role }) as AuthUser;
const SVC: AuthUser = { id: SVC_ID, username: 'svc-mcp-vsi', email: '', name: 'svc', role: 'OPERATOR' };

const dirs: string[] = [];
const servers: FastifyInstance[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

interface Options {
  current?: AuthUser | null;
  profiles?: VsiMcpAccessProfile[];
  env?: NodeJS.ProcessEnv;
  service?: AuthUser | null;
  outputs?: Record<string, Record<string, string>>;
  engineOn?: boolean;
  vsis?: unknown[];
  family?: 'S6730_V200' | 'NE8000_V800';
  /** Coleta lenta: so conclui quando `release()` for chamado ou o sinal abortar (simula SSH em andamento). */
  slow?: boolean;
  /** Prazo duro da execucao (padrao 100 s). */
  hardDeadlineMs?: number;
  /** `getHost` lanca uma excecao com texto sensivel (nao pode chegar ao navegador). */
  hostLookupThrows?: boolean;
}

async function harness(opt: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vsi-web-'));
  dirs.push(dir);
  const env = opt.env ?? ENV;
  const approvals = new VsiDiagnosticApprovalStore(dir);
  const fake = fakeCollector(opt.outputs ?? {}, opt.family ?? 'S6730_V200');
  const sessions = fake.sessions;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const collector = opt.slow
    ? {
        ...fake.collector,
        collect: async (...args: Parameters<typeof fake.collector.collect>) => {
          const signal = args[2].signal;
          await new Promise<void>((resolve, reject) => {
            void gate.then(resolve);
            signal.addEventListener('abort', () => reject(new VsiMcpLiveError('ABORTED', 'Operacao abortada')), { once: true });
          });
          return fake.collector.collect(...args);
        },
      }
    : fake.collector;
  let executions: VsiMcpWebExecutions | null = null;
  const tools = new VsiMcpTools({
    hosts: {
      getHost: async (id) => {
        if (opt.hostLookupThrows) throw new Error('SEGREDO-DO-BANCO postgres://u:p@10.0.0.9/db');
        return id === 'h-a' || id === 'h-b' ? host(id, id === 'h-a' ? 'PE-A' : 'PE-B') : null;
      },
    },
    mpls: { listVsis: async () => (opt.vsis ?? []) as never },
    live: collector,
    consumeApproval: (approvalId, hostId, scope, operator) => void approvals.consume(approvalId, hostId, scope, Date.now(), operator.username),
    peekApproval: (approvalId, hostId, scope, operator) => void approvals.peek(approvalId, hostId, scope, Date.now(), operator.username),
    audit: (event) => executions?.recordCommand(event),
    executorAllowed: (operator) => vsiMcpExecutorAllowed(operator, env),
    hostDenied: (hostId) => vsiMcpDeniedHosts(env).has(hostId),
  });
  executions = opt.engineOn === false ? null : new VsiMcpWebExecutions(tools, opt.hardDeadlineMs === undefined ? {} : { hardDeadlineMs: opt.hardDeadlineMs });
  const app = Fastify();
  servers.push(app);
  registerVsiMcpWebRoutes(app, {
    executions,
    approvals,
    currentUser: async () => (opt.current === undefined ? user('ADMIN') : opt.current),
    resolveServiceAccount: async (username) => (opt.service === undefined ? (username === 'svc-mcp-vsi' ? SVC : null) : opt.service),
    env,
    readProfiles: async () => opt.profiles ?? [profile('h-a'), profile('h-f1a')],
    now: () => NOW,
  });
  await app.ready();
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { app, call, dir, approvals, sessions, release: () => release() };
}

async function waitFinished(call: Awaited<ReturnType<typeof harness>>['call'], id: string): Promise<VsiMcpWebExecution> {
  for (let i = 0; i < 200; i++) {
    const r = (await call('GET', `/api/vsi-mcp/web/executions/${id}`)).json() as VsiMcpWebExecution;
    if (r.state === 'FINISHED') return r;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('execucao nao terminou');
}

const adminApproval = (h: Awaited<ReturnType<typeof harness>>, hostId: string, vsiName?: string, createdBy = 'admin', ttl = 600) =>
  h.approvals.create({ hostId, vsiId: approvalScope(vsiName), createdBy, ttlSeconds: ttl, now: NOW });

const A_OUTPUTS = { 'h-a': { 'display version': S.NE_VERSION, 'display vsi name L2-PPPOE-3901 verbose': S.SCEN_A_VSI } };

describe('acesso: sessao, papel e conta de servico', () => {
  it.each([
    ['GET', '/api/vsi-mcp/web/status'],
    ['GET', '/api/vsi-mcp/web/hosts/h-a'],
    ['POST', '/api/vsi-mcp/web/approvals'],
    ['POST', '/api/vsi-mcp/web/executions'],
    ['GET', '/api/vsi-mcp/web/executions'],
  ] as const)('sem sessao => 401 em %s %s', async (method, url) => {
    const h = await harness({ current: null });
    expect((await h.call(method, url, {})).statusCode).toBe(401);
  });

  it('VIEWER => 403 em todas as rotas (nem o estado do recurso)', async () => {
    const h = await harness({ current: user('VIEWER') });
    for (const [m, u] of [['GET', '/api/vsi-mcp/web/status'], ['GET', '/api/vsi-mcp/web/hosts/h-a'], ['POST', '/api/vsi-mcp/web/executions'], ['GET', '/api/vsi-mcp/web/executions']] as const)
      expect((await h.call(m, u, {})).statusCode, u).toBe(403);
  });

  it('a propria conta de servico NUNCA usa estas rotas (defesa em profundidade alem do bloqueio central)', async () => {
    const h = await harness({ current: SVC });
    for (const [m, u] of [['GET', '/api/vsi-mcp/web/status'], ['POST', '/api/vsi-mcp/web/executions'], ['POST', '/api/vsi-mcp/web/approvals']] as const)
      expect((await h.call(m, u, {})).statusCode, u).toBe(403);
  });

  it('OPERATOR nao cria aprovacao; ADMIN cria', async () => {
    const op = await harness({ current: user('OPERATOR') });
    expect((await op.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X' })).statusCode).toBe(403);
    expect(readdirSync(op.dir)).toHaveLength(0);
  });
});

describe('status e capacidades do equipamento', () => {
  it('status: executor disponivel, somente hosts com perfil vigente fora da lista de excluidos, 8 ferramentas publicadas', async () => {
    const h = await harness();
    const s = (await h.call('GET', '/api/vsi-mcp/web/status')).json();
    expect(s.executor).toEqual({ engineEnabled: true, available: true, username: 'svc-mcp-vsi', reason: null });
    expect(s.authorizedHostIds).toEqual(['h-a']); // h-f1a tem perfil mas e HOST_DENIED
    expect(s.publishedTools).toHaveLength(8);
    expect(s.limits.approvalTtlSeconds).toEqual({ min: 30, default: 600, max: 900 });
    // nada de credencial no corpo
    expect(JSON.stringify(s)).not.toMatch(/password|token|secret|bearer|fingerprint/i);
  });

  it.each([
    ['sem conta cadastrada', { service: null }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['conta com papel ADMIN', { service: { ...SVC, role: 'ADMIN' as const } }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['conta com id diferente do vinculado ao guard', { service: { ...SVC, id: 'outro-id-qualquer-0001' } }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['nenhuma conta configurada', { env: { ...ENV, VSI_MCP_SERVICE_ACCOUNTS: '' } }, 'SERVICE_ACCOUNT_NOT_CONFIGURED'],
    ['duas contas configuradas (ambiguo)', { env: { ...ENV, VSI_MCP_SERVICE_ACCOUNTS: 'a,b' } }, 'SERVICE_ACCOUNT_NOT_CONFIGURED'],
    ['motor desabilitado', { env: { ...ENV, VSI_MCP_ENABLED: 'false' }, engineOn: false }, 'ENGINE_DISABLED'],
    ['politica incompleta (motor nao criado)', { engineOn: false }, 'POLICY_INCOMPLETE'],
  ] as const)('executor indisponivel: %s', async (_name, opt, reason) => {
    const h = await harness(opt as Options);
    const s = (await h.call('GET', '/api/vsi-mcp/web/status')).json();
    expect(s.executor.available).toBe(false);
    expect(s.executor.reason).toBe(reason);
  });

  it('host autorizado: 7 ferramentas da Web disponiveis; compare_vsi_endpoints fora da Web; sem endpoint/usuario/fingerprint', async () => {
    const h = await harness();
    const c = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).json();
    expect(c).toMatchObject({ hostId: 'h-a', status: 'AUTHORIZED', family: 'S6730_V200', expiresAt: '2026-11-30T14:58:49.000Z' });
    expect(c.operations).toHaveLength(10);
    const byName = Object.fromEntries(c.tools.map((t: { name: string }) => [t.name, t]));
    expect(Object.keys(byName)).toHaveLength(8);
    for (const n of ['list_vsi', 'get_vsi_details', 'get_vsi_ac_bindings', 'get_vsi_pseudowires', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi'])
      expect(byName[n], n).toMatchObject({ available: true, liveAvailable: true, unavailableReason: null });
    expect(byName.compare_vsi_endpoints).toMatchObject({ available: false, unavailableReason: 'NOT_OFFERED_BY_WEB' });
    expect(JSON.stringify(c)).not.toMatch(/"endpoint"|"username"|fingerprint|password/i);
  });

  it('host sem perfil => NO_PROFILE e nenhuma ferramenta disponivel (ex.: S6750 fora do piloto)', async () => {
    const h = await harness();
    const c = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-s6750')).json();
    expect(c.status).toBe('NO_PROFILE');
    expect(c.tools.every((t: { available: boolean }) => !t.available)).toBe(true);
    expect(c.tools[0].unavailableReason).toBe('HOST_NOT_AUTHORIZED');
  });

  it('F1A (excluida) => HOST_DENIED mesmo com perfil; perfil expirado ou ainda nao vigente => PROFILE_EXPIRED', async () => {
    const h = await harness({ profiles: [profile('h-f1a'), profile('h-old', { expiresAt: '2026-11-22T00:00:00.000Z' }), profile('h-future', { validFrom: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' })] });
    expect((await h.call('GET', '/api/vsi-mcp/web/hosts/h-f1a')).json().status).toBe('HOST_DENIED');
    expect((await h.call('GET', '/api/vsi-mcp/web/hosts/h-old')).json().status).toBe('PROFILE_EXPIRED');
    expect((await h.call('GET', '/api/vsi-mcp/web/hosts/h-future')).json().status).toBe('PROFILE_EXPIRED');
  });

  it('perfil sem VSI_MAC: mac_table e diagnose indisponiveis ao vivo; detalhes persistidos continuam disponiveis', async () => {
    const h = await harness({ profiles: [profile('h-a', { operations: ['VERSION', 'VSI_VERBOSE'] })] });
    const c = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).json();
    const t = Object.fromEntries(c.tools.map((x: { name: string }) => [x.name, x]));
    expect(t.get_vsi_mac_table).toMatchObject({ available: false, unavailableReason: 'OPERATION_NOT_IN_PROFILE' });
    expect(t.diagnose_vsi).toMatchObject({ available: false });
    expect(t.get_vsi_details).toMatchObject({ available: true, liveAvailable: true });
    expect(t.get_vsi_ac_bindings).toMatchObject({ available: true, liveAvailable: false, unavailableReason: 'OPERATION_NOT_IN_PROFILE' });
  });
});

describe('aprovacao ADMIN especifica (somente equipamento autorizado)', () => {
  it('cria aprovacao one-shot do host/VSI para equipamento autorizado', async () => {
    const h = await harness();
    const r = await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'L2-X', ttlSeconds: 60 });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ hostId: 'h-a', vsiId: approvalScope('L2-X'), createdBy: 'admin' });
    expect(readdirSync(h.dir).filter((f) => f.endsWith('.json'))).toHaveLength(1);
  });

  it.each([
    ['F1A excluida', 'h-f1a', 'HOST_DENIED'],
    ['S6750/qualquer host sem perfil', 'h-s6750', 'HOST_NOT_AUTHORIZED'],
  ])('%s: 403 %s e NENHUM arquivo de aprovacao e criado', async (_n, hostId, code) => {
    const h = await harness();
    const r = await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId, vsiName: 'L2-X' });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe(code);
    expect(readdirSync(h.dir)).toHaveLength(0);
  });

  it('corpo estrito: campo extra e VSI com metacaractere => 400', async () => {
    const h = await harness();
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X', command: 'reboot' })).statusCode).toBe(400);
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X; reboot' })).statusCode).toBe(400);
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', ttlSeconds: 5 })).statusCode).toBe(400);
  });
});

describe('execucao pela Web (motor MCP, sem SSH real)', () => {
  const live = { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'L2-PPPOE-3901', source: 'LIVE' };

  it('LIVE autorizada: 202 -> comandos auditados -> COMPLETED; executa como svc-mcp-vsi e registra o solicitante humano', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(started.statusCode).toBe(202);
    const done = await waitFinished(h.call, started.json().executionId);
    expect(done).toMatchObject({
      mechanism: 'MCP_DEDICADO', tool: 'get_vsi_details', source: 'LIVE', hostId: 'h-a', vsiName: 'L2-PPPOE-3901',
      requester: { username: 'admin', role: 'ADMIN' }, executor: { username: 'svc-mcp-vsi' }, approvalId: ap.approvalId,
      state: 'FINISHED', outcome: 'COMPLETED',
    });
    expect(done.commandsSent.map((c) => c.command)).toEqual(['display version', 'display vsi name L2-PPPOE-3901 verbose']);
    for (const c of done.commandsSent) expect(c.command).toMatch(/^display /);
    expect(done.result?.status).toBe('OK');
    expect(done.result?.evidence.every((e) => e.source === 'LIVE_SSH' && /^[0-9a-f]{64}$/.test(e.sha256 ?? ''))).toBe(true);
    expect(done.durationMs).not.toBeNull();
    expect(h.sessions).toHaveLength(1);
    // a aprovacao e one-shot: foi consumida
    expect(existsSync(join(h.dir, `${ap.approvalId}.consumed`))).toBe(true);
    // o corpo nunca carrega credencial
    expect(JSON.stringify(done)).not.toMatch(/password|bearer|secret/i);
  });

  it('aprovacao ausente => 423 APPROVAL_MISSING, nenhuma sessao SSH', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', live);
    expect(r.statusCode).toBe(423);
    expect(r.json().code).toBe('APPROVAL_MISSING');
    expect(h.sessions).toHaveLength(0);
  });

  it('aprovacao expirada, reutilizada, de outro host/VSI e criada pelo proprio executor => 423 especifico, sem SSH', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const expired = h.approvals.create({ hostId: 'h-a', vsiId: approvalScope('L2-PPPOE-3901'), createdBy: 'admin', ttlSeconds: 30, now: NOW - 3_600_000 });
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: expired.approvalId })).json().code).toBe('APPROVAL_EXPIRED');

    const used = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    h.approvals.consume(used.approvalId, 'h-a', approvalScope('L2-PPPOE-3901'));
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: used.approvalId })).json().code).toBe('APPROVAL_USED');

    const other = adminApproval(h, 'h-a', 'OUTRA-VSI');
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: other.approvalId })).json().code).toBe('APPROVAL_SCOPE');

    const own = adminApproval(h, 'h-a', 'L2-PPPOE-3901', 'svc-mcp-vsi');
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: own.approvalId })).json().code).toBe('APPROVAL_SELF');
    expect(h.sessions).toHaveLength(0);
  });

  it('a mesma aprovacao so serve uma vez (a 2a tentativa e recusada antes do job)', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const first = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    await waitFinished(h.call, first.json().executionId);
    const second = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(second.statusCode).toBe(423);
    expect(second.json().code).toBe('APPROVAL_USED');
  });

  it('F1A: HOST_DENIED (403) antes de qualquer aprovacao ou SSH; S6750/sem perfil: HOST_NOT_AUTHORIZED', async () => {
    const h = await harness();
    const f1a = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, hostId: 'h-f1a', approvalId: adminApproval(h, 'h-f1a', 'L2-PPPOE-3901').approvalId });
    expect(f1a.statusCode).toBe(403);
    expect(f1a.json().code).toBe('HOST_DENIED');
    const s6750 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, hostId: 'h-s6750', approvalId: adminApproval(h, 'h-s6750', 'L2-PPPOE-3901').approvalId });
    expect(s6750.statusCode).toBe(403);
    expect(s6750.json().code).toBe('HOST_NOT_AUTHORIZED');
    expect(h.sessions).toHaveLength(0);
  });

  it('conta de servico indisponivel => 503 EXECUTOR_UNAVAILABLE e nada executa', async () => {
    const h = await harness({ service: null, outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(r.statusCode).toBe(503);
    expect(r.json().code).toBe('EXECUTOR_UNAVAILABLE');
    expect(existsSync(join(h.dir, `${ap.approvalId}.consumed`))).toBe(false);
    expect(h.sessions).toHaveLength(0);
  });

  it('operacao fora do perfil (sem VSI_MAC) => 403 HOST_NOT_AUTHORIZED, aprovacao NAO consumida', async () => {
    const h = await harness({ profiles: [profile('h-a', { operations: ['VERSION', 'VSI_VERBOSE'] })] });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_mac_table', hostId: 'h-a', vsiName: 'L2-PPPOE-3901', approvalId: ap.approvalId });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('HOST_NOT_AUTHORIZED');
    expect(existsSync(join(h.dir, `${ap.approvalId}.consumed`))).toBe(false);
  });

  it('schema estrito: sem comando livre, sem homologation, ferramenta de escrita/compare inexistente na Web => 400', async () => {
    const h = await harness();
    for (const payload of [
      { ...live, command: 'reboot' },
      { ...live, homologation: true },
      { tool: 'compare_vsi_endpoints', hostId: 'h-a' },
      { tool: 'run_command', hostId: 'h-a' },
      { ...live, vsiName: 'X; reboot' },
      { tool: 'get_vsi_details', hostId: 'h-a' }, // sem vsiName
      { tool: 'diagnose_vsi', hostId: 'h-a', vsiName: 'X', source: 'PERSISTED' }, // so existe ao vivo
    ])
      expect((await h.call('POST', '/api/vsi-mcp/web/executions', payload)).statusCode, JSON.stringify(payload)).toBe(400);
  });

  it('PERSISTED nao abre SSH nem exige aprovacao; VSI inexistente => VSI_NOT_FOUND (nao e falha do equipamento)', async () => {
    const h = await harness();
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'NAO-EXISTE' });
    expect(r.statusCode).toBe(202);
    const done = await waitFinished(h.call, r.json().executionId);
    expect(done).toMatchObject({ source: 'PERSISTED', outcome: 'VSI_NOT_FOUND', approvalId: null, commandsSent: [] });
    expect(h.sessions).toHaveLength(0);
  });

  it('LIVE sem evidencia conclusiva: comandos foram enviados mas a saida nao e reconhecida => SSH_NO_CONCLUSIVE_EVIDENCE', async () => {
    const paginated = S.SCEN_A_VSI.trimEnd().replace(/<PE-A>$/, ''); // saida truncada: sem o prompt final
    const h = await harness({ outputs: { 'h-a': { 'display version': S.NE_VERSION, 'display vsi name L2-PPPOE-3901 verbose': paginated } } });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    const done = await waitFinished(h.call, r.json().executionId);
    expect(done.commandsSent.length).toBeGreaterThan(0);
    expect(done.outcome).toBe('SSH_NO_CONCLUSIVE_EVIDENCE');
    expect(done.message).not.toMatch(/falha confirmada/i);
  });

  it('um unico job por equipamento: 2a execucao no mesmo host => 409 BUSY', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const b = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r1 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: a.approvalId });
    const r2 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: b.approvalId });
    expect([r1.statusCode, r2.statusCode]).toEqual([202, 409]);
    expect(r2.json().code).toBe('BUSY');
    expect(existsSync(join(h.dir, `${b.approvalId}.consumed`))).toBe(false); // a recusada nao gasta a aprovacao
    h.release();
    await waitFinished(h.call, r1.json().executionId);
  });
});

describe('consulta, cancelamento e privacidade das execucoes', () => {
  it('execucao e visivel ao solicitante e ao ADMIN; outro OPERATOR recebe 404 (mesma resposta de inexistente)', async () => {
    const h = await harness({ current: user('OPERATOR', 'op1') });
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'NAO' })).json();
    expect((await h.call('GET', `/api/vsi-mcp/web/executions/${started.executionId}`)).statusCode).toBe(200);
    const list = (await h.call('GET', '/api/vsi-mcp/web/executions')).json();
    expect(list.executions).toHaveLength(1);
    expect(list.executions[0]).not.toHaveProperty('result');

    const other = await harness({ current: user('OPERATOR', 'op2') });
    expect((await other.call('GET', `/api/vsi-mcp/web/executions/${started.executionId}`)).statusCode).toBe(404);
    expect((await h.call('GET', '/api/vsi-mcp/web/executions/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await h.call('GET', '/api/vsi-mcp/web/executions/nao-e-uuid')).statusCode).toBe(404);
  });

  it('cancelamento de execucao em curso => CANCELLED (a sessao e abortada); cancelar execucao encerrada nao muda o resultado', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'L2-PPPOE-3901', source: 'LIVE', approvalId: ap.approvalId })).json();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const mid = (await h.call('GET', `/api/vsi-mcp/web/executions/${started.executionId}`)).json();
    expect(mid.state).toBe('RUNNING');
    const cancelled = await h.call('POST', `/api/vsi-mcp/web/executions/${started.executionId}/cancel`);
    expect(cancelled.statusCode).toBe(200);
    const done = await waitFinished(h.call, started.executionId);
    expect(done.outcome).toBe('CANCELLED');
    expect(done.message).toMatch(/cancelad/i);
    const again = (await h.call('POST', `/api/vsi-mcp/web/executions/${started.executionId}/cancel`)).json();
    expect(again.outcome).toBe(done.outcome);
  });
});

describe('prazo e erros inesperados', () => {
  it('estouro do prazo => TIMEOUT (a sessao e abortada e o equipamento e liberado para nova execucao)', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true, hardDeadlineMs: 60 });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'L2-PPPOE-3901', source: 'LIVE', approvalId: ap.approvalId });
    const done = await waitFinished(h.call, started.json().executionId);
    expect(done.outcome).toBe('TIMEOUT');
    expect(done.message).toMatch(/Tempo limite/);
    // sem job preso: o mesmo equipamento aceita outra execucao
    const again = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'NAO' });
    expect(again.statusCode).toBe(202);
  });

  it('excecao inesperada do motor => ERROR generico; nada do texto interno (segredo/URL) chega ao navegador', async () => {
    const h = await harness({ hostLookupThrows: true });
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'X' });
    const done = await waitFinished(h.call, started.json().executionId);
    expect(done.outcome).toBe('ERROR');
    expect(JSON.stringify(done)).not.toMatch(/SEGREDO|postgres:|10.0.0.9/);
  });
});

describe('motor desligado ou politica incompleta (falha fechada)', () => {
  it('status informa o motivo; aprovacao/execucao/consulta respondem 503 e nada e criado', async () => {
    const h = await harness({ engineOn: false });
    expect((await h.call('GET', '/api/vsi-mcp/web/status')).json().executor.engineEnabled).toBe(false);
    for (const [m, u] of [['POST', '/api/vsi-mcp/web/approvals'], ['POST', '/api/vsi-mcp/web/executions'], ['GET', '/api/vsi-mcp/web/executions']] as const)
      expect((await h.call(m, u, {})).statusCode, u).toBe(503);
    expect(readdirSync(h.dir)).toHaveLength(0);
  });
});
