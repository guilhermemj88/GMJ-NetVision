#!/usr/bin/env bash
# Empacota o OVERLAY da publicacao PPPoE ETAPA 1.
#
# O pacote NAO e uma release completa. Ele leva somente o que muda:
#   apps/api/dist/             bundle da API (tsup -> server.cjs)
#   apps/api/prisma/           schema.prisma (referencia; nenhuma migration)
#   mcp/engineering-tools.js   ferramenta do MCP (arquivo autocontido)
#   MANIFEST.sha256, SOURCE_SHA, PARIDADE.txt, PUBLICAR.md
#
# node_modules e o Prisma Client gerado (apps/api/src/generated/prisma, com o
# engine Linux) NAO sao empacotados: vem da release em execucao, que e copiada
# no servidor e recebe estes arquivos por cima. Assim o engine nativo e os
# modulos existentes sao preservados exatamente como estao.
#
# `--base-server`/`--base-tools` rodam o gate de paridade contra a release ativa:
# se o candidato perder qualquer rota da API ou ferramenta do MCP, o script sai
# com 4 e grava PARIDADE.txt = FAIL. Publicar um candidato que falhe ali remove
# modulos em producao.
#
# Uso:
#   tools/pppoe/empacotar-release.sh
#   tools/pppoe/empacotar-release.sh --name pppoe-etapa1 --skip-build
#   tools/pppoe/empacotar-release.sh --base-server server.cjs --base-tools engineering-tools.js
#   tools/pppoe/empacotar-release.sh --with-migrations   # ambiente com linhagem completa

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
OUT="$ROOT/dist-release"
NAME="$(date -u +%Y%m%dT%H%M%SZ)-pppoe-summary"
SKIP_BUILD=0
WITH_MIGRATIONS=0
BASE_SERVER=""
BASE_TOOLS=""

EXCLUDED=(
  "20261211120000_pppoe_session_inventory"
  "20261211130000_pppoe_online_samples"
)
AUTHORIZED="20261212100000_pppoe_device_role"

log() { printf '\n==> %s\n' "$*"; }
fail() { printf 'Erro: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --with-migrations) WITH_MIGRATIONS=1; shift ;;
    --base-server) BASE_SERVER="$2"; shift 2 ;;
    --base-tools) BASE_TOOLS="$2"; shift 2 ;;
    -h | --help) sed -n '2,30p' "$0"; exit 0 ;;
    *) fail "argumento desconhecido: $1" ;;
  esac
done

[[ "$NAME" != *"/"* ]] || fail "--name nao pode conter barra"
DEST="$OUT/$NAME"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  log "Build da API (tsup)"
  npm --prefix "$ROOT/apps/api" run build
fi

[[ -f "$ROOT/apps/api/dist/server.cjs" ]] ||
  fail "apps/api/dist/server.cjs ausente; rode o build ou remova --skip-build"
[[ -f "$ROOT/tools/mcp-netvision/engineering/engineering-tools.js" ]] ||
  fail "tools/mcp-netvision/engineering/engineering-tools.js ausente"
[[ -d "$ROOT/apps/api/prisma/migrations/$AUTHORIZED" ]] ||
  fail "migration autorizada $AUTHORIZED nao encontrada no repositorio"

log "Montando $DEST"
rm -rf "$DEST"
mkdir -p "$DEST/apps/api/dist" "$DEST/apps/api/prisma" "$DEST/mcp"

cp -a "$ROOT/apps/api/dist/." "$DEST/apps/api/dist/"
cp -a "$ROOT/apps/api/prisma/schema.prisma" "$DEST/apps/api/prisma/"
cp -a "$ROOT/tools/mcp-netvision/engineering/engineering-tools.js" "$DEST/mcp/"

count_migrations=0
if [[ "$WITH_MIGRATIONS" -eq 1 ]]; then
  mkdir -p "$DEST/apps/api/prisma/migrations"
  for dir in "$ROOT/apps/api/prisma/migrations"/*/; do
    migration="$(basename "$dir")"
    skip=0
    for excluded in "${EXCLUDED[@]}"; do
      [[ "$migration" == "$excluded" ]] && skip=1
    done
    [[ "$skip" -eq 1 ]] && continue
    cp -a "$dir" "$DEST/apps/api/prisma/migrations/$migration"
  done
  count_migrations="$(find "$DEST/apps/api/prisma/migrations" -maxdepth 1 -mindepth 1 -type d | wc -l)"
fi

log "Verificando o artefato"
for excluded in "${EXCLUDED[@]}"; do
  [[ ! -e "$DEST/apps/api/prisma/migrations/$excluded" ]] ||
    fail "migration proibida presente no artefato: $excluded"
done
if [[ "$WITH_MIGRATIONS" -eq 1 ]]; then
  [[ -d "$DEST/apps/api/prisma/migrations/$AUTHORIZED" ]] ||
    fail "migration autorizada ausente do artefato"
else
  [[ ! -e "$DEST/apps/api/prisma/migrations" ]] ||
    fail "artefato sem --with-migrations nao pode conter a pasta de migrations"
fi
[[ -f "$DEST/apps/api/dist/server.cjs" ]] || fail "server.cjs nao empacotado"
grep -q 'get_pppoe_summary' "$DEST/mcp/engineering-tools.js" ||
  fail "engineering-tools.js sem get_pppoe_summary"
grep -q 'search_pppoe_sessions' "$DEST/mcp/engineering-tools.js" ||
  fail "engineering-tools.js sem search_pppoe_sessions (existe, porem desligado por env)"

log "Gate de paridade"
PARITY_RESULT="NAO_EXECUTADO"
PARITY_EXIT=0
if [[ -n "$BASE_SERVER" ]]; then
  if [[ -n "$BASE_TOOLS" ]]; then
    node "$ROOT/tools/pppoe/verificar-paridade.mjs" \
      --base-server "$BASE_SERVER" --new-server "$DEST/apps/api/dist/server.cjs" \
      --base-tools "$BASE_TOOLS" --new-tools "$DEST/mcp/engineering-tools.js" \
      > "$DEST/PARIDADE.txt" 2>&1 || PARITY_EXIT=$?
  else
    node "$ROOT/tools/pppoe/verificar-paridade.mjs" \
      --base-server "$BASE_SERVER" --new-server "$DEST/apps/api/dist/server.cjs" \
      > "$DEST/PARIDADE.txt" 2>&1 || PARITY_EXIT=$?
  fi
  if [[ "$PARITY_EXIT" -eq 0 ]]; then PARITY_RESULT="OK"; else PARITY_RESULT="FAIL"; fi
  cat "$DEST/PARIDADE.txt"
else
  printf 'Gate de paridade nao executado: informe --base-server/--base-tools da release ativa.\n' |
    tee "$DEST/PARIDADE.txt"
fi

{
  echo "# Migrations fora do artefato publicado"
  if [[ "$WITH_MIGRATIONS" -eq 0 ]]; then
    echo "# A pasta apps/api/prisma/migrations nao foi empacotada de proposito:"
    echo "# a linhagem do branch nao cobre as migrations ja aplicadas na IMPLANTAR."
    echo "# Aplicacao exclusiva: tools/pppoe/migration-autorizada.sh"
  fi
  printf '%s\n' "${EXCLUDED[@]}"
} > "$DEST/MIGRATIONS-EXCLUIDAS.txt"

printf '%s\n' "$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo desconhecido)" > "$DEST/SOURCE_SHA"

cat > "$DEST/PUBLICAR.md" <<'PUBLICAR'
# Overlay de publicação — Etapa 1 (somente leitura em produção)

Este pacote **não** é uma release completa: `node_modules` e o Prisma Client gerado
(`apps/api/src/generated/prisma`, com o engine Linux) vêm da release em execução.

1. `cp -a /opt/netvision-auto-activate/releases/<ativa> /opt/netvision-auto-activate/releases/<nova>`
2. sobrepor `apps/api/dist/`, `apps/api/prisma/schema.prisma` e o arquivo do MCP
3. `paridade`: rodar `tools/pppoe/verificar-paridade.mjs` contra a release ativa; FAIL bloqueia
4. smoke: `DEMO_MODE=true PORT=3999 node apps/api/dist/server.cjs` + `curl /health`
5. aplicar **somente** `migration-autorizada.sh` (nunca `migrate deploy`)
6. trocar `ExecStart`/`WorkingDirectory` e reiniciar a API; MCP após allowlist
PUBLICAR

(
  cd "$DEST"
  find . -type f ! -name MANIFEST.sha256 -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256
)

log "Artefato pronto"
printf 'diretorio:   %s\n' "$DEST"
if [[ "$WITH_MIGRATIONS" -eq 1 ]]; then
  printf 'migrations:  %s (2 adiadas excluidas)\n' "$count_migrations"
else
  printf 'migrations:  nenhuma (overlay)\n'
fi
printf 'paridade:    %s\n' "$PARITY_RESULT"
printf 'tamanho:     %s\n' "$(du -sh "$DEST" | cut -f1)"

if [[ "$PARITY_EXIT" -ne 0 ]]; then
  printf '\nBLOQUEADO: paridade falhou; o candidato remove rotas/ferramentas da release ativa.\n' >&2
  exit 4
fi