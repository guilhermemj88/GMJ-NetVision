'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2, X } from 'lucide-react';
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
import { SearchableSelect, useDebouncedValue, type SearchableOption } from './chart-search-select';
import { REFRESH_LABEL } from './dashboard-viewer';

export const ENTITY_TARGET: Record<ChartEntityKind, { key: keyof ChartPanelTarget; variable: ChartVariableName | null; label: string }> = {
  INTERFACE: { key: 'interfaceId', variable: 'interface', label: 'interface' },
  DEVICE: { key: 'deviceId', variable: 'device', label: 'equipamento' },
  BGP_PEER: { key: 'bgpPeerId', variable: 'bgpPeer', label: 'peer BGP' },
  VIRTUAL_INTERFACE: { key: 'virtualInterfaceId', variable: null, label: 'interface virtual' },
};

const VARIABLE_LABELS: Record<ChartVariableName, string> = { site: 'POP', device: 'Equipamento', interface: 'Interface', bgpPeer: 'Peer BGP' };
const GROUP_LABELS: Record<string, string> = { INTERFACE: 'Interface', OPTICAL: 'Óptica', BGP: 'BGP', DEVICE: 'Equipamento', PPPOE: 'PPPoE', VIRTUAL_INTERFACE: 'Interface virtual' };
const REDUCER_LABELS: Record<ChartReducer, string> = { avg: 'média', min: 'mínimo', max: 'máximo', sum: 'soma', last: 'último' };

/** Métricas permitidas para o tipo de painel: série/gauge só com histórico; valor atual só sem histórico (nada é inventado). */
export function metricsForPanelType(type: ChartPanelType): ChartMetricDefinition[] {
  if (type === 'widget') return [];
  return CHART_METRICS.filter((metric) => (type === 'stat' ? metric.history === 'CURRENT_ONLY' : metric.history === 'SERIES'));
}

/** Consulta padrão para uma métrica: alvo na variável do tipo certo (interface virtual não usa variável). */
export function defaultQueryFor(metric: ChartMetricDefinition, refId: string): ChartPanelQuery {
  const target = ENTITY_TARGET[metric.entity];
  if (!target.variable) return { refId, metric: metric.id, target: { [target.key]: '' } };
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
      ...(kept.length || !variable ? [] : [{ op: 'set_variables', variables: ensureVariables(draft.variables, variable) } as ChartDraftOperation]),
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
    const variable = ENTITY_TARGET[metric.entity].variable;
    const extra: ChartDraftOperation[] = sameEntity || !variable ? [] : [{ op: 'set_variables', variables: ensureVariables(draft.variables, variable) }];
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
      <div className="charts-field">
        <span>Período do painel</span>
        <div className="charts-query__row charts-panel-time__row">
          <select
            aria-label="Período do painel"
            value={panel.time ? 'custom' : 'inherit'}
            onChange={(event) => apply({ op: 'update_panel', panelId: panel.id, time: event.target.value === 'custom' ? { ...draft.time } : null })}
          >
            <option value="inherit">Herdar do dashboard</option>
            <option value="custom">Personalizado</option>
          </select>
          {panel.time && (
            <>
              <ChartTimePicker time={panel.time} onChange={(time) => apply({ op: 'update_panel', panelId: panel.id, time })} />
              <button type="button" className="charts-button" onClick={() => apply({ op: 'update_panel', panelId: panel.id, time: null })}>Usar dashboard</button>
            </>
          )}
        </div>
      </div>
      <label className="charts-field">
        <span>Atualização do painel</span>
        <select
          aria-label="Atualização do painel"
          value={panel.refresh === undefined ? 'inherit' : panel.refresh === null ? 'off' : panel.refresh}
          onChange={(event) => {
            const value = event.target.value;
            apply({
              op: 'update_panel',
              panelId: panel.id,
              refresh: value === 'inherit' ? 'inherit' : value === 'off' ? null : (value as ChartRefreshInterval),
            });
          }}
        >
          <option value="inherit">Herdar do dashboard</option>
          <option value="off">Desligada</option>
          {(Object.keys(CHART_REFRESH_INTERVALS) as ChartRefreshInterval[]).map((interval) => (
            <option key={interval} value={interval}>{REFRESH_LABEL[interval]}</option>
          ))}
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
          const metricOptions: SearchableOption[] = metricsForPanelType(panel.type).map((item) => ({
            value: item.id,
            text: item.label,
            group: GROUP_LABELS[item.group] ?? item.group,
            ...(available.get(item.id)?.available === false ? { detail: 'indisponível nesta instalação' } : {}),
          }));
          return (
            <div className="charts-query" key={`${query.refId}-${index}`} data-query={query.refId}>
              <div className="charts-query__row">
                <code className="charts-query__ref">{query.refId}</code>
                <SearchableSelect
                  label={`Métrica ${query.refId}`}
                  value={query.metric}
                  options={metricOptions}
                  selectedText={metric?.label}
                  onChange={(metricId) => changeMetric(index, metricId)}
                  className="charts-query__metric"
                />
                <button type="button" className="charts-icon-button" aria-label={`Remover consulta ${query.refId}`} disabled={panel.queries.length <= 1} onClick={() => setQueries(panel.queries.filter((_, position) => position !== index))}>
                  <Trash2 size={12} />
                </button>
              </div>
              {entity && metric?.entity === 'VIRTUAL_INTERFACE' && (
                <div className="charts-query__row">
                  <EntityPicker entity="VIRTUAL_INTERFACE" value={targetValue} onChange={(id) => updateQuery(index, { ...query, target: { virtualInterfaceId: id } })} />
                </div>
              )}
              {entity && metric?.entity !== 'VIRTUAL_INTERFACE' && (
                <div className="charts-query__row">
                  <select
                    aria-label={`Alvo ${query.refId}`}
                    value={usesVariable ? 'variable' : 'fixed'}
                    onChange={(event) => {
                      if (event.target.value === 'variable' && entity.variable) {
                        updateQuery(index, { ...query, target: { [entity.key]: `$${entity.variable}` } });
                        if (!draft.variables.some((variable) => variable.name === entity.variable)) apply({ op: 'set_variables', variables: ensureVariables(draft.variables, entity.variable) });
                      } else {
                        updateQuery(index, { ...query, target: {} });
                      }
                    }}
                  >
                    {entity.variable && <option value="variable">Variável ${entity.variable}</option>}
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
              <SearchableSelect
                label={`Métrica da agregação ${aggregate.refId}`}
                value={aggregate.metric}
                options={CHART_METRICS.filter((metric) => isChartSumAggregateMetric(metric.id)).map((metric) => ({
                  value: metric.id,
                  text: metric.label,
                  group: GROUP_LABELS[metric.group] ?? metric.group,
                }))}
                onChange={(metricId) =>
                  setAggregates(aggregates.map((item, position) => (position === index ? { ...item, metric: metricId as ChartPanelAggregate['metric'] } : item)))
                }
                className="charts-query__metric"
              />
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
            <InterfaceSourcesPicker
              aggregate={aggregate}
              onChange={(sources) => setAggregates(aggregates.map((item, position) => (position === index ? { ...item, sources } : item)))}
            />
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
          {panel.widget.kind === 'clients-pppoe' && (
            <div className="charts-field">
              <span>Equipamento do widget</span>
              <WidgetDevicePicker
                value={panel.widget.deviceId ?? ''}
                hostName={panel.widget.hostName}
                onChange={(deviceId, hostName) => updateWidget({ deviceId: deviceId || undefined, hostName })}
              />
            </div>
          )}
          {panel.widget.kind.startsWith('uplinks-') && (['groupId', 'scope'] as const).map((key) => (
            <CommitInput
              key={key}
              label={{ groupId: 'Grupo BGP', scope: 'Escopo' }[key]}
              value={panel.widget?.[key] ?? ''}
              maxLength={128}
              placeholder={key === 'groupId' ? 'ex.: transit-tuddo' : 'ex.: internal'}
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

const ENTITY_KIND: Record<ChartEntityKind, ChartVariableKind> = { INTERFACE: 'interfaces', DEVICE: 'hosts', BGP_PEER: 'bgp-peers', VIRTUAL_INTERFACE: 'virtual-interfaces' };

function hostOptions(options: readonly { value: string; text: string; meta?: Record<string, string | number | boolean | null> }[] | undefined): SearchableOption[] {
  return (options ?? []).map((option) => ({
    value: option.value,
    text: String(option.text),
    ...(typeof option.meta?.site === 'string' ? { group: option.meta.site } : {}),
    ...(typeof option.meta?.hostname === 'string' ? { detail: option.meta.hostname } : {}),
  }));
}

function entityOptions(
  options: readonly { value: string; text: string; meta?: Record<string, string | number | boolean | null> }[] | undefined,
): SearchableOption[] {
  return (options ?? []).map((option) => ({
    value: option.value,
    text: String(option.text),
    ...(typeof option.meta?.hostname === 'string' ? { group: option.meta.hostname } : {}),
  }));
}

function mergeOptions(primary: readonly SearchableOption[], extra: readonly SearchableOption[]): SearchableOption[] {
  const seen = new Set(primary.map((option) => option.value));
  return [...primary, ...extra.filter((option) => !seen.has(option.value))];
}

/** Escolha pesquisável de interface virtual fixa (sem variável de dashboard). */
function VirtualInterfacePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const list = useQuery({
    queryKey: ['charts', 'variables', 'virtual-interfaces', debouncedSearch],
    queryFn: ({ signal }) => fetchChartVariables('virtual-interfaces', { ...(debouncedSearch ? { q: debouncedSearch } : {}), limit: 50 }, signal),
    staleTime: 30_000,
    retry: false,
  });
  const selected = useQuery({
    queryKey: ['charts', 'variables', 'virtual-interfaces', 'id', value],
    enabled: Boolean(value) && !(list.data?.options ?? []).some((option) => option.value === value),
    queryFn: ({ signal }) => fetchChartVariables('virtual-interfaces', { ids: [value], limit: 1 }, signal),
    staleTime: 30_000,
    retry: false,
  });
  const toOptions = (options: readonly { value: string; text: string; meta?: Record<string, string | number | boolean | null> }[] | undefined): SearchableOption[] =>
    (options ?? []).map((option) => {
      const description = typeof option.meta?.description === 'string' ? option.meta.description : '';
      const state = typeof option.meta?.state === 'string' ? option.meta.state : '';
      const fresh = option.meta?.fresh === true ? 'fresco' : option.meta?.fresh === false ? 'desatualizado' : '';
      return {
        value: option.value,
        text: String(option.text),
        ...(state ? { group: `Estado: ${state}` } : {}),
        ...([description, fresh].filter(Boolean).length ? { detail: [description, fresh].filter(Boolean).join(' · ') } : {}),
      };
    });
  const options = mergeOptions(toOptions(list.data?.options), toOptions(selected.data?.options));
  const selectedText = selected.data?.options?.[0]?.text ?? (value ? (selected.isFetching ? 'Carregando…' : list.isError ? 'Interface virtual indisponível' : undefined) : undefined);
  return (
    <SearchableSelect
      label="Interface virtual fixa"
      value={value}
      options={options}
      selectedText={selectedText}
      onChange={onChange}
      onSearch={setSearch}
      loading={list.isFetching || selected.isFetching}
      emptyText={list.isError ? 'Interfaces virtuais indisponíveis nesta instalação.' : 'Nenhuma interface virtual encontrada.'}
      placeholder="Pesquisar interface virtual…"
    />
  );
}

/** Escolha pesquisável de alvo fixo (equipamento → interface/peer). Só IDs vão para a definição. */
function EntityPicker({ entity, value, onChange }: { entity: ChartEntityKind; value: string; onChange: (id: string) => void }) {
  if (entity === 'VIRTUAL_INTERFACE') return <VirtualInterfacePicker value={value} onChange={onChange} />;
  return <FixedEntityPicker entity={entity} value={value} onChange={onChange} />;
}

function FixedEntityPicker({ entity, value, onChange }: { entity: Exclude<ChartEntityKind, 'VIRTUAL_INTERFACE'>; value: string; onChange: (id: string) => void }) {
  const [device, setDevice] = useState('');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [targetSearch, setTargetSearch] = useState('');
  const debouncedDeviceSearch = useDebouncedValue(deviceSearch, 250);
  const debouncedTargetSearch = useDebouncedValue(targetSearch, 250);
  const needsDevice = entity !== 'DEVICE';

  const hosts = useQuery({
    queryKey: ['charts', 'variables', 'hosts', debouncedDeviceSearch],
    queryFn: ({ signal }) => fetchChartVariables('hosts', { ...(debouncedDeviceSearch ? { q: debouncedDeviceSearch } : {}), limit: 50 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const selectedHost = useQuery({
    queryKey: ['charts', 'variables', 'hosts', 'id', value],
    enabled: !needsDevice && Boolean(value) && !(hosts.data?.options ?? []).some((option) => option.value === value),
    queryFn: ({ signal }) => fetchChartVariables('hosts', { ids: [value], limit: 1 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const selectedDevice = useQuery({
    queryKey: ['charts', 'variables', 'hosts', 'id', device],
    enabled: needsDevice && Boolean(device) && !(hosts.data?.options ?? []).some((option) => option.value === device),
    queryFn: ({ signal }) => fetchChartVariables('hosts', { ids: [device], limit: 1 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const selectedTarget = useQuery({
    queryKey: ['charts', 'variables', entity, 'id', value],
    enabled: needsDevice && Boolean(value),
    queryFn: ({ signal }) => fetchChartVariables(ENTITY_KIND[entity], { ids: [value], limit: 1 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (!needsDevice || device) return;
    const found = selectedTarget.data?.options?.[0]?.meta?.deviceId;
    if (typeof found === 'string' && found) setDevice(found);
  }, [needsDevice, device, selectedTarget.data]);
  const children = useQuery({
    queryKey: ['charts', 'variables', entity, device, debouncedTargetSearch],
    enabled: needsDevice && Boolean(device),
    queryFn: ({ signal }) => fetchChartVariables(ENTITY_KIND[entity], { deviceId: [device], ...(debouncedTargetSearch ? { q: debouncedTargetSearch } : {}), limit: 50 }, signal),
    staleTime: 60_000,
    retry: false,
  });

  const baseDeviceOptions = hostOptions(hosts.data?.options);
  if (!needsDevice) {
    const options = mergeOptions(baseDeviceOptions, hostOptions(selectedHost.data?.options));
    return (
      <SearchableSelect
        label="Equipamento fixo"
        value={value}
        options={options}
        selectedText={selectedHost.data?.options?.[0]?.text}
        onChange={onChange}
        onSearch={setDeviceSearch}
        loading={hosts.isFetching || selectedHost.isFetching}
        placeholder="Pesquisar equipamento…"
      />
    );
  }

  const deviceOptions = mergeOptions(baseDeviceOptions, hostOptions(selectedDevice.data?.options));
  const baseTargetOptions = entityOptions(children.data?.options);
  const targetOptions = mergeOptions(baseTargetOptions, entityOptions(selectedTarget.data?.options));
  const targetLabel = entity === 'INTERFACE' ? 'Interface fixa' : 'Peer BGP fixo';
  const deviceFallback = device ? (selectedDevice.isFetching ? 'Carregando…' : 'Equipamento indisponível') : undefined;
  const targetFallback = value ? (selectedTarget.isFetching ? 'Carregando…' : 'Seleção indisponível') : undefined;
  return (
    <>
      <SearchableSelect
        label="Equipamento do alvo"
        value={device}
        options={deviceOptions}
        selectedText={selectedDevice.data?.options?.[0]?.text ?? deviceFallback}
        onChange={(next) => {
          setDevice(next);
          if (value) onChange('');
        }}
        onSearch={setDeviceSearch}
        loading={hosts.isFetching || selectedDevice.isFetching}
        placeholder="Pesquisar equipamento…"
      />
      <SearchableSelect
        label={targetLabel}
        value={value}
        options={targetOptions}
        selectedText={selectedTarget.data?.options?.[0]?.text ?? targetFallback}
        disabled={!device && !value}
        onChange={onChange}
        onSearch={setTargetSearch}
        loading={children.isFetching || selectedTarget.isFetching}
        placeholder={entity === 'INTERFACE' ? 'Pesquisar interface…' : 'Pesquisar peer…'}
      />
    </>
  );
}

/** Equipamento de widget (ex.: cartão PPPoE): pesquisa no inventário e guarda ID + hostname, sem o utilizador ver IDs. */
function WidgetDevicePicker({ value, hostName, onChange }: { value: string; hostName?: string | undefined; onChange: (deviceId: string, hostName: string | undefined) => void }) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const hosts = useQuery({
    queryKey: ['charts', 'variables', 'hosts', debouncedSearch],
    queryFn: ({ signal }) => fetchChartVariables('hosts', { ...(debouncedSearch ? { q: debouncedSearch } : {}), limit: 50 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const selected = useQuery({
    queryKey: ['charts', 'variables', 'hosts', 'id', value],
    enabled: Boolean(value) && !(hosts.data?.options ?? []).some((option) => option.value === value),
    queryFn: ({ signal }) => fetchChartVariables('hosts', { ids: [value], limit: 1 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const options = mergeOptions(hostOptions(hosts.data?.options), hostOptions(selected.data?.options));
  const selectedOption = options.find((option) => option.value === value);
  const resolvedHost = selectedOption?.detail ?? hostName;
  return (
    <SearchableSelect
      label="Equipamento do widget"
      value={value}
      options={options}
      selectedText={selectedOption?.text ?? resolvedHost ?? (value ? (selected.isFetching ? 'Carregando…' : 'Equipamento indisponível') : undefined)}
      onChange={(deviceId) => {
        if (!deviceId) {
          onChange('', undefined);
          return;
        }
        const found = [...(hosts.data?.options ?? []), ...(selected.data?.options ?? [])].find((option) => option.value === deviceId);
        const hostname = typeof found?.meta?.hostname === 'string' ? found.meta.hostname : found?.text;
        onChange(deviceId, hostname ? String(hostname) : undefined);
      }}
      onSearch={setSearch}
      loading={hosts.isFetching || selected.isFetching}
      clearable
      placeholder="Pesquisar equipamento…"
    />
  );
}

/** Multi-seleção pesquisável de interfaces somadas; os IDs existentes são resolvidos em nomes legíveis. */
function InterfaceSourcesPicker({ aggregate, onChange }: { aggregate: ChartPanelAggregate; onChange: (sources: ChartPanelAggregate['sources']) => void }) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const selectedIds = aggregate.sources.map((source) => source.interfaceId);
  const labelsQuery = useQuery({
    queryKey: ['charts', 'variables', 'interfaces', 'ids', selectedIds.join(',')],
    enabled: selectedIds.length > 0,
    queryFn: ({ signal }) => fetchChartVariables('interfaces', { ids: selectedIds, limit: 200 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const searchQuery = useQuery({
    queryKey: ['charts', 'variables', 'interfaces', 'search', debouncedSearch],
    queryFn: ({ signal }) => fetchChartVariables('interfaces', { ...(debouncedSearch ? { q: debouncedSearch } : {}), limit: 50 }, signal),
    staleTime: 60_000,
    retry: false,
  });
  const byId = new Map<string, { value: string; text: string; meta?: Record<string, string | number | boolean | null> }>();
  for (const option of [...(labelsQuery.data?.options ?? []), ...(searchQuery.data?.options ?? [])]) byId.set(option.value, option);
  const labelOf = (id: string) => {
    const option = byId.get(id);
    if (!option) return labelsQuery.isFetching ? 'Carregando interface…' : 'Interface indisponível';
    const host = typeof option.meta?.hostname === 'string' ? option.meta.hostname : null;
    return host ? `${host} · ${option.text}` : String(option.text);
  };
  const options: SearchableOption[] = (searchQuery.data?.options ?? [])
    .filter((option) => !selectedIds.includes(option.value))
    .map((option) => ({
      value: option.value,
      text: String(option.text),
      ...(typeof option.meta?.hostname === 'string' ? { group: option.meta.hostname } : {}),
    }));
  return (
    <div className="charts-field charts-aggregate-sources">
      <span>Interfaces somadas ({selectedIds.length})</span>
      {aggregate.sources.length > 0 && (
        <ul className="charts-source-chips" aria-label={`Interfaces selecionadas na agregação ${aggregate.refId}`}>
          {aggregate.sources.map((source) => (
            <li key={source.interfaceId} className="charts-source-chip">
              <span>{labelOf(source.interfaceId)}</span>
              <button
                type="button"
                aria-label={`Remover interface ${labelOf(source.interfaceId)} da agregação ${aggregate.refId}`}
                title="Remover interface"
                onClick={() => onChange(aggregate.sources.filter((item) => item.interfaceId !== source.interfaceId))}
              >
                <X size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <SearchableSelect
        label={`Interfaces da agregação ${aggregate.refId}`}
        value=""
        options={options}
        onChange={(id) => {
          if (id && !selectedIds.includes(id)) onChange([...aggregate.sources, { interfaceId: id }]);
        }}
        onSearch={setSearch}
        loading={searchQuery.isFetching || labelsQuery.isFetching}
        placeholder="Pesquisar interface por nome, descrição ou equipamento…"
        emptyText="Nenhuma interface encontrada."
      />
    </div>
  );
}
