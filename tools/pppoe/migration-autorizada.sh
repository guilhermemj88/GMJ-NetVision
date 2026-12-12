#!/usr/bin/env bash
# Controle de migrations da publicacao PPPoE ETAPA 1 na IMPLANTAR.
#
# NUNCA usa `prisma migrate deploy`: esse comando aplica TODAS as migrations
# pendentes, na ordem, e nesta release as duas migrations proibidas
# (PppoeSession / PppoeOnlineSample) vem imediatamente ANTES da autorizada.
#
# Modos:
#   ./migration-autorizada.sh --check   # somente leitura: diff pasta x banco
#   CONFIRM=20261212100000_pppoe_device_role ./migration-autorizada.sh --apply
#
# --apply aplica SOMENTE o migration.sql autorizado, em uma unica transacao,
# e registra a linha em _prisma_migrations com o checksum SHA-256 do arquivo.
# A ordem e o historico existentes nao sao alterados; nenhuma outra migration
# e aplicada. Nada e executado sem CONFIRM exato.

set -euo pipefail

AUTHORIZED="20261212100000_pppoe_device_role"
FORBIDDEN=(
  "20261211120000_pppoe_session_inventory"   # PppoeSession  (proibida)
  "20261211130000_pppoe_online_samples"      # serie historica (proibida)
)

MIGRATIONS_DIR="${MIGRATIONS_DIR:-$(cd "$(dirname "$0")/../.." && pwd)/apps/api/prisma/migrations}"
MODE="${1:---check}"

readonly ENV_FILE="${ENV_FILE:-$(cd "$(dirname "$0")/../.." && pwd)/.env}"

# O serviço carrega a DATABASE_URL do .env; aqui ela também é aceita por arquivo
# para o operador não precisar repetir a string (que contém senha) no histórico.
if [ -z "${DATABASE_URL:-}" ] && [ -f "$ENV_FILE" ]; then
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -n1 | cut -d= -f2- |
    tr -d '\r' | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  export DATABASE_URL
fi

: "${DATABASE_URL:?defina DATABASE_URL do NetVision (somente leitura em --check)}"

# psql não entende os parâmetros de query do Prisma (`?schema=public`): a URL
# sem query vai para o psql e a original continua valendo para o Prisma.
PSQL_URL="${DATABASE_URL%%\?*}"

command -v psql >/dev/null 2>&1 || { echo "psql nao encontrado" >&2; exit 1; }

local_migrations() {
  find "$MIGRATIONS_DIR" -maxdepth 1 -mindepth 1 -type d -printf '%f\n' | sort
}

applied_migrations() {
  psql "$PSQL_URL" -tAc \
    "SELECT migration_name FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name"
}

print_state() {
  local applied
  applied="$(applied_migrations 2>/dev/null || true)"

  echo "== migrations na pasta da release =="
  local_migrations
  echo
  echo "== aplicadas na IMPLANTAR =="
  if [ -z "$applied" ]; then
    echo "(nenhuma aplicada, ou banco inacessivel/sem _prisma_migrations)"
  else
    printf '%s\n' "$applied"
  fi
  echo
  echo "== pendencias (pasta - banco) =="
  comm -23 <(local_migrations) <(printf '%s\n' "$applied" | sed '/^$/d' | sort) | sed 's/^/PENDENTE  /'
  echo
  echo "== aplicadas que nao existem na pasta (drift) =="
  comm -13 <(local_migrations) <(printf '%s\n' "$applied" | sed '/^$/d' | sort) | sed 's/^/DRIFT     /'
  echo
  echo "== autorizada nesta etapa =="
  echo "APLICAVEL $AUTHORIZED"
  echo "== proibidas nesta etapa =="
  for m in "${FORBIDDEN[@]}"; do echo "BLOQUEADA $m"; done
}

case "$MODE" in
  --check)
    print_state
    echo
    echo "--check: nenhuma alteracao feita."
    ;;

  --apply)
    if [ "${CONFIRM:-}" != "$AUTHORIZED" ]; then
      echo "Recusado: defina CONFIRM=$AUTHORIZED para aplicar." >&2
      exit 2
    fi

    migration_sql="$MIGRATIONS_DIR/$AUTHORIZED/migration.sql"
    [ -f "$migration_sql" ] || { echo "migration.sql nao encontrado: $migration_sql" >&2; exit 3; }

    already="$(psql "$PSQL_URL" -tAc \
      "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '$AUTHORIZED' AND rolled_back_at IS NULL")"
    if [ "$already" != "0" ]; then
      echo "Recusado: $AUTHORIZED ja esta aplicada." >&2
      exit 4
    fi

    # Guarda extra: se alguma migration proibida ja estiver aplicada, o estado
    # nao e o esperado para esta janela.
    for m in "${FORBIDDEN[@]}"; do
      applied="$(psql "$PSQL_URL" -tAc \
        "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '$m' AND rolled_back_at IS NULL")"
      if [ "$applied" != "0" ]; then
        echo "Recusado: $m consta como aplicada; revisar o estado antes de continuar." >&2
        exit 5
      fi
    done

    checksum="$(sha256sum "$migration_sql" | awk '{print $1}')"

    echo "Aplicando SOMENTE $AUTHORIZED (checksum $checksum)..."
    # Um unico arquivo temporario = migration.sql + registro da migration.
    # -1 envolve tudo em uma transacao: DDL e registro entram juntos ou nada entra.
    tmp_sql="$(mktemp)"
    trap 'rm -f "$tmp_sql"' EXIT
    {
      cat "$migration_sql"
      printf '\nINSERT INTO _prisma_migrations\n'
      printf '  (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)\n'
      printf "VALUES\n  (gen_random_uuid(), '%s', now(), '%s', NULL, NULL, now(), 1);\n" \
        "$checksum" "$AUTHORIZED"
    } > "$tmp_sql"

    psql "$PSQL_URL" -v ON_ERROR_STOP=1 -1 -f "$tmp_sql"
    rm -f "$tmp_sql"
    trap - EXIT

    echo
    echo "== verificacao pos-aplicacao =="
    psql "$PSQL_URL" -tAc "
      SELECT
        to_regclass('public.\"PppoeDeviceRoleAssignment\"') AS role_assignment,
        to_regclass('public.\"PppoeDeviceRoleEvent\"')      AS role_event,
        to_regclass('public.\"PppoeSession\"')              AS session_table,
        to_regclass('public.\"PppoeOnlineSample\"')         AS sample_table"
    echo "Esperado: role_assignment e role_event preenchidos; session_table e sample_table vazios."
    ;;

  *)
    echo "Uso: $0 [--check|--apply]" >&2
    exit 64
    ;;
esac
