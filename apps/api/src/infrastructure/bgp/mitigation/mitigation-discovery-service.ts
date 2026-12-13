import type { HostRecord } from '@gmj/shared';
import { bgpPlanLabels } from './aglink-bgp-plan';
import { exactMitigationNodesFromParsed, precedenceConflictNodes } from './mitigation-contract';
import type { BgpDiscoveryOutcome, DiscoveredBgpPeer } from '../bgp-discovery-service';
import { effectiveBandwidthBps } from './bandwidth-parser';
import { DEFAULT_MITIGATION_RT } from './mitigation-config';
import {
  allNodesOf,
  bogonDenyNodes,
  mitigationPermitNodes,
  parseHuaweiBgpPolicyConfiguration,
  parseHuaweiRoutePolicyNodes,
  permitNodesOf,
  resolvePeerInboundPolicy,
} from './huawei-bgp-policy-parser';
import type { BgpMitigationConfigSource } from './mitigation-config-source';
import { interfaceMitigationScope, type MitigationInterfaceScope } from './mitigation-scope';
import {
  DEFAULT_BOGON_PREFIX_LIST,
  DEFAULT_TARGET_PREFIX_LIST,
  prefixStatus,
  selectNodePair,
} from './mitigation-planner';
import type { MitigationAddressFamily, MitigationRepository } from './mitigation-repository';
import type { BandwidthSource, MitigationBlockReason, PrefixStatus } from './mitigation-types';

// Discovery DDoS (Fase 4) - READ-ONLY e SIMULATION_ONLY.
//
// Consome o discovery BGP existente (nao reimplementa a correlacao peer->interface),
// aplica o filtro de escopo por banda explicita na alias/description, resolve a policy
// de IMPORT e os nodes da route-policy e persiste o profile via MitigationRepository
// (nunca Prisma direto).
//
// Decisoes documentadas:
//  - identidade do profile: deviceId + interfaceId + addressFamily + policyName;
//    outra interface/familia e outro target, mesmo com policy compartilhada;
//  - SNAPSHOT_ONLY nunca persiste. RECONCILE_EXISTING nao cria targets.
//    REGISTER_NEW e reservado ao discovery explicitamente solicitado.
//  - currentPrefixCount e o MAIOR contador entre os peers da policy (a route-policy e
//    avaliada por sessao); qualquer peer com contagem desconhecida torna UNKNOWN;
//  - "node de mitigacao" e o node de PERMIT que aplica a route-target do motor
//    (deps.mitigationRt). O parser devolve as RTs por node e a classificacao acontece
//    aqui - um node normal que aplica outra RT nao e confundido com mitigacao;
//  - nome do cliente e derivado apenas removendo o token de banda do texto original,
//    que continua preservado em interfaceDescriptionRaw;
//  - interface que perdeu a banda sai do escopo: o profile NAO e apagado, mas o runtime
//    e marcado DISABLED para nunca seguir ativo em silencio;
//  - o DISCOVERY NAO E DONO do estado de mitigacao: ele atualiza readiness, planejamento
//    e timestamps, mas NUNCA sobrescreve o `state` de um runtime existente. Estados
//    confirmados ou inconclusivos (MITIGATED, MITIGATING, RECOVERING, RECOVERY_PENDING,
//    FAILED, RECONCILIATION_REQUIRED) so mudam por um caminho que PROVA o estado fisico
//    (comando verificado ou reconciliacao autorizada). Runtime NOVO nasce NORMAL - ou
//    RECONCILIATION_REQUIRED quando o profile ja nasce bloqueado/desconhecido.

/**
 * F1: estados que NAO pertencem ao discovery (fisicos, operacionais ou do
 * AUTO). Sair de escopo NUNCA pode apaga-los - so o proprio dono (comando
 * verificado, reconciliacao autorizada ou AUTO) muda estes valores. O
 * discovery so marca DISABLED a partir de NORMAL/DISABLED.
 */
const PRESERVED_OUT_OF_SCOPE_STATES: readonly string[] = [
  'ALERT_ONLY',
  'TRIGGER_PENDING',
  'MITIGATING',
  'MITIGATED',
  'RECOVERY_PENDING',
  'RECOVERING',
  'FAILED',
  'RECONCILIATION_REQUIRED',
];

/** Outro target (interface+familia) que usa a MESMA policy IN. */
export interface MitigationSharedTarget {
  interfaceId: string | null;
  interfaceName: string | null;
  customer: string | null;
  peerAddress: string;
  addressFamily: MitigationAddressFamily;
  prefixCount: number | null;
  prefixStatus: PrefixStatus;
}

export type MitigationReadiness = 'READY' | 'NOT_READY';

export type DiscoveryPersistence = 'SNAPSHOT_ONLY' | 'RECONCILE_EXISTING' | 'REGISTER_NEW';

export interface MitigationDiscoveryProfile {
  /** Candidates without a persisted identity require explicit discovery/review. */
  registrationStatus?: 'EXISTING' | 'CREATED_REVIEW_REQUIRED' | 'PENDING_REVIEW';
  /** Id do profile persistido; `null` para candidato sem policy. */
  profileId: string | null;
  /** `null` quando a policy IN nao pode ser resolvida (profile nao persistido). */
  policyName: string | null;
  /** Familia do alvo: IPv4 e IPv6 sao targets independentes. */
  addressFamily: MitigationAddressFamily;
  /** A policy IN deste target e usada por outro target/interface. */
  sharedPolicy: boolean;
  /** Os OUTROS targets que usam a mesma policy IN. */
  sharedPolicyTargets: MitigationSharedTarget[];
  /** Bloqueio preventivo da automacao futura (hoje: SHARED_POLICY). */
  autoBlockedReason: MitigationBlockReason | null;
  customer: string | null;
  interfaceId: string | null;
  interfaceName: string | null;
  interfaceDescriptionRaw: string | null;
  detectedBandwidthBps: bigint | null;
  effectiveBandwidthBps: bigint | null;
  bandwidthSource: BandwidthSource;
  peerAddresses: string[];
  prefixCount: number | null;
  prefixLimit: number;
  prefixStatus: PrefixStatus;
  /** Todos os nodes existentes na policy (permit + deny). */
  existingNodes: number[];
  /** Nodes de PERMIT que ja sao o node de mitigacao (RT + PREFIX8to24). */
  mitigationNodes: number[];
  /** Nodes de DENY que ja sao o node BOGONS. */
  bogonNodes?: number[];
  /** Prefix-list do node de DENY. */
  bogonPrefixList?: string;
  /** Prefix-list do node que aplica a RT. */
  targetPrefixList?: string;
  /** Node BOGONS planejado (par). */
  plannedBogonNode?: number | null;
  /** Node de mitigacao planejado (par). */
  plannedMitigationNode?: number | null;
  firstNormalNode: number | null;
  plannedNode: number | null;
  readiness: MitigationReadiness;
  blockedReason: MitigationBlockReason | null;
}

export interface MitigationDiscoveryResult {
  deviceId: string;
  scannedPeers: number;
  candidateInterfaces: number;
  ignoredNoBandwidth: number;
  createdProfiles: number;
  updatedProfiles: number;
  blockedProfiles: number;
  outOfScopeProfiles: string[];
  ambiguousPeers: string[];
  profiles: MitigationDiscoveryProfile[];
  warnings: string[];
  /** `false` = a leitura de configuracao do equipamento veio incompleta (SSH falhou). */
  configReadComplete?: boolean;
}

export interface BgpMitigationDiscoveryDeps {
  bgpDiscovery: { discover(device: HostRecord): Promise<BgpDiscoveryOutcome> };
  configSource: BgpMitigationConfigSource;
  repository: MitigationRepository;
  /** Limite de prefixos usado no guard de seguranca (default 100). */
  prefixLimit?: number;
  /** Route-target de mitigacao do motor; so ela classifica um node como mitigado. */
  mitigationRt?: string;
  now?: () => Date;
}

interface Candidate {
  peer: DiscoveredBgpPeer;
  scope: MitigationInterfaceScope;
}

/** Alvo operacional: uma interface, uma familia e a policy IN resolvida. */
interface MitigationTarget {
  policyName: string;
  interfaceId: string;
  addressFamily: MitigationAddressFamily;
  members: Candidate[];
}

// Ordem de precedencia do motivo de bloqueio (o mais especifico vence).
const BLOCK_PRIORITY: readonly MitigationBlockReason[] = [
  'INTERFACE_AMBIGUOUS',
  'READBACK_FAILED',
  'POLICY_NOT_FOUND',
  'PREFIX_LIMIT_EXCEEDED',
  'NO_SAFE_TEMPORARY_NODE',
];

function pickBlockReason(
  reasons: readonly (MitigationBlockReason | null)[],
): MitigationBlockReason | null {
  let best: MitigationBlockReason | null = null;
  for (const reason of reasons) {
    if (!reason) continue;
    if (best === null || BLOCK_PRIORITY.indexOf(reason) < BLOCK_PRIORITY.indexOf(best)) {
      best = reason;
    }
  }
  return best;
}

// Maior contador de prefixos entre os peers da policy. Qualquer peer com contagem
// desconhecida torna o resultado UNKNOWN - INFORMATIVO (UI/observabilidade) que
// NÃO bloqueia a mitigação; só o excesso (EXCEEDED) bloqueia.
export function aggregatePrefixCount(values: readonly (bigint | null)[]): number | null {
  if (values.length === 0) return null;
  if (values.some((value) => value === null)) return null;
  return Math.max(...values.map((value) => Number(value)));
}

export class BgpMitigationDiscoveryService {
  private readonly prefixLimit: number;
  private readonly mitigationRt: string;
  private readonly now: () => Date;

  constructor(private readonly deps: BgpMitigationDiscoveryDeps) {
    this.prefixLimit = deps.prefixLimit ?? 100;
    this.mitigationRt = deps.mitigationRt ?? DEFAULT_MITIGATION_RT;
    this.now = deps.now ?? (() => new Date());
  }

  /** Entrada principal: roda o discovery BGP existente e depois o de mitigacao. */
  async discoverMitigationProfiles(
    device: HostRecord,
    persistence: DiscoveryPersistence = 'REGISTER_NEW',
  ): Promise<MitigationDiscoveryResult> {
    if (persistence !== 'REGISTER_NEW')
      throw new Error('READ_ONLY_DISCOVERY_REQUIRES_PERSISTED_PEERS');
    const outcome = await this.deps.bgpDiscovery.discover(device);
    return this.discoverFromBgpOutcome(device, outcome, persistence);
  }

  /** Mesma logica, consumindo um resultado BGP ja obtido (testavel isolado). */
  async discoverFromBgpOutcome(
    device: HostRecord,
    outcome: BgpDiscoveryOutcome,
    persistence: DiscoveryPersistence = 'REGISTER_NEW',
  ): Promise<MitigationDiscoveryResult> {
    const now = this.now();
    const warnings: string[] = [...outcome.warnings];

    // UMA leitura agregada de configuracao por device - nunca um comando por peer.
    const snapshot = await this.deps.configSource.readMitigationConfig(device);
    warnings.push(...snapshot.warnings);

    const policies = snapshot.bgpConfiguration
      ? parseHuaweiBgpPolicyConfiguration(snapshot.bgpConfiguration)
      : null;
    const nodeMap = snapshot.routePolicyConfiguration
      ? parseHuaweiRoutePolicyNodes(snapshot.routePolicyConfiguration)
      : null;

    const existingProfiles = await this.deps.repository.listProfiles({ deviceId: device.id });
    const identity = (interfaceId: string | null, family: string, policy: string) =>
      JSON.stringify([interfaceId, family, policy]);
    const existingByIdentity = new Map(
      existingProfiles.map((profile) => [
        identity(profile.interfaceId, profile.addressFamily, profile.policyName),
        profile,
      ]),
    );

    const candidates: Candidate[] = [];
    const ambiguousPeers: string[] = [];
    /** Interfaces LIDAS com sucesso que perderam banda valida na DESCRIPTION. */
    const noBandwidthInterfaceIds = new Set<string>();
    let ignoredNoBandwidth = 0;

    for (const peer of outcome.peers) {
      if (peer.correlationStatus !== 'MATCHED' || !peer.interfaceId) {
        if (peer.correlationStatus === 'AMBIGUOUS') ambiguousPeers.push(peer.peerAddress);
        continue;
      }
      const scope = interfaceMitigationScope({
        alias: peer.interfaceAlias ?? '',
        description: peer.interfaceDescription ?? '',
      });
      if (!scope.inScope) {
        ignoredNoBandwidth += 1;
        noBandwidthInterfaceIds.add(peer.interfaceId);
        continue;
      }
      candidates.push({ peer, scope });
    }

    // Um TARGET e interface + familia + policy. Dois peers IPv4 em interfaces
    // diferentes (mesmo compartilhando a policy) sao dois targets distintos, e
    // IPv4 nunca se mistura com IPv6.
    const targets = new Map<string, MitigationTarget>();
    const unresolved: Candidate[] = [];
    for (const candidate of candidates) {
      const policyName = policies
        ? resolvePeerInboundPolicy(
            candidate.peer.peerAddress,
            candidate.peer.addressFamily,
            policies,
          )
        : null;
      const interfaceId = candidate.peer.interfaceId;
      if (!policyName || !interfaceId) {
        unresolved.push(candidate);
        continue;
      }
      const addressFamily = candidate.peer.addressFamily as MitigationAddressFamily;
      const key = [policyName, interfaceId, addressFamily].join('\u0000');
      const existing = targets.get(key);
      if (existing) existing.members.push(candidate);
      else targets.set(key, { policyName, interfaceId, addressFamily, members: [candidate] });
    }

    // Quantos targets usam a mesma policy IN (efeito real no equipamento).
    const targetsByPolicy = new Map<string, MitigationTarget[]>();
    for (const target of targets.values()) {
      const list = targetsByPolicy.get(target.policyName) ?? [];
      list.push(target);
      targetsByPolicy.set(target.policyName, list);
    }

    const profiles: MitigationDiscoveryProfile[] = [];
    const touchedProfileIds = new Set<string>();
    let createdProfiles = 0;
    let updatedProfiles = 0;

    const orderedTargets = [...targets.values()].sort(
      (left, right) =>
        left.policyName.localeCompare(right.policyName) ||
        left.interfaceId.localeCompare(right.interfaceId) ||
        left.addressFamily.localeCompare(right.addressFamily),
    );

    for (const target of orderedTargets) {
      const { policyName, interfaceId, addressFamily } = target;
      const group = target.members;
      const sorted = [...group].sort((left, right) =>
        left.peer.peerAddress.localeCompare(right.peer.peerAddress),
      );
      const primary = sorted[0]!;
      // A interface deste target ja e conhecida (vem da correlacao do peer).
      // Nao existe ambiguidade por outra interface usar a mesma policy: isso e
      // POLICY COMPARTILHADA, tratada como flag de seguranca abaixo.
      const sharingTargets = (targetsByPolicy.get(policyName) ?? []).filter(
        (candidate) => candidate !== target,
      );
      const sharedPolicy = sharingTargets.length > 0;
      const sharedPolicyTargets: MitigationSharedTarget[] = sharingTargets.map((other) => {
        const otherPeers = [...other.members].sort((left, right) =>
          left.peer.peerAddress.localeCompare(right.peer.peerAddress),
        );
        const otherPrimary = otherPeers[0]!;
        const otherPrefixCount = aggregatePrefixCount(
          otherPeers.map((item) => item.peer.cliReceivedPrefixes),
        );
        return {
          interfaceId: other.interfaceId,
          interfaceName: otherPrimary.peer.interfaceName,
          customer: otherPrimary.scope.customerDisplayName,
          peerAddress: otherPrimary.peer.peerAddress,
          addressFamily: other.addressFamily,
          prefixCount: otherPrefixCount,
          prefixStatus: prefixStatus(otherPrefixCount, this.prefixLimit),
        };
      });

      const policyNodes = nodeMap?.get(policyName) ?? null;
      const existingNodes = policyNodes ? allNodesOf(policyNodes) : [];
      const targetPrefixList = bgpPlanLabels(policyName, {
        targetPrefixList: DEFAULT_TARGET_PREFIX_LIST,
      }).targetPrefixList;
      // Mitigacao = node 2 CANONICO (permit + somente a RT, sem if-match) ou a
      // forma legada (permit + lista alvo + RT), que precisa aparecer no DTO
      // para o operador reconciliar. Nodes 1/2 continuam reservados no plano.
      const contract = policyNodes
        ? exactMitigationNodesFromParsed(policyNodes, this.mitigationRt)
        : null;
      const mitigationNodes = policyNodes
        ? [
            ...(contract?.mitigationOk ? [2] : []),
            ...mitigationPermitNodes(policyNodes, this.mitigationRt, targetPrefixList).filter(
              (node) => !(node === 2 && contract?.mitigationOk),
            ),
          ]
        : [];
      // BOGONS = DENY + if-match da prefix-list. Um deny qualquer NAO entra.
      const bogonNodes = policyNodes ? bogonDenyNodes(policyNodes, DEFAULT_BOGON_PREFIX_LIST) : [];
      const normalNodes = policyNodes
        ? permitNodesOf(policyNodes).filter((node) => !mitigationNodes.includes(node))
        : [];
      const nodeDecision = policyNodes
        ? selectNodePair({ normalNodes, occupiedNodes: existingNodes })
        : null;

      const prefixCount = aggregatePrefixCount(sorted.map((item) => item.peer.cliReceivedPrefixes));
      const status = prefixStatus(prefixCount, this.prefixLimit);

      // Node 0 precederia o par reservado 1/2: a policy nao esta no estado
      // esperado pelo contrato (a mitigacao ficaria inerte). Bloqueia a sugestao.
      const precedenceNodes = policyNodes ? precedenceConflictNodes(policyNodes) : [];
      if (precedenceNodes.length > 0)
        warnings.push(
          `policy ${policyName}: node ${precedenceNodes.join(', ')} precede o par reservado 1/2`,
        );
      const blockedReason = pickBlockReason([
        nodeMap === null ? 'READBACK_FAILED' : null,
        nodeMap !== null && policyNodes === null ? 'POLICY_NOT_FOUND' : null,
        precedenceNodes.length > 0 ? 'POLICY_CHANGED' : null,
        status === 'EXCEEDED' ? 'PREFIX_LIMIT_EXCEEDED' : null,
        nodeDecision?.blocked ? 'NO_SAFE_TEMPORARY_NODE' : null,
      ]);

      // plannedNode e SEMPRE reescrito (valor ou null) para nao sobreviver a uma
      // condicao que deixou de existir (nodes 1..9 ocupados, policy trocada, etc.).
      // Compatibilidade: plannedNode continua sendo o node de mitigacao.
      const plannedNode = nodeDecision?.pair?.mitigationNode ?? null;
      const plannedBogonNode = nodeDecision?.pair?.bogonNode ?? null;
      // Persistencia "best effort": sem a migration aplicada (ou com o banco
      // indisponivel) a ANALISE continua e a linha vai para o resultado com
      // profileId null + aviso explicito - nunca perdemos a descoberta.
      const existingProfile = existingByIdentity.get(
        identity(interfaceId, addressFamily, policyName),
      );
      const configurationChanged =
        persistence === 'SNAPSHOT_ONLY' &&
        existingProfile !== undefined &&
        (existingProfile.detectedBandwidthBps !== primary.scope.detectedBandwidthBps ||
          existingProfile.bandwidthSource !== primary.scope.bandwidthSource);
      if (configurationChanged)
        warnings.push(
          `policy ${policyName}: snapshot diverge da banda persistida; revisao necessaria, AUTO nao pronto`,
        );
      let persistedProfileId: string | null = existingProfile?.id ?? null;
      let persistedOverrideBps: bigint | null = existingProfile?.bandwidthOverrideBps ?? null;
      try {
        if (
          persistence !== 'SNAPSHOT_ONLY' &&
          (existingProfile || persistence === 'REGISTER_NEW')
        ) {
          const observationChanged =
            !existingProfile ||
            existingProfile.detectedBandwidthBps !== primary.scope.detectedBandwidthBps ||
            existingProfile.bandwidthSource !== primary.scope.bandwidthSource;
          const profile = observationChanged
            ? await this.deps.repository.upsertProfile({
                deviceId: device.id,
                policyName,
                interfaceId,
                addressFamily,
                detectedBandwidthBps: primary.scope.detectedBandwidthBps,
                bandwidthSource: primary.scope.bandwidthSource,
                ...(existingProfile ? {} : { prefixLimit: this.prefixLimit }),
              })
            : existingProfile!;
          persistedProfileId = profile.id;
          persistedOverrideBps = profile.bandwidthOverrideBps;
          touchedProfileIds.add(profile.id);
          if (existingProfile) updatedProfiles += 1;
          else {
            createdProfiles += 1;
            warnings.push(
              `profile ${profile.id}: cadastro ALERT_ONLY pendente de revisao; nenhuma autorizacao AUTO adicionada`,
            );
          }

          await this.deps.repository.replaceProfilePeers(
            profile.id,
            sorted.map((item) => ({
              peerAddress: item.peer.peerAddress,
              addressFamily: item.peer.addressFamily,
              primary: item.peer.peerAddress === primary.peer.peerAddress,
            })),
          );

          const runtime = await this.deps.repository.getRuntime(profile.id);
          await this.deps.repository.reconcileDiscoveryRuntime?.(
            profile.id,
            {
              lastValidatedAt: now,
              lastReconciledAt: now,
              ...(runtime && PRESERVED_OUT_OF_SCOPE_STATES.includes(runtime.state)
                ? {}
                : {
                    plannedNode,
                    plannedBogonNode,
                    plannedMitigationNode: plannedNode,
                  }),
              // F1: `state` pertence aos caminhos que PROVAM o estado fisico. O
              // discovery apenas INICIALIZA a linha (runtime novo) e preserva o
              // marcador administrativo DISABLED; qualquer outro
              // estado existente e PRESERVADO - o estado nunca vira NORMAL apenas
              // porque `blockedReason === null`.
              ...(runtime === null
                ? {
                    state:
                      blockedReason !== null
                        ? ('RECONCILIATION_REQUIRED' as const)
                        : ('NORMAL' as const),
                  }
                : {}),
            },
            runtime,
          );
        }
      } catch {
        persistedProfileId = null;
        warnings.push(
          `policy ${policyName}: nao foi possivel persistir o profile ` +
            `(banco indisponivel ou sem migration); a analise foi mantida`,
        );
      }

      profiles.push({
        registrationStatus: existingProfile
          ? 'EXISTING'
          : persistedProfileId
            ? 'CREATED_REVIEW_REQUIRED'
            : 'PENDING_REVIEW',
        profileId: persistedProfileId,
        policyName,
        addressFamily,
        sharedPolicy,
        sharedPolicyTargets,
        // Decisao operacional: policy compartilhada e AVISO, nao bloqueio.
        autoBlockedReason: null,
        customer: primary.scope.customerDisplayName,
        interfaceId: primary.peer.interfaceId,
        interfaceName: primary.peer.interfaceName,
        interfaceDescriptionRaw: primary.scope.descriptionRaw,
        detectedBandwidthBps: primary.scope.detectedBandwidthBps,
        effectiveBandwidthBps: effectiveBandwidthBps({
          detectedBandwidthBps: primary.scope.detectedBandwidthBps,
          bandwidthOverrideBps: persistedOverrideBps,
        }),
        bandwidthSource: primary.scope.bandwidthSource,
        peerAddresses: sorted.map((item) => item.peer.peerAddress),
        prefixCount,
        prefixLimit: this.prefixLimit,
        prefixStatus: status,
        existingNodes,
        mitigationNodes,
        bogonNodes,
        bogonPrefixList: DEFAULT_BOGON_PREFIX_LIST,
        targetPrefixList,
        firstNormalNode: nodeDecision?.firstNormalNode ?? null,
        plannedNode,
        plannedBogonNode,
        plannedMitigationNode: plannedNode,
        readiness: blockedReason === null && !configurationChanged ? 'READY' : 'NOT_READY',
        blockedReason,
      });
    }

    // Candidatos com banda mas sem policy IN resolvivel: reportados como NOT_READY,
    // sem persistir um profile com nome de policy inventado.
    for (const candidate of [...unresolved].sort((left, right) =>
      left.peer.peerAddress.localeCompare(right.peer.peerAddress),
    )) {
      const { peer, scope } = candidate;
      const prefixCount =
        peer.cliReceivedPrefixes === null ? null : Number(peer.cliReceivedPrefixes);
      profiles.push({
        profileId: null,
        policyName: null,
        addressFamily: peer.addressFamily as MitigationAddressFamily,
        sharedPolicy: false,
        sharedPolicyTargets: [],
        autoBlockedReason: null,
        customer: scope.customerDisplayName,
        interfaceId: peer.interfaceId,
        interfaceName: peer.interfaceName,
        interfaceDescriptionRaw: scope.descriptionRaw,
        detectedBandwidthBps: scope.detectedBandwidthBps,
        effectiveBandwidthBps: scope.detectedBandwidthBps,
        bandwidthSource: scope.bandwidthSource,
        peerAddresses: [peer.peerAddress],
        prefixCount,
        prefixLimit: this.prefixLimit,
        prefixStatus: prefixStatus(prefixCount, this.prefixLimit),
        existingNodes: [],
        mitigationNodes: [],
        bogonNodes: [],
        bogonPrefixList: DEFAULT_BOGON_PREFIX_LIST,
        targetPrefixList: DEFAULT_TARGET_PREFIX_LIST,
        firstNormalNode: null,
        plannedNode: null,
        plannedBogonNode: null,
        plannedMitigationNode: null,
        readiness: 'NOT_READY',
        blockedReason: policies === null ? 'READBACK_FAILED' : 'POLICY_NOT_FOUND',
      });
    }

    const outOfScopeProfiles =
      persistence === 'SNAPSHOT_ONLY'
        ? []
        : await this.reconcileOutOfScope(
            device,
            touchedProfileIds,
            noBandwidthInterfaceIds,
            now,
            warnings,
          );

    return {
      deviceId: device.id,
      scannedPeers: outcome.peers.length,
      candidateInterfaces: new Set(candidates.map((item) => item.peer.interfaceId)).size,
      ignoredNoBandwidth,
      createdProfiles,
      updatedProfiles,
      blockedProfiles: profiles.filter((profile) => profile.readiness === 'NOT_READY').length,
      outOfScopeProfiles,
      ambiguousPeers,
      profiles,
      warnings,
      configReadComplete:
        snapshot.bgpConfiguration !== null && snapshot.routePolicyConfiguration !== null,
    };
  }

  // Profiles que existiam, tinham peers e NAO apareceram neste discovery sairam de
  // escopo (perdeu banda, policy mudou). Nada e apagado: o runtime vira DISABLED e o
  // plannedNode antigo e limpo, para o profile parar de contar para mitigacao.
  private async reconcileOutOfScope(
    device: HostRecord,
    touchedProfileIds: ReadonlySet<string>,
    noBandwidthInterfaceIds: ReadonlySet<string>,
    now: Date,
    warnings: string[],
  ): Promise<string[]> {
    const outOfScope: string[] = [];
    for (const profile of await this.deps.repository.listProfiles({ deviceId: device.id })) {
      if (touchedProfileIds.has(profile.id)) continue;
      // AUTO-ALL: a interface foi LIDA com sucesso pelo device, mas a
      // DESCRIPTION deixou de entregar banda contratada valida => a autorizacao
      // AUTO por DESCRIPTION acabou. Limpar a banda detectada NAO derruba
      // mitigacao (REMOVE segue manual e o runtime nao e tocado); falha
      // TEMPORARIA de leitura nunca chega aqui (nao ha interface "sem banda").
      if (
        profile.interfaceId !== null &&
        noBandwidthInterfaceIds.has(profile.interfaceId) &&
        (profile.detectedBandwidthBps !== null || profile.bandwidthSource !== 'UNKNOWN')
      ) {
        await this.deps.repository.clearProfileDetectedBandwidth(profile.id);
        warnings.push(
          `policy ${profile.policyName}: DESCRIPTION sem banda contratada valida; ` +
            'autorizacao AUTO suspensa (mitigacao existente preservada)',
        );
      }
      const runtime = await this.deps.repository.getRuntime(profile.id);
      if (runtime?.state === 'DISABLED' && runtime.plannedNode === null) continue;
      const peers = await this.deps.repository.listProfilePeers(profile.id);
      if (peers.length === 0) continue;
      // F1: estado fisico/operacional NUNCA e apagado por sair de escopo - o
      // equipamento pode seguir mitigado e o par precisa continuar visivel
      // para o reconciler/REMOVE. Somente estados SEM mitigacao provada viram
      // DISABLED, como antes.
      const preserved = runtime !== null && PRESERVED_OUT_OF_SCOPE_STATES.includes(runtime.state);
      if (!preserved) {
        await this.deps.repository.reconcileDiscoveryRuntime?.(
          profile.id,
          {
            state: 'DISABLED',
            plannedNode: null,
            lastReconciledAt: now,
          },
          runtime,
        );
      }
      outOfScope.push(profile.policyName);
      warnings.push(
        preserved
          ? `policy ${profile.policyName}: fora do escopo automatico; runtime ${runtime!.state} PRESERVADO (o discovery nao apaga estado fisico)`
          : `policy ${profile.policyName}: fora do escopo automatico; runtime marcado como DISABLED (historico preservado)`,
      );
    }
    return outOfScope;
  }
}
