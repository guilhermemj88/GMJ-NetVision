import type { MplsHostOverview, MplsPw, MplsStateEvent, MplsVsi } from '@gmj/shared';
import type { HuaweiVplsCollection } from './huawei-vpls-snmp';

export interface MplsRepository {
  saveCollection(hostId: string, collection: HuaweiVplsCollection): Promise<void>;
  saveFailure(hostId: string, occurredAt: Date, safeMessage: string): Promise<void>;
  getHostOverview(hostId: string): Promise<MplsHostOverview>;
  listVsis(hostId: string): Promise<MplsVsi[]>;
  listPws(hostId: string, vsiId: string): Promise<MplsPw[] | null>;
  listEvents(hostId: string, limit: number): Promise<MplsStateEvent[]>;
  /**
   * Fallback SSH opt-in por equipamento. Assinaturas reconstruídas das duas
   * implementações desta linhagem (`prisma-mpls-repository`,
   * `demo-mpls-repository`) e dos consumidores `mpls-polling-service` e
   * `mpls-routes`.
   */
  isSshFallbackEnabled(hostId: string): Promise<boolean>;
  setSshFallbackEnabled(hostId: string, enabled: boolean): Promise<void>;
  recordSshFallbackAudit(entry: {
    hostId: string;
    actorId?: string | null;
    actorUsername?: string | null;
    previousValue: boolean;
    newValue: boolean;
    result: string;
    reason?: string;
  }): Promise<void>;
  /** Marca o poll como visto (usado pelo watchdog de coleta). */
  touchPolling(hostId: string, occurredAt: Date): Promise<void>;
  /** Lease de sessão SSH concorrente com orçamento por hora. */
  acquireSshLease(
    hostId: string,
    limits: { maxConcurrentSessions: number; sessionBudgetPerHour: number; staleAfterMs: number },
  ): Promise<{ ok: true; leaseId: string } | { ok: false; denial: 'CONCURRENCY' | 'BUDGET' }>;
  releaseSshLease(leaseId: string): Promise<void>;
  disconnect?(): Promise<void>;
}
