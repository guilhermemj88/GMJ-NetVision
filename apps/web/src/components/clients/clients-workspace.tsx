'use client';

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Clock3, Maximize2, RefreshCw, Undo2, X } from 'lucide-react';
import { CHART_REFRESH_INTERVALS, isRelativeChartTime, type ChartDashboardTime, type ChartRefreshInterval } from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { describeChartsError, fetchChartCatalog, resolveChartEntities } from '@/lib/charts-api';
import { formatChartValue } from '@/lib/charts-format';
import { ChartPanel } from '../charts/chart-panel';
import { ChartTimePicker } from '../charts/chart-time-picker';
import '../charts/charts.css';
import { CLIENTS_CATALOGS } from './catalogs';
import {
  clientsCatalogFor,
  clientsCatalogSelectors,
  describeClientsLimitation,
  resolveClientsCatalog,
  type ResolvedClientsCatalog,
  type ResolvedClientsPanel,
} from './clients-catalog';
import { ClientsGauge } from './clients-gauge';
import { ClientsPppoeCard } from './clients-pppoe-card';
import './clients.css';

const REFRESH_LABELS: Record<ChartRefreshInterval, string> = {
  '30s': '30 s',
  '1m': '1 min',
  '5m': '5 min',
  '15m': '15 min',
};

const DEFAULT_TIME: ChartDashboardTime = { from: 'now-24h', to: 'now' };
const DEFAULT_REFRESH: ChartRefreshInterval = '1m';

function formatStamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function statusTone(status: string | undefined): string {
  const value = (status ?? 'UNKNOWN').toUpperCase();
  if (value === 'UP' || value === 'ESTABLISHED' || value === 'OK') return 'is-up';
  if (value === 'DOWN' || value === 'DISABLED') return 'is-down';
  if (value === 'WARNING' || value === 'UNKNOWN' || !value) return 'is-warn';
  return '';
}

export function ClientsWorkspace() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [time, setTime] = useState<ChartDashboardTime>(DEFAULT_TIME);
  const [zoomStack, setZoomStack] = useState<ChartDashboardTime[]>([]);
  const [refresh, setRefresh] = useState<ChartRefreshInterval | null>(DEFAULT_REFRESH);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const catalogQuery = useQuery({
    queryKey: ['charts', 'catalog'],
    queryFn: ({ signal }) => fetchChartCatalog(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const operator = catalogQuery.data?.operator ?? null;
  const profile = operator ? clientsCatalogFor(operator, CLIENTS_CATALOGS) : null;
  const selectors = useMemo(() => (profile ? clientsCatalogSelectors(profile) : null), [profile]);

  const resolveQuery = useQuery({
    queryKey: ['charts', 'clients', 'resolve', operator, profile?.operator],
    enabled: Boolean(profile && selectors),
    queryFn: ({ signal }) => {
      if (!selectors) throw new Error('Catálogo CLIENTES sem seletores.');
      return resolveChartEntities(
        {
          devices: selectors.devices,
          interfaces: selectors.interfaces.map((selector) => ({ hostname: selector.host, name: selector.interface })),
        },
        signal,
      );
    },
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  const resolved: ResolvedClientsCatalog | null = useMemo(() => {
    if (!profile || !resolveQuery.data) return null;
    return resolveClientsCatalog(profile, resolveQuery.data, new Date(resolveQuery.dataUpdatedAt || Date.now()).toISOString());
  }, [profile, resolveQuery.data, resolveQuery.dataUpdatedAt]);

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

  const relative = isRelativeChartTime(time.to);
  const refreshMs = relative && refresh ? CHART_REFRESH_INTERVALS[refresh] : null;

  const expandedPanel = useMemo(() => resolved?.panels.find((item) => item.spec.id === expandedId) ?? null, [resolved, expandedId]);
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

  const catalogError = catalogQuery.error ? describeChartsError(catalogQuery.error) : null;
  const blocking = catalogError && [401, 403, 409].includes(catalogError.status ?? 0) ? catalogError : null;
  const resolveError = resolveQuery.error ? describeChartsError(resolveQuery.error) : null;
  const resolveBlocking = resolveError && [401, 403, 409].includes(resolveError.status ?? 0) ? resolveError : null;

  if (blocking || resolveBlocking) {
    const error = blocking ?? resolveBlocking!;
    return (
      <div className="charts-main clients-main">
        <div className="charts-blocking" role="alert" data-status={error.status ?? ''}>
          <AlertTriangle size={18} />
          <strong>{error.title}</strong>
          <span>{error.detail}</span>
        </div>
      </div>
    );
  }

  const renderChart = (item: ResolvedClientsPanel, span: number) => {
    const partial = item.spec.compatibility === 'PARTIAL';
    if (item.chartPanel && !item.missing?.length) {
      return (
        <ChartPanel
          key={item.spec.id}
          dashboardUid={`clients-${operator ?? 'x'}`}
          panel={item.chartPanel}
          instanceId={item.spec.id}
          time={time}
          values={{}}
          multi={false}
          refreshMs={refreshMs}
          syncKey={`clients-${operator ?? 'x'}`}
          onZoom={onZoom}
          flow={{ span, newRow: false }}
          badge={partial ? 'Parcial' : null}
          onExpand={() => setExpandedId(item.spec.id)}
        />
      );
    }
    const reason = item.missing?.length
      ? `Seletor(es) não encontrado(s) no inventário desta operadora: ${item.missing.join(', ')}.`
      : describeClientsLimitation(item.spec);
    return (
      <article
        key={item.spec.id}
        className="clients-unavailable charts-panel charts-panel--flow"
        data-panel-id={item.spec.id}
        style={{ '--panel-span': span } as CSSProperties}
      >
        <header className="charts-panel__header">
          <div className="charts-panel__titles">
            <h3>{item.spec.title}</h3>
          </div>
          <div className="charts-panel__actions">
            <span className="charts-panel__badge">Indisponível</span>
          </div>
        </header>
        <p className="clients-unavailable__reason">{reason}</p>
      </article>
    );
  };

  const renderGauge = (item: ResolvedClientsPanel) => {
    const partial = item.spec.compatibility === 'PARTIAL';
    if (item.gauge && !item.missing?.length) {
      return (
        <ClientsGauge
          key={item.spec.id}
          id={item.spec.id}
          {...(operator ? { operator } : {})}
          title={item.spec.title}
          panel={item.gauge.panel}
          gauge={item.gauge}
          refreshMs={refreshMs}
          badge={partial ? 'Parcial' : null}
          {...(describeClientsLimitation(item.spec) ? { tooltip: describeClientsLimitation(item.spec) } : {})}
        />
      );
    }
    return (
      <article key={item.spec.id} className="clients-unavailable clients-gauge" data-panel-id={item.spec.id}>
        <header className="clients-gauge__header">
          <h3>{item.spec.title}</h3>
          <span className="charts-panel__badge">Parcial</span>
        </header>
        <p className="clients-unavailable__reason">
          {item.missing?.length ? `Seletor não encontrado: ${item.missing.join(', ')}` : describeClientsLimitation(item.spec)}
        </p>
      </article>
    );
  };

  const renderRow48 = (item: ResolvedClientsPanel) => {
    if (item.spec.pppoe) {
      return (
        <div key={item.spec.id} className="clients-row48__card clients-row48__card--pppoe">
          <ClientsPppoeCard deviceId={resolved?.pppoeDeviceId ?? null} refreshMs={refreshMs} />
        </div>
      );
    }
    if (item.spec.kind === 'status' && item.status) {
      return (
        <article key={item.spec.id} className="clients-status-card" data-panel-id={item.spec.id}>
          <header className="clients-status-card__header">
            <h3>{item.spec.title}</h3>
            {item.spec.compatibility === 'PARTIAL' ? <span className="charts-panel__badge">Parcial</span> : null}
          </header>
          <ul className="clients-status-card__values">
            {item.status.map((status, index) => (
              <li key={`${item.spec.id}-${index}`}>
                <span className="clients-status-card__label">{status.label}</span>
                <span className={`clients-status-pill ${statusTone(status.operStatus ?? status.deviceStatus)}`}>
                  {status.operStatus ?? status.deviceStatus ?? 'UNKNOWN'}
                </span>
                <span className="clients-status-card__detail">
                  {status.kind === 'interface'
                    ? [
                        status.speedBps ? formatChartValue(status.speedBps, 'bps') : null,
                        status.rxPowerDbm !== null && status.rxPowerDbm !== undefined ? `RX ${status.rxPowerDbm.toFixed(2)} dBm` : null,
                        status.txPowerDbm !== null && status.txPowerDbm !== undefined ? `TX ${status.txPowerDbm.toFixed(2)} dBm` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'sem leitura óptica'
                    : [status.pppOnline !== null && status.pppOnline !== undefined ? `${status.pppOnline.toLocaleString('pt-BR')} PPPoE` : null, status.lastPollingAt ? `poll ${formatStamp(status.lastPollingAt)}` : null]
                        .filter(Boolean)
                        .join(' · ') || 'status atual do equipamento'}
                </span>
              </li>
            ))}
          </ul>
          {item.missing?.length ? <p className="clients-status-card__missing">Sem correspondência no inventário: {item.missing.join(', ')}.</p> : null}
          <p className="clients-panel-note">{describeClientsLimitation(item.spec)}</p>
        </article>
      );
    }
    return (
      <article key={item.spec.id} className="clients-status-card clients-status-card--unavailable" data-panel-id={item.spec.id}>
        <header className="clients-status-card__header">
          <h3>{item.spec.title}</h3>
          <span className="charts-panel__badge">Indisponível</span>
        </header>
        <p className="clients-unavailable__reason">{item.spec.unavailableReason ?? describeClientsLimitation(item.spec)}</p>
      </article>
    );
  };

  return (
    <div className="charts-main clients-main">
      <div className="charts-toolbar">
        <h1 className="charts-toolbar__title">
          {resolved?.title ?? 'Clientes'}
          {operator ? <span className="clients-operator-badge">{operator}</span> : null}
        </h1>
        <div className="charts-toolbar__actions">
          <ChartTimePicker time={time} onChange={changeTime} />
          <button type="button" className="charts-button" onClick={zoomOut} disabled={zoomStack.length === 0} title="Voltar ao período anterior">
            <Undo2 size={14} /> <span>Voltar</span>
          </button>
          <label className="charts-refresh">
            <span>Atualizar</span>
            <select aria-label="Atualização automática" value={refresh ?? ''} onChange={(event) => setRefresh((event.target.value || null) as ChartRefreshInterval | null)}>
              <option value="">Desligado</option>
              {(Object.keys(CHART_REFRESH_INTERVALS) as ChartRefreshInterval[]).map((interval) => (
                <option key={interval} value={interval}>{REFRESH_LABELS[interval]}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="charts-button"
            aria-label="Atualizar agora"
            title="Atualizar agora"
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: ['charts', 'panel'] });
              void queryClient.invalidateQueries({ queryKey: ['charts', 'clients', 'resolve'] });
            }}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>
      {refresh && !relative ? <p className="charts-notice charts-notice--muted">Atualização automática pausada: o período é absoluto.</p> : null}

      {!operator && catalogQuery.isPending ? (
        <div className="charts-loading">Carregando catálogo de clientes…</div>
      ) : catalogError && !catalogQuery.data ? (
        <p className="charts-notice charts-notice--warn" role="status">Catálogo de gráficos indisponível ({catalogError.title}): {catalogError.detail}</p>
      ) : !profile ? (
        <div className="charts-blocking" role="status">
          <AlertTriangle size={18} />
          <strong>Catálogo CLIENTES não configurado para {operator ?? 'esta operadora'}</strong>
          <span>Nenhuma consulta foi executada. O catálogo é declarativo por operadora e não compartilha inventário entre instalações.</span>
        </div>
      ) : resolveQuery.isPending || !resolved ? (
        <div className="charts-loading">Resolvendo equipamentos e interfaces reais da operadora…</div>
      ) : resolveError && !resolveQuery.data ? (
        <div className="charts-blocking" role="alert">
          <AlertTriangle size={18} />
          <strong>{resolveError.title}</strong>
          <span>{resolveError.detail}</span>
        </div>
      ) : (
        <>
          {resolved.description ? <p className="charts-description">{resolved.description}</p> : null}
          {resolveError && resolveQuery.data ? (
            <p className="charts-notice charts-notice--warn" role="status">Última atualização do inventário falhou ({resolveError.title}); exibindo o inventário anterior.</p>
          ) : null}
          <p className="clients-stamp">
            <Clock3 size={12} /> Inventário resolvido em {formatStamp(resolved.resolvedAt)} · {resolved.resolve.interfaces.length} interfaces e {resolved.resolve.devices.length} equipamentos mapeados
            {resolved.resolve.missing.interfaces.length > 0 ? ` · ${resolved.resolve.missing.interfaces.length} seletor(es) sem correspondência` : ''}
          </p>

          <section className="clients-section" aria-labelledby="clients-summary-title">
            <header className="clients-section__head">
              <h2 id="clients-summary-title">Resumo e indicadores de tráfego</h2>
              <span>Indicadores superiores do dashboard Grafana · último intervalo disponível</span>
            </header>
            <ClientsPppoeCard deviceId={resolved.pppoeDeviceId} refreshMs={refreshMs} />
            <div className="clients-gauges">
              {resolved.summary.map(renderGauge)}
            </div>
          </section>

          <section className="clients-section" aria-labelledby="clients-top-title">
            <header className="clients-section__head">
              <h2 id="clients-top-title">Enlaces e trânsitos</h2>
              <span>{resolved.top.length} painéis independentes · mesmas séries e aliases do Grafana</span>
            </header>
            <div className="charts-grid charts-grid--flow clients-grid">
              {resolved.top.map((item) => renderChart(item, 12))}
            </div>
          </section>

          <section className="clients-section" aria-labelledby="clients-links-title">
            <header className="clients-section__head">
              <h2 id="clients-links-title">Clientes e enlaces</h2>
              <span>{resolved.links.length} painéis independentes · organização em duas colunas no desktop e uma no celular</span>
            </header>
            <div className="charts-grid charts-grid--flow clients-grid">
              {resolved.links.map((item) => renderChart(item, 12))}
            </div>
          </section>

          {resolved.footer.length > 0 ? (
            <section className="clients-section" aria-labelledby="clients-footer-title">
              <header className="clients-section__head">
                <h2 id="clients-footer-title">Soma total dos links</h2>
                <span>Agregação multi-interface real com alinhamento temporal</span>
              </header>
              <div className="charts-grid charts-grid--flow clients-grid">
                {resolved.footer.map((item) => renderChart(item, 24))}
              </div>
            </section>
          ) : null}

          <details className="clients-row48">
            <summary>
              <span>Linha recolhida (Row 48)</span>
              <span>{resolved.row48.length} painéis · status operacional atual, equipamentos e pendências</span>
            </summary>
            <div className="clients-row48__grid">{resolved.row48.map(renderRow48)}</div>
          </details>

          {user?.role === 'ADMIN' && resolved.pending.length > 0 ? (
            <details className="clients-pending">
              <summary>Relação administrativa de pendências ({resolved.pending.length})</summary>
              <p className="clients-pending__hint">
                Painéis parcialmente reproduzíveis e painéis completamente indisponíveis ficam fora da página principal quando não têm dados/suporte; esta relação preserva o motivo de cada limitação.
              </p>
              <div className="clients-pending__scroll">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Painel</th>
                      <th>Seção</th>
                      <th>Classes</th>
                      <th>Motivo / limitação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resolved.pending.map((item) => (
                      <tr key={`${item.section}-${item.id}`}>
                        <td>{item.id}</td>
                        <td>{item.title}</td>
                        <td>{item.section}</td>
                        <td>{item.compatibility === 'PARTIAL' ? 'Parcial' : 'Indisponível'}</td>
                        <td>{item.limitation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ) : null}

          <p className="charts-footnote">
            Arraste sobre um gráfico para ampliar o período. Trechos sombreados são lacunas reais de coleta: nunca são preenchidos. Nas somas multi-interface, um intervalo só tem valor quando todos os membros têm amostra; ausência não vira zero.
          </p>
        </>
      )}

      {expandedPanel?.chartPanel ? (
        <div
          className="clients-modal__backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setExpandedId(null);
          }}
        >
          <div className="clients-modal" role="dialog" aria-modal="true" aria-labelledby="clients-modal-title">
            <header className="clients-modal__header">
              <div>
                <h2 id="clients-modal-title">{expandedPanel.spec.title}</h2>
                {expandedPanel.spec.compatibility === 'PARTIAL' ? (
                  <span className="charts-panel__badge">{describeClientsLimitation(expandedPanel.spec)}</span>
                ) : null}
              </div>
              <button type="button" className="charts-icon-button" aria-label="Fechar gráfico ampliado" title="Fechar" onClick={() => setExpandedId(null)}>
                <X size={16} />
              </button>
            </header>
            <ChartPanel
              key={`modal-${expandedPanel.spec.id}`}
              dashboardUid={`clients-${operator ?? 'x'}`}
              panel={expandedPanel.chartPanel}
              instanceId={`modal-${expandedPanel.spec.id}`}
              time={time}
              values={{}}
              multi={false}
              refreshMs={refreshMs}
              syncKey={`clients-modal-${operator ?? 'x'}`}
              onZoom={onZoom}
              heightPx={440}
              showDetails
              badge={expandedPanel.spec.compatibility === 'PARTIAL' ? 'Parcial' : null}
            />
            <p className="clients-modal__hint">
              <Maximize2 size={12} /> Ampliação individual usa a mesma consulta e o mesmo cache do painel; o período global continua ativo.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
