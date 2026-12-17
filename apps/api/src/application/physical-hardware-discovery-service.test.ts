import { describe, expect, it } from 'vitest';
import type { CreatePhysicalModuleInput, PhysicalInventory } from '@gmj/shared';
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
import type { PhysicalModuleChange } from '../infrastructure/physical/physical-repository';
import {
  PhysicalHardwareDiscoveryService,
  type PhysicalHardwareDiscoveryWriteDeps,
} from './physical-hardware-discovery-service';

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
  /** Slot → template key do módulo instalado; `null` esvazia o slot. */
  installed?: Array<[number, string | null]>;
  /** Portas do asset: usadas para derivar cabo/mapeamento dos módulos instalados. */
  ports?: Array<{ moduleId: string; connectionId?: string | null; mappedInterfaceId?: string | null }>;
}

/** Inventário em que NENHUM slot tem módulo instalado. */
const NO_MODULES: Array<[number, string | null]> = Array.from({ length: 20 }, (_value, index) => [index, null]);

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

interface WriteRecorder {
  /** Um registro por CHAMADA do lote — prova "uma transação por apply". */
  batches: Array<{ assetId: string; changes: PhysicalModuleChange[] }>;
  /** Marcado enquanto o lote (a transação) está em execução, para a prova de fronteira. */
  inBatch: boolean;
}

function buildWriteDeps(
  recorder: WriteRecorder,
  options: { rejectAt?: number } = {},
): PhysicalHardwareDiscoveryWriteDeps {
  const materialize = (input: CreatePhysicalModuleInput, assetId: string) => ({
    id: `module-${input.slotId}`,
    assetId,
    slotId: input.slotId,
    slotIndex: 0,
    moduleTemplateId: input.moduleTemplateId ?? null,
    name: input.name,
    model: input.model ?? '',
    serial: '',
    ports: Array.from({ length: 16 }, (_value, index) => ({
      id: `port-${index + 1}`,
      assetId,
      slotId: input.slotId,
      moduleId: `module-${input.slotId}`,
      name: `PON-${index + 1}`,
      label: `PON-${index + 1}`,
      order: index + 1,
      side: 'DEVICE' as const,
      type: 'SFP' as const,
      role: 'TEMPLATE' as const,
      notes: '',
      pairedPortId: null,
      templatePortId: null,
      mappedInterfaceId: null,
      mappedInterface: null,
      connectionId: null,
      state: 'FREE' as const,
      operStatus: null,
      lldp: null,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    })),
  });
  return {
    applyModuleChanges: async (assetId, changes) => {
      recorder.batches.push({ assetId, changes: [...changes] });
      recorder.inBatch = true;
      try {
        if (options.rejectAt !== undefined) {
          return {
            ok: false as const,
            rejectedIndex: options.rejectAt,
            reason: 'pré-condição violada dentro do lote',
          };
        }
        return {
          ok: true as const,
          outcomes: changes.map((change) => {
            const input = change.input;
            return { moduleId: `module-${input.slotId}`, module: materialize(input, assetId) as never };
          }),
        };
      } finally {
        recorder.inBatch = false;
      }
    },
  };
}

function buildService(options: {
  inventory?: PhysicalInventory;
  walk?: ReturnType<typeof walkFromFixture>;
  recorder?: string[];
  write?: PhysicalHardwareDiscoveryWriteDeps;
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
    ...(options.write ? { write: options.write } : {}),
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

describe('PhysicalHardwareDiscoveryService.apply (C2, aplicação controlada)', () => {
  const emptyRecorder = (): WriteRecorder => ({ batches: [], inBatch: false });

  it('sem dependências de escrita → 501 e nenhuma escrita', async () => {
    const { service } = buildService();
    const error = await errorOf(service.apply('asset-x15', { previewId: 'x'.repeat(16) }));
    expect(error.statusCode).toBe(501);
  });

  it('previewId ausente → 422; previewId divergente → 409 PREVIEW_STALE sem escrita', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({ write: buildWriteDeps(recorder) });

    const missing = await errorOf(service.apply('asset-x15', { previewId: '' }));
    expect(missing.statusCode).toBe(422);

    const stale = await errorOf(service.apply('asset-x15', { previewId: 'a'.repeat(64) }));
    expect(stale.statusCode).toBe(409);
    expect(stale.message).toContain('PREVIEW_STALE');
    expect(recorder.batches).toEqual([]);
  });

  it('ADD aplica a board em slot vazio pelo LOTE atômico com o template do catálogo', async () => {
    const recorder = emptyRecorder();
    const inventory = buildInventory({ installed: NO_MODULES }); // nenhum módulo instalado
    const { service } = buildService({ inventory, write: buildWriteDeps(recorder) });

    const preview = await service.discover('asset-x15');
    const slot2 = preview.slots.find((slot) => slot.slotNumber === 2)!;
    expect(slot2.action).toBe('ADD');

    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [2] });

    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.previewId).toBe(preview.previewId);
    // UMA chamada de lote = UMA transação no repositório
    expect(recorder.batches).toHaveLength(1);
    expect(recorder.batches[0]).toMatchObject({ assetId: 'asset-x15' });
    expect(recorder.batches[0]!.changes).toEqual([
      {
        kind: 'INSTALL',
        slotId: 'slot-2',
        input: {
          slotId: 'slot-2',
          moduleTemplateId: 'mt-huawei-h907cghf',
          name: 'H907CGHF',
          model: 'H907CGHF',
          serial: '',
        },
      },
    ]);
    expect(result.slots[0]).toMatchObject({
      slotNumber: 2,
      action: 'ADD',
      outcome: 'APPLIED',
      moduleKey: 'huawei-h907cghf',
      portsCreated: 16,
    });
    expect(result.slots[0]!.portNames[0]).toBe('PON-1');
  });

  it('idempotência: depois de instalado o mesmo slot vira KEEP e o segundo apply não abre lote', async () => {
    const recorder = emptyRecorder();
    const write = buildWriteDeps(recorder);
    const empty = buildService({ inventory: buildInventory({ installed: NO_MODULES }), write });
    const first = await empty.service.discover('asset-x15');
    await empty.service.apply('asset-x15', { previewId: first.previewId, slots: [2] });
    expect(recorder.batches).toHaveLength(1);

    const filled = buildService({
      inventory: buildInventory({ installed: [[2, 'huawei-h907cghf']] }),
      write,
    });
    const after = await filled.service.discover('asset-x15');
    expect(after.slots.find((slot) => slot.slotNumber === 2)!.action).toBe('KEEP');

    const second = await filled.service.apply('asset-x15', { previewId: after.previewId, slots: [2] });
    expect(second.applied).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.slots[0]!.reason).toContain('KEEP');
    // nada elegível → nenhuma transação é aberta
    expect(recorder.batches).toHaveLength(1);
  });

  it('KEEP/EMPTY/UNKNOWN/AMBIGUOUS/INCOMPATIBLE nunca são aplicados; os elegíveis vão em UMA chamada', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({ inventory: buildInventory({ installed: NO_MODULES }), write: buildWriteDeps(recorder) });
    const preview = await service.discover('asset-x15');

    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [0] });
    expect(result.applied).toBe(0);
    expect(result.slots[0]).toMatchObject({ slotNumber: 0, action: 'EMPTY', outcome: 'SKIPPED' });
    expect(recorder.batches).toEqual([]); // só skips: nenhuma transação

    const all = await service.apply('asset-x15', { previewId: preview.previewId });
    expect(all.applied).toBe(8);
    expect(recorder.batches).toHaveLength(1);
    expect(recorder.batches[0]!.changes.map((change) => change.input.slotId)).toEqual([
      'slot-1',
      'slot-2',
      'slot-3',
      'slot-4',
      'slot-8',
      'slot-9',
      'slot-18',
      'slot-19',
    ]);
    expect(all.slots.filter((slot) => slot.outcome === 'SKIPPED')).toHaveLength(12);
  });

  it('lote atômico: mudança rejeitada → 409 e NENHUM slot aplicado', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({
      inventory: buildInventory({ installed: NO_MODULES }),
      write: buildWriteDeps(recorder, { rejectAt: 1 }),
    });
    const preview = await service.discover('asset-x15');

    const error = await errorOf(
      service.apply('asset-x15', { previewId: preview.previewId, slots: [2, 3] }),
    );
    expect(error.statusCode).toBe(409);
    expect(error.message).toContain('lote atômico');
    expect(error.message).toContain('nada foi gravado');
    // o lote foi enviado UMA vez; o serviço não tenta reaplicar nada
    expect(recorder.batches).toHaveLength(1);
    expect(recorder.batches[0]!.changes).toHaveLength(2);
  });

  it('SNMP walk acontece FORA e ANTES do lote de escrita (fronteira transacional)', async () => {
    const events: string[] = [];
    const recorder = emptyRecorder();
    const write = buildWriteDeps(recorder);
    const writeWithTrace: PhysicalHardwareDiscoveryWriteDeps = {
      applyModuleChanges: (assetId, changes) => {
        // Nenhum walk pode acontecer com o lote aberto.
        events.push('batch:begin');
        const result = write.applyModuleChanges(assetId, changes);
        events.push('batch:end');
        return result;
      },
    };
    const walkWithTrace: EntityMibWalkClient['walk'] = (host, oid, walkOptions) => {
      events.push(recorder.inBatch ? `walk:INSIDE-BATCH:${oid}` : `walk:${oid}`);
      return walkFromFixture(MA5800_X15_ENTITY_ROWS)(host, oid, walkOptions);
    };

    const { service } = buildService({
      inventory: buildInventory({ installed: NO_MODULES }),
      write: writeWithTrace,
      walk: walkWithTrace,
    });
    const preview = await service.discover('asset-x15');
    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [2, 3] });

    expect(result.applied).toBe(2);
    // 1) nenhum walk aconteceu dentro do lote
    expect(events.filter((event) => event.includes('INSIDE-BATCH'))).toEqual([]);
    // 2) todos os walks (a descoberta do preview + o guard) vieram ANTES do lote
    const batchIndex = events.indexOf('batch:begin');
    expect(batchIndex).toBeGreaterThan(0);
    expect(events.slice(batchIndex)).toEqual(['batch:begin', 'batch:end']);
    // 3) o lote abre UMA vez e cobre as duas mudanças
    expect(recorder.batches).toHaveLength(1);
    expect(recorder.batches[0]!.changes).toHaveLength(2);
  });

  it('REPLACE com cabo/interface mapeada é recusado (CONFLICT nunca é aplicado)', async () => {
    const recorder = emptyRecorder();
    const inventory = buildInventory({
      installed: [[4, 'huawei-gpfd-16']],
      ports: [{ moduleId: 'module-4', connectionId: 'connection-1' }],
    });
    const { service } = buildService({ inventory, write: buildWriteDeps(recorder) });
    const preview = await service.discover('asset-x15');
    expect(preview.slots.find((slot) => slot.slotNumber === 4)!.action).toBe('CONFLICT');

    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [4] });
    expect(result.applied).toBe(0);
    expect(result.slots[0]!.outcome).toBe('SKIPPED');
    expect(result.slots[0]!.reason).toContain('não é aplicável');
    expect(recorder.batches).toEqual([]);
  });

  it('REPLACE sem dependência vira uma mudança REPLACE do módulo persistido', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({
      inventory: buildInventory({ installed: [[4, 'huawei-gpfd-16']] }),
      write: buildWriteDeps(recorder),
    });
    const preview = await service.discover('asset-x15');
    expect(preview.slots.find((slot) => slot.slotNumber === 4)!.action).toBe('REPLACE');

    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [4] });
    expect(result.applied).toBe(1);
    expect(recorder.batches).toHaveLength(1);
    expect(recorder.batches[0]!.changes).toEqual([
      {
        kind: 'REPLACE',
        moduleId: 'module-4',
        input: { slotId: 'slot-4', moduleTemplateId: 'mt-huawei-h906cghf', name: 'H906CGHF', model: 'H906CGHF', serial: '' },
      },
    ]);
    expect(result.slots[0]).toMatchObject({ action: 'REPLACE', outcome: 'APPLIED', portsCreated: 16 });
  });

  it('lote misto ADD + REPLACE vai inteiro em UMA chamada, na ordem dos slots', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({
      // slot 4 tem uma placa divergente; o resto do chassis está vazio
      inventory: buildInventory({
        installed: NO_MODULES.map(([index]) => [
          index,
          index === 4 ? 'huawei-gpfd-16' : null,
        ]) as Array<[number, string | null]>,
      }),
      write: buildWriteDeps(recorder),
    });
    const preview = await service.discover('asset-x15');
    expect(preview.slots.find((slot) => slot.slotNumber === 2)!.action).toBe('ADD');
    expect(preview.slots.find((slot) => slot.slotNumber === 4)!.action).toBe('REPLACE');

    const result = await service.apply('asset-x15', { previewId: preview.previewId, slots: [4, 2] });
    expect(result.applied).toBe(2);
    expect(recorder.batches).toHaveLength(1);
    expect(
      recorder.batches[0]!.changes.map((change) => `${change.kind}:${change.input.slotId}`),
    ).toEqual(['INSTALL:slot-2', 'REPLACE:slot-4']); // ordem dos slots no preview
    expect(result.slots.map((slot) => slot.slotNumber)).toEqual([2, 4]);
  });

  it('slot não observado no equipamento → 422 sem escrever', async () => {
    const recorder = emptyRecorder();
    const { service } = buildService({ write: buildWriteDeps(recorder) });
    const preview = await service.discover('asset-x15');
    const error = await errorOf(
      service.apply('asset-x15', { previewId: preview.previewId, slots: [99] }),
    );
    expect(error.statusCode).toBe(422);
    expect(recorder.batches).toEqual([]);
  });
});
