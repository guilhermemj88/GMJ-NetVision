import { describe, expect, it, vi } from 'vitest';
import {
  MitigationStartupReconciler,
  startupReconcileConfig,
  type StartupReconcileState,
} from './startup-reconciler';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('MitigationStartupReconciler', () => {
  it('não bloqueia o boot e só marca READY ao concluir hidratação + reconciliação', async () => {
    let releaseRehydrate: (() => void) | null = null;
    const states: StartupReconcileState[] = [];
    const reconciler = new MitigationStartupReconciler({
      rehydrate: () => new Promise<void>((resolve) => { releaseRehydrate = resolve; }),
      reconcile: async () => undefined,
      timeoutMs: 1_000,
      onState: (state) => states.push(state),
    });

    reconciler.start();
    expect(reconciler.getState().phase).toBe('RUNNING');
    expect(reconciler.getState().ready).toBe(false);
    releaseRehydrate!();
    await delay(0);
    await delay(0);
    expect(reconciler.getState()).toMatchObject({ phase: 'READY', ready: true, attempts: 1 });
    expect(states.at(-1)?.ready).toBe(true);
  });

  it('falha com estado DEGRADED e tenta novamente até recuperar (API continua de pé)', async () => {
    let attempts = 0;
    const rehydrate = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('SSH uninterruptible');
    });
    const reconcile = vi.fn(async () => undefined);
    const reconciler = new MitigationStartupReconciler({
      rehydrate,
      reconcile,
      timeoutMs: 1_000,
      retryBaseMs: 10,
      retryMaxMs: 20,
    });
    await reconciler.runAttempt();
    expect(reconciler.getState()).toMatchObject({ phase: 'DEGRADED', ready: false, attempts: 1 });
    await delay(180);
    expect(rehydrate).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconciler.getState()).toMatchObject({ phase: 'READY', ready: true, attempts: 2 });
  });

  it('timeout marca DEGRADED sem iniciar tentativas sobrepostas e dispara retry após a promessa terminar', async () => {
    let release: (() => void) | null = null;
    let calls = 0;
    const reconciler = new MitigationStartupReconciler({
      rehydrate: async () => undefined,
      reconcile: async () => {
        calls += 1;
        if (calls === 1) await new Promise<void>((resolve) => { release = resolve; });
      },
      timeoutMs: 20,
      retryBaseMs: 10,
      retryMaxMs: 20,
    });
    expect(await reconciler.runAttempt()).toBe(false);
    expect(reconciler.getState()).toMatchObject({ phase: 'DEGRADED', ready: false, lastError: expect.stringContaining('TIMEOUT') });
    expect(calls).toBe(1);
    release!();
    await delay(220);
    expect(calls).toBe(2);
    expect(reconciler.getState().phase).toBe('READY');
  });

  it('stop cancela retries e não executa mais reconciliações', async () => {
    const rehydrate = vi.fn(async () => { throw new Error('offline'); });
    const reconciler = new MitigationStartupReconciler({
      rehydrate,
      reconcile: async () => undefined,
      retryBaseMs: 5,
      retryMaxMs: 10,
    });
    await reconciler.runAttempt();
    reconciler.stop();
    await delay(30);
    expect(rehydrate).toHaveBeenCalledTimes(1);
    expect(reconciler.getState().phase).toBe('STOPPED');
  });

  it('lê timeouts/retry do ambiente com limites seguros', () => {
    expect(startupReconcileConfig({ MITIGATION_STARTUP_RECONCILE_TIMEOUT_MS: '3500' })).toMatchObject({
      timeoutMs: 3500,
    });
    expect(startupReconcileConfig({ MITIGATION_STARTUP_RECONCILE_TIMEOUT_MS: 'invalido' })).toMatchObject({
      timeoutMs: 8000,
    });
  });
});
