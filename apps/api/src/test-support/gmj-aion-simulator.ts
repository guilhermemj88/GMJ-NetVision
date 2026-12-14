/**
 * Simulador local do adaptador GMJ AION (lado HERMES) para testes de laboratório.
 *
 * Implementa apenas o protocolo `/v1/aion/charts/turn` descrito em CONTRATO-INTEGRACAO-v0.1.0.md: valida Bearer +
 * HMAC, envelope, expiração, replay/idempotência e devolve respostas roteirizadas (`proposes_operations`,
 * `final_draft`, `needs_input`, `denied`, `cancelled`, `error`) ou falhas injetadas. Nunca contacta a Internet nem
 * executa ferramentas: é o NetVision que executa localmente as chamadas propostas.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import {
  GMJ_AION_PROTOCOL_VERSION,
  GMJ_AION_TURN_PATH,
  canonicalJson,
  sha256Hex,
  signatureOf,
  signaturesMatch,
  type GmjAionEnvelope,
  type GmjAionResponse,
} from '../infrastructure/chart-aion/gmj-aion-provider';

export type SimulatorStepStatus = 'proposes_operations' | 'final_draft' | 'needs_input' | 'denied' | 'cancelled' | 'error';

export interface SimulatorStep {
  status: SimulatorStepStatus;
  calls?: Array<{ operationId?: string; name: string; arguments?: unknown }>;
  text?: string;
  question?: string;
  /** `'auto'` calcula o digest do rascunho recebido no envelope (simula confirmação do rascunho aplicado). */
  draftDigest?: 'auto' | string;
  error?: { code?: string };
  /** Falhas injetadas. */
  httpStatus?: number;
  invalidJson?: boolean;
  wrongEcho?: Partial<Pick<GmjAionResponse, 'requestId' | 'conversationId' | 'draftRevision' | 'contractDigest'>>;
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
  signatureOk: boolean;
  envelopeOk: boolean;
  envelopeProblem: string | null;
  replay: boolean;
  step: number | null;
  responseStatus: number | null;
  responseBody: GmjAionResponse | null;
}

export interface GmjAionSimulatorOptions {
  apiKey: string;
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

function envelopeProblemOf(raw: string, now: number): { envelope: GmjAionEnvelope | null; problem: string | null } {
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
  if (typeof env.nonce !== 'string' || !env.nonce) return { envelope: null, problem: 'nonce' };
  if (typeof env.expiresAt !== 'string' || !(Date.parse(env.expiresAt) > now)) return { envelope: null, problem: 'expiresAt' };
  if (typeof env.operator !== 'string' || !env.operator) return { envelope: null, problem: 'operator' };
  if (typeof env.userSubject !== 'string' || !env.userSubject.startsWith('nv-')) return { envelope: null, problem: 'userSubject' };
  if (typeof env.draftRevision !== 'number' || !Number.isFinite(env.draftRevision)) return { envelope: null, problem: 'draftRevision' };
  if (typeof env.contractDigest !== 'string' || !env.contractDigest.startsWith('sha256:')) return { envelope: null, problem: 'contractDigest' };
  if (!Array.isArray(env.allowedToolSchemas) || env.allowedToolSchemas.length === 0) return { envelope: null, problem: 'allowedToolSchemas' };
  if (!env.intent || typeof env.intent !== 'object' || typeof env.intent.text !== 'string') return { envelope: null, problem: 'intent' };
  if (!Array.isArray(env.toolResults)) return { envelope: null, problem: 'toolResults' };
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
    entry.authorizationOk = headerOf(req, 'authorization') === `Bearer ${options.apiKey}`;
    entry.signatureOk = entry.authorizationOk && signaturesMatch(signatureOf(options.apiKey, rawBody), headerOf(req, 'x-netvision-signature'));
    if (!entry.authorizationOk || !entry.signatureOk) {
      entry.responseStatus = 401;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const { envelope, problem } = envelopeProblemOf(rawBody, now());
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
      entry.responseBody = { error: 'simulated_failure' };
      res.writeHead(step.httpStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(entry.responseBody));
      return;
    }
    const body: GmjAionResponse = {
      protocolVersion: GMJ_AION_PROTOCOL_VERSION,
      requestId: envelope.requestId,
      conversationId: envelope.conversationId,
      draftRevision: envelope.draftRevision,
      contractDigest: envelope.contractDigest,
      status: step.status,
      ...(step.text !== undefined ? { text: step.text } : {}),
      ...(step.question !== undefined ? { question: step.question } : {}),
      ...(step.calls !== undefined ? { calls: step.calls } : {}),
      ...(step.draftDigest === 'auto' ? { draftDigest: `sha256:${sha256Hex(canonicalJson(envelope.draft))}` } : step.draftDigest ? { draftDigest: step.draftDigest } : {}),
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
