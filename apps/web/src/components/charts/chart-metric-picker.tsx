'use client';

import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { chartFamilyLabel } from '@/lib/charts-layout';
import { useDismiss } from './use-popover';

/** Quais métricas viram painéis. Mesma regra dos outros seletores: nada muda antes de «Aplicar seleção». */
export function ChartMetricPicker({ families, hidden, onApply }: { families: string[]; hidden: ReadonlySet<string>; onApply: (hidden: string[]) => void }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(ref, draft !== null, () => setDraft(null));
  const shown = families.filter((family) => !hidden.has(family));

  return (
    <div className="charts-variable charts-metric-picker" ref={ref}>
      <button type="button" className="charts-button" aria-haspopup="dialog" aria-expanded={draft !== null} onClick={() => setDraft(draft ? null : shown)}>
        <span>Métricas: {shown.length}/{families.length}</span>
        <ChevronDown size={13} />
      </button>
      {draft && (
        <div className="charts-variable__popover" role="dialog" aria-label="Escolher métricas">
          <div className="charts-variable__list">
            {families.map((family) => (
              <label key={family} className="charts-check">
                <input type="checkbox" checked={draft.includes(family)} onChange={() => setDraft(draft.includes(family) ? draft.filter((item) => item !== family) : [...draft, family])} />
                <span>{chartFamilyLabel(family)}</span>
              </label>
            ))}
          </div>
          <p className="charts-variable__hint">{draft.length} selecionada(s)</p>
          <div className="charts-selection-actions">
            <button type="button" className="charts-button" onClick={() => setDraft([])}>Limpar</button>
            <button type="button" className="charts-button" onClick={() => setDraft(null)}>Cancelar</button>
            <button
              type="button"
              className="charts-button charts-button--primary"
              disabled={draft.length === 0}
              onClick={() => {
                onApply(families.filter((family) => !draft.includes(family)));
                setDraft(null);
              }}
            >
              Aplicar seleção
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
