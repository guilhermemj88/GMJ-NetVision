import type { PhysicalInterfaceClass } from './physical-interface';

export type PhysicalAssetKind =
  | 'NETWORK'
  | 'SERVER'
  | 'OLT'
  | 'DIO'
  | 'PATCH_PANEL'
  | 'POWER'
  | 'GENERIC';

export type PhysicalPortSide = 'DEVICE' | 'FRONT' | 'REAR';
export type PhysicalPortType = 'RJ45' | 'SFP' | 'SFP_PLUS' | 'QSFP' | 'FIBER' | 'POWER' | 'OTHER';
export type PhysicalConnectionMedium = 'FIBER' | 'COPPER' | 'DAC' | 'AOC' | 'UNKNOWN';

/**
 * How a port came to exist inside an asset.
 * TEMPLATE: materialized from the template; DISCOVERED: created by interface
 * sync for an interface the template did not describe; MANUAL: added by hand.
 */
export type PhysicalPortRole = 'TEMPLATE' | 'DISCOVERED' | 'MANUAL';

/** SYSTEM templates come from the versioned catalog and never get duplicated. */
export type PhysicalTemplateOrigin = 'SYSTEM' | 'CUSTOM';

/**
 * Visual/operational state of a port. CONNECTED requires a persisted
 * PhysicalConnection; LLDP_DETECTED means the neighbor was seen by the existing
 * LLDP engine but the cable was not confirmed yet.
 */
export type PhysicalPortState = 'FREE' | 'MAPPED' | 'LLDP_DETECTED' | 'CONNECTED';

export type PhysicalCatalogCategory =
  | 'ROUTER'
  | 'SWITCH'
  | 'OLT'
  | 'SERVER'
  | 'PASSIVE'
  | 'POWER'
  | 'GENERIC';

/** Physical connector families declared by the catalog (`connector:` no YAML). */
export type PhysicalConnectorKind =
  | 'RJ45'
  | 'SFP'
  | 'SFP_PLUS'
  | 'SFP28'
  | 'XFP'
  | 'QSFP_PLUS'
  | 'QSFP28'
  | 'QSFP56'
  | 'QSFP_DD'
  | 'COMBO'
  | 'USB_MINI_B'
  | 'OTHER';

/** Functional role of the connector on the panel (`role:` no YAML). */
export type PhysicalPortFunction =
  | 'SERVICE'
  | 'UPLINK'
  | 'MGMT'
  | 'MGMT_OR_SERVICE'
  | 'PON'
  | 'CONSOLE'
  | 'POWER';

export interface PhysicalCatalogPort {
  /** Real interface name whenever it is known; never invented. */
  name: string;
  label: string;
  order: number;
  side: PhysicalPortSide;
  type: PhysicalPortType;
  /** Exact connector declared by the catalog (kept even when `type` is coarser). */
  connector?: PhysicalConnectorKind | null;
  /** SERVICE / UPLINK / MGMT / PON / CONSOLE / POWER. */
  portFunction?: PhysicalPortFunction | null;
  /** Declared link speeds (`1G`, `10G`, `100G`, `GPON`, ...). */
  speeds?: string[];
  /** True when the cage can be split into lanes (breakout). */
  breakoutCapable?: boolean;
  /** `groupKey` of the catalog port group that declared this port. */
  groupKey?: string | null;
  /**
   * Número físico da porta no painel (`0`–`55` no NetEngine 8000 F1A-8H20Q).
   *
   * É a identidade do **desenho** e independe do nome lógico da interface: o
   * painel Huawei começa em `0` e numera par/ímpar por coluna. Quando o catálogo
   * não declara a numeração física, o campo fica nulo e o desenho continua
   * usando o ordinal do rótulo.
   */
  panelNumber?: number | null;
  /** Vendor CLI pattern declared in the catalog, when it exists. */
  interfaceName?: string | null;
  /** Free-form note from the catalog (never dropped). */
  notes?: string | null;
  /** Normalized visual geometry inherited from the port group (never pixels). */
  visual?: PhysicalVisualPlacement | null;
}

/**
 * Normalized geometry of a group of connectors inside the panel grid.
 *
 * Values are relative grid units (never pixels): the renderer scales them to
 * whatever rack width is available, so widening the canvas never requires
 * touching the catalog.
 */
export interface PhysicalVisualPlacement {
  /** First grid row (1-based) the group occupies. */
  row?: number;
  /** How many rows the group spans (defaults to `1`, or is derived from the count). */
  rows?: number;
  /** Connectors per row; positions inside the group are derived from it. */
  columns?: number;
  /** Horizontal start of the group in grid units. */
  x?: number;
  /** Vertical start of the group in grid units. */
  y?: number;
  /** Width of a single connector in grid units. */
  width?: number;
  /** Height of a single connector in grid units. */
  height?: number;
  /** Horizontal gap between connectors in grid units. */
  gapX?: number;
  /** Vertical gap between rows in grid units. */
  gapY?: number;
  /**
   * Emparelha as portas em duas fileiras por coluna: o índice **par** fica em
   * cima e o **ímpar** embaixo. É a numeração física real de painéis como o
   * NetEngine 8000 F1A-8H20Q (`0 2 4 … / 1 3 5 …`).
   */
  pairing?: 'EVEN_ODD';
}

/**
 * Panel of a chassis or module. `FRONT` means the official front-panel position
 * was codified; `LOGICAL` is an organized semantic layout, never claimed as the
 * vendor-exact drawing.
 */
export interface PhysicalPanelLayout {
  type: 'FRONT' | 'LOGICAL';
  /** Panel width in grid units. */
  width: number;
  /** Panel height in grid units. */
  height: number;
}

export interface PhysicalCatalogSlot {
  index: number;
  label: string;
  description: string;
  /** catalog keys of the module templates accepted by this slot */
  moduleKeys: string[];
  /** Functional slot role declared by the catalog (`SERVICE`, `MIC`, `PON_*`...). */
  slotRole?: string | null;
  /** `groupKey` of the catalog slot group. */
  groupKey?: string | null;
  /** Capacity note of the slot group (e.g. how many boards fit). */
  capacityNote?: string | null;
  /** Normalized geometry of the slot inside the chassis panel. */
  visual?: PhysicalVisualPlacement | null;
}

export interface PhysicalCatalogModule {
  key: string;
  name: string;
  model: string;
  description: string;
  slotsRequired: number;
  ports: PhysicalCatalogPort[];
  manufacturer?: string;
  /** `partNumber` do catálogo (distinto de `model` quando existe). */
  partNumber?: string | null;
  vendorVerified?: boolean;
  /** Templates compatíveis declarados pelo próprio módulo. */
  compatibleCatalogKeys?: string[];
  referenceUrls?: string[];
  /** Panel of the board itself (its connectors live inside the slot geometry). */
  panelLayout?: PhysicalPanelLayout | null;
}

/** One entry of the versioned equipment catalog. */
export interface PhysicalCatalogEntry {
  catalogKey: string;
  name: string;
  category: PhysicalCatalogCategory;
  manufacturer: string;
  family: string;
  model: string;
  kind: PhysicalAssetKind;
  /** Rack units occupied (whole U). See `heightUExact` for the catalog value. */
  heightU: number;
  /**
   * Height exactly as declared by the catalog. A 3.5U chassis such as the
   * Juniper MX104 keeps `heightUExact: 3.5` while occupying `heightU: 4`.
   */
  heightUExact?: number | null;
  /** True only when height/ports/slots were confirmed against vendor docs. */
  vendorVerified: boolean;
  /** False means the structure is intentionally left open for manual completion. */
  structureConfirmed: boolean;
  description: string;
  referenceUrl: string | null;
  portSummary: string | null;
  ports: PhysicalCatalogPort[];
  slots: PhysicalCatalogSlot[];
  modules: PhysicalCatalogModule[];
  /** FIXED chassis or MODULAR chassis (slots). */
  layoutType?: 'FIXED' | 'MODULAR' | null;
  /** False for desktop/desk-mounted equipment (kept from the catalog). */
  rackMount?: boolean;
  aliases?: string[];
  /** Keys of the module templates accepted by this chassis. */
  compatibleModuleKeys?: string[];
  /** Ids of the catalog `sources` used by this entry. */
  sourceRefs?: string[];
  /** URLs resolved from `sourceRefs`. */
  referenceUrls?: string[];
  /** `verificationNote` do catálogo. */
  verificationNote?: string | null;
  /**
   * Panel of the chassis. Optional and retrocompatible: templates without it
   * use the deterministic fallback layout in the UI.
   */
  panelLayout?: PhysicalPanelLayout | null;
}

export interface PhysicalInterfaceReference {
  id: string;
  deviceId: string;
  name: string;
  ifIndex: number;
  alias: string | null;
  operStatus: 'UP' | 'DOWN' | 'DISABLED' | 'WARNING' | 'UNKNOWN';
}

export interface PhysicalDeviceReference {
  id: string;
  displayName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  status: 'UP' | 'DOWN' | 'WARNING' | 'UNKNOWN';
}

export interface PhysicalTemplatePort {
  id: string;
  name: string;
  label: string;
  order: number;
  side: PhysicalPortSide;
  type: PhysicalPortType;
  pairedTemplatePortId: string | null;
}

export interface PhysicalEquipmentTemplate {
  id: string;
  catalogKey: string | null;
  name: string;
  category: PhysicalCatalogCategory | null;
  manufacturer: string;
  family: string;
  model: string;
  kind: PhysicalAssetKind;
  heightU: number;
  description: string;
  vendorVerified: boolean;
  structureConfirmed: boolean;
  referenceUrl: string | null;
  origin: PhysicalTemplateOrigin;
  ports: PhysicalTemplatePort[];
  slots: PhysicalTemplateSlotDto[];
  modules: PhysicalModuleTemplateDto[];
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalTemplateSlotDto {
  id: string;
  index: number;
  label: string;
  description: string;
  moduleKeys: string[];
}

export interface PhysicalModuleTemplateDto {
  id: string;
  catalogKey: string | null;
  name: string;
  model: string;
  description: string;
  slotsRequired: number;
  ports: PhysicalCatalogPort[];
}

export interface PhysicalPort {
  id: string;
  assetId: string;
  slotId: string | null;
  moduleId: string | null;
  name: string;
  label: string;
  order: number;
  side: PhysicalPortSide;
  type: PhysicalPortType;
  role: PhysicalPortRole;
  notes: string;
  pairedPortId: string | null;
  templatePortId: string | null;
  mappedInterfaceId: string | null;
  mappedInterface: PhysicalInterfaceReference | null;
  connectionId: string | null;
  state: PhysicalPortState;
  operStatus: PhysicalInterfaceReference['operStatus'] | null;
  lldp: PhysicalPortLldp | null;
  createdAt: string;
  updatedAt: string;
}

/** LLDP view attached to a port by the existing discovery engine snapshot. */
export interface PhysicalPortLldp {
  adjacencyId: string;
  remoteHostname: string;
  remotePortName: string;
  confidence: string;
  resolved: boolean;
  ambiguous: boolean;
  source: string;
  observedAt: string;
}

export interface PhysicalSlot {
  id: string;
  assetId: string;
  index: number;
  label: string;
  module: PhysicalModule | null;
  ports: PhysicalPort[];
}

export interface PhysicalModule {
  id: string;
  assetId: string;
  slotId: string;
  slotIndex: number;
  moduleTemplateId: string | null;
  name: string;
  model: string;
  serial: string;
  ports: PhysicalPort[];
}

export interface PhysicalAsset {
  id: string;
  rackId: string;
  deviceId: string | null;
  templateId: string | null;
  name: string;
  kind: PhysicalAssetKind;
  startU: number;
  heightU: number;
  description: string;
  device: PhysicalDeviceReference | null;
  template: PhysicalEquipmentTemplate | null;
  ports: PhysicalPort[];
  slots: PhysicalSlot[];
  modules: PhysicalModule[];
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalRack {
  id: string;
  siteId: string;
  name: string;
  units: number;
  description: string;
  assets: PhysicalAsset[];
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalSite {
  id: string;
  name: string;
  code: string;
  description: string;
  racks: PhysicalRack[];
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalConnectionEndpoint {
  portId: string;
  portName: string;
  side: PhysicalPortSide;
  assetId: string;
  assetName: string;
  rackId: string;
  rackName: string;
  siteId: string;
  siteName: string;
}

export interface PhysicalConnection {
  id: string;
  portAId: string;
  portBId: string;
  medium: PhysicalConnectionMedium;
  label: string;
  notes: string;
  lengthMeters: number | null;
  a: PhysicalConnectionEndpoint;
  b: PhysicalConnectionEndpoint;
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalInventory {
  sites: PhysicalSite[];
  templates: PhysicalEquipmentTemplate[];
  connections: PhysicalConnection[];
  /** LLDP suggestions derived from the last discovery snapshot. */
  lldpSuggestions: PhysicalLldpSuggestion[];
  lldpObservedAt: string | null;
}

export interface PhysicalLldpSuggestionEndpoint {
  assetId: string;
  assetName: string;
  portId: string;
  portName: string;
  rackName: string;
  siteName: string;
}

export interface PhysicalLldpSuggestion {
  adjacencyId: string;
  confidence: string;
  /** READY: both sides mapped to physical ports; PARTIAL: only one side. */
  state: 'READY' | 'PARTIAL' | 'UNRESOLVED';
  local: PhysicalLldpSuggestionEndpoint | null;
  remote: PhysicalLldpSuggestionEndpoint | null;
  localPortName: string;
  remoteHostname: string;
  remotePortName: string;
  observedAt: string;
  reason: string;
}

export type PhysicalPathStep =
  | {
      kind: 'PORT';
      portId: string;
      portName: string;
      side: PhysicalPortSide;
      assetId: string;
      assetName: string;
      rackName: string;
      siteName: string;
    }
  | { kind: 'CABLE'; connectionId: string; medium: PhysicalConnectionMedium; label: string }
  | { kind: 'PASS_THROUGH'; assetId: string; assetName: string };

export interface PhysicalPath {
  originPortId: string;
  steps: PhysicalPathStep[];
  endpointPortId: string;
  loopDetected: boolean;
}

export interface CreatePhysicalSiteInput {
  name: string;
  code?: string | undefined;
  description?: string | undefined;
}

export interface CreatePhysicalRackInput {
  name: string;
  units?: number | undefined;
  description?: string | undefined;
}

export interface CreatePhysicalAssetInput {
  name: string;
  kind?: PhysicalAssetKind | undefined;
  startU: number;
  heightU: number;
  description?: string | undefined;
  deviceId?: string | null | undefined;
  templateId?: string | null | undefined;
  /** Materialize the template ports/slots (default true when a template is set). */
  applyTemplate?: boolean | undefined;
  /** Catalog key alternative to templateId, resolved server-side. */
  catalogKey?: string | null | undefined;
  genericPorts?: {
    count: number;
    prefix?: string | undefined;
    side?: PhysicalPortSide | undefined;
    type?: PhysicalPortType | undefined;
  } | undefined;
}

export interface CreatePhysicalPortInput {
  name: string;
  label?: string | undefined;
  order: number;
  side?: PhysicalPortSide | undefined;
  type?: PhysicalPortType | undefined;
  notes?: string | undefined;
  mappedInterfaceId?: string | null | undefined;
  pairedPortId?: string | null | undefined;
}

export interface CreatePhysicalConnectionInput {
  portAId: string;
  portBId: string;
  medium?: PhysicalConnectionMedium | undefined;
  label?: string | undefined;
  notes?: string | undefined;
  lengthMeters?: number | null | undefined;
}

/** Editable fields of a persisted connection (the ports are never moved here). */
export interface UpdatePhysicalConnectionInput {
  medium?: PhysicalConnectionMedium | undefined;
  label?: string | undefined;
  notes?: string | undefined;
  lengthMeters?: number | null | undefined;
}

/** Editable fields of a physical port; the structure (slot/module) is not edited here. */
export interface UpdatePhysicalPortInput {
  name?: string | undefined;
  label?: string | undefined;
  type?: PhysicalPortType | undefined;
  notes?: string | undefined;
  mappedInterfaceId?: string | null | undefined;
}

export interface CreatePhysicalModuleInput {
  slotId: string;
  moduleTemplateId?: string | null | undefined;
  name: string;
  model?: string | undefined;
  serial?: string | undefined;
}

/** A connector that should not exist (fabricated for a logical interface). */
export interface PhysicalBadPort {
  id: string;
  name: string;
  interfaceName: string;
  reason: string;
}

/**
 * Uma interface que o sync decidiu **não** transformar em conector, com o motivo.
 * Existe para o operador ver os nomes reais retornados pelo equipamento.
 */
export interface PhysicalSyncDiagnostic {
  interfaceName: string;
  classification: PhysicalInterfaceClass;
  /** Motivo do descarte (nunca é mapeado silenciosamente). */
  reason: string;
}

/**
 * Result of one interface synchronization: how many connectors were mapped or
 * created and how many logical/unrecognized interfaces were deliberately
 * ignored, plus the leftovers of the previous (unfiltered) behavior.
 */
export interface PhysicalInterfaceSyncReport {
  ports: PhysicalPort[];
  created: number;
  mapped: number;
  skippedLogical: number;
  skippedUnknown: number;
  /** Physical connectors não criados por política (template de fabricante/cage já criado). */
  skippedByPolicy: number;
  /**
   * Nomes de interface físicos/desconhecidos que **não** encontraram conector.
   * É o diagnóstico que permite ver os nomes reais do equipamento.
   */
  unrecognized: PhysicalSyncDiagnostic[];
  /** Interfaces lógicas ignoradas de propósito (VLAN/bridge/sub-interface/lane). */
  ignoredLogical: PhysicalSyncDiagnostic[];
  badPorts: PhysicalBadPort[];
}

/** Result of removing the connectors fabricated for logical interfaces. */
export interface PhysicalReconcileResult {
  removed: number;
  kept: number;
  removedPorts: PhysicalBadPort[];
  keptPorts: PhysicalBadPort[];
}

/**
 * Localização EXATA de um conector físico a partir da interface vinculada.
 *
 * O vínculo vem de `PhysicalPort.mappedInterfaceId` — um id persistido, não uma
 * heurística. Por isso `confidence` é sempre `CONFIRMED`: quando não existe
 * conector para a interface, a resposta é ausência (404), nunca um palpite.
 *
 * O vizinho LLDP é informação separada e mantém a confiança do snapshot
 * (`confidence`/`resolved`/`ambiguous`), que pode ser AMBIGUOUS ou UNRESOLVED.
 */
export interface PhysicalPortLocation {
  interfaceId: string;
  siteId: string;
  siteName: string;
  rackId: string;
  rackName: string;
  assetId: string;
  assetName: string;
  portId: string;
  portName: string;
  portLabel: string;
  portSide: PhysicalPortSide;
  role: PhysicalPortRole;
  state: PhysicalPortState;
  slotLabel: string | null;
  moduleName: string | null;
  lldp: PhysicalPortLldp | null;
  confidence: 'CONFIRMED';
}

/** ————————————————— Descoberta física read-only (ENTITY-MIB) ————————————————— */

/**
 * Como a board observada no equipamento casou com o catálogo de módulos.
 * `EXACT`/`ALIAS` são determinísticos; `AMBIGUOUS` nunca pode virar instalação.
 */
export type PhysicalHardwareMatchKind = 'EXACT' | 'ALIAS' | 'UNKNOWN' | 'AMBIGUOUS';

/**
 * Ação conceitual do preview de descoberta. Nesta fase NADA é aplicado e não
 * existe `DELETE`: `EMPTY` significa apenas "o equipamento não publicou board
 * neste slot nesta leitura". `CONFLICT` marca remoção/substituição que exigiria
 * revisão manual (o módulo instalado tem cabo ou interface mapeada).
 */
export type PhysicalHardwarePreviewAction =
  | 'KEEP'
  | 'ADD'
  | 'REPLACE'
  | 'EMPTY'
  | 'UNKNOWN'
  | 'AMBIGUOUS'
  | 'INCOMPATIBLE'
  | 'CONFLICT';

export interface PhysicalHardwareDiscoveryBoard {
  /** `entPhysicalIndex` da board (string: identificador SNMP, nunca truncado). */
  entityIndex: string;
  name: string;
  modelName: string;
  descr: string;
  isFru: boolean | null;
  /** `moduleKey` do catálogo quando o match foi determinístico. */
  templateKey: string | null;
  match: PhysicalHardwareMatchKind;
  /** Estágio determinístico que decidiu o match (ex.: `modelName→partNumber`). */
  matchStage: string | null;
  /** Candidatos quando o match ficou AMBIGUOUS. */
  candidates: string[];
}

export interface PhysicalHardwareDiscoveryPersistedModule {
  moduleId: string;
  model: string;
  templateKey: string | null;
  /** O módulo instalado tem cabo conectado (bloqueia remoção/substituição automática). */
  hasCable: boolean;
  /** Alguma porta do módulo está mapeada para uma interface lógica. */
  hasMapping: boolean;
}

export interface PhysicalHardwareDiscoverySlot {
  /** Identidade estável do slot no catálogo (`slot-<index>`). */
  slotKey: string;
  slotNumber: number | null;
  role: string | null;
  moduleKeys: string[];
  observedContainerIndex: string | null;
  board: PhysicalHardwareDiscoveryBoard | null;
  persisted: PhysicalHardwareDiscoveryPersistedModule | null;
  action: PhysicalHardwarePreviewAction;
  reason: string;
  /** Portas que o template declara (preview; nada é materializado nesta fase). */
  plannedPortCount: number | null;
  /** Trilha de evidência: container → slot, classe da board, estágios do match. */
  evidence: string[];
}

export interface PhysicalHardwareDiscoveryStructuralEntity {
  entityIndex: string;
  kind: string;
  name: string;
  modelName: string;
  descr: string;
  reason: string;
}

export interface PhysicalHardwareDiscoveryCounts {
  entities: number;
  slots: number;
  boards: number;
  boardsMapped: number;
  boardsUnknown: number;
  structural: number;
  ports: number;
}

/** Resultado read-only da descoberta de hardware (preview; sem persistência). */
export interface PhysicalHardwareDiscoveryPreview {
  assetId: string;
  deviceId: string | null;
  discoveredAt: string;
  source: 'SNMP_ENTITY_MIB';
  durationMs: number;
  /**
   * Identidade determinística do estado observado (slots, boards, matches,
   * inventário e catálogo). O APPLY só aceita este `previewId`: se o equipamento
   * ou o inventário mudarem entre o preview e o apply, a aplicação é recusada
   * com 409 (guard contra TOCTOU). Não inclui `discoveredAt`/`durationMs`.
   */
  previewId: string;
  chassis: { entityIndex: string; name: string; model: string; descr: string } | null;
  counts: PhysicalHardwareDiscoveryCounts;
  slots: PhysicalHardwareDiscoverySlot[];
  structuralEntities: PhysicalHardwareDiscoveryStructuralEntity[];
  unknownEntities: PhysicalHardwareDiscoveryStructuralEntity[];
  warnings: string[];
}

/** Como uma ação do preview terminou no APPLY. */
export type PhysicalHardwareApplyOutcome = 'APPLIED' | 'SKIPPED' | 'FAILED';

/** Resultado por slot do APPLY (nunca inclui remoção automática). */
export interface PhysicalHardwareApplySlotResult {
  slotNumber: number | null;
  action: PhysicalHardwarePreviewAction;
  outcome: PhysicalHardwareApplyOutcome;
  reason: string;
  moduleId: string | null;
  moduleKey: string | null;
  /** Portas materializadas a partir do template do módulo (nunca cabos). */
  portsCreated: number;
  portNames: string[];
}

/** Resultado do APPLY controlado do preview de descoberta. */
export interface PhysicalHardwareApplyResult {
  assetId: string;
  deviceId: string;
  /** Identidade do preview que autorizou esta aplicação (igual ao `previewId` conferido). */
  previewId: string;
  appliedAt: string;
  durationMs: number;
  slots: PhysicalHardwareApplySlotResult[];
  applied: number;
  skipped: number;
  failed: number;
}

/** Entrada do APPLY: exige o `previewId` e permite restringir a slots específicos. */
export interface PhysicalHardwareApplyInput {
  /** Identidade do preview aprovado — obrigatória (guard contra TOCTOU). */
  previewId: string;
  /** Quando omitido, aplica todas as ações elegíveis (ADD/REPLACE seguro). */
  slots?: number[] | undefined;
}
