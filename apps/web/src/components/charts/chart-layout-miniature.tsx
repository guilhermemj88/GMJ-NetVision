'use client';

import { CHART_GRID_COLUMNS, type ChartPanelDefinition } from '@gmj/shared';

/** Miniatura do layout (24 colunas) para pré-visualização sem consultar dados. */
export function ChartLayoutMiniature({ panels, highlight }: { panels: readonly ChartPanelDefinition[]; highlight?: string | null }) {
  const rows = Math.max(4, ...panels.map((panel) => panel.gridPos.y + panel.gridPos.h));
  return (
    <div className="charts-miniature" role="img" aria-label={`Layout com ${panels.length} painéis`} style={{ aspectRatio: `${CHART_GRID_COLUMNS} / ${Math.min(rows, 60) * 0.9}` }}>
      {panels.map((panel) => (
        <span
          key={panel.id}
          className={`charts-miniature__panel charts-miniature__panel--${panel.type} ${panel.id === highlight ? 'is-highlight' : ''}`}
          style={{
            left: `${(panel.gridPos.x / CHART_GRID_COLUMNS) * 100}%`,
            width: `${(panel.gridPos.w / CHART_GRID_COLUMNS) * 100}%`,
            top: `${(panel.gridPos.y / rows) * 100}%`,
            height: `${(panel.gridPos.h / rows) * 100}%`,
          }}
          title={panel.title}
        >
          <em>{panel.title}</em>
        </span>
      ))}
    </div>
  );
}
