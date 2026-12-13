'use client';

import type { VsiMcpWebExecution } from '@gmj/shared';
import styles from './mcp.module.css';
import { OUTCOME_VIEW, TOOL_TEXT, formatDuration, formatUtc, type Tone } from './mcp-labels';

const toneClass = (tone: Tone): string => styles[`tone_${tone}`] ?? '';

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null);
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');

/** Resultado INTERPRETADO: so o que o motor devolveu; nada e inferido aqui (ausente = "nao informado"). */
function Interpreted({ execution }: { execution: VsiMcpWebExecution }) {
  const data = asObject(execution.result?.data);
  if (!data) return <p className={styles.muted}>Sem resultado interpretado (a ferramenta não devolveu dados).</p>;
  const diagnosis = asObject(data.diagnosis);
  if (diagnosis) {
    const findings = asArray(diagnosis.findings).map(asObject).filter((f): f is Json => f !== null);
    const dimensions = asObject(diagnosis.dimensions);
    const notVerified = asArray(diagnosis.notVerified).map(text).filter(Boolean);
    return (
      <div className={styles.interpreted}>
        <p>
          Veredito da ponta: <strong>{text(diagnosis.status) || 'não informado'}</strong>
          {execution.result?.status === 'INCONCLUSIVE' ? ' · execução INCONCLUSIVA (dados insuficientes não são falha do serviço)' : ''}
        </p>
        {dimensions ? (
          <ul className={styles.chips} aria-label="Veredito por dimensão">
            {Object.entries(dimensions).map(([name, value]) => (
              <li key={name}>
                {name}: <strong>{text(value) || '—'}</strong>
              </li>
            ))}
          </ul>
        ) : null}
        {findings.length ? (
          <ul className={styles.findings} aria-label="Achados">
            {findings.map((f, i) => (
              <li key={`${text(f.code)}-${i}`}>
                <strong>{text(f.title) || text(f.code)}</strong> <span className={styles.muted}>({text(f.severity)} · fato {text(f.certainty)} · efeito {text(f.impactCertainty)})</span>
                <div>{text(f.explanation)}</div>
                {text(f.caveat) ? <div className={styles.muted}>Ressalva: {text(f.caveat)}</div> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>Nenhum achado registrado.</p>
        )}
        {notVerified.length ? (
          <details>
            <summary>O que esta execução NÃO verificou ({notVerified.length})</summary>
            <ul>
              {notVerified.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    );
  }
  const scalars = Object.entries(data).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v));
  return (
    <div className={styles.interpreted}>
      {scalars.length ? (
        <dl className={styles.kv}>
          {scalars.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{String(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <details>
        <summary>Dados estruturados da ferramenta</summary>
        <pre className={styles.pre}>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </div>
  );
}

export function McpExecutionView({
  execution,
  hostName,
  onCancel,
  cancelling = false,
}: {
  execution: VsiMcpWebExecution;
  hostName?: string | null;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  const running = execution.state !== 'FINISHED';
  const outcome = execution.outcome ? OUTCOME_VIEW[execution.outcome] : null;
  const live = execution.source === 'LIVE';
  const result = execution.result;
  const issues = result?.collectionIssues ?? [];
  const evidence = result?.evidence ?? [];
  return (
    <section className={styles.result} aria-label="Resultado do diagnóstico MCP" data-testid="mcp-result">
      <header className={styles.resultHeader}>
        <span className={`${styles.badge} ${styles.badgeMcp}`}>MCP DEDICADO — novo diagnóstico</span>
        {running ? (
          <span className={`${styles.badge} ${toneClass('info')}`}>{execution.state === 'QUEUED' ? 'Na fila' : 'Em execução'}</span>
        ) : outcome ? (
          <span className={`${styles.badge} ${toneClass(outcome.tone)}`} data-outcome={execution.outcome}>
            {outcome.label}
          </span>
        ) : null}
        {running && onCancel ? (
          <button type="button" className={styles.secondary} onClick={onCancel} disabled={cancelling}>
            {cancelling ? 'Cancelando…' : 'Cancelar execução'}
          </button>
        ) : null}
      </header>

      <dl className={styles.kv}>
        <div><dt>Equipamento</dt><dd>{hostName ? `${hostName} · ` : ''}<code>{execution.hostId}</code></dd></div>
        <div><dt>VSI</dt><dd>{execution.vsiName ?? '— (nível do equipamento)'}</dd></div>
        <div><dt>Ferramenta</dt><dd>{TOOL_TEXT[execution.tool].title} · <code>{execution.tool}</code></dd></div>
        <div><dt>Origem dos dados</dt><dd>{live ? 'Ao vivo (SSH somente leitura)' : 'Persistido (banco; nenhum SSH)'}</dd></div>
        <div><dt>Solicitante</dt><dd>{execution.requester.username} ({execution.requester.role})</dd></div>
        <div><dt>Executor (via MCP dedicado)</dt><dd>{execution.executor.username} — conta de serviço usada pelo MCP dedicado; credencial nunca sai do servidor</dd></div>
        <div><dt>Correlação (auditoria)</dt><dd><code>{execution.correlationId}</code></dd></div>
        <div><dt>Aprovação utilizada</dt><dd>{execution.approvalId ? <code>{execution.approvalId}</code> : live ? '—' : 'não exigida (consulta persistida)'}</dd></div>
        <div><dt>Início</dt><dd>{formatUtc(execution.startedAt)}</dd></div>
        <div><dt>Fim</dt><dd>{formatUtc(execution.completedAt)}</dd></div>
        <div><dt>Duração</dt><dd>{formatDuration(execution.durationMs)}</dd></div>
        <div><dt>Etapa</dt><dd>{execution.stage}</dd></div>
      </dl>

      {execution.message ? <p className={styles.message} role="status">{execution.message}</p> : null}

      <h4>Comandos somente leitura enviados ao equipamento</h4>
      {execution.commandsSent.length ? (
        <ol className={styles.commands} aria-label="Comandos enviados">
          {execution.commandsSent.map((c, i) => (
            <li key={`${c.at}-${i}`}>
              <code>{c.command}</code> <span className={styles.muted}>{formatUtc(c.at)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.muted}>{live ? 'Nenhum comando foi enviado ao equipamento.' : 'Consulta persistida: nenhum SSH, nenhum comando.'}</p>
      )}

      {!running && result ? (
        <>
          <h4>Resultado interpretado</h4>
          <Interpreted execution={execution} />
          {result.errors.length ? (
            <ul className={styles.errors} aria-label="Erros reportados pelo motor">
              {result.errors.map((e, i) => (
                <li key={`${e.code}-${i}`}><code>{e.code}</code> {e.message}</li>
              ))}
            </ul>
          ) : null}
          {result.warnings.length ? (
            <ul className={styles.warnings} aria-label="Avisos">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          ) : null}
          {issues.length ? (
            <details>
              <summary>Problemas de coleta ({issues.length})</summary>
              <ul>
                {issues.map((i, n) => (
                  <li key={n}><code>{i.code}</code> {i.command ? <code>{i.command}</code> : null} {i.detail}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {result.skipped.length ? (
            <details>
              <summary>Operações não executadas ({result.skipped.length})</summary>
              <ul>
                {result.skipped.map((s, n) => (
                  <li key={n}><code>{s.command}</code> — {s.reason}: {s.note}</li>
                ))}
              </ul>
            </details>
          ) : null}
          <h4>Evidências técnicas ({evidence.length})</h4>
          {evidence.length ? (
            <table className={styles.table}>
              <thead>
                <tr><th>Origem</th><th>Comando</th><th>Completa</th><th>SHA-256</th><th>Bytes</th><th>Coletada</th></tr>
              </thead>
              <tbody>
                {evidence.map((e) => (
                  <tr key={e.id}>
                    <td>{e.source === 'LIVE_SSH' ? 'SSH' : 'Banco (SNMP)'}</td>
                    <td>{e.command ? <code>{e.command}</code> : '—'}</td>
                    <td>{e.complete ? 'sim' : 'NÃO'}</td>
                    <td>{e.sha256 ? <code title={e.sha256}>{e.sha256.slice(0, 12)}…</code> : '—'}</td>
                    <td>{e.bytes}</td>
                    <td>{formatUtc(e.collectedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={styles.muted}>Nenhuma evidência foi produzida.</p>
          )}
          <details>
            <summary>Resposta integral da ferramenta (JSON)</summary>
            <pre className={styles.pre}>{JSON.stringify(result, null, 2)}</pre>
          </details>
        </>
      ) : null}
    </section>
  );
}
