import snmp from 'net-snmp';
import type { SnmpClient, SnmpVarBind } from '../../domain/ports';
import {
  currentSnmpCategory,
  getDefaultSnmpGovernor,
  type SnmpRequestGovernor,
} from './snmp-governor';

/**
 * Real SNMP v2c/v3 client implementation using net-snmp library.
 * Supports configurable host, port, timeout, and retries.
 * Every get/walk passes through the shared request governor (rate, burst,
 * global/per-host concurrency and category budget).
 * Never exposes or logs community/auth passwords.
 */
export class SnmpClientImpl implements SnmpClient {
  private readonly timeout: number;
  private readonly retries: number;
  private readonly governor: SnmpRequestGovernor;
  private readonly activeSessions = new Map<string, Set<() => void>>();

  constructor(
    timeout: number = 5000,
    retries: number = 2,
    governor: SnmpRequestGovernor = getDefaultSnmpGovernor(),
  ) {
    this.timeout = timeout;
    this.retries = retries;
    this.governor = governor;
  }

  private trackSession(host: string, cancel: () => void): () => void {
    let sessions = this.activeSessions.get(host);
    if (!sessions) {
      sessions = new Set();
      this.activeSessions.set(host, sessions);
    }
    sessions.add(cancel);
    return () => {
      sessions!.delete(cancel);
      if (sessions!.size === 0) this.activeSessions.delete(host);
    };
  }

  /** Cancela sessões SNMP ativas do host (timeout/lease perdido) e retorna quantas foram encerradas. */
  cancelHost(host: string): number {
    const sessions = this.activeSessions.get(host);
    if (!sessions) return 0;
    const cancels = [...sessions];
    this.activeSessions.delete(host);
    for (const cancel of cancels) {
      try {
        cancel();
      } catch {
        // Sessão já encerrada.
      }
    }
    return cancels.length;
  }

  async get(
    host: string,
    oids: string[],
    options?: { community?: string; version?: 'v2c' | 'v3'; port?: number },
  ): Promise<SnmpVarBind[]> {
    if (options?.version === 'v3') {
      throw new Error('SNMPv3 is not implemented by SnmpClientImpl');
    }
    const release = await this.governor.acquire(host, currentSnmpCategory(), 'GET');
    return new Promise((resolve, reject) => {
      try {
        const community = options?.community ?? 'public';
        const port = options?.port ?? 161;
        const session = snmp.createSession(host, community, {
          port,
          timeout: this.timeout,
          retries: this.retries,
          version: snmp.Version2c,
        });

        let settled = false;
        let deadline: NodeJS.Timeout | undefined;
        let untrack: () => void = () => undefined;
        const finish = () => {
          if (deadline) clearTimeout(deadline);
          untrack();
          session.close();
          release();
        };
        const cancel = () => {
          if (settled) return;
          settled = true;
          finish();
          reject(new Error('SNMP operation cancelled'));
        };
        untrack = this.trackSession(host, cancel);
        deadline = setTimeout(
          () => {
            if (settled) return;
            settled = true;
            finish();
            reject(new Error('SNMP request deadline exceeded'));
          },
          this.timeout * (this.retries + 1) + 100,
        );
        deadline.unref?.();
        session.get(oids, (error: Error | null, varbinds: snmp.VarBind[]) => {
          if (settled) return;
          settled = true;
          finish();
          if (error) {
            reject(this.normalizeError(error, host, port));
            return;
          }
          const result: SnmpVarBind[] = varbinds
            .filter((vb: unknown) => !snmp.isVarbindError(vb as snmp.VarBind))
            .map((vb: snmp.VarBind) => ({
              oid: vb.oid,
              value: this.normalizeValue(vb.value),
            }));
          resolve(result);
        });
      } catch (error) {
        release();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async walk(
    host: string,
    oid: string,
    options?: {
      community?: string;
      version?: 'v2c' | 'v3';
      port?: number;
      /**
       * Limite de varbinds por walk. Default 4096 (comportamento historico);
       * tabelas grandes (JUNIPER-SUBSCRIBER-MIB) declaram um limite maior.
       */
      maxVarbinds?: number;
    },
  ): Promise<SnmpVarBind[]> {
    if (options?.version === 'v3') {
      throw new Error('SNMPv3 is not implemented by SnmpClientImpl');
    }
    const release = await this.governor.acquire(host, currentSnmpCategory(), 'WALK');
    return new Promise((resolve, reject) => {
      try {
        const community = options?.community ?? 'public';
        const port = options?.port ?? 161;
        const session = snmp.createSession(host, community, {
          port,
          timeout: this.timeout,
          retries: this.retries,
          version: snmp.Version2c,
        });

        const result: SnmpVarBind[] = [];
        const seenOids = new Set<string>();
        const subtreePrefix = `${oid}.`;
        const maxVarbinds = options?.maxVarbinds ?? 4096;
        let finished = false;
        let untrack: () => void = () => undefined;
        const finish = () => {
          untrack();
          session.close();
          release();
        };
        const cancel = () => {
          if (finished) return;
          finished = true;
          finish();
          reject(new Error('SNMP operation cancelled'));
        };
        untrack = this.trackSession(host, cancel);

        const doneCb = (error?: Error) => {
          if (finished) return;
          finished = true;
          finish();
          if (error) {
            reject(this.normalizeError(error, host, port));
            return;
          }
          resolve(result);
        };

        const feedCb = (varbinds: snmp.VarBind | snmp.VarBind[]) => {
          if (finished) return;
          const binds = Array.isArray(varbinds) ? varbinds : [varbinds];
          for (const vb of binds) {
            if (finished) return;
            if (snmp.isVarbindError(vb)) continue;

            if (!vb.oid.startsWith(subtreePrefix)) {
              doneCb();
              return;
            }

            if (seenOids.has(vb.oid)) {
              doneCb(new Error('SNMP walk repeated OID'));
              return;
            }
            seenOids.add(vb.oid);

            result.push({
              oid: vb.oid,
              value: this.normalizeValue(vb.value),
            });

            if (result.length >= maxVarbinds) {
              doneCb(new Error(`SNMP walk exceeded safety limit of ${maxVarbinds} values`));
              return;
            }
          }
        };

        session.walk(oid, feedCb, doneCb);
      } catch (error) {
        release();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async testConnectivity(
    host: string,
    port: number = 161,
    community: string = 'public',
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const session = snmp.createSession(host, community, {
        port,
        timeout: 3000,
        retries: 1,
        version: snmp.Version2c,
      });

      session.get(['1.3.6.1.2.1.1.1.0'], (error: Error | null) => {
        session.close();
        resolve(!error);
      });
    });
  }

  private normalizeValue(value: unknown): string | number | Uint8Array {
    if (value instanceof Buffer) return new Uint8Array(value);
    if (typeof value === 'number' || typeof value === 'string') return value;
    return String(value ?? '');
  }

  private normalizeError(error: Error, host: string, port: number): Error {
    const message = error.message?.toLowerCase() ?? '';
    if (message.includes('timeout')) return new Error(`SNMP timeout connecting to ${host}:${port}`);
    if (message.includes('econnrefused') || message.includes('unreachable')) {
      return new Error(`Host ${host} is unreachable`);
    }
    if (message.includes('authentication') || message.includes('badversion')) {
      return new Error(
        'SNMP authentication failed - check community/credentials and version compatibility',
      );
    }
    if (message.includes('nosuchobject') || message.includes('nosuchinstance')) {
      return new Error('SNMP object not found on target');
    }
    if (message.includes('repeated oid')) {
      return new Error(`SNMP walk repeated an OID on ${host}:${port}`);
    }
    if (message.includes('safety limit')) {
      return new Error(`SNMP walk exceeded safety limit on ${host}:${port}`);
    }
    return new Error(`SNMP error connecting to ${host}`);
  }
}

export function createSnmpClient(
  _host?: string,
  _port?: number,
  timeout?: number,
  retries?: number,
): SnmpClient {
  return new SnmpClientImpl(timeout, retries);
}
