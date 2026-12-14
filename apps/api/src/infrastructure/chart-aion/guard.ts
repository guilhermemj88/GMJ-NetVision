/**
 * AION_CHARTS — contrato do «governador» do piloto (F5). Só tipos: a implementação com ficheiros (kill switch, ledger
 * persistente, lock de instância) fica FORA deste diretório (`src/chart-aion-governor.ts`), porque este módulo não lê
 * nem escreve ficheiros (varredura estática).
 *
 * O serviço consulta o guarda:
 *  - antes de aceitar cada mensagem e antes de CADA volta ao modelo (kill switch imediato);
 *  - para RESERVAR o pior custo possível de cada chamada antes de a fazer (teto total do piloto e teto diário);
 *  - depois de cada chamada, para registar tokens/custo/latência (sem conteúdo) e libertar a reserva;
 *  - ao arrancar, para repor o consumo diário por utilizador (recuperação após reinício).
 */

export interface ChartAionModelCallEvent {
  context: 'AION_CHARTS';
  at: string;
  operator: string;
  userId: string;
  conversationId: string;
  messageSha256: string;
  round: number;
  provider: string;
  model: string | null;
  /** Modelo que o provedor declarou ter servido (pode diferir do pedido, ex.: alias ⇒ snapshot). */
  servedModel: string | null;
  status: 'OK' | 'ERROR' | 'TIMEOUT';
  /** Código do erro do provedor (UNREACHABLE, HTTP, INCOMPLETE…), sem texto da resposta. */
  errorCode: string | null;
  latencyMs: number;
  requestBytes: number;
  reservedUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  toolCallsRequested: number;
}

export interface ChartAionUserDayUsage {
  messages: number;
  tokens: number;
  costUsd: number;
}

export type ChartAionReservation = { ok: true; release: () => void } | { ok: false; reason: string };

export interface ChartAionGuardSnapshot {
  killSwitch: boolean;
  instanceLock: 'OWNED' | 'NOT_REQUIRED' | 'HELD_BY_OTHER';
  pilotBudgetUsd: number | null;
  pilotSpentUsd: number;
  dayBudgetUsd: number | null;
  daySpentUsd: number;
  reservedUsd: number;
  calls: number;
}

export interface ChartAionGuard {
  /** `null` = pode chamar o modelo; texto = motivo (kill switch, teto esgotado, outra instância). */
  blockedReason(): string | null;
  reserve(userId: string, worstCaseUsd: number | null): ChartAionReservation;
  recordCall(event: ChartAionModelCallEvent): void;
  recordMessage(userId: string, day: string): void;
  /** Recusa do fornecedor que não se repete: liga o kill switch (persistente) até um ADMIN o libertar. */
  tripProviderBlock(reason: string): void;
  userDay(userId: string, day: string): ChartAionUserDayUsage | null;
  snapshot(): ChartAionGuardSnapshot;
}
