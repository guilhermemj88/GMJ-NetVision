#!/bin/bash
# Monta um ambiente de build isolado a partir do release e0f19d19 + sourcemap.
# Nao toca em producao: escreve so em $W.
set -uo pipefail
export LC_ALL=C

W=/home/guilherme/rebuild-e0f19d1
R=/opt/netvision-auto-activate/releases/e0f19d19b084c8d80715d1db3544ae0b77f173a0
P=/opt/GMJ-NetVision-production-alarm-chart
MAP=$R/apps/api/dist/server.cjs.map

echo "=== 1. limpa e cria a arvore ==="
rm -rf "$W"
mkdir -p "$W/apps/api" "$W/packages/shared" "$W/node_modules"
echo "  $W"

echo "=== 2. extrai os fontes do sourcemap ==="
python3 - "$MAP" "$W" <<'PY'
import json, os, sys

map_path, out = sys.argv[1], sys.argv[2]
data = json.load(open(map_path, encoding="utf-8"))
sources, contents = data["sources"], data["sourcesContent"]

def destino(src):
    if src.startswith("../src/"):
        return "apps/api/src/" + src[len("../src/"):]
    if src.startswith("../../../packages/shared/src/"):
        return "packages/shared/src/" + src[len("../../../packages/shared/src/"):]
    return None

api = shared = 0
for src, body in zip(sources, contents):
    rel = destino(src)
    if not rel or body is None:
        continue
    full = os.path.join(out, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8", newline="") as f:
        f.write(body)
    if rel.startswith("apps/api"):
        api += 1
    else:
        shared += 1
print(f"  apps/api/src: {api} arquivos")
print(f"  packages/shared/src: {shared} arquivos")
print(f"  total: {api + shared} de {len(sources)} sources")
PY

echo "=== 3. configuracoes de build ==="
cp "$R/package.json"            "$W/package.json"
cp "$R/package-lock.json"       "$W/package-lock.json"
cp "$R/apps/api/package.json"   "$W/apps/api/package.json"
cp "$P/tsconfig.base.json"      "$W/tsconfig.base.json"
cp "$P/apps/api/tsconfig.json"  "$W/apps/api/tsconfig.json"
cp "$P/apps/api/tsup.config.ts" "$W/apps/api/tsup.config.ts"
cp "$P/packages/shared/package.json" "$W/packages/shared/package.json"
cp "$P/packages/shared/tsconfig.json" "$W/packages/shared/tsconfig.json"
mkdir -p "$W/apps/api/prisma" "$W/apps/api/dist/catalog"
cp "$R/apps/api/prisma/schema.prisma" "$W/apps/api/prisma/schema.prisma"
cp -a "$R/apps/api/src/generated" "$W/apps/api/src/generated" 2>/dev/null
cp -a "$R/apps/api/dist/catalog/." "$W/apps/api/dist/catalog/" 2>/dev/null
echo "  package.json, tsconfig(s), tsup.config.ts, schema.prisma, prisma gerado, catalog"

echo "=== 4. node_modules por symlink (nao copia 1 GB) ==="
for entry in "$P"/node_modules/*; do
  ln -s "$entry" "$W/node_modules/$(basename "$entry")" 2>/dev/null
done
[ -e "$P/node_modules/.bin" ] && ln -s "$P/node_modules/.bin" "$W/node_modules/.bin" 2>/dev/null
rm -rf "$W/node_modules/@gmj"
mkdir -p "$W/node_modules/@gmj"
ln -s ../../packages/shared "$W/node_modules/@gmj/shared"
echo "  entradas: $(ls -1 "$W/node_modules" | wc -l) | @gmj/shared -> $(readlink "$W/node_modules/@gmj/shared")"

echo "=== 5. confere o que veio ==="
echo "  server.ts:          $([ -f "$W/apps/api/src/server.ts" ] && echo sim || echo NAO)"
echo "  alarm-routes.ts:    $([ -f "$W/apps/api/src/alarm-routes.ts" ] && echo sim || echo NAO)"
echo "  shared/types.ts:    $([ -f "$W/packages/shared/src/types.ts" ] && echo sim || echo NAO)"
echo "  shared/index.ts:    $([ -f "$W/packages/shared/src/index.ts" ] && echo sim || echo NAO)"
echo "  tsup local:         $([ -e "$W/node_modules/tsup" ] && echo sim || echo NAO)"
echo "  prisma client:      $([ -d "$W/apps/api/src/generated/prisma" ] && echo sim || echo NAO)"
