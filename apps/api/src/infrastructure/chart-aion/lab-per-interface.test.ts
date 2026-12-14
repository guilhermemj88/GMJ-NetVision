import { describe, expect, it } from 'vitest';
import { AION_CHARTS_TOOL_NAMES, type AionChartsConversation } from '@gmj/shared';
import type { ChartInventory, DeviceTarget, InterfaceTarget, Page } from '../charts/chart-source';
import { ChartQueryService } from '../charts/chart-query-service';
import { ChartAionService } from './chart-aion-service';
import { LabChartsProvider, parseLabIntent } from './lab-provider';

const PEDIDO = 'Crie gráficos de tráfego RX/TX para todas as portas 100GE do S6750 BHE-VTA, separando cada interface num painel, em duas colunas, e acrescente descartes.';

const device = (id: string, hostname: string): DeviceTarget => ({
  id, hostname, displayName: hostname, site: 'BHE', vendor: 'Huawei', model: 'S6750', cpuPercent: 10, lastPollingAt: null, pppSupported: false, pppOnline: null, pppUpdatedAt: null,
});
const port = (id: string, name: string, alias: string | null): InterfaceTarget => ({ id, name, alias, speedBps: 100e9, deviceId: 'd1', hostname: 'S6750-BHE-VTA', site: 'BHE' });

const DEVICES = [device('d1', 'S6750-BHE-VTA'), device('d2', 'S6730-BHE-VTA')];
const PORTS = (count: number) => [
  ...Array.from({ length: count }, (_, index) => port(`if${index + 1}`, `100GE0/0/${index + 1}`, `ENLACE ${index + 1}`)),
  port('sub', '100GE0/0/1.100', 'SUBINTERFACE'),
  port('trunk', 'Eth-Trunk1', '2x100GE'),
  port('ten', '10GE0/0/1', 'CLIENTE'),
];

const page = <T>(items: T[]): Page<T> => ({ items, total: items.length });
const matches = (query: string | undefined, ...values: Array<string | null>) => !query || values.some((value) => value?.toLowerCase().includes(query.toLowerCase()));

function setup(count: number) {
  const ports = PORTS(count);
  const inventory: ChartInventory = {
    getInterface: async (id) => ports.find((item) => item.id === id) ?? null,
    getDevice: async (id) => DEVICES.find((item) => item.id === id) ?? null,
    getBgpPeer: async () => null,
    listSites: async () => page([{ site: 'BHE', devices: 2 }]),
    listHosts: async (request) => page(DEVICES.filter((item) => matches(request.q, item.hostname))),
    listInterfaces: async (request) => page(ports.filter((item) => request.deviceIds.includes(item.deviceId) && matches(request.q, item.name, item.alias)).slice(0, request.limit)),
    listBgpPeers: async () => page([]),
  };
  const audit: Array<Record<string, unknown>> = [];
  const query = new ChartQueryService({ source: { capabilities: async () => ({ hourlyTraffic: true, pppoeHistory: false }) } as never, inventory, operator: 'IMPLANTAR', longHistoryEnabled: false, pppoeHistoryEnabled: false, pollIntervalSeconds: 360, opticalIntervalSeconds: 600 });
  const service = new ChartAionService({ provider: new LabChartsProvider(), providerName: 'lab', disabledReason: null, inventory, query, operator: 'IMPLANTAR', audit: (event) => audit.push(event as never) });
  return { service, audit };
}

const user = { id: 'u1', role: 'OPERATOR' as const, username: 'op' };

async function ask(service: ChartAionService, text: string, base?: AionChartsConversation) {
  const conversation = base ?? (await service.createConversation(user, {}));
  const turn = await service.sendMessage(user, conversation.id, { text, ...(base?.draft ? { draft: base.draft } : {}) });
  return turn.conversation;
}

describe('pedido «um painel por interface» no provedor simulado', () => {
  it('interpreta equipamento, tipo de porta e colunas', () => {
    expect(parseLabIntent(PEDIDO)).toMatchObject({ create: true, perInterface: true, port: '100GE', deviceTerms: ['S6750', 'BHE-VTA'], columns: 2 });
  });

  it('cria um painel de tráfego e um de descartes por porta 100GE, em duas colunas, sem misturar interfaces', async () => {
    const { service, audit } = setup(4);
    const conversation = await ask(service, PEDIDO);
    const panels = conversation.draft!.panels;
    expect(panels).toHaveLength(8);
    expect(panels.map((panel) => panel.title).slice(0, 2)).toEqual(['100GE0/0/1 — Tráfego RX / TX', '100GE0/0/1 — Descartes']);
    expect(panels[0]!.description).toBe('ENLACE 1');
    for (const panel of panels) expect(new Set(panel.queries.map((item) => item.target.interfaceId)).size).toBe(1);
    // RX e TX juntos; subinterface, Eth-Trunk (100GE só na descrição) e 10GE ficam de fora.
    expect(panels[0]!.queries.map((item) => item.metric)).toEqual(['interface.traffic.rx_bps', 'interface.traffic.tx_bps']);
    expect(new Set(panels.map((panel) => panel.queries[0]!.target.interfaceId))).toEqual(new Set(['if1', 'if2', 'if3', 'if4']));
    expect(panels.map((panel) => [panel.gridPos.x, panel.gridPos.w]).slice(0, 4)).toEqual([[0, 12], [12, 12], [0, 12], [12, 12]]);
    expect(conversation.draft!.variables).toEqual([]);
    const last = conversation.messages.at(-1)!;
    expect(last.text).toContain('um painel por interface');
    expect(last.text).toContain('Nada foi guardado');
    expect(JSON.stringify(audit)).not.toContain('TOOL_NOT_ALLOWED');
  });

  it('respeita o teto de 64 painéis e diz quantas portas ficaram de fora', async () => {
    const { service } = setup(40);
    const conversation = await ask(service, PEDIDO);
    expect(conversation.draft!.panels).toHaveLength(64);
    expect(conversation.messages.at(-1)!.text).toContain('8 porta(s) ficaram de fora');
  });

  it('equipamento inexistente ou ambíguo: não cria nada', async () => {
    const { service } = setup(2);
    const missing = await ask(service, 'Crie tráfego para todas as portas 100GE do NE8000 XYZ-ABC, um painel por interface');
    expect(missing.draft).toBeNull();
    expect(missing.messages.at(-1)!.text).toContain('Não encontrei nenhum equipamento');
    const ambiguous = await ask(service, 'Crie tráfego para todas as portas 100GE do BHE-VTA, um painel por interface');
    expect(ambiguous.draft).toBeNull();
    expect(ambiguous.messages.at(-1)!.text).toContain('Há 2 equipamentos');
  });

  it('pede mais uma métrica e remove outra depois: continua um painel por interface', async () => {
    const { service } = setup(2);
    const first = await ask(service, PEDIDO);
    const more = await ask(service, 'Acrescente a potência óptica', first);
    expect(more.draft!.panels).toHaveLength(6);
    const less = await ask(service, 'Remova os descartes', more);
    expect(less.draft!.panels).toHaveLength(4);
    for (const panel of less.draft!.panels) expect(new Set(panel.queries.map((item) => item.target.interfaceId)).size).toBe(1);
  });

  it('a allowlist continua a ter exatamente as 10 ferramentas charts_*', () => {
    expect(AION_CHARTS_TOOL_NAMES).toHaveLength(10);
    expect(AION_CHARTS_TOOL_NAMES.every((name) => name.startsWith('charts_'))).toBe(true);
  });
});
