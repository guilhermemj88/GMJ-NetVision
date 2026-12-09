#!/bin/bash
# Testes do grant-alarm-tools.sh num sandbox (nao toca no gateway real).
#
#   bash tools/mcp-netvision/gateway/grant-alarm-tools.test.sh
#
# Cobre tambem a regressao do incidente de 2026-12-09: o os.replace trocava o
# inode e, sem repor modo/dono, o gateway (outro UID) nao conseguia ler e mantinha
# a config ANTERIOR em silencio.
set -uo pipefail
export LC_ALL=C

AQUI=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$AQUI/grant-alarm-tools.sh"
PASS=0; FAIL=0
ok()    { PASS=$((PASS+1)); printf 'PASS  %s\n' "$1"; }
falha() { FAIL=$((FAIL+1)); printf 'FALHA %s\n' "$1"; }

SB=$(mktemp -d)
trap 'rm -rf "$SB"' EXIT

CFG="$SB/gateway.json"
export MCP_GATEWAY_CONFIG="$CFG"
export BACKUP_ROOT="$SB/backups"
export MCP_GATEWAY_PROFILE=diagnostico

cat > "$CFG" <<'JSON'
{
  "server_name": "netvision",
  "profiles": {
    "leitura": ["list_hosts", "list_interfaces"],
    "diagnostico": ["list_hosts", "get_host", "list_active_alarms", "get_alarm"]
  },
  "clients": [{"id": "hermes", "profile": "diagnostico"}]
}
JSON
chmod 0644 "$CFG"
ORIGINAL=$(sha256sum "$CFG" | cut -c1-64)
MODO_ORIGINAL=$(stat -c '%a' "$CFG")

echo "=== 1. dry-run nao altera ==="
SAIDA=$(bash "$SCRIPT" 2>&1)
if [ "$(sha256sum "$CFG" | cut -c1-64)" = "$ORIGINAL" ]; then
  ok "dry-run preserva o arquivo"
else
  falha "dry-run alterou o gateway.json"
fi
for t in list_alert_events get_alert_summary list_alarm_rules; do
  if printf '%s' "$SAIDA" | grep -q "$t"; then ok "dry-run aponta $t como faltante"; else falha "dry-run nao citou $t"; fi
done
if printf '%s' "$SAIDA" | grep -q 'list_active_alarms'; then
  falha "dry-run tratou list_active_alarms como faltante (ja existia)"
else
  ok "dry-run reconhece ferramenta ja presente"
fi

echo
echo "=== 2. --apply concede, preserva existentes e o modo ==="
bash "$SCRIPT" --apply >/dev/null 2>&1
python3 - "$CFG" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1]))
tools = set(cfg["profiles"]["diagnostico"])
esperadas = {"list_active_alarms","get_alarm","list_alarm_history","list_alert_events",
             "get_alert_summary","list_alarm_rules"}
print("CONTEUDO_OK" if esperadas <= tools else "CONTEUDO_FALHOU")
print("PRESERVOU_OK" if {"list_hosts","get_host"} <= tools else "PRESERVOU_FALHOU")
print("LEITURA_INTACTA" if cfg["profiles"]["leitura"] == ["list_hosts","list_interfaces"] else "LEITURA_ALTERADA")
PY
RES=$(python3 - "$CFG" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1]))
tools = set(cfg["profiles"]["diagnostico"])
esperadas = {"list_active_alarms","get_alarm","list_alarm_history","list_alert_events",
             "get_alert_summary","list_alarm_rules"}
print("1" if esperadas <= tools and {"list_hosts","get_host"} <= tools else "0")
PY
)
[ "$RES" = "1" ] && ok "as 6 ferramentas concedidas e as existentes preservadas" || falha "concessao incompleta"
[ "$(stat -c '%a' "$CFG")" = "$MODO_ORIGINAL" ] && ok "modo $MODO_ORIGINAL preservado (gateway consegue ler)" || falha "modo mudou: gateway pode ficar cego"

echo
echo "=== 3. nenhuma ferramenta administrativa concedida ==="
python3 - "$CFG" <<'PY' > "$SB/blocked.txt"
import json, sys
cfg = json.load(open(sys.argv[1]))
blocked = {"run_tests","run_build","run_lint","run_typecheck","prisma_migrate_deploy",
           "service_logs","poll_host","discover_interfaces","repo_write_file","env_status"}
perfil = set(cfg["profiles"]["diagnostico"])
achadas = sorted(perfil & blocked)
if achadas:
    print("\n".join(achadas))
PY
if grep -q . "$SB/blocked.txt" 2>/dev/null; then
  falha "ferramenta administrativa no perfil: $(tr '\n' ' ' < "$SB/blocked.txt")"
else
  ok "nenhuma ferramenta administrativa no perfil"
fi

echo
echo "=== 4. idempotencia ==="
DEPOIS_1=$(sha256sum "$CFG" | cut -c1-64)
SAIDA2=$(bash "$SCRIPT" --apply 2>&1)
DEPOIS_2=$(sha256sum "$CFG" | cut -c1-64)
if [ "$DEPOIS_1" = "$DEPOIS_2" ] && printf '%s' "$SAIDA2" | grep -q 'nada a fazer'; then
  ok "segundo --apply nao altera nada"
else
  falha "segundo --apply alterou o arquivo ou nao reportou idempotencia"
fi

echo
echo "=== 5. perfil inexistente e recusado ==="
if MCP_GATEWAY_PROFILE=inexistente bash "$SCRIPT" >/dev/null 2>&1; then
  falha "perfil inexistente deveria falhar"
else
  ok "perfil inexistente falha"
fi

echo
echo "=== 6. --rollback restaura ==="
BK=$(ls -1d "$BACKUP_ROOT"/*/ 2>/dev/null | head -1)
if [ -n "${BK:-}" ] && bash "$SCRIPT" --rollback "$BK" >/dev/null 2>&1; then
  if [ "$(sha256sum "$CFG" | cut -c1-64)" = "$ORIGINAL" ]; then
    ok "rollback devolve o conteudo original"
  else
    falha "rollback nao restaurou o conteudo"
  fi
else
  falha "rollback falhou ou nao havia backup"
fi

echo
echo "======================================"
echo "PASS: $PASS   FALHA: $FAIL"
[ "$FAIL" -eq 0 ] || exit 1
