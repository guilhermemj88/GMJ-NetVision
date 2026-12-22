import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.MCP_SKIP_LISTEN = "1";
delete process.env.NETVISION_MCP_USERNAME;
delete process.env.NETVISION_MCP_PASSWORD;
delete process.env.NETVISION_MCP_EMAIL;

const requests: Array<{ method?: string; url?: string; body: string }> = [];
const api = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    requests.push({ method: req.method, url: req.url, body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
const address = api.address();
if (!address || typeof address === "string") throw new Error("sem porta de teste");
process.env.NETVISION_API_URL = `http://127.0.0.1:${address.port}`;
process.env.NETVISION_API_HEALTH_URL = `http://127.0.0.1:${address.port}/health`;
after(() => {
  api.close();
});

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createNetVisionMcpServer, SSH_READ_HOST_INPUT_SCHEMA } = await import("./server.js");

async function connectedClient() {
  const server = createNetVisionMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "strict-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
}

test("SSH_READ_HOST_INPUT_SCHEMA e estrito: campo extra `command` (ou `params`) e rejeitado", () => {
  const withCommand = SSH_READ_HOST_INPUT_SCHEMA.safeParse({ hostId: "h1", operation: "VERSION", command: "display version" });
  assert.equal(withCommand.success, false);
  assert.match(JSON.stringify(withCommand.error?.issues ?? []), /Unrecognized key|command/i);
  const withParams = SSH_READ_HOST_INPUT_SCHEMA.safeParse({ hostId: "h1", operation: "VERSION", params: { target: "1.1.1.1" } });
  assert.equal(withParams.success, false);
  assert.equal(SSH_READ_HOST_INPUT_SCHEMA.safeParse({ hostId: "h1", operation: "VERSION" }).success, true);
  assert.equal(
    SSH_READ_HOST_INPUT_SCHEMA.safeParse({ hostId: "h1", operation: "PING", target: "10.0.0.1", count: 1 }).success,
    true,
  );
});

test("MCP real: ssh_read_host com campo `command` extra e rejeitado ANTES de qualquer chamada a API/SSH", async () => {
  const before = requests.length;
  const { client, server } = await connectedClient();
  try {
    const result = await client.callTool({
      name: "ssh_read_host",
      arguments: { hostId: "host-1", operation: "VERSION", command: "system-view" },
    });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /command|Unrecognized|Validation|Invalid/i);
    assert.equal(requests.length, before, "nenhuma requisicao HTTP pode ter sido feita");
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP real: chamada valida encaminha somente { operation } e nunca o texto livre", async () => {
  const before = requests.length;
  const { client, server } = await connectedClient();
  try {
    const result = await client.callTool({ name: "ssh_read_host", arguments: { hostId: "host-1", operation: "VERSION" } });
    assert.notEqual(result.isError, true);
    const newRequests = requests.slice(before);
    assert.equal(newRequests.length, 1);
    assert.equal(newRequests[0]!.method, "POST");
    assert.equal(newRequests[0]!.url, "/api/hosts/host-1/ssh/read");
    assert.deepEqual(JSON.parse(newRequests[0]!.body), { operation: "VERSION" });
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP real: resolve_circuit encaminha somente { query | peerAddress, deviceId, family, cacheSeconds } e rejeita campo extra", async () => {
  const before = requests.length;
  const { client, server } = await connectedClient();
  try {
    const empty = await client.callTool({ name: "resolve_circuit", arguments: {} });
    assert.equal(empty.isError, true);
    const withExtra = await client.callTool({
      name: "resolve_circuit",
      arguments: { query: "circuito da ITOP", command: "show bgp neighbor" },
    });
    assert.equal(withExtra.isError, true);
    const badFamily = await client.callTool({
      name: "resolve_circuit",
      arguments: { query: "circuito da ITOP", family: "IPX" },
    });
    assert.equal(badFamily.isError, true);
    const badCache = await client.callTool({
      name: "resolve_circuit",
      arguments: { query: "circuito da ITOP", cacheSeconds: 99999 },
    });
    assert.equal(badCache.isError, true);
    assert.equal(requests.length, before, "nenhuma requisicao HTTP para argumento invalido");
    const ok = await client.callTool({ name: "resolve_circuit", arguments: { query: "circuito da ITOP" } });
    assert.notEqual(ok.isError, true);
    const typed = await client.callTool({
      name: "resolve_circuit",
      arguments: { peerAddress: "10.200.200.230", deviceId: "mx204", family: "IPV6", cacheSeconds: 0 },
    });
    assert.notEqual(typed.isError, true);
    const sent = requests.slice(before);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.method, "POST");
    assert.equal(sent[0]!.url, "/api/circuits/resolve");
    assert.deepEqual(JSON.parse(sent[0]!.body), { query: "circuito da ITOP" });
    assert.deepEqual(JSON.parse(sent[1]!.body), {
      peerAddress: "10.200.200.230",
      deviceId: "mx204",
      family: "IPV6",
      cacheSeconds: 0,
    });
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP real: tools/list expoe as 66 ferramentas consolidadas com ssh_read_host estrito e resolve_circuit", async () => {
  const { client, server } = await connectedClient();
  try {
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 66);
    const names = listed.tools.map((tool) => tool.name);
    assert.ok(names.includes("ssh_read_host"));
    assert.ok(names.includes("resolve_circuit"));
    assert.ok(names.includes("get_pppoe_online"));
    assert.ok(names.includes("get_interface_brief_ssh"));
    assert.ok(names.includes("diagnose_vsi"));
    assert.ok(names.includes("list_vsi"));
    assert.ok(names.includes("list_active_alarms"));
    assert.ok(names.includes("get_map"));
    assert.ok(names.includes("get_bgp_summary"));
    const sshTool = listed.tools.find((tool) => tool.name === "ssh_read_host");
    assert.equal((sshTool?.inputSchema as { additionalProperties?: boolean }).additionalProperties, false);
    const sshProperties = Object.keys((sshTool?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
    assert.ok(!sshProperties.includes("command"));
  } finally {
    await client.close();
    await server.close();
  }
});
