import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerMplsRoutes } from './mpls-routes';

const huawei = {
  id: 'h1',
  name: 'NE40',
  vendor: 'Huawei',
  model: 'NE40E-X8A',
  deviceType: 'ROUTER',
};
const juniper = {
  id: 'h2',
  name: 'MX204',
  vendor: 'Juniper',
  model: 'MX204',
  deviceType: 'ROUTER',
};

function build(options: {
  host?: Record<string, unknown> | null;
  role?: 'ADMIN' | 'OPERATOR' | null;
  enabled?: boolean;
  canWrite?: boolean;
}) {
  const setSshFallbackEnabled = vi.fn(async () => undefined);
  const app = Fastify();
  registerMplsRoutes(app as never, {
    hosts: {
      getHost: async () => (options.host === null ? null : (options.host ?? huawei)),
    } as never,
    mpls: {
      getHostOverview: async () => ({}),
      listVsis: async () => [],
      listPws: async () => [],
      listEvents: async () => [],
      isSshFallbackEnabled: async () => options.enabled === true,
      ...(options.canWrite === false ? {} : { setSshFallbackEnabled }),
    } as never,
    currentUser: async () =>
      options.role === null ? null : ({ id: 'u1', role: options.role ?? 'ADMIN' } as never),
  });
  return { app, setSshFallbackEnabled };
}

describe('P6 — opt-in do fallback CLI MPLS pela API', () => {
  it('default false quando nao ha habilitacao gravada', async () => {
    const { app } = build({ enabled: false });
    const response = await app.inject({ method: 'GET', url: '/api/hosts/h1/mpls/ssh-fallback' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      hostId: 'h1',
      sshFallbackEnabled: false,
      configurable: true,
    });
    await app.close();
  });

  it('PUT sem usuario autenticado responde 401 e nao grava', async () => {
    const { app, setSshFallbackEnabled } = build({ role: null });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h1/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(401);
    expect(setSshFallbackEnabled).not.toHaveBeenCalled();
    await app.close();
  });

  it('PUT de OPERATOR responde 403 e nao grava', async () => {
    const { app, setSshFallbackEnabled } = build({ role: 'OPERATOR' });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h1/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(403);
    expect(setSshFallbackEnabled).not.toHaveBeenCalled();
    await app.close();
  });

  it('ADMIN habilita em Huawei VRP identificado', async () => {
    const { app, setSshFallbackEnabled } = build({ host: huawei });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h1/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).sshFallbackEnabled).toBe(true);
    expect(setSshFallbackEnabled).toHaveBeenCalledWith('h1', true);
    await app.close();
  });

  it('ADMIN nao consegue habilitar em Juniper (409) — falha fechada', async () => {
    const { app, setSshFallbackEnabled } = build({ host: juniper });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h2/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(409);
    expect(setSshFallbackEnabled).not.toHaveBeenCalled();
    await app.close();
  });

  it('desabilitar e sempre permitido, inclusive em Juniper', async () => {
    const { app, setSshFallbackEnabled } = build({ host: juniper });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h2/mpls/ssh-fallback',
      payload: { enabled: false },
    });
    expect(response.statusCode).toBe(200);
    expect(setSshFallbackEnabled).toHaveBeenCalledWith('h2', false);
    await app.close();
  });

  it('host inexistente responde 404', async () => {
    const { app } = build({ host: null });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h1/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('repositorio sem suporte a gravacao responde 501', async () => {
    const { app } = build({ canWrite: false });
    const response = await app.inject({
      method: 'PUT',
      url: '/api/hosts/h1/mpls/ssh-fallback',
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(501);
    await app.close();
  });
});
