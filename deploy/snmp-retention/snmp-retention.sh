#!/usr/bin/env bash
# Wrapper do CLI de retencao SNMP. Roda a release apontada por "current" (ou a que contem este script).
# SEGURANCA: le SOMENTE a variavel DATABASE_URL (do ambiente ou do arquivo RETENTION_ENV_FILE); nunca a imprime.
set -euo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
REL=$(cd "$HERE/../.." && pwd)
ENV_FILE=${RETENTION_ENV_FILE:-/etc/netvision-snmp-retention/retention.env}
if [ -z "${DATABASE_URL:-}" ] && [ -r "$ENV_FILE" ]; then
  url=$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r')
  url=${url%\"}; url=${url#\"}; url=${url%\'}; url=${url#\'}
  export DATABASE_URL="$url"
fi
[ -n "${DATABASE_URL:-}" ] || { echo "ERRO: DATABASE_URL ausente (defina em $ENV_FILE, modo 0600)"; exit 2; }
cd "$REL/apps/api"   # o Prisma procura o motor em ./src/generated/prisma relativo ao diretorio de trabalho (como a API: WorkingDirectory=apps/api)
exec nice -n 19 ionice -c3 node dist/snmp-retention-main.cjs "$@"
