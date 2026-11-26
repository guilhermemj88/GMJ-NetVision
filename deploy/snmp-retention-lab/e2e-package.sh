#!/usr/bin/env bash
# Homologacao E2E do PACOTE REAL da retencao SNMP em PostgreSQL 18 de laboratorio (descartavel, loopback; NUNCA producao).
#   e2e-package.sh <netvision-snmp-retention-SHA.tar.gz> <pacote-da-API-em-producao-5a9a44e.tar.gz> [dias=14]
# Roda o CLI EMPACOTADO (wrapper + bundle + Prisma Linux) numa imagem Node identica a de producao, com o papel 'netvision' SEM superuser (como no servidor),
# enquanto um simulador de polling usa o cliente Prisma da API EM PRODUCAO (5a9a44e) e grava/le continuamente.
# Politica Docker: volume nomeado com labels (pg-lab.sh), container/imagem com labels gmj.*, limpeza em trap, sem prune, registro em labs/registro.csv.
set -uo pipefail
export MSYS_NO_PATHCONV=1
HERE=$(cd "$(dirname "$0")" && pwd)
PKG=$(readlink -f "${1:?pacote do CLI}"); OLDPKG=$(readlink -f "${2:?pacote da API em producao}"); DAYS=${3:-14}
OUT=${E2E_OUT:-/c/projetos/artifacts/implantar-integracao/retencao-snmp/e2e}; mkdir -p "$OUT"
NODE_IMG='node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df'
RES="$OUT/resultados.tsv"; : > "$RES"; MARKS="$OUT/marcas.txt"; : > "$MARKS"; WALS="$OUT/wal-amostras.txt"; : > "$WALS"
PASS=0; FAIL=0
rec() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-}" | tee -a "$RES"; }
ok() { PASS=$((PASS+1)); rec PASS "$1" "${2:-}"; }
ko() { FAIL=$((FAIL+1)); rec FAIL "$1" "${2:-}"; }
check() { if [ "$2" = "$3" ]; then ok "$1" "$2"; else ko "$1" "esperado=$3 obtido=$2"; fi; }
mark() { echo "$(date +%s) $1" >> "$MARKS"; }
LAB=""; IMG_SSL=""; WALPID=""
cleanup() {
  [ -n "$WALPID" ] && kill "$WALPID" 2>/dev/null
  docker rm -f "$LAB-poller" "$LAB-cli" >/dev/null 2>&1 || true
  bash "$HERE/pg-lab.sh" down || true
  [ -n "$IMG_SSL" ] && docker rmi "$IMG_SSL" >/dev/null 2>&1 || true
  rm -rf "${PKGDIR:-/nonexistent}" "${OLDDIR:-/nonexistent}" "${RROOT:-/nonexistent}"
  echo "RESULTADO: PASS=$PASS FAIL=$FAIL" | tee -a "$RES"
}
trap cleanup EXIT

URL=$(E2E=1 bash "$HERE/pg-lab.sh" up | tail -1) || { echo "lab nao subiu"; exit 1; }
LAB=$(cat "$HERE/.lab-id")
INNER="postgresql://netvision:lab-e2e-only@127.0.0.1:5432/netvision_e2e"
IMG_SSL="nvret-node-ssl:$LAB"
printf 'FROM %s\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends openssl ca-certificates procps >/dev/null && rm -rf /var/lib/apt/lists/*\n' "$NODE_IMG" \
  | docker build -q --label gmj.project=netvision-implantar --label gmj.owner=claude-integracao --label gmj.purpose=teste-retencao-snmp --label gmj.retention=temporario --label "gmj.lab.id=$LAB" -t "$IMG_SSL" - >/dev/null
PKGDIR=$(mktemp -d); OLDDIR=$(mktemp -d); RROOT=$(mktemp -d)
tar -xzf "$PKG" -C "$PKGDIR"
tar -xzf "$OLDPKG" -C "$OLDDIR" ./apps/api/src/generated/prisma ./node_modules/@prisma ./node_modules/.prisma 2>/dev/null
SHA_PKG=$(tr -d '\r\n' < "$PKGDIR/SOURCE_SHA")
echo "pacote=$SHA_PKG  node_img=$(docker image inspect "$NODE_IMG" --format '{{.Id}}' | cut -c1-19)  lab=$LAB" | tee -a "$RES"
psq() { docker exec -i "$LAB" psql -U netvision -d netvision_e2e -X -A -t -F'|' -v ON_ERROR_STOP=1 "$@"; }
one() { psq -c "$1" | head -1; }
LBL=(--label gmj.project=netvision-implantar --label gmj.owner=claude-integracao --label gmj.purpose=teste-retencao-snmp --label gmj.retention=temporario --label "gmj.lab.id=$LAB")
cli() { # roda o CLI empacotado; saida em $OUT/cli-<n>.out; devolve o rc
  local n=$((++CLIN)); docker run --rm --name "$LAB-cli" "${LBL[@]}" --network "container:$LAB" -v "$(cygpath -w "$PKGDIR"):/pkg:ro" -e DATABASE_URL="$INNER" "$IMG_SSL" \
    bash /pkg/deploy/snmp-retention/snmp-retention.sh "$@" > "$OUT/cli-$n.out" 2>&1; local rc=$?; echo "$rc" > "$OUT/cli-$n.rc"; CLIOUT="$OUT/cli-$n.out"; return $rc
}
CLIN=0
DATADIR=/var/lib/postgresql/18/docker
( while true; do echo "$(date +%s) $(docker exec "$LAB" du -sm $DATADIR/pg_wal 2>/dev/null | cut -f1)" >> "$WALS"; sleep 2; done ) & WALPID=$!

# ---------------------------------------------------------------- S0 estado de partida = producao (migrations antigas, sem as tabelas novas)
check "S0 papel da aplicacao NAO e superuser" "$(one "select rolsuper from pg_roles where rolname=current_user")" "f"
check "S0 tabelas novas ainda nao existem" "$(one "select count(*) from pg_tables where tablename in ('InterfaceMetricHourly','InterfaceMetricRetentionDay')")" "0"
mark seed
psq <<SQL >/dev/null
INSERT INTO "Device" ("id","name","displayName","hostname","ip","managementIp","deviceType","source","updatedAt") VALUES ('e2e-dev','e2e','e2e','e2e','127.0.0.1','127.0.0.1','ROUTER','MANUAL',now());
INSERT INTO "Interface" ("id","deviceId","name","ifIndex","adminStatus","operStatus","speedBps","updatedAt")
 SELECT substr(md5('if'||g::text)||md5('x'||g::text),1,25),'e2e-dev','if-'||g,g,'UP','UP',CASE WHEN g%2=0 THEN 10000000000 ELSE NULL END,now() FROM generate_series(1,2545) g;
-- ids COM LACUNAS (1 buraco de 3 ids a cada 37 linhas, inclusive no inicio), como a sequencia de producao; a sequencia e reposicionada depois
INSERT INTO "InterfaceMetricSample" ("id","interfaceId","timestamp","inOctets","outOctets","rxBps","txBps","inErrorsDelta","operStatus")
 SELECT 3 + s.rn + (s.rn/37)*3, s.iid, s.ts, (extract(epoch from s.ts))::bigint, (extract(epoch from s.ts))::bigint,
        (1e6+9e8*abs(sin(s.ifx+extract(epoch from s.ts)/3600.0)))::float8, (5e5+4e8*abs(cos(s.ifx+extract(epoch from s.ts)/5400.0)))::float8,
        (s.ifx%97=0 AND extract(minute from s.ts)::int%30=0)::int, 'UP'
 FROM (SELECT i."id" AS iid, i."ifIndex" AS ifx, ts, row_number() OVER (ORDER BY ts, i."id") AS rn
       FROM generate_series(date_trunc('day', now()-interval '$DAYS days'), now()-interval '2 minutes', interval '420 seconds') ts CROSS JOIN "Interface" i) s ORDER BY s.ts, s.iid;
SELECT setval(pg_get_serial_sequence('"InterfaceMetricSample"','id'), (SELECT max("id") FROM "InterfaceMetricSample"));
SQL
N0=$(one 'select count(*) from "InterfaceMetricSample"'); rec INFO "linhas semeadas" "$N0"; rec INFO "lacunas de id (max-id - linhas)" "$(one 'select max(id)-count(*) from "InterfaceMetricSample"')"; [ "$(one 'select max(id)-count(*) from "InterfaceMetricSample"')" -gt 0 ] && ok "S0 ids da legada tem lacunas (como producao)" || ko "S0 ids da legada tem lacunas" "sem lacunas"
SIZE0=$(one "select pg_total_relation_size('\"InterfaceMetricSample\"')/1048576"); rec INFO "tabela legada MiB" "$SIZE0"

# ---------------------------------------------------------------- S1 pacote: instalacao versionada e inativa (script de release, sem systemd real)
HASH=$(sha256sum "$PKG" | cut -d' ' -f1)
tar -xzOf "$PKG" ./deploy/snmp-retention/retention-release.sh > "$RROOT/rr.sh"
RR() { docker run --rm -v "$(cygpath -w "$RROOT"):/w" -v "$(cygpath -w "$(dirname "$PKG")"):/in:ro" -e RET_ROOT=/w/opt -e RET_CONF=/w/conf -e SYSTEMD_DIR=/w/sd -e SYSTEMCTL=true -e RET_MIN_FREE_MB="${MINFREE:-64}" "$NODE_IMG" bash /w/rr.sh "$@" 2>&1; }
mkdir -p "$RROOT/sd"
out=$(RR install "/in/$(basename "$PKG")" 0000000000000000000000000000000000000000000000000000000000000000); echo "$out" | grep -q "HASH NAO CONFERE" && ok "S1 install recusa hash errado" || ko "S1 install recusa hash errado" "$out"
out=$(MINFREE=99999999 RR install "/in/$(basename "$PKG")" "$HASH"); echo "$out" | grep -q "ESPACO INSUFICIENTE" && ok "S1 install recusa por falta de espaco" || ko "S1 install recusa por falta de espaco" "$out"
out=$(RR install "/in/$(basename "$PKG")" "$HASH"); echo "$out" | grep -q "instalada (inativa)" && ok "S1 install ok e inativo" || ko "S1 install ok e inativo" "$out"
out=$(RR install "/in/$(basename "$PKG")" "$HASH"); echo "$out" | grep -q "ja instalada" && ok "S1 reinstalar recusa (release imutavel)" || ko "S1 reinstalar recusa" "$out"
out=$(RR link "$SHA_PKG"); echo "$out" | grep -q "current ->" && ok "S1 link" || ko "S1 link" "$out"
out=$(RR units-install); echo "$out" | grep -q "NAO habilitadas" && [ -f "$RROOT/sd/netvision-snmp-retention.timer" ] && ok "S1 units instaladas sem habilitar" || ko "S1 units" "$out"
[ "$(docker run --rm -v "$(cygpath -w "$RROOT"):/w" "$NODE_IMG" stat -c %a /w/conf/retention.env 2>/dev/null)" = "600" ] && grep -q '^RETENTION_MAINTAIN_ARGS=$' "$RROOT/conf/retention.env" && ok "S1 retention.env 0600 e descarte DESLIGADO por padrao" || ko "S1 retention.env"
grep -q "RETENTION_MAINTAIN_ARGS" "$PKGDIR/deploy/snmp-retention/netvision-snmp-retention.service" && ! grep -q -- "--allow-drop" <(grep '^ExecStart' "$PKGDIR/deploy/snmp-retention/netvision-snmp-retention.service") && ok "S1 service sem --allow-drop fixo" || ko "S1 service"

# ---------------------------------------------------------------- S2 preflight (somente leitura) e guarda de espaco
cli preflight --data-path /tmp; rc=$?; rec INFO "preflight (livre do volume do lab)" "rc=$rc"; sed 's/^/    /' "$CLIOUT" | tee -a "$OUT/preflight-lab.txt" >/dev/null
cli preflight --data-path /tmp --min-free-gb 999999; check "S2 preflight com piso inalcancavel => rc 75 (INSUFICIENTE)" "$?" "75"
cli status --data-path /tmp; check "S2 status roda no pacote" "$?" "0"
cli prepare --data-path /tmp; check "S2 escrita sem --execute => so plano (rc 0, nada criado)" "$?" "0"
check "S2 plano nao criou a sombra" "$(one "select count(*) from pg_tables where tablename='InterfaceMetricSample_part'")" "0"

# ---------------------------------------------------------------- S3 migration aditiva via CLI (sem Prisma CLI no pacote)
mark migrate; cli migrate --execute; check "S3 migrate --execute rc" "$?" "0"
check "S3 tabelas novas criadas" "$(one "select count(*) from pg_tables where tablename in ('InterfaceMetricHourly','InterfaceMetricRetentionDay')")" "2"
check "S3 registrada em _prisma_migrations" "$(one "select count(*) from _prisma_migrations where migration_name='20261125000000_snmp_history_trends' and finished_at is not null")" "1"
cli migrate --execute; grep -q ja_aplicada "$CLIOUT" && ok "S3 migrate repetido => ja_aplicada (idempotente)" || ko "S3 migrate idempotente" "$(tail -3 "$CLIOUT")"
check "S3 linhas existentes intactas" "$(one 'select count(*) from "InterfaceMetricSample"')" "$N0"
( cd "$HERE/../../apps/api" && DATABASE_URL="$URL" npx prisma migrate status 2>&1 | tail -3 ) > "$OUT/prisma-migrate-status.txt"; grep -q "up to date" "$OUT/prisma-migrate-status.txt" && ok "S3 'prisma migrate status' reconhece a migration (schema up to date)" || ko "S3 prisma migrate status" "$(tail -2 "$OUT/prisma-migrate-status.txt")"

# ---------------------------------------------------------------- S4 polling (API em producao) liga e segue durante TODA a migracao
docker run -d --name "$LAB-poller" "${LBL[@]}" --network "container:$LAB" -v "$(cygpath -w "$OLDDIR"):/old:ro" -v "$(cygpath -w "$HERE/e2e-poller.cjs"):/poller.cjs:ro" -e DATABASE_URL="$INNER" -e ROWS_PER_SEC=40 "$IMG_SSL" node /poller.cjs >/dev/null
sleep 15
docker logs "$LAB-poller" 2>&1 | grep -q '"ev":"start"' && ok "S4 simulador (cliente Prisma da API 5a9a44e) iniciou" || ko "S4 simulador" "$(docker logs "$LAB-poller" 2>&1 | tail -2)"

# ---------------------------------------------------------------- S5 prepare + backfill-hot (sob carga de polling)
mark prepare; cli prepare --execute --data-path /tmp; check "S5 prepare rc" "$?" "0"
mark backfill_start; T0=$(date +%s); cli backfill-hot --execute --data-path /tmp; check "S5 backfill-hot rc" "$?" "0"; mark backfill_end; rec INFO "backfill-hot segundos" "$(( $(date +%s) - T0 ))"
SHADOW_ROWS=$(one 'select count(*) from "InterfaceMetricSample_part"'); rec INFO "linhas na sombra apos backfill" "$SHADOW_ROWS"

# ---------------------------------------------------------------- S6 cutover COM polling ativo; rollback; novo cutover
mark cutover; cli cutover --execute --data-path /tmp; check "S6 cutover rc" "$?" "0"; mark cutover_end
check "S6 tabela agora e particionada" "$(one "select relkind from pg_class where relname='InterfaceMetricSample'")" "p"
sleep 10
cli cutover-rollback --execute --data-path /tmp; check "S6 cutover-rollback rc" "$?" "0"
check "S6 apos rollback a tabela original e comum" "$(one "select relkind from pg_class where relname='InterfaceMetricSample'")" "r"
check "S6 apos rollback o contador de ids segue a tabela original (sem colisao)" "$(one "select count(*) from \"InterfaceMetricSample\" where id is null")" "0"
sleep 10
cli cutover --execute --data-path /tmp; check "S6 novo cutover apos rollback rc" "$?" "0"
check "S6 particionada de novo" "$(one "select relkind from pg_class where relname='InterfaceMetricSample'")" "p"
sleep 10

# ---------------------------------------------------------------- S7 drain com falta de espaco no meio e com kill -9, sempre retomando
mark drain_start
docker run --rm --name "$LAB-cli" "${LBL[@]}" --network "container:$LAB" --tmpfs /fake:size=200m -v "$(cygpath -w "$PKGDIR"):/pkg:ro" -e DATABASE_URL="$INNER" "$IMG_SSL" \
  bash -c '( sleep 12; dd if=/dev/zero of=/fake/enche bs=1M count=190 2>/dev/null ) & bash /pkg/deploy/snmp-retention/snmp-retention.sh drain-legacy --execute --data-path /fake --min-free-gb 0.1 --batch-sleep-ms 50' > "$OUT/drain-lowspace.out" 2>&1; RC=$?
check "S7 falta de espaco no meio do drain => rc 75 (PARADO, retomavel)" "$RC" "75"; grep -q "DISK_LOW" "$OUT/drain-lowspace.out" && ok "S7 mensagem DISK_LOW" || ko "S7 mensagem DISK_LOW" "$(tail -2 "$OUT/drain-lowspace.out")"
D1=$(one "select count(*) from \"InterfaceMetricRetentionDay\" where source='LEGACY' and \"verifiedAt\" is not null"); rec INFO "dias verificados apos parada por espaco" "$D1"
( sleep 20; docker kill "$LAB-cli" >/dev/null 2>&1 ) &
docker run --rm --name "$LAB-cli" "${LBL[@]}" --network "container:$LAB" -v "$(cygpath -w "$PKGDIR"):/pkg:ro" -e DATABASE_URL="$INNER" "$IMG_SSL" bash /pkg/deploy/snmp-retention/snmp-retention.sh drain-legacy --execute --data-path /tmp > "$OUT/drain-kill.out" 2>&1; RC=$?
rec INFO "drain com kill -9 (rc ${RC}; 137 esperado)" "$RC"
D2=$(one "select count(*) from \"InterfaceMetricRetentionDay\" where source='LEGACY' and \"verifiedAt\" is not null"); rec INFO "dias verificados apos kill" "$D2"
sleep 3
for t in 1 2 3 4 5 6; do cli drain-legacy --execute --data-path /tmp; rc=$?; [ $rc = 0 ] && break; sleep 5; done
check "S7 retomada conclui o drain (rc 0)" "$rc" "0"; mark drain_end
cat "$CLIOUT" | tail -5 > "$OUT/drain-final.out"

# ---------------------------------------------------------------- S8 verificacao independente, oracle SQL e descarte da legada
cli verify-legacy --data-path /tmp; check "S8 verify-legacy rc" "$?" "0"; grep -q '"ok": true' "$CLIOUT" && ok "S8 verify-legacy ok:true" || ko "S8 verify-legacy ok:true" "$(head -c 400 "$CLIOUT")"
EXACT=$(grep -o '"exact": [0-9]*' "$CLIOUT" | head -1 | tr -dc 0-9); rec INFO "exact (legada < hotStart)" "$EXACT"
cli status --data-path /tmp; HOTSTART=$(python -c "import json,sys;d=json.load(open(sys.argv[1]));p=[x for x in d['partitions'] if not x['default']];print(sorted(x['from'] for x in p)[0])" "$(cygpath -m "$CLIOUT")" 2>/dev/null)
rec INFO "hotStart (primeira particao)" "$HOTSTART"
check "S8 janela quente = 7 dias de retencao + 1 de folga (8 dias)" "$HOTSTART" "$(date -u -d '8 days ago' +%Y-%m-%dT00:00:00.000Z)"
ORA=$(one "select count(*)||'/'||coalesce(sum(c),0) from (select count(*) c from \"InterfaceMetricSample_legacy\" where timestamp < '$HOTSTART' group by \"interfaceId\", date_trunc('hour', timestamp)) t")
AGG=$(one "select count(*)||'/'||coalesce(sum(\"rawCount\"),0) from \"InterfaceMetricHourly\" where \"bucketStart\" < '$HOTSTART' and exists (select 1 from \"InterfaceMetricRetentionDay\" r where r.source='LEGACY' and r.\"dayStart\" = date_trunc('day', \"bucketStart\"))")
check "S8 oraculo SQL independente: (interface,hora)/linhas == agregados" "$AGG" "$ORA"
SIZE_BEFORE=$(docker exec "$LAB" du -sm $DATADIR/base | cut -f1)
cli drop-legacy --execute --confirm-rows 1 --data-path /tmp; check "S8 drop-legacy com confirmacao errada => recusado (rc 1)" "$?" "1"; grep -q "CONFIRM_MISMATCH" "$CLIOUT" && ok "S8 CONFIRM_MISMATCH" || ko "S8 CONFIRM_MISMATCH" "$(tail -2 "$CLIOUT")"
check "S8 legada preservada apos recusa" "$(one "select count(*) from pg_tables where tablename='InterfaceMetricSample_legacy'")" "1"
LEG=$(one 'select count(*) from "InterfaceMetricSample_legacy"')
mark drop; T0=$(date +%s); cli drop-legacy --execute --confirm-rows "$LEG" --data-path /tmp; check "S8 drop-legacy com confirmacao exata rc" "$?" "0"; rec INFO "drop-legacy segundos" "$(( $(date +%s) - T0 ))"; mark drop_end
sleep 2; SIZE_AFTER=$(docker exec "$LAB" du -sm $DATADIR/base | cut -f1)
rec INFO "dados do banco MiB antes -> depois do DROP" "$SIZE_BEFORE -> $SIZE_AFTER"; [ "$SIZE_AFTER" -lt "$SIZE_BEFORE" ] && ok "S8 espaco devolvido ao SO apos o DROP" "$((SIZE_BEFORE-SIZE_AFTER)) MiB" || ko "S8 espaco devolvido"
check "S8 sequencia de ids pertence a tabela nova" "$(one "select pg_get_serial_sequence('\"InterfaceMetricSample\"','id') is not null")" "t"

# ---------------------------------------------------------------- S9 manutencao horaria (sem descarte) e agregados dos dias quentes
mark maintain; cli maintain --execute --data-path /tmp; check "S9 maintain rc" "$?" "0"
cli maintain --execute --data-path /tmp; check "S9 maintain repetido (idempotente)" "$?" "0"
D3=$(one "select count(*) from \"InterfaceMetricHourly\""); rec INFO "linhas de agregado" "$D3"
check "S9 particao DEFAULT existe (protege o poller)" "$(one "select count(*) from pg_inherits i join pg_class c on c.oid=i.inhrelid where i.inhparent='\"InterfaceMetricSample\"'::regclass and pg_get_expr(c.relpartbound,c.oid)='DEFAULT'")" "1"

# ---------------------------------------------------------------- S10 encerra o polling e confere: nada perdido, nenhum erro da API
docker stop -t 8 "$LAB-poller" >/dev/null 2>&1; docker logs "$LAB-poller" > "$OUT/poller.log" 2>&1; docker rm "$LAB-poller" >/dev/null 2>&1
SUM=$(grep '"ev":"summary"' "$OUT/poller.log" | tail -1); echo "$SUM" > "$OUT/poller-resumo.json"
get() { python -c "import json,sys;print(json.loads(sys.argv[1]).get(sys.argv[2]))" "$SUM" "$1"; }
check "S10 gravacoes do polling com falha" "$(get writesFailed)" "0"; check "S10 leituras da API (LATERAL/janela/24h) com falha" "$(get readsFailed)" "0"
MARKED=$(one 'select count(*) from "InterfaceMetricSample" where "outOctets" = 424242'); check "S10 linhas do polling na tabela final == linhas gravadas (nada perdido)" "$MARKED" "$(get rowsWritten)"
check "S10 ids unicos (sem duplicidade) na tabela particionada" "$(one 'select count(*)-count(distinct id) from "InterfaceMetricSample"')" "0"
rec INFO "polling: maior latencia de gravacao ms / maior intervalo sem gravar ms / lentas>1s" "$(get maxWriteMs) / $(get maxGapMs) / $(get slowWrites)"
rec INFO "polling: maior latencia de leitura ms" "$(get maxReadMs)"
# marcas -> pico de WAL por fase
awk 'NR==FNR{m[NR]=$1;n[NR]=$2;c=NR;next}{for(i=1;i<=c;i++){if($1>=m[i]&&(i==c||$1<m[i+1])){if($2>mx[n[i]])mx[n[i]]=$2}}}END{for(k in mx)print "pg_wal pico MiB " k ": " mx[k]}' "$MARKS" "$WALS" | sort | tee -a "$RES"
echo "FIM"
[ "$FAIL" = 0 ]
