import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { registerChartsRoutes, type ChartsUser } from './charts-routes';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { isReadOnlyRequestBlocked } from './read-only';
import { makeHost, makeInterface } from './test-fixtures';

const HOSTS: HostRecord[] = [
  makeHost({
    id: 'dev-bras',
    hostname: 'NE40-BRAS-01',
    displayName: 'BRAS VTA',
    managementIp: '10.250.1.8',
    site: 'VTA',
    vendor: 'Huawei',
    model: 'NE40',
    pppSupported: true,
    pppOnline: 22_938,
    pppUpdatedAt: new Date(Date.now() - 100_000).toISOString(),
    interfaces: [
      makeInterface({ id: 'if-up', deviceId: 'dev-bras', name: '100GE0/3/0', ifIndex: 10, alias: 'UPLINK', speedBps: 100e9 }),
      makeInterface({ id: 'if-cli', deviceId: 'dev-bras', name: '100GE0/3/1', ifIndex: 11, speedBps: 100e9 }),
    ],
  }),
  makeHost({ id: 'dev-sw', hostname: 'S6730-01', managementIp: '10.250.1.9', site: 'POA', interfaces: [] }),
];

let app: FastifyInstance | null = null;

async function build(options: { user?: ChartsUser | null; requireAuth?: boolean; operator?: string } = {}) {
  const demo = new DemoChartSource(async () => HOSTS);
  const service = new ChartQueryService({
    source: demo,
    inventory: demo,
    operator: options.operator ?? 'IMPLANTAR',
    longHistoryEnabled: true,
    pppoeHistoryEnabled: false,
    pollIntervalSeconds: 60,
    opticalIntervalSeconds: 300,
  });
  app = Fastify();
  registerChartsRoutes(app, {
    service,
    inventory: demo,
    resolver: demo,
    requireAuth: options.requireAuth ?? true,
    currentUser: async () => (options.user === undefined ? { id: 'u1', role: 'VIEWER' } : options.user),
  });
  await app.ready();
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

const now = Date.now();
const body = (extra: Record<string, unknown> = {}) => ({
  from: new Date(now - 24 * 3_600_000).toISOString(),
  to: new Date(now).toISOString(),
  tzOffsetMinutes: -180,
  maxDataPoints: 300,
  queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-up' } }],
  ...extra,
});

const post = (instance: FastifyInstance, payload: unknown) => instance.inject({ method: 'POST', url: '/api/charts/v1/query', payload: payload as object });

describe('RBAC e autenticação', () => {
  it('sem usuário: 401 em todas as rotas', async () => {
    const instance = await build({ user: null });
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/catalog' })).statusCode).toBe(401);
    expect((await post(instance, body())).statusCode).toBe(401);
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/hosts' })).statusCode).toBe(401);
  });

  it('VIEWER, OPERATOR e ADMIN leem', async () => {
    for (const role of ['VIEWER', 'OPERATOR', 'ADMIN']) {
      const instance = await build({ user: { id: 'u', role } });
      expect((await post(instance, body())).statusCode).toBe(200);
      await instance.close();
      app = null;
    }
  });

  it('papel desconhecido: 403', async () => {
    const instance = await build({ user: { id: 'svc', role: 'SERVICE' } });
    expect((await post(instance, body())).statusCode).toBe(403);
  });

  it('modo demonstração (requireAuth=false) não exige usuário', async () => {
    const instance = await build({ user: null, requireAuth: false });
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/catalog' })).statusCode).toBe(200);
  });
});

describe('isolamento por operadora', () => {
  it('operadora divergente: 409 nas três rotas; igual (sem caixa) passa', async () => {
    const instance = await build();
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/catalog?operator=SPEEDYWAY' })).statusCode).toBe(409);
    expect((await post(instance, body({ operator: 'ITOP' }))).json()).toMatchObject({ code: 'OPERATOR_SCOPE_VIOLATION' });
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/hosts?operator=VNT' })).statusCode).toBe(409);
    expect((await post(instance, body({ operator: 'implantar' }))).statusCode).toBe(200);
  });

  it('toda resposta carrega a operadora da instalação', async () => {
    const instance = await build();
    expect((await post(instance, body())).json().operator).toBe('IMPLANTAR');
    expect((await instance.inject({ method: 'GET', url: '/api/charts/v1/catalog' })).json().operator).toBe('IMPLANTAR');
  });
});

describe('validação estrita (sem SQL, sem campos livres, sem eco de valores)', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['campo desconhecido no corpo', { sql: 'SELECT 1' }],
    ['campo desconhecido na consulta', { queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-up' }, where: '1=1' }] }],
    ['campo desconhecido no alvo', { queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-up', table: 'User' } }] }],
    ['métrica fora do catálogo', { queries: [{ refId: 'A', metric: 'pg_catalog.pg_user', target: { interfaceId: 'if-up' } }] }],
    ['id com aspas', { queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: "x'; DROP TABLE \"Device\";--" } }] }],
    ['acima de 60 consultas', { queries: Array.from({ length: 61 }, (_, index) => ({ refId: `R${index}`, metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if-up' } })) }],
    ['maxDataPoints acima de 1000', { maxDataPoints: 1001 }],
    ['maxDataPoints abaixo de 10', { maxDataPoints: 2 }],
    ['data sem fuso', { from: '2026-12-13T10:00:00' }],
    ['período acima de 366 dias', { from: new Date(now - 400 * 86_400_000).toISOString() }],
    ['período abaixo de 15 min', { from: new Date(now - 5 * 60_000).toISOString() }],
    ['agregação inválida para a métrica', { queries: [{ refId: 'A', metric: 'interface.errors.rx', target: { interfaceId: 'if-up' }, reducer: 'avg' }] }],
    ['alvo do tipo errado', { queries: [{ refId: 'A', metric: 'device.uptime.seconds', target: { interfaceId: 'if-up' } }] }],
  ];

  it.each(cases)('%s → 400 CHARTS_QUERY_INVALID', async (_name, extra) => {
    const instance = await build();
    const response = await post(instance, body(extra));
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('CHARTS_QUERY_INVALID');
  });

  it('a resposta de erro não ecoa o valor recebido', async () => {
    const instance = await build();
    const response = await post(instance, body({ queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: "x'; DROP TABLE secret--" } }] }));
    expect(response.body).not.toContain('DROP');
    expect(response.body).not.toContain('secret');
  });

  it('corpo acima de 64 KiB recusado', async () => {
    const instance = await build();
    const response = await post(instance, body({ padding: 'x'.repeat(70 * 1024) }));
    expect(response.statusCode).toBe(413);
  });
});

describe('consulta (fonte de demonstração)', () => {
  it('devolve série com metadados de qualidade e lacuna diária real, sem zeros inventados', async () => {
    const instance = await build();
    const response = await post(instance, body());
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const result = response.json().results[0];
    expect(result).toMatchObject({ refId: 'A', status: 'OK', source: 'RAW', unit: 'bps', target: { label: 'NE40-BRAS-01 · 100GE0/3/0', site: 'VTA' } });
    expect(result.points.length).toBeGreaterThan(10);
    expect(result.points.length).toBeLessThanOrEqual(300);
    expect(result.gaps.length).toBeGreaterThanOrEqual(1);
    expect(result.coverage.percent).toBeLessThan(100);
    expect(result.points.every(([, value]: [number, number]) => value > 0)).toBe(true);
    expect(result.notes.join(' ')).toMatch(/demonstração/);
  });

  it('nunca expõe IP de gerência', async () => {
    const instance = await build();
    const responses = [
      await post(instance, body({ queries: [{ refId: 'A', metric: 'device.cpu.percent', target: { deviceId: 'dev-bras' } }] })),
      await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/hosts' }),
      await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/interfaces?deviceId=dev-bras' }),
    ];
    for (const response of responses) expect(response.body).not.toContain('10.250.1.');
  });
});

describe('variáveis', () => {
  it('POPs, hosts por POP e interfaces por equipamento, paginados', async () => {
    const instance = await build();
    const sites = (await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/sites' })).json();
    expect(sites.options.map((option: { value: string }) => option.value)).toEqual(['POA', 'VTA']);
    const hosts = (await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/hosts?site=VTA' })).json();
    expect(hosts.options).toEqual([expect.objectContaining({ value: 'dev-bras', text: 'BRAS VTA' })]);
    const ifaces = (await instance.inject({ method: 'GET', url: '/api/charts/v1/variables/interfaces?deviceId=dev-bras&limit=1' })).json();
    expect(ifaces.pagination).toMatchObject({ limit: 1, returned: 1, total: 2, hasMore: true });
    expect(ifaces.options[0].text).toBe('100GE0/3/0 (UPLINK)');
  });

  it('limites: limit>200, offset>10000, mais de 20 equipamentos, tipo desconhecido, parâmetro extra', async () => {
    const instance = await build();
    const get = (url: string) => instance.inject({ method: 'GET', url });
    expect((await get('/api/charts/v1/variables/hosts?limit=201')).statusCode).toBe(400);
    expect((await get('/api/charts/v1/variables/hosts?offset=10001')).statusCode).toBe(400);
    const many = Array.from({ length: 21 }, (_, index) => `d${index}`).join(',');
    expect((await get(`/api/charts/v1/variables/interfaces?deviceId=${many}`)).statusCode).toBe(400);
    expect((await get('/api/charts/v1/variables/users')).statusCode).toBe(404);
    expect((await get('/api/charts/v1/variables/hosts?sql=1')).statusCode).toBe(400);
  });

  it('ids resolvem rótulos sem pesquisa e recusam identificadores inválidos ou em excesso', async () => {
    const instance = await build();
    const get = (url: string) => instance.inject({ method: 'GET', url });
    const all = (await get('/api/charts/v1/variables/interfaces?deviceId=dev-bras&limit=10')).json();
    const ids = all.options.map((option: { value: string }) => option.value);
    expect(ids.length).toBeGreaterThan(0);
    const resolved = (await get(`/api/charts/v1/variables/interfaces?ids=${ids.join(',')}&limit=200`)).json();
    expect(resolved.options.map((option: { value: string }) => option.value).sort()).toEqual([...ids].sort());
    const none = (await get('/api/charts/v1/variables/interfaces?ids=nao-existe')).json();
    expect(none.options).toEqual([]);
    const hosts = (await get('/api/charts/v1/variables/hosts?ids=dev-bras')).json();
    expect(hosts.options).toEqual([expect.objectContaining({ value: 'dev-bras', text: 'BRAS VTA' })]);
    expect((await get('/api/charts/v1/variables/interfaces?ids=invalido%20com%20espaco')).statusCode).toBe(400);
    const tooMany = Array.from({ length: 201 }, (_, index) => `id${index}`).join(',');
    expect((await get(`/api/charts/v1/variables/interfaces?ids=${tooMany}`)).statusCode).toBe(400);
  });
});

describe('modo somente leitura da instância', () => {
  it('libera apenas a rota de consulta (POST pelo corpo); qualquer outra escrita de gráficos continua bloqueada', () => {
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/query')).toBe(false);
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/query?x=1')).toBe(false);
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/dashboards')).toBe(true);
    // A allowlist é por caminho (como login/logout); não existe rota PUT/DELETE em /api/charts/v1/query (404).
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/query/../dashboards')).toBe(true);
  });
});
