#!/bin/bash
# release-selector.sh — selecao, validacao e ativacao de release com prova.
#
# REGRA DE OURO: a release NUNCA e inferida. Nem por mtime, nem por "a mais nova",
# nem por ordem alfabetica. Quem publica diz qual release quer, e o script prova
# que e essa.
#
# Motivacao (incidente de 2026-12-09 na IMPLANTAR): o publicador escolhia
# `ls -1t | primeira diferente da atual`. O `tar` preserva o mtime do diretorio de
# origem, entao a release recem-extraida ficou com data de 02/12 e o script ativou
# uma release de outubro por ~38 segundos.
#
# Este modulo e feito para ser sourced. Todas as chamadas externas passam por
# wrappers (RS_SYSTEMCTL, RS_CURL, RS_SHA256SUM) para poderem ser substituidas
# nos testes.

# ------------------------------------------------------------------ utilidades

rs_die() { printf 'ERRO: %s\n' "$*" >&2; return 1; }
rs_step() { printf '   -> %s\n' "$*"; }

rs_systemctl() { "${RS_SYSTEMCTL:-systemctl}" "$@"; }
rs_sha256sum() { "${RS_SHA256SUM:-sha256sum}" "$@"; }

rs_http_code() {
  "${RS_CURL:-curl}" -s -o /dev/null -w '%{http_code}' -m "${RS_HTTP_TIMEOUT:-5}" "$1"
}

rs_wait_http_ok() {
  local url=$1 tentativas=${2:-${RS_HEALTH_WAIT:-90}} i
  for i in $(seq 1 "$tentativas"); do
    [ "$(rs_http_code "$url")" = 200 ] && return 0
    sleep 1
  done
  return 1
}

# ------------------------------------------------------------------- selecao

# Devolve o caminho da release PEDIDA. Falha se nao foi pedida ou se nao existe.
# Nao aceita inferencia: string vazia e erro, nao "escolha a mais nova".
rs_resolve_release() {
  local base=$1 pedida=$2 dir
  [ -n "${base:-}" ] || { rs_die "base de releases nao informada"; return 1; }
  [ -n "${pedida:-}" ] || {
    rs_die "release nao informada — este publicador nunca escolhe release sozinho"
    return 1
  }
  case "$pedida" in
    */*|.*) rs_die "identificador de release invalido: '$pedida'"; return 1 ;;
  esac
  dir="$base/$pedida"
  [ -d "$dir" ] || { rs_die "release ausente: $dir"; return 1; }
  [ -f "$dir/apps/api/dist/server.cjs" ] || { rs_die "bundle ausente em $dir/apps/api/dist"; return 1; }
  printf '%s' "$dir"
}

# Compara o sha256 do bundle com o esperado. Sem esperado, nao prossegue:
# "conferir depois" nao e conferir.
rs_assert_bundle_sha() {
  local dir=$1 esperado=$2 obtido
  [ -n "${esperado:-}" ] || { rs_die "sha256 esperado do bundle nao informado"; return 1; }
  [ -f "$dir/apps/api/dist/server.cjs" ] || { rs_die "bundle ausente em $dir"; return 1; }
  obtido=$(rs_sha256sum "$dir/apps/api/dist/server.cjs" 2>/dev/null | cut -c1-64)
  [ "$obtido" = "$esperado" ] || {
    rs_die "bundle sha256 divergente: obtido $obtido, esperado $esperado"
    return 1
  }
  printf '%s' "$obtido"
}

# ------------------------------------------------------------------ ativacao

# Nome do drop-in: N z's. O systemd aplica o ultimo em ordem lexical.
rs_dropin_name() {
  printf '%s-alarm-lifecycle.conf' "$(printf 'z%.0s' $(seq 1 "${1:?nivel de z obrigatorio}"))"
}

rs_dropin_body() {
  local dir=$1 anterior=$2
  cat <<EOF
[Service]
# Correcao do ciclo de vida dos alarmes (recuperacao fora do mapa).
# Remover este arquivo = retorno a $anterior.
WorkingDirectory=$dir/apps/api
ExecStart=
ExecStart=/usr/bin/node $dir/apps/api/dist/server.cjs
EOF
}

# Escreve o drop-in. Nao reinicia nada.
rs_write_dropin() {
  local dropin_dir=$1 nome=$2 corpo=$3 destino
  destino="$dropin_dir/$nome"
  mkdir -p "$dropin_dir" || { rs_die "nao consegui criar $dropin_dir"; return 1; }
  printf '%s\n' "$corpo" > "$destino" || { rs_die "nao consegui escrever $destino"; return 1; }
  printf '%s' "$destino"
}

# Prova que o processo REAL e a release pedida. Um drop-in existir nao prova nada.
# `grep -m1` em vez de `| head -1`: sob pipefail, o head fecha o pipe e o grep
# recebe SIGPIPE, o que reprovaria uma ativacao correta.
rs_assert_execstart() {
  local esperado=$1 efetivo padrao
  padrao=$(printf '%s' "$esperado" | sed 's#[/.]#\\&#g')
  efetivo=$(rs_systemctl show netvision-api -p ExecStart --no-pager 2>/dev/null \
            | grep -m1 -oE "$padrao" || true)
  [ "$efetivo" = "$esperado" ] || {
    rs_die "ExecStart efetivo nao confirma a release: esperado '$esperado'"
    return 1
  }
  printf '%s' "$efetivo"
}

# -------------------------------------------------------------- coreografica

# Ativa a release pedida, com prova antes e depois. Em qualquer falha, remove o
# drop-in e reinicia: volta para a release anterior, que e conhecida.
#
#   rs_activate --base DIR --release SHA --bundle-sha SHA256 \
#               --previous SHA --dropin-dir DIR --dropin-level N \
#               --health URL [--execute]
rs_activate() {
  local base="" release="" bundle="" anterior="" dropin_dir="" nivel=61 health="" exec=0
  while [ $# -gt 0 ]; do case "$1" in
    --base) base=$2; shift 2;;
    --release) release=$2; shift 2;;
    --bundle-sha) bundle=$2; shift 2;;
    --previous) anterior=$2; shift 2;;
    --dropin-dir) dropin_dir=$2; shift 2;;
    --dropin-level) nivel=$2; shift 2;;
    --health) health=$2; shift 2;;
    --execute) exec=1; shift;;
    *) rs_die "argumento desconhecido: $1"; return 2;;
  esac; done

  local dir nome corpo destino
  # 1. a release pedida existe?
  dir=$(rs_resolve_release "$base" "$release") || return 1
  rs_step "release pedida: $release"
  # 2. o bundle e o que foi homologado?
  rs_assert_bundle_sha "$dir" "$bundle" >/dev/null || return 1
  rs_step "bundle sha256 confere"
  # 3. a release anterior e conhecida e diferente?
  [ -n "${anterior:-}" ] || { rs_die "release anterior nao informada (rollback ficaria indefinido)"; return 1; }
  [ "$anterior" != "$release" ] || { rs_die "release pedida e igual a anterior"; return 1; }
  [ -d "$base/$anterior" ] || { rs_die "release anterior nao existe: $base/$anterior"; return 1; }
  rs_step "rollback aponta para: $anterior"

  nome=$(rs_dropin_name "$nivel")
  corpo=$(rs_dropin_body "$dir" "$anterior")

  if [ "$exec" -ne 1 ]; then
    printf '\n--- drop-in que seria escrito (%s) ---\n%s\n\n' "$nome" "$corpo"
    echo "PLANO. Use --execute para aplicar."
    return 0
  fi

  destino=$(rs_write_dropin "$dropin_dir" "$nome" "$corpo") || return 1
  rs_step "drop-in escrito: $destino"

  rs_systemctl daemon-reload || { rs_die "daemon-reload falhou"; return 1; }
  rs_systemctl restart netvision-api || true

  if ! rs_wait_http_ok "$health"; then
    rs_die "health nao respondeu 200 — revertendo"
    rm -f "$destino"
    rs_systemctl daemon-reload; rs_systemctl restart netvision-api || true
    rs_wait_http_ok "$health" && echo "revertido para $anterior" >&2
    return 1
  fi
  rs_step "health 200 apos restart"

  if ! rs_assert_execstart "$dir"; then
    rs_die "release efetiva nao confere — revertendo"
    rm -f "$destino"
    rs_systemctl daemon-reload; rs_systemctl restart netvision-api || true
    rs_wait_http_ok "$health" && echo "revertido para $anterior" >&2
    return 1
  fi
  rs_step "ExecStart efetivo confirma $release"
  printf '%s' "$destino"
}

# Remove o drop-in de ativacao: volta para a release anterior registrada nele.
rs_rollback() {
  local dropin=$1 health=$2 exec=${3:-0}
  [ -n "${dropin:-}" ] || { rs_die "caminho do drop-in nao informado"; return 1; }
  if [ ! -f "$dropin" ]; then
    echo "drop-in ausente: a API ja esta na release anterior"
    return 0
  fi
  if [ "$exec" -ne 1 ]; then
    echo "PLANO: rm $dropin; daemon-reload; restart netvision-api"
    return 0
  fi
  rm -f "$dropin" || return 1
  rs_systemctl daemon-reload || return 1
  rs_systemctl restart netvision-api || true
  rs_wait_http_ok "$health" || { rs_die "health nao voltou a 200 apos rollback"; return 1; }
  echo "rollback aplicado; health 200"
}
