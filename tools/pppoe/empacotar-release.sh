#!/usr/bin/env bash
# Empacota a release da publicacao PPPoE ETAPA 1 (somente leitura em producao).
#
# O artefato leva:
#   apps/api/dist/         bundle da API (tsup -> server.cjs)
#   apps/api/prisma/       schema; migrations só com --with-migrations
#   mcp/engineering-tools.js   ferramenta do MCP (troca de arquivo único)
#   MANIFEST.sha256        hashes de tudo que foi empacotado
#
# Por padrao o artefato NAO leva apps/api/prisma/migrations: a linhagem do
# branch nao e superconjunto do banco da IMPLANTAR, entao um `migrate deploy`
# executado a partir da release falharia ou aplicaria o que nao deve. As
# migrations sao aplicadas exclusivamente por migration-autorizada.sh a partir
# do checkout do repositorio. Com --with-migrations, a pasta entra sem as duas
# adiadas (PppoeSession e serie historica). Nada e publicado, reiniciado ou
# migrado por este script.
#
# Uso:
#   tools/pppoe/empacotar-release.sh
#   tools/pppoe/empacotar-release.sh --name pppoe-etapa1 --skip-build
#   tools/pppoe/empacotar-release.sh --with-migrations

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
OUT="$ROOT/dist-release"
NAME="$(date -u +%Y%m%dT%H%M%SZ)-pppoe-summary"
SKIP_BUILD=0
WITH_MIGRATIONS=0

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
    -h | --help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *) fail "argumento desconhecido: $1" ;;
  esac
done

DEST="$OUT/$NAME"
[[ "$NAME" != *"/"* ]] || fail "--name nao pode conter barra"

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
mkdir -p "$DEST/apps/api/dist" "$DEST/apps/api/prisma"

cp -a "$ROOT/apps/api/dist/." "$DEST/apps/api/dist/"
cp -a "$ROOT/apps/api/prisma/schema.prisma" "$DEST/apps/api/prisma/"
# O MCP publicado é um diretório dist/ com os módulos já implantados; o pacote
# entrega apenas o arquivo de ferramentas, que é autocontido (só importa zod).
mkdir -p "$DEST/mcp"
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
if [[ "$WITH_MIGRATIONS" -eq 1 ]]; then
  for excluded in "${EXCLUDED[@]}"; do
    [[ ! -e "$DEST/apps/api/prisma/migrations/$excluded" ]] ||
      fail "migration proibida presente no artefato: $excluded"
  done
  [[ -d "$DEST/apps/api/prisma/migrations/$AUTHORIZED" ]] ||
    fail "migration autorizada ausente do artefato"
else
  [[ ! -e "$DEST/apps/api/prisma/migrations" ]] ||
    fail "artefato sem --with-migrations nao pode conter a pasta de migrations"
fi

[[ -f "$DEST/apps/api/dist/server.cjs" ]] || fail "server.cjs nao empacotado"
[[ -f "$DEST/mcp/engineering-tools.js" ]] || fail "engineering-tools.js nao empacotado"
grep -q 'get_pppoe_summary' "$DEST/mcp/engineering-tools.js" ||
  fail "engineering-tools.js sem get_pppoe_summary"
grep -q 'search_pppoe_sessions' "$DEST/mcp/engineering-tools.js" ||
  fail "engineering-tools.js sem search_pppoe_sessions (existe, porem desligado por env)"

{
  echo "# Migrations fora do artefato publicado"
  if [[ "$WITH_MIGRATIONS" -eq 0 ]]; then
    echo "# A pasta apps/api/prisma/migrations nao foi empacotada de proposito:"
    echo "# a linhagem do branch nao cobre as migrations ja aplicadas na IMPLANTAR."
    echo "# Aplicacao exclusiva: tools/pppoe/migration-autorizada.sh"
  fi
  printf '%s\n' "${EXCLUDED[@]}"
} > "$DEST/MIGRATIONS-EXCLUIDAS.txt"

(
  cd "$DEST"
  find . -type f ! -name MANIFEST.sha256 -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256
)

log "Artefato pronto"
printf 'diretorio:   %s\n' "$DEST"
if [[ "$WITH_MIGRATIONS" -eq 1 ]]; then
  printf 'migrations:  %s (2 adiadas excluidas)\n' "$count_migrations"
else
  printf 'migrations:  nenhuma (use --with-migrations)\n'
fi
printf 'manifesto:   %s/MANIFEST.sha256\n' "$DEST"
printf 'tamanho:     %s\n' "$(du -sh "$DEST" | cut -f1)"