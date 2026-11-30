import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VSI_OPERATION_KINDS, vsiCommand } from './vsi-diagnostic-policy';
import {
  analyzeMacCapture,
  compareMacTables,
  isMacPlatform,
  macCheck,
  macNotExecuted,
  macSyntaxFor,
  MAC_ENTRY_CAP,
  type AnalyzedMac,
} from './vsi-diagnostic-mac';
import { parseVsiAccessProfile } from './vsi-diagnostic-ssh';

const fixture = (folder: string, file: string) =>
  readFileSync(new URL(`./__fixtures__/${folder}/${file}`, import.meta.url), 'utf8');
const S6750_VSI = '3066-BGP-FLASHTELECOM';
const S6730_VSI = '3072-QinQ-CDB-MANTIQUEIRA';
const s6750 = () => fixture('s6750-vta-3066-20261109', 'mac-vsi.sanitized.txt');
const s6730 = () => fixture('likee-3072-mcp-20261117', 'likee-mac-vsi.txt');
const VSI = '3534-73S-IP';
const table = (rows: Array<[string, string, string?]>, total: number = rows.length, vsi = VSI) =>
  [
    `<PE>display mac-address vsi ${vsi}`,
    'MAC Address    VLAN/VSI/BD                       Learned-From        Type',
    '-'.repeat(79),
    ...rows.map(([mac, from, type = 'dynamic']) => `${mac} -/${vsi}/-     ${from}  ${type}`),
    '-'.repeat(79),
    `Total items displayed = ${total}`,
    '<PE>',
  ].join('\n');
const id = (role: 'LOCAL' | 'REMOTE') => ({
  hostId: role === 'LOCAL' ? 'A' : 'B',
  name: role === 'LOCAL' ? 'BHE-VTA-S6750-MPLS-01' : 'CEM-CEN-6730-MPLS-01',
  role,
  vsiName: VSI,
});
const cmd = `display mac-address vsi ${VSI}`;
/** ACs da VSI nos cenarios sinteticos (no diagnostico real vem do `display vsi ... verbose` da propria execucao). */
const SYNTHETIC_ACS = ['Eth-Trunk1', 'Eth-Trunk2', 'Eth-Trunk3', 'GigabitEthernet0/0/1', 'GigabitEthernet0/0/2', 'GigabitEthernet0/0/9'];
const analyze = (
  role: 'LOCAL' | 'REMOTE',
  stdout: string | null,
  errorCode?: string,
  vsiName = VSI,
  acInterfaces: readonly string[] = SYNTHETIC_ACS,
): AnalyzedMac => analyzeMacCapture({ ...id(role), vsiName, command: cmd, stdout, errorCode, acInterfaces });
const LOCAL_LB = '10.100.101.255';
const REMOTE_LB = '10.100.101.12';

describe('comando MAC (policy): somente leitura e somente a VSI selecionada', () => {
  it('monta exatamente `display mac-address vsi <vsi>` e rejeita nomes inseguros', () => {
    expect(vsiCommand({ kind: 'MAC', argument: VSI })).toBe(`display mac-address vsi ${VSI}`);
    for (const bad of ['', 'a b', 'x;reboot', 'x|include y', '$(id)', 'x\ny', 'a'.repeat(65), 'x&&y', '../x'])
      expect(() => vsiCommand({ kind: 'MAC', argument: bad })).toThrow('UNSAFE_VSI_NAME');
  });
  it('MAC entra no vocabulário de operações do perfil, mas o perfil de lote atual NÃO o inclui', () => {
    expect(VSI_OPERATION_KINDS).toContain('MAC');
    const base = {
      hostId: 'h',
      endpoint: '192.0.2.1',
      port: 22,
      username: 'u',
      context: null,
      hostKeyPolicy: 'TOFU',
      initialPrompt: '<PE>',
      expectedPrompt: '<PE>',
      routingContext: 'GLOBAL',
      platform: 'VRP_V200',
      firmwareEvidence: 'x',
      vendor: 'HUAWEI',
      disablePagingTemporary: true,
      validFrom: '2026-11-24T00:00:00.000Z',
      expiresAt: '2026-12-01T00:00:00.000Z',
    };
    const six = ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING'];
    expect(parseVsiAccessProfile({ ...base, operations: six }).operations).not.toContain('MAC');
    expect(parseVsiAccessProfile({ ...base, operations: [...six, 'MAC'] }).operations).toContain('MAC');
  });
  it('plataformas homologadas para MAC: S6730 V200 e S6750 YunShan V600', () => {
    expect(isMacPlatform('VRP_V200')).toBe(true);
    expect(isMacPlatform('YUNSHAN_V600')).toBe(true);
    expect(isMacPlatform('NE8000_V800')).toBe(false);
    expect(isMacPlatform(null)).toBe(false);
  });
});

describe('sintaxe por release (segundo capturas reais existentes)', () => {
  const version = (folder: string, file: string) => fixture(folder, file);
  it('S6730 V200R021C00SPC100 (captura real 17/11) = HOMOLOGATED', () => {
    expect(macSyntaxFor(version('likee-3072-mcp-20261117', 'likee-version.txt'))).toEqual({
      release: 'S6730 V200R021C00SPC100',
      status: 'HOMOLOGATED',
    });
  });
  it('S6730 V200R022C00SPC500 (sem captura real do comando) = CANDIDATE', () => {
    expect(macSyntaxFor('VRP (R) software, Version 5.170 (S6730 V200R022C00SPC500)')).toEqual({
      release: 'S6730 V200R022C00SPC500',
      status: 'CANDIDATE',
    });
    expect(macSyntaxFor(fixture('bhe-vta-local-full-20261022', 'version.sanitized.txt')).status).toBe('CANDIDATE');
  });
  it('S6750 YunShan V600R024C00SPC500 (captura real 09/11) = HOMOLOGATED', () => {
    expect(macSyntaxFor(fixture('bhe-vta-remote-20261022', 'r4-retest-version.sanitized.txt'))).toEqual({
      release: 'S6750 V600R024C00SPC500',
      status: 'HOMOLOGATED',
    });
  });
  it('release desconhecida ou sem version = UNKNOWN (nunca assume homologação)', () => {
    expect(macSyntaxFor('Version 9.9 (X1 V1R1)')).toEqual({ release: null, status: 'UNKNOWN' });
    expect(macSyntaxFor(null)).toEqual({ release: null, status: 'UNKNOWN' });
    expect(macSyntaxFor(undefined).status).toBe('UNKNOWN');
  });
});

describe('parser MAC com capturas REAIS (S6750 V600R024 e S6730 V200R022)', () => {
  it('S6750: 2 MACs, AC e Vlanif (Learned-From nao prova AC), idade em segundos, total declarado', () => {
    // AC real desta VSI: Vlanif3066. As portas Eth-Trunk nao comprovam acesso (docs/HOMOLOGACAO_VSI_MCP_VLAN_MAC.md, secao 6).
    const a = analyze('LOCAL', s6750(), undefined, S6750_VSI, ['Vlanif3066']);
    expect(a.table).toMatchObject({ state: 'COLLECTED', declaredTotal: 2, parsedCount: 2, reason: null });
    expect(a.table.entries).toEqual([
      { mac: '14eb-08bf-0001', learnedFrom: 'Eth-Trunk1', source: 'UNKNOWN', type: 'dynamic', ageSeconds: 131161, vlan: null },
      { mac: 'f0a9-511e-0002', learnedFrom: 'Eth-Trunk6', source: 'UNKNOWN', type: 'dynamic', ageSeconds: 131156, vlan: null },
    ]);
    expect(a.table.bySource).toEqual([
      { learnedFrom: 'Eth-Trunk1', source: 'UNKNOWN', count: 1 },
      { learnedFrom: 'Eth-Trunk6', source: 'UNKNOWN', count: 1 },
    ]);
  });
  it('S6730: 127 MACs sem coluna Age ("Total items displayed = 127"), agrupados por Eth-Trunk', () => {
    const a = analyze('REMOTE', s6730(), undefined, S6730_VSI, ['Eth-Trunk17.3072']);
    expect(a.table).toMatchObject({ state: 'COLLECTED', declaredTotal: 127, parsedCount: 127 });
    expect(a.table.entries[0]).toMatchObject({ mac: '00e4-0600-0001', source: 'UNKNOWN', ageSeconds: null });
    expect(a.table.bySource.map((s) => [s.learnedFrom, s.count])).toEqual([
      ['Eth-Trunk1', 125],
      ['Eth-Trunk17', 2],
    ]);
    expect(a.table.entriesCapped).toBe(false);
  });
  it('limita as entradas publicadas, mas conta e compara TODAS', () => {
    const rows = Array.from({ length: MAC_ENTRY_CAP + 20 }, (_, i): [string, string] => [
      `0000-0000-${i.toString(16).padStart(4, '0')}`,
      'GigabitEthernet0/0/1',
    ]);
    const a = analyze('LOCAL', table(rows));
    expect(a.table).toMatchObject({ state: 'COLLECTED', parsedCount: MAC_ENTRY_CAP + 20, entriesCapped: true });
    expect(a.table.entries).toHaveLength(MAC_ENTRY_CAP);
    expect(a.all).toHaveLength(MAC_ENTRY_CAP + 20);
  });
});

describe('situações distintas: nenhuma vira falha de circuito', () => {
  it('tabela vazia (total 0) = EMPTY, sem MAC e sem falha', () => {
    const a = analyze('LOCAL', `<PE>${cmd}\nTotal items displayed = 0\n<PE>`);
    expect(a.table).toMatchObject({ state: 'EMPTY', declaredTotal: 0, parsedCount: 0, entries: [] });
    expect(a.table.message).toMatch(/não indica falha/i);
    expect(macCheck(a.table).status).toBe('OK');
  });
  it.each([
    ['COMMAND_TIMEOUT', 'SSH_DIAGNOSTIC_TIMEOUT', 'TIMEOUT'],
    ['SSH_DIAGNOSTIC_OUTPUT_LIMIT', 'SSH_DIAGNOSTIC_OUTPUT_LIMIT', 'TRUNCATED'],
    ['NOT_HOMOLOGATED', 'NOT_HOMOLOGATED', 'UNSUPPORTED'],
    ['SSH_DIAGNOSTIC_INTERACTION_OR_ERROR', 'SSH_DIAGNOSTIC_INTERACTION_OR_ERROR', 'UNSUPPORTED'],
    ['VALIDATED_COMMAND_PROFILE_REQUIRED', 'VALIDATED_COMMAND_PROFILE_REQUIRED', 'NOT_AUTHORIZED'],
    ['SSH_CREDENTIAL_UNAVAILABLE', 'SSH_CREDENTIAL_UNAVAILABLE', 'ERROR'],
  ])('erro %s -> estado %s', (_n, code, state) => {
    const a = analyze('LOCAL', null, code);
    expect(a.table.state).toBe(state);
    expect(a.table.entries).toEqual([]);
    expect(a.all).toEqual([]);
    // Nunca é FAILED: o check é informativo e não obrigatório (o serviço usa required=false).
    expect(['OK', 'INSUFFICIENT_DATA']).toContain(macCheck(a.table).status);
  });
  it('timeout, vazio, não autorizado e truncado têm estados e motivos diferentes entre si', () => {
    const states = [
      analyze('LOCAL', null, 'SSH_DIAGNOSTIC_TIMEOUT'),
      analyze('LOCAL', `<PE>${cmd}\nTotal items displayed = 0\n<PE>`),
      analyze('LOCAL', null, 'VALIDATED_COMMAND_PROFILE_REQUIRED'),
      analyze('LOCAL', table([['0011-2233-4455', 'GE0/0/1']], 5)),
    ].map((a) => a.table.state);
    expect(new Set(states).size).toBe(4);
    expect(states).toEqual(['TIMEOUT', 'EMPTY', 'NOT_AUTHORIZED', 'TRUNCATED']);
  });
  it('paginação (More) = TRUNCATED e a tabela parcial não entra na comparação', () => {
    const a = analyze('LOCAL', `${table([['0011-2233-4455', 'GE0/0/1']], 1)}\n  ---- More ----`);
    expect(a.table).toMatchObject({ state: 'TRUNCATED', reason: 'MAC_PAGED' });
    expect(a.all).toEqual([]);
  });
  it('total declarado diferente das linhas = TRUNCATED/MAC_TOTAL_MISMATCH, preserva as linhas lidas', () => {
    const a = analyze('LOCAL', table([['0011-2233-4455', 'GE0/0/1']], 9));
    expect(a.table).toMatchObject({ state: 'TRUNCATED', reason: 'MAC_TOTAL_MISMATCH', parsedCount: 1, declaredTotal: 9 });
    expect(a.table.entries).toHaveLength(1);
    expect(a.all).toEqual([]);
  });
  it('linhas de OUTRA VSI = ERROR/MAC_OUT_OF_SCOPE (não é a tabela desta VSI)', () => {
    const a = analyze('LOCAL', table([['0011-2233-4455', 'GE0/0/1']], 1, 'OUTRA-VSI'));
    expect(a.table).toMatchObject({ state: 'ERROR', reason: 'MAC_OUT_OF_SCOPE' });
    expect(a.all).toEqual([]);
  });
  it('sintaxe rejeitada pelo equipamento = UNSUPPORTED', () => {
    const a = analyze('LOCAL', `<PE>${cmd}\n                                 ^\nError: Unrecognized command found at '^' position.\n<PE>`);
    expect(a.table).toMatchObject({ state: 'UNSUPPORTED', reason: 'DEVICE_REJECTED_COMMAND' });
  });
  it('saída irreconhecível = ERROR/MAC_FORMAT_UNRECOGNIZED', () => {
    expect(analyze('LOCAL', '<PE>\nalgo diferente\n<PE>').table).toMatchObject({
      state: 'ERROR',
      reason: 'MAC_FORMAT_UNRECOGNIZED',
    });
  });
  it('estados sem comando enviado (NOT_RUN/NOT_AUTHORIZED) não têm comando nem entradas', () => {
    const a = macNotExecuted({ ...id('REMOTE') }, 'NOT_RUN', 'TIME_BUDGET');
    expect(a.table).toMatchObject({ state: 'NOT_RUN', reason: 'TIME_BUDGET', command: null, entries: [] });
    expect(macNotExecuted({ ...id('LOCAL') }, 'NOT_AUTHORIZED', 'PROFILE_LACKS_MAC').table.message).toMatch(/ADMIN/);
  });
});

describe('correlação entre os dois PEs sem inventar origem ou direção', () => {
  const loopbacks = { local: LOCAL_LB, remote: REMOTE_LB };
  it('AC no local e PW (peer = loopback local) no remoto é consistente; não afirma direção', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1'], ['0011-2233-4466', 'Eth-Trunk1']]));
    const remote = analyze('REMOTE', table([['0011-2233-4455', LOCAL_LB], ['0011-2233-4477', 'GigabitEthernet0/0/2']]));
    const c = compareMacTables(local, remote, loopbacks);
    expect(c).toMatchObject({ state: 'COMPARED', common: 1, onlyLocal: 1, onlyRemote: 1, inconsistencies: [] });
    expect(c.commonEntries).toEqual([
      {
        mac: '0011-2233-4455',
        local: { learnedFrom: 'Eth-Trunk1', source: 'AC' },
        remote: { learnedFrom: LOCAL_LB, source: 'PW' },
        relation: 'AC_LOCAL_PW_REMOTE',
      },
    ]);
    expect(c.notes.join(' ')).toMatch(/não infere a direção/);
    expect(c.notes.join(' ')).toMatch(/apenas um PE não é falha/);
  });
  it('simétrico: PW no local (peer = loopback remoto) e AC no remoto', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', REMOTE_LB]]));
    const remote = analyze('REMOTE', table([['0011-2233-4455', 'Eth-Trunk3']]));
    expect(compareMacTables(local, remote, loopbacks).commonEntries[0]!.relation).toBe('PW_LOCAL_AC_REMOTE');
  });
  it('PW sem IP de peer comparável não vira relação inventada (PW_PEER_NOT_VERIFIED)', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1']]));
    const remote = analyze('REMOTE', table([['0011-2233-4455', 'pw1']]));
    const c = compareMacTables(local, remote, loopbacks);
    expect(c.commonEntries[0]!.relation).toBe('PW_PEER_NOT_VERIFIED');
    expect(c.inconsistencies).toEqual([]);
  });
  it('loopback desconhecida: não confirma o peer', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1']]));
    const remote = analyze('REMOTE', table([['0011-2233-4455', LOCAL_LB]]));
    expect(compareMacTables(local, remote, { local: null, remote: null }).commonEntries[0]!.relation).toBe('PW_PEER_NOT_VERIFIED');
  });
  it('inconsistências: mesmo MAC em AC nos dois PEs, em PW nos dois, e PW cujo peer não é o outro PE', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1'], ['0011-2233-4466', '10.9.9.9'], ['0011-2233-4477', 'Eth-Trunk2']]));
    const remote = analyze('REMOTE', table([['0011-2233-4455', 'GigabitEthernet0/0/9'], ['0011-2233-4466', '10.8.8.8'], ['0011-2233-4477', '10.7.7.7']]));
    const c = compareMacTables(local, remote, loopbacks);
    expect(c.inconsistencies.map((i) => i.code).sort()).toEqual(['MAC_BOTH_AC', 'MAC_BOTH_PW', 'MAC_PW_PEER_MISMATCH']);
    expect(c.inconsistencies.find((i) => i.code === 'MAC_BOTH_AC')!.message).toMatch(/não informa a direção/);
  });
  it('só compara tabelas COMPLETAS: truncada/timeout/não autorizada => PARTIAL ou NOT_AVAILABLE, sem concluir pela ausência', () => {
    const ok = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1']]));
    const timeout = analyze('REMOTE', null, 'SSH_DIAGNOSTIC_TIMEOUT');
    const naut = analyze('REMOTE', null, 'VALIDATED_COMMAND_PROFILE_REQUIRED');
    const trunc = analyze('REMOTE', table([['0011-2233-4455', LOCAL_LB]], 10));
    for (const bad of [timeout, naut, trunc]) {
      const c = compareMacTables(ok, bad, loopbacks);
      expect(c).toMatchObject({ state: 'PARTIAL', common: 0, onlyLocal: 0, onlyRemote: 0, commonEntries: [], inconsistencies: [] });
    }
    expect(compareMacTables(timeout, naut, loopbacks).state).toBe('NOT_AVAILABLE');
    expect(compareMacTables(ok, null, loopbacks).state).toBe('PARTIAL');
  });
  it('tabela vazia de um lado e cheia do outro é comparação completa, sem inconsistência', () => {
    const local = analyze('LOCAL', `<PE>${cmd}\nTotal items displayed = 0\n<PE>`);
    const remote = analyze('REMOTE', table([['0011-2233-4455', LOCAL_LB]]));
    expect(compareMacTables(local, remote, loopbacks)).toMatchObject({ state: 'COMPARED', common: 0, onlyRemote: 1, inconsistencies: [] });
  });
  it('compara com as entradas completas mesmo quando a lista publicada é limitada', () => {
    const rows = Array.from({ length: MAC_ENTRY_CAP + 5 }, (_, i): [string, string] => [
      `0000-0000-${i.toString(16).padStart(4, '0')}`,
      'Eth-Trunk1',
    ]);
    const local = analyze('LOCAL', table(rows));
    const last = rows.at(-1)![0];
    const remote = analyze('REMOTE', table([[last, LOCAL_LB]]));
    const c = compareMacTables(local, remote, loopbacks);
    expect(local.table.entriesCapped).toBe(true);
    expect(c.common).toBe(1);
    expect(c.commonEntries[0]!.relation).toBe('AC_LOCAL_PW_REMOTE');
    expect(c.notes.join(' ')).toMatch(/TODAS as entradas/);
  });
});

describe('origem AC exige o AC observado na VSI (regressao: captura real do S6730, AC Eth-Trunk17.3072 com PW up)', () => {
  it('125 MACs em Eth-Trunk1 ficam NAO CLASSIFICADOS; so os 2 em Eth-Trunk17 (pai do AC) contam como AC', () => {
    const a = analyze('LOCAL', s6730(), undefined, S6730_VSI, ['Eth-Trunk17.3072']);
    expect(a.table.bySource).toEqual([
      { learnedFrom: 'Eth-Trunk1', source: 'UNKNOWN', count: 125 },
      { learnedFrom: 'Eth-Trunk17', source: 'AC', count: 2 },
    ]);
    expect(a.table.message).toContain('2 em AC');
    expect(a.table.message).toContain('125 de origem não classificada');
    expect(a.table.message).toMatch(/saída do túnel do PW/);
  });
  it('sem AC observado nesta execucao, nenhuma interface e presumida AC', () => {
    const a = analyzeMacCapture({ ...id('LOCAL'), vsiName: S6730_VSI, command: cmd, stdout: s6730() });
    expect(new Set(a.all.map((e) => e.source))).toEqual(new Set(['UNKNOWN']));
  });
  it('MAC remoto exibido na interface de saida do tunel NAO vira "AC nos dois PEs" (falso alarme de loop)', () => {
    const local = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1']]), undefined, VSI, ['Eth-Trunk17.3072']);
    const remote = analyze('REMOTE', table([['0011-2233-4455', 'GigabitEthernet0/0/2']]), undefined, VSI, ['GigabitEthernet0/0/2.100']);
    const c = compareMacTables(local, remote, { local: LOCAL_LB, remote: REMOTE_LB });
    expect(c).toMatchObject({ state: 'COMPARED', common: 1, inconsistencies: [] });
    expect(c.commonEntries[0]!.relation).toBe('UNKNOWN_SOURCE');
    expect(c.notes.join(' ')).toMatch(/não classificad/);
  });
  it('aceita o proprio AC, a interface pai/filha e a abreviacao da tabela (GE/XGE); nao casa por prefixo de texto', () => {
    const rows = table([
      ['0000-0000-0001', 'GE0/0/1'],
      ['0000-0000-0002', 'GE0/0/10'],
      ['0000-0000-0003', 'XGE0/0/2'],
      ['0000-0000-0004', 'Eth-Trunk5.200'],
      ['0000-0000-0005', 'Eth-Trunk50'],
    ]);
    const a = analyze('LOCAL', rows, undefined, VSI, ['GigabitEthernet0/0/1.100', 'XGigabitEthernet0/0/2', 'Eth-Trunk5']);
    expect(a.all.map((e) => [e.learnedFrom, e.source])).toEqual([
      ['GE0/0/1', 'AC'],
      ['GE0/0/10', 'UNKNOWN'],
      ['XGE0/0/2', 'AC'],
      ['Eth-Trunk5.200', 'AC'],
      ['Eth-Trunk50', 'UNKNOWN'],
    ]);
  });
});

describe('completude exige evidencia do equipamento (nunca vazia/completa por palpite)', () => {
  it('linhas sem a linha de total = TRUNCATED/MAC_TOTAL_MISSING e fora da comparacao', () => {
    const cut = table([['0011-2233-4455', 'Eth-Trunk1']]).replace('\nTotal items displayed = 1', '');
    const a = analyze('LOCAL', cut);
    expect(a.table).toMatchObject({ state: 'TRUNCATED', reason: 'MAC_TOTAL_MISSING', declaredTotal: null, parsedCount: 1 });
    expect(a.all).toEqual([]);
  });
  it.each([
    ['palavra Total sem o total de itens', 'Total: 5'],
    ['"not found"', 'Info: The VSI was not found.'],
    ['contagem que termina em zero ("10 MAC")', '10 MAC address entries'],
    ['"No MAC" em texto livre, sem total', 'Info: No MAC address entry.'],
  ])('resposta inesperada com %s = formato nao reconhecido, nunca VAZIA', (_label, body) => {
    const a = analyze('LOCAL', `<PE>${cmd}\n${body}\n<PE>`);
    expect(a.table).toMatchObject({ state: 'ERROR', reason: 'MAC_FORMAT_UNRECOGNIZED', entries: [] });
    expect(macCheck(a.table).status).toBe('INSUFFICIENT_DATA');
  });
  it.each([
    ['VLAN', '1041/-/-'],
    ['bridge-domain', '-/-/10'],
    ['coluna desconhecida', '1041'],
  ])('linha de %s numa consulta por VSI = ERROR/MAC_OUT_OF_SCOPE', (_label, column) => {
    const a = analyze('LOCAL', table([['0011-2233-4455', 'Eth-Trunk1']]).replace(`-/${VSI}/-`, column));
    expect(a.table).toMatchObject({ state: 'ERROR', reason: 'MAC_OUT_OF_SCOPE' });
    expect(a.all).toEqual([]);
  });
  it('erro de CLI/paginacao: a mensagem cita sintaxe, permissao e paginacao sem afirmar qual foi', () => {
    const a = analyze('LOCAL', null, 'SSH_DIAGNOSTIC_INTERACTION_OR_ERROR');
    expect(a.table.message).toMatch(/sintaxe/);
    expect(a.table.message).toMatch(/permissão/);
    expect(a.table.message).toMatch(/paginou/);
    expect(a.table.message).toMatch(/Não se conclui nada sobre o circuito/);
  });
});
