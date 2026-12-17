#!/usr/bin/env bash
# Teste LOCAL (sem banco, sem rede, sem systemd) da checagem da conta de servico na Fase 0 do 50-ativar-r33-mcp-vsi.sh.
# Extrai o bloco REAL do script (de `ROW=$(db_ro` ate `else SVC_ID=""...fi`), substitui db_ro/pass/fail por stubs e confere,
# para cada resposta possivel do banco, se a checagem aprova ou reprova.
#
#   bash test-50-ativar-conta-check.sh [caminho-do-script]        (padrao: ./50-ativar-r33-mcp-vsi.sh)
#   EXPECT_LEGACY=1 bash test-50-ativar-conta-check.sh <script-original>   (documenta o defeito do original: 'true' reprovado)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=${1:-$HERE/50-ativar-r33-mcp-vsi.sh}
[ -f "$SCRIPT" ] || { echo "script nao encontrado: $SCRIPT" >&2; exit 2; }
BLOCK=$(awk '/^ROW=\$\(db_ro "select id/{f=1} f{print} /^else SVC_ID=""; fail/{if(f) exit}' "$SCRIPT")
[ -n "$BLOCK" ] && printf '%s' "$BLOCK" | grep -q 'SROLE' || { echo "bloco da conta nao localizado em $SCRIPT" >&2; exit 2; }
SVC_USER=svc-mcp-vsi
ID=cmabcdefgh1234567890abcde   # 25 caracteres, formato cuid valido

# um subshell por caso, contando pass/fail
check() { # descricao esperado(APROVA|REPROVA) linhas-do-banco
  local desc=$1 want=$2 row=$3 res
  res=$(
    FAKE_ROW=$row; PASSN=0; FAILN=0
    pass() { PASSN=$((PASSN+1)); }
    fail() { FAILN=$((FAILN+1)); }
    db_ro() { printf '%b' "$FAKE_ROW"; }
    eval "$BLOCK" >/dev/null 2>&1
    # APROVA = a checagem da conta passou (papel/habilitada) E o id foi aceito, sem nenhum fail
    if [ "$FAILN" = 0 ] && [ "$PASSN" = 2 ]; then echo APROVA; else echo REPROVA; fi
  )
  local ok=OK; [ "$res" = "$want" ] || ok=DIVERGE
  printf '  %-8s %-62s esperado=%-7s obtido=%s\n' "$ok" "$desc" "$want" "$res"
  [ "$ok" = OK ] || FAILS=$((FAILS+1))
}
FAILS=0
if [ "${EXPECT_LEGACY:-0}" = 1 ]; then T_TRUE=REPROVA; else T_TRUE=APROVA; fi
echo "script testado: $SCRIPT"
echo "--- positivos"
check "OPERATOR + t"                                 APROVA   "$ID|OPERATOR|t"
check "OPERATOR + true (saida real do psql concatenado)" "$T_TRUE" "$ID|OPERATOR|true"
echo "--- negativos: habilitada falsa ou valor inesperado"
check "OPERATOR + f"                                 REPROVA  "$ID|OPERATOR|f"
check "OPERATOR + false"                             REPROVA  "$ID|OPERATOR|false"
check "OPERATOR + vazio"                             REPROVA  "$ID|OPERATOR|"
check "OPERATOR + TRUE (maiusculas)"                 REPROVA  "$ID|OPERATOR|TRUE"
check "OPERATOR + True"                              REPROVA  "$ID|OPERATOR|True"
check "OPERATOR + T"                                 REPROVA  "$ID|OPERATOR|T"
check "OPERATOR + 1"                                 REPROVA  "$ID|OPERATOR|1"
check "OPERATOR + yes"                               REPROVA  "$ID|OPERATOR|yes"
check "OPERATOR + on"                                REPROVA  "$ID|OPERATOR|on"
check "OPERATOR + tt"                                REPROVA  "$ID|OPERATOR|tt"
check "OPERATOR + trueX"                             REPROVA  "$ID|OPERATOR|trueX"
check "OPERATOR + 'true ' (espaco no fim)"           REPROVA  "$ID|OPERATOR|true "
check "OPERATOR + ' true' (espaco no inicio)"        REPROVA  "$ID|OPERATOR| true"
check "OPERATOR + 'tr'"                              REPROVA  "$ID|OPERATOR|tr"
check "OPERATOR + NULL (concatenacao nula => sem linha)" REPROVA ""
# OBSERVACAO (preexistente, igual no original; inalcancavel com a consulta real, que devolve exatamente 3 colunas):
# o script le so o 3o campo (cut -f3); um 4o campo sobrando e ignorado. O ajuste NAO altera isso.
echo "--- observacao: campo sobrando apos o 3o (comportamento preexistente do cut -f3, nao introduzido pelo ajuste)"
check "OPERATOR + 't|x' (igual ao original)"         APROVA   "$ID|OPERATOR|t|x"
check "OPERATOR + 'true|x' (mesmo cut -f3)"          "$T_TRUE" "$ID|OPERATOR|true|x"
check "OPERATOR + 'f|x'"                             REPROVA  "$ID|OPERATOR|f|x"
echo "--- negativos: papel"
check "ADMIN + true"                                 REPROVA  "$ID|ADMIN|true"
check "ADMIN + t"                                    REPROVA  "$ID|ADMIN|t"
check "VIEWER + true"                                REPROVA  "$ID|VIEWER|true"
check "operator (minusculas) + true"                 REPROVA  "$ID|operator|true"
check "OPERATOR2 + true"                             REPROVA  "$ID|OPERATOR2|true"
check "papel vazio + true"                           REPROVA  "$ID||true"
echo "--- negativos: unicidade da conta"
check "nenhuma conta (saida vazia)"                  REPROVA  ""
check "duas contas (duas linhas, ambas validas)"     REPROVA  "$ID|OPERATOR|true\n${ID}2|OPERATOR|true\n"
check "duas linhas (uma ADMIN)"                      REPROVA  "$ID|OPERATOR|true\nother12345|ADMIN|true\n"
check "linha em branco antes da linha valida (falha fechada)" REPROVA "\n$ID|OPERATOR|true\n"
echo "--- negativos: id persistente"
check "id curto (menos de 8)"                        REPROVA  "abc|OPERATOR|true"
check "id com caractere invalido"                    REPROVA  "cmabcdefgh12345 6789|OPERATOR|true"
check "id vazio"                                     REPROVA  "|OPERATOR|true"
echo
if [ "$FAILS" = 0 ]; then echo "RESULTADO: PASS (todos os casos conforme o esperado)"; else echo "RESULTADO: FAIL ($FAILS caso(s) divergente(s))"; fi
[ "$FAILS" = 0 ]
