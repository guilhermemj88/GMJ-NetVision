import { randomUUID } from 'node:crypto';
import type {
  AlarmSeverity,
  JuniperDdosAlarmMetadata,
  JuniperDdosLiberarCollectionDto,
  JuniperDdosLiberarErrorCode,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosLiberarTrafficRowDto,
  JuniperDdosMitigationAlertStatus,
  JuniperDdosMonitorStatusDto,
} from '@gmj/shared';
import type { AlarmNotifier } from '../../application/alarm-notification-service';
import type { JuniperDdosAlarmSink } from './juniper-ddos-alarm-sink';
import type { JuniperDdosLiberarCollectionOutcome } from './juniper-ddos-liberar-service';
import type { JuniperDdosMitigationStore } from './juniper-ddos-mitigation-store';
import { planTransitions, type JuniperDdosTransition } from './juniper-ddos-mitigation-transitions';

/**
 * Monitor periódico de mitigação do Juniper MX204 (SOMENTE LEITURA).
 *
 *  - agenda `collectScheduled()` da consulta existente (mesma chave Ed25519,
 *    host key fixada e conferência do SHA-256 do script antes de cada execução);
 *  - também processa as coletas MANUAIS (botão "Atualizar situação");
 *  - coleta com falha → estado COLLECTION_UNAVAILABLE; nenhum estado muda e
 *    nenhuma recuperação é inferida;
 *  - transições (ver `planTransitions`) viram eventos persistidos e alarmes
 *    JUNIPER_DDOS_MITIGATION na Central de Alertas;
 *  - mídia (Telegram via n8n) pelo MESMO serviço dos alarmes de rede
 *    (`NETWORK_ALARMS`), com dedupe persistido no alarme e retentativa;
 *    desligada por padrão (`DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED`);
 *  - NENHUM comando de mitigação, BGP ou configuração: só lê e alerta.
 */

export interface JuniperDdosMonitorConfig {
  enabled: boolean;
  intervalMs: number;
  mediaEnabled: boolean;
  severity: AlarmSeverity;
  /** Id do MX204 no inventário (âncora do alarme). */
  deviceId: string | null;
  deviceLabel: string;
}

export interface JuniperDdosMonitorDependencies {
  config: JuniperDdosMonitorConfig;
  liberar: {
    collectScheduled(): Promise<unknown>;
    onCollection(listener: (outcome: JuniperDdosLiberarCollectionOutcome) => Promise<void> | void): void;
  };
  traffic: { traffic(): Promise<JuniperDdosLiberarTrafficDto> } | null;
  store: JuniperDdosMitigationStore;
  alarms: JuniperDdosAlarmSink | null;
  notifier: AlarmNotifier | null;
  now?: () => Date;
  newId?: () => string;
  log?: {
    info(fields: Record<string, unknown>, message: string): void;
    warn(fields: Record<string, unknown>, message: string): void;
  };
  timers?: {
    setInterval(handler: () => void, ms: number): unknown;
    clearInterval(handle: unknown): void;
  };
}

const RESOLUTION_RETRY_WINDOW_MS = 24 * 60 * 60_000;

/** bits/s → "152,3 Mbps" / "1,25 Gbps" (texto do alarme/Telegram). */
export function formatAlarmBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return 'indisponível';
  if (bps >= 1e9) return `${(bps / 1e9).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Gbps`;
  const mbps = bps / 1e6;
  return `${mbps.toLocaleString('pt-BR', { maximumFractionDigits: mbps >= 100 ? 1 : mbps >= 1 ? 2 : 3 })} Mbps`;
}

/** RX em Mbps para `currentValue` (o n8n exibe o número cru com a unidade). */
export function alarmRxMbps(bps: number | null | undefined): number | null {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return null;
  return Math.round((bps / 1e6) * 100) / 100;
}

function formatAlarmTime(date: Date): string {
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

function trafficText(traffic: JuniperDdosLiberarTrafficRowDto | null): string {
  if (!traffic || (traffic.rxBps === null && traffic.txBps === null)) return 'tráfego SNMP indisponível';
  return `RX ${formatAlarmBps(traffic.rxBps)} / TX ${formatAlarmBps(traffic.txBps)} (SNMP)`;
}

export class JuniperDdosMitigationMonitor {
  private timer: unknown = null;
  /** Ciclo agendado em andamento: o próximo disparo é DESCARTADO (sem fila/backlog). */
  private ticking = false;
  private skippedTicks = 0;
  private queue: Promise<void> = Promise.resolve();
  private lastValidCollectionAt: string | null = null;
  private unavailableSince: string | null = null;
  private lastFailureCode: JuniperDdosLiberarErrorCode | null = null;
  private consecutiveFailures = 0;

  constructor(private readonly deps: JuniperDdosMonitorDependencies) {
    // Ouve TODAS as coletas (agendadas e manuais); processa em série.
    deps.liberar.onCollection((outcome) => this.enqueue(outcome));
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  start(): void {
    if (!this.deps.config.enabled || this.timer) return;
    const timers = this.deps.timers ?? {
      setInterval: (handler: () => void, ms: number) => {
        const handle = setInterval(handler, ms);
        handle.unref?.();
        return handle;
      },
      clearInterval: (handle: unknown) => clearInterval(handle as NodeJS.Timeout),
    };
    this.timer = timers.setInterval(() => {
      void this.tick();
    }, this.deps.config.intervalMs);
  }

  stop(): void {
    if (!this.timer) return;
    (this.deps.timers ?? { clearInterval: (handle: unknown) => clearInterval(handle as NodeJS.Timeout) }).clearInterval(this.timer);
    this.timer = null;
  }

  /** Um ciclo agendado: pede a coleta; o processamento chega pelo ouvinte. */
  async tick(): Promise<void> {
    if (this.ticking) {
      // Ciclo anterior ainda rodando (SSH lento, banco lento): não empilha outro.
      this.skippedTicks++;
      return;
    }
    this.ticking = true;
    try {
      await this.deps.liberar.collectScheduled();
    } catch {
      // a consulta já registra a falha e notifica o ouvinte
    } finally {
      try {
        await this.queue;
      } finally {
        this.ticking = false;
      }
    }
  }

  /** Disparos descartados porque o ciclo anterior ainda não tinha terminado. */
  get skipped(): number {
    return this.skippedTicks;
  }

  /** Aguarda o processamento pendente (testes e encerramento ordenado). */
  async idle(): Promise<void> {
    await this.queue;
  }

  private enqueue(outcome: JuniperDdosLiberarCollectionOutcome): Promise<void> {
    this.queue = this.queue.then(() => this.process(outcome)).catch((error) => {
      this.deps.log?.warn(
        { event: 'juniper-ddos-monitor', outcome: 'PROCESSING_FAILED', error: error instanceof Error ? error.message : 'erro' },
        'monitor ddos_liberar: falha ao processar coleta',
      );
    });
    return this.queue;
  }

  private async process(outcome: JuniperDdosLiberarCollectionOutcome): Promise<void> {
    if (!this.deps.config.enabled) return;
    if (!outcome.ok) {
      // Falha: coleta indisponível. Nada muda; nenhuma recuperação inferida.
      this.consecutiveFailures++;
      this.unavailableSince ??= outcome.failure.at;
      this.lastFailureCode = outcome.failure.code;
      return;
    }
    const { collection } = outcome;
    this.consecutiveFailures = 0;
    this.unavailableSince = null;
    this.lastFailureCode = null;
    this.lastValidCollectionAt = collection.finishedAt;
    await this.processValidCollection(collection);
    await this.retryNotifications();
  }

  private async processValidCollection(collection: JuniperDdosLiberarCollectionDto): Promise<void> {
    const { store } = this.deps;
    const observedAt = new Date(collection.finishedAt);
    const [previous, baselineAt] = await Promise.all([store.loadStates(), store.baselineAt()]);
    const plan = planTransitions({
      previous,
      parse: collection.parse,
      observedAt,
      baselineEstablished: baselineAt !== null,
    });

    const traffic = plan.transitions.length > 0 ? await this.trafficByClient() : new Map();
    const statesByClient = new Map(plan.nextStates.map((state) => [state.cliente, state]));

    for (const transition of plan.transitions) {
      const alarmId = await this.handleTransition(transition, observedAt, traffic.get(transition.cliente) ?? null);
      const state = statesByClient.get(transition.cliente);
      if (state) state.alarmId = transition.kind === 'RECOVERY' ? null : (alarmId ?? state.alarmId);
    }

    await store.saveStates([...statesByClient.values()]);
    if (plan.baseline) {
      await store.recordEvent({
        id: this.newId(),
        kind: 'BASELINE',
        cliente: '',
        interfaces: [],
        fromSituacao: null,
        toSituacao: null,
        reason: null,
        observedAt,
        previousObservedAt: null,
        snmpInterfaceId: null,
        snmpInterfaceName: null,
        rxBps: null,
        txBps: null,
        sampleAt: null,
        alarmId: null,
        alertStatus: 'NONE',
      });
    }
    if (plan.transitions.length > 0 || plan.unknown.length > 0) {
      this.deps.log?.info(
        {
          event: 'juniper-ddos-monitor',
          baseline: plan.baseline,
          transitions: plan.transitions.map((item) => `${item.kind}:${item.cliente}`),
          unknown: plan.unknown,
        },
        'monitor ddos_liberar: coleta processada',
      );
    }
  }

  private async trafficByClient(): Promise<Map<string, JuniperDdosLiberarTrafficRowDto>> {
    const result = new Map<string, JuniperDdosLiberarTrafficRowDto>();
    if (!this.deps.traffic) return result;
    try {
      const dto = await this.deps.traffic.traffic();
      for (const row of dto.rows) {
        const current = result.get(row.cliente);
        // Prefere a linha com interface SNMP associada (âncora do alarme).
        if (!current || (current.match !== 'MATCHED' && row.match === 'MATCHED')) result.set(row.cliente, row);
      }
    } catch {
      // Tráfego é contexto: indisponível não impede o alerta.
    }
    return result;
  }

  private async handleTransition(
    transition: JuniperDdosTransition,
    observedAt: Date,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
  ): Promise<string | null> {
    const eventId = this.newId();
    const anchor = traffic?.match === 'MATCHED' && traffic.snmpInterface ? traffic.snmpInterface : null;
    const trafficFields = {
      snmpInterfaceId: anchor?.id ?? null,
      snmpInterfaceName: anchor?.name ?? null,
      rxBps: traffic?.rxBps ?? null,
      txBps: traffic?.txBps ?? null,
      sampleAt: traffic?.sampleAt ? new Date(traffic.sampleAt) : null,
    };
    let alarmId: string | null = null;
    let alertStatus: JuniperDdosMitigationAlertStatus;

    if (transition.kind === 'RECOVERY') {
      ({ alarmId, alertStatus } = await this.resolveAlarm(transition, observedAt, eventId, traffic));
    } else {
      ({ alarmId, alertStatus } = await this.openAlarm(transition, observedAt, eventId, anchor?.id ?? null, traffic));
    }

    await this.deps.store.recordEvent({
      id: eventId,
      kind: transition.kind,
      cliente: transition.cliente,
      interfaces: transition.interfaces,
      fromSituacao: transition.fromSituacao,
      toSituacao: transition.toSituacao,
      reason: transition.reason,
      observedAt,
      previousObservedAt: transition.previousObservedAt,
      ...trafficFields,
      alarmId,
      alertStatus,
    });
    return alarmId;
  }

  private async openAlarm(
    transition: JuniperDdosTransition,
    observedAt: Date,
    eventId: string,
    interfaceId: string | null,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
  ): Promise<{ alarmId: string | null; alertStatus: JuniperDdosMitigationAlertStatus }> {
    const { alarms, config, notifier } = this.deps;
    if (!alarms || !config.deviceId || !interfaceId) return { alarmId: null, alertStatus: 'NO_ALARM_ANCHOR' };
    const baseline = transition.kind === 'BASELINE_DIVERTED';
    const metadata: JuniperDdosAlarmMetadata = {
      source: 'JUNIPER_DDOS_LIBERAR',
      cliente: transition.cliente,
      interfaces: transition.interfaces,
      modo: transition.modo,
      fromSituacao: transition.fromSituacao,
      toSituacao: transition.toSituacao ?? '',
      observedAt: observedAt.toISOString(),
      baseline,
      snmpInterfaceName: traffic?.snmpInterface?.name ?? null,
      rxBps: traffic?.rxBps ?? null,
      txBps: traffic?.txBps ?? null,
      sampleAt: traffic?.sampleAt ?? null,
      eventId,
    };
    const message = baseline
      ? `${config.deviceLabel}: ${transition.cliente} já estava em mitigação na primeira coleta (${transition.toSituacao}) · ${transition.interfaces.join(', ')} · ${trafficText(traffic)}`
      : `${config.deviceLabel}: ${transition.cliente} ENTROU em mitigação em ${formatAlarmTime(observedAt)} (${transition.fromSituacao ?? 'não listado'} → ${transition.toSituacao}) · ${transition.interfaces.join(', ')} · ${trafficText(traffic)}`;
    const opened = await alarms.openOrGet({
      deviceId: config.deviceId,
      interfaceId,
      cliente: transition.cliente,
      severity: config.severity,
      message,
      currentValue: alarmRxMbps(traffic?.rxBps),
      metadata,
      startedAt: observedAt,
    });
    if (!opened) return { alarmId: null, alertStatus: 'NO_ALARM_ANCHOR' };
    if (opened.created) {
      // Baseline: estado atual registrado na Central SEM notificar (não é um evento novo).
      await this.safeNotify(() =>
        notifier?.notifyOpened(opened.alarm, { mediaEnabled: config.mediaEnabled && !baseline }) ?? Promise.resolve(),
      );
    }
    return { alarmId: opened.alarm.id, alertStatus: opened.created ? 'ALARM_OPENED' : 'ALARM_ALREADY_OPEN' };
  }

  private async resolveAlarm(
    transition: JuniperDdosTransition,
    observedAt: Date,
    eventId: string,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
  ): Promise<{ alarmId: string | null; alertStatus: JuniperDdosMitigationAlertStatus }> {
    const { alarms, config, notifier } = this.deps;
    if (!alarms) return { alarmId: null, alertStatus: 'NO_OPEN_ALARM' };
    const open = transition.alarmId ? null : await alarms.findOpen(transition.cliente);
    const targetId = transition.alarmId ?? open?.id ?? null;
    if (!targetId) return { alarmId: null, alertStatus: 'NO_OPEN_ALARM' };
    const to = transition.reason === 'NOT_LISTED' ? 'deixou de ser listado' : transition.toSituacao;
    const resolved = await alarms.resolve(targetId, {
      endedAt: observedAt,
      // O n8n reexibe `message` no RESOLVED: a mensagem passa a descrever a SAÍDA.
      message: `${config.deviceLabel}: ${transition.cliente} SAIU da mitigação em ${formatAlarmTime(observedAt)} (${transition.fromSituacao} → ${to}) · ${transition.interfaces.join(', ')} · ${trafficText(traffic)}`,
      currentValue: alarmRxMbps(traffic?.rxBps),
      recovery: {
        observedAt: observedAt.toISOString(),
        reason: transition.reason === 'NOT_LISTED' ? 'NOT_LISTED' : 'NORMAL',
        toSituacao: transition.toSituacao,
        rxBps: traffic?.rxBps ?? null,
        txBps: traffic?.txBps ?? null,
        sampleAt: traffic?.sampleAt ?? null,
        eventId,
      },
    });
    if (!resolved) return { alarmId: targetId, alertStatus: 'NO_OPEN_ALARM' };
    await this.safeNotify(() => notifier?.notifyResolved(resolved, { mediaEnabled: config.mediaEnabled }) ?? Promise.resolve());
    return { alarmId: resolved.id, alertStatus: 'ALARM_RESOLVED' };
  }

  /** Retentativa: o serviço de notificação só reenvia o que não foi marcado (dedupe persistido). */
  private async retryNotifications(): Promise<void> {
    const { alarms, notifier, config } = this.deps;
    if (!alarms || !notifier) return;
    try {
      for (const alarm of await alarms.listOpenUnnotified()) {
        const baseline = alarm.metadata?.ddos?.baseline === true;
        await this.safeNotify(() => notifier.notifyOpened(alarm, { mediaEnabled: config.mediaEnabled && !baseline }));
      }
      const since = new Date(this.now().getTime() - RESOLUTION_RETRY_WINDOW_MS);
      for (const alarm of await alarms.listResolvedUnnotified(since)) {
        await this.safeNotify(() => notifier.notifyResolved(alarm, { mediaEnabled: config.mediaEnabled }));
      }
    } catch {
      // retentativa é best effort
    }
  }

  private async safeNotify(send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch {
      // mídia nunca afeta o monitor
    }
  }

  private newId(): string {
    return this.deps.newId?.() ?? `jdm_${randomUUID()}`;
  }

  async status(): Promise<JuniperDdosMonitorStatusDto> {
    const { config, store } = this.deps;
    const [baselineAt, states, recentEvents] = await Promise.all([
      store.baselineAt().catch(() => null),
      store.loadStates().catch(() => []),
      store.listRecentEvents(20).catch(() => []),
    ]);
    const state: JuniperDdosMonitorStatusDto['state'] = !config.enabled
      ? 'DISABLED'
      : this.unavailableSince
        ? 'COLLECTION_UNAVAILABLE'
        : baselineAt || this.lastValidCollectionAt
          ? 'OK'
          : 'WAITING_BASELINE';
    return {
      state,
      enabled: config.enabled,
      intervalSeconds: Math.round(config.intervalMs / 1_000),
      mediaEnabled: config.mediaEnabled,
      baselineAt: baselineAt?.toISOString() ?? null,
      lastValidCollectionAt: this.lastValidCollectionAt,
      unavailableSince: this.unavailableSince,
      lastFailureCode: this.lastFailureCode,
      consecutiveFailures: this.consecutiveFailures,
      skippedCycles: this.skippedTicks,
      divertedClients: states.filter((item) => item.present && item.state === 'DIVERTED').map((item) => item.cliente).sort(),
      recentEvents,
    };
  }
}

/** Padrão de homologação: 60 s (60 sessões SSH/hora no MX204). */
export const DEFAULT_MONITOR_INTERVAL_SECONDS = 60;

const SEVERITIES: readonly AlarmSeverity[] = ['CRITICAL', 'MAJOR', 'WARNING', 'INFO'];

/**
 * Configuração do monitor (valores inválidos voltam ao padrão, com motivo no log):
 *  - DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=true          liga (padrão: desligado);
 *  - DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS     15..3600 (padrão 60);
 *  - DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY               CRITICAL|MAJOR|WARNING|INFO (padrão MAJOR);
 *  - DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED=true     Telegram/n8n (padrão: só Central).
 */
export function loadJuniperDdosMonitorConfig(
  env: Record<string, string | undefined>,
  options: { deviceId: string | null; deviceLabel: string },
): JuniperDdosMonitorConfig & { configError: string | null } {
  const errors: string[] = [];
  let intervalSeconds = DEFAULT_MONITOR_INTERVAL_SECONDS;
  const rawInterval = env.DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS?.trim();
  if (rawInterval) {
    const value = Number(rawInterval);
    if (/^\d+$/.test(rawInterval) && value >= 15 && value <= 3_600) intervalSeconds = value;
    else errors.push(`DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS fora de 15..3600: usando ${DEFAULT_MONITOR_INTERVAL_SECONDS}`);
  }
  let severity: AlarmSeverity = 'MAJOR';
  const rawSeverity = env.DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY?.trim();
  if (rawSeverity) {
    if ((SEVERITIES as readonly string[]).includes(rawSeverity)) severity = rawSeverity as AlarmSeverity;
    else errors.push('DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY inválida: usando MAJOR');
  }
  return {
    enabled: env.DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED === 'true',
    intervalMs: intervalSeconds * 1_000,
    mediaEnabled: env.DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED === 'true',
    severity,
    deviceId: options.deviceId,
    deviceLabel: options.deviceLabel,
    configError: errors.length ? errors.join('; ') : null,
  };
}
