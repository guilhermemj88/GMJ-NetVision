/**
 * Repositório Prisma das interfaces virtuais. Toda consulta é filtrada por operadora; históricos e revisões
 * são persistidos em tabelas próprias e nunca alteram o inventário físico.
 */
import type { PrismaClient } from '../../generated/prisma';
import { Prisma } from '../../generated/prisma';
import type { VirtualInterfaceMemberSnapshot } from '@gmj/shared';
import {
  VirtualInterfaceConflictError,
  VirtualInterfaceUidConflictError,
  type VirtualInterfaceBackfillJobStored,
  type VirtualInterfaceCreateRecord,
  type VirtualInterfaceHourlyInput,
  type VirtualInterfaceListOptions,
  type VirtualInterfaceMetadataPatch,
  type VirtualInterfaceRepository,
  type VirtualInterfaceRevisionInput,
  type VirtualInterfaceRevisionStored,
  type VirtualInterfaceSampleInput,
  type VirtualInterfaceStatePatch,
  type VirtualInterfaceStored,
} from './virtual-interface-repository';

type VirtualDb = Pick<
  PrismaClient,
  | 'virtualInterface'
  | 'virtualInterfaceRevision'
  | 'virtualInterfaceSample'
  | 'virtualInterfaceHourly'
  | 'virtualInterfaceBackfillJob'
  | '$transaction'
  | '$executeRawUnsafe'
>;

const BASE_SELECT = {
  id: true,
  operator: true,
  uid: true,
  name: true,
  description: true,
  calculation: true,
  cadenceMode: true,
  cadenceSeconds: true,
  enabled: true,
  archivedAt: true,
  version: true,
  currentRevisionVersion: true,
  membersKey: true,
  searchText: true,
  createdById: true,
  lastAttemptAt: true,
  lastSuccessAt: true,
  lastComputedBucketStart: true,
  lastCompleteBucketStart: true,
  lastStatus: true,
  lastErrorCode: true,
  lastQuality: true,
  backfillStatus: true,
  backfillFrom: true,
  backfillTo: true,
  backfillProcessed: true,
  backfillInserted: true,
  backfillSkipped: true,
  backfillMessage: true,
  backfillStartedAt: true,
  backfillFinishedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

type RevisionRow = {
  id: string;
  virtualInterfaceId: string;
  version: number;
  effectiveFrom: Date;
  members: unknown;
  alignmentMode: string;
  createdById: string | null;
  createdAt: Date;
};

type VirtualRow = Record<string, unknown> & { revisions?: RevisionRow[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function membersOf(value: unknown): VirtualInterfaceMemberSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((item, index) => ({
      interfaceId: String(item.interfaceId ?? ''),
      deviceId: String(item.deviceId ?? ''),
      hostname: String(item.hostname ?? ''),
      interfaceName: String(item.interfaceName ?? ''),
      alias: typeof item.alias === 'string' ? item.alias : null,
      description: typeof item.description === 'string' ? item.description : null,
      order: typeof item.order === 'number' ? item.order : index,
    }))
    .filter((item) => item.interfaceId.length > 0);
}

function revisionOf(row: RevisionRow): VirtualInterfaceRevisionStored {
  return {
    id: row.id,
    virtualInterfaceId: row.virtualInterfaceId,
    version: row.version,
    effectiveFrom: row.effectiveFrom,
    members: membersOf(row.members),
    alignmentMode: 'HOLD_WITHIN_CADENCE',
    createdById: row.createdById,
    createdAt: row.createdAt,
  };
}

function storedOf(row: VirtualRow): VirtualInterfaceStored {
  const quality = isRecord(row.lastQuality) ? row.lastQuality : null;
  return {
    id: String(row.id),
    operator: String(row.operator),
    uid: String(row.uid),
    name: String(row.name),
    description: typeof row.description === 'string' ? row.description : null,
    calculation: 'SUM_TRAFFIC',
    cadenceMode: row.cadenceMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
    cadenceSeconds: Number(row.cadenceSeconds),
    enabled: row.enabled === true,
    archivedAt: row.archivedAt instanceof Date ? row.archivedAt : row.archivedAt ? new Date(String(row.archivedAt)) : null,
    version: Number(row.version),
    currentRevisionVersion: Number(row.currentRevisionVersion),
    membersKey: String(row.membersKey),
    searchText: String(row.searchText ?? ''),
    createdById: typeof row.createdById === 'string' ? row.createdById : null,
    lastAttemptAt: row.lastAttemptAt instanceof Date ? row.lastAttemptAt : row.lastAttemptAt ? new Date(String(row.lastAttemptAt)) : null,
    lastSuccessAt: row.lastSuccessAt instanceof Date ? row.lastSuccessAt : row.lastSuccessAt ? new Date(String(row.lastSuccessAt)) : null,
    lastComputedBucketStart: row.lastComputedBucketStart instanceof Date ? row.lastComputedBucketStart : row.lastComputedBucketStart ? new Date(String(row.lastComputedBucketStart)) : null,
    lastCompleteBucketStart: row.lastCompleteBucketStart instanceof Date ? row.lastCompleteBucketStart : row.lastCompleteBucketStart ? new Date(String(row.lastCompleteBucketStart)) : null,
    lastStatus: (row.lastStatus as VirtualInterfaceStored['lastStatus']) ?? 'PENDING',
    lastErrorCode: typeof row.lastErrorCode === 'string' ? row.lastErrorCode : null,
    lastQuality: quality,
    backfillStatus: (row.backfillStatus as VirtualInterfaceStored['backfillStatus']) ?? 'IDLE',
    backfillFrom: row.backfillFrom instanceof Date ? row.backfillFrom : null,
    backfillTo: row.backfillTo instanceof Date ? row.backfillTo : null,
    backfillProcessed: Number(row.backfillProcessed ?? 0),
    backfillInserted: Number(row.backfillInserted ?? 0),
    backfillSkipped: Number(row.backfillSkipped ?? 0),
    backfillMessage: typeof row.backfillMessage === 'string' ? row.backfillMessage : null,
    backfillStartedAt: row.backfillStartedAt instanceof Date ? row.backfillStartedAt : null,
    backfillFinishedAt: row.backfillFinishedAt instanceof Date ? row.backfillFinishedAt : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(String(row.updatedAt)),
    revisions: (row.revisions ?? []).map(revisionOf).sort((left, right) => right.version - left.version),
  };
}

const toTsParam = (date: Date): string => date.toISOString().replace('Z', '');

export class PrismaVirtualInterfaceRepository implements VirtualInterfaceRepository {
  constructor(private readonly db: VirtualDb) {}

  async list(operator: string, options: VirtualInterfaceListOptions): Promise<{ items: VirtualInterfaceStored[]; total: number }> {
    const q = options.q?.trim();
    const where: Record<string, unknown> = {
      operator,
      ...(options.includeArchived ? {} : { archivedAt: null }),
      ...(options.enabledOnly ? { enabled: true } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
              { searchText: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.virtualInterface.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
        skip: options.offset,
        take: options.limit,
        select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' }, take: 1 } },
      }),
      this.db.virtualInterface.count({ where }),
    ]);
    return { items: (rows as VirtualRow[]).map(storedOf), total };
  }

  async get(operator: string, id: string): Promise<VirtualInterfaceStored | null> {
    const row = await this.db.virtualInterface.findFirst({
      where: { id, operator },
      select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' } } },
    });
    return row ? storedOf(row as VirtualRow) : null;
  }

  async getByUid(operator: string, uid: string): Promise<VirtualInterfaceStored | null> {
    const row = await this.db.virtualInterface.findFirst({
      where: { uid, operator },
      select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' } } },
    });
    return row ? storedOf(row as VirtualRow) : null;
  }

  async findActiveByMembersKey(operator: string, membersKey: string, excludeId?: string): Promise<VirtualInterfaceStored | null> {
    const row = await this.db.virtualInterface.findFirst({
      where: { operator, membersKey, archivedAt: null, ...(excludeId ? { id: { not: excludeId } } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    return row ? storedOf(row as VirtualRow) : null;
  }

  countActive(operator: string): Promise<number> {
    return this.db.virtualInterface.count({ where: { operator, archivedAt: null } });
  }

  async create(input: VirtualInterfaceCreateRecord): Promise<VirtualInterfaceStored> {
    try {
      const created = await this.db.$transaction(async (tx) => {
        const row = await tx.virtualInterface.create({
          data: {
            operator: input.operator,
            uid: input.uid,
            name: input.name,
            description: input.description,
            calculation: input.calculation,
            cadenceMode: input.cadenceMode,
            cadenceSeconds: input.cadenceSeconds,
            membersKey: input.membersKey,
            searchText: input.searchText,
            createdById: input.createdById,
            currentRevisionVersion: 1,
            revisions: {
              create: {
                version: input.revision.version,
                effectiveFrom: input.revision.effectiveFrom,
                members: input.revision.members as unknown as Prisma.InputJsonValue,
                alignmentMode: input.revision.alignmentMode,
                createdById: input.revision.createdById,
              },
            },
          },
          select: { id: true },
        });
        const full = await tx.virtualInterface.findFirst({
          where: { id: row.id, operator: input.operator },
          select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' } } },
        });
        return full;
      });
      return storedOf(created as VirtualRow);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new VirtualInterfaceUidConflictError();
      throw error;
    }
  }

  async updateMetadata(operator: string, id: string, patch: VirtualInterfaceMetadataPatch): Promise<VirtualInterfaceStored | null> {
    const result = await this.db.virtualInterface.updateMany({
      where: { id, operator, version: patch.version, archivedAt: null },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.cadenceMode !== undefined ? { cadenceMode: patch.cadenceMode } : {}),
        ...(patch.cadenceSeconds !== undefined ? { cadenceSeconds: patch.cadenceSeconds } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.membersKey !== undefined ? { membersKey: patch.membersKey } : {}),
        ...(patch.searchText !== undefined ? { searchText: patch.searchText } : {}),
        version: { increment: 1 },
      },
    });
    if (result.count !== 1) return null;
    return this.get(operator, id);
  }

  async addRevision(operator: string, id: string, input: VirtualInterfaceRevisionInput): Promise<VirtualInterfaceStored | null> {
    return this.db.$transaction(async (tx) => {
      const current = await tx.virtualInterface.findFirst({ where: { id, operator }, select: { currentRevisionVersion: true, archivedAt: true } });
      if (!current || current.archivedAt) return null;
      const result = await tx.virtualInterface.updateMany({
        where: { id, operator, version: input.expectedVersion, archivedAt: null },
        data: {
          ...(input.cadenceMode !== undefined ? { cadenceMode: input.cadenceMode } : {}),
          ...(input.cadenceSeconds !== undefined ? { cadenceSeconds: input.cadenceSeconds } : {}),
          membersKey: input.membersKey,
          searchText: input.searchText,
          currentRevisionVersion: { increment: 1 },
          version: { increment: 1 },
          lastStatus: 'PENDING',
          lastErrorCode: null,
        },
      });
      if (result.count !== 1) throw new VirtualInterfaceConflictError();
      await tx.virtualInterfaceRevision.create({
        data: {
          virtualInterfaceId: id,
          version: current.currentRevisionVersion + 1,
          effectiveFrom: input.effectiveFrom,
          members: input.members as unknown as Prisma.InputJsonValue,
          alignmentMode: input.alignmentMode,
          createdById: input.createdById,
        },
      });
      const full = await tx.virtualInterface.findFirst({
        where: { id, operator },
        select: { ...BASE_SELECT, revisions: { orderBy: { version: 'desc' } } },
      });
      return full ? storedOf(full as VirtualRow) : null;
    });
  }

  async archive(operator: string, id: string, expectedVersion: number, at: Date): Promise<VirtualInterfaceStored | null> {
    const result = await this.db.virtualInterface.updateMany({
      where: { id, operator, version: expectedVersion, archivedAt: null },
      data: { archivedAt: at, enabled: false, version: { increment: 1 } },
    });
    if (result.count !== 1) return null;
    return this.get(operator, id);
  }

  async updateState(operator: string, id: string, patch: VirtualInterfaceStatePatch): Promise<void> {
    await this.db.virtualInterface.updateMany({
      where: { id, operator },
      data: {
        ...(patch.lastAttemptAt !== undefined ? { lastAttemptAt: patch.lastAttemptAt } : {}),
        ...(patch.lastSuccessAt !== undefined ? { lastSuccessAt: patch.lastSuccessAt } : {}),
        ...(patch.lastComputedBucketStart !== undefined ? { lastComputedBucketStart: patch.lastComputedBucketStart } : {}),
        ...(patch.lastCompleteBucketStart !== undefined ? { lastCompleteBucketStart: patch.lastCompleteBucketStart } : {}),
        ...(patch.lastStatus !== undefined ? { lastStatus: patch.lastStatus } : {}),
        ...(patch.lastErrorCode !== undefined ? { lastErrorCode: patch.lastErrorCode } : {}),
        ...(patch.lastQuality !== undefined ? { lastQuality: patch.lastQuality as Prisma.InputJsonValue } : {}),
        ...(patch.backfillStatus !== undefined ? { backfillStatus: patch.backfillStatus } : {}),
        ...(patch.backfillFrom !== undefined ? { backfillFrom: patch.backfillFrom } : {}),
        ...(patch.backfillTo !== undefined ? { backfillTo: patch.backfillTo } : {}),
        ...(patch.backfillProcessed !== undefined ? { backfillProcessed: patch.backfillProcessed } : {}),
        ...(patch.backfillInserted !== undefined ? { backfillInserted: patch.backfillInserted } : {}),
        ...(patch.backfillSkipped !== undefined ? { backfillSkipped: patch.backfillSkipped } : {}),
        ...(patch.backfillMessage !== undefined ? { backfillMessage: patch.backfillMessage } : {}),
        ...(patch.backfillStartedAt !== undefined ? { backfillStartedAt: patch.backfillStartedAt } : {}),
        ...(patch.backfillFinishedAt !== undefined ? { backfillFinishedAt: patch.backfillFinishedAt } : {}),
      },
    });
  }

  private async verifyOwnership(operator: string, virtualInterfaceId: string): Promise<boolean> {
    const row = await this.db.virtualInterface.findFirst({ where: { id: virtualInterfaceId, operator }, select: { id: true } });
    return Boolean(row);
  }

  async upsertSamples(operator: string, virtualInterfaceId: string, samples: readonly VirtualInterfaceSampleInput[]): Promise<number> {
    if (samples.length === 0) return 0;
    if (!(await this.verifyOwnership(operator, virtualInterfaceId))) return 0;
    let affected = 0;
    const CHUNK = 600;
    for (let offset = 0; offset < samples.length; offset += CHUNK) {
      const chunk = samples.slice(offset, offset + CHUNK);
      const values: unknown[] = [virtualInterfaceId];
      const tuples: string[] = [];
      for (const sample of chunk) {
        const base = values.length;
        tuples.push(`($1, $${base + 1}::timestamp, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}::timestamp)`);
        values.push(
          toTsParam(sample.timestamp),
          sample.revisionVersion,
          sample.rxBps,
          sample.txBps,
          sample.memberCount,
          sample.membersPresent,
          sample.alignedMembers,
          sample.quality,
          sample.source,
          new Date().toISOString().replace('Z', ''),
        );
      }
      const sql = `INSERT INTO "VirtualInterfaceSample"
        ("virtualInterfaceId","timestamp","revisionVersion","rxBps","txBps","memberCount","membersPresent","alignedMembers","quality","source","computedAt")
        VALUES ${tuples.join(', ')}
        ON CONFLICT ("virtualInterfaceId","timestamp") DO UPDATE SET
          "revisionVersion" = EXCLUDED."revisionVersion",
          "rxBps" = EXCLUDED."rxBps",
          "txBps" = EXCLUDED."txBps",
          "memberCount" = EXCLUDED."memberCount",
          "membersPresent" = EXCLUDED."membersPresent",
          "alignedMembers" = EXCLUDED."alignedMembers",
          "quality" = EXCLUDED."quality",
          "source" = EXCLUDED."source",
          "computedAt" = CURRENT_TIMESTAMP`;
      affected += await this.db.$executeRawUnsafe(sql, ...values);
    }
    return affected;
  }

  async upsertHourly(operator: string, virtualInterfaceId: string, rows: readonly VirtualInterfaceHourlyInput[]): Promise<number> {
    if (rows.length === 0) return 0;
    if (!(await this.verifyOwnership(operator, virtualInterfaceId))) return 0;
    let affected = 0;
    const CHUNK = 500;
    for (let offset = 0; offset < rows.length; offset += CHUNK) {
      const chunk = rows.slice(offset, offset + CHUNK);
      const values: unknown[] = [virtualInterfaceId];
      const tuples: string[] = [];
      for (const row of chunk) {
        const base = values.length;
        tuples.push(
          `($1, $${base + 1}::timestamp, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}::timestamp, $${base + 12}::timestamp)`,
        );
        values.push(
          toTsParam(row.bucketStart),
          row.sampleCount,
          row.rxBpsAvg,
          row.rxBpsMin,
          row.rxBpsMax,
          row.txBpsAvg,
          row.txBpsMin,
          row.txBpsMax,
          row.quality,
          row.source,
          row.firstSampleAt ? toTsParam(row.firstSampleAt) : null,
          row.lastSampleAt ? toTsParam(row.lastSampleAt) : null,
        );
      }
      const sql = `INSERT INTO "VirtualInterfaceHourly"
        ("virtualInterfaceId","bucketStart","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","txBpsAvg","txBpsMin","txBpsMax","quality","source","firstSampleAt","lastSampleAt")
        VALUES ${tuples.join(', ')}
        ON CONFLICT ("virtualInterfaceId","bucketStart") DO UPDATE SET
          "sampleCount" = EXCLUDED."sampleCount",
          "rxBpsAvg" = EXCLUDED."rxBpsAvg",
          "rxBpsMin" = EXCLUDED."rxBpsMin",
          "rxBpsMax" = EXCLUDED."rxBpsMax",
          "txBpsAvg" = EXCLUDED."txBpsAvg",
          "txBpsMin" = EXCLUDED."txBpsMin",
          "txBpsMax" = EXCLUDED."txBpsMax",
          "quality" = EXCLUDED."quality",
          "source" = EXCLUDED."source",
          "firstSampleAt" = EXCLUDED."firstSampleAt",
          "lastSampleAt" = EXCLUDED."lastSampleAt",
          "aggregatedAt" = CURRENT_TIMESTAMP
        WHERE "VirtualInterfaceHourly"."source" = 'BACKFILL_HOURLY' OR EXCLUDED."source" <> 'BACKFILL_HOURLY'`;
      affected += await this.db.$executeRawUnsafe(sql, ...values);
    }
    return affected;
  }

  async aggregateHourlyFromSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<number> {
    if (!(await this.verifyOwnership(operator, virtualInterfaceId))) return 0;
    const sql = `INSERT INTO "VirtualInterfaceHourly"
      ("virtualInterfaceId","bucketStart","sampleCount","rxBpsAvg","rxBpsMin","rxBpsMax","txBpsAvg","txBpsMin","txBpsMax","quality","source","firstSampleAt","lastSampleAt","aggregatedAt")
      SELECT s."virtualInterfaceId", date_trunc('hour', s."timestamp") AS "bucketStart", count(*)::int,
        avg(s."rxBps")::float8, min(s."rxBps")::float8, max(s."rxBps")::float8,
        avg(s."txBps")::float8, min(s."txBps")::float8, max(s."txBps")::float8,
        CASE WHEN bool_or(s."quality" = 'ALIGNED') THEN 'ALIGNED' ELSE 'COMPLETE' END,
        'SCHEDULER', min(s."timestamp"), max(s."timestamp"), CURRENT_TIMESTAMP
      FROM "VirtualInterfaceSample" s
      WHERE s."virtualInterfaceId" = $1
        AND s."timestamp" >= date_trunc('hour', $2::timestamp)
        AND s."timestamp" < date_trunc('hour', $3::timestamp - interval '1 microsecond') + interval '1 hour'
      GROUP BY s."virtualInterfaceId", date_trunc('hour', s."timestamp")
      ON CONFLICT ("virtualInterfaceId","bucketStart") DO UPDATE SET
        "sampleCount" = EXCLUDED."sampleCount",
        "rxBpsAvg" = EXCLUDED."rxBpsAvg", "rxBpsMin" = EXCLUDED."rxBpsMin", "rxBpsMax" = EXCLUDED."rxBpsMax",
        "txBpsAvg" = EXCLUDED."txBpsAvg", "txBpsMin" = EXCLUDED."txBpsMin", "txBpsMax" = EXCLUDED."txBpsMax",
        "quality" = EXCLUDED."quality", "source" = EXCLUDED."source",
        "firstSampleAt" = EXCLUDED."firstSampleAt", "lastSampleAt" = EXCLUDED."lastSampleAt",
        "aggregatedAt" = CURRENT_TIMESTAMP
      WHERE "VirtualInterfaceHourly"."source" = 'BACKFILL_HOURLY' OR EXCLUDED."source" <> 'BACKFILL_HOURLY'`;
    return this.db.$executeRawUnsafe(sql, virtualInterfaceId, toTsParam(from), toTsParam(to));
  }

  async pruneSamplesBefore(operator: string, cutoff: Date): Promise<number> {
    const sql = `DELETE FROM "VirtualInterfaceSample" s
      USING "VirtualInterface" v
      WHERE s."virtualInterfaceId" = v."id" AND v."operator" = $1 AND s."timestamp" < $2::timestamp`;
    return this.db.$executeRawUnsafe(sql, operator, toTsParam(cutoff));
  }

  async pruneHourlyBefore(operator: string, cutoff: Date): Promise<number> {
    const sql = `DELETE FROM "VirtualInterfaceHourly" h
      USING "VirtualInterface" v
      WHERE h."virtualInterfaceId" = v."id" AND v."operator" = $1 AND h."bucketStart" < $2::timestamp`;
    return this.db.$executeRawUnsafe(sql, operator, toTsParam(cutoff));
  }

  async listSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceSampleInput & { virtualInterfaceId: string }>> {
    const rows = await this.db.virtualInterfaceSample.findMany({
      where: { virtualInterfaceId, virtualInterface: { operator }, timestamp: { gte: from, lt: to } },
      orderBy: { timestamp: 'asc' },
      take: 250_000,
    });
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      virtualInterfaceId: String(row.virtualInterfaceId),
      timestamp: row.timestamp as Date,
      revisionVersion: Number(row.revisionVersion),
      rxBps: Number(row.rxBps),
      txBps: Number(row.txBps),
      memberCount: Number(row.memberCount),
      membersPresent: Number(row.membersPresent),
      alignedMembers: Number(row.alignedMembers),
      quality: String(row.quality),
      source: String(row.source),
    }));
  }

  async listHourly(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceHourlyInput & { virtualInterfaceId: string }>> {
    const rows = await this.db.virtualInterfaceHourly.findMany({
      where: { virtualInterfaceId, virtualInterface: { operator }, bucketStart: { gte: from, lt: to } },
      orderBy: { bucketStart: 'asc' },
      take: 250_000,
    });
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      virtualInterfaceId: String(row.virtualInterfaceId),
      bucketStart: row.bucketStart as Date,
      sampleCount: Number(row.sampleCount),
      rxBpsAvg: row.rxBpsAvg === null ? null : Number(row.rxBpsAvg),
      rxBpsMin: row.rxBpsMin === null ? null : Number(row.rxBpsMin),
      rxBpsMax: row.rxBpsMax === null ? null : Number(row.rxBpsMax),
      txBpsAvg: row.txBpsAvg === null ? null : Number(row.txBpsAvg),
      txBpsMin: row.txBpsMin === null ? null : Number(row.txBpsMin),
      txBpsMax: row.txBpsMax === null ? null : Number(row.txBpsMax),
      quality: String(row.quality),
      source: String(row.source),
      firstSampleAt: row.firstSampleAt instanceof Date ? row.firstSampleAt : null,
      lastSampleAt: row.lastSampleAt instanceof Date ? row.lastSampleAt : null,
    }));
  }

  async createBackfillJob(input: { virtualInterfaceId: string; mode: string; fromAt: Date; toAt: Date; createdById: string | null }): Promise<VirtualInterfaceBackfillJobStored> {
    const row = await this.db.virtualInterfaceBackfillJob.create({ data: { ...input, status: 'PENDING' } });
    return row as unknown as VirtualInterfaceBackfillJobStored;
  }

  async updateBackfillJob(id: string, patch: Partial<Pick<VirtualInterfaceBackfillJobStored, 'status' | 'processedBuckets' | 'insertedBuckets' | 'skippedBuckets' | 'message' | 'startedAt' | 'finishedAt'>>): Promise<void> {
    await this.db.virtualInterfaceBackfillJob.updateMany({ where: { id }, data: patch });
  }

  async listBackfillJobs(virtualInterfaceId: string, limit = 20): Promise<VirtualInterfaceBackfillJobStored[]> {
    const rows = await this.db.virtualInterfaceBackfillJob.findMany({ where: { virtualInterfaceId }, orderBy: { createdAt: 'desc' }, take: limit });
    return rows as unknown as VirtualInterfaceBackfillJobStored[];
  }
}
