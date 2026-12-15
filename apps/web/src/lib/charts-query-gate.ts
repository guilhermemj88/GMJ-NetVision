/**
 * Fila do navegador para as consultas de gráficos: no máximo `limit` pedidos em voo. Com dezenas de painéis, a API (e o
 * PostgreSQL) recebem um fluxo estável em vez de uma rajada.
 */
export interface QueryGate {
  /**
   * Executa `work` respeitando o teto. Com `key`, a consulta passa a contar como «em voo» enquanto corre — o painel usa
   * `isRunning(key)` para distinguir uma consulta já enviada (deixa concluir e guardar em cache) de uma que ainda espera
   * na fila (pode ser cancelada sem desperdício).
   */
  run<T>(work: () => Promise<T>, signal?: AbortSignal, key?: string): Promise<T>;
  /** A consulta com esta chave já saiu da fila e está em voo? */
  isRunning(key: string): boolean;
  stats(): { active: number; waiting: number };
}

const aborted = () => new DOMException('Consulta cancelada', 'AbortError');

export function createQueryGate(limit: number): QueryGate {
  let active = 0;
  const waiting: Array<() => void> = [];
  const running = new Set<string>();
  const release = (key?: string) => {
    active -= 1;
    if (key !== undefined) running.delete(key);
    waiting.shift()?.();
  };
  return {
    stats: () => ({ active, waiting: waiting.length }),
    isRunning: (key) => running.has(key),
    run<T>(work: () => Promise<T>, signal?: AbortSignal, key?: string): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const cancel = () => {
          const index = waiting.indexOf(start);
          if (index >= 0) waiting.splice(index, 1);
          reject(aborted());
        };
        const start = () => {
          signal?.removeEventListener('abort', cancel);
          active += 1;
          if (key !== undefined) running.add(key);
          work().then(resolve, reject).finally(() => release(key));
        };
        if (signal?.aborted) return reject(aborted());
        if (active < limit) return start();
        waiting.push(start);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    },
  };
}

/** Mesmo teto de leituras simultâneas do limitador da API de gráficos. */
export const CHART_CLIENT_CONCURRENCY = 3;
export const chartQueryGate = createQueryGate(CHART_CLIENT_CONCURRENCY);
