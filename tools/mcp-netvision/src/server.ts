// @ts-nocheck
// Consolidado do bundle de producao do MCP (server.js de producao convertido para TS).
// A tipagem estrita sera feita incrementalmente; o contrato e coberto por src/server.test.ts e pela comparacao de tools/list.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { decideMcpRole, registerVsiMcpTools } from "./vsi-tools.js";
import { registerEngineeringTools } from "./engineering-tools.js";
import { collectInterfaceBrief, createSsh2Transport, decryptSshPassword, getHostLookup, interfaceBriefMetrics, INTERFACE_BRIEF_ALLOWLIST_ENV, parseAllowlist, } from "./ssh-interface-brief.js";
const execFileAsync = promisify(execFile);
const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
/**
 * Production builds are deployed outside the Git tree (a release directory that
 * only holds tools/mcp-netvision). NETVISION_REPO_ROOT keeps every pre-existing
 * repository tool pointing at the same tree it always used.
 */
const repoRoot = process.env.NETVISION_REPO_ROOT
    ? path.resolve(process.env.NETVISION_REPO_ROOT)
    : path.resolve(currentDir, "../../..");
const apiRoot = path.join(repoRoot, "apps/api");
const PORT = Number(process.env.MCP_PORT ?? 3334);
const HOST = process.env.MCP_HOST ?? "127.0.0.1";
const API_BASE_URL = process.env.NETVISION_API_URL ?? "http://127.0.0.1:3333";
// A chamada ao vivo abre SSH (ate 45 s/sessao, 2 sessoes, prazo de 90 s na API): o padrao de 30 s cortaria a resposta.
const VSI_TOOL_TIMEOUT_MS = 120_000;
const API_HEALTH_URL = process.env.NETVISION_API_HEALTH_URL ?? `${API_BASE_URL}/health`;
const SERVICE_CANDIDATES = [
    "netvision-api",
    "netvision-mcp",
    "netvision-web",
    "gmj-netvision-api",
    "gmj-netvision-web",
    "netvision",
];
const SAFE_ENV_KEYS = [
    "DATABASE_URL",
    "CREDENTIAL_ENCRYPTION_KEY",
    "DEMO_MODE",
    "SNMP_POLLING_ENABLED",
    "SNMP_POLL_INTERVAL_SECONDS",
    "ZABBIX_URL",
    "ZABBIX_TOKEN",
    "NETVISION_MCP_USERNAME",
    "NETVISION_MCP_PASSWORD",
];
const ENV_FILES = [
    path.join(repoRoot, ".env"),
    path.join(apiRoot, ".env"),
    "/etc/default/netvision",
    "/etc/netvision/netvision.env",
    "/etc/netvision.env",
];
const REDACTED_KEYS = /(?:password|community|encryptedpayload|encryption_key|database_url|token|secret|authorization)/i;
function ensureInsideRepo(relativePath) {
    const resolved = path.resolve(repoRoot, relativePath);
    if (resolved !== repoRoot && !resolved.startsWith(repoRoot + path.sep))
        throw new Error("Path outside repository is not allowed");
    return resolved;
}
async function runProcess(executable, args, cwd = repoRoot, env) {
    try {
        const { stdout, stderr } = await execFileAsync(executable, args, {
            cwd,
            env: env ?? process.env,
            windowsHide: true,
            maxBuffer: 20 * 1024 * 1024,
        });
        return `${stdout}${stderr}`.trim();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }
    catch (error) {
        return `${error?.stdout ?? ""}${error?.stderr ?? ""}\n${error?.message ?? String(error)}`.trim();
    }
}
async function runGit(args) { return runProcess("git", args); }
async function runNpm(script) {
    if (process.platform === "win32") {
        const comspec = process.env.ComSpec || "cmd.exe";
        return runProcess(comspec, ["/d", "/s", "/c", `npm run ${script}`], repoRoot);
    }
    return runProcess("npm", ["run", script], repoRoot);
}
function parseEnvFile(content) {
    const result = {};
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#"))
            continue;
        const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
        const equals = normalized.indexOf("=");
        if (equals <= 0)
            continue;
        const key = normalized.slice(0, equals).trim();
        let value = normalized.slice(equals + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
            value = value.slice(1, -1);
        if (key)
            result[key] = value;
    }
    return result;
}
async function fileExists(filename) {
    try {
        await access(filename);
        return true;
    }
    catch {
        return false;
    }
}
async function runtimeEnv() {
    const env = { ...process.env };
    const sources = ["mcp-process"];
    for (const filename of ENV_FILES) {
        if (!(await fileExists(filename)))
            continue;
        try {
            Object.assign(env, parseEnvFile(await readFile(filename, "utf8")));
            sources.push(filename);
        }
        catch { /* optional env files */ }
    }
    return { env, sources };
}
async function envStatus() {
    const { env, sources } = await runtimeEnv();
    const status = Object.fromEntries(SAFE_ENV_KEYS.map((key) => [key, Boolean(env[key])]));
    return JSON.stringify({ status, sources }, null, 2);
}
async function prismaCommand(args) {
    const { env } = await runtimeEnv();
    if (!env.DATABASE_URL)
        return "DATABASE_URL is not available to the MCP runtime or known NetVision env files. No database command was executed.";
    return runProcess("npx", ["prisma", ...args], apiRoot, env);
}
function sanitize(value) {
    if (Array.isArray(value))
        return value.map(sanitize);
    if (value && typeof value === "object") {
        const output = {};
        for (const [key, item] of Object.entries(value))
            output[key] = REDACTED_KEYS.test(key) ? "[REDACTED]" : sanitize(item);
        return output;
    }
    return value;
}
let cachedSessionCookie = null;
async function mcpCredentials() {
    const { env } = await runtimeEnv();
    const usernameOrEmail = env.NETVISION_MCP_USERNAME?.trim();
    if (!usernameOrEmail || !env.NETVISION_MCP_PASSWORD)
        return null;
    return { usernameOrEmail, password: env.NETVISION_MCP_PASSWORD };
}
function sessionCookieFromHeaders(headers) {
    const raw = headers.get("set-cookie");
    if (!raw)
        return null;
    const match = /(?:^|[;,]\s*)netvision_session=([^;,\s]+)/i.exec(raw);
    return match ? `netvision_session=${match[1]}` : null;
}
async function loginAndCacheSession() {
    const credentials = await mcpCredentials();
    if (!credentials)
        return null;
    try {
        const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify(credentials),
            signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok)
            return null;
        const cookie = sessionCookieFromHeaders(response.headers);
        cachedSessionCookie = cookie;
        return cookie;
    }
    catch {
        return null;
    }
}
async function apiFetchRaw(method, route, requestBody, timeoutMs = 30_000) {
    const headers = { accept: "application/json" };
    if (requestBody !== undefined)
        headers["content-type"] = "application/json";
    if (cachedSessionCookie)
        headers["cookie"] = cachedSessionCookie;
    const response = await fetch(`${API_BASE_URL}${route}`, {
        method,
        headers,
        body: requestBody !== undefined ? JSON.stringify(requestBody) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body = text;
    try {
        body = text ? JSON.parse(text) : null;
    }
    catch { /* keep text */ }
    return { status: response.status, ok: response.ok, body };
}
async function apiRequestJson(method, route, requestBody, timeoutMs) {
    const credentials = await mcpCredentials();
    if (!credentials)
        return apiFetchRaw(method, route, requestBody, timeoutMs);
    if (!cachedSessionCookie)
        await loginAndCacheSession();
    let result = await apiFetchRaw(method, route, requestBody, timeoutMs);
    if (result.status === 401) {
        // Session may have expired: drop it, authenticate again and retry once.
        cachedSessionCookie = null;
        const cookie = await loginAndCacheSession();
        if (cookie)
            result = await apiFetchRaw(method, route, requestBody, timeoutMs);
    }
    return result;
}
function apiErrorText(result) {
    return JSON.stringify({ status: result.status, ok: false, body: sanitize(result.body) }, null, 2);
}
let roleCache = null;
async function vsiOperationalRoleGuard() {
    const now = Date.now();
    // positivo: 60 s; negativo: 10 s (volta a conferir logo, mas nao martela a API)
    if (roleCache && now - roleCache.at < (roleCache.decision.allowed ? 60_000 : 10_000))
        return roleCache.decision;
    let decision;
    try {
        const result = await apiRequestJson("GET", "/api/auth/me", undefined, 10_000);
        const role = result.ok ? (result.body?.user?.role) : undefined;
        decision = decideMcpRole(role);
    }
    catch {
        decision = decideMcpRole(undefined);
    }
    roleCache = { at: now, decision };
    return decision;
}
async function apiRequest(method, route, requestBody, timeoutMs) {
    try {
        const result = await apiRequestJson(method, route, requestBody, timeoutMs);
        return JSON.stringify({ status: result.status, ok: result.ok, body: sanitize(result.body) }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2);
    }
}
const HOST_COMPACT_FIELDS = [
    "id", "hostname", "displayName", "managementIp", "vendor", "model", "deviceType",
    "status", "uptimeSeconds", "discoveryMethod", "sshEnabled", "snmpEnabled",
];
const INTERFACE_COMPACT_FIELDS = [
    "id", "name", "alias", "description", "ifIndex", "adminStatus", "operStatus", "speedBps",
];
const INTERFACE_DETAIL_FIELDS = [
    "id", "name", "alias", "description", "ifIndex", "mac", "mtu", "speedBps",
    "adminStatus", "operStatus", "rxBps", "txBps", "rxUtilization", "txUtilization",
    "rxErrors", "txErrors", "rxDiscards", "txDiscards",
    "telemetryAvailable", "telemetryUpdatedAt", "dataSources",
];
function pickFields(source, fields) {
    const output = {};
    for (const field of fields)
        if (field in source)
            output[field] = source[field];
    return output;
}
function pickHostCompact(host) {
    return pickFields(host, HOST_COMPACT_FIELDS);
}
function pickInterfaceCompact(item) {
    return pickFields(item, INTERFACE_COMPACT_FIELDS);
}
function opticalSummary(item) {
    const rx = item.rxPowerDbm;
    const tx = item.txPowerDbm;
    const source = item.opticalSource;
    const updatedAt = item.opticalUpdatedAt;
    const lanes = Array.isArray(item.opticalLanes) ? item.opticalLanes.length : null;
    if (rx === undefined && tx === undefined && source === undefined && lanes === null)
        return null;
    return {
        ...(rx !== undefined ? { rxPowerDbm: rx } : {}),
        ...(tx !== undefined ? { txPowerDbm: tx } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        ...(lanes !== null ? { laneCount: lanes } : {}),
    };
}
function pickInterfaceDetail(item) {
    const detail = pickFields(item, INTERFACE_DETAIL_FIELDS);
    if (typeof item.deviceId === "string") {
        detail.hostId = item.deviceId;
        detail.deviceId = item.deviceId;
    }
    const optical = opticalSummary(item);
    if (optical)
        detail.optical = optical;
    return detail;
}
export function bgpListQuery(scope, state, q, deviceId, family) {
    const params = new URLSearchParams();
    params.set("scope", scope === "ALL" ? "all" : "monitored");
    if (state)
        params.set("state", state === "UP" ? "up" : "down");
    if (family && family !== "ALL")
        params.set("family", family);
    if (q?.trim())
        params.set("q", q.trim());
    if (deviceId?.trim())
        params.set("deviceId", deviceId.trim());
    return params.toString();
}
export function flattenBgpDashboardPeers(body) {
    if (!body || typeof body !== "object")
        return [];
    const devices = body.devices;
    if (!Array.isArray(devices))
        return [];
    return devices.flatMap((device) => {
        const peers = device.peers;
        return Array.isArray(peers) ? peers : [];
    });
}
export function compactBgpPeer(peer) {
    const iface = (peer.interface ?? null);
    return {
        id: peer.id,
        deviceId: peer.deviceId,
        hostname: peer.deviceHostname,
        deviceName: peer.deviceDisplayName,
        peerAddress: peer.peerAddress,
        displayName: peer.displayName,
        addressFamily: peer.addressFamily,
        localAs: peer.localAs,
        remoteAs: peer.remoteAs,
        state: peer.state,
        stateCode: peer.stateCode,
        established: peer.established,
        receivedPrefixes: peer.receivedPrefixes,
        establishedSince: peer.establishedSince,
        interfaceId: iface?.id ?? null,
        interfaceName: iface?.name ?? null,
        rxBps: iface?.rxBps ?? null,
        txBps: iface?.txBps ?? null,
        lastPollingAt: peer.lastPollingAt,
    };
}
export function compactBgpPeerDetail(peer) {
    const iface = (peer.interface ?? null);
    return {
        ...compactBgpPeer(peer),
        role: peer.role,
        monitoringEnabled: peer.monitoringEnabled,
        bgpMonitoringEnabled: peer.bgpMonitoringEnabled,
        /** UNKNOWN means no SSH read-back ever confirmed the administrative state. */
        adminState: peer.adminState,
        adminStateCheckedAt: peer.adminStateCheckedAt,
        interfaceAlias: iface?.alias ?? null,
        interfaceDescription: iface?.description ?? null,
        lastDiscoveryAt: peer.lastDiscoveryAt,
    };
}
export function compactBgpHistory(body) {
    if (!body || typeof body !== "object")
        return { samples: [], events: [] };
    const record = body;
    const samples = Array.isArray(record.samples)
        ? record.samples.map((sample) => {
            const item = sample;
            return {
                timestamp: item.timestamp,
                state: item.state,
                established: item.established,
                receivedPrefixes: item.receivedPrefixes,
            };
        })
        : [];
    const events = Array.isArray(record.events)
        ? record.events.map((event) => {
            const item = event;
            return {
                previousState: item.previousState,
                currentState: item.currentState,
                occurredAt: item.occurredAt,
            };
        })
        : [];
    return { peerId: record.peerId, samples, events };
}
async function httpGet(url) {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        const body = await response.text();
        return JSON.stringify({ url, status: response.status, ok: response.ok, body }, null, 2);
    }
    catch (error) {
        return JSON.stringify({ url, ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2);
    }
}
async function serviceStatus() {
    if (process.platform === "win32")
        return "Service inspection is available only on the IMPLANTAR Linux host.";
    const rows = [];
    for (const service of SERVICE_CANDIDATES) {
        const output = await runProcess("systemctl", ["show", service, "--property=LoadState,ActiveState,SubState", "--value"]);
        const values = output.split(/\r?\n/).filter(Boolean);
        if (values.includes("not-found") || output.includes("could not be found"))
            continue;
        if (values.length >= 3)
            rows.push({ service, loadState: values[0] ?? "unknown", activeState: values[1] ?? "unknown", subState: values[2] ?? "unknown" });
    }
    return rows.length ? JSON.stringify(rows, null, 2) : "No known NetVision systemd service was detected.";
}
async function serviceLogs(service, lines) {
    if (process.platform === "win32")
        return "Service logs are available only on the IMPLANTAR Linux host.";
    return runProcess("journalctl", ["-u", service, "-n", String(lines), "--no-pager", "--output=short-iso"]);
}
function textResult(text) { return { content: [{ type: "text", text }] }; }
function interfaceBriefErrorJson(code, message) {
    return JSON.stringify({ status: "ERROR", error: { code, message }, metrics: interfaceBriefMetrics() }, null, 2);
}
async function interfaceBriefSshTool(args) {
    if (process.platform === "win32") {
        return interfaceBriefErrorJson("INVALID_INPUT", "Huawei SSH collection is available only on the IMPLANTAR Linux host.");
    }
    const { env } = await runtimeEnv();
    const allowlist = parseAllowlist(env[INTERFACE_BRIEF_ALLOWLIST_ENV]);
    if (!env.DATABASE_URL) {
        return interfaceBriefErrorJson("DATABASE_UNAVAILABLE", "DATABASE_URL is not available to the MCP runtime or known NetVision env files.");
    }
    const encryptionKey = env.CREDENTIAL_ENCRYPTION_KEY?.trim();
    if (!encryptionKey) {
        return interfaceBriefErrorJson("CREDENTIAL_KEY_MISSING", "CREDENTIAL_ENCRYPTION_KEY is not available to the MCP runtime or known NetVision env files.");
    }
    const result = await collectInterfaceBrief({
        hostId: args.hostId,
        allowlist,
        lookupHost: getHostLookup(env.DATABASE_URL),
        decryptPassword: (payload) => decryptSshPassword(payload, encryptionKey),
        transport: createSsh2Transport(),
        includeRaw: args.includeRaw,
        rawMaxChars: args.rawMaxChars,
    });
    console.log(JSON.stringify({
        level: "info",
        event: "interface_brief_ssh",
        hostId: args.hostId,
        host: result.host?.hostname ?? null,
        status: result.status,
        code: result.error?.code ?? null,
        interfaces: result.interfaceCount,
        durationMs: result.durationMs,
        allowlistedHosts: allowlist.length,
    }));
    return JSON.stringify(result, null, 2);
}

/* --- get_pppoe_online (patch somente leitura) ------------------------------ */
const PPPOE_DEFAULT_WINDOW_SECONDS = 180;
// /api/hosts devolve o inventario inteiro; em instalacao com a API sob carga a
// resposta passa de 30 s (o default do fetch). O teto fica abaixo do
// upstream_timeout do gateway (120 s) para o erro ser da ferramenta, nao do gateway.
const PPPOE_API_TIMEOUT_MS = 100000;
function pppoeEnvSeconds(name) {
    const raw = process.env[name];
    if (!raw)
        return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
}
// O Juniper nao possui OID agregada validada e nao coleta mais a subscriber
// table periodicamente; leituras legadas SNMP_JUNIPER usam a mesma janela para
// nunca serem apresentadas como atuais.
function pppoeWindowSeconds(_source) {
    return pppoeEnvSeconds("PPPOE_FRESHNESS_WINDOW_SECONDS") ?? PPPOE_DEFAULT_WINDOW_SECONDS;
}
function pppoeHostsQuery(filters) {
    const params = new URLSearchParams();
    if (filters.q && filters.q.trim())
        params.set("q", filters.q.trim());
    return `/api/hosts${params.size ? `?${params.toString()}` : ""}`;
}
function pppoeNonNegativeInt(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed))
        return 0;
    return Math.max(0, Math.trunc(parsed));
}
function pppoeTextOrNull(value) {
    return typeof value === "string" && value.trim() ? value : null;
}
function pppoeRow(host, now) {
    const pppSource = pppoeTextOrNull(host.pppSource);
    const updatedAt = pppoeTextOrNull(host.pppUpdatedAt);
    const windowSeconds = pppoeWindowSeconds(pppSource);
    const stamp = updatedAt === null ? Number.NaN : Date.parse(updatedAt);
    const ageSeconds = Number.isFinite(stamp) ? Math.max(0, Math.trunc((now - stamp) / 1000)) : null;
    const hasReading = ageSeconds !== null;
    const fresh = hasReading && ageSeconds <= windowSeconds;
    return {
        hostId: typeof host.id === "string" ? host.id : "",
        hostname: pppoeTextOrNull(host.hostname),
        displayName: pppoeTextOrNull(host.displayName),
        vendor: pppoeTextOrNull(host.vendor),
        model: pppoeTextOrNull(host.model),
        site: pppoeTextOrNull(host.site),
        pppOnline: pppoeNonNegativeInt(host.pppOnline),
        pppSource,
        pppUpdatedAt: Number.isFinite(stamp) ? new Date(stamp).toISOString() : null,
        ageSeconds,
        freshnessWindowSeconds: windowSeconds,
        fresh,
        stale: hasReading && !fresh,
    };
}
function compactPppoeOnline(hosts, options) {
    const now = (options && options.now) || Date.now();
    const filters = (options && options.filters) || {};
    const records = (Array.isArray(hosts) ? hosts : []).filter((item) => Boolean(item) && typeof item === "object" && !Array.isArray(item));
    const exposesPppFields = records.some((host) => "pppSupported" in host || "pppOnline" in host || "pppSource" in host);
    const vendorFilter = filters.vendor ? String(filters.vendor).trim().toLowerCase() : "";
    const siteFilter = filters.site ? String(filters.site).trim().toLowerCase() : "";
    const lower = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");
    const devices = records
        .filter((host) => host.pppSupported === true)
        .filter((host) => (vendorFilter ? lower(host.vendor) === vendorFilter : true))
        .filter((host) => (siteFilter ? lower(host.site) === siteFilter : true))
        .filter((host) => (filters.source ? host.pppSource === filters.source : true))
        .map((host) => pppoeRow(host, now))
        .sort((left, right) => right.pppOnline - left.pppOnline || (left.hostname ?? "").localeCompare(right.hostname ?? "", "pt-BR"));
    const totals = { online: 0, onlineFresh: 0, onlineStale: 0, onlineWithoutReading: 0 };
    let freshDevices = 0;
    let staleDevices = 0;
    let devicesWithoutReading = 0;
    let newestUpdatedAt = null;
    let oldestUpdatedAt = null;
    let oldestAgeSeconds = null;
    for (const row of devices) {
        totals.online += row.pppOnline;
        if (row.pppUpdatedAt === null) {
            devicesWithoutReading += 1;
            totals.onlineWithoutReading += row.pppOnline;
        }
        else if (row.fresh) {
            freshDevices += 1;
            totals.onlineFresh += row.pppOnline;
        }
        else {
            staleDevices += 1;
            totals.onlineStale += row.pppOnline;
        }
        if (row.ageSeconds !== null)
            oldestAgeSeconds = oldestAgeSeconds === null ? row.ageSeconds : Math.max(oldestAgeSeconds, row.ageSeconds);
        if (row.pppUpdatedAt !== null) {
            if (newestUpdatedAt === null || row.pppUpdatedAt > newestUpdatedAt)
                newestUpdatedAt = row.pppUpdatedAt;
            if (oldestUpdatedAt === null || row.pppUpdatedAt < oldestUpdatedAt)
                oldestUpdatedAt = row.pppUpdatedAt;
        }
    }
    const stale = staleDevices > 0 || devicesWithoutReading > 0;
    const reason = records.length === 0 ? "NO_HOST"
        : !exposesPppFields ? "PPP_FIELDS_ABSENT"
            : devices.length === 0 ? "NO_PPP_DEVICE"
                : freshDevices === 0 && staleDevices === 0 ? "NO_READING"
                    : null;
    return {
        readOnly: true,
        operator: (process.env.NETVISION_OPERATOR || "").trim() || null,
        generatedAt: new Date(now).toISOString(),
        available: reason === null,
        reason,
        scope: { filters, endpoint: "/api/hosts", hosts: records.length, pppDevices: devices.length },
        totals,
        freshness: {
            current: reason === null && staleDevices === 0 && devicesWithoutReading === 0 && freshDevices > 0,
            stale,
            freshDevices,
            staleDevices,
            devicesWithoutReading,
            newestUpdatedAt,
            oldestUpdatedAt,
            oldestAgeSeconds,
            windowsSeconds: { default: pppoeWindowSeconds("SNMP_HUAWEI"), juniper: pppoeWindowSeconds("SNMP_JUNIPER") },
        },
        notes: [
            "totals.online soma TODOS os equipamentos do escopo com contador PPP (mesma base do widget PPP TOTAL) e INCLUI leitura vencida",
            "apresente totals.onlineFresh como valor atual; totals.onlineStale e totals.onlineWithoutReading nunca entram nesse numero",
            "Juniper sem OID agregada validada fica fora dos totais (nao suportado, sem valor inventado)",
            "nenhuma classificacao CONCENTRATOR/OTHER/UNKNOWN e exigida ou aplicada",
            "somente leitura: nao dispara coleta SNMP, nao le sessoes individuais e nao le historico",
        ],
        devices,
    };
}



/* --- ssh_read_host (somente leitura; consolidado do patch de producao) ------ */
export const SSH_READ_HOST_TIMEOUT_MS = 90_000;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;
/** Prazo do fetch upstream: usa o valor explicito da tool quando informado; senao o padrao de 30 s. */
export function resolveUpstreamTimeoutMs(timeoutMs?: number): number {
    return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_UPSTREAM_TIMEOUT_MS;
}
/** Enum fechado de operacoes read-only aceitas pela API (`POST /api/hosts/:hostId/ssh/read`). */
export const SSH_READ_HOST_OPERATIONS = [
    "VERSION",
    "SYSTEM_RESOURCES",
    "INTERFACES_STATUS",
    "INTERFACE_DETAIL",
    "OPTICAL_TRANSCEIVERS",
    "BGP_PEERS",
    "MPLS_LDP",
    "MPLS_LSP",
    "ROUTING_TABLE",
    "ARP_TABLE",
    "MAC_TABLE",
    "LLDP_NEIGHBORS",
    "LOGS",
    "ALARMS",
    "VLAN",
    "PING",
    "TRACEROUTE",
] as const;
const SSH_READ_HOST_PARAM_KEYS = ["interfaceName", "target", "prefix", "count", "maxHops", "lines", "source", "routingInstance"] as const;
/** Monta o corpo de `ssh_read_host` apenas com operacao + parametros tipados da allowlist (nunca texto livre). */
export function buildSshReadHostPayload(
    operation: (typeof SSH_READ_HOST_OPERATIONS)[number],
    params: Partial<Record<(typeof SSH_READ_HOST_PARAM_KEYS)[number], unknown>> = {},
): { operation: string; params?: Record<string, unknown> } {
    const out: Record<string, unknown> = {};
    for (const key of SSH_READ_HOST_PARAM_KEYS) {
        if (params[key] !== undefined) out[key] = params[key];
    }
    return { operation, ...(Object.keys(out).length > 0 ? { params: out } : {}) };
}

/** Schema estrito: campo desconhecido (ex.: `command`) e REJEITADO pelo MCP antes de qualquer chamada a API/SSH. */
export const SSH_READ_HOST_INPUT_SCHEMA = z.object({
    hostId: z.string().min(1),
    operation: z.enum(SSH_READ_HOST_OPERATIONS),
    interfaceName: z.string().min(1).max(64).optional(),
    target: z.string().min(1).max(253).optional(),
    prefix: z.string().min(1).max(49).optional(),
    count: z.number().int().min(1).max(5).optional(),
    maxHops: z.number().int().min(1).max(30).optional(),
    lines: z.number().int().min(1).max(200).optional(),
    source: z.string().min(1).max(45).optional(),
    routingInstance: z.string().min(1).max(64).optional(),
}).strict();

export function createNetVisionMcpServer() {
    const server = new McpServer({ name: "gmj-netvision-implantar", version: "0.7.0" });
    server.registerTool("repo_status", { title: "Repository Status", description: "Show the Git status of the GMJ NetVision repository.", inputSchema: z.object({}) }, async () => textResult((await runGit(["status", "--short", "--branch"])) || "Working tree clean"));
    server.registerTool("repo_diff", { title: "Repository Diff", description: "Show the current uncommitted Git diff.", inputSchema: z.object({}) }, async () => textResult((await runGit(["diff"])) || "No tracked changes"));
    server.registerTool("repo_read_file", { title: "Read Repository File", description: "Read a UTF-8 text file inside the GMJ NetVision repository.", inputSchema: z.object({ path: z.string().min(1) }) }, async ({ path: relativePath }) => textResult(await readFile(ensureInsideRepo(relativePath), "utf8")));
    server.registerTool("repo_write_file", { title: "Write Repository File", description: "Create or replace a UTF-8 text file inside the GMJ NetVision repository.", inputSchema: z.object({ path: z.string().min(1), content: z.string() }) }, async ({ path: relativePath, content }) => {
        const absolutePath = ensureInsideRepo(relativePath);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, content, "utf8");
        return textResult(`Written: ${relativePath}`);
    });
    server.registerTool("repo_search", { title: "Search Repository", description: "Search text recursively inside the GMJ NetVision Git repository.", inputSchema: z.object({ query: z.string().min(1) }) }, async ({ query }) => textResult((await runGit(["grep", "-n", "-I", "-e", query])) || "No matches"));
    server.registerTool("run_lint", { title: "Run Lint", description: "Run the GMJ NetVision lint script.", inputSchema: z.object({}) }, async () => textResult(await runNpm("lint")));
    server.registerTool("run_typecheck", { title: "Run Typecheck", description: "Run the GMJ NetVision TypeScript typecheck.", inputSchema: z.object({}) }, async () => textResult(await runNpm("typecheck")));
    server.registerTool("run_tests", { title: "Run Tests", description: "Run the GMJ NetVision test suite.", inputSchema: z.object({}) }, async () => textResult(await runNpm("test")));
    server.registerTool("run_build", { title: "Run Build", description: "Run the GMJ NetVision production build.", inputSchema: z.object({}) }, async () => textResult(await runNpm("build")));
    server.registerTool("env_status", { title: "NetVision Environment Status", description: "Report whether required NetVision runtime environment variables are present, without returning any secret values.", inputSchema: z.object({}) }, async () => textResult(await envStatus()));
    server.registerTool("prisma_migrate_status", { title: "Prisma Migration Status", description: "Run Prisma migrate status using the NetVision runtime database environment without exposing DATABASE_URL.", inputSchema: z.object({}) }, async () => textResult(await prismaCommand(["migrate", "status"])));
    server.registerTool("prisma_migrate_deploy", { title: "Deploy Prisma Migrations", description: "Apply pending production Prisma migrations using the NetVision runtime database environment without exposing DATABASE_URL.", inputSchema: z.object({}) }, async () => textResult(await prismaCommand(["migrate", "deploy"])));
    server.registerTool("api_health", { title: "NetVision API Health", description: "Check the running NetVision API health endpoint on the IMPLANTAR host.", inputSchema: z.object({}) }, async () => textResult(await httpGet(API_HEALTH_URL)));
    server.registerTool("service_status", { title: "NetVision Service Status", description: "Inspect known NetVision systemd service states on the IMPLANTAR host.", inputSchema: z.object({}) }, async () => textResult(await serviceStatus()));
    server.registerTool("service_logs", { title: "NetVision Service Logs", description: "Read recent journal logs for an allow-listed NetVision service. This is read-only.", inputSchema: z.object({ service: z.enum(SERVICE_CANDIDATES), lines: z.number().int().min(10).max(500).default(100) }) }, async ({ service, lines }) => textResult(await serviceLogs(service, lines)));
    server.registerTool("list_hosts", { title: "List NetVision Hosts", description: "List NetVision hosts in compact form for host discovery and selection. Use get_host when detailed information about one known host is required.", inputSchema: z.object({ q: z.string().optional(), source: z.enum(["ZABBIX", "SSH", "SNMP"]).optional() }) }, async ({ q, source }) => {
        const params = new URLSearchParams();
        if (q)
            params.set("q", q);
        if (source)
            params.set("source", source);
        const result = await apiRequestJson("GET", `/api/hosts${params.size ? `?${params.toString()}` : ""}`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        const hosts = Array.isArray(result.body) ? result.body : [];
        return textResult(JSON.stringify(hosts.map((host) => pickHostCompact(host)), null, 2));
    });
    server.registerTool("get_host", { title: "Get NetVision Host", description: "Return compact details for one known NetVision host. Does not return the host's full interface list. Use list_interfaces to inspect interfaces.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => {
        const result = await apiRequestJson("GET", `/api/hosts/${encodeURIComponent(hostId)}`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        return textResult(JSON.stringify(pickHostCompact(result.body), null, 2));
    });
    server.registerTool("test_host_snmp", { title: "Test Host SNMP", description: "Test the stored SNMP configuration for a persisted host without exposing credentials.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => textResult(await apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/test/snmp`)));
    server.registerTool("discover_interfaces", { title: "Discover SNMP Interfaces", description: "Run SNMP interface discovery for a persisted host and persist the discovered interfaces.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => textResult(await apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/interfaces/discover`)));
    server.registerTool("poll_host", { title: "Poll Host SNMP", description: "Run one manual SNMP poll for a persisted host. Automatic polling remains unchanged.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => textResult(await apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/poll`)));
    server.registerTool("list_interfaces", { title: "List Host Interfaces", description: "List interfaces for one known NetVision host in compact form. Use get_interface for detailed current information about one interface and get_interface_metrics for historical metrics.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => {
        const result = await apiRequestJson("GET", `/api/hosts/${encodeURIComponent(hostId)}/interfaces`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        const interfaces = Array.isArray(result.body) ? result.body : [];
        return textResult(JSON.stringify(interfaces.map((item) => pickInterfaceCompact(item)), null, 2));
    });
    server.registerTool("get_interface", { title: "Get Interface", description: "Return detailed current state for one known NetVision interface. Pass hostId when known: it reads only that host instead of every host. Use get_interface_metrics when historical time-series data is required.", inputSchema: z.object({ interfaceId: z.string().min(1), hostId: z.string().min(1).optional() }) }, async ({ interfaceId, hostId }) => {
        if (hostId) {
            const one = await apiRequestJson("GET", `/api/hosts/${encodeURIComponent(hostId)}/interfaces`);
            if (!one.ok)
                return textResult(apiErrorText(one));
            const found = (Array.isArray(one.body) ? one.body : []).find((item) => item.id === interfaceId);
            return textResult(JSON.stringify(found ? pickInterfaceDetail(found) : { ok: false, error: `Interface ${interfaceId} not found on host ${hostId}` }, null, 2));
        }
        const result = await apiRequestJson("GET", "/api/hosts");
        if (!result.ok)
            return textResult(apiErrorText(result));
        const hosts = Array.isArray(result.body) ? result.body : [];
        for (const host of hosts) {
            const record = host;
            const interfaces = record.interfaces;
            if (!Array.isArray(interfaces))
                continue;
            const found = interfaces.find((item) => item.id === interfaceId);
            if (found)
                return textResult(JSON.stringify(pickInterfaceDetail(found), null, 2));
        }
        return textResult(JSON.stringify({ ok: false, error: `Interface ${interfaceId} not found` }, null, 2));
    });
    server.registerTool("get_interface_metrics", { title: "Interface Metric History", description: "Return persisted historical metrics for one interface over a supported period.", inputSchema: z.object({ interfaceId: z.string().min(1), period: z.enum(["15m", "1h", "6h", "24h", "7d"]).default("1h") }) }, async ({ interfaceId, period }) => textResult(await apiRequest("GET", `/api/interfaces/${encodeURIComponent(interfaceId)}/history?period=${period}`)));
    server.registerTool("discover_lldp_topology", { title: "Discover LLDP Topology", description: "Discover the LLDP adjacency topology for all SNMP/SSH-enabled hosts of a map and return a review preview. SSH is used as a fallback only. This operation does not change the database.", inputSchema: z.object({ mapId: z.string().min(1), deepValidation: z.boolean().optional() }) }, async ({ mapId, deepValidation }) => textResult(await apiRequest("POST", "/api/topology/lldp/discover", { mapId, ...(deepValidation !== undefined ? { deepValidation } : {}) })));
    server.registerTool("preview_lldp_topology", { title: "Preview LLDP Topology", description: "Return a previously discovered LLDP topology preview by ID without changing anything.", inputSchema: z.object({ previewId: z.string().min(1) }) }, async ({ previewId }) => textResult(await apiRequest("POST", "/api/topology/lldp/preview", { previewId })));
    server.registerTool("apply_lldp_topology", { title: "Apply LLDP Topology", description: "Create only the selected (CREATE_LINK) LLDP adjacency links on a map. Ambiguous or unknown neighbors are never applied.", inputSchema: z.object({ previewId: z.string().min(1), mapId: z.string().min(1), selections: z.array(z.object({ adjacencyId: z.string().min(1), action: z.enum(["CREATE_LINK", "IGNORE"]) })).min(1) }) }, async ({ previewId, mapId, selections }) => textResult(await apiRequest("POST", "/api/topology/lldp/apply", { previewId, mapId, selections })));
    server.registerTool("list_bgp_peers", { title: "List BGP Peers", description: "List current BGP peers (IPv4 and IPv6 together) in compact form. Defaults to the MONITORED scope, which only includes devices with bgpMonitoringEnabled=true. Use scope=ALL to include every device that has at least one persisted BGP peer, and family to restrict the address family.", inputSchema: z.object({ deviceId: z.string().optional(), q: z.string().optional(), state: z.enum(["UP", "DOWN"]).optional(), family: z.enum(["ALL", "IPV4", "IPV6"]).default("ALL"), scope: z.enum(["MONITORED", "ALL"]).default("MONITORED") }) }, async ({ deviceId, q, state, family, scope }) => {
        const query = bgpListQuery(scope, state, q, deviceId, family);
        const result = await apiRequestJson("GET", `/api/bgp${query ? `?${query}` : ""}`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        const peers = flattenBgpDashboardPeers(result.body).map((peer) => compactBgpPeer(peer));
        return textResult(JSON.stringify(peers, null, 2));
    });
    server.registerTool("get_bgp_peer", { title: "Get BGP Peer", description: "Return current compact details for one known BGP peer: address family, local and remote AS, state, address-family-specific received routes, associated interface with RX/TX and the administratively confirmed adminState (UNKNOWN until an SSH read-back confirms it). Use list_bgp_peers to discover peer ids.", inputSchema: z.object({ peerId: z.string().min(1) }) }, async ({ peerId }) => {
        const result = await apiRequestJson("GET", `/api/bgp/peers/${encodeURIComponent(peerId)}`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        return textResult(JSON.stringify(compactBgpPeerDetail(result.body), null, 2));
    });
    server.registerTool("get_bgp_peer_history", { title: "BGP Peer History", description: "Return persisted BGP history for one peer (state samples and state-change events) over a supported period. Traffic history is intentionally excluded; use get_interface_metrics for interface RX/TX history.", inputSchema: z.object({ peerId: z.string().min(1), period: z.enum(["1h", "6h", "24h", "7d"]).default("1h") }) }, async ({ peerId, period }) => {
        const result = await apiRequestJson("GET", `/api/bgp/peers/${encodeURIComponent(peerId)}/history?period=${period}`);
        if (!result.ok)
            return textResult(apiErrorText(result));
        return textResult(JSON.stringify(compactBgpHistory(result.body), null, 2));
    });
    server.registerTool("discover_bgp", { title: "Discover BGP via SSH", description: "Run a manual SSH BGP discovery for a persisted host. Works even when bgpMonitoringEnabled is false and never enables monitoring automatically. Does not expose SSH credentials.", inputSchema: z.object({ hostId: z.string().min(1) }) }, async ({ hostId }) => textResult(await apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/bgp/discover`)));
    server.registerTool("get_interface_brief_ssh", { title: "Get Interface Brief via SSH (read-only)", description: "Run the single read-only Huawei VRP command `display interface brief` on an explicitly allow-listed NetVision host through a temporary SSH session, returning PHY, Protocol, InUti/OutUti (%) and in/out errors per interface. Only `display interface brief` is executed, together with the non-persistent session preparation `screen-length 0 temporary`; arbitrary commands are impossible and no configuration is changed. Hosts must be listed in NETVISION_INTERFACE_BRIEF_ALLOWED_HOSTS (host id, hostname or display name). Credentials are decrypted per call and never returned. Optional includeRaw returns the cleaned CLI output with a size limit.", inputSchema: z.object({ hostId: z.string().min(1).max(120), includeRaw: z.boolean().default(false), rawMaxChars: z.number().int().min(0).max(20_000).default(4_000) }) }, async ({ hostId, includeRaw, rawMaxChars }) => textResult(await interfaceBriefSshTool({ hostId, includeRaw, rawMaxChars })));
    server.registerTool("set_bgp_monitoring", { title: "Set BGP Monitoring", description: "Enable or disable BGP polling for a persisted host by setting Device.bgpMonitoringEnabled. The decision is manual and is never inferred from vendor or model.", inputSchema: z.object({ hostId: z.string().min(1), enabled: z.boolean() }) }, async ({ hostId, enabled }) => {
        const result = await apiRequestJson("PATCH", `/api/hosts/${encodeURIComponent(hostId)}`, { bgpMonitoringEnabled: enabled });
        if (!result.ok)
            return textResult(apiErrorText(result));
        const host = result.body;
        return textResult(JSON.stringify({ hostId, hostname: host.hostname ?? null, bgpMonitoringEnabled: host.bgpMonitoringEnabled ?? enabled }, null, 2));
    });
    // Engenharia de redes, somente consulta de dados ja gravados (topologia, BGP, MPLS, alarmes, interfaces).
    // O modulo recebe apenas GET: nao consegue alterar nada, abrir SSH nem disparar SNMP.
    registerEngineeringTools(server, (route, timeoutMs) => apiRequestJson("GET", route, undefined, timeoutMs));
    // Diagnostico VSI/MPLS somente-consulta. As 8 ferramentas apenas repassam a /api/vsi-mcp/tools/:tool,
    // onde ficam autorizacao, aprovacao one-shot, politica de comandos e limites. A execucao OPERACIONAL (SSH) so e habilitada
    // se a conta de servico do MCP tiver papel OPERATOR (verificado em /api/auth/me).
    registerVsiMcpTools(server, (tool, args) => apiRequest("POST", `/api/vsi-mcp/tools/${tool}`, args, VSI_TOOL_TIMEOUT_MS), vsiOperationalRoleGuard);
    server.registerTool("get_pppoe_online", {
        title: "PPPoE Online (read-only)",
        description: "Return how many PPPoE sessions are online using the aggregate PPP counters NetVision collects over a directed SNMP GET (Huawei and MikroTik; Juniper has no validated aggregate OID and is reported unsupported) and persists in the host inventory: total for the queried scope, count per device, hostname/identification, vendor, SNMP source, last reading timestamp, age and a stale flag. Reads the same inventory route list_hosts uses, so it needs no extra API route and no new collection. Does NOT require the CONCENTRATOR/OTHER/UNKNOWN classification, does NOT read individual sessions or history, does NOT trigger collection and never changes equipment. totals.online includes stale readings (same basis as the PPP TOTAL widget); present totals.onlineFresh when the number must be current. When the API does not publish the PPP fields the answer is available:false with an explicit reason instead of zeros.",
        inputSchema: z.object({
            q: z.string().min(1).optional(),
            vendor: z.string().min(1).optional(),
            site: z.string().min(1).optional(),
            source: z.enum(["SNMP_HUAWEI", "SNMP_MIKROTIK", "SNMP_JUNIPER"]).optional(),
        }),
    }, async ({ q, vendor, site, source }) => {
        const filters = {
            ...(q ? { q } : {}),
            ...(vendor ? { vendor } : {}),
            ...(site ? { site } : {}),
            ...(source ? { source } : {}),
        };
        const result = await apiRequestJson("GET", pppoeHostsQuery(filters), undefined, PPPOE_API_TIMEOUT_MS);
        if (!result.ok)
            return textResult(apiErrorText(result));
        const hosts = Array.isArray(result.body) ? result.body : [];
        return textResult(JSON.stringify(compactPppoeOnline(hosts, { filters }), null, 2));
    });
    server.registerTool("ssh_read_host", {
        title: "SSH Read-Only Host Diagnostics",
        description: "Run ONE predefined READ-ONLY CLI operation on a persisted host over SSH (Huawei VRP, Juniper Junos, MikroTik RouterOS). " +
            "The API holds the SSH credential and enforces a per-vendor command allowlist; there is no free-text command, no configuration mode and no administrative/disconnect action. " +
            "Operations: VERSION; SYSTEM_RESOURCES; INTERFACES_STATUS; INTERFACE_DETAIL (requires interfaceName); OPTICAL_TRANSCEIVERS (optional interfaceName); BGP_PEERS; " +
            "MPLS_LDP (LDP peers/sessions); MPLS_LSP (LSPs; Junos also returns route table inet.3); " +
            "ROUTING_TABLE (optional prefix, IP or CIDR); ARP_TABLE; MAC_TABLE; LLDP_NEIGHBORS; LOGS (optional lines 1-200); ALARMS; VLAN; " +
            "PING (requires target, optional count 1-5, optional source IP literal and routingInstance on Juniper); " +
            "TRACEROUTE (requires target, optional maxHops 1-30 on Huawei/MikroTik, optional source and routingInstance on Juniper). " +
            "Some operations are not available on every vendor/platform (e.g. ALARMS/OPTICAL_TRANSCEIVERS/MPLS_LSP on RouterOS; MAC_TABLE/VLAN on Juniper MX; ARP/OPTICAL V600; OPTICAL V800) and are refused by the API.",
        inputSchema: SSH_READ_HOST_INPUT_SCHEMA,
    }, async ({ hostId, operation, ...params }) => {
        const payload = buildSshReadHostPayload(operation, params);
        return textResult(await apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/ssh/read`, payload, SSH_READ_HOST_TIMEOUT_MS));
    });
    /* --- resolve_circuit (somente leitura; SEM SSH; DB + cache + SNMP read-only) ------ */
    server.registerTool("resolve_circuit", {
        title: "Resolve Network Circuit (Read-Only)",
        description: "Resolve a circuit request (e.g. 'circuito da ITOP', 'IP de transporte da CIRION', 'circuitos da TUDDO') or a BGP peer IP into structured, evidence-backed circuit data: operator, client, device/model/vendor, physical/logical/parent interface and logical unit, VLAN only when confirmed (logical unit is NEVER treated as VLAN), L2/L3 transport, IPv4/IPv6 local+remote addressing with mask/prefix, routing-instance/VRF, ASNs, BGP state, RX/TX and capacity breakdown (physical/LAG/logical; contracted bandwidth is UNKNOWN and never inferred), history, alarms, freshness, and source+timestamp for every field. " +
            "Strictly read-only: never opens SSH, never runs a device command, never exposes credentials. Uses persisted inventory first, then cached/on-demand SNMP read-only (IP-MIB/IPV6-MIB and Juniper BGP4-V2-MIB when available). " +
            "Status explains the outcome: RESOLVED, MULTIPLE_CIRCUITS (legitimate redundancy), AMBIGUOUS (do not pick), INCOMPLETE, NOT_FOUND, STALE. Never presents stale data as current; BGP/SNMP/traffic health does NOT prove absence of loss/latency end-to-end. " +
            "For a live test (PING/TRACEROUTE), call ssh_read_host explicitly using answer.recommendedTest.",
        inputSchema: z.object({
            query: z.string().trim().min(1).max(160).optional(),
            peerAddress: z.string().trim().min(2).max(45).optional(),
            deviceId: z.string().trim().min(1).max(80).optional(),
            family: z.enum(["IPV4", "IPV6"]).optional(),
            cacheSeconds: z.number().int().min(0).max(3600).optional(),
        }).strict().refine((value) => Boolean(value.query || value.peerAddress), {
            message: "Informe query ou peerAddress",
        }),
    }, async ({ query, peerAddress, deviceId, family, cacheSeconds }) => {
        const payload = {
            ...(query ? { query } : {}),
            ...(peerAddress ? { peerAddress } : {}),
            ...(deviceId ? { deviceId } : {}),
            ...(family ? { family } : {}),
            ...(cacheSeconds !== undefined ? { cacheSeconds } : {}),
        };
        return textResult(await apiRequest("POST", "/api/circuits/resolve", payload, 35_000));
    });
    return server;
}
const httpServer = createServer(async (req, res) => {
    try {
        if (req.url === "/health") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ status: "ok", service: "gmj-netvision-mcp" }));
            return;
        }
        if (req.url !== "/mcp") {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "Not found" }));
            return;
        }
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        const server = createNetVisionMcpServer();
        await server.connect(transport);
        await transport.handleRequest(req, res);
        res.on("close", () => { void transport.close(); void server.close(); });
    }
    catch (error) {
        console.error(error);
        if (!res.headersSent)
            res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Internal MCP server error" }));
    }
});
if (process.env.MCP_SKIP_LISTEN !== "1") {
    httpServer.listen(PORT, HOST, () => {
        console.log(`GMJ NetVision MCP listening on http://${HOST}:${PORT}/mcp`);
    });
}
