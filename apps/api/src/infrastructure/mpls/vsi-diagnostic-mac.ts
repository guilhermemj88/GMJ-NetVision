import {
  VSI_DIAGNOSTIC_LIMITS,
  type VsiDiagnosticCheck,
  type VsiMacCollectionState,
  type VsiMacComparison,
  type VsiMacCommonEntry,
  type VsiMacEndpointTable,
  type VsiMacEntry,
  type VsiMacInconsistency,
  type VsiMacRelation,
  type VsiMacSourceCount,
} from '@gmj/shared';
import { parseMacTable } from './vsi-mcp/parsers';

/**
 * Aprendizado MAC da VSI (display mac-address vsi <vsi>) — funcoes PURAS, sem SSH, sem rede, sem IA.
 *
 * Regras de honestidade:
 *  - ausencia de MAC (tabela vazia, nao autorizado, nao suportado, timeout, truncado) NUNCA e falha de circuito;
 *  - cada situacao tem um estado proprio e um codigo de motivo;
 *  - `source` PW so quando o PROPRIO Learned-From traz o peer/PW; AC so quando a interface e um AC desta VSI observado na
 *    execucao (ou pai/filha dele). Outra interface fica UNKNOWN: pode ser porta de acesso da VLAN ou a interface de saida do
 *    tunel do PW (docs/HOMOLOGACAO_VSI_MCP_VLAN_MAC.md, secao 6). Direcao do trafego nunca e inferida;
 *  - o PW so e relacionado ao outro PE quando o Learned-From traz o IP do peer e ele e comparavel.
 */

export const MAC_ENTRY_CAP = VSI_DIAGNOSTIC_LIMITS.macEntriesPerEndpoint;
const COMMON_ENTRY_CAP = 200;
const INCONSISTENCY_CAP = 100;

/** Plataformas com sintaxe `display mac-address vsi <vsi>` confirmada por captura real (ver relatorio de homologacao). */
export const MAC_PLATFORMS = Object.freeze(['VRP_V200', 'YUNSHAN_V600'] as const);
export type MacPlatform = (typeof MAC_PLATFORMS)[number];
export const isMacPlatform = (value: string | null | undefined): value is MacPlatform =>
  MAC_PLATFORMS.includes(value as MacPlatform);

/**
 * Releases com captura real do comando MAC. CATALOGO UNICO: define a sintaxe homologada e quem pode receber MAC no lote
 * sem nomeacao explicita. Incluir uma release aqui exige captura real homologada.
 */
export const MAC_HOMOLOGATED_RELEASES: Readonly<Record<MacPlatform, readonly string[]>> = Object.freeze({
  VRP_V200: Object.freeze(['V200R021C00SPC100']),
  YUNSHAN_V600: Object.freeze(['V600R024C00SPC500']),
});
export const macReleaseHomologated = (platform: string | null | undefined, release: string | null | undefined): boolean =>
  isMacPlatform(platform) && !!release && MAC_HOMOLOGATED_RELEASES[platform].includes(release.toUpperCase());

/**
 * Situacao da sintaxe por release, SEGUNDO CAPTURAS REAIS ja existentes no repositorio:
 *  - S6750 YunShan V600R024C00SPC500: homologada (2026-11-09, fixture s6750-vta-3066-20261109, colunas com Age, "Total items: N");
 *  - S6730 V200R021C00SPC100: capturada (2026-11-17, fixture likee-3072-mcp-20261117, 127 MACs, "Total items displayed = N");
 *  - S6730 V200R022C00SPC500: MESMA familia VRP 5.170, ainda SEM captura real do comando -> candidata ate a homologacao.
 */
export function macSyntaxFor(versionOutput: string | null | undefined): VsiMacEndpointTable['syntax'] {
  const text = versionOutput ?? '';
  const s6730 = /Version 5\.170 \(S6730 (V200R0\d\dC00SPC\d{3})\)/i.exec(text)?.[1];
  if (s6730) return { release: `S6730 ${s6730}`, status: macReleaseHomologated('VRP_V200', s6730) ? 'HOMOLOGATED' : 'CANDIDATE' };
  const s6750 = /Version 1\.24\.0\.1 \(S6700 (V600R024C00SPC\d{3})\)/i.exec(text)?.[1];
  if (s6750) return { release: `S6750 ${s6750}`, status: macReleaseHomologated('YUNSHAN_V600', s6750) ? 'HOMOLOGATED' : 'CANDIDATE' };
  return { release: null, status: 'UNKNOWN' };
}

const DEVICE_REJECTED =
  /(?:^|\n)\s*(?:\^|Error:|Info: Wrong|Wrong parameter|Unrecognized command|Incomplete command|Too many parameters|Ambiguous command)/i;

export interface MacCaptureInput {
  hostId: string;
  name: string;
  role: 'LOCAL' | 'REMOTE';
  vsiName: string;
  /** null = nenhum comando enviado (nao autorizado / nao executado). */
  command: string | null;
  stdout: string | null;
  errorCode?: string | undefined;
  /** ACs da VSI observados no `display vsi ... verbose` DESTA execucao. Ausente = nenhuma interface e presumida AC. */
  acInterfaces?: readonly string[] | undefined;
}
export interface AnalyzedMac {
  table: VsiMacEndpointTable;
  /** TODAS as entradas reconhecidas (a tabela publicada pode ser limitada). A comparacao usa estas. */
  all: VsiMacEntry[];
}

function base(input: MacCaptureInput, state: VsiMacCollectionState, reason: string | null, message: string): AnalyzedMac {
  return {
    all: [],
    table: {
      hostId: input.hostId,
      name: input.name,
      role: input.role,
      state,
      reason,
      message,
      command: input.command,
      declaredTotal: null,
      parsedCount: 0,
      entries: [],
      entriesCapped: false,
      bySource: [],
      evidenceId: null,
      syntax: { release: null, status: 'UNKNOWN' },
    },
  };
}

/** Estado "nao executado" sem SSH (perfil sem a operacao MAC, plataforma sem sintaxe, orcamento de tempo etc.). */
export function macNotExecuted(
  input: Omit<MacCaptureInput, 'command' | 'stdout' | 'errorCode'>,
  state: Extract<VsiMacCollectionState, 'NOT_AUTHORIZED' | 'UNSUPPORTED' | 'NOT_RUN'>,
  reason: string,
): AnalyzedMac {
  const messages: Record<string, string> = {
    PROFILE_LACKS_MAC:
      'O perfil de diagnóstico deste PE não inclui a operação MAC. Nenhum comando foi enviado; a coleta MAC exige ampliação explícita do perfil por um ADMIN.',
    PLATFORM_NOT_HOMOLOGATED:
      'A plataforma deste PE não tem a sintaxe do comando MAC homologada. Nenhum comando foi enviado.',
    PE_NOT_COLLECTED:
      'O PE não foi coletado com sucesso nesta execução (plataforma/versão não confirmadas); a tabela MAC não foi consultada.',
    TIME_BUDGET:
      'O tempo restante da execução era insuficiente para a coleta MAC; ela foi omitida para não comprometer o veredito principal.',
    NOT_REACHED: 'A investigação terminou antes desta etapa; a tabela MAC não foi consultada neste PE.',
    PROFILE_EXPIRED:
      'O perfil de diagnóstico deste PE está expirado. Nenhuma consulta MAC é aceita até um ADMIN aprovar um novo perfil.',
  };
  return base(
    { ...input, command: null, stdout: null },
    state,
    reason,
    messages[reason] ?? 'Coleta MAC não executada neste PE.',
  );
}

const sourceOf = (e: { source: VsiMacEntry['source'] }) => e.source;

/** A tabela MAC abrevia o tipo da interface (GE = GigabitEthernet; XGE = XGigabitEthernet). */
const canonicalInterface = (name: string): string =>
  name.replace(/^XGE(?=\d)/i, 'XGigabitEthernet').replace(/^GE(?=\d)/i, 'GigabitEthernet').toLowerCase();

/** O proprio AC, ou a interface pai/filha dele (a VRP mostra a interface principal quando o AC e uma subinterface). */
function isAttachmentInterface(learnedFrom: string, acInterfaces: readonly string[]): boolean {
  const name = canonicalInterface(learnedFrom);
  return acInterfaces
    .map(canonicalInterface)
    .some((ac) => ac === name || ac.startsWith(`${name}.`) || name.startsWith(`${ac}.`));
}

function summarize(entries: VsiMacEntry[]): VsiMacSourceCount[] {
  const by = new Map<string, VsiMacSourceCount>();
  for (const e of entries) {
    const key = `${e.source}|${e.learnedFrom}`;
    const cur = by.get(key);
    if (cur) cur.count++;
    else by.set(key, { learnedFrom: e.learnedFrom, source: sourceOf(e), count: 1 });
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.learnedFrom.localeCompare(b.learnedFrom));
}

/** Falhas de conexao/sessao com texto objetivo: nunca trazem usuario, senha ou endereco. */
const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  SSH_AUTHENTICATION_FAILED:
    'Falha de autenticação SSH: o equipamento recusou o login da conta cadastrada. Tabela indisponível; não indica falha do circuito.',
  SSH_HOST_UNREACHABLE:
    'Equipamento inalcançável por SSH (conexão recusada ou sem rota). Tabela indisponível; não indica falha do circuito.',
  SSH_DIAGNOSTIC_HOST_KEY_MISMATCH:
    'A chave de host apresentada difere da registrada: conexão bloqueada antes de qualquer comando. Verificar o equipamento antes de nova tentativa.',
  SSH_CREDENTIAL_UNAVAILABLE: 'Não há credencial SSH utilizável no cadastro deste equipamento. Nenhum comando foi enviado.',
  SSH_DIAGNOSTIC_PREPARATION_UNCONFIRMED:
    'O equipamento não confirmou a preparação da sessão (paginação). O comando MAC não foi enviado.',
  INVALID_CONTEXT_PROFILE: 'O perfil de acesso não é compatível com a coleta MAC (contexto ou prompt). Nenhum comando foi enviado.',
};

/** Linha de erro do proprio equipamento (curta), para o operador saber o que foi recusado. */
const deviceErrorLine = (text: string): string | null =>
  /^[ \t]*((?:Error:|%[ \t]*Error)[^\r\n]{0,160})/im.exec(text)?.[1]?.trim() ?? null;

/** Classifica o que o equipamento devolveu quando a sessao foi interrompida por seguranca (saida parcial preservada). */
function classifyInterrupted(input: MacCaptureInput, partial: string): AnalyzedMac {
  if (/----\s*More\s*----|--More--/i.test(partial))
    return base(input, 'TRUNCATED', 'MAC_PAGED', 'A saída foi paginada pelo equipamento (More). Tabela incompleta; não indica falha do circuito.');
  if (/\[Y\/N\]|\(y\/n\)|password\s*[:?]/i.test(partial))
    return base(input, 'ERROR', 'DEVICE_REQUESTED_INTERACTION', 'O equipamento pediu interação (confirmação ou senha); a sessão foi encerrada. Tabela indisponível.');
  const line = deviceErrorLine(partial);
  if (line && /Unrecognized command|Wrong parameter|Incomplete command|command is incomplete|Too many parameters|Ambiguous command/i.test(line))
    return base(
      input,
      'UNSUPPORTED',
      'DEVICE_REJECTED_COMMAND',
      `O equipamento rejeitou o comando MAC ("${line}"). Sintaxe não aceita nesta versão ou falta de permissão da conta (o VRP pode responder igual nos dois casos). Não se conclui nada sobre o circuito.`,
    );
  if (line && /permission|privilege|not authori[sz]ed|unauthori[sz]ed/i.test(line))
    return base(
      input,
      'NOT_AUTHORIZED',
      'DEVICE_PERMISSION_DENIED',
      `O equipamento negou permissão para o comando MAC ("${line}"). O privilégio da conta é decisão do administrador do equipamento.`,
    );
  if (line)
    return base(input, 'ERROR', 'DEVICE_ERROR', `O equipamento devolveu erro ao comando MAC ("${line}"). Tabela indisponível; não indica falha do circuito.`);
  return base(
    input,
    'ERROR',
    'DEVICE_ERROR_OR_PAGING',
    'A sessão MAC foi interrompida por segurança e a resposta não permite identificar a causa. Tabela indisponível; não indica falha do circuito.',
  );
}

/** VLAN da coluna VLAN/VSI/BD, apenas quando o equipamento a preenche (as capturas homologadas trazem "-"). */
function vlanColumn(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  const row = /^[ \t]*[*#]?[ \t]*([0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4})[ \t]+(\d{1,4})\/\S*[ \t]+(\S+)/gim;
  for (const m of raw.matchAll(row)) out.set(`${m[1]!.toLowerCase()}|${m[3]!}`, m[2]!);
  return out;
}

/** Classifica UMA captura (ou ausencia dela) de um PE em um estado distinto. */
export function analyzeMacCapture(input: MacCaptureInput): AnalyzedMac {
  const code = input.errorCode;
  if (code) {
    if (code === 'VALIDATED_COMMAND_PROFILE_REQUIRED')
      return base(input, 'NOT_AUTHORIZED', 'PROFILE_LACKS_MAC', macNotExecuted(input, 'NOT_AUTHORIZED', 'PROFILE_LACKS_MAC').table.message);
    if (code === 'NOT_HOMOLOGATED' || code === 'UNHOMOLOGATED_PLATFORM')
      return base(input, 'UNSUPPORTED', 'PLATFORM_NOT_HOMOLOGATED', macNotExecuted(input, 'UNSUPPORTED', 'PLATFORM_NOT_HOMOLOGATED').table.message);
    if (code === 'PROFILE_EXPIRED')
      return base(input, 'NOT_AUTHORIZED', 'PROFILE_EXPIRED', macNotExecuted(input, 'NOT_AUTHORIZED', 'PROFILE_EXPIRED').table.message);
    if (code === 'SSH_DIAGNOSTIC_INTERACTION_OR_ERROR' && input.stdout) return classifyInterrupted(input, input.stdout);
    if (code === 'SSH_DIAGNOSTIC_INTERACTION_OR_ERROR')
      return base(
        input,
        'UNSUPPORTED',
        'DEVICE_ERROR_OR_PAGING',
        'A sessão MAC foi interrompida por segurança: o equipamento devolveu mensagem de erro (sintaxe não aceita ou falta de permissão da conta), pediu interação ou paginou a saída (More). A causa exata não é distinguida e a saída não foi preservada. Não se conclui nada sobre o circuito.',
      );
    if (/TIMEOUT/.test(code))
      return base(
        input,
        'TIMEOUT',
        code,
        'O equipamento não concluiu o comando MAC dentro do limite de tempo. Tabela indisponível; não indica falha do circuito.',
      );
    if (code === 'SSH_DIAGNOSTIC_OUTPUT_LIMIT')
      return base(
        input,
        'TRUNCATED',
        'MAC_OUTPUT_LIMIT',
        `A saída excedeu o limite de ${Math.round(VSI_DIAGNOSTIC_LIMITS.macOutputBytes / 1024)} KiB e foi interrompida. Tabela grande: consulte manualmente; não indica falha do circuito.`,
      );
    return base(input, 'ERROR', code, FAILURE_MESSAGES[code] ?? `A coleta MAC falhou (${code}). Tabela indisponível; não indica falha do circuito.`);
  }
  const stdout = input.stdout ?? '';
  const parsed = parseMacTable(stdout, input.vsiName);
  if (parsed.entries.length === 0 && DEVICE_REJECTED.test(stdout))
    return base(
      input,
      'UNSUPPORTED',
      'DEVICE_REJECTED_COMMAND',
      'O equipamento rejeitou a sintaxe do comando MAC. Sintaxe não suportada nesta versão; nenhuma conclusão sobre o circuito.',
    );
  const vlans = vlanColumn(stdout);
  const all: VsiMacEntry[] = parsed.entries.map((e) => ({
    mac: e.mac,
    vlan: vlans.get(`${e.mac}|${e.learnedFrom}`) ?? null,
    learnedFrom: e.learnedFrom,
    source: e.side === 'AC' && !isAttachmentInterface(e.learnedFrom, input.acInterfaces ?? []) ? 'UNKNOWN' : e.side,
    type: e.type,
    ageSeconds: e.ageSeconds ?? null,
  }));
  const common = {
    declaredTotal: parsed.declaredTotal,
    parsedCount: all.length,
    entries: all.slice(0, MAC_ENTRY_CAP),
    entriesCapped: all.length > MAC_ENTRY_CAP,
    bySource: summarize(all),
  };
  const mk = (state: VsiMacCollectionState, reason: string | null, message: string): AnalyzedMac => {
    const b = base(input, state, reason, message);
    // Tabela parcial/inconsistente: preserva o que foi reconhecido, mas NAO a usa na comparacao.
    return { all: state === 'COLLECTED' || state === 'EMPTY' ? all : [], table: { ...b.table, ...common } };
  };
  if (parsed.incompleteReason === 'PAGED')
    return mk('TRUNCATED', 'MAC_PAGED', 'A saída foi paginada pelo equipamento (More). Tabela incompleta; não indica falha do circuito.');
  // Cada linha precisa nomear ESTA VSI na coluna VLAN/VSI/BD: linha de outra VSI, de VLAN/BD ou de formato desconhecido
  // significa que a resposta nao e (comprovadamente) a tabela pedida.
  if (parsed.incompleteReason === 'OUT_OF_SCOPE' || parsed.entries.some((e) => e.vsiColumn !== input.vsiName))
    return mk(
      'ERROR',
      'MAC_OUT_OF_SCOPE',
      'A saída contém linhas que não são desta VSI (outra VSI, VLAN/BD ou coluna VLAN/VSI/BD não reconhecida). Tabela descartada: não é confiável como tabela desta VSI.',
    );
  if (parsed.incompleteReason === 'TOTAL_MISMATCH')
    return mk(
      'TRUNCATED',
      'MAC_TOTAL_MISMATCH',
      `Total declarado (${parsed.declaredTotal}) difere das linhas reconhecidas (${all.length}): resposta truncada ou formato de linha não reconhecido. Tabela tratada como incompleta.`,
    );
  if (parsed.incompleteReason === 'NO_TOTAL')
    return mk(
      'TRUNCATED',
      'MAC_TOTAL_MISSING',
      `A saída traz ${all.length} linha(s) MAC, mas não a linha de total do equipamento: resposta truncada ou formato não homologado. Tabela tratada como incompleta.`,
    );
  if (parsed.incompleteReason === 'NO_TOTAL_OR_ROWS')
    return mk('ERROR', 'MAC_FORMAT_UNRECOGNIZED', 'Formato da saída não reconhecido (sem linhas MAC nem total). Evidência bruta preservada.');
  if (all.length === 0)
    return mk('EMPTY', null, 'Nenhum MAC aprendido nesta VSI neste PE no momento da coleta. Ausência de MAC não indica falha do circuito (depende de tráfego e de aging).');
  const ac = all.filter((e) => e.source === 'AC').length;
  const pw = all.filter((e) => e.source === 'PW').length;
  const rest = all.length - ac - pw;
  return mk(
    'COLLECTED',
    null,
    `${all.length} MAC(s) aprendido(s): ${ac} em AC, ${pw} via PW${rest ? `, ${rest} de origem não classificada` : ''}${
      all.length > MAC_ENTRY_CAP ? `. Exibidos os primeiros ${MAC_ENTRY_CAP}; a saída bruta está na evidência.` : '.'
    }${
      rest
        ? ' Origem não classificada: o Learned-From não traz peer/PW nem um AC observado nesta VSI (pode ser porta de acesso da VLAN ou a interface de saída do túnel do PW).'
        : ''
    }`,
  );
}

const complete = (t: VsiMacEndpointTable) => t.state === 'COLLECTED' || t.state === 'EMPTY';
const peerIp = (learnedFrom: string): string | null => /^(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/.exec(learnedFrom)?.[1] ?? null;

function relate(
  local: VsiMacEntry,
  remote: VsiMacEntry,
  localLoopback: string | null,
  remoteLoopback: string | null,
): VsiMacRelation {
  if (local.source === 'UNKNOWN' || remote.source === 'UNKNOWN') return 'UNKNOWN_SOURCE';
  if (local.source === 'AC' && remote.source === 'AC') return 'BOTH_AC';
  if (local.source === 'PW' && remote.source === 'PW') return 'BOTH_PW';
  if (local.source === 'AC') {
    // remoto aprendeu via PW: o peer deve ser o loopback do PE local.
    const peer = peerIp(remote.learnedFrom);
    if (!peer || !localLoopback) return 'PW_PEER_NOT_VERIFIED';
    return peer === localLoopback ? 'AC_LOCAL_PW_REMOTE' : 'PW_PEER_MISMATCH';
  }
  const peer = peerIp(local.learnedFrom);
  if (!peer || !remoteLoopback) return 'PW_PEER_NOT_VERIFIED';
  return peer === remoteLoopback ? 'PW_LOCAL_AC_REMOTE' : 'PW_PEER_MISMATCH';
}

const NOTE_ONE_SIDED =
  'MAC presente em apenas um PE não é falha: depende de tráfego recente, aging e de quem transmitiu. Não indica direção nem causa.';
const NOTE_SOURCE =
  'PW só quando o Learned-From traz o peer/PW; AC só quando a interface é um AC da VSI observado nesta execução (ou pai/filha dele). Demais interfaces ficam não classificadas; o NetVision não infere a direção do tráfego.';

/** Correlaciona as duas tabelas COMPLETAS. Nao inventa origem/direcao: so afirma o que o Learned-From permite. */
export function compareMacTables(
  local: AnalyzedMac,
  remote: AnalyzedMac | null,
  loopbacks: { local: string | null; remote: string | null },
): VsiMacComparison {
  const notes: string[] = [];
  const empty = (state: VsiMacComparison['state']): VsiMacComparison => ({
    state,
    common: 0,
    onlyLocal: 0,
    onlyRemote: 0,
    commonEntries: [],
    commonEntriesCapped: false,
    inconsistencies: [],
    notes,
  });
  const lOk = complete(local.table);
  const rOk = remote ? complete(remote.table) : false;
  if (!lOk && !rOk) {
    notes.push('Nenhuma das tabelas MAC está completa: sem comparação.');
    return empty('NOT_AVAILABLE');
  }
  if (!remote || !lOk || !rOk) {
    notes.push(
      !remote
        ? 'PE remoto não consultado: sem comparação entre PEs.'
        : 'Somente uma das tabelas MAC está completa: sem comparação entre PEs (não se conclui nada pela ausência da outra).',
    );
    return empty('PARTIAL');
  }
  const firstBy = (entries: VsiMacEntry[]) => {
    const m = new Map<string, VsiMacEntry>();
    for (const e of entries) if (!m.has(e.mac)) m.set(e.mac, e);
    return m;
  };
  const l = firstBy(local.all);
  const r = firstBy(remote.all);
  const commonEntries: VsiMacCommonEntry[] = [];
  const inconsistencies: VsiMacInconsistency[] = [];
  let common = 0;
  for (const [mac, le] of l) {
    const re = r.get(mac);
    if (!re) continue;
    common++;
    const relation = relate(le, re, loopbacks.local, loopbacks.remote);
    if (commonEntries.length < COMMON_ENTRY_CAP)
      commonEntries.push({
        mac,
        local: { learnedFrom: le.learnedFrom, source: le.source },
        remote: { learnedFrom: re.learnedFrom, source: re.source },
        relation,
      });
    if (inconsistencies.length >= INCONSISTENCY_CAP) continue;
    if (relation === 'BOTH_AC')
      inconsistencies.push({
        code: 'MAC_BOTH_AC',
        mac,
        message: `${mac} aprendido em AC nos dois PEs (${le.learnedFrom} / ${re.learnedFrom}). Pode indicar loop L2, MAC duplicado ou flapping; a CLI não informa a direção.`,
      });
    else if (relation === 'BOTH_PW')
      inconsistencies.push({
        code: 'MAC_BOTH_PW',
        mac,
        message: `${mac} aprendido via PW nos dois PEs (${le.learnedFrom} / ${re.learnedFrom}). Num par de PEs isso sugere terceiro PE, hub ou loop; verificar.`,
      });
    else if (relation === 'PW_PEER_MISMATCH')
      inconsistencies.push({
        code: 'MAC_PW_PEER_MISMATCH',
        mac,
        message: `${mac} aprendido via PW cujo peer (${
          le.source === 'PW' ? le.learnedFrom : re.learnedFrom
        }) não é o outro PE desta investigação.`,
      });
  }
  notes.push(NOTE_ONE_SIDED, NOTE_SOURCE);
  if (local.table.entriesCapped || remote.table.entriesCapped)
    notes.push(`A comparação usou TODAS as entradas reconhecidas; a lista exibida é limitada a ${MAC_ENTRY_CAP} por PE.`);
  if (common > COMMON_ENTRY_CAP) notes.push(`Exibidos ${COMMON_ENTRY_CAP} de ${common} MACs em comum.`);
  return {
    state: 'COMPARED',
    common,
    onlyLocal: l.size - common,
    onlyRemote: r.size - common,
    commonEntries,
    commonEntriesCapped: common > COMMON_ENTRY_CAP,
    inconsistencies,
    notes,
  };
}

/** Check informativo e NAO obrigatorio (o servico o registra com required=false): nunca entra no veredito global como falha. */
export function macCheck(table: VsiMacEndpointTable): Pick<VsiDiagnosticCheck, 'status' | 'message'> {
  const ok = table.state === 'COLLECTED' || table.state === 'EMPTY';
  return {
    status: ok ? 'OK' : 'INSUFFICIENT_DATA',
    message: `MAC ${table.role === 'LOCAL' ? 'local' : 'remoto'}: ${table.message}`,
  };
}
