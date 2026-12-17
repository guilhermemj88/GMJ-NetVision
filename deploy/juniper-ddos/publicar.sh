#!/usr/bin/env bash
# PREPARADO — NAO EXECUTAR sem autorizacao do dono. Publicacao da release Juniper/DDoS a partir do PC (Git Bash, com VPN).
# Cada etapa e um comando separado e so age com --execute (sem ele, mostra o plano):
#   1 conferir                copia o staging (se faltar) e confere tudo. Somente leitura, fora a copia em /home.
#   2 backup                  backup externo novo do PostgreSQL (roteiro usado e restaurado em 29/11). Nada e gravado no servidor.
#   3 instalar   [--execute]  releases AO LADO das atuais, sem restart
#   4 config     [--execute]  copia root da chave dedicada + arquivo de variaveis
#   5 migrar     [--execute]  migration aditiva (exige backup das ultimas 24 h)
#   6 publicar   [--com-vsi-mac] [--execute]   troca API e Web; monitor e Telegram DESLIGADOS; retorno automatico
#   7 verificar               somente leitura
#     desligar   [--execute]  emergencia: monitor e Telegram OFF no banco, sem restart
#     voltar     [--execute]  remove os drop-ins: API e Web anteriores
# Ligar o monitor e o Telegram NAO e feito aqui: e o ADMIN na Web (BGP > Mitigacao DDoS > Monitor automatico), um de cada vez.
set -u
export MSYS_NO_PATHCONV=1
HERE=$(cd "$(dirname "$0")" && pwd)
STAGE=$HERE/staging
SHORT=$(sed -n "s/^JN_SHORT='\(.*\)'/\1/p" "$STAGE/release.env.sh")
REMOTE=/home/guilherme/netvision-release-juniper-$SHORT-stage
R=/c/projetos/artifacts/netvision-auto-all-e7d2450-deploy/fase46/scripts/redact-secrets.sh
BK='C:\projetos\artifacts\implantar-integracao\retencao-snmp\backup-final-26-11'
BK_DIR=${BK_DIR:-/d/backup/netvision}
OPTS=(-i ~/.ssh/id_ed25519_netvision -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15)
[ -f "$R" ] || { echo "filtro de segredos ausente: $R"; exit 1; }
SSH() { ssh -p 2222 "${OPTS[@]}" guilherme@45.163.144.8 "$@" 2>&1 | bash "$R"; return "${PIPESTATUS[0]}"; }
OUT=$HERE/publicacao; T=$(date +%Y%m%d-%H%M%S)
CMD=${1:-}; shift || true
EX=""; MAC=""
for a in "$@"; do case "$a" in --execute) EX=--execute;; --com-vsi-mac) MAC=--com-vsi-mac;; *) echo "argumento desconhecido: $a"; exit 2;; esac; done
UP() { mkdir -p "$OUT"; SSH "sudo -n bash $REMOTE/91-juniper-ddos-release.sh $*" | tee "$OUT/$T-$CMD${EX:+-executado}.out"; return "${PIPESTATUS[0]}"; }
# manifesto do backup mais recente, se tiver menos de 24 h (pasta e subpastas diarias)
recent_backup() { find "$BK_DIR" -maxdepth 2 -name 'netvision-*.manifest.json' -mmin -1440 -printf '%T@ %f\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2; }
case "$CMD" in
  conferir)
    (cd "$STAGE" && sha256sum -c --quiet SHA256SUMS.txt) || { echo "staging local nao confere"; exit 1; }
    if ! SSH "test -e $REMOTE"; then scp -q -P 2222 "${OPTS[@]}" -r "$STAGE" "guilherme@45.163.144.8:$REMOTE" || exit 1; fi
    SSH "cd $REMOTE && sha256sum -c --quiet SHA256SUMS.txt && echo STAGING_REMOTO_OK" || exit 1
    UP check --stage $REMOTE ;;
  backup)
    d=$(date +%Y%m%d)
    echo "Executar no PowerShell (so le o banco; nada e gravado no servidor; ~5 min):"
    echo "  cd $BK"
    echo "  .\backup-postgres-nice-b2.ps1 -Destino 'D:\backup\netvision\diario-$d' -Servidor 45.163.144.8 -Porta 2222 -Usuario guilherme -SshKeyFile \"\$env:USERPROFILE\.ssh\id_ed25519_netvision\""
    echo "  .\cifrar-copiar-verificar.ps1 -D 'D:\backup\netvision\diario-$d' -H 'H:\offsite\netvision\diario-$d' -Key \"\$env:USERPROFILE\nv-cofre\nv-backup.key\""
    b=$(recent_backup); echo "Backup das ultimas 24 h em $BK_DIR: ${b:-NENHUM}" ;;
  instalar) UP install --stage $REMOTE $EX ;;
  config) UP config $EX ;;
  migrar)
    b=$(recent_backup); [ -n "$b" ] || { echo "sem backup das ultimas 24 h em $BK_DIR: faca o backup antes (nada foi feito)"; exit 3; }
    UP migrate --stage $REMOTE --backup "$b" $EX ;;
  publicar)
    UP activate --stage $REMOTE $MAC $EX; rc=$?
    [ "$rc" = 0 ] || { echo "NAO CONCLUIDA (rc $rc): 3 = nada escrito; 4 = retornou sozinho (ler a saida)"; exit "$rc"; } ;;
  verificar) UP verify ;;
  desligar) UP off $EX ;;
  voltar) UP rollback $EX ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
