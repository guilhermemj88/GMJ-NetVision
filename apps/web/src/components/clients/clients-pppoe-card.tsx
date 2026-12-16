'use client';

import { useMemo, useRef } from 'react';
import { hashKey, useQuery } from '@tanstack/react-query';
import { Clock3, Loader2, Users } from 'lucide-react';
import type { ChartPanelQuery, ChartQueryResponse } from '@gmj/shared';
import { resolveChartTimeRange } from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { ChartsApiError, describeChartsError, queryCharts } from '@/lib/charts-api';
import { CHART_PANEL_CACHE, chartPanelQueryKey, chartPanelStaleMs, chartsCacheScope } from '@/lib/charts-panel-cache';
import { chartQueryGate } from '@/lib/charts-query-gate';
import { describeSeriesStatus, formatChartDuration, formatChartValue } from '@/lib/charts-format';
import { useInView } from '../charts/use-popover';

const NO_RETRY_STATUS = new Set([400, 401, 403, 409]);
const PPPOE_TIME = { from: 'now-1h', to: 'now' };
const PPPOE_MAX_POINTS = 120;
const STALE_SECONDS = 15 * 60;

export interface ClientsPppoeCardProps {
  deviceId: string | null;
  hostName?: string;
  refreshMs: number | null;
}

/** Indicador atual de clientes PPPoE conectados (métrica CURRENT_ONLY do BRAS; nunca inventa histórico). */
export function ClientsPppoeCard({ deviceId, hostName = 'BHE-VTA-NE40-BRAS-01', refreshMs }: ClientsPppoeCardProps) {
  const ref = useRef<HTMLElement | null>(null);
  const visible = useInView(ref);
  const { user } = useAuth();
  const scope = chartsCacheScope(user);
  const tzOffsetMinutes = -new Date().getTimezoneOffset();
  const queries = useMemo<ChartPanelQuery[]>(
    () =>
      deviceId
        ? [{ refId: 'A', metric: 'device.ppp.online', target: { deviceId }, legend: 'Clientes PPPoE conectados' }]
        : [],
    [deviceId],
  );
  const keyInputs = useMemo(
    () => queries.map((query) => ({ refId: query.refId, metric: query.metric, target: query.target, ...(query.reducer ? { reducer: query.reducer } : {}) })),
    [queries],
  );
  const queryKey = useMemo(
    () => chartPanelQueryKey({ scope, timeFrom: PPPOE_TIME.from, timeTo: PPPOE_TIME.to, maxDataPoints: PPPOE_MAX_POINTS, tzOffsetMinutes, queries: keyInputs }),
    [scope, tzOffsetMinutes, keyInputs],
  );
  const queryHash = useMemo(() => hashKey(queryKey), [queryKey]);
  const query = useQuery<ChartQueryResponse>({
    queryKey,
    enabled: visible && queries.length > 0,
    queryFn: ({ signal }) =>
      chartQueryGate.run(async () => {
        const range = resolveChartTimeRange(PPPOE_TIME, Date.now());
        if (!range.ok) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', range.message);
        return queryCharts(
          {
            from: range.fromMs,
            to: range.toMs,
            maxDataPoints: PPPOE_MAX_POINTS,
            tzOffsetMinutes,
            queries: keyInputs,
          },
          signal,
        );
      }, signal, queryHash),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    retry: (count, error) => !(error instanceof DOMException && error.name === 'AbortError') && !(error instanceof ChartsApiError && NO_RETRY_STATUS.has(error.status)) && count < 1,
    staleTime: chartPanelStaleMs(refreshMs),
    gcTime: CHART_PANEL_CACHE.gcMs,
  });

  const result = query.data?.results[0] ?? null;
  const current = result?.status === 'OK' ? result.current : null;
  const value = current?.value ?? null;
  const ageSeconds = current?.ageSeconds ?? null;
  const stale = ageSeconds !== null && ageSeconds > STALE_SECONDS;
  const error = query.error ? describeChartsError(query.error) : null;
  const reason = result && result.status !== 'OK' ? describeSeriesStatus(result) : null;

  return (
    <article ref={ref} className="clients-pppoe" data-panel-id="clientes-pppoe">
      <div className="clients-pppoe__icon" aria-hidden="true"><Users size={18} /></div>
      <div className="clients-pppoe__body">
        <span className="clients-pppoe__eyebrow">Clientes PPPoE conectados</span>
        {!deviceId ? (
          <p className="clients-pppoe__empty">Equipamento BRAS indisponível no inventário desta operadora.</p>
        ) : query.isPending && visible ? (
          <span className="clients-pppoe__loading"><Loader2 size={14} className="charts-spin" /> Consultando BRAS…</span>
        ) : error && !query.data ? (
          <p className="clients-pppoe__empty">{error.title}: {error.detail}</p>
        ) : value === null ? (
          <p className="clients-pppoe__empty">{reason ?? 'Valor atual indisponível.'}</p>
        ) : (
          <>
            <strong className="clients-pppoe__value">{formatChartValue(value, 'sessions')}</strong>
            <span className={`clients-pppoe__meta${stale ? ' is-stale' : ''}`}>
              <Clock3 size={11} /> {hostName} · valor atual
              {current?.at ? ` em ${new Date(current.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}
              {ageSeconds !== null ? ` · há ${formatChartDuration(ageSeconds)}` : ''}
              {stale ? ' · desatualizado' : ''}
            </span>
          </>
        )}
      </div>
    </article>
  );
}
