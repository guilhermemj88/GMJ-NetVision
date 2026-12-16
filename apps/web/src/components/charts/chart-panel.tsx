'use client';

import { useEffect, useMemo, useRef } from 'react';
import { hashKey, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ChevronLeft, ChevronRight, Clock3, Copy, GripVertical, Info, Loader2, Maximize2, X } from 'lucide-react';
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
import { useAuth } from '@/app/providers';
import { ChartsApiError, describeChartsError, queryCharts } from '@/lib/charts-api';
import { CHART_PANEL_CACHE, chartPanelQueryKey, chartPanelStaleMs, chartsCacheScope } from '@/lib/charts-panel-cache';
import { CHART_SOURCE_LABEL, describeSeriesStatus, formatChartDuration, formatChartValueConfigured, formatResolution } from '@/lib/charts-format';
import { chartUnitsText, type ChartPanelIdentity } from '@/lib/charts-layout';
import { chartQueryGate } from '@/lib/charts-query-gate';
import { buildComparisonPlotModel, buildPlotModel, summarizeAggregateAlignment, summarizeQuality } from '@/lib/charts-series';
import { softGaugeColor } from '../clients/clients-gauge';
import { UPlotChart } from './uplot-chart';
import { useInView } from './use-popover';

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
  /** Identidade no ecrã quando difere do painel (cópias partilham a consulta do original). */
  instanceId?: string;
  time: ChartDashboardTime;
  values: ChartVariableValues;
  multi: boolean;
  refreshMs: number | null;
  syncKey: string;
  onZoom: (fromMs: number, toMs: number) => void;
  /** Equipamento, interface e descrição exibidos no cabeçalho. */
  identity?: ChartPanelIdentity | null;
  /** Posição em fluxo (montagem temporária). Sem isto vale a `gridPos` do dashboard. */
  flow?: { span: number; newRow: boolean } | null;
  controls?: ChartPanelControls | null;
  /** Ação opcional de ampliação individual (ex.: aba CLIENTES); mantém a mesma consulta/cache. */
  onExpand?: () => void;
  /** Altura visual alternativa (ex.: modal), sem alterar a consulta original. */
  heightPx?: number;
  /** Indicação discreta de limitação do painel (ex.: "Parcial"). */
  badge?: string | null;
  /** Comparação com exatamente 24 h antes (efetiva para este painel). */
  compare?: boolean;
  /** Menu de ações do painel (editar, duplicar, copiar, ampliar, remover). */
  menu?: React.ReactNode;
  /** Mostra detalhes técnicos/qualidade (somente no painel ampliado ou em detalhes). */
  showDetails?: boolean;
}

export const CHART_COMPARE_SHIFT_MS = 24 * 60 * 60 * 1000;

export interface ChartPanelControls {
  onMove: (delta: number) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDrop: () => void;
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

/** Classes da posição em fluxo. A linha nova é CSS: fixar só o início no elemento anularia a largura (`span`). */
function flowClasses(flow: ChartPanelProps['flow']): string {
  if (!flow) return '';
  return ` charts-panel--flow${flow.newRow ? ' charts-panel--new-row' : ''}${flow.span < 12 ? ' charts-panel--third' : ''}`;
}

function panelStyle(panel: ChartPanelDefinition, flow: ChartPanelProps['flow'], minHeight: number): React.CSSProperties {
  const variables: Record<string, number> = flow
    ? { '--panel-span': flow.span }
    : { '--panel-x': panel.gridPos.x + 1, '--panel-w': panel.gridPos.w, '--panel-y': panel.gridPos.y + 1, '--panel-h': panel.gridPos.h };
  return { ...(variables as React.CSSProperties), minHeight };
}

export function ChartPanel({ dashboardUid, panel, time, values, multi, refreshMs, syncKey, onZoom, identity = null, flow = null, controls = null, onExpand, heightPx, badge = null, compare = false, menu = null, showDetails = false, instanceId = panel.id }: ChartPanelProps) {
  const ref = useRef<HTMLElement | null>(null);
  // Fora da tela não consulta nem atualiza: o carregamento acompanha a rolagem.
  const visible = useInView(ref);
  const expanded = useMemo(() => expandPanelQueries(panel, values), [panel, values]);
  const aggregates = useMemo(() => panel.aggregates ?? [], [panel.aggregates]);
  const missingVirtualTarget = expanded.queries.some((query) => query.metric.startsWith('virtual_interface.') && !query.target.virtualInterfaceId?.trim());
  const maxDataPoints = Math.min(1000, Math.max(120, panel.gridPos.w * 40));
  const legends = useMemo(
    () =>
      new Map<string, string | null | undefined>([
        ...expanded.queries.map((query) => [query.refId, query.legend] as const),
        ...aggregates.map((aggregate) => [aggregate.refId, aggregate.legend] as const),
      ]),
    [expanded, aggregates],
  );
  const sourceRefIds = useMemo(
    () => new Map(expanded.queries.map((query) => [query.refId, query.sourceRefId] as const)),
    [expanded],
  );
  const { user } = useAuth();
  // Contexto autorizado + parâmetros do pedido: remontar dentro da validade reutiliza a cache; mudar qualquer
  // parâmetro (período, variáveis, métricas) ou o utilizador/papel muda a chave e consulta de novo.
  const cacheScope = chartsCacheScope(user);
  const tzOffsetMinutes = -new Date().getTimezoneOffset();
  const compareActive = Boolean(compare && panel.type === 'timeseries' && expanded.missing.length === 0 && !missingVirtualTarget && (expanded.queries.length > 0 || aggregates.length > 0));
  const queryKey = useMemo(
    () => chartPanelQueryKey({ scope: cacheScope, timeFrom: time.from, timeTo: time.to, maxDataPoints, tzOffsetMinutes, queries: expanded.queries, aggregates }),
    [cacheScope, time.from, time.to, maxDataPoints, tzOffsetMinutes, expanded, aggregates],
  );
  const previousQueryKey = useMemo(
    () => chartPanelQueryKey({ scope: cacheScope, timeFrom: `24h-antes:${time.from}`, timeTo: `24h-antes:${time.to}`, maxDataPoints, tzOffsetMinutes, queries: expanded.queries, aggregates }),
    [cacheScope, time.from, time.to, maxDataPoints, tzOffsetMinutes, expanded, aggregates],
  );
  const queryClient = useQueryClient();
  const queryHash = useMemo(() => hashKey(queryKey), [queryKey]);
  const previousQueryHash = useMemo(() => hashKey(previousQueryKey), [previousQueryKey]);
  // Painel que sai da tela: a consulta que ainda espera na fila do gate é cancelada (nunca chega a ser enviada); a que já
  // está em voo é deixada concluir e fica em cache — não se desperdiça uma resposta já a caminho. Ao voltar, reutiliza o
  // cache ou consulta de novo se não houver dados válidos.
  useEffect(() => {
    if (visible) return;
    if (!chartQueryGate.isRunning(queryHash)) void queryClient.cancelQueries({ queryKey, exact: true });
    if (!chartQueryGate.isRunning(previousQueryHash)) void queryClient.cancelQueries({ queryKey: previousQueryKey, exact: true });
  }, [visible, queryClient, queryKey, queryHash, previousQueryKey, previousQueryHash]);

  const query = useQuery<PanelData>({
    queryKey,
    enabled: visible && !missingVirtualTarget && (expanded.queries.length > 0 || aggregates.length > 0),
    queryFn: ({ signal }) => chartQueryGate.run(async () => {
      // "now" é resolvido a cada busca: a atualização automática avança a janela relativa.
      const range = resolveChartTimeRange(time, Date.now());
      if (!range.ok) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', range.message);
      const response = await queryCharts(
        {
          from: range.fromMs,
          to: range.toMs,
          maxDataPoints,
          tzOffsetMinutes,
          queries: expanded.queries.map(({ refId, metric, target, reducer }) => ({ refId, metric, target, ...(reducer ? { reducer } : {}) })),
          ...(aggregates.length > 0
            ? {
                aggregates: aggregates.map(({ refId, operation, metric, sources, reducer }) => ({
                  refId,
                  operation,
                  metric,
                  sources: sources.map((source) => ({ interfaceId: source.interfaceId })),
                  ...(reducer ? { reducer } : {}),
                })),
              }
            : {}),
        },
        signal,
      );
      return { response, fromMs: range.fromMs, toMs: range.toMs };
    }, signal, queryHash),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof DOMException && error.name === 'AbortError') && !(error instanceof ChartsApiError && NO_RETRY_STATUS.has(error.status)) && count < 1,
    staleTime: chartPanelStaleMs(refreshMs),
    gcTime: CHART_PANEL_CACHE.gcMs,
  });

  const previousQuery = useQuery<PanelData>({
    queryKey: previousQueryKey,
    enabled: visible && compareActive,
    queryFn: ({ signal }) => chartQueryGate.run(async () => {
      const range = resolveChartTimeRange(time, Date.now());
      if (!range.ok) throw new ChartsApiError(400, 'CHARTS_RANGE_INVALID', range.message);
      const fromMs = range.fromMs - CHART_COMPARE_SHIFT_MS;
      const toMs = range.toMs - CHART_COMPARE_SHIFT_MS;
      const response = await queryCharts(
        {
          from: fromMs,
          to: toMs,
          maxDataPoints,
          tzOffsetMinutes,
          queries: expanded.queries.map(({ refId, metric, target, reducer }) => ({ refId, metric, target, ...(reducer ? { reducer } : {}) })),
          ...(aggregates.length > 0
            ? {
                aggregates: aggregates.map(({ refId, operation, metric, sources, reducer }) => ({
                  refId,
                  operation,
                  metric,
                  sources: sources.map((source) => ({ interfaceId: source.interfaceId })),
                  ...(reducer ? { reducer } : {}),
                })),
              }
            : {}),
        },
        signal,
      );
      return { response, fromMs, toMs };
    }, signal, previousQueryHash),
    refetchInterval: refreshMs ?? false,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof DOMException && error.name === 'AbortError') && !(error instanceof ChartsApiError && NO_RETRY_STATUS.has(error.status)) && count < 1,
    staleTime: chartPanelStaleMs(refreshMs),
    gcTime: CHART_PANEL_CACHE.gcMs,
  });

  const results = useMemo(() => query.data?.response.results ?? [], [query.data]);
  const previousResults = useMemo(() => (compareActive ? previousQuery.data?.response.results ?? [] : []), [compareActive, previousQuery.data]);
  const isVirtualPanel = panel.queries.some((query) => query.metric.startsWith('virtual_interface.')) || results.some((result) => result.target?.kind === 'VIRTUAL_INTERFACE');
  const virtualInfo = results.find((result) => result.virtual)?.virtual ?? null;
  const quality = summarizeQuality(results);
  const aggregateAlignment = useMemo(() => summarizeAggregateAlignment(results), [results]);
  const aggregateIncomplete = results.some((result) => Boolean(result.aggregate && (result.aggregate.incompleteBuckets > 0 || result.aggregate.noDataMembers > 0)));
  const badgeText = badge ?? (aggregateIncomplete ? 'Parcial' : null);
  const configuredLegend = (result: (typeof results)[number]): string | null => {
    const sourceRefId = sourceRefIds.get(result.refId) ?? result.refId;
    const styled = panel.fieldConfig?.series?.find((item) => item.refId === result.refId || item.refId === sourceRefId || item.refId === result.refId.replace(/_\d+$/, ''));
    return styled?.legend ?? legends.get(result.refId) ?? null;
  };
  const plotInputs = (items: typeof results) =>
    items.map((result) => ({
      result,
      legend: configuredLegend(result),
      multi,
      sourceRefId: sourceRefIds.get(result.refId) ?? result.refId,
    }));
  const model = useMemo(
    () =>
      panel.type === 'timeseries'
        ? compareActive
          ? buildComparisonPlotModel(plotInputs(results), plotInputs(previousResults), { shiftMs: CHART_COMPARE_SHIFT_MS, ...(panel.fieldConfig ? { style: panel.fieldConfig } : {}) })
          : buildPlotModel(plotInputs(results), panel.fieldConfig)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panel.type, panel.fieldConfig, compareActive, results, previousResults, legends, sourceRefIds, multi],
  );
  const notices = results
    .map((result) => ({ result, text: describeSeriesStatus(result) }))
    .filter((item): item is { result: (typeof results)[number]; text: string } => Boolean(item.text));
  const notes = isVirtualPanel ? [] : [...new Set(results.flatMap((result) => result.notes))];
  const previousError = compareActive && previousQuery.error ? describeChartsError(previousQuery.error) : null;
  const displayUnit = panel.fieldConfig?.unit;
  const decimals = panel.fieldConfig?.decimals;
  const gaugeResult = panel.type === 'gauge' ? results.find((result) => result.status === 'OK') ?? results[0] ?? null : null;
  const gaugeValue = (() => {
    if (!gaugeResult || gaugeResult.status !== 'OK') return null;
    if (gaugeResult.current) return gaugeResult.current.value;
    const last = gaugeResult.points[gaugeResult.points.length - 1];
    return last && Number.isFinite(last[1]) ? last[1] : null;
  })();
  const gaugeUnit = gaugeResult?.unit ?? 'bps';
  const gaugeConfig = panel.gauge ?? {};
  const gaugeThresholds = [...(gaugeConfig.thresholds ?? [])].sort((a, b) => (a.value ?? -Infinity) - (b.value ?? -Infinity));
  const gaugeThresholdColor = (() => {
    let selected = gaugeThresholds[0]?.color;
    for (const step of gaugeThresholds) {
      if (step.value === null || step.value === undefined || (gaugeValue !== null && gaugeValue >= step.value)) selected = step.color;
    }
    return gaugeConfig.color ?? selected ?? softGaugeColor('blue');
  })();
  const gaugeMax = gaugeConfig.max ?? (gaugeValue !== null ? Math.max(gaugeValue * 1.2, 1) : 1);
  const gaugeMin = gaugeConfig.min ?? 0;
  const gaugePercent = gaugeValue !== null && gaugeMax > gaugeMin ? Math.max(0, Math.min(100, ((gaugeValue - gaugeMin) / (gaugeMax - gaugeMin)) * 100)) : 0;
  const height = heightPx ?? panel.gridPos.h * CHART_ROW_HEIGHT;
  const plotHeight = Math.max(120, height - PANEL_CHROME - (notices.length ? 22 : 0));
  const error = query.error ? describeChartsError(query.error) : null;
  // Só há «um alvo» quando todas as séries são dele; num painel sobreposto o cabeçalho não escolhe o primeiro.
  const target = new Set(results.map((result) => result.target?.label ?? null)).size === 1 ? results[0]?.target ?? null : null;
  const targetName = identity?.target ?? (target ? target.label.replace(`${target.hostname} · `, '') : null);
  const deviceName = identity?.device ?? (target && target.label !== target.hostname ? target.hostname : null);
  // Painéis com alvo fixo (dashboards guardados a partir da tela, rascunhos do AION) levam o nome da interface na descrição.
  const literal = panel.queries.every((query) => Object.values(query.target).every((value) => !String(value).startsWith('$')));
  const subtitle = isVirtualPanel
    ? [targetName, chartUnitsText(panel)].filter(Boolean).join(' · ')
    : [deviceName, targetName, identity?.description ?? (literal ? panel.description : null), chartUnitsText(panel)].filter(Boolean).join(' · ');
  const name = [panel.title, targetName].filter(Boolean).join(' — ');

  return (
    <section
      ref={ref}
      className={`charts-panel charts-panel--${panel.type}${flowClasses(flow)}`}
      style={panelStyle(panel, flow, height)}
      aria-labelledby={`panel-${dashboardUid}-${instanceId}`}
      data-panel-id={instanceId}
      onDragOver={controls ? (event) => event.preventDefault() : undefined}
      onDrop={controls ? (event) => { event.preventDefault(); controls.onDrop(); } : undefined}
    >
      <header className="charts-panel__header">
        <div className="charts-panel__titles">
          <h3 id={`panel-${dashboardUid}-${instanceId}`} title={isVirtualPanel ? undefined : panel.description ?? undefined}>
            {panel.title}
            {query.isFetching && <Loader2 size={12} className="charts-spin" aria-label="Atualizando" />}
          </h3>
          {subtitle && <p className="charts-panel__identity" title={subtitle}>{subtitle}</p>}
        </div>
        {controls && (
          <div className="charts-panel__controls" role="group" aria-label={`Organizar painel ${name}`}>
            <span
              className="charts-panel__grip"
              draggable
              onDragStart={(event) => { event.dataTransfer?.setData('text/plain', instanceId); controls.onDragStart(); }}
              title="Arrastar para reordenar"
              aria-hidden="true"
            >
              <GripVertical size={13} />
            </span>
            <button type="button" className="charts-icon-button" aria-label={`Mover para antes: ${name}`} title="Mover para antes" onClick={() => controls.onMove(-1)}><ChevronLeft size={12} /></button>
            <button type="button" className="charts-icon-button" aria-label={`Mover para depois: ${name}`} title="Mover para depois" onClick={() => controls.onMove(1)}><ChevronRight size={12} /></button>
            <button type="button" className="charts-icon-button" aria-label={`Duplicar painel: ${name}`} title="Duplicar" onClick={controls.onDuplicate}><Copy size={12} /></button>
            <button type="button" className="charts-icon-button" aria-label={`Remover painel: ${name}`} title="Remover" onClick={controls.onRemove}><X size={12} /></button>
          </div>
        )}
        {(badgeText || onExpand) && (
          <div className="charts-panel__actions">
            {badgeText && (
              <span className="charts-panel__badge" title={panel.description ?? 'Painel parcialmente reproduzível'}>
                {badgeText}
              </span>
            )}
            {onExpand && (
              <button type="button" className="charts-icon-button" aria-label={`Ampliar gráfico: ${panel.title}`} title="Ampliar" onClick={onExpand}>
                <Maximize2 size={13} />
              </button>
            )}
          </div>
        )}
        {menu && <div className="charts-panel__menu-slot">{menu}</div>}
        {panel.type === 'timeseries' && quality.plotted > 0 && (!isVirtualPanel || showDetails) && (
          <dl className="charts-quality" aria-label="Qualidade dos dados">
            <div title="Maior entre o intervalo de agrupamento e a cadência real da coleta">
              <dt>Resolução</dt>
              <dd>{formatResolution(quality.resolution)}</dd>
            </div>
            {aggregateAlignment ? (
              <>
                <div title="Cobertura medida: somente intervalos em que todos os membros tinham amostra no próprio intervalo; não inclui pontos alinhados pela última amostra.">
                  <dt>Cobertura medida</dt>
                  <dd
                    className={
                      aggregateAlignment.measuredCoverage !== null && aggregateAlignment.measuredCoverage < 90
                        ? 'is-warn'
                        : ''
                    }
                  >
                    {aggregateAlignment.measuredCoverage === null
                      ? '—'
                      : `${aggregateAlignment.measuredCoverage.toLocaleString('pt-BR')}%`}
                  </dd>
                </div>
                <div title="Intervalos completos em que ao menos um membro usou a última amostra dentro da cadência observada (retenção máxima de 15 min). Não é cobertura medida.">
                  <dt>Alinhados</dt>
                  <dd className={aggregateAlignment.heldBuckets > 0 ? 'is-warn' : ''}>
                    {aggregateAlignment.heldBuckets}
                  </dd>
                </div>
              </>
            ) : (
              <div title="Pior cobertura entre as séries do painel">
                <dt>Cobertura</dt>
                <dd className={quality.coverage !== null && quality.coverage < 90 ? 'is-warn' : ''}>
                  {quality.coverage === null ? '—' : `${quality.coverage.toLocaleString('pt-BR')}%`}
                </dd>
              </div>
            )}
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
        ) : missingVirtualTarget ? (
          <p className="charts-empty">Selecione a interface virtual para ver este painel.</p>
        ) : error && !query.data ? (
          <div className="charts-error" role="alert" data-status={error.status ?? ''}>
            <AlertTriangle size={14} />
            <div>
              <strong>{error.title}</strong>
              <span>{error.detail}</span>
            </div>
          </div>
        ) : query.isPending ? (
          <div className="charts-skeleton" style={{ height: plotHeight }} aria-label={visible ? 'Carregando' : 'Carrega ao aparecer na tela'} />
        ) : panel.type === 'gauge' ? (
          <div className="charts-gauge" data-panel-id={instanceId} data-status={gaugeResult?.status ?? 'NO_DATA'}>
            {gaugeResult && gaugeResult.status === 'OK' && gaugeValue !== null ? (
              <>
                <span className="charts-gauge__value">{formatChartValueConfigured(gaugeValue, gaugeUnit, displayUnit, decimals)}</span>
                <div className="charts-gauge__bar" role="meter" aria-valuemin={gaugeMin} aria-valuemax={gaugeMax} aria-valuenow={gaugeValue}>
                  <span style={{ width: `${gaugePercent}%`, background: gaugeThresholdColor }} />
                </div>
                <span className="charts-gauge__meta">
                  {gaugeThresholds.length > 0 ? `Faixa de alerta configurada · ${gaugeThresholds.length} limite(s)` : 'Escala automática'}
                  {gaugeConfig.max !== undefined && gaugeConfig.max !== null
                    ? ` · máx. ${formatChartValueConfigured(gaugeConfig.max, gaugeUnit, displayUnit, decimals)}`
                    : ''}
                </span>
              </>
            ) : (
              <p className="charts-empty">
                {gaugeResult ? describeSeriesStatus(gaugeResult) ?? 'Valor indisponível.' : 'Nenhuma série com dados no período.'}
              </p>
            )}
          </div>
        ) : panel.type === 'timeseries' ? (
          model && model.series.length > 0 && query.data ? (
            // Virtualização (F3c): longe da tela o gráfico é desmontado (liberta canvas e uPlot); os dados ficam em cache.
            visible ? (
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
              <div className="charts-skeleton" style={{ height: plotHeight }} data-virtualized="true" aria-label="Gráfico fora da tela — carrega ao rolar" />
            )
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
              const label = chartLegendText(configuredLegend(result), chartMetricDefinition(result.metric)?.label ?? result.metric, result.target?.label ?? null, multi);
              return (
                <div className="charts-stat" key={result.refId} data-status={result.status}>
                  <span className="charts-stat__value">
                    {result.status === 'OK' && result.current
                      ? formatChartValueConfigured(result.current.value, result.unit, displayUnit, decimals)
                      : '—'}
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
        {previousError && (
          <p className="charts-notice charts-notice--warn" role="status">
            Comparação 24 h indisponível ({previousError.title}); a série atual continua sendo exibida sem valores históricos estimados.
          </p>
        )}
        {isVirtualPanel && showDetails && (
          <dl className="charts-virtual-details" aria-label="Detalhes da interface virtual">
            {virtualInfo ? (
              <>
                <div><dt>Interface virtual</dt><dd>{virtualInfo.name}</dd></div>
                {virtualInfo.description && <div><dt>Descrição</dt><dd>{virtualInfo.description}</dd></div>}
                <div><dt>Estado</dt><dd>{virtualInfo.state}</dd></div>
                <div><dt>Fresco</dt><dd>{virtualInfo.fresh ? 'sim' : 'não'}</dd></div>
                <div><dt>Cadência</dt><dd>{formatChartDuration(virtualInfo.cadenceSeconds)}</dd></div>
                <div><dt>Última amostra</dt><dd>{virtualInfo.lastSampleAt ? new Date(virtualInfo.lastSampleAt).toLocaleString('pt-BR') : '—'}</dd></div>
                <div><dt>Membros</dt><dd>{virtualInfo.membersPresent ?? '—'} / {virtualInfo.membersExpected}</dd></div>
                <div><dt>Alinhados</dt><dd>{virtualInfo.alignedMembers ?? '—'}</dd></div>
                <div><dt>Qualidade da origem</dt><dd>{virtualInfo.sourceQuality ?? '—'}</dd></div>
                <div><dt>Revisão</dt><dd>{virtualInfo.revisionVersion}</dd></div>
              </>
            ) : (
              <div><dt>Detalhes</dt><dd>Sem dados da interface virtual no período.</dd></div>
            )}
          </dl>
        )}
      </div>

      {(notices.length > 0 || expanded.truncated || (!isVirtualPanel && (notes.length > 0 || compareActive))) && (
        <footer className="charts-panel__footer">
          {notices.map(({ result, text }) => (
            <p key={result.refId} className={`charts-notice charts-notice--${result.status === 'NO_DATA' ? 'muted' : 'warn'}`} data-reason={result.reason ?? ''}>
              <AlertTriangle size={11} />
              <span>
                <strong>{chartLegendText(configuredLegend(result), chartMetricDefinition(result.metric)?.label ?? result.metric, result.target?.label ?? null, multi)}:</strong> {text}
              </span>
            </p>
          ))}
          {expanded.truncated && <p className="charts-notice charts-notice--warn">Seleção acima do limite de comparação: só as primeiras foram consultadas.</p>}
          {!isVirtualPanel && compareActive && (
            <p className="charts-notice charts-notice--muted">
              <Info size={11} />
              <span>
                Comparação: série histórica em laranja pontilhado, deslocada exatamente 24 h antes no eixo atual. Pontos
                alinhados pela retenção temporal são marcados com círculo; o tooltip mostra o horário original da amostra.
              </span>
            </p>
          )}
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
