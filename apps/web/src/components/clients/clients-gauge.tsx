'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { hashKey, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock3, Loader2, RotateCcw } from 'lucide-react';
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
// 30 min / 10 pontos = 5 min por intervalo (mínimo do contrato): a coleta SNMP varia de ~5 a 7 min,
// então intervalos de 1 min deixavam somas multi-interface sem nenhum bucket completo.
const GAUGE_MAX_POINTS = 10;
const STALE_SECONDS = 15 * 60;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

// Paleta padrão suavizada: os nomes/cores do Grafana viram tons menos saturados para não competir com os dados.
const SOFT_GAUGE_COLORS: Record<string, string> = {
  blue: '#7896b8',
  'dark-blue': '#6c88a8',
  'semi-dark-blue': '#708dab',
  'light-blue': '#8aa9c4',
  'super-light-blue': '#9ab5cb',
  red: '#c08080',
  'dark-red': '#ad7373',
  'light-red': '#c99191',
  yellow: '#c2ad75',
  'dark-yellow': '#b09b66',
  'light-yellow': '#cbb98a',
  '#eab839': '#c2a56b',
  '#6ed0e0': '#79aeb8',
  green: '#7da890',
  'dark-green': '#6d957f',
  'light-green': '#8fb5a1',
  orange: '#c79c76',
  'dark-orange': '#b48d6b',
  purple: '#9b8db5',
  'dark-purple': '#877a9f',
  gray: '#8d99a6',
};

export function softGaugeColor(raw: string | null | undefined): string {
  const key = (raw ?? '').trim().toLowerCase();
  if (!key) return SOFT_GAUGE_COLORS.blue!;
  if (SOFT_GAUGE_COLORS[key]) return SOFT_GAUGE_COLORS[key]!;
  if (!HEX_COLOR.test(key)) return SOFT_GAUGE_COLORS.blue!;
  // Cores hex desconhecidas (de outros catálogos) também são suavizadas em direção a um neutro claro.
  const mix = (channel: number) => Math.round(channel * 0.62 + 154 * 0.38);
  return `#${[1, 3, 5].map((offset) => mix(Number.parseInt(key.slice(offset, offset + 2), 16)).toString(16).padStart(2, '0')).join('')}`;
}

export interface ClientsGaugeProps {
  id: string;
  operator?: string;
  title: string;
  panel: ChartPanelDefinition;
  gauge: ClientsGaugeSpec;
  refreshMs: number | null;
  badge?: string | null;
  tooltip?: string;
}

function thresholdColor(value: number | null, gauge: ClientsGaugeSpec): string {
  const steps = [...gauge.thresholds].sort((left, right) => (left.value ?? -Infinity) - (right.value ?? -Infinity));
  let color = softGaugeColor(steps[0]?.color ?? 'blue');
  for (const step of steps) {
    if (step.value === null || step.value === undefined || (value !== null && value >= step.value)) color = softGaugeColor(step.color);
  }
  return color;
}

export function ClientsGauge({ id, operator, title, panel, gauge, refreshMs, badge = null, tooltip }: ClientsGaugeProps) {
  const storageKey = `netvision.clients.gaugeColor.${operator ?? 'default'}.${id}`;
  const [customColor, setCustomColor] = useState<string | null>(null);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      setCustomColor(saved && HEX_COLOR.test(saved) ? saved.toLowerCase() : null);
    } catch {
      setCustomColor(null);
    }
  }, [storageKey]);
  const chooseColor = (next: string) => {
    const normalized = next.toLowerCase();
    if (!HEX_COLOR.test(normalized)) return;
    setCustomColor(normalized);
    try {
      window.localStorage.setItem(storageKey, normalized);
    } catch {
      // Preferência visual local; indisponível não impede o uso do indicador.
    }
  };
  const resetColor = () => {
    setCustomColor(null);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // idem
    }
  };

  const defaultColor = softGaugeColor(gauge.thresholds[0]?.color ?? 'blue');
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
  const color = customColor ?? thresholdColor(value, gauge);
  const pickerColor = customColor ?? (value !== null ? color : defaultColor);
  const error = query.error ? describeChartsError(query.error) : null;
  const emptyReason = result && result.status !== 'OK' ? describeSeriesStatus(result) : null;

  return (
    <article ref={ref} className={`clients-gauge${badge ? ' clients-gauge--partial' : ''}`} data-panel-id={id}>
      <header className="clients-gauge__header">
        <h3 title={tooltip ?? panel.description}>{title}</h3>
        <div className="clients-gauge__tools">
          {customColor ? (
            <button
              type="button"
              className="clients-gauge__color-reset"
              title="Restaurar cor padrão"
              aria-label={`Restaurar cor padrão de ${title}`}
              onClick={resetColor}
            >
              <RotateCcw size={11} />
            </button>
          ) : null}
          <input
            type="color"
            className="clients-gauge__color"
            aria-label={`Cor de ${title}`}
            title="Escolher cor deste indicador"
            value={pickerColor}
            onChange={(event) => chooseColor(event.target.value)}
          />
          {badge ? <span className="charts-panel__badge" title={tooltip ?? panel.description}>{badge}</span> : null}
        </div>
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
