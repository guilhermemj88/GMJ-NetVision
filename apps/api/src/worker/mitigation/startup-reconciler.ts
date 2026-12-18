/**
 * Reconciliação assíncrona de inicialização da API.
 *
 * O boot HTTP nunca aguarda SSH/SNMP/descoberta: operações externas rodam em
 * background com timeout e retry controlados. Enquanto a reconciliação não
 * termina com sucesso, o estado é DEGRADED e o gate de automação permanece
 * fail-closed (lifecycleReady=false), sem impedir liveness/readiness do núcleo.
 */
export type StartupReconcilePhase = 'IDLE' | 'RUNNING' | 'READY' | 'DEGRADED' | 'STOPPED';

export interface StartupReconcileState {
  phase: StartupReconcilePhase;
  ready: boolean;
  attempts: number;
  consecutiveFailures: number;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  nextRetryAt: number | null;
  inFlight: boolean;
}

export interface StartupReconcileConfig {
  timeoutMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
}

export function startupReconcileConfig(env: Record<string, string | undefined> = process.env): StartupReconcileConfig {
  const integer = (key: string, fallback: number, min: number, max: number) => {
    const raw = env[key];
    if (raw === undefined) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : fallback;
  };
  return {
    timeoutMs: integer('MITIGATION_STARTUP_RECONCILE_TIMEOUT_MS', 8_000, 250, 120_000),
    retryBaseMs: integer('MITIGATION_STARTUP_RECONCILE_RETRY_BASE_MS', 15_000, 100, 600_000),
    retryMaxMs: integer('MITIGATION_STARTUP_RECONCILE_RETRY_MAX_MS', 300_000, 100, 3_600_000),
  };
}

export interface StartupReconcilerOptions {
  rehydrate: () => Promise<unknown>;
  reconcile: () => Promise<void>;
  timeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
  log?: (message: string, meta: Record<string, unknown>) => void;
  onState?: (state: StartupReconcileState) => void;
}

export class MitigationStartupReconciler {
  private readonly timeoutMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;
  private readonly log: (message: string, meta: Record<string, unknown>) => void;
  private readonly onState: (state: StartupReconcileState) => void;
  private state: StartupReconcileState = {
    phase: 'IDLE',
    ready: false,
    attempts: 0,
    consecutiveFailures: 0,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: null,
    nextRetryAt: null,
    inFlight: false,
  };
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private rawInFlight: Promise<unknown> | null = null;

  constructor(private readonly options: StartupReconcilerOptions) {
    this.timeoutMs = Math.max(250, Math.round(options.timeoutMs ?? 8_000));
    this.retryBaseMs = Math.max(100, Math.round(options.retryBaseMs ?? 15_000));
    this.retryMaxMs = Math.max(this.retryBaseMs, Math.round(options.retryMaxMs ?? 300_000));
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.onState = options.onState ?? (() => undefined);
  }

  getState(): StartupReconcileState {
    return { ...this.state };
  }

  /** Inicia em background; nunca lança nem bloqueia o boot. */
  start(): void {
    if (this.timer || this.state.phase === 'READY' || this.stopped) return;
    void this.attempt();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.state = { ...this.state, phase: 'STOPPED', inFlight: false, nextRetryAt: null };
    this.emit();
  }

  /** Executa uma tentativa completa com timeout; retorna true quando READY. */
  async runAttempt(): Promise<boolean> {
    if (this.stopped) return false;
    if (this.state.inFlight || this.rawInFlight) return this.state.ready;
    const startedAt = this.now();
    this.state = {
      ...this.state,
      phase: 'RUNNING',
      attempts: this.state.attempts + 1,
      lastAttemptAt: startedAt,
      lastError: null,
      nextRetryAt: null,
      inFlight: true,
    };
    this.emit();

    const raw = (async () => {
      await this.options.rehydrate();
      await this.options.reconcile();
    })();
    this.rawInFlight = raw;
    raw.finally(() => {
      this.rawInFlight = null;
      this.kickRetryLoopIfNeeded();
    }).catch(() => undefined);

    let timedOut = false;
    let failure: unknown = null;
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          timedOut = true;
          resolve();
        }, this.timeoutMs);
        timeout.unref?.();
        raw.then(
          () => {
            clearTimeout(timeout);
            resolve();
          },
          (error: unknown) => {
            clearTimeout(timeout);
            reject(error);
          },
        );
      });
    } catch (error) {
      failure = error;
    }

    if (!timedOut && !failure) {
      this.state = {
        ...this.state,
        phase: 'READY',
        ready: true,
        consecutiveFailures: 0,
        lastSuccessAt: this.now(),
        lastError: null,
        nextRetryAt: null,
        inFlight: false,
      };
      this.log('reconciliação de inicialização concluída', { attempts: this.state.attempts });
      this.emit();
      return true;
    }

    const message = timedOut
      ? `STARTUP_RECONCILE_TIMEOUT (${this.timeoutMs} ms)`
      : failure instanceof Error
        ? failure.message
        : String(failure);
    const consecutiveFailures = this.state.consecutiveFailures + 1;
    const retryDelay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** Math.min(consecutiveFailures - 1, 10));
    this.state = {
      ...this.state,
      phase: 'DEGRADED',
      ready: false,
      consecutiveFailures,
      lastError: message,
      nextRetryAt: this.now() + retryDelay,
      // Se o timeout ocorreu, a promessa bruta ainda pode estar em voo; o
      // flag inFlight permanece true até ela terminar (sem sobreposição).
      inFlight: this.rawInFlight !== null,
    };
    this.log('reconciliação de inicialização falhou; API permanece DEGRADED', {
      attempt: this.state.attempts,
      consecutiveFailures,
      timedOut,
      retryDelay,
      error: message,
    });
    this.emit();
    this.scheduleRetry(retryDelay);
    return false;
  }

  private async attempt(): Promise<void> {
    await this.runAttempt();
  }

  private scheduleRetry(delayMs: number): void {
    if (this.stopped || this.timer || this.state.phase === 'READY') return;
    // Se existe promessa bruta em voo (timeout), o retry só é agendado quando
    // ela terminar; kickRetryLoopIfNeeded cuida disso.
    if (this.rawInFlight) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.attempt();
    }, Math.max(100, delayMs));
    this.timer.unref?.();
  }

  private kickRetryLoopIfNeeded(): void {
    if (this.stopped || this.state.phase !== 'DEGRADED' || this.timer) return;
    if (this.state.inFlight) {
      this.state = { ...this.state, inFlight: false };
      this.emit();
    }
    const delay = this.state.nextRetryAt !== null ? Math.max(0, this.state.nextRetryAt - this.now()) : 0;
    if (delay === 0) {
      void this.attempt();
    } else {
      this.scheduleRetry(delay);
    }
  }

  private emit(): void {
    try {
      this.onState(this.getState());
    } catch {
      // callbacks de observabilidade não podem derrubar o boot.
    }
  }
}
