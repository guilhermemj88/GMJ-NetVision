import { randomUUID } from 'node:crypto';
import type { AuthUser, VsiMcpWebEnvelope, VsiMcpWebExecution, VsiMcpWebExecutionSummary, VsiMcpWebToolName } from '@gmj/shared';
import type { VsiMcpToolName } from './contracts';
import { McpUnavailableError, type McpCallResult } from './mcp-dedicated-client';
import { OUTCOME_MESSAGES, classifyMcpResult, isLiveExecution } from './web-policy';

export class WebExecutionError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WebExecutionError';
  }
}

/** So o que a Web usa do cliente do MCP dedicado: a API NUNCA executa a ferramenta, apenas delega ao dedicado. */
export interface McpToolCaller {
  callTool(tool: string, args: unknown, options?: { correlationId?: string; signal?: AbortSignal }): Promise<McpCallResult>;
}

export interface WebExecutionLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface WebExecutionStart {
  requester: Pick<AuthUser, 'id' | 'username'> & { role: 'ADMIN' | 'OPERATOR' };
  /** Identidade de servico que o MCP dedicado usa na API (so exibicao/auditoria; a Web nunca a assume). */
  executor: Pick<AuthUser, 'id' | 'username'>;
  tool: VsiMcpWebToolName;
  source: 'PERSISTED' | 'LIVE';
  hostId: string;
  vsiName: string | null;
  approvalId: string | null;
  /** Entrada ja montada para a ferramenta (o MCP dedicado e a API a validam com o schema `.strict()`). */
  input: Record<string, unknown>;
}

interface Job {
  id: string;
  /** `web-<uuid>`: acompanha a chamada ao MCP, a API e cada comando SSH enviado. */
  correlationId: string;
  start: WebExecutionStart;
  state: VsiMcpWebExecution['state'];
  stage: string;
  startedAt: number;
  completedAt: number | null;
  commandsSent: Array<{ command: string; at: string }>;
  controller: AbortController;
  cancelled: boolean;
  outcome: VsiMcpWebExecution['outcome'];
  message: string | null;
  result: VsiMcpWebEnvelope | null;
}

export interface WebExecutionsOptions {
  /** Teto de execucoes simultaneas (alem de 1 por equipamento; o MCP dedicado tem o proprio limite). */
  maxRunning?: number;
  /** Quantas execucoes concluidas permanecem consultaveis (somente memoria desta instancia). */
  maxRetained?: number;
  /** Prazo duro por execucao (o MCP dedicado e a ferramenta tem os seus). */
  hardDeadlineMs?: number;
  now?: () => number;
  log?: WebExecutionLog;
}

const NOOP_LOG: WebExecutionLog = { info: () => {}, warn: () => {} };

/**
 * Gerencia execucoes iniciadas pela Web. A execucao e SEMPRE delegada ao MCP DEDICADO (`McpToolCaller`): este modulo nao importa
 * o motor, o coletor nem o broker, e nao ha caminho de execucao direta — se o dedicado estiver indisponivel a execucao falha
 * de forma explicita (`MCP_UNAVAILABLE`). Estado em MEMORIA (nenhuma migration): reiniciar a API descarta os resultados.
 */
export class VsiMcpWebExecutions {
  private readonly jobs = new Map<string, Job>();
  private readonly maxRunning: number;
  private readonly maxRetained: number;
  private readonly hardDeadlineMs: number;
  private readonly now: () => number;
  private readonly log: WebExecutionLog;

  constructor(
    private readonly mcp: McpToolCaller,
    options: WebExecutionsOptions = {},
  ) {
    this.maxRunning = options.maxRunning ?? 2;
    this.maxRetained = options.maxRetained ?? 50;
    this.hardDeadlineMs = options.hardDeadlineMs ?? 100_000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? NOOP_LOG;
  }

  /**
   * Gancho da trilha de auditoria da API (comando somente-leitura enviado): atribui o comando a execucao pelo MESMO
   * `correlationId` que a Web enviou ao MCP dedicado — correlacao exata, sem heuristica por equipamento/ferramenta.
   */
  recordCommand(event: { tool: VsiMcpToolName; operatorId: string; hostId: string; command: string; correlationId?: string }): void {
    if (!event.correlationId) return;
    for (const job of this.jobs.values()) {
      if (job.state === 'FINISHED' || job.correlationId !== event.correlationId) continue;
      job.commandsSent.push({ command: event.command, at: new Date(this.now()).toISOString() });
      job.stage = `Executando no equipamento: ${event.command}`;
      this.log.info({ correlationId: job.correlationId, hostId: job.start.hostId, command: event.command }, 'vsi-mcp-web: comando somente leitura enviado ao equipamento');
      return;
    }
  }

  runningCount(): number {
    let n = 0;
    for (const job of this.jobs.values()) if (job.state !== 'FINISHED') n++;
    return n;
  }

  start(params: WebExecutionStart): VsiMcpWebExecution {
    for (const job of this.jobs.values())
      if (job.state !== 'FINISHED' && job.start.hostId === params.hostId)
        throw new WebExecutionError(409, 'BUSY', 'Já existe uma execução em curso para este equipamento.');
    if (this.runningCount() >= this.maxRunning) throw new WebExecutionError(429, 'BUSY', 'Limite de execuções simultâneas atingido. Tente novamente em instantes.');
    this.evict();
    const id = randomUUID();
    const job: Job = {
      id,
      correlationId: `web-${id}`,
      start: params,
      state: 'QUEUED',
      stage: 'Aguardando execução',
      startedAt: this.now(),
      completedAt: null,
      commandsSent: [],
      controller: new AbortController(),
      cancelled: false,
      outcome: null,
      message: null,
      result: null,
    };
    this.jobs.set(job.id, job);
    // Correlacao: usuario <-> aprovacao <-> chamada MCP <-> comandos SSH (o mesmo `correlationId` em todos os logs).
    this.log.info(
      { correlationId: job.correlationId, requester: params.requester.username, requesterRole: params.requester.role, approvalId: params.approvalId, tool: params.tool, source: params.source, hostId: params.hostId, vsiName: params.vsiName },
      'vsi-mcp-web: execucao delegada ao MCP dedicado',
    );
    void this.run(job);
    return this.view(job);
  }

  private async run(job: Job): Promise<void> {
    job.state = 'RUNNING';
    job.stage = 'Executando pelo MCP dedicado';
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(this.hardDeadlineMs)]);
    let classified: { outcome: NonNullable<VsiMcpWebExecution['outcome']>; message: string; envelope: VsiMcpWebEnvelope | null };
    try {
      const result = await this.mcp.callTool(job.start.tool, job.start.input, { correlationId: job.correlationId, signal });
      classified = classifyMcpResult(result, { live: isLiveExecution(job.start.tool, job.start.source), commandsSent: job.commandsSent.length, cancelled: job.cancelled });
    } catch (error) {
      if (error instanceof McpUnavailableError) {
        this.log.warn({ correlationId: job.correlationId, code: error.code }, 'vsi-mcp-web: MCP dedicado indisponivel (sem execucao alternativa)');
        classified = { outcome: 'MCP_UNAVAILABLE', message: `${OUTCOME_MESSAGES.MCP_UNAVAILABLE} (${error.code})`, envelope: null };
      } else {
        // Excecao desconhecida: nada do texto original vai para o navegador.
        classified = { outcome: 'ERROR', message: OUTCOME_MESSAGES.ERROR, envelope: null };
      }
      if (job.cancelled) classified = { outcome: 'CANCELLED', message: OUTCOME_MESSAGES.CANCELLED, envelope: null };
    }
    // Estouro do prazo duro sem desfecho proprio.
    if (!job.cancelled && signal.aborted && classified.outcome === 'ERROR') classified = { outcome: 'TIMEOUT', message: OUTCOME_MESSAGES.TIMEOUT, envelope: classified.envelope };
    job.outcome = classified.outcome;
    job.message = classified.message;
    job.result = classified.envelope;
    job.completedAt = this.now();
    job.state = 'FINISHED';
    job.stage = 'Concluído';
    this.log.info({ correlationId: job.correlationId, requester: job.start.requester.username, hostId: job.start.hostId, outcome: job.outcome, commands: job.commandsSent.length, durationMs: job.completedAt - job.startedAt }, 'vsi-mcp-web: execucao concluida');
  }

  private evict(): void {
    const finished = [...this.jobs.values()].filter((j) => j.state === 'FINISHED').sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0));
    while (finished.length >= this.maxRetained) this.jobs.delete(finished.shift()!.id);
  }

  private canSee(job: Job, user: Pick<AuthUser, 'username' | 'role'>): boolean {
    return user.role === 'ADMIN' || job.start.requester.username === user.username;
  }

  get(id: string, user: Pick<AuthUser, 'username' | 'role'>): VsiMcpWebExecution {
    const job = this.jobs.get(id);
    // Mesma resposta para inexistente e de outro operador: o identificador nao serve de oraculo.
    if (!job || !this.canSee(job, user)) throw new WebExecutionError(404, 'NOT_FOUND', 'Execução não encontrada.');
    return this.view(job);
  }

  list(user: Pick<AuthUser, 'username' | 'role'>, limit = 20): VsiMcpWebExecutionSummary[] {
    return [...this.jobs.values()]
      .filter((j) => this.canSee(j, user))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, Math.min(Math.max(limit, 1), 50))
      .map((j) => ({
        executionId: j.id,
        tool: j.start.tool,
        source: j.start.source,
        hostId: j.start.hostId,
        vsiName: j.start.vsiName,
        requester: { username: j.start.requester.username },
        state: j.state,
        outcome: j.outcome,
        startedAt: new Date(j.startedAt).toISOString(),
        durationMs: j.completedAt === null ? null : j.completedAt - j.startedAt,
      }));
  }

  cancel(id: string, user: Pick<AuthUser, 'username' | 'role'>): VsiMcpWebExecution {
    const job = this.jobs.get(id);
    if (!job || !this.canSee(job, user)) throw new WebExecutionError(404, 'NOT_FOUND', 'Execução não encontrada.');
    if (job.state !== 'FINISHED') {
      job.cancelled = true;
      // Derruba a conexao com o MCP dedicado: ele cancela a chamada a API, que derruba a sessao SSH; a vaga do dedicado so
      // volta quando a API provar 0 sessoes ativas (nova execucao imediata e recusada como BUSY).
      job.controller.abort('OPERATOR_CANCELLED');
      this.log.info({ correlationId: job.correlationId, requester: user.username }, 'vsi-mcp-web: cancelamento solicitado');
    }
    return this.view(job);
  }

  private view(job: Job): VsiMcpWebExecution {
    const s = job.start;
    return {
      executionId: job.id,
      mechanism: 'MCP_DEDICADO',
      tool: s.tool,
      source: s.source,
      hostId: s.hostId,
      vsiName: s.vsiName,
      requester: { username: s.requester.username, role: s.requester.role },
      executor: { username: s.executor.username },
      correlationId: job.correlationId,
      approvalId: s.approvalId,
      state: job.state,
      stage: job.stage,
      startedAt: new Date(job.startedAt).toISOString(),
      completedAt: job.completedAt === null ? null : new Date(job.completedAt).toISOString(),
      durationMs: job.completedAt === null ? null : job.completedAt - job.startedAt,
      outcome: job.outcome,
      message: job.message,
      commandsSent: job.commandsSent.map((c) => ({ ...c })),
      result: job.result ? structuredClone(job.result) : null,
    };
  }
}
