import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { DedicatedConfig } from "./vsi-dedicated-config.js";
import { decideMcpRole, isOperationalCall, registerVsiMcpTools, type RoleDecision } from "./vsi-tools.js";

/**
 * MCP DEDICADO ao diagnostico VSI/VPLS (B2).
 *
 * So registra as 8 ferramentas VSI (nenhuma ferramenta de repositorio, build, banco, migration ou outra). Nao fala com
 * equipamento algum: apenas repassa a `POST /api/vsi-mcp/tools/:tool` da API, onde ficam RBAC, aprovacao one-shot,
 * perfil por host, politica de comandos somente leitura, cofre de credenciais e auditoria. Esta camada acrescenta, ANTES
 * de qualquer chamada a API: autenticacao do cliente MCP, allowlist de equipamentos (F1A sempre excluida), limite de
 * concorrencia, prazo por chamada e cancelamento.
 */

export const SERVICE_NAME = "gmj-netvision-mcp-vsi";
const REDACTED_KEYS = /(?:password|community|encryptedpayload|encryption_key|database_url|token|secret|authorization|approvalid)/i;

export type LogSink = (line: string) => void;

export interface Deps {
  fetchImpl?: typeof fetch;
  log?: LogSink;
  now?: () => number;
}

type Result = { content: Array<{ type: "text"; text: string }> };
const text = (value: unknown): Result => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });
const refuse = (code: string, message: string): Result => text({ status: "ERROR", code, message });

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

/** Semaforo sem fila: se nao ha vaga, recusa na hora (BUSY). */
export class LiveLimiter {
  private active = 0;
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
  get inFlight(): number {
    return this.active;
  }
}

interface CallContext { signal?: AbortSignal | undefined }

export class ApiClient {
  private cookie: string | null = null;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly cfg: DedicatedConfig, deps: Deps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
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
      return this.cookie !== null;
    } catch {
      return false;
    }
  }

  /** Uma tentativa, mais UM relogin se a sessao expirou (401). Lanca em rede/timeout/cancelamento. */
  async request(method: "GET" | "POST", route: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{ status: number; ok: boolean; body: unknown }> {
    if (!this.cookie) await this.login(signal);
    const once = async () => {
      const headers: Record<string, string> = { accept: "application/json" };
      if (body !== undefined) headers["content-type"] = "application/json";
      if (this.cookie) headers.cookie = this.cookie;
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
  close(): Promise<void>;
}

export function createDedicatedServer(cfg: DedicatedConfig, deps: Deps = {}): Dedicated {
  const secrets = [cfg.servicePassword, cfg.clientToken];
  const log: LogSink = deps.log ?? ((line) => process.stdout.write(line + "\n"));
  const now = deps.now ?? Date.now;
  const emit = (event: Record<string, unknown>) => log(scrubSecrets(JSON.stringify({ ts: new Date(now()).toISOString(), service: SERVICE_NAME, ...event }), secrets));
  const api = new ApiClient(cfg, deps);
  const limiter = new LiveLimiter(cfg.maxConcurrentLive);
  const ctx = new AsyncLocalStorage<CallContext>();
  const tokenDigest = createHash("sha256").update(cfg.clientToken).digest();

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
    return decision;
  };

  const callApi = async (tool: string, args: unknown): Promise<string> => {
    try {
      const r = await api.request("POST", `/api/vsi-mcp/tools/${tool}`, args, cfg.toolTimeoutMs, ctx.getStore()?.signal);
      if (r.status === 401) roleCache = null;
      return scrubSecrets(JSON.stringify({ status: r.status, ok: r.ok, body: sanitize(r.body) }, null, 2), secrets);
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      const code = name === "TimeoutError" ? "API_TIMEOUT" : name === "AbortError" ? "CANCELLED" : "API_UNAVAILABLE";
      return JSON.stringify({ status: 0, ok: false, body: { status: "ERROR", code, message: code === "API_TIMEOUT" ? "A API nao respondeu no prazo; a sessao SSH, se aberta, termina pelos limites da API" : code === "CANCELLED" ? "Chamada cancelada pelo cliente" : "API indisponivel" } });
    }
  };

  type Handler = (args: unknown, extra?: { signal?: AbortSignal }) => Promise<Result>;
  // Registrador intermediario: o escopo, o limite e a auditoria ficam ANTES do handler padrao (papel + chamada a API).
  const build = (): McpServer => {
    const mcp = new McpServer({ name: SERVICE_NAME, version: "0.1.0" });
    const registrar = {
      registerTool: (name: string, config: unknown, handler: Handler) =>
        (mcp as unknown as { registerTool: (n: string, c: unknown, h: Handler) => unknown }).registerTool(name, config, async (args, extra) => {
          const started = now();
          const ids = hostIdsOf(args);
          const scope = checkScope(cfg, ids);
          if (!scope.ok) {
            emit({ event: "tool-call", tool: name, outcome: "REJECTED", code: scope.code, hostIds: ids });
            return refuse(scope.code, scope.message);
          }
          const operational = isOperationalCall(name, args);
          let release: (() => void) | null = null;
          if (operational) {
            release = limiter.tryAcquire();
            if (!release) {
              emit({ event: "tool-call", tool: name, outcome: "REJECTED", code: "BUSY", hostIds: ids });
              return refuse("BUSY", "Ja ha uma execucao ao vivo em andamento nesta instancia");
            }
          }
          try {
            const out = await ctx.run({ signal: extra?.signal }, () => handler(args, extra));
            let code: string | undefined;
            try { const j = JSON.parse(out.content[0]?.text ?? "{}") as { code?: string; body?: { code?: string } }; code = j.code ?? j.body?.code; } catch { /* texto livre */ }
            emit({ event: "tool-call", tool: name, operational, outcome: code ? "REFUSED_OR_ERROR" : "FORWARDED", ...(code ? { code } : {}), hostIds: ids, durationMs: now() - started });
            return out;
          } catch {
            emit({ event: "tool-call", tool: name, operational, outcome: "INTERNAL_ERROR", hostIds: ids, durationMs: now() - started });
            return refuse("INTERNAL_ERROR", "Falha interna da instancia MCP dedicada");
          } finally {
            release?.();
          }
        }),
    };
    registerVsiMcpTools(registrar, callApi, roleGuard);
    return mcp;
  };

  const authorized = (req: IncomingMessage): boolean => {
    const header = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S{8,512})$/.exec(header);
    return m ? timingSafeEqual(createHash("sha256").update(m[1]!).digest(), tokenDigest) : false;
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
        return json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      }
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" }, { allow: "POST" });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const mcp = build();
      await mcp.connect(transport);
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
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
