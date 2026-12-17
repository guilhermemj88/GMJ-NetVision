/**
 * Catálogo declarativo da aba CLIENTES.
 *
 * Nenhum ID de banco é fixado aqui: os painéis declaram seletores (hostname/interface) e o catálogo de cada operadora
 * é resolvido contra o inventário real da instalação autenticada (POST /api/charts/v1/resolve). O motor de renderização
 * (ClientsWorkspace, ChartPanel, ClientsGauge) não conhece IMPLANTAR nem o Grafana.
 */
import type {
  ChartMetricId,
  ChartPanelAggregate,
  ChartPanelDefinition,
  ChartPanelQuery,
  ChartRefreshInterval,
  ChartResolveResponse,
  ChartResolvedDevice,
  ChartResolvedInterface,
  ChartSumAggregateMetricId,
} from '@gmj/shared';

export type ClientsCompatibility = 'FULL' | 'PARTIAL' | 'DEPENDENT';
export type ClientsPanelKind = 'timeseries' | 'stat' | 'gauge' | 'status' | 'unavailable';
export type ClientsSection = 'summary' | 'top' | 'links' | 'footer' | 'row48';

export interface ClientsInterfaceSelector {
  host: string;
  interface: string;
}

export interface ClientsInterfaceQuerySpec {
  refId: string;
  metric: ChartMetricId;
  kind: 'interface';
  host: string;
  interface: string;
  reducer?: 'avg' | 'min' | 'max' | 'sum' | 'last';
  legend?: string;
}

export interface ClientsDeviceQuerySpec {
  refId: string;
  metric: ChartMetricId;
  kind: 'device';
  host: string;
  reducer?: 'avg' | 'min' | 'max' | 'sum' | 'last';
  legend?: string;
}

export type ClientsQuerySpec = ClientsInterfaceQuerySpec | ClientsDeviceQuerySpec;

export interface ClientsAggregateSpec {
  refId: string;
  operation: 'sum';
  metric: ChartSumAggregateMetricId;
  sources: ClientsInterfaceSelector[];
  reducer?: 'avg' | 'min' | 'max' | 'sum' | 'last';
  legend?: string;
}

export interface ClientsGaugeThreshold {
  value?: number | null;
  color: string;
}

export interface ClientsGaugeSpec {
  /** Limite superior da barra (bps); ausente/null = escala automática pelo valor atual. */
  max?: number | null;
  thresholds: ClientsGaugeThreshold[];
}

export interface ClientsStatusTarget {
  kind: 'interface' | 'device';
  host: string;
  interface?: string;
}

export interface ClientsPanelSpec {
  id: string;
  title: string;
  section: ClientsSection;
  kind: ClientsPanelKind;
  order: number;
  /** Colunas da grade de 24 (12 = meia largura; 24 = largura total). */
  span: number;
  /** Altura mínima em linhas de 34 px do ChartPanel. */
  height: number;
  compatibility: ClientsCompatibility;
  limitation?: string;
  description?: string;
  queries?: ClientsQuerySpec[];
  aggregates?: ClientsAggregateSpec[];
  gauge?: ClientsGaugeSpec;
  /** Para painéis de status da linha recolhida. */
  statusTargets?: ClientsStatusTarget[];
  /** Motivo exibido em painéis indisponíveis. */
  unavailableReason?: string;
  /** Indica o indicador atual de PPPoE (linha recolhida). */
  pppoe?: boolean;
}

export interface ClientsCatalog {
  operator: string;
  title: string;
  description?: string;
  defaults: { time: { from: string; to: string }; refresh: ChartRefreshInterval | null };
  /** Equipamento do indicador atual de clientes PPPoE conectados. */
  pppoeHost?: string;
  panels: ClientsPanelSpec[];
  row48: ClientsPanelSpec[];
  pending: ClientsPanelSpec[];
}

export interface ResolvedClientsPanel {
  spec: ClientsPanelSpec;
  /** Definição pronta para o ChartPanel (queries/agregados com IDs reais). */
  chartPanel?: ChartPanelDefinition;
  gauge?: ClientsGaugeSpec & { panel: ChartPanelDefinition };
  status?: Array<{
    kind: 'interface' | 'device';
    label: string;
    operStatus?: string;
    adminStatus?: string;
    speedBps?: number | null;
    rxPowerDbm?: number | null;
    txPowerDbm?: number | null;
    opticalUpdatedAt?: string | null;
    deviceStatus?: string;
    lastPollingAt?: string | null;
    pppOnline?: number | null;
    pppUpdatedAt?: string | null;
  }>;
  missing?: string[];
}

export interface ResolvedClientsCatalog {
  operator: string;
  title: string;
  description?: string;
  defaults: ClientsCatalog['defaults'];
  panels: ResolvedClientsPanel[];
  top: ResolvedClientsPanel[];
  links: ResolvedClientsPanel[];
  footer: ResolvedClientsPanel[];
  summary: ResolvedClientsPanel[];
  row48: ResolvedClientsPanel[];
  pending: Array<{ id: string; title: string; compatibility: ClientsCompatibility; limitation: string; section: ClientsSection }>;
  pppoeDeviceId: string | null;
  resolve: ChartResolveResponse;
  resolvedAt: string;
}

const keyOf = (host: string, name: string) => `${host}\u0000${name}`;

export function clientsCatalogFor(operator: string, catalogs: Readonly<Record<string, ClientsCatalog>>): ClientsCatalog | null {
  return catalogs[operator.trim().toUpperCase()] ?? null;
}

export function clientsCatalogSelectors(catalog: ClientsCatalog): { devices: string[]; interfaces: ClientsInterfaceSelector[] } {
  const devices = new Set<string>();
  const interfaces = new Map<string, ClientsInterfaceSelector>();
  const addDevice = (host: string) => {
    if (host) devices.add(host);
  };
  const addInterface = (selector: ClientsInterfaceSelector) => {
    if (!selector.host || !selector.interface) return;
    addDevice(selector.host);
    interfaces.set(keyOf(selector.host, selector.interface), selector);
  };
  if (catalog.pppoeHost) addDevice(catalog.pppoeHost);
  for (const panel of [...catalog.panels, ...catalog.row48]) {
    for (const query of panel.queries ?? []) {
      if (query.kind === 'interface') addInterface({ host: query.host, interface: query.interface });
      else addDevice(query.host);
    }
    for (const aggregate of panel.aggregates ?? []) {
      for (const source of aggregate.sources) addInterface(source);
    }
    for (const target of panel.statusTargets ?? []) {
      addDevice(target.host);
      if (target.kind === 'interface' && target.interface) addInterface({ host: target.host, interface: target.interface });
    }
  }
  return { devices: [...devices], interfaces: [...interfaces.values()] };
}

export function describeClientsLimitation(spec: ClientsPanelSpec): string {
  if (spec.limitation) return spec.limitation;
  if (spec.compatibility === 'DEPENDENT') return spec.unavailableReason ?? 'Funcionalidade ainda inexistente no NetVision.';
  if (spec.compatibility === 'PARTIAL') return 'Reprodução parcial: consulte a observação do painel.';
  return '';
}

export function resolveClientsCatalog(catalog: ClientsCatalog, resolution: ChartResolveResponse, resolvedAt = new Date().toISOString()): ResolvedClientsCatalog {
  const devices = new Map<string, ChartResolvedDevice>(resolution.devices.map((device) => [device.selector, device]));
  const interfaces = new Map<string, ChartResolvedInterface>(
    resolution.interfaces.map((item) => [keyOf(item.selector.hostname, item.selector.name), item]),
  );

  const resolvePanel = (spec: ClientsPanelSpec): ResolvedClientsPanel => {
    if (spec.kind === 'unavailable' || spec.compatibility === 'DEPENDENT') {
      return { spec, missing: [] };
    }
    if (spec.kind === 'status') {
      const status: NonNullable<ResolvedClientsPanel['status']> = [];
      const missing: string[] = [];
      for (const target of spec.statusTargets ?? []) {
        if (target.kind === 'interface') {
          const item = target.interface ? interfaces.get(keyOf(target.host, target.interface)) : undefined;
          if (!item) {
            missing.push(`${target.host} · ${target.interface ?? '(interface)'}`);
            continue;
          }
          status.push({
            kind: 'interface',
            label: `${item.hostname} · ${item.name}${item.alias ? ` (${item.alias})` : ''}`,
            operStatus: item.operStatus,
            adminStatus: item.adminStatus,
            speedBps: item.speedBps,
            rxPowerDbm: item.rxPowerDbm,
            txPowerDbm: item.txPowerDbm,
            opticalUpdatedAt: item.opticalUpdatedAt,
          });
        } else {
          const device = devices.get(target.host);
          if (!device) {
            missing.push(target.host);
            continue;
          }
          status.push({
            kind: 'device',
            label: device.displayName ? `${device.displayName} (${device.hostname})` : device.hostname,
            deviceStatus: device.status,
            lastPollingAt: device.lastPollingAt,
            pppOnline: device.pppOnline,
            pppUpdatedAt: device.pppUpdatedAt,
          });
        }
      }
      return { spec, status, ...(missing.length ? { missing } : {}) };
    }

    const queries: ChartPanelQuery[] = [];
    const aggregates: ChartPanelAggregate[] = [];
    const missing: string[] = [];
    for (const query of spec.queries ?? []) {
      if (query.kind === 'interface') {
        const item = interfaces.get(keyOf(query.host, query.interface));
        if (!item) {
          missing.push(`${query.host} · ${query.interface}`);
          continue;
        }
        queries.push({
          refId: query.refId,
          metric: query.metric,
          target: { interfaceId: item.id },
          ...(query.reducer ? { reducer: query.reducer } : {}),
          ...(query.legend ? { legend: query.legend } : {}),
        });
      } else {
        const device = devices.get(query.host);
        if (!device) {
          missing.push(query.host);
          continue;
        }
        queries.push({
          refId: query.refId,
          metric: query.metric,
          target: { deviceId: device.id },
          ...(query.reducer ? { reducer: query.reducer } : {}),
          ...(query.legend ? { legend: query.legend } : {}),
        });
      }
    }
    for (const aggregate of spec.aggregates ?? []) {
      const sources: Array<{ interfaceId: string }> = [];
      for (const source of aggregate.sources) {
        const item = interfaces.get(keyOf(source.host, source.interface));
        if (!item) {
          missing.push(`${source.host} · ${source.interface}`);
          continue;
        }
        sources.push({ interfaceId: item.id });
      }
      if (sources.length !== aggregate.sources.length || sources.length === 0) continue;
      aggregates.push({
        refId: aggregate.refId,
        operation: aggregate.operation,
        metric: aggregate.metric,
        sources,
        ...(aggregate.reducer ? { reducer: aggregate.reducer } : {}),
        ...(aggregate.legend ? { legend: aggregate.legend } : {}),
      });
    }

    if (missing.length > 0 || (queries.length === 0 && aggregates.length === 0)) {
      return { spec, missing };
    }
    const description = spec.description ?? spec.limitation;
    const chartPanel: ChartPanelDefinition = {
      id: spec.id,
      type: spec.kind === 'stat' ? 'stat' : 'timeseries',
      title: spec.title,
      ...(description ? { description } : {}),
      gridPos: { x: 0, y: spec.order, w: spec.span, h: spec.height },
      queries,
      ...(aggregates.length ? { aggregates } : {}),
    };
    if (spec.kind === 'gauge') {
      return {
        spec,
        gauge: { ...(spec.gauge ?? { max: null, thresholds: [] }), panel: chartPanel },
      };
    }
    return { spec, chartPanel };
  };

  const summary: ResolvedClientsPanel[] = [];
  const top: ResolvedClientsPanel[] = [];
  const links: ResolvedClientsPanel[] = [];
  const footer: ResolvedClientsPanel[] = [];
  for (const spec of catalog.panels) {
    const resolved = resolvePanel(spec);
    if (spec.section === 'summary') summary.push(resolved);
    else if (spec.section === 'top') top.push(resolved);
    else if (spec.section === 'footer') footer.push(resolved);
    else links.push(resolved);
  }
  const pppoeDevice = catalog.pppoeHost ? devices.get(catalog.pppoeHost) ?? null : null;
  return {
    operator: resolution.operator || catalog.operator,
    title: catalog.title,
    ...(catalog.description ? { description: catalog.description } : {}),
    defaults: catalog.defaults,
    panels: catalog.panels.map(resolvePanel),
    summary,
    top,
    links,
    footer,
    row48: catalog.row48.map(resolvePanel),
    pending: catalog.pending.map((spec) => ({
      id: spec.id,
      title: spec.title,
      compatibility: spec.compatibility,
      limitation: describeClientsLimitation(spec),
      section: spec.section,
    })),
    pppoeDeviceId: pppoeDevice?.id ?? null,
    resolve: resolution,
    resolvedAt,
  };
}
