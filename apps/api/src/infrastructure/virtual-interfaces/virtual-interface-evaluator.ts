/**
 * Avaliador e backfill das interfaces virtuais.
 *
 * Regras de qualidade:
 * - o cálculo é periódico e idempotente; nenhum dashboard dispara cálculo;
 * - a cadência vem da coleta efetiva dos membros (nunca inventa buckets mais finos);
 * - usa a última amostra válida dentro da tolerância justificada pela cadência real;
 * - zero coletado é válido; ausência de amostra nunca vira zero;
 * - backfill bruto usa as amostras reais; histórico antigo usa médias horárias sem inventar min/max;
 * - editar membros cria nova revisão e não reescreve o passado.
 */
import {
  VIRTUAL_INTERFACE_LIMITS,
  alignVirtualBucketStart,
  computeVirtualTrafficBuckets,
  memberAlignmentToleranceMs,
  observedCadenceSeconds,
  virtualInterfaceCadenceMs,
  type VirtualInterfaceMemberSnapshot,
  type VirtualInterfaceQuality,
  type VirtualInterfaceState,
} from '@gmj/shared';
import type { ChartInventory } from '../charts/chart-source';
import type { VirtualInterfaceDataSource, VirtualMemberHourlySample, VirtualMemberTrafficSample } from './virtual-interface-data-source';
import type {
  VirtualInterfaceHourlyInput,
  VirtualInterfaceRepository,
  VirtualInterfaceRevisionStored,
  VirtualInterfaceSampleInput,
  VirtualInterfaceStored,
} from './virtual-interface-repository';

export interface VirtualInterfaceEvaluatorOptions {
  repository: VirtualInterfaceRepository;
  source: VirtualInterfaceDataSource;
  inventory?: Pick<ChartInventory, 'getInterface'> | undefined;
  operator: string;
  pollIntervalSeconds?: number;
  now?: () => number;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export interface RawEvaluationReport {
  fromMs: number;
  toMs: number;
  completeBuckets: number;
  incompleteBuckets: number;
  emptyBuckets: number;
  insertedBuckets: number;
  skippedBuckets: number;
  noDataMembers: number;
  latestBucketStart: number | null;
  latestMembersPresent: number | null;
  latestAlignedMembers: number | null;
  latestSourceQuality: Exclude<VirtualInterfaceQuality, 'HOURLY_APPROX'> | null;
  memberCount: number;
}

export interface BackfillReport extends RawEvaluationReport {
  processedBuckets: number;
  hourlyInserted: number;
  hourlySkipped: number;
}

const HOUR_MS = 3_600_000;

function alignedCeil(ms: number, cadenceMs: number): number {
  return Math.ceil(ms / cadenceMs) * cadenceMs;
}

function sortedRevisions(record: VirtualInterfaceStored): VirtualInterfaceRevisionStored[] {
  return [...record.revisions].sort((left, right) => left.effectiveFrom.getTime() - right.effectiveFrom.getTime() || left.version - right.version);
}

export function currentRevisionOf(record: Pick<VirtualInterfaceStored, 'revisions' | 'currentRevisionVersion'>): VirtualInterfaceRevisionStored | null {
  return record.revisions.find((revision) => revision.version === record.currentRevisionVersion) ?? record.revisions[0] ?? null;
}

export function revisionForBucket(record: Pick<VirtualInterfaceStored, 'revisions'>, revisionVersion: number | null, bucketStartMs: number): VirtualInterfaceRevisionStored | null {
  if (revisionVersion !== null) {
    const exact = record.revisions.find((revision) => revision.version === revisionVersion);
    if (exact) return exact;
  }
  const ordered = sortedRevisions(record as VirtualInterfaceStored);
  let selected: VirtualInterfaceRevisionStored | null = null;
  for (const revision of ordered) {
    if (revision.effectiveFrom.getTime() <= bucketStartMs) selected = revision;
  }
  return selected ?? ordered[0] ?? null;
}

/** Revisões que cobrem um intervalo bruto [fromMs, toMs), em ordem cronológica. */
function revisionSegments(record: VirtualInterfaceStored, fromMs: number, toMs: number): Array<{ revision: VirtualInterfaceRevisionStored; fromMs: number; toMs: number }> {
  const revisions = sortedRevisions(record).filter((revision) => revision.members.length > 0);
  const out: Array<{ revision: VirtualInterfaceRevisionStored; fromMs: number; toMs: number }> = [];
  if (revisions.length === 0) return out;
  for (let index = 0; index < revisions.length; index += 1) {
    const revision = revisions[index]!;
    const startLimit = revision.effectiveFrom.getTime();
    const nextStart = revisions[index + 1]?.effectiveFrom.getTime() ?? Number.POSITIVE_INFINITY;
    const start = Math.max(fromMs, startLimit);
    const end = Math.min(toMs, nextStart);
    if (end > start) out.push({ revision, fromMs: start, toMs: end });
  }
  return out;
}

function tolerancesFor(members: readonly VirtualInterfaceMemberSnapshot[], samples: readonly VirtualMemberTrafficSample[], cadenceSeconds: number): { tolerances: Record<string, number>; cadences: Record<string, number | null> } {
  const tolerances: Record<string, number> = {};
  const cadences: Record<string, number | null> = {};
  for (const member of members) {
    const timestamps = samples.filter((sample) => sample.interfaceId === member.interfaceId).map((sample) => sample.timestamp);
    const cadence = observedCadenceSeconds(timestamps);
    cadences[member.interfaceId] = cadence;
    tolerances[member.interfaceId] = memberAlignmentToleranceMs(cadenceSeconds, cadence);
  }
  return { tolerances, cadences };
}

export class VirtualInterfaceEvaluator {
  private readonly repository: VirtualInterfaceRepository;
  private readonly source: VirtualInterfaceDataSource;
  private readonly inventory?: Pick<ChartInventory, 'getInterface'> | undefined;
  private readonly operator: string;
  private readonly pollIntervalSeconds: number;
  private readonly now: () => number;
  private readonly log: (message: string, context: Record<string, unknown>) => void;

  constructor(options: VirtualInterfaceEvaluatorOptions) {
    this.repository = options.repository;
    this.source = options.source;
    this.inventory = options.inventory;
    this.operator = options.operator;
    this.pollIntervalSeconds = Math.max(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds, options.pollIntervalSeconds ?? 60);
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  /** Verifica se os membros da revisão ainda existem no inventário da instalação. */
  async brokenMembers(record: VirtualInterfaceStored, members: readonly VirtualInterfaceMemberSnapshot[]): Promise<string[]> {
    if (!this.inventory) return [];
    const missing: string[] = [];
    for (const member of members) {
      const iface = await this.inventory.getInterface(member.interfaceId);
      if (!iface) missing.push(member.interfaceId);
    }
    return missing;
  }

  /**
   * Avalia um intervalo bruto e persiste os buckets completos. Não faz nenhuma consulta SNMP/SSH.
   * O intervalo pode atravessar revisões; cada bucket usa a revisão vigente no seu início.
   */
  async evaluateRaw(
    record: VirtualInterfaceStored,
    fromMs: number,
    toMs: number,
    source: 'SCHEDULER' | 'BACKFILL_RAW',
  ): Promise<RawEvaluationReport> {
    const cadenceMs = virtualInterfaceCadenceMs(record.cadenceSeconds);
    const report: RawEvaluationReport = {
      fromMs,
      toMs,
      completeBuckets: 0,
      incompleteBuckets: 0,
      emptyBuckets: 0,
      insertedBuckets: 0,
      skippedBuckets: 0,
      noDataMembers: 0,
      latestBucketStart: null,
      latestMembersPresent: null,
      latestAlignedMembers: null,
      latestSourceQuality: null,
      memberCount: 0,
    };
    if (toMs <= fromMs) return report;
    const segments = revisionSegments(record, fromMs, toMs);
    const allSamples: VirtualInterfaceSampleInput[] = [];
    let latest: { bucketStart: number; membersPresent: number; alignedMembers: number; quality: Exclude<VirtualInterfaceQuality, 'HOURLY_APPROX'> } | null = null;
    for (const segment of segments) {
      const members = segment.revision.members.map((member) => member.interfaceId);
      if (members.length === 0) continue;
      const segmentFrom = Math.max(alignedCeil(segment.fromMs, cadenceMs), alignedCeil(segment.revision.effectiveFrom.getTime(), cadenceMs));
      const segmentTo = segment.toMs;
      if (segmentTo <= segmentFrom) continue;
      report.memberCount = Math.max(report.memberCount, members.length);
      const lookbackMs = Math.max(...members.map((id) => memberAlignmentToleranceMs(record.cadenceSeconds)), VIRTUAL_INTERFACE_LIMITS.maxAlignmentToleranceMs);
      const samples = await this.source.memberTrafficSamples(members, segmentFrom - lookbackMs, segmentTo, VIRTUAL_INTERFACE_LIMITS.backfillMaxMemberSamplesPerBatch);
      const { tolerances } = tolerancesFor(segment.revision.members, samples, record.cadenceSeconds);
      const calc = computeVirtualTrafficBuckets({
        members,
        cadenceSeconds: record.cadenceSeconds,
        fromMs: segmentFrom,
        toMs: segmentTo,
        samples: samples.map((sample) => ({ interfaceId: sample.interfaceId, timestamp: sample.timestamp, rxBps: sample.rxBps, txBps: sample.txBps })),
        memberTolerancesMs: tolerances,
      });
      report.completeBuckets += calc.completeBuckets;
      report.incompleteBuckets += calc.incompleteBucketCount;
      report.emptyBuckets += calc.emptyBucketCount;
      report.noDataMembers = Math.max(report.noDataMembers, calc.noDataMembers);
      for (const bucket of calc.buckets) {
        allSamples.push({
          timestamp: new Date(bucket.bucketStart),
          revisionVersion: segment.revision.version,
          rxBps: bucket.rxBps,
          txBps: bucket.txBps,
          memberCount: bucket.memberCount,
          membersPresent: bucket.membersPresent,
          alignedMembers: bucket.alignedMembers,
          quality: bucket.quality,
          source,
        });
        if (!latest || bucket.bucketStart > latest.bucketStart) {
          latest = {
            bucketStart: bucket.bucketStart,
            membersPresent: bucket.membersPresent,
            alignedMembers: bucket.alignedMembers,
            quality: bucket.quality,
          };
        }
      }
    }
    if (allSamples.length > 0) {
      report.insertedBuckets = await this.repository.upsertSamples(this.operator, record.id, allSamples);
      await this.repository.aggregateHourlyFromSamples(this.operator, record.id, new Date(fromMs), new Date(toMs));
    }
    report.skippedBuckets = Math.max(0, report.completeBuckets - report.insertedBuckets);
    report.latestBucketStart = latest?.bucketStart ?? null;
    report.latestMembersPresent = latest?.membersPresent ?? null;
    report.latestAlignedMembers = latest?.alignedMembers ?? null;
    report.latestSourceQuality = latest?.quality ?? null;
    return report;
  }

  /** Executa uma rodada do avaliador para todas as interfaces habilitadas da operadora. */
  async evaluateDue(): Promise<{ evaluated: number; failed: number; prunedSamples: number; prunedHourly: number }> {
    const nowMs = this.now();
    const due = await this.repository.list(this.operator, { enabledOnly: true, limit: 1_000, offset: 0 });
    let evaluated = 0;
    let failed = 0;
    for (const record of due.items) {
      try {
        if (record.archivedAt !== null || !record.enabled) continue;
        const cadenceMs = virtualInterfaceCadenceMs(record.cadenceSeconds);
        const latestCompletedStart = alignVirtualBucketStart(nowMs, record.cadenceSeconds) - cadenceMs;
        const recent = record.lastAttemptAt ? nowMs - record.lastAttemptAt.getTime() < Math.max(1_000, cadenceMs - 250) : false;
        const alreadyComputed = record.lastComputedBucketStart ? record.lastComputedBucketStart.getTime() >= latestCompletedStart : false;
        if (recent && alreadyComputed) continue;
        await this.evaluateLive(record, nowMs);
        evaluated += 1;
      } catch (error) {
        failed += 1;
        this.log('falha ao avaliar interface virtual', { virtualInterfaceId: record.id, error: error instanceof Error ? error.name : 'unknown' });
        await this.repository.updateState(this.operator, record.id, {
          lastAttemptAt: new Date(nowMs),
          lastStatus: record.lastCompleteBucketStart ? 'DEGRADED' : 'NO_DATA',
          lastErrorCode: 'EVALUATION_FAILED',
        }).catch(() => undefined);
      }
    }
    const cutoff = new Date(nowMs - VIRTUAL_INTERFACE_LIMITS.rawRetentionHours * HOUR_MS);
    const prunedSamples = await this.repository.pruneSamplesBefore(this.operator, cutoff).catch(() => 0);
    const hourlyCutoff = new Date(nowMs - VIRTUAL_INTERFACE_LIMITS.maxHistoryDays * 24 * HOUR_MS);
    const prunedHourly = await this.repository.pruneHourlyBefore(this.operator, hourlyCutoff).catch(() => 0);
    return { evaluated, failed, prunedSamples, prunedHourly };
  }

  async evaluateLive(record: VirtualInterfaceStored, nowMs: number): Promise<RawEvaluationReport> {
    const cadenceMs = virtualInterfaceCadenceMs(record.cadenceSeconds);
    const bucketBoundary = alignVirtualBucketStart(nowMs, record.cadenceSeconds);
    const latestCompletedStart = bucketBoundary - cadenceMs;
    const fromMs = latestCompletedStart - cadenceMs;
    const toMs = bucketBoundary;
    const current = currentRevisionOf(record);
    if (current) {
      const missing = await this.brokenMembers(record, current.members);
      if (missing.length > 0) {
        await this.repository.updateState(this.operator, record.id, {
          lastAttemptAt: new Date(nowMs),
          lastStatus: 'BROKEN_MEMBERS',
          lastErrorCode: 'MEMBER_NOT_FOUND',
          lastQuality: { membersExpected: current.members.length, missingMembers: missing.slice(0, 32) },
        });
        return {
          fromMs, toMs, completeBuckets: 0, incompleteBuckets: 0, emptyBuckets: 0, insertedBuckets: 0, skippedBuckets: 0,
          noDataMembers: current.members.length, latestBucketStart: null, latestMembersPresent: null, latestAlignedMembers: null, latestSourceQuality: null, memberCount: current.members.length,
        };
      }
    }
    const report = await this.evaluateRaw(record, fromMs, toMs, 'SCHEDULER');
    const latestComplete = Math.max(record.lastCompleteBucketStart?.getTime() ?? 0, report.latestBucketStart ?? 0) || null;
    const hasAnyComplete = latestComplete !== null;
    const newest = report.latestBucketStart;
    const expectedLatest = latestCompletedStart;
    let status: VirtualInterfaceState;
    if (!hasAnyComplete) status = 'NO_DATA';
    else if (newest !== null && newest >= expectedLatest) status = 'READY';
    else if (report.incompleteBuckets > 0 || report.emptyBuckets > 0) status = 'DEGRADED';
    else status = 'READY';
    await this.repository.updateState(this.operator, record.id, {
      lastAttemptAt: new Date(nowMs),
      lastSuccessAt: new Date(nowMs),
      lastComputedBucketStart: new Date(latestCompletedStart),
      ...(latestComplete !== null ? { lastCompleteBucketStart: new Date(latestComplete) } : {}),
      lastStatus: status,
      lastErrorCode: null,
      lastQuality: {
        membersExpected: report.memberCount || current?.members.length || 0,
        membersPresent: report.latestMembersPresent,
        alignedMembers: report.latestAlignedMembers,
        sourceQuality: report.latestSourceQuality,
        completeBuckets: report.completeBuckets,
        incompleteBuckets: report.incompleteBuckets,
        emptyBuckets: report.emptyBuckets,
        noDataMembers: report.noDataMembers,
      },
    });
    return report;
  }

  /** Backfill bruto (amostras reais) de um intervalo, em lotes limitados; retorna o relatório agregado. */
  async backfillRaw(record: VirtualInterfaceStored, fromMs: number, toMs: number, maxBuckets: number = VIRTUAL_INTERFACE_LIMITS.backfillBatchBuckets): Promise<BackfillReport> {
    const cadenceMs = virtualInterfaceCadenceMs(record.cadenceSeconds);
    const fromAligned = alignVirtualBucketStart(fromMs, record.cadenceSeconds);
    const toAligned = alignVirtualBucketStart(toMs, record.cadenceSeconds);
    const total: BackfillReport = {
      fromMs: fromAligned,
      toMs: toAligned,
      processedBuckets: 0,
      completeBuckets: 0,
      incompleteBuckets: 0,
      emptyBuckets: 0,
      insertedBuckets: 0,
      skippedBuckets: 0,
      hourlyInserted: 0,
      hourlySkipped: 0,
      noDataMembers: 0,
      latestBucketStart: null,
      latestMembersPresent: null,
      latestAlignedMembers: null,
      latestSourceQuality: null,
      memberCount: 0,
    };
    const windows: Array<{ from: number; to: number }> = [];
    const maxSpan = Math.max(cadenceMs, maxBuckets * cadenceMs);
    for (let start = fromAligned; start < toAligned; start += maxSpan) windows.push({ from: start, to: Math.min(toAligned, start + maxSpan) });
    for (const window of windows) {
      const part = await this.evaluateRaw(record, window.from, window.to, 'BACKFILL_RAW');
      total.processedBuckets += Math.floor((window.to - window.from) / cadenceMs);
      total.completeBuckets += part.completeBuckets;
      total.incompleteBuckets += part.incompleteBuckets;
      total.emptyBuckets += part.emptyBuckets;
      total.insertedBuckets += part.insertedBuckets;
      total.skippedBuckets += part.skippedBuckets;
      total.noDataMembers = Math.max(total.noDataMembers, part.noDataMembers);
      total.memberCount = Math.max(total.memberCount, part.memberCount);
      if (part.latestBucketStart !== null && (total.latestBucketStart === null || part.latestBucketStart > total.latestBucketStart)) {
        total.latestBucketStart = part.latestBucketStart;
        total.latestMembersPresent = part.latestMembersPresent;
        total.latestAlignedMembers = part.latestAlignedMembers;
        total.latestSourceQuality = part.latestSourceQuality;
      }
    }
    // Agrega uma vez as horas tocadas (o avaliador já agregou por janela; isto garante idempotência final).
    await this.repository.aggregateHourlyFromSamples(this.operator, record.id, new Date(fromAligned), new Date(toAligned)).catch(() => 0);
    const latestComplete = Math.max(record.lastCompleteBucketStart?.getTime() ?? 0, total.latestBucketStart ?? 0) || null;
    if (latestComplete !== null) {
      await this.repository.updateState(this.operator, record.id, {
        lastCompleteBucketStart: new Date(latestComplete),
        lastAttemptAt: new Date(this.now()),
        lastSuccessAt: new Date(this.now()),
        lastStatus: 'READY',
        lastErrorCode: null,
        lastQuality: {
          membersExpected: total.memberCount || currentRevisionOf(record)?.members.length || 0,
          membersPresent: total.latestMembersPresent,
          alignedMembers: total.latestAlignedMembers,
          sourceQuality: total.latestSourceQuality,
          completeBuckets: total.completeBuckets,
          incompleteBuckets: total.incompleteBuckets,
          emptyBuckets: total.emptyBuckets,
          noDataMembers: total.noDataMembers,
        },
      });
    }
    return total;
  }

  /**
   * Backfill de histórico antigo com médias horárias. Só cria hora virtual quando todos os membros têm
   * hora válida; nunca inventa min/max (ficam nulos) e nunca sobrescreve uma hora exata existente.
   */
  async backfillHourly(record: VirtualInterfaceStored, fromMs: number, toMs: number): Promise<{ processedHours: number; insertedHours: number; skippedHours: number }> {
    const revisions = sortedRevisions(record).filter((revision) => revision.members.length > 0);
    if (revisions.length === 0) return { processedHours: 0, insertedHours: 0, skippedHours: 0 };
    const rawCutoff = this.now() - VIRTUAL_INTERFACE_LIMITS.rawRetentionHours * HOUR_MS;
    const hourFrom = Math.ceil(fromMs / HOUR_MS) * HOUR_MS;
    const hourTo = Math.floor(toMs / HOUR_MS) * HOUR_MS;
    let processedHours = 0;
    let insertedHours = 0;
    let skippedHours = 0;
    for (const segment of revisionSegments(record, hourFrom, hourTo)) {
      const members = segment.revision.members.map((member) => member.interfaceId);
      if (members.length === 0) continue;
      const segFrom = Math.ceil(segment.fromMs / HOUR_MS) * HOUR_MS;
      const segTo = Math.floor(segment.toMs / HOUR_MS) * HOUR_MS;
      if (segTo <= segFrom) continue;
      const rows = await this.source.memberHourlyRows(members, segFrom, segTo, rawCutoff);
      const byHour = new Map<number, Map<string, VirtualMemberHourlySample>>();
      for (const row of rows) {
        const map = byHour.get(row.bucketStart) ?? new Map<string, VirtualMemberHourlySample>();
        map.set(row.interfaceId, row);
        byHour.set(row.bucketStart, map);
      }
      const hourly: VirtualInterfaceHourlyInput[] = [];
      for (let hour = segFrom; hour < segTo; hour += HOUR_MS) {
        processedHours += 1;
        const map = byHour.get(hour);
        if (!map || members.some((id) => !map.has(id))) {
          skippedHours += 1;
          continue;
        }
        const memberRows = members.map((id) => map.get(id)!);
        const rxAvg = memberRows.reduce((sum, row) => sum + row.rxBpsAvg, 0);
        const txAvg = memberRows.reduce((sum, row) => sum + row.txBpsAvg, 0);
        hourly.push({
          bucketStart: new Date(hour),
          sampleCount: memberRows.reduce((sum, row) => sum + row.sampleCount, 0),
          rxBpsAvg: rxAvg,
          rxBpsMin: null,
          rxBpsMax: null,
          txBpsAvg: txAvg,
          txBpsMin: null,
          txBpsMax: null,
          quality: 'HOURLY_APPROX',
          source: 'BACKFILL_HOURLY',
          firstSampleAt: null,
          lastSampleAt: null,
        });
      }
      if (hourly.length > 0) {
        const inserted = await this.repository.upsertHourly(this.operator, record.id, hourly);
        insertedHours += inserted;
        skippedHours += Math.max(0, hourly.length - inserted);
      }
    }
    return { processedHours, insertedHours, skippedHours };
  }
}
