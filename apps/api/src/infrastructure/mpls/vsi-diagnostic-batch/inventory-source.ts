import type { HostRepository } from '../../persistence/host-repository';
import type { MplsRepository } from '../mpls-repository';
import type { CoverageFacts } from '../vsi-mcp/coverage-policy';
import type { BatchHost } from './eligibility';

/**
 * Fonte somente leitura do inventario para o lote (mesmos fatos que a cobertura MCP usa, sem tocar nela): equipamentos, sysDescr/sysName
 * SNMP, estado MPLS e quais hosts tem mitigacao AUTO. Nunca abre o cofre de credenciais e nunca abre SSH.
 */
export interface BatchInventory {
  hosts: BatchHost[];
  facts: (hostId: string) => CoverageFacts;
}
export interface BatchInventorySource {
  load(): Promise<BatchInventory>;
}
export interface BatchInventoryDeps {
  hosts: Pick<HostRepository, 'listHosts' | 'listDetectedPlatforms'>;
  mpls: Pick<MplsRepository, 'getHostOverview'>;
  /** Hosts com mitigacao AUTO; falha/ausencia => criticidade DESCONHECIDA (fail-closed). */
  autoHostIds?: () => Promise<ReadonlySet<string>>;
}

export function createBatchInventorySource(deps: BatchInventoryDeps): BatchInventorySource {
  return {
    async load() {
      const hosts = await deps.hosts.listHosts();
      const candidates = hosts.filter((h) => h.sshEnabled && h.ssh?.credentialConfigured);
      const platforms = deps.hosts.listDetectedPlatforms ? await deps.hosts.listDetectedPlatforms(candidates.map((h) => h.id)) : {};
      let autoIds: ReadonlySet<string> | null = null;
      try {
        autoIds = deps.autoHostIds ? await deps.autoHostIds() : null;
      } catch {
        autoIds = null;
      }
      const facts = new Map<string, CoverageFacts>();
      for (const host of hosts) {
        let vsiSupported: boolean | null = null;
        if (candidates.includes(host)) {
          try {
            const overview = await deps.mpls.getHostOverview(host.id);
            vsiSupported = overview.capabilities.vsi ? true : overview.discoveryState === 'UNKNOWN' ? null : false;
          } catch {
            vsiSupported = null;
          }
        }
        facts.set(host.id, { platform: platforms[host.id] ?? null, vsiSupported, autoMitigation: autoIds === null ? null : autoIds.has(host.id) });
      }
      return { hosts, facts: (id) => facts.get(id) ?? {} };
    },
  };
}
