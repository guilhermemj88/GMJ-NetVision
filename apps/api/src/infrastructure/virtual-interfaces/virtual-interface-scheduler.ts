/**
 * Agendador das interfaces virtuais: uma rodada periódica por processo, com trava entre instâncias
 * fornecida pelo chamador (advisory lock no PostgreSQL). O cálculo é idempotente e nunca chama SNMP/SSH.
 */
import type { VirtualInterfaceService } from './virtual-interface-service';

export interface VirtualInterfaceSchedulerOptions {
  service: Pick<VirtualInterfaceService, 'evaluateDue'>;
  intervalMs: number;
  /** Executa `work` apenas se a trava distribuída for adquirida. */
  withLock?: (work: () => Promise<void>) => Promise<void>;
  log?: (message: string, context: Record<string, unknown>) => void;
}

export class VirtualInterfaceScheduler {
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private started = false;
  private readonly service: Pick<VirtualInterfaceService, 'evaluateDue'>;
  private readonly intervalMs: number;
  private readonly withLock: ((work: () => Promise<void>) => Promise<void>) | undefined;
  private readonly log: (message: string, context: Record<string, unknown>) => void;

  constructor(options: VirtualInterfaceSchedulerOptions) {
    this.service = options.service;
    this.intervalMs = Math.max(1_000, Math.round(options.intervalMs));
    this.withLock = options.withLock;
    this.log = options.log ?? (() => undefined);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const work = async (): Promise<void> => {
        await this.service.evaluateDue();
      };
      if (this.withLock) await this.withLock(work);
      else await work();
    } catch (error) {
      this.log('falha na rodada do agendador de interfaces virtuais', { error: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.inFlight = false;
    }
  }
}
