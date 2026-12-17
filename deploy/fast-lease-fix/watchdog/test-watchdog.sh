#!/usr/bin/env bash
# Teste do watchdog v2 contra um PostgreSQL REAL de laboratorio (container do run-lab.sh). NAO toca producao.
# Cenarios: saudavel, incidente de 01/12, interface DOWN, perfil AUTO UP sem cobertura, SNMP parado, recuperacao,
# sinal da API, API fora, regressao da v1 (QUARENTENA). Alertas entregues a um webhook local que os grava.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
LAB=${LAB_PG_CONTAINER:?defina LAB_PG_CONTAINER (use run-lab.sh)}
WD=${WD_SCRIPT:-$HERE/auto-watchdog.sh}
T=$(mktemp -d)
SHIM=$T/shim; mkdir -p "$SHIM"
# o Git Bash nao tem flock/logger/python3: shims neutros (o servidor real tem todos)
printf '#!/bin/sh\nexit 0\n' > "$SHIM/flock"; printf '#!/bin/sh\nexit 0\n' > "$SHIM/logger"
printf '#!/bin/sh\nexec python "$@"\n' > "$SHIM/python3"; chmod +x "$SHIM"/*
export PATH="$SHIM:$PATH"
PASS=0; FAIL=0
ok() { echo "   PASS  $1"; PASS=$((PASS+1)); }
no() { echo "   FAIL  $1"; FAIL=$((FAIL+1)); }
pg() { docker exec -i "$LAB" psql -U postgres -d netvision -X -A -t -v ON_ERROR_STOP=1 -c "$1" 2>&1; }
docker exec -i "$LAB" psql -U postgres -X -A -t -c "CREATE DATABASE netvision" >/dev/null 2>&1
pg 'DROP TABLE IF EXISTS "Interface","BgpMitigationProfile","BgpMitigationRuntime","InterfaceMetricSample","MitigationAutomationRecord"' >/dev/null
pg 'CREATE TABLE "Interface"(id text primary key, "operStatus" text); CREATE TABLE "BgpMitigationProfile"(id text primary key, mode text, enabled boolean, "interfaceId" text); CREATE TABLE "BgpMitigationRuntime"("profileId" text, "lastSampleAt" timestamp); CREATE TABLE "InterfaceMetricSample"("interfaceId" text, "timestamp" timestamp); CREATE TABLE "MitigationAutomationRecord"(kind text, status text, payload jsonb, "updatedAt" timestamp default now(), "createdAt" timestamp default now());' >/dev/null || { echo "falha ao criar o esquema do laboratorio"; exit 3; }

# --- webhook local: grava cada alerta ---
PORT=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
ALERTS=$T/alerts.jsonl; : > "$ALERTS"
wp() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
ALERTS_W=$(wp "$ALERTS")
cat > "$T/hook.py" <<PY
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n=int(self.headers.get('content-length',0)); open(r'$ALERTS_W','ab').write(self.rfile.read(n)+b'\n'); self.send_response(200); self.end_headers()
    def do_GET(self): self.send_response(200); self.end_headers(); self.wfile.write(b'ok')
    def log_message(self,*a): pass
http.server.HTTPServer(('127.0.0.1',$PORT),H).serve_forever()
PY
python "$(wp "$T/hook.py")" & HOOK=$!
cleanup() { kill "$HOOK" 2>/dev/null; pg "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(3600)%' AND pid<>pg_backend_pid()" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
sleep 1

KEY='netvision:fast-poller:LAB'
hold_lease() { release_lease; ( docker exec -i "$LAB" psql -U postgres -d netvision -X -q -c "SELECT pg_advisory_lock(hashtextextended('$KEY',0)); SELECT pg_sleep(3600)" >/dev/null 2>&1 & ); sleep 2; }
release_lease() { pg "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(3600)%' AND pid<>pg_backend_pid()" >/dev/null; sleep 1; }

JOURNAL_FILE=$T/journal.txt; : > "$JOURNAL_FILE"
printf '#!/bin/sh\ncat "%s"\n' "$JOURNAL_FILE" > "$T/journalctl"; chmod +x "$T/journalctl"
printf 'MITIGATION_FAST_AUTO_ALL_ENFORCE_ENABLED=1\nNETVISION_INSTALLATION_ID=LAB\n' > "$T/apienv"
cat > "$T/conf" <<CONF
WEBHOOK_URL=http://127.0.0.1:$PORT/hook
CHECK_URLS="http://127.0.0.1:$PORT/ok"
HEALTH_URL=http://127.0.0.1:$PORT/health
PHYSICAL_CHECK=0
COVERAGE_FAIL_N=2
COVERAGE_LOG_STALE_MIN=3
CONF
newstate() { rm -rf "$T/sd" "$T/run"; mkdir -p "$T/sd" "$T/run"; : > "$ALERTS"; : > "$JOURNAL_FILE"; }
run_wd() { # <vezes>
  local i; for i in $(seq 1 "$1"); do
    (
      export WD_CONF="$T/conf" WD_STATE_DIR="$T/sd" WD_RUN_DIR="$T/run" WD_UNIT_DIR="$T/unit" NV_PSQL="docker exec -i $LAB psql -U postgres" NV_JOURNALCTL="$T/journalctl" WD_API_ENV_FILE="$T/apienv"
      if [ -n "${WD_DEBUG:-}" ]; then bash -x "$WD" run >>"$T/dbg.log" 2>&1; else bash "$WD" run >/dev/null 2>&1; fi
    )
  done
}
codes() { python "$(wp "$HERE/test-codes.py")" "$ALERTS_W"; }
expect() { # <rotulo> <esperado (ordenado, separado por espaco)>
  local got; got=$(codes)
  [ "$got" = "$2" ] && ok "$1 -> [${got:-nenhum}]" || no "$1: esperado [${2:-nenhum}] obtido [${got:-nenhum}]"
}
seed() { # estado base: I1,I2 UP com amostras; I3 DOWN; I4 UP sem amostra; perfis A1(I1) A2(I2) A3(I3 DOWN) L1(I1) L2(I4)
  local ev=$1 # "fresh" | "stale" -> estado do runtime dos perfis elegiveis A1 A2 L1
  pg 'TRUNCATE "Interface","BgpMitigationProfile","BgpMitigationRuntime","InterfaceMetricSample"' >/dev/null
  pg "INSERT INTO \"Interface\" VALUES ('I1','UP'),('I2','UP'),('I3','DOWN'),('I4','UP');
      INSERT INTO \"BgpMitigationProfile\" VALUES ('A1','AUTO',true,'I1'),('A2','AUTO',true,'I2'),('A3','AUTO',true,'I3'),('L1','ALERT_ONLY',true,'I1'),('L2','ALERT_ONLY',true,'I4');
      INSERT INTO \"InterfaceMetricSample\" VALUES ('I1', now() at time zone 'utc'),('I2', now() at time zone 'utc'),('I3', (now() at time zone 'utc') - interval '40 minutes');" >/dev/null
  local t; [ "$ev" = fresh ] && t="now() at time zone 'utc'" || t="(now() at time zone 'utc') - interval '13 hours'"
  pg "INSERT INTO \"BgpMitigationRuntime\" VALUES ('A1',$t),('A2',$t),('L1',$t),('A3',(now() at time zone 'utc') - interval '13 hours'),('L2',(now() at time zone 'utc') - interval '13 hours')" >/dev/null
}

if [ -n "${WD_DEBUG:-}" ]; then newstate; seed fresh; hold_lease; pg 'TRUNCATE "InterfaceMetricSample"' >/dev/null; ( export WD_CONF="$T/conf" WD_STATE_DIR="$T/sd" WD_RUN_DIR="$T/run"; bash "$WD" selftest 2>&1 | tail -3 ); run_wd 3; echo "--- dbg"; grep -nE "send_|curl|webhook|raise|COLETA|scopes|sql" "$T/dbg.log" | tail -40; echo "--- alerts:"; cat "$ALERTS" | head -3; fi
echo "== S1 saudavel: lease ativa, perfis elegiveis avaliados, interfaces DOWN/sem amostra sem avaliacao"
newstate; seed fresh; hold_lease; run_wd 4; expect "S1 nenhum alerta (DOWN e UP-sem-SNMP nao sao falha do FAST)" ""

echo "== S2 incidente 01/12: lease ausente, motor parado ha 13 h, SNMP e API de pe"
newstate; seed stale; release_lease; run_wd 4
expect "S2 acusa lease ausente e AUTO sem avaliacao" "AUTO_SEM_AVALIACAO LEASE_FAST_AUSENTE"

echo "== S3 so interfaces DOWN sem avaliacao (os 9 AUTO de hoje), lease ativa"
newstate; seed fresh; pg "UPDATE \"BgpMitigationRuntime\" SET \"lastSampleAt\"=(now() at time zone 'utc') - interval '13 hours' WHERE \"profileId\" IN ('A3','L2')" >/dev/null; hold_lease; run_wd 4
expect "S3 nenhum alerta" ""

echo "== S4 perfil AUTO em interface UP sem cobertura (ex.: sem snapshot) e ALERT_ONLY UP sem cobertura"
newstate; seed fresh; hold_lease
pg "UPDATE \"BgpMitigationRuntime\" SET \"lastSampleAt\"=(now() at time zone 'utc') - interval '13 hours' WHERE \"profileId\" IN ('A2','L1')" >/dev/null; run_wd 4
expect "S4 AUTO critico + ALERT_ONLY aviso" "ALERT_ONLY_UP_SEM_COBERTURA AUTO_UP_SEM_COBERTURA"

echo "== S5 coleta SNMP parada (nenhuma amostra recente)"
newstate; seed fresh; hold_lease; pg 'TRUNCATE "InterfaceMetricSample"' >/dev/null; run_wd 4
expect "S5 SNMP parado (e nao 'AUTO parado': sem amostra nao ha perfil elegivel)" "COLETA_SNMP_PARADA"

echo "== S6 recuperacao: depois do incidente, tudo volta -> NORMALIZADO"
newstate; seed stale; release_lease; run_wd 4; : > "$ALERTS"
seed fresh; hold_lease; run_wd 2
expect "S6 normalizacao dos dois alertas" "AUTO_SEM_AVALIACAO:OK LEASE_FAST_AUSENTE:OK"

echo "== S7 sinal da API: 'auto: cobertura'"
newstate; seed fresh; hold_lease
run_wd 3; expect "S7a API antiga (sem o log): sem alerta" ""
printf '{"level":50,"msg":"auto: cobertura","coverage":{"state":"CRITICAL","reasons":["NO_PROFILE_EVALUATED"]}}\n' > "$JOURNAL_FILE"; run_wd 3
expect "S7b API reporta CRITICAL" "COBERTURA_API_CRITICA"
newstate; seed fresh; hold_lease
printf '{"level":30,"msg":"auto: cobertura","coverage":{"state":"OK","reasons":[]}}\n' > "$JOURNAL_FILE"; run_wd 2; : > "$JOURNAL_FILE"; run_wd 4
expect "S7c log some depois de ter sido visto" "COBERTURA_API_SEM_SINAL"

echo "== S8 API fora do ar: nao acusa lease (a v1 acusa API_FORA)"
newstate; seed stale; release_lease; sed -i "s#^HEALTH_URL=.*#HEALTH_URL=http://127.0.0.1:9/health#" "$T/conf"; run_wd 4; sed -i "s#^HEALTH_URL=.*#HEALTH_URL=http://127.0.0.1:$PORT/health#" "$T/conf"
got=$(codes); case "$got" in *LEASE_FAST_AUSENTE*) no "S8 acusou lease com a API fora [$got]";; *) ok "S8 sem LEASE_FAST_AUSENTE [$got]";; esac

echo "== S9 regressao da v1: escopo UNCERTAIN continua gerando QUARENTENA"
newstate; seed fresh; hold_lease; pg "INSERT INTO \"MitigationAutomationRecord\"(kind,status,payload) VALUES ('scope','UNCERTAIN','{}')" >/dev/null; run_wd 2
expect "S9 QUARENTENA preservada" "QUARENTENA"

echo "RESULTADO WATCHDOG: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = 0 ]
