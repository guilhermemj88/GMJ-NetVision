#!/bin/bash
# Publica a variante do modulo MCP na SPEEDYWAY — componente SEPARADO da API.
#
# A API tem seu proprio publicador (../publish-api.sh). O MCP vive em
# /opt/netvision-mcp/releases/<release> e o servico aponta para a release por
# WorkingDirectory + ExecStart. Aqui: cria a release nova, aponta um drop-in,
# reinicia, confere o ExecStart efetivo e concede as ferramentas no gateway.
# Rollback = remover o drop-in (a release anterior continua intacta).
#
#   bash publicar-mcp.sh plan                 --modulo <engineering-tools.js>
#   bash publicar-mcp.sh apply                --modulo <engineering-tools.js> [--execute]
#   bash publicar-mcp.sh gateway              [--execute]
#   bash publicar-mcp.sh verify
#   bash publicar-mcp.sh rollback             [--execute]
#
# Exige root (escreve em /opt e /etc/systemd e reinicia o servico).
set -uo pipefail
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

CMD=${1:-}; shift || true
MODULO=""; EXEC=0
while [ $# -gt 0 ]; do case "$1" in
  --modulo) MODULO=$2; shift 2;;
  --execute) EXEC=1; shift;;
  *) echo "argumento desconhecido: $1" >&2; exit 2;;
esac; done
case "$CMD" in plan|apply|gateway) ;; *) EXEC=0;; esac

[ "$(id -u)" = 0 ] || { echo "ERRO: exige root (use su -)" >&2; exit 1; }

AQUI=$(cd "$(dirname "$0")" && pwd)
REL_BASE=/opt/netvision-mcp/releases
UNIT_D=/etc/systemd/system/netvision-mcp.service.d
DROPIN="$UNIT_D/zz-alarm-lifecycle.conf"
GW=${MCP_GATEWAY_CONFIG:-/etc/netvision/mcp-gateway/gateway.json}

step() { echo "   -> $*"; }
morrer() { echo "ERRO: $*" >&2; exit 1; }

# O working tree do Windows tem CRLF por autocrlf; os blobs do Git sao LF.
# Um arquivo que viajou com CRLF quebra o bash com "$'do\r': command not found"
# bem longe da causa, entao barra aqui com mensagem util.
sem_crlf() {
  if LC_ALL=C grep -q $'\r' "$1" 2>/dev/null; then
    morrer "$1 tem CRLF (envie com LF). No Windows: git show HEAD:$2 ou dos2unix"
  fi
}
sha() { sha256sum "$1" 2>/dev/null | cut -c1-64; }
release_em_uso() { systemctl show netvision-mcp -p ExecStart --no-pager 2>/dev/null | grep -m1 -oE "$REL_BASE/[A-Za-z0-9._-]+" || true; }

case "$CMD" in
plan|apply)
  [ -f "$MODULO" ] || morrer "informe --modulo <engineering-tools.js> (arquivo nao encontrado: '$MODULO')"
  ATUAL=$(release_em_uso)
  [ -n "$ATUAL" ] && [ -d "$ATUAL" ] || morrer "nao identifiquei a release MCP em uso (ExecStart)"
  MSHA=$(sha "$MODULO")
  NEW_REL="mcp-alarm-lifecycle-$(echo "$MSHA" | cut -c1-12)"
  DEST="$REL_BASE/$NEW_REL"

  echo "release MCP em uso : $(basename "$ATUAL")"
  echo "modulo novo        : $MODULO ($(stat -c%s "$MODULO") B)"
  echo "modulo sha256      : $MSHA"
  echo "release nova       : $NEW_REL"
  echo "drop-in            : $DROPIN"
  echo

  for f in list_active_alarms get_alarm list_alarm_history list_alert_events get_alert_summary list_alarm_rules; do
    grep -q "$f" "$MODULO" || morrer "modulo nao expoe $f"
  done
  step "as 6 ferramentas de alarme estao no modulo"
  # Procura o VALOR, nao a mencao: a variante cita o nome num comentario
  # justamente para explicar por que ele nao esta em ALARM_TYPE_VALUES.
  if grep -qE "[\"']JUNIPER_DDOS_MITIGATION[\"']" "$MODULO"; then
    morrer "modulo usa JUNIPER_DDOS_MITIGATION como valor — esta instalacao nao tem esse tipo"
  fi
  step "modulo nao usa valor de DDoS Juniper"
  node --check "$MODULO" || morrer "modulo nao parseia"
  step "modulo parseia"

  if [ "$EXEC" -ne 1 ]; then
    printf '\n--- drop-in que seria escrito em %s ---\n[Service]\nWorkingDirectory=%s\nExecStart=\nExecStart=/usr/bin/node %s/dist/server.js\n\n' \
      "$DROPIN" "$DEST" "$DEST"
    echo "PLANO. Nada foi alterado. Use --execute para aplicar."
    exit 0
  fi

  if [ -d "$DEST" ]; then
    step "release ja existe (idempotente): nao recopia"
  else
    mkdir -p "$DEST" || morrer "nao consegui criar $DEST"
    # Hardlinks: node_modules tem ~100 MB e fica no mesmo filesystem.
    cp -al "$ATUAL/." "$DEST/" 2>/dev/null || cp -a "$ATUAL/." "$DEST/" || morrer "copia da release falhou"
    step "release criada em $DEST"
  fi
  cp -f "$MODULO" "$DEST/dist/engineering-tools.js" || morrer "troca do modulo falhou"
  # O servico roda como netvision-mcp: um 0640 root:root o deixaria sem leitura.
  chown root:root "$DEST/dist/engineering-tools.js" 2>/dev/null || true
  chmod 0644 "$DEST/dist/engineering-tools.js" || morrer "chmod do modulo falhou"
  [ "$(sha "$DEST/dist/engineering-tools.js")" = "$MSHA" ] || morrer "modulo nao confere apos copiar"
  step "modulo na release confere o sha256"

  mkdir -p "$UNIT_D"
  cat > "$DROPIN" <<EOF
[Service]
# Variante do modulo de engenharia com as 6 ferramentas de alarme.
# Remover este arquivo desfaz a publicacao: o servico volta a release anterior.
WorkingDirectory=$DEST
ExecStart=
ExecStart=/usr/bin/node $DEST/dist/server.js
EOF
  step "drop-in escrito"

  systemctl daemon-reload || morrer "daemon-reload falhou"
  systemctl restart netvision-mcp || morrer "restart do MCP falhou"

  EFETIVO=$(release_em_uso)
  if [ "$EFETIVO" != "$DEST" ]; then
    echo "REPROVOU: ExecStart efetivo '$EFETIVO' != '$DEST'. Revertendo." >&2
    rm -f "$DROPIN"; systemctl daemon-reload; systemctl restart netvision-mcp
    morrer "revertido: $EFETIVO"
  fi
  step "ExecStart efetivo confirma $NEW_REL"
  echo
  echo "Modulo publicado. Proximo passo: bash $0 gateway --execute"
  ;;

gateway)
  [ -f "$GW" ] || morrer "gateway.json nao encontrado em $GW"
  [ -f "$AQUI/grant-alarm-tools.sh" ] || morrer "grant-alarm-tools.sh nao esta ao lado deste script"
  sem_crlf "$AQUI/grant-alarm-tools.sh" deploy/speedyw/mcp/grant-alarm-tools.sh
  if bash "$AQUI/grant-alarm-tools.sh" >/dev/null 2>&1; then
    echo "PLANO: faltam ferramentas no perfil do gateway:"
    bash "$AQUI/grant-alarm-tools.sh" || true
    echo
    [ "$EXEC" -eq 1 ] || { echo "Use --execute para aplicar."; exit 0; }
    bash "$AQUI/grant-alarm-tools.sh" --apply || morrer "concessao no gateway falhou"
    step "gateway atualizado"
    exit 0
  fi
  echo "gateway ja contem as 6 ferramentas (idempotente)"
  ;;

verify)
  echo "release MCP efetiva : $(basename "$(release_em_uso)")"
  echo "drop-in             : $(basename "$DROPIN" 2>/dev/null)$([ -f "$DROPIN" ] && echo ' (presente)' || echo ' (ausente)')"
  echo "servico MCP         : $(systemctl is-active netvision-mcp)  restarts=$(systemctl show netvision-mcp -p NRestarts --value)"
  # Nao use curl aqui: o endpoint e um stream MCP e segura a conexao ate o timeout.
  # A prova de saude que importa e o processo estar escutando na porta configurada.
  MP=$(systemctl show netvision-mcp -p Environment --value | tr ' ' '\n' | sed -n 's/^MCP_PORT=//p' | head -1)
  MP=${MP:-3335}
  if ss -lnt 2>/dev/null | grep -q "127.0.0.1:$MP"; then
    echo "MCP escutando       : 127.0.0.1:$MP (LISTEN)"
  else
    echo "MCP escutando       : NADA em 127.0.0.1:$MP"
  fi
  echo "servico gateway     : $(systemctl is-active netvision-mcp-gateway)"
  [ -f "$AQUI/grant-alarm-tools.sh" ] && bash "$AQUI/grant-alarm-tools.sh" || echo "  (grant-alarm-tools.sh ausente)"
  ;;

rollback)
  ATUAL=$(release_em_uso)
  if [ ! -f "$DROPIN" ]; then
    echo "drop-in ausente: o MCP ja esta na release original ($(basename "$ATUAL"))"
    exit 0
  fi
  echo "release em uso : $(basename "$ATUAL")"
  echo "remover        : $DROPIN"
  echo "volta para     : a release anterior (ExecStart original da unit)"
  if [ "$EXEC" -ne 1 ]; then echo; echo "PLANO. Use --execute para reverter."; exit 0; fi
  rm -f "$DROPIN" || morrer "nao consegui remover o drop-in"
  systemctl daemon-reload; systemctl restart netvision-mcp || morrer "restart falhou"
  step "MCP revertido para $(basename "$(release_em_uso)")"
  ;;

*)
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
  ;;
esac
