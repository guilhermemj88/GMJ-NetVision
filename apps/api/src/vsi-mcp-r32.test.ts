import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZodError } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { vsiMcpExecutorAllowed } from './infrastructure/mpls/vsi-mcp/access-profile';
import { createVsiMcpEngine } from './infrastructure/mpls/vsi-mcp/engine';
import type { VsiMcpLiveCollector } from './infrastructure/mpls/vsi-mcp/live-collector';
import { evaluateVsiMcpPolicy } from './infrastructure/mpls/vsi-mcp/policy';
import { VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import { registerVsiMcpRoutes } from './vsi-mcp-routes';
import { registerVsiServiceDiagnosticRoutes } from './vsi-service-diagnostic-routes';
import { VsiServiceDiagnosticService } from './infrastructure/mpls/vsi-service/service';

/**
 * R3.2: politica OBRIGATORIA com o motor habilitado (falha fechada), ADMIN nunca executa, via indireta sob as mesmas
 * regras e CANCELAMENTO efetivo (desconexao do cliente aborta a coleta). Tudo sintetico; nenhum SSH/banco/equipamento.
 */
const PILOT = 'host-pilot';
const F1A = 'host-f1a';
const GOOD: NodeJS.ProcessEnv = {
  VSI_MCP_ENABLED: 'true',
  VSI_MCP_ACCESS_FILE: '/etc/netvision/vsi-mcp-profiles.json',
  VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_DENIED_HOST_IDS: F1A,
};
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'vsi-r32-'));
  dirs.push(d);
  return d;
};
const user = (role: AuthUser['role'], username: string): AuthUser => ({ id: `id-${username}`, username, role }) as AuthUser;
const noopLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const hosts = { getHost: async (id: string) => ({ id, name: id }) as unknown as HostRecord, getDecryptedSshCredentials: vi.fn(async () => ({ password: 'x' })) };

describe('politica obrigatoria com o motor habilitado (falha fechada)', () => {
  it('desligado: nada a avaliar; ligado e completo: ok', () => {
    expect(evaluateVsiMcpPolicy({})).toMatchObject({ enabled: false, ok: false, problems: [] });
    expect(evaluateVsiMcpPolicy(GOOD)).toMatchObject({ enabled: true, ok: true, problems: [] });
  });

  it.each([
    ['sem arquivo de perfis', { VSI_MCP_ACCESS_FILE: '' }, 'ACCESS_FILE_MISSING'],
    ['sem executor', { VSI_MCP_EXECUTOR_ACCOUNTS: '', VSI_MCP_SERVICE_ACCOUNTS: '' }, 'EXECUTOR_ACCOUNTS_MISSING'],
    ['executor com username invalido', { VSI_MCP_EXECUTOR_ACCOUNTS: 'a b;c', VSI_MCP_SERVICE_ACCOUNTS: 'a b;c' }, 'EXECUTOR_ACCOUNTS_INVALID'],
    ['executores demais', { VSI_MCP_EXECUTOR_ACCOUNTS: 'u1aaa,u2aaa,u3aaa,u4aaa,u5aaa', VSI_MCP_SERVICE_ACCOUNTS: 'u1aaa,u2aaa,u3aaa,u4aaa,u5aaa' }, 'EXECUTOR_ACCOUNTS_INVALID'],
    ['sem hosts excluidos', { VSI_MCP_DENIED_HOST_IDS: '' }, 'DENIED_HOST_IDS_MISSING'],
    ['host excluido invalido', { VSI_MCP_DENIED_HOST_IDS: 'id invalido; rm' }, 'DENIED_HOST_IDS_INVALID'],
    ['executor que nao e conta de servico', { VSI_MCP_SERVICE_ACCOUNTS: 'outra-conta' }, 'EXECUTORS_NOT_SERVICE_ACCOUNTS'],
  ] as const)('%s => problema %s e motor NAO criado', (_n, over, code) => {
    const env = { ...GOOD, ...over };
    expect(evaluateVsiMcpPolicy(env).problems).toContain(code);
    const log = noopLog();
    const engine = createVsiMcpEngine({ env, hosts, mpls: { listVsis: async () => [] }, approvals: new VsiDiagnosticApprovalStore(tmp()), log });
    expect(engine.tools).toBeNull();
    expect(engine.broker).toBeNull();
    expect(log.error).toHaveBeenCalledTimes(1);
    // o log carrega so CODIGOS, nunca valores de configuracao
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('svc-mcp-vsi');
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(F1A);
  });

  it('flag ausente: motor nao existe e nao ha log de erro; flag + politica ok: broker e tools existem', () => {
    const log = noopLog();
    const off = createVsiMcpEngine({ env: {}, hosts, mpls: { listVsis: async () => [] }, approvals: new VsiDiagnosticApprovalStore(tmp()), log });
    expect(off.tools).toBeNull();
    expect(log.error).not.toHaveBeenCalled();
    const on = createVsiMcpEngine({ env: GOOD, hosts, mpls: { listVsis: async () => [] }, approvals: new VsiDiagnosticApprovalStore(tmp()), log });
    expect(on.tools).not.toBeNull();
    expect(on.broker).not.toBeNull();
  });

  it('rotas: flag ligada + politica incompleta => /status enabled:false com reason; ferramentas e aprovacao 503; nenhuma credencial aberta', async () => {
    const env = { ...GOOD, VSI_MCP_DENIED_HOST_IDS: '' };
    const approvals = new VsiDiagnosticApprovalStore(tmp());
    const engine = createVsiMcpEngine({ env, hosts, mpls: { listVsis: async () => [] }, approvals, log: noopLog() });
    const server = Fastify();
    registerVsiMcpRoutes(server, engine.tools, async () => user('ADMIN', 'admin'), approvals, env);
    registerVsiServiceDiagnosticRoutes(server, null, null, async () => user('OPERATOR', 'svc-mcp-vsi'), { ...env, VSI_SERVICE_DIAGNOSTIC_ENABLED: 'true' });
    await server.ready();
    const status = await server.inject({ method: 'GET', url: '/api/vsi-mcp/status' });
    expect(status.json()).toMatchObject({ enabled: false, reason: 'POLICY_INCOMPLETE', liveSessions: 0 });
    for (const url of ['/api/vsi-mcp/approvals', '/api/vsi-mcp/tools/diagnose_vsi', '/api/vsi-service-diagnostics']) {
      const r = await server.inject({ method: 'POST', url, payload: {} });
      expect(r.statusCode, url).toBe(503);
    }
    expect(hosts.getDecryptedSshCredentials).not.toHaveBeenCalled();
  });
});

describe('ADMIN nunca executa (mesmo listado) e a via indireta segue as mesmas regras', () => {
  it('executor = conta listada E papel OPERATOR', () => {
    expect(vsiMcpExecutorAllowed({ username: 'svc-mcp-vsi', role: 'OPERATOR' }, GOOD)).toBe(true);
    expect(vsiMcpExecutorAllowed({ username: 'svc-mcp-vsi', role: 'ADMIN' }, GOOD)).toBe(false); // listado, mas ADMIN
    expect(vsiMcpExecutorAllowed({ username: 'outro', role: 'OPERATOR' }, GOOD)).toBe(false);
    expect(vsiMcpExecutorAllowed({ username: 'admin', role: 'ADMIN' }, GOOD)).toBe(false);
  });

  it('ferramentas e servico multi-PE: ADMIN listado e OPERATOR humano recebem 403; so o executor chega ao motor', async () => {
    const approvals = new VsiDiagnosticApprovalStore(tmp());
    const live: VsiMcpLiveCollector = { collect: vi.fn(async () => { throw new Error('nao deve chegar'); }) };
    const engine = createVsiMcpEngine({ env: GOOD, hosts, mpls: { listVsis: async () => [] }, approvals, log: noopLog() });
    // troca o coletor por um duble contador mantendo TODA a politica real
    const tools = new VsiMcpTools({
      hosts, mpls: { listVsis: async () => [] }, live, consumeApproval: () => undefined, audit: () => {},
      executorAllowed: (op) => vsiMcpExecutorAllowed(op, GOOD), hostDenied: (id) => id === F1A,
    });
    expect(engine.tools).not.toBeNull();
    const service = new VsiServiceDiagnosticService({ hosts, mpls: { listVsis: async () => [] }, tools, engineVersion: 't' });
    for (const who of [user('ADMIN', 'svc-mcp-vsi'), user('OPERATOR', 'joao'), user('ADMIN', 'admin')]) {
      const server = Fastify();
      server.setErrorHandler((e, _q, r) => (e instanceof ZodError ? r.code(400).send({}) : r.code(500).send({ message: String(e) })));
      registerVsiMcpRoutes(server, tools, async () => who, approvals, GOOD);
      registerVsiServiceDiagnosticRoutes(server, service, null, async () => who, { ...GOOD, VSI_SERVICE_DIAGNOSTIC_ENABLED: 'true' });
      await server.ready();
      const a = await server.inject({ method: 'POST', url: '/api/vsi-mcp/tools/diagnose_vsi', payload: { hostId: PILOT, vsiName: 'V', approvalId: '11111111-1111-4111-8111-111111111111' } });
      const b = await server.inject({ method: 'POST', url: '/api/vsi-service-diagnostics', payload: { vsiName: 'V', endpoints: [{ hostId: PILOT, approvalId: '11111111-1111-4111-8111-111111111111' }] } });
      expect([a.statusCode, b.statusCode], who.username + who.role).toEqual([403, 403]);
    }
    expect(live.collect).not.toHaveBeenCalled();
  });
});

describe('cancelamento efetivo: desconexao do cliente aborta a coleta e o status prova quando nao ha sessao ativa', () => {
  it('rota de ferramentas: cliente HTTP desconecta => sinal abortado chega ao coletor; liveSessions volta a 0', async () => {
    const approvals = new VsiDiagnosticApprovalStore(tmp());
    let active = 0;
    let sawAbort = false;
    const live: VsiMcpLiveCollector = {
      activeSessions: () => active,
      preflight: async () => undefined,
      maxInterfaces: async () => 8,
      collect: async (_h, _ops, opts) => {
        active++;
        try {
          await new Promise<void>((_res, rej) => {
            opts.signal.addEventListener('abort', () => { sawAbort = true; rej(new Error('abortado')); }, { once: true });
          });
          throw new Error('inalcancavel');
        } finally {
          active--;
        }
      },
    };
    const tools = new VsiMcpTools({
      hosts, mpls: { listVsis: async () => [] }, live, consumeApproval: () => undefined, audit: () => {},
      executorAllowed: (op) => vsiMcpExecutorAllowed(op, GOOD), hostDenied: () => false, deadlineMs: 20_000,
    });
    const server = Fastify();
    registerVsiMcpRoutes(server, tools, async () => user('OPERATOR', 'svc-mcp-vsi'), approvals, GOOD);
    await server.listen({ host: '127.0.0.1', port: 0 });
    const port = (server.server.address() as { port: number }).port;
    try {
      const ac = new AbortController();
      const pending = fetch(`http://127.0.0.1:${port}/api/vsi-mcp/tools/list_vsi`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ac.signal,
        body: JSON.stringify({ hostId: PILOT, source: 'LIVE', probe: 'VERSION', approvalId: '11111111-1111-4111-8111-111111111111' }),
      }).catch(() => null);
      for (let i = 0; i < 40 && active === 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(active).toBe(1);
      expect((await (await fetch(`http://127.0.0.1:${port}/api/vsi-mcp/status`)).json()) as { liveSessions: number }).toMatchObject({ liveSessions: 1 });
      ac.abort();
      await pending;
      for (let i = 0; i < 40 && active > 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(sawAbort).toBe(true);
      expect(active).toBe(0);
      expect((await (await fetch(`http://127.0.0.1:${port}/api/vsi-mcp/status`)).json()) as { liveSessions: number }).toMatchObject({ liveSessions: 0 });
    } finally {
      await server.close();
    }
  });

  it('resposta normal (HTTP real, coleta de 300 ms) NAO e tratada como cancelamento: nenhum aborto espurio', async () => {
    const approvals = new VsiDiagnosticApprovalStore(tmp());
    let aborted = false;
    const live: VsiMcpLiveCollector = {
      preflight: async () => undefined,
      collect: async (_h, _ops, opts) => {
        opts.signal.addEventListener('abort', () => (aborted = true));
        await new Promise((r) => setTimeout(r, 300));
        throw new Error('falha controlada');
      },
    };
    const tools = new VsiMcpTools({ hosts, mpls: { listVsis: async () => [] }, live, consumeApproval: () => undefined, audit: () => {} });
    const server = Fastify();
    registerVsiMcpRoutes(server, tools, async () => user('OPERATOR', 'svc-mcp-vsi'), approvals, GOOD);
    await server.listen({ host: '127.0.0.1', port: 0 });
    const port = (server.server.address() as { port: number }).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/vsi-mcp/tools/list_vsi`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: PILOT, source: 'LIVE', probe: 'VERSION', approvalId: '11111111-1111-4111-8111-111111111111' }),
      });
      expect(r.status).toBe(200);
      await new Promise((x) => setTimeout(x, 150));
      expect(aborted).toBe(false);
    } finally {
      await server.close();
    }
  });
});
