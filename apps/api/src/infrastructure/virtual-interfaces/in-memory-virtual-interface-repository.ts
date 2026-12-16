/**
 * Repositório em memória para testes, modo demonstração e injeção em serviços.
 * Mantém a mesma semântica do repositório Prisma: escopo por operadora, versão otimista, histórico idempotente
 * e precedência de agregado horário exato sobre aproximado.
 */
import { randomUUID } from 'node:crypto';
import type {
  VirtualInterfaceHourlyInput,
  VirtualInterfaceRepository,
  VirtualInterfaceSampleInput,
  VirtualInterfaceStored,
  VirtualInterfaceCreateRecord,
  VirtualInterfaceMetadataPatch,
  VirtualInterfaceRevisionInput,
  VirtualInterfaceStatePatch,
  VirtualInterfaceBackfillJobStored,
  VirtualInterfaceListOptions,
} from './virtual-interface-repository';
import { VirtualInterfaceConflictError, VirtualInterfaceUidConflictError } from './virtual-interface-repository';

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryVirtualInterfaceRepository implements VirtualInterfaceRepository {
  private readonly rows = new Map<string, VirtualInterfaceStored>();
  private readonly samples = new Map<string, Map<number, VirtualInterfaceSampleInput>>();
  private readonly hourly = new Map<string, Map<number, VirtualInterfaceHourlyInput>>();
  private readonly jobs = new Map<string, VirtualInterfaceBackfillJobStored>();

  private scoped(operator: string, id: string): VirtualInterfaceStored | null {
    const row = this.rows.get(id);
    return row && row.operator === operator ? row : null;
  }

  async list(operator: string, options: VirtualInterfaceListOptions): Promise<{ items: VirtualInterfaceStored[]; total: number }> {
    const q = options.q?.trim().toLowerCase() ?? '';
    const all = [...this.rows.values()]
      .filter((row) => row.operator === operator)
      .filter((row) => options.includeArchived || row.archivedAt === null)
      .filter((row) => !options.enabledOnly || row.enabled)
      .filter((row) => !q || row.name.toLowerCase().includes(q) || (row.description ?? '').toLowerCase().includes(q) || row.searchText.toLowerCase().includes(q))
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime() || left.name.localeCompare(right.name));
    const items = all.slice(options.offset, options.offset + options.limit).map((row) => clone(row));
    return { items, total: all.length };
  }

  async get(operator: string, id: string): Promise<VirtualInterfaceStored | null> {
    const row = this.scoped(operator, id);
    return row ? clone(row) : null;
  }

  async getByUid(operator: string, uid: string): Promise<VirtualInterfaceStored | null> {
    const row = [...this.rows.values()].find((item) => item.operator === operator && item.uid === uid);
    return row ? clone(row) : null;
  }

  async findActiveByMembersKey(operator: string, membersKey: string, excludeId?: string): Promise<VirtualInterfaceStored | null> {
    const row = [...this.rows.values()].find((item) => item.operator === operator && item.membersKey === membersKey && item.archivedAt === null && item.id !== excludeId);
    return row ? clone(row) : null;
  }

  async countActive(operator: string): Promise<number> {
    return [...this.rows.values()].filter((item) => item.operator === operator && item.archivedAt === null).length;
  }

  async create(input: VirtualInterfaceCreateRecord): Promise<VirtualInterfaceStored> {
    if ([...this.rows.values()].some((item) => item.operator === input.operator && item.uid === input.uid)) throw new VirtualInterfaceUidConflictError();
    const now = new Date();
    const id = `vif_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const revision = {
      id: `rev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      virtualInterfaceId: id,
      version: input.revision.version,
      effectiveFrom: input.revision.effectiveFrom,
      members: clone(input.revision.members),
      alignmentMode: input.revision.alignmentMode,
      createdById: input.revision.createdById,
      createdAt: now,
    };
    const row: VirtualInterfaceStored = {
      id,
      operator: input.operator,
      uid: input.uid,
      name: input.name,
      description: input.description,
      calculation: input.calculation,
      cadenceMode: input.cadenceMode,
      cadenceSeconds: input.cadenceSeconds,
      enabled: true,
      archivedAt: null,
      version: 1,
      currentRevisionVersion: 1,
      membersKey: input.membersKey,
      searchText: input.searchText,
      createdById: input.createdById,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastComputedBucketStart: null,
      lastCompleteBucketStart: null,
      lastStatus: 'PENDING',
      lastErrorCode: null,
      lastQuality: null,
      backfillStatus: 'IDLE',
      backfillFrom: null,
      backfillTo: null,
      backfillProcessed: 0,
      backfillInserted: 0,
      backfillSkipped: 0,
      backfillMessage: null,
      backfillStartedAt: null,
      backfillFinishedAt: null,
      createdAt: now,
      updatedAt: now,
      revisions: [revision],
    };
    this.rows.set(id, row);
    this.samples.set(id, new Map());
    this.hourly.set(id, new Map());
    return clone(row);
  }

  async updateMetadata(operator: string, id: string, patch: VirtualInterfaceMetadataPatch): Promise<VirtualInterfaceStored | null> {
    const row = this.scoped(operator, id);
    if (!row || row.archivedAt !== null || row.version !== patch.version) return null;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.description !== undefined) row.description = patch.description;
    if (patch.cadenceMode !== undefined) row.cadenceMode = patch.cadenceMode;
    if (patch.cadenceSeconds !== undefined) row.cadenceSeconds = patch.cadenceSeconds;
    if (patch.enabled !== undefined) row.enabled = patch.enabled;
    if (patch.membersKey !== undefined) row.membersKey = patch.membersKey;
    if (patch.searchText !== undefined) row.searchText = patch.searchText;
    row.version += 1;
    row.updatedAt = new Date();
    return clone(row);
  }

  async addRevision(operator: string, id: string, input: VirtualInterfaceRevisionInput): Promise<VirtualInterfaceStored | null> {
    const row = this.scoped(operator, id);
    if (!row || row.archivedAt !== null) return null;
    if (row.version !== input.expectedVersion) throw new VirtualInterfaceConflictError();
    const nextVersion = row.currentRevisionVersion + 1;
    row.revisions.push({
      id: `rev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      virtualInterfaceId: row.id,
      version: nextVersion,
      effectiveFrom: input.effectiveFrom,
      members: clone(input.members),
      alignmentMode: input.alignmentMode,
      createdById: input.createdById,
      createdAt: new Date(),
    });
    row.revisions.sort((left, right) => right.version - left.version);
    row.currentRevisionVersion = nextVersion;
    if (input.cadenceMode !== undefined) row.cadenceMode = input.cadenceMode;
    if (input.cadenceSeconds !== undefined) row.cadenceSeconds = input.cadenceSeconds;
    row.membersKey = input.membersKey;
    row.searchText = input.searchText;
    row.version += 1;
    row.lastStatus = 'PENDING';
    row.lastErrorCode = null;
    row.updatedAt = new Date();
    return clone(row);
  }

  async archive(operator: string, id: string, expectedVersion: number, at: Date): Promise<VirtualInterfaceStored | null> {
    const row = this.scoped(operator, id);
    if (!row || row.archivedAt !== null || row.version !== expectedVersion) return null;
    row.archivedAt = at;
    row.enabled = false;
    row.version += 1;
    row.updatedAt = at;
    return clone(row);
  }

  async updateState(operator: string, id: string, patch: VirtualInterfaceStatePatch): Promise<void> {
    const row = this.scoped(operator, id);
    if (!row) return;
    Object.assign(row, patch);
    row.updatedAt = new Date();
  }

  async upsertSamples(operator: string, virtualInterfaceId: string, samples: readonly VirtualInterfaceSampleInput[]): Promise<number> {
    if (!this.scoped(operator, virtualInterfaceId)) return 0;
    const map = this.samples.get(virtualInterfaceId) ?? new Map<number, VirtualInterfaceSampleInput>();
    let count = 0;
    for (const sample of samples) {
      map.set(sample.timestamp.getTime(), clone(sample));
      count += 1;
    }
    this.samples.set(virtualInterfaceId, map);
    return count;
  }

  async upsertHourly(operator: string, virtualInterfaceId: string, rows: readonly VirtualInterfaceHourlyInput[]): Promise<number> {
    if (!this.scoped(operator, virtualInterfaceId)) return 0;
    const map = this.hourly.get(virtualInterfaceId) ?? new Map<number, VirtualInterfaceHourlyInput>();
    let count = 0;
    for (const row of rows) {
      const key = row.bucketStart.getTime();
      const existing = map.get(key);
      if (existing && existing.source !== 'BACKFILL_HOURLY' && row.source === 'BACKFILL_HOURLY') continue;
      map.set(key, clone(row));
      count += 1;
    }
    this.hourly.set(virtualInterfaceId, map);
    return count;
  }

  async aggregateHourlyFromSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<number> {
    if (!this.scoped(operator, virtualInterfaceId)) return 0;
    const map = this.samples.get(virtualInterfaceId) ?? new Map<number, VirtualInterfaceSampleInput>();
    const grouped = new Map<number, VirtualInterfaceSampleInput[]>();
    if (to.getTime() <= from.getTime()) return 0;
    const firstHour = Math.floor(from.getTime() / 3_600_000) * 3_600_000;
    const lastHourExclusive = Math.floor((to.getTime() - 1) / 3_600_000) * 3_600_000 + 3_600_000;
    for (const sample of map.values()) {
      const t = sample.timestamp.getTime();
      if (t < firstHour || t >= lastHourExclusive) continue;
      const hour = Math.floor(t / 3_600_000) * 3_600_000;
      grouped.set(hour, [...(grouped.get(hour) ?? []), sample]);
    }
    const rows: VirtualInterfaceHourlyInput[] = [];
    for (const [hour, list] of grouped) {
      const rx = list.map((item) => item.rxBps);
      const tx = list.map((item) => item.txBps);
      rows.push({
        bucketStart: new Date(hour),
        sampleCount: list.length,
        rxBpsAvg: rx.reduce((a, b) => a + b, 0) / list.length,
        rxBpsMin: Math.min(...rx),
        rxBpsMax: Math.max(...rx),
        txBpsAvg: tx.reduce((a, b) => a + b, 0) / list.length,
        txBpsMin: Math.min(...tx),
        txBpsMax: Math.max(...tx),
        quality: list.some((item) => item.quality === 'ALIGNED') ? 'ALIGNED' : 'COMPLETE',
        source: 'SCHEDULER',
        firstSampleAt: new Date(Math.min(...list.map((item) => item.timestamp.getTime()))),
        lastSampleAt: new Date(Math.max(...list.map((item) => item.timestamp.getTime()))),
      });
    }
    return this.upsertHourly(operator, virtualInterfaceId, rows);
  }

  async pruneSamplesBefore(operator: string, cutoff: Date): Promise<number> {
    let count = 0;
    for (const [id, map] of this.samples) {
      if (!this.scoped(operator, id)) continue;
      for (const key of [...map.keys()]) if (key < cutoff.getTime()) { map.delete(key); count += 1; }
    }
    return count;
  }

  async pruneHourlyBefore(operator: string, cutoff: Date): Promise<number> {
    let count = 0;
    for (const [id, map] of this.hourly) {
      if (!this.scoped(operator, id)) continue;
      for (const key of [...map.keys()]) if (key < cutoff.getTime()) { map.delete(key); count += 1; }
    }
    return count;
  }

  async listSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceSampleInput & { virtualInterfaceId: string }>> {
    if (!this.scoped(operator, virtualInterfaceId)) return [];
    return [...(this.samples.get(virtualInterfaceId)?.values() ?? [])]
      .filter((sample) => sample.timestamp.getTime() >= from.getTime() && sample.timestamp.getTime() < to.getTime())
      .sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime())
      .map((sample) => ({ ...clone(sample), virtualInterfaceId }));
  }

  async listHourly(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceHourlyInput & { virtualInterfaceId: string }>> {
    if (!this.scoped(operator, virtualInterfaceId)) return [];
    return [...(this.hourly.get(virtualInterfaceId)?.values() ?? [])]
      .filter((row) => row.bucketStart.getTime() >= from.getTime() && row.bucketStart.getTime() < to.getTime())
      .sort((left, right) => left.bucketStart.getTime() - right.bucketStart.getTime())
      .map((row) => ({ ...clone(row), virtualInterfaceId }));
  }

  async createBackfillJob(input: { virtualInterfaceId: string; mode: string; fromAt: Date; toAt: Date; createdById: string | null }): Promise<VirtualInterfaceBackfillJobStored> {
    const row: VirtualInterfaceBackfillJobStored = {
      id: `job_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      virtualInterfaceId: input.virtualInterfaceId,
      mode: input.mode,
      fromAt: input.fromAt,
      toAt: input.toAt,
      status: 'PENDING',
      processedBuckets: 0,
      insertedBuckets: 0,
      skippedBuckets: 0,
      message: null,
      createdById: input.createdById,
      startedAt: null,
      finishedAt: null,
      createdAt: new Date(),
    };
    this.jobs.set(row.id, row);
    return clone(row);
  }

  async updateBackfillJob(id: string, patch: Partial<Pick<VirtualInterfaceBackfillJobStored, 'status' | 'processedBuckets' | 'insertedBuckets' | 'skippedBuckets' | 'message' | 'startedAt' | 'finishedAt'>>): Promise<void> {
    const row = this.jobs.get(id);
    if (row) Object.assign(row, patch);
  }

  async listBackfillJobs(virtualInterfaceId: string, limit = 20): Promise<VirtualInterfaceBackfillJobStored[]> {
    return [...this.jobs.values()]
      .filter((job) => job.virtualInterfaceId === virtualInterfaceId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, limit)
      .map((job) => clone(job));
  }
}
