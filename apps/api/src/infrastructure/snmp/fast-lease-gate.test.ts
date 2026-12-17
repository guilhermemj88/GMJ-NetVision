import { describe, expect, it } from 'vitest';
import { createFastPollerLease, fastLeaseAllowsAction, leaseGatedTick } from './fast-poller-lease';
import { createFastLeaseSupervisor } from './fast-lease-supervisor';
import { FakePg } from './fast-lease-fake-pg.testutil';
import { MitigationAutoRuntime } from '../../worker/mitigation/mitigation-auto-runtime';

/**
 * Processo completo simulado: lease + supervisor + MitigationAutoRuntime REAL, com um "motor" que apenas
 * registra a decisao de mitigar (NENHUM comando real; nada e enviado a equipamento).
 */
function makeProcess(name: string, server: FakePg, clock: { t: number }, mitigations: string[]) {
  const lease = createFastPollerLease({
    client: server.client(),
    key: 'k',
    now: () => new Date(clock.t),
    queryTimeoutMs: 50,
  });
  const supervisor = createFastLeaseSupervisor({
    lease,
    now: () => clock.t,
    retryMinMs: 1_000,
    retryMaxMs: 4_000,
    onAcquired() {},
    onLost() {},
    logger: { info() {}, warn() {}, error() {} },
  });
  let engineCalls = 0;
  const blocked = { n: 0 };
  const gated = leaseGatedTick(
    true,
    lease,
    20_000,
    async () => {
      engineCalls += 1;
      mitigations.push(`${name}@${clock.t}`); // "decidiu mitigar" neste ciclo
      return [{ at: new Date(clock.t).toISOString(), profileId: 'p1', outcome: 'ACTIVATED' } as never];
    },
    () => {
      blocked.n += 1;
    },
  );
  const runtime = new MitigationAutoRuntime({
    engine: { tick: gated },
    intervalMs: 5_000,
    now: () => new Date(clock.t),
  } as never);
  return { lease, supervisor, runtime, engineCalls: () => engineCalls, blocked };
}

describe('porta de acao do AUTO ligada a posse (fail-closed)', () => {
  it('fastLeaseAllowsAction: sem ENFORCE nao exige posse; com ENFORCE exige posse fresca', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const lease = createFastPollerLease({ client: server.client(), key: 'k', now: () => new Date(clock.t) });
    expect(fastLeaseAllowsAction(false, lease, 20_000)).toBe(true);
    expect(fastLeaseAllowsAction(true, lease, 20_000)).toBe(false);
    await lease.acquire();
    expect(fastLeaseAllowsAction(true, lease, 20_000)).toBe(true);
    clock.t += 30_000;
    expect(fastLeaseAllowsAction(true, lease, 20_000)).toBe(false); // confirmacao velha nao vale
  });

  it('posse perdida: o motor NAO e chamado (nenhuma decisao/mitigacao) ate readquirir; depois retoma', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const mitigations: string[] = [];
    const p = makeProcess('A', server, clock, mitigations);
    await p.supervisor.tick();
    await p.runtime.tickOnce();
    expect(p.engineCalls()).toBe(1);

    server.up = false; // banco cai
    clock.t += 5_000;
    await p.supervisor.tick(); // detecta a perda
    for (let i = 0; i < 6; i++) {
      clock.t += 5_000;
      await p.supervisor.tick();
      await p.runtime.tickOnce();
    }
    expect(p.engineCalls()).toBe(1); // nada decidiu enquanto sem posse
    expect(p.blocked.n).toBeGreaterThanOrEqual(6);
    expect(mitigations).toHaveLength(1);

    server.up = true;
    for (let i = 0; i < 8 && !p.lease.heldWithin(20_000); i++) {
      clock.t += 5_000;
      await p.supervisor.tick();
    }
    await p.runtime.tickOnce();
    expect(p.engineCalls()).toBe(2); // retomou sem reiniciar o processo
  });

  it('AUSENCIA DE EXECUCAO DUPLICADA: dois processos, quedas e reinicios — cada ciclo decide em no maximo um', async () => {
    const server = new FakePg();
    const clock = { t: 1_000_000 };
    const mitigations: string[] = [];
    const a = makeProcess('A', server, clock, mitigations);
    const b = makeProcess('B', server, clock, mitigations);
    const duplicates: number[] = [];
    for (let cycle = 0; cycle < 120; cycle++) {
      if (cycle === 20 || cycle === 60) server.restart(); // PostgreSQL reinicia
      if (cycle === 40) server.terminate(server.ownerOf('k') ?? -1); // so a sessao do dono cai
      if (cycle >= 80 && cycle < 90) server.up = false; // queda longa
      else server.up = true;
      clock.t += 5_000;
      const before = mitigations.length;
      await Promise.all([a.supervisor.tick(), b.supervisor.tick()]);
      await Promise.all([a.runtime.tickOnce(), b.runtime.tickOnce()]);
      const decided = mitigations.slice(before).filter((m) => m.endsWith(`@${clock.t}`));
      if (decided.length > 1) duplicates.push(cycle);
    }
    expect(duplicates).toEqual([]);
    expect(mitigations.length).toBeGreaterThan(50); // continuou decidindo (alguem sempre retomou)
    // no fim exatamente um dono
    expect([a, b].filter((x) => x.lease.heldWithin(20_000))).toHaveLength(1);
  });
});
