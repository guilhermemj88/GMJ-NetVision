import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { CHART_DASHBOARD_TEMPLATES, exportChartDashboard, type ChartDashboardDefinition } from '@gmj/shared';
import { registerChartDashboardsRoutes } from './chart-dashboards-routes';
import { InMemoryChartDashboardRepository } from './infrastructure/chart-dashboards/chart-dashboard-repository';
import { ChartDashboardService, chartDashboardAccess, type ChartDashboardUser } from './infrastructure/chart-dashboards/chart-dashboard-service';
import { isReadOnlyRequestBlocked } from './read-only';

const USERS: Record<string, ChartDashboardUser> = {
  admin: { id: 'u-admin', role: 'ADMIN', name: 'Admin' },
  op: { id: 'u-op', role: 'OPERATOR', name: 'Operador' },
  op2: { id: 'u-op2', role: 'OPERATOR', name: 'Operador 2' },
  viewer: { id: 'u-viewer', role: 'VIEWER', name: 'Leitor' },
  guest: { id: 'u-guest', role: 'GUEST', name: 'Sem papel' },
};

const template = CHART_DASHBOARD_TEMPLATES[0]!;
const definition = (): ChartDashboardDefinition => {
  const { readOnly: _readOnly, ...rest } = structuredClone(template);
  return rest as ChartDashboardDefinition;
};

let app: FastifyInstance | null = null;
let audit: Array<{ action: string; userId: string }> = [];

async function build(options: { operator?: string; repository?: InMemoryChartDashboardRepository; limits?: { maxPerOwner?: number; maxSharedPerOperator?: number } } = {}) {
  const repository = options.repository ?? new InMemoryChartDashboardRepository((id) => Object.values(USERS).find((user) => user.id === id)?.name ?? null);
  audit = [];
  const service = new ChartDashboardService({
    repository,
    operator: options.operator ?? 'IMPLANTAR',
    audit: (event) => audit.push(event),
    ...(options.limits ? { limits: options.limits } : {}),
  });
  app = Fastify();
  registerChartDashboardsRoutes(app, {
    service,
    currentUser: async (request) => {
      const key = request.headers['x-test-user'];
      return typeof key === 'string' ? USERS[key] ?? null : null;
    },
  });
  await app.ready();
  return { app, repository };
}

afterEach(async () => {
  await app?.close();
  app = null;
});

type Inject = { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; payload?: unknown; as?: string };
async function call({ method, url, payload, as }: Inject) {
  return app!.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: as ? { 'x-test-user': as } : {} });
}

async function create(as: string, body: Record<string, unknown> = {}) {
  return call({ method: 'POST', url: '/api/charts/v1/dashboards', as, payload: { title: 'Uplinks VTA', visibility: 'PRIVATE', definition: definition(), ...body } });
}

describe('CRUD de dashboards', () => {
  it('cria, lê, renomeia, altera, duplica e elimina com versão', async () => {
    await build();
    const created = await create('op', { description: 'Tráfego dos uplinks' });
    expect(created.statusCode).toBe(201);
    const record = created.json();
    expect(record.uid).toMatch(/^uplinks-vta-[a-f0-9]{8}$/);
    expect(record.version).toBe(1);
    expect(record.definition.title).toBe('Uplinks VTA');
    expect(record.definition.description).toBe('Tráfego dos uplinks');
    expect(record.definition.uid).toBe(record.uid);
    expect(record.definition.readOnly).toBeUndefined();
    expect(record.owner).toEqual({ id: 'u-op', name: 'Operador' });
    expect(created.headers.etag).toBe('"1"');
    expect(created.headers['cache-control']).toBe('no-store');

    const read = await call({ method: 'GET', url: `/api/charts/v1/dashboards/${record.id}`, as: 'op' });
    expect(read.statusCode).toBe(200);
    expect(read.json().definition).toEqual(record.definition);

    const renamed = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${record.id}`, as: 'op', payload: { version: 1, title: 'Uplinks POA' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ title: 'Uplinks POA', version: 2, definition: { title: 'Uplinks POA', uid: record.uid } });

    const changed = definition();
    changed.panels = changed.panels.slice(0, 2);
    changed.time = { from: 'now-7d', to: 'now' };
    const edited = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${record.id}`, as: 'op', payload: { version: 2, definition: changed } });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ version: 3, panelCount: 2, title: 'Uplinks POA', definition: { time: { from: 'now-7d', to: 'now' } } });

    const copy = await call({ method: 'POST', url: `/api/charts/v1/dashboards/${record.id}/duplicate`, as: 'op', payload: {} });
    expect(copy.statusCode).toBe(201);
    expect(copy.json()).toMatchObject({ title: 'Uplinks POA (cópia)', visibility: 'PRIVATE', version: 1, panelCount: 2 });
    expect(copy.json().uid).not.toBe(record.uid);

    const list = await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'op' });
    expect(list.json().dashboards).toHaveLength(2);
    expect(list.json().capabilities).toEqual({ canCreate: true, canShare: true });

    expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${record.id}?version=2`, as: 'op' })).statusCode).toBe(409);
    expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${record.id}?version=3`, as: 'op' })).statusCode).toBe(204);
    expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${record.id}`, as: 'op' })).statusCode).toBe(404);
    expect(audit.map((event) => event.action)).toEqual(['create', 'update', 'update', 'duplicate', 'delete']);
  });

  it('inicialização concorrente de catálogo é idempotente no banco e não sobrescreve personalizações', async () => {
    class RacingRepository extends InMemoryChartDashboardRepository {
      override async getByUid(operator: string, uid: string) {
        await Promise.resolve();
        return super.getByUid(operator, uid);
      }
    }
    const repository = new RacingRepository((id) => Object.values(USERS).find((user) => user.id === id)?.name ?? null);
    await build({ repository });
    const seed = {
      ...definition(),
      uid: 'clientes-implantar',
      title: 'CLIENTES',
      description: 'Dashboard de catálogo',
      tags: ['catalogo:clientes'],
      catalogOrigin: { key: 'clients', version: '1' },
    };
    const payload = { catalogKey: 'clients', definition: seed };
    const [first, second] = await Promise.all([
      call({ method: 'POST', url: '/api/charts/v1/dashboards/catalog', as: 'admin', payload }),
      call({ method: 'POST', url: '/api/charts/v1/dashboards/catalog', as: 'admin', payload }),
    ]);
    expect([first.statusCode, second.statusCode].sort((a, b) => a - b)).toEqual([200, 201]);
    expect(first.json().id).toBe(second.json().id);
    expect(first.json()).toMatchObject({ uid: 'clientes-implantar', title: 'CLIENTES', visibility: 'SHARED', version: 1, owner: { id: 'u-admin' } });
    const list = await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'admin' });
    expect(list.json().dashboards).toHaveLength(1);
    expect(audit.filter((event) => event.action === 'create')).toHaveLength(1);

    const forbidden = await call({ method: 'POST', url: '/api/charts/v1/dashboards/catalog', as: 'op', payload });
    expect(forbidden.statusCode).toBe(403);

    const updated = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${first.json().id}`, as: 'admin', payload: { version: 1, title: 'CLIENTES personalizado' } });
    expect(updated.statusCode).toBe(200);
    const repeated = await call({ method: 'POST', url: '/api/charts/v1/dashboards/catalog', as: 'admin', payload });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toMatchObject({ id: first.json().id, title: 'CLIENTES personalizado', version: 2 });
  });

  it('duplica dashboard de catálogo sem herdar origem/tags e preserva seções V2 no round-trip', async () => {
    await build();
    const base = definition();
    const v2 = {
      ...base,
      schemaVersion: 2 as const,
      compare24h: true,
      tags: ['catalogo:clientes', 'minha-tag'],
      catalogOrigin: { key: 'clients', version: '1' },
      sections: [{ id: 's1', title: 'Seção 1', collapsible: true }],
      panels: base.panels.map((panel) => ({ ...panel, sectionId: 's1' })),
    };
    const created = await create('admin', { title: 'CLIENTES', visibility: 'SHARED', definition: v2 });
    expect(created.statusCode).toBe(201);
    const record = created.json();
    expect(record.tags).toEqual(['catalogo:clientes', 'minha-tag']);
    expect(record.definition.catalogOrigin).toEqual({ key: 'clients', version: '1' });
    expect(record.definition.sections).toEqual(v2.sections);
    expect(record.panelCount).toBe(v2.panels.length);

    const copy = await call({ method: 'POST', url: `/api/charts/v1/dashboards/${record.id}/duplicate`, as: 'admin', payload: {} });
    expect(copy.statusCode).toBe(201);
    const copied = copy.json();
    expect(copied.definition.catalogOrigin).toBeUndefined();
    expect(copied.tags).toEqual(['minha-tag']);
    expect(copied.definition.sections).toEqual(v2.sections);
    expect(copied.definition.panels.every((panel: { sectionId?: string }) => panel.sectionId === 's1')).toBe(true);
    expect(copied.panelCount).toBe(v2.panels.length);
  });

  it('valida rascunhos sem gravar nada (base do modo rascunho e da futura AION)', async () => {
    const { repository } = await build();
    const ok = await call({ method: 'POST', url: '/api/charts/v1/dashboards/validate', as: 'viewer', payload: { definition: template } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().ok).toBe(true);
    expect(ok.json().dashboard.readOnly).toBeUndefined();
    const bad = await call({ method: 'POST', url: '/api/charts/v1/dashboards/validate', as: 'viewer', payload: { definition: { ...definition(), panels: 'x' } } });
    expect(bad.json()).toMatchObject({ ok: false, dashboard: null });
    expect(await repository.countOwned('IMPLANTAR', 'u-viewer')).toBe(0);
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/dashboards/validate')).toBe(false);
    expect(isReadOnlyRequestBlocked('POST', '/api/charts/v1/dashboards')).toBe(true);
    expect(isReadOnlyRequestBlocked('PUT', '/api/charts/v1/dashboards/x')).toBe(true);
    expect(isReadOnlyRequestBlocked('DELETE', '/api/charts/v1/dashboards/x')).toBe(true);
  });
});

describe('RBAC', () => {
  it('exige sessão e papel conhecido', async () => {
    await build();
    expect((await call({ method: 'GET', url: '/api/charts/v1/dashboards' })).statusCode).toBe(401);
    expect((await call({ method: 'POST', url: '/api/charts/v1/dashboards/validate', payload: { definition: template } })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'guest' })).statusCode).toBe(403);
  });

  it('VIEWER guarda apenas dashboards pessoais e não altera partilhados', async () => {
    await build();
    expect((await create('viewer', { visibility: 'SHARED' })).statusCode).toBe(403);
    const own = (await create('viewer')).json();
    expect(own.permissions).toEqual({ canEdit: true, canDelete: true, canShare: false });
    const share = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'viewer', payload: { version: 1, visibility: 'SHARED' } });
    expect(share.statusCode).toBe(403);
    expect(share.json().code).toBe('CHARTS_DASHBOARD_SHARE_FORBIDDEN');

    const shared = (await create('op', { visibility: 'SHARED' })).json();
    const list = (await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'viewer' })).json();
    expect(list.capabilities).toEqual({ canCreate: true, canShare: false });
    expect(list.dashboards.find((item: { id: string }) => item.id === shared.id).permissions).toEqual({ canEdit: false, canDelete: false, canShare: false });
    expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${shared.id}`, as: 'viewer' })).statusCode).toBe(200);
    expect((await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${shared.id}`, as: 'viewer', payload: { version: 1, title: 'X' } })).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${shared.id}?version=1`, as: 'viewer' })).statusCode).toBe(403);
    // Pode duplicar o partilhado para uma cópia pessoal.
    const copy = await call({ method: 'POST', url: `/api/charts/v1/dashboards/${shared.id}/duplicate`, as: 'viewer', payload: {} });
    expect(copy.statusCode).toBe(201);
    expect(copy.json().visibility).toBe('PRIVATE');
    expect((await call({ method: 'POST', url: `/api/charts/v1/dashboards/${shared.id}/duplicate`, as: 'viewer', payload: { visibility: 'SHARED' } })).statusCode).toBe(403);
  });

  it('pessoais de outro usuário são invisíveis (404) até para ADMIN', async () => {
    await build();
    const secret = (await create('op')).json();
    for (const as of ['op2', 'viewer', 'admin']) {
      expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${secret.id}`, as })).statusCode).toBe(404);
      expect((await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${secret.id}`, as, payload: { version: 1, title: 'x' } })).statusCode).toBe(404);
      expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${secret.id}?version=1`, as })).statusCode).toBe(404);
      expect((await call({ method: 'POST', url: `/api/charts/v1/dashboards/${secret.id}/duplicate`, as, payload: {} })).statusCode).toBe(404);
      const list = (await call({ method: 'GET', url: '/api/charts/v1/dashboards', as })).json();
      expect(list.dashboards.map((item: { id: string }) => item.id)).not.toContain(secret.id);
    }
  });

  it('OPERATOR edita só os partilhados que criou; ADMIN edita todos os partilhados e órfãos', async () => {
    const { repository } = await build();
    const shared = (await create('op', { visibility: 'SHARED' })).json();
    expect((await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${shared.id}`, as: 'op2', payload: { version: 1, title: 'x' } })).statusCode).toBe(403);
    const byAdmin = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${shared.id}`, as: 'admin', payload: { version: 1, title: 'Revisto' } });
    expect(byAdmin.statusCode).toBe(200);

    const privateOrphan = (await create('op2')).json();
    repository.orphanOwner('u-op2');
    const adminList = (await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'admin' })).json();
    expect(adminList.dashboards.find((item: { id: string }) => item.id === privateOrphan.id)).toMatchObject({ owner: null, permissions: { canDelete: true } });
    expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${privateOrphan.id}`, as: 'op' })).statusCode).toBe(404);
    expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${privateOrphan.id}?version=1`, as: 'admin' })).statusCode).toBe(204);
  });

  it('matriz de permissões', () => {
    const cases: Array<[string, string | null, 'PRIVATE' | 'SHARED', ReturnType<typeof chartDashboardAccess>]> = [
      ['viewer', 'u-viewer', 'PRIVATE', { canEdit: true, canDelete: true, canShare: false }],
      ['viewer', 'u-viewer', 'SHARED', { canEdit: false, canDelete: false, canShare: false }],
      ['viewer', 'u-op', 'SHARED', { canEdit: false, canDelete: false, canShare: false }],
      ['viewer', 'u-op', 'PRIVATE', null],
      ['viewer', null, 'PRIVATE', null],
      ['op', 'u-op', 'SHARED', { canEdit: true, canDelete: true, canShare: true }],
      ['op', 'u-op2', 'SHARED', { canEdit: false, canDelete: false, canShare: false }],
      ['op', null, 'SHARED', { canEdit: false, canDelete: false, canShare: false }],
      ['admin', 'u-op', 'SHARED', { canEdit: true, canDelete: true, canShare: true }],
      ['admin', 'u-op', 'PRIVATE', null],
      ['admin', null, 'PRIVATE', { canEdit: true, canDelete: true, canShare: true }],
    ];
    for (const [user, ownerId, visibility, expected] of cases) expect(chartDashboardAccess(USERS[user]!, { ownerId, visibility })).toEqual(expected);
  });
});

describe('isolamento por operadora', () => {
  it('recusa operadora divergente em todas as rotas', async () => {
    await build({ operator: 'IMPLANTAR' });
    const own = (await create('op')).json();
    const responses = await Promise.all([
      call({ method: 'GET', url: '/api/charts/v1/dashboards?operator=VNT', as: 'op' }),
      call({ method: 'GET', url: `/api/charts/v1/dashboards/${own.id}?operator=VNT`, as: 'op' }),
      create('op', { operator: 'VNT' }),
      call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op', payload: { version: 1, operator: 'VNT' } }),
      call({ method: 'POST', url: `/api/charts/v1/dashboards/${own.id}/duplicate`, as: 'op', payload: { operator: 'VNT' } }),
      call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${own.id}?version=1&operator=VNT`, as: 'op' }),
      call({ method: 'POST', url: '/api/charts/v1/dashboards/validate', as: 'op', payload: { definition: template, operator: 'VNT' } }),
    ]);
    for (const response of responses) expect([response.statusCode, response.json().code]).toEqual([409, 'OPERATOR_SCOPE_VIOLATION']);
    expect((await call({ method: 'GET', url: '/api/charts/v1/dashboards?operator=implantar', as: 'op' })).statusCode).toBe(200);
  });

  it('o mesmo banco com outra operadora não enxerga nem altera registros', async () => {
    const repository = new InMemoryChartDashboardRepository();
    await build({ operator: 'IMPLANTAR', repository });
    const own = (await create('op', { visibility: 'SHARED' })).json();
    await app!.close();
    await build({ operator: 'VNT', repository });
    expect((await call({ method: 'GET', url: '/api/charts/v1/dashboards', as: 'op' })).json().dashboards).toEqual([]);
    expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op' })).statusCode).toBe(404);
    expect((await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${own.id}?version=1`, as: 'admin' })).statusCode).toBe(404);
    expect(await repository.countShared('IMPLANTAR')).toBe(1);
  });
});

describe('concorrência', () => {
  it('duas sessões com a mesma versão: a segunda recebe 409 com a versão atual', async () => {
    await build();
    const own = (await create('op')).json();
    const [first, second] = await Promise.all([
      call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op', payload: { version: 1, title: 'Sessão A' } }),
      call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op', payload: { version: 1, title: 'Sessão B' } }),
    ]);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([200, 409]);
    const conflict = first.statusCode === 409 ? first : second;
    expect(conflict.json()).toMatchObject({ code: 'CHARTS_DASHBOARD_VERSION_CONFLICT', currentVersion: 2 });
    const final = (await call({ method: 'GET', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op' })).json();
    expect(final.version).toBe(2);
    expect(['Sessão A', 'Sessão B']).toContain(final.title);
  });

  it('a condição de versão também vale dentro do repositório (corrida entre a leitura e a gravação)', async () => {
    const repository = new InMemoryChartDashboardRepository();
    await build({ repository });
    const own = (await create('op')).json();
    const realUpdate = repository.update.bind(repository);
    let raced = false;
    repository.update = async (operator, id, version, patch) => {
      if (!raced) {
        raced = true;
        await realUpdate(operator, id, version, { title: 'Outra sessão' });
      }
      return realUpdate(operator, id, version, patch);
    };
    const response = await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op', payload: { version: 1, title: 'Minha' } });
    expect(response.statusCode).toBe(409);
    expect(response.json().currentVersion).toBe(2);
  });

  it('eliminar com versão antiga não apaga', async () => {
    await build();
    const own = (await create('op')).json();
    await call({ method: 'PUT', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op', payload: { version: 1, title: 'Nova' } });
    const stale = await call({ method: 'DELETE', url: `/api/charts/v1/dashboards/${own.id}?version=1`, as: 'op' });
    expect(stale.statusCode).toBe(409);
    expect((await call({ method: 'GET', url: `/api/charts/v1/dashboards/${own.id}`, as: 'op' })).statusCode).toBe(200);
  });
});

describe('entradas maliciosas', () => {
  it('recusa campos extra, SQL, scripts e tipos errados sem ecoar o conteúdo', async () => {
    const { repository } = await build();
    const evil = definition() as unknown as Record<string, unknown> & { panels: Array<Record<string, unknown>> };
    evil.panels[0]!.queries = [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: "x'; DROP TABLE \"User\"; --" } }];
    evil.sql = 'SELECT password FROM "User"';
    const response = await create('op', { definition: evil });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('CHARTS_DASHBOARD_INVALID');
    expect(response.body).not.toContain('DROP');
    expect(response.body).not.toContain('SELECT');

    const extra = await call({ method: 'POST', url: '/api/charts/v1/dashboards', as: 'op', payload: { title: 'x', visibility: 'PRIVATE', definition: definition(), ownerId: 'u-admin', version: 99 } });
    expect(extra.statusCode).toBe(400);
    expect(extra.json().issues[0].message).toBe('Campo não permitido.');

    const badVisibility = await create('op', { visibility: 'PUBLIC' });
    expect(badVisibility.statusCode).toBe(400);
    const longTitle = await create('op', { title: 'x'.repeat(121) });
    expect(longTitle.statusCode).toBe(400);
    const notObject = await create('op', { definition: [1, 2, 3] });
    expect(notObject.statusCode).toBe(400);
    const cpuHistory = definition();
    cpuHistory.panels[0]!.queries = [{ refId: 'C', metric: 'device.cpu.percent', target: { deviceId: 'dev-1' } }];
    expect((await create('op', { definition: cpuHistory })).statusCode).toBe(400);
    expect(await repository.countOwned('IMPLANTAR', 'u-op')).toBe(0);
  });

  it('JSON malformado, prototype pollution, corpo gigante e ids estranhos', async () => {
    await build();
    const malformed = await app!.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { 'x-test-user': 'op', 'content-type': 'application/json' }, payload: '{"title": "x", ' });
    expect(malformed.statusCode).toBe(400);
    const polluted = await app!.inject({
      method: 'POST',
      url: '/api/charts/v1/dashboards',
      headers: { 'x-test-user': 'op', 'content-type': 'application/json' },
      payload: `{"title":"x","visibility":"PRIVATE","definition":${JSON.stringify(definition())},"__proto__":{"role":"ADMIN"}}`,
    });
    expect(polluted.statusCode).toBe(400);
    expect(({} as Record<string, unknown>).role).toBeUndefined();
    const huge = definition();
    huge.description = 'x'.repeat(200 * 1024);
    const tooBig = await create('op', { definition: huge });
    expect([400, 413]).toContain(tooBig.statusCode);
    expect((await call({ method: 'GET', url: '/api/charts/v1/dashboards/..%2F..%2Fetc', as: 'op' })).statusCode).toBe(404);
    expect((await call({ method: 'DELETE', url: '/api/charts/v1/dashboards/abc?version=zero', as: 'op' })).statusCode).toBe(400);
  });

  it('importação exportada (envelope) é aceita só depois de convertida em definição', async () => {
    await build();
    const envelope = exportChartDashboard(template);
    expect((await create('op', { definition: envelope })).statusCode).toBe(400);
    expect((await create('op', { definition: envelope.dashboard })).statusCode).toBe(201);
  });
});

describe('limites', () => {
  it('por usuário e partilhados por operadora', async () => {
    await build({ limits: { maxPerOwner: 2, maxSharedPerOperator: 1 } });
    expect((await create('op', { visibility: 'SHARED' })).statusCode).toBe(201);
    expect((await create('op2', { visibility: 'SHARED' })).json().code).toBe('CHARTS_DASHBOARD_LIMIT');
    expect((await create('op')).statusCode).toBe(201);
    const third = await create('op');
    expect(third.statusCode).toBe(409);
    expect(third.json().code).toBe('CHARTS_DASHBOARD_LIMIT');
  });
});

describe('guarda estática da persistência', () => {
  it('sem SQL cru e sem acesso a outras tabelas', () => {
    const dir = join(__dirname, 'infrastructure', 'chart-dashboards');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(source, file).not.toMatch(/\$executeRaw|\$queryRaw|Prisma\.raw|Prisma\.sql/);
      const models = [...source.matchAll(/\b(?:db|tx|prisma|this\.db)\.(\w+)\.(?:find|create|update|delete|count|upsert|aggregate)/g)].map((match) => match[1]);
      expect(models.every((model) => model === 'chartDashboard' || model === 'chartDashboardSection'), `${file}: ${models.join(',')}`).toBe(true);
    }
  });
});
