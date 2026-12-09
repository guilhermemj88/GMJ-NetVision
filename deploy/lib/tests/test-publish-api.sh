#!/bin/bash
# Testes do publicador generico (deploy/publish-api.sh), com mocks de systemctl e curl.
#
#   bash deploy/lib/tests/test-publish-api.sh
set -uo pipefail
export LC_ALL=C

AQUI=$(cd "$(dirname "$0")" && pwd)
RAIZ_DEPLOY=$(cd "$AQUI/../.." && pwd)

PASS=0; FAIL=0
ok()    { PASS=$((PASS+1)); printf 'PASS  %s\n' "$1"; }
falha() { FAIL=$((FAIL+1)); printf 'FALHA %s\n' "$1"; }

SB=$(mktemp -d)
trap 'rm -rf "$SB"' EXIT
mkdir -p "$SB/deploy/lib"
cp "$RAIZ_DEPLOY/publish-api.sh" "$SB/deploy/publish-api.sh"
cp "$RAIZ_DEPLOY/lib/release-selector.sh" "$SB/deploy/lib/release-selector.sh"
cp "$AQUI/mock-systemctl" "$AQUI/mock-curl" "$SB/deploy/lib/"
chmod +x "$SB/deploy/lib/mock-systemctl" "$SB/deploy/lib/mock-curl" 2>/dev/null || true

export RS_SYSTEMCTL="$AQUI/mock-systemctl"
export RS_CURL="$AQUI/mock-curl"
export RS_MOCK_DIR="$SB/mock"
export RS_HEALTH_WAIT=2
mkdir -p "$RS_MOCK_DIR"; : > "$RS_MOCK_DIR/calls.log"

RELS="$SB/releases"
mkdir -p "$RELS/nova/apps/api/dist" "$RELS/atual/apps/api/dist"
printf 'nova\n'  > "$RELS/nova/apps/api/dist/server.cjs"
printf 'atual\n' > "$RELS/atual/apps/api/dist/server.cjs"
SHA_NOVA=$(sha256sum "$RELS/nova/apps/api/dist/server.cjs" | cut -c1-64)
SHA_ERRADA=$(sha256sum "$RELS/atual/apps/api/dist/server.cjs" | cut -c1-64)

DROPINS="$SB/systemd/netvision-api.service.d"
mkdir -p "$DROPINS"
printf '%s' "argv[]=/usr/bin/node $RELS/atual/apps/api/dist/server.cjs ;" > "$RS_MOCK_DIR/execstart.txt"
printf '%s' "argv[]=/usr/bin/node $RELS/nova/apps/api/dist/server.cjs ;"  > "$RS_MOCK_DIR/pending.txt"

PUB="bash $SB/deploy/publish-api.sh"
COMUM="--base $RELS --dropin-dir $DROPINS --health http://x/health"

echo "=== 1. plan exige identificacao explicita ==="
if $PUB plan $COMUM --bundle-sha "$SHA_NOVA" >/dev/null 2>&1; then
  falha "plan sem --release deveria falhar"
else
  ok "plan sem --release falha (nunca escolhe sozinho)"
fi
if $PUB plan $COMUM --release nova --bundle-sha "$SHA_ERRADA" >/dev/null 2>&1; then
  falha "plan com hash errado deveria falhar"
else
  ok "plan com hash errado falha antes de qualquer escrita"
fi

echo
echo "=== 2. plan nao escreve nada ==="
SAIDA=$($PUB plan $COMUM --release nova --bundle-sha "$SHA_NOVA" --previous atual 2>&1)
if [ "$(ls -1 "$DROPINS" | wc -l)" -eq 0 ] && printf '%s' "$SAIDA" | grep -q 'PLANO'; then
  ok "plan mostra o drop-in e nao cria arquivo"
else
  falha "plan escreveu algo ou nao mostrou o plano"
fi

echo
echo "=== 3. apply com hash certo ativa ==="
if $PUB apply $COMUM --release nova --bundle-sha "$SHA_NOVA" --previous atual --execute >/dev/null 2>&1; then
  N=$(ls -1 "$DROPINS" | wc -l)
  if [ "$N" -eq 1 ] && grep -q "releases/nova" "$DROPINS"/*.conf 2>/dev/null; then
    ok "apply --execute cria o drop-in da release pedida"
  else
    falha "drop-in ausente ou com release errada"
  fi
else
  falha "apply --execute falhou"
fi

echo
echo "=== 4. apply com hash errado nao toca em nada ==="
ANTES=$(ls -1 "$DROPINS" | wc -l)
if $PUB apply $COMUM --release nova --bundle-sha "$SHA_ERRADA" --previous atual --execute >/dev/null 2>&1; then
  falha "apply com hash errado deveria falhar"
else
  DEPOIS=$(ls -1 "$DROPINS" | wc -l)
  if [ "$ANTES" -eq "$DEPOIS" ]; then
    ok "apply com hash errado falha sem mexer nos drop-ins"
  else
    falha "apply com hash errado alterou drop-ins"
  fi
fi

echo
echo "=== 5. rollback ==="
if $PUB rollback --dropin "$DROPINS/$(ls -1 "$DROPINS" | head -1)" --health http://x/health --execute >/dev/null 2>&1; then
  if [ "$(ls -1 "$DROPINS" | wc -l)" -eq 0 ]; then
    ok "rollback remove o drop-in"
  else
    falha "rollback deixou drop-in"
  fi
else
  falha "rollback falhou"
fi

echo
echo "======================================"
echo "PASS: $PASS   FALHA: $FAIL"
[ "$FAIL" -eq 0 ] || exit 1
