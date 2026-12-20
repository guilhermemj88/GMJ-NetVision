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
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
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
  /** Em produção com arquivo compartilhado, falha do arquivo é fail-closed (nunca fallback local). */
  budgetFileRequired: boolean;
  /** Permissão do arquivo compartilhado (0600 privado ou 0660 para grupo compartilhado). */
  budgetFileMode: number;
  /** TTL das reservas em voo no arquivo compartilhado (processo encerrado é recolhido por PID/TTL). */
  reservationTtlMs: number;
}

export class SnmpGovernorUnavailableError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SnmpGovernorUnavailableError';
  }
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
  const requiredRaw = env.SNMP_RATE_LIMIT_BUDGET_REQUIRED?.trim().toLowerCase();
  const defaultRequired = budgetFile !== null && !isTest && env.DEMO_MODE !== 'true';
  const budgetFileRequired =
    budgetFile !== null &&
    (requiredRaw === undefined ? defaultRequired : !['0', 'false', 'no', 'off'].includes(requiredRaw));
  const reservationTtlMs = Math.round(
    parseNumber(env.SNMP_RATE_LIMIT_RESERVATION_TTL_MS, 30_000, 5_000, 600_000),
  );
  const modeRaw = env.SNMP_RATE_LIMIT_BUDGET_FILE_MODE?.trim();
  const budgetFileMode =
    modeRaw && /^0?[0-7]{3}$/.test(modeRaw) && [0o600, 0o660].includes(Number.parseInt(modeRaw, 8))
      ? Number.parseInt(modeRaw, 8)
      : 0o600;
  return {
    enabled,
    maxRequestsPerSecond,
    maxBurst,
    maxInFlightGlobal,
    maxInFlightPerHost,
    categoryShares: normalizedShares,
    budgetFile,
    budgetFileRequired,
    budgetFileMode,
    reservationTtlMs,
  };
}

interface BucketState {
  at: number;
  global: number;
  categories: Record<SnmpRequestCategory, number>;
}

interface SharedReservation {
  id: string;
  host: string;
  pid: number;
  expiresAt: number;
}

interface PersistedBucketState extends BucketState {
  version: 1 | 2;
  reservations?: SharedReservation[];
  limitsKey?: string;
}

interface SharedState extends BucketState {
  reservations: SharedReservation[];
  limitsKey: string;
}

const LOCK_STALE_MS = 2_000;
const LOCK_TIMEOUT_MS = 100;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function limitsKeyOf(config: SnmpGovernorConfig): string {
  return JSON.stringify({
    maxRequestsPerSecond: config.maxRequestsPerSecond,
    maxBurst: config.maxBurst,
    maxInFlightGlobal: config.maxInFlightGlobal,
    maxInFlightPerHost: config.maxInFlightPerHost,
    categoryShares: {
      POLL: Math.round(config.categoryShares.POLL * 1e6) / 1e6,
      AUXILIARY: Math.round(config.categoryShares.AUXILIARY * 1e6) / 1e6,
      DISCOVERY: Math.round(config.categoryShares.DISCOVERY * 1e6) / 1e6,
      FAST: Math.round(config.categoryShares.FAST * 1e6) / 1e6,
    },
  });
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

export interface SnmpGovernorWaitMetrics {
  governorWaitMs: number;
}

interface SnmpRequestContext {
  category: SnmpRequestCategory;
  metrics?: SnmpGovernorWaitMetrics;
}

const categoryContext = new AsyncLocalStorage<SnmpRequestContext>();

export function runWithSnmpCategory<T>(category: SnmpRequestCategory, work: () => T): T {
  const current = categoryContext.getStore();
  return categoryContext.run({ category, ...(current?.metrics ? { metrics: current.metrics } : {}) }, work);
}

export function currentSnmpCategory(fallback: SnmpRequestCategory = 'POLL'): SnmpRequestCategory {
  return categoryContext.getStore()?.category ?? fallback;
}

/**
 * Coleta a espera pelo orçamento SNMP (tokens, rajada e vagas em voo) sem
 * alterar a categoria corrente. O contador é mantido em AsyncLocalStorage para
 * atravessar `runWithSnmpCategory` sem estado global entre tarefas.
 */
export function runWithSnmpWaitMetrics<T>(metrics: SnmpGovernorWaitMetrics, work: () => T): T {
  const current = categoryContext.getStore();
  return categoryContext.run(
    { category: current?.category ?? 'POLL', metrics },
    work,
  );
}

function recordGovernorWait(waitMs: number): void {
  if (!(waitMs > 0)) return;
  const metrics = categoryContext.getStore()?.metrics;
  if (metrics) metrics.governorWaitMs += waitMs;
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
  budgetFileRequired: boolean;
  budgetFileMode: number;
  reservationTtlMs: number;
  lastSharedError: string | null;
}

export class SnmpRequestGovernor {
  private readonly config: SnmpGovernorConfig;
  private readonly now: () => number;
  private readonly limitsKey: string;
  private bucket: BucketState;
  private activeGlobal = 0;
  private readonly activeByHost = new Map<string, number>();
  private readonly waiters: Array<() => void> = [];
  private lastSharedError: string | null = null;
  private totalRequests = 0;
  private tmpSequence = 0;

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
    this.limitsKey = limitsKeyOf(this.config);
    this.now = options.now ?? Date.now;
    this.bucket = emptyBucketState(this.now(), this.config);
  }

  getConfig(): SnmpGovernorConfig {
    return { ...this.config, categoryShares: { ...this.config.categoryShares } };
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
      budgetFileRequired: this.config.budgetFileRequired,
      budgetFileMode: this.config.budgetFileMode,
      reservationTtlMs: this.config.reservationTtlMs,
      lastSharedError: this.lastSharedError,
    };
  }

  get requestsGranted(): number {
    return this.totalRequests;
  }

  /** Adquire slot de concorrência e token de taxa; retorna a função de liberação. */
  async acquire(
    host: string,
    category: SnmpRequestCategory = currentSnmpCategory(),
    _kind: SnmpRequestKind = 'GET',
  ): Promise<() => void> {
    if (!this.config.enabled) return () => undefined;
    const waitStartedAt = this.now();
    const release = await this.acquireWithBudget(host, category);
    recordGovernorWait(Math.max(0, this.now() - waitStartedAt));
    return release;
  }

  private async acquireWithBudget(host: string, category: SnmpRequestCategory): Promise<() => void> {
    const normalizedHost = host.trim().toLowerCase();
    if (this.config.budgetFile) {
      if (this.config.budgetFileRequired) {
        return this.acquireSharedRequired(this.config.budgetFile, normalizedHost, category);
      }
      const shared = await this.acquireSharedOptional(this.config.budgetFile, normalizedHost, category);
      if (shared) return shared;
    }
    await this.acquireInFlight(normalizedHost);
    try {
      await this.acquireTokens(category);
    } catch (error) {
      this.releaseInFlight(normalizedHost);
      throw error;
    }
    this.totalRequests += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseInFlight(normalizedHost);
    };
  }

  private errorText(error: unknown): string {
    if (error instanceof SnmpGovernorUnavailableError) return `${error.code}: ${error.message}`;
    return error instanceof Error ? error.message : String(error);
  }

  private async acquireSharedRequired(
    file: string,
    host: string,
    category: SnmpRequestCategory,
  ): Promise<() => void> {
    let lockRetries = 0;
    while (true) {
      try {
        const result = this.trySharedAcquire(file, host, category);
        if (result.kind === 'granted') {
          this.lastSharedError = null;
          return this.grantShared(file, host, result.id);
        }
        lockRetries = 0;
        await sleep(result.waitMs);
      } catch (error) {
        if (error instanceof SnmpGovernorUnavailableError && error.code === 'SNMP_GOVERNOR_BUDGET_LOCK_TIMEOUT') {
          // Contenção transitória da trava: espera assincronamente, sem fallback
          // para orçamento local; após ~2 s persistindo, falha fechado.
          lockRetries += 1;
          if (lockRetries <= 100) {
            await sleep(20);
            continue;
          }
        }
        this.lastSharedError = this.errorText(error);
        throw error instanceof SnmpGovernorUnavailableError
          ? error
          : new SnmpGovernorUnavailableError('SNMP_GOVERNOR_BUDGET_UNAVAILABLE', this.errorText(error));
      }
    }
  }

  private async acquireSharedOptional(
    file: string,
    host: string,
    category: SnmpRequestCategory,
  ): Promise<(() => void) | null> {
    while (true) {
      try {
        const result = this.trySharedAcquire(file, host, category);
        if (result.kind === 'granted') {
          this.lastSharedError = null;
          return this.grantShared(file, host, result.id);
        }
        await sleep(result.waitMs);
      } catch (error) {
        this.lastSharedError = this.errorText(error);
        return null;
      }
    }
  }

  private grantShared(file: string, host: string, reservationId: string): () => void {
    this.activeGlobal += 1;
    this.activeByHost.set(host, (this.activeByHost.get(host) ?? 0) + 1);
    this.totalRequests += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try {
        this.releaseSharedReservation(file, reservationId);
      } catch (error) {
        this.lastSharedError = this.errorText(error);
      } finally {
        this.releaseInFlight(host);
      }
    };
  }

  private ensureSharedDirectory(file: string): void {
    try {
      mkdirSync(dirname(file), { recursive: true });
    } catch (error) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_UNAVAILABLE',
        `diretório do orçamento indisponível: ${(error as NodeJS.ErrnoException).code ?? 'erro'}`,
      );
    }
  }

  private tryLock(lock: string, timeoutMs: number): 'ok' | 'timeout' | 'error' {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        mkdirSync(lock);
        return 'ok';
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const transientRace = code === 'ENOENT' || (process.platform === 'win32' && code === 'EPERM');
        if (code !== 'EEXIST' && !transientRace) return 'error';
        if (transientRace) {
          if (Date.now() >= deadline) return 'timeout';
          sleepSync(1);
          continue;
        }
        try {
          const stat = statSync(lock);
          if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
            rmSync(lock, { recursive: true, force: true });
            continue;
          }
        } catch {
          // trava desapareceu: tenta de novo
        }
        if (Date.now() >= deadline) return 'timeout';
        sleepSync(2);
      }
    }
  }

  private readSharedState(file: string, now: number): SharedState {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return {
          ...emptyBucketState(now, this.config),
          reservations: [],
          limitsKey: this.limitsKey,
        };
      }
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_UNAVAILABLE',
        `leitura do orçamento compartilhado falhou (${code ?? 'erro'})`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'arquivo de orçamento compartilhado não é JSON válido',
      );
    }
    if (!isRecord(parsed)) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'estado do orçamento compartilhado inválido',
      );
    }
    const version = parsed.version;
    if (version !== 1 && version !== 2) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'versão desconhecida do estado do orçamento compartilhado',
      );
    }
    const at = finiteNumber(parsed.at);
    const global = finiteNumber(parsed.global);
    const categoriesRaw = parsed.categories;
    if (at === null || global === null || global < 0 || !isRecord(categoriesRaw)) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'bucket do orçamento compartilhado inválido',
      );
    }
    const categories = {} as Record<SnmpRequestCategory, number>;
    for (const category of CATEGORIES) {
      const value = finiteNumber(categoriesRaw[category]);
      if (value === null || value < 0) {
        throw new SnmpGovernorUnavailableError(
          'SNMP_GOVERNOR_BUDGET_CORRUPT',
          `categoria ${category} do orçamento compartilhado inválida`,
        );
      }
      categories[category] = value;
    }
    if (version === 1) {
      return { at, global, categories, reservations: [], limitsKey: this.limitsKey };
    }
    if (typeof parsed.limitsKey !== 'string' || parsed.limitsKey.length === 0) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'limites ausentes no estado do orçamento compartilhado',
      );
    }
    if (parsed.limitsKey !== this.limitsKey) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_CONFIG_MISMATCH',
        'processos usam limites SNMP diferentes para o mesmo arquivo de orçamento',
      );
    }
    if (!Array.isArray(parsed.reservations)) {
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_CORRUPT',
        'reservas ausentes no estado do orçamento compartilhado',
      );
    }
    const reservations: SharedReservation[] = [];
    for (const item of parsed.reservations) {
      if (!isRecord(item)) {
        throw new SnmpGovernorUnavailableError('SNMP_GOVERNOR_BUDGET_CORRUPT', 'reserva inválida');
      }
      const id = typeof item.id === 'string' && item.id.length > 0 ? item.id : null;
      const host = typeof item.host === 'string' && item.host.length > 0 ? item.host : null;
      const pid = finiteNumber(item.pid);
      const expiresAt = finiteNumber(item.expiresAt);
      if (
        id === null ||
        host === null ||
        pid === null ||
        !Number.isInteger(pid) ||
        pid <= 0 ||
        expiresAt === null ||
        expiresAt <= 0
      ) {
        throw new SnmpGovernorUnavailableError('SNMP_GOVERNOR_BUDGET_CORRUPT', 'reserva inválida');
      }
      reservations.push({ id, host, pid, expiresAt });
    }
    return { at, global, categories, reservations, limitsKey: parsed.limitsKey };
  }

  private writeSharedState(file: string, state: SharedState): void {
    const persisted: PersistedBucketState = {
      version: 2,
      at: state.at,
      global: state.global,
      categories: state.categories,
      reservations: state.reservations,
      limitsKey: this.limitsKey,
    };
    const tmp = `${file}.${process.pid}.${this.tmpSequence += 1}.tmp`;
    try {
      const fd = openSync(tmp, 'w', 0o600);
      try {
        writeSync(fd, JSON.stringify(persisted));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      chmodSync(tmp, this.config.budgetFileMode);
      renameSync(tmp, file);
    } catch (error) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // temporário pode não existir
      }
      throw new SnmpGovernorUnavailableError(
        'SNMP_GOVERNOR_BUDGET_WRITE_FAILED',
        `escrita do orçamento compartilhado falhou (${(error as NodeJS.ErrnoException).code ?? 'erro'})`,
      );
    }
  }

  private trySharedAcquire(
    file: string,
    host: string,
    category: SnmpRequestCategory,
  ): { kind: 'granted'; id: string } | { kind: 'wait'; waitMs: number } {
    this.ensureSharedDirectory(file);
    const lock = `${file}.lock`;
    const locked = this.tryLock(lock, LOCK_TIMEOUT_MS);
    if (locked !== 'ok') {
      throw new SnmpGovernorUnavailableError(
        locked === 'timeout' ? 'SNMP_GOVERNOR_BUDGET_LOCK_TIMEOUT' : 'SNMP_GOVERNOR_BUDGET_UNAVAILABLE',
        'não foi possível obter a trava do orçamento compartilhado',
      );
    }
    try {
      const now = this.now();
      const state = this.readSharedState(file, now);
      const beforeReservations = state.reservations.length;
      state.reservations = state.reservations.filter(
        (reservation) => reservation.expiresAt > now && isPidAlive(reservation.pid),
      );
      let dirty = state.reservations.length !== beforeReservations;
      const globalActive = state.reservations.length;
      const hostActive = state.reservations.filter((reservation) => reservation.host === host).length;
      if (globalActive >= this.config.maxInFlightGlobal || hostActive >= this.config.maxInFlightPerHost) {
        if (dirty) this.writeSharedState(file, state);
        return { kind: 'wait', waitMs: 25 };
      }
      const refilled = refill(state, now, this.config);
      state.at = refilled.at;
      state.global = refilled.global;
      state.categories = refilled.categories;
      const waitMs = waitMsFor(state, category, this.config);
      if (waitMs > 0) {
        if (dirty) this.writeSharedState(file, state);
        return { kind: 'wait', waitMs: Math.min(Math.max(1, waitMs), 100) };
      }
      const consumed = consume(state, category);
      const id = randomUUID();
      this.writeSharedState(file, {
        ...consumed,
        reservations: [
          ...state.reservations,
          { id, host, pid: process.pid, expiresAt: now + this.config.reservationTtlMs },
        ],
        limitsKey: this.limitsKey,
      });
      return { kind: 'granted', id };
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  private releaseSharedReservation(file: string, reservationId: string): void {
    const lock = `${file}.lock`;
    const locked = this.tryLock(lock, LOCK_TIMEOUT_MS);
    if (locked !== 'ok') {
      throw new SnmpGovernorUnavailableError(
        locked === 'timeout' ? 'SNMP_GOVERNOR_BUDGET_LOCK_TIMEOUT' : 'SNMP_GOVERNOR_BUDGET_UNAVAILABLE',
        'não foi possível liberar reserva do orçamento compartilhado',
      );
    }
    try {
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw new SnmpGovernorUnavailableError(
          'SNMP_GOVERNOR_BUDGET_UNAVAILABLE',
          `leitura na liberação falhou (${(error as NodeJS.ErrnoException).code ?? 'erro'})`,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new SnmpGovernorUnavailableError(
          'SNMP_GOVERNOR_BUDGET_CORRUPT',
          'arquivo de orçamento corrompido na liberação',
        );
      }
      if (!isRecord(parsed) || (parsed.version !== 1 && parsed.version !== 2)) {
        throw new SnmpGovernorUnavailableError(
          'SNMP_GOVERNOR_BUDGET_CORRUPT',
          'estado inválido na liberação',
        );
      }
      if (parsed.version === 1) return;
      const now = this.now();
      const state = this.readSharedState(file, now);
      const before = state.reservations.length;
      state.reservations = state.reservations.filter(
        (reservation) =>
          reservation.id !== reservationId &&
          reservation.expiresAt > now &&
          isPidAlive(reservation.pid),
      );
      if (state.reservations.length !== before) this.writeSharedState(file, state);
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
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
