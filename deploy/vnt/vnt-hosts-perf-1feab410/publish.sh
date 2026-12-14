#!/usr/bin/env bash
# PUBLISH — VNT / vnt-hosts-perf-1feab410
#
# Janela autorizada APENAS. Reinicia somente netvision-api.
# Rollback automatico em qualquer falha de saude, autenticacao, paridade ou
# desempenho. Nunca usa `cp` sobre o bundle (cp atravessa o hardlink do `cp -al`
# e corrompe a release anterior — comprovado em laboratorio: use `install`).
#
# Uso:
#   sudo ./publish.sh --dry-run          # valida tudo e imprime o plano
#   sudo ./publish.sh --confirm          # executa
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:-}"

ACTIVE_REL="/opt/GMJ-NetVision-releases/vnt-busca-global-7feef326f564"
NEW_REL="/opt/GMJ-NetVision-releases/vnt-hosts-perf-1feab410"
EXPECT_ACTIVE_SHA="7feef326f564a10d6568819ad3fa27454012c54d77a2b5f32d518243149dc264"
EXPECT_CAND_SHA="1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0"
DROPIN_DIR="/etc/systemd/system/netvision-api.service.d"
DROPIN="$DROPIN_DIR/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-hosts-perf.conf"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="/opt/GMJ-NetVision-backups/vnt-hosts-perf-$STAMP"
FAIL=0

ok()   { echo "OK   $*"; }
bad()  { echo "FAIL $*"; FAIL=1; }
info() { echo "INFO $*"; }

[ "$MODE" = "--dry-run" ] || [ "$MODE" = "--confirm" ] || { echo "uso: $0 --dry-run|--confirm"; exit 2; }

echo "=== pre-condicoes ==="
[ "$(sha256sum "$ACTIVE_REL/dist/server.cjs" | cut -d' ' -f1)" = "$EXPECT_ACTIVE_SHA" ] \
  && ok "bundle ativo com sha esperado" || { bad "bundle ativo divergente"; }
[ "$(sha256sum "$HERE/server.cjs" | cut -d' ' -f1)" = "$EXPECT_CAND_SHA" ] \
  && ok "candidato com sha esperado" || { bad "candidato divergente"; }
val_links="$(stat -c %h "$ACTIVE_REL/dist/server.cjs")"
[ "$val_links" = "1" ] && ok "bundle ativo sem hardlink externo (links=1)" || bad "bundle ativo com links=$val_links"
[ -d "$NEW_REL" ] && bad "release de destino ja existe: $NEW_REL" || ok "diretorio de destino livre"
[ "$FAIL" -ne 0 ] && { echo "ABORTADO nas pre-condicoes"; exit 1; }

echo "=== plano ==="
cat <<PLAN
  release ativa : $ACTIVE_REL
  release nova  : $NEW_REL   (cp -al da ativa)
  bundle        : substituido por install (nunca cp) e verificado por inode
  drop-in       : $DROPIN
  backup        : $BACKUP
  reinicio      : SOMENTE netvision-api
  rollback      : remover drop-in + daemon-reload + restart (release ativa intacta)
PLAN

if [ "$MODE" = "--dry-run" ]; then
  echo "DRY-RUN: nada foi alterado."
  exit 0
fi

rollback() {
  echo "=== ROLLBACK ==="
  rm -f "$DROPIN"
  systemctl daemon-reload
  systemctl restart netvision-api
  sleep 6
  local sha now
  sha="$(sha256sum "$ACTIVE_REL/dist/server.cjs" | cut -d' ' -f1)"
  now="$(systemctl show netvision-api -p ExecStart --value | grep -oE '/[^ ]*server\.cjs' | head -1)"
  echo "  bundle em uso apos rollback: $now"
  echo "  sha da release anterior: $sha (esperado $EXPECT_ACTIVE_SHA)"
  [ "$sha" = "$EXPECT_ACTIVE_SHA" ] && ok "release anterior intacta" || bad "release anterior comprometida"
  curl -s -o /dev/null -m 10 -w '  health apos rollback: %{http_code}\n' http://127.0.0.1:3333/health
}

mkdir -p "$BACKUP" || { bad "backup dir"; exit 1; }
cp -a "$DROPIN_DIR" "$BACKUP/dropins" || bad "backup dropins"
systemctl cat netvision-api > "$BACKUP/unit-cat.txt" 2>&1
sha256sum /opt/GMJ-NetVision/.env > "$BACKUP/env.sha256" 2>/dev/null
sha256sum /etc/netvision/mcp-gateway/gateway.json > "$BACKUP/gateway.sha256" 2>/dev/null
stat -c '%n inode=%i links=%h bytes=%s' "$ACTIVE_REL/dist/server.cjs" > "$BACKUP/active-bundle.stat"
ok "backup em $BACKUP"

echo "=== criando release ==="
cp -al "$ACTIVE_REL" "$NEW_REL" || { bad "cp -al"; exit 1; }
ino_old="$(stat -c %i "$ACTIVE_REL/dist/server.cjs")"
ino_new_before="$(stat -c %i "$NEW_REL/dist/server.cjs")"
[ "$ino_old" = "$ino_new_before" ] && ok "cp -al compartilha inode (esperado: $ino_old)" || bad "cp -al nao compartilhou inode"

echo "=== substituindo o bundle ==="
install -o root -g root -m 644 "$HERE/server.cjs" "$NEW_REL/dist/server.cjs" || { bad "install"; exit 1; }
ino_new_after="$(stat -c %i "$NEW_REL/dist/server.cjs")"
[ "$ino_new_after" != "$ino_old" ] && ok "novo bundle tem inode proprio ($ino_new_after)" || bad "inode compartilhado apos install"
[ "$(sha256sum "$NEW_REL/dist/server.cjs" | cut -d' ' -f1)" = "$EXPECT_CAND_SHA" ] && ok "novo bundle com sha do candidato" || bad "sha do novo bundle"
[ "$(sha256sum "$ACTIVE_REL/dist/server.cjs" | cut -d' ' -f1)" = "$EXPECT_ACTIVE_SHA" ] && ok "release ativa intacta apos substituicao" || bad "release ativa alterada"
[ "$(stat -c %h "$ACTIVE_REL/dist/server.cjs")" = "1" ] && ok "release ativa com links=1" || bad "release ativa com link extra"
node --check "$NEW_REL/dist/server.cjs" && ok "node --check no novo bundle" || bad "node --check"

# a partir daqui existe servico reiniciado: falha => rollback
trap 'if [ "$FAIL" -ne 0 ]; then rollback; exit 1; fi' EXIT

echo "=== publicando ==="
cat > "$DROPIN" <<EOF
[Service]
WorkingDirectory=$NEW_REL
ExecStart=
ExecStart=/usr/bin/node $NEW_REL/dist/server.cjs
EOF
systemctl daemon-reload || bad "daemon-reload"
systemctl restart netvision-api || bad "restart"
for i in $(seq 1 30); do
  [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:3333/health)" = "200" ] && break
  sleep 2
done
[ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:3333/health)" = "200" ] && ok "health 200 apos publicacao" || bad "health nao respondeu 200"
echo "  bundle em uso: $(systemctl show netvision-api -p ExecStart --value | grep -oE '/[^ ]*server\.cjs' | head -1)"

echo "=== smoke ==="
if ! "$HERE/smoke.sh"; then bad "smoke falhou"; fi

if [ "$FAIL" -ne 0 ]; then
  echo "RESULTADO: FALHOU — rollback automatico"
  exit 1
fi
trap - EXIT
echo "RESULTADO: PUBLICADO E VALIDADO (backup em $BACKUP)"
