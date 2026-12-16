'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Archive, Check, ChevronDown, ChevronRight, Layers, Pencil, Plus, RefreshCw, X } from 'lucide-react';
import {
  VIRTUAL_INTERFACE_LIMITS,
  type VirtualInterfaceCadenceMode,
  type VirtualInterfaceConversionCandidate,
  type VirtualInterfaceConversionValidation,
  type VirtualInterfaceView,
} from '@gmj/shared';
import {
  applyVirtualInterfaceConversion,
  archiveVirtualInterface,
  backfillVirtualInterface,
  createVirtualInterface,
  describeBackfillSummary,
  describeChartsError,
  describeVirtualInterfaceStatus,
  fetchChartVariables,
  fetchVirtualInterfaceConversionCandidates,
  fetchVirtualInterfaces,
  updateVirtualInterface,
  validateVirtualInterfaceConversion,
} from '@/lib/charts-api';
import { formatChartDuration } from '@/lib/charts-format';
import { ChartsDialog } from './charts-dialog';
import { SearchableSelect, useDebouncedValue, type SearchableOption } from './chart-search-select';

const STATE_LABEL: Record<string, string> = {
  READY: 'Pronta',
  STALE: 'Desatualizada',
  NO_DATA: 'Sem dados',
  DEGRADED: 'Degradada',
  BACKFILLING: 'Backfill em curso',
  DISABLED: 'Desativada',
  BROKEN_MEMBERS: 'Membros ausentes',
  PENDING: 'Aguardando coleta',
};

const STATE_CLASS: Record<string, string> = {
  READY: 'is-ready',
  STALE: 'is-warn',
  NO_DATA: 'is-warn',
  DEGRADED: 'is-warn',
  BACKFILLING: 'is-warn',
  PENDING: 'is-warn',
  DISABLED: 'is-bad',
  BROKEN_MEMBERS: 'is-bad',
};

interface SelectedMember {
  interfaceId: string;
  label: string;
}

interface EditorState {
  mode: 'create' | 'edit';
  id: string | null;
  version: number | null;
  name: string;
  description: string;
  members: SelectedMember[];
  cadenceMode: VirtualInterfaceCadenceMode;
  cadenceSeconds: string;
}

function memberLabel(member: { hostname: string; interfaceName: string; alias: string | null; description: string | null }): string {
  return `${member.hostname} · ${member.interfaceName}${member.alias ? ` (${member.alias})` : ''}${member.description ? ` — ${member.description}` : ''}`;
}

function toEditor(view: VirtualInterfaceView): EditorState {
  return {
    mode: 'edit',
    id: view.id,
    version: view.version,
    name: view.name,
    description: view.description ?? '',
    members: view.currentRevision.members.map((member) => ({ interfaceId: member.interfaceId, label: memberLabel(member) })),
    cadenceMode: view.cadenceMode,
    cadenceSeconds: String(view.cadenceSeconds),
  };
}

function emptyEditor(): EditorState {
  return {
    mode: 'create',
    id: null,
    version: null,
    name: '',
    description: '',
    members: [],
    cadenceMode: 'AUTO',
    cadenceSeconds: '60',
  };
}

export interface VirtualInterfacesManagerProps {
  canManage: boolean;
  onClose: () => void;
  /** Chamado depois de criar/editar/arquivar/converter para atualizar o restante do módulo GRÁFICOS. */
  onChanged?: () => void;
}

export function VirtualInterfacesManager({ canManage, onClose, onChanged }: VirtualInterfacesManagerProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [memberSearch, setMemberSearch] = useState('');
  const debouncedMemberSearch = useDebouncedValue(memberSearch, 300);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [backfillDays, setBackfillDays] = useState('7');
  const [validations, setValidations] = useState<Record<string, VirtualInterfaceConversionValidation>>({});
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [conversionMessage, setConversionMessage] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['charts', 'virtual-interfaces', debouncedSearch, includeArchived],
    queryFn: ({ signal }) => fetchVirtualInterfaces({ ...(debouncedSearch ? { q: debouncedSearch } : {}), includeArchived, limit: 200 }, signal),
    retry: false,
    staleTime: 15_000,
  });
  const interfaces = list.data?.interfaces ?? [];
  const unavailability = list.error ? describeChartsError(list.error) : null;

  const memberOptionsQuery = useQuery({
    queryKey: ['charts', 'variables', 'interfaces', 'virtual-members', debouncedMemberSearch],
    enabled: editor !== null,
    queryFn: ({ signal }) => fetchChartVariables('interfaces', { ...(debouncedMemberSearch ? { q: debouncedMemberSearch } : {}), limit: 50 }, signal),
    staleTime: 30_000,
    retry: false,
  });
  const memberOptions: SearchableOption[] = useMemo(
    () =>
      (memberOptionsQuery.data?.options ?? []).map((option) => ({
        value: option.value,
        text: String(option.text),
        ...(typeof option.meta?.hostname === 'string' ? { group: option.meta.hostname } : {}),
        ...(typeof option.meta?.description === 'string' && option.meta.description ? { detail: option.meta.description } : {}),
      })),
    [memberOptionsQuery.data],
  );

  const candidates = useQuery({
    queryKey: ['charts', 'virtual-interface-conversion-candidates'],
    enabled: canManage,
    queryFn: ({ signal }) => fetchVirtualInterfaceConversionCandidates(signal),
    retry: false,
    staleTime: 15_000,
  });

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['charts', 'virtual-interfaces'] }),
      queryClient.invalidateQueries({ queryKey: ['charts', 'virtual-interface-conversion-candidates'] }),
      queryClient.invalidateQueries({ queryKey: ['charts', 'variables', 'virtual-interfaces'] }),
      canManage ? queryClient.invalidateQueries({ queryKey: ['charts', 'dashboards'] }) : Promise.resolve(),
    ]);
    onChanged?.();
  };

  const openCreate = () => {
    setError(null);
    setMessage(null);
    setEditor(emptyEditor());
    setMemberSearch('');
  };

  const openEdit = (view: VirtualInterfaceView) => {
    setError(null);
    setMessage(null);
    setEditor(toEditor(view));
    setMemberSearch('');
  };

  const save = async () => {
    if (!editor) return;
    const name = editor.name.trim();
    if (!name) {
      setError('Informe um nome para a interface virtual.');
      return;
    }
    if (editor.members.length === 0) {
      setError('Selecione ao menos uma interface real como membro.');
      return;
    }
    const cadenceSeconds = Number(editor.cadenceSeconds);
    if (editor.cadenceMode === 'MANUAL' && (!Number.isInteger(cadenceSeconds) || cadenceSeconds < VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds || cadenceSeconds > VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds)) {
      setError(`Cadência manual deve ser um inteiro entre ${VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds} e ${VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds} segundos.`);
      return;
    }
    setBusy('save');
    setError(null);
    setMessage(null);
    try {
      const memberInputs = editor.members.map((member) => ({ interfaceId: member.interfaceId }));
      if (editor.mode === 'create') {
        const created = await createVirtualInterface({
          name,
          description: editor.description.trim() || null,
          members: memberInputs,
          cadenceMode: editor.cadenceMode,
          ...(editor.cadenceMode === 'MANUAL' ? { cadenceSeconds } : {}),
        });
        setMessage(`Interface virtual «${created.name}» criada (${created.status.state === 'READY' ? 'pronta' : STATE_LABEL[created.status.state] ?? created.status.state}).`);
        setExpandedId(created.id);
      } else if (editor.id && editor.version !== null) {
        const updated = await updateVirtualInterface(editor.id, {
          version: editor.version,
          name,
          description: editor.description.trim() || null,
          members: memberInputs,
          cadenceMode: editor.cadenceMode,
          ...(editor.cadenceMode === 'MANUAL' ? { cadenceSeconds } : {}),
        });
        setMessage(`Interface virtual «${updated.name}» atualizada (revisão ${updated.currentRevision.version}).`);
        setExpandedId(updated.id);
      }
      setEditor(null);
      await refreshAll();
    } catch (caught) {
      setError(describeChartsError(caught).detail);
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = async (view: VirtualInterfaceView) => {
    setBusy(`toggle:${view.id}`);
    setError(null);
    try {
      await updateVirtualInterface(view.id, { version: view.version, enabled: !view.enabled });
      await refreshAll();
    } catch (caught) {
      setError(describeChartsError(caught).detail);
    } finally {
      setBusy(null);
    }
  };

  const archive = async (view: VirtualInterfaceView) => {
    if (typeof window !== 'undefined' && !window.confirm(`Arquivar a interface virtual «${view.name}»? Ela deixará de ser calculada e aparecerá apenas em arquivadas.`)) return;
    setBusy(`archive:${view.id}`);
    setError(null);
    try {
      await archiveVirtualInterface(view.id, view.version);
      setMessage(`Interface virtual «${view.name}» arquivada.`);
      await refreshAll();
    } catch (caught) {
      setError(describeChartsError(caught).detail);
    } finally {
      setBusy(null);
    }
  };

  const runBackfill = async (view: VirtualInterfaceView) => {
    const days = Number(backfillDays);
    if (!Number.isFinite(days) || days < 1 || days > VIRTUAL_INTERFACE_LIMITS.maxHistoryDays) {
      setError(`Informe de 1 a ${VIRTUAL_INTERFACE_LIMITS.maxHistoryDays} dias para o backfill.`);
      return;
    }
    setBusy(`backfill:${view.id}`);
    setError(null);
    setMessage(null);
    try {
      const result = await backfillVirtualInterface(view.id, { from: new Date(Date.now() - days * 86_400_000).toISOString() });
      setMessage(`Backfill iniciado (${result.job.mode}). O progresso aparece nos detalhes.`);
      await refreshAll();
    } catch (caught) {
      setError(describeChartsError(caught).detail);
    } finally {
      setBusy(null);
    }
  };

  const validateCandidate = async (candidate: VirtualInterfaceConversionCandidate) => {
    setBusy(`validate:${candidate.key}`);
    setError(null);
    setConversionMessage(null);
    try {
      const validation = await validateVirtualInterfaceConversion(candidate.key);
      setValidations((current) => ({ ...current, [candidate.key]: validation }));
      setConfirmKey(null);
    } catch (caught) {
      setError(describeChartsError(caught).detail);
    } finally {
      setBusy(null);
    }
  };

  const applyCandidate = async (candidate: VirtualInterfaceConversionCandidate) => {
    const validation = validations[candidate.key];
    if (!validation?.ok) {
      setError('Valide a equivalência dos valores antes de converter.');
      return;
    }
    setBusy(`apply:${candidate.key}`);
    setError(null);
    try {
      const result = await applyVirtualInterfaceConversion({
        candidateKey: candidate.key,
        confirm: true,
        name: candidate.suggestedName,
        ...(candidate.existingVirtualInterface ? { virtualInterfaceId: candidate.existingVirtualInterface.id } : {}),
      });
      setConversionMessage(
        `Interface virtual «${result.virtualInterface.name}» ${candidate.existingVirtualInterface ? 'reutilizada' : 'criada'} e ${result.updatedDashboards.length} dashboard(s) convertido(s) (${result.updatedDashboards.reduce((total, item) => total + item.panelsConverted, 0)} painel(is)).`,
      );
      setConfirmKey(null);
      await refreshAll();
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : describeChartsError(caught).detail;
      setError(detail);
    } finally {
      setBusy(null);
    }
  };

  return (
    <ChartsDialog title="Interfaces virtuais" wide onClose={onClose}>
      <div className="charts-virtual-manager">
        <div className="charts-virtual-manager__toolbar">
          <input
            type="search"
            aria-label="Pesquisar interfaces virtuais"
            placeholder="Pesquisar por nome, descrição ou membro…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={80}
          />
          <label className="charts-field charts-field--inline">
            <input type="checkbox" aria-label="Mostrar arquivadas" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
            <span>Mostrar arquivadas</span>
          </label>
          <button type="button" className="charts-button" onClick={() => void list.refetch()} disabled={list.isFetching}>
            <RefreshCw size={12} className={list.isFetching ? 'charts-spin' : ''} /> Atualizar
          </button>
          {canManage && (
            <button type="button" className="charts-button charts-button--primary" onClick={openCreate}>
              <Plus size={12} /> Nova interface virtual
            </button>
          )}
        </div>
        <p className="charts-dialog__hint">
          Métricas calculadas a partir das amostras reais já coletadas, sem novas consultas SNMP/SSH e sem alterar o inventário físico. Administradores gerenciam; os demais perfis consultam.
        </p>

        {unavailability && (
          <div className="charts-error" role="alert">
            <AlertTriangle size={14} />
            <div>
              <strong>{unavailability.title}</strong>
              <span>{unavailability.detail}</span>
            </div>
          </div>
        )}
        {error && (
          <p className="charts-notice charts-notice--warn" role="alert">
            <AlertTriangle size={12} /> {error}
          </p>
        )}
        {message && (
          <p className="charts-notice charts-notice--muted" role="status">
            <Check size={12} /> {message}
          </p>
        )}

        {editor && (
          <form
            className="charts-virtual-manager__section"
            aria-label={editor.mode === 'create' ? 'Nova interface virtual' : `Editar interface virtual ${editor.name}`}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <h3>{editor.mode === 'create' ? 'Nova interface virtual' : 'Editar interface virtual'}</h3>
            <div className="charts-virtual-manager__form-row">
              <label className="charts-field">
                <span>Nome</span>
                <input
                  aria-label="Nome da interface virtual"
                  value={editor.name}
                  maxLength={VIRTUAL_INTERFACE_LIMITS.maxNameLength}
                  onChange={(event) => setEditor({ ...editor, name: event.target.value })}
                />
              </label>
              <label className="charts-field">
                <span>Descrição</span>
                <input
                  aria-label="Descrição da interface virtual"
                  value={editor.description}
                  maxLength={VIRTUAL_INTERFACE_LIMITS.maxDescriptionLength}
                  onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                />
              </label>
            </div>
            <div className="charts-virtual-manager__form-row">
              <label className="charts-field">
                <span>Cadência</span>
                <select
                  aria-label="Cadência da interface virtual"
                  value={editor.cadenceMode}
                  onChange={(event) => setEditor({ ...editor, cadenceMode: event.target.value as VirtualInterfaceCadenceMode })}
                >
                  <option value="AUTO">Automática (coleta efetiva dos membros)</option>
                  <option value="MANUAL">Manual (segundos)</option>
                </select>
              </label>
              <label className="charts-field">
                <span>Cadência manual (s)</span>
                <input
                  type="number"
                  aria-label="Cadência manual em segundos"
                  min={VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds}
                  max={VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds}
                  disabled={editor.cadenceMode !== 'MANUAL'}
                  value={editor.cadenceSeconds}
                  onChange={(event) => setEditor({ ...editor, cadenceSeconds: event.target.value })}
                />
              </label>
            </div>
            <div className="charts-field">
              <span>Membros ({editor.members.length}/{VIRTUAL_INTERFACE_LIMITS.maxMembers})</span>
              <SearchableSelect
                key={`member-${editor.members.length}`}
                label="Adicionar interface membro"
                value=""
                options={memberOptions.filter((option) => !editor.members.some((member) => member.interfaceId === option.value))}
                onChange={(interfaceId) => {
                  if (!interfaceId) return;
                  const option = memberOptions.find((item) => item.value === interfaceId);
                  if (!option) return;
                  setEditor({ ...editor, members: [...editor.members, { interfaceId, label: `${option.group ? `${option.group} · ` : ''}${option.text}` }] });
                }}
                onSearch={setMemberSearch}
                loading={memberOptionsQuery.isFetching}
                placeholder="Pesquisar por equipamento, interface, alias ou descrição…"
                emptyText={memberOptionsQuery.isError ? 'Interfaces indisponíveis.' : 'Nenhuma interface encontrada.'}
              />
              <ul className="charts-virtual-manager__members">
                {editor.members.map((member) => (
                  <li key={member.interfaceId}>
                    <span>{member.label}</span>
                    <button
                      type="button"
                      className="charts-icon-button"
                      aria-label={`Remover membro ${member.label}`}
                      onClick={() => setEditor({ ...editor, members: editor.members.filter((item) => item.interfaceId !== member.interfaceId) })}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
              {editor.members.length === 0 && <small className="charts-dialog__hint">Selecione interfaces reais; LAGs e membros físicos não são combinados automaticamente.</small>}
              <small className="charts-dialog__hint">
                Alterar os membros cria uma nova revisão com início agora; o histórico anterior é preservado e não é reescrito.
              </small>
            </div>
            <div className="charts-virtual-manager__actions">
              <button type="submit" className="charts-button charts-button--primary" disabled={busy === 'save'}>
                <Check size={12} /> {busy === 'save' ? 'Salvando…' : 'Salvar'}
              </button>
              <button type="button" className="charts-button" onClick={() => setEditor(null)} disabled={busy === 'save'}>
                Cancelar
              </button>
            </div>
          </form>
        )}

        <div className="charts-virtual-manager__section" aria-label="Lista de interfaces virtuais">
          <h3>Interfaces virtuais ({list.data?.pagination.total ?? interfaces.length})</h3>
          {list.isPending ? (
            <p className="charts-empty">Carregando interfaces virtuais…</p>
          ) : interfaces.length === 0 ? (
            <p className="charts-empty">Nenhuma interface virtual cadastrada nesta operadora.</p>
          ) : (
            <div className="charts-virtual-manager__list">
              {interfaces.map((view) => {
                const expanded = expandedId === view.id;
                const status = view.status;
                const archived = view.archived;
                return (
                  <article key={view.id} className={`charts-virtual-manager__item${expanded ? ' is-selected' : ''}`} data-virtual-interface={view.uid}>
                    <div className="charts-virtual-manager__item-head">
                      <div>
                        <h3>
                          <button
                            type="button"
                            className="charts-button"
                            aria-expanded={expanded}
                            aria-label={`${expanded ? 'Recolher' : 'Detalhes'} ${view.name}`}
                            onClick={() => setExpandedId(expanded ? null : view.id)}
                          >
                            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {view.name}
                          </button>
                        </h3>
                        <span className="charts-virtual-manager__meta">
                          {view.currentRevision.members.length} membro(s) · cadência {formatChartDuration(view.cadenceSeconds)} · {describeVirtualInterfaceStatus(status)}
                        </span>
                      </div>
                      <div className="charts-virtual-manager__actions">
                        <span className={`charts-virtual-manager__badge ${STATE_CLASS[status.state] ?? ''}`}>{STATE_LABEL[status.state] ?? status.state}</span>
                        <span className={`charts-virtual-manager__badge ${status.fresh ? 'is-ready' : 'is-warn'}`}>{status.fresh ? 'Fresca' : 'Sem frescor'}</span>
                        {canManage && !archived && (
                          <>
                            <button type="button" className="charts-button" aria-label={`Editar ${view.name}`} onClick={() => openEdit(view)} disabled={busy !== null}>
                              <Pencil size={11} /> Editar
                            </button>
                            <button type="button" className="charts-button" aria-label={`${view.enabled ? 'Desativar' : 'Ativar'} ${view.name}`} onClick={() => void toggleEnabled(view)} disabled={busy !== null}>
                              {busy === `toggle:${view.id}` ? 'Aguarde…' : view.enabled ? 'Desativar' : 'Ativar'}
                            </button>
                            <button type="button" className="charts-button" aria-label={`Arquivar ${view.name}`} onClick={() => void archive(view)} disabled={busy !== null}>
                              <Archive size={11} /> Arquivar
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {expanded && (
                      <div className="charts-virtual-manager__section">
                        {view.description && <p className="charts-dialog__hint">{view.description}</p>}
                        <p className="charts-virtual-manager__meta">
                          Estado: {STATE_LABEL[status.state] ?? status.state} · frescor: {status.fresh ? 'sim' : 'não'} · idade: {status.ageSeconds === null ? '—' : formatChartDuration(status.ageSeconds)} · última tentativa:{' '}
                          {status.lastAttemptAt ? new Date(status.lastAttemptAt).toLocaleString('pt-BR') : '—'} · última amostra: {status.lastSampleAt ? new Date(status.lastSampleAt).toLocaleString('pt-BR') : '—'}
                        </p>
                        <p className="charts-virtual-manager__meta">
                          Membros: {status.membersPresent ?? '—'} / {status.membersExpected} · alinhados: {status.alignedMembers ?? '—'} · erro: {status.errorCode ?? '—'} · backfill: {describeBackfillSummary(status.backfill)}
                        </p>
                        {status.message && <p className="charts-dialog__hint">{status.message}</p>}
                        <strong>Membros da revisão {view.currentRevision.version}</strong>
                        <ul className="charts-virtual-manager__members">
                          {view.currentRevision.members.map((member) => (
                            <li key={member.interfaceId}>
                              <span>{memberLabel(member)}</span>
                              <small>{member.interfaceId}</small>
                            </li>
                          ))}
                        </ul>
                        {canManage && !archived && (
                          <div className="charts-virtual-manager__actions">
                            <label className="charts-field charts-field--inline">
                              <span>Backfill manual (dias, até {VIRTUAL_INTERFACE_LIMITS.maxHistoryDays})</span>
                              <input
                                type="number"
                                aria-label={`Dias de backfill para ${view.name}`}
                                min={1}
                                max={VIRTUAL_INTERFACE_LIMITS.maxHistoryDays}
                                value={backfillDays}
                                onChange={(event) => setBackfillDays(event.target.value)}
                              />
                            </label>
                            <button type="button" className="charts-button" onClick={() => void runBackfill(view)} disabled={busy !== null}>
                              <RefreshCw size={11} className={busy === `backfill:${view.id}` ? 'charts-spin' : ''} /> Executar backfill
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {canManage && (
          <div className="charts-virtual-manager__section" aria-label="Conversão de agregações existentes">
            <h3>
              <Layers size={12} /> Conversão de agregações existentes
            </h3>
            <p className="charts-dialog__hint">
              Candidatos são sugestões: a equivalência de valores é validada antes de qualquer alteração e a conversão só ocorre com confirmação explícita. Títulos, cores, posições, seções e períodos dos painéis são preservados.
            </p>
            {conversionMessage && (
              <p className="charts-notice charts-notice--muted" role="status">
                <Check size={12} /> {conversionMessage}
              </p>
            )}
            {candidates.isPending ? (
              <p className="charts-empty">Procurando agregações conversíveis…</p>
            ) : candidates.isError ? (
              <p className="charts-notice charts-notice--warn">
                <AlertTriangle size={12} /> {describeChartsError(candidates.error).detail}
              </p>
            ) : (candidates.data?.candidates.length ?? 0) === 0 ? (
              <p className="charts-empty">Nenhuma agregação multi-interface pendente de conversão nos dashboards visíveis.</p>
            ) : (
              <div className="charts-virtual-manager__list">
                {candidates.data!.candidates.map((candidate) => {
                  const validation = validations[candidate.key];
                  return (
                    <article key={candidate.key} className="charts-virtual-manager__item" data-conversion-candidate={candidate.key}>
                      <div className="charts-virtual-manager__item-head">
                        <div>
                          <h3>
                            {candidate.suggestedName}{' '}
                            {candidate.priority === 'PRIORITY' && <span className="charts-virtual-manager__badge is-warn">{candidate.priorityProvider ?? 'PRIORIDADE'}</span>}
                          </h3>
                          <span className="charts-virtual-manager__meta">
                            {candidate.memberIds.length} membro(s) · {candidate.dashboardCount} dashboard(s) · {candidate.panelCount} agregação(ões) ·{' '}
                            {candidate.existingVirtualInterface ? `reutiliza «${candidate.existingVirtualInterface.name}» (${STATE_LABEL[candidate.existingVirtualInterface.status] ?? candidate.existingVirtualInterface.status})` : 'criará uma nova interface virtual'}
                          </span>
                        </div>
                        <div className="charts-virtual-manager__actions">
                          <button type="button" className="charts-button" onClick={() => void validateCandidate(candidate)} disabled={busy !== null}>
                            <Check size={11} /> {busy === `validate:${candidate.key}` ? 'Validando…' : 'Validar equivalência'}
                          </button>
                          <button
                            type="button"
                            className="charts-button"
                            onClick={() => setConfirmKey(candidate.key)}
                            disabled={busy !== null || !validation?.ok || confirmKey === candidate.key}
                            title={validation?.ok ? 'Preparar conversão com confirmação explícita' : 'Valide a equivalência antes de converter'}
                          >
                            Converter…
                          </button>
                        </div>
                      </div>
                      <ul className="charts-virtual-manager__checks">
                        {candidate.panels.slice(0, 6).map((panel) => (
                          <li key={`${panel.dashboardId}-${panel.panelId}-${panel.aggregateRefId}`} className="charts-virtual-manager__meta">
                            {panel.dashboardTitle} · {panel.panelTitle} · {panel.metric === 'virtual_interface.traffic.rx_bps' ? 'RX' : 'TX'}
                          </li>
                        ))}
                        {candidate.panels.length > 6 && <li className="charts-virtual-manager__meta">… e mais {candidate.panels.length - 6} agregação(ões).</li>}
                      </ul>
                      {validation && (
                        <div aria-label={`Validação ${candidate.suggestedName}`}>
                          <p className={`charts-notice ${validation.ok ? 'charts-notice--muted' : 'charts-notice--warn'}`}>
                            {validation.ok ? <Check size={12} /> : <AlertTriangle size={12} />} {validation.message}
                          </p>
                          <ul className="charts-virtual-manager__checks">
                            {validation.checks.map((check) => (
                              <li key={check.refId} className={check.status === 'OK' ? 'is-ok' : 'is-bad'}>
                                {check.refId}: {check.status} · {check.message} ({check.pointsCompared} ponto(s))
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {confirmKey === candidate.key && validation?.ok && (
                        <div className="charts-virtual-manager__actions" role="group" aria-label="Confirmar conversão">
                          <span className="charts-dialog__hint">Confirma a conversão das agregações deste candidato nos dashboards indicados?</span>
                          <button type="button" className="charts-button charts-button--primary" onClick={() => void applyCandidate(candidate)} disabled={busy !== null}>
                            {busy === `apply:${candidate.key}` ? 'Convertendo…' : 'Confirmar conversão'}
                          </button>
                          <button type="button" className="charts-button" onClick={() => setConfirmKey(null)} disabled={busy !== null}>
                            Cancelar
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="charts-virtual-manager__actions" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button type="button" className="charts-button" onClick={onClose}>
          Fechar
        </button>
      </div>
    </ChartsDialog>
  );
}
