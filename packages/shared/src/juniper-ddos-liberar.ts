/**
 * Consulta SOMENTE LEITURA ao script operacional `ddos_liberar.py` do Juniper
 * (seção DoS/DDoS).
 *
 * O NetVision só conhece UMA chamada: `op ddos_liberar.py`, sem argumentos.
 * A variante com argumento `cliente` (que retira clientes da mitigação) NÃO
 * existe neste contrato — nem no tipo, nem na API, nem na interface.
 *
 * Os valores das quatro colunas são PRESERVADOS como recebidos. Em particular,
 * `situacao = "normal"` NÃO é interpretado como "sem ataque": a semântica é do
 * script, não do NetVision.
 */

/** A única chamada permitida, byte a byte. */
export const JUNIPER_DDOS_LIBERAR_COMMAND = 'op ddos_liberar.py' as const;

/** Uma linha da tabela, exatamente como o script imprimiu (só `trim`). */
export interface JuniperDdosLiberarRow {
  cliente: string;
  interface: string;
  modo: string;
  situacao: string;
}

export type JuniperDdosLiberarParseStatus =
  /** Cabeçalho encontrado e linhas lidas (pode haver linhas não reconhecidas). */
  | 'PARSED'
  /** Cabeçalho encontrado, nenhuma linha de cliente. */
  | 'EMPTY'
  /** Saída sem o cabeçalho esperado: nada é inferido, só a saída bruta vale. */
  | 'UNRECOGNIZED'
  /** O equipamento/script reportou erro (`error: ...`). */
  | 'COMMAND_ERROR';

export interface JuniperDdosLiberarParseResult {
  status: JuniperDdosLiberarParseStatus;
  rows: JuniperDdosLiberarRow[];
  /** Linhas dentro da tabela que não formaram 4 colunas (preservadas). */
  unparsedLines: string[];
  /** Linhas antes do cabeçalho / depois da tabela (ex.: texto de uso do script). */
  otherLines: string[];
  /** Formato reconhecido do cabeçalho. */
  layout: 'PIPE' | 'COLUMNS' | null;
  /** Mensagem de erro do equipamento, quando `COMMAND_ERROR`. */
  errorText: string | null;
}

/**
 * Estado da integração (não da rede):
 *  - BLOCKED: execução desligada (padrão) — ver `blockedReasons`;
 *  - NEVER_COLLECTED: liberada, mas ninguém pediu a atualização ainda;
 *  - OK: última coleta concluída e reconhecida;
 *  - FAILED: última tentativa falhou (equipamento indisponível, erro do script,
 *    script alterado, saída não reconhecida...). O último resultado bom, se
 *    houver, continua visível em `lastSuccess`.
 */
export type JuniperDdosLiberarState = 'BLOCKED' | 'NEVER_COLLECTED' | 'OK' | 'FAILED';

export type JuniperDdosLiberarErrorCode =
  /** Arquivo da chave privada ausente, ilegível, com permissão aberta, cifrado ou de outro tipo. */
  | 'PRIVATE_KEY_UNAVAILABLE'
  /** O equipamento recusou a chave (não há fallback para senha). */
  | 'AUTH_FAILED'
  | 'HOST_KEY_MISMATCH'
  | 'SSH_UNAVAILABLE'
  | 'TIMEOUT'
  | 'OUTPUT_TOO_LARGE'
  | 'SCRIPT_CHECKSUM_UNAVAILABLE'
  | 'SCRIPT_CHANGED'
  | 'COMMAND_ERROR'
  | 'OUTPUT_UNRECOGNIZED'
  | 'INTERNAL_ERROR';

export type JuniperDdosLiberarBlockedReason =
  /** `DDOS_JUNIPER_LIBERAR_ENABLED` diferente de `true`. */
  | 'DISABLED'
  /** Falta `DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256` (hash da versão revisada). */
  | 'SCRIPT_NOT_REVIEWED'
  /** Falta endereço ou usuário SSH (`..._SSH_HOST` / `..._SSH_USERNAME`). */
  | 'TARGET_NOT_CONFIGURED'
  /** Falta o caminho da chave privada dedicada (`..._SSH_PRIVATE_KEY_PATH`). */
  | 'PRIVATE_KEY_NOT_CONFIGURED'
  /** Falta a impressão digital da host key (`..._HOST_KEY_SHA256`): sem ela não há conexão. */
  | 'HOST_KEY_NOT_PINNED'
  /** Alguma variável `DDOS_JUNIPER_LIBERAR_*` malformada (a API sobe, a consulta fica bloqueada). */
  | 'CONFIG_INVALID';

export interface JuniperDdosLiberarCollectionDto {
  /** Início/fim da coleta (ISO-8601 UTC, relógio do servidor NetVision). */
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** Comando efetivamente enviado — sempre `op ddos_liberar.py`. */
  command: typeof JUNIPER_DDOS_LIBERAR_COMMAND;
  /** SHA-256 do script no equipamento, conferido ANTES da execução. */
  scriptSha256: string | null;
  parse: JuniperDdosLiberarParseResult;
  /** Saída original (evidência técnica), limitada. */
  rawOutput: string;
  rawOutputTruncated: boolean;
  /** stderr do canal SSH, quando houver (limitado). */
  stderr: string;
  exitCode: number | null;
  requestedBy: string | null;
}

export interface JuniperDdosLiberarFailureDto {
  at: string;
  code: JuniperDdosLiberarErrorCode;
  message: string;
  requestedBy: string | null;
  /** Saída parcial/bruta quando existir (ex.: script alterado, saída não reconhecida). */
  rawOutput: string | null;
}

export interface JuniperDdosLiberarStatusDto {
  state: JuniperDdosLiberarState;
  enabled: boolean;
  blockedReasons: JuniperDdosLiberarBlockedReason[];
  command: typeof JUNIPER_DDOS_LIBERAR_COMMAND;
  /** Destino SSH configurado (não vem do inventário nem do cofre de senhas). */
  device: { label: string; host: string | null; port: number; username: string | null };
  /** Sempre autenticação por chave dedicada; não existe fallback para senha. */
  authentication: 'PUBLICKEY';
  /** SHA-256 da versão REVISADA do script (pin); null = não revisada. */
  reviewedScriptSha256: string | null;
  hostKeyPinned: boolean;
  /** Uma coleta em andamento agora. */
  running: boolean;
  /** Segundos até a próxima atualização manual ser aceita (0 = já pode). */
  cooldownRemainingSeconds: number;
  lastSuccess: JuniperDdosLiberarCollectionDto | null;
  lastFailure: JuniperDdosLiberarFailureDto | null;
  /** Última tentativa (sucesso ou falha), para "última coleta". */
  lastAttemptAt: string | null;
}
