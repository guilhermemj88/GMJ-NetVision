import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.MCP_SKIP_LISTEN = "1";

const {
  bgpListQuery,
  flattenBgpDashboardPeers,
  compactBgpPeer,
  compactBgpHistory,
  createNetVisionMcpServer,
  SSH_READ_HOST_OPERATIONS,
  SSH_READ_HOST_TIMEOUT_MS,
  resolveUpstreamTimeoutMs,
  buildSshReadHostPayload,
} = await import("./server.js");

test("list_bgp_peers default scope is MONITORED", () => {
  assert.equal(bgpListQuery("MONITORED"), "scope=monitored");
});

test("scope ALL maps to scope=all", () => {
  assert.equal(bgpListQuery("ALL"), "scope=all");
});

test("deviceId filter is forwarded", () => {
  assert.equal(
    bgpListQuery("MONITORED", undefined, undefined, "ne8000-1"),
    "scope=monitored&deviceId=ne8000-1",
  );
});

test("state UP/DOWN filters are forwarded", () => {
  assert.equal(bgpListQuery("ALL", "UP"), "scope=all&state=up");
  assert.equal(bgpListQuery("ALL", "DOWN"), "scope=all&state=down");
});

test("family filter is forwarded and ALL is omitted", () => {
  assert.equal(bgpListQuery("ALL", undefined, undefined, undefined, "IPV6"), "scope=all&family=IPV6");
  assert.equal(bgpListQuery("ALL", undefined, undefined, undefined, "ALL"), "scope=all");
});

test("flattenBgpDashboardPeers extracts peers from grouped devices", () => {
  const body = {
    summary: { peers: 2 },
    devices: [
      { id: "a", peers: [{ id: "p1" }, { id: "p2" }] },
      { id: "b", peers: [{ id: "p3" }] },
    ],
  };
  assert.deepEqual(flattenBgpDashboardPeers(body).map((p) => p.id), ["p1", "p2", "p3"]);
  assert.deepEqual(flattenBgpDashboardPeers(null), []);
});

test("compactBgpPeer flattens the interface and never leaks credentials", () => {
  const peer = {
    id: "p1",
    deviceId: "d1",
    deviceHostname: "NE8000-1",
    deviceDisplayName: "NE-8K POP CENTRO",
    peerAddress: "200.150.1.193",
    displayName: "TRANSITO XYZ",
    remoteAs: "12345",
    state: "ESTABLISHED",
    stateCode: 6,
    established: true,
    receivedPrefixes: 1099912,
    establishedSince: "2026-09-01T00:00:00.000Z",
    lastPollingAt: "2026-09-19T11:00:00.000Z",
    interface: { id: "if-1", name: "100GE1/0/3", alias: "TRANSITO XYZ", description: null, rxBps: 4800000000, txBps: 2100000000 },
  };
  const compact = compactBgpPeer(peer);
  assert.equal(compact.interfaceId, "if-1");
  assert.equal(compact.interfaceName, "100GE1/0/3");
  assert.equal(compact.rxBps, 4800000000);
  assert.equal(compact.remoteAs, "12345");
  const serialized = JSON.stringify(compact);
  assert.doesNotMatch(serialized, /password|community|token|secret/i);
});

test("compactBgpPeer serializes to JSON without BigInt", () => {
  const compact = compactBgpPeer({
    receivedPrefixes: 1099912,
    remoteAs: "12345",
  });
  assert.doesNotThrow(() => JSON.stringify(compact));
});

test("compactBgpPeer carries the IPv6 family, local AS and admin state without aliases", () => {
  const compact = compactBgpPeer({
    id: "p2",
    peerAddress: "2001:db8::10",
    displayName: "CLIENTE IPV6",
    addressFamily: "IPV6",
    localAs: "268568",
    remoteAs: "265424",
    adminState: "IGNORED",
    state: "IDLE",
  });
  assert.equal(compact.addressFamily, "IPV6");
  assert.equal(compact.localAs, "268568");
  assert.equal(compact.remoteAs, "265424");
  assert.equal(compact.peerAddress, "2001:db8::10");
  assert.deepEqual(Object.keys(compact).filter((key) => key.startsWith("api_")), []);
});

test("compactBgpHistory maps samples and events compactly", () => {
  const history = compactBgpHistory({
    peerId: "p1",
    samples: [
      { timestamp: "t1", state: "ESTABLISHED", established: true, receivedPrefixes: 100 },
      { timestamp: "t2", state: "ACTIVE", established: false, receivedPrefixes: null },
    ],
    events: [
      { previousState: "ESTABLISHED", currentState: "ACTIVE", occurredAt: "t2", previousStateCode: 6, currentStateCode: 3 },
    ],
  });
  assert.deepEqual(history.samples, [
    { timestamp: "t1", state: "ESTABLISHED", established: true, receivedPrefixes: 100 },
    { timestamp: "t2", state: "ACTIVE", established: false, receivedPrefixes: null },
  ]);
  assert.deepEqual(history.events, [
    { previousState: "ESTABLISHED", currentState: "ACTIVE", occurredAt: "t2" },
  ]);
});

test("BGP MCP tools are registered without api_ aliases", () => {
  const server = createNetVisionMcpServer();
  const registered = server as unknown as { _registeredTools: Record<string, unknown> };
  const names = Object.keys(registered._registeredTools);
  for (const name of ["list_bgp_peers", "get_bgp_peer", "get_bgp_peer_history", "discover_bgp", "set_bgp_monitoring"]) {
    assert.ok(names.includes(name), `missing tool ${name}`);
  }
  for (const alias of ["api_list_bgp_peers", "api_get_bgp_peer", "api_get_bgp_peer_history", "api_discover_bgp", "api_set_bgp_monitoring"]) {
    assert.ok(!names.includes(alias), `found legacy alias ${alias}`);
  }
  for (const existing of ["list_hosts", "get_host", "list_interfaces", "get_interface", "get_interface_metrics", "test_host_snmp", "discover_interfaces", "poll_host"]) {
    assert.ok(names.includes(existing), `existing tool removed: ${existing}`);
  }
});

test("no destructive BGP administrative tool is exposed through MCP", () => {
  const server = createNetVisionMcpServer();
  const registered = server as unknown as { _registeredTools: Record<string, unknown> };
  const names = Object.keys(registered._registeredTools);
  for (const name of names) {
    assert.doesNotMatch(name, /disable|enable|admin_state|ignore|shutdown/i, `unexpected tool ${name}`);
  }
});

test("ssh_read_host is exposed as a single read-only tool (no free-text command, no admin tool)", () => {
  const server = createNetVisionMcpServer();
  const registered = server as unknown as { _registeredTools: Record<string, unknown> };
  const names = Object.keys(registered._registeredTools);
  assert.ok(names.includes("ssh_read_host"), "missing tool ssh_read_host");
  for (const forbidden of names) {
    assert.doesNotMatch(forbidden, /ssh_exec|ssh_command|run_command|exec_command|raw_command|shell|disconnect|reset_session/i, `unexpected tool ${forbidden}`);
  }
  for (const operation of [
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
  ]) {
    assert.ok((SSH_READ_HOST_OPERATIONS as readonly string[]).includes(operation), `missing ssh operation ${operation}`);
  }
});

test("buildSshReadHostPayload forwards only typed allow-listed params (never free text)", () => {
  assert.deepEqual(buildSshReadHostPayload("VERSION", {}), { operation: "VERSION" });
  assert.deepEqual(buildSshReadHostPayload("PING", { target: "8.8.8.8", count: 3, interfaceName: undefined }), {
    operation: "PING",
    params: { target: "8.8.8.8", count: 3 },
  });
  assert.deepEqual(buildSshReadHostPayload("TRACEROUTE", { target: "2001:db8::1", maxHops: 10 }), {
    operation: "TRACEROUTE",
    params: { target: "2001:db8::1", maxHops: 10 },
  });
  assert.deepEqual(buildSshReadHostPayload("PING", { target: "10.200.200.230", count: 3, source: "10.200.200.229", routingInstance: "mgmt_junos" }), {
    operation: "PING",
    params: { target: "10.200.200.230", count: 3, source: "10.200.200.229", routingInstance: "mgmt_junos" },
  });
  const smuggled = buildSshReadHostPayload("VERSION", { command: "reboot", raw: "system-view", target: undefined } as never);
  assert.deepEqual(smuggled, { operation: "VERSION" });
  assert.doesNotMatch(JSON.stringify(smuggled), /reboot|system-view/);
});

test("patch-resolve-circuit.cjs adiciona resolve_circuit ao bundle de producao sem tocar nas tools existentes", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.resolve(here, "../scripts/patch-resolve-circuit.cjs");
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-patch-circuit-"));
  try {
    const input = path.join(dir, "server.js");
    const output = path.join(dir, "server.patched.js");
    const bundle = [
      'import { z } from "zod";',
      "export function createNetVisionMcpServer() {",
      "    const server = { registerTool() {} };",
      "    function apiRequest() {}",
      "    function textResult() {}",
      '    server.registerTool("existing_tool", {});',
      "    return server;",
      "}",
      "",
    ].join("\n");
    writeFileSync(input, bundle, "utf8");

    const first = execFileSync(process.execPath, [script, input, output], { encoding: "utf8" });
    assert.match(first, /patched/);
    const patched = readFileSync(output, "utf8");
    assert.ok(patched.includes('server.registerTool("resolve_circuit"'));
    assert.ok(patched.includes('server.registerTool("existing_tool", {});'), "existing tools must be preserved");
    assert.ok(patched.includes('apiRequest("POST", "/api/circuits/resolve", payload, 35_000)'));
    assert.ok(patched.includes("}).strict().refine("), "schema do patch deve ser estrito e exigir query ou peerAddress");
    assert.ok(patched.includes('family: z.enum(["IPV4", "IPV6"]).optional()'), "v2: filtro de familia");
    assert.ok(patched.includes("cacheSeconds: z.number().int().min(0).max(3600).optional()"), "v2: TTL de cache SNMP limitado");
    assert.ok(patched.includes("...(cacheSeconds !== undefined ? { cacheSeconds } : {})"), "cacheSeconds=0 deve ser encaminhado");
    assert.ok(patched.includes("MULTIPLE_CIRCUITS"), "descricao v2 explicita os status");
    assert.ok(patched.includes("contracted bandwidth is UNKNOWN"), "capacidade contratada nunca inferida");
    assert.equal((patched.match(/return server;/g) ?? []).length, 1);
    assert.ok(patched.indexOf('registerTool("resolve_circuit"') < patched.indexOf("    return server;"));
    // Nunca chama SSH: nenhuma referencia a /ssh/read ou a SSH_READ_HOST_* no patch novo.
    assert.ok(!patched.includes("/ssh/read"));
    assert.ok(!patched.includes("SSH_READ_HOST"));

    const second = execFileSync(process.execPath, [script, output, output], { encoding: "utf8" });
    assert.match(second, /ja_patchado/);
    assert.equal(readFileSync(output, "utf8"), patched);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ssh_read_host uses an explicit upstream timeout above the 30 s default", () => {
  assert.equal(SSH_READ_HOST_TIMEOUT_MS, 90_000);
  assert.ok(SSH_READ_HOST_TIMEOUT_MS > 45_000, "must exceed the API per-command PING/TRACEROUTE timeout");
  assert.equal(resolveUpstreamTimeoutMs(undefined), 30_000);
  assert.equal(resolveUpstreamTimeoutMs(SSH_READ_HOST_TIMEOUT_MS), SSH_READ_HOST_TIMEOUT_MS);
});

test("patch-ssh-readonly.cjs injeta ssh_read_host em bundle de producao sem tocar nas tools existentes", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.resolve(here, "../scripts/patch-ssh-readonly.cjs");
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-patch-"));
  try {
    const input = path.join(dir, "server.js");
    const output = path.join(dir, "server.patched.js");
    const bundle = [
      'import { z } from "zod";',
      "export function createNetVisionMcpServer() {",
      "    const server = { registerTool() {} };",
      "    function apiRequest() {}",
      "    function textResult() {}",
      '    server.registerTool("existing_tool", {});',
      "    return server;",
      "}",
      "",
    ].join("\n");
    writeFileSync(input, bundle, "utf8");

    const first = execFileSync(process.execPath, [script, input, output], { encoding: "utf8" });
    assert.match(first, /patched/);
    const patched = readFileSync(output, "utf8");
    assert.ok(patched.includes('server.registerTool("ssh_read_host"'));
    assert.ok(patched.includes("function buildSshReadHostPayload(operation, params = {})"));
    assert.ok(patched.includes('server.registerTool("existing_tool", {});'), "existing tools must be preserved");
    assert.ok(patched.includes('apiRequest("POST", `/api/hosts/${encodeURIComponent(hostId)}/ssh/read`, payload, SSH_READ_HOST_TIMEOUT_MS)'));
    assert.ok(patched.includes("}).strict(),"), "schema do patch deve ser estrito (rejeita campo extra command)");
    assert.equal((patched.match(/return server;/g) ?? []).length, 1);
    assert.ok(patched.indexOf('registerTool("ssh_read_host"') < patched.indexOf("    return server;"));

    const second = execFileSync(process.execPath, [script, output, output], { encoding: "utf8" });
    assert.match(second, /ja_patchado/);
    assert.equal(readFileSync(output, "utf8"), patched, "patch must be idempotent");

    const incompatible = path.join(dir, "incompatible.js");
    writeFileSync(incompatible, 'import { z } from "zod";\nexport const x = 1;\n', "utf8");
    assert.throws(() => execFileSync(process.execPath, [script, incompatible, incompatible], { stdio: "pipe" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
