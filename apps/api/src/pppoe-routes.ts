import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PPPOE_HISTORY_MAX_ROWS,
  PPPOE_MASKED_FIELDS,
  PPPOE_SESSIONS_DEFAULT_LIMIT,
  PPPOE_SESSIONS_MAX_LIMIT,
  PPPOE_SOURCES,
  PPPOE_SUMMARY_DEFAULT_LIMIT,
  PPPOE_SUMMARY_MAX_LIMIT,
  buildPppoeClassification,
  clampPppoeLimit,
  clampPppoeOffset,
  filterPppoeHosts,
  groupPppoeHistoryBuckets,
  isPppoeReadingFresh,
  maskPppoeSessionIdentifiers,
  pppoeFreshnessRange,
  pppoeFreshnessWindowsSeconds,
  pppoeHistoryWindow,
  pppoePagination,
  pppoeReadingAgeSeconds,
  pppoeSummaryAvailability,
  resolvePppoeDeviceRole,
  summarizePppoeDevices,
  sumPppoeHistoryPoints,
  toPppoeDeviceSummary,
  type AuthUser,
  type HostRecord,
  type PppSource,
  type PppoeDeviceRole,
  type PppoeDeviceSummary,
  type PppoeFreshnessOverrides,
  type PppoeHistoryPeriod,
  type PppoeHistoryResponse,
  type PppoeHistorySeries,
  type PppoeSessionsResponse,
  type PppoeSummaryResponse,
  type PppoeUnavailableReason,
} from '@gmj/shared';
import {
  PppoeHistoryUnavailableError,
  type PppoeHistoryRepository,
} from './infrastructure/pppoe/pppoe-history-repository';
import {
  PppoeRoleSchemaUnavailableError,
  toRoleConfirmation,
  type PppoeRoleAssignments,
  type PppoeRoleRepository,
} from './infrastructure/pppoe/pppoe-role-repository';
import {
  PppoeSessionInventoryUnavailableError,
  type PppoeSessionRepository,
} from './infrastructure/pppoe/pppoe-session-repository';
import type { HostRepository } from './infrastructure/persistence/host-repository';

/**
 * Rotas de consulta PPPoE — estritamente somente leitura, exceto a confirmação
 * explícita de função (`PUT /api/pppoe/devices/:hostId/role`), que é uma ação
 * administrativa auditada e não toca equipamento nem coleta.
 *
 * - `GET /api/pppoe/summary` lê o contador PPP online já gravado no inventário
 *   (`Device.pppOnline`). Nenhuma coleta é disparada.
 * - `GET /api/pppoe/classification` devolve o inventário de função para revisão:
 *   quem está confirmado e quem está UNKNOWN, com as evidências auxiliares.
 * - `GET /api/pppoe/history` lê a série temporal agregada já gravada.
 * - `GET /api/pppoe/sessions` lê o inventário de sessões individuais (indisponível
 *   enquanto não houver coletor real).
 *
 * Classificação: a função PPPoE vem **somente** da confirmação persistida. Sem
 * confirmação o equipamento é UNKNOWN — hostname/model/deviceType/pppSupported
 * são evidência, nunca confirmação. O total padrão soma apenas CONCENTRATOR com
 * leitura válida e atual.
 *
 * Isolamento por operadora: cada operadora roda a sua própria instalação; o
 * parâmetro `operator` existe apenas para recusar explicitamente consulta cruzada.
 */

export interface PppoeRouteDependencies {
  hosts: Pick<HostRepository, 'listHosts' | 'getHost'>;
  sessions: PppoeSessionRepository;
  /** Confirmação de função; `null` desliga a classificação (tudo UNKNOWN). */
  roles: PppoeRoleRepository | null;
  /** `null` quando o histórico está desligado nesta instalação. */
  history?: PppoeHistoryRepository | null;
  /** Rótulo da instalação (IMPLANTAR, SPEEDWAY, VNT, ITOP). */
  operator: string;
  /** Inventário de sessões individuais habilitado nesta instalação. */
  inventoryEnabled: boolean;
  pollIntervalSeconds: number;
  /**
   * Sobrescreve a janela de frescor por fonte (segundos). Ausente usa as janelas
   * padrão; a implantação informa aqui o valor compatível com o seu ciclo de poll.
   */
  freshnessWindows?: PppoeFreshnessOverrides;
  /**
   * Política de autorização da confirmação de função. VIEWER nunca pode e o
   * AION (MCP) não tem caminho até esta rota — o MCP só expõe GET. O padrão
   * abaixo é ADMIN-only; OPERATOR entra apenas se a implantação autorizar.
   */
  canConfirmRole?: (user: AuthUser) => boolean;
  /** Operador autenticado (obrigatório para confirmar função). */
  currentUser?: (request: FastifyRequest) => Promise<AuthUser | null>;
  now?: () => number;
}

/** Padrão conservador: somente ADMIN altera classificação. */
export function defaultCanConfirmRole(user: AuthUser): boolean {
  return user.role === 'ADMIN';
}

const roleEnum = z.enum(['CONCENTRATOR', 'OTHER', 'UNKNOWN', 'ALL']);
const operatorSchema = z.string().trim().max(40).optional();

const summaryQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  vendor: z.string().trim().max(80).optional(),
  site: z.string().trim().max(120).optional(),
  source: z.enum(['SNMP_HUAWEI', 'SNMP_MIKROTIK', 'SNMP_JUNIPER']).optional(),
  onlySupported: z.enum(['true', 'false']).default('true'),
  role: roleEnum.default('CONCENTRATOR'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PPPOE_SUMMARY_MAX_LIMIT)
    .default(PPPOE_SUMMARY_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
  operator: operatorSchema,
});

const historyQuerySchema = z.object({
  deviceId: z.string().trim().min(1).max(64).optional(),
  period: z.enum(['6h', '24h', '7d', '30d']).default('24h'),
  role: roleEnum.default('CONCENTRATOR'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  operator: operatorSchema,
});

const sessionsQuerySchema = z.object({
  q: z.string().trim().min(2).max(120).optional(),
  hostId: z.string().trim().min(1).max(64).optional(),
  state: z.string().trim().min(1).max(40).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PPPOE_SESSIONS_MAX_LIMIT)
    .default(PPPOE_SESSIONS_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
  operator: operatorSchema,
});

const classificationQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: roleEnum.default('UNKNOWN'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  operator: operatorSchema,
});

const roleParams = z.object({ hostId: z.string().trim().min(1).max(64) });

const roleBodySchema = z.object({
  role: z.enum(['CONCENTRATOR', 'OTHER', 'UNKNOWN']),
  evidence: z.string().trim().max(500).optional(),
});

function operatorMismatch(requested: string | undefined, scope: string): boolean {
  if (!requested) return false;
  return requested.trim().toUpperCase() !== scope.trim().toUpperCase();
}

function scopeViolation(reply: FastifyReply, scope: string): FastifyReply {
  return reply.code(409).send({
    code: 'OPERATOR_SCOPE_VIOLATION',
    message: `Esta instalação atende apenas a operadora ${scope}`,
  });
}

interface ResolvedHosts {
  devices: PppoeDeviceSummary[];
  roleByHostId: Map<string, PppoeDeviceRole>;
  roleSchemaReady: boolean;
  confirmedConcentrators: number;
}

/**
 * Resolve a função de todos os hosts do inventário de uma vez. Uma única leitura
 * de confirmações por requisição; sem tabela, todos ficam UNKNOWN.
 */
function resolveHosts(
  hosts: HostRecord[],
  assignments: PppoeRoleAssignments,
  at: number,
  freshnessWindows?: PppoeFreshnessOverrides,
): ResolvedHosts {
  const roleByHostId = new Map<string, PppoeDeviceRole>();
  let confirmedConcentrators = 0;
  const devices = hosts.map((host) => {
    const confirmation = toRoleConfirmation(assignments.assignments.get(host.id));
    const resolution = resolvePppoeDeviceRole(host, confirmation, assignments.schemaReady);
    roleByHostId.set(host.id, resolution.role);
    if (resolution.role === 'CONCENTRATOR') confirmedConcentrators += 1;
    return toPppoeDeviceSummary(host, resolution, at, freshnessWindows);
  });
  return {
    devices,
    roleByHostId,
    roleSchemaReady: assignments.schemaReady,
    confirmedConcentrators,
  };
}

export function registerPppoeRoutes(
  app: FastifyInstance,
  dependencies: PppoeRouteDependencies,
): void {
  const { hosts, sessions, operator, inventoryEnabled, pollIntervalSeconds, freshnessWindows } =
    dependencies;
  const freshnessWindowsSeconds = pppoeFreshnessWindowsSeconds(freshnessWindows);
  const roles = dependencies.roles;
  const history = dependencies.history ?? null;
  const currentUser = dependencies.currentUser;
  const canConfirmRole = dependencies.canConfirmRole ?? defaultCanConfirmRole;
  const now = dependencies.now ?? Date.now;

  const loadAssignments = async (): Promise<PppoeRoleAssignments> =>
    roles ? roles.listAssignments() : { assignments: new Map(), schemaReady: false };

  app.get('/api/pppoe/summary', async (request, reply) => {
    const query = summaryQuerySchema.parse(request.query);
    if (operatorMismatch(query.operator, operator)) return scopeViolation(reply, operator);

    const generatedAt = now();
    const all = await hosts.listHosts();
    const resolved = resolveHosts(all, await loadAssignments(), generatedAt, freshnessWindows);
    const baseFilter = {
      ...(query.q ? { q: query.q } : {}),
      ...(query.vendor ? { vendor: query.vendor } : {}),
      ...(query.site ? { site: query.site } : {}),
      ...(query.source ? { source: query.source as PppSource } : {}),
      onlySupported: query.onlySupported !== 'false',
    };
    // Totais descrevem o inventário filtrado SEM o recorte de papel, para que
    // `onlineUnknown`/`onlineOther` existam e o total de CONCENTRATOR seja
    // estável em qualquer visão. O recorte de papel vale para a lista/página.
    const totalsHosts = filterPppoeHosts(all, {
      ...baseFilter,
      role: 'ALL',
      roleByHostId: resolved.roleByHostId,
    });
    const totalsIds = new Set(totalsHosts.map((host) => host.id));
    const totalsDevices = resolved.devices.filter((device) => totalsIds.has(device.hostId));
    const scopedHosts = filterPppoeHosts(all, {
      ...baseFilter,
      role: query.role,
      roleByHostId: resolved.roleByHostId,
    });
    const inScope = new Set(scopedHosts.map((host) => host.id));
    const devices = resolved.devices.filter((device) => inScope.has(device.hostId));
    const limit = clampPppoeLimit(
      query.limit,
      PPPOE_SUMMARY_DEFAULT_LIMIT,
      PPPOE_SUMMARY_MAX_LIMIT,
    );
    const offset = clampPppoeOffset(query.offset);
    const page = devices.slice(offset, offset + limit);

    const response: PppoeSummaryResponse = {
      ...pppoeSummaryAvailability({
        pppCapableDevices: all.filter((host) => host.pppSupported).length,
        roleSchemaReady: resolved.roleSchemaReady,
        confirmedConcentrators: resolved.confirmedConcentrators,
        scopedDevices: devices,
      }),
      operator,
      readOnly: true,
      generatedAt: new Date(generatedAt).toISOString(),
      role: query.role,
      classification: buildPppoeClassification(resolved.devices, resolved.roleSchemaReady),
      collection: {
        source: 'SNMP',
        pollIntervalSeconds,
        freshnessWindowSeconds: freshnessWindowsSeconds.SNMP_HUAWEI,
        freshnessWindowsSeconds,
        supportedSources: [...PPPOE_SOURCES],
        individualSessions: inventoryEnabled,
      },
      totals: summarizePppoeDevices(totalsDevices),
      freshness: pppoeFreshnessRange(totalsDevices),
      pagination: pppoePagination(limit, offset, page.length, devices.length),
      devices: page,
    };
    return response;
  });

  app.get('/api/pppoe/classification', async (request, reply) => {
    const query = classificationQuerySchema.parse(request.query);
    if (operatorMismatch(query.operator, operator)) return scopeViolation(reply, operator);

    const generatedAt = now();
    const all = await hosts.listHosts();
    const resolved = resolveHosts(all, await loadAssignments(), generatedAt, freshnessWindows);
    const text = query.q?.trim().toLowerCase();
    const matching = resolved.devices.filter((device) => {
      if (query.role !== 'ALL' && device.role !== query.role) return false;
      if (!text) return true;
      return [device.hostname, device.displayName, device.vendor, device.model, device.site]
        .join(' ')
        .toLowerCase()
        .includes(text);
    });
    const limit = clampPppoeLimit(query.limit, 50, 200);
    const offset = clampPppoeOffset(query.offset);
    const page = matching.slice(offset, offset + limit);
    return {
      operator,
      readOnly: true as const,
      generatedAt: new Date(generatedAt).toISOString(),
      role: query.role,
      classification: buildPppoeClassification(resolved.devices, resolved.roleSchemaReady),
      pagination: pppoePagination(limit, offset, page.length, matching.length),
      devices: page,
    };
  });

  app.get('/api/pppoe/history', async (request, reply) => {
    const query = historyQuerySchema.parse(request.query);
    if (operatorMismatch(query.operator, operator)) return scopeViolation(reply, operator);

    const generatedAt = now();
    const { from, to, bucketSeconds } = pppoeHistoryWindow(query.period, generatedAt);
    const limit = clampPppoeLimit(query.limit, 20, 50);
    const offset = clampPppoeOffset(query.offset);
    const base = {
      operator,
      readOnly: true as const,
      generatedAt: new Date(generatedAt).toISOString(),
      scope: query.deviceId ? ('DEVICE' as const) : ('FLEET' as const),
      role: query.role,
      period: query.period as PppoeHistoryPeriod,
      bucketSeconds,
      from: from.toISOString(),
      to: to.toISOString(),
      truncated: false,
    };

    const unavailable = (reason: PppoeHistoryResponse['reason']): PppoeHistoryResponse => ({
      ...base,
      available: false,
      reason,
      series: [],
      pagination: pppoePagination(limit, offset, 0, 0),
    });

    if (!history) return unavailable('HISTORY_DISABLED');

    const all = await hosts.listHosts();
    const resolved = resolveHosts(all, await loadAssignments(), generatedAt, freshnessWindows);
    const capable = filterPppoeHosts(all, {
      role: query.role,
      roleByHostId: resolved.roleByHostId,
      onlySupported: true,
    });
    const scoped = query.deviceId
      ? capable.filter((host) => host.id === query.deviceId)
      : capable;
    if (scoped.length === 0) return unavailable('NO_MATCH');

    // A série de frota precisa de todos os BNGs do escopo; a paginação limita
    // apenas quantas séries por device são devolvidas.
    const allIds = scoped.map((host) => host.id);
    let read;
    try {
      read = await history.readBuckets({
        deviceIds: allIds,
        from,
        to,
        maxRows: PPPOE_HISTORY_MAX_ROWS,
      });
    } catch (error) {
      if (error instanceof PppoeHistoryUnavailableError) {
        return unavailable('HISTORY_MIGRATION_PENDING');
      }
      throw error;
    }
    if (read.rows.length === 0) return unavailable('NO_DATA');

    const byDevice = new Map<string, typeof read.rows>();
    for (const row of read.rows) {
      const bucket = byDevice.get(row.deviceId);
      if (bucket) bucket.push(row);
      else byDevice.set(row.deviceId, [row]);
    }

    const ordered = [...scoped].sort((left, right) =>
      left.hostname.localeCompare(right.hostname, 'pt-BR', { numeric: true }),
    );
    // Paginação conta apenas BNGs que têm dado no período: um device sem balde
    // não pode inflar `total` e produzir `hasMore` falso.
    const withData = ordered.filter((host) => byDevice.has(host.id));
    const pageHosts = query.deviceId ? withData : withData.slice(offset, offset + limit);
    const deviceSeries: PppoeHistorySeries[] = pageHosts.map((host) => ({
      hostId: host.id,
      hostname: host.hostname,
      deviceName: host.displayName,
      vendor: host.vendor ?? null,
      model: host.model ?? null,
      site: host.site ?? null,
      pppSource: host.pppSource,
      points: groupPppoeHistoryBuckets(byDevice.get(host.id) ?? [], bucketSeconds),
    }));

    const series: PppoeHistorySeries[] = [];
    if (!query.deviceId) {
      const allSeriesPoints = [...byDevice.values()].map((rows) =>
        groupPppoeHistoryBuckets(rows, bucketSeconds),
      );
      series.push({
        hostId: null,
        hostname: null,
        deviceName: 'FLEET',
        vendor: null,
        model: null,
        site: null,
        pppSource: null,
        points: sumPppoeHistoryPoints(allSeriesPoints),
      });
    }
    series.push(...deviceSeries);

    const response: PppoeHistoryResponse = {
      ...base,
      available: true,
      reason: null,
      truncated: read.truncated,
      series,
      pagination: pppoePagination(
        limit,
        query.deviceId ? 0 : offset,
        deviceSeries.length,
        query.deviceId ? deviceSeries.length : withData.length,
      ),
    };
    return response;
  });

  app.get('/api/pppoe/sessions', async (request, reply) => {
    const query = sessionsQuerySchema.parse(request.query);
    if (operatorMismatch(query.operator, operator)) return scopeViolation(reply, operator);

    const generatedAt = now();
    const limit = clampPppoeLimit(
      query.limit,
      PPPOE_SESSIONS_DEFAULT_LIMIT,
      PPPOE_SESSIONS_MAX_LIMIT,
    );
    const offset = clampPppoeOffset(query.offset);
    const base = {
      operator,
      readOnly: true as const,
      generatedAt: new Date(generatedAt).toISOString(),
      inventory: {
        enabled: inventoryEnabled,
        lastCollectedAt: null,
        lastCollectedAgeSeconds: null,
        maskedFields: [...PPPOE_MASKED_FIELDS],
      },
    };

    const unavailable = (reason: PppoeUnavailableReason): PppoeSessionsResponse => ({
      ...base,
      available: false,
      reason,
      pagination: pppoePagination(limit, offset, 0, 0),
      sessions: [],
    });

    if (!inventoryEnabled) return unavailable('SESSION_INVENTORY_DISABLED');

    try {
      const page = await sessions.search({
        ...(query.q ? { q: query.q } : {}),
        ...(query.hostId ? { hostId: query.hostId } : {}),
        ...(query.state ? { state: query.state } : {}),
        limit,
        offset,
      });
      const lastCollectedAt = page.lastCollectedAt?.toISOString() ?? null;
      const response: PppoeSessionsResponse = {
        ...base,
        available: true,
        reason: null,
        inventory: {
          ...base.inventory,
          lastCollectedAt,
          lastCollectedAgeSeconds: pppoeReadingAgeSeconds(lastCollectedAt, generatedAt),
        },
        pagination: pppoePagination(limit, offset, page.rows.length, page.total),
        sessions: page.rows.map((row) => ({
          sessionId: row.sessionHandle,
          hostId: row.deviceId,
          hostname: row.hostname,
          deviceName: row.deviceName,
          state: row.state,
          clientType: row.clientType,
          ...maskPppoeSessionIdentifiers(row),
          upSince: row.upSince?.toISOString() ?? null,
          firstSeenAt: row.firstSeenAt.toISOString(),
          lastSeenAt: row.lastSeenAt.toISOString(),
          collectedAt: row.collectedAt.toISOString(),
          fresh: isPppoeReadingFresh(row.collectedAt.toISOString(), generatedAt),
        })),
      };
      return response;
    } catch (error) {
      if (error instanceof PppoeSessionInventoryUnavailableError) {
        return unavailable('SESSION_INVENTORY_MIGRATION_PENDING');
      }
      throw error;
    }
  });

  /**
   * Confirmação explícita e auditável. Não dispara coleta e não toca equipamento:
   * grava a decisão do operador (quem, quando, com qual justificativa) e o evento.
   * `role=UNKNOWN` remove a confirmação e devolve o equipamento à fila de decisão.
   */
  app.put('/api/pppoe/devices/:hostId/role', async (request, reply) => {
    const { hostId } = roleParams.parse(request.params);
    const body = roleBodySchema.parse(request.body);
    const user = (await currentUser?.(request)) ?? null;
    if (!user) return reply.code(401).send({ message: 'Não autenticado' });
    if (user.role === 'VIEWER' || !canConfirmRole(user)) {
      return reply.code(403).send({
        code: 'ROLE_FORBIDDEN',
        message: 'Sem permissão para alterar a classificação PPPoE',
      });
    }
    if (!roles) {
      return reply.code(503).send({
        code: 'ROLE_SCHEMA_UNAVAILABLE',
        message: 'Classificação de função PPPoE não configurada nesta instalação',
      });
    }

    const host = await hosts.getHost(hostId).catch(() => null);
    if (!host) return reply.code(404).send({ message: 'Equipamento não encontrado' });

    try {
      if (body.role === 'UNKNOWN') {
        await roles.clear(hostId, user.id, body.evidence ?? null);
        return {
          operator,
          readOnly: false,
          hostId,
          hostname: host.hostname,
          role: 'UNKNOWN',
          roleDecision: 'PENDING',
          confirmation: null,
        };
      }
      const assignment = await roles.confirm({
        deviceId: hostId,
        role: body.role,
        confirmedBy: user.id,
        evidence: body.evidence ?? null,
      });
      return {
        operator,
        readOnly: false,
        hostId,
        hostname: host.hostname,
        role: assignment.role,
        roleDecision: 'CONFIRMED',
        confirmation: toRoleConfirmation(assignment),
      };
    } catch (error) {
      if (error instanceof PppoeRoleSchemaUnavailableError) {
        return reply.code(409).send({
          code: 'ROLE_SCHEMA_PENDING',
          message: error.message,
        });
      }
      throw error;
    }
  });
}
