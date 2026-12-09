#!/bin/bash
# publish-api.sh — publicador de release da API, valido para as tres operadoras.
#
#   bash deploy/publish-api.sh plan     --release SHA --bundle-sha SHA256
#   bash deploy/publish-api.sh apply    --release SHA --bundle-sha SHA256 [--execute]
#   bash deploy/publish-api.sh rollback --dropin CAMINHO [--execute]
#   bash deploy/publish-api.sh status
#
# Nada e inferido: a release, o hash do bundle e a release anterior sao sempre
# informados (por flag ou variavel de ambiente). Nao existe "peca a mais nova".
#
# Variaveis de ambiente (usadas quando a flag nao vem):
#   RS_BASE        base de releases            (padrao /opt/netvision-auto-activate/releases)
#   RS_PREVIOUS    release para onde o rollback volta
#   RS_DROPIN_DIR  diretorio de drop-ins       (padrao /etc/systemd/system/netvision-api.service.d)
#   RS_DROPIN_LEVEL nivel de z do drop-in      (padrao 61)
#   RS_HEALTH      URL de health               (padrao http://127.0.0.1:3333/health)
#
# Perfis por operadora (apenas valores, nenhuma regra diferente):
#   IMPLANTAR  RS_BASE=/opt/netvision-auto-activate/releases
#   SPEEDYWAY  publica por checkout em /opt/GMJ-NetVision (ver docs/ALARM-CENTER-PACKAGE.md);
#              o modo releases nao existe la — use o manifesto da matriz de compatibilidade
#   VNT        idem SPEEDYWAY, com build proprio
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

AQUI=$(cd "$(dirname "$0")" && pwd)
[ -f "$AQUI/lib/release-selector.sh" ] || {
  echo "ERRO: biblioteca ausente em $AQUI/lib/release-selector.sh" >&2
  exit 1
}
# shellcheck source=lib/release-selector.sh
. "$AQUI/lib/release-selector.sh"

CMD=${1:-}; shift || true

BASE=${RS_BASE:-/opt/netvision-auto-activate/releases}
PREVIOUS=${RS_PREVIOUS:-}
DROPIN_DIR=${RS_DROPIN_DIR:-/etc/systemd/system/netvision-api.service.d}
NIVEL=${RS_DROPIN_LEVEL:-61}
HEALTH=${RS_HEALTH:-http://127.0.0.1:3333/health}
RELEASE=""; BUNDLE=""; DROPIN=""; EXEC=0

while [ $# -gt 0 ]; do case "$1" in
  --release) RELEASE=$2; shift 2;;
  --bundle-sha) BUNDLE=$2; shift 2;;
  --previous) PREVIOUS=$2; shift 2;;
  --dropin) DROPIN=$2; shift 2;;
  --base) BASE=$2; shift 2;;
  --dropin-dir) DROPIN_DIR=$2; shift 2;;
  --dropin-level) NIVEL=$2; shift 2;;
  --health) HEALTH=$2; shift 2;;
  --execute) EXEC=1; shift;;
  *) echo "argumento desconhecido: $1" >&2; exit 2;;
esac; done

case "$CMD" in
plan|apply)
  [ "$CMD" = "apply" ] || EXEC=0
  rs_activate --base "$BASE" --release "$RELEASE" --bundle-sha "$BUNDLE" \
              --previous "$PREVIOUS" --dropin-dir "$DROPIN_DIR" \
              --dropin-level "$NIVEL" --health "$HEALTH" \
              $([ "$EXEC" -eq 1 ] && echo --execute)
  ;;
rollback)
  rs_rollback "$DROPIN" "$HEALTH" "$EXEC"
  ;;
status)
  echo "base de releases : $BASE"
  # grep -m1 (nao `| head -1`): sob pipefail o head fecha o pipe e o grep leva SIGPIPE.
  echo "release ativa    : $(systemctl show netvision-api -p ExecStart --no-pager | grep -m1 -oE "$BASE/[A-Za-z0-9._-]+" || true)"
  echo "drop-in vencedor : $(ls -1 "$DROPIN_DIR" 2>/dev/null | sort | grep -v '\.disabled$' | tail -1)"
  echo "drop-ins         : $(ls -1 "$DROPIN_DIR" 2>/dev/null | wc -l)"
  echo "health           : $(rs_http_code "$HEALTH")"
  echo "restarts         : $(systemctl show netvision-api -p NRestarts --value)"
  ;;
*)
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
  ;;
esac
