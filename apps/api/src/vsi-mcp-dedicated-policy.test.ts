import Fastify from 'fastify';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZodError } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { vsiMcpDeniedHosts, vsiMcpExecutorAllowed, vsiMcpProfileSchema } from './infrastructure/mpls/vsi-mcp/access-profile';
import { approvalScope } from './infrastructure/mpls/vsi-mcp/contracts';
import { SshCredentialBroker, SshCredentialBrokerError } from './infrastructure/mpls/vsi-mcp/ssh-credential-broker';
import { VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import { registerVsiMcpRoutes } from './vsi-mcp-routes';
import { registerVsiServiceDiagnosticRoutes } from './vsi-service-diagnostic-routes';

/**
 * Politica OPT-IN da arquitetura B2 (MCP dedicado): `VSI_MCP_EXECUTOR_ACCOUNTS` (so a conta do MCP dedicado executa ao vivo)
 * e `VSI_MCP_DENIED_HOST_IDS` (equipamentos excluidos, ex.: o roteador do AUTO). Tudo sintetico; nenhum SSH, banco ou equipamento.
 * Sem as variaveis, o comportamento da R3.1 permanece IDENTICO (primeiro bloco).
 */
const F1A = 'host-f1a-auto';
const PILOT = 'host-pilot-6730';
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const user = (role: AuthUser['role'], username = role.toLowerCase()): AuthUser => ({ id: `id-${username}`, username, role }) as AuthUser;
const UUID = '11111111-1111-4111-8111-111111111111';

function build(policy: { executors?: string[]; denied?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vsi-policy-'));
  dirs.push(dir);
  const store = new VsiDiagnosticApprovalStore(dir);
  const env: NodeJS.ProcessEnv = {
    VSI_MCP_ENABLED: 'true',
    ...(policy.executors ? { VSI_MCP_EXECUTOR_ACCOUNTS: policy.executors.join(',') } : {}),
    ...(policy.denied ? { VSI_MCP_DENIED_HOST_IDS: policy.denied.join(',') } : {}),
  };
  const collected: string[] = [];
  const consumed: unknown[] = [];
  const denials: unknown[] = [];
  const tools = new VsiMcpTools({
    hosts: { getHost: async (id) => ({ id, name: id }) as unknown as HostRecord },
    mpls: { listVsis: async () => [] },
    live: {
      collect: async (host) => {
        collected.push(host.id);
        throw new Error('nao deve chegar aqui nos testes');
      },
    },
    consumeApproval: (...a) => void consumed.push(a),
    audit: () => {},
    executorAllowed: (op) => vsiMcpExecutorAllowed(op, env),
    hostDenied: (id) => vsiMcpDeniedHosts(env).has(id),
    deny: (e) => denials.push(e),
  });
  return { dir, store, env, tools, collected, consumed, denials };
}

async function api(current: AuthUser, b: ReturnType<typeof build>, service: unknown = null) {
  const server = Fastify();
  server.setErrorHandler((error, _req, reply) => (error instanceof ZodError ? reply.code(400).send({ message: 'Invalid request' }) : reply.code(500).send({ message: String(error) })));
  registerVsiMcpRoutes(server, b.tools, async () => current, b.store, b.env);
  registerVsiServiceDiagnosticRoutes(server, service as never, null, async () => current, { ...b.env, VSI_SERVICE_DIAGNOSTIC_ENABLED: 'true' });
  await server.ready();
  return server;
}

const live = { hostId: PILOT, vsiName: 'VSI-X', approvalId: UUID };

describe('sem as variaveis de politica: comportamento da R3.1 inalterado', () => {
  it('helpers: vazio = ninguem excluido e qualquer executor permitido', () => {
    expect(vsiMcpDeniedHosts({}).size).toBe(0);
    expect(vsiMcpExecutorAllowed({ username: 'qualquer', role: 'OPERATOR' }, {})).toBe(true);
  });

  it('OPERATOR e ADMIN passam da politica (chegam a exigir aprovacao); VIEWER segue 403', async () => {
    const b = build();
    // sem os ganchos opcionais (como a R3.1 sem as variaveis): nada e recusado pela politica
    const plain = new VsiMcpTools({ hosts: { getHost: async (id) => ({ id }) as never }, mpls: { listVsis: async () => [] }, live: { collect: async () => { throw new Error('x'); } }, consumeApproval: () => { throw Object.assign(new Error('Aprovacao ausente'), { statusCode: 423 }); }, audit: () => {} });
    for (const role of ['OPERATOR', 'ADMIN'] as const) {
      await expect(plain.call('diagnose_vsi', live, user(role))).rejects.toMatchObject({ httpStatus: 423 });
    }
    await expect(plain.call('diagnose_vsi', live, user('VIEWER'))).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });
    expect(b.denials).toHaveLength(0);
  });
});

describe('VSI_MCP_EXECUTOR_ACCOUNTS: so a conta do MCP dedicado executa ao vivo', () => {
  it('humano OPERATOR e ADMIN fora da lista: 403 EXECUTOR_NOT_ALLOWED antes de aprovacao e de SSH', async () => {
    const b = build({ executors: ['svc-mcp-vsi'] });
    for (const u of [user('OPERATOR', 'joao'), user('ADMIN', 'admin')]) {
      await expect(b.tools.call('diagnose_vsi', live, u)).rejects.toMatchObject({ httpStatus: 403, code: 'EXECUTOR_NOT_ALLOWED' });
      await expect(b.tools.call('list_vsi', { hostId: PILOT, source: 'LIVE', probe: 'VERSION', approvalId: UUID }, u)).rejects.toMatchObject({ code: 'EXECUTOR_NOT_ALLOWED' });
    }
    expect(b.consumed).toHaveLength(0);
    expect(b.collected).toHaveLength(0);
    expect(b.denials).toHaveLength(4);
  });

  it('a conta listada passa da politica (a barreira seguinte e a aprovacao one-shot)', async () => {
    const b = build({ executors: ['svc-mcp-vsi'] });
    // a politica NAO recusa; o duble de coleta falha de proposito -> resultado de erro de coleta, nao 403 de politica
    const env = await b.tools.call('diagnose_vsi', live, user('OPERATOR', 'svc-mcp-vsi'));
    expect(env.status).toBe('ERROR');
    expect(b.denials).toHaveLength(0);
  });

  it('leitura PERSISTIDA nao e afetada (qualquer papel autenticado)', async () => {
    const b = build({ executors: ['svc-mcp-vsi'] });
    const res = await b.tools.call('list_vsi', { hostId: PILOT }, user('VIEWER'));
    expect(res.status).toBe('INCONCLUSIVE'); // sem VSI persistida, mas sem recusa de politica
    expect(b.denials).toHaveLength(0);
  });

  it('via INDIRETA POST /api/vsi-service-diagnostics: humano 403 antes de qualquer leitura; conta listada chega ao servico', async () => {
    const run = vi.fn(async () => ({ runId: 'r1' }));
    const b = build({ executors: ['svc-mcp-vsi'] });
    const body = { vsiName: 'VSI-X', endpoints: [{ hostId: PILOT, approvalId: UUID }] };
    const human = await api(user('OPERATOR', 'joao'), b, { run, list: () => [], get: () => null });
    const r1 = await human.inject({ method: 'POST', url: '/api/vsi-service-diagnostics', payload: body });
    expect(r1.statusCode).toBe(403);
    expect(r1.json().code).toBe('EXECUTOR_NOT_ALLOWED');
    expect(run).not.toHaveBeenCalled();
    const svc = await api(user('OPERATOR', 'svc-mcp-vsi'), b, { run, list: () => [], get: () => null });
    const r2 = await svc.inject({ method: 'POST', url: '/api/vsi-service-diagnostics', payload: body });
    expect(r2.statusCode).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('VSI_MCP_DENIED_HOST_IDS: equipamento excluido (F1A) em todas as camadas', () => {
  const denied = [F1A];

  it('ferramentas ao vivo: 403 HOST_DENIED (inclusive nas pontas a/b do compare) sem aprovacao, sem SSH', async () => {
    const b = build({ denied });
    const op = user('OPERATOR', 'svc-mcp-vsi');
    await expect(b.tools.call('diagnose_vsi', { hostId: F1A, vsiName: 'X', approvalId: UUID }, op)).rejects.toMatchObject({ httpStatus: 403, code: 'HOST_DENIED' });
    await expect(b.tools.call('list_vsi', { hostId: F1A, source: 'LIVE', probe: 'VERSION', approvalId: UUID }, op)).rejects.toMatchObject({ code: 'HOST_DENIED' });
    const ep = (hostId: string) => ({ hostId, vsiName: 'X', approvalId: UUID });
    await expect(b.tools.call('compare_vsi_endpoints', { a: ep(PILOT), b: ep(F1A) }, op)).rejects.toMatchObject({ code: 'HOST_DENIED' });
    expect(b.consumed).toHaveLength(0);
    expect(b.collected).toHaveLength(0);
    expect(b.denials.map((d) => (d as { code: string }).code)).toEqual(['HOST_DENIED', 'HOST_DENIED', 'HOST_DENIED']);
  });

  it('aprovacao nem e criada para o host excluido (ADMIN recebe 403); host normal continua 201', async () => {
    const b = build({ denied });
    const admin = await api(user('ADMIN', 'admin'), b);
    const bad = await admin.inject({ method: 'POST', url: '/api/vsi-mcp/approvals', payload: { hostId: F1A, vsiName: 'X' } });
    expect(bad.statusCode).toBe(403);
    expect(bad.json().code).toBe('HOST_DENIED');
    expect(readdirSync(b.dir)).toHaveLength(0);
    const ok = await admin.inject({ method: 'POST', url: '/api/vsi-mcp/approvals', payload: { hostId: PILOT, vsiName: 'X' } });
    expect(ok.statusCode).toBe(201);
  });

  it('via INDIRETA (servico multi-PE): qualquer ponta excluida => 403 HOST_DENIED, servico nunca chamado', async () => {
    const run = vi.fn();
    const b = build({ denied });
    const server = await api(user('OPERATOR', 'svc-mcp-vsi'), b, { run, list: () => [], get: () => null });
    const res = await server.inject({ method: 'POST', url: '/api/vsi-service-diagnostics', payload: { vsiName: 'X', endpoints: [{ hostId: PILOT, approvalId: UUID }, { hostId: F1A, approvalId: UUID }] } });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('HOST_DENIED');
    expect(run).not.toHaveBeenCalled();
  });

  it('BROKER (unico caminho ate a senha): host excluido nunca abre o cofre nem consome a aprovacao, mesmo COM perfil valido', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vsi-policy-br-'));
    dirs.push(dir);
    const store = new VsiDiagnosticApprovalStore(dir);
    const getDecrypted = vi.fn(async () => ({ password: 'Sint3tica-Senha-Politica-0001' }));
    const profile = vsiMcpProfileSchema.parse({
      hostId: F1A, endpoint: '10.0.0.9', port: 2222, username: 'svc', context: null, fingerprint: 'SHA256:' + 'A'.repeat(43),
      initialPrompt: '<F1A>', expectedPrompt: '<F1A>', vendor: 'HUAWEI', family: 'NE8000_V800', disablePagingTemporary: true,
      validFrom: '2026-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', operations: ['VERSION', 'VSI_VERBOSE'],
    });
    const host = { id: F1A, name: 'F1A', vendor: 'Huawei', sshEnabled: true, ssh: { host: '10.0.0.9', port: 2222, username: 'svc', contextCommand: null, credentialConfigured: true } } as unknown as HostRecord;
    const events: string[] = [];
    const broker = new SshCredentialBroker({
      hosts: { getHost: async () => host, getDecryptedSshCredentials: getDecrypted } as never,
      profiles: async () => [profile],
      consumeApproval: (id, h, s, e) => store.consume(id, h, s, Date.now(), e),
      deniedHosts: () => new Set([F1A]),
      audit: (e) => events.push(`${e.action}:${e.code ?? ''}`),
    });
    const approval = store.create({ hostId: F1A, vsiId: approvalScope('X'), createdBy: 'admin' });
    const op = { id: 'op', username: 'svc-mcp-vsi', role: 'OPERATOR' };
    await expect(broker.consumeApproval(approval.approvalId, F1A, approvalScope('X'), op)).rejects.toMatchObject({ code: 'HOST_DENIED' });
    await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: F1A, plan: { scope: approvalScope('X'), sequence: 1, operations: [{ kind: 'VERSION' }, { kind: 'VSI_VERBOSE', vsiName: 'X' }] } })).rejects.toBeInstanceOf(SshCredentialBrokerError);
    expect(getDecrypted).not.toHaveBeenCalled();
    // a aprovacao NAO foi consumida (ainda valida para um host permitido ou para auditoria)
    expect(store.peek(approval.approvalId, F1A, approvalScope('X'), Date.now(), 'op').approvalId).toBe(approval.approvalId);
    expect(events).toContain('LEASE_DENIED:HOST_DENIED');
  });

  it('lista lida a cada chamada (alterar o ambiente vale sem reinicio do codigo) e tolera espacos/itens vazios', () => {
    expect([...vsiMcpDeniedHosts({ VSI_MCP_DENIED_HOST_IDS: ' a , ,b,, ' })]).toEqual(['a', 'b']);
  });
});
