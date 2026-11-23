import { randomUUID } from 'node:crypto';
import type { AuthUser, VsiMcpWebEnvelope, VsiMcpWebExecution, VsiMcpWebExecutionSummary, VsiMcpWebToolName } from '@gmj/shared';
import type { VsiMcpToolName } from './contracts';
import type { VsiMcpTools } from './tools';
import { OUTCOME_MESSAGES, classifyExecution, isLiveExecution } from './web-policy';

type Operator = Pick<AuthUser, 'id' | 'username' | 'role'>;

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

export interface WebExecutionStart {
  requester: Pick<AuthUser, 'id' | 'username'> & { role: 'ADMIN' | 'OPERATOR' };
  /** Identidade de servico que EXECUTA no backend (resolvida pela API; nunca vem do navegador). */
  executor: Operator;
  tool: VsiMcpWebToolName;
  source: 'PERSISTED' | 'LIVE';
  hostId: string;
  vsiName: string | null;
  approvalId: string | null;
  /** Entrada ja montada para a ferramenta (a propria ferramenta a valida com o schema `.strict()`). */
  input: Record<string, unknown>;
}

interface Job {
  id: string;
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
  /** Teto de execucoes ao vivo simultaneas (alem de 1 por equipamento). */
  maxRunning?: number;
  /** Quantas execucoes concluidas permanecem consultaveis (somente memoria desta instancia). */
  maxRetained?: number;
  /** Prazo duro por execucao; a ferramenta tem o seu proprio (90 s). */
  hardDeadlineMs?: number;
  now?: () => number;
}

/**
 * Gerencia execucoes da Web sobre o MOTOR MCP existente (`VsiMcpTools.call`): nao ha segundo motor, coletor ou politica.
 * Estado em MEMORIA (nenhuma migration): reiniciar a API descarta os resultados guardados.
 */
export class VsiMcpWebExecutions {
  private readonly jobs = new Map<string, Job>();
  private readonly maxRunning: number;
  private readonly maxRetained: number;
  private readonly hardDeadlineMs: number;
  private readonly now: () => number;

  constructor(
    private readonly tools: VsiMcpTools,
    options: WebExecutionsOptions = {},
  ) {
    this.maxRunning = options.maxRunning ?? 2;
    this.maxRetained = options.maxRetained ?? 50;
    this.hardDeadlineMs = options.hardDeadlineMs ?? 100_000;
    this.now = options.now ?? Date.now;
  }

  /** Ligado ao gancho de auditoria do motor: atribui cada comando enviado a execucao em curso do equipamento. */
  recordCommand(event: { tool: VsiMcpToolName; operatorId: string; hostId: string; command: string }): void {
    for (const job of this.jobs.values()) {
      // Mesmo equipamento, mesma identidade executora E mesma ferramenta: reduz atribuicao indevida se outro cliente MCP
      // (a conta de servico tambem serve o MCP dedicado) estiver usando o equipamento.
      if (job.state === 'FINISHED' || job.start.hostId !== event.hostId || job.start.executor.id !== event.operatorId || job.start.tool !== event.tool) continue;
      job.commandsSent.push({ command: event.command, at: new Date(this.now()).toISOString() });
      job.stage = `Executando no equipamento: ${event.command}`;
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
    const job: Job = {
      id: randomUUID(),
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
    void this.run(job);
    return this.view(job);
  }

  private async run(job: Job): Promise<void> {
    job.state = 'RUNNING';
    job.stage = 'Executando a ferramenta MCP';
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(this.hardDeadlineMs)]);
    let envelope: VsiMcpWebEnvelope | null = null;
    let thrown: { httpStatus?: number; code?: string; message?: string } | null = null;
    try {
      envelope = (await this.tools.call(job.start.tool, job.start.input, job.start.executor, signal)) as unknown as VsiMcpWebEnvelope;
    } catch (error) {
      const e = error as { httpStatus?: number; code?: string; message?: string };
      thrown = { ...(e.httpStatus !== undefined ? { httpStatus: e.httpStatus } : {}), ...(e.code !== undefined ? { code: e.code } : {}), ...(e.message ? { message: e.message } : {}) };
      // Excecao desconhecida (nao e erro de politica da ferramenta): nada do texto original vai para o navegador.
      if (thrown.code === undefined && thrown.httpStatus === undefined) thrown = { code: 'UNEXPECTED' };
    }
    const timedOut = !job.cancelled && signal.aborted;
    const classified = classifyExecution({
      live: isLiveExecution(job.start.tool, job.start.source),
      commandsSent: job.commandsSent.length,
      cancelled: job.cancelled,
      thrown,
      envelope,
    });
    // Estouro do prazo duro sem envelope proprio de ABORTED.
    const final = timedOut && classified.outcome === 'ERROR' ? { outcome: 'TIMEOUT' as const, message: OUTCOME_MESSAGES.TIMEOUT } : classified;
    job.outcome = final.outcome;
    job.message = final.message;
    job.result = envelope;
    job.completedAt = this.now();
    job.state = 'FINISHED';
    job.stage = 'Concluído';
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
      job.controller.abort('OPERATOR_CANCELLED');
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
