import type {
  PhysicalCatalogPort,
  PhysicalConnectorKind,
  PhysicalEquipmentTemplate,
  PhysicalPortFunction,
  PhysicalPortType,
  PhysicalVisualPlacement,
} from '@gmj/shared';
import {
  PHYSICAL_TIMESTAMP,
  catalogEntry,
  physicalAsset,
  physicalModule,
  physicalPort,
  physicalSlot,
} from './physical-fixtures';

/**
 * Bancada do **NE40E-M2K-B — painel HÍBRIDO**: 24 jaulas fixas + gerência
 * convivendo com 2 slots de sub-placa (PIC).
 *
 * Este módulo é da bancada (como `slot-lab.ts`), não do inventário: as
 * coordenadas `visual` são as MESMAS de
 * `apps/api/catalog/physical-catalog-v1.yaml` e as PICs são **fixtures** — o
 * catálogo ainda não tem template oficial de PIC, então nada aqui é aplicado
 * em nenhum equipamento real (estado só de tela).
 */

export const M2K_B_CATALOG_KEY = 'huawei-ne40e-m2k-b';
export const M2K_B_ASSET_ID = 'lab-ne40e-m2k-b';

interface HybridGroupSpec {
  groupKey: string;
  count: number;
  /** primeiro número físico do grupo (0 nas QSFP28, 4 e 14 nas SFP). */
  from: number;
  /** [nome da interface CLI, prefixo do rótulo do painel] */
  prefixes: readonly [string, string];
  connector: PhysicalConnectorKind;
  type: PhysicalPortType;
  portFunction: PhysicalPortFunction;
  visual: PhysicalVisualPlacement;
}

const M2K_B_GROUPS: readonly HybridGroupSpec[] = [
  {
    groupKey: 'qsfp28-100g',
    count: 1,
    from: 0,
    prefixes: ['100GE0/3/', '100GE-'],
    connector: 'QSFP28',
    type: 'QSFP',
    portFunction: 'UPLINK',
    visual: { row: 1, columns: 1, x: 2, y: 2.1, gapX: 0.6 },
  },
  {
    groupKey: 'qsfp28-40g',
    count: 3,
    from: 1,
    prefixes: ['40GE0/3/', '40GE-'],
    connector: 'QSFP28',
    type: 'QSFP',
    portFunction: 'UPLINK',
    visual: { row: 1, columns: 3, x: 8.4, y: 2.1, gapX: 0.6 },
  },
  {
    groupKey: 'sfpplus-10g',
    count: 10,
    from: 4,
    prefixes: ['GigabitEthernet0/3/', '10GE-'],
    connector: 'SFP_PLUS',
    type: 'SFP_PLUS',
    portFunction: 'SERVICE',
    visual: { row: 1, x: 25.2, y: 0.9, gapX: 0.6, pairing: 'EVEN_ODD' },
  },
  {
    groupKey: 'ge-1g',
    count: 10,
    from: 14,
    prefixes: ['GigabitEthernet0/3/', 'GE-'],
    connector: 'SFP',
    type: 'SFP',
    portFunction: 'SERVICE',
    visual: { row: 1, x: 46, y: 0.9, gapX: 0.6, pairing: 'EVEN_ODD' },
  },
  {
    groupKey: 'mgmt',
    count: 1,
    from: 0,
    prefixes: ['GigabitEthernet0/0/0', 'MGMT'],
    connector: 'OTHER',
    type: 'OTHER',
    portFunction: 'MGMT',
    visual: { row: 1, columns: 1, x: 66.8, y: 3.2 },
  },
];

/** Os 2 slots PIC do catálogo (mesmos ordinais e mesma geometria). */
export const M2K_B_SLOTS = [
  { index: 1, label: 'pic 1', visual: { x: 72.4, y: 0.9, width: 25.6, height: 3.2 } },
  { index: 2, label: 'pic 2', visual: { x: 72.4, y: 4.5, width: 25.6, height: 3.2 } },
] as const;

/**
 * PICs de bancada: **fixtures**. Nenhum template oficial de PIC existe no
 * catálogo, então os módulos abaixo servem só para provar que o desenho
 * comporta placa instalada + slot vazio no mesmo painel híbrido.
 */
const M2K_B_PIC_BENCH: readonly { ordinal: number; model: string; ports: number }[] = [
  { ordinal: 1, model: 'PIC 10×10GE (bancada)', ports: 10 },
  { ordinal: 2, model: 'PIC 4×100GE (bancada)', ports: 4 },
];

/** Portas fixas do painel, na ordem física 0-23 + gerência. */
export const M2K_B_PORTS: readonly PhysicalCatalogPort[] = (() => {
  const ports: PhysicalCatalogPort[] = [];
  for (const group of M2K_B_GROUPS) {
    for (let index = 0; index < group.count; index += 1) {
      const literal = group.count === 1 && !group.prefixes[0].endsWith('/');
      const suffix = literal ? '' : String(group.from + index);
      ports.push({
        name: `${group.prefixes[0]}${suffix}`,
        label: `${group.prefixes[1]}${suffix}`,
        order: ports.length + 1,
        side: 'DEVICE',
        type: group.type,
        connector: group.connector,
        portFunction: group.portFunction,
        groupKey: group.groupKey,
        panelNumber: group.from + index,
        visual: group.visual,
      });
    }
  }
  return ports;
})();

/** Entrada de catálogo da bancada (mesma geometria do YAML, painel LOGICAL). */
export function m2kBCatalogEntry() {
  return catalogEntry({
    catalogKey: M2K_B_CATALOG_KEY,
    name: 'Huawei NE40E-M2K-B',
    category: 'ROUTER',
    manufacturer: 'Huawei',
    family: 'NE40E',
    model: 'NE40E-M2K-B',
    kind: 'NETWORK',
    layoutType: 'MODULAR',
    heightU: 2,
    panelLayout: { type: 'LOGICAL', width: 100, height: 8 },
    ports: [...M2K_B_PORTS],
    slots: M2K_B_SLOTS.map((slot) => ({
      index: slot.index,
      label: slot.label,
      description: `PIC ${slot.index}`,
      moduleKeys: [],
      slotRole: 'PIC',
      groupKey: 'pic',
      capacityNote: null,
      visual: slot.visual,
    })),
  });
}

function m2kBTemplate(): PhysicalEquipmentTemplate {
  return {
    id: `template-${M2K_B_CATALOG_KEY}`,
    catalogKey: M2K_B_CATALOG_KEY,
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
    slots: [],
    modules: [],
    createdAt: PHYSICAL_TIMESTAMP,
    updatedAt: PHYSICAL_TIMESTAMP,
  };
}

/** Asset da bancada: jaulas fixas sempre + as PICs do cenário escolhido. */
export function m2kBAsset(installed: readonly number[]) {
  const assetId = M2K_B_ASSET_ID;
  const modules = M2K_B_PIC_BENCH.filter((pic) => installed.includes(pic.ordinal)).map((pic) =>
    physicalModule({
      id: `lab-pic-${pic.ordinal}`,
      assetId,
      slotId: `${assetId}-slot-${pic.ordinal}`,
      slotIndex: pic.ordinal,
      name: pic.model,
      model: pic.model,
      ports: Array.from({ length: pic.ports }, (_value, index) =>
        physicalPort({
          id: `lab-pic-${pic.ordinal}-${index + 1}`,
          assetId,
          slotId: `${assetId}-slot-${pic.ordinal}`,
          moduleId: `lab-pic-${pic.ordinal}`,
          name: `${pic.ordinal}/PON-${index + 1}`,
          label: `${pic.ordinal}/PON-${index + 1}`,
          order: index + 1,
          side: 'DEVICE',
          type: 'SFP_PLUS',
        }),
      ),
    }),
  );
  return physicalAsset({
    id: assetId,
    name: 'BHE-VTA-NE40-BRAS-01 (bancada)',
    kind: 'NETWORK',
    startU: 1,
    heightU: 2,
    description: `NE40E-M2K-B híbrido — 25 jaulas fixas + 2 slots PIC (${installed.length} instalada(s))`,
    templateId: `template-${M2K_B_CATALOG_KEY}`,
    template: m2kBTemplate(),
    ports: M2K_B_PORTS.map((port) =>
      physicalPort({
        id: `${assetId}-${port.name}`,
        assetId,
        name: port.name,
        label: port.label,
        order: port.order,
        side: 'DEVICE',
        type: port.type,
      }),
    ),
    modules,
    slots: M2K_B_SLOTS.map((slot) =>
      physicalSlot({
        id: `${assetId}-slot-${slot.index}`,
        assetId,
        index: slot.index,
        label: `Slot ${slot.index} · PIC`,
        module: modules.find((module) => module.slotIndex === slot.index) ?? null,
      }),
    ),
  });
}

/** Cenários do plano: nenhuma PIC, cada uma sozinha e as duas juntas. */
export const M2K_B_SCENARIOS: readonly {
  key: string;
  label: string;
  installed: readonly number[];
}[] = [
  { key: 'empty', label: '2 slots vazios', installed: [] },
  { key: 'pic1', label: 'PIC só no slot 1', installed: [1] },
  { key: 'pic2', label: 'PIC só no slot 2', installed: [2] },
  { key: 'both', label: 'duas PICs instaladas', installed: [1, 2] },
];
