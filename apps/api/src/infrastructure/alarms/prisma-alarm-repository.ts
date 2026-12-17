import {
  alarmInterfaceLabel,
  formatAlarmDownSince,
  METRIC_ALARM_TYPES,
  type Alarm,
  type AlarmMetadata,
  type AlarmResolutionReason,
  type AlarmSeverity,
  type AlarmType,
  type MetricAlarmType,
} from '@gmj/shared';
import { Prisma, PrismaClient } from '../../generated/prisma/index.js';
import { prismaClient } from '../persistence/prisma-client.js';
import type {
  AlarmHistoryOptions,
  AlarmNotifiedPatch,
  AlarmOpenInput,
  AlarmReadFilter,
  AlarmRepository,
  MetricAlarmEscalationInput,
  MetricAlarmOpenInput,
} from './alarm-repository';

const alarmInclude = {
  device: { select: { id: true, name: true, displayName: true } },
  interface: { select: { id: true, name: true, alias: true, description: true, ifIndex: true } },
  link: { select: { id: true, label: true } },
} as const;

type AlarmRow = Awaited<ReturnType<PrismaClient['alarm']['findMany']>>[number] & {
  device: { id: string; name: string; displayName: string };
  interface: {
    id: string;
    name: string;
    alias: string | null;
    description: string | null;
    ifIndex: bigint | number | string;
  };
  link: { id: string; label: string | null } | null;
};

function toAlarm(row: AlarmRow): Alarm {
  const ifIndex = Number(row.interface.ifIndex);
  const interfaceLabel = alarmInterfaceLabel(
    row.interface.alias,
    row.interface.description,
    row.interface.name,
    ifIndex,
  );
  return {
    id: row.id,
    deviceId: row.device.id,
    deviceName: row.device.displayName || row.device.name,
    interfaceId: row.interface.id,
    interfaceName: row.interface.name,
    interfaceLabel,
    ifIndex,
    linkId: row.link?.id ?? null,
    linkLabel: row.link?.label ?? null,
    type: row.type as AlarmType,
    severity: row.severity as AlarmSeverity,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    acknowledgedBy: row.acknowledgedBy,
    message: row.message,
    ruleId: row.ruleId ?? null,
    metricKey: row.metricKey ?? null,
    currentValue: row.currentValue ?? null,
    thresholdValue: row.thresholdValue ?? null,
    unit: row.unit ?? null,
    metadata: (row.metadata as unknown as AlarmMetadata | null) ?? null,
    notifiedSeverity: (row.notifiedSeverity as AlarmSeverity | null) ?? null,
    notifiedAt: row.notifiedAt?.toISOString() ?? null,
    resolutionNotifiedAt: row.resolutionNotifiedAt?.toISOString() ?? null,
  };
}

function alarmMessage(
  deviceName: string,
  interfaceLabel: string,
  interfaceName: string,
  startedAt: Date,
): string {
  return `${deviceName}: ${interfaceLabel} (${interfaceName}) DOWN desde ${formatAlarmDownSince(startedAt.toISOString())}`;
}

/**
 * Traduz o filtro de leitura para o `where` do Prisma. Ausente = sem
 * restricao, preservando o resultado das rotas antes dos filtros existirem.
 */
function readWhere(filter: AlarmReadFilter | undefined): Prisma.AlarmWhereInput {
  if (!filter) return {};
  const where: Prisma.AlarmWhereInput = {};
  if (filter.deviceId) where.deviceId = filter.deviceId;
  if (filter.interfaceId) where.interfaceId = filter.interfaceId;
  if (filter.severity?.length) where.severity = { in: [...filter.severity] as never[] };
  if (filter.type?.length) where.type = { in: [...filter.type] as never[] };
  if (filter.from || filter.to) {
    const startedAt: Prisma.DateTimeFilter = {};
    if (filter.from) startedAt.gte = filter.from;
    if (filter.to) startedAt.lte = filter.to;
    where.startedAt = startedAt;
  }
  return where;
}

export class PrismaAlarmRepository implements AlarmRepository {
  constructor(private readonly prisma: PrismaClient = prismaClient) {}

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async listActive(filter?: AlarmReadFilter): Promise<Alarm[]> {
    const rows = await this.prisma.alarm.findMany({
      where: { endedAt: null, ...readWhere(filter) },
      include: alarmInclude,
      orderBy: { startedAt: 'desc' },
    });
    return rows.map(toAlarm);
  }

  async listHistory(limit: number, options?: AlarmHistoryOptions): Promise<Alarm[]> {
    const filter = readWhere(options);
    const skip = options?.offset && options.offset > 0 ? options.offset : undefined;
    if (options?.resolvedOnly) {
      const rows = await this.prisma.alarm.findMany({
        where: { endedAt: { not: null }, ...filter },
        include: alarmInclude,
        orderBy: { endedAt: 'desc' },
        take: limit,
        ...(skip ? { skip } : {}),
      });
      return rows.map(toAlarm);
    }

    const rows = await this.prisma.alarm.findMany({
      where: filter,
      include: alarmInclude,
      orderBy: { startedAt: 'desc' },
      take: limit,
      ...(skip ? { skip } : {}),
    });
    return rows.map(toAlarm);
  }

  async findById(alarmId: string): Promise<Alarm | null> {
    const row = await this.prisma.alarm.findUnique({ where: { id: alarmId }, include: alarmInclude });
    return row ? toAlarm(row as AlarmRow) : null;
  }

  async acknowledge(
    alarmId: string,
    acknowledgedBy: string,
    acknowledgedAt: Date,
  ): Promise<Alarm | null> {
    // Idempotencia: o primeiro reconhecimento e o que fica registrado.
    await this.prisma.alarm.updateMany({
      where: { id: alarmId, acknowledgedAt: null },
      data: { acknowledgedAt, acknowledgedBy },
    });
    return this.findById(alarmId);
  }

  async closeOpenAlarmsForFingerprint(
    input: {
      interfaceId: string;
      type: AlarmType;
      ruleId?: string | null | undefined;
      metricKey?: string | null | undefined;
    },
    closedAt: Date,
    reason: AlarmResolutionReason,
  ): Promise<number> {
    const open = await this.prisma.alarm.findMany({
      where: {
        interfaceId: input.interfaceId,
        type: input.type,
        endedAt: null,
        ...(input.ruleId != null ? { ruleId: input.ruleId } : {}),
        ...(input.metricKey != null ? { metricKey: input.metricKey } : {}),
      },
      select: { id: true, metadata: true },
    });
    if (!open.length) return 0;
    await this.prisma.$transaction(
      open.map((row) =>
        this.prisma.alarm.update({
          where: { id: row.id },
          data: {
            endedAt: closedAt,
            metadata: {
              ...((row.metadata as Record<string, unknown> | null) ?? {}),
              resolutionReason: reason,
            } as unknown as Prisma.InputJsonValue,
          },
        }),
      ),
    );
    return open.length;
  }

  async findLinkedInterfaceIds(interfaceIds: string[]): Promise<Set<string>> {
    if (!interfaceIds.length) return new Set();
    const links = await this.prisma.link.findMany({
      where: {
        OR: [
          { sourceInterfaceId: { in: interfaceIds } },
          { targetInterfaceId: { in: interfaceIds } },
        ],
      },
      select: { sourceInterfaceId: true, targetInterfaceId: true },
    });
    const linked = new Set<string>();
    for (const link of links) {
      if (link.sourceInterfaceId) linked.add(link.sourceInterfaceId);
      if (link.targetInterfaceId) linked.add(link.targetInterfaceId);
    }
    return linked;
  }

  async openInterfaceDownAlarms(inputs: AlarmOpenInput[]): Promise<Alarm[]> {
    const created: Alarm[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const input of inputs) {
        const existing = await tx.alarm.findFirst({
          where: { interfaceId: input.interfaceId, type: 'INTERFACE_DOWN', endedAt: null },
        });
        if (existing) continue;

        const networkInterface = await tx.interface.findUnique({
          where: { id: input.interfaceId },
          include: { device: { select: { id: true, name: true, displayName: true } } },
        });
        if (!networkInterface) continue;

        // Only interfaces that are actually part of a map link open alarms.
        const link = await tx.link.findFirst({
          where: {
            OR: [
              { sourceInterfaceId: input.interfaceId },
              { targetInterfaceId: input.interfaceId },
            ],
          },
          orderBy: { createdAt: 'asc' },
          select: { id: true, label: true },
        });
        if (!link) continue;

        const deviceName = networkInterface.device.displayName || networkInterface.device.name;
        const interfaceLabel = alarmInterfaceLabel(
          networkInterface.alias,
          networkInterface.description,
          networkInterface.name,
          Number(networkInterface.ifIndex),
        );
        const row = await tx.alarm.create({
          data: {
            deviceId: input.deviceId,
            interfaceId: input.interfaceId,
            linkId: link.id,
            type: 'INTERFACE_DOWN',
            severity: 'CRITICAL',
            startedAt: input.startedAt,
            message: alarmMessage(deviceName, interfaceLabel, networkInterface.name, input.startedAt),
          },
          include: alarmInclude,
        });
        created.push(toAlarm(row as AlarmRow));
      }
    });
    return created;
  }

  async resolveInterfaceDownAlarms(interfaceIds: string[], resolvedAt: Date): Promise<void> {
    if (!interfaceIds.length) return;
    await this.prisma.alarm.updateMany({
      where: { interfaceId: { in: interfaceIds }, type: 'INTERFACE_DOWN', endedAt: null },
      data: { endedAt: resolvedAt },
    });
  }

  async openMetricAlarm(input: MetricAlarmOpenInput): Promise<Alarm | null> {
    let created: Alarm | null = null;
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.alarm.findFirst({
        where: {
          ruleId: input.ruleId,
          interfaceId: input.interfaceId,
          type: input.type,
          metricKey: input.metricKey,
          endedAt: null,
        },
      });
      if (existing) return;

      const networkInterface = await tx.interface.findUnique({
        where: { id: input.interfaceId },
        select: { id: true },
      });
      if (!networkInterface) return;

      // Link e opcional no alarme metrico: serve apenas para o foco no mapa.
      const link = await tx.link.findFirst({
        where: {
          OR: [
            { sourceInterfaceId: input.interfaceId },
            { targetInterfaceId: input.interfaceId },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });

      const row = await tx.alarm.create({
        data: {
          deviceId: input.deviceId,
          interfaceId: input.interfaceId,
          linkId: link?.id ?? null,
          type: input.type,
          severity: input.severity,
          startedAt: input.startedAt,
          message: input.message,
          ruleId: input.ruleId,
          metricKey: input.metricKey,
          currentValue: input.currentValue,
          thresholdValue: input.thresholdValue,
          unit: input.unit,
          metadata: input.metadata as unknown as Prisma.InputJsonValue,
        },
        include: alarmInclude,
      });
      created = toAlarm(row as AlarmRow);
    });
    return created;
  }

  async escalateMetricAlarm(
    alarmId: string,
    input: MetricAlarmEscalationInput,
  ): Promise<Alarm | null> {
    const existing = await this.prisma.alarm.findFirst({
      where: { id: alarmId, endedAt: null },
      select: { id: true },
    });
    if (!existing) return null;
    const row = await this.prisma.alarm.update({
      where: { id: alarmId },
      data: {
        severity: input.severity,
        currentValue: input.currentValue,
        thresholdValue: input.thresholdValue,
        unit: input.unit,
        metadata: input.metadata as unknown as Prisma.InputJsonValue,
        message: input.message,
      },
      include: alarmInclude,
    });
    return toAlarm(row as AlarmRow);
  }

  async listOpenMetricAlarms(deviceId: string): Promise<Alarm[]> {
    const rows = await this.prisma.alarm.findMany({
      where: { deviceId, endedAt: null, type: { in: [...METRIC_ALARM_TYPES] } },
      include: alarmInclude,
      orderBy: { startedAt: 'desc' },
    });
    return rows.map((row) => toAlarm(row as AlarmRow));
  }

  async resolveMetricAlarm(
    interfaceId: string,
    type: MetricAlarmType,
    metricKey: string,
    resolvedAt: Date,
  ): Promise<boolean> {
    const result = await this.prisma.alarm.updateMany({
      where: { interfaceId, type, metricKey, endedAt: null },
      data: { endedAt: resolvedAt },
    });
    return result.count > 0;
  }

  async resolveOpenMetricAlarmsForRule(
    ruleId: string,
    resolvedAt: Date,
    reason: AlarmResolutionReason,
  ): Promise<number> {
    const open = await this.prisma.alarm.findMany({
      where: { ruleId, endedAt: null, type: { in: [...METRIC_ALARM_TYPES] } },
      select: { id: true, metadata: true },
    });
    if (!open.length) return 0;
    await this.prisma.$transaction(
      open.map((row) =>
        this.prisma.alarm.update({
          where: { id: row.id },
          data: {
            endedAt: resolvedAt,
            metadata: {
              ...((row.metadata as Record<string, unknown> | null) ?? {}),
              resolutionReason: reason,
            } as unknown as Prisma.InputJsonValue,
          },
        }),
      ),
    );
    return open.length;
  }

  async markAlarmNotified(alarmId: string, patch: AlarmNotifiedPatch): Promise<void> {
    await this.prisma.alarm.updateMany({
      where: { id: alarmId },
      data: { notifiedSeverity: patch.notifiedSeverity, notifiedAt: patch.notifiedAt },
    });
  }

  async markAlarmResolutionNotified(alarmId: string, notifiedAt: Date): Promise<void> {
    await this.prisma.alarm.updateMany({
      where: { id: alarmId },
      data: { resolutionNotifiedAt: notifiedAt },
    });
  }
}
