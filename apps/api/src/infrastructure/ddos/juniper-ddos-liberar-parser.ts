import {
  JUNIPER_DDOS_LIBERAR_COMMAND,
  type JuniperDdosLiberarParseResult,
  type JuniperDdosLiberarRow,
} from '@gmj/shared';

/**
 * Comandos do script `ddos_liberar.py` (Juniper) — ALLOWLIST FECHADA.
 *
 * Só existem dois comandos que este módulo envia ao equipamento:
 *
 *  1. `file checksum sha-256 <caminho do script>` — calcula o hash do arquivo
 *     (somente leitura) para provar que o script no equipamento é a MESMA
 *     versão cujo conteúdo foi revisado;
 *  2. `op ddos_liberar.py` — exatamente isto, sem argumento algum.
 *
 * A forma com argumento (`op ddos_liberar.py cliente <nome>`, que retira o
 * cliente da mitigação) não tem construtor, não passa na allowlist e não é
 * aceita por nenhuma rota.
 */

export class JuniperDdosLiberarCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JuniperDdosLiberarCommandError';
  }
}

/** Caminhos aceitos para o script (só o nome exato, em diretórios de op script do Junos). */
const SCRIPT_PATH = /^\/(?:var\/db|var\/run|config)\/scripts\/op\/ddos_liberar\.py$/;

export const DEFAULT_DDOS_LIBERAR_SCRIPT_PATH = '/var/db/scripts/op/ddos_liberar.py';

/**
 * SHA-256 da ÚNICA versão do script cujo conteúdo foi revisado (lida no MX204 em
 * 24/11/2026 com `file show` + `file checksum`): sem argumentos, só `get_config`
 * e `print`. Outra versão exige nova revisão E nova release — a variável de
 * ambiente precisa ser igual a este valor.
 */
export const REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256 =
  '84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b';

export function assertDdosLiberarScriptPath(path: string): string {
  if (!SCRIPT_PATH.test(path)) {
    throw new JuniperDdosLiberarCommandError('Caminho do script ddos_liberar.py fora da allowlist');
  }
  return path;
}

export function buildDdosLiberarChecksumCommand(scriptPath: string): string {
  return `file checksum sha-256 ${assertDdosLiberarScriptPath(scriptPath)}`;
}

/**
 * Valida um comando ANTES de ele sair pelo canal SSH. Igualdade exata: nada de
 * prefixo, sufixo, pipe, `;`, quebra de linha ou argumento.
 */
export function assertDdosLiberarCommand(command: string): void {
  if (command === JUNIPER_DDOS_LIBERAR_COMMAND) return;
  const checksum = /^file checksum sha-256 (\S+)$/.exec(command);
  if (checksum && SCRIPT_PATH.test(checksum[1]!)) return;
  throw new JuniperDdosLiberarCommandError('Comando fora da allowlist do ddos_liberar (somente leitura)');
}

/** Extrai o SHA-256 da saída de `file checksum sha-256` (`SHA256 (<arq>) = <hex>`). */
export function parseJunosSha256(output: string, scriptPath: string): string | null {
  const text = clean(output);
  for (const line of text.split('\n')) {
    const match = /^\s*SHA256\s*\((.+)\)\s*=\s*([0-9a-fA-F]{64})\s*$/.exec(line);
    if (match && match[1]!.trim() === scriptPath) return match[2]!.toLowerCase();
  }
  return null;
}

// ---------------------------------------------------------------------------
// Parser da tabela CLIENTE | INTERFACE | MODO | SITUACAO
// ---------------------------------------------------------------------------

const HEADER_TOKENS = ['CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'] as const;

/** Remove sequências de controle de terminal e normaliza fim de linha. */
function clean(output: string): string {
  return output
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n');
}

function normalizeToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toUpperCase();
}

function isSeparatorLine(line: string): boolean {
  return /^[\s\-=+|:_*]+$/.test(line) && /[-=_*]/.test(line);
}

function splitPipeCells(line: string): string[] {
  const cells = line.split('|');
  if (cells.length > 0 && cells[0]!.trim() === '') cells.shift();
  if (cells.length > 0 && cells[cells.length - 1]!.trim() === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

function headerLayout(line: string): { layout: 'PIPE' | 'COLUMNS'; offsets: number[] } | null {
  if (line.includes('|')) {
    const cells = splitPipeCells(line).map(normalizeToken);
    if (cells.length === 4 && cells.every((cell, index) => cell === HEADER_TOKENS[index])) {
      return { layout: 'PIPE', offsets: [] };
    }
    return null;
  }
  const tokens = [...line.matchAll(/\S+/g)];
  if (tokens.length !== 4) return null;
  if (!tokens.every((token, index) => normalizeToken(token[0]) === HEADER_TOKENS[index])) return null;
  return { layout: 'COLUMNS', offsets: tokens.map((token) => token.index!) };
}

function rowFromCells(cells: readonly string[]): JuniperDdosLiberarRow | null {
  if (cells.length !== 4) return null;
  const [cliente, iface, modo, situacao] = cells as [string, string, string, string];
  if (!cliente || !iface) return null;
  return { cliente, interface: iface, modo, situacao };
}

/** Linhas alinhadas por coluna: 2+ espaços/TAB separam; senão, as posições do cabeçalho. */
function columnRow(line: string, offsets: readonly number[]): JuniperDdosLiberarRow | null {
  const bySpacing = line.trim().split(/\s{2,}|\t+/);
  const spaced = rowFromCells(bySpacing.map((cell) => cell.trim()));
  if (spaced) return spaced;
  // Posições do cabeçalho: cada coluna precisa começar depois de um espaço.
  for (const offset of offsets.slice(1)) {
    if (offset >= line.length || !/\s/.test(line[offset - 1] ?? '')) return null;
  }
  const cells = offsets.map((start, index) =>
    line.slice(start, offsets[index + 1] ?? undefined).trim(),
  );
  if (cells.some((cell) => cell === '' || /\s{2,}/.test(cell))) return null;
  return rowFromCells(cells);
}

const ERROR_LINE = /^\s*(?:error:|Traceback \(most recent call last\))/i;
const NO_CLIENTS_LINE = /^\s*Nenhum cliente cadastrado\.\s*$/;
/** ÚLTIMA linha que `mostrar()` imprime (script revisado 84b35f1b…): prova de que a saída não foi cortada. */
const LAST_LINE = /^\s*Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>\s*$/;

/**
 * Lê a saída de `op ddos_liberar.py`.
 *
 * Regras:
 *  - os valores das colunas são devolvidos como vieram (apenas `trim`);
 *  - nenhum valor é traduzido ou interpretado (`normal` continua `normal`);
 *  - sem o cabeçalho exato das quatro colunas, NADA é extraído (`UNRECOGNIZED`);
 *  - toda linha que não virou cliente fica preservada (`unparsedLines`/`otherLines`).
 */
export function parseDdosLiberarOutput(output: string): JuniperDdosLiberarParseResult {
  const lines = clean(output).split('\n');
  const rows: JuniperDdosLiberarRow[] = [];
  const unparsedLines: string[] = [];
  const otherLines: string[] = [];
  let header: ReturnType<typeof headerLayout> = null;
  let tableEnded = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (!header) {
      header = headerLayout(line);
      if (!header && line.trim() !== '' && !isSeparatorLine(line)) otherLines.push(line);
      continue;
    }
    if (tableEnded) {
      if (line.trim() !== '' && !isSeparatorLine(line)) otherLines.push(line);
      continue;
    }
    if (line.trim() === '') {
      if (rows.length > 0 || unparsedLines.length > 0) tableEnded = true;
      continue;
    }
    if (isSeparatorLine(line)) continue;
    // Mensagem literal do script quando não há cliente: não é linha de tabela.
    if (rows.length === 0 && NO_CLIENTS_LINE.test(line)) {
      tableEnded = true;
      otherLines.push(line);
      continue;
    }

    if (header.layout === 'PIPE') {
      if (!line.includes('|')) {
        tableEnded = true;
        otherLines.push(line);
        continue;
      }
      const row = rowFromCells(splitPipeCells(line));
      if (row) rows.push(row);
      else unparsedLines.push(line);
      continue;
    }

    const row = columnRow(line, header.offsets);
    if (row) rows.push(row);
    else unparsedLines.push(line);
  }

  if (!header) {
    const errorLine = otherLines.find((line) => ERROR_LINE.test(line)) ?? null;
    return {
      status: errorLine ? 'COMMAND_ERROR' : 'UNRECOGNIZED',
      rows: [],
      unparsedLines: [],
      otherLines,
      layout: null,
      errorText: errorLine ? errorLine.trim().slice(0, 500) : null,
      complete: false,
    };
  }

  return {
    status: rows.length > 0 ? 'PARSED' : 'EMPTY',
    rows,
    unparsedLines,
    otherLines,
    layout: header.layout,
    errorText: null,
    complete:
      unparsedLines.length === 0 &&
      otherLines.some((line) => LAST_LINE.test(line)) &&
      (rows.length > 0 || otherLines.some((line) => NO_CLIENTS_LINE.test(line))),
  };
}
