import { describe, expect, it } from 'vitest';
import {
  BASELINE_ONLY_RATE_BPS,
  COUNTER_RATE_TOLERANCE_RATIO,
  STALE_COUNTER_SAMPLE_SECONDS,
  evaluateTrafficRate,
  filterUsableTrafficSamples,
  filterUsableTrafficSamplesWithinLimit,
  isUsableTrafficSample,
  isUsableTrafficSampleWithinLimit,
  pickLatestUsableTrafficSample,
  pickLatestUsableTrafficSampleWithinLimit,
} from './traffic-rate';

const GIGA = 1_000_000_000;
const HUNDRED_G = 100n * BigInt(GIGA);
const SECONDS = 60;

/** Octets para sustentar `bps` durante `seconds`. */
function octetsFor(bps: number, seconds = SECONDS): bigint {
  return BigInt(Math.round((bps * seconds) / 8));
}

describe('avaliação fail-safe da taxa de tráfego SNMP', () => {
  it('1) interface 100G: delta normal de 30 Gbps é aceito', () => {
    const rate = evaluateTrafficRate({
      currentInOctets: octetsFor(30 * GIGA),
      currentOutOctets: octetsFor(30 * GIGA),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });

    expect(rate.usable).toBe(true);
    expect(rate.reason).toBeNull();
    expect(rate.rxBps).toBeCloseTo(30 * GIGA, 0);
    expect(rate.txBps).toBeCloseTo(30 * GIGA, 0);
    expect(rate.limitBps).toBeCloseTo(100 * GIGA * (1 + COUNTER_RATE_TOLERANCE_RATIO), 0);
  });

  it('2) contador atual menor que o anterior é descontinuidade (amostra não utilizável)', () => {
    const rate = evaluateTrafficRate({
      currentInOctets: 1_000n,
      currentOutOctets: 1_000n,
      previousInOctets: 5_000n,
      previousOutOctets: 5_000n,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });

    expect(rate.discontinuity).toBe(true);
    expect(rate.usable).toBe(false);
    expect(rate.reason).toBe('DISCONTINUITY');
    // o chamador usa este valor para gravar a linha de baseline (rebase)
    expect(BASELINE_ONLY_RATE_BPS).toBeLessThan(0);
  });

  it('3) depois da descontinuidade, contador volta ao normal e NÃO produz spike de 124 Gbps', () => {
    // baseline rebaseado no contador baixo (leitura anômala)
    const lowBaseline = 1_000n;
    const spike = evaluateTrafficRate({
      // delta que renderia 124,68 Gbps em 60s
      currentInOctets: lowBaseline + octetsFor(124.68 * GIGA),
      currentOutOctets: lowBaseline + octetsFor(124.68 * GIGA),
      previousInOctets: lowBaseline,
      previousOutOctets: lowBaseline,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });

    expect(spike.aboveCapacity).toBe(true);
    expect(spike.usable).toBe(false);
    expect(spike.reason).toBe('ABOVE_CAPACITY');
    expect(spike.rxBps).toBeGreaterThan(100 * GIGA);
  });

  it('4) taxa acima da capacidade + tolerância é rejeitada; dentro da tolerância é aceita', () => {
    const aboveTolerance = evaluateTrafficRate({
      currentInOctets: octetsFor(125 * GIGA),
      currentOutOctets: 0n,
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });
    expect(aboveTolerance.usable).toBe(false);
    expect(aboveTolerance.reason).toBe('ABOVE_CAPACITY');

    const withinTolerance = evaluateTrafficRate({
      currentInOctets: octetsFor(100 * GIGA),
      currentOutOctets: octetsFor(100 * GIGA * 1.05),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });
    expect(withinTolerance.usable).toBe(true);
  });

  it('5) próximo sample normal depois do rebase volta a ~30 Gbps', () => {
    const rebasedBaseline = octetsFor(124.68 * GIGA) + 1_000n;
    const next = evaluateTrafficRate({
      currentInOctets: rebasedBaseline + octetsFor(30 * GIGA),
      currentOutOctets: rebasedBaseline + octetsFor(30 * GIGA),
      previousInOctets: rebasedBaseline,
      previousOutOctets: rebasedBaseline,
      seconds: SECONDS,
      speedBps: HUNDRED_G,
    });

    expect(next.usable).toBe(true);
    expect(next.rxBps).toBeCloseTo(30 * GIGA, 0);
    expect(next.txBps).toBeCloseTo(30 * GIGA, 0);
  });

  it('6) interface sem speed conhecida: mantém o cálculo (documentado) e ainda rejeita descontinuidade', () => {
    const unknownSpeed = evaluateTrafficRate({
      currentInOctets: octetsFor(124.68 * GIGA),
      currentOutOctets: octetsFor(124.68 * GIGA),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: SECONDS,
      speedBps: null,
    });
    expect(unknownSpeed.limitBps).toBeNull();
    expect(unknownSpeed.usable).toBe(true);

    const stillRejectsDiscontinuity = evaluateTrafficRate({
      currentInOctets: 10n,
      currentOutOctets: 10n,
      previousInOctets: 20n,
      previousOutOctets: 20n,
      seconds: SECONDS,
      speedBps: null,
    });
    expect(stillRejectsDiscontinuity.usable).toBe(false);
    expect(stillRejectsDiscontinuity.reason).toBe('DISCONTINUITY');
  });

  it('primeiro sample sem baseline continua sendo 0 bps e utilizável', () => {
    const first = evaluateTrafficRate({
      currentInOctets: 999n,
      currentOutOctets: 999n,
      seconds: 0,
      speedBps: HUNDRED_G,
    });
    expect(first.rxBps).toBe(0);
    expect(first.txBps).toBe(0);
    expect(first.usable).toBe(true);
  });

  it('7) gap maior que o limite stale vira BASELINE, nunca "taxa atual" de horas', () => {
    // Polling parado por ~11h (caso real do preview): o delta médio pareceria
    // plausível (ex.: 30 Gbps), mas não representa o tráfego de agora.
    const elevenHours = 11 * 60 * 60 + 39 * 60;
    const stale = evaluateTrafficRate({
      currentInOctets: octetsFor(30 * GIGA, elevenHours),
      currentOutOctets: octetsFor(30 * GIGA, elevenHours),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: elevenHours,
      speedBps: HUNDRED_G,
    });

    expect(stale.usable).toBe(false);
    expect(stale.reason).toBe('STALE_INTERVAL');
    expect(stale.discontinuity).toBe(false);
    expect(stale.aboveCapacity).toBe(false);
    // A média até é calculada, mas NÃO é utilizável: o chamador grava a sentinela.
    expect(stale.rxBps).toBeCloseTo(30 * GIGA, 0);
  });

  it('7b) o limite stale é exatamente 15 min: logo abaixo é taxa válida, acima é baseline', () => {
    const atLimit = evaluateTrafficRate({
      currentInOctets: octetsFor(30 * GIGA, STALE_COUNTER_SAMPLE_SECONDS),
      currentOutOctets: octetsFor(30 * GIGA, STALE_COUNTER_SAMPLE_SECONDS),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: STALE_COUNTER_SAMPLE_SECONDS,
      speedBps: HUNDRED_G,
    });
    expect(atLimit.usable).toBe(true);

    const overLimit = evaluateTrafficRate({
      currentInOctets: octetsFor(30 * GIGA, STALE_COUNTER_SAMPLE_SECONDS + 1),
      currentOutOctets: octetsFor(30 * GIGA, STALE_COUNTER_SAMPLE_SECONDS + 1),
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: STALE_COUNTER_SAMPLE_SECONDS + 1,
      speedBps: HUNDRED_G,
    });
    expect(overLimit.usable).toBe(false);
    expect(overLimit.reason).toBe('STALE_INTERVAL');
  });

  it('7c) depois do baseline stale, o próximo delta curto volta a ser taxa válida', () => {
    // Poll 1 (stale) rebaseia; poll 2, 60 s depois, mede normalmente.
    const rebased = octetsFor(30 * GIGA, 11 * 60 * 60);
    const next = evaluateTrafficRate({
      currentInOctets: rebased + octetsFor(42 * GIGA),
      currentOutOctets: rebased + octetsFor(6 * GIGA),
      previousInOctets: rebased,
      previousOutOctets: rebased,
      seconds: 60,
      speedBps: HUNDRED_G,
    });
    expect(next.usable).toBe(true);
    expect(next.reason).toBeNull();
    expect(next.rxBps).toBeCloseTo(42 * GIGA, 0);
    expect(next.txBps).toBeCloseTo(6 * GIGA, 0);
  });
});

/**
 * Guard READ-SIDE: a MESMA regra aplicada a amostras já persistidas pelos
 * leitores (histórico, current, BGP, mapa e mitigação).
 */
describe('guard read-side de amostras persistidas', () => {
  const SPEED_100G = 100n * BigInt(GIGA);
  const sample = (rxG: number, txG: number) => ({ rxBps: rxG * GIGA, txBps: txG * GIGA });

  it('histórico 30G / 124G / 28G devolve 30G e 28G — nunca o 124G', () => {
    const rows = [sample(30, 30), sample(124, 124), sample(28, 28)];
    const usable = filterUsableTrafficSamples(rows, SPEED_100G);
    expect(usable.map((row) => row.rxBps / GIGA)).toEqual([30, 28]);
  });

  it('current traffic escolhe 28G (último sample válido)', () => {
    // ordem real das consultas: mais novo primeiro
    const rows = [sample(28, 28), sample(124, 124), sample(30, 30)];
    expect(pickLatestUsableTrafficSample(rows, SPEED_100G)?.rxBps).toBe(28 * GIGA);
  });

  it('current traffic volta ao anterior válido se o mais novo for um spike', () => {
    const rows = [sample(124, 124), sample(30, 30)];
    expect(pickLatestUsableTrafficSample(rows, SPEED_100G)?.rxBps).toBe(30 * GIGA);
  });

  it('BGP, mapa e mitigação usam a mesma regra (28G válido, 124G não)', () => {
    expect(isUsableTrafficSample(sample(28, 28), SPEED_100G)).toBe(true);
    expect(isUsableTrafficSample(sample(124, 124), SPEED_100G)).toBe(false);
  });

  it('speed desconhecida mantém o sample positivo e ainda exclui a sentinela', () => {
    expect(isUsableTrafficSample(sample(124, 124), null)).toBe(true);
    expect(isUsableTrafficSample({ rxBps: BASELINE_ONLY_RATE_BPS, txBps: BASELINE_ONLY_RATE_BPS }, null)).toBe(false);
  });

  it('baseline-only (-1) continua excluída mesmo com speed conhecida', () => {
    expect(
      isUsableTrafficSample(
        { rxBps: BASELINE_ONLY_RATE_BPS, txBps: BASELINE_ONLY_RATE_BPS },
        SPEED_100G,
      ),
    ).toBe(false);
  });

  it('105G em 100G é aceito pela tolerância de 10%; 111G é rejeitado', () => {
    expect(isUsableTrafficSample(sample(105, 105), SPEED_100G)).toBe(true);
    expect(isUsableTrafficSample(sample(111, 111), SPEED_100G)).toBe(false);
  });
});

describe('integridade de contadores — proveniência e capacidade (regressão 49,15 Tbps)', () => {
  it('regressão 18/12: baseline Counter32 seguido de Counter64 nunca calcula delta (49,15 Tbps -> baseline)', () => {
    // O poll anterior caiu no fallback legado (32 bits) e gravou contadores baixos.
    // O poll seguinte voltou ao HC (64 bits): a diferença bruta renderia dezenas de Tbps.
    const previous32 = 1_234_567_890n;
    const current64 = 1_927_522_315_590_187n;
    const rate = evaluateTrafficRate({
      currentInOctets: current64,
      currentOutOctets: current64,
      previousInOctets: previous32,
      previousOutOctets: previous32,
      seconds: 313.7,
      speedBps: 0n,
      capacityLimitBps: null,
      counterWidth: 64,
      counterSource: 'HC',
      previousCounterWidth: 32,
      previousCounterSource: 'LEGACY',
    });
    expect(rate.usable).toBe(false);
    expect(rate.discontinuity).toBe(false);
    expect(rate.reason).toBe('COUNTER_WIDTH_CHANGED');
    expect(rate.rxBps).toBe(0);
    expect(rate.txBps).toBe(0);
  });

  it('mudança de origem/mesma largura e proveniência desconhecida forçam baseline', () => {
    const base = {
      currentInOctets: 2_000n,
      currentOutOctets: 2_000n,
      previousInOctets: 1_000n,
      previousOutOctets: 1_000n,
      seconds: 60,
      speedBps: HUNDRED_G,
    };
    expect(
      evaluateTrafficRate({
        ...base,
        counterWidth: 64,
        counterSource: 'HC',
        previousCounterWidth: 64,
        previousCounterSource: 'LEGACY',
      }),
    ).toMatchObject({ usable: false, reason: 'COUNTER_SOURCE_CHANGED' });
    expect(
      evaluateTrafficRate({
        ...base,
        counterWidth: 64,
        counterSource: 'HC',
        previousCounterWidth: null,
        previousCounterSource: null,
      }),
    ).toMatchObject({ usable: false, reason: 'COUNTER_PROVENANCE_UNKNOWN' });
  });

  it('Counter32 usa wrap plausível (não confunde com reset) e continua aceitando intervalos válidos', () => {
    const seconds = 60;
    const wrapDelta = 5n;
    const rate = evaluateTrafficRate({
      currentInOctets: 3n,
      currentOutOctets: 3n,
      previousInOctets: 0xffff_fffen,
      previousOutOctets: 0xffff_fffen,
      seconds,
      speedBps: 1_000_000_000n,
      counterWidth: 32,
      counterSource: 'LEGACY',
      previousCounterWidth: 32,
      previousCounterSource: 'LEGACY',
    });
    expect(rate.usable).toBe(true);
    expect(rate.rxBps).toBeCloseTo((Number(wrapDelta) * 8) / seconds, 6);

    const reset = evaluateTrafficRate({
      currentInOctets: 1_000n,
      currentOutOctets: 1_000n,
      previousInOctets: 500_000_000n,
      previousOutOctets: 500_000_000n,
      seconds,
      speedBps: 1_000_000_000n,
      counterWidth: 32,
      counterSource: 'LEGACY',
      previousCounterWidth: 32,
      previousCounterSource: 'LEGACY',
    });
    expect(reset).toMatchObject({ usable: false, discontinuity: true, reason: 'DISCONTINUITY' });
  });

  it('intervalo inválido com baseline existente vira baseline (nunca zero utilizável)', () => {
    const rate = evaluateTrafficRate({
      currentInOctets: 2_000n,
      currentOutOctets: 2_000n,
      previousInOctets: 1_000n,
      previousOutOctets: 1_000n,
      seconds: 0,
      speedBps: HUNDRED_G,
      counterWidth: 64,
      counterSource: 'HC',
      previousCounterWidth: 64,
      previousCounterSource: 'HC',
    });
    expect(rate.usable).toBe(false);
    expect(rate.reason).toBe('INVALID_INTERVAL');
  });

  it('capacidade por evidência: 400G/800G aceitos; agregado sem speed rejeita taxa acima da soma física conhecida', () => {
    const fourHundredG = 400n * BigInt(GIGA);
    const octets400 = octetsFor(380 * GIGA, 60);
    const valid400 = evaluateTrafficRate({
      currentInOctets: octets400,
      currentOutOctets: octets400,
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: 60,
      speedBps: 0n,
      capacityLimitBps: Number(fourHundredG) * 1.1,
      counterWidth: 64,
      counterSource: 'HC',
      previousCounterWidth: 64,
      previousCounterSource: 'HC',
    });
    expect(valid400.usable).toBe(true);

    const impossibleAggregate = evaluateTrafficRate({
      currentInOctets: 1_000_000_000_000n,
      currentOutOctets: 0n,
      previousInOctets: 0n,
      previousOutOctets: 0n,
      seconds: 60,
      speedBps: 0n,
      capacityLimitBps: Number(100n * BigInt(GIGA)), // soma física de evidência
      counterWidth: 64,
      counterSource: 'HC',
      previousCounterWidth: 64,
      previousCounterSource: 'HC',
    });
    expect(impossibleAggregate).toMatchObject({ usable: false, reason: 'ABOVE_CAPACITY' });
  });
});

describe('leitura com teto resolvido por evidência de capacidade (Vlanif)', () => {
  const sample = (rxBps: number, txBps = rxBps) => ({ rxBps, txBps });
  const VLAN_LIMIT = 21 * GIGA; // soma física de evidência (sem tolerância)

  it('aceita tráfego real de ~5 Gbps numa Vlanif cujo speedBps nominal é 1 Gbps', () => {
    expect(isUsableTrafficSample(sample(5 * GIGA), 1 * GIGA)).toBe(false); // regra antiga bloquearia
    expect(isUsableTrafficSampleWithinLimit(sample(5 * GIGA), VLAN_LIMIT)).toBe(true);
  });

  it('continua rejeitando sentinela de baseline e valores acima do teto físico', () => {
    expect(isUsableTrafficSampleWithinLimit(sample(BASELINE_ONLY_RATE_BPS, BASELINE_ONLY_RATE_BPS), VLAN_LIMIT)).toBe(false);
    expect(isUsableTrafficSampleWithinLimit(sample(VLAN_LIMIT + 1), VLAN_LIMIT)).toBe(false);
    expect(isUsableTrafficSampleWithinLimit(sample(VLAN_LIMIT), VLAN_LIMIT)).toBe(true);
    expect(isUsableTrafficSampleWithinLimit(sample(28 * GIGA), null)).toBe(true); // sem evidência: só sentinela
  });

  it('filtra e seleciona a amostra mais recente utilizável com o teto de evidência', () => {
    const rows = [sample(49_000 * GIGA), sample(5 * GIGA), sample(4 * GIGA)];
    expect(filterUsableTrafficSamplesWithinLimit(rows, VLAN_LIMIT)).toHaveLength(2);
    expect(pickLatestUsableTrafficSampleWithinLimit(rows, VLAN_LIMIT)?.rxBps).toBe(5 * GIGA);
    expect(pickLatestUsableTrafficSample(rows, 1n * BigInt(GIGA))).toBeNull();
  });
});
