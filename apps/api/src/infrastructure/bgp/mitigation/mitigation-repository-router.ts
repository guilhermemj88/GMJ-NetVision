import type {
  MitigationEventInput,
  MitigationExclusionInput,
  MitigationEventRecord,
  MitigationPeerExclusionFilter,
  MitigationPeerExclusionInput,
  MitigationPeerExclusionRecord,
  MitigationPeerInput,
  MitigationProfileInput,
  MitigationProfileListFilter,
  MitigationProfilePeerRecord,
  MitigationProfileRecord,
  MitigationRepository,
  MitigationRuntimePatch,
  MitigationRuntimeRecord,
  MitigationSimulationInput,
  MitigationSimulationRecord,
} from './mitigation-repository';
import type {
  MitigationAutoTrafficDirection,
  MitigationProfileMode,
  MitigationState,
} from './mitigation-types';

// A migration da mitigacao ainda NAO esta aplicada em producao.
//
// Sem tabela, qualquer escrita no Prisma estoura ("relation does not exist") e a
// descoberta morreria junto. Este roteador escolhe o destino em tempo de chamada:
//   - schema pronto  -> repositorio real (Postgres)
//   - schema ausente -> espelho em memoria do processo
//
// Efeito pratico: DESCOBRIR CLIENTES funciona HOJE (analisa e mostra os clientes,
// guardando em memoria) e passa a persistir de forma duravel no dia em que a
// migration for aplicada. O health continua dizendo que o banco nao esta migrado.
export class RoutingMitigationRepository implements MitigationRepository {
  constructor(
    private readonly primary: MitigationRepository,
    private readonly fallback: MitigationRepository,
    private readonly usePrimary: () => Promise<boolean>,
    /**
     * A tabela da exclusao PREVENTIVA por peer pode nao existir mesmo com o
     * schema do perfil migrado (migration separada). Quando o probe dela diz
     * "nao", so estas tres chamadas caem para o espelho em memoria - o resto do
     * repositorio continua no banco.
     */
    private readonly usePrimaryPeerExclusion?: () => Promise<boolean>,
  ) {}

  private async target(): Promise<MitigationRepository> {
    try {
      return (await this.usePrimary()) ? this.primary : this.fallback;
    } catch {
      return this.fallback;
    }
  }

  async upsertProfile(input: MitigationProfileInput): Promise<MitigationProfileRecord> {
    return (await this.target()).upsertProfile(input);
  }

  async getProfile(id: string): Promise<MitigationProfileRecord | null> {
    return (await this.target()).getProfile(id);
  }

  async listProfiles(filter?: MitigationProfileListFilter): Promise<MitigationProfileRecord[]> {
    return (await this.target()).listProfiles(filter);
  }

  async setProfileMode(id: string, mode: MitigationProfileMode): Promise<void> {
    return (await this.target()).setProfileMode(id, mode);
  }

  async setProfileEnabled(id: string, enabled: boolean): Promise<void> {
    return (await this.target()).setProfileEnabled(id, enabled);
  }

  async setProfileExclusion(id: string, input: MitigationExclusionInput): Promise<void> {
    return (await this.target()).setProfileExclusion(id, input);
  }

  private async peerExclusionTarget(): Promise<MitigationRepository> {
    const base = await this.target();
    if (base !== this.primary || !this.usePrimaryPeerExclusion) return base;
    try {
      return (await this.usePrimaryPeerExclusion()) ? this.primary : this.fallback;
    } catch {
      return this.fallback;
    }
  }

  async setPeerExclusion(
    input: MitigationPeerExclusionInput,
  ): Promise<MitigationPeerExclusionRecord | null> {
    return (await this.peerExclusionTarget()).setPeerExclusion(input);
  }

  async getPeerExclusion(peerId: string): Promise<MitigationPeerExclusionRecord | null> {
    return (await this.peerExclusionTarget()).getPeerExclusion(peerId);
  }

  async listPeerExclusions(
    filter?: MitigationPeerExclusionFilter,
  ): Promise<MitigationPeerExclusionRecord[]> {
    return (await this.peerExclusionTarget()).listPeerExclusions(filter);
  }

  async setProfileBandwidthOverride(
    id: string,
    bandwidthOverrideBps: bigint | null,
  ): Promise<void> {
    return (await this.target()).setProfileBandwidthOverride(id, bandwidthOverrideBps);
  }

  async setProfileAutoTrafficDirection(
    id: string,
    direction: MitigationAutoTrafficDirection | null,
  ): Promise<void> {
    return (await this.target()).setProfileAutoTrafficDirection(id, direction);
  }

  async setInterfaceAutoTrafficDirection(
    interfaceId: string,
    direction: MitigationAutoTrafficDirection | null,
  ): Promise<void> {
    return (await this.target()).setInterfaceAutoTrafficDirection(interfaceId, direction);
  }

  async setProfileAutoModeExempt(id: string, exempt: boolean): Promise<void> {
    return (await this.target()).setProfileAutoModeExempt(id, exempt);
  }

  async setProfileAutoPromotedBySweep(id: string, promoted: boolean): Promise<void> {
    return (await this.target()).setProfileAutoPromotedBySweep(id, promoted);
  }

  async clearProfileDetectedBandwidth(id: string): Promise<void> {
    return (await this.target()).clearProfileDetectedBandwidth(id);
  }

  async replaceProfilePeers(
    profileId: string,
    peers: MitigationPeerInput[],
  ): Promise<MitigationProfilePeerRecord[]> {
    return (await this.target()).replaceProfilePeers(profileId, peers);
  }

  async listProfilePeers(profileId: string): Promise<MitigationProfilePeerRecord[]> {
    return (await this.target()).listProfilePeers(profileId);
  }

  async upsertRuntime(
    profileId: string,
    patch: MitigationRuntimePatch,
  ): Promise<MitigationRuntimeRecord> {
    return (await this.target()).upsertRuntime(profileId, patch);
  }

  /**
   * Repasse do CAS de runtime para o alvo atual. O roteador já delegava todos
   * os outros métodos; este faltava na implementação recuperada, embora o
   * contrato do repositório (e as duas implementações reais) o exijam.
   */
  async reconcileDiscoveryRuntime(
    profileId: string,
    patch: MitigationRuntimePatch,
    expected: MitigationRuntimeRecord | null,
  ): Promise<void> {
    return (await this.target()).reconcileDiscoveryRuntime(profileId, patch, expected);
  }

  async getRuntime(profileId: string): Promise<MitigationRuntimeRecord | null> {
    return (await this.target()).getRuntime(profileId);
  }

  async listRuntimeByState(states: MitigationState[]): Promise<MitigationRuntimeRecord[]> {
    return (await this.target()).listRuntimeByState(states);
  }

  async createSimulation(input: MitigationSimulationInput): Promise<MitigationSimulationRecord> {
    return (await this.target()).createSimulation(input);
  }

  async listSimulations(profileId: string, limit?: number): Promise<MitigationSimulationRecord[]> {
    return (await this.target()).listSimulations(profileId, limit);
  }

  async createEvent(input: MitigationEventInput): Promise<MitigationEventRecord> {
    return (await this.target()).createEvent(input);
  }

  async listEvents(profileId: string, limit?: number): Promise<MitigationEventRecord[]> {
    return (await this.target()).listEvents(profileId, limit);
  }

  async deleteProfile(id: string): Promise<void> {
    return (await this.target()).deleteProfile(id);
  }
}

/** Cache curto do probe: evita bater no banco a cada chamada do repositorio. */
export function createCachedSchemaCheck(
  probe: () => Promise<{ migrationReady: boolean; databaseReady: boolean }>,
  ttlMs = 15_000,
  now: () => number = () => Date.now(),
): () => Promise<boolean> {
  let cached: { value: boolean; at: number } | null = null;
  return async () => {
    const current = now();
    if (cached && current - cached.at < ttlMs) return cached.value;
    let value = false;
    try {
      const result = await probe();
      value = result.databaseReady && result.migrationReady;
    } catch {
      value = false;
    }
    cached = { value, at: current };
    return value;
  };
}
