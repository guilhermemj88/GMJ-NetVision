'use client';

import { useMemo, useRef } from 'react';
import { hashKey, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock3, Loader2 } from 'lucide-react';
import type { ChartPanelDefinition, ChartQueryResponse } from '@gmj/shared';
import { resolveChartTimeRange } from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { ChartsApiError, describeChartsError, queryCharts } from '@/lib/charts-api';
import { CHART_PANEL_CACHE, chartPanelQueryKey, chartPanelStaleMs, chartsCacheScope } from '@/lib/charts-panel-cache';
import { chartQueryGate } from '@/lib/charts-query-gate';
import { describeSeriesStatus, formatChartDuration, formatChartValue } from '@/lib/charts-format';
import { useInView } from '../charts/use-popover';
import type { ClientsGaugeSpec } from './clients-catalog';

const NO_RETRY_STATUS = new Set([400, 401, 403, 409]);
const GAUGE_TIME = { from: 'now-30m', to: 'now' };
const GAUGE_MAX_POINTS = 30;
const STALE_SECONDS = 15 * 60;

export interface ClientsGaugeProps {
  id: string;
  title: string;
  panel: ChartPanelDefinition;
  gauge: ClientsGaugeSpec;
  refreshMs: number | null;
  badge?: string | null;
  tooltip?: string;
}

function thresholdColor(value: number | null, gauge: ClientsGaugeSpec): string {
  const steps = [...gauge.thresholds].sort((left, right) => (left.value ?? -Infinity) - (right.value ?? -Infinity));
  let color = steps[0]?.color ?? '#45b7d9';
  for (const step of steps) {
    if (step.value === null || step.value === undefined || (value !== null && value >= step.value)) color = step.color;
  }
  return color;
}

export function ClientsGauge({ id, title, panel, gauge, refreshMs, badge = null, tooltip }: ClientsGaugeProps) {
  const ref = useRef<HTMLElement | null>(null);
  const visible = useInView(ref);
  const { user } = useAuth();
  const scope = chartsCacheScope(user);
  const tzOffsetMinutes = -new Date().getTimezoneOffset();
  const queries = useMemo(
    () => panel.queries.map((query) => ({ refId: query.refId, metric: query.metric, target: query.target, ...(query.reducer ? { reducer: query.reducer } : {}) })),
    [panel.queries],
  );
  const aggregates = panel.aggregates ?? [];
  const queryKey = useMemo(
    () => chartPanelQueryKey({ scope, timeFrom: GAUGE_TIME.from, timeTo: GAUGE_TIME.to, maxDataPoints: GAUGE_MAX_POINTS, tzOffsetMinutes, queries, aggregates }),
    [scope, tzOffsetMinutes, queries, aggregates],
  );
  const queryHash = useMemo(() => hashKey(queryKey), [queryKey]);
  const query = useQuery<{ response: ChartQueryResponse; fromMs: number; toMs: number }>({
    queryKey,
    enabled: visible && (queries.length > 0 || aggregates.length > 0),
    queryFn: ({ signal }) =>
      chartQueryGate.run(async () => {
        const range = resolveChartTimeRange(GAUGE_TIME, Date.now());
        if (!range.ok) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', range.message);
        const response = await queryCharts(
          {
            from: range.fromMs,
            to: range.toMs,
            maxDataPoints: GAUGE_MAX_POINTS,
            tzOffsetMinutes,
            queries,
            ...(aggregates.length ? { aggregates: aggregates.map(({ refId, operation, metric, sources, reducer }) => ({ refId, operation, metric, sources: sources.map((source) => ({ interfaceId: source.interfaceId })), ...(reducer ? { reducer } : {}) })) } : {}),
          },
          signal,
        );
        return { response, fromMs: range.fromMs, toMs: range.toMs };
      }, signal, queryHash),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    retry: (count, error) => !(error instanceof DOMException && error.name === 'AbortError') && !(error instanceof ChartsApiError && NO_RETRY_STATUS.has(error.status)) && count < 1,
    staleTime: chartPanelStaleMs(refreshMs),
    gcTime: CHART_PANEL_CACHE.gcMs,
  });

  const result = query.data?.response.results.find((item) => item.status === 'OK') ?? query.data?.response.results[0] ?? null;
  let value: number | null = null;
  let lastAt: number | null = null;
  if (result?.status === 'OK') {
    if (result.current) {
      value = result.current.value;
      lastAt = result.current.at ? Date.parse(result.current.at) : null;
    } else if (result.points.length > 0) {
      const last = result.points[result.points.length - 1]!;
      value = Number.isFinite(last[1]) ? last[1] : null;
      lastAt = last[0];
    }
  }
  const ageSeconds = lastAt !== null ? Math.max(0, Math.round((Date.now() - lastAt) / 1000)) : null;
  const stale = ageSeconds !== null && ageSeconds > STALE_SECONDS;
  const max = gauge.max ?? (value !== null ? Math.max(value * 1.2, 1) : 1);
  const percent = value !== null && max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const color = thresholdColor(value, gauge);
  const error = query.error ? describeChartsError(query.error) : null;
  const emptyReason = result && result.status !== 'OK' ? describeSeriesStatus(result) : null;

  return (
    <article ref={ref} className={`clients-gauge${badge ? ' clients-gauge--partial' : ''}`} data-panel-id={id}>
      <header className="clients-gauge__header">
        <h3 title={tooltip ?? panel.description}>{title}</h3>
        {badge ? <span className="charts-panel__badge" title={tooltip ?? panel.description}>{badge}</span> : null}
      </header>
      {query.isPending && visible ? (
        <div className="clients-gauge__skeleton" aria-label="Carregando indicador"><Loader2 size={14} className="charts-spin" /></div>
      ) : !visible ? (
        <div className="clients-gauge__skeleton" aria-label="Indicador fora da tela" />
      ) : error && !query.data ? (
        <p className="clients-gauge__empty"><AlertTriangle size={12} /> {error.title}</p>
      ) : value === null ? (
        <p className="clients-gauge__empty">
          <AlertTriangle size={12} /> {emptyReason ?? 'Sem dados recentes disponíveis (ausência não é zero).'}
        </p>
      ) : (
        <>
          <div className="clients-gauge__value" style={{ color }}>
            {formatChartValue(value, 'bps')}
          </div>
          <div className="clients-gauge__track" role="img" aria-label={`${title}: ${formatChartValue(value, 'bps')} de ${formatChartValue(max, 'bps')}`}>
            <span style={{ width: `${percent}%`, background: color }} />
          </div>
          <p className={`clients-gauge__meta${stale ? ' is-stale' : ''}`}>
            <Clock3 size={11} /> último intervalo
            {ageSeconds !== null ? ` · há ${formatChartDuration(ageSeconds)}` : ''}
            {stale ? ' · desatualizado' : ''}
          </p>
        </>
      )}
      {tooltip && badge ? <p className="clients-panel-note">{tooltip}</p> : null}
    </article>
  );
}
