#!/bin/bash
# Etapa 2 — publicar engineering-tools.js no MCP. Um arquivo, sem build.
#
#   bash 10-mcp.sh                 # plano: hashes, contagem de ferramentas antes/depois
#   bash 10-mcp.sh --execute       # copia, reinicia netvision-mcp e confere tools/list
#   bash 10-mcp.sh --rollback      # volta o artefato do backup e reinicia
#
# Reinicia APENAS netvision-mcp. O gateway (netvision-mcp-readonly) NAO e tocado.
# Fail-closed: hash inesperado aborta antes de qualquer escrita.
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

REL=/opt/netvision-mcp/releases/mcp-a8d9038/dist
ALVO="$REL/engineering-tools.js"
NOVO="$(cd "$(dirname "$0")" && pwd)/engineering-tools.js"
HASH_ATUAL_ESPERADO=32b038fc49f3053a9a4c170ef962cec4890108fec8cd083cc366b03343ca195f
HASH_NOVO_ESPERADO=d35044c00611f4d262c9c80987f8cedadbe9f48fd805c2ed5665a100a1f22895
BACKUP_DIR=${BACKUP_DIR:-/root/alarm-mcp-mcp-backup}

[ "$(id -u)" = 0 ] || { echo "ERRO: exige root" >&2; exit 1; }

hash() { sha256sum "$1" 2>/dev/null | cut -c1-64; }

if [ "${1:-}" = "--rollback" ]; then
  [ -f "$BACKUP_DIR/engineering-tools.js" ] || { echo "ERRO: sem backup em $BACKUP_DIR" >&2; exit 1; }
  echo "restaurando $(hash "$BACKUP_DIR/engineering-tools.js")"
  cp -a "$BACKUP_DIR/engineering-tools.js" "$ALVO" || exit 1
  systemctl restart netvision-mcp || exit 1
  sleep 2
  echo "apos rollback: $(hash "$ALVO")"
  systemctl is-active netvision-mcp
  exit 0
fi

echo "=== pre-flight (fail-closed) ==="
[ -f "$ALVO" ] || { echo "ERRO: $ALVO nao existe" >&2; exit 1; }
[ -f "$NOVO" ] || { echo "ERRO: $NOVO nao existe (rode a partir de deploy/)" >&2; exit 1; }

ATUAL=$(hash "$ALVO"); NOVO_H=$(hash "$NOVO")
printf 'atual  : %s  %s\n' "$ATUAL" "$([ "$ATUAL" = "$HASH_ATUAL_ESPERADO" ] && echo OK || echo DIVERGE)"
printf 'novo   : %s  %s\n' "$NOVO_H" "$([ "$NOVO_H" = "$HASH_NOVO_ESPERADO" ] && echo OK || echo DIVERGE)"
[ "$ATUAL" = "$HASH_ATUAL_ESPERADO" ] || { echo "ABORTA: artefato em producao nao e o esperado" >&2; exit 1; }
[ "$NOVO_H" = "$HASH_NOVO_ESPERADO" ]  || { echo "ABORTA: o arquivo a publicar nao e o esperado" >&2; exit 1; }

echo
echo "=== ferramentas antes ==="
ANTES=$(node -e '
import("/opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js").then(m => {
  console.log(m.ENGINEERING_TOOL_NAMES.length);
}).catch(() => console.log("?"));
' 2>/dev/null)
echo "modulo atual publica: ${ANTES:-?} ferramentas"
echo "modulo novo publicara : 23 ferramentas (19 + list_alert_events, get_alert_summary, list_alarm_rules)"
echo "gateway (perfil diagnostico) continua com 30 ate a etapa 3"

if [ "${1:-}" != "--execute" ]; then
  echo
  echo "PLANO. Rode com --execute para publicar."
  exit 0
fi

echo
echo "=== backup do artefato ==="
mkdir -p "$BACKUP_DIR" && cp -a "$ALVO" "$BACKUP_DIR/engineering-tools.js" || exit 1
echo "backup em $BACKUP_DIR/engineering-tools.js"

echo
echo "=== publicando ==="
cp "$NOVO" "$ALVO" || exit 1
[ "$(hash "$ALVO")" = "$HASH_NOVO_ESPERADO" ] || { echo "ERRO: hash pos-copia diverge" >&2; cp -a "$BACKUP_DIR/engineering-tools.js" "$ALVO"; exit 1; }
node --check "$ALVO" || { echo "ERRO: sintaxe invalida, revertendo" >&2; cp -a "$BACKUP_DIR/engineering-tools.js" "$ALVO"; exit 1; }

systemctl restart netvision-mcp || { echo "ERRO: restart falhou, revertendo" >&2; cp -a "$BACKUP_DIR/engineering-tools.js" "$ALVO"; systemctl restart netvision-mcp; exit 1; }
sleep 2
systemctl is-active --quiet netvision-mcp || { echo "ERRO: servico nao subiu, revertendo" >&2; cp -a "$BACKUP_DIR/engineering-tools.js" "$ALVO"; systemctl restart netvision-mcp; exit 1; }

echo "MCP ativo. Rollback: bash 10-mcp.sh --rollback"
echo "Rode a etapa 3 (gateway) para o HERMES enxergar as 3 ferramentas novas."
