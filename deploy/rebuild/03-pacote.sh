#!/bin/bash
# Gera o tarball de release com o patch de alarmes, no formato do montar-staging.py.
# Parte do release e0f19d19 (bit-exact) e troca SO apps/api/dist/server.cjs + map.
set -uo pipefail
export LC_ALL=C

R=/opt/netvision-auto-activate/releases/e0f19d19b084c8d80715d1db3544ae0b77f173a0
RP=/home/guilherme/rebuild-alarmes
OUT=/home/guilherme/alarm-mcp-release
NOVO_SHA="alarm-mcp-$(sha256sum "$RP/apps/api/dist/server.cjs" | cut -c1-12)"

echo "=== 1. arvore do pacote (copia do release) ==="
rm -rf "$OUT"; mkdir -p "$OUT"
sudo -n cp -a "$R/." "$OUT/"
sudo -n chown -R guilherme:guilherme "$OUT"
echo "  base: $R"

echo "=== 2. substitui apenas o bundle compilado ==="
cp "$RP/apps/api/dist/server.cjs"     "$OUT/apps/api/dist/server.cjs"
cp "$RP/apps/api/dist/server.cjs.map" "$OUT/apps/api/dist/server.cjs.map"
echo "  server.cjs     $(stat -c %s "$OUT/apps/api/dist/server.cjs") bytes  $(sha256sum "$OUT/apps/api/dist/server.cjs" | cut -c1-16)..."
echo "  server.cjs.map $(stat -c %s "$OUT/apps/api/dist/server.cjs.map") bytes"

echo "=== 3. identifica a release ==="
printf '%s' "$NOVO_SHA" > "$OUT/SOURCE_SHA"
echo "  SOURCE_SHA = $NOVO_SHA"

echo "=== 4. verificacoes do bundle ==="
node --check "$OUT/apps/api/dist/server.cjs" && echo "  sintaxe: OK" || { echo "  SINTAXE INVALIDA"; exit 1; }
for marca in ALARM_NOT_FOUND OCCURRENCES_UNAVAILABLE "api/alarms/:id"; do
  n=$(grep -c "$marca" "$OUT/apps/api/dist/server.cjs")
  printf '  %-26s %s ocorrencia(s)\n' "$marca" "$n"
  [ "$n" -ge 1 ] || { echo "  FALTA $marca"; exit 1; }
done
for marca in JUNIPER_DDOS_MITIGATION LONG_HISTORY_PERIODS; do
  n=$(grep -c "$marca" "$OUT/apps/api/dist/server.cjs")
  printf '  %-26s %s ocorrencia(s) (DDoS/History preservados)\n' "$marca" "$n"
  [ "$n" -ge 1 ] || { echo "  PERDEU $marca"; exit 1; }
done

echo "=== 5. empacotando (~96 MB) ==="
cd "$OUT" || exit 1
PKG="netvision-single-pilot-api-$NOVO_SHA.tar.gz"
tar czf "/home/guilherme/$PKG" . || { echo "  tar falhou"; exit 1; }
echo "  $PKG  $(stat -c %s "/home/guilherme/$PKG") bytes"

echo "=== 6. SHA256SUMS ==="
cd /home/guilherme || exit 1
sha256sum "$PKG" > /tmp/sums.txt
cp /tmp/sums.txt "$OUT/SHA256SUMS.txt"
cat /tmp/sums.txt

echo "=== 7. release.env.sh ==="
cat > "$OUT/release.env.sh" <<EOF
# gerado por deploy/rebuild/03-pacote.sh: NAO editar.
# Base: release e0f19d19 (reproduzido bit-exact) + PATCH-ALARMES-IMPLANTAR.diff.
# Escopo: somente API (dist). Nenhuma migration, nenhuma config.
SR_SHA='$NOVO_SHA'
SR_SHORT='${NOVO_SHA:0:12}'
SR_PREV_SHA='e0f19d19b084c8d80715d1db3544ae0b77f173a0'
SR_API_PKG='$PKG'
SR_API_PKG_SHA256='$(cut -d' ' -f1 /tmp/sums.txt)'
EOF
cat "$OUT/release.env.sh"

echo
echo "=== 8. conferencia final ==="
echo "  staging: $OUT"
echo "  pacote : /home/guilherme/$PKG"
echo "  sha256 : $(cut -d' ' -f1 /tmp/sums.txt)"
