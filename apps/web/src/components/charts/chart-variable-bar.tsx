'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Search, X } from 'lucide-react';
import { CHART_DASHBOARD_LIMITS, type ChartDashboardVariable, type ChartVariableName, type ChartVariableOption, type ChartVariableValues } from '@gmj/shared';
import { describeChartsError, fetchChartVariables, type ChartVariableKind } from '@/lib/charts-api';
import { useDismiss } from './use-popover';

const KIND: Record<ChartVariableName, ChartVariableKind> = {
  site: 'sites',
  device: 'hosts',
  interface: 'interfaces',
  bgpPeer: 'bgp-peers',
};

/** Rótulos dos valores escolhidos (para os chips e as legendas antes da resposta da API). */
export type ChartVariableLabels = Partial<Record<ChartVariableName, Record<string, string>>>;

export interface ChartVariableBarProps {
  variables: ChartDashboardVariable[];
  values: ChartVariableValues;
  labels: ChartVariableLabels;
  onChange: (name: ChartVariableName, ids: string[], labels: Record<string, string>) => void;
  /** Teto da seleção múltipla: comparar (8) ou separar em painéis (64). */
  maxValues?: number;
}

/** Uma mudança a montante limpa as variáveis dependentes (POP → equipamento → interface/peer). */
export function dependentsOf(name: ChartVariableName): ChartVariableName[] {
  if (name === 'site') return ['device', 'interface', 'bgpPeer'];
  if (name === 'device') return ['interface', 'bgpPeer'];
  return [];
}

export function ChartVariableBar({ variables, values, labels, onChange, maxValues = CHART_DASHBOARD_LIMITS.maxMultiValues }: ChartVariableBarProps) {
  // Sem variáveis (rascunho com alvos fixos) não há barra: ficaria uma faixa vazia.
  if (variables.length === 0) return null;
  return (
    <div className="charts-variables" role="group" aria-label="Variáveis do dashboard">
      {variables.map((variable) => (
        <VariablePicker key={variable.name} variable={variable} values={values} labels={labels} onChange={onChange} maxValues={maxValues} />
      ))}
    </div>
  );
}

interface SelectionDraft {
  ids: string[];
  names: Record<string, string>;
}

type VariablePickerProps = { variable: ChartDashboardVariable; maxValues: number } & Omit<ChartVariableBarProps, 'variables' | 'maxValues'>;

function VariablePicker({ variable, values, labels, onChange, maxValues }: VariablePickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Seleção múltipla: o que se marca é um rascunho até «Aplicar seleção».
  const [draft, setDraft] = useState<SelectionDraft>({ ids: [], names: {} });
  const ref = useRef<HTMLDivElement | null>(null);
  const close = () => {
    setOpen(false);
    setSearch('');
  };
  useDismiss(ref, open, close);
  const site = values.site?.[0];
  const devices = values.device ?? [];
  const needsDevice = variable.name === 'interface' || variable.name === 'bgpPeer';
  const blocked = needsDevice && devices.length === 0;
  const selected = values[variable.name] ?? [];
  const multi = variable.multi === true;

  const query = useQuery({
    queryKey: ['charts', 'variables', variable.name, site ?? '', devices.join(','), search.trim()],
    enabled: open && !blocked,
    queryFn: ({ signal }) =>
      fetchChartVariables(
        KIND[variable.name],
        {
          ...(search.trim() ? { q: search } : {}),
          ...(variable.name === 'device' && site ? { site } : {}),
          ...(needsDevice ? { deviceId: devices } : {}),
        },
        signal,
      ),
    staleTime: 60_000,
  });

  const toggle = (option: ChartVariableOption) => {
    if (!multi) {
      onChange(variable.name, [option.value], { [option.value]: option.text });
      close();
      return;
    }
    setDraft((current) => {
      if (current.ids.includes(option.value)) return { ...current, ids: current.ids.filter((id) => id !== option.value) };
      if (current.ids.length >= maxValues) return current;
      return { ids: [...current.ids, option.value], names: { ...current.names, [option.value]: option.text } };
    });
  };

  const openOrCancel = () => {
    if (open) return close();
    setDraft({ ids: selected, names: labels[variable.name] ?? {} });
    setOpen(true);
  };

  const addListed = (options: ChartVariableOption[]) => {
    setDraft((current) => {
      const added = options.filter((option) => !current.ids.includes(option.value)).slice(0, Math.max(0, maxValues - current.ids.length));
      return {
        ids: [...current.ids, ...added.map((option) => option.value)],
        names: { ...current.names, ...Object.fromEntries(added.map((option) => [option.value, option.text])) },
      };
    });
  };

  const apply = () => {
    onChange(variable.name, draft.ids, draft.names);
    close();
  };

  const summary = selected.length === 0
    ? blocked ? 'Escolha o equipamento' : 'Selecionar'
    : selected.length === 1
      ? labels[variable.name]?.[selected[0]!] ?? selected[0]!
      : `${selected.length} selecionadas`;
  const error = query.error ? describeChartsError(query.error) : null;

  return (
    <div className={`charts-variable ${open ? 'is-open' : ''}`} ref={ref}>
      <span className="charts-variable__label" id={`var-${variable.name}`}>{variable.label}</span>
      <div className="charts-variable__control">
        <button
          type="button"
          className="charts-button charts-variable__toggle"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={`var-${variable.name}`}
          disabled={blocked}
          onClick={openOrCancel}
        >
          <span>{summary}</span>
          <ChevronDown size={13} />
        </button>
        {selected.length > 0 && (
          <button type="button" className="charts-icon-button" aria-label={`Limpar ${variable.label}`} onClick={() => onChange(variable.name, [], {})}>
            <X size={12} />
          </button>
        )}
      </div>
      {open && !blocked && (
        <div className="charts-variable__popover">
          <label className="charts-search">
            <Search size={12} />
            <input
              autoFocus
              type="search"
              maxLength={64}
              placeholder="Buscar"
              aria-label={`Buscar ${variable.label}`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          {multi && (
            <p className="charts-variable__hint">
              {draft.ids.length} selecionada(s) · máximo {maxValues}
            </p>
          )}
          {error ? (
            <p className="charts-notice charts-notice--warn" role="alert">{error.title}: {error.detail}</p>
          ) : query.isPending ? (
            <p className="charts-variable__hint">Carregando…</p>
          ) : (
            <ul role="listbox" aria-multiselectable={multi} aria-label={variable.label}>
              {(query.data?.options ?? []).map((option) => {
                const checked = multi ? draft.ids.includes(option.value) : selected.includes(option.value);
                const full = multi && !checked && draft.ids.length >= maxValues;
                return (
                  <li key={option.value}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={checked}
                      disabled={full}
                      className={checked ? 'is-selected' : ''}
                      onClick={() => toggle(option)}
                    >
                      {multi && <input type="checkbox" readOnly checked={checked} tabIndex={-1} aria-hidden="true" />}
                      <span>{option.text}</span>
                      {typeof option.meta?.hostname === 'string' && variable.name !== 'device' && <small>{option.meta.hostname}</small>}
                      {typeof option.meta?.site === 'string' && variable.name === 'device' && <small>{option.meta.site}</small>}
                    </button>
                  </li>
                );
              })}
              {query.data && query.data.options.length === 0 && <li className="charts-variable__hint">Nada encontrado.</li>}
            </ul>
          )}
          {query.data?.pagination.hasMore && <p className="charts-variable__hint">Mostrando {query.data.pagination.returned} de {query.data.pagination.total}; refine a busca.</p>}
          {multi && (
            <div className="charts-selection-actions">
              <button type="button" className="charts-button" disabled={!query.data?.options.length} onClick={() => addListed(query.data?.options ?? [])}>Marcar listadas</button>
              <button type="button" className="charts-button" onClick={() => setDraft((current) => ({ ...current, ids: [] }))}>Limpar</button>
              <button type="button" className="charts-button" onClick={close}>Cancelar</button>
              <button type="button" className="charts-button charts-button--primary" onClick={apply}>Aplicar seleção</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
