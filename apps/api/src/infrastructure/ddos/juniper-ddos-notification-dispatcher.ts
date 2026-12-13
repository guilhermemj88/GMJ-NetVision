import type { AlarmNotificationTransport } from '../alarms/n8n-alarm-transport';
import type {
  JuniperDdosMitigationStore,
  JuniperDdosNotificationRecord,
  JuniperDdosNotificationResult,
} from './juniper-ddos-mitigation-store';

/**
 * Entrega das notificações Juniper pelo transporte EXISTENTE dos alarmes de rede
 * (NETWORK_ALARMS → n8n → Telegram). Não cria canal, webhook nem credencial.
 *
 * Duplicidade:
 *  - no máximo uma notificação por evento (`eventId` único, gravado com o evento);
 *  - `claim` atômico antes de cada envio;
 *  - timeout, conexão derrubada, erro de rede sem prova, HTTP de gateway sem resposta do destino
 *    (408/502/504/520–524) ou processo interrompido no meio do envio → UNCERTAIN:
 *    pode ter sido entregue, portanto NUNCA é repetida sozinha (só reenvio por ADMIN).
 * Falha comprovada (conexão não estabelecida, ou o destino respondeu com outro erro HTTP) → FAILED,
 * com retentativa crescente até o prazo.
 * Ordem: por cliente, a saída só vai depois de a entrada ter desfecho.
 */

const RETRY_DELAYS_MS = [60_000, 120_000, 300_000, 600_000, 900_000];
/** Acima disto, um SENDING ficou órfão (o envio tem limite de 10 s). */
export const STALE_SENDING_MS = 120_000;
export const NOTIFICATION_TTL_MS = 6 * 60 * 60_000;
export const RESEND_TTL_MS = 30 * 60_000;
/** O proxy desistiu de esperar ou perdeu a resposta: o destino pode ter processado. */
const AMBIGUOUS_HTTP_STATUS: ReadonlySet<number> = new Set([408, 502, 504, 520, 521, 522, 523, 524]);

export interface JuniperDdosDispatcherDependencies {
  store: JuniperDdosMitigationStore;
  transport: AlarmNotificationTransport | null;
  /** Telegram efetivo agora (ENV permite E chave ligada). Lança se o banco não responder. */
  mediaEnabled: () => Promise<boolean>;
  /** Melhor esforço: registra na Central que o alarme foi notificado. */
  onSent?: (record: JuniperDdosNotificationRecord, at: Date) => Promise<void>;
  now?: () => Date;
  log?: { warn(fields: Record<string, unknown>, message: string): void };
}

export class JuniperDdosNotificationDispatcher {
  private running: Promise<void> | null = null;

  constructor(private readonly deps: JuniperDdosDispatcherDependencies) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Uma passada pela fila. Chamadas simultâneas compartilham a mesma passada. Nunca lança. */
  run(): Promise<void> {
    this.running ??= this.pass()
      .catch((error) => {
        this.deps.log?.warn(
          { event: 'juniper-ddos-notification', error: error instanceof Error ? error.message.slice(0, 200) : 'erro' },
          'notificacoes juniper: passada interrompida',
        );
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(): Promise<void> {
    const { store, transport } = this.deps;
    const pending = await store.unfinishedNotifications();
    if (pending.length === 0) return;
    const media = await this.deps.mediaEnabled();
    /** Clientes com notificação anterior ainda sem desfecho. */
    const waiting = new Set<string>();
    for (const record of pending) {
      const now = this.now();
      if (record.status === 'SENDING') {
        const age = now.getTime() - (record.lastAttemptAt?.getTime() ?? 0);
        if (age < STALE_SENDING_MS) waiting.add(record.cliente);
        else {
          await store.finishNotification(record.id, 'SENDING', {
            status: 'UNCERTAIN',
            error: 'Envio interrompido: resultado desconhecido',
          });
        }
        continue;
      }
      if (!media) {
        // Desligado: o que estava na fila não sai depois (sem disparo retroativo ao religar).
        await store.finishNotification(record.id, record.status, {
          status: 'MEDIA_OFF',
          error: 'Telegram desligado antes da entrega',
        });
        continue;
      }
      if (record.expiresAt <= now) {
        await store.finishNotification(record.id, record.status, {
          status: 'EXPIRED',
          error: record.error ?? 'Prazo de entrega esgotado',
        });
        continue;
      }
      if (waiting.has(record.cliente)) continue;
      if (record.nextAttemptAt > now || !transport || !(await store.claimNotification(record.id, now))) {
        waiting.add(record.cliente);
        continue;
      }
      const result = await this.send(transport, record);
      await store.finishNotification(record.id, 'SENDING', result);
      if (result.status === 'FAILED') waiting.add(record.cliente);
      if (result.status === 'SENT') await this.deps.onSent?.(record, this.now()).catch(() => undefined);
    }
  }

  private async send(
    transport: AlarmNotificationTransport,
    record: JuniperDdosNotificationRecord,
  ): Promise<JuniperDdosNotificationResult> {
    try {
      const outcome = await transport.publish(
        record.kind === 'RECOVERY' ? 'NETWORK_ALARM_RESOLVED' : 'NETWORK_ALARM_OPENED',
        record.alarm,
      );
      const base = { httpStatus: outcome.httpStatus, error: outcome.safeError?.slice(0, 200) ?? null };
      if (outcome.ok) return { ...base, status: 'SENT', sentAt: this.now(), error: null };
      if (outcome.skipped) return { ...base, status: 'NO_CHANNEL' };
      // Sem prova de que o destino não processou, não há nova tentativa automática.
      const proven =
        outcome.httpStatus === null ? outcome.requestNotSent === true : !AMBIGUOUS_HTTP_STATUS.has(outcome.httpStatus);
      if (!proven) return { ...base, status: 'UNCERTAIN' };
      const delay = RETRY_DELAYS_MS[Math.min(record.attempts, RETRY_DELAYS_MS.length - 1)]!;
      return { ...base, status: 'FAILED', nextAttemptAt: new Date(this.now().getTime() + delay) };
    } catch {
      // O transporte não lança em falha de entrega: a exceção pode ter vindo DEPOIS do POST (ex.: registro no log).
      return { status: 'UNCERTAIN', httpStatus: null, error: 'Falha interna durante o envio: resultado desconhecido' };
    }
  }
}
