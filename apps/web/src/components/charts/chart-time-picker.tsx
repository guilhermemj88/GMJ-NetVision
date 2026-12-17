'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { isRelativeChartTime, resolveChartTimeRange, type ChartDashboardTime } from '@gmj/shared';
import { useDismiss } from './use-popover';

export const CHART_TIME_PRESETS: ReadonlyArray<{ from: string; label: string }> = [
  { from: 'now-15m', label: '15 min' },
  { from: 'now-1h', label: '1 h' },
  { from: 'now-6h', label: '6 h' },
  { from: 'now-24h', label: '24 h' },
  { from: 'now-7d', label: '7 dias' },
  { from: 'now-30d', label: '30 dias' },
  { from: 'now-90d', label: '90 dias' },
  { from: 'now-365d', label: '365 dias' },
];

/** `datetime-local` (horário local, sem fuso) → ISO com fuso. */
export function localInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function isoToLocalInput(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function describeChartTime(time: ChartDashboardTime, nowMs = Date.now()): string {
  const preset = time.to === 'now' ? CHART_TIME_PRESETS.find((item) => item.from === time.from) : null;
  if (preset) return `Últimos ${preset.label}`;
  const range = resolveChartTimeRange(time, nowMs);
  if (!range.ok) return 'Período inválido';
  const format = (ms: number) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `${format(range.fromMs)} → ${format(range.toMs)}`;
}

export interface ChartTimePickerProps {
  time: ChartDashboardTime;
  onChange: (time: ChartDashboardTime) => void;
}

export function ChartTimePicker({ time, onChange }: ChartTimePickerProps) {
  const [open, setOpen] = useState(false);
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(ref, open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const range = resolveChartTimeRange(time, Date.now());
    if (range.ok) {
      setFromInput(isoToLocalInput(range.fromMs));
      setToInput(isoToLocalInput(range.toMs));
    }
    setError(null);
  }, [open, time]);

  const applyAbsolute = () => {
    const from = localInputToIso(fromInput);
    const to = localInputToIso(toInput);
    if (!from || !to) return setError('Informe início e fim.');
    const next = { from, to };
    const range = resolveChartTimeRange(next, Date.now());
    if (!range.ok) return setError(range.message);
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="charts-time" ref={ref}>
      <button type="button" className="charts-button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
        <CalendarClock size={14} />
        <span>{describeChartTime(time)}</span>
      </button>
      {open && (
        <div className="charts-time__popover" role="dialog" aria-label="Escolher período">
          <div className="charts-time__presets" role="group" aria-label="Períodos relativos">
            {CHART_TIME_PRESETS.map((preset) => (
              <button
                key={preset.from}
                type="button"
                className={time.from === preset.from && time.to === 'now' ? 'is-active' : ''}
                onClick={() => {
                  onChange({ from: preset.from, to: 'now' });
                  setOpen(false);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <fieldset className="charts-time__absolute">
            <legend>Período absoluto</legend>
            <label>
              Início
              <input type="datetime-local" value={fromInput} onChange={(event) => setFromInput(event.target.value)} />
            </label>
            <label>
              Fim
              <input type="datetime-local" value={toInput} onChange={(event) => setToInput(event.target.value)} />
            </label>
            {error && <p className="charts-time__error" role="alert">{error}</p>}
            <button type="button" className="charts-button charts-button--primary" onClick={applyAbsolute}>
              Aplicar
            </button>
          </fieldset>
          {!isRelativeChartTime(time.to) && <p className="charts-time__hint">Período absoluto: a atualização automática fica pausada.</p>}
        </div>
      )}
    </div>
  );
}
