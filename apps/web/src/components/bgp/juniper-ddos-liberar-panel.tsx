'use client';

/**
 * BGP → MITIGAÇÃO DDoS → "Juniper MX204 — Clientes e Mitigação DDoS".
 *
 * Duas fontes, exibidas SEPARADAMENTE:
 *  - Tráfego (SNMP): leitura do que o poller SNMP existente já gravou. O painel
 *    não cria polling; só relê o banco. O tráfego só é associado quando a
 *    interface do script corresponde a exatamente uma interface SNMP do MX204;
 *  - Situação (SSH): `op ddos_liberar.py` sem argumentos, só pelo botão
 *    "Atualizar situação" (hash do script e host key conferidos na API).
 *
 * Regras de apresentação:
 *  - MODO (configurado) e SITUAÇÃO (reportada) aparecem como o script imprimiu;
 *    "normal" não é traduzido como "sem ataque";
 *  - não há campo de cliente nem ação de ativar, liberar ou retirar mitigação;
 *  - a saída original do script fica disponível como evidência técnica.
 */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  JuniperDdosLiberarBlockedReason,
  JuniperDdosLiberarChangeDto,
  JuniperDdosLiberarErrorCode,
  JuniperDdosLiberarInterfaceMatch,
  JuniperDdosLiberarSnmpSourceState,
  JuniperDdosLiberarStatusDto,
  JuniperDdosLiberarTrafficRowDto,
  NetworkInterface,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import {
  formatMbpsGbps,
  formatSeconds,
  getJuniperDdosLiberarStatus,
  getJuniperDdosLiberarTraffic,
  refreshJuniperDdosLiberar,
} from '@/lib/juniper-ddos-liberar-api';
import { formatDateTime } from '@/lib/mitigation-labels';
import { MetricCharts } from '../metric-charts';
import { JuniperDdosMonitorSection } from './juniper-ddos-monitor-section';
import styles from './juniper-ddos-liberar-panel.module.css';

const STATUS_KEY = ['mitigation', 'juniper-liberar'] as const;
const TRAFFIC_KEY = ['mitigation', 'juniper-liberar', 'traffic'] as const;
/** Releitura do BANCO (o poller SNMP existente é quem coleta). */
const TRAFFIC_REFRESH_MS = 30_000;
/** Literal impresso pelo script para cliente desviado. */
const SITUACAO_DESVIADO = 'DESVIADO (mitigacao)';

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
  OUTPUT_INCOMPLETE: 'Saída cortada',
  INTERNAL_ERROR: 'Falha interna',
};

const STATE_LABELS: Record<JuniperDdosLiberarStatusDto['state'], { text: string; className: string }> = {
  BLOCKED: { text: 'BLOQUEADA', className: styles.badgeBlocked ?? '' },
  NEVER_COLLECTED: { text: 'SEM CONSULTA', className: styles.badgeNever ?? '' },
  OK: { text: 'CONSULTADA', className: styles.badgeOk ?? '' },
  FAILED: { text: 'FALHA NA ÚLTIMA CONSULTA', className: styles.badgeFailed ?? '' },
};

const SNMP_SOURCE_LABELS: Record<JuniperDdosLiberarSnmpSourceState, string> = {
  OK: 'MX204 conferido no inventário',
  NOT_CONFIGURED: 'MX204 do inventário não definido (DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID)',
  DEVICE_NOT_FOUND: 'MX204 não encontrado no inventário',
  DEVICE_NOT_JUNIPER: 'O host configurado no inventário não é Juniper',
  DEVICE_IDENTITY_UNCONFIRMED: 'O IP do host no inventário não confere com o endereço SSH — tráfego não associado',
  SNMP_DISABLED: 'SNMP desabilitado para o MX204 no inventário',
};

const MATCH_LABELS: Record<Exclude<JuniperDdosLiberarInterfaceMatch, 'MATCHED'>, string> = {
  NOT_FOUND: 'interface não encontrada no SNMP',
  AMBIGUOUS: 'interface ambígua no SNMP',
  NO_INTERFACE: 'sem interface',
  SOURCE_UNAVAILABLE: 'SNMP indisponível',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Falha desconhecida';
}

interface PanelRow {
  cliente: string;
  interface: string;
  modo: string;
  situacao: string;
  traffic: JuniperDdosLiberarTrafficRowDto | null;
}

function changeText(change: JuniperDdosLiberarChangeDto): string {
  switch (change.kind) {
    case 'SITUACAO':
      return `${change.cliente} (${change.interface}): situação ${change.from} → ${change.to}`;
    case 'MODO':
      return `${change.cliente} (${change.interface}): modo ${change.from} → ${change.to}`;
    case 'ADDED':
      return `${change.cliente} (${change.interface}): passou a ser listado`;
    case 'REMOVED':
      return `${change.cliente} (${change.interface}): deixou de ser listado`;
  }
}

const QUALITY_LABELS = {
  FRESH: 'recente',
  STALE: 'desatualizada',
  NO_SAMPLES: 'sem amostra',
} as const;

/** ÚLTIMA COLETA: horário da última amostra, idade, estado e intervalo observado da interface. */
function SampleCell({ row }: { row: PanelRow }) {
  const traffic = row.traffic;
  if (!traffic || traffic.match !== 'MATCHED') return <span className={styles.muted}>—</span>;
  const interval = traffic.observedInterval;
  const intervalText = interval
    ? interval.minSeconds === interval.maxSeconds
      ? `intervalo ${formatSeconds(interval.medianSeconds)}`
      : `intervalo ~${formatSeconds(interval.medianSeconds)} (${formatSeconds(interval.minSeconds)}–${formatSeconds(interval.maxSeconds)})`
    : 'intervalo desconhecido';
  const qualityClass =
    traffic.quality === 'FRESH' ? styles.qualityFresh : traffic.quality === 'STALE' ? styles.qualityStale : styles.qualityAbsent;
  return (
    <div className={styles.sampleCell}>
      <span>
        {traffic.sampleAt ? formatDateTime(traffic.sampleAt) : 'nenhuma amostra válida'}{' '}
        <span className={`${styles.quality} ${qualityClass}`} data-quality={traffic.quality}>
          {traffic.quality === 'NOT_ASSOCIATED' ? '—' : QUALITY_LABELS[traffic.quality]}
        </span>
      </span>
      <small className={styles.muted}>
        {traffic.sampleAgeSeconds !== null ? `há ${formatSeconds(traffic.sampleAgeSeconds)} · ` : ''}
        {intervalText}
      </small>
    </div>
  );
}

function TrafficCell({ row, direction }: { row: PanelRow; direction: 'rx' | 'tx' }) {
  const traffic = row.traffic;
  if (!traffic) return <span className={styles.muted}>—</span>;
  if (traffic.match !== 'MATCHED') return <span className={styles.muted}>{MATCH_LABELS[traffic.match]}</span>;
  if (traffic.quality === 'NO_SAMPLES') return <span className={styles.muted}>sem amostra SNMP</span>;
  // STALE: o valor continua visível, esmaecido e rotulado.
  const value = direction === 'rx' ? traffic.rxBps : traffic.txBps;
  return (
    <span className={traffic.quality === 'STALE' ? styles.stale : undefined}>
      {formatMbpsGbps(value)}
      {traffic.quality === 'STALE' ? <small className={styles.staleTag}> desatualizado</small> : null}
    </span>
  );
}

export function JuniperDdosLiberarPanel() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [chartKey, setChartKey] = useState<string | null>(null);

  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: getJuniperDdosLiberarStatus,
    retry: false,
    // GET não abre SSH: acompanha a consulta em andamento e mostra as coletas do monitor.
    refetchInterval: (query) => (query.state.data?.running ? 2_000 : TRAFFIC_REFRESH_MS),
  });
  const traffic = useQuery({
    queryKey: TRAFFIC_KEY,
    queryFn: getJuniperDdosLiberarTraffic,
    retry: false,
    refetchInterval: TRAFFIC_REFRESH_MS,
  });
  const refresh = useMutation({
    // Sem variáveis: nada da tela chega à API além do pedido de atualização.
    mutationFn: () => refreshJuniperDdosLiberar(),
    onSuccess: (data) => queryClient.setQueryData(STATUS_KEY, data),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY, exact: true });
      void queryClient.invalidateQueries({ queryKey: TRAFFIC_KEY });
    },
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
        ? 'Perfil VIEWER não dispara consulta'
        : running
          ? 'Consulta em andamento'
          : cooldown > 0
            ? `Aguarde ${cooldown} s`
            : null;

  const success = data?.lastSuccess ?? null;
  const failure = data?.state === 'FAILED' ? (data.lastFailure ?? null) : null;
  const badge = data ? STATE_LABELS[data.state] : null;

  // O tráfego só vale para a MESMA coleta do script exibida na tabela.
  const trafficData = traffic.data;
  const trafficRows =
    success && trafficData && trafficData.basedOnCollectionAt === success.finishedAt ? trafficData.rows : null;
  const rows: PanelRow[] = (success?.parse.rows ?? []).map((row, index) => {
    const candidate = trafficRows?.[index];
    const sameRow = candidate && candidate.cliente === row.cliente && candidate.interface === row.interface;
    return { ...row, traffic: sameRow ? candidate : null };
  });
  const situationChanges = new Map(
    (data?.changes?.items ?? [])
      .filter((item) => item.kind === 'SITUACAO')
      .map((item) => [`${item.cliente}\u0000${item.interface}`, item.from]),
  );
  const latestSample =
    rows
      .map((row) => row.traffic?.sampleAt ?? null)
      .filter((value): value is string => value !== null)
      .sort()
      .at(-1) ?? null;

  const rowKey = (row: PanelRow, index: number) => `${row.cliente}\u0000${row.interface}\u0000${index}`;
  const chartRow = rows.find((row, index) => rowKey(row, index) === chartKey && row.traffic?.snmpInterface) ?? null;
  const chartInterface: NetworkInterface | null = chartRow?.traffic?.snmpInterface ?? null;

  return (
    <section className={styles.panel} aria-label="Juniper MX204 — Clientes e Mitigação DDoS">
      <div className={styles.header}>
        <div className={styles.title}>
          <h3>Juniper MX204 — Clientes e Mitigação DDoS</h3>
          <small>
            {data?.device.label ?? 'BHE-VTA-MX204-BGP-01'} · somente leitura · sem ações de ativar, liberar ou
            retirar mitigação
          </small>
        </div>
      </div>

      <div className={styles.sources}>
        <div className={styles.source} data-testid="juniper-liberar-snmp-source">
          <strong>Tráfego (SNMP)</strong>
          {traffic.isError ? (
            <span className={styles.errorText}>Tráfego indisponível: {errorText(traffic.error)}</span>
          ) : trafficData ? (
            <>
              <span>{SNMP_SOURCE_LABELS[trafficData.source.state]}</span>
              <span>
                {trafficData.source.pollingEnabled
                  ? 'Amostras do poller SNMP existente'
                  : 'Poller SNMP desligado nesta API'}{' '}
                · sem polling próprio do painel
              </span>
              <span>
                Última coleta: <strong>{formatDateTime(latestSample)}</strong> · intervalo observado entre
                amostras:{' '}
                <strong>
                  {trafficData.source.observedIntervalSeconds !== null
                    ? `~${formatSeconds(trafficData.source.observedIntervalSeconds)}`
                    : 'desconhecido'}
                </strong>
              </span>
              <span>
                Amostra mais antiga que {formatSeconds(trafficData.source.staleAfterSeconds)} = desatualizada
              </span>
              <span className={styles.muted}>RX = entra no MX204 pela interface · TX = sai do MX204</span>
            </>
          ) : (
            <span className={styles.muted}>Carregando…</span>
          )}
        </div>

        <div className={styles.source} data-testid="juniper-liberar-ssh-source">
          <div className={styles.sourceHeader}>
            <strong>Situação (SSH)</strong>
            {badge ? (
              <span className={`${styles.badge} ${badge.className}`} data-testid="juniper-liberar-state">
                {badge.text}
              </span>
            ) : null}
            <button
              type="button"
              className={styles.actionButton}
              onClick={() => refresh.mutate()}
              disabled={disabledReason !== null}
              title={disabledReason ?? 'Executa op ddos_liberar.py (somente leitura)'}
            >
              {running ? 'Atualizando…' : 'Atualizar situação'}
            </button>
          </div>
          {status.isError ? (
            <span className={styles.errorText} role="alert">
              Estado da consulta indisponível: {errorText(status.error)}
            </span>
          ) : null}
          {status.isLoading ? <span role="status">Carregando…</span> : null}
          {data ? (
            <>
              <span>
                Última consulta: <strong>{formatDateTime(success?.finishedAt ?? null)}</strong>
                {success ? ` · por ${success.requestedBy ?? '—'}` : ''} · última tentativa{' '}
                {formatDateTime(data.lastAttemptAt)}
              </span>
              <span>
                <code>{data.command}</code> (sem argumentos) ·{' '}
                {data.device.host
                  ? `${data.device.username ?? '—'}@${data.device.host}:${data.device.port}`
                  : 'destino não definido'}{' '}
                · chave dedicada · host key {data.hostKeyPinned ? 'fixada' : 'não fixada'}
              </span>
              <span>
                Script revisado (SHA-256):{' '}
                <code title={data.reviewedScriptSha256 ?? undefined}>
                  {data.reviewedScriptSha256 ? `${data.reviewedScriptSha256.slice(0, 12)}…` : 'não informado'}
                </code>
              </span>
            </>
          ) : null}
        </div>
      </div>

      <JuniperDdosMonitorSection />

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
              A situação abaixo é da última consulta bem-sucedida ({formatDateTime(success.finishedAt)}).
            </div>
          ) : null}
        </div>
      ) : null}

      {data?.changes && data.changes.items.length > 0 ? (
        <div className={styles.notice} role="status" data-testid="juniper-liberar-changes">
          Mudanças desde a consulta de {formatDateTime(data.changes.comparedWith)}:
          <ul>
            {data.changes.items.map((item) => (
              <li key={`${item.kind}-${item.cliente}-${item.interface}`}>{changeText(item)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {success ? (
        <>
          <p className={styles.hint}>
            MODO é o configurado na macro do cliente; SITUAÇÃO é o que o script reportou na consulta. Os
            valores aparecem exatamente como impressos — “normal” não é tratado como ausência de ataque.
          </p>
          {rows.length === 0 ? (
            <div className={styles.notice} role="status">
              O script não listou nenhum cliente.
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-label="Clientes do MX204">
                <thead>
                  <tr>
                    <th scope="col">CLIENTE</th>
                    <th scope="col">INTERFACE</th>
                    <th scope="col">RX</th>
                    <th scope="col">TX</th>
                    <th scope="col">MODO</th>
                    <th scope="col">SITUAÇÃO</th>
                    <th scope="col">ÚLTIMA COLETA</th>
                    <th scope="col">
                      <span className={styles.srOnly}>Histórico</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const key = rowKey(row, index);
                    const previous = situationChanges.get(`${row.cliente}\u0000${row.interface}`);
                    const canChart = Boolean(row.traffic?.snmpInterface);
                    return (
                      <tr key={key} className={chartKey === key ? styles.selected : undefined}>
                        <td className={styles.literal}>{row.cliente}</td>
                        <td className={styles.literal}>{row.interface}</td>
                        <td>
                          <TrafficCell row={row} direction="rx" />
                        </td>
                        <td>
                          <TrafficCell row={row} direction="tx" />
                        </td>
                        <td>
                          <span className={`${styles.literal} ${styles.modo}`}>{row.modo}</span>
                        </td>
                        <td>
                          <span
                            className={`${styles.literal} ${
                              row.situacao === SITUACAO_DESVIADO ? styles.situacaoDesviado : styles.situacao
                            }`}
                          >
                            {row.situacao}
                          </span>
                          {previous !== undefined ? (
                            <small className={styles.changed}> alterada (antes: {previous})</small>
                          ) : null}
                        </td>
                        <td>
                          <SampleCell row={row} />
                        </td>
                        <td>
                          <button
                            type="button"
                            className={styles.linkButton}
                            disabled={!canChart}
                            title={canChart ? 'Histórico de tráfego da interface' : 'Sem interface SNMP associada'}
                            onClick={() => setChartKey(chartKey === key ? null : key)}
                          >
                            {chartKey === key ? 'Fechar gráfico' : 'Gráfico'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {chartRow && chartInterface ? (
            <div className={styles.chart} data-testid="juniper-liberar-chart">
              <div className={styles.hint}>
                Histórico SNMP · {chartRow.cliente} · {chartInterface.name} (ifIndex {chartInterface.ifIndex})
              </div>
              <MetricCharts networkInterface={chartInterface} />
            </div>
          ) : null}
          {!success.parse.complete ? (
            <div className={styles.notice} role="alert">
              A saída chegou incompleta: a lista pode estar cortada. Cliente ausente aqui NÃO significa fora da mitigação.
            </div>
          ) : null}
          {success.parse.unparsedLines.length > 0 ? (
            <div className={styles.notice} role="status">
              {success.parse.unparsedLines.length} linha(s) da tabela não tinham as quatro colunas e não
              foram interpretadas — consulte a saída original.
            </div>
          ) : null}
          <details className={styles.details}>
            <summary>Saída original do script (evidência técnica)</summary>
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
          Nenhuma consulta desde o último início da API. Use “Atualizar situação” para listar os clientes.
        </div>
      ) : null}
    </section>
  );
}
