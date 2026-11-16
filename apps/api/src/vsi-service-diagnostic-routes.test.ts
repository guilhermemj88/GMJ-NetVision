import Fastify from 'fastify';
import { ZodError } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, VsiDiagnosticResult } from '@gmj/shared';
import { VsiMcpTools } from './infrastructure/mpls/vsi-mcp/tools';
import { CDB, CDB_RECORDINGS, CDB_VSI, cdbHost, cdbInventory, replayCollector } from './infrastructure/mpls/vsi-service/__fixtures__/replay';
import { VsiServiceDiagnosticService } from './infrastructure/mpls/vsi-service/service';
import { registerVsiServiceDiagnosticRoutes } from './vsi-service-diagnostic-routes';

const user = (role: AuthUser['role']): AuthUser => ({ id: 'u', username: role.toLowerCase(), role }) as AuthUser;
const AT = '2026-11-16T14:00:00.000Z';
const A = '11111111-1111-4111-8111-111111111111';
const URL = '/api/vsi-service-diagnostics';
const body = { vsiName: CDB_VSI, includeMac: false, homologation: true, endpoints: [{ hostId: CDB.likee, approvalId: A, carrierInterfaces: ['Eth-Trunk17'], eTrunkIds: [4] }, { hostId: CDB.vta }] };

const LEGACY: VsiDiagnosticResult = {
  diagnosticId: '55555555-5555-4555-8555-555555555555', hostId: 'h-a', vsiId: 'v1', vsiName: 'VSI-LEGADO',
  operator: { id: 'u', username: 'admin', role: 'ADMIN' }, state: 'COMPLETED', stage: 'DONE', startedAt: AT, completedAt: AT,
  overallStatus: 'OK', summary: 'Sem falhas.', underlayClassification: 'UNDERLAY_REACHABLE',
  local: { hostId: 'h-a', name: 'PE-A', vsiId: 'v1', vsiName: 'VSI-LEGADO', loopback: null, association: 'LOCAL' },
  remotes: [], checks: [],
  evidence: [{ id: 'ev-1', hostId: 'h-a', source: 'LIVE_SSH', observedAt: null, collectedAt: AT, command: 'ping -a 10.0.0.1 -c 3 10.0.0.2', output: '3 packet(s) received' }],
  probes: [{ sourceHostId: 'h-a', destinationHostId: 'h-b', source: '10.0.0.1', destination: '10.0.0.2', routingContext: 'GLOBAL', lossPercent: 0, rttMs: { min: 1, avg: 2, max: 3 }, hops: [], status: 'OK', transmitted: 3, received: 3 }],
  warnings: [], nextTests: [],
};

async function app(current: AuthUser | null, flags: { service?: boolean; mcp?: boolean } = {}) {
  const enabled = flags.service ?? true;
  const { collector, sessions } = replayCollector(CDB_RECORDINGS, { family: 'S6730_V200', completedAt: AT });
  const deps = { hosts: { getHost: async (id: string) => cdbHost(id) }, mpls: { listVsis: async (id: string) => cdbInventory(id) } };
  const tools = new VsiMcpTools({ ...deps, live: collector, consumeApproval: vi.fn(), audit: vi.fn(), now: () => new Date(AT) });
  const service = (flags.mcp ?? true) ? new VsiServiceDiagnosticService({ ...deps, tools, engineVersion: 'test', now: () => new Date(AT) }) : null;
  const legacyGet = vi.fn((id: string) => {
    if (id !== LEGACY.diagnosticId) throw Object.assign(new Error('nao encontrado'), { statusCode: 404 });
    return LEGACY;
  });
  const server = Fastify();
  server.setErrorHandler((error, _req, reply) =>
    error instanceof ZodError ? reply.code(400).send({ message: 'Invalid request' }) : reply.code((error as { statusCode?: number }).statusCode ?? 500).send({ message: String(error) }),
  );
  registerVsiServiceDiagnosticRoutes(server, service, { get: legacyGet }, async () => current, { VSI_SERVICE_DIAGNOSTIC_ENABLED: enabled ? 'true' : 'false' });
  await server.ready();
  return { server, sessions, legacyGet };
}

describe('vsi-service-diagnostics routes', () => {
  it('desligado por padrao: tudo responde 503 e nenhuma coleta acontece', async () => {
    const { server, sessions, legacyGet } = await app(user('ADMIN'), { service: false });
    expect((await server.inject({ method: 'GET', url: `${URL}/status` })).json()).toEqual({ enabled: false, engineAvailable: false, legacyAvailable: false });
    expect((await server.inject({ method: 'POST', url: URL, payload: body })).statusCode).toBe(503);
    expect((await server.inject({ method: 'GET', url: `${URL}/${A}` })).statusCode).toBe(503);
    expect((await server.inject({ method: 'GET', url: `${URL}/legacy/h-a/v1/${LEGACY.diagnosticId}` })).statusCode).toBe(503);
    expect(sessions).toEqual([]);
    expect(legacyGet).not.toHaveBeenCalled();
  });

  it('sem sessao => 401 em todas', async () => {
    const { server, sessions } = await app(null);
    for (const [method, url] of [['GET', `${URL}/status`], ['POST', URL], ['GET', `${URL}/${A}`], ['GET', `${URL}/legacy/h-a/v1/${LEGACY.diagnosticId}`]] as const)
      expect((await server.inject({ method, url, payload: body })).statusCode, url).toBe(401);
    expect(sessions).toEqual([]);
  });

  it('VIEWER nao executa; sem o motor VSI/MCP a execucao responde 503', async () => {
    const viewer = await app(user('VIEWER'));
    expect((await viewer.server.inject({ method: 'POST', url: URL, payload: body })).statusCode).toBe(403);
    expect(viewer.sessions).toEqual([]);
    const noEngine = await app(user('ADMIN'), { mcp: false });
    expect((await noEngine.server.inject({ method: 'POST', url: URL, payload: body })).statusCode).toBe(503);
    expect((await noEngine.server.inject({ method: 'GET', url: `${URL}/status` })).json()).toMatchObject({ enabled: true, engineAvailable: false });
  });

  it('pedido com campo desconhecido, comando livre ou PE demais e recusado antes de qualquer coleta', async () => {
    const { server, sessions } = await app(user('ADMIN'));
    const bad = [
      { ...body, command: 'display current-configuration' },
      { ...body, endpoints: [{ hostId: CDB.likee, approvalId: A, command: 'reset' }] },
      { ...body, endpoints: [{ hostId: CDB.likee, carrierInterfaces: ['Eth-Trunk17; reboot'] }] },
      { ...body, endpoints: Array.from({ length: 7 }, (_, i) => ({ hostId: `h-${i}` })) },
      { ...body, vsiName: 'x; display' },
      { ...body, endpoints: [] },
    ];
    for (const payload of bad) expect((await server.inject({ method: 'POST', url: URL, payload })).statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
    expect(sessions).toEqual([]);
  });

  it('executa, devolve VsiServiceDiagnosis e o mesmo resultado fica disponivel pelo runId', async () => {
    const { server, sessions } = await app(user('OPERATOR'));
    const res = await server.inject({ method: 'POST', url: URL, payload: { ...body, homologation: false } });
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d).toMatchObject({ schemaVersion: 1, engine: 'VSI_MCP', origin: 'ENGINE_RUN', vsiName: CDB_VSI, operator: { username: 'operator', role: 'OPERATOR' } });
    expect(d.endpoints.map((e: { hostName: string; collection: string }) => [e.hostName, e.collection])).toEqual([
      ['BHE-LIKEE-6730-MPLS-01', 'PARTIAL'],
      ['BHE-VTA-6730-MPLS-01', 'NOT_READ'],
      ['BHE-MQT-6730-MPLS-01', 'NOT_READ'],
    ]);
    expect(sessions.map((s) => s.hostId)).toEqual([CDB.likee]);
    expect((await server.inject({ method: 'GET', url: `${URL}/${d.runId}` })).json()).toEqual(d);
    expect((await server.inject({ method: 'GET', url: `${URL}/66666666-6666-4666-8666-666666666666` })).statusCode).toBe(404);
    expect((await server.inject({ method: 'GET', url: `${URL}/nao-e-uuid` })).statusCode).toBe(400);
  });

  it('homologation=true exige ADMIN (regra do motor preservada)', async () => {
    const { server, sessions } = await app(user('OPERATOR'));
    expect((await server.inject({ method: 'POST', url: URL, payload: body })).statusCode).toBe(403);
    expect(sessions).toEqual([]);
  });

  it('legado: converte o job sem perder evidencia nem conectividade', async () => {
    const { server } = await app(user('VIEWER'));
    const res = await server.inject({ method: 'GET', url: `${URL}/legacy/h-a/v1/${LEGACY.diagnosticId}` });
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d).toMatchObject({ engine: 'LEGACY', origin: 'LEGACY_JOB', runId: LEGACY.diagnosticId, verdict: { status: 'OK' } });
    expect(d.evidence[0]).toMatchObject({ id: 'ev-1', command: 'ping -a 10.0.0.1 -c 3 10.0.0.2', output: '3 packet(s) received' });
    expect(d.connectivity).toMatchObject({ evaluated: true, underlayClassification: 'UNDERLAY_REACHABLE', probes: [{ lossPercent: 0, rttMs: { min: 1, avg: 2, max: 3 }, transmitted: 3, received: 3, status: 'OK' }] });
  });
});
