import { describe, expect, it } from 'vitest';
import { createFastPollerLease, type FastPollerLease } from './fast-poller-lease';
import { FakePg } from './fast-lease-fake-pg.testutil';
import { createFastLeaseSupervisor } from './fast-lease-supervisor';

function setup(server: FakePg, clock: { t: number }, name = 'A') {
  const calls: string[] = [];
  const logs: Array<{ level: string; message: string }> = [];
  const lease: FastPollerLease = createFastPollerLease({
    client: server.client(),
    key: 'k',
    now: () => new Date(clock.t),
    queryTimeoutMs: 50,
  });
  const supervisor = createFastLeaseSupervisor({
    lease,
    now: () => clock.t,
    retryMinMs: 1_000,
    retryMaxMs: 8_000,
    onAcquired: () => {
      calls.push(`${name}:acquired`);
    },
    onLost: () => {
      calls.push(`${name}:lost`);
    },
    logger: {
      info: (_m, message) => logs.push({ level: 'info', message }),
      warn: (_m, message) => logs.push({ level: 'warn', message }),
      error: (_m, message) => logs.push({ level: 'error', message }),
    },
  });
  return { lease, supervisor, calls, logs };
}

describe('supervisor da lease FAST: readquisicao automatica', () => {
  it('adquire na partida e inicia a coleta uma unica vez', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock);
    await a.supervisor.tick();
    await a.supervisor.tick();
    expect(a.calls).toEqual(['A:acquired']);
    expect(a.supervisor.status().state).toBe('HELD');
    expect(a.lease.heldWithin(20_000)).toBe(true);
  });

  it('REPRODUCAO 01/12: PostgreSQL reinicia -> perde -> readquire sozinho e retoma a coleta', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock);
    await a.supervisor.tick();
    server.restart();
    clock.t += 5_000;
    await a.supervisor.tick(); // detecta a perda e, com o banco de pe, readquire no mesmo ciclo
    // a coleta e SEMPRE parada antes de voltar a iniciar
    expect(a.calls).toEqual(['A:acquired', 'A:lost', 'A:acquired']);
    expect(a.supervisor.status().state).toBe('HELD');
    expect(a.supervisor.status().lossCount).toBe(1);
    expect(a.supervisor.status().reacquireCount).toBe(1);
    expect(a.lease.heldWithin(20_000)).toBe(true);
    expect(a.logs.map((l) => l.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('lease perdida'),
        expect.stringContaining('readquirida'),
      ]),
    );
  });

  it('PostgreSQL ainda subindo: o primeiro ciclo perde, os seguintes tentam ate voltar', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock);
    await a.supervisor.tick();
    server.restart();
    server.up = false;
    clock.t += 5_000;
    await a.supervisor.tick();
    expect(a.calls).toEqual(['A:acquired', 'A:lost']);
    expect(a.lease.heldWithin(20_000)).toBe(false); // fail-closed ate readquirir
    server.up = true;
    for (let i = 0; i < 6 && a.supervisor.status().state !== 'HELD'; i++) {
      clock.t += 5_000;
      await a.supervisor.tick();
    }
    expect(a.calls).toEqual(['A:acquired', 'A:lost', 'A:acquired']);
    expect(a.supervisor.status().reacquireCount).toBe(1);
  });

  it('queda temporaria: sem banco nao ha posse; ao voltar, readquire; recuo exponencial limitado', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock);
    await a.supervisor.tick();
    server.up = false;
    clock.t += 5_000;
    await a.supervisor.tick();
    expect(a.lease.heldWithin(20_000)).toBe(false);
    expect(a.calls).toEqual(['A:acquired', 'A:lost']);
    const waits: number[] = [];
    for (let i = 0; i < 12; i++) {
      clock.t += 1_000;
      await a.supervisor.tick();
      const next = a.supervisor.status().nextAttemptAt;
      if (next) waits.push(Date.parse(next) - clock.t);
    }
    expect(Math.max(...waits)).toBeLessThanOrEqual(8_000);
    expect(a.supervisor.status().consecutiveFailures).toBeGreaterThan(2);
    expect(a.calls).toEqual(['A:acquired', 'A:lost']); // nunca iniciou coleta sem posse
    server.up = true;
    for (let i = 0; i < 12 && a.supervisor.status().state !== 'HELD'; i++) {
      clock.t += 1_000;
      await a.supervisor.tick();
    }
    expect(a.supervisor.status().state).toBe('HELD');
    expect(a.calls).toEqual(['A:acquired', 'A:lost', 'A:acquired']);
    expect(a.supervisor.status().unheldForMs).toBeNull();
  });

  it('sessao encerrada (pg_terminate_backend) sem reiniciar o banco: readquire', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock);
    await a.supervisor.tick();
    server.terminate(server.ownerOf('k')!);
    clock.t += 5_000;
    await a.supervisor.tick();
    for (let i = 0; i < 6 && a.supervisor.status().state !== 'HELD'; i++) {
      clock.t += 5_000;
      await a.supervisor.tick();
    }
    expect(a.calls).toEqual(['A:acquired', 'A:lost', 'A:acquired']);
    expect(server.ownerOf('k')).not.toBeNull();
  });

  it('falha em onLost nao impede a readquisicao', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const lease = createFastPollerLease({ client: server.client(), key: 'k', now: () => new Date(clock.t) });
    const events: string[] = [];
    const supervisor = createFastLeaseSupervisor({
      lease,
      now: () => clock.t,
      retryMinMs: 1,
      onAcquired: () => {
        events.push('acquired');
      },
      onLost: () => {
        throw new Error('stop falhou');
      },
      logger: { info() {}, warn() {}, error() {} },
    });
    await supervisor.tick();
    server.restart();
    for (let i = 0; i < 8; i++) {
      clock.t += 5_000;
      await supervisor.tick();
    }
    expect(events).toEqual(['acquired', 'acquired']);
  });
});

describe('supervisor da lease FAST: nunca dois donos', () => {
  it('dois processos: so um adquire; o outro fica em standby sem coletar', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock, 'A');
    const b = setup(server, clock, 'B');
    await a.supervisor.tick();
    await b.supervisor.tick();
    expect(a.supervisor.status().leaseHeld).toBe(true);
    expect(b.supervisor.status().leaseHeld).toBe(false);
    expect(b.supervisor.status().state).toBe('STANDBY');
    expect(b.calls).toEqual([]);
  });

  it('perda do dono: o outro assume; o antigo, ao voltar, NAO retoma enquanto o novo e dono', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const a = setup(server, clock, 'A');
    const b = setup(server, clock, 'B');
    await a.supervisor.tick();
    await b.supervisor.tick();
    let both = 0;
    const sample = () => {
      if (a.lease.heldWithin(20_000) && b.lease.heldWithin(20_000)) both++;
    };
    // a conexao de A morre (banco continua de pe)
    server.terminate(server.ownerOf('k')!);
    for (let i = 0; i < 20; i++) {
      clock.t += 5_000;
      await a.supervisor.tick();
      sample();
      await b.supervisor.tick();
      sample();
    }
    expect(both).toBe(0);
    const holders = [a, b].filter((x) => x.supervisor.status().leaseHeld);
    expect(holders).toHaveLength(1);
    // quem coleta e quem tem a posse: a coleta so inicia apos posse confirmada
    for (const x of [a, b]) {
      const acquired = x.calls.filter((c) => c.endsWith('acquired')).length;
      const lost = x.calls.filter((c) => c.endsWith('lost')).length;
      expect(acquired - lost).toBe(x.supervisor.status().leaseHeld ? 1 : 0);
    }
  });

  it('reinicio do PostgreSQL com disputa: no maximo um dono em qualquer instante', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const procs = [setup(server, clock, 'A'), setup(server, clock, 'B'), setup(server, clock, 'C')];
    for (const p of procs) await p.supervisor.tick();
    let violations = 0;
    for (let round = 0; round < 40; round++) {
      if (round === 5 || round === 20) server.restart();
      clock.t += 3_000;
      for (const p of procs) {
        await p.supervisor.tick();
        if (procs.filter((x) => x.lease.heldWithin(20_000)).length > 1) violations++;
      }
    }
    expect(violations).toBe(0);
    expect(procs.filter((x) => x.supervisor.status().leaseHeld)).toHaveLength(1);
  });

  it('lease desabilitada: nao faz nada', async () => {
    const lease = createFastPollerLease({ client: null });
    const calls: string[] = [];
    const supervisor = createFastLeaseSupervisor({
      lease,
      onAcquired: () => {
        calls.push('a');
      },
      onLost: () => {
        calls.push('l');
      },
      logger: { info() {}, warn() {}, error() {} },
    });
    await supervisor.tick();
    expect(supervisor.status().state).toBe('DISABLED');
    expect(calls).toEqual([]);
  });
});
