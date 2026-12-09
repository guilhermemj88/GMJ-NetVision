#!/bin/bash
# Instala a release do pacote de alarmes na SPEEDYWAY.
#
# A SPEEDYWAY nao usa /opt/netvision-auto-activate/releases como a IMPLANTAR.
# Aqui a base e /opt/GMJ-NetVision-releases, o mesmo padrao que a VNT ja usa
# (api-<sha> com drop-in de ExecStart) — assim o rollback fica independente.
#
#   bash instalar.sh check   --stage <dir>                        somente leitura
#   bash instalar.sh install --stage <dir> [--execute]            extrai, nao ativa
#   bash instalar.sh status
#
# A ativacao NAO e feita aqui: quem ativa e o publish-api.sh, com release e
# hash explicitos. Separar as duas coisas e o que permite abortar sem deixar
# o servico em estado incerto.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

CMD=${1:-}; shift || true
STAGE=""; EXEC=0
while [ $# -gt 0 ]; do case "$1" in
  --stage) STAGE=$2; shift 2;;
  --execute) EXEC=1; shift;;
  *) echo "argumento desconhecido: $1" >&2; exit 2;;
esac; done

BASE=${SW_BASE:-/opt/GMJ-NetVision-releases}
ATUAL=/opt/GMJ-NetVision/apps/api/dist
MIN_FREE=$((2*1024*1024*1024))

step() { echo "   -> $*"; }
sha() { sha256sum "$1" 2>/dev/null | cut -c1-64; }

pkg_do_stage() {
  ls -1 "$STAGE"/netvision-speedway-api-*.tar.gz 2>/dev/null | head -1
}

case "$CMD" in
check)
  [ -n "$STAGE" ] || { echo "uso: check --stage <dir>" >&2; exit 2; }
  echo "=== check do staging (SPEEDYWAY) ==="
  ok=1
  PKG=$(pkg_do_stage)
  [ -n "$PKG" ] && step "tarball: $(basename "$PKG") ($(du -h "$PKG" | cut -f1))" || { step "FALTA tarball"; ok=0; }
  if [ -n "$PKG" ]; then
    if [ -f "$STAGE/SHA256SUMS.txt" ]; then
      ESP=$(grep -F "$(basename "$PKG")" "$STAGE/SHA256SUMS.txt" | awk '{print $1}')
      [ "$ESP" = "$(sha "$PKG")" ] && step "sha256 do tarball confere" || { step "sha256 DIVERGE"; ok=0; }
    else
      step "AVISO: sem SHA256SUMS.txt no stage"; ok=0
    fi
    # Lista uma vez: `tar | grep -q` quebra sob pipefail (o grep sai cedo e o tar
    # recebe SIGPIPE), o que reprovaria um tarball valido.
    LISTA=$(tar tzf "$PKG" 2>/dev/null || true)
    case "$LISTA" in
      *./apps/api/dist/server.cjs*) step "tarball contem apps/api/dist/server.cjs" ;;
      *) step "tarball SEM o bundle"; ok=0 ;;
    esac
    case "$LISTA" in
      *./SOURCE_SHA*) step "tarball contem SOURCE_SHA" ;;
      *) step "tarball SEM SOURCE_SHA"; ok=0 ;;
    esac
    n=$(printf '%s\n' "$LISTA" | grep -c 'prisma/migrations/.*\.sql$' || true)
    step "migrations dentro do tarball: $n (esperado 0 — o pacote nao altera schema)"
    [ "$n" -eq 0 ] || ok=0
  fi
  FREE=$(df -B1 "$BASE" 2>/dev/null | awk 'NR==2{print $4}')
  [ -z "${FREE:-}" ] && FREE=$(df -B1 /opt | awk 'NR==2{print $4}')
  [ "${FREE:-0}" -ge "$MIN_FREE" ] && step "espaco >= 2 GiB" || { step "espaco INSUFICIENTE"; ok=0; }
  echo
  echo "  base de releases : $BASE $([ -d "$BASE" ] && echo '(existe)' || echo '(sera criada)')"
  echo "  health atual     : $(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:3333/health 2>/dev/null)"
  echo "  drop-ins da API  : $(ls -1 /etc/systemd/system/netvision-api.service.d 2>/dev/null | wc -l)"
  echo
  [ "$ok" = 1 ] || { echo "NO-GO no staging"; exit 1; }
  echo "GO no staging"
  ;;

install)
  [ -n "$STAGE" ] || { echo "uso: install --stage <dir>" >&2; exit 2; }
  PKG=$(pkg_do_stage)
  [ -n "$PKG" ] || { echo "ERRO: sem tarball em $STAGE" >&2; exit 1; }
  NEW_SHA=$(tar xzf "$PKG" -O ./SOURCE_SHA 2>/dev/null | tr -d '\r\n')
  [ -n "$NEW_SHA" ] || { echo "ERRO: tarball sem SOURCE_SHA" >&2; exit 1; }
  DEST="$BASE/$NEW_SHA"
  echo "release : $NEW_SHA"
  echo "destino : $DEST"
  if [ -d "$DEST" ]; then
    echo "ja existe (idempotente): nao reextrai"
  else
    if [ "$EXEC" -ne 1 ]; then echo; echo "PLANO. --execute para extrair."; exit 0; fi
    mkdir -p "$DEST" || { echo "ERRO: nao consegui criar $DEST" >&2; exit 1; }
    tar xzf "$PKG" -C "$DEST" || { echo "ERRO ao extrair" >&2; exit 1; }
    if [ -f "$DEST/MANIFEST.sha256" ]; then
      ( cd "$DEST" && sha256sum -c MANIFEST.sha256 --quiet ) \
        && step "MANIFEST.sha256 confere" || { echo "ERRO: manifesto nao confere" >&2; exit 1; }
    fi
  fi
  [ -f "$DEST/apps/api/dist/server.cjs" ] || { echo "ERRO: bundle ausente apos extrair" >&2; exit 1; }
  node --check "$DEST/apps/api/dist/server.cjs" && step "bundle parseia" || { echo "ERRO: bundle invalido" >&2; exit 1; }
  step "sha256 do bundle: $(sha "$DEST/apps/api/dist/server.cjs")"
  echo "Release INATIVA em $DEST. Nenhum servico reiniciado."
  echo "Proximo passo (com release e hash explicitos):"
  echo "  bash publish-api.sh apply --base $BASE --release $NEW_SHA \\"
  echo "      --bundle-sha $(sha "$DEST/apps/api/dist/server.cjs") \\"
  echo "      --previous <release-anterior> --execute"
  ;;

baseline)
  # A SPEEDYWAY nao tem release anterior em $BASE: o rollback ficaria indefinido.
  # Este modo congela o dist atual como release, para o primeiro publish ter para
  # onde voltar. Nao reinicia nada e nao altera o servico.
  [ -f "$ATUAL/server.cjs" ] || { echo "ERRO: dist atual ausente em $ATUAL" >&2; exit 1; }
  CUR=$(sha "$ATUAL/server.cjs")
  DEST="$BASE/baseline-$(echo "$CUR" | cut -c1-12)"
  echo "bundle atual : $CUR"
  echo "destino      : $DEST"
  if [ -d "$DEST" ]; then
    echo "baseline ja existe (idempotente): $(cat "$DEST/SOURCE_SHA" 2>/dev/null)"
    exit 0
  fi
  if [ "$EXEC" -ne 1 ]; then echo; echo "PLANO. --execute para gravar a baseline."; exit 0; fi
  mkdir -p "$DEST/apps/api/dist" || exit 1
  cp -a "$ATUAL/server.cjs" "$DEST/apps/api/dist/" || exit 1
  [ -f "$ATUAL/server.cjs.map" ] && cp -a "$ATUAL/server.cjs.map" "$DEST/apps/api/dist/"
  printf 'baseline-%s' "$(echo "$CUR" | cut -c1-12)" > "$DEST/SOURCE_SHA"
  ( cd "$DEST" && find . -type f ! -name 'MANIFEST.sha256' -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256 )
  step "baseline criada com o bundle em producao"
  echo "Rollback desta publicacao deve usar --previous $(cat "$DEST/SOURCE_SHA")"
  ;;

status)
  echo "base de releases : $BASE"
  echo "releases         : $(ls -1 "$BASE" 2>/dev/null | wc -l)"
  echo "ExecStart efetivo: $(systemctl show netvision-api -p ExecStart --no-pager | grep -oE 'argv\[\]=[^;]+' | head -1)"
  echo "health           : $(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:3333/health 2>/dev/null)"
  echo "restarts         : $(systemctl show netvision-api -p NRestarts --value)"
  ;;

*)
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
  ;;
esac
