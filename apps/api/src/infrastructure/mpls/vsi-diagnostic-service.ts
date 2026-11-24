import { createHash, randomUUID } from 'node:crypto';
import {
  VSI_DIAGNOSTIC_LIMITS as limits,
  type AuthUser,
  type HostRecord,
  type MplsVsi,
  type VsiDiagnosticResult as Result,
  type VsiDiagnosticCategory as Category,
  type VsiDiagnosticStatus as Status,
  type VsiDiagnosticEndpoint as Endpoint,
  type VsiDiagnosticExecutionContext as ExecutionContext,
  type VsiDiagnosticDiscovery,
} from '@gmj/shared';
import type { HostRepository } from '../persistence/host-repository';
import type { MplsRepository } from './mpls-repository';
import type { VsiDiagnosticRunner } from './vsi-diagnostic-ssh';
import { vsiCommand } from './vsi-diagnostic-policy';
import {
  observeMplsLoopback,
  observeVsi,
  isCompleteObservation,
  type CompleteCliObservation,
} from './vsi-diagnostic-observation';
import { selectRemoteCandidate, correlateReciprocalVsi } from './vsi-diagnostic-reciprocal';
import { correlateVsiEvidence } from './vsi-probe-correlation';
import { observeHuaweiPing, type PingTarget } from './vsi-probe-observation';
import { parseInterface } from './vsi-diagnostic-parser';
import { precheckVsiInventory, VsiInventoryError } from './vsi-diagnostic-inventory';
export class VsiDiagnosticError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}
type Job = {
  result: Result;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  vsi: MplsVsi;
  host: HostRecord;
  wireCommands: number;
  access: Map<string, HostAccess>;
};
/** Comandos por PE desta execução: enviados vs. aceitos com evidência completa. */
type HostAccess = {
  username: string | null;
  sent: string[];
  accepted: Set<string>;
  collected: boolean;
  probed: boolean;
};
async function abortable<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(new Error('DIAGNOSTIC_ABORTED'));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
/** Resumo honesto quando a investigacao terminou por LIMITE DE EVIDENCIA na descoberta do PE remoto (a coleta local foi feita). */
function discoverySummary(d: VsiDiagnosticDiscovery | undefined): string | null {
  const text: Partial<Record<VsiDiagnosticDiscovery['outcome'], string>> = {
    NO_PEER_OBSERVED: 'O PE local foi consultado, mas nenhum peer PW foi observado: não há PE remoto a investigar. Conclusão limitada ao PE local.',
    MULTIPLE_PEERS: 'O PE local foi consultado e há mais de um peer PW: o NetVision não escolhe um PE remoto automaticamente. Conclusão limitada ao PE local; peers listados na descoberta.',
    REMOTE_NOT_IN_INVENTORY: 'O PE local foi consultado e o peer PW foi observado, mas não corresponde a um equipamento do inventário. O PE remoto não foi presumido; conclusão limitada ao PE local.',
    REMOTE_NOT_AUTHORIZED: 'O PE local foi consultado e o PE remoto foi descoberto, mas ele não tem autorização de diagnóstico. Nada foi enviado a ele; conclusão limitada ao PE local.',
    REMOTE_EXCLUDED: 'O PE local foi consultado; o PE remoto descoberto está na lista de exclusão do diagnóstico e não foi consultado. Conclusão limitada ao PE local.',
    REMOTE_VSI_NOT_CONFIRMED: 'O PE remoto foi descoberto, mas a identidade da VSI remota não pôde ser confirmada. Conclusão limitada ao PE local.',
    LOCAL_EXCLUDED: 'O PE local está na lista de exclusão do diagnóstico; nenhum SSH foi iniciado.',
  };
  return d ? (text[d.outcome] ?? null) : null;
}
export class VsiDiagnosticService {
  private readonly jobs = new Map<string, Job>();
  private readonly reserved = new Set<string>();
  private readonly queue: Job[] = [];
  private running: Promise<void> | null = null;
  private closing = false;
  constructor(
    private readonly hosts: Pick<HostRepository, 'getHost' | 'listHosts' | 'getInterfaceHistory'>,
    private readonly mpls: Pick<MplsRepository, 'listVsis' | 'getHostOverview'>,
    private readonly ssh: VsiDiagnosticRunner,
    private readonly audit: (event: {
      diagnosticId: string;
      operatorId: string;
      hostId: string;
      command: string;
    }) => void = () => {},
    private readonly beforeStart: (hostId: string, vsiId: string, approvalId?: string) => void = () => {},
    /** Equipamentos excluidos do diagnostico (ex.: F1A): nunca recebem SSH, nem como PE local nem como PE remoto descoberto. */
    private readonly isHostDenied?: (hostId: string) => boolean,
  ) {}
  async start(
    hostId: string,
    vsiId: string,
    operator: Pick<AuthUser, 'id' | 'username' | 'role'>,
    approvalId?: string,
  ): Promise<Result> {
    if (!['ADMIN', 'OPERATOR'].includes(operator.role))
      throw new VsiDiagnosticError('Execução exige ADMIN ou OPERATOR', 403);
    // Excluido (ex.: F1A): recusa ANTES de consumir a aprovacao one-shot e de qualquer SSH.
    if (this.isHostDenied?.(hostId)) throw new VsiDiagnosticError('Equipamento excluído do diagnóstico VSI', 403);
    this.beforeStart(hostId, vsiId, approvalId);
    if (this.closing) throw new VsiDiagnosticError('Serviço encerrando', 503);
    const key = JSON.stringify([hostId, vsiId]);
    if (this.reserved.has(key))
      throw new VsiDiagnosticError('Esta VSI já está em diagnóstico', 409);
    if (this.reserved.size >= limits.queue + 1)
      throw new VsiDiagnosticError('Fila de diagnóstico cheia', 429);
    this.reserved.add(key);
    try {
      const preflight = AbortSignal.timeout(8000);
      const host = await abortable(preflight, this.hosts.getHost(hostId));
      if (!host) throw new VsiDiagnosticError('Host inexistente', 404);
      const vsi = (await abortable(preflight, this.mpls.listVsis(hostId))).find(
        (v) => v.id === vsiId && v.hostId === hostId,
      );
      if (!vsi) throw new VsiDiagnosticError('VSI inexistente neste host', 404);
      if (this.closing) throw new VsiDiagnosticError('Serviço encerrando', 503);
      const endpoint: Endpoint = {
        hostId,
        name: host.name,
        vsiId,
        vsiName: vsi.name,
        loopback: null,
        association: 'LOCAL',
      };
      const result: Result = {
        diagnosticId: randomUUID(),
        hostId,
        vsiId,
        vsiName: vsi.name,
        operator: { id: operator.id, username: operator.username, role: operator.role },
        state: 'QUEUED',
        stage: 'Aguardando execução',
        progress: [{ stage: 'Aguardando execução', at: new Date().toISOString() }],
        startedAt: new Date().toISOString(),
        completedAt: null,
        overallStatus: 'INSUFFICIENT_DATA',
        summary: 'Diagnóstico solicitado; nenhuma conclusão disponível.',
        local: endpoint,
        remotes: [],
        checks: [],
        evidence: [],
        probes: [],
        warnings: [],
        nextTests: [],
      };
      for (const [id, old] of this.jobs) {
        if (this.jobs.size < limits.retainedJobs) break;
        if (old.result.completedAt) this.jobs.delete(id);
      }
      if (this.jobs.size >= limits.retainedJobs)
        throw new VsiDiagnosticError('Limite de resultados retidos atingido', 429);
      const controller = new AbortController();
      const job: Job = {
        wireCommands: 0,
        access: new Map(),
        result,
        controller,
        host,
        vsi,
        timer: setTimeout(() => {
          controller.abort('TOTAL_TIMEOUT');
          if (result.state === 'QUEUED') this.complete(job, 'TIMED_OUT');
        }, limits.totalMs),
      };
      this.jobs.set(result.diagnosticId, job);
      this.queue.push(job);
      this.drain();
      return structuredClone(result);
    } catch (error) {
      this.reserved.delete(key);
      if (error instanceof VsiDiagnosticError) throw error;
      throw new VsiDiagnosticError(
        'Não foi possível ler o contexto persistido da VSI no prazo permitido',
        503,
      );
    }
  }
  get(id: string, hostId: string, vsiId: string): Result {
    const job = this.jobs.get(id);
    if (!job || job.result.hostId !== hostId || job.result.vsiId !== vsiId)
      throw new VsiDiagnosticError('Diagnóstico não encontrado', 404);
    return structuredClone(job.result);
  }
  cancel(
    id: string,
    hostId: string,
    vsiId: string,
    operator: Pick<AuthUser, 'id' | 'role'>,
  ): Result {
    const result = this.get(id, hostId, vsiId);
    const job = this.jobs.get(id)!;
    if (
      operator.role === 'VIEWER' ||
      (operator.role !== 'ADMIN' && operator.id !== result.operator.id)
    )
      throw new VsiDiagnosticError('Cancelamento não autorizado', 403);
    if (!job.result.completedAt) {
      job.controller.abort('OPERATOR_CANCELLED');
      if (job.result.state === 'QUEUED') this.complete(job, 'CANCELLED');
    }
    return this.get(id, hostId, vsiId);
  }
  private complete(job: Job, state: Result['state'] = 'COMPLETED') {
    const queued = this.queue.indexOf(job);
    if (queued >= 0) this.queue.splice(queued, 1);
    const r = job.result;
    r.state = state;
    this.stage(
      job,
      state === 'CANCELLED'
        ? 'Cancelado'
        : state === 'TIMED_OUT'
          ? 'Tempo limite atingido'
          : 'Concluído',
    );
    r.completedAt = new Date().toISOString();
    r.executionContext = this.executionContext(job);
    clearTimeout(job.timer);
    this.reserved.delete(JSON.stringify([r.hostId, r.vsiId]));
    if (state !== 'COMPLETED') {
      r.overallStatus = 'INSUFFICIENT_DATA';
      r.summary = 'Investigação interrompida; consultar evidências parciais.';
      return;
    }
    const failed = r.checks.filter((c) => c.status === 'FAILED');
    const missing = r.checks.some((c) => c.required && c.status === 'INSUFFICIENT_DATA');
    const warning = r.checks.some((c) => c.status === 'WARNING');
    r.overallStatus = failed.length
      ? 'FAILED'
      : missing
        ? 'INSUFFICIENT_DATA'
        : warning
          ? 'WARNING'
          : 'OK';
    if (failed.some((c) => c.category === 'AC' || c.category === 'INTERFACE')) {
      r.summary =
        'Há falha observada em interface/AC. O acesso é uma localização provável; consulte equipamento e interface nas evidências.';
      r.nextTests.push(
        'Verificar o circuito de acesso e a ponta do cliente na interface indicada, sem alterar a configuração.',
      );
    } else if (
      failed.some((c) => c.category === 'PW') &&
      failed.some((c) => c.category === 'LOOPBACK_REACHABILITY')
    ) {
      r.summary =
        'PW indisponível e teste IP entre loopbacks sem resposta. Há hipótese de falha de transporte; isso não confirma causa física ou caminho MPLS.';
      r.nextTests.push(
        'Correlacionar IGP/LDP/LSP e enlaces da topologia entre os PEs. Saltos ausentes não comprovam rompimento físico.',
      );
    } else if (
      failed.some((c) => c.category === 'PW') &&
      r.probes.some((p) => p.lossPercent === 0)
    ) {
      r.summary =
        'Conectividade IP entre loopbacks observada, com PW indisponível. Investigar L2VPN/MPLS; ping IP não valida o pseudowire.';
      r.nextTests.push(
        'Verificar peers, labels, parâmetros de sinalização e túneis do PW indicado.',
      );
    } else
      r.summary = failed.length
        ? 'Falhas observadas; consultar checks e evidências para localizar o componente.'
        : missing
          ? discoverySummary(r.discovery) ??
            'Dados insuficientes para concluir o serviço. Evidências persistidas e consultas concluídas estão discriminadas.'
          : warning
            ? 'Há anomalias ou divergências; consultar evidências e limitações.'
            : 'Os testes obrigatórios concluídos não indicaram falha no serviço investigado.';
  }
  /**
   * CONFIRMED_FOR_EXECUTED_COMMANDS somente se todo comando enviado ao PE voltou
   * completo, a coleta obrigatória concluiu com capturas válidas e o ping foi
   * reconhecido. O nível AAA nunca é consultado: permanece NOT_VERIFIED.
   */
  private executionContext(job: Job): ExecutionContext {
    const r = job.result;
    return {
      endpoints: [r.local, ...r.remotes].map((endpoint) => {
        const access = job.access.get(endpoint.hostId);
        const executed = access?.sent.length ?? 0;
        const accepted = access?.sent.filter((c) => access.accepted.has(c)).length ?? 0;
        return {
          hostId: endpoint.hostId,
          name: endpoint.name,
          sshUsername: executed ? access!.username : null,
          commandAuthorization: !executed
            ? 'NOT_EXECUTED'
            : access!.collected && access!.probed && accepted === executed
              ? 'CONFIRMED_FOR_EXECUTED_COMMANDS'
              : 'NOT_CONFIRMED',
          executedCommands: executed,
          acceptedCommands: accepted,
          devicePrivilegeLevel: 'NOT_VERIFIED',
        };
      }),
    };
  }
  private hostAccess(job: Job, host: HostRecord): HostAccess {
    let access = job.access.get(host.id);
    if (!access) {
      access = {
        username: host.ssh?.username ?? null,
        sent: [],
        accepted: new Set(),
        collected: false,
        probed: false,
      };
      job.access.set(host.id, access);
    }
    return access;
  }
  private drain() {
    if (this.running || this.closing) return;
    const job = this.queue.shift();
    if (!job) return;
    if (job.controller.signal.aborted) {
      this.drain();
      return;
    }
    this.running = this.execute(job).finally(() => {
      this.running = null;
      this.drain();
    });
  }
  private check(
    r: Result,
    hostId: string,
    category: Category,
    label: string,
    status: Status,
    message: string,
    evidence: string[] = [],
    required = true,
    durationMs = 0,
  ) {
    r.checks.push({
      id: randomUUID(),
      category,
      label,
      status,
      hostId,
      message,
      evidence,
      durationMs,
      required,
      certainty:
        status === 'FAILED' || status === 'OK'
          ? 'CONFIRMED'
          : status === 'WARNING'
            ? 'PROBABLE'
            : 'INCONCLUSIVE',
    });
  }
  private stage(job: Job, value: string) {
    job.result.stage = value;
    job.result.progress ??= [];
    job.result.progress.push({ stage: value, at: new Date().toISOString() });
  }
  private safeCode(error: unknown): string {
    const code = error instanceof Error ? error.message : '';
    return /^(?:SSH_[A-Z_]+|VALIDATED_COMMAND_PROFILE_REQUIRED|INVALID_CONTEXT_PROFILE|INVENTORY_CHANGED|PROFILE_EXPIRED|NOT_HOMOLOGATED|DIAGNOSTIC_ABORTED|AC_NOT_PROVEN)$/.test(
      code,
    )
      ? code
      : 'COMMAND_NOT_COMPLETED';
  }
  private addEvidence(
    job: Job,
    host: HostRecord,
    item: CompleteCliObservation & { durationMs?: number; sha256?: string },
  ) {
    if (job.result.completedAt || job.controller.signal.aborted) return;
    if (
      job.result.evidence
        .filter((e) => e.source === 'LIVE_SSH')
        .reduce((n, e) => n + Buffer.byteLength(e.output), 0) +
        Buffer.byteLength(item.stdout) >
      limits.totalOutputBytes
    )
      throw new Error('SSH_DIAGNOSTIC_OUTPUT_LIMIT');
    job.result.evidence.push({
      id: randomUUID(),
      diagnosticId: job.result.diagnosticId,
      hostId: host.id,
      source: 'LIVE_SSH',
      observedAt: item.complete ? item.completedAt : null,
      collectedAt: new Date().toISOString(),
      command: item.command,
      output: item.stdout,
      complete: item.complete,
      sha256: item.sha256 ?? createHash('sha256').update(item.stdout).digest('hex'),
      ...(item.durationMs === undefined ? {} : { durationMs: item.durationMs }),
    });
    if (item.complete) this.hostAccess(job, host).accepted.add(item.command);
  }
  private auditCommand(job: Job, host: HostRecord, command: string) {
    job.controller.signal.throwIfAborted();
    if (job.wireCommands >= 14) throw new Error('SSH_DIAGNOSTIC_COMMAND_BUDGET');
    this.audit({
      diagnosticId: job.result.diagnosticId,
      operatorId: job.result.operator.id,
      hostId: host.id,
      command,
    });
    job.wireCommands++;
    this.hostAccess(job, host).sent.push(command);
  }
  private async collectFresh(job: Job, host: HostRecord, vsi: MplsVsi | { name: string }, endpoint: Endpoint) {
    const r = job.result;
    const persistedVsi = 'lastSeenAt' in vsi ? vsi : null;
    if (persistedVsi)
    r.evidence.push({
      id: randomUUID(),
      diagnosticId: r.diagnosticId,
      hostId: host.id,
      source: 'PERSISTED_SNMP',
      observedAt: persistedVsi!.lastSeenAt,
      collectedAt: new Date().toISOString(),
      command: null,
      output: JSON.stringify({
        name: vsi.name,
        rd: persistedVsi!.rd,
        status: persistedVsi!.status,
        acs: persistedVsi!.acs,
        pws: persistedVsi!.pws,
      }),
    });
    this.stage(
      job,
      `Validando e coletando ${endpoint.association === 'LOCAL' ? 'PE local' : 'PE remoto'}: ${host.name}`,
    );
    const observations = new Map<string, CompleteCliObservation>();
    let platform: PingTarget['platform'] | null = null;
    try {
      const collected = await abortable(
        job.controller.signal,
        this.ssh.collectEndpoint(
          host,
          vsi.name,
          job.controller.signal,
          (command) => this.auditCommand(job, host, command),
          (observation) => {
            this.addEvidence(job, host, observation);
            observations.set(observation.command, observation);
            this.stage(job, `${host.name}: ${observation.command}`);
          },
        ),
      );
      platform = collected.platform;
    } catch (error) {
      this.check(
        r,
        host.id,
        'VSI',
        'Coleta atual',
        'INSUFFICIENT_DATA',
        `Coleta não concluída (${this.safeCode(error)}); resultados parciais preservados.`,
      );
      if (
        this.safeCode(error) === 'INVENTORY_CHANGED' ||
        this.safeCode(error) === 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH' ||
        this.safeCode(error) === 'SSH_DIAGNOSTIC_CONTEXT_MISMATCH'
      )
        throw error;
    }
    job.controller.signal.throwIfAborted();
    const prompt = `<${host.name}>`,
      ldp = observations.get('display mpls ldp'),
      brief = observations.get('display ip interface brief'),
      v = observations.get(vsiCommand({ kind: 'VSI', argument: vsi.name }));
    if (
      [...observations.values()].some(
        (c) =>
          !isCompleteObservation(c, prompt) ||
          Date.parse(c.completedAt) < Date.parse(r.startedAt) ||
          Date.parse(c.completedAt) > Date.now(),
      )
    ) {
      this.check(
        r,
        host.id,
        'VSI',
        'Evidência da execução',
        'INSUFFICIENT_DATA',
        'Saída incompleta ou timestamp fora desta execução; probes bloqueados.',
      );
      return { captures: null, platform: null, facts: null };
    }
    const loopback = ldp && brief ? observeMplsLoopback(ldp, brief, prompt) : null;
    if (loopback?.status === 'CONFIRMED_LOOPBACK')
      endpoint.loopback = {
        address: loopback.address,
        interfaceName: loopback.interfaceName,
        routingContext: 'GLOBAL',
        evidence: r.evidence
          .filter(
            (e) =>
              e.hostId === host.id &&
              ['display mpls ldp', 'display ip interface brief'].includes(e.command ?? ''),
          )
          .map((e) => e.id),
      };
    this.check(
      r,
      host.id,
      'UNDERLAY',
      'LoopBack atual',
      endpoint.loopback ? 'OK' : 'INSUFFICIENT_DATA',
      endpoint.loopback
        ? `CONFIRMED_LOOPBACK ${endpoint.loopback.interfaceName} ${endpoint.loopback.address}; GLOBAL.`
        : 'LoopBack não comprovada nesta execução; management IP não é substituto.',
    );
    const facts = v ? observeVsi(v, vsi.name, prompt) : null;
    if (facts) endpoint.observedVsi = facts;
    this.check(
      r,
      host.id,
      'VSI',
      'VSI atual',
      facts?.status === 'UP' ? 'OK' : facts?.status === 'DOWN' ? 'FAILED' : 'INSUFFICIENT_DATA',
      `VSI ${vsi.name}: ${facts?.status ?? 'não confirmada'}.`,
    );
    if (facts && persistedVsi && facts.status !== persistedVsi.status)
      this.check(
        r,
        host.id,
        'VSI',
        'Divergência CLI/SNMP',
        'WARNING',
        'Estado CLI atual difere do índice persistido; horários preservados.',
        r.evidence
          .filter(
            (e) =>
              e.hostId === host.id && (e.source === 'PERSISTED_SNMP' || e.command === v?.command),
          )
          .map((e) => e.id),
        false,
      );
    for (const peer of facts?.peers ?? [])
      this.check(
        r,
        host.id,
        'PW',
        `PW ${peer.address}`,
        peer.state === 'UP' ? 'OK' : peer.state === 'DOWN' ? 'FAILED' : 'INSUFFICIENT_DATA',
        `Peer observado ${peer.address}; PW ${peer.state ?? 'não confirmado'}; VC-ID CLI ${peer.vcId ?? 'desconhecido'}; labels ${peer.inboundLabel ?? '?'} / ${peer.outboundLabel ?? '?'}. Índice persistido não é VC-ID.`,
      );
    const acName = facts?.attachments.length === 1 ? facts.attachments[0]!.interfaceName : null;
    const ac = acName
      ? observations.get(vsiCommand({ kind: 'INTERFACE', argument: acName }))
      : undefined;
    const state =
      ac && isCompleteObservation(ac, prompt) ? parseInterface(ac.stdout, acName!) : null;
    this.check(
      r,
      host.id,
      'AC',
      `AC ${acName ?? 'não comprovada'}`,
      state
        ? state.physical === 'UP' && state.logical === 'UP'
          ? 'OK'
          : 'FAILED'
        : 'INSUFFICIENT_DATA',
      state
        ? `${acName}: físico ${state.physical}, lógico ${state.logical}; vínculo proveniente da VSI atual.`
        : 'AC não confirmada por CLI nesta execução. VLAN isolada não cria vínculo.',
    );
    const captures =
      ldp &&
      brief &&
      v &&
      ac &&
      state &&
      facts?.status &&
      facts.attachments.length === 1 &&
      ['UP', 'DOWN'].includes(facts.attachments[0]!.state ?? '') &&
      facts.peers.length === 1 &&
      facts.peers[0]!.state
        ? { ldp, brief, vsi: v, ac }
        : null;
    if (captures && platform) this.hostAccess(job, host).collected = true;
    return { captures, platform, facts };
  }
  private async execute(job: Job) {
    const r = job.result;
    r.state = 'RUNNING';
    try {
      this.stage(job, 'Preparando diagnóstico e validando os PEs');
      const hosts = await abortable(job.controller.signal, this.hosts.listHosts());
      // DESCOBERTA PROGRESSIVA: inventario incompleto e LIMITACAO DE EVIDENCIA, nao impedimento. Persistido -> PE local (SSH) ->
      // candidato remoto a partir de evidencia REAL -> PE remoto (so se autorizado) -> correlacao. Nunca presume um PE remoto.
      const discovery: VsiDiagnosticDiscovery = (r.discovery = {
        outcome: 'PENDING',
        persistedIndex: 'ABSENT',
        persistedPeers: [],
        livePeers: [],
        selectedHostId: null,
      });
      const byAddress = (address: string) => hosts.filter((h) => h.ip === address || h.managementIp === address);
      discovery.persistedPeers = job.vsi.pws.map((p) => ({
        address: p.remoteIp,
        hostId: p.remoteHostId ?? (byAddress(p.remoteIp).length === 1 ? byAddress(p.remoteIp)[0]!.id : null),
      }));
      const stopHere = (host: HostRecord, category: 'PW' | 'VSI', title: string, outcome: VsiDiagnosticDiscovery['outcome'], message: string) => {
        discovery.outcome = outcome;
        this.check(r, host.id, category, title, 'INSUFFICIENT_DATA', message);
        this.complete(job);
      };
      if (this.isHostDenied?.(job.host.id)) {
        stopHere(job.host, 'VSI', 'PE local', 'LOCAL_EXCLUDED', 'PE local na lista de exclusão do diagnóstico (ex.: roteador do AUTO). Nenhum SSH foi iniciado.');
        return;
      }
      const indexed = job.vsi.pws.length === 1 ? job.vsi.pws[0]! : null;
      const indexedHosts = indexed
        ? indexed.remoteHostId
          ? hosts.filter((h) => h.id === indexed.remoteHostId)
          : byAddress(indexed.remoteIp)
        : [];
      const peerHosts = indexed ? byAddress(indexed.remoteIp) : [];
      const uniqueIndex =
        indexed !== null &&
        indexedHosts.length === 1 &&
        indexedHosts[0]!.id !== job.host.id &&
        peerHosts.length === 1 &&
        peerHosts[0]!.id === indexedHosts[0]!.id;
      discovery.persistedIndex = uniqueIndex
        ? 'UNIQUE_RESOLVED'
        : job.vsi.pws.length === 0
          ? 'ABSENT'
          : job.vsi.pws.length > 1
            ? 'AMBIGUOUS'
            : 'UNRESOLVED';
      let indexedRemote: HostRecord | null = null;
      let indexedRemoteVsi: MplsVsi | null = null;
      if (uniqueIndex) {
        // Caminho INDEXADO (inalterado): re-le servico e capacidade e valida os DOIS PEs antes de qualquer CLI.
        indexedRemote = indexedHosts[0]!;
        if (this.isHostDenied?.(indexedRemote.id)) {
          stopHere(indexedRemote, 'PW', 'PE remoto', 'REMOTE_EXCLUDED', 'PE remoto indexado está na lista de exclusão do diagnóstico. Nenhum SSH foi iniciado.');
          return;
        }
        const localOverview = await abortable(job.controller.signal, this.mpls.getHostOverview(job.host.id));
        const remoteOverview = await abortable(job.controller.signal, this.mpls.getHostOverview(indexedRemote.id));
        const localVsis = localOverview.vsis.filter(
          (v) => v.id === job.vsi.id && v.hostId === job.host.id && v.name === job.vsi.name,
        );
        const remoteVsis = remoteOverview.vsis.filter((v) => v.hostId === indexedRemote!.id && v.name === job.vsi.name);
        if (localVsis.length !== 1 || remoteVsis.length !== 1)
          throw new VsiInventoryError('PERSISTED_VSI_IDENTITY_MISMATCH');
        const currentLocal = localVsis[0]!;
        indexedRemoteVsi = remoteVsis[0]!;
        if (
          currentLocal.pws.length !== job.vsi.pws.length ||
          currentLocal.pws.some(
            (pw, i) => pw.remoteIp !== job.vsi.pws[i]?.remoteIp || pw.remoteHostId !== job.vsi.pws[i]?.remoteHostId,
          )
        )
          throw new VsiInventoryError('INVENTORY_CHANGED');
        for (const [host, peer, vsi, overview, side] of [
          [job.host, indexedRemote, currentLocal, localOverview, 'LOCAL'],
          [indexedRemote, job.host, indexedRemoteVsi, remoteOverview, 'REMOTE'],
        ] as const) {
          const limitation = precheckVsiInventory({ host, peer, vsi, overview, expectedName: job.vsi.name, now: Date.now() });
          if (limitation) {
            r.warnings.push(
              `${side}_PW_SNMP_UNAVAILABLE: PW SNMP indisponível no PE ${host.name}; validação será realizada pelo diagnóstico SSH.`,
            );
            r.evidence.push({
              id: randomUUID(),
              diagnosticId: r.diagnosticId,
              hostId: host.id,
              source: 'PERSISTED_SNMP',
              observedAt: limitation.observedAt,
              collectedAt: new Date().toISOString(),
              command: null,
              output: JSON.stringify({ ...limitation, vsiName: vsi.name, pws: vsi.pws }),
            });
          }
        }
        job.vsi = currentLocal;
        await abortable(job.controller.signal, this.ssh.validate(job.host, job.controller.signal));
        await abortable(job.controller.signal, this.ssh.validate(indexedRemote, job.controller.signal));
      } else {
        r.warnings.push(
          `PW_INDEX_${discovery.persistedIndex}: o inventário não tem um único PW indexado e resolvido para esta VSI. Isso é uma limitação de evidência, não um impedimento: o PE remoto será descoberto a partir da coleta real do PE local.`,
        );
        await abortable(job.controller.signal, this.ssh.validate(job.host, job.controller.signal));
      }
      const local = await this.collectFresh(job, job.host, job.vsi, r.local);
      const addresses = [...new Set((local.facts?.peers ?? []).map((p) => p.address))];
      discovery.livePeers = addresses.map((address) => {
        const found = byAddress(address);
        return { address, hostId: found.length === 1 ? found[0]!.id : null, hostName: found.length === 1 ? found[0]!.name : null };
      });
      const candidates = addresses.length ? addresses : job.vsi.pws.map((p) => p.remoteIp);
      if (candidates.length !== 1) {
        const listed = candidates.length ? ` Peers considerados: ${candidates.join(', ')}.` : '';
        stopHere(
          job.host,
          'PW',
          'PE remoto',
          candidates.length === 0 ? 'NO_PEER_OBSERVED' : 'MULTIPLE_PEERS',
          (candidates.length === 0
            ? 'Nenhum peer PW foi observado ao vivo nem consta no inventário: não há PE remoto a investigar. '
            : 'Há mais de um peer PW comprovável: o NetVision não escolhe um PE remoto automaticamente. ') +
            `As evidências do PE local foram preservadas; nenhum probe foi executado.${listed}`,
        );
        return;
      }
      const peer = candidates[0]!;
      const persisted = job.vsi.pws.filter((p) => p.remoteIp === peer);
      // O IP do peer observado ao vivo DEVE mapear a exatamente um equipamento; um remoteHostId persistido so confirma, nunca desempata.
      const matches = byAddress(peer);
      const persistedHostId = persisted.length === 1 ? persisted[0]!.remoteHostId : null;
      if (
        matches.length !== 1 ||
        matches[0]!.id === job.host.id ||
        (persistedHostId && persistedHostId !== matches[0]!.id) ||
        (indexedRemote && matches[0]!.id !== indexedRemote.id)
      ) {
        stopHere(
          job.host,
          'PW',
          'PE remoto',
          'REMOTE_NOT_IN_INVENTORY',
          `Peer ${peer} observado, mas sem associação única a um equipamento do inventário (IP/gerência). O PE remoto não será presumido; as evidências do PE local foram preservadas.`,
        );
        return;
      }
      const remote = matches[0]!;
      discovery.selectedHostId = remote.id;
      if (this.isHostDenied?.(remote.id)) {
        stopHere(remote, 'PW', 'PE remoto', 'REMOTE_EXCLUDED', `PE remoto ${remote.name} está na lista de exclusão do diagnóstico (ex.: roteador do AUTO). Nenhum SSH foi enviado a ele.`);
        return;
      }
      if (!indexedRemote) {
        // Descoberto ao vivo: so e consultado se tiver autorizacao de diagnostico (perfil) — a mesma exigida no caminho indexado.
        try {
          await abortable(job.controller.signal, this.ssh.validate(remote, job.controller.signal));
        } catch (error) {
          const code = this.safeCode(error);
          if (code === 'INVENTORY_CHANGED' || code === 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH' || job.controller.signal.aborted) throw error;
          stopHere(remote, 'PW', 'PE remoto', 'REMOTE_NOT_AUTHORIZED', `PE remoto ${remote.name} descoberto (peer ${peer}), mas sem autorização/perfil de diagnóstico (${code}). Nenhum SSH foi enviado a ele; evidências do PE local preservadas.`);
          return;
        }
        r.warnings.push(`REMOTE_DISCOVERED_LIVE: PE remoto ${remote.name} (peer ${peer}) descoberto pela coleta real do PE local, sem PW indexado no inventário.`);
      }
      discovery.outcome = indexedRemote ? 'INDEXED_REMOTE_CONFIRMED' : 'LIVE_REMOTE_DISCOVERED';
      let remoteVsi: MplsVsi | null = indexedRemoteVsi;
      if (!remoteVsi) {
        const remoteOverview = await abortable(job.controller.signal, this.mpls.getHostOverview(remote.id));
        const sameName = remoteOverview.vsis.filter((v) => v.hostId === remote.id && v.name === job.vsi.name);
        if (sameName.length > 1) {
          stopHere(remote, 'VSI', 'VSI remota', 'REMOTE_VSI_NOT_CONFIRMED', 'Mais de uma VSI de mesmo nome no PE remoto: identidade ambígua; nenhum SSH foi enviado ao PE remoto.');
          return;
        }
        remoteVsi = sameName[0] ?? null;
        if (!remoteVsi)
          r.warnings.push(
            `REMOTE_VSI_NOT_INVENTORIED: a VSI ${job.vsi.name} não consta no inventário do PE remoto ${remote.name}; a identidade será comprovada somente pela coleta real (reciprocidade de peer e labels).`,
          );
      }
      if (remoteVsi) {
        const selection = selectRemoteCandidate(
          [remoteVsi].map((v) => ({ hostId: v.hostId, name: v.name, rd: v.rd, signalingType: v.signalingType, pws: v.pws })),
          remote.id,
          {
            name: job.vsi.name,
            rd: local.facts?.rd ?? job.vsi.rd,
            signaling: local.facts?.signaling ?? job.vsi.signalingType,
            address: r.local.loopback?.address ?? '',
          },
        );
        if (!selection.candidate || remoteVsi.name !== selection.candidate.name || remoteVsi.rd !== selection.candidate.rd) {
          stopHere(remote, 'VSI', 'VSI remota', 'REMOTE_VSI_NOT_CONFIRMED', 'Candidato remoto por RD/sinalização ausente ou ambíguo.');
          return;
        }
      }
      const endpoint: Endpoint = {
        hostId: remote.id,
        name: remote.name,
        vsiId: remoteVsi?.id ?? '',
        vsiName: job.vsi.name,
        loopback: null,
        association: persisted[0]?.remoteHostId ? 'PERSISTED_REMOTE_ID' : 'EXACT_INVENTORY_IP',
      };
      r.remotes.push(endpoint);
      const other = await this.collectFresh(job, remote, remoteVsi ?? { name: job.vsi.name }, endpoint);
      if (
        !local.captures ||
        !other.captures ||
        !local.platform ||
        !other.platform ||
        !r.local.loopback ||
        !endpoint.loopback ||
        endpoint.loopback.address !== peer
      ) {
        this.check(
          r,
          remote.id,
          'UNDERLAY',
          'Gates de probes',
          'INSUFFICIENT_DATA',
          'Coleta atual incompleta ou peer/LoopBack divergentes. Nenhum probe liberado.',
        );
        this.complete(job);
        return;
      }
      const reciprocal = correlateReciprocalVsi(
        {
          evidence: local.captures.vsi,
          name: job.vsi.name,
          prompt: `<${job.host.name}>`,
          loopback: observeMplsLoopback(
            local.captures.ldp,
            local.captures.brief,
            `<${job.host.name}>`,
          ),
        },
        {
          evidence: other.captures.vsi,
          name: job.vsi.name,
          prompt: `<${remote.name}>`,
          loopback: observeMplsLoopback(
            other.captures.ldp,
            other.captures.brief,
            `<${remote.name}>`,
          ),
        },
      );
      const matching =
        reciprocal.status === 'CONFIRMED_RECIPROCAL_VSI' &&
        reciprocal.labelComparisons.every((c) => c.classification === 'MATCH');
      this.check(
        r,
        remote.id,
        'PW',
        'Reciprocidade e labels',
        matching ? 'OK' : 'INSUFFICIENT_DATA',
        matching
          ? 'Peers recíprocos e labels cruzados MATCH na execução atual.'
          : 'Peer/labels não comprovados; probes bloqueados.',
      );
      if (!matching) {
        this.complete(job);
        return;
      }
      const targets = {
        LOCAL: {
          hostId: job.host.id,
          name: job.host.name,
          source: r.local.loopback.address,
          destination: endpoint.loopback.address,
          platform: local.platform,
        },
        REMOTE: {
          hostId: remote.id,
          name: remote.name,
          source: endpoint.loopback.address,
          destination: r.local.loopback.address,
          platform: other.platform,
        },
      };
      const pings = {} as Record<
        'LOCAL' | 'REMOTE',
        CompleteCliObservation & { durationMs: number; errorCode?: string }
      >;
      for (const direction of ['LOCAL', 'REMOTE'] as const) {
        job.controller.signal.throwIfAborted();
        this.stage(
          job,
          `Testando conectividade ${direction === 'LOCAL' ? job.host.name : remote.name}`,
        );
        const target = targets[direction],
          host = direction === 'LOCAL' ? job.host : remote,
          operation = {
            kind: 'PING' as const,
            source: target.source,
            destination: target.destination,
          };
        const command = vsiCommand(operation),
          start = Date.now();
        let stdout = '',
          errorCode: string | undefined;
        try {
          stdout = await abortable(
            job.controller.signal,
            this.ssh.run(host, operation, job.controller.signal, (c) =>
              this.auditCommand(job, host, c),
            ),
          );
        } catch (error) {
          errorCode = this.safeCode(error);
          if (errorCode === 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH' || errorCode === 'INVENTORY_CHANGED')
            throw error;
        }
        job.controller.signal.throwIfAborted();
        const observation = {
          command,
          stdout,
          complete: !errorCode,
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - start,
          ...(errorCode ? { errorCode } : {}),
        };
        this.addEvidence(job, host, observation);
        if (errorCode) r.evidence.at(-1)!.errorCode = errorCode;
        pings[direction] = observation;
        const parsed = errorCode ? null : observeHuaweiPing(observation, direction, target);
        if (parsed) this.hostAccess(job, host).probed = true;
        if (!parsed)
          this.check(
            r,
            host.id,
            'LOOPBACK_REACHABILITY',
            'Ping atual',
            'INSUFFICIENT_DATA',
            `PROBE_FAILED: ${errorCode ?? 'saída não reconhecida'}.`,
            [],
            true,
          );
      }
      this.stage(job, 'Correlacionando evidências');
      job.controller.signal.throwIfAborted();
      const correlation = correlateVsiEvidence({
        startedAt: r.startedAt,
        collectedAt: new Date().toISOString(),
        vsiName: job.vsi.name,
        targets,
        pings,
        endpoints: { LOCAL: local.captures, REMOTE: other.captures },
      });
      r.underlayClassification = correlation.classification;
      r.probes = correlation.probes.map((probe, i) => ({
        ...probe,
        ...(correlation.observedPings[i]
          ? {
              transmitted: correlation.observedPings[i]!.transmitted,
              received: correlation.observedPings[i]!.received,
            }
          : {}),
        tracerouteNotExecutedReason: 'NOT_HOMOLOGATED',
      }));
      r.checks.push(
        ...correlation.checks.map((c) => ({
          ...c,
          id: randomUUID(),
          evidence: r.evidence
            .filter((e) => e.hostId === c.hostId && e.command?.startsWith('ping -a '))
            .map((e) => e.id),
        })),
      );
      r.warnings.push(
        ...correlation.warnings,
        'Traceroute real desabilitado: NOT_HOMOLOGATED.',
        'F1A, cliente final, porta física, CRC, LLDP e LSP detalhado não avaliados.',
      );
      this.complete(job);
      if (r.overallStatus === 'OK' && correlation.serviceConfirmed) {
        r.summary = correlation.summary;
        if (r.warnings.some((w) => w.startsWith('REMOTE_PW_SNMP_UNAVAILABLE:')))
          r.summary += ' O PE remoto não expõe evidência PW pela fonte SNMP utilizada.';
      }
    } catch (error) {
      if (job.controller.signal.aborted)
        this.complete(
          job,
          job.controller.signal.reason === 'OPERATOR_CANCELLED' ? 'CANCELLED' : 'TIMED_OUT',
        );
      else {
        this.check(
          r,
          job.host.id,
          'VSI',
          'Investigação parcial',
          'INSUFFICIENT_DATA',
          error instanceof VsiInventoryError
            ? `${error.message}: pré-checagem do inventário bloqueada antes do SSH.`
            : 'Etapa interrompida; evidências anteriores preservadas. Nenhum retry automático.',
        );
        this.complete(job);
      }
    }
  }
  async close() {
    this.closing = true;
    for (const job of this.jobs.values())
      if (!job.result.completedAt) {
        job.controller.abort('OPERATOR_CANCELLED');
        if (job.result.state === 'QUEUED') this.complete(job, 'CANCELLED');
      }
    await this.running;
  }
}
