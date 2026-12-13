'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw, Undo2 } from 'lucide-react';
import {
  CHART_REFRESH_INTERVALS,
  isRelativeChartTime,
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
import { ChartVariableBar, type ChartVariableLabels } from './chart-variable-bar';

export const REFRESH_LABEL: Record<ChartRefreshInterval, string> = { '30s': '30 s', '1m': '1 min', '5m': '5 min', '15m': '15 min' };

export interface DashboardViewerProps {
  dashboard: ChartDashboardDefinition;
  values: ChartVariableValues;
  labels: ChartVariableLabels;
  onChangeVariable: (name: ChartVariableName, ids: string[], names: Record<string, string>) => void;
  /** Selo ao lado do título (somente leitura, partilhado, rascunho…). */
  badge?: ReactNode;
  /** Ações do dashboard (editar, duplicar, exportar…). */
  actions?: ReactNode;
  /** Prefixo da chave de cache das consultas (o rascunho em pré-visualização não mistura com o guardado). */
  cacheKey?: string;
}

/**
 * Visualizador F3a: período, zoom, atualização automática, variáveis e painéis. O período começa no do dashboard;
 * o componente deve ser remontado (key) ao trocar de dashboard.
 */
export function DashboardViewer({ dashboard, values, labels, onChangeVariable, badge, actions, cacheKey }: DashboardViewerProps) {
  const [time, setTime] = useState<ChartDashboardTime>(dashboard.time);
  const [zoomStack, setZoomStack] = useState<ChartDashboardTime[]>([]);
  const [refresh, setRefresh] = useState<ChartRefreshInterval | null>(dashboard.refresh ?? null);
  const queryClient = useQueryClient();
  const key = cacheKey ?? dashboard.uid;

  const catalog = useQuery({
    queryKey: ['charts', 'catalog'],
    queryFn: ({ signal }) => fetchChartCatalog(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });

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
  const catalogError = catalog.error ? describeChartsError(catalog.error) : null;
  const blocking = catalogError && [401, 403, 409].includes(catalogError.status ?? 0) ? catalogError : null;
  const unavailable = (catalog.data?.metrics ?? []).filter((metric) => !metric.available);

  if (blocking) {
    return (
      <div className="charts-blocking" role="alert" data-status={blocking.status ?? ''}>
        <AlertTriangle size={18} />
        <strong>{blocking.title}</strong>
        <span>{blocking.detail}</span>
      </div>
    );
  }

  return (
    <>
      <div className="charts-toolbar">
        <h1 className="charts-toolbar__title">
          {dashboard.title}
          {badge}
        </h1>
        <div className="charts-toolbar__actions">
          {actions}
          <ChartTimePicker time={time} onChange={(next) => changeTime(next)} />
          <button type="button" className="charts-button" onClick={zoomOut} disabled={zoomStack.length === 0} title="Voltar ao período anterior">
            <Undo2 size={14} /> <span>Voltar</span>
          </button>
          <label className="charts-refresh">
            <span>Atualizar</span>
            <select aria-label="Atualização automática" value={refresh ?? ''} onChange={(event) => setRefresh((event.target.value || null) as ChartRefreshInterval | null)}>
              <option value="">Desligado</option>
              {(Object.keys(CHART_REFRESH_INTERVALS) as ChartRefreshInterval[]).map((interval) => (
                <option key={interval} value={interval}>{REFRESH_LABEL[interval]}</option>
              ))}
            </select>
          </label>
          <button type="button" className="charts-button" aria-label="Atualizar agora" onClick={() => void queryClient.invalidateQueries({ queryKey: ['charts', 'panel'] })}>
            <RefreshCw size={14} />
          </button>
        </div>
      </div>
      {dashboard.description && <p className="charts-description">{dashboard.description}</p>}
      {refresh && !relative && <p className="charts-notice charts-notice--muted">Atualização automática pausada: o período é absoluto.</p>}

      <ChartVariableBar variables={dashboard.variables} values={values} labels={labels} onChange={onChangeVariable} />

      {catalogError && (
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
            key={`${key}:${panel.id}`}
            dashboardUid={key}
            panel={panel}
            time={time}
            values={values}
            multi={dashboard.variables.some((variable) => variable.multi)}
            refreshMs={refreshMs}
            syncKey={`charts-${key}`}
            onZoom={onZoom}
          />
        ))}
      </div>
      <p className="charts-footnote">Arraste sobre um gráfico para ampliar o período. Trechos sombreados são lacunas reais de coleta: nunca são preenchidos.</p>
    </>
  );
}
