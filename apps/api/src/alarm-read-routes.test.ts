import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import type { Alarm, AuthUser } from '@gmj/shared';
import { registerAlarmRoutes } from './alarm-routes';
import type { AlarmHistoryOptions, AlarmReadFilter, AlarmRepository } from './infrastructure/alarms/alarm-repository';

function alarm(overrides: Partial<Alarm> = {}): Alarm {
  return {
    id: 'alarm-1',
    deviceId: 'dev-1',
    deviceName: 'BHE-VTA-S6750-MPLS-01',
    interfaceId: 'if-1',
    interfaceName: '100GE1/0/1',
    interfaceLabel: 'TO-CORE-01',
    ifIndex: 12,
    linkId: 'link-1',
    linkLabel: 'CORE-01',
    type: 'INTERFACE_DOWN',
    severity: 'CRITICAL',
    startedAt: '2026-10-07T12:00:00.000Z',
    endedAt: null,
    acknowledgedAt: null,
    acknowledgedBy: null,
    message: 'sem link',
    ...overrides,
  } as Alarm;
}

interface Calls {
  listActive: AlarmReadFilter | undefined;
  listHistory: { limit: number; options: AlarmHistoryOptions | undefined } | undefined;
}

async function buildApp(resolved: Alarm[] = []): Promise<{ app: FastifyInstance; calls: Calls }> {
  const calls: Calls = { listActive: undefined, listHistory: undefined };
  const repository = {
    listActive: async (filter?: AlarmReadFilter) => {
      calls.listActive = filter;
      return resolved.filter((item) => !item.endedAt);
    },
    listHistory: async (limit: number, options?: AlarmHistoryOptions) => {
      calls.listHistory = { limit, options };
      return resolved;
    },
    findById: async (alarmId: string) => resolved.find((item) => item.id === alarmId) ?? null,
  } as unknown as AlarmRepository;

  const app = Fastify();
  registerAlarmRoutes(app, {
    alarms: repository,
    currentUser: async () => ({ id: 'u1', username: 'admin', role: 'ADMIN' }) as unknown as AuthUser,
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ message: 'Invalid request' });
    return reply.code(500).send({ message: 'Internal server error' });
  });
  await app.ready();
  return { app, calls };
}

describe('GET /api/alarms — filtros de leitura', () => {
  it('sem parametros continua sem filtro (compatibilidade)', async () => {
    const { app, calls } = await buildApp([alarm()]);

    const response = await app.inject({ method: 'GET', url: '/api/alarms' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(1);
    expect(calls.listActive).toBeUndefined();
    await app.close();
  });

  it('repassa deviceId, interfaceId, severidade e tipo', async () => {
    const { app, calls } = await buildApp();

    await app.inject({
      method: 'GET',
      url: '/api/alarms?deviceId=dev-1&interfaceId=if-1&severity=CRITICAL&type=INTERFACE_DOWN',
    });

    expect(calls.listActive).toEqual({
      deviceId: 'dev-1',
      interfaceId: 'if-1',
      severity: ['CRITICAL'],
      type: ['INTERFACE_DOWN'],
    });
    await app.close();
  });

  it('aceita severidade repetida e remove duplicata', async () => {
    const { app, calls } = await buildApp();

    await app.inject({
      method: 'GET',
      url: '/api/alarms?severity=CRITICAL&severity=WARNING&severity=CRITICAL',
    });

    expect(calls.listActive).toEqual({ severity: ['CRITICAL', 'WARNING'] });
    await app.close();
  });

  it('converte from/to em Date', async () => {
    const { app, calls } = await buildApp();

    await app.inject({
      method: 'GET',
      url: '/api/alarms?from=2026-10-01T00:00:00.000Z&to=2026-10-08T00:00:00.000Z',
    });

    expect(calls.listActive?.from?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(calls.listActive?.to?.toISOString()).toBe('2026-10-08T00:00:00.000Z');
    await app.close();
  });

  it('rejeita severidade e data invalidas com 400', async () => {
    const { app } = await buildApp();

    const badSeverity = await app.inject({ method: 'GET', url: '/api/alarms?severity=URGENTE' });
    expect(badSeverity.statusCode).toBe(400);

    const badDate = await app.inject({ method: 'GET', url: '/api/alarms?from=ontem' });
    expect(badDate.statusCode).toBe(400);

    const unknownKey = await app.inject({ method: 'GET', url: '/api/alarms?cor=azul' });
    expect(unknownKey.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /api/alarms/history — filtros e paginacao', () => {
  it('mantem os defaults anteriores', async () => {
    const { app, calls } = await buildApp();

    await app.inject({ method: 'GET', url: '/api/alarms/history' });

    expect(calls.listHistory).toEqual({
      limit: 100,
      options: { resolvedOnly: false },
    });
    await app.close();
  });

  it('repassa resolved, offset e filtros', async () => {
    const { app, calls } = await buildApp();

    await app.inject({
      method: 'GET',
      url: '/api/alarms/history?limit=50&resolved=true&offset=100&deviceId=dev-1&severity=MAJOR',
    });

    expect(calls.listHistory).toEqual({
      limit: 50,
      options: { resolvedOnly: true, offset: 100, deviceId: 'dev-1', severity: ['MAJOR'] },
    });
    await app.close();
  });

  it('rejeita offset negativo e limite acima do teto', async () => {
    const { app } = await buildApp();

    const negative = await app.inject({ method: 'GET', url: '/api/alarms/history?offset=-1' });
    expect(negative.statusCode).toBe(400);

    const tooMany = await app.inject({ method: 'GET', url: '/api/alarms/history?limit=5000' });
    expect(tooMany.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /api/alarms/:id — detalhe', () => {
  it('devolve o alarme encontrado', async () => {
    const { app } = await buildApp([alarm({ id: 'alarm-42', metricKey: 'RX', unit: 'pps' })]);

    const response = await app.inject({ method: 'GET', url: '/api/alarms/alarm-42' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: 'alarm-42', type: 'INTERFACE_DOWN' });
    await app.close();
  });

  it('devolve 404 explicito quando nao existe', async () => {
    const { app } = await buildApp([]);

    const response = await app.inject({ method: 'GET', url: '/api/alarms/nao-existe' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'ALARM_NOT_FOUND' });
    await app.close();
  });

  it('nao engole as rotas estaticas de historico e ocorrencias', async () => {
    // Cenario de producao: routes.ts registra o provider de ocorrencias junto
    // com o repositorio de alarmes.
    const calls: Calls = { listActive: undefined, listHistory: undefined };
    const provider = vi.fn().mockResolvedValue([]);
    const app = Fastify();
    registerAlarmRoutes(app, {
      alarms: {
        listActive: async (filter?: AlarmReadFilter) => {
          calls.listActive = filter;
          return [];
        },
        listHistory: async (limit: number, options?: AlarmHistoryOptions) => {
          calls.listHistory = { limit, options };
          return [];
        },
        findById: async () => null,
      } as unknown as AlarmRepository,
      occurrences: provider,
      currentUser: async () => ({ id: 'u1', username: 'admin', role: 'ADMIN' }) as unknown as AuthUser,
    });
    await app.ready();

    const history = await app.inject({ method: 'GET', url: '/api/alarms/history' });
    expect(history.statusCode).toBe(200);
    expect(calls.listHistory).toBeDefined();

    const occurrences = await app.inject({ method: 'GET', url: '/api/alarms/occurrences' });
    expect(occurrences.statusCode).toBe(200);
    expect(provider).toHaveBeenCalledWith(15, 12);

    await app.close();
  });
});
