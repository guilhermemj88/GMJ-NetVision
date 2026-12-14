import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app';

/** Integração: as rotas do módulo GRÁFICOS ligadas no aplicativo real (modo demonstração). */
describe('módulo GRÁFICOS no aplicativo', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('catálogo, variáveis e consulta de ponta a ponta', async () => {
    const catalog = await app.inject({ method: 'GET', url: '/api/charts/v1/catalog' });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().metrics.length).toBeGreaterThan(10);

    const hosts = (await app.inject({ method: 'GET', url: '/api/charts/v1/variables/hosts?limit=200' })).json();
    expect(hosts.options.length).toBeGreaterThan(0);
    const deviceIds = hosts.options.map((option: { value: string }) => option.value).join(',');
    const ifaces = (await app.inject({ method: 'GET', url: `/api/charts/v1/variables/interfaces?deviceId=${encodeURIComponent(deviceIds.split(',').slice(0, 20).join(','))}&limit=1` })).json();
    const interfaceId = ifaces.options[0].value as string;

    const now = Date.now();
    const response = await app.inject({
      method: 'POST',
      url: '/api/charts/v1/query',
      payload: {
        from: now - 6 * 3_600_000,
        to: now,
        maxDataPoints: 200,
        queries: [
          { refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId } },
          { refId: 'B', metric: 'interface.traffic.tx_bps', target: { interfaceId } },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const [rx, tx] = response.json().results;
    expect(rx.status).toBe('OK');
    expect(tx.status).toBe('OK');
    expect(rx.points.length).toBeGreaterThan(0);
    expect(rx.bucketSeconds).toBeGreaterThan(0);
  });
});
