'use client';

import { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  SnmpCollectionDeviceView,
  SnmpCollectionInterfaceView,
  SnmpCollectionSettingsView,
  SnmpSelectiveLoadEstimate,
} from '@gmj/shared';
import {
  SnmpCollectionApiError,
  assignSnmpCollectionInterfaces,
  getSnmpCollectionSettings,
  listSnmpCollectionDevices,
  listSnmpCollectionInterfaces,
  updateSnmpCollectionDevice,
  updateSnmpCollectionSettings,
  type SnmpCollectionInterfaceQuery,
} from '@/lib/snmp-collection-api';
import {
  cadenceSelectValue,
  formatCadenceSeconds,
  formatSampleAge,
  observedCadenceWarning,
  parseCadenceSelectValue,
  snmpCollectionSourceLabel,
} from '@/lib/snmp-collection-format';
import styles from './snmp-collection-workspace.module.css';

const PAGE_SIZE = 25;

function errorText(error: unknown): string {
  if (error instanceof SnmpCollectionApiError) {
    const issues = Array.isArray(error.extra.issues)
      ? (error.extra.issues as Array<{ path?: string; message?: string }>)
          .slice(0, 6)
          .map((issue) => `${issue.path ?? '?'}: ${issue.message ?? 'inválido'}`)
          .join('\n')
      : '';
    return issues ? `${error.message}\n${issues}` : error.message;
  }
  return error instanceof Error ? error.message : 'erro desconhecido';
}

function loadLabel(load: SnmpSelectiveLoadEstimate): string {
  if (load.interfaces === 0) return 'sem interfaces seletivas';
  return `${load.interfaces} interface(s) em ${load.groups} grupo(s) · ~${load.requestsPerSecond} req/s SNMP`;
}

/**
 * Configuração da coleta SNMP seletiva por interface. Apenas configura (banco via API): não executa SNMP/SSH.
 * Perfis: herança global → equipamento → interface; a coleta em si só roda com a flag do servidor ligada.
 */
export function SnmpCollectionWorkspace() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [deviceFilter, setDeviceFilter] = useState('');
  const [scope, setScope] = useState<NonNullable<SnmpCollectionInterfaceQuery['scope']>>('ALL');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCadence, setBulkCadence] = useState('60');
  const [bulkNote, setBulkNote] = useState('');
  const [globalDraft, setGlobalDraft] = useState<string | null>(null);
  const [deviceDrafts, setDeviceDrafts] = useState<Record<string, { cadence: string; note: string }>>({});
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const settings = useQuery({
    queryKey: ['snmp-collection-settings'],
    queryFn: ({ signal }) => getSnmpCollectionSettings(signal),
    staleTime: 15_000,
    retry: false,
  });
  const devices = useQuery({
    queryKey: ['snmp-collection-devices'],
    queryFn: ({ signal }) => listSnmpCollectionDevices(signal),
    staleTime: 15_000,
    retry: false,
  });
  const query: SnmpCollectionInterfaceQuery = useMemo(
    () => ({
      ...(q.trim() ? { q: q.trim() } : {}),
      ...(deviceFilter ? { deviceId: deviceFilter } : {}),
      ...(scope !== 'ALL' ? { scope } : {}),
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    [q, deviceFilter, scope, page],
  );
  const interfaces = useQuery({
    queryKey: ['snmp-collection-interfaces', query],
    queryFn: ({ signal }) => listSnmpCollectionInterfaces(query, signal),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: false,
  });

  const canManage = settings.data?.permissions.canManage === true;
  const profiles = settings.data?.profiles ?? [60, 120, 180, 300, 600];
  const normalCadence = settings.data?.normalCadenceSeconds ?? 180;
  const unavailable = settings.error instanceof SnmpCollectionApiError && settings.error.status === 503;

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['snmp-collection-settings'] }),
      queryClient.invalidateQueries({ queryKey: ['snmp-collection-devices'] }),
      queryClient.invalidateQueries({ queryKey: ['snmp-collection-interfaces'] }),
    ]);
  };

  const globalMutation = useMutation({
    mutationFn: (cadence: number | null) => updateSnmpCollectionSettings(cadence),
    onSuccess: async (view: SnmpCollectionSettingsView) => {
      setGlobalDraft(null);
      setFeedback({
        kind: 'success',
        text: `Perfil global salvo: ${view.globalOverrideSeconds === null ? `segue a cadência normal (${view.normalCadenceSeconds} s)` : `${view.globalOverrideSeconds} s`}.`,
      });
      await invalidate();
    },
    onError: (error) => setFeedback({ kind: 'error', text: errorText(error) }),
  });

  const deviceMutation = useMutation({
    mutationFn: (input: { deviceId: string; cadence: number | null; note: string | null }) =>
      updateSnmpCollectionDevice(input.deviceId, { cadenceSeconds: input.cadence, note: input.note }),
    onSuccess: async (view: SnmpCollectionDeviceView) => {
      setDeviceDrafts((current) => {
        const next = { ...current };
        delete next[view.deviceId];
        return next;
      });
      setFeedback({
        kind: 'success',
        text: `Equipamento ${view.deviceName}: perfil ${view.deviceCadenceSeconds === null ? `herda ${view.inheritedCadenceSeconds} s (${snmpCollectionSourceLabel(view.inheritedSource)})` : `${view.deviceCadenceSeconds} s`}.`,
      });
      await invalidate();
    },
    onError: (error) => setFeedback({ kind: 'error', text: errorText(error) }),
  });

  const assignMutation = useMutation({
    mutationFn: (items: Array<{ interfaceId: string; cadenceSeconds: number | null; note?: string | null }>) =>
      assignSnmpCollectionInterfaces(items),
    onSuccess: async (result) => {
      setSelected(new Set());
      setBulkNote('');
      setFeedback({
        kind: 'success',
        text: `Lote aplicado: ${result.updated} atualizada(s), ${result.removed} removida(s), ${result.unchanged} sem alteração. ${loadLabel(result.load)}.`,
      });
      await invalidate();
    },
    onError: (error) => setFeedback({ kind: 'error', text: errorText(error) }),
  });

  const busy = globalMutation.isPending || deviceMutation.isPending || assignMutation.isPending;
  const pageItems = interfaces.data?.items ?? [];
  const total = interfaces.data?.total ?? 0;
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  function toggle(interfaceId: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(interfaceId)) next.delete(interfaceId);
      else next.add(interfaceId);
      return next;
    });
  }

  function togglePage(): void {
    setSelected((current) => {
      const next = new Set(current);
      const allSelected = pageItems.length > 0 && pageItems.every((item) => next.has(item.interfaceId));
      for (const item of pageItems) {
        if (allSelected) next.delete(item.interfaceId);
        else next.add(item.interfaceId);
      }
      return next;
    });
  }

  function applyBulk(cadenceSeconds: number | null): void {
    const items = [...selected].map((interfaceId) => ({
      interfaceId,
      cadenceSeconds,
      ...(cadenceSeconds === null ? {} : { note: bulkNote.trim() ? bulkNote.trim() : null }),
    }));
    if (!items.length) return;
    assignMutation.mutate(items);
  }

  function applyRow(item: SnmpCollectionInterfaceView, value: string): void {
    assignMutation.mutate([{ interfaceId: item.interfaceId, cadenceSeconds: parseCadenceSelectValue(value), note: null }]);
  }

  function deviceDraftOf(device: SnmpCollectionDeviceView): { cadence: string; note: string } {
    return (
      deviceDrafts[device.deviceId] ?? {
        cadence: cadenceSelectValue(device.deviceCadenceSeconds),
        note: device.note ?? '',
      }
    );
  }

  if (unavailable) {
    return (
      <section className={styles.workspace}>
        <header className={styles.header}>
          <h1>Coleta seletiva SNMP</h1>
          <p>Perfis de coleta de tráfego por interface (60/120/180/300/600 s) com herança por equipamento e operadora.</p>
        </header>
        <div className={styles.panel}>
          <h2>Indisponível nesta instalação</h2>
          <p className={styles.muted}>
            A configuração da coleta seletiva ainda não está disponível (migration não aplicada ou modo demonstração).
            Nenhuma coleta foi alterada.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.workspace}>
      <header className={styles.header}>
        <h1>Coleta seletiva SNMP</h1>
        <p>
          Configure quais interfaces de tráfego são coletadas com frequência própria (60 s, 120 s, 300 s, 600 s…),
          herdando o perfil do equipamento/instalação. A interface configurada passa a ter dono único do tráfego: o
          POLL normal de {normalCadence} s não grava amostra dela em duplicidade.
        </p>
      </header>

      {feedback ? (
        <div className={styles.panel} role="status">
          <span className={feedback.kind === 'error' ? styles.error : styles.success}>{feedback.text}</span>
          <button type="button" className={styles.buttonSecondary} onClick={() => setFeedback(null)}>
            Fechar aviso
          </button>
        </div>
      ) : null}

      {settings.isError && !unavailable ? (
        <div className={styles.panel}>
          <span className={styles.error}>{errorText(settings.error)}</span>
        </div>
      ) : null}

      {settings.data ? (
        <div className={styles.panel}>
          <div className={styles.row}>
            <h2>Instalação · operadora {settings.data.operator}</h2>
            <span className={`${styles.badge} ${settings.data.enabled ? styles.badgeOn : styles.badgeOff}`}>
              {settings.data.enabled ? 'Coleta seletiva ativa no servidor' : 'Coleta seletiva desligada no servidor (SNMP_POLL_SELECTIVE_ENABLED=false)'}
            </span>
          </div>
          {!settings.data.enabled ? (
            <p className={styles.muted}>
              A configuração pode ser preparada e revisada com segurança. Nenhuma coleta em 60 s será executada até a
              ativação controlada da flag no servidor (publicação aprovada).
            </p>
          ) : null}
          <dl className={styles.summary}>
            <div>
              <dt>Cadência normal do coletor</dt>
              <dd>{formatCadenceSeconds(settings.data.normalCadenceSeconds)}</dd>
            </div>
            <div>
              <dt>Perfil global</dt>
              <dd>
                {settings.data.globalOverrideSeconds === null
                  ? `segue normal (${settings.data.normalCadenceSeconds} s)`
                  : formatCadenceSeconds(settings.data.globalOverrideSeconds)}
              </dd>
            </div>
            <div>
              <dt>Interfaces seletivas</dt>
              <dd>{settings.data.load.interfaces}</dd>
            </div>
            <div>
              <dt>Demanda estimada</dt>
              <dd>{settings.data.load.requestsPerSecond} req/s SNMP</dd>
            </div>
            <div>
              <dt>Limites da instalação</dt>
              <dd>
                {settings.data.limits.maxSelectiveInterfaces} interfaces · {settings.data.limits.maxSelectiveInterfacesPerHost}/equipamento ·{' '}
                {settings.data.limits.maxRequestsPerSecond} req/s
              </dd>
            </div>
          </dl>
          <div className={styles.row}>
            <label className={styles.field}>
              Perfil global (padrão da instalação)
              <select
                value={globalDraft ?? cadenceSelectValue(settings.data.globalOverrideSeconds)}
                disabled={!canManage || busy}
                onChange={(event) => setGlobalDraft(event.target.value)}
              >
                <option value="">Seguir a cadência normal ({settings.data.normalCadenceSeconds} s)</option>
                {profiles.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} s
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={styles.button}
              disabled={!canManage || busy}
              onClick={() => {
                const value = globalDraft ?? cadenceSelectValue(settings.data.globalOverrideSeconds);
                globalMutation.mutate(parseCadenceSelectValue(value));
              }}
            >
              Salvar perfil global
            </button>
            {!canManage ? <span className={styles.muted}>Somente ADMIN altera a coleta seletiva.</span> : null}
          </div>
        </div>
      ) : null}

      <div className={styles.panel}>
        <h2>Equipamentos · herança por equipamento</h2>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Equipamento</th>
                <th>Fabricante / modelo</th>
                <th>Interfaces</th>
                <th>Seletivas</th>
                <th>Perfil do equipamento</th>
                <th>Herdado</th>
                <th>Nota</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(devices.data?.devices ?? []).map((device) => {
                const draft = deviceDraftOf(device);
                return (
                  <tr key={device.deviceId}>
                    <td>
                      <div className={styles.interfaceCell}>
                        <strong>{device.deviceName}</strong>
                        <span className={styles.muted}>{device.hostname}</span>
                      </div>
                    </td>
                    <td>
                      {[device.vendor, device.model].filter(Boolean).join(' ') || '—'}
                    </td>
                    <td>{device.interfaces}</td>
                    <td>{device.selectiveInterfaces}</td>
                    <td>
                      <select
                        aria-label={`Perfil do equipamento ${device.deviceName}`}
                        value={draft.cadence}
                        disabled={!canManage || busy}
                        onChange={(event) =>
                          setDeviceDrafts((current) => ({
                            ...current,
                            [device.deviceId]: { cadence: event.target.value, note: draft.note },
                          }))
                        }
                      >
                        <option value="">Herdar ({formatCadenceSeconds(device.inheritedCadenceSeconds)})</option>
                        {profiles.map((seconds) => (
                          <option key={seconds} value={seconds}>
                            {seconds} s
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className={`${styles.badge} ${device.inheritedSource === 'DEFAULT' ? '' : styles.badgeInherited}`}>
                        {formatCadenceSeconds(device.inheritedCadenceSeconds)} · {snmpCollectionSourceLabel(device.inheritedSource)}
                      </span>
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Nota do equipamento ${device.deviceName}`}
                        value={draft.note}
                        maxLength={200}
                        disabled={!canManage || busy}
                        onChange={(event) =>
                          setDeviceDrafts((current) => ({
                            ...current,
                            [device.deviceId]: { cadence: draft.cadence, note: event.target.value },
                          }))
                        }
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className={styles.button}
                        disabled={!canManage || busy}
                        onClick={() =>
                          deviceMutation.mutate({
                            deviceId: device.deviceId,
                            cadence: parseCadenceSelectValue(draft.cadence),
                            note: draft.note.trim() ? draft.note.trim() : null,
                          })
                        }
                      >
                        Salvar
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {devices.isError ? <span className={styles.error}>{errorText(devices.error)}</span> : null}
      </div>

      <div className={styles.panel}>
        <h2>Interfaces · perfil individual, lote e retorno ao padrão</h2>
        <div className={styles.row}>
          <label className={`${styles.field} ${styles.grow}`}>
            Pesquisar (equipamento, hostname, interface, alias, descrição, fabricante, modelo)
            <input
              type="search"
              value={q}
              placeholder="ex.: TUDDO, Eth-Trunk, 100GE, IX-BR"
              onChange={(event) => {
                setQ(event.target.value);
                setPage(0);
              }}
            />
          </label>
          <label className={styles.field}>
            Equipamento
            <select
              value={deviceFilter}
              onChange={(event) => {
                setDeviceFilter(event.target.value);
                setPage(0);
              }}
            >
              <option value="">Todos</option>
              {(devices.data?.devices ?? []).map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.deviceName}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Escopo
            <select
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as NonNullable<SnmpCollectionInterfaceQuery['scope']>);
                setPage(0);
              }}
            >
              <option value="ALL">Todas</option>
              <option value="SELECTIVE">Somente seletivas</option>
              <option value="INTERFACE">Override da interface</option>
              <option value="DEVICE">Herdadas do equipamento</option>
              <option value="GLOBAL">Herdadas do global</option>
              <option value="DEFAULT">Padrão (normal)</option>
            </select>
          </label>
        </div>

        <div className={styles.row}>
          <label className={styles.field}>
            Perfil para o lote ({selected.size} selecionada{selected.size === 1 ? '' : 's'})
            <select value={bulkCadence} disabled={!canManage || busy} onChange={(event) => setBulkCadence(event.target.value)}>
              {profiles.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} s
                </option>
              ))}
            </select>
          </label>
          <label className={`${styles.field} ${styles.grow}`}>
            Nota do lote (opcional)
            <input
              type="text"
              value={bulkNote}
              maxLength={200}
              disabled={!canManage || busy}
              placeholder="ex.: piloto uplinks 60 s"
              onChange={(event) => setBulkNote(event.target.value)}
            />
          </label>
          <button
            type="button"
            className={styles.button}
            disabled={!canManage || busy || selected.size === 0}
            onClick={() => applyBulk(parseCadenceSelectValue(bulkCadence))}
          >
            Aplicar perfil ao lote
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonSecondary}`}
            disabled={!canManage || busy || selected.size === 0}
            onClick={() => applyBulk(null)}
          >
            Voltar ao padrão (remover override)
          </button>
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    aria-label="Selecionar página"
                    checked={pageItems.length > 0 && pageItems.every((item) => selected.has(item.interfaceId))}
                    onChange={togglePage}
                  />
                </th>
                <th>Equipamento</th>
                <th>Interface</th>
                <th>Alias / descrição</th>
                <th>Status</th>
                <th>Perfil efetivo</th>
                <th>Origem</th>
                <th>Observado</th>
                <th>Última amostra</th>
                <th>Perfil individual</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => {
                const warning = observedCadenceWarning(item.effectiveCadenceSeconds, item.observedCadenceSeconds);
                return (
                  <tr key={item.interfaceId}>
                    <td>
                      <input
                        type="checkbox"
                        className={styles.checkbox}
                        aria-label={`Selecionar ${item.deviceName} ${item.interfaceName}`}
                        checked={selected.has(item.interfaceId)}
                        onChange={() => toggle(item.interfaceId)}
                      />
                    </td>
                    <td>{item.deviceName}</td>
                    <td>
                      <div className={styles.interfaceCell}>
                        <strong>{item.interfaceName}</strong>
                        <span className={styles.muted}>
                          ifIndex {item.ifIndex} · {item.family} · {item.speedBps ? `${Math.round(item.speedBps / 1e9)} Gbps` : 'velocidade n/d'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className={styles.interfaceCell}>
                        <span>{item.alias || '—'}</span>
                        <span className={styles.muted}>{item.description}</span>
                      </div>
                    </td>
                    <td>
                      <span className={styles.badge}>{item.operStatus}</span>
                    </td>
                    <td>
                      <span className={`${styles.badge} ${item.selective ? styles.badgeSelective : ''}`}>
                        {formatCadenceSeconds(item.effectiveCadenceSeconds)}
                        {item.selective ? ' · seletiva' : ' · normal'}
                      </span>
                    </td>
                    <td>
                      <span className={styles.muted}>{snmpCollectionSourceLabel(item.source)}</span>
                    </td>
                    <td>
                      <div className={styles.interfaceCell}>
                        <span>{formatCadenceSeconds(item.observedCadenceSeconds)}</span>
                        {warning ? <span className={styles.error}>{warning}</span> : null}
                      </div>
                    </td>
                    <td>
                      <div className={styles.interfaceCell}>
                        <span>{formatSampleAge(item.lastSampleAt)}</span>
                        {item.lastSampleAt ? <span className={styles.muted}>{item.lastSampleAt.replace('T', ' ').slice(0, 19)}</span> : null}
                      </div>
                    </td>
                    <td>
                      <select
                        aria-label={`Perfil individual de ${item.deviceName} ${item.interfaceName}`}
                        value={cadenceSelectValue(item.interfaceCadenceSeconds)}
                        disabled={!canManage || busy}
                        onChange={(event) => applyRow(item, event.target.value)}
                      >
                        <option value="">
                          Herdar ({formatCadenceSeconds(item.deviceCadenceSeconds ?? item.globalCadenceSeconds ?? normalCadence)})
                        </option>
                        {profiles.map((seconds) => (
                          <option key={seconds} value={seconds}>
                            {seconds} s
                          </option>
                        ))}
                      </select>
                      {item.note ? <span className={styles.muted}>{item.note}</span> : null}
                    </td>
                  </tr>
                );
              })}
              {!interfaces.isPending && pageItems.length === 0 ? (
                <tr>
                  <td colSpan={10} className={styles.muted}>
                    Nenhuma interface encontrada para os filtros atuais.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {interfaces.isError ? <span className={styles.error}>{errorText(interfaces.error)}</span> : null}
        <div className={styles.pager}>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonSecondary}`}
            disabled={page <= 0 || interfaces.isFetching}
            onClick={() => setPage((current) => Math.max(0, current - 1))}
          >
            Anterior
          </button>
          <span className={styles.muted}>
            Página {page + 1} de {lastPage + 1} · {total} interface(s)
          </span>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonSecondary}`}
            disabled={page >= lastPage || interfaces.isFetching}
            onClick={() => setPage((current) => Math.min(lastPage, current + 1))}
          >
            Próxima
          </button>
          {interfaces.isFetching ? <span className={styles.muted}>Atualizando…</span> : null}
        </div>
      </div>
    </section>
  );
}
