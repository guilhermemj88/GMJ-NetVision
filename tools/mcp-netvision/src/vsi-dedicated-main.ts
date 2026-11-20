import { ConfigError, describeConfig, loadDedicatedConfig } from "./vsi-dedicated-config.js";
import { createDedicatedServer, SERVICE_NAME } from "./vsi-dedicated.js";

/** Ponto de entrada da instancia dedicada. Configuracao invalida => sai com 78 (EX_CONFIG) sem abrir porta alguma. */
let cfg;
try {
  cfg = loadDedicatedConfig(process.env);
} catch (error) {
  const code = error instanceof ConfigError ? error.code : "CONFIG_UNKNOWN";
  process.stderr.write(JSON.stringify({ service: SERVICE_NAME, event: "config-refused", code, message: error instanceof ConfigError ? error.message : "falha ao ler a configuracao" }) + "\n");
  process.exit(78);
}

const { server, close } = createDedicatedServer(cfg);
server.listen(cfg.port, cfg.host, () => {
  process.stdout.write(JSON.stringify({ service: SERVICE_NAME, event: "listening", ...describeConfig(cfg) }) + "\n");
});

let stopping = false;
const stop = (signal: string) => {
  if (stopping) return;
  stopping = true;
  process.stdout.write(JSON.stringify({ service: SERVICE_NAME, event: "stopping", signal }) + "\n");
  const force = setTimeout(() => process.exit(0), 8_000);
  force.unref();
  void close().then(() => process.exit(0));
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
// Qualquer erro inesperado derruba SOMENTE este processo; o systemd o reinicia com limite. Nunca afeta API, AUTO ou MCP principal.
process.on("uncaughtException", () => { process.stderr.write(JSON.stringify({ service: SERVICE_NAME, event: "fatal" }) + "\n"); process.exit(1); });
process.on("unhandledRejection", () => { process.stderr.write(JSON.stringify({ service: SERVICE_NAME, event: "fatal-rejection" }) + "\n"); process.exit(1); });
