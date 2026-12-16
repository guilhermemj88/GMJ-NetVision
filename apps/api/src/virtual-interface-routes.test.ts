import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartInventory, InterfaceTarget } from './infrastructure/charts/chart-source';
import { InMemoryVirtualInterfaceRepository } from './infrastructure/virtual-interfaces/in-memory-virtual-interface-repository';
import type { VirtualInterfaceDataSource, VirtualMemberHourlySample, VirtualMemberTrafficSample } from './infrastructure/virtual-interfaces/virtual-interface-data-source';
import { VirtualInterfaceService, type VirtualInterfaceUser } from './infrastructure/virtual-interfaces/virtual-interface-service';
import {
  VirtualInterfaceConversionError,
  type VirtualInterfaceConversionService,
} from './infrastructure/virtual-interfaces/virtual-interface-conversion-service';
import { registerVirtualInterfaceRoutes } from './virtual-interface-routes';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const HOUR = 3_600_000;

const USERS: Record<string, VirtualInterfaceUser> = {
  admin: { id: 'admin-1', role: 'ADMIN', name: 'Admin' },
  operator: { id: 'op-1', role: 'OPERATOR', name: 'Operador' },
  viewer: { id: 'viewer-1', role: 'VIEWER', name: 'Leitor' },
};

class FakeSource implements VirtualInterfaceDataSource {
  private readonly raw: VirtualMemberTrafficSample[] = [];
  constructor() {
    for (const [id, rx, tx] of [
      ['if-1', 1000, 4000],
      ['if-2', 2000, 5000],
    ] as const) {
      for (let t = NOW - 60 * HOUR; t <= NOW + 2 * HOUR; t += 300_000) this.raw.push({ interfaceId: id, timestamp: t, rxBps: rx, txBps: tx });
    }
  }
  async memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit = 250_000): Promise<VirtualMemberTrafficSample[]> {
    const ids = new Set(interfaceIds);
    return this.raw.filter((row) => ids.has(row.interfaceId) && row.timestamp >= fromMs && row.timestamp < toMs).slice(0, limit);
  }
  async memberHourlyRows(): Promise<VirtualMemberHourlySample[]> {
    return [];
  }
}

const INTERFACES: Record<string, InterfaceTarget> = {
  'if-1': { id: 'if-1', name: '100GE0/1', alias: 'A', speedBps: 100e9, deviceId: 'dev-1', hostname: 'BNG-1', site: 'VTA' },
  'if-2': { id: 'if-2', name: '100GE0/2', alias: 'B', speedBps: 100e9, deviceId: 'dev-2', hostname: 'BNG-2', site: 'VTA' },
};

const INVENTORY: ChartInventory = {
  getInterface: async (id) => INTERFACES[id] ?? null,
  getDevice: async () => null,
  getBgpPeer: async () => null,
  listSites: async () => ({ items: [], total: 0 }),
  listHosts: async () => ({ items: [], total: 0 }),
  listInterfaces: async () => ({ items: [], total: 0 }),
  listBgpPeers: async () => ({ items: [], total: 0 }),
};

let app: FastifyInstance | null = null;

async function build(options: { service?: VirtualInterfaceService | null; available?: boolean; conversion?: VirtualInterfaceConversionService | null } = {}) {
  app = Fastify();
  let service = options.service;
  if (service === undefined) {
    service = new VirtualInterfaceService({
      repository: new InMemoryVirtualInterfaceRepository(),
      source: new FakeSource(),
      inventory: INVENTORY,
      operator: 'IMPLANTAR',
      pollIntervalSeconds: 60,
      now: () => NOW,
    });
  }
  registerVirtualInterfaceRoutes(app, {
    service: service ?? null,
    conversion: options.conversion ?? null,
    currentUser: async (request) => {
      const key = request.headers['x-test-user'];
      return typeof key === 'string' ? USERS[key] ?? null : null;
    },
    ...(options.available !== undefined ? { available: async () => options.available! } : {}),
  });
  await app.ready();
  return { app, service };
}

afterEach(async () => {
  await app?.close();
  app = null;
});

type CallOptions = { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; payload?: unknown; as?: string };
async function call({ method, url, payload, as }: CallOptions) {
  return app!.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: as ? { 'x-test-user': as } : {} });
}

describe('Rotas de interfaces virtuais', () => {
  it('exige autenticação e aplica RBAC/isolamento', async () => {
    await build();
    expect((await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces' })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces', as: 'viewer' })).statusCode).toBe(200);
    expect((await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces?operator=VNT', as: 'viewer' })).statusCode).toBe(409);
    expect(
      (
        await call({
          method: 'POST',
          url: '/api/charts/v1/virtual-interfaces',
          as: 'viewer',
          payload: { name: 'X', members: [{ interfaceId: 'if-1' }] },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await call({
          method: 'GET',
          url: '/api/charts/v1/virtual-interfaces/conversion/candidates',
          as: 'viewer',
        })
      ).statusCode,
    ).toBe(503);
  });

  it('cria, lista, detalha, edita com versão, faz backfill e arquiva', async () => {
    await build();
    const created = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces',
      as: 'admin',
      payload: {
        name: 'TUDDO-TOTAL',
        description: 'Soma TUDDO',
        members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
        cadenceMode: 'MANUAL',
        cadenceSeconds: 300,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers.etag).toBe('"1"');
    expect(created.headers['cache-control']).toBe('no-store');
    const record = created.json();
    expect(record).toMatchObject({
      operator: 'IMPLANTAR',
      name: 'TUDDO-TOTAL',
      cadenceSeconds: 300,
      permissions: { canManage: true },
      status: { state: 'READY', fresh: true, membersExpected: 2, membersPresent: 2 },
    });

    const list = await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces?q=TUDDO', as: 'viewer' });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ operator: 'IMPLANTAR', pagination: { total: 1, returned: 1, hasMore: false } });
    expect(list.json().interfaces[0].permissions.canManage).toBe(false);

    const detail = await call({ method: 'GET', url: `/api/charts/v1/virtual-interfaces/${record.id}`, as: 'viewer' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().id).toBe(record.id);

    const extraField = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces',
      as: 'admin',
      payload: { name: 'X', members: [{ interfaceId: 'if-1' }], sql: 'drop table' },
    });
    expect(extraField.statusCode).toBe(400);
    expect(extraField.json().issues[0]).toMatchObject({ message: 'Campo não permitido.' });

    const duplicate = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces',
      as: 'admin',
      payload: { name: 'OUTRA', members: [{ interfaceId: 'if-2' }, { interfaceId: 'if-1' }] },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('VIRTUAL_INTERFACE_DUPLICATE_MEMBERS');

    const viewerEdit = await call({
      method: 'PUT',
      url: `/api/charts/v1/virtual-interfaces/${record.id}`,
      as: 'viewer',
      payload: { version: 1, name: 'NOVO' },
    });
    expect(viewerEdit.statusCode).toBe(403);

    const edited = await call({
      method: 'PUT',
      url: `/api/charts/v1/virtual-interfaces/${record.id}`,
      as: 'admin',
      payload: { version: 1, name: 'TUDDO-TOTAL-2', description: 'Atualizada' },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ name: 'TUDDO-TOTAL-2', version: 2 });
    expect(edited.headers.etag).toBe('"2"');

    const stale = await call({
      method: 'PUT',
      url: `/api/charts/v1/virtual-interfaces/${record.id}`,
      as: 'admin',
      payload: { version: 1, name: 'CONFLITO' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('VIRTUAL_INTERFACE_VERSION_CONFLICT');

    const viewerBackfill = await call({
      method: 'POST',
      url: `/api/charts/v1/virtual-interfaces/${record.id}/backfill`,
      as: 'viewer',
      payload: { from: new Date(NOW - 48 * HOUR).toISOString() },
    });
    expect(viewerBackfill.statusCode).toBe(403);
    const backfill = await call({
      method: 'POST',
      url: `/api/charts/v1/virtual-interfaces/${record.id}/backfill`,
      as: 'admin',
      payload: { from: new Date(NOW - 48 * HOUR).toISOString() },
    });
    expect(backfill.statusCode).toBe(202);
    expect(backfill.json().job.mode).toBe('MANUAL');

    const archived = await call({ method: 'DELETE', url: `/api/charts/v1/virtual-interfaces/${record.id}?version=2`, as: 'admin' });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ archived: true, enabled: false, status: { state: 'DISABLED' } });

    const archivedEdit = await call({
      method: 'PUT',
      url: `/api/charts/v1/virtual-interfaces/${record.id}`,
      as: 'admin',
      payload: { version: 3, name: 'ARQUIVADA' },
    });
    expect(archivedEdit.statusCode).toBe(409);
    expect(archivedEdit.json().code).toBe('VIRTUAL_INTERFACE_ARCHIVED');

    const missing = await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces/nao-existe', as: 'viewer' });
    expect(missing.statusCode).toBe(404);
  });

  it('devolve indisponibilidade explícita sem estrutura ou capacidade', async () => {
    await build({ service: null });
    const list = await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces', as: 'admin' });
    expect(list.statusCode).toBe(503);
    expect(list.json().code).toBe('VIRTUAL_INTERFACE_UNAVAILABLE');
    const create = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces',
      as: 'admin',
      payload: { name: 'X', members: [{ interfaceId: 'if-1' }] },
    });
    expect(create.statusCode).toBe(503);

    await app?.close();
    await build({ available: false });
    const unavailable = await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces', as: 'viewer' });
    expect(unavailable.statusCode).toBe(503);
  });

  it('expõe rotas de conversão com confirmação explícita, escopo e mapeamento de erro', async () => {
    const candidates = vi.fn(async () => ({ operator: 'IMPLANTAR', candidates: [] }));
    const validate = vi.fn(async () => ({
      ok: true,
      candidateKey: 'key-1',
      virtualInterfaceId: null,
      checks: [],
      message: 'Equivalência validada.',
    }));
    const apply = vi.fn(async () => ({
      virtualInterface: { id: 'vif-1', name: 'TUDDO-TOTAL' },
      validation: { ok: true, candidateKey: 'key-1', virtualInterfaceId: 'vif-1', checks: [], message: 'ok' },
      updatedDashboards: [],
      skippedDashboards: [],
    }));
    const conversion = { candidates, validate, apply } as unknown as VirtualInterfaceConversionService;
    await build({ conversion });

    const listed = await call({ method: 'GET', url: '/api/charts/v1/virtual-interfaces/conversion/candidates', as: 'admin' });
    expect(listed.statusCode).toBe(200);
    expect(candidates).toHaveBeenCalledWith(expect.objectContaining({ id: 'admin-1', role: 'ADMIN' }));

    const wrongScope = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces/conversion/validate',
      as: 'admin',
      payload: { candidateKey: 'key-1', operator: 'VNT' },
    });
    expect(wrongScope.statusCode).toBe(409);
    expect(validate).not.toHaveBeenCalled();

    const validated = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces/conversion/validate',
      as: 'admin',
      payload: { candidateKey: 'key-1' },
    });
    expect(validated.statusCode).toBe(200);
    expect(validated.json().message).toBe('Equivalência validada.');

    const missingConfirm = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces/conversion/apply',
      as: 'admin',
      payload: { candidateKey: 'key-1' },
    });
    expect(missingConfirm.statusCode).toBe(400);
    expect(apply).not.toHaveBeenCalled();

    const applied = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces/conversion/apply',
      as: 'admin',
      payload: { candidateKey: 'key-1', confirm: true, name: 'TUDDO-TOTAL', dashboardIds: ['dash-1'] },
    });
    expect(applied.statusCode).toBe(200);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ role: 'ADMIN' }), {
      candidateKey: 'key-1',
      confirm: true,
      name: 'TUDDO-TOTAL',
      dashboardIds: ['dash-1'],
    });

    validate.mockRejectedValueOnce(new VirtualInterfaceConversionError(422, 'VIRTUAL_CONVERSION_NOT_EQUIVALENT', 'Não equivalente', { validation: { ok: false } }));
    const rejected = await call({
      method: 'POST',
      url: '/api/charts/v1/virtual-interfaces/conversion/validate',
      as: 'admin',
      payload: { candidateKey: 'key-1' },
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toMatchObject({ code: 'VIRTUAL_CONVERSION_NOT_EQUIVALENT', validation: { ok: false } });
  });
});
