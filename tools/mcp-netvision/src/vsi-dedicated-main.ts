import { ConfigError, describeConfig, loadDedicatedConfig } from "./vsi-dedicated-config.js";
import { startListening } from "./vsi-dedicated-listen.js";
import { sandboxVerdict } from "./vsi-dedicated-sandbox.js";
import { createDedicatedServer, SERVICE_NAME } from "./vsi-dedicated.js";

/**
 * Ponto de entrada da instancia dedicada. Configuracao invalida, sandbox nao efetivo, porta/socket inconsistentes ou porta ocupada
 * => sai com 78 (EX_CONFIG) sem servir nada. Em producao a escuta e SOMENTE por socket do systemd, na porta 3343, e a porta do socket
 * tem de coincidir com a do servico (ver vsi-dedicated-listen.ts).
 */
const out = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify({ service: SERVICE_NAME, ...o }) + "\n");
const err = (o: Record<string, unknown>) => process.stderr.write(JSON.stringify({ service: SERVICE_NAME, ...o }) + "\n");
const refuse = (error: unknown): never => {
  const code = error instanceof ConfigError ? error.code : "CONFIG_UNKNOWN";
  err({ event: "config-refused", code, message: error instanceof ConfigError ? error.message : "falha ao ler a configuracao" });
  process.exit(78);
};

let cfg;
try {
  cfg = loadDedicatedConfig(process.env);
} catch (error) {
  refuse(error);
}

if (cfg!.sandboxCheck === "required") {
  // Nao se presume o sandbox: verifica-se, neste host, que o filtro de IP e os limites de cgroup existem DE FATO.
  const verdict = await sandboxVerdict();
  out({ event: "sandbox-check", ok: verdict.ok, results: verdict.results });
  if (!verdict.ok) refuse(new ConfigError("SANDBOX_NOT_EFFECTIVE", "sandbox de rede/recursos nao comprovado neste host"));
}

const config = cfg!;
const { server, close, shutdown } = createDedicatedServer(config);
try {
  const listening = await startListening(server, config, process.env);
  out({ event: "listening", mode: listening.mode, boundAddress: listening.address, boundPort: listening.port, ...describeConfig(config) });
} catch (error) {
  refuse(error);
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
