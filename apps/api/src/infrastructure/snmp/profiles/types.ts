import type { PppSource } from '@gmj/shared';
import type { HuaweiOpticalCapability } from '../../topology/huawei-optical';

export type SnmpProfileMetricName = 'cpu' | 'memory' | 'temperature';

/**
 * Capability da subscriber table usada quando a família não expõe scalar de
 * PPPoE online (Juniper). Reconstruída a partir do único produtor
 * (`profiles/juniper.ts`, que declara exatamente estes seis campos) e do único
 * consumidor (`juniper-ppp-subscriber-collector`, que faz `Pick` de
 * `clientTypeOid`/`stateOid`/`clientTypePppoe`/`stateActive`, usa
 * `intervalSeconds` na janela de 300 s e compara os valores da tabela com
 * `clientTypePppoe`/`stateActive`).
 */
export interface PppSubscriberTableCapability {
  source: PppSource;
  clientTypeOid: string;
  stateOid: string;
  /** Valor numérico esperado da coluna de tipo de cliente (PPPoE). */
  clientTypePppoe: number;
  /** Valor numérico esperado da coluna de estado (ativo). */
  stateActive: number;
  intervalSeconds: number;
}

export interface SnmpProfileIdentity {
  vendor?: string;
  model?: string;
  sysObjectId?: string;
  sysDescr?: string;
  sysName?: string;
  /**
   * Versao/plataforma coletadas quando disponiveis (HUAWEI-DEVICE-EXT-MIB).
   * Servem para diagnostico/auditoria e para um futuro override por versao —
   * NUNCA como unico criterio de selecao do decoder.
   */
  softwareVersion?: string;
  platformVersion?: string;
  productVersion?: string;
  productModel?: string;
}

export interface SnmpMetricCandidate {
  oid: string;
  type: 'gauge-table';
  scale: number;
  validRange: { min: number; max: number };
  selection: 'SINGLE_VALID_ROW' | 'PREFERRED_ENTITY';
  entityNameOid?: string;
  preferredEntityPatterns?: RegExp[];
  description: string;
  sourceUrl: string;
}

export interface SnmpMetricDefinition {
  unit: '%' | 'celsius';
  candidates: SnmpMetricCandidate[];
}

/**
 * Dialeto CLI READ-ONLY da familia (evidencia de campo 2026-10-09).
 * `{interface}` = nome da porta exatamente como publicado no SNMP.
 * O polling SNMP nao executa nenhum destes comandos: a declaracao existe para
 * o fallback SSH/diagnostico e para auditoria do que foi validado em campo.
 */
export interface SnmpCliDialect {
  /** Diagnostico optico (potencia por lane, thresholds, bias). */
  opticalDiagnosis?: string;
  /** Variante verbosa, quando a plataforma exige outro comando. */
  opticalVerbose?: string;
  /** Versao/software da plataforma. */
  version?: string;
}

export interface SnmpProfile {
  id: string;
  vendor: string;
  family: string;
  priority: number;
  vendorPatterns?: RegExp[];
  modelPatterns?: RegExp[];
  sysDescrPatterns?: RegExp[];
  sysObjectIdPatterns?: RegExp[];
  metrics: Partial<Record<SnmpProfileMetricName, SnmpMetricDefinition>>;
  /**
   * Capability optica declarativa da plataforma (HUAWEI-ENTITY-EXTENT-MIB).
   * Ausente = o profile NAO declara leitura optica por essa MIB (nenhum walk e
   * feito e nada e decodificado) — nunca se assume o encoding de outra familia.
   * O runtime confirma/refina com o capability probe por equipamento.
   */
  optical?: HuaweiOpticalCapability;
  /**
   * Comandos CLI read-only validados em campo nesta familia. Apenas metadata:
   * a camada optica decide o que ler por SNMP/SSH, nunca executa isto sozinha.
   */
  cli?: SnmpCliDialect;
  /**
   * Scalar OID for the PPP/PPPoE online counter (capability based). When the
   * selected profile does not declare it, the device is treated as not
   * supporting PPP polling — no value is ever invented.
   */
  pppOnlineOid?: string;
  /**
   * Estratégia por subscriber table (Juniper). Ausente = a família não coleta
   * PPP por tabela; presente = o poller faz walk dos dois OIDs declarados.
   */
  pppSubscriberTable?: PppSubscriberTableCapability;
  /** Universal SNMPv2-MIB base OIDs (complemented by specific profiles). */
  systemOids?: Readonly<Record<string, string>>;
  /** Universal IF-MIB base OIDs (complemented by specific profiles). */
  interfaceOids?: Readonly<Record<string, string>>;
}

export interface SnmpCandidateAttempt {
  oid: string;
  status: 'SELECTED' | 'NO_DATA' | 'INVALID_VALUE' | 'AMBIGUOUS' | 'ERROR';
  value?: number;
  rows?: number;
}

export interface SnmpProfileDiagnostic {
  deviceId: string;
  profileId: string;
  /** Dialeto CLI declarado pelo profile selecionado (auditoria/QA). */
  cli?: SnmpCliDialect | null;
  identity: SnmpProfileIdentity;
  metrics: Partial<Record<SnmpProfileMetricName, {
    attempts: SnmpCandidateAttempt[];
    selectedOid: string | null;
    value: number | null;
    unit: string;
  }>>;
  checkedAt: string;
}
