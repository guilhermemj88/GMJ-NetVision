'use client';

/**
 * Seção DoS/DDoS → consulta SOMENTE LEITURA ao script `ddos_liberar.py` do
 * Juniper (BHE-VTA-MX204-BGP-01).
 *
 * Regras de apresentação:
 *  - a tabela mostra as quatro colunas EXATAMENTE como o script imprimiu;
 *  - nenhuma SITUACAO recebe cor, ícone ou tradução: "normal" não é lido como
 *    "sem ataque" (a semântica é do script, não do NetVision);
 *  - a saída original fica disponível como evidência técnica;
 *  - não há campo de cliente nem ação de liberar: só "Atualizar agora", que
 *    pede a execução de `op ddos_liberar.py` sem argumentos.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  JuniperDdosLiberarBlockedReason,
  JuniperDdosLiberarErrorCode,
  JuniperDdosLiberarStatusDto,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import { getJuniperDdosLiberarStatus, refreshJuniperDdosLiberar } from '@/lib/juniper-ddos-liberar-api';
import { formatDateTime } from '@/lib/mitigation-labels';
import styles from './juniper-ddos-liberar-panel.module.css';

const QUERY_KEY = ['mitigation', 'juniper-liberar'] as const;

const BLOCKED_LABELS: Record<JuniperDdosLiberarBlockedReason, string> = {
  DISABLED: 'Execução desligada na API (DDOS_JUNIPER_LIBERAR_ENABLED).',
  SCRIPT_NOT_REVIEWED:
    'Versão revisada do script não informada: sem o SHA-256 aprovado, a chamada não é executada.',
  TARGET_NOT_CONFIGURED: 'Endereço ou usuário SSH do Juniper não definidos.',
  PRIVATE_KEY_NOT_CONFIGURED: 'Chave SSH dedicada não definida (DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH).',
  HOST_KEY_NOT_PINNED: 'Host key do Juniper não fixada: sem ela a API não conecta.',
  CONFIG_INVALID: 'Configuração DDOS_JUNIPER_LIBERAR_* inválida na API.',
};

const ERROR_LABELS: Record<JuniperDdosLiberarErrorCode, string> = {
  PRIVATE_KEY_UNAVAILABLE: 'Chave SSH dedicada indisponível no servidor',
  AUTH_FAILED: 'Chave SSH recusada (não há fallback para senha)',
  HOST_KEY_MISMATCH: 'Host key do equipamento diferente da fixada',
  SSH_UNAVAILABLE: 'Equipamento indisponível',
  TIMEOUT: 'Tempo esgotado',
  OUTPUT_TOO_LARGE: 'Saída acima do limite',
  SCRIPT_CHECKSUM_UNAVAILABLE: 'Hash do script não conferido — script não executado',
  SCRIPT_CHANGED: 'Script diferente da versão revisada — script não executado',
  COMMAND_ERROR: 'O script/equipamento reportou erro',
  OUTPUT_UNRECOGNIZED: 'Saída em formato não reconhecido',
  INTERNAL_ERROR: 'Falha interna',
};

const STATE_LABELS: Record<JuniperDdosLiberarStatusDto['state'], { text: string; className: string }> = {
  BLOCKED: { text: 'BLOQUEADA', className: styles.badgeBlocked ?? '' },
  NEVER_COLLECTED: { text: 'SEM COLETA', className: styles.badgeNever ?? '' },
  OK: { text: 'COLETADO', className: styles.badgeOk ?? '' },
  FAILED: { text: 'FALHA NA ÚLTIMA COLETA', className: styles.badgeFailed ?? '' },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Falha desconhecida';
}

export function JuniperDdosLiberarPanel() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const status = useQuery({
    queryKey: QUERY_KEY,
    queryFn: getJuniperDdosLiberarStatus,
    retry: false,
    // GET não abre SSH; só acompanha uma coleta em andamento.
    refetchInterval: (query) => (query.state.data?.running ? 2_000 : false),
  });
  const refresh = useMutation({
    // Sem variáveis: nada da tela chega à API além do pedido de atualização.
    mutationFn: () => refreshJuniperDdosLiberar(),
    onSuccess: (data) => queryClient.setQueryData(QUERY_KEY, data),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const data = status.data;
  const viewer = user?.role === 'VIEWER';
  const running = Boolean(data?.running) || refresh.isPending;
  const cooldown = data?.cooldownRemainingSeconds ?? 0;
  const disabledReason = !data
    ? 'Estado indisponível'
    : data.state === 'BLOCKED'
      ? 'Consulta bloqueada'
      : viewer
        ? 'Perfil VIEWER não dispara coleta'
        : running
          ? 'Coleta em andamento'
          : cooldown > 0
            ? `Aguarde ${cooldown} s`
            : null;

  const success = data?.lastSuccess ?? null;
  const failure = data?.state === 'FAILED' ? (data.lastFailure ?? null) : null;
  const badge = data ? STATE_LABELS[data.state] : null;

  return (
    <section className={styles.panel} aria-label="Juniper ddos_liberar (somente leitura)">
      <div className={styles.header}>
        <div className={styles.title}>
          <h3>JUNIPER · SCRIPT ddos_liberar.py</h3>
          <small>
            {data?.device.label ?? 'BHE-VTA-MX204-BGP-01'} · consulta somente leitura ·{' '}
            <code>{data?.command ?? 'op ddos_liberar.py'}</code> (sem argumentos)
          </small>
        </div>
        <div>
          {badge ? (
            <span className={`${styles.badge} ${badge.className}`} data-testid="juniper-liberar-state">
              {badge.text}
            </span>
          ) : null}{' '}
          <button
            type="button"
            onClick={() => refresh.mutate()}
            disabled={disabledReason !== null}
            title={disabledReason ?? 'Executa op ddos_liberar.py (somente leitura)'}
          >
            {running ? 'Atualizando…' : 'Atualizar agora'}
          </button>
        </div>
      </div>

      {status.isError ? (
        <div className={`${styles.notice} ${styles.error}`} role="alert">
          Estado da consulta indisponível: {errorText(status.error)}
        </div>
      ) : null}
      {status.isLoading ? <span role="status">Carregando…</span> : null}

      {data ? (
        <div className={styles.meta}>
          <span>
            Última coleta: <strong>{formatDateTime(success?.finishedAt ?? null)}</strong>
          </span>
          <span>Última tentativa: {formatDateTime(data.lastAttemptAt)}</span>
          {success ? <span>Solicitada por: {success.requestedBy ?? '—'}</span> : null}
          <span>
            Script revisado (SHA-256):{' '}
            <code title={data.reviewedScriptSha256 ?? undefined}>
              {data.reviewedScriptSha256 ? `${data.reviewedScriptSha256.slice(0, 12)}…` : 'não revisado'}
            </code>
          </span>
          <span>
            SSH:{' '}
            {data.device.host ? `${data.device.username ?? '—'}@${data.device.host}:${data.device.port}` : 'não definido'} ·
            autenticação por chave dedicada · host key {data.hostKeyPinned ? 'fixada' : 'não fixada'}
          </span>
        </div>
      ) : null}

      {data?.state === 'BLOCKED' ? (
        <div className={styles.notice} role="status">
          Consulta bloqueada — nenhuma chamada ao equipamento é feita:
          <ul>
            {data.blockedReasons.map((reason) => (
              <li key={reason}>{BLOCKED_LABELS[reason]}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {refresh.isError ? (
        <div className={`${styles.notice} ${styles.error}`} role="alert">
          Atualização recusada: {errorText(refresh.error)}
        </div>
      ) : null}

      {failure ? (
        <div className={`${styles.notice} ${styles.error}`} role="alert">
          <strong>{ERROR_LABELS[failure.code]}</strong> · {formatDateTime(failure.at)}
          <div>{failure.message}</div>
          {failure.rawOutput ? (
            <details className={styles.details}>
              <summary>Saída recebida (evidência)</summary>
              <pre className={styles.raw}>{failure.rawOutput}</pre>
            </details>
          ) : null}
          {success ? (
            <div className={styles.hint}>
              A tabela abaixo é da última coleta bem-sucedida ({formatDateTime(success.finishedAt)}).
            </div>
          ) : null}
        </div>
      ) : null}

      {success ? (
        <>
          <p className={styles.hint}>
            Valores exibidos exatamente como o script os imprime. O NetVision não interpreta MODO nem
            SITUAÇÃO — por exemplo, “normal” não é tratado como ausência de ataque.
          </p>
          {success.parse.rows.length === 0 ? (
            <div className={styles.notice} role="status">
              O script não listou nenhum cliente.
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-label="Clientes do ddos_liberar">
                <thead>
                  <tr>
                    <th scope="col">CLIENTE</th>
                    <th scope="col">INTERFACE</th>
                    <th scope="col">MODO</th>
                    <th scope="col">SITUAÇÃO</th>
                  </tr>
                </thead>
                <tbody>
                  {success.parse.rows.map((row, index) => (
                    <tr key={`${row.cliente}-${row.interface}-${index}`}>
                      <td className={styles.literal}>{row.cliente}</td>
                      <td className={styles.literal}>{row.interface}</td>
                      <td className={styles.literal}>{row.modo}</td>
                      <td className={styles.literal}>{row.situacao}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {success.parse.unparsedLines.length > 0 ? (
            <div className={styles.notice} role="status">
              {success.parse.unparsedLines.length} linha(s) da tabela não tinham as quatro colunas e não
              foram interpretadas — consulte a saída original.
            </div>
          ) : null}
          <details className={styles.details}>
            <summary>Saída original (evidência técnica)</summary>
            <pre className={styles.raw} data-testid="juniper-liberar-raw">
              {success.rawOutput}
            </pre>
            {success.rawOutputTruncated ? (
              <small className={styles.hint}>Saída truncada no limite de exibição.</small>
            ) : null}
            <small className={styles.hint}>
              Comando: <code>{success.command}</code> · SHA-256 do script conferido:{' '}
              <code>{success.scriptSha256 ?? '—'}</code> · duração {success.durationMs} ms
            </small>
          </details>
        </>
      ) : data && data.state !== 'BLOCKED' && !failure ? (
        <div className={styles.notice} role="status">
          Nenhuma coleta desde o último início da API. Use “Atualizar agora”.
        </div>
      ) : null}
    </section>
  );
}
