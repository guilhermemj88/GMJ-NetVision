/**
 * Portas de persistência das interfaces virtuais.
 * O histórico fica separado do inventário físico; o repositório nunca toca em Interface/Device/mapas/topologia.
 */
import type {
  VirtualInterfaceAlignmentMode,
  VirtualInterfaceBackfillSummary,
  VirtualInterfaceCadenceMode,
  VirtualInterfaceCalculation,
  VirtualInterfaceMemberSnapshot,
  VirtualInterfaceQuality,
  VirtualInterfaceSource,
  VirtualInterfaceState,
} from '@gmj/shared';

export interface VirtualInterfaceRevisionStored {
  id: string;
  virtualInterfaceId: string;
  version: number;
  effectiveFrom: Date;
  members: VirtualInterfaceMemberSnapshot[];
  alignmentMode: VirtualInterfaceAlignmentMode;
  createdById: string | null;
  createdAt: Date;
}

export interface VirtualInterfaceStored {
  id: string;
  operator: string;
  uid: string;
  name: string;
  description: string | null;
  calculation: VirtualInterfaceCalculation;
  cadenceMode: VirtualInterfaceCadenceMode;
  cadenceSeconds: number;
  enabled: boolean;
  archivedAt: Date | null;
  version: number;
  currentRevisionVersion: number;
  membersKey: string;
  searchText: string;
  createdById: string | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastComputedBucketStart: Date | null;
  lastCompleteBucketStart: Date | null;
  lastStatus: VirtualInterfaceState | 'PENDING';
  lastErrorCode: string | null;
  lastQuality: Record<string, unknown> | null;
  backfillStatus: VirtualInterfaceBackfillSummary['status'];
  backfillFrom: Date | null;
  backfillTo: Date | null;
  backfillProcessed: number;
  backfillInserted: number;
  backfillSkipped: number;
  backfillMessage: string | null;
  backfillStartedAt: Date | null;
  backfillFinishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  revisions: VirtualInterfaceRevisionStored[];
}

export interface VirtualInterfaceCreateRecord {
  operator: string;
  uid: string;
  name: string;
  description: string | null;
  calculation: VirtualInterfaceCalculation;
  cadenceMode: VirtualInterfaceCadenceMode;
  cadenceSeconds: number;
  membersKey: string;
  searchText: string;
  createdById: string | null;
  revision: {
    version: number;
    effectiveFrom: Date;
    members: VirtualInterfaceMemberSnapshot[];
    alignmentMode: VirtualInterfaceAlignmentMode;
    createdById: string | null;
  };
}

export interface VirtualInterfaceMetadataPatch {
  name?: string;
  description?: string | null;
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
  enabled?: boolean;
  membersKey?: string;
  searchText?: string;
  version: number;
}

export interface VirtualInterfaceRevisionInput {
  expectedVersion: number;
  effectiveFrom: Date;
  members: VirtualInterfaceMemberSnapshot[];
  membersKey: string;
  searchText: string;
  alignmentMode: VirtualInterfaceAlignmentMode;
  createdById: string | null;
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
}

export interface VirtualInterfaceStatePatch {
  lastAttemptAt?: Date | null;
  lastSuccessAt?: Date | null;
  lastComputedBucketStart?: Date | null;
  lastCompleteBucketStart?: Date | null;
  lastStatus?: VirtualInterfaceState | 'PENDING';
  lastErrorCode?: string | null;
  lastQuality?: Record<string, unknown> | null;
  backfillStatus?: VirtualInterfaceBackfillSummary['status'];
  backfillFrom?: Date | null;
  backfillTo?: Date | null;
  backfillProcessed?: number;
  backfillInserted?: number;
  backfillSkipped?: number;
  backfillMessage?: string | null;
  backfillStartedAt?: Date | null;
  backfillFinishedAt?: Date | null;
}

export interface VirtualInterfaceSampleInput {
  timestamp: Date;
  revisionVersion: number;
  rxBps: number;
  txBps: number;
  memberCount: number;
  membersPresent: number;
  alignedMembers: number;
  quality: Exclude<VirtualInterfaceQuality, 'HOURLY_APPROX'> | string;
  source: VirtualInterfaceSource | string;
}

export interface VirtualInterfaceHourlyInput {
  bucketStart: Date;
  sampleCount: number;
  rxBpsAvg: number | null;
  rxBpsMin: number | null;
  rxBpsMax: number | null;
  txBpsAvg: number | null;
  txBpsMin: number | null;
  txBpsMax: number | null;
  quality: VirtualInterfaceQuality | string;
  source: VirtualInterfaceSource | string;
  firstSampleAt: Date | null;
  lastSampleAt: Date | null;
}

export interface VirtualInterfaceBackfillJobStored {
  id: string;
  virtualInterfaceId: string;
  mode: string;
  fromAt: Date;
  toAt: Date;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  processedBuckets: number;
  insertedBuckets: number;
  skippedBuckets: number;
  message: string | null;
  createdById: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

export interface VirtualInterfaceListOptions {
  q?: string;
  includeArchived?: boolean;
  enabledOnly?: boolean;
  limit: number;
  offset: number;
}

export interface VirtualInterfaceRepository {
  list(operator: string, options: VirtualInterfaceListOptions): Promise<{ items: VirtualInterfaceStored[]; total: number }>;
  get(operator: string, id: string): Promise<VirtualInterfaceStored | null>;
  getByUid(operator: string, uid: string): Promise<VirtualInterfaceStored | null>;
  findActiveByMembersKey(operator: string, membersKey: string, excludeId?: string): Promise<VirtualInterfaceStored | null>;
  countActive(operator: string): Promise<number>;
  create(input: VirtualInterfaceCreateRecord): Promise<VirtualInterfaceStored>;
  updateMetadata(operator: string, id: string, patch: VirtualInterfaceMetadataPatch): Promise<VirtualInterfaceStored | null>;
  addRevision(operator: string, id: string, input: VirtualInterfaceRevisionInput): Promise<VirtualInterfaceStored | null>;
  archive(operator: string, id: string, expectedVersion: number, at: Date): Promise<VirtualInterfaceStored | null>;
  updateState(operator: string, id: string, patch: VirtualInterfaceStatePatch): Promise<void>;
  upsertSamples(operator: string, virtualInterfaceId: string, samples: readonly VirtualInterfaceSampleInput[]): Promise<number>;
  upsertHourly(operator: string, virtualInterfaceId: string, rows: readonly VirtualInterfaceHourlyInput[]): Promise<number>;
  aggregateHourlyFromSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<number>;
  pruneSamplesBefore(operator: string, cutoff: Date): Promise<number>;
  pruneHourlyBefore(operator: string, cutoff: Date): Promise<number>;
  listSamples(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceSampleInput & { virtualInterfaceId: string }>>;
  listHourly(operator: string, virtualInterfaceId: string, from: Date, to: Date): Promise<Array<VirtualInterfaceHourlyInput & { virtualInterfaceId: string }>>;
  createBackfillJob(input: { virtualInterfaceId: string; mode: string; fromAt: Date; toAt: Date; createdById: string | null }): Promise<VirtualInterfaceBackfillJobStored>;
  updateBackfillJob(id: string, patch: Partial<Pick<VirtualInterfaceBackfillJobStored, 'status' | 'processedBuckets' | 'insertedBuckets' | 'skippedBuckets' | 'message' | 'startedAt' | 'finishedAt'>>): Promise<void>;
  listBackfillJobs(virtualInterfaceId: string, limit?: number): Promise<VirtualInterfaceBackfillJobStored[]>;
}

export class VirtualInterfaceConflictError extends Error {
  constructor(message = 'A interface virtual foi alterada por outra sessão.') {
    super(message);
    this.name = 'VirtualInterfaceConflictError';
  }
}

export class VirtualInterfaceUidConflictError extends Error {
  constructor(message = 'Já existe uma interface virtual com este identificador.') {
    super(message);
    this.name = 'VirtualInterfaceUidConflictError';
  }
}
