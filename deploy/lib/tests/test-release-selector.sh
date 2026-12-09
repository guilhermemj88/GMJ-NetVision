#!/bin/bash
# Testes do release-selector. Nao toca no systemd real: usa mocks.
#
#   bash deploy/lib/tests/test-release-selector.sh
#
# Cobre, entre outros, o INCIDENTE DE 2026-12-09: o publicador escolhia a release
# por mtime e o tar preserva o mtime do diretorio de origem, entao a release nova
# ficou "mais antiga" que a atual e outra release foi ativada.
set -uo pipefail
export LC_ALL=C

AQUI=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../release-selector.sh
. "$AQUI/../release-selector.sh"

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf 'PASS  %s\n' "$1"; }
falha(){ FAIL=$((FAIL+1)); printf 'FALHA %s\n' "$1"; }
espera_falha() { if "$@" >/dev/null 2>&1; then falha "$DESC (deveria falhar)"; else ok "$DESC"; fi; }
espera_ok()    { if "$@" >/dev/null 2>&1; then ok "$DESC"; else falha "$DESC (deveria passar)"; fi; }

SB=$(mktemp -d)
trap 'rm -rf "$SB"' EXIT

# O bit de execucao nao sobrevive a um checkout no Windows; garante aqui para o
# teste rodar igual em qualquer clone.
chmod +x "$AQUI/mock-systemctl" "$AQUI/mock-curl" 2>/dev/null || true

export RS_SYSTEMCTL="$AQUI/mock-systemctl"
export RS_CURL="$AQUI/mock-curl"
export RS_MOCK_DIR="$SB/mock"
export RS_HEALTH_WAIT=2
mkdir -p "$RS_MOCK_DIR"
: > "$RS_MOCK_DIR/calls.log"

RELS="$SB/releases"
mkdir -p "$RELS"

# Reproducao fiel do incidente de 2026-12-09:
#  - release ATUAL e release ERRADA com o MESMO mtime (02/12 21:01)
#  - release NOVA com mtime ANTIGO, porque o tar preservou o mtime de origem
#  - `ls -1t` desempata pela ordem do diretorio e escolhe a ERRADA
mkdir -p "$RELS/alarm-lifecycle-d4cacfff67dc/apps/api/dist"
printf 'bundle novo\n' > "$RELS/alarm-lifecycle-d4cacfff67dc/apps/api/dist/server.cjs"
touch -d '2026-10-01 12:00:00' "$RELS/alarm-lifecycle-d4cacfff67dc"

mkdir -p "$RELS/alarm-mcp-53a7e646bfb9/apps/api/dist"
printf 'bundle atual\n' > "$RELS/alarm-mcp-53a7e646bfb9/apps/api/dist/server.cjs"
touch -d '2026-12-02 21:01:00' "$RELS/alarm-mcp-53a7e646bfb9"

mkdir -p "$RELS/e0f19d19b084c8d80715d1db3544ae0b77f173a0/apps/api/dist"
printf 'bundle errado\n' > "$RELS/e0f19d19b084c8d80715d1db3544ae0b77f173a0/apps/api/dist/server.cjs"
touch -d '2026-12-02 21:01:00' "$RELS/e0f19d19b084c8d80715d1db3544ae0b77f173a0"

mkdir -p "$RELS/quebrada/apps/api/dist"
printf 'outro conteudo\n' > "$RELS/quebrada/apps/api/dist/server.cjs"
touch -d '2026-09-01 00:00:00' "$RELS/quebrada"
mkdir -p "$RELS/vazia/apps/api"
touch -d '2026-09-01 00:00:00' "$RELS/vazia"

# o hash que o publicador REALMENTE tem de conferir e o do bundle desta release
BUNDLE_SHA=$(sha256sum "$RELS/alarm-lifecycle-d4cacfff67dc/apps/api/dist/server.cjs" | cut -c1-64)
OUTRO_SHA=$(sha256sum "$RELS/e0f19d19b084c8d80715d1db3544ae0b77f173a0/apps/api/dist/server.cjs" | cut -c1-64)

DROPINS="$SB/systemd/netvision-api.service.d"
mkdir -p "$DROPINS"

printf '%s' "argv[]=/usr/bin/node /opt/releases/alarm-mcp-53a7e646bfb9/apps/api/dist/server.cjs ;" \
  > "$RS_MOCK_DIR/execstart.txt"
printf '%s' "argv[]=/usr/bin/node /opt/releases/alarm-mcp-53a7e646bfb9/apps/api/dist/server.cjs ;" \
  > "$RS_MOCK_DIR/wrong_execstart.txt"

echo "=== 1. incidente: selecao por mtime escolhe a release errada ==="
# a funcao legada que causou o incidente, reproduzida de proposito
legacy_select_by_mtime() {
  local base=$1 atual=$2
  ls -1t "$base" | while read -r s; do [ "$s" != "$atual" ] && echo "$s" && break; done
}
ESCOLHA_LEGADA=$(legacy_select_by_mtime "$RELS" alarm-mcp-53a7e646bfb9)
if [ "$ESCOLHA_LEGADA" = "alarm-lifecycle-d4cacfff67dc" ]; then
  falha "legado por mtime escolheu a release certa (o teste nao reproduziu o incidente)"
elif [ -n "$ESCOLHA_LEGADA" ] && [ "$ESCOLHA_LEGADA" != "alarm-mcp-53a7e646bfb9" ]; then
  ok "legado por mtime escolhe a release ERRADA ('$ESCOLHA_LEGADA') — incidente reproduzido"
else
  falha "legado por mtime nao escolheu nada (teste mal montado)"
fi
DESC="API nova resolve a release PEDIDA, nao a mais recente"
if [ "$(rs_resolve_release "$RELS" alarm-lifecycle-d4cacfff67dc)" = "$RELS/alarm-lifecycle-d4cacfff67dc" ]; then
  ok "$DESC"
else
  falha "$DESC"
fi

echo
echo "=== 2. release explicita e obrigatoria ==="
DESC="release vazia e recusada (nunca 'escolha sozinho')"
espera_falha rs_resolve_release "$RELS" ""
DESC="release com barra e recusada (path traversal)"
espera_falha rs_resolve_release "$RELS" "../etc"
DESC="release inexistente e recusada"
espera_falha rs_resolve_release "$RELS" "nao-existe"
DESC="release sem bundle e recusada"
espera_falha rs_resolve_release "$RELS" "vazia"
DESC="release valida e aceita"
espera_ok rs_resolve_release "$RELS" "alarm-lifecycle-d4cacfff67dc"

echo
echo "=== 3. hash do bundle antes de ativar ==="
DESC="hash correto passa"
espera_ok rs_assert_bundle_sha "$RELS/alarm-lifecycle-d4cacfff67dc" "$BUNDLE_SHA"
DESC="hash divergente falha"
espera_falha rs_assert_bundle_sha "$RELS/alarm-lifecycle-d4cacfff67dc" "$OUTRO_SHA"
DESC="hash ausente falha (nao da para 'conferir depois')"
espera_falha rs_assert_bundle_sha "$RELS/alarm-lifecycle-d4cacfff67dc" ""

echo
echo "=== 4. ativacao com prova de ExecStart ==="
DESC="activate sem --previous falha"
espera_falha rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
  --bundle-sha "$BUNDLE_SHA" --dropin-dir "$DROPINS" --health http://x/health --execute
DESC="activate com previous == release falha"
espera_falha rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
  --bundle-sha "$BUNDLE_SHA" --previous alarm-lifecycle-d4cacfff67dc \
  --dropin-dir "$DROPINS" --health http://x/health --execute
DESC="activate com previous inexistente falha"
espera_falha rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
  --bundle-sha "$BUNDLE_SHA" --previous nao-existe \
  --dropin-dir "$DROPINS" --health http://x/health --execute

DESTINO_ESPERADO="$DROPINS/$(rs_dropin_name 61)"
printf '%s' "argv[]=/usr/bin/node $RELS/alarm-lifecycle-d4cacfff67dc/apps/api/dist/server.cjs ;" \
  > "$RS_MOCK_DIR/pending.txt"
: > "$RS_MOCK_DIR/calls.log"
DESC="activate feliz: escreve drop-in, health 200 e ExecStart confere"
if rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
     --bundle-sha "$BUNDLE_SHA" --previous alarm-mcp-53a7e646bfb9 \
     --dropin-dir "$DROPINS" --health http://x/health --execute >/dev/null 2>&1; then
  if [ -f "$DESTINO_ESPERADO" ] && grep -q "alarm-lifecycle-d4cacfff67dc" "$DESTINO_ESPERADO" \
     && grep -q "alarm-mcp-53a7e646bfb9" "$DESTINO_ESPERADO"; then
    ok "$DESC"
  else
    falha "$DESC (drop-in ausente ou sem a release/anterior)"
  fi
else
  falha "$DESC"
fi
rm -f "$DESTINO_ESPERADO"

echo
echo "=== 5. falha depois de ativar reverte (rollback automatico) ==="
export RS_MOCK_FAIL_EXECSTART=1
DESC="ExecStart divergente reprova e remove o drop-in"
if rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
     --bundle-sha "$BUNDLE_SHA" --previous alarm-mcp-53a7e646bfb9 \
     --dropin-dir "$DROPINS" --health http://x/health --execute >/dev/null 2>&1; then
  falha "$DESC (deveria falhar)"
else
  if [ -f "$DESTINO_ESPERADO" ]; then
    falha "$DESC (drop-in ficou para tras)"
  else
    ok "$DESC"
  fi
fi
unset RS_MOCK_FAIL_EXECSTART

export RS_MOCK_HEALTH=000
DESC="health != 200 reprova e remove o drop-in"
if rs_activate --base "$RELS" --release alarm-lifecycle-d4cacfff67dc \
     --bundle-sha "$BUNDLE_SHA" --previous alarm-mcp-53a7e646bfb9 \
     --dropin-dir "$DROPINS" --health http://x/health --execute >/dev/null 2>&1; then
  falha "$DESC (deveria falhar)"
else
  if [ -f "$DESTINO_ESPERADO" ]; then
    falha "$DESC (drop-in ficou para tras)"
  else
    ok "$DESC"
  fi
fi
export RS_MOCK_HEALTH=200

echo
echo "=== 6. rollback manual ==="
printf '%s\n' "[Service]" "WorkingDirectory=$RELS/alarm-lifecycle-d4cacfff67dc/apps/api" > "$DESTINO_ESPERADO"
printf '%s' "argv[]=/usr/bin/node $RELS/alarm-mcp-53a7e646bfb9/apps/api/dist/server.cjs ;" \
  > "$RS_MOCK_DIR/pending.txt"
DESC="rollback remove o drop-in e health volta a 200"
if rs_rollback "$DESTINO_ESPERADO" http://x/health 1 >/dev/null 2>&1 && [ ! -f "$DESTINO_ESPERADO" ]; then
  ok "$DESC"
else
  falha "$DESC"
fi
DESC="rollback de drop-in ja ausente e idempotente"
espera_ok rs_rollback "$DESTINO_ESPERADO" http://x/health 1

echo
echo "=== 7. nome do drop-in vence o anterior ==="
N60=$(rs_dropin_name 60); N61=$(rs_dropin_name 61)
if [ "$(printf '%s\n%s\n' "$N60" "$N61" | sort | tail -1)" = "$N61" ]; then
  ok "drop-in de 61 z vence o de 60 z na ordem do systemd"
else
  falha "ordem de drop-ins inesperada"
fi

echo
echo "======================================"
echo "PASS: $PASS   FALHA: $FAIL"
[ "$FAIL" -eq 0 ] || exit 1
