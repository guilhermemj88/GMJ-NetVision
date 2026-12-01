import { describe, expect, it } from 'vitest';
import { JUNIPER_DDOS_LIBERAR_COMMAND } from '@gmj/shared';
import {
  DDOS_LIBERAR_COLUMNS_OUTPUT,
  DDOS_LIBERAR_PIPE_FRAMED_OUTPUT,
  DDOS_LIBERAR_PIPE_OUTPUT,
  DDOS_LIBERAR_REAL_EMPTY_OUTPUT,
  DDOS_LIBERAR_REAL_OUTPUT,
  DDOS_LIBERAR_REAL_ROWS,
  OPERATOR_ROWS,
} from './juniper-ddos-liberar.fixtures';
import {
  DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
  assertDdosLiberarCommand,
  buildDdosLiberarChecksumCommand,
  parseDdosLiberarOutput,
  parseJunosSha256,
} from './juniper-ddos-liberar-parser';

describe('ddos_liberar: parser das quatro colunas', () => {
  it.each([
    ['pipes', DDOS_LIBERAR_PIPE_OUTPUT, 'PIPE'],
    ['pipes com moldura, CRLF e SITUAÇÃO acentuado', DDOS_LIBERAR_PIPE_FRAMED_OUTPUT, 'PIPE'],
    ['colunas alinhadas', DDOS_LIBERAR_COLUMNS_OUTPUT, 'COLUMNS'],
  ] as const)('%s: devolve os 3 clientes com os valores exatamente como recebidos', (_name, output, layout) => {
    const parsed = parseDdosLiberarOutput(output);
    expect(parsed.status).toBe('PARSED');
    expect(parsed.layout).toBe(layout);
    expect(parsed.rows).toEqual(OPERATOR_ROWS);
    expect(parsed.unparsedLines).toEqual([]);
  });

  it('formato REAL do script revisado: colunas de largura fixa, valores com espaço e campos na largura cheia', () => {
    const parsed = parseDdosLiberarOutput(DDOS_LIBERAR_REAL_OUTPUT);
    expect(parsed.status).toBe('PARSED');
    expect(parsed.layout).toBe('COLUMNS');
    expect(parsed.rows).toEqual(DDOS_LIBERAR_REAL_ROWS);
    expect(parsed.unparsedLines).toEqual([]);
    // O rodapé do script fica preservado como texto, sem virar ação no NetVision.
    expect(parsed.otherLines).toEqual(['Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>']);
  });

  it('formato REAL sem clientes: "Nenhum cliente cadastrado." é EMPTY, sem linha não interpretada', () => {
    const parsed = parseDdosLiberarOutput(DDOS_LIBERAR_REAL_EMPTY_OUTPUT);
    expect(parsed.status).toBe('EMPTY');
    expect(parsed.complete).toBe(true);
    expect(parsed.rows).toEqual([]);
    expect(parsed.unparsedLines).toEqual([]);
    expect(parsed.otherLines).toEqual([
      'Nenhum cliente cadastrado.',
      'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>',
    ]);
  });

  it('não traduz nem interpreta valores: `normal`, `desviar`, `observar` continuam literais', () => {
    const parsed = parseDdosLiberarOutput(DDOS_LIBERAR_PIPE_OUTPUT);
    expect(parsed.rows.map((row) => row.situacao)).toEqual(['normal', 'normal', 'normal']);
    expect(parsed.rows.map((row) => row.modo)).toEqual(['desviar', 'desviar', 'observar']);
    // Nenhum campo derivado (ex.: "sem ataque", "atacado", booleano) é acrescentado.
    for (const row of parsed.rows) expect(Object.keys(row).sort()).toEqual(['cliente', 'interface', 'modo', 'situacao']);
  });

  it('preserva maiúsculas/minúsculas e valores desconhecidos sem normalizar', () => {
    const parsed = parseDdosLiberarOutput(
      ['CLIENTE | INTERFACE | MODO | SITUACAO', 'Cliente-X | AE0.10 | DESVIAR | Mitigando (x2)'].join('\n'),
    );
    expect(parsed.rows).toEqual([
      { cliente: 'Cliente-X', interface: 'AE0.10', modo: 'DESVIAR', situacao: 'Mitigando (x2)' },
    ]);
  });

  it('texto de uso depois da tabela fica em otherLines (preservado, nunca vira cliente)', () => {
    const parsed = parseDdosLiberarOutput(DDOS_LIBERAR_PIPE_FRAMED_OUTPUT);
    expect(parsed.otherLines).toEqual(['Uso: op ddos_liberar.py cliente <NOME>']);
  });

  it('linha da tabela com nº de colunas errado vai para unparsedLines (não é descartada nem adivinhada)', () => {
    const parsed = parseDdosLiberarOutput(
      ['CLIENTE | INTERFACE | MODO | SITUACAO', 'CETRO | ae0.3530 | desviar | normal', 'QUEBRADO | ae0.1 | desviar'].join('\n'),
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.unparsedLines).toEqual(['QUEBRADO | ae0.1 | desviar']);
  });

  it('colunas: cliente com espaço simples no nome é preservado (separação por 2+ espaços)', () => {
    const parsed = parseDdosLiberarOutput(
      ['CLIENTE       INTERFACE   MODO      SITUACAO', 'REDE ALFA     ae0.10      desviar   normal'].join('\n'),
    );
    expect(parsed.rows).toEqual([{ cliente: 'REDE ALFA', interface: 'ae0.10', modo: 'desviar', situacao: 'normal' }]);
  });

  it('complete: só quando a última linha do script chegou; qualquer corte deixa a saída incompleta', () => {
    const full = DDOS_LIBERAR_REAL_OUTPUT;
    expect(parseDdosLiberarOutput(full).complete).toBe(true);
    expect(parseDdosLiberarOutput(full.replace(/\n/g, '\r\n')).complete).toBe(true);
    // corta em CADA posição antes do fim do rodapé: nunca pode parecer completa
    const end = full.trimEnd().length;
    for (let cut = 0; cut < end; cut++) expect(parseDdosLiberarOutput(full.slice(0, cut)).complete).toBe(false);
    const empty = DDOS_LIBERAR_REAL_EMPTY_OUTPUT;
    for (let cut = 0; cut < empty.trimEnd().length; cut++) expect(parseDdosLiberarOutput(empty.slice(0, cut)).complete).toBe(false);
    // rodapé sem nenhuma linha e sem "Nenhum cliente cadastrado." não prova lista vazia
    expect(parseDdosLiberarOutput('CLIENTE INTERFACE MODO SITUACAO\n\nPara tirar da mitigacao: op ddos_liberar cliente <CLIENTE>\n').complete).toBe(false);
  });

  it('cabeçalho presente e nenhuma linha: EMPTY', () => {
    expect(parseDdosLiberarOutput('CLIENTE | INTERFACE | MODO | SITUACAO\n').status).toBe('EMPTY');
  });

  it('sem cabeçalho: UNRECOGNIZED e nenhuma linha extraída (nada inferido)', () => {
    const parsed = parseDdosLiberarOutput('CETRO ae0.3530 desviar normal\nalgo inesperado\n');
    expect(parsed.status).toBe('UNRECOGNIZED');
    expect(parsed.rows).toEqual([]);
    expect(parsed.otherLines).toEqual(['CETRO ae0.3530 desviar normal', 'algo inesperado']);
  });

  it('cabeçalho em outra ordem não é aceito', () => {
    expect(parseDdosLiberarOutput('INTERFACE | CLIENTE | MODO | SITUACAO\nae0.1 | X | a | b').status).toBe('UNRECOGNIZED');
  });

  it.each([
    'error: invalid command: ddos_liberar.py',
    'error: syntax error, expecting <command>: op',
    'Traceback (most recent call last):\n  File "/var/db/scripts/op/ddos_liberar.py", line 3',
  ])('erro do equipamento/script: COMMAND_ERROR (%s)', (output) => {
    const parsed = parseDdosLiberarOutput(output);
    expect(parsed.status).toBe('COMMAND_ERROR');
    expect(parsed.rows).toEqual([]);
    expect(parsed.errorText).toBeTruthy();
  });

  it('sequências ANSI são removidas antes da leitura', () => {
    const parsed = parseDdosLiberarOutput('\u001b[1mCLIENTE | INTERFACE | MODO | SITUACAO\u001b[0m\nCETRO | ae0.3530 | desviar | normal');
    expect(parsed.rows).toEqual([OPERATOR_ROWS[0]]);
  });
});

describe('ddos_liberar: allowlist de comandos (somente leitura)', () => {
  it('a única chamada do script é `op ddos_liberar.py` sem argumentos', () => {
    expect(JUNIPER_DDOS_LIBERAR_COMMAND).toBe('op ddos_liberar.py');
    expect(() => assertDdosLiberarCommand('op ddos_liberar.py')).not.toThrow();
  });

  it('checksum do script no caminho padrão é aceito', () => {
    const command = buildDdosLiberarChecksumCommand(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH);
    expect(command).toBe('file checksum sha-256 /var/db/scripts/op/ddos_liberar.py');
    expect(() => assertDdosLiberarCommand(command)).not.toThrow();
  });

  it.each([
    'op ddos_liberar.py cliente CETRO',
    'op ddos_liberar cliente CETRO',
    'op ddos_liberar.py cliente',
    'op ddos_liberar',
    'op ddos_liberar.py ',
    ' op ddos_liberar.py',
    'op ddos_liberar.py | no-more',
    'op ddos_liberar.py; op ddos_liberar.py cliente CETRO',
    'op ddos_liberar.py\ncliente CETRO',
    'op ddos_liberar.py\r',
    'OP DDOS_LIBERAR.PY',
    'op url /tmp/ddos_liberar.py',
    'op invoke-debugger cli ddos_liberar.py',
    'file checksum sha-256 /var/db/scripts/op/outro.py',
    'file checksum sha-256 /var/db/scripts/op/ddos_liberar.py; op ddos_liberar.py cliente X',
    'file show /var/db/scripts/op/ddos_liberar.py',
    'file delete /var/db/scripts/op/ddos_liberar.py',
    'configure',
    'show route',
  ])('recusa: %j', (command) => {
    expect(() => assertDdosLiberarCommand(command)).toThrow();
  });

  it.each(['/tmp/ddos_liberar.py', '/var/db/scripts/op/../op/ddos_liberar.py', 'ddos_liberar.py'])(
    'caminho de script fora da allowlist: %s',
    (path) => {
      expect(() => buildDdosLiberarChecksumCommand(path)).toThrow();
    },
  );

  it('lê o SHA-256 da saída do Junos somente para o caminho pedido', () => {
    const sha = 'B'.repeat(64);
    const path = DEFAULT_DDOS_LIBERAR_SCRIPT_PATH;
    expect(parseJunosSha256(`SHA256 (${path}) = ${sha}\r\n`, path)).toBe('b'.repeat(64));
    expect(parseJunosSha256(`SHA256 (/var/db/scripts/op/outro.py) = ${sha}\n`, path)).toBeNull();
    expect(parseJunosSha256('error: could not resolve file\n', path)).toBeNull();
  });
});
