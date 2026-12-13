import type {
  JuniperDdosLiberarParseResult,
  JuniperDdosLiberarRow,
  JuniperDdosMitigationEventKind,
  JuniperDdosMitigationSituation,
} from '@gmj/shared';

/**
 * Detecção de transições de mitigação do Juniper a partir da saída do
 * `op ddos_liberar.py` (função PURA: sem I/O, sem relógio, sem banco).
 *
 * Fonte de verdade: a SITUACAO impressa pelo script. Só dois literais têm
 * significado; qualquer outro valor é UNKNOWN e nunca gera transição:
 *   `normal`               → NORMAL
 *   `DESVIADO (mitigacao)` → DIVERTED
 *
 * Chave: o CLIENTE (literal). No script a situação é por nome (`nome in
 * ativos`); um cliente com várias interfaces tem uma única situação, e um
 * cliente que perde a macro reaparece como "sem macro" com interface `-` —
 * por isso a interface NÃO entra na chave (evita falsa recuperação + falsa entrada).
 *
 * Regras:
 *  - saída INCOMPLETA (sem a última linha do script, ou com linha não interpretada): as linhas
 *    recebidas valem, mas nenhuma ausência é concluída e o baseline não é estabelecido;
 *  - primeira coleta válida (baseline ainda não registrado — marco EXPLÍCITO,
 *    não "tabela vazia", para uma 1ª saída sem clientes não virar baseline de novo):
 *    grava o estado;
 *    clientes já desviados geram `BASELINE_DIVERTED` (sem notificação), nunca ENTRY;
 *  - NORMAL → DIVERTED: ENTRY;  DIVERTED → NORMAL: RECOVERY (reason NORMAL);
 *  - mesmo estado: nada (sem alerta duplicado);
 *  - cliente novo (ou que voltou a ser listado) já DIVERTED: ENTRY;
 *  - cliente deixou de ser listado: só numa saída COMPLETA (tabela reconhecida,
 *    nenhuma linha não interpretada). O script imprime todo cliente desviado
 *    (com macro ou "sem macro"), então ausência numa saída completa significa
 *    "não desviado". Para um desviado, uma ausência isolada pode ser passageira:
 *    a 1ª só marca `present=false` mantendo DIVERTED; a 2ª saída completa sem ele
 *    gera RECOVERY (reason NOT_LISTED). Se voltar antes, segue como antes (sem
 *    nova entrada). Saída incompleta: nada muda;
 *  - situação UNKNOWN (literal novo ou linhas do mesmo cliente divergentes):
 *    mantém a última observação válida, sem transição.
 *
 * Coleta com falha (SSH, timeout, hash, saída inválida) nem chega aqui: o
 * monitor não chama esta função e nenhum estado muda.
 */

export const SITUACAO_NORMAL = 'normal';
export const SITUACAO_DESVIADO = 'DESVIADO (mitigacao)';

export function normalizeSituation(situacao: string): JuniperDdosMitigationSituation {
  if (situacao === SITUACAO_NORMAL) return 'NORMAL';
  if (situacao === SITUACAO_DESVIADO) return 'DIVERTED';
  return 'UNKNOWN';
}

/** Última observação VÁLIDA de um cliente (persistida). */
export interface JuniperDdosStoredState {
  cliente: string;
  interfaces: string[];
  modo: string;
  situacao: string;
  state: 'NORMAL' | 'DIVERTED';
  present: boolean;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastChangedAt: Date;
  /** A entrada em desvio foi observada (false = já estava desviado no baseline: início desconhecido). */
  startKnown: boolean;
  alarmId: string | null;
}

export interface JuniperDdosObservedClient {
  cliente: string;
  interfaces: string[];
  modo: string;
  /** Literal (o primeiro, quando as linhas concordam). */
  situacao: string;
  situation: JuniperDdosMitigationSituation;
}

export interface JuniperDdosTransition {
  kind: JuniperDdosMitigationEventKind;
  cliente: string;
  interfaces: string[];
  modo: string;
  fromSituacao: string | null;
  toSituacao: string | null;
  reason: 'NORMAL' | 'NOT_LISTED' | null;
  previousObservedAt: Date | null;
  /** alarmId do estado anterior (para a recuperação). */
  alarmId: string | null;
  /** RECOVERY: quando a entrada foi observada; null = início desconhecido (baseline). */
  startedAt: Date | null;
}

export interface JuniperDdosTransitionPlan {
  baseline: boolean;
  /** A saída permitiu concluir ausência (tabela completa). */
  complete: boolean;
  transitions: JuniperDdosTransition[];
  nextStates: JuniperDdosStoredState[];
  /** Clientes com situação desconhecida (mantidos como estavam). */
  unknown: string[];
}

/** Agrupa as linhas por cliente; situações divergentes do mesmo cliente viram UNKNOWN. */
export function groupRowsByClient(rows: readonly JuniperDdosLiberarRow[]): JuniperDdosObservedClient[] {
  const byClient = new Map<string, JuniperDdosObservedClient>();
  for (const row of rows) {
    const situation = normalizeSituation(row.situacao);
    const current = byClient.get(row.cliente);
    if (!current) {
      byClient.set(row.cliente, {
        cliente: row.cliente,
        interfaces: [row.interface],
        modo: row.modo,
        situacao: row.situacao,
        situation,
      });
      continue;
    }
    if (!current.interfaces.includes(row.interface)) current.interfaces.push(row.interface);
    if (current.situacao !== row.situacao) current.situation = 'UNKNOWN';
  }
  return [...byClient.values()];
}

/** Saída que permite concluir "cliente não listado = não desviado". */
export function isCompleteOutput(parse: JuniperDdosLiberarParseResult): boolean {
  return (parse.status === 'PARSED' || parse.status === 'EMPTY') && parse.unparsedLines.length === 0 && parse.complete;
}

export function planTransitions(input: {
  previous: readonly JuniperDdosStoredState[];
  parse: JuniperDdosLiberarParseResult;
  observedAt: Date;
  /** Baseline já registrado (evento BASELINE persistido). */
  baselineEstablished: boolean;
}): JuniperDdosTransitionPlan {
  const { previous, parse, observedAt } = input;
  const baseline = !input.baselineEstablished;
  const complete = isCompleteOutput(parse);
  // Baseline só com a lista inteira: senão, um cliente fora do trecho recebido viraria "entrada" depois.
  if (baseline && !complete) return { baseline: false, complete, transitions: [], nextStates: [...input.previous], unknown: [] };
  const observed = groupRowsByClient(parse.rows);
  const previousByClient = new Map(previous.map((state) => [state.cliente, state]));
  const seen = new Set<string>();
  const transitions: JuniperDdosTransition[] = [];
  const nextStates: JuniperDdosStoredState[] = [];
  const unknown: string[] = [];

  for (const client of observed) {
    seen.add(client.cliente);
    const prev = previousByClient.get(client.cliente) ?? null;

    if (client.situation === 'UNKNOWN') {
      unknown.push(client.cliente);
      if (prev) nextStates.push(prev); // última observação válida preservada
      continue;
    }

    const state = client.situation; // NORMAL | DIVERTED
    // `present=false` com DIVERTED é ausência ainda não confirmada: o cliente continua o mesmo.
    const changed = !prev || prev.state !== state || (!prev.present && prev.state === 'NORMAL');
    const next: JuniperDdosStoredState = {
      cliente: client.cliente,
      interfaces: client.interfaces,
      modo: client.modo,
      situacao: client.situacao,
      state,
      present: true,
      firstSeenAt: prev?.firstSeenAt ?? observedAt,
      lastSeenAt: observedAt,
      lastChangedAt: prev && !changed ? prev.lastChangedAt : observedAt,
      startKnown: state === 'DIVERTED' && (changed ? !baseline : (prev?.startKnown ?? false)),
      alarmId: prev?.alarmId ?? null,
    };
    nextStates.push(next);

    const base = {
      cliente: client.cliente,
      interfaces: client.interfaces,
      modo: client.modo,
      previousObservedAt: prev?.lastSeenAt ?? null,
      alarmId: prev?.alarmId ?? null,
      startedAt: prev?.state === 'DIVERTED' && prev.startKnown ? prev.lastChangedAt : null,
    };
    if (baseline) {
      if (state === 'DIVERTED') {
        transitions.push({ ...base, kind: 'BASELINE_DIVERTED', fromSituacao: null, toSituacao: client.situacao, reason: null });
      }
      continue;
    }
    if (!changed) continue;
    if (state === 'DIVERTED') {
      // NORMAL → DIVERTED, ou cliente novo/que voltou a ser listado já desviado.
      transitions.push({
        ...base,
        kind: 'ENTRY',
        fromSituacao: prev && prev.present ? prev.situacao : null,
        toSituacao: client.situacao,
        reason: null,
      });
    } else if (prev && prev.state === 'DIVERTED') {
      transitions.push({ ...base, kind: 'RECOVERY', fromSituacao: prev.situacao, toSituacao: client.situacao, reason: 'NORMAL' });
    }
    // cliente novo/que voltou já NORMAL: só estado, sem evento.
  }

  for (const prev of previous) {
    if (seen.has(prev.cliente)) continue;
    if (!complete || (!prev.present && prev.state === 'NORMAL')) {
      nextStates.push(prev);
      continue;
    }
    // 1ª saída completa sem um desviado: aguarda a próxima antes de concluir a recuperação.
    if (prev.present && prev.state === 'DIVERTED') {
      nextStates.push({ ...prev, present: false });
      continue;
    }
    // Ausente numa saída completa (confirmado): não está desviado (o script lista todo desvio).
    nextStates.push({ ...prev, present: false, state: 'NORMAL', startKnown: false, lastChangedAt: prev.state === 'DIVERTED' ? observedAt : prev.lastChangedAt });
    if (prev.state === 'DIVERTED') {
      transitions.push({
        kind: 'RECOVERY',
        cliente: prev.cliente,
        interfaces: prev.interfaces,
        modo: prev.modo,
        fromSituacao: prev.situacao,
        toSituacao: null,
        reason: 'NOT_LISTED',
        previousObservedAt: prev.lastSeenAt,
        alarmId: prev.alarmId,
        startedAt: prev.startKnown ? prev.lastChangedAt : null,
      });
    }
  }

  return { baseline, complete, transitions, nextStates, unknown };
}
