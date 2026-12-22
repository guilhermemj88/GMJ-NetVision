#!/usr/bin/env bash
# Validacao offline do backport SSH READ-ONLY da VNT.
# NAO toca em producao, systemd, banco ou equipamentos.
#
# Uso:
#   validate-candidate.sh <vnt-backport-src.tar.gz> <pppoe.patch> <ssh.patch> <esbuild> \
#     <patch-ssh-readonly.cjs> [mcp-server.js] [test-harness.ts] [node_modules]
set -euo pipefail

SRC_TAR="${1:?uso: validate-candidate.sh <vnt-backport-src.tar.gz> <pppoe.patch> <ssh.patch> <esbuild> <patch-ssh-readonly.cjs> [mcp-server.js] [test-harness.ts] [node_modules]}"
PPPOE_PATCH="${2:?pppoe.patch}"
SSH_PATCH="${3:?ssh.patch}"
ESBUILD="${4:?esbuild}"
PATCH_MCP="${5:?patch-ssh-readonly.cjs}"
MCP_SERVER="${6:-}"
TEST_HARNESS="${7:-}"
NODE_MODULES="${8:-}"

WORK="$(mktemp -d /tmp/vnt-ssh-readonly-validate.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/active" "$WORK/candidate"
tar -xzf "$SRC_TAR" -C "$WORK/active"
(cd "$WORK/active" && git apply --ignore-whitespace "$PPPOE_PATCH")
cp -a "$WORK/active/." "$WORK/candidate/"
(cd "$WORK/candidate" && git apply --ignore-whitespace "$SSH_PATCH")

build() {
  local dir="$1" out="$2"
  (
    cd "$dir"
    "$ESBUILD" src/server.ts --bundle --platform=node --format=cjs --target=node24 \
      --packages=external --alias:@gmj/shared=./packages/shared/src/index.ts \
      --outfile="$out" >/dev/null
  )
  node --check "$out"
}

build "$WORK/active" "$WORK/active.cjs"
build "$WORK/candidate" "$WORK/candidate.cjs"

node - "$WORK/active.cjs" "$WORK/candidate.cjs" <<'NODE'
const fs = require('node:fs');
const [activePath, candidatePath] = process.argv.slice(2);

function routes(path) {
  const text = fs.readFileSync(path, 'utf8');
  return [...text.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*["'`]([^"'`]+)/g)]
    .map((match) => match[1])
    .filter((route, index, all) => all.indexOf(route) === index)
    .sort();
}

const active = new Set(routes(activePath));
const candidate = new Set(routes(candidatePath));
const added = [...candidate].filter((route) => !active.has(route));
const removed = [...active].filter((route) => !candidate.has(route));

if (added.length !== 1 || added[0] !== '/api/hosts/:hostId/ssh/read' || removed.length !== 0) {
  console.error('rotas inesperadas', { added, removed });
  process.exit(1);
}

const text = fs.readFileSync(candidatePath, 'utf8');
for (const marker of [
  'executeExec',
  'system identity print',
  'ssh readonly read',
  'SSH_READ_REQUEST_INVALID',
  'isDynamicPppoeSessionInterface',
  'isHuaweiVrpDevice',
  'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
]) {
  if (!text.includes(marker)) {
    console.error(`marcador ausente no bundle candidato: ${marker}`);
    process.exit(1);
  }
}
if (fs.readFileSync(activePath, 'utf8').includes('/api/hosts/:hostId/ssh/read')) {
  console.error('bundle ativo nao deveria conter a rota SSH');
  process.exit(1);
}
console.log(`routes active=${active.size} candidate=${candidate.size} added=${added[0]} removed=0`);
console.log('markers=ok');
NODE

echo "bundle_active=$WORK/active.cjs sha256=$(sha256sum "$WORK/active.cjs" | awk '{print $1}')"
echo "bundle_candidate=$WORK/candidate.cjs sha256=$(sha256sum "$WORK/candidate.cjs" | awk '{print $1}')"

if [[ -n "$MCP_SERVER" ]]; then
  cp "$MCP_SERVER" "$WORK/mcp-server.js"
  node "$PATCH_MCP" "$WORK/mcp-server.js" "$WORK/mcp-server.patched.js" >/dev/null
  node --check "$WORK/mcp-server.patched.js"
  node - "$WORK/mcp-server.js" "$WORK/mcp-server.patched.js" <<'NODE'
const fs = require('node:fs');
const [origPath, patchedPath] = process.argv.slice(2);
const names = (path) => [...fs.readFileSync(path, 'utf8').matchAll(/registerTool\(\s*["']([a-z0-9_]+)["']/g)].map((m) => m[1]);
const orig = names(origPath);
const patched = names(patchedPath);
if (orig.length !== 33 || patched.length !== 34) {
  console.error('contagem de ferramentas inesperada', { orig: orig.length, patched: patched.length });
  process.exit(1);
}
for (const name of orig) {
  if (!patched.includes(name)) {
    console.error(`ferramenta removida pelo patch: ${name}`);
    process.exit(1);
  }
}
if (!patched.includes('ssh_read_host')) {
  console.error('ssh_read_host ausente');
  process.exit(1);
}
console.log(`mcp_tools=${orig.length}->${patched.length} added=ssh_read_host`);
NODE
  echo "mcp_patched sha256=$(sha256sum "$WORK/mcp-server.patched.js" | awk '{print $1}')"
fi

if [[ -n "$TEST_HARNESS" ]]; then
  mkdir -p "$WORK/candidate/__vnt_test__"
  cp "$TEST_HARNESS" "$WORK/candidate/__vnt_test__/harness.ts"
  "$ESBUILD" "$WORK/candidate/__vnt_test__/harness.ts" --bundle --platform=node --format=cjs --target=node24 \
    --packages=external --alias:@gmj/shared="$WORK/candidate/packages/shared/src/index.ts" \
    --outfile="$WORK/harness.cjs" >/dev/null
  if [[ -n "$NODE_MODULES" ]]; then
    NODE_PATH="$NODE_MODULES" node "$WORK/harness.cjs"
  else
    node "$WORK/harness.cjs"
  fi
fi

echo "VALIDACAO_OFFLINE_OK"
