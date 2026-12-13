import type { HostRecord } from '@gmj/shared';
import type { HostRepository } from '../../persistence/host-repository';
import type { MplsRepository } from '../mpls-repository';
import { readVsiMcpProfiles, vsiMcpDeniedHosts, type VsiMcpAccessProfile } from './access-profile';
import { assessAll, effectiveProfiles, readCoveragePolicy, type CoverageAssessment, type CoverageFacts } from './coverage-policy';

/**
 * UNICA fonte de perfis do diagnostico MCP (broker E Web usam a mesma): arquivo explicito (piloto) + perfis DERIVADOS do inventario
 * pela politica de cobertura (`VSI_MCP_COVERAGE_FILE`). Sem o arquivo de cobertura o resultado e IDENTICO ao anterior
 * (`readVsiMcpProfiles`): nenhuma derivacao, nenhuma leitura de inventario.
 *
 * So le o inventario (equipamentos, sysDescr SNMP, estado MPLS); nunca abre o cofre de credenciais e nunca abre SSH.
 */
export interface VsiMcpProfileSourceDeps {
  env: NodeJS.ProcessEnv;
  hosts: Pick<HostRepository, 'listHosts' | 'listDetectedPlatforms'>;
  mpls: Pick<MplsRepository, 'getHostOverview'>;
  /** Ids dos equipamentos com mitigacao AUTO (somente leitura). Falha/ausencia => criticidade desconhecida (fail-closed). */
  autoHostIds?: () => Promise<ReadonlySet<string>>;
  now?: () => number;
  /** Cache do que vem do inventario (arquivos sao relidos a cada chamada). Padrao 30 s. */
  ttlMs?: number;
}

export interface VsiMcpCoverageSnapshot {
  hosts: HostRecord[];
  assessments: CoverageAssessment[];
}

export interface VsiMcpProfileSource {
  /** Perfis efetivos (explicitos + derivados) para broker e Web. */
  profiles(): Promise<VsiMcpAccessProfile[]>;
  /** Avaliacao por equipamento (somente leitura; usada pela Web e pelo relatorio). */
  coverage(): Promise<VsiMcpCoverageSnapshot>;
}

export function createVsiMcpProfileSource(deps: VsiMcpProfileSourceDeps): VsiMcpProfileSource {
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? 30_000;
  let cached: { at: number; hosts: HostRecord[]; facts: Map<string, CoverageFacts> } | null = null;

  async function inventory(): Promise<{ hosts: HostRecord[]; facts: Map<string, CoverageFacts> }> {
    if (cached && now() - cached.at < ttl) return cached;
    const hosts = await deps.hosts.listHosts();
    // So equipamentos com SSH utilizavel precisam de fatos (reduz leituras).
    const candidates = hosts.filter((h) => h.sshEnabled && h.ssh?.credentialConfigured);
    const platforms = deps.hosts.listDetectedPlatforms ? await deps.hosts.listDetectedPlatforms(candidates.map((h) => h.id)) : {};
    let autoIds: ReadonlySet<string> | null = null;
    try {
      autoIds = deps.autoHostIds ? await deps.autoHostIds() : null;
    } catch {
      autoIds = null; // desconhecido nunca vira "nao e AUTO"
    }
    const facts = new Map<string, CoverageFacts>();
    for (const host of candidates) {
      let vsiSupported: boolean | null = null;
      try {
        const overview = await deps.mpls.getHostOverview(host.id);
        vsiSupported = overview.capabilities.vsi ? true : overview.discoveryState === 'UNKNOWN' ? null : false;
      } catch {
        vsiSupported = null; // desconhecido nunca vira "sem VSI": a coleta ao vivo decide
      }
      facts.set(host.id, { platform: platforms[host.id] ?? null, vsiSupported, autoMitigation: autoIds === null ? null : autoIds.has(host.id) });
    }
    cached = { at: now(), hosts, facts };
    return cached;
  }

  async function snapshot(explicit: VsiMcpAccessProfile[]): Promise<VsiMcpCoverageSnapshot> {
    const policy = await readCoveragePolicy(deps.env.VSI_MCP_COVERAGE_FILE);
    const { hosts, facts } = await inventory();
    const assessments = assessAll(hosts, (id) => facts.get(id) ?? {}, { policy, denied: vsiMcpDeniedHosts(deps.env), explicitProfiles: explicit, now: now() });
    return { hosts, assessments };
  }

  return {
    async profiles() {
      const explicit = await readVsiMcpProfiles(deps.env.VSI_MCP_ACCESS_FILE);
      if (!(deps.env.VSI_MCP_COVERAGE_FILE ?? '').trim()) return explicit; // comportamento anterior, sem tocar no inventario
      // Politica ausente/invalida/insegura => nenhuma derivacao e nenhuma leitura de inventario ou de mitigacao: resultado IDENTICO ao
      // do arquivo explicito. Assim o drop-in `VSI_MCP_COVERAGE_FILE` pode ser instalado com o arquivo ainda ausente (inerte) e a
      // politica so passa a valer quando o arquivo for criado (relido a cada chamada, sem restart).
      if ((await readCoveragePolicy(deps.env.VSI_MCP_COVERAGE_FILE)) === null) return explicit;
      try {
        return effectiveProfiles(explicit, (await snapshot(explicit)).assessments);
      } catch {
        return explicit; // falha do inventario nunca amplia a cobertura
      }
    },
    async coverage() {
      return snapshot(await readVsiMcpProfiles(deps.env.VSI_MCP_ACCESS_FILE));
    },
  };
}
