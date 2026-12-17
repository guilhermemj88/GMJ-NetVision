#!/usr/bin/env bash
# Homologacao E2E do PACOTE REAL da retencao SNMP sob SYSTEMD de verdade (Ubuntu 26.04, systemd 259, Node 24 — como o servidor) + PostgreSQL 18 de
# laboratorio. Cobre: instalacao inativa, primeiro ciclo, repeticao, descarte, trava, falha, interrupcao, queda, falta de espaco, timer e rollback.
#   e2e-systemd.sh <netvision-snmp-retention-SHA.tar.gz>
# Politica Docker: labels gmj.*, volume nomeado (pg-lab.sh), limpeza em trap, registro em labs/registro.csv, sem prune. NUNCA producao.
set -uo pipefail
export MSYS_NO_PATHCONV=1
HERE=$(cd "$(dirname "$0")" && pwd)
PKG=$(readlink -f "${1:?pacote do CLI}")
OUT=${E2E_OUT:-/c/projetos/artifacts/implantar-integracao/noturno-26-11/e2e-systemd}; mkdir -p "$OUT"
IMG=${SYSTEMD_IMG:-nvlab38-systemd}
REG=/c/projetos/artifacts/implantar-integracao/labs/registro.csv
RES="$OUT/resultados.tsv"; : > "$RES"
PASS=0; FAIL=0
rec() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-}" | tee -a "$RES"; }
ok() { PASS=$((PASS+1)); rec PASS "$1" "${2:-}"; }
ko() { FAIL=$((FAIL+1)); rec FAIL "$1" "${2:-}"; }
check() { if [ "$2" = "$3" ]; then ok "$1" "$2"; else ko "$1" "esperado=$3 obtido=$2"; fi; }
LAB=""; SDN=""
reg() { printf '"%s","%s","%s","netvision-implantar","claude-integracao","E2E systemd da retencao SNMP","temporario","%s","%s","%s","e2e-systemd.sh","%s","%s"\n' "$(date -u +%FT%TZ)" "$SDN" "$1" "$(date -u -d '+1 day' +%F)" "${2:-}" "${3:-}" "${USERNAME:-?}" "${COMPUTERNAME:-?}" >> "$REG"; }
cleanup() {
  if [ -n "$SDN" ]; then
    docker exec "$SDN" bash -c 'journalctl -u netvision-snmp-retention --no-pager -o short-iso' > "$OUT/journal.log" 2>/dev/null || true
    docker exec "$SDN" cat /var/log/netvision-snmp-retention/runs.jsonl > "$OUT/runs.jsonl" 2>/dev/null || true
    docker rm -f -v "$SDN" >/dev/null 2>&1 || true
    reg LIMPEZA_COMPROVADA "" "containers=$(docker ps -aq --filter "label=gmj.lab.id=$SDN" | wc -l)"
  fi
  bash "$HERE/pg-lab.sh" down || true
  echo "RESULTADO: PASS=$PASS FAIL=$FAIL" | tee -a "$RES"
}
trap cleanup EXIT

E2E=1 bash "$HERE/pg-lab.sh" up >/dev/null || { echo "lab PostgreSQL nao subiu"; exit 1; }
LAB=$(cat "$HERE/.lab-id")
psq() { docker exec -i "$LAB" psql -U netvision -d netvision_e2e -X -A -t -F'|' -v ON_ERROR_STOP=1 "$@"; }
one() { psq -c "$1" | head -1; }

psq <<'SQL' >/dev/null
INSERT INTO "Device" ("id","name","displayName","hostname","ip","managementIp","deviceType","source","updatedAt") VALUES ('e2e-dev','e2e','e2e','e2e','127.0.0.1','127.0.0.1','ROUTER','MANUAL',now());
INSERT INTO "Interface" ("id","deviceId","name","ifIndex","adminStatus","operStatus","speedBps","updatedAt")
 SELECT substr(md5('if'||g::text)||md5('x'||g::text),1,25),'e2e-dev','if-'||g,g,'UP','UP',10000000000,now() FROM generate_series(1,300) g;
INSERT INTO "InterfaceMetricSample" ("interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","operStatus")
 SELECT i."id", ts, extract(epoch from ts)::bigint, extract(epoch from ts)::bigint, 1e6+(i."ifIndex"%97)*1e3, 5e5, 'UP'
 FROM generate_series(date_trunc('day', now() at time zone 'utc') - interval '14 days', (now() at time zone 'utc') - interval '2 minutes', interval '420 seconds') ts CROSS JOIN "Interface" i ORDER BY ts, i."id";
SQL
rec INFO "linhas semeadas" "$(one 'select count(*) from "InterfaceMetricSample"')"

SDN=nvsd-$(date -u +%Y%m%d%H%M%S)
FREE_GB=$(df -BG --output=avail /c | tail -1 | tr -dc 0-9); [ "$FREE_GB" -ge 15 ] || { reg GATE_ESPACO_NEGADO "" "livre=$FREE_GB"; echo "sem espaco"; exit 1; }
reg GATE_ESPACO_OK "" "livre=${FREE_GB}"
docker run -d --name "$SDN" --network "container:$LAB" --label gmj.project=netvision-implantar --label gmj.owner=claude-integracao --label gmj.purpose=teste-retencao-systemd --label gmj.retention=temporario --label "gmj.lab.id=$SDN" \
  --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /tmp "$IMG" >/dev/null && reg CRIADO "container $SDN" "systemd privilegiado na rede do lab"
st=""; for i in $(seq 1 150); do st=$(docker exec "$SDN" systemctl is-system-running 2>/dev/null); case "$st" in running|degraded) break;; esac; sleep 1; done
rec INFO "systemd" "$st / $(docker exec "$SDN" systemctl --version | head -1)"
sd() { docker exec "$SDN" bash -c "$1" 2>&1; }
sd 'mkdir -p /lab /var/lib/postgresql' >/dev/null
docker cp "$(cygpath -w "$PKG")" "$SDN:/lab/pkg.tar.gz"
HASH=$(sha256sum "$PKG" | cut -d' ' -f1); SHA_PKG=$(tar -xzOf "$PKG" ./SOURCE_SHA | tr -d '\r\n'); rec INFO "pacote" "$SHA_PKG sha256=$HASH"
sd 'tar -xzOf /lab/pkg.tar.gz ./deploy/snmp-retention/retention-release.sh > /lab/rr.sh' >/dev/null
U=netvision-snmp-retention; BIN=/opt/netvision-snmp-retention/current/deploy/snmp-retention; BIN_EARLY=$BIN
URL='postgresql://netvision:lab-e2e-only@127.0.0.1:5432/netvision_e2e'
setargs() { sd "sed -i 's|^RETENTION_MAINTAIN_ARGS=.*|RETENTION_MAINTAIN_ARGS=$1|' /etc/netvision-snmp-retention/retention.env" >/dev/null; }
cli() { sd "DATABASE_URL='$URL' $BIN/snmp-retention.sh $*"; }
prop() { sd "systemctl show $U.service -p $1 --value" | tr -d '\r\n'; }
last() { sd "python3 -c \"import json;d=json.load(open('/var/log/netvision-snmp-retention/last-run.json'));r=d.get('report') or {};print($1)\"" | tr -d '\r\n'; }
runs() { sd 'wc -l < /var/log/netvision-snmp-retention/runs.jsonl 2>/dev/null || echo 0' | tr -dc 0-9; }
# o systemd descarrega a unidade bem-sucedida (ExecMainStatus volta a 0): o codigo de saida das rodadas ok/skipped vem do registro
rc_registrado() { last "d['exitCode']"; }
start() { sd "systemctl reset-failed $U.service >/dev/null 2>&1; systemctl start $U.service" >/dev/null; }

# ------------------------------------------------------------- 1. instalacao inativa
out=$(sd "bash /lab/rr.sh install /lab/pkg.tar.gz $HASH && bash /lab/rr.sh link $SHA_PKG && bash /lab/rr.sh units-install"); echo "$out" | grep -q "NAO habilitadas" && ok "1 install/link/units-install" || ko "1 instalacao" "$out"
check "1 scripts instalados com bit de execucao (sem chmod manual)" "$(sd "stat -c %A $BIN_EARLY/snmp-retention.sh $BIN_EARLY/retention-release.sh | grep -c '^-rwx'" | tr -dc 0-9)" "2"
check "1 timer instalado e NAO habilitado" "$(sd "systemctl is-enabled $U.timer" | tr -d '\r\n')" "disabled"
out=$(sd "systemd-analyze verify /etc/systemd/system/$U.service /etc/systemd/system/$U.timer"); [ -z "$(echo "$out" | grep -i "$U")" ] && ok "1 systemd-analyze verify sem avisos das units" || ko "1 systemd-analyze verify" "$out"
sd "printf 'DATABASE_URL=%s\nRETENTION_MAINTAIN_ARGS=\n' '$URL' > /etc/netvision-snmp-retention/retention.env; chmod 600 /etc/netvision-snmp-retention/retention.env" >/dev/null

# ------------------------------------------------------------- 2. estado de producao: migrado, legada presente
for step in "migrate" "prepare --hot-days 11" "backfill-hot" "cutover" "drain-legacy"; do out=$(cli "$step --execute --data-path /tmp --batch-sleep-ms 0 --max-wal-mb-s 0"); rc=$?; [ $rc = 0 ] && ok "2 $step" || ko "2 $step" "rc=$rc $(echo "$out" | tail -2)"; done
out=$(cli "plan --min-free-gb 0 --data-path /tmp"); echo "$out" > "$OUT/plan-antes.json"; echo "$out" | grep -q '"legacyPresent": true' && ok "2 plan (somente leitura) ve a legada" || ko "2 plan" "$out"

# ------------------------------------------------------------- 3. primeiro ciclo pelo systemd e repeticao
start; check "3 primeira rodada: Result" "$(prop Result)" "success"; check "3 rc" "$(rc_registrado)" "0"
check "3 resultado registrado" "$(last "d['outcome']")" "ok"
CLOSED=$(last "len(r['closedDays'])"); [ "${CLOSED:-0}" -ge 10 ] && ok "3 dias quentes fechados e verificados" "$CLOSED" || ko "3 dias fechados" "$CLOSED"
check "3 nenhum problema" "$(last "len(r['problems'])")" "0"; check "3 nada descartado" "$(last "len(r['dropped'])")" "0"
check "3 particoes ate hoje+14" "$(one "select count(*) from generate_series((now() at time zone 'utc')::date, (now() at time zone 'utc')::date+14, interval '1 day') d where to_regclass('\"InterfaceMetricSample_p'||to_char(d,'YYYYMMDD')||'\"') is not null")" "15"
check "3 ultimo sucesso gravado" "$(sd 'test -s /var/lib/netvision-snmp-retention/last-success.json && echo sim' | tr -d '\r\n')" "sim"
sd "bash /lab/rr.sh health" > "$OUT/health-apos-1a-rodada.json"; check "3 health apos a primeira rodada" "$?" "0"
start; check "3 segunda rodada idempotente (nenhum dia refeito)" "$(prop Result)/$(last "len(r['closedDays'])")" "success/0"

# ------------------------------------------------------------- 4. --allow-drop com legada: bloqueado; depois do drop-legacy: descarta
setargs "--allow-drop"; start; check "4 com a legada: unidade falha com rc 4" "$(prop Result)/$(prop ExecMainStatus)" "exit-code/4"
check "4 motivo" "$(last "r['dropBlocked']")" "LEGACY_PRESENT"
check "4 aparece em systemctl --failed" "$(sd "systemctl --failed --no-legend | grep -c $U.service" | tr -d '\r\n')" "1"
LEG=$(one 'select count(*) from "InterfaceMetricSample_legacy"'); out=$(cli "drop-legacy --execute --confirm-rows $LEG --data-path /tmp"); rc=$?; [ $rc = 0 ] && ok "4 drop-legacy (laboratorio)" || ko "4 drop-legacy" "rc=$rc $out"
P0=$(one "select count(*) from pg_inherits where inhparent='\"InterfaceMetricSample\"'::regclass")
start; check "4 com --allow-drop e sem legada: rc 0" "$(prop Result)/$(rc_registrado)" "success/0"
DROPPED=$(last "len(r['dropped'])"); [ "${DROPPED:-0}" -ge 2 ] && ok "4 particoes expiradas e verificadas descartadas" "$DROPPED" || ko "4 descarte" "$DROPPED"
check "4 particoes removidas do catalogo" "$(( P0 - $(one "select count(*) from pg_inherits where inhparent='\"InterfaceMetricSample\"'::regclass") ))" "$DROPPED"
check "4 nada com 8 dias ou menos foi descartado" "$(one "select count(*) from generate_series((now() at time zone 'utc')::date-7, (now() at time zone 'utc')::date, interval '1 day') d where to_regclass('\"InterfaceMetricSample_p'||to_char(d,'YYYYMMDD')||'\"') is null")" "0"
setargs ""

# ------------------------------------------------------------- 5. trava ocupada, falha de conexao
( psq -c "select pg_advisory_lock(726150001); select pg_sleep(20);" >/dev/null 2>&1 ) & HOLD=$!; sleep 3
start; check "5 trava ocupada: rc 3 e nao e falha para o systemd" "$(prop Result)/$(rc_registrado)" "success/3"; check "5 registrado" "$(last "d['outcome']")" "skipped_locked"
wait $HOLD
# banco inalcancavel (porta errada; em 127.0.0.1 o PostgreSQL do laboratorio aceita qualquer senha), com senha marcada para conferir que nao vaza
sd "sed -i 's|lab-e2e-only@127.0.0.1:5432|senha-errada-secreta@127.0.0.1:1|' /etc/netvision-snmp-retention/retention.env" >/dev/null
start; check "5 banco inalcancavel: unidade falha rc 1" "$(prop Result)/$(prop ExecMainStatus)" "exit-code/1"; check "5 registrado" "$(last "d['outcome']")" "failed"
check "5 registro e journal sem a senha" "$(sd "cat /var/log/netvision-snmp-retention/runs.jsonl; journalctl -u $U --no-pager" | grep -c 'senha-errada-secreta\|lab-e2e-only')" "0"
sd "sed -i 's|senha-errada-secreta@127.0.0.1:1|lab-e2e-only@127.0.0.1:5432|' /etc/netvision-snmp-retention/retention.env" >/dev/null
start; check "5 banco de volta: rc 0" "$(rc_registrado)" "0"

# ------------------------------------------------------------- 6. interrupcao (systemctl stop) e queda (SIGKILL) no meio de um dia; retomada
EXISTE="to_regclass('\"InterfaceMetricSample_p'||to_char(\"dayStart\",'YYYYMMDD')||'\"') is not null"
reopen() { psq -c "delete from \"InterfaceMetricRetentionDay\" where \"source\"='PARTITION' and $EXISTE" >/dev/null; }
verified() { one "select count(*) from \"InterfaceMetricRetentionDay\" where source='PARTITION' and \"verifiedAt\" is not null and $EXISTE"; }
V0=$(verified)
reopen; setargs "--batch-sleep-ms 700"; sd "systemctl reset-failed $U.service; systemctl start --no-block $U.service" >/dev/null; sleep 25
sd "systemctl stop $U.service" >/dev/null; sleep 2
check "6 stop: rodada registrada como interrompida" "$(last "d['outcome']")" "interrupted"
V1=$(verified); [ "$V1" -lt "$V0" ] && ok "6 stop no meio: parte dos dias ainda pendente" "$V1 de $V0" || ko "6 stop nao interrompeu" "$V1 de $V0"
sd "systemctl start --no-block $U.service 2>/dev/null; true" >/dev/null; sd "systemctl reset-failed $U.service; systemctl start --no-block $U.service" >/dev/null; sleep 12
sd "systemctl kill -s SIGKILL $U.service" >/dev/null; sleep 2
check "6 SIGKILL: systemd marca falha" "$(prop Result)" "signal"
setargs ""
for t in $(seq 1 12); do start; [ "$(rc_registrado)" = 0 ] && break; sleep 5; done
check "6 retomada conclui (rc 0) — trava liberada pelo servidor" "$(prop Result)/$(rc_registrado)" "success/0"
check "6 todos os dias verificados de novo" "$(verified)" "$V0"
check "6 agregados == brutas em todos os dias da tabela viva" "$(one "select count(*) from \"InterfaceMetricRetentionDay\" r where source='PARTITION' and to_regclass('\"InterfaceMetricSample_p'||to_char(r.\"dayStart\",'YYYYMMDD')||'\"') is not null and r.\"rawRows\" <> (select coalesce(sum(\"rawCount\"),0) from \"InterfaceMetricHourly\" h where h.\"bucketStart\">=r.\"dayStart\" and h.\"bucketStart\"<r.\"dayStart\"+interval '1 day')")" "0"
check "6 nenhum agregado duplicado" "$(one 'select count(*)-count(distinct ("interfaceId","bucketStart")) from "InterfaceMetricHourly"')" "0"

# ------------------------------------------------------------- 7. falta de espaco
sd 'mkdir -p /smallfs && mount -t tmpfs -o size=100m tmpfs /smallfs' >/dev/null
reopen; setargs "--data-path /smallfs"; start; check "7 disco abaixo do piso: rc 75" "$(prop Result)/$(prop ExecMainStatus)" "exit-code/75"
check "7 registrado, sem agregar" "$(last "d['outcome']")/$(verified)" "disk_low/0"
P7=$(one "select count(*) from pg_inherits where inhparent='\"InterfaceMetricSample\"'::regclass")
setargs "--allow-drop --data-path /smallfs"; start; check "7 pouco espaco com --allow-drop: rc 75 e descarte bloqueado" "$(prop ExecMainStatus)/$(last "r['dropBlocked']")/$(last "len(r['dropped'])")" "75/DISK_LOW/0"
check "7 nenhuma particao removida com pouco espaco" "$(one "select count(*) from pg_inherits where inhparent='\"InterfaceMetricSample\"'::regclass")" "$P7"
setargs ""; start; check "7 com espaco: recupera" "$(rc_registrado)/$(verified)" "0/$V0"

# ------------------------------------------------------------- 8. timer de verdade (calendario encurtado por drop-in so no laboratorio)
sd "mkdir -p /etc/systemd/system/$U.timer.d; printf '[Timer]\nOnCalendar=\nOnCalendar=*:*:0/15\nRandomizedDelaySec=0\nAccuracySec=1s\n' > /etc/systemd/system/$U.timer.d/lab.conf; systemctl daemon-reload" >/dev/null
R0=$(runs); sd "bash /lab/rr.sh timer-enable" >/dev/null; sleep 50
R1=$(runs); [ $((R1-R0)) -ge 2 ] && ok "8 timer disparou rodadas sozinho" "$((R1-R0))" || ko "8 timer" "$((R1-R0)) rodadas"
check "8 ultima rodada do timer ok" "$(last "d['outcome']")" "ok"
sd "systemctl list-timers $U.timer --no-pager" > "$OUT/list-timers.txt"; check "8 proximo disparo agendado" "$(grep -c "$U.timer" "$OUT/list-timers.txt")" "1"
sd "bash /lab/rr.sh timer-disable; rm -rf /etc/systemd/system/$U.timer.d; systemctl daemon-reload" >/dev/null
R2=$(runs); sleep 20; check "8 timer desabilitado: nada mais roda" "$(runs)" "$R2"
sd "systemctl cat $U.timer" > "$OUT/timer-final.txt"

# ------------------------------------------------------------- 9. rollback
out=$(sd "bash /lab/rr.sh units-remove"); echo "$out" | grep -q "units removidas" && ok "9 units-remove" || ko "9 units-remove" "$out"
check "9 service/timer ausentes" "$(sd "ls /etc/systemd/system/$U.* 2>/dev/null | wc -l" | tr -dc 0-9)" "0"
check "9 release, configuracao e registros preservados" "$(sd 'ls -d /opt/netvision-snmp-retention/releases/* /etc/netvision-snmp-retention/retention.env /var/log/netvision-snmp-retention/runs.jsonl | wc -l' | tr -dc 0-9)" "3"
echo FIM
[ "$FAIL" = 0 ]
