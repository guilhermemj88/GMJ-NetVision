'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { VSI_MCP_TOOL_NAMES, type VsiMcpToolName, type VsiMcpWebApproval, type VsiMcpWebExecution, type VsiMcpWebToolInfo } from '@gmj/shared';
import { VsiMcpWebApiError, vsiMcpWebApi } from '@/lib/vsi-mcp-web-api';
import styles from './mcp.module.css';
import { McpExecutionView } from './mcp-execution-view';
import { COVERAGE_STATUS_VIEW, EXECUTOR_REASON, HOST_STATUS_VIEW, OUTCOME_VIEW, TOOL_TEXT, UNAVAILABLE_REASON, formatUtc } from './mcp-labels';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEB_TOOLS = new Set<VsiMcpToolName>(['list_vsi', 'get_vsi_details', 'get_vsi_ac_bindings', 'get_vsi_pseudowires', 'get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi']);

type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER' | undefined;

function errorText(error: unknown): string {
  if (error instanceof VsiMcpWebApiError) {
    const outcome = (OUTCOME_VIEW as Record<string, { label: string }>)[error.code];
    return outcome ? `${outcome.label}: ${error.message}` : error.message;
  }
  return error instanceof Error ? error.message : 'Falha inesperada.';
}

/**
 * Diagnostico VSI pelo MCP DEDICADO. Toda a autorizacao e decidida no backend (perfil, F1A, aprovacao, conta de servico):
 * a interface so apresenta o que o backend informa e NUNCA seleciona o diagnostico legado como alternativa.
 */
export function McpDiagnosticPanel({
  hostId,
  hostName,
  vsiName,
  role,
}: {
  hostId: string;
  hostName: string;
  vsiName: string | null;
  role: Role;
}) {
  const human = role === 'ADMIN' || role === 'OPERATOR';
  const status = useQuery({ queryKey: ['vsi-mcp-web-status'], queryFn: ({ signal }) => vsiMcpWebApi.status(signal), enabled: human, staleTime: 15_000, retry: false });
  const host = useQuery({ queryKey: ['vsi-mcp-web-host', hostId], queryFn: ({ signal }) => vsiMcpWebApi.host(hostId, signal), enabled: human && Boolean(hostId), staleTime: 15_000, retry: false });

  // Cobertura do inventario (somente leitura): explica POR QUE um equipamento nao esta elegivel. Falha aqui nunca bloqueia nada.
  const coverage = useQuery({ queryKey: ['vsi-mcp-web-coverage'], queryFn: ({ signal }) => vsiMcpWebApi.coverage(signal), enabled: human, staleTime: 30_000, retry: false });
  const coverageRow = coverage.data?.hosts.find((h) => h.hostId === hostId) ?? null;

  const [tool, setTool] = useState<VsiMcpToolName>('diagnose_vsi');
  const [source, setSource] = useState<'PERSISTED' | 'LIVE'>('PERSISTED');
  const [approval, setApproval] = useState<VsiMcpWebApproval | null>(null);
  const [manualApproval, setManualApproval] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const [execution, setExecution] = useState<VsiMcpWebExecution | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const mounted = useRef(true);
  // StrictMode (dev) monta, desmonta e monta de novo: o ref precisa voltar a true no novo ciclo.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A aprovacao e do host/VSI exatos: trocar de equipamento ou VSI descarta janela, resultado e erro.
  useEffect(() => {
    setApproval(null);
    setManualApproval('');
    setExecution(null);
    setError('');
  }, [hostId, vsiName]);

  const cap = host.data ?? null;
  const authorized = cap?.status === 'AUTHORIZED';
  const info: VsiMcpWebToolInfo | undefined = cap?.tools.find((t) => t.name === tool);
  const live = info ? info.mode === 'LIVE_ALWAYS' || source === 'LIVE' : false;
  const executorOk = status.data?.executor.available === true;
  const needsVsi = tool !== 'list_vsi';
  const approvalLeft = approval ? Math.max(0, Math.ceil((Date.parse(approval.expiresAt) - clock) / 1000)) : 0;
  const approvalValid = approval !== null && approvalLeft > 0;
  const approvalId = approvalValid ? approval!.approvalId : UUID.test(manualApproval.trim()) ? manualApproval.trim() : null;
  const running = execution !== null && execution.state !== 'FINISHED';

  useEffect(() => {
    if (!approvalValid) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approvalValid]);

  // Modo ao vivo so existe se o perfil o autoriza; ferramentas so-ao-vivo forcam LIVE.
  useEffect(() => {
    if (!info) return;
    if (info.mode === 'LIVE_ALWAYS') setSource('LIVE');
    else if (!info.liveAvailable) setSource('PERSISTED');
  }, [info]);

  const executionId = execution?.executionId;
  const state = execution?.state;
  useEffect(() => {
    if (!executionId || state === 'FINISHED') return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await vsiMcpWebApi.get(executionId, abort.signal);
        if (!abort.signal.aborted) setExecution(next);
        if (next.state === 'FINISHED') return;
      } catch (e) {
        if (abort.signal.aborted) return;
        setError(errorText(e));
        if (e instanceof VsiMcpWebApiError && e.status === 404) return; // execucao descartada (ex.: API reiniciada)
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 1000);
    };
    timer = setTimeout(() => void poll(), 500);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [executionId, state]);

  const blockers = useMemo(() => {
    const list: string[] = [];
    if (!human) list.push('A execução exige perfil ADMIN ou OPERATOR.');
    if (human && status.isError) list.push('Estado do diagnóstico MCP indisponível.');
    if (human && status.data && !executorOk) list.push(`Execução pelo MCP indisponível: ${status.data.executor.reason ? EXECUTOR_REASON[status.data.executor.reason] : 'motivo não informado'}`);
    if (human && cap && !authorized) list.push(coverageRow && coverageRow.status !== 'ELIGIBLE' ? `${COVERAGE_STATUS_VIEW[coverageRow.status].label}: ${coverageRow.message}` : HOST_STATUS_VIEW[cap.status].detail);
    if (authorized && info && !info.available) list.push(`Ferramenta indisponível neste equipamento: ${info.unavailableReason ? UNAVAILABLE_REASON[info.unavailableReason] : 'motivo não informado'}.`);
    if (authorized && info?.available && live && !info.liveAvailable) list.push('O modo ao vivo não está autorizado no perfil deste equipamento.');
    if (needsVsi && !vsiName) list.push('Selecione uma VSI.');
    if (live && !approvalId) list.push('Operação ao vivo: prepare a aprovação ADMIN (uso único) ou informe o identificador de uma aprovação válida.');
    return list;
  }, [human, status.isError, status.data, executorOk, cap, authorized, coverageRow, info, live, needsVsi, vsiName, approvalId]);
  const canRun = blockers.length === 0 && !busy && !running && Boolean(info);

  async function prepareApproval() {
    setBusy(true);
    setError('');
    try {
      const created = await vsiMcpWebApi.createApproval({ hostId, ...(needsVsi && vsiName ? { vsiName } : {}) });
      if (!mounted.current) return;
      setApproval(created);
      setClock(Date.now());
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function run() {
    if (!canRun || !info) return;
    setBusy(true);
    setError('');
    try {
      const started = await vsiMcpWebApi.start({
        tool: tool as never,
        hostId,
        ...(needsVsi && vsiName ? { vsiName } : {}),
        ...(info.mode === 'LIVE_OPTIONAL' ? { source } : {}),
        ...(live && approvalId ? { approvalId } : {}),
      });
      if (!mounted.current) return;
      setExecution(started);
      // Uso unico: a janela deixa de valer para outra execucao.
      setApproval(null);
      setManualApproval('');
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function cancel() {
    if (!execution) return;
    setCancelling(true);
    try {
      setExecution(await vsiMcpWebApi.cancel(execution.executionId));
    } catch (e) {
      setError(errorText(e));
    } finally {
      if (mounted.current) setCancelling(false);
    }
  }

  return (
    <div className={styles.panel} data-testid="mcp-panel">
      <div className={styles.banner}>
        <span className={`${styles.badge} ${styles.badgeMcp}`}>MCP DEDICADO — novo diagnóstico</span>
        <span className={styles.muted}>
          Executado pelo MCP dedicado (conta de serviço), com aprovação ADMIN de uso único. Somente leitura (comandos <code>display</code>). Sem o MCP dedicado não há execução. O navegador não recebe credencial nem acessa a porta do MCP.
        </span>
      </div>

      {!human ? <p className={styles.hint}>O diagnóstico MCP exige perfil ADMIN ou OPERATOR.</p> : null}

      {human && host.isPending ? <p className={styles.muted}>Consultando autorização do equipamento…</p> : null}
      {human && host.isError ? <p className={styles.error} role="alert">Não foi possível consultar a autorização MCP deste equipamento: {errorText(host.error)}</p> : null}

      {cap ? (
        <section className={styles.card} aria-label="Autorização MCP do equipamento">
          <header>
            <strong>{hostName}</strong>{' '}
            <span className={`${styles.badge} ${styles[`tone_${HOST_STATUS_VIEW[cap.status].tone}`]}`} data-host-status={cap.status}>
              {HOST_STATUS_VIEW[cap.status].label}
            </span>
          </header>
          <p>{HOST_STATUS_VIEW[cap.status].detail}</p>
          {authorized ? (
            <dl className={styles.kv}>
              <div><dt>Família</dt><dd>{cap.family}</dd></div>
              <div><dt>Perfil vigente até</dt><dd>{formatUtc(cap.expiresAt)}</dd></div>
              <div>
                <dt>Operações somente leitura do perfil ({cap.operations.length})</dt>
                <dd>
                  <ul className={styles.chips}>
                    {cap.operations.map((op) => (
                      <li key={op}>{op}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            </dl>
          ) : null}
        </section>
      ) : null}

      {human && coverageRow && coverageRow.status !== 'ELIGIBLE' ? (
        <section className={styles.card} aria-label="Cobertura do equipamento no inventário" data-coverage-status={coverageRow.status} data-coverage-reason={coverageRow.reason}>
          <header>
            <span className={`${styles.badge} ${styles[`tone_${COVERAGE_STATUS_VIEW[coverageRow.status].tone}`]}`}>{COVERAGE_STATUS_VIEW[coverageRow.status].label}</span>{' '}
            <span className={styles.muted}>{[coverageRow.family, coverageRow.release, coverageRow.model].filter(Boolean).join(' · ') || 'plataforma não identificada'}</span>
          </header>
          <p>{coverageRow.message}</p>
        </section>
      ) : null}

      {human && coverage.data ? (
        <details className={styles.card} data-testid="mcp-coverage">
          <summary>
            Cobertura do diagnóstico MCP no inventário — {coverage.data.byStatus.ELIGIBLE} elegível(is) de {coverage.data.total} equipamentos ({coverage.data.sshConfigured} com SSH)
          </summary>
          <table>
            <thead>
              <tr><th>Equipamento</th><th>Plataforma</th><th>Situação</th><th>Motivo</th></tr>
            </thead>
            <tbody>
              {coverage.data.hosts.map((h) => (
                <tr key={h.hostId} data-coverage-host={h.hostId} data-coverage-status={h.status}>
                  <td>{h.name}</td>
                  <td>{[h.vendor, h.model ?? h.family, h.release].filter(Boolean).join(' · ') || '—'}</td>
                  <td><span className={`${styles.badge} ${styles[`tone_${COVERAGE_STATUS_VIEW[h.status].tone}`]}`}>{COVERAGE_STATUS_VIEW[h.status].label}</span></td>
                  <td>{h.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}

      {human && status.data && !executorOk ? (
        <p className={styles.error} role="alert">
          Execução pelo MCP indisponível: {status.data.executor.reason ? EXECUTOR_REASON[status.data.executor.reason] : 'motivo não informado'} Nenhuma execução será iniciada.
        </p>
      ) : null}

      {cap ? (
        <fieldset className={styles.tools} aria-label="Ferramentas disponíveis neste equipamento" disabled={running}>
          <legend>Ferramenta MCP ({VSI_MCP_TOOL_NAMES.length} publicadas)</legend>
          {VSI_MCP_TOOL_NAMES.map((name) => {
            const t = cap.tools.find((x) => x.name === name);
            const available = t?.available === true && WEB_TOOLS.has(name);
            return (
              <label key={name} className={`${styles.tool} ${tool === name ? styles.toolSelected : ''} ${available ? '' : styles.toolDisabled}`}>
                <input type="radio" name="mcp-tool" value={name} checked={tool === name} disabled={!available} onChange={() => {
                    setTool(name);
                    // Cada ferramenta comeca no modo mais seguro: so-ao-vivo exige SSH; as demais comecam no banco.
                    setSource(t?.mode === 'LIVE_ALWAYS' ? 'LIVE' : 'PERSISTED');
                  }} />
                <span>
                  <strong>{TOOL_TEXT[name].title}</strong> <code>{name}</code>
                  <span className={styles.muted}> — {TOOL_TEXT[name].description}</span>
                  <span className={styles.muted}>
                    {' '}
                    {available
                      ? t!.mode === 'LIVE_ALWAYS'
                        ? '[ao vivo · exige aprovação]'
                        : t!.liveAvailable
                          ? '[banco ou ao vivo]'
                          : '[somente banco: ao vivo fora do perfil]'
                      : `[indisponível: ${t?.unavailableReason ? UNAVAILABLE_REASON[t.unavailableReason] : 'motivo não informado'}]`}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

      {authorized && info?.available && info.mode === 'LIVE_OPTIONAL' ? (
        <fieldset className={styles.row} aria-label="Origem dos dados" disabled={running}>
          <legend>Origem dos dados</legend>
          <label><input type="radio" name="mcp-source" checked={source === 'PERSISTED'} onChange={() => setSource('PERSISTED')} /> Persistido (banco, sem SSH)</label>
          <label><input type="radio" name="mcp-source" checked={source === 'LIVE'} disabled={!info.liveAvailable} onChange={() => setSource('LIVE')} /> Ao vivo (SSH somente leitura)</label>
        </fieldset>
      ) : null}

      {authorized && live ? (
        <section className={styles.card} aria-label="Aprovação ADMIN">
          <strong>Aprovação ADMIN (uso único, específica para esta operação)</strong>
          {role === 'ADMIN' ? (
            <div className={styles.row}>
              <button type="button" className={styles.secondary} onClick={() => void prepareApproval()} disabled={busy || running || (needsVsi && !vsiName)}>
                Preparar aprovação
              </button>
              {approvalValid ? (
                <span role="status">
                  Aprovação válida por {approvalLeft}s · <code>{approval!.approvalId}</code> · escopo <code>{approval!.vsiId}</code>
                </span>
              ) : approval ? (
                <span role="status" className={styles.muted}>Aprovação expirada — prepare outra.</span>
              ) : null}
            </div>
          ) : (
            <div className={styles.row}>
              <label>
                Identificador da aprovação emitida por um ADMIN
                <input type="text" value={manualApproval} onChange={(e) => setManualApproval(e.target.value)} placeholder="uuid" disabled={running} />
              </label>
              {manualApproval && !UUID.test(manualApproval.trim()) ? <span className={styles.muted}>Formato inválido.</span> : null}
            </div>
          )}
        </section>
      ) : null}

      {cap ? (
        <div className={styles.row}>
          <button type="button" className={styles.primary} onClick={() => void run()} disabled={!canRun}>
            Executar pelo MCP dedicado
          </button>
          {!canRun && !running && blockers.length ? (
            <ul className={styles.blockers} aria-label="Motivos pelos quais a execução está bloqueada">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      {execution ? <McpExecutionView execution={execution} hostName={hostName} onCancel={() => void cancel()} cancelling={cancelling} /> : null}
    </div>
  );
}
