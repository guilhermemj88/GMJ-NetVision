#!/usr/bin/env bash
# Validação offline do backport VNT. NÃO toca em produção, systemd, banco ou equipamentos.
set -euo pipefail

SRC_TAR="${1:?uso: validate-candidate.sh <vnt-backport-src.tar.gz> <patch> <esbuild> [saida.cjs]}"
PATCH="${2:?patch}"
ESBUILD="${3:?esbuild}"
OUT="${4:-/tmp/vnt-pppoe-candidate.cjs}"
WORK="$(mktemp -d /tmp/vnt-pppoe-validate.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

tar -xzf "$SRC_TAR" -C "$WORK"
(cd "$WORK" && git apply "$PATCH")
(
  cd "$WORK"
  "$ESBUILD" src/server.ts --bundle --platform=node --format=cjs --target=node24 \
    --packages=external --alias:@gmj/shared=./packages/shared/src/index.ts \
    --outfile="$OUT" >/dev/null
)
node --check "$OUT"
echo "bundle=$OUT bytes=$(wc -c < "$OUT")"
