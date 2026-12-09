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

# --- Filtragem local do historico -------------------------------------------
# Nesta instalacao a rota /api/alarms/history so aceita `limit` e `resolved`
# (os demais campos sao descartados pelo zod, sem erro). Sem esta adaptacao a
# ferramenta devolveria, por exemplo, 7 alarmes CRITICAL ao pedir severity=WARNING
# e ainda declararia `filters: {severity: WARNING}` na resposta.
BLOCO_API = '''        const rows = asArray(result.body).map(compactAlarm);
        const collection = await readCollection();
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            resolvedOnly,
            filters: filter,
            window: { from: filter.from ?? null, to: filter.to ?? null, appliedOn: "startedAt" },
            returned: rows.length,
            // A API nao devolve contador total no historico: hasMore e "veio a pagina inteira".
            hasMore: rows.length === limit,
            offset,
            alarms: rows,
            collection,
            freshness: freshnessOf(rows, ["startedAt", "endedAt"], now),
        });'''

BLOCO_LOCAL = '''        const rows = asArray(result.body).map(compactAlarm);
        const casa = (pedido, valor) => pedido === undefined || [].concat(pedido).includes(valor);
        const rowsVisiveis = rows.filter((a) => casa(filter.deviceId, a.deviceId) &&
            casa(filter.interfaceId, a.interfaceId) &&
            casa(filter.severity, a.severity) &&
            casa(filter.type, a.type) &&
            (!filter.from || !a.startedAt || a.startedAt >= filter.from) &&
            (!filter.to || !a.startedAt || a.startedAt <= filter.to));
        const collection = await readCollection();
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            resolvedOnly,
            filters: filter,
            filteredOn: "client",
            window: { from: filter.from ?? null, to: filter.to ?? null, appliedOn: "startedAt" },
            returned: rowsVisiveis.length,
            windowExamined: rows.length,
            // O recorte local nao repagina: hasMore fala da janela que o servidor mandou.
            hasMore: rows.length === limit,
            offset,
            alarms: rowsVisiveis,
            collection,
            freshness: freshnessOf(rowsVisiveis, ["startedAt", "endedAt"], now),
        });'''

if BLOCO_API not in texto:
    print("ERRO: bloco de list_alarm_history nao encontrado (padrao mudou?)", file=sys.stderr)
    raise SystemExit(1)
texto = texto.replace(BLOCO_API, BLOCO_LOCAL, 1)

DESCRICAO_API = (
    "and offset for paging. Filters run in the API, so nothing is silently lost "
    "outside a local window. Read-only."
)
DESCRICAO_LOCAL = (
    "and offset for paging. This installation filters deviceId/interfaceId/severity/"
    "type/from/to locally over the returned window (filteredOn=client; windowExamined "
    "tells how many rows were examined before the cut), so a filter narrows the page "
    "but cannot reach beyond it. Read-only."
)
if DESCRICAO_API not in texto:
    print("ERRO: descricao de list_alarm_history nao encontrada (padrao mudou?)", file=sys.stderr)
    raise SystemExit(1)
texto = texto.replace(DESCRICAO_API, DESCRICAO_LOCAL, 1)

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
