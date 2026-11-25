'use client';

/**
 * Alertas automáticos do Juniper MX204: estado do monitor periódico do
 * `op ddos_liberar.py` e as últimas transições (entrada/saída de mitigação).
 *
 * Só leitura. Os alertas em si ficam na Central de Alertas (tipo
 * "MITIGAÇÃO DDoS JUNIPER"); aqui aparecem estado, falhas de coleta e eventos.
 */

import { useQuery } from '@tanstack/react-query';
import type {
  JuniperDdosLiberarErrorCode,
  JuniperDdosMitigationEventDto,
  JuniperDdosMonitorStatusDto,
} from '@gmj/shared';
import { formatMbpsGbps, formatSeconds, getJuniperDdosMonitor } from '@/lib/juniper-ddos-liberar-api';
import { formatDateTime } from '@/lib/mitigation-labels';
import styles from './juniper-ddos-liberar-panel.module.css';

const MONITOR_KEY = ['mitigation', 'juniper-liberar', 'monitor'] as const;

const STATE_LABELS: Record<JuniperDdosMonitorStatusDto['state'], string> = {
  DISABLED: 'DESLIGADO',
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
  COMMAND_ERROR: 'erro do script',
  PRIVATE_KEY_UNAVAILABLE: 'chave dedicada indisponível',
};

const ALERT_LABELS: Record<JuniperDdosMitigationEventDto['alertStatus'], string> = {
  ALARM_OPENED: 'alarme aberto na Central',
  ALARM_ALREADY_OPEN: 'alarme já aberto',
  ALARM_RESOLVED: 'alarme resolvido',
  NO_OPEN_ALARM: 'sem alarme aberto',
  NO_ALARM_ANCHOR: 'sem interface SNMP — alarme não criado',
  NONE: '—',
};

function eventTitle(event: JuniperDdosMitigationEventDto): string {
  switch (event.kind) {
    case 'BASELINE':
      return 'Baseline registrado (primeira coleta válida, sem alertas)';
    case 'BASELINE_DIVERTED':
      return `${event.cliente}: já em mitigação na primeira coleta (${event.toSituacao})`;
    case 'ENTRY':
      return `${event.cliente}: ENTRADA em mitigação (${event.fromSituacao ?? 'não listado'} → ${event.toSituacao})`;
    case 'RECOVERY':
      return event.reason === 'NOT_LISTED'
        ? `${event.cliente}: RECUPERAÇÃO (${event.fromSituacao} → deixou de ser listado)`
        : `${event.cliente}: RECUPERAÇÃO (${event.fromSituacao} → ${event.toSituacao})`;
  }
}

export function JuniperDdosMonitorSection() {
  const monitor = useQuery({
    queryKey: MONITOR_KEY,
    queryFn: getJuniperDdosMonitor,
    retry: false,
    refetchInterval: 15_000,
  });
  const data = monitor.data;

  return (
    <div className={styles.source} data-testid="juniper-liberar-monitor">
      <div className={styles.sourceHeader}>
        <strong>Alertas automáticos (entrada/saída de mitigação)</strong>
        {data ? (
          <span
            className={`${styles.badge} ${
              data.state === 'OK'
                ? styles.badgeOk
                : data.state === 'COLLECTION_UNAVAILABLE'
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
            {data.enabled ? `Consulta automática a cada ${formatSeconds(data.intervalSeconds)}` : 'Consulta automática desligada'} ·
            alertas na Central de Alertas
            {data.mediaEnabled ? ' e no Telegram (canal de alarmes de rede)' : ' (Telegram desligado)'}
          </span>
          <span>
            Baseline: {formatDateTime(data.baselineAt)} · última coleta válida: {formatDateTime(data.lastValidCollectionAt)}
          </span>
          {data.unavailableSince ? (
            <span className={styles.errorText} role="alert">
              Coleta indisponível desde {formatDateTime(data.unavailableSince)}
              {data.lastFailureCode ? ` (${FAILURE_LABELS[data.lastFailureCode] ?? data.lastFailureCode})` : ''} ·{' '}
              {data.consecutiveFailures} falha(s) seguida(s) · nenhuma recuperação é presumida enquanto durar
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
          {data.recentEvents.length ? (
            <ul className={styles.events} aria-label="Eventos recentes de mitigação">
              {data.recentEvents.map((event) => (
                <li key={event.id} data-kind={event.kind}>
                  <span className={styles.muted}>{formatDateTime(event.observedAt)}</span>{' '}
                  <span className={event.kind === 'ENTRY' ? styles.eventEntry : event.kind === 'RECOVERY' ? styles.eventRecovery : undefined}>
                    {eventTitle(event)}
                  </span>
                  {event.kind !== 'BASELINE' ? (
                    <small className={styles.muted}>
                      {' '}
                      · {event.interfaces.join(', ') || '—'}
                      {event.rxBps !== null || event.txBps !== null
                        ? ` · RX ${formatMbpsGbps(event.rxBps)} / TX ${formatMbpsGbps(event.txBps)}`
                        : ' · sem tráfego SNMP'}
                      {' · '}
                      {ALERT_LABELS[event.alertStatus]}
                    </small>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <span className={styles.muted}>Nenhum evento registrado.</span>
          )}
        </>
      )}
    </div>
  );
}
