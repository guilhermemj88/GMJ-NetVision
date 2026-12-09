#!/bin/bash
# Etapa 0 — backup completo antes de qualquer alteracao. Somente leitura ate --execute.
#
#   bash 00-backup.sh              # plano: mostra o que sera copiado e os hashes atuais
#   bash 00-backup.sh --execute    # cria /root/alarm-mcp-<stamp>/ com tudo + MANIFEST.sha256
#
# Nao altera servico, arquivo de producao nem banco.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

EXEC=0
[ "${1:-}" = "--execute" ] && EXEC=1
[ "$(id -u)" = 0 ] || { echo "ERRO: exige root" >&2; exit 1; }

STAMP=$(date +%Y%m%dT%H%M%SZ)
DEST="/root/alarm-mcp-$STAMP"
API_D=/etc/systemd/system/netvision-api.service.d
MCP_D=/etc/systemd/system/netvision-mcp.service.d
MCP_REL=/opt/netvision-mcp/releases/mcp-a8d9038
GW=/etc/netvision/mcp-gateway/gateway.json
REPO=/opt/GMJ-NetVision-production-alarm-chart

FILES=(
  "$REPO/apps/api/src/alarm-routes.ts"
  "$REPO/apps/api/src/infrastructure/alarms/alarm-repository.ts"
  "$REPO/apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts"
  "$REPO/apps/api/src/infrastructure/alarms/demo-alarm-repository.ts"
  "$REPO/packages/shared/src/types.ts"
  "$MCP_REL/dist/engineering-tools.js"
)
DROPS=(
  api:netvision-api.service.d
  mcp:netvision-mcp.service.d
)

echo "=== estado atual (hashes que a publicacao tem de encontrar) ==="
for f in "${FILES[@]}"; do
  if [ -f "$f" ]; then printf '%s  %s\n' "$(sha256sum "$f" | cut -c1-64)" "$f"
  else printf '%s  %s\n' "AUSENTE" "$f"; fi
done
echo
echo "=== drop-ins que redefinem ExecStart ==="
echo "-- API (o ultimo vence) --"
ls -1 "$API_D" 2>/dev/null | sort | tail -3
echo "-- MCP (4 drop-ins; o de 9 'z' vence) --"
grep -l '^ExecStart=' "$MCP_D"/*.conf 2>/dev/null | sort
echo
echo "=== destino: $DEST ==="
echo "  api/ .......... os 4 fontes + types.ts"
echo "    drop-ins-api/ os $(ls -1 "$API_D" 2>/dev/null | wc -l) drop-ins da API"
echo "  mcp/ .......... release mcp-a8d9038 inteiro (dist + node_modules + package) + drop-ins"
echo "  gateway/ ...... gateway.json + perfil atual"
echo "  state/ ........ systemctl show das units + hashes"

if [ "$EXEC" -ne 1 ]; then
  echo
  echo "PLANO. Rode com --execute para gravar em $DEST"
  exit 0
fi

mkdir -p "$DEST"/{api,mcp,gateway,state} || exit 1

for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "ERRO: fonte ausente $f" >&2; exit 1; }
  cp -a --parents "$f" "$DEST/api/" 2>/dev/null || cp -a "$f" "$DEST/api/"
done

cp -a "$API_D" "$DEST/api/drop-ins-api" || exit 1
cp -a "$MCP_D" "$DEST/mcp/drop-ins" || exit 1
cp -a /etc/systemd/system/netvision-mcp.service "$DEST/mcp/unit.service" || exit 1
cp -a "$MCP_REL" "$DEST/mcp/release" || exit 1
cp -a "$GW" "$DEST/gateway/gateway.json" || exit 1
cp -a "$REPO/apps/api/prisma/schema.prisma" "$DEST/api/schema.prisma" 2>/dev/null

for u in netvision-api netvision-mcp netvision-mcp-readonly netvision-mcp3335-fw; do
  systemctl show "$u" --no-pager > "$DEST/state/$u.show" 2>&1
done
systemctl is-active netvision-api netvision-mcp netvision-mcp-readonly > "$DEST/state/active.txt" 2>&1
python3 - "$GW" > "$DEST/gateway/perfil.txt" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
for name, tools in (c.get("profiles") or {}).items():
    print(f"{name}: {len(tools)}")
    for t in sorted(tools):
        print("  " + t)
PY

( cd "$DEST" && find . -type f -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256 )
echo
echo "backup gravado: $DEST"
echo "arquivos: $(wc -l < "$DEST/MANIFEST.sha256")  tamanho: $(du -sh "$DEST" | cut -f1)"
echo
echo "Rollback de tudo: bash 99-rollback.sh $DEST"
