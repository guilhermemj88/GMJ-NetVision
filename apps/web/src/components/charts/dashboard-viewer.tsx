'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw, Save, Undo2 } from 'lucide-react';
import {
  CHART_DASHBOARD_LIMITS,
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
import {
  applyPanelLayout,
  buildPanelInstancesReport,
  byReadingOrder,
  CHART_COLUMN_CHOICES,
  CHART_GRID_UNITS,
  CHART_SEPARATE_MAX_TARGETS,
  dashboardFamilies,
  dashboardFromView,
  draftFromPanels,
  duplicatePanel,
  EMPTY_CHART_LAYOUT,
  isCustomLayout,
  movePanel,
  removePanel,
  uniformColumns,
  viewDiffers,
  type ChartLayoutState,
  type ChartViewMode,
} from '@/lib/charts-layout';
import { ChartMetricPicker } from './chart-metric-picker';
import { ChartPanel } from './chart-panel';
import { ChartTimePicker } from './chart-time-picker';
import { ChartVariableBar, type ChartVariableLabels } from './chart-variable-bar';

export const REFRESH_LABEL: Record<ChartRefreshInterval, string> = { '30s': '30 s', '1m': '1 min', '5m': '5 min', '15m': '15 min' };

export interface DashboardViewerSave {
  label: string;
  disabled?: boolean;
  /** Mostrar mesmo sem diferenças (rascunho que ainda não existe guardado). */
  always?: boolean;
  /** Recebe a montagem da tela; quem chama abre o editor, onde o utilizador confirma. */
  onSave: (definition: ChartDashboardDefinition) => void;
}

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
  /** Montagem temporária (modo, métricas, colunas, remover, duplicar, reordenar). Desligada na pré-visualização do editor. */
  arrange?: boolean;
  /** Colunas já definidas pela origem (rascunho do AION). */
  initialColumns?: number;
  save?: DashboardViewerSave;
  /** O rascunho tal como está na tela, depois de ajustado (`null` = deixou de ser válido). */
  onArrangement?: (draft: ChartDashboardDefinition | null | undefined) => void;
}

/**
 * Visualizador: período, zoom, atualização automática, variáveis e painéis, com um painel por interface e métrica e uma
 * montagem temporária que só é gravada por «guardar», no editor. Deve ser remontado (key) ao trocar de dashboard.
 */
export function DashboardViewer({ dashboard, values, labels, onChangeVariable, badge, actions, cacheKey, arrange = true, initialColumns, save, onArrangement }: DashboardViewerProps) {
  const [time, setTime] = useState<ChartDashboardTime>(dashboard.time);
  const [zoomStack, setZoomStack] = useState<ChartDashboardTime[]>([]);
  const [refresh, setRefresh] = useState<ChartRefreshInterval | null>(dashboard.refresh ?? null);
  const [mode, setMode] = useState<ChartViewMode>('separate');
  // Um dashboard guardado em 3 colunas continua em 3 quando se remove ou move um painel.
  const [columns, setColumns] = useState<number>(() => initialColumns ?? uniformColumns(dashboard.panels) ?? 2);
  const [columnsChosen, setColumnsChosen] = useState(initialColumns !== undefined);
  const [layout, setLayout] = useState<ChartLayoutState>(EMPTY_CHART_LAYOUT);
  const [hidden, setHidden] = useState<string[]>([]);
  const dragged = useRef<string | null>(null);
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

  const hiddenFamilies = useMemo(() => new Set(hidden), [hidden]);
  const ordered = useMemo(() => ({ ...dashboard, panels: byReadingOrder(dashboard.panels) }), [dashboard]);
  const built = useMemo(() => buildPanelInstancesReport(ordered, { mode, values, labels, hiddenFamilies }), [ordered, mode, values, labels, hiddenFamilies]);
  const instances = built.instances;
  const panels = useMemo(() => (mode === 'separate' ? applyPanelLayout(instances, layout) : instances), [mode, instances, layout]);
  const visibleKeys = panels.map((item) => item.key);
  const comparable = dashboard.variables.some((variable) => variable.multi);
  // Com repetição por variável, a seleção múltipla aceita o mesmo teto do modo separado (64).
  const repeatDeclared = dashboard.panels.some((panel) => panel.repeat !== undefined);
  const families = comparable ? dashboardFamilies(dashboard) : [];
  // Sem nada separado nem ajustado, o dashboard conserva a sua própria grade (é o caso de um dashboard guardado).
  const flowing = mode === 'separate' && (columnsChosen || isCustomLayout(layout) || instances.some((item) => item.split));
  // No «Comparar» a grade é a do dashboard; com métricas escondidas ficariam buracos, por isso empilha a toda a largura.
  const stacked = mode === 'compare' && hiddenFamilies.size > 0;
  // Com várias métricas por interface, cada interface começa numa linha nova (enquanto a ordem for a original).
  const firstTarget = instances.find((item) => item.split)?.targetId;
  const rowPerTarget = flowing && !layout.order.length && instances.filter((item) => item.targetId === firstTarget && item.split).length > 1;

  const view = useMemo(
    () => (save ? dashboardFromView(dashboard, panels, { time, refresh, values, columns, flowing, stacked, rowPerTarget }) : null),
    [save, dashboard, panels, time, refresh, values, columns, flowing, stacked, rowPerTarget],
  );
  const canOfferSave = Boolean(save && view && (save.always || !view.ok || viewDiffers(dashboard, view.dashboard)));

  const arrangement = useMemo(
    () => (isCustomLayout(layout) ? draftFromPanels(dashboard, panels, columns) : undefined),
    [layout, dashboard, panels, columns],
  );
  useEffect(() => {
    onArrangement?.(arrangement);
  }, [arrangement, onArrangement]);

  const controlsFor = (panelKey: string) =>
    arrange && mode === 'separate'
      ? {
          onMove: (delta: number) => setLayout((current) => movePanel(current, visibleKeys, panelKey, { delta })),
          onDuplicate: () => setLayout((current) => duplicatePanel(current, visibleKeys, panelKey)),
          onRemove: () => setLayout((current) => removePanel(current, panelKey)),
          onDragStart: () => {
            dragged.current = panelKey;
          },
          onDrop: () => {
            const source = dragged.current;
            dragged.current = null;
            if (source) setLayout((current) => movePanel(current, visibleKeys, source, { targetKey: panelKey }));
          },
        }
      : null;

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
          {canOfferSave && save && view && (
            <button
              type="button"
              className="charts-button charts-button--primary charts-toolbar__save"
              disabled={save.disabled || !view.ok}
              title={!view.ok ? view.reason : save.disabled ? 'Sem permissão ou dashboards guardados indisponíveis' : 'Abre no editor para confirmar antes de gravar'}
              onClick={() => view.ok && save.onSave(view.dashboard)}
            >
              <Save size={14} /> <span>{save.label}</span>
            </button>
          )}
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

      <ChartVariableBar
        variables={dashboard.variables}
        values={values}
        labels={labels}
        onChange={onChangeVariable}
        maxValues={mode === 'separate' || repeatDeclared ? CHART_SEPARATE_MAX_TARGETS : CHART_DASHBOARD_LIMITS.maxMultiValues}
      />

      {arrange && (
        <div className="charts-builder" role="group" aria-label="Organização dos painéis">
          {comparable && (
            <div className="charts-segmented" role="group" aria-label="Modo de visualização">
              <button type="button" aria-pressed={mode === 'separate'} onClick={() => setMode('separate')}>Separado</button>
              <button type="button" aria-pressed={mode === 'compare'} onClick={() => setMode('compare')}>Comparar</button>
            </div>
          )}
          {families.length > 1 && <ChartMetricPicker families={families} hidden={hiddenFamilies} onApply={setHidden} />}
          {mode === 'separate' && (
            <label className="charts-refresh">
              <span>Colunas</span>
              <select aria-label="Colunas" value={columns} onChange={(event) => { setColumns(Number(event.target.value)); setColumnsChosen(true); }}>
                {CHART_COLUMN_CHOICES.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            </label>
          )}
          <span className="charts-builder__count">{panels.length} painéis</span>
          {mode === 'separate' && isCustomLayout(layout) && (
            <button type="button" className="charts-button" onClick={() => setLayout(EMPTY_CHART_LAYOUT)}>
              <Undo2 size={13} /> <span>Restaurar painéis</span>
            </button>
          )}
          <span className="charts-builder__note">
            {canOfferSave && view && !view.ok ? view.reason : save ? 'Ajustes só são gravados ao guardar e confirmar.' : 'Montagem temporária: nada é guardado.'}
          </span>
        </div>
      )}

      {catalogError && (
        <p className="charts-notice charts-notice--warn" role="status">Catálogo indisponível ({catalogError.title}). Os painéis tentam consultar mesmo assim.</p>
      )}
      {unavailable.length > 0 && (
        <details className="charts-availability">
          <summary>{unavailable.length === 1 ? '1 métrica indisponível' : `${unavailable.length} métricas indisponíveis`} nesta instalação</summary>
          <ul>
            {unavailable.map((metric) => (
              <li key={metric.id}>{metric.label}{metric.reason ? ` — ${describeUnavailableReason(metric.reason)}` : ''}</li>
            ))}
          </ul>
        </details>
      )}

      {built.truncated && (
        <p className="charts-notice charts-notice--warn" role="status">
          Limite de {CHART_DASHBOARD_LIMITS.maxExpandedPanels} painéis na tela: reduza os valores selecionados nas variáveis para ver os restantes.
        </p>
      )}

      <div className={`charts-grid${flowing || stacked ? ' charts-grid--flow' : ''}`}>
        {panels.map((item, index) => (
          <ChartPanel
            key={`${key}:${item.key}`}
            dashboardUid={key}
            panel={item.panel}
            instanceId={item.key}
            time={time}
            values={values}
            multi={comparable}
            refreshMs={refreshMs}
            syncKey={`charts-${key}`}
            onZoom={onZoom}
            identity={item.identity}
            flow={flowing ? { span: CHART_GRID_UNITS / columns, newRow: rowPerTarget && item.split && panels[index - 1]?.targetId !== item.targetId } : stacked ? { span: CHART_GRID_UNITS, newRow: false } : null}
            controls={controlsFor(item.key)}
          />
        ))}
        {panels.length === 0 && <p className="charts-empty">Todos os painéis foram removidos. Use «Restaurar painéis».</p>}
      </div>
      <p className="charts-footnote">Arraste sobre um gráfico para ampliar o período. Trechos sombreados são lacunas reais de coleta: nunca são preenchidos.</p>
    </>
  );
}
