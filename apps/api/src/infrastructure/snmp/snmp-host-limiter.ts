/** Semáforo síncrono de slots de host compartilhado entre pollers (limite global de workers). */
export class HostSlotLimiter {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error('HostSlotLimiter: max must be >= 1');
  }

  get activeCount(): number {
    return this.active;
  }

  get freeCount(): number {
    return Math.max(0, this.max - this.active);
  }

  hasCapacity(): boolean {
    return this.active < this.max;
  }

  /** Retorna a função de liberação, ou null quando não há slot livre. */
  tryAcquire(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.waiters.shift()?.();
    };
  }

  /** Usado apenas por varreduras completas (runOnce); o ticker nunca espera. */
  waitForCapacity(): Promise<void> {
    if (this.hasCapacity()) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  snapshot(): { max: number; active: number } {
    return { max: this.max, active: this.active };
  }
}

/**
 * Trava de exclusão por host compartilhada entre os pollers do processo (POLL normal x coleta seletiva).
 * Garante que o mesmo host nunca receba consultas de tráfego concorrentes de pollers diferentes — o
 * lease/fencing continua sendo a garantia entre processos.
 */
export class HostBusyLock {
  private readonly busy = new Set<string>();

  isLocked(hostId: string): boolean {
    return this.busy.has(hostId);
  }

  /** Retorna a função de liberação, ou `null` quando o host já está ocupado. */
  tryLock(hostId: string): (() => void) | null {
    if (this.busy.has(hostId)) return null;
    this.busy.add(hostId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.busy.delete(hostId);
    };
  }

  snapshot(): { locked: string[] } {
    return { locked: [...this.busy].sort() };
  }
}
