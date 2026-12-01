#!/usr/bin/env bash
# RELEASE JUNIPER MX204 / DDoS / TELEGRAM sobre a producao da IMPLANTAR. PLANO por padrao; so age com --execute.
# Roda como root no servidor, a partir do STAGING conferido (SHA256SUMS.txt). Nao contem credencial alguma.
#
#   check    --stage <dir>                                   somente leitura: base, espaco, dependencias, chave, saude
#   install  --stage <dir> [--execute]                       releases novas AO LADO das atuais (inativas), sem restart
#   config   [--execute]                                     copia da chave dedicada (dono = usuario da API) + arquivo de variaveis
#   migrate  --stage <dir> --backup <manifesto> [--execute]  migration ADITIVA numa unica transacao (API no ar)
#   activate --stage <dir> [--com-vsi-mac] [--execute]       troca o codigo; monitor e Telegram DESLIGADOS; retorno automatico
#   off      [--execute]                                     emergencia: desliga monitor e Telegram no banco, SEM restart
#   rollback [--execute]                                     remove os drop-ins: volta a API e a Web anteriores
#   verify                                                   somente leitura: o que esta em execucao
#
# BASES ACEITAS (detectadas pelo processo): A = API f81158b + Web fb855a4; B = API e Web 2905f19 (VSI/MAC publicada).
# O pacote INCLUI a release VSI/MAC 2905f19: sobre a base A, publicar este pacote publica tambem a VSI/MAC (exige --com-vsi-mac).
# Este script NAO liga o monitor nem o Telegram (isso e feito por um ADMIN na Web), nao fala com o MX204, nao muda perfis VSI,
# AUTO, F1A, MCP, firewall, retencao, BGP ou mitigacao.
# SEM pipefail de proposito: `cmd | grep -q` sai cedo e o produtor recebe SIGPIPE.
set -u
export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HERE=$(cd "$(dirname "$0")" && pwd); . "$HERE/lib-ops.sh"; . "$HERE/release.env.sh"
CMD=${1:-}; shift || true
STAGE=""; EXEC=0; WITH_MAC=0; BACKUP=""
while [ $# -gt 0 ]; do case "$1" in
  --stage) STAGE=$2; shift 2;; --backup) BACKUP=$2; shift 2;; --execute) EXEC=1; shift;; --com-vsi-mac) WITH_MAC=1; shift;;
  *) die "argumento desconhecido: $1";; esac; done
[ "$(id -u)" = 0 ] || die "exige root"
NODE_BIN=${NODE_BIN:-/usr/bin/node}
API_RELEASES=${API_RELEASES:-/opt/netvision-auto-activate/releases}
WEB_RELEASES=${WEB_RELEASES:-/opt/GMJ-NetVision-web-responsive/releases}
SD=${SD:-/etc/systemd/system}
ETC=${ETC:-/etc/netvision}
STATE_DIR=${STATE_DIR:-/var/lib/netvision-release-juniper}
API_URL=${API_URL:-http://127.0.0.1:3333}
WEB_URL=${WEB_URL:-http://127.0.0.1:3000}
DEDICATED_URL=${DEDICATED_URL:-http://127.0.0.1:3343}
KEY_SRC=${KEY_SRC:-/home/guilherme/.netvision-keys/mx204-ddos/id_ed25519}
KEY_FP=${KEY_FP:-SHA256:CES0BV1eB0HXAqKk2Pvv6n8y0xZLP1B0b3mpZZd8450}
KEY_DIR="$ETC/keys/mx204-ddos"; KEY_DST="$KEY_DIR/id_ed25519"
ENV_FILE="$ETC/ddos-juniper-liberar.env"
MX_HOST=${MX_HOST:-45.168.203.250}; MX_PORT=${MX_PORT:-2222}; MX_USER=${MX_USER:-guilherme}
MX_HOST_KEY=${MX_HOST_KEY:-SHA256:j/Wt/UTm9xujIUPP//bPpRiB1FFrFp8J3aj56Rz7NZs}
MX_DEVICE_ID=${MX_DEVICE_ID:-host-31edc946-cc8d-49b1-9330-12fb04f4bd37}
F1A_HOST_ID=host-377c554a-8d1e-47c4-baa4-f258693b4d91
MIN_FREE_BYTES=$((5*1024*1024*1024))
step() { echo "   -> $*"; }
z() { printf 'z%.0s' $(seq 1 "$1"); }
DI="$SD/netvision-api.service.d"; WDI="$SD/netvision-web.service.d"
DROPIN_API="$(z 57)-juniper-ddos.conf"; DROPIN_WEB="$(z 48)zzzz-juniper-ddos-web.conf"
DROPIN_WEB_USER="$(z 48)zz-seg-web-usuario.conf"
API_REL="$API_RELEASES/$JN_SHA"; WEB_REL="$WEB_RELEASES/$JN_SHA"
NEW_EXEC="$NODE_BIN $API_REL/apps/api/dist/server.cjs"
UNITS="netvision-api netvision-web netvision-mcp netvision-fast-observer netvision-mcp-vsi netvision-mcp-vsi.socket netvision-snmp-retention.timer"

# ---- base anterior (alvo do retorno)
set_base() { # A|B
  BASE=$1
  case "$1" in
    A) PREV_API_SHA=$JN_A_API_SHA; PREV_WEB_SHA=$JN_A_WEB_SHA; PREV_SERVER=$JN_A_SERVER_SHA256; DROPIN_API_PREV="$(z 55)-seg-p03.conf"; DROPIN_WEB_PREV="$(z 48)z-seg-web.conf";;
    B) PREV_API_SHA=$JN_B_SHA; PREV_WEB_SHA=$JN_B_SHA; PREV_SERVER=$JN_B_SERVER_SHA256; DROPIN_API_PREV="$(z 56)-macp03.conf"; DROPIN_WEB_PREV="$(z 48)zzz-macp03-web.conf";;
  esac
  PREV_API_REL="$API_RELEASES/$PREV_API_SHA"; PREV_WEB_REL="$WEB_RELEASES/$PREV_WEB_SHA"
  PREV_EXEC="$NODE_BIN $PREV_API_REL/apps/api/dist/server.cjs"
}
detect_base() {
  local cwd; cwd=$(readlink "/proc/$(api_pid)/cwd" 2>/dev/null)
  case "$cwd" in
    "$API_RELEASES/$JN_A_API_SHA/apps/api") set_base A;;
    "$API_RELEASES/$JN_B_SHA/apps/api") set_base B;;
    "$API_REL/apps/api") if [ -f "$STATE_DIR/base" ]; then set_base "$(cat "$STATE_DIR/base")"; elif [ -f "$DI/$(z 56)-macp03.conf" ]; then set_base B; else set_base A; fi;;
    *) echo "BASE NAO RECONHECIDA: a API em execucao e '$cwd'. Nada foi feito: refazer o pacote sobre a producao atual."; exit 3;;
  esac
}

http() { curl -s -m 8 -o /dev/null -w '%{http_code}' "$1"; }
wait_http() { local i; for i in $(seq 1 "${HEALTH_WAIT:-90}"); do [ "$(http "$1")" = 200 ] && return 0; sleep 1; done; return 1; }
sha_file() { sha256sum "$1" 2>/dev/null | cut -c1-64; }
tree_hash() { [ -e "$1" ] || { echo ausente; return 0; }; (cd "$1" && { find . -printf '%p|%y|%m|%u|%g|%l\n' | sort; find . -type f -print0 | sort -z | xargs -0 -r sha256sum; } | sha256sum | cut -c1-16); }
dir_but() { [ -d "$1" ] || { echo ausente; return 0; }; (cd "$1" && for f in $(ls -1 | sort); do [ "$f" = "$2" ] || sha256sum -- "$f"; done) | sha256sum | cut -c1-16; }
web_pid() { systemctl show netvision-web -p MainPID --value; }
web_cwd() { readlink "/proc/$(web_pid)/cwd" 2>/dev/null; }
api_user() { local u; u=$(systemctl show netvision-api -p User --value); echo "${u:-root}"; }
active_units() { local u out=""; for u in $UNITS; do [ "$(systemctl is-active "$u" 2>/dev/null)" = active ] && out="$out $u"; done; echo "$out"; }
# Environment efetivo SEM o arquivo desta release: prova que nada mais mudou
env_core() { systemctl show netvision-api -p Environment -p EnvironmentFiles | grep -vF "$ENV_FILE" | sha256sum | cut -c1-16; }
env_value() { proc_environ | sed -n "s/^$1=//p" | head -1; }
manual_path() { env_value VSI_DIAGNOSTIC_ACCESS_FILE; }
batch_dir() { local d; d=$(env_value VSI_DIAGNOSTIC_BATCH_DIR); echo "${d:-$ETC/vsi-diagnostic-batch}"; }
mac_profiles() { # quantos perfis (manual + lote) tem a operacao MAC; so conta
  python3 -I - "$(manual_path)" "$(batch_dir)/profiles.json" <<'PY'
import json, sys
out = []
for path in sys.argv[1:]:
    try:
        data = json.load(open(path))
        items = data.get('profiles', []) if isinstance(data, dict) else data
        out.append(f"{sum(1 for p in items if 'MAC' in p.get('operations', []))}/{len(items)}")
    except FileNotFoundError:
        out.append('ausente')
    except Exception:
        out.append('ilegivel')
print('manual=' + out[0] + ' lote=' + out[1])
PY
}
samples_since() { db_ro "select count(*) from \"InterfaceMetricSample\" where \"timestamp\" > (to_timestamp($1) at time zone 'utc')" 2>/dev/null; }
migrations() { db_ro "select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null"; }
migration_state() { db_ro "select coalesce((select case when finished_at is not null and rolled_back_at is null and checksum = '$JN_MIGRATION_SHA256' then 'aplicada' else 'inconsistente' end from _prisma_migrations where migration_name = '$JN_MIGRATION'), 'ausente')"; }
juniper_tables() { db_ro "select count(*) from pg_tables where schemaname = current_schema() and tablename in ('JuniperDdosMitigationState','JuniperDdosMitigationEvent','JuniperDdosNotification','JuniperDdosMonitorControl')"; }
control_state() { db_ro "select coalesce((select \"monitorEnabled\"::text || '/' || \"mediaEnabled\"::text from \"JuniperDdosMonitorControl\" where id = 'default'), 'ausente')" 2>/dev/null; }
auto_profiles() { db_ro "select id||'|'||mode::text||'|'||enabled from \"BgpMitigationProfile\" order by id" | sha256sum | cut -c1-16; }
auto_age() { db_ro "select coalesce(extract(epoch from ((now() at time zone 'utc') - max(\"lastSampleAt\")))::int::text, 'sem amostra') from \"BgpMitigationRuntime\"" 2>/dev/null; }
alarms_hash() { db_ro "select count(*) || ':' || coalesce(md5(string_agg(id || type::text || coalesce(\"endedAt\"::text, ''), '|' order by id)), '-') from \"Alarm\" where \"startedAt\" < (to_timestamp($1) at time zone 'utc') and \"endedAt\" < (to_timestamp($1) at time zone 'utc')"; }
# alarmes do tipo novo: tem de ser 0 (Central desligada). Um so ja quebraria a leitura nos processos antigos do mesmo banco e na API do retorno.
new_alarms() { db_ro "select count(*) from \"Alarm\" where type::text = 'JUNIPER_DDOS_MITIGATION'" 2>/dev/null; }
ssh_open() { db_ro "select count(*) from \"MplsSshSessionLog\" where \"finishedAt\" is null and \"startedAt\" > now() - interval '24 hours'" 2>/dev/null || echo '?'; }
mx_connections() { ss -Htn state established state syn-sent dst "$MX_HOST:$MX_PORT" 2>/dev/null | wc -l; }
# escrita restrita: mesma conexao da API, SQL pela entrada padrao (nada em argv), para na 1a falha
db_rw() { local url; url=$(proc_environ | sed -n 's/^DATABASE_URL=//p' | head -1); url="${url%%\?*}"; [ -n "$url" ] || return 2; PGOPTIONS='-c lock_timeout=5000 -c statement_timeout=60000' psql -X -A -t -q -v ON_ERROR_STOP=1 "$url"; }
BASE_VARS="ETC0 MAN0 MACP0 AUTO0 ENV0 PROF0 MIG0 ACT0 OBS0 DAPI0 DWEB0 DMCP0 RET0"
retention() { echo "$(readlink /opt/netvision-snmp-retention/current 2>/dev/null)|$(systemctl is-enabled netvision-snmp-retention.timer 2>/dev/null)|$(sha_file /etc/netvision-snmp-retention/retention.env)"; }
snapshot() {
  ETC0=$(tree_hash "$ETC"); local m; m=$(manual_path); MAN0=$([ -n "$m" ] && sha_file "$m" || echo sem-arquivo); MACP0=$(mac_profiles)
  AUTO0=$(auto_core_snapshot | sha256sum | cut -c1-16); ENV0=$(env_core); PROF0=$(auto_profiles); MIG0=$(migrations)
  ACT0=$(active_units); OBS0=$(systemctl show netvision-fast-observer -p MainPID --value)
  DAPI0=$(dir_but "$DI" "$DROPIN_API"); DWEB0=$(dir_but "$WDI" "$DROPIN_WEB"); DMCP0=$(tree_hash "$SD/netvision-mcp-vsi.service.d"); RET0=$(retention)
}
same() { if [ "$3" = "$4" ]; then pass "$1: $2 inalterado"; else ${5:-fail} "$1: $2 MUDOU"; fi; }
verify_preserved() { # <rotulo> [soft]
  local l=$1 m how=fail u miss=""; [ "${2:-0}" = 1 ] && how=warn
  m=$(manual_path)
  same "$l" "$ETC (perfis, lote, chaves, aprovacoes, credenciais, politicas)" "$ETC0" "$(tree_hash "$ETC")" $how
  same "$l" "arquivo MANUAL de perfis" "$MAN0" "$([ -n "$m" ] && sha_file "$m" || echo sem-arquivo)" $how
  same "$l" "perfis com MAC ($MACP0)" "$MACP0" "$(mac_profiles)" $how
  same "$l" "AUTO efetivo do processo" "$AUTO0" "$(auto_core_snapshot | sha256sum | cut -c1-16)"
  same "$l" "Environment efetivo da API (fora o arquivo desta release)" "$ENV0" "$(env_core)"
  same "$l" "perfis de mitigacao no banco" "$PROF0" "$(auto_profiles)"
  same "$l" "contagem de migrations ($MIG0)" "$MIG0" "$(migrations)"
  same "$l" "demais drop-ins da API" "$DAPI0" "$(dir_but "$DI" "$DROPIN_API")"
  same "$l" "demais drop-ins da Web" "$DWEB0" "$(dir_but "$WDI" "$DROPIN_WEB")"
  same "$l" "drop-ins do MCP dedicado" "$DMCP0" "$(tree_hash "$SD/netvision-mcp-vsi.service.d")"
  same "$l" "retencao SNMP" "$RET0" "$(retention)"
  same "$l" "observer (sem reinicio)" "$OBS0" "$(systemctl show netvision-fast-observer -p MainPID --value)"
  for u in $ACT0; do [ "$(systemctl is-active "$u")" = active ] || miss="$miss $u"; done
  [ -z "$miss" ] && pass "$l: unidades que estavam ativas continuam ativas" || fail "$l: unidades paradas:$miss"
  case " $ACT0 " in *" netvision-mcp-vsi"*) wait_http "$DEDICATED_URL/health" && pass "$l: MCP dedicado responde /health 200" || fail "$l: MCP dedicado NAO responde em $DEDICATED_URL";; esac
  grep -q "^VSI_MCP_DENIED_HOST_IDS=.*$F1A_HOST_ID" <<<"$(proc_environ)" && pass "$l: F1A na lista de exclusao do processo" || fail "$l: F1A fora da lista de exclusao"
  [ "$(ssh_open)" = 0 ] && pass "$l: 0 sessoes SSH de diagnostico abertas" || fail "$l: sessoes SSH de diagnostico: $(ssh_open)"
}
verify_api() { # <rotulo> <exec> <release> <sha_server> <ultimo_dropin>
  local l=$1 pid; pid=$(api_pid)
  { [ -n "$pid" ] && [ "$pid" != 0 ]; } || { fail "$l: API sem MainPID"; return; }
  [ "$(exec_argv)" = "$2" ] && pass "$l: ExecStart efetivo = $2" || fail "$l: ExecStart efetivo = '$(exec_argv)'"
  [ "$(last_execstart_dropin)" = "$5" ] && pass "$l: ultimo drop-in com ExecStart = $5" || fail "$l: ultimo drop-in com ExecStart = '$(last_execstart_dropin)'"
  [ "$(proc_cmdline "$pid")" = "$2" ] && pass "$l: cmdline real do processo confere" || fail "$l: cmdline = '$(proc_cmdline "$pid")'"
  [ "$(readlink "/proc/$pid/cwd")" = "$3/apps/api" ] && pass "$l: cwd da API = $3/apps/api" || fail "$l: cwd da API = $(readlink "/proc/$pid/cwd")"
  [ "$(sha_file "$3/apps/api/dist/server.cjs")" = "$4" ] && pass "$l: sha256 do server.cjs = ${4:0:16}" || fail "$l: sha256 do server.cjs diverge"
  [ "$(http "$API_URL/health")" = 200 ] && pass "$l: API /health 200" || fail "$l: API /health"
}
verify_web() { # <rotulo> <release> <ultimo_dropin_com_WorkingDirectory>
  local l=$1 p f last="" n; p=$(web_pid)
  { [ -n "$p" ] && [ "$p" != 0 ]; } || { fail "$l: Web sem MainPID"; return; }
  for f in $(ls -1 "$WDI" | sort); do grep -qE '^WorkingDirectory=.+' "$WDI/$f" && last=$f; done
  [ "$last" = "$3" ] && pass "$l: ultimo drop-in da Web com WorkingDirectory = $3" || fail "$l: ultimo drop-in da Web = '$last'"
  [ "$(web_cwd)" = "$2/web/apps/web" ] && pass "$l: cwd da Web = $2/web/apps/web" || fail "$l: cwd da Web = '$(web_cwd)'"
  [ "$(stat -c %u "/proc/$p")" != 0 ] && pass "$l: Web SEM root (uid $(stat -c %u "/proc/$p"))" || fail "$l: Web rodando como root"
  n=$(tr '\0' '\n' < "/proc/$p/environ" | grep -cE '^(DATABASE_URL|CREDENTIAL_ENCRYPTION_KEY|NETVISION_MCP_PASSWORD|ZABBIX_TOKEN|DEFAULT_ADMIN_PASSWORD|DEMO_ADMIN_PASSWORD|DIAGNOSTICS_BRIDGE_KEY_FILE)=')
  [ "$n" = 0 ] && pass "$l: Web sem segredos no ambiente" || fail "$l: Web recebe $n variaveis secretas"
  [ "$(http "$WEB_URL/login")" = 200 ] && pass "$l: Web /login 200" || fail "$l: Web /login"
}
has() { grep -rqs --include="$2" -e "$3" "$1" 2>/dev/null; }
markers() { # <rotulo> <api_nova> <web_nova>
  local m
  for m in $JN_API_MARKERS; do
    has "$2/apps/api/dist" server.cjs "$m" && pass "$1: API nova contem $m" || fail "$1: API nova sem $m"
    has "$PREV_API_REL/apps/api/dist" server.cjs "$m" && fail "$1: a API atual ja contem $m (release errada?)" || pass "$1: API atual nao contem $m"
  done
  has "$2/apps/api/dist" server.cjs MAC_HOMOLOGATION_SINGLE_HOST && pass "$1: API nova preserva a VSI/MAC 2905f19" || fail "$1: API nova sem a VSI/MAC"
  has "$3/web" '*.js' "$JN_WEB_MARKER" && pass "$1: Web nova contem o painel do monitor Juniper" || fail "$1: Web nova sem o painel"
  has "$3/web" '*.js' vsi-mac-authorization && pass "$1: Web nova preserva a VSI/MAC 2905f19" || fail "$1: Web nova sem a VSI/MAC"
}
same_deps() { # <api_nova>: dependencias identicas e UMA migration a mais (a conhecida)
  local extra; extra=$(diff <(ls "$PREV_API_REL/apps/api/prisma/migrations" | sort) <(ls "$1/apps/api/prisma/migrations" | sort) | grep '^[<>]')
  [ "$extra" = "> $JN_MIGRATION" ] && pass "prisma: so acrescenta a migration $JN_MIGRATION" || fail "prisma: diferenca inesperada de migrations: $extra"
  [ "$(sha_file "$1/apps/api/prisma/migrations/$JN_MIGRATION/migration.sql")" = "$JN_MIGRATION_SHA256" ] && pass "migration.sql confere (${JN_MIGRATION_SHA256:0:16})" || fail "migration.sql diverge"
  diff -rq "$PREV_API_REL/apps/api/prisma/migrations" "$1/apps/api/prisma/migrations" | grep -q '^Files' && fail "migration antiga alterada" || pass "migrations antigas identicas"
  [ "$( (cd "$1/node_modules" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum) | sha256sum)" = "$( (cd "$PREV_API_REL/node_modules" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum) | sha256sum)" ] && pass "node_modules da API identico ao atual: nenhuma dependencia trocada" || fail "node_modules da API difere"
}
key_fp() { ssh-keygen -y -P '' -f "$1" 2>/dev/null | ssh-keygen -lf - 2>/dev/null | awk '{print $2}'; }
config_ok() { # <rotulo>: chave e arquivo de variaveis prontos para o usuario da API (nada de conteudo e impresso)
  local u; u=$(api_user)
  [ -f "$KEY_DST" ] && [ ! -L "$KEY_DST" ] && [ "$(stat -c '%U %a' "$KEY_DST")" = "$u 600" ] && pass "$1: chave dedicada presente, dono $u, 0600" || fail "$1: chave dedicada ausente ou com dono/modo errado ($(stat -c '%U %a' "$KEY_DST" 2>/dev/null || echo ausente))"
  [ "$(stat -c '%U %a' "$KEY_DIR" 2>/dev/null)" = "$u 700" ] && pass "$1: pasta da chave 0700" || fail "$1: pasta da chave com dono/modo errado"
  [ "$(key_fp "$KEY_DST")" = "$KEY_FP" ] && pass "$1: impressao digital da chave confere" || fail "$1: impressao digital da chave diverge"
  [ "$(stat -c '%U %a' "$ENV_FILE" 2>/dev/null)" = "root 600" ] && [ "$(sha_file "$ENV_FILE")" = "$(env_text | sha256sum | cut -c1-64)" ] && pass "$1: arquivo de variaveis confere" || fail "$1: arquivo de variaveis ausente ou alterado"
}
env_text() { cat <<EOF
# Juniper MX204 / DDoS (somente leitura). Sem segredos: so caminhos e impressoes digitais.
# MONITOR_ENABLED e ALERT_MEDIA_ENABLED sao o TETO: quem liga e desliga e o ADMIN na Web (nascem desligados no banco).
DDOS_JUNIPER_LIBERAR_ENABLED=true
DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256=$JN_SCRIPT_SHA256
DDOS_JUNIPER_LIBERAR_SSH_HOST=$MX_HOST
DDOS_JUNIPER_LIBERAR_SSH_PORT=$MX_PORT
DDOS_JUNIPER_LIBERAR_SSH_USERNAME=$MX_USER
DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH=$KEY_DST
DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256=$MX_HOST_KEY
DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID=$MX_DEVICE_ID
DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=true
DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS=${MONITOR_INTERVAL:-60}
DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED=true
EOF
}
health_notes() {
  local a; a=$(auto_age)
  case "$a" in ''|*[!0-9]*) warn "AUTO: sem leitura de frescor ($a)";; *) if [ "$a" -gt 600 ]; then warn "AUTO SEM AVALIAR ha $((a/60)) min (posse do FAST perdida?). Reiniciar a API RELIGA o AUTO: confirmar com o responsavel."; else pass "AUTO avaliando (ultima amostra ha $a s)"; fi;; esac
}
do_check() {
  [ -n "$STAGE" ] || die "--stage obrigatorio"
  detect_base; echo "== CONFERENCIA (somente leitura) $(date -u +%FT%TZ) base=$BASE API=${PREV_API_SHA:0:7} Web=${PREV_WEB_SHA:0:7} =="
  (cd "$STAGE" && sha256sum -c --quiet SHA256SUMS.txt) && pass "staging confere" || fail "staging divergente"
  local free; free=$(df -B1 --output=avail / | tail -1 | tr -dc 0-9); [ "$free" -ge $((MIN_FREE_BYTES+1024*1024*1024)) ] && pass "espaco livre $((free/1048576)) MiB" || fail "espaco insuficiente: $((free/1048576)) MiB"
  local c; for c in psql ssh-keygen node curl python3 ss tar sha256sum; do command -v $c >/dev/null && pass "comando $c" || fail "comando $c ausente"; done
  [ "$(sha_file "$PREV_API_REL/apps/api/dist/server.cjs")" = "$PREV_SERVER" ] && pass "API atual integra (alvo do retorno)" || fail "API atual diverge do registrado"
  [ "$(db_ro "select count(*) from \"Device\" where id = '$MX_DEVICE_ID' and upper(vendor::text) like 'JUNIPER%'")" = 1 ] && pass "MX204 no inventario" || fail "MX204 fora do inventario ($MX_DEVICE_ID)"
  [ "$(db_ro "select count(*) from \"MediaIntegration\" where purpose::text = 'NETWORK_ALARMS' and enabled and \"outboundUrl\" is not null")" -ge 1 ] && pass "canal NETWORK_ALARMS (n8n) configurado" || warn "canal NETWORK_ALARMS nao configurado: notificacoes ficariam NO_CHANNEL"
  echo "   | migrations no banco: $(migrations); a desta release: $(migration_state)"
  echo "   | chave de origem: $([ -f "$KEY_SRC" ] && stat -c '%U %a' "$KEY_SRC" || echo ausente); usuario da API: $(api_user)"
  echo "   | chave operacional (monitor/Telegram): $(control_state)"
  health_notes
  echo "CONFERENCIA: PASS=$PASSN FAIL=$FAILN AVISOS=$WARNN"; [ "$FAILN" = 0 ]
}
do_install() {
  [ -n "$STAGE" ] || die "--stage obrigatorio"
  detect_base; echo "== INSTALACAO INATIVA $JN_SHORT $(date -u +%FT%TZ) base=$BASE =="
  (cd "$STAGE" && sha256sum -c --quiet SHA256SUMS.txt) && pass "staging confere com SHA256SUMS.txt" || { fail "staging divergente"; return 1; }
  local free; free=$(df -B1 --output=avail / | tail -1 | tr -dc 0-9)
  [ "$free" -ge $((MIN_FREE_BYTES+1024*1024*1024)) ] && pass "espaco livre $((free/1048576)) MiB" || { fail "espaco insuficiente: $((free/1048576)) MiB"; return 1; }
  [ "$(sha_file "$STAGE/$JN_API_PKG")" = "$JN_API_PKG_SHA256" ] && [ "$(sha_file "$STAGE/$JN_WEB_PKG")" = "$JN_WEB_PKG_SHA256" ] && pass "sha256 dos dois pacotes confere" || { fail "pacote divergente"; return 1; }
  [ "$(sha_file "$PREV_API_REL/apps/api/dist/server.cjs")" = "$PREV_SERVER" ] && pass "API atual ${PREV_API_SHA:0:7} presente e intacta (alvo do retorno)" || { fail "API atual ausente/divergente"; return 1; }
  [ -f "$PREV_WEB_REL/web/apps/web/server.js" ] && pass "Web atual ${PREV_WEB_SHA:0:7} presente (alvo do retorno)" || { fail "Web atual ausente"; return 1; }
  local fp0 p0 d0 e0 tmp; fp0=$(fp_light "$PREV_API_REL"; fp_light "$PREV_WEB_REL"); p0=$(procs); d0="$(tree_hash "$DI")$(tree_hash "$WDI")"; e0=$(tree_hash "$ETC")
  tmp=$(mktemp -d "${TMPDIR:-/var/tmp}/juniper.XXXXXX"); trap 'rm -rf -- "$tmp"' RETURN
  inst() { # <pacote> <destino> <manifesto> <rotulo>
    if [ -e "$2" ]; then verify_tree "$STAGE/$3" "$2" "($4 ja instalada)" && { pass "$4 ja instalada e identica"; return 0; }; fail "$4 existe e DIFERE do pacote"; return 1; fi
    mkdir -p "$tmp/$4" && tar -xzf "$STAGE/$1" -C "$tmp/$4" --no-same-owner || { fail "$4: extracao falhou"; return 1; }
    [ "$4" = web ] && mkdir -p "$tmp/$4/web/apps/web/.next/cache/images" # Next 16.4: a Web sem root nao pode cria-la
    chown -R root:root "$tmp/$4"; chmod -R u+rwX,go+rX,go-w "$tmp/$4"; chmod 0755 "$tmp/$4"
    verify_tree "$STAGE/$3" "$(readlink -f "$tmp/$4")" "(pacote $4)" && pass "$4: arvore confere com o manifesto" || { fail "$4: pacote nao confere com o manifesto"; return 1; }
    if [ "$EXEC" = 1 ]; then install -d -m 0755 "$(dirname "$2")"; mv "$tmp/$4" "$2"; step "$4 instalada em $2"; else step "[plano] instalar $4 em $2"; fi
  }
  inst "$JN_API_PKG" "$API_REL" "$JN_API_MANIFEST" api || return 1
  inst "$JN_WEB_PKG" "$WEB_REL" "$JN_WEB_MANIFEST" web || return 1
  local a=$API_REL w=$WEB_REL; [ -d "$a" ] || a="$tmp/api"; [ -d "$w" ] || w="$tmp/web"
  [ "$(cat "$a/SOURCE_SHA" 2>/dev/null)" = "$JN_SHA" ] && [ "$(cat "$w/SOURCE_SHA" 2>/dev/null)" = "$JN_SHA" ] && pass "SOURCE_SHA das duas = $JN_SHORT" || fail "SOURCE_SHA diverge"
  same_deps "$a"; markers "instalacao" "$a" "$w"
  [ "$fp0" = "$(fp_light "$PREV_API_REL"; fp_light "$PREV_WEB_REL")" ] && pass "releases atuais INTACTAS" || fail "release atual foi alterada"
  [ "$p0" = "$(procs)" ] && pass "nenhum processo reiniciado" || fail "processo mudou"
  [ "$d0" = "$(tree_hash "$DI")$(tree_hash "$WDI")" ] && [ "$e0" = "$(tree_hash "$ETC")" ] && pass "drop-ins e $ETC inalterados" || fail "drop-in ou $ETC alterado"
  echo "INSTALACAO INATIVA$([ "$EXEC" = 1 ] || echo ' (plano)'): PASS=$PASSN FAIL=$FAILN"; [ "$FAILN" = 0 ]
}
do_config() {
  local u; u=$(api_user); echo "== CHAVE E VARIAVEIS (usuario da API: $u) =="
  [ -f "$KEY_SRC" ] && [ ! -L "$KEY_SRC" ] && pass "chave de origem presente" || { fail "chave de origem ausente: $KEY_SRC"; return 1; }
  [ "$(key_fp "$KEY_SRC")" = "$KEY_FP" ] && pass "impressao digital da origem confere" || { fail "impressao digital da origem diverge"; return 1; }
  if [ "$EXEC" != 1 ]; then step "[plano] $KEY_DIR ($u 0700), $KEY_DST ($u 0600), $ENV_FILE (root 0600). A chave de origem nao e alterada; nada e impresso."; return 0; fi
  local p0; p0=$(procs)
  # pastas acima da chave: so acrescenta a propria; a que ja existe nao muda de dono/modo
  [ -d "$ETC/keys" ] || install -d -m 0711 -o root -g root "$ETC/keys"
  install -d -m 0700 -o "$u" -g "$(id -gn "$u")" "$KEY_DIR"
  install -m 0600 -o "$u" -g "$(id -gn "$u")" "$KEY_SRC" "$KEY_DST" || { fail "copia da chave"; return 1; }
  (umask 077; env_text > "$ENV_FILE.novo" && mv "$ENV_FILE.novo" "$ENV_FILE") && chown root:root "$ENV_FILE" && chmod 600 "$ENV_FILE"
  config_ok "config"
  [ "$p0" = "$(procs)" ] && pass "nenhum processo reiniciado" || fail "processo mudou"
  echo "CONFIG: PASS=$PASSN FAIL=$FAILN"; [ "$FAILN" = 0 ]
}
do_migrate() {
  [ -n "$STAGE" ] || die "--stage obrigatorio"
  detect_base; echo "== MIGRATION ADITIVA $JN_MIGRATION $(date -u +%FT%TZ) =="
  local sql="$API_REL/apps/api/prisma/migrations/$JN_MIGRATION/migration.sql" st n0 t0 a0
  [ "$(sha_file "$sql")" = "$JN_MIGRATION_SHA256" ] && pass "migration.sql da release instalada confere" || { fail "migration.sql ausente ou divergente (instale a release antes)"; return 3; }
  grep -qiE '^\s*(DROP|DELETE|TRUNCATE|UPDATE|ALTER TABLE)\b' "$sql" && { fail "migration.sql contem comando nao aditivo"; return 3; } || pass "migration.sql so cria (nenhum DROP/DELETE/UPDATE/ALTER TABLE)"
  st=$(migration_state); n0=$(migrations)
  if [ "$st" = aplicada ]; then pass "ja aplicada com o mesmo checksum: nada a fazer"; echo "MIGRATION: PASS=$PASSN FAIL=$FAILN"; [ "$FAILN" = 0 ]; return; fi
  [ "$st" = ausente ] && [ "$(juniper_tables)" = 0 ] && pass "nao aplicada e sem restos" || { fail "estado inesperado: migration=$st tabelas=$(juniper_tables). Nada foi alterado."; return 3; }
  [ "$(db_ro "select count(*) from _prisma_migrations where finished_at is null and rolled_back_at is null")" = 0 ] && pass "nenhuma migration interrompida no banco" || { fail "ha migration interrompida no banco"; return 3; }
  [ -n "$BACKUP" ] && pass "backup informado: $BACKUP" || { fail "informe --backup <manifesto do backup desta janela>"; return 3; }
  if [ "$EXEC" != 1 ]; then step "[plano] BEGIN; migration.sql; registro em _prisma_migrations; COMMIT (tudo ou nada; lock_timeout 5 s; API no ar)"; return 0; fi
  t0=$(date +%s); a0=$(alarms_hash "$t0"); local p0; p0=$(procs)
  { echo 'BEGIN;'; cat "$sql"; echo; echo "INSERT INTO \"_prisma_migrations\" (\"id\", \"checksum\", \"finished_at\", \"migration_name\", \"logs\", \"rolled_back_at\", \"started_at\", \"applied_steps_count\") VALUES (gen_random_uuid()::text, '$JN_MIGRATION_SHA256', now(), '$JN_MIGRATION', NULL, NULL, now(), 1);"; echo 'COMMIT;'; } | db_rw
  local rc=$?
  if [ $rc != 0 ]; then
    [ "$(migration_state)" = ausente ] && [ "$(juniper_tables)" = 0 ] && echo "MIGRATION NAO APLICADA: a transacao foi desfeita por inteiro e o banco esta como antes. Pode repetir." || echo "ATENCAO: estado inesperado depois da falha: migration=$(migration_state) tabelas=$(juniper_tables)"
    return 4
  fi
  [ "$(migration_state)" = aplicada ] && [ "$(migrations)" = $((n0+1)) ] && pass "registrada em _prisma_migrations ($n0 -> $((n0+1)))" || fail "registro em _prisma_migrations inesperado"
  [ "$(juniper_tables)" = 4 ] && pass "4 tabelas criadas" || fail "tabelas criadas: $(juniper_tables)"
  [ "$(db_ro "select (select count(*) from \"JuniperDdosMitigationState\") + (select count(*) from \"JuniperDdosMitigationEvent\") + (select count(*) from \"JuniperDdosNotification\") + (select count(*) from \"JuniperDdosMonitorControl\")")" = 0 ] && pass "tabelas vazias (monitor e Telegram desligados)" || fail "tabelas nao vazias"
  [ "$(db_ro "select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'AlarmType' and e.enumlabel = 'JUNIPER_DDOS_MITIGATION'")" = 1 ] && pass "AlarmType ganhou JUNIPER_DDOS_MITIGATION" || fail "enum sem o valor novo"
  [ "$(alarms_hash "$t0")" = "$a0" ] && pass "alarmes encerrados antes da migration identicos" || fail "alarmes antigos mudaram"
  [ "$p0" = "$(procs)" ] && [ "$(http "$API_URL/health")" = 200 ] && pass "API atual segue no ar, sem reinicio" || fail "API afetada"
  echo "MIGRATION: PASS=$PASSN FAIL=$FAILN"; [ "$FAILN" = 0 ]
}
do_rollback() {
  local need_api=0 need_web=0 rc=0
  [ -n "${BASE:-}" ] || detect_base
  echo "== RETORNO: remover os dois drop-ins -> API ${PREV_API_SHA:0:7} / Web ${PREV_WEB_SHA:0:7} (base $BASE) =="
  [ "$(sha_file "$PREV_API_REL/apps/api/dist/server.cjs")" = "$PREV_SERVER" ] || { echo "RETORNO ABORTADO: a API anterior nao confere. Nada foi tocado."; return 5; }
  if [ "$EXEC" != 1 ]; then step "[plano] desligar monitor/Telegram no banco; rm $DI/$DROPIN_API $WDI/$DROPIN_WEB; daemon-reload; restart somente do que foi trocado; conferir. A migration FICA (aditiva, inerte)."; return 0; fi
  if [ -f "$STATE_DIR/baseline.env" ]; then . "$STATE_DIR/baseline.env"; else snapshot; echo "   AVISO: sem baseline salvo; comparacoes usam o estado atual"; fi
  # nada volta ligado numa proxima ativacao
  [ "$(juniper_tables 2>/dev/null)" = 4 ] && { control_off >/dev/null 2>&1 || echo "   AVISO: nao foi possivel desligar as chaves no banco (a API anterior nao as usa)"; }
  if [ "$(new_alarms)" -gt 0 ] 2>/dev/null; then # so com a Central ligada a mao: a API anterior nao le este tipo; guarda e retira
    install -d -m 0700 "$STATE_DIR"; db_ro "select row_to_json(a) from \"Alarm\" a where type::text = 'JUNIPER_DDOS_MITIGATION'" > "$STATE_DIR/alarmes-juniper-$(date +%s).jsonl"
    echo "DELETE FROM \"Alarm\" WHERE type::text = 'JUNIPER_DDOS_MITIGATION';" | db_rw && echo "   alarmes do tipo novo guardados em $STATE_DIR e retirados da tabela (o historico do monitor fica)" || { rc=1; echo "   FALHA ao retirar alarmes do tipo novo"; }
  fi
  [ "$(readlink "/proc/$(api_pid)/cwd" 2>/dev/null)" != "$PREV_API_REL/apps/api" ] && need_api=1
  [ "$(web_cwd)" != "$PREV_WEB_REL/web/apps/web" ] && need_web=1
  rm -f -- "$DI/$DROPIN_API" "$WDI/$DROPIN_WEB"; systemctl daemon-reload
  if [ "$need_api" = 1 ]; then
    systemctl reset-failed netvision-api netvision-mcp netvision-mcp-vsi 2>/dev/null
    systemctl restart netvision-api || rc=1
    local u; for u in netvision-mcp netvision-mcp-vsi.socket netvision-mcp-vsi; do case " $ACT0 " in *" $u "*) systemctl start "$u" 2>/dev/null;; esac; done
    wait_http "$API_URL/health" || { rc=1; echo "   FALHA: API sem /health 200"; }
  fi
  if [ "$need_web" = 1 ]; then systemctl reset-failed netvision-web 2>/dev/null; systemctl restart netvision-web || rc=1; wait_http "$WEB_URL/login" || { rc=1; echo "   FALHA: Web sem /login 200"; }; fi
  sleep "${SETTLE:-10}"; PASSN=0; FAILN=0
  verify_api "retorno" "$PREV_EXEC" "$PREV_API_REL" "$PREV_SERVER" "$DROPIN_API_PREV"
  verify_web "retorno" "$PREV_WEB_REL" "$DROPIN_WEB_PREV"
  [ ! -e "$DI/$DROPIN_API" ] && [ ! -e "$WDI/$DROPIN_WEB" ] && pass "retorno: drop-ins desta release removidos" || fail "retorno: drop-in ainda presente"
  verify_preserved "retorno" 1
  echo "RETORNO: PASS=$PASSN FAIL=$FAILN"; [ "$FAILN" = 0 ] && [ "$rc" = 0 ]
}
control_off() { echo "UPDATE \"JuniperDdosMonitorControl\" SET \"monitorEnabled\" = false, \"mediaEnabled\" = false, \"updatedAt\" = now() at time zone 'utc', \"updatedBy\" = 'script-off' WHERE id = 'default' AND (\"monitorEnabled\" OR \"mediaEnabled\");" | db_rw; }
do_off() {
  echo "chave operacional antes (monitor/Telegram): $(control_state)"
  [ "$EXEC" = 1 ] || { step "[plano] monitor e Telegram = desligados no banco, sem restart; vale a partir do proximo ciclo (ate 60 s)"; return 0; }
  control_off || { echo "NAO foi possivel desligar no banco"; return 1; }
  local s; s=$(control_state); echo "chave operacional agora: $s"; [ "$s" = ausente ] || [ "$s" = false/false ]
}
auth_gates() {
  local u
  for u in /api/diagnostics/status /api/vsi-mcp/web/status /api/diagnostics/batch/plan /api/bgp/mitigation/juniper-liberar /api/bgp/mitigation/juniper-liberar/monitor /api/bgp/mitigation/juniper-liberar/events /api/bgp/mitigation/juniper-liberar/traffic; do
    [ "$(http "$API_URL$u")" = 401 ] && pass "$1: $u sem sessao = 401" || fail "$1: $u sem sessao = $(http "$API_URL$u")"
  done
  # P0-3: o mesmo caminho com caractere codificado continua exigindo sessao
  for u in /api/diagnostics/%73tatus /%61pi/diagnostics/status /%61pi/bgp/mitigation/juniper-liberar /api/bgp/mitigation/%6auniper-liberar/monitor; do
    [ "$(http "$API_URL$u")" = 401 ] && pass "$1: P0-3 $u sem sessao = 401" || fail "$1: P0-3 $u sem sessao = $(http "$API_URL$u")"
  done
  local c; c=$(curl -s -m 8 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' "$API_URL/api/bgp/mitigation/juniper-liberar/refresh"); [ "$c" = 401 ] && pass "$1: consulta manual sem sessao = 401" || fail "$1: consulta manual sem sessao = $c"
  c=$(curl -s -m 8 -o /dev/null -w '%{http_code}' -X PUT -H 'content-type: application/json' -d '{"monitorEnabled":true,"confirm":true}' "$API_URL/api/bgp/mitigation/juniper-liberar/control"); [ "$c" = 401 ] && pass "$1: chave operacional sem sessao = 401" || fail "$1: chave operacional sem sessao = $c"
}
quiet_mx() { # <rotulo>: nasce desligado e sem falar com o MX204
  local s; s=$(control_state); { [ "$s" = ausente ] || [ "$s" = false/false ]; } && pass "$1: monitor e Telegram DESLIGADOS ($s)" || fail "$1: chave operacional = '$s'"
  [ "$(new_alarms)" = 0 ] && pass "$1: nenhum alarme do tipo novo (compativel com os processos antigos e com o retorno)" || fail "$1: ha alarme do tipo novo no banco"
  [ "$(mx_connections)" = 0 ] && pass "$1: nenhuma conexao com o MX204" || fail "$1: ha conexao com o MX204"
  [ "$(db_ro "select count(*) from \"JuniperDdosNotification\" where status in ('PENDING','SENDING','FAILED')")" = 0 ] && pass "$1: nenhuma notificacao na fila" || fail "$1: ha notificacao na fila"
}
do_activate() {
  [ -n "$STAGE" ] || die "--stage obrigatorio"
  detect_base; echo "=== FASE 0 — pre-flight somente leitura $(date -u +%FT%TZ) base=$BASE (API ${PREV_API_SHA:0:7}, Web ${PREV_WEB_SHA:0:7}) ==="
  if [ "$BASE" = A ]; then
    if [ "$WITH_MAC" = 1 ]; then pass "base A: a VSI/MAC 2905f19 sera publicada junto (--com-vsi-mac informado)"; else fail "base A: este pacote tambem publica a VSI/MAC 2905f19; confirme com --com-vsi-mac"; fi
  else pass "base B: VSI/MAC 2905f19 ja publicada"; fi
  (cd "$STAGE" && sha256sum -c --quiet SHA256SUMS.txt) && pass "staging confere" || fail "staging divergente"
  local free; free=$(df -B1 --output=avail / | tail -1 | tr -dc 0-9); [ "$free" -ge "$MIN_FREE_BYTES" ] && pass "espaco livre $((free/1048576)) MiB" || fail "espaco abaixo do piso"
  [ -d "$API_REL" ] && verify_tree "$STAGE/$JN_API_MANIFEST" "$API_REL" "(API nova)" && pass "API nova instalada e integra" || fail "API nova ausente ou divergente"
  [ -d "$WEB_REL" ] && verify_tree "$STAGE/$JN_WEB_MANIFEST" "$WEB_REL" "(Web nova)" && pass "Web nova instalada e integra" || fail "Web nova ausente ou divergente"
  [ -d "$API_REL" ] && [ -d "$WEB_REL" ] && { same_deps "$API_REL"; markers "pre-flight" "$API_REL" "$WEB_REL"; }
  [ "$(migration_state)" = aplicada ] && [ "$(juniper_tables)" = 4 ] && pass "migration aplicada" || fail "migration nao aplicada ($(migration_state))"
  config_ok "pre-flight"
  [ "$(migration_state)" = aplicada ] && quiet_mx "pre-flight"
  snapshot
  verify_api "estado atual" "$PREV_EXEC" "$PREV_API_REL" "$PREV_SERVER" "$DROPIN_API_PREV"
  verify_web "estado atual" "$PREV_WEB_REL" "$DROPIN_WEB_PREV"
  [ -f "$WDI/$DROPIN_WEB_USER" ] && pass "drop-in da Web sem root presente (continua valendo)" || fail "drop-in da Web sem root ausente"
  [ ! -e "$DI/$DROPIN_API" ] && [ ! -e "$WDI/$DROPIN_WEB" ] && pass "drop-ins desta release ainda ausentes" || fail "drop-in desta release ja existe"
  [[ "$(ls -1 "$DI" | sort | tail -1)" < "$DROPIN_API" ]] && pass "ordem dos drop-ins (API): o novo fica por ultimo" || fail "ha drop-in da API posterior a $DROPIN_API"
  [[ "$(ls -1 "$WDI" | sort | tail -1)" < "$DROPIN_WEB" ]] && pass "ordem dos drop-ins (Web): o novo fica por ultimo" || fail "ha drop-in da Web posterior a $DROPIN_WEB"
  local s0; s0=$(samples_since $(( $(date +%s) - 600 )))
  [ "${s0:-0}" -ge 1 ] && pass "coleta SNMP ativa antes da troca ($s0 amostras em 10 min)" || fail "coleta SNMP parada antes da troca"
  verify_preserved "pre-flight"; health_notes
  echo "   | perfis com MAC hoje: $MACP0"
  if [ "$FAILN" != 0 ]; then echo "PRE-FLIGHT REPROVADO ($FAILN FAIL): NADA foi escrito."; return 3; fi
  if [ "$EXEC" != 1 ]; then
    step "[plano] A: $DI/$DROPIN_API e $WDI/$DROPIN_WEB; daemon-reload (sem restart)"
    step "[plano] B: RESTART netvision-api (MCPs reiniciam junto; a partida le a F1A por SSH, como em toda partida); C: RESTART netvision-web. Reprovou => retorno automatico. Monitor e Telegram nascem DESLIGADOS."
    return 0
  fi
  install -d -m 0700 "$STATE_DIR"; { local v; for v in $BASE_VARS; do printf '%s=%q\n' "$v" "${!v}"; done; } > "$STATE_DIR/baseline.env"; chmod 600 "$STATE_DIR/baseline.env"; echo "$BASE" > "$STATE_DIR/base"
  to_rollback() { echo "FALHA: $1 -> RETORNO AUTOMATICO"; EXEC=1; do_rollback && echo "NO-GO: retorno CONCLUIDO e verificado." || echo "NO-GO: RETORNO NAO CONFIRMOU: INTERVENCAO MANUAL IMEDIATA."; exit 4; }
  trap 'to_rollback "interrompido por sinal"' INT TERM HUP
  echo "=== FASE A — drop-ins (sem restart) ==="
  printf '[Service]\n# Juniper MX204/DDoS %s (sobre %s). Remover = retorno.\nWorkingDirectory=%s/apps/api\nEnvironmentFile=%s\nExecStart=\nExecStart=%s\n' "$JN_SHORT" "${PREV_API_SHA:0:7}" "$API_REL" "$ENV_FILE" "$NEW_EXEC" > "$DI/$DROPIN_API" || to_rollback "escrita do drop-in da API"
  printf '[Service]\n# Web Juniper MX204/DDoS %s. Remover = retorno.\nWorkingDirectory=%s/web\n' "$JN_SHORT" "$WEB_REL" > "$WDI/$DROPIN_WEB" || to_rollback "escrita do drop-in da Web"
  chmod 644 "$DI/$DROPIN_API" "$WDI/$DROPIN_WEB"; systemctl daemon-reload
  PASSN=0; FAILN=0
  [ "$(exec_argv)" = "$NEW_EXEC" ] && pass "ExecStart efetivo apos o reload" || fail "ExecStart efetivo = '$(exec_argv)'"
  [ "$(systemctl show netvision-web -p WorkingDirectory --value)" = "$WEB_REL/web" ] && pass "WorkingDirectory efetivo da Web" || fail "WorkingDirectory da Web inesperado"
  [ "$(env_core)" = "$ENV0" ] && pass "Environment efetivo identico (fora o arquivo novo)" || fail "Environment mudou"
  [ "$FAILN" = 0 ] || to_rollback "verificacao antes do reinicio"
  local rs t1 t2 t3 pid1
  echo "=== FASE B — restart da API $(date -u +%FT%TZ) ==="
  rs=$(date +%s); systemctl restart netvision-api || to_rollback "restart da API falhou"
  local u; for u in netvision-mcp netvision-mcp-vsi.socket netvision-mcp-vsi; do case " $ACT0 " in *" $u "*) systemctl start "$u" 2>/dev/null;; esac; done
  wait_http "$API_URL/health" || to_rollback "API sem /health 200"
  t1=$(date +%s); pid1=$(api_pid); sleep "${SETTLE:-15}"; PASSN=0; FAILN=0
  verify_api "API nova" "$NEW_EXEC" "$API_REL" "$(manifest_file_sha "$STAGE/$JN_API_MANIFEST" apps/api/dist/server.cjs)" "$DROPIN_API"
  [ "$(journalctl -u netvision-api --since "@$rs" --no-pager -o cat 2>/dev/null | grep -c 'ddos_liberar: configuracao')" = 0 ] && pass "API nova: configuracao do Juniper aceita" || fail "API nova: configuracao do Juniper recusada"
  [ "$(journalctl -u netvision-api --since "@$rs" --no-pager -o cat 2>/dev/null | grep 'Invalid `prisma' | grep -vcE 'catalogo|catálogo')" = 0 ] && pass "API nova: nenhum erro Prisma na partida" || fail "API nova: erro Prisma na partida"
  auth_gates "API nova"; quiet_mx "API nova"; verify_preserved "API nova"
  [ "$FAILN" = 0 ] || to_rollback "gate pos-restart da API reprovado"
  local need got=0 i; need=$(( s0 / 10 )); [ "$need" -ge 1 ] || need=1
  for i in $(seq 1 $(( ${COLLECT_WAIT:-600} / 10 + 1 ))); do got=$(samples_since "$rs"); [ "${got:-0}" -ge "$need" ] && break; sleep 10; done
  [ "${got:-0}" -ge "$need" ] && pass "coleta SNMP retomou ($got amostras; minimo $need)" || to_rollback "coleta SNMP nao retomou ($got de $need)"
  echo "=== FASE C — restart da Web $(date -u +%FT%TZ) ==="
  t2=$(date +%s); systemctl restart netvision-web || to_rollback "restart da Web falhou"
  wait_http "$WEB_URL/login" || to_rollback "Web sem /login 200"
  t3=$(date +%s); sleep "${SETTLE_WEB:-5}"; PASSN=0; FAILN=0
  verify_web "Web nova" "$WEB_REL" "$DROPIN_WEB"
  [ "$(api_pid)" = "$pid1" ] && pass "API nao reiniciou na fase da Web" || fail "API reiniciou na fase da Web"
  quiet_mx "Web nova"; verify_preserved "Web nova"; health_notes
  [ "$FAILN" = 0 ] || to_rollback "gate pos-restart da Web reprovado"
  trap - INT TERM HUP
  echo; echo "ATUALIZACAO CONCLUIDA: API ~$((t1-rs)) s, Web ~$((t3-t2)) s. Monitor e Telegram DESLIGADOS. Perfis NAO alterados ($(mac_profiles))."
}
do_verify() {
  echo "API: $(systemctl is-active netvision-api) $(proc_cmdline "$(api_pid)")"
  echo "Web: $(systemctl is-active netvision-web) uid=$(stat -c %u "/proc/$(web_pid)" 2>/dev/null) $(web_cwd)"
  echo "migration: $(migration_state); chave operacional (monitor/Telegram): $(control_state)"
  echo "drop-ins desta release: api=$([ -e "$DI/$DROPIN_API" ] && echo presente || echo ausente) web=$([ -e "$WDI/$DROPIN_WEB" ] && echo presente || echo ausente)"
  if [ "$(juniper_tables 2>/dev/null)" = 4 ]; then
    echo "clientes: $(db_ro "select coalesce(string_agg(cliente || '=' || situacao || ' (' || to_char(\"lastSeenAt\", 'DD/MM HH24:MI:SS') || ' UTC)', '; ' order by cliente), 'nenhum') from \"JuniperDdosMitigationState\" where present")"
    echo "eventos: $(db_ro "select coalesce(string_agg(kind || '=' || n, ' ' order by kind), 'nenhum') from (select kind, count(*)::text n from \"JuniperDdosMitigationEvent\" group by kind) t")"
    echo "notificacoes: $(db_ro "select coalesce(string_agg(status || '=' || n, ' ' order by status), 'nenhuma') from (select status, count(*)::text n from \"JuniperDdosNotification\" group by status) t")"
  fi
  echo "AUTO: ultima amostra ha $(auto_age) s"
}
case "$CMD" in
  check) do_check;;
  install) do_install;;
  config) do_config;;
  migrate) do_migrate;;
  activate) do_activate;;
  off) do_off;;
  rollback) do_rollback;;
  verify) do_verify;;
  *) die "uso: 91-juniper-ddos-release.sh check|install|config|migrate|activate|off|rollback|verify [--stage <dir>] [--backup <manifesto>] [--com-vsi-mac] [--execute]";;
esac
