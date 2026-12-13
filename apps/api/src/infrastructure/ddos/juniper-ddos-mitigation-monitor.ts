import { randomUUID } from 'node:crypto';
import type {
  AlarmSeverity,
  JuniperDdosAlarmMetadata,
  JuniperDdosLiberarCollectionDto,
  JuniperDdosLiberarErrorCode,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosLiberarTrafficRowDto,
  JuniperDdosMitigationAlertStatus,
  JuniperDdosMonitorControlDto,
  JuniperDdosMonitorStatusDto,
  JuniperDdosNotificationDto,
} from '@gmj/shared';
import type { AlarmNotificationTransport } from '../alarms/n8n-alarm-transport';
import type { JuniperDdosAlarmSink } from './juniper-ddos-alarm-sink';
import type { JuniperDdosLiberarCollectionOutcome } from './juniper-ddos-liberar-service';
import { alarmRxMbps, centralMessage, formatAlarmTime, notificationAlarm } from './juniper-ddos-messages';
import {
  systemEvent,
  type JuniperDdosMitigationStore,
  type JuniperDdosNewEvent,
  type JuniperDdosNotificationRecord,
} from './juniper-ddos-mitigation-store';
import { JuniperDdosNotificationDispatcher, NOTIFICATION_TTL_MS, RESEND_TTL_MS } from './juniper-ddos-notification-dispatcher';
import { planTransitions, type JuniperDdosStoredState, type JuniperDdosTransition } from './juniper-ddos-mitigation-transitions';

/**
 * Monitor periódico de mitigação do Juniper MX204 (SOMENTE LEITURA).
 *
 *  - agenda `collectScheduled()` da consulta existente (mesma chave Ed25519,
 *    host key fixada e conferência do SHA-256 do script antes de cada execução);
 *  - também processa as coletas MANUAIS (botão "Atualizar situação") enquanto ligado;
 *  - duas travas independentes, ambas desligadas por padrão: o ENV é o teto (só muda
 *    com deploy) e a chave operacional no banco liga/desliga sem reiniciar a API;
 *  - coleta com falha ou cortada → registrada uma vez por período; nenhum estado muda e
 *    nenhuma recuperação é inferida;
 *  - transições (ver `planTransitions`) viram, na MESMA transação, estado + evento +
 *    notificação na fila; o alarme JUNIPER_DDOS_MITIGATION na Central é opcional (ver `alarms`);
 *  - a fila sai pelo transporte existente dos alarmes de rede (`NETWORK_ALARMS` → n8n);
 *  - NENHUM comando de mitigação, BGP ou configuração: só lê e avisa.
 */

export interface JuniperDdosMonitorConfig {
  /** Teto do ENV para o monitor periódico. */
  enabled: boolean;
  intervalMs: number;
  /** Teto do ENV para o Telegram. */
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
    status?(): Promise<{ state: string }>;
  };
  traffic: { traffic(): Promise<JuniperDdosLiberarTrafficDto> } | null;
  store: JuniperDdosMitigationStore;
  /**
   * Alarmes na Central (tabela Alarm); `null` = desligado, que é o padrão. Só pode ser ligado quando NENHUM processo
   * antigo lê a mesma tabela: um cliente Prisma anterior à migration falha ao ler o tipo novo
   * ("Value 'JUNIPER_DDOS_MITIGATION' not found in enum 'AlarmType'").
   */
  alarms: JuniperDdosAlarmSink | null;
  transport: AlarmNotificationTransport | null;
  /** Melhor esforço: marca na Central que o alarme foi notificado. */
  markNotified?: (record: JuniperDdosNotificationRecord, at: Date) => Promise<void>;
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

export class JuniperDdosControlNotPermittedError extends Error {
  constructor(readonly what: 'MONITOR' | 'MEDIA') {
    super(what === 'MONITOR' ? 'Monitor não permitido neste servidor' : 'Telegram não permitido neste servidor');
    this.name = 'JuniperDdosControlNotPermittedError';
  }
}

export class JuniperDdosResendError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'MEDIA_OFF' | 'NOT_RESENDABLE',
    message: string,
  ) {
    super(message);
    this.name = 'JuniperDdosResendError';
  }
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
  /** A falha atual já está no histórico (também true se sobrou aberta de antes do restart). */
  private failureRecorded = false;
  /** Falha aberta no banco ainda não verificada neste processo. */
  private failureLoaded = false;
  private readonly dispatcher: JuniperDdosNotificationDispatcher;

  constructor(private readonly deps: JuniperDdosMonitorDependencies) {
    this.dispatcher = new JuniperDdosNotificationDispatcher({
      store: deps.store,
      transport: deps.transport,
      mediaEnabled: async () => this.effective(await deps.store.control()).media,
      ...(deps.markNotified ? { onSent: deps.markNotified } : {}),
      now: () => this.now(),
      ...(deps.log ? { log: deps.log } : {}),
    });
    // Ouve TODAS as coletas (agendadas e manuais); processa em série.
    deps.liberar.onCollection((outcome) => this.enqueue(outcome));
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private effective(control: JuniperDdosMonitorControlDto): { monitor: boolean; media: boolean } {
    return {
      monitor: this.deps.config.enabled && control.monitorEnabled,
      media: this.deps.config.mediaEnabled && control.mediaEnabled,
    };
  }

  /** Agenda o relógio se o ENV permitir. Cada disparo consulta a chave: desligada = nenhum SSH. */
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

  /** Um ciclo agendado: pede a coleta (o processamento chega pelo ouvinte) e depois trata a fila de saída. */
  async tick(): Promise<void> {
    if (this.ticking) {
      // Ciclo anterior ainda rodando (SSH lento, banco lento): não empilha outro.
      this.skippedTicks++;
      return;
    }
    this.ticking = true;
    try {
      if (await this.monitorOn()) await this.deps.liberar.collectScheduled();
    } catch {
      // a consulta já registra a falha e notifica o ouvinte
    } finally {
      try {
        await this.queue;
        await this.dispatcher.run();
      } finally {
        this.ticking = false;
      }
    }
  }

  /** Banco fora = não coleta: sem estado anterior não há como comparar nem registrar. */
  private async monitorOn(): Promise<boolean> {
    try {
      return this.effective(await this.deps.store.control()).monitor;
    } catch (error) {
      this.warn('CONTROL_UNAVAILABLE', error);
      return false;
    }
  }

  private warn(outcome: string, error: unknown): void {
    this.deps.log?.warn(
      { event: 'juniper-ddos-monitor', outcome, error: error instanceof Error ? error.message.slice(0, 200) : 'erro' },
      'monitor ddos_liberar: operacao nao concluida',
    );
  }

  /** Disparos descartados porque o ciclo anterior ainda não tinha terminado. */
  get skipped(): number {
    return this.skippedTicks;
  }

  /** Aguarda o processamento pendente (testes e encerramento ordenado). */
  async idle(): Promise<void> {
    await this.queue;
    await this.dispatcher.run();
  }

  private enqueue(outcome: JuniperDdosLiberarCollectionOutcome): Promise<void> {
    this.queue = this.queue
      .then(() => this.process(outcome))
      .catch((error) => this.warn('PROCESSING_FAILED', error));
    return this.queue;
  }

  private async process(outcome: JuniperDdosLiberarCollectionOutcome): Promise<void> {
    if (!(await this.monitorOn())) return;
    if (!outcome.ok) {
      // Falha: coleta indisponível. Nada muda; nenhuma recuperação inferida.
      await this.collectionFailed(outcome.failure.code, new Date(outcome.failure.at));
      return;
    }
    const { collection } = outcome;
    await this.processCollection(collection);
    if (!collection.parse.complete) {
      await this.collectionFailed('OUTPUT_INCOMPLETE', new Date(collection.finishedAt));
      return;
    }
    this.lastValidCollectionAt = collection.finishedAt;
    await this.collectionRestored(new Date(collection.finishedAt));
  }

  private async loadOpenFailure(): Promise<void> {
    if (this.failureLoaded) return;
    const open = await this.deps.store.openCollectionFailure();
    this.failureLoaded = true;
    if (!open) return;
    this.failureRecorded = true;
    this.unavailableSince = open.at.toISOString();
  }

  private async collectionFailed(code: JuniperDdosLiberarErrorCode, at: Date): Promise<void> {
    this.consecutiveFailures++;
    this.unavailableSince ??= at.toISOString();
    this.lastFailureCode = code;
    await this.loadOpenFailure();
    if (this.failureRecorded) return;
    // Um registro por período de falha (repetições só contam), com o início real mesmo se o banco demorou a voltar.
    await this.deps.store.commit({
      states: [],
      events: [systemEvent({ id: this.newId(), kind: 'COLLECTION_UNAVAILABLE', observedAt: new Date(this.unavailableSince), detail: code })],
      notifications: [],
    });
    this.failureRecorded = true;
  }

  private async collectionRestored(at: Date): Promise<void> {
    await this.loadOpenFailure();
    if (this.failureRecorded) {
      await this.deps.store.commit({
        states: [],
        events: [systemEvent({ id: this.newId(), kind: 'COLLECTION_RESTORED', observedAt: at })],
        notifications: [],
      });
    }
    this.failureRecorded = false;
    this.consecutiveFailures = 0;
    this.unavailableSince = null;
    this.lastFailureCode = null;
  }

  private async processCollection(collection: JuniperDdosLiberarCollectionDto): Promise<void> {
    const { store } = this.deps;
    const observedAt = new Date(collection.finishedAt);
    const [previous, baselineAt, control] = await Promise.all([store.loadStates(), store.baselineAt(), store.control()]);
    const plan = planTransitions({
      previous,
      parse: collection.parse,
      observedAt,
      baselineEstablished: baselineAt !== null,
    });

    const traffic = plan.transitions.length > 0 ? await this.trafficByClient() : new Map<string, JuniperDdosLiberarTrafficRowDto>();
    const statesByClient = new Map(plan.nextStates.map((state) => [state.cliente, state]));
    const events: JuniperDdosNewEvent[] = [];
    const notifications: JuniperDdosNotificationRecord[] = [];

    // 1) Central (idempotente por cliente: se a gravação abaixo falhar, o próximo ciclo reencontra o mesmo alarme).
    for (const transition of plan.transitions) {
      const row = traffic.get(transition.cliente) ?? null;
      const { event, alarmId } = await this.handleTransition(transition, observedAt, row);
      events.push(event);
      const state = statesByClient.get(transition.cliente);
      if (state) state.alarmId = transition.kind === 'RECOVERY' ? null : (alarmId ?? state.alarmId);
      // Baseline: estado atual registrado SEM notificar (não é um evento novo e o início é desconhecido).
      if (transition.kind === 'ENTRY' || transition.kind === 'RECOVERY') {
        notifications.push(this.newNotification(transition, observedAt, row, event, this.effective(control).media));
      }
    }
    if (plan.baseline) events.push(systemEvent({ id: this.newId(), kind: 'BASELINE', observedAt }));

    // 2) Estado + eventos + fila de saída: tudo ou nada.
    await store.commit({ states: [...statesByClient.values()], events, notifications });
    await this.closeOrphanAlarms(plan.complete, statesByClient, plan.unknown, observedAt);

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

  /**
   * Alarme aberto para cliente que o estado GRAVADO diz não estar desviado (processo morreu ou banco caiu entre
   * abrir o alarme e gravar a entrada, e o cliente saiu antes do ciclo seguinte): fecha na Central, sem Telegram.
   */
  private async closeOrphanAlarms(
    complete: boolean,
    states: Map<string, JuniperDdosStoredState>,
    unknown: readonly string[],
    observedAt: Date,
  ): Promise<void> {
    const { alarms, config } = this.deps;
    if (!alarms || !complete) return;
    try {
      for (const open of await alarms.listOpen()) {
        if (!open.cliente || unknown.includes(open.cliente) || states.get(open.cliente)?.state === 'DIVERTED') continue;
        await alarms.resolve(open.id, {
          endedAt: observedAt,
          message: `${config.deviceLabel}: ${open.cliente} não está em mitigação (conferido em ${formatAlarmTime(observedAt)})`,
          recovery: {
            observedAt: observedAt.toISOString(),
            reason: states.get(open.cliente)?.present ? 'NORMAL' : 'NOT_LISTED',
            toSituacao: states.get(open.cliente)?.situacao ?? null,
            rxBps: null,
            txBps: null,
            sampleAt: null,
            eventId: '',
          },
        });
      }
    } catch (error) {
      this.warn('ORPHAN_ALARM_CHECK_FAILED', error);
    }
  }

  private newNotification(
    transition: JuniperDdosTransition,
    observedAt: Date,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
    event: JuniperDdosNewEvent,
    media: boolean,
  ): JuniperDdosNotificationRecord {
    const { config } = this.deps;
    const now = this.now();
    return {
      id: this.newId(),
      eventId: event.id,
      kind: transition.kind === 'RECOVERY' ? 'RECOVERY' : 'ENTRY',
      cliente: transition.cliente,
      status: media ? 'PENDING' : 'MEDIA_OFF',
      alarm: notificationAlarm({
        transition,
        observedAt,
        traffic,
        deviceId: config.deviceId,
        deviceLabel: config.deviceLabel,
        severity: config.severity,
        eventId: event.id,
        alarmId: event.alarmId,
      }),
      attempts: 0,
      nextAttemptAt: now,
      expiresAt: new Date(now.getTime() + NOTIFICATION_TTL_MS),
      lastAttemptAt: null,
      sentAt: null,
      httpStatus: null,
      error: null,
      resentBy: null,
      createdAt: now,
    };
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
  ): Promise<{ event: JuniperDdosNewEvent; alarmId: string | null }> {
    const eventId = this.newId();
    const anchor = traffic?.match === 'MATCHED' && traffic.snmpInterface ? traffic.snmpInterface : null;
    const { alarmId, alertStatus } =
      transition.kind === 'RECOVERY'
        ? await this.resolveAlarm(transition, observedAt, eventId, traffic)
        : await this.openAlarm(transition, observedAt, eventId, anchor?.id ?? null, traffic);
    return {
      alarmId,
      event: {
        id: eventId,
        kind: transition.kind,
        cliente: transition.cliente,
        interfaces: transition.interfaces,
        modo: transition.modo,
        fromSituacao: transition.fromSituacao,
        toSituacao: transition.toSituacao,
        reason: transition.reason,
        observedAt,
        previousObservedAt: transition.previousObservedAt,
        snmpInterfaceId: anchor?.id ?? null,
        snmpInterfaceName: anchor?.name ?? null,
        rxBps: traffic?.rxBps ?? null,
        txBps: traffic?.txBps ?? null,
        sampleAt: traffic?.sampleAt ? new Date(traffic.sampleAt) : null,
        alarmId,
        alertStatus,
        detail: null,
        actor: null,
      },
    };
  }

  private async openAlarm(
    transition: JuniperDdosTransition,
    observedAt: Date,
    eventId: string,
    interfaceId: string | null,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
  ): Promise<{ alarmId: string | null; alertStatus: JuniperDdosMitigationAlertStatus }> {
    const { alarms, config } = this.deps;
    if (!alarms) return { alarmId: null, alertStatus: 'CENTRAL_OFF' };
    // Sem interface SNMP não há âncora para a tabela Alarm: fica o evento, o painel e o Telegram.
    if (!config.deviceId || !interfaceId) return { alarmId: null, alertStatus: 'NO_ALARM_ANCHOR' };
    const metadata: JuniperDdosAlarmMetadata = {
      source: 'JUNIPER_DDOS_LIBERAR',
      cliente: transition.cliente,
      interfaces: transition.interfaces,
      modo: transition.modo,
      fromSituacao: transition.fromSituacao,
      toSituacao: transition.toSituacao ?? '',
      observedAt: observedAt.toISOString(),
      baseline: transition.kind === 'BASELINE_DIVERTED',
      snmpInterfaceName: traffic?.snmpInterface?.name ?? null,
      rxBps: traffic?.rxBps ?? null,
      txBps: traffic?.txBps ?? null,
      sampleAt: traffic?.sampleAt ?? null,
      eventId,
    };
    const opened = await alarms.openOrGet({
      deviceId: config.deviceId,
      interfaceId,
      cliente: transition.cliente,
      severity: config.severity,
      message: centralMessage(transition, observedAt, traffic, config.deviceLabel),
      currentValue: alarmRxMbps(traffic?.rxBps),
      metadata,
      startedAt: observedAt,
    });
    if (!opened) return { alarmId: null, alertStatus: 'NO_ALARM_ANCHOR' };
    return { alarmId: opened.alarm.id, alertStatus: opened.created ? 'ALARM_OPENED' : 'ALARM_ALREADY_OPEN' };
  }

  private async resolveAlarm(
    transition: JuniperDdosTransition,
    observedAt: Date,
    eventId: string,
    traffic: JuniperDdosLiberarTrafficRowDto | null,
  ): Promise<{ alarmId: string | null; alertStatus: JuniperDdosMitigationAlertStatus }> {
    const { alarms, config } = this.deps;
    if (!alarms) return { alarmId: null, alertStatus: 'CENTRAL_OFF' };
    const open = transition.alarmId ? null : await alarms.findOpen(transition.cliente);
    const targetId = transition.alarmId ?? open?.id ?? null;
    if (!targetId) return { alarmId: null, alertStatus: 'NO_OPEN_ALARM' };
    const resolved = await alarms.resolve(targetId, {
      endedAt: observedAt,
      message: centralMessage(transition, observedAt, traffic, config.deviceLabel),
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
    return { alarmId: targetId, alertStatus: resolved ? 'ALARM_RESOLVED' : 'NO_OPEN_ALARM' };
  }

  private newId(): string {
    return this.deps.newId?.() ?? `jdm_${randomUUID()}`;
  }

  // -------------------------------------------------------------------------
  // Chaves operacionais e reenvio (ADMIN; a rota confere o papel)
  // -------------------------------------------------------------------------

  /** Liga/desliga monitor e Telegram, cada um por si. Ligar exige permissão do ENV; desligar sempre pode. */
  async setControl(
    patch: { monitorEnabled?: boolean | undefined; mediaEnabled?: boolean | undefined },
    username: string,
  ): Promise<JuniperDdosMonitorStatusDto> {
    const { config, store } = this.deps;
    if (patch.monitorEnabled === true && !config.enabled) throw new JuniperDdosControlNotPermittedError('MONITOR');
    if (patch.mediaEnabled === true && !config.mediaEnabled) throw new JuniperDdosControlNotPermittedError('MEDIA');
    const current = await store.control();
    const next = {
      monitorEnabled: patch.monitorEnabled ?? current.monitorEnabled,
      mediaEnabled: patch.mediaEnabled ?? current.mediaEnabled,
    };
    const now = this.now();
    const events: JuniperDdosNewEvent[] = [];
    if (next.monitorEnabled !== current.monitorEnabled) {
      events.push(systemEvent({ id: this.newId(), kind: next.monitorEnabled ? 'MONITOR_ON' : 'MONITOR_OFF', observedAt: now, actor: username }));
    }
    if (next.mediaEnabled !== current.mediaEnabled) {
      events.push(systemEvent({ id: this.newId(), kind: next.mediaEnabled ? 'MEDIA_ON' : 'MEDIA_OFF', observedAt: now, actor: username }));
    }
    if (events.length > 0) {
      await store.setControl({ ...next, updatedAt: now, updatedBy: username }, events);
      this.deps.log?.info(
        { event: 'juniper-ddos-monitor', control: next, actor: username },
        'monitor ddos_liberar: chave operacional alterada',
      );
      // Telegram desligado: tira da fila o que ainda não saiu, agora.
      await this.dispatcher.run();
    }
    return this.status();
  }

  /** Reenvio controlado de UMA notificação não entregue (ou de entrega incerta). */
  async resend(id: string, username: string): Promise<JuniperDdosNotificationDto> {
    const { store } = this.deps;
    if (!this.effective(await store.control()).media) throw new JuniperDdosResendError('MEDIA_OFF', 'Telegram desligado: nada é enviado');
    const now = this.now();
    if (!(await store.requeueNotification(id, { at: now, expiresAt: new Date(now.getTime() + RESEND_TTL_MS), by: username }))) {
      const found = await store.findNotification(id);
      throw found
        ? new JuniperDdosResendError('NOT_RESENDABLE', `Notificação em ${found.status} não pode ser reenviada`)
        : new JuniperDdosResendError('NOT_FOUND', 'Notificação não encontrada');
    }
    this.deps.log?.info({ event: 'juniper-ddos-notification', id, actor: username }, 'notificacao juniper: reenvio pedido');
    await this.dispatcher.run();
    const after = await store.findNotification(id);
    if (!after) throw new JuniperDdosResendError('NOT_FOUND', 'Notificação não encontrada');
    return after;
  }

  async events(limit: number, before?: Date) {
    return this.deps.store.listRecentEvents(limit, before);
  }

  async status(): Promise<JuniperDdosMonitorStatusDto> {
    const { config, store } = this.deps;
    const [control, baselineAt, states, recentEvents, openFailure, consult] = await Promise.all([
      store.control().catch(() => null),
      store.baselineAt().catch(() => null),
      store.loadStates().catch(() => []),
      store.listRecentEvents(20).catch(() => []),
      store.openCollectionFailure().catch(() => null),
      this.deps.liberar.status?.().catch(() => null) ?? null,
    ]);
    const effective = control ? this.effective(control) : { monitor: false, media: false };
    const unavailableSince = this.unavailableSince ?? (this.failureLoaded ? null : (openFailure?.at.toISOString() ?? null));
    const lastSeen = states.reduce<string | null>((latest, item) => {
      const seen = item.lastSeenAt.toISOString();
      return latest === null || seen > latest ? seen : latest;
    }, null);
    const lastValidCollectionAt = this.lastValidCollectionAt ?? lastSeen;
    const state: JuniperDdosMonitorStatusDto['state'] = !config.enabled
      ? 'DISABLED'
      : control === null
        ? 'CONTROL_UNAVAILABLE'
        : !effective.monitor
          ? 'DISABLED'
          : consult?.state === 'BLOCKED'
            ? 'BLOCKED'
            : unavailableSince
              ? 'COLLECTION_UNAVAILABLE'
              : baselineAt
                ? 'OK'
                : 'WAITING_BASELINE';
    // Desviado ainda sem a ausência confirmada continua visível.
    const listed = states
      .filter((item) => item.present || item.state === 'DIVERTED')
      .sort((a, b) => a.cliente.localeCompare(b.cliente));
    return {
      state,
      enabled: effective.monitor,
      permitted: { monitor: config.enabled, media: config.mediaEnabled },
      centralEnabled: this.deps.alarms !== null,
      control,
      intervalSeconds: Math.round(config.intervalMs / 1_000),
      mediaEnabled: effective.media,
      baselineAt: baselineAt?.toISOString() ?? null,
      lastValidCollectionAt,
      unavailableSince,
      lastFailureCode: this.lastFailureCode ?? (unavailableSince ? ((openFailure?.code as JuniperDdosLiberarErrorCode | undefined) ?? null) : null),
      consecutiveFailures: this.consecutiveFailures,
      skippedCycles: this.skippedTicks,
      divertedClients: listed.filter((item) => item.state === 'DIVERTED').map((item) => item.cliente),
      clients: listed.map((item) => ({
        cliente: item.cliente,
        interfaces: [...item.interfaces],
        modo: item.modo,
        situacao: item.situacao,
        diverted: item.state === 'DIVERTED',
        lastSeenAt: item.lastSeenAt.toISOString(),
        changedAt: item.lastChangedAt.toISOString(),
        startKnown: item.startKnown,
      })),
      recentEvents,
    };
  }
}

/** Padrão: 60 s (60 sessões SSH/hora no MX204). */
export const DEFAULT_MONITOR_INTERVAL_SECONDS = 60;

const SEVERITIES: readonly AlarmSeverity[] = ['CRITICAL', 'MAJOR', 'WARNING', 'INFO'];

/**
 * Configuração do monitor (valores inválidos voltam ao padrão, com motivo no log):
 *  - DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=true          PERMITE o monitor (padrão: não). Ligar é na chave operacional;
 *  - DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS     15..3600 (padrão 60);
 *  - DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY               CRITICAL|MAJOR|WARNING|INFO (padrão MAJOR);
 *  - DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED=true     PERMITE o Telegram (padrão: não). Ligar é na chave operacional.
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
