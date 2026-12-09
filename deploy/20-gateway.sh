#!/bin/bash
# Etapa 3 — conceder as ferramentas de alarme no gateway. Zero impacto: recarrega por mtime.
#
#   bash 20-gateway.sh               # dry-run (30 -> 33)
#   bash 20-gateway.sh --execute     # grava com backup; o gateway recarrega sozinho
#   bash 20-gateway.sh --rollback    # restaura o ultimo backup
#
# Usa o grant-alarm-tools.sh (idempotente). Aborta se alguma ferramenta estiver em BLOCKED.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

HERE=$(cd "$(dirname "$0")" && pwd)
GRANT="$HERE/../tools/mcp-netvision/gateway/grant-alarm-tools.sh"
[ -f "$GRANT" ] || GRANT="$HERE/grant-alarm-tools.sh"
GW=/etc/netvision/mcp-gateway/gateway.json
BACKUP_ROOT=${BACKUP_ROOT:-/root/mcp-gateway-backup}
PROFILE=${MCP_GATEWAY_PROFILE:-diagnostico}

[ "$(id -u)" = 0 ] || { echo "ERRO: exige root" >&2; exit 1; }
[ -r "$GRANT" ] || { echo "ERRO: grant-alarm-tools.sh nao encontrado" >&2; exit 1; }

if [ "${1:-}" = "--rollback" ]; then
  LAST=$(ls -1dt "$BACKUP_ROOT"/*/ 2>/dev/null | head -1)
  [ -n "$LAST" ] || { echo "ERRO: nenhum backup em $BACKUP_ROOT" >&2; exit 1; }
  echo "restaurando de $LAST"
  bash "$GRANT" --rollback "${LAST%/}" || exit 1
  sleep 1
  python3 -c "import json;print('perfil $PROFILE:',len(json.load(open('$GW'))['profiles']['$PROFILE']),'ferramentas')"
  exit 0
fi

echo "=== pre-flight ==="
python3 - "$GW" "$PROFILE" <<'PY' || exit 1
import json, sys
cfg = json.load(open(sys.argv[1]))
prof = sys.argv[2]
BLOCKED = {"repo_status","repo_diff","repo_read_file","repo_write_file","repo_search","run_lint",
 "run_typecheck","run_tests","run_build","env_status","prisma_migrate_status","prisma_migrate_deploy",
 "service_logs","test_host_snmp","discover_interfaces","poll_host","discover_lldp_topology",
 "apply_lldp_topology","discover_bgp","set_bgp_monitoring","get_interface_brief_ssh","list_vsi",
 "get_vsi_details","get_vsi_ac_bindings","get_vsi_pseudowires","get_vsi_mac_table",
 "get_vsi_vlan_encapsulation","diagnose_vsi","compare_vsi_endpoints"}
novas = ["list_alert_events", "get_alert_summary", "list_alarm_rules"]
mau = [t for t in novas if t in BLOCKED]
if mau:
    print("ABORTA: ferramenta bloqueada:", mau)
    raise SystemExit(1)
atual = set(cfg["profiles"][prof])
print("perfil:", prof, "|", len(atual), "->", len(atual | set(novas)))
print("a adicionar:", sorted(set(novas) - atual) or "(nada)")
print("BLOCKED intacto:", len(BLOCKED), "ferramentas")
PY

if [ "${1:-}" != "--execute" ]; then
  echo
  echo "PLANO. Rode com --execute (backup em $BACKUP_ROOT)."
  MCP_GATEWAY_PROFILE="$PROFILE" bash "$GRANT" || true
  exit 0
fi

MCP_GATEWAY_PROFILE="$PROFILE" bash "$GRANT" --apply || exit 1
sleep 2
echo
echo "=== log do gateway (recarga) ==="
journalctl -u netvision-mcp-readonly -n 3 --no-pager -o cat 2>/dev/null | tail -3
echo
echo "Rollback: bash 20-gateway.sh --rollback"
