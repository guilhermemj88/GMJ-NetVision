/* @vitest-environment jsdom */

import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhysicalHardwareDiscoveryPreview, PhysicalInventory } from '@gmj/shared';
import { PhysicalWorkspace } from './physical-workspace';
import {
  PHYSICAL_TIMESTAMP,
  physicalAsset,
  physicalInventory,
  physicalModule,
  physicalPort,
  physicalRack,
  physicalSlot,
  physicalTemplate,
} from './physical-fixtures';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  getPhysicalInventory: vi.fn(),
  getPhysicalCatalog: vi.fn(),
  getHosts: vi.fn(),
  getPhysicalPath: vi.fn(),
  confirmPhysicalLldp: vi.fn(),
  installPhysicalModule: vi.fn(),
  removePhysicalModule: vi.fn(),
  discoverPhysicalHardware: vi.fn(),
  applyPhysicalHardwareDiscovery: vi.fn(),
  // O fallback do mapa reaproveita as MESMAS queries do canvas.
  getMaps: vi.fn(),
  getMap: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  ...api,
}));

/** O fluxo LLDP só aparece para quem pode editar (ADMIN/OPERATOR). */
vi.mock('@/app/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/providers')>()),
  useAuth: () => ({
    user: { id: 'user-1', username: 'admin', displayName: 'Admin', role: 'ADMIN' },
    loading: false,
    signIn: async () => undefined,
    logout: async () => undefined,
  }),
}));

/** Modelo com renderer técnico declarado no catálogo (o desenho muda de verdade). */
const asset = physicalAsset({
  id: 'asset-ws-1',
  name: 'SW-01',
  startU: 12,
  heightU: 1,
  templateId: 'template-ws-1',
  template: physicalTemplate({
    id: 'template-ws-1',
    catalogKey: 'huawei-s6730-h48x6c',
    name: 'Huawei S6730-H48X6C',
    model: 'S6730-H48X6C',
    manufacturer: 'Huawei',
    category: 'SWITCH',
    kind: 'NETWORK',
  }),
  ports: [
    physicalPort({
      id: 'asset-ws-1-port-1',
      assetId: 'asset-ws-1',
      name: 'GE1',
      label: 'GE1',
      order: 1,
    }),
  ],
});

const inventory = physicalInventory({
  sites: [
    {
      id: 'site-1',
      name: 'POP Centro',
      code: 'CTO',
      description: '',
      racks: [physicalRack({ id: 'rack-1', units: 12, assets: [asset] })],
      createdAt: '2026-09-21T12:00:00.000Z',
      updatedAt: '2026-09-21T12:00:00.000Z',
    },
  ],
});

describe('PhysicalWorkspace — visão padrão', () => {
  let container: HTMLDivElement;
  let root: Root;

  /** Deixa a consulta do inventário resolver (react-query é assíncrono). */
  async function flush(times = 3) {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  beforeEach(async () => {
    api.getPhysicalInventory.mockResolvedValue(inventory);
    api.getPhysicalCatalog.mockResolvedValue([]);
    api.getHosts.mockResolvedValue([]);
    api.getPhysicalPath.mockResolvedValue(null);
    api.getMaps.mockResolvedValue([]);
    api.getMap.mockResolvedValue(null);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PhysicalWorkspace />
        </QueryClientProvider>,
      );
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function toggleButtons(): HTMLButtonElement[] {
    return [...container.querySelectorAll<HTMLButtonElement>('.physical-visual__options button')];
  }

  it('abre no modo técnico e mostra Técnica antes de Real', () => {
    expect(toggleButtons().map((button) => button.textContent?.trim())).toEqual([
      'Técnica',
      'Real',
    ]);
    expect(toggleButtons()[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(toggleButtons()[1]!.getAttribute('aria-pressed')).toBe('false');
    // a escolha chega explicitamente ao canvas (a regra vem da workspace)
    expect(container.querySelector('.physical-canvas.is-technical')).not.toBeNull();
    expect(container.querySelector('[data-visual="TECHNICAL"]')).not.toBeNull();
    expect(container.querySelector('[data-visual="REAL"]')).toBeNull();
  });

  it('o modo real continua disponível como alternativa', async () => {
    await act(async () => {
      toggleButtons()[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(toggleButtons()[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-visual="REAL"]')).not.toBeNull();
    expect(container.querySelector('.physical-canvas.is-technical')).toBeNull();

    await act(async () => {
      toggleButtons()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-visual="TECHNICAL"]')).not.toBeNull();
    expect(container.querySelector('.physical-canvas.is-technical')).not.toBeNull();
  });
});

describe('PhysicalWorkspace · fluxo LLDP', () => {
  let container: HTMLDivElement;
  let root: Root;

  const swA = physicalAsset({
    id: 'asset-a',
    name: 'SW-A',
    startU: 10,
    heightU: 1,
    ports: [
      physicalPort({ id: 'port-a', assetId: 'asset-a', name: 'GE1', state: 'LLDP_DETECTED' }),
    ],
  });
  const swB = physicalAsset({
    id: 'asset-b',
    name: 'SW-B',
    startU: 8,
    heightU: 1,
    ports: [physicalPort({ id: 'port-b', assetId: 'asset-b', name: 'GE2' })],
  });
  const suggestion = {
    adjacencyId: 'lldp-ws-1',
    confidence: 'CONFIRMED',
    state: 'READY' as const,
    local: {
      assetId: 'asset-a',
      assetName: 'SW-A',
      portId: 'port-a',
      portName: 'GE1',
      rackName: 'Rack 01',
      siteName: 'POP Centro',
    },
    remote: {
      assetId: 'asset-b',
      assetName: 'SW-B',
      portId: 'port-b',
      portName: 'GE2',
      rackName: 'Rack 01',
      siteName: 'POP Centro',
    },
    localPortName: 'GE1',
    remoteHostname: 'SW-B',
    remotePortName: 'GE2',
    observedAt: '2026-09-21T11:00:00.000Z',
    reason: 'Ambos os lados estão no inventário físico.',
  };
  const withSuggestion = physicalInventory({
    sites: [
      {
        id: 'site-1',
        name: 'POP Centro',
        code: 'CTO',
        description: '',
        racks: [physicalRack({ id: 'rack-1', units: 12, assets: [swA, swB] })],
        createdAt: '2026-09-21T12:00:00.000Z',
        updatedAt: '2026-09-21T12:00:00.000Z',
      },
    ],
    lldpSuggestions: [suggestion],
    lldpObservedAt: '2026-09-21T11:00:00.000Z',
  });
  const withoutSuggestion = physicalInventory({
    sites: withSuggestion.sites,
    connections: withSuggestion.connections,
    lldpSuggestions: [],
    lldpObservedAt: '2026-09-21T11:00:00.000Z',
  });

  async function flush(times = 4) {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  beforeEach(async () => {
    api.getPhysicalInventory
      .mockResolvedValueOnce(withSuggestion)
      .mockResolvedValue(withoutSuggestion);
    api.getPhysicalCatalog.mockResolvedValue([]);
    api.getHosts.mockResolvedValue([]);
    api.getPhysicalPath.mockResolvedValue(null);
    api.getMaps.mockResolvedValue([]);
    api.getMap.mockResolvedValue(null);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PhysicalWorkspace />
        </QueryClientProvider>,
      );
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function click(selector: string) {
    const element = container.querySelector(selector);
    if (!element) throw new Error(`elemento ausente: ${selector}`);
    act(() => {
      element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  }

  it('seleciona o ghost, confirma com o medium escolhido e o cabo substitui a sugestão', async () => {
    api.confirmPhysicalLldp.mockResolvedValue({ id: 'connection-new' });

    // Padrão limpo: a relação só aparece com a porta (ou o ghost) selecionado.
    expect(container.querySelector('.physical-lldp-ghost')).toBeNull();
    click('.physical-port[data-port-id="port-a"]');
    await flush(2);
    expect(container.querySelector('.physical-lldp-ghost')).not.toBeNull();
    click('.physical-lldp-hit');
    await flush(2);

    expect(container.textContent).toContain('SUGESTÃO LLDP');
    const select = container.querySelector<HTMLSelectElement>('.physical-lldp-confirm select');
    expect(select).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLSelectElement.prototype,
        'value',
      )?.set;
      setter?.call(select, 'AOC');
      select!.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const confirm = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Confirmar conexão física'),
    );
    expect(confirm).toBeDefined();
    act(() => {
      confirm!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush(4);

    expect(api.confirmPhysicalLldp).toHaveBeenCalledWith('lldp-ws-1', 'AOC');
    // Depois do refresh o ghost some: a sugestão virou cabo persistido.
    expect(container.querySelector('.physical-lldp-ghost')).toBeNull();
  });

  it('409 mantém a sugestão visível e mostra o erro', async () => {
    api.confirmPhysicalLldp.mockRejectedValue(new Error('Uma das portas já está ocupada'));
    api.getPhysicalInventory.mockResolvedValue(withSuggestion);

    click('.physical-port[data-port-id="port-a"]');
    await flush(2);
    click('.physical-lldp-hit');
    await flush(2);
    const confirm = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Confirmar conexão física'),
    );
    act(() => {
      confirm!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush(4);

    expect(container.textContent).toContain('Uma das portas já está ocupada');
    expect(container.querySelector('.physical-lldp-ghost')).not.toBeNull();
  });

  it('resume o rack no cabeçalho com READY, PARTIAL e unresolved (contagem do rack)', () => {
    const fact = (label: string) =>
      [...container.querySelectorAll('.nv-fact')]
        .find((item) => item.textContent?.includes(label))
        ?.textContent?.replace(/\s+/g, '') ?? '';

    // O fixture tem uma sugestão READY no rack; nada de total global.
    expect(fact('READY')).toBe('1READY');
    expect(fact('PARTIAL')).toBe('0PARTIAL');
    expect(fact('unresolved')).toBe('0unresolved');
  });
});

/**
 * Fallback topológico: o módulo Físico reaproveita as queries do mapa
 * (`['maps']`/`['map', id]`) e desenha o enlace lógico discreto quando as duas
 * pontas têm conector físico — sem endpoint novo e sem virar cabo.
 */
describe('PhysicalWorkspace · fallback do mapa', () => {
  let container: HTMLDivElement;
  let root: Root;

  const swA = physicalAsset({
    id: 'asset-map-a',
    name: 'S6750-MPLS-01',
    deviceId: 'device-map-a',
    startU: 10,
    heightU: 1,
    ports: [
      physicalPort({
        id: 'port-map-a',
        assetId: 'asset-map-a',
        name: 'QSFP28-5',
        label: 'QSFP28-5',
        mappedInterfaceId: 'iface-map-a',
        mappedInterface: {
          id: 'iface-map-a',
          deviceId: 'device-map-a',
          name: '100GE1/0/5',
          ifIndex: 5,
          alias: null,
          operStatus: 'UP',
        },
      }),
    ],
  });
  const swB = physicalAsset({
    id: 'asset-map-b',
    name: '6730-MPLS-01',
    deviceId: 'device-map-b',
    startU: 8,
    heightU: 1,
    ports: [
      physicalPort({
        id: 'port-map-b',
        assetId: 'asset-map-b',
        name: 'QSFP28-6',
        label: 'QSFP28-6',
        mappedInterfaceId: 'iface-map-b',
        mappedInterface: {
          id: 'iface-map-b',
          deviceId: 'device-map-b',
          name: '100GE0/0/6',
          ifIndex: 6,
          alias: null,
          operStatus: 'UP',
        },
      }),
    ],
  });
  const mapInventory = physicalInventory({
    sites: [
      {
        id: 'site-1',
        name: 'POP Centro',
        code: 'CTO',
        description: '',
        racks: [physicalRack({ id: 'rack-1', units: 12, assets: [swA, swB] })],
        createdAt: '2026-09-21T12:00:00.000Z',
        updatedAt: '2026-09-21T12:00:00.000Z',
      },
    ],
  });

  async function flush(times = 4) {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  beforeEach(async () => {
    api.getPhysicalInventory.mockResolvedValue(mapInventory);
    api.getPhysicalCatalog.mockResolvedValue([]);
    api.getHosts.mockResolvedValue([]);
    api.getPhysicalPath.mockResolvedValue(null);
    api.getMaps.mockResolvedValue([
      {
        id: 'map-1',
        name: 'Backbone',
        description: '',
        mode: 'HYBRID',
        isDefault: true,
        nodeCount: 2,
        linkCount: 1,
        createdAt: '2026-09-21T12:00:00.000Z',
        updatedAt: '2026-09-21T12:00:00.000Z',
      },
    ]);
    api.getMap.mockResolvedValue({
      id: 'map-1',
      name: 'Backbone',
      links: [
        {
          id: 'map-link-1',
          sourceDeviceId: 'device-map-a',
          sourceInterfaceId: 'iface-map-a',
          targetDeviceId: 'device-map-b',
          targetInterfaceId: 'iface-map-b',
          label: 'CIR-MPLS-01',
          status: 'UP',
          discoverySource: 'MANUAL',
        },
      ],
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PhysicalWorkspace />
        </QueryClientProvider>,
      );
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('desenha o enlace do mapa como fallback discreto, sem virar cabo', async () => {
    // Padrão limpo: o fallback aparece ao focar uma das pontas.
    expect(container.querySelectorAll('.physical-maplink-ghost')).toHaveLength(0);
    const endpoint = container.querySelector('.physical-port[data-port-id="port-map-a"]');
    expect(endpoint).not.toBeNull();
    act(() => {
      endpoint!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush(2);
    expect(container.querySelectorAll('.physical-maplink-ghost')).toHaveLength(1);
    expect(container.querySelectorAll('.physical-cable')).toHaveLength(0);
    expect(container.querySelector('.physical-lldp-ghost')).toBeNull();
    expect(container.textContent).toContain('LINK DO MAPA (fallback)');
    expect(api.getMap).toHaveBeenCalledWith('map-1');
  });
});

describe('PhysicalWorkspace · MA5800-X15 foco e ciclo de placa', () => {
  let container: HTMLDivElement;
  let root: Root;
  let currentInventory: PhysicalInventory;

  const SLOT_ID = 'x15-slot-1';
  const MODULE_ID = 'x15-module-1';

  const x15Template = physicalTemplate({
    id: 'template-x15',
    catalogKey: 'huawei-ma5800-x15',
    name: 'Huawei MA5800-X15',
    model: 'MA5800-X15',
    category: 'OLT',
    kind: 'OLT',
    heightU: 11,
    slots: [{ index: 1, label: 'Serviço/Uplink', moduleKeys: [] } as never],
    modules: [
      {
        id: 'huawei-gpfd-16',
        key: 'huawei-gpfd-16',
        name: 'GPFD 16 portas GPON',
        model: 'H802GPFD',
        partNumber: 'H802GPFD',
        description: '',
        slotsRequired: 1,
        ports: [],
      } as never,
    ],
  });

  function assetWith(installed: boolean) {
    const ports = Array.from({ length: 16 }, (_value, index) =>
      physicalPort({
        id: `x15-port-${index + 1}`,
        assetId: 'x15-asset',
        slotId: SLOT_ID,
        moduleId: MODULE_ID,
        name: `GPON-${index + 1}`,
        order: index + 1,
      }),
    );
    const module = physicalModule({
      id: MODULE_ID,
      assetId: 'x15-asset',
      slotId: SLOT_ID,
      slotIndex: 1,
      moduleTemplateId: 'huawei-gpfd-16',
      name: 'GPFD 16 portas GPON',
      model: 'H802GPFD',
      ports,
    });
    return physicalAsset({
      id: 'x15-asset',
      name: 'OLT X15',
      kind: 'OLT',
      startU: 10,
      heightU: 11,
      templateId: 'template-x15',
      template: x15Template,
      slots: [
        physicalSlot({
          id: SLOT_ID,
          assetId: 'x15-asset',
          index: 1,
          label: 'Slot 1',
          module: installed ? module : null,
          ports: installed ? ports : [],
        }),
      ],
      modules: installed ? [module] : [],
      ports: installed ? ports : [],
    });
  }

  function inventoryWith(installed: boolean): PhysicalInventory {
    return physicalInventory({
      sites: [
        {
          id: 'site-1',
          name: 'POP Centro',
          code: 'CTO',
          description: '',
          racks: [
            physicalRack({
              id: 'rack-1',
              units: 42,
              assets: [assetWith(installed)],
            }),
          ],
          createdAt: PHYSICAL_TIMESTAMP,
          updatedAt: PHYSICAL_TIMESTAMP,
        },
      ],
      templates: [x15Template],
    });
  }

  async function flush(times = 4) {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  beforeEach(async () => {
    currentInventory = inventoryWith(false);
    api.getPhysicalInventory.mockImplementation(async () => currentInventory);
    api.getPhysicalCatalog.mockResolvedValue([]);
    api.getHosts.mockResolvedValue([]);
    api.getPhysicalPath.mockResolvedValue(null);
    api.getMaps.mockResolvedValue([]);
    api.getMap.mockResolvedValue(null);
    api.installPhysicalModule.mockResolvedValue(undefined);
    api.removePhysicalModule.mockResolvedValue(undefined);
    // jsdom não implementa scrollIntoView; o inspector chama a API do browser.
    Element.prototype.scrollIntoView = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PhysicalWorkspace />
        </QueryClientProvider>,
      );
    });
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('slot → foco no inspector → instalar → mesmo slot ocupado com foco → remover → vazio', async () => {
    const slotShell = container.querySelector<HTMLElement>('[data-slot-ordinal="1"]');
    expect(slotShell).not.toBeNull();
    await act(async () =>
      slotShell!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    );

    const rowOf = () => container.querySelector<HTMLElement>(`#physical-slot-${SLOT_ID}`);
    expect(rowOf()).not.toBeNull();
    expect(rowOf()!.className).toContain('is-focused');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    // escolhe o módulo compatível e instala (persistência mockada + refetch)
    const select = rowOf()!.querySelector('select')!;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => {
      valueSetter.call(select, 'huawei-gpfd-16');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    currentInventory = inventoryWith(true);
    const install = [...rowOf()!.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Instalar placa'),
    )!;
    expect(install).toBeDefined();
    await act(async () =>
      install.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    );
    await flush();

    expect(api.installPhysicalModule).toHaveBeenCalledWith(
      'x15-asset',
      expect.objectContaining({
        slotId: SLOT_ID,
        moduleTemplateId: 'huawei-gpfd-16',
        model: 'H802GPFD',
      }),
    );
    // a placa aparece no MESMO slot e o foco permanece após o refetch
    expect(rowOf()!.className).toContain('is-occupied');
    expect(rowOf()!.className).toContain('is-focused');
    expect(
      container.querySelectorAll('[data-slot-ordinal="1"] [data-port-id]'),
    ).toHaveLength(16);
    expect(container.querySelector('[data-module-code="H802GPFD"]')).not.toBeNull();

    // remove a placa (persistência mockada + refetch) — foco continua no slot
    currentInventory = inventoryWith(false);
    const remove = [...rowOf()!.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Remover placa'),
    )!;
    await act(async () =>
      remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    );
    await flush();

    expect(api.removePhysicalModule).toHaveBeenCalledWith(MODULE_ID);
    expect(rowOf()!.className).not.toContain('is-occupied');
    expect(rowOf()!.className).toContain('is-focused');
  });
});

/** Fase C1: a descoberta é read-only e o preview vive só na tela. */
describe('PhysicalWorkspace · descoberta de hardware (ENTITY-MIB)', () => {
  let container: HTMLDivElement;
  let root: Root;

  const linkedAsset = physicalAsset({
    id: 'disc-asset',
    name: 'OLT X15',
    kind: 'OLT',
    startU: 10,
    heightU: 11,
    deviceId: 'host-x15',
  });

  const preview: PhysicalHardwareDiscoveryPreview = {
    assetId: 'disc-asset',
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
        role: 'SERVICE_OR_UPLINK',
        moduleKeys: ['huawei-h907cghf'],
        observedContainerIndex: '26517550',
        board: {
          entityIndex: '26517560',
          name: 'H907CGHF',
          modelName: 'H907CGHF',
          descr: 'Huawei H907CGHF board',
          isFru: true,
          templateKey: 'huawei-h907cghf',
          match: 'EXACT',
          matchStage: 'modelName→partNumber',
          candidates: [],
        },
        persisted: null,
        action: 'ADD',
        reason: 'board huawei-h907cghf observada; slot vazio no inventário',
        plannedPortCount: 16,
        evidence: ['container "SLOT-300" idx 26517550 parentRelPos=6 → slot observado 5'],
      },
    ],
    structuralEntities: [],
    unknownEntities: [],
    warnings: [],
  };

  const inventory = physicalInventory({
    sites: [
      {
        id: 'site-1',
        name: 'POP Centro',
        code: 'CTO',
        description: '',
        racks: [physicalRack({ id: 'rack-1', units: 42, assets: [linkedAsset] })],
        createdAt: PHYSICAL_TIMESTAMP,
        updatedAt: PHYSICAL_TIMESTAMP,
      },
    ],
  });

  async function flush(times = 4) {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }

  beforeEach(async () => {
    api.getPhysicalInventory.mockResolvedValue(inventory);
    api.getPhysicalCatalog.mockResolvedValue([]);
    api.getHosts.mockResolvedValue([]);
    api.getPhysicalPath.mockResolvedValue(null);
    api.getMaps.mockResolvedValue([]);
    api.getMap.mockResolvedValue(null);
    api.discoverPhysicalHardware.mockReset();
    Element.prototype.scrollIntoView = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PhysicalWorkspace />
        </QueryClientProvider>,
      );
    });
    await flush();
    await act(async () => {
      container
        .querySelector('.physical-faceplate[data-asset-id="disc-asset"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush(2);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function discoverButton(): HTMLButtonElement | undefined {
    return [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Descobrir hardware'),
    );
  }

  it('dispara a descoberta e apresenta o preview por slot sem tocar o inventário', async () => {
    api.discoverPhysicalHardware.mockResolvedValue(preview);
    const button = discoverButton();
    expect(button).toBeDefined();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(api.discoverPhysicalHardware).toHaveBeenCalledWith('disc-asset');
    expect(container.textContent).toContain('DESCOBERTA DE HARDWARE');
    expect(container.textContent).toContain('SLOT 1');
    expect(container.textContent).toContain('KEEP');
    expect(container.textContent).toContain('nada foi alterado');
    // a descoberta não instala nem remove nada
    expect(api.installPhysicalModule).not.toHaveBeenCalled();
    expect(api.removePhysicalModule).not.toHaveBeenCalled();
  });

  it('APPLY: aplica o preview aprovado pelos slots escolhidos e nunca cria cabo', async () => {
    api.discoverPhysicalHardware.mockResolvedValue(preview);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    api.applyPhysicalHardwareDiscovery.mockResolvedValue({
      assetId: 'disc-asset',
      deviceId: 'host-x15',
      previewId: preview.previewId,
      appliedAt: '2026-10-10T00:00:00.000Z',
      durationMs: 150,
      slots: [
        {
          slotNumber: 5,
          action: 'ADD',
          outcome: 'APPLIED',
          reason: 'board huawei-h907cghf instalada no slot 5',
          moduleId: 'module-5',
          moduleKey: 'huawei-h907cghf',
          portsCreated: 16,
          portNames: ['PON-1', 'PON-2'],
        },
      ],
      applied: 1,
      skipped: 0,
      failed: 0,
    });

    await act(async () => {
      discoverButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush();

    // o slot 5 é o único elegível (ADD); seleciona e aplica
    const selectAll = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Selecionar elegíveis'),
    )!;
    await act(async () => {
      selectAll.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const applyButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Aplicar 1 slot(s)'),
    )!;
    await act(async () => {
      applyButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(confirmSpy).toHaveBeenCalled();
    expect(api.applyPhysicalHardwareDiscovery).toHaveBeenCalledWith('disc-asset', {
      previewId: preview.previewId,
      slots: [5],
    });
    expect(container.textContent).toContain('Aplicação concluída: 1 slot(s) aplicado(s)');
    expect(container.textContent).toContain('APPLY: 1 aplicado(s) · 0 ignorado(s) · 0 falha(s)');
    // a UI não instala placa direto nem remove: tudo passa pelo apply guardado
    expect(api.installPhysicalModule).not.toHaveBeenCalled();
    expect(api.removePhysicalModule).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('falha de SNMP vira aviso no topo e nenhum preview é exibido', async () => {
    api.discoverPhysicalHardware.mockRejectedValue(new Error('Timeout ao consultar ENTITY-MIB'));
    const button = discoverButton();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(container.textContent).toContain('Timeout ao consultar ENTITY-MIB');
    expect(container.querySelector('.physical-discovery')).toBeNull();
  });
});
