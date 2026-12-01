#!/usr/bin/env bash
# LABORATORIO da correcao da lease FAST: PostgreSQL 18 REAL e descartavel (Docker). Nada toca producao.
# Politica Docker: rotulos gmj.*, volume NOMEADO (sem anonimo), gate de espaco (>= 15 GB livres em C:), registro CSV,
# limpeza em trap, sem prune, lock de execucao. Uso (Git Bash, na raiz do repositorio):
#   bash deploy/fast-lease-fix/lab/run-lab.sh [arquivo-de-teste-adicional...]
set -u
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
LOCK=/d/netvision-noite/docker.lock
EVID=${EVID:-$ROOT/../evidencias}
TS=$(date +%Y%m%d%H%M%S)
LAB=nvlease-$TS-$$
VOL=$LAB-pgdata
IMAGE=postgres:18
FREE=$(df -BG /c | awk 'NR==2{gsub("G","",$4); print $4}')
mkdir -p "$EVID"
reg() { printf '"%s","%s","%s","netvision-implantar","claude-lease-fix","teste da lease FAST (PostgreSQL real descartavel)","temporario","2026-12-02","%s","%s","run-lab.sh","%s","%s"\n' "$(date -u +%FT%TZ)" "$LAB" "$1" "$2" "$3" "$USERNAME" "$(hostname)" >> "$REG"; }
[ "${FREE:-0}" -ge 15 ] || { echo "ESPACO INSUFICIENTE em C: (${FREE} GB livres, minimo 15)"; exit 2; }
reg GATE_ESPACO_OK "" "livre=${FREE};minimo=15"
until mkdir "$LOCK" 2>/dev/null; do echo "aguardando lock do Docker..."; sleep 10; done
cleanup() {
  docker rm -f "$LAB" >/dev/null 2>&1
  docker volume rm "$VOL" >/dev/null 2>&1
  local c v; c=$(docker ps -a --filter "label=gmj.lab=$LAB" -q | wc -l); v=$(docker volume ls --filter "label=gmj.lab=$LAB" -q | wc -l)
  reg LIMPEZA_COMPROVADA "" "containers=$c volumes=$v"
  rmdir "$LOCK" 2>/dev/null
  echo "limpeza: containers=$c volumes=$v"
}
trap cleanup EXIT INT TERM
PORT=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
PW=$(python -c 'import secrets; print(secrets.token_hex(16))')
LABELS=(--label "gmj.task=fast-lease-fix-lab-20261201" --label "gmj.project=netvision-implantar" --label "gmj.owner=claude-lease-fix" --label "gmj.expires=2026-12-02" --label "gmj.lab=$LAB")
docker volume create "${LABELS[@]}" "$VOL" >/dev/null && reg VOLUME_CRIADO "$VOL" "nomeado, rotulado"
docker run -d --name "$LAB" "${LABELS[@]}" -v "$VOL":/var/lib/postgresql -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=nv_lease_lab \
  -p 127.0.0.1:$PORT:5432 "$IMAGE" -c max_connections=100 >/dev/null && reg CRIADO "$LAB" "imagem=$IMAGE porta=127.0.0.1:$PORT"
for i in $(seq 1 60); do docker exec "$LAB" pg_isready -U postgres -d nv_lease_lab >/dev/null 2>&1 && break; sleep 1; done
docker exec "$LAB" pg_isready -U postgres -d nv_lease_lab >/dev/null 2>&1 || { echo "PostgreSQL do laboratorio nao subiu"; exit 3; }
sleep 2
export LAB_LEASE_DATABASE_URL="postgresql://postgres:$PW@127.0.0.1:$PORT/nv_lease_lab"
export LAB_PG_CONTAINER="$LAB"
RC=0
if [ "${LAB_ONLY:-}" != watchdog ]; then
  ( cd "$ROOT/apps/api" || exit 1
    TESTS=(src/infrastructure/snmp/fast-lease-recovery.postgres.test.ts "$@")
    npx vitest run "${TESTS[@]}" 2>&1 | sed -E "s#postgresql://[^@ ]*@#postgresql://***@#g" | tee "$EVID/lab-lease-$TS.out"
    exit "${PIPESTATUS[0]}" ) || RC=1
fi
if [ "${LAB_ONLY:-}" != vitest ]; then
  bash "$ROOT/deploy/fast-lease-fix/watchdog/test-watchdog.sh" 2>&1 | tee "$EVID/lab-watchdog-$TS.out"
  [ "${PIPESTATUS[0]}" = 0 ] || RC=1
fi
exit $RC
