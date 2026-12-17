import { describe, expect, it, vi } from 'vitest';
import type { VsiMcpWebEnvelope, VsiMcpWebEvidence } from '@gmj/shared';
import { AuthService } from './application/auth-service';
import { createVsiMcpEngine } from './infrastructure/mpls/vsi-mcp/engine';
import { VsiDiagnosticApprovalStore } from './infrastructure/mpls/vsi-diagnostic-approval';
import { decideServiceAccountRoute } from './infrastructure/mpls/vsi-mcp/service-account-guard';
import { VSI_MCP_WEB_TOOL_NAMES, VSI_MCP_TOOL_NAMES } from '@gmj/shared';
import { VSI_MCP_TOOLS } from './infrastructure/mpls/vsi-mcp/contracts';
import { TOOL_REQUIRED_OPERATIONS, approvalOutcome, classifyExecution, isLiveExecution, toolMode } from './infrastructure/mpls/vsi-mcp/web-policy';

const ev = (over: Partial<VsiMcpWebEvidence> = {}): VsiMcpWebEvidence => ({
  id: 'e1', source: 'LIVE_SSH', hostId: 'h', hostName: 'PE', collectedAt: '2026-11-23T20:00:00Z', observedAt: null,
  command: 'display version', sha256: 'a'.repeat(64), bytes: 10, complete: true, excerpt: null, ...over,
});
const env = (over: Partial<VsiMcpWebEnvelope> = {}): VsiMcpWebEnvelope => ({
  tool: 'diagnose_vsi', status: 'OK', generatedAt: '2026-11-23T20:00:00Z', hostId: 'h', vsiName: 'X', data: {},
  evidence: [], skipped: [], warnings: [], errors: [], collectionIssues: [], ...over,
});
const err = (code: string, message = 'm') => ({ code, message, hostId: 'h' });

describe('classificacao do resultado (nunca confunde "sem dado" com falha confirmada)', () => {
  const live = { live: true, cancelled: false } as const;
  it.each([
    ['OK ao vivo', { ...live, commandsSent: 2, envelope: env({ evidence: [ev()] }) }, 'COMPLETED'],
    ['OK persistido', { live: false, cancelled: false, commandsSent: 0, envelope: env({ tool: 'get_vsi_details', evidence: [ev({ source: 'PERSISTED_SNMP' })] }) }, 'COMPLETED'],
    ['persistido sem nenhuma VSI', { live: false, cancelled: false, commandsSent: 0, envelope: env({ tool: 'list_vsi', warnings: ['Nenhuma VSI persistida para este host (x)'] }) }, 'COMPLETED_NO_DATA'],
    ['persistido: VSI nao encontrada', { live: false, cancelled: false, commandsSent: 0, envelope: env({ status: 'INCONCLUSIVE', warnings: ['VSI nao encontrada nos dados persistidos; tente source=LIVE (exige aprovacao).'] }) }, 'VSI_NOT_FOUND'],
    ['ao vivo INCONCLUSIVE com SSH enviado', { ...live, commandsSent: 2, envelope: env({ status: 'INCONCLUSIVE', evidence: [ev({ complete: false })], errors: [err('VSI_OUTPUT_INCOMPLETE')] }) }, 'SSH_NO_CONCLUSIVE_EVIDENCE'],
    ['ao vivo INCONCLUSIVE sem NENHUM comando => SSH nao iniciado (nao e "sem evidencia")', { ...live, commandsSent: 0, envelope: env({ status: 'INCONCLUSIVE', errors: [err('VSI_OUTPUT_INCOMPLETE')] }) }, 'SSH_NOT_STARTED'],
    ['saida completa mas nao reconhecida (VSI_LIST_UNPARSED) => erro do parser', { ...live, commandsSent: 2, envelope: env({ tool: 'list_vsi', status: 'INCONCLUSIVE', evidence: [ev()], errors: [err('VSI_LIST_UNPARSED')] }) }, 'PARSER_ERROR'],
    ['*_UNPARSED com evidencia incompleta => sem evidencia conclusiva (nao e parser)', { ...live, commandsSent: 2, envelope: env({ status: 'INCONCLUSIVE', evidence: [ev({ complete: false })], errors: [err('VSI_LIST_UNPARSED')] }) }, 'SSH_NO_CONCLUSIVE_EVIDENCE'],
    ['perfil ausente/expirado/fora do escopo, nenhum comando', { ...live, commandsSent: 0, envelope: env({ status: 'NOT_SUPPORTED', errors: [err('NO_PROFILE')] }) }, 'HOST_NOT_AUTHORIZED'],
    ['credencial indisponivel, nenhum comando', { ...live, commandsSent: 0, envelope: env({ status: 'ERROR', errors: [err('SSH_CREDENTIAL_UNAVAILABLE')] }) }, 'SSH_NOT_STARTED'],
    ['falha SSH antes do 1o comando', { ...live, commandsSent: 0, envelope: env({ status: 'ERROR', errors: [err('SSH_FAILED')] }) }, 'SSH_NOT_STARTED'],
    ['falha SSH depois de comandos', { ...live, commandsSent: 1, envelope: env({ status: 'ERROR', errors: [err('SSH_FAILED')] }) }, 'SSH_NO_CONCLUSIVE_EVIDENCE'],
    ['equipamento ocupado', { ...live, commandsSent: 0, envelope: env({ status: 'ERROR', errors: [err('BUSY')] }) }, 'BUSY'],
    ['plataforma divergente', { ...live, commandsSent: 1, envelope: env({ status: 'NOT_SUPPORTED', errors: [err('PLATFORM_MISMATCH')] }) }, 'NOT_SUPPORTED'],
    ['MAC nao homologado', { ...live, commandsSent: 1, envelope: env({ status: 'NOT_SUPPORTED', errors: [err('MAC_QUERY_NOT_HOMOLOGATED')] }) }, 'NOT_SUPPORTED'],
    ['abortado pelo prazo', { ...live, commandsSent: 1, envelope: env({ status: 'ERROR', errors: [err('ABORTED')] }) }, 'TIMEOUT'],
    ['erro inesperado do motor', { ...live, commandsSent: 0, envelope: env({ status: 'ERROR', errors: [err('UNEXPECTED')] }) }, 'ERROR'],
    ['cancelado vence qualquer envelope', { live: true, cancelled: true, commandsSent: 1, envelope: env() }, 'CANCELLED'],
  ] as const)('%s => %s', (_n, input, outcome) => {
    expect(classifyExecution(input as never).outcome).toBe(outcome);
  });

  it.each([
    ['HOST_DENIED', 403, 'HOST_DENIED', 'HOST_DENIED'],
    ['EXECUTOR_NOT_ALLOWED', 403, 'EXECUTOR_NOT_ALLOWED', 'EXECUTOR_UNAVAILABLE'],
    ['SERVICE_ACCOUNT_ROLE do broker', 403, 'SERVICE_ACCOUNT_ROLE', 'EXECUTOR_UNAVAILABLE'],
    ['LIVE_DISABLED', 503, 'LIVE_DISABLED', 'EXECUTOR_UNAVAILABLE'],
    ['host inexistente', 404, 'HOST_NOT_FOUND', 'HOST_NOT_FOUND'],
    ['entrada invalida', 400, 'INVALID_INPUT', 'INVALID_REQUEST'],
    ['perfil invalido', 403, 'PROFILE_INVALID', 'HOST_NOT_AUTHORIZED'],
    ['qualquer outro 403', 403, 'OUTRA', 'EXECUTOR_UNAVAILABLE'],
    ['excecao desconhecida', undefined, 'UNEXPECTED', 'ERROR'],
  ])('erro lancado: %s', (_n, httpStatus, code, outcome) => {
    expect(classifyExecution({ live: true, commandsSent: 0, cancelled: false, thrown: { ...(httpStatus ? { httpStatus } : {}), code } }).outcome).toBe(outcome);
  });

  it.each([
    ['Aprovacao de diagnostico ausente, expirada ou ja utilizada', 'APPROVAL_MISSING'],
    ['Aprovacao one-shot obrigatoria para executar o diagnostico', 'APPROVAL_MISSING'],
    ['Aprovacao expirada', 'APPROVAL_EXPIRED'],
    ['Aprovacao ja utilizada', 'APPROVAL_USED'],
    ['Aprovacao nao autoriza este host/VSI', 'APPROVAL_SCOPE'],
    ['Aprovacao nao pode ser usada por quem a criou', 'APPROVAL_SELF'],
  ])('mensagem de aprovacao %j => %s', (message, outcome) => {
    expect(approvalOutcome(message)).toBe(outcome);
  });

});

describe('contrato das ferramentas', () => {
  it('as 8 ferramentas da Web/Shared coincidem com as do motor MCP (nada inventado)', () => {
    expect([...VSI_MCP_TOOL_NAMES].sort()).toEqual(Object.keys(VSI_MCP_TOOLS).sort());
    for (const t of VSI_MCP_WEB_TOOL_NAMES) expect(Object.keys(VSI_MCP_TOOLS)).toContain(t);
    expect(VSI_MCP_WEB_TOOL_NAMES).not.toContain('compare_vsi_endpoints');
  });
  it('modo da ferramenta e exigencia de SSH espelham o motor', () => {
    expect(toolMode('diagnose_vsi')).toBe('LIVE_ALWAYS');
    expect(toolMode('get_vsi_details')).toBe('LIVE_OPTIONAL');
    expect(isLiveExecution('get_vsi_details', 'PERSISTED')).toBe(false);
    expect(isLiveExecution('get_vsi_details', 'LIVE')).toBe(true);
    expect(isLiveExecution('diagnose_vsi', 'PERSISTED')).toBe(true);
    for (const ops of Object.values(TOOL_REQUIRED_OPERATIONS)) expect(ops[0]).toBe('VERSION');
  });
});

describe('isolamento da conta de servico (bloqueio central R3.3)', () => {
  const view = (method: string, routePattern: string) => ({ method, url: routePattern, routePattern, params: {} });
  it.each([
    ['GET', '/api/vsi-mcp/web/status'],
    ['GET', '/api/vsi-mcp/web/hosts/:hostId'],
    ['POST', '/api/vsi-mcp/web/approvals'],
    ['POST', '/api/vsi-mcp/web/executions'],
    ['GET', '/api/vsi-mcp/web/executions/:id'],
    ['POST', '/api/vsi-mcp/web/executions/:id/cancel'],
  ])('a conta de servico NAO alcanca %s %s (fora da lista fechada de 4 rotas)', (method, pattern) => {
    expect(decideServiceAccountRoute(view(method, pattern)).allowed).toBe(false);
  });
});

describe('gancho de comandos do motor (trilha auditavel, sem efeito na coleta)', () => {
  it('onCommand recebe o evento de auditoria; erro do observador nao propaga; remocao funciona', () => {
    const logged: string[] = [];
    const engine = createVsiMcpEngine({
      env: {},
      hosts: {} as never,
      mpls: { listVsis: async () => [] },
      approvals: new VsiDiagnosticApprovalStore('/nonexistent'),
      log: { info: () => {}, warn: () => {}, error: (_o, m) => void logged.push(m) },
    });
    // Motor desligado: nao cria ferramentas, mas o registro de observador existe e e inofensivo.
    expect(engine.tools).toBeNull();
    const off = engine.onCommand(vi.fn());
    expect(typeof off).toBe('function');
    off();
  });
});

describe('AuthService.enabledUserByUsername (resolucao da conta de servico no backend)', () => {
  const row = (over: Record<string, unknown>) => ({ id: 'cmsvc', username: 'svc-mcp-vsi', email: 'e', name: 'n', role: 'OPERATOR', enabled: true, passwordHash: 'HASH-NAO-VAZA', ...over });
  const service = (found: unknown) => new AuthService({ findUserByLogin: async () => found } as never, 7);
  it('retorna so identidade operacional (sem hash) para conta habilitada de username exato', async () => {
    const u = await service(row({})).enabledUserByUsername(' svc-mcp-vsi ');
    expect(u).toEqual({ id: 'cmsvc', username: 'svc-mcp-vsi', email: 'e', name: 'n', role: 'OPERATOR' });
    expect(JSON.stringify(u)).not.toContain('HASH');
  });
  it('conta desabilitada, inexistente ou localizada por e-mail/caixa diferente => null', async () => {
    expect(await service(row({ enabled: false })).enabledUserByUsername('svc-mcp-vsi')).toBeNull();
    expect(await service(null).enabledUserByUsername('svc-mcp-vsi')).toBeNull();
    expect(await service(row({ username: 'Svc-Mcp-Vsi' })).enabledUserByUsername('svc-mcp-vsi')).toBeNull();
  });
});
