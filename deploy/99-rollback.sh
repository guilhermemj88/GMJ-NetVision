#!/bin/bash
# Rollback consolidado das tres camadas, na ordem inversa da publicacao.
#
#   bash 99-rollback.sh /root/alarm-mcp-<stamp>          # plano
#   bash 99-rollback.sh /root/alarm-mcp-<stamp> --execute
#
# Ordem: gateway -> MCP -> API. Cada passo e independente; se um falhar, os
# seguintes continuam (o servico de cada camada e independente).
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

BK=${1:-}; EXEC=${2:-}
[ -n "$BK" ] && [ -d "$BK" ] || { echo "uso: $0 /root/alarm-mcp-<stamp> [--execute]" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "ERRO: exige root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)

MCP_DIST=/opt/netvision-mcp/releases/mcp-a8d9038/dist
GW=/etc/netvision/mcp-gateway/gateway.json
API_D=/etc/systemd/system/netvision-api.service.d
DROPIN="$API_D/$(printf 'z%.0s' $(seq 1 60))-alarm-mcp.conf"
ATUAL_SHA=e0f19d19b084c8d80715d1db3544ae0b77f173a0
REL=/opt/netvision-auto-activate/releases/$ATUAL_SHA

echo "backup: $BK"
echo
echo "=== 1. API ==="
if [ -f "$DROPIN" ]; then
  echo "  remove $DROPIN (volta a $ATUAL_SHA)"
  [ "$EXEC" = "--execute" ] && { rm -f "$DROPIN" && systemctl daemon-reload && systemctl restart netvision-api; }
else
  echo "  drop-in de alarmes ausente: nada a fazer"
fi

echo
echo "=== 2. MCP ==="
if [ -f "$BK/api/opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js" ]; then
  echo "  restaura engineering-tools.js do backup"
  [ "$EXEC" = "--execute" ] && cp -a "$BK/api/opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js" "$MCP_DIST/" && systemctl restart netvision-mcp
else
  echo "  ATENCAO: backup do artefato MCP nao encontrado neste diretorio"
  echo "  alternativa: bash $HERE/10-mcp.sh --rollback"
fi

echo
echo "=== 3. gateway ==="
if [ -f "$BK/gateway/gateway.json" ]; then
  echo "  restaura gateway.json do backup (recarrega sozinho)"
  [ "$EXEC" = "--execute" ] && cp -a "$BK/gateway/gateway.json" "$GW"
else
  echo "  ATENCAO: gateway.json nao encontrado neste backup"
fi

echo
if [ "$EXEC" != "--execute" ]; then
  echo "PLANO. Rode com --execute."
  exit 0
fi

sleep 3
echo "=== estado apos rollback ==="
echo "health API   : $(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:3333/health)"
echo "api release  : $(systemctl show netvision-api -p ExecStart --no-pager | grep -oE 'releases/[a-f0-9]+' | head -1)"
echo "mcp          : $(systemctl is-active netvision-mcp)  $(sha256sum $MCP_DIST/engineering-tools.js | cut -c1-16)"
echo "gateway      : $(python3 -c "import json;print(len(json.load(open('$GW'))['profiles']['diagnostico']),'ferramentas')")"
echo "servicos     : $(systemctl is-active netvision-api netvision-mcp netvision-mcp-readonly | tr '\n' ' ')"
