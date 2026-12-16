/**
 * AION_CHARTS — provedor `gmj-aion` (GMJ AION / HERMES pelo túnel WireGuard).
 *
 * Arquitetura adotada (2026-12-14): o HERMES fornece apenas a inteligência e propostas estruturadas de chamadas
 * charts_*; o NetVision valida (allowlist + zod em tools.ts), verifica permissões e executa LOCALMENTE. O provedor
 * não recebe credenciais de modelo nem poderes de execução. Sem fallback para outro provedor.
 *
 * Protocolo 0.2.0 (CONTRATO-INTEGRACAO-v0.2.0): POST {url}/v1/aion/charts/turn. O envelope leva `turnId` estável
 * durante toda a mensagem lógica do utilizador e `round` (1-based). A autenticação usa DOIS segredos independentes:
 * `Authorization` (identidade de serviço, vinculada à operadora) e `X-NetVision-Signature` (HMAC-SHA256 dos bytes
 * exatos do corpo, com chave própria identificada por `X-NetVision-Key-Id` para rotação). Respostas sem eco exato
 * (requestId, conversationId, turnId, round, draftRevision, contractDigest) ou com `draftDigest` ausente/divergente
 * em `final_draft` são rejeitadas sem executar nada.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { AION_CHARTS_LIMITS, aionChartsTurnLimits, maskSensitiveText, type AionChartsTurnLimits } from '@gmj/shared';
import { USER_CLOSE, USER_OPEN } from './lab-provider';
import {
  ChartsProviderError,
  type ChartsModelItem,
  type ChartsModelProvider,
  type ChartsModelRequest,
  type ChartsModelTurn,
  type ChartsToolCall,
  type ChartsToolSpec,
} from './provider';

export const GMJ_AION_PROTOCOL_VERSION = '0.2.0';
export const GMJ_AION_TURN_PATH = '/v1/aion/charts/turn';
/** Teto de chamadas propostas por volta: igual ao saldo por mensagem do executor local e ao limite do worker. */
export const GMJ_AION_MAX_PROPOSED_CALLS = AION_CHARTS_LIMITS.maxToolCallsPerRound;
export const GMJ_AION_AUTH_SCHEME = 'Bearer';
export const GMJ_AION_USER_AGENT = 'gmj-netvision-aion-charts/2.0';
export const GMJ_AION_KEY_ID_PATTERN = /^[A-Za-z0-9_.-]{1,40}$/;
export const GMJ_AION_HMAC_SECRET_MIN = 24;
/**
 * Validade do envelope (G07-A): alinhada ao worker G06/HERMES (broker 278 s, worker 280 s, socket 290 s de
 * inatividade; contrato permite até 300 s). Cada volta do mesmo turnId recebe um envelope novo.
 */
const DEFAULT_TTL_MS = 310_000;
const MAX_TEXT_CHARS = 4000;
const MAX_HISTORY = 12;
const MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 150;
const DRAFT_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const RESPONSE_STATUSES = new Set(['needs_input', 'proposes_operations', 'final_draft', 'denied', 'cancelled', 'error']);

/** Chave de integridade (HMAC) com identificador: o Bearer é credencial distinta e nunca assina. */
export interface GmjAionHmacKey {
  keyId: string;
  secret: string;
}

export interface GmjAionChartsProviderOptions {
  /** Base do adaptador AION (ex.: http://10.253.100.1:8642). Sem barra final. */
  url: string;
  /** Token de identidade de serviço (Authorization) — lido do ficheiro 0400/0600 a cada chamada; nunca é logado. */
  bearer: () => Promise<string>;
  /** Segredo HMAC do corpo (independente do Bearer), com keyId para rotação; nunca é logado. */
  hmacKey: () => Promise<GmjAionHmacKey>;
  fetch?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  /** Tentativas da MESMA volta (bytes idênticos) apenas em falha de transporte; 1 = sem repetição (omissão). */
  maxAttempts?: number;
  retryDelayMs?: number;
}

export interface GmjAionEnvelope {
  protocolVersion: string;
  requestId: string;
  conversationId: string;
  /** Identidade estável da mensagem lógica do utilizador: igual em todas as voltas e em retries da mesma volta. */
  turnId: string;
  /** Ordinal da volta dentro da mensagem (1-based). */
  round: number;
  expiresAt: string;
  nonce: string;
  operator: string;
  userSubject: string;
  targetRelease: string;
  contractDigest: string;
  draftRevision: number;
  intent: { text: string; history: Array<{ role: 'user' | 'assistant'; text: string }> };
  draft: unknown;
  selections: unknown;
  allowedToolSchemas: ChartsToolSpec[];
  guardrails: string;
  limits: AionChartsTurnLimits;
  toolResults: GmjAionToolResult[];
}

export interface GmjAionToolResult {
  requestId: string;
  stepId: string;
  operationId: string;
  name: string;
  status: 'ok' | 'error';
  output?: unknown;
  error?: string;
  message?: string;
}

export interface GmjAionResponse {
  protocolVersion?: unknown;
  requestId?: unknown;
  conversationId?: unknown;
  turnId?: unknown;
  round?: unknown;
  draftRevision?: unknown;
  contractDigest?: unknown;
  status?: unknown;
  text?: unknown;
  question?: unknown;
  calls?: unknown;
  draftDigest?: unknown;
  error?: unknown;
  model?: unknown;
  usage?: unknown;
}

export interface GmjAionCallMeta {
  kind: 'gmj-aion';
  protocolVersion: string;
  requestId: string;
  turnId: string;
  round: number;
  status: string;
  calls: Array<{ id: string; name: string }>;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Digest do contrato de ferramentas enviado: qualquer divergência de esquemas entre as duas pontas é detetada. */
export function contractDigestOf(tools: readonly ChartsToolSpec[]): string {
  return `sha256:${sha256Hex(canonicalJson(tools))}`;
}

/** Identificador opaco e estável do utilizador autenticado para o AION (não revela username nem ID interno). */
export function aionUserSubject(operator: string, userId: string): string {
  return `nv-${sha256Hex(`gmj-aion|${operator}|${userId}`).slice(0, 32)}`;
}

/** HMAC-SHA256 dos bytes exatos do corpo (o `secret` é a chave HMAC, nunca o token Bearer). */
export function signatureOf(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

function stripUserWrapper(text: string): string {
  const open = `${USER_OPEN}\n`;
  const close = `\n${USER_CLOSE}`;
  return text.startsWith(open) && text.endsWith(close) ? text.slice(open.length, text.length - close.length) : text;
}

function pickText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT_CHARS) : '';
}

function sanitizeCode(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'ERROR' : 'ERROR';
}

/**
 * O contrato 0.2.0 (tool-result.schema.json, additionalProperties:false) só aceita `error` + `message` (até 400)
 * quando status='error'. Para o AION conseguir autocorrigir, `version`, `issues` e `queries` do executor local
 * seguem compactados em `message` (mascarados e truncados a 400). `charts_validate_draft` com `ok:false` é uma
 * validação concluída (não uma falha de execução): segue como status='ok' com output {ok:false, issues} e o worker
 * projeta `issues` ao modelo.
 */
function toolErrorMessage(output: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  if (typeof output.message === 'string' && output.message.trim()) parts.push(output.message.trim());
  if (typeof output.version === 'number' && Number.isInteger(output.version) && output.version >= 0) parts.push(`Versão atual: ${output.version}.`);
  if (Array.isArray(output.issues) && output.issues.length > 0) {
    const issues = output.issues
      .slice(0, 10)
      .map((raw) => {
        if (!raw || typeof raw !== 'object') return typeof raw === 'string' ? raw.trim() : '';
        const issue = raw as { path?: unknown; message?: unknown };
        const path = typeof issue.path === 'string' && issue.path.trim() ? issue.path.trim() : '$';
        const message = typeof issue.message === 'string' ? issue.message.trim() : '';
        return message ? `${path}: ${message}` : '';
      })
      .filter(Boolean);
    if (issues.length) parts.push(`Problemas: ${issues.join('; ')}.`);
  }
  if (Array.isArray(output.queries) && output.queries.length > 0) {
    const queries = output.queries.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 10);
    if (queries.length) parts.push(`Alvos: ${queries.join(', ')}.`);
  }
  if (!parts.length) return undefined;
  const packed = maskSensitiveText(parts.join(' '), 400);
  return packed || undefined;
}

function normalizeToolResults(items: readonly ChartsModelItem[], afterIndex: number): { calls: Map<string, { name: string; requestId: string; stepId: string }>; results: GmjAionToolResult[] } {
  const calls = new Map<string, { name: string; requestId: string; stepId: string }>();
  const results: GmjAionToolResult[] = [];
  for (const item of items.slice(Math.max(0, afterIndex + 1))) {
    if (item.type === 'assistant') {
      for (const raw of item.turn.raw) {
        const meta = raw as Partial<GmjAionCallMeta> | null;
        if (meta && meta.kind === 'gmj-aion' && Array.isArray(meta.calls)) {
          for (const call of meta.calls) {
            calls.set(call.id, { name: call.name, requestId: typeof meta.requestId === 'string' ? meta.requestId : '', stepId: typeof meta.requestId === 'string' ? meta.requestId : '' });
          }
        }
      }
      continue;
    }
    if (item.type !== 'tool') continue;
    const meta = calls.get(item.callId);
    const output = (item.output ?? {}) as Record<string, unknown>;
    const validationWithIssues = item.name === 'charts_validate_draft' && output.ok === false && output.error === undefined && Array.isArray(output.issues);
    const ok = output.ok === true || validationWithIssues;
    const base: GmjAionToolResult = {
      requestId: meta?.requestId ?? '',
      stepId: meta?.stepId ?? '',
      operationId: item.callId,
      name: item.name,
      status: ok ? 'ok' : 'error',
    };
    if (ok) {
      base.output = output;
    } else {
      base.error = typeof output.error === 'string' ? output.error.slice(0, 64) : 'ERROR';
      const message = toolErrorMessage(output);
      if (message) base.message = message;
    }
    results.push(base);
  }
  return { calls, results };
}

export function buildGmjAionEnvelope(
  request: ChartsModelRequest,
  options: { now: number; ttlMs?: number; requestId?: string; nonce?: string; turnId?: string; round?: number },
): GmjAionEnvelope {
  const context = request.context;
  if (!context || !context.conversationId || !context.operator || !context.userId) {
    throw new ChartsProviderError('contexto autenticado do pedido ausente', 'FORMAT');
  }
  const lastUser = request.items.reduce((found, item, index) => (item.type === 'user' ? index : found), -1);
  const intentText = lastUser >= 0 ? stripUserWrapper((request.items[lastUser] as { text: string }).text) : '';
  const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  for (const item of request.items.slice(0, Math.max(0, lastUser))) {
    if (item.type === 'user') history.push({ role: 'user', text: stripUserWrapper(item.text) });
    else if (item.type === 'assistant_text') history.push({ role: 'assistant', text: item.text });
  }
  const recentHistory = history.slice(-MAX_HISTORY);
  const { results } = normalizeToolResults(request.items, lastUser);
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const turnLimits = context.turnLimits ?? aionChartsTurnLimits({ maxOutputTokens: request.maxOutputTokens, roundsDone: 0, toolCallsDone: 0 });
  return {
    protocolVersion: GMJ_AION_PROTOCOL_VERSION,
    requestId: options.requestId ?? randomUUID(),
    conversationId: context.conversationId,
    turnId: options.turnId ?? context.turnId ?? randomUUID(),
    round: options.round ?? context.round ?? 1,
    expiresAt: new Date(options.now + ttlMs).toISOString(),
    nonce: options.nonce ?? randomUUID(),
    operator: context.operator,
    userSubject: aionUserSubject(context.operator, context.userId),
    targetRelease: `netvision-charts-contract-${GMJ_AION_PROTOCOL_VERSION}`,
    contractDigest: contractDigestOf(request.tools),
    draftRevision: context.draftRevision,
    intent: { text: intentText, history: recentHistory },
    draft: context.draft ?? null,
    selections: context.selections ?? {},
    allowedToolSchemas: [...request.tools],
    guardrails: request.instructions,
    limits: { ...turnLimits, maxOutputTokens: request.maxOutputTokens },
    toolResults: results,
  };
}

async function errorCodeSuffix(response: Response): Promise<string> {
  try {
    const parsed = JSON.parse(await response.text()) as { error?: unknown };
    return typeof parsed?.error === 'string' && parsed.error ? ` (${sanitizeCode(parsed.error)})` : '';
  } catch {
    return '';
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class GmjAionChartsProvider implements ChartsModelProvider {
  readonly name = 'gmj-aion' as const;
  readonly model = 'gmj-aion';
  readonly paid = false;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;

  constructor(private readonly options: GmjAionChartsProviderOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxAttempts = Math.min(MAX_ATTEMPTS, Math.max(1, Math.floor(options.maxAttempts ?? 1)));
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  }

  async complete(request: ChartsModelRequest): Promise<ChartsModelTurn> {
    if (request.signal.aborted) throw new ChartsProviderError('pedido cancelado antes de contactar o AION', 'ABORTED');
    const envelope = buildGmjAionEnvelope(request, { now: this.now(), ttlMs: this.ttlMs });
    const rawBody = JSON.stringify(envelope);
    let bearer: string;
    try {
      bearer = await this.options.bearer();
    } catch (error) {
      // Credencial ilegível/recusada: causa definitiva, não se repete nesta chamada.
      if (error instanceof ChartsProviderError) throw new ChartsProviderError(error.message, 'DISABLED', 'CREDENTIAL');
      throw new ChartsProviderError('credencial do adaptador AION indisponível', 'DISABLED', 'CREDENTIAL');
    }
    let hmacKey: GmjAionHmacKey;
    try {
      hmacKey = await this.options.hmacKey();
    } catch (error) {
      if (error instanceof ChartsProviderError) throw new ChartsProviderError(error.message, 'DISABLED', 'CREDENTIAL');
      throw new ChartsProviderError('chave HMAC do adaptador AION indisponível', 'DISABLED', 'CREDENTIAL');
    }
    if (!bearer || !bearer.trim() || !hmacKey || !GMJ_AION_KEY_ID_PATTERN.test(hmacKey.keyId) || hmacKey.secret.length < GMJ_AION_HMAC_SECRET_MIN) {
      throw new ChartsProviderError('credencial do adaptador AION inválida', 'DISABLED', 'CREDENTIAL');
    }
    const headers = {
      authorization: `${GMJ_AION_AUTH_SCHEME} ${bearer.trim()}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'x-netvision-signature': signatureOf(hmacKey.secret, rawBody),
      'x-netvision-key-id': hmacKey.keyId,
      'x-netvision-request-id': envelope.requestId,
      'x-netvision-conversation-id': envelope.conversationId,
      'x-netvision-turn-id': envelope.turnId,
      'user-agent': GMJ_AION_USER_AGENT,
    };
    let response: Response | null = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      if (request.signal.aborted) throw new ChartsProviderError('tempo limite do adaptador AION', 'ABORTED');
      try {
        response = await this.fetchImpl(`${this.url}${GMJ_AION_TURN_PATH}`, { method: 'POST', headers, body: rawBody, signal: request.signal });
        break;
      } catch (error) {
        if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          throw new ChartsProviderError('tempo limite do adaptador AION', 'ABORTED');
        }
        if (attempt >= this.maxAttempts) {
          throw new ChartsProviderError(`adaptador AION inacessível (${error instanceof Error ? error.name : 'erro'})`, 'UNREACHABLE', 'NETWORK');
        }
        // Retry idempotente: reenvia exatamente os mesmos bytes (mesmo requestId/nonce/turnId e assinatura).
        await pause(this.retryDelayMs, request.signal);
      }
    }
    if (!response) throw new ChartsProviderError('adaptador AION inacessível', 'UNREACHABLE', 'NETWORK');
    if (response.status === 401) {
      throw new ChartsProviderError(`adaptador AION recusou a credencial (HTTP 401)${await errorCodeSuffix(response)}`, 'BLOCKED', 'HTTP_401');
    }
    if (response.status === 403) {
      // Violação de âmbito: recusa sem bloqueio persistente (não é incidente de identidade).
      throw new ChartsProviderError(`adaptador AION recusou o âmbito do pedido (HTTP 403)${await errorCodeSuffix(response)}`, 'HTTP', 'HTTP_403');
    }
    if (response.status === 504) {
      throw new ChartsProviderError('tempo limite do adaptador AION (HTTP 504)', 'ABORTED', 'GATEWAY_TIMEOUT');
    }
    if (!response.ok) {
      throw new ChartsProviderError(`adaptador AION respondeu HTTP ${response.status}${await errorCodeSuffix(response)}`, 'HTTP', `HTTP_${response.status}`);
    }
    let payload: GmjAionResponse;
    try {
      const parsed = (await response.json()) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object');
      payload = parsed as GmjAionResponse;
    } catch {
      if (request.signal.aborted) throw new ChartsProviderError('tempo limite do adaptador AION', 'ABORTED');
      throw new ChartsProviderError('resposta do adaptador AION não é JSON válido', 'FORMAT', 'INVALID_JSON');
    }
    return this.mapResponse(payload, envelope, request);
  }

  private mapResponse(payload: GmjAionResponse, envelope: GmjAionEnvelope, request: ChartsModelRequest): ChartsModelTurn {
    const echoProblem = this.echoProblem(payload, envelope);
    const status = typeof payload.status === 'string' ? payload.status : '';
    if (!RESPONSE_STATUSES.has(status)) throw new ChartsProviderError('resposta do adaptador AION com estado inválido', 'FORMAT', 'INVALID_STATUS');
    if (status === 'error') {
      const detail = payload.error && typeof payload.error === 'object' ? (payload.error as { code?: unknown }).code : undefined;
      throw new ChartsProviderError(`AION devolveu erro (${sanitizeCode(detail)})`, 'HTTP', sanitizeCode(detail));
    }
    if (status === 'denied') {
      // Recusa da política do worker: encerra a mensagem sem bloquear o provider nem executar ferramentas.
      throw new ChartsProviderError('AION recusou o pedido (denied)', 'HTTP', 'DENIED');
    }
    if (status === 'cancelled') {
      // Cancelamento/timeout do lado do worker: distinto de recusa; não bloqueia.
      throw new ChartsProviderError('AION cancelou o pedido', 'ABORTED', 'WORKER_CANCELLED');
    }
    if (echoProblem) throw new ChartsProviderError(`resposta do adaptador AION fora de sincronia: ${echoProblem}`, 'FORMAT', 'OUT_OF_SYNC');

    const usage = payload.usage && typeof payload.usage === 'object' ? (payload.usage as { inputTokens?: unknown; outputTokens?: unknown }) : {};
    const tokens = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
    const servedModel = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim().slice(0, 80) : undefined;

    if (status === 'proposes_operations') {
      if (!Array.isArray(payload.calls) || payload.calls.length === 0) throw new ChartsProviderError('AION propôs operações sem chamadas', 'FORMAT', 'INVALID_CALLS');
      if (payload.calls.length > GMJ_AION_MAX_PROPOSED_CALLS) throw new ChartsProviderError(`AION propôs ${payload.calls.length} chamadas (máximo ${GMJ_AION_MAX_PROPOSED_CALLS})`, 'FORMAT', 'TOO_MANY_CALLS');
      const calls: ChartsToolCall[] = payload.calls.map((raw, index) => {
        const item = raw as { operationId?: unknown; name?: unknown; arguments?: unknown };
        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim()) throw new ChartsProviderError('proposta do AION com chamada sem nome', 'FORMAT', 'INVALID_CALLS');
        const operationId = typeof item.operationId === 'string' && item.operationId.trim() ? item.operationId.trim().slice(0, 80) : `${envelope.requestId}:${index + 1}`;
        return { id: operationId, name: item.name.trim(), args: item.arguments ?? {} };
      });
      return this.turn(calls, pickText(payload.text), envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
    }

    if (status === 'final_draft') {
      // O rascunho é autoridade local: o HERMES tem de confirmar exatamente o rascunho recebido nesta volta.
      const digest = typeof payload.draftDigest === 'string' ? payload.draftDigest.trim() : '';
      if (!DRAFT_DIGEST_PATTERN.test(digest)) throw new ChartsProviderError('resposta do adaptador AION sem draftDigest válido', 'FORMAT', 'DRAFT_DIGEST');
      const actual = `sha256:${sha256Hex(canonicalJson(request.context?.draft ?? null))}`;
      if (digest !== actual) throw new ChartsProviderError('resposta do adaptador AION fora de sincronia: draftDigest', 'FORMAT', 'DRAFT_DIGEST');
      return this.turn([], pickText(payload.text) || 'Rascunho finalizado.', envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
    }

    const question = pickText(payload.question) || pickText(payload.text) || 'Preciso de mais informações para continuar.';
    return this.turn([], question, envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
  }

  private echoProblem(payload: GmjAionResponse, envelope: GmjAionEnvelope): string | null {
    if (payload.requestId !== envelope.requestId) return 'requestId';
    if (payload.conversationId !== envelope.conversationId) return 'conversationId';
    if (payload.turnId !== envelope.turnId) return 'turnId';
    if (payload.round !== envelope.round) return 'round';
    if (payload.draftRevision !== envelope.draftRevision) return 'draftRevision';
    if (payload.contractDigest !== envelope.contractDigest) return 'contractDigest';
    return null;
  }

  private turn(
    calls: ChartsToolCall[],
    text: string,
    envelope: GmjAionEnvelope,
    status: string,
    inputTokens: number,
    outputTokens: number,
    servedModel: string | undefined,
  ): ChartsModelTurn {
    const meta: GmjAionCallMeta = {
      kind: 'gmj-aion',
      protocolVersion: GMJ_AION_PROTOCOL_VERSION,
      requestId: envelope.requestId,
      turnId: envelope.turnId,
      round: envelope.round,
      status,
      calls: calls.map((call) => ({ id: call.id, name: call.name })),
    };
    return {
      calls,
      text,
      raw: [meta],
      inputTokens,
      outputTokens,
      costUsd: null,
      ...(servedModel ? { servedModel } : {}),
    };
  }
}

/** Compara assinaturas em tempo constante (para o simulador, o worker de laboratório e testes de integração). */
export function signaturesMatch(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Compara segredos em tempo constante (Bearer/identidade). */
export function secretsMatch(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}