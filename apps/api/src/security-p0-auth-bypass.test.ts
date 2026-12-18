import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app';

/**
 * P0-3 (30/11/2026): o hook global decidia pela URL CRUA e o roteador decodifica/normaliza antes de casar a rota.
 * App REAL (autenticacao real, repositorios demo), por SOCKET: a forma absoluta (`GET http://x/api/...`) nao existe em `inject`.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
let app: FastifyInstance;
let port = 0;

const raw = (method: string, target: string, body?: string) =>
  new Promise<number>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () =>
      socket.write(
        `${method} ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n` +
          (body === undefined ? '\r\n' : `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`),
      ),
    );
    let data = '';
    socket.on('data', (chunk) => (data += chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
  });

/** Toda forma de escrever o MESMO caminho que ja chegou (ou poderia chegar) ao roteador. */
const variants = (path: string): string[] => {
  const tail = path.slice('/api'.length);
  return [
    path, `/%61pi${tail}`, `/a%70i${tail}`, `/ap%69${tail}`, `/%61%70%69${tail}`, `http://x${path}`, `https://x${path}`, `HTTP://x${path}`,
    `http://x/%61pi${tail}`, `/%2561pi${tail}`, `/${path}`, `/./api${tail}`, `/x/..${path}`, `/API${tail}`, `/%2fapi${tail}`, `${path}/`,
    `${path}?a=/api/public/`, `/api/public/..${tail}`, `/api/public/%2e%2e${tail}`,
  ];
};

beforeAll(async () => {
  app = await buildApp({ requireAuth: true });
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => app?.close());

/** Todas as rotas registradas (metodo + padrao), lidas do roteador do proprio app. */
const registered = (): Array<{ method: string; pattern: string }> => {
  const out: Array<{ method: string; pattern: string }> = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = line.match(/^((?:│ {3}| {4})*)(?:├── |└── )(\S+)(?: \(([A-Z, ]+)\))?\s*$/);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack[depth] = m[2]!;
    stack.length = depth + 1;
    if (m[3]) for (const method of m[3].split(',').map((x) => x.trim())) out.push({ method, pattern: stack.join('') });
  }
  return out;
};
const PUBLIC = [/^\/api\/auth\/login$/, /^\/api\/public\//, /^\/api\/integrations\/n8n\/mitigation-command$/];

describe('P0-3: nenhuma forma de escrever o caminho contorna a autenticacao', () => {
  it.each(variants('/api/hosts'))('GET %s sem sessao nunca devolve dados', async (target) => {
    expect([400, 401, 404]).toContain(await raw('GET', target));
  });

  it('TODAS as rotas protegidas registradas, em TODAS as variantes: so 400/401/404 e o handler nunca roda', async () => {
    const routes = registered().filter((r) => r.method !== 'OPTIONS' && r.method !== 'HEAD' && r.pattern.startsWith('/api/') && !PUBLIC.some((p) => p.test(r.pattern)));
    expect(routes.length).toBeGreaterThan(120);
    const leaked: string[] = [];
    for (const r of routes) {
      const path = r.pattern.replace(/:[A-Za-z0-9_]+/g, 'x1').replace(/\*/g, 'x');
      for (const target of [`/%61pi${path.slice(4)}`, `http://x${path}`]) {
        const status = await raw(r.method, target, r.method === 'GET' ? undefined : r.method === 'DELETE' ? undefined : '{}');
        if (status !== 401) leaked.push(`${r.method} ${r.pattern} via ${target.slice(0, 9)} -> ${status}`);
      }
    }
    expect(leaked).toEqual([]);
  });

  it('rotas publicas continuam publicas (acesso legitimo preservado)', async () => {
    expect(await raw('GET', '/health')).toBe(200);
    expect(await raw('GET', '/ready')).toBe(200);
    expect([400, 401]).toContain(await raw('POST', '/api/auth/login', '{"usernameOrEmail":"nao","password":"existe"}'));
    expect(await raw('GET', '/api/public/view/token-inexistente')).toBe(404);
    expect([400, 401, 403, 503]).toContain(await raw('POST', '/api/integrations/n8n/mitigation-command', '{}'));
    expect(await raw('GET', '/media/snapshot/x')).not.toBe(200);
  });
});

/** Operacoes destrutivas com dados SINTETICOS: o contorno nunca apaga, altera nem cria; a sessao legitima continua podendo. */
describe('P0-3: escrita e RBAC por caminho ambiguo', () => {
  const forms = (path: string) => [`/%61pi${path.slice(4)}`, `/a%70i${path.slice(4)}`, `/%61%70%69${path.slice(4)}`, `http://x${path}`, `https://x${path}`, `http://x/%61pi${path.slice(4)}`];
  const login = async (u: string, p: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: u, password: p } });
    return String([r.headers['set-cookie']].flat().find((c) => String(c).startsWith('netvision_session='))).split(';')[0]!;
  };
  const list = async (cookie: string) => (await app.inject({ method: 'GET', url: '/api/hosts', headers: { cookie } })).json<Array<{ id: string; notes: string }>>();

  it('DELETE, PATCH e POST sem sessao por qualquer forma: 401 e nada muda no repositorio', async () => {
    const cookie = await login('admin', 'admin');
    const before = JSON.stringify((await list(cookie)).map((h) => [h.id, h.notes]));
    const id = (await list(cookie))[0]!.id;
    for (const target of forms(`/api/hosts/${id}`)) {
      expect([target, await raw('DELETE', target)]).toEqual([target, 401]);
      expect([target, await raw('PATCH', target, '{"notes":"INVADIDO"}')]).toEqual([target, 401]);
    }
    for (const [m, p] of [['POST', `/api/hosts/${id}/poll`], ['POST', '/api/users'], ['POST', '/api/hosts/import/zabbix/preview'], ['POST', '/api/topology/lldp/apply'], ['POST', '/api/bgp/mitigation/profiles/x/command'], ['POST', `/api/hosts/${id}/bgp/discover`], ['POST', `/api/hosts/${id}/test/ssh`], ['DELETE', '/api/maps/x']] as const)
      for (const target of forms(p)) expect([m, target, await raw(m, target, m === 'DELETE' ? undefined : '{}')]).toEqual([m, target, 401]);
    expect(JSON.stringify((await list(cookie)).map((h) => [h.id, h.notes]))).toBe(before);
  });

  it('VIEWER nao ganha papel por caminho ambiguo: mesma resposta do caminho canonico', async () => {
    const admin = await login('admin', 'admin');
    await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: admin }, payload: { username: 'v-p0', email: 'v-p0@t.local', name: 'v', password: 'sintetica-123', role: 'VIEWER' } });
    const cookie = await login('v-p0', 'sintetica-123');
    for (const [method, path, payload] of [['GET', '/api/users', undefined], ['POST', '/api/users', {}], ['POST', '/api/alarm-rules', {}], ['POST', '/api/media/integrations', {}], ['POST', '/api/physical/sites', {}]] as const) {
      const ask = async (url: string) => (await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })).statusCode;
      expect([path, await ask(path)]).toEqual([path, 403]);
      expect([path, await ask(`/%61pi${path.slice(4)}`)]).toEqual([path, 403]);
    }
  });

  it('sessao legitima continua funcionando no caminho canonico', async () => {
    const cookie = await login('admin', 'admin');
    for (const url of ['/api/hosts', '/api/maps', '/api/bgp', '/api/alarms', '/api/alert-center', '/api/physical', '/api/auth/me', '/api/users', '/api/diagnostics/status', '/api/vsi-mcp/status'])
      expect([url, (await app.inject({ method: 'GET', url, headers: { cookie } })).statusCode < 400]).toEqual([url, true]);
  });

  it('toda rota registrada fora da lista publica exige sessao, inclusive fora de /api', async () => {
    const open: string[] = [];
    for (const r of registered().filter((x) => !['OPTIONS', 'HEAD'].includes(x.method))) {
      const status = (await app.inject({ method: r.method as 'GET', url: r.pattern.replace(/:[A-Za-z0-9_]+/g, 'x1').replace(/\*/g, 'x') })).statusCode;
      if (status !== 401) open.push(`${r.method} ${r.pattern}`);
    }
    expect(open.sort()).toEqual(['GET /api/public/snapshot/:token', 'GET /api/public/view/:token', 'GET /api/public/view/:token/hosts/:hostId/mpls', 'GET /api/public/view/:token/hosts/:hostId/mpls/events', 'GET /health', 'GET /ready', 'GET /media/snapshot/:token', 'POST /api/auth/login', 'POST /api/integrations/n8n/mitigation-command'].sort());
  });
});
