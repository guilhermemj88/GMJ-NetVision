'use client';

import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Users } from 'lucide-react';
import {
  resolveChartTimeRange,
  type BgpFlapSummaryDto,
  type ChartDashboardTime,
  type ChartPanelDefinition,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { fetchChartCatalog, resolveChartEntities } from '@/lib/charts-api';
import { fetchBgpPeers, fetchFlapSummary } from '@/lib/uplinks-api';
import { ClientsPppoeCard } from '../clients/clients-pppoe-card';
import { UPLINKS_BGP_PROFILES, UPLINKS_PRIMARY_HOST_ORDER } from '../uplinks/catalogs/implantar';
import {
  buildUplinksSessions,
  formatAgeSeconds,
  formatBps,
  formatPrefixCount,
  resolveUplinksGroups,
  resolveUplinksLinks,
  summarizeUplinks,
  uplinksResolveSelectors,
  type UplinksBgpProfile,
  type UplinksSession,
} from '../uplinks/uplinks-model';
import { UplinksLinkCard } from '../uplinks/uplinks-link-card';
import { UplinksSessionTable, type UplinksHistoryPeriod } from '../uplinks/uplinks-session-table';
import '../clients/clients.css';
import '../uplinks/uplinks.css';

const ROW_HEIGHT = 34;

function historyPeriodFor(rangeMs: number): UplinksHistoryPeriod {
  if (rangeMs <= 60 * 60_000) return '1h';
  if (rangeMs <= 6 * 60 * 60_000) return '6h';
  if (rangeMs <= 24 * 60 * 60_000) return '24h';
  return '7d';
}

function formatStamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function statusTone(status: string | null | undefined): string {
  const value = (status ?? 'UNKNOWN').toUpperCase();
  if (value === 'UP' || value === 'ESTABLISHED' || value === 'OK') return 'is-up';
  if (value === 'DOWN' || value === 'DISABLED') return 'is-down';
  return 'is-warn';
}

export interface DashboardWidgetProps {
  panel: ChartPanelDefinition;
  time: ChartDashboardTime;
  refreshMs: number | null;
  flow?: { span: number; newRow: boolean } | null;
  menu?: ReactNode;
}

interface UplinksLive {
  profile: UplinksBgpProfile | null;
  sessions: UplinksSession[];
  groups: ReturnType<typeof resolveUplinksGroups>['groups'];
  flapByPeer: Map<string, BgpFlapSummaryDto>;
  loading: boolean;
  error: string | null;
  flapError: boolean;
}

function useUplinksLive(operator: string | null, time: ChartDashboardTime, refreshMs: number | null): UplinksLive {
  const profile = operator ? UPLINKS_BGP_PROFILES[operator.trim().toUpperCase()] ?? null : null;
  const range = resolveChartTimeRange(time, Date.now());
  const rangeMs = range.ok ? Math.max(60_000, range.toMs - range.fromMs) : 24 * 60 * 60_000;
  const flapHours = Math.min(168, Math.max(1, Math.ceil(rangeMs / 3_600_000)));
  const peersQuery = useQuery({
    queryKey: ['uplinks', 'peers', operator],
    enabled: Boolean(profile),
    queryFn: ({ signal }) => fetchBgpPeers(signal),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    retry: false,
  });
  const peers = useMemo(() => (peersQuery.data ? peersQuery.data.devices.flatMap((device) => device.peers) : []), [peersQuery.data]);
  const sessions = useMemo(
    () => (peersQuery.data && profile ? buildUplinksSessions(peers, profile, Date.now(), UPLINKS_PRIMARY_HOST_ORDER) : []),
    [peersQuery.data, peers, profile],
  );
  const grouped = useMemo(
    () => (peersQuery.data && profile ? resolveUplinksGroups(profile, sessions) : { sessions: [], groups: [] }),
    [peersQuery.data, profile, sessions],
  );
  const selectors = useMemo(() => uplinksResolveSelectors(grouped.groups), [grouped.groups]);
  const selectorsKey = useMemo(() => selectors.interfaces.map((item) => `${item.hostname}::${item.name}`).sort().join('|'), [selectors.interfaces]);
  const resolveQuery = useQuery({
    queryKey: ['uplinks', 'resolve', operator, selectorsKey],
    enabled: Boolean(peersQuery.data && profile && selectors.interfaces.length > 0),
    queryFn: ({ signal }) => resolveChartEntities({ devices: selectors.devices, interfaces: selectors.interfaces }, signal),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const groups = useMemo(
    () => (resolveQuery.data ? resolveUplinksLinks(grouped.groups, resolveQuery.data) : grouped.groups),
    [grouped.groups, resolveQuery.data],
  );
  const flapQuery = useQuery({
    queryKey: ['uplinks', 'flaps', operator, flapHours],
    enabled: Boolean(peersQuery.data),
    queryFn: ({ signal }) => fetchFlapSummary(flapHours, signal),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    retry: false,
  });
  const flapByPeer = useMemo(() => {
    const map = new Map<string, BgpFlapSummaryDto>();
    for (const item of flapQuery.data?.peers ?? []) map.set(item.peerId, item);
    return map;
  }, [flapQuery.data]);
  return {
    profile,
    sessions,
    groups,
    flapByPeer,
    loading: peersQuery.isLoading || resolveQuery.isLoading,
    error: peersQuery.error ? (peersQuery.error instanceof Error ? peersQuery.error.message : 'Erro desconhecido.') : null,
    flapError: Boolean(flapQuery.error),
  };
}

const UplinksLiveContext = createContext<UplinksLive | null>(null);

const EMPTY_UPLINKS_LIVE: UplinksLive = {
  profile: null,
  sessions: [],
  groups: [],
  flapByPeer: new Map(),
  loading: true,
  error: null,
  flapError: false,
};

export function UplinksLiveProvider({
  enabled,
  time,
  refreshMs,
  children,
}: {
  enabled: boolean;
  time: ChartDashboardTime;
  refreshMs: number | null;
  children: ReactNode;
}) {
  const catalog = useQuery({
    queryKey: ['charts', 'catalog'],
    enabled,
    queryFn: ({ signal }) => fetchChartCatalog(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const operator = enabled ? catalog.data?.operator ?? null : null;
  const live = useUplinksLive(operator, time, refreshMs);
  return <UplinksLiveContext.Provider value={live}>{children}</UplinksLiveContext.Provider>;
}

function ClientsStatusWidget({ panel }: { panel: ChartPanelDefinition }) {
  const targets = panel.widget?.targets ?? [];
  const devices = useMemo(() => targets.filter((target) => target.kind === 'device').map((target) => target.host), [targets]);
  const interfaces = useMemo(
    () => targets.filter((target) => target.kind === 'interface' && target.interface).map((target) => ({ hostname: target.host, name: target.interface! })),
    [targets],
  );
  const resolveQuery = useQuery({
    queryKey: ['charts', 'widgets', 'resolve', JSON.stringify(targets)],
    enabled: targets.length > 0,
    queryFn: ({ signal }) => resolveChartEntities({ devices, interfaces }, signal),
    staleTime: 60_000,
    retry: false,
  });
  if (targets.length === 0) return <p className="charts-empty">Nenhum alvo de status configurado neste widget.</p>;
  if (resolveQuery.isLoading) return <p className="charts-empty">Carregando status do inventário…</p>;
  if (resolveQuery.error) {
    return (
      <p className="charts-notice charts-notice--warn" role="alert">
        <AlertTriangle size={12} /> Não foi possível consultar o inventário.
      </p>
    );
  }
  const data = resolveQuery.data;
  return (
    <ul className="clients-status-card__values">
      {targets.map((target, index) => {
        if (target.kind === 'interface') {
          const item = data?.interfaces.find((entry) => entry.hostname === target.host && entry.name === target.interface);
          return (
            <li key={`${target.host}-${target.interface ?? index}`}>
              <span className="clients-status-card__label">{item ? `${item.hostname} · ${item.name}` : `${target.host} · ${target.interface ?? ''}`}</span>
              <span className={`clients-status-pill ${statusTone(item?.operStatus)}`}>{item?.operStatus ?? 'UNKNOWN'}</span>
              <span className="clients-status-card__detail">
                {item
                  ? [item.speedBps ? formatBps(item.speedBps) : null, item.rxPowerDbm !== null ? `RX ${item.rxPowerDbm.toFixed(2)} dBm` : null, item.txPowerDbm !== null ? `TX ${item.txPowerDbm.toFixed(2)} dBm` : null]
                      .filter(Boolean)
                      .join(' · ') || 'sem leitura óptica'
                  : 'não encontrado no inventário desta operadora'}
              </span>
            </li>
          );
        }
        const device = data?.devices.find((entry) => entry.hostname === target.host);
        return (
          <li key={`${target.host}-${index}`}>
            <span className="clients-status-card__label">{target.host}</span>
            <span className={`clients-status-pill ${statusTone(device?.status)}`}>{device?.status ?? 'UNKNOWN'}</span>
            <span className="clients-status-card__detail">
              {[
                device?.pppOnline !== null && device?.pppOnline !== undefined ? `${device.pppOnline.toLocaleString('pt-BR')} PPPoE` : null,
                device?.lastPollingAt ? `poll ${formatStamp(device.lastPollingAt)}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'status atual do equipamento'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ClientsPendingWidget({ panel }: { panel: ChartPanelDefinition }) {
  const { user } = useAuth();
  if (user?.role !== 'ADMIN') return null;
  const items = panel.widget?.items ?? [];
  return (
    <div className="clients-pending__scroll">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Painel</th>
            <th>Seção</th>
            <th>Classe</th>
            <th>Motivo / limitação</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>{item.id}</td>
              <td>{item.title}</td>
              <td>{item.section ?? '—'}</td>
              <td>{item.compatibility === 'PARTIAL' ? 'Parcial' : 'Indisponível'}</td>
              <td>{item.limitation ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UplinksSummaryWidget({ panel: _panel, live }: { panel: ChartPanelDefinition; live: UplinksLive }) {
  if (live.error) {
    return (
      <div className="charts-blocking" role="alert">
        <AlertTriangle size={16} />
        <strong>Não foi possível consultar o inventário BGP</strong>
        <span>{live.error}</span>
      </div>
    );
  }
  if (live.loading) return <p className="charts-empty">Carregando inventário BGP…</p>;
  const summary = summarizeUplinks(live.sessions);
  return (
    <div className="uplinks-summary" aria-label="Resumo geral da borda BGP">
      <div className="uplinks-summary__card">
        <span>Endpoints externos</span>
        <strong>{summary.endpoints}</strong>
        <small>{summary.observations} sessões observadas (múltiplos roteadores correlacionados)</small>
      </div>
      <div className="uplinks-summary__card is-up">
        <span>Estabelecidas saudáveis</span>
        <strong>{summary.healthy}</strong>
        <small>Established com amostra recente</small>
      </div>
      <div className="uplinks-summary__card is-warn">
        <span>Established sem coleta recente</span>
        <strong>{summary.establishedUnverified}</strong>
        <small>Não exibidas como saudáveis</small>
      </div>
      <div className="uplinks-summary__card is-down">
        <span>Sessões caídas</span>
        <strong>{summary.downFresh + summary.downUnverified}</strong>
        <small>{summary.downFresh} com coleta recente · {summary.downUnverified} desatualizadas</small>
      </div>
      <div className="uplinks-summary__card">
        <span>Prefixos recebidos</span>
        <strong>{formatPrefixCount(summary.prefixTotal)}</strong>
        <small>{summary.endpointsWithPrefixes} endpoint(s) canônico(s) com amostra recente, sem dupla contagem</small>
      </div>
      <div className="uplinks-summary__card">
        <span>IPv4 / IPv6 (endpoints)</span>
        <strong>{summary.byFamily.IPV4} / {summary.byFamily.IPV6}</strong>
        <small>{live.groups.length} grupos · {summary.byCategory.IX_ROUTE_SERVER} route server(s) · {summary.byCategory.PNI} PNI(s)</small>
      </div>
      <div className="uplinks-summary__card">
        <span>Qualidade e frescor</span>
        <strong>{summary.qualityIssues}</strong>
        <small>{summary.staleObservations} desatualizada(s) · {summary.neverPolled} sem lastPollingAt · {summary.byCategory.INTERNAL} peer(s) interno(s)</small>
      </div>
    </div>
  );
}

function UplinksSessionsWidget({
  panel,
  live,
  time,
}: {
  panel: ChartPanelDefinition;
  live: UplinksLive;
  time: ChartDashboardTime;
}) {
  if (live.error) return <p className="charts-notice charts-notice--warn" role="alert">Inventário BGP indisponível: {live.error}</p>;
  if (live.loading) return <p className="charts-empty">Carregando sessões BGP…</p>;
  const widget = panel.widget;
  const range = resolveChartTimeRange(time, Date.now());
  const period = historyPeriodFor(range.ok ? Math.max(60_000, range.toMs - range.fromMs) : 24 * 60 * 60_000);
  const scope = widget?.scope;
  const groupId = widget?.groupId;
  const sessions = scope === 'internal'
    ? live.sessions.filter((session) => session.classification.category === 'INTERNAL')
    : live.groups.find((group) => group.spec.id === groupId)?.sessions ?? [];
  if (sessions.length === 0) {
    return (
      <div className="uplinks-unavailable" role="status">
        <AlertTriangle size={15} />
        <span>
          {scope === 'internal'
            ? 'Nenhum peer interno/iBGP localizado no inventário coletado.'
            : groupId
              ? 'Nenhuma sessão BGP localizada para este grupo no inventário coletado.'
              : 'Widget sem grupo BGP configurado.'}
        </span>
      </div>
    );
  }
  return (
    <UplinksSessionTable
      sessions={sessions}
      flapByPeer={live.flapByPeer}
      period={period}
    />
  );
}

function UplinksLinksWidget({ panel, live }: { panel: ChartPanelDefinition; live: UplinksLive }) {
  if (live.error) return <p className="charts-notice charts-notice--warn" role="alert">Inventário BGP indisponível: {live.error}</p>;
  if (live.loading) return <p className="charts-empty">Carregando enlaces…</p>;
  const group = live.groups.find((item) => item.spec.id === panel.widget?.groupId);
  if (!group) return <p className="charts-empty">Grupo de enlaces não localizado no inventário desta operadora.</p>;
  if (group.links.length === 0) {
    return (
      <div className="uplinks-unavailable" role="status">
        <AlertTriangle size={15} />
        <span>{group.spec.sessionsUnavailableReason ?? 'Nenhum enlace declarado para este grupo.'}</span>
      </div>
    );
  }
  return (
    <div className="uplinks-links-grid">
      {group.links.map((link) => (
        <UplinksLinkCard key={link.spec.id} link={link} />
      ))}
    </div>
  );
}

function UplinksQualityWidget({ live }: { live: UplinksLive }) {
  const { user } = useAuth();
  if (user?.role !== 'ADMIN') return null;
  const sessions = live.sessions.filter((session) => session.classification.category !== 'INTERNAL' && session.flags.length > 0);
  if (live.loading) return <p className="charts-empty">Carregando qualidade BGP…</p>;
  if (sessions.length === 0) return <p className="charts-empty">Nenhum alerta de qualidade BGP no inventário atual.</p>;
  return (
    <div className="uplinks-admin__scroll">
      <table>
        <thead>
          <tr>
            <th>Equipamento / peer</th>
            <th>Estado</th>
            <th>Qualidade</th>
          </tr>
        </thead>
        <tbody>
          {sessions.slice(0, 120).map((session) => (
            <tr key={session.peerId}>
              <td>{session.hostname} · {session.peerAddress}</td>
              <td>{session.state} · {session.freshness}</td>
              <td>{session.flags.join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sessions.length > 120 ? <p className="uplinks-session__muted">Exibindo 120 de {sessions.length} sessões com alerta.</p> : null}
    </div>
  );
}

export function DashboardWidget({ panel, time, refreshMs, flow = null, menu = null }: DashboardWidgetProps) {
  const widget = panel.widget;
  const live = useContext(UplinksLiveContext) ?? EMPTY_UPLINKS_LIVE;
  const variables: Record<string, number> = flow
    ? { '--panel-span': flow.span }
    : { '--panel-x': panel.gridPos.x + 1, '--panel-w': panel.gridPos.w, '--panel-y': panel.gridPos.y + 1, '--panel-h': panel.gridPos.h };
  const style = { ...(variables as CSSProperties), minHeight: panel.gridPos.h * ROW_HEIGHT };
  if (!widget) return null;
  return (
    <section
      className={`charts-panel charts-panel--widget${flow ? ` charts-panel--flow${flow.newRow ? ' charts-panel--new-row' : ''}` : ''}`}
      style={style}
      data-panel-id={panel.id}
    >
      <header className="charts-panel__header">
        <div className="charts-panel__titles">
          <h3>{panel.title}</h3>
          {panel.description ? <p className="charts-panel__identity" title={panel.description}>{panel.description}</p> : null}
        </div>
        {menu && <div className="charts-panel__menu-slot">{menu}</div>}
      </header>
      <div className="charts-panel__body charts-widget__body">
        {widget.kind === 'clients-pppoe' ? (
          widget.deviceId ? (
            <ClientsPppoeCard deviceId={widget.deviceId} {...(widget.hostName ? { hostName: widget.hostName } : {})} refreshMs={refreshMs} />
          ) : (
            <p className="charts-empty"><Users size={13} /> Equipamento BRAS indisponível no inventário desta operadora.</p>
          )
        ) : widget.kind === 'clients-status' ? (
          <ClientsStatusWidget panel={panel} />
        ) : widget.kind === 'clients-pending' ? (
          <ClientsPendingWidget panel={panel} />
        ) : widget.kind === 'uplinks-summary' ? (
          <UplinksSummaryWidget panel={panel} live={live} />
        ) : widget.kind === 'uplinks-links' ? (
          <UplinksLinksWidget panel={panel} live={live} />
        ) : widget.kind === 'uplinks-sessions' ? (
          <UplinksSessionsWidget panel={panel} live={live} time={time} />
        ) : widget.kind === 'uplinks-quality' ? (
          <UplinksQualityWidget live={live} />
        ) : (
          <p className="charts-empty">Widget não reconhecido.</p>
        )}
      </div>
    </section>
  );
}
