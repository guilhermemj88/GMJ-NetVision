import type { Alarm, AlarmSeverity, JuniperDdosAlarmMetadata } from '@gmj/shared';
import type { Prisma, PrismaClient } from '../../generated/prisma/index.js';

/**
 * Escrita dos alarmes JUNIPER_DDOS_MITIGATION na tabela `Alarm` (a mesma que a
 * Central de Alertas lê). Este adaptador SÓ cria/resolve alarmes desse tipo:
 * nunca toca alarmes de interface, regras, supressões ou o motor métrico
 * (que filtra pelos tipos métricos e por isso não vê este tipo).
 *
 * Fingerprint: tipo + `metricKey = ddos:<cliente>`. Há no máximo UM alarme
 * aberto por cliente — abrir de novo devolve o existente (sem duplicata).
 */

export const JUNIPER_DDOS_ALARM_TYPE = 'JUNIPER_DDOS_MITIGATION' as const;

export function juniperDdosAlarmKey(cliente: string): string {
  return `ddos:${cliente}`;
}

export interface JuniperDdosAlarmOpenInput {
  deviceId: string;
  interfaceId: string;
  cliente: string;
  severity: AlarmSeverity;
  message: string;
  /** RX (Mbps) da interface no momento da entrada, quando houver. */
  currentValue: number | null;
  metadata: JuniperDdosAlarmMetadata;
  startedAt: Date;
}

export interface JuniperDdosAlarmResolveInput {
  endedAt: Date;
  recovery: NonNullable<JuniperDdosAlarmMetadata['recovery']>;
  /** Texto da SAÍDA (substitui o da entrada: o n8n reexibe `message` no RESOLVED). */
  message?: string;
  /** RX (Mbps) no momento da saída. */
  currentValue?: number | null;
}

export interface JuniperDdosAlarmSink {
  openOrGet(input: JuniperDdosAlarmOpenInput): Promise<{ alarm: Alarm; created: boolean } | null>;
  findOpen(cliente: string): Promise<Alarm | null>;
  /** Resolve SÓ se ainda estiver aberto; devolve null se já estava resolvido/inexistente. */
  resolve(alarmId: string, input: JuniperDdosAlarmResolveInput): Promise<Alarm | null>;
  /** Alarmes deste tipo ainda sem notificação de abertura (retentativa de mídia). */
  listOpenUnnotified(): Promise<Alarm[]>;
  /** Alarmes deste tipo resolvidos e ainda sem notificação de resolução (desde `since`). */
  listResolvedUnnotified(since: Date): Promise<Alarm[]>;
}

type SinkClient = Pick<PrismaClient, 'alarm'>;

export class PrismaJuniperDdosAlarmSink implements JuniperDdosAlarmSink {
  constructor(
    private readonly prisma: SinkClient,
    /** Mapeamento para o DTO da Central (o mesmo do repositório de alarmes existente). */
    private readonly findById: (alarmId: string) => Promise<Alarm | null>,
  ) {}

  async findOpen(cliente: string): Promise<Alarm | null> {
    const row = await this.prisma.alarm.findFirst({
      where: { type: JUNIPER_DDOS_ALARM_TYPE, metricKey: juniperDdosAlarmKey(cliente), endedAt: null },
      orderBy: { startedAt: 'desc' },
      select: { id: true },
    });
    return row ? this.findById(row.id) : null;
  }

  async openOrGet(input: JuniperDdosAlarmOpenInput): Promise<{ alarm: Alarm; created: boolean } | null> {
    const existing = await this.findOpen(input.cliente);
    if (existing) return { alarm: existing, created: false };
    const row = await this.prisma.alarm.create({
      data: {
        deviceId: input.deviceId,
        interfaceId: input.interfaceId,
        type: JUNIPER_DDOS_ALARM_TYPE,
        severity: input.severity,
        startedAt: input.startedAt,
        message: input.message,
        metricKey: juniperDdosAlarmKey(input.cliente),
        currentValue: input.currentValue,
        unit: input.currentValue === null ? null : 'Mbps (RX)',
        metadata: { ddos: input.metadata } as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    const alarm = await this.findById(row.id);
    return alarm ? { alarm, created: true } : null;
  }

  async resolve(alarmId: string, input: JuniperDdosAlarmResolveInput): Promise<Alarm | null> {
    const row = await this.prisma.alarm.findFirst({
      where: { id: alarmId, type: JUNIPER_DDOS_ALARM_TYPE, endedAt: null },
      select: { id: true, metadata: true },
    });
    if (!row) return null;
    const metadata = (row.metadata as { ddos?: JuniperDdosAlarmMetadata } | null) ?? {};
    const updated = await this.prisma.alarm.updateMany({
      where: { id: row.id, endedAt: null },
      data: {
        endedAt: input.endedAt,
        ...(input.message !== undefined ? { message: input.message } : {}),
        ...(input.currentValue !== undefined
          ? { currentValue: input.currentValue, unit: input.currentValue === null ? null : 'Mbps (RX)' }
          : {}),
        metadata: {
          ...metadata,
          ...(metadata.ddos ? { ddos: { ...metadata.ddos, recovery: input.recovery } } : {}),
        } as unknown as Prisma.InputJsonValue,
      },
    });
    return updated.count === 1 ? this.findById(row.id) : null;
  }

  async listOpenUnnotified(): Promise<Alarm[]> {
    const rows = await this.prisma.alarm.findMany({
      where: { type: JUNIPER_DDOS_ALARM_TYPE, endedAt: null, notifiedAt: null },
      select: { id: true },
      take: 100,
    });
    return this.load(rows.map((row) => row.id));
  }

  async listResolvedUnnotified(since: Date): Promise<Alarm[]> {
    const rows = await this.prisma.alarm.findMany({
      where: { type: JUNIPER_DDOS_ALARM_TYPE, endedAt: { gte: since }, resolutionNotifiedAt: null },
      select: { id: true },
      take: 100,
    });
    return this.load(rows.map((row) => row.id));
  }

  private async load(ids: string[]): Promise<Alarm[]> {
    const alarms = await Promise.all(ids.map((id) => this.findById(id)));
    return alarms.filter((alarm): alarm is Alarm => alarm !== null);
  }
}

/** Implementação em memória para testes (mesma semântica de fingerprint/dedupe). */
export class InMemoryJuniperDdosAlarmSink implements JuniperDdosAlarmSink {
  readonly alarms: Alarm[] = [];
  private sequence = 0;

  async findOpen(cliente: string): Promise<Alarm | null> {
    return this.alarms.find((alarm) => alarm.metricKey === juniperDdosAlarmKey(cliente) && alarm.endedAt === null) ?? null;
  }

  async openOrGet(input: JuniperDdosAlarmOpenInput): Promise<{ alarm: Alarm; created: boolean } | null> {
    const existing = await this.findOpen(input.cliente);
    if (existing) return { alarm: existing, created: false };
    const alarm: Alarm = {
      id: `alarm-${++this.sequence}`,
      deviceId: input.deviceId,
      deviceName: 'VTA-MX204-BGP-01',
      interfaceId: input.interfaceId,
      interfaceName: input.metadata.snmpInterfaceName ?? '',
      interfaceLabel: input.metadata.snmpInterfaceName ?? '',
      ifIndex: 0,
      linkId: null,
      linkLabel: null,
      type: JUNIPER_DDOS_ALARM_TYPE,
      severity: input.severity,
      startedAt: input.startedAt.toISOString(),
      endedAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      message: input.message,
      metricKey: juniperDdosAlarmKey(input.cliente),
      currentValue: input.currentValue,
      unit: input.currentValue === null ? null : 'Mbps (RX)',
      notifiedAt: null,
      notifiedSeverity: null,
      resolutionNotifiedAt: null,
      metadata: { ddos: input.metadata },
    };
    this.alarms.push(alarm);
    return { alarm, created: true };
  }

  async resolve(alarmId: string, input: JuniperDdosAlarmResolveInput): Promise<Alarm | null> {
    const alarm = this.alarms.find((item) => item.id === alarmId && item.endedAt === null);
    if (!alarm) return null;
    alarm.endedAt = input.endedAt.toISOString();
    if (input.message !== undefined) alarm.message = input.message;
    if (input.currentValue !== undefined) {
      alarm.currentValue = input.currentValue;
      alarm.unit = input.currentValue === null ? null : 'Mbps (RX)';
    }
    if (alarm.metadata?.ddos) alarm.metadata = { ...alarm.metadata, ddos: { ...alarm.metadata.ddos, recovery: input.recovery } };
    return alarm;
  }

  async listOpenUnnotified(): Promise<Alarm[]> {
    return this.alarms.filter((alarm) => alarm.endedAt === null && !alarm.notifiedAt);
  }

  async listResolvedUnnotified(since: Date): Promise<Alarm[]> {
    return this.alarms.filter(
      (alarm) => alarm.endedAt !== null && Date.parse(alarm.endedAt) >= since.getTime() && !alarm.resolutionNotifiedAt,
    );
  }
}
