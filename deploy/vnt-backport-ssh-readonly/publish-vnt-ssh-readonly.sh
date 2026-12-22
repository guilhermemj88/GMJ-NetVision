#!/usr/bin/env bash
# Publicacao controlada do backport SSH READ-ONLY na VNT.
#
# PREPARADO, NAO EXECUTADO. Executar como root SOMENTE na janela autorizada,
# com o stage contendo os artefatos validados:
#   server.cjs                    bundle da API (SHA 8d2c7354...)
#   vnt-ssh-readonly-backport.patch
#   patch-ssh-readonly.cjs        patch do MCP (33 -> 34 no server.js; 64 -> 65 tools)
#   mcp_gateway.py                gateway v4 (SHA 74bda933...)
#   apply-gateway-v4-vnt.py
#   rollback-vnt-ssh-readonly.sh
#
# Uso: publish-vnt-ssh-readonly.sh --confirm --stage <dir> [--no-auto-rollback]
#
# NAO executa migrations, nao altera equipamentos, nao habilita SSH, nao apaga
# historico. Altera apenas API (novo release + drop-in), MCP (novo release +
# drop-in + conta de servico OPERATOR), gateway (v4 + config) e reinicia os
# tres servicos. Backup verificavel em /opt/GMJ-NetVision-backups/vnt-ssh-readonly-<TS>.
set -Eeuo pipefail

CONFIRM=0
STAGE=""
AUTO_ROLLBACK=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm) CONFIRM=1; shift ;;
    --stage) STAGE="${2:?--stage <dir>}"; shift 2 ;;
    --no-auto-rollback) AUTO_ROLLBACK=0; shift ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
done
if [[ "$CONFIRM" != "1" ]]; then
  echo "uso: publish-vnt-ssh-readonly.sh --confirm --stage <dir> [--no-auto-rollback]" >&2
  exit 2
fi
if [[ "$(id -u)" != "0" ]]; then
  echo "executar como root na VNT" >&2
  exit 1
fi
[[ -d "$STAGE" ]] || { echo "stage inexistente: $STAGE" >&2; exit 1; }
for f in server.cjs vnt-ssh-readonly-backport.patch patch-ssh-readonly.cjs mcp_gateway.py apply-gateway-v4-vnt.py rollback-vnt-ssh-readonly.sh; do
  [[ -f "$STAGE/$f" ]] || { echo "stage incompleto: falta $f" >&2; exit 1; }
done

ACTIVE_API_RELEASE="/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z"
ACTIVE_MCP_RELEASE="/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213"
EXPECTED_ACTIVE_API_SHA="e2f3867ae3a1287c29a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019"
EXPECTED_ACTIVE_MCP_SHA="53d6c94065181471373ad9e2337ebf6e7a6333faa241fad4e7bb04c401cb1b4f"
EXPECTED_ACTIVE_GATEWAY_SHA="122e6e739ab512cc93d8d68c0ae061ec875cae6e77508f30c38266f5916b1a6e"
EXPECTED_CANDIDATE_API_SHA="8d2c7354cdda71045614e1df0485cccef9972bcc2188e1230ba0a80ecd7da7b9"
EXPECTED_PATCHED_MCP_SHA="5f2e60cd519beed5fbbc92dd0506e1f86f7bdf59f09e54705adcdb8b02f5fe84"
EXPECTED_GATEWAY_V4_SHA="74bda933e8b1fe0e44b892056170e52589e831071f5f8bb3e4d0b60f75970c6f"
GATEWAY_PY="/opt/netvision-mcp-readonly/mcp_gateway.py"
GATEWAY_CONFIG="/etc/netvision/mcp-gateway/gateway.json"
OPERATOR_USER="svc-mcp-operator"
OPERATOR_ENV="/etc/netvision/mcp-operator.env"
API_URL="http://127.0.0.1:3333"
ENV_FILE="/opt/GMJ-NetVision/.env"

WORK="$(mktemp -d /tmp/vnt-ssh-publish.XXXXXX)"
chmod 0700 "$WORK"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
NEW_API="/opt/GMJ-NetVision-releases/vnt-ssh-readonly-$TS"
NEW_MCP="/opt/GMJ-NetVision-releases/mcp-ssh-readonly-$TS"
BK=""
MUTATED=0
MCP_DROPIN=""
OPERATOR_DROPIN=""
API_DROPIN=""

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

fail() {
  echo "ERRO: $*" >&2
  if [[ "$MUTATED" == "1" && "$AUTO_ROLLBACK" == "1" && -n "$BK" && -d "$BK" ]]; then
    echo "Executando rollback automatico a partir de $BK ..." >&2
    if ! bash "$STAGE/rollback-vnt-ssh-readonly.sh" "$BK"; then
      echo "ATENCAO: rollback automatico falhou. Executar manualmente: bash $STAGE/rollback-vnt-ssh-readonly.sh $BK" >&2
    fi
  fi
  exit 1
}
trap 'fail "comando falhou (linha $LINENO): $BASH_COMMAND"' ERR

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

# Extrai tool names de uma resposta SSE/JSON do MCP.
parse_tools_sse() {
  python3 - "$1" "$2" <<'PY'
import json, sys
raw = open(sys.argv[1], encoding='utf-8', errors='replace').read()
payload = None
for line in raw.splitlines():
    if line.startswith('data: '):
        try:
            obj = json.loads(line[6:])
        except ValueError:
            continue
        if isinstance(obj, dict) and isinstance(obj.get('result'), dict) and isinstance(obj['result'].get('tools'), list):
            payload = obj
if payload is None:
    try:
        obj = json.loads(raw)
        if isinstance(obj, dict) and isinstance(obj.get('result'), dict) and isinstance(obj['result'].get('tools'), list):
            payload = obj
    except ValueError:
        pass
if payload is None:
    sys.stderr.write('resposta tools/list invalida\n')
    sys.exit(2)
names = sorted(t['name'] for t in payload['result']['tools'] if isinstance(t, dict) and isinstance(t.get('name'), str))
with open(sys.argv[2], 'w', encoding='utf-8') as out:
    out.write('\n'.join(names) + '\n')
print(f'tools={len(names)}')
PY
}

list_upstream_tools() {
  runuser -u netvision-mcp-gw -- curl -sS -m 15 -X POST http://127.0.0.1:3335/mcp \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' > "$1"
}

list_gateway_tools() {
  local token
  token="$(cat /etc/netvision/mcp-gateway/tunel.token)"
  curl -sS -m 15 -X POST http://127.0.0.1:3345/mcp \
    -H "Authorization: Bearer $token" -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' > "$1"
}

ensure_operator_account() {
  python3 - "$ENV_FILE" "$OPERATOR_ENV" "$OPERATOR_USER" <<'PY'
import http.cookiejar, json, os, secrets, sys, tempfile, urllib.error, urllib.request

env_file, out_file, username = sys.argv[1:4]
env = {}
for line in open(env_file, encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        key, value = line.split('=', 1)
        env[key.strip()] = value.strip()

base = 'http://127.0.0.1:3333'
jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={'content-type': 'application/json'})
    try:
        with opener.open(req, timeout=15) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw.decode('utf-8', 'replace')[:200]
        raise SystemExit(f'HTTP {exc.code} em {method} {path}: {parsed}')

call('POST', '/api/auth/login', {
    'usernameOrEmail': env.get('NETVISION_MCP_USERNAME', ''),
    'password': env.get('NETVISION_MCP_PASSWORD', ''),
})
_, users = call('GET', '/api/users')
existing = next((u for u in (users or []) if u.get('username') == username), None)
password = secrets.token_urlsafe(32)
if existing:
    if existing.get('role') != 'OPERATOR':
        raise SystemExit(f'{username} existe com papel {existing.get("role")}; abortando')
    call('POST', f'/api/users/{existing["id"]}/password', {'password': password})
    if not existing.get('enabled', True):
        call('PATCH', f'/api/users/{existing["id"]}', {'enabled': True})
else:
    call('POST', '/api/users', {
        'username': username,
        'email': 'svc-mcp-operator@vnt.local',
        'name': 'MCP Operator (VNT)',
        'password': password,
        'role': 'OPERATOR',
        'enabled': True,
    })

# Verifica que o login OPERATOR funciona (sessao nova) e que a rota existe.
jar2 = http.cookiejar.CookieJar()
op2 = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar2))
req = urllib.request.Request(base + '/api/auth/login', data=json.dumps({'usernameOrEmail': username, 'password': password}).encode(), headers={'content-type': 'application/json'})
with op2.open(req, timeout=15) as resp:
    me = json.loads(resp.read())
if (me.get('user') or {}).get('role') != 'OPERATOR':
    raise SystemExit('conta OPERATOR nao autenticou como OPERATOR')
probe = urllib.request.Request(base + '/api/hosts/__probe__/ssh/read', data=json.dumps({'operation': 'VERSION'}).encode(), headers={'content-type': 'application/json'})
try:
    op2.open(probe, timeout=15)
except urllib.error.HTTPError as exc:
    body = json.loads(exc.read() or b'{}')
    if exc.code != 404 or body.get('code') != 'HOST_NOT_FOUND':
        raise SystemExit(f'rota SSH inesperada para OPERATOR: HTTP {exc.code} {body}')
else:
    raise SystemExit('rota SSH deveria retornar 404 para host inexistente')

directory = os.path.dirname(out_file) or '.'
fd, tmp = tempfile.mkstemp(prefix='.mcp-operator.', dir=directory)
try:
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write(f'NETVISION_MCP_USERNAME={username}\nNETVISION_MCP_PASSWORD={password}\n')
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, out_file)
    os.chmod(out_file, 0o600)
finally:
    if os.path.exists(tmp):
        os.unlink(tmp)
print('operator_ready user=svc-mcp-operator role=OPERATOR')
PY
}

# ------------------------------------------------------------------ preflight
echo "[1/8] preflight"
[[ "$(systemctl show -p WorkingDirectory --value netvision-api)" == "$ACTIVE_API_RELEASE" ]] || fail "netvision-api nao esta no release esperado"
[[ "$(sha_of "$ACTIVE_API_RELEASE/dist/server.cjs")" == "$EXPECTED_ACTIVE_API_SHA" ]] || fail "hash da API ativa diverge do esperado"
[[ "$(systemctl show -p WorkingDirectory --value netvision-mcp)" == "$ACTIVE_MCP_RELEASE" ]] || fail "netvision-mcp nao esta no release esperado"
[[ "$(sha_of "$ACTIVE_MCP_RELEASE/dist/server.js")" == "$EXPECTED_ACTIVE_MCP_SHA" ]] || fail "hash do MCP ativo diverge do esperado"
[[ "$(sha_of "$GATEWAY_PY")" == "$EXPECTED_ACTIVE_GATEWAY_SHA" ]] || fail "gateway ativo nao e o v3 esperado"
curl -fsS --max-time 3 http://127.0.0.1:3345/healthz | grep -q '"version": "3"' || fail "gateway ativo nao reporta versao 3"
wait_http_200 "$API_URL/health" 5 || fail "API ativa sem /health 200"
[[ "$(sha_of "$STAGE/server.cjs")" == "$EXPECTED_CANDIDATE_API_SHA" ]] || fail "bundle candidato da API com hash inesperado"
[[ "$(sha_of "$STAGE/mcp_gateway.py")" == "$EXPECTED_GATEWAY_V4_SHA" ]] || fail "mcp_gateway.py do stage nao e o v4 esperado"
node --check "$STAGE/server.cjs" || fail "bundle candidato da API invalido"
FREE_MB="$(df -Pm /opt | awk 'NR==2{print $4}')"
MEM_MB="$(awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo)"
[[ "$FREE_MB" -ge 200 ]] || fail "pouco espaco livre em /opt: ${FREE_MB}MB"
[[ "$MEM_MB" -ge 512 ]] || fail "pouca memoria disponivel: ${MEM_MB}MB"
if compgen -G "/etc/systemd/system/netvision-api.service.d/*ssh-readonly*.conf" >/dev/null; then fail "drop-in SSH READ-ONLY ja existe na API"; fi
if compgen -G "/etc/systemd/system/netvision-mcp.service.d/*ssh-readonly*.conf" >/dev/null; then fail "drop-in SSH READ-ONLY ja existe no MCP"; fi
if [[ -e "$OPERATOR_ENV" ]]; then fail "$OPERATOR_ENV ja existe; revisar antes de publicar"; fi
if [[ -e "$NEW_API" || -e "$NEW_MCP" ]]; then fail "release candidato ja existe para $TS"; fi
list_upstream_tools "$WORK/pre-upstream.sse"
parse_tools_sse "$WORK/pre-upstream.sse" "$WORK/pre-upstream.txt" | grep -q '^tools=64$' || fail "MCP ativo deveria expor 64 ferramentas"
list_gateway_tools "$WORK/pre-gateway.sse"
parse_tools_sse "$WORK/pre-gateway.sse" "$WORK/pre-gateway.txt" | grep -q '^tools=33$' || fail "gateway ativo deveria expor 33 ferramentas ao tunel"
python3 -I "$STAGE/apply-gateway-v4-vnt.py" --config "$GATEWAY_CONFIG" --gateway "$STAGE/mcp_gateway.py" > "$WORK/gateway-dryrun.txt"
grep -q '^hermes_tools=34$' "$WORK/gateway-dryrun.txt" || fail "dry-run do gateway v4 nao resultou em 34 ferramentas para o Hermes"
grep -q '^openai-tunel_tools=33$' "$WORK/gateway-dryrun.txt" || fail "dry-run do gateway v4 alteraria o tunel"
echo "preflight_ok api=$EXPECTED_ACTIVE_API_SHA mcp=$EXPECTED_ACTIVE_MCP_SHA gateway=v3 tools=64/33 free=${FREE_MB}MB mem=${MEM_MB}MB"

# --------------------------------------------------------------------- backup
echo "[2/8] backup"
BK="/opt/GMJ-NetVision-backups/vnt-ssh-readonly-$TS"
install -d -m 0750 "$BK"
cp -a /etc/systemd/system/netvision-api.service.d "$BK/api-dropins-pre"
cp -a /etc/systemd/system/netvision-mcp.service.d "$BK/mcp-dropins-pre"
cp -a /etc/systemd/system/netvision-mcp-readonly.service "$BK/netvision-mcp-readonly.service.pre"
if [[ -d /etc/systemd/system/netvision-mcp-readonly.service.d ]]; then
  cp -a /etc/systemd/system/netvision-mcp-readonly.service.d "$BK/mcp-readonly-dropins-pre"
fi
cp -a "$GATEWAY_PY" "$BK/mcp_gateway.py.pre"
install -m 0600 "$GATEWAY_CONFIG" "$BK/gateway.json.pre"
cp -a "$ACTIVE_MCP_RELEASE/dist" "$BK/mcp-dist-pre"
install -m 0600 "$ACTIVE_API_RELEASE/dist/server.cjs" "$BK/server.cjs.pre"
[[ -f "$ACTIVE_API_RELEASE/BUILD.json" ]] && cp -a "$ACTIVE_API_RELEASE/BUILD.json" "$BK/BUILD.json.pre"
cp "$WORK/pre-upstream.txt" "$BK/mcp-tools-pre.txt"
cp "$WORK/pre-gateway.txt" "$BK/gateway-tools-pre.txt"
cp "$WORK/gateway-dryrun.txt" "$BK/gateway-v4-dryrun.txt"
{
  echo "ts_utc=$TS"
  echo "active_api_release=$ACTIVE_API_RELEASE"
  echo "active_api_sha=$(sha_of "$ACTIVE_API_RELEASE/dist/server.cjs")"
  echo "active_mcp_release=$ACTIVE_MCP_RELEASE"
  echo "active_mcp_sha=$(sha_of "$ACTIVE_MCP_RELEASE/dist/server.js")"
  echo "active_gateway_sha=$(sha_of "$GATEWAY_PY")"
  echo "gateway_config_sha=$(sha_of "$GATEWAY_CONFIG")"
} > "$BK/pre-hashes.txt"
systemctl show netvision-api netvision-mcp netvision-mcp-readonly -p Id -p ActiveState -p MainPID -p NRestarts > "$BK/systemd-pre.txt" 2>&1 || true
sha256sum "$BK"/api-dropins-pre/* "$BK"/mcp-dropins-pre/* "$BK/mcp_gateway.py.pre" "$BK/gateway.json.pre" "$BK/server.cjs.pre" > "$BK/backup-hashes.txt"
cat > "$BK/README-rollback.txt" <<EOF
Backup da publicacao do backport SSH READ-ONLY na VNT ($TS).
Rollback: bash $STAGE/rollback-vnt-ssh-readonly.sh $BK
Nao ha migration nem alteracao de schema; nenhum dump de banco foi feito.
EOF
echo "backup_ok $BK"

# ------------------------------------------------------------------- mutate
MUTATED=1

echo "[3/8] releases candidatos"
install -d -m 0755 "$NEW_API/dist"
ln -s /opt/GMJ-NetVision/node_modules "$NEW_API/node_modules"
install -m 0644 "$STAGE/server.cjs" "$NEW_API/dist/server.cjs"
install -m 0644 "$STAGE/vnt-ssh-readonly-backport.patch" "$NEW_API/vnt-ssh-readonly-backport.patch"
cat > "$NEW_API/BUILD.json" <<EOF
{
  "release": "vnt-ssh-readonly-$TS",
  "created_utc": "$TS",
  "base_release": "vnt-pppoe-20261221T225530Z",
  "api_sha256": "$(sha_of "$STAGE/server.cjs")",
  "gateway_v4_sha256": "$(sha_of "$STAGE/mcp_gateway.py")",
  "description": "backport SSH READ-ONLY: POST /api/hosts/:hostId/ssh/read + ssh_read_host (sem migrations)"
}
EOF
[[ "$(sha_of "$NEW_API/dist/server.cjs")" == "$EXPECTED_CANDIDATE_API_SHA" ]] || fail "hash do novo server.cjs diverge"
node --check "$NEW_API/dist/server.cjs" || fail "node --check do novo server.cjs falhou"
[[ "$(stat -c %i "$NEW_API/dist/server.cjs")" != "$(stat -c %i "$ACTIVE_API_RELEASE/dist/server.cjs")" ]] || fail "novo server.cjs compartilha inode com o ativo"

cp -al "$ACTIVE_MCP_RELEASE" "$NEW_MCP"
rm -f "$NEW_MCP/dist/server.js"
cp "$ACTIVE_MCP_RELEASE/dist/server.js" "$WORK/mcp-server-base.js"
node "$STAGE/patch-ssh-readonly.cjs" "$WORK/mcp-server-base.js" "$WORK/mcp-server.patched.js" >/dev/null
node --check "$WORK/mcp-server.patched.js" || fail "node --check do MCP patchado falhou"
[[ "$(sha_of "$WORK/mcp-server.patched.js")" == "$EXPECTED_PATCHED_MCP_SHA" ]] || fail "hash do MCP patchado diverge do esperado"
install -m 0644 "$WORK/mcp-server.patched.js" "$NEW_MCP/dist/server.js"
install -m 0644 "$STAGE/patch-ssh-readonly.cjs" "$NEW_MCP/patch-ssh-readonly.cjs"
[[ "$(sha_of "$ACTIVE_MCP_RELEASE/dist/server.js")" == "$EXPECTED_ACTIVE_MCP_SHA" ]] || fail "release ativo do MCP foi alterado"
[[ "$(sha_of "$NEW_MCP/dist/server.js")" == "$EXPECTED_PATCHED_MCP_SHA" ]] || fail "server.js novo do MCP com hash inesperado"
echo "releases_ok api=$NEW_API mcp=$NEW_MCP"

echo "[4/8] conta de servico OPERATOR"
ensure_operator_account
[[ -f "$OPERATOR_ENV" && "$(stat -c %a "$OPERATOR_ENV")" == "600" ]] || fail "mcp-operator.env ausente ou com permissao incorreta"
echo "operator_ok env=$OPERATOR_ENV mode=600"

longest_z_prefix() {
  local dir="$1" max=0 base prefix n
  for f in "$dir"/*.conf; do
    [[ -e "$f" ]] || continue
    base="$(basename "$f")"
    prefix="${base%%[!z]*}"
    n="${#prefix}"
    [[ "$n" -gt "$max" ]] && max="$n"
  done
  printf 'z%.0s' $(seq 1 $((max + 1)))
}

echo "[5/8] drop-ins"
API_Z="$(longest_z_prefix /etc/systemd/system/netvision-api.service.d)"
MCP_Z="$(longest_z_prefix /etc/systemd/system/netvision-mcp.service.d)"
API_DROPIN="/etc/systemd/system/netvision-api.service.d/${API_Z}-ssh-readonly.conf"
MCP_DROPIN="/etc/systemd/system/netvision-mcp.service.d/${MCP_Z}-ssh-readonly.conf"
OPERATOR_DROPIN="/etc/systemd/system/netvision-mcp.service.d/${MCP_Z}z-mcp-operator.conf"
cat > "$WORK/api-dropin.conf" <<EOF
[Service]
WorkingDirectory=$NEW_API
ExecStart=
ExecStart=/usr/bin/node $NEW_API/dist/server.cjs
EOF
cat > "$WORK/mcp-dropin.conf" <<EOF
[Service]
WorkingDirectory=$NEW_MCP
ExecStart=
ExecStart=/usr/bin/node $NEW_MCP/dist/server.js
EOF
cat > "$WORK/operator-dropin.conf" <<EOF
[Service]
EnvironmentFile=$OPERATOR_ENV
EOF
install -m 0644 "$WORK/api-dropin.conf" "$API_DROPIN"
install -m 0644 "$WORK/mcp-dropin.conf" "$MCP_DROPIN"
install -m 0644 "$WORK/operator-dropin.conf" "$OPERATOR_DROPIN"
echo "dropins_ok $API_DROPIN $MCP_DROPIN $OPERATOR_DROPIN"

echo "[6/8] gateway v4"
install -m 0755 "$STAGE/mcp_gateway.py" "$GATEWAY_PY"
[[ "$(sha_of "$GATEWAY_PY")" == "$EXPECTED_GATEWAY_V4_SHA" ]] || fail "gateway v4 instalado com hash inesperado"
python3 -I "$STAGE/apply-gateway-v4-vnt.py" --apply --config "$GATEWAY_CONFIG" --gateway "$GATEWAY_PY" | tee "$WORK/gateway-apply.txt"
grep -q '^hermes_tools=34$' "$WORK/gateway-apply.txt" || fail "gateway v4 nao configurou 34 ferramentas para o Hermes"
echo "gateway_config_ok"

echo "[7/8] cutover"
systemctl daemon-reload
systemctl restart netvision-api
wait_http_200 "$API_URL/health" 40 || fail "API nao voltou saudavel"
systemctl is-active --quiet netvision-api || fail "netvision-api inativo"
systemctl restart netvision-mcp
for _ in $(seq 1 30); do
  if ss -ltn 2>/dev/null | grep -qE '127\.0\.0\.1:3335[[:space:]]'; then break; fi
  sleep 1
done
systemctl is-active --quiet netvision-mcp || fail "netvision-mcp inativo"
list_upstream_tools "$WORK/post-upstream.sse"
parse_tools_sse "$WORK/post-upstream.sse" "$WORK/post-upstream.txt" | tee "$WORK/post-upstream-count.txt"
grep -q '^tools=65$' "$WORK/post-upstream-count.txt" || fail "MCP novo deveria expor 65 ferramentas"
grep -qx 'ssh_read_host' "$WORK/post-upstream.txt" || fail "ssh_read_host ausente no MCP novo"
if grep -vxF -f "$WORK/post-upstream.txt" "$WORK/pre-upstream.txt" | grep -q .; then
  fail "ferramentas preexistentes do MCP foram removidas"
fi
systemctl restart netvision-mcp-readonly
wait_gateway_version 4 30 >/dev/null || fail "gateway nao reporta versao 4"
systemctl is-active --quiet netvision-mcp-readonly || fail "netvision-mcp-readonly inativo"
list_gateway_tools "$WORK/post-gateway.sse"
parse_tools_sse "$WORK/post-gateway.sse" "$WORK/post-gateway.txt" | tee "$WORK/post-gateway-count.txt"
grep -q '^tools=33$' "$WORK/post-gateway-count.txt" || fail "tunel deveria continuar com 33 ferramentas"
if ! diff -u "$WORK/pre-gateway.txt" "$WORK/post-gateway.txt" >/dev/null; then
  fail "catalogo do tunel mudou apos a publicacao"
fi
echo "cutover_ok"

echo "[8/8] pos-verificacao"
[[ "$(systemctl show -p WorkingDirectory --value netvision-api)" == "$NEW_API" ]] || fail "API nao esta no release novo"
[[ "$(systemctl show -p WorkingDirectory --value netvision-mcp)" == "$NEW_MCP" ]] || fail "MCP nao esta no release novo"
[[ "$(sha_of "$ACTIVE_API_RELEASE/dist/server.cjs")" == "$EXPECTED_ACTIVE_API_SHA" ]] || fail "release anterior da API foi alterado"
[[ "$(sha_of "$ACTIVE_MCP_RELEASE/dist/server.js")" == "$EXPECTED_ACTIVE_MCP_SHA" ]] || fail "release anterior do MCP foi alterado"
python3 - "$OPERATOR_ENV" <<'PY'
import http.cookiejar, json, sys, urllib.error, urllib.request
env = {}
for line in open(sys.argv[1], encoding='utf-8'):
    if '=' in line:
        k, v = line.strip().split('=', 1)
        env[k] = v
base = 'http://127.0.0.1:3333'
jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
req = urllib.request.Request(base + '/api/auth/login', data=json.dumps({'usernameOrEmail': env['NETVISION_MCP_USERNAME'], 'password': env['NETVISION_MCP_PASSWORD']}).encode(), headers={'content-type': 'application/json'})
with op.open(req, timeout=15) as resp:
    role = json.loads(resp.read())['user']['role']
assert role == 'OPERATOR', role
req = urllib.request.Request(base + '/api/hosts/__probe__/ssh/read', data=json.dumps({'operation': 'VERSION'}).encode(), headers={'content-type': 'application/json'})
try:
    op.open(req, timeout=15)
except urllib.error.HTTPError as exc:
    body = json.loads(exc.read() or b'{}')
    assert exc.code == 404 and body.get('code') == 'HOST_NOT_FOUND', (exc.code, body)
print('operator_api_probe=ok')
PY
cat > "$BK/post-verify.txt" <<EOF
post_verify_utc=$(date -u +%FT%TZ)
api_release=$NEW_API
api_sha=$(sha_of "$NEW_API/dist/server.cjs")
mcp_release=$NEW_MCP
mcp_sha=$(sha_of "$NEW_MCP/dist/server.js")
gateway_sha=$(sha_of "$GATEWAY_PY")
gateway_version=4
mcp_tools=65
tunnel_tools=33
hermes_tools=34
EOF
systemctl show netvision-api netvision-mcp netvision-mcp-readonly -p Id -p ActiveState -p MainPID -p NRestarts > "$BK/systemd-post.txt" 2>&1 || true
echo "PUBLICACAO_SSH_READONLY_VNT_OK backup=$BK api=$NEW_API mcp=$NEW_MCP"
echo "Rollback: bash $STAGE/rollback-vnt-ssh-readonly.sh $BK"
