#!/bin/bash
# Etapa 1 — instalar e ativar a API com o patch de alarmes. BLOQUEADA ate existir o tarball.
#
#   bash 30-api.sh check    --stage <dir>              somente leitura
#   bash 30-api.sh install  --stage <dir> [--execute]  extrai AO LADO da atual, sem restart
#   bash 30-api.sh activate [--execute]                drop-in de 60 z's + restart, com rollback automatico
#   bash 30-api.sh rollback [--execute]                remove o drop-in: volta a e0f19d19
#   bash 30-api.sh verify                              somente leitura
#
# Segue o padrao do script oficial da IMPLANTAR (93-juniper-notify-release.sh):
# release nova ao lado -> drop-in com mais um 'z' -> restart -> volta automatica se reprovar.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

CMD=${1:-}; shift || true
STAGE=""; EXEC=0; REL=""
while [ $# -gt 0 ]; do case "$1" in
  --stage) STAGE=$2; shift 2;;
  --release) REL=$2; shift 2;;
  --execute) EXEC=1; shift;;
  *) echo "argumento desconhecido: $1" >&2; exit 2;;
esac; done

[ "$(id -u)" = 0 ] || { echo "ERRO: exige root" >&2; exit 1; }

REL_BASE=/opt/netvision-auto-activate/releases
SD=/etc/systemd/system
D="$SD/netvision-api.service.d"
ATUAL_SHA=alarm-mcp-53a7e646bfb9
ATUAL_REL="$REL_BASE/$ATUAL_SHA"
HEALTH=http://127.0.0.1:3333/health
NOVO_DROPIN=$(printf 'z%.0s' $(seq 1 61))-alarm-lifecycle.conf
DROPIN_PATH="$D/$NOVO_DROPIN"
MIN_FREE=$((5*1024*1024*1024))

z() { printf 'z%.0s' $(seq 1 "$1"); }
http() { curl -s -m 8 -o /dev/null -w '%{http_code}' "$1"; }
wait_http() { local i; for i in $(seq 1 "${HEALTH_WAIT:-90}"); do [ "$(http "$1")" = 200 ] && return 0; sleep 1; done; return 1; }
sha() { sha256sum "$1" 2>/dev/null | cut -c1-64; }
step() { echo "   -> $*"; }

estado() {
  echo "ExecStart efetivo : $(systemctl show netvision-api -p ExecStart --no-pager | grep -oE "$REL_BASE/[a-f0-9]+" | head -1)"
  echo "processo real     : $(tr '\0' ' ' < /proc/$(systemctl show netvision-api -p MainPID --value)/cmdline 2>/dev/null | grep -oE "$REL_BASE/[a-f0-9]+" | head -1)"
  echo "health            : $(http "$HEALTH")"
  echo "drop-in vencedor  : $(ls -1 "$D" | sort | grep -v '\.disabled$' | tail -1)"
  echo "drop-ins na API   : $(ls -1 "$D" | wc -l)"
  echo "release atual     : $( [ -d "$ATUAL_REL" ] && echo presente || echo AUSENTE )"
  echo "espaco livre      : $(df -B1 /opt | awk 'NR==2{printf "%.0f MiB", $4/1048576}')"
}

case "$CMD" in
check)
  [ -n "$STAGE" ] || { echo "uso: check --stage <dir>" >&2; exit 2; }
  echo "=== check do staging ==="
  ok=0
  [ -f "$STAGE/release.env.sh" ] && { step "release.env.sh presente"; ok=1; } || step "FALTA release.env.sh"
  PKG=$(ls -1 "$STAGE"/netvision-single-pilot-api-*.tar.gz 2>/dev/null | head -1)
  [ -n "$PKG" ] && step "tarball: $(basename "$PKG") ($(du -h "$PKG" | cut -f1))" || { step "FALTA tarball"; ok=0; }
  if [ -f "$STAGE/SHA256SUMS.txt" ] && [ -n "$PKG" ]; then
    ESP=$(grep -F "$(basename "$PKG")" "$STAGE/SHA256SUMS.txt" | awk '{print $1}')
    GOT=$(sha "$PKG")
    [ "$ESP" = "$GOT" ] && step "sha256 do tarball confere" || { step "sha256 DIVERGE (esperado $ESP)"; ok=0; }
  fi
  if [ -n "$PKG" ]; then
    N=$(tar tzf "$PKG" 2>/dev/null | grep -c 'apps/api/dist/server.cjs')
    [ "$N" -ge 1 ] && step "tarball contem apps/api/dist/server.cjs" || { step "tarball SEM o bundle"; ok=0; }
    if tar tzf "$PKG" 2>/dev/null | grep -q 'apps/api/src/alarm-routes.ts'; then
      step "tarball traz FONTES (buildavel no servidor)"
    else
      step "tarball e somente build (esperado: veio do montar-staging.py)"
    fi
  fi
  FREE=$(df -B1 /opt | awk 'NR==2{print $4}')
  [ "$FREE" -ge "$MIN_FREE" ] && step "espaco >= 5 GiB" || { step "espaco INSUFICIENTE"; ok=0; }
  echo
  estado
  [ "$ok" = 1 ] || { echo; echo "NO-GO no staging"; exit 1; }
  echo; echo "GO no staging"
  ;;

install)
  [ -n "$STAGE" ] || { echo "uso: install --stage <dir>" >&2; exit 2; }
  PKG=$(ls -1 "$STAGE"/netvision-single-pilot-api-*.tar.gz 2>/dev/null | head -1)
  [ -n "$PKG" ] || { echo "ERRO: sem tarball em $STAGE" >&2; exit 1; }
  NEW_SHA=$(tar xzf "$PKG" -O ./SOURCE_SHA 2>/dev/null | tr -d '\r\n')
  [ -n "$NEW_SHA" ] || { echo "ERRO: tarball sem SOURCE_SHA" >&2; exit 1; }
  [ "$NEW_SHA" != "$ATUAL_SHA" ] || { echo "ERRO: o tarball E o release atual" >&2; exit 1; }
  DEST="$REL_BASE/$NEW_SHA"
  echo "release nova: $NEW_SHA"
  echo "destino     : $DEST"
  if [ -d "$DEST" ]; then echo "ja existe (idempotente): nao reextrai"; else
    if [ "$EXEC" -ne 1 ]; then echo; echo "PLANO. --execute para extrair."; exit 0; fi
    mkdir -p "$DEST" && tar xzf "$PKG" -C "$DEST" || { echo "ERRO ao extrair" >&2; exit 1; }
  fi
  [ -f "$DEST/apps/api/dist/server.cjs" ] || { echo "ERRO: bundle ausente apos extrair" >&2; exit 1; }
  node --check "$DEST/apps/api/dist/server.cjs" 2>/dev/null && step "bundle parseia" || step "aviso: nao validei o bundle"
  echo "Nova release INATIVA ao lado da atual. Nenhum servico reiniciado."
  echo "Proximo: bash 30-api.sh activate"
  ;;

activate)
  NEW_SHA="$REL"
  [ -n "$NEW_SHA" ] || { echo "ERRO: informe --release <sha> (a escolha automatica por mtime ja errou uma vez)" >&2; exit 2; }
  [ "$NEW_SHA" != "$ATUAL_SHA" ] || { echo "ERRO: --release igual a release atual" >&2; exit 1; }
  NEW_REL="$REL_BASE/$NEW_SHA"
  [ -d "$NEW_REL" ] || { echo "ERRO: release ausente: $NEW_REL" >&2; exit 1; }
  [ -f "$NEW_REL/apps/api/dist/server.cjs" ] || { echo "ERRO: bundle ausente em $NEW_REL" >&2; exit 1; }
  if [ -n "${ESPERA_BUNDLE:-}" ]; then
    GOT=$(sha "$NEW_REL/apps/api/dist/server.cjs")
    [ "$GOT" = "$ESPERA_BUNDLE" ] || { echo "ERRO: bundle sha256 $GOT != esperado $ESPERA_BUNDLE" >&2; exit 1; }
    step "bundle sha256 confere: $GOT"
  fi
  echo "release atual   : $ATUAL_SHA"
  echo "ativa a release : $NEW_SHA"
  echo "drop-in         : $NOVO_DROPIN"
  echo "--- conteudo ---"
  cat <<EOF
[Service]
# Correcao do ciclo de vida dos alarmes (recuperacao fora do mapa). Remover = retorno a $ATUAL_SHA.
WorkingDirectory=$NEW_REL/apps/api
ExecStart=
ExecStart=/usr/bin/node $NEW_REL/apps/api/dist/server.cjs
EOF
  if [ "$EXEC" -ne 1 ]; then echo; echo "PLANO. --execute para criar o drop-in e reiniciar."; exit 0; fi
  cat > "$DROPIN_PATH" <<EOF
[Service]
# Correcao do ciclo de vida dos alarmes (recuperacao fora do mapa). Remover = retorno a $ATUAL_SHA.
WorkingDirectory=$NEW_REL/apps/api
ExecStart=
ExecStart=/usr/bin/node $NEW_REL/apps/api/dist/server.cjs
EOF
  systemctl daemon-reload || exit 1
  systemctl restart netvision-api || true
  if wait_http "$HEALTH"; then
    step "health 200 apos restart"
    # Prova que o processo REAL e a release pedida — nao basta o drop-in existir.
    RUNNING=$(systemctl show netvision-api -p ExecStart --no-pager | grep -oE "$REL_BASE/[A-Za-z0-9._-]+" | head -1)
    if [ "$RUNNING" = "$REL_BASE/$NEW_SHA" ]; then
      step "ExecStart efetivo confirma $NEW_SHA"
      bash "$0" verify
    else
      echo "REPROVOU: ExecStart efetivo e '$RUNNING', esperado '$REL_BASE/$NEW_SHA'. Revertendo." >&2
      rm -f "$DROPIN_PATH"; systemctl daemon-reload; systemctl restart netvision-api
      wait_http "$HEALTH" && echo "revertido para $ATUAL_SHA" >&2
      exit 1
    fi
  else
    echo "REPROVOU: health nao respondeu 200 em 90s. Revertendo." >&2
    rm -f "$DROPIN_PATH"; systemctl daemon-reload; systemctl restart netvision-api
    wait_http "$HEALTH" && echo "revertido para $ATUAL_SHA" >&2
    exit 1
  fi
  ;;

rollback)
  echo "remove o drop-in de alarmes (se existir)"
  if [ -f "$DROPIN_PATH" ]; then
    if [ "$EXEC" -ne 1 ]; then echo "PLANO: rm $DROPIN_PATH && daemon-reload && restart"; exit 0; fi
    rm -f "$DROPIN_PATH" && systemctl daemon-reload && systemctl restart netvision-api
    wait_http "$HEALTH" && echo "health 200. ExecStart: $(systemctl show netvision-api -p ExecStart --no-pager | grep -oE "$REL_BASE/[a-f0-9]+" | head -1)"
  else
    echo "drop-in ausente: API ja esta na release anterior"
    estado
  fi
  ;;

verify)
  echo "=== verify da API ==="
  echo "health : $(http "$HEALTH")"
  echo
  echo "Rotas autenticadas NAO podem ser testadas sem sessao: o preHandler global da API"
  echo "responde 401 para qualquer /api/* antes do roteamento, com ou sem o patch."
  echo "Os testes funcionais (filtros, :id, alert-center, regras) ficam em:"
  echo "  bash 90-verify.sh"
  echo
  estado
  ;;

*)
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
  ;;
esac
