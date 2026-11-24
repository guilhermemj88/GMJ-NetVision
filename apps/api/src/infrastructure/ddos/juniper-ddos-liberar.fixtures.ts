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

/** Saída de `file checksum sha-256` do Junos. */
export const REVIEWED_SHA = 'a'.repeat(64);
export function checksumOutput(path: string, sha: string): string {
  return `SHA256 (${path}) = ${sha}\n`;
}
