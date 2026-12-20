import { describe, expect, it } from 'vitest';
import { resolveSnmpCollectionCadence } from '@gmj/shared';
import {
  SnmpCollectionError,
  SnmpCollectionService,
  type SnmpCollectionUser,
} from './snmp-collection-service';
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
} from './snmp-collection-repository';

const ADMIN: SnmpCollectionUser = { id: 'u-admin', role: 'ADMIN', name: 'Admin' };
const VIEWER: SnmpCollectionUser = { id: 'u-viewer', role: 'VIEWER', name: 'Viewer' };

interface BaseRow {
  interfaceId: string;
  deviceId: string;
  deviceName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  interfaceName: string;
  alias: string;
  description: string;
  ifIndex: number;
  speedBps: number | null;
  operStatus: string;
  adminStatus: string;
}

const ROWS: BaseRow[] = [
  { interfaceId: 'a', deviceId: 'dev-1', deviceName: 'SPO-6750', hostname: 'SPO-6750.example', vendor: 'Huawei', model: 'S6750', interfaceName: 'Eth-Trunk23', alias: 'TUDDO', description: 'Uplink TUDDO', ifIndex: 23, speedBps: 10e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'b', deviceId: 'dev-1', deviceName: 'SPO-6750', hostname: 'SPO-6750.example', vendor: 'Huawei', model: 'S6750', interfaceName: 'Eth-Trunk24', alias: 'IX-BR', description: 'Uplink IX', ifIndex: 24, speedBps: 10e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'c', deviceId: 'dev-1', deviceName: 'SPO-6750', hostname: 'SPO-6750.example', vendor: 'Huawei', model: 'S6750', interfaceName: '100GE1/0/1', alias: '', description: 'Downlink', ifIndex: 25, speedBps: 100e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'd', deviceId: 'dev-2', deviceName: 'VTA-MX204', hostname: 'VTA-MX204.example', vendor: 'Juniper', model: 'MX204', interfaceName: 'ae0.2193', alias: 'CPTZ', description: 'Computize', ifIndex: 501, speedBps: 10e9, operStatus: 'UP', adminStatus: 'UP' },
  { interfaceId: 'e', deviceId: 'dev-2', deviceName: 'VTA-MX204', hostname: 'VTA-MX204.example', vendor: 'Juniper', model: 'MX204', interfaceName: 'et-0/0/0', alias: 'SEABORN', description: 'Seaborn', ifIndex: 502, speedBps: 100e9, operStatus: 'UP', adminStatus: 'UP' },
];

class InMemoryRepository implements SnmpCollectionRepository {
  setting: SnmpCollectionSettingRow | null = null;
  devicePolicies = new Map<string, SnmpCollectionDevicePolicyRow>();
  interfacePolicies = new Map<string, SnmpCollectionInterfacePolicyRow>();
  observed = new Map<string, number | null>();
  lastSample = new Map<string, Date | null>();

  async getSetting(operator: string) {
    return this.setting && this.setting.operator === operator ? this.setting : null;
  }
  async saveSetting(operator: string, defaultCadenceSeconds: number | null, userId: string | null) {
    this.setting = defaultCadenceSeconds === null ? null : { operator, defaultCadenceSeconds, updatedAt: new Date(), updatedById: userId };
  }
  async listDevicePolicies(_operator: string) {
    return [...this.devicePolicies.values()];
  }
  async getDevicePolicy(_operator: string, deviceId: string) {
    return this.devicePolicies.get(deviceId) ?? null;
  }
  async saveDevicePolicy(operator: string, deviceId: string, cadenceSeconds: number | null, note: string | null, userId: string | null) {
    if (cadenceSeconds === null) {
      this.devicePolicies.delete(deviceId);
      return;
    }
    this.devicePolicies.set(deviceId, { deviceId, cadenceSeconds, note, updatedAt: new Date(), updatedById: userId });
  }
  async listInterfacePolicies(_operator: string) {
    return [...this.interfacePolicies.values()];
  }
  async saveInterfacePolicies(operator: string, items: readonly SnmpCollectionAssignRecord[], userId: string | null) {
    for (const item of items) {
      if (item.cadenceSeconds === null) {
        this.interfacePolicies.delete(item.interfaceId);
        continue;
      }
      this.interfacePolicies.set(item.interfaceId, {
        interfaceId: item.interfaceId,
        cadenceSeconds: item.cadenceSeconds,
        note: item.note,
        updatedAt: new Date(),
        updatedById: userId,
        operator,
      } as SnmpCollectionInterfacePolicyRow);
    }
  }
  private reconcile(row: BaseRow, normal: number): SnmpCollectionInventoryRow & { effective: number; source: string; selective: boolean } {
    const resolution = resolveSnmpCollectionCadence({
      normalCadenceSeconds: normal,
      globalCadenceSeconds: this.setting?.defaultCadenceSeconds ?? null,
      deviceCadenceSeconds: this.devicePolicies.get(row.deviceId)?.cadenceSeconds ?? null,
      interfaceCadenceSeconds: this.interfacePolicies.get(row.interfaceId)?.cadenceSeconds ?? null,
    });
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
      effective: resolution.effectiveCadenceSeconds,
      source: resolution.source,
      selective: resolution.selective,
    };
  }
  async listInventory(_operator: string, normal: number, filter: SnmpCollectionInventoryFilter) {
    let rows = ROWS.map((row) => this.reconcile(row, normal));
    if (filter.q) {
      const q = filter.q.toLowerCase();
      rows = rows.filter((row) =>
        [row.deviceName, row.hostname, row.interfaceName, row.alias, row.description, row.vendor ?? '', row.model ?? '']
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    }
    if (filter.deviceId) rows = rows.filter((row) => row.deviceId === filter.deviceId);
    if (filter.family) rows = rows.filter((row) => row.interfaceName.startsWith(filter.family!));
    if (typeof filter.cadenceSeconds === 'number') rows = rows.filter((row) => row.effective === filter.cadenceSeconds);
    if (filter.scope === 'SELECTIVE') rows = rows.filter((row) => row.selective);
    if (filter.scope === 'INTERFACE' || filter.scope === 'DEVICE' || filter.scope === 'GLOBAL' || filter.scope === 'DEFAULT') {
      rows = rows.filter((row) => row.source === filter.scope);
    }
    const total = rows.length;
    const paged = rows.slice(filter.offset, filter.offset + filter.limit).map(({ effective: _e, source: _s, selective: _sel, ...row }) => row);
    return { rows: paged, total };
  }
  async listDeviceSummaries(_operator: string, normal: number): Promise<SnmpCollectionDeviceSummaryRow[]> {
    const byDevice = new Map<string, BaseRow[]>();
    for (const row of ROWS) {
      const list = byDevice.get(row.deviceId) ?? [];
      list.push(row);
      byDevice.set(row.deviceId, list);
    }
    return [...byDevice.entries()].map(([deviceId, rows]) => {
      const reconciled = rows.map((row) => this.reconcile(row, normal));
      return {
        deviceId,
        deviceName: rows[0]!.deviceName,
        hostname: rows[0]!.hostname,
        vendor: rows[0]!.vendor,
        model: rows[0]!.model,
        interfaces: rows.length,
        selectiveInterfaces: reconciled.filter((row) => row.selective).length,
        deviceCadenceSeconds: this.devicePolicies.get(deviceId)?.cadenceSeconds ?? null,
        deviceNote: this.devicePolicies.get(deviceId)?.note ?? null,
        deviceUpdatedAt: this.devicePolicies.get(deviceId)?.updatedAt ?? null,
      };
    });
  }
  async findInterfaces(interfaceIds: readonly string[]) {
    return ROWS.filter((row) => interfaceIds.includes(row.interfaceId)).map((row) => ({ interfaceId: row.interfaceId, deviceId: row.deviceId }));
  }
  async getDeviceIdentity(deviceId: string) {
    const row = ROWS.find((item) => item.deviceId === deviceId);
    return row ? { deviceId, deviceName: row.deviceName } : null;
  }
  async getObservedCadence(interfaceIds: readonly string[]) {
    return new Map(interfaceIds.map((id) => [id, this.observed.get(id) ?? null]));
  }
  async getLastSampleAt(interfaceIds: readonly string[]) {
    return new Map(interfaceIds.map((id) => [id, this.lastSample.get(id) ?? null]));
  }
  async listEffectiveSelectiveRows(_operator: string, normal: number): Promise<SnmpCollectionEffectiveRow[]> {
    return ROWS.map((row) => this.reconcile(row, normal))
      .filter((row) => row.selective)
      .map((row) => ({ interfaceId: row.interfaceId, deviceId: row.deviceId, cadenceSeconds: row.effective }));
  }
}

function service(repo: InMemoryRepository, overrides: Partial<ConstructorParameters<typeof SnmpCollectionService>[0]> = {}) {
  return new SnmpCollectionService({
    repository: repo,
    operator: 'IMPLANTAR',
    normalCadenceSeconds: 180,
    enabled: false,
    now: () => Date.UTC(2026, 11, 20, 12, 0, 0),
    ...overrides,
  });
}

async function expectCode(work: Promise<unknown>, status: number, code: string): Promise<SnmpCollectionError> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(SnmpCollectionError);
    const typed = error as SnmpCollectionError;
    expect(typed.status).toBe(status);
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`esperava erro ${status} ${code}`);
}

describe('SnmpCollectionService — configuração e herança', () => {
  it('mostra a configuração inicial (normal 180 s, perfis, limites e permissões)', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo, { enabled: true });
    const settings = await svc.getSettings(ADMIN);
    expect(settings).toMatchObject({
      operator: 'IMPLANTAR',
      enabled: true,
      normalCadenceSeconds: 180,
      globalCadenceSeconds: 180,
      globalOverrideSeconds: null,
      profiles: [60, 120, 180, 300, 600],
      permissions: { canManage: true },
    });
    expect(settings.load).toMatchObject({ interfaces: 0, hosts: 0, requestsPerSecond: 0 });
    expect((await svc.getSettings(VIEWER)).permissions.canManage).toBe(false);
  });

  it('aplica o override global (ADMIN) e restaura o padrão com null; VIEWER é bloqueado', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo);
    await expectCode(svc.updateSettings(VIEWER, { cadenceSeconds: 60 }), 403, 'SNMP_COLLECTION_FORBIDDEN');
    await expectCode(svc.updateSettings(ADMIN, { cadenceSeconds: 61 }), 400, 'SNMP_COLLECTION_CADENCE_INVALID');

    const updated = await svc.updateSettings(ADMIN, { cadenceSeconds: 60 });
    expect(updated.globalOverrideSeconds).toBe(60);
    expect(updated.globalCadenceSeconds).toBe(60);
    expect(updated.load.interfaces).toBe(5); // todas as interfaces passam a ser seletivas (60 s)
    expect(updated.load.perCadence['60']?.interfaces).toBe(5);

    const plan = await svc.buildPlan();
    expect(plan.hosts.map((host) => host.hostId)).toEqual(['dev-1', 'dev-2']);
    expect(plan.hosts[0]!.groups).toEqual([{ cadenceSeconds: 60, interfaceIds: ['a', 'b', 'c'] }]);
    expect(plan.hosts[1]!.groups).toEqual([{ cadenceSeconds: 60, interfaceIds: ['d', 'e'] }]);

    const reset = await svc.updateSettings(ADMIN, { cadenceSeconds: null });
    expect(reset.globalOverrideSeconds).toBeNull();
    expect(reset.load.interfaces).toBe(0);
    expect((await svc.buildPlan()).hosts).toEqual([]);
  });

  it('atribui perfis individuais em lote, mantém herança e devolve o perfil padrão', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo);
    const assigned = await svc.assignInterfaces(ADMIN, [
      { interfaceId: 'a', cadenceSeconds: 60, note: 'TUDDO' },
      { interfaceId: 'b', cadenceSeconds: 300 },
    ]);
    expect(assigned).toMatchObject({ updated: 2, removed: 0, unchanged: 0 });
    expect(assigned.load.interfaces).toBe(2);
    expect(assigned.load.perCadence['60']?.interfaces).toBe(1);

    const page = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0 });
    const byId = new Map(page.items.map((item) => [item.interfaceId, item]));
    expect(byId.get('a')).toMatchObject({ effectiveCadenceSeconds: 60, source: 'INTERFACE', selective: true, note: 'TUDDO', family: 'Eth-Trunk' });
    expect(byId.get('b')).toMatchObject({ effectiveCadenceSeconds: 300, source: 'INTERFACE', selective: true });
    expect(byId.get('c')).toMatchObject({ effectiveCadenceSeconds: 180, source: 'DEFAULT', selective: false });
    expect(page.load.interfaces).toBe(2);

    const plan = await svc.buildPlan();
    expect(plan.hosts).toEqual([
      { hostId: 'dev-1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }, { cadenceSeconds: 300, interfaceIds: ['b'] }] },
    ]);

    // Reatribuir o mesmo perfil é idempotente (unchanged); voltar ao padrão remove o override.
    expect(await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60, note: 'TUDDO' }])).toMatchObject({ updated: 0, unchanged: 1 });
    expect(await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: null }, { interfaceId: 'b', cadenceSeconds: null }])).toMatchObject({ updated: 0, removed: 2, unchanged: 0 });
    expect((await svc.buildPlan()).hosts).toEqual([]);
  });

  it('respeita a precedência interface → equipamento → global → normal e resume por equipamento', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo);
    await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60 }]);

    const device = await svc.setDevicePolicy(ADMIN, 'dev-1', { cadenceSeconds: 120, note: 'equipamento crítico' });
    expect(device).toMatchObject({
      deviceId: 'dev-1',
      deviceName: 'SPO-6750',
      deviceCadenceSeconds: 120,
      inheritedCadenceSeconds: 120,
      inheritedSource: 'DEVICE',
      selectiveInterfaces: 3, // a, b e c (a mantém 60 por override individual)
      note: 'equipamento crítico',
    });
    expect(device.load.perCadence['60']?.interfaces).toBe(1);
    expect(device.load.perCadence['120']?.interfaces).toBe(2);

    const page = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, deviceId: 'dev-1' });
    const byId = new Map(page.items.map((item) => [item.interfaceId, item]));
    expect(byId.get('a')).toMatchObject({ effectiveCadenceSeconds: 60, source: 'INTERFACE' });
    expect(byId.get('b')).toMatchObject({ effectiveCadenceSeconds: 120, source: 'DEVICE', note: 'equipamento crítico' });
    expect(byId.get('c')).toMatchObject({ effectiveCadenceSeconds: 120, source: 'DEVICE' });

    // Global menor que o override do equipamento não vence a herança do equipamento.
    await svc.updateSettings(ADMIN, { cadenceSeconds: 300 });
    const afterGlobal = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, deviceId: 'dev-1' });
    expect(afterGlobal.items.find((item) => item.interfaceId === 'c')).toMatchObject({ effectiveCadenceSeconds: 120, source: 'DEVICE' });
    // Outro equipamento herda o global.
    const devices = await svc.listDevices();
    const other = devices.devices.find((item) => item.deviceId === 'dev-2');
    expect(other).toMatchObject({ inheritedCadenceSeconds: 300, inheritedSource: 'GLOBAL', selectiveInterfaces: 2 });

    // Remover override do equipamento volta a herdar o global.
    const reset = await svc.setDevicePolicy(ADMIN, 'dev-1', { cadenceSeconds: null });
    expect(reset).toMatchObject({ deviceCadenceSeconds: null, inheritedCadenceSeconds: 300, inheritedSource: 'GLOBAL' });
    // Remover o override global devolve tudo ao normal (180 s), preservando o override individual de `a` (60 s).
    await svc.updateSettings(ADMIN, { cadenceSeconds: null });
    expect((await svc.buildPlan()).hosts).toEqual([{ hostId: 'dev-1', groups: [{ cadenceSeconds: 60, interfaceIds: ['a'] }] }]);
    await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: null }]);
    expect((await svc.buildPlan()).hosts).toEqual([]);
  });

  it('filtra o inventário por texto, família, cadência e escopo, com paginação', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo);
    await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60 }, { interfaceId: 'd', cadenceSeconds: 60 }]);

    const search = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, q: 'tuddo' });
    expect(search.total).toBe(1);
    expect(search.items[0]!.interfaceId).toBe('a');

    const family = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, family: 'Eth-Trunk' });
    expect(family.items.map((item) => item.interfaceId)).toEqual(['a', 'b']);

    const selective = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, scope: 'SELECTIVE' });
    expect(selective.total).toBe(2);
    expect(selective.items.map((item) => item.interfaceId).sort()).toEqual(['a', 'd']);

    const cadence = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, cadenceSeconds: 60 });
    expect(cadence.total).toBe(2);

    const page1 = await svc.listInterfaces(VIEWER, { limit: 2, offset: 0 });
    const page2 = await svc.listInterfaces(VIEWER, { limit: 2, offset: 2 });
    expect(page1.total).toBe(5);
    expect(page1.items).toHaveLength(2);
    expect(page2.items).toHaveLength(2);
    expect(new Set([...page1.items, ...page2.items].map((item) => item.interfaceId)).size).toBe(4);
  });

  it('expõe cadência observada e última amostra por interface', async () => {
    const repo = new InMemoryRepository();
    repo.observed.set('a', 58);
    repo.lastSample.set('a', new Date(Date.UTC(2026, 11, 20, 11, 59, 0)));
    const svc = service(repo);
    const page = await svc.listInterfaces(VIEWER, { limit: 50, offset: 0, deviceId: 'dev-1' });
    const item = page.items.find((entry) => entry.interfaceId === 'a');
    expect(item).toMatchObject({ observedCadenceSeconds: 58, lastSampleAt: '2026-12-20T11:59:00.000Z' });
  });

  it('valida entradas: interface inexistente, cadência inválida, nota longa, lote vazio/grande e operadora', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo);
    const missing = await expectCode(svc.assignInterfaces(ADMIN, [{ interfaceId: 'zzz', cadenceSeconds: 60 }]), 404, 'SNMP_COLLECTION_INTERFACE_NOT_FOUND');
    expect(missing.extra.interfaceIds).toEqual(['zzz']);
    await expectCode(svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 61 }]), 400, 'SNMP_COLLECTION_CADENCE_INVALID');
    await expectCode(svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 59 }]), 400, 'SNMP_COLLECTION_CADENCE_INVALID');
    await expectCode(svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60, note: 'x'.repeat(201) }]), 400, 'SNMP_COLLECTION_NOTE_TOO_LONG');
    await expectCode(svc.assignInterfaces(ADMIN, []), 400, 'SNMP_COLLECTION_REQUEST_INVALID');
    await expectCode(
      svc.assignInterfaces(ADMIN, Array.from({ length: 201 }, (_, index) => ({ interfaceId: `i${index}`, cadenceSeconds: 60 }))),
      400,
      'SNMP_COLLECTION_BATCH_TOO_LARGE',
    );
    await expectCode(svc.setDevicePolicy(ADMIN, 'nope', { cadenceSeconds: 60 }), 404, 'SNMP_COLLECTION_DEVICE_NOT_FOUND');
    await expectCode(svc.setDevicePolicy(ADMIN, 'dev-1', { cadenceSeconds: 90 }), 400, 'SNMP_COLLECTION_CADENCE_INVALID');
    await expectCode(svc.setDevicePolicy(VIEWER, 'dev-1', { cadenceSeconds: 60 }), 403, 'SNMP_COLLECTION_FORBIDDEN');
    expect(svc.getOperator()).toBe('IMPLANTAR');
  });

  it('bloqueia planos acima dos tetos da instalação e do orçamento de requisições', async () => {
    const repo = new InMemoryRepository();
    const perHost = service(repo, { limits: { maxSelectiveInterfacesPerHost: 1 } });
    const exceededHost = await expectCode(
      perHost.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60 }, { interfaceId: 'b', cadenceSeconds: 60 }]),
      409,
      'SNMP_COLLECTION_LIMIT_EXCEEDED',
    );
    expect(exceededHost.extra.hosts).toEqual([{ hostId: 'dev-1', interfaces: 2 }]);

    const total = service(repo, { limits: { maxSelectiveInterfaces: 2 } });
    await expectCode(
      total.assignInterfaces(ADMIN, [
        { interfaceId: 'a', cadenceSeconds: 60 },
        { interfaceId: 'b', cadenceSeconds: 60 },
        { interfaceId: 'c', cadenceSeconds: 60 },
      ]),
      409,
      'SNMP_COLLECTION_LIMIT_EXCEEDED',
    );

    const budget = service(repo, { limits: { maxRequestsPerSecond: 0.01 } });
    const exceededBudget = await expectCode(
      budget.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60 }]),
      409,
      'SNMP_COLLECTION_BUDGET_EXCEEDED',
    );
    expect(exceededBudget.extra.load).toMatchObject({ requestsPerSecond: 0.017 });

    // Nada foi persistido quando o plano é rejeitado.
    expect(repo.interfacePolicies.size).toBe(0);
  });

  it('não grava nada quando o plano de um override global/equipamento excede o orçamento', async () => {
    const repo = new InMemoryRepository();
    const svc = service(repo, { limits: { maxSelectiveInterfacesPerHost: 2 } });
    await expectCode(svc.updateSettings(ADMIN, { cadenceSeconds: 60 }), 409, 'SNMP_COLLECTION_LIMIT_EXCEEDED');
    expect(repo.setting).toBeNull();
    await expectCode(svc.setDevicePolicy(ADMIN, 'dev-1', { cadenceSeconds: 60 }), 409, 'SNMP_COLLECTION_LIMIT_EXCEEDED');
    expect(repo.devicePolicies.size).toBe(0);
  });

  it('estima a carga atual pelo plano vigente e registra auditoria das escritas', async () => {
    const repo = new InMemoryRepository();
    const events: Array<{ action: string; operator: string; userId: string }> = [];
    const svc = service(repo, { audit: (event) => events.push({ action: event.action, operator: event.operator, userId: event.userId }) });
    await svc.assignInterfaces(ADMIN, [{ interfaceId: 'a', cadenceSeconds: 60 }, { interfaceId: 'b', cadenceSeconds: 120 }]);
    await svc.setDevicePolicy(ADMIN, 'dev-2', { cadenceSeconds: 300 });
    await svc.updateSettings(ADMIN, { cadenceSeconds: 180 });
    expect(events.map((event) => event.action)).toEqual(['assign', 'device', 'settings']);
    expect(events.every((event) => event.operator === 'IMPLANTAR' && event.userId === 'u-admin')).toBe(true);
    const estimate = await svc.estimateCurrent();
    expect(estimate.interfaces).toBe(4); // a=60, b=120, d/e=300 (c herda o global 180 = normal)
    expect(estimate.hosts).toBe(2);
  });
});
