// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VIRTUAL_INTERFACE_LIMITS,
  type VirtualInterfaceConversionCandidate,
  type VirtualInterfaceConversionValidation,
  type VirtualInterfaceView,
} from '@gmj/shared';

const api = vi.hoisted(() => ({
  fetchVirtualInterfaces: vi.fn(),
  createVirtualInterface: vi.fn(),
  updateVirtualInterface: vi.fn(),
  archiveVirtualInterface: vi.fn(),
  backfillVirtualInterface: vi.fn(),
  fetchVirtualInterfaceConversionCandidates: vi.fn(),
  validateVirtualInterfaceConversion: vi.fn(),
  applyVirtualInterfaceConversion: vi.fn(),
  fetchChartVariables: vi.fn(),
}));
vi.mock('@/lib/charts-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/charts-api')>();
  return { ...actual, ...api };
});

import { VirtualInterfacesManager } from './virtual-interfaces-manager';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const ISO = new Date(NOW).toISOString();

const VIEW: VirtualInterfaceView = {
  id: 'vif-1',
  uid: 'tuddo-total',
  operator: 'IMPLANTAR',
  name: 'TUDDO-TOTAL',
  description: 'Soma das interfaces TUDDO',
  calculation: 'SUM_TRAFFIC',
  cadenceMode: 'AUTO',
  cadenceSeconds: 300,
  enabled: true,
  archived: false,
  version: 2,
  currentRevision: {
    version: 2,
    effectiveFrom: new Date(0).toISOString(),
    members: [
      { interfaceId: 'if-1', deviceId: 'dev-1', hostname: 'MX204-1', interfaceName: '100GE0/1', alias: 'TUDDO-A', description: 'TUDDO', order: 0 },
      { interfaceId: 'if-2', deviceId: 'dev-2', hostname: 'MX204-2', interfaceName: '100GE0/2', alias: 'TUDDO-B', description: 'TUDDO', order: 1 },
    ],
    alignmentMode: 'HOLD_WITHIN_CADENCE',
    createdAt: ISO,
    createdById: 'admin-1',
    memberCount: 2,
  },
  membersKey: 'members-key-1',
  status: {
    state: 'READY',
    fresh: true,
    cadenceSeconds: 300,
    lastAttemptAt: ISO,
    lastSuccessAt: ISO,
    lastComputedBucketStart: new Date(NOW - 300_000).toISOString(),
    lastCompleteBucketStart: new Date(NOW - 300_000).toISOString(),
    lastSampleAt: new Date(NOW - 300_000).toISOString(),
    ageSeconds: 60,
    membersExpected: 2,
    membersPresent: 2,
    alignedMembers: 0,
    errorCode: null,
    message: null,
    backfill: {
      status: 'COMPLETED',
      from: new Date(NOW - 48 * 3_600_000).toISOString(),
      to: ISO,
      processedBuckets: 576,
      insertedBuckets: 576,
      skippedBuckets: 0,
      message: 'Backfill concluído.',
      startedAt: ISO,
      finishedAt: ISO,
    },
  },
  createdAt: ISO,
  updatedAt: ISO,
  permissions: { canManage: true },
};

const CANDIDATE: VirtualInterfaceConversionCandidate = {
  key: 'members-key-1',
  membersKey: 'members-key-1',
  memberIds: ['if-1', 'if-2'],
  members: VIEW.currentRevision.members,
  suggestedName: 'TUDDO-TOTAL',
  priority: 'PRIORITY',
  priorityProvider: 'TUDDO',
  panels: [
    {
      dashboardId: 'dash-1',
      dashboardTitle: 'UPLINKS BGP',
      panelId: 'p1',
      panelTitle: 'Tráfego agregado · TUDDO',
      aggregateRefId: 'RX',
      metric: 'virtual_interface.traffic.rx_bps',
      legend: 'TUDDO RX',
      reducer: 'avg',
    },
    {
      dashboardId: 'dash-1',
      dashboardTitle: 'UPLINKS BGP',
      panelId: 'p1',
      panelTitle: 'Tráfego agregado · TUDDO',
      aggregateRefId: 'TX',
      metric: 'virtual_interface.traffic.tx_bps',
      legend: 'TUDDO TX',
      reducer: 'avg',
    },
  ],
  dashboardCount: 1,
  panelCount: 2,
  existingVirtualInterface: null,
};

const VALIDATION: VirtualInterfaceConversionValidation = {
  ok: true,
  candidateKey: CANDIDATE.key,
  virtualInterfaceId: null,
  checks: [
    { metric: 'virtual_interface.traffic.rx_bps', refId: 'RX', status: 'OK', message: '4 intervalo(s) equivalentes.', pointsCompared: 4, maxAbsDifference: 0 },
    { metric: 'virtual_interface.traffic.tx_bps', refId: 'TX', status: 'OK', message: '4 intervalo(s) equivalentes.', pointsCompared: 4, maxAbsDifference: 0 },
  ],
  message: 'Equivalência validada.',
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchVirtualInterfaces.mockResolvedValue({
    operator: 'IMPLANTAR',
    interfaces: [VIEW],
    pagination: { limit: 200, offset: 0, returned: 1, total: 1, hasMore: false },
    limits: VIRTUAL_INTERFACE_LIMITS,
  });
  api.fetchVirtualInterfaceConversionCandidates.mockResolvedValue({ operator: 'IMPLANTAR', candidates: [CANDIDATE] });
  api.fetchChartVariables.mockResolvedValue({
    operator: 'IMPLANTAR',
    kind: 'interfaces',
    options: [{ value: 'if-3', text: '100GE0/3', meta: { deviceId: 'dev-3', hostname: 'MX204-3', description: 'SEABORN' } }],
    pagination: { limit: 50, offset: 0, returned: 1, total: 1, hasMore: false },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

async function renderManager(canManage: boolean) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(VirtualInterfacesManager, { canManage, onClose: vi.fn(), onChanged: vi.fn() }),
      ),
    );
  });
  await flush();
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((button) => (button.textContent ?? '').includes(text)) as HTMLButtonElement | undefined;
}

describe('VirtualInterfacesManager — módulo GRÁFICOS', () => {
  it('VIEWER consulta estado, frescor e detalhes sem ações de gestão', async () => {
    await renderManager(false);
    expect(api.fetchVirtualInterfaces).toHaveBeenCalledWith(expect.objectContaining({ includeArchived: false, limit: 200 }), expect.anything());
    expect(api.fetchVirtualInterfaceConversionCandidates).not.toHaveBeenCalled();
    const text = container.textContent ?? '';
    expect(text).toContain('TUDDO-TOTAL');
    expect(text).toContain('Pronta');
    expect(text).toContain('Fresca');
    expect(buttonByText('Nova interface virtual')).toBeUndefined();
    expect(buttonByText('Conversão de agregações existentes')).toBeUndefined();
    expect(container.querySelector('[aria-label="Editar TUDDO-TOTAL"]')).toBeNull();

    const expand = container.querySelector('[aria-label="Detalhes TUDDO-TOTAL"]') as HTMLButtonElement;
    await act(async () => expand.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    const expanded = container.textContent ?? '';
    expect(expanded).toContain('Membros da revisão 2');
    expect(expanded).toContain('MX204-1 · 100GE0/1 (TUDDO-A)');
    expect(expanded).toContain('COMPLETED');
    expect(expanded).toContain('Estado: Pronta');
    expect(expanded).toContain('Membros: 2 / 2');
    expect(container.querySelector('[aria-label="Dias de backfill para TUDDO-TOTAL"]')).toBeNull();
  });

  it('ADMIN edita nome e persiste com controle de versão', async () => {
    api.updateVirtualInterface.mockResolvedValue({ ...VIEW, name: 'TUDDO-NOVO', version: 3, updatedAt: ISO });
    await renderManager(true);
    const edit = container.querySelector('[aria-label="Editar TUDDO-TOTAL"]') as HTMLButtonElement;
    expect(edit).not.toBeNull();
    await act(async () => edit.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(api.fetchChartVariables).toHaveBeenCalledWith('interfaces', expect.objectContaining({ limit: 50 }), expect.anything());
    const nameInput = container.querySelector('input[aria-label="Nome da interface virtual"]') as HTMLInputElement;
    expect(nameInput.value).toBe('TUDDO-TOTAL');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(nameInput, 'TUDDO-NOVO');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = buttonByText('Salvar')!;
    await act(async () => save.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(api.updateVirtualInterface).toHaveBeenCalledWith('vif-1', {
      version: 2,
      name: 'TUDDO-NOVO',
      description: 'Soma das interfaces TUDDO',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'AUTO',
    });
    expect(container.textContent).toContain('atualizada');
  });

  it('conversão exige validação e confirmação explícita antes de alterar dashboards', async () => {
    api.validateVirtualInterfaceConversion.mockResolvedValue(VALIDATION);
    api.applyVirtualInterfaceConversion.mockResolvedValue({
      virtualInterface: VIEW,
      validation: VALIDATION,
      updatedDashboards: [{ id: 'dash-1', title: 'UPLINKS BGP', version: 2, panelsConverted: 2 }],
      skippedDashboards: [],
    });
    await renderManager(true);
    const text = container.textContent ?? '';
    expect(text).toContain('Conversão de agregações existentes');
    expect(text).toContain('TUDDO-TOTAL');
    expect(text).toContain('TUDDO');
    expect(buttonByText('Converter…')!.disabled).toBe(true);

    const validate = buttonByText('Validar equivalência')!;
    await act(async () => validate.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(api.validateVirtualInterfaceConversion).toHaveBeenCalledWith('members-key-1');
    expect(api.applyVirtualInterfaceConversion).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Equivalência validada.');

    const convert = buttonByText('Converter…')!;
    expect(convert.disabled).toBe(false);
    await act(async () => convert.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(api.applyVirtualInterfaceConversion).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Confirma a conversão');

    const confirm = buttonByText('Confirmar conversão')!;
    await act(async () => confirm.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await flush();
    expect(api.applyVirtualInterfaceConversion).toHaveBeenCalledWith({
      candidateKey: 'members-key-1',
      confirm: true,
      name: 'TUDDO-TOTAL',
    });
    expect(container.textContent).toContain('dashboard(s) convertido');
  });
});
