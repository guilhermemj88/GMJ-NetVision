import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, DEDICATED_PORT, MAIN_MCP_PORT, RESERVED_PORTS, loadDedicatedConfig, type CredentialReader, type DedicatedConfig } from "./vsi-dedicated-config.js";
import { activationMode, startListening } from "./vsi-dedicated-listen.js";

// Tudo SINTETICO. Porta definitiva do dedicado = 3343; 3335 = MCP principal.
const PASSWORD = "Sint3tica-Senha-Porta-0001-ABCDEFGH";
const TOKEN = "Sint3tico-Token-Porta-0002-ABCDEFGHIJKLMN";
const files: Record<string, string> = { "/cred/api-password": PASSWORD, "/cred/client-token": TOKEN };
const reader: CredentialReader = {
  read(raw) {
    const f = raw.replace(/\\/g, "/");
    if (!(f in files)) throw new Error("ENOENT");
    return { text: files[f]! + "\n", mode: 0o440, isFile: true, isSymlink: false, size: files[f]!.length };
  },
};
const env = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({ CREDENTIALS_DIRECTORY: "/cred", NETVISION_MCP_VSI_USERNAME: "svc-mcp-vsi", MCP_VSI_ALLOWED_HOST_IDS: "host-pilot", ...over });
const code = (e: NodeJS.ProcessEnv): string => { try { loadDedicatedConfig(e, reader, "linux"); return "NO_ERROR"; } catch (x) { return x instanceof ConfigError ? x.code : `OTHER:${String(x)}`; } };
const cfgWith = (port: number): DedicatedConfig => ({ ...loadDedicatedConfig(env({ MCP_VSI_PORT: String(port) }), reader, "linux") });
const freePort = (): Promise<number> => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => res(p)); }); });
const listening = (s: Server): boolean => s.listening;

/* ------------------------------------------------------------------ configuracao: porta definitiva ------------------------------------------------------------------ */
test("porta definitiva 3343: default, reservadas (3333/3334/3335) e trava em producao", () => {
  assert.equal(DEDICATED_PORT, 3343);
  assert.equal(MAIN_MCP_PORT, 3335);
  assert.deepEqual([...RESERVED_PORTS].sort(), [3333, 3334, 3335]);
  assert.equal(loadDedicatedConfig(env(), reader, "linux").port, 3343);
  for (const p of ["3333", "3334", "3335"]) assert.equal(code(env({ MCP_VSI_PORT: p })), "PORT_RESERVED", p);
  // producao: SOMENTE 3343 (qualquer outra porta, mesmo livre, e recusada)
  assert.equal(code(env({ NODE_ENV: "production", MCP_VSI_PORT: "3344" })), "PORT_RESERVED");
  assert.equal(code(env({ NODE_ENV: "production", MCP_VSI_PORT: "3343" })), "NO_ERROR");
  assert.equal(code(env({ NODE_ENV: "production" })), "NO_ERROR"); // default 3343
  assert.equal(loadDedicatedConfig(env({ NODE_ENV: "production" }), reader, "linux").production, true);
  // fora de producao (dev/testes) qualquer porta livre nao reservada
  assert.equal(code(env({ MCP_VSI_PORT: "3344" })), "NO_ERROR");
  assert.equal(loadDedicatedConfig(env(), reader, "linux").production, false);
});

/* ------------------------------------------------------------------ modo de escuta ------------------------------------------------------------------ */
test("modo de escuta: sem LISTEN_* so em dev; em producao so por socket; LISTEN_* inconsistente => recusa (nunca cai para TCP)", () => {
  const dev = { production: false }, prod = { production: true };
  assert.equal(activationMode({}, dev, 100), "tcp");
  assert.equal(activationMode({ LISTEN_FDS: "1", LISTEN_PID: "100" }, dev, 100), "socket-activation");
  assert.equal(activationMode({ LISTEN_FDS: "1", LISTEN_PID: "100" }, prod, 100), "socket-activation");
  const bad = (e: NodeJS.ProcessEnv, c: { production: boolean }) => { try { activationMode(e, c, 100); return "NO_ERROR"; } catch (x) { return (x as ConfigError).code; } };
  assert.equal(bad({}, prod), "LISTEN_INVALID"); // producao sem socket: nao ha bind TCP proprio
  assert.equal(bad({ LISTEN_FDS: "2", LISTEN_PID: "100" }, dev), "LISTEN_INVALID"); // 2 descritores
  assert.equal(bad({ LISTEN_FDS: "0", LISTEN_PID: "100" }, dev), "LISTEN_INVALID");
  assert.equal(bad({ LISTEN_FDS: "1", LISTEN_PID: "999" }, dev), "LISTEN_INVALID"); // PID de outro processo
  assert.equal(bad({ LISTEN_FDS: "1" }, dev), "LISTEN_INVALID");
  assert.equal(bad({ LISTEN_PID: "100" }, dev), "LISTEN_INVALID");
});

/* ------------------------------------------------------------------ bind TCP (dev): porta ocupada => falha fechada, sem alternativa ------------------------------------------------------------------ */
test("bind TCP: porta livre sobe em loopback; porta OCUPADA => PORT_IN_USE e NENHUMA porta alternativa", async () => {
  const port = await freePort();
  const s1 = createServer();
  const ok = await startListening(s1, cfgWith(port), {}, { pid: 1 });
  assert.deepEqual([ok.mode, ok.address, ok.port], ["tcp", "127.0.0.1", port]);
  // outra instancia na MESMA porta: recusa e nao escuta em lugar nenhum
  const s2 = createServer();
  await assert.rejects(() => startListening(s2, cfgWith(port), {}, { pid: 1 }), (e: ConfigError) => e.code === "PORT_IN_USE");
  assert.equal(listening(s2), false, "nao ha escuta alternativa");
  assert.equal(s2.address(), null);
  // um ocupante QUALQUER (nao-http) tambem provoca a recusa
  const squatter = await new Promise<net.Server>((r) => { const x = net.createServer().listen(0, "127.0.0.1", () => r(x)); });
  const sq = (squatter.address() as AddressInfo).port;
  const s3 = createServer();
  await assert.rejects(() => startListening(s3, cfgWith(sq), {}, { pid: 1 }), (e: ConfigError) => e.code === "PORT_IN_USE");
  assert.equal(listening(s3), false);
  s1.close(); squatter.close();
});

/* ------------------------------------------------------------------ ativacao por socket: porta real x configurada ------------------------------------------------------------------ */
const fakeFd = (host: string, port: number) => (s: Server) => void s.listen(port, host); // simula o fd entregue pelo systemd

test("socket do systemd: a porta REAL do socket tem de ser a configurada no servico; divergencia => PORT_MISMATCH", async () => {
  const p = await freePort();
  const envAct = { LISTEN_FDS: "1", LISTEN_PID: "7" };
  const ok = createServer();
  const r = await startListening(ok, cfgWith(p), envAct, { pid: 7, listenFd: fakeFd("127.0.0.1", p) });
  assert.deepEqual([r.mode, r.port], ["socket-activation", p]);
  ok.close();
  // socket em P, servico configurado para outra porta (ex.: 3344 no servico x 3343 no socket)
  const q = await freePort();
  const bad = createServer();
  await assert.rejects(() => startListening(bad, cfgWith(q), envAct, { pid: 7, listenFd: fakeFd("127.0.0.1", p) }), (e: ConfigError) => e.code === "PORT_MISMATCH");
  assert.equal(listening(bad), false, "o servidor e fechado ao detectar a divergencia");
  // socket nao-loopback (ex.: ListenStream=0.0.0.0:...) => recusa
  const wide = createServer();
  await assert.rejects(() => startListening(wide, cfgWith(p), envAct, { pid: 7, listenFd: fakeFd("0.0.0.0", p) }), (e: ConfigError) => e.code === "HOST_NOT_LOOPBACK");
  assert.equal(listening(wide), false);
});

/* ------------------------------------------------------------------ unidades do repositorio: uma unica fonte coerente ------------------------------------------------------------------ */
test("units do repositorio: ListenStream unico em 127.0.0.1:3343 = MCP_VSI_PORT do servico; 3335 so em comentarios", () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/mcp-vsi");
  const svc = readFileSync(path.join(dir, "netvision-mcp-vsi.service"), "utf8");
  const sock = readFileSync(path.join(dir, "netvision-mcp-vsi.socket"), "utf8");
  const live = (t: string) => t.split("\n").filter((l) => !l.trim().startsWith("#"));
  const listens = live(sock).filter((l) => /^\s*ListenStream\s*=/.test(l)).map((l) => l.split("=")[1]!.trim());
  assert.deepEqual(listens, ["127.0.0.1:3343"]);
  const envPort = live(svc).filter((l) => /^Environment=MCP_VSI_PORT=/.test(l)).map((l) => l.split("=")[2]);
  assert.deepEqual(envPort, ["3343"]);
  assert.ok(live(svc).concat(live(sock)).every((l) => !/\b3335\b/.test(l)), "3335 nao aparece em nenhuma linha efetiva");
  assert.ok(live(svc).some((l) => /^Environment=NODE_ENV=production/.test(l)), "producao ativa a trava de porta e o modo socket");
  assert.ok(live(svc).some((l) => /^Requires=netvision-mcp-vsi\.socket/.test(l)));
});
