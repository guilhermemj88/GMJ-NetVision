import { readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";

/**
 * VERIFICACAO, NA SUBIDA, de que o sandbox pedido ao systemd esta REALMENTE efetivo neste host (nao se presume que
 * `IPAddressDeny=any`/`IPAddressAllow=localhost`, `MemoryMax`, `TasksMax` e `CPUQuota` funcionam: passar em laboratorio nao prova nada
 * sobre o kernel/systemd de producao). Qualquer resultado diferente de EFFECTIVE recusa a subida (exit 78) quando
 * `MCP_VSI_SANDBOX_CHECK=required` (padrao da unit).
 */
export type SandboxState = "EFFECTIVE" | "NOT_EFFECTIVE" | "NOT_TESTABLE";
export interface SandboxResult { state: SandboxState; detail: string }

export interface NetworkProbeDeps {
  interfaces?: () => ReturnType<typeof os.networkInterfaces>;
  /** Tenta conectar; devolve o codigo (`EPERM`, `ECONNREFUSED`...) ou `CONNECTED`/`TIMEOUT`. */
  connect?: (host: string, port: number) => Promise<string>;
  /** Abre um listener em `host` (porta efemera). */
  listen?: (host: string) => Promise<{ port: number; close(): void }>;
}

const realConnect = (host: string, port: number): Promise<string> =>
  new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 1500 });
    s.on("connect", () => { s.destroy(); resolve("CONNECTED"); });
    s.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "ERROR"));
    s.on("timeout", () => { s.destroy(); resolve("TIMEOUT"); });
  });

const realListen = (host: string): Promise<{ port: number; close(): void }> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer((c) => c.destroy());
    srv.once("error", reject);
    srv.listen(0, host, () => resolve({ port: (srv.address() as net.AddressInfo).port, close: () => srv.close() }));
  });

/**
 * Prova do filtro de IP com CONTROLE POSITIVO: abre um listener em loopback e outro no IP NAO-loopback deste host, e conecta aos dois.
 *  - loopback conecta (controle) E o nao-loopback NAO conecta (EPERM/EACCES/TIMEOUT: o filtro de IP do cgroup descartou) => EFFECTIVE;
 *  - o nao-loopback CONECTA => o pacote saiu pela interface: o filtro NAO esta ativo => NOT_EFFECTIVE;
 *  - o controle de loopback falha, nao ha interface nao-loopback ou nao da para listar/abrir listener => NOT_TESTABLE (recusa na subida).
 * Como existe um listener aberto, so o filtro (ou um firewall excepcional) explica a falha: nao confunde "porta fechada" com "bloqueado".
 */
export async function networkSandboxCheck(deps: NetworkProbeDeps = {}): Promise<SandboxResult> {
  let ifaces: ReturnType<typeof os.networkInterfaces>;
  try {
    ifaces = (deps.interfaces ?? os.networkInterfaces)();
  } catch {
    // Ex.: RestrictAddressFamilies sem AF_NETLINK impede listar interfaces: nao ha como provar o filtro => recusa na subida.
    return { state: "NOT_TESTABLE", detail: "nao foi possivel listar as interfaces de rede (AF_NETLINK bloqueado?)" };
  }
  const own = Object.values(ifaces).flat().find((i) => i && !i.internal && i.family === "IPv4")?.address;
  if (!own) return { state: "NOT_TESTABLE", detail: "sem interface IPv4 nao-loopback para sondar" };
  const listen = deps.listen ?? realListen;
  const connect = deps.connect ?? realConnect;
  let lo: { port: number; close(): void } | undefined;
  let nl: { port: number; close(): void } | undefined;
  try {
    lo = await listen("127.0.0.1");
    nl = await listen(own);
    const control = await connect("127.0.0.1", lo.port);
    if (control !== "CONNECTED") return { state: "NOT_TESTABLE", detail: `controle de loopback falhou (${control})` };
    const code = await connect(own, nl.port);
    if (code === "CONNECTED") return { state: "NOT_EFFECTIVE", detail: "nao-loopback ALCANCAVEL: IPAddressDeny nao esta ativo" };
    if (["EPERM", "EACCES", "TIMEOUT", "ENETUNREACH", "EHOSTUNREACH"].includes(code)) return { state: "EFFECTIVE", detail: `nao-loopback bloqueado (${code}); loopback ok` };
    return { state: "NOT_TESTABLE", detail: `resultado ambiguo (${code})` };
  } catch {
    return { state: "NOT_TESTABLE", detail: "nao foi possivel abrir listeners de prova" };
  } finally {
    lo?.close();
    nl?.close();
  }
}

export interface CgroupDeps {
  readFile?: (path: string) => string;
}

/** Os limites pedidos (memoria, tarefas, CPU) existem de fato no cgroup deste processo (cgroup v2). */
export function cgroupLimitsCheck(deps: CgroupDeps = {}): SandboxResult {
  const read = deps.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  try {
    const line = read("/proc/self/cgroup").split("\n").find((l) => l.startsWith("0::"));
    if (!line) return { state: "NOT_TESTABLE", detail: "cgroup v2 nao encontrado" };
    const base = `/sys/fs/cgroup${line.slice(3).trim()}`;
    const mem = read(`${base}/memory.max`).trim();
    const pids = read(`${base}/pids.max`).trim();
    const cpu = read(`${base}/cpu.max`).trim();
    const missing = [mem === "max" ? "memory.max" : "", pids === "max" ? "pids.max" : "", cpu.startsWith("max") ? "cpu.max" : ""].filter(Boolean);
    if (missing.length) return { state: "NOT_EFFECTIVE", detail: `limites ausentes no cgroup: ${missing.join(",")}` };
    return { state: "EFFECTIVE", detail: "memory.max, pids.max e cpu.max definidos" };
  } catch {
    return { state: "NOT_TESTABLE", detail: "cgroup ilegivel" };
  }
}

export async function sandboxVerdict(deps: NetworkProbeDeps & CgroupDeps = {}): Promise<{ ok: boolean; results: Record<string, SandboxResult> }> {
  const results = { network: await networkSandboxCheck(deps), limits: cgroupLimitsCheck(deps) };
  return { ok: Object.values(results).every((r) => r.state === "EFFECTIVE"), results };
}
