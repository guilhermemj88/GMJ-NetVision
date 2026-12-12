#!/usr/bin/env bash
# Guarda de deploy: impede que `prisma migrate deploy` aplique as migrations
# adiadas de PPPoE (sessoes e historico) por acidente.
#
# Nesta etapa, as duas abaixo permanecem PENDENTES de proposito:
#   20261211120000_pppoe_session_inventory  (PppoeSession)
#   20261211130000_pppoe_online_samples     (historico)
#
# Uso, no lugar de `prisma migrate deploy`:
#   tools/pppoe/deploy-guard.sh
#   DATABASE_URL=... tools/pppoe/deploy-guard.sh
#
# A DATABASE_URL e lida do .env do projeto quando nao estiver no ambiente.
# Para a janela futura autorizada de sessoes/historico: ALLOW_DEFERRED_PPPOE=1.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"

DEFERRED=(
  "20261211120000_pppoe_session_inventory"
  "20261211130000_pppoe_online_samples"
)

MIGRATIONS_DIR="${MIGRATIONS_DIR:-$ROOT/apps/api/prisma/migrations}"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"

if [ -z "${DATABASE_URL:-}" ] && [ -f "$ENV_FILE" ]; then
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -n1 | cut -d= -f2- |
    tr -d '\r' | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  export DATABASE_URL
fi

: "${DATABASE_URL:?defina DATABASE_URL do NetVision}"

# psql nao entende os parametros de query do Prisma (?schema=public).
PSQL_URL="${DATABASE_URL%%\?*}"

command -v psql >/dev/null 2>&1 || { echo "psql nao encontrado" >&2; exit 1; }

applied="$(psql "$PSQL_URL" -tAc \
  "SELECT migration_name FROM _prisma_migrations WHERE rolled_back_at IS NULL" 2>/dev/null \
  | sed '/^$/d' | sort)"
pending="$(comm -23 <(find "$MIGRATIONS_DIR" -maxdepth 1 -mindepth 1 -type d -printf '%f\n' | sort) \
  <(printf '%s\n' "$applied" | sed '/^$/d' | sort))"

blocked=0
for m in "${DEFERRED[@]}"; do
  if printf '%s\n' "$pending" | grep -qx "$m"; then
    blocked=1
    echo "ADIADA_PENDENTE $m"
  fi
done

if [ "$blocked" = "1" ] && [ "${ALLOW_DEFERRED_PPPOE:-0}" != "1" ]; then
  echo "Deploy bloqueado: migrations adiadas de PPPoE estao pendentes." >&2
  echo "Use tools/pppoe/migration-autorizada.sh para a migration autorizada." >&2
  echo "Para a janela de sessoes/historico, defina ALLOW_DEFERRED_PPPOE=1." >&2
  exit 3
fi

cd "$ROOT/apps/api"
exec npx prisma migrate deploy "$@"