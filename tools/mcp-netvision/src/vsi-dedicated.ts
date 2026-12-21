import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { DedicatedConfig } from "./vsi-dedicated-config.js";
import { decideMcpRole, isOperationalCall, registerVsiMcpTools, type RoleDecision } from "./vsi-tools.js";

/**
 * MCP DEDICADO ao diagnostico VSI/VPLS (B2, R3.2).
 *
 * So registra as 8 ferramentas VSI (nenhuma ferramenta de repositorio, build, banco, migration ou outra). Nao fala com
 * equipamento algum: apenas repassa a `POST /api/vsi-mcp/tools/:tool` da API, onde ficam RBAC, aprovacao one-shot,
 * perfil por host, politica de comandos somente leitura, cofre de credenciais e auditoria. Esta camada acrescenta, ANTES
 * de qualquer chamada a API: autenticacao do cliente MCP, allowlist de equipamentos (F1A sempre excluida), limite de
 * concorrencia, prazo por chamada, cancelamento e RETENCAO DA VAGA ate a API provar que nenhuma sessao SSH segue ativa.
 *
 * CANCELAMENTO: cancelar/expirar a chamada MCP NAO prova que o SSH terminou. A API derruba a sessao quando o cliente HTTP
 * desconecta (R3.2), mas esta instancia nunca assume isso: apos timeout/cancelamento a vaga fica RETIDA ate que
 * `GET /api/vsi-mcp/status` informe `liveSessions === 0` em duas sondagens seguidas, ou ate o teto `cancelHoldMs`.
 * Enquanto retida, qualquer nova execucao ao vivo e recusada (`PREVIOUS_MAY_BE_ACTIVE`).
 */

export const SERVICE_NAME = "gmj-netvision-mcp-vsi";
const REDACTED_KEYS = /(?:password|community|encryptedpayload|encryption_key|database_url|token|secret|authorization|approvalid)/i;
const AUTH_FAILURE_DELAY_MS = 200;
const IDLE_POLL_MS = 1_000;

export type LogSink = (line: string) => void;

export interface Deps {
  fetchImpl?: typeof fetch;
  log?: LogSink;
  now?: () => number;
  /** Intervalo da sondagem de ociosidade da API apos cancelamento (testes usam valores menores). */
  idlePollMs?: number;
}

type Result = { content: Array<{ type: "text"; text: string }> };
const text = (value: unknown): Result => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });
const refuse = (code: string, message: string): Result => text({ status: "ERROR", code, message });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = REDACTED_KEYS.test(k) ? "[REDACTED]" : sanitize(v);
    return out;
  }
  return value;
}

/** Remove qualquer ocorrencia dos segredos de um texto (defesa em profundidade; nada deveria conter). */
export function scrubSecrets(value: string, secrets: readonly string[]): string {
  let out = value;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[REMOVIDO]");
  return out;
}

/** hostIds citados por uma chamada de ferramenta (hostId simples ou as pontas a/b do compare). */
export function hostIdsOf(args: unknown): string[] {
  const a = (args ?? {}) as { hostId?: unknown; a?: { hostId?: unknown }; b?: { hostId?: unknown } };
  return [a.hostId, a.a?.hostId, a.b?.hostId].filter((v): v is string => typeof v === "string");
}

export type ScopeVerdict = { ok: true } | { ok: false; code: "HOST_DENIED" | "HOST_NOT_ALLOWED" | "HOST_REQUIRED"; message: string };

/** Escopo FECHADO: toda ferramenta (inclusive persistida) tem de citar equipamentos presentes na allowlist e fora da lista de excluidos. */
export function checkScope(cfg: Pick<DedicatedConfig, "allowedHostIds" | "deniedHostIds">, ids: readonly string[]): ScopeVerdict {
  if (ids.length === 0) return { ok: false, code: "HOST_REQUIRED", message: "A chamada nao identifica o equipamento" };
  for (const id of ids) if (cfg.deniedHostIds.has(id)) return { ok: false, code: "HOST_DENIED", message: "Equipamento excluido do diagnostico VSI" };
  for (const id of ids) if (!cfg.allowedHostIds.has(id)) return { ok: false, code: "HOST_NOT_ALLOWED", message: "Equipamento fora do escopo desta instancia" };
  return { ok: true };
}

/**
 * Semaforo sem fila. Uma vaga pode ficar RETIDA (`hold`) ate uma prova externa de que a execucao anterior terminou.
 */
export class LiveLimiter {
  private active = 0;
  private held = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;
  constructor(private readonly max: number) {}

  tryAcquire(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
    };
  }

  /**
   * Mantem a vaga ocupada ate `confirmIdle()` dar true em 2 sondagens seguidas OU ate `capMs`. So entao libera.
   * Retorna uma promessa (resolvida na liberacao) apenas para testes/observabilidade.
   */
  hold(release: () => void, confirmIdle: () => Promise<boolean>, capMs: number, pollMs: number, onEvent?: (e: { reason: "CONFIRMED_IDLE" | "CAP_REACHED"; heldMs: number }) => void): Promise<void> {
    this.held++;
    const started = Date.now();
    return new Promise<void>((resolve) => {
      let ok = 0;
      let done = false;
      const finish = (reason: "CONFIRMED_IDLE" | "CAP_REACHED") => {
        if (done) return;
        done = true;
        this.held--;
        release();
        onEvent?.({ reason, heldMs: Date.now() - started });
        resolve();
      };
      const tick = async () => {
        if (done || this.closed) return;
        if (Date.now() - started >= capMs) return finish("CAP_REACHED");
        let idle = false;
        try { idle = await confirmIdle(); } catch { idle = false; }
        ok = idle ? ok + 1 : 0;
        if (ok >= 2) return finish("CONFIRMED_IDLE");
        const t = setTimeout(() => { this.timers.delete(t); void tick(); }, pollMs);
        t.unref();
        this.timers.add(t);
      };
      void tick();
    });
  }

  get inFlight(): number {
    return this.active;
  }
  /** Vagas retidas por incerteza (execucao anterior que pode ainda estar ativa). */
  get heldSlots(): number {
    return this.held;
  }
  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
}

/** Identificador de correlacao (opcional, vindo do chamador no cabecalho `x-correlation-id`): so e repassado e registrado, nunca interpretado. */
const CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/;
export function correlationIdOf(req: Pick<IncomingMessage, "headers">): string | undefined {
  const raw = req.headers["x-correlation-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && CORRELATION_ID.test(value) ? value : undefined;
}

interface CallContext {
  signal?: AbortSignal | undefined;
  /** Correlacao da chamada (usuario/aprovacao/chamada MCP/comando SSH): repassada a API no cabecalho `x-correlation-id`. */
  correlationId?: string | undefined;
  /** A API respondeu (qualquer status): a execucao terminou do lado dela. Falso em timeout/cancelamento/falha de rede. */
  ended: boolean;
}

export class ApiClient {
  private cookie: string | null = null;
  private loggedAt = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  constructor(private readonly cfg: DedicatedConfig, deps: Deps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  private async login(signal?: AbortSignal): Promise<boolean> {
    this.cookie = null;
    try {
      const response = await this.fetchImpl(`${this.cfg.apiBaseUrl}/api/auth/login`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ usernameOrEmail: this.cfg.serviceUsername, password: this.cfg.servicePassword }),
        signal: combine(signal, 15_000),
      });
      if (!response.ok) return false;
      const m = /(?:^|[;,]\s*)netvision_session=([^;,\s]+)/i.exec(response.headers.get("set-cookie") ?? "");
      this.cookie = m ? `netvision_session=${m[1]}` : null;
      this.loggedAt = this.now();
      return this.cookie !== null;
    } catch {
      return false;
    }
  }

  /** Encerra a sessao na API (melhor esforco, 3 s): nao deixa cookie valido para tras. */
  async logout(): Promise<void> {
    const cookie = this.cookie;
    this.cookie = null;
    if (!cookie) return;
    try {
      await this.fetchImpl(`${this.cfg.apiBaseUrl}/api/auth/logout`, { method: "POST", headers: { cookie, accept: "application/json" }, signal: AbortSignal.timeout(3_000) });
    } catch { /* melhor esforco */ }
  }

  /** Uma tentativa, mais UM relogin se a sessao expirou (401). Lanca em rede/timeout/cancelamento. */
  async request(method: "GET" | "POST", route: string, body: unknown, timeoutMs: number, signal?: AbortSignal, correlationId?: string): Promise<{ status: number; ok: boolean; body: unknown }> {
    // Sessao velha demais: encerra e abre outra (limita a vida do cookie ao teto configurado).
    if (this.cookie && this.now() - this.loggedAt > this.cfg.sessionMaxAgeMs) await this.logout();
    if (!this.cookie) await this.login(signal);
    const once = async () => {
      const headers: Record<string, string> = { accept: "application/json" };
      if (body !== undefined) headers["content-type"] = "application/json";
      if (this.cookie) headers.cookie = this.cookie;
      if (correlationId) headers["x-correlation-id"] = correlationId;
      const response = await this.fetchImpl(`${this.cfg.apiBaseUrl}${route}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: combine(signal, timeoutMs) });
      const raw = await response.text();
      let parsed: unknown = raw;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { /* mantem texto */ }
      return { status: response.status, ok: response.ok, body: parsed };
    };
    let result = await once();
    if (result.status === 401 && (await this.login(signal))) result = await once();
    return result;
  }
}

function combine(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const t = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, t]) : t;
}

export interface Dedicated {
  server: Server;
  limiter: LiveLimiter;
  /** Logout na API e fim das sondagens; chamar antes de encerrar o processo. */
  shutdown(): Promise<void>;
  close(): Promise<void>;
}

export function createDedicatedServer(cfg: DedicatedConfig, deps: Deps = {}): Dedicated {
  const secrets = [cfg.servicePassword, ...cfg.clientTokens];
  const log: LogSink = deps.log ?? ((line) => process.stdout.write(line + "\n"));
  const now = deps.now ?? Date.now;
  const emit = (event: Record<string, unknown>) => log(scrubSecrets(JSON.stringify({ ts: new Date(now()).toISOString(), service: SERVICE_NAME, ...event }), secrets));
  const api = new ApiClient(cfg, deps);
  const limiter = new LiveLimiter(cfg.maxConcurrentLive);
  const ctx = new AsyncLocalStorage<CallContext>();
  const tokenDigests = cfg.clientTokens.map((t) => createHash("sha256").update(t).digest());
  const idlePollMs = deps.idlePollMs ?? IDLE_POLL_MS;

  // Papel da conta de servico: so OPERATOR executa; a identidade devolvida pela API tem de ser a configurada.
  let roleCache: { at: number; decision: RoleDecision } | null = null;
  const roleGuard = async (): Promise<RoleDecision> => {
    const t = now();
    if (roleCache && t - roleCache.at < (roleCache.decision.allowed ? 60_000 : 10_000)) return roleCache.decision;
    let decision: RoleDecision;
    try {
      const r = await api.request("GET", "/api/auth/me", undefined, 10_000, ctx.getStore()?.signal);
      const user = r.ok ? (r.body as { user?: { role?: unknown; username?: unknown } } | null)?.user : undefined;
      decision = user?.username === cfg.serviceUsername ? decideMcpRole(user?.role) : decideMcpRole(undefined);
    } catch {
      decision = decideMcpRole(undefined);
    }
    roleCache = { at: t, decision };
    // Recusa de papel acontece ANTES de qualquer chamada de execucao a API: nao ha execucao a reter.
    if (!decision.allowed) { const s = ctx.getStore(); if (s) s.ended = true; }
    return decision;
  };

  const callApi = async (tool: string, args: unknown): Promise<string> => {
    const store = ctx.getStore();
    try {
      const r = await api.request("POST", `/api/vsi-mcp/tools/${tool}`, args, cfg.toolTimeoutMs, store?.signal, store?.correlationId);
      if (store) store.ended = true; // a API respondeu: do lado dela a execucao terminou
      if (r.status === 401) roleCache = null; // sessao/conta revogada: reavalia o papel na proxima chamada
      return scrubSecrets(JSON.stringify({ status: r.status, ok: r.ok, body: sanitize(r.body) }, null, 2), secrets);
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      const code = name === "TimeoutError" ? "API_TIMEOUT" : name === "AbortError" ? "CANCELLED" : "API_UNAVAILABLE";
      return JSON.stringify({ status: 0, ok: false, body: { status: "ERROR", code, message: code === "API_TIMEOUT" ? "A API nao respondeu no prazo; esta instancia so aceita nova execucao apos a API confirmar 0 sessoes SSH ativas" : code === "CANCELLED" ? "Chamada cancelada pelo cliente; nova execucao so apos a API confirmar 0 sessoes SSH ativas" : "API indisponivel" } });
    }
  };

  // A API confirma que nao ha sessao SSH de diagnostico aberta (`liveSessions` numerico e zero).
  const apiIdle = async (): Promise<boolean> => {
    const r = await api.request("GET", "/api/vsi-mcp/status", undefined, 5_000);
    const live = (r.body as { liveSessions?: unknown } | null)?.liveSessions;
    return r.ok && typeof live === "number" && live === 0;
  };

  type Handler = (args: unknown, extra?: { signal?: AbortSignal }) => Promise<Result>;
  // Registrador intermediario: o escopo, o limite e a auditoria ficam ANTES do handler padrao (papel + chamada a API).
  const build = (correlationId?: string): McpServer => {
    const corr = correlationId ? { correlationId } : {};
    const mcp = new McpServer({ name: SERVICE_NAME, version: "0.2.0" });
    const registrar = {
      registerTool: (name: string, config: unknown, handler: Handler) =>
        (mcp as unknown as { registerTool: (n: string, c: unknown, h: Handler) => unknown }).registerTool(name, config, async (args, extra) => {
          const started = now();
          const ids = hostIdsOf(args);
          const scope = checkScope(cfg, ids);
          if (!scope.ok) {
            emit({ event: "tool-call", tool: name, outcome: "REJECTED", code: scope.code, hostIds: ids, ...corr });
            return refuse(scope.code, scope.message);
          }
          const operational = isOperationalCall(name, args);
          let release: (() => void) | null = null;
          if (operational) {
            release = limiter.tryAcquire();
            if (!release) {
              const code = limiter.heldSlots > 0 ? "PREVIOUS_MAY_BE_ACTIVE" : "BUSY";
              emit({ event: "tool-call", tool: name, outcome: "REJECTED", code, hostIds: ids, ...corr });
              return refuse(code, code === "BUSY" ? "Ja ha uma execucao ao vivo em andamento nesta instancia" : "Uma execucao anterior cancelada/expirada ainda pode estar ativa na API; aguarde a confirmacao de ociosidade");
            }
          }
          const store: CallContext = { signal: extra?.signal, ended: false, ...corr };
          try {
            const out = await ctx.run(store, () => handler(args, extra));
            let code: string | undefined;
            try { const j = JSON.parse(out.content[0]?.text ?? "{}") as { code?: string; body?: { code?: string } }; code = j.code ?? j.body?.code; } catch { /* texto livre */ }
            emit({ event: "tool-call", tool: name, operational, outcome: code ? "REFUSED_OR_ERROR" : "FORWARDED", ...(code ? { code } : {}), hostIds: ids, durationMs: now() - started, ...corr });
            return out;
          } catch {
            emit({ event: "tool-call", tool: name, operational, outcome: "INTERNAL_ERROR", hostIds: ids, durationMs: now() - started, ...corr });
            return refuse("INTERNAL_ERROR", "Falha interna da instancia MCP dedicada");
          } finally {
            if (release) {
              // Execucao ao vivo que NAO terminou comprovadamente (timeout/cancelamento/rede): retem a vaga ate a API provar ociosidade.
              if (!store.ended) {
                emit({ event: "slot-held", tool: name, capMs: cfg.cancelHoldMs, ...corr });
                void limiter.hold(release, apiIdle, cfg.cancelHoldMs, idlePollMs, (e) => emit({ event: "slot-released", ...e }));
              } else release();
            }
          }
        }),
    };
    registerVsiMcpTools(registrar, callApi, roleGuard);
    return mcp;
  };

  const authorized = (req: IncomingMessage): boolean => {
    const m = /^Bearer\s+(\S{8,512})$/.exec(req.headers.authorization ?? "");
    if (!m) return false;
    const digest = createHash("sha256").update(m[1]!).digest();
    // Compara com TODOS os tokens aceitos, sem saida antecipada (tempo constante em relacao ao conteudo).
    let match = false;
    for (const d of tokenDigests) if (timingSafeEqual(digest, d)) match = true;
    return match;
  };
  const json = (res: ServerResponse, code: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(code, { "content-type": "application/json", ...extra });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    try {
      const url = (req.url ?? "").split("?")[0];
      if (url === "/health" && req.method === "GET") return json(res, 200, { status: "ok", service: SERVICE_NAME });
      if (url !== "/mcp") return json(res, 404, { error: "Not found" });
      if (!authorized(req)) {
        emit({ event: "auth", outcome: "DENIED" });
        await sleep(AUTH_FAILURE_DELAY_MS); // freia tentativa em massa sem abrir caminho para negar servico ao token valido
        return json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      }
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" }, { allow: "POST" });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined as unknown as () => string });
      const mcp = build(correlationIdOf(req));
      await mcp.connect(transport as unknown as Parameters<typeof mcp.connect>[0]);
      res.on("close", () => { void transport.close(); void mcp.close(); });
      await transport.handleRequest(req, res);
    } catch {
      emit({ event: "http", outcome: "INTERNAL_ERROR" });
      if (!res.headersSent) json(res, 500, { error: "Internal MCP server error" });
      else res.end();
    }
  });
  // Limites de conexao: nada de requisicoes penduradas indefinidamente.
  server.requestTimeout = cfg.toolTimeoutMs + 15_000;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 50;

  return {
    server,
    limiter,
    shutdown: async () => {
      limiter.close();
      await api.logout();
    },
    close: () => new Promise<void>((resolve) => { limiter.close(); server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
