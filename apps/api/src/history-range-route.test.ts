import Fastify from 'fastify';
import type { HistoryRangePlan, InterfaceHistoryRange } from '@gmj/shared';
import { describe, expect, it, vi } from 'vitest';
import { parseHistoryRangeQuery, registerHistoryRangeRoute, type HistoryRangeRouteDeps } from './history-range-route';
import { HistoryBusyError, createHistoryQueryLimiter, isHistoryTimeoutError } from './infrastructure/metrics-retention/history-query-guard';
import { HistoryStructureMissingError } from './infrastructure/metrics-retention/history-reader';

const NOW = Date.parse('2026-11-26T15:00:00.000Z');
const DAY = 86_400_000;

const response = (plan: HistoryRangePlan): InterfaceHistoryRange => ({
  source: plan.source,
  bucketSeconds: plan.bucketMs === null ? null : plan.bucketMs / 1000,
  from: new Date(plan.fromMs).toISOString(),
  to: new Date(plan.toMs).toISOString(),
  requestedFrom: new Date(plan.requestedFromMs).toISOString(),
  requestedTo: new Date(plan.requestedToMs).toISOString(),
  availableFrom: null,
  skipped: [],
  points: [],
});

async function server(overrides: Partial<HistoryRangeRouteDeps> = {}) {
  const load = vi.fn(async (_id: string, plan: HistoryRangePlan) => response(plan));
  const app = Fastify();
  registerHistoryRangeRoute(app, { longHistoryEnabled: true, supports: () => true, load, now: () => NOW, ...overrides });
  await app.ready();
  const get = (query: string) => app.inject({ method: 'GET', url: `/api/interfaces/if-1/history-range?${query}` });
  return { app, get, load };
}

describe('GET /api/interfaces/:id/history-range — parâmetros', () => {
  it('período fixo vira intervalo terminando agora, nos agregados', async () => {
    const { get, load, app } = await server();
    const reply = await get('period=90d&tzOffset=-180');
    expect(reply.statusCode).toBe(200);
    expect(load).toHaveBeenCalledWith('if-1', expect.objectContaining({ source: 'HOURLY', bucketMs: DAY, requestedFromMs: NOW - 90 * DAY, requestedToMs: NOW }));
    await app.close();
  });

  it('personalizado com fuso explícito', async () => {
    const parsed = parseHistoryRangeQuery({ from: '2026-09-01T00:00:00-03:00', to: '2026-09-10T00:00:00-03:00' }, NOW);
    expect(parsed).toMatchObject({ ok: true, plan: { source: 'HOURLY', requestedFromMs: Date.parse('2026-09-01T03:00:00Z'), requestedToMs: Date.parse('2026-09-10T03:00:00Z') } });
  });

  it.each([
    ['', 'nada informado'],
    ['period=7d', 'período curto não pertence a esta rota'],
    ['period=2y', 'período desconhecido'],
    ['period=30d&from=2026-09-01T00:00:00Z&to=2026-09-02T00:00:00Z', 'período E datas'],
    ['from=2026-09-01T00:00:00Z', 'só a data inicial'],
    ['from=2026-09-01T00:00:00&to=2026-09-02T00:00:00', 'data sem fuso'],
    ['from=2026-09-02T00:00:00Z&to=2026-09-01T00:00:00Z', 'invertido'],
    ['from=2024-01-01T00:00:00Z&to=2026-09-01T00:00:00Z', 'maior que 366 dias'],
    ['from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z', 'no futuro'],
    ["from=2026-09-01T00:00:00Z';drop&to=2026-09-02T00:00:00Z", 'texto estranho'],
    ['period=30d&tzOffset=9999', 'fuso impossível'],
  ])('recusa %s (%s) com 400 sem consultar o banco', async (query) => {
    const { get, load, app } = await server();
    const reply = await get(query);
    expect(reply.statusCode).toBe(400);
    expect(reply.json()).toMatchObject({ code: 'HISTORY_RANGE_INVALID' });
    expect(load).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('GET /api/interfaces/:id/history-range — disponibilidade', () => {
  it('flag desligada recusa períodos longos, mas o personalizado dentro de 7 dias continua', async () => {
    const { get, load, app } = await server({ longHistoryEnabled: false });
    const long = await get('period=30d');
    expect(long.statusCode).toBe(400);
    expect(long.json()).toMatchObject({ code: 'LONG_HISTORY_DISABLED' });
    expect(load).not.toHaveBeenCalled();
    const short = await get('from=2026-11-25T00:00:00Z&to=2026-11-26T00:00:00Z');
    expect(short.statusCode).toBe(200);
    expect(short.json()).toMatchObject({ source: 'RAW' });
    await app.close();
  });

  it('interface sem histórico próprio (demonstração/Zabbix) e interface inexistente', async () => {
    const unsupported = await server({ supports: () => false });
    expect((await unsupported.get('period=30d')).json()).toMatchObject({ code: 'HISTORY_RANGE_UNSUPPORTED' });
    expect(unsupported.load).not.toHaveBeenCalled();
    await unsupported.app.close();
    const missing = await server({ load: async () => null });
    expect((await missing.get('period=30d')).statusCode).toBe(404);
    await missing.app.close();
  });

  it('traduz limite de concorrência, tempo excedido e estrutura ausente; outros erros continuam 500', async () => {
    const cases: Array<[unknown, number, string]> = [
      [new HistoryBusyError(), 503, 'HISTORY_BUSY'],
      [Object.assign(new Error('Raw query failed'), { code: 'P2010', meta: { code: '57014' } }), 503, 'HISTORY_TIMEOUT'],
      [new HistoryStructureMissingError(), 400, 'HISTORY_RANGE_UNAVAILABLE'],
    ];
    for (const [error, status, code] of cases) {
      const { get, app } = await server({ load: async () => { throw error; } });
      const reply = await get('period=30d');
      expect(reply.statusCode).toBe(status);
      expect(reply.json()).toMatchObject({ code });
      if (status === 503) expect(reply.headers['retry-after']).toBeDefined();
      await app.close();
    }
    const { get, app } = await server({ load: async () => { throw new Error('falha qualquer'); } });
    expect((await get('period=30d')).statusCode).toBe(500);
    await app.close();
  });
});

describe('limitador de consultas de histórico', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it('nunca passa de 2 simultâneas; a fila anda na ordem e o excesso é recusado', async () => {
    const limiter = createHistoryQueryLimiter({ maxConcurrent: 2, maxQueued: 2, queueTimeoutMs: 1_000 });
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const jobs = gates.map((gate, i) =>
      limiter.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(i);
        await gate.promise;
        active -= 1;
      }),
    );
    await expect(limiter.run(async () => undefined)).rejects.toBeInstanceOf(HistoryBusyError); // fila cheia
    for (const gate of gates) {
      gate.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3]);
    await expect(limiter.run(async () => 'livre')).resolves.toBe('livre');
  });

  it('quem espera demais desiste sem ocupar vaga; erro da tarefa libera a vaga', async () => {
    const limiter = createHistoryQueryLimiter({ maxConcurrent: 1, maxQueued: 2, queueTimeoutMs: 20 });
    const gate = deferred();
    const first = limiter.run(() => gate.promise);
    await expect(limiter.run(async () => undefined)).rejects.toBeInstanceOf(HistoryBusyError);
    gate.resolve();
    await first;
    await expect(limiter.run(async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(limiter.run(async () => 'ok')).resolves.toBe('ok');
  });

  it('reconhece os erros de tempo do PostgreSQL/Prisma', () => {
    expect(isHistoryTimeoutError({ code: 'P2028' })).toBe(true);
    expect(isHistoryTimeoutError({ code: 'P2010', meta: { code: '55P03' } })).toBe(true);
    expect(isHistoryTimeoutError(new Error('ERROR: canceling statement due to statement timeout'))).toBe(true);
    expect(isHistoryTimeoutError(new Error('connection refused'))).toBe(false);
    expect(isHistoryTimeoutError(null)).toBe(false);
  });
});
