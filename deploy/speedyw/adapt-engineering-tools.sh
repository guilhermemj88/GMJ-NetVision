#!/bin/bash
# Gera a variante do modulo MCP para instalacoes que NAO tem JUNIPER_DDOS_MITIGATION.
#
# O modulo oficial declara o tipo na validacao de entrada (zod) porque a IMPLANTAR
# o possui. Na SPEEDYWAY o enum AlarmType do banco nao tem esse valor, e o pacote
# nao deve introduzir recurso de DDoS Juniper que nao faca parte da instalacao.
#
#   bash adapt-engineering-tools.sh <origem.js> <destino.js>
#
# Falha se a origem nao tiver o tipo (nada a adaptar) ou se sobrar referencia.
set -euo pipefail
export LC_ALL=C

if [ $# -ne 2 ]; then
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
ORIGEM=$1
DESTINO=$2

[ -f "$ORIGEM" ] || { echo "ERRO: origem inexistente: $ORIGEM" >&2; exit 1; }

python3 - "$ORIGEM" "$DESTINO" <<'PY'
import sys

origem, destino = sys.argv[1], sys.argv[2]
# Normaliza CRLF: um checkout no Windows nao pode mudar o resultado da adaptacao.
texto = open(origem, encoding="utf-8").read().replace("\r\n", "\n")

if '"JUNIPER_DDOS_MITIGATION"' not in texto:
    print("ERRO: a origem nao declara JUNIPER_DDOS_MITIGATION; nada a adaptar", file=sys.stderr)
    raise SystemExit(1)

antes = texto
texto = texto.replace(', "JUNIPER_DDOS_MITIGATION"]', "]")
texto = texto.replace(
    """     * Tipos de alarme do contrato de producao. `JUNIPER_DDOS_MITIGATION` existe
     * desde o release e0f19d19 (cliente em desvio no MX204) e NAO e metrico:
     * nao depende de AlarmRule e nao entra em metricCoverage.""",
    """     * Tipos de alarme desta instalacao. Sem `JUNIPER_DDOS_MITIGATION`: o enum
     * AlarmType daqui nao tem esse valor. Variante gerada por
     * deploy/speedyw/adapt-engineering-tools.sh — nao editar a mao.""",
)
if texto == antes:
    print("ERRO: nenhuma substituicao aplicada (padrao mudou?)", file=sys.stderr)
    raise SystemExit(1)

open(destino, "w", encoding="utf-8", newline="\n").write(texto)

# O guard conta apenas a forma de CODIGO ("JUNIPER_DDOS_MITIGATION" entre aspas).
# O comentario da variante cita o nome entre backticks de proposito, para explicar
# por que o tipo nao esta la.
sobra = open(destino, encoding="utf-8").read().count('"JUNIPER_DDOS_MITIGATION"')
if sobra:
    print("ERRO: ainda restam %d declaracao(oes) de JUNIPER_DDOS_MITIGATION" % sobra, file=sys.stderr)
    raise SystemExit(1)

print("variante gerada: %s (%d bytes)" % (destino, len(texto)))
PY
