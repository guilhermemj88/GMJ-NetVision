#!/usr/bin/env bash
# Rollback do backport SSH READ-ONLY na VNT.
# Uso: rollback-vnt-ssh-readonly.sh <backup_dir>
#
# Restaura drop-ins, gateway v3 (codigo + config) e reinicia API/MCP/gateway.
# Desabilita a conta svc-mcp-operator (nao apaga o usuario) e remove o env
# dedicado. Nao executa migration, nao apaga historico e nao remove releases
# novas (mantidas para auditoria; limpeza e etapa separada).
set -Eeuo pipefail

BK="${1:?uso: rollback-vnt-ssh-readonly.sh <backup_dir>}"
[[ "$(id -u)" == "0" ]] || { echo "executar como root na VNT" >&2; exit 1; }
[[ -d "$BK" ]] || { echo "backup inexistente: $BK" >&2; exit 1; }
for f in api-dropins-pre mcp-dropins-pre gateway.json.pre mcp_gateway.py.pre server.cjs.pre; do
  [[ -e "$BK/$f" ]] || { echo "backup incompleto: falta $f" >&2; exit 1; }
done

GATEWAY_PY="/opt/netvision-mcp-readonly/mcp_gateway.py"
GATEWAY_CONFIG="/etc/netvision/mcp-gateway/gateway.json"
OPERATOR_ENV="/etc/netvision/mcp-operator.env"
ENV_FILE="/opt/GMJ-NetVision/.env"
EXPECTED_ACTIVE_API_SHA="e2f3867ae3a1287c229a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019"
EXPECTED_ACTIVE_MCP_SHA="53d6c94065181471373ad9e2337ebf6e7a6333faa241fad4e7bb04c401cb1b4f"
EXPECTED_ACTIVE_GATEWAY_SHA="122e6e739ab512cc93d8d68c0ae061ec875cae6e77508f30c38266f5916b1a6e"

sha_of() { sha256sum "$1" | awk '{print $1}'; }
wait_http_200() {
  local url="$1" attempts="${2:-30}" code
  for _ in $(seq 1 "$attempts"); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$url" || true)"
    [[ "$code" == "200" ]] && return 0
    sleep 1
  done
  return 1
}
wait_gateway_version() {
  local expected="$1" attempts="${2:-30}" body
  for _ in $(seq 1 "$attempts"); do
    body="$(curl -fsS --max-time 3 http://127.0.0.1:3345/healthz 2>/dev/null || true)"
    if [[ "$body" == *"\"version\": \"$expected\""* ]]; then
      echo "$body"
      return 0
    fi
    sleep 1
  done
  return 1
}

echo "[1/4] restaurando drop-ins e gateway v3"
rm -rf /etc/systemd/system/netvision-api.service.d
cp -a "$BK/api-dropins-pre" /etc/systemd/system/netvision-api.service.d
rm -rf /etc/systemd/system/netvision-mcp.service.d
cp -a "$BK/mcp-dropins-pre" /etc/systemd/system/netvision-mcp.service.d
install -m 0755 "$BK/mcp_gateway.py.pre" "$GATEWAY_PY"
install -m 0644 "$BK/gateway.json.pre" "$GATEWAY_CONFIG"
rm -f "$OPERATOR_ENV"
[[ "$(sha_of "$GATEWAY_PY")" == "$EXPECTED_ACTIVE_GATEWAY_SHA" ]] || { echo "gateway restaurado com hash inesperado" >&2; exit 1; }

echo "[2/4] desabilitando conta svc-mcp-operator (best effort)"
python3 - "$ENV_FILE" <<'PY' || true
import http.cookiejar, json, sys, urllib.error, urllib.request
env = {}
for line in open(sys.argv[1], encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        env[k.strip()] = v.strip()
base = 'http://127.0.0.1:3333'
jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
op.open(urllib.request.Request(base + '/api/auth/login', data=json.dumps({'usernameOrEmail': env.get('NETVISION_MCP_USERNAME', ''), 'password': env.get('NETVISION_MCP_PASSWORD', '')}).encode(), headers={'content-type': 'application/json'}), timeout=15).read()
users = json.loads(op.open(base + '/api/users', timeout=15).read())
target = next((u for u in users if u.get('username') == 'svc-mcp-operator'), None)
if target is None:
    print('operator_account=ausente')
else:
    req = urllib.request.Request(f'{base}/api/users/{target["id"]}', data=json.dumps({'enabled': False}).encode(), method='PATCH', headers={'content-type': 'application/json'})
    op.open(req, timeout=15).read()
    print('operator_account=disabled')
PY

echo "[3/4] reiniciando servicos"
systemctl daemon-reload
systemctl restart netvision-api
wait_http_200 "http://127.0.0.1:3333/health" 40 || { echo "API nao voltou saudavel" >&2; exit 1; }
systemctl restart netvision-mcp
for _ in $(seq 1 30); do
  if ss -ltn 2>/dev/null | grep -qE '127\.0\.0\.1:3335[[:space:]]'; then break; fi
  sleep 1
done
systemctl restart netvision-mcp-readonly
wait_gateway_version 3 30 >/dev/null || { echo "gateway nao voltou a versao 3" >&2; exit 1; }

echo "[4/4] verificacao"
[[ "$(systemctl show -p WorkingDirectory --value netvision-api)" == "/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z" ]] || { echo "API nao voltou ao release anterior" >&2; exit 1; }
[[ "$(systemctl show -p WorkingDirectory --value netvision-mcp)" == "/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213" ]] || { echo "MCP nao voltou ao release anterior" >&2; exit 1; }
[[ "$(sha_of "/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z/dist/server.cjs")" == "$EXPECTED_ACTIVE_API_SHA" ]] || { echo "hash da API anterior diverge" >&2; exit 1; }
[[ "$(sha_of "/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213/dist/server.js")" == "$EXPECTED_ACTIVE_MCP_SHA" ]] || { echo "hash do MCP anterior diverge" >&2; exit 1; }
TOKEN="$(cat /etc/netvision/mcp-gateway/tunel.token)"
curl -sS -m 15 -X POST http://127.0.0.1:3345/mcp -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' > /tmp/rollback-gateway-tools.sse
python3 - /tmp/rollback-gateway-tools.sse <<'PY'
import json, sys
raw = open(sys.argv[1], encoding='utf-8', errors='replace').read()
count = None
for line in raw.splitlines():
    if line.startswith('data: '):
        obj = json.loads(line[6:])
        tools = (obj.get('result') or {}).get('tools')
        if isinstance(tools, list):
            count = len(tools)
assert count == 33, count
print('rollback_gateway_tools=33')
PY
rm -f /tmp/rollback-gateway-tools.sse
echo "ROLLBACK_SSH_READONLY_VNT_OK releases_novas_preservadas_para_auditoria"
