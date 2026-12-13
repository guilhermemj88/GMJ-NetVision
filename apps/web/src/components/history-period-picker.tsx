'use client';

import { useState } from 'react';
import { HISTORY_RANGE_ERROR_MESSAGES, validateHistoryRange, type HistoryPeriod } from '@gmj/shared';
import { fromLocalInputValue, toLocalInputValue } from '@/lib/history-range';

export type HistorySelection =
  | { kind: 'preset'; period: HistoryPeriod }
  | { kind: 'custom'; from: string; to: string };

const PRESETS: Array<{ period: HistoryPeriod; label: string }> = [
  { period: '15m', label: '15m' },
  { period: '1h', label: '1h' },
  { period: '6h', label: '6h' },
  { period: '24h', label: '24h' },
  { period: '7d', label: '7d' },
  { period: '30d', label: '30d' },
  { period: '90d', label: '90d' },
  { period: '180d', label: '180d' },
  { period: '365d', label: '1 ano' },
];

const DEFAULT_CUSTOM_SPAN_MS = 30 * 86_400_000;

export function HistoryPeriodPicker({
  selection,
  onChange,
}: {
  selection: HistorySelection;
  onChange: (selection: HistorySelection) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const customActive = editing || selection.kind === 'custom';

  const openCustom = () => {
    if (!from || !to) {
      const now = Date.now();
      setFrom(toLocalInputValue(now - DEFAULT_CUSTOM_SPAN_MS));
      setTo(toLocalInputValue(now));
    }
    setError(null);
    setEditing(true);
  };

  const apply = () => {
    const fromMs = fromLocalInputValue(from);
    const toMs = fromLocalInputValue(to);
    const problem = validateHistoryRange(fromMs, toMs, Date.now());
    if (problem) {
      setError(HISTORY_RANGE_ERROR_MESSAGES[problem]);
      return;
    }
    setError(null);
    onChange({ kind: 'custom', from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() });
  };

  return (
    <>
      <div className="period-picker period-picker--extended" role="group" aria-label="Período do histórico">
        {PRESETS.map((item) => {
          const active = !editing && selection.kind === 'preset' && selection.period === item.period;
          return (
            <button
              key={item.period}
              type="button"
              className={active ? 'is-active' : ''}
              aria-pressed={active}
              onClick={() => {
                setEditing(false);
                setError(null);
                onChange({ kind: 'preset', period: item.period });
              }}
            >
              {item.label}
            </button>
          );
        })}
        <button type="button" className={customActive ? 'is-active' : ''} aria-pressed={customActive} onClick={openCustom}>
          Personalizado
        </button>
      </div>
      {customActive && (
        <form
          className="history-custom"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <label>
            <span>Início</span>
            <input type="datetime-local" name="history-from" value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label>
            <span>Fim</span>
            <input type="datetime-local" name="history-to" value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
          <button type="submit">Aplicar</button>
          {error && (
            <p className="history-custom__error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </>
  );
}
