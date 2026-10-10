import { describe, expect, it } from 'vitest';
import type { PhysicalInventory } from '@gmj/shared';
import { PHYSICAL_CATALOG } from '../infrastructure/physical/physical-catalog';
import { loadPhysicalCatalog } from '../infrastructure/physical/physical-catalog-yaml';
import { PhysicalInventoryError } from '../infrastructure/physical/physical-repository';
import {
  ENTITY_MIB_COLUMNS,
  ENTITY_MIB_TABLE_OID,
  type EntityMibRow,
  type EntityMibWalkClient,
} from '../infrastructure/physical/discovery/entity-mib';
import { MA5800_X15_ENTITY_ROWS } from '../infrastructure/physical/discovery/ma5800-x15-entity.fixture';
import { PhysicalHardwareDiscoveryService } from './physical-hardware-discovery-service';

const catalog = loadPhysicalCatalog(PHYSICAL_CATALOG).entries;
const TIMESTAMP = '2026-10-09T12:00:00.000Z';

/** Walk fake determinístico: deriva as binds da fixture real sanitizada. */
function walkFromFixture(
  rows: readonly EntityMibRow[],
  failingColumns: number[] = [],
): EntityMibWalkClient['walk'] {
  return async (_host: string, oid: string) => {
    const column = Number(oid.substring(`${ENTITY_MIB_TABLE_OID}.`.length));
    if (failingColumns.includes(column)) throw new Error('SNMP timeout ao ler a coluna');
    const entry = ENTITY_MIB_COLUMNS.find((candidate) => candidate.column === column);
    if (!entry) return [];
    return rows
      .filter((row) => row[entry.field])
      .map((row) => ({
        oid: `${ENTITY_MIB_TABLE_OID}.${column}.${row.index}`,
        value: row[entry.field],
      }));
  };
}

const TEMPLATE_SLOT_MODULE_KEYS: Array<[number, string[]]> = [
  [0, ['huawei-h902mpla']],
  [1, ['huawei-gpfd-16', 'huawei-h902mpla', 'huawei-h907cghf', 'huawei-h906cghf']],
  [2, ['huawei-gpfd-16', 'huawei-h902mpla', 'huawei-h907cghf', 'huawei-h906cghf']],
  [3, ['huawei-gpfd-16', 'huawei-h902mpla', 'huawei-h907cghf', 'huawei-h906cghf']],
  [4, ['huawei-gpfd-16', 'huawei-h902mpla', 'huawei-h907cghf', 'huawei-h906cghf']],
  [8, ['huawei-h901mpsc', 'huawei-h907mplb']],
  [9, ['huawei-h901mpsc', 'huawei-h907mplb']],
  [18, ['huawei-pac600s12-cb', 'huawei-h903pila']],
  [19, ['huawei-pac600s12-cb', 'huawei-h903pila']],
];

const PERSISTED: Array<[number, string]> = [
  [1, 'huawei-h907cghf'],
  [2, 'huawei-h907cghf'],
  [3, 'huawei-h907cghf'],
  [4, 'huawei-h906cghf'],
  [8, 'huawei-h907mplb'],
  [9, 'huawei-h907mplb'],
  [18, 'huawei-h903pila'],
  [19, 'huawei-h903pila'],
];

interface InventoryOptions {
  catalogKey?: string;
  deviceId?: string | null;
  installed?: Array<[number, string]>;
  /** Portas do asset: usadas para derivar cabo/mapeamento dos módulos instalados. */
  ports?: Array<{ moduleId: string; connectionId?: string | null; mappedInterfaceId?: string | null }>;
}

function buildInventory(options: InventoryOptions = {}): PhysicalInventory {
  const catalogKey = options.catalogKey ?? 'huawei-ma5800-x15';
  const deviceId = options.deviceId === undefined ? 'device-x15' : options.deviceId;
  const installed = new Map(options.installed ?? []);
  const entry = catalog.find((candidate) => candidate.catalogKey === catalogKey)!;

  const moduleTemplates = [
    { catalogKey: 'huawei-h907cghf', name: 'H907CGHF', model: 'H907CGHF' },
    { catalogKey: 'huawei-h906cghf', name: 'H906CGHF', model: 'H906CGHF' },
    { catalogKey: 'huawei-h907mplb', name: 'H907MPLB', model: 'H907MPLB' },
    { catalogKey: 'huawei-h903pila', name: 'H903PILA', model: 'H903PILA' },
  ];

  const slots = Array.from({ length: 20 }, (_value, index) => {
    const key = PERSISTED.find(([slotIndex]) => slotIndex === index)?.[1];
    const templateKey = installed.has(index) ? installed.get(index)! : key;
    const module = templateKey
      ? {
          id: `module-${index}`,
          assetId: 'asset-x15',
          slotId: `slot-${index}`,
          slotIndex: index,
          moduleTemplateId: `mt-${templateKey}`,
          name: templateKey,
          model: moduleTemplates.find((item) => item.catalogKey === templateKey)?.model ?? templateKey,
          serial: '',
          ports: [],
        }
      : null;
    return {
      id: `slot-${index}`,
      assetId: 'asset-x15',
      index,
      label: `Slot ${index}`,
      module,
      ports: [],
    };
  });

  const keyByIndex = new Map(TEMPLATE_SLOT_MODULE_KEYS);

  return {
    sites: [
      {
        id: 'site-1',
        name: 'IBIRITE',
        code: 'IBR',
        description: '',
        racks: [
          {
            id: 'rack-1',
            siteId: 'site-1',
            name: '01',
            units: 42,
            description: '',
            assets: [
              {
                id: 'asset-x15',
                rackId: 'rack-1',
                deviceId,
                templateId: 'template-x15',
                name: 'IIE-VSR-X15-OLT-01',
                kind: 'OLT',
                startU: 4,
                heightU: 11,
                description: '',
                device: null,
                template: {
                  id: 'template-x15',
                  catalogKey,
                  name: 'Huawei MA5800-X15',
                  category: entry.category,
                  manufacturer: 'Huawei',
                  family: 'MA5800',
                  model: 'MA5800-X15',
                  kind: 'OLT',
                  heightU: 11,
                  description: '',
                  vendorVerified: true,
                  structureConfirmed: true,
                  referenceUrl: null,
                  origin: 'SYSTEM',
                  ports: [],
                  slots: slots.map((slot) => ({
                    id: `tslot-${slot.index}`,
                    index: slot.index,
                    label: `Slot ${slot.index}`,
                    description: '',
                    moduleKeys: keyByIndex.get(slot.index) ?? [],
                  })),
                  modules: moduleTemplates.map((item) => ({
                    id: `mt-${item.catalogKey}`,
                    catalogKey: item.catalogKey,
                    name: item.name,
                    model: item.model,
                    description: '',
                    slotsRequired: 1,
                    ports: [],
                  })),
                  createdAt: TIMESTAMP,
                  updatedAt: TIMESTAMP,
                },
                ports: (options.ports ?? []).map((port, index) => ({
                  id: `port-${index}`,
                  assetId: 'asset-x15',
                  slotId: null,
                  moduleId: port.moduleId,
                  name: `PON-${index + 1}`,
                  label: '',
                  order: index + 1,
                  side: 'DEVICE',
                  type: 'SFP',
                  role: 'TEMPLATE',
                  notes: '',
                  pairedPortId: null,
                  templatePortId: null,
                  mappedInterfaceId: port.mappedInterfaceId ?? null,
                  mappedInterface: null,
                  connectionId: port.connectionId ?? null,
                  state: 'FREE',
                  operStatus: null,
                  lldp: null,
                  createdAt: TIMESTAMP,
                  updatedAt: TIMESTAMP,
                })),
                slots,
                modules: slots
                  .filter((slot) => slot.module)
                  .map((slot) => slot.module!),
                createdAt: TIMESTAMP,
                updatedAt: TIMESTAMP,
              },
            ],
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
          },
        ],
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
      },
    ],
    templates: [],
    connections: [],
    lldpSuggestions: [],
    lldpObservedAt: null,
  };
}

function buildService(options: {
  inventory?: PhysicalInventory;
  walk?: ReturnType<typeof walkFromFixture>;
  recorder?: string[];
} = {}) {
  const calls: string[] = options.recorder ?? [];
  const service = new PhysicalHardwareDiscoveryService({
    loadInventory: async () => {
      calls.push('loadInventory');
      return options.inventory ?? buildInventory();
    },
    loadCatalog: () => {
      calls.push('loadCatalog');
      return catalog;
    },
    resolveSnmpTarget: async () => {
      calls.push('resolveSnmpTarget');
      return { host: '10.0.0.10', port: 161, community: 'fake' };
    },
    walk: (host, oid, walkOptions) => {
      calls.push('walk');
      return (options.walk ?? walkFromFixture(MA5800_X15_ENTITY_ROWS))(host, oid, walkOptions);
    },
    now: () => new Date(TIMESTAMP),
  });
  return { service, calls };
}

async function errorOf(promise: Promise<unknown>): Promise<PhysicalInventoryError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PhysicalInventoryError);
    return error as PhysicalInventoryError;
  }
  throw new Error('esperava PhysicalInventoryError');
}

describe('PhysicalHardwareDiscoveryService (read-only)', () => {
  it('asset inexistente → 404', async () => {
    const { service } = buildService();
    const error = await errorOf(service.discover('nao-existe'));
    expect(error.statusCode).toBe(404);
  });

  it('asset sem Device vinculado → 422 (erro seguro)', async () => {
    const { service } = buildService({ inventory: buildInventory({ deviceId: null }) });
    const error = await errorOf(service.discover('asset-x15'));
    expect(error.statusCode).toBe(422);
    expect(error.message).toContain('sem Device vinculado');
  });

  it('equipamento fora da família MA5800 → 422 explícito', async () => {
    const { service } = buildService({
      inventory: buildInventory({ catalogKey: 'huawei-s6730-h24x6c' }),
    });
    const error = await errorOf(service.discover('asset-x15'));
    expect(error.statusCode).toBe(422);
    expect(error.message).toContain('MA5800');
  });

  it('SNMP fora do ar em todas as colunas → 502 (sem preview inventado)', async () => {
    const { service } = buildService({
      walk: async () => {
        throw new Error('SNMP timeout connecting to 10.0.0.10:161');
      },
    });
    const error = await errorOf(service.discover('asset-x15'));
    expect(error.statusCode).toBe(502);
    expect(error.message).toContain('ENTITY-MIB não retornou entidades');
  });

  it('coluna parcial falhando → preview com warnings (parcial, nunca silencioso)', async () => {
    const { service } = buildService({
      walk: walkFromFixture(MA5800_X15_ENTITY_ROWS, [13]),
    });
    const preview = await service.discover('asset-x15');
    expect(preview.warnings.some((warning) => warning.includes('coluna modelName (13)'))).toBe(true);
    expect(preview.warnings.some((warning) => warning.includes('preview parcial'))).toBe(true);
    // A identidade das placas usa name/partNumber — segue com o preview real.
    expect(preview.counts.boards).toBe(8);
  });

  it('sucesso: 8 KEEP + 12 EMPTY sobre a captura real, DTO completo', async () => {
    const { service } = buildService();
    const preview = await service.discover('asset-x15');

    expect(preview).toMatchObject({
      assetId: 'asset-x15',
      deviceId: 'device-x15',
      discoveredAt: TIMESTAMP,
      source: 'SNMP_ENTITY_MIB',
    });
    const actions = preview.slots.map((slot) => slot.action);
    expect(actions.filter((action) => action === 'KEEP')).toHaveLength(8);
    expect(actions.filter((action) => action === 'EMPTY')).toHaveLength(12);
    expect(preview.warnings).toEqual([]);
    expect(preview.unknownEntities).toEqual([]);
  });

  it('idempotência: duas leituras iguais produzem o mesmo preview', async () => {
    const { service } = buildService();
    const first = await service.discover('asset-x15');
    const second = await service.discover('asset-x15');
    const strip = (value: { discoveredAt: string; durationMs: number }) => ({
      ...value,
      discoveredAt: '',
      durationMs: 0,
    });
    expect(strip(second)).toEqual(strip(first));
  });

  it('zero escrita: as dependências só são usadas para leitura (inventário/catálogo/SNMP)', async () => {
    const calls: string[] = [];
    const { service } = buildService({ recorder: calls });
    await service.discover('asset-x15');
    expect([...new Set(calls)].sort()).toEqual([
      'loadCatalog',
      'loadInventory',
      'resolveSnmpTarget',
      'walk',
    ]);
  });

  it('módulo instalado com cabo → flags de dependência e CONFLICT no preview', async () => {
    const inventory = buildInventory({
      installed: [[4, 'huawei-gpfd-16']],
      ports: [{ moduleId: 'module-4', connectionId: 'connection-1' }],
    });
    const { service } = buildService({ inventory });
    const preview = await service.discover('asset-x15');
    const slot4 = preview.slots.find((slot) => slot.slotNumber === 4)!;

    expect(slot4.persisted).toMatchObject({ hasCable: true, hasMapping: false });
    expect(slot4.action).toBe('CONFLICT');
    expect(slot4.reason).toContain('substituição automática bloqueada');
    expect(slot4.evidence.some((line) => line.includes('com cabo conectado'))).toBe(true);
  });

  it('módulo instalado com interface mapeada → CONFLICT, e sem dependência → REPLACE', async () => {
    const mapped = buildService({
      inventory: buildInventory({
        installed: [[4, 'huawei-gpfd-16']],
        ports: [{ moduleId: 'module-4', mappedInterfaceId: 'interface-1' }],
      }),
    });
    const withMapping = await mapped.service.discover('asset-x15');
    expect(withMapping.slots.find((slot) => slot.slotNumber === 4)!.action).toBe('CONFLICT');

    const free = buildService({ inventory: buildInventory({ installed: [[4, 'huawei-gpfd-16']] }) });
    const withoutDeps = await free.service.discover('asset-x15');
    const slot4 = withoutDeps.slots.find((slot) => slot.slotNumber === 4)!;
    expect(slot4.persisted).toMatchObject({ hasCable: false, hasMapping: false });
    expect(slot4.action).toBe('REPLACE');
  });
});
