import type {
  MitigationNotification,
  NotificationPublisher,
  NotificationPublishResult,
} from '../bgp/mitigation/notification-publisher';
import {
  buildMitigationWebhookPayload,
  type MitigationWebhookPayload,
} from '../bgp/mitigation/mitigation-webhook';
import type { MediaIntegrationPurpose, ResolvedMediaChannel } from './media-types';

/**
 * TRANSPORTE da midia WEBHOOK (n8n).
 *
 * Este arquivo NAO e o dominio: ele implementa a porta `NotificationPublisher`
 * resolvendo URL/token pela camada de MIDIAS (banco > ENV) e registrando a
 * tentativa no log operacional. O mesmo caminho e usado pelo botao
 * TESTAR WEBHOOK — nao existe HTTP paralelo so para teste.
 */

export interface WebhookDeliveryResult {
  httpStatus: number;
  latencyMs: number;
  /**
   * Corpo da resposta (JSON), quando o destino devolver.
   *
   * REVIEW-05 (R5-4/R5-11): HTTP 200 do webhook NAO e prova de entrega. O n8n
   * devolve `{ routed, delivered }`; so `delivered:true` confirma o alerta.
   */
  body?: unknown;
}

/** Erro de entrega com status/duracao, para o log operacional. */
export class WebhookDeliveryError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly latencyMs: number | null,
    readonly safeError: string,
    /** Provado que a requisição NÃO saiu (falha ao estabelecer a conexão). Na dúvida: false. */
    readonly requestNotSent: boolean = false,
  ) {
    super(message);
    this.name = 'WebhookDeliveryError';
  }
}

export type WebhookDeliverySender = (
  url: string,
  payload: object,
  headers: Record<string, string>,
) => Promise<WebhookDeliveryResult>;

/** Códigos que só existem antes de qualquer byte da requisição sair: recusa, DNS e certificado. */
const CONNECT_PHASE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);
/** Estes também ocorrem numa conexão já aberta: só provam algo quando vêm do `connect`. */
const CONNECT_SYSCALL_CODES: ReadonlySet<string> = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EADDRNOTAVAIL']);

/**
 * A requisição comprovadamente não saiu? Conexão derrubada ou erro desconhecido NÃO provam nada:
 * o destino pode ter recebido o POST antes de cair.
 */
export function requestNeverSent(error: unknown): boolean {
  const cause = (error as { cause?: { errors?: unknown } } | null | undefined)?.cause;
  const attempts: unknown[] = Array.isArray(cause?.errors) ? cause.errors : [cause];
  return (
    attempts.length > 0 &&
    attempts.every((attempt) => {
      const { code, syscall } = (attempt ?? {}) as { code?: unknown; syscall?: unknown };
      if (typeof code !== 'string') return false;
      return CONNECT_PHASE_CODES.has(code) || (CONNECT_SYSCALL_CODES.has(code) && syscall === 'connect');
    })
  );
}

/**
 * Eventos de simulacao: o workflow NAO os entrega - nao ha alerta Telegram a
 * confirmar. O ACK correto e "processado e deliberadamente nao roteado"
 * (`received:true`, `routed:false`, `delivered:false`). Exigir `delivered:true`
 * aqui transforma um sucesso em retry eterno de um alerta que nunca existira.
 */
const SIMULATION_EVENTS: ReadonlySet<string> = new Set([
  'MITIGATION_SIMULATION_TRIGGERED',
  'MITIGATION_REMOVE_SIMULATED',
]);

type WebhookAck = Record<string, unknown>;

function ackObject(body: unknown): WebhookAck | null {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as WebhookAck)
    : null;
}

/**
 * Identidade do ACK: quando o corpo traz `event`/`eventId`, o valor precisa ser
 * o do evento enviado. Ausente nao reprova (o contrato preve os campos, mas o
 * que nao existe nao pode contradizer); divergente sempre reprova.
 */
function ackIdentityMatches(ack: WebhookAck, payload: MitigationWebhookPayload): boolean {
  const same = (field: 'event' | 'eventId', expected: string | null): boolean => {
    if (!(field in ack)) return true;
    const value = ack[field];
    if (value === null || value === undefined) return expected === null;
    return expected !== null && value === expected;
  };
  return same('event', payload.event) && same('eventId', payload.eventId);
}

/** ACK de simulacao: recebido e explicitamente nao entregue, para ESTE evento. */
function simulationAcknowledged(
  ack: WebhookAck | null,
  payload: MitigationWebhookPayload,
): boolean {
  return (
    ack !== null &&
    ack.received === true &&
    ack.routed === false &&
    ack.delivered === false &&
    ackIdentityMatches(ack, payload)
  );
}

/**
 * Sender real: HTTP POST com timeout. O token vai em HEADER
 * (`X-NetVision-Token`), nunca na URL/query. O tipo do payload e generico: o
 * MESMO sender atende mitigacao e alarmes, sem um segundo cliente HTTP.
 */
export function createFetchWebhookSender(
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): WebhookDeliverySender {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const doFetch: typeof fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));

  return async (url, payload, headers) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        throw new WebhookDeliveryError(
          `HTTP ${response.status}`,
          response.status,
          latencyMs,
          `Webhook respondeu HTTP ${response.status}`,
        );
      }
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      return { httpStatus: response.status, latencyMs, body };
    } catch (error) {
      if (error instanceof WebhookDeliveryError) throw error;
      const latencyMs = Date.now() - started;
      const aborted = (error as { name?: string } | null)?.name === 'AbortError';
      throw new WebhookDeliveryError(
        aborted ? 'timeout' : 'network',
        null,
        latencyMs,
        aborted ? 'Timeout ao chamar o webhook' : 'Falha de rede ao chamar o webhook',
        !aborted && requestNeverSent(error),
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface MediaDeliveryOutcome {
  ok: boolean;
  skipped: boolean;
  httpStatus: number | null;
  latencyMs: number | null;
  safeError: string | null;
  event: string;
  /** Só presente (true) quando está provado que a requisição não saiu. */
  requestNotSent?: boolean;
}

/** Porta minima que o transporte precisa da camada de midias. */
export interface MediaChannelPort {
  /** Resolve o canal do PROPRIO purpose (sem fallback cruzado — F9.5). */
  resolveOutbound(purpose: MediaIntegrationPurpose): Promise<ResolvedMediaChannel>;
  recordOutboundAttempt(input: {
    integrationId: string | null;
    event: string;
    profileId: string | null;
    requestId: string | null;
    destination: string | null;
  }): Promise<void>;
  recordOutboundDelivery(input: {
    integrationId: string | null;
    event: string;
    profileId: string | null;
    requestId: string | null;
    destination: string | null;
    ok: boolean;
    httpStatus: number | null;
    latencyMs: number | null;
    safeError: string | null;
  }): Promise<void>;
}

export interface N8nMediaTransportDeps {
  requireAcknowledgement?: boolean;
  media: MediaChannelPort;
  send: WebhookDeliverySender;
  now?: () => Date;
}

export class N8nMediaTransport implements NotificationPublisher {
  private readonly now: () => Date;

  constructor(private readonly deps: N8nMediaTransportDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Caminho OUTBOUND do motor de mitigacao (best-effort). */
  async publish(notification: MitigationNotification): Promise<NotificationPublishResult> {
    const outcome = await this.deliver({
      event: notification.event,
      profileId: notification.profileId ?? null,
      requestId: notification.eventId ?? null,
      payload: buildMitigationWebhookPayload(notification),
    });
    return { published: outcome.ok, skipped: outcome.skipped };
  }

  /** TESTAR WEBHOOK: mesmo transporte, payload de teste, nada de mitigacao real. */
  async publishTest(
    input: {
      customer?: string;
      policy?: string;
      rt?: string;
      node?: number | null;
      profileId?: string | null;
    } = {},
  ): Promise<MediaDeliveryOutcome> {
    const notification: MitigationNotification = {
      event: 'MITIGATION_TEST',
      simulation: true,
      eventId: `test-${this.now().toISOString()}`,
      profileId: input.profileId ?? null,
      addressFamily: 'IPV4',
      sharedPolicy: false,
      sharedPolicyTargets: [],
      occurredAt: this.now().toISOString(),
      customer: input.customer ?? 'TESTE',
      device: 'GMJ NetVision',
      interfaceName: null,
      peer: null,
      affectedPeers: [],
      detectedBandwidthBps: null,
      bandwidthOverrideBps: null,
      effectiveBandwidthBps: null,
      trafficBps: null,
      thresholdBps: null,
      policy: input.policy ?? 'PL-TEST',
      node: input.node ?? 1,
      rt: input.rt ?? '268568:660',
      verified: null,
    };
    return this.deliver({
      event: notification.event,
      profileId: notification.profileId ?? null,
      requestId: notification.eventId ?? null,
      payload: buildMitigationWebhookPayload(notification),
    });
  }

  private async deliver(input: {
    event: string;
    profileId: string | null;
    requestId: string | null;
    payload: MitigationWebhookPayload;
  }): Promise<MediaDeliveryOutcome> {
    const channel = await this.deps.media.resolveOutbound('BGP_MITIGATION');
    const destination = safeHost(channel.url);
    if (!channel.enabled || !channel.url) {
      await this.deps.media.recordOutboundDelivery({
        integrationId: channel.integrationId,
        event: input.event,
        profileId: input.profileId,
        requestId: input.requestId,
        destination,
        ok: false,
        httpStatus: null,
        latencyMs: null,
        safeError: 'Webhook não configurado',
      });
      return {
        ok: false,
        skipped: true,
        httpStatus: null,
        latencyMs: null,
        safeError: 'Webhook não configurado',
        event: input.event,
      };
    }

    await this.deps.media.recordOutboundAttempt({
      integrationId: channel.integrationId,
      event: input.event,
      profileId: input.profileId,
      requestId: input.requestId,
      destination,
    });

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(channel.token ? { 'X-NetVision-Token': channel.token } : {}),
    };

    try {
      const result = await this.deps.send(channel.url, input.payload, headers);
      // R5-4: alerta de deteccao so conta como entregue com confirmacao do
      // destino. Sem `delivered:true` o chamador agenda nova tentativa.
      // Simulacao e a excecao: o workflow nao a entrega por contrato, entao o
      // ACK cobrado e de PROCESSAMENTO (`received`/`routed`/`delivered=false`).
      if (input.event === 'MITIGATION_DETECTION_BLOCKED' || this.deps.requireAcknowledgement) {
        const ack = ackObject(result.body);
        const httpOk = result.httpStatus >= 200 && result.httpStatus < 300;
        const accepted = SIMULATION_EVENTS.has(input.event)
          ? httpOk && simulationAcknowledged(ack, input.payload)
          : ack?.delivered === true && httpOk;
        if (!accepted) {
          const safeError = SIMULATION_EVENTS.has(input.event)
            ? 'Webhook nao confirmou o processamento da simulacao (received/routed/delivered)'
            : 'Webhook nao confirmou a entrega do alerta (delivered != true)';
          await this.deps.media.recordOutboundDelivery({
            integrationId: channel.integrationId,
            event: input.event,
            profileId: input.profileId,
            requestId: input.requestId,
            destination,
            ok: false,
            httpStatus: result.httpStatus,
            latencyMs: result.latencyMs,
            safeError,
          });
          return {
            ok: false,
            skipped: false,
            httpStatus: result.httpStatus,
            latencyMs: result.latencyMs,
            safeError,
            event: input.event,
          };
        }
      }
      await this.deps.media.recordOutboundDelivery({
        integrationId: channel.integrationId,
        event: input.event,
        profileId: input.profileId,
        requestId: input.requestId,
        destination,
        ok: true,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        safeError: null,
      });
      return {
        ok: true,
        skipped: false,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        safeError: null,
        event: input.event,
      };
    } catch (error) {
      const delivery =
        error instanceof WebhookDeliveryError
          ? error
          : new WebhookDeliveryError('webhook', null, null, 'Falha ao chamar o webhook');
      await this.deps.media.recordOutboundDelivery({
        integrationId: channel.integrationId,
        event: input.event,
        profileId: input.profileId,
        requestId: input.requestId,
        destination,
        ok: false,
        httpStatus: delivery.httpStatus,
        latencyMs: delivery.latencyMs,
        safeError: delivery.safeError,
      });
      return {
        ok: false,
        skipped: false,
        httpStatus: delivery.httpStatus,
        latencyMs: delivery.latencyMs,
        safeError: delivery.safeError,
        event: input.event,
      };
    }
  }
}

/** Apenas scheme://host: URL de webhook nao deve vazar path/query no log. */
function safeHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}
