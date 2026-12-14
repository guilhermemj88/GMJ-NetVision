#!/usr/bin/env bash
# GATES DE PRE-PUBLICACAO (somente leitura) — VNT / vnt-hosts-perf-1feab410
#
# Roda ANTES da janela. Nao reinicia nada, nao escreve em /opt. Grava um baseline
# em BASELINE_OUT (padrao /var/tmp/vnt-hosts-perf-baseline.json) que o smoke usa
# depois para comparacao ESTRUTURAL (ids, contagens, campos) — nunca sha256 de
# corpo, porque /api/hosts carrega dados SNMP dinamicos.
#
# Uso: sudo ./preflight.sh
set -uo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3333}"
USER_NAME="${USER_NAME:-admin}"
USER_PASS="${USER_PASS:?defina USER_PASS}"
EXPECT_ACTIVE_SHA="${EXPECT_ACTIVE_SHA:-7feef326f564a10d6568819ad3fa27454012c54d77a2b5f32d518243149dc264}"
EXPECT_CAND_SHA="${EXPECT_CAND_SHA:-1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0}"
CAND_FILE="${CAND_FILE:-$(dirname "$0")/server.cjs}"
EXPECT_ROUTES="${EXPECT_ROUTES:-142}"
BASELINE_OUT="${BASELINE_OUT:-/var/tmp/vnt-hosts-perf-baseline.json}"
FAIL=0

ok()   { echo "OK   $*"; }
bad()  { echo "FAIL $*"; FAIL=1; }
info() { echo "INFO $*"; }
val()  { if [ "$2" = "$3" ]; then ok "$1 = $3"; else bad "$1 esperado=$2 obtido=$3"; fi; }

echo "=== 1. bundle ativo ==="
bundle="$(systemctl show netvision-api -p ExecStart --value | grep -oE '/[^ ]*server\.cjs' | head -1)"
if [ -z "$bundle" ]; then bad "nao consegui extrair o bundle do ExecStart"; else
  info "bundle ativo: $bundle"
  val "sha256 do bundle ativo" "$EXPECT_ACTIVE_SHA" "$(sha256sum "$bundle" | cut -d' ' -f1)"
  info "ativo: $(stat -c 'inode=%i links=%h bytes=%s' "$bundle")"
  val "links fisicos do bundle ativo" "1" "$(stat -c %h "$bundle")"
fi

echo "=== 2. artefato candidato ==="
if [ ! -r "$CAND_FILE" ]; then bad "candidato ausente: $CAND_FILE"; else
  val "sha256 do candidato" "$EXPECT_CAND_SHA" "$(sha256sum "$CAND_FILE" | cut -d' ' -f1)"
  info "candidato: $(stat -c 'inode=%i bytes=%s' "$CAND_FILE")"
fi

echo "=== 3. paridade de rotas no candidato ==="
if [ -r "$CAND_FILE" ]; then
  routes="$(grep -oE '\.(get|post|put|patch|delete)\("/api/[^"]*"' "$CAND_FILE" | sort -u | wc -l)"
  val "rotas /api no candidato" "$EXPECT_ROUTES" "$routes"
fi

echo "=== 4. migrations ==="
pkgdir="$(cd "$(dirname "$0")" && pwd)"
if find "$pkgdir" -maxdepth 3 -type d -name migrations | grep -q .; then
  bad "o pacote contem diretorio de migrations"
else
  ok "pacote sem migrations"
fi
pending="$(cd /opt/GMJ-NetVision 2>/dev/null && npx --no-install prisma migrate status --schema apps/api/prisma/schema.prisma 2>/dev/null | grep -ciE 'not yet applied|pendente|pending' || true)"
[ "${pending:-0}" -eq 0 ] && ok "nenhuma migration pendente relatada" || bad "$pending migrations pendentes no banco"

echo "=== 5. servicos que NAO devem mudar ==="
for svc in netvision-mcp netvision-mcp-readonly postgresql; do
  val "servico $svc" "active" "$(systemctl is-active "$svc" 2>/dev/null)"
done
gw_cfg=/etc/netvision/mcp-gateway/gateway.json
[ -r "$gw_cfg" ] && info "gateway sha256=$(sha256sum "$gw_cfg" | cut -d' ' -f1)" || bad "gateway ausente"

echo "=== 6. estado da API e baseline estrutural ==="
jar="$(mktemp)"; body="$(mktemp)"
code="$(curl -s -o /dev/null -m 10 -c "$jar" -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -d "{\"usernameOrEmail\":\"$USER_NAME\",\"password\":\"$USER_PASS\"}" "$BASE_URL/api/auth/login")"
val "login" "200" "$code"

if [ "$code" = "200" ]; then
  code="$(curl -s -o "$body" -m 120 -b "$jar" -w '%{http_code}' "$BASE_URL/api/hosts")"
  val "/api/hosts" "200" "$code"
  if [ "$code" = "200" ]; then
    node -e '
      const fs = require("fs");
      const hosts = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (!Array.isArray(hosts)) { console.error("resposta nao e array"); process.exit(2); }
      const byId = Object.fromEntries(hosts.map((h) => [h.id, {
        hostname: h.hostname,
        interfaces: Array.isArray(h.interfaces) ? h.interfaces.length : -1,
        hasDetectedHostname: Boolean(h.detectedHostname),
        pppSupported: Boolean(h.pppSupported),
        pppSource: h.pppSource ?? null,
      }]));
      const baseline = { capturedAt: new Date().toISOString(), hostCount: hosts.length, ids: hosts.map((h) => h.id).sort(), byId };
      fs.writeFileSync(process.argv[2], JSON.stringify(baseline, null, 2));
      const ifaces = hosts.reduce((a, h) => a + (h.interfaces?.length ?? 0), 0);
      const ppp = hosts.filter((h) => h.pppSupported);
      console.log(`INFO baseline hosts=${hosts.length} interfaces=${ifaces}`);
      console.log(`INFO baseline ppp devices=${ppp.length} online=${ppp.reduce((a, h) => a + Number(h.pppOnline ?? 0), 0)}`);
    ' "$body" "$BASELINE_OUT" || bad "falha ao gerar baseline"
    [ -s "$BASELINE_OUT" ] && ok "baseline gravado em $BASELINE_OUT"
  fi
fi
rm -f "$jar" "$body"

echo "=== 7. espaco em disco ==="
avail_kb="$(df -Pk /opt | awk 'NR==2{print $4}')"
info "/opt livre: $((avail_kb / 1024)) MB"
[ "$avail_kb" -gt 1048576 ] && ok "espaco >= 1 GB" || bad "espaco < 1 GB"

echo
if [ "$FAIL" -ne 0 ]; then echo "RESULTADO: NO-GO (corrigir antes da janela)"; exit 1; fi
echo "RESULTADO: GO (pre-condicoes atendidas; janela pode ser solicitada)"
