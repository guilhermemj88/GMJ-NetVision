'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Search, X } from 'lucide-react';
import { CHART_DASHBOARD_LIMITS, type ChartDashboardVariable, type ChartVariableName, type ChartVariableOption, type ChartVariableValues } from '@gmj/shared';
import { describeChartsError, fetchChartVariables, type ChartVariableKind } from '@/lib/charts-api';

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
}

/** Uma mudança a montante limpa as variáveis dependentes (POP → equipamento → interface/peer). */
export function dependentsOf(name: ChartVariableName): ChartVariableName[] {
  if (name === 'site') return ['device', 'interface', 'bgpPeer'];
  if (name === 'device') return ['interface', 'bgpPeer'];
  return [];
}

export function ChartVariableBar({ variables, values, labels, onChange }: ChartVariableBarProps) {
  return (
    <div className="charts-variables" role="group" aria-label="Variáveis do dashboard">
      {variables.map((variable) => (
        <VariablePicker key={variable.name} variable={variable} values={values} labels={labels} onChange={onChange} />
      ))}
    </div>
  );
}

function VariablePicker({ variable, values, labels, onChange }: { variable: ChartDashboardVariable } & Omit<ChartVariableBarProps, 'variables'>) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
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
    const current = labels[variable.name] ?? {};
    if (!multi) {
      onChange(variable.name, [option.value], { [option.value]: option.text });
      setOpen(false);
      return;
    }
    if (selected.includes(option.value)) {
      onChange(variable.name, selected.filter((id) => id !== option.value), current);
    } else if (selected.length < CHART_DASHBOARD_LIMITS.maxMultiValues) {
      onChange(variable.name, [...selected, option.value], { ...current, [option.value]: option.text });
    }
  };

  const summary = selected.length === 0
    ? blocked ? 'Escolha o equipamento' : 'Selecionar'
    : selected.length === 1
      ? labels[variable.name]?.[selected[0]!] ?? selected[0]!
      : `${selected.length} selecionadas`;
  const error = query.error ? describeChartsError(query.error) : null;

  return (
    <div className={`charts-variable ${open ? 'is-open' : ''}`}>
      <span className="charts-variable__label" id={`var-${variable.name}`}>{variable.label}</span>
      <div className="charts-variable__control">
        <button
          type="button"
          className="charts-button charts-variable__toggle"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={`var-${variable.name}`}
          disabled={blocked}
          onClick={() => setOpen((value) => !value)}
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
              {selected.length}/{CHART_DASHBOARD_LIMITS.maxMultiValues} para comparar
            </p>
          )}
          {error ? (
            <p className="charts-notice charts-notice--warn" role="alert">{error.title}: {error.detail}</p>
          ) : query.isPending ? (
            <p className="charts-variable__hint">Carregando…</p>
          ) : (
            <ul role="listbox" aria-multiselectable={multi} aria-label={variable.label}>
              {(query.data?.options ?? []).map((option) => {
                const checked = selected.includes(option.value);
                const full = multi && !checked && selected.length >= CHART_DASHBOARD_LIMITS.maxMultiValues;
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
        </div>
      )}
    </div>
  );
}
