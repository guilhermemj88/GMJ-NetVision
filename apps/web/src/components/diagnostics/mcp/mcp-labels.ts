import type {
  VsiMcpCoverageStatus,
  VsiMcpToolName,
  VsiMcpWebExecutorState,
  VsiMcpWebHostStatus,
  VsiMcpWebOutcome,
  VsiMcpWebToolInfo,
} from '@gmj/shared';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

/** Rotulos e descricoes das 8 ferramentas REAIS do MCP (nomes exatos publicados pelo backend). */
export const TOOL_TEXT: Record<VsiMcpToolName, { title: string; description: string }> = {
  list_vsi: { title: 'Listar VSIs', description: 'Lista as VSIs do equipamento (banco ou, ao vivo, `display vsi`).' },
  get_vsi_details: { title: 'Detalhes da VSI', description: 'Estado, sinalização, RD, MTU e contagem de AC/PW.' },
  get_vsi_ac_bindings: { title: 'ACs e vínculos', description: 'Circuitos de acesso e o vínculo `l2 binding vsi` de cada interface.' },
  get_vsi_pseudowires: { title: 'Pseudowires', description: 'Peers, estado e labels dos PWs da VSI.' },
  get_vsi_mac_table: { title: 'Tabela MAC da VSI', description: 'MACs aprendidos na VSI (consulta restrita à VSI, ao vivo).' },
  get_vsi_vlan_encapsulation: { title: 'Encapsulamento VLAN', description: 'Caminho de VLAN dos ACs (ao vivo).' },
  diagnose_vsi: { title: 'Diagnosticar VSI (uma ponta)', description: 'Diagnóstico ao vivo de uma ponta, com evidências e o que NÃO foi verificado.' },
  compare_vsi_endpoints: { title: 'Comparar pontas', description: 'Compara duas pontas (duas aprovações).' },
};

export const OUTCOME_VIEW: Record<VsiMcpWebOutcome, { label: string; tone: Tone }> = {
  COMPLETED: { label: 'Operação concluída', tone: 'ok' },
  COMPLETED_NO_DATA: { label: 'Concluída sem dados', tone: 'info' },
  SSH_NO_CONCLUSIVE_EVIDENCE: { label: 'SSH executado sem evidência conclusiva', tone: 'warn' },
  SSH_NOT_STARTED: { label: 'SSH não iniciado', tone: 'info' },
  PARSER_ERROR: { label: 'Erro do parser', tone: 'warn' },
  NOT_SUPPORTED: { label: 'Não suportado / não homologado', tone: 'info' },
  VSI_NOT_FOUND: { label: 'VSI não encontrada', tone: 'info' },
  HOST_NOT_FOUND: { label: 'Equipamento não encontrado', tone: 'info' },
  INVALID_REQUEST: { label: 'Solicitação inválida', tone: 'bad' },
  HOST_DENIED: { label: 'HOST_DENIED — equipamento excluído', tone: 'bad' },
  HOST_NOT_AUTHORIZED: { label: 'Coleta MCP não autorizada', tone: 'bad' },
  EXECUTOR_UNAVAILABLE: { label: 'Conta de serviço indisponível', tone: 'bad' },
  MCP_UNAVAILABLE: { label: 'MCP dedicado indisponível', tone: 'bad' },
  APPROVAL_MISSING: { label: 'Aprovação ausente', tone: 'warn' },
  APPROVAL_EXPIRED: { label: 'Aprovação expirada', tone: 'warn' },
  APPROVAL_USED: { label: 'Aprovação já utilizada', tone: 'warn' },
  APPROVAL_SCOPE: { label: 'Aprovação de outro equipamento/VSI', tone: 'warn' },
  APPROVAL_SELF: { label: 'Aprovação criada pelo próprio executor', tone: 'warn' },
  BUSY: { label: 'Equipamento ocupado', tone: 'warn' },
  TIMEOUT: { label: 'Tempo limite', tone: 'warn' },
  CANCELLED: { label: 'Cancelada', tone: 'info' },
  ERROR: { label: 'Falha inesperada', tone: 'bad' },
};

export const HOST_STATUS_VIEW: Record<VsiMcpWebHostStatus, { label: string; tone: Tone; detail: string }> = {
  AUTHORIZED: { label: 'Autorizado para MCP', tone: 'ok', detail: 'Este equipamento tem perfil MCP vigente.' },
  NO_PROFILE: { label: 'Sem perfil MCP', tone: 'bad', detail: 'Coleta MCP não autorizada para este equipamento. Nenhum diagnóstico será iniciado e o legado NÃO é usado automaticamente.' },
  PROFILE_EXPIRED: { label: 'Perfil MCP expirado', tone: 'bad', detail: 'O perfil MCP deste equipamento não está vigente: coleta MCP não autorizada.' },
  HOST_DENIED: { label: 'HOST_DENIED', tone: 'bad', detail: 'Equipamento excluído do diagnóstico VSI (nem aprovação pode ser criada).' },
};

export const EXECUTOR_REASON: Record<NonNullable<VsiMcpWebExecutorState['reason']>, string> = {
  ENGINE_DISABLED: 'O diagnóstico por MCP está desabilitado nesta instalação.',
  POLICY_INCOMPLETE: 'Política de segurança do MCP ausente ou inválida (falha fechada).',
  MCP_NOT_CONFIGURED: 'O MCP dedicado não está configurado no backend (endereço/token). Não há execução alternativa.',
  MCP_UNAVAILABLE: 'O MCP dedicado não está respondendo. Nenhuma execução será feita e não há alternativa direta na API.',
  SERVICE_ACCOUNT_NOT_CONFIGURED: 'Conta de serviço do MCP não configurada no backend.',
  SERVICE_ACCOUNT_UNAVAILABLE: 'Conta de serviço do MCP ausente, desabilitada ou sem o papel/vínculo exigido.',
};

export const UNAVAILABLE_REASON: Record<NonNullable<VsiMcpWebToolInfo['unavailableReason']>, string> = {
  HOST_NOT_AUTHORIZED: 'equipamento sem perfil MCP vigente',
  OPERATION_NOT_IN_PROFILE: 'operação ausente do perfil deste equipamento',
  OPERATION_NOT_HOMOLOGATED: 'operação ainda sem captura real homologada para a família deste equipamento (o motor a recusaria)',
  NOT_OFFERED_BY_WEB: 'ainda não oferecida pela interface (exige duas pontas autorizadas e duas aprovações)',
};

export function formatUtc(value: string | null | undefined): string {
  if (!value) return '—';
  const t = Date.parse(value);
  return Number.isFinite(t) ? `${new Date(t).toISOString().replace('T', ' ').slice(0, 19)} UTC` : '—';
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** Cobertura do inventario: o texto detalhado vem do backend (`message`); aqui so o rotulo e o tom do status. */
export const COVERAGE_STATUS_VIEW: Record<VsiMcpCoverageStatus, { label: string; tone: Tone }> = {
  ELIGIBLE: { label: 'Elegível', tone: 'ok' },
  NOT_ENROLLED: { label: 'Compatível, não habilitado', tone: 'warn' },
  NEEDS_VALIDATION: { label: 'Requer validação', tone: 'warn' },
  NOT_SUPPORTED: { label: 'Não suportado', tone: 'bad' },
  NOT_APPLICABLE: { label: 'Sem VSI/MPLS', tone: 'info' },
  BLOCKED: { label: 'Bloqueado', tone: 'bad' },
  NOT_CONFIGURED: { label: 'SSH não configurado', tone: 'neutral' },
};
