/**
 * Simulador local do adaptador GMJ AION (lado HERMES) para testes de laboratório.
 *
 * Implementa o protocolo `/v1/aion/charts/turn` 0.2.0 (CONTRATO-INTEGRACAO-v0.2.0): valida Bearer (identidade de
 * serviço) e HMAC do corpo com chave própria identificada por `X-NetVision-Key-Id` (aceita duas chaves durante uma
 * transição de rotação), envelope (turnId/round/limites), expiração, replay/idempotência e devolve respostas
 * roteirizadas (`proposes_operations`, `final_draft`, `needs_input`, `denied`, `cancelled`, `error`) ou falhas
 * injetadas. Nunca contacta a Internet nem executa ferramentas: é o NetVision que executa localmente as chamadas.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import {
  GMJ_AION_AUTH_SCHEME,
  GMJ_AION_PROTOCOL_VERSION,
  GMJ_AION_TURN_PATH,
  canonicalJson,
  secretsMatch,
  sha256Hex,
  signatureOf,
  signaturesMatch,
  type GmjAionEnvelope,
  type GmjAionHmacKey,
  type GmjAionResponse,
} from '../infrastructure/chart-aion/gmj-aion-provider';

export type SimulatorStepStatus = 'proposes_operations' | 'final_draft' | 'needs_input' | 'denied' | 'cancelled' | 'error';

export interface SimulatorStep {
  status: SimulatorStepStatus;
  calls?: Array<{ operationId?: string; name: string; arguments?: unknown }>;
  text?: string;
  question?: string;
  /** `'auto'` (omissão em `final_draft`) calcula o digest do rascunho recebido no envelope. */
  draftDigest?: 'auto' | string;
  /** Omite `draftDigest` num `final_draft` (resposta inválida: o NetVision tem de recusar). */
  omitDraftDigest?: boolean;
  error?: { code?: string };
  /** Falhas injetadas. */
  httpStatus?: number;
  invalidJson?: boolean;
  wrongEcho?: Partial<Pick<GmjAionResponse, 'requestId' | 'conversationId' | 'turnId' | 'round' | 'draftRevision' | 'contractDigest'>>;
  delayMs?: number;
  /** Nunca responde: o cliente tem de abortar pelo timeout. */
  hang?: boolean;
}

export interface SimulatorReceived {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  envelope: GmjAionEnvelope | null;
  authorizationOk: boolean;
  keyId: string | null;
  signatureOk: boolean;
  envelopeOk: boolean;
  envelopeProblem: string | null;
  replay: boolean;
  step: number | null;
  responseStatus: number | null;
  responseBody: GmjAionResponse | null;
}

export interface GmjAionSimulatorOptions {
  /** Token de identidade de serviço esperado no cabeçalho Authorization. */
  bearer: string;
  /** Chave HMAC ativa (identificada por keyId). */
  hmacKey: GmjAionHmacKey;
  /** Chaves HMAC anteriores ainda aceites durante a transição de rotação (máximo duas no total). */
  previousHmacKeys?: GmjAionHmacKey[];
  /** Fila de respostas (uma por volta). Esgotada a fila: `final_draft` neutro. */
  steps?: SimulatorStep[];
  planner?: (envelope: GmjAionEnvelope, context: { step: number; received: readonly SimulatorReceived[] }) => SimulatorStep | Promise<SimulatorStep>;
  now?: () => number;
}

export interface GmjAionSimulator {
  url: string;
  /** Todos os pedidos recebidos (inclui recusados e abortados). */
  readonly requests: SimulatorReceived[];
  /** Pedidos aceites (HTTP 200 com resposta). */
  accepted(): SimulatorReceived[];
  close(): Promise<void>;
}

function headerOf(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

export function gmjAionEnvelopeProblemOf(raw: string, now: number): { envelope: GmjAionEnvelope | null; problem: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { envelope: null, problem: 'json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { envelope: null, problem: 'object' };
  const env = parsed as Partial<GmjAionEnvelope>;
  if (env.protocolVersion !== GMJ_AION_PROTOCOL_VERSION) return { envelope: null, problem: 'protocolVersion' };
  if (typeof env.requestId !== 'string' || !env.requestId) return { envelope: null, problem: 'requestId' };
  if (typeof env.conversationId !== 'string' || !env.conversationId) return { envelope: null, problem: 'conversationId' };
  if (typeof env.turnId !== 'string' || !env.turnId) return { envelope: null, problem: 'turnId' };
  if (typeof env.round !== 'number' || !Number.isInteger(env.round) || env.round < 1) return { envelope: null, problem: 'round' };
  if (typeof env.nonce !== 'string' || !env.nonce) return { envelope: null, problem: 'nonce' };
  if (typeof env.expiresAt !== 'string' || !(Date.parse(env.expiresAt) > now)) return { envelope: null, problem: 'expiresAt' };
  if (typeof env.operator !== 'string' || !env.operator) return { envelope: null, problem: 'operator' };
  if (typeof env.userSubject !== 'string' || !env.userSubject.startsWith('nv-')) return { envelope: null, problem: 'userSubject' };
  if (typeof env.draftRevision !== 'number' || !Number.isFinite(env.draftRevision)) return { envelope: null, problem: 'draftRevision' };
  if (typeof env.contractDigest !== 'string' || !env.contractDigest.startsWith('sha256:')) return { envelope: null, problem: 'contractDigest' };
  if (!Array.isArray(env.allowedToolSchemas) || env.allowedToolSchemas.length === 0) return { envelope: null, problem: 'allowedToolSchemas' };
  if (!env.intent || typeof env.intent !== 'object' || typeof env.intent.text !== 'string') return { envelope: null, problem: 'intent' };
  if (!Array.isArray(env.toolResults)) return { envelope: null, problem: 'toolResults' };
  const limits = env.limits as unknown;
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return { envelope: null, problem: 'limits' };
  const record = limits as Record<string, unknown>;
  for (const key of ['maxOutputTokens', 'maxRoundsPerMessage', 'maxToolCallsPerMessage', 'maxToolCallsPerRound', 'maxOperationsPerApply', 'maxOperationsPerMessage', 'maxPanels', 'remainingRounds', 'remainingToolCalls']) {
    if (typeof record[key] !== 'number' || !Number.isFinite(record[key] as number)) return { envelope: null, problem: `limits.${key}` };
  }
  if (typeof record.profile !== 'string' || !record.profile) return { envelope: null, problem: 'limits.profile' };
  return { envelope: env as GmjAionEnvelope, problem: null };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

export async function startGmjAionSimulator(options: GmjAionSimulatorOptions): Promise<GmjAionSimulator> {
  const now = options.now ?? (() => Date.now());
  const queue = [...(options.steps ?? [])];
  const requests: SimulatorReceived[] = [];
  const acceptedKeys = [options.hmacKey, ...(options.previousHmacKeys ?? [])].slice(0, 2);
  const replayCache = new Map<string, { bodyHash: string; status: number; body: GmjAionResponse }>();
  let stepIndex = 0;

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulator_failure' }));
    });
  });

  const respondJson = (res: ServerResponse, status: number, body: unknown) => {
    if (res.writableEnded) return;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    const rawBody = req.method === 'POST' ? await readBody(req) : '';
    const entry: SimulatorReceived = {
      method: req.method ?? '',
      path: path ?? '',
      headers: { ...req.headers },
      rawBody,
      envelope: null,
      authorizationOk: false,
      keyId: null,
      signatureOk: false,
      envelopeOk: false,
      envelopeProblem: null,
      replay: false,
      step: null,
      responseStatus: null,
      responseBody: null,
    };
    requests.push(entry);
    if (req.method !== 'POST' || path !== GMJ_AION_TURN_PATH) {
      entry.responseStatus = 404;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    const scheme = `${GMJ_AION_AUTH_SCHEME} `;
    const authz = headerOf(req, 'authorization');
    entry.authorizationOk = authz.startsWith(scheme) && secretsMatch(options.bearer, authz.slice(scheme.length));
    const keyId = headerOf(req, 'x-netvision-key-id');
    entry.keyId = keyId || null;
    const key = acceptedKeys.find((item) => item.keyId === keyId) ?? null;
    entry.signatureOk = key !== null && entry.authorizationOk && signaturesMatch(signatureOf(key.secret, rawBody), headerOf(req, 'x-netvision-signature'));
    if (!entry.authorizationOk || key === null || !entry.signatureOk) {
      entry.responseStatus = 401;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const { envelope, problem } = gmjAionEnvelopeProblemOf(rawBody, now());
    entry.envelope = envelope;
    entry.envelopeProblem = problem;
    entry.envelopeOk = problem === null && envelope !== null;
    if (!envelope || problem) {
      entry.responseStatus = 400;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_envelope', detail: problem }));
      return;
    }
    const replayKey = `${envelope.requestId}#${envelope.nonce}`;
    const bodyHash = sha256Hex(rawBody);
    const seen = replayCache.get(replayKey);
    if (seen) {
      if (seen.bodyHash !== bodyHash) {
        entry.responseStatus = 409;
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'replay_conflict' }));
        return;
      }
      entry.replay = true;
      entry.responseStatus = seen.status;
      entry.responseBody = seen.body;
      res.writeHead(seen.status, { 'content-type': 'application/json', 'x-hermes-replay': '1' });
      res.end(JSON.stringify(seen.body));
      return;
    }
    const index = stepIndex;
    stepIndex += 1;
    entry.step = index;
    const step: SimulatorStep = options.planner ? await options.planner(envelope, { step: index, received: requests }) : (queue.shift() ?? { status: 'final_draft', text: 'Sem operações propostas.' });
    if (step.hang) {
      await new Promise<void>((resolve) => {
        res.on('close', () => resolve());
        req.on('close', () => resolve());
      });
      return;
    }
    if (step.delayMs) {
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      await sleep(step.delayMs, abort.signal);
      if (res.writableEnded || res.destroyed) return;
    }
    if (step.invalidJson) {
      entry.responseStatus = 200;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{ isto não é json');
      return;
    }
    if (step.httpStatus && step.httpStatus >= 400) {
      entry.responseStatus = step.httpStatus;
      entry.responseBody = { error: step.error?.code ?? 'simulated_failure' };
      res.writeHead(step.httpStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(entry.responseBody));
      return;
    }
    const draftDigest =
      step.status === 'final_draft' && !step.omitDraftDigest
        ? step.draftDigest && step.draftDigest !== 'auto'
          ? step.draftDigest
          : `sha256:${sha256Hex(canonicalJson(envelope.draft))}`
        : undefined;
    const body: GmjAionResponse = {
      protocolVersion: GMJ_AION_PROTOCOL_VERSION,
      requestId: envelope.requestId,
      conversationId: envelope.conversationId,
      turnId: envelope.turnId,
      round: envelope.round,
      draftRevision: envelope.draftRevision,
      contractDigest: envelope.contractDigest,
      status: step.status,
      ...(step.text !== undefined ? { text: step.text } : {}),
      ...(step.question !== undefined ? { question: step.question } : {}),
      ...(step.calls !== undefined ? { calls: step.calls } : {}),
      ...(draftDigest !== undefined ? { draftDigest } : {}),
      ...(step.status === 'error' ? { error: step.error ?? { code: 'SIM_ERROR' } } : {}),
      model: 'hermes-sim/deepseek-v4.1-flash',
      usage: { inputTokens: 120, outputTokens: 40 },
      ...(step.wrongEcho ?? {}),
    };
    entry.responseStatus = 200;
    entry.responseBody = body;
    replayCache.set(replayKey, { bodyHash, status: 200, body });
    respondJson(res, 200, body);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    accepted: () => requests.filter((item) => item.responseStatus === 200 && item.responseBody !== null),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** Hash auxiliar para testes de replay (mesmo corpo ⇒ mesma idempotência lógica). */
export function simulatorBodyHash(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}