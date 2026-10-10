import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type {
  CreateHostInput,
  CreatePhysicalModuleInput,
  PhysicalAsset,
  PhysicalHardwareDiscoveryPreview,
  PhysicalInventory,
} from '@gmj/shared';
import { registerPhysicalRoutes } from './physical-routes';
import { PhysicalService } from './infrastructure/physical/physical-service';
import { DemoPhysicalRepository } from './infrastructure/physical/demo-physical-repository';
import { PhysicalInventoryError } from './infrastructure/physical/physical-repository';
import { DemoHostRepositoryAdapter } from './infrastructure/persistence/demo-host-repository-adapter';
import { DemoMapRepository } from './infrastructure/persistence/demo-map-repository';
import {
  ENTITY_MIB_COLUMNS,
  ENTITY_MIB_TABLE_OID,
  type EntityMibWalkClient,
} from './infrastructure/physical/discovery/entity-mib';
import { MA5800_X15_ENTITY_ROWS } from './infrastructure/physical/discovery/ma5800-x15-entity.fixture';
import { PhysicalHardwareDiscoveryService } from './application/physical-hardware-discovery-service';

/**
 * Endpoint `POST /api/physical/assets/:id/discovery/snmp` (ENTITY-MIB read-only).
 *
 * O teste roda o serviço REAL sobre o repositório demo com a captura sanitizada
 * da X15: um Proxy registra toda chamada ao repositório durante a descoberta
 * para provar que o caminho é 100% leitura (installModule/create* nunca rodam).
 */

let walkMode: 'ok' | 'failAll' | 'failModelName' = 'ok';
const repositoryCalls: string[] = [];

function walkFromFixture(failingColumns: number[] = []): EntityMibWalkClient['walk'] {
  return async (_host: string, oid: string) => {
    if (walkMode === 'failAll') throw new Error('SNMP timeout connecting to 10.0.0.10:161');
    const column = Number(oid.substring(`${ENTITY_MIB_TABLE_OID}.`.length));
    if (walkMode === 'failModelName' && column === 13) throw new Error('coluna instável');
    if (failingColumns.includes(column)) throw new Error('coluna instável');
    const entry = ENTITY_MIB_COLUMNS.find((candidate) => candidate.column === column);
    if (!entry) return [];
    return MA5800_X15_ENTITY_ROWS.filter((row) => row[entry.field]).map((row) => ({
      oid: `${ENTITY_MIB_TABLE_OID}.${column}.${row.index}`,
      value: row[entry.field],
    }));
  };
}

function recordRepository<T extends object>(target: T, log: string[]): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        log.push(String(property));
        return (value as (...inner: unknown[]) => unknown).apply(object, args);
      };
    },
  });
}

function hostInput(): CreateHostInput {
  return {
    hostname: 'olt-x15-lab',
    displayName: 'IIE-VSR-X15-OLT-01',
    managementIp: '10.0.0.10',
    vendor: 'Huawei',
    model: 'MA5800-X15',
    deviceType: 'olt',
    site: 'IBIRITE',
    description: '',
    notes: '',
    origin: 'MANUAL',
    zabbix: { enabled: false, hostId: '', hostName: '', primaryInterfaceId: '', ip: '' },
    ssh: { enabled: false, host: '', port: 22, username: '' },
    snmp: {
      enabled: true,
      version: 'SNMP_V2C',
      host: '10.0.0.10',
      port: 161,
      username: '',
      securityLevel: 'NO_AUTH_NO_PRIV',
      authProtocol: null,
      privacyProtocol: null,
    },
  };
}

interface Built {
  app: FastifyInstance;
  hostId: string;
  createHost: (input: CreateHostInput) => Promise<{ id: string }>;
}

async function buildApp(): Promise<Built> {
  const app = Fastify();
  const legacyMaps = new DemoMapRepository();
  const hosts = new DemoHostRepositoryAdapter(legacyMaps);
  const host = await hosts.createHost(hostInput());
  const baseRepository = new DemoPhysicalRepository(hosts);
  const repository = recordRepository(baseRepository, repositoryCalls);
  const service = new PhysicalService(repository);
  const discovery = new PhysicalHardwareDiscoveryService({
    loadInventory: () => repository.getInventory(),
    loadCatalog: () => service.getCatalog(),
    resolveSnmpTarget: async () => ({ host: '10.0.0.10', port: 161, community: 'fake' }),
    walk: (hostName, oid, options) => walkFromFixture()(hostName, oid, options),
    write: {
      applyModuleChanges: (assetId, changes) => repository.applyModuleChanges(assetId, changes),
    },
  });
  registerPhysicalRoutes(app, { repository, service, hardwareDiscovery: discovery });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ message: 'Invalid request' });
    if (error instanceof PhysicalInventoryError) {
      return reply.code(error.statusCode).send({ message: error.message });
    }
    return reply.code(500).send({ message: error instanceof Error ? error.message : 'Unknown error' });
  });
  await app.ready();
  return { app, hostId: host.id, createHost: (input) => hosts.createHost(input) };
}

const PERSISTED_INSTALLS: Array<[number, string]> = [
  [1, 'huawei-h907cghf'],
  [2, 'huawei-h907cghf'],
  [3, 'huawei-h907cghf'],
  [4, 'huawei-h906cghf'],
  [8, 'huawei-h907mplb'],
  [9, 'huawei-h907mplb'],
  [18, 'huawei-h903pila'],
  [19, 'huawei-h903pila'],
];

describe('API discovery ENTITY-MIB (read-only)', () => {
  let app: FastifyInstance;
  let hostId: string;
  let createHost: (input: CreateHostInput) => Promise<{ id: string }>;
  let asset: PhysicalAsset;

  beforeEach(async () => {
    walkMode = 'ok';
    repositoryCalls.length = 0;
    ({ app, hostId, createHost } = await buildApp());
    await app.inject({ method: 'POST', url: '/api/physical/catalog/bootstrap' });
    const site = await app.inject({
      method: 'POST',
      url: '/api/physical/sites',
      payload: { name: 'IBIRITE' },
    });
    const rack = await app.inject({
      method: 'POST',
      url: `/api/physical/sites/${site.json().id}/racks`,
      payload: { name: '01', units: 42 },
    });
    const created = await app.inject({
      method: 'POST',
      url: `/api/physical/racks/${rack.json().id}/assets`,
      payload: {
        name: 'IIE-VSR-X15-OLT-01',
        catalogKey: 'huawei-ma5800-x15',
        startU: 4,
        heightU: 11,
        deviceId: hostId,
      },
    });
    expect(created.statusCode).toBe(201);
    asset = created.json() as PhysicalAsset;

    for (const [slotIndex, moduleKey] of PERSISTED_INSTALLS) {
      const slot = asset.slots.find((candidate) => candidate.index === slotIndex)!;
      const module = asset.template!.modules.find((candidate) => candidate.catalogKey === moduleKey)!;
      const installed = await app.inject({
        method: 'POST',
        url: `/api/physical/assets/${asset.id}/modules`,
        payload: { slotId: slot.id, moduleTemplateId: module.id, name: module.name },
      });
      expect(installed.statusCode).toBe(201);
    }
  });

  afterEach(async () => {
    await app.close();
  });

  it('sucesso: DTO correto com 8 KEEP + 12 EMPTY sobre a captura real', async () => {
    repositoryCalls.length = 0;
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp`,
    });

    expect(response.statusCode).toBe(200);
    const preview = response.json();
    expect(preview).toMatchObject({
      assetId: asset.id,
      deviceId: hostId,
      source: 'SNMP_ENTITY_MIB',
      counts: {
        entities: 82,
        slots: 20,
        boards: 8,
        boardsMapped: 8,
        boardsUnknown: 0,
        structural: 4,
        ports: 49,
      },
    });
    expect(preview.chassis).toMatchObject({ name: 'H901BPIB', model: 'FRAME-300' });
    const actions = preview.slots.map((slot: { action: string }) => slot.action);
    expect(actions.filter((action: string) => action === 'KEEP')).toHaveLength(8);
    expect(actions.filter((action: string) => action === 'EMPTY')).toHaveLength(12);
    expect(preview.warnings).toEqual([]);
    expect(typeof preview.discoveredAt).toBe('string');
  });

  it('zero escrita: durante a descoberta o repositório só recebe getInventory', async () => {
    repositoryCalls.length = 0;
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(200);

    expect(repositoryCalls).toEqual(['getInventory']);
    for (const writeMethod of [
      'installModule',
      'removeModule',
      'syncCatalog',
      'createPort',
      'updatePort',
      'deletePorts',
      'createConnection',
      'updateConnection',
      'deleteConnection',
      'createAsset',
      'updateAsset',
      'reconcilePorts',
      'syncInterfacePorts',
    ]) {
      expect(repositoryCalls).not.toContain(writeMethod);
    }
  });

  it('idempotência: duas descobertas seguidas produzem o mesmo preview', async () => {
    const first = (
      await app.inject({ method: 'POST', url: `/api/physical/assets/${asset.id}/discovery/snmp` })
    ).json();
    const second = (
      await app.inject({ method: 'POST', url: `/api/physical/assets/${asset.id}/discovery/snmp` })
    ).json();
    const strip = (value: { discoveredAt: string; durationMs: number }) => ({
      ...value,
      discoveredAt: '',
      durationMs: 0,
    });
    expect(strip(second)).toEqual(strip(first));
  });

  it('asset inexistente → 404', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/physical/assets/nao-existe/discovery/snmp',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().message).toContain('não encontrado');
  });

  it('asset sem Device → 422 seguro', async () => {
    const site = await app.inject({
      method: 'POST',
      url: '/api/physical/sites',
      payload: { name: 'SEM-DEVICE' },
    });
    const rack = await app.inject({
      method: 'POST',
      url: `/api/physical/sites/${site.json().id}/racks`,
      payload: { name: '02' },
    });
    const created = await app.inject({
      method: 'POST',
      url: `/api/physical/racks/${rack.json().id}/assets`,
      payload: { name: 'X15-sem-device', catalogKey: 'huawei-ma5800-x15', startU: 1, heightU: 11 },
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${created.json().id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().message).toContain('sem Device vinculado');
  });

  it('equipamento não MA5800 → 422 explícito', async () => {
    // Device próprio: o vínculo asset↔device é único e o host principal já está na X15.
    const otherHost = await createHost({
      ...hostInput(),
      hostname: 'sw6750-lab',
      displayName: 'SW-6750-LAB',
      managementIp: '10.0.0.20',
      model: 'S6750-H48X8C',
      deviceType: 'switch',
    });
    const site = await app.inject({
      method: 'POST',
      url: '/api/physical/sites',
      payload: { name: 'OUTROS' },
    });
    const rack = await app.inject({
      method: 'POST',
      url: `/api/physical/sites/${site.json().id}/racks`,
      payload: { name: '03' },
    });
    const created = await app.inject({
      method: 'POST',
      url: `/api/physical/racks/${rack.json().id}/assets`,
      payload: {
        name: 'SW-6750',
        catalogKey: 'huawei-s6750-h48x8c',
        startU: 1,
        heightU: 1,
        deviceId: otherHost.id,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().id).toBeTruthy();
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${created.json().id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().message).toContain('MA5800');
  });

  it('SNMP fora do ar → 502 seguro (sem preview inventado)', async () => {
    walkMode = 'failAll';
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(502);
    expect(response.json().message).toContain('ENTITY-MIB não retornou entidades');
  });

  it('tabela parcial → 200 com warnings, preview segue confiável', async () => {
    walkMode = 'failModelName';
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(200);
    const preview = response.json();
    expect(preview.warnings.some((warning: string) => warning.includes('coluna modelName (13)'))).toBe(
      true,
    );
    expect(preview.counts.boards).toBe(8);
  });
});

describe('API APPLY controlado (C2) — ADD/REPLACE seguro, sem remoção automática', () => {
  let app: FastifyInstance;
  let hostId: string;
  let asset: PhysicalAsset;

  /** Esvazia um slot pelo fluxo NORMAL da aplicação (DELETE /modules). */
  async function emptySlot(slotIndex: number): Promise<void> {
    const inventory = (
      await app.inject({ method: 'GET', url: '/api/physical' })
    ).json() as PhysicalInventory;
    const current = inventory.sites
      .flatMap((site) => site.racks)
      .flatMap((rack) => rack.assets)
      .find((candidate) => candidate.id === asset.id)!;
    const slot = current.slots.find((candidate) => candidate.index === slotIndex)!;
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/physical/modules/${slot.module!.id}`,
    });
    expect(response.statusCode).toBe(204);
  }

  async function discover(): Promise<PhysicalHardwareDiscoveryPreview> {
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp`,
    });
    expect(response.statusCode).toBe(200);
    return response.json<PhysicalHardwareDiscoveryPreview>();
  }

  async function apply(payload: Record<string, unknown>) {
    return await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/discovery/snmp/apply`,
      payload,
    });
  }

  beforeEach(async () => {
    walkMode = 'ok';
    repositoryCalls.length = 0;
    ({ app, hostId } = await buildApp());
    await app.inject({ method: 'POST', url: '/api/physical/catalog/bootstrap' });
    const site = await app.inject({ method: 'POST', url: '/api/physical/sites', payload: { name: 'IBIRITE' } });
    const rack = await app.inject({
      method: 'POST',
      url: `/api/physical/sites/${site.json().id}/racks`,
      payload: { name: '01', units: 42 },
    });
    const created = await app.inject({
      method: 'POST',
      url: `/api/physical/racks/${rack.json().id}/assets`,
      payload: {
        name: 'IIE-VSR-X15-OLT-01',
        catalogKey: 'huawei-ma5800-x15',
        startU: 4,
        heightU: 11,
        deviceId: hostId,
      },
    });
    expect(created.statusCode).toBe(201);
    asset = created.json() as PhysicalAsset;
    for (const [slotIndex, moduleKey] of PERSISTED_INSTALLS) {
      const slot = asset.slots.find((candidate) => candidate.index === slotIndex)!;
      const module = asset.template!.modules.find((candidate) => candidate.catalogKey === moduleKey)!;
      const installed = await app.inject({
        method: 'POST',
        url: `/api/physical/assets/${asset.id}/modules`,
        payload: { slotId: slot.id, moduleTemplateId: module.id, name: module.name },
      });
      expect(installed.statusCode).toBe(201);
    }
  });

  afterEach(async () => {
    await app.close();
  });

  it('previewId ausente → 400 (schema) e nenhuma escrita', async () => {
    repositoryCalls.length = 0;
    const response = await apply({});
    expect(response.statusCode).toBe(400);
    expect(repositoryCalls).toEqual([]);
  });

  it('previewId divergente (TOCTOU) → 409 e nenhuma escrita', async () => {
    repositoryCalls.length = 0;
    const response = await apply({ previewId: 'f'.repeat(64), slots: [2] });
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain('PREVIEW_STALE');
    // só a leitura nova (guard) — nenhuma escrita
    expect(repositoryCalls).toEqual(['getInventory']);
  });

  it('slot inaplicável (EMPTY) → 200 com skipped e nenhuma escrita', async () => {
    const preview = await discover();
    repositoryCalls.length = 0;
    const response = await apply({ previewId: preview.previewId, slots: [0] });
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result).toMatchObject({ applied: 0, skipped: 1, failed: 0 });
    expect(result.slots[0]).toMatchObject({ slotNumber: 0, action: 'EMPTY', outcome: 'SKIPPED' });
    expect(repositoryCalls).not.toContain('applyModuleChanges');
  });

  it('ADD aplica a board do template no slot vazio, sem cabo e sem mapeamento', async () => {
    await emptySlot(2);
    const preview = await discover();
    const slot2 = preview.slots.find((slot) => slot.slotNumber === 2);
    expect(slot2).toMatchObject({ action: 'ADD', board: { templateKey: 'huawei-h907cghf' } });

    repositoryCalls.length = 0;
    const response = await apply({ previewId: preview.previewId, slots: [2] });
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result).toMatchObject({ applied: 1, skipped: 0, failed: 0, previewId: preview.previewId });
    expect(result.slots[0]).toMatchObject({
      slotNumber: 2,
      action: 'ADD',
      outcome: 'APPLIED',
      moduleKey: 'huawei-h907cghf',
      portsCreated: 16,
    });
    expect(repositoryCalls).toContain('applyModuleChanges');
    expect(repositoryCalls).not.toContain('createConnection');
    expect(repositoryCalls).not.toContain('updatePort');

    const inventory = (
      await app.inject({ method: 'GET', url: '/api/physical' })
    ).json() as PhysicalInventory;
    const current = inventory.sites
      .flatMap((site) => site.racks)
      .flatMap((rack) => rack.assets)
      .find((candidate) => candidate.id === asset.id)!;
    const module = current.slots.find((slot) => slot.index === 2)!.module!;
    expect(module.model).toBe('H907CGHF');
    const ports = current.ports.filter((port) => port.moduleId === module.id);
    expect(ports).toHaveLength(16);
    expect(ports.map((port) => port.label)).toEqual(
      Array.from({ length: 16 }, (_value, index) => `PON-${index + 1}`),
    );
    expect(ports.every((port) => port.connectionId === null && port.mappedInterfaceId === null)).toBe(true);
    // nenhum outro slot foi tocado
    expect(current.slots.filter((slot) => slot.module).map((slot) => slot.index).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 8, 9, 18, 19,
    ]);
    expect(inventory.connections).toEqual([]);
  });

  it('idempotência: repetir o MESMO preview é recusado; novo preview vira KEEP e não escreve', async () => {
    await emptySlot(2);
    const preview = await discover();
    const first = await apply({ previewId: preview.previewId, slots: [2] });
    expect(first.statusCode).toBe(200);
    expect(first.json().applied).toBe(1);

    repositoryCalls.length = 0;
    const replay = await apply({ previewId: preview.previewId, slots: [2] });
    expect(replay.statusCode).toBe(409);
    expect(repositoryCalls).toEqual(['getInventory']); // só a leitura do guard

    const after = await discover();
    expect(after.slots.find((slot) => slot.slotNumber === 2)).toMatchObject({
      action: 'KEEP',
    });
    repositoryCalls.length = 0;
    const second = await apply({ previewId: after.previewId });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ applied: 0, skipped: 20, failed: 0 });
    expect(repositoryCalls).not.toContain('applyModuleChanges');
    expect(repositoryCalls).not.toContain('replaceModule');
    expect(repositoryCalls).not.toContain('removeModule');
  });

  it('REPLACE com cabo no módulo instalado → skipped (CONFLICT nunca é aplicado)', async () => {
    // dá cabo a uma porta do módulo do slot 4 via fluxo normal (par de portas + conexão)
    const inventory = (await app.inject({ method: 'GET', url: '/api/physical' })).json() as PhysicalInventory;
    const current = inventory.sites
      .flatMap((site) => site.racks)
      .flatMap((rack) => rack.assets)
      .find((candidate) => candidate.id === asset.id)!;
    const slot4 = current.slots.find((slot) => slot.index === 4)!;
    const portA = current.ports.find((port) => port.moduleId === slot4.module!.id)!;
    const response = await app.inject({
      method: 'POST',
      url: `/api/physical/assets/${asset.id}/ports`,
      payload: { name: 'PATCH-4', order: 900, side: 'DEVICE', type: 'OTHER' },
    });
    expect(response.statusCode).toBe(201);
    const patchPort = response.json();
    const connection = await app.inject({
      method: 'POST',
      url: '/api/physical/connections',
      payload: { portAId: portA.id, portBId: patchPort.id, medium: 'FIBER' },
    });
    expect(connection.statusCode).toBe(201);

    // o slot 4 agora publica H906CGHF e tem cabo → CONFLICT (não aplica substituição)
    const preview = await discover();
    expect(preview.slots.find((slot) => slot.slotNumber === 4)).toMatchObject({
      action: 'KEEP',
    });
    repositoryCalls.length = 0;
    const result = await apply({ previewId: preview.previewId, slots: [4] });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ applied: 0, skipped: 1 });
    expect(repositoryCalls).not.toContain('replaceModule');
    expect(repositoryCalls).not.toContain('removeModule');
  });

  it('lote atômico no HTTP: 2ª mudança recusada → 409 e inventário INTACTO', async () => {
    // Duas ações elegíveis (slots 2 e 3 vazios) e, DENTRO do lote, a segunda
    // mudança é envenenada: aponta para um slot que não existe. O repositório
    // recusa o lote inteiro — nada pode permanecer aplicado.
    const bare = Fastify();
    const legacyMaps = new DemoMapRepository();
    const hosts = new DemoHostRepositoryAdapter(legacyMaps);
    const host = await hosts.createHost(hostInput());
    const base = new DemoPhysicalRepository(hosts);
    const repository = new Proxy(base, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property !== 'applyModuleChanges') return value;
        return (assetId: string, changes: readonly { input: CreatePhysicalModuleInput }[]) =>
          target.applyModuleChanges(
            assetId,
            changes.map((change, index) =>
              index === 1
                ? ({
                    kind: 'INSTALL' as const,
                    slotId: 'slot-envenenado',
                    input: { ...change.input, slotId: 'slot-envenenado' },
                  } as never)
                : (change as never),
            ),
          );
      },
    }) as unknown as DemoPhysicalRepository;
    const service = new PhysicalService(repository);
    const discovery = new PhysicalHardwareDiscoveryService({
      loadInventory: () => repository.getInventory(),
      loadCatalog: () => service.getCatalog(),
      resolveSnmpTarget: async () => ({ host: '10.0.0.10', port: 161, community: 'fake' }),
      walk: (hostName, oid, options) => walkFromFixture()(hostName, oid, options),
      write: {
        applyModuleChanges: (assetId, changes) => repository.applyModuleChanges(assetId, changes),
      },
    });
    registerPhysicalRoutes(bare, { repository, service, hardwareDiscovery: discovery });
    bare.setErrorHandler((error, _request, reply) => {
      if (error instanceof PhysicalInventoryError) {
        return reply.code(error.statusCode).send({ message: error.message });
      }
      return reply.code(500).send({ message: error instanceof Error ? error.message : 'erro' });
    });
    await bare.ready();
    await bare.inject({ method: 'POST', url: '/api/physical/catalog/bootstrap' });
    const site = await bare.inject({ method: 'POST', url: '/api/physical/sites', payload: { name: 'IBIRITE' } });
    const rack = await bare.inject({
      method: 'POST',
      url: `/api/physical/sites/${site.json().id}/racks`,
      payload: { name: '01', units: 42 },
    });
    const created = await bare.inject({
      method: 'POST',
      url: `/api/physical/racks/${rack.json().id}/assets`,
      payload: { name: 'OLT-X15', catalogKey: 'huawei-ma5800-x15', startU: 4, heightU: 11, deviceId: host.id },
    });
    expect(created.statusCode).toBe(201);
    const empty = created.json() as PhysicalAsset;

    const preview = (
      await bare.inject({ method: 'POST', url: `/api/physical/assets/${empty.id}/discovery/snmp` })
    ).json();
    expect(preview.slots.filter((slot: { action: string }) => slot.action === 'ADD')).toHaveLength(8);

    const response = await bare.inject({
      method: 'POST',
      url: `/api/physical/assets/${empty.id}/discovery/snmp/apply`,
      payload: { previewId: preview.previewId, slots: [2, 3] },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain('lote atômico');

    // inventário INTACTO: nenhum módulo, nenhuma porta, nenhuma conexão
    const inventory = (await bare.inject({ method: 'GET', url: '/api/physical' })).json() as PhysicalInventory;
    const asset = inventory.sites
      .flatMap((item) => item.racks)
      .flatMap((item) => item.assets)
      .find((candidate) => candidate.id === empty.id)!;
    expect(asset.modules).toEqual([]);
    expect(asset.ports).toEqual([]);
    expect(asset.slots.every((slot) => slot.module === null)).toBe(true);
    expect(inventory.connections).toEqual([]);
    await bare.close();
  });

  it('rota de apply indisponível sem dependências de escrita → 503', async () => {
    const bare = Fastify();
    registerPhysicalRoutes(bare, {
      repository: new DemoPhysicalRepository(new DemoHostRepositoryAdapter(new DemoMapRepository())),
      hardwareDiscovery: { discover: async () => ({}) as never },
    });
    await bare.ready();
    const response = await bare.inject({
      method: 'POST',
      url: '/api/physical/assets/qualquer/discovery/snmp/apply',
      payload: { previewId: 'a'.repeat(16) },
    });
    expect(response.statusCode).toBe(503);
    await bare.close();
  });
});

void (undefined as unknown as PhysicalInventory);
