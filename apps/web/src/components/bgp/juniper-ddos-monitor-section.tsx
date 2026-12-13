'use client';

/**
 * Monitor automático do Juniper MX204: estado, mitigações ativas, histórico e
 * resultado das notificações Telegram.
 *
 * Só observa: nenhuma ação daqui muda mitigação, rota ou equipamento. As duas
 * chaves (monitor e Telegram) são independentes, exigem ADMIN e confirmação.
 */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  JUNIPER_DDOS_RESENDABLE_STATUSES,
  type JuniperDdosLiberarErrorCode,
  type JuniperDdosMitigationEventDto,
  type JuniperDdosMonitorStatusDto,
  type JuniperDdosNotificationDto,
} from '@gmj/shared';
import { useAuth } from '@/app/providers';
import {
  formatMbpsGbps,
  formatSeconds,
  getJuniperDdosEvents,
  getJuniperDdosMonitor,
  resendJuniperDdosNotification,
  setJuniperDdosControl,
  type JuniperDdosControlPatch,
} from '@/lib/juniper-ddos-liberar-api';
import { formatDateTime } from '@/lib/mitigation-labels';
import styles from './juniper-ddos-liberar-panel.module.css';

const MONITOR_KEY = ['mitigation', 'juniper-liberar', 'monitor'] as const;
const OLDER_PAGE = 50;

const STATE_LABELS: Record<JuniperDdosMonitorStatusDto['state'], string> = {
  DISABLED: 'DESLIGADO',
  BLOCKED: 'CONSULTA BLOQUEADA',
  CONTROL_UNAVAILABLE: 'BANCO INDISPONÍVEL',
  WAITING_BASELINE: 'AGUARDANDO 1ª COLETA',
  OK: 'MONITORANDO',
  COLLECTION_UNAVAILABLE: 'COLETA INDISPONÍVEL',
};

const FAILURE_LABELS: Partial<Record<JuniperDdosLiberarErrorCode, string>> = {
  SSH_UNAVAILABLE: 'equipamento indisponível',
  TIMEOUT: 'tempo esgotado',
  AUTH_FAILED: 'chave SSH recusada',
  HOST_KEY_MISMATCH: 'host key diferente da fixada',
  SCRIPT_CHANGED: 'script diferente da versão revisada',
  SCRIPT_CHECKSUM_UNAVAILABLE: 'hash do script não conferido',
  OUTPUT_UNRECOGNIZED: 'saída inválida',
  OUTPUT_INCOMPLETE: 'saída cortada',
  OUTPUT_TOO_LARGE: 'saída acima do limite',
  COMMAND_ERROR: 'erro do script',
  PRIVATE_KEY_UNAVAILABLE: 'chave dedicada indisponível',
};

const failureText = (code: string | null): string => FAILURE_LABELS[code as JuniperDdosLiberarErrorCode] ?? code ?? 'falha';

const ALERT_LABELS: Record<JuniperDdosMitigationEventDto['alertStatus'], string> = {
  ALARM_OPENED: 'alarme aberto na Central',
  ALARM_ALREADY_OPEN: 'alarme já aberto',
  ALARM_RESOLVED: 'alarme resolvido',
  NO_OPEN_ALARM: 'sem alarme aberto',
  NO_ALARM_ANCHOR: 'sem interface SNMP — alarme não criado',
  CENTRAL_OFF: 'fora da Central',
  NONE: '—',
};

const NOTIFICATION_LABELS: Record<JuniperDdosNotificationDto['status'], string> = {
  PENDING: 'na fila',
  SENDING: 'enviando',
  SENT: 'enviada',
  FAILED: 'falhou, nova tentativa automática',
  UNCERTAIN: 'resultado incerto (não repetida sozinha)',
  NO_CHANNEL: 'canal não configurado',
  MEDIA_OFF: 'não enviada (Telegram desligado)',
  EXPIRED: 'não entregue no prazo',
};

function eventTitle(event: JuniperDdosMitigationEventDto): string {
  switch (event.kind) {
    case 'BASELINE':
      return 'Baseline registrado (primeira coleta válida, sem alertas)';
    case 'BASELINE_DIVERTED':
      return `${event.cliente}: já em mitigação na primeira coleta, início desconhecido (${event.toSituacao})`;
    case 'ENTRY':
      return `${event.cliente}: ENTRADA em mitigação (${event.fromSituacao ?? 'não listado'} → ${event.toSituacao})`;
    case 'RECOVERY':
      return event.reason === 'NOT_LISTED'
        ? `${event.cliente}: RECUPERAÇÃO (${event.fromSituacao} → deixou de ser listado)`
        : `${event.cliente}: RECUPERAÇÃO (${event.fromSituacao} → ${event.toSituacao})`;
    case 'COLLECTION_UNAVAILABLE':
      return `Coleta indisponível (${failureText(event.detail)}); estados preservados`;
    case 'COLLECTION_RESTORED':
      return 'Coleta restabelecida';
    case 'MONITOR_ON':
      return `Monitor ligado por ${event.actor ?? '—'}`;
    case 'MONITOR_OFF':
      return `Monitor desligado por ${event.actor ?? '—'}`;
    case 'MEDIA_ON':
      return `Telegram ligado por ${event.actor ?? '—'}`;
    case 'MEDIA_OFF':
      return `Telegram desligado por ${event.actor ?? '—'}`;
  }
}

const CLIENT_EVENTS = new Set<JuniperDdosMitigationEventDto['kind']>(['ENTRY', 'RECOVERY', 'BASELINE_DIVERTED']);

function NotificationText({ notification }: { notification: JuniperDdosNotificationDto }) {
  return (
    <small className={styles.muted} data-notification={notification.status}>
      {' '}
      · Telegram: {NOTIFICATION_LABELS[notification.status]}
      {notification.status === 'SENT' ? ` em ${formatDateTime(notification.sentAt)}` : ''}
      {notification.attempts > 1 ? ` · ${notification.attempts} tentativas` : ''}
      {notification.nextAttemptAt && notification.status === 'FAILED'
        ? ` às ${formatDateTime(notification.nextAttemptAt)}`
        : ''}
      {notification.error ? ` · ${notification.error}` : ''}
      {notification.resentBy ? ` · reenvio por ${notification.resentBy}` : ''}
    </small>
  );
}

/** Botão em dois passos: o primeiro clique só pede a confirmação, o segundo age. */
function ConfirmButton(props: { label: string; confirm: string; disabled: boolean; title?: string | undefined; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={styles.linkButton} disabled={props.disabled} title={props.title} onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <span className={styles.confirm}>
      {props.confirm}{' '}
      <button
        type="button"
        className={styles.linkButton}
        disabled={props.disabled}
        onClick={() => {
          setAsking(false);
          props.onConfirm();
        }}
      >
        Confirmar
      </button>{' '}
      <button type="button" className={styles.linkButton} onClick={() => setAsking(false)}>
        Cancelar
      </button>
    </span>
  );
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Falha desconhecida');

export function JuniperDdosMonitorSection() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const [older, setOlder] = useState<JuniperDdosMitigationEventDto[]>([]);
  const [noMore, setNoMore] = useState(false);

  const monitor = useQuery({
    queryKey: MONITOR_KEY,
    queryFn: getJuniperDdosMonitor,
    retry: false,
    refetchInterval: 15_000,
  });
  const control = useMutation({
    mutationFn: (patch: JuniperDdosControlPatch) => setJuniperDdosControl(patch),
    onSuccess: (data) => queryClient.setQueryData(MONITOR_KEY, data),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: MONITOR_KEY }),
  });
  const resend = useMutation({
    mutationFn: (id: string) => resendJuniperDdosNotification(id),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: MONITOR_KEY }),
  });
  const data = monitor.data;
  const recent = data?.recentEvents ?? [];
  const recentIds = new Set(recent.map((event) => event.id));
  const events = [...recent, ...older.filter((event) => !recentIds.has(event.id))];
  const loadOlder = useMutation({
    mutationFn: () => getJuniperDdosEvents({ limit: OLDER_PAGE, before: events.at(-1)!.observedAt }),
    onSuccess: ({ items }) => {
      setOlder((current) => [...current, ...items]);
      setNoMore(items.length < OLDER_PAGE);
    },
  });

  const clients = data?.clients ?? [];
  const active = clients.filter((client) => client.diverted);
  const busy = control.isPending;
  const controls = data?.control ?? null;

  return (
    <div className={styles.source} data-testid="juniper-liberar-monitor">
      <div className={styles.sourceHeader}>
        <strong>Monitor automático e alertas</strong>
        {data ? (
          <span
            className={`${styles.badge} ${
              data.state === 'OK'
                ? styles.badgeOk
                : data.state === 'COLLECTION_UNAVAILABLE' || data.state === 'CONTROL_UNAVAILABLE' || data.state === 'BLOCKED'
                  ? styles.badgeFailed
                  : styles.badgeNever
            }`}
            data-testid="juniper-liberar-monitor-state"
          >
            {STATE_LABELS[data.state]}
          </span>
        ) : null}
      </div>
      {monitor.isError ? (
        <span className={styles.errorText}>Estado do monitor indisponível</span>
      ) : !data ? (
        <span className={styles.muted}>Carregando…</span>
      ) : (
        <>
          <span>
            {data.enabled ? `Consulta automática a cada ${formatSeconds(data.intervalSeconds)}` : 'Consulta automática desligada'} ·{' '}
            {data.mediaEnabled ? 'Telegram ligado (canal de alarmes de rede)' : 'Telegram desligado'} ·{' '}
            {data.centralEnabled ? 'alarmes na Central de Alertas' : 'sem alarmes na Central de Alertas'}
          </span>
          {admin && controls ? (
            <span className={styles.controls} data-testid="juniper-liberar-controls">
              <ConfirmButton
                key={`monitor-${controls.monitorEnabled}`}
                label={controls.monitorEnabled ? 'Desligar monitor' : 'Ligar monitor'}
                confirm={
                  controls.monitorEnabled
                    ? 'Parar a consulta automática ao MX204?'
                    : `Iniciar a consulta automática ao MX204 a cada ${formatSeconds(data.intervalSeconds)}?`
                }
                disabled={busy || (!controls.monitorEnabled && !data.permitted.monitor)}
                title={!controls.monitorEnabled && !data.permitted.monitor ? 'Não permitido na configuração deste servidor' : undefined}
                onConfirm={() => control.mutate({ monitorEnabled: !controls.monitorEnabled })}
              />
              <ConfirmButton
                key={`media-${controls.mediaEnabled}`}
                label={controls.mediaEnabled ? 'Desligar Telegram' : 'Ligar Telegram'}
                confirm={
                  controls.mediaEnabled
                    ? 'Parar o envio? O que está na fila não será enviado depois.'
                    : 'Enviar ao Telegram as próximas entradas e saídas de mitigação?'
                }
                disabled={busy || (!controls.mediaEnabled && !data.permitted.media)}
                title={!controls.mediaEnabled && !data.permitted.media ? 'Não permitido na configuração deste servidor' : undefined}
                onConfirm={() => control.mutate({ mediaEnabled: !controls.mediaEnabled })}
              />
              {controls.updatedBy ? (
                <small className={styles.muted}>
                  última alteração: {controls.updatedBy} em {formatDateTime(controls.updatedAt)}
                </small>
              ) : null}
            </span>
          ) : null}
          {control.isError ? (
            <span className={styles.errorText} role="alert">
              Não alterado: {errorText(control.error)}
            </span>
          ) : null}
          {resend.isError ? (
            <span className={styles.errorText} role="alert">
              Não reenviado: {errorText(resend.error)}
            </span>
          ) : null}
          <span>
            Baseline: {formatDateTime(data.baselineAt)} · última coleta válida: {formatDateTime(data.lastValidCollectionAt)} ·
            clientes monitorados: {clients.length}
          </span>
          {data.unavailableSince ? (
            <span className={styles.errorText} role="alert">
              Coleta indisponível desde {formatDateTime(data.unavailableSince)}
              {data.lastFailureCode ? ` (${failureText(data.lastFailureCode)})` : ''} · {data.consecutiveFailures} falha(s)
              seguida(s) · nenhuma recuperação é presumida enquanto durar
            </span>
          ) : null}
          {data.skippedCycles > 0 ? (
            <span className={styles.muted}>
              {data.skippedCycles} disparo(s) descartado(s) porque a consulta anterior ainda não tinha terminado (sem fila)
            </span>
          ) : null}
          <span>
            Em mitigação agora:{' '}
            <strong>{data.divertedClients.length ? data.divertedClients.join(', ') : 'nenhum cliente'}</strong>
          </span>
          {clients.length ? (
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-label="Clientes monitorados">
                <thead>
                  <tr>
                    <th scope="col">CLIENTE</th>
                    <th scope="col">INTERFACE</th>
                    <th scope="col">MODO</th>
                    <th scope="col">SITUAÇÃO</th>
                    <th scope="col">DETECTADO EM</th>
                    <th scope="col">OBSERVADO EM</th>
                  </tr>
                </thead>
                <tbody>
                  {[...active, ...clients.filter((client) => !client.diverted)].map((client) => (
                    <tr key={client.cliente} data-diverted={client.diverted}>
                      <td className={styles.literal}>{client.cliente}</td>
                      <td className={styles.literal}>{client.interfaces.join(', ') || '—'}</td>
                      <td className={styles.literal}>{client.modo}</td>
                      <td>
                        <span className={`${styles.literal} ${client.diverted ? styles.situacaoDesviado : styles.situacao}`}>
                          {client.situacao}
                        </span>
                      </td>
                      <td>
                        {!client.diverted ? '—' : client.startKnown ? formatDateTime(client.changedAt) : 'início desconhecido'}
                      </td>
                      <td>{formatDateTime(client.lastSeenAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {events.length ? (
            <>
              <ul className={styles.events} aria-label="Histórico de mitigação">
                {events.map((event) => (
                  <li key={event.id} data-kind={event.kind}>
                    <span className={styles.muted}>{formatDateTime(event.observedAt)}</span>{' '}
                    <span
                      className={
                        event.kind === 'ENTRY' ? styles.eventEntry : event.kind === 'RECOVERY' ? styles.eventRecovery : undefined
                      }
                    >
                      {eventTitle(event)}
                    </span>
                    {CLIENT_EVENTS.has(event.kind) ? (
                      <small className={styles.muted}>
                        {' '}
                        · {event.interfaces.join(', ') || '—'}
                        {event.modo ? ` · modo ${event.modo}` : ''}
                        {event.rxBps !== null || event.txBps !== null
                          ? ` · RX ${formatMbpsGbps(event.rxBps)} / TX ${formatMbpsGbps(event.txBps)}`
                          : ' · sem tráfego SNMP'}
                        {' · '}
                        {ALERT_LABELS[event.alertStatus]}
                      </small>
                    ) : null}
                    {event.notification ? <NotificationText notification={event.notification} /> : null}
                    {admin &&
                    data.mediaEnabled &&
                    event.notification &&
                    (JUNIPER_DDOS_RESENDABLE_STATUSES as readonly string[]).includes(event.notification.status) ? (
                      <>
                        {' '}
                        <ConfirmButton
                          key={event.notification.status}
                          label="Reenviar"
                          confirm={
                            event.notification.status === 'UNCERTAIN'
                              ? 'A mensagem pode já ter chegado. Reenviar assim mesmo?'
                              : 'Reenviar esta notificação?'
                          }
                          disabled={resend.isPending}
                          onConfirm={() => resend.mutate(event.notification!.id)}
                        />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
              {recent.length >= 20 && !noMore ? (
                <span>
                  <button type="button" className={styles.linkButton} disabled={loadOlder.isPending} onClick={() => loadOlder.mutate()}>
                    {loadOlder.isPending ? 'Carregando…' : 'Eventos anteriores'}
                  </button>
                </span>
              ) : null}
              {loadOlder.isError ? <span className={styles.errorText}>Histórico indisponível: {errorText(loadOlder.error)}</span> : null}
            </>
          ) : (
            <span className={styles.muted}>Nenhum evento registrado.</span>
          )}
        </>
      )}
    </div>
  );
}
