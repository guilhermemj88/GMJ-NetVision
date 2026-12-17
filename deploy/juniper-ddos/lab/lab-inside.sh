#!/usr/bin/env bash
# Dentro do container systemd descartavel, SEM REDE (so loopback). Pacotes REAIS de producao (f81158b/fb855a4) e os novos, PostgreSQL 18 REAL,
# API em modo REAL (nao demo). MX204 e n8n falsos. MCPs/observer sao stubs. Nenhum equipamento, nenhuma mensagem real.
set -u
. /lab/stage/release.env.sh
S=/lab/stage; REL=$S/91-juniper-ddos-release.sh; L=/lab/e2e; mkdir -p $L
SD=/etc/systemd/system; DI=$SD/netvision-api.service.d; WDI=$SD/netvision-web.service.d
A=/opt/netvision-auto-activate/releases; W=/opt/GMJ-NetVision-web-responsive/releases
z() { printf 'z%.0s' $(seq 1 "$1"); }
[ -x /usr/bin/node ] || ln -sf "$(command -v node)" /usr/bin/node
P=0; F=0
ok() { if [ "$1" = 0 ]; then echo "LAB PASS  $2"; P=$((P+1)); else echo "LAB FAIL  $2"; F=$((F+1)); grep -E ' FAIL |NO-GO|FALHA:' /tmp/out 2>/dev/null | head -8 | sed 's/^/      >>/'; tail -25 /tmp/out 2>/dev/null | sed 's/^/      /'; fi; }
is() { [ "$2" = "$3" ]; local r=$?; [ $r = 0 ] || echo "      obtido='$2' esperado='$3'"; ok $r "$1"; }
export SETTLE=5 SETTLE_WEB=3 HEALTH_WAIT=60 COLLECT_WAIT=180 MONITOR_INTERVAL=15
export MX_HOST=127.0.0.1 KEY_SRC=$L/client
run() { bash "$REL" "$@" > /tmp/out 2>&1; RC=$?; return $RC; }
SU=postgresql://postgres:lab@127.0.0.1
PSQL() { psql -X -A -t -q "$SU/netvision" ; }
pg() { echo "$1" > /lab/pg.cmd; local i; for i in $(seq 1 60); do [ -e /lab/pg.cmd ] || return 0; sleep 1; done; return 1; } # o PostgreSQL vive no container vizinho
Q() { echo "$1" | PSQL 2>&1; }

echo "== preparo"
for i in $(seq 1 60); do psql -X -Atqc 'select 1' "$SU/postgres" >/dev/null 2>&1 && break; sleep 1; done
psql -X -q -v ON_ERROR_STOP=1 "$SU/postgres" -c "create role netvision login password 'lab'" -c 'create database netvision owner netvision' || { echo "postgres nao subiu"; exit 9; }
mkdir -p "$A/$JN_A_API_SHA" "$W/$JN_A_WEB_SHA" /etc/netvision/vsi-diagnostic-batch /etc/netvision/vsi-diagnostic-approvals "$DI" "$WDI"
tar -xzf /lab/prev-api.tar.gz -C "$A/$JN_A_API_SHA" --no-same-owner; tar -xzf /lab/prev-web.tar.gz -C "$W/$JN_A_WEB_SHA" --no-same-owner
mkdir -p "$W/$JN_A_WEB_SHA/web/apps/web/.next/cache/images"
chown -R root:root /opt/netvision-auto-activate /opt/GMJ-NetVision-web-responsive; chmod -R go+rX,go-w /opt/netvision-auto-activate /opt/GMJ-NetVision-web-responsive
# as 49 migrations da base, registradas como o Prisma registra
export PGPASSWORD=lab; U=postgresql://netvision:lab@127.0.0.1/netvision
psql -q "$U" -c 'CREATE TABLE "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ, "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)'
for d in "$A/$JN_A_API_SHA"/apps/api/prisma/migrations/*/; do n=$(basename "$d"); psql -q -X -v ON_ERROR_STOP=1 "$U" -f "$d/migration.sql" > /tmp/mig.out 2>&1 || { echo "migration $n falhou"; tail -3 /tmp/mig.out; exit 9; }
  psql -q "$U" -c "insert into \"_prisma_migrations\" values (gen_random_uuid()::text, '$(sha256sum "$d/migration.sql" | cut -c1-64)', now(), '$n', null, null, now(), 1)"; done
is "base: 49 migrations aplicadas em PostgreSQL 18 real" "$(Q 'select count(*) from _prisma_migrations')" 49
H=host-31edc946-cc8d-49b1-9330-12fb04f4bd37
Q "insert into \"Device\" (id,name,\"displayName\",hostname,ip,\"managementIp\",vendor,\"deviceType\",source,\"snmpEnabled\",\"updatedAt\") values ('$H','VTA-MX204-BGP-01','VTA-MX204-BGP-01','VTA-MX204-BGP-01','127.0.0.1','127.0.0.1','JUNIPER','router','LAB',true,now());
insert into \"Interface\" (id,\"deviceId\",name,\"ifIndex\",\"adminStatus\",\"updatedAt\") values ('if-c','$H','ae0.3530',623,'UP',now()),('if-s','$H','ae0.3078',704,'UP',now()),('if-t','$H','ae0.3505',624,'UP',now());
insert into \"Alarm\" (id,\"deviceId\",\"interfaceId\",type,message,\"endedAt\",\"startedAt\",\"updatedAt\") values ('antigo','$H','if-c','INTERFACE_DOWN','alarme antigo',now() - interval '1 hour',now() - interval '2 hours',now());"
( while :; do echo "insert into \"InterfaceMetricSample\" (\"interfaceId\",\"inOctets\",\"outOctets\",\"rxBps\",\"txBps\",\"operStatus\",timestamp) select id,1,1,39590,68961749,'UP',(now() at time zone 'utc') from \"Interface\" where id like 'if-%';" | PSQL >/dev/null 2>&1; sleep 2; done ) & FEED=$!
command -v ssh-keygen >/dev/null || { echo 'imagem sem ssh-keygen'; exit 9; }
ssh-keygen -q -t ed25519 -N '' -f $L/client; ssh-keygen -q -t ed25519 -N '' -f $L/mx_host_key
export KEY_FP=$(ssh-keygen -lf $L/client.pub | awk '{print $2}')
/usr/bin/node /lab/fakes.cjs "$A/$JN_A_API_SHA" $L > $L/fakes.out 2>&1 & FAKES=$!
sleep 2; export MX_HOST_KEY=$(cat $L/mx_host_key.fp)
echo '{"profiles":[{"operations":["VERSION","LSR"]}]}' > /etc/netvision/vsi-diagnostic-access.json; echo '{"version":1,"profiles":[],"provenance":{}}' > /etc/netvision/vsi-diagnostic-batch/profiles.json
chmod 600 /etc/netvision/vsi-diagnostic-access.json /etc/netvision/vsi-diagnostic-batch/profiles.json
printf '[Service]\nExecStart=/bin/sleep infinity\n' > $SD/netvision-fast-observer.service
printf '[Unit]\nRequires=netvision-api.service\nAfter=netvision-api.service\n[Service]\nExecStart=/bin/sleep infinity\n' > $SD/netvision-mcp.service
echo 'require("http").createServer((q, r) => r.end("ok")).listen(3343, "127.0.0.1");' > /opt/stub-mcp-vsi.cjs
printf '[Unit]\nRequires=netvision-api.service\nAfter=netvision-api.service\n[Service]\nExecStart=/usr/bin/node /opt/stub-mcp-vsi.cjs\n' > $SD/netvision-mcp-vsi.service
printf '[Service]\nExecStart=/bin/false\nTimeoutStopSec=30\n' > $SD/netvision-api.service
cat > "$DI/$(z 40)-lab.conf" <<EOF
[Service]
Environment=NODE_ENV=production DEMO_MODE=false HOST=127.0.0.1 PORT=3333 SNMP_POLLING_ENABLED=false NETVISION_INSTALLATION_ID=LAB MITIGATION_LAB_MARKER=1
Environment=DATABASE_URL=$U?schema=public DEFAULT_ADMIN_PASSWORD=lab-descartavel CREDENTIAL_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64 -w0)
Environment=VSI_DIAGNOSTIC_ENABLED=true VSI_DIAGNOSTIC_ACCESS_FILE=/etc/netvision/vsi-diagnostic-access.json VSI_DIAGNOSTIC_APPROVAL_DIR=/etc/netvision/vsi-diagnostic-approvals
Environment=VSI_DIAGNOSTIC_BATCH_ENABLED=true VSI_DIAGNOSTIC_BATCH_DIR=/etc/netvision/vsi-diagnostic-batch
Environment=VSI_MCP_DENIED_HOST_IDS=host-377c554a-8d1e-47c4-baa4-f258693b4d91
EOF
printf '[Service]\nWorkingDirectory=%s/apps/api\nExecStart=\nExecStart=/usr/bin/node %s/apps/api/dist/server.cjs\n' "$A/$JN_A_API_SHA" "$A/$JN_A_API_SHA" > "$DI/$(z 55)-seg-p03.conf"
printf '[Service]\nExecStart=/usr/bin/node apps/web/server.js\nEnvironment=NODE_ENV=production PORT=3000 HOSTNAME=127.0.0.1 NETVISION_INSTALLATION_ID=IMPLANTAR\n' > $SD/netvision-web.service
printf '[Service]\nWorkingDirectory=%s/web\n' "$W/$JN_A_WEB_SHA" > "$WDI/$(z 48)z-seg-web.conf"
printf '[Service]\nDynamicUser=yes\nNoNewPrivileges=yes\nCapabilityBoundingSet=\nProtectSystem=strict\nPrivateTmp=yes\n' > "$WDI/$(z 48)zz-seg-web-usuario.conf"
systemctl daemon-reload; systemctl start netvision-api netvision-web netvision-mcp netvision-mcp-vsi netvision-fast-observer
for i in $(seq 1 60); do [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3333/health)" = 200 ] && [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login)" = 200 ] && break; sleep 1; done
systemctl is-active netvision-api netvision-web > /tmp/out 2>&1; B=$?; ok $B "base: API f81158b (modo real) e Web fb855a4 (sem root) no ar"
[ $B = 0 ] || { journalctl -u netvision-api --no-pager -n 25 -o cat | cut -c1-240; journalctl -u netvision-web --no-pager -n 10 -o cat | cut -c1-200; exit 9; }
API=http://127.0.0.1:3333; J=$API/api/bgp/mitigation/juniper-liberar
login() { curl -s -m 10 -c $L/cookie -H 'content-type: application/json' -d '{"usernameOrEmail":"admin","password":"lab-descartavel"}' $API/api/auth/login > /dev/null; }
code() { curl -s -m 60 -b $L/cookie -o /tmp/body -w '%{http_code}' -H 'content-type: application/json' "$@"; }
jq_() { python3 -I -c 'import json,sys
d=json.load(open("/tmp/body"))
for k in sys.argv[1].split("."): d=d[int(k)] if isinstance(d,list) else d[k]
print(d if not isinstance(d,bool) else str(d).lower())' "$1"; }
execs() { [ -f $L/mx.log ] && grep -c '"exec":"op ' $L/mx.log || { [ -f $L/mx.log ] || echo 0; }; }
posts() { [ -f $L/n8n.log ] && wc -l < $L/n8n.log || echo 0; }
ev() { Q "select coalesce(string_agg(kind || ':' || cliente, ',' order by \"observedAt\", \"createdAt\"), '') from \"JuniperDdosMitigationEvent\" where kind in ('BASELINE','BASELINE_DIVERTED','ENTRY','RECOVERY')"; }
nt() { Q "select coalesce(string_agg(cliente || ':' || kind || ':' || status, ',' order by \"createdAt\"), '') from \"JuniperDdosNotification\""; }
cycles() { local n=$(( $(execs) + $1 )) i; for i in $(seq 1 "${2:-120}"); do [ "$(execs)" -ge "$n" ] && { sleep 2; return 0; }; sleep 1; done; return 1; }
until_is() { local i; for i in $(seq 1 "$3"); do [ "$($1)" = "$2" ] && return 0; sleep 1; done; return 1; }
control() { code -X PUT -d "$1" $J/control; }
state() { { systemctl show netvision-api netvision-web -p MainPID; find /etc/netvision -type f -print0 | sort -z | xargs -0 sha256sum; ls "$DI" "$WDI"; Q 'select count(*) from _prisma_migrations'; } | sha256sum; }
today() { [ "$(tr '\0' ' ' < /proc/$(systemctl show netvision-api -p MainPID --value)/cmdline)" = "/usr/bin/node $A/$JN_A_API_SHA/apps/api/dist/server.cjs " ] && [ "$(readlink /proc/$(systemctl show netvision-web -p MainPID --value)/cwd)" = "$W/$JN_A_WEB_SHA/web/apps/web" ]; }

echo "== scripts de publicacao"
S0=$(state)
run check --stage $S; [ $RC = 0 ] && [ "$S0" = "$(state)" ]; ok $? "check: aprovado, somente leitura"; grep -E 'AVISO|WARN' /tmp/out | sed 's/^/      /'
run install --stage $S; [ $RC = 0 ] && [ ! -e "$A/$JN_SHA" ] && [ "$S0" = "$(state)" ]; ok $? "install sem --execute: so plano"
cp -a $S /lab/stage-adulterado; printf 'x' >> /lab/stage-adulterado/$JN_API_PKG; run install --stage /lab/stage-adulterado --execute; [ $RC != 0 ] && [ ! -e "$A/$JN_SHA" ]; ok $? "pacote adulterado: recusado"; rm -rf /lab/stage-adulterado
run migrate --stage $S --backup x --execute; [ $RC = 3 ] && [ "$S0" = "$(state)" ]; ok $? "migrate antes da instalacao: recusado sem tocar no banco"
run install --stage $S --execute; [ $RC = 0 ] && [ -d "$A/$JN_SHA" ] && [ "$S0" = "$(state)" ]; ok $? "install: releases ao lado, sem restart"; cp /tmp/out /lab/out-install.log
run activate --stage $S --com-vsi-mac --execute; [ $RC = 3 ] && [ ! -e "$DI/$(z 57)-juniper-ddos.conf" ] && grep -q 'migration nao aplicada' /tmp/out && grep -q 'chave dedicada ausente' /tmp/out; ok $? "activate sem migration e sem chave: recusado sem escrever"
run config; [ $RC = 0 ] && [ ! -e /etc/netvision/keys ]; ok $? "config sem --execute: so plano"
(KEY_FP=SHA256:errada; export KEY_FP; run config --execute; [ $RC != 0 ] && [ ! -e /etc/netvision/keys ]); ok $? "config com impressao digital errada: recusado"
run config --execute; [ $RC = 0 ] && [ "$(stat -c '%U %a' /etc/netvision/keys/mx204-ddos/id_ed25519)" = "root 600" ] && ! grep -q 'PRIVATE' /tmp/out; ok $? "config: chave root 0600, variaveis 0600, nada impresso"
! grep -qE 'PRIVATE KEY|PASSWORD|TOKEN|SECRET' /etc/netvision/ddos-juniper-liberar.env && ! grep -q CENTRAL /etc/netvision/ddos-juniper-liberar.env; ok $? "arquivo de variaveis sem segredo e com a Central desligada"
run migrate --stage $S --execute; [ $RC = 3 ]; ok $? "migrate sem --backup: recusado"
run migrate --stage $S --backup lab.manifest.json; [ $RC = 0 ] && [ "$(Q 'select count(*) from _prisma_migrations')" = 49 ]; ok $? "migrate sem --execute: so plano"
Q 'create table "JuniperDdosNotification" (x int)'; run migrate --stage $S --backup lab.manifest.json --execute; [ $RC = 3 ] && [ "$(Q 'select count(*) from _prisma_migrations')" = 49 ]; ok $? "migrate com resto de tabela: recusado, banco intacto"; Q 'drop table "JuniperDdosNotification"'
Q 'create schema outro; create function bloqueia() returns event_trigger language plpgsql as $$ begin if tg_tag = '"'CREATE INDEX'"' then raise exception '"'falha simulada'"'; end if; end $$; create event trigger falha on ddl_command_start execute function bloqueia()'
run migrate --stage $S --backup lab.manifest.json --execute; [ $RC = 4 ] && grep -q 'desfeita por inteiro' /tmp/out && [ "$(Q 'select count(*) from _prisma_migrations')" = 49 ] && [ "$(Q "select count(*) from pg_tables where tablename like 'JuniperDdos%'")" = 0 ] && [ "$(Q "select count(*) from pg_enum where enumlabel = 'JUNIPER_DDOS_MITIGATION'")" = 0 ]; ok $? "migrate que falha no meio: tudo desfeito (tabelas, enum e registro)"
Q 'drop event trigger falha; drop function bloqueia(); drop schema outro'
run migrate --stage $S --backup lab.manifest.json --execute; [ $RC = 0 ] && [ "$(Q 'select count(*) from _prisma_migrations')" = 50 ] && today; ok $? "migrate: aplicada com a API antiga no ar"; cp /tmp/out /lab/out-migrate.log
run migrate --stage $S --backup lab.manifest.json --execute; [ $RC = 0 ] && grep -q 'nada a fazer' /tmp/out; ok $? "migrate repetida: nada a fazer"
login; is "API antiga le alarmes e Central depois da migration" "$(code "$API/api/alert-center?state=ALL") $(code $API/api/alarms)" "200 200"
run activate --stage $S --execute; [ $RC = 3 ] && grep -q 'com-vsi-mac' /tmp/out; ok $? "base A sem --com-vsi-mac: recusado"
S1=$(state); run activate --stage $S --com-vsi-mac; [ $RC = 0 ] && [ "$S1" = "$(state)" ]; ok $? "activate sem --execute: so plano"; cp /tmp/out /lab/out-plano.log
printf '[Service]\nExecStart=\nExecStart=/bin/true\n' > "$DI/$(z 60)-posterior.conf"; run activate --stage $S --com-vsi-mac --execute; [ $RC = 3 ] && [ ! -e "$DI/$(z 57)-juniper-ddos.conf" ]; ok $? "drop-in posterior: recusado sem escrever"; rm -f "$DI/$(z 60)-posterior.conf"; systemctl daemon-reload
chmod 644 /etc/netvision/keys/mx204-ddos/id_ed25519; run activate --stage $S --com-vsi-mac --execute; [ $RC = 3 ]; ok $? "chave com permissao aberta: recusado"; chmod 600 /etc/netvision/keys/mx204-ddos/id_ed25519
falha() { printf '[Service]\nExecStartPre=/bin/sh -c '"'"'case "$$PWD" in *%s*) exit 1;; esac'"'"'\n' "${JN_SHA}" > "$2/$(z 30)-lab-falha.conf"; systemctl daemon-reload
  HEALTH_WAIT=20 run activate --stage $S --com-vsi-mac --execute; [ $RC = 4 ] && grep -q "$3" /tmp/out && grep -q 'retorno CONCLUIDO' /tmp/out && today && [ ! -e "$DI/$(z 57)-juniper-ddos.conf" ]; ok $? "$1: retorno automatico para f81158b/fb855a4"; cp /tmp/out "/lab/out-falha-$(basename $2).log"; rm -f "$2/$(z 30)-lab-falha.conf"; systemctl daemon-reload; }
falha "API nova nao sobe" "$DI" 'restart da API falhou'
falha "Web nova nao sobe" "$WDI" 'restart da Web falhou'
run activate --stage $S --com-vsi-mac --execute; [ $RC = 0 ] && grep -q 'ATUALIZACAO CONCLUIDA' /tmp/out && ! grep -q ' FAIL ' /tmp/out; ok $? "ativacao completa, sem FAIL"; cp /tmp/out /lab/out-ativacao.log; grep ATUALIZACAO /tmp/out
[ $RC = 0 ] || { grep -E " FAIL |NO-GO|FALHA" /tmp/out; echo "ENSAIO ABORTADO: $P PASS, $F FAIL"; kill $FEED $FAKES 2>/dev/null; exit 1; }
is "publicada com tudo desligado: 0 conexoes ao MX204 e 0 POST ao n8n" "$(execs)$(posts)" "00"

echo "== homologacao: consulta manual com o monitor desligado"
login; code $J/monitor >/dev/null; is "monitor DESLIGADO, permitido pelo servidor, Central desligada" "$(jq_ state) $(jq_ permitted.monitor) $(jq_ centralEnabled)" "DISABLED true false"
is "consulta manual: 200" "$(code -X POST -d '{}' $J/refresh)" 200; is "3 clientes lidos por SSH com chave" "$(jq_ lastSuccess.parse.rows.0.cliente) $(jq_ lastSuccess.parse.rows.2.modo) $(jq_ lastSuccess.parse.complete)" "CETRO observar true"
is "consulta manual nao grava estado, evento nem notificacao" "$(Q 'select (select count(*) from "JuniperDdosMitigationState") || (select count(*) from "JuniperDdosMitigationEvent")::text || (select count(*) from "JuniperDdosNotification")::text')" 000
is "parametro de cliente e recusado" "$(code -X POST -d '{"cliente":"CETRO"}' $J/refresh)" 400
code $J/traffic > /dev/null; is "trafego SNMP associado a ae0.3530" "$(jq_ rows.0.match)" MATCHED
sleep 20; is "20 s depois: nenhuma consulta sozinha" "$(execs)" 1

echo "== monitor ligado, Telegram desligado"
is "canal NETWORK_ALARMS configurado (n8n falso)" "$(code -X POST -d '{"name":"lab","purpose":"NETWORK_ALARMS","enabled":true,"outboundUrl":"http://127.0.0.1:5678/netvision-alarmes","outboundToken":"token-de-laboratorio"}' $API/api/media/integrations)" 200
is "ligar sem confirmacao: 400" "$(control '{"monitorEnabled":true}')" 400
is "ADMIN liga o monitor" "$(control '{"monitorEnabled":true,"confirm":true}')" 200
cycles 1 60; is "1a coleta: so baseline" "$(ev)" "BASELINE:"
echo CETRO > $L/mx.mode; until_is ev "BASELINE:,ENTRY:CETRO" 60; ok $? "entrada detectada e gravada"
is "Telegram desligado: registrada e nao enviada" "$(nt) $(posts)" "CETRO:ENTRY:MEDIA_OFF 0"
cycles 2; is "mitigacao permanece: nada repetido" "$(ev)" "BASELINE:,ENTRY:CETRO"
echo normal > $L/mx.mode; until_is ev "BASELINE:,ENTRY:CETRO,RECOVERY:CETRO" 60; ok $? "saida detectada"; is "nenhum POST ao n8n com o Telegram desligado" "$(posts)" 0

echo "== Telegram ligado"
is "ADMIN liga o Telegram" "$(control '{"mediaEnabled":true,"confirm":true}')" 200
cycles 1; is "ligar nao dispara nada retroativo" "$(posts)" 0
echo CETRO > $L/mx.mode; until_is posts 1 60; ok $? "entrada: 1 mensagem"
grep -q 'DDoS — Mitigação Juniper\\n\\nEquipamento: BHE-VTA-MX204-BGP-01\\nCliente: CETRO\\nInterface: ae0.3530\\nModo: desviar\\nSituação: mitigado — DESVIADO (mitigacao)\\nDetectado em: ' $L/n8n.log && grep -q '"purpose":"NETWORK_ALARMS"' $L/n8n.log; ok $? "texto no modelo pedido, canal NETWORK_ALARMS"
cycles 2; is "mitigacao permanece: 1 mensagem" "$(posts)" 1
systemctl restart netvision-api; for i in $(seq 1 60); do [ "$(curl -s -o /dev/null -w '%{http_code}' $API/health)" = 200 ] && break; sleep 1; done; cycles 2; is "API reiniciada durante a mitigacao: estado mantido, nada repetido" "$(posts) $(Q "select count(*) from \"JuniperDdosMitigationEvent\" where kind = 'ENTRY'")" "1 2"
login; code $J/monitor > /dev/null; is "depois do restart a tela mostra a mitigacao ativa e o horario da deteccao" "$(jq_ divertedClients.0) $(jq_ clients.0.startKnown)" "CETRO true"

echo "== falhas de comunicacao"
echo trunc > $L/mx.mode; cycles 2; is "saida cortada: ninguem e dado como recuperado" "$(Q "select state from \"JuniperDdosMitigationState\" where cliente = 'CETRO'") $(posts)" "DIVERTED 1"
echo CETRO > $L/mx.mode; cycles 1; echo changed > $L/mx.mode; N=$(execs); sleep 20; is "script alterado no equipamento: nao e executado" "$(execs)" "$N"
echo CETRO > $L/mx.mode; cycles 1; kill -STOP $FAKES; DET=0; for i in $(seq 1 70); do [ "$(ss -Htn state established state syn-sent dst "$MX_HOST:2222" | wc -l)" -gt 0 ] && DET=1; sleep 1; done; kill -CONT $FAKES; is "o gate de conexao enxerga uma sessao aberta com o MX204" $DET 1; code $J/monitor > /dev/null
is "MX204 sem resposta por 70 s (timeout): falha registrada, mitigacao preservada" "$(Q "select detail in ('TIMEOUT','SSH_UNAVAILABLE') from \"JuniperDdosMitigationEvent\" where kind = 'COLLECTION_UNAVAILABLE' order by \"observedAt\" desc limit 1") $(Q "select state from \"JuniperDdosMitigationState\" where cliente = 'CETRO'")" "t DIVERTED"
cycles 1 120; is "cada periodo de falha registrado uma vez e fechado" "$(Q "select count(*) filter (where kind = 'COLLECTION_UNAVAILABLE') || '/' || count(*) filter (where kind = 'COLLECTION_RESTORED') from \"JuniperDdosMitigationEvent\"")" 3/3
is "nenhuma mensagem repetida pelas falhas" "$(posts)" 1
pg stop; sleep 25; echo normal > $L/mx.mode; sleep 5; pg start; until_is posts 2 120; ok $? "PostgreSQL reiniciado: o monitor volta sozinho e a saida ocorrida no intervalo e avisada"
cycles 2; is "uma saida, sem repeticao" "$(posts) $(Q "select count(*) from \"JuniperDdosMitigationEvent\" where kind = 'RECOVERY' and cliente = 'CETRO'")" "2 2"

echo "== falhas do n8n e reenvio"
echo 500 > $L/n8n.mode; echo SUPERNET > $L/mx.mode; until_is posts 3 60; sleep 2; is "n8n com erro 500: FAILED, nova tentativa agendada" "$(Q "select status from \"JuniperDdosNotification\" where cliente = 'SUPERNET'")" FAILED
echo ok > $L/n8n.mode; until_is posts 4 120; sleep 2; is "n8n voltou: entregue uma vez (2 tentativas)" "$(Q "select status || ':' || attempts from \"JuniperDdosNotification\" where cliente = 'SUPERNET'")" SENT:2
echo hang > $L/n8n.mode; echo SUPERNET,ORFAO > $L/mx.mode; until_is posts 5 60; sleep 13; ID=$(Q "select id from \"JuniperDdosNotification\" where cliente = 'ORFAO'"); is "n8n recebe e nao responde: UNCERTAIN" "$(Q "select status from \"JuniperDdosNotification\" where id = '$ID'")" UNCERTAIN
echo ok > $L/n8n.mode; cycles 3; is "resultado incerto nao se repete sozinho (cliente sem interface SNMP)" "$(posts)" 5
login; is "ADMIN reenvia com confirmacao" "$(code -X POST -d '{"confirm":true}' $J/notifications/$ID/resend)" 200; is "reenvio entregue uma vez" "$(jq_ status) $(posts)" "SENT 6"
is "reenviar de novo: recusado" "$(code -X POST -d '{"confirm":true}' $J/notifications/$ID/resend) $(posts)" "409 6"
code "$J/events?limit=100" > /dev/null; is "historico mostra o resultado do Telegram" "$(python3 -I -c 'import json; print(sum(1 for e in json.load(open("/tmp/body"))["items"] if (e.get("notification") or {}).get("status") == "SENT"))')" 4
echo normal > $L/mx.mode; until_is posts 8 90; ok $? "multiplos clientes saem: uma mensagem por cliente"
is "tabela Alarm intocada (Central desligada)" "$(Q 'select count(*) || string_agg(type::text, '"','"') from "Alarm"')" 1INTERFACE_DOWN

echo "== desligamento e sigilo"
run off; [ $RC = 0 ] && [ "$(Q 'select "monitorEnabled" from "JuniperDdosMonitorControl"')" = t ]; ok $? "off sem --execute: so plano"
PID0=$(systemctl show netvision-api -p MainPID --value); run off --execute; [ $RC = 0 ]; ok $? "off: desliga no banco"; sleep 3; N=$(execs); sleep 35; is "sem restart, nenhuma consulta depois do off" "$(execs) $(systemctl show netvision-api -p MainPID --value)" "$N $PID0"
is "consulta manual continua disponivel" "$(code -X POST -d '{}' $J/refresh)" 200
is "so os dois comandos da allowlist sairam por SSH" "$(grep -o '"exec":"[^"]*"' $L/mx.log | sort -u | tr '\n' ' ')" '"exec":"file checksum sha-256 /var/db/scripts/op/ddos_liberar.py" "exec":"op ddos_liberar.py" '
is "so autenticacao por chave" "$(grep -o '"auth":"[^"]*"' $L/mx.log | sort -u)" '"auth":"publickey"'
! journalctl -u netvision-api --no-pager -o cat | grep -qE 'token-de-laboratorio|BEGIN OPENSSH|lab-descartavel'; ok $? "log da API sem token, chave ou senha"
[ "$(Q "select count(*) from \"JuniperDdosNotification\" where alarm::text ~ 'token-de-laboratorio|PRIVATE' or coalesce(error,'') ~ 'http|token'")" = 0 ]; ok $? "fila no banco sem token, URL ou chave"

echo "== preservacao e retorno"
for u in /api/diagnostics/status /api/vsi-mcp/web/status; do is "VSI/MCP respondem com sessao: $u" "$(code $API$u)" 200; done
run verify; grep -q "$JN_SHA" /tmp/out; ok $? "verify"; sed 's/^/      /' /tmp/out
control '{"monitorEnabled":true,"confirm":true}' > /dev/null
Q "insert into \"Alarm\" (id,\"deviceId\",\"interfaceId\",type,message,\"updatedAt\") values ('novo','$H','if-c','JUNIPER_DDOS_MITIGATION','pior caso',now())"
run rollback; [ $RC = 0 ] && [ -e "$DI/$(z 57)-juniper-ddos.conf" ]; ok $? "rollback sem --execute: so plano"
run rollback --execute; [ $RC = 0 ] && today; ok $? "rollback: f81158b/fb855a4 (com alarme do tipo novo plantado: guardado e retirado)"; cp /tmp/out /lab/out-rollback.log
is "retorno: alarme novo guardado em arquivo, alarme antigo preservado, chaves desligadas" "$(cat /var/lib/netvision-release-juniper/alarmes-juniper-*.jsonl | wc -l) $(Q 'select string_agg(id, '"','"') from "Alarm"') $(Q 'select "monitorEnabled"::text from "JuniperDdosMonitorControl"')" "1 antigo false"
login; is "API antiga le alarmes e Central depois do retorno" "$(code "$API/api/alert-center?state=ALL") $(code $API/api/alarms)" "200 200"
N=$(execs); sleep 35; is "depois do retorno: nenhuma consulta ao MX204" "$(execs)" "$N"
is "migration e historico permanecem (aditivos)" "$(Q 'select count(*) from _prisma_migrations') $(Q 'select count(*) > 0 from "JuniperDdosMitigationEvent"')" "50 t"
run activate --stage $S --com-vsi-mac --execute; [ $RC = 0 ]; ok $? "reativacao depois do retorno, de novo com tudo desligado"; N=$(execs); sleep 20; is "reativada: nenhuma consulta sozinha" "$(execs)" "$N"
run rollback --execute; [ $RC = 0 ] && today; ok $? "segundo retorno"
kill $FEED $FAKES 2>/dev/null
echo "ENSAIO: $P PASS, $F FAIL"; [ $F = 0 ]
