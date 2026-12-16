'use client';

import { useEffect, useRef } from 'react';
import uPlot, { type AlignedData, type Options } from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { ChartUnit } from '@gmj/shared';
import { formatChartAxis, formatChartValue, formatChartAxisConfigured, formatChartValueConfigured } from '@/lib/charts-format';
import type { PlotModel } from '@/lib/charts-series';

export interface UPlotChartProps {
  model: PlotModel;
  fromMs: number;
  toMs: number;
  height: number;
  /** Chave de sincronização do cursor entre painéis do mesmo dashboard. */
  syncKey: string;
  /** Arraste horizontal: aplica o período selecionado ao dashboard inteiro. */
  onZoom?: (fromMs: number, toMs: number) => void;
  ariaLabel: string;
}

const AXIS_STROKE = '#718491';
const GRID_STROKE = 'rgba(38, 54, 66, 0.7)';
const GAP_FILL = 'rgba(210, 94, 97, 0.08)';
const GAP_EDGE = 'rgba(210, 94, 97, 0.35)';

function scaleKey(unit: ChartUnit) {
  return `u-${unit}`;
}

/** Rótulos do eixo de tempo em pt-BR (24 h); a data aparece na primeira marca e a cada troca de dia. */
export function formatTimeTicks(ticks: readonly number[], incrementSeconds: number): string[] {
  let lastDay = '';
  return ticks.map((tick) => {
    const date = new Date(tick * 1000);
    const day = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    if (incrementSeconds >= 28 * 86_400) return date.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
    if (incrementSeconds >= 86_400) return day;
    const time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false });
    const label = day !== lastDay ? `${time}\n${day}` : time;
    lastDay = day;
    return label;
  });
}

export function buildUplotOptions(
  model: PlotModel,
  props: Pick<UPlotChartProps, 'fromMs' | 'toMs' | 'height' | 'syncKey' | 'onZoom'>,
  width: number,
): Options {
  const [primary, secondary] = model.units;
  const scales: Options['scales'] = { x: { time: true, range: () => [props.fromMs / 1000, props.toMs / 1000] } };
  for (const unit of model.units) {
    const axisRange = unit === primary && (model.axisMin !== undefined || model.axisMax !== undefined)
      ? { range: (_u: uPlot, min: number, max: number): [number, number] => [model.axisMin ?? min, model.axisMax ?? max] }
      : {};
    scales[scaleKey(unit)] = { auto: true, ...axisRange };
  }

  const axes: Options['axes'] = [
    {
      stroke: AXIS_STROKE,
      grid: { stroke: GRID_STROKE, width: 1 },
      ticks: { stroke: GRID_STROKE },
      size: 44,
      values: (_u, ticks, _axis, _space, increment) => formatTimeTicks(ticks, increment),
    },
  ];
  if (primary) {
    axes.push({
      scale: scaleKey(primary),
      stroke: AXIS_STROKE,
      grid: { stroke: GRID_STROKE, width: 1 },
      size: 72,
      values: (_u, ticks) => ticks.map((tick) => (model.displayUnit ? formatChartAxisConfigured(tick, primary, model.displayUnit, model.decimals) : formatChartAxis(tick, primary))),
    });
  }
  if (secondary) {
    axes.push({ scale: scaleKey(secondary), side: 1, stroke: AXIS_STROKE, grid: { show: false }, size: 72, values: (_u, ticks) => ticks.map((tick) => formatChartAxis(tick, secondary)) });
  }

  return {
    width,
    height: props.height,
    scales,
    axes,
    legend: { show: true, live: true },
    cursor: {
      sync: { key: props.syncKey, setSeries: false },
      drag: { x: true, y: false, setScale: false },
      points: { size: 6 },
    },
    series: [
      { label: 'Horário', value: (_u, value) => (value === null ? '—' : new Date(value * 1000).toLocaleString('pt-BR')) },
      ...model.series.map((series) => ({
        label: series.label,
        scale: scaleKey(series.unit),
        stroke: series.color,
        width: series.width ?? 1.5,
        ...(series.dash ? { dash: series.dash } : {}),
        spanGaps: false,
        points: { show: false },
        value: (u: uPlot, value: number | null, _seriesIdx: number, idx: number | null) => {
          const plotTs = idx !== null && idx !== undefined ? Number(u.data[0]?.[idx]) : NaN;
          const display = model.displayUnit && series.unit === primary ? model.displayUnit : undefined;
          let text = formatChartValueConfigured(value, series.unit, display, model.decimals);
          if (!Number.isFinite(plotTs)) return text;
          const shifted = series.shiftMs ?? 0;
          const originalMs = plotTs * 1000 - shifted;
          if (shifted !== 0) {
            text += ` · original ${new Date(originalMs).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
          }
          if (series.alignedPoints?.includes(plotTs * 1000)) text += ' · alinhado pela retenção';
          return text;
        },
      })),
    ],
    hooks: {
      setSelect: [
        (u) => {
          if (!props.onZoom || u.select.width < 4) return;
          const from = u.posToVal(u.select.left, 'x') * 1000;
          const to = u.posToVal(u.select.left + u.select.width, 'x') * 1000;
          u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
          if (to > from) props.onZoom(Math.round(from), Math.round(to));
        },
      ],
      drawClear: [
        (u) => {
          // Lacunas declaradas pela API: sombreadas, nunca preenchidas.
          const { ctx } = u;
          ctx.save();
          for (const gap of model.previousGaps ?? []) {
            const left = u.valToPos(Math.max(gap.fromMs, props.fromMs) / 1000, 'x', true);
            const right = u.valToPos(Math.min(gap.toMs, props.toMs) / 1000, 'x', true);
            if (!(right > left)) continue;
            ctx.fillStyle = 'rgba(245, 158, 11, 0.06)';
            ctx.fillRect(left, u.bbox.top, right - left, u.bbox.height);
            ctx.fillStyle = 'rgba(245, 158, 11, 0.3)';
            ctx.fillRect(left, u.bbox.top, 1, u.bbox.height);
            ctx.fillRect(right - 1, u.bbox.top, 1, u.bbox.height);
          }
          for (const gap of model.gaps) {
            const left = u.valToPos(Math.max(gap.fromMs, props.fromMs) / 1000, 'x', true);
            const right = u.valToPos(Math.min(gap.toMs, props.toMs) / 1000, 'x', true);
            if (!(right > left)) continue;
            ctx.fillStyle = GAP_FILL;
            ctx.fillRect(left, u.bbox.top, right - left, u.bbox.height);
            ctx.fillStyle = GAP_EDGE;
            ctx.fillRect(left, u.bbox.top, 1, u.bbox.height);
            ctx.fillRect(right - 1, u.bbox.top, 1, u.bbox.height);
          }
          ctx.restore();
        },
      ],
      draw: [
        (u) => {
          const withAligned = model.series.filter((series) => (series.alignedPoints?.length ?? 0) > 0);
          if (withAligned.length === 0) return;
          const { ctx } = u;
          ctx.save();
          model.series.forEach((series, seriesIndex) => {
            if (!series.alignedPoints?.length) return;
            const aligned = new Set(series.alignedPoints);
            const values = u.data[seriesIndex + 1];
            if (!values) return;
            const safeValues = values;
            ctx.strokeStyle = series.color;
            ctx.lineWidth = 1.5;
            for (let index = 0; index < u.data[0].length; index += 1) {
              const xValue = Number(u.data[0][index]);
              const tMs = xValue * 1000;
              if (!aligned.has(tMs)) continue;
              const y = safeValues[index];
              if (y === null || y === undefined || !Number.isFinite(Number(y))) continue;
              const x = u.valToPos(xValue, 'x', true);
              const py = u.valToPos(Number(y), scaleKey(series.unit), true);
              ctx.beginPath();
              ctx.arc(x, py, 3, 0, Math.PI * 2);
              ctx.stroke();
            }
          });
          ctx.restore();
        },
      ],
    },
  };
}

export function UPlotChart({ model, fromMs, toMs, height, syncKey, onZoom, ariaLabel }: UPlotChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(onZoom);
  zoomRef.current = onZoom;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const width = Math.max(240, container.clientWidth);
    const options = buildUplotOptions(model, { fromMs, toMs, height, syncKey, onZoom: (from, to) => zoomRef.current?.(from, to) }, width);
    const plot = new uPlot(options, model.data as AlignedData, container);
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          const next = Math.max(240, Math.floor(entries[0]?.contentRect.width ?? width));
          if (next !== plot.width) plot.setSize({ width: next, height });
        });
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      plot.destroy();
    };
  }, [model, fromMs, toMs, height, syncKey]);

  return <div ref={containerRef} className="charts-plot" role="img" aria-label={ariaLabel} />;
}
