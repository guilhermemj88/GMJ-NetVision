import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app';

/**
 * Provisionamento/rotacao/revogacao das credenciais do MCP dedicado (deploy/mcp-vsi/mcp-vsi-credentials.sh) contra as
 * ROTAS REAIS de usuarios da API (buildApp com autenticacao; repositorio de demonstracao em memoria; nenhum banco, nenhum
 * equipamento, nenhuma conta real). O ADMIN de demonstracao e o proprio do buildApp.
 */
const SCRIPT = resolve(__dirname, '..', '..', '..', 'deploy', 'mcp-vsi', 'mcp-vsi-credentials.sh');
const hasTools = spawnSync('bash', ['-c', 'command -v python3']).status === 0;
const posix = process.platform !== 'win32';

let app: FastifyInstance;
let port = 0;
let dir = '';
const cred = () => join(dir, 'cred');
// ASSINCRONO de proposito: a API (buildApp) roda neste mesmo processo; spawnSync bloquearia o laco de eventos e a API nao responderia.
const run = (args: string[], stdin = 'admin\nadmin\n', env: Record<string, string> = {}) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun) => {
    const child = spawn('bash', [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', NETVISION_API_URL: `http://127.0.0.1:${port}`, MCP_VSI_CRED_DIR: cred(), NO_SYSTEMCTL: '1', ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), 45_000);
    child.on('close', (status) => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
    child.stdin.end(stdin);
  });
const read = (f: string) => readFileSync(join(cred(), f), 'utf8');

async function login(username: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: username, password } });
  const cookie = String(r.headers['set-cookie'] ?? '').split(';')[0] ?? '';
  return { status: r.statusCode, cookie };
}
const me = async (cookie: string) => (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode;

describe.skipIf(!hasTools)('mcp-vsi-credentials.sh contra as rotas reais de usuarios', () => {
  // bcrypt + varios logins por execucao do script: tempo folgado (nao e teste de desempenho)
  vi.setConfig({ testTimeout: 90_000 });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'vsi-cred-'));
    app = await buildApp({ requireAuth: true });
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as { port: number }).port;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sem --execute: apenas o PLANO; nenhuma conta criada, nenhum arquivo escrito', async () => {
    const r = await run(['provision']);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('PLANO');
    expect(existsSync(cred())).toBe(false);
    const adm = await login('admin', 'admin');
    const users = (await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: adm.cookie } })).json() as Array<{ username: string }>;
    expect(users.some((u) => u.username === 'svc-mcp-vsi')).toBe(false);
  });

  it('exige ADMIN: credenciais de nao-ADMIN ou invalidas sao recusadas e nada e criado', async () => {
    expect((await run(['provision', '--execute'], 'admin\nsenha-errada\n')).status).not.toBe(0);
    expect(existsSync(join(cred(), 'api-password'))).toBe(false);
  });

  it('provision: cria a conta OPERATOR pela API oficial e grava credenciais sem exibir valores', async () => {
    const r = await run(['provision', '--execute']);
    expect(r.status, r.stderr).toBe(0);
    const password = read('api-password');
    const token = read('client-token');
    expect(password).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(token).toMatch(/^[A-Za-z0-9]{48}$/);
    expect(read('client-token-next')).toBe('');
    for (const secret of [password, token]) {
      expect(r.stdout).not.toContain(secret);
      expect(r.stderr).not.toContain(secret);
    }
    if (posix) for (const f of ['api-password', 'client-token', 'client-token-next']) expect((statSync(join(cred(), f)).mode & 0o077), f).toBe(0);
    // a conta existe, autentica e e OPERATOR (nunca ADMIN)
    const l = await login('svc-mcp-vsi', password);
    expect(l.status).toBe(200);
    const body = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: l.cookie } })).json() as { user: { role: string } };
    expect(body.user.role).toBe('OPERATOR');
    // OPERATOR de servico nao administra usuarios
    expect((await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: l.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: l.cookie }, payload: { username: 'x-escalada', email: 'x@x.com', name: 'x', password: 'abcdef12', role: 'ADMIN' } })).statusCode).toBe(403);
  });

  it('provision de novo: recusa sobrescrever credencial existente', async () => {
    const before = read('api-password');
    const r = await run(['provision', '--execute']);
    expect(r.status).not.toBe(0);
    expect(read('api-password')).toBe(before);
  });

  it('o ADMIN nao pode ser a conta de servico: login com a conta OPERATOR nao serve como ADMIN do script', async () => {
    const r = await run(['rotate-password', '--execute'], `svc-mcp-vsi\n${read('api-password')}\n`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/nao e ADMIN/);
  });

  it('rotate-password: nova senha autentica, a antiga deixa de valer, valor nao e exibido', async () => {
    const oldPass = read('api-password');
    const r = await run(['rotate-password', '--execute']);
    expect(r.status, r.stderr).toBe(0);
    const newPass = read('api-password');
    expect(newPass).not.toBe(oldPass);
    expect(r.stdout + r.stderr).not.toContain(newPass);
    expect((await login('svc-mcp-vsi', oldPass)).status).toBe(401);
    expect((await login('svc-mcp-vsi', newPass)).status).toBe(200);
  });

  it('rotacao de token: begin grava o slot; commit promove e esvazia; begin duplo e recusado', async () => {
    const current = read('client-token');
    expect((await run(['rotate-token-begin', '--execute'])).status).toBe(0);
    const next = read('client-token-next');
    expect(next).toMatch(/^[A-Za-z0-9]{48}$/);
    expect(next).not.toBe(current);
    expect((await run(['rotate-token-begin', '--execute'])).status).not.toBe(0);
    expect((await run(['rotate-token-commit', '--execute'])).status).toBe(0);
    expect(read('client-token')).toBe(next);
    expect(read('client-token-next')).toBe('');
    expect((await run(['rotate-token-commit', '--execute'])).status).not.toBe(0);
  });

  it('revoke: conta desabilitada (sessao ativa invalidada na hora, novo login recusado) e credenciais removidas', async () => {
    const pass = read('api-password');
    const live = await login('svc-mcp-vsi', pass);
    expect(await me(live.cookie)).toBe(200);
    const r = await run(['revoke', '--execute']);
    expect(r.status, r.stderr).toBe(0);
    expect(await me(live.cookie)).toBe(401); // sessao que ja existia deixa de valer imediatamente
    expect((await login('svc-mcp-vsi', pass)).status).toBe(401);
    for (const f of ['api-password', 'client-token', 'client-token-next']) expect(existsSync(join(cred(), f)), f).toBe(false);
  });
});
