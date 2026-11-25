import { describe, expect, it } from 'vitest';
import type { Alarm, JuniperDdosAlarmMetadata } from '@gmj/shared';
import { ALERT_CENTER_TYPE_OPTIONS, METRIC_ALARM_TYPES, alarmTypeLabel, alertCenterTypesForCategory, alertCenterTypesMatching } from '@gmj/shared';
import { buildNetworkAlarmWebhookPayload } from '../alarms/n8n-alarm-transport';
import { isChartableAlarmType } from '../media/alarm-chart-snapshot';
import { PrismaJuniperDdosAlarmSink, juniperDdosAlarmKey } from './juniper-ddos-alarm-sink';
import { PrismaJuniperDdosMitigationStore } from './juniper-ddos-mitigation-store';

type Row = Record<string, unknown> & { id: string };

/** Prisma falso mínimo para `alarm` (where por igualdade simples + endedAt null/gte). */
function fakeAlarmPrisma() {
  const rows: Row[] = [];
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      if (value === null) return row[key] === null || row[key] === undefined;
      if (value && typeof value === 'object' && 'gte' in (value as object)) {
        return row[key] instanceof Date && (row[key] as Date) >= (value as { gte: Date }).gte;
      }
      return row[key] === value;
    });
  const writes: string[] = [];
  const alarm = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((row) => matches(row, where)) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter((row) => matches(row, where)),
    create: async ({ data }: { data: Record<string, unknown> }) => {
      writes.push(`create:${String(data.type)}`);
      const row = { id: `a${rows.length + 1}`, endedAt: null, notifiedAt: null, resolutionNotifiedAt: null, ...data } as Row;
      rows.push(row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = rows.filter((row) => matches(row, where));
      writes.push(`updateMany:${hit.length}`);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
  };
  const findById = async (id: string): Promise<Alarm | null> => {
    const row = rows.find((item) => item.id === id);
    return row ? ({ ...row, endedAt: row.endedAt ? (row.endedAt as Date).toISOString() : null } as unknown as Alarm) : null;
  };
  return { prisma: { alarm }, rows, writes, findById };
}

const META: JuniperDdosAlarmMetadata = {
  source: 'JUNIPER_DDOS_LIBERAR',
  cliente: 'CETRO',
  interfaces: ['ae0.3530'],
  modo: 'desviar',
  fromSituacao: 'normal',
  toSituacao: 'DESVIADO (mitigacao)',
  observedAt: '2026-11-25T10:00:30.000Z',
  baseline: false,
  snmpInterfaceName: 'ae0.3530',
  rxBps: 39_590,
  txBps: 68_961_749,
  sampleAt: '2026-11-25T10:00:00.000Z',
  eventId: 'evt-1',
};

const open = (cliente = 'CETRO') => ({
  deviceId: 'host-mx204',
  interfaceId: 'if-623',
  cliente,
  severity: 'MAJOR' as const,
  message: 'm',
  currentValue: 39_590,
  metadata: { ...META, cliente },
  startedAt: new Date('2026-11-25T10:00:30.000Z'),
});

describe('sink Prisma dos alarmes JUNIPER_DDOS_MITIGATION', () => {
  it('abre com o tipo próprio e fingerprint ddos:<cliente>; abrir de novo devolve o MESMO alarme', async () => {
    const fake = fakeAlarmPrisma();
    const sink = new PrismaJuniperDdosAlarmSink(fake.prisma as never, fake.findById);
    const first = await sink.openOrGet(open());
    const second = await sink.openOrGet(open());
    expect(first?.created).toBe(true);
    expect(second).toMatchObject({ created: false, alarm: { id: first!.alarm.id } });
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({
      type: 'JUNIPER_DDOS_MITIGATION',
      metricKey: juniperDdosAlarmKey('CETRO'),
      severity: 'MAJOR',
      interfaceId: 'if-623',
      unit: 'Mbps (RX)',
      metadata: { ddos: { cliente: 'CETRO', toSituacao: 'DESVIADO (mitigacao)' } },
    });
  });

  it('resolve só alarme aberto do próprio tipo; segunda resolução não faz nada', async () => {
    const fake = fakeAlarmPrisma();
    const sink = new PrismaJuniperDdosAlarmSink(fake.prisma as never, fake.findById);
    const { alarm } = (await sink.openOrGet(open()))!;
    const recovery = { observedAt: '2026-11-25T10:05:00.000Z', reason: 'NORMAL' as const, toSituacao: 'normal', rxBps: 1, txBps: 2, sampleAt: null, eventId: 'evt-2' };
    const resolved = await sink.resolve(alarm.id, {
      endedAt: new Date('2026-11-25T10:05:00.000Z'),
      recovery,
      message: 'MX: CETRO SAIU da mitigação',
      currentValue: 1.5,
    });
    expect(resolved?.endedAt).toBe('2026-11-25T10:05:00.000Z');
    expect(fake.rows[0]).toMatchObject({ message: 'MX: CETRO SAIU da mitigação', currentValue: 1.5, unit: 'Mbps (RX)' });
    expect(fake.rows[0]!.metadata).toMatchObject({ ddos: { cliente: 'CETRO', recovery: { reason: 'NORMAL', eventId: 'evt-2' } } });
    expect(await sink.resolve(alarm.id, { endedAt: new Date(), recovery })).toBeNull();
    expect(await sink.findOpen('CETRO')).toBeNull();
  });

  it('nunca resolve alarme de outro tipo (ex.: INTERFACE_DOWN com o mesmo id)', async () => {
    const fake = fakeAlarmPrisma();
    fake.rows.push({ id: 'x1', type: 'INTERFACE_DOWN', endedAt: null, metricKey: null });
    const sink = new PrismaJuniperDdosAlarmSink(fake.prisma as never, fake.findById);
    const recovery = { observedAt: 'x', reason: 'NORMAL' as const, toSituacao: 'normal', rxBps: null, txBps: null, sampleAt: null, eventId: 'e' };
    expect(await sink.resolve('x1', { endedAt: new Date(), recovery })).toBeNull();
    expect(fake.rows[0]!.endedAt).toBeNull();
    expect(fake.writes).toEqual([]);
  });

  it('pendências de mídia: abertos sem notificação e resolvidos sem notificação de resolução', async () => {
    const fake = fakeAlarmPrisma();
    const sink = new PrismaJuniperDdosAlarmSink(fake.prisma as never, fake.findById);
    await sink.openOrGet(open('A'));
    const { alarm: b } = (await sink.openOrGet(open('B')))!;
    fake.rows[0]!.notifiedAt = new Date();
    const recovery = { observedAt: 'x', reason: 'NORMAL' as const, toSituacao: 'normal', rxBps: null, txBps: null, sampleAt: null, eventId: 'e' };
    await sink.resolve(b.id, { endedAt: new Date('2026-11-25T10:00:00.000Z'), recovery });
    expect((await sink.listOpenUnnotified()).map((a) => a.id)).toEqual([]);
    expect((await sink.listResolvedUnnotified(new Date('2026-11-25T09:00:00.000Z'))).map((a) => a.id)).toEqual([b.id]);
    expect(await sink.listResolvedUnnotified(new Date('2026-11-25T11:00:00.000Z'))).toEqual([]);
  });
});

describe('store Prisma do monitor', () => {
  it('upsert por cliente numa transação; eventos com DTO; baseline = 1º evento BASELINE', async () => {
    const upserts: unknown[] = [];
    const events: Array<Record<string, unknown>> = [];
    const prisma = {
      juniperDdosMitigationState: {
        findMany: async () => [],
        upsert: (args: unknown) => {
          upserts.push(args);
          return args;
        },
      },
      juniperDdosMitigationEvent: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          events.push(data);
          return data;
        },
        findMany: async () => [...events].reverse(),
        findFirst: async () => events.find((event) => event.kind === 'BASELINE') ?? null,
      },
      $transaction: async (operations: unknown[]) => operations,
    };
    const store = new PrismaJuniperDdosMitigationStore(prisma as never);
    expect(await store.baselineAt()).toBeNull();
    const t = new Date('2026-11-25T10:00:00.000Z');
    await store.saveStates([
      { cliente: 'CETRO', interfaces: ['ae0.3530'], modo: 'desviar', situacao: 'normal', state: 'NORMAL', present: true, firstSeenAt: t, lastSeenAt: t, lastChangedAt: t, alarmId: null },
    ]);
    expect(upserts).toEqual([
      expect.objectContaining({ where: { cliente: 'CETRO' }, create: expect.objectContaining({ cliente: 'CETRO', state: 'NORMAL' }) }),
    ]);
    await store.saveStates([]);
    expect(upserts).toHaveLength(1);
    await store.recordEvent({
      id: 'evt-1', kind: 'BASELINE', cliente: '', interfaces: [], fromSituacao: null, toSituacao: null, reason: null,
      observedAt: t, previousObservedAt: null, snmpInterfaceId: null, snmpInterfaceName: null, rxBps: null, txBps: null,
      sampleAt: null, alarmId: null, alertStatus: 'NONE',
    });
    expect(await store.baselineAt()).toEqual(t);
    expect((await store.listRecentEvents(10))[0]).toMatchObject({ id: 'evt-1', kind: 'BASELINE', observedAt: t.toISOString() });
  });
});

describe('alarme JUNIPER_DDOS_MITIGATION no restante do sistema', () => {
  it('não é tipo métrico (o Alarm Engine e as regras não o veem nem o resolvem)', () => {
    expect((METRIC_ALARM_TYPES as readonly string[]).includes('JUNIPER_DDOS_MITIGATION')).toBe(false);
  });

  it('Central de Alertas: tipo oferecido no filtro (categoria ALARM) e encontrado pela busca', () => {
    expect(ALERT_CENTER_TYPE_OPTIONS).toContainEqual({ value: 'JUNIPER_DDOS_MITIGATION', label: 'MITIGAÇÃO DDoS JUNIPER', category: 'ALARM' });
    for (const term of ['mitigação', 'mitigacao', 'juniper', 'ddos']) {
      expect(alertCenterTypesForCategory(alertCenterTypesMatching(term), 'ALARM')).toContain('JUNIPER_DDOS_MITIGATION');
    }
  });

  it('rótulo na Central e no Telegram', () => {
    expect(alarmTypeLabel('JUNIPER_DDOS_MITIGATION')).toBe('MITIGAÇÃO DDoS JUNIPER');
  });

  it('webhook NETWORK_ALARMS: payload genérico com mensagem, sem gráfico e sem nenhum campo de ação', () => {
    expect(isChartableAlarmType('JUNIPER_DDOS_MITIGATION')).toBe(false);
    const alarm = {
      id: 'a1', deviceId: 'host-mx204', deviceName: 'VTA-MX204-BGP-01', interfaceId: 'if-623', interfaceName: 'ae0.3530',
      interfaceLabel: 'ADM CETRO TELECOM', ifIndex: 623, linkId: null, linkLabel: null, type: 'JUNIPER_DDOS_MITIGATION',
      severity: 'MAJOR', startedAt: '2026-11-25T10:00:30.000Z', endedAt: null, acknowledgedAt: null, acknowledgedBy: null,
      message: 'BHE-VTA-MX204-BGP-01: CETRO entrou em mitigação (normal → DESVIADO (mitigacao)) · ae0.3530',
      metricKey: 'ddos:CETRO', currentValue: 39_590, unit: 'bps', metadata: { ddos: META },
    } as Alarm;
    const payload = buildNetworkAlarmWebhookPayload(alarm, 'NETWORK_ALARM_OPENED');
    expect(payload).toMatchObject({
      purpose: 'NETWORK_ALARMS',
      event: 'OPENED',
      type: 'JUNIPER_DDOS_MITIGATION',
      message: alarm.message,
      interfaceName: 'ae0.3530',
      currentValue: 39_590,
      unit: 'bps',
    });
    expect(payload.media).toBeUndefined();
    const text = JSON.stringify(payload);
    expect(text).not.toMatch(/mitigationRef|retirar|withdraw|ddos_liberar cliente|BGP_MITIGATION/i);
  });
});
