'use client';

import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, Lock, RefreshCw, Undo2 } from 'lucide-react';
import {
  CHART_DASHBOARD_TEMPLATES,
  CHART_REFRESH_INTERVALS,
  isRelativeChartTime,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardTime,
  type ChartRefreshInterval,
  type ChartVariableName,
  type ChartVariableValues,
} from '@gmj/shared';
import { describeChartsError, fetchChartCatalog } from '@/lib/charts-api';
import { describeUnavailableReason } from '@/lib/charts-format';
import { ChartPanel } from './chart-panel';
import { ChartTimePicker } from './chart-time-picker';
import { ChartVariableBar, dependentsOf, type ChartVariableLabels } from './chart-variable-bar';
import './charts.css';

const REFRESH_LABEL: Record<ChartRefreshInterval, string> = { '30s': '30 s', '1m': '1 min', '5m': '5 min', '15m': '15 min' };

/** Só dashboards válidos chegam à tela: templates embutidos também passam pelo validador. */
function validTemplates(): ChartDashboardDefinition[] {
  return CHART_DASHBOARD_TEMPLATES.flatMap((template) => {
    const result = validateChartDashboard(template);
    return result.ok ? [result.dashboard] : [];
  });
}

export interface ChartsWorkspaceProps {
  /** Para testes: dashboards alternativos (também validados). */
  dashboards?: ChartDashboardDefinition[];
}

export function ChartsWorkspace({ dashboards }: ChartsWorkspaceProps = {}) {
  const available = useMemo(
    () => (dashboards ? dashboards.flatMap((item) => { const result = validateChartDashboard(item); return result.ok ? [result.dashboard] : []; }) : validTemplates()),
    [dashboards],
  );
  const [uid, setUid] = useState(available[0]?.uid ?? '');
  const dashboard = available.find((item) => item.uid === uid) ?? available[0] ?? null;
  const [time, setTime] = useState<ChartDashboardTime>(dashboard?.time ?? { from: 'now-24h', to: 'now' });
  const [zoomStack, setZoomStack] = useState<ChartDashboardTime[]>([]);
  const [refresh, setRefresh] = useState<ChartRefreshInterval | null>(dashboard?.refresh ?? null);
  const [values, setValues] = useState<ChartVariableValues>({});
  const [labels, setLabels] = useState<ChartVariableLabels>({});
  const queryClient = useQueryClient();

  const catalog = useQuery({
    queryKey: ['charts', 'catalog'],
    queryFn: ({ signal }) => fetchChartCatalog(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const selectDashboard = (next: ChartDashboardDefinition) => {
    setUid(next.uid);
    setTime(next.time);
    setRefresh(next.refresh);
    setZoomStack([]);
    // As seleções compatíveis são mantidas: trocar de template não obriga a escolher de novo o equipamento.
    setValues((current) => Object.fromEntries(Object.entries(current).filter(([name]) => next.variables.some((variable) => variable.name === name))));
  };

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

  const changeVariable = (name: ChartVariableName, ids: string[], names: Record<string, string>) => {
    setValues((current) => {
      const next: ChartVariableValues = { ...current, [name]: ids };
      for (const dependent of dependentsOf(name)) delete next[dependent];
      return next;
    });
    setLabels((current) => ({ ...current, [name]: names }));
  };

  const relative = isRelativeChartTime(time.to);
  const refreshMs = relative && refresh ? CHART_REFRESH_INTERVALS[refresh] : null;
  const catalogError = catalog.error ? describeChartsError(catalog.error) : null;
  const blocking = catalogError && [401, 403, 409].includes(catalogError.status ?? 0) ? catalogError : null;
  const unavailable = (catalog.data?.metrics ?? []).filter((metric) => !metric.available);

  return (
    <div className="charts-workspace">
      <aside className="charts-sidebar" aria-label="Dashboards">
        <h2>
          <BarChart3 size={15} /> Gráficos
        </h2>
        <p className="charts-sidebar__hint">Templates embutidos (somente leitura)</p>
        <label className="charts-sidebar__select">
          <span className="sr-only">Dashboard</span>
          <select value={dashboard?.uid ?? ''} onChange={(event) => { const next = available.find((item) => item.uid === event.target.value); if (next) selectDashboard(next); }} aria-label="Dashboard">
            {available.map((item) => (
              <option key={item.uid} value={item.uid}>{item.title}</option>
            ))}
          </select>
        </label>
        <ul className="charts-dashboards">
          {available.map((item) => (
            <li key={item.uid}>
              <button type="button" className={item.uid === dashboard?.uid ? 'is-active' : ''} aria-current={item.uid === dashboard?.uid ? 'true' : undefined} onClick={() => selectDashboard(item)}>
                <strong>{item.title}</strong>
                {item.description && <span>{item.description}</span>}
                <small>
                  {item.readOnly && <><Lock size={10} /> somente leitura · </>}
                  {item.panels.length} painéis
                </small>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <main className="charts-main">
        {blocking ? (
          <div className="charts-blocking" role="alert" data-status={blocking.status ?? ''}>
            <AlertTriangle size={18} />
            <strong>{blocking.title}</strong>
            <span>{blocking.detail}</span>
          </div>
        ) : !dashboard ? (
          <p className="charts-empty">Nenhum dashboard disponível.</p>
        ) : (
          <>
            <div className="charts-toolbar">
              <h1 className="charts-toolbar__title">
                {dashboard.title}
                {dashboard.readOnly && <span className="charts-badge"><Lock size={10} /> somente leitura</span>}
              </h1>
              <div className="charts-toolbar__actions">
                <ChartTimePicker time={time} onChange={(next) => changeTime(next)} />
                <button type="button" className="charts-button" onClick={zoomOut} disabled={zoomStack.length === 0} title="Voltar ao período anterior">
                  <Undo2 size={14} /> <span>Voltar</span>
                </button>
                <label className="charts-refresh">
                  <span>Atualizar</span>
                  <select
                    aria-label="Atualização automática"
                    value={refresh ?? ''}
                    onChange={(event) => setRefresh((event.target.value || null) as ChartRefreshInterval | null)}
                  >
                    <option value="">Desligado</option>
                    {(Object.keys(CHART_REFRESH_INTERVALS) as ChartRefreshInterval[]).map((key) => (
                      <option key={key} value={key}>{REFRESH_LABEL[key]}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="charts-button" aria-label="Atualizar agora" onClick={() => void queryClient.invalidateQueries({ queryKey: ['charts', 'panel'] })}>
                  <RefreshCw size={14} />
                </button>
              </div>
            </div>
            {refresh && !relative && <p className="charts-notice charts-notice--muted">Atualização automática pausada: o período é absoluto.</p>}

            <ChartVariableBar variables={dashboard.variables} values={values} labels={labels} onChange={changeVariable} />

            {catalogError && !blocking && (
              <p className="charts-notice charts-notice--warn" role="status">Catálogo indisponível ({catalogError.title}). Os painéis tentam consultar mesmo assim.</p>
            )}
            {unavailable.length > 0 && (
              <details className="charts-availability">
                <summary>{unavailable.length} métricas indisponíveis nesta instalação</summary>
                <ul>
                  {unavailable.map((metric) => (
                    <li key={metric.id}>{metric.label}{metric.reason ? ` — ${describeUnavailableReason(metric.reason)}` : ''}</li>
                  ))}
                </ul>
              </details>
            )}

            <div className="charts-grid">
              {dashboard.panels.map((panel) => (
                <ChartPanel
                  key={`${dashboard.uid}:${panel.id}`}
                  dashboardUid={dashboard.uid}
                  panel={panel}
                  time={time}
                  values={values}
                  multi={dashboard.variables.some((variable) => variable.multi)}
                  refreshMs={refreshMs}
                  syncKey={`charts-${dashboard.uid}`}
                  onZoom={onZoom}
                />
              ))}
            </div>
            <p className="charts-footnote">Arraste sobre um gráfico para ampliar o período. Trechos sombreados são lacunas reais de coleta: nunca são preenchidos.</p>
          </>
        )}
      </main>
    </div>
  );
}
