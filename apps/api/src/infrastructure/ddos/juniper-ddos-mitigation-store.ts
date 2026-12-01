import {
  JUNIPER_DDOS_RESENDABLE_STATUSES,
  type Alarm,
  type JuniperDdosMitigationAlertStatus,
  type JuniperDdosMitigationEventDto,
  type JuniperDdosMitigationEventKind,
  type JuniperDdosMonitorControlDto,
  type JuniperDdosNotificationDto,
  type JuniperDdosNotificationStatus,
} from '@gmj/shared';
import type { Prisma, PrismaClient } from '../../generated/prisma/index.js';
import type { JuniperDdosStoredState } from './juniper-ddos-mitigation-transitions';

/**
 * Persistência do monitor de mitigação Juniper: última observação VÁLIDA por
 * cliente, eventos, fila de saída das notificações e chaves operacionais.
 * Tabelas próprias (migration `20261201120000_juniper_ddos_mitigation_monitor`),
 * sem FK para Alarm/Device.
 *
 * `commit` grava estados, eventos e notificações de uma coleta na MESMA
 * transação: ou tudo vale, ou a próxima coleta detecta a transição de novo.
 * Por isso não há evento repetido nem notificação perdida se o banco cair no meio.
 */

export interface JuniperDdosNewEvent {
  id: string;
  kind: JuniperDdosMitigationEventKind;
  cliente: string;
  interfaces: string[];
  modo: string | null;
  fromSituacao: string | null;
  toSituacao: string | null;
  reason: 'NORMAL' | 'NOT_LISTED' | null;
  observedAt: Date;
  previousObservedAt: Date | null;
  snmpInterfaceId: string | null;
  snmpInterfaceName: string | null;
  rxBps: number | null;
  txBps: number | null;
  sampleAt: Date | null;
  alarmId: string | null;
  alertStatus: JuniperDdosMitigationAlertStatus;
  detail: string | null;
  actor: string | null;
}

/** Evento sem cliente (baseline, falha/retorno de coleta, chaves operacionais). */
export function systemEvent(
  input: Pick<JuniperDdosNewEvent, 'id' | 'kind' | 'observedAt'> & Partial<Pick<JuniperDdosNewEvent, 'detail' | 'actor'>>,
): JuniperDdosNewEvent {
  return {
    cliente: '',
    interfaces: [],
    modo: null,
    fromSituacao: null,
    toSituacao: null,
    reason: null,
    previousObservedAt: null,
    snmpInterfaceId: null,
    snmpInterfaceName: null,
    rxBps: null,
    txBps: null,
    sampleAt: null,
    alarmId: null,
    alertStatus: 'NONE',
    detail: null,
    actor: null,
    ...input,
  };
}

export interface JuniperDdosNotificationRecord {
  id: string;
  eventId: string;
  kind: 'ENTRY' | 'RECOVERY';
  cliente: string;
  status: JuniperDdosNotificationStatus;
  /** Alarme de exibição entregue ao transporte existente. */
  alarm: Alarm;
  attempts: number;
  nextAttemptAt: Date;
  expiresAt: Date;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
  httpStatus: number | null;
  error: string | null;
  resentBy: string | null;
  createdAt: Date;
}

export interface JuniperDdosCommit {
  states: readonly JuniperDdosStoredState[];
  events: readonly JuniperDdosNewEvent[];
  notifications: readonly JuniperDdosNotificationRecord[];
}

export interface JuniperDdosNotificationResult {
  status: JuniperDdosNotificationStatus;
  nextAttemptAt?: Date;
  sentAt?: Date | null;
  httpStatus?: number | null;
  error?: string | null;
}

export interface JuniperDdosControlWrite {
  monitorEnabled: boolean;
  mediaEnabled: boolean;
  updatedAt: Date;
  updatedBy: string;
}

export interface JuniperDdosMitigationStore {
  loadStates(): Promise<JuniperDdosStoredState[]>;
  commit(input: JuniperDdosCommit): Promise<void>;
  listRecentEvents(limit: number, before?: Date): Promise<JuniperDdosMitigationEventDto[]>;
  /** Horário do marco BASELINE (primeira coleta válida); null = ainda não houve. */
  baselineAt(): Promise<Date | null>;
  /** Falha de coleta ainda aberta (COLLECTION_UNAVAILABLE sem COLLECTION_RESTORED). */
  openCollectionFailure(): Promise<{ at: Date; code: string | null } | null>;

  control(): Promise<JuniperDdosMonitorControlDto>;
  setControl(control: JuniperDdosControlWrite, events: readonly JuniperDdosNewEvent[]): Promise<void>;

  /** Não finalizadas, mais antigas primeiro (a ordem por cliente importa: entrada antes da saída). */
  unfinishedNotifications(): Promise<JuniperDdosNotificationRecord[]>;
  /** PENDING/FAILED → SENDING. `false` = outro já pegou ou mudou de estado. */
  claimNotification(id: string, at: Date): Promise<boolean>;
  finishNotification(
    id: string,
    from: JuniperDdosNotificationStatus,
    result: JuniperDdosNotificationResult,
  ): Promise<boolean>;
  /** Reenvio pedido por ADMIN: só a partir dos estados reenviáveis. */
  requeueNotification(id: string, input: { at: Date; expiresAt: Date; by: string }): Promise<boolean>;
  findNotification(id: string): Promise<JuniperDdosNotificationDto | null>;
}

const UNFINISHED: JuniperDdosNotificationStatus[] = ['PENDING', 'FAILED', 'SENDING'];
const NO_CONTROL: JuniperDdosMonitorControlDto = {
  monitorEnabled: false,
  mediaEnabled: false,
  updatedAt: null,
  updatedBy: null,
};

function notificationDto(row: Omit<JuniperDdosNotificationRecord, 'alarm'>): JuniperDdosNotificationDto {
  return {
    id: row.id,
    eventId: row.eventId,
    kind: row.kind,
    cliente: row.cliente,
    status: row.status,
    attempts: row.attempts,
    createdAt: row.createdAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    nextAttemptAt: row.status === 'PENDING' || row.status === 'FAILED' ? row.nextAttemptAt.toISOString() : null,
    sentAt: row.sentAt?.toISOString() ?? null,
    httpStatus: row.httpStatus,
    error: row.error,
    resentBy: row.resentBy,
  };
}

function toDto(event: JuniperDdosNewEvent, notification: JuniperDdosNotificationDto | null): JuniperDdosMitigationEventDto {
  return {
    id: event.id,
    kind: event.kind,
    cliente: event.cliente,
    interfaces: [...event.interfaces],
    modo: event.modo,
    fromSituacao: event.fromSituacao,
    toSituacao: event.toSituacao,
    reason: event.reason,
    observedAt: event.observedAt.toISOString(),
    previousObservedAt: event.previousObservedAt?.toISOString() ?? null,
    snmpInterfaceName: event.snmpInterfaceName,
    rxBps: event.rxBps,
    txBps: event.txBps,
    sampleAt: event.sampleAt?.toISOString() ?? null,
    alarmId: event.alarmId,
    alertStatus: event.alertStatus,
    detail: event.detail,
    actor: event.actor,
    notification,
  };
}

/** Implementação em memória (testes e DEMO). Não sobrevive a restart. */
export class InMemoryJuniperDdosMitigationStore implements JuniperDdosMitigationStore {
  readonly states = new Map<string, JuniperDdosStoredState>();
  readonly events: JuniperDdosNewEvent[] = [];
  readonly notifications: JuniperDdosNotificationRecord[] = [];
  controlRow: JuniperDdosMonitorControlDto = { ...NO_CONTROL };
  /** Testes: simula o banco fora do ar. */
  down = false;
  /** Testes: falha só as próximas N gravações de coleta. */
  failNextCommits = 0;

  private check(): void {
    if (this.down) throw new Error('banco indisponível');
  }

  async loadStates(): Promise<JuniperDdosStoredState[]> {
    this.check();
    return [...this.states.values()].map((state) => ({ ...state, interfaces: [...state.interfaces] }));
  }

  async commit(input: JuniperDdosCommit): Promise<void> {
    this.check();
    if (this.failNextCommits > 0) {
      this.failNextCommits--;
      throw new Error('banco indisponível');
    }
    for (const notification of input.notifications) {
      if (this.notifications.some((row) => row.eventId === notification.eventId)) throw new Error('eventId duplicado');
    }
    for (const state of input.states) this.states.set(state.cliente, { ...state, interfaces: [...state.interfaces] });
    for (const event of input.events) this.events.push({ ...event, interfaces: [...event.interfaces] });
    for (const notification of input.notifications) this.notifications.push({ ...notification });
  }

  async listRecentEvents(limit: number, before?: Date): Promise<JuniperDdosMitigationEventDto[]> {
    this.check();
    return this.events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => !before || event.observedAt < before)
      .sort((a, b) => b.event.observedAt.getTime() - a.event.observedAt.getTime() || b.index - a.index)
      .slice(0, limit)
      .map(({ event }) => {
        const row = this.notifications.find((item) => item.eventId === event.id);
        return toDto(event, row ? notificationDto(row) : null);
      });
  }

  async baselineAt(): Promise<Date | null> {
    this.check();
    const baseline = this.events.filter((event) => event.kind === 'BASELINE');
    return baseline.length ? new Date(Math.min(...baseline.map((event) => event.observedAt.getTime()))) : null;
  }

  async openCollectionFailure(): Promise<{ at: Date; code: string | null } | null> {
    this.check();
    const last = this.events.filter((event) => event.kind.startsWith('COLLECTION_')).at(-1);
    return last?.kind === 'COLLECTION_UNAVAILABLE' ? { at: last.observedAt, code: last.detail } : null;
  }

  async control(): Promise<JuniperDdosMonitorControlDto> {
    this.check();
    return { ...this.controlRow };
  }

  async setControl(control: JuniperDdosControlWrite, events: readonly JuniperDdosNewEvent[]): Promise<void> {
    this.check();
    this.controlRow = { ...control, updatedAt: control.updatedAt.toISOString() };
    this.events.push(...events);
  }

  async unfinishedNotifications(): Promise<JuniperDdosNotificationRecord[]> {
    this.check();
    return this.notifications.filter((row) => UNFINISHED.includes(row.status)).map((row) => ({ ...row }));
  }

  async claimNotification(id: string, at: Date): Promise<boolean> {
    this.check();
    const row = this.notifications.find((item) => item.id === id && (item.status === 'PENDING' || item.status === 'FAILED'));
    if (!row) return false;
    Object.assign(row, { status: 'SENDING', attempts: row.attempts + 1, lastAttemptAt: at });
    return true;
  }

  async finishNotification(
    id: string,
    from: JuniperDdosNotificationStatus,
    result: JuniperDdosNotificationResult,
  ): Promise<boolean> {
    this.check();
    const row = this.notifications.find((item) => item.id === id && item.status === from);
    if (!row) return false;
    Object.assign(row, result);
    return true;
  }

  async requeueNotification(id: string, input: { at: Date; expiresAt: Date; by: string }): Promise<boolean> {
    this.check();
    const row = this.notifications.find(
      (item) => item.id === id && (JUNIPER_DDOS_RESENDABLE_STATUSES as readonly string[]).includes(item.status),
    );
    if (!row) return false;
    Object.assign(row, { status: 'PENDING', nextAttemptAt: input.at, expiresAt: input.expiresAt, resentBy: input.by, error: null });
    return true;
  }

  async findNotification(id: string): Promise<JuniperDdosNotificationDto | null> {
    this.check();
    const row = this.notifications.find((item) => item.id === id);
    return row ? notificationDto(row) : null;
  }
}

type StoreClient = Pick<
  PrismaClient,
  | 'juniperDdosMitigationState'
  | 'juniperDdosMitigationEvent'
  | 'juniperDdosNotification'
  | 'juniperDdosMonitorControl'
  | '$transaction'
>;

const CONTROL_ID = 'default';

interface NotificationRow {
  id: string;
  eventId: string;
  kind: string;
  cliente: string;
  status: string;
  alarm: unknown;
  attempts: number;
  nextAttemptAt: Date;
  expiresAt: Date;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
  httpStatus: number | null;
  error: string | null;
  resentBy: string | null;
  createdAt: Date;
}

function toRecord(row: NotificationRow): JuniperDdosNotificationRecord {
  return {
    id: row.id,
    eventId: row.eventId,
    kind: row.kind === 'RECOVERY' ? 'RECOVERY' : 'ENTRY',
    cliente: row.cliente,
    status: row.status as JuniperDdosNotificationStatus,
    alarm: row.alarm as Alarm,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    expiresAt: row.expiresAt,
    lastAttemptAt: row.lastAttemptAt,
    sentAt: row.sentAt,
    httpStatus: row.httpStatus,
    error: row.error,
    resentBy: row.resentBy,
    createdAt: row.createdAt,
  };
}

export class PrismaJuniperDdosMitigationStore implements JuniperDdosMitigationStore {
  constructor(private readonly prisma: StoreClient) {}

  async loadStates(): Promise<JuniperDdosStoredState[]> {
    const rows = await this.prisma.juniperDdosMitigationState.findMany();
    return rows.map((row) => ({
      cliente: row.cliente,
      interfaces: row.interfaces,
      modo: row.modo,
      situacao: row.situacao,
      state: row.state === 'DIVERTED' ? 'DIVERTED' : 'NORMAL',
      present: row.present,
      firstSeenAt: row.firstSeenAt,
      lastSeenAt: row.lastSeenAt,
      lastChangedAt: row.lastChangedAt,
      startKnown: row.startKnown,
      alarmId: row.alarmId,
    }));
  }

  async commit(input: JuniperDdosCommit): Promise<void> {
    const operations: Prisma.PrismaPromise<unknown>[] = [];
    for (const state of input.states) {
      const data = {
        interfaces: state.interfaces,
        modo: state.modo,
        situacao: state.situacao,
        state: state.state,
        present: state.present,
        firstSeenAt: state.firstSeenAt,
        lastSeenAt: state.lastSeenAt,
        lastChangedAt: state.lastChangedAt,
        startKnown: state.startKnown,
        alarmId: state.alarmId,
      };
      operations.push(
        this.prisma.juniperDdosMitigationState.upsert({
          where: { cliente: state.cliente },
          create: { cliente: state.cliente, ...data },
          update: data,
        }),
      );
    }
    for (const event of input.events) {
      operations.push(this.prisma.juniperDdosMitigationEvent.create({ data: { ...event } }));
    }
    for (const notification of input.notifications) {
      operations.push(
        this.prisma.juniperDdosNotification.create({
          data: { ...notification, alarm: notification.alarm as unknown as Prisma.InputJsonValue },
        }),
      );
    }
    if (operations.length > 0) await this.prisma.$transaction(operations);
  }

  async listRecentEvents(limit: number, before?: Date): Promise<JuniperDdosMitigationEventDto[]> {
    const rows = await this.prisma.juniperDdosMitigationEvent.findMany({
      ...(before ? { where: { observedAt: { lt: before } } } : {}),
      orderBy: [{ observedAt: 'desc' }, { createdAt: 'desc' }],
      take: Math.max(1, Math.min(limit, 200)),
    });
    const notifications = rows.length
      ? await this.prisma.juniperDdosNotification.findMany({ where: { eventId: { in: rows.map((row) => row.id) } } })
      : [];
    const byEvent = new Map(notifications.map((row) => [row.eventId, notificationDto(toRecord(row))]));
    return rows.map((row) =>
      toDto(
        {
          ...row,
          kind: row.kind as JuniperDdosMitigationEventKind,
          reason: row.reason === 'NORMAL' || row.reason === 'NOT_LISTED' ? row.reason : null,
          alertStatus: row.alertStatus as JuniperDdosMitigationAlertStatus,
        },
        byEvent.get(row.id) ?? null,
      ),
    );
  }

  async baselineAt(): Promise<Date | null> {
    const row = await this.prisma.juniperDdosMitigationEvent.findFirst({
      where: { kind: 'BASELINE' },
      orderBy: { observedAt: 'asc' },
      select: { observedAt: true },
    });
    return row?.observedAt ?? null;
  }

  async openCollectionFailure(): Promise<{ at: Date; code: string | null } | null> {
    const row = await this.prisma.juniperDdosMitigationEvent.findFirst({
      where: { kind: { in: ['COLLECTION_UNAVAILABLE', 'COLLECTION_RESTORED'] } },
      orderBy: [{ observedAt: 'desc' }, { createdAt: 'desc' }],
      select: { kind: true, observedAt: true, detail: true },
    });
    return row?.kind === 'COLLECTION_UNAVAILABLE' ? { at: row.observedAt, code: row.detail } : null;
  }

  async control(): Promise<JuniperDdosMonitorControlDto> {
    const row = await this.prisma.juniperDdosMonitorControl.findUnique({ where: { id: CONTROL_ID } });
    if (!row) return { ...NO_CONTROL };
    return {
      monitorEnabled: row.monitorEnabled,
      mediaEnabled: row.mediaEnabled,
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: row.updatedBy,
    };
  }

  async setControl(control: JuniperDdosControlWrite, events: readonly JuniperDdosNewEvent[]): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.juniperDdosMonitorControl.upsert({
        where: { id: CONTROL_ID },
        create: { id: CONTROL_ID, ...control },
        update: control,
      }),
      ...events.map((event) => this.prisma.juniperDdosMitigationEvent.create({ data: { ...event } })),
    ]);
  }

  async unfinishedNotifications(): Promise<JuniperDdosNotificationRecord[]> {
    const rows = await this.prisma.juniperDdosNotification.findMany({
      where: { status: { in: UNFINISHED } },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return rows.map(toRecord);
  }

  async claimNotification(id: string, at: Date): Promise<boolean> {
    const claimed = await this.prisma.juniperDdosNotification.updateMany({
      where: { id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'SENDING', attempts: { increment: 1 }, lastAttemptAt: at },
    });
    return claimed.count === 1;
  }

  async finishNotification(
    id: string,
    from: JuniperDdosNotificationStatus,
    result: JuniperDdosNotificationResult,
  ): Promise<boolean> {
    const updated = await this.prisma.juniperDdosNotification.updateMany({
      where: { id, status: from },
      data: { ...result },
    });
    return updated.count === 1;
  }

  async requeueNotification(id: string, input: { at: Date; expiresAt: Date; by: string }): Promise<boolean> {
    const updated = await this.prisma.juniperDdosNotification.updateMany({
      where: { id, status: { in: [...JUNIPER_DDOS_RESENDABLE_STATUSES] } },
      data: { status: 'PENDING', nextAttemptAt: input.at, expiresAt: input.expiresAt, resentBy: input.by, error: null },
    });
    return updated.count === 1;
  }

  async findNotification(id: string): Promise<JuniperDdosNotificationDto | null> {
    const row = await this.prisma.juniperDdosNotification.findUnique({ where: { id } });
    return row ? notificationDto(toRecord(row)) : null;
  }
}
