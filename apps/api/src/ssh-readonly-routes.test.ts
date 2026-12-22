import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@gmj/shared';
import { registerSshReadonlyRoutes, type SshReadonlyRoutesDeps } from './ssh-readonly-routes';
import { SshReadonlyError, type SshReadonlyResponse } from './infrastructure/ssh/ssh-readonly-service';
import type { SshReadonlyOperation } from './infrastructure/ssh/ssh-readonly-policy';

const USERS: Record<string, AuthUser> = {
  admin: { id: 'u-admin', username: 'admin', email: 'admin@local', name: 'Admin', role: 'ADMIN' } as AuthUser,
  operator: { id: 'u-op', username: 'op', email: 'op@local', name: 'Operador', role: 'OPERATOR' } as AuthUser,
  viewer: { id: 'u-view', username: 'viewer', email: 'viewer@local', name: 'Leitor', role: 'VIEWER' } as AuthUser,
};

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function response(overrides: Partial<SshReadonlyResponse> = {}): SshReadonlyResponse {
  return {
    hostId: 'host-1',
    hostname: 'BHE-VTA-S6750-MPLS-01',
    vendor: 'Huawei',
    platform: 'HUAWEI_VRP',
    operation: 'VERSION',
    collectedAt: '2026-12-21T17:00:00.000Z',
    durationMs: 1234,
    sections: [{ name: 'version', ok: true, exitCode: 0, output: 'Huawei Versatile Routing Platform Software', truncated: false, status: 'COMPLETE' }],
    ...overrides,
  };
}

async function harness(read?: SshReadonlyRoutesDeps['service']['read']) {
  const serviceRead = vi.fn(read ?? (async (_hostId: string, request: { operation: SshReadonlyOperation; params?: Record<string, unknown> }) => response({ operation: request.operation })));
  const app = Fastify({ logger: false });
  registerSshReadonlyRoutes(app, {
    service: { read: serviceRead },
    currentUser: async (request) => USERS[String(request.headers['x-user'] ?? '')] ?? null,
  });
  await app.ready();
  apps.push(app);
  return { app, serviceRead };
}

describe('POST /api/hosts/:hostId/ssh/read — autenticacao e RBAC', () => {
  it('sem sessao -> 401 e o servico nao roda', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({ method: 'POST', url: '/api/hosts/host-1/ssh/read', payload: { operation: 'VERSION' } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(serviceRead).not.toHaveBeenCalled();
  });

  it('VIEWER -> 403 FORBIDDEN sem tocar no SSH', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'viewer' },
      payload: { operation: 'VERSION' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(serviceRead).not.toHaveBeenCalled();
  });

  it.each(['admin', 'operator'])('%s pode executar leitura somente leitura', async (who) => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': who },
      payload: { operation: 'VERSION' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ hostId: 'host-1', platform: 'HUAWEI_VRP', operation: 'VERSION' });
    expect(serviceRead).toHaveBeenCalledWith('host-1', { operation: 'VERSION' });
  });
});

describe('POST /api/hosts/:hostId/ssh/read — validacao do corpo (sem texto livre de comando)', () => {
  it('operation desconhecida -> 400 sem chamar o servico', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'admin' },
      payload: { operation: 'EXEC' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'SSH_READ_REQUEST_INVALID' });
    expect(serviceRead).not.toHaveBeenCalled();
  });

  it('campo "command" (texto livre) e rejeitado pelo schema estrito', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'admin' },
      payload: { operation: 'VERSION', command: 'display version; system-view' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({ message: 'Campo não permitido.' })]));
    expect(serviceRead).not.toHaveBeenCalled();
  });

  it('parametro desconhecido ou fora de tipo/limite -> 400', async () => {
    const { app, serviceRead } = await harness();
    for (const payload of [
      { operation: 'PING', params: { target: '8.8.8.8', count: 99 } },
      { operation: 'PING', params: { target: '8.8.8.8', count: '3' } },
      { operation: 'LOGS', params: { lines: 5000 } },
      { operation: 'INTERFACE_DETAIL', params: { interfaceName: 'Eth-Trunk23', evil: true } },
      { operation: 'VERSION', params: { cmd: 'display version' } },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/host-1/ssh/read',
        headers: { 'x-user': 'admin' },
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().code).toBe('SSH_READ_REQUEST_INVALID');
    }
    expect(serviceRead).not.toHaveBeenCalled();
  });

  it('repassa operacao + parametros tipados ao servico', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'operator' },
      payload: { operation: 'PING', params: { target: '8.8.8.8', count: 3 } },
    });
    expect(res.statusCode).toBe(200);
    expect(serviceRead).toHaveBeenCalledWith('host-1', { operation: 'PING', params: { target: '8.8.8.8', count: 3 } });
  });

  it('aceita MPLS_LDP e MPLS_LSP (sem parametros) e repassa ao servico', async () => {
    const { app, serviceRead } = await harness();
    for (const operation of ['MPLS_LDP', 'MPLS_LSP']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/host-1/ssh/read',
        headers: { 'x-user': 'operator' },
        payload: { operation },
      });
      expect(res.statusCode, operation).toBe(200);
      expect(serviceRead).toHaveBeenCalledWith('host-1', { operation });
    }
  });

  it('corpo vazio -> 400', async () => {
    const { app, serviceRead } = await harness();
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'admin' },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(serviceRead).not.toHaveBeenCalled();
  });
});

describe('POST /api/hosts/:hostId/ssh/read — mapeamento de erros do servico', () => {
  it.each([
    [404, 'HOST_NOT_FOUND', 'Host not found'],
    [409, 'SSH_DISABLED', 'SSH não está habilitado para este host'],
    [409, 'SSH_CREDENTIAL_NOT_CONFIGURED', 'Credencial SSH não configurada para este host'],
    [422, 'VENDOR_NOT_SUPPORTED', 'Leitura SSH somente leitura suportada para Huawei VRP, Juniper Junos e MikroTik RouterOS'],
    [422, 'OPERATION_NOT_SUPPORTED_FOR_VENDOR', 'Operacao ALARMS nao e suportada para MIKROTIK_ROUTEROS'],
    [400, 'PARAM_INVALID', 'Alvo invalido (use IPv4, IPv6 ou hostname)'],
    [400, 'PARAM_REQUIRED', "Parametro 'target' e obrigatorio para PING"],
    [502, 'SSH_TIMEOUT', 'Tempo esgotado na leitura SSH'],
    [502, 'SSH_AUTH_FAILED', 'Falha de autenticacao SSH'],
    [429, 'SSH_READ_BUSY', 'Limite de leituras SSH simultâneas atingido; tente novamente em instantes'],
  ])('erro %i %s vira HTTP %i com codigo seguro', async (status, code, message) => {
    const { app } = await harness(async () => {
      throw new SshReadonlyError(status, code, message);
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'admin' },
      payload: { operation: 'VERSION' },
    });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ code, message });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('resposta nao expoe credencial nem detalhe interno do cliente SSH', async () => {
    const { app } = await harness(async () => response());
    const res = await app.inject({
      method: 'POST',
      url: '/api/hosts/host-1/ssh/read',
      headers: { 'x-user': 'admin' },
      payload: { operation: 'VERSION' },
    });
    const body = res.body;
    expect(body).not.toMatch(/password|credential|secret|community/i);
  });
});
