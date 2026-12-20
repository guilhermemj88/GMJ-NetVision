/**
 * Avaliação fail-safe da taxa de tráfego derivada de contadores SNMP (IF-MIB).
 *
 * Bug real (POP IMPLANTAR, SPO-EQUINIX-6750-MPLS-01 / 100GE1/0/4): uma leitura
 * anômala do contador (valor menor que o anterior, típico de cache do
 * equipamento) virava um sample de 0 bps que substituía o baseline. O poll
 * seguinte comparava o contador normal com esse valor baixo e gerava um pico
 * fisicamente impossível (124,68 Gbps numa interface de 100 Gbps).
 *
 * Regras desta função:
 *
 * - descontinuidade (`current < previous` em octets de entrada ou saída) →
 *   amostra **não utilizável** para tráfego, mas o contador atual vira o novo
 *   baseline (rebase), para o próximo delta partir do valor certo;
 * - taxa acima da capacidade da interface + tolerância → amostra **não
 *   utilizável**, também com rebase;
 * - intervalo acima de `STALE_COUNTER_SAMPLE_SECONDS` (polling parado/host
 *   inalcançável) → **BASELINE**: uma média de horas não é a taxa atual;
 * - `speedBps` desconhecido → não há como validar capacidade; o cálculo é
 *   mantido (comportamento seguro e documentado) e só a descontinuidade é
 *   rejeitada;
 * - primeiro sample (sem baseline) ou intervalo não positivo → 0 bps, como
 *   sempre foi (o baseline é estabelecido aqui).
 *
 * A amostra não utilizável é persistida como linha de **baseline** com a taxa
 * sentinela `BASELINE_ONLY_RATE_BPS`. Os leitores de tráfego filtram essa
 * sentinela, então ela nunca aparece em histórico, BGP, mapa ou mitigação —
 * mas o contador fica rebaseado para o próximo poll.
 */

/** Taxa sentinela gravada apenas para rebasear o contador (nunca vai para consumidores). */
export const BASELINE_ONLY_RATE_BPS = -1;

/**
 * Intervalo MÁXIMO entre duas leituras de contador para a taxa continuar sendo
 * "atual" (F9.6). Acima disso o delta cobre horas e a média não representa o
 * tráfego de agora: a amostra vira BASELINE (rebase) e o próximo poll — já
 * respeitando `MIN_COUNTER_SAMPLE_SECONDS` — produz a taxa real.
 *
 * 15 minutos = 15× o intervalo padrão de polling (60 s) e metade do menor
 * período de histórico agregado que ainda mostra "agora" (1h em buckets de 1 min).
 */
export const STALE_COUNTER_SAMPLE_SECONDS = 15 * 60;

/**
 * Tolerância sobre `speedBps` para absorver overhead/jitter de contadores SNMP e
 * `speedBps` arredondado para baixo.
 *
 * 10% aceita rajadas legítimas (ex.: 105 Gbps num link de 100G) e rejeita o pico
 * observado em produção (124,68 Gbps = +24,7%). Coberto por teste.
 */
export const COUNTER_RATE_TOLERANCE_RATIO = 0.1;

export type TrafficRateInvalidReason =
  | 'DISCONTINUITY'
  | 'ABOVE_CAPACITY'
  | 'STALE_INTERVAL'
  | 'COUNTER_WIDTH_CHANGED'
  | 'COUNTER_SOURCE_CHANGED'
  | 'COUNTER_PROVENANCE_UNKNOWN'
  | 'INVALID_INTERVAL'
  | 'INVALID_COUNTER';

export type CounterWidth = 32 | 64;

export interface TrafficRateInput {
  currentInOctets: bigint;
  currentOutOctets: bigint;
  previousInOctets?: bigint | undefined;
  previousOutOctets?: bigint | undefined;
  /** Intervalo real entre as duas leituras, em segundos. */
  seconds: number;
  /** Capacidade da interface (`Interface.speedBps`), quando conhecida. */
  speedBps?: bigint | number | null | undefined;
  /** Limite aceito absoluto (evidência de capacidade já resolvida); sobrepõe speedBps. */
  capacityLimitBps?: number | null | undefined;
  /** Proveniência do contador atual. Quando informada, precisa ser compatível com a anterior. */
  counterWidth?: CounterWidth | null | undefined;
  counterSource?: string | null | undefined;
  previousCounterWidth?: CounterWidth | null | undefined;
  previousCounterSource?: string | null | undefined;
}

export interface TrafficRateResult {
  rxBps: number;
  txBps: number;
  /** Teto aceito (`speedBps` + tolerância); `null` quando a capacidade é desconhecida. */
  limitBps: number | null;
  discontinuity: boolean;
  aboveCapacity: boolean;
  /** `false` ⇒ persistir apenas como baseline (sem tráfego para consumidores). */
  usable: boolean;
  reason: TrafficRateInvalidReason | null;
}

function toPositiveNumber(value: bigint | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const numeric = typeof value === 'bigint' ? Number(value) : value;
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

const COUNTER_32_MAX = 0xffff_ffffn;
const COUNTER_64_MAX = 0xffff_ffff_ffff_ffffn;
const COUNTER_32_WRAP_HIGH = (COUNTER_32_MAX * 3n) / 4n;
const COUNTER_32_WRAP_LOW = COUNTER_32_MAX / 4n;

function counterDelta(
  current: bigint,
  previous: bigint,
  width: CounterWidth | null | undefined,
): { delta: bigint | null; discontinuity: boolean; invalid: boolean } {
  if (width === 32 && (current > COUNTER_32_MAX || previous > COUNTER_32_MAX)) {
    return { delta: null, discontinuity: false, invalid: true };
  }
  if (width === 64 && (current > COUNTER_64_MAX || previous > COUNTER_64_MAX)) {
    return { delta: null, discontinuity: false, invalid: true };
  }
  if (current >= previous) return { delta: current - previous, discontinuity: false, invalid: false };
  if (width === 32 && previous >= COUNTER_32_WRAP_HIGH && current <= COUNTER_32_WRAP_LOW) {
    return {
      delta: COUNTER_32_MAX - previous + 1n + current,
      discontinuity: false,
      invalid: false,
    };
  }
  return { delta: null, discontinuity: true, invalid: false };
}

function octetsToBps(octets: bigint, seconds: number): number {
  if (seconds <= 0) return 0;
  // Os contadores IF-MIB são em octetos; a taxa apresentada é em bits por segundo.
  const value = Number(octets * 8n) / seconds;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Teto aceito para uma capacidade conhecida (`speedBps + tolerância`).
 * `null` quando a capacidade é desconhecida/zero (não há teto a aplicar).
 */
export function acceptedTrafficLimitBps(speedBps?: bigint | number | null): number | null {
  const speed = toPositiveNumber(speedBps);
  return speed === null ? null : speed * (1 + COUNTER_RATE_TOLERANCE_RATIO);
}

/**
 * Regra ÚNICA de validade de uma amostra já persistida — a mesma usada na
 * escrita (`evaluateTrafficRate`) e o que os leitores read-side aplicam:
 *
 * - sentinela `BASELINE_ONLY_RATE_BPS` (rebase de contador) nunca é tráfego;
 * - com `speedBps` conhecido, rx/tx válidos somente até `speedBps × (1 + 10%)`;
 * - sem `speedBps` conhecido, mantém o comportamento anterior (só a sentinela).
 */
export function isUsableTrafficSample(
  sample: { rxBps: number; txBps: number },
  speedBps?: bigint | number | null,
): boolean {
  return isUsableTrafficSampleWithinLimit(sample, acceptedTrafficLimitBps(speedBps));
}

/**
 * Mesma regra de `isUsableTrafficSample`, porém com o teto já resolvido por evidência de
 * capacidade (`resolveInterfaceCapacityEvidence(...).limitBps`) — usado pelo leitor para que
 * a regra de escrita e a de leitura sejam idênticas (inclui `Vlanif` com teto físico do equipamento).
 */
export function isUsableTrafficSampleWithinLimit(
  sample: { rxBps: number; txBps: number },
  limitBps: number | null,
): boolean {
  if (sample.rxBps <= BASELINE_ONLY_RATE_BPS || sample.txBps <= BASELINE_ONLY_RATE_BPS) {
    return false;
  }
  if (limitBps === null) return true;
  return sample.rxBps <= limitBps && sample.txBps <= limitBps;
}

/** Mantém apenas amostras utilizáveis (sentinela + teto de capacidade). */
export function filterUsableTrafficSamples<T extends { rxBps: number; txBps: number }>(
  rows: readonly T[],
  speedBps?: bigint | number | null,
): T[] {
  return rows.filter((row) => isUsableTrafficSample(row, speedBps));
}

/** Mesma filtragem porém com teto resolvido por evidência. */
export function filterUsableTrafficSamplesWithinLimit<T extends { rxBps: number; txBps: number }>(
  rows: readonly T[],
  limitBps: number | null,
): T[] {
  return rows.filter((row) => isUsableTrafficSampleWithinLimit(row, limitBps));
}

/**
 * Primeira amostra utilizável de uma lista ordenada do mais novo para o mais
 * antigo. Se o sample mais recente for inválido, devolve o último válido
 * anterior — nunca `null` só porque o topo está inválido.
 */
export function pickLatestUsableTrafficSample<T extends { rxBps: number; txBps: number }>(
  rows: readonly T[],
  speedBps?: bigint | number | null,
): T | null {
  return pickLatestUsableTrafficSampleWithinLimit(rows, acceptedTrafficLimitBps(speedBps));
}

/** Mesma seleção porém com teto resolvido por evidência. */
export function pickLatestUsableTrafficSampleWithinLimit<T extends { rxBps: number; txBps: number }>(
  rows: readonly T[],
  limitBps: number | null,
): T | null {
  for (const row of rows) {
    if (isUsableTrafficSampleWithinLimit(row, limitBps)) return row;
  }
  return null;
}

export function evaluateTrafficRate(input: TrafficRateInput): TrafficRateResult {
  const explicitLimit =
    input.capacityLimitBps === undefined
      ? undefined
      : toPositiveNumber(input.capacityLimitBps);
  const limitBps = explicitLimit !== undefined ? explicitLimit : acceptedTrafficLimitBps(input.speedBps);
  const { previousInOctets, previousOutOctets, seconds } = input;
  const hasPrevious = previousInOctets !== undefined && previousOutOctets !== undefined;
  const provenanceProvided =
    input.counterWidth !== undefined ||
    input.counterSource !== undefined ||
    input.previousCounterWidth !== undefined ||
    input.previousCounterSource !== undefined;

  const invalidProvenance = (reason: TrafficRateInvalidReason): TrafficRateResult => ({
    rxBps: 0,
    txBps: 0,
    limitBps,
    discontinuity: false,
    aboveCapacity: false,
    usable: false,
    reason,
  });

  if (provenanceProvided) {
    const currentSpecified = input.counterWidth !== undefined || input.counterSource !== undefined;
    if (currentSpecified) {
      if (
        (input.counterWidth !== 32 && input.counterWidth !== 64) ||
        typeof input.counterSource !== 'string' ||
        input.counterSource.trim().length === 0
      ) {
        return invalidProvenance('COUNTER_PROVENANCE_UNKNOWN');
      }
    }
    if (hasPrevious) {
      if (
        (input.previousCounterWidth !== 32 && input.previousCounterWidth !== 64) ||
        typeof input.previousCounterSource !== 'string' ||
        input.previousCounterSource.trim().length === 0 ||
        !currentSpecified
      ) {
        return invalidProvenance('COUNTER_PROVENANCE_UNKNOWN');
      }
      if (input.previousCounterWidth !== input.counterWidth) {
        return invalidProvenance('COUNTER_WIDTH_CHANGED');
      }
      if (input.previousCounterSource !== input.counterSource) {
        return invalidProvenance('COUNTER_SOURCE_CHANGED');
      }
    }
  }

  // Sem baseline: o próprio poll estabelece o baseline (comportamento historico).
  if (!hasPrevious) {
    return {
      rxBps: 0,
      txBps: 0,
      limitBps,
      discontinuity: false,
      aboveCapacity: false,
      usable: true,
      reason: null,
    };
  }

  // Há baseline, mas o intervalo não permite calcular taxa; nunca vira zero utilizável.
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return invalidProvenance('INVALID_INTERVAL');
  }

  if (
    input.currentInOctets < 0n ||
    input.currentOutOctets < 0n ||
    previousInOctets! < 0n ||
    previousOutOctets! < 0n
  ) {
    return invalidProvenance('INVALID_COUNTER');
  }

  const width = provenanceProvided ? (input.counterWidth as CounterWidth) : undefined;
  const inDelta = counterDelta(input.currentInOctets, previousInOctets!, width);
  const outDelta = counterDelta(input.currentOutOctets, previousOutOctets!, width);
  if (inDelta.invalid || outDelta.invalid) {
    return invalidProvenance('INVALID_COUNTER');
  }
  if (inDelta.discontinuity || outDelta.discontinuity) {
    return {
      rxBps: 0,
      txBps: 0,
      limitBps,
      discontinuity: true,
      aboveCapacity: false,
      usable: false,
      reason: 'DISCONTINUITY',
    };
  }

  const rxBps = octetsToBps(inDelta.delta ?? 0n, seconds);
  const txBps = octetsToBps(outDelta.delta ?? 0n, seconds);
  const aboveCapacity = limitBps !== null && (rxBps > limitBps || txBps > limitBps);
  const staleInterval = seconds > STALE_COUNTER_SAMPLE_SECONDS;

  if (aboveCapacity) {
    return {
      rxBps,
      txBps,
      limitBps,
      discontinuity: false,
      aboveCapacity: true,
      usable: false,
      reason: 'ABOVE_CAPACITY',
    };
  }

  /**
   * Gap longo (polling parado, host inalcançável): a média do intervalo inteiro
   * NÃO é a taxa atual. Persistir como baseline evita um número plausível e
   * enganoso no histórico/painel; o próximo poll com delta curto volta a valer.
   */
  if (staleInterval) {
    return {
      rxBps,
      txBps,
      limitBps,
      discontinuity: false,
      aboveCapacity: false,
      usable: false,
      reason: 'STALE_INTERVAL',
    };
  }

  return {
    rxBps,
    txBps,
    limitBps,
    discontinuity: false,
    aboveCapacity: false,
    usable: true,
    reason: null,
  };
}
