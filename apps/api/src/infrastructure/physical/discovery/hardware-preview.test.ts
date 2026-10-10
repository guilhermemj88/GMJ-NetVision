import { describe, expect, it } from 'vitest';
import type { PhysicalCatalogEntry } from '@gmj/shared';
import { PHYSICAL_CATALOG } from '../physical-catalog';
import { loadPhysicalCatalog } from '../physical-catalog-yaml';
import { buildEntityTree } from './entity-tree';
import {
  buildHardwarePreview,
  observeHardware,
  type HardwarePreviewInput,
} from './hardware-preview';
import { MA5800_X15_ENTITY_ROWS } from './ma5800-x15-entity.fixture';

const catalog = loadPhysicalCatalog(PHYSICAL_CATALOG);
const x15 = catalog.entries.find((entry) => entry.catalogKey === 'huawei-ma5800-x15')!;
const observation = observeHardware(buildEntityTree(MA5800_X15_ENTITY_ROWS));

const PERSISTED_TEMPLATE: Record<number, string> = {
  1: 'huawei-h907cghf',
  2: 'huawei-h907cghf',
  3: 'huawei-h907cghf',
  4: 'huawei-h906cghf',
  8: 'huawei-h907mplb',
  9: 'huawei-h907mplb',
  18: 'huawei-h903pila',
  19: 'huawei-h903pila',
};
const MODEL_OF: Record<string, string> = {
  'huawei-h907cghf': 'H907CGHF',
  'huawei-h906cghf': 'H906CGHF',
  'huawei-h907mplb': 'H907MPLB',
  'huawei-h903pila': 'H903PILA',
};

function persistedSlots(
  overrides: Record<number, string | null> = {},
  deps: Record<number, { hasCable?: boolean; hasMapping?: boolean }> = {},
) {
  return Array.from({ length: 20 }, (_value, index) => {
    const templateKey = overrides[index] !== undefined ? overrides[index] : (PERSISTED_TEMPLATE[index] ?? null);
    return {
      index,
      module: templateKey
        ? {
            moduleId: `module-${index}`,
            model: MODEL_OF[templateKey] ?? templateKey,
            templateKey,
            hasCable: deps[index]?.hasCable ?? false,
            hasMapping: deps[index]?.hasMapping ?? false,
          }
        : null,
    };
  });
}

function preview(overrides: Partial<HardwarePreviewInput> = {}) {
  return buildHardwarePreview({
    assetId: 'asset-x15',
    deviceId: 'device-x15',
    discoveredAt: '2026-10-09T00:00:00.000Z',
    durationMs: 1,
    observation,
    catalogEntry: x15,
    fallbackSlots: [],
    persistedSlots: persistedSlots(),
    ...overrides,
  });
}

function actionOf(result: ReturnType<typeof preview>, slotNumber: number) {
  return result.slots.find((slot) => slot.slotNumber === slotNumber)!.action;
}

describe('preview de hardware (observado × catálogo × inventário)', () => {
  it('S: inventário real confere → 8 KEEP + 12 EMPTY, contagens e portas planejadas', () => {
    const result = preview();
    const actions = Object.fromEntries(result.slots.map((slot) => [slot.slotNumber, slot.action]));

    expect(actions).toEqual({
      0: 'EMPTY',
      1: 'KEEP',
      2: 'KEEP',
      3: 'KEEP',
      4: 'KEEP',
      5: 'EMPTY',
      6: 'EMPTY',
      7: 'EMPTY',
      8: 'KEEP',
      9: 'KEEP',
      10: 'EMPTY',
      11: 'EMPTY',
      12: 'EMPTY',
      13: 'EMPTY',
      14: 'EMPTY',
      15: 'EMPTY',
      16: 'EMPTY',
      17: 'EMPTY',
      18: 'KEEP',
      19: 'KEEP',
    });
    expect(result.counts).toEqual({
      entities: 82,
      slots: 20,
      boards: 8,
      boardsMapped: 8,
      boardsUnknown: 0,
      structural: 4,
      ports: 49,
    });
    expect(result.chassis?.name).toBe('H901BPIB');
    expect(result.unknownEntities).toEqual([]);
    expect(result.warnings).toEqual([]);

    const slot1 = result.slots.find((slot) => slot.slotNumber === 1)!;
    expect(slot1.plannedPortCount).toBe(16);
    expect(slot1.evidence.some((line) => line.includes('match modelName→partNumber'))).toBe(true);
    expect(result.slots.find((slot) => slot.slotNumber === 8)!.plannedPortCount).toBe(0);
    expect(result.slots.find((slot) => slot.slotNumber === 5)!.plannedPortCount).toBeNull();
  });

  it('T: board observada com slot vazio no inventário → ADD', () => {
    const result = preview({ persistedSlots: persistedSlots({ 2: null }) });
    expect(actionOf(result, 2)).toBe('ADD');
    expect(result.slots.find((slot) => slot.slotNumber === 2)!.reason).toContain('slot vazio');
  });

  it('U: inventário com placa diferente → REPLACE (sem aplicar)', () => {
    const result = preview({ persistedSlots: persistedSlots({ 4: 'huawei-gpfd-16' }) });
    expect(actionOf(result, 4)).toBe('REPLACE');
    expect(result.slots.find((slot) => slot.slotNumber === 4)!.reason).toContain('observada huawei-h906cghf');
  });

  it('U2: placa diferente no inventário COM cabo → CONFLICT (substituição bloqueada)', () => {
    const result = preview({
      persistedSlots: persistedSlots({ 4: 'huawei-gpfd-16' }, { 4: { hasCable: true } }),
    });
    expect(actionOf(result, 4)).toBe('CONFLICT');
    expect(result.slots.find((slot) => slot.slotNumber === 4)!.reason).toContain('substituição automática bloqueada');
  });

  it('U3: placa diferente no inventário COM interface mapeada → CONFLICT', () => {
    const result = preview({
      persistedSlots: persistedSlots({ 2: 'huawei-gpfd-16' }, { 2: { hasMapping: true } }),
    });
    expect(actionOf(result, 2)).toBe('CONFLICT');
  });

  it('R + divergência: slot vazio no equipamento com módulo no inventário → EMPTY + warning (sem DELETE)', () => {
    const result = preview({ persistedSlots: persistedSlots({ 5: 'huawei-h907cghf' }) });
    expect(actionOf(result, 5)).toBe('EMPTY');
    expect(
      result.warnings.some((warning) => warning.includes('possível remoção física')),
    ).toBe(true);
    expect(result.slots.find((slot) => slot.slotNumber === 5)!.persisted?.model).toBe('H907CGHF');
  });

  it('R2: slot vazio no equipamento com módulo cablado → CONFLICT (remoção bloqueada)', () => {
    const result = preview({
      persistedSlots: persistedSlots({ 6: 'huawei-h907cghf' }, { 6: { hasCable: true } }),
    });
    const slot6 = result.slots.find((slot) => slot.slotNumber === 6)!;
    expect(slot6.action).toBe('CONFLICT');
    expect(slot6.reason).toContain('remoção automática bloqueada');
    expect(result.warnings.some((warning) => warning.includes('exige revisão manual'))).toBe(true);
  });

  it('Q: template conhecido em slot incompatível → INCOMPATIBLE', () => {
    const swapped = {
      ...observation,
      slots: observation.slots.map((slot) =>
        slot.slotNumber === 8
          ? {
              ...slot,
              board: {
                entityIndex: '999',
                name: 'H907CGHF',
                modelName: 'H907CGHF',
                descr: '',
                isFru: true,
              },
            }
          : slot,
      ),
    };
    const result = preview({ observation: swapped });
    const slot8 = result.slots.find((slot) => slot.slotNumber === 8)!;
    expect(slot8.action).toBe('INCOMPATIBLE');
    expect(slot8.reason).toContain('CONTROL');
    expect(slot8.plannedPortCount).toBe(16);
  });

  it('O: board desconhecida → UNKNOWN com evidência e sem portas inventadas', () => {
    const withUnknown = {
      ...observation,
      slots: observation.slots.map((slot) =>
        slot.slotNumber === 5
          ? {
              ...slot,
              board: {
                entityIndex: '555',
                name: 'H90XXXX',
                modelName: 'H90XXXX',
                descr: 'placa nova',
                isFru: true,
              },
            }
          : slot,
      ),
    };
    const result = preview({ observation: withUnknown });
    const slot5 = result.slots.find((slot) => slot.slotNumber === 5)!;
    expect(slot5.action).toBe('UNKNOWN');
    expect(slot5.board?.templateKey).toBeNull();
    expect(slot5.plannedPortCount).toBeNull();
    expect(result.unknownEntities).toHaveLength(1);
    expect(result.counts.boardsUnknown).toBe(1);
  });

  it('P: catálogo com dois candidatos idênticos → AMBIGUOUS', () => {
    const duplicated: PhysicalCatalogEntry = {
      ...x15,
      modules: [
        ...x15.modules,
        { ...x15.modules.find((module) => module.key === 'huawei-h907cghf')!, key: 'huawei-h907cghf-copy' },
      ],
    };
    const result = preview({ catalogEntry: duplicated });
    const slot1 = result.slots.find((slot) => slot.slotNumber === 1)!;
    expect(slot1.action).toBe('AMBIGUOUS');
    expect(slot1.board?.candidates).toEqual(['huawei-h907cghf', 'huawei-h907cghf-copy']);
    // as 3 CGHF observadas ficam ambíguas (nada é escolhido implicitamente)
    expect(result.counts.boardsUnknown).toBe(3);
    expect(result.counts.boardsMapped).toBe(5);
  });

  it('idempotência do preview: mesmas entradas → mesmo resultado', () => {
    expect(preview()).toEqual(preview());
  });
});
