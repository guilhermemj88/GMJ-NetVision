'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Clock3, Maximize2, RefreshCw, Undo2, X } from 'lucide-react';
import {
  CHART_REFRESH_INTERVALS,
  isRelativeChartTime,
  resolveChartTimeRange,
  type BgpDashboardResponse,
  type BgpFlapSummaryDto,
  type BgpFlapSummaryResponse,
  type ChartDashboardTime,
  type ChartPanelDefinition,
  type ChartRefreshInterval,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { describeChartsError, fetchChartCatalog, resolveChartEntities } from '@/lib/charts-api';
import { ChartPanel } from '../charts/chart-panel';
import { ChartTimePicker } from '../charts/chart-time-picker';
import '../charts/charts.css';
import { UPLINKS_BGP_PROFILES } from './catalogs/implantar';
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
  type UplinksResolvedGroup,
  type UplinksResolvedLink,
  type UplinksSession,
} from './uplinks-model';
import { buildAllUplinksPanels, type UplinksGroupPanels } from './uplinks-panels';
import { UplinksSessionTable, type UplinksHistoryPeriod } from './uplinks-session-table';
import './uplinks.css';

const DEFAULT_TIME: ChartDashboardTime = { from: 'now-24h', to: 'now' };
const DEFAULT_REFRESH: ChartRefreshInterval = '1m';
const UPLINKS_PRIMARY_HOST_ORDER = ['BHE-VTA-F1A-BGP-01', 'NE8-IXBR', 'VTA-MX204-BGP-01'];

const REFRESH_OPTIONS: Array<{ value: ChartRefreshInterval | 'off'; label: string }> = [
  { value: 'off', label: 'Desligada' },
  { value: '30s', label: '30 s' },
  { value: '1m', label: '1 min' },
  { value: '5m', label: '5 min' },
  { value: '15m', label: '15 min' },
];

function formatStamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDbm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  return `${value.toFixed(2)} dBm`;
}

function toneForOperStatus(status: string | null | undefined): string {
  const value = (status ?? 'UNKNOWN').toUpperCase();
  if (value === 'UP') return 'is-up';
  if (value === 'DOWN' || value === 'DISABLED') return 'is-down';
  return 'is-warn';
}

async function fetchBgpPeers(signal?: AbortSignal): Promise<BgpDashboardResponse> {
  const response = await fetch('/api/bgp?scope=all', {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Falha ao consultar inventário BGP (${response.status})`);
  return (await response.json()) as BgpDashboardResponse;
}

async function fetchFlapSummary(hours: number, signal?: AbortSignal): Promise<BgpFlapSummaryResponse> {
  const response = await fetch(`/api/bgp/flap-summary?hours=${hours}`, {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Falha ao consultar histórico de quedas BGP (${response.status})`);
  return (await response.json()) as BgpFlapSummaryResponse;
}

function historyPeriodFor(rangeMs: number): UplinksHistoryPeriod {
  if (rangeMs <= 60 * 60_000) return '1h';
  if (rangeMs <= 6 * 60 * 60_000) return '6h';
  if (rangeMs <= 24 * 60 * 60_000) return '24h';
  return '7d';
}

function LinkCard({ link, resolving }: { link: UplinksResolvedLink; resolving: boolean }) {
  const iface = link.interface;
  const oper = iface?.operStatus ?? null;
  const opticalMembers = link.opticalMembers;
  const hasDirectOptical = iface && (iface.rxPowerDbm !== null || iface.txPowerDbm !== null);
  return (
    <div className="uplinks-link" data-link-id={link.spec.id} data-role={link.spec.role ?? 'PRIMARY'}>
      <div className="uplinks-link__header">
        <strong>{link.spec.label}</strong>
        <span className={`uplinks-state ${toneForOperStatus(oper)}`}>
          {resolving && !iface ? 'Resolvendo…' : iface ? (oper ?? 'UNKNOWN') : 'Não encontrada'}
        </span>
      </div>
      <div className="uplinks-link__meta">
        <span>{link.spec.host}</span>
        <span>{link.spec.interface}</span>
        {link.spec.role ? <span className="uplinks-tag">{link.spec.role}</span> : null}
        {link.spec.inheritedCapacity ? <span className="uplinks-tag is-warn">Capacidade herdada não usada</span> : null}
      </div>
      <div className="uplinks-link__metrics">
        {link.capacityReliable && iface?.speedBps ? (
          <span>Capacidade: {formatBps(iface.speedBps)}</span>
        ) : (
          <span>Capacidade: N/D (subinterface/VLAN sem capacidade própria validada)</span>
        )}
        {link.utilizationAllowed ? <span>Utilização: ver painel</span> : <span>Utilização: N/D</span>}
        {iface?.alias ? <span>Alias: {iface.alias}</span> : null}
      </div>
      <div className="uplinks-link__optical">
        {hasDirectOptical ? (
          <>
            <span>Óptica RX: {formatDbm(iface.rxPowerDbm)}</span>
            <span>Óptica TX: {formatDbm(iface.txPowerDbm)}</span>
            <span>Atualizada: {formatStamp(iface.opticalUpdatedAt)}</span>
          </>
        ) : opticalMembers.length > 0 ? (
          opticalMembers.map((member) => (
            <span key={`${member.label}`}>
              {member.label}: RX {formatDbm(member.interface.rxPowerDbm)} · TX {formatDbm(member.interface.txPowerDbm)}
            </span>
          ))
        ) : (
          <span>Óptica: N/D</span>
        )}
      </div>
      {link.spec.note ? <p className="uplinks-link__note">{link.spec.note}</p> : null}
      {!resolving && !iface ? (
        <p className="uplinks-link__note is-alert">Interface não encontrada no inventário desta operadora.</p>
      ) : null}
    </div>
  );
}

interface WorkspaceProps {
  profile: UplinksBgpProfile;
  operator: string;
}

function UplinksContent({ profile, operator }: WorkspaceProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [time, setTime] = useState<ChartDashboardTime>(DEFAULT_TIME);
  const [zoomStack, setZoomStack] = useState<ChartDashboardTime[]>([]);
  const [refresh, setRefresh] = useState<ChartRefreshInterval | null>(DEFAULT_REFRESH);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const relative = isRelativeChartTime(time.to);
  const refreshMs = relative && refresh ? CHART_REFRESH_INTERVALS[refresh] : null;
  const range = resolveChartTimeRange(time, nowMs);
  const rangeMs = range.ok ? Math.max(60_000, range.toMs - range.fromMs) : 24 * 60 * 60_000;
  const flapHours = Math.min(168, Math.max(1, Math.ceil(rangeMs / 3_600_000)));
  const historyPeriod = historyPeriodFor(rangeMs);

  const peersQuery = useQuery({
    queryKey: ['uplinks', 'peers', operator],
    queryFn: ({ signal }) => fetchBgpPeers(signal),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    retry: false,
  });

  const peers = useMemo(
    () => (peersQuery.data ? peersQuery.data.devices.flatMap((device) => device.peers) : []),
    [peersQuery.data],
  );

  const sessions = useMemo(
    () => (peersQuery.data ? buildUplinksSessions(peers, profile, nowMs, UPLINKS_PRIMARY_HOST_ORDER) : []),
    [peersQuery.data, peers, profile, nowMs],
  );

  const grouped = useMemo(
    () => (peersQuery.data ? resolveUplinksGroups(profile, sessions) : { sessions: [], groups: [] }),
    [peersQuery.data, profile, sessions],
  );

  const selectors = useMemo(() => uplinksResolveSelectors(grouped.groups), [grouped.groups]);
  const selectorsKey = useMemo(
    () =>
      selectors.interfaces
        .map((item) => `${item.hostname}::${item.name}`)
        .sort()
        .join('|'),
    [selectors.interfaces],
  );

  const resolveQuery = useQuery({
    queryKey: ['uplinks', 'resolve', operator, selectorsKey],
    enabled: Boolean(peersQuery.data && selectors.interfaces.length > 0),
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

  const panels = useMemo(() => buildAllUplinksPanels(groups), [groups]);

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

  const summary = useMemo(() => summarizeUplinks(sessions), [sessions]);
  const internalCount = summary.byCategory.INTERNAL;
  const internalSessions = useMemo(
    () => sessions.filter((session) => session.classification.category === 'INTERNAL'),
    [sessions],
  );
  const latestPollingAt = useMemo(() => {
    const values = sessions
      .map((session) => (session.lastPollingAt ? Date.parse(session.lastPollingAt) : NaN))
      .filter((value) => Number.isFinite(value));
    return values.length ? new Date(Math.max(...values)).toISOString() : null;
  }, [sessions]);

  const changeTime = useCallback(
    (next: ChartDashboardTime) => {
      setZoomStack((stack) => [...stack.slice(-19), time]);
      setTime(next);
    },
    [time],
  );
  const onZoom = useCallback(
    (fromMs: number, toMs: number) => {
      if (toMs - fromMs < 15 * 60_000) return;
      changeTime({ from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() });
    },
    [changeTime],
  );
  const zoomOut = () => {
    const previous = zoomStack[zoomStack.length - 1];
    if (!previous) return;
    setTime(previous);
    setZoomStack(zoomStack.slice(0, -1));
  };
  const refreshNow = () => {
    void peersQuery.refetch();
    void flapQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ['charts'] });
  };

  const expandedPanel = useMemo<ChartPanelDefinition | null>(
    () => (expandedId ? panels.all.find((panel) => panel.id === expandedId) ?? null : null),
    [expandedId, panels.all],
  );
  useEffect(() => {
    if (!expandedId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpandedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedId]);
  useEffect(() => {
    if (expandedId && !expandedPanel) setExpandedId(null);
  }, [expandedId, expandedPanel]);

  const renderPanel = (panel: ChartPanelDefinition) => (
    <ChartPanel
      key={panel.id}
      dashboardUid={`uplinks-${operator}`}
      panel={panel}
      instanceId={panel.id}
      time={time}
      values={{}}
      multi={false}
      refreshMs={refreshMs}
      syncKey={`uplinks-${operator}`}
      onZoom={onZoom}
      flow={{ span: 12, newRow: false }}
      onExpand={() => setExpandedId(panel.id)}
    />
  );

  const isGroupOpen = (group: UplinksResolvedGroup): boolean => {
    const fallback = group.spec.kind !== 'PNI' && group.spec.kind !== 'PRIVATE';
    return groupOverrides[group.spec.id] ?? fallback;
  };
  const toggleGroup = (group: UplinksResolvedGroup) => {
    const id = group.spec.id;
    setGroupOverrides((current) => ({ ...current, [id]: !(current[id] ?? isGroupOpen(group)) }));
  };

  const renderGroup = (group: UplinksResolvedGroup) => {
    const groupPanels: UplinksGroupPanels = panels.byGroup.get(group.spec.id) ?? {
      group,
      traffic: [],
      utilization: [],
      prefix: [],
    };
    const chartPanels = [...groupPanels.traffic, ...groupPanels.utilization, ...groupPanels.prefix];
    const unavailableSessions =
      group.sessions.length === 0 && group.spec.sessionsUnavailableReason
        ? group.spec.sessionsUnavailableReason
        : group.sessions.length === 0 && group.spec.match
          ? 'Nenhuma sessão BGP desta categoria foi localizada no inventário coletado.'
          : null;
    const hasLinkSpecs = (group.spec.links?.length ?? 0) > 0;
    const resolving = hasLinkSpecs && resolveQuery.isLoading;
    const open = isGroupOpen(group);
    const bodyId = `uplinks-group-body-${group.spec.id}`;
    return (
      <article
        key={group.spec.id}
        className={`uplinks-group${open ? '' : ' is-collapsed'}`}
        data-group-id={group.spec.id}
        data-group-open={open ? 'true' : 'false'}
      >
        <header className="uplinks-group__header">
          <div>
            <h3>{group.spec.title}</h3>
            <p className="uplinks-group__subtitle">
              {group.spec.subtitle ?? ''}
              {group.spec.locality ? ` · ${group.spec.locality}` : ''}
            </p>
          </div>
          <div className="uplinks-group__stats">
            <span className="uplinks-tag">{group.counts.endpoints} endpoint(s)</span>
            <span className="uplinks-tag">{group.counts.observations} sessão(ões) observada(s)</span>
            <span className="uplinks-tag">{group.counts.healthy} saudável(is)</span>
            {group.counts.unverified > 0 ? (
              <span className="uplinks-tag is-warn">{group.counts.unverified} sem coleta recente</span>
            ) : null}
            {group.counts.down > 0 ? <span className="uplinks-tag is-down">{group.counts.down} caída(s)</span> : null}
            {group.counts.issues > 0 ? (
              <span className="uplinks-tag is-warn">{group.counts.issues} alerta(s) de qualidade</span>
            ) : null}
            <span className="uplinks-tag">
              Prefixos recentes (sem duplicar): {formatPrefixCount(group.prefixTotal)}
            </span>
            <button
              type="button"
              className="uplinks-group__toggle"
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={() => toggleGroup(group)}
            >
              {open ? 'Recolher' : 'Expandir'} {group.spec.title}
            </button>
          </div>
        </header>
        {open ? (
          <div id={bodyId} className="uplinks-group__body">
            {group.spec.note ? <p className="uplinks-group__note">{group.spec.note}</p> : null}
            {group.links.length > 0 ? (
              <div className="uplinks-links-grid">
                {group.links.map((link) => (
                  <LinkCard key={link.spec.id} link={link} resolving={resolving} />
                ))}
              </div>
            ) : null}
            {unavailableSessions ? (
              <div className="uplinks-unavailable" role="status">
                <AlertTriangle size={15} />
                <span>{unavailableSessions}</span>
              </div>
            ) : null}
            {chartPanels.length > 0 ? (
              <div className="charts-grid charts-grid--flow uplinks-grid">
                {chartPanels.map((panel) => renderPanel(panel))}
              </div>
            ) : group.sessions.length > 0 ? (
              <div className="uplinks-unavailable" role="status">
                <AlertTriangle size={15} />
                <span>Sem enlace canônico com tráfego validado para este grupo; apenas as sessões BGP estão disponíveis.</span>
              </div>
            ) : null}
            {group.sessions.length > 0 ? (
              <UplinksSessionTable sessions={group.sessions} flapByPeer={flapByPeer} period={historyPeriod} />
            ) : null}
          </div>
        ) : (
          <p id={bodyId} className="uplinks-group__collapsed">
            Seção recolhida por padrão. {group.counts.endpoints} endpoint(s), {group.counts.observations} sessão(ões)
            observada(s) e {formatPrefixCount(group.prefixTotal)} prefixo(s) recente(s) permanecem disponíveis em
            “Expandir”.
          </p>
        )}
      </article>
    );
  };

  const sortByOrder = (list: UplinksResolvedGroup[]) =>
    [...list].sort((left, right) => left.spec.order - right.spec.order || left.spec.title.localeCompare(right.spec.title));
  const sections: Array<{ id: string; title: string; hint: string; groups: UplinksResolvedGroup[] }> = [
    {
      id: 'transit-priority',
      title: 'Trânsitos prioritários',
      hint: 'TUDDO, COMPUTIZE/CPTZ, CIRION/LEVEL3 e SEABORN — seções expandidas por padrão',
      groups: sortByOrder(groups.filter((group) => group.spec.kind === 'TRANSIT' && group.spec.featured)),
    },
    {
      id: 'ix',
      title: 'IXs e route servers',
      hint: 'Todas as localidades, route servers e peerings bilaterais IPv4/IPv6 — expandidos por padrão',
      groups: sortByOrder(groups.filter((group) => group.spec.kind === 'IX')),
    },
    {
      id: 'other-transit',
      title: 'Demais trânsitos e enlaces externos',
      hint: 'TITAM NET (a validar), ELETRONET e enlace físico CENTURY — sem ocultar trânsitos externos',
      groups: sortByOrder(
        groups.filter(
          (group) => (group.spec.kind === 'TRANSIT' && !group.spec.featured) || group.spec.kind === 'OTHER',
        ),
      ),
    },
    {
      id: 'pni',
      title: 'PNIs e CDNs',
      hint: 'Seções recolhíveis por operadora/peer — clique em Expandir para enlaces, gráficos e sessões',
      groups: sortByOrder(groups.filter((group) => group.spec.kind === 'PNI')),
    },
    {
      id: 'private',
      title: 'Peerings privados e clientes',
      hint: 'Seções recolhíveis; sessões de clientes disponíveis sob demanda, sem ocupar a visão principal',
      groups: groups
        .filter((group) => group.spec.kind === 'PRIVATE')
        .sort((left, right) => {
          // Grupos nomeados primeiro; clientes automáticos em ordem alfabética.
          if (left.auto !== right.auto) return left.auto ? 1 : -1;
          return left.spec.order - right.spec.order || left.spec.title.localeCompare(right.spec.title);
        }),
    },
  ];

  const qualityIssues = useMemo(
    () => sessions.filter((session) => session.classification.category !== 'INTERNAL' && session.flags.length > 0),
    [sessions],
  );

  if (peersQuery.error) {
    return (
      <div className="charts-main uplinks-main">
        <div className="charts-blocking" role="alert">
          <AlertTriangle size={18} />
          <strong>Não foi possível consultar o inventário BGP</strong>
          <span>{peersQuery.error instanceof Error ? peersQuery.error.message : 'Erro desconhecido.'}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="charts-main uplinks-main">
      <header className="uplinks-toolbar">
        <div className="uplinks-toolbar__title">
          <h1>{profile.title}</h1>
          <p>{profile.description}</p>
          <span className="uplinks-toolbar__stamp">
            <Clock3 size={13} />
            Último poll BGP: {formatStamp(latestPollingAt)}
            {latestPollingAt ? ` · idade ${formatAgeSeconds(Math.max(0, Math.round((nowMs - Date.parse(latestPollingAt)) / 1000)))}` : ' · sem horário de coleta'}
            {' · '}Quedas: últimos {flapHours}h · Atualização automática: {refresh ?? 'desligada'}
          </span>
        </div>
        <div className="uplinks-toolbar__actions">
          <ChartTimePicker time={time} onChange={changeTime} />
          <select
            className="uplinks-select"
            aria-label="Atualização automática"
            value={refresh ?? 'off'}
            onChange={(event) => {
              const value = event.target.value;
              setRefresh(value === 'off' ? null : (value as ChartRefreshInterval));
            }}
          >
            {REFRESH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button type="button" className="charts-button" onClick={refreshNow} title="Atualizar agora">
            <RefreshCw size={14} /> Atualizar
          </button>
          {zoomStack.length > 0 ? (
            <button type="button" className="charts-button" onClick={zoomOut} title="Voltar ao período anterior">
              <Undo2 size={14} /> Voltar período
            </button>
          ) : null}
        </div>
      </header>

      {flapQuery.error ? (
        <div className="uplinks-banner is-warn" role="status">
          Resumo de quedas/restabelecimentos indisponível neste momento; os estados atuais continuam sendo exibidos sem
          inventar transições.
        </div>
      ) : null}

      {peersQuery.isLoading ? (
        <div className="uplinks-loading">Carregando inventário BGP…</div>
      ) : (
        <>
          <section className="uplinks-summary" aria-label="Resumo geral da borda BGP">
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
              <strong>
                {summary.byFamily.IPV4} / {summary.byFamily.IPV6}
              </strong>
              <small>{groups.length} grupos · {summary.byCategory.IX_ROUTE_SERVER} route server(s) · {summary.byCategory.PNI} PNI(s)</small>
            </div>
            <div className="uplinks-summary__card">
              <span>Qualidade e frescor</span>
              <strong>{summary.qualityIssues}</strong>
              <small>
                {summary.staleObservations} desatualizada(s) · {summary.neverPolled} sem lastPollingAt · {summary.byCategory.INTERNAL} peer(s) interno(s)
              </small>
            </div>
          </section>

          {summary.endpoints === 0 ? (
            <div className="uplinks-unavailable" role="status">
              <AlertTriangle size={15} />
              <span>Nenhum peer BGP externo foi coletado para esta operadora. Nenhum valor foi inventado.</span>
            </div>
          ) : null}

          {sections
            .filter((section) => section.groups.length > 0)
            .map((section) => (
              <section key={section.id} className="uplinks-section" aria-labelledby={`uplinks-${section.id}-title`}>
                <header className="uplinks-section__header">
                  <h2 id={`uplinks-${section.id}-title`}>{section.title}</h2>
                  <span>
                    {section.groups.length} grupo(s) · {section.hint}
                  </span>
                </header>
                <div className="uplinks-groups">{section.groups.map((group) => renderGroup(group))}</div>
              </section>
            ))}

          <details className="uplinks-internal">
            <summary>
              Inventário interno / iBGP (fora da visão de uplinks externos) — {internalSessions.length} peer(s)
            </summary>
            <div className="uplinks-internal__body">
              <p>
                Sessões classificadas como internas (AS local, equipamentos/endereços próprios e iBGP) não ocupam a
                visão principal de uplinks externos, mas permanecem preservadas aqui no inventário.
              </p>
              {internalSessions.length > 0 ? (
                <UplinksSessionTable sessions={internalSessions} flapByPeer={flapByPeer} period={historyPeriod} />
              ) : null}
            </div>
          </details>

          {user?.role === 'ADMIN' ? (
            <details className="uplinks-admin">
              <summary>
                Pendências de qualidade BGP (admin) — {qualityIssues.length} sessão(ões) com alerta · {internalCount} peer(s) interno(s) classificados
              </summary>
              <div className="uplinks-admin__body">
                <p>
                  Universo classificado: {sessions.length} peer(s) — {summary.byCategory.TRANSIT} trânsito,{' '}
                  {summary.byCategory.IX_ROUTE_SERVER + summary.byCategory.IX_BILATERAL} IX, {summary.byCategory.PNI} PNI,{' '}
                  {summary.byCategory.EXTERNAL_PEERING} peering externo, {summary.byCategory.CUSTOMER} cliente/privado,{' '}
                  {summary.byCategory.INTERNAL} interno(s), {summary.byCategory.UNKNOWN} não classificado(s).
                </p>
                <div className="uplinks-table-wrap">
                  <table className="uplinks-sessions-table">
                    <thead>
                      <tr>
                        <th>Equipamento</th>
                        <th>Endereço</th>
                        <th>ASN</th>
                        <th>Categoria</th>
                        <th>Alertas</th>
                        <th>Evidência principal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {qualityIssues.slice(0, 120).map((session: UplinksSession) => (
                        <tr key={session.peerId}>
                          <td>{session.hostname}</td>
                          <td>
                            <code>{session.peerAddress}</code>
                          </td>
                          <td>{session.remoteAs ?? 'N/D'}</td>
                          <td>{session.classification.category}</td>
                          <td>{session.flags.join(', ')}</td>
                          <td>{session.classification.evidence[0]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {qualityIssues.length > 120 ? (
                  <p className="uplinks-session__muted">Exibindo 120 de {qualityIssues.length} sessões com alerta.</p>
                ) : null}
              </div>
            </details>
          ) : null}
        </>
      )}

      {expandedPanel ? (
        <div className="uplinks-modal" role="dialog" aria-modal="true" aria-label={`Gráfico ampliado: ${expandedPanel.title}`}>
          <div className="uplinks-modal__card">
            <header className="uplinks-modal__header">
              <div>
                <strong>{expandedPanel.title}</strong>
                {expandedPanel.description ? <span>{expandedPanel.description}</span> : null}
              </div>
              <button
                type="button"
                className="charts-icon-button"
                aria-label="Fechar gráfico ampliado"
                title="Fechar"
                onClick={() => setExpandedId(null)}
              >
                <X size={16} />
              </button>
            </header>
            <ChartPanel
              key={`modal-${expandedPanel.id}`}
              dashboardUid={`uplinks-${operator}`}
              panel={expandedPanel}
              instanceId={`modal-${expandedPanel.id}`}
              time={time}
              values={{}}
              multi={false}
              refreshMs={refreshMs}
              syncKey={`uplinks-modal-${operator}`}
              onZoom={onZoom}
              heightPx={440}
            />
            <p className="uplinks-modal__hint">
              <Maximize2 size={12} /> Ampliação individual usa a mesma consulta e o mesmo cache do painel; o período global
              continua ativo.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function UplinksWorkspace() {
  const catalogQuery = useQuery({
    queryKey: ['charts', 'catalog'],
    queryFn: ({ signal }) => fetchChartCatalog(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const operator = catalogQuery.data?.operator ?? null;
  const profile = operator ? UPLINKS_BGP_PROFILES[operator.trim().toUpperCase()] ?? null : null;
  const catalogError = catalogQuery.error ? describeChartsError(catalogQuery.error) : null;

  if (catalogError && [401, 403, 409].includes(catalogError.status ?? 0)) {
    return (
      <div className="charts-main uplinks-main">
        <div className="charts-blocking" role="alert" data-status={catalogError.status ?? ''}>
          <AlertTriangle size={18} />
          <strong>{catalogError.title}</strong>
          <span>{catalogError.detail}</span>
        </div>
      </div>
    );
  }
  if (catalogQuery.isLoading) {
    return (
      <div className="charts-main uplinks-main">
        <div className="uplinks-loading">Carregando operadora autenticada…</div>
      </div>
    );
  }
  if (catalogError || !operator || !profile) {
    return (
      <div className="charts-main uplinks-main">
        <div className="charts-blocking" role="status">
          <AlertTriangle size={18} />
          <strong>UPLINKS BGP indisponível para esta operadora</strong>
          <span>
            {catalogError
              ? catalogError.detail
              : `A operadora ${operator ?? 'autenticada'} ainda não possui perfil declarativo de uplinks BGP. Nenhum dado de outra operadora é exibido.`}
          </span>
        </div>
      </div>
    );
  }
  return <UplinksContent profile={profile} operator={operator} />;
}
