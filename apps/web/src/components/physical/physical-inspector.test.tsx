/* @vitest-environment jsdom */

import { act, createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  CreatePhysicalModuleInput,
  PhysicalAsset,
  PhysicalCatalogEntry,
  PhysicalConnection,
  PhysicalHardwareDiscoveryPreview,
  PhysicalLldpSuggestion,
  PhysicalModule,
  PhysicalPath,
  PhysicalPort,
  PhysicalSlot,
  UpdatePhysicalConnectionInput,
} from '@gmj/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhysicalInspector } from './physical-inspector';
import type { PhysicalSelection } from './physical-types';
import {
  catalogEntry,
  physicalAsset,
  physicalConnection,
  physicalInventory,
  physicalModule,
  physicalPort,
  physicalSlot,
  physicalTemplate,
} from './physical-fixtures';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const template = physicalTemplate({
  slots: [{ id: 'tslot-1', index: 1, label: 'Slot 1', description: '', moduleKeys: ['generic-lpu-4x-sfp'] }],
  modules: [
    {
      id: 'tmodule-1',
      catalogKey: 'generic-lpu-4x-sfp',
      name: 'Placa 4x SFP+',
      model: 'LPU-4SFP',
      description: '',
      slotsRequired: 1,
      ports: [],
    },
  ],
});

function suggestion(partial: Partial<PhysicalLldpSuggestion> = {}): PhysicalLldpSuggestion {
  return {
    adjacencyId: 'lldp-1',
    confidence: 'CONFIRMED',
    state: 'READY',
    local: {
      assetId: 'asset-olt',
      assetName: 'OLT-01',
      portId: 'port-gpon-1',
      portName: 'GPON0/1/0',
      rackName: 'Rack 01',
      siteName: 'POP Centro',
    },
    remote: {
      assetId: 'asset-sw',
      assetName: 'SW-01',
      portId: 'port-ge1',
      portName: 'GE1',
      rackName: 'Rack 01',
      siteName: 'POP Centro',
    },
    localPortName: 'GPON0/1/0',
    remoteHostname: 'SW-CORE',
    remotePortName: 'GE1/0/1',
    observedAt: '2026-09-21T11:00:00.000Z',
    reason: 'Ambos os lados mapeados',
    ...partial,
  };
}

const assetWithSlots = physicalAsset({
  id: 'asset-olt',
  name: 'OLT-01',
  kind: 'OLT',
  heightU: 6,
  startU: 5,
  templateId: 'template-1',
  template,
  ports: [
    physicalPort({ id: 'port-gpon-1', assetId: 'asset-olt', name: 'GPON0/1/0', state: 'LLDP_DETECTED', lldp: {
      adjacencyId: 'lldp-1', remoteHostname: 'SW-CORE', remotePortName: 'GE1/0/1', confidence: 'CONFIRMED',
      resolved: true, ambiguous: false, source: 'LLDP', observedAt: '2026-09-21T11:00:00.000Z',
    } }),
  ],
  slots: [
    physicalSlot({ id: 'slot-1', assetId: 'asset-olt', index: 1, ports: [] }),
    physicalSlot({
      id: 'slot-2',
      assetId: 'asset-olt',
      index: 2,
      module: physicalModule({
        id: 'module-9',
        assetId: 'asset-olt',
        slotId: 'slot-2',
        name: 'Placa GPON 8 portas',
        model: 'H802GPBD',
        ports: [physicalPort({ id: 'port-gpon-9', assetId: 'asset-olt', slotId: 'slot-2', moduleId: 'module-9', name: 'GPON0/2/0', state: 'CONNECTED' })],
      }),
    }),
  ],
});

interface Rendered {
  container: HTMLDivElement;
  root: Root;
  installs: CreatePhysicalModuleInput[];
  removals: string[];
  confirmations: string[];
  reconciliations: string[];
  deletions: string[];
  discoveries: string[];
  connectionUpdates: UpdatePhysicalConnectionInput[];
}

let rendered: Rendered | null = null;
let queryClient: QueryClient | null = null;

function render(
  suggestions: PhysicalLldpSuggestion[],
  selection: PhysicalSelection = { kind: 'asset', id: 'asset-olt' },
  asset: typeof assetWithSlots = assetWithSlots,
  extra: {
    connections?: PhysicalConnection[];
    catalog?: PhysicalCatalogEntry[];
    assets?: PhysicalAsset[];
    path?: PhysicalPath | null;
    focusedSlotId?: string | null;
    hardwarePreview?: PhysicalHardwareDiscoveryPreview | null;
  } = {},
): Rendered {
  const inventory = physicalInventory({
    sites: [
      {
        id: 'site-1',
        name: 'POP Centro',
        code: 'CTO',
        description: '',
        racks: [
          {
            id: 'rack-1',
            siteId: 'site-1',
            name: 'Rack 01',
            units: 42,
            description: '',
            assets: extra.assets ?? [asset],
            createdAt: '2026-09-21T12:00:00.000Z',
            updatedAt: '2026-09-21T12:00:00.000Z',
          },
        ],
        createdAt: '2026-09-21T12:00:00.000Z',
        updatedAt: '2026-09-21T12:00:00.000Z',
      },
    ],
    templates: [template],
    connections: extra.connections ?? [],
    lldpSuggestions: suggestions,
    lldpObservedAt: '2026-09-21T11:00:00.000Z',
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const installs: CreatePhysicalModuleInput[] = [];
  const removals: string[] = [];
  const confirmations: string[] = [];
  const reconciliations: string[] = [];
  const deletions: string[] = [];
  const discoveries: string[] = [];
  const connectionUpdates: UpdatePhysicalConnectionInput[] = [];
  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient as QueryClient },
        createElement(PhysicalInspector, {
          inventory,
          selection,
          focusedSlotId: extra.focusedSlotId ?? undefined,
          path: extra.path ?? null,
          catalog: extra.catalog ?? [],
          canEdit: true,
          busy: false,
          onClose: vi.fn(),
          onSelectPort: vi.fn(),
          onUpdateAsset: vi.fn(),
          onSyncPorts: vi.fn(),
          onConnect: vi.fn(),
          onUpdateConnection: (_id: string, input: UpdatePhysicalConnectionInput) =>
            connectionUpdates.push(input),
          onDeleteConnection: vi.fn(),
          onUpdatePort: vi.fn(),
          onInstallModule: (_assetId: string, input: CreatePhysicalModuleInput) => installs.push(input),
          onRemoveModule: (moduleId: string) => removals.push(moduleId),
          onConfirmLldp: (adjacencyId: string, medium: string) =>
            confirmations.push(`${adjacencyId}:${medium}`),
          onReconcilePorts: (assetId: string) => reconciliations.push(assetId),
          onDeleteAsset: (assetId: string) => deletions.push(assetId),
          hardwarePreview: extra.hardwarePreview ?? null,
          onDiscoverHardware: (assetId: string) => discoveries.push(assetId),
        }),
      ),
    );
  });
  return { container, root, installs, removals, confirmations, reconciliations, deletions, discoveries, connectionUpdates };
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error('elemento não encontrado');
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  act(() => rendered?.root.unmount());
  rendered = null;
  queryClient?.clear();
  queryClient = null;
});

describe('PhysicalInspector', () => {
  it('lists slots, marks free and occupied ones and reports module ports', () => {
    rendered = render([]);
    const { container } = rendered;
    expect(container.textContent).toContain('SLOTS E MÓDULOS');
    expect(container.textContent).toContain('Vazio');
    expect(container.textContent).toContain('Placa GPON 8 portas · H802GPBD');
    expect(container.textContent).toContain('1 portas');
    expect(container.textContent).toContain('1 / 2 ocupados');
  });

  it('destaca e revela a row do slot focado pelo chassi', () => {
    const focusedSlotId = assetWithSlots.slots[0]!.id;
    const otherSlotId = assetWithSlots.slots[1]!.id;
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      rendered = render([], { kind: 'asset', id: 'asset-olt' }, assetWithSlots, {
        focusedSlotId,
      });
      const focusedRow = rendered.container.querySelector(`[data-slot-id="${focusedSlotId}"]`)!;
      expect(focusedRow).not.toBeNull();
      expect(focusedRow.className).toContain('is-focused');
      expect(scrollIntoView).toHaveBeenCalled();
      const otherRow = rendered.container.querySelector(`[data-slot-id="${otherSlotId}"]`)!;
      expect(otherRow.className).not.toContain('is-focused');
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('installs the module template accepted by the slot and never invents a board', () => {
    rendered = render([]);
    const { container } = rendered;
    const selectElement = container.querySelector(
      'select[aria-label="Placa do Slot 1"]',
    ) as HTMLSelectElement | null;
    expect(selectElement).not.toBeNull();
    act(() => {
      selectElement!.value = 'tmodule-1';
      selectElement!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const install = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Instalar placa'),
    );
    click(install);
    expect(rendered.installs).toEqual([
      { slotId: 'slot-1', moduleTemplateId: 'tmodule-1', name: 'Placa 4x SFP+', model: 'LPU-4SFP' },
    ]);
  });

  it('blocks the install button until a template or a board name is informed', () => {
    rendered = render([]);
    const install = [...rendered.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Instalar placa'),
    );
    expect(install?.hasAttribute('disabled')).toBe(true);
  });

  it('removes an installed board through the guarded action', () => {
    rendered = render([]);
    const remove = [...rendered.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Remover placa'),
    );
    click(remove);
    expect(rendered.removals).toEqual(['module-9']);
  });

  it('shows the LLDP neighbour of the port and confirms only READY suggestions', () => {
    rendered = render(
      [
        suggestion(),
        suggestion({
          adjacencyId: 'lldp-2',
          state: 'PARTIAL',
          remote: null,
          remoteHostname: 'SW-DESCONHECIDO',
          remotePortName: 'GE2',
          reason: 'Apenas o lado local está mapeado',
        }),
      ],
      { kind: 'asset', id: 'asset-olt' },
    );
    const { container } = rendered;
    expect(container.textContent).toContain('SUGESTÕES LLDP');
    expect(container.textContent).toContain('GPON0/1/0 → SW-01 / GE1');
    const buttons = [...container.querySelectorAll('button')].filter((button) =>
      button.textContent?.includes('Confirmar conexão física'),
    );
    expect(buttons).toHaveLength(1);
    click(buttons[0]);
    expect(rendered.confirmations).toEqual(['lldp-1:FIBER']);
    expect(container.textContent).toContain('PARTIAL');
  });

  it('reports the LLDP neighbour and the physical state of the selected port', () => {
    rendered = render([], { kind: 'port', id: 'port-gpon-1' });
    const { container } = rendered;
    expect(container.textContent).toContain('PORTA FÍSICA');
    expect(container.textContent).toContain('VIZINHO LLDP');
    expect(container.textContent).toContain('SW-CORE / GE1/0/1');
    expect(container.textContent).toContain('LLDP');
    expect(container.textContent).toContain('confirme a conexão física');
  });

  it('separa Interface, Conector e Porta física na inspeção da porta', () => {
    // Porta persistida com o próprio nome do painel: sem interface mapeada o
    // nome apresentado continua sendo a identidade persistida, e o inspector
    // deixa explícito que não há interface associada.
    rendered = render([], { kind: 'port', id: 'port-gpon-1' });
    const { container } = rendered;
    const facts = [...container.querySelectorAll('.physical-fact')];
    const valueOf = (name: string) =>
      facts
        .find((fact) => fact.querySelector('dt')?.textContent?.trim() === name)
        ?.querySelector('dd')
        ?.textContent?.trim() ?? '';
    expect(valueOf('Interface')).toBe('Não mapeada');
    expect(valueOf('Porta física')).toBe('GPON0/1/0');
    expect(valueOf('Conector')).toBe('SFP');
    expect(valueOf('Estado')).not.toBe('');
    expect(valueOf('Velocidade')).toBe('—');
  });

  it('never offers auto-connection when there is no suggestion', () => {
    rendered = render([]);
    expect(rendered.container.textContent).toContain('Nenhuma adjacência LLDP');
    expect(rendered.container.textContent).not.toContain('Confirmar conexão física');
  });

  it('warns about connectors created for logical interfaces and reconciles them on demand', () => {
    const withLogicalPort = physicalAsset({
      ...assetWithSlots,
      ports: [
        ...assetWithSlots.ports,
        physicalPort({
          id: 'port-vlanif',
          assetId: 'asset-olt',
          name: 'Vlanif100',
          role: 'DISCOVERED',
          mappedInterfaceId: 'if-vlanif',
          mappedInterface: {
            id: 'if-vlanif',
            deviceId: 'host-1',
            name: 'Vlanif100',
            ifIndex: 100,
            alias: null,
            operStatus: 'UP',
          },
        }),
      ],
    });
    rendered = render([], { kind: 'asset', id: 'asset-olt' }, withLogicalPort);
    const { container } = rendered;
    expect(container.textContent).toContain('vinculadas a interfaces lógicas');
    const reconcile = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Reconciliar portas lógicas'),
    );
    click(reconcile);
    expect(rendered.reconciliations).toEqual(['asset-olt']);
  });

  it('deletes the equipment only after an explicit confirmation', () => {
    rendered = render([], { kind: 'asset', id: 'asset-olt' });
    const { container } = rendered;
    const remove = () =>
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Excluir equipamento') ||
        button.textContent?.includes('Confirmar exclusão do equipamento'),
      );
    click(remove());
    expect(rendered.deletions).toEqual([]);
    expect(container.textContent).toContain('Confirmar exclusão do equipamento');
    click(remove());
    expect(rendered.deletions).toEqual(['asset-olt']);
  });

  it('mostra as duas pontas completas da conexão e permite editar', () => {
    const connection = physicalConnection({
      id: 'conn-1',
      portAId: 'port-a',
      portBId: 'port-b',
      label: 'CIR-01',
      medium: 'FIBER',
      a: {
        portId: 'port-a',
        portName: '100GE-1',
        side: 'DEVICE',
        assetId: 'asset-a',
        assetName: 'BHE-VTA-F1A-BGP',
        rackId: 'rack-1',
        rackName: 'RACK 01',
        siteId: 'site-1',
        siteName: 'POP Vista Alegre',
      },
      b: {
        portId: 'port-b',
        portName: 'QSFP28-5',
        side: 'DEVICE',
        assetId: 'asset-b',
        assetName: 'Huawei VTA 01',
        rackId: 'rack-1',
        rackName: 'RACK 01',
        siteId: 'site-1',
        siteName: 'POP Vista Alegre',
      },
    });
    rendered = render([], { kind: 'connection', id: 'conn-1' }, assetWithSlots, {
      connections: [connection],
    });
    const { container } = rendered;
    // resumo porta → porta no topo
    expect(container.textContent).toContain('100GE-1 → QSFP28-5');
    // as duas pontas completas (site/rack/equipamento/porta de cada lado)
    for (const text of [
      'BHE-VTA-F1A-BGP',
      'Huawei VTA 01',
      '100GE-1',
      'QSFP28-5',
      'RACK 01',
    ]) {
      expect(container.textContent).toContain(text);
    }
    expect(container.textContent).toContain('ORIGEM');
    expect(container.textContent).toContain('DESTINO');

    // edição de meio
    click(
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Editar conexão'),
      ),
    );
    const medium = container.querySelector<HTMLSelectElement>(
      '.physical-form select',
    );
    expect(medium).not.toBeNull();
    act(() => {
      medium!.value = 'COPPER';
      medium!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    click(
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Salvar conexão'),
      ),
    );
    expect(rendered.connectionUpdates).toEqual([
      { medium: 'COPPER', label: 'CIR-01', notes: '', lengthMeters: null },
    ]);
  });

  it('apresenta o nome CLI do S6750 (QSFP28-5 → 100GE1/0/5) e mantém o conector como detalhe', () => {
    const s6750 = physicalAsset({
      id: 'asset-s6750',
      name: 'BHE-VTA-S6750-MPLS-01',
      templateId: 'template-s6750',
      template: physicalTemplate({
        id: 'template-s6750',
        catalogKey: 'huawei-s6750-h36c',
        name: 'Huawei S6750-H36C',
        model: 'S6750-H36C',
        manufacturer: 'Huawei',
        category: 'SWITCH',
        kind: 'NETWORK',
      }),
      ports: [
        physicalPort({
          id: 'port-qsfp-5',
          assetId: 'asset-s6750',
          name: 'QSFP28-5',
          label: 'QSFP28-5',
          type: 'QSFP',
          mappedInterfaceId: 'iface-100ge-5',
          mappedInterface: {
            id: 'iface-100ge-5',
            deviceId: 'host-s6750',
            name: '100GE1/0/5',
            ifIndex: 5,
            alias: null,
            operStatus: 'UP',
          },
        }),
      ],
    });
    const catalog = [
      catalogEntry({
        catalogKey: 'huawei-s6750-h36c',
        ports: [
          {
            name: 'QSFP28-5',
            label: 'QSFP28-5',
            order: 5,
            side: 'DEVICE',
            type: 'QSFP',
            connector: 'QSFP28',
            interfaceName: '100GE1/0/5',
            panelNumber: 5,
          },
        ],
      }),
    ];

    rendered = render([], { kind: 'asset', id: 'asset-s6750' }, s6750, { catalog });
    // lista de portas: identidade = interface CLI
    expect(rendered.container.textContent).toContain('100GE1/0/5');
    expect(rendered.container.querySelector('.physical-port-list strong')?.textContent).toBe(
      '100GE1/0/5',
    );

    act(() => rendered!.root.unmount());
    rendered = render([], { kind: 'port', id: 'port-qsfp-5' }, s6750, { catalog });
    // detalhe da porta: interface como nome principal, conector/porta física como detalhe
    expect(rendered.container.textContent).toContain('BHE-VTA-S6750-MPLS-01 / 100GE1/0/5');
    expect(rendered.container.textContent).toContain('QSFP28-5');
    expect(rendered.container.textContent).toContain('QSFP28');
  });

  it('rotula os slots com o papel do catálogo em vez do groupKey interno', () => {
    const entry = catalogEntry({
      catalogKey: 'generic-chassis-8-slot',
      slots: [
        {
          index: 1,
          label: 'service-upstream 1',
          description: '',
          moduleKeys: ['generic-lpu-4x-sfp'],
          slotRole: 'SERVICE_OR_UPLINK',
          groupKey: 'service-upstream',
        },
      ],
    });
    rendered = render([], { kind: 'asset', id: 'asset-olt' }, assetWithSlots, {
      catalog: [entry],
    });
    expect(rendered.container.textContent).toContain('Slot 1 · Serviço/Uplink');
    expect(rendered.container.textContent).not.toContain('service-upstream 1');
  });

  /**
   * Par real da primeira PhysicalConnection (F1A `100GE0/1/49` ↔ S6750
   * `100GE1/0/1`): o nome lógico é a identidade; `100GE-2`/`QSFP28-1` só
   * aparecem como detalhe.
   */
  function realPair() {
    const f1a = physicalAsset({
      id: 'asset-f1a',
      name: 'BHE-VTA-F1A-BGP',
      ports: [
        physicalPort({
          id: 'port-f1a-49',
          assetId: 'asset-f1a',
          name: '100GE-2',
          label: '',
          type: 'QSFP',
          connectionId: 'conn-real',
          mappedInterfaceId: 'if-f1a-49',
          mappedInterface: {
            id: 'if-f1a-49',
            deviceId: 'host-f1a',
            name: '100GE0/1/49',
            ifIndex: 49,
            alias: null,
            operStatus: 'UP',
          },
        }),
      ],
    });
    const s6750 = physicalAsset({
      id: 'asset-s6750-real',
      name: 'BHE-VTA-S6750-MPLS-01',
      ports: [
        physicalPort({
          id: 'port-s6750-1',
          assetId: 'asset-s6750-real',
          name: 'QSFP28-1',
          label: 'QSFP28-1',
          type: 'QSFP',
          connectionId: 'conn-real',
          mappedInterfaceId: 'if-s6750-1',
          mappedInterface: {
            id: 'if-s6750-1',
            deviceId: 'host-s6750',
            name: '100GE1/0/1',
            ifIndex: 1,
            alias: null,
            operStatus: 'UP',
          },
        }),
      ],
    });
    const connection = physicalConnection({
      id: 'conn-real',
      portAId: 'port-f1a-49',
      portBId: 'port-s6750-1',
      medium: 'FIBER',
      a: {
        portId: 'port-f1a-49',
        portName: '100GE-2',
        side: 'DEVICE',
        assetId: 'asset-f1a',
        assetName: 'BHE-VTA-F1A-BGP',
        rackId: 'rack-1',
        rackName: 'RACK 01',
        siteId: 'site-1',
        siteName: 'Vista Alegre',
      },
      b: {
        portId: 'port-s6750-1',
        portName: 'QSFP28-1',
        side: 'DEVICE',
        assetId: 'asset-s6750-real',
        assetName: 'BHE-VTA-S6750-MPLS-01',
        rackId: 'rack-1',
        rackName: 'RACK 01',
        siteId: 'site-1',
        siteName: 'Vista Alegre',
      },
    });
    return { f1a, s6750, connection };
  }

  it('inspector de conexão usa o nome lógico e mantém a porta física como detalhe', () => {
    const { f1a, s6750, connection } = realPair();
    rendered = render([], { kind: 'connection', id: 'conn-real' }, f1a, {
      assets: [f1a, s6750],
      connections: [connection],
    });
    const { container } = rendered;
    expect(container.textContent).toContain('100GE0/1/49 → 100GE1/0/1');
    expect(container.textContent).toContain('Porta física: 100GE-2');
    expect(container.textContent).toContain('Porta física: QSFP28-1');
    expect(container.textContent).not.toContain('100GE-2 → QSFP28-1');
  });

  it('CAMINHO FÍSICO mostra o nome lógico e a porta física como detalhe', () => {
    const { f1a, s6750, connection } = realPair();
    const path: PhysicalPath = {
      originPortId: 'port-f1a-49',
      steps: [
        {
          kind: 'PORT',
          portId: 'port-f1a-49',
          portName: '100GE-2',
          side: 'DEVICE',
          assetId: 'asset-f1a',
          assetName: 'BHE-VTA-F1A-BGP',
          rackName: 'RACK 01',
          siteName: 'Vista Alegre',
        },
        {
          kind: 'CABLE',
          connectionId: 'conn-real',
          medium: 'FIBER',
          label: 'LLDP 100GE0/1/49',
        },
        {
          kind: 'PORT',
          portId: 'port-s6750-1',
          portName: 'QSFP28-1',
          side: 'DEVICE',
          assetId: 'asset-s6750-real',
          assetName: 'BHE-VTA-S6750-MPLS-01',
          rackName: 'RACK 01',
          siteName: 'Vista Alegre',
        },
      ],
      endpointPortId: 'port-s6750-1',
      loopDetected: false,
    };
    rendered = render([], { kind: 'port', id: 'port-f1a-49' }, f1a, {
      assets: [f1a, s6750],
      connections: [connection],
      path,
    });
    const { container } = rendered;
    expect(container.textContent).toContain('CAMINHO FÍSICO');
    expect(container.textContent).toContain('100GE0/1/49 · DEVICE');
    expect(container.textContent).toContain('100GE1/0/1 · DEVICE');
    expect(container.textContent).toContain('Porta física: 100GE-2');
    expect(container.textContent).toContain('Porta física: QSFP28-1');
  });

  it('show conexão física confirmada na porta vinculada por PhysicalConnection', () => {
    const { f1a, s6750, connection } = realPair();
    rendered = render([], { kind: 'port', id: 'port-f1a-49' }, f1a, {
      assets: [f1a, s6750],
      connections: [connection],
    });
    const { container } = rendered;
    expect(container.textContent).toContain('Conexão física');
    expect(container.textContent).toContain('confirmada');
    expect(container.textContent).toContain('Destino direto');
    expect(container.textContent).not.toContain('não confirmada');
    expect(container.textContent).not.toContain('Porta livre');
  });

  it('sem PhysicalConnection mas com LLDP: "não confirmada" + vizinho, nunca "Porta livre"', () => {
    const s6750 = physicalAsset({
      id: 'asset-s6750-lldp',
      name: 'BHE-VTA-S6750-MPLS-01',
      ports: [
        physicalPort({
          id: 'port-s6750-lldp',
          assetId: 'asset-s6750-lldp',
          name: 'QSFP28-1',
          label: 'QSFP28-1',
          type: 'QSFP',
          state: 'LLDP_DETECTED',
          mappedInterfaceId: 'if-s6750-1',
          mappedInterface: {
            id: 'if-s6750-1',
            deviceId: 'host-s6750',
            name: '100GE1/0/1',
            ifIndex: 1,
            alias: null,
            operStatus: 'UP',
          },
          lldp: {
            adjacencyId: 'adj-1',
            remoteHostname: 'BHE-VTA-F1A-BGP-01',
            remotePortName: '100GE0/1/49',
            confidence: 'CONFIRMED',
            resolved: true,
            ambiguous: false,
            source: 'LLDP',
            observedAt: '2026-10-02T14:01:09.000Z',
          },
        }),
      ],
    });
    rendered = render([], { kind: 'port', id: 'port-s6750-lldp' }, s6750);
    const { container } = rendered;
    expect(container.textContent).toContain('Conexão física');
    expect(container.textContent).toContain('não confirmada');
    expect(container.textContent).toContain('Vizinho LLDP');
    expect(container.textContent).toContain('BHE-VTA-F1A-BGP-01 / 100GE0/1/49');
    expect(container.textContent).not.toContain('Porta livre');
  });
});

function selectValue(element: HTMLSelectElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      'value',
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function confirmButton(container: HTMLElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Confirmar conexão física'),
  );
}

describe('PhysicalInspector · sugestão LLDP', () => {
  it('mostra o detalhe da sugestão e confirma com o medium escolhido', () => {
    rendered = render([suggestion()], { kind: 'lldp', id: 'lldp-1' });
    const { container } = rendered;

    expect(container.textContent).toContain('SUGESTÃO LLDP');
    expect(container.textContent).toContain('READY');
    expect(container.textContent).toContain('CONFIRMED');
    expect(container.textContent).toContain('POP Centro / Rack 01 / OLT-01 / GPON0/1/0');
    expect(container.textContent).toContain('SW-01');

    const select = container.querySelector('select');
    expect(select).not.toBeNull();
    selectValue(select as HTMLSelectElement, 'DAC');
    click(confirmButton(container));

    expect(rendered.confirmations).toEqual(['lldp-1:DAC']);
  });

  it('PARTIAL mostra o remoto como não resolvido e nunca oferece confirmação', () => {
    rendered = render(
      [
        suggestion({
          state: 'PARTIAL',
          remote: null,
          remoteHostname: 'SW-DESCONHECIDO',
          remotePortName: 'GE9',
          reason: 'Apenas o lado local está mapeado',
        }),
      ],
      { kind: 'lldp', id: 'lldp-1' },
    );
    const { container } = rendered;

    expect(container.textContent).toContain('PARTIAL');
    expect(container.textContent).toContain('Não resolvido');
    expect(container.textContent).toContain('Apenas o lado local está mapeado');
    expect(container.textContent).not.toContain('Medium');
    expect(confirmButton(container)).toBeUndefined();
  });

  it('conflito de porta ocupada explica o motivo e bloqueia a confirmação', () => {
    const busyAsset = {
      ...assetWithSlots,
      ports: assetWithSlots.ports.map((port) =>
        port.id === 'port-gpon-1'
          ? { ...port, connectionId: 'connection-9', state: 'CONNECTED' as const }
          : port,
      ),
    };
    rendered = render([suggestion()], { kind: 'lldp', id: 'lldp-1' }, busyAsset);
    const { container } = rendered;

    expect(container.textContent).toContain('já possui uma conexão física');
    expect(confirmButton(container)).toBeUndefined();
  });
});

/**
 * Painel do inventário real da X15: 20 cards de slot na ordem do banco, 64
 * portas na seção PORTAS e nenhum conteúdo de porta dentro dos cards. A seção
 * de portas rola sozinha (`globals.css`), então nada é pintado por cima dos
 * cards seguintes.
 */
describe('painel físico: inventário X15 completo', () => {
  const SERVICE_SLOTS = [1, 2, 3, 4];
  const CONTROL_SLOTS = [8, 9];
  const POWER_SLOTS = [18, 19];
  const SERVICE_KEYS = [
    'huawei-h907cghf',
    'huawei-h906cghf',
    'huawei-h801xgpb',
    'huawei-gpfd-16',
    'huawei-h902mpla',
  ];
  const CONTROL_KEYS = ['huawei-h907mplb', 'huawei-h901mpsc'];
  const POWER_KEYS = ['huawei-h903pila', 'huawei-pac600s12-cb'];
  const UNIVERSAL_KEYS = ['huawei-h902mpla'];

  function boardFor(index: number) {
    if (SERVICE_SLOTS.includes(index)) return { key: 'huawei-h907cghf', model: 'H907CGHF', ports: 16 };
    if (CONTROL_SLOTS.includes(index)) return { key: 'huawei-h907mplb', model: 'H907MPLB', ports: 0 };
    if (POWER_SLOTS.includes(index)) return { key: 'huawei-h903pila', model: 'H903PILA', ports: 0 };
    return null;
  }

  function x15Inventory(): PhysicalAsset {
    const slots: PhysicalSlot[] = [];
    const modules: PhysicalModule[] = [];
    const ports: PhysicalPort[] = [];
    for (let index = 0; index < 20; index += 1) {
      const slotId = `slot-${index}`;
      const board = boardFor(index);
      const module = board
        ? physicalModule({
            id: `module-${index}`,
            assetId: 'asset-x15-olt',
            slotId,
            slotIndex: index,
            moduleTemplateId: board.key,
            name: board.model,
            model: board.model,
          })
        : null;
      const boardPorts = board
        ? Array.from({ length: board.ports }, (_value, position) => {
            const label = `PON-${position + 1}`;
            return physicalPort({
              id: `port-${index}-${position}`,
              assetId: 'asset-x15-olt',
              slotId,
              moduleId: `module-${index}`,
              // unicidade por asset: a segunda placa grava `n/PON-n`, o rótulo fica PON-n
              name: index < 2 ? label : `${index}/${label}`,
              label,
              order: position + 1,
            });
          })
        : [];
      if (module) module.ports = boardPorts;
      slots.push(
        physicalSlot({
          id: slotId,
          assetId: 'asset-x15-olt',
          index,
          label: `Slot ${index}`,
          module,
          ports: boardPorts,
        }),
      );
      if (module) modules.push(module);
      ports.push(...boardPorts);
    }
    return physicalAsset({
      id: 'asset-x15-olt',
      name: 'IIE-VSR-X15-OLT-01',
      kind: 'OLT',
      startU: 4,
      heightU: 11,
      slots,
      modules,
      ports,
      template: physicalTemplate({
        id: 'template-x15',
        catalogKey: 'huawei-ma5800-x15',
        name: 'Huawei MA5800-X15',
        model: 'MA5800-X15',
        slots: slots.map((slot) => ({
          id: `template-${slot.id}`,
          index: slot.index,
          label: slot.label,
          description: '',
          moduleKeys: SERVICE_SLOTS.includes(slot.index)
            ? SERVICE_KEYS
            : CONTROL_SLOTS.includes(slot.index)
              ? CONTROL_KEYS
              : POWER_SLOTS.includes(slot.index)
                ? POWER_KEYS
                : UNIVERSAL_KEYS,
        })),
        modules: [...SERVICE_KEYS, ...CONTROL_KEYS, ...POWER_KEYS].map((key) => ({
          id: `tmodule-${key}`,
          catalogKey: key,
          name: key,
          model: key.toUpperCase(),
          description: '',
          slotsRequired: 1,
          ports: [],
        })),
      }),
    });
  }

  it('20 cards na ordem do banco, ocupação por slot e 64 portas fora dos cards', () => {
    const asset = x15Inventory();
    rendered = render([], { kind: 'asset', id: 'asset-x15-olt' }, asset);
    const { container } = rendered;

    const rows = [...container.querySelectorAll<HTMLElement>('.physical-slot-row')];
    expect(rows).toHaveLength(20);
    expect(rows.map((row) => row.dataset.slotId)).toEqual(asset.slots.map((slot) => slot.id));
    rows.forEach((row, index) => {
      if (SERVICE_SLOTS.includes(index)) expect(row.textContent).toContain('16 portas');
      else if (CONTROL_SLOTS.includes(index) || POWER_SLOTS.includes(index))
        expect(row.textContent).toContain('0 portas');
      else expect(row.textContent).toContain('Vazio');
      // o card do slot nunca carrega conteúdo de porta
      expect(row.textContent).not.toContain('PON-');
    });
    expect(container.querySelectorAll('.physical-slot-rows .physical-port-list')).toHaveLength(0);

    const list = container.querySelector('.physical-port-list')!;
    expect(list.querySelectorAll('button')).toHaveLength(64);
    const labels = [...list.querySelectorAll('small')].map((node) => node.textContent);
    expect(labels.filter((label) => label === 'PON-1')).toHaveLength(4);
    expect(labels.filter((label) => label === 'PON-16')).toHaveLength(4);
    const names = [...list.querySelectorAll('strong')].map((node) => node.textContent);
    expect(names).toContain('2/PON-1');
    expect(names).toContain('4/PON-16');

    // a seção PORTAS vem antes dos cards e é ela que rola dentro do painel
    const rowsBox = container.querySelector('.physical-slot-rows')!;
    expect(list.compareDocumentPosition(rowsBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.closest('.physical-inspector__section')!.className).toContain(
      'physical-inspector__section--grow',
    );
  });

  it('a lista de portas rola na própria seção e os cards não colapsam', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/app/globals.css'), 'utf8');

    const portList = /\.physical-port-list \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(portList).toContain('max-height');
    expect(portList).toContain('overflow-y: auto');

    // a seção de portas não encolhe: quem rola é o painel inteiro
    const grow = /\.physical-inspector__section--grow \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(grow).not.toBe('');
    expect(grow).not.toContain('flex: 1');
    const section = /\.physical-inspector__section \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(section).toContain('flex: 0 0 auto');

    // cada card de slot mantém a altura do próprio conteúdo
    const row = /\.physical-slot-row \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(row).toContain('flex: 0 0 auto');
  });

  it('só oferece a descoberta de hardware quando o equipamento tem Device vinculado', () => {
    rendered = render([], { kind: 'asset', id: 'asset-olt' });
    const withoutDevice = [...rendered.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Descobrir hardware'),
    );
    expect(withoutDevice).toBeUndefined();
    expect(rendered.container.textContent).toContain('Vincule um Device SNMP');

    const linked = physicalAsset({ ...assetWithSlots, deviceId: 'host-x15' });
    rendered = render([], { kind: 'asset', id: 'asset-olt' }, linked);
    const button = [...rendered.container.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('Descobrir hardware'),
    );
    expect(button).toBeDefined();
    click(button);
    expect(rendered.discoveries).toEqual(['asset-olt']);
    expect(rendered.container.textContent).toContain('Somente leitura');
  });

  it('renderiza o preview da descoberta com ação por slot sem oferecer escrita', () => {
    const preview: PhysicalHardwareDiscoveryPreview = {
      assetId: 'asset-olt',
      deviceId: 'host-x15',
      discoveredAt: '2026-06-01T12:00:00.000Z',
      source: 'SNMP_ENTITY_MIB',
  previewId: 'preview-x15-hash',
      durationMs: 481,
      chassis: { entityIndex: '26544180', name: 'MA5800-X15', model: 'MA5800-X15', descr: 'Huawei MA5800-X15' },
      counts: { entities: 82, slots: 20, boards: 8, boardsMapped: 8, boardsUnknown: 0, structural: 3, ports: 49 },
      slots: [
        {
          slotKey: 'slot-1',
          slotNumber: 1,
          role: 'SERVICE',
          moduleKeys: ['huawei-h907cghf'],
          observedContainerIndex: '26544180',
          board: {
            entityIndex: '26544190',
            name: 'H907CGHF',
            modelName: 'H907CGHF',
            descr: 'Huawei H907CGHF board',
            isFru: true,
            templateKey: 'huawei-h907cghf',
            match: 'EXACT',
            matchStage: 'modelName→partNumber',
            candidates: [],
          },
          persisted: {
            moduleId: 'module-1',
            model: 'H907CGHF',
            templateKey: 'huawei-h907cghf',
            hasCable: false,
            hasMapping: false,
          },
          action: 'KEEP',
          reason: 'Placa observada coincide com o módulo instalado.',
          plannedPortCount: 16,
          evidence: ['container 26544180 (SLOT 300) → slot 1'],
        },
        {
          slotKey: 'slot-5',
          slotNumber: 5,
          role: 'SERVICE',
          moduleKeys: ['huawei-h907cghf'],
          observedContainerIndex: '26544181',
          board: null,
          persisted: null,
          action: 'EMPTY',
          reason: 'Slot sem board publicada.',
          plannedPortCount: null,
          evidence: [],
        },
      ],
      structuralEntities: [],
      unknownEntities: [],
      warnings: [],
    };
    const linked = physicalAsset({ ...assetWithSlots, deviceId: 'host-x15' });
    rendered = render([], { kind: 'asset', id: 'asset-olt' }, linked, { hardwarePreview: preview });
    const { container } = rendered;
    expect(container.textContent).toContain('SLOT 1');
    expect(container.textContent).toContain('KEEP');
    expect(container.textContent).toContain('huawei-h907cghf');
    expect(container.textContent).toContain('EMPTY');
    // o preview é informativo: nenhum botão de aplicar/instalar nasce dele
    const discoveryButtons = [...container.querySelectorAll('.physical-discovery button')];
    expect(discoveryButtons).toEqual([]);
  });
});
