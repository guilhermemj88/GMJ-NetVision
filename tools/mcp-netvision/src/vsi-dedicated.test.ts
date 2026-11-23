/* eslint-disable @typescript-eslint/no-explicit-any -- teste: corpos JSON-RPC/HTTP dinamicos */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ConfigError, F1A_HOST_ID, describeConfig, loadDedicatedConfig, type CredentialReader, type DedicatedConfig } from "./vsi-dedicated-config.js";
import { checkScope, createDedicatedServer, hostIdsOf, scrubSecrets, type Dedicated } from "./vsi-dedicated.js";
import { cgroupLimitsCheck, networkSandboxCheck, sandboxVerdict } from "./vsi-dedicated-sandbox.js";
import { VSI_TOOL_DEFINITIONS } from "./vsi-tools.js";

// Tudo SINTETICO: nenhuma credencial, host ou equipamento reais.
const PASSWORD = "Sint3tica-Senha-MCP-VSI-0001";
const TOKEN = "Sint3tico-Token-Cliente-0002-ABCDEFGHIJKL";
const TOKEN2 = "Sint3tico-Token-Rotacao--0003-MNOPQRSTUVWX";
const PILOT = "host-pilot-6730";
const OTHER = "host-outro-6730";
const SVC = "svc-mcp-vsi";
const UUID = "11111111-1111-4111-8111-111111111111";

/* ------------------------------------------------------------------ configuracao ------------------------------------------------------------------ */
const okFiles: Record<string, string> = { "/cred/api-password": PASSWORD, "/cred/client-token": TOKEN };
const reader = (files: Record<string, string> = okFiles, mode = 0o400): CredentialReader => ({
  read(raw) {
    const file = raw.replace(/\\/g, "/"); // Windows de desenvolvimento: path.join usa barra invertida
    if (!(file in files)) throw new Error("ENOENT");
    return { text: files[file]! + "\n", mode, isFile: true, isSymlink: false, size: files[file]!.length };
  },
});
const baseEnv = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  CREDENTIALS_DIRECTORY: "/cred", NETVISION_MCP_VSI_USERNAME: SVC, MCP_VSI_ALLOWED_HOST_IDS: PILOT, PATH: "/usr/bin", ...over,
});
const refused = (env: NodeJS.ProcessEnv, r: CredentialReader = reader(), platform = "linux") => {
  try { loadDedicatedConfig(env, r, platform); return "NO_ERROR"; } catch (e) { return e instanceof ConfigError ? e.code : `OTHER:${String(e)}`; }
};

test("config valida: defaults seguros, F1A sempre excluida, segredos so por arquivo", () => {
  const c = loadDedicatedConfig(baseEnv(), reader());
  assert.equal(c.host, "127.0.0.1");
  assert.equal(c.port, 3343); // porta definitiva do dedicado
  assert.equal(c.apiBaseUrl, "http://127.0.0.1:3333");
  assert.equal(c.maxConcurrentLive, 1);
  assert.equal(c.servicePassword, PASSWORD);
  assert.deepEqual([...c.clientTokens], [TOKEN]);
  assert.equal(c.sandboxCheck, "required");
  assert.equal(c.sessionMaxAgeMs, 6 * 3_600_000);
  assert.equal(c.cancelHoldMs, 120_000);
  assert.ok(c.deniedHostIds.has(F1A_HOST_ID));
  assert.deepEqual([...c.allowedHostIds], [PILOT]);
});

test("config fail-closed: cada violacao impede a subida", () => {
  assert.equal(refused(baseEnv({ MCP_VSI_ALLOWED_HOST_IDS: "" })), "ALLOWLIST_EMPTY");
  assert.equal(refused(baseEnv({ MCP_VSI_ALLOWED_HOST_IDS: undefined })), "ALLOWLIST_EMPTY");
  assert.equal(refused(baseEnv({ MCP_VSI_ALLOWED_HOST_IDS: `${PILOT},${F1A_HOST_ID}` })), "ALLOWLIST_DENIED_OVERLAP");
  assert.equal(refused(baseEnv({ MCP_VSI_ALLOWED_HOST_IDS: `${OTHER}`, MCP_VSI_DENIED_HOST_IDS: OTHER })), "ALLOWLIST_DENIED_OVERLAP");
  assert.equal(refused(baseEnv({ MCP_VSI_ALLOWED_HOST_IDS: "id com espaco; rm" })), "ALLOWLIST_INVALID");
  assert.equal(refused(baseEnv({ NETVISION_MCP_VSI_USERNAME: "" })), "USERNAME_MISSING");
  assert.equal(refused(baseEnv({ MCP_VSI_PORT: "3334" })), "PORT_RESERVED");
  assert.equal(refused(baseEnv({ MCP_VSI_PORT: "3333" })), "PORT_RESERVED");
  assert.equal(refused(baseEnv({ MCP_VSI_PORT: "3335" })), "PORT_RESERVED"); // 3335 e EXCLUSIVA do MCP principal
  assert.equal(refused(baseEnv({ MCP_VSI_PORT: "80" })), "PORT_INVALID");
  assert.equal(refused(baseEnv({ MCP_VSI_HOST: "0.0.0.0" })), "HOST_NOT_LOOPBACK");
  assert.equal(refused(baseEnv({ NETVISION_API_URL: "http://10.0.0.5:3333" })), "API_URL_INVALID");
  assert.equal(refused(baseEnv({ NETVISION_API_URL: "ftp://127.0.0.1" })), "API_URL_INVALID");
  assert.equal(refused(baseEnv({ MCP_VSI_MAX_CONCURRENT_LIVE: "5" })), "LIMIT_INVALID");
  assert.equal(refused(baseEnv({ MCP_VSI_TOOL_TIMEOUT_MS: "50" })), "LIMIT_INVALID");
});

test("config recusa herdar segredos do .env compartilhado (senha do MCP principal, banco, chave do cofre)", () => {
  for (const k of ["NETVISION_MCP_PASSWORD", "NETVISION_MCP_USERNAME", "DATABASE_URL", "CREDENTIAL_ENCRYPTION_KEY", "ZABBIX_TOKEN", "MCP_VSI_PASSWORD", "MCP_VSI_CLIENT_TOKEN"])
    assert.equal(refused(baseEnv({ [k]: "qualquer-valor" })), "FORBIDDEN_ENV", k);
  // mensagem de erro nunca ecoa o valor
  try { loadDedicatedConfig(baseEnv({ NETVISION_MCP_PASSWORD: "Valor-Secreto-Que-Nao-Pode-Vazar" }), reader()); } catch (e) { assert.ok(!String((e as Error).message).includes("Valor-Secreto")); }
});

test("credenciais: ausentes, vazias, iguais, com permissao aberta ou symlink => recusadas; nunca ecoadas", () => {
  assert.equal(refused(baseEnv(), reader({ "/cred/api-password": PASSWORD })), "CREDENTIAL_MISSING");
  assert.equal(refused(baseEnv(), reader({ "/cred/api-password": "", "/cred/client-token": TOKEN })), "CREDENTIAL_EMPTY");
  assert.equal(refused(baseEnv(), reader({ "/cred/api-password": TOKEN, "/cred/client-token": TOKEN })), "CREDENTIAL_UNSAFE");
  // via $CREDENTIALS_DIRECTORY o systemd entrega 0440 + ACL: aceito (confidencialidade garantida pelo systemd)
  assert.equal(refused(baseEnv(), reader(okFiles, 0o440)), "NO_ERROR");
  // via arquivo alternativo (*_FILE, dev/testes): modo com acesso de grupo/outros => recusado
  const viaFile = (over: Record<string, string | undefined> = {}) => baseEnv({ CREDENTIALS_DIRECTORY: undefined, MCP_VSI_API_PASSWORD_FILE: "/cred/api-password", MCP_VSI_CLIENT_TOKEN_FILE: "/cred/client-token", ...over });
  assert.equal(refused(viaFile(), reader(okFiles, 0o644)), "CREDENTIAL_UNSAFE");
  assert.equal(refused(viaFile(), reader(okFiles, 0o600)), "NO_ERROR");
  assert.equal(refused(viaFile(), reader(okFiles, 0o644), "win32"), "NO_ERROR"); // modo POSIX nao se aplica no Windows
  const symlink: CredentialReader = { read: () => ({ text: "", mode: 0o400, isFile: false, isSymlink: true, size: 10 }) };
  assert.equal(refused(baseEnv(), symlink), "CREDENTIAL_UNSAFE");
  const huge: CredentialReader = { read: () => ({ text: "x".repeat(600), mode: 0o400, isFile: true, isSymlink: false, size: 600 }) };
  assert.equal(refused(baseEnv(), huge), "CREDENTIAL_UNSAFE");
  // sem diretorio de credenciais e sem *_FILE: recusa
  assert.equal(refused(baseEnv({ CREDENTIALS_DIRECTORY: undefined })), "CREDENTIAL_MISSING");
  // senha NUNCA vem de variavel de ambiente comum
  assert.equal(refused(baseEnv({ CREDENTIALS_DIRECTORY: undefined, MCP_VSI_PASSWORD: PASSWORD })), "FORBIDDEN_ENV");
});

test("resumo de config para log nao contem segredos nem ids de equipamento", () => {
  const s = JSON.stringify(describeConfig(loadDedicatedConfig(baseEnv(), reader())));
  for (const secret of [PASSWORD, TOKEN, PILOT, F1A_HOST_ID]) assert.ok(!s.includes(secret));
});

/* ------------------------------------------------------------------ escopo (funcoes puras) ------------------------------------------------------------------ */
test("escopo: allowlist fechada, F1A negada, ponta a/b do compare, sem hostId recusado", () => {
  const cfg = { allowedHostIds: new Set([PILOT]), deniedHostIds: new Set([F1A_HOST_ID]) };
  assert.deepEqual(checkScope(cfg, [PILOT]), { ok: true });
  assert.equal((checkScope(cfg, [OTHER]) as { code: string }).code, "HOST_NOT_ALLOWED");
  assert.equal((checkScope(cfg, [F1A_HOST_ID]) as { code: string }).code, "HOST_DENIED");
  assert.equal((checkScope(cfg, [PILOT, F1A_HOST_ID]) as { code: string }).code, "HOST_DENIED");
  assert.equal((checkScope(cfg, [PILOT, OTHER]) as { code: string }).code, "HOST_NOT_ALLOWED");
  assert.equal((checkScope(cfg, []) as { code: string }).code, "HOST_REQUIRED");
  assert.deepEqual(hostIdsOf({ a: { hostId: "x" }, b: { hostId: "y" } }), ["x", "y"]);
  assert.deepEqual(hostIdsOf(null), []);
});

test("scrubSecrets remove senha e token de qualquer texto", () => {
  assert.equal(scrubSecrets(`a ${PASSWORD} b ${TOKEN}`, [PASSWORD, TOKEN]), "a [REMOVIDO] b [REMOVIDO]");
});

/* ------------------------------------------------------------------ servidor com API de mentira ------------------------------------------------------------------ */
interface Stub {
  server: Server; port: number;
  state: { role: string; meUsername: string; delayMs: number; invalidateOnce: boolean; loginOk: boolean; toolStatus: number; liveSessions: number | undefined };
  calls: Array<{ method: string; path: string; body?: unknown; cookie?: string; correlationId?: string }>;
  logins: number; logouts: number; close(): Promise<void>;
}

async function stubApi(): Promise<Stub> {
  const state = { role: "OPERATOR", meUsername: SVC, delayMs: 0, invalidateOnce: false, loginOk: true, toolStatus: 200, liveSessions: 0 as number | undefined };
  const calls: Stub["calls"] = [];
  let seq = 0;
  let valid = new Set<string>();
  const stub = { state, calls, logins: 0, logouts: 0 } as unknown as Stub;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const cookie = /netvision_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const body = raw ? JSON.parse(raw) : undefined;
      const path = (req.url ?? "").split("?")[0]!;
      calls.push({ method: req.method ?? "", path, body, ...(cookie ? { cookie } : {}), ...(typeof req.headers["x-correlation-id"] === "string" ? { correlationId: req.headers["x-correlation-id"] } : {}) });
      const send = (code: number, payload: unknown, headers: Record<string, string> = {}) => { res.writeHead(code, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(payload)); };
      if (path === "/api/auth/login") {
        if (!state.loginOk || body?.usernameOrEmail !== SVC || body?.password !== PASSWORD) return send(401, { message: "invalid" });
        stub.logins++;
        const tok = `tok${++seq}`;
        valid.add(tok);
        return send(200, { ok: true }, { "set-cookie": `netvision_session=${tok}; Path=/; HttpOnly` });
      }
      if (!cookie || !valid.has(cookie)) return send(401, { message: "Sessão operacional obrigatória" });
      if (path === "/api/auth/me") return send(200, { user: { username: state.meUsername, role: state.role } });
      if (path === "/api/auth/logout") { stub.logouts++; valid.delete(cookie); return send(200, { ok: true }); }
      if (path === "/api/vsi-mcp/status") return send(200, { enabled: true, ...(state.liveSessions !== undefined ? { liveSessions: state.liveSessions } : {}) });
      if (path.startsWith("/api/vsi-mcp/tools/")) {
        if (state.invalidateOnce) { state.invalidateOnce = false; valid = new Set(); return send(401, { message: "expirada" }); }
        setTimeout(() => send(state.toolStatus, { status: "OK", tool: path.split("/").pop(), echo: body }), state.delayMs);
        return;
      }
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stub.server = server;
  stub.port = (server.address() as AddressInfo).port;
  stub.close = () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  return stub;
}

interface Rig { stub: Stub; ded: Dedicated; port: number; logs: string[]; cfg: DedicatedConfig; stop(): Promise<void> }
async function rig(over: Partial<DedicatedConfig> = {}): Promise<Rig> {
  const stub = await stubApi();
  const logs: string[] = [];
  const cfg: DedicatedConfig = {
    host: "127.0.0.1", port: 0, apiBaseUrl: `http://127.0.0.1:${stub.port}`, serviceUsername: SVC, servicePassword: PASSWORD, clientTokens: [TOKEN],
    allowedHostIds: new Set([PILOT]), deniedHostIds: new Set([F1A_HOST_ID]), maxConcurrentLive: 1, toolTimeoutMs: 5_000, sessionMaxAgeMs: 3_600_000, cancelHoldMs: 3_000, sandboxCheck: "off", ...over,
  };
  const ded = createDedicatedServer(cfg, { log: (l) => logs.push(l), idlePollMs: 100 });
  await new Promise<void>((r) => ded.server.listen(0, "127.0.0.1", r));
  const port = (ded.server.address() as AddressInfo).port;
  return { stub, ded, port, logs, cfg, stop: async () => { await ded.close(); await stub.close(); } };
}

async function rpc(r: Rig, method: string, params?: unknown, opts: { token?: string | null; signal?: AbortSignal; correlationId?: string } = {}): Promise<{ status: number; body: any; raw: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const tok = opts.token === undefined ? TOKEN : opts.token;
  if (tok) headers.authorization = `Bearer ${tok}`;
  if (opts.correlationId) headers["x-correlation-id"] = opts.correlationId;
  const res = await fetch(`http://127.0.0.1:${r.port}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), ...(opts.signal ? { signal: opts.signal } : {}) });
  const raw = await res.text();
  const data = /^data: (.*)$/m.exec(raw)?.[1] ?? raw;
  let body: any = null;
  try { body = JSON.parse(data); } catch { /* sem corpo JSON */ }
  return { status: res.status, body, raw };
}
const callTool = (r: Rig, name: string, args: unknown, o: Parameters<typeof rpc>[3] = {}) => rpc(r, "tools/call", { name, arguments: args }, o);
const payloadOf = (res: { body: any }) => JSON.parse(res.body.result.content[0].text);
const toolCalls = (r: Rig) => r.stub.calls.filter((c) => c.path.startsWith("/api/vsi-mcp/tools/"));

test("so as 8 ferramentas VSI sao expostas (nenhuma de repositorio, build, banco, migration, BGP ou interface-brief)", async () => {
  const r = await rig();
  try {
    const res = await rpc(r, "tools/list");
    const names = (res.body.result.tools as Array<{ name: string }>).map((t) => t.name).sort();
    assert.deepEqual(names, VSI_TOOL_DEFINITIONS.map((t) => t.name).sort());
    assert.equal(names.length, 8);
    for (const forbidden of ["repo_write_file", "run_build", "prisma_migrate_deploy", "get_interface_brief_ssh", "set_bgp_monitoring", "poll_host", "service_logs"]) assert.ok(!names.includes(forbidden));
    // nenhuma ferramenta aceita comando livre
    for (const t of res.body.result.tools) assert.ok(!JSON.stringify(t.inputSchema).match(/"command"/), t.name);
  } finally { await r.stop(); }
});

test("autenticacao do cliente MCP: sem token, token errado ou prefixo => 401 sem tocar a API; /health aberto", async () => {
  const r = await rig();
  try {
    for (const token of [null, "token-errado-1234", TOKEN.slice(0, -1), TOKEN + "x"]) {
      const res = await rpc(r, "tools/list", undefined, { token });
      assert.equal(res.status, 401, String(token));
    }
    assert.equal(r.stub.calls.length, 0);
    assert.equal((await fetch(`http://127.0.0.1:${r.port}/health`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${r.port}/nada`)).status, 404);
    const get = await fetch(`http://127.0.0.1:${r.port}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(get.status, 405);
    assert.ok(r.logs.some((l) => l.includes('"event":"auth"') && l.includes("DENIED")));
  } finally { await r.stop(); }
});

test("escopo: equipamento fora da allowlist e F1A sao recusados ANTES de qualquer chamada a API (nem login)", async () => {
  const r = await rig();
  try {
    for (const hostId of [OTHER, F1A_HOST_ID]) {
      const res = await callTool(r, "diagnose_vsi", { hostId, vsiName: "VSI-X", approvalId: UUID });
      const p = payloadOf(res);
      assert.equal(p.status, "ERROR");
      assert.equal(p.code, hostId === F1A_HOST_ID ? "HOST_DENIED" : "HOST_NOT_ALLOWED");
    }
    // tambem para leitura persistida e para o compare (ponta b fora do escopo)
    assert.equal(payloadOf(await callTool(r, "list_vsi", { hostId: OTHER })).code, "HOST_NOT_ALLOWED");
    const ep = (hostId: string) => ({ hostId, vsiName: "X", approvalId: UUID });
    assert.equal(payloadOf(await callTool(r, "compare_vsi_endpoints", { a: ep(PILOT), b: ep(F1A_HOST_ID) })).code, "HOST_DENIED");
    assert.equal(r.stub.calls.length, 0, "nenhuma chamada a API (nem /me, nem login)");
    assert.equal(r.stub.logins, 0);
  } finally { await r.stop(); }
});

test("RBAC no backend: conta ADMIN ou VIEWER NAO executa ao vivo; leitura persistida segue; OPERATOR executa", async () => {
  for (const role of ["ADMIN", "VIEWER", "", "SUPERUSER"]) {
    const r = await rig();
    try {
      r.stub.state.role = role;
      const live = payloadOf(await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID }));
      assert.equal(live.code, "MCP_ROLE_NOT_ALLOWED", role);
      assert.equal(toolCalls(r).length, 0, `${role}: nenhuma chamada de ferramenta chegou a API`);
      // persistida (sem SSH): passa
      const persisted = payloadOf(await callTool(r, "list_vsi", { hostId: PILOT }));
      assert.equal(persisted.ok, true);
    } finally { await r.stop(); }
  }
  const r = await rig();
  try {
    const live = payloadOf(await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID }));
    assert.equal(live.ok, true);
    assert.equal(toolCalls(r).length, 1);
    assert.equal(toolCalls(r)[0]!.path, "/api/vsi-mcp/tools/diagnose_vsi");
  } finally { await r.stop(); }
});

test("identidade pinada: se a API devolve OUTRO usuario para a sessao, a execucao e recusada", async () => {
  const r = await rig();
  try {
    r.stub.state.meUsername = "outro-usuario";
    const live = payloadOf(await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID }));
    assert.equal(live.code, "MCP_ROLE_NOT_ALLOWED");
    assert.equal(toolCalls(r).length, 0);
  } finally { await r.stop(); }
});

test("login invalido na API: execucao recusada (fail-closed) e nenhuma ferramenta chamada", async () => {
  const r = await rig();
  try {
    r.stub.state.loginOk = false;
    const live = payloadOf(await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID }));
    assert.equal(live.code, "MCP_ROLE_NOT_ALLOWED");
    assert.equal(toolCalls(r).length, 0);
  } finally { await r.stop(); }
});

test("sessao expirada na API (401): reloga UMA vez e conclui a chamada", async () => {
  const r = await rig();
  try {
    r.stub.state.invalidateOnce = true;
    const p = payloadOf(await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID }));
    assert.equal(p.ok, true);
    assert.equal(r.stub.logins, 2);
  } finally { await r.stop(); }
});

test("concorrencia: com limite 1, a segunda execucao ao vivo simultanea recebe BUSY; leitura persistida nao e limitada", async () => {
  const r = await rig({ maxConcurrentLive: 1 });
  try {
    r.stub.state.delayMs = 400;
    const args = { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID };
    const [a, b] = await Promise.all([callTool(r, "diagnose_vsi", args), callTool(r, "diagnose_vsi", args)]);
    const codes = [payloadOf(a), payloadOf(b)].map((p) => p.code ?? (p.ok ? "OK" : "?")).sort();
    assert.deepEqual(codes, ["BUSY", "OK"]);
    assert.equal(r.ded.limiter.inFlight, 0, "vaga liberada ao final");
    const persisted = await Promise.all([callTool(r, "list_vsi", { hostId: PILOT }), callTool(r, "list_vsi", { hostId: PILOT })]);
    assert.ok(persisted.every((p) => payloadOf(p).ok === true));
  } finally { await r.stop(); }
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const live = (hostId = PILOT) => ({ hostId, vsiName: "VSI-X", approvalId: UUID });
async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const t = Date.now();
  while (Date.now() - t < ms) { if (cond()) return true; await wait(40); }
  return cond();
}

test("timeout: responde no prazo, mas a vaga fica RETIDA enquanto a API informa sessao ativa; so libera com liveSessions=0", async () => {
  const r = await rig({ toolTimeoutMs: 500 });
  try {
    r.stub.state.delayMs = 3_000;
    r.stub.state.liveSessions = 1; // a API ainda tem uma sessao SSH aberta
    const t0 = Date.now();
    const p = payloadOf(await callTool(r, "diagnose_vsi", live()));
    assert.equal(p.body.code, "API_TIMEOUT");
    assert.ok(Date.now() - t0 < 2_500, "respondeu perto do prazo, sem esperar a API");
    assert.equal(r.ded.limiter.inFlight, 1, "vaga NAO liberada so porque a chamada MCP expirou");
    assert.equal(r.ded.limiter.heldSlots, 1);
    r.stub.state.delayMs = 0; // a leitura persistida abaixo nao deve ser atrasada pelo stub
    // nova execucao ao vivo: recusada ate haver prova de ociosidade; leitura persistida segue
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).code, "PREVIOUS_MAY_BE_ACTIVE");
    assert.equal(payloadOf(await callTool(r, "list_vsi", { hostId: PILOT })).ok, true);
    assert.equal(toolCalls(r).filter((c) => c.path.endsWith("diagnose_vsi")).length, 1, "a 2a execucao nao chegou a API");
    r.stub.state.delayMs = 0;
    r.stub.state.liveSessions = 0; // a API prova que nao ha sessao
    assert.ok(await waitFor(() => r.ded.limiter.inFlight === 0, 3_000), "vaga liberada apos 2 sondagens com 0 sessoes");
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).ok, true);
    assert.ok(r.logs.some((l) => l.includes("slot-released") && l.includes("CONFIRMED_IDLE")));
  } finally { await r.stop(); }
});

test("API sem o campo liveSessions (R3.1): vaga retida ate o TETO (fail-closed), nunca liberada por suposicao", async () => {
  const r = await rig({ toolTimeoutMs: 300, cancelHoldMs: 1_200 });
  try {
    r.stub.state.delayMs = 2_000;
    r.stub.state.liveSessions = undefined; // API antiga: nao informa
    await callTool(r, "diagnose_vsi", live());
    await wait(700);
    assert.equal(r.ded.limiter.inFlight, 1, "sem prova, a vaga continua retida");
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).code, "PREVIOUS_MAY_BE_ACTIVE");
    assert.ok(await waitFor(() => r.ded.limiter.inFlight === 0, 3_000), "libera no teto");
    assert.ok(r.logs.some((l) => l.includes("slot-released") && l.includes("CAP_REACHED")));
  } finally { await r.stop(); }
});

test("cancelamento pelo cliente: a chamada a API e abortada, a vaga fica retida e so volta com a prova de ociosidade", async () => {
  const r = await rig();
  try {
    r.stub.state.delayMs = 2_000;
    r.stub.state.liveSessions = 1;
    const ac = new AbortController();
    const pending = callTool(r, "diagnose_vsi", live(), { signal: ac.signal }).catch(() => null);
    await wait(300);
    assert.equal(r.ded.limiter.inFlight, 1);
    ac.abort();
    await pending;
    await wait(400);
    assert.equal(r.ded.limiter.inFlight, 1, "cancelar a chamada MCP nao prova que o SSH terminou");
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).code, "PREVIOUS_MAY_BE_ACTIVE");
    r.stub.state.delayMs = 0;
    r.stub.state.liveSessions = 0;
    assert.ok(await waitFor(() => r.ded.limiter.inFlight === 0, 3_000));
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).ok, true);
  } finally { await r.stop(); }
});

test("resposta da API (qualquer status) e recusa de papel NAO retem a vaga", async () => {
  const r = await rig();
  try {
    r.stub.state.toolStatus = 500;
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).status, 500);
    assert.equal(r.ded.limiter.inFlight, 0);
    r.stub.state.toolStatus = 423;
    assert.equal(payloadOf(await callTool(r, "diagnose_vsi", live())).status, 423);
    assert.equal(r.ded.limiter.inFlight, 0);
  } finally { await r.stop(); }
  const refused = await rig();
  try {
    refused.stub.state.role = "ADMIN";
    assert.equal(payloadOf(await callTool(refused, "diagnose_vsi", live())).code, "MCP_ROLE_NOT_ALLOWED");
    assert.equal(refused.ded.limiter.inFlight, 0);
  } finally { await refused.stop(); }
});

test("sessao: idade maxima forca logout e novo login; shutdown encerra a sessao na API (nao deixa cookie valido)", async () => {
  const r = await rig({ sessionMaxAgeMs: 300 });
  try {
    assert.equal(payloadOf(await callTool(r, "list_vsi", { hostId: PILOT })).ok, true);
    assert.equal(r.stub.logins, 1);
    await wait(450);
    assert.equal(payloadOf(await callTool(r, "list_vsi", { hostId: PILOT })).ok, true);
    assert.equal(r.stub.logins, 2, "relogin por idade");
    assert.equal(r.stub.logouts, 1, "a sessao velha foi encerrada na API");
    await r.ded.shutdown();
    assert.equal(r.stub.logouts, 2, "shutdown faz logout");
  } finally { await r.stop(); }
});

test("conta revogada/senha trocada: sessao invalida e novo login recusado => execucao recusada, sem silencio", async () => {
  const r = await rig();
  try {
    assert.equal(payloadOf(await callTool(r, "list_vsi", { hostId: PILOT })).ok, true);
    r.stub.state.loginOk = false; // conta desabilitada / senha rotacionada sem atualizar a credencial
    r.stub.state.invalidateOnce = true; // a sessao em memoria deixa de valer
    const p = payloadOf(await callTool(r, "diagnose_vsi", live()));
    assert.ok(p.code === "MCP_ROLE_NOT_ALLOWED" || p.status === 401, JSON.stringify(p).slice(0, 200));
    assert.equal(p.ok === true, false);
    assert.equal(r.ded.limiter.inFlight, 0);
  } finally { await r.stop(); }
});

test("tokens de cliente: o atual e o de rotacao valem; um token antigo/revogado nao; 401 demora >= 190 ms", async () => {
  const OLD = "Sint3tico-Token-Antigo-REVOGADO-0004-XXXX";
  const r = await rig({ clientTokens: [TOKEN, TOKEN2] });
  try {
    assert.equal((await rpc(r, "tools/list", undefined, { token: TOKEN })).status, 200);
    assert.equal((await rpc(r, "tools/list", undefined, { token: TOKEN2 })).status, 200);
    const t0 = Date.now();
    assert.equal((await rpc(r, "tools/list", undefined, { token: OLD })).status, 401);
    assert.ok(Date.now() - t0 >= 190, "atraso por falha");
    assert.equal(r.stub.calls.length, 0);
  } finally { await r.stop(); }
});

test("API fora do ar: erro controlado (API_UNAVAILABLE), servidor MCP segue de pe", async () => {
  const r = await rig();
  try {
    await r.stub.close();
    const p = payloadOf(await callTool(r, "list_vsi", { hostId: PILOT }));
    assert.equal(p.body.code, "API_UNAVAILABLE");
    assert.equal((await fetch(`http://127.0.0.1:${r.port}/health`)).status, 200);
  } finally { await r.ded.close(); }
});

test("sem vazamento: senha da conta, token do cliente e approvalId nunca aparecem em logs, respostas ou na saida", async () => {
  const r = await rig();
  try {
    const outputs: string[] = [];
    outputs.push((await rpc(r, "tools/list")).raw);
    outputs.push((await callTool(r, "diagnose_vsi", { hostId: PILOT, vsiName: "VSI-X", approvalId: UUID })).raw);
    outputs.push((await callTool(r, "diagnose_vsi", { hostId: OTHER, vsiName: "VSI-X", approvalId: UUID })).raw);
    outputs.push((await rpc(r, "tools/list", undefined, { token: "errado-errado-1" })).raw);
    const all = outputs.join("\n") + r.logs.join("\n");
    for (const secret of [PASSWORD, TOKEN, UUID]) assert.ok(!all.includes(secret), `vazou ${secret.slice(0, 6)}…`);
    // o log de auditoria existe e traz so metadados
    const entry = r.logs.map((l) => JSON.parse(l)).find((e) => e.event === "tool-call" && e.outcome === "FORWARDED");
    assert.ok(entry && entry.tool === "diagnose_vsi" && entry.hostIds[0] === PILOT && !("args" in entry));
    // a API recebe a senha SO no login (corpo do POST de login), nunca nas chamadas de ferramenta
    assert.ok(toolCalls(r).every((c) => !JSON.stringify(c.body).includes(PASSWORD)));
  } finally { await r.stop(); }
});

test("falha interna do handler nao derruba o processo nem vaza detalhes", async () => {
  const r = await rig();
  try {
    // corpo malformado: o transporte recusa; o servidor continua respondendo
    const bad = await fetch(`http://127.0.0.1:${r.port}/mcp`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{nao-e-json" });
    assert.ok([400, 500].includes(bad.status));
    assert.equal((await fetch(`http://127.0.0.1:${r.port}/health`)).status, 200);
  } finally { await r.stop(); }
});

test("config: token de rotacao opcional (ausente/vazio ok), diferente do atual, >= 32 caracteres; limites novos validados", () => {
  const files = { ...okFiles, "/cred/client-token-next": TOKEN2 };
  assert.deepEqual([...loadDedicatedConfig(baseEnv(), reader(files)).clientTokens], [TOKEN, TOKEN2]);
  assert.deepEqual([...loadDedicatedConfig(baseEnv(), reader({ ...okFiles, "/cred/client-token-next": "" })).clientTokens], [TOKEN]);
  assert.equal(refused(baseEnv(), reader({ ...okFiles, "/cred/client-token-next": TOKEN })), "CREDENTIAL_UNSAFE");
  assert.equal(refused(baseEnv(), reader({ ...okFiles, "/cred/client-token": "curto-demais-12345" })), "CREDENTIAL_EMPTY");
  assert.equal(refused(baseEnv(), reader({ ...okFiles, "/cred/client-token-next": "curto-demais-12345" })), "CREDENTIAL_EMPTY");
  assert.equal(refused(baseEnv({ MCP_VSI_CLIENT_TOKEN_NEXT: "x-valor-qualquer" })), "FORBIDDEN_ENV");
  assert.equal(refused(baseEnv({ MCP_VSI_SESSION_MAX_AGE_MS: "10" })), "LIMIT_INVALID");
  assert.equal(refused(baseEnv({ MCP_VSI_CANCEL_HOLD_MS: "1" })), "LIMIT_INVALID");
  assert.equal(refused(baseEnv({ MCP_VSI_SANDBOX_CHECK: "talvez" })), "LIMIT_INVALID");
  assert.equal(loadDedicatedConfig(baseEnv({ MCP_VSI_SANDBOX_CHECK: "off" }), reader()).sandboxCheck, "off");
});

const ifaces = () => ({ eth0: [{ address: "10.1.2.3", family: "IPv4", internal: false }], lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }] }) as never;

const fakeListen = async () => ({ port: 4242, close: () => undefined });
const net2 = (code: string) => async (h: string) => (h === "127.0.0.1" ? "CONNECTED" : code);

test("sandbox: rede so e EFFECTIVE com controle de loopback ok E nao-loopback bloqueado; alcancavel, ambiguo ou controle falho recusa", async () => {
  for (const code of ["EPERM", "EACCES", "TIMEOUT"]) assert.equal((await networkSandboxCheck({ interfaces: ifaces, listen: fakeListen, connect: net2(code) })).state, "EFFECTIVE", code);
  assert.equal((await networkSandboxCheck({ interfaces: ifaces, listen: fakeListen, connect: net2("CONNECTED") })).state, "NOT_EFFECTIVE");
  assert.equal((await networkSandboxCheck({ interfaces: ifaces, listen: fakeListen, connect: net2("ECONNREFUSED") })).state, "NOT_TESTABLE");
  // controle de loopback falha: nao se pode concluir nada
  assert.equal((await networkSandboxCheck({ interfaces: ifaces, listen: fakeListen, connect: async () => "TIMEOUT" })).state, "NOT_TESTABLE");
  assert.equal((await networkSandboxCheck({ interfaces: () => ({}) as never })).state, "NOT_TESTABLE");
  assert.equal((await networkSandboxCheck({ interfaces: () => { throw new Error("EAFNOSUPPORT"); } })).state, "NOT_TESTABLE");
  assert.equal((await networkSandboxCheck({ interfaces: ifaces, listen: async () => { throw new Error("x"); } })).state, "NOT_TESTABLE");
});

test("sandbox: limites de cgroup (memoria, tarefas, CPU) tem de existir; 'max' ou leitura impossivel recusa", async () => {
  const mk = (mem: string, pids: string, cpu: string) => (p: string) => {
    if (p === "/proc/self/cgroup") return "0::/system.slice/netvision-mcp-vsi.service\n";
    if (p.endsWith("/memory.max")) return mem + "\n";
    if (p.endsWith("/pids.max")) return pids + "\n";
    if (p.endsWith("/cpu.max")) return cpu + "\n";
    throw new Error("ENOENT");
  };
  assert.equal(cgroupLimitsCheck({ readFile: mk("201326592", "48", "40000 100000") }).state, "EFFECTIVE");
  assert.equal(cgroupLimitsCheck({ readFile: mk("max", "48", "40000 100000") }).state, "NOT_EFFECTIVE");
  assert.equal(cgroupLimitsCheck({ readFile: mk("201326592", "max", "40000 100000") }).state, "NOT_EFFECTIVE");
  assert.equal(cgroupLimitsCheck({ readFile: mk("201326592", "48", "max 100000") }).state, "NOT_EFFECTIVE");
  assert.equal(cgroupLimitsCheck({ readFile: () => { throw new Error("x"); } }).state, "NOT_TESTABLE");
  assert.equal((await sandboxVerdict({ interfaces: ifaces, listen: fakeListen, connect: net2("EPERM"), readFile: mk("1", "1", "1 1") })).ok, true);
  assert.equal((await sandboxVerdict({ interfaces: ifaces, listen: fakeListen, connect: net2("CONNECTED"), readFile: mk("1", "1", "1 1") })).ok, false);
});

test("correlacao: o cabecalho x-correlation-id valido chega a API na chamada da ferramenta e aparece no log do MCP; invalido e ignorado", async () => {
  const r = await rig();
  try {
    const good = "web-0a1b2c3d-4e5f.6789";
    const ok = await callTool(r, "get_vsi_details", { hostId: PILOT, vsiName: "VSI-X", source: "PERSISTED" }, { correlationId: good });
    assert.equal(payloadOf(ok).ok, true);
    assert.equal(toolCalls(r).at(-1)?.correlationId, good, "a API recebe o mesmo identificador");
    assert.ok(r.logs.some((l) => l.includes('"event":"tool-call"') && l.includes(good)), "o log do MCP correlaciona a chamada");
    // so a chamada da ferramenta leva o cabecalho; login/status/me nao o inventam
    assert.ok(r.stub.calls.filter((c) => c.path === "/api/auth/login").every((c) => c.correlationId === undefined));
    for (const bad of ["curto", "tem espaco no meio 12345", "x".repeat(65), "ok-mas;rm -rf /"]) {
      const before = toolCalls(r).length;
      await callTool(r, "get_vsi_details", { hostId: PILOT, vsiName: "VSI-X", source: "PERSISTED" }, { correlationId: bad });
      assert.equal(toolCalls(r)[before]?.correlationId, undefined, `ignorado: ${bad}`);
    }
  } finally { await r.stop(); }
});

test("correlacao: recusas do MCP (F1A / fora da allowlist) tambem registram o identificador e nao tocam a API", async () => {
  const r = await rig();
  try {
    const id = "web-recusa-0001";
    const res = await callTool(r, "diagnose_vsi", { hostId: F1A_HOST_ID, vsiName: "VSI-X", approvalId: UUID }, { correlationId: id });
    assert.equal(payloadOf(res).code, "HOST_DENIED");
    assert.equal(r.stub.calls.length, 0);
    assert.ok(r.logs.some((l) => l.includes("HOST_DENIED") && l.includes(id)));
  } finally { await r.stop(); }
});
