import type { FastPollerLeaseClient } from './fast-poller-lease';

/**
 * "Servidor PostgreSQL" simulado: advisory locks de SESSAO, PIDs de backend, queda, reinicio e
 * encerramento de sessao. Cada cliente (processo) tem UMA conexao dedicada, como a lease real.
 */
export class FakePg {
  up = true;
  private nextPid = 1000;
  /** chave -> pid da sessao dona */
  private locks = new Map<string, number>();
  private live = new Set<number>();
  restart(): void {
    this.locks.clear();
    this.live.clear(); // todas as conexoes existentes morrem
  }
  terminate(pid: number): void {
    this.live.delete(pid);
    for (const [key, owner] of this.locks) if (owner === pid) this.locks.delete(key);
  }
  ownerOf(key: string): number | null {
    return this.locks.get(key) ?? null;
  }
  client(): FastPollerLeaseClient & { pid(): number | null } {
    const server = this;
    let conn: number | null = null;
    /** conexao marcada como morta que o cliente ainda nao percebeu (primeira consulta falha). */
    let broken = false;
    const ensure = (): number => {
      if (!server.up) throw new Error('connection refused');
      if (conn !== null && !server.live.has(conn)) {
        if (!broken) {
          broken = true;
          throw new Error('Server has closed the connection');
        }
        conn = null;
        broken = false;
      }
      if (conn === null) {
        conn = ++server.nextPid;
        server.live.add(conn);
      }
      return conn;
    };
    return {
      pid: () => conn,
      async $queryRawUnsafe<T>(sql: string, ...values: unknown[]): Promise<T> {
        const pid = ensure();
        const key = String(values[0] ?? '');
        if (sql.includes('pg_try_advisory_lock')) {
          const owner = server.locks.get(key);
          if (owner === undefined || owner === pid) {
            server.locks.set(key, pid);
            return [{ ok: true }] as unknown as T;
          }
          return [{ ok: false }] as unknown as T;
        }
        if (sql.includes('pg_locks'))
          return [{ pid, held: server.locks.get(key) === pid }] as unknown as T;
        if (sql.includes('pg_backend_pid')) return [{ pid }] as unknown as T;
        if (sql.includes('pg_advisory_unlock')) {
          if (server.locks.get(key) === pid) server.locks.delete(key);
          return [{ released: true }] as unknown as T;
        }
        throw new Error('SQL inesperado');
      },
      async $disconnect(): Promise<void> {
        if (conn !== null) server.terminate(conn);
        conn = null;
        broken = false;
      },
    };
  }
}

