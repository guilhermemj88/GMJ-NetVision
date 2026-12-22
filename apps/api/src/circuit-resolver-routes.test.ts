import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, CircuitResolution } from '@gmj/shared';
import { registerCircuitResolverRoutes, type CircuitResolverRoutesDeps } from './circuit-resolver-routes';

const USERS: Record<string, AuthUser> = {
  admin: { id: 'u-admin', username: 'admin', email: 'admin@local', name: 'Admin', role: 'ADMIN' } as AuthUser,
  operator: { id: 'u-op', username: 'op', email: 'op@local', name: 'Operador', role: 'OPERATOR' } as AuthUser,
  viewer: { id: 'u-view', username: 'viewer', email: 'viewer@local', name: 'Leitor', role: 'VIEWER' } as AuthUser,
};

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function resolution(overrides: Partial<CircuitResolution> = {}): CircuitResolution {
  return {
    status: 'RESOLVED',
    query: 'circuito da ITOP',
    intent: 'GENERAL',
    operator: { name: 'IMPLANTAR', isolated: true, scope: 'INSTALLATION_ONLY' },
    resolvedAt: '2026-12-22T16:00:00.000Z',
    cache: { snmp: 'SKIPPED' },
    circuits: [],
    candidates: [],
    missing: [],
    notes: ['Resolucao somente leitura: nenhuma sessao SSH foi aberta e nenhum comando foi executado no equipamento.'],
    answer: {
      summary: 'Circuito resolvido.',
      transportIps: [],
      delivery: [],
      activeCircuit: null,
      bgpTestOrigin: null,
      capacity: [],
      limitations: [],
      recommendedTest: null,
    },
    ...overrides,
  };
}

async function harness(resolve?: CircuitResolverRoutesDeps['service']['resolve']) {
  const serviceResolve = vi.fn(resolve ?? (async () => resolution()));
  const app = Fastify({ logger: false });
  registerCircuitResolverRoutes(app, {
    service: { resolve: serviceResolve },
    currentUser: async (request) => USERS[String(request.headers['x-user'] ?? '')] ?? null,
  });
  await app.ready();
  apps.push(app);
  return { app, serviceResolve };
}

describe('POST /api/circuits/resolve — autenticacao e RBAC', () => {
  it('sem sessao -> 401 sem chamar o servico', async () => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({ method: 'POST', url: '/api/circuits/resolve', payload: { query: 'ITOP' } });
    expect(res.statusCode).toBe(401);
    expect(serviceResolve).not.toHaveBeenCalled();
  });

  it('VIEWER -> 403 FORBIDDEN', async () => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/circuits/resolve',
      headers: { 'x-user': 'viewer' },
      payload: { query: 'ITOP' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(serviceResolve).not.toHaveBeenCalled();
  });

  it.each(['admin', 'operator'])('%s resolve com 200, Cache-Control no-store e sem credencial', async (who) => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/circuits/resolve',
      headers: { 'x-user': who },
      payload: { query: 'circuito da ITOP' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ status: 'RESOLVED', query: 'circuito da ITOP' });
    expect(res.body).not.toMatch(/password|community|secret|credential/i);
    expect(serviceResolve).toHaveBeenCalledWith({ query: 'circuito da ITOP' });
  });
});

describe('POST /api/circuits/resolve — validacao do corpo', () => {
  it('campo extra (ex.: command) e rejeitado pelo schema estrito', async () => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/circuits/resolve',
      headers: { 'x-user': 'operator' },
      payload: { query: 'ITOP', command: 'show bgp neighbor' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'CIRCUIT_RESOLVE_REQUEST_INVALID' });
    expect(serviceResolve).not.toHaveBeenCalled();
  });

  it('corpo vazio, tipos invalidos, family fora do enum e cacheSeconds fora do limite -> 400', async () => {
    const { app, serviceResolve } = await harness();
    for (const payload of [
      {},
      { query: 123 },
      { peerAddress: 'x'.repeat(60) },
      { query: 'a'.repeat(200) },
      { query: 'ITOP', family: 'IPX' },
      { query: 'ITOP', cacheSeconds: -1 },
      { query: 'ITOP', cacheSeconds: 3601 },
      { query: 'ITOP', cacheSeconds: 1.5 },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/circuits/resolve',
        headers: { 'x-user': 'operator' },
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(serviceResolve).not.toHaveBeenCalled();
  });

  it('repassa peerAddress, deviceId, family e cacheSeconds tipados', async () => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/circuits/resolve',
      headers: { 'x-user': 'operator' },
      payload: { peerAddress: '10.200.200.230', deviceId: 'mx204', family: 'IPV4', cacheSeconds: 60 },
    });
    expect(res.statusCode).toBe(200);
    expect(serviceResolve).toHaveBeenCalledWith({
      peerAddress: '10.200.200.230',
      deviceId: 'mx204',
      family: 'IPV4',
      cacheSeconds: 60,
    });
  });

  it('cacheSeconds 0 e aceito (desliga cache) e nao vira undefined', async () => {
    const { app, serviceResolve } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/circuits/resolve',
      headers: { 'x-user': 'operator' },
      payload: { query: 'ITOP', cacheSeconds: 0 },
    });
    expect(res.statusCode).toBe(200);
    expect(serviceResolve).toHaveBeenCalledWith({ query: 'ITOP', cacheSeconds: 0 });
  });
});
