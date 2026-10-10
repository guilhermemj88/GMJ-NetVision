import { renderToStaticMarkup } from 'react-dom/server';
import type {
  PhysicalCatalogEntry,
  PhysicalCatalogPort,
  PhysicalCatalogSlot,
  PhysicalConnectorKind,
  PhysicalPort,
  PhysicalPortFunction,
  PhysicalPortType,
  PhysicalVisualPlacement,
} from '@gmj/shared';
import { describe, expect, it } from 'vitest';
import {
  buildPanelLayout,
  findPanelOverlaps,
  panelGeometryBoxes,
} from './physical-panel-layout';
import { PhysicalRackCanvas } from './physical-rack-canvas';
import { slotRoleLabel } from './physical-catalog';
import { chassisRenderMode, modularChassisMap } from './modular-chassis-map';
import {
  PHYSICAL_TIMESTAMP,
  catalogEntry,
  physicalAsset,
  physicalModule,
  physicalPort,
  physicalRack,
  physicalSlot,
} from './physical-fixtures';
import {
  M2K_B_PORTS,
  M2K_B_SCENARIOS,
  m2kBAsset,
  m2kBCatalogEntry,
} from './ne40e-m2k-b-lab';
import type { PhysicalSelection } from './physical-types';

/**
 * Painel HÍBRIDO do NE40E-M2K-B (`apps/api/catalog/physical-catalog-v1.yaml`):
 * 24 jaulas fixas + gerência convivendo com 2 slots de sub-placa PIC.
 *
 * As coordenadas abaixo espelham o YAML e o objetivo do teste é garantir que o
 * motor de painel desenha as duas coisas sem sobreposição — inclusive na visão
 * técnica (bandas) e quando o inventário devolve os slots em outra ordem.
 */

interface GroupSpec {
  groupKey: string;
  portFunction: PhysicalPortFunction;
  connector: PhysicalConnectorKind;
  type: PhysicalPortType;
  from: number;
  count: number;
  prefixes: readonly string[];
  visual: PhysicalVisualPlacement;
}

const PANEL_WIDTH = 100;

const GROUPS: readonly GroupSpec[] = [
  {
    groupKey: 'qsfp28-100g',
    portFunction: 'UPLINK',
    connector: 'QSFP28',
    type: 'QSFP',
    from: 0,
    count: 1,
    prefixes: ['100GE0/3/', '100GE-'],
    visual: { row: 1, columns: 1, x: 2, y: 2.1, gapX: 0.6 },
  },
  {
    groupKey: 'qsfp28-40g',
    portFunction: 'UPLINK',
    connector: 'QSFP28',
    type: 'QSFP',
    from: 1,
    count: 3,
    prefixes: ['40GE0/3/', '40GE-'],
    visual: { row: 1, columns: 3, x: 8.4, y: 2.1, gapX: 0.6 },
  },
  {
    groupKey: 'sfpplus-10g',
    portFunction: 'SERVICE',
    connector: 'SFP_PLUS',
    type: 'SFP_PLUS',
    from: 4,
    count: 10,
    prefixes: ['GigabitEthernet0/3/', '10GE-'],
    visual: { row: 1, x: 25.2, y: 0.9, gapX: 0.6, pairing: 'EVEN_ODD' },
  },
  {
    groupKey: 'ge-1g',
    portFunction: 'SERVICE',
    connector: 'SFP',
    type: 'SFP',
    from: 14,
    count: 10,
    prefixes: ['GigabitEthernet0/3/', 'GE-'],
    visual: { row: 1, x: 46, y: 0.9, gapX: 0.6, pairing: 'EVEN_ODD' },
  },
  {
    groupKey: 'mgmt',
    portFunction: 'MGMT',
    connector: 'OTHER',
    type: 'OTHER',
    from: 0,
    count: 1,
    prefixes: ['GigabitEthernet0/0/0', 'MGMT'],
    visual: { row: 1, columns: 1, x: 66.8, y: 3.2 },
  },
];

const PIC_SLOTS: readonly PhysicalCatalogSlot[] = [
  {
    index: 1,
    label: 'pic 1',
    description: 'PIC 1',
    moduleKeys: [],
    slotRole: 'PIC',
    groupKey: 'pic',
    capacityNote: null,
    visual: { x: 72.4, y: 0.9, width: 25.6, height: 3.2 },
  },
  {
    index: 2,
    label: 'pic 2',
    description: 'PIC 2',
    moduleKeys: [],
    slotRole: 'PIC',
    groupKey: 'pic',
    capacityNote: null,
    visual: { x: 72.4, y: 4.5, width: 25.6, height: 3.2 },
  },
];

function catalogPorts(): PhysicalCatalogPort[] {
  const ports: PhysicalCatalogPort[] = [];
  for (const group of GROUPS) {
    for (let index = 0; index < group.count; index += 1) {
      const suffix = group.count === 1 && !group.prefixes[0]!.endsWith('/')
        ? ''
        : String(group.from + index);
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
}

const entry: PhysicalCatalogEntry = catalogEntry({
  catalogKey: 'huawei-ne40e-m2k-b',
  name: 'Huawei NE40E-M2K-B',
  manufacturer: 'Huawei',
  family: 'NE40E',
  model: 'NE40E-M2K-B',
  kind: 'NETWORK',
  layoutType: 'MODULAR',
  heightU: 2,
  category: 'ROUTER',
  panelLayout: { type: 'LOGICAL', width: PANEL_WIDTH, height: 8 },
  ports: catalogPorts(),
  slots: [...PIC_SLOTS],
});

const catalogPortsByName = catalogPorts();

function assetPorts(assetId = 'asset-m2k-b'): PhysicalPort[] {
  return catalogPortsByName.map((port) =>
    physicalPort({
      id: `${assetId}-${port.name}`,
      assetId,
      name: port.name,
      label: port.label,
      order: port.order,
      type: port.type,
      role: 'TEMPLATE',
    }),
  );
}

function hybridAsset(options: { installed?: readonly number[]; assetId?: string } = {}) {
  const assetId = options.assetId ?? 'asset-m2k-b';
  const installed = options.installed ?? [];
  const modules = installed.map((ordinal) =>
    physicalModule({
      id: `module-pic-${ordinal}`,
      assetId,
      slotId: `${assetId}-slot-${ordinal}`,
      slotIndex: ordinal,
      name: `PIC ${ordinal} (bancada)`,
      model: `PIC-BENCH-${ordinal}`,
      ports: [
        physicalPort({
          id: `${assetId}-pic${ordinal}-1`,
          assetId,
          name: `PIC${ordinal}/1`,
          moduleId: `module-pic-${ordinal}`,
          slotId: `${assetId}-slot-${ordinal}`,
          type: 'SFP_PLUS',
        }),
      ],
    }),
  );
  return physicalAsset({
    id: assetId,
    name: 'BHE-VTA-NE40-BRAS-01',
    startU: 10,
    heightU: 2,
    template: {
      id: `template-${entry.catalogKey}`,
      catalogKey: entry.catalogKey,
      name: entry.name,
      model: entry.model,
      manufacturer: entry.manufacturer,
      family: entry.family,
      category: 'ROUTER',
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
    },
    ports: assetPorts(assetId),
    modules,
    slots: PIC_SLOTS.map((slot) =>
      physicalSlot({
        id: `${assetId}-slot-${slot.index}`,
        assetId,
        index: slot.index,
        label: slot.label,
        module: modules.find((module) => module.slotIndex === slot.index) ?? null,
      }),
    ),
  });
}

const noop = () => undefined;

function renderCanvas(options: { installed?: readonly number[]; technical?: boolean } = {}) {
  const asset = hybridAsset({ installed: options.installed ?? [] });
  return renderToStaticMarkup(
    <PhysicalRackCanvas
      rack={physicalRack({ units: 12, assets: [asset] })}
      connections={[]}
      mode="all"
      selection={null as PhysicalSelection}
      path={null}
      visualMode={options.technical ? 'TECHNICAL' : 'REAL'}
      catalog={[entry]}
      onSelectAsset={noop}
      onSelectPort={noop}
      onSelectConnection={noop}
      onSelectLldp={noop}
      onNavigateToPort={noop}
      onClear={noop}
    />,
  );
}

function overlappingBoxes(
  layout: ReturnType<typeof buildPanelLayout>,
): Array<[string, string]> {
  const boxes = panelGeometryBoxes(layout);
  const found: Array<[string, string]> = [];
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left]!;
      const b = boxes[right]!;
      const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (width > 0.2 && height > 0.2) found.push([a.id, b.id]);
    }
  }
  return found;
}

describe('NE40E-M2K-B · painel híbrido (jaulas fixas + 2 slots PIC)', () => {
  it('desenha 25 jaulas fixas e os 2 slots PIC a partir do catálogo', () => {
    const layout = buildPanelLayout({
      ports: assetPorts(),
      slots: hybridAsset().slots,
      modules: [],
      entry,
    });
    expect(layout.source).toBe('catalog');
    expect(layout.connectors).toHaveLength(25);
    expect(layout.slots).toHaveLength(2);
    expect(layout.width).toBe(PANEL_WIDTH);
    expect(layout.slots.map((slot) => slot.slotId)).toEqual([
      'asset-m2k-b-slot-1',
      'asset-m2k-b-slot-2',
    ]);
  });

  it('mantém os dois slots em caixas distintas e dentro da largura do painel', () => {
    const layout = buildPanelLayout({
      ports: assetPorts(),
      slots: hybridAsset().slots,
      modules: [],
      entry,
    });
    const [pic1, pic2] = layout.slots;
    expect(pic1).toMatchObject({ x: 72.4, y: 0.9, width: 25.6, height: 3.2 });
    expect(pic2).toMatchObject({ x: 72.4, y: 4.5, width: 25.6, height: 3.2 });
    for (const slot of layout.slots) {
      expect(slot.x + slot.width).toBeLessThanOrEqual(PANEL_WIDTH);
    }
  });

  it('nenhuma jaula invade a área dos slots (nem entre si)', () => {
    const layout = buildPanelLayout({
      ports: assetPorts(),
      slots: hybridAsset().slots,
      modules: [],
      entry,
    });
    // a ferramenta do painel só compara conectores; aqui as caixas dos slots
    // entram na checagem porque é exatamente aí que o híbrido pode colidir
    expect(findPanelOverlaps(layout).pairs).toBe(0);
    expect(overlappingBoxes(layout)).toEqual([]);
    const slotLeft = Math.min(...layout.slots.map((slot) => slot.x));
    expect(Math.max(...layout.connectors.map((item) => item.x + item.shape.width))).toBeLessThan(
      slotLeft,
    );
  });

  it('resolve a geometria do slot pelo ordinal, não pela ordem do inventário', () => {
    const reversed = [...hybridAsset().slots].reverse();
    const layout = buildPanelLayout({
      ports: assetPorts(),
      slots: reversed,
      modules: [],
      entry,
    });
    const byId = new Map(layout.slots.map((slot) => [slot.slotId, slot]));
    expect(byId.get('asset-m2k-b-slot-1')).toMatchObject({ y: 0.9 });
    expect(byId.get('asset-m2k-b-slot-2')).toMatchObject({ y: 4.5 });
  });

  it('continua sem sobreposição na visão técnica (painel em bandas)', () => {
    const layout = buildPanelLayout({
      ports: assetPorts(),
      slots: hybridAsset().slots,
      modules: [],
      entry,
      bandGapY: 1.6,
      bandTopY: 1.2,
    });
    expect(layout.connectors).toHaveLength(25);
    expect(layout.slots).toHaveLength(2);
    expect(overlappingBoxes(layout)).toEqual([]);
  });

  it('não usa o renderer modular: o M2K-B vai para PANEL_LAYOUT', () => {
    expect(modularChassisMap('huawei-ne40e-m2k-b')).toBeNull();
    expect(chassisRenderMode(modularChassisMap('huawei-ne40e-m2k-b'))).toBe('PANEL_LAYOUT');
    // regressão: o chassi modular da MA5800 continua com mapa próprio
    expect(modularChassisMap('huawei-ma5800-x15')).not.toBeNull();
    expect(chassisRenderMode(modularChassisMap('huawei-ma5800-x15'))).not.toBe('PANEL_LAYOUT');
  });

  it('rotula o papel PIC em vez de cair no rótulo genérico', () => {
    expect(slotRoleLabel('PIC')).toBe('PIC');
    expect(slotRoleLabel('SERVICE_OR_UPLINK')).toBe('Serviço/Uplink');
  });
});

describe('NE40E-M2K-B · bancada do rack-lab', () => {
  it('espelha o catálogo: 25 jaulas fixas, 2 slots PIC e a mesma geometria', () => {
    const labEntry = m2kBCatalogEntry();
    expect(labEntry.catalogKey).toBe('huawei-ne40e-m2k-b');
    expect(labEntry.model).toBe('NE40E-M2K-B');
    expect(labEntry.heightU).toBe(2);
    expect(labEntry.layoutType).toBe('MODULAR');
    expect(labEntry.ports.map((port) => port.name)).toEqual(
      catalogPortsByName.map((port) => port.name),
    );
    expect(labEntry.ports.map((port) => port.label)).toEqual(
      catalogPortsByName.map((port) => port.label),
    );
    expect(labEntry.slots.map((slot) => slot.visual)).toEqual(
      PIC_SLOTS.map((slot) => slot.visual),
    );
    expect(labEntry.slots.map((slot) => slot.slotRole)).toEqual(['PIC', 'PIC']);
  });

  it('monta o asset com as jaulas fixas e os slots vazios por padrão', () => {
    const asset = m2kBAsset([]);
    expect(asset.template?.catalogKey).toBe('huawei-ne40e-m2k-b');
    expect(asset.ports).toHaveLength(25);
    expect(asset.slots.map((slot) => slot.index)).toEqual([1, 2]);
    expect(asset.slots.every((slot) => slot.module === null)).toBe(true);
    expect(asset.modules).toEqual([]);
    // os ids das portas seguem o asset da bancada (nenhum id do catálogo)
    expect(asset.ports[0]!.id).toBe('lab-ne40e-m2k-b-100GE0/3/0');
  });

  it('instala as PICs de bancada por cenário e liga cada módulo ao seu slot', () => {
    const both = m2kBAsset([1, 2]);
    expect(both.modules.map((module) => module.slotIndex)).toEqual([1, 2]);
    expect(both.modules.map((module) => module.ports.length)).toEqual([10, 4]);
    expect(both.slots.map((slot) => slot.module?.slotIndex ?? null)).toEqual([1, 2]);

    const onlySecond = m2kBAsset([2]);
    expect(onlySecond.slots.map((slot) => slot.module?.slotIndex ?? null)).toEqual([null, 2]);
  });

  it('declara os 4 cenários do plano (vazio, PIC 1, PIC 2 e as duas)', () => {
    expect(M2K_B_SCENARIOS.map((scenario) => scenario.installed)).toEqual([
      [],
      [1],
      [2],
      [1, 2],
    ]);
    expect(M2K_B_PORTS).toHaveLength(25);
  });
});

describe('NE40E-M2K-B · canvas', () => {
  it('renderiza as jaulas fixas e os 2 slots vazios', () => {
    const html = renderCanvas();
    expect(html.match(/data-port-id="/g)).toHaveLength(25);
    expect(html.match(/class="physical-slot /g)).toHaveLength(2);
    expect(html).toContain('pic 1 · vazio');
    expect(html).toContain('pic 2 · vazio');
    expect(html).toContain('GigabitEthernet0/3/23');
    expect(html).not.toContain('physical-slot__panel');
  });

  it('mostra a placa instalada no slot 1 e o slot 2 ainda vazio', () => {
    const html = renderCanvas({ installed: [1] });
    expect(html.match(/class="physical-slot /g)).toHaveLength(2);
    expect(html).toContain('physical-slot__panel');
    expect(html).toContain('PIC-BENCH-1');
    expect(html).toContain('pic 2 · vazio');
    // as portas do módulo entram no painel; as 25 jaulas fixas continuam
    expect(html.match(/data-port-id="/g)).toHaveLength(26);
  });

  it('renderiza na visão técnica sem perder slots nem jaulas', () => {
    const html = renderCanvas({ installed: [1, 2], technical: true });
    expect(html).toContain('data-visual="TECHNICAL"');
    expect(html.match(/class="physical-slot /g)).toHaveLength(2);
    expect(html).toContain('physical-slot__panel');
    expect(html.match(/data-port-id="/g)).toHaveLength(27);
  });
});
