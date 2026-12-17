import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { ConfigError, type DedicatedConfig } from "./vsi-dedicated-config.js";

/**
 * Escuta do MCP dedicado — FALHA FECHADA e sem segunda fonte de configuracao.
 *
 *  - `LISTEN_FDS`/`LISTEN_PID` (socket do systemd): se presentes, TEM de estar corretos (exatamente 1 fd, LISTEN_PID = este processo);
 *    valor inconsistente => recusa (nunca "cai" para bind TCP proprio).
 *  - Ativado por socket: o endereco/porta REAIS do socket tem de ser loopback e IGUAIS a `MCP_VSI_PORT` (a porta configurada no
 *    servico) — divergencia entre o `ListenStream` do .socket e o servico => recusa (PORT_MISMATCH).
 *  - Em producao (`NODE_ENV=production`) a escuta TCP propria e PROIBIDA: so por socket (o systemd retem a porta; ninguem a "ocupa").
 *  - Fora de producao (dev/testes): bind TCP na porta configurada, SEM porta alternativa: ocupada => recusa (PORT_IN_USE).
 */
export interface ListenDeps {
  pid?: number;
  /** Liga o servidor ao descritor entregue pelo systemd (substituivel em testes). */
  listenFd?: (server: Server, fd: number) => void;
}

export type ListenMode = "socket-activation" | "tcp";
export interface ListenResult { mode: ListenMode; address: string; port: number }

const LOOPBACK_ADDR = new Set(["127.0.0.1", "::1"]);

export function activationMode(env: NodeJS.ProcessEnv, cfg: Pick<DedicatedConfig, "production">, pid: number): ListenMode {
  const fds = env.LISTEN_FDS;
  const lpid = env.LISTEN_PID;
  if (fds === undefined && lpid === undefined) {
    if (cfg.production) throw new ConfigError("LISTEN_INVALID", "em producao o dedicado so escuta por socket do systemd (LISTEN_FDS ausente)");
    return "tcp";
  }
  if (fds !== "1" || lpid !== String(pid)) throw new ConfigError("LISTEN_INVALID", "LISTEN_FDS/LISTEN_PID inconsistentes (esperado exatamente 1 descritor e LISTEN_PID deste processo)");
  return "socket-activation";
}

export function startListening(server: Server, cfg: DedicatedConfig, env: NodeJS.ProcessEnv, deps: ListenDeps = {}): Promise<ListenResult> {
  const mode = activationMode(env, cfg, deps.pid ?? process.pid);
  return new Promise<ListenResult>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      reject(error.code === "EADDRINUSE" ? new ConfigError("PORT_IN_USE", `porta ${cfg.port} ja esta em uso (sem porta alternativa)`) : new ConfigError("LISTEN_INVALID", "falha ao abrir a escuta"));
    };
    server.once("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      const a = server.address() as AddressInfo | string | null;
      if (!a || typeof a === "string") return reject(new ConfigError("LISTEN_INVALID", "endereco de escuta nao suportado"));
      if (!LOOPBACK_ADDR.has(a.address)) return void server.close(() => reject(new ConfigError("HOST_NOT_LOOPBACK", "o socket de escuta nao e loopback")));
      // A MESMA porta nas duas fontes (socket e servico): senao recusa.
      if (a.port !== cfg.port) return void server.close(() => reject(new ConfigError("PORT_MISMATCH", `porta do socket (${a.port}) difere da configurada no servico (${cfg.port})`)));
      resolve({ mode, address: a.address, port: a.port });
    });
    if (mode === "socket-activation") (deps.listenFd ?? ((s, fd) => void s.listen({ fd })))(server, 3); // SD_LISTEN_FDS_START = 3
    else server.listen(cfg.port, cfg.host);
  });
}
