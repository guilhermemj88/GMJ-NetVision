/**
 * Supervisor da posse (lease) do coletor FAST.
 *
 * Defeito corrigido (01/12/2026 03:28): a posse era adquirida UMA vez, na partida da API. Quando o
 * PostgreSQL reiniciou, a sessao (e o advisory lock) morreu, a API declarou "lease perdida" a cada 15 s
 * e NUNCA tentou readquirir: com `MITIGATION_FAST_AUTO_ALL_ENFORCE_ENABLED=1` o ciclo AUTO passou a
 * devolver lista vazia por mais de 13 horas, ate alguem reiniciar a API.
 *
 * Contrato:
 * - posse ativa  -> confirma periodicamente (`lease.verify()`); perdeu -> suspende a coleta
 *   (`onLost`) ANTES de qualquer nova tentativa; `lease.status().acquired` ja fica false (fail-closed);
 * - sem posse    -> tenta readquirir com recuo exponencial; so apos `lease.acquire() === true`
 *   chama `onAcquired` (reinicia a coleta com baseline novo);
 * - nunca ha dois donos: a exclusao vem do advisory lock do PostgreSQL, nao deste codigo. Em standby
 *   (outro processo e o dono) o supervisor apenas continua tentando, sem coletar nem decidir;
 * - serializado: um `tick()` por vez (um tick lento nao empilha outros).
 */
import type { FastPollerLease } from './fast-poller-lease';

export type FastLeaseSupervisorState =
  /** Antes da primeira tentativa. */
  | 'IDLE'
  /** Posse ativa e confirmada. */
  | 'HELD'
  /** Perdeu a posse e ainda nao readquiriu (banco fora, sessao perdida...). */
  | 'LOST'
  /** Nunca teve a posse neste processo: outro processo e o dono (ou o banco esta fora). */
  | 'STANDBY'
  /** Lease desabilitada (modo legado de um processo). */
  | 'DISABLED';

export interface FastLeaseSupervisorLogger {
  info(meta: Record<string, unknown>, message: string): void;
  warn(meta: Record<string, unknown>, message: string): void;
  error(meta: Record<string, unknown>, message: string): void;
}

export interface FastLeaseSupervisorOptions {
  lease: FastPollerLease;
  /** Chamado so depois da posse CONFIRMADA (inicio da coleta). */
  onAcquired(): void | Promise<void>;
  /** Chamado ao perder a posse (parada da coleta); falhas aqui nao impedem a readquisicao. */
  onLost(): void | Promise<void>;
  logger: FastLeaseSupervisorLogger;
  /** Cadencia do tick (verificacao e tentativas). Padrao 5 s. */
  intervalMs?: number;
  /** Recuo entre tentativas de aquisicao: minimo e maximo. Padrao 2 s .. 30 s. */
  retryMinMs?: number;
  retryMaxMs?: number;
  now?: () => number;
}

export interface FastLeaseSupervisorStatus {
  state: FastLeaseSupervisorState;
  leaseHeld: boolean;
  lastAcquiredAt: string | null;
  lastLostAt: string | null;
  lastLossReason: string | null;
  /** Total de perdas e de readquisicoes neste processo. */
  lossCount: number;
  reacquireCount: number;
  /** Tentativas de aquisicao desde a ultima perda (ou desde a partida). */
  attemptsSinceLoss: number;
  consecutiveFailures: number;
  nextAttemptAt: string | null;
  /** Tempo sem posse neste momento (ms), ou null se ha posse. */
  unheldForMs: number | null;
}

export interface FastLeaseSupervisor {
  start(): void;
  stop(): Promise<void>;
  /** Um ciclo completo (publico para testes e para a partida imediata). */
  tick(): Promise<void>;
  status(): FastLeaseSupervisorStatus;
}

export function createFastLeaseSupervisor(options: FastLeaseSupervisorOptions): FastLeaseSupervisor {
  const { lease, logger } = options;
  const now = options.now ?? (() => Date.now());
  const intervalMs = options.intervalMs ?? 5_000;
  const retryMinMs = options.retryMinMs ?? 2_000;
  const retryMaxMs = options.retryMaxMs ?? 30_000;

  let state: FastLeaseSupervisorState = lease.status().enabled ? 'IDLE' : 'DISABLED';
  let lastAcquiredAt: number | null = null;
  let lastLostAt: number | null = null;
  let lastLossReason: string | null = null;
  let lossCount = 0;
  let reacquireCount = 0;
  let attemptsSinceLoss = 0;
  let consecutiveFailures = 0;
  let nextAttemptAt = 0;
  let unheldSince: number | null = null;
  let hadPossession = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;
  let lastFailureLogAt = 0;

  const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
  const backoff = (failures: number): number =>
    Math.min(retryMaxMs, retryMinMs * 2 ** Math.max(0, failures - 1));

  async function safely(label: string, fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      logger.error(
        { callback: label, error: error instanceof Error ? error.message : String(error) },
        'fast-poller: falha ao executar acao do supervisor da lease',
      );
    }
  }

  async function cycle(): Promise<void> {
    if (!lease.status().enabled) {
      state = 'DISABLED';
      return;
    }
    if (lease.status().acquired) {
      const held = await lease.verify();
      if (held) {
        state = 'HELD';
        return;
      }
      // PERDA: suspende a coleta antes de qualquer nova tentativa.
      const at = now();
      hadPossession = true;
      lossCount += 1;
      lastLostAt = at;
      lastLossReason = lease.status().lastError ?? 'LEASE_LOST';
      unheldSince = at;
      attemptsSinceLoss = 0;
      consecutiveFailures = 0;
      nextAttemptAt = 0;
      state = 'LOST';
      logger.error(
        { key: lease.status().key, reason: lastLossReason, lossCount },
        'fast-poller: lease perdida — parando coleta; decisoes AUTO suspensas ate readquirir',
      );
      await safely('onLost', options.onLost);
    }
    if (unheldSince === null) unheldSince = now();
    if (now() < nextAttemptAt) return;
    attemptsSinceLoss += 1;
    const acquired = await lease.acquire();
    if (acquired) {
      const at = now();
      const lostForMs = hadPossession && lastLostAt !== null ? at - lastLostAt : null;
      if (hadPossession) reacquireCount += 1;
      hadPossession = true;
      lastAcquiredAt = at;
      unheldSince = null;
      consecutiveFailures = 0;
      attemptsSinceLoss = 0;
      nextAttemptAt = 0;
      state = 'HELD';
      logger[lostForMs === null ? 'info' : 'warn'](
        { key: lease.status().key, lostForMs, reacquireCount },
        lostForMs === null
          ? 'fast-poller: lease adquirida — iniciando coleta'
          : 'fast-poller: lease readquirida — coleta retomada com baseline novo',
      );
      await safely('onAcquired', options.onAcquired);
      return;
    }
    consecutiveFailures += 1;
    nextAttemptAt = now() + backoff(consecutiveFailures);
    state = hadPossession ? 'LOST' : 'STANDBY';
    // Sem spam: a 1a falha e depois, no maximo, uma vez a cada 5 min.
    if (consecutiveFailures === 1 || now() - lastFailureLogAt >= 300_000) {
      lastFailureLogAt = now();
      logger.warn(
        {
          key: lease.status().key,
          error: lease.status().lastError,
          attemptsSinceLoss,
          nextAttemptInMs: nextAttemptAt - now(),
          state,
        },
        state === 'LOST'
          ? 'fast-poller: lease ainda indisponivel — nova tentativa agendada'
          : 'fast-poller: lease nao adquirida — coleta NAO iniciada neste processo (outro dono ou banco fora)',
      );
    }
  }

  const tick = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) return running;
    running = cycle()
      .catch((error: unknown) => {
        logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          'fast-poller: erro inesperado no supervisor da lease (nova tentativa no proximo ciclo)',
        );
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  return {
    start() {
      if (timer || stopped || !lease.status().enabled) return;
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
      timer.unref?.();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await running;
    },
    tick,
    status() {
      const held = lease.status().acquired;
      return {
        state: lease.status().enabled ? state : 'DISABLED',
        leaseHeld: held,
        lastAcquiredAt: iso(lastAcquiredAt),
        lastLostAt: iso(lastLostAt),
        lastLossReason,
        lossCount,
        reacquireCount,
        attemptsSinceLoss,
        consecutiveFailures,
        nextAttemptAt: nextAttemptAt > 0 && !held ? iso(nextAttemptAt) : null,
        unheldForMs: held || unheldSince === null ? null : now() - unheldSince,
      };
    },
  };
}
