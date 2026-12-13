/**
 * Proteção da API e do PostgreSQL nas consultas de histórico longo: poucas consultas simultâneas (o restante do pool fica para o polling e o
 * resto da aplicação), fila curta com espera limitada e tradução dos erros de tempo do banco.
 */
export const HISTORY_MAX_CONCURRENT = 2;
export const HISTORY_MAX_QUEUED = 32;
export const HISTORY_QUEUE_TIMEOUT_MS = 5_000;

export class HistoryBusyError extends Error {
  constructor() {
    super('limite de consultas simultâneas de histórico atingido');
    this.name = 'HistoryBusyError';
  }
}

export interface HistoryQueryLimiter {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createHistoryQueryLimiter(
  options: { maxConcurrent?: number; maxQueued?: number; queueTimeoutMs?: number } = {},
): HistoryQueryLimiter {
  const maxConcurrent = options.maxConcurrent ?? HISTORY_MAX_CONCURRENT;
  const maxQueued = options.maxQueued ?? HISTORY_MAX_QUEUED;
  const queueTimeoutMs = options.queueTimeoutMs ?? HISTORY_QUEUE_TIMEOUT_MS;
  let active = 0;
  const queue: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1;
      return Promise.resolve();
    }
    if (queue.length >= maxQueued) return Promise.reject(new HistoryBusyError());
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const index = queue.indexOf(grant);
        if (index >= 0) queue.splice(index, 1);
        reject(new HistoryBusyError());
      }, queueTimeoutMs);
      queue.push(grant);
    });
  };

  // A vaga passa direto para o próximo da fila (o contador não muda).
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else active -= 1;
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/** `statement_timeout` (57014), `lock_timeout` (55P03) ou transação interativa expirada (P2028). */
export function isHistoryTimeoutError(error: unknown): boolean {
  const candidate = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  if (!candidate) return false;
  if (candidate.code === 'P2028') return true;
  if (candidate.meta?.code === '57014' || candidate.meta?.code === '55P03') return true;
  return typeof candidate.message === 'string' && /57014|55P03|statement timeout|lock timeout/i.test(candidate.message);
}
