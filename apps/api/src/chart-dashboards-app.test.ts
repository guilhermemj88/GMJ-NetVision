import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHART_DASHBOARD_TEMPLATES } from '@gmj/shared';
import { buildApp } from './app';

/** Integração: dashboards guardados no aplicativo real (DEMO_MODE, repositório em memória, sessão por cookie). */
describe('dashboards guardados no aplicativo', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp({ requireAuth: true });
  });

  afterEach(async () => {
    await app.close();
  });

  it('sem sessão: 401; com sessão: CRUD de ponta a ponta sem tocar nas rotas existentes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/charts/v1/dashboards' })).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: 'admin', password: 'admin' } });
    expect(login.statusCode).toBe(200);
    const setCookie = ([] as unknown[]).concat(login.headers['set-cookie']).find((item) => typeof item === 'string' && item.startsWith('netvision_session=')) as string;
    const cookie = setCookie.split(';')[0]!;
    const { readOnly: _readOnly, ...definition } = CHART_DASHBOARD_TEMPLATES[1]!;
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { cookie }, payload: { title: 'Saúde do core', visibility: 'SHARED', definition } });
    expect(created.statusCode).toBe(201);
    const list = await app.inject({ method: 'GET', url: '/api/charts/v1/dashboards', headers: { cookie } });
    expect(list.json().dashboards).toHaveLength(1);
    const id = created.json().id as string;
    expect((await app.inject({ method: 'DELETE', url: `/api/charts/v1/dashboards/${id}?version=1`, headers: { cookie } })).statusCode).toBe(204);
    // As rotas do F2 continuam respondendo.
    expect((await app.inject({ method: 'GET', url: '/api/charts/v1/catalog', headers: { cookie } })).statusCode).toBe(200);
  });
});
