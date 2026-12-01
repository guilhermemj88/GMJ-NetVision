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
import type { NetworkInterface } from './types';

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
  /**
   * A saída chegou até o FIM: a última linha que o script imprime foi recebida e toda linha
   * da tabela foi entendida. `false` = saída cortada/estranha: não permite concluir ausências.
   */
  complete: boolean;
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
  /** Saída cortada (sem a última linha do script): nenhuma ausência é concluída. */
  | 'OUTPUT_INCOMPLETE'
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
  /**
   * Diferenças entre as duas últimas coletas bem-sucedidas (SITUACAO/MODO
   * alterados, cliente novo ou removido). null = ainda não há duas coletas.
   */
  changes: JuniperDdosLiberarChangesDto | null;
}

export interface JuniperDdosLiberarChangeDto {
  cliente: string;
  interface: string;
  kind: 'SITUACAO' | 'MODO' | 'ADDED' | 'REMOVED';
  /** Valor literal anterior / atual (null para ADDED/REMOVED conforme o caso). */
  from: string | null;
  to: string | null;
}

export interface JuniperDdosLiberarChangesDto {
  /** `finishedAt` da coleta anterior usada na comparação. */
  comparedWith: string;
  items: JuniperDdosLiberarChangeDto[];
}

// ---------------------------------------------------------------------------
// Tráfego SNMP (leitura do que o poller SNMP EXISTENTE já gravou; sem polling novo)
// ---------------------------------------------------------------------------

/**
 * Situação da fonte SNMP do MX204 no inventário:
 *  - OK: equipamento encontrado, Juniper, SNMP habilitado e identidade conferida;
 *  - NOT_CONFIGURED: `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID` não definido;
 *  - DEVICE_NOT_FOUND / DEVICE_NOT_JUNIPER: inventário não confere;
 *  - DEVICE_IDENTITY_UNCONFIRMED: o IP do inventário (SSH/SNMP) não é o
 *    endereço SSH da consulta — o tráfego NÃO é associado;
 *  - SNMP_DISABLED: o host não é coletado pelo poller SNMP.
 */
export type JuniperDdosLiberarSnmpSourceState =
  | 'OK'
  | 'NOT_CONFIGURED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_NOT_JUNIPER'
  | 'DEVICE_IDENTITY_UNCONFIRMED'
  | 'SNMP_DISABLED';

/**
 * Correspondência entre a INTERFACE impressa pelo script e a interface SNMP:
 *  - MATCHED: exatamente uma interface do MX204 com `ifName` idêntico;
 *  - NOT_FOUND: nenhuma interface com esse nome (sem tráfego associado);
 *  - AMBIGUOUS: mais de uma (sem tráfego associado);
 *  - NO_INTERFACE: o script não informou interface (`-`, cliente "sem macro");
 *  - SOURCE_UNAVAILABLE: a fonte SNMP não está OK.
 */
export type JuniperDdosLiberarInterfaceMatch =
  | 'MATCHED'
  | 'NOT_FOUND'
  | 'AMBIGUOUS'
  | 'NO_INTERFACE'
  | 'SOURCE_UNAVAILABLE';

/**
 * Confiabilidade do tráfego associado:
 *  - FRESH: última amostra válida com idade até `staleAfterSeconds`;
 *  - STALE: há amostra, mas mais antiga que isso (valor exibido como desatualizado);
 *  - NO_SAMPLES: interface encontrada, sem amostra SNMP válida (ausente);
 *  - NOT_ASSOCIATED: correspondência não confirmada (ver `match`).
 */
export type JuniperDdosLiberarTrafficQuality = 'FRESH' | 'STALE' | 'NO_SAMPLES' | 'NOT_ASSOCIATED';

/**
 * Intervalo REAL observado entre as últimas amostras gravadas de uma interface
 * (timestamps brutos, sem agregação). Não é o intervalo configurado do poller.
 */
export interface JuniperDdosLiberarObservedIntervalDto {
  /** Mediana dos intervalos, em segundos. */
  medianSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  /** Quantos intervalos entraram no cálculo (amostras - 1). */
  intervals: number;
}

export interface JuniperDdosLiberarTrafficRowDto {
  /** Valores literais da última coleta do script. */
  cliente: string;
  interface: string;
  modo: string;
  situacao: string;
  match: JuniperDdosLiberarInterfaceMatch;
  quality: JuniperDdosLiberarTrafficQuality;
  /** Interface SNMP associada (somente com `match = MATCHED`). */
  snmpInterface: NetworkInterface | null;
  /** bits/s na perspectiva do MX204: RX = entra no MX pela interface; TX = sai. */
  rxBps: number | null;
  txBps: number | null;
  /** Horário da última amostra SNMP válida da interface. */
  sampleAt: string | null;
  /** Idade da última amostra válida, em segundos, no momento da resposta. */
  sampleAgeSeconds: number | null;
  /** Intervalo observado entre as últimas amostras da interface; null = menos de 2 amostras. */
  observedInterval: JuniperDdosLiberarObservedIntervalDto | null;
}

export interface JuniperDdosLiberarTrafficDto {
  generatedAt: string;
  source: {
    state: JuniperDdosLiberarSnmpSourceState;
    deviceId: string | null;
    hostname: string | null;
    /** O poller SNMP existente está ligado nesta API (o painel não tem polling próprio). */
    pollingEnabled: boolean;
    /** Amostra mais antiga que isto (segundos) = desatualizada (`DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS`). */
    staleAfterSeconds: number;
    /** Mediana de todos os intervalos observados nas interfaces associadas; null = sem dados. */
    observedIntervalSeconds: number | null;
  };
  /** `finishedAt` da coleta SSH cujas linhas foram usadas; null = nenhuma coleta ainda. */
  basedOnCollectionAt: string | null;
  rows: JuniperDdosLiberarTrafficRowDto[];
}

// ---------------------------------------------------------------------------
// Monitor periódico + alertas de entrada/saída de mitigação (Juniper MX204)
// ---------------------------------------------------------------------------

/** Estado normalizado da SITUACAO literal: só os dois literais conhecidos têm significado. */
export type JuniperDdosMitigationSituation = 'NORMAL' | 'DIVERTED' | 'UNKNOWN';

/**
 * Estado do monitor:
 *  - DISABLED: desligado (não permitido pelo ENV ou desligado na chave operacional);
 *  - BLOCKED: ligado, mas a consulta está bloqueada (configuração incompleta);
 *  - CONTROL_UNAVAILABLE: a chave não pôde ser lida do banco (nenhuma coleta é feita);
 *  - WAITING_BASELINE: ligado, ainda sem coleta válida (nenhum alerta possível);
 *  - OK: última coleta válida processada;
 *  - COLLECTION_UNAVAILABLE: a última coleta falhou (SSH, timeout, hash, saída inválida).
 *    Nenhum estado muda e nenhuma recuperação é inferida enquanto durar.
 */
export type JuniperDdosMonitorState =
  | 'DISABLED'
  | 'BLOCKED'
  | 'CONTROL_UNAVAILABLE'
  | 'WAITING_BASELINE'
  | 'OK'
  | 'COLLECTION_UNAVAILABLE';

/** BASELINE = marco da primeira coleta válida (nenhum alerta); BASELINE_DIVERTED = cliente já desviado nela. */
export type JuniperDdosMitigationEventKind =
  | 'BASELINE'
  | 'ENTRY'
  | 'RECOVERY'
  | 'BASELINE_DIVERTED'
  /** Início / fim de um período sem coleta válida (não muda o estado de ninguém). */
  | 'COLLECTION_UNAVAILABLE'
  | 'COLLECTION_RESTORED'
  /** Chaves operacionais acionadas por um ADMIN. */
  | 'MONITOR_ON'
  | 'MONITOR_OFF'
  | 'MEDIA_ON'
  | 'MEDIA_OFF';

/**
 * Notificação (Telegram pelo n8n, canal de alarmes de rede). No máximo UMA por evento:
 *  - PENDING / FAILED: será tentada (de novo) automaticamente até o prazo;
 *  - SENDING: envio em andamento;
 *  - SENT: o n8n confirmou;
 *  - UNCERTAIN: sem resposta do n8n; pode ter sido entregue, por isso NÃO é repetida sozinha;
 *  - NO_CHANNEL: canal de alarmes de rede não configurado;
 *  - MEDIA_OFF: Telegram desligado no momento (nunca é enviada depois);
 *  - EXPIRED: não entregue dentro do prazo.
 */
export type JuniperDdosNotificationStatus =
  | 'PENDING'
  | 'SENDING'
  | 'SENT'
  | 'FAILED'
  | 'UNCERTAIN'
  | 'NO_CHANNEL'
  | 'MEDIA_OFF'
  | 'EXPIRED';

/** Só estes podem ser reenviados por um ADMIN. */
export const JUNIPER_DDOS_RESENDABLE_STATUSES = [
  'FAILED',
  'UNCERTAIN',
  'NO_CHANNEL',
  'EXPIRED',
] as const satisfies readonly JuniperDdosNotificationStatus[];

export interface JuniperDdosNotificationDto {
  id: string;
  eventId: string;
  kind: 'ENTRY' | 'RECOVERY';
  cliente: string;
  status: JuniperDdosNotificationStatus;
  attempts: number;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  sentAt: string | null;
  httpStatus: number | null;
  error: string | null;
  resentBy: string | null;
}

export type JuniperDdosMitigationAlertStatus =
  /** Alarme aberto na Central (entrada ou baseline). */
  | 'ALARM_OPENED'
  /** Já havia alarme aberto para o cliente (nenhuma duplicata). */
  | 'ALARM_ALREADY_OPEN'
  /** Alarme resolvido (recuperação). */
  | 'ALARM_RESOLVED'
  /** Recuperação sem alarme aberto correspondente (nada a resolver). */
  | 'NO_OPEN_ALARM'
  /** Sem interface SNMP associada: o evento fica registrado, mas o alarme não é criado. */
  | 'NO_ALARM_ANCHOR'
  /** Gravação na Central de Alertas desligada neste servidor (evento, painel e Telegram não dependem dela). */
  | 'CENTRAL_OFF'
  /** Evento sem alarme por natureza (marco BASELINE). */
  | 'NONE';

export interface JuniperDdosMitigationEventDto {
  id: string;
  kind: JuniperDdosMitigationEventKind;
  cliente: string;
  interfaces: string[];
  modo: string | null;
  fromSituacao: string | null;
  toSituacao: string | null;
  reason: 'NORMAL' | 'NOT_LISTED' | null;
  observedAt: string;
  previousObservedAt: string | null;
  snmpInterfaceName: string | null;
  rxBps: number | null;
  txBps: number | null;
  sampleAt: string | null;
  alarmId: string | null;
  alertStatus: JuniperDdosMitigationAlertStatus;
  /** Código da falha (COLLECTION_UNAVAILABLE). */
  detail: string | null;
  /** Quem acionou (MONITOR_ON/OFF, MEDIA_ON/OFF). */
  actor: string | null;
  notification: JuniperDdosNotificationDto | null;
}

/** Última observação válida de um cliente (persistida; sobrevive a restart). */
export interface JuniperDdosMonitoredClientDto {
  cliente: string;
  interfaces: string[];
  modo: string;
  situacao: string;
  diverted: boolean;
  lastSeenAt: string;
  /** Quando o estado atual foi observado pela primeira vez. */
  changedAt: string;
  /** false = já estava em mitigação na 1ª coleta: o início real é desconhecido. */
  startKnown: boolean;
}

export interface JuniperDdosMonitorControlDto {
  monitorEnabled: boolean;
  mediaEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface JuniperDdosMonitorStatusDto {
  state: JuniperDdosMonitorState;
  /** Efetivo: permitido pelo ENV E ligado na chave. */
  enabled: boolean;
  /** Teto definido no servidor (ENV). `false` = a chave não pode ser ligada pela Web. */
  permitted: { monitor: boolean; media: boolean };
  /** Alarmes na Central de Alertas (`DDOS_JUNIPER_LIBERAR_CENTRAL_ENABLED`). */
  centralEnabled: boolean;
  /** Chaves operacionais; null = banco indisponível. */
  control: JuniperDdosMonitorControlDto | null;
  intervalSeconds: number;
  /** Telegram/n8n pelo canal de alarmes de rede (`NETWORK_ALARMS`). */
  mediaEnabled: boolean;
  /** Primeira coleta válida já registrada (baseline). */
  baselineAt: string | null;
  lastValidCollectionAt: string | null;
  /** Desde quando a coleta está indisponível (null = disponível). */
  unavailableSince: string | null;
  lastFailureCode: JuniperDdosLiberarErrorCode | null;
  consecutiveFailures: number;
  /**
   * Disparos agendados descartados porque o ciclo anterior ainda não tinha
   * terminado (nunca há fila de consultas). Contador desde o início da API.
   */
  skippedCycles: number;
  /** Clientes atualmente em desvio segundo a última observação válida. */
  divertedClients: string[];
  /** Clientes da última observação válida (listados na última saída completa). */
  clients: JuniperDdosMonitoredClientDto[];
  recentEvents: JuniperDdosMitigationEventDto[];
}
