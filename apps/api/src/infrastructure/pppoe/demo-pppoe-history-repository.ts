import { pppoeBucketStart, type PppoeHistoryRawBucket } from '@gmj/shared';
import type {
  PppoeHistoryReadResult,
  PppoeHistoryReaderQuery,
  PppoeHistoryRecorderInput,
  PppoeHistoryRepository,
} from './pppoe-history-repository';

interface DemoBucket extends PppoeHistoryRawBucket {
  updatedAt: Date;
}

/**
 * Histórico em memória para DEMO_MODE e testes de rota. Reproduz exatamente a
 * semântica do UPSERT do PostgreSQL: último valor válido vence, mínimo/máximo
 * ignoram nulos e as contagens são somadas.
 */
export class DemoPppoeHistoryRepository implements PppoeHistoryRepository {
  private readonly buckets = new Map<string, DemoBucket>();

  seed(rows: PppoeHistoryRawBucket[]): void {
    for (const row of rows) {
      this.buckets.set(`${row.deviceId}|${row.bucketStart.toISOString()}`, {
        ...row,
        updatedAt: row.bucketStart,
      });
    }
  }

  recordSample(input: PppoeHistoryRecorderInput): Promise<void> {
    const online = input.failure ? null : input.online;
    const bucketStart = pppoeBucketStart(input.at);
    const key = `${input.deviceId}|${bucketStart.toISOString()}`;
    const current = this.buckets.get(key);
    if (!current) {
      this.buckets.set(key, {
        deviceId: input.deviceId,
        bucketStart,
        onlineLast: online,
        onlineMin: online,
        onlineMax: online,
        validSamples: online === null ? 0 : 1,
        failedSamples: online === null ? 1 : 0,
        updatedAt: input.at,
      });
      return Promise.resolve();
    }
    current.onlineLast = online ?? current.onlineLast;
    if (online !== null) {
      current.onlineMin = current.onlineMin === null ? online : Math.min(current.onlineMin, online);
      current.onlineMax = current.onlineMax === null ? online : Math.max(current.onlineMax, online);
      current.validSamples += 1;
    } else {
      current.failedSamples += 1;
    }
    current.updatedAt = input.at;
    return Promise.resolve();
  }

  readBuckets(query: PppoeHistoryReaderQuery): Promise<PppoeHistoryReadResult> {
    const allowed = new Set(query.deviceIds);
    const rows = [...this.buckets.values()]
      .filter(
        (row) =>
          allowed.has(row.deviceId) &&
          row.bucketStart.getTime() >= query.from.getTime() &&
          row.bucketStart.getTime() <= query.to.getTime(),
      )
      .sort((left, right) => {
        if (left.deviceId !== right.deviceId) return left.deviceId.localeCompare(right.deviceId);
        return left.bucketStart.getTime() - right.bucketStart.getTime();
      });
    const truncated = rows.length > query.maxRows;
    const bounded = truncated ? rows.slice(0, query.maxRows) : rows;
    const lastCollectedAt = bounded.reduce<Date | null>(
      (latest, row) => (!latest || row.updatedAt > latest ? row.updatedAt : latest),
      null,
    );
    return Promise.resolve({
      rows: bounded.map(({ updatedAt: _updatedAt, ...row }) => row),
      truncated,
      lastCollectedAt,
    });
  }
}
