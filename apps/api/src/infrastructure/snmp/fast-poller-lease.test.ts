import { describe, expect, it } from 'vitest';
import {
  createFastPollerLease,
  fastPollerLeaseKey,
  withSingleConnection,
  type FastPollerLeaseClient,
} from './fast-poller-lease';

/** Prisma fake com advisory lock de sessao: o "servidor" e o proprio fake. */
function fakeClient(options: { lockHeldElsewhere?: boolean } = {}) {
  const calls: string[] = [];
  let held = false;
  let pid = 4242;
  let hang = false;
  let disconnects = 0;
  const client: FastPollerLeaseClient = {
    async $queryRawUnsafe<T>(sql: string): Promise<T> {
      calls.push(sql);
      if (hang) return new Promise<T>(() => undefined);
      if (sql.includes('pg_locks')) return [{ pid, held }] as unknown as T;
      if (sql.includes('pg_try_advisory_lock')) {
        if (held) return [{ ok: true }] as unknown as T;
        if (options.lockHeldElsewhere) return [{ ok: false }] as unknown as T;
        held = true;
        return [{ ok: true }] as unknown as T;
      }
      if (sql.includes('pg_backend_pid')) return [{ pid }] as unknown as T;
      if (sql.includes('pg_advisory_unlock')) {
        held = false;
        return [{ released: true }] as unknown as T;
      }
      throw new Error(`SQL inesperado: ${sql}`);
    },
    async $disconnect(): Promise<void> {
      disconnects += 1;
    },
  };
  return {
    client,
    calls,
    disconnects: () => disconnects,
    /** Servidor que nao responde (consulta nunca termina). */
    setHang(value: boolean) {
      hang = value;
    },
    /** Libera o lock de fora (ex.: outro processo assume depois que a sessao antiga morreu). */
    steal() {
      held = true;
    },
    /** Simula reconexao do pool: nova sessao, portanto sem o lock antigo. */
    newSession(nextPid: number) {
      pid = nextPid;
      held = false;
    },
    /** O lock some mas o PID coincide (PostgreSQL reiniciou e reaproveitou o PID). */
    dropLockKeepPid() {
      held = false;
    },
  };
}

describe('posse unica do coletor FAST (advisory lock de sessao)', () => {
  it('lease desabilitada nao adquire e nao finge posse', async () => {
    const lease = createFastPollerLease({ client: null });
    expect(lease.status().enabled).toBe(false);
    await expect(lease.acquire()).resolves.toBe(false);
    await expect(lease.verify()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
  });

  it('primeiro processo adquire e registra o backend PID', async () => {
    const { client } = fakeClient();
    const lease = createFastPollerLease({ client, key: 'k' });
    await expect(lease.acquire()).resolves.toBe(true);
    const status = lease.status();
    expect(status.acquired).toBe(true);
    expect(status.holderBackendPid).toBe(4242);
    expect(status.acquiredAt).not.toBeNull();
  });

  it('segundo processo NAO adquire enquanto o primeiro e dono', async () => {
    const { client } = fakeClient({ lockHeldElsewhere: true });
    const lease = createFastPollerLease({ client, key: 'k' });
    await expect(lease.acquire()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
    expect(lease.status().lost).toBe(false);
  });

  it('perda de sessao invalida a posse (fail-closed)', async () => {
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k' });
    await lease.acquire();
    await expect(lease.verify()).resolves.toBe(true);

    fake.newSession(9999);
    await expect(lease.verify()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
    expect(lease.status().lost).toBe(true);
    expect(lease.status().lastError).toBe('LEASE_LOST');
  });

  it('release devolve o lock e permite nova aquisicao', async () => {
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k' });
    await lease.acquire();
    await lease.release();
    expect(lease.status().acquired).toBe(false);
    expect(fake.calls.some((sql) => sql.includes('pg_advisory_unlock'))).toBe(true);
    await expect(lease.acquire()).resolves.toBe(true);
  });

  it('erro de banco nunca vira posse otimista', async () => {
    const client: FastPollerLeaseClient = {
      async $queryRawUnsafe<T>(): Promise<T> {
        throw new Error('connection refused');
      },
      async $disconnect(): Promise<void> {},
    };
    const lease = createFastPollerLease({ client, key: 'k' });
    await expect(lease.acquire()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
    expect(lease.status().lastError).toContain('connection refused');
  });

  it('chave e estavel por instalacao e nao vaza credencial', () => {
    expect(fastPollerLeaseKey('IMPLANTAR')).toBe('netvision:fast-poller:IMPLANTAR');
    expect(fastPollerLeaseKey(undefined)).toBe('netvision:fast-poller:unidentified');
  });

  it('URL da lease fica presa a UMA conexao sem perder os demais parametros', () => {
    const url = withSingleConnection('postgresql://u:p@db:5432/netvision?schema=public');
    expect(url).toContain('connection_limit=1');
    expect(url).toContain('pool_timeout=10');
    expect(url).toContain('schema=public');
    expect(url).toContain('max_idle_connection_lifetime=0');
    expect(url).toContain('max_connection_lifetime=0');
    // The dedicated lease pool overrides incompatible general-pool settings.
    const custom = withSingleConnection('postgresql://u:p@db:5432/nv?connection_limit=3&max_idle_connection_lifetime=3&max_connection_lifetime=3&application_name=test');
    expect(custom).toContain('connection_limit=1');
    expect(custom).toContain('max_idle_connection_lifetime=0');
    expect(custom).toContain('max_connection_lifetime=0');
    expect(custom).toContain('application_name=test');
    expect(withSingleConnection(custom)).toBe(custom);
  });

  it('PostgreSQL reiniciado com PID coincidente: o lock ausente no servidor derruba a posse', async () => {
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k' });
    await lease.acquire();
    fake.dropLockKeepPid();
    await expect(lease.verify()).resolves.toBe(false);
    expect(lease.status().lost).toBe(true);
    expect(lease.status().lossCount).toBe(1);
    expect(lease.status().lostAt).not.toBeNull();
  });

  it('depois de uma perda, acquire() descarta a sessao antiga e readquire em sessao nova', async () => {
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k' });
    await lease.acquire();
    fake.newSession(7777);
    await lease.verify();
    expect(lease.status().acquired).toBe(false);
    const before = fake.disconnects();
    await expect(lease.acquire()).resolves.toBe(true);
    expect(fake.disconnects()).toBe(before + 1);
    expect(lease.status().acquired).toBe(true);
    expect(lease.status().holderBackendPid).toBe(7777);
    expect(lease.status().lastError).toBeNull();
    await expect(lease.verify()).resolves.toBe(true);
    expect(lease.status().lossCount).toBe(1);
  });

  it('readquisicao nao e possivel enquanto outro processo e o dono', async () => {
    const fake = fakeClient({ lockHeldElsewhere: true });
    const lease = createFastPollerLease({ client: fake.client, key: 'k' });
    await expect(lease.acquire()).resolves.toBe(false);
    await expect(lease.acquire()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
    expect(lease.heldWithin(60_000)).toBe(false);
  });

  it('heldWithin exige confirmacao recente: posse "velha" nao autoriza acao', async () => {
    let t = 1_000_000;
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k', now: () => new Date(t) });
    expect(lease.heldWithin(20_000)).toBe(false);
    await lease.acquire();
    expect(lease.heldWithin(20_000)).toBe(true);
    t += 19_000;
    expect(lease.heldWithin(20_000)).toBe(true);
    t += 2_000;
    expect(lease.heldWithin(20_000)).toBe(false);
    await lease.verify();
    expect(lease.heldWithin(20_000)).toBe(true);
    fake.newSession(1);
    await lease.verify();
    expect(lease.heldWithin(20_000)).toBe(false);
  });

  it('servidor que nao responde vira perda por prazo (nunca posse presumida)', async () => {
    const fake = fakeClient();
    const lease = createFastPollerLease({ client: fake.client, key: 'k', queryTimeoutMs: 30 });
    await lease.acquire();
    fake.setHang(true);
    await expect(lease.verify()).resolves.toBe(false);
    expect(lease.status().acquired).toBe(false);
    expect(lease.status().lastError).toContain('TIMEOUT');
    expect(lease.heldWithin(60_000)).toBe(false);
    await expect(lease.acquire()).resolves.toBe(false);
    fake.setHang(false);
    await expect(lease.acquire()).resolves.toBe(true);
  });
});
