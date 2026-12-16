'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Copy, Download, FilePlus2, FileUp, Layers, Lock, Pencil, RotateCcw, Share2, Sparkles, Trash2, Type, User } from 'lucide-react';
import {
  CHART_DASHBOARD_TEMPLATES,
  applyChartDraftOperation,
  createBlankChartDashboard,
  validateChartDashboard,
  type AionChartsConversation,
  type ChartDashboardDefinition,
  type ChartDashboardRecord,
  type ChartDashboardSummary,
  type ChartVariableName,
  type ChartVariableValues,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { canUseAionCharts } from '@/lib/aion-feature';
import { describeChartsError } from '@/lib/charts-api';
import {
  deleteChartDashboard,
  downloadChartDashboard,
  duplicateChartDashboard,
  ensureCatalogChartDashboard,
  getChartDashboard,
  listChartDashboards,
  updateChartDashboard,
} from '@/lib/charts-dashboards-api';
import { CHART_GRID_UNITS } from '@/lib/charts-layout';
import {
  OPERATOR_DASHBOARD_TAGS,
  OPERATOR_DASHBOARD_TITLES,
  buildOperatorDashboardDefinition,
  catalogKeyForTags,
  operatorCatalogKeys,
  type OperatorDashboardKey,
} from '../dashboards/operator-dashboard-seed';
import { AionChartsPanel, type AionChartsResult } from './aion-charts-panel';
import { ChartDashboardEditor, type ChartEditorSession } from './chart-dashboard-editor';
import { ChartImportDialog } from './chart-import-dialog';
import { dependentsOf, type ChartVariableLabels } from './chart-variable-bar';
import { ChartsDialog } from './charts-dialog';
import { DashboardViewer } from './dashboard-viewer';
import { VirtualInterfacesManager } from './virtual-interfaces-manager';
import './charts.css';

/** Só dashboards válidos chegam à tela: templates embutidos também passam pelo validador. */
function validTemplates(list: readonly ChartDashboardDefinition[]): ChartDashboardDefinition[] {
  return list.flatMap((template) => {
    const result = validateChartDashboard(template);
    return result.ok ? [result.dashboard] : [];
  });
}

export type OperatorDashboard = OperatorDashboardKey;

type Selection =
  | { kind: 'template'; uid: string }
  | { kind: 'saved'; id: string }
  | { kind: 'aion' };

function normalizeOperatorDashboard(value: string | null | undefined): OperatorDashboard | null {
  const requested = (value ?? '').trim().toLowerCase();
  if (requested === 'clientes' || requested === 'clients') return 'clients';
  if (requested === 'uplinks' || requested === 'uplinks-bgp' || requested === 'uplinks_bgp') return 'uplinks-bgp';
  return null;
}

function requestedOperatorDashboard(): OperatorDashboard | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return normalizeOperatorDashboard(params.get('dashboard') ?? params.get('view') ?? '');
}

/** O rascunho do AION só existe neste navegador, até recarregar a página ou ser guardado pelo utilizador. */
const AION_DRAFT_UID = 'aion-rascunho';

export interface ChartsWorkspaceProps {
  /** Para testes: templates alternativos (também validados). */
  dashboards?: ChartDashboardDefinition[];
  /** Rascunho declarativo a abrir no editor (importação programática; futura AION). Validado antes de abrir. */
  initialDraft?: unknown;
  /** Dashboard da operadora a abrir diretamente; `null` ignora a query string. */
  initialDashboard?: OperatorDashboard | null;
  /** Inicializa automaticamente CLIENTES e UPLINKS BGP para ADMIN (idempotente). Desligado só em testes. */
  autoSeed?: boolean;
}

const DASHBOARDS_KEY = ['charts', 'dashboards'] as const;

function editableCopy(definition: ChartDashboardDefinition, title: string): ChartDashboardDefinition {
  const { readOnly: _readOnly, ...rest } = definition;
  return { ...rest, title: title.slice(0, 120), uid: 'rascunho' };
}

export function ChartsWorkspace({ dashboards, initialDraft, initialDashboard, autoSeed = true }: ChartsWorkspaceProps = {}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const templates = useMemo(() => validTemplates(dashboards ?? CHART_DASHBOARD_TEMPLATES), [dashboards]);
  const initialEditor = useMemo<ChartEditorSession | null>(() => {
    if (initialDraft === undefined) return null;
    const result = validateChartDashboard(initialDraft);
    return result.ok ? { initial: editableCopy(result.dashboard, result.dashboard.title), id: null, version: null, visibility: 'PRIVATE', origin: 'import' } : null;
  }, [initialDraft]);
  const [selection, setSelection] = useState<Selection>(() => ({ kind: 'template', uid: templates[0]?.uid ?? '' }));
  const [pendingCatalogKey, setPendingCatalogKey] = useState<OperatorDashboard | null>(() => {
    const requested = initialDashboard !== undefined ? normalizeOperatorDashboard(initialDashboard) : requestedOperatorDashboard();
    return requested ?? null;
  });
  const [bootstrapAttempted, setBootstrapAttempted] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const bootstrapInFlight = useRef(false);
  const [restoreOpen, setRestoreOpen] = useState<ChartDashboardRecord | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [panelRemoveTarget, setPanelRemoveTarget] = useState<{ record: ChartDashboardRecord; panelId: string; title: string } | null>(null);
  const [editor, setEditor] = useState<ChartEditorSession | null>(initialEditor);
  const [importOpen, setImportOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState<ChartDashboardRecord | null>(null);
  const [deleteOpen, setDeleteOpen] = useState<ChartDashboardRecord | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [values, setValues] = useState<ChartVariableValues>({});
  const [labels, setLabels] = useState<ChartVariableLabels>({});
  const [aionDraft, setAionDraft] = useState<{ dashboard: ChartDashboardDefinition; version: number; values: ChartVariableValues; labels: ChartVariableLabels } | null>(null);
  const [aionOpen, setAionOpen] = useState(false);
  const [virtualOpen, setVirtualOpen] = useState(false);
  const [conversation, setConversation] = useState<AionChartsConversation | null>(null);
  const [arranged, setArranged] = useState<ChartDashboardDefinition | null | undefined>(undefined);

  const list = useQuery({ queryKey: DASHBOARDS_KEY, queryFn: ({ signal }) => listChartDashboards(signal), retry: false, staleTime: 30_000 });
  // A operadora é a fronteira do inventário: se a operadora reportada pela API mudar, a cache de gráficos é descartada.
  const operator = list.data?.operator ?? null;
  const previousOperator = useRef<string | null>(null);
  useEffect(() => {
    if (operator && previousOperator.current && operator !== previousOperator.current) {
      queryClient.removeQueries({ queryKey: ['charts', 'panel'] });
      queryClient.removeQueries({ queryKey: ['charts', 'variables'] });
      queryClient.removeQueries({ queryKey: ['charts', 'catalog'] });
    }
    if (operator) previousOperator.current = operator;
  }, [operator, queryClient]);
  const savedId = selection.kind === 'saved' ? selection.id : null;
  const record = useQuery({
    queryKey: ['charts', 'dashboard', savedId],
    enabled: savedId !== null,
    queryFn: ({ signal }) => getChartDashboard(savedId!, signal),
    retry: false,
  });

  const saved = list.data?.dashboards ?? [];
  const operatorDashboards = useMemo(() => {
    const map = new Map<OperatorDashboardKey, ChartDashboardSummary>();
    for (const item of saved) {
      const key = catalogKeyForTags(item.tags);
      if (key && item.visibility === 'SHARED' && !map.has(key)) map.set(key, item);
    }
    return map;
  }, [saved]);
  const mine = saved.filter((item) => item.owner?.id === user?.id && catalogKeyForTags(item.tags) === null);
  const shared = saved.filter((item) => item.owner?.id !== user?.id && catalogKeyForTags(item.tags) === null);
  const canShare = list.data?.capabilities.canShare ?? false;
  const canCreate = list.isSuccess && list.data.capabilities.canCreate;
  const listError = list.error ? describeChartsError(list.error) : null;

  useEffect(() => {
    if (!autoSeed || !list.isSuccess || bootstrapAttempted || bootstrapInFlight.current) return;
    if (user?.role !== 'ADMIN') return;
    const operatorName = list.data.operator;
    const available = operatorCatalogKeys(operatorName);
    const missing = available.filter((key) => !operatorDashboards.has(key));
    if (missing.length === 0) {
      setBootstrapAttempted(true);
      return;
    }
    setBootstrapAttempted(true);
    bootstrapInFlight.current = true;
    void (async () => {
      try {
        for (const key of missing) {
          const definition = await buildOperatorDashboardDefinition(key, operatorName);
          const catalogKey = definition.catalogOrigin?.key;
          if (!catalogKey) throw new Error(`Dashboard de catálogo sem origem: ${key}`);
          await ensureCatalogChartDashboard({ catalogKey, definition });
        }
        await queryClient.invalidateQueries({ queryKey: DASHBOARDS_KEY });
      } catch (error) {
        const described = describeChartsError(error);
        setBootstrapError(`Inicialização dos dashboards padrão falhou (${described.title}): ${described.detail}`);
      } finally {
        bootstrapInFlight.current = false;
      }
    })();
  }, [autoSeed, list.isSuccess, list.data, operatorDashboards, user?.role, bootstrapAttempted, queryClient]);

  const template = selection.kind === 'template' ? templates.find((item) => item.uid === selection.uid) ?? templates[0] ?? null : null;
  // G07-A: «Criar com AION» só com a feature flag de build ligada e conta ADMIN (o servidor valida de novo).
  const aionEnabled = canUseAionCharts(user);
  const aionSelected = selection.kind === 'aion' && aionDraft !== null && aionEnabled;
  const current: ChartDashboardDefinition | null = aionSelected ? aionDraft.dashboard : template ?? record.data?.definition ?? null;
  const currentRecord = selection.kind === 'saved' ? record.data ?? null : null;

  const select = (next: Selection, definition?: ChartDashboardDefinition) => {
    setSelection(next);
    setAionOpen(false);
    setActionError(null);
    // O rascunho do AION volta com as variáveis que o AION escolheu.
    if (next.kind === 'aion' && aionDraft) {
      setValues(aionDraft.values);
      setLabels(aionDraft.labels);
    }
    // As seleções compatíveis são mantidas: trocar de dashboard não obriga a escolher de novo o equipamento.
    if (definition) setValues((current) => Object.fromEntries(Object.entries(current).filter(([name]) => definition.variables.some((variable) => variable.name === name))));
  };

  useEffect(() => {
    if (!pendingCatalogKey || list.isPending) return;
    const found = saved.find((item) => catalogKeyForTags(item.tags) === pendingCatalogKey);
    if (found) {
      setPendingCatalogKey(null);
      setSelection({ kind: 'saved', id: found.id });
    }
  }, [pendingCatalogKey, saved, list.isPending]);

  const changeVariable = (name: ChartVariableName, ids: string[], names: Record<string, string>) => {
    setValues((current) => {
      const next: ChartVariableValues = { ...current, [name]: ids };
      for (const dependent of dependentsOf(name)) delete next[dependent];
      return next;
    });
    setLabels((current) => ({ ...current, [name]: names }));
  };

  const afterSave = (stored: ChartDashboardRecord) => {
    queryClient.setQueryData(['charts', 'dashboard', stored.id], stored);
    void queryClient.invalidateQueries({ queryKey: DASHBOARDS_KEY });
    setEditor(null);
    select({ kind: 'saved', id: stored.id }, stored.definition);
  };

  const editCurrentPanel = (panelId: string) => {
    if (!currentRecord) return;
    setEditor({
      initial: currentRecord.definition,
      id: currentRecord.id,
      version: currentRecord.version,
      visibility: currentRecord.visibility,
      origin: 'saved',
      initialPanelId: panelId,
    });
  };

  const duplicateCurrentPanel = (panelId: string) => {
    if (!currentRecord) return;
    const result = applyChartDraftOperation(currentRecord.definition, { op: 'duplicate_panel', panelId });
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    const record = currentRecord;
    void run(async () => {
      const updated = await updateChartDashboard(record.id, { version: record.version, definition: result.dashboard });
      afterSave(updated);
    });
  };

  const requestRemoveCurrentPanel = (panelId: string) => {
    if (!currentRecord) return;
    const panel = currentRecord.definition.panels.find((item) => item.id === panelId);
    setPanelRemoveTarget({ record: currentRecord, panelId, title: panel?.title ?? panelId });
  };

  const confirmRemoveCurrentPanel = async () => {
    const target = panelRemoveTarget;
    if (!target) return;
    const result = applyChartDraftOperation(target.record.definition, { op: 'remove_panel', panelId: target.panelId });
    if (!result.ok) {
      setActionError(result.message);
      setPanelRemoveTarget(null);
      return;
    }
    try {
      setActionError(null);
      const updated = await updateChartDashboard(target.record.id, { version: target.record.version, definition: result.dashboard });
      setPanelRemoveTarget(null);
      afterSave(updated);
    } catch (error) {
      const described = describeChartsError(error);
      setActionError(`${described.title}: ${described.detail}`);
      setPanelRemoveTarget(null);
    }
  };

  const applyAionDraft = (result: AionChartsResult) => {
    // Entrada não confiável: passa pelo mesmo validador de qualquer dashboard.
    const { readOnly: _readOnly, ...definition } = result.draft;
    const checked = validateChartDashboard({ ...definition, uid: AION_DRAFT_UID });
    if (!checked.ok) return;
    setAionDraft({ dashboard: checked.dashboard, version: result.version, values: result.values, labels: result.labels });
    setArranged(undefined);
    setValues(result.values);
    setLabels(result.labels);
    setSelection({ kind: 'aion' });
    setAionOpen(false);
  };

  /** A montagem da tela segue para o editor; só lá, e com confirmação, é gravada. */
  const openInEditor = (definition: ChartDashboardDefinition, origin: ChartEditorSession['origin']) =>
    setEditor({ initial: editableCopy(definition, origin === 'aion' ? definition.title : `${definition.title} (cópia)`), id: null, version: null, visibility: 'PRIVATE', origin });

  const viewerSave = current === null ? undefined
    : aionSelected ? { label: 'Guardar como dashboard', disabled: !canCreate, always: true, onSave: (definition: ChartDashboardDefinition) => openInEditor(definition, 'aion') }
    : template ? { label: 'Guardar como dashboard', disabled: !canCreate, onSave: (definition: ChartDashboardDefinition) => openInEditor(definition, 'template') }
    : currentRecord?.permissions.canEdit
      ? { label: 'Guardar alterações', onSave: (definition: ChartDashboardDefinition) => setEditor({ initial: definition, original: currentRecord.definition, id: currentRecord.id, version: currentRecord.version, visibility: currentRecord.visibility, origin: 'saved' as const }) }
      : { label: 'Guardar como meu', disabled: !canCreate, onSave: (definition: ChartDashboardDefinition) => openInEditor(definition, 'duplicate') };

  const run = async (work: () => Promise<void>) => {
    setActionError(null);
    try {
      await work();
    } catch (error) {
      const described = describeChartsError(error);
      setActionError(`${described.title}: ${described.detail}`);
    }
  };

  const restoreOriginal = async () => {
    if (!restoreOpen || !operator) return;
    const key = restoreOpen.definition.catalogOrigin?.key;
    if (key !== 'clients' && key !== 'uplinks-bgp') {
      setActionError('Origem de catálogo desconhecida para restauração.');
      setRestoreOpen(null);
      return;
    }
    setRestoring(true);
    setActionError(null);
    try {
      const definition = await buildOperatorDashboardDefinition(key, operator);
      const updated = await updateChartDashboard(restoreOpen.id, { version: restoreOpen.version, definition });
      queryClient.setQueryData(['charts', 'dashboard', updated.id], updated);
      await queryClient.invalidateQueries({ queryKey: DASHBOARDS_KEY });
      setRestoreOpen(null);
      select({ kind: 'saved', id: updated.id }, updated.definition);
    } catch (error) {
      const described = describeChartsError(error);
      setActionError(`Restauração falhou (${described.title}): ${described.detail}`);
      setRestoreOpen(null);
    } finally {
      setRestoring(false);
    }
  };

  if (editor) {
    return (
      <div className="charts-workspace charts-workspace--editing">
        <main className="charts-main">
          <ChartDashboardEditor
            key={`${editor.id ?? 'novo'}-${editor.version ?? 0}-${editor.origin}`}
            session={editor}
            canShare={canShare}
            initialValues={values}
            initialLabels={labels}
            onSaved={afterSave}
            onClose={() => setEditor(null)}
            onReload={(id) => {
              setEditor(null);
              void queryClient.invalidateQueries({ queryKey: ['charts', 'dashboard', id] });
              void queryClient.invalidateQueries({ queryKey: DASHBOARDS_KEY });
              select({ kind: 'saved', id });
            }}
          />
        </main>
      </div>
    );
  }

  const renderSaved = (items: ChartDashboardSummary[]) => (
    <ul className="charts-dashboards">
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" className={savedId === item.id ? 'is-active' : ''} aria-current={savedId === item.id ? 'true' : undefined} onClick={() => select({ kind: 'saved', id: item.id })}>
            <strong>{item.title}</strong>
            {item.description && <span>{item.description}</span>}
            <small>
              {item.visibility === 'SHARED' ? <><Share2 size={10} /> partilhado</> : <><User size={10} /> pessoal</>}
              {item.owner && item.owner.id !== user?.id ? ` · ${item.owner.name}` : ''}
              {!item.owner ? ' · sem dono' : ''}
              {!item.permissions.canEdit && <> · <Lock size={10} /> leitura</>} · {item.panelCount} painéis
            </small>
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="charts-workspace">
      <aside className="charts-sidebar" aria-label="Dashboards">
        <h2>
          <BarChart3 size={15} /> Gráficos
        </h2>
        {aionEnabled && (
          <button type="button" className="charts-button charts-button--primary charts-sidebar__aion" onClick={() => setAionOpen(true)}>
            <Sparkles size={14} /> <span>Criar com AION</span>
          </button>
        )}
        <button type="button" className="charts-button charts-sidebar__virtual" onClick={() => setVirtualOpen(true)}>
          <Layers size={14} /> <span>Interfaces virtuais</span>
        </button>
        <div className="charts-sidebar__actions">
          <button
            type="button"
            className="charts-button"
            disabled={!canCreate}
            title={canCreate ? 'Novo dashboard' : 'Dashboards guardados indisponíveis'}
            onClick={() => setEditor({ initial: createBlankChartDashboard('Novo dashboard', 'rascunho'), id: null, version: null, visibility: 'PRIVATE', origin: 'new' })}
          >
            <FilePlus2 size={14} /> Novo
          </button>
          <button type="button" className="charts-button" onClick={() => setImportOpen(true)}>
            <FileUp size={14} /> Importar
          </button>
        </div>
        <label className="charts-sidebar__select">
          <span className="sr-only">Dashboard</span>
          <select
            aria-label="Dashboard"
            value={selection.kind === 'template' ? `t:${template?.uid ?? ''}` : selection.kind === 'saved' ? `s:${selection.id}` : 'a:'}
            onChange={(event) => {
              const kind = event.target.value.slice(0, 1);
              if (kind === 'a') return select({ kind: 'aion' });
              const value = event.target.value.slice(2);
              if (kind === 't') {
                const next = templates.find((item) => item.uid === value);
                if (next) select({ kind: 'template', uid: next.uid }, next);
              } else select({ kind: 'saved', id: value });
            }}
          >
            <optgroup label="Dashboards">
              {operatorDashboards.size > 0 ? (
                [...operatorDashboards.entries()].map(([key, item]) => (
                  <option key={key} value={`s:${item.id}`}>{OPERATOR_DASHBOARD_TITLES[key]}</option>
                ))
              ) : (
                <option value="" disabled>Sem dashboards da operadora</option>
              )}
            </optgroup>
            {aionDraft && aionEnabled && <option value="a:">{aionDraft.dashboard.title} (rascunho do AION)</option>}
            {mine.length > 0 && <optgroup label="Meus dashboards">{mine.map((item) => <option key={item.id} value={`s:${item.id}`}>{item.title}</option>)}</optgroup>}
            {shared.length > 0 && <optgroup label="Partilhados">{shared.map((item) => <option key={item.id} value={`s:${item.id}`}>{item.title}</option>)}</optgroup>}
            <optgroup label="Templates">{templates.map((item) => <option key={item.uid} value={`t:${item.uid}`}>{item.title}</option>)}</optgroup>
          </select>
        </label>

        <section className="charts-sidebar__section" aria-label="Dashboards da operadora">
          <h3>Dashboards</h3>
          <ul className="charts-dashboards">
            {(['clients', 'uplinks-bgp'] as const).map((key) => {
              const item = operatorDashboards.get(key);
              if (!item) {
                return (
                  <li key={key}>
                    <p className="charts-sidebar__hint" data-catalog-key={key}>
                      {key === 'clients' ? 'CLIENTES' : 'UPLINKS BGP'} — {user?.role === 'ADMIN' ? 'inicializando configuração padrão…' : 'aguardando inicialização por um ADMIN.'}
                    </p>
                  </li>
                );
              }
              return (
                <li key={key}>
                  <button
                    type="button"
                    className={savedId === item.id ? 'is-active' : ''}
                    aria-current={savedId === item.id ? 'true' : undefined}
                    onClick={() => select({ kind: 'saved', id: item.id }, record.data?.id === item.id ? record.data.definition : undefined)}
                  >
                    <strong>{OPERATOR_DASHBOARD_TITLES[key]}</strong>
                    <span>{key === 'clients' ? 'Clientes, enlaces, indicadores e PPPoE' : 'Trânsitos, IXs, sessões e prefixos BGP'}</span>
                    <small><Share2 size={10} /> partilhado · editável · {item.panelCount} painéis</small>
                  </button>
                </li>
              );
            })}
          </ul>
          {bootstrapError && <p className="charts-sidebar__hint" role="status">{bootstrapError}</p>}
        </section>

        {aionDraft && aionEnabled && (
          <section className="charts-sidebar__section" aria-label="Rascunho do AION">
            <h3>Rascunho do AION</h3>
            <ul className="charts-dashboards">
              <li>
                <button type="button" className={aionSelected ? 'is-active' : ''} aria-current={aionSelected ? 'true' : undefined} onClick={() => select({ kind: 'aion' })}>
                  <strong>{aionDraft.dashboard.title}</strong>
                  <small>não guardado · {aionDraft.dashboard.panels.length} painéis</small>
                </button>
              </li>
            </ul>
          </section>
        )}
        <section className="charts-sidebar__section" aria-label="Meus dashboards">
          <h3>Meus dashboards</h3>
          {list.isPending ? (
            <p className="charts-sidebar__hint">Carregando…</p>
          ) : listError ? (
            <p className="charts-sidebar__hint" role="status">Dashboards guardados indisponíveis ({listError.title}). Os templates continuam disponíveis.</p>
          ) : mine.length === 0 ? (
            <p className="charts-sidebar__hint">Nenhum ainda. Crie um novo ou duplique um template.</p>
          ) : (
            renderSaved(mine)
          )}
        </section>
        {shared.length > 0 && (
          <section className="charts-sidebar__section" aria-label="Partilhados">
            <h3>Partilhados</h3>
            {renderSaved(shared)}
          </section>
        )}
        <section className="charts-sidebar__section" aria-label="Templates">
          <h3>Templates</h3>
          <p className="charts-sidebar__hint">Templates embutidos (somente leitura)</p>
          <ul className="charts-dashboards">
            {templates.map((item) => (
              <li key={item.uid}>
                <button
                  type="button"
                  className={selection.kind === 'template' && item.uid === template?.uid ? 'is-active' : ''}
                  aria-current={selection.kind === 'template' && item.uid === template?.uid ? 'true' : undefined}
                  onClick={() => select({ kind: 'template', uid: item.uid }, item)}
                >
                  <strong>{item.title}</strong>
                  {item.description && <span>{item.description}</span>}
                  <small>
                    {item.readOnly && <><Lock size={10} /> somente leitura · </>}
                    {item.panels.length} painéis
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      <main className="charts-main">
        {actionError && <p className="charts-notice charts-notice--warn" role="alert">{actionError}</p>}
        {aionOpen && aionEnabled && (
          <AionChartsPanel
            conversation={conversation}
            onConversation={setConversation}
            currentDraft={aionSelected && conversation?.draftVersion === aionDraft.version ? arranged : undefined}
            onUseDraft={applyAionDraft}
            onClose={() => setAionOpen(false)}
          />
        )}
        {selection.kind === 'saved' && record.isPending ? (
          <p className="charts-empty">Carregando dashboard…</p>
        ) : selection.kind === 'saved' && record.error ? (
          <div className="charts-blocking" role="alert">
            <strong>{describeChartsError(record.error).title}</strong>
            <span>{describeChartsError(record.error).detail}</span>
          </div>
        ) : !current ? (
          <p className="charts-empty">Nenhum dashboard disponível.</p>
        ) : (
          <DashboardViewer
            key={aionSelected ? `a:${aionDraft.version}` : selection.kind === 'template' ? `t:${current.uid}` : `s:${currentRecord?.id}:${currentRecord?.version}`}
            dashboard={current}
            values={values}
            labels={labels}
            onChangeVariable={changeVariable}
            cacheKey={aionSelected || selection.kind === 'template' ? current.uid : `s-${currentRecord?.id}`}
            {...(aionSelected ? { initialColumns: Math.min(3, Math.max(1, Math.round(CHART_GRID_UNITS / (current.panels[0]?.gridPos.w ?? CHART_GRID_UNITS)))) } : {})}
            {...(viewerSave ? { save: viewerSave } : {})}
            {...(aionSelected ? { onArrangement: setArranged } : {})}
            {...(currentRecord?.permissions.canEdit
              ? { onEditPanel: editCurrentPanel, onDuplicatePanel: duplicateCurrentPanel, onRemovePanel: requestRemoveCurrentPanel }
              : {})}
            readOnlyReason={
              template
                ? 'Template protegido: use «Duplicar para editar» para criar um dashboard editável.'
                : aionSelected
                  ? 'Rascunho do AION não guardado: use «Guardar como dashboard» para abrir no editor.'
                  : currentRecord && !currentRecord.permissions.canEdit
                    ? 'Seu papel não permite alterar este dashboard.'
                    : undefined
            }
            badge={
              aionSelected ? (
                <span className="charts-badge">rascunho do AION · não guardado</span>
              ) : template ? (
                template.readOnly ? <span className="charts-badge"><Lock size={10} /> somente leitura</span> : null
              ) : currentRecord ? (
                <span className="charts-badge">
                  {currentRecord.visibility === 'SHARED' ? <><Share2 size={10} /> partilhado</> : <><User size={10} /> pessoal</>}
                  {!currentRecord.permissions.canEdit && <> · <Lock size={10} /> leitura</>}
                </span>
              ) : null
            }
            actions={
              template ? (
                <>
                  <button
                    type="button"
                    className="charts-button"
                    disabled={!canCreate}
                    onClick={() => setEditor({ initial: editableCopy(template, `${template.title} (cópia)`), id: null, version: null, visibility: 'PRIVATE', origin: 'template' })}
                  >
                    <Copy size={14} /> <span>Duplicar para editar</span>
                  </button>
                  <button type="button" className="charts-button" aria-label="Exportar JSON" title="Exportar JSON" onClick={() => downloadChartDashboard(editableCopy(template, template.title))}>
                    <Download size={14} />
                  </button>
                </>
              ) : currentRecord ? (
                <>
                  {currentRecord.permissions.canEdit && (
                    <button
                      type="button"
                      className="charts-button charts-button--primary"
                      onClick={() => setEditor({ initial: currentRecord.definition, id: currentRecord.id, version: currentRecord.version, visibility: currentRecord.visibility, origin: 'saved' })}
                    >
                      <Pencil size={14} /> <span>Editar</span>
                    </button>
                  )}
                  {currentRecord.permissions.canEdit && currentRecord.definition.catalogOrigin && (
                    <button
                      type="button"
                      className="charts-button"
                      title="Restaurar a configuração original do catálogo (requer confirmação)"
                      onClick={() => setRestoreOpen(currentRecord)}
                    >
                      <RotateCcw size={14} /> <span>Restaurar original</span>
                    </button>
                  )}
                  {currentRecord.permissions.canEdit && (
                    <button type="button" className="charts-button" aria-label="Renomear" title="Renomear" onClick={() => setRenameOpen(currentRecord)}>
                      <Type size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="charts-button"
                    aria-label="Duplicar"
                    title="Duplicar"
                    onClick={() => void run(async () => afterSave(await duplicateChartDashboard(currentRecord.id, {})))}
                  >
                    <Copy size={14} />
                  </button>
                  <button type="button" className="charts-button" aria-label="Exportar JSON" title="Exportar JSON" onClick={() => downloadChartDashboard(currentRecord.definition)}>
                    <Download size={14} />
                  </button>
                  {currentRecord.permissions.canDelete && (
                    <button type="button" className="charts-button charts-button--danger" aria-label="Eliminar" title="Eliminar" onClick={() => setDeleteOpen(currentRecord)}>
                      <Trash2 size={14} />
                    </button>
                  )}
                </>
              ) : null
            }
          />
        )}
      </main>

      {importOpen && (
        <ChartImportDialog
          onClose={() => setImportOpen(false)}
          onOpen={(definition) => {
            setImportOpen(false);
            setEditor({ initial: editableCopy(definition, definition.title), id: null, version: null, visibility: 'PRIVATE', origin: 'import' });
          }}
        />
      )}
      {renameOpen && (
        <RenameDialog
          record={renameOpen}
          onClose={() => setRenameOpen(null)}
          onSubmit={(title) =>
            void run(async () => {
              const updated = await updateChartDashboard(renameOpen.id, { version: renameOpen.version, title });
              setRenameOpen(null);
              afterSave(updated);
            })
          }
        />
      )}
      {deleteOpen && (
        <ChartsDialog
          title="Eliminar dashboard?"
          onClose={() => setDeleteOpen(null)}
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setDeleteOpen(null)}>Cancelar</button>
              <button
                type="button"
                className="charts-button charts-button--danger"
                onClick={() =>
                  void run(async () => {
                    await deleteChartDashboard(deleteOpen.id, deleteOpen.version);
                    queryClient.removeQueries({ queryKey: ['charts', 'dashboard', deleteOpen.id] });
                    setDeleteOpen(null);
                    select({ kind: 'template', uid: templates[0]?.uid ?? '' });
                    await queryClient.invalidateQueries({ queryKey: DASHBOARDS_KEY });
                  })
                }
              >
                Eliminar
              </button>
            </>
          }
        >
          <p>
            «{deleteOpen.title}» será eliminado{deleteOpen.visibility === 'SHARED' ? ' para toda a operadora' : ''}. Exporte o JSON antes, se quiser guardar uma cópia.
          </p>
          {actionError && <p className="charts-notice charts-notice--warn" role="alert">{actionError}</p>}
        </ChartsDialog>
      )}
      {restoreOpen && (
        <ChartsDialog
          title="Restaurar configuração original?"
          onClose={() => setRestoreOpen(null)}
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setRestoreOpen(null)}>Cancelar</button>
              <button type="button" className="charts-button charts-button--primary" onClick={() => void restoreOriginal()} disabled={restoring}>
                <RotateCcw size={14} /> {restoring ? 'Restaurando…' : 'Restaurar e substituir'}
              </button>
            </>
          }
        >
          <p>
            A configuração atual de «{restoreOpen.title}» será substituída pela configuração padrão gerada a partir do
            catálogo e do inventário atual desta operadora. Cores, seções, painéis e ajustes personalizados serão perdidos.
            Esta ação incrementa a versão do dashboard e é registrada no histórico de auditoria.
          </p>
          <p className="charts-dialog__hint">Nenhuma outra operadora é afetada. A restauração exige permissão de edição no dashboard.</p>
        </ChartsDialog>
      )}
      {panelRemoveTarget && (
        <ChartsDialog
          title="Remover painel?"
          onClose={() => setPanelRemoveTarget(null)}
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setPanelRemoveTarget(null)}>Cancelar</button>
              <button type="button" className="charts-button charts-button--danger" onClick={() => void confirmRemoveCurrentPanel()}>
                <Trash2 size={14} /> Remover painel
              </button>
            </>
          }
        >
          <p>
            O painel «{panelRemoveTarget.title}» será removido de «{panelRemoveTarget.record.title}». A alteração é gravada
            imediatamente com controle de versão e não altera os restantes painéis.
          </p>
          {actionError && <p className="charts-notice charts-notice--warn" role="alert">{actionError}</p>}
        </ChartsDialog>
      )}
      {virtualOpen && (
        <VirtualInterfacesManager
          canManage={user?.role === 'ADMIN'}
          onClose={() => setVirtualOpen(false)}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['charts', 'dashboard'] });
          }}
        />
      )}
    </div>
  );
}

function RenameDialog({ record, onClose, onSubmit }: { record: ChartDashboardRecord; onClose: () => void; onSubmit: (title: string) => void }) {
  const [title, setTitle] = useState(record.title);
  const trimmed = title.trim();
  return (
    <ChartsDialog
      title="Renomear dashboard"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="charts-button" onClick={onClose}>Cancelar</button>
          <button type="button" className="charts-button charts-button--primary" disabled={!trimmed || trimmed === record.title} onClick={() => onSubmit(trimmed)}>Renomear</button>
        </>
      }
    >
      <label className="charts-field">
        <span>Novo título</span>
        <input aria-label="Novo título" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && trimmed && trimmed !== record.title) onSubmit(trimmed); }} />
      </label>
    </ChartsDialog>
  );
}
