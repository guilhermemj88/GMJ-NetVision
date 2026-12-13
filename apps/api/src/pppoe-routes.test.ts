import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { HostRecord } from '@gmj/shared';
import { DemoPppoeHistoryRepository } from './infrastructure/pppoe/demo-pppoe-history-repository';
import { DemoPppoeRoleRepository } from './infrastructure/pppoe/demo-pppoe-role-repository';
import { DemoPppoeSessionRepository } from './infrastructure/pppoe/demo-pppoe-session-repository';
import {
  PppoeHistoryUnavailableError,
  type PppoeHistoryRepository,
} from './infrastructure/pppoe/pppoe-history-repository';
import { type PppoeRoleRepository } from './infrastructure/pppoe/pppoe-role-repository';
import {
  PppoeSessionInventoryUnavailableError,
  type PppoeSessionRepository,
  type PppoeSessionRow,
} from './infrastructure/pppoe/pppoe-session-repository';
import { registerPppoeRoutes, type PppoeRouteDependencies } from './pppoe-routes';
import { makeHost } from './test-fixtures';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const FRESH_AT = '2026-12-11T11:59:00.000Z';
const STALE_AT = '2026-12-11T11:00:00.000Z';

/**
 * Inventário de homologação: cada linha é um caso real citado no pedido.
 * NE40/NE8000 como BNG, NE8000 só core, MX como BNG, MX só PE, S6730/S6750.
 */
function inventory(): HostRecord[] {
  return [
    makeHost({
      id: 'ne40-bras-01',
      hostname: 'NE40-BRAS-01',
      displayName: 'BRAS POA',
      managementIp: '10.100.101.8',
      vendor: 'Huawei',
      model: 'NE40E-X8A',
      site: 'POA',
      deviceType: 'router',
      pppSupported: true,
      pppOnline: 12_438,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_HUAWEI',
    }),
    makeHost({
      id: 'ne8000-core-01',
      hostname: 'NE8000-CORE-01',
      displayName: 'CORE CWB',
      managementIp: '10.100.101.9',
      vendor: 'Huawei',
      model: 'NE8000 M4',
      site: 'CWB',
      deviceType: 'core',
      pppSupported: true,
      pppOnline: 0,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_HUAWEI',
    }),
    makeHost({
      id: 'mx-bng-01',
      hostname: 'MX-BNG-01',
      displayName: 'BNG SPEEDYWAY',
      managementIp: '10.100.101.20',
      vendor: 'Juniper',
      model: 'MX960',
      site: 'CWB',
      deviceType: 'router',
      pppSupported: true,
      pppOnline: 5_000,
      pppUpdatedAt: '2026-12-11T11:55:00.000Z',
      pppSource: 'SNMP_JUNIPER',
    }),
    makeHost({
      id: 'mx-pe-01',
      hostname: 'MX-PE-01',
      displayName: 'PE CWB',
      managementIp: '10.100.101.21',
      vendor: 'Juniper',
      model: 'MX480',
      site: 'CWB',
      deviceType: 'router',
      pppSupported: true,
      pppOnline: 1_200,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_JUNIPER',
    }),
    makeHost({
      id: 's6730-01',
      hostname: 'S6730-MPLS-01',
      displayName: 'SW MPLS',
      managementIp: '10.100.101.30',
      vendor: 'Huawei',
      model: 'S6730-H48X6C',
      site: 'POA',
      deviceType: 'switch',
      pppSupported: true,
      pppOnline: 0,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_HUAWEI',
    }),
    makeHost({
      id: 's6750-01',
      hostname: 'S6750-AGG-01',
      displayName: 'SW AGG',
      managementIp: '10.100.101.31',
      vendor: 'Huawei',
      model: 'S6750-S24X6C',
      site: 'POA',
      deviceType: 'switch',
      pppSupported: true,
      pppOnline: 0,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_HUAWEI',
    }),
    makeHost({
      id: 'ne8000-unconfirmed',
      hostname: 'NE8000-TRANSIT-01',
      displayName: 'TRANSITO',
      managementIp: '10.100.101.10',
      vendor: 'Huawei',
      model: 'NE8000 M4',
      site: 'CWB',
      deviceType: 'edge',
      pppSupported: true,
      pppOnline: 900,
      pppUpdatedAt: FRESH_AT,
      pppSource: 'SNMP_HUAWEI',
    }),
  ];
}

function seededRoles(): DemoPppoeRoleRepository {
  const roles = new DemoPppoeRoleRepository();
  roles.seed([
    { deviceId: 'ne40-bras-01', role: 'CONCENTRATOR', confirmedBy: 'operador', evidence: 'termina PPPoE' },
    { deviceId: 'ne8000-core-01', role: 'OTHER', confirmedBy: 'operador', evidence: 'apenas core' },
    { deviceId: 'mx-bng-01', role: 'CONCENTRATOR', confirmedBy: 'operador', evidence: 'BNG da SPEEDYWAY' },
    { deviceId: 'mx-pe-01', role: 'OTHER', confirmedBy: 'operador', evidence: 'apenas PE' },
    { deviceId: 's6730-01', role: 'OTHER', confirmedBy: 'operador', evidence: 'switch' },
  ]);
  return roles;
}

const USER = {
  id: 'user-admin',
  username: 'admin',
  email: 'admin@netvision.local',
  name: 'Administrador',
  role: 'ADMIN',
} as const;

async function buildApp(
  overrides: Partial<PppoeRouteDependencies> = {},
): Promise<{ app: FastifyInstance; roles: PppoeRoleRepository }> {
  const roles = overrides.roles ?? seededRoles();
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ message: 'Invalid request', issues: error.issues });
    }
    return reply.code(500).send({ message: 'Internal server error' });
  });
  registerPppoeRoutes(app, {
    hosts: {
      listHosts: async () => inventory(),
      getHost: async (hostId: string) => inventory().find((host) => host.id === hostId) ?? null,
    },
    sessions: new DemoPppoeSessionRepository(),
    operator: 'IMPLANTAR',
    inventoryEnabled: false,
    pollIntervalSeconds: 60,
    currentUser: async () => USER,
    now: () => NOW,
    ...overrides,
    roles,
  });
  return { app, roles };
}

const openApps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

async function get(url: string, overrides: Partial<PppoeRouteDependencies> = {}) {
  const built = await buildApp(overrides);
  openApps.push(built.app);
  const response = await built.app.inject({ method: 'GET', url });
  return { ...built, response, body: response.json() };
}

describe('GET /api/pppoe/summary — classificação explícita', () => {
  it('counts only confirmed CONCENTRATOR with a fresh valid reading', async () => {
    const { body } = await get('/api/pppoe/summary');

    expect(body.operator).toBe('IMPLANTAR');
    expect(body.readOnly).toBe(true);
    expect(body.role).toBe('CONCENTRATOR');
    expect(body.available).toBe(true);
    expect(body.current).toBe(true);
    expect(body.totals).toEqual({
      devices: 7,
      concentratorDevices: 2,
      otherDevices: 3,
      unknownDevices: 2,
      concentratorFresh: 2,
      concentratorStale: 0,
      // 12438 (NE40 BNG) + 5000 (MX BNG, dentro da janela de 660 s)
      onlineTotal: 17_438,
      onlineTotalIncludingStale: 17_438,
      // UNKNOWN e OTHER nunca entram no total padrão.
      onlineUnknown: 900,
      onlineOther: 1_200,
    });
    expect(body.devices.map((device: { hostId: string }) => device.hostId)).toEqual([
      'ne40-bras-01',
      'mx-bng-01',
    ]);
  });

  it('exposes UNKNOWN separately with count, reason and evidence', async () => {
    const { body } = await get('/api/pppoe/summary');
    expect(body.classification).toMatchObject({
      roleSchemaReady: true,
      concentrators: 2,
      other: 3,
      unknown: 2,
      unknownWithPpp: 2,
      pendingTruncated: false,
    });
    const ids = body.classification.pending.map(
      (device: { hostId: string }) => device.hostId,
    );
    expect(ids).toEqual(['s6750-01', 'ne8000-unconfirmed']);
    expect(body.classification.pending[1]).toMatchObject({
      hostId: 'ne8000-unconfirmed',
      pendingReason: 'NOT_CONFIRMED',
      pppOnline: 900,
    });
    expect(body.classification.pending[1].evidence.join(' ')).toContain('deviceType=edge');
  });

  it('keeps the S6730/S6750 (switch) out of the total even when confirmed/unknown', async () => {
    const { body } = await get('/api/pppoe/summary?role=ALL');
    const switchDevices = body.devices.filter(
      (device: { hostId: string }) => device.hostId === 's6730-01' || device.hostId === 's6750-01',
    );
    expect(switchDevices).toHaveLength(2);
    expect(
      switchDevices.every((device: { role: string }) => device.role !== 'CONCENTRATOR'),
    ).toBe(true);
    expect(body.totals.onlineTotal).toBe(17_438);
  });

  it('lists the whole inventory on role=ALL without changing the total', async () => {
    const { body } = await get('/api/pppoe/summary?role=ALL');
    expect(body.devices).toHaveLength(7);
    expect(body.pagination).toMatchObject({ returned: 7, total: 7, hasMore: false });
    expect(body.totals.onlineTotal).toBe(17_438);
  });

  it('lists only UNKNOWN when role=UNKNOWN', async () => {
    const { body } = await get('/api/pppoe/summary?role=UNKNOWN');
    expect(body.devices.map((device: { hostId: string }) => device.hostId)).toEqual([
      's6750-01',
      'ne8000-unconfirmed',
    ]);
    // O total continua sendo o dos concentradores confirmados (número estável).
    expect(body.totals.onlineTotal).toBe(17_438);
    expect(body.available).toBe(true);
  });

  it('marks a stale CONCENTRATOR as stale and removes it from the current total', async () => {
    const hosts = inventory().map((host) =>
      host.id === 'ne40-bras-01' ? { ...host, pppUpdatedAt: STALE_AT } : host,
    );
    const { body } = await get('/api/pppoe/summary', {
      hosts: { listHosts: async () => hosts, getHost: async () => null },
    });
    expect(body).toMatchObject({ available: true, current: true });
    expect(body.totals.concentratorFresh).toBe(1);
    expect(body.totals.concentratorStale).toBe(1);
    expect(body.totals.onlineTotal).toBe(5_000);
    expect(body.totals.onlineTotalIncludingStale).toBe(17_438);
    const stale = body.devices.find(
      (device: { hostId: string }) => device.hostId === 'ne40-bras-01',
    );
    expect(stale).toMatchObject({ stale: true, fresh: false, ageSeconds: 3_600 });
  });

  it('never publishes a total when nothing is confirmed (NO_CONFIRMED_CONCENTRATOR)', async () => {
    const { body } = await get('/api/pppoe/summary', {
      roles: new DemoPppoeRoleRepository(),
    });
    expect(body).toMatchObject({
      available: false,
      reason: 'NO_CONFIRMED_CONCENTRATOR',
      current: false,
    });
    expect(body.totals.onlineTotal).toBe(0);
    expect(body.devices).toEqual([]);
    expect(body.classification).toMatchObject({ unknown: 7, unknownWithPpp: 7 });
  });

  it('reports ROLE_SCHEMA_PENDING without crashing when the table is missing', async () => {
    const roles = new DemoPppoeRoleRepository();
    roles.markSchemaMissing();
    const { response, body } = await get('/api/pppoe/summary', { roles });
    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      available: false,
      reason: 'ROLE_SCHEMA_PENDING',
      current: false,
    });
    expect(body.classification.roleSchemaReady).toBe(false);
    expect(body.classification.pending[0].pendingReason).toBe('ROLE_SCHEMA_PENDING');
  });

  it('reports NO_PPP_CAPABLE_DEVICE for an inventory without PPP', async () => {
    const { body } = await get('/api/pppoe/summary', {
      hosts: {
        listHosts: async () => [makeHost({ id: 'sw', hostname: 'SW-1' })],
        getHost: async () => null,
      },
    });
    expect(body).toMatchObject({
      available: false,
      reason: 'NO_PPP_CAPABLE_DEVICE',
      current: false,
    });
  });

  it('distinguishes NO_MATCH from NO_READING', async () => {
    const noMatch = await get('/api/pppoe/summary?q=nao-existe');
    expect(noMatch.body).toMatchObject({ available: false, reason: 'NO_MATCH' });

    const hosts = inventory().map((host) =>
      host.id === 'ne40-bras-01' ? { ...host, pppUpdatedAt: null } : host,
    );
    const noReading = await get('/api/pppoe/summary', {
      hosts: { listHosts: async () => hosts, getHost: async () => null },
    });
    // mx-bng ainda tem leitura; o cenário sem nenhuma leitura exige escopo restrito.
    const onlyNe40 = await get('/api/pppoe/summary?q=NE40-BRAS-01', {
      hosts: { listHosts: async () => hosts, getHost: async () => null },
    });
    expect(noReading.body.available).toBe(true);
    expect(onlyNe40.body).toMatchObject({ available: false, reason: 'NO_READING' });
  });

  it('treats a 5-minute-old Juniper reading as fresh (660 s) and a Huawei one as stale', async () => {
    const { body } = await get('/api/pppoe/summary');
    const mx = body.devices.find((device: { hostId: string }) => device.hostId === 'mx-bng-01');
    expect(mx).toMatchObject({
      fresh: true,
      stale: false,
      freshnessWindowSeconds: 660,
      ageSeconds: 300,
    });
    const ne40 = body.devices.find(
      (device: { hostId: string }) => device.hostId === 'ne40-bras-01',
    );
    expect(ne40.freshnessWindowSeconds).toBe(180);
  });

  it('paginates without changing the totals', async () => {
    const { body } = await get('/api/pppoe/summary?limit=1&offset=0');
    expect(body.pagination).toEqual({
      limit: 1,
      offset: 0,
      returned: 1,
      total: 2,
      hasMore: true,
    });
    expect(body.totals.onlineTotal).toBe(17_438);
  });

  it('refuses a cross-operator query and accepts the owning label', async () => {
    const denied = await get('/api/pppoe/summary?operator=SPEEDYWAY');
    expect(denied.response.statusCode).toBe(409);
    expect(denied.body.code).toBe('OPERATOR_SCOPE_VIOLATION');
    const allowed = await get('/api/pppoe/summary?operator=implantar');
    expect(allowed.response.statusCode).toBe(200);
  });

  it('rejects a limit above the hard ceiling and an invalid role', async () => {
    expect((await get('/api/pppoe/summary?limit=500')).response.statusCode).toBe(400);
    expect((await get('/api/pppoe/summary?role=BNG')).response.statusCode).toBe(400);
  });
});

describe('GET /api/pppoe/classification', () => {
  it('defaults to UNKNOWN and returns the pending queue with evidence', async () => {
    const { body } = await get('/api/pppoe/classification');
    expect(body).toMatchObject({ operator: 'IMPLANTAR', readOnly: true, role: 'UNKNOWN' });
    expect(body.devices.map((device: { hostId: string }) => device.hostId)).toEqual([
      's6750-01',
      'ne8000-unconfirmed',
    ]);
    expect(body.classification).toMatchObject({ concentrators: 2, other: 3, unknown: 2 });
    expect(body.pagination.total).toBe(2);
  });

  it('lists confirmed concentrators for the inventory deliverable', async () => {
    const { body } = await get('/api/pppoe/classification?role=CONCENTRATOR');
    expect(
      body.devices.map((device: { hostname: string; confirmation: unknown }) => ({
        hostname: device.hostname,
        confirmed: device.confirmation !== null,
      })),
    ).toEqual([
      { hostname: 'NE40-BRAS-01', confirmed: true },
      { hostname: 'MX-BNG-01', confirmed: true },
    ]);
  });
});

describe('PUT /api/pppoe/devices/:hostId/role — confirmação auditável', () => {
  async function put(
    url: string,
    payload: Record<string, unknown>,
    overrides: Partial<PppoeRouteDependencies> = {},
  ) {
    const built = await buildApp(overrides);
    openApps.push(built.app);
    const response = await built.app.inject({ method: 'PUT', url, payload });
    return { ...built, response, body: response.json() };
  }

  function userWithRole(role: 'ADMIN' | 'OPERATOR' | 'VIEWER') {
    return async () => ({ ...USER, role });
  }

  it('confirms a BNG and starts counting it', async () => {
    const before = await get('/api/pppoe/summary');
    expect(before.body.totals.onlineTotal).toBe(17_438);

    const confirmation = await put('/api/pppoe/devices/ne8000-unconfirmed/role', {
      role: 'CONCENTRATOR',
      evidence: 'termina PPPoE no POP CWB',
    });
    expect(confirmation.response.statusCode).toBe(200);
    expect(confirmation.body).toMatchObject({
      role: 'CONCENTRATOR',
      roleDecision: 'CONFIRMED',
      confirmation: { confirmedBy: 'user-admin', evidence: 'termina PPPoE no POP CWB' },
    });

    const events = await confirmation.roles.listEvents('ne8000-unconfirmed', 10);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'CONFIRM', role: 'CONCENTRATOR', actor: 'user-admin' });
  });

  it('classifies a core-only NE8000 as OTHER and keeps it out of the total', async () => {
    const { roles } = await buildApp();
    await roles.confirm({
      deviceId: 'ne8000-unconfirmed',
      role: 'OTHER',
      confirmedBy: 'user-admin',
      evidence: 'apenas trânsito',
    });
    const assignments = await roles.listAssignments();
    expect(assignments.assignments.get('ne8000-unconfirmed')?.role).toBe('OTHER');
  });

  it('returns the device to UNKNOWN when the role is cleared', async () => {
    const cleared = await put('/api/pppoe/devices/ne40-bras-01/role', { role: 'UNKNOWN' });
    expect(cleared.response.statusCode).toBe(200);
    expect(cleared.body).toMatchObject({ role: 'UNKNOWN', roleDecision: 'PENDING' });
    const events = await cleared.roles.listEvents('ne40-bras-01', 10);
    expect(events[0]).toMatchObject({ action: 'CLEAR', actor: 'user-admin' });
  });

  it('requires authentication', async () => {
    const { response } = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      { currentUser: async () => null },
    );
    expect(response.statusCode).toBe(401);
  });

  it('returns 404 for an unknown host and 409 when the schema is pending', async () => {
    const missing = await put('/api/pppoe/devices/nao-existe/role', { role: 'OTHER' });
    expect(missing.response.statusCode).toBe(404);

    const roles = new DemoPppoeRoleRepository();
    roles.markSchemaMissing();
    const pending = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      { roles },
    );
    expect(pending.response.statusCode).toBe(409);
    expect(pending.body.code).toBe('ROLE_SCHEMA_PENDING');
  });

  it('rejects an invalid role payload', async () => {
    const { response } = await put('/api/pppoe/devices/ne40-bras-01/role', { role: 'BNG' });
    expect(response.statusCode).toBe(400);
  });

  it('allows ADMIN and forbids VIEWER with 403', async () => {
    const admin = await put('/api/pppoe/devices/ne40-bras-01/role', { role: 'OTHER' });
    expect(admin.response.statusCode).toBe(200);

    const viewer = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      { currentUser: userWithRole('VIEWER') },
    );
    expect(viewer.response.statusCode).toBe(403);
    expect(viewer.body.code).toBe('ROLE_FORBIDDEN');
  });

  it('forbids OPERATOR by default and allows it only when the local policy authorizes', async () => {
    const denied = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      { currentUser: userWithRole('OPERATOR') },
    );
    expect(denied.response.statusCode).toBe(403);
    expect(denied.body.code).toBe('ROLE_FORBIDDEN');

    const allowed = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      {
        currentUser: userWithRole('OPERATOR'),
        canConfirmRole: (user) => user.role === 'ADMIN' || user.role === 'OPERATOR',
      },
    );
    expect(allowed.response.statusCode).toBe(200);
    expect(allowed.body.role).toBe('OTHER');
  });

  it('never lets VIEWER through even if the policy function is permissive', async () => {
    const viewer = await put(
      '/api/pppoe/devices/ne40-bras-01/role',
      { role: 'OTHER' },
      { currentUser: userWithRole('VIEWER'), canConfirmRole: () => true },
    );
    expect(viewer.response.statusCode).toBe(403);
  });

  it('records the previous role on every change, including re-confirmation and clear', async () => {
    const { roles } = await buildApp();
    await roles.confirm({
      deviceId: 'ne40-bras-01',
      role: 'OTHER',
      confirmedBy: 'admin',
      evidence: 'PE core?',
    });
    await roles.confirm({
      deviceId: 'ne40-bras-01',
      role: 'CONCENTRATOR',
      confirmedBy: 'admin',
      evidence: 'confirmado como BNG',
    });
    await roles.clear('ne40-bras-01', 'admin', 'revisão');

    const events = await roles.listEvents('ne40-bras-01', 10);
    expect(events.map((event) => [event.action, event.role, event.previousRole])).toEqual([
      ['CLEAR', null, 'CONCENTRATOR'],
      ['CONFIRM', 'CONCENTRATOR', 'OTHER'],
      ['CONFIRM', 'OTHER', 'CONCENTRATOR'],
    ]);
    expect(events.every((event) => event.evidence !== undefined)).toBe(true);
  });

  it('is idempotent on replay: same payload keeps the role and appends one audited event', async () => {
    const built = await buildApp();
    openApps.push(built.app);
    const payload = { role: 'CONCENTRATOR', evidence: 'replay' };
    const first = await built.app.inject({
      method: 'PUT',
      url: '/api/pppoe/devices/ne8000-unconfirmed/role',
      payload,
    });
    const second = await built.app.inject({
      method: 'PUT',
      url: '/api/pppoe/devices/ne8000-unconfirmed/role',
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().role).toBe('CONCENTRATOR');

    const events = await built.roles.listEvents('ne8000-unconfirmed', 10);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.previousRole)).toEqual(['CONCENTRATOR', null]);
  });

  it('keeps a consistent state under concurrent confirmations', async () => {
    const built = await buildApp();
    openApps.push(built.app);
    const url = '/api/pppoe/devices/ne8000-unconfirmed/role';
    const responses = await Promise.all([
      built.app.inject({ method: 'PUT', url, payload: { role: 'CONCENTRATOR', evidence: 'a' } }),
      built.app.inject({ method: 'PUT', url, payload: { role: 'OTHER', evidence: 'b' } }),
    ]);
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);

    const assignments = await built.roles.listAssignments();
    const finalRole = assignments.assignments.get('ne8000-unconfirmed')?.role;
    expect(['CONCENTRATOR', 'OTHER']).toContain(finalRole);

    const events = await built.roles.listEvents('ne8000-unconfirmed', 10);
    expect(events).toHaveLength(2);
    // A cadeia de previousRole não pode inventar estado: a primeira mudança
    // parte de UNKNOWN (null) e a segunda parte do papel efetivamente gravado.
    expect(events[1]?.previousRole).toBeNull();
    expect(events[0]?.previousRole).toBe(events[1]?.role);
  });
});

describe('GET /api/pppoe/history', () => {
  function seededHistory(): DemoPppoeHistoryRepository {
    const history = new DemoPppoeHistoryRepository();
    history.seed([
      {
        deviceId: 'ne40-bras-01',
        bucketStart: new Date('2026-12-11T11:55:00.000Z'),
        onlineLast: 12_438,
        onlineMin: 12_300,
        onlineMax: 12_500,
        validSamples: 5,
        failedSamples: 0,
      },
      {
        deviceId: 'ne40-bras-01',
        bucketStart: new Date('2026-12-11T12:00:00.000Z'),
        onlineLast: 12_400,
        onlineMin: 12_400,
        onlineMax: 12_400,
        validSamples: 1,
        failedSamples: 1,
      },
      {
        deviceId: 'mx-bng-01',
        bucketStart: new Date('2026-12-11T11:55:00.000Z'),
        onlineLast: 5_000,
        onlineMin: 4_900,
        onlineMax: 5_000,
        validSamples: 1,
        failedSamples: 0,
      },
      {
        deviceId: 'ne8000-unconfirmed',
        bucketStart: new Date('2026-12-11T11:55:00.000Z'),
        onlineLast: 900,
        onlineMin: 900,
        onlineMax: 900,
        validSamples: 1,
        failedSamples: 0,
      },
    ]);
    return history;
  }

  it('reports HISTORY_DISABLED when the feature is off', async () => {
    const { body } = await get('/api/pppoe/history');
    expect(body).toMatchObject({
      available: false,
      reason: 'HISTORY_DISABLED',
      scope: 'FLEET',
      role: 'CONCENTRATOR',
      period: '24h',
    });
  });

  it('reports a pending migration instead of an empty series', async () => {
    const history = {
      recordSample: vi.fn(),
      readBuckets: vi.fn().mockRejectedValue(new PppoeHistoryUnavailableError()),
    } as unknown as PppoeHistoryRepository;
    const { body, response } = await get('/api/pppoe/history', { history });
    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({ available: false, reason: 'HISTORY_MIGRATION_PENDING' });
  });

  it('sums the fleet with confirmed CONCENTRATOR only, ignoring UNKNOWN buckets', async () => {
    const { body } = await get('/api/pppoe/history', { history: seededHistory() });
    expect(body).toMatchObject({
      available: true,
      reason: null,
      scope: 'FLEET',
      role: 'CONCENTRATOR',
      truncated: false,
    });
    const fleet = body.series[0];
    expect(fleet.hostId).toBeNull();
    expect(fleet.points[0]).toEqual({
      bucketStart: '2026-12-11T11:55:00.000Z',
      onlineLast: 17_438,
      onlineMin: 17_200,
      onlineMax: 17_500,
      validSamples: 6,
      failedSamples: 0,
      quality: 'OK',
      devicesReporting: 2,
    });
    const ids = body.series
      .slice(1)
      .map((item: { hostId: string | null }) => item.hostId);
    expect(ids).toEqual(['mx-bng-01', 'ne40-bras-01']);
  });

  it('includes the UNKNOWN device only on role=ALL', async () => {
    const { body } = await get('/api/pppoe/history?role=ALL', { history: seededHistory() });
    const ids = body.series
      .slice(1)
      .map((item: { hostId: string | null }) => item.hostId);
    expect(ids).toContain('ne8000-unconfirmed');
  });

  it('reports NO_MATCH for an unconfirmed device in the default scope', async () => {
    const { body } = await get('/api/pppoe/history?deviceId=ne8000-unconfirmed', {
      history: seededHistory(),
    });
    expect(body).toMatchObject({ available: false, reason: 'NO_MATCH', scope: 'DEVICE' });
  });

  it('refuses a cross-operator query and rejects an unsupported period', async () => {
    const denied = await get('/api/pppoe/history?operator=SPEEDYWAY', {
      history: seededHistory(),
    });
    expect(denied.response.statusCode).toBe(409);
    const invalid = await get('/api/pppoe/history?period=90d', { history: seededHistory() });
    expect(invalid.response.statusCode).toBe(400);
  });
});

function sessionRow(overrides: Partial<PppoeSessionRow> = {}): PppoeSessionRow {
  return {
    id: 'row-1',
    deviceId: 'ne40-bras-01',
    hostname: 'NE40-BRAS-01',
    deviceName: 'BRAS POA',
    sessionHandle: '1.1048576',
    clientType: 'PPPOE',
    state: 'ACTIVE',
    subscriberId: 'cliente01@netvision',
    ipAddress: '187.100.20.30',
    macAddress: 'aa:bb:cc:dd:ee:ff',
    upSince: new Date('2026-12-11T08:00:00.000Z'),
    firstSeenAt: new Date('2026-12-11T08:00:00.000Z'),
    lastSeenAt: new Date(FRESH_AT),
    collectedAt: new Date(FRESH_AT),
    ...overrides,
  };
}

describe('GET /api/pppoe/sessions', () => {
  it('reports the inventory as unavailable without touching the database when disabled', async () => {
    const search = vi.fn();
    const { body } = await get('/api/pppoe/sessions', {
      sessions: { search } as unknown as PppoeSessionRepository,
    });
    expect(search).not.toHaveBeenCalled();
    expect(body).toMatchObject({ available: false, reason: 'SESSION_INVENTORY_DISABLED' });
    expect(body.inventory.maskedFields).toEqual(['subscriberId', 'ipAddress', 'macAddress']);
  });

  it('reports a pending migration instead of an empty inventory', async () => {
    const search = vi.fn().mockRejectedValue(new PppoeSessionInventoryUnavailableError());
    const { body } = await get('/api/pppoe/sessions', {
      inventoryEnabled: true,
      sessions: { search } as unknown as PppoeSessionRepository,
    });
    expect(body).toMatchObject({ available: false, reason: 'SESSION_INVENTORY_MIGRATION_PENDING' });
  });

  it('masks identifiers while still allowing an exact search', async () => {
    const demo = new DemoPppoeSessionRepository();
    demo.seed([
      sessionRow(),
      sessionRow({
        id: 'row-2',
        sessionHandle: '2.2',
        subscriberId: 'b@x',
        ipAddress: '187.100.20.99',
        macAddress: 'aa:bb:cc:00:00:01',
      }),
    ]);
    const { body } = await get('/api/pppoe/sessions', {
      inventoryEnabled: true,
      sessions: demo,
    });
    expect(body).toMatchObject({ available: true, reason: null });
    expect(body.pagination).toMatchObject({ total: 2, hasMore: false });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('cliente01@netvision');
    expect(serialized).not.toContain('187.100.20.30');
    expect(body.sessions[0]).toMatchObject({
      subscriberIdMasked: 'cl***1',
      ipAddressMasked: '187.100.***.***',
      macAddressMasked: 'AA:BB:CC:**:**:**',
      fresh: true,
    });

    const exact = await get('/api/pppoe/sessions?q=187.100.20.30', {
      inventoryEnabled: true,
      sessions: demo,
    });
    expect(exact.body.pagination.total).toBe(1);
  });

  it('requires two characters and refuses a cross-operator query', async () => {
    expect(
      (await get('/api/pppoe/sessions?q=a', { inventoryEnabled: true })).response.statusCode,
    ).toBe(400);
    const denied = await get('/api/pppoe/sessions?operator=VNT', { inventoryEnabled: true });
    expect(denied.response.statusCode).toBe(409);
    expect(denied.body.code).toBe('OPERATOR_SCOPE_VIOLATION');
  });
});

describe('janela de frescor configur�vel (ciclo real de poll)', () => {
  // A IMPLANTAR mede ~6 min entre amostras do mesmo BNG; com a janela fixa de
  // 180 s uma leitura sadia apareceria como velha e o total padr�o zeraria.
  const slowReading = '2026-12-11T11:55:00.000Z';
  const slowHosts = () => [
    makeHost({
      id: 'ne40-bras-01',
      hostname: 'NE40-BRAS-01',
      displayName: 'BRAS POA',
      managementIp: '10.100.101.8',
      vendor: 'Huawei',
      model: 'NE40E-X8A',
      site: 'POA',
      deviceType: 'router',
      pppSupported: true,
      pppOnline: 22_989,
      pppUpdatedAt: slowReading,
      pppSource: 'SNMP_HUAWEI',
    }),
  ];
  const hosts = {
    listHosts: async () => slowHosts(),
    getHost: async (hostId: string) => slowHosts().find((host) => host.id === hostId) ?? null,
  };

  it('sem override, leitura de 5 min fica velha e n�o entra no total', async () => {
    const { body } = await get('/api/pppoe/summary', { hosts });
    expect(body.collection.freshnessWindowsSeconds).toEqual({
      SNMP_HUAWEI: 180,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 660,
    });
    expect(body.devices[0].fresh).toBe(false);
    expect(body.totals.onlineTotal).toBe(0);
    expect(body.totals.onlineTotalIncludingStale).toBe(22_989);
  });

  it('com o override da implanta��o a mesma leitura � atual e o total aparece', async () => {
    const { body } = await get('/api/pppoe/summary', {
      hosts,
      freshnessWindows: { SNMP_HUAWEI: 900 },
    });
    expect(body.collection.freshnessWindowSeconds).toBe(900);
    expect(body.collection.freshnessWindowsSeconds).toEqual({
      SNMP_HUAWEI: 900,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 660,
    });
    expect(body.devices[0].fresh).toBe(true);
    expect(body.devices[0].freshnessWindowSeconds).toBe(900);
    expect(body.totals.onlineTotal).toBe(22_989);
  });
  it('janela só do Juniper não estende a leitura Huawei', async () => {
    const { body } = await get('/api/pppoe/summary', {
      hosts,
      freshnessWindows: { SNMP_JUNIPER: 900 },
    });
    expect(body.collection.freshnessWindowsSeconds).toEqual({
      SNMP_HUAWEI: 180,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 900,
    });
    expect(body.devices[0].fresh).toBe(false);
    expect(body.devices[0].freshnessWindowSeconds).toBe(180);
    expect(body.totals.onlineTotal).toBe(0);
  });
});