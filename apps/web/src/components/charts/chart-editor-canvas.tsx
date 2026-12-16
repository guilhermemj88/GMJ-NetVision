'use client';

import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Clipboard, Copy, GripVertical, MoveDiagonal2, Trash2 } from 'lucide-react';
import {
  CHART_GRID_COLUMNS,
  clampChartGridPos,
  placeChartPanel,
  type ChartDashboardDefinition,
  type ChartDashboardSection,
  type ChartGridPos,
  type ChartPanelDefinition,
  type ChartVariableValues,
} from '@gmj/shared';
import { ChartPanel, CHART_ROW_HEIGHT } from './chart-panel';
import { DashboardWidget, UplinksLiveProvider } from './dashboard-widget';

function placeInSection(panels: readonly ChartPanelDefinition[], id: string, target: ChartGridPos): ChartPanelDefinition[] {
  const moved = panels.find((panel) => panel.id === id);
  if (!moved) return [...panels];
  const scope = panels.filter((panel) => (panel.sectionId ?? '') === (moved.sectionId ?? ''));
  const placed = placeChartPanel(scope, id, target);
  const byId = new Map(placed.map((panel) => [panel.id, panel]));
  return panels.map((panel) => byId.get(panel.id) ?? panel);
}

/** Espaço entre linhas/colunas da grade (px) — igual ao `gap` de `.charts-grid`. */
export const CHART_GRID_GAP = 8;
/** Largura usada quando o navegador não informa a medida (ex.: testes). */
const FALLBACK_WIDTH = 960;

interface DragState {
  id: string;
  mode: 'move' | 'resize';
  pointerId: number;
  startX: number;
  startY: number;
  origin: ChartGridPos;
  preview: ChartGridPos;
}

export interface ChartEditorCanvasProps {
  dashboard: ChartDashboardDefinition;
  /** Chave de cache dos painéis (o rascunho não mistura com o guardado). */
  cacheKey: string;
  selectedId: string | null;
  values: ChartVariableValues;
  onSelect: (id: string) => void;
  onPlace: (id: string, gridPos: ChartGridPos) => void;
  onDuplicate: (id: string) => void;
  onCopy: (id: string) => void;
  onRemove: (id: string) => void;
  /** Painéis com problemas de validação (destacados). */
  invalidIds: ReadonlySet<string>;
}

/** Converte o deslocamento do ponteiro em colunas/linhas da grade de 24 colunas. */
export function pointerDeltaToGrid(
  dx: number,
  dy: number,
  gridWidth: number,
): { cols: number; rows: number } {
  const width = gridWidth > 0 ? gridWidth : FALLBACK_WIDTH;
  const column = (width + CHART_GRID_GAP) / CHART_GRID_COLUMNS;
  const row = CHART_ROW_HEIGHT + CHART_GRID_GAP;
  return { cols: Math.round(dx / column), rows: Math.round(dy / row) };
}

/**
 * Grade de edição: arrastar pela alça move o painel, o canto inferior direito redimensiona (encaixe nas 24 colunas).
 * Durante o arraste o layout mostra onde cada painel vai ficar; ao soltar vira UMA operação no histórico.
 * Teclado (painel focado): setas movem, Shift+setas redimensionam.
 */
export function ChartEditorCanvas({
  dashboard,
  cacheKey,
  selectedId,
  values,
  onSelect,
  onPlace,
  onDuplicate,
  onCopy,
  onRemove,
  invalidIds,
}: ChartEditorCanvasProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const layout = useMemo(
    () => (drag ? placeInSection(dashboard.panels, drag.id, drag.preview) : dashboard.panels),
    [dashboard.panels, drag],
  );

  const begin = (event: ReactPointerEvent<HTMLElement>, id: string, mode: DragState['mode']) => {
    if (event.button !== 0) return;
    const panel = dashboard.panels.find((item) => item.id === id);
    if (!panel) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    onSelect(id);
    setDrag({
      id,
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: panel.gridPos,
      preview: panel.gridPos,
    });
  };

  const move = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { cols, rows } = pointerDeltaToGrid(
      event.clientX - drag.startX,
      event.clientY - drag.startY,
      gridRef.current?.getBoundingClientRect().width ?? 0,
    );
    const { origin } = drag;
    const preview =
      drag.mode === 'move'
        ? clampChartGridPos({ ...origin, x: origin.x + cols, y: origin.y + rows })
        : clampChartGridPos({
            ...origin,
            w: Math.min(origin.w + cols, CHART_GRID_COLUMNS - origin.x),
            h: origin.h + rows,
          });
    if (
      preview.x !== drag.preview.x ||
      preview.y !== drag.preview.y ||
      preview.w !== drag.preview.w ||
      preview.h !== drag.preview.h
    )
      setDrag({ ...drag, preview });
  };

  const end = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { id, origin, preview } = drag;
    setDrag(null);
    if (
      preview.x !== origin.x ||
      preview.y !== origin.y ||
      preview.w !== origin.w ||
      preview.h !== origin.h
    )
      onPlace(id, preview);
  };

  const onKey = (event: KeyboardEvent<HTMLElement>, id: string) => {
    const panel = dashboard.panels.find((item) => item.id === id);
    if (!panel || event.target !== event.currentTarget) return;
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const delta = step[event.key];
    if (!delta) return;
    event.preventDefault();
    const pos = panel.gridPos;
    const next = event.shiftKey
      ? clampChartGridPos({
          ...pos,
          w: Math.min(pos.w + delta[0], CHART_GRID_COLUMNS - pos.x),
          h: pos.h + delta[1],
        })
      : clampChartGridPos({ ...pos, x: pos.x + delta[0], y: pos.y + delta[1] });
    if (next.x !== pos.x || next.y !== pos.y || next.w !== pos.w || next.h !== pos.h)
      onPlace(id, next);
  };

  const declaredSections = dashboard.sections ?? [];
  const hasDefault = layout.some((panel) => !panel.sectionId);
  const sections: ChartDashboardSection[] = [
    ...(hasDefault ? [{ id: '__default__', title: 'Geral' } satisfies ChartDashboardSection] : []),
    ...declaredSections,
  ];
  const sectioned = sections.length > 0;
  const hasUplinksWidgets = dashboard.panels.some((panel) => panel.type === 'widget' && panel.widget?.kind.startsWith('uplinks-'));
  const renderPanelEditor = (panel: ChartPanelDefinition) => {
        const selected = panel.id === selectedId;
        const dragging = drag?.id === panel.id;
        return (
          <div
            key={panel.id}
            className={`charts-edit-item ${selected ? 'is-selected' : ''} ${dragging ? 'is-dragging' : ''} ${invalidIds.has(panel.id) ? 'is-invalid' : ''}`}
            style={{
              gridColumn: `${panel.gridPos.x + 1} / span ${panel.gridPos.w}`,
              gridRow: `${panel.gridPos.y + 1} / span ${panel.gridPos.h}`,
            }}
            data-edit-panel={panel.id}
            data-grid={`${panel.gridPos.x},${panel.gridPos.y},${panel.gridPos.w},${panel.gridPos.h}`}
            tabIndex={0}
            role="group"
            aria-label={`Painel ${panel.title}: coluna ${panel.gridPos.x + 1}, linha ${panel.gridPos.y + 1}, ${panel.gridPos.w} × ${panel.gridPos.h}. Setas movem, Shift+setas redimensionam.`}
            onFocus={() => onSelect(panel.id)}
            onMouseDown={() => onSelect(panel.id)}
            onKeyDown={(event) => onKey(event, panel.id)}
          >
            <div className="charts-edit-item__bar">
              <span
                className="charts-edit-item__handle"
                aria-label={`Mover ${panel.title}`}
                title="Arraste para mover"
                onPointerDown={(event) => begin(event, panel.id, 'move')}
              >
                <GripVertical size={13} />
              </span>
              <span className="charts-edit-item__title">{panel.title}</span>
              <span className="charts-edit-item__size">
                {panel.gridPos.w}×{panel.gridPos.h}
              </span>
              <button
                type="button"
                className="charts-icon-button"
                aria-label={`Copiar ${panel.title}`}
                title="Copiar painel"
                onClick={() => onCopy(panel.id)}
              >
                <Clipboard size={12} />
              </button>
              <button
                type="button"
                className="charts-icon-button"
                aria-label={`Duplicar ${panel.title}`}
                title="Duplicar painel"
                onClick={() => onDuplicate(panel.id)}
              >
                <Copy size={12} />
              </button>
              <button
                type="button"
                className="charts-icon-button"
                aria-label={`Remover ${panel.title}`}
                title="Remover painel"
                onClick={() => onRemove(panel.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
            <div className="charts-edit-item__content">
              {invalidIds.has(panel.id) ? (
                <p className="charts-empty charts-edit-item__invalid">
                  Painel com problemas — corrija no inspetor. Nenhuma consulta é feita até a
                  definição ser válida.
                </p>
              ) : panel.type === 'widget' ? (
                <DashboardWidget panel={panel} time={panel.time ?? dashboard.time} refreshMs={null} flow={null} />
              ) : (
                <ChartPanel
                  dashboardUid={cacheKey}
                  panel={panel}
                  time={panel.time ?? dashboard.time}
                  values={values}
                  multi={dashboard.variables.some((variable) => variable.multi)}
                  refreshMs={null}
                  syncKey={`charts-${cacheKey}`}
                  onZoom={() => undefined}
                />
              )}
            </div>
            <span
              className="charts-edit-item__resize"
              aria-label={`Redimensionar ${panel.title}`}
              title="Arraste para redimensionar"
              onPointerDown={(event) => begin(event, panel.id, 'resize')}
            >
              <MoveDiagonal2 size={12} />
            </span>
          </div>
        );
  };

  const renderGrid = (sectionPanels: readonly ChartPanelDefinition[], sectionId?: string) => {
    const rows = Math.max(...sectionPanels.map((panel) => panel.gridPos.y + panel.gridPos.h), 8) + 4;
    return (
      <div
        className={`charts-grid charts-grid--edit ${drag ? 'is-dragging' : ''}`}
        style={{ gridTemplateRows: `repeat(${rows}, ${CHART_ROW_HEIGHT}px)` }}
        aria-label={sectionId ? `Grade da seção ${sectionId} (24 colunas)` : 'Grade de edição (24 colunas)'}
      >
        {sectionPanels.map(renderPanelEditor)}
        {drag && (drag.id && (dashboard.panels.find((panel) => panel.id === drag.id)?.sectionId ?? '__default__') === (sectionId ?? '__default__')) && (
          <div
            className="charts-edit-ghost"
            aria-hidden="true"
            style={{
              gridColumn: `${drag.preview.x + 1} / span ${drag.preview.w}`,
              gridRow: `${drag.preview.y + 1} / span ${drag.preview.h}`,
            }}
          />
        )}
      </div>
    );
  };

  return (
    <UplinksLiveProvider enabled={hasUplinksWidgets} time={dashboard.time} refreshMs={null}>
      <div
        ref={gridRef}
        className={`charts-editor-canvas${drag ? ' is-dragging' : ''}`}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={() => setDrag(null)}
      >
        {sectioned ? (
          sections.map((section) => {
            const filtered = section.id === '__default__' ? layout.filter((panel) => !panel.sectionId) : layout.filter((panel) => panel.sectionId === section.id);
            return (
              <section key={section.id} className="charts-editor-section" data-editor-section={section.id}>
                <header className="charts-editor-section__header">
                  <h3>{section.title}</h3>
                  <span>{filtered.length} painel(is)</span>
                </header>
                {filtered.length > 0 ? renderGrid(filtered, section.id) : <p className="charts-empty">Seção sem painéis.</p>}
              </section>
            );
          })
        ) : (
          renderGrid(layout)
        )}
      </div>
    </UplinksLiveProvider>
  );
}
