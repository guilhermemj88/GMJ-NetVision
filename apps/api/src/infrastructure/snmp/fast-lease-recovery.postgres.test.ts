/**
 * LABORATORIO: reproduz o incidente de 01/12/2026 (PostgreSQL reiniciado -> AUTO parado) contra um
 * PostgreSQL REAL descartavel e prova a correcao. So roda com o laboratorio ligado
 * (`deploy/fast-lease-fix/lab/run-lab.sh`), que exporta:
 *   LAB_LEASE_DATABASE_URL  postgresql://...@127.0.0.1:<porta>/nv_lease_lab
 *   LAB_PG_CONTAINER        nome do container (rotulo gmj.task=fast-lease-fix-lab-20261201)
 * Nenhum comando de mitigacao e executado: so advisory locks e consultas de sistema.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../../generated/prisma/index.js';
import { createFastPollerLease, withSingleConnection } from './fast-poller-lease';
import { createFastLeaseSupervisor } from './fast-lease-supervisor';

const url = process.env.LAB_LEASE_DATABASE_URL;
const container = process.env.LAB_PG_CONTAINER;
const enabled = Boolean(url && container);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(100);
  }
  throw new Error(`timeout esperando: ${what}`);
}
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const dockerQuiet = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

function assertLab(): void {
  const u = new URL(url!);
  if (u.hostname !== '127.0.0.1' || u.pathname !== '/nv_lease_lab') throw new Error('LAB_DATABASE_NOT_ALLOWED');
  const info = JSON.parse(docker('inspect', container!))[0];
  if (info.Config.Labels['gmj.task'] !== 'fast-lease-fix-lab-20261201' || info.Name !== `/${container}`)
    throw new Error('LAB_CONTAINER_NOT_ALLOWED');
}

async function waitDbUp(control: () => PrismaClient): Promise<void> {
  await waitFor(
    async () => {
      try {
        await control().$queryRawUnsafe('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    60_000,
    'PostgreSQL voltar',
  );
}

interface Proc {
  name: string;
  db: PrismaClient;
  lease: ReturnType<typeof createFastPollerLease>;
  supervisor: ReturnType<typeof createFastLeaseSupervisor>;
  events: string[];
  logs: string[];
}

describe.skipIf(!enabled)('LAB PostgreSQL real: lease FAST sobrevive a reinicio e queda do banco', () => {
  let key = `lab-fast-poller-${randomUUID()}`;
  let control: PrismaClient;
  const procs: Proc[] = [];
  const ctl = () => control;

  const makeProc = (name: string): Proc => {
    const db = new PrismaClient({ datasourceUrl: withSingleConnection(url!) });
    const lease = createFastPollerLease({ client: db, key, queryTimeoutMs: 3_000 });
    const events: string[] = [];
    const logs: string[] = [];
    const supervisor = createFastLeaseSupervisor({
      lease,
      intervalMs: 400,
      retryMinMs: 300,
      retryMaxMs: 1_500,
      onAcquired: () => {
        events.push('acquired');
      },
      onLost: () => {
        events.push('lost');
      },
      logger: {
        info: (_m, msg) => logs.push(msg),
        warn: (_m, msg) => logs.push(msg),
        error: (_m, msg) => logs.push(msg),
      },
    });
    const proc = { name, db, lease, supervisor, events, logs };
    procs.push(proc);
    return proc;
  };

  /** Quantas sessoes seguram o lock `key` no servidor agora. */
  const holders = async (): Promise<number> => {
    const rows = await control.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=1
         AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
      key,
    );
    return Number(rows[0]!.n);
  };

  beforeAll(() => {
    assertLab();
    control = new PrismaClient({ datasourceUrl: url! });
  });

  // Cada teste usa uma chave propria e encerra seus processos: uma falha nao contamina os demais.
  beforeEach(() => {
    key = `lab-fast-poller-${randomUUID()}`;
  });
  afterEach(async () => {
    for (const p of procs.splice(0)) {
      await p.supervisor.stop();
      await p.lease.release().catch(() => undefined);
      await p.db.$disconnect().catch(() => undefined);
    }
    try {
      dockerQuiet('unpause', container!);
    } catch {
      /* nao estava pausado */
    }
    try {
      dockerQuiet('start', container!);
    } catch {
      /* ja estava de pe */
    }
    await waitDbUp(ctl);
  }, 120_000);

  afterAll(async () => {
    for (const p of procs) {
      await p.supervisor.stop();
      await p.lease.release();
      await p.db.$disconnect().catch(() => undefined);
    }
    await control?.$disconnect().catch(() => undefined);
  });

  it('REPRODUCAO do defeito: o ciclo ANTIGO (adquire so na partida) nunca recupera apos o reinicio do banco', async () => {
    // Replica fiel do comportamento antigo de routes.ts: acquire() UMA vez; a cada 15 s (aqui 400 ms)
    // verify() e, se perdeu, apenas "para a coleta". Nao ha nova tentativa de aquisicao.
    const db = new PrismaClient({ datasourceUrl: withSingleConnection(url!) });
    const legacyKey = `${key}-legacy`;
    try {
      const rows = await db.$queryRawUnsafe<Array<{ ok: boolean }>>('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', legacyKey);
      expect(rows[0]!.ok).toBe(true);
      const pid = (await db.$queryRawUnsafe<Array<{ pid: number }>>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
      let acquired = true;
      let collecting = true;
      let lostLogs = 0;
      const timer = setInterval(() => {
        void (async () => {
          if (!acquired) {
            lostLogs += 1; // "fast-poller: lease perdida" a cada ciclo
            collecting = false;
            return;
          }
          try {
            const now = (await db.$queryRawUnsafe<Array<{ pid: number }>>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
            acquired = now === pid;
          } catch {
            acquired = false;
          }
          if (!acquired) collecting = false;
        })();
      }, 400);
      docker('restart', container!);
      await waitDbUp(ctl);
      await sleep(6_000); // banco de volta e lock livre ha segundos
      clearInterval(timer);
      const free = await control.$queryRawUnsafe<Array<{ n: bigint }>>(
        `SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=1
           AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
        legacyKey,
      );
      expect(Number(free[0]!.n)).toBe(0); // lock livre...
      expect(collecting).toBe(false); // ...mas o ciclo antigo continua parado
      expect(acquired).toBe(false);
      expect(lostLogs).toBeGreaterThan(5); // "lease perdida" repetido, sem jamais readquirir
    } finally {
      await db.$disconnect().catch(() => undefined);
    }
  }, 120_000);

  it('CORRECAO: reinicio do PostgreSQL -> perda detectada -> readquisicao automatica -> coleta retomada', async () => {
    const a = makeProc('A');
    a.supervisor.start();
    await waitFor(() => a.supervisor.status().state === 'HELD', 15_000, 'adquirir na partida');
    expect(a.events).toEqual(['acquired']);
    expect(await holders()).toBe(1);

    docker('restart', container!);
    await waitDbUp(ctl);
    await waitFor(() => a.events.length >= 3 && a.supervisor.status().state === 'HELD', 40_000, 'readquirir apos reinicio');
    expect(a.events).toEqual(['acquired', 'lost', 'acquired']);
    expect(a.supervisor.status().lossCount).toBe(1);
    expect(a.supervisor.status().reacquireCount).toBe(1);
    expect(a.lease.heldWithin(20_000)).toBe(true);
    expect(await holders()).toBe(1);
    expect(a.logs.some((m) => m.includes('lease perdida'))).toBe(true);
    expect(a.logs.some((m) => m.includes('readquirida'))).toBe(true);
    await a.supervisor.stop();
    await a.lease.release();
    expect(await holders()).toBe(0);
  }, 120_000);

  it('queda TEMPORARIA de conexao (sessao encerrada, banco de pe): recupera sozinho', async () => {
    const a = makeProc('A2');
    a.supervisor.start();
    await waitFor(() => a.supervisor.status().state === 'HELD', 15_000, 'adquirir');
    const pid = a.lease.status().holderBackendPid!;
    await control.$queryRawUnsafe('SELECT pg_terminate_backend($1::int)', pid);
    await waitFor(() => a.events.includes('lost'), 10_000, 'detectar perda');
    await waitFor(() => a.supervisor.status().state === 'HELD' && a.events.at(-1) === 'acquired', 20_000, 'readquirir');
    expect(a.lease.status().holderBackendPid).not.toBe(pid);
    expect(await holders()).toBe(1);
    await a.supervisor.stop();
    await a.lease.release();
  }, 60_000);

  it('banco FORA por um periodo (docker stop/start): sem posse enquanto fora, retoma ao voltar', async () => {
    const a = makeProc('A3');
    a.supervisor.start();
    await waitFor(() => a.supervisor.status().state === 'HELD', 15_000, 'adquirir');
    docker('stop', '-t', '2', container!);
    await waitFor(() => a.events.includes('lost'), 15_000, 'detectar perda com banco parado');
    expect(a.lease.heldWithin(60_000)).toBe(false);
    const acquiredWhileDown = a.events.filter((e) => e === 'acquired').length;
    await sleep(4_000);
    expect(a.events.filter((e) => e === 'acquired').length).toBe(acquiredWhileDown); // nada de coleta sem posse
    docker('start', container!);
    await waitDbUp(ctl);
    await waitFor(() => a.supervisor.status().state === 'HELD', 40_000, 'readquirir');
    expect(a.lease.heldWithin(20_000)).toBe(true);
    expect(await holders()).toBe(1);
    await a.supervisor.stop();
    await a.lease.release();
  }, 120_000);

  it('servidor MUDO (docker pause): consulta estoura o prazo, vira perda (fail-closed) e recupera ao despausar', async () => {
    const a = makeProc('A4');
    a.supervisor.start();
    await waitFor(() => a.supervisor.status().state === 'HELD', 15_000, 'adquirir');
    docker('pause', container!);
    try {
      await waitFor(() => !a.lease.heldWithin(20_000) || a.events.includes('lost'), 30_000, 'perder a posse sem resposta');
      await waitFor(() => a.events.includes('lost'), 30_000, 'evento de perda');
      expect(a.lease.status().acquired).toBe(false);
    } finally {
      docker('unpause', container!);
    }
    await waitDbUp(ctl);
    await waitFor(() => a.supervisor.status().state === 'HELD', 60_000, 'readquirir apos despausar');
    expect(await holders()).toBe(1);
    await a.supervisor.stop();
    await a.lease.release();
  }, 150_000);

  it('CONCORRENCIA: tres processos, quedas e reinicio do banco — nunca dois donos, sempre um no fim', async () => {
    const [a, b, c] = [makeProc('P1'), makeProc('P2'), makeProc('P3')] as [Proc, Proc, Proc];
    for (const p of [a, b, c]) p.supervisor.start();
    await waitFor(() => [a, b, c].some((p) => p.supervisor.status().leaseHeld), 15_000, 'alguem adquirir');
    let violations = 0;
    let samples = 0;
    const sampler = setInterval(() => {
      samples += 1;
      if ([a, b, c].filter((p) => p.lease.heldWithin(20_000)).length > 1) violations += 1;
      void holders().then((n) => {
        if (n > 1) violations += 1;
      });
    }, 100);
    try {
      for (let round = 0; round < 3; round++) {
        const owner = [a, b, c].find((p) => p.supervisor.status().leaseHeld);
        if (owner) await control.$queryRawUnsafe('SELECT pg_terminate_backend($1::int)', owner.lease.status().holderBackendPid);
        await sleep(3_000);
      }
      docker('restart', container!);
      await waitDbUp(ctl);
      await sleep(8_000);
      await waitFor(() => [a, b, c].filter((p) => p.supervisor.status().leaseHeld).length === 1, 40_000, 'um unico dono');
    } finally {
      clearInterval(sampler);
    }
    expect(samples).toBeGreaterThan(50);
    expect(violations).toBe(0);
    expect(await holders()).toBe(1);
    for (const p of [a, b, c]) {
      const acquired = p.events.filter((e) => e === 'acquired').length;
      const lost = p.events.filter((e) => e === 'lost').length;
      expect(acquired - lost).toBe(p.supervisor.status().leaseHeld ? 1 : 0); // coleta so com posse
    }
  }, 180_000);
});
