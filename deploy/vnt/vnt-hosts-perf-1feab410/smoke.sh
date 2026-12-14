#!/usr/bin/env bash
# SMOKE POS-DEPLOY — validacao ESTRUTURAL, SEMANTICA e de INVARIANTES.
#
# Nao compara sha256 do corpo HTTP: /api/hosts carrega dados SNMP dinamicos.
# A equivalencia byte a byte existe nos testes com dados congelados (F29/F30),
# nao aqui.
#
# Criterios de desempenho: aquecimento + N amostras; divulga p50 e p95 apenas.
# p99 NAO e calculado com N < 20 amostras (seria um numero inventado).
#
# Uso: sudo ./smoke.sh   (le o baseline do preflight)
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BASE_URL="${BASE_URL:-http://127.0.0.1:3333}"
USER_NAME="${USER_NAME:-admin}"
USER_PASS="${USER_PASS:?defina USER_PASS}"
BASELINE="${BASELINE:-/var/tmp/vnt-hosts-perf-baseline.json}"
SAMPLES="${SAMPLES:-12}"
WARMUP="${WARMUP:-2}"
P50_MAX_MS="${P50_MAX_MS:-3000}"
P95_MAX_MS="${P95_MAX_MS:-6000}"
GW_URL="${GW_URL:-http://127.0.0.1:3345/mcp}"
GW_TOKEN_FILE="${GW_TOKEN_FILE:-/etc/netvision/mcp-gateway/tunel.token}"
FAIL=0

ok()   { echo "OK   $*"; }
bad()  { echo "FAIL $*"; FAIL=1; }
info() { echo "INFO $*"; }

[ -r "$BASELINE" ] || { echo "FAIL baseline ausente ($BASELINE) — rode preflight.sh antes"; exit 1; }

echo "=== 1. saude e autenticacao ==="
read -r code t <<<"$(curl -s -o /dev/null -m 10 -w '%{http_code} %{time_total}' "$BASE_URL/health")"
[ "$code" = "200" ] && ok "health 200 em ${t}s" || bad "health $code"
awk -v t="$t" 'BEGIN{exit !(t < 2)}' || bad "health lento (${t}s > 2s)"

jar="$(mktemp)"
code="$(curl -s -o /dev/null -m 10 -c "$jar" -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -d "{\"usernameOrEmail\":\"$USER_NAME\",\"password\":\"$USER_PASS\"}" "$BASE_URL/api/auth/login")"
[ "$code" = "200" ] && ok "login 200" || bad "login $code"

echo "=== 2. estrutura e invariantes de /api/hosts ==="
body="$(mktemp)"
for i in $(seq 1 "$WARMUP"); do curl -s -o /dev/null -m 120 -b "$jar" "$BASE_URL/api/hosts"; done

times=()
last=""
for i in $(seq 1 "$SAMPLES"); do
  read -r code t <<<"$(curl -s -o "$body" -m 120 -b "$jar" -w '%{http_code} %{time_total}' "$BASE_URL/api/hosts")"
  [ "$code" = "200" ] || { bad "amostra $i status=$code"; break; }
  times+=("$t")
  last="$body"
done

if [ "${#times[@]}" -ge 2 ]; then
  stats="$(printf '%s\n' "${times[@]}" | sort -n | awk -v n="${#times[@]}" '
    { a[NR]=$1 }
    END {
      p50=a[int((n+1)*0.5)];
      p95=a[int((n+1)*0.95)];
      printf "p50=%.2f p95=%.2f max=%.2f n=%d", p50*1000, p95*1000, a[n]*1000, n
    }')"
  info "latencia /api/hosts: $stats"
  p50="$(printf '%s' "$stats" | sed -n 's/.*p50=\([0-9.]*\).*/\1/p')"
  p95="$(printf '%s' "$stats" | sed -n 's/.*p95=\([0-9.]*\).*/\1/p')"
  awk -v v="$p50" -v m="$P50_MAX_MS" 'BEGIN{exit !(v <= m)}' && ok "p50 ${p50}ms <= ${P50_MAX_MS}ms" || bad "p50 ${p50}ms > ${P50_MAX_MS}ms"
  awk -v v="$p95" -v m="$P95_MAX_MS" 'BEGIN{exit !(v <= m)}' && ok "p95 ${p95}ms <= ${P95_MAX_MS}ms" || bad "p95 ${p95}ms > ${P95_MAX_MS}ms"
  if [ "${#times[@]}" -lt 20 ]; then info "p99 omitido (n=${#times[@]} < 20)"; fi
fi

node "$HERE/compare.js" "$last" "$BASELINE" || FAIL=1

echo "=== 3. rotas sensiveis ==="
for rota in /api/bgp /api/alarms /api/maps /api/alert-center; do
  code="$(curl -s -o /dev/null -m 30 -b "$jar" -w '%{http_code}' "$BASE_URL$rota")"
  [ "$code" = "200" ] && ok "$rota 200" || bad "$rota $code"
done

echo "=== 4. detalhe de um host ==="
host_id="$(node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(d[0]?.id??"")' "$last")"
if [ -n "$host_id" ]; then
  code="$(curl -s -o /dev/null -m 30 -b "$jar" -w '%{http_code}' "$BASE_URL/api/hosts/$host_id")"
  [ "$code" = "200" ] && ok "GET /api/hosts/:id 200" || bad "GET /api/hosts/:id $code"
else
  bad "nao foi possivel obter hostId"
fi

echo "=== 5. MCP PPPoE (nao pode regredir) ==="
if [ -r "$GW_TOKEN_FILE" ]; then
  resp="$(curl -s -m 150 -X POST -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $(cat "$GW_TOKEN_FILE")" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pppoe_online","arguments":{}}}' "$GW_URL" \
    | sed -n 's/^data: //p' | tail -1)"
  parsed="$(printf '%s' "$resp" | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      try{const b=JSON.parse(s);const t=b.result.content.find(c=>c.type==="text").text;const j=JSON.parse(t);
        console.log(`${j.available} ${j.totals?.online ?? "-"} ${j.devices?.length ?? 0}`);}
      catch(e){console.log("erro - -");}
    })')"
  set -- $parsed
  [ "$1" = "true" ] && ok "get_pppoe_online available=true (online=$2, devices=$3)" || bad "get_pppoe_online available=$1"
else
  info "token do gateway ilegivel; teste MCP ignorado"
fi

rm -f "$jar" "$body"
echo
if [ "$FAIL" -ne 0 ]; then echo "RESULTADO: FALHOU — ROLLBACK"; exit 1; fi
echo "RESULTADO: OK"
