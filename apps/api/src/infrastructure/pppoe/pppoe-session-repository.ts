/**
 * Contrato de leitura do inventário de sessões PPPoE.
 *
 * O repositório é somente leitura por construção: não existe `create`, `update`
 * nem `delete`. Quem popula a tabela é o coletor (fase seguinte), nunca a API.
 */

export interface PppoeSessionQuery {
  /** Busca exata/por prefixo em subscriberId, ipAddress, macAddress ou sessionHandle. */
  q?: string;
  hostId?: string;
  state?: string;
  limit: number;
  offset: number;
}

export interface PppoeSessionRow {
  id: string;
  deviceId: string;
  hostname: string | null;
  deviceName: string | null;
  sessionHandle: string;
  clientType: string | null;
  state: string | null;
  subscriberId: string | null;
  ipAddress: string | null;
  macAddress: string | null;
  upSince: Date | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  collectedAt: Date;
}

export interface PppoeSessionPage {
  rows: PppoeSessionRow[];
  total: number;
  lastCollectedAt: Date | null;
}

/** A tabela do inventário ainda não existe nesta instalação. */
export class PppoeSessionInventoryUnavailableError extends Error {
  constructor(message = 'Inventário de sessões PPPoE indisponível') {
    super(message);
    this.name = 'PppoeSessionInventoryUnavailableError';
  }
}

export interface PppoeSessionRepository {
  search(query: PppoeSessionQuery): Promise<PppoeSessionPage>;
}

/**
 * Formato canônico do endereço MAC (12 dígitos hex, minúsculos, separados por `:`).
 * Devolve `null` quando o texto não tem 12 dígitos hex.
 */
export function normalizeMacInput(value: string): string | null {
  const compact = value.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (compact.length !== 12) return null;
  return compact.match(/.{2}/g)!.join(':');
}
