/**
 * Templates embutidos do módulo GRÁFICOS (F3a): somente leitura, sem persistência.
 * Todos passam por `validateChartDashboard` nos testes, como qualquer outro dashboard.
 */
import { CHART_DASHBOARD_SCHEMA_VERSION, type ChartDashboardDefinition } from './chart-dashboard';

export const CHART_DASHBOARD_TEMPLATES: readonly ChartDashboardDefinition[] = [
  {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: 'interface-visao-geral',
    title: 'Interface — visão geral',
    description: 'Tráfego, utilização, erros, descartes e potência óptica de uma ou mais interfaces (até 8 para comparar).',
    tags: ['interface', 'tráfego', 'óptica'],
    readOnly: true,
    time: { from: 'now-24h', to: 'now' },
    refresh: null,
    variables: [
      { name: 'site', label: 'POP' },
      { name: 'device', label: 'Equipamento' },
      { name: 'interface', label: 'Interfaces', multi: true },
    ],
    panels: [
      {
        id: 'trafego',
        type: 'timeseries',
        title: 'Tráfego RX / TX',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [
          { refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
          { refId: 'TX', metric: 'interface.traffic.tx_bps', target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
        ],
      },
      {
        id: 'utilizacao',
        type: 'timeseries',
        title: 'Utilização',
        gridPos: { x: 0, y: 8, w: 12, h: 7 },
        queries: [
          { refId: 'RX', metric: 'interface.utilization.rx_percent', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
          { refId: 'TX', metric: 'interface.utilization.tx_percent', target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
        ],
      },
      {
        id: 'erros-descartes',
        type: 'timeseries',
        title: 'Erros e descartes',
        gridPos: { x: 12, y: 8, w: 12, h: 7 },
        queries: [
          { refId: 'ERX', metric: 'interface.errors.rx', target: { interfaceId: '$interface' }, legend: 'Erros RX {{target}}' },
          { refId: 'ETX', metric: 'interface.errors.tx', target: { interfaceId: '$interface' }, legend: 'Erros TX {{target}}' },
          { refId: 'DRX', metric: 'interface.discards.rx', target: { interfaceId: '$interface' }, legend: 'Descartes RX {{target}}' },
          { refId: 'DTX', metric: 'interface.discards.tx', target: { interfaceId: '$interface' }, legend: 'Descartes TX {{target}}' },
        ],
      },
      {
        id: 'optica',
        type: 'timeseries',
        title: 'Potência óptica',
        description: 'Mínimo de cada intervalo: evidencia degradação.',
        gridPos: { x: 0, y: 15, w: 24, h: 7 },
        queries: [
          { refId: 'ORX', metric: 'interface.optical.rx_dbm', target: { interfaceId: '$interface' }, legend: 'RX {{target}}' },
          { refId: 'OTX', metric: 'interface.optical.tx_dbm', target: { interfaceId: '$interface' }, legend: 'TX {{target}}' },
        ],
      },
    ],
  },
  {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: 'equipamento-saude',
    title: 'Equipamento — saúde',
    description: 'Uptime com histórico; CPU e PPPoE como valor atual (a coleta não grava histórico deles).',
    tags: ['equipamento', 'pppoe'],
    readOnly: true,
    time: { from: 'now-7d', to: 'now' },
    refresh: '1m',
    variables: [
      { name: 'site', label: 'POP' },
      { name: 'device', label: 'Equipamento' },
    ],
    panels: [
      {
        id: 'cpu',
        type: 'stat',
        title: 'CPU',
        gridPos: { x: 0, y: 0, w: 6, h: 4 },
        queries: [{ refId: 'CPU', metric: 'device.cpu.percent', target: { deviceId: '$device' } }],
      },
      {
        id: 'ppp-atual',
        type: 'stat',
        title: 'PPPoE online',
        gridPos: { x: 6, y: 0, w: 6, h: 4 },
        queries: [{ refId: 'PPP', metric: 'device.ppp.online', target: { deviceId: '$device' } }],
      },
      {
        id: 'uptime',
        type: 'timeseries',
        title: 'Uptime',
        description: 'Uma queda brusca indica reinício do equipamento.',
        gridPos: { x: 12, y: 0, w: 12, h: 8 },
        queries: [{ refId: 'UP', metric: 'device.uptime.seconds', target: { deviceId: '$device' }, legend: 'Uptime' }],
      },
      {
        id: 'ppp-historico',
        type: 'timeseries',
        title: 'PPPoE online — histórico',
        gridPos: { x: 0, y: 4, w: 12, h: 8 },
        queries: [{ refId: 'PPH', metric: 'device.ppp.online_history', target: { deviceId: '$device' }, legend: 'Sessões' }],
      },
    ],
  },
  {
    schemaVersion: CHART_DASHBOARD_SCHEMA_VERSION,
    uid: 'bgp-sessoes',
    title: 'BGP — sessões',
    description: 'Prefixos recebidos e disponibilidade de sessões BGP (até 8 peers para comparar).',
    tags: ['bgp'],
    readOnly: true,
    time: { from: 'now-7d', to: 'now' },
    refresh: null,
    variables: [
      { name: 'site', label: 'POP' },
      { name: 'device', label: 'Equipamento' },
      { name: 'bgpPeer', label: 'Peers BGP', multi: true },
    ],
    panels: [
      {
        id: 'prefixos',
        type: 'timeseries',
        title: 'Prefixos recebidos',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        queries: [{ refId: 'PFX', metric: 'bgp.peer.received_prefixes', target: { bgpPeerId: '$bgpPeer' }, legend: '{{target}}' }],
      },
      {
        id: 'estabelecida',
        type: 'timeseries',
        title: 'Sessão estabelecida (% do intervalo)',
        gridPos: { x: 0, y: 8, w: 24, h: 7 },
        queries: [{ refId: 'EST', metric: 'bgp.peer.established_percent', target: { bgpPeerId: '$bgpPeer' }, legend: '{{target}}' }],
      },
    ],
  },
];

export function findChartDashboardTemplate(uid: string): ChartDashboardDefinition | null {
  return CHART_DASHBOARD_TEMPLATES.find((template) => template.uid === uid) ?? null;
}
