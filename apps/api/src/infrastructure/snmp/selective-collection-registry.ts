/**
 * Registro do plano vigente da coleta seletiva. Mantém o último plano válido em memória e o
 * revalida periodicamente (ou sob demanda). Em falha de leitura, preserva o último plano conhecido
 * e registra o erro — nunca "esvazia" a propriedade por um erro transitório, para que o POLL normal
 * não volte a gravar tráfego de interfaces que pertencem à coleta seletiva.
 *
 * Também expõe `ownedInterfaceIds(hostId)` para o `SnmpService` (dono único da categoria tráfego).
 */
import type { SnmpSelectivePlan, SnmpSelectivePlanHost } from '@gmj/shared';
import type { SelectiveTrafficOwnership } from './snmp-service';

export interface SelectiveCollectionRegistryOptions {
  load: () => Promise<SnmpSelectivePlan>;
  refreshIntervalMs?: number;
  now?: () => number;
  log?: (message: string, meta: Record<string, unknown>) => void;
}

export interface SelectiveCollectionRegistrySnapshot {
  operator: string | null;
  generatedAtMs: number | null;
  loadedAtMs: number | null;
  refreshIntervalMs: number;
  hosts: number;
  groups: number;
  interfaces: number;
  lastError: string | null;
}

const EMPTY_PLAN: SnmpSelectivePlan = {
  operator: '',
  generatedAtMs: 0,
  normalCadenceSeconds: 180,
  hosts: [],
};

export class SelectiveCollectionRegistry implements SelectiveTrafficOwnership {
  private readonly refreshIntervalMs: number;
  private readonly now: () => number;
  private readonly log: SelectiveCollectionRegistryOptions['log'];
  private plan: SnmpSelectivePlan = EMPTY_PLAN;
  private owned = new Map<string, ReadonlySet<string>>();
  private loadedAt: number | null = null;
  private lastError: string | null = null;
  private inFlight: Promise<void> | null = null;
  private version = 0;

  constructor(private readonly options: SelectiveCollectionRegistryOptions) {
    this.refreshIntervalMs = Math.max(1_000, Math.floor(options.refreshIntervalMs ?? 60_000));
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  /** Recarrega o plano se a última leitura bem-sucedida venceu. Nunca lança. */
  async refreshIfDue(now = this.now()): Promise<void> {
    if (this.loadedAt !== null && now - this.loadedAt < this.refreshIntervalMs) return;
    await this.refresh();
  }

  /** Força a releitura do plano (escritas da configuração chamam após salvar). Nunca lança. */
  async refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      try {
        const plan = await this.options.load();
        this.applyPlan(plan);
        this.loadedAt = this.now();
        this.lastError = null;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.log?.('falha ao carregar plano da coleta seletiva; mantendo último plano conhecido', {
          error: this.lastError,
        });
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  private applyPlan(plan: SnmpSelectivePlan): void {
    const owned = new Map<string, Set<string>>();
    for (const host of plan.hosts) {
      const set = owned.get(host.hostId) ?? new Set<string>();
      for (const group of host.groups) {
        for (const id of group.interfaceIds) set.add(id);
      }
      if (set.size) owned.set(host.hostId, set);
    }
    this.plan = plan;
    this.owned = owned;
    this.version += 1;
  }

  ownedInterfaceIds(hostId: string): ReadonlySet<string> {
    return this.owned.get(hostId) ?? EMPTY_SET;
  }

  hosts(): readonly SnmpSelectivePlanHost[] {
    return this.plan.hosts;
  }

  getPlan(): SnmpSelectivePlan {
    return this.plan;
  }

  /** Incrementa a cada plano aplicado; o poller usa para reconciliar o estado sem recompilar a cada tick. */
  getVersion(): number {
    return this.version;
  }

  getLoadedAt(): number | null {
    return this.loadedAt;
  }

  snapshot(): SelectiveCollectionRegistrySnapshot {
    let groups = 0;
    let interfaces = 0;
    for (const host of this.plan.hosts) {
      groups += host.groups.length;
      for (const group of host.groups) interfaces += group.interfaceIds.length;
    }
    return {
      operator: this.plan.operator || null,
      generatedAtMs: this.plan.generatedAtMs || null,
      loadedAtMs: this.loadedAt,
      refreshIntervalMs: this.refreshIntervalMs,
      hosts: this.plan.hosts.length,
      groups,
      interfaces,
      lastError: this.lastError,
    };
  }
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();
