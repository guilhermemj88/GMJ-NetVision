#!/bin/bash
# Constroi o pacote de alarmes PARA A SPEEDYWAY, a partir do codigo dela.
#
# Nao usa bundle da IMPLANTAR e nao toca em packages/shared/src/types.ts: a base
# e o codigo instalado em /opt/GMJ-NetVision. O unico arquivo de producao que muda
# e apps/api/src/application/alarm-engine.ts.
#
#   bash deploy/speedyw/construir.sh --base /opt/GMJ-NetVision --saida /var/tmp/swpkg/out
#
# Roda inteiro em area temporaria (--saida); nao altera nada em --base.
set -uo pipefail
export LC_ALL=C

AQUI=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$AQUI/../.." && pwd)

BASE=/opt/GMJ-NetVision
SAIDA=""
REPO_ARG=""
PULAR_TESTES=0
while [ $# -gt 0 ]; do case "$1" in
  --base) BASE=$2; shift 2;;
  --saida) SAIDA=$2; shift 2;;
  --repo) REPO_ARG=$2; shift 2;;
  --pular-testes) PULAR_TESTES=1; shift;;
  *) echo "argumento desconhecido: $1" >&2; exit 2;;
esac; done
[ -n "$SAIDA" ] || { echo "uso: $0 --base <dir> --saida <dir> [--repo <dir>]" >&2; exit 2; }
[ -n "$REPO_ARG" ] && REPO=$REPO_ARG

PATCH="$REPO/deploy/CORRECAO-CICLO-VIDA-ALARMES.lf.diff"
TESTE_ENGINE="$REPO/apps/api/src/application/alarm-engine.test.ts"
MODULO="$REPO/tools/mcp-netvision/engineering/engineering-tools.js"
TESTE_MODULO="$REPO/tools/mcp-netvision/engineering/engineering-tools.test.js"
GW_SCRIPT="$REPO/tools/mcp-netvision/gateway/grant-alarm-tools.sh"
GW_TESTE="$REPO/tools/mcp-netvision/gateway/grant-alarm-tools.test.sh"
ADAPT_MOD="$AQUI/adapt-engineering-tools.sh"
ADAPT_TESTE="$AQUI/adapt-engineering-tools-test.sh"
BASE_COMMIT_ESPERADO=0b512519a3d5e33e19a5aa26a538b215b360208f
BASE_ENGINE_MD5=252329953c0d47e42b0c7a1bf1a837e2
PATCH_ENGINE_SHA=dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f

B="$SAIDA/build"
REL="$SAIDA/release"
step() { echo "   -> $*"; }
morrer() { echo "ERRO: $*" >&2; exit 1; }

for f in "$PATCH" "$TESTE_ENGINE" "$MODULO" "$TESTE_MODULO" "$GW_SCRIPT" "$GW_TESTE" "$ADAPT_MOD" "$ADAPT_TESTE"; do
  [ -f "$f" ] || morrer "arquivo do pacote ausente: $f"
done

echo "=== 0. pre-condicoes da base ==="
COMMIT=$(git -c safe.directory="$BASE" -C "$BASE" rev-parse HEAD 2>/dev/null)
echo "  commit da base : ${COMMIT:-<sem git>}"
if [ -n "$COMMIT" ] && [ "$COMMIT" != "$BASE_COMMIT_ESPERADO" ]; then
  echo "  AVISO: commit difere do esperado ($BASE_COMMIT_ESPERADO); seguindo com o codigo presente"
fi
MD5=$(md5sum "$BASE/apps/api/src/application/alarm-engine.ts" | cut -c1-32)
echo "  engine md5     : $MD5"
[ "$MD5" = "$BASE_ENGINE_MD5" ] || morrer "o engine da base nao e o esperado — a correcao pode nao aplicar"
step "base confere"

echo
echo "=== 1. arvore de build isolada ==="
rm -rf "$B" "$REL"; mkdir -p "$B" "$SAIDA/out"
cp -a "$BASE/apps" "$BASE/packages" "$B/" || morrer "nao consegui copiar o codigo"
cp -a "$BASE/package.json" "$B/" 2>/dev/null || true
cp -a "$BASE"/tsconfig*.json "$B/" 2>/dev/null || true
ln -s "$BASE/node_modules" "$B/node_modules"
ln -s "$BASE/apps/api/node_modules" "$B/apps/api/node_modules" 2>/dev/null || true
step "fontes: $(find "$B/apps/api/src" -name '*.ts' | wc -l) .ts; shared: $(find "$B/packages/shared/src" -name '*.ts' | wc -l) .ts"

echo
echo "=== 2. aplica a correcao do ciclo de vida ==="
( cd "$B" && git init -q . 2>/dev/null; git apply "$PATCH" ) || morrer "patch nao aplicou"
GOT=$(sha256sum "$B/apps/api/src/application/alarm-engine.ts" | cut -c1-64)
[ "$GOT" = "$PATCH_ENGINE_SHA" ] || morrer "engine apos o patch tem sha $GOT, esperado $PATCH_ENGINE_SHA"
step "engine corrigido: $GOT"
cp "$TESTE_ENGINE" "$B/apps/api/src/application/alarm-engine.test.ts"
step "teste do motor incluido"

echo
echo "=== 3. variante do modulo MCP (sem JUNIPER_DDOS_MITIGATION) ==="
mkdir -p "$SAIDA/mcp"
bash "$ADAPT_MOD" "$MODULO" "$SAIDA/mcp/engineering-tools.js" || morrer "adaptacao do modulo falhou"
bash "$ADAPT_TESTE" "$TESTE_MODULO" "$SAIDA/mcp/engineering-tools.test.js" || morrer "adaptacao do teste falhou"
ln -sfn "$BASE/node_modules" "$SAIDA/mcp/node_modules"
mkdir -p "$SAIDA/gw"
cp "$GW_SCRIPT" "$GW_TESTE" "$SAIDA/gw/"
chmod +x "$SAIDA/gw/"*.sh
step "variante pronta"

if [ "$PULAR_TESTES" -ne 1 ]; then
  echo
  echo "=== 4. testes ==="
  export PATH="$BASE/node_modules/.bin:$PATH"

  cd "$B/apps/api" || morrer "build tree inacessivel"
  E=$(npx --no-install tsc --noEmit 2>&1 | grep -c 'error TS')
  echo "  typecheck da API : $E erro(s)"
  [ "$E" -eq 0 ] || morrer "typecheck reprovou"

  V=$(npx --no-install vitest run src/application/alarm-engine.test.ts --reporter=dot 2>&1)
  echo "$V" | grep -E 'Tests ' | sed 's/^/  motor            : /'
  echo "$V" | grep -q '79 passed' || morrer "motor de alarmes nao passou 79/79"

  cd "$SAIDA/mcp" || morrer "mcp tree inacessivel"
  M=$(node --test engineering-tools.test.js 2>&1)
  echo "$M" | grep -E '^. (tests|pass|fail) ' | sed 's/^/  mcp              : /'
  echo "$M" | grep -q '^# fail 0$' || morrer "teste do MCP reprovou"

  G=$(bash "$SAIDA/gw/grant-alarm-tools.test.sh" 2>&1 | tail -1)
  echo "  gateway          : $G"
else
  echo
  echo "=== 4. testes PULADOS (--pular-testes) ==="
fi

echo
echo "=== 5. build ==="
cd "$B/apps/api" || morrer "build tree inacessivel"
export PATH="$BASE/node_modules/.bin:$PATH"
npx --no-install tsup > "$SAIDA/tsup.log" 2>&1 || { tail -20 "$SAIDA/tsup.log"; morrer "build falhou"; }
[ -f dist/server.cjs ] || morrer "bundle nao gerado"
node --check dist/server.cjs || morrer "bundle invalido"
BUNDLE=$(sha256sum dist/server.cjs | cut -c1-64)
step "bundle: $BUNDLE ($(stat -c%s dist/server.cjs) bytes)"
for marca in hasOpenForRule recoveryOnly; do
  n=$(grep -c "$marca" dist/server.cjs)
  printf '  %-22s %s ocorrencia(s)\n' "$marca" "$n"
  [ "$n" -ge 1 ] || morrer "correcao ausente no bundle ($marca)"
done
n=$(grep -c 'JUNIPER_DDOS_MITIGATION' dist/server.cjs)
printf '  %-22s %s (esperado 0)\n' "JUNIPER_DDOS_MITIGATION" "$n"
[ "$n" -eq 0 ] || morrer "o bundle carrega tipo de DDoS Juniper que esta instalacao nao tem"

echo
echo "=== 6. release + manifesto ==="
mkdir -p "$REL/apps/api/dist"
cp dist/server.cjs "$REL/apps/api/dist/"
cp dist/server.cjs.map "$REL/apps/api/dist/" 2>/dev/null || true
cp "$BASE/apps/api/package.json" "$REL/apps/api/"
cp "$BASE/apps/api/prisma/schema.prisma" "$REL/apps/api/" 2>/dev/null || true
printf 'speedway-lifecycle-%s' "$(echo "$BUNDLE" | cut -c1-12)" > "$REL/SOURCE_SHA"
( cd "$REL" && find . -type f ! -name 'MANIFEST.sha256' -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256 )
{
  echo "# gerado por deploy/speedyw/construir.sh: NAO editar."
  echo "# Base: SPEEDYWAY ${COMMIT:-desconhecido} + correcao do ciclo de vida."
  echo "# Escopo: somente apps/api/dist. Nenhuma migration, nenhum contrato alterado."
  echo "SW_BASE_COMMIT='${COMMIT:-}'"
  echo "SW_SHA='$(cat "$REL/SOURCE_SHA")'"
  echo "SW_PREV_BUNDLE='$(sha256sum "$BASE/apps/api/dist/server.cjs" | cut -c1-64)'"
  echo "SW_BUNDLE_SHA256='$BUNDLE'"
} > "$REL/release.env.sh"
step "SOURCE_SHA = $(cat "$REL/SOURCE_SHA")"

echo
echo "=== 7. empacotando ==="
PKG="$SAIDA/out/netvision-speedway-api-$(cat "$REL/SOURCE_SHA").tar.gz"
tar czf "$PKG" -C "$REL" . || morrer "tar falhou"
sha256sum "$PKG" > "$SAIDA/out/SHA256SUMS.txt"
step "$(basename "$PKG")  $(stat -c%s "$PKG") bytes"
echo "  sha256: $(cut -d' ' -f1 "$SAIDA/out/SHA256SUMS.txt")"
echo
echo "artefato: $PKG"
echo "staging : $SAIDA/out (contem SHA256SUMS.txt)"
