import { REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256 } from './juniper-ddos-liberar-parser';

/**
 * Fixtures do `op ddos_liberar.py` (BHE-VTA-MX204-BGP-01).
 *
 * ATENÇÃO: as linhas de cliente vêm da saída informada pelo operador
 * (CETRO / SUPERNET / TITAMNET). O formato EXATO (pipes x colunas alinhadas,
 * linhas de separação, texto de uso) ainda NÃO foi capturado do equipamento —
 * por isso o parser é testado nos dois formatos plausíveis e recusa o resto.
 * Substituir/acrescentar a captura real quando houver a primeira coleta autorizada.
 */

export const OPERATOR_ROWS = [
  { cliente: 'CETRO', interface: 'ae0.3530', modo: 'desviar', situacao: 'normal' },
  { cliente: 'SUPERNET', interface: 'ae0.3078', modo: 'desviar', situacao: 'normal' },
  { cliente: 'TITAMNET', interface: 'ae0.3505', modo: 'observar', situacao: 'normal' },
] as const;

/** Tabela com separador `|`, como o operador a descreveu. */
export const DDOS_LIBERAR_PIPE_OUTPUT = [
  'CLIENTE | INTERFACE | MODO | SITUACAO',
  'CETRO | ae0.3530 | desviar | normal',
  'SUPERNET | ae0.3078 | desviar | normal',
  'TITAMNET | ae0.3505 | observar | normal',
  '',
].join('\n');

/** Variante com moldura e linha de separação, CRLF e texto de uso ao final. */
export const DDOS_LIBERAR_PIPE_FRAMED_OUTPUT = [
  '',
  '+----------+-----------+----------+----------+',
  '| CLIENTE  | INTERFACE | MODO     | SITUAÇÃO |',
  '+----------+-----------+----------+----------+',
  '| CETRO    | ae0.3530  | desviar  | normal   |',
  '| SUPERNET | ae0.3078  | desviar  | normal   |',
  '| TITAMNET | ae0.3505  | observar | normal   |',
  '+----------+-----------+----------+----------+',
  '',
  'Uso: op ddos_liberar.py cliente <NOME>',
  '',
].join('\r\n');

/** Colunas alinhadas por espaço (formato comum de `print` com largura fixa). */
export const DDOS_LIBERAR_COLUMNS_OUTPUT = [
  'CLIENTE     INTERFACE    MODO       SITUACAO',
  '----------  -----------  ---------  --------',
  'CETRO       ae0.3530     desviar    normal',
  'SUPERNET    ae0.3078     desviar    normal',
  'TITAMNET    ae0.3505     observar   normal',
  '',
].join('\n');

/**
 * Formato REAL, reproduzindo `mostrar()` do script revisado
 * (SHA-256 84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b, lido no MX204 em 24/11/2026):
 *   print(f"{'CLIENTE':<20} {'INTERFACE':<12} {'MODO':<11} SITUACAO")
 *   print(f"{nome:<20} {ifname:<12} {modo:<11} {situacao}")
 * `padEnd` equivale a `:<N` do Python para texto ASCII.
 */
function scriptLine(cliente: string, iface: string, modo: string, situacao: string): string {
  return `${cliente.padEnd(20)} ${iface.padEnd(12)} ${modo.padEnd(11)} ${situacao}`;
}
const SCRIPT_FOOTER = ['', 'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>'];

/** Clientes do operador + casos que o script produz: desviado, desativado (largura cheia), "sem macro". */
export const DDOS_LIBERAR_REAL_OUTPUT = [
  scriptLine('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'),
  scriptLine('CETRO', 'ae0.3530', 'desviar', 'normal'),
  scriptLine('SUPERNET', 'ae0.3078', 'desviar', 'DESVIADO (mitigacao)'),
  scriptLine('TITAMNET', 'ae0.3505', 'observar', 'normal'),
  scriptLine('VINTE-CARACTERES-ABC', 'xe-0/1/0.100', 'desativado', 'normal'),
  scriptLine('ORFAO', '-', 'sem macro', 'DESVIADO (mitigacao)'),
  ...SCRIPT_FOOTER,
  '',
].join('\n');

export const DDOS_LIBERAR_REAL_ROWS = [
  { cliente: 'CETRO', interface: 'ae0.3530', modo: 'desviar', situacao: 'normal' },
  { cliente: 'SUPERNET', interface: 'ae0.3078', modo: 'desviar', situacao: 'DESVIADO (mitigacao)' },
  { cliente: 'TITAMNET', interface: 'ae0.3505', modo: 'observar', situacao: 'normal' },
  { cliente: 'VINTE-CARACTERES-ABC', interface: 'xe-0/1/0.100', modo: 'desativado', situacao: 'normal' },
  { cliente: 'ORFAO', interface: '-', modo: 'sem macro', situacao: 'DESVIADO (mitigacao)' },
] as const;

/** Sem clientes: o script imprime o cabeçalho e "Nenhum cliente cadastrado.". */
export const DDOS_LIBERAR_REAL_EMPTY_OUTPUT = [
  scriptLine('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'),
  'Nenhum cliente cadastrado.',
  ...SCRIPT_FOOTER,
  '',
].join('\n');

/** Saída de `file checksum sha-256` do Junos. O hash revisado é o fixado no código. */
export const REVIEWED_SHA = REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256;
export function checksumOutput(path: string, sha: string): string {
  return `SHA256 (${path}) = ${sha}\n`;
}
