#!/usr/bin/env bash
# Instalacao VERSIONADA e INATIVA do pacote de retencao SNMP (nao reinicia a API, nao altera o banco, nao habilita timer).
#   install <pacote.tar.gz> <sha256>   verifica o hash, checa espaco e extrai em <ROOT>/releases/<sha-do-pacote> (recusa se ja existir)
#   link <sha>                         aponta <ROOT>/current para a release (atomico; guarda a anterior em previous)
#   unlink                             volta current para previous (rollback do pacote)
#   units-install                      copia service/timer para o systemd e faz daemon-reload; NAO habilita nem inicia
#   timer-enable | timer-disable       habilita/desabilita o timer horario (so DEPOIS do cutover)
#   units-remove                       rollback do agendamento: desabilita o timer e remove service/timer (mantem releases, configuracao e registros)
#   health                             verificacoes da retencao (somente leitura), incluindo a idade do ultimo sucesso
#   status                             mostra releases, current, previous e estado do timer
# Variaveis (testes): RET_ROOT RET_CONF SYSTEMD_DIR SYSTEMCTL RET_MIN_FREE_MB RET_STATE
set -euo pipefail
ROOT=${RET_ROOT:-/opt/netvision-snmp-retention}
CONF=${RET_CONF:-/etc/netvision-snmp-retention}
SD=${SYSTEMD_DIR:-/etc/systemd/system}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
MIN_FREE_MB=${RET_MIN_FREE_MB:-1024}
STATE=${RET_STATE:-/var/lib/netvision-snmp-retention}
cmd=${1:-status}; shift || true
case "$cmd" in
  install)
    pkg=${1:?pacote.tar.gz}; want=${2:?sha256}
    got=$(sha256sum "$pkg" | cut -d' ' -f1)
    [ "$got" = "$want" ] || { echo "HASH NAO CONFERE ($got)"; exit 1; }
    name=$(tar -xzOf "$pkg" ./SOURCE_SHA 2>/dev/null | tr -d '\r\n' || true); [ -n "$name" ] || { echo "pacote sem SOURCE_SHA"; exit 1; }
    dest="$ROOT/releases/$name"; [ ! -e "$dest" ] || { echo "release $name ja instalada (nada alterado)"; exit 1; }
    mkdir -p "$ROOT/releases"
    free=$(df -Pm "$ROOT/releases" | awk 'NR==2{print $4}')
    need=$(( $(gzip -l "$pkg" | awk 'END{print int($2/1048576)+1}') + MIN_FREE_MB ))
    [ "$free" -ge "$need" ] || { echo "ESPACO INSUFICIENTE: livre=${free}MiB necessario=${need}MiB"; exit 75; }
    tmp="$ROOT/releases/.install-$name.$$"; trap 'rm -rf "$tmp"' EXIT
    mkdir "$tmp"; tar -xzf "$pkg" -C "$tmp"
    [ -f "$tmp/apps/api/dist/snmp-retention-main.cjs" ] || { echo "pacote invalido: CLI ausente"; exit 1; }
    chmod 0755 "$tmp"/deploy/snmp-retention/*.sh   # o systemd executa o wrapper diretamente (sem o bit de execucao: 203/EXEC)
    mv "$tmp" "$dest"; trap - EXIT
    echo "instalada (inativa): $dest" ;;
  link)
    sha=${1:?sha}; [ -d "$ROOT/releases/$sha" ] || { echo "release inexistente"; exit 1; }
    if [ -L "$ROOT/current" ]; then ln -sfn "$(readlink "$ROOT/current")" "$ROOT/previous"; fi
    ln -sfn "$ROOT/releases/$sha" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
    echo "current -> $sha" ;;
  unlink)
    [ -L "$ROOT/previous" ] || { echo "sem previous"; exit 1; }
    ln -sfn "$(readlink "$ROOT/previous")" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
    echo "current -> $(readlink "$ROOT/current")" ;;
  units-install)
    [ -L "$ROOT/current" ] || { echo "faca link antes"; exit 1; }
    d="$ROOT/current/deploy/snmp-retention"
    mkdir -p "$CONF"
    # arquivo de configuracao: criado VAZIO de segredos; o operador copia DATABASE_URL para ele (modo 0600) sem imprimir
    [ -e "$CONF/retention.env" ] || { umask 077; printf '# DATABASE_URL=... (copiar do ambiente da API, sem imprimir)\n# RETENTION_MAINTAIN_ARGS=--allow-drop   # so apos o drop-legacy; vazio = nada e descartado\nRETENTION_MAINTAIN_ARGS=\n' > "$CONF/retention.env"; }
    install -m 0644 "$d/netvision-snmp-retention.service" "$SD/netvision-snmp-retention.service"
    install -m 0644 "$d/netvision-snmp-retention.timer" "$SD/netvision-snmp-retention.timer"
    "$SYSTEMCTL" daemon-reload
    echo "units instaladas (NAO habilitadas)" ;;
  units-remove)
    "$SYSTEMCTL" disable --now netvision-snmp-retention.timer >/dev/null 2>&1 || true
    "$SYSTEMCTL" stop netvision-snmp-retention.service >/dev/null 2>&1 || true
    rm -f "$SD/netvision-snmp-retention.service" "$SD/netvision-snmp-retention.timer"
    "$SYSTEMCTL" daemon-reload
    "$SYSTEMCTL" reset-failed netvision-snmp-retention.service >/dev/null 2>&1 || true
    echo "units removidas (releases, retention.env e registros mantidos)" ;;
  health) exec "$ROOT/current/deploy/snmp-retention/snmp-retention.sh" health --min-free-gb 1 --state-dir "$STATE" "$@" ;;
  timer-enable) "$SYSTEMCTL" enable --now netvision-snmp-retention.timer ;;
  timer-disable) "$SYSTEMCTL" disable --now netvision-snmp-retention.timer ;;
  status)
    echo "releases:"; ls -1 "$ROOT/releases" 2>/dev/null | sed 's/^/  /' || true
    echo "current : $(readlink "$ROOT/current" 2>/dev/null || echo -)"; echo "previous: $(readlink "$ROOT/previous" 2>/dev/null || echo -)"
    "$SYSTEMCTL" is-enabled netvision-snmp-retention.timer 2>/dev/null || echo "timer: nao habilitado" ;;
  *) echo "uso: $0 install|link|unlink|units-install|units-remove|timer-enable|timer-disable|health|status"; exit 2 ;;
esac
