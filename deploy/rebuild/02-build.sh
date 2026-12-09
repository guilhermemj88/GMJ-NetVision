#!/bin/bash
# Reconstroi o index.ts do shared com os modulos que EXISTEM no release e builda.
set -uo pipefail
export LC_ALL=C
W=/home/guilherme/rebuild-e0f19d1
P=/opt/GMJ-NetVision-production-alarm-chart

cd "$W" || exit 1

echo "=== 1. index.ts do shared (so modulos presentes) ==="
python3 - "$W" "$P" <<'PY'
import os, sys

w, p = sys.argv[1], sys.argv[2]
src = os.path.join(w, "packages/shared/src")
presentes = sorted(f[:-3] for f in os.listdir(src)
                   if f.endswith(".ts") and not f.endswith(".test.ts") and f != "index.ts")
# ordem do index original, filtrando o que nao existe no release; novos vao no fim
ordem_original = []
idx = os.path.join(p, "packages/shared/src/index.ts")
if os.path.exists(idx):
    for linha in open(idx, encoding="utf-8"):
        linha = linha.strip()
        if linha.startswith("export * from './") and linha.endswith("';"):
            ordem_original.append(linha[len("export * from './"):-3])
ordenados = [m for m in ordem_original if m in presentes]
novos = [m for m in presentes if m not in ordenados]
final = ordenados + novos
destino = os.path.join(src, "index.ts")
with open(destino, "w", encoding="utf-8", newline="") as f:
    for m in final:
        f.write(f"export * from './{m}';\n")
print(f"  {len(final)} modulos ({len(ordenados)} na ordem original + {len(novos)} novos)")
print("  novos:", novos)
PY

echo
echo "=== 2. entries do tsup presentes? ==="
for e in src/server.ts src/mitigation-worker-main.ts; do
  printf '  %-34s %s\n' "$e" "$([ -f "$W/apps/api/$e" ] && echo sim || echo NAO)"
done

echo
echo "=== 3. build (tsup) ==="
cd "$W/apps/api" || exit 1
# prisma generate nao e necessario: o client ja veio pronto do release
export PATH="$W/node_modules/.bin:$PATH"
timeout 600 npx tsup 2>&1 | tail -30
echo "exit=$?"
