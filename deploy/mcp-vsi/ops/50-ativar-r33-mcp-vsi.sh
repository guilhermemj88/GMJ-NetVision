#!/usr/bin/env bash
# ATIVACAO CONTROLADA — API R3.3 + MCP VSI dedicado (porta 3343) na IMPLANTAR.   PLANO por padrao; so age com --execute.
# NAO EXECUTADO em producao sem autorizacao e janela. Roda como root, no servidor, a partir do STAGING conferido (sha256).
#
#   bash 50-ativar-r33-mcp-vsi.sh --stage <dir> --r31-stage <dir> --backup-ref <texto> [--execute]
#
# PRE-REQUISITOS (humanos, ANTES): (1) conta svc-mcp-vsi (OPERATOR) criada e credenciais em /etc/netvision/mcp-vsi pelo
# mcp-vsi-credentials.sh; (2) release API R3.3 e release do MCP dedicado instaladas INATIVAS; (3) backup externo recente
# (referencia obrigatoria em --backup-ref); (4) janela aprovada e operador responsavel presente.
#
# FASES (cada uma so avanca se a anterior validar; nada fora deste script):
#   0  pre-flight read-only (gates 20 + identidade da conta + credenciais + paridade de layout + estado do systemd)
#   A  escrita reversivel SEM restart: perfil do piloto (validade de 7 dias A PARTIR DAQUI), units do dedicado, drop-ins da API
#      (43z VSI_MCP_* e 44z CODIGO: redefine WorkingDirectory E ExecStart) + daemon-reload + VERIFICACAO PRE-RESTART do ExecStart efetivo
#   B  restart da API (reinicia o MCP principal por Requires=) + gate pos-restart que prova que o PROCESSO executa o codigo da R3.3
#   C  socket do dedicado em 127.0.0.1:3343 + sandbox + prova comportamental da conta de servico
# FALHAS: A => desfaz A sem restart; B => rollback nivel 3 (volta a R3.1); C => rollback nivel 2 (dedicado removido; API segue R3.3).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); . "$HERE/ops.env.sh"; . "$HERE/lib-ops.sh"
STAGE=""; R31STAGE=/home/guilherme/netvision-r31-stage; BACKUP_REF=""; EXEC=0
while [ $# -gt 0 ]; do case "$1" in
  --stage) STAGE=$2; shift 2;; --r31-stage) R31STAGE=$2; shift 2;; --backup-ref) BACKUP_REF=$2; shift 2;; --execute) EXEC=1; shift;;
  --sem-prova-conta) [ "${NV_LAB:-0}" = 1 ] || die "--sem-prova-conta so existe no laboratorio (NV_LAB=1)"; NOPROBE=1; shift;;
  *) die "argumento desconhecido: $1";; esac; done
NOPROBE=${NOPROBE:-0}
[ "$(id -u)" = 0 ] || die "exige root"
[ -n "$STAGE" ] || STAGE=$(cd "$HERE/.." && pwd)
MAN33="$STAGE/artifact-manifest-api-r33.json"; MAN31="$STAGE/artifact-manifest-api-r31.json"
REL_API="$API_RELEASES/$NEW_API_SHA"; MCPREL="$MCP_ROOT/releases/$MCP_ID"; DI="$SD/netvision-api.service.d"
GEN="$STAGE/scripts/vsi-mcp-gerar-perfil-piloto.py"; PROBE="$HERE/prova-conta-servico.py"
NEW_EXEC="$NODE_BIN $REL_API/apps/api/dist/server.cjs"; OLD_EXEC="$NODE_BIN $API_RELEASES/$R31_API_SHA/apps/api/dist/server.cjs"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
step() { echo "   -> $*"; }

plan() {
  echo "=================== PLANO DE ALTERACOES (nada sera feito sem --execute) ==================="
  echo "Pre-requisitos conferidos na Fase 0 (qualquer FAIL => nada e escrito):"
  echo "  conta $SVC_USER OPERATOR habilitada; credenciais em $CRED_DIR (0600 root); release API ${NEW_API_SHA:0:12} e dedicado $MCP_ID instaladas inativas; backup-ref informado."
  echo "ARQUIVOS CRIADOS (todos reversiveis pelo 40-rollback):"
  step "$PROFILE_FILE (0600 root) — perfil do piloto $PILOT_HOST_ID (BHE-VTA-6730-MPLS-01), familia $PILOT_FAMILY, validade $PROFILE_DAYS dias A PARTIR DA GERACAO (nesta janela), 10 operacoes read-only, sem VLAN/Eth-Trunk/E-Trunk"
  step "$SD/netvision-mcp-vsi.service e .socket (copias das units da release $MCP_ID; ListenStream=127.0.0.1:$DEDICATED_PORT)"
  step "$MCP_ROOT/current -> releases/$MCP_ID (link usado pelas units: WorkingDirectory/ExecStart em $MCP_ROOT/current)"
  step "$SD/netvision-mcp-vsi.service.d/10-local.conf (NETVISION_MCP_VSI_USERNAME=$SVC_USER; MCP_VSI_ALLOWED_HOST_IDS=$PILOT_HOST_ID)"
  step "$DI/$DROPIN_API_VSI (VSI_MCP_ENABLED, ACCESS_FILE, SERVICE_ACCOUNTS=$SVC_USER, SERVICE_ACCOUNT_IDS=<id lido do banco>, EXECUTOR_ACCOUNTS=$SVC_USER, DENIED_HOST_IDS=$F1A_HOST_ID)"
  step "$DI/$DROPIN_API_CODE (WorkingDirectory=$REL_API/apps/api; ExecStart= (RESET) + ExecStart=$NEW_EXEC)"
  echo "SERVICOS E REINICIOS:"
  step "systemctl daemon-reload (sem efeito em processos)"
  step "RESTART netvision-api (parada pode levar ate 5 min 30 s: TimeoutStopSec) — AUTO CONTINUO INDISPONIVEL nesse intervalo"
  step "netvision-mcp (MCP PRINCIPAL, porta $MAIN_MCP_PORT) REINICIA JUNTO (Requires=); netvision-web e netvision-fast-observer NAO reiniciam"
  step "systemctl enable --now netvision-mcp-vsi.socket (127.0.0.1:$DEDICATED_PORT); o servico do dedicado sobe por ativacao no 1o acesso e roda a autoverificacao de sandbox"
  echo "NAO MUDA: .env, EnvironmentFiles e drop-ins do AUTO, MITIGATION_*/NETVISION_*, banco/migrations, release R3.1/Web R3/MCP principal, credenciais de mitigacao."
  echo "ROLLBACK: nivel 1 (renomeia o perfil; instantaneo, sem restart); nivel 2 (remove o dedicado; sem restart da API); nivel 3 (remove drop-ins da API + restart => R3.1)."
  echo "GATES AUTOMATICOS: falha na Fase A desfaz sem restart; na B => nivel 3; na C => nivel 2."
}
if [ "$EXEC" != 1 ]; then plan; exit 0; fi
[ -n "$BACKUP_REF" ] && [ "${#BACKUP_REF}" -ge 8 ] || die "--backup-ref (referencia do backup externo recente, >= 8 caracteres) e obrigatorio com --execute"

rollback() { # <nivel>
  echo "!!! ROLLBACK AUTOMATICO nivel $1 !!!"; NV_AUTO_BASELINE="$AUTO0" bash "$HERE/40-rollback-mcp-vsi.sh" --level "$1" --execute; local rc=$?
  echo "rollback nivel $1: rc=$rc"; return $rc
}
undo_A() { # desfaz a Fase A (sem restart): nada disto foi carregado por processo algum
  echo "!!! DESFAZENDO a Fase A (sem restart) !!!"
  rm -f "$DI/$DROPIN_API_VSI" "$DI/$DROPIN_API_CODE"
  rm -rf "$SD/netvision-mcp-vsi.service.d"; rm -f "$SD/netvision-mcp-vsi.service" "$SD/netvision-mcp-vsi.socket" "$MCP_ROOT/current"
  [ -e "$PROFILE_FILE" ] && mv "$PROFILE_FILE" "$PROFILE_FILE.abortado-$STAMP"
  systemctl daemon-reload
  [ "$(dropin_state)" = "$DI_STATE0" ] && echo "   drop-ins da API restaurados (estado identico ao inicial)" || echo "   ATENCAO: estado dos drop-ins difere do inicial"
}

# =============================== FASE 0 — PRE-FLIGHT (somente leitura) ===============================
echo "=== FASE 0 — pre-flight $(date -u +%FT%TZ) ==="
GOUT=$(bash "$HERE/20-gates-pre-ativacao-readonly.sh" --credenciais-provisionadas --stage "$R31STAGE" 2>&1); GRC=$?
echo "$GOUT" | grep -E '^   (FAIL|WARN)|RESULTADO|GATES PRE' | sed 's/^/   | /'
[ "$GRC" = 0 ] && pass "gates 20 (portas, systemd, cgroup, kernel, units, ausencia de vestigios, preservacao, AUTO, quietude): GO" || fail "gates 20 reprovaram (rc=$GRC)"
[ -d "$REL_API" ] && verify_tree "$MAN33" "$REL_API" "(R3.3 instalada)" >/dev/null 2>&1 && pass "release API R3.3 ${NEW_API_SHA:0:12} confere com o manifesto" || fail "release API R3.3 ausente ou diverge do manifesto"
diff -q <(cd "$API_RELEASES/$R31_API_SHA/apps/api/prisma/migrations" && find . -type f -exec sha256sum {} + | sort -k2) <(cd "$REL_API/apps/api/prisma/migrations" && find . -type f -exec sha256sum {} + | sort -k2) >/dev/null 2>&1 && pass "migrations da R3.3 identicas as da R3.1 (nenhuma migration)" || fail "migrations divergem"
[ "$(ls -A "$API_RELEASES/$R31_API_SHA" | LC_ALL=C sort | tr '\n' ' ')" = "$(ls -A "$REL_API" | LC_ALL=C sort | tr '\n' ' ')" ] && [ "$(ls -A "$API_RELEASES/$R31_API_SHA/apps/api" | grep -v '^dist$' | LC_ALL=C sort | tr '\n' ' ')" = "$(ls -A "$REL_API/apps/api" | grep -v '^dist$' | LC_ALL=C sort | tr '\n' ' ')" ] && pass "paridade de layout R3.1 x R3.3 (raiz e apps/api, exceto dist): mesmo conjunto de entradas" || fail "layout da R3.3 difere da R3.1 (raiz ou apps/api)"
[ "$(exec_argv)" = "$OLD_EXEC" ] && pass "ExecStart efetivo atual = R3.1 ($OLD_EXEC)" || fail "ExecStart efetivo atual inesperado: '$(exec_argv)'"
[ "$(last_execstart_dropin)" = "$DROPIN_R31_CODE" ] && pass "o ultimo drop-in que define ExecStart e o da R3.1 (sera sobreposto pelo 44z)" || fail "ultimo drop-in com ExecStart = '$(last_execstart_dropin)'"
[ ! -e "$DI/$DROPIN_API_VSI" ] && [ ! -e "$DI/$DROPIN_API_CODE" ] && [ ! -e "$DI/$DROPIN_API_R32" ] && pass "drop-ins novos ainda ausentes" || fail "ja existe drop-in da R3.2/R3.3 ou VSI_MCP"
printf '%s\n' "$DROPIN_R31_CODE" "$DROPIN_R31_VSIENV" "$DROPIN_API_VSI" "$DROPIN_API_CODE" | LC_ALL=C sort -c 2>/dev/null && pass "ordem lexicografica: 41z < 42z < 43z VSI_MCP < 44z codigo R3.3" || fail "ordem lexicografica dos drop-ins incorreta"
[ ! -e "$PROFILE_FILE" ] && pass "perfil do piloto ainda inexistente (sera gerado agora: validade conta a partir desta janela)" || fail "$PROFILE_FILE ja existe"
ROW=$(db_ro "select id||'|'||role::text||'|'||enabled from \"User\" where username='$SVC_USER'")
if [ "$(echo "$ROW" | grep -c .)" = 1 ]; then SVC_ID=$(echo "$ROW" | cut -d'|' -f1); SROLE=$(echo "$ROW" | cut -d'|' -f2); SEN=$(echo "$ROW" | cut -d'|' -f3)
  { [ "$SROLE" = OPERATOR ] && { [ "$SEN" = t ] || [ "$SEN" = true ]; }; } && pass "conta $SVC_USER: papel OPERATOR, habilitada (id persistente lido do banco)" || fail "conta $SVC_USER com papel '$SROLE'/enabled='$SEN' (esperado OPERATOR/t)"
  echo "$SVC_ID" | grep -qE '^[A-Za-z0-9_-]{8,64}$' && pass "id persistente da conta em formato valido" || fail "id da conta invalido"
else SVC_ID=""; fail "conta $SVC_USER inexistente ou duplicada (linhas: $(echo "$ROW" | grep -c .))"; fi
for f in api-password client-token; do
  m=$(stat -c '%a %U' "$CRED_DIR/$f" 2>/dev/null); sz=$(wc -c < "$CRED_DIR/$f" 2>/dev/null | tr -d ' ')
  [ "$m" = "600 root" ] && { [ "${sz:-0}" -ge 24 ] || false; } && pass "credencial $f: 0600 root, tamanho ok (valor nao exibido)" || fail "credencial $f ausente/permissao/tamanho (modo='$m')"
done
[ "$(stat -c '%a %U' "$CRED_DIR/client-token-next" 2>/dev/null)" = "600 root" ] && pass "credencial client-token-next presente (0600 root)" || fail "client-token-next ausente ou com permissao indevida"
[ "$(stat -c '%a' "$CRED_DIR" 2>/dev/null)" = 700 ] && pass "diretorio $CRED_DIR 0700" || fail "diretorio de credenciais com modo '$(stat -c '%a' "$CRED_DIR" 2>/dev/null)'"
[ -f "$GEN" ] && python3 "$GEN" --host "$PILOT_HOST_ID" --family "$PILOT_FAMILY" --days "$PROFILE_DAYS" --dry-run >/dev/null 2>&1 && pass "gerador do perfil: dry-run ok para o piloto" || fail "gerador do perfil ausente ou dry-run falhou"
[ -f "$PROBE" ] && pass "prova comportamental da conta de servico presente" || fail "prova-conta-servico.py ausente"
[ "$PILOT_HOST_ID" != "$F1A_HOST_ID" ] && pass "piloto != F1A" || fail "piloto igual a F1A"
echo "   | backup externo de referencia (informado pelo responsavel): $BACKUP_REF"
[ "$FAILN" = 0 ] || { echo "PRE-FLIGHT REPROVADO ($FAILN FAIL): NADA foi escrito."; exit 2; }
# estado inicial para as provas (antes de escrever qualquer coisa)
AUTO0=$(auto_core_snapshot | sha256sum | cut -c1-64); ENV0=$(env_effective_core_hash); DI_STATE0=$(dropin_state)
PROF_AUTO0=$(db_ro "select id||'|'||\"deviceId\"||'|'||enabled||'|'||\"autoModeExempt\" from \"BgpMitigationProfile\" where mode::text='AUTO' order by id" | sha256sum | cut -c1-16)
PROF_ALL0=$(db_ro "select id||'|'||mode::text||'|'||enabled from \"BgpMitigationProfile\" order by id" | sha256sum | cut -c1-16)
RT0=$(db_ro "select s||'='||n from (select state::text s, count(*) n from \"BgpMitigationRuntime\" group by 1) q order by 1" | tr '\n' ' ')
MIG0=$(db_ro "select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null")
P0=$(procs); API_PID0=$(api_pid); WEB_PID0=$(systemctl show netvision-web -p MainPID --value); OBS_PID0=$(systemctl show netvision-fast-observer -p MainPID --value); MCP_PID0=$(systemctl show netvision-mcp -p MainPID --value)
echo "   | estado inicial: AUTO=${AUTO0:0:16} perfisAUTO=$PROF_AUTO0 perfis=$PROF_ALL0 runtime=[$RT0] migrations=$MIG0 api=$API_PID0 mcp=$MCP_PID0"

# =============================== FASE A — escrita reversivel (sem restart) ===============================
echo "=== FASE A — escrita reversivel $(date -u +%FT%TZ) ==="
if ! python3 "$GEN" --host "$PILOT_HOST_ID" --family "$PILOT_FAMILY" --days "$PROFILE_DAYS" 2>&1 | sed 's/^/   | /'; then undo_A; exit 3; fi
[ -f "$PROFILE_FILE" ] && chmod 600 "$PROFILE_FILE" && chown root:root "$PROFILE_FILE" && step "perfil do piloto gerado (0600 root)" || { undo_A; echo "perfil nao gerado"; exit 3; }
install -m 0644 -o root -g root "$MCPREL/units/netvision-mcp-vsi.service" "$SD/netvision-mcp-vsi.service"
install -m 0644 -o root -g root "$MCPREL/units/netvision-mcp-vsi.socket" "$SD/netvision-mcp-vsi.socket"
ln -sfn "$MCPREL" "$MCP_ROOT/current"
install -d -m 0755 -o root -g root "$SD/netvision-mcp-vsi.service.d"
printf '[Service]\nEnvironment=NETVISION_MCP_VSI_USERNAME=%s\nEnvironment=MCP_VSI_ALLOWED_HOST_IDS=%s\n' "$SVC_USER" "$PILOT_HOST_ID" > "$SD/netvision-mcp-vsi.service.d/10-local.conf"; chmod 644 "$SD/netvision-mcp-vsi.service.d/10-local.conf"
step "units do dedicado e drop-in local instalados em $SD"
printf '[Service]\nEnvironment=VSI_MCP_ENABLED=true\nEnvironment=VSI_MCP_ACCESS_FILE=%s\nEnvironment=VSI_MCP_SERVICE_ACCOUNTS=%s\nEnvironment=VSI_MCP_SERVICE_ACCOUNT_IDS=%s\nEnvironment=VSI_MCP_EXECUTOR_ACCOUNTS=%s\nEnvironment=VSI_MCP_DENIED_HOST_IDS=%s\n' \
  "$PROFILE_FILE" "$SVC_USER" "$SVC_ID" "$SVC_USER" "$F1A_HOST_ID" > "$DI/$DROPIN_API_VSI"; chmod 644 "$DI/$DROPIN_API_VSI"
printf '[Service]\n# R3.3: troca o CODIGO da API. Redefine WorkingDirectory E ExecStart (o drop-in da R3.1 fixa o ExecStart absoluto: sem este reset a API seguiria executando a R3.1).\nWorkingDirectory=%s/apps/api\nExecStart=\nExecStart=%s\n' \
  "$REL_API" "$NEW_EXEC" > "$DI/$DROPIN_API_CODE"; chmod 644 "$DI/$DROPIN_API_CODE"
step "drop-ins da API escritos (43z VSI_MCP_*, 44z codigo R3.3)"
systemctl daemon-reload
echo "--- verificacao PRE-RESTART (o processo da API ainda e a R3.1; aqui se prova o que o systemd EXECUTARA)"
PF=$FAILN
[ "$(exec_argv)" = "$NEW_EXEC" ] && pass "ExecStart EFETIVO apos o reload = $NEW_EXEC" || fail "ExecStart efetivo = '$(exec_argv)' (esperado $NEW_EXEC)"
[ "$(systemctl show netvision-api -p WorkingDirectory --value)" = "$REL_API/apps/api" ] && pass "WorkingDirectory efetivo = $REL_API/apps/api" || fail "WorkingDirectory efetivo = '$(systemctl show netvision-api -p WorkingDirectory --value)'"
[ "$(last_execstart_dropin)" = "$DROPIN_API_CODE" ] && pass "o ULTIMO drop-in que define ExecStart e o da R3.3 (precedencia lexicografica correta)" || fail "ultimo drop-in com ExecStart = '$(last_execstart_dropin)'"
[ "$(env_effective_core_hash)" = "$ENV0" ] && pass "Environment/EnvironmentFiles efetivos identicos aos de antes (exceto VSI_MCP_*): MITIGATION_*/NETVISION_* nao mudam" || fail "Environment efetivo mudou alem das VSI_MCP_*"
systemctl show netvision-api -p Environment | tr ' ' '\n' | grep -q '^VSI_MCP_ENABLED=true' && pass "VSI_MCP_ENABLED=true no Environment efetivo (a ser carregado no restart)" || fail "VSI_MCP_* ausentes do Environment efetivo"
[ "$(api_pid)" = "$API_PID0" ] && [ "$(proc_cmdline "$API_PID0")" = "$OLD_EXEC" ] && pass "a API em execucao continua sendo a R3.1 (nada reiniciado ate aqui)" || fail "a API em execucao mudou antes do restart"
[ "$(readlink "$MCP_ROOT/current")" = "$MCPREL" ] && (cd "$MCP_ROOT/current/" && sha256sum -c --quiet MANIFEST.sha256 >/dev/null 2>&1) && pass "link current -> $MCPREL e conteudo conforme o MANIFEST" || fail "link current ausente/incorreto"
[ "$(systemctl show netvision-mcp-vsi.socket -p LoadState --value)" = loaded ] && [ "$(systemctl show netvision-mcp-vsi.socket -p ActiveState --value)" = inactive ] && pass "socket do dedicado carregado e INATIVO" || fail "socket do dedicado em estado inesperado"
[ "$(port_owners "$DEDICATED_PORT")" = "" ] && pass "3343 ainda livre" || fail "3343 ocupada"
if [ "$FAILN" != "$PF" ]; then echo "VERIFICACAO PRE-RESTART REPROVADA: nada foi reiniciado."; undo_A; exit 3; fi

# =============================== FASE B — restart da API ===============================
echo "=== FASE B — restart da API (AUTO indisponivel durante a parada/subida) $(date -u +%FT%TZ) ==="
T0=$(date -u '+%Y-%m-%d %H:%M:%S')
timeout 420 systemctl restart netvision-api; RRC=$?
for i in $(seq 1 "${HEALTH_WAIT:-240}"); do [ "$(curl -s -m3 -o /dev/null -w "%{http_code}" "$API_HEALTH_URL")" = 200 ] && break; sleep 1; done
for i in $(seq 1 60); do [ "$(systemctl is-active netvision-mcp)" = active ] && [ -n "$(port_owners "$MAIN_MCP_PORT")" ] && break; sleep 1; done
echo "   restart rc=$RRC; API pid $API_PID0 -> $(api_pid); MCP principal pid $MCP_PID0 -> $(systemctl show netvision-mcp -p MainPID --value) (reinicio INDIRETO esperado, Requires=)"
PB=$FAILN
[ "$RRC" = 0 ] && pass "systemctl restart netvision-api: rc 0" || fail "restart rc=$RRC"
api_identity_check "$NEW_API_SHA" "$MAN33" "R3.3"
[ "$(curl -s -m5 -o /dev/null -w '%{http_code}' "$API_HEALTH_URL")" = 200 ] && pass "API /health 200" || fail "API sem health"
PEV=$(proc_environ); for kv in VSI_MCP_ENABLED=true "VSI_MCP_ACCESS_FILE=$PROFILE_FILE" "VSI_MCP_SERVICE_ACCOUNTS=$SVC_USER" "VSI_MCP_SERVICE_ACCOUNT_IDS=$SVC_ID" "VSI_MCP_EXECUTOR_ACCOUNTS=$SVC_USER" "VSI_MCP_DENIED_HOST_IDS=$F1A_HOST_ID"; do
  echo "$PEV" | grep -qxF "$kv" && pass "processo da API tem ${kv%%=*} (valor esperado)" || fail "processo da API sem ${kv%%=*} esperado"; done
[ "$(auto_core_snapshot | sha256sum | cut -c1-64)" = "$AUTO0" ] && pass "AUTO efetivo (MITIGATION_*/NETVISION_* do PROCESSO) IDENTICO ao de antes" || fail "AUTO efetivo mudou"
[ "$(db_ro "select id||'|'||\"deviceId\"||'|'||enabled||'|'||\"autoModeExempt\" from \"BgpMitigationProfile\" where mode::text='AUTO' order by id" | sha256sum | cut -c1-16)" = "$PROF_AUTO0" ] && pass "perfis AUTO inalterados (fp $PROF_AUTO0; $(db_ro "select count(*) from \"BgpMitigationProfile\" where mode::text='AUTO'") perfis)" || fail "perfis AUTO mudaram"
[ "$(db_ro "select id||'|'||mode::text||'|'||enabled from \"BgpMitigationProfile\" order by id" | sha256sum | cut -c1-16)" = "$PROF_ALL0" ] && pass "todos os perfis de mitigacao inalterados" || fail "perfis de mitigacao mudaram"
RT1=$(db_ro "select s||'='||n from (select state::text s, count(*) n from \"BgpMitigationRuntime\" group by 1) q order by 1" | tr '\n' ' '); [ "$RT1" = "$RT0" ] && pass "runtime de mitigacao igual ($RT1)" || fail "runtime de mitigacao mudou ($RT0 -> $RT1)"
[ "$(db_ro "select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null")" = "$MIG0" ] && pass "migrations inalteradas ($MIG0)" || fail "migrations mudaram"
[ "$(systemctl show netvision-web -p MainPID --value)" = "$WEB_PID0" ] && [ "$(systemctl show netvision-fast-observer -p MainPID --value)" = "$OBS_PID0" ] && pass "Web e fast-observer NAO reiniciaram" || fail "Web/observer reiniciaram"
[ "$(systemctl is-active netvision-mcp)" = active ] && [ "$(port_owners "$MAIN_MCP_PORT")" = "$(systemctl show netvision-mcp -p MainPID --value)" ] && pass "MCP principal ativo e dono UNICO da $MAIN_MCP_PORT (novo pid)" || fail "MCP principal nao esta na $MAIN_MCP_PORT"
[ "$(port_owners "$DEDICATED_PORT")" = "" ] && pass "$DEDICATED_PORT ainda livre (dedicado nao iniciado)" || fail "$DEDICATED_PORT ocupada"
JL=$(journalctl -u netvision-api --since "$T0" -o cat --no-pager 2>/dev/null)
echo "$JL" | grep -qiE 'politica de seguranca ausente|POLICY_INCOMPLETE|"level":60' && fail "log da API pos-restart com erro de politica ou nivel fatal" || pass "log da API pos-restart: sem erro de politica nem nivel fatal ($(echo "$JL" | grep -c '"level":50') linha(s) de erro nivel 50)"
if [ "$FAILN" != "$PB" ]; then echo "GATE POS-RESTART REPROVADO."; if rollback 3; then echo "NO-GO: rollback nivel 3 CONCLUIDO e verificado: API restaurada para a R3.1."; else echo "NO-GO + ROLLBACK FALHOU: INTERVENCAO MANUAL URGENTE (API/AUTO podem estar parados). Execute: bash $HERE/40-rollback-mcp-vsi.sh --level 3 --execute"; fi; exit 4; fi

# =============================== FASE C — dedicado ===============================
echo "=== FASE C — socket e servico do dedicado $(date -u +%FT%TZ) ==="
PC=$FAILN
systemctl enable --now netvision-mcp-vsi.socket >/dev/null 2>&1; [ "$(systemctl is-active netvision-mcp-vsi.socket)" = active ] && pass "socket do dedicado ativo" || fail "socket do dedicado nao ativou"
curl -s -m 10 -o /dev/null "http://127.0.0.1:$DEDICATED_PORT/health"   # ativacao por socket: sobe o servico e roda a autoverificacao de sandbox
for i in $(seq 1 40); do [ "$(systemctl is-active netvision-mcp-vsi.service)" = active ] && break; sleep 1; done
[ "$(systemctl is-active netvision-mcp-vsi.service)" = active ] && pass "servico do dedicado ativo (por ativacao do socket)" || fail "servico do dedicado nao subiu: $(journalctl -u netvision-mcp-vsi -n 3 -o cat --no-pager 2>/dev/null | cut -c1-160 | tr '\n' ' ')"
DJ=$(journalctl -u netvision-mcp-vsi --no-pager -o cat 2>/dev/null)
echo "$DJ" | tr -d ' ' | grep -q '"event":"sandbox-check","ok":true' && pass "SANDBOX EFETIVO: autoverificacao de subida ok:true (filtro de rede e limites de cgroup comprovados neste host)" || fail "sandbox nao comprovado pela autoverificacao"
echo "$DJ" | tr -d ' ' | grep -q "\"event\":\"listening\",\"mode\":\"socket-activation\",\"boundAddress\":\"127.0.0.1\",\"boundPort\":$DEDICATED_PORT" && pass "dedicado escutando em 127.0.0.1:$DEDICATED_PORT por socket do systemd" || fail "evento listening ausente/diferente"
DPID=$(systemctl show netvision-mcp-vsi -p MainPID --value); OW=$(port_owners "$DEDICATED_PORT"); okown=1; for x in $OW; do [ "$x" = 1 ] || [ "$x" = "$DPID" ] || okown=0; done
{ [ -n "$OW" ] && [ "$okown" = 1 ]; } && pass "$DEDICATED_PORT: donos somente systemd (pid 1) e dedicado (pid $DPID)" || fail "$DEDICATED_PORT com donos inesperados: '$OW'"
[ "$(port_owners "$MAIN_MCP_PORT")" = "$(systemctl show netvision-mcp -p MainPID --value)" ] && pass "$MAIN_MCP_PORT continua so do MCP principal" || fail "$MAIN_MCP_PORT mudou de dono"
asroot ss -Hltnp 2>/dev/null | grep "pid=$DPID," | awk '{print $4}' | grep -qvx "127.0.0.1:$DEDICATED_PORT" && fail "dedicado escuta em outra porta alem da $DEDICATED_PORT" || pass "dedicado nao escuta em nenhuma outra porta"
if [ "$NOPROBE" = 1 ]; then warn "PROVA DA CONTA DE SERVICO PULADA (somente laboratorio, NV_LAB=1)"
else
  echo "--- prova comportamental (login como $SVC_USER com a credencial do arquivo; nada e impresso)"
  PR=$(python3 "$PROBE" --api "http://127.0.0.1:3333" --user "$SVC_USER" --password-file "$CRED_DIR/api-password" --user-id "$SVC_ID" 2>&1); PRC=$?
  echo "$PR" | sed 's/^/   | /' | cut -c1-200
  [ "$PRC" = 0 ] && pass "prova da conta de servico: identidade, status com capacidade real, bloqueio de rotas e logout" || fail "prova da conta de servico reprovou"
fi
api_identity_check "$NEW_API_SHA" "$MAN33" "R3.3 (final)"
[ "$(auto_core_snapshot | sha256sum | cut -c1-64)" = "$AUTO0" ] && pass "AUTO efetivo identico ao de antes (final)" || fail "AUTO mudou (final)"
if [ "$FAILN" != "$PC" ]; then echo "GATE DO DEDICADO REPROVADO."; if rollback 2; then echo "NO-GO do dedicado: rollback nivel 2 concluido (dedicado removido). A API segue na R3.3 sem dedicado; use o nivel 3 para voltar a R3.1."; else echo "NO-GO + ROLLBACK nivel 2 FALHOU: INTERVENCAO MANUAL"; fi; exit 5; fi

echo; echo "ATIVACAO CONCLUIDA: PASS=$PASSN FAIL=$FAILN WARN=$WARNN — API R3.3 em execucao (processo provado), dedicado em 127.0.0.1:$DEDICATED_PORT, perfil do piloto valido por $PROFILE_DAYS dias."
echo "Pendencias humanas: aprovacao ADMIN por operacao; primeira coleta SOMENTE com autorizacao especifica."
[ "$FAILN" = 0 ]
