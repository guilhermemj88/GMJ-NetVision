/**
 * Resolucao automatica de circuitos (somente leitura).
 *
 * Traduz uma solicitacao operacional (ex.: "circuito da ITOP", "pinga o
 * circuito da ITOP", ou um IP de peer) em evidencia de circuito:
 * equipamento, interface logica/fisica, VLAN (quando derivavel com evidencia),
 * enderecamento local/remoto/prefixo (SNMP read-only quando disponivel),
 * routing-instance, ASNs e estado BGP, sempre com fonte e horario.
 *
 * Regras:
 *  - NUNCA abre SSH automaticamente (nem para um unico candidato).
 *  - Prioriza dados persistidos (PostgreSQL) e usa SNMP somente leitura como
 *    complemento; nada e inventado quando a fonte nao responde.
 *  - Multiplos candidatos equivalentes viram `AMBIGUOUS` (nunca escolhe um).
 *  - Isolamento por operadora: a consulta le apenas o banco desta instalacao.
 */

export type CircuitEvidenceSource = 'DB' | 'SNMP' | 'DERIVED';

export type CircuitResolutionStatus = 'FOUND' | 'AMBIGUOUS' | 'NOT_FOUND';

export interface CircuitEvidence<T> {
  value: T;
  source: CircuitEvidenceSource;
  at: string | null;
  note?: string;
}

export interface CircuitInterfaceEvidence {
  id: string | null;
  name: string;
  description: string | null;
  alias: string | null;
  ifIndex: number | null;
  adminStatus: string | null;
  operStatus: string | null;
  isLogical: boolean;
  parentName: string | null;
  logicalUnit: number | null;
  vlan: number | null;
  vlanEvidence: 'JUNOS_UNIT_TAG' | null;
}

export interface CircuitAddressEvidence {
  address: string | null;
  prefixLength: number | null;
  mask: string | null;
  network: string | null;
  source: CircuitEvidenceSource | null;
  at: string | null;
  note?: string;
}

export interface CircuitBgpEvidence {
  state: string;
  stateCode: number;
  established: boolean;
  establishedSince: string | null;
  lastPollingAt: string | null;
  lastDiscoveryAt: string | null;
  localAs: string | null;
  remoteAs: string | null;
  receivedPrefixes: number | null;
  peerDescription: string | null;
  source: CircuitEvidenceSource;
}

export interface CircuitRoutingInstanceEvidence {
  /** Id numerico do indice BGP4-V2-MIB-Juniper (0 = instancia padrao). */
  id: number | null;
  name: string | null;
  kind: 'DEFAULT_MASTER' | 'UNKNOWN_ID' | 'UNKNOWN';
  source: CircuitEvidenceSource | null;
  note?: string;
}

export interface CircuitSnmpVerification {
  attempted: boolean;
  ok: boolean | null;
  error: string | null;
  peerStateCode: number | null;
  localAddress: string | null;
  routingInstanceId: number | null;
  checkedAt: string | null;
}

export interface ResolvedCircuit {
  client: { name: string; evidence: CircuitEvidenceSource; at: string | null };
  device: {
    id: string;
    hostname: string;
    displayName: string;
    vendor: string | null;
    model: string | null;
  };
  interface: CircuitInterfaceEvidence | null;
  addressing: {
    family: 'IPV4' | 'IPV6' | 'UNKNOWN';
    local: CircuitAddressEvidence;
    remote: CircuitAddressEvidence;
  };
  routingInstance: CircuitRoutingInstanceEvidence;
  bgp: CircuitBgpEvidence;
  verification: {
    snmp: CircuitSnmpVerification;
    ssh: { used: false; reason: string };
  };
  notes: string[];
}

export interface CircuitCandidateSummary {
  deviceId: string;
  deviceHostname: string;
  deviceDisplayName: string;
  peerAddress: string;
  family: 'IPV4' | 'IPV6';
  displayName: string;
  state: string;
  established: boolean;
  interfaceName: string | null;
  interfaceDescription: string | null;
  localAs: string | null;
  remoteAs: string | null;
  lastPollingAt: string | null;
  score: number;
  matchedOn: string[];
}

export interface CircuitResolution {
  status: CircuitResolutionStatus;
  query: string;
  operator: { name: string; isolated: true; scope: 'INSTALLATION_ONLY' };
  resolvedAt: string;
  circuit: ResolvedCircuit | null;
  candidates: CircuitCandidateSummary[];
  notes: string[];
}
