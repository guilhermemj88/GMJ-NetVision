#!/usr/bin/env bash
# v2 (01/12/2026): ACRESCENTA a cobertura do AUTO/FAST (lease valida, motor decidindo, coleta SNMP, perfis elegiveis avaliados).
#     Todo o comportamento da v1 permanece. Interface DOWN NUNCA e falha do FAST. Codigos novos: LEASE_FAST_AUSENTE,
#     AUTO_SEM_AVALIACAO, AUTO_UP_SEM_COBERTURA, ALERT_ONLY_UP_SEM_COBERTURA, COLETA_SNMP_PARADA, COBERTURA_API_CRITICA,
#     COBERTURA_API_SEM_SINAL. Ver deploy/fast-lease-fix/README.md.
# WATCHDOG INDEPENDENTE DA MITIGACAO AGLINK (somente LEITURA). NAO EXECUTADO em producao. NUNCA executa REMOVE/ACTIVATE nem escreve no banco/Huawei.
# Roda por systemd timer (1 min), FORA da API e FORA do n8n. Detecta e AVISA por canais que NAO dependem do pipeline n8n/Telegram da NetVision:
#   MITIGACAO_ATIVA_PROLONGADA (>= ACTIVE_WARN_MIN aviso, >= ACTIVE_CRIT_MIN critico)  | ATIVA_EM_HOLD (escopo ativo com LIVE_WRITE=false: o botao do Telegram NAO remove)
#   OUTBOX_FALHOU (FAILED) | OUTBOX_PRESO (PENDING velho / muitas tentativas) | CANAL_ALERTAS_FORA (n8n/Telegram inalcancaveis) | QUARENTENA (escopo UNCERTAIN)
#   FISICA_SEM_ESCOPO | FISICA_EM_HOLD (nodes 1/2 ou RT 660 no Huawei sem escopo ativo / com o AUTO em HOLD) | ESCOPO_SEM_FISICA | LEITURA_FISICA_FALHOU
#   API_FORA | WATCHDOG_CEGO (banco ilegivel)
# Canais (config /etc/netvision/auto-watchdog.conf, 600): journal CRIT (sempre) + arquivo + [EXTERNOS] Telegram DIRETO (bot/chat proprios, sem n8n), webhook, e-mail SMTP.
#   sudo bash auto-watchdog.sh install | uninstall | run | status | channels | selftest
set -uo pipefail
SELF=$(readlink -f "$0"); HERE=$(dirname "$SELF")
CONF=${WD_CONF:-/etc/netvision/auto-watchdog.conf}
LIBDIR=${WD_LIBDIR:-/usr/local/lib/netvision}
SD=${WD_STATE_DIR:-/var/lib/netvision-auto}
RUND=${WD_RUN_DIR:-/run/netvision-auto}
UNIT_DIR=${WD_UNIT_DIR:-/etc/systemd/system}
NV_PSQL=${NV_PSQL:-sudo -u postgres psql}
AGLINK=${NV_AGLINK:-cmuoavm4e00bysslhqd0h3q7u}
# ---- padroes (sobrescritos pela conf) ----
ACTIVE_WARN_MIN=15; ACTIVE_CRIT_MIN=60; REPEAT_MIN=30; REPEAT_CRIT_MIN=10
OUTBOX_PENDING_MIN=5; CHANNEL_FAIL_N=3; API_FAIL_N=2
CHECK_URLS="https://automacao.gmjtelecom.com.br/healthz https://api.telegram.org"
PHYSICAL_CHECK=1; PHYSICAL_EVERY_MIN=10; PHYSICAL_FAIL_N=2
PHYSICAL_CMD="bash $HERE/huawei-ro.sh /root/netvision-backups/huawei-ro-watchdog.json"
TG_BOT_TOKEN_FILE=""; TG_CHAT_ID=""; TG_API_BASE="https://api.telegram.org"
WEBHOOK_URL=""; WEBHOOK_BEARER_FILE=""
SMTP_URL=""; SMTP_FROM=""; SMTP_TO=""; SMTP_AUTH_FILE=""
HEALTH_URL="http://127.0.0.1:3333/health"
# --- cobertura do AUTO/FAST (v2) ---
COVERAGE_CHECK=1; COVERAGE_FAIL_N=3          # minutos consecutivos antes de alertar (evita ruido em deploy/reinicio da API)
COVERAGE_FRESH_MIN=10                         # um perfil elegivel e "avaliado" se o runtime foi atualizado nos ultimos N min
COVERAGE_SNMP_MIN=5; COVERAGE_ELIGIBLE_SNMP_MIN=15
COVERAGE_WARN_REPEAT_MIN=360                  # avisos de cobertura parcial (ALERT_ONLY) repetem a cada 6 h
COVERAGE_LOG_UNIT=netvision-api; COVERAGE_LOG_STALE_MIN=3
NV_JOURNALCTL=${NV_JOURNALCTL:-journalctl}
WD_API_ENV_FILE=${WD_API_ENV_FILE:-}
[ -f "$CONF" ] && . "$CONF"
mkdir -p "$SD" "$RUND" 2>/dev/null
now() { date +%s; }
log() { logger -t netvision-auto-watchdog -p "${2:-user.notice}" -- "$1" 2>/dev/null || true; }
# ---------------- canais ----------------
ch_list() { # "tipo nome detalhe"
  echo "LOCAL journal (logger -p user.crit, sempre)"; echo "LOCAL arquivo $SD/alerts.log"
  [ -n "$TG_BOT_TOKEN_FILE" ] && [ -r "$TG_BOT_TOKEN_FILE" ] && [ -n "$TG_CHAT_ID" ] && echo "EXTERNO telegram-direto (bot proprio, sem n8n) chat=$TG_CHAT_ID"
  [ -n "$WEBHOOK_URL" ] && echo "EXTERNO webhook $(printf '%s' "$WEBHOOK_URL" | sed -E 's#(//[^/]+).*#\1/...#')"
  [ -n "$SMTP_URL" ] && [ -n "$SMTP_FROM" ] && [ -n "$SMTP_TO" ] && echo "EXTERNO smtp $(printf '%s' "$SMTP_URL" | sed -E 's#(//[^/:]+).*#\1#') para=$SMTP_TO"
  return 0
}
send_tg() {
  [ -n "$TG_BOT_TOKEN_FILE" ] && [ -r "$TG_BOT_TOKEN_FILE" ] && [ -n "$TG_CHAT_ID" ] || return 2
  local tok code; tok=$(tr -d ' \r\n' < "$TG_BOT_TOKEN_FILE")
  code=$(printf 'url = "%s/bot%s/sendMessage"\n' "$TG_API_BASE" "$tok" | curl -sS -m 15 -o /dev/null -w '%{http_code}' -K - --data-urlencode "chat_id=$TG_CHAT_ID" --data-urlencode "text=$1" 2>/dev/null) ; [ "$code" = 200 ]
}
send_webhook() {
  [ -n "$WEBHOOK_URL" ] || return 2
  local body code; body=$(WD_TEXT="$1" node -e 'process.stdout.write(JSON.stringify({source:"netvision-auto-watchdog",text:process.env.WD_TEXT,ts:new Date().toISOString()}))')
  if [ -n "$WEBHOOK_BEARER_FILE" ] && [ -r "$WEBHOOK_BEARER_FILE" ]; then
    code=$(printf 'url = "%s"\nheader = "Authorization: Bearer %s"\n' "$WEBHOOK_URL" "$(tr -d ' \r\n' < "$WEBHOOK_BEARER_FILE")" | curl -sS -m 15 -o /dev/null -w '%{http_code}' -K - -H 'content-type: application/json' --data "$body" 2>/dev/null)
  else code=$(curl -sS -m 15 -o /dev/null -w '%{http_code}' -H 'content-type: application/json' --data "$body" "$WEBHOOK_URL" 2>/dev/null); fi
  [[ "$code" =~ ^2 ]]
}
send_smtp() {
  [ -n "$SMTP_URL" ] && [ -n "$SMTP_FROM" ] && [ -n "$SMTP_TO" ] || return 2
  local a=(); [ -n "$SMTP_AUTH_FILE" ] && [ -r "$SMTP_AUTH_FILE" ] && a=(--user "$(tr -d '\r\n' < "$SMTP_AUTH_FILE")")
  printf 'From: %s\r\nTo: %s\r\nSubject: [NetVision AUTO] %s\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n%s\r\n' "$SMTP_FROM" "$SMTP_TO" "$(head -1 <<<"$1" | cut -c1-100)" "$1" | curl -sS -m 20 --url "$SMTP_URL" --mail-from "$SMTP_FROM" --mail-rcpt "$SMTP_TO" "${a[@]}" -T - >/dev/null 2>&1
}
# Envia por TODOS os canais; sucesso = ao menos 1 EXTERNO entregou. O journal CRIT e o arquivo sao gravados SEMPRE.
send_all() {
  local text=$1 ext_ok=0 ext_cfg=0 r name
  log "$(head -1 <<<"$text")" user.crit; printf '%s %s\n' "$(date -u +%FT%TZ)" "$(tr '\n' ' ' <<<"$text")" >> "$SD/alerts.log"
  for name in tg webhook smtp; do
    "send_$name" "$text"; r=$?
    [ $r -eq 2 ] && continue; ext_cfg=$((ext_cfg+1))
    if [ $r -eq 0 ]; then ext_ok=$((ext_ok+1)); echo "ok $name" >> "$SD/last-send.log"; else echo "FALHOU $name $(date -u +%FT%TZ)" >> "$SD/last-send.log"; log "canal externo $name FALHOU" user.err; fi
  done
  [ $ext_cfg -gt 0 ] || { log "NENHUM canal externo configurado: alerta so no journal/arquivo" user.err; return 1; }
  [ $ext_ok -gt 0 ] || { log "TODOS os canais externos falharam ao entregar o alerta" user.crit; return 1; }
  return 0
}
# ---------------- avaliacao ----------------
declare -A SEV MSG REPEAT_OVR
raise() { SEV[$1]=$2; MSG[$1]=$3; }
cnt_inc() { local f="$SD/cnt.$1" n; n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo $n > "$f"; echo $n; }
cnt_clr() { rm -f "$SD/cnt.$1"; }
sql() { $NV_PSQL -d netvision -X -A -t -F '|' -c "$1" 2>/dev/null; }
api_env() { if [ -n "$WD_API_ENV_FILE" ]; then grep -E "^$1=" "$WD_API_ENV_FILE" 2>/dev/null | cut -d= -f2- | head -1; return; fi; local p; p=$(systemctl show netvision-api -p MainPID --value 2>/dev/null); [ -n "$p" ] && [ "$p" != 0 ] && tr '\0' '\n' < /proc/$p/environ 2>/dev/null | grep -E "^$1=" | cut -d= -f2-; }
ACTION="Remover: botao do Telegram (se LIVE_WRITE=true) ou 'bash e0-command.sh REMOVE' (janela/modo continuo ativo) ou CLI Huawei: undo route-policy PL-AGLINK_IPv4-IN node 1 e node 2 + commit (nunca 10/1000/RT 140)."
# ---------------- cobertura do AUTO/FAST (v2) ----------------
# Distingue: API ativa | coleta SNMP | lease FAST valida | perfis ELEGIVEIS avaliados | perfis sem avaliacao por interface DOWN
# (esperado, NAO alerta) | perfis UP sem snapshot/telemetria (perda de cobertura). So LEITURA.
check_coverage() {
  [ "$COVERAGE_CHECK" = 1 ] || return 0
  [ "$scopes" = "__ERRO__" ] && return 0      # banco ilegivel: WATCHDOG_CEGO ja foi levantado
  local enforce inst key api_up=1 n
  [ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$HEALTH_URL" 2>/dev/null)" = 200 ] || api_up=0
  enforce=$(api_env MITIGATION_FAST_AUTO_ALL_ENFORCE_ENABLED); inst=$(api_env NETVISION_INSTALLATION_ID)
  # 1) lease FAST: com AUTO-ALL ENFORCE o AUTO so decide com a posse (advisory lock de sessao no PostgreSQL)
  if [ "$api_up" = 1 ] && [ "$enforce" = 1 ]; then
    key="netvision:fast-poller:${inst:-unidentified}"
    n=$(sql "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=1 AND ((classid::bigint<<32)|objid::bigint)=hashtextextended('${key}',0)")
    if [ "${n:-1}" = 0 ]; then
      [ "$(cnt_inc cov_lease)" -ge "$COVERAGE_FAIL_N" ] && raise LEASE_FAST_AUSENTE crit "a API esta no ar mas NENHUMA sessao detem a posse (lease) do FAST: com AUTO-ALL ENFORCE o AUTO NAO avalia nem mitiga. Causa tipica: reinicio do PostgreSQL. Recuperar: reiniciar netvision-api (exige autorizacao); a versao corrigida readquire sozinha."
    else cnt_clr cov_lease; fi
  else cnt_clr cov_lease; fi
  # 2) coleta SNMP: amostras de interface chegando
  n=$(sql "SELECT count(*) FROM \"InterfaceMetricSample\" WHERE \"timestamp\" > (now() at time zone 'utc') - interval '${COVERAGE_SNMP_MIN} minutes'")
  if [ "${n:-1}" = 0 ]; then
    [ "$(cnt_inc cov_snmp)" -ge "$COVERAGE_FAIL_N" ] && raise COLETA_SNMP_PARADA crit "nenhuma amostra SNMP de interface nos ultimos ${COVERAGE_SNMP_MIN} min: sem telemetria o AUTO nao tem o que avaliar."
  else cnt_clr cov_snmp; fi
  # 3) perfis ELEGIVEIS (habilitados, interface UP E com amostra SNMP recente) avaliados recentemente (BgpMitigationRuntime.lastSampleAt).
  #    Interface DOWN ou sem amostra fica FORA do calculo: sem trafego medido nao ha o que avaliar e isso nao e falha do FAST.
  local rows mode elig cov auto_e=0 auto_c=0 alert_e=0 alert_c=0
  rows=$(sql "SELECT p.mode::text||'|'||count(*)||'|'||count(*) FILTER (WHERE r.\"lastSampleAt\" > (now() at time zone 'utc') - interval '${COVERAGE_FRESH_MIN} minutes') FROM \"BgpMitigationProfile\" p JOIN \"Interface\" i ON i.id=p.\"interfaceId\" LEFT JOIN \"BgpMitigationRuntime\" r ON r.\"profileId\"=p.id WHERE p.enabled AND p.mode::text IN ('AUTO','ALERT_ONLY') AND i.\"operStatus\"::text='UP' AND EXISTS (SELECT 1 FROM \"InterfaceMetricSample\" s WHERE s.\"interfaceId\"=p.\"interfaceId\" AND s.\"timestamp\" > (now() at time zone 'utc') - interval '${COVERAGE_ELIGIBLE_SNMP_MIN} minutes') GROUP BY p.mode")
  while IFS='|' read -r mode elig cov; do
    case "$mode" in AUTO) auto_e=$elig; auto_c=$cov;; ALERT_ONLY) alert_e=$elig; alert_c=$cov;; esac
  done <<<"$rows"
  local tot_e=$((auto_e+alert_e)) tot_c=$((auto_c+alert_c))
  if [ "$tot_e" -gt 0 ] && [ "$tot_c" -eq 0 ]; then
    [ "$(cnt_inc cov_none)" -ge "$COVERAGE_FAIL_N" ] && raise AUTO_SEM_AVALIACAO crit "NENHUM dos ${tot_e} perfis elegiveis (interface UP com telemetria SNMP) foi avaliado nos ultimos ${COVERAGE_FRESH_MIN} min: o AUTO esta parado."
  else cnt_clr cov_none; fi
  if [ "$auto_e" -gt "$auto_c" ] && [ "$tot_c" -gt 0 ]; then
    [ "$(cnt_inc cov_auto)" -ge "$COVERAGE_FAIL_N" ] && raise AUTO_UP_SEM_COBERTURA crit "$((auto_e-auto_c)) de ${auto_e} perfis AUTO em interface UP NAO estao sendo avaliados (sem snapshot ou sem telemetria valida): trafego sem protecao automatica."
  else cnt_clr cov_auto; fi
  if [ "$alert_e" -gt "$alert_c" ] && [ "$tot_c" -gt 0 ]; then
    if [ "$(cnt_inc cov_alert)" -ge "$COVERAGE_FAIL_N" ]; then
      raise ALERT_ONLY_UP_SEM_COBERTURA warn "$((alert_e-alert_c)) de ${alert_e} perfis ALERT_ONLY em interface UP nao estao sendo avaliados (sem snapshot/telemetria): sem alerta de ataque para eles."
      REPEAT_OVR[ALERT_ONLY_UP_SEM_COBERTURA]=$COVERAGE_WARN_REPEAT_MIN
    fi
  else cnt_clr cov_alert; fi
  # 4) sinal da propria API: log estruturado `auto: cobertura` (a cada 60 s). Ausencia depois de ter sido visto = monitor da API morto.
  local line seen_flag="$SD/cov.log.seen" parsed
  line=$($NV_JOURNALCTL -u "$COVERAGE_LOG_UNIT" --since "-${COVERAGE_LOG_STALE_MIN} min" --no-pager -o cat 2>/dev/null | grep -F 'auto: cobertura' | grep -vF 'falha ao medir' | tail -1)
  if [ -n "$line" ]; then
    : > "$seen_flag"; cnt_clr cov_nosig
    parsed=$(printf '%s' "$line" | python3 -I -c 'import sys,json
try:
    d=json.loads(sys.stdin.read()).get("coverage") or {}
    print(d.get("state","?")+"|"+",".join(d.get("reasons",[])))
except Exception:
    print("?|")' 2>/dev/null)
    case "$parsed" in
      CRITICAL\|*) [ "$(cnt_inc cov_apicrit)" -ge 2 ] && raise COBERTURA_API_CRITICA crit "a API reporta cobertura CRITICA do AUTO/FAST (motivos: ${parsed#*|}). Ver journal: auto: cobertura.";;
      *) cnt_clr cov_apicrit;;
    esac
  elif [ -e "$seen_flag" ] && [ "$api_up" = 1 ]; then
    [ "$(cnt_inc cov_nosig)" -ge "$COVERAGE_FAIL_N" ] && raise COBERTURA_API_SEM_SINAL crit "a API esta no ar mas parou de registrar 'auto: cobertura' ha mais de ${COVERAGE_LOG_STALE_MIN} min: monitor de cobertura do AUTO morto."
  fi
}
cmd_run() {
  touch "$RUND/watchdog.heartbeat"
  local T; T=$(now)
  # --- banco (lido SEMPRE; se falhar o watchdog esta cego) ---
  local scopes pend out_failed out_stuck
  if ! scopes=$(sql "SELECT status||'|'||COALESCE((payload->>'activatedAt')::bigint,0) FROM \"MitigationAutomationRecord\" WHERE kind='scope' AND status IN ('ACTIVE','MANUAL','ACTIVATING','REMOVING','UNCERTAIN')") ; then
    scopes="__ERRO__"; fi
  if [ "$scopes" = "__ERRO__" ]; then
    [ "$(cnt_inc dbblind)" -ge 2 ] && raise WATCHDOG_CEGO crit "o watchdog nao consegue ler o banco; sem monitoramento da mitigacao."
  else cnt_clr dbblind; fi
  local live auto; live=$(api_env MITIGATION_LIVE_WRITE_ENABLED); auto=$(api_env MITIGATION_AUTO_EXECUTION_ENABLED)
  local active_n=0 oldest_age=-1 line st at
  while IFS='|' read -r st at; do
    [ -n "$st" ] || continue
    case "$st" in
      ACTIVE|MANUAL) active_n=$((active_n+1)); if [ "${at:-0}" -gt 0 ]; then a=$(( (T*1000 - at) / 60000 )); [ "$a" -gt "$oldest_age" ] && oldest_age=$a; fi;;
      UNCERTAIN) raise QUARENTENA crit "escopo UNCERTAIN (resultado fisico incerto); nenhuma escrita automatica sera feita. Conferir o Huawei na CLI. $ACTION";;
      ACTIVATING|REMOVING) : ;;
    esac
  done <<<"$scopes"
  if [ "$active_n" -gt 0 ]; then
    if [ "$oldest_age" -ge "$ACTIVE_CRIT_MIN" ]; then raise MITIGACAO_ATIVA_PROLONGADA crit "mitigacao AGLINK ATIVA ha ${oldest_age} min (>= ${ACTIVE_CRIT_MIN}). Nao expira sozinha (AUTO_REMOVE=0). $ACTION"
    elif [ "$oldest_age" -ge "$ACTIVE_WARN_MIN" ]; then raise MITIGACAO_ATIVA_PROLONGADA warn "mitigacao AGLINK ATIVA ha ${oldest_age} min (>= ${ACTIVE_WARN_MIN}). $ACTION"; fi
    [ "$live" = "true" ] || raise ATIVA_EM_HOLD crit "ha mitigacao ATIVA mas LIVE_WRITE=false (HOLD): o botao RETIRAR do Telegram NAO funciona. $ACTION"
  fi
  # --- outbox ---
  out_failed=$(sql "SELECT count(*) FROM \"MitigationAutomationRecord\" WHERE kind='outbox' AND status='FAILED' AND \"updatedAt\" > now() - interval '24 hours'")
  [ "${out_failed:-0}" -gt 0 ] 2>/dev/null && raise OUTBOX_FALHOU crit "${out_failed} notificacao(oes) do outbox em FAILED nas ultimas 24 h: o alerta do Telegram NAO foi entregue (12 tentativas esgotadas)."
  out_stuck=$(sql "SELECT count(*) FROM \"MitigationAutomationRecord\" WHERE kind='outbox' AND status IN ('PENDING','SENDING') AND (\"createdAt\" < now() - interval '${OUTBOX_PENDING_MIN} minutes' OR COALESCE((payload->>'attempts')::int,0) >= 3)")
  [ "${out_stuck:-0}" -gt 0 ] 2>/dev/null && raise OUTBOX_PRESO warn "${out_stuck} notificacao(oes) pendentes ha mais de ${OUTBOX_PENDING_MIN} min ou com >= 3 tentativas: entrega ao n8n/Telegram em atraso."
  # --- API ---
  if [ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$HEALTH_URL" 2>/dev/null)" != 200 ]; then [ "$(cnt_inc api)" -ge "$API_FAIL_N" ] && raise API_FORA crit "a API NetVision nao responde em $HEALTH_URL."; else cnt_clr api; fi
  # --- alcance do canal de alertas (n8n / Telegram): qualquer resposta HTTP conta como alcancavel ---
  local u k bad=""; for u in $CHECK_URLS; do
    k=$(printf '%s' "$u" | tr -c 'A-Za-z0-9' '_'); code=$(curl -s -o /dev/null -w '%{http_code}' -m 8 "$u" 2>/dev/null)
    if [ "$code" = 000 ] || [ -z "$code" ]; then [ "$(cnt_inc "ch_$k")" -ge "$CHANNEL_FAIL_N" ] && bad="$bad $u"; else cnt_clr "ch_$k"; fi; done
  if [ -n "$bad" ]; then s=warn; [ "$active_n" -gt 0 ] && s=crit; raise CANAL_ALERTAS_FORA "$s" "canal de alertas inalcancavel (${CHANNEL_FAIL_N}+ falhas seguidas):$bad. O Telegram/n8n pode nao entregar alertas nem o botao RETIRAR."; fi
  # --- fisico (periodico, serializado, nunca durante comando em curso) ---
  if [ "$PHYSICAL_CHECK" = 1 ]; then
    local last; last=$(cat "$SD/phys.last" 2>/dev/null || echo 0)
    if [ $(( T - last )) -ge $(( PHYSICAL_EVERY_MIN * 60 )) ]; then
      local busy; busy=$(sql "SELECT count(*) FROM \"MitigationAutomationRecord\" WHERE (kind='command' AND status IN ('PLANNED','STARTED')) OR (kind='scope' AND status IN ('ACTIVATING','REMOVING'))")
      if [ "${busy:-0}" != 0 ]; then :; else
        echo "$T" > "$SD/phys.last"
        local o rc; o=$(flock -n "$SD/phys.lock" timeout 120 bash -c "$PHYSICAL_CMD" 2>&1); rc=$?
        if [ $rc -ne 0 ] || ! grep -q 'nodes:' <<<"$o"; then
          [ "$(cnt_inc physfail)" -ge "$PHYSICAL_FAIL_N" ] && raise LEITURA_FISICA_FALHOU warn "leitura somente-leitura do Huawei falhou ${PHYSICAL_FAIL_N}+ vezes seguidas: nao ha como confirmar o estado fisico."
        else
          cnt_clr physfail
          local present=0; grep -E 'nodes:' <<<"$o" | grep -qE '"(1|2):' && present=1; grep -E '^rota ' <<<"$o" | grep -q '268568:660' && present=1
          echo "$present" > "$SD/phys.present"
        fi
      fi
    fi
    local pp; pp=$(cat "$SD/phys.present" 2>/dev/null || echo)
    if [ "$pp" = 1 ] && [ "$active_n" = 0 ] && [ "$scopes" != "__ERRO__" ]; then
      if [ "$live" != "true" ] || [ "$auto" != "1" ]; then raise FISICA_EM_HOLD crit "mitigacao FISICA (nodes 1/2 ou RT 660) presente no Huawei com o AUTO em HOLD/pausa e SEM escopo ativo. $ACTION"
      else raise FISICA_SEM_ESCOPO crit "mitigacao FISICA presente no Huawei sem escopo ativo no NetVision. $ACTION"; fi
    fi
    [ "$pp" = 0 ] && [ "$active_n" -gt 0 ] && raise ESCOPO_SEM_FISICA warn "escopo ATIVO no NetVision mas o Huawei nao mostra nodes 1/2 nem RT 660 (estado divergente; conferir)."
  fi
  check_coverage
  finalize
}
finalize() {
  local code T; T=$(now); local out="["
  for code in "${!SEV[@]}"; do
    out="$out{\"code\":\"$code\",\"sev\":\"${SEV[$code]}\"},"
    local last lsev iv; last=$(cut -d' ' -f1 "$SD/sent.$code" 2>/dev/null || echo 0); lsev=$(cut -d' ' -f2 "$SD/sent.$code" 2>/dev/null || echo); last=${last:-0}
    iv=$REPEAT_MIN; [ "${SEV[$code]}" = crit ] && iv=$REPEAT_CRIT_MIN; [ -n "${REPEAT_OVR[$code]:-}" ] && iv=${REPEAT_OVR[$code]}
    if [ $(( T - last )) -ge $(( iv * 60 )) ] || [ "$lsev" != "${SEV[$code]}" ]; then   # reenvia no prazo OU quando a severidade muda (escalada)
      local text; text="$([ "${SEV[$code]}" = crit ] && echo '🔴 CRITICO' || echo '🟠 AVISO') NetVision AUTO AGLINK — $code
$(hostname) $(date -u +%FT%TZ)
${MSG[$code]}"
      if send_all "$text"; then echo "$T ${SEV[$code]}" > "$SD/sent.$code"; else log "alerta $code NAO entregue por canal externo; nova tentativa no proximo ciclo" user.err; fi
    fi
    touch "$SD/open.$code"
  done
  out="${out%,}]"; echo "{\"at\":\"$(date -u +%FT%TZ)\",\"active\":$out}" > "$RUND/watchdog.status"
  local f c; for f in "$SD"/open.*; do [ -e "$f" ] || continue; c=${f##*/open.}
    if [ -z "${SEV[$c]:-}" ]; then send_all "🟢 NetVision AUTO AGLINK — $c NORMALIZADO
$(hostname) $(date -u +%FT%TZ)" || true; rm -f "$f" "$SD/sent.$c"; fi; done
}
cmd_install() {
  [ "$(id -u)" = 0 ] || { echo "ERRO: root"; exit 1; }
  mkdir -p "$LIBDIR" "$SD" "$(dirname "$CONF")"
  install -m 755 "$SELF" "$LIBDIR/auto-watchdog.sh"
  for f in huawei-ro.sh huawei-parse.cjs; do [ -f "$HERE/$f" ] && install -m 755 "$HERE/$f" "$LIBDIR/$f"; done
  if [ ! -f "$CONF" ]; then
    cat > "$CONF" <<CFG
# /etc/netvision/auto-watchdog.conf (600). Preencha PELO MENOS UM canal EXTERNO. Nada aqui e impresso nos logs.
# Telegram DIRETO (bot e chat PROPRIOS do watchdog; recomendado: outro bot/grupo que o do n8n): arquivos 600 com o token
#TG_BOT_TOKEN_FILE=/etc/netvision/watchdog-tg.token
#TG_CHAT_ID=
# Webhook (ex.: outro sistema de monitoramento)
#WEBHOOK_URL=
#WEBHOOK_BEARER_FILE=
# SMTP (curl): ex. smtps://smtp.exemplo.com:465 ; SMTP_AUTH_FILE contem usuario:senha
#SMTP_URL=
#SMTP_FROM=
#SMTP_TO=
#SMTP_AUTH_FILE=
#ACTIVE_WARN_MIN=15
#ACTIVE_CRIT_MIN=60
#PHYSICAL_EVERY_MIN=10
CFG
    chmod 600 "$CONF"; fi
  cat > "$UNIT_DIR/nv-auto-watchdog.service" <<UNIT
[Unit]
Description=NetVision AUTO AGLINK - watchdog de mitigacao (somente leitura)
[Service]
Type=oneshot
ExecStart=$LIBDIR/auto-watchdog.sh run
TimeoutStartSec=170
Nice=10
UNIT
  cat > "$UNIT_DIR/nv-auto-watchdog.timer" <<UNIT
[Unit]
Description=NetVision AUTO AGLINK - watchdog (a cada minuto)
[Timer]
OnBootSec=45
OnUnitActiveSec=60
AccuracySec=5
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload; systemctl enable --now nv-auto-watchdog.timer >/dev/null 2>&1
  systemctl is-enabled --quiet nv-auto-watchdog.timer && systemctl is-active --quiet nv-auto-watchdog.timer && echo "WATCHDOG INSTALADO (timer 1 min, persistente a reboot). Canais: $(ch_list | grep -c '^EXTERNO ') externo(s) configurado(s)."
}
cmd_uninstall() {
  [ "$(id -u)" = 0 ] || { echo "ERRO: root"; exit 1; }
  systemctl disable --now nv-auto-watchdog.timer >/dev/null 2>&1; systemctl stop nv-auto-watchdog.service 2>/dev/null
  rm -f "$UNIT_DIR/nv-auto-watchdog.service" "$UNIT_DIR/nv-auto-watchdog.timer" "$LIBDIR/auto-watchdog.sh"; systemctl daemon-reload
  echo "WATCHDOG REMOVIDO (config e estado em $CONF e $SD preservados)."
}
case "${1:-run}" in
  run) exec 8>"$SD/run.lock"; flock -n 8 || { echo "execucao anterior em curso"; exit 0; }; cmd_run;;
  channels) ch_list;;
  selftest) send_all "🧪 TESTE do watchdog NetVision AUTO AGLINK — $(hostname) $(date -u +%FT%TZ). Nenhuma acao necessaria."; r=$?; [ $r = 0 ] && echo "SELFTEST: entregue por canal externo" || echo "SELFTEST: NENHUM canal externo entregou"; exit $r;;
  status) cat "$RUND/watchdog.status" 2>/dev/null || echo "sem status"; echo "heartbeat: $(stat -c %y "$RUND/watchdog.heartbeat" 2>/dev/null || echo nunca)";;
  install) cmd_install;;
  uninstall) cmd_uninstall;;
  *) echo "uso: auto-watchdog.sh install|uninstall|run|status|channels|selftest"; exit 2;;
esac
