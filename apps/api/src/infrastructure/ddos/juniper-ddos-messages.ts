import type { Alarm, AlarmSeverity, JuniperDdosLiberarTrafficRowDto } from '@gmj/shared';
import { JUNIPER_DDOS_ALARM_TYPE, juniperDdosAlarmKey } from './juniper-ddos-alarm-sink';
import type { JuniperDdosTransition } from './juniper-ddos-mitigation-transitions';

/** Textos da Central e do Telegram (funções puras). Nenhum comando nem segredo entra aqui. */

/** bits/s → "152,3 Mbps" / "1,25 Gbps". */
export function formatAlarmBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return 'indisponível';
  if (bps >= 1e9) {
    return `${(bps / 1e9).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Gbps`;
  }
  const mbps = bps / 1e6;
  return `${mbps.toLocaleString('pt-BR', { maximumFractionDigits: mbps >= 100 ? 1 : mbps >= 1 ? 2 : 3 })} Mbps`;
}

/** RX em Mbps para `currentValue` do alarme da Central. */
export function alarmRxMbps(bps: number | null | undefined): number | null {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return null;
  return Math.round((bps / 1e6) * 100) / 100;
}

export function formatAlarmTime(date: Date): string {
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function trafficText(traffic: JuniperDdosLiberarTrafficRowDto | null): string {
  if (!traffic || (traffic.rxBps === null && traffic.txBps === null)) return 'tráfego SNMP indisponível';
  return `RX ${formatAlarmBps(traffic.rxBps)} / TX ${formatAlarmBps(traffic.txBps)} (SNMP)`;
}

const interfacesText = (interfaces: readonly string[]): string =>
  interfaces.filter((name) => name && name !== '-').join(', ') || 'sem interface';

/** Uma linha, para a Central de Alertas. */
export function centralMessage(
  transition: JuniperDdosTransition,
  observedAt: Date,
  traffic: JuniperDdosLiberarTrafficRowDto | null,
  deviceLabel: string,
): string {
  const tail = `${interfacesText(transition.interfaces)} · ${trafficText(traffic)}`;
  if (transition.kind === 'BASELINE_DIVERTED') {
    return `${deviceLabel}: ${transition.cliente} já estava em mitigação na primeira coleta, início desconhecido (${transition.toSituacao}) · ${tail}`;
  }
  if (transition.kind === 'RECOVERY') {
    const to = transition.reason === 'NOT_LISTED' ? 'deixou de ser listado' : transition.toSituacao;
    return `${deviceLabel}: ${transition.cliente} SAIU da mitigação, detectado em ${formatAlarmTime(observedAt)} (${transition.fromSituacao} → ${to}) · ${tail}`;
  }
  return `${deviceLabel}: ${transition.cliente} ENTROU em mitigação, detectado em ${formatAlarmTime(observedAt)} (${transition.fromSituacao ?? 'não listado'} → ${transition.toSituacao}) · ${tail}`;
}

/**
 * Texto do Telegram (modelo do operador). O n8n escapa HTML e mostra o texto como está.
 * O horário é o da DETECÇÃO: o instante real fica entre a observação anterior e ele.
 */
export function telegramMessage(
  transition: JuniperDdosTransition,
  observedAt: Date,
  traffic: JuniperDdosLiberarTrafficRowDto | null,
  deviceLabel: string,
): string {
  const recovery = transition.kind === 'RECOVERY';
  const lines = [
    recovery ? '✅ DDoS — Fim da mitigação Juniper' : '🚨 DDoS — Mitigação Juniper',
    '',
    `Equipamento: ${deviceLabel}`,
    `Cliente: ${transition.cliente}`,
    `Interface: ${interfacesText(transition.interfaces)}`,
    `Modo: ${transition.modo}`,
  ];
  if (recovery) {
    lines.push(
      transition.reason === 'NOT_LISTED'
        ? 'Situação: sem mitigação (deixou de ser listado)'
        : `Situação: ${transition.toSituacao ?? 'normal'}`,
      `Detectado em: ${formatAlarmTime(observedAt)}`,
      transition.startedAt
        ? `Mitigação detectada em: ${formatAlarmTime(transition.startedAt)}`
        : 'Início da mitigação: desconhecido (já estava ativa na primeira coleta)',
    );
  } else {
    lines.push(`Situação: mitigado — ${transition.toSituacao}`, `Detectado em: ${formatAlarmTime(observedAt)}`);
    if (transition.previousObservedAt) {
      lines.push(`Última observação anterior: ${formatAlarmTime(transition.previousObservedAt)}`);
    }
  }
  lines.push(`Tráfego: ${trafficText(traffic)}`);
  return lines.join('\n');
}

/**
 * Alarme de EXIBIÇÃO entregue ao transporte existente. Não é gravado na tabela Alarm: funciona também
 * para cliente sem interface SNMP (que não tem alarme na Central). `startedAt` leva o horário do próprio
 * evento porque o n8n o imprime no rodapé tanto na abertura quanto na resolução.
 */
export function notificationAlarm(input: {
  transition: JuniperDdosTransition;
  observedAt: Date;
  traffic: JuniperDdosLiberarTrafficRowDto | null;
  deviceId: string | null;
  deviceLabel: string;
  severity: AlarmSeverity;
  eventId: string;
  alarmId: string | null;
}): Alarm {
  const { transition, observedAt, traffic } = input;
  const anchor = traffic?.match === 'MATCHED' ? traffic.snmpInterface : null;
  return {
    id: input.alarmId ?? input.eventId,
    deviceId: input.deviceId ?? '',
    deviceName: input.deviceLabel,
    interfaceId: anchor?.id ?? '',
    interfaceName: interfacesText(transition.interfaces),
    interfaceLabel: anchor?.description ?? '',
    ifIndex: anchor?.ifIndex ?? 0,
    linkId: null,
    linkLabel: null,
    type: JUNIPER_DDOS_ALARM_TYPE,
    severity: input.severity,
    startedAt: observedAt.toISOString(),
    endedAt: transition.kind === 'RECOVERY' ? observedAt.toISOString() : null,
    acknowledgedAt: null,
    acknowledgedBy: null,
    message: telegramMessage(transition, observedAt, traffic, input.deviceLabel),
    metricKey: juniperDdosAlarmKey(transition.cliente),
    currentValue: null,
    unit: null,
    metadata: null,
  };
}
