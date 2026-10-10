import { describe, expect, it } from 'vitest';
import type { PhysicalCatalogEntry, PhysicalInventory } from '@gmj/shared';
import { PHYSICAL_CATALOG } from '../physical-catalog';
import { loadPhysicalCatalog } from '../physical-catalog-yaml';
import {
  PhysicalHardwareDiscoveryService,
  type PhysicalHardwareDiscoveryWriteDeps,
} from '../../../application/physical-hardware-discovery-service';
import {
  ENTITY_MIB_COLUMNS,
  ENTITY_MIB_TABLE_OID,
  type EntityMibRow,
  type EntityMibWalkClient,
} from './entity-mib';
import { buildEntityTree } from './entity-tree';
import { NE40E_M2K_B_DISCOVERY_PROFILE } from './discovery-profile';
import { buildHardwarePreview, observeHardware } from './hardware-preview';
import { NE40E_M2K_B_ENTITY_ROWS } from './ne40e-m2k-b-entity.fixture';

/**
 * Chassi HÍBRIDO do catálogo: `huawei-ne40e-m2k-b`.
 *
 * O que precisa ficar provado contra o arquivo REAL do catálogo:
 *
 * - o bloco FIXO de jaulas é declarado com os nomes que o equipamento publica
 *   (ENTITY-MIB/IF-MIB do `BHE-VTA-NE40-BRAS-01`), sem jaula inventada;
 * - existem exatamente 2 posições de sub-placa (PIC) e NENHUM template de PIC
 *   foi inventado (`moduleKeys` vazio);
 * - jaulas fixas e slots convivem na MESMA entrada (ports + slots);
 * - a descoberta sobre a captura real só produz EMPTY — zero ADD/REPLACE.
 */

const CATALOG_KEY = 'huawei-ne40e-m2k-b';
const catalog = loadPhysicalCatalog(PHYSICAL_CATALOG);
const entry = catalog.entries.find((item) => item.catalogKey === CATALOG_KEY) as PhysicalCatalogEntry;

/** Nomes reais publicados pelo equipamento (captura read-only de campo). */
const FIXED_CAGE_NAMES = [
  '100GE0/3/0',
  '40GE0/3/1',
  '40GE0/3/2',
  '40GE0/3/3',
  ...Array.from({ length: 10 }, (_value, index) => `GigabitEthernet0/3/${index + 4}`),
  ...Array.from({ length: 10 }, (_value, index) => `GigabitEthernet0/3/${index + 14}`),
];

const observation = observeHardware(
  buildEntityTree(NE40E_M2K_B_ENTITY_ROWS),
  NE40E_M2K_B_DISCOVERY_PROFILE,
);

function preview(
  persisted: Array<{ index: number; module: { moduleId: string; model: string; templateKey: string | null; hasCable: boolean; hasMapping: boolean } | null }> = [
    { index: 1, module: null },
    { index: 2, module: null },
  ],
) {
  return buildHardwarePreview({
    assetId: 'asset-m2k-b',
    deviceId: 'device-m2k-b',
    discoveredAt: '2026-10-10T00:00:00.000Z',
    durationMs: 3,
    observation,
    catalogEntry: entry,
    fallbackSlots: [],
    persistedSlots: persisted,
  });
}

/** Walk fake: deriva as binds da fixture real sanitizada do M2K-B. */
function walkFromFixture(rows: readonly EntityMibRow[] = NE40E_M2K_B_ENTITY_ROWS): EntityMibWalkClient['walk'] {
  return async (_host: string, oid: string) => {
    const column = Number(oid.substring(`${ENTITY_MIB_TABLE_OID}.`.length));
    const definition = ENTITY_MIB_COLUMNS.find((candidate) => candidate.column === column);
    if (!definition) return [];
    return rows
      .filter((row) => row[definition.field])
      .map((row) => ({
        oid: `${ENTITY_MIB_TABLE_OID}.${column}.${row.index}`,
        value: row[definition.field],
      }));
  };
}

const ASSET_ID = 'asset-m2k-b';

/**
 * Inventário mínimo com o asset M2K-B: 25 portas fixas do template + 2 slots PIC
 * (vazios, ou com o módulo persistido informado).
 */
function buildInventory(
  persistedModule: { model: string; withCable: boolean; withMapping: boolean } | null = null,
): PhysicalInventory {
  const module = persistedModule
    ? {
        id: 'module-pic-1',
        assetId: ASSET_ID,
        slotId: 'slot-1',
        slotIndex: 1,
        moduleTemplateId: null,
        name: persistedModule.model,
        model: persistedModule.model,
        serial: '',
        ports: [],
      }
    : null;
  return {
    sites: [
      {
        id: 'site-m2k',
        name: 'QA M2K-B',
        code: 'QA',
        description: '',
        racks: [
          {
            id: 'rack-m2k',
            siteId: 'site-m2k',
            name: '01',
            units: 42,
            description: '',
            assets: [
              {
                id: ASSET_ID,
                rackId: 'rack-m2k',
                deviceId: 'device-m2k-b',
                templateId: 'template-m2k-b',
                name: 'QA-NE40E-M2K-B',
                kind: 'NETWORK',
                startU: 1,
                heightU: 2,
                description: '',
                device: null,
                template: {
                  id: 'template-m2k-b',
                  catalogKey: CATALOG_KEY,
                  name: 'Huawei NE40E-M2K-B',
                  category: 'ROUTER',
                  manufacturer: 'Huawei',
                  family: 'NE40E',
                  model: 'NE40E-M2K-B',
                  kind: 'NETWORK',
                  heightU: 2,
                  description: '',
                  vendorVerified: true,
                  structureConfirmed: true,
                  referenceUrl: null,
                  origin: 'SYSTEM',
                  ports: [],
                  slots: [
                    { id: 'tslot-1', index: 1, label: 'pic 1', description: '', moduleKeys: [] },
                    { id: 'tslot-2', index: 2, label: 'pic 2', description: '', moduleKeys: [] },
                  ],
                  modules: [],
                  createdAt: '2026-10-10T00:00:00.000Z',
                  updatedAt: '2026-10-10T00:00:00.000Z',
                },
                ports: module && persistedModule
                  ? [
                      {
                        id: 'port-pic-1',
                        assetId: ASSET_ID,
                        slotId: 'slot-1',
                        moduleId: module.id,
                        name: 'PIC1/1',
                        label: '',
                        order: 1,
                        side: 'DEVICE',
                        type: 'SFP_PLUS',
                        role: 'TEMPLATE',
                        notes: '',
                        pairedPortId: null,
                        templatePortId: null,
                        mappedInterfaceId: persistedModule.withMapping ? 'if-1' : null,
                        mappedInterface: null,
                        connectionId: persistedModule.withCable ? 'conn-1' : null,
                        state: 'FREE',
                        operStatus: null,
                        lldp: null,
                        createdAt: '2026-10-10T00:00:00.000Z',
                        updatedAt: '2026-10-10T00:00:00.000Z',
                      },
                    ]
                  : [],
                slots: [
                  { id: 'slot-1', assetId: ASSET_ID, index: 1, label: 'pic 1', module, ports: [] },
                  { id: 'slot-2', assetId: ASSET_ID, index: 2, label: 'pic 2', module: null, ports: [] },
                ],
                modules: module ? [module] : [],
                createdAt: '2026-10-10T00:00:00.000Z',
                updatedAt: '2026-10-10T00:00:00.000Z',
              },
            ],
            createdAt: '2026-10-10T00:00:00.000Z',
            updatedAt: '2026-10-10T00:00:00.000Z',
          },
        ],
        createdAt: '2026-10-10T00:00:00.000Z',
        updatedAt: '2026-10-10T00:00:00.000Z',
      },
    ],
    templates: [],
    connections: [],
    lldpSuggestions: [],
    lldpObservedAt: null,
  };
}

function buildDiscoveryService(options: {
  persistedModule?: { model: string; withCable: boolean; withMapping: boolean } | null;
  batches?: Array<{ assetId: string; changes: unknown[] }>;
}) {
  const batches = options.batches ?? [];
  const write: PhysicalHardwareDiscoveryWriteDeps = {
    applyModuleChanges: async (assetId, changes) => {
      batches.push({ assetId, changes: [...changes] });
      return { ok: true, outcomes: [] };
    },
  };
  const service = new PhysicalHardwareDiscoveryService({
    loadInventory: async () => buildInventory(options.persistedModule ?? null),
    loadCatalog: () => catalog.entries,
    resolveSnmpTarget: async () => ({ host: '10.0.0.10', port: 161, community: 'fake' }),
    walk: walkFromFixture(),
    now: () => new Date('2026-10-10T00:00:00.000Z'),
    write,
  });
  return { service, batches };
}

describe('catálogo NE40E-M2K-B (chassi híbrido)', () => {
  it('declara o SKU exato, 2U e layout MODULAR verificado', () => {
    expect(entry.manufacturer).toBe('Huawei');
    expect(entry.family).toBe('NE40E');
    expect(entry.model).toBe('NE40E-M2K-B');
    expect(entry.kind).toBe('NETWORK');
    expect(entry.layoutType).toBe('MODULAR');
    expect(entry.heightU).toBe(2);
    expect(entry.vendorVerified).toBe(true);
    // Painel LOGICAL de propósito: é desenho técnico, não a planta oficial.
    expect(entry.panelLayout).toEqual({ type: 'LOGICAL', width: 100, height: 8 });
  });

  it('declara as 24 jaulas fixas com os nomes reais do equipamento + gerência', () => {
    const cages = entry.ports.filter((port) => port.portFunction !== 'MGMT');
    expect(cages).toHaveLength(24);
    expect(cages.map((port) => port.name)).toEqual(FIXED_CAGE_NAMES);
    // ordem do painel = posição física 0-23, sem furo
    expect(cages.map((port) => port.panelNumber)).toEqual(
      Array.from({ length: 24 }, (_value, index) => index),
    );
    // nenhuma jaula fora do bloco 0/3/* (0/0/0 é a gerência)
    expect(cages.every((port) => port.name.includes('0/3/'))).toBe(true);
  });

  it('mantém família de conector e rate por posição física (0-3 QSFP28, 4-13 SFP+, 14-23 SFP)', () => {
    const byName = new Map(entry.ports.map((port) => [port.name, port]));
    // placar do bloco integrado: 24 jaulas de tráfego + 1 gerência
    const byConnector = entry.ports.reduce<Record<string, number>>((totals, port) => {
      const key = port.portFunction === 'MGMT' ? 'MGMT' : (port.connector ?? '?');
      totals[key] = (totals[key] ?? 0) + 1;
      return totals;
    }, {});
    expect(byConnector).toEqual({ QSFP28: 4, SFP_PLUS: 10, SFP: 10, MGMT: 1 });
    expect(entry.ports.filter((port) => port.portFunction !== 'MGMT')).toHaveLength(24);
    expect(entry.ports).toHaveLength(25);

    expect(byName.get('100GE0/3/0')).toMatchObject({
      connector: 'QSFP28',
      type: 'QSFP',
      portFunction: 'UPLINK',
    });
    for (const name of ['40GE0/3/1', '40GE0/3/2', '40GE0/3/3']) {
      expect(byName.get(name)).toMatchObject({
        connector: 'QSFP28',
        type: 'QSFP',
        portFunction: 'UPLINK',
        speeds: ['40G', '100G'],
      });
    }
    for (let index = 4; index <= 13; index += 1) {
      expect(byName.get(`GigabitEthernet0/3/${index}`)).toMatchObject({
        connector: 'SFP_PLUS',
        type: 'SFP_PLUS',
        portFunction: 'SERVICE',
        speeds: ['1G', '10G'],
      });
    }
    for (let index = 14; index <= 23; index += 1) {
      expect(byName.get(`GigabitEthernet0/3/${index}`)).toMatchObject({
        connector: 'SFP',
        type: 'SFP',
        portFunction: 'SERVICE',
        speeds: ['1G'],
      });
    }
  });

  it('declara a gerência publicada pelo equipamento sem inventar conector externo', () => {
    const mgmt = entry.ports.find((port) => port.portFunction === 'MGMT')!;
    expect(mgmt.name).toBe('GigabitEthernet0/0/0');
    expect(mgmt.label).toBe('MGMT');
    // conector externo não confirmado em fonte oficial → OTHER (nunca RJ45 suposto)
    expect(mgmt.connector).toBe('OTHER');
    expect(mgmt.notes).toMatch(/não foi confirmado/i);
  });

  it('expõe exatamente 2 posições de sub-placa PIC, sem módulo inventado', () => {
    expect(entry.slots).toHaveLength(2);
    expect(entry.slots.map((slot) => slot.index)).toEqual([1, 2]);
    expect(entry.slots.map((slot) => slot.slotRole)).toEqual(['PIC', 'PIC']);
    expect(entry.slots.map((slot) => slot.label)).toEqual(['pic 1', 'pic 2']);
    expect(entry.slots.every((slot) => slot.moduleKeys.length === 0)).toBe(true);
    expect(entry.modules).toEqual([]);
    expect(entry.compatibleModuleKeys).toEqual([]);
  });

  it('mantém jaulas fixas e slots na mesma entrada (híbrido) com geometria própria', () => {
    expect(entry.ports.length).toBeGreaterThan(0);
    expect(entry.slots.length).toBe(2);
    expect(entry.ports.every((port) => port.visual !== null)).toBe(true);
    const [pic1, pic2] = entry.slots;
    expect(pic1!.visual).toMatchObject({ x: 72.4, y: 0.9, width: 25.6, height: 3.2 });
    expect(pic2!.visual).toMatchObject({ x: 72.4, y: 4.5, width: 25.6, height: 3.2 });
    // os dois slots não podem compartilhar a mesma caixa (senão um tapa o outro)
    expect(pic1!.visual!.y).not.toBe(pic2!.visual!.y);
    // e nenhum deles invade o bloco de jaulas (que termina antes de x=70)
    for (const slot of entry.slots) {
      const visual = slot.visual!;
      expect(visual.x ?? 0).toBeGreaterThan(70);
      expect((visual.x ?? 0) + (visual.width ?? 0)).toBeLessThanOrEqual(100);
    }
    // as jaulas ficam todas na banda declarada do painel
    expect(entry.ports.every((port) => port.visual!.row === 1)).toBe(true);
  });

  it('documenta as fontes e o que NÃO tem fonte oficial', () => {
    expect(entry.sourceRefs).toContain('huawei-ne40e-m2k-b-doc');
    const note = entry.verificationNote ?? '';
    expect(note).toMatch(/2 slots de sub-placa PIC/);
    expect(note).toMatch(/isFru=2/);
    expect(note).toMatch(/CR51PSUF2/);
    expect(note).toMatch(/GigabitEthernet0\/0\/0/);
    // sem template PIC não existe módulo declarado nem previsto
    expect(note).toMatch(/Nenhum módulo PIC é declarado/);
    expect(note).toMatch(/HUAWEI-TC-MIB/);
  });
});

describe('descoberta NE40E-M2K-B contra a captura real', () => {
  it('produz SOMENTE EMPTY nos 2 slots PIC (nada para instalar)', () => {
    const result = preview();
    expect(result.slots.map((slot) => slot.slotNumber)).toEqual([1, 2]);
    expect(result.slots.map((slot) => slot.action)).toEqual(['EMPTY', 'EMPTY']);
    expect(result.slots.map((slot) => slot.role)).toEqual(['PIC', 'PIC']);
    expect(result.slots.every((slot) => slot.plannedPortCount === null)).toBe(true);
    expect(result.slots.every((slot) => slot.board === null)).toBe(true);
    expect(result.counts.boards).toBe(0);
    expect(result.counts.boardsMapped).toBe(0);
  });

  it('não gera warning: nenhum slot observado fora do catálogo e captura íntegra', () => {
    const result = preview();
    expect(result.warnings).toEqual([]);
    expect(result.unknownEntities).toEqual([]);
  });

  it('trata IPU/CFCARD/POWER/FAN/CLK como estrutura, não como slot', () => {
    const result = preview();
    const structural = result.structuralEntities.map((item) => item.name);
    expect(structural).toEqual(
      expect.arrayContaining([
        'IPU slot 3',
        'IPU 3',
        'CX68E4NLAXF0 0/3',
        'CFCARD slot 3/0',
        'POWER slot 4',
        'POWER slot 5',
        'FAN slot 6',
        'CLK slot 7',
      ]),
    );
    // o equipamento não publicou nenhum container de slot: os 2 slots do painel
    // vêm do catálogo (observado = 0, avaliado = 2)
    expect(observation.slots).toEqual([]);
    expect(result.counts.slots).toBe(2);
  });

  it('lê as 27 portas publicadas (24 jaulas + gerência + 2 host internos) e avalia os 2 slots do catálogo', () => {
    const result = preview();
    expect(result.counts.entities).toBe(41);
    expect(result.counts.ports).toBe(27);
    expect(result.counts.slots).toBe(2);
    expect(result.chassis).toMatchObject({ name: 'NE40E-M2K-B frame' });
  });

  it('é determinístico: duas leituras idênticas geram o mesmo previewId', () => {
    expect(preview().previewId).toBe(preview().previewId);
  });
});

describe('NE40E-M2K-B · semântica da AUSÊNCIA de PIC no ENTITY-MIB', () => {
  it('EMPTY vem do catálogo + ausência observada, nunca de "slot vazio publicado"', () => {
    const result = preview();
    for (const slot of result.slots) {
      expect(slot.action).toBe('EMPTY');
      expect(slot.board).toBeNull();
      expect(slot.observedContainerIndex).toBeNull();
      // o equipamento não publicou NADA para esta posição
      expect(slot.reason).toBe(
        'Slot definido pelo catálogo Huawei; nenhuma PIC foi observada via ENTITY-MIB',
      );
      expect(slot.reason).not.toMatch(/slot vazio no equipamento/i);
      expect(slot.evidence.some((line) => line.startsWith('CATALOG_SLOT:'))).toBe(true);
      expect(slot.evidence.some((line) => line.startsWith('ENTITY_MIB_ABSENCE:'))).toBe(true);
      const absence = slot.evidence.find((line) => line.startsWith('ENTITY_MIB_ABSENCE:'))!;
      expect(absence).toMatch(/nenhum container nem board publicados/);
      expect(absence).toMatch(/não confirma slot vazio/);
      // nenhuma evidência pode sugerir que o equipamento informou o slot
      expect(slot.evidence.join(' | ')).not.toMatch(/publicou o slot|informou .*vazio/i);
    }
  });

  it('a evidência nomeia o catálogo e a posição (rastreável por PIC 1/PIC 2)', () => {
    const result = preview();
    expect(result.slots.map((slot) => slot.slotNumber)).toEqual([1, 2]);
    for (const slot of result.slots) {
      const catalogLine = slot.evidence.find((line) => line.startsWith('CATALOG_SLOT:'))!;
      expect(catalogLine).toContain('huawei-ne40e-m2k-b');
      expect(catalogLine).toContain(`posição ${slot.slotNumber}`);
      expect(catalogLine).toContain('(PIC)');
    }
  });

  it('ausência de PIC NÃO autoriza remoção de módulo persistido (EMPTY + warning)', async () => {
    const result = preview([
      { index: 1, module: { moduleId: 'module-pic-1', model: 'PIC-X', templateKey: null, hasCable: false, hasMapping: false } },
      { index: 2, module: null },
    ]);
    const slot1 = result.slots.find((slot) => slot.slotNumber === 1)!;
    expect(slot1.action).toBe('EMPTY');
    expect(slot1.persisted?.model).toBe('PIC-X');
    expect(slot1.reason).toMatch(/sem remoção nesta fase/);
    expect(result.warnings.some((warning) => warning.includes('posição simplesmente não publicada'))).toBe(true);

    // e o APPLY ignora o slot: nenhum lote de escrita é aberto
    const { service, batches } = buildDiscoveryService({
      persistedModule: { model: 'PIC-X', withCable: false, withMapping: false },
    });
    const live = await service.discover(ASSET_ID);
    const applied = await service.apply(ASSET_ID, { previewId: live.previewId });
    expect(applied.slots.map((slot) => [slot.slotNumber, slot.action, slot.outcome])).toEqual([
      [1, 'EMPTY', 'SKIPPED'],
      [2, 'EMPTY', 'SKIPPED'],
    ]);
    expect(batches).toEqual([]);
  });

  it('módulo persistido com cabo/mapeamento continua CONFLICT (proteção C2 intacta)', async () => {
    const result = preview([
      { index: 1, module: { moduleId: 'module-pic-1', model: 'PIC-X', templateKey: null, hasCable: true, hasMapping: true } },
      { index: 2, module: null },
    ]);
    expect(result.slots.find((slot) => slot.slotNumber === 1)!.action).toBe('CONFLICT');
    expect(result.slots.find((slot) => slot.slotNumber === 1)!.reason).toMatch(/remoção automática bloqueada/);

    const { service, batches } = buildDiscoveryService({
      persistedModule: { model: 'PIC-X', withCable: true, withMapping: true },
    });
    const live = await service.discover(ASSET_ID);
    expect(live.slots.find((slot) => slot.slotNumber === 1)!.action).toBe('CONFLICT');
    const applied = await service.apply(ASSET_ID, { previewId: live.previewId });
    expect(applied.slots.every((slot) => slot.outcome === 'SKIPPED')).toBe(true);
    expect(batches).toEqual([]);
  });
});
