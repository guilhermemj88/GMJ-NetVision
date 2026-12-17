import dgram from 'node:dgram';
import net from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app';
import {
  SERVICE_ACCOUNT_ALLOWED_ROUTES,
  SERVICE_ACCOUNT_DENIED_CODE,
  decideServiceAccountRoute,
  denialLogFields,
  isVsiMcpServiceAccount,
  vsiMcpServiceAccountIds,
  vsiMcpServiceAccountIdsInvalid,
} from './infrastructure/mpls/vsi-mcp/service-account-guard';
import { evaluateVsiMcpPolicy } from './infrastructure/mpls/vsi-mcp/policy';

/**
 * R3.3 — bloqueio central da conta de servico do MCP dedicado (deny-by-default), com o APP COMPLETO (autenticacao real,
 * repositorios demo sinteticos). Sem banco real, sem credenciais reais, sem equipamento: qualquer socket aberto falha o teste.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
const F1A = 'host-f1a';
const SVC = 'svc-mcp-vsi';
type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER';

const ENV_KEYS = [
  'VSI_DIAGNOSTIC_ENABLED', 'VSI_MCP_ENABLED', 'VSI_SERVICE_DIAGNOSTIC_ENABLED', 'VSI_SERVICE_RESULTS_DIR', 'VSI_MCP_SERVICE_ACCOUNTS',
  'VSI_MCP_SERVICE_ACCOUNT_IDS', 'VSI_MCP_ACCESS_FILE', 'VSI_MCP_EXECUTOR_ACCOUNTS', 'VSI_MCP_DENIED_HOST_IDS',
];
const POLICY = { VSI_MCP_ENABLED: 'true', VSI_MCP_ACCESS_FILE: '/nonexistent/vsi-mcp-profiles.json', VSI_MCP_EXECUTOR_ACCOUNTS: SVC, VSI_MCP_SERVICE_ACCOUNTS: SVC, VSI_MCP_DENIED_HOST_IDS: F1A };

const cookieOf = (headers: unknown): string => {
  const raw = (headers as Record<string, unknown>)['set-cookie'];
  const list = Array.isArray(raw) ? raw : [raw];
  return String(list.find((v) => typeof v === 'string' && v.startsWith('netvision_session=')) ?? '').split(';')[0] ?? '';
};

let saved: Record<string, string | undefined>;
let open: FastifyInstance[] = [];
let spies: Array<{ mockRestore(): void }> = [];
let sockets = { tcp: 0, udp: 0 };

interface Ctx {
  app: FastifyInstance;
  admin: string;
  svc: string;
  svcId: string;
  human: string; // OPERATOR humano
  humanId: string;
  other: string; // outro OPERATOR com nome parecido
  viewer: string;
  login(user: string, password: string): Promise<string>;
}

async function setup(env: Record<string, string> = {}): Promise<Ctx> {
  for (const k of ENV_KEYS) delete process.env[k];
  // politica do motor ANTES de montar o app (o motor e criado no registro das rotas); so o id persistente vem depois da criacao da conta
  Object.assign(process.env, POLICY, { VSI_SERVICE_RESULTS_DIR: mkdtempSync(join(tmpdir(), 'svc-guard-')) });
  writeFileSync(join(process.env.VSI_SERVICE_RESULTS_DIR!, '.keep'), '');
  const app = await buildApp({ requireAuth: true });
  open.push(app);
  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: u, password: p } });
    expect(r.statusCode, `login ${u}`).toBe(200);
    return cookieOf(r.headers);
  };
  const admin = await login('admin', 'admin');
  const create = async (username: string, role: Role) => {
    const r = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: admin }, payload: { username, email: `${username}@sintetico.local`, name: `Sint ${username}`, password: 'sintetica-123', role } });
    expect(r.statusCode, `criar ${username}`).toBe(201);
    return (r.json() as { id: string }).id;
  };
  const svcId = await create(SVC, 'OPERATOR');
  const humanId = await create('operador-humano', 'OPERATOR');
  await create('svc-mcp-vsi-outro', 'OPERATOR'); // nome parecido, NAO listado
  await create('visualizador', 'VIEWER');
  // o id persistente so existe depois de criada a conta: a ativacao o le do banco e o configura junto do username
  Object.assign(process.env, POLICY, { VSI_MCP_SERVICE_ACCOUNT_IDS: svcId }, env);
  const ctx: Ctx = {
    app, admin, svcId, humanId, login,
    svc: await login(SVC, 'sintetica-123'),
    human: await login('operador-humano', 'sintetica-123'),
    other: await login('svc-mcp-vsi-outro', 'sintetica-123'),
    viewer: await login('visualizador', 'sintetica-123'),
  };
  sockets = { tcp: 0, udp: 0 };
  spies.push(
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function () { sockets.tcp += 1; throw new Error('TCP bloqueado no teste'); }),
    vi.spyOn(dgram.Socket.prototype, 'send').mockImplementation(() => { sockets.udp += 1; throw new Error('UDP bloqueado no teste'); }),
  );
  return ctx;
}

beforeEach(() => { saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])); });
afterEach(async () => {
  for (const s of spies) s.mockRestore();
  spies = [];
  for (const a of open) await a.close();
  open = [];
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

/** Todas as rotas registradas (metodo + caminho com parametros substituidos), lidas do roteador real. */
function listRoutes(app: FastifyInstance): Array<{ method: string; pattern: string; path: string }> {
  const out: Array<{ method: string; pattern: string; path: string }> = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = line.match(/^((?:│ {3}| {4})*)(?:├── |└── )(\S+)(?: \(([A-Z, ]+)\))?\s*$/);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack[depth] = m[2]!;
    stack.length = depth + 1;
    if (!m[3]) continue;
    const pattern = stack.join('');
    for (const method of m[3].split(',').map((x) => x.trim()).filter(Boolean)) {
      out.push({ method, pattern, path: pattern.replace(/:[A-Za-z0-9_]+/g, 'x1').replace(/\*/g, 'x') });
    }
  }
  return out;
}
const isAllowed = (method: string, pattern: string) => SERVICE_ACCOUNT_ALLOWED_ROUTES.some((r) => r.method === method && r.pattern === pattern);
const body = (r: { body: string }) => { try { return JSON.parse(r.body) as Record<string, unknown>; } catch { return {}; } };

/* ------------------------------------------------------------------ unidade: decisao ------------------------------------------------------------------ */
describe('decisao pura da rota (deny-by-default)', () => {
  const ok = (method: string, url: string, pattern: string | undefined, tool?: string) =>
    decideServiceAccountRoute({ method, url, routePattern: pattern, params: tool === undefined ? {} : { tool } });

  it('lista fechada: exatamente as 4 rotas pos-login (login e publico) e nada mais', () => {
    expect(SERVICE_ACCOUNT_ALLOWED_ROUTES.map((r) => `${r.method} ${r.pattern}`).sort()).toEqual([
      'GET /api/auth/me', 'GET /api/vsi-mcp/status', 'POST /api/auth/logout', 'POST /api/vsi-mcp/tools/:tool',
    ]);
    expect(Object.isFrozen(SERVICE_ACCOUNT_ALLOWED_ROUTES)).toBe(true);
  });

  it('permite as rotas do MCP, com query', () => {
    expect(ok('GET', '/api/auth/me', '/api/auth/me').allowed).toBe(true);
    expect(ok('POST', '/api/auth/logout', '/api/auth/logout').allowed).toBe(true);
    expect(ok('GET', '/api/vsi-mcp/status?x=1', '/api/vsi-mcp/status').allowed).toBe(true);
    for (const t of ['list_vsi', 'get_vsi_details', 'get_vsi_ac_bindings', 'get_vsi_pseudowires', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi', 'compare_vsi_endpoints'])
      expect(ok('POST', `/api/vsi-mcp/tools/${t}`, '/api/vsi-mcp/tools/:tool', t).allowed, t).toBe(true);
  });

  it.each([
    ['sem rota casada', ok('GET', '/api/hosts', undefined), 'NO_ROUTE'],
    ['rota fora da lista', ok('GET', '/api/hosts', '/api/hosts'), 'ROUTE_NOT_ALLOWED'],
    ['aprovacao propria', ok('POST', '/api/vsi-mcp/approvals', '/api/vsi-mcp/approvals'), 'ROUTE_NOT_ALLOWED'],
    ['metodo errado (HEAD)', ok('HEAD', '/api/auth/me', '/api/auth/me'), 'METHOD_NOT_ALLOWED'],
    ['metodo errado (DELETE)', ok('DELETE', '/api/vsi-mcp/status', '/api/vsi-mcp/status'), 'METHOD_NOT_ALLOWED'],
    ['metodo em minuscula', ok('get', '/api/auth/me', '/api/auth/me'), 'METHOD_NOT_ALLOWED'],
    ['ferramenta desconhecida', ok('POST', '/api/vsi-mcp/tools/rm_rf', '/api/vsi-mcp/tools/:tool', 'rm_rf'), 'TOOL_NOT_ALLOWED'],
    ['ferramenta ausente', ok('POST', '/api/vsi-mcp/tools/', '/api/vsi-mcp/tools/:tool', ''), 'TOOL_NOT_ALLOWED'],
    ['caminho codificado (%)', ok('POST', '/api/vsi-mcp/tools/%6Cist_vsi', '/api/vsi-mcp/tools/:tool', 'list_vsi'), 'NON_CANONICAL_PATH'],
    ['barra final', ok('GET', '/api/auth/me/', '/api/auth/me'), 'NON_CANONICAL_PATH'],
    ['barra dupla', ok('GET', '//api/auth/me', '/api/auth/me'), 'NON_CANONICAL_PATH'],
    ['ponto-ponto', ok('POST', '/api/vsi-mcp/tools/list_vsi/../../hosts', '/api/vsi-mcp/tools/:tool', 'list_vsi'), 'NON_CANONICAL_PATH'],
    ['ponto-e-virgula', ok('GET', '/api/auth/me;x=1', '/api/auth/me'), 'NON_CANONICAL_PATH'],
    ['caixa diferente', ok('GET', '/API/auth/me', '/api/auth/me'), 'NON_CANONICAL_PATH'],
  ])('%s => negado', (_n, d, reason) => { expect(d).toEqual({ allowed: false, reason }); });

  it('identidade: username OU id persistente; nada por papel; ids invalidos sao descartados e sinalizados', () => {
    const env = { VSI_MCP_SERVICE_ACCOUNTS: SVC, VSI_MCP_SERVICE_ACCOUNT_IDS: 'cabcdefghij12345, bad id;rm , x' };
    expect(isVsiMcpServiceAccount({ id: 'zzz', username: SVC }, env)).toBe(true); // por username
    expect(isVsiMcpServiceAccount({ id: 'cabcdefghij12345', username: 'renomeada' }, env)).toBe(true); // por id (mesmo renomeada)
    expect(isVsiMcpServiceAccount({ id: 'qualquer-outro-id', username: 'svc-mcp-vsi-outro' }, env)).toBe(false); // nome parecido NAO basta
    expect(isVsiMcpServiceAccount({ id: 'a', username: 'admin' }, {})).toBe(false); // sem configuracao: ninguem e conta de servico
    expect([...vsiMcpServiceAccountIds(env)]).toEqual(['cabcdefghij12345']);
    expect(vsiMcpServiceAccountIdsInvalid(env)).toBe(true);
    expect(vsiMcpServiceAccountIdsInvalid({ VSI_MCP_SERVICE_ACCOUNT_IDS: 'cabcdefghij12345' })).toBe(false);
  });

  it('politica: ids de conta de servico invalidos derrubam a politica (motor nao nasce)', () => {
    const env = { ...POLICY, VSI_MCP_SERVICE_ACCOUNT_IDS: 'bad id;' };
    expect(evaluateVsiMcpPolicy(env).problems).toContain('SERVICE_ACCOUNT_IDS_INVALID');
    expect(evaluateVsiMcpPolicy({ ...POLICY, VSI_MCP_SERVICE_ACCOUNT_IDS: 'cabcdefghij12345' }).ok).toBe(true);
  });

  it('log da recusa carrega somente metodo, rota, motivo e id (sem username/cookie/query/corpo)', () => {
    const f = denialLogFields({ id: 'cabc1234' }, { method: 'POST', routePattern: '/api/hosts' }, 'ROUTE_NOT_ALLOWED');
    expect(Object.keys(f).sort()).toEqual(['event', 'method', 'reason', 'route', 'userId']);
    expect(JSON.stringify(f)).not.toMatch(/cookie|password|token|query/i);
  });
});

/* ------------------------------------------------------------------ app completo ------------------------------------------------------------------ */
describe('app completo: conta de servico', () => {
  it('rotas permitidas funcionam (me, status com estado do bloqueio, ferramentas, logout) e logout revoga a sessao', async () => {
    const c = await setup();
    const me = await c.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c.svc } });
    expect(me.statusCode).toBe(200);
    expect(body(me).user).toMatchObject({ username: SVC, role: 'OPERATOR' });
    const st = await c.app.inject({ method: 'GET', url: '/api/vsi-mcp/status', headers: { cookie: c.svc } });
    expect(st.statusCode).toBe(200);
    expect(body(st).serviceAccountGuard).toEqual({ enforced: true, accounts: 1, ids: 1, callerIsServiceAccount: true });
    expect(body(st).enabled).toBe(true);
    // humano nao e reconhecido como conta de servico no mesmo endpoint
    const stHuman = await c.app.inject({ method: 'GET', url: '/api/vsi-mcp/status', headers: { cookie: c.human } });
    expect((body(stHuman).serviceAccountGuard as Record<string, unknown>).callerIsServiceAccount).toBe(false);
    // ferramenta permitida: passa pelo bloqueio (a resposta vem do motor, nao do bloqueio)
    const tool = await c.app.inject({ method: 'POST', url: '/api/vsi-mcp/tools/list_vsi', headers: { cookie: c.svc }, payload: { hostId: 'host-x' } });
    expect(body(tool).code).not.toBe(SERVICE_ACCOUNT_DENIED_CODE);
    const out = await c.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: c.svc } });
    expect(out.statusCode).toBe(200);
    const after = await c.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c.svc } });
    expect(after.statusCode).toBe(401); // sessao revogada: perde acesso na hora
    expect(sockets).toEqual({ tcp: 0, udp: 0 });
  });

  it('TODAS as rotas registradas (exceto as 4 permitidas), em TODOS os metodos, sao negadas ANTES do handler (inclui as ~71 escritas sem checagem de papel)', async () => {
    const c = await setup();
    const routes = listRoutes(c.app).filter((r) => r.path.startsWith('/api/') && !isAllowed(r.method, r.pattern));
    const writes = routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method));
    console.info(`INVENTARIO rotas=${routes.length} escritas=${writes.length} (excluidas as 4 permitidas)`);
    expect(routes.length).toBeGreaterThan(140); // sanidade: o roteador real foi lido
    expect(writes.length).toBeGreaterThanOrEqual(90);
    const leaks: string[] = [];
    for (const r of routes) {
      if (r.pattern === '/api/auth/login' || r.pattern.startsWith('/api/public/') || r.pattern === '/api/integrations/n8n/mitigation-command') continue; // publicas: sem sessao, fora do escopo da conta
      const res = await c.app.inject({ method: r.method as 'GET', url: r.path, headers: { cookie: c.svc }, ...(['POST', 'PUT', 'PATCH'].includes(r.method) ? { payload: {} } : {}) });
      // HEAD nao tem corpo: so o 403 e verificavel; os demais metodos tem de trazer o codigo do bloqueio central
      const bad = r.method === 'HEAD' ? res.statusCode !== 403 : res.statusCode !== 403 || body(res).code !== SERVICE_ACCOUNT_DENIED_CODE;
      if (bad) leaks.push(`${r.method} ${r.pattern} -> ${res.statusCode}`);
    }
    expect(leaks).toEqual([]);
    expect(sockets).toEqual({ tcp: 0, udp: 0 });
  });

  it('comando de mitigacao, rotas administrativas, aprovacao propria e caminhos indiretos: negados pelo bloqueio', async () => {
    const c = await setup();
    const denied = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: unknown) => {
      const r = await c.app.inject({ method, url, headers: { cookie: c.svc }, ...(payload === undefined ? {} : { payload: payload as object }) });
      return [r.statusCode, body(r).code];
    };
    const D = [403, SERVICE_ACCOUNT_DENIED_CODE];
    expect(await denied('POST', '/api/bgp/mitigation/profiles/p1/command', { action: 'ACTIVATE' })).toEqual(D);
    expect(await denied('POST', '/api/bgp/mitigation/discover', {})).toEqual(D);
    expect(await denied('PATCH', '/api/bgp/mitigation/profiles/p1', { mode: 'AUTO' })).toEqual(D);
    expect(await denied('GET', '/api/users')).toEqual(D);
    expect(await denied('POST', '/api/users', { username: 'x', email: 'x@x.com', name: 'x', password: 'abcdef', role: 'ADMIN' })).toEqual(D);
    expect(await denied('POST', '/api/users/me/password', { currentPassword: 'a', newPassword: 'bbbbbbbb' })).toEqual(D);
    expect(await denied('DELETE', '/api/hosts/h1')).toEqual(D);
    expect(await denied('PUT', '/api/hosts/h1/mpls/ssh-fallback', {})).toEqual(D);
    expect(await denied('POST', '/api/vsi-mcp/approvals', { hostId: 'host-pilot', tool: 'diagnose_vsi', scope: {} })).toEqual(D); // sem autoaprovacao
    // vias indiretas / legadas de diagnostico VSI
    expect(await denied('POST', '/api/vsi-service-diagnostics', { hostId: 'host-pilot' })).toEqual(D);
    expect(await denied('GET', '/api/vsi-service-diagnostics')).toEqual(D);
    expect(await denied('POST', '/api/hosts/host-pilot/mpls/vsis/v1/diagnose', {})).toEqual(D);
    expect(await denied('POST', '/api/hosts/host-pilot/mpls/vsis/v1/diagnostic-approvals', {})).toEqual(D);
    expect(await denied('POST', '/api/integrations/n8n/mitigation-command', {})).not.toEqual(D); // publica (token proprio): nao usa sessao da conta
    expect(sockets).toEqual({ tcp: 0, udp: 0 });
  });

  it('variacoes de caminho/metodo nas rotas permitidas nunca passam (2xx)', async () => {
    const c = await setup();
    const cases: Array<[string, string]> = [
      ['GET', '/api/auth/me/'], ['GET', '//api/auth/me'], ['GET', '/API/auth/me'], ['GET', '/api/auth/me;x=1'], ['HEAD', '/api/auth/me'],
      ['PUT', '/api/auth/me'], ['DELETE', '/api/vsi-mcp/status'], ['POST', '/api/vsi-mcp/status'], ['GET', '/api/vsi-mcp/tools/list_vsi'],
      ['POST', '/api/vsi-mcp/tools/%6Cist_vsi'], ['POST', '/api/vsi-mcp/tools/list_vsi/'], ['POST', '/api/vsi-mcp/tools/unknown_tool'],
      ['POST', '/api/vsi-mcp/tools/list_vsi/../../hosts'], ['POST', '/api/vsi-mcp/tools/list_vsi%2F..%2F..%2Fhosts'], ['POST', '/api/vsi-mcp/tools/'],
      ['GET', '/api/vsi-mcp/approvals'], ['PATCH', '/api/auth/logout'], ['GET', '/api/auth/login'],
    ];
    for (const [method, url] of cases) {
      const r = await c.app.inject({ method: method as 'GET', url, headers: { cookie: c.svc }, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(r.statusCode >= 400, `${method} ${url} -> ${r.statusCode}`).toBe(true);
    }
    expect(sockets).toEqual({ tcp: 0, udp: 0 });
  });

  it('F1A: a ferramenta e permitida pelo bloqueio, mas a politica do VSI recusa o host excluido (nenhum SSH)', async () => {
    const c = await setup();
    const r = await c.app.inject({ method: 'POST', url: '/api/vsi-mcp/tools/diagnose_vsi', headers: { cookie: c.svc }, payload: { hostId: F1A, vsiName: 'VSI-1' } });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(body(r).code).not.toBe(SERVICE_ACCOUNT_DENIED_CODE);
    expect(r.statusCode).not.toBe(200);
    expect(sockets).toEqual({ tcp: 0, udp: 0 });
  });

  it('conta DESABILITADA perde acesso imediatamente (mesmo cookie ja emitido); reabilitada, volta', async () => {
    const c = await setup();
    expect((await c.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c.svc } })).statusCode).toBe(200);
    const off = await c.app.inject({ method: 'PATCH', url: `/api/users/${c.svcId}`, headers: { cookie: c.admin }, payload: { enabled: false } });
    expect(off.statusCode).toBe(200);
    for (const [m, u] of [['GET', '/api/auth/me'], ['GET', '/api/vsi-mcp/status'], ['POST', '/api/vsi-mcp/tools/list_vsi'], ['GET', '/api/hosts']] as const)
      expect((await c.app.inject({ method: m, url: u, headers: { cookie: c.svc }, ...(m === 'POST' ? { payload: {} } : {}) })).statusCode, `${m} ${u}`).toBe(401);
    expect((await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: SVC, password: 'sintetica-123' } })).statusCode).toBe(401); // nem login
    await c.app.inject({ method: 'PATCH', url: `/api/users/${c.svcId}`, headers: { cookie: c.admin }, payload: { enabled: true } });
    expect((await c.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c.svc } })).statusCode).toBe(200);
  });

  it('identidade por id persistente: so o id configurado (conta "renomeada" no ambiente) continua restrita; username so tambem restringe', async () => {
    const onlyId = await setup({ VSI_MCP_SERVICE_ACCOUNTS: 'nome-que-nao-existe', VSI_MCP_EXECUTOR_ACCOUNTS: 'nome-que-nao-existe' });
    const r1 = await onlyId.app.inject({ method: 'GET', url: '/api/hosts', headers: { cookie: onlyId.svc } });
    expect([r1.statusCode, body(r1).code]).toEqual([403, SERVICE_ACCOUNT_DENIED_CODE]);
    await onlyId.app.close(); open = open.filter((a) => a !== onlyId.app);
    for (const k of ENV_KEYS) delete process.env[k];
    const onlyName = await setup({ VSI_MCP_SERVICE_ACCOUNT_IDS: '' });
    const r2 = await onlyName.app.inject({ method: 'GET', url: '/api/hosts', headers: { cookie: onlyName.svc } });
    expect([r2.statusCode, body(r2).code]).toEqual([403, SERVICE_ACCOUNT_DENIED_CODE]);
  });
});

/* ------------------------------------------------------------------ operadores humanos preservados ------------------------------------------------------------------ */
describe('operadores humanos: comportamento IDENTICO com e sem o bloqueio configurado', () => {
  const PROBES: Array<['GET' | 'POST' | 'PATCH' | 'DELETE', string, unknown]> = [
    ['GET', '/api/auth/me', undefined], ['GET', '/api/hosts', undefined], ['GET', '/api/maps', undefined], ['POST', '/api/hosts', {}],
    ['DELETE', '/api/hosts/x1', undefined], ['PATCH', '/api/maps/x1', {}], ['POST', '/api/bgp/mitigation/discover', {}], ['PATCH', '/api/bgp/mitigation/profiles/x1', {}],
    ['POST', '/api/bgp/mitigation/profiles/x1/command', {}], ['GET', '/api/vsi-mcp/status', undefined], ['POST', '/api/vsi-mcp/tools/list_vsi', { hostId: 'host-x' }],
    ['POST', '/api/physical/sites', {}], ['GET', '/api/users', undefined],
  ];
  async function statuses(env: Record<string, string>, who: 'human' | 'other' | 'viewer' | 'admin'): Promise<Array<number | undefined>> {
    const c = await setup(env);
    const out: Array<number | undefined> = [];
    for (const [m, u, p] of PROBES) {
      const r = await c.app.inject({ method: m, url: u, headers: { cookie: c[who] }, ...(p === undefined ? {} : { payload: p as object }) });
      expect(body(r).code, `${who} ${m} ${u}`).not.toBe(SERVICE_ACCOUNT_DENIED_CODE);
      out.push(r.statusCode);
    }
    await c.app.close(); open = open.filter((a) => a !== c.app);
    return out;
  }

  it('OPERATOR humano, OPERATOR de nome parecido, VIEWER e ADMIN: mesmos status com o bloqueio ligado e desligado', async () => {
    for (const who of ['human', 'other', 'viewer', 'admin'] as const) {
      const on = await statuses({}, who);
      const off = await statuses({ VSI_MCP_SERVICE_ACCOUNTS: '', VSI_MCP_SERVICE_ACCOUNT_IDS: '', VSI_MCP_EXECUTOR_ACCOUNTS: '', VSI_MCP_ENABLED: '' }, who);
      expect(on, who).toEqual(off);
    }
  });
});

/* ------------------------------------------------------------------ WebSocket / upgrade ------------------------------------------------------------------ */
describe('WebSocket / upgrade', () => {
  it('um pedido de upgrade (com a sessao da conta de servico) nao vira 101: a conexao e encerrada', async () => {
    const c = await setup();
    // restaura sockets reais so para este teste (o servidor escuta em loopback)
    for (const s of spies) s.mockRestore();
    spies = [];
    await c.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (c.app.server.address() as net.AddressInfo).port;
    const result = await new Promise<string>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`GET /api/vsi-mcp/status HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: ${c.svc}\r\n\r\n`);
      });
      let data = '';
      sock.on('data', (d) => { data += d.toString(); });
      sock.on('close', () => resolve(data));
      sock.on('error', () => resolve(data));
      setTimeout(() => { sock.destroy(); resolve(data); }, 3000);
    });
    expect(result).not.toContain('101 Switching Protocols');
  });
});
