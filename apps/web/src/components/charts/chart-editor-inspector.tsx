'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  CHART_DASHBOARD_LIMITS,
  CHART_METRICS,
  CHART_REFRESH_INTERVALS,
  CHART_REPEAT_VARIABLES,
  CHART_VARIABLE_NAMES,
  type ChartCatalogEntry,
  type ChartDashboardDefinition,
  type ChartDashboardVariable,
  type ChartDashboardVisibility,
  type ChartDraftOperation,
  type ChartEntityKind,
  type ChartGridPos,
  type ChartMetricDefinition,
  type ChartPanelDefinition,
  type ChartPanelQuery,
  type ChartPanelTarget,
  type ChartPanelType,
  type ChartRepeatVariable,
  type ChartReducer,
  type ChartRefreshInterval,
  type ChartVariableName,
} from '@gmj/shared';
import { fetchChartVariables, type ChartVariableKind } from '@/lib/charts-api';
import { ChartTimePicker } from './chart-time-picker';
import { REFRESH_LABEL } from './dashboard-viewer';

export const ENTITY_TARGET: Record<ChartEntityKind, { key: keyof ChartPanelTarget; variable: ChartVariableName; label: string }> = {
  INTERFACE: { key: 'interfaceId', variable: 'interface', label: 'interface' },
  DEVICE: { key: 'deviceId', variable: 'device', label: 'equipamento' },
  BGP_PEER: { key: 'bgpPeerId', variable: 'bgpPeer', label: 'peer BGP' },
};

const VARIABLE_LABELS: Record<ChartVariableName, string> = { site: 'POP', device: 'Equipamento', interface: 'Interface', bgpPeer: 'Peer BGP' };
const GROUP_LABELS: Record<string, string> = { INTERFACE: 'Interface', OPTICAL: 'Óptica', BGP: 'BGP', DEVICE: 'Equipamento', PPPOE: 'PPPoE' };
const REDUCER_LABELS: Record<ChartReducer, string> = { avg: 'média', min: 'mínimo', max: 'máximo', sum: 'soma', last: 'último' };

/** Métricas permitidas para o tipo de painel: série só com histórico; valor atual só sem histórico (nada é inventado). */
export function metricsForPanelType(type: ChartPanelType): ChartMetricDefinition[] {
  return CHART_METRICS.filter((metric) => (type === 'stat' ? metric.history === 'CURRENT_ONLY' : metric.history === 'SERIES'));
}

/** Consulta padrão para uma métrica: alvo na variável do tipo certo. */
export function defaultQueryFor(metric: ChartMetricDefinition, refId: string): ChartPanelQuery {
  const target = ENTITY_TARGET[metric.entity];
  return { refId, metric: metric.id, target: { [target.key]: `$${target.variable}` } };
}

/** Variáveis necessárias para que `$name` funcione no visualizador (interface/peer precisam do equipamento). */
export function ensureVariables(variables: ChartDashboardVariable[], name: ChartVariableName): ChartDashboardVariable[] {
  const needed: ChartVariableName[] = name === 'interface' || name === 'bgpPeer' ? ['device', name] : [name];
  const next = [...variables];
  for (const item of needed) {
    if (!next.some((variable) => variable.name === item)) next.push({ name: item, label: VARIABLE_LABELS[item], ...(item === 'interface' || item === 'bgpPeer' ? { multi: true } : {}) });
  }
  return CHART_VARIABLE_NAMES.flatMap((item) => next.filter((variable) => variable.name === item)).slice(0, CHART_DASHBOARD_LIMITS.maxVariables);
}

function nextRefId(queries: readonly ChartPanelQuery[]): string {
  const used = new Set(queries.map((query) => query.refId));
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!used.has(letter)) return letter;
  return `Q${queries.length + 1}`;
}

/** Campo de texto que só vira operação ao sair do campo ou com Enter (cada tecla não vira um passo de desfazer). */
function CommitInput({ label, value, maxLength, onCommit, multiline, placeholder }: { label: string; value: string; maxLength: number; onCommit: (value: string) => void; multiline?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <label className="charts-field">
      <span>{label}</span>
      {multiline ? (
        <textarea aria-label={label} rows={2} value={draft} maxLength={maxLength} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={commit} />
      ) : (
        <input
          aria-label={label}
          value={draft}
          maxLength={maxLength}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
          }}
        />
      )}
    </label>
  );
}

export interface DashboardSettingsProps {
  draft: ChartDashboardDefinition;
  visibility: ChartDashboardVisibility;
  canShare: boolean;
  onVisibility: (visibility: ChartDashboardVisibility) => void;
  apply: (operation: ChartDraftOperation) => void;
}

export function DashboardSettings({ draft, visibility, canShare, onVisibility, apply }: DashboardSettingsProps) {
  const toggleVariable = (name: ChartVariableName, on: boolean) => {
    if (on) apply({ op: 'set_variables', variables: ensureVariables(draft.variables, name) });
    else apply({ op: 'set_variables', variables: draft.variables.filter((variable) => variable.name !== name) });
  };
  const setMulti = (name: ChartVariableName, multi: boolean) =>
    apply({ op: 'set_variables', variables: draft.variables.map((variable) => (variable.name === name ? { ...variable, multi } : variable)) });

  return (
    <div className="charts-inspector__section" aria-label="Configurações do dashboard">
      <CommitInput label="Título" value={draft.title} maxLength={CHART_DASHBOARD_LIMITS.maxTitleLength} onCommit={(title) => apply({ op: 'set_title', title })} />
      <CommitInput
        label="Descrição"
        value={draft.description ?? ''}
        multiline
        maxLength={CHART_DASHBOARD_LIMITS.maxDescriptionLength}
        onCommit={(description) => apply({ op: 'set_description', description: description.trim() || null })}
      />
      <fieldset className="charts-field charts-field--inline">
        <legend>Visibilidade</legend>
        <label>
          <input type="radio" name="charts-visibility" checked={visibility === 'PRIVATE'} onChange={() => onVisibility('PRIVATE')} /> Pessoal
        </label>
        <label title={canShare ? '' : 'Seu papel só pode guardar dashboards pessoais'}>
          <input type="radio" name="charts-visibility" checked={visibility === 'SHARED'} disabled={!canShare} onChange={() => onVisibility('SHARED')} /> Partilhado
        </label>
      </fieldset>
      <div className="charts-field">
        <span>Período padrão</span>
        <ChartTimePicker time={draft.time} onChange={(time) => apply({ op: 'set_time', time })} />
      </div>
      <label className="charts-field">
        <span>Atualização automática</span>
        <select aria-label="Atualização padrão" value={draft.refresh ?? ''} onChange={(event) => apply({ op: 'set_refresh', refresh: (event.target.value || null) as ChartRefreshInterval | null })}>
          <option value="">Desligada</option>
          {(Object.keys(CHART_REFRESH_INTERVALS) as ChartRefreshInterval[]).map((interval) => (
            <option key={interval} value={interval}>{REFRESH_LABEL[interval]}</option>
          ))}
        </select>
      </label>
      <fieldset className="charts-field">
        <legend>Variáveis (filtros no topo do dashboard)</legend>
        {CHART_VARIABLE_NAMES.map((name) => {
          const variable = draft.variables.find((item) => item.name === name);
          return (
            <div key={name} className="charts-variable-toggle">
              <label>
                <input type="checkbox" checked={Boolean(variable)} onChange={(event) => toggleVariable(name, event.target.checked)} aria-label={`Variável ${VARIABLE_LABELS[name]}`} />
                {VARIABLE_LABELS[name]} <code>${name}</code>
              </label>
              {variable && (name === 'interface' || name === 'bgpPeer') && (
                <label className="charts-variable-toggle__multi">
                  <input type="checkbox" checked={variable.multi === true} onChange={(event) => setMulti(name, event.target.checked)} /> várias (comparar)
                </label>
              )}
            </div>
          );
        })}
      </fieldset>
    </div>
  );
}

export interface PanelSettingsProps {
  draft: ChartDashboardDefinition;
  panel: ChartPanelDefinition;
  catalog: ChartCatalogEntry[] | null;
  apply: (operation: ChartDraftOperation) => void;
  applyMany: (operations: ChartDraftOperation[]) => void;
}

export function PanelSettings({ draft, panel, catalog, apply, applyMany }: PanelSettingsProps) {
  const available = new Map((catalog ?? []).map((entry) => [entry.id, entry]));

  const setQueries = (queries: ChartPanelQuery[], extra: ChartDraftOperation[] = []) => applyMany([...extra, { op: 'set_panel_queries', panelId: panel.id, queries }]);

  const changeType = (type: ChartPanelType) => {
    if (type === panel.type) return;
    const allowed = new Set(metricsForPanelType(type).map((metric) => metric.id));
    const kept = panel.queries.filter((query) => allowed.has(query.metric));
    const first = metricsForPanelType(type)[0]!;
    const queries = kept.length ? kept : [defaultQueryFor(first, 'A')];
    const variable = ENTITY_TARGET[first.entity].variable;
    applyMany([
      { op: 'update_panel', panelId: panel.id, type },
      ...(kept.length ? [] : [{ op: 'set_variables', variables: ensureVariables(draft.variables, variable) } as ChartDraftOperation]),
      { op: 'set_panel_queries', panelId: panel.id, queries },
    ]);
  };

  const updateQuery = (index: number, next: ChartPanelQuery) => setQueries(panel.queries.map((query, position) => (position === index ? next : query)));

  const changeMetric = (index: number, metricId: string) => {
    const metric = CHART_METRICS.find((item) => item.id === metricId);
    const current = panel.queries[index];
    if (!metric || !current) return;
    const previous = CHART_METRICS.find((item) => item.id === current.metric);
    const sameEntity = previous?.entity === metric.entity;
    const next: ChartPanelQuery = { ...(sameEntity ? current : defaultQueryFor(metric, current.refId)), metric: metric.id };
    if (next.reducer && !metric.reducers.includes(next.reducer)) delete next.reducer;
    if (current.legend) next.legend = current.legend;
    const extra: ChartDraftOperation[] = sameEntity ? [] : [{ op: 'set_variables', variables: ensureVariables(draft.variables, ENTITY_TARGET[metric.entity].variable) }];
    setQueries(panel.queries.map((query, position) => (position === index ? next : query)), extra);
  };

  const addQuery = () => {
    const last = panel.queries[panel.queries.length - 1];
    const metric = CHART_METRICS.find((item) => item.id === last?.metric) ?? metricsForPanelType(panel.type)[0]!;
    // Nova consulta copia métrica, alvo e agregação da última (sem a legenda).
    const base: ChartPanelQuery = last
      ? { refId: last.refId, metric: last.metric, target: { ...last.target }, ...(last.reducer ? { reducer: last.reducer } : {}) }
      : defaultQueryFor(metric, 'A');
    setQueries([...panel.queries, { ...base, refId: nextRefId(panel.queries) }]);
  };

  const place = (patch: Partial<ChartGridPos>) => apply({ op: 'move_panel', panelId: panel.id, gridPos: { ...panel.gridPos, ...patch } });

  return (
    <div className="charts-inspector__section" aria-label={`Configurações do painel ${panel.title}`}>
      <CommitInput label="Título do painel" value={panel.title} maxLength={CHART_DASHBOARD_LIMITS.maxTitleLength} onCommit={(title) => apply({ op: 'update_panel', panelId: panel.id, title })} />
      <CommitInput
        label="Descrição do painel"
        value={panel.description ?? ''}
        multiline
        maxLength={CHART_DASHBOARD_LIMITS.maxDescriptionLength}
        onCommit={(description) => apply({ op: 'update_panel', panelId: panel.id, description: description.trim() || null })}
      />
      <label className="charts-field">
        <span>Tipo</span>
        <select aria-label="Tipo do painel" value={panel.type} onChange={(event) => changeType(event.target.value as ChartPanelType)}>
          <option value="timeseries">Série temporal (histórico)</option>
          <option value="stat">Valor atual (sem histórico)</option>
        </select>
      </label>
      {(() => {
        // Repetição por variável (F3c): só variáveis múltiplas usadas por todas as consultas do painel.
        const eligible = CHART_REPEAT_VARIABLES.filter(
          (name) => draft.variables.some((variable) => variable.name === name && variable.multi) && panel.queries.length > 0 && panel.queries.every((query) => Object.values(query.target).includes(`$${name}`)),
        );
        const current = panel.repeat?.variable;
        const choices = current && !eligible.includes(current) ? [current, ...eligible] : eligible;
        if (!choices.length) return null;
        return (
          <label className="charts-field">
            <span>Repetição por variável</span>
            <select
              aria-label="Repetição por variável"
              value={current ?? ''}
              onChange={(event) => apply({ op: 'update_panel', panelId: panel.id, repeat: event.target.value ? { variable: event.target.value as ChartRepeatVariable } : null })}
            >
              <option value="">Não repetir (painel único)</option>
              {choices.map((name) => (
                <option key={name} value={name}>Um painel por valor de {VARIABLE_LABELS[name]}</option>
              ))}
            </select>
            <small>Na tela, cada valor selecionado da variável {VARIABLE_LABELS[current ?? choices[0]!].toLowerCase()} gera um painel próprio (até 64 valores e 320 painéis).</small>
          </label>
        );
      })()}
      <fieldset className="charts-field charts-position">
        <legend>Posição na grade (24 colunas)</legend>
        {(['x', 'y', 'w', 'h'] as const).map((key) => (
          <label key={key}>
            <span>{{ x: 'Coluna', y: 'Linha', w: 'Largura', h: 'Altura' }[key]}</span>
            <input
              type="number"
              aria-label={{ x: 'Coluna', y: 'Linha', w: 'Largura', h: 'Altura' }[key]}
              min={key === 'w' ? 1 : key === 'h' ? CHART_DASHBOARD_LIMITS.minPanelHeight : 0}
              max={key === 'x' ? 23 : key === 'w' ? 24 : key === 'h' ? CHART_DASHBOARD_LIMITS.maxPanelHeight : CHART_DASHBOARD_LIMITS.maxGridY}
              value={panel.gridPos[key]}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isInteger(value)) place({ [key]: value });
              }}
            />
          </label>
        ))}
      </fieldset>

      <div className="charts-queries">
        <div className="charts-queries__header">
          <strong>Consultas ({panel.queries.length}/{CHART_DASHBOARD_LIMITS.maxQueriesPerPanel})</strong>
          <button type="button" className="charts-button" onClick={addQuery} disabled={panel.queries.length >= CHART_DASHBOARD_LIMITS.maxQueriesPerPanel}>
            <Plus size={12} /> Consulta
          </button>
        </div>
        {panel.type === 'stat' && <p className="charts-dialog__hint">CPU, memória e sessões PPPoE só têm valor atual: o painel mostra a última leitura e nunca desenha histórico.</p>}
        {panel.queries.map((query, index) => {
          const metric = CHART_METRICS.find((item) => item.id === query.metric);
          const entity = metric ? ENTITY_TARGET[metric.entity] : null;
          const targetValue = entity ? query.target[entity.key] ?? '' : '';
          const usesVariable = targetValue.startsWith('$');
          const groups = [...new Set(metricsForPanelType(panel.type).map((item) => item.group))];
          return (
            <div className="charts-query" key={`${query.refId}-${index}`} data-query={query.refId}>
              <div className="charts-query__row">
                <code className="charts-query__ref">{query.refId}</code>
                <select aria-label={`Métrica ${query.refId}`} value={query.metric} onChange={(event) => changeMetric(index, event.target.value)}>
                  {groups.map((group) => (
                    <optgroup key={group} label={GROUP_LABELS[group] ?? group}>
                      {metricsForPanelType(panel.type)
                        .filter((item) => item.group === group)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}{available.get(item.id)?.available === false ? ' (indisponível nesta instalação)' : ''}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
                <button type="button" className="charts-icon-button" aria-label={`Remover consulta ${query.refId}`} disabled={panel.queries.length <= 1} onClick={() => setQueries(panel.queries.filter((_, position) => position !== index))}>
                  <Trash2 size={12} />
                </button>
              </div>
              {entity && (
                <div className="charts-query__row">
                  <select
                    aria-label={`Alvo ${query.refId}`}
                    value={usesVariable ? 'variable' : 'fixed'}
                    onChange={(event) => {
                      if (event.target.value === 'variable') {
                        updateQuery(index, { ...query, target: { [entity.key]: `$${entity.variable}` } });
                        if (!draft.variables.some((variable) => variable.name === entity.variable)) apply({ op: 'set_variables', variables: ensureVariables(draft.variables, entity.variable) });
                      } else {
                        updateQuery(index, { ...query, target: {} });
                      }
                    }}
                  >
                    <option value="variable">Variável ${entity.variable}</option>
                    <option value="fixed">{entity.label} fixo</option>
                  </select>
                  {!usesVariable && <EntityPicker entity={metric!.entity} value={targetValue} onChange={(id) => updateQuery(index, { ...query, target: { [entity.key]: id } })} />}
                </div>
              )}
              <div className="charts-query__row">
                <select
                  aria-label={`Agregação ${query.refId}`}
                  value={query.reducer ?? ''}
                  onChange={(event) => {
                    const { reducer: _reducer, ...rest } = query;
                    updateQuery(index, event.target.value ? { ...rest, reducer: event.target.value as ChartReducer } : rest);
                  }}
                >
                  <option value="">Agregação padrão{metric ? ` (${REDUCER_LABELS[metric.defaultReducer]})` : ''}</option>
                  {(metric?.reducers ?? []).map((reducer) => (
                    <option key={reducer} value={reducer}>{REDUCER_LABELS[reducer]}</option>
                  ))}
                </select>
                <CommitInput
                  label={`Legenda ${query.refId}`}
                  value={query.legend ?? ''}
                  maxLength={CHART_DASHBOARD_LIMITS.maxLegendLength}
                  placeholder="{{target}} RX"
                  onCommit={(legend) => {
                    const { legend: _legend, ...rest } = query;
                    updateQuery(index, legend.trim() ? { ...rest, legend: legend.trim() } : rest);
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const ENTITY_KIND: Record<ChartEntityKind, ChartVariableKind> = { INTERFACE: 'interfaces', DEVICE: 'hosts', BGP_PEER: 'bgp-peers' };

/** Escolha de um alvo fixo pela API de variáveis (equipamento → interface/peer). Só IDs vão para a definição. */
function EntityPicker({ entity, value, onChange }: { entity: ChartEntityKind; value: string; onChange: (id: string) => void }) {
  const [device, setDevice] = useState('');
  const needsDevice = entity !== 'DEVICE';
  const hosts = useQuery({
    queryKey: ['charts', 'variables', 'device', '', '', ''],
    queryFn: ({ signal }) => fetchChartVariables('hosts', {}, signal),
    staleTime: 60_000,
    retry: false,
  });
  const children = useQuery({
    queryKey: ['charts', 'variables', entity, device],
    enabled: needsDevice && Boolean(device),
    queryFn: ({ signal }) => fetchChartVariables(ENTITY_KIND[entity], { deviceId: [device] }, signal),
    staleTime: 60_000,
    retry: false,
  });
  if (!needsDevice) {
    return (
      <select aria-label="Equipamento fixo" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha o equipamento…</option>
        {(hosts.data?.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.text}</option>
        ))}
        {value && !hosts.data?.options.some((option) => option.value === value) && <option value={value}>{value}</option>}
      </select>
    );
  }
  return (
    <>
      <select aria-label="Equipamento do alvo" value={device} onChange={(event) => setDevice(event.target.value)}>
        <option value="">Equipamento…</option>
        {(hosts.data?.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.text}</option>
        ))}
      </select>
      <select aria-label={entity === 'INTERFACE' ? 'Interface fixa' : 'Peer BGP fixo'} value={value} disabled={!device && !value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{entity === 'INTERFACE' ? 'Interface…' : 'Peer…'}</option>
        {(children.data?.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.text}</option>
        ))}
        {value && !children.data?.options.some((option) => option.value === value) && <option value={value}>{value}</option>}
      </select>
    </>
  );
}
