import { describe, expect, it } from 'vitest';
import { emptyEntityMibRow, type EntityMibRow } from './entity-mib';
import { buildEntityTree } from './entity-tree';
import { classifyPhysicalEntity } from './ma5800-entity-classification';
import { resolveMa5800SlotIdentity, resolveSlotIdentity } from './ma5800-slot-identity';
import {
  MA5800_DISCOVERY_PROFILE,
  NE40E_M2K_B_DISCOVERY_PROFILE,
  resolveDiscoveryProfile,
} from './discovery-profile';
import { observeHardware } from './hardware-preview';
import { NE40E_M2K_B_ENTITY_ROWS } from './ne40e-m2k-b-entity.fixture';
import { MA5800_X15_ENTITY_ROWS } from './ma5800-x15-entity.fixture';

/**
 * Perfil NE40E-M2K-B sobre a captura ENTITY-MIB REAL (`BHE-VTA-NE40-BRAS-01`,
 * 2026-10-10). O que precisa ficar provado:
 *
 * - o conjunto integrado (IPU + bateria de portas, `isFru=2`) NÃO é módulo;
 * - `PIC/CARD slot` são os únicos containers instaláveis;
 * - a bateria integrada publica 27 portas e nenhuma delas vira módulo;
 * - nada disso altera a leitura da MA5800 (perfil por família).
 */

const ne40eTree = buildEntityTree(NE40E_M2K_B_ENTITY_ROWS);

function node(index: string) {
  const found = ne40eTree.byIndex.get(index);
  if (!found) throw new Error(`entidade ${index} ausente na fixture`);
  return found;
}

function classify(index: string) {
  const child = node(index);
  const parent = ne40eTree.byIndex.get(child.parentIndex) ?? null;
  return classifyPhysicalEntity(child, parent, NE40E_M2K_B_DISCOVERY_PROFILE);
}

describe('perfil de descoberta por família', () => {
  it('resolve o perfil pelo catalogKey e devolve null para família sem perfil', () => {
    expect(resolveDiscoveryProfile('huawei-ne40e-m2k-b')?.key).toBe('huawei-ne40e-m2k-b');
    expect(resolveDiscoveryProfile('huawei-ma5800-x15')?.key).toBe('huawei-ma5800');
    expect(resolveDiscoveryProfile('juniper-mx80')).toBeNull();
    expect(resolveDiscoveryProfile(null)).toBeNull();
  });

  it('cada perfil só reconhece os containers da própria família', () => {
    // NE40E sob o perfil MA5800: nenhum slot (containers têm outro nome)
    const asMa5800 = observeHardware(ne40eTree, MA5800_DISCOVERY_PROFILE);
    expect(asMa5800.slots).toEqual([]);
    // MA5800 sob o perfil NE40E: idem
    const x15 = buildEntityTree(MA5800_X15_ENTITY_ROWS);
    const asNe40e = observeHardware(x15, NE40E_M2K_B_DISCOVERY_PROFILE);
    expect(asNe40e.slots).toEqual([]);
  });

  it('a regra da MA5800 (parentRelPos-1) continua intacta no perfil dela', () => {
    const x15 = buildEntityTree(MA5800_X15_ENTITY_ROWS);
    // SLOT-300 com relPos=2 → slot 1 (captura real da X15)
    const container = [...x15.byIndex.values()].find(
      (node) => node.row.name === 'SLOT-300' && node.parentRelPos === 2,
    )!;
    const parent = x15.byIndex.get(container.parentIndex) ?? null;
    expect(resolveMa5800SlotIdentity(container, parent)).toMatchObject({
      observedSlotNumber: 1,
      rule: 'parentRelPos-1',
    });
    expect(resolveSlotIdentity(container, parent, NE40E_M2K_B_DISCOVERY_PROFILE)).toBeNull();
  });
});

describe('NE40E-M2K-B — classificação da captura real', () => {
  it('detecta o chassi NE40E-M2K-B e conta 27 entidades de porta', () => {
    const observed = observeHardware(ne40eTree, NE40E_M2K_B_DISCOVERY_PROFILE);
    expect(observed.chassis).toMatchObject({ name: 'NE40E-M2K-B frame' });
    expect(observed.entities).toBe(41);
    expect(observed.ports).toBe(27);
    expect(observed.warnings).toEqual([]);
  });

  it('não publica nenhum slot instalável nesta unidade (sem PIC)', () => {
    const observed = observeHardware(ne40eTree, NE40E_M2K_B_DISCOVERY_PROFILE);
    expect(observed.slots).toEqual([]);
  });

  it('conjunto integrado (IPU + bateria de portas) NÃO vira módulo', () => {
    // container do IPU é estrutural
    expect(NE40E_M2K_B_DISCOVERY_PROFILE.containerKind(node('16973824'))).toBeNull();
    expect(classify('16973824').kind).not.toBe('SLOT');
    // a placa do IPU (isFru=2) e a bateria integrada (isFru=2) são estrutura
    expect(classify('16973825')).toMatchObject({ kind: 'OTHER', installableBoard: false });
    expect(classify('16973826')).toMatchObject({ kind: 'OTHER', installableBoard: false });
    expect(classify('16973825').reason).toContain('isFru=2');
  });

  it('CFCARD (FRU interno) continua estrutural porque o container não é slot', () => {
    expect(NE40E_M2K_B_DISCOVERY_PROFILE.containerKind(node('16974080'))).toBeNull();
    // a placa é FRU (isFru=1) mas vive num container que não recebe módulo
    expect(classify('16978176')).toMatchObject({ kind: 'OTHER', installableBoard: false });
  });

  it('POWER/FAN/CLK são estruturais (nunca módulo), mesmo sendo FRU', () => {
    expect(classify('17039361')).toMatchObject({ kind: 'POWER' }); // POWER 4 (CR51PSUF2)
    expect(classify('17104897')).toMatchObject({ kind: 'POWER' }); // POWER 5
    expect(classify('17170433')).toMatchObject({ kind: 'FAN' }); // FAN 6 (CR5M0M2HBX70)
    expect(classify('17235969')).toMatchObject({ kind: 'OTHER', installableBoard: false }); // CLK 7
  });
});

describe('NE40E-M2K-B — containers PIC (cenário sintético, mesma estrutura)', () => {
  function picRow(index: string, partial: Partial<EntityMibRow>): EntityMibRow {
    return { ...emptyEntityMibRow(index), ...partial };
  }

  const withPics: EntityMibRow[] = [
    ...NE40E_M2K_B_ENTITY_ROWS,
    // PIC slot 1 ocupado por placa FRU
    picRow('90000001', {
      descr: 'PIC slot 1',
      containedIn: '16777216',
      physicalClass: '5',
      parentRelPos: '10',
      name: 'PIC slot 1',
      isFru: '2',
    }),
    picRow('90000002', {
      descr: '2-Port 100GBase-QSFP28 Physical Interface Card',
      containedIn: '90000001',
      physicalClass: '9',
      parentRelPos: '1',
      name: 'CR5D00E2NCB0',
      modelName: 'CR5D00E2NCB0',
      isFru: '1',
    }),
    picRow('90000003', {
      containedIn: '90000002',
      physicalClass: '10',
      parentRelPos: '1',
      name: '100GE1/0/1',
      isFru: '2',
    }),
    // PIC slot 2 vazio (nada publicado) e uma placa integrada (isFru=2) no slot 3
    picRow('90000004', {
      descr: 'PIC slot 3',
      containedIn: '16777216',
      physicalClass: '5',
      parentRelPos: '12',
      name: 'PIC slot 3',
      isFru: '2',
    }),
    picRow('90000005', {
      descr: 'Integrated fixed assembly',
      containedIn: '90000004',
      physicalClass: '9',
      parentRelPos: '1',
      name: 'INTEGRATED-3',
      modelName: 'INTEGRATED-3',
      isFru: '2',
    }),
  ];

  const tree = buildEntityTree(withPics);
  const observed = observeHardware(tree, NE40E_M2K_B_DISCOVERY_PROFILE);

  it('PIC slot N vira slot instalável numerado pelo nome do container', () => {
    const slot1 = observed.slots.find((slot) => slot.slotNumber === 1)!;
    expect(slot1).toBeDefined();
    expect(slot1.role).toBe('PIC');
    expect(slot1.board).toMatchObject({ name: 'CR5D00E2NCB0', modelName: 'CR5D00E2NCB0', isFru: true });
    const identity = resolveSlotIdentity(tree.byIndex.get('90000001')!, node('16777216'), NE40E_M2K_B_DISCOVERY_PROFILE);
    expect(identity).toMatchObject({ observedSlotNumber: 1, rule: 'nome-do-container' });
    expect(identity!.evidence[0]!.detail).toContain('PIC slot 1');
  });

  it('PIC vazio simplesmente não é publicado (o catálogo é quem declara o slot)', () => {
    expect(observed.slots.find((slot) => slot.slotNumber === 2)).toBeUndefined();
  });

  it('placa integrada (isFru=2) dentro de PIC não é módulo', () => {
    const slot3 = observed.slots.find((slot) => slot.slotNumber === 3)!;
    expect(slot3).toBeDefined();
    expect(slot3.board).toBeNull();
    const child = tree.byIndex.get('90000005')!;
    const parent = tree.byIndex.get('90000004')!;
    expect(classifyPhysicalEntity(child, parent, NE40E_M2K_B_DISCOVERY_PROFILE)).toMatchObject({
      kind: 'OTHER',
      installableBoard: false,
    });
  });

  it('porta da PIC é contada e continua ligada ao board observado', () => {
    expect(observed.ports).toBe(28); // 27 da bateria integrada + 1 da PIC
  });
});
