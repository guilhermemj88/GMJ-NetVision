#!/bin/bash
# Concede as ferramentas de alarme a um perfil do gateway do MCP do NetVision.
#
# Nao reinicia nada: mcp_gateway.py recarrega /etc/netvision/mcp-gateway/gateway.json
# quando o arquivo muda (mtime/tamanho), e a mudanca vale na proxima requisicao.
#
#   ./grant-alarm-tools.sh                 # dry-run: mostra o que mudaria
#   ./grant-alarm-tools.sh --apply         # grava (com backup) e confere
#   ./grant-alarm-tools.sh --rollback DIR  # restaura o gateway.json de um backup
#
# Idempotente: rodar duas vezes nao duplica ferramenta.
set -uo pipefail

CONFIG="${MCP_GATEWAY_CONFIG:-/etc/netvision/mcp-gateway/gateway.json}"
PROFILE="${MCP_GATEWAY_PROFILE:-diagnostico}"
BACKUP_ROOT="${BACKUP_ROOT:-/root/mcp-gateway-backup}"

# As 3 de alarme ja publicadas + a Central de Alertas + cobertura de regras.
ALARM_TOOLS=(
  list_active_alarms
  get_alarm
  list_alarm_history
  list_alert_events
  get_alert_summary
  list_alarm_rules
)

# Copia de BLOCKED do mcp_gateway.py: conceder qualquer uma destas e recusado na origem.
BLOCKED_RE='^(repo_status|repo_diff|repo_read_file|repo_write_file|repo_search|run_lint|run_typecheck|run_tests|run_build|env_status|prisma_migrate_status|prisma_migrate_deploy|service_logs|test_host_snmp|discover_interfaces|poll_host|discover_lldp_topology|apply_lldp_topology|discover_bgp|set_bgp_monitoring|get_interface_brief_ssh|list_vsi|get_vsi_details|get_vsi_ac_bindings|get_vsi_pseudowires|get_vsi_mac_table|get_vsi_vlan_encapsulation|diagnose_vsi|compare_vsi_endpoints)$'

for tool in "${ALARM_TOOLS[@]}"; do
  if [[ "$tool" =~ $BLOCKED_RE ]]; then
    echo "ERRO: $tool esta na lista BLOCKED do gateway" >&2
    exit 1
  fi
done

if [[ ! -r "$CONFIG" ]]; then
  echo "ERRO: config do gateway ilegivel: $CONFIG" >&2
  exit 1
fi

plan() {
  python3 - "$CONFIG" "$PROFILE" "${ALARM_TOOLS[@]}" <<'PY'
import json, sys

config_path, profile_name, *wanted = sys.argv[1:]
with open(config_path, encoding="utf-8") as handle:
    cfg = json.load(handle)

profiles = cfg.get("profiles") or {}
if profile_name not in profiles:
    print(f"ERRO: perfil '{profile_name}' nao existe. Disponiveis: {', '.join(sorted(profiles))}")
    raise SystemExit(3)

current = list(profiles[profile_name])
missing = [tool for tool in wanted if tool not in current]
print(f"perfil alvo : {profile_name}")
print(f"ferramentas : {len(current)} hoje")
print("a adicionar : " + (", ".join(missing) if missing else "(nada - ja idempotente)"))
clients = [c["id"] for c in (cfg.get("clients") or []) if c.get("profile") == profile_name]
print(f"clientes    : {', '.join(clients) if clients else '(nenhum)'}")
raise SystemExit(0 if missing else 10)
PY
}

write_config() {
  python3 - "$CONFIG" "$PROFILE" "${ALARM_TOOLS[@]}" <<'PY'
import json, os, sys, tempfile

config_path, profile_name, *wanted = sys.argv[1:]
with open(config_path, encoding="utf-8") as handle:
    cfg = json.load(handle)

# O gateway roda como outro usuario e precisa LER o arquivo. O os.replace
# troca o inode: sem repor modo/dono, um 0640 root:root deixa o gateway cego
# e ele mantem a config ANTERIOR em silencio (log: INVALIDA_MANTIDA_ANTERIOR).
st = os.stat(config_path)

tools = cfg["profiles"][profile_name]
for tool in wanted:
    if tool not in tools:
        tools.append(tool)
cfg["profiles"][profile_name] = sorted(set(tools))

directory = os.path.dirname(config_path) or "."
fd, tmp = tempfile.mkstemp(dir=directory, prefix=".gateway.", suffix=".json")
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    json.dump(cfg, handle, indent=2, ensure_ascii=False)
    handle.write("\n")
os.chmod(tmp, st.st_mode & 0o7777)
try:
    os.chown(tmp, st.st_uid, st.st_gid)
except PermissionError:
    pass
os.replace(tmp, config_path)
print(f"gravado: {config_path} ({len(cfg['profiles'][profile_name])} ferramentas no perfil {profile_name})")
print(f"modo {oct(st.st_mode & 0o7777)} dono {st.st_uid}:{st.st_gid} preservados")
PY
}

case "${1:-}" in
  "")
    plan
    status=$?
    [[ $status -eq 10 ]] && exit 0
    exit $status
    ;;
  --apply)
    plan >/dev/null
    if [[ $? -eq 10 ]]; then
      echo "nada a fazer: perfil ja contem todas as ferramentas"
      exit 0
    fi
    stamp="$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BACKUP_ROOT/$stamp"
    cp -a "$CONFIG" "$BACKUP_ROOT/$stamp/gateway.json"
    echo "backup: $BACKUP_ROOT/$stamp/gateway.json"
    write_config || { echo "ERRO ao gravar; config original intacta" >&2; exit 1; }
    echo "--- depois ---"
    plan
    echo
    echo "O gateway recarrega sozinho. Confira: journalctl -u netvision-mcp-readonly -n 5"
    echo "Rollback: $0 --rollback $BACKUP_ROOT/$stamp"
    ;;
  --rollback)
    target="${2:-}"
    if [[ -z "$target" || ! -r "$target/gateway.json" ]]; then
      echo "uso: $0 --rollback <dir-do-backup>" >&2
      exit 2
    fi
    cp -a "$target/gateway.json" "$CONFIG"
    echo "restaurado de $target/gateway.json"
    ;;
  *)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
