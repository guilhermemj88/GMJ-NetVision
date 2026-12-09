#!/usr/bin/env bash
# Aplica as regras de alarme recomendadas em uma instalacao GMJ-NetVision.
#
# Uso (no servidor, como root):
#   bash tools/alarm-rules/apply.sh [caminho-do-.env]
#
# Le DATABASE_URL do .env, mostra o estado antes, aplica o SQL idempotente e
# mostra o estado depois. Nao reinicia servico: o motor rele as regras a cada ciclo.
set -eu

ENV_FILE="${1:-/opt/GMJ-NetVision/.env}"
SQL_FILE="$(cd "$(dirname "$0")" && pwd)/provision-alarm-rules.sql"

[ -r "$ENV_FILE" ] || { echo "sem acesso a $ENV_FILE" >&2; exit 1; }
[ -r "$SQL_FILE" ] || { echo "SQL ausente: $SQL_FILE" >&2; exit 1; }

# psql nao aceita os parametros de query do Prisma (?schema=public&...)
DB=$(grep -m1 '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2- | tr -d '\r' | sed 's/^"//;s/"$//' | sed 's/?.*//')
[ -n "$DB" ] || { echo "DATABASE_URL vazia em $ENV_FILE" >&2; exit 1; }

estado() {
  psql "$DB" -tAc 'SELECT count(*) FROM "AlarmRule"' | tr -d ' ' | sed 's/^/total de regras: /'
  psql "$DB" -tAc 'SELECT type::text || chr(32) || chr(124) || chr(32) || severity::text || chr(32) || chr(124) || chr(32) || enabled::text || chr(32) || chr(124) || chr(32) || coalesce("managedKey", chr(109)||chr(97)||chr(110)||chr(117)||chr(97)||chr(108)) FROM "AlarmRule" ORDER BY type'
}

echo "== estado antes =="
estado

echo
echo "== aplicando =="
psql "$DB" -v ON_ERROR_STOP=1 -f "$SQL_FILE"

echo
echo "== estado depois =="
estado

echo
echo "O motor rele as regras a cada ciclo; nao e necessario reiniciar."
