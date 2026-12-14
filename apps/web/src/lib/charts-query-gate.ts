/**
 * Fila do navegador para as consultas de gráficos: no máximo `limit` pedidos em voo. Com dezenas de painéis, a API (e o
 * PostgreSQL) recebem um fluxo estável em vez de uma rajada.
 */
export interface QueryGate {
  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  stats(): { active: number; waiting: number };
}

const aborted = () => new DOMException('Consulta cancelada', 'AbortError');

export function createQueryGate(limit: number): QueryGate {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    active -= 1;
    waiting.shift()?.();
  };
  return {
    stats: () => ({ active, waiting: waiting.length }),
    run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const cancel = () => {
          const index = waiting.indexOf(start);
          if (index >= 0) waiting.splice(index, 1);
          reject(aborted());
        };
        const start = () => {
          signal?.removeEventListener('abort', cancel);
          active += 1;
          work().then(resolve, reject).finally(release);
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
