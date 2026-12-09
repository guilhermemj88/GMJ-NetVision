#!/bin/bash
# Gera o tarball da correcao do ciclo de vida dos alarmes.
# Base: release produtivo alarm-mcp-53a7e646bfb9 (bit-exact) + patch validado.
# Troca SOMENTE apps/api/dist/server.cjs + .map. Nenhuma migration, nenhuma config.
set -uo pipefail
export LC_ALL=C

R=/opt/netvision-auto-activate/releases/alarm-mcp-53a7e646bfb9
RP=/home/guilherme/rebuild-alarmes
OUT=/home/guilherme/alarm-lifecycle-release
BASE_BUNDLE_SHA=53a7e646bfb911d4daee58a2499604c2afa744a08338d7c05a7a92e2a9f108b0
NOVO_SHA="alarm-lifecycle-$(sha256sum "$RP/apps/api/dist/server.cjs" | cut -c1-12)"

echo "=== 0. pre-condicoes ==="
ACT=$(sha256sum "$R/apps/api/dist/server.cjs" | cut -c1-64)
echo "  bundle em producao: $ACT"
[ "$ACT" = "$BASE_BUNDLE_SHA" ] || { echo "  ERRO: producao diverge da base esperada. PARAR."; exit 1; }
echo "  SOURCE_SHA da base: $(cat "$R/SOURCE_SHA")"
[ "$(cat "$R/SOURCE_SHA")" = "alarm-mcp-53a7e646bfb9" ] || { echo "  ERRO: release base inesperado. PARAR."; exit 1; }
echo "  engine corrigido  : $(sha256sum "$RP/apps/api/src/application/alarm-engine.ts" | cut -c1-64)"
[ "$(sha256sum "$RP/apps/api/src/application/alarm-engine.ts" | cut -c1-64)" = \
  "dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f" ] || { echo "  ERRO: engine nao corresponde ao patch validado. PARAR."; exit 1; }

echo "=== 1. arvore do pacote (copia do release em producao) ==="
rm -rf "$OUT"; mkdir -p "$OUT"
sudo -n cp -a "$R/." "$OUT/"
sudo -n chown -R guilherme:guilherme "$OUT"
echo "  base: $R"

echo "=== 2. substitui apenas o bundle compilado ==="
cp "$RP/apps/api/dist/server.cjs"     "$OUT/apps/api/dist/server.cjs"
cp "$RP/apps/api/dist/server.cjs.map" "$OUT/apps/api/dist/server.cjs.map"
echo "  server.cjs     $(stat -c %s "$OUT/apps/api/dist/server.cjs") bytes  $(sha256sum "$OUT/apps/api/dist/server.cjs" | cut -c1-16)..."

echo "=== 3. identifica a release ==="
printf '%s' "$NOVO_SHA" > "$OUT/SOURCE_SHA"
echo "  SOURCE_SHA = $NOVO_SHA"

echo "=== 4. verificacoes do bundle ==="
node --check "$OUT/apps/api/dist/server.cjs" && echo "  sintaxe: OK" || { echo "  SINTAXE INVALIDA"; exit 1; }
for marca in hasOpenForRule recoveryOnly; do
  n=$(grep -c "$marca" "$OUT/apps/api/dist/server.cjs")
  printf '  %-26s %s ocorrencia(s) (correcao presente)\n' "$marca" "$n"
  [ "$n" -ge 1 ] || { echo "  FALTA $marca"; exit 1; }
done
for marca in ALARM_NOT_FOUND OCCURRENCES_UNAVAILABLE "api/alarms/:id" JUNIPER_DDOS_MITIGATION LONG_HISTORY_PERIODS; do
  n=$(grep -c "$marca" "$OUT/apps/api/dist/server.cjs")
  printf '  %-26s %s ocorrencia(s) (contratos preservados)\n' "$marca" "$n"
  [ "$n" -ge 1 ] || { echo "  PERDEU $marca"; exit 1; }
done

echo "=== 5. empacotando ==="
cd "$OUT" || exit 1
PKG="netvision-single-pilot-api-$NOVO_SHA.tar.gz"
tar czf "/home/guilherme/$PKG" . || { echo "  tar falhou"; exit 1; }
echo "  $PKG  $(stat -c %s "/home/guilherme/$PKG") bytes"

echo "=== 6. SHA256SUMS ==="
cd /home/guilherme || exit 1
sha256sum "$PKG" > "$OUT/SHA256SUMS.txt"
cp "$OUT/SHA256SUMS.txt" "$OUT/SHA256SUMS.txt.tmp" && mv "$OUT/SHA256SUMS.txt.tmp" "$OUT/SHA256SUMS.txt"
cat "$OUT/SHA256SUMS.txt"

echo "=== 7. release.env.sh ==="
cat > "$OUT/release.env.sh" <<EOF
# gerado por deploy/rebuild/04-pacote-ciclo-vida.sh: NAO editar.
# Base: release alarm-mcp-53a7e646bfb9 (bit-exact) + CORRECAO-CICLO-VIDA-ALARMES.diff.
# Escopo: somente API (dist). Nenhuma migration, nenhuma config, nenhum perfil.
SR_SHA='$NOVO_SHA'
SR_SHORT='${NOVO_SHA:0:16}'
SR_PREV_SHA='alarm-mcp-53a7e646bfb9'
SR_API_PKG='$PKG'
SR_API_PKG_SHA256='$(cut -d' ' -f1 "$OUT/SHA256SUMS.txt")'
EOF
cat "$OUT/release.env.sh"

echo
echo "=== 8. conferencia final ==="
echo "  staging: $OUT"
echo "  pacote : /home/guilherme/$PKG"
echo "  sha256 : $(cut -d' ' -f1 "$OUT/SHA256SUMS.txt")"
