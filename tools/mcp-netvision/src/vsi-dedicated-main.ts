import { ConfigError, describeConfig, loadDedicatedConfig } from "./vsi-dedicated-config.js";
import { sandboxVerdict } from "./vsi-dedicated-sandbox.js";
import { createDedicatedServer, SERVICE_NAME } from "./vsi-dedicated.js";

/**
 * Ponto de entrada da instancia dedicada. Configuracao invalida OU sandbox nao efetivo => sai com 78 (EX_CONFIG) sem abrir
 * porta alguma. Suporta ativacao por socket do systemd (`LISTEN_FDS=1`): a porta fica retida pelo systemd (root) mesmo com o
 * servico parado, impedindo que outro processo local "ocupe" a porta e capture o token dos clientes.
 */
const out = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify({ service: SERVICE_NAME, ...o }) + "\n");
const err = (o: Record<string, unknown>) => process.stderr.write(JSON.stringify({ service: SERVICE_NAME, ...o }) + "\n");

let cfg;
try {
  cfg = loadDedicatedConfig(process.env);
} catch (error) {
  const code = error instanceof ConfigError ? error.code : "CONFIG_UNKNOWN";
  err({ event: "config-refused", code, message: error instanceof ConfigError ? error.message : "falha ao ler a configuracao" });
  process.exit(78);
}

if (cfg.sandboxCheck === "required") {
  // Nao se presume o sandbox: verifica-se, neste host, que o filtro de IP e os limites de cgroup existem DE FATO.
  const verdict = await sandboxVerdict();
  out({ event: "sandbox-check", ok: verdict.ok, results: verdict.results });
  if (!verdict.ok) {
    err({ event: "config-refused", code: "SANDBOX_NOT_EFFECTIVE", message: "sandbox de rede/recursos nao comprovado neste host" });
    process.exit(78);
  }
}

const { server, close, shutdown } = createDedicatedServer(cfg);
const activated = Number(process.env.LISTEN_FDS ?? 0) === 1 && process.env.LISTEN_PID === String(process.pid);
if (activated) {
  // fd 3 = primeiro descritor entregue pelo systemd (SD_LISTEN_FDS_START)
  server.listen({ fd: 3 }, () => out({ event: "listening", mode: "socket-activation", ...describeConfig(cfg) }));
} else {
  server.listen(cfg.port, cfg.host, () => out({ event: "listening", mode: "tcp", ...describeConfig(cfg) }));
}

let stopping = false;
const stop = (signal: string) => {
  if (stopping) return;
  stopping = true;
  out({ event: "stopping", signal });
  const force = setTimeout(() => process.exit(0), 8_000);
  force.unref();
  // Encerra a sessao do usuario de servico na API (nao deixa cookie valido para tras) e fecha o servidor.
  void shutdown().finally(() => close().then(() => process.exit(0)));
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
// Qualquer erro inesperado derruba SOMENTE este processo; o systemd o reinicia com limite. Nunca afeta API, AUTO ou MCP principal.
process.on("uncaughtException", () => { err({ event: "fatal" }); process.exit(1); });
process.on("unhandledRejection", () => { err({ event: "fatal-rejection" }); process.exit(1); });
