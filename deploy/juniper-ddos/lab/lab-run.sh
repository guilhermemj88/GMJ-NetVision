#!/usr/bin/env bash
# Ensaio da release Juniper DDoS em container systemd descartavel SEM REDE. Politica Docker: trava, gate >=15 GB, labels, sem volume
# anonimo, limpeza em trap, registro, sem prune. Nada de producao.
set -uo pipefail
export MSYS_NO_PATHCONV=1
H=$(cd "$(dirname "$0")/.." && pwd)
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
LOCK_DIR=/d/netvision-noite/docker.lock
PREV_API=/d/netvision-noite/seguranca-p0/pacote-min/staging/netvision-single-pilot-api-f81158b2a2e0069eda9b626fae9ffd6201ebccfe.tar.gz
PREV_WEB=/c/projetos/artifacts/implantar-integracao/seguranca-28-11/pacote/staging-web/netvision-web-vsi-readonly-fb855a46993f20ac25ad8d321fbfbb95c05657e6.tar.gz
LAB=nvjnp-$(date -u +%Y%m%d%H%M%S)
reg() { printf '"%s","%s","%s","netvision-implantar","claude-juniper","ensaio release Juniper DDoS (API real, PG18, MX204 e n8n falsos)","temporario","%s","%s","%s","lab-run.sh","%s","%s"\n' "$(date -u +%FT%TZ)" "$LAB" "$1" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG"; }
got=0; for i in $(seq 1 "${LOCK_TRIES:-90}"); do mkdir "$LOCK_DIR" 2>/dev/null && { got=1; break; }; sleep 5; done
[ "$got" = 1 ] || { echo "trava do Docker ocupada: nada feito"; exit 75; }
cleanup() {
  [ -n "${WATCH:-}" ] && kill "$WATCH" 2>/dev/null
  docker rm -f -v "$LAB" "$LAB-pg" >/dev/null 2>&1
  N=$(docker ps -aq --filter "label=gmj.lab.id=$LAB" | wc -l); V=$(docker volume ls -q --filter "label=gmj.lab.id=$LAB" | wc -l)
  reg LIMPEZA_COMPROVADA "" "containers=$N volumes=$V"; rmdir "$LOCK_DIR" 2>/dev/null; echo "LIMPEZA: containers=$N volumes=$V"
}
trap cleanup EXIT
FREE_GB=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9); [ "$FREE_GB" -ge 15 ] || { reg GATE_ESPACO_NEGADO "" "livre=$FREE_GB"; echo "sem espaco: $FREE_GB GB"; exit 1; }
reg GATE_ESPACO_OK "" "livre=${FREE_GB};minimo=15"
docker run -d --pull never --name "$LAB-pg" --network none --label gmj.project=netvision-implantar --label gmj.owner=claude-juniper \
  --label gmj.purpose=ensaio-release-juniper --label gmj.retention=temporario --label "gmj.lab.id=$LAB" --tmpfs /var/lib/postgresql:rw,size=2g \
  -e POSTGRES_PASSWORD=lab --entrypoint bash postgres:18 -c 'docker-entrypoint.sh postgres -c fsync=off & exec sleep infinity' >/dev/null || exit 1
docker run -d --name "$LAB" --network "container:$LAB-pg" --label gmj.project=netvision-implantar --label gmj.owner=claude-juniper \
  --label gmj.purpose=ensaio-release-juniper --label gmj.retention=temporario --label "gmj.lab.id=$LAB" \
  --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /tmp nvjnp-systemd >/dev/null || exit 1
reg CRIADO "container $LAB" "systemd privilegiado, sem rede"
st=''; for i in $(seq 1 90); do st=$(docker exec "$LAB" systemctl is-system-running 2>/dev/null); case "$st" in running|degraded) break;; esac; sleep 1; done
echo "systemd: $st"
docker exec "$LAB" mkdir -p /lab
docker cp "$(cygpath -m "$H/staging")" "$LAB:/lab/stage" && docker cp "$(cygpath -m "$PREV_API")" "$LAB:/lab/prev-api.tar.gz" \
  && docker cp "$(cygpath -m "$PREV_WEB")" "$LAB:/lab/prev-web.tar.gz" && docker cp "$(cygpath -m "$H/lab/fakes.cjs")" "$LAB:/lab/fakes.cjs" && docker cp "$(cygpath -m "$H/lab/lab-inside.sh")" "$LAB:/lab/lab-inside.sh" || exit 1
( while docker inspect "$LAB" >/dev/null 2>&1; do c=$(docker exec "$LAB" sh -c 'cat /lab/pg.cmd 2>/dev/null')
    case "$c" in stop) docker exec -u postgres "$LAB-pg" sh -c 'pg_ctl -D "$PGDATA" -m fast -w stop' >/dev/null 2>&1; docker exec "$LAB" rm -f /lab/pg.cmd;;
      start) docker exec -u postgres "$LAB-pg" sh -c 'pg_ctl -D "$PGDATA" -w -l /tmp/pg.log -o "-c fsync=off" start' >/dev/null 2>&1; docker exec "$LAB" rm -f /lab/pg.cmd;; esac
    sleep 1; done ) & WATCH=$!
docker exec -e SO_BASE="${SO_BASE:-}" "$LAB" bash -c 'chown -R root:root /lab; bash /lab/lab-inside.sh' 2>&1 | tee "$H/lab/${OUTNAME:-ensaio.out}"
RC=${PIPESTATUS[0]}
mkdir -p "$H/lab/evidencias"; for f in out-install out-migrate out-plano out-falha-netvision-api.service.d out-falha-netvision-web.service.d out-ativacao out-rollback; do docker cp "$LAB:/lab/$f.log" "$(cygpath -m "$H/lab/evidencias")/$f.log" 2>/dev/null; done
echo "exit=$RC"; exit "$RC"
