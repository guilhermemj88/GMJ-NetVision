#!/usr/bin/env bash
# Smoke pos-publicacao da correcao de performance de /api/hosts (VNT).
# Uso: BASE=http://127.0.0.1:3333 USER=admin PASS=... EXPECT_HOSTS_SHA=<sha> ./smoke.sh
# Sai com codigo != 0 em qualquer falha (o chamador deve reverter a release).
set -uo pipefail

BASE="${BASE:-http://127.0.0.1:3333}"
USER_="${USER_NAME:-admin}"
PASS="${USER_PASS:?defina USER_PASS}"
EXPECT_HOSTS_SHA="${EXPECT_HOSTS_SHA:-}"
GW_URL="${GW_URL:-http://127.0.0.1:3345/mcp}"
GW_TOKEN_FILE="${GW_TOKEN_FILE:-/etc/netvision/mcp-gateway/tunel.token}"
FAIL=0

check() { # nome esperado obtido
  if [ "$2" = "$3" ]; then echo "OK   $1 ($3)"; else echo "FAIL $1 esperado=$2 obtido=$3"; FAIL=1; fi
}

start=$(date +%s%3N)
code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$BASE/health")
set -- $(curl -s -o /dev/null -m 5 -w '%{http_code} %{time_total}' "$BASE/health")
echo "health ${1} em ${2}s"
[ "$1" = "200" ] || FAIL=1
awk -v t="${2}" 'BEGIN{exit !(t < 2)}' || { echo "FAIL health lento: ${2}s"; FAIL=1; }

jar=$(mktemp)
code=$(curl -s -o /dev/null -m 10 -c "$jar" -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -d "{\"usernameOrEmail\":\"$USER_\",\"password\":\"$PASS\"}" "$BASE/api/auth/login")
check "login" "200" "$code"

body=$(mktemp)
set -- $(curl -s -o "$body" -m 60 -b "$jar" -w '%{http_code} %{time_total}' "$BASE/api/hosts")
echo "hosts ${1} em ${2}s ($(stat -c%s "$body") bytes)"
[ "$1" = "200" ] || FAIL=1
awk -v t="${2}" 'BEGIN{exit !(t < 3)}' || { echo "FAIL /api/hosts lento: ${2}s"; FAIL=1; }
sha=$(sha256sum "$body" | cut -d' ' -f1)
if [ -n "$EXPECT_HOSTS_SHA" ]; then check "hosts_sha256" "$EXPECT_HOSTS_SHA" "$sha"; else echo "INFO hosts_sha256=$sha (sem referencia)"; fi

host_id=$(node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync('$body','utf8'));process.stdout.write(d[0]?.id ?? '')")
if [ -n "$host_id" ]; then
  hb=$(mktemp)
  code=$(curl -s -o "$hb" -m 30 -b "$jar" -w '%{http_code}' "$BASE/api/hosts/$host_id")
  check "host_detalhe" "200" "$code"
  echo "INFO host_sha256=$(sha256sum "$hb" | cut -d' ' -f1)"
  rm -f "$hb"
else
  echo "FAIL nao foi possivel obter hostId"; FAIL=1
fi

for rota in /api/bgp/peers /api/alarms; do
  code=$(curl -s -o /dev/null -m 30 -b "$jar" -w '%{http_code}' "$BASE$rota")
  check "rota $rota" "200" "$code"
done

if [ -r "$GW_TOKEN_FILE" ]; then
  tok=$(cat "$GW_TOKEN_FILE")
  resp=$(curl -s -m 120 -X POST -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    -H "Authorization: Bearer $tok" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_pppoe_online","arguments":{}}}' "$GW_URL" \
    | sed -n 's/^data: //p' | tail -1)
  avail=$(printf '%s' "$resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const b=JSON.parse(s);const t=b.result.content.find(c=>c.type==='text').text;const j=JSON.parse(t);console.log(j.available+' '+j.totals.online)}catch(e){console.log('erro -')}})")
  set -- $avail
  check "mcp get_pppoe_online (available)" "true" "${1:-erro}"
  echo "INFO mcp total online=${2:-?}"
else
  echo "INFO token do gateway ilegivel; pule o teste MCP"
fi

rm -f "$jar" "$body"
if [ "$FAIL" -ne 0 ]; then echo "RESULTADO: FALHOU (reverter)"; exit 1; fi
echo "RESULTADO: OK"
