/**
 * Cache em memória (por processo) das leituras de série. Chave = família + alvo + fonte + intervalo + início alinhado + fim quantizado:
 * vários operadores olhando o mesmo painel geram uma única consulta ao banco por `ttlMs`.
 * Só resultados BEM-SUCEDIDOS entram no cache (falha, timeout e indisponibilidade nunca ficam memorizados).
 */
export interface ChartCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export const CHART_CACHE_TTL_MS = 30_000;
export const CHART_CACHE_MAX_ENTRIES = 500;

export class ChartCache {
  private readonly entries = new Map<string, { at: number; value: unknown }>();
  readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  hits = 0;
  misses = 0;

  constructor(options: ChartCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? CHART_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries ?? CHART_CACHE_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (this.now() - entry.at >= this.ttlMs) {
      this.entries.delete(key);
      this.misses += 1;
      return undefined;
    }
    // LRU: reinserir move para o fim.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value as T;
  }

  set(key: string, value: unknown): void {
    this.entries.delete(key);
    this.entries.set(key, { at: this.now(), value });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** Quantização do fim do período para a chave (consultas "até agora" dentro do mesmo TTL compartilham a leitura). */
  quantize(ms: number): number {
    return Math.floor(ms / this.ttlMs);
  }
}
