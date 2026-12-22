/**
 * Identificacao inteligente de circuitos (`resolve_circuit`) — contrato v2.
 *
 * Multi-fabricante e orientado a evidencia. Regras de corretude que o contrato
 * torna explicitas (ver docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md):
 *
 *  - Unidade logica NAO e VLAN: `roles.logicalUnit` e uma coisa; `vlan.outer/inner`
 *    so recebem `status: 'CONFIRMED'` com fonte comprovada. Quando so existe a
 *    unidade, ela e devolvida como inferencia explicita (`vlan.inference`).
 *  - Nada e inventado: campo sem fonte fica `null`/`UNKNOWN` com nota.
 *  - Peer BGP nao e necessariamente conectado; transporte nao e necessariamente
 *    /30; IDLE nao e falha; UP nao e trafego; sem trafego nao e indisponivel.
 *  - Redundancia legitima (mesmo cliente, varios circuitos) e
 *    `MULTIPLE_CIRCUITS`, nao `AMBIGUOUS`.
 *  - O resolvedor NUNCA abre SSH. SNMP ao vivo (somente leitura) e opcional e
 *    cacheado.
 */

export type CircuitEvidenceSource =
  | 'DB'
  | 'SNMP_LIVE'
  | 'SNMP_CACHED'
  | 'DERIVED'
  | 'NONE';

export interface CircuitEvidence<T> {
  value: T;
  source: CircuitEvidenceSource;
  /** Horario da coleta/timestamp da fonte (ISO). `null` = nao informado. */
  at: string | null;
  note?: string;
}

export type CircuitResolutionStatus =
  | 'RESOLVED'
  | 'MULTIPLE_CIRCUITS'
  | 'AMBIGUOUS'
  | 'INCOMPLETE'
  | 'NOT_FOUND'
  | 'STALE';

export type CircuitIntentKind =
  | 'GENERAL'
  | 'PING'
  | 'TRANSPORT_IP'
  | 'LIST_CIRCUITS'
  | 'TRAFFIC_CHECK'
  | 'ACTIVE_CIRCUIT'
  | 'DELIVERY_EQUIPMENT_VLAN'
  | 'BGP_TEST_ORIGIN';

export interface CircuitFreshnessPolicy {
  /** Validade de uma amostra de peer BGP persistida. */
  bgpSeconds: number;
  /** Validade da amostra de trafego da interface (InterfaceMetricSample). */
  trafficSeconds: number;
  /** Validade das informacoes de inventario da interface. */
  interfaceSeconds: number;
  /** TTL padrao do cache de consulta SNMP sob demanda. */
  snmpCacheSeconds: number;
  /** Janela de historico BGP/alarmes consultada. */
  historyWindowHours: number;
}

export const CIRCUIT_FRESHNESS_POLICY: CircuitFreshnessPolicy = {
  bgpSeconds: 900,
  trafficSeconds: 600,
  interfaceSeconds: 3600,
  snmpCacheSeconds: 300,
  historyWindowHours: 24,
};

export type CircuitVlanStatus = 'CONFIRMED' | 'UNKNOWN';

export interface CircuitVlanField {
  id: number | null;
  status: CircuitVlanStatus;
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitVlanInference {
  /** Candidato derivado apenas da unidade logica — NUNCA confirmado. */
  candidateOuterVlanId: number;
  basis: 'LOGICAL_UNIT_ONLY';
  confidence: 'LOW';
  note: string;
}

export interface CircuitVlanEvidence {
  outer: CircuitVlanField;
  inner: CircuitVlanField;
  qinq: 'YES' | 'NO' | 'UNKNOWN';
  inference: CircuitVlanInference | null;
  note?: string;
}

export type CircuitTransportKind = 'L3' | 'L2' | 'MPLS_L2VPN' | 'UNKNOWN';

export interface CircuitTransportEvidence {
  kind: CircuitTransportKind;
  /** Itens que sustentam a classificacao (nunca um palpite). */
  basis: string[];
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitEncapsulationEvidence {
  /** `dot1q` = um tag; `qinq` = dois tags; `none` = sem tag evidenciado. */
  tagging: 'NONE' | 'DOT1Q' | 'QINQ' | 'UNKNOWN';
  /** Encapsulamento como observado no inventario/coleta, quando houver. */
  mode: string | null;
  source: CircuitEvidenceSource;
  at: string | null;
  basis: string | null;
  note?: string;
}

export interface CircuitInterfaceRoles {
  /** Interface fisica quando derivavel do nome logico (ex.: `ae0.3045` -> `ae0`). */
  physicalName: string | null;
  logicalName: string;
  parentName: string | null;
  isLogical: boolean;
  isSubinterface: boolean;
  logicalUnit: number | null;
  /** Indice SNMP `ifIndex` da interface persistida. */
  ifIndex: number | null;
  /** Indice logico proprio da CLI (Junos `Logical interface ... (Index N)`) — sem fonte persistida hoje. */
  logicalIndex: number | null;
  note?: string;
}

export interface CircuitInterfaceEvidence {
  id: string | null;
  name: string;
  alias: string | null;
  description: string | null;
  roles: CircuitInterfaceRoles;
  adminStatus: CircuitEvidence<string | null>;
  operStatus: CircuitEvidence<string | null>;
  speedBps: number | null;
  evidence: CircuitEvidenceSource;
}

export type CircuitAddressRole = 'LOCAL_INTERFACE' | 'LOCAL_SESSION' | 'REMOTE_PEER' | 'UNKNOWN';

export interface CircuitAddressField {
  address: string | null;
  prefixLength: number | null;
  mask: string | null;
  network: string | null;
  role: CircuitAddressRole;
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitAddressFamilyEvidence {
  present: boolean;
  local: CircuitAddressField | null;
  remote: CircuitAddressField | null;
}

export interface CircuitAddressingEvidence {
  /** Familia da sessao/peer BGP (quando ha BGP) — nunca inferida do texto do pedido. */
  family: 'IPV4' | 'IPV6' | 'UNKNOWN';
  ipv4: CircuitAddressFamilyEvidence;
  ipv6: CircuitAddressFamilyEvidence;
}

export interface CircuitBgpEvidence {
  present: boolean;
  peerAddress: string | null;
  family: 'IPV4' | 'IPV6' | null;
  state: string | null;
  stateCode: number | null;
  established: boolean | null;
  establishedSince: string | null;
  lastPollingAt: string | null;
  lastDiscoveryAt: string | null;
  localAs: string | null;
  remoteAs: string | null;
  receivedPrefixes: number | null;
  adminState: string | null;
  peerDescription: string | null;
  source: CircuitEvidenceSource;
  note?: string;
}

export interface CircuitRoutingInstanceEvidence {
  id: number | null;
  name: string | null;
  kind: 'DEFAULT_MASTER' | 'NAMED' | 'UNKNOWN_ID' | 'UNKNOWN';
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export type CircuitTrafficState = 'OBSERVED' | 'ZERO' | 'UNKNOWN';

export type CircuitCapacityKind = 'PHYSICAL' | 'LAG' | 'LOGICAL';

export interface CircuitCapacityField {
  bps: number | null;
  status: 'KNOWN' | 'UNKNOWN';
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

/**
 * Capacidades distintas do circuito. `contracted` (banda contratada) NAO existe
 * no inventario: fica sempre `UNKNOWN` e NUNCA e inferida da velocidade fisica.
 * O percentual de utilizacao usa `reference` (capacidade fisica/LAG logica),
 * nunca a banda contratada.
 */
export interface CircuitCapacityEvidence {
  /** Capacidade de uma interface fisica (porta membro) — nao persistida hoje. */
  physical: CircuitCapacityField;
  /** Capacidade do agregado (LAG: ae / Eth-Trunk / bonding / Port-channel), quando a interface for LAG. */
  lag: CircuitCapacityField;
  /** Capacidade propria da interface logica/subinterface — normalmente nao existe (herda do pai). */
  logical: CircuitCapacityField;
  /** Banda contratada pelo cliente — sem fonte no inventario. */
  contracted: CircuitCapacityField;
  /** Capacidade usada para calcular `traffic.utilizationPercent`. */
  reference: {
    bps: number | null;
    kind: CircuitCapacityKind | 'UNKNOWN';
    note: string;
  };
}

export interface CircuitTrafficEvidence {
  state: CircuitTrafficState;
  rxBps: number | null;
  txBps: number | null;
  /** Percentual sobre `utilizationBasis` (capacidade fisica/LAG/logica), NUNCA sobre a banda contratada. */
  utilizationPercent: number | null;
  utilizationBasis: CircuitCapacityKind | 'UNKNOWN';
  /** Percentual sobre a banda contratada — sempre `null` enquanto a banda contratada for desconhecida. */
  utilizationOfContractedPercent: number | null;
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitHistoryEvidence {
  windowHours: number;
  peerSamples: number | null;
  transitions: number | null;
  drops: number | null;
  recoveries: number | null;
  lastEventAt: string | null;
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitAlarmItem {
  id: string;
  type: string;
  severity: string;
  message: string;
  startedAt: string;
  endedAt: string | null;
}

export interface CircuitAlarmsEvidence {
  active: number;
  window: number;
  items: CircuitAlarmItem[];
  source: CircuitEvidenceSource;
  at: string | null;
}

export interface CircuitRuntimeAssessment {
  /** Avaliacao operacional com base explicita; nunca derivada de um unico campo. */
  state: 'ACTIVE' | 'IDLE_OR_STANDBY' | 'DOWN' | 'UNKNOWN';
  basis: string[];
  note: string;
}

export interface CircuitFreshnessField {
  field: string;
  at: string | null;
  ageSeconds: number | null;
  state: 'FRESH' | 'STALE' | 'UNKNOWN';
}

export interface CircuitFreshness {
  state: 'FRESH' | 'STALE' | 'UNKNOWN';
  oldestEvidenceAt: string | null;
  fields: CircuitFreshnessField[];
  policy: CircuitFreshnessPolicy;
}

export interface CircuitSnmpVerification {
  attempted: boolean;
  fromCache: boolean;
  ok: boolean | null;
  error: string | null;
  /** Estado do peer no BGP4-V2-MIB-Juniper (jnxBgpM2PeerState). */
  peerStateCode: number | null;
  /** Endereco local visto no indice jnxBgpM2Peer (sessao BGP), quando existir. */
  localAddress: string | null;
  routingInstanceId: number | null;
  checkedAt: string | null;
  /** IP-MIB (ipAdEntAddr/ipAdEntIfIndex/ipAdEntNetMask) para a interface do circuito. */
  ipv4LocalAddress: string | null;
  ipv4Mask: string | null;
  /** IPV6-MIB (ipv6AddrAddress/ipv6AddrPfxLength) para a interface do circuito. */
  ipv6LocalAddress: string | null;
  ipv6PrefixLength: number | null;
  note?: string;
}

export interface CircuitEvidenceRef {
  field: string;
  source: CircuitEvidenceSource;
  at: string | null;
  detail?: string;
}

export interface CircuitL2Evidence {
  present: boolean;
  vsiName: string | null;
  vcType: string | null;
  status: string | null;
  vlanId: number | null;
  remoteIp: string | null;
  lastSeenAt: string | null;
  source: CircuitEvidenceSource;
}

export interface ResolvedCircuit {
  circuitId: string;
  client: {
    name: string | null;
    alias: string | null;
    description: string | null;
    evidence: CircuitEvidenceSource;
    at: string | null;
  };
  device: {
    id: string;
    hostname: string;
    displayName: string;
    vendor: string | null;
    model: string | null;
    managementIp: string | null;
  };
  interface: CircuitInterfaceEvidence | null;
  transport: CircuitTransportEvidence;
  vlan: CircuitVlanEvidence;
  encapsulation: CircuitEncapsulationEvidence;
  l2: CircuitL2Evidence;
  addressing: CircuitAddressingEvidence;
  routingInstance: CircuitRoutingInstanceEvidence;
  bgp: CircuitBgpEvidence;
  capacity: CircuitCapacityEvidence;
  traffic: CircuitTrafficEvidence;
  history: CircuitHistoryEvidence;
  alarms: CircuitAlarmsEvidence;
  runtime: CircuitRuntimeAssessment;
  freshness: CircuitFreshness;
  verification: {
    snmp: CircuitSnmpVerification;
    ssh: { used: false; reason: string };
  };
  evidence: CircuitEvidenceRef[];
  notes: string[];
}

export interface CircuitCandidateSummary {
  deviceId: string;
  deviceHostname: string;
  deviceDisplayName: string;
  clientLabel: string | null;
  peerAddress: string | null;
  interfaceName: string | null;
  interfaceDescription: string | null;
  localAs: string | null;
  remoteAs: string | null;
  state: string | null;
  established: boolean;
  lastPollingAt: string | null;
  score: number;
  matchedOn: string[];
}

export interface CircuitRecommendedTest {
  tool: 'ssh_read_host';
  hostId: string;
  hostname: string;
  operation: 'PING' | 'TRACEROUTE';
  params: {
    target: string;
    source?: string;
    routingInstance?: string;
    count?: number;
  };
  reason: string;
  /** O resolvedor nunca executa: a chamada exige decisao/aprovacao do operador. */
  requiresExplicitExecution: true;
}

export interface CircuitResolutionAnswer {
  summary: string;
  transportIps: Array<{
    deviceHostname: string;
    interfaceName: string | null;
    family: 'IPV4' | 'IPV6' | null;
    local: string | null;
    localSource: CircuitEvidenceSource;
    remote: string | null;
    remoteSource: CircuitEvidenceSource;
  }>;
  delivery: Array<{
    deviceHostname: string;
    interfaceName: string | null;
    interfaceDescription: string | null;
    outerVlanId: number | null;
    outerVlanStatus: CircuitVlanStatus;
    innerVlanId: number | null;
    inference: number | null;
  }>;
  activeCircuit: {
    circuitId: string;
    deviceHostname: string;
    peerAddress: string | null;
    state: string;
    basis: string[];
  } | null;
  bgpTestOrigin: {
    address: string | null;
    source: CircuitEvidenceSource;
    note: string;
  } | null;
  capacity: Array<{
    deviceHostname: string;
    interfaceName: string | null;
    physicalCapacityBps: number | null;
    lagCapacityBps: number | null;
    logicalCapacityBps: number | null;
    contractedBps: number | null;
    contractedStatus: 'KNOWN' | 'UNKNOWN';
    referenceBps: number | null;
    referenceKind: CircuitCapacityKind | 'UNKNOWN';
    rxBps: number | null;
    txBps: number | null;
    utilizationPercent: number | null;
    utilizationBasis: CircuitCapacityKind | 'UNKNOWN';
    utilizationOfContractedPercent: number | null;
    note: string;
  }>;
  /** Limitacoes do diagnostico (ex.: BGP/SNMP/trafego nao comprovam ausencia de perda/latencia). */
  limitations: string[];
  recommendedTest: CircuitRecommendedTest | null;
}

export interface CircuitResolution {
  status: CircuitResolutionStatus;
  query: string;
  intent: CircuitIntentKind;
  operator: { name: string; isolated: true; scope: 'INSTALLATION_ONLY' };
  resolvedAt: string;
  cache: { snmp: 'HIT' | 'MISS' | 'SKIPPED' };
  circuits: ResolvedCircuit[];
  candidates: CircuitCandidateSummary[];
  missing: string[];
  notes: string[];
  answer: CircuitResolutionAnswer;
}
