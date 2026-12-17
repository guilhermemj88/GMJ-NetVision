'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, BarChart3, Clipboard, Eye, Gauge, LayoutDashboard, Pencil, Redo2, Save, Undo2, X } from 'lucide-react';
import {
  CHART_VARIABLE_NAMES,
  applyChartDraftOperation,
  createChartEditHistory,
  createChartPanel,
  nextChartPanelId,
  pushChartEdit,
  redoChartEdit,
  undoChartEdit,
  validateChartDashboard,
  type ChartDashboardDefinition,
  type ChartDashboardIssue,
  type ChartDashboardRecord,
  type ChartDashboardVisibility,
  type ChartDraftOperation,
  type ChartEditHistory,
  type ChartPanelDefinition,
  type ChartPanelType,
  type ChartVariableName,
  type ChartVariableValues,
} from '@gmj/shared';
import { describeChartsError, fetchChartCatalog } from '@/lib/charts-api';
import { copyChartPanel, usePanelClipboard } from '@/lib/chart-panel-clipboard';
import {
  ChartDashboardConflictError,
  ChartDashboardInvalidError,
  createChartDashboard,
  updateChartDashboard,
} from '@/lib/charts-dashboards-api';
import { ChartEditorCanvas } from './chart-editor-canvas';
import { DashboardSettings, PanelSettings, ensureVariables } from './chart-editor-inspector';
import { ChartLayoutMiniature } from './chart-layout-miniature';
import { dependentsOf, type ChartVariableLabels } from './chart-variable-bar';
import { ChartsDialog } from './charts-dialog';
import { DashboardViewer } from './dashboard-viewer';

export type ChartEditorOrigin = 'saved' | 'new' | 'import' | 'template' | 'duplicate' | 'aion';

export interface ChartEditorSession {
  /** Definição inicial (já validada ou ainda rascunho). */
  initial: ChartDashboardDefinition;
  /** Registro guardado em edição; `null` = ainda não guardado. */
  id: string | null;
  version: number | null;
  visibility: ChartDashboardVisibility;
  origin: ChartEditorOrigin;
  /** O que está guardado, quando o rascunho já chega alterado (arrumação feita no visualizador). */
  original?: ChartDashboardDefinition;
  /** Painel aberto diretamente (menu «Editar painel» no visualizador). */
  initialPanelId?: string;
}

export interface ChartDashboardEditorProps {
  session: ChartEditorSession;
  canShare: boolean;
  onSaved: (record: ChartDashboardRecord) => void;
  /** Fecha o editor (o editor já confirmou o descarte, se havia alterações). */
  onClose: () => void;
  /** Conflito de versão: o usuário escolheu recarregar a versão atual. */
  onReload: (id: string) => void;
  /** Seleções do visualizador (equipamento, interfaces…) herdadas para a pré-visualização. */
  initialValues?: ChartVariableValues;
  initialLabels?: ChartVariableLabels;
}

const ORIGIN_LABEL: Record<ChartEditorOrigin, string> = {
  saved: 'Editando',
  new: 'Novo dashboard (rascunho)',
  import: 'Importado (rascunho)',
  template: 'Cópia de template (rascunho)',
  duplicate: 'Cópia (rascunho)',
  aion: 'Rascunho do AION',
};

/** Descreve o caminho de um problema de validação em termos do editor (painel e consulta). */
export function describeIssuePath(issue: ChartDashboardIssue, draft: ChartDashboardDefinition): { text: string; panelId: string | null } {
  const match = /^\$(?:\.dashboard)?\.panels\[(\d+)\](?:\.queries\[(\d+)\])?/.exec(issue.path);
  if (!match) {
    const field = /^\$\.(\w+)/.exec(issue.path)?.[1];
    const names: Record<string, string> = { title: 'Título', time: 'Período', variables: 'Variáveis', refresh: 'Atualização', panels: 'Painéis', description: 'Descrição', tags: 'Etiquetas' };
    return { text: `${(field && names[field]) ?? 'Dashboard'}: ${issue.message}`, panelId: null };
  }
  const panel = draft.panels[Number(match[1])];
  const query = match[2] !== undefined ? panel?.queries[Number(match[2])] : undefined;
  return { text: `Painel «${panel?.title ?? Number(match[1]) + 1}»${query ? ` · consulta ${query.refId}` : ''}: ${issue.message}`, panelId: panel?.id ?? null };
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable));
}

/**
 * Editor de dashboards (F3b): operações estruturais com desfazer/refazer, arrastar/redimensionar, inspetor de painel
 * e de dashboard, validação em tempo real, pré-visualização com dados reais e confirmação antes de guardar.
 * Rascunhos importados (ou, no futuro, gerados pela AION) entram aqui sem serem gravados.
 */
export function ChartDashboardEditor({ session, canShare, onSaved, onClose, onReload, initialValues, initialLabels }: ChartDashboardEditorProps) {
  const [history, setHistory] = useState<ChartEditHistory<ChartDashboardDefinition>>(() => createChartEditHistory(session.initial));
  const [baseline, setBaseline] = useState(() => ({ json: JSON.stringify(session.original ?? session.initial), visibility: session.visibility }));
  const [visibility, setVisibility] = useState<ChartDashboardVisibility>(session.visibility);
  const [selectedId, setSelectedId] = useState<string | null>(
    session.initialPanelId && session.initial.panels.some((panel) => panel.id === session.initialPanelId)
      ? session.initialPanelId
      : session.initial.panels[0]?.id ?? null,
  );
  const [tab, setTab] = useState<'panel' | 'dashboard'>(session.origin === 'saved' || session.initialPanelId ? 'panel' : 'dashboard');
  const clipboard = usePanelClipboard();
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [message, setMessage] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ text: string; issues: ChartDashboardIssue[] } | null>(null);
  const [conflict, setConflict] = useState<{ currentVersion: number | null } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [values, setValues] = useState<ChartVariableValues>(() => initialValues ?? {});
  const [labels, setLabels] = useState<ChartVariableLabels>(() => initialLabels ?? {});
  const draft = history.present;

  const catalog = useQuery({ queryKey: ['charts', 'catalog'], queryFn: ({ signal }) => fetchChartCatalog(signal), staleTime: 5 * 60_000, retry: false });

  const validation = useMemo(() => validateChartDashboard(draft), [draft]);
  const issues = useMemo<ChartDashboardIssue[]>(() => (validation.ok ? [] : validation.issues), [validation]);
  const described = useMemo(() => issues.map((issue) => describeIssuePath(issue, draft)), [issues, draft]);
  const invalidIds = useMemo(() => new Set(described.flatMap((item) => (item.panelId ? [item.panelId] : []))), [described]);
  const dirty = JSON.stringify(draft) !== baseline.json || visibility !== baseline.visibility || session.id === null;
  const selected = draft.panels.find((panel) => panel.id === selectedId) ?? null;

  const applyMany = useCallback((operations: ChartDraftOperation[]) => {
    setHistory((current) => {
      let next = current.present;
      for (const operation of operations) {
        const result = applyChartDraftOperation(next, operation);
        if (!result.ok) {
          setMessage(result.message);
          return current;
        }
        next = result.dashboard;
      }
      setMessage(null);
      return JSON.stringify(next) === JSON.stringify(current.present) ? current : pushChartEdit(current, next);
    });
  }, []);
  const apply = useCallback((operation: ChartDraftOperation) => applyMany([operation]), [applyMany]);

  const undo = useCallback(() => setHistory((current) => undoChartEdit(current)), []);
  const redo = useCallback(() => setHistory((current) => redoChartEdit(current)), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || isEditableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  // Proteção contra fechar a aba com alterações não guardadas.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Painel selecionado removido (ou desfeito) → seleciona o primeiro.
  useEffect(() => {
    if (selectedId && !draft.panels.some((panel) => panel.id === selectedId)) setSelectedId(draft.panels[0]?.id ?? null);
  }, [draft.panels, selectedId]);

  const addPanel = (type: ChartPanelType) => {
    const selectedPanel = draft.panels.find((item) => item.id === selectedId);
    const sectionId = selectedPanel?.sectionId;
    const scope = sectionId ? draft.panels.filter((item) => item.sectionId === sectionId) : draft.panels.filter((item) => !item.sectionId);
    const base = createChartPanel(type, scope);
    if (type === 'gauge') {
      base.title = 'Novo gauge';
      base.gauge = {};
    }
    if (type === 'widget') {
      base.title = 'Novo widget';
      base.queries = [];
      base.widget = { kind: 'clients-status', targets: [] };
    }
    const panel = sectionId ? { ...base, sectionId } : base;
    const variable: ChartVariableName | null = type === 'stat' ? 'device' : type === 'widget' ? null : 'interface';
    applyMany([
      ...(variable ? [{ op: 'set_variables', variables: ensureVariables(draft.variables, variable) } as ChartDraftOperation] : []),
      { op: 'add_panel', panel },
    ]);
    setSelectedId(panel.id);
    setTab('panel');
  };

  const pasteClipboardPanels = () => {
    if (clipboard.length === 0) return;
    const selectedPanel = draft.panels.find((panel) => panel.id === selectedId);
    const targetSection = selectedPanel?.sectionId ?? (draft.sections && draft.sections.length > 0 ? draft.sections[0]!.id : undefined);
    let variables = draft.variables;
    const operations: ChartDraftOperation[] = [];
    for (const source of clipboard) {
      const variableNames = new Set<ChartVariableName>();
      for (const query of source.queries) {
        for (const value of Object.values(query.target)) {
          if (typeof value === 'string' && value.startsWith('$')) {
            const name = value.slice(1) as ChartVariableName;
            if (CHART_VARIABLE_NAMES.includes(name)) variableNames.add(name);
          }
        }
      }
      if (source.repeat && CHART_VARIABLE_NAMES.includes(source.repeat.variable)) variableNames.add(source.repeat.variable);
      for (const name of variableNames) variables = ensureVariables(variables, name);
    }
    if (JSON.stringify(variables) !== JSON.stringify(draft.variables)) operations.push({ op: 'set_variables', variables });
    let tempPanels = draft.panels;
    const pastedIds: string[] = [];
    for (const source of clipboard) {
      const id = nextChartPanelId(tempPanels, 'colado');
      const clone = JSON.parse(JSON.stringify(source)) as ChartPanelDefinition;
      delete clone.sectionId;
      const panel: ChartPanelDefinition = { ...clone, id, ...(targetSection ? { sectionId: targetSection } : {}) };
      const operation: ChartDraftOperation = { op: 'add_panel', panel };
      const applied = applyChartDraftOperation({ ...draft, panels: tempPanels }, operation);
      if (!applied.ok) {
        setMessage(`Não foi possível colar o painel: ${applied.message}`);
        return;
      }
      tempPanels = applied.dashboard.panels;
      operations.push(operation);
      pastedIds.push(id);
    }
    applyMany(operations);
    setSelectedId(pastedIds[pastedIds.length - 1] ?? null);
    setTab('panel');
  };

  const changeVariable = (name: ChartVariableName, ids: string[], names: Record<string, string>) => {
    setValues((current) => {
      const next: ChartVariableValues = { ...current, [name]: ids };
      for (const dependent of dependentsOf(name)) delete next[dependent];
      return next;
    });
    setLabels((current) => ({ ...current, [name]: names }));
  };

  const requestClose = () => (dirty ? setConfirmClose(true) : onClose());

  const save = async (asCopy = false) => {
    if (!validation.ok) return;
    setSaving(true);
    setSaveError(null);
    try {
      const title = asCopy ? `${draft.title} (cópia)`.slice(0, 120) : draft.title;
      const { catalogOrigin: _catalogOrigin, tags: draftTags, ...draftWithoutCatalog } = draft;
      const keptTags = draftTags?.filter((tag) => !tag.startsWith('catalogo:'));
      const newDefinition: ChartDashboardDefinition = {
        ...draftWithoutCatalog,
        ...(keptTags && keptTags.length > 0 ? { tags: keptTags } : {}),
        title,
      };
      const record =
        session.id && session.version !== null && !asCopy
          ? await updateChartDashboard(session.id, { version: session.version, title: draft.title, description: draft.description ?? null, visibility, definition: draft })
          : await createChartDashboard({ title, description: draft.description ?? null, visibility: asCopy && !canShare ? 'PRIVATE' : visibility, definition: newDefinition });
      setBaseline({ json: JSON.stringify(record.definition), visibility: record.visibility });
      setSaveOpen(false);
      setConflict(null);
      onSaved(record);
    } catch (error) {
      if (error instanceof ChartDashboardConflictError) {
        setSaveOpen(false);
        setConflict({ currentVersion: error.currentVersion });
      } else if (error instanceof ChartDashboardInvalidError) {
        setSaveError({ text: 'O servidor recusou a definição.', issues: error.issues });
      } else {
        const described = describeChartsError(error);
        setSaveError({ text: `${described.title}: ${described.detail}`, issues: [] });
      }
    } finally {
      setSaving(false);
    }
  };

  const cacheKey = `draft-${session.id ?? 'novo'}`;

  return (
    <div className="charts-editor" aria-label="Editor de dashboard">
      <div className="charts-toolbar charts-editor__toolbar">
        <h1 className="charts-toolbar__title">
          <span className="charts-badge charts-badge--draft">{ORIGIN_LABEL[session.origin]}</span>
          {draft.title}
          {dirty && <span className="charts-badge charts-badge--dirty">alterações não guardadas</span>}
        </h1>
        <div className="charts-toolbar__actions">
          <div className="charts-segmented" role="group" aria-label="Modo">
            <button type="button" className={mode === 'edit' ? 'is-active' : ''} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
              <Pencil size={13} /> Editar
            </button>
            <button type="button" className={mode === 'preview' ? 'is-active' : ''} aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
              <Eye size={13} /> Pré-visualizar
            </button>
          </div>
          <button type="button" className="charts-button" onClick={undo} disabled={history.past.length === 0} aria-label="Desfazer" title="Desfazer (Ctrl+Z)">
            <Undo2 size={14} />
          </button>
          <button type="button" className="charts-button" onClick={redo} disabled={history.future.length === 0} aria-label="Refazer" title="Refazer (Ctrl+Shift+Z)">
            <Redo2 size={14} />
          </button>
          {mode === 'edit' && (
            <>
              <button type="button" className="charts-button" onClick={() => addPanel('timeseries')}>
                <BarChart3 size={14} /> <span>Série</span>
              </button>
              <button type="button" className="charts-button" onClick={() => addPanel('stat')}>
                <Gauge size={14} /> <span>Valor atual</span>
              </button>
              <button type="button" className="charts-button" onClick={() => addPanel('gauge')}>
                <Activity size={14} /> <span>Gauge</span>
              </button>
              <button type="button" className="charts-button" onClick={() => addPanel('widget')}>
                <LayoutDashboard size={14} /> <span>Widget</span>
              </button>
              <button
                type="button"
                className="charts-button"
                disabled={clipboard.length === 0}
                title={clipboard.length === 0 ? 'Copie um painel pelo menu do painel para colar aqui' : `Colar painel copiado (${clipboard.length})`}
                onClick={pasteClipboardPanels}
              >
                <Clipboard size={14} /> <span>Colar painel{clipboard.length > 1 ? ` (${clipboard.length})` : ''}</span>
              </button>
            </>
          )}
          <button type="button" className="charts-button" onClick={requestClose}>
            <X size={14} /> <span>Fechar</span>
          </button>
          <button type="button" className="charts-button charts-button--primary" onClick={() => setSaveOpen(true)} disabled={!validation.ok || (!dirty && session.id !== null)}>
            <Save size={14} /> <span>Guardar…</span>
          </button>
        </div>
      </div>

      {message && (
        <p className="charts-notice charts-notice--warn" role="alert">
          <AlertTriangle size={12} /> {message}
        </p>
      )}

      {mode === 'preview' ? (
        <div className="charts-editor__preview">
          {validation.ok ? (
            <>
              <p className="charts-notice charts-notice--muted">Pré-visualização do rascunho com dados reais. Nada foi guardado.</p>
              <DashboardViewer key={JSON.stringify(draft.time) + draft.refresh} dashboard={validation.dashboard} values={values} labels={labels} onChangeVariable={changeVariable} cacheKey={cacheKey} arrange={false} />
            </>
          ) : (
            <p className="charts-notice charts-notice--warn" role="alert">
              <AlertTriangle size={12} /> O rascunho tem {issues.length} problema(s): corrija-os no modo Editar para pré-visualizar com dados.
            </p>
          )}
        </div>
      ) : (
        <div className="charts-editor__body">
          <div className="charts-editor__canvas">
            <ChartEditorCanvas
              dashboard={draft}
              cacheKey={cacheKey}
              selectedId={selectedId}
              values={values}
              invalidIds={invalidIds}
              onSelect={(id) => {
                setSelectedId(id);
                setTab('panel');
              }}
              onPlace={(id, gridPos) => apply({ op: 'move_panel', panelId: id, gridPos })}
              onDuplicate={(id) => apply({ op: 'duplicate_panel', panelId: id })}
              onCopy={(id) => {
                const panel = draft.panels.find((item) => item.id === id);
                if (panel) copyChartPanel(panel);
              }}
              onRemove={(id) => apply({ op: 'remove_panel', panelId: id })}
            />
            <p className="charts-footnote">Arraste pela alça para mover e pelo canto para redimensionar. Com o painel focado: setas movem, Shift+setas redimensionam. Ctrl+Z desfaz.</p>
          </div>
          <aside className="charts-inspector" aria-label="Inspetor">
            <div className="charts-segmented charts-inspector__tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'panel'} className={tab === 'panel' ? 'is-active' : ''} onClick={() => setTab('panel')} disabled={!selected}>
                Painel
              </button>
              <button type="button" role="tab" aria-selected={tab === 'dashboard'} className={tab === 'dashboard' ? 'is-active' : ''} onClick={() => setTab('dashboard')}>
                Dashboard
              </button>
            </div>
            {tab === 'panel' && selected ? (
              <PanelSettings key={selected.id} draft={draft} panel={selected} catalog={catalog.data?.metrics ?? null} apply={apply} applyMany={applyMany} />
            ) : (
              <DashboardSettings draft={draft} visibility={visibility} canShare={canShare} onVisibility={setVisibility} apply={apply} />
            )}
            <div className={`charts-issues ${issues.length ? '' : 'is-ok'}`} role="status" aria-live="polite">
              {issues.length === 0 ? (
                <strong>Definição válida</strong>
              ) : (
                <>
                  <strong>{issues.length} problema(s) impedem guardar</strong>
                  <ul>
                    {described.slice(0, 12).map((item, index) => (
                      <li key={`${issues[index]?.path}-${index}`}>
                        {item.panelId ? (
                          <button type="button" className="charts-link" onClick={() => { setSelectedId(item.panelId); setTab('panel'); }}>{item.text}</button>
                        ) : (
                          item.text
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {saveOpen && (
        <ChartsDialog
          title={session.id ? 'Guardar alterações' : 'Guardar dashboard'}
          onClose={() => setSaveOpen(false)}
          wide
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setSaveOpen(false)}>Voltar ao editor</button>
              <button type="button" className="charts-button charts-button--primary" onClick={() => void save()} disabled={saving || !validation.ok}>
                <Save size={14} /> {saving ? 'Guardando…' : 'Confirmar e guardar'}
              </button>
            </>
          }
        >
          <dl className="charts-save-summary">
            <div><dt>Título</dt><dd>{draft.title}</dd></div>
            <div><dt>Visibilidade</dt><dd>{visibility === 'SHARED' ? 'Partilhado com a operadora' : 'Pessoal (só você)'}</dd></div>
            <div><dt>Painéis</dt><dd>{draft.panels.length}</dd></div>
            <div><dt>Variáveis</dt><dd>{draft.variables.map((variable) => variable.label).join(', ') || '—'}</dd></div>
            <div><dt>Período padrão</dt><dd>{draft.time.from} → {draft.time.to}</dd></div>
            {session.version !== null && <div><dt>Versão</dt><dd>{session.version} → {session.version + 1}</dd></div>}
          </dl>
          <ChartLayoutMiniature panels={draft.panels} highlight={selectedId} />
          <p className="charts-dialog__hint">Pré-visualização do layout. Use «Pré-visualizar» no editor para ver os dados reais antes de confirmar.</p>
          {saveError && (
            <div className="charts-issues" role="alert">
              <strong>{saveError.text}</strong>
              {saveError.issues.length > 0 && (
                <ul>
                  {saveError.issues.map((issue, index) => (
                    <li key={`${issue.path}-${index}`}><code>{issue.path}</code> {issue.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </ChartsDialog>
      )}

      {conflict && (
        <ChartsDialog
          title="Outra sessão alterou este dashboard"
          onClose={() => setConflict(null)}
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setConflict(null)}>Continuar editando</button>
              <button type="button" className="charts-button" onClick={() => session.id && onReload(session.id)}>Recarregar a versão atual</button>
              <button type="button" className="charts-button charts-button--primary" onClick={() => void save(true)} disabled={saving}>Guardar como cópia</button>
            </>
          }
        >
          <p>
            A versão que você editou ({session.version}) já não é a atual{conflict.currentVersion ? ` (versão ${conflict.currentVersion})` : ''}. Nada foi sobrescrito.
            Recarregue para ver a versão atual (suas alterações serão descartadas) ou guarde as suas como um novo dashboard.
          </p>
        </ChartsDialog>
      )}

      {confirmClose && (
        <ChartsDialog
          title="Descartar alterações?"
          onClose={() => setConfirmClose(false)}
          footer={
            <>
              <button type="button" className="charts-button" onClick={() => setConfirmClose(false)}>Continuar editando</button>
              <button type="button" className="charts-button charts-button--danger" onClick={onClose}>Descartar</button>
            </>
          }
        >
          <p>Há alterações que não foram guardadas. Se fechar agora, elas serão perdidas.</p>
        </ChartsDialog>
      )}
    </div>
  );
}
