/**
 * Read-only Huawei SSH collection for the MCP `get_interface_brief_ssh` tool.
 *
 * Design constraints (operator requirements):
 *  - the only Huawei command executed is `display interface brief`, preceded by
 *    the temporary, non-persistent session preparation `screen-length 0 temporary`;
 *  - no arbitrary command can be injected by a caller;
 *  - only hosts explicitly allow-listed are reachable;
 *  - credentials are decrypted per call with the same AES-256-GCM vault format
 *    used by the API and are never returned, logged or cached;
 *  - one SSH session at a time (concurrency guard), bounded timeout and output.
 */
import { createDecipheriv } from "node:crypto";
import { Client, type ConnectConfig } from "ssh2";
import pg from "pg";
import {
  cleanInterfaceBriefOutput,
  parseInterfaceBrief,
  truncateRaw,
  type InterfaceBriefEntry,
} from "./interface-brief-parser.js";

export const INTERFACE_BRIEF_COMMAND = "display interface brief";
export const INTERFACE_BRIEF_PREP_COMMAND = "screen-length 0 temporary";
export const INTERFACE_BRIEF_COMMANDS: readonly string[] = [
  INTERFACE_BRIEF_PREP_COMMAND,
  INTERFACE_BRIEF_COMMAND,
];
export const INTERFACE_BRIEF_ALLOWLIST_ENV = "NETVISION_INTERFACE_BRIEF_ALLOWED_HOSTS";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_STDOUT_CHARS = 400_000;

export interface InterfaceBriefHostRecord {
  id: string;
  hostname: string;
  displayName: string | null;
  sshHost: string;
  sshPort: number;
  sshUsername: string;
  contextCommand: string | null;
  encryptedPayload: Uint8Array | null;
}

export type HostLookup = (hostId: string) => Promise<InterfaceBriefHostRecord | null>;

export interface SshCommandRequest {
  host: string;
  port: number;
  username: string;
  password: string;
  commands: readonly string[];
  timeoutMs: number;
  maxStdoutChars: number;
}

export interface SshCommandOutcome {
  stdout: string;
  durationMs: number;
  truncated: boolean;
  closedByPeer: boolean;
}

export interface SshCommandTransport {
  run(request: SshCommandRequest): Promise<SshCommandOutcome>;
}

export interface InterfaceBriefMetrics {
  calls: number;
  ok: number;
  failed: number;
  busyRejected: number;
  notAllowed: number;
  timeouts: number;
  lastDurationMs: number | null;
  totalDurationMs: number;
  lastCollectedAt: string | null;
  lastErrorCode: string | null;
  inFlight: boolean;
}

const metrics: InterfaceBriefMetrics = {
  calls: 0,
  ok: 0,
  failed: 0,
  busyRejected: 0,
  notAllowed: 0,
  timeouts: 0,
  lastDurationMs: null,
  totalDurationMs: 0,
  lastCollectedAt: null,
  lastErrorCode: null,
  inFlight: false,
};

export function interfaceBriefMetrics(): InterfaceBriefMetrics {
  return { ...metrics };
}

/** Splits a comma/space separated allow-list into trimmed lower-case entries. */
export function parseAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[,\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))];
}

export function isHostAllowed(record: InterfaceBriefHostRecord, allowlist: readonly string[]): boolean {
  const normalized = allowlist.map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  if (!normalized.length) return false;
  const candidates = [record.id, record.hostname, record.displayName ?? ""]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return candidates.some((candidate) => normalized.includes(candidate));
}

/** Decrypts the SshCredential payload (iv[12] | tag[16] | ciphertext, aes-256-gcm). */
export function decryptSshPassword(encryptedPayload: Uint8Array, base64Key: string): string {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("Credential encryption key must decode to 32 bytes");
  const buffer = Buffer.from(encryptedPayload);
  if (buffer.length <= 28) throw new Error("Encrypted SSH credential payload is too short");
  const decipher = createDecipheriv("aes-256-gcm", key, buffer.subarray(0, 12));
  decipher.setAuthTag(buffer.subarray(12, 28));
  const plaintext = Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plaintext) as { password?: unknown };
  if (typeof parsed.password !== "string" || !parsed.password) {
    throw new Error("Decrypted SSH credential does not contain a password");
  }
  return parsed.password;
}

function withoutPrismaQuery(url: string): string {
  const index = url.indexOf("?");
  if (index < 0) return url;
  const params = new URLSearchParams(url.slice(index + 1));
  params.delete("schema");
  const rest = params.toString();
  return rest ? `${url.slice(0, index)}?${rest}` : url.slice(0, index);
}

const HOST_LOOKUP_SQL = `
  SELECT d.id,
         d.hostname,
         d."displayName" AS "displayName",
         COALESCE(d."sshHost", d."managementIp") AS "sshHost",
         d."sshPort" AS "sshPort",
         d."sshUsername" AS "sshUsername",
         d."sshContextCommand" AS "sshContextCommand",
         c."encryptedPayload" AS "encryptedPayload"
    FROM "Device" d
    LEFT JOIN "SshCredential" c ON c.id = d."sshCredentialId"
   WHERE d.id = $1
     AND d."sshEnabled" = true
   LIMIT 1`;

export interface HostLookupPool extends HostLookup {
  close(): Promise<void>;
}

export function createPgHostLookup(databaseUrl: string): HostLookupPool {
  const pool = new pg.Pool({
    connectionString: withoutPrismaQuery(databaseUrl),
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    application_name: "netvision-mcp-interface-brief",
  });
  const lookup: HostLookupPool = Object.assign(
    async (hostId: string): Promise<InterfaceBriefHostRecord | null> => {
      const result = await pool.query(HOST_LOOKUP_SQL, [hostId]);
      const row = result.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      const sshHost = typeof row.sshHost === "string" ? row.sshHost : "";
      const sshUsername = typeof row.sshUsername === "string" ? row.sshUsername : "";
      const payload = row.encryptedPayload;
      return {
        id: String(row.id),
        hostname: String(row.hostname),
        displayName: typeof row.displayName === "string" ? row.displayName : null,
        sshHost,
        sshPort: Number(row.sshPort ?? 22),
        sshUsername,
        contextCommand: typeof row.sshContextCommand === "string" ? row.sshContextCommand : null,
        encryptedPayload: payload instanceof Uint8Array ? payload : null,
      };
    },
    { close: () => pool.end() },
  );
  return lookup;
}

let cachedLookup: { url: string; lookup: HostLookupPool } | null = null;

export function getHostLookup(databaseUrl: string): HostLookupPool {
  if (cachedLookup && cachedLookup.url === databaseUrl) return cachedLookup.lookup;
  if (cachedLookup) void cachedLookup.lookup.close().catch(() => undefined);
  cachedLookup = { url: databaseUrl, lookup: createPgHostLookup(databaseUrl) };
  return cachedLookup.lookup;
}

export type InterfaceBriefErrorCode =
  | "HOST_NOT_ALLOWED"
  | "HOST_NOT_FOUND"
  | "SSH_DISABLED"
  | "SSH_CREDENTIAL_MISSING"
  | "CREDENTIAL_KEY_MISSING"
  | "CREDENTIAL_DECRYPT_FAILED"
  | "DATABASE_UNAVAILABLE"
  | "SSH_AUTH_FAILED"
  | "SSH_UNREACHABLE"
  | "SSH_TIMEOUT"
  | "SSH_FAILURE"
  | "INCOMPLETE_OUTPUT"
  | "BUSY"
  | "INVALID_INPUT";

export function classifySshFailure(message: string): InterfaceBriefErrorCode {
  if (/authentication|userauth|all configured authentication methods failed|permission denied/i.test(message)) {
    return "SSH_AUTH_FAILED";
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return "SSH_TIMEOUT";
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|connect ECONN|network is unreachable/i.test(message)) {
    return "SSH_UNREACHABLE";
  }
  return "SSH_FAILURE";
}

const IDLE_COMPLETE_MS = 1_500;
const READY_TIMEOUT_MS = 10_000;

/** ssh2 transport: one interactive VRP shell per call, closed with `quit`. */
export function createSsh2Transport(): SshCommandTransport {
  return {
    run(request: SshCommandRequest): Promise<SshCommandOutcome> {
      return new Promise<SshCommandOutcome>((resolve, reject) => {
        const started = Date.now();
        const connection = new Client();
        const config: ConnectConfig = {
          host: request.host,
          port: request.port,
          username: request.username,
          password: request.password,
          readyTimeout: Math.min(READY_TIMEOUT_MS, request.timeoutMs),
          keepaliveInterval: 5_000,
          keepaliveCountMax: 2,
        };

        let settled = false;
        let stdout = "";
        let truncated = false;
        let closedByPeer = false;
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const timers: Array<ReturnType<typeof setTimeout>> = [];

        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          if (idleTimer) clearTimeout(idleTimer);
          for (const timer of timers) clearTimeout(timer);
          try {
            connection.end();
          } catch {
            /* connection already gone */
          }
          if (error) reject(error);
          else resolve({ stdout, durationMs: Date.now() - started, truncated, closedByPeer });
        };

        const hardTimeout = setTimeout(
          () => finish(new Error(`SSH command timeout after ${request.timeoutMs} ms`)),
          request.timeoutMs,
        );
        timers.push(hardTimeout);

        connection.on("error", (error: Error) => finish(error));

        connection.on("ready", () => {
          connection.shell({ term: "vt100", rows: 200, cols: 512 }, (shellError, stream) => {
            if (shellError) {
              finish(new Error(`SSH shell failed: ${shellError.message}`));
              return;
            }
            const armIdle = (): void => {
              if (idleTimer) clearTimeout(idleTimer);
              idleTimer = setTimeout(() => finish(), IDLE_COMPLETE_MS);
            };
            stream.on("data", (chunk: Buffer) => {
              const text = chunk.toString("utf8");
              if (stdout.length + text.length > request.maxStdoutChars) {
                stdout = (stdout + text.slice(0, Math.max(0, request.maxStdoutChars - stdout.length)));
                truncated = true;
              } else {
                stdout += text;
              }
              armIdle();
            });
            stream.stderr.on("data", (chunk: Buffer) => {
              // VRP reports real errors on the shell itself; stderr is kept for diagnostics only.
              const text = chunk.toString("utf8");
              if (stdout.length < request.maxStdoutChars) stdout += text;
              armIdle();
            });
            stream.on("close", () => {
              closedByPeer = true;
              finish();
            });
            stream.on("error", (error: Error) => finish(error));
            const script = [...request.commands, "quit"].join("\r\n");
            stream.write(`${script}\r\n`);
            armIdle();
          });
        });

        try {
          connection.connect(config);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
  };
}

export interface CollectInterfaceBriefOptions {
  hostId: string;
  allowlist: readonly string[];
  lookupHost: HostLookup;
  decryptPassword: (encryptedPayload: Uint8Array) => string;
  transport: SshCommandTransport;
  includeRaw?: boolean;
  rawMaxChars?: number;
  timeoutMs?: number;
  maxStdoutChars?: number;
  now?: () => Date;
  runLock?: <T>(task: () => Promise<T>) => Promise<T>;
}

export interface InterfaceBriefSshResult {
  status: "OK" | "ERROR";
  host: { id: string; hostname: string; displayName: string | null } | null;
  target: { host: string; port: number; usernameConfigured: boolean } | null;
  collectedAt: string;
  durationMs: number;
  command: string;
  interfaceCount: number;
  interfaces: InterfaceBriefEntry[];
  adminDownCount: number;
  protocolDownCount: number;
  unparsedLineCount: number;
  warnings: string[];
  raw?: string;
  rawTruncated?: boolean;
  outputTruncated: boolean;
  metrics: InterfaceBriefMetrics;
  error: { code: InterfaceBriefErrorCode; message: string } | null;
}

let sshInFlight = false;

async function withSshLock<T>(task: () => Promise<T>): Promise<T> {
  if (sshInFlight) throw Object.assign(new Error("Another SSH interface brief collection is in progress"), { code: "BUSY" as const });
  sshInFlight = true;
  metrics.inFlight = true;
  try {
    return await task();
  } finally {
    sshInFlight = false;
    metrics.inFlight = false;
  }
}

function emptyResult(now: Date): InterfaceBriefSshResult {
  return {
    status: "ERROR",
    host: null,
    target: null,
    collectedAt: now.toISOString(),
    durationMs: 0,
    command: INTERFACE_BRIEF_COMMAND,
    interfaceCount: 0,
    interfaces: [],
    adminDownCount: 0,
    protocolDownCount: 0,
    unparsedLineCount: 0,
    warnings: [],
    outputTruncated: false,
    metrics: interfaceBriefMetrics(),
    error: null,
  };
}

export async function collectInterfaceBrief(options: CollectInterfaceBriefOptions): Promise<InterfaceBriefSshResult> {
  const now = options.now ?? (() => new Date());
  const startedAt = Date.now();
  const result = emptyResult(now());
  const runLock = options.runLock ?? withSshLock;
  const hostId = options.hostId?.trim();
  const includeRaw = options.includeRaw === true;
  const rawMaxChars = options.rawMaxChars ?? 4_000;

  const fail = (code: InterfaceBriefErrorCode, message: string): InterfaceBriefSshResult => {
    metrics.calls += 1;
    metrics.failed += 1;
    metrics.lastErrorCode = code;
    metrics.lastDurationMs = Date.now() - startedAt;
    metrics.totalDurationMs += metrics.lastDurationMs;
    if (code === "HOST_NOT_ALLOWED") metrics.notAllowed += 1;
    if (code === "BUSY") metrics.busyRejected += 1;
    if (code === "SSH_TIMEOUT") metrics.timeouts += 1;
    result.status = "ERROR";
    result.durationMs = metrics.lastDurationMs;
    result.error = { code, message };
    result.collectedAt = now().toISOString();
    result.metrics = interfaceBriefMetrics();
    return result;
  };

  if (!hostId || hostId.length > 120 || /[\s;|&`$]/.test(hostId)) {
    return fail("INVALID_INPUT", "hostId must be a single NetVision host identifier");
  }

  let record: InterfaceBriefHostRecord | null;
  try {
    record = await options.lookupHost(hostId);
  } catch (error) {
    return fail("DATABASE_UNAVAILABLE", `Host lookup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!record) return fail("HOST_NOT_FOUND", `No SSH-enabled NetVision host matches hostId ${hostId}`);
  if (!record.sshHost || !record.sshUsername) {
    return fail("SSH_DISABLED", `Host ${record.hostname} has no SSH host/username configured`);
  }
  result.host = { id: record.id, hostname: record.hostname, displayName: record.displayName };
  result.target = { host: record.sshHost, port: record.sshPort, usernameConfigured: Boolean(record.sshUsername) };

  if (!isHostAllowed(record, options.allowlist)) {
    return fail(
      "HOST_NOT_ALLOWED",
      `Host ${record.hostname} is not in the SSH interface brief allow-list (${INTERFACE_BRIEF_ALLOWLIST_ENV})`,
    );
  }
  if (!record.encryptedPayload) {
    return fail("SSH_CREDENTIAL_MISSING", `Host ${record.hostname} has no SSH credential configured`);
  }

  let password: string | null = null;
  try {
    password = options.decryptPassword(record.encryptedPayload);
  } catch (error) {
    return fail(
      "CREDENTIAL_DECRYPT_FAILED",
      `SSH credential could not be decrypted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Only the read-only command (and the non-persistent screen preparation) is
  // ever executed. A host-level SSH context command is intentionally NOT run:
  // it could switch the CLI context, and this tool must stay single-command.
  const commands = [...INTERFACE_BRIEF_COMMANDS];

  try {
    const outcome = await runLock(() =>
      options.transport.run({
        host: record.sshHost,
        port: record.sshPort,
        username: record.sshUsername,
        password: password as string,
        commands,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxStdoutChars: options.maxStdoutChars ?? DEFAULT_MAX_STDOUT_CHARS,
      }),
    );
    const cleaned = cleanInterfaceBriefOutput(outcome.stdout, commands);
    const parsed = parseInterfaceBrief(cleaned);
    result.collectedAt = now().toISOString();
    result.durationMs = Date.now() - startedAt;
    result.outputTruncated = outcome.truncated;
    result.interfaces = parsed.interfaces;
    result.interfaceCount = parsed.interfaces.length;
    result.adminDownCount = parsed.interfaces.filter((item) => item.adminDown).length;
    result.protocolDownCount = parsed.interfaces.filter((item) => item.protocolDown).length;
    result.unparsedLineCount = parsed.unparsedLines.length;
    result.warnings = [...parsed.warnings];
    if (outcome.truncated) result.warnings.push("OUTPUT_TRUNCATED");
    if (record.contextCommand?.trim()) result.warnings.push("HOST_CONTEXT_COMMAND_NOT_APPLIED");
    if (includeRaw) {
      const raw = truncateRaw(cleaned, rawMaxChars);
      result.raw = raw.text;
      result.rawTruncated = raw.truncated;
    }

    if (!parsed.complete) {
      metrics.calls += 1;
      metrics.failed += 1;
      metrics.lastErrorCode = "INCOMPLETE_OUTPUT";
      metrics.lastDurationMs = result.durationMs;
      metrics.totalDurationMs += metrics.lastDurationMs;
      result.status = "ERROR";
      result.error = {
        code: "INCOMPLETE_OUTPUT",
        message: parsed.headerFound
          ? "display interface brief returned no parsable interface rows"
          : "display interface brief header was not found in the SSH output",
      };
      result.metrics = interfaceBriefMetrics();
      return result;
    }

    metrics.calls += 1;
    metrics.ok += 1;
    metrics.lastDurationMs = result.durationMs;
    metrics.totalDurationMs += metrics.lastDurationMs;
    metrics.lastCollectedAt = result.collectedAt;
    result.status = "OK";
    result.error = null;
    result.metrics = interfaceBriefMetrics();
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: InterfaceBriefErrorCode })?.code === "BUSY" ? "BUSY" : classifySshFailure(message);
    result.durationMs = Date.now() - startedAt;
    result.collectedAt = now().toISOString();
    return fail(code, message);
  }
}
