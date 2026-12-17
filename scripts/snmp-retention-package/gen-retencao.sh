#!/usr/bin/env bash
# Gera os pacotes da retencao SNMP (API completa com o CLI + pacote ENXUTO do CLI) pelo MESMO processo reprodutivel das releases de producao
# (imagem fixa por digest, npm ci, build duplo com comparacao de hash, tar/gzip deterministicos). NADA e enviado nem instalado.
# Uso: gen-retencao.sh <SHA-do-commit-local> [run1]
# POLITICA DOCKER: container efemero (--rm), SEM volume, labels gmj.*, gate de espaco, registro em labs/registro.csv, sem prune.
set -euo pipefail
SHA=${1:?sha do commit}; RUN=${2:-run1}
GIT_REPO=${GIT_REPO:-/c/projetos/GMJ-NetVision-snmp-retencao}
ROOT=${OUT_ROOT:-/c/projetos/artifacts/implantar-integracao/retencao-snmp/build}
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
IMAGE='node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df'
[ "$(git -C "$GIT_REPO" rev-parse "$SHA^{commit}")" = "$SHA" ] || { echo "SHA nao confere"; exit 1; }
[ -z "$(git -C "$GIT_REPO" status --porcelain)" ] || { echo "working tree SUJO: o pacote tem de sair de um commit limpo"; exit 1; }
LAB_ID="nvbld-$(date -u +%Y%m%d%H%M%S)-ret"
reg() { printf '"%s","%s","%s","netvision-implantar","claude-integracao","build reprodutivel retencao SNMP","temporario","%s","%s","%s","gen-retencao.sh","%s","%s"\n' \
  "$(date -u +%FT%TZ)" "$LAB_ID" "$1" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG"; }
FREE_GB=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9); EST_GB=3; RESERVA_GB=15
if [ "$FREE_GB" -lt $((EST_GB+RESERVA_GB)) ]; then reg GATE_ESPACO_NEGADO "" "livre=${FREE_GB}"; echo "ESPACO INSUFICIENTE"; exit 1; fi
reg GATE_ESPACO_OK "" "livre=${FREE_GB};estimado=${EST_GB};reserva=${RESERVA_GB}"
SHORT=${SHA:0:7}; OUT=$ROOT/ret-$SHORT-$RUN; rm -rf "$OUT"; mkdir -p "$OUT/build-input" "$OUT/out"
WORK=$(mktemp -d)
cleanup() { rm -rf "$WORK"; N=$(docker ps -aq --filter "label=gmj.lab.id=$LAB_ID" | wc -l); V=$(docker volume ls -q --filter "label=gmj.lab.id=$LAB_ID" | wc -l); reg LIMPEZA_COMPROVADA "" "containers=$N volumes=$V"; }
trap cleanup EXIT
EPOCH=$(git -C "$GIT_REPO" show -s --format=%ct "$SHA")
git -C "$GIT_REPO" archive --format=tar "$SHA" > "$WORK/source.tar"
LOCK=$(git -C "$GIT_REPO" show "$SHA:package-lock.json" | sha256sum | cut -d' ' -f1)
git -C "$GIT_REPO" show "$SHA:scripts/snmp-retention-package/build.sh" > "$WORK/build.sh"
git -C "$GIT_REPO" show "$SHA:scripts/snmp-retention-package/package.mjs" > "$WORK/package.mjs"
ARCHIVE_HASH=$(sha256sum "$WORK/source.tar" | cut -d' ' -f1)
printf '{\n  "epoch": "%s",\n  "archiveHash": "%s",\n  "sha": "%s",\n  "lockfileSha256": "%s"\n}\n' "$EPOCH" "$ARCHIVE_HASH" "$SHA" "$LOCK" > "$WORK/build-input.json"
mkdir -p "$WORK/output"
cp "$WORK/build.sh" "$WORK/package.mjs" "$WORK/build-input.json" "$WORK/source.tar" "$OUT/build-input/"
echo "SHA=$SHA archive=$ARCHIVE_HASH lock=$LOCK epoch=$EPOCH"
reg CRIADO "container efemero --rm" "imagem=node:24.19.0-bookworm-slim"
MSYS_NO_PATHCONV=1 docker run --rm --name "$LAB_ID" \
  --label gmj.project=netvision-implantar --label gmj.owner=claude-integracao --label "gmj.purpose=build-release-retencao-snmp" \
  --label gmj.retention=temporario --label "gmj.lab.id=$LAB_ID" \
  -v "$(cygpath -w "$WORK"):/audit:ro" -v "$(cygpath -w "$WORK/output"):/output" \
  "$IMAGE" bash /audit/build.sh > "$OUT/build.log" 2>&1 && echo "EXIT=0" >> "$OUT/build.log" || { echo "EXIT=1" >> "$OUT/build.log"; tail -30 "$OUT/build.log"; exit 1; }
cp "$WORK/output/"* "$OUT/out/"
tail -4 "$OUT/build.log"; ls -la "$OUT/out"
