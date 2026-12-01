#!/usr/bin/env bash
# Testes que exigem PostgreSQL: servidor descartavel com dados em tmpfs (sem volume), somente loopback. Politica Docker: trava,
# gate >=15 GB em C:, labels gmj.*, limpeza em trap, registro, sem prune. Nada de producao.
set -uo pipefail
export MSYS_NO_PATHCONV=1
H=$(cd "$(dirname "$0")" && pwd); W=$H/src; OUT=$H/testes/pg.log
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
LOCK_DIR=/d/netvision-noite/docker.lock
LAB=nvjnp-pg-$(date -u +%Y%m%d%H%M%S)
reg() { printf '"%s","%s","%s","netvision-implantar","claude-juniper","testes PostgreSQL release Juniper DDoS","temporario","%s","%s","%s","pg-tests.sh","%s","%s"\n' "$(date -u +%FT%TZ)" "$LAB" "$1" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG"; }
mkdir "$LOCK_DIR" 2>/dev/null || { echo "trava do Docker ocupada: nada feito"; exit 75; }
cleanup() {
  docker rm -f -v "$LAB" >/dev/null 2>&1
  N=$(docker ps -aq --filter "label=gmj.lab.id=$LAB" | wc -l); V=$(docker volume ls -q --filter "label=gmj.lab.id=$LAB" | wc -l)
  reg LIMPEZA_COMPROVADA "" "containers=$N volumes=$V"; rmdir "$LOCK_DIR" 2>/dev/null; echo "LIMPEZA: containers=$N volumes=$V"
}
trap cleanup EXIT
FREE=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9); [ "$FREE" -ge 15 ] || { reg GATE_ESPACO_NEGADO "" "livre=$FREE"; echo "sem espaco: $FREE GB"; exit 1; }
reg GATE_ESPACO_OK "" "livre=${FREE};minimo=15"
VOL0=$(docker volume ls -q | sort | sha256sum)
SENHA=lab-descartavel
docker run -d --pull never --name "$LAB" --label gmj.project=netvision-implantar --label gmj.owner=claude-juniper --label gmj.purpose=testes-pg-juniper \
  --label gmj.retention=temporario --label "gmj.lab.id=$LAB" --tmpfs /var/lib/postgresql:rw,size=2g -e POSTGRES_PASSWORD=$SENHA \
  -p 127.0.0.1:55439:5432 -p 127.0.0.1:55077:5432 -p 127.0.0.1:55440:5432 postgres:18 -c max_connections=300 -c fsync=off >/dev/null || exit 1
reg CRIADO "container com tmpfs" "postgres:18;loopback;sem volumes"
timeout 90 bash -c "until docker exec $LAB pg_isready -U postgres -h 127.0.0.1 -q; do docker exec $LAB sleep 1; done" || { echo "banco nao subiu"; exit 1; }
U=postgresql://postgres:$SENHA@127.0.0.1
cd "$W/apps/api" || exit 1
for db in netvision_ddos_fast_test netvision_ddos_observe_test netvision_ddos_telemetry_test mitigation_baseline_test mpls_ssh_lease_test netvision_retention_test aglink_persistence_readiness single_pilot_test phase01 homolog_lease_test shutdown_lab_test juniper_ddos_test; do
  docker exec "$LAB" psql -qU postgres -h 127.0.0.1 -c "create database $db" || exit 1
  DATABASE_URL="$U:55439/$db" npx prisma migrate deploy > "$H/tmp/mig.$db" 2>&1 || { echo "migrate $db falhou"; tail -3 "$H/tmp/mig.$db"; }
done
export FAST_TEST_DATABASE_URL=$U:55439/netvision_ddos_fast_test TELEMETRY_TEST_DATABASE_URL=$U:55439/netvision_ddos_telemetry_test \
  MITIGATION_BASELINE_TEST_DATABASE_URL=$U:55077/mitigation_baseline_test MPLS_SSH_LEASE_TEST_DATABASE_URL=$U:55077/mpls_ssh_lease_test \
  RETENTION_TEST_DATABASE_URL=$U:55440/netvision_retention_test SINGLE_PILOT_READINESS_DATABASE_URL=$U:55077/aglink_persistence_readiness \
  SINGLE_PILOT_TEST_DATABASE_URL=$U:55077/single_pilot_test NETVISION_PHASE01_TEST_DB=$U:55439/phase01 \
  JUNIPER_DDOS_PG_URL=$U:55439/juniper_ddos_test HOMOLOG_LEASE_DATABASE_URL=$U:55077/homolog_lease_test SHUTDOWN_LAB_DATABASE_URL=$U:55077/shutdown_lab_test
F=${FILES:-$(grep -rlE "JUNIPER_DDOS_PG_URL|FAST_TEST_DATABASE_URL|TELEMETRY_TEST_DATABASE_URL|MITIGATION_BASELINE_TEST|MPLS_SSH_LEASE_TEST|RETENTION_TEST_DATABASE_URL|SINGLE_PILOT_(READINESS|TEST)_DATABASE|NETVISION_PHASE01_TEST_DB|HOMOLOG_LEASE_DATABASE|SHUTDOWN_LAB_DATABASE" src --include=*.test.ts)}
echo "arquivos de teste: $(echo "$F" | wc -l)"
npx vitest run --no-file-parallelism ${EXTRA:-} $F > "$OUT" 2>&1; RC=$?; echo "vitest rc=$RC"
sed -E 's/\x1b\[[0-9;]*m//g' "$OUT" | grep -E '^ FAIL|Test Files|^ +Tests ' | sort -u | cut -c1-220 | head -30
[ "$VOL0" = "$(docker volume ls -q | sort | sha256sum)" ] && echo "volumes inalterados" || echo "ATENCAO: lista de volumes mudou durante o laboratorio"
exit "$RC"
