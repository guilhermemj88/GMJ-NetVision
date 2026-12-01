#!/usr/bin/env bash
# Gera os pacotes candidatos (API e Web) da release Juniper DDoS pelo MESMO processo reprodutivel das releases
# anteriores (imagem fixa por digest, npm ci, build, tar/gzip deterministicos). NADA e enviado nem instalado.
# Uso: gen-pacote.sh api|web <SHA-do-commit-local> [run1|run2]
# Docker: trava /d/netvision-noite/docker.lock, gate de espaco (>=15 GB em C:), container --rm sem volume, labels gmj.*,
# registro em labs/registro.csv, sem prune.
set -euo pipefail
WHAT=${1:?api|web}; SHA=${2:?sha do commit}; RUN=${3:-run1}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$HERE/build
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
IMAGE='node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df'
PROD_API=/c/projetos/artifacts/netvision-auto-all-e7d2450-deploy/candidata-3ed18fe/build-input
WEB_IN=/c/projetos/artifacts/vsi-integracao-prod/release-candidata/web-build-input
GIT_REPO=${GIT_REPO:-/d/netvision-noite/juniper-ddos/src}
LOCK_DIR=/d/netvision-noite/docker.lock
case "$WHAT" in api|web) ;; *) echo "uso: api|web <sha> [run]"; exit 2 ;; esac
[ "$(git -C "$GIT_REPO" rev-parse "$SHA^{commit}")" = "$SHA" ] || { echo "SHA nao confere"; exit 1; }
[ -z "$(git -C "$GIT_REPO" status --porcelain)" ] || { echo "working tree SUJO: o pacote tem de sair de um commit limpo"; exit 1; }
LAB_ID="nvbld-$(date -u +%Y%m%d%H%M%S)-jnp-$WHAT"
reg() { printf '"%s","%s","%s","netvision-implantar","claude-juniper","build reprodutivel release Juniper DDoS (%s)","temporario","%s","%s","%s","gen-pacote.sh","%s","%s"\n' \
  "$(date -u +%FT%TZ)" "$LAB_ID" "$1" "$WHAT" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG"; }
got=0; for i in $(seq 1 "${LOCK_TRIES:-90}"); do mkdir "$LOCK_DIR" 2>/dev/null && { got=1; break; }; sleep 5; done
[ "$got" = 1 ] || { echo "trava do Docker ocupada: nada feito"; exit 75; }
WORK=''
cleanup() {
  [ -n "$WORK" ] && rm -rf "$WORK"
  N=$(docker ps -aq --filter "label=gmj.lab.id=$LAB_ID" | wc -l); V=$(docker volume ls -q --filter "label=gmj.lab.id=$LAB_ID" | wc -l)
  reg LIMPEZA_COMPROVADA "" "containers=$N volumes=$V"; rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT
FREE_GB=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9)
if [ "$FREE_GB" -lt 15 ]; then reg GATE_ESPACO_NEGADO "" "livre=${FREE_GB}"; echo "ESPACO INSUFICIENTE: ${FREE_GB} GB"; exit 1; fi
reg GATE_ESPACO_OK "" "livre=${FREE_GB};minimo=15"
SHORT=${SHA:0:7}; OUT=$ROOT/$WHAT-$SHORT-$RUN; rm -rf "$OUT"; mkdir -p "$OUT/build-input" "$OUT/out"
WORK=$(mktemp -d "$HERE/.work.XXXXXX")
EPOCH=$(git -C "$GIT_REPO" show -s --format=%ct "$SHA")
git -C "$GIT_REPO" archive --format=tar "$SHA" > "$WORK/source.tar"
LOCK=$(git -C "$GIT_REPO" show "$SHA:package-lock.json" | sha256sum | cut -d' ' -f1)
if [ "$WHAT" = api ]; then
  cp "$PROD_API/build.sh" "$WORK/build.sh"
  sed -e "s#preparedApiBase: '[0-9a-f]*'#preparedApiBase: '3ed18fed112189b8dbe1b8012be51bd331cc9c69'#" "$PROD_API/package.mjs" > "$WORK/package.mjs"
else
  cp "$WEB_IN/build.sh" "$WEB_IN/package.mjs" "$WORK/"
fi
ARCHIVE_HASH=$(sha256sum "$WORK/source.tar" | cut -d' ' -f1)
printf '{\n  "epoch": "%s",\n  "archiveHash": "%s",\n  "sha": "%s",\n  "lockfileSha256": "%s"\n}\n' "$EPOCH" "$ARCHIVE_HASH" "$SHA" "$LOCK" > "$WORK/build-input.json"
mkdir -p "$WORK/output"
cp "$WORK/build.sh" "$WORK/package.mjs" "$WORK/build-input.json" "$WORK/source.tar" "$OUT/build-input/"
echo "SHA=$SHA archive=$ARCHIVE_HASH lock=$LOCK epoch=$EPOCH $(date +%T)"
reg CRIADO "container efemero --rm" "imagem=node:24.19.0-bookworm-slim"
MSYS_NO_PATHCONV=1 docker run --rm --name "$LAB_ID" \
  --label gmj.project=netvision-implantar --label gmj.owner=claude-juniper --label "gmj.purpose=build-release-jnp-$WHAT" \
  --label gmj.retention=temporario --label "gmj.lab.id=$LAB_ID" \
  -v "$(cygpath -w "$WORK"):/audit:ro" -v "$(cygpath -w "$WORK/output"):/output" \
  "$IMAGE" bash /audit/build.sh > "$OUT/build.log" 2>&1 && echo "EXIT=0" >> "$OUT/build.log" || { echo "EXIT=1" >> "$OUT/build.log"; tail -30 "$OUT/build.log"; exit 1; }
cp "$WORK/output/"* "$OUT/out/"
cat "$OUT/out/package.sha256"; echo "fim $(date +%T)"
