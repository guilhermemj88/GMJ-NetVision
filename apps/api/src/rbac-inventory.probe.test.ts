import { writeFileSync } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from './app';

/**
 * SONDA OPCIONAL (so roda com RBAC_INVENTORY_OUT=<arquivo.json>): inventario EMPIRICO de RBAC das rotas de escrita do app real
 * (auth real, repositorios demo sinteticos, nenhum socket). Para cada rota de escrita envia corpo vazio com a sessao de VIEWER e de
 * OPERATOR e registra o status. NAO altera nada; serve ao relatorio de achado de seguranca (rotas sem checagem de papel).
 * Classificacao para VIEWER: 401/403 => barrado; 400/422 => INDETERMINADO (validacao antes do papel); demais => ALCANCADO (handler executou).
 */
vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });
const OUT = process.env.RBAC_INVENTORY_OUT;

function routes(app: FastifyInstance): Array<{ method: string; pattern: string; path: string }> {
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
    for (const method of m[3].split(',').map((x) => x.trim()).filter(Boolean))
      out.push({ method, pattern, path: pattern.replace(/:[A-Za-z0-9_]+/g, 'x1').replace(/\*/g, 'x') });
  }
  return out;
}
const cookieOf = (h: unknown): string => {
  const raw = (h as Record<string, unknown>)['set-cookie'];
  return String((Array.isArray(raw) ? raw : [raw]).find((v) => typeof v === 'string' && v.startsWith('netvision_session=')) ?? '').split(';')[0] ?? '';
};

describe.skipIf(!OUT)('inventario empirico de RBAC (sonda)', () => {
  it('escritas por papel', async () => {
    const app = await buildApp({ requireAuth: true });
    const login = async (u: string, p: string) => cookieOf((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: u, password: p } })).headers);
    const admin = await login('admin', 'admin');
    for (const role of ['OPERATOR', 'VIEWER'] as const)
      await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: admin }, payload: { username: `p-${role}`, email: `${role}@p.local`, name: role, password: 'sintetica-123', role } });
    const cookies = { VIEWER: await login('p-VIEWER', 'sintetica-123'), OPERATOR: await login('p-OPERATOR', 'sintetica-123') };
    const spies = [
      vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function () { throw new Error('TCP bloqueado'); }),
      vi.spyOn(dgram.Socket.prototype, 'send').mockImplementation(() => { throw new Error('UDP bloqueado'); }),
    ];
    const rows: Array<Record<string, unknown>> = [];
    for (const r of routes(app).filter((x) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(x.method) && x.path.startsWith('/api/') && !['/api/auth/logout', '/api/auth/login'].includes(x.pattern))) {
      const call = async (cookie: string) => (await app.inject({ method: r.method as 'POST', url: r.path, headers: { cookie }, ...(r.method === 'DELETE' ? {} : { payload: {} }) })).statusCode;
      const viewer = await call(cookies.VIEWER);
      const operator = await call(cookies.OPERATOR);
      const cls = viewer === 401 || viewer === 403 ? 'BARRADO_VIEWER' : viewer === 400 || viewer === 422 ? 'INDETERMINADO' : 'ALCANCADO_VIEWER';
      rows.push({ method: r.method, pattern: r.pattern, viewer, operator, classe: cls });
    }
    for (const s of spies) s.mockRestore();
    writeFileSync(OUT!, JSON.stringify(rows, null, 2));
    await app.close();
    expect(rows.length).toBeGreaterThan(50);
  });
});
