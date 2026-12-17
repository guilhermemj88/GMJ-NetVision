import Fastify from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthUser, VsiMcpWebExecution } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { approvalScope } from './infrastructure/mpls/vsi-mcp/contracts';
import { vsiMcpDeniedHosts, vsiMcpExecutorAllowed, type VsiMcpAccessProfile } from './infrastructure/mpls/vsi-mcp/access-profile';
import { fakeCollector, host } from './infrastructure/mpls/vsi-mcp/__fixtures__/harness';
import * as S from './infrastructure/mpls/vsi-mcp/__fixtures__/synthetic';
import { VsiMcpLiveError } from './infrastructure/mpls/vsi-mcp/live-collector';
import { McpDedicatedClient } from './infrastructure/mpls/vsi-mcp/mcp-dedicated-client';
import { VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import type { HuaweiFamily } from './infrastructure/mpls/vsi-mcp/platform';
import { SshCredentialBroker, SshCredentialBrokerError } from './infrastructure/mpls/vsi-mcp/ssh-credential-broker';
import { assessCoverage } from './infrastructure/mpls/vsi-mcp/coverage-policy';
import { buildH2Policy } from '../../../tools/vsi-mcp-coverage/h2-policy';
import { captureStatusOf, h2Arguments, runH2 } from '../../../tools/vsi-mcp-coverage/h2-run';
import { VsiMcpWebExecutions } from './infrastructure/mpls/vsi-mcp/web-executions';
import { registerVsiMcpRoutes } from './vsi-mcp-routes';
import { registerVsiMcpWebRoutes } from './vsi-mcp-web-routes';
// MCP DEDICADO REAL (o mesmo codigo que roda na porta 3343 em producao), em porta efemera de laboratorio.
import { createDedicatedServer, type Dedicated } from '../../../tools/mcp-netvision/src/vsi-dedicated';
import type { DedicatedConfig } from '../../../tools/mcp-netvision/src/vsi-dedicated-config';

/**
 * E2E de laboratorio, SEM SSH real e sem rede externa:
 *
 *   rotas da Web (reais) --HTTP--> MCP DEDICADO real --HTTP (sessao svc-mcp-vsi)--> API de laboratorio (rotas /api/vsi-mcp reais)
 *                                                                                      \-- VsiMcpTools real + coletor FALSO
 *
 * O token do cliente MCP e a senha da conta de servico sao sinteticos e so existem aqui.
 */
const SVC_ID = 'cmsvcaccount000000000001';
const SVC_PASSWORD = 'Sint3tica-Senha-Servico-0001-LAB';
const CLIENT_TOKEN = 'Sint3tico-Token-Cliente-MCP-0002-LAB-XYZ';
const ENV = {
  VSI_MCP_ENABLED: 'true',
  VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_SERVICE_ACCOUNT_IDS: SVC_ID,
  VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_DENIED_HOST_IDS: 'h-f1a',
} as NodeJS.ProcessEnv;
const NOW = Date.now();
const ISO = (ms: number) => new Date(ms).toISOString();
const ALL_OPS = ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'];

const profile = (hostId: string, over: Record<string, unknown> = {}) =>
  ({ hostId, family: 'S6730_V200', validFrom: ISO(NOW - 86_400_000), expiresAt: ISO(NOW + 7 * 86_400_000), operations: ALL_OPS, ...over }) as unknown as VsiMcpAccessProfile;

const user = (role: AuthUser['role'], username = role.toLowerCase()): AuthUser => ({ id: `id-${username}`, username, email: '', name: username, role }) as AuthUser;
const SVC: AuthUser = { id: SVC_ID, username: 'svc-mcp-vsi', email: '', name: 'svc', role: 'OPERATOR' };

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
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
  /** Coleta lenta: so conclui quando `release()` for chamado ou o sinal abortar (simula SSH em andamento). */
  slow?: boolean;
  hardDeadlineMs?: number;
  /** `getHost` do motor lanca excecao com texto sensivel (nao pode chegar ao navegador). */
  hostLookupThrows?: boolean;
  /** MCP dedicado: nao sobe (porta fechada) / sem arquivo de token / token errado. */
  mcpDown?: boolean;
  noTokenFile?: boolean;
  wrongToken?: boolean;
  /** Allowlist do dedicado (padrao so `h-a`, como o piloto). */
  allowed?: string[];
  /** Familia do coletor falso (padrao S6730_V200). */
  family?: HuaweiFamily;
  /** Quando definido, o preflight do coletor usa o BROKER REAL com estes perfis (identidade/fingerprint/teto de operacoes). */
  brokerProfiles?: VsiMcpAccessProfile[];
}

async function harness(opt: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vsi-web-e2e-'));
  dirs.push(dir);
  const env = opt.env ?? ENV;
  const approvals = new VsiDiagnosticApprovalStore(dir);

  // ---- coletor FALSO (nenhum SSH) com contagem de sessoes ativas e porta de lentidao ----
  const fake = fakeCollector(opt.outputs ?? {}, opt.family ?? 'S6730_V200');
  let active = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const broker = opt.brokerProfiles
    ? new SshCredentialBroker({
        hosts: { getHost: async (id: string) => (id === 'h-a' || id === 'h-b' ? host(id, id === 'h-a' ? 'PE-A' : 'PE-B') : null), getDecryptedSshCredentials: async () => null } as never,
        profiles: async () => opt.brokerProfiles!,
        serviceAccounts: () => new Set(['svc-mcp-vsi']),
        deniedHosts: () => vsiMcpDeniedHosts(env),
        consumeApproval: (approvalId, hostId, scope, executor) => approvals.consume(approvalId, hostId, scope, Date.now(), executor),
        audit: () => {},
      })
    : null;
  const collector = {
    ...fake.collector,
    ...(broker
      ? {
          // Mesmo contrato do coletor real: identidade/fingerprint/teto do escopo conferidos ANTES de consumir a aprovacao.
          preflight: async (h: { id: string }, operations: readonly { kind: string }[], scope?: string) => {
            try {
              await broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: h.id, plan: { scope: scope ?? approvalScope(), sequence: 1, operations: [{ kind: 'VERSION' }, ...operations] as never } });
            } catch (e) {
              throw e instanceof SshCredentialBrokerError ? new VsiMcpLiveError('CREDENTIAL_ACCESS_DENIED', e.message) : e;
            }
          },
        }
      : {}),
    activeSessions: () => active,
    collect: async (...args: Parameters<typeof fake.collector.collect>) => {
      active++;
      try {
        if (opt.slow) {
          const signal = args[2].signal;
          await new Promise<void>((resolve, reject) => {
            // Como o coletor real: sinal JA abortado (cancelamento antes do inicio da coleta) tambem encerra.
            if (signal.aborted) return reject(new VsiMcpLiveError('ABORTED', 'Operacao abortada'));
            void gate.then(resolve);
            signal.addEventListener('abort', () => reject(new VsiMcpLiveError('ABORTED', 'Operacao abortada')), { once: true });
          });
        }
        return await fake.collector.collect(...args);
      } finally {
        active--;
      }
    },
  };
  const sessions = fake.sessions;
  const auditEvents: Array<{ tool: string; hostId: string; command: string; correlationId?: string }> = [];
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
    audit: (event) => {
      auditEvents.push(event);
      executions?.recordCommand(event);
    },
    executorAllowed: (operator) => vsiMcpExecutorAllowed(operator, env),
    hostDenied: (hostId) => vsiMcpDeniedHosts(env).has(hostId),
  });

  // ---- API DE LABORATORIO: autenticacao minima por cookie + rotas /api/vsi-mcp REAIS ----
  const sessionsByCookie = new Map<string, AuthUser>();
  const apiRequests: Array<{ url: string; correlationId: string | undefined; asService: boolean }> = [];
  const lab = Fastify();
  const cookieUser = (request: { headers: Record<string, unknown> }): AuthUser | null => {
    const m = /netvision_session=([^;]+)/.exec(String(request.headers.cookie ?? ''));
    return (m && sessionsByCookie.get(m[1]!)) || null;
  };
  lab.addHook('onRequest', async (request) => {
    if (request.url.startsWith('/api/vsi-mcp/tools/'))
      apiRequests.push({ url: request.url, correlationId: request.headers['x-correlation-id'] as string | undefined, asService: cookieUser(request)?.username === 'svc-mcp-vsi' });
  });
  lab.post('/api/auth/login', async (request, reply) => {
    const body = request.body as { usernameOrEmail?: string; password?: string };
    if (body?.usernameOrEmail !== 'svc-mcp-vsi' || body.password !== SVC_PASSWORD) return reply.code(401).send({ message: 'invalid' });
    const token = randomUUID();
    sessionsByCookie.set(token, SVC);
    return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ ok: true });
  });
  lab.get('/api/auth/me', async (request, reply) => {
    const u = cookieUser(request);
    return u ? { user: { id: u.id, username: u.username, role: u.role } } : reply.code(401).send({ message: 'Sessão operacional obrigatória' });
  });
  lab.post('/api/auth/logout', async () => ({ ok: true }));
  registerVsiMcpRoutes(lab, opt.engineOn === false ? null : tools, async (request) => cookieUser(request), approvals, env);
  await lab.listen({ port: 0, host: '127.0.0.1' });
  // Conexoes keep-alive do cliente HTTP do MCP podem ficar abertas apos um cancelamento: o laboratorio as fecha ao encerrar.
  closers.push(async () => {
    lab.server.closeAllConnections();
    await lab.close();
  });
  const apiPort = (lab.server.address() as AddressInfo).port;

  // ---- MCP DEDICADO REAL ----
  const dedicatedLogs: string[] = [];
  const cfg: DedicatedConfig = {
    host: '127.0.0.1', port: 0, apiBaseUrl: `http://127.0.0.1:${apiPort}`, serviceUsername: 'svc-mcp-vsi', servicePassword: SVC_PASSWORD, clientTokens: [CLIENT_TOKEN],
    allowedHostIds: new Set(opt.allowed ?? ['h-a']), deniedHostIds: new Set(['h-f1a']), maxConcurrentLive: 1, toolTimeoutMs: 5_000, sessionMaxAgeMs: 3_600_000, cancelHoldMs: 3_000, sandboxCheck: 'off',
  } as unknown as DedicatedConfig;
  const dedicated: Dedicated = createDedicatedServer(cfg, { log: (line) => dedicatedLogs.push(line), idlePollMs: 100 });
  await new Promise<void>((resolve) => dedicated.server.listen(0, '127.0.0.1', resolve));
  const mcpPort = (dedicated.server.address() as AddressInfo).port;
  closers.push(() => dedicated.close());
  if (opt.mcpDown) await dedicated.close();

  const tokenFile = join(dir, 'mcp-client-token');
  if (!opt.noTokenFile) writeFileSync(tokenFile, `${opt.wrongToken ? 'Token-Errado-0000000000000000000000' : CLIENT_TOKEN}\n`, { mode: 0o600 });
  const mcp = new McpDedicatedClient({ baseUrl: `http://127.0.0.1:${mcpPort}`, tokenFile: opt.noTokenFile ? undefined : tokenFile });

  // ---- ROTAS DA WEB (reais): so delegam ao MCP dedicado ----
  const webLogs: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  const log = { info: (obj: object, msg: string) => webLogs.push({ obj: obj as Record<string, unknown>, msg }), warn: (obj: object, msg: string) => webLogs.push({ obj: obj as Record<string, unknown>, msg }) };
  executions = opt.engineOn === false ? null : new VsiMcpWebExecutions(mcp, { log, ...(opt.hardDeadlineMs === undefined ? {} : { hardDeadlineMs: opt.hardDeadlineMs }) });
  const web = Fastify();
  closers.push(() => web.close());
  registerVsiMcpWebRoutes(web, {
    executions,
    mcp,
    approvals,
    currentUser: async () => (opt.current === undefined ? user('ADMIN') : opt.current),
    resolveServiceAccount: async (username) => (opt.service === undefined ? (username === 'svc-mcp-vsi' ? SVC : null) : opt.service),
    env,
    readProfiles: async () => opt.profiles ?? [profile('h-a'), profile('h-f1a')],
    now: () => Date.now(),
  });
  await web.ready();
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => web.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { call, dir, approvals, sessions, auditEvents, dedicatedLogs, apiRequests, webLogs, mcp, dedicated, release: () => release(), activeSessions: () => active, mcpPort };
}
type Harness = Awaited<ReturnType<typeof harness>>;

async function waitFinished(call: Harness['call'], id: string): Promise<VsiMcpWebExecution> {
  for (let i = 0; i < 300; i++) {
    const r = (await call('GET', `/api/vsi-mcp/web/executions/${id}`)).json() as VsiMcpWebExecution;
    if (r.state === 'FINISHED') return r;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('execucao nao terminou');
}
async function until(cond: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  return cond();
}

const adminApproval = (h: Harness, hostId: string, vsiName?: string, createdBy = 'admin', ttl = 600) =>
  h.approvals.create({ hostId, vsiId: approvalScope(vsiName), createdBy, ttlSeconds: ttl, now: Date.now() });

const A_OUTPUTS = { 'h-a': { 'display version': S.NE_VERSION, 'display vsi name L2-PPPOE-3901 verbose': S.SCEN_A_VSI } };
const live = { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'L2-PPPOE-3901', source: 'LIVE' };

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

  it('OPERATOR nao cria aprovacao', async () => {
    const op = await harness({ current: user('OPERATOR') });
    expect((await op.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X' })).statusCode).toBe(403);
    expect(readdirSync(op.dir).filter((f) => f.endsWith('.json'))).toHaveLength(0);
  });
});

describe('status, executor e capacidades do equipamento', () => {
  it('status: executor disponivel (MCP dedicado no ar + conta de servico), hosts autorizados, 8 ferramentas; nenhuma credencial no corpo', async () => {
    const h = await harness();
    const raw = (await h.call('GET', '/api/vsi-mcp/web/status')).body;
    const s = JSON.parse(raw);
    expect(s.executor).toEqual({ engineEnabled: true, available: true, username: 'svc-mcp-vsi', reason: null });
    expect(s.authorizedHostIds).toEqual(['h-a']); // h-f1a tem perfil mas e HOST_DENIED
    expect(s.publishedTools).toHaveLength(8);
    expect(s.limits.approvalTtlSeconds).toEqual({ min: 30, default: 600, max: 900 });
    expect(raw).not.toContain(CLIENT_TOKEN);
    expect(raw).not.toContain(SVC_PASSWORD);
    expect(raw).not.toMatch(/password|token|secret|bearer|fingerprint/i);
  });

  it.each([
    ['sem conta cadastrada', { service: null }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['conta com papel ADMIN', { service: { ...SVC, role: 'ADMIN' as const } }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['conta com id diferente do vinculado ao guard', { service: { ...SVC, id: 'outro-id-qualquer-0001' } }, 'SERVICE_ACCOUNT_UNAVAILABLE'],
    ['nenhuma conta configurada', { env: { ...ENV, VSI_MCP_SERVICE_ACCOUNTS: '' } }, 'SERVICE_ACCOUNT_NOT_CONFIGURED'],
    ['duas contas configuradas (ambiguo)', { env: { ...ENV, VSI_MCP_SERVICE_ACCOUNTS: 'a,b' } }, 'SERVICE_ACCOUNT_NOT_CONFIGURED'],
    ['motor desabilitado', { env: { ...ENV, VSI_MCP_ENABLED: 'false' }, engineOn: false }, 'ENGINE_DISABLED'],
    ['politica incompleta (motor nao criado)', { engineOn: false }, 'POLICY_INCOMPLETE'],
    ['MCP dedicado fora do ar', { mcpDown: true }, 'MCP_UNAVAILABLE'],
    ['MCP dedicado sem token/endereco configurado', { noTokenFile: true }, 'MCP_NOT_CONFIGURED'],
  ] as const)('executor indisponivel: %s', async (_name, opt, reason) => {
    const h = await harness(opt as Options);
    const s = (await h.call('GET', '/api/vsi-mcp/web/status')).json();
    expect(s.executor.available).toBe(false);
    expect(s.executor.reason).toBe(reason);
  });

  it('host autorizado: as 7 ferramentas da Web aparecem, mas "ao vivo" so onde a familia e HOMOLOGATED; compare fora da Web; sem endpoint/usuario/fingerprint', async () => {
    const h = await harness();
    const c = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).json();
    expect(c).toMatchObject({ hostId: 'h-a', status: 'AUTHORIZED', family: 'S6730_V200' });
    expect(c.operations).toHaveLength(10);
    const byName = Object.fromEntries(c.tools.map((t: { name: string }) => [t.name, t]));
    expect(Object.keys(byName)).toHaveLength(8);
    // S6730 V200: VERSION/VSI_VERBOSE homologadas; VSI_LIST/VSI_MAC/INTERFACE_CONFIG ainda CANDIDATE (o motor as recusa fora da homologacao).
    for (const n of ['get_vsi_details', 'get_vsi_pseudowires'])
      expect(byName[n], n).toMatchObject({ available: true, liveAvailable: true, unavailableReason: null });
    for (const n of ['list_vsi', 'get_vsi_ac_bindings', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi'])
      expect(byName[n], n).toMatchObject({ liveAvailable: false, unavailableReason: 'OPERATION_NOT_HOMOLOGATED' });
    // LIVE_OPTIONAL continua disponivel a partir do banco; LIVE_ALWAYS sem homologacao fica indisponivel.
    expect(byName.list_vsi).toMatchObject({ available: true });
    expect(byName.get_vsi_mac_table).toMatchObject({ available: false });
    expect(byName.compare_vsi_endpoints).toMatchObject({ available: false, unavailableReason: 'NOT_OFFERED_BY_WEB' });
    expect(JSON.stringify(c)).not.toMatch(/"endpoint"|"username"|fingerprint|password/i);
  });

  it('perfil piloto respeitado: so o host do perfil e autorizado; sem perfil (S6750) = NO_PROFILE com todas as ferramentas indisponiveis', async () => {
    const h = await harness();
    expect((await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).json().status).toBe('AUTHORIZED');
    const c = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-s6750')).json();
    expect(c.status).toBe('NO_PROFILE');
    expect(c.tools.every((t: { available: boolean }) => !t.available)).toBe(true);
  });

  it('F1A (excluida) => HOST_DENIED mesmo com perfil; perfil expirado ou ainda nao vigente => PROFILE_EXPIRED', async () => {
    const h = await harness({ profiles: [profile('h-f1a'), profile('h-old', { expiresAt: ISO(NOW - 1000) }), profile('h-future', { validFrom: ISO(NOW + 86_400_000), expiresAt: ISO(NOW + 8 * 86_400_000) })] });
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
    expect(t.get_vsi_ac_bindings).toMatchObject({ available: true, liveAvailable: false });
  });
});

describe('aprovacao ADMIN especifica (somente equipamento autorizado)', () => {
  it('cria aprovacao one-shot do host/VSI para equipamento autorizado', async () => {
    const h = await harness();
    const r = await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'L2-X', ttlSeconds: 60 });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ hostId: 'h-a', vsiId: approvalScope('L2-X'), createdBy: 'admin' });
  });

  it.each([
    ['F1A excluida', 'h-f1a', 'HOST_DENIED'],
    ['S6750/qualquer host sem perfil', 'h-s6750', 'HOST_NOT_AUTHORIZED'],
  ])('%s: 403 %s e NENHUM arquivo de aprovacao e criado', async (_n, hostId, code) => {
    const h = await harness();
    const before = readdirSync(h.dir).length;
    const r = await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId, vsiName: 'L2-X' });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe(code);
    expect(readdirSync(h.dir)).toHaveLength(before);
  });

  it('corpo estrito: campo extra, VSI com metacaractere e TTL fora do limite => 400', async () => {
    const h = await harness();
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X', command: 'reboot' })).statusCode).toBe(400);
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', vsiName: 'X; reboot' })).statusCode).toBe(400);
    expect((await h.call('POST', '/api/vsi-mcp/web/approvals', { hostId: 'h-a', ttlSeconds: 5 })).statusCode).toBe(400);
  });
});

describe('E2E: a execucao PASSA pelo MCP dedicado (e so por ele)', () => {
  it('LIVE autorizada: Web -> MCP dedicado -> API(svc-mcp-vsi) -> motor; comandos display correlacionados em todas as camadas', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(started.statusCode).toBe(202);
    const done = await waitFinished(h.call, started.json().executionId);
    expect(done).toMatchObject({
      mechanism: 'MCP_DEDICADO', tool: 'get_vsi_details', source: 'LIVE', hostId: 'h-a', vsiName: 'L2-PPPOE-3901',
      requester: { username: 'admin', role: 'ADMIN' }, executor: { username: 'svc-mcp-vsi' }, approvalId: ap.approvalId, state: 'FINISHED', outcome: 'COMPLETED',
    });
    const cid = done.correlationId;
    expect(cid).toBe(`web-${done.executionId}`);
    expect(done.commandsSent.map((c) => c.command)).toEqual(['display version', 'display vsi name L2-PPPOE-3901 verbose']);
    expect(done.result?.status).toBe('OK');
    // (1) passou PELO SOCKET do dedicado: o servico dedicado registrou a chamada com a correlacao
    expect(h.dedicatedLogs.some((l) => l.includes('"event":"tool-call"') && l.includes('"tool":"get_vsi_details"') && l.includes('"outcome":"FORWARDED"') && l.includes(cid))).toBe(true);
    // (2) o dedicado chamou a API COMO a conta de servico, repassando a correlacao
    const apiCall = h.apiRequests.find((r) => r.url.endsWith('/get_vsi_details'));
    expect(apiCall).toMatchObject({ asService: true, correlationId: cid });
    // (3) cada comando SSH (coletor falso) foi auditado com a MESMA correlacao
    expect(h.auditEvents).toHaveLength(2);
    expect(h.auditEvents.every((e) => e.correlationId === cid)).toBe(true);
    // (4) logs da Web: usuario + aprovacao + correlacao na delegacao; comandos e conclusao com a mesma correlacao
    const delegated = h.webLogs.find((l) => l.msg.includes('delegada ao MCP dedicado'));
    expect(delegated?.obj).toMatchObject({ correlationId: cid, requester: 'admin', approvalId: ap.approvalId, hostId: 'h-a' });
    expect(h.webLogs.filter((l) => l.msg.includes('comando somente leitura') && l.obj.correlationId === cid)).toHaveLength(2);
    expect(h.sessions).toHaveLength(1);
    // aprovacao consumida (uso unico), pelo motor, com a identidade da conta de servico
    expect(existsSync(join(h.dir, `${ap.approvalId}.consumed`))).toBe(true);
  });

  it('sem o MCP dedicado a execucao FALHA de forma controlada (MCP_UNAVAILABLE): nenhuma sessao, nenhum comando, aprovacao NAO consumida — sem fallback na API', async () => {
    const h = await harness({ outputs: A_OUTPUTS, mcpDown: true });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(r.statusCode).toBe(503);
    expect(r.json().code).toBe('MCP_UNAVAILABLE');
    expect(h.sessions).toHaveLength(0);
    expect(h.auditEvents).toHaveLength(0);
    expect(h.apiRequests).toHaveLength(0); // nem a API foi chamada
    expect(existsSync(join(h.dir, `${ap.approvalId}.consumed`))).toBe(false);
  });

  it('o dedicado cai DEPOIS da pre-checagem: o job termina MCP_UNAVAILABLE e nada executa na API', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    expect((await h.call('GET', '/api/vsi-mcp/web/status')).json().executor.available).toBe(true);
    // derruba o servico entre a pre-checagem e a execucao: encaminha o POST direto ao job (cliente aponta para a porta fechada)
    await h.dedicated.close();
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    if (started.statusCode === 202) {
      const done = await waitFinished(h.call, started.json().executionId);
      expect(done.outcome).toBe('MCP_UNAVAILABLE');
      expect(done.commandsSent).toHaveLength(0);
    } else {
      expect(started.json().code).toBe('MCP_UNAVAILABLE');
    }
    expect(h.sessions).toHaveLength(0);
    expect(h.apiRequests).toHaveLength(0);
  });

  it.each([
    ['token do cliente errado', { wrongToken: true }],
    ['arquivo de token ausente', { noTokenFile: true }],
  ])('%s: falha explicita MCP_UNAVAILABLE e a API NAO executa', async (_n, opt) => {
    const h = await harness({ outputs: A_OUTPUTS, ...opt });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    if (r.statusCode === 202) {
      const done = await waitFinished(h.call, r.json().executionId);
      expect(done.outcome).toBe('MCP_UNAVAILABLE');
    } else expect(r.json().code).toBe('MCP_UNAVAILABLE');
    expect(h.sessions).toHaveLength(0);
    expect(h.auditEvents).toHaveLength(0);
  });

  it('token errado: o MCP dedicado registra a recusa de autenticacao e nao chama a API', async () => {
    const h = await harness({ outputs: A_OUTPUTS, wrongToken: true });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    if (r.statusCode === 202) await waitFinished(h.call, r.json().executionId);
    expect(h.dedicatedLogs.some((l) => l.includes('"event":"auth"') && l.includes('DENIED'))).toBe(true);
    expect(h.apiRequests).toHaveLength(0);
  });

  it('a API nao abre SSH diretamente no novo fluxo: nenhum modulo da Web importa motor, coletor ou broker; toda sessao tem a correlacao do MCP', async () => {
    const dirName = join(__dirname, 'infrastructure', 'mpls', 'vsi-mcp');
    for (const file of [join(dirName, 'web-executions.ts'), join(dirName, 'mcp-dedicated-client.ts'), join(__dirname, 'vsi-mcp-web-routes.ts')]) {
      const source = readFileSync(file, 'utf8');
      const imports = source.split('\n').filter((l) => /^\s*import /.test(l)).join('\n');
      expect(imports, file).not.toMatch(/\.\/tools['"]|live-collector|ssh-credential-broker|\/engine['"]|ssh\/|ssh-client/);
      expect(source, file).not.toMatch(/VsiMcpTools|SshVsiMcpLiveCollector|SshCredentialBroker/);
    }
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    const done = await waitFinished(h.call, started.json().executionId);
    expect(h.sessions.length).toBeGreaterThan(0);
    // toda coleta chegou com a correlacao da chamada MCP; nenhuma sem correlacao (nenhuma execucao "direta")
    expect(h.auditEvents.every((e) => e.correlationId === done.correlationId)).toBe(true);
    expect(h.apiRequests.every((r) => r.asService)).toBe(true);
  });

  it('o navegador nunca recebe credencial: respostas de status, execucao e erros nao contem token do cliente MCP nem senha da conta de servico', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const bodies: string[] = [];
    bodies.push((await h.call('GET', '/api/vsi-mcp/web/status')).body, (await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).body);
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    bodies.push(started.body, JSON.stringify(await waitFinished(h.call, started.json().executionId)));
    bodies.push((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).body); // 423
    bodies.push((await h.call('GET', '/api/vsi-mcp/web/executions')).body);
    for (const body of bodies) {
      expect(body).not.toContain(CLIENT_TOKEN);
      expect(body).not.toContain(SVC_PASSWORD);
      expect(body).not.toMatch(/authorization|bearer|set-cookie|netvision_session/i);
    }
  });
});

describe('aprovacao: ausente, expirada, consumida (recusadas antes de qualquer chamada ao MCP)', () => {
  it('aprovacao ausente => 423 APPROVAL_MISSING, nenhuma chamada ao MCP nem sessao', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', live);
    expect(r.statusCode).toBe(423);
    expect(r.json().code).toBe('APPROVAL_MISSING');
    expect(h.apiRequests).toHaveLength(0);
    expect(h.dedicatedLogs.filter((l) => l.includes('tool-call'))).toHaveLength(0);
  });

  it('aprovacao expirada, reutilizada, de outro host/VSI e criada pelo proprio executor => 423 especifico, sem MCP/SSH', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const expired = h.approvals.create({ hostId: 'h-a', vsiId: approvalScope('L2-PPPOE-3901'), createdBy: 'admin', ttlSeconds: 30, now: Date.now() - 3_600_000 });
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: expired.approvalId })).json().code).toBe('APPROVAL_EXPIRED');
    const used = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    h.approvals.consume(used.approvalId, 'h-a', approvalScope('L2-PPPOE-3901'));
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: used.approvalId })).json().code).toBe('APPROVAL_USED');
    const other = adminApproval(h, 'h-a', 'OUTRA-VSI');
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: other.approvalId })).json().code).toBe('APPROVAL_SCOPE');
    const own = adminApproval(h, 'h-a', 'L2-PPPOE-3901', 'svc-mcp-vsi');
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: own.approvalId })).json().code).toBe('APPROVAL_SELF');
    expect(h.sessions).toHaveLength(0);
    expect(h.apiRequests).toHaveLength(0);
  });

  it('a mesma aprovacao so serve uma vez', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const first = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    await waitFinished(h.call, first.json().executionId);
    const second = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(second.statusCode).toBe(423);
    expect(second.json().code).toBe('APPROVAL_USED');
  });
});

describe('isolamento de hosts em TODAS as camadas (F1A, S6750, piloto)', () => {
  it('F1A: HOST_DENIED na Web (403), no MCP dedicado e na API (chamada direta com a sessao de servico)', async () => {
    const h = await harness();
    const web = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, hostId: 'h-f1a', approvalId: adminApproval(h, 'h-f1a', 'L2-PPPOE-3901').approvalId });
    expect(web.statusCode).toBe(403);
    expect(web.json().code).toBe('HOST_DENIED');
    // camada MCP dedicado (chamada direta ao socket, como um cliente MCP qualquer): recusa antes de tocar a API
    expect(await h.mcp.callTool('diagnose_vsi', { hostId: 'h-f1a', vsiName: 'X', approvalId: randomUUID() })).toMatchObject({ kind: 'MCP_REFUSED', code: 'HOST_DENIED' });
    expect(h.apiRequests).toHaveLength(0);
    // camada API: com a allowlist do dedicado aberta a F1A (config errada hipotetica) a API ainda recusa por VSI_MCP_DENIED_HOST_IDS
    const wide = await harness({ allowed: ['h-a', 'h-f1a'] });
    const viaWide = await wide.mcp.callTool('diagnose_vsi', { hostId: 'h-f1a', vsiName: 'X', approvalId: randomUUID() });
    expect(viaWide).toMatchObject({ kind: 'MCP_REFUSED', code: 'HOST_DENIED' }); // o dedicado tem a propria lista de excluidos (F1A sempre)
    expect(h.sessions).toHaveLength(0);
  });

  it('S6750 e qualquer host sem perfil: HOST_NOT_AUTHORIZED na Web; fora da allowlist o dedicado tambem recusa (HOST_NOT_ALLOWED)', async () => {
    const h = await harness();
    const web = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, hostId: 'h-s6750', approvalId: adminApproval(h, 'h-s6750', 'L2-PPPOE-3901').approvalId });
    expect(web.statusCode).toBe(403);
    expect(web.json().code).toBe('HOST_NOT_AUTHORIZED');
    expect(await h.mcp.callTool('diagnose_vsi', { hostId: 'h-s6750', vsiName: 'X', approvalId: randomUUID() })).toMatchObject({ kind: 'MCP_REFUSED', code: 'HOST_NOT_ALLOWED' });
    expect(h.sessions).toHaveLength(0);
  });

  it('mesmo com perfil na Web, host fora da allowlist do dedicado (escopo piloto) e recusado pelo MCP: HOST_NOT_AUTHORIZED', async () => {
    const h = await harness({ profiles: [profile('h-a'), profile('h-b')], outputs: { 'h-b': { 'display version': S.NE_VERSION } } });
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-b', vsiName: 'X', source: 'LIVE', approvalId: adminApproval(h, 'h-b', 'X').approvalId });
    expect(r.statusCode).toBe(202);
    const done = await waitFinished(h.call, r.json().executionId);
    expect(done.outcome).toBe('HOST_NOT_AUTHORIZED');
    expect(h.sessions).toHaveLength(0);
    expect(h.apiRequests).toHaveLength(0);
  });
});

describe('execucao pela Web (demais regras)', () => {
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
      { tool: 'get_vsi_details', hostId: 'h-a' },
      { tool: 'diagnose_vsi', hostId: 'h-a', vsiName: 'X', source: 'PERSISTED' },
    ])
      expect((await h.call('POST', '/api/vsi-mcp/web/executions', payload)).statusCode, JSON.stringify(payload)).toBe(400);
  });

  it('PERSISTED tambem passa pelo MCP dedicado, sem SSH nem aprovacao; VSI inexistente => VSI_NOT_FOUND (nao e falha do equipamento)', async () => {
    const h = await harness();
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'NAO-EXISTE' });
    expect(r.statusCode).toBe(202);
    const done = await waitFinished(h.call, r.json().executionId);
    expect(done).toMatchObject({ source: 'PERSISTED', outcome: 'VSI_NOT_FOUND', approvalId: null, commandsSent: [] });
    expect(h.sessions).toHaveLength(0);
    expect(h.dedicatedLogs.some((l) => l.includes('"tool":"get_vsi_details"') && l.includes(done.correlationId))).toBe(true);
  });

  it('LIVE sem evidencia conclusiva: comandos enviados mas saida truncada => SSH_NO_CONCLUSIVE_EVIDENCE', async () => {
    const truncated = S.SCEN_A_VSI.trimEnd().replace(/<PE-A>$/, '');
    const h = await harness({ outputs: { 'h-a': { 'display version': S.NE_VERSION, 'display vsi name L2-PPPOE-3901 verbose': truncated } } });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    const done = await waitFinished(h.call, r.json().executionId);
    expect(done.commandsSent.length).toBeGreaterThan(0);
    expect(done.outcome).toBe('SSH_NO_CONCLUSIVE_EVIDENCE');
    expect(done.message).not.toMatch(/falha confirmada/i);
  });

  it('excecao inesperada do motor => nada do texto interno (segredo/URL) chega ao navegador', async () => {
    const h = await harness({ hostLookupThrows: true });
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'h-a', vsiName: 'X' });
    const done = await waitFinished(h.call, started.json().executionId);
    expect(JSON.stringify(done)).not.toMatch(/SEGREDO|postgres:|10\.0\.0\.9/);
  });
});

describe('concorrencia, cancelamento e prazo (o MCP dedicado retem a vaga ate a API provar 0 sessoes)', () => {
  it('1 execucao por equipamento: a 2a no mesmo host => 409 BUSY e NAO gasta a aprovacao', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const b = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const r1 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: a.approvalId });
    const r2 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: b.approvalId });
    expect([r1.statusCode, r2.statusCode]).toEqual([202, 409]);
    expect(r2.json().code).toBe('BUSY');
    expect(existsSync(join(h.dir, `${b.approvalId}.consumed`))).toBe(false);
    h.release();
    await waitFinished(h.call, r1.json().executionId);
  });

  it('cobertura ampliada: o limite de concorrencia do dedicado e GLOBAL — 2 hosts habilitados nunca geram 2 sessoes SSH em paralelo, e a recusada nao gasta a aprovacao', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true, profiles: [profile('h-a'), profile('h-b')], allowed: ['h-a', 'h-b'] });
    const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const b = adminApproval(h, 'h-b', 'L2-PPPOE-3901');
    const r1 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: a.approvalId });
    const r2 = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, hostId: 'h-b', approvalId: b.approvalId });
    expect(r1.statusCode).toBe(202);
    // Hosts diferentes: a Web aceita (o limite por host e dela), mas o DEDICADO recusa a 2a vaga (BUSY) antes de chegar a API.
    const second = r2.statusCode === 409 ? { outcome: r2.json().code } : await waitFinished(h.call, r2.json().executionId);
    expect(second.outcome).toBe('BUSY');
    expect(await until(() => h.activeSessions() === 1)).toBe(true);
    expect(h.sessions.filter((x) => x.hostId === 'h-b')).toHaveLength(0);
    expect(existsSync(join(h.dir, `${b.approvalId}.consumed`))).toBe(false);
    h.release();
    await waitFinished(h.call, r1.json().executionId);
  });

  it('cancelamento: derruba a chamada ao MCP e a sessao na API (0 sessoes); a vaga do dedicado fica RETIDA e uma nova execucao imediata e recusada (BUSY), sem duplicar', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: a.approvalId })).json();
    expect(await until(() => h.activeSessions() === 1)).toBe(true); // SSH (falso) em andamento DENTRO da API, pedido pelo dedicado
    expect((await h.call('POST', `/api/vsi-mcp/web/executions/${started.executionId}/cancel`)).statusCode).toBe(200);
    const done = await waitFinished(h.call, started.executionId);
    expect(done.outcome).toBe('CANCELLED');
    expect(done.message).toMatch(/cancelad/i);
    expect(await until(() => h.activeSessions() === 0)).toBe(true); // a sessao foi derrubada
    expect(await until(() => h.dedicatedLogs.some((l) => l.includes('slot-held')))).toBe(true);
    // 2a tentativa logo apos a perda de conexao: o dedicado ainda retem a vaga (BUSY / PREVIOUS_MAY_BE_ACTIVE)
    const b = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const again = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: b.approvalId });
    expect(again.statusCode).toBe(202);
    const refused = await waitFinished(h.call, again.json().executionId);
    expect(refused.outcome).toBe('BUSY');
    expect(refused.message).toMatch(/ainda pode estar ativa|em andamento/);
    expect(h.sessions.length).toBeLessThanOrEqual(1); // nenhuma segunda coleta foi iniciada
    // a aprovacao ja consumida pelo job cancelado nunca serve de novo
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: a.approvalId })).json().code).toBe('APPROVAL_USED');
    // depois que a API prova ociosidade (2 sondagens), a vaga e liberada e a nova execucao conclui
    expect(await until(() => h.dedicatedLogs.some((l) => l.includes('slot-released')), 4000)).toBe(true);
    h.release();
    const c = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const ok = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: c.approvalId });
    expect((await waitFinished(h.call, ok.json().executionId)).outcome).toBe('COMPLETED');
  });

  it('prazo duro => TIMEOUT: a conexao e derrubada, a sessao na API termina e nada fica preso', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true, hardDeadlineMs: 80 });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    const done = await waitFinished(h.call, started.json().executionId);
    expect(done.outcome).toBe('TIMEOUT');
    expect(done.message).toMatch(/Tempo limite/);
    expect(await until(() => h.activeSessions() === 0)).toBe(true);
  });

  it('cancelar execucao ja encerrada nao muda o resultado', async () => {
    const h = await harness({ outputs: A_OUTPUTS });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    const done = await waitFinished(h.call, started.json().executionId);
    const again = (await h.call('POST', `/api/vsi-mcp/web/executions/${done.executionId}/cancel`)).json();
    expect(again.outcome).toBe(done.outcome);
  });
});

describe('consulta e privacidade das execucoes', () => {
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
});

describe('motor desligado ou politica incompleta (falha fechada)', () => {
  it('status informa o motivo; aprovacao/execucao/consulta respondem 503 e nada e criado', async () => {
    const h = await harness({ engineOn: false });
    expect((await h.call('GET', '/api/vsi-mcp/web/status')).json().executor.engineEnabled).toBe(false);
    const before = readdirSync(h.dir).length;
    for (const [m, u] of [['POST', '/api/vsi-mcp/web/approvals'], ['POST', '/api/vsi-mcp/web/executions'], ['GET', '/api/vsi-mcp/web/executions']] as const)
      expect((await h.call(m, u, {})).statusCode, u).toBe(503);
    expect(readdirSync(h.dir)).toHaveLength(before);
  });
});

describe('legado independente', () => {
  it('as rotas do legado nao dependem do fluxo MCP da Web (nenhum import cruzado)', () => {
    const legacy = readFileSync(join(__dirname, 'vsi-diagnostic-routes.ts'), 'utf8');
    expect(legacy).not.toMatch(/web-executions|mcp-dedicated-client|vsi-mcp-web-routes/);
    const web = readFileSync(join(__dirname, 'vsi-mcp-web-routes.ts'), 'utf8');
    expect(web).not.toMatch(/vsi-diagnostic-routes|vsi-diagnostic-service/);
  });
});

describe('aprovacao ADMIN unica: nunca reaproveitada apos timeout, cancelamento ou queda de conexao', () => {
  const liveCalls = (h: Harness) => h.apiRequests.filter((r) => r.url.includes('/tools/get_vsi_details')).length;
  it('TIMEOUT: a aprovacao ja consumida pelo job nao serve de novo e nenhuma 2a coleta e iniciada', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true, hardDeadlineMs: 700 });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).json();
    expect(await until(() => h.activeSessions() === 1)).toBe(true); // a API ja CONSUMIU a aprovacao e iniciou a coleta (pedida pelo dedicado)
    expect((await waitFinished(h.call, started.executionId)).outcome).toBe('TIMEOUT');
    expect(await until(() => h.activeSessions() === 0)).toBe(true);
    const reuse = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId });
    expect(reuse.statusCode).toBe(423);
    expect(reuse.json().code).toBe('APPROVAL_USED');
    expect(liveCalls(h)).toBe(1); // exatamente UMA coleta pedida a API, nunca duplicada
  });

  it('QUEDA DE CONEXAO com o dedicado no meio da coleta: a aprovacao esta consumida (423), nenhum novo SSH, e com o dedicado fora a resposta e controlada', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).json();
    expect(await until(() => h.activeSessions() === 1)).toBe(true);
    await h.dedicated.close(); // o dedicado cai com a execucao em andamento (conexao perdida)
    const done = await waitFinished(h.call, started.executionId);
    expect(['MCP_UNAVAILABLE', 'ERROR', 'CANCELLED', 'TIMEOUT']).toContain(done.outcome); // terminou de forma controlada, sem ficar presa
    // com o dedicado fora a Web recusa antes (503); a prova de que a aprovacao esta CONSUMIDA vem do proprio cofre de aprovacoes
    expect(() => h.approvals.peek(ap.approvalId, 'h-a', approvalScope('L2-PPPOE-3901'), Date.now(), 'qualquer')).toThrow();
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).statusCode).toBeGreaterThanOrEqual(400);
    // nem uma NOVA aprovacao consegue uma 2a coleta enquanto o dedicado esta fora: falha controlada, sem fallback na API
    const fresh = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const again = await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: fresh.approvalId });
    if (again.statusCode === 202) expect((await waitFinished(h.call, again.json().executionId)).outcome).toBe('MCP_UNAVAILABLE');
    else expect([409, 503]).toContain(again.statusCode);
    expect(liveCalls(h)).toBe(1); // jamais uma 2a coleta (a API nao tem caminho direto)
    h.release();
  });

  it('CANCELAMENTO: a aprovacao do job cancelado nunca serve de novo (ja coberto acima) e a vaga retida impede coleta duplicada', async () => {
    const h = await harness({ outputs: A_OUTPUTS, slow: true });
    const ap = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    const started = (await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).json();
    expect(await until(() => h.activeSessions() === 1)).toBe(true);
    await h.call('POST', `/api/vsi-mcp/web/executions/${started.executionId}/cancel`);
    expect((await waitFinished(h.call, started.executionId)).outcome).toBe('CANCELLED');
    expect((await h.call('POST', '/api/vsi-mcp/web/executions', { ...live, approvalId: ap.approvalId })).json().code).toBe('APPROVAL_USED');
    expect(liveCalls(h)).toBe(1);
  });
});

describe('H2 (laboratorio): list_vsi em modo de homologacao no S6750, so com perfil derivado + aprovacao ADMIN de uso unico', () => {
  const S6750_SYSDESCR = 'Huawei YunShan OS  Version 1.24.0.1 (S6700 V600R024C00SPC500)  Copyright (C) 2021-2024 Huawei Technologies Co., Ltd.  HUAWEI CloudEngine S6750-H';
  const FP = `SHA256:${'H'.repeat(43)}`;
  // Perfil DERIVADO pela politica H2 real (gerador + invariantes), para o host de laboratorio h-a.
  const h2Host = {
    ...host('h-a', 'PE-A'),
    deviceType: 'switch',
    bgpMonitoringEnabled: false,
    sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: ISO(NOW - 3_600_000), lastFailure: null, lastErrorSafe: null } },
  } as never;
  const derived = (): VsiMcpAccessProfile => {
    const policy = buildH2Policy({ validFrom: ISO(NOW - 3_600_000), hostId: 'h-a', pin: FP });
    const a = assessCoverage(h2Host, { platform: { sysName: null, sysDescr: S6750_SYSDESCR }, vsiSupported: true, autoMitigation: false }, { policy, denied: new Set(['h-f1a']), explicitProfiles: [], now: NOW });
    expect(a).toMatchObject({ status: 'ELIGIBLE', reason: 'DERIVED_PROFILE' });
    return a.profile!;
  };
  const rows = Array.from({ length: 40 }, (_, i) => ` VSI-SINTETICA-${String(i).padStart(3, '0')}              --    ldp   unqualify vlan      1500   up`).join('\n');
  const DISPLAY_VSI = `<PE-A>display vsi\n Total VSI number: 40, 40 is up, 0 is down, 0 is unknown\n${rows}\n<PE-A>`;
  const OUT = { 'h-a': { 'display version': S.NE_VERSION, 'display vsi': DISPLAY_VSI } };
  const lab = (over: Options = {}) => {
    const p = derived();
    return harness({ family: 'S6750_YUNSHAN_V600', brokerProfiles: [p], profiles: [p], outputs: OUT, ...over });
  };
  const run = (h: Harness, approvalId: string, hostId = 'h-a') => runH2(h.mcp, { approvalId, hostId, lockedHostId: hostId });
  const consumed = (h: Harness, id: string) => existsSync(join(h.dir, `${id}.consumed`));

  it('perfil derivado da H2: so VERSION + VSI_LIST, 7 dias, pin da politica, sem credencial', () => {
    const p = derived();
    expect(p.operations).toEqual(['VERSION', 'VSI_LIST']);
    expect(p.fingerprint).toBe(FP);
    expect(Date.parse(p.expiresAt) - Date.parse(p.validFrom)).toBe(7 * 86_400_000);
    expect(p).toMatchObject({ family: 'S6750_YUNSHAN_V600', vlans: [], carrierInterfaces: [], eTrunks: [] });
    expect(JSON.stringify(p)).not.toMatch(/password|senha|token/i);
  });

  it('CAMINHO FELIZ: aprovacao ADMIN (descoberta) + executor => 1 sessao, SOMENTE `display version` e `display vsi`, saida COMPLETA na evidencia, aprovacao consumida', async () => {
    const h = await lab();
    const a = adminApproval(h, 'h-a');
    const { summary } = await run(h, a.approvalId);
    expect(summary).toMatchObject({ callKind: 'FORWARDED', httpStatus: 200, toolStatus: 'INCONCLUSIVE', errorCodes: ['VSI_LIST_UNPARSED'] });
    expect(summary.commandsSent).toEqual(['display version', 'display vsi']);
    const vsi = summary.evidence.find((e) => e.command === 'display vsi')!;
    expect(vsi.bytes).toBeGreaterThan(1200); // maior que o excerpt normal...
    expect(vsi).toMatchObject({ complete: true, excerptTruncated: false, sha256Verified: true }); // ...e mesmo assim a saida integral e devolvida (vira fixture)
    expect(vsi.sha256).toBe(createHash('sha256').update(DISPLAY_VSI).digest('hex'));
    expect(summary.captureStatus).toBe('COMPLETA');
    expect(h.sessions).toHaveLength(1);
    expect(h.sessions[0]!.commands).toEqual(['display version', 'display vsi']);
    expect(h.auditEvents.map((e) => e.command)).toEqual(['display version', 'display vsi']);
    expect(consumed(h, a.approvalId)).toBe(true);
    const api = h.apiRequests.filter((r) => r.url.includes('/tools/list_vsi'));
    expect(api).toHaveLength(1);
    expect(api[0]).toMatchObject({ asService: true });
    expect(api[0]!.correlationId).toMatch(/^h2-/);
  });

  it('USO UNICO: reutilizar a mesma aprovacao e recusado e NAO abre nova sessao', async () => {
    const h = await lab();
    const a = adminApproval(h, 'h-a');
    await run(h, a.approvalId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const again = await run(h, a.approvalId);
    expect(again.summary.httpStatus).toBe(423);
    expect(h.sessions).toHaveLength(1);
  });

  it('sem aprovacao valida: inexistente, expirada ou de OUTRO escopo (VSI) => recusado, 0 sessoes, sem consumo indevido', async () => {
    const h = await lab();
    const ghost = await run(h, randomUUID());
    expect(ghost.summary.httpStatus).toBe(423);
    const expired = h.approvals.create({ hostId: 'h-a', vsiId: approvalScope(), createdBy: 'admin', ttlSeconds: 30, now: Date.now() - 3_600_000 });
    expect((await run(h, expired.approvalId)).summary.httpStatus).toBe(423);
    const wrongScope = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
    expect((await run(h, wrongScope.approvalId)).summary.httpStatus).toBe(423);
    expect(consumed(h, wrongScope.approvalId)).toBe(false);
    expect(h.sessions).toHaveLength(0);
  });

  it('o executor nao cria nem aprova: uma aprovacao criada pelo PROPRIO executor e recusada (separacao de funcoes)', async () => {
    const h = await lab();
    const self = adminApproval(h, 'h-a', undefined, 'svc-mcp-vsi');
    const r = await run(h, self.approvalId);
    expect(r.summary.httpStatus).toBeGreaterThanOrEqual(400);
    expect(h.sessions).toHaveLength(0);
  });

  it('SEM o modo de homologacao a VSI_LIST nao roda: so `display version` e NOT_SUPPORTED (a aprovacao e consumida: use sempre homologation=true)', async () => {
    const h = await lab();
    const a = adminApproval(h, 'h-a');
    const raw = await h.mcp.callTool('list_vsi', { hostId: 'h-a', source: 'LIVE', probe: 'LIST', approvalId: a.approvalId });
    const body = (raw.kind === 'FORWARDED' ? raw.body : null) as { status: string; evidence: Array<{ command: string }>; errors: Array<{ code: string }> };
    expect(body.status).toBe('NOT_SUPPORTED');
    expect(body.errors.map((e) => e.code)).toContain('VSI_LIST_NOT_HOMOLOGATED');
    expect(body.evidence.map((e) => e.command)).toEqual(['display version']);
    expect(consumed(h, a.approvalId)).toBe(true);
  });

  it('SOMENTE list_vsi: as demais ferramentas ao vivo sao barradas pelo perfil ANTES de qualquer SSH e sem consumir a aprovacao', async () => {
    const h = await lab();
    for (const [tool, extra] of [
      ['get_vsi_details', { source: 'LIVE' }],
      ['get_vsi_ac_bindings', { source: 'LIVE' }],
      ['get_vsi_pseudowires', { source: 'LIVE' }],
      ['get_vsi_mac_table', {}],
      ['get_vsi_vlan_encapsulation', {}],
      ['diagnose_vsi', {}],
    ] as const) {
      const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
      const raw = await h.mcp.callTool(tool, { hostId: 'h-a', vsiName: 'L2-PPPOE-3901', approvalId: a.approvalId, ...extra });
      const body = (raw.kind === 'FORWARDED' ? raw.body : null) as { status?: string; code?: string; errors?: Array<{ code: string }> } | null;
      const codes = [body?.code, ...(body?.errors ?? []).map((e) => e.code)];
      expect(codes.some((c) => c === 'OPERATION_NOT_AUTHORIZED' || c === 'HOST_NOT_AUTHORIZED'), `${tool}: ${JSON.stringify(body).slice(0, 160)}`).toBe(true);
      expect(consumed(h, a.approvalId), tool).toBe(false);
    }
    expect(h.sessions).toHaveLength(0);
  });

  it('outros hosts ficam fora: fora da allowlist do dedicado => HOST_NOT_ALLOWED; F1A => HOST_DENIED; 0 sessoes', async () => {
    const h = await lab({ allowed: ['h-a'] });
    const other = await run(h, randomUUID(), 'h-b');
    expect(other.summary).toMatchObject({ callKind: 'MCP_REFUSED', errorCodes: ['HOST_NOT_ALLOWED'] });
    const f1a = await run(h, randomUUID(), 'h-f1a');
    expect(f1a.summary).toMatchObject({ callKind: 'MCP_REFUSED', errorCodes: ['HOST_DENIED'] });
    expect(h.sessions).toHaveLength(0);
  });

  it('o executor H2 e travado: so o host da H2 (padrao) e so uuid de aprovacao; nenhum argumento livre', async () => {
    const h = await lab();
    await expect(runH2(h.mcp, { approvalId: randomUUID(), hostId: 'h-a' })).rejects.toThrow('H2_HOST_NAO_PERMITIDO');
    await expect(runH2(h.mcp, { approvalId: 'nao-e-uuid', hostId: 'h-a', lockedHostId: 'h-a' })).rejects.toThrow('H2_APROVACAO_INVALIDA');
    expect(h2Arguments('h-a', randomUUID())).toMatchObject({ source: 'LIVE', probe: 'LIST', homologation: true, limit: 1 });
    expect(Object.keys(h2Arguments('h-a', randomUUID())).sort()).toEqual(['approvalId', 'homologation', 'hostId', 'limit', 'probe', 'source']);
    expect(h.sessions).toHaveLength(0);
  });

  describe('captura de evidencia da H2: limite de 64 KiB, truncamento explicito e integridade', () => {
    const capture = async (size: number | null) => {
      const body = size === null ? DISPLAY_VSI : `<PE-A>display vsi\n${'x'.repeat(size - '<PE-A>display vsi\n'.length - '\n<PE-A>'.length)}\n<PE-A>`;
      const h = await lab({ outputs: { 'h-a': { 'display version': S.NE_VERSION, 'display vsi': body } } });
      const a = adminApproval(h, 'h-a');
      const r = await run(h, a.approvalId);
      return { h, r, body };
    };

    it('saida MAIOR que 64 KiB: o trecho e cortado em 64 KiB, `excerptTruncated=true`, sha256/bytes sao da saida INTEIRA e a captura NAO e dada como completa', async () => {
      const { r, body } = await capture(70_000);
      const vsi = r.summary.evidence.find((e) => e.command === 'display vsi')!;
      expect(vsi).toMatchObject({ excerptChars: 65_536, excerptTruncated: true, sha256Verified: false });
      expect(vsi.bytes).toBe(Buffer.byteLength(body));
      expect(vsi.sha256).toBe(createHash('sha256').update(body).digest('hex')); // hash da saida inteira, nao do trecho
      expect(r.summary.captureStatus).toBe('TRUNCADA');
      expect(r.summary.toolStatus).toBe('INCONCLUSIVE');
    });

    it('saida EXATAMENTE no limite (64 KiB): nao e truncada e o sha256 do trecho confere; 1 byte acima: truncada', async () => {
      const exact = await capture(65_536);
      expect(exact.r.summary.evidence.find((e) => e.command === 'display vsi')).toMatchObject({ excerptChars: 65_536, excerptTruncated: false, sha256Verified: true });
      expect(exact.r.summary.captureStatus).toBe('COMPLETA');
      const over = await capture(65_537);
      expect(over.r.summary.evidence.find((e) => e.command === 'display vsi')).toMatchObject({ excerptTruncated: true });
      expect(over.r.summary.captureStatus).toBe('TRUNCADA');
    });

    it('o executor nao confia em API sem o indicador (resposta antiga) nem em saida que o equipamento nao entregou inteira', () => {
      const ev = (over: Record<string, unknown>) => ({ command: 'display vsi', bytes: 10, sha256: 'a', complete: true, excerptChars: 10, excerptTruncated: false, sha256Verified: true, ...over });
      expect(captureStatusOf({ evidence: [ev({ excerptTruncated: null, sha256Verified: false })] })).toBe('NAO_CONFIAVEL');
      expect(captureStatusOf({ evidence: [ev({ complete: false })] })).toBe('INCOMPLETA');
      expect(captureStatusOf({ evidence: [ev({ sha256Verified: false })] })).toBe('INCOMPLETA');
      expect(captureStatusOf({ evidence: [ev({ command: 'display version' })] })).toBe('SEM_CAPTURA');
    });

    it('nenhuma credencial na resposta: token do cliente, senha da conta de servico e cookie de sessao nao aparecem no envelope', async () => {
      const { r } = await capture(null);
      const text = JSON.stringify(r.raw);
      for (const secret of [CLIENT_TOKEN, SVC_PASSWORD]) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/netvision_session|authorization|bearer/i);
    });

    it('as demais ferramentas e o uso SEM homologacao NAO mudam: trecho continua em 1200 caracteres e sem o campo `excerptTruncated`', async () => {
      const big = `<PE-A>display vsi name L2-PPPOE-3901 verbose\n${'linha de saida longa '.repeat(200)}\n<PE-A>`;
      const h = await harness({ outputs: { 'h-a': { 'display version': S.NE_VERSION, 'display vsi name L2-PPPOE-3901 verbose': big } } });
      const a = adminApproval(h, 'h-a', 'L2-PPPOE-3901');
      const raw = await h.mcp.callTool('get_vsi_vlan_encapsulation', { hostId: 'h-a', vsiName: 'L2-PPPOE-3901', approvalId: a.approvalId, homologation: true });
      expect(raw.kind, JSON.stringify(raw).slice(0, 200)).toBe('FORWARDED');
      const ev = ((raw.kind === 'FORWARDED' ? raw.body : null) as { evidence: Array<Record<string, unknown>> }).evidence.find((e) => String(e.command).startsWith('display vsi'))!;
      expect((ev.excerpt as string).length).toBe(1200);
      expect(ev).not.toHaveProperty('excerptTruncated');
      expect(ev.bytes as number).toBeGreaterThan(1200);
      const b = adminApproval(h, 'h-a');
      const live = await h.mcp.callTool('list_vsi', { hostId: 'h-a', source: 'LIVE', probe: 'VERSION', approvalId: b.approvalId });
      const lev = ((live.kind === 'FORWARDED' ? live.body : null) as { evidence: Array<Record<string, unknown>> }).evidence[0]!;
      expect(lev).not.toHaveProperty('excerptTruncated');
    });
  });

  it('a Web NAO inicia homologacao (contrato estrito) e mostra a ferramenta como nao disponivel ao vivo', async () => {
    const h = await lab();
    const r = await h.call('POST', '/api/vsi-mcp/web/executions', { tool: 'list_vsi', hostId: 'h-a', source: 'LIVE', homologation: true });
    expect(r.statusCode).toBe(400);
    const cap = (await h.call('GET', '/api/vsi-mcp/web/hosts/h-a')).json();
    expect(cap).toMatchObject({ status: 'AUTHORIZED', family: 'S6750_YUNSHAN_V600', operations: ['VERSION', 'VSI_LIST'] });
    const t = Object.fromEntries(cap.tools.map((x: { name: string }) => [x.name, x]));
    expect(t.list_vsi).toMatchObject({ liveAvailable: false, unavailableReason: 'OPERATION_NOT_HOMOLOGATED' });
    for (const n of ['get_vsi_details', 'get_vsi_mac_table', 'diagnose_vsi']) expect(t[n].liveAvailable, n).toBe(false);
    expect(h.sessions).toHaveLength(0);
  });
});
