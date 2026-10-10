import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type { CreateHostInput, PhysicalAsset, PhysicalInventory } from '@gmj/shared';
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

void (undefined as unknown as PhysicalInventory);
