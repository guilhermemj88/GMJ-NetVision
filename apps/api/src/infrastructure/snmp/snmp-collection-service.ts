/**
 * Serviço da coleta SNMP seletiva: configuração global/equipamento/interface, herança, limites de segurança,
 * estimativa de carga e plano consumido pelo agendador. Toda escrita exige ADMIN; a leitura é liberada a
 * qualquer utilizador autenticado (mesmo modelo das interfaces virtuais/dashboards). Isolamento por operadora:
 * a instalação responde apenas pela sua operadora e os vínculos de política são filtrados por ela.
 */
import {
  SNMP_COLLECTION_CADENCE_PROFILES,
  SNMP_COLLECTION_LIMITS,
  estimateSnmpSelectiveLoad,
  normalizeSnmpCollectionCadence,
  resolveSnmpCollectionCadence,
  snmpCollectionWithinBudget,
  snmpInterfaceFamily,
  type SnmpCollectionAssignItem,
  type SnmpCollectionAssignResponse,
  type SnmpCollectionDeviceListResponse,
  type SnmpCollectionDeviceView,
  type SnmpCollectionInterfacePage,
  type SnmpCollectionInterfaceView,
  type SnmpCollectionSettingsView,
  type SnmpCollectionSource,
  type SnmpSelectiveLoadEstimate,
  type SnmpSelectivePlan,
  type SnmpSelectivePlanHost,
} from '@gmj/shared';
import type { SnmpCollectionRepository, SnmpCollectionScopeFilter } from './snmp-collection-repository';

export interface SnmpCollectionUser {
  id: string;
  role: string;
  name?: string;
}

export type SnmpCollectionAuditAction = 'settings' | 'assign' | 'device';

export interface SnmpCollectionServiceOptions {
  repository: SnmpCollectionRepository;
  operator: string;
  /** Cadência normal de tráfego do coletor (SNMP_POLL_TRAFFIC_INTERVAL_SECONDS). */
  normalCadenceSeconds: number;
  /** Flag do servidor (SNMP_POLL_SELECTIVE_ENABLED): configuração pode ser preparada mesmo desligada. */
  enabled: boolean;
  limits?: {
    maxSelectiveInterfaces?: number;
    maxSelectiveInterfacesPerHost?: number;
    maxRequestsPerSecond?: number;
    interfacesPerRequest?: number;
  };
  now?: () => number;
  audit?: (event: {
    action: SnmpCollectionAuditAction;
    operator: string;
    userId: string;
    detail?: Record<string, unknown>;
  }) => void;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export interface SnmpCollectionLimits {
  minCadenceSeconds: number;
  maxCadenceSeconds: number;
  stepSeconds: number;
  maxSelectiveInterfaces: number;
  maxSelectiveInterfacesPerHost: number;
  maxRequestsPerSecond: number;
  interfacesPerRequest: number;
}

export class SnmpCollectionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'SnmpCollectionError';
  }
}

export interface ListInterfacesQuery {
  q?: string;
  deviceId?: string;
  cadenceSeconds?: number;
  scope?: SnmpCollectionScopeFilter;
  family?: string;
  limit: number;
  offset: number;
}

export class SnmpCollectionService {
  private readonly repository: SnmpCollectionRepository;
  private readonly operator: string;
  private readonly normalCadenceSeconds: number;
  private readonly enabled: boolean;
  private readonly limits: SnmpCollectionLimits;
  private readonly now: () => number;
  private readonly audit: SnmpCollectionServiceOptions['audit'];
  private readonly log: SnmpCollectionServiceOptions['log'];

  constructor(options: SnmpCollectionServiceOptions) {
    this.repository = options.repository;
    this.operator = options.operator;
    this.normalCadenceSeconds = Math.max(1, Math.round(options.normalCadenceSeconds));
    this.enabled = options.enabled;
    this.now = options.now ?? Date.now;
    this.audit = options.audit;
    this.log = options.log;
    const requested = options.limits ?? {};
    this.limits = {
      minCadenceSeconds: SNMP_COLLECTION_LIMITS.minCadenceSeconds,
      maxCadenceSeconds: SNMP_COLLECTION_LIMITS.maxCadenceSeconds,
      stepSeconds: SNMP_COLLECTION_LIMITS.customCadenceStepSeconds,
      maxSelectiveInterfaces: clampInt(
        requested.maxSelectiveInterfaces,
        SNMP_COLLECTION_LIMITS.maxSelectiveInterfaces,
        1,
        SNMP_COLLECTION_LIMITS.maxSelectiveInterfaces,
      ),
      maxSelectiveInterfacesPerHost: clampInt(
        requested.maxSelectiveInterfacesPerHost,
        SNMP_COLLECTION_LIMITS.maxSelectiveInterfacesPerHost,
        1,
        SNMP_COLLECTION_LIMITS.maxSelectiveInterfacesPerHost,
      ),
      maxRequestsPerSecond: clampNumber(
        requested.maxRequestsPerSecond,
        SNMP_COLLECTION_LIMITS.maxSelectiveRequestsPerSecond,
        0.01,
        SNMP_COLLECTION_LIMITS.maxSelectiveRequestsPerSecond,
      ),
      interfacesPerRequest: clampInt(
        requested.interfacesPerRequest,
        SNMP_COLLECTION_LIMITS.defaultInterfacesPerRequest,
        1,
        SNMP_COLLECTION_LIMITS.maxInterfacesPerRequest,
      ),
    };
  }

  getOperator(): string {
    return this.operator;
  }

  getNormalCadenceSeconds(): number {
    return this.normalCadenceSeconds;
  }

  private assertAdmin(user: SnmpCollectionUser, action: string): void {
    if (!user || user.role !== 'ADMIN') {
      throw new SnmpCollectionError(403, 'SNMP_COLLECTION_FORBIDDEN', `Apenas ADMIN pode ${action} a coleta seletiva.`);
    }
  }

  private cadenceOrThrow(value: unknown, field: string): number {
    const normalized = normalizeSnmpCollectionCadence(value);
    if (normalized === null) {
      throw new SnmpCollectionError(
        400,
        'SNMP_COLLECTION_CADENCE_INVALID',
        `Cadência inválida em ${field}: use um inteiro entre ${this.limits.minCadenceSeconds} e ${this.limits.maxCadenceSeconds} s, múltiplo de ${this.limits.stepSeconds} s.`,
        { field },
      );
    }
    return normalized;
  }

  private validateNote(note: string | null | undefined): string | null {
    if (note === null || note === undefined) return null;
    const trimmed = String(note).trim();
    if (!trimmed) return null;
    if (trimmed.length > SNMP_COLLECTION_LIMITS.maxNoteLength) {
      throw new SnmpCollectionError(400, 'SNMP_COLLECTION_NOTE_TOO_LONG', `A nota excede ${SNMP_COLLECTION_LIMITS.maxNoteLength} caracteres.`);
    }
    return trimmed;
  }

  private estimate(hosts: ReadonlyArray<{ groups: ReadonlyArray<{ cadenceSeconds: number; interfaceIds: readonly string[] }> }>): SnmpSelectiveLoadEstimate {
    return estimateSnmpSelectiveLoad(hosts, { interfacesPerRequest: this.limits.interfacesPerRequest });
  }

  /** Valida os tetos absolutos e o orçamento de requisições do plano proposto; lança 409 com o detalhe. */
  private assertPlanWithinLimits(hosts: readonly SnmpSelectivePlanHost[]): SnmpSelectiveLoadEstimate {
    const estimate = this.estimate(hosts);
    if (estimate.interfaces > this.limits.maxSelectiveInterfaces) {
      throw new SnmpCollectionError(
        409,
        'SNMP_COLLECTION_LIMIT_EXCEEDED',
        `O plano teria ${estimate.interfaces} interfaces seletivas; o limite da instalação é ${this.limits.maxSelectiveInterfaces}.`,
        { load: estimate, limits: this.limits },
      );
    }
    const perHost = hosts.map((host) => ({
      hostId: host.hostId,
      interfaces: host.groups.reduce((total, group) => total + group.interfaceIds.length, 0),
    }));
    const exceeded = perHost.filter((item) => item.interfaces > this.limits.maxSelectiveInterfacesPerHost);
    if (exceeded.length) {
      throw new SnmpCollectionError(
        409,
        'SNMP_COLLECTION_LIMIT_EXCEEDED',
        `Um ou mais equipamentos excederiam ${this.limits.maxSelectiveInterfacesPerHost} interfaces seletivas.`,
        { hosts: exceeded, limits: this.limits },
      );
    }
    if (!snmpCollectionWithinBudget(estimate, { maxRequestsPerSecond: this.limits.maxRequestsPerSecond })) {
      throw new SnmpCollectionError(
        409,
        'SNMP_COLLECTION_BUDGET_EXCEEDED',
        `O plano consumiria ${estimate.requestsPerSecond} req/s SNMP; o orçamento da coleta seletiva é ${this.limits.maxRequestsPerSecond} req/s.`,
        { load: estimate, limits: this.limits },
      );
    }
    return estimate;
  }

  private groupRows(
    rows: ReadonlyArray<{ interfaceId: string; deviceId: string; cadenceSeconds: number }>,
  ): SnmpSelectivePlanHost[] {
    const byHost = new Map<string, Map<number, string[]>>();
    for (const row of rows) {
      const cadence = normalizeSnmpCollectionCadence(row.cadenceSeconds);
      if (cadence === null || cadence === this.normalCadenceSeconds) continue;
      let groups = byHost.get(row.deviceId);
      if (!groups) {
        groups = new Map();
        byHost.set(row.deviceId, groups);
      }
      const list = groups.get(cadence);
      if (list) list.push(row.interfaceId);
      else groups.set(cadence, [row.interfaceId]);
    }
    return [...byHost.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([hostId, groups]) => ({
        hostId,
        groups: [...groups.entries()]
          .sort(([left], [right]) => left - right)
          .map(([cadenceSeconds, interfaceIds]) => ({ cadenceSeconds, interfaceIds: [...new Set(interfaceIds)].sort() })),
      }));
  }

  /** Plano atual (somente interfaces cuja cadência efetiva difere da normal). */
  async buildPlan(): Promise<SnmpSelectivePlan> {
    const rows = await this.repository.listEffectiveSelectiveRows(this.operator, this.normalCadenceSeconds);
    return {
      operator: this.operator,
      generatedAtMs: this.now(),
      normalCadenceSeconds: this.normalCadenceSeconds,
      hosts: this.groupRows(rows),
    };
  }

  async estimateCurrent(): Promise<SnmpSelectiveLoadEstimate> {
    const plan = await this.buildPlan();
    return this.estimate(plan.hosts);
  }

  private resolveView(row: {
    interfaceCadenceSeconds: number | null;
    deviceCadenceSeconds: number | null;
    interfaceNote: string | null;
    deviceNote: string | null;
    interfaceUpdatedAt: Date | null;
    deviceUpdatedAt: Date | null;
  }, globalCadenceSeconds: number | null): {
    effective: number;
    source: SnmpCollectionSource;
    selective: boolean;
    note: string | null;
    updatedAt: Date | null;
  } {
    const resolution = resolveSnmpCollectionCadence({
      normalCadenceSeconds: this.normalCadenceSeconds,
      globalCadenceSeconds,
      deviceCadenceSeconds: row.deviceCadenceSeconds,
      interfaceCadenceSeconds: row.interfaceCadenceSeconds,
    });
    const note = resolution.source === 'INTERFACE' ? row.interfaceNote : resolution.source === 'DEVICE' ? row.deviceNote : null;
    const updatedAt =
      resolution.source === 'INTERFACE' ? row.interfaceUpdatedAt : resolution.source === 'DEVICE' ? row.deviceUpdatedAt : null;
    return {
      effective: resolution.effectiveCadenceSeconds,
      source: resolution.source,
      selective: resolution.selective,
      note,
      updatedAt,
    };
  }

  async getSettings(user: SnmpCollectionUser): Promise<SnmpCollectionSettingsView> {
    const [setting, load] = await Promise.all([this.repository.getSetting(this.operator), this.estimateCurrent()]);
    const globalOverride = normalizeSnmpCollectionCadence(setting?.defaultCadenceSeconds ?? null);
    return {
      operator: this.operator,
      enabled: this.enabled,
      normalCadenceSeconds: this.normalCadenceSeconds,
      globalCadenceSeconds: globalOverride ?? this.normalCadenceSeconds,
      globalOverrideSeconds: globalOverride,
      profiles: SNMP_COLLECTION_CADENCE_PROFILES,
      limits: { ...this.limits },
      load,
      updatedAt: setting?.updatedAt ? new Date(setting.updatedAt).toISOString() : null,
      updatedById: setting?.updatedById ?? null,
      permissions: { canManage: user.role === 'ADMIN' },
    };
  }

  private async allInventoryRows() {
    const result = await this.repository.listInventory(this.operator, this.normalCadenceSeconds, {
      limit: 100_000,
      offset: 0,
      scope: 'ALL',
    });
    return result.rows;
  }

  private async prospectiveHosts(input: {
    globalCadenceSeconds?: number | null;
    deviceOverride?: { deviceId: string; cadenceSeconds: number | null };
    interfaceOverrides?: ReadonlyMap<string, number | null>;
  }): Promise<SnmpSelectivePlanHost[]> {
    const setting = await this.repository.getSetting(this.operator);
    const currentGlobal = normalizeSnmpCollectionCadence(setting?.defaultCadenceSeconds ?? null);
    const globalCadence = input.globalCadenceSeconds !== undefined ? input.globalCadenceSeconds : currentGlobal;
    const rows = await this.allInventoryRows();
    const effectiveRows: Array<{ interfaceId: string; deviceId: string; cadenceSeconds: number }> = [];
    for (const row of rows) {
      const interfaceCadence =
        input.interfaceOverrides && input.interfaceOverrides.has(row.interfaceId)
          ? input.interfaceOverrides.get(row.interfaceId) ?? null
          : row.interfaceCadenceSeconds;
      const deviceCadence =
        input.deviceOverride && input.deviceOverride.deviceId === row.deviceId
          ? input.deviceOverride.cadenceSeconds
          : row.deviceCadenceSeconds;
      const resolution = resolveSnmpCollectionCadence({
        normalCadenceSeconds: this.normalCadenceSeconds,
        globalCadenceSeconds: globalCadence,
        deviceCadenceSeconds: deviceCadence,
        interfaceCadenceSeconds: interfaceCadence,
      });
      if (resolution.selective) {
        effectiveRows.push({ interfaceId: row.interfaceId, deviceId: row.deviceId, cadenceSeconds: resolution.effectiveCadenceSeconds });
      }
    }
    return this.groupRows(effectiveRows);
  }

  async updateSettings(user: SnmpCollectionUser, input: { cadenceSeconds: number | null }): Promise<SnmpCollectionSettingsView> {
    this.assertAdmin(user, 'alterar');
    let cadence: number | null = null;
    if (input.cadenceSeconds !== null) {
      cadence = this.cadenceOrThrow(input.cadenceSeconds, 'cadenceSeconds');
    }
    await this.assertPlanAllowed(await this.prospectiveHosts({ globalCadenceSeconds: cadence }));
    await this.repository.saveSetting(this.operator, cadence, user.id);
    this.audit?.({ action: 'settings', operator: this.operator, userId: user.id, detail: { cadenceSeconds: cadence } });
    return this.getSettings(user);
  }

  async listInterfaces(user: SnmpCollectionUser, query: ListInterfacesQuery): Promise<SnmpCollectionInterfacePage> {
    const limit = clampInt(query.limit, 50, 1, SNMP_COLLECTION_LIMITS.maxPageSize);
    const offset = Math.max(0, Math.floor(query.offset));
    const [setting, inventory, plan] = await Promise.all([
      this.repository.getSetting(this.operator),
      this.repository.listInventory(this.operator, this.normalCadenceSeconds, {
        limit,
        offset,
        ...(query.q ? { q: query.q } : {}),
        ...(query.deviceId ? { deviceId: query.deviceId } : {}),
        ...(typeof query.cadenceSeconds === 'number' ? { cadenceSeconds: query.cadenceSeconds } : {}),
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.family ? { family: query.family } : {}),
      }),
      this.buildPlan(),
    ]);
    const globalCadence = normalizeSnmpCollectionCadence(setting?.defaultCadenceSeconds ?? null);
    const ids = inventory.rows.map((row) => row.interfaceId);
    const since = new Date(this.now() - SNMP_COLLECTION_LIMITS.observedWindowSeconds * 1000);
    const [observed, lastSample] = await Promise.all([
      this.repository.getObservedCadence(ids, since),
      this.repository.getLastSampleAt(ids),
    ]);
    const items: SnmpCollectionInterfaceView[] = inventory.rows.map((row) => {
      const resolved = this.resolveView(row, globalCadence);
      return {
        interfaceId: row.interfaceId,
        deviceId: row.deviceId,
        deviceName: row.deviceName,
        hostname: row.hostname,
        interfaceName: row.interfaceName,
        alias: row.alias,
        description: row.description,
        ifIndex: row.ifIndex,
        speedBps: row.speedBps,
        operStatus: row.operStatus,
        adminStatus: row.adminStatus,
        family: snmpInterfaceFamily(row.interfaceName),
        interfaceCadenceSeconds: row.interfaceCadenceSeconds,
        deviceCadenceSeconds: row.deviceCadenceSeconds,
        globalCadenceSeconds: globalCadence,
        effectiveCadenceSeconds: resolved.effective,
        source: resolved.source,
        selective: resolved.selective,
        observedCadenceSeconds: observed.get(row.interfaceId) ?? null,
        lastSampleAt: lastSample.get(row.interfaceId)?.toISOString() ?? null,
        note: resolved.note,
        updatedAt: resolved.updatedAt?.toISOString() ?? null,
      };
    });
    return {
      operator: this.operator,
      total: inventory.total,
      limit,
      offset,
      items,
      load: this.estimate(plan.hosts),
    };
  }

  async listDevices(): Promise<SnmpCollectionDeviceListResponse> {
    const [setting, summaries, plan] = await Promise.all([
      this.repository.getSetting(this.operator),
      this.repository.listDeviceSummaries(this.operator, this.normalCadenceSeconds),
      this.buildPlan(),
    ]);
    const globalCadence = normalizeSnmpCollectionCadence(setting?.defaultCadenceSeconds ?? null);
    const devices: SnmpCollectionDeviceView[] = summaries.map((row) => {
      const deviceCadence = normalizeSnmpCollectionCadence(row.deviceCadenceSeconds);
      const inherited = deviceCadence ?? globalCadence ?? this.normalCadenceSeconds;
      const inheritedSource: SnmpCollectionDeviceView['inheritedSource'] =
        deviceCadence !== null ? 'DEVICE' : globalCadence !== null ? 'GLOBAL' : 'DEFAULT';
      return {
        deviceId: row.deviceId,
        deviceName: row.deviceName,
        hostname: row.hostname,
        vendor: row.vendor,
        model: row.model,
        interfaces: row.interfaces,
        selectiveInterfaces: row.selectiveInterfaces,
        deviceCadenceSeconds: deviceCadence,
        inheritedCadenceSeconds: inherited,
        inheritedSource,
        note: row.deviceNote,
        updatedAt: row.deviceUpdatedAt ? new Date(row.deviceUpdatedAt).toISOString() : null,
        load: this.estimate(plan.hosts.filter((host) => host.hostId === row.deviceId)),
      };
    });
    return { operator: this.operator, devices, load: this.estimate(plan.hosts) };
  }

  private async assertPlanAllowed(hosts: readonly SnmpSelectivePlanHost[]): Promise<SnmpSelectiveLoadEstimate> {
    return this.assertPlanWithinLimits(hosts);
  }

  async assignInterfaces(
    user: SnmpCollectionUser,
    items: readonly SnmpCollectionAssignItem[],
  ): Promise<SnmpCollectionAssignResponse> {
    this.assertAdmin(user, 'atribuir perfis em');
    if (!Array.isArray(items) || items.length === 0) {
      throw new SnmpCollectionError(400, 'SNMP_COLLECTION_REQUEST_INVALID', 'Informe ao menos uma interface.');
    }
    if (items.length > SNMP_COLLECTION_LIMITS.maxBatchSize) {
      throw new SnmpCollectionError(400, 'SNMP_COLLECTION_BATCH_TOO_LARGE', `Máximo de ${SNMP_COLLECTION_LIMITS.maxBatchSize} interfaces por lote.`);
    }
    const dedup = new Map<string, { interfaceId: string; cadenceSeconds: number | null; note: string | null }>();
    for (const item of items) {
      const interfaceId = String(item.interfaceId ?? '').trim();
      if (!interfaceId) throw new SnmpCollectionError(400, 'SNMP_COLLECTION_REQUEST_INVALID', 'interfaceId obrigatório.');
      const cadence = item.cadenceSeconds === null ? null : this.cadenceOrThrow(item.cadenceSeconds, `targets[${interfaceId}].cadenceSeconds`);
      dedup.set(interfaceId, { interfaceId, cadenceSeconds: cadence, note: this.validateNote(item.note ?? null) });
    }
    const records = [...dedup.values()];
    const known = await this.repository.findInterfaces(records.map((item) => item.interfaceId));
    const knownMap = new Map(known.map((row) => [row.interfaceId, row.deviceId]));
    const unknown = records.filter((item) => !knownMap.has(item.interfaceId)).map((item) => item.interfaceId);
    if (unknown.length) {
      throw new SnmpCollectionError(404, 'SNMP_COLLECTION_INTERFACE_NOT_FOUND', 'Uma ou mais interfaces não existem nesta instalação.', {
        interfaceIds: unknown.slice(0, 20),
      });
    }
    const overrides = new Map<string, number | null>();
    for (const item of records) overrides.set(item.interfaceId, item.cadenceSeconds);
    await this.assertPlanAllowed(await this.prospectiveHosts({ interfaceOverrides: overrides }));

    const existing = new Map((await this.repository.listInterfacePolicies(this.operator)).map((row) => [row.interfaceId, row]));
    let updated = 0;
    let removed = 0;
    let unchanged = 0;
    const toSave: Array<{ interfaceId: string; cadenceSeconds: number | null; note: string | null }> = [];
    for (const item of records) {
      const current = existing.get(item.interfaceId);
      if (item.cadenceSeconds === null) {
        if (!current) {
          unchanged += 1;
          continue;
        }
        removed += 1;
        toSave.push(item);
        continue;
      }
      if (current && current.cadenceSeconds === item.cadenceSeconds && (current.note ?? null) === (item.note ?? null)) {
        unchanged += 1;
        continue;
      }
      updated += 1;
      toSave.push(item);
    }
    if (toSave.length) {
      await this.repository.saveInterfacePolicies(this.operator, toSave, user.id);
      this.audit?.({
        action: 'assign',
        operator: this.operator,
        userId: user.id,
        detail: { updated, removed, unchanged, interfaceIds: toSave.map((item) => item.interfaceId).slice(0, 50) },
      });
    }
    return { operator: this.operator, updated, removed, unchanged, load: await this.estimateCurrent() };
  }

  async setDevicePolicy(
    user: SnmpCollectionUser,
    deviceId: string,
    input: { cadenceSeconds: number | null; note?: string | null },
  ): Promise<SnmpCollectionDeviceView> {
    this.assertAdmin(user, 'configurar');
    const device = await this.repository.getDeviceIdentity(deviceId);
    if (!device) throw new SnmpCollectionError(404, 'SNMP_COLLECTION_DEVICE_NOT_FOUND', 'Equipamento não encontrado.');
    const cadence = input.cadenceSeconds === null ? null : this.cadenceOrThrow(input.cadenceSeconds, 'cadenceSeconds');
    const note = this.validateNote(input.note ?? null);
    await this.assertPlanAllowed(await this.prospectiveHosts({ deviceOverride: { deviceId, cadenceSeconds: cadence } }));
    await this.repository.saveDevicePolicy(this.operator, deviceId, cadence, note, user.id);
    this.audit?.({
      action: 'device',
      operator: this.operator,
      userId: user.id,
      detail: { deviceId, cadenceSeconds: cadence },
    });
    const list = await this.listDevices();
    const view = list.devices.find((item) => item.deviceId === deviceId);
    if (!view) throw new SnmpCollectionError(404, 'SNMP_COLLECTION_DEVICE_NOT_FOUND', 'Equipamento não encontrado.');
    return view;
  }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, numeric));
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, numeric));
}
