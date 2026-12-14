/**
 * AION_CHARTS — provedor `gmj-aion` (GMJ AION / HERMES pelo túnel WireGuard).
 *
 * Arquitetura adotada (2026-12-14): o HERMES fornece apenas a inteligência e propostas estruturadas de chamadas
 * charts_*; o NetVision valida (allowlist + zod em tools.ts), verifica permissões e executa LOCALMENTE. O provedor
 * não recebe credenciais de modelo nem poderes de execução. Sem fallback para outro provedor.
 *
 * Protocolo: POST {url}/v1/aion/charts/turn, envelope versionado (0.1.0), autenticação dupla
 * `Authorization: Bearer <credencial de aplicação>` + `X-NetVision-Signature: sha256=<HMAC-SHA256 do corpo>`.
 * Respostas cujo eco (requestId, conversationId, draftRevision, contractDigest) não coincide são rejeitadas.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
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

export const GMJ_AION_PROTOCOL_VERSION = '0.1.0';
export const GMJ_AION_TURN_PATH = '/v1/aion/charts/turn';
/** Uma resposta pode propor no máximo isto por volta; o executor local aplica ainda os limites por mensagem. */
export const GMJ_AION_MAX_PROPOSED_CALLS = 20;
const DEFAULT_TTL_MS = 120_000;
const MAX_TEXT_CHARS = 4000;
const MAX_HISTORY = 12;
const RESPONSE_STATUSES = new Set(['needs_input', 'proposes_operations', 'final_draft', 'denied', 'cancelled', 'error']);

export interface GmjAionChartsProviderOptions {
  /** Base do adaptador AION (ex.: http://10.253.100.1:8642). Sem barra final. */
  url: string;
  /** Credencial de aplicação NetVision → AION (lida do ficheiro 0400/0600 a cada chamada; nunca é logada). */
  apiKey: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
}

export interface GmjAionEnvelope {
  protocolVersion: string;
  requestId: string;
  conversationId: string;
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
  limits: { maxOutputTokens: number };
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

export function signatureOf(apiKey: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', apiKey).update(rawBody, 'utf8').digest('hex')}`;
}

function stripUserWrapper(text: string): string {
  const open = `${USER_OPEN}\n`;
  const close = `\n${USER_CLOSE}`;
  return text.startsWith(open) && text.endsWith(close) ? text.slice(open.length, text.length - close.length) : text;
}

function pickText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT_CHARS) : '';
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
    const ok = output.ok === true;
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
      if (typeof output.message === 'string') base.message = output.message.slice(0, 400);
    }
    results.push(base);
  }
  return { calls, results };
}

export function buildGmjAionEnvelope(
  request: ChartsModelRequest,
  options: { now: number; ttlMs?: number; requestId?: string; nonce?: string },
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
  return {
    protocolVersion: GMJ_AION_PROTOCOL_VERSION,
    requestId: options.requestId ?? randomUUID(),
    conversationId: context.conversationId,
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
    limits: { maxOutputTokens: request.maxOutputTokens },
    toolResults: results,
  };
}

function sanitizeCode(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'ERROR' : 'ERROR';
}

export class GmjAionChartsProvider implements ChartsModelProvider {
  readonly name = 'gmj-aion' as const;
  readonly model = 'gmj-aion';
  readonly paid = false;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(private readonly options: GmjAionChartsProviderOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  async complete(request: ChartsModelRequest): Promise<ChartsModelTurn> {
    if (request.signal.aborted) throw new ChartsProviderError('pedido cancelado antes de contactar o AION', 'ABORTED');
    const envelope = buildGmjAionEnvelope(request, { now: this.now(), ttlMs: this.ttlMs });
    const rawBody = JSON.stringify(envelope);
    let key: string;
    try {
      key = await this.options.apiKey();
    } catch (error) {
      // Credencial ilegível/recusada: causa definitiva, não se repete nesta chamada.
      if (error instanceof ChartsProviderError) throw new ChartsProviderError(error.message, 'DISABLED');
      throw new ChartsProviderError('credencial do adaptador AION indisponível', 'DISABLED');
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.url}${GMJ_AION_TURN_PATH}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json',
          'x-netvision-signature': signatureOf(key, rawBody),
          'x-netvision-request-id': envelope.requestId,
          'x-netvision-conversation-id': envelope.conversationId,
          'user-agent': 'gmj-netvision-aion-charts/1.0',
        },
        body: rawBody,
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw new ChartsProviderError('tempo limite do adaptador AION', 'ABORTED');
      }
      throw new ChartsProviderError(`adaptador AION inacessível (${error instanceof Error ? error.name : 'erro'})`, 'UNREACHABLE');
    }
    if (response.status === 401 || response.status === 403) {
      throw new ChartsProviderError(`adaptador AION recusou a credencial (HTTP ${response.status})`, 'BLOCKED');
    }
    if (!response.ok) {
      throw new ChartsProviderError(`adaptador AION respondeu HTTP ${response.status}`, 'HTTP');
    }
    let payload: GmjAionResponse;
    try {
      const parsed = (await response.json()) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object');
      payload = parsed as GmjAionResponse;
    } catch {
      if (request.signal.aborted) throw new ChartsProviderError('tempo limite do adaptador AION', 'ABORTED');
      throw new ChartsProviderError('resposta do adaptador AION não é JSON válido', 'FORMAT');
    }
    return this.mapResponse(payload, envelope, request);
  }

  private mapResponse(payload: GmjAionResponse, envelope: GmjAionEnvelope, request: ChartsModelRequest): ChartsModelTurn {
    const echoProblem = this.echoProblem(payload, envelope);
    const status = typeof payload.status === 'string' ? payload.status : '';
    if (!RESPONSE_STATUSES.has(status)) throw new ChartsProviderError('resposta do adaptador AION com estado inválido', 'FORMAT');
    if (status === 'error') {
      const detail = payload.error && typeof payload.error === 'object' ? (payload.error as { code?: unknown }).code : undefined;
      throw new ChartsProviderError(`AION devolveu erro (${sanitizeCode(detail)})`, 'HTTP');
    }
    if (status === 'denied') throw new ChartsProviderError('AION recusou o pedido', 'BLOCKED');
    if (status === 'cancelled') throw new ChartsProviderError('AION cancelou o pedido', 'ABORTED');
    if (echoProblem) throw new ChartsProviderError(`resposta do adaptador AION fora de sincronia: ${echoProblem}`, 'FORMAT');

    const usage = payload.usage && typeof payload.usage === 'object' ? (payload.usage as { inputTokens?: unknown; outputTokens?: unknown }) : {};
    const tokens = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
    const servedModel = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim().slice(0, 80) : undefined;

    if (status === 'proposes_operations') {
      if (!Array.isArray(payload.calls) || payload.calls.length === 0) throw new ChartsProviderError('AION propôs operações sem chamadas', 'FORMAT');
      if (payload.calls.length > GMJ_AION_MAX_PROPOSED_CALLS) throw new ChartsProviderError(`AION propôs ${payload.calls.length} chamadas (máximo ${GMJ_AION_MAX_PROPOSED_CALLS})`, 'FORMAT');
      const calls: ChartsToolCall[] = payload.calls.map((raw, index) => {
        const item = raw as { operationId?: unknown; name?: unknown; arguments?: unknown };
        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim()) throw new ChartsProviderError('proposta do AION com chamada sem nome', 'FORMAT');
        const operationId = typeof item.operationId === 'string' && item.operationId.trim() ? item.operationId.trim().slice(0, 80) : `${envelope.requestId}:${index + 1}`;
        return { id: operationId, name: item.name.trim(), args: item.arguments ?? {} };
      });
      return this.turn(calls, pickText(payload.text), envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
    }

    if (status === 'final_draft') {
      if (typeof payload.draftDigest === 'string' && payload.draftDigest.trim()) {
        const actual = `sha256:${sha256Hex(canonicalJson(request.context?.draft ?? null))}`;
        if (payload.draftDigest.trim() !== actual) throw new ChartsProviderError('resposta do adaptador AION fora de sincronia: draftDigest', 'FORMAT');
      }
      return this.turn([], pickText(payload.text) || 'Rascunho finalizado.', envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
    }

    const question = pickText(payload.question) || pickText(payload.text) || 'Preciso de mais informações para continuar.';
    return this.turn([], question, envelope, status, tokens(usage.inputTokens), tokens(usage.outputTokens), servedModel);
  }

  private echoProblem(payload: GmjAionResponse, envelope: GmjAionEnvelope): string | null {
    if (payload.requestId !== envelope.requestId) return 'requestId';
    if (payload.conversationId !== envelope.conversationId) return 'conversationId';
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

/** Compara assinaturas em tempo constante (para o simulador e testes de integração). */
export function signaturesMatch(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
