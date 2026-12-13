import { describe, expect, it } from 'vitest';
import {
  HISTORY_RANGE_LIMITS,
  HISTORY_RANGE_PERIODS,
  HISTORY_RANGE_PERIOD_MS,
  alignToBucket,
  historyBucketOrigin,
  planHistoryRange,
  validateHistoryRange,
} from './history-range';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-11-26T15:37:12.000Z');

describe('validação do intervalo', () => {
  it('aceita de 15 minutos a 366 dias; fim no futuro é cortado em "agora"', () => {
    expect(validateHistoryRange(NOW - 15 * 60_000, NOW, NOW)).toBeNull();
    expect(validateHistoryRange(NOW - 366 * DAY, NOW + DAY, NOW)).toBeNull();
  });

  it('recusa datas inválidas, invertidas, no futuro, curtas e longas demais', () => {
    expect(validateHistoryRange(Number.NaN, NOW, NOW)).toBe('INVALID_DATE');
    expect(validateHistoryRange(Date.UTC(1999, 0, 1), NOW, NOW)).toBe('INVALID_DATE');
    expect(validateHistoryRange(NOW - DAY, NOW - DAY, NOW)).toBe('END_BEFORE_START');
    expect(validateHistoryRange(NOW + HOUR, NOW + DAY, NOW)).toBe('START_IN_FUTURE');
    expect(validateHistoryRange(NOW - 14 * 60_000, NOW, NOW)).toBe('SPAN_TOO_SHORT');
    // o corte do fim vale antes do tamanho mínimo
    expect(validateHistoryRange(NOW - 60_000, NOW + DAY, NOW)).toBe('SPAN_TOO_SHORT');
    expect(validateHistoryRange(NOW - 367 * DAY, NOW, NOW)).toBe('SPAN_TOO_LONG');
  });
});

describe('plano de consulta', () => {
  const plan = (from: number, to = NOW, offsetMinutes = 0) => planHistoryRange({ fromMs: from, toMs: to, nowMs: NOW, offsetMinutes });
  const points = (p: ReturnType<typeof plan>) => Math.ceil((p.toMs - p.fromMs) / p.bucketMs!);

  it('períodos fixos usam agregados horários e ficam em até 400 pontos', () => {
    const buckets = HISTORY_RANGE_PERIODS.map((period) => {
      const p = plan(NOW - HISTORY_RANGE_PERIOD_MS[period]);
      expect(p.source).toBe('HOURLY');
      expect(points(p)).toBeLessThanOrEqual(HISTORY_RANGE_LIMITS.maxPoints);
      return p.bucketMs! / HOUR;
    });
    expect(buckets).toEqual([2, 24, 24, 24]);
  });

  it('até 60 dias o intervalo cresce aos poucos; acima disso é um ponto por dia', () => {
    expect([8, 16, 17, 34, 50, 60].map((days) => plan(NOW - days * DAY).bucketMs! / HOUR)).toEqual([1, 1, 2, 3, 6, 6]);
    expect(plan(NOW - 61 * DAY).bucketMs).toBe(DAY);
  });

  it('nenhum tamanho de intervalo ultrapassa o limite de pontos (varredura de 8 dias a 366 dias)', () => {
    for (let days = 8; days <= 366; days += 1) {
      for (const offset of [-180, 0, 330]) {
        const p = plan(NOW - days * DAY, NOW, offset);
        expect(p.source).toBe('HOURLY');
        expect(points(p)).toBeLessThanOrEqual(HISTORY_RANGE_LIMITS.maxPoints);
        expect(p.fromMs).toBeLessThanOrEqual(p.requestedFromMs);
        expect(p.requestedFromMs - p.fromMs).toBeLessThan(p.bucketMs!);
      }
    }
  });

  it('personalizado dentro dos últimos 7 dias usa as amostras originais, com os agrupamentos dos botões curtos', () => {
    const cases: Array<[number, number | null]> = [
      [15 * 60_000, null],
      [HOUR, 60_000],
      [6 * HOUR, 5 * 60_000],
      [DAY, 15 * 60_000],
      [7 * DAY, HOUR],
    ];
    for (const [span, bucket] of cases) {
      expect(plan(NOW - span)).toMatchObject({ source: 'RAW', bucketMs: bucket, fromMs: NOW - span, toMs: NOW });
    }
    // "últimos 7 dias" digitado com precisão de minuto continua no bruto
    expect(plan(NOW - 7 * DAY - 59_000).source).toBe('RAW');
  });

  it('intervalo curto ANTIGO (ou que começa antes da janela de 7 dias) usa os agregados, de hora em hora', () => {
    const old = plan(Date.parse('2026-09-01T00:00:00Z'), Date.parse('2026-09-03T00:00:00Z'));
    expect(old).toMatchObject({ source: 'HOURLY', bucketMs: HOUR, toMs: Date.parse('2026-09-03T00:00:00Z') });
    expect(plan(NOW - 8 * DAY).source).toBe('HOURLY');
  });

  it('o fim no futuro é cortado em agora', () => {
    expect(plan(NOW - DAY, NOW + 3 * DAY).toMs).toBe(NOW);
  });

  it('intervalos de um dia começam à meia-noite do fuso de quem consulta', () => {
    const origin = historyBucketOrigin(-180); // Brasília
    const aligned = alignToBucket(Date.parse('2026-10-05T14:00:00Z'), DAY, origin);
    expect(new Date(aligned).toISOString()).toBe('2026-10-05T03:00:00.000Z');
    expect(new Date(alignToBucket(Date.parse('2026-10-05T14:00:00Z'), DAY, historyBucketOrigin(0))).toISOString()).toBe('2026-10-05T00:00:00.000Z');
    // fuso com meia hora é arredondado para a hora inteira (os agregados são horários)
    expect(historyBucketOrigin(330) % HOUR).toBe(0);
  });
});
