export type VsiDiagnosticStatus = 'OK' | 'WARNING' | 'FAILED' | 'INSUFFICIENT_DATA';
export type VsiDiagnosticCategory =
  | 'VSI'
  | 'PW'
  | 'UNDERLAY'
  | 'LOOPBACK_REACHABILITY'
  | 'ROUTE'
  | 'AC'
  | 'ETH_TRUNK'
  | 'INTERFACE'
  | 'ERRORS'
  | 'L3'
  | 'MAC';
export interface VsiDiagnosticEvidence {
  id: string;
  hostId: string;
  source: 'PERSISTED_SNMP' | 'LIVE_SSH' | 'RECENT_METRICS';
  observedAt: string | null;
  collectedAt: string;
  command: string | null;
  output: string;
  durationMs?: number;
  errorCode?: string;
  complete?: boolean;
  sha256?: string;
  diagnosticId?: string;
}
export interface VsiDiagnosticCheck {
  id: string;
  category: VsiDiagnosticCategory;
  label: string;
  status: VsiDiagnosticStatus;
  hostId: string;
  message: string;
  evidence: string[];
  durationMs: number;
  certainty: 'CONFIRMED' | 'PROBABLE' | 'INCONCLUSIVE';
  required: boolean;
}
export interface VsiDiagnosticVsiFacts {
  vsiId: number | null;
  status: 'UP' | 'DOWN' | null;
  peers: Array<{
    address: string;
    vcId: number | null;
    state: 'UP' | 'DOWN' | null;
    inboundLabel: number | null;
    outboundLabel: number | null;
    tunnel: string | null;
  }>;
}
export interface VsiDiagnosticEndpoint {
  hostId: string;
  name: string;
  vsiId: string | null;
  vsiName: string | null;
  loopback: {
    address: string;
    interfaceName: string;
    routingContext: 'GLOBAL';
    evidence: string[];
  } | null;
  association: 'LOCAL' | 'PERSISTED_REMOTE_ID' | 'EXACT_INVENTORY_IP';
  observedVsi?: VsiDiagnosticVsiFacts;
}
export interface VsiDiagnosticProbe {
  sourceHostId: string;
  destinationHostId: string;
  source: string;
  destination: string;
  routingContext: 'GLOBAL';
  lossPercent: number | null;
  rttMs: { min: number; avg: number; max: number } | null;
  hops: Array<{ ttl: number; address: string | null; timesMs: number[] }>;
  status: VsiDiagnosticStatus;
  transmitted?: number;
  received?: number;
  tracerouteNotExecutedReason?: 'NOT_HOMOLOGATED';
}
/**
 * Autorização observada dos comandos de UMA execução num PE. Nunca afirma
 * privilégio da conta nem autorização de comandos não executados.
 */
export type VsiCommandAuthorization =
  'CONFIRMED_FOR_EXECUTED_COMMANDS' | 'NOT_CONFIRMED' | 'NOT_EXECUTED';
/**
 * Por que a autorização NÃO ficou confirmada num PE (somente quando `commandAuthorization === 'NOT_CONFIRMED'`):
 * COLLECTION_INCOMPLETE = a coleta principal não fechou; PROBE_NOT_AUTHORIZED = o ping foi RECUSADO pelo perfil antes de qualquer SSH
 * (par solicitado fora do `approvedProbe`); PROBE_NOT_RECOGNIZED = ping enviado, saída inválida/incompleta; PROBE_NOT_RUN = ping não
 * executado (ex.: etapa anterior bloqueou); COMMAND_NOT_ACCEPTED = algum comando da coleta principal voltou sem evidência válida.
 */
export type VsiNotConfirmedReason =
  | 'COLLECTION_INCOMPLETE'
  | 'PROBE_NOT_AUTHORIZED'
  | 'PROBE_NOT_RECOGNIZED'
  | 'PROBE_NOT_RUN'
  | 'COMMAND_NOT_ACCEPTED';
export interface VsiDiagnosticEndpointAccess {
  hostId: string;
  name: string;
  /** Conta de serviço SSH usada no PE; somente o username, nunca segredo. */
  sshUsername: string | null;
  commandAuthorization: VsiCommandAuthorization;
  /** Comandos da coleta principal e do ping (NÃO inclui a etapa MAC, contada à parte). */
  executedCommands: number;
  acceptedCommands: number;
  /** Comandos da etapa Aprendizado MAC (sessão extra, informativa; não entra na confirmação acima). */
  macCommandsExecuted?: number;
  macCommandsAccepted?: number;
  notConfirmedReason?: VsiNotConfirmedReason;
  /** O nível AAA da sessão não é consultado de forma independente. */
  devicePrivilegeLevel: 'NOT_VERIFIED';
}
/** Informativo; não participa do veredito. RBAC do NetVision está em `operator`. */
export interface VsiDiagnosticExecutionContext {
  endpoints: VsiDiagnosticEndpointAccess[];
}
/**
 * Descoberta PROGRESSIVA do PE remoto (inventario incompleto = limitacao de evidencia, nao impedimento). Nunca presume um PE remoto:
 * so aparece em `selectedHostId` o equipamento comprovado por evidencia real e associado de forma unica ao inventario.
 */
export type VsiDiscoveryOutcome =
  | 'PENDING'
  | 'INDEXED_REMOTE_CONFIRMED'
  | 'LIVE_REMOTE_DISCOVERED'
  | 'NO_PEER_OBSERVED'
  | 'MULTIPLE_PEERS'
  | 'REMOTE_NOT_IN_INVENTORY'
  | 'REMOTE_NOT_AUTHORIZED'
  | 'REMOTE_EXCLUDED'
  | 'REMOTE_VSI_NOT_CONFIRMED'
  | 'LOCAL_EXCLUDED';
export interface VsiDiagnosticDiscovery {
  outcome: VsiDiscoveryOutcome;
  /** Situacao do indice persistido de PW da VSI local (so informativa: nao bloqueia a investigacao). */
  persistedIndex: 'UNIQUE_RESOLVED' | 'ABSENT' | 'AMBIGUOUS' | 'UNRESOLVED';
  persistedPeers: Array<{ address: string; hostId: string | null }>;
  /** Peers observados ao vivo no PE local (CLI desta execucao) e a associacao unica ao inventario, quando existe. */
  livePeers: Array<{ address: string; hostId: string | null; hostName: string | null }>;
  selectedHostId: string | null;
}
/** Estado da coleta MAC de UM PE. Ausência de MAC NUNCA é falha de circuito; cada situação é distinta. */
export type VsiMacCollectionState =
  | 'COLLECTED' // tabela completa com >= 1 MAC
  | 'EMPTY' // equipamento respondeu: 0 MACs aprendidos nesta VSI
  | 'NOT_AUTHORIZED' // perfil do PE não inclui a operação MAC (nenhum comando enviado)
  | 'UNSUPPORTED' // plataforma sem sintaxe homologada, ou equipamento rejeitou o comando
  | 'TIMEOUT'
  | 'TRUNCATED' // paginação, limite de saída ou total declarado diferente das linhas reconhecidas
  | 'NOT_RUN' // não executado (PE não coletado, orçamento de tempo, cancelamento)
  | 'ERROR'; // falha SSH/formato desconhecido/linhas de outra VSI
export interface VsiMacEntry {
  /** hhhh-hhhh-hhhh (formato Huawei, minúsculo). */
  mac: string;
  /** Valor literal da coluna Learned-From. */
  learnedFrom: string;
  /** Natureza SEGUNDO O PRÓPRIO Learned-From; nunca direção do tráfego. */
  source: 'AC' | 'PW' | 'UNKNOWN';
  type: string;
  ageSeconds: number | null;
  /** VLAN da coluna VLAN/VSI/BD; null quando o equipamento nao informa. */
  vlan?: string | null;
}
/** O que o perfil vigente permite para a consulta MAC de um equipamento (leitura de perfis; nada e enviado ao equipamento). */
export interface VsiMacAuthorization {
  state:
    | 'AUTHORIZED'
    | 'PROFILE_WITHOUT_MAC'
    | 'PROFILE_EXPIRED'
    | 'NO_PROFILE'
    | 'AMBIGUOUS_PROFILE'
    | 'PLATFORM_UNSUPPORTED'
    | 'HOST_DENIED';
  message: string;
  expiresAt: string | null;
}
export interface VsiMacSourceCount {
  learnedFrom: string;
  source: 'AC' | 'PW' | 'UNKNOWN';
  count: number;
}
export interface VsiMacEndpointTable {
  hostId: string;
  name: string;
  role: 'LOCAL' | 'REMOTE';
  state: VsiMacCollectionState;
  /** Código curto e estável do motivo (ex.: PROFILE_LACKS_MAC, COMMAND_TIMEOUT, MAC_PAGED). */
  reason: string | null;
  message: string;
  command: string | null;
  /** Total declarado pelo equipamento ("Total items"), quando houve. */
  declaredTotal: number | null;
  /** MACs reconhecidos na saída bruta (pode exceder `entries`). */
  parsedCount: number;
  entries: VsiMacEntry[];
  entriesCapped: boolean;
  bySource: VsiMacSourceCount[];
  /** id da evidência (saída bruta preservada em `evidence`). */
  evidenceId: string | null;
  /**
   * Situação da sintaxe `display mac-address vsi` NA RELEASE deste PE (lida do `display version` desta execução):
   * HOMOLOGATED = capturada em equipamento real dessa família/release; CANDIDATE = mesma família, sem captura real nessa release;
   * UNKNOWN = release não identificada.
   */
  syntax: { release: string | null; status: 'HOMOLOGATED' | 'CANDIDATE' | 'UNKNOWN' };
}
export type VsiMacRelation =
  | 'AC_LOCAL_PW_REMOTE' // aprendido em AC local e via PW (peer = loopback local) no remoto
  | 'PW_LOCAL_AC_REMOTE'
  | 'PW_PEER_NOT_VERIFIED' // AC de um lado e PW do outro, sem peer IP comparável
  | 'BOTH_AC' // inconsistência: o mesmo MAC em AC nos dois PEs
  | 'BOTH_PW' // inconsistência: o mesmo MAC via PW nos dois PEs
  | 'PW_PEER_MISMATCH' // inconsistência: peer do PW não é o outro PE
  | 'UNKNOWN_SOURCE';
export interface VsiMacCommonEntry {
  mac: string;
  local: { learnedFrom: string; source: VsiMacEntry['source'] };
  remote: { learnedFrom: string; source: VsiMacEntry['source'] };
  relation: VsiMacRelation;
}
export interface VsiMacInconsistency {
  code: 'MAC_BOTH_AC' | 'MAC_BOTH_PW' | 'MAC_PW_PEER_MISMATCH';
  mac: string;
  message: string;
}
export interface VsiMacComparison {
  /** COMPARED = as duas tabelas são completas; PARTIAL = só uma; NOT_AVAILABLE = nenhuma. */
  state: 'COMPARED' | 'PARTIAL' | 'NOT_AVAILABLE';
  common: number;
  onlyLocal: number;
  onlyRemote: number;
  commonEntries: VsiMacCommonEntry[];
  commonEntriesCapped: boolean;
  inconsistencies: VsiMacInconsistency[];
  notes: string[];
}
export interface VsiMacLearning {
  vsiName: string;
  /** Somente `display mac-address vsi <vsi>`; nunca todas as VSIs. */
  scope: 'SELECTED_VSI_ONLY';
  maxEntriesPerEndpoint: number;
  endpoints: VsiMacEndpointTable[];
  comparison: VsiMacComparison;
}
export interface VsiDiagnosticResult {
  diagnosticId: string;
  hostId: string;
  vsiId: string;
  vsiName: string;
  operator: { id: string; username: string; role: string };
  state: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'TIMED_OUT';
  stage: string;
  progress?: Array<{ stage: string; at: string }>;
  startedAt: string;
  completedAt: string | null;
  underlayClassification?:
    | 'UNDERLAY_REACHABLE'
    | 'ASYMMETRIC_REACHABILITY'
    | 'UNDERLAY_UNREACHABLE'
    | 'DEGRADED_REACHABILITY'
    | 'INCONCLUSIVE';
  overallStatus: VsiDiagnosticStatus;
  summary: string;
  local: VsiDiagnosticEndpoint;
  remotes: VsiDiagnosticEndpoint[];
  checks: VsiDiagnosticCheck[];
  evidence: VsiDiagnosticEvidence[];
  probes: VsiDiagnosticProbe[];
  warnings: string[];
  nextTests: string[];
  executionContext?: VsiDiagnosticExecutionContext;
  discovery?: VsiDiagnosticDiscovery;
  /** Aprendizado MAC da VSI selecionada nos PEs autorizados (opcional: execuções antigas não têm). */
  macLearning?: VsiMacLearning;
}
export const VSI_DIAGNOSTIC_LIMITS = Object.freeze({
  concurrency: 1,
  queue: 5,
  totalMs: 90000,
  commandMs: 12000,
  outputBytes: 131072,
  totalOutputBytes: 524288,
  remotes: 4,
  attachments: 8,
  commands: 40,
  /** MACs mantidos por PE no resultado (a saída bruta é preservada como evidência). */
  macEntriesPerEndpoint: 500,
  /** Saída máxima do comando MAC por PE. */
  macOutputBytes: 65536,
  retainedJobs: 100,
});
