import type {
  VsiDiagnosticCategory,
  VsiDiagnosticCheck,
  VsiDiagnosticEndpoint,
  VsiDiagnosticEndpointAccess,
  VsiDiagnosticEvidence,
  VsiDiagnosticProbe,
  VsiDiagnosticResult,
  VsiDiagnosticStatus,
} from '@gmj/shared';

/** Tom visual. Nao altera o status tecnico: apenas o representa. */
export type Tone = 'ok' | 'attention' | 'error' | 'neutral';

const TONE_BY_STATUS: Record<VsiDiagnosticStatus, Tone> = {
  OK: 'ok',
  WARNING: 'attention',
  FAILED: 'error',
  INSUFFICIENT_DATA: 'neutral',
};

export function toneOf(status: VsiDiagnosticStatus | undefined): Tone {
  return status ? TONE_BY_STATUS[status] : 'neutral';
}

/**
 * Combina tons de varios checks. Um erro domina; na ausencia dele uma limitacao
 * domina o OK (nunca reportar saudavel um conjunto com evidencia faltando).
 */
export function combineTones(tones: Tone[]): Tone {
  if (tones.length === 0) return 'neutral';
  if (tones.includes('error')) return 'error';
  if (tones.includes('attention')) return 'attention';
  if (tones.includes('neutral')) return 'neutral';
  return 'ok';
}

export interface HealthCard {
  id: string;
  title: string;
  tone: Tone;
  detail: string;
}

export function isRunning(result: Pick<VsiDiagnosticResult, 'state'>): boolean {
  return result.state === 'QUEUED' || result.state === 'RUNNING';
}

/** Status de cabecalho: RUNNING vem do estado do job, nunca do veredito. */
export function headlineStatus(result: VsiDiagnosticResult): VsiDiagnosticStatus | 'RUNNING' {
  return isRunning(result) ? 'RUNNING' : result.overallStatus;
}

function checksOf(
  result: VsiDiagnosticResult,
  category: VsiDiagnosticCategory,
  hostId?: string | null,
): VsiDiagnosticCheck[] {
  return result.checks.filter(
    (check) => check.category === category && (!hostId || check.hostId === hostId),
  );
}

function worstOf(checks: VsiDiagnosticCheck[]): Pick<HealthCard, 'tone' | 'detail'> {
  if (checks.length === 0) return { tone: 'neutral', detail: 'não executado' };
  const failing = checks.find((check) => check.status === 'FAILED');
  const attentive = checks.find((check) => check.status === 'WARNING');
  const unknown = checks.find((check) => check.status === 'INSUFFICIENT_DATA');
  return {
    tone: combineTones(checks.map((check) => toneOf(check.status))),
    detail: (failing ?? attentive ?? unknown)?.message ?? 'verificado nesta execução',
  };
}

/** Manchete de um probe: respostas primeiro; perda fica como detalhe secundario. */
export function probeHeadline(probe: VsiDiagnosticProbe): string {
  const transmitted = probe.transmitted ?? 0;
  const received = probe.received ?? 0;
  return transmitted > 0 && received >= transmitted
    ? `Alcançável · ${received}/${transmitted} respostas`
    : `${received}/${transmitted} respostas`;
}

/** Por sentido, nunca somando os dois sentidos num total unico. */
function reachabilityHeadline(probes: VsiDiagnosticProbe[]): string {
  if (probes.length === 0) return 'não executado';
  const headlines = [...new Set(probes.map(probeHeadline))];
  if (headlines.length === 1)
    return probes.length > 1 ? `${headlines[0]} em cada sentido` : headlines[0]!;
  return probes.map(probeHeadline).join(' · ');
}

export function buildHealthCards(result: VsiDiagnosticResult): HealthCard[] {
  const local = result.local;
  const remote = result.remotes[0] ?? null;
  const localId = local.hostId;
  const remoteId = remote?.hostId ?? null;

  const loopbackTone = (present: boolean): Tone => (present ? 'ok' : 'neutral');

  const vsiLocal = worstOf(checksOf(result, 'VSI', localId));
  const vsiRemote = remote ? worstOf(checksOf(result, 'VSI', remoteId)) : null;
  const pw = worstOf(checksOf(result, 'PW'));
  const acLocal = worstOf(checksOf(result, 'AC', localId));
  const acRemote = remote ? worstOf(checksOf(result, 'AC', remoteId)) : null;

  const probes = result.probes ?? [];
  const reachabilityTone = probes.length
    ? combineTones(probes.map((probe) => toneOf(probe.status)))
    : 'neutral';
  const reachabilityDetail = reachabilityHeadline(probes);

  const labelsCheck = result.checks.find((check) => /label/i.test(check.label));

  return [
    {
      id: 'loopback-local',
      title: 'Loopback local',
      tone: loopbackTone(Boolean(local.loopback)),
      detail: local.loopback?.address ?? 'não confirmado',
    },
    {
      id: 'loopback-remote',
      title: 'Loopback remoto',
      tone: loopbackTone(Boolean(remote?.loopback)),
      detail: remote?.loopback?.address ?? (remote ? 'não confirmado' : 'sem PE remoto'),
    },
    { id: 'vsi-local', title: 'VSI local', tone: vsiLocal.tone, detail: vsiLocal.detail },
    {
      id: 'vsi-remote',
      title: 'VSI remota',
      tone: vsiRemote?.tone ?? 'neutral',
      detail: vsiRemote?.detail ?? 'sem PE remoto',
    },
    { id: 'pw', title: 'PW', tone: pw.tone, detail: pw.detail },
    { id: 'ac-local', title: 'AC local', tone: acLocal.tone, detail: acLocal.detail },
    {
      id: 'ac-remote',
      title: 'AC remoto',
      tone: acRemote?.tone ?? 'neutral',
      detail: acRemote?.detail ?? 'sem PE remoto',
    },
    {
      id: 'reachability',
      title: 'Reachability',
      tone: reachabilityTone,
      detail: reachabilityDetail,
    },
    {
      id: 'labels',
      title: 'Labels match',
      tone: labelsCheck ? toneOf(labelsCheck.status) : 'neutral',
      // Resumo curto para o card; a mensagem completa segue na secao PW.
      detail: !labelsCheck
        ? 'não avaliado nesta execução'
        : labelsCheck.status === 'OK'
          ? 'Peers recíprocos · labels MATCH'
          : labelsCheck.status === 'FAILED'
            ? 'Peers/labels divergentes'
            : 'Peers/labels não comprovados',
    },
  ];
}

export interface CheckSection {
  id: string;
  title: string;
  tone: Tone;
  count: number;
  checks: VsiDiagnosticCheck[];
}

export function buildSections(result: VsiDiagnosticResult): CheckSection[] {
  const plan: Array<{ id: string; title: string; categories: VsiDiagnosticCategory[] }> = [
    { id: 'underlay', title: 'Underlay', categories: ['UNDERLAY', 'ROUTE', 'L3'] },
    { id: 'vsi', title: 'VSI', categories: ['VSI'] },
    { id: 'pw', title: 'PW', categories: ['PW', 'ETH_TRUNK'] },
    { id: 'ac', title: 'AC', categories: ['AC', 'INTERFACE'] },
    { id: 'reachability', title: 'Reachability', categories: ['LOOPBACK_REACHABILITY', 'ERRORS'] },
  ];
  return plan.map(({ id, title, categories }) => {
    const checks = result.checks.filter((check) => categories.includes(check.category));
    return {
      id,
      title,
      checks,
      count: checks.length,
      tone: combineTones(checks.map((check) => toneOf(check.status))),
    };
  });
}

export function sectionSummary(section: CheckSection): string {
  if (section.count === 0) return 'não avaliado';
  const failed = section.checks.filter((check) => check.status === 'FAILED').length;
  const warning = section.checks.filter((check) => check.status === 'WARNING').length;
  const unknown = section.checks.filter((check) => check.status === 'INSUFFICIENT_DATA').length;
  const ok = section.count - failed - warning - unknown;
  const parts = [`${section.count} ${section.count === 1 ? 'verificação' : 'verificações'}`];
  if (failed) parts.push(`${failed} falha${failed > 1 ? 's' : ''}`);
  if (warning) parts.push(`${warning} atenção`);
  if (unknown) parts.push(`${unknown} sem evidência`);
  if (ok) parts.push(`${ok} ok`);
  return parts.join(' · ');
}

export function durationLabel(result: VsiDiagnosticResult): string {
  if (!result.completedAt) return isRunning(result) ? 'em andamento' : 'não concluído';
  const ms = Date.parse(result.completedAt) - Date.parse(result.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return 'não disponível';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export function formatUtc(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

export function evidenceSummary(evidence: VsiDiagnosticEvidence): string {
  const firstLine = evidence.output.split('\n').find((line) => line.trim().length > 0) ?? '';
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
}

/** Campos do contrato de evidencia; qualquer campo extra nunca chega ao navegador. */
const EVIDENCE_FIELDS = [
  'id',
  'diagnosticId',
  'hostId',
  'source',
  'observedAt',
  'collectedAt',
  'command',
  'durationMs',
  'complete',
  'errorCode',
  'sha256',
  'output',
] as const;

export function evidenceJson(evidence: VsiDiagnosticEvidence): string {
  const picked: Record<string, unknown> = {};
  for (const field of EVIDENCE_FIELDS)
    if (evidence[field] !== undefined) picked[field] = evidence[field];
  return JSON.stringify(picked, null, 2);
}

/** Labels in/out do peer observado no proprio PE (cada PE com os seus). */
export function endpointLabels(endpoint: VsiDiagnosticEndpoint | null): string {
  const peer = endpoint?.observedVsi?.peers[0];
  if (!peer) return '—';
  return `${peer.inboundLabel ?? '—'} / ${peer.outboundLabel ?? '—'}`;
}

export interface DiscoveryView {
  headline: string;
  tone: Tone;
  summary: string;
  rows: Array<{ label: string; value: string }>;
}

const DISCOVERY_OUTCOME: Record<string, { headline: string; tone: Tone }> = {
  INDEXED_REMOTE_CONFIRMED: { headline: 'PE remoto confirmado pelo inventário e pela coleta', tone: 'ok' },
  LIVE_REMOTE_DISCOVERED: { headline: 'PE remoto descoberto pela coleta real do PE local', tone: 'ok' },
  NO_PEER_OBSERVED: { headline: 'Nenhum peer PW observado — conclusão limitada ao PE local', tone: 'attention' },
  MULTIPLE_PEERS: { headline: 'Mais de um peer PW — nenhum PE remoto foi escolhido automaticamente', tone: 'attention' },
  REMOTE_NOT_IN_INVENTORY: { headline: 'Peer observado sem equipamento único no inventário', tone: 'attention' },
  REMOTE_NOT_AUTHORIZED: { headline: 'PE remoto descoberto, sem autorização de diagnóstico', tone: 'attention' },
  REMOTE_EXCLUDED: { headline: 'PE remoto na lista de exclusão — não consultado', tone: 'attention' },
  REMOTE_VSI_NOT_CONFIRMED: { headline: 'Identidade da VSI remota não confirmada', tone: 'attention' },
  LOCAL_EXCLUDED: { headline: 'PE local na lista de exclusão — nenhum SSH iniciado', tone: 'attention' },
  PENDING: { headline: 'Descoberta em andamento', tone: 'neutral' },
};

const PERSISTED_INDEX: Record<string, string> = {
  UNIQUE_RESOLVED: 'um PW único, resolvido no inventário',
  ABSENT: 'nenhum PW indexado (limitação de evidência, não impedimento)',
  AMBIGUOUS: 'mais de um PW indexado (a evidência ao vivo decide)',
  UNRESOLVED: 'PW indexado sem equipamento único correspondente',
};

/** Etapa de descoberta progressiva do PE remoto; null quando o resultado e de um motor/versao sem o campo. */
export function buildDiscoveryView(result: VsiDiagnosticResult): DiscoveryView | null {
  const d = result.discovery;
  if (!d) return null;
  const outcome = DISCOVERY_OUTCOME[d.outcome] ?? { headline: d.outcome, tone: 'neutral' as Tone };
  const rows = [
    { label: 'Índice persistido de PW', value: PERSISTED_INDEX[d.persistedIndex] ?? d.persistedIndex },
    {
      label: 'Peers observados ao vivo',
      value:
        d.livePeers.length === 0
          ? 'nenhum'
          : d.livePeers
              .map((p) => (p.hostName ? `${p.address} → ${p.hostName}` : `${p.address} → sem equipamento único no inventário`))
              .join('; '),
    },
  ];
  if (d.persistedPeers.length > 0)
    rows.push({
      label: 'Peers no inventário',
      value: d.persistedPeers.map((p) => p.address).join('; '),
    });
  return { headline: outcome.headline, tone: outcome.tone, summary: outcome.headline, rows };
}

/** Rotulos transitorios enquanto o job roda; o valor de backend nao muda. */
export function remotePeerLabel(result: VsiDiagnosticResult): string {
  const remote = result.remotes[0];
  if (remote) return remote.name;
  return isRunning(result) ? 'PE remoto aguardando identificação' : 'PE remoto não identificado';
}

export function underlayLabel(result: VsiDiagnosticResult): string {
  return isRunning(result) ? 'em análise' : (result.underlayClassification ?? 'não classificado');
}

/**
 * Textos de backend reescritos so para o operador (contrato inalterado):
 * o estado interno continua NOT_HOMOLOGATED.
 */
const LIMITATION_WORDING: Record<string, string> = {
  'Traceroute real desabilitado: NOT_HOMOLOGATED.':
    'Traceroute: ainda não homologado para execução ativa.',
};

export function limitationText(warning: string): string {
  return LIMITATION_WORDING[warning] ?? warning;
}

/** Pendencias de homologacao do proprio NetVision nao sao recomendacao sobre a VSI. */
const DEVELOPMENT_PENDING = [/^Homologar o fluxo nativo completo pela API\/WEB/];

export function operationalNextTests(nextTests: string[]): string[] {
  return nextTests.filter((next) => !DEVELOPMENT_PENDING.some((pattern) => pattern.test(next)));
}

export interface ExecutionEndpointView {
  hostId: string;
  role: 'PE local' | 'PE remoto';
  name: string;
  sshUsername: string;
  authorization: string;
  /** Somente contagens reais do executionContext (enviados/aceitos por PE). */
  commands: string;
}

export interface ExecutionContextView {
  /** Resumo da secao fechada; nunca uma contagem global derivada da lista de evidencias. */
  summary: string;
  /** Por PE, a partir do executionContext; vazio sem executionContext. */
  endpoints: ExecutionEndpointView[];
  /** RBAC do NetVision: quem iniciou a execucao. */
  netvision: string;
  /** Conta de servico SSH usada nos equipamentos. */
  deviceAccess: string;
  /** Autorizacao observada dos comandos desta execucao, por PE. */
  commandAuthorization: string;
  /** Nivel AAA da conta: nunca consultado; apenas contexto. */
  privilegeLevel: string;
}

/** Motivo explicito (vindo do backend) pelo qual a autorizacao nao ficou confirmada; a UI nao infere nada. */
const NOT_CONFIRMED_REASON: Record<string, string> = {
  COLLECTION_INCOMPLETE: 'a coleta principal de VSI/PW/AC não foi concluída',
  PROBE_NOT_AUTHORIZED:
    'o ping foi RECUSADO pelo perfil de acesso antes de qualquer SSH (PROBE_NOT_AUTHORIZED: par solicitado fora do par aprovado); nenhum comando foi enviado para o ping',
  PROBE_NOT_RECOGNIZED: 'o ping foi enviado, mas a saída não foi reconhecida',
  PROBE_NOT_RUN: 'o ping não chegou a ser executado',
  COMMAND_NOT_ACCEPTED: 'algum comando enviado voltou sem evidência válida',
};

function authorizationOf(endpoint: VsiDiagnosticEndpointAccess): string {
  const counted = `${endpoint.acceptedCommands}/${endpoint.executedCommands}`;
  if (endpoint.commandAuthorization === 'CONFIRMED_FOR_EXECUTED_COMMANDS')
    return `${endpoint.name}: confirmada para os ${endpoint.executedCommands} comandos executados (${counted}).`;
  if (endpoint.commandAuthorization === 'NOT_EXECUTED')
    return `${endpoint.name}: nenhum comando executado nesta execução.`;
  const reason = endpoint.notConfirmedReason ? NOT_CONFIRMED_REASON[endpoint.notConfirmedReason] : undefined;
  if (reason) return `${endpoint.name}: não confirmada — ${reason} (${counted} comandos com evidência válida).`;
  return endpoint.acceptedCommands < endpoint.executedCommands
    ? `${endpoint.name}: não confirmada (${counted} comandos com evidência válida).`
    : `${endpoint.name}: não confirmada; nem todos os comandos necessários foram executados (${counted} com evidência válida).`;
}

/**
 * Fonte de verdade: `executionContext` do backend. A UI nao infere autorizacao
 * a partir de approvals, evidencias ou contagem de comandos.
 */
export function buildExecutionContext(result: VsiDiagnosticResult): ExecutionContextView {
  const netvision = `${result.operator.username} (${result.operator.role})`;
  const context = result.executionContext;
  if (!context)
    return {
      summary: netvision,
      endpoints: [],
      netvision,
      deviceAccess: 'não informado pelo servidor',
      commandAuthorization: 'não informada pelo servidor',
      privilegeLevel: 'Não verificado explicitamente.',
    };
  const endpoints = context.endpoints;
  const sessions = endpoints.filter((endpoint) => endpoint.executedCommands > 0);
  const usernames = [...new Set(sessions.map((endpoint) => endpoint.sshUsername).filter(Boolean))];
  const confirmed =
    endpoints.length > 0 &&
    endpoints.every(
      (endpoint) => endpoint.commandAuthorization === 'CONFIRMED_FOR_EXECUTED_COMMANDS',
    );
  const pes = endpoints.length === 2 ? 'nos dois PEs' : 'no PE';
  const executed = endpoints.filter((endpoint) => endpoint.commandAuthorization !== 'NOT_EXECUTED');
  const summary = `${netvision} · ${
    confirmed
      ? `comandos autorizados ${endpoints.length === 1 ? 'no PE' : `nos ${endpoints.length} PEs`}`
      : executed.length === 0
        ? 'nenhum comando executado'
        : 'autorização não confirmada em todos os PEs'
  }`;
  return {
    summary,
    endpoints: endpoints.map((endpoint) => ({
      hostId: endpoint.hostId,
      role: endpoint.hostId === result.local.hostId ? 'PE local' : 'PE remoto',
      name: endpoint.name,
      sshUsername: endpoint.sshUsername ?? 'nenhuma sessão SSH aberta',
      authorization:
        endpoint.commandAuthorization === 'CONFIRMED_FOR_EXECUTED_COMMANDS'
          ? 'Confirmada para os comandos executados nesta execução'
          : endpoint.commandAuthorization === 'NOT_EXECUTED'
            ? 'Nenhum comando executado nesta execução'
            : endpoint.notConfirmedReason && NOT_CONFIRMED_REASON[endpoint.notConfirmedReason]
              ? `Não confirmada nesta execução: ${NOT_CONFIRMED_REASON[endpoint.notConfirmedReason]}`
              : 'Não confirmada nesta execução',
      commands:
        (endpoint.executedCommands === 0
          ? 'nenhum comando enviado'
          : `${endpoint.executedCommands} comando${endpoint.executedCommands === 1 ? '' : 's'} enviado${
              endpoint.executedCommands === 1 ? '' : 's'
            } · ${endpoint.acceptedCommands} com evidência válida`) +
        (endpoint.macCommandsExecuted
          ? ` · Aprendizado MAC (à parte): ${endpoint.macCommandsExecuted} enviado${
              endpoint.macCommandsExecuted === 1 ? '' : 's'
            } · ${endpoint.macCommandsAccepted ?? 0} com evidência válida`
          : ''),
    })),
    netvision,
    deviceAccess:
      sessions.length === 0
        ? 'Nenhuma sessão SSH aberta nesta execução.'
        : usernames.length === 1
          ? `Conta de serviço ${usernames[0]}.`
          : sessions
              .map((endpoint) => `${endpoint.name}: ${endpoint.sshUsername ?? 'N/D'}`)
              .join(' · '),
    commandAuthorization: `${
      confirmed
        ? `Confirmada para os comandos executados nesta execução ${pes}.`
        : endpoints.map(authorizationOf).join(' ')
    } Vale somente para os comandos executados nesta execução.`,
    privilegeLevel: confirmed
      ? 'Não verificado explicitamente. Isso não afeta o resultado desta execução.'
      : 'Não verificado explicitamente.',
  };
}
