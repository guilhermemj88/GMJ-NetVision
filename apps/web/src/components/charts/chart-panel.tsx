'use client';

import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock3, Info, Loader2 } from 'lucide-react';
import {
  chartLegendText,
  chartMetricDefinition,
  expandPanelQueries,
  resolveChartTimeRange,
  type ChartDashboardTime,
  type ChartPanelDefinition,
  type ChartQueryResponse,
  type ChartVariableName,
  type ChartVariableValues,
} from '@gmj/shared';
import { ChartsApiError, describeChartsError, queryCharts } from '@/lib/charts-api';
import { CHART_SOURCE_LABEL, describeSeriesStatus, formatChartDuration, formatChartValue, formatResolution } from '@/lib/charts-format';
import { buildPlotModel, summarizeQuality } from '@/lib/charts-series';
import { UPlotChart } from './uplot-chart';

/** Altura de uma linha da grade (px). */
export const CHART_ROW_HEIGHT = 34;
const PANEL_CHROME = 92;

const VARIABLE_LABEL: Record<ChartVariableName, string> = {
  site: 'POP',
  device: 'equipamento',
  interface: 'interface',
  bgpPeer: 'peer BGP',
};

export interface ChartPanelProps {
  dashboardUid: string;
  panel: ChartPanelDefinition;
  time: ChartDashboardTime;
  values: ChartVariableValues;
  multi: boolean;
  refreshMs: number | null;
  syncKey: string;
  onZoom: (fromMs: number, toMs: number) => void;
}

interface PanelData {
  response: ChartQueryResponse;
  fromMs: number;
  toMs: number;
}

const NO_RETRY_STATUS = new Set([400, 401, 403, 409]);

/** Valor atual com leitura mais antiga que isto é destacado como desatualizado (a coleta normal é de minutos). */
export const CHART_STALE_CURRENT_SECONDS = 15 * 60;
const isStale = (ageSeconds: number | null | undefined) => typeof ageSeconds === 'number' && ageSeconds > CHART_STALE_CURRENT_SECONDS;

export function ChartPanel({ dashboardUid, panel, time, values, multi, refreshMs, syncKey, onZoom }: ChartPanelProps) {
  const expanded = useMemo(() => expandPanelQueries(panel, values), [panel, values]);
  const maxDataPoints = Math.min(1000, Math.max(120, panel.gridPos.w * 40));
  const legends = useMemo(() => new Map(expanded.queries.map((query) => [query.refId, query.legend])), [expanded]);

  const query = useQuery<PanelData>({
    queryKey: ['charts', 'panel', dashboardUid, panel.id, time.from, time.to, maxDataPoints, expanded.queries.map((item) => `${item.refId}:${item.metric}:${Object.values(item.target)[0]}:${item.reducer ?? ''}`)],
    enabled: expanded.queries.length > 0,
    queryFn: async ({ signal }) => {
      // "now" é resolvido a cada busca: a atualização automática avança a janela relativa.
      const range = resolveChartTimeRange(time, Date.now());
      if (!range.ok) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', range.message);
      const response = await queryCharts(
        {
          from: range.fromMs,
          to: range.toMs,
          maxDataPoints,
          tzOffsetMinutes: -new Date().getTimezoneOffset(),
          queries: expanded.queries.map(({ refId, metric, target, reducer }) => ({ refId, metric, target, ...(reducer ? { reducer } : {}) })),
        },
        signal,
      );
      return { response, fromMs: range.fromMs, toMs: range.toMs };
    },
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof ChartsApiError && NO_RETRY_STATUS.has(error.status)) && count < 1,
    staleTime: 15_000,
  });

  const results = useMemo(() => query.data?.response.results ?? [], [query.data]);
  const quality = summarizeQuality(results);
  const model = useMemo(
    () => (panel.type === 'timeseries' ? buildPlotModel(results.map((result) => ({ result, legend: legends.get(result.refId) ?? null, multi }))) : null),
    [panel.type, results, legends, multi],
  );
  const notices = results
    .map((result) => ({ result, text: describeSeriesStatus(result) }))
    .filter((item): item is { result: (typeof results)[number]; text: string } => Boolean(item.text));
  const notes = [...new Set(results.flatMap((result) => result.notes))];
  const height = panel.gridPos.h * CHART_ROW_HEIGHT;
  const plotHeight = Math.max(120, height - PANEL_CHROME - (notices.length ? 22 : 0));
  const error = query.error ? describeChartsError(query.error) : null;

  return (
    <section
      className={`charts-panel charts-panel--${panel.type}`}
      style={{ '--panel-x': panel.gridPos.x + 1, '--panel-w': panel.gridPos.w, '--panel-y': panel.gridPos.y + 1, '--panel-h': panel.gridPos.h, minHeight: height } as React.CSSProperties}
      aria-labelledby={`panel-${dashboardUid}-${panel.id}`}
      data-panel-id={panel.id}
    >
      <header className="charts-panel__header">
        <h3 id={`panel-${dashboardUid}-${panel.id}`} title={panel.description ?? undefined}>
          {panel.title}
          {query.isFetching && <Loader2 size={12} className="charts-spin" aria-label="Atualizando" />}
        </h3>
        {panel.type === 'timeseries' && quality.plotted > 0 && (
          <dl className="charts-quality" aria-label="Qualidade dos dados">
            <div title="Maior entre o intervalo de agrupamento e a cadência real da coleta">
              <dt>Resolução</dt>
              <dd>{formatResolution(quality.resolution)}</dd>
            </div>
            <div title="Pior cobertura entre as séries do painel">
              <dt>Cobertura</dt>
              <dd className={quality.coverage !== null && quality.coverage < 90 ? 'is-warn' : ''}>
                {quality.coverage === null ? '—' : `${quality.coverage.toLocaleString('pt-BR')}%`}
              </dd>
            </div>
            <div title="Trechos sem coleta (sombreados no gráfico, nunca preenchidos)">
              <dt>Lacunas</dt>
              <dd className={quality.gaps > 0 ? 'is-warn' : ''}>{quality.gaps}</dd>
            </div>
            <div>
              <dt>Fonte</dt>
              <dd>{quality.sources.map((source) => CHART_SOURCE_LABEL[source]).join(', ') || '—'}</dd>
            </div>
          </dl>
        )}
      </header>

      <div className="charts-panel__body">
        {expanded.missing.length > 0 ? (
          <p className="charts-empty">
            Selecione {expanded.missing.map((name) => VARIABLE_LABEL[name]).join(' e ')} para ver este painel.
          </p>
        ) : error && !query.data ? (
          <div className="charts-error" role="alert" data-status={error.status ?? ''}>
            <AlertTriangle size={14} />
            <div>
              <strong>{error.title}</strong>
              <span>{error.detail}</span>
            </div>
          </div>
        ) : query.isPending ? (
          <div className="charts-skeleton" style={{ height: plotHeight }} aria-label="Carregando" />
        ) : panel.type === 'timeseries' ? (
          model && model.series.length > 0 && query.data ? (
            <UPlotChart
              model={model}
              fromMs={query.data.fromMs}
              toMs={query.data.toMs}
              height={plotHeight}
              syncKey={syncKey}
              onZoom={onZoom}
              ariaLabel={`Gráfico: ${panel.title}`}
            />
          ) : (
            <p className="charts-empty">
              {results.length > 0 && results.every((result) => result.status === 'UNAVAILABLE' || result.status === 'ERROR')
                ? 'Indisponível nesta instalação — motivo abaixo. Nenhum valor foi estimado.'
                : 'Nenhuma série com dados no período.'}
            </p>
          )
        ) : (
          <div className="charts-stat-list">
            {results.map((result) => {
              const label = chartLegendText(legends.get(result.refId) ?? null, chartMetricDefinition(result.metric)?.label ?? result.metric, result.target?.label ?? null, multi);
              return (
                <div className="charts-stat" key={result.refId} data-status={result.status}>
                  <span className="charts-stat__value">
                    {result.status === 'OK' && result.current ? formatChartValue(result.current.value, result.unit) : '—'}
                  </span>
                  <span className="charts-stat__label">{label}</span>
                  <span className={`charts-stat__meta ${isStale(result.current?.ageSeconds) ? 'is-stale' : ''}`}>
                    <Clock3 size={11} /> valor atual · sem histórico
                    {result.current?.ageSeconds !== null && result.current?.ageSeconds !== undefined
                      ? ` · há ${formatChartDuration(result.current.ageSeconds)}`
                      : ''}
                    {isStale(result.current?.ageSeconds) ? ' · desatualizado' : ''}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {error && query.data && (
          <p className="charts-notice charts-notice--warn" role="status">
            Última atualização falhou ({error.title}); exibindo os dados anteriores.
          </p>
        )}
      </div>

      {(notices.length > 0 || notes.length > 0 || expanded.truncated) && (
        <footer className="charts-panel__footer">
          {notices.map(({ result, text }) => (
            <p key={result.refId} className={`charts-notice charts-notice--${result.status === 'NO_DATA' ? 'muted' : 'warn'}`} data-reason={result.reason ?? ''}>
              <AlertTriangle size={11} />
              <span>
                <strong>{chartLegendText(legends.get(result.refId) ?? null, chartMetricDefinition(result.metric)?.label ?? result.metric, result.target?.label ?? null, multi)}:</strong> {text}
              </span>
            </p>
          ))}
          {expanded.truncated && <p className="charts-notice charts-notice--warn">Seleção acima do limite de comparação: só as primeiras foram consultadas.</p>}
          {notes.map((note) => (
            <p key={note} className="charts-notice charts-notice--muted">
              <Info size={11} />
              <span>{note}</span>
            </p>
          ))}
        </footer>
      )}
    </section>
  );
}
