/**
 * Contrato (API <-> Web) do diagnostico VSI pelo motor MCP DEDICADO, iniciado pela interface.
 *
 * Nada aqui carrega credencial: a conta de servico (`svc-mcp-vsi`) existe SOMENTE no backend; o navegador nunca recebe a
 * senha, o token do cliente MCP nem acesso a porta 3343. Os tipos espelham o envelope REAL das ferramentas
 * (`apps/api/src/infrastructure/mpls/vsi-mcp/contracts.ts`); nada foi inventado alem de rotulos de classificacao.
 */

/** As 8 ferramentas publicadas pelo MCP VSI. */
export const VSI_MCP_TOOL_NAMES = [
  'list_vsi',
  'get_vsi_details',
  'get_vsi_ac_bindings',
  'get_vsi_pseudowires',
  'get_vsi_mac_table',
  'get_vsi_vlan_encapsulation',
  'diagnose_vsi',
  'compare_vsi_endpoints',
] as const;
export type VsiMcpToolName = (typeof VSI_MCP_TOOL_NAMES)[number];

/** Ferramentas que a Web pode iniciar nesta versao (compare_vsi_endpoints exige duas pontas autorizadas e duas aprovacoes). */
export const VSI_MCP_WEB_TOOL_NAMES = [
  'list_vsi',
  'get_vsi_details',
  'get_vsi_ac_bindings',
  'get_vsi_pseudowires',
  'get_vsi_mac_table',
  'get_vsi_vlan_encapsulation',
  'diagnose_vsi',
] as const;
export type VsiMcpWebToolName = (typeof VSI_MCP_WEB_TOOL_NAMES)[number];

export const VSI_MCP_OPERATION_KINDS = [
  'VERSION',
  'VSI_LIST',
  'VSI_VERBOSE',
  'VSI_MAC',
  'INTERFACE_CONFIG',
  'INTERFACE_STATE',
  'VLAN_INFO',
  'ETRUNK_BRIEF',
  'ETRUNK_INFO',
  'ETH_TRUNK_INFO',
] as const;
export type VsiMcpOperationKind = (typeof VSI_MCP_OPERATION_KINDS)[number];

/** Situacao do equipamento perante o diagnostico MCP (decidida SO pelo backend). */
export type VsiMcpWebHostStatus = 'AUTHORIZED' | 'NO_PROFILE' | 'PROFILE_EXPIRED' | 'HOST_DENIED';

export type VsiMcpWebToolMode = 'LIVE_OPTIONAL' | 'LIVE_ALWAYS';

export interface VsiMcpWebToolInfo {
  name: VsiMcpToolName;
  /** LIVE_OPTIONAL = `source` PERSISTED (so banco, sem SSH) ou LIVE (abre SSH); LIVE_ALWAYS = sempre abre SSH. */
  mode: VsiMcpWebToolMode;
  /** Operacoes read-only do perfil necessarias para a coleta ao vivo. */
  requiredOperations: VsiMcpOperationKind[];
  /** A Web pode iniciar a ferramenta NESTE equipamento (algum modo). */
  available: boolean;
  /** O modo ao vivo (SSH, com aprovacao ADMIN one-shot) esta autorizado no perfil deste equipamento. */
  liveAvailable: boolean;
  /** Motivo (codigo) quando `available=false` ou, para LIVE_OPTIONAL, quando `liveAvailable=false`. */
  unavailableReason: 'HOST_NOT_AUTHORIZED' | 'OPERATION_NOT_IN_PROFILE' | 'OPERATION_NOT_HOMOLOGATED' | 'NOT_OFFERED_BY_WEB' | null;
}

/**
 * Cobertura do diagnostico MCP por equipamento do inventario (decidida SO pelo backend).
 * ELIGIBLE = existe perfil (explicito ou derivado) vigente; os demais NUNCA abrem SSH.
 */
export const VSI_MCP_COVERAGE_STATUSES = ['ELIGIBLE', 'NOT_ENROLLED', 'NEEDS_VALIDATION', 'NOT_SUPPORTED', 'NOT_APPLICABLE', 'BLOCKED', 'NOT_CONFIGURED'] as const;
export type VsiMcpCoverageStatus = (typeof VSI_MCP_COVERAGE_STATUSES)[number];

export const VSI_MCP_COVERAGE_REASONS = [
  'EXPLICIT_PROFILE',
  'EXPLICIT_PROFILE_EXPIRED',
  'DERIVED_PROFILE',
  'HOST_DENIED',
  'CRITICAL_HOST',
  'CRITICALITY_UNCLASSIFIED',
  'SSH_NOT_ENABLED',
  'SSH_CREDENTIAL_MISSING',
  'SSH_ENDPOINT_INVALID',
  'VENDOR_NOT_SUPPORTED',
  'DEVICE_TYPE_NOT_SUPPORTED',
  'FAMILY_NOT_SUPPORTED',
  'FAMILY_UNIDENTIFIED',
  'SSH_NOT_PROVEN',
  'NO_VSI_SERVICE',
  'RELEASE_NOT_VALIDATED',
  'CONTEXT_NOT_DERIVABLE',
  'PROMPT_NOT_DERIVABLE',
  'COVERAGE_NOT_CONFIGURED',
  'COVERAGE_EXPIRED',
  'FAMILY_NOT_ENABLED',
  'NOT_IN_ALLOWLIST',
  'HOST_KEY_NOT_PINNED',
] as const;
export type VsiMcpCoverageReason = (typeof VSI_MCP_COVERAGE_REASONS)[number];

export interface VsiMcpCoverageHost {
  hostId: string;
  name: string;
  vendor: string | null;
  model: string | null;
  /** Familia identificada pelo inventario/SNMP (nunca informada pelo navegador). */
  family: string | null;
  release: string | null;
  status: VsiMcpCoverageStatus;
  reason: VsiMcpCoverageReason;
  /** Texto pt-BR fixo (sem endpoint, usuario, fingerprint nem credencial). */
  message: string;
  /** Operacoes read-only efetivas (perfil e HOMOLOGATED para a familia); vazio quando nao ELIGIBLE. */
  operations: VsiMcpOperationKind[];
  tools: VsiMcpWebToolInfo[];
}

export interface VsiMcpCoverageSummary {
  total: number;
  sshConfigured: number;
  byStatus: Record<VsiMcpCoverageStatus, number>;
  hosts: VsiMcpCoverageHost[];
}

export interface VsiMcpWebExecutorState {
  /** O motor MCP esta habilitado e a politica de seguranca esta completa (falha fechada). */
  engineEnabled: boolean;
  /**
   * O MCP DEDICADO esta configurado e respondendo E a conta de servico esta cadastrada, habilitada, OPERATOR e vinculada ao
   * guard. A execucao da Web SO passa pelo MCP dedicado: sem ele nao ha execucao (nenhuma alternativa direta na API).
   */
  available: boolean;
  /** Apenas o nome da conta (nao e segredo). */
  username: string | null;
  reason:
    | 'ENGINE_DISABLED'
    | 'POLICY_INCOMPLETE'
    | 'MCP_NOT_CONFIGURED'
    | 'MCP_UNAVAILABLE'
    | 'SERVICE_ACCOUNT_NOT_CONFIGURED'
    | 'SERVICE_ACCOUNT_UNAVAILABLE'
    | null;
}

export interface VsiMcpWebHostCapability {
  hostId: string;
  status: VsiMcpWebHostStatus;
  family: string | null;
  validFrom: string | null;
  expiresAt: string | null;
  /** Operacoes read-only autorizadas no perfil (nomes de operacao; nunca comando livre, endpoint ou fingerprint). */
  operations: VsiMcpOperationKind[];
  tools: VsiMcpWebToolInfo[];
}

export interface VsiMcpWebStatus {
  executor: VsiMcpWebExecutorState;
  /** Quantos equipamentos tem perfil MCP vigente (a lista de ids so vem no resumo por host). */
  authorizedHostCount: number;
  authorizedHostIds: string[];
  /** Os 8 nomes publicados pelo MCP (mesma lista do /api/vsi-mcp/status). */
  publishedTools: VsiMcpToolName[];
  limits: { approvalTtlSeconds: { min: number; default: number; max: number }; deadlineSeconds: number };
}

/** Resultado classificado de uma execucao (o que a tela mostra; nunca mistura "sem dado" com "falha confirmada"). */
export type VsiMcpWebOutcome =
  | 'COMPLETED'
  | 'COMPLETED_NO_DATA'
  | 'SSH_NO_CONCLUSIVE_EVIDENCE'
  | 'SSH_NOT_STARTED'
  | 'PARSER_ERROR'
  | 'NOT_SUPPORTED'
  | 'VSI_NOT_FOUND'
  | 'HOST_NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'HOST_DENIED'
  | 'HOST_NOT_AUTHORIZED'
  | 'EXECUTOR_UNAVAILABLE'
  /** O MCP dedicado nao esta configurado, inacessivel, recusou o token ou respondeu de forma invalida. */
  | 'MCP_UNAVAILABLE'
  | 'APPROVAL_MISSING'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_USED'
  | 'APPROVAL_SCOPE'
  | 'APPROVAL_SELF'
  | 'BUSY'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'ERROR';

export type VsiMcpWebState = 'QUEUED' | 'RUNNING' | 'FINISHED';

export interface VsiMcpWebEvidence {
  id: string;
  source: 'PERSISTED_SNMP' | 'LIVE_SSH';
  hostId: string;
  hostName: string;
  collectedAt: string;
  observedAt: string | null;
  command: string | null;
  sha256: string | null;
  bytes: number;
  complete: boolean;
  excerpt: string | null;
  /** true = o `excerpt` e MENOR que a saida capturada (sha256/bytes sao da saida inteira). Presente so em `list_vsi` de homologacao; ausente nas demais respostas. */
  excerptTruncated?: boolean;
}

export interface VsiMcpWebEnvelope {
  tool: VsiMcpToolName;
  status: 'OK' | 'INCONCLUSIVE' | 'NOT_SUPPORTED' | 'ERROR';
  generatedAt: string;
  hostId: string | null;
  vsiName: string | null;
  data: unknown;
  evidence: VsiMcpWebEvidence[];
  skipped: Array<{ hostId: string; command: string; reason: string; note: string }>;
  warnings: string[];
  errors: Array<{ code: string; message: string; hostId?: string }>;
  collectionIssues: Array<{
    code: 'OUTPUT_INCOMPLETE' | 'OPERATION_SKIPPED' | 'COLLECTION_ERROR';
    hostId: string | null;
    command: string | null;
    evidenceId: string | null;
    detail: string;
  }>;
}

export interface VsiMcpWebExecution {
  executionId: string;
  /** Sempre MCP_DEDICADO (a execucao passa pelo socket do MCP dedicado): este contrato nao cobre o legado. */
  mechanism: 'MCP_DEDICADO';
  tool: VsiMcpWebToolName;
  source: 'PERSISTED' | 'LIVE';
  hostId: string;
  vsiName: string | null;
  /** Quem pediu a execucao na interface (humano). */
  requester: { username: string; role: 'ADMIN' | 'OPERATOR' };
  /** Identidade que executou (conta de servico, via MCP dedicado); so o nome. */
  executor: { username: string };
  /** Correlacao de auditoria: o mesmo id acompanha a chamada ao MCP dedicado, a API e cada comando SSH enviado. */
  correlationId: string;
  /** Apenas o identificador one-shot (uuid), nunca credencial. */
  approvalId: string | null;
  state: VsiMcpWebState;
  stage: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  outcome: VsiMcpWebOutcome | null;
  /** Texto curto, em portugues, do motivo/estado (sem dado do equipamento). */
  message: string | null;
  /** Comandos somente leitura efetivamente enviados (trilha auditavel do broker), na ordem. */
  commandsSent: Array<{ command: string; at: string }>;
  /** Envelope integral da ferramenta quando houve resposta; null em recusa antes da coleta. */
  result: VsiMcpWebEnvelope | null;
}

export interface VsiMcpWebExecutionSummary {
  executionId: string;
  tool: VsiMcpWebToolName;
  source: 'PERSISTED' | 'LIVE';
  hostId: string;
  vsiName: string | null;
  requester: { username: string };
  state: VsiMcpWebState;
  outcome: VsiMcpWebOutcome | null;
  startedAt: string;
  durationMs: number | null;
}

export interface VsiMcpWebApproval {
  approvalId: string;
  hostId: string;
  /** Escopo da aprovacao (`vsi-name:<VSI>` ou `vsi-host:discovery`). */
  vsiId: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}

export interface VsiMcpWebExecutionRequest {
  tool: VsiMcpWebToolName;
  hostId: string;
  vsiName?: string;
  source?: 'PERSISTED' | 'LIVE';
  approvalId?: string;
  includeMac?: boolean;
  interfaces?: string[];
  vlanId?: number;
  carrierInterfaces?: string[];
  eTrunkIds?: number[];
  maxEntries?: number;
}
