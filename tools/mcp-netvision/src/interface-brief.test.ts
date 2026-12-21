import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";

process.env.MCP_SKIP_LISTEN = "1";

const {
  collectInterfaceBrief,
  decryptSshPassword,
  interfaceBriefMetrics,
  isHostAllowed,
  parseAllowlist,
  classifySshFailure,
  INTERFACE_BRIEF_COMMANDS,
} = await import("./ssh-interface-brief.js");
const {
  parseInterfaceBrief,
  cleanInterfaceBriefOutput,
  truncateRaw,
} = await import("./interface-brief-parser.js");

/** Realistic VRP `display interface brief` capture with echo, legend and prompt. */
const FIXTURE_RAW = `<BHE-VTA-F1A-BGP-01>display interface brief
PHY: Physical
*down: administratively down
#down: L2/L3 down
(l): loopback
(s): spoofing
(E): E-Trunk down
(b): BFD down
(e): ETHOAM down
(d): Dampening Suppressed
(p): port alarm down
(l): Local link loss
InUti/OutUti: input utility/output utility
Interface                   PHY      Protocol  InUti OutUti   inErrors  outErrors
Eth-Trunk1                  up       up          0%     0%          0          0
Eth-Trunk1.3043             up       up       0.01%  1.25%          0          0
Eth-Trunk1.3044             up       up         12%    8.5%         12          3
Eth-Trunk1.3024             down     down        --     --          0          0
100GE1/0/1                  up       up          3%     2%          0          0
100GE1/0/2                  *down    down        --     --          0          0
100GE1/0/3                  up       down        --     --          7          0
100GE1/0/4                  up       up          0%     0%          0          0
LoopBack0                   up       up(s)       --     --          0          0
XGigabitEthernet0/0/1       up       up        0.5%   0.0%          0          0
Eth-Trunk1.9999             up
  ---- More ----
<BHE-VTA-F1A-BGP-01>`;

function byName(output: string): Map<string, Record<string, unknown>> {
  const parsed = parseInterfaceBrief(output);
  return new Map(parsed.interfaces.map((item) => [item.name, item as unknown as Record<string, unknown>]));
}

test("parses aggregate and subinterfaces Eth-Trunk1/.3043/.3044/.3024", () => {
  const interfaces = byName(FIXTURE_RAW);
  assert.ok(interfaces.has("Eth-Trunk1"));
  assert.ok(interfaces.has("Eth-Trunk1.3043"));
  assert.ok(interfaces.has("Eth-Trunk1.3044"));
  assert.ok(interfaces.has("Eth-Trunk1.3024"));
  assert.equal(interfaces.get("Eth-Trunk1.3043")?.inUtiPercent, 0.01);
  assert.equal(interfaces.get("Eth-Trunk1.3043")?.outUtiPercent, 1.25);
  assert.equal(interfaces.get("Eth-Trunk1.3044")?.inErrors, 12);
  assert.equal(interfaces.get("Eth-Trunk1.3044")?.outErrors, 3);
});

test("parses 100GE physical interfaces", () => {
  const interfaces = byName(FIXTURE_RAW);
  assert.equal(interfaces.get("100GE1/0/1")?.inUtiPercent, 3);
  assert.equal(interfaces.get("100GE1/0/1")?.outUtiPercent, 2);
  assert.equal(interfaces.get("100GE1/0/1")?.phy, "up");
});

test("marks administratively down interfaces (*down)", () => {
  const interfaces = byName(FIXTURE_RAW);
  const adminDown = interfaces.get("100GE1/0/2");
  assert.equal(adminDown?.phy, "*down");
  assert.equal(adminDown?.adminDown, true);
  assert.equal(adminDown?.protocolDown, true);
  assert.equal(adminDown?.inUtiPercent, null);
});

test("marks protocol down interfaces while PHY stays up", () => {
  const interfaces = byName(FIXTURE_RAW);
  const item = interfaces.get("100GE1/0/3");
  assert.equal(item?.phy, "up");
  assert.equal(item?.protocol, "down");
  assert.equal(item?.adminDown, false);
  assert.equal(item?.protocolDown, true);
  assert.equal(item?.inErrors, 7);
});

test("keeps 0% utilization as zero, not null", () => {
  const interfaces = byName(FIXTURE_RAW);
  assert.equal(interfaces.get("Eth-Trunk1")?.inUtiPercent, 0);
  assert.equal(interfaces.get("Eth-Trunk1")?.outUtiPercent, 0);
  assert.equal(interfaces.get("100GE1/0/4")?.inUtiPercent, 0);
});

test("parses decimal utilization including 0.0%", () => {
  const interfaces = byName(FIXTURE_RAW);
  assert.equal(interfaces.get("XGigabitEthernet0/0/1")?.inUtiPercent, 0.5);
  assert.equal(interfaces.get("XGigabitEthernet0/0/1")?.outUtiPercent, 0);
});

test("accepts decorated protocol values such as up(s)", () => {
  const interfaces = byName(FIXTURE_RAW);
  assert.equal(interfaces.get("LoopBack0")?.protocol, "up(s)");
  assert.equal(interfaces.get("LoopBack0")?.protocolDown, false);
});

test("parses VRP sub-rate names such as 100GE0/1/53(100M) with a base name", () => {
  const parsed = parseInterfaceBrief(
    [
      "Interface                   PHY   Protocol  InUti OutUti   inErrors  outErrors",
      "100GE0/1/53(100M)           down  down         0%     0%          0          0",
      "25GE0/1/28(100M)            up    up           1.5%   2%          0          0",
    ].join("\n"),
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.interfaces.length, 2);
  assert.equal(parsed.interfaces[0]?.name, "100GE0/1/53(100M)");
  assert.equal(parsed.interfaces[0]?.baseName, "100GE0/1/53");
  assert.equal(parsed.interfaces[0]?.protocolDown, true);
  assert.equal(parsed.interfaces[1]?.baseName, "25GE0/1/28");
  assert.equal(parsed.interfaces[1]?.inUtiPercent, 1.5);
  assert.deepEqual(parsed.unparsedLines, []);
});

test("accepts ^down (standby) and two-letter protocol decorations from real captures", () => {
  const parsed = parseInterfaceBrief(
    [
      "Interface                   PHY   Protocol  InUti OutUti   inErrors  outErrors",
      "100GE0/1/10                 ^down ^down        --     --          0          0",
      "100GE0/1/11                 up    up(ld)      0%     0%          0          0",
      "100GE0/1/12                 up    (sd)        0%     0%          0          0",
    ].join("\n"),
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.interfaces.length, 3);
  assert.equal(parsed.interfaces[0]?.phy, "^down");
  assert.equal(parsed.interfaces[0]?.protocolDown, true);
  assert.equal(parsed.interfaces[1]?.protocol, "up(ld)");
  assert.equal(parsed.interfaces[1]?.protocolDown, false);
  assert.equal(parsed.interfaces[2]?.protocolDown, true);
});

test("ignores the quit echo that follows the table in real captures", () => {
  const raw = `${FIXTURE_RAW}\n<BHE-VTA-F1A-BGP-01>quit\n`;
  const parsed = parseInterfaceBrief(raw);
  assert.equal(parsed.interfaces.length, 10);
  assert.ok(!parsed.unparsedLines.includes("quit"));
  assert.ok(!cleanInterfaceBriefOutput(raw, ["screen-length 0 temporary"]).includes("quit"));
});

test("reports malformed rows without discarding valid interfaces", () => {
  const parsed = parseInterfaceBrief(FIXTURE_RAW);
  assert.equal(parsed.complete, true);
  assert.ok(parsed.unparsedLines.includes("Eth-Trunk1.9999             up"));
  assert.equal(parsed.interfaces.length, 10);
});

test("detects an incomplete response without header", () => {
  const parsed = parseInterfaceBrief("<BHE-VTA-F1A-BGP-01>\n% Unrecognized command found at '^' position.\n");
  assert.equal(parsed.headerFound, false);
  assert.equal(parsed.complete, false);
  assert.deepEqual(parsed.warnings, ["HEADER_NOT_FOUND"]);
});

test("detects a header without interface rows", () => {
  const parsed = parseInterfaceBrief("Interface PHY Protocol InUti OutUti inErrors outErrors\n");
  assert.equal(parsed.headerFound, true);
  assert.equal(parsed.complete, false);
  assert.deepEqual(parsed.warnings, ["NO_INTERFACE_ROWS"]);
});

test("tolerates ANSI escapes and CRLF captures", () => {
  const raw = FIXTURE_RAW.replace(/\n/g, "\r\n").replace("Eth-Trunk1 ", "\u001b[1mEth-Trunk1\u001b[0m ");
  const interfaces = byName(raw);
  assert.equal(interfaces.get("Eth-Trunk1")?.inUtiPercent, 0);
});

test("cleanInterfaceBriefOutput drops echo, prompt and pagination markers", () => {
  const cleaned = cleanInterfaceBriefOutput(FIXTURE_RAW, INTERFACE_BRIEF_COMMANDS);
  assert.ok(!cleaned.includes("<BHE-VTA-F1A-BGP-01>"));
  assert.ok(!cleaned.includes("---- More ----"));
  assert.ok(!/^display interface brief$/m.test(cleaned));
  assert.ok(cleaned.startsWith("PHY: Physical"));
});

test("truncateRaw enforces the configured maximum", () => {
  assert.deepEqual(truncateRaw("abcdef", 3), { text: "abc", truncated: true });
  assert.deepEqual(truncateRaw("abc", 10), { text: "abc", truncated: false });
  assert.deepEqual(truncateRaw("abc", 0), { text: "", truncated: true });
});

test("allow-list parsing and matching is explicit and case-insensitive", () => {
  assert.deepEqual(parseAllowlist(" BHE-VTA-F1A-BGP-01 , host-1\n"), ["bhe-vta-f1a-bgp-01", "host-1"]);
  assert.deepEqual(parseAllowlist(undefined), []);
  const record = {
    id: "host-1",
    hostname: "BHE-VTA-F1A-BGP-01",
    displayName: "NE8000 BH",
    sshHost: "45.163.144.1",
    sshPort: 2222,
    sshUsername: "operator",
    contextCommand: null,
    encryptedPayload: null,
  };
  assert.equal(isHostAllowed(record, ["bhe-vta-f1a-bgp-01"]), true);
  assert.equal(isHostAllowed(record, ["host-1"]), true);
  assert.equal(isHostAllowed(record, ["ne8000 bh"]), true);
  assert.equal(isHostAllowed(record, ["other-host"]), false);
  assert.equal(isHostAllowed(record, []), false);
});

test("decryptSshPassword round-trips the API vault format", () => {
  const key = randomBytes(32).toString("base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ password: "s3cr3t-value" }), "utf8"),
    cipher.final(),
  ]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  assert.equal(decryptSshPassword(payload, key), "s3cr3t-value");
  assert.throws(() => decryptSshPassword(payload, randomBytes(16).toString("base64")), /32 bytes/);
});

test("classifySshFailure maps transport errors to stable codes", () => {
  assert.equal(classifySshFailure("All configured authentication methods failed"), "SSH_AUTH_FAILED");
  assert.equal(classifySshFailure("SSH command timeout after 25000 ms"), "SSH_TIMEOUT");
  assert.equal(classifySshFailure("connect ECONNREFUSED 45.163.144.1:2222"), "SSH_UNREACHABLE");
  assert.equal(classifySshFailure("channel closed unexpectedly"), "SSH_FAILURE");
});

interface CapturedRequest {
  host: string;
  port: number;
  username: string;
  password: string;
  commands: readonly string[];
}

function fakeTransport(stdout: string, captured: CapturedRequest[]) {
  return {
    run: async (request: CapturedRequest) => {
      captured.push(request);
      return { stdout, durationMs: 12, truncated: false, closedByPeer: true };
    },
  };
}

const ALLOWED_RECORD = {
  id: "host-377c554a",
  hostname: "BHE-VTA-F1A-BGP-01",
  displayName: "BHE-VTA-F1A-BGP-01",
  sshHost: "45.163.144.1",
  sshPort: 2222,
  sshUsername: "operator",
  contextCommand: null,
  encryptedPayload: new Uint8Array([1, 2, 3]),
};

const passthroughLock = async <T>(task: () => Promise<T>): Promise<T> => task();

test("collects the interface brief with exactly the allow-listed commands", async () => {
  const captured: CapturedRequest[] = [];
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: ["bhe-vta-f1a-bgp-01"],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, captured),
    runLock: passthroughLock,
  });
  assert.equal(result.status, "OK");
  assert.equal(result.error, null);
  assert.equal(result.interfaceCount, 10);
  assert.equal(result.adminDownCount, 1);
  assert.equal(result.protocolDownCount, 3);
  assert.equal(result.target?.host, "45.163.144.1");
  assert.equal(result.target?.port, 2222);
  assert.deepEqual(captured[0]?.commands, ["screen-length 0 temporary", "display interface brief"]);
  assert.equal(captured[0]?.password, "s3cr3t-value");
  assert.ok(interfaceBriefMetrics().ok >= 1);
});

test("never renders the SSH password or username in the tool payload", async () => {
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    runLock: passthroughLock,
  });
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("s3cr3t-value"));
  assert.ok(!serialized.includes("operator"));
  assert.equal(result.target?.usernameConfigured, true);
});

test("includeRaw returns cleaned output and honours rawMaxChars", async () => {
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    includeRaw: true,
    rawMaxChars: 40,
    runLock: passthroughLock,
  });
  assert.ok(result.raw && result.raw.length === 40);
  assert.equal(result.rawTruncated, true);
});

test("refuses a host that is not allow-listed without opening a session", async () => {
  const captured: CapturedRequest[] = [];
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: ["some-other-device"],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, captured),
    runLock: passthroughLock,
  });
  assert.equal(result.status, "ERROR");
  assert.equal(result.error?.code, "HOST_NOT_ALLOWED");
  assert.equal(captured.length, 0);
});

test("empty allow-list denies every host", async () => {
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    runLock: passthroughLock,
  });
  assert.equal(result.error?.code, "HOST_NOT_ALLOWED");
});

test("unknown host returns HOST_NOT_FOUND", async () => {
  const result = await collectInterfaceBrief({
    hostId: "host-missing",
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => null,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    runLock: passthroughLock,
  });
  assert.equal(result.error?.code, "HOST_NOT_FOUND");
});

test("invalid hostId payloads are rejected before any lookup", async () => {
  let lookups = 0;
  const result = await collectInterfaceBrief({
    hostId: "host-1; display version",
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => { lookups += 1; return ALLOWED_RECORD; },
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    runLock: passthroughLock,
  });
  assert.equal(result.error?.code, "INVALID_INPUT");
  assert.equal(lookups, 0);
});

test("a missing credential is reported without attempting SSH", async () => {
  const captured: CapturedRequest[] = [];
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ({ ...ALLOWED_RECORD, encryptedPayload: null }),
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, captured),
    runLock: passthroughLock,
  });
  assert.equal(result.error?.code, "SSH_CREDENTIAL_MISSING");
  assert.equal(captured.length, 0);
});

test("timeout from the transport becomes SSH_TIMEOUT", async () => {
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: { run: async () => { throw new Error("SSH command timeout after 25000 ms"); } },
    runLock: passthroughLock,
  });
  assert.equal(result.status, "ERROR");
  assert.equal(result.error?.code, "SSH_TIMEOUT");
  assert.ok(interfaceBriefMetrics().timeouts >= 1);
});

test("incomplete SSH output is an error, not an empty success", async () => {
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport("<BHE-VTA-F1A-BGP-01>\n", []),
    runLock: passthroughLock,
  });
  assert.equal(result.status, "ERROR");
  assert.equal(result.error?.code, "INCOMPLETE_OUTPUT");
  assert.equal(result.interfaceCount, 0);
});

test("concurrent collection is rejected while a session is in flight", async () => {
  const busy = async <T>(_task: () => Promise<T>): Promise<T> => {
    throw Object.assign(new Error("Another SSH interface brief collection is in progress"), { code: "BUSY" });
  };
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ALLOWED_RECORD,
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, []),
    runLock: busy,
  });
  assert.equal(result.error?.code, "BUSY");
});

test("only the preparation and the single read command are ever executed", async () => {
  const captured: CapturedRequest[] = [];
  const result = await collectInterfaceBrief({
    hostId: ALLOWED_RECORD.id,
    allowlist: [ALLOWED_RECORD.hostname],
    lookupHost: async () => ({ ...ALLOWED_RECORD, contextCommand: "system-view" }),
    decryptPassword: () => "s3cr3t-value",
    transport: fakeTransport(FIXTURE_RAW, captured),
    runLock: passthroughLock,
  });
  assert.deepEqual(captured[0]?.commands, ["screen-length 0 temporary", "display interface brief"]);
  assert.ok(result.warnings.includes("HOST_CONTEXT_COMMAND_NOT_APPLIED"));
});
