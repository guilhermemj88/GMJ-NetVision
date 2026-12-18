/**
 * Governador global de requisições SNMP.
 *
 * Limita, em conjunto, coletor paralelo, coletor legado, Fast polling da API,
 * Fast Observer e tarefas auxiliares/descoberta:
 * - taxa global de requisições por segundo e rajada;
 * - requisições simultâneas globais e por equipamento;
 * - orçamento (taxa) por categoria de coleta;
 * - estado compartilhado opcional em arquivo (token bucket com trava atômica)
 *   para que processos distintos no mesmo servidor não ultrapassem o orçamento.
 *
 * Os defaults derivam das medições reais da IMPLANTAR (média aproximada de
 * 4 req/s com 8 hosts paralelos + 10 legados + FAST 5 s/10 s; picos de rajada
 * por concorrência de 4 workers), com margem conservadora.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';

export type SnmpRequestCategory = 'POLL' | 'AUXILIARY' | 'DISCOVERY' | 'FAST';
export type SnmpRequestKind = 'GET' | 'WALK';

export interface SnmpGovernorConfig {
  enabled: boolean;
  maxRequestsPerSecond: number;
  maxBurst: number;
  maxInFlightGlobal: number;
  maxInFlightPerHost: number;
  categoryShares: Record<SnmpRequestCategory, number>;
  budgetFile: string | null;
}

const CATEGORIES: readonly SnmpRequestCategory[] = ['POLL', 'AUXILIARY', 'DISCOVERY', 'FAST'];

function parseNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function snmpGovernorConfig(
  env: Record<string, string | undefined> = process.env,
): SnmpGovernorConfig {
  const isTest = env.NODE_ENV === 'test';
  const enabledRaw = env.SNMP_RATE_LIMIT_ENABLED?.trim().toLowerCase();
  const enabled = enabledRaw === undefined ? !isTest : !['0', 'false', 'no', 'off'].includes(enabledRaw);
  const maxRequestsPerSecond = parseNumber(env.SNMP_MAX_REQUESTS_PER_SECOND, 12, 0.1, 10_000);
  const maxBurst = Math.max(1, Math.round(parseNumber(env.SNMP_MAX_BURST, 24, 1, 100_000)));
  const maxInFlightGlobal = Math.max(1, Math.round(parseNumber(env.SNMP_MAX_IN_FLIGHT_GLOBAL, 8, 1, 1_000)));
  const maxInFlightPerHost = Math.max(
    1,
    Math.round(parseNumber(env.SNMP_MAX_IN_FLIGHT_PER_HOST, 2, 1, 100)),
  );
  const share = (key: string, fallback: number) =>
    parseNumber(env[key], fallback, 0, 100);
  const shares = {
    POLL: share('SNMP_BUDGET_POLL_PERCENT', 45),
    AUXILIARY: share('SNMP_BUDGET_AUXILIARY_PERCENT', 20),
    DISCOVERY: share('SNMP_BUDGET_DISCOVERY_PERCENT', 10),
    FAST: share('SNMP_BUDGET_FAST_PERCENT', 25),
  } satisfies Record<SnmpRequestCategory, number>;
  const total = CATEGORIES.reduce((sum, category) => sum + shares[category], 0);
  // Shares são normalizados; se todos forem zero, mantém o default.
  let normalizedShares: Record<SnmpRequestCategory, number> =
    total > 0
      ? {
          POLL: (shares.POLL / total) * 100,
          AUXILIARY: (shares.AUXILIARY / total) * 100,
          DISCOVERY: (shares.DISCOVERY / total) * 100,
          FAST: (shares.FAST / total) * 100,
        }
      : { POLL: 45, AUXILIARY: 20, DISCOVERY: 10, FAST: 25 };
  // Nenhuma categoria pode ficar com taxa zero (bloquearia para sempre após o
  // primeiro token); piso de 1% e renormalização.
  if (CATEGORIES.some((category) => normalizedShares[category] < 1)) {
    const floored = Object.fromEntries(
      CATEGORIES.map((category) => [category, Math.max(1, normalizedShares[category])]),
    ) as Record<SnmpRequestCategory, number>;
    const flooredTotal = CATEGORIES.reduce((sum, category) => sum + floored[category], 0);
    normalizedShares = Object.fromEntries(
      CATEGORIES.map((category) => [category, (floored[category] / flooredTotal) * 100]),
    ) as Record<SnmpRequestCategory, number>;
  }
  const budgetRaw = env.SNMP_RATE_LIMIT_BUDGET_FILE?.trim();
  const budgetFile =
    budgetRaw === '' || budgetRaw?.toLowerCase() === 'none'
      ? null
      : budgetRaw ??
        (process.platform !== 'win32' && !isTest && env.DEMO_MODE !== 'true'
          ? '/run/netvision-snmp-request-budget.json'
          : null);
  return {
    enabled,
    maxRequestsPerSecond,
    maxBurst,
    maxInFlightGlobal,
    maxInFlightPerHost,
    categoryShares: normalizedShares,
    budgetFile,
  };
}

interface BucketState {
  at: number;
  global: number;
  categories: Record<SnmpRequestCategory, number>;
}

interface PersistedBucketState extends BucketState {
  version: 1;
}

function emptyBucketState(now: number, config: SnmpGovernorConfig): BucketState {
  return {
    at: now,
    global: config.maxBurst,
    categories: {
      POLL: Math.max(1, config.maxBurst * (config.categoryShares.POLL / 100)),
      AUXILIARY: Math.max(1, config.maxBurst * (config.categoryShares.AUXILIARY / 100)),
      DISCOVERY: Math.max(1, config.maxBurst * (config.categoryShares.DISCOVERY / 100)),
      FAST: Math.max(1, config.maxBurst * (config.categoryShares.FAST / 100)),
    },
  };
}

function refill(state: BucketState, now: number, config: SnmpGovernorConfig): BucketState {
  const elapsed = Math.max(0, now - state.at) / 1000;
  if (elapsed === 0) return state;
  const categoryCap = (category: SnmpRequestCategory) =>
    Math.max(1, config.maxBurst * (config.categoryShares[category] / 100));
  return {
    at: now,
    global: Math.min(config.maxBurst, state.global + elapsed * config.maxRequestsPerSecond),
    categories: {
      POLL: Math.min(categoryCap('POLL'), state.categories.POLL + elapsed * config.maxRequestsPerSecond * (config.categoryShares.POLL / 100)),
      AUXILIARY: Math.min(categoryCap('AUXILIARY'), state.categories.AUXILIARY + elapsed * config.maxRequestsPerSecond * (config.categoryShares.AUXILIARY / 100)),
      DISCOVERY: Math.min(categoryCap('DISCOVERY'), state.categories.DISCOVERY + elapsed * config.maxRequestsPerSecond * (config.categoryShares.DISCOVERY / 100)),
      FAST: Math.min(categoryCap('FAST'), state.categories.FAST + elapsed * config.maxRequestsPerSecond * (config.categoryShares.FAST / 100)),
    },
  };
}

function waitMsFor(state: BucketState, category: SnmpRequestCategory, config: SnmpGovernorConfig): number {
  if (state.global >= 1 && state.categories[category] >= 1) return 0;
  const globalShortfall = Math.max(0, 1 - state.global);
  const categoryShortfall = Math.max(0, 1 - state.categories[category]);
  const globalWait = (globalShortfall / config.maxRequestsPerSecond) * 1000;
  const categoryRate = config.maxRequestsPerSecond * (config.categoryShares[category] / 100);
  const categoryWait = categoryRate > 0 ? (categoryShortfall / categoryRate) * 1000 : 50;
  return Math.max(1, Math.ceil(Math.max(globalWait, categoryWait)));
}

function consume(state: BucketState, category: SnmpRequestCategory): BucketState {
  return {
    ...state,
    global: state.global - 1,
    categories: { ...state.categories, [category]: state.categories[category] - 1 },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

const categoryContext = new AsyncLocalStorage<SnmpRequestCategory>();

export function runWithSnmpCategory<T>(category: SnmpRequestCategory, work: () => T): T {
  return categoryContext.run(category, work);
}

export function currentSnmpCategory(fallback: SnmpRequestCategory = 'POLL'): SnmpRequestCategory {
  return categoryContext.getStore() ?? fallback;
}

export interface SnmpGovernorSnapshot {
  enabled: boolean;
  activeGlobal: number;
  activeByHost: Record<string, number>;
  maxRequestsPerSecond: number;
  maxBurst: number;
  maxInFlightGlobal: number;
  maxInFlightPerHost: number;
  categoryShares: Record<SnmpRequestCategory, number>;
  budgetFile: string | null;
}

export class SnmpRequestGovernor {
  private readonly config: SnmpGovernorConfig;
  private readonly now: () => number;
  private bucket: BucketState;
  private activeGlobal = 0;
  private readonly activeByHost = new Map<string, number>();
  private readonly waiters: Array<() => void> = [];
  private fileFallbackLogged = false;
  private totalRequests = 0;

  constructor(
    config: Partial<SnmpGovernorConfig> = {},
    options: { now?: () => number } = {},
  ) {
    const base = snmpGovernorConfig({ NODE_ENV: 'test' });
    const merged = { ...base, ...config };
    const rawShares = merged.categoryShares;
    const total = CATEGORIES.reduce((sum, category) => sum + Math.max(0, rawShares[category]), 0);
    let shares: Record<SnmpRequestCategory, number> =
      total > 0
        ? Object.fromEntries(
            CATEGORIES.map((category) => [category, (Math.max(0, rawShares[category]) / total) * 100]),
          ) as Record<SnmpRequestCategory, number>
        : { POLL: 45, AUXILIARY: 20, DISCOVERY: 10, FAST: 25 };
    if (CATEGORIES.some((category) => shares[category] < 1)) {
      const floored = Object.fromEntries(
        CATEGORIES.map((category) => [category, Math.max(1, shares[category])]),
      ) as Record<SnmpRequestCategory, number>;
      const flooredTotal = CATEGORIES.reduce((sum, category) => sum + floored[category], 0);
      shares = Object.fromEntries(
        CATEGORIES.map((category) => [category, (floored[category] / flooredTotal) * 100]),
      ) as Record<SnmpRequestCategory, number>;
    }
    this.config = { ...merged, categoryShares: shares };
    this.now = options.now ?? Date.now;
    this.bucket = emptyBucketState(this.now(), this.config);
  }

  getConfig(): SnmpGovernorConfig {
    return { ...this.config, categoryShares: { ...this.config.categoryShares } };
  }

  /** Adquire um slot de concorrência e um token de taxa; retorna a função de liberação. */
  async acquire(
    host: string,
    category: SnmpRequestCategory = currentSnmpCategory(),
    _kind: SnmpRequestKind = 'GET',
  ): Promise<() => void> {
    if (!this.config.enabled) return () => undefined;
    await this.acquireInFlight(host);
    try {
      await this.acquireTokens(category);
    } catch (error) {
      this.releaseInFlight(host);
      throw error;
    }
    this.totalRequests += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseInFlight(host);
    };
  }

  snapshot(): SnmpGovernorSnapshot {
    return {
      enabled: this.config.enabled,
      activeGlobal: this.activeGlobal,
      activeByHost: Object.fromEntries(this.activeByHost),
      maxRequestsPerSecond: this.config.maxRequestsPerSecond,
      maxBurst: this.config.maxBurst,
      maxInFlightGlobal: this.config.maxInFlightGlobal,
      maxInFlightPerHost: this.config.maxInFlightPerHost,
      categoryShares: { ...this.config.categoryShares },
      budgetFile: this.config.budgetFile,
    };
  }

  get requestsGranted(): number {
    return this.totalRequests;
  }

  private async acquireInFlight(host: string): Promise<void> {
    while (true) {
      const hostActive = this.activeByHost.get(host) ?? 0;
      if (
        this.activeGlobal < this.config.maxInFlightGlobal &&
        hostActive < this.config.maxInFlightPerHost
      ) {
        this.activeGlobal += 1;
        this.activeByHost.set(host, hostActive + 1);
        return;
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private releaseInFlight(host: string): void {
    this.activeGlobal = Math.max(0, this.activeGlobal - 1);
    const next = (this.activeByHost.get(host) ?? 1) - 1;
    if (next <= 0) this.activeByHost.delete(host);
    else this.activeByHost.set(host, next);
    const wake = this.waiters.splice(0, this.waiters.length);
    for (const resolve of wake) resolve();
  }

  private async acquireTokens(category: SnmpRequestCategory): Promise<void> {
    const file = this.config.budgetFile;
    if (file) {
      const waitMs = await this.tryConsumeFile(file, category);
      if (waitMs === 0) return;
      if (waitMs !== null) {
        await sleep(waitMs);
        return this.acquireTokens(category);
      }
      // Arquivo indisponível: fallback in-process (nunca bloqueia coleta).
    }
    while (true) {
      const now = this.now();
      this.bucket = refill(this.bucket, now, this.config);
      const waitMs = waitMsFor(this.bucket, category, this.config);
      if (waitMs === 0) {
        this.bucket = consume(this.bucket, category);
        return;
      }
      await sleep(Math.min(waitMs, 250));
    }
  }

  /**
   * Tenta consumir um token no arquivo compartilhado. Retorna 0 quando
   * consumiu, ms de espera quando falta token, ou null quando o arquivo não
   * está disponível (fallback local).
   */
  private async tryConsumeFile(file: string, category: SnmpRequestCategory): Promise<number | null> {
    try {
      await fs.mkdir(dirname(file), { recursive: true });
    } catch {
      return null;
    }
    const lock = `${file}.lock`;
    let locked = false;
    for (let attempt = 0; attempt < 80 && !locked; attempt += 1) {
      try {
        await fs.mkdir(lock);
        locked = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') return null;
        try {
          const stat = await fs.stat(lock);
          if (Date.now() - stat.mtimeMs > 2_000) {
            await fs.rm(lock, { recursive: true, force: true });
            continue;
          }
        } catch {
          // trava desapareceu: tenta novamente
        }
        await sleep(5);
      }
    }
    if (!locked) return null;
    try {
      const now = this.now();
      let state = emptyBucketState(now, this.config);
      try {
        const raw = await fs.readFile(file, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedBucketState>;
        if (parsed && typeof parsed.at === 'number' && parsed.categories) {
          state = {
            at: parsed.at,
            global: Number(parsed.global ?? this.config.maxBurst),
            categories: {
              POLL: Number(parsed.categories.POLL ?? 0),
              AUXILIARY: Number(parsed.categories.AUXILIARY ?? 0),
              DISCOVERY: Number(parsed.categories.DISCOVERY ?? 0),
              FAST: Number(parsed.categories.FAST ?? 0),
            },
          };
        }
      } catch {
        // arquivo novo/corrompido: inicia cheio
      }
      state = refill(state, now, this.config);
      const waitMs = waitMsFor(state, category, this.config);
      if (waitMs > 0) {
        await this.writeFileState(file, state);
        return waitMs;
      }
      state = consume(state, category);
      await this.writeFileState(file, state);
      return 0;
    } catch (error) {
      if (!this.fileFallbackLogged) {
        this.fileFallbackLogged = true;
        // Sem logger aqui (camada de infraestrutura); a ausência de arquivo é
        // observável em snapshot().budgetFile e nos testes.
      }
      return null;
    } finally {
      await fs.rm(lock, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async writeFileState(file: string, state: BucketState): Promise<void> {
    const persisted: PersistedBucketState = { version: 1, ...state };
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(persisted), { mode: 0o600 });
    await fs.rename(tmp, file);
  }
}

let defaultGovernor: SnmpRequestGovernor | null = null;
let defaultGovernorConfigKey: string | null = null;

export function getDefaultSnmpGovernor(): SnmpRequestGovernor {
  const config = snmpGovernorConfig();
  const key = JSON.stringify(config);
  if (!defaultGovernor || defaultGovernorConfigKey !== key) {
    defaultGovernor = new SnmpRequestGovernor(config);
    defaultGovernorConfigKey = key;
  }
  return defaultGovernor;
}

export function resetDefaultSnmpGovernorForTests(): void {
  defaultGovernor = null;
  defaultGovernorConfigKey = null;
}
