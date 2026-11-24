import { describe, expect, it } from 'vitest';
import { formatMbpsGbps } from './juniper-ddos-liberar-api';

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
