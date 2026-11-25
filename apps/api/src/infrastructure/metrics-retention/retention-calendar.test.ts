import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY,
  DAY_MS,
  HOUR_MS,
  daysBetween,
  dayKey,
  dropCutoff,
  floorDay,
  floorHour,
  isDayClosed,
  parsePartitionBound,
  partitionName,
  quoteIdent,
  tsParam,
} from './retention-calendar';

describe('calendário da retenção (UTC)', () => {
  it('floorHour/floorDay/tsParam/dayKey/partitionName', () => {
    const d = new Date('2026-11-20T12:34:56.789Z');
    expect(floorHour(d).toISOString()).toBe('2026-11-20T12:00:00.000Z');
    expect(floorDay(d).toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(tsParam(floorHour(d))).toBe('2026-11-20T12:00:00.000');
    expect(dayKey(floorDay(d))).toBe('20261120');
    expect(partitionName('InterfaceMetricSample', floorDay(d))).toBe('InterfaceMetricSample_p20261120');
  });

  it('daysBetween é inclusivo e diário', () => {
    const days = daysBetween(new Date('2026-11-18T10:00:00Z'), new Date('2026-11-20T01:00:00Z'));
    expect(days.map((x) => x.toISOString().slice(0, 10))).toEqual(['2026-11-18', '2026-11-19', '2026-11-20']);
  });

  it('parsePartitionBound lê o limite do catálogo e ignora DEFAULT', () => {
    const b = parsePartitionBound("FOR VALUES FROM ('2026-11-17 00:00:00') TO ('2026-11-18 00:00:00')")!;
    expect(b.from.toISOString()).toBe('2026-11-17T00:00:00.000Z');
    expect(b.to.getTime() - b.from.getTime()).toBe(DAY_MS);
    expect(parsePartitionBound('DEFAULT')).toBeNull();
  });

  it('política padrão: 5 dias de bruto + 24 h de folga; um dia só fecha 2 h depois do seu fim', () => {
    expect(DEFAULT_POLICY.rawRetentionDays).toBe(5);
    const now = new Date('2026-11-20T12:30:00Z');
    expect(dropCutoff(now, DEFAULT_POLICY).toISOString()).toBe('2026-11-14T12:30:00.000Z');
    const day = new Date('2026-11-19T00:00:00Z');
    expect(isDayClosed(day, new Date('2026-11-20T01:59:59Z'), DEFAULT_POLICY)).toBe(false);
    expect(isDayClosed(day, new Date('2026-11-20T02:00:00Z'), DEFAULT_POLICY)).toBe(true);
    expect(HOUR_MS * 24).toBe(DAY_MS);
  });

  it('quoteIdent recusa tudo que não for identificador simples (nada de injeção em DDL)', () => {
    expect(quoteIdent('InterfaceMetricSample_p20261120')).toBe('"InterfaceMetricSample_p20261120"');
    for (const bad of ['a"b', 'a;drop table x', 'a b', '', '1abc', 'a-b']) expect(() => quoteIdent(bad)).toThrow();
  });
});
