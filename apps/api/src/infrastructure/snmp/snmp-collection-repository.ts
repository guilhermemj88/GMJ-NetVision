/**
 * Persistência da coleta SNMP seletiva (configuração global + overrides por equipamento/interface)
 * e leituras de inventário/cadência observada. Toda leitura/escrita é escopada pela operadora da instalação.
 */
export interface SnmpCollectionSettingRow {
  operator: string;
  defaultCadenceSeconds: number | null;
  updatedAt: Date | null;
  updatedById: string | null;
}

export interface SnmpCollectionDevicePolicyRow {
  deviceId: string;
  cadenceSeconds: number;
  note: string | null;
  updatedAt: Date;
  updatedById: string | null;
}

export interface SnmpCollectionInterfacePolicyRow {
  interfaceId: string;
  cadenceSeconds: number;
  note: string | null;
  updatedAt: Date;
  updatedById: string | null;
}

export interface SnmpCollectionInventoryRow {
  interfaceId: string;
  deviceId: string;
  deviceName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  interfaceName: string;
  alias: string;
  description: string;
  ifIndex: number;
  speedBps: number | null;
  operStatus: string;
  adminStatus: string;
  interfaceCadenceSeconds: number | null;
  interfaceNote: string | null;
  interfaceUpdatedAt: Date | null;
  deviceCadenceSeconds: number | null;
  deviceNote: string | null;
  deviceUpdatedAt: Date | null;
}

export type SnmpCollectionScopeFilter = 'ALL' | 'SELECTIVE' | 'INTERFACE' | 'DEVICE' | 'GLOBAL' | 'DEFAULT';

export interface SnmpCollectionInventoryFilter {
  /** Texto livre: equipamento, hostname, interface, alias, descrição e tipo/família. */
  q?: string;
  deviceId?: string;
  /** Cadência efetiva procurada (segundos). */
  cadenceSeconds?: number;
  scope?: SnmpCollectionScopeFilter;
  /** Família/tipo (prefixo do nome, ex.: `Eth-Trunk`, `100GE`). */
  family?: string;
  limit: number;
  offset: number;
}

export interface SnmpCollectionDeviceSummaryRow {
  deviceId: string;
  deviceName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  interfaces: number;
  selectiveInterfaces: number;
  deviceCadenceSeconds: number | null;
  deviceNote: string | null;
  deviceUpdatedAt: Date | null;
}

export interface SnmpCollectionEffectiveRow {
  interfaceId: string;
  deviceId: string;
  cadenceSeconds: number;
}

export interface SnmpCollectionAssignRecord {
  interfaceId: string;
  cadenceSeconds: number | null;
  note: string | null;
}

export interface SnmpCollectionRepository {
  getSetting(operator: string): Promise<SnmpCollectionSettingRow | null>;
  /** `null` remove o override global (volta a cadência normal do coletor). */
  saveSetting(operator: string, defaultCadenceSeconds: number | null, userId: string | null): Promise<void>;
  listDevicePolicies(operator: string): Promise<SnmpCollectionDevicePolicyRow[]>;
  getDevicePolicy(operator: string, deviceId: string): Promise<SnmpCollectionDevicePolicyRow | null>;
  /** `null` remove o override do equipamento (volta a herdar o global). */
  saveDevicePolicy(operator: string, deviceId: string, cadenceSeconds: number | null, note: string | null, userId: string | null): Promise<void>;
  listInterfacePolicies(operator: string): Promise<SnmpCollectionInterfacePolicyRow[]>;
  /** Upsert em lote; `cadenceSeconds: null` remove o override da interface (volta a herdar). */
  saveInterfacePolicies(operator: string, items: readonly SnmpCollectionAssignRecord[], userId: string | null): Promise<void>;
  listInventory(operator: string, normalCadenceSeconds: number, filter: SnmpCollectionInventoryFilter): Promise<{ rows: SnmpCollectionInventoryRow[]; total: number }>;
  listDeviceSummaries(operator: string, normalCadenceSeconds: number): Promise<SnmpCollectionDeviceSummaryRow[]>;
  /** Confirma existência dos IDs e devolve o equipamento de cada interface. */
  findInterfaces(interfaceIds: readonly string[]): Promise<Array<{ interfaceId: string; deviceId: string }>>;
  getDeviceIdentity(deviceId: string): Promise<{ deviceId: string; deviceName: string } | null>;
  /** Cadência observada (mediana do espaçamento entre amostras válidas recentes), em segundos. */
  getObservedCadence(interfaceIds: readonly string[], since: Date): Promise<Map<string, number | null>>;
  getLastSampleAt(interfaceIds: readonly string[]): Promise<Map<string, Date | null>>;
  /** Interfaces cuja cadência efetiva difere da normal (plano do coletor seletivo). */
  listEffectiveSelectiveRows(operator: string, normalCadenceSeconds: number): Promise<SnmpCollectionEffectiveRow[]>;
}
