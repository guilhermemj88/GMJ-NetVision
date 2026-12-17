/**
 * Conversão assistida de agregações existentes em interfaces virtuais reutilizáveis.
 *
 * - Nunca converte automaticamente: candidatos são apenas sugestões; `apply` exige confirmação explícita.
 * - Valida a equivalência numérica (RX/TX) entre a agregação atual e a interface virtual antes de tocar nos dashboards.
 * - Reutiliza interface virtual ativa com a mesma composição (evita duplicatas).
 * - Preserva título, descrição, grid, seção, período, atualização, cores/fieldConfig e demais propriedades do painel.
 */
import {
  alignChartBucket,
  chooseChartBucketSeconds,
  convertPanelAggregatesToVirtual,
  historyBucketOrigin,
  suggestVirtualInterfaceName,
  VIRTUAL_INTERFACE_LIMITS,
  virtualMembersKey,
  virtualProviderPriority,
  type ChartDashboardDefinition,
  type ChartDashboardRecord,
  type ChartPanelDefinition,
  type VirtualInterfaceConversionApplyResponse,
  type VirtualInterfaceConversionCandidate,
  type VirtualInterfaceConversionValidation,
  type VirtualInterfaceMemberSnapshot,
} from '@gmj/shared';
import type { ChartDashboardService, ChartDashboardUser } from '../chart-dashboards/chart-dashboard-service';
import type { ChartInventory, InterfaceTarget } from '../charts/chart-source';
import type { ChartQueryService, NormalizedChartRequest } from '../charts/chart-query-service';
import type { VirtualInterfaceService, VirtualInterfaceUser } from './virtual-interface-service';

export interface VirtualInterfaceConversionServiceOptions {
  operator: string;
  dashboards: ChartDashboardService;
  virtualInterfaces: VirtualInterfaceService;
  inventory: ChartInventory;
  query: ChartQueryService;
  now?: () => number;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export interface VirtualInterfaceConversionApplyInput {
  candidateKey: string;
  confirm: boolean;
  virtualInterfaceId?: string;
  name?: string;
  description?: string | null;
  cadenceMode?: 'AUTO' | 'MANUAL';
  cadenceSeconds?: number;
  dashboardIds?: string[];
}

export class VirtualInterfaceConversionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'VirtualInterfaceConversionError';
  }
}

const VALIDATION_SPAN_MS = 6 * 3_600_000;
const VALIDATION_MAX_DATA_POINTS = 1000;
const HOUR_MS = 3_600_000;

/**
 * Reagrupa os buckets da pré-visualização (cadência virtual, ex.: 380 s) no MESMO
 * bucket que a consulta de gráfico usa para a interface virtual já persistida
 * (`date_bin(bucketMs, timestamp, historyBucketOrigin(0))`). Sem isso, o validate
 * compara 380 s contra 60 s e o apply revalida a série armazenada em 600 s,
 * produzindo resultados divergentes para o mesmo candidato.
 */
export function previewPointsForValidation(
  buckets: ReadonlyArray<{ bucketStart: number; rxBps: number; txBps: number }>,
  fromMs: number,
  toMs: number,
  cadenceSeconds: number,
): { rx: Array<[number, number]>; tx: Array<[number, number]> } {
  const bucketMs = chooseChartBucketSeconds(toMs - fromMs, VALIDATION_MAX_DATA_POINTS, {
    minBucketSeconds: Math.max(1, Math.round(cadenceSeconds)),
  }) * 1000;
  const originMs = historyBucketOrigin(0);
  const groups = new Map<number, { rxSum: number; txSum: number; count: number }>();
  for (const bucket of buckets) {
    if (bucket.bucketStart < fromMs || bucket.bucketStart >= toMs) continue;
    if (!Number.isFinite(bucket.rxBps) || !Number.isFinite(bucket.txBps)) continue;
    const aligned = alignChartBucket(bucket.bucketStart, bucketMs, originMs);
    const current = groups.get(aligned) ?? { rxSum: 0, txSum: 0, count: 0 };
    current.rxSum += bucket.rxBps;
    current.txSum += bucket.txBps;
    current.count += 1;
    groups.set(aligned, current);
  }
  const rx: Array<[number, number]> = [];
  const tx: Array<[number, number]> = [];
  for (const [timestamp, value] of [...groups.entries()].sort((left, right) => left[0] - right[0])) {
    rx.push([timestamp, value.rxSum / value.count]);
    tx.push([timestamp, value.txSum / value.count]);
  }
  return { rx, tx };
}

interface GroupedAggregate {
  membersKey: string;
  memberIds: string[];
  panels: VirtualInterfaceConversionCandidate['panels'];
  panelTitles: string[];
  legends: string[];
  dashboardIds: Set<string>;
  texts: string[];
}

function assertAdmin(user: VirtualInterfaceUser): void {
  if (user.role !== 'ADMIN') throw new VirtualInterfaceConversionError(403, 'CHARTS_FORBIDDEN', 'Apenas ADMIN pode converter agregações em interfaces virtuais.');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Falha desconhecida';
}

export class VirtualInterfaceConversionService {
  private readonly operator: string;
  private readonly dashboards: ChartDashboardService;
  private readonly virtualInterfaces: VirtualInterfaceService;
  private readonly inventory: ChartInventory;
  private readonly query: ChartQueryService;
  private readonly now: () => number;
  private readonly log: (message: string, context: Record<string, unknown>) => void;

  constructor(options: VirtualInterfaceConversionServiceOptions) {
    this.operator = options.operator;
    this.dashboards = options.dashboards;
    this.virtualInterfaces = options.virtualInterfaces;
    this.inventory = options.inventory;
    this.query = options.query;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  private dashboardUser(user: VirtualInterfaceUser): ChartDashboardUser {
    return { id: user.id, role: user.role, ...(user.name !== undefined ? { name: user.name } : {}) };
  }

  private async collectGroups(user: VirtualInterfaceUser): Promise<Map<string, GroupedAggregate>> {
    const groups = new Map<string, GroupedAggregate>();
    const list = await this.dashboards.list(this.dashboardUser(user));
    for (const summary of list.dashboards) {
      let record: ChartDashboardRecord;
      try {
        record = await this.dashboards.get(this.dashboardUser(user), summary.id);
      } catch (error) {
        this.log('dashboard ignorado ao procurar agregações conversíveis', { dashboardId: summary.id, error: error instanceof Error ? error.name : 'unknown' });
        continue;
      }
      const definition = record.definition;
      for (const panel of definition.panels) {
        for (const aggregate of panel.aggregates ?? []) {
          const memberIds = [...new Set(aggregate.sources.map((source) => source.interfaceId).filter(Boolean))].sort();
          if (memberIds.length === 0) continue;
          const membersKey = virtualMembersKey(memberIds);
          let group = groups.get(membersKey);
          if (!group) {
            group = {
              membersKey,
              memberIds,
              panels: [],
              panelTitles: [],
              legends: [],
              dashboardIds: new Set(),
              texts: [],
            };
            groups.set(membersKey, group);
          }
          const virtualMetric = aggregate.metric === 'interface.traffic.tx_bps' ? 'virtual_interface.traffic.tx_bps' : 'virtual_interface.traffic.rx_bps';
          group.panels.push({
            dashboardId: record.id,
            dashboardTitle: record.title,
            panelId: panel.id,
            panelTitle: panel.title,
            aggregateRefId: aggregate.refId,
            metric: virtualMetric,
            legend: aggregate.legend ?? null,
            reducer: aggregate.reducer ?? null,
          });
          group.panelTitles.push(panel.title);
          if (aggregate.legend) group.legends.push(aggregate.legend);
          group.texts.push(record.title, panel.title, aggregate.legend ?? '');
          group.dashboardIds.add(record.id);
        }
      }
    }
    return groups;
  }

  async candidates(user: VirtualInterfaceUser): Promise<{ operator: string; candidates: VirtualInterfaceConversionCandidate[] }> {
    assertAdmin(user);
    const groups = await this.collectGroups(user);
    const candidates: VirtualInterfaceConversionCandidate[] = [];
    for (const group of groups.values()) {
      const members: VirtualInterfaceMemberSnapshot[] = [];
      let missing = false;
      for (let index = 0; index < group.memberIds.length; index += 1) {
        const iface: InterfaceTarget | null = await this.inventory.getInterface(group.memberIds[index]!);
        if (!iface) {
          missing = true;
          break;
        }
        members.push({
          interfaceId: iface.id,
          deviceId: iface.deviceId,
          hostname: iface.hostname,
          interfaceName: iface.name,
          alias: iface.alias,
          description: iface.description ?? null,
          order: index,
        });
      }
      if (missing) continue;
      const priority = virtualProviderPriority(group.texts.join(' '));
      const suggestedName = suggestVirtualInterfaceName({
        provider: priority.provider,
        panelTitles: group.panelTitles,
        legends: group.legends,
        memberIds: group.memberIds,
      });
      const existing = await this.virtualInterfaces.findActiveByMembersKey(group.membersKey);
      candidates.push({
        key: group.membersKey,
        membersKey: group.membersKey,
        memberIds: group.memberIds,
        members,
        suggestedName,
        priority: priority.priority,
        priorityProvider: priority.provider,
        panels: group.panels,
        dashboardCount: group.dashboardIds.size,
        panelCount: group.panels.length,
        existingVirtualInterface: existing,
      });
    }
    const providerRank = (provider: string | null): number => {
      const order = ['TUDDO', 'CIRION', 'SEABORN', 'COMPUTIZE', 'NETFLIX'];
      const index = provider ? order.indexOf(provider) : -1;
      return index === -1 ? order.length : index;
    };
    candidates.sort(
      (left, right) =>
        (left.priority === right.priority ? 0 : left.priority === 'PRIORITY' ? -1 : 1) ||
        providerRank(left.priorityProvider) - providerRank(right.priorityProvider) ||
        right.dashboardCount - left.dashboardCount ||
        right.panelCount - left.panelCount ||
        left.suggestedName.localeCompare(right.suggestedName),
    );
    return { operator: this.operator, candidates };
  }

  private async findCandidate(user: VirtualInterfaceUser, candidateKey: string): Promise<VirtualInterfaceConversionCandidate> {
    const { candidates } = await this.candidates(user);
    const candidate = candidates.find((item) => item.key === candidateKey || item.membersKey === candidateKey);
    if (!candidate) throw new VirtualInterfaceConversionError(404, 'VIRTUAL_CONVERSION_CANDIDATE_NOT_FOUND', 'Agregação candidata não encontrada nos dashboards atuais.');
    return candidate;
  }

  async validate(user: VirtualInterfaceUser, candidateKey: string): Promise<VirtualInterfaceConversionValidation> {
    assertAdmin(user);
    const candidate = await this.findCandidate(user, candidateKey);
    return this.validateCandidate(candidate);
  }

  private async validateCandidate(candidate: VirtualInterfaceConversionCandidate): Promise<VirtualInterfaceConversionValidation> {
    const existing = await this.virtualInterfaces.findActiveByMembersKey(candidate.membersKey);
    const metrics: Array<'RX' | 'TX'> = [];
    if (candidate.panels.some((panel) => panel.metric === 'virtual_interface.traffic.rx_bps')) metrics.push('RX');
    if (candidate.panels.some((panel) => panel.metric === 'virtual_interface.traffic.tx_bps')) metrics.push('TX');
    if (metrics.length === 0) {
      return { ok: false, candidateKey: candidate.key, virtualInterfaceId: existing?.id ?? null, checks: [], message: 'Nenhuma agregação de tráfego RX/TX para validar.' };
    }
    const toMs = Math.floor(this.now() / HOUR_MS) * HOUR_MS;
    const fromMs = toMs - VALIDATION_SPAN_MS;
    const aggregates = metrics.map((side) => ({
      refId: `AGG_${side}`,
      operation: 'sum' as const,
      metric: side === 'RX' ? ('interface.traffic.rx_bps' as const) : ('interface.traffic.tx_bps' as const),
      sources: candidate.memberIds.map((interfaceId) => ({ interfaceId })),
      reducer: 'avg' as const,
    }));
    const queries = existing
      ? metrics.map((side) => ({
          refId: `VIRTUAL_${side}`,
          metric: side === 'RX' ? ('virtual_interface.traffic.rx_bps' as const) : ('virtual_interface.traffic.tx_bps' as const),
          target: { virtualInterfaceId: existing.id },
          reducer: 'avg' as const,
        }))
      : [];
    const request: NormalizedChartRequest = {
      fromMs,
      toMs,
      tzOffsetMinutes: 0,
      maxDataPoints: VALIDATION_MAX_DATA_POINTS,
      queries,
      aggregates,
    };
    let aggregateResponse: Awaited<ReturnType<ChartQueryService['query']>>;
    try {
      aggregateResponse = await this.query.query(request);
    } catch (error) {
      return {
        ok: false,
        candidateKey: candidate.key,
        virtualInterfaceId: existing?.id ?? null,
        checks: metrics.map((side) => ({
          metric: side === 'RX' ? 'virtual_interface.traffic.rx_bps' : 'virtual_interface.traffic.tx_bps',
          refId: side,
          status: 'UNAVAILABLE' as const,
          message: `Não foi possível consultar a série atual: ${errorMessage(error)}`,
          pointsCompared: 0,
          maxAbsDifference: null,
        })),
        message: 'Falha ao consultar as séries para validação.',
      };
    }

    let preview: Awaited<ReturnType<VirtualInterfaceService['previewSeries']>> | null = null;
    if (!existing) {
      try {
        // Inclui o bucket de cadência que começa antes de toMs (ele termina depois do
        // limite da hora e existe na série persistida consultada pelo apply).
        preview = await this.virtualInterfaces.previewSeries({
          members: candidate.memberIds.map((interfaceId) => ({ interfaceId })),
          fromMs,
          toMs: toMs + VIRTUAL_INTERFACE_LIMITS.maxAlignmentToleranceMs,
        });
      } catch (error) {
        return {
          ok: false,
          candidateKey: candidate.key,
          virtualInterfaceId: null,
          checks: metrics.map((side) => ({
            metric: side === 'RX' ? 'virtual_interface.traffic.rx_bps' : 'virtual_interface.traffic.tx_bps',
            refId: side,
            status: 'UNAVAILABLE' as const,
            message: `Não foi possível pré-visualizar a interface virtual: ${errorMessage(error)}`,
            pointsCompared: 0,
            maxAbsDifference: null,
          })),
          message: 'Falha ao calcular a pré-visualização da interface virtual.',
        };
      }
    }

    const previewPoints = preview
      ? previewPointsForValidation(preview.buckets, fromMs, toMs, preview.cadenceSeconds)
      : null;
    const checks: VirtualInterfaceConversionValidation['checks'] = [];
    for (const side of metrics) {
      const metric = side === 'RX' ? ('virtual_interface.traffic.rx_bps' as const) : ('virtual_interface.traffic.tx_bps' as const);
      const aggregateResult = aggregateResponse.results.find((result) => result.refId === `AGG_${side}`);
      if (!aggregateResult || aggregateResult.status !== 'OK' || aggregateResult.points.length === 0) {
        checks.push({
          metric,
          refId: side,
          status: aggregateResult?.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'NO_DATA',
          message: aggregateResult?.message ?? 'A agregação atual não tem dados no período de validação.',
          pointsCompared: 0,
          maxAbsDifference: null,
        });
        continue;
      }
      let virtualPoints: Array<[number, number]> = [];
      if (existing) {
        const virtualResult = aggregateResponse.results.find((result) => result.refId === `VIRTUAL_${side}`);
        if (!virtualResult || virtualResult.status !== 'OK' || virtualResult.points.length === 0) {
          checks.push({
            metric,
            refId: side,
            status: virtualResult?.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'NO_DATA',
            message: virtualResult?.message ?? 'A interface virtual ainda não tem amostras no período de validação.',
            pointsCompared: 0,
            maxAbsDifference: null,
          });
          continue;
        }
        virtualPoints = virtualResult.points;
      } else if (previewPoints) {
        virtualPoints = side === 'RX' ? previewPoints.rx : previewPoints.tx;
      }
      if (virtualPoints.length === 0) {
        checks.push({
          metric,
          refId: side,
          status: 'NO_DATA',
          message: 'A interface virtual não tem amostras completas no período de validação.',
          pointsCompared: 0,
          maxAbsDifference: null,
        });
        continue;
      }
      const comparison = compareConversionSeries(virtualPoints, aggregateResult.points, fromMs, toMs);
      checks.push({ metric, refId: side, ...comparison });
    }
    const ok = checks.length > 0 && checks.every((check) => check.status === 'OK');
    const firstIssue = checks.find((check) => check.status !== 'OK');
    return {
      ok,
      candidateKey: candidate.key,
      virtualInterfaceId: existing?.id ?? null,
      checks,
      message: ok ? 'Equivalência validada: a interface virtual reproduz a agregação atual no período de verificação.' : firstIssue?.message ?? 'Equivalência não validada.',
    };
  }

  async apply(user: VirtualInterfaceUser, input: VirtualInterfaceConversionApplyInput): Promise<VirtualInterfaceConversionApplyResponse> {
    assertAdmin(user);
    if (input.confirm !== true) {
      throw new VirtualInterfaceConversionError(400, 'VIRTUAL_CONVERSION_CONFIRM_REQUIRED', 'A conversão exige confirmação explícita (confirm: true).');
    }
    const candidate = await this.findCandidate(user, input.candidateKey);
    const existing = await this.virtualInterfaces.findActiveByMembersKey(candidate.membersKey);
    if (input.virtualInterfaceId && existing?.id !== input.virtualInterfaceId) {
      throw new VirtualInterfaceConversionError(409, 'VIRTUAL_CONVERSION_VIRTUAL_MISMATCH', 'A interface virtual informada não corresponde à composição da agregação candidata.');
    }
    let virtual: Awaited<ReturnType<VirtualInterfaceService['create']>>;
    let createdNew = false;
    if (existing) {
      virtual = await this.virtualInterfaces.get(user, existing.id);
    } else {
      virtual = await this.virtualInterfaces.create(user, {
        name: input.name ?? candidate.suggestedName,
        description: input.description ?? null,
        members: candidate.memberIds.map((interfaceId) => ({ interfaceId })),
        ...(input.cadenceMode !== undefined ? { cadenceMode: input.cadenceMode } : {}),
        ...(input.cadenceSeconds !== undefined ? { cadenceSeconds: input.cadenceSeconds } : {}),
      });
      createdNew = true;
    }

    const validation = await this.validateCandidate(candidate);
    if (!validation.ok) {
      if (createdNew) {
        await this.virtualInterfaces.archive(user, virtual.id, virtual.version).catch((error) => {
          this.log('falha ao arquivar interface virtual após validação reprovada', { virtualInterfaceId: virtual.id, error: error instanceof Error ? error.name : 'unknown' });
        });
      }
      throw new VirtualInterfaceConversionError(422, 'VIRTUAL_CONVERSION_NOT_EQUIVALENT', 'A interface virtual não é equivalente à agregação atual; nenhum dashboard foi alterado.', { validation });
    }

    const dashboardFilter = input.dashboardIds ? new Set(input.dashboardIds) : null;
    const panelIdsByDashboard = new Map<string, Set<string>>();
    for (const panel of candidate.panels) {
      const set = panelIdsByDashboard.get(panel.dashboardId) ?? new Set<string>();
      set.add(panel.panelId);
      panelIdsByDashboard.set(panel.dashboardId, set);
    }
    const updatedDashboards: VirtualInterfaceConversionApplyResponse['updatedDashboards'] = [];
    const skippedDashboards: VirtualInterfaceConversionApplyResponse['skippedDashboards'] = [];
    for (const [dashboardId, panelIds] of panelIdsByDashboard) {
      if (dashboardFilter && !dashboardFilter.has(dashboardId)) continue;
      let record: ChartDashboardRecord;
      try {
        record = await this.dashboards.get(this.dashboardUser(user), dashboardId);
      } catch (error) {
        skippedDashboards.push({ id: dashboardId, title: dashboardId, reason: `Dashboard indisponível: ${errorMessage(error)}` });
        continue;
      }
      if (!record.permissions.canEdit) {
        skippedDashboards.push({ id: record.id, title: record.title, reason: 'Sem permissão para editar este dashboard.' });
        continue;
      }
      let converted = 0;
      const panels: ChartPanelDefinition[] = record.definition.panels.map((panel) => {
        if (!panelIds.has(panel.id)) return panel;
        const result = convertPanelAggregatesToVirtual(panel, virtual.id, candidate.membersKey);
        converted += result.converted;
        return result.panel;
      });
      if (converted === 0) {
        skippedDashboards.push({ id: record.id, title: record.title, reason: 'As agregações já foram convertidas ou não estão mais presentes.' });
        continue;
      }
      const definition: ChartDashboardDefinition = { ...record.definition, panels };
      try {
        const updated = await this.dashboards.update(this.dashboardUser(user), record.id, { version: record.version, definition });
        updatedDashboards.push({ id: updated.id, title: updated.title, version: updated.version, panelsConverted: converted });
      } catch (error) {
        const code = (error as { code?: unknown } | undefined)?.code;
        skippedDashboards.push({ id: record.id, title: record.title, reason: typeof code === 'string' ? `Falha ao salvar (${code})` : `Falha ao salvar: ${errorMessage(error)}` });
      }
    }
    if (updatedDashboards.length === 0) {
      if (createdNew) {
        await this.virtualInterfaces.archive(user, virtual.id, virtual.version).catch(() => undefined);
      }
      throw new VirtualInterfaceConversionError(409, 'VIRTUAL_CONVERSION_NO_DASHBOARDS', 'Nenhum dashboard foi convertido; a interface virtual não foi mantida como ativa.', { skippedDashboards });
    }
    return {
      virtualInterface: existing ? virtual : await this.virtualInterfaces.get(user, virtual.id),
      validation,
      updatedDashboards,
      skippedDashboards,
    };
  }
}

/** Médias por hora cheia: independem da resolução bruta (60 s × 380 s) e absorvem o hold dentro da cadência. */
function hourlyMeans(points: ReadonlyArray<[number, number]>, fromMs: number, toMs: number): Map<number, { sum: number; count: number }> {
  const grouped = new Map<number, { sum: number; count: number }>();
  for (const [t, value] of points) {
    if (!Number.isFinite(t) || !Number.isFinite(value) || t < fromMs || t >= toMs) continue;
    const key = Math.floor(t / HOUR_MS) * HOUR_MS;
    const current = grouped.get(key) ?? { sum: 0, count: 0 };
    current.sum += value;
    current.count += 1;
    grouped.set(key, current);
  }
  return grouped;
}

const EQUIVALENCE_MAX_OVERALL_RELATIVE = 0.05;
const EQUIVALENCE_MAX_HOURLY_RELATIVE = 0.12;

function relativeDiff(left: number, right: number): number {
  const denominator = Math.max(Math.abs(left), Math.abs(right), 1);
  return Math.abs(left - right) / denominator;
}

/**
 * Equivalência numérica entre a agregação atual (resolução de poll, com hold) e a interface virtual
 * (cadência real dos membros): compara médias horárias cheias em vez de exigir igualdade ponto a ponto
 * entre resoluções incomensuráveis. O teto por hora absorve a diferença de alinhamento/cadência; o teto
 * geral impede desvios sistemáticos. Lacunas em qualquer lado reprovam.
 */
export function compareConversionSeries(
  virtualPoints: ReadonlyArray<[number, number]>,
  aggregatePoints: ReadonlyArray<[number, number]>,
  fromMs: number,
  toMs: number,
): Pick<VirtualInterfaceConversionValidation['checks'][number], 'status' | 'message' | 'pointsCompared' | 'maxAbsDifference'> {
  const virtualHours = hourlyMeans(virtualPoints, fromMs, toMs);
  const aggregateHours = hourlyMeans(aggregatePoints, fromMs, toMs);
  if (virtualHours.size === 0 || aggregateHours.size === 0) {
    return { status: 'NO_DATA', message: 'As séries não têm dados no período de validação.', pointsCompared: 0, maxAbsDifference: null };
  }
  const keys = [...new Set([...virtualHours.keys(), ...aggregateHours.keys()])].sort((left, right) => left - right);
  let pointsCompared = 0;
  let missing = 0;
  let mismatched = 0;
  let maxHourlyRelative = 0;
  let maxAbsDifference = 0;
  let virtualSum = 0;
  let aggregateSum = 0;
  for (const key of keys) {
    const virtualHour = virtualHours.get(key);
    const aggregateHour = aggregateHours.get(key);
    if (!virtualHour || !aggregateHour) {
      missing += 1;
      continue;
    }
    const left = virtualHour.sum / virtualHour.count;
    const right = aggregateHour.sum / aggregateHour.count;
    pointsCompared += 1;
    virtualSum += left;
    aggregateSum += right;
    const absDifference = Math.abs(left - right);
    if (absDifference > maxAbsDifference) maxAbsDifference = absDifference;
    const relative = relativeDiff(left, right);
    if (relative > maxHourlyRelative) maxHourlyRelative = relative;
    if (relative > EQUIVALENCE_MAX_HOURLY_RELATIVE) mismatched += 1;
  }
  if (pointsCompared === 0) {
    return { status: 'NO_DATA', message: 'As séries não têm horas coincidentes no período de validação.', pointsCompared: 0, maxAbsDifference: null };
  }
  const overallRelative = relativeDiff(virtualSum / pointsCompared, aggregateSum / pointsCompared);
  const pct = (value: number): string => `${(value * 100).toFixed(2).replace('.', ',')}%`;
  const summary = `${pointsCompared} hora(s) completa(s) comparada(s): diferença média ${pct(overallRelative)}, máxima por hora ${pct(maxHourlyRelative)} (limites ${pct(EQUIVALENCE_MAX_OVERALL_RELATIVE)} / ${pct(EQUIVALENCE_MAX_HOURLY_RELATIVE)}).`;
  if (missing > 0) {
    return {
      status: 'MISMATCH',
      message: `${missing} hora(s) com dados em apenas uma das séries; ${summary}`,
      pointsCompared,
      maxAbsDifference,
    };
  }
  if (mismatched > 0 || overallRelative > EQUIVALENCE_MAX_OVERALL_RELATIVE) {
    return {
      status: 'MISMATCH',
      message: `${mismatched} hora(s) acima do limite por hora; ${summary}`,
      pointsCompared,
      maxAbsDifference,
    };
  }
  return {
    status: 'OK',
    message: `Equivalência validada: ${summary}`,
    pointsCompared,
    maxAbsDifference,
  };
}
