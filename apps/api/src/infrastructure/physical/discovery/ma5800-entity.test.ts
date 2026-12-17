import { describe, expect, it } from 'vitest';
import { emptyEntityMibRow, type EntityMibRow } from './entity-mib';
import { buildEntityTree } from './entity-tree';
import { classifyPhysicalEntity } from './ma5800-entity-classification';
import { resolveMa5800SlotIdentity } from './ma5800-slot-identity';
import { observeHardware } from './hardware-preview';
import { MA5800_X15_ENTITY_ROWS } from './ma5800-x15-entity.fixture';

/** Esperado real da OLT (slots vazios = null). */
const EXPECTED_BOARDS: Record<number, string | null> = {
  0: null,
  1: 'H907CGHF',
  2: 'H907CGHF',
  3: 'H907CGHF',
  4: 'H906CGHF',
  5: null,
  6: null,
  7: null,
  8: 'H907MPLB',
  9: 'H907MPLB',
  10: null,
  11: null,
  12: null,
  13: null,
  14: null,
  15: null,
  16: null,
  17: null,
  18: 'H903PILA',
  19: 'H903PILA',
};

describe('MA5800-X15 · classificação ENTITY (captura real sanitizada)', () => {
  const tree = buildEntityTree(MA5800_X15_ENTITY_ROWS);

  it('E/F/G/H/I/J: histograma real de kinds da captura', () => {
    const histogram: Record<string, number> = {};
    for (const node of tree.byIndex.values()) {
      const parent = tree.byIndex.get(node.parentIndex) ?? null;
      const kind = classifyPhysicalEntity(node, parent).kind;
      histogram[kind] = (histogram[kind] ?? 0) + 1;
    }
    expect(histogram).toEqual({
      CHASSIS: 1,
      RACK: 1,
      SLOT: 20,
      SUB_SLOT: 2,
      BOARD: 8,
      FAN: 1,
      PORT: 49,
    });
  });

  it('slots 0..19 resolvidos por parentRelPos-1, com evidência explícita', () => {
    const observed = observeHardware(tree);
    expect(observed.slots.map((slot) => slot.slotNumber)).toEqual(
      Array.from({ length: 20 }, (_value, index) => index),
    );
    const bySlot = new Map(observed.slots.map((slot) => [slot.slotNumber, slot]));
    for (const [slotNumber, model] of Object.entries(EXPECTED_BOARDS)) {
      expect(bySlot.get(Number(slotNumber))!.board?.name ?? null).toBe(model);
    }
    expect(bySlot.get(1)!.evidence.some((line) => line.includes('parentRelPos-1'))).toBe(true);
    expect(bySlot.get(1)!.evidence.some((line) => line.includes('entPhysicalClass=module(9)'))).toBe(
      true,
    );
    expect(bySlot.get(0)!.board).toBeNull();
  });

  it('boards publicadas são FRU; o fan tray (module fora do chassi) não é instável', () => {
    const observed = observeHardware(tree);
    expect(observed.slots.filter((slot) => slot.board).every((slot) => slot.board!.isFru === true)).toBe(
      true,
    );
    const fan = tree.byIndex.get('36')!;
    const classification = classifyPhysicalEntity(fan, null);
    expect(classification.kind).toBe('FAN');
    expect(classification.installableBoard).toBe(false);
  });

  it('chassi, rack e sub-slots ficam estruturais (nunca ocupam slot de serviço)', () => {
    const observed = observeHardware(tree);
    expect(observed.chassis).toMatchObject({
      entityIndex: '26512200',
      name: 'H901BPIB',
      model: 'FRAME-300',
    });
    expect(observed.structuralEntities.map((entity) => entity.kind).sort()).toEqual([
      'FAN',
      'RACK',
      'SUB_SLOT',
      'SUB_SLOT',
    ]);
    expect(observed.entities).toBe(82);
    expect(observed.ports).toBe(49);
  });

  it('classes sintéticas: powerSupply/fan/port/board-fora-de-slot', () => {
    const classifyRow = (index: string, partial: Partial<EntityMibRow>) => {
      const single = buildEntityTree([{ ...emptyEntityMibRow(index), ...partial }]);
      return classifyPhysicalEntity(single.byIndex.get(index)!, null);
    };
    expect(classifyRow('900', { physicalClass: '6' })).toMatchObject({
      kind: 'POWER',
      installableBoard: false,
    });
    expect(classifyRow('901', { physicalClass: '7' })).toMatchObject({ kind: 'FAN' });
    expect(classifyRow('902', { physicalClass: '10' })).toMatchObject({
      kind: 'PORT',
      installableBoard: false,
    });
    expect(
      classifyRow('903', { physicalClass: '9', name: 'H99TESTE', descr: 'plug-in card' }),
    ).toMatchObject({ kind: 'OTHER', installableBoard: false });
  });

  it('container SLOT sem parentRelPos não resolve slot (diagnóstico, sem adivinhar)', () => {
    const single = buildEntityTree([
      { ...emptyEntityMibRow('77'), physicalClass: '5', name: 'SLOT-300' },
    ]);
    expect(resolveMa5800SlotIdentity(single.byIndex.get('77')!, null)).toBeNull();
  });
});
