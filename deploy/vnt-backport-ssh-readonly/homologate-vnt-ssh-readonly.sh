#!/usr/bin/env bash
# Homologacao real do ssh_read_host na VNT (SOMENTE LEITURA).
#
# Executar SOMENTE apos a publicacao autorizada. Nao habilita SSH, nao altera
# equipamentos, nao desconecta sessoes e nao grava configuracao. Usa o MCP
# upstream (127.0.0.1:3335) como o usuario do gateway (netvision-mcp-gw), que e
# o mesmo caminho MCP -> API -> SSH; a conta OPERATOR vem de
# /etc/netvision/mcp-operator.env.
#
# Uso: homologate-vnt-ssh-readonly.sh <output_dir> [--hosts host1,host2]
set -Eeuo pipefail

OUT_DIR="${1:?uso: homologate-vnt-ssh-readonly.sh <output_dir> [--hosts host1,host2]}"
shift || true
ONLY_HOSTS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --hosts) ONLY_HOSTS="${2:?--hosts host1,host2}"; shift 2 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
done
[[ "$(id -u)" == "0" ]] || { echo "executar como root na VNT" >&2; exit 1; }
OPERATOR_ENV="${OPERATOR_ENV:-/etc/netvision/mcp-operator.env}"
[[ -f "$OPERATOR_ENV" ]] || { echo "credencial OPERATOR ausente: $OPERATOR_ENV" >&2; exit 1; }
install -d -m 0750 "$OUT_DIR"

python3 - "$OUT_DIR" "$OPERATOR_ENV" "$ONLY_HOSTS" <<'PY'
import http.cookiejar, json, os, re, subprocess, sys, time, urllib.error, urllib.request
from datetime import datetime, timezone

out_dir, operator_env, only_raw = sys.argv[1:4]
only = {x.strip() for x in only_raw.split(',') if x.strip()}
env = {}
for line in open(operator_env, encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        env[k.strip()] = v.strip()

base = 'http://127.0.0.1:3333'
jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
op.open(urllib.request.Request(base + '/api/auth/login', data=json.dumps({
    'usernameOrEmail': env['NETVISION_MCP_USERNAME'],
    'password': env['NETVISION_MCP_PASSWORD'],
}).encode(), headers={'content-type': 'application/json'}), timeout=15).read()
hosts = json.loads(op.open(base + '/api/hosts', timeout=20).read())
if not isinstance(hosts, list):
    raise SystemExit('resposta inesperada de /api/hosts')

GENERAL_OPS = [
    'VERSION',
    'SYSTEM_RESOURCES',
    'INTERFACES_STATUS',
    'BGP_PEERS',
    'MPLS_LDP',
    'MPLS_LSP',
    'ROUTING_TABLE',
    'LLDP_NEIGHBORS',
]
INTERFACE_RE = re.compile(r'^(?:100GE|40GE|25GE|10GE|GigabitEthernet|Ethernet|Eth-Trunk)\d')

def parse_sse_tool(raw: str):
    for line in raw.splitlines():
        if not line.startswith('data: '):
            continue
        try:
            obj = json.loads(line[6:])
        except ValueError:
            continue
        result = obj.get('result') if isinstance(obj, dict) else None
        if not isinstance(result, dict):
            continue
        content = result.get('content')
        if isinstance(content, list) and content and isinstance(content[0], dict) and isinstance(content[0].get('text'), str):
            try:
                return json.loads(content[0]['text'])
            except ValueError:
                return {'ok': False, 'status': None, 'error': 'resposta MCP nao-JSON'}
        if isinstance(result.get('tools'), list):
            return {'ok': True, 'result': result}
    return {'ok': False, 'status': None, 'error': 'SSE sem result'}

def call_ssh_tool(host_id: str, operation: str, params=None):
    arguments = {'hostId': host_id, 'operation': operation}
    if params:
        arguments.update(params)
    payload = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'ssh_read_host', 'arguments': arguments}}
    proc = subprocess.run([
        'runuser', '-u', 'netvision-mcp-gw', '--', 'curl', '-sS', '-m', '120',
        '-X', 'POST', 'http://127.0.0.1:3335/mcp',
        '-H', 'content-type: application/json',
        '-H', 'accept: application/json, text/event-stream',
        '--data', json.dumps(payload),
    ], capture_output=True, text=True, timeout=140)
    if proc.returncode != 0:
        return {'ok': False, 'status': None, 'error': f'curl rc={proc.returncode}'}
    return parse_sse_tool(proc.stdout)

def summarize(api):
    if not isinstance(api, dict):
        return {'outcome': 'UNEXPECTED', 'status': None, 'code': 'INVALID_RESPONSE'}
    status = api.get('status')
    body = api.get('body') if isinstance(api.get('body'), dict) else {}
    if api.get('ok') and status == 200 and isinstance(body, dict):
        sections = body.get('sections') if isinstance(body.get('sections'), list) else []
        compact = [{'name': s.get('name'), 'ok': bool(s.get('ok')), **({'error': s.get('error')} if s.get('error') else {})} for s in sections if isinstance(s, dict)]
        all_ok = bool(compact) and all(s['ok'] for s in compact)
        return {
            'outcome': 'OK' if all_ok else 'PARTIAL',
            'status': status,
            'code': 'OK' if all_ok else 'SECTION_ERROR',
            'operation': body.get('operation'),
            'platform': body.get('platform'),
            'durationMs': body.get('durationMs'),
            'sections': compact,
        }
    code = body.get('code') if isinstance(body, dict) else None
    return {'outcome': 'ERROR', 'status': status, 'code': code, 'message': body.get('message') if isinstance(body, dict) else api.get('error')}

def classify(host, operation, summary):
    state = ((host.get('sourceHealth') or {}).get('SSH') or {}).get('state')
    enabled = bool(host.get('sshEnabled'))
    model = (host.get('model') or '').upper()
    if not enabled and summary['status'] == 409 and summary['code'] == 'SSH_DISABLED':
        summary['outcome'] = 'EXPECTED_SSH_DISABLED'
    elif enabled and state != 'CONNECTED' and summary['status'] == 502:
        summary['outcome'] = 'EXPECTED_BLOCKED_BY_SSH'
    elif operation == 'OPTICAL_TRANSCEIVERS' and model.startswith('NE8000') and summary['status'] == 422 and summary['code'] == 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM':
        summary['outcome'] = 'EXPECTED_NOT_SUPPORTED'
    elif summary['outcome'] in ('OK', 'PARTIAL'):
        pass
    else:
        summary['outcome'] = 'UNEXPECTED'
    return summary

results = []
targets = [h for h in hosts if not only or h.get('hostname') in only]
if only:
    missing = sorted(only - {h.get('hostname') for h in hosts})
    if missing:
        print('hosts_ausentes=' + ','.join(missing))

for host in targets:
    hostname = host.get('hostname')
    vendor = host.get('vendor')
    model = host.get('model')
    enabled = bool(host.get('sshEnabled'))
    state = ((host.get('sourceHealth') or {}).get('SSH') or {}).get('state')
    operations = []
    interface_name = None
    if vendor == 'Huawei' and enabled and state == 'CONNECTED':
        for item in host.get('interfaces') or []:
            candidate = (item or {}).get('name') or ''
            if INTERFACE_RE.match(candidate):
                interface_name = candidate
                break
        operations = [{'operation': op} for op in GENERAL_OPS]
        operations.append({'operation': 'INTERFACE_DETAIL', 'params': {'interfaceName': interface_name} if interface_name else None})
        operations.append({'operation': 'OPTICAL_TRANSCEIVERS'})
    else:
        operations = [{'operation': 'VERSION'}]
    for entry in operations:
        operation = entry['operation']
        params = entry.get('params')
        if operation == 'INTERFACE_DETAIL' and not params:
            summary = {'outcome': 'SKIPPED_NO_INTERFACE', 'status': None, 'code': 'NO_INTERFACE_NAME'}
            results.append({'hostname': hostname, 'vendor': vendor, 'model': model, 'sshEnabled': enabled, 'sshState': state, 'operation': operation, **summary})
            print(f"{hostname} {operation} outcome=SKIPPED_NO_INTERFACE")
            continue
        api = call_ssh_tool(host.get('id'), operation, params)
        summary = classify(host, operation, summarize(api))
        results.append({'hostname': hostname, 'vendor': vendor, 'model': model, 'sshEnabled': enabled, 'sshState': state, 'operation': operation, **({'interfaceName': params.get('interfaceName')} if params else {}), **summary})
        print(f"{hostname} {operation} outcome={summary['outcome']} status={summary.get('status')} code={summary.get('code')}")
        time.sleep(1.0)

counts = {}
for row in results:
    counts[row['outcome']] = counts.get(row['outcome'], 0) + 1
report = {
    'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
    'readOnly': True,
    'equipmentChanges': False,
    'hosts': [{'hostname': h.get('hostname'), 'vendor': h.get('vendor'), 'model': h.get('model'), 'sshEnabled': h.get('sshEnabled'), 'sshState': ((h.get('sourceHealth') or {}).get('SSH') or {}).get('state')} for h in targets],
    'counts': counts,
    'results': results,
}
stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
json_path = os.path.join(out_dir, f'homologacao-ssh-readonly-{stamp}.json')
txt_path = os.path.join(out_dir, f'homologacao-ssh-readonly-{stamp}.txt')
with open(json_path, 'w', encoding='utf-8') as handle:
    json.dump(report, handle, ensure_ascii=False, indent=2)
lines = [f"generatedAt={report['generatedAt']}", f"counts={json.dumps(counts, sort_keys=True)}"]
for row in results:
    sections = ';'.join(f"{s['name']}={'ok' if s['ok'] else 'fail'}" for s in row.get('sections', []))
    lines.append(f"{row['hostname']} | {row['operation']} | {row['outcome']} | status={row.get('status')} | code={row.get('code')} | {sections}")
with open(txt_path, 'w', encoding='utf-8') as handle:
    handle.write('\n'.join(lines) + '\n')
print('relatorio_json=' + json_path)
print('relatorio_txt=' + txt_path)
print('counts=' + json.dumps(counts, sort_keys=True))
if counts.get('UNEXPECTED', 0) > 0:
    sys.exit(1)
PY
