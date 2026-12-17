import type {
  CreatePhysicalAssetInput,
  CreatePhysicalConnectionInput,
  UpdatePhysicalConnectionInput,
  CreatePhysicalModuleInput,
  CreatePhysicalPortInput,
  CreatePhysicalRackInput,
  CreatePhysicalSiteInput,
  PhysicalAsset,
  PhysicalCatalogEntry,
  PhysicalConnection,
  PhysicalEquipmentTemplate,
  PhysicalInventory,
  PhysicalModule,
  PhysicalPort,
  PhysicalRack,
  PhysicalSite,
  PhysicalSyncDiagnostic,
  UpdatePhysicalPortInput,
} from '@gmj/shared';

export type { UpdatePhysicalPortInput };

/** Instala uma placa em um slot vazio (módulo + portas do template). */
export interface PhysicalModuleInstallChange {
  kind: 'INSTALL';
  slotId: string;
  input: CreatePhysicalModuleInput;
}

/** Substitui a placa de um slot (remoção segura + instalação do novo template). */
export interface PhysicalModuleReplaceChange {
  kind: 'REPLACE';
  moduleId: string;
  input: CreatePhysicalModuleInput;
}

export type PhysicalModuleChange = PhysicalModuleInstallChange | PhysicalModuleReplaceChange;

/** Resultado por mudança aplicada, já lido do inventário depois do commit. */
export interface PhysicalModuleChangeOutcome {
  moduleId: string;
  module: PhysicalModule | null;
}

/**
 * Resultado do lote atômico. `ok: false` significa que NADA foi gravado — o
 * lote inteiro foi revertido e `rejectedIndex` aponta a mudança que barrou.
 */
export type PhysicalModuleBatchResult =
  | { ok: true; outcomes: PhysicalModuleChangeOutcome[] }
  | { ok: false; rejectedIndex: number; reason: string };

export interface CreatePhysicalTemplateInput {
  name: string;
  manufacturer?: string | undefined;
  model?: string | undefined;
  kind?: PhysicalEquipmentTemplate['kind'] | undefined;
  heightU?: number | undefined;
  description?: string | undefined;
  vendorVerified?: boolean | undefined;
  ports?: Array<{
    name: string;
    label?: string | undefined;
    order: number;
    side?: PhysicalPort['side'] | undefined;
    type?: PhysicalPort['type'] | undefined;
  }> | undefined;
}

export interface PhysicalLldpAdjacencyInput {
  localDeviceId: string;
  localInterfaceId: string | null;
  localPortName: string;
  remoteDeviceId: string | null;
  remoteHostname: string;
  remotePortName: string;
  remoteInterfaceId: string | null;
  remoteChassisId: string | null;
  confidence: string;
  resolved: boolean;
  ambiguous: boolean;
  source: string;
  observedAt: Date;
}

export interface PhysicalLldpAdjacencyRecord extends Omit<PhysicalLldpAdjacencyInput, 'observedAt'> {
  id: string;
  observedAt: string;
}

export interface PhysicalCatalogSyncResult {
  created: number;
  updated: number;
  total: number;
  /** Partes de modelos SYSTEM deixadas como estavam porque o catálogo colidiria com o que já existe (presente só quando houver). */
  preserved?: PhysicalCatalogPreserved[];
}

export interface PhysicalCatalogPreserved {
  catalogKey: string;
  moduleKey?: string;
  reason: 'PORT_LAYOUT_CONFLICT' | 'MODULE_NAME_CONFLICT';
}

/** Result of one interface synchronization run. */
export interface InterfaceSyncExecution {
  ports: PhysicalPort[];
  created: number;
  mapped: number;
  /** Logical interfaces ignored on purpose (VLAN/bridge/sub-interface/lane). */
  skippedLogical: number;
  /** Unrecognized names ignored on purpose (they never fabricate connectors). */
  skippedUnknown: number;
  /**
   * Physical interfaces deliberately not created: the asset uses an
   * authoritative vendor template, or the connector key already exists in this
   * run (breakout collapsed).
   */
  skippedByPolicy: number;
  /**
   * Nomes físicos/desconhecidos que **não** encontraram conector, com motivo.
   * É o diagnóstico para ver o que o equipamento respondeu de verdade.
   */
  unrecognized: PhysicalSyncDiagnostic[];
  /** Interfaces lógicas ignoradas de propósito (VLAN/bridge/sub-interface/lane). */
  ignoredLogical: PhysicalSyncDiagnostic[];
}
export interface UpdatePhysicalSiteInput {
  name?: string | undefined;
  code?: string | null | undefined;
  description?: string | undefined;
}

export interface UpdatePhysicalRackInput {
  name?: string | undefined;
  units?: number | undefined;
  description?: string | undefined;
}

export interface UpdatePhysicalAssetInput {
  name?: string | undefined;
  kind?: PhysicalAsset['kind'] | undefined;
  startU?: number | undefined;
  heightU?: number | undefined;
  description?: string | undefined;
  deviceId?: string | null | undefined;
  templateId?: string | null | undefined;
}

export interface PhysicalRepository {
  getInventory(): Promise<PhysicalInventory>;
  createSite(input: CreatePhysicalSiteInput): Promise<PhysicalSite>;
  updateSite(id: string, input: UpdatePhysicalSiteInput): Promise<PhysicalSite | null>;
  deleteSite(id: string): Promise<boolean>;
  createRack(siteId: string, input: CreatePhysicalRackInput): Promise<PhysicalRack | null>;
  updateRack(id: string, input: UpdatePhysicalRackInput): Promise<PhysicalRack | null>;
  deleteRack(id: string): Promise<boolean>;
  createTemplate(input: CreatePhysicalTemplateInput): Promise<PhysicalEquipmentTemplate>;
  /**
   * Idempotent bootstrap of the versioned catalog. SYSTEM templates are matched
   * by `catalogKey`; existing CUSTOM templates are never overwritten.
   */
  syncCatalog(entries: readonly PhysicalCatalogEntry[]): Promise<PhysicalCatalogSyncResult>;
  createAsset(rackId: string, input: CreatePhysicalAssetInput): Promise<PhysicalAsset | null>;
  updateAsset(id: string, input: UpdatePhysicalAssetInput): Promise<PhysicalAsset | null>;
  deleteAsset(id: string): Promise<boolean>;
  createPort(assetId: string, input: CreatePhysicalPortInput): Promise<PhysicalPort | null>;
  updatePort(id: string, input: UpdatePhysicalPortInput): Promise<PhysicalPort | null>;
  pairPorts(portId: string, pairedPortId: string): Promise<[PhysicalPort, PhysicalPort] | null>;
  /**
   * Maps the Device interfaces that are real chassis connectors, creates the
   * missing PHYSICAL ones and ignores every logical interface. Template and
   * manual ports are preserved; cables are never touched.
   */
  syncInterfacePorts(assetId: string): Promise<InterfaceSyncExecution | null>;
  /** Removes the given ports (used by the logical-port reconciliation). */
  deletePorts(portIds: readonly string[]): Promise<number>;
  installModule(assetId: string, input: CreatePhysicalModuleInput): Promise<PhysicalModule | null>;
  /**
   * Substitui a placa de um slot de forma ATÔMICA (remove módulo+portas e
   * instala o novo template na mesma transação). Devolve `null` — sem escrever
   * nada — quando o módulo atual tem cabo ou interface mapeada.
   */
  replaceModule(
    assetId: string,
    moduleId: string,
    input: CreatePhysicalModuleInput,
  ): Promise<PhysicalModule | null>;
  /**
   * Aplica um LOTE de mudanças de módulo em UMA transação (all-or-nothing):
   * ou todas as mudanças entram, ou nenhuma entra. Devolve `ok: false` — sem
   * escrever absolutamente nada — quando qualquer mudança não é elegível
   * (slot ocupado, template ausente, dependência física). Nunca cria cabo,
   * mapeamento ou remove módulo fora de um REPLACE explícito.
   */
  applyModuleChanges(
    assetId: string,
    changes: readonly PhysicalModuleChange[],
  ): Promise<PhysicalModuleBatchResult>;
  removeModule(moduleId: string): Promise<boolean>;
  createConnection(input: CreatePhysicalConnectionInput): Promise<PhysicalConnection | null>;
  updateConnection(
    id: string,
    input: UpdatePhysicalConnectionInput,
  ): Promise<PhysicalConnection | null>;
  deleteConnection(id: string): Promise<boolean>;
  recordLldpAdjacencies(rows: readonly PhysicalLldpAdjacencyInput[]): Promise<number>;
  listLldpAdjacencies(): Promise<PhysicalLldpAdjacencyRecord[]>;
  disconnect(): Promise<void>;
}

export class PhysicalInventoryError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 | 422 | 501 | 502 = 400,
  ) {
    super(message);
    this.name = 'PhysicalInventoryError';
  }
}
