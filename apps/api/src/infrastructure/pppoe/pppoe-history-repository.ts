import type { PppoeHistoryRawBucket, PppSource } from '@gmj/shared';

/**
 * Contrato do histórico agregado de contagens PPPoE.
 *
 * `recordSample` é o único método de escrita e é chamado exclusivamente pelo
 * coletor SNMP (nunca por rota/MCP). `readBuckets` é leitura pura.
 */

export interface PppoeHistoryRecorderInput {
  deviceId: string;
  at: Date;
  /** Valor válido da coleta; `null` quando a coleta falhou. */
  online: number | null;
  source: PppSource | null;
  /** `true` registra apenas a falha (buraco na série), nunca um valor. */
  failure: boolean;
}

export interface PppoeHistoryRecorder {
  recordSample(input: PppoeHistoryRecorderInput): Promise<void>;
}

export interface PppoeHistoryReaderQuery {
  deviceIds: string[];
  from: Date;
  to: Date;
  /** Teto de linhas; a implementação para nesse limite e sinaliza truncamento. */
  maxRows: number;
}

export interface PppoeHistoryReadResult {
  rows: PppoeHistoryRawBucket[];
  truncated: boolean;
  lastCollectedAt: Date | null;
}

export interface PppoeHistoryRepository extends PppoeHistoryRecorder {
  readBuckets(query: PppoeHistoryReaderQuery): Promise<PppoeHistoryReadResult>;
}

/** A tabela do histórico ainda não existe nesta instalação. */
export class PppoeHistoryUnavailableError extends Error {
  constructor(message = 'Histórico PPPoE indisponível') {
    super(message);
    this.name = 'PppoeHistoryUnavailableError';
  }
}
