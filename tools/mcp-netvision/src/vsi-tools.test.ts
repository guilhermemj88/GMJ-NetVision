import test from "node:test";
import assert from "node:assert/strict";
import { VSI_TOOL_DEFINITIONS, registerVsiMcpTools } from "./vsi-tools.js";

const UUID = "11111111-1111-4111-8111-111111111111";

function harness() {
  type Config = { annotations: Record<string, boolean>; description: string };
  type Handler = (a: unknown) => Promise<{ content: Array<{ type: string; text: string }> }>;
  const registered = new Map<string, { config: Config; handler: Handler }>();
  const server = { registerTool: (name: string, config: Config, handler: Handler) => void registered.set(name, { config, handler }) };
  const calls: Array<{ tool: string; args: unknown }> = [];
  const names = registerVsiMcpTools(server, async (tool, args) => (calls.push({ tool, args }), JSON.stringify({ ok: true })));
  return { registered, calls, names };
}

test("registra exatamente as 8 ferramentas de diagnostico VSI", () => {
  const { names } = harness();
  assert.deepEqual(names, ["list_vsi", "get_vsi_details", "get_vsi_ac_bindings", "get_vsi_pseudowires", "get_vsi_mac_table", "get_vsi_vlan_encapsulation", "diagnose_vsi", "compare_vsi_endpoints"]);
});

test("nao existe ferramenta para criar aprovacao nem para executar comando livre", () => {
  const { names } = harness();
  assert.equal(names.some((n) => /approv|exec|command|run|ssh|cli/i.test(n)), false);
});

test("nenhum schema aceita campo de comando/texto livre", () => {
  for (const tool of VSI_TOOL_DEFINITIONS) {
    const keys = Object.keys(tool.inputSchema.shape);
    assert.equal(keys.some((k) => /^(command|commands|cmd|raw|script|shell|args|expression)$/i.test(k)), false, tool.name);
    assert.throws(() => tool.inputSchema.parse({ hostId: "h", vsiName: "X", a: undefined, command: "reboot" }), tool.name);
  }
});

test("nome de VSI com metacaractere e rejeitado no schema", () => {
  const diagnose = VSI_TOOL_DEFINITIONS.find((t) => t.name === "diagnose_vsi")!;
  for (const vsiName of ["X; reboot", "X | include a", "X\nundo", "a b", ""]) {
    assert.equal(diagnose.inputSchema.safeParse({ hostId: "h", vsiName, approvalId: UUID }).success, false, JSON.stringify(vsiName));
  }
  assert.equal(diagnose.inputSchema.safeParse({ hostId: "h", vsiName: "L2-PPPOE-3901", approvalId: UUID }).success, true);
});

test("ferramentas ao vivo exigem approvalId UUID; list_vsi nao", () => {
  const byName = Object.fromEntries(VSI_TOOL_DEFINITIONS.map((t) => [t.name, t]));
  assert.equal(byName.diagnose_vsi!.inputSchema.safeParse({ hostId: "h", vsiName: "X" }).success, false);
  assert.equal(byName.get_vsi_mac_table!.inputSchema.safeParse({ hostId: "h", vsiName: "X", approvalId: "nao-uuid" }).success, false);
  assert.equal(byName.list_vsi!.inputSchema.safeParse({ hostId: "h" }).success, true);
});

test("compare exige as duas pontas com aprovacao propria", () => {
  const compare = VSI_TOOL_DEFINITIONS.find((t) => t.name === "compare_vsi_endpoints")!;
  const a = { hostId: "a", vsiName: "X", approvalId: UUID };
  assert.equal(compare.inputSchema.safeParse({ a, b: { hostId: "b", vsiName: "X", approvalId: UUID } }).success, true);
  assert.equal(compare.inputSchema.safeParse({ a, b: { hostId: "b", vsiName: "X" } }).success, false);
});

test("handler repassa para /api/vsi-mcp/tools/:tool com os argumentos validados", async () => {
  const { registered, calls } = harness();
  const out = await registered.get("get_vsi_details")!.handler({ hostId: "h", vsiName: "X", source: "PERSISTED" });
  assert.deepEqual(calls, [{ tool: "get_vsi_details", args: { hostId: "h", vsiName: "X", source: "PERSISTED" } }]);
  assert.equal(out.content[0].type, "text");
});

test("anotacoes: persistida = somente leitura; ao vivo = nao idempotente (consome aprovacao)", () => {
  const { registered } = harness();
  assert.equal(registered.get("list_vsi")!.config.annotations.readOnlyHint, true);
  assert.equal(registered.get("diagnose_vsi")!.config.annotations.readOnlyHint, false);
  assert.equal(registered.get("diagnose_vsi")!.config.annotations.destructiveHint, false);
  assert.equal(registered.get("diagnose_vsi")!.config.annotations.idempotentHint, false);
});

test("descricoes declaram somente consulta", () => {
  for (const tool of VSI_TOOL_DEFINITIONS) assert.match(tool.description, /Somente consulta/, tool.name);
});
