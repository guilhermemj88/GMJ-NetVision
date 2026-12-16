'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  CHART_DASHBOARD_LIMITS,
  CHART_DISPLAY_UNITS,
  CHART_LINE_STYLES,
  CHART_METRICS,
  CHART_REFRESH_INTERVALS,
  CHART_REPEAT_VARIABLES,
  CHART_VARIABLE_NAMES,
  CHART_WIDGET_KINDS,
  isChartSumAggregateMetric,
  type ChartCatalogEntry,
  type ChartDashboardDefinition,
  type ChartDashboardVariable,
  type ChartDashboardVisibility,
  type ChartDisplayUnit,
  type ChartDraftOperation,
  type ChartEntityKind,
  type ChartGridPos,
  type ChartLineStyle,
  type ChartMetricDefinition,
  type ChartPanelAggregate,
  type ChartPanelDefinition,
  type ChartPanelFieldConfig,
  type ChartPanelQuery,
  type ChartPanelSeriesConfig,
  type ChartPanelTarget,
  type ChartPanelType,
  type ChartRepeatVariable,
  type ChartReducer,
  type ChartRefreshInterval,
  type ChartVariableName,
  type ChartWidgetKind,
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

/** Métricas permitidas para o tipo de painel: série/gauge só com histórico; valor atual só sem histórico (nada é inventado). */
export function metricsForPanelType(type: ChartPanelType): ChartMetricDefinition[] {
  if (type === 'widget') return [];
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
      <label className="charts-field charts-field--inline">
        <input
          type="checkbox"
          aria-label="Comparação padrão 24 h"
          checked={draft.compare24h === true}
          onChange={(event) => apply({ op: 'set_compare24h', compare24h: event.target.checked })}
        />
        <span>Comparação padrão com 24 h antes (laranja pontilhado)</span>
      </label>

      <div className="charts-field charts-sections-editor">
        <div className="charts-queries__header">
          <strong>Seções ({draft.sections?.length ?? 0}/{CHART_DASHBOARD_LIMITS.maxSections})</strong>
          <button
            type="button"
            className="charts-button"
            disabled={(draft.sections?.length ?? 0) >= CHART_DASHBOARD_LIMITS.maxSections}
            onClick={() => {
              const used = new Set((draft.sections ?? []).map((section) => section.id));
              let index = (draft.sections?.length ?? 0) + 1;
              let id = `secao-${index}`;
              while (used.has(id)) {
                index += 1;
                id = `secao-${index}`;
              }
              apply({ op: 'add_section', section: { id, title: `Seção ${index}`, collapsible: true } });
            }}
          >
            <Plus size={12} /> Seção
          </button>
        </div>
        {(draft.sections ?? []).length === 0 ? (
          <p className="charts-dialog__hint">Sem seções nomeadas: os painéis ficam na seção implícita «Geral».</p>
        ) : (
          <div className="charts-sections-editor__list">
            {(draft.sections ?? []).map((section, index, list) => (
              <div key={section.id} className="charts-sections-editor__item" data-section-editor={section.id}>
                <CommitInput
                  label={`Título da seção ${index + 1}`}
                  value={section.title}
                  maxLength={CHART_DASHBOARD_LIMITS.maxTitleLength}
                  onCommit={(title) => apply({ op: 'update_section', sectionId: section.id, title })}
                />
                <CommitInput
                  label={`Categoria da seção ${index + 1}`}
                  value={section.category ?? ''}
                  maxLength={80}
                  placeholder="Ex.: Trânsitos prioritários"
                  onCommit={(category) => apply({ op: 'update_section', sectionId: section.id, category: category.trim() || null })}
                />
                <label className="charts-field charts-field--inline">
                  <input
                    type="checkbox"
                    checked={section.collapsible !== false}
                    onChange={(event) => apply({ op: 'update_section', sectionId: section.id, collapsible: event.target.checked })}
                  /> Recolhível
                </label>
                <label className="charts-field charts-field--inline">
                  <input
                    type="checkbox"
                    checked={section.collapsedByDefault === true}
                    onChange={(event) => apply({ op: 'update_section', sectionId: section.id, collapsedByDefault: event.target.checked })}
                  /> Recolhida por padrão
                </label>
                <div className="charts-query__row">
                  <button type="button" className="charts-button" disabled={index === 0} onClick={() => {
                    const ids = list.map((item) => item.id);
                    [ids[index - 1], ids[index]] = [ids[index]!, ids[index - 1]!];
                    apply({ op: 'reorder_sections', sectionIds: ids });
                  }}>↑</button>
                  <button type="button" className="charts-button" disabled={index === list.length - 1} onClick={() => {
                    const ids = list.map((item) => item.id);
                    [ids[index + 1], ids[index]] = [ids[index]!, ids[index + 1]!];
                    apply({ op: 'reorder_sections', sectionIds: ids });
                  }}>↓</button>
                  <button type="button" className="charts-button charts-button--danger" onClick={() => apply({ op: 'remove_section', sectionId: section.id })}>
                    <Trash2 size={12} /> Remover seção
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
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
    if (type === 'widget') {
      applyMany([
        { op: 'update_panel', panelId: panel.id, type },
        { op: 'update_panel', panelId: panel.id, widget: { kind: 'clients-status', targets: [] } },
      ]);
      return;
    }
    const allowed = new Set(metricsForPanelType(type).map((metric) => metric.id));
    const kept = panel.queries.filter((query) => allowed.has(query.metric));
    const first = metricsForPanelType(type)[0]!;
    const queries = kept.length ? kept : [defaultQueryFor(first, 'A')];
    const variable = ENTITY_TARGET[first.entity].variable;
    applyMany([
      { op: 'update_panel', panelId: panel.id, type, ...(type === 'gauge' && !panel.gauge ? { gauge: {} } : {}) },
      ...(kept.length ? [] : [{ op: 'set_variables', variables: ensureVariables(draft.variables, variable) } as ChartDraftOperation]),
      { op: 'set_panel_queries', panelId: panel.id, queries },
    ]);
  };
  const aggregates = panel.aggregates ?? [];
  const setAggregates = (next: ChartPanelAggregate[]) => apply({ op: 'set_panel_aggregates', panelId: panel.id, aggregates: next });
  const fieldConfig: ChartPanelFieldConfig = panel.fieldConfig ?? {};
  const updateFieldConfig = (patch: Record<string, unknown>) => {
    const next = { ...fieldConfig, ...patch };
    apply({ op: 'update_panel', panelId: panel.id, fieldConfig: next as ChartPanelFieldConfig });
  };
  const seriesStyle = (refId: string): ChartPanelSeriesConfig => fieldConfig.series?.find((item) => item.refId === refId) ?? { refId };
  const updateSeriesStyle = (refId: string, patch: Record<string, unknown>) => {
    const current = fieldConfig.series ?? [];
    const existing = current.find((item) => item.refId === refId);
    const nextItem = { ...(existing ?? { refId }), ...patch, refId } as ChartPanelSeriesConfig;
    const next = existing ? current.map((item) => (item.refId === refId ? nextItem : item)) : [...current, nextItem];
    updateFieldConfig({ series: next });
  };
  const clearSeriesStyle = (refId: string) => updateFieldConfig({ series: (fieldConfig.series ?? []).filter((item) => item.refId !== refId) });
  const updateGauge = (patch: Record<string, unknown>) => {
    apply({ op: 'update_panel', panelId: panel.id, gauge: { ...(panel.gauge ?? {}), ...patch } as NonNullable<ChartPanelDefinition['gauge']> });
  };
  const updateWidget = (patch: Record<string, unknown>) => {
    if (!panel.widget) return;
    apply({ op: 'update_panel', panelId: panel.id, widget: { ...panel.widget, ...patch } as NonNullable<ChartPanelDefinition['widget']> });
  };
  const metricUnits = new Set<ChartMetricDefinition['unit']>();
  for (const query of panel.queries) {
    const metric = CHART_METRICS.find((item) => item.id === query.metric);
    if (metric) metricUnits.add(metric.unit);
  }
  for (const aggregate of aggregates) {
    const metric = CHART_METRICS.find((item) => item.id === aggregate.metric);
    if (metric) metricUnits.add(metric.unit);
  }
  const compatibleUnits = metricUnits.size === 1
    ? [...new Set([...CHART_DISPLAY_UNITS].filter((unit) => unit === 'auto' || ({
        bps: ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'],
        percent: ['percent'],
        dBm: ['dBm'],
        count: ['count'],
        seconds: ['seconds', 'minutes', 'hours'],
        prefixes: ['prefixes'],
        sessions: ['sessions'],
      } as Record<string, readonly string[]>)[[...metricUnits][0]!]?.includes(unit)))]
    : [];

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
          <option value="gauge">Gauge / indicador</option>
          <option value="widget">Widget operacional</option>
        </select>
      </label>
      <label className="charts-field">
        <span>Seção</span>
        <select
          aria-label="Seção do painel"
          value={panel.sectionId ?? ''}
          onChange={(event) => apply({ op: 'update_panel', panelId: panel.id, sectionId: event.target.value || null })}
        >
          <option value="">Geral (seção implícita)</option>
          {(draft.sections ?? []).map((section) => (
            <option key={section.id} value={section.id}>{section.title}</option>
          ))}
        </select>
      </label>
      {panel.type !== 'widget' && (
        <label className="charts-field">
          <span>Comparação 24 h</span>
          <select
            aria-label="Comparação 24 h do painel"
            value={panel.compare ?? 'inherit'}
            disabled={panel.type !== 'timeseries'}
            onChange={(event) => {
              const value = event.target.value as 'inherit' | 'on' | 'off';
              apply({ op: 'update_panel', panelId: panel.id, compare: value === 'inherit' ? null : value });
            }}
          >
            <option value="inherit">Herdar do dashboard</option>
            <option value="on">Sempre ativada</option>
            <option value="off">Desativada neste painel</option>
          </select>
        </label>
      )}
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

      {panel.type !== 'widget' && (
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
        <div className="charts-queries__header" style={{ marginTop: 10 }}>
          <strong>Agregações multi-interface ({aggregates.length}/{CHART_DASHBOARD_LIMITS.maxQueriesPerPanel})</strong>
          <button
            type="button"
            className="charts-button"
            disabled={aggregates.length >= CHART_DASHBOARD_LIMITS.maxQueriesPerPanel}
            onClick={() =>
              setAggregates([
                ...aggregates,
                {
                  refId: nextRefId([...panel.queries, ...aggregates] as unknown as ChartPanelQuery[]),
                  operation: 'sum',
                  metric: 'interface.traffic.rx_bps',
                  sources: [],
                },
              ])
            }
          >
            <Plus size={12} /> Agregação
          </button>
        </div>
        {aggregates.map((aggregate, index) => (
          <div className="charts-query" key={`${aggregate.refId}-${index}`} data-aggregate={aggregate.refId}>
            <div className="charts-query__row">
              <code className="charts-query__ref">{aggregate.refId}</code>
              <select
                aria-label={`Métrica da agregação ${aggregate.refId}`}
                value={aggregate.metric}
                onChange={(event) =>
                  setAggregates(aggregates.map((item, position) => (position === index ? { ...item, metric: event.target.value as ChartPanelAggregate['metric'] } : item)))
                }
              >
                {CHART_METRICS.filter((metric) => isChartSumAggregateMetric(metric.id)).map((metric) => (
                  <option key={metric.id} value={metric.id}>{metric.label}</option>
                ))}
              </select>
              <button
                type="button"
                className="charts-icon-button"
                aria-label={`Remover agregação ${aggregate.refId}`}
                onClick={() => setAggregates(aggregates.filter((_, position) => position !== index))}
              >
                <Trash2 size={12} />
              </button>
            </div>
            <CommitInput
              label={`Legenda da agregação ${aggregate.refId}`}
              value={aggregate.legend ?? ''}
              maxLength={CHART_DASHBOARD_LIMITS.maxLegendLength}
              onCommit={(legend) => {
                const { legend: _legend, ...rest } = aggregate;
                setAggregates(aggregates.map((item, position) => (position === index ? (legend.trim() ? { ...rest, legend: legend.trim() } : rest) : item)));
              }}
            />
            <label className="charts-field">
              <span>Interfaces somadas (IDs, um por linha ou separados por vírgula)</span>
              <textarea
                aria-label={`Interfaces da agregação ${aggregate.refId}`}
                rows={2}
                value={aggregate.sources.map((source) => source.interfaceId).join('\n')}
                onChange={(event) => {
                  const sources = event.target.value
                    .split(/[\s,]+/)
                    .map((item) => item.trim())
                    .filter(Boolean)
                    .map((interfaceId) => ({ interfaceId }));
                  setAggregates(aggregates.map((item, position) => (position === index ? { ...item, sources } : item)));
                }}
              />
            </label>
          </div>
        ))}
      </div>
      )}

      {panel.type === 'widget' && panel.widget && (
        <div className="charts-inspector__section" aria-label="Configurações do widget">
          <label className="charts-field">
            <span>Tipo de widget</span>
            <select
              aria-label="Tipo de widget"
              value={panel.widget.kind}
              onChange={(event) => updateWidget({ kind: event.target.value as ChartWidgetKind })}
            >
              {CHART_WIDGET_KINDS.map((kind) => (
                <option key={kind} value={kind}>{kind}</option>
              ))}
            </select>
          </label>
          {(['groupId', 'scope', 'deviceId', 'hostName'] as const).map((key) => (
            <CommitInput
              key={key}
              label={{ groupId: 'Grupo BGP', scope: 'Escopo', deviceId: 'Equipamento (ID)', hostName: 'Equipamento (nome)' }[key]}
              value={panel.widget?.[key] ?? ''}
              maxLength={128}
              onCommit={(value) => updateWidget({ [key]: value.trim() || undefined } as Partial<NonNullable<ChartPanelDefinition['widget']>>)}
            />
          ))}
          {panel.widget.targets?.length ? (
            <p className="charts-dialog__hint">
              Alvos de status: {panel.widget.targets.map((target) => `${target.kind === 'interface' ? `${target.host} · ${target.interface}` : target.host}`).join('; ')}
            </p>
          ) : null}
          {panel.widget.items?.length ? (
            <p className="charts-dialog__hint">{panel.widget.items.length} item(ns) persistidos neste widget.</p>
          ) : null}
        </div>
      )}

      {panel.type === 'gauge' && (
        <div className="charts-inspector__section" aria-label="Configurações do gauge">
          <label className="charts-field">
            <span>Cor do indicador (persistida)</span>
            <div className="charts-query__row">
              <input
                type="color"
                aria-label="Cor do indicador"
                value={panel.gauge?.color ?? '#7896b8'}
                onChange={(event) => updateGauge({ color: event.target.value })}
              />
              <button type="button" className="charts-button" onClick={() => updateGauge({ color: undefined })}>Automática por threshold</button>
            </div>
          </label>
          <label className="charts-field">
            <span>Máximo da escala</span>
            <input
              type="number"
              aria-label="Máximo do gauge"
              value={panel.gauge?.max ?? ''}
              placeholder="Automático"
              onChange={(event) => updateGauge({ max: event.target.value === '' ? null : Number(event.target.value) })}
            />
          </label>
          <div className="charts-field">
            <span>Thresholds</span>
            {(panel.gauge?.thresholds ?? []).map((threshold, index) => (
              <div className="charts-query__row" key={index}>
                <input
                  type="number"
                  aria-label={`Valor do threshold ${index + 1}`}
                  placeholder="0"
                  value={threshold.value ?? ''}
                  onChange={(event) => {
                    const next = [...(panel.gauge?.thresholds ?? [])];
                    next[index] = { ...next[index]!, value: event.target.value === '' ? null : Number(event.target.value) };
                    updateGauge({ thresholds: next });
                  }}
                />
                <input
                  type="color"
                  aria-label={`Cor do threshold ${index + 1}`}
                  value={threshold.color}
                  onChange={(event) => {
                    const next = [...(panel.gauge?.thresholds ?? [])];
                    next[index] = { ...next[index]!, color: event.target.value };
                    updateGauge({ thresholds: next });
                  }}
                />
                <button type="button" className="charts-icon-button" aria-label={`Remover threshold ${index + 1}`} onClick={() => updateGauge({ thresholds: (panel.gauge?.thresholds ?? []).filter((_, position) => position !== index) })}>
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <button type="button" className="charts-button" onClick={() => updateGauge({ thresholds: [...(panel.gauge?.thresholds ?? []), { value: null, color: '#7896b8' }] })}>
              <Plus size={12} /> Threshold
            </button>
          </div>
        </div>
      )}

      {panel.type !== 'widget' && (
        <div className="charts-inspector__section" aria-label="Estilo e séries">
          <label className="charts-field">
            <span>Unidade de exibição</span>
            <select
              aria-label="Unidade de exibição"
              value={fieldConfig.unit ?? 'auto'}
              disabled={compatibleUnits.length === 0}
              onChange={(event) => updateFieldConfig({ unit: event.target.value as ChartDisplayUnit })}
            >
              {compatibleUnits.length === 0 ? <option value="auto">Automática (painel com unidades mistas)</option> : compatibleUnits.map((unit) => (
                <option key={unit} value={unit}>{unit === 'auto' ? 'Automática (métrica)' : unit}</option>
              ))}
            </select>
          </label>
          <div className="charts-query__row">
            <label className="charts-field">
              <span>Mínimo do eixo</span>
              <input
                type="number"
                aria-label="Mínimo do eixo"
                value={fieldConfig.min ?? ''}
                onChange={(event) => updateFieldConfig({ min: event.target.value === '' ? undefined : Number(event.target.value) })}
              />
            </label>
            <label className="charts-field">
              <span>Máximo do eixo</span>
              <input
                type="number"
                aria-label="Máximo do eixo"
                value={fieldConfig.max ?? ''}
                onChange={(event) => updateFieldConfig({ max: event.target.value === '' ? undefined : Number(event.target.value) })}
              />
            </label>
            <label className="charts-field">
              <span>Casas decimais</span>
              <select
                aria-label="Casas decimais"
                value={fieldConfig.decimals ?? ''}
                onChange={(event) => updateFieldConfig({ decimals: event.target.value === '' ? undefined : Number(event.target.value) })}
              >
                <option value="">Automático</option>
                {[0, 1, 2, 3, 4, 5, 6].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          </div>
          <div className="charts-field">
            <strong>Séries</strong>
            {[...panel.queries.map((query) => query.refId), ...aggregates.map((aggregate) => aggregate.refId)].map((refId, index) => {
              const style = seriesStyle(refId);
              return (
                <div className="charts-query" key={refId} data-series-style={refId}>
                  <div className="charts-query__row">
                    <code className="charts-query__ref">{refId}</code>
                    <input
                      type="color"
                      aria-label={`Cor da série ${refId}`}
                      value={style.color ?? ['#45b7d9', '#43c59e', '#d9a24b', '#b07ff0', '#e57f9b', '#7fb3f0'][index % 6]!}
                      onChange={(event) => updateSeriesStyle(refId, { color: event.target.value })}
                    />
                    {style.color ? (
                      <button type="button" className="charts-button" onClick={() => clearSeriesStyle(refId)}>Automática</button>
                    ) : null}
                    <label className="charts-field charts-field--inline">
                      <input
                        type="checkbox"
                        checked={style.hidden === true}
                        onChange={(event) => updateSeriesStyle(refId, { hidden: event.target.checked || undefined })}
                      /> Ocultar
                    </label>
                  </div>
                  <div className="charts-query__row">
                    <CommitInput
                      label={`Legenda da série ${refId}`}
                      value={style.legend ?? ''}
                      maxLength={CHART_DASHBOARD_LIMITS.maxLegendLength}
                      onCommit={(legend) => updateSeriesStyle(refId, { legend: legend.trim() || undefined })}
                    />
                    <select
                      aria-label={`Estilo de linha ${refId}`}
                      value={style.lineStyle ?? 'solid'}
                      onChange={(event) => updateSeriesStyle(refId, { lineStyle: event.target.value as ChartLineStyle })}
                    >
                      {CHART_LINE_STYLES.map((lineStyle) => <option key={lineStyle} value={lineStyle}>{lineStyle}</option>)}
                    </select>
                    <input
                      type="number"
                      aria-label={`Largura da linha ${refId}`}
                      min={0.5}
                      max={6}
                      step={0.5}
                      value={style.lineWidth ?? 1.5}
                      onChange={(event) => updateSeriesStyle(refId, { lineWidth: Number(event.target.value) })}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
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
