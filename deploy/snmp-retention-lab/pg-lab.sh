#!/usr/bin/env bash
# PostgreSQL 18 DESCARTAVEL (loopback 127.0.0.1:55440) para testar a retencao SNMP (History + Trends). NUNCA aponta para producao.
# Politica Docker (19/11/2026): labels gmj.*, volume NOMEADO com labels (sem volume anonimo), gate de espaco, registro em labs/registro.csv,
# remocao so do que este script criou (por label gmj.lab.id), sem prune.
#   pg-lab.sh up      cria container+volume, aplica o esquema (prisma db push) e imprime a URL
#   E2E=1 pg-lab.sh up   idem, mas com papel 'netvision' sem superuser, banco netvision_e2e e esquema da base 5a9a44e (sem as tabelas novas)
#   pg-lab.sh down    remove container e volume deste laboratorio e comprova a limpeza
set -euo pipefail
export MSYS_NO_PATHCONV=1
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
REG=${LAB_REGISTRY:-/c/projetos/artifacts/implantar-integracao/labs/registro.csv}
STATE=${LAB_STATE:-$ROOT/deploy/snmp-retention-lab/.lab-id}
PORT=55440; DB=netvision_retention_test; PASS=lab-retention-only
reg() { printf '"%s","%s","%s","netvision-implantar","claude-integracao","teste retencao SNMP History+Trends","temporario","%s","%s","%s","pg-lab.sh","%s","%s"\n' "$(date -u +%FT%TZ)" "$LAB" "$1" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG" 2>/dev/null || true; }
case "${1:-}" in
  up)
    LAB=nvret-$(date -u +%Y%m%d%H%M%S); echo "$LAB" > "$STATE"
    FREE_GB=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9); [ "$FREE_GB" -ge 15 ] || { reg GATE_ESPACO_NEGADO "" "livre=$FREE_GB"; echo "sem espaco"; exit 1; }
    reg GATE_ESPACO_OK "" "livre=${FREE_GB};estimado=3;reserva=12"
    LBL=(--label gmj.project=netvision-implantar --label gmj.owner=claude-integracao --label gmj.purpose=teste-retencao-snmp --label gmj.retention=temporario --label "gmj.lab.id=$LAB")
    docker volume create "${LBL[@]}" "$LAB-data" >/dev/null && reg CRIADO "volume $LAB-data" "nomeado"
    docker run -d --name "$LAB" "${LBL[@]}" -p 127.0.0.1:$PORT:5432 -e POSTGRES_PASSWORD=$PASS -e POSTGRES_DB=$DB \
      -v "$LAB-data:/var/lib/postgresql" postgres:18 -c max_wal_size=1GB -c fsync=off -c shared_buffers=256MB >/dev/null && reg CRIADO "container $LAB" "postgres:18 loopback $PORT"
    for i in $(seq 1 60); do docker exec "$LAB" pg_isready -U postgres -d $DB >/dev/null 2>&1 && break; sleep 1; done
    if [ "${E2E:-0}" = 1 ]; then
      # Laboratorio E2E: papel da aplicacao SEM superuser e dono do banco (como em producao), esquema ANTIGO (sem as tabelas novas; a migration as cria).
      APP=netvision; APP_PASS=lab-e2e-only; E2EDB=netvision_e2e
      docker exec "$LAB" psql -U postgres -d postgres -qc "CREATE ROLE $APP LOGIN PASSWORD '$APP_PASS' NOSUPERUSER NOCREATEDB NOCREATEROLE" -c "CREATE DATABASE $E2EDB OWNER $APP" >/dev/null
      OLD_TREE=$(mktemp -d); git -C "$(cygpath -m "$ROOT")" archive "${E2E_BASE_SHA:-5a9a44e}" apps/api/prisma | tar -x -C "$OLD_TREE"
      URL="postgresql://$APP:$APP_PASS@127.0.0.1:$PORT/$E2EDB"
      # caminho de producao: migrations ANTIGAS via migrate deploy (cria _prisma_migrations como no servidor)
      (cd "$ROOT/apps/api" && DATABASE_URL="$URL" npx prisma migrate deploy --schema "$(cygpath -m "$OLD_TREE")/apps/api/prisma/schema.prisma" >/dev/null); rm -rf "$OLD_TREE"
    else
      URL="postgresql://postgres:$PASS@127.0.0.1:$PORT/$DB"
      (cd "$ROOT/apps/api" && DATABASE_URL="$URL" npx prisma db push --skip-generate --accept-data-loss >/dev/null)
    fi
    echo "$URL" ;;
  down)
    LAB=$(cat "$STATE")
    docker rm -f -v "$LAB" >/dev/null 2>&1 || true; docker volume rm "$LAB-data" >/dev/null 2>&1 || true
    N=$(docker ps -aq --filter "label=gmj.lab.id=$LAB" | wc -l); V=$(docker volume ls -q --filter "label=gmj.lab.id=$LAB" | wc -l)
    reg LIMPEZA_COMPROVADA "" "containers=$N volumes=$V"; echo "LIMPEZA: containers=$N volumes=$V"; rm -f "$STATE" ;;
  *) echo "uso: pg-lab.sh up|down"; exit 2 ;;
esac
