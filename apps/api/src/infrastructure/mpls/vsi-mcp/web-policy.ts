import {
  VSI_MCP_TOOL_NAMES,
  VSI_MCP_WEB_TOOL_NAMES,
  type VsiMcpOperationKind,
  type VsiMcpToolName,
  type VsiMcpWebEnvelope,
  type VsiMcpWebHostCapability,
  type VsiMcpWebHostStatus,
  type VsiMcpWebOutcome,
  type VsiMcpWebToolInfo,
  type VsiMcpWebToolMode,
  type VsiMcpWebToolName,
} from '@gmj/shared';
import type { VsiMcpAccessProfile } from './access-profile';
import type { McpCallResult } from './mcp-dedicated-client';
import { homologatedOperations, type HuaweiFamily } from './platform';

/**
 * Politica da Web para o diagnostico MCP (PURA: sem I/O). A decisao de seguranca continua no backend — esta camada so
 * estreita o que a interface pode iniciar e traduz o resultado em categorias que nao confundem "sem dado" com "falha".
 */

const LIVE_ALWAYS: ReadonlySet<VsiMcpToolName> = new Set(['get_vsi_mac_table', 'get_vsi_vlan_encapsulation', 'diagnose_vsi', 'compare_vsi_endpoints']);

/** Operacoes read-only do perfil que cada ferramenta exige ao vivo (espelha `tools.ts`/`collectEndpoint`). */
export const TOOL_REQUIRED_OPERATIONS: Readonly<Record<VsiMcpToolName, readonly VsiMcpOperationKind[]>> = {
  list_vsi: ['VERSION', 'VSI_LIST'],
  get_vsi_details: ['VERSION', 'VSI_VERBOSE'],
  get_vsi_pseudowires: ['VERSION', 'VSI_VERBOSE'],
  get_vsi_ac_bindings: ['VERSION', 'VSI_VERBOSE', 'INTERFACE_CONFIG'],
  get_vsi_mac_table: ['VERSION', 'VSI_VERBOSE', 'VSI_MAC'],
  get_vsi_vlan_encapsulation: ['VERSION', 'VSI_VERBOSE', 'INTERFACE_CONFIG'],
  diagnose_vsi: ['VERSION', 'VSI_VERBOSE', 'INTERFACE_CONFIG', 'VSI_MAC'],
  compare_vsi_endpoints: ['VERSION', 'VSI_VERBOSE', 'INTERFACE_CONFIG', 'VSI_MAC'],
};

export const isWebTool = (tool: string): tool is VsiMcpWebToolName => (VSI_MCP_WEB_TOOL_NAMES as readonly string[]).includes(tool);
export const toolMode = (tool: VsiMcpToolName): VsiMcpWebToolMode => (LIVE_ALWAYS.has(tool) ? 'LIVE_ALWAYS' : 'LIVE_OPTIONAL');

/** A execucao abre SSH? (ferramenta so-ao-vivo ou `source=LIVE`). */
export const isLiveExecution = (tool: VsiMcpWebToolName, source: 'PERSISTED' | 'LIVE'): boolean => toolMode(tool) === 'LIVE_ALWAYS' || source === 'LIVE';

/**
 * Situacao do equipamento. `HOST_DENIED` vence tudo (nem o perfil e consultado). Perfil vigente = validFrom <= agora < expiresAt.
 * Nao expoe endpoint, usuario nem fingerprint: so familia, validade e nomes de operacao.
 */
export function hostCapability(
  profiles: readonly VsiMcpAccessProfile[],
  hostId: string,
  denied: ReadonlySet<string>,
  now = Date.now(),
): VsiMcpWebHostCapability {
  const empty = (status: VsiMcpWebHostCapability['status']): VsiMcpWebHostCapability => ({
    hostId,
    status,
    family: null,
    validFrom: null,
    expiresAt: null,
    operations: [],
    tools: toolInfos(status, [], null),
  });
  if (denied.has(hostId)) return empty('HOST_DENIED');
  const own = profiles.filter((p) => p.hostId === hostId);
  if (own.length === 0) return empty('NO_PROFILE');
  const valid = own.filter((p) => Date.parse(p.validFrom) <= now && Date.parse(p.expiresAt) > now);
  if (valid.length === 0) return empty('PROFILE_EXPIRED');
  // Varios perfis vigentes: o broker exige correspondencia EXATA com o inventario; aqui so se resume o de maior validade.
  const profile = [...valid].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0]!;
  const operations = [...profile.operations] as VsiMcpOperationKind[];
  return {
    hostId,
    status: 'AUTHORIZED',
    family: profile.family,
    validFrom: profile.validFrom,
    expiresAt: profile.expiresAt,
    operations,
    tools: toolInfos('AUTHORIZED', operations, profile.family),
  };
}

/**
 * Disponibilidade das ferramentas. O modo ao vivo exige as operacoes no PERFIL **e** que cada uma seja HOMOLOGATED na familia
 * (o motor recusa CANDIDATE fora do modo de homologacao): a Web nao promete o que o backend vai recusar.
 */
export function toolInfos(status: VsiMcpWebHostStatus, operations: readonly VsiMcpOperationKind[], family: HuaweiFamily | null): VsiMcpWebToolInfo[] {
  const homologated = new Set<VsiMcpOperationKind>(family ? homologatedOperations(family) : []);
  return VSI_MCP_TOOL_NAMES.map((name): VsiMcpWebToolInfo => {
    const requiredOperations = [...TOOL_REQUIRED_OPERATIONS[name]] as VsiMcpOperationKind[];
    const mode = toolMode(name);
    if (!isWebTool(name))
      return { name, mode, requiredOperations, available: false, liveAvailable: false, unavailableReason: 'NOT_OFFERED_BY_WEB' };
    if (status !== 'AUTHORIZED')
      return { name, mode, requiredOperations, available: false, liveAvailable: false, unavailableReason: 'HOST_NOT_AUTHORIZED' };
    const inProfile = requiredOperations.every((op) => operations.includes(op));
    const liveAvailable = inProfile && requiredOperations.every((op) => homologated.has(op));
    const available = mode === 'LIVE_OPTIONAL' ? true : liveAvailable;
    return {
      name,
      mode,
      requiredOperations,
      available,
      liveAvailable,
      unavailableReason: liveAvailable ? null : inProfile ? 'OPERATION_NOT_HOMOLOGATED' : 'OPERATION_NOT_IN_PROFILE',
    };
  });
}

/* ------------------------------ classificacao ------------------------------ */

export const OUTCOME_MESSAGES: Readonly<Record<VsiMcpWebOutcome, string>> = {
  COMPLETED: 'Operação concluída.',
  COMPLETED_NO_DATA: 'Operação concluída sem dados: ausência de dado não é falha confirmada do equipamento.',
  SSH_NO_CONCLUSIVE_EVIDENCE: 'SSH executado, mas sem evidência conclusiva (saída ausente, incompleta ou não reconhecida).',
  SSH_NOT_STARTED: 'SSH não iniciado: nenhum comando foi enviado ao equipamento.',
  PARSER_ERROR: 'Erro do parser: a saída chegou completa, mas não foi reconhecida.',
  NOT_SUPPORTED: 'Operação não suportada ou não homologada para este equipamento/versão.',
  VSI_NOT_FOUND: 'VSI não encontrada nos dados do equipamento consultado.',
  HOST_NOT_FOUND: 'Equipamento não encontrado no inventário.',
  INVALID_REQUEST: 'Solicitação inválida.',
  HOST_DENIED: 'Equipamento excluído do diagnóstico VSI (HOST_DENIED).',
  HOST_NOT_AUTHORIZED: 'Equipamento sem perfil MCP vigente, ou operação fora do perfil: coleta MCP não autorizada.',
  EXECUTOR_UNAVAILABLE: 'Conta de serviço do MCP indisponível ou não autorizada a executar.',
  MCP_UNAVAILABLE: 'MCP dedicado indisponível: nenhuma execução foi feita e não há alternativa de execução direta na API.',
  APPROVAL_MISSING: 'Aprovação ADMIN ausente: esta operação exige uma aprovação one-shot.',
  APPROVAL_EXPIRED: 'Aprovação ADMIN expirada.',
  APPROVAL_USED: 'Aprovação ADMIN já utilizada (uso único).',
  APPROVAL_SCOPE: 'Aprovação não autoriza este equipamento/VSI.',
  APPROVAL_SELF: 'A aprovação não pode ser usada por quem a criou.',
  BUSY: 'Equipamento ocupado: já há sessão de diagnóstico ou intervalo mínimo em curso. Tente novamente.',
  TIMEOUT: 'Tempo limite atingido; evidências parciais (se houver) foram preservadas.',
  CANCELLED: 'Execução cancelada pelo operador; a sessão SSH foi encerrada.',
  ERROR: 'Falha inesperada na execução.',
};

/** Codigos de erro do envelope que significam "o perfil/politica nao permitiu" (nenhum SSH). */
const PROFILE_CODES = new Set(['NO_PROFILE', 'AMBIGUOUS_PROFILE', 'OPERATION_NOT_AUTHORIZED', 'INVENTORY_MISMATCH', 'PROFILE_EXPIRED', 'PROFILE_INVALID', 'FINGERPRINT_NOT_PINNED', 'IDENTITY_MISMATCH']);
const NO_SSH_CODES = new Set(['SSH_CREDENTIAL_UNAVAILABLE', 'CREDENTIAL_ACCESS_DENIED', 'CREDENTIAL_UNAVAILABLE', 'TOO_MANY_OPERATIONS', 'PLAN_NOT_AUTHORIZED', 'GRANT_REQUIRED', 'GRANT_MISMATCH', 'GRANT_EXPIRED', 'GRANT_SEQUENCE', 'GRANT_EXHAUSTED', 'IDENTITY_CHANGED', 'SCOPE_NOT_AUTHORIZED', 'PURPOSE_NOT_AUTHORIZED', 'OPERATOR_REQUIRED']);
const NOT_SUPPORTED_CODES = new Set(['PLATFORM_MISMATCH', 'VSI_LIST_NOT_HOMOLOGATED', 'MAC_QUERY_NOT_HOMOLOGATED']);

export interface ClassifyInput {
  live: boolean;
  /** Quantos comandos o broker auditou como enviados nesta execucao. */
  commandsSent: number;
  cancelled: boolean;
  /** Erro lancado pela ferramenta (recusas de politica/aprovacao/entrada). */
  thrown?: { httpStatus?: number; code?: string; message?: string } | null;
  envelope?: VsiMcpWebEnvelope | null;
}

export interface Classified {
  outcome: VsiMcpWebOutcome;
  message: string;
}

const compose = (outcome: VsiMcpWebOutcome, detail?: string | null): Classified => ({
  outcome,
  message: detail && !OUTCOME_MESSAGES[outcome].includes(detail) ? `${OUTCOME_MESSAGES[outcome]} (${detail})` : OUTCOME_MESSAGES[outcome],
});

export function approvalOutcome(message: string | undefined): VsiMcpWebOutcome {
  const m = (message ?? '').toLowerCase();
  // Mensagem generica do repositorio quando o arquivo da aprovacao nao existe: nao afirma qual das tres causas foi.
  if (m.includes('ausente, expirada ou ja utilizada')) return 'APPROVAL_MISSING';
  if (m.includes('quem a criou')) return 'APPROVAL_SELF';
  if (m.includes('expirada')) return 'APPROVAL_EXPIRED';
  if (m.includes('ja utilizada') || m.includes('já utilizada')) return 'APPROVAL_USED';
  if (m.includes('nao autoriza') || m.includes('não autoriza')) return 'APPROVAL_SCOPE';
  return 'APPROVAL_MISSING';
}

export function classifyExecution(input: ClassifyInput): Classified {
  const { thrown, envelope } = input;
  if (input.cancelled) return compose('CANCELLED');
  if (thrown) {
    const code = thrown.code ?? '';
    if (code === 'HOST_DENIED') return compose('HOST_DENIED');
    if (code === 'APPROVAL_REQUIRED' || thrown.httpStatus === 423) return compose(approvalOutcome(thrown.message));
    if (code === 'EXECUTOR_NOT_ALLOWED' || code === 'LIVE_DISABLED' || code === 'SERVICE_ACCOUNT_ROLE') return compose('EXECUTOR_UNAVAILABLE');
    if (code === 'HOST_NOT_FOUND') return compose('HOST_NOT_FOUND');
    if (code === 'INVALID_INPUT' || code === 'INTERFACE_NOT_AN_AC' || code === 'TOO_MANY_INTERFACES') return compose('INVALID_REQUEST', thrown.message);
    if (PROFILE_CODES.has(code)) return compose('HOST_NOT_AUTHORIZED');
    if (thrown.httpStatus === 403) return compose('EXECUTOR_UNAVAILABLE');
    return compose('ERROR');
  }
  if (!envelope) return compose('ERROR');

  const errors = envelope.errors ?? [];
  const codes = new Set(errors.map((e) => e.code));
  const hasCode = (set: ReadonlySet<string>) => errors.some((e) => set.has(e.code));
  const liveEvidence = envelope.evidence.filter((e) => e.source === 'LIVE_SSH');
  const sent = input.commandsSent > 0 || liveEvidence.length > 0;
  const firstError = errors[0]?.message ?? null;

  if (codes.has('ABORTED')) return compose('TIMEOUT');
  if (codes.has('BUSY')) return compose('BUSY', firstError);
  if (hasCode(PROFILE_CODES) && !sent) return compose('HOST_NOT_AUTHORIZED', firstError);
  if (hasCode(NOT_SUPPORTED_CODES) || envelope.status === 'NOT_SUPPORTED') return compose('NOT_SUPPORTED', firstError);
  if (hasCode(NO_SSH_CODES) && !sent) return compose('SSH_NOT_STARTED', firstError);
  if (codes.has('SSH_FAILED') || codes.has('INCOMPLETE_CAPTURE') || codes.has('PROFILE_EXPIRED'))
    return compose(sent ? 'SSH_NO_CONCLUSIVE_EVIDENCE' : 'SSH_NOT_STARTED', firstError);
  if (errors.some((e) => e.code.endsWith('_UNPARSED')))
    return compose(liveEvidence.some((e) => !e.complete) ? 'SSH_NO_CONCLUSIVE_EVIDENCE' : 'PARSER_ERROR', firstError);

  if (envelope.status === 'OK') {
    if (!input.live && envelope.warnings.some((w) => /nenhuma vsi persistida/i.test(w))) return compose('COMPLETED_NO_DATA');
    return compose('COMPLETED');
  }
  if (envelope.status === 'INCONCLUSIVE') {
    if (!input.live) return envelope.warnings.some((w) => /vsi nao encontrada/i.test(w)) ? compose('VSI_NOT_FOUND') : compose('COMPLETED_NO_DATA');
    // Ao vivo: so e "sem evidencia conclusiva" se algum comando realmente foi enviado.
    return compose(sent ? 'SSH_NO_CONCLUSIVE_EVIDENCE' : 'SSH_NOT_STARTED', firstError);
  }
  return compose('ERROR', firstError);
}

/** Recusas do PROPRIO MCP dedicado (antes de chamar a API): escopo, concorrencia, papel da conta. */
const MCP_REFUSAL: Readonly<Record<string, VsiMcpWebOutcome>> = {
  HOST_DENIED: 'HOST_DENIED',
  HOST_NOT_ALLOWED: 'HOST_NOT_AUTHORIZED',
  HOST_REQUIRED: 'INVALID_REQUEST',
  BUSY: 'BUSY',
  PREVIOUS_MAY_BE_ACTIVE: 'BUSY',
  MCP_ROLE_NOT_ALLOWED: 'EXECUTOR_UNAVAILABLE',
  INTERNAL_ERROR: 'ERROR',
};

export interface ClassifiedMcp extends Classified {
  /** Envelope da ferramenta quando a API o devolveu ao dedicado. */
  envelope: VsiMcpWebEnvelope | null;
}

const isEnvelope = (value: unknown): value is VsiMcpWebEnvelope =>
  typeof value === 'object' && value !== null && typeof (value as { tool?: unknown }).tool === 'string' && typeof (value as { status?: unknown }).status === 'string' && Array.isArray((value as { evidence?: unknown }).evidence);

/** Traduz o resultado devolvido pelo MCP dedicado na mesma classificacao do restante da Web. */
export function classifyMcpResult(result: McpCallResult, ctx: { live: boolean; commandsSent: number; cancelled: boolean }): ClassifiedMcp {
  if (ctx.cancelled) return { ...compose('CANCELLED'), envelope: null };
  switch (result.kind) {
    case 'MCP_REFUSED': {
      const outcome = MCP_REFUSAL[result.code] ?? 'ERROR';
      const detail = result.code === 'PREVIOUS_MAY_BE_ACTIVE' ? 'uma execução anterior cancelada ou expirada ainda pode estar ativa; aguarde a confirmação de ociosidade' : result.code === 'BUSY' ? 'já há uma execução ao vivo em andamento no MCP dedicado' : null;
      return { ...compose(outcome, detail), envelope: null };
    }
    case 'MCP_TRANSPORT':
      return { ...(result.code === 'API_TIMEOUT' ? compose('TIMEOUT') : result.code === 'CANCELLED' ? compose('CANCELLED') : compose('MCP_UNAVAILABLE', 'o MCP dedicado não alcançou a API')), envelope: null };
    case 'MCP_INVALID':
      return { ...compose('INVALID_REQUEST', result.message), envelope: null };
    case 'FORWARDED': {
      if (result.ok && isEnvelope(result.body)) return { ...classifyExecution({ live: ctx.live, commandsSent: ctx.commandsSent, cancelled: false, envelope: result.body }), envelope: result.body };
      const body = (result.body ?? {}) as { code?: unknown; message?: unknown };
      const thrown = { httpStatus: result.httpStatus, ...(typeof body.code === 'string' ? { code: body.code } : {}), ...(typeof body.message === 'string' ? { message: body.message } : {}) };
      return { ...classifyExecution({ live: ctx.live, commandsSent: ctx.commandsSent, cancelled: false, thrown }), envelope: null };
    }
  }
}
