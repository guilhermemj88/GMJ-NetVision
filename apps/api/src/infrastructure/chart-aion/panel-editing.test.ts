import { describe, expect, it } from 'vitest';
import { AION_CHARTS_TOOL_NAMES, validateChartDashboard, type AionChartsConversation, type ChartDashboardDefinition } from '@gmj/shared';
import type { ChartInventory, DeviceTarget, InterfaceTarget, Page } from '../charts/chart-source';
import { ChartQueryService } from '../charts/chart-query-service';
import { ChartAionService } from './chart-aion-service';
import type { ChartsModelProvider, ChartsModelRequest, ChartsModelTurn } from './provider';

/**
 * Criar, editar, remover e reorganizar painéis através das ferramentas do AION, com um provedor de guião
 * (nenhum modelo real é chamado). Cada painel continua a ser de UMA interface.
 */

const DEVICE: DeviceTarget = { id: 'd1', hostname: 'S6750-BHE-VTA', displayName: 'S6750-BHE-VTA', site: 'BHE', vendor: 'Huawei', model: 'S6750', cpuPercent: 10, lastPollingAt: null, pppSupported: false, pppOnline: null, pppUpdatedAt: null };
const PORTS: InterfaceTarget[] = [1, 2, 3].map((n) => ({ id: `if${n}`, name: `100GE0/0/${n}`, alias: `ENLACE ${n}`, speedBps: 100e9, deviceId: 'd1', hostname: DEVICE.hostname, site: 'BHE' }));
const page = <T>(items: T[]): Page<T> => ({ items, total: items.length });

const inventory: ChartInventory = {
  getInterface: async (id) => PORTS.find((item) => item.id === id) ?? null,
  getDevice: async (id) => (id === DEVICE.id ? DEVICE : null),
  getBgpPeer: async () => null,
  listSites: async () => page([{ site: 'BHE', devices: 1 }]),
  listHosts: async () => page([DEVICE]),
  listInterfaces: async () => page(PORTS),
  listBgpPeers: async () => page([]),
};

const panelId = (n: number) => `trafego-${n}`;
const trafficPanel = (n: number) => ({
  id: panelId(n),
  type: 'timeseries',
  title: `100GE0/0/${n} — Tráfego RX / TX`,
  description: `ENLACE ${n}`,
  gridPos: { x: ((n - 1) % 2) * 12, y: Math.floor((n - 1) / 2) * 8, w: 12, h: 8 },
  queries: [
    { refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: `if${n}` } },
    { refId: 'TX', metric: 'interface.traffic.tx_bps', target: { interfaceId: `if${n}` } },
  ],
});

/** Em cada mensagem, o «modelo» pede o lote que o teste definir e depois responde em texto. */
class Scripted implements ChartsModelProvider {
  readonly name = 'test' as const;
  readonly model = 'guiao';
  readonly paid = false;
  operations: unknown[] = [];
  toolOutputs: unknown[] = [];
  toolNames: string[][] = [];
  toolSchemas: unknown[][] = [];
  private version = 0;
  private step = 0;

  next(operations: unknown[], version: number) {
    this.operations = operations;
    this.version = version;
    this.step = 0;
  }

  async complete(request: ChartsModelRequest): Promise<ChartsModelTurn> {
    this.toolNames.push(request.tools.map((tool) => tool.name));
    this.toolSchemas.push(request.tools.map((tool) => tool.parameters));
    const base = { text: '', raw: [], inputTokens: 100, outputTokens: 20, costUsd: 0 };
    this.step += 1;
    if (this.step === 1) {
      return { ...base, calls: [{ id: `c${this.toolNames.length}`, name: 'charts_apply_operations', args: { baseVersion: this.version, operations: this.operations } }] };
    }
    const last = request.items.at(-1);
    if (last?.type === 'tool') this.toolOutputs.push(last.output);
    return { ...base, calls: [], text: 'feito' };
  }
}

function setup() {
  const provider = new Scripted();
  const query = new ChartQueryService({ source: { capabilities: async () => ({ hourlyTraffic: true, pppoeHistory: false }) } as never, inventory, operator: 'IMPLANTAR', longHistoryEnabled: false, pppoeHistoryEnabled: false, pollIntervalSeconds: 360, opticalIntervalSeconds: 600 });
  const service = new ChartAionService({ provider, providerName: 'lab', disabledReason: null, inventory, query, operator: 'IMPLANTAR', audit: () => {}, limits: { messagesPerMinute: 20 } });
  return { service, provider };
}

const user = { id: 'u1', role: 'OPERATOR' as const };

describe('AION — criar, editar, remover e reorganizar painéis por interface', () => {
  async function session() {
    const { service, provider } = setup();
    let conversation: AionChartsConversation = await service.createConversation(user, {});
    const apply = async (operations: unknown[], draft?: ChartDashboardDefinition) => {
      // Um rascunho enviado pelo utilizador (ajustado na tela) passa a ser a nova versão antes das operações.
      const version = (conversation.draftVersion ?? 0) + (draft ? 1 : 0);
      provider.next(operations, version);
      conversation = (await service.sendMessage(user, conversation.id, { text: 'ajuste os painéis', ...(draft ? { draft } : {}) })).conversation;
      expect(validateChartDashboard(conversation.draft).ok).toBe(true);
      return conversation.draft!;
    };
    return { apply, provider, current: () => conversation };
  }

  const create = [1, 2, 3].map((n) => ({ op: 'add_panel', panel: trafficPanel(n) }));
  const targets = (draft: ChartDashboardDefinition) => draft.panels.map((panel) => [...new Set(panel.queries.map((item) => item.target.interfaceId))]);

  it('cria um painel por interface, com RX e TX juntos', async () => {
    const { apply, provider } = await session();
    const draft = await apply(create);
    expect(draft.panels.map((panel) => panel.id)).toEqual([panelId(1), panelId(2), panelId(3)]);
    expect(targets(draft)).toEqual([['if1'], ['if2'], ['if3']]);
    expect(provider.toolNames[0]).toEqual([...AION_CHARTS_TOOL_NAMES]);
  });

  it('edita o título e o tipo de um painel sem tocar nos outros nem trocar a interface', async () => {
    const { apply } = await session();
    const before = await apply(create);
    const after = await apply([{ op: 'update_panel', panelId: panelId(2), title: 'Uplink de reserva' }]);
    expect(after.panels.map((panel) => panel.title)).toEqual([before.panels[0]!.title, 'Uplink de reserva', before.panels[2]!.title]);
    expect(targets(after)).toEqual(targets(before));
  });

  it('remove um painel e compacta a grade', async () => {
    const { apply } = await session();
    await apply(create);
    const after = await apply([{ op: 'remove_panel', panelId: panelId(1) }]);
    expect(after.panels.map((panel) => panel.id)).toEqual([panelId(2), panelId(3)]);
    expect(targets(after)).toEqual([['if2'], ['if3']]);
  });

  it('reorganiza: nova ordem e nova largura, mantendo cada interface no seu painel', async () => {
    const { apply } = await session();
    await apply(create);
    const reordered = await apply([{ op: 'reorder_panels', panelIds: [panelId(3), panelId(1), panelId(2)] }]);
    const inReadingOrder = (draft: ChartDashboardDefinition) => [...draft.panels].sort((a, b) => a.gridPos.y - b.gridPos.y || a.gridPos.x - b.gridPos.x).map((panel) => panel.id);
    expect(inReadingOrder(reordered)).toEqual([panelId(3), panelId(1), panelId(2)]);
    const moved = await apply([{ op: 'move_panel', panelId: panelId(2), gridPos: { x: 0, y: 40, w: 24, h: 8 } }]);
    expect(moved.panels.find((panel) => panel.id === panelId(2))!.gridPos.w).toBe(24);
    for (const panel of moved.panels) expect(new Set(panel.queries.map((item) => item.target.interfaceId))).toEqual(new Set([`if${panel.id.at(-1)}`]));
  });

  it('respeita o que o utilizador removeu na tela antes do pedido seguinte', async () => {
    const { apply } = await session();
    const draft = await apply(create);
    const trimmed = { ...draft, panels: draft.panels.filter((panel) => panel.id !== panelId(2)) };
    const after = await apply([{ op: 'update_panel', panelId: panelId(3), title: 'Terceira' }], trimmed);
    expect(after.panels.map((panel) => panel.id)).toEqual([panelId(1), panelId(3)]);
  });

  it('cria um painel repetido por interface (repeat) e aceita limpá-lo (F3c)', async () => {
    const { apply, provider } = await session();
    const repeated = {
      op: 'add_panel',
      panel: {
        id: 'repetido',
        type: 'timeseries',
        title: 'Tráfego por interface',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        repeat: { variable: 'interface' },
        queries: [
          { refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
          { refId: 'TX', metric: 'interface.traffic.tx_bps', target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
        ],
      },
    };
    const variables = [
      { name: 'site', label: 'POP' },
      { name: 'device', label: 'Equipamento' },
      { name: 'interface', label: 'Interfaces', multi: true },
    ];
    const draft = await apply([{ op: 'set_variables', variables }, repeated]);
    expect(draft.panels).toHaveLength(1);
    expect(draft.panels[0]!.repeat).toEqual({ variable: 'interface' });
    expect(draft.variables.find((variable) => variable.name === 'interface')?.multi).toBe(true);
    // O esquema enviado ao modelo já descreve o campo repeat.
    expect(JSON.stringify(provider.toolSchemas[0])).toContain('"repeat"');
    const cleared = await apply([{ op: 'update_panel', panelId: 'repetido', repeat: null }]);
    expect(cleared.panels[0]!.repeat).toBeUndefined();
    expect(cleared.variables).toEqual(draft.variables);
  });

  it('lote com um painel inexistente é recusado por inteiro', async () => {
    const { apply, provider } = await session();
    const before = await apply(create);
    const after = await apply([{ op: 'remove_panel', panelId: panelId(1) }, { op: 'remove_panel', panelId: 'nao-existe' }]);
    expect(after.panels).toEqual(before.panels);
    expect(JSON.stringify(provider.toolOutputs.at(-1))).toContain('"ok":false');
  });
});
