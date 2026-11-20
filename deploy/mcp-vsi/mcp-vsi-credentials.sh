#!/usr/bin/env bash
# MCP-VSI-CREDENTIALS — provisionamento, rotacao e revogacao das credenciais do MCP dedicado VSI (B2).
# PREPARADO E TESTADO EM LABORATORIO; NAO EXECUTADO EM PRODUCAO. Uso INTERATIVO por um responsavel (ADMIN do NetVision).
#
#   mcp-vsi-credentials.sh <subcomando> [--execute]
#     provision          cria a conta OPERATOR de servico PELA API OFICIAL (POST /api/users) e grava os arquivos de credencial
#     rotate-password    troca a senha da conta de servico (POST /api/users/:id/password) e regrava api-password
#     rotate-token-begin grava um token novo em client-token-next (os DOIS tokens passam a valer apos reiniciar o dedicado)
#     rotate-token-commit promove client-token-next a client-token e esvazia o slot (o token antigo deixa de valer)
#     revoke             desabilita a conta (sessoes invalidadas na hora), para o dedicado e remove os arquivos de credencial
#   Sem --execute: apenas mostra o PLANO (nenhuma chamada a API, nenhuma escrita).
#
# REGRAS: nenhum segredo em argv, variavel exportada, log ou tela. A senha do ADMIN e lida do terminal (sem eco) ou, para testes,
# de stdin (2 linhas: usuario e senha). Credenciais geradas vao DIRETO para arquivos 0600 (umask 077); so os CAMINHOS sao exibidos.
# Esta ferramenta NAO inicia o dedicado, NAO liga flags e NAO altera a API: so credenciais e a conta.
set -euo pipefail
umask 077

CMD=${1:-}; EXEC=${2:-}
API=${NETVISION_API_URL:-http://127.0.0.1:3333}
CRED_DIR=${MCP_VSI_CRED_DIR:-/etc/netvision/mcp-vsi}
SVC_USER=${MCP_VSI_SERVICE_USER:-svc-mcp-vsi}
SVC_EMAIL=${MCP_VSI_SERVICE_EMAIL:-svc-mcp-vsi@netvision.local}
SVC_NAME=${MCP_VSI_SERVICE_NAME:-MCP dedicado VSI (conta de servico)}
UNITS=${MCP_VSI_UNITS:-"netvision-mcp-vsi.socket netvision-mcp-vsi.service"}

say() { printf '%s\n' "$*" >&2; }
die() { say "ERRO: $*"; exit 1; }
command -v python3 >/dev/null || die "python3 ausente"
case "$API" in http://127.0.0.1:*|http://localhost:*|http://\[::1\]:*) ;; *) die "a API deve ser alcancada somente por loopback";; esac
[[ "$SVC_USER" =~ ^[A-Za-z0-9._@-]{3,64}$ ]] || die "nome de usuario de servico invalido"

usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
[ -n "$CMD" ] || usage
case "$CMD" in provision|rotate-password|rotate-token-begin|rotate-token-commit|revoke) ;; *) usage;; esac

plan() {
  say "PLANO ($CMD) — nada sera feito sem --execute:"
  case "$CMD" in
    provision) say " 1. login ADMIN em $API (credenciais lidas do terminal)"; say " 2. POST /api/users {username=$SVC_USER, role=OPERATOR} com senha ALEATORIA gerada aqui"; say " 3. conferir que a conta e OPERATOR (login + /api/auth/me) e encerrar a sessao de teste"; say " 4. gravar $CRED_DIR/api-password, client-token (se ausente) e client-token-next (vazio) com modo 0600";;
    rotate-password) say " 1. login ADMIN; 2. localizar a conta; 3. POST /api/users/:id/password (nova senha aleatoria); 4. regravar $CRED_DIR/api-password; 5. reiniciar SOMENTE o dedicado";;
    rotate-token-begin) say " 1. gerar token novo em $CRED_DIR/client-token-next (os dois tokens valem apos reiniciar o dedicado); 2. entregar o novo token aos clientes";;
    rotate-token-commit) say " 1. promover client-token-next a client-token; 2. esvaziar client-token-next; 3. reiniciar o dedicado (o token antigo deixa de valer)";;
    revoke) say " 1. login ADMIN; 2. PATCH /api/users/:id {enabled:false} (sessoes invalidadas na hora); 3. parar/desabilitar $UNITS; 4. remover $CRED_DIR/*";;
  esac
}
if [ "$EXEC" != "--execute" ]; then plan; exit 0; fi

rand() { head -c 256 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
pyget() { python3 -c "import sys,json
d=json.load(sys.stdin)
$1"; }

# ---- HTTP via python3 (stdlib): segredos so por stdin/ambiente do processo filho (nunca em argv), sem arquivos temporarios ----
COOKIE=""
PYHTTP='
import os, sys, urllib.request, urllib.error
body = sys.stdin.read()
req = urllib.request.Request(os.environ["A"] + "/" + os.environ["P"], method=os.environ["M"], data=body.encode() if body else None)
req.add_header("Accept", "application/json")
if body: req.add_header("Content-Type", "application/json")
if os.environ.get("C"): req.add_header("Cookie", os.environ["C"])
try:
    r = urllib.request.urlopen(req, timeout=30); status = r.status; text = r.read().decode(); hdrs = r.headers
except urllib.error.HTTPError as e:
    status = e.code; text = e.read().decode(); hdrs = e.headers
except Exception as e:
    sys.stderr.write("http error: " + type(e).__name__ + chr(10)); sys.exit(7)
if os.environ.get("WANT_COOKIE") == "1":
    parts = [p.strip() for p in hdrs.get("Set-Cookie", "").split(";") if p.strip().startswith("netvision_session=")]
    if status == 200 and parts:
        print(parts[0]); sys.exit(0)
    sys.stderr.write("login HTTP " + str(status) + chr(10))
    sys.exit(1)
sys.stdout.write(text + "\n" + str(status))
'
http() { # method path [body]  -> imprime "<corpo>\n<codigo>"
  # caminho sem "/" inicial em variavel de ambiente (evita conversao de caminho POSIX->Windows em ambientes de desenvolvimento)
  printf '%s' "${3-}" | M="$1" P="${2#/}" C="$COOKIE" A="$API" python3 -c "$PYHTTP"
}
code_of() { printf '%s' "$1" | tail -n1; }
body_of() { printf '%s' "$1" | sed '$d'; }
login() { # usuario senha -> define COOKIE (falha se recusado)
  COOKIE=$(python3 -c 'import sys,json; print(json.dumps({"usernameOrEmail":sys.argv[1],"password":sys.stdin.readline().rstrip("\n")}))' "$1" <<<"$2" | WANT_COOKIE=1 M=POST P=api/auth/login C="" A="$API" python3 -c "$PYHTTP") || { COOKIE=""; return 1; }
}
logout() { [ -z "$COOKIE" ] || http POST /api/auth/logout >/dev/null 2>&1 || true; COOKIE=""; }

ADMIN_USER=""; ADMIN_PASS=""
read_admin() {
  if [ -t 0 ]; then
    read -r -p "Usuario ADMIN do NetVision: " ADMIN_USER </dev/tty
    read -r -s -p "Senha do ADMIN (sem eco): " ADMIN_PASS </dev/tty; printf '\n' >&2
  else
    read -r ADMIN_USER; read -r ADMIN_PASS
  fi
  [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASS" ] || die "credenciais do ADMIN nao informadas"
}
admin_login() {
  read_admin
  login "$ADMIN_USER" "$ADMIN_PASS" || { ADMIN_PASS=""; die "login do ADMIN recusado"; }
  ADMIN_PASS=""
  local me; me=$(http GET /api/auth/me); [ "$(code_of "$me")" = 200 ] || die "sessao do ADMIN invalida"
  [ "$(body_of "$me" | pyget 'print(d["user"]["role"])')" = ADMIN ] || { logout; die "o usuario informado nao e ADMIN"; }
}
cleanup() { logout; ADMIN_PASS=""; NEWPASS=""; }
trap cleanup EXIT
NEWPASS=""

user_id() { local r; r=$(http GET /api/users); [ "$(code_of "$r")" = 200 ] || die "falha ao listar usuarios"; body_of "$r" | pyget "
print(next((u['id'] for u in d if u['username'] == '$SVC_USER'), ''))"; }
write_secret() { # arquivo valor  (atomico, 0600, nunca imprime o valor)
  local f=$1 v=$2 tmp; tmp=$(mktemp "$CRED_DIR/.tmp.XXXXXX"); printf '%s' "$v" > "$tmp"; chmod 600 "$tmp"; mv -f "$tmp" "$f"
}
ensure_dir() {
  mkdir -p "$CRED_DIR"
  # Em Linux o diretorio TEM de ficar 0700 (senao aborta); em outros SOs (desenvolvimento) a falha e tolerada.
  if ! chmod 0700 "$CRED_DIR"; then [ "$(uname -s)" != Linux ] || die "nao foi possivel proteger $CRED_DIR (0700)"; fi
}
units() { [ "${NO_SYSTEMCTL:-0}" = 1 ] || systemctl "$@"; }

case "$CMD" in
  provision)
    ensure_dir
    [ ! -s "$CRED_DIR/api-password" ] || die "$CRED_DIR/api-password ja existe: use rotate-password (nao sobrescrevo credencial existente)"
    admin_login
    [ -z "$(user_id)" ] || die "a conta $SVC_USER ja existe"
    NEWPASS=$(rand 40)
    r=$(python3 -c 'import sys,json; print(json.dumps({"username":sys.argv[1],"email":sys.argv[2],"name":sys.argv[3],"password":sys.stdin.readline().rstrip("\n"),"role":"OPERATOR"}))' "$SVC_USER" "$SVC_EMAIL" "$SVC_NAME" <<<"$NEWPASS" | { IFS= read -r b; http POST /api/users "$b"; })
    [ "$(code_of "$r")" = 201 ] || die "criacao da conta recusada (HTTP $(code_of "$r"))"
    [ "$(body_of "$r" | pyget 'print(d["role"])')" = OPERATOR ] || die "a conta criada NAO e OPERATOR (abortado; revise a conta $SVC_USER)"
    # confere, com a senha gerada, que a conta autentica e e OPERATOR (nunca ADMIN) — numa sessao separada
    ADMIN_COOKIE=$COOKIE; COOKIE=""
    login "$SVC_USER" "$NEWPASS" || die "a conta criada nao autenticou"
    ROLE=$(http GET /api/auth/me | sed '$d' | pyget 'print(d["user"]["role"])'); logout
    COOKIE=$ADMIN_COOKIE
    [ "$ROLE" = OPERATOR ] || die "papel inesperado ($ROLE)"
    write_secret "$CRED_DIR/api-password" "$NEWPASS"
    [ -s "$CRED_DIR/client-token" ] || write_secret "$CRED_DIR/client-token" "$(rand 48)"
    [ -e "$CRED_DIR/client-token-next" ] || write_secret "$CRED_DIR/client-token-next" ""
    say "OK: conta $SVC_USER (OPERATOR) criada pela API oficial. Credenciais gravadas (valores NAO exibidos):"
    say "    $CRED_DIR/api-password  $CRED_DIR/client-token  $CRED_DIR/client-token-next (vazio)"
    say "    O dedicado NAO foi iniciado. VSI_MCP_SERVICE_ACCOUNTS/VSI_MCP_EXECUTOR_ACCOUNTS devem listar: $SVC_USER";;
  rotate-password)
    [ -s "$CRED_DIR/api-password" ] || die "$CRED_DIR/api-password nao existe"
    admin_login
    ID=$(user_id); [ -n "$ID" ] || die "conta $SVC_USER nao encontrada"
    NEWPASS=$(rand 40)
    r=$(python3 -c 'import sys,json; print(json.dumps({"password":sys.stdin.readline().rstrip("\n")}))' <<<"$NEWPASS" | { IFS= read -r b; http POST "/api/users/$ID/password" "$b"; })
    [ "$(code_of "$r")" = 200 ] || die "troca de senha recusada (HTTP $(code_of "$r"))"
    ADMIN_COOKIE=$COOKIE; COOKIE=""
    login "$SVC_USER" "$NEWPASS" || die "a nova senha nao autentica (o arquivo NAO foi alterado)"
    logout; COOKIE=$ADMIN_COOKIE
    write_secret "$CRED_DIR/api-password" "$NEWPASS"
    say "OK: senha trocada e regravada em $CRED_DIR/api-password (valor NAO exibido)."
    say "    Reinicie SOMENTE o dedicado: systemctl restart netvision-mcp-vsi.service (a sessao antiga na API expira em ate 7 dias; o dedicado a encerra ao parar)";;
  rotate-token-begin)
    ensure_dir
    [ ! -s "$CRED_DIR/client-token-next" ] || die "client-token-next ja esta preenchido: conclua com rotate-token-commit"
    write_secret "$CRED_DIR/client-token-next" "$(rand 48)"
    say "OK: token de rotacao gravado em $CRED_DIR/client-token-next (valor NAO exibido)."
    say "    Reinicie o dedicado (os DOIS tokens passam a valer), entregue o novo aos clientes e depois rode rotate-token-commit.";;
  rotate-token-commit)
    [ -s "$CRED_DIR/client-token-next" ] || die "nao ha token de rotacao em $CRED_DIR/client-token-next"
    write_secret "$CRED_DIR/client-token" "$(cat "$CRED_DIR/client-token-next")"
    write_secret "$CRED_DIR/client-token-next" ""
    say "OK: token promovido e slot de rotacao esvaziado. Reinicie o dedicado: o token ANTIGO deixa de valer.";;
  revoke)
    admin_login
    ID=$(user_id)
    if [ -n "$ID" ]; then
      r=$(http PATCH "/api/users/$ID" '{"enabled":false}'); [ "$(code_of "$r")" = 200 ] || die "nao foi possivel desabilitar a conta (HTTP $(code_of "$r"))"
      say "conta $SVC_USER desabilitada (sessoes invalidadas na hora)"
    else say "conta $SVC_USER nao encontrada (nada a desabilitar)"; fi
    for u in $UNITS; do units disable --now "$u" >/dev/null 2>&1 || true; done
    rm -f "$CRED_DIR/api-password" "$CRED_DIR/client-token" "$CRED_DIR/client-token-next"
    say "OK: dedicado parado/desabilitado e credenciais removidas de $CRED_DIR.";;
esac
