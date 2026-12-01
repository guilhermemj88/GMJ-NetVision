import type {
  JuniperDdosMitigationAlertStatus,
  JuniperDdosMitigationEventDto,
  JuniperDdosMitigationEventKind,
} from '@gmj/shared';
import type { PrismaClient } from '../../generated/prisma/index.js';
import type { JuniperDdosStoredState } from './juniper-ddos-mitigation-transitions';

/**
 * Persistência do monitor de mitigação Juniper: última observação VÁLIDA por
 * cliente e os eventos detectados. Tabelas próprias (migration
 * `20261125000000_juniper_ddos_mitigation_monitor`), sem FK para Alarm/Device.
 */

export interface JuniperDdosNewEvent {
  id: string;
  kind: JuniperDdosMitigationEventKind;
  cliente: string;
  interfaces: string[];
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
}

export interface JuniperDdosMitigationStore {
  loadStates(): Promise<JuniperDdosStoredState[]>;
  /** Grava (upsert) o conjunto completo de estados calculado na coleta. */
  saveStates(states: readonly JuniperDdosStoredState[]): Promise<void>;
  recordEvent(event: JuniperDdosNewEvent): Promise<void>;
  listRecentEvents(limit: number): Promise<JuniperDdosMitigationEventDto[]>;
  /** Horário do marco BASELINE (primeira coleta válida); null = ainda não houve. */
  baselineAt(): Promise<Date | null>;
}

function toDto(event: JuniperDdosNewEvent): JuniperDdosMitigationEventDto {
  return {
    id: event.id,
    kind: event.kind,
    cliente: event.cliente,
    interfaces: [...event.interfaces],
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
  };
}

/** Implementação em memória (testes e DEMO). Não sobrevive a restart. */
export class InMemoryJuniperDdosMitigationStore implements JuniperDdosMitigationStore {
  readonly states = new Map<string, JuniperDdosStoredState>();
  readonly events: JuniperDdosNewEvent[] = [];

  async loadStates(): Promise<JuniperDdosStoredState[]> {
    return [...this.states.values()].map((state) => ({ ...state, interfaces: [...state.interfaces] }));
  }

  async saveStates(states: readonly JuniperDdosStoredState[]): Promise<void> {
    for (const state of states) this.states.set(state.cliente, { ...state, interfaces: [...state.interfaces] });
  }

  async recordEvent(event: JuniperDdosNewEvent): Promise<void> {
    this.events.push({ ...event, interfaces: [...event.interfaces] });
  }

  async listRecentEvents(limit: number): Promise<JuniperDdosMitigationEventDto[]> {
    return [...this.events]
      .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime())
      .slice(0, limit)
      .map(toDto);
  }

  async baselineAt(): Promise<Date | null> {
    const baseline = this.events.filter((event) => event.kind === 'BASELINE');
    return baseline.length ? new Date(Math.min(...baseline.map((event) => event.observedAt.getTime()))) : null;
  }
}

type StoreClient = Pick<PrismaClient, 'juniperDdosMitigationState' | 'juniperDdosMitigationEvent' | '$transaction'>;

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
      alarmId: row.alarmId,
    }));
  }

  async saveStates(states: readonly JuniperDdosStoredState[]): Promise<void> {
    if (states.length === 0) return;
    await this.prisma.$transaction(
      states.map((state) => {
        const data = {
          interfaces: state.interfaces,
          modo: state.modo,
          situacao: state.situacao,
          state: state.state,
          present: state.present,
          firstSeenAt: state.firstSeenAt,
          lastSeenAt: state.lastSeenAt,
          lastChangedAt: state.lastChangedAt,
          alarmId: state.alarmId,
        };
        return this.prisma.juniperDdosMitigationState.upsert({
          where: { cliente: state.cliente },
          create: { cliente: state.cliente, ...data },
          update: data,
        });
      }),
    );
  }

  async recordEvent(event: JuniperDdosNewEvent): Promise<void> {
    await this.prisma.juniperDdosMitigationEvent.create({ data: { ...event } });
  }

  async listRecentEvents(limit: number): Promise<JuniperDdosMitigationEventDto[]> {
    const rows = await this.prisma.juniperDdosMitigationEvent.findMany({
      orderBy: { observedAt: 'desc' },
      take: Math.max(1, Math.min(limit, 200)),
    });
    return rows.map((row) =>
      toDto({
        ...row,
        kind: row.kind as JuniperDdosMitigationEventKind,
        reason: row.reason === 'NORMAL' || row.reason === 'NOT_LISTED' ? row.reason : null,
        alertStatus: row.alertStatus as JuniperDdosMitigationAlertStatus,
      }),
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
}
