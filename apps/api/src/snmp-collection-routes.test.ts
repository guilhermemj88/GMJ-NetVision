import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveSnmpCollectionCadence } from '@gmj/shared';
import { SnmpCollectionService, type SnmpCollectionUser } from './infrastructure/snmp/snmp-collection-service';
import type {
  SnmpCollectionAssignRecord,
  SnmpCollectionDevicePolicyRow,
  SnmpCollectionDeviceSummaryRow,
  SnmpCollectionEffectiveRow,
  SnmpCollectionInventoryFilter,
  SnmpCollectionInventoryRow,
  SnmpCollectionInterfacePolicyRow,
  SnmpCollectionRepository,
  SnmpCollectionSettingRow,
} from './infrastructure/snmp/snmp-collection-repository';
import { registerSnmpCollectionRoutes } from './snmp-collection-routes';

const USERS: Record<string, SnmpCollectionUser> = {
  admin: { id: 'admin-1', role: 'ADMIN', name: 'Admin' },
  operator: { id: 'op-1', role: 'OPERATOR', name: 'Operador' },
  viewer: { id: 'viewer-1', role: 'VIEWER', name: 'Leitor' },
};

const BASE = [
  { interfaceId: 'if-a', deviceId: 'dev-1', deviceName: 'SPO-6750', hostname: 'spo-6750', vendor: 'Huawei', model: 'S6750', interfaceName: 'Eth-Trunk23', alias: 'TUDDO', description: 'Uplink TUDDO', ifIndex: 23, speedBps: 10e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'if-b', deviceId: 'dev-1', deviceName: 'SPO-6750', hostname: 'spo-6750', vendor: 'Huawei', model: 'S6750', interfaceName: 'Eth-Trunk24', alias: 'IX', description: 'Uplink IX', ifIndex: 24, speedBps: 10e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'if-c', deviceId: 'dev-2', deviceName: 'VTA-MX204', hostname: 'vta-mx204', vendor: 'Juniper', model: 'MX204', interfaceName: 'et-0/0/0', alias: 'SEABORN', description: 'Seaborn', ifIndex: 502, speedBps: 100e9, operStatus: 'UP', adminStatus: 'UP' },
];

class FakeRepository implements SnmpCollectionRepository {
  setting: SnmpCollectionSettingRow | null = null;
  devicePolicies = new Map<string, SnmpCollectionDevicePolicyRow>();
  interfacePolicies = new Map<string, SnmpCollectionInterfacePolicyRow>();

  async getSetting(operator: string) {
    return this.setting && this.setting.operator === operator ? this.setting : null;
  }
  async saveSetting(operator: string, defaultCadenceSeconds: number | null, userId: string | null) {
    this.setting = defaultCadenceSeconds === null ? null : { operator, defaultCadenceSeconds, updatedAt: new Date('2026-12-20T12:00:00Z'), updatedById: userId };
  }
  async listDevicePolicies() {
    return [...this.devicePolicies.values()];
  }
  async getDevicePolicy(_operator: string, deviceId: string) {
    return this.devicePolicies.get(deviceId) ?? null;
  }
  async saveDevicePolicy(operator: string, deviceId: string, cadenceSeconds: number | null, note: string | null, userId: string | null) {
    if (cadenceSeconds === null) this.devicePolicies.delete(deviceId);
    else this.devicePolicies.set(deviceId, { deviceId, operator, cadenceSeconds, note, updatedAt: new Date('2026-12-20T12:00:00Z'), updatedById: userId } as SnmpCollectionDevicePolicyRow);
  }
  async listInterfacePolicies() {
    return [...this.interfacePolicies.values()];
  }
  async saveInterfacePolicies(operator: string, items: readonly SnmpCollectionAssignRecord[], userId: string | null) {
    for (const item of items) {
      if (item.cadenceSeconds === null) this.interfacePolicies.delete(item.interfaceId);
      else
        this.interfacePolicies.set(item.interfaceId, {
          interfaceId: item.interfaceId,
          operator,
          cadenceSeconds: item.cadenceSeconds,
          note: item.note,
          updatedAt: new Date('2026-12-20T12:00:00Z'),
          updatedById: userId,
        } as SnmpCollectionInterfacePolicyRow);
    }
  }
  private resolve(row: (typeof BASE)[number], normal: number) {
    const resolution = resolveSnmpCollectionCadence({
      normalCadenceSeconds: normal,
      globalCadenceSeconds: this.setting?.defaultCadenceSeconds ?? null,
      deviceCadenceSeconds: this.devicePolicies.get(row.deviceId)?.cadenceSeconds ?? null,
      interfaceCadenceSeconds: this.interfacePolicies.get(row.interfaceId)?.cadenceSeconds ?? null,
    });
    return { row, resolution };
  }
  async listInventory(_operator: string, normal: number, filter: SnmpCollectionInventoryFilter) {
    let rows = BASE.map((row) => this.resolve(row, normal));
    if (filter.q) rows = rows.filter(({ row }) => `${row.deviceName} ${row.interfaceName} ${row.alias}`.toLowerCase().includes(filter.q!.toLowerCase()));
    if (filter.deviceId) rows = rows.filter(({ row }) => row.deviceId === filter.deviceId);
    if (filter.scope === 'SELECTIVE') rows = rows.filter(({ resolution }) => resolution.selective);
    const total = rows.length;
    const items: SnmpCollectionInventoryRow[] = rows.slice(filter.offset, filter.offset + filter.limit).map(({ row }) => {
      const ip = this.interfacePolicies.get(row.interfaceId);
      const dp = this.devicePolicies.get(row.deviceId);
      return {
        ...row,
        interfaceCadenceSeconds: ip?.cadenceSeconds ?? null,
        interfaceNote: ip?.note ?? null,
        interfaceUpdatedAt: ip?.updatedAt ?? null,
        deviceCadenceSeconds: dp?.cadenceSeconds ?? null,
        deviceNote: dp?.note ?? null,
        deviceUpdatedAt: dp?.updatedAt ?? null,
      };
    });
    return { rows: items, total };
  }
  async listDeviceSummaries(_operator: string, normal: number): Promise<SnmpCollectionDeviceSummaryRow[]> {
    const devices = [...new Set(BASE.map((row) => row.deviceId))];
    return devices.map((deviceId) => {
      const rows = BASE.filter((row) => row.deviceId === deviceId).map((row) => this.resolve(row, normal));
      const dp = this.devicePolicies.get(deviceId);
      return {
        deviceId,
        deviceName: rows[0]!.row.deviceName,
        hostname: rows[0]!.row.hostname,
        vendor: rows[0]!.row.vendor,
        model: rows[0]!.row.model,
        interfaces: rows.length,
        selectiveInterfaces: rows.filter(({ resolution }) => resolution.selective).length,
        deviceCadenceSeconds: dp?.cadenceSeconds ?? null,
        deviceNote: dp?.note ?? null,
        deviceUpdatedAt: dp?.updatedAt ?? null,
      };
    });
  }
  async findInterfaces(ids: readonly string[]) {
    return BASE.filter((row) => ids.includes(row.interfaceId)).map((row) => ({ interfaceId: row.interfaceId, deviceId: row.deviceId }));
  }
  async getDeviceIdentity(deviceId: string) {
    const row = BASE.find((item) => item.deviceId === deviceId);
    return row ? { deviceId, deviceName: row.deviceName } : null;
  }
  async getObservedCadence(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, id === 'if-a' ? 60 : null]));
  }
  async getLastSampleAt(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, null]));
  }
  async listEffectiveSelectiveRows(_operator: string, normal: number): Promise<SnmpCollectionEffectiveRow[]> {
    return BASE.map((row) => this.resolve(row, normal))
      .filter(({ resolution }) => resolution.selective)
      .map(({ row, resolution }) => ({ interfaceId: row.interfaceId, deviceId: row.deviceId, cadenceSeconds: resolution.effectiveCadenceSeconds }));
  }
}

let app: FastifyInstance | null = null;

async function build(options: { service?: SnmpCollectionService | null; available?: boolean; user?: string | null } = {}) {
  app = Fastify();
  const repo = new FakeRepository();
  const service =
    options.service === undefined
      ? new SnmpCollectionService({ repository: repo, operator: 'IMPLANTAR', normalCadenceSeconds: 180, enabled: true, now: () => Date.UTC(2026, 11, 20, 12, 0, 0) })
      : options.service;
  registerSnmpCollectionRoutes(app, {
    service,
    currentUser: async (request) => {
      const key = request.headers['x-test-user'];
      return typeof key === 'string' ? USERS[key] ?? null : null;
    },
    ...(options.available !== undefined ? { available: async () => options.available! } : {}),
  });
  await app.ready();
  return app;
}

function headers(user: string | null, extra: Record<string, string> = {}) {
  return { ...(user ? { 'x-test-user': user } : {}), ...extra };
}

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('rotas /api/snmp/collection — autenticação, operadora e disponibilidade', () => {
  it('exige autenticação (401) e respeita o escopo da operadora (409)', async () => {
    const server = await build();
    expect((await server.inject({ method: 'GET', url: '/api/snmp/collection/settings' })).statusCode).toBe(401);
    const wrong = await server.inject({ method: 'GET', url: '/api/snmp/collection/settings?operator=SPEEDYWAY', headers: headers('viewer') });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json()).toMatchObject({ code: 'OPERATOR_SCOPE_VIOLATION' });
    const ok = await server.inject({ method: 'GET', url: '/api/snmp/collection/settings?operator=IMPLANTAR', headers: headers('viewer') });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.json()).toMatchObject({ operator: 'IMPLANTAR', normalCadenceSeconds: 180, permissions: { canManage: false } });
  });

  it('responde 503 quando o serviço não existe (DEMO_MODE) ou a migration não está aplicada', async () => {
    const demo = await build({ service: null });
    const demoRes = await demo.inject({ method: 'GET', url: '/api/snmp/collection/settings', headers: headers('admin') });
    expect(demoRes.statusCode).toBe(503);
    expect(demoRes.json()).toMatchObject({ code: 'SNMP_COLLECTION_UNAVAILABLE' });
    await demo.close();

    const pending = await build({ available: false });
    const pendingRes = await pending.inject({ method: 'GET', url: '/api/snmp/collection/settings', headers: headers('admin') });
    expect(pendingRes.statusCode).toBe(503);
  });
});

describe('rotas /api/snmp/collection — leitura e escrita', () => {
  it('VIEWER lê inventário/equipamentos e não pode escrever (403)', async () => {
    const server = await build();
    const settings = await server.inject({ method: 'PUT', url: '/api/snmp/collection/settings', headers: headers('viewer'), payload: { cadenceSeconds: 60 } });
    expect(settings.statusCode).toBe(403);
    expect(settings.json()).toMatchObject({ code: 'SNMP_COLLECTION_FORBIDDEN' });

    const assign = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('viewer'),
      payload: { items: [{ interfaceId: 'if-a', cadenceSeconds: 60 }] },
    });
    expect(assign.statusCode).toBe(403);
    const device = await server.inject({ method: 'PUT', url: '/api/snmp/collection/devices/dev-1', headers: headers('viewer'), payload: { cadenceSeconds: 60 } });
    expect(device.statusCode).toBe(403);

    const list = await server.inject({ method: 'GET', url: '/api/snmp/collection/interfaces?q=tuddo&limit=10&offset=0', headers: headers('viewer') });
    expect(list.statusCode).toBe(200);
    const page = list.json();
    expect(page).toMatchObject({ operator: 'IMPLANTAR', total: 1, limit: 10, offset: 0 });
    expect(page.items[0]).toMatchObject({
      interfaceId: 'if-a',
      interfaceName: 'Eth-Trunk23',
      alias: 'TUDDO',
      family: 'Eth-Trunk',
      effectiveCadenceSeconds: 180,
      observedCadenceSeconds: 60,
    });
    expect(JSON.stringify(page)).not.toContain('community');

    const devices = await server.inject({ method: 'GET', url: '/api/snmp/collection/devices', headers: headers('viewer') });
    expect(devices.statusCode).toBe(200);
    expect(devices.json().devices).toHaveLength(2);

    const scope = await server.inject({ method: 'POST', url: '/api/snmp/collection/assignments', headers: headers('admin'), payload: { operator: 'VNT', items: [{ interfaceId: 'if-a', cadenceSeconds: 60 }] } });
    expect(scope.statusCode).toBe(409);
  });

  it('ADMIN configura global, interface (lote) e equipamento; herança aparece nas leituras', async () => {
    const server = await build();
    const assign = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('admin'),
      payload: { items: [{ interfaceId: 'if-a', cadenceSeconds: 60, note: 'piloto TUDDO' }, { interfaceId: 'if-b', cadenceSeconds: 300 }] },
    });
    expect(assign.statusCode).toBe(200);
    expect(assign.json()).toMatchObject({ operator: 'IMPLANTAR', updated: 2, removed: 0, unchanged: 0, load: { interfaces: 2 } });

    const device = await server.inject({
      method: 'PUT',
      url: '/api/snmp/collection/devices/dev-2',
      headers: headers('admin'),
      payload: { cadenceSeconds: 120, note: 'critico' },
    });
    expect(device.statusCode).toBe(200);
    expect(device.json()).toMatchObject({ deviceId: 'dev-2', deviceCadenceSeconds: 120, inheritedSource: 'DEVICE', selectiveInterfaces: 1 });

    const list = await server.inject({ method: 'GET', url: '/api/snmp/collection/interfaces?scope=SELECTIVE', headers: headers('viewer') });
    expect(list.statusCode).toBe(200);
    const byId = new Map((list.json().items as Array<{ interfaceId: string }>).map((item) => [item.interfaceId, item]));
    expect(byId.size).toBe(3);
    expect(byId.get('if-a')).toMatchObject({ effectiveCadenceSeconds: 60, source: 'INTERFACE', selective: true, note: 'piloto TUDDO' });
    expect(byId.get('if-c')).toMatchObject({ effectiveCadenceSeconds: 120, source: 'DEVICE', selective: true });

    const reset = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('admin'),
      payload: { items: [{ interfaceId: 'if-a', cadenceSeconds: null }, { interfaceId: 'if-b', cadenceSeconds: null }] },
    });
    expect(reset.json()).toMatchObject({ removed: 2, updated: 0 });

    const settings = await server.inject({
      method: 'PUT',
      url: '/api/snmp/collection/settings',
      headers: headers('admin'),
      payload: { cadenceSeconds: 120 },
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({ globalOverrideSeconds: 120, globalCadenceSeconds: 120 });
  });

  it('valida corpo/parâmetros (400/404) e não vaza detalhes internos', async () => {
    const server = await build();
    const badCadence = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('admin'),
      payload: { items: [{ interfaceId: 'if-a', cadenceSeconds: 30 }] },
    });
    expect(badCadence.statusCode).toBe(400);
    expect(badCadence.json()).toMatchObject({ code: 'SNMP_COLLECTION_REQUEST_INVALID' });
    expect(badCadence.json().issues[0].path).toBe('items.0.cadenceSeconds');

    const offGridCadence = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('admin'),
      payload: { items: [{ interfaceId: 'if-a', cadenceSeconds: 61 }] },
    });
    expect(offGridCadence.statusCode).toBe(400);
    expect(offGridCadence.json()).toMatchObject({ code: 'SNMP_COLLECTION_CADENCE_INVALID' });

    const unknownKeys = await server.inject({
      method: 'PUT',
      url: '/api/snmp/collection/settings',
      headers: headers('admin'),
      payload: { cadenceSeconds: 60, hack: true },
    });
    expect(unknownKeys.statusCode).toBe(400);

    const missing = await server.inject({
      method: 'POST',
      url: '/api/snmp/collection/assignments',
      headers: headers('admin'),
      payload: { items: [{ interfaceId: 'if-zzz', cadenceSeconds: 60 }] },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'SNMP_COLLECTION_INTERFACE_NOT_FOUND' });

    const badDevice = await server.inject({
      method: 'PUT',
      url: '/api/snmp/collection/devices/dev-zzz',
      headers: headers('admin'),
      payload: { cadenceSeconds: 60 },
    });
    expect(badDevice.statusCode).toBe(404);
    expect(badDevice.json()).toMatchObject({ code: 'SNMP_COLLECTION_DEVICE_NOT_FOUND' });

    const badQuery = await server.inject({ method: 'GET', url: '/api/snmp/collection/interfaces?limit=9999', headers: headers('viewer') });
    expect(badQuery.statusCode).toBe(400);
    expect(badQuery.json()).toMatchObject({ code: 'SNMP_COLLECTION_REQUEST_INVALID' });
  });
});
