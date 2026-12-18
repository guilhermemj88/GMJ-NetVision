/**
 * Portas do módulo GRÁFICOS: de onde vêm as séries (`ChartSeriesSource`) e os alvos/variáveis (`ChartInventory`).
 * Cada método de série devolve intervalos já agregados no banco (no máximo alguns milhares de linhas) e SÓ intervalos com dado.
 */
import type { ChartResolveRequest, ChartResolveResponse } from '@gmj/shared';

export interface ChartWindow {
  /** Início (inclusive), alinhado ao intervalo. */
  fromMs: number;
  /** Fim (exclusivo). */
  toMs: number;
  bucketMs: number;
  /** Origem do alinhamento (ms). */
  originMs: number;
}

export interface TrafficBucket {
  t: number;
  samples: number;
  /** Nulos quando o intervalo tem apenas métricas não-tráfego (erros/descartes) preservadas pela quarentena. */
  rxAvg: number | null;
  rxMin: number | null;
  rxMax: number | null;
  txAvg: number | null;
  txMin: number | null;
  txMax: number | null;
  rxErrors: number;
  txErrors: number;
  rxDiscards: number;
  txDiscards: number;
}

export interface TrafficHourlyResult {
  buckets: TrafficBucket[];
  skipped: Array<{ fromMs: number; toMs: number }>;
}

/** Série própria de uma interface virtual (RX/TX calculados por amostra/bucket). */
export interface VirtualTrafficBucket {
  t: number;
  samples: number;
  rxAvg: number | null;
  rxMin: number | null;
  rxMax: number | null;
  txAvg: number | null;
  txMin: number | null;
  txMax: number | null;
}

export interface VirtualTrafficResult {
  buckets: VirtualTrafficBucket[];
  skipped: Array<{ fromMs: number; toMs: number }>;
}

export interface GaugeBucket {
  t: number;
  /** Amostras com valor não nulo desta coluna. */
  samples: number;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export interface OpticalBucket {
  t: number;
  rx: GaugeBucket;
  tx: GaugeBucket;
}

export interface BgpBucket {
  t: number;
  samples: number;
  prefixes: GaugeBucket;
  /** Percentual de amostras Established (0–100). */
  establishedPercent: number;
}

export interface ChartSeriesSource {
  /** Amostras originais de tráfego (até 7 dias), agregadas no banco. */
  trafficRaw(interfaceId: string, window: ChartWindow): Promise<TrafficBucket[]>;
  /** Agregados horários (History + Trends) via leitor existente. */
  trafficHourly(interfaceId: string, window: ChartWindow): Promise<TrafficHourlyResult>;
  optical(interfaceId: string, window: ChartWindow): Promise<OpticalBucket[]>;
  bgpPeer(peerId: string, window: ChartWindow): Promise<BgpBucket[]>;
  deviceUptime(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]>;
  pppOnlineHistory(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]>;
  /** Amostras próprias da interface virtual (histórico bruto persistido). */
  virtualTrafficRaw?(virtualInterfaceId: string, window: ChartWindow): Promise<VirtualTrafficResult>;
  /** Agregados horários próprios da interface virtual (histórico antigo aproximado). */
  virtualTrafficHourly?(virtualInterfaceId: string, window: ChartWindow): Promise<VirtualTrafficResult>;
  capabilities(): Promise<ChartSourceCapabilities>;
}

export interface ChartSourceCapabilities {
  /** Tabelas de agregados horários + livro-razão presentes. */
  hourlyTraffic: boolean;
  /** Tabela `PppoeOnlineSample` presente (migration aplicada). */
  pppoeHistoryTable: boolean;
  /** Fonte de demonstração (sem banco). */
  demo: boolean;
  /** Tabelas de interfaces virtuais presentes e consulta disponível. */
  virtualInterfaces?: boolean;
}

export interface VirtualInterfaceTarget {
  id: string;
  name: string;
  description: string | null;
  cadenceSeconds: number;
  revisionVersion: number;
  enabled: boolean;
  archived: boolean;
  membersExpected: number;
  state: string;
  fresh: boolean;
  lastSampleAt: string | null;
  lastCompleteBucketStart: string | null;
  membersPresent: number | null;
  alignedMembers: number | null;
  sourceQuality: 'COMPLETE' | 'ALIGNED' | 'HOURLY_APPROX' | null;
}

export interface ChartVirtualInterfaceLookup {
  getQueryTarget(id: string): Promise<VirtualInterfaceTarget | null>;
}

export interface InterfaceTarget {
  id: string;
  name: string;
  alias: string | null;
  description?: string | null;
  deviceDisplayName?: string | null;
  speedBps: number | null;
  deviceId: string;
  hostname: string;
  site: string | null;
}

export interface DeviceTarget {
  id: string;
  hostname: string;
  displayName: string | null;
  site: string | null;
  vendor: string | null;
  model: string | null;
  cpuPercent: number | null;
  lastPollingAt: Date | null;
  pppSupported: boolean;
  pppOnline: number | null;
  pppUpdatedAt: Date | null;
}

export interface BgpPeerTarget {
  id: string;
  peerAddress: string;
  description: string | null;
  deviceId: string;
  hostname: string;
  site: string | null;
}

export interface PageRequest {
  q?: string;
  limit: number;
  offset: number;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface ChartInventory {
  getInterface(id: string): Promise<InterfaceTarget | null>;
  getDevice(id: string): Promise<DeviceTarget | null>;
  getBgpPeer(id: string): Promise<BgpPeerTarget | null>;
  listSites(page: PageRequest): Promise<Page<{ site: string; devices: number }>>;
  listHosts(page: PageRequest & { site?: string; ids?: string[] }): Promise<Page<DeviceTarget>>;
  listInterfaces(page: PageRequest & { deviceIds: string[]; ids?: string[] }): Promise<Page<InterfaceTarget>>;
  listBgpPeers(page: PageRequest & { deviceIds: string[]; ids?: string[] }): Promise<Page<BgpPeerTarget>>;
}

/**
 * Resolve seletores declarativos (hostname/interface) para IDs reais do inventário da operadora autenticada.
 * Usado por catálogos declarativos (ex.: aba CLIENTES); nunca aceita SQL nem identificadores de outra instalação.
 */
export interface ChartResolver {
  resolve(request: ChartResolveRequest): Promise<ChartResolveResponse>;
}
