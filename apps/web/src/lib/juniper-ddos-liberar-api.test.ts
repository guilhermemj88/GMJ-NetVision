import { describe, expect, it } from 'vitest';
import { formatMbpsGbps, formatSeconds } from './juniper-ddos-liberar-api';

describe('formatMbpsGbps (RX/TX do painel MX204)', () => {
  it.each([
    [1_250_000_000, '1,25 Gbps'],
    [1_000_000_000, '1,00 Gbps'],
    [999_999_999, '1.000 Mbps'],
    [152_300_000, '152,3 Mbps'],
    [4_500_000, '4,5 Mbps'],
    [812_000, '0,812 Mbps'],
    [0, '0 Mbps'],
  ])('%d bps → %s', (bps, text) => {
    expect(formatMbpsGbps(bps)).toBe(text);
  });

  it.each([null, undefined, Number.NaN, -1, Number.POSITIVE_INFINITY])('valor inválido (%s) → —', (value) => {
    expect(formatMbpsGbps(value)).toBe('—');
  });
});

describe('formatSeconds (intervalo observado e idade da amostra)', () => {
  it.each([
    [0, '0 s'],
    [45, '45 s'],
    [60, '1 min'],
    [330, '5 min 30 s'],
    [390, '6 min 30 s'],
    [508, '8 min 28 s'],
    [1_200, '20 min'],
    [3_600, '1 h'],
    [3_900, '1 h 5 min'],
  ])('%d s → %s', (seconds, text) => {
    expect(formatSeconds(seconds)).toBe(text);
  });

  it.each([null, undefined, Number.NaN, -5])('valor inválido (%s) → —', (value) => {
    expect(formatSeconds(value)).toBe('—');
  });
});
