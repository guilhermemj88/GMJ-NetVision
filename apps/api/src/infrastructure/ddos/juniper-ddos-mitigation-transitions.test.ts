import { describe, expect, it } from 'vitest';
import type { JuniperDdosLiberarParseResult, JuniperDdosLiberarRow } from '@gmj/shared';
import { parseDdosLiberarOutput } from './juniper-ddos-liberar-parser';
import {
  groupRowsByClient,
  isCompleteOutput,
  normalizeSituation,
  planTransitions,
  type JuniperDdosStoredState,
} from './juniper-ddos-mitigation-transitions';

const T0 = new Date('2026-11-25T10:00:00.000Z');
const T1 = new Date('2026-11-25T10:00:30.000Z');
const D = 'DESVIADO (mitigacao)';

const row = (cliente: string, situacao: string, iface = `ae0.${cliente.length}`, modo = 'desviar'): JuniperDdosLiberarRow => ({
  cliente,
  interface: iface,
  modo,
  situacao,
});

function parse(rows: JuniperDdosLiberarRow[], extra: Partial<JuniperDdosLiberarParseResult> = {}): JuniperDdosLiberarParseResult {
  return { status: rows.length ? 'PARSED' : 'EMPTY', rows, unparsedLines: [], otherLines: [], layout: 'COLUMNS', errorText: null, complete: true, ...extra };
}

function state(cliente: string, s: 'NORMAL' | 'DIVERTED', extra: Partial<JuniperDdosStoredState> = {}): JuniperDdosStoredState {
  return {
    cliente,
    interfaces: [`ae0.${cliente.length}`],
    modo: 'desviar',
    situacao: s === 'DIVERTED' ? D : 'normal',
    state: s,
    present: true,
    firstSeenAt: T0,
    lastSeenAt: T0,
    lastChangedAt: T0,
    startKnown: s === 'DIVERTED',
    alarmId: s === 'DIVERTED' ? `alarm-${cliente}` : null,
    ...extra,
  };
}

const plan = (previous: JuniperDdosStoredState[], rows: JuniperDdosLiberarRow[], extra: Partial<JuniperDdosLiberarParseResult> = {}, baselineEstablished = true) =>
  planTransitions({ previous, parse: parse(rows, extra), observedAt: T1, baselineEstablished });

describe('ddos_liberar: normalização da SITUACAO', () => {
  it('só os dois literais exatos têm significado', () => {
    expect(normalizeSituation('normal')).toBe('NORMAL');
    expect(normalizeSituation('DESVIADO (mitigacao)')).toBe('DIVERTED');
    for (const other of ['Normal', 'NORMAL', 'DESVIADO', 'desviado (mitigacao)', 'DESVIADO (mitigação)', '', 'mitigando']) {
      expect(normalizeSituation(other)).toBe('UNKNOWN');
    }
  });

  it('agrupa por cliente; interfaces somadas; situações divergentes viram UNKNOWN', () => {
    expect(groupRowsByClient([row('A', 'normal', 'ae0.1'), row('A', 'normal', 'ae0.2'), row('B', D, '-', 'sem macro'), row('C', 'normal', 'ae0.3'), row('C', D, 'ae0.4')])).toEqual([
      { cliente: 'A', interfaces: ['ae0.1', 'ae0.2'], modo: 'desviar', situacao: 'normal', situation: 'NORMAL' },
      { cliente: 'B', interfaces: ['-'], modo: 'sem macro', situacao: D, situation: 'DIVERTED' },
      { cliente: 'C', interfaces: ['ae0.3', 'ae0.4'], modo: 'desviar', situacao: 'normal', situation: 'UNKNOWN' },
    ]);
  });

  it('saída completa só com tabela reconhecida e sem linhas não interpretadas', () => {
    expect(isCompleteOutput(parse([row('A', 'normal')]))).toBe(true);
    expect(isCompleteOutput(parse([]))).toBe(true);
    expect(isCompleteOutput(parse([row('A', 'normal')], { unparsedLines: ['lixo'] }))).toBe(false);
    expect(isCompleteOutput(parse([], { status: 'UNRECOGNIZED' }))).toBe(false);
    expect(isCompleteOutput(parse([row('A', 'normal')], { complete: false }))).toBe(false);
  });
});

describe('ddos_liberar: baseline (primeira coleta válida)', () => {
  it('não gera ENTRY: clientes já desviados viram BASELINE_DIVERTED e todos os estados são gravados', () => {
    const result = plan([], [row('CETRO', D, 'ae0.3530'), row('SUPERNET', 'normal', 'ae0.3078')], {}, false);
    expect(result.baseline).toBe(true);
    expect(result.transitions.map((t) => [t.kind, t.cliente])).toEqual([['BASELINE_DIVERTED', 'CETRO']]);
    expect(result.nextStates.map((s) => [s.cliente, s.state])).toEqual([
      ['CETRO', 'DIVERTED'],
      ['SUPERNET', 'NORMAL'],
    ]);
  });

  it('baseline já registrado com estado vazio (1ª saída sem clientes): o próximo desvio é ENTRY, não baseline', () => {
    const result = plan([], [row('CETRO', D)], {}, true);
    expect(result.baseline).toBe(false);
    expect(result.transitions.map((t) => t.kind)).toEqual(['ENTRY']);
  });
});

describe('ddos_liberar: transições', () => {
  it('normal → DESVIADO (mitigacao): ENTRY com estados anterior e novo literais', () => {
    const result = plan([state('CETRO', 'NORMAL')], [row('CETRO', D, 'ae0.3530')]);
    expect(result.transitions).toEqual([
      {
        kind: 'ENTRY',
        cliente: 'CETRO',
        interfaces: ['ae0.3530'],
        modo: 'desviar',
        fromSituacao: 'normal',
        toSituacao: D,
        reason: null,
        previousObservedAt: T0,
        alarmId: null,
        startedAt: null,
      },
    ]);
    expect(result.nextStates[0]).toMatchObject({ state: 'DIVERTED', lastChangedAt: T1, lastSeenAt: T1, firstSeenAt: T0 });
  });

  it('DESVIADO (mitigacao) → normal: RECOVERY (reason NORMAL) com o alarmId do estado anterior', () => {
    const result = plan([state('CETRO', 'DIVERTED')], [row('CETRO', 'normal')]);
    expect(result.transitions).toMatchObject([
      { kind: 'RECOVERY', cliente: 'CETRO', fromSituacao: D, toSituacao: 'normal', reason: 'NORMAL', alarmId: 'alarm-CETRO' },
    ]);
  });

  it('estado repetido: nenhuma transição (sem alerta duplicado); lastChangedAt preservado', () => {
    for (const [prev, situacao] of [
      ['DIVERTED', D],
      ['NORMAL', 'normal'],
    ] as const) {
      const result = plan([state('X', prev)], [row('X', situacao)]);
      expect(result.transitions).toEqual([]);
      expect(result.nextStates[0]).toMatchObject({ lastChangedAt: T0, lastSeenAt: T1 });
    }
  });

  it('cliente novo já desviado (ex.: "sem macro") gera ENTRY; cliente novo normal só entra no estado', () => {
    const result = plan([state('A', 'NORMAL')], [row('A', 'normal'), row('ORFAO', D, '-', 'sem macro'), row('NOVO', 'normal')]);
    expect(result.transitions.map((t) => [t.kind, t.cliente, t.fromSituacao])).toEqual([['ENTRY', 'ORFAO', null]]);
    expect(result.nextStates.map((s) => s.cliente).sort()).toEqual(['A', 'NOVO', 'ORFAO']);
  });

  it('cliente que perde a macro (interface vira "-") continua sendo o MESMO cliente: sem falsa recuperação/entrada', () => {
    const result = plan([state('CETRO', 'DIVERTED')], [row('CETRO', D, '-', 'sem macro')]);
    expect(result.transitions).toEqual([]);
    expect(result.nextStates[0]).toMatchObject({ interfaces: ['-'], state: 'DIVERTED' });
  });

  it('desviado ausente em saída COMPLETA: 1ª confirma ausência; 2ª gera RECOVERY (NOT_LISTED)', () => {
    const first = plan([state('ORFAO', 'DIVERTED'), state('A', 'NORMAL')], [row('A', 'normal')]);
    expect(first.transitions).toEqual([]);
    expect(first.nextStates.find((s) => s.cliente === 'ORFAO')).toMatchObject({ present: false, state: 'DIVERTED' });
    const second = plan(first.nextStates, [row('A', 'normal')]);
    expect(second.transitions).toMatchObject([{ kind: 'RECOVERY', cliente: 'ORFAO', reason: 'NOT_LISTED', toSituacao: null }]);
    expect(second.nextStates.find((s) => s.cliente === 'ORFAO')).toMatchObject({ present: false, state: 'NORMAL' });
  });

  it('"Nenhum cliente cadastrado." (saída real vazia e completa) recupera quem estava desviado após confirmação', () => {
    const empty = parseDdosLiberarOutput(
      ['CLIENTE              INTERFACE    MODO        SITUACAO', 'Nenhum cliente cadastrado.', '', 'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>', ''].join('\n'),
    );
    const first = planTransitions({ previous: [state('CETRO', 'DIVERTED')], parse: empty, observedAt: T1, baselineEstablished: true });
    expect(first.complete).toBe(true);
    expect(first.transitions).toEqual([]);
    expect(first.nextStates[0]).toMatchObject({ present: false, state: 'DIVERTED' });
    const second = planTransitions({ previous: first.nextStates, parse: empty, observedAt: T1, baselineEstablished: true });
    expect(second.transitions.map((t) => [t.kind, t.reason])).toEqual([['RECOVERY', 'NOT_LISTED']]);
  });

  it('saída INCOMPLETA (linha não interpretada): ausência não vira recuperação', () => {
    const result = plan([state('CETRO', 'DIVERTED'), state('A', 'NORMAL')], [row('A', 'normal')], { unparsedLines: ['CETRO quebrado'] });
    expect(result.complete).toBe(false);
    expect(result.transitions).toEqual([]);
    expect(result.nextStates.find((s) => s.cliente === 'CETRO')).toMatchObject({ present: true, state: 'DIVERTED' });
  });

  it('situação desconhecida (literal novo ou divergente): mantém a última observação válida, sem transição', () => {
    const result = plan([state('CETRO', 'DIVERTED')], [row('CETRO', 'liberando')]);
    expect(result.transitions).toEqual([]);
    expect(result.unknown).toEqual(['CETRO']);
    expect(result.nextStates[0]).toMatchObject({ state: 'DIVERTED', situacao: D, lastSeenAt: T0 });
  });

  it('desconhecido sem estado anterior não cria estado (nada é inventado)', () => {
    const result = plan([state('A', 'NORMAL')], [row('A', 'normal'), row('Z', '???')]);
    expect(result.nextStates.map((s) => s.cliente)).toEqual(['A']);
    expect(result.unknown).toEqual(['Z']);
  });

  it('cliente que voltou a ser listado já desviado: ENTRY (from = null, não listado antes)', () => {
    const result = plan([state('ORFAO', 'NORMAL', { present: false, situacao: D })], [row('ORFAO', D, '-', 'sem macro')]);
    expect(result.transitions).toMatchObject([{ kind: 'ENTRY', cliente: 'ORFAO', fromSituacao: null }]);
  });

  it('ciclo completo: entra, repete, sai, repete — exatamente uma ENTRY e uma RECOVERY', () => {
    let states: JuniperDdosStoredState[] = [state('CETRO', 'NORMAL')];
    const kinds: string[] = [];
    for (const situacao of ['normal', D, D, D, 'normal', 'normal']) {
      const result = plan(states, [row('CETRO', situacao)]);
      kinds.push(...result.transitions.map((t) => t.kind));
      states = result.nextStates;
    }
    expect(kinds).toEqual(['ENTRY', 'RECOVERY']);
  });
});
