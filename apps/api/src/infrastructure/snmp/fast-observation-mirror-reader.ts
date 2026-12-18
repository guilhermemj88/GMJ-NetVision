import type {
  FastCounterReading,
  FastTrafficReader,
  FastTrafficTarget,
} from './fast-traffic-types';

/**
 * Linha bruta de `MitigationTrafficObservation` (banco operacional, somente
 * leitura para o observador). Os campos numéricos chegam como Decimal/string
 * do Prisma; a conversão para bigint é feita sem passar por Number.
 */
export interface ApiObservationMirrorRow {
  deviceId: string;
  interfaceId: string;
  ifIndex: bigint | number | string;
  interfaceName: string;
  requestStartedAt: Date | string;
  collectedAt: Date | string;
  inOctets: bigint | number | string | { toString(): string };
  outOctets: bigint | number | string | { toString(): string };
  uptimeTicks: bigint | number | string | { toString(): string };
  discontinuityTicks: bigint | number | string | { toString(): string };
  lastChangeTicks: bigint | number | string | { toString(): string };
  adminStatus: number;
  operStatus: number;
  speedBps?: bigint | number | string | { toString(): string } | null;
  quality?: string | null;
}

export interface ApiObservationMirrorSource {
  findLatest(interfaceId: string): Promise<ApiObservationMirrorRow | null>;
}

export interface ApiObservationMirrorReaderOptions {
  maxAgeMs: number;
  now?: () => Date;
  maxFutureSkewMs?: number;
  onHit?: () => void;
  onFallback?: (reason: string) => void;
}

export interface ApiObservationMirrorStatus {
  enabled: true;
  hits: number;
  fallbacks: number;
  lastFallbackReason: string | null;
  maxAgeMs: number;
}

function asBigInt(value: unknown, field: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error(`NEGATIVE_${field}`);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`INVALID_${field}`);
    return BigInt(value);
  }
  const text =
    typeof value === 'string'
      ? value
      : value !== null && typeof value === 'object' && 'toString' in value
        ? value.toString()
        : '';
  if (!/^\d+$/.test(text)) throw new Error(`INVALID_${field}`);
  return BigInt(text);
}

function asDate(value: Date | string, field: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`INVALID_${field}`);
  return date;
}

function asStatus(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`INVALID_${field}`);
  return n;
}

/**
 * Reaproveita a amostra bruta que o Fast polling da API já gravou no banco
 * operacional, evitando um segundo GET SNMP no mesmo equipamento/interface.
 *
 * O espelho só é usado quando TODAS as interfaces do lote têm amostra fresca,
 * com identidade compatível e contadores válidos. Qualquer ausência, atraso,
 * divergência de inventário ou falha de leitura cai integralmente no leitor
 * SNMP local — preservando o isolamento e a detecção rápida do observador.
 */
export class ApiObservationMirrorReader implements FastTrafficReader {
  private hits = 0;
  private fallbacks = 0;
  private lastFallbackReason: string | null = null;
  private readonly maxFutureSkewMs: number;
  private readonly now: () => Date;

  constructor(
    private readonly source: ApiObservationMirrorSource,
    private readonly fallback: FastTrafficReader,
    private readonly options: ApiObservationMirrorReaderOptions,
  ) {
    this.maxFutureSkewMs = options.maxFutureSkewMs ?? 5_000;
    this.now = options.now ?? (() => new Date());
  }

  status(): ApiObservationMirrorStatus {
    return {
      enabled: true,
      hits: this.hits,
      fallbacks: this.fallbacks,
      lastFallbackReason: this.lastFallbackReason,
      maxAgeMs: this.options.maxAgeMs,
    };
  }

  async read(targets: FastTrafficTarget[]): Promise<FastCounterReading[]> {
    if (!targets.length) return [];
    const first = targets[0]!;
    if (targets.length > 4 || targets.some((t) => t.deviceId !== first.deviceId)) {
      // Preserva a validação e o contrato de erro do leitor SNMP.
      return this.fallback.read(targets);
    }
    let rows: Array<ApiObservationMirrorRow | null>;
    try {
      rows = await Promise.all(targets.map((t) => this.source.findLatest(t.interfaceId)));
    } catch {
      return this.useFallback(targets, 'SOURCE_UNAVAILABLE');
    }
    const now = this.now().getTime();
    const readings: FastCounterReading[] = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]!;
        const row = rows[i];
        if (!row) return this.useFallback(targets, 'MIRROR_MISSING');
        const reason = this.invalidReason(row, target, now);
        if (reason) return this.useFallback(targets, reason);
        readings.push(this.toReading(row, target));
      }
    } catch {
      return this.useFallback(targets, 'INVALID_MIRROR_ROW');
    }
    this.hits++;
    this.options.onHit?.();
    return readings;
  }

  private useFallback(targets: FastTrafficTarget[], reason: string): Promise<FastCounterReading[]> {
    this.fallbacks++;
    this.lastFallbackReason = reason;
    this.options.onFallback?.(reason);
    return this.fallback.read(targets);
  }

  private invalidReason(row: ApiObservationMirrorRow, target: FastTrafficTarget, now: number): string | null {
    if (
      row.deviceId !== target.deviceId ||
      row.interfaceId !== target.interfaceId ||
      Number(row.ifIndex) !== target.ifIndex ||
      row.interfaceName !== target.interfaceName
    ) {
      return 'IDENTITY_MISMATCH';
    }
    if (row.quality === 'IDENTITY_MISMATCH' || row.quality === 'INVALID_COUNTER') {
      return `MIRROR_QUALITY_${row.quality}`;
    }
    const collectedAt = asDate(row.collectedAt, 'collectedAt').getTime();
    const requestStartedAt = asDate(row.requestStartedAt, 'requestStartedAt').getTime();
    if (requestStartedAt > collectedAt) return 'INVALID_MIRROR_INTERVAL';
    const age = now - collectedAt;
    if (age < -this.maxFutureSkewMs) return 'MIRROR_FUTURE';
    if (age > this.options.maxAgeMs) return 'MIRROR_STALE';
    return null;
  }

  private toReading(row: ApiObservationMirrorRow, target: FastTrafficTarget): FastCounterReading {
    const requestStartedAt = asDate(row.requestStartedAt, 'requestStartedAt');
    const collectedAt = asDate(row.collectedAt, 'collectedAt');
    const inOctets = asBigInt(row.inOctets, 'inOctets');
    const outOctets = asBigInt(row.outOctets, 'outOctets');
    const uptimeTicks = asBigInt(row.uptimeTicks, 'uptimeTicks');
    const discontinuityTicks = asBigInt(row.discontinuityTicks, 'discontinuityTicks');
    const lastChangeTicks = asBigInt(row.lastChangeTicks, 'lastChangeTicks');
    const adminStatus = asStatus(row.adminStatus, 'adminStatus');
    const operStatus = asStatus(row.operStatus, 'operStatus');
    let speedBps: bigint | null = null;
    if (row.speedBps !== undefined && row.speedBps !== null) {
      const parsed = asBigInt(row.speedBps, 'speedBps');
      if (parsed > 0n) speedBps = parsed;
    }
    if (speedBps === null) speedBps = target.speedBps;
    return {
      deviceId: row.deviceId,
      interfaceId: row.interfaceId,
      ifIndex: target.ifIndex,
      interfaceName: row.interfaceName,
      requestStartedAt,
      collectedAt,
      inOctets,
      outOctets,
      uptimeTicks,
      discontinuityTicks,
      lastChangeTicks,
      adminStatus,
      operStatus,
      speedBps,
    };
  }
}

export interface FastObserverMirrorConfig {
  enabled: boolean;
  maxAgeMs: number;
}

export function fastObserverMirrorConfig(
  env: Record<string, string | undefined> = process.env,
): FastObserverMirrorConfig {
  const enabledRaw = env.MITIGATION_FAST_OBSERVER_MIRROR_ENABLED?.trim().toLowerCase();
  const enabled = enabledRaw === undefined ? true : !['0', 'false', 'no', 'off'].includes(enabledRaw);
  const raw = env.MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS;
  const parsed = raw === undefined || raw.trim() === '' ? 20_000 : Number(raw);
  const maxAgeMs =
    Number.isFinite(parsed) && parsed >= 1_000 && parsed <= 120_000 ? Math.round(parsed) : 20_000;
  return { enabled, maxAgeMs };
}
