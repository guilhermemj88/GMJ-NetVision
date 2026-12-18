/**
 * Serviço das interfaces virtuais: CRUD (ADMIN), validação de membros/cadência, estado/frescor,
 * backfill automático de 48 h e backfill manual em lotes. Não interfere no inventário físico.
 */
import {
  VIRTUAL_INTERFACE_LIMITS,
  alignVirtualBucketStart,
  chooseVirtualCadenceSeconds,
  computeVirtualTrafficBuckets,
  memberAlignmentToleranceMs,
  observedCadenceSeconds,
  virtualInterfaceCadenceMs,
  virtualMembersKey,
  virtualMembersKeyFromSnapshot,
  type VirtualInterfaceAutoCadenceAudit,
  type VirtualInterfaceBackfillSummary,
  type VirtualInterfaceCadenceMode,
  type VirtualInterfaceMemberInput,
  type VirtualInterfaceMemberSnapshot,
  type VirtualInterfaceState,
  type VirtualInterfaceStatusView,
  type VirtualInterfaceView,
} from '@gmj/shared';
import type { ChartInventory, InterfaceTarget } from '../charts/chart-source';
import type { VirtualInterfaceDataSource } from './virtual-interface-data-source';
import { VirtualInterfaceEvaluator, currentRevisionOf, type BackfillReport } from './virtual-interface-evaluator';
import {
  VirtualInterfaceConflictError,
  VirtualInterfaceUidConflictError,
  type VirtualInterfaceBackfillJobStored,
  type VirtualInterfaceRepository,
  type VirtualInterfaceRevisionStored,
  type VirtualInterfaceStored,
} from './virtual-interface-repository';

export interface VirtualInterfaceUser {
  id: string;
  role: string;
  name?: string;
}

export type VirtualInterfaceAuditAction = 'create' | 'update' | 'archive' | 'backfill' | 'backfill_failed';

export class VirtualInterfaceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'VirtualInterfaceError';
  }
}

export interface VirtualInterfaceServiceOptions {
  repository: VirtualInterfaceRepository;
  source: VirtualInterfaceDataSource;
  inventory: ChartInventory;
  operator: string;
  pollIntervalSeconds?: number;
  now?: () => number;
  audit?: (event: { action: VirtualInterfaceAuditAction; operator: string; userId: string; virtualInterfaceId: string; detail?: Record<string, unknown> }) => void;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export interface CreateVirtualInterfaceInput {
  name: string;
  description?: string | null;
  members: VirtualInterfaceMemberInput[];
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
}

export interface UpdateVirtualInterfaceInput {
  version: number;
  name?: string;
  description?: string | null;
  members?: VirtualInterfaceMemberInput[];
  cadenceMode?: VirtualInterfaceCadenceMode;
  cadenceSeconds?: number;
  enabled?: boolean;
}

export interface BackfillInput {
  from: string | Date | number;
  to?: string | Date | number;
}

export interface VirtualInterfaceQueryTarget {
  id: string;
  name: string;
  description: string | null;
  cadenceSeconds: number;
  enabled: boolean;
  archived: boolean;
  revisionVersion: number;
  membersExpected: number;
  state: VirtualInterfaceState;
  fresh: boolean;
  lastSampleAt: string | null;
  lastCompleteBucketStart: string | null;
  membersPresent: number | null;
  alignedMembers: number | null;
  sourceQuality: 'COMPLETE' | 'ALIGNED' | 'HOURLY_APPROX' | null;
}

const ROLES = new Set(['ADMIN', 'OPERATOR', 'VIEWER']);
const HOUR_MS = 3_600_000;

function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return slug || 'interface-virtual';
}

function parseInputDate(value: string | Date | number): Date {
  const date = value instanceof Date ? value : typeof value === 'number' ? new Date(value) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new VirtualInterfaceError(400, 'VIRTUAL_INTERFACE_DATE_INVALID', 'Data inválida.');
  return date;
}

function buildSearchText(name: string, description: string | null, members: readonly VirtualInterfaceMemberSnapshot[]): string {
  return [name, description ?? '', ...members.flatMap((member) => [member.hostname, member.interfaceName, member.alias ?? '', member.description ?? ''])]
    .join(' ')
    .toLowerCase()
    .slice(0, 4_000);
}

export class VirtualInterfaceService {
  readonly operator: string;
  private readonly repository: VirtualInterfaceRepository;
  private readonly source: VirtualInterfaceDataSource;
  private readonly inventory: ChartInventory;
  private readonly evaluator: VirtualInterfaceEvaluator;
  private readonly now: () => number;
  private readonly pollIntervalSeconds: number;
  private readonly audit: NonNullable<VirtualInterfaceServiceOptions['audit']>;
  private readonly log: (message: string, context: Record<string, unknown>) => void;

  constructor(options: VirtualInterfaceServiceOptions) {
    this.operator = options.operator;
    this.repository = options.repository;
    this.source = options.source;
    this.inventory = options.inventory;
    this.pollIntervalSeconds = Math.max(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds, options.pollIntervalSeconds ?? 60);
    this.now = options.now ?? Date.now;
    this.audit = options.audit ?? (() => undefined);
    this.log = options.log ?? (() => undefined);
    this.evaluator = new VirtualInterfaceEvaluator({
      repository: options.repository,
      source: options.source,
      inventory: options.inventory,
      operator: options.operator,
      pollIntervalSeconds: this.pollIntervalSeconds,
      now: this.now,
      log: this.log,
    });
  }

  private assertUser(user: VirtualInterfaceUser): void {
    if (!ROLES.has(user.role)) throw new VirtualInterfaceError(403, 'CHARTS_FORBIDDEN', 'Papel sem acesso ao módulo de gráficos.');
  }

  private assertAdmin(user: VirtualInterfaceUser): void {
    this.assertUser(user);
    if (user.role !== 'ADMIN') throw new VirtualInterfaceError(403, 'CHARTS_FORBIDDEN', 'Apenas ADMIN pode gerenciar interfaces virtuais.');
  }

  private revisionOf(record: VirtualInterfaceStored): VirtualInterfaceRevisionStored {
    const current = currentRevisionOf(record);
    if (!current) throw new VirtualInterfaceError(500, 'VIRTUAL_INTERFACE_CORRUPT', 'Interface virtual sem revisão.');
    return current;
  }

  private backfillSummary(record: Pick<VirtualInterfaceStored, 'backfillStatus' | 'backfillFrom' | 'backfillTo' | 'backfillProcessed' | 'backfillInserted' | 'backfillSkipped' | 'backfillMessage' | 'backfillStartedAt' | 'backfillFinishedAt'>): VirtualInterfaceBackfillSummary {
    return {
      status: record.backfillStatus,
      from: record.backfillFrom?.toISOString() ?? null,
      to: record.backfillTo?.toISOString() ?? null,
      processedBuckets: record.backfillProcessed,
      insertedBuckets: record.backfillInserted,
      skippedBuckets: record.backfillSkipped,
      message: record.backfillMessage,
      startedAt: record.backfillStartedAt?.toISOString() ?? null,
      finishedAt: record.backfillFinishedAt?.toISOString() ?? null,
    };
  }

  statusOf(record: VirtualInterfaceStored, nowMs = this.now()): VirtualInterfaceStatusView {
    const revision = currentRevisionOf(record);
    const revisionVersion = revision?.version ?? record.currentRevisionVersion;
    const lastComplete = record.lastCompleteBucketStart;
    const cadenceMs = virtualInterfaceCadenceMs(record.cadenceSeconds);
    const freshWindowMs = Math.max(2 * cadenceMs, 120_000);
    const ageSeconds = lastComplete ? Math.max(0, Math.round((nowMs - (lastComplete.getTime() + cadenceMs)) / 1000)) : null;
    const fresh = Boolean(
      record.enabled &&
        record.archivedAt === null &&
        record.lastErrorCode !== 'MEMBER_NOT_FOUND' &&
        lastComplete &&
        nowMs - lastComplete.getTime() <= freshWindowMs,
    );
    let state: VirtualInterfaceState;
    if (record.archivedAt !== null || !record.enabled) state = 'DISABLED';
    else if (record.lastErrorCode === 'MEMBER_NOT_FOUND') state = 'BROKEN_MEMBERS';
    else if (record.backfillStatus === 'RUNNING' && lastComplete === null) state = 'BACKFILLING';
    else if (lastComplete === null) state = record.lastStatus === 'NO_DATA' ? 'NO_DATA' : record.lastStatus === 'BACKFILLING' ? 'BACKFILLING' : 'PENDING';
    else if (!fresh) state = 'STALE';
    else if (record.lastStatus === 'DEGRADED') state = 'DEGRADED';
    else state = 'READY';
    const quality = record.lastQuality ?? {};
    const numeric = (key: string): number | null => (typeof quality[key] === 'number' && Number.isFinite(quality[key]) ? quality[key] : null);
    const autoRaw = quality.cadenceAuto;
    const cadenceAuto =
      autoRaw && typeof autoRaw === 'object' && !Array.isArray(autoRaw) && typeof (autoRaw as { status?: unknown }).status === 'string'
        ? (autoRaw as unknown as VirtualInterfaceAutoCadenceAudit)
        : null;
    return {
      state,
      fresh,
      cadenceSeconds: record.cadenceSeconds,
      observedCadenceSeconds: cadenceAuto?.observedSeconds ?? null,
      cadenceAuto,
      lastAttemptAt: record.lastAttemptAt?.toISOString() ?? null,
      lastSuccessAt: record.lastSuccessAt?.toISOString() ?? null,
      lastComputedBucketStart: record.lastComputedBucketStart?.toISOString() ?? null,
      lastCompleteBucketStart: lastComplete?.toISOString() ?? null,
      lastSampleAt: lastComplete?.toISOString() ?? null,
      ageSeconds,
      membersExpected: revision?.members.length ?? 0,
      membersPresent: numeric('membersPresent'),
      alignedMembers: numeric('alignedMembers'),
      errorCode: record.lastErrorCode,
      message:
        state === 'STALE'
          ? 'A última amostra completa está fora da janela de frescor da cadência.'
          : state === 'BROKEN_MEMBERS'
            ? 'Um ou mais membros não existem mais no inventário desta instalação.'
            : state === 'NO_DATA'
              ? 'Ainda não há amostra completa das interfaces membros.'
              : state === 'PENDING'
                ? 'Aguardando a primeira avaliação.'
                : null,
      backfill: this.backfillSummary(record),
    };
  }

  private view(record: VirtualInterfaceStored, user: VirtualInterfaceUser): VirtualInterfaceView {
    const revision = this.revisionOf(record);
    return {
      id: record.id,
      uid: record.uid,
      operator: record.operator,
      name: record.name,
      description: record.description,
      calculation: 'SUM_TRAFFIC',
      cadenceMode: record.cadenceMode,
      cadenceSeconds: record.cadenceSeconds,
      enabled: record.enabled,
      archived: record.archivedAt !== null,
      version: record.version,
      membersKey: record.membersKey,
      currentRevision: {
        version: revision.version,
        effectiveFrom: revision.effectiveFrom.toISOString(),
        members: revision.members,
        alignmentMode: revision.alignmentMode,
        createdAt: revision.createdAt.toISOString(),
        createdById: revision.createdById,
        memberCount: revision.members.length,
      },
      status: this.statusOf(record),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      permissions: { canManage: user.role === 'ADMIN' },
    };
  }

  async list(user: VirtualInterfaceUser, options: { q?: string; includeArchived?: boolean; enabledOnly?: boolean; limit?: number; offset?: number } = {}): Promise<{ operator: string; interfaces: VirtualInterfaceView[]; pagination: { limit: number; offset: number; returned: number; total: number; hasMore: boolean }; limits: typeof VIRTUAL_INTERFACE_LIMITS }> {
    this.assertUser(user);
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const q = options.q?.trim().slice(0, 80) || undefined;
    const result = await this.repository.list(this.operator, {
      ...(q ? { q } : {}),
      includeArchived: options.includeArchived === true,
      enabledOnly: options.enabledOnly === true,
      limit,
      offset,
    });
    const interfaces = result.items.map((record) => this.view(record, user));
    return {
      operator: this.operator,
      interfaces,
      pagination: { limit, offset, returned: interfaces.length, total: result.total, hasMore: offset + interfaces.length < result.total },
      limits: VIRTUAL_INTERFACE_LIMITS,
    };
  }

  async get(user: VirtualInterfaceUser, id: string): Promise<VirtualInterfaceView> {
    this.assertUser(user);
    const record = await this.repository.get(this.operator, id);
    if (!record) throw new VirtualInterfaceError(404, 'VIRTUAL_INTERFACE_NOT_FOUND', 'Interface virtual não encontrada.');
    return this.view(record, user);
  }

  private async resolveMembers(members: readonly VirtualInterfaceMemberInput[]): Promise<VirtualInterfaceMemberSnapshot[]> {
    if (!Array.isArray(members) || members.length < 1 || members.length > VIRTUAL_INTERFACE_LIMITS.maxMembers) {
      throw new VirtualInterfaceError(400, 'VIRTUAL_MEMBERS_INVALID', `Informe de 1 a ${VIRTUAL_INTERFACE_LIMITS.maxMembers} interfaces reais.`);
    }
    const ids = members.map((member) => member.interfaceId);
    if (ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id))) {
      throw new VirtualInterfaceError(400, 'VIRTUAL_MEMBERS_INVALID', 'Identificador de membro inválido.');
    }
    if (new Set(ids).size !== ids.length) throw new VirtualInterfaceError(400, 'VIRTUAL_MEMBERS_DUPLICATED', 'Uma interface não pode ser membro mais de uma vez.');
    const snapshots: VirtualInterfaceMemberSnapshot[] = [];
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!;
      const iface: InterfaceTarget | null = await this.inventory.getInterface(id);
      if (!iface) throw new VirtualInterfaceError(400, 'VIRTUAL_MEMBER_NOT_FOUND', `Membro não encontrado no inventário: ${id.slice(0, 64)}.`);
      snapshots.push({
        interfaceId: iface.id,
        deviceId: iface.deviceId,
        hostname: iface.hostname,
        interfaceName: iface.name,
        alias: iface.alias,
        description: iface.description ?? null,
        order: index,
      });
    }
    return snapshots;
  }

  private async effectiveCadences(memberIds: readonly string[], nowMs: number): Promise<{ byMember: Record<string, number | null>; samplesAvailable: boolean }> {
    const samples = await this.source.memberTrafficSamples(memberIds, nowMs - 24 * HOUR_MS, nowMs, VIRTUAL_INTERFACE_LIMITS.backfillMaxMemberSamplesPerBatch).catch(() => []);
    const byMember: Record<string, number | null> = {};
    for (const id of memberIds) byMember[id] = observedCadenceSeconds(samples.filter((sample) => sample.interfaceId === id).map((sample) => sample.timestamp));
    return { byMember, samplesAvailable: samples.length > 0 };
  }

  private async resolveCadence(mode: VirtualInterfaceCadenceMode, requestedSeconds: number | undefined, memberIds: readonly string[], nowMs: number): Promise<{ cadenceMode: VirtualInterfaceCadenceMode; cadenceSeconds: number }> {
    const effective = await this.effectiveCadences(memberIds, nowMs);
    const known = Object.values(effective.byMember).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const slowestKnown = known.length > 0 ? Math.max(...known) : null;
    if (mode === 'AUTO') {
      const cadenceSeconds = chooseVirtualCadenceSeconds(Object.values(effective.byMember), this.pollIntervalSeconds);
      return { cadenceMode: 'AUTO', cadenceSeconds };
    }
    const cadenceSeconds = Number(requestedSeconds);
    if (!Number.isInteger(cadenceSeconds) || cadenceSeconds < VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds || cadenceSeconds > VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds) {
      throw new VirtualInterfaceError(400, 'VIRTUAL_CADENCE_INVALID', `Cadência manual deve ser um inteiro entre ${VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds} e ${VIRTUAL_INTERFACE_LIMITS.maxCadenceSeconds} segundos.`);
    }
    const minAllowed = Math.max(VIRTUAL_INTERFACE_LIMITS.minCadenceSeconds, slowestKnown ?? this.pollIntervalSeconds);
    if (cadenceSeconds < minAllowed) {
      const suggested = chooseVirtualCadenceSeconds(Object.values(effective.byMember), this.pollIntervalSeconds);
      throw new VirtualInterfaceError(400, 'VIRTUAL_CADENCE_TOO_FAST', `A cadência ${cadenceSeconds}s é mais rápida que a coleta efetiva dos membros (${minAllowed}s); não serão criados pontos artificiais. Use cadência automática (${suggested}s) ou pelo menos ${minAllowed}s.`, { minAllowedSeconds: minAllowed, suggestedSeconds: suggested });
    }
    return { cadenceMode: 'MANUAL', cadenceSeconds };
  }

  private async uniqueUid(name: string): Promise<string> {
    const base = slugify(name);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const uid = attempt === 0 ? base : `${base}-${attempt + 1}`;
      if (!(await this.repository.getByUid(this.operator, uid))) return uid;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  async create(user: VirtualInterfaceUser, input: CreateVirtualInterfaceInput): Promise<VirtualInterfaceView> {
    this.assertAdmin(user);
    const name = input.name?.trim();
    if (!name || name.length > VIRTUAL_INTERFACE_LIMITS.maxNameLength) throw new VirtualInterfaceError(400, 'VIRTUAL_NAME_INVALID', `Nome obrigatório (até ${VIRTUAL_INTERFACE_LIMITS.maxNameLength} caracteres).`);
    const description = input.description?.trim() || null;
    if (description && description.length > VIRTUAL_INTERFACE_LIMITS.maxDescriptionLength) throw new VirtualInterfaceError(400, 'VIRTUAL_DESCRIPTION_INVALID', 'Descrição acima do limite.');
    const existingCount = await this.repository.countActive(this.operator);
    if (existingCount >= VIRTUAL_INTERFACE_LIMITS.maxPerOperator) throw new VirtualInterfaceError(409, 'VIRTUAL_LIMIT_REACHED', `Limite de ${VIRTUAL_INTERFACE_LIMITS.maxPerOperator} interfaces virtuais ativas por operadora.`);
    const members = await this.resolveMembers(input.members ?? []);
    const membersKey = virtualMembersKeyFromSnapshot(members);
    const duplicate = await this.repository.findActiveByMembersKey(this.operator, membersKey);
    if (duplicate) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_DUPLICATE_MEMBERS', `Já existe uma interface virtual ativa com exatamente estes membros: ${duplicate.name}.`, { existingId: duplicate.id, existingName: duplicate.name });
    const nowMs = this.now();
    const cadence = await this.resolveCadence(input.cadenceMode ?? 'AUTO', input.cadenceSeconds, members.map((member) => member.interfaceId), nowMs);
    const uid = await this.uniqueUid(name);
    const searchText = buildSearchText(name, description, members);
    const created = await this.repository.create({
      operator: this.operator,
      uid,
      name,
      description,
      calculation: 'SUM_TRAFFIC',
      cadenceMode: cadence.cadenceMode,
      cadenceSeconds: cadence.cadenceSeconds,
      membersKey,
      searchText,
      createdById: user.id,
      revision: {
        version: 1,
        // A primeira composição vale para o histórico disponível; edições posteriores criam revisão com effectiveFrom = agora.
        effectiveFrom: new Date(0),
        members,
        alignmentMode: 'HOLD_WITHIN_CADENCE',
        createdById: user.id,
      },
    });
    this.audit({ action: 'create', operator: this.operator, userId: user.id, virtualInterfaceId: created.id, detail: { memberCount: members.length, cadenceSeconds: cadence.cadenceSeconds } });
    const latest = await this.runAutoBackfill(created, user).catch((error) => {
      this.log('backfill automático de interface virtual falhou', { virtualInterfaceId: created.id, error: error instanceof Error ? error.name : 'unknown' });
      return this.repository.get(this.operator, created.id) ?? created;
    });
    return this.view(latest ?? created, user);
  }

  async update(user: VirtualInterfaceUser, id: string, input: UpdateVirtualInterfaceInput): Promise<VirtualInterfaceView> {
    this.assertAdmin(user);
    const record = await this.repository.get(this.operator, id);
    if (!record) throw new VirtualInterfaceError(404, 'VIRTUAL_INTERFACE_NOT_FOUND', 'Interface virtual não encontrada.');
    if (record.archivedAt !== null) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_ARCHIVED', 'Interface virtual arquivada não pode ser editada.');
    const name = input.name?.trim() ?? record.name;
    if (!name || name.length > VIRTUAL_INTERFACE_LIMITS.maxNameLength) throw new VirtualInterfaceError(400, 'VIRTUAL_NAME_INVALID', `Nome obrigatório (até ${VIRTUAL_INTERFACE_LIMITS.maxNameLength} caracteres).`);
    const description = input.description === undefined ? record.description : input.description?.trim() || null;
    if (description && description.length > VIRTUAL_INTERFACE_LIMITS.maxDescriptionLength) throw new VirtualInterfaceError(400, 'VIRTUAL_DESCRIPTION_INVALID', 'Descrição acima do limite.');
    const current = this.revisionOf(record);
    const memberInput = input.members;
    const changedMembers = memberInput !== undefined && (memberInput.length !== current.members.length || memberInput.some((member, index) => member.interfaceId !== current.members[index]?.interfaceId));
    const nowMs = this.now();
    const members = changedMembers ? await this.resolveMembers(memberInput!) : current.members;
    const membersKey = changedMembers ? virtualMembersKeyFromSnapshot(members) : record.membersKey;
    if (changedMembers) {
      const duplicate = await this.repository.findActiveByMembersKey(this.operator, membersKey, id);
      if (duplicate) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_DUPLICATE_MEMBERS', `Já existe uma interface virtual ativa com exatamente estes membros: ${duplicate.name}.`, { existingId: duplicate.id, existingName: duplicate.name });
    }
    const nextMode = input.cadenceMode ?? (changedMembers && record.cadenceMode === 'AUTO' ? 'AUTO' : record.cadenceMode);
    const nextRequested = input.cadenceSeconds ?? (nextMode === 'MANUAL' && changedMembers ? record.cadenceSeconds : undefined);
    // Revalida a cadência quando membros/modo mudam; metadados sem alteração mantêm a cadência existente.
    const cadence = changedMembers || input.cadenceMode !== undefined || input.cadenceSeconds !== undefined
      ? await this.resolveCadence(nextMode, nextRequested, members.map((member) => member.interfaceId), nowMs)
      : { cadenceMode: record.cadenceMode, cadenceSeconds: record.cadenceSeconds };
    const searchText = buildSearchText(name, description, members);
    let updated: VirtualInterfaceStored | null;
    if (changedMembers || input.cadenceMode !== undefined || input.cadenceSeconds !== undefined) {
      updated = await this.repository.addRevision(this.operator, id, {
        expectedVersion: input.version,
        effectiveFrom: new Date(nowMs),
        members,
        membersKey,
        searchText,
        alignmentMode: current.alignmentMode,
        createdById: user.id,
        cadenceMode: cadence.cadenceMode,
        cadenceSeconds: cadence.cadenceSeconds,
      });
      // Nome/descrição também podem mudar na mesma edição.
      if (updated && (name !== record.name || description !== record.description || input.enabled !== undefined)) {
        const patched = await this.repository.updateMetadata(this.operator, id, {
          name,
          description,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          membersKey,
          searchText: buildSearchText(name, description, members),
          version: updated.version,
        });
        if (patched) updated = patched;
      }
    } else {
      updated = await this.repository.updateMetadata(this.operator, id, {
        name,
        description,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        searchText,
        version: input.version,
      });
    }
    if (!updated) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_VERSION_CONFLICT', 'A interface virtual foi alterada por outra sessão. Recarregue e tente novamente.');
    this.audit({ action: 'update', operator: this.operator, userId: user.id, virtualInterfaceId: id, detail: { revision: updated.currentRevisionVersion, membersChanged: changedMembers } });
    return this.view(updated, user);
  }

  /**
   * Pré-visualização somente leitura do cálculo (sem persistir interface/amostras): usada para validar
   * equivalência de uma agregação antes de qualquer conversão de dashboard.
   */
  async previewSeries(input: {
    members: readonly VirtualInterfaceMemberInput[];
    cadenceMode?: VirtualInterfaceCadenceMode;
    cadenceSeconds?: number;
    fromMs: number;
    toMs: number;
  }): Promise<{
    cadenceMode: VirtualInterfaceCadenceMode;
    cadenceSeconds: number;
    buckets: Array<{ bucketStart: number; rxBps: number; txBps: number; membersPresent: number; alignedMembers: number; quality: string }>;
  }> {
    const members = await this.resolveMembers(input.members);
    const ids = members.map((member) => member.interfaceId);
    const cadence = await this.resolveCadence(input.cadenceMode ?? 'AUTO', input.cadenceSeconds, ids, this.now());
    const fromMs = alignVirtualBucketStart(input.fromMs, cadence.cadenceSeconds);
    const toMs = alignVirtualBucketStart(input.toMs, cadence.cadenceSeconds);
    if (toMs <= fromMs) return { ...cadence, buckets: [] };
    const lookbackMs = VIRTUAL_INTERFACE_LIMITS.maxAlignmentToleranceMs;
    const samples = await this.source.memberTrafficSamples(ids, fromMs - lookbackMs, toMs, VIRTUAL_INTERFACE_LIMITS.backfillMaxMemberSamplesPerBatch);
    const memberTolerancesMs: Record<string, number> = {};
    for (const id of ids) {
      const observed = observedCadenceSeconds(samples.filter((sample) => sample.interfaceId === id).map((sample) => sample.timestamp));
      memberTolerancesMs[id] = memberAlignmentToleranceMs(cadence.cadenceSeconds, observed);
    }
    const calc = computeVirtualTrafficBuckets({
      members: ids,
      cadenceSeconds: cadence.cadenceSeconds,
      fromMs,
      toMs,
      samples: samples.map((sample) => ({ interfaceId: sample.interfaceId, timestamp: sample.timestamp, rxBps: sample.rxBps, txBps: sample.txBps })),
      memberTolerancesMs,
    });
    return {
      ...cadence,
      buckets: calc.buckets.map((bucket) => ({
        bucketStart: bucket.bucketStart,
        rxBps: bucket.rxBps,
        txBps: bucket.txBps,
        membersPresent: bucket.membersPresent,
        alignedMembers: bucket.alignedMembers,
        quality: bucket.quality,
      })),
    };
  }

  /** Busca a interface virtual ativa cuja composição coincide com `membersKey`, para evitar duplicatas. */
  async findActiveByMembersKey(membersKey: string): Promise<{ id: string; name: string; status: VirtualInterfaceState } | null> {
    const record = await this.repository.findActiveByMembersKey(this.operator, membersKey);
    if (!record) return null;
    const status = this.statusOf(record);
    return { id: record.id, name: record.name, status: status.state };
  }

  async archive(user: VirtualInterfaceUser, id: string, version: number): Promise<VirtualInterfaceView> {
    this.assertAdmin(user);
    const record = await this.repository.get(this.operator, id);
    if (!record) throw new VirtualInterfaceError(404, 'VIRTUAL_INTERFACE_NOT_FOUND', 'Interface virtual não encontrada.');
    if (record.archivedAt !== null) return this.view(record, user);
    const archived = await this.repository.archive(this.operator, id, version, new Date(this.now()));
    if (!archived) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_VERSION_CONFLICT', 'A interface virtual foi alterada por outra sessão. Recarregue e tente novamente.');
    this.audit({ action: 'archive', operator: this.operator, userId: user.id, virtualInterfaceId: id });
    return this.view(archived, user);
  }

  /** Alvo leve para o motor de gráficos; nunca devolve detalhes internos de SQL ou membros fora do escopo. */
  async getQueryTarget(id: string): Promise<VirtualInterfaceQueryTarget | null> {
    const record = await this.repository.get(this.operator, id);
    if (!record) return null;
    const revision = currentRevisionOf(record);
    const status = this.statusOf(record, this.now());
    const quality = record.lastQuality ?? {};
    const sourceQuality =
      quality['sourceQuality'] === 'COMPLETE' || quality['sourceQuality'] === 'ALIGNED' || quality['sourceQuality'] === 'HOURLY_APPROX'
        ? quality['sourceQuality']
        : null;
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      cadenceSeconds: record.cadenceSeconds,
      enabled: record.enabled,
      archived: record.archivedAt !== null,
      revisionVersion: revision?.version ?? record.currentRevisionVersion,
      membersExpected: revision?.members.length ?? 0,
      state: status.state,
      fresh: status.fresh,
      lastSampleAt: status.lastSampleAt,
      lastCompleteBucketStart: status.lastCompleteBucketStart,
      membersPresent: status.membersPresent,
      alignedMembers: status.alignedMembers,
      sourceQuality,
    };
  }

  /** Lista opções para o seletor pesquisável do editor. */
  async variableOptions(options: { q?: string; ids?: string[]; limit?: number; offset?: number }): Promise<{ operator: string; kind: 'virtual-interfaces'; options: Array<{ value: string; text: string; meta: Record<string, string | number | boolean | null> }>; pagination: { limit: number; offset: number; returned: number; total: number; hasMore: boolean } }> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const ids = options.ids?.filter(Boolean) ?? [];
    let records: VirtualInterfaceStored[];
    let total: number;
    if (ids.length > 0) {
      records = [];
      for (const id of ids.slice(0, 200)) {
        const record = await this.repository.get(this.operator, id);
        if (record && record.archivedAt === null) records.push(record);
      }
      total = records.length;
    } else {
      const result = await this.repository.list(this.operator, { ...(options.q ? { q: options.q } : {}), enabledOnly: true, limit, offset });
      records = result.items;
      total = result.total;
    }
    const optionsOut = records.map((record) => {
      const status = this.statusOf(record, this.now());
      return {
        value: record.id,
        text: record.name,
        meta: {
          description: record.description,
          cadenceSeconds: record.cadenceSeconds,
          state: status.state,
          fresh: status.fresh,
          memberCount: status.membersExpected,
          lastSampleAt: status.lastSampleAt,
          hostnames: [...new Set((currentRevisionOf(record)?.members ?? []).map((member) => member.hostname))].join(' '),
        },
      };
    });
    return { operator: this.operator, kind: 'virtual-interfaces', options: optionsOut, pagination: { limit, offset, returned: optionsOut.length, total, hasMore: offset + optionsOut.length < total } };
  }

  private safeBackfillBatch(record: VirtualInterfaceStored): number {
    const members = Math.max(1, currentRevisionOf(record)?.members.length ?? 1);
    // Worst case conservador: até 4 amostras do membro mais rápido por bucket virtual.
    return Math.max(60, Math.min(VIRTUAL_INTERFACE_LIMITS.backfillBatchBuckets, Math.floor(VIRTUAL_INTERFACE_LIMITS.backfillMaxMemberSamplesPerBatch / (members * 4))));
  }

  private async runAutoBackfill(record: VirtualInterfaceStored, user: VirtualInterfaceUser): Promise<VirtualInterfaceStored> {
    const nowMs = this.now();
    const toMs = alignVirtualBucketStart(nowMs, record.cadenceSeconds);
    const fromMs = Math.max(alignVirtualBucketStart(nowMs - VIRTUAL_INTERFACE_LIMITS.autoBackfillHours * HOUR_MS, record.cadenceSeconds), 0);
    if (toMs <= fromMs) return record;
    const job = await this.repository.createBackfillJob({ virtualInterfaceId: record.id, mode: 'AUTO_48H', fromAt: new Date(fromMs), toAt: new Date(toMs), createdById: user.id });
    await this.executeBackfillJob(record, job, fromMs, toMs, user);
    return (await this.repository.get(this.operator, record.id)) ?? record;
  }

  /** Cria o job manual e processa em background; o chamador pode consultar status/backfill da interface. */
  async startBackfill(user: VirtualInterfaceUser, id: string, input: BackfillInput): Promise<{ job: VirtualInterfaceBackfillJobStored; interface: VirtualInterfaceView }> {
    this.assertAdmin(user);
    const record = await this.repository.get(this.operator, id);
    if (!record) throw new VirtualInterfaceError(404, 'VIRTUAL_INTERFACE_NOT_FOUND', 'Interface virtual não encontrada.');
    if (record.archivedAt !== null) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_ARCHIVED', 'Interface virtual arquivada não pode receber backfill.');
    const nowMs = this.now();
    const from = parseInputDate(input.from);
    const to = input.to === undefined ? new Date(nowMs) : parseInputDate(input.to);
    if (to.getTime() > nowMs + 60_000) throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_FUTURE', 'O backfill não pode terminar no futuro.');
    if (from.getTime() >= to.getTime()) throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_RANGE_INVALID', 'Início deve ser anterior ao fim.');
    if (to.getTime() - from.getTime() > VIRTUAL_INTERFACE_LIMITS.maxHistoryDays * 24 * HOUR_MS) {
      throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_RANGE_INVALID', `O backfill manual é limitado a ${VIRTUAL_INTERFACE_LIMITS.maxHistoryDays} dias.`);
    }
    const job = await this.repository.createBackfillJob({ virtualInterfaceId: record.id, mode: 'MANUAL', fromAt: from, toAt: to, createdById: user.id });
    await this.repository.updateState(this.operator, id, { backfillStatus: 'RUNNING', backfillFrom: from, backfillTo: to, backfillProcessed: 0, backfillInserted: 0, backfillSkipped: 0, backfillMessage: null, backfillStartedAt: new Date(nowMs), backfillFinishedAt: null });
    const reloaded = (await this.repository.get(this.operator, id)) ?? record;
    void this.executeBackfillJob(reloaded, job, from.getTime(), to.getTime(), user).catch((error) => {
      this.log('backfill manual de interface virtual falhou', { virtualInterfaceId: id, error: error instanceof Error ? error.name : 'unknown' });
    });
    return { job, interface: this.view(reloaded, user) };
  }

  /** Variante determinística (testes/CLI): cria o job e aguarda o processamento. */
  async backfillNow(user: VirtualInterfaceUser, id: string, input: BackfillInput): Promise<{ job: VirtualInterfaceBackfillJobStored; interface: VirtualInterfaceView }> {
    this.assertAdmin(user);
    const record = await this.repository.get(this.operator, id);
    if (!record) throw new VirtualInterfaceError(404, 'VIRTUAL_INTERFACE_NOT_FOUND', 'Interface virtual não encontrada.');
    if (record.archivedAt !== null) throw new VirtualInterfaceError(409, 'VIRTUAL_INTERFACE_ARCHIVED', 'Interface virtual arquivada não pode receber backfill.');
    const nowMs = this.now();
    const from = parseInputDate(input.from);
    const to = input.to === undefined ? new Date(nowMs) : parseInputDate(input.to);
    if (to.getTime() > nowMs + 60_000) throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_FUTURE', 'O backfill não pode terminar no futuro.');
    if (from.getTime() >= to.getTime()) throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_RANGE_INVALID', 'Início deve ser anterior ao fim.');
    if (to.getTime() - from.getTime() > VIRTUAL_INTERFACE_LIMITS.maxHistoryDays * 24 * HOUR_MS) {
      throw new VirtualInterfaceError(400, 'VIRTUAL_BACKFILL_RANGE_INVALID', `O backfill manual é limitado a ${VIRTUAL_INTERFACE_LIMITS.maxHistoryDays} dias.`);
    }
    const job = await this.repository.createBackfillJob({ virtualInterfaceId: record.id, mode: 'MANUAL', fromAt: from, toAt: to, createdById: user.id });
    await this.repository.updateState(this.operator, id, { backfillStatus: 'RUNNING', backfillFrom: from, backfillTo: to, backfillProcessed: 0, backfillInserted: 0, backfillSkipped: 0, backfillMessage: null, backfillStartedAt: new Date(nowMs), backfillFinishedAt: null });
    await this.executeBackfillJob(record, job, from.getTime(), to.getTime(), user);
    const updated = (await this.repository.get(this.operator, id)) ?? record;
    const finishedJob = (await this.repository.listBackfillJobs(id, 1))[0] ?? job;
    return { job: finishedJob, interface: this.view(updated, user) };
  }

  private async executeBackfillJob(record: VirtualInterfaceStored, job: VirtualInterfaceBackfillJobStored, fromMs: number, toMs: number, user: VirtualInterfaceUser): Promise<void> {
    const startedAt = new Date(this.now());
    await this.repository.updateBackfillJob(job.id, { status: 'RUNNING', startedAt });
    let processedBuckets = 0;
    let insertedBuckets = 0;
    let skippedBuckets = 0;
    let incompleteBuckets = 0;
    let hourlyInserted = 0;
    let hourlySkipped = 0;
    try {
      const nowMs = this.now();
      const rawCutoffMs = nowMs - VIRTUAL_INTERFACE_LIMITS.rawRetentionHours * HOUR_MS;
      const rawFrom = Math.max(fromMs, rawCutoffMs);
      const rawTo = Math.min(toMs, nowMs);
      const hourlyFrom = fromMs;
      const hourlyTo = Math.min(toMs, rawCutoffMs);
      if (rawTo > rawFrom) {
        const batch = this.safeBackfillBatch(record);
        // backfillRaw limita janelas por lote e persiste apenas buckets completos; nunca inventa zero.
        const rawReport: BackfillReport = await this.evaluator.backfillRaw(record, rawFrom, rawTo, batch);
        processedBuckets += rawReport.processedBuckets;
        insertedBuckets += rawReport.insertedBuckets;
        skippedBuckets += rawReport.skippedBuckets;
        incompleteBuckets += rawReport.incompleteBuckets + rawReport.emptyBuckets;
      }
      if (hourlyTo > hourlyFrom) {
        const hourlyReport = await this.evaluator.backfillHourly(record, hourlyFrom, hourlyTo);
        processedBuckets += hourlyReport.processedHours;
        hourlyInserted = hourlyReport.insertedHours;
        hourlySkipped = hourlyReport.skippedHours;
      }
      await this.repository.pruneSamplesBefore(this.operator, new Date(nowMs - VIRTUAL_INTERFACE_LIMITS.rawRetentionHours * HOUR_MS));
      const partial = skippedBuckets > 0 || hourlySkipped > 0 || incompleteBuckets > 0;
      const status: VirtualInterfaceBackfillJobStored['status'] = partial ? 'PARTIAL' : 'COMPLETED';
      const message = partial
        ? 'Backfill concluído com lacunas: nem todos os membros tinham amostras válidas em todos os intervalos.'
        : 'Backfill concluído.';
      const finishedAt = new Date(this.now());
      await this.repository.updateBackfillJob(job.id, { status, processedBuckets, insertedBuckets: insertedBuckets + hourlyInserted, skippedBuckets: skippedBuckets + hourlySkipped, message, finishedAt });
      await this.repository.updateState(this.operator, record.id, {
        backfillStatus: status,
        backfillFrom: job.fromAt,
        backfillTo: job.toAt,
        backfillProcessed: processedBuckets,
        backfillInserted: insertedBuckets + hourlyInserted,
        backfillSkipped: skippedBuckets + hourlySkipped,
        backfillMessage: message,
        backfillStartedAt: startedAt,
        backfillFinishedAt: finishedAt,
      });
      const refreshed = await this.repository.get(this.operator, record.id);
      if (refreshed && refreshed.lastCompleteBucketStart === null && refreshed.backfillStatus !== 'RUNNING') {
        await this.repository.updateState(this.operator, record.id, { lastStatus: 'NO_DATA', lastErrorCode: null });
      }
      this.audit({ action: 'backfill', operator: this.operator, userId: user.id, virtualInterfaceId: record.id, detail: { mode: job.mode, processedBuckets, insertedBuckets, skippedBuckets, hourlyInserted, hourlySkipped } });
    } catch (error) {
      const finishedAt = new Date(this.now());
      const message = error instanceof Error ? error.name : 'unknown';
      await this.repository.updateBackfillJob(job.id, { status: 'FAILED', processedBuckets, insertedBuckets, skippedBuckets, message, finishedAt }).catch(() => undefined);
      await this.repository.updateState(this.operator, record.id, {
        backfillStatus: 'FAILED',
        backfillProcessed: processedBuckets,
        backfillInserted: insertedBuckets,
        backfillSkipped: skippedBuckets,
        backfillMessage: message,
        backfillStartedAt: startedAt,
        backfillFinishedAt: finishedAt,
        lastErrorCode: 'BACKFILL_FAILED',
      }).catch(() => undefined);
      this.audit({ action: 'backfill_failed', operator: this.operator, userId: user.id, virtualInterfaceId: record.id, detail: { mode: job.mode, error: message } });
      this.log('backfill de interface virtual falhou', { virtualInterfaceId: record.id, error: message });
    }
  }

  /** Executa uma rodada do avaliador periódico (single-flight é responsabilidade do scheduler/lock). */
  async evaluateDue(): Promise<{ evaluated: number; failed: number; prunedSamples: number; prunedHourly: number }> {
    return this.evaluator.evaluateDue();
  }
}
