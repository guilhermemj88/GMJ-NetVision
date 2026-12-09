#!/bin/bash
# Adapta o teste do modulo MCP para a variante SEM JUNIPER_DDOS_MITIGATION.
#
# O teste oficial afirma que o schema ACEITA o tipo, porque a IMPLANTAR o possui.
# Na SPEEDYWAY o enum AlarmType nao tem esse valor, entao o schema deve REJEITAR.
# Adaptar o teste e o que impede a variante de parecer uma regressao.
#
#   bash adapt-engineering-tools-test.sh <origem.test.js> <destino.test.js>
set -euo pipefail
export LC_ALL=C

if [ $# -ne 2 ]; then
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
ORIGEM=$1
DESTINO=$2
[ -f "$ORIGEM" ] || { echo "ERRO: origem inexistente: $ORIGEM" >&2; exit 1; }

python3 - "$ORIGEM" "$DESTINO" <<'PY'
import sys

origem, destino = sys.argv[1], sys.argv[2]
texto = open(origem, encoding="utf-8").read().replace("\r\n", "\n")

trocas = [
    (
        "it('aceita o tipo JUNIPER_DDOS_MITIGATION e os tipos de ocorrencia', async () => {",
        "it('REJEITA o tipo JUNIPER_DDOS_MITIGATION e aceita os tipos de ocorrencia (variante sem DDoS Juniper)', async () => {",
    ),
    (
        "    // Tipo existente no release e0f19d19 e que NAO e metrico.\n"
        "    assert.equal(events.safeParse({ types: ['JUNIPER_DDOS_MITIGATION'] }).success, true);",
        "    // Tipo inexistente nesta instalacao: o enum AlarmType daqui nao o tem.\n"
        "    assert.equal(events.safeParse({ types: ['JUNIPER_DDOS_MITIGATION'] }).success, false);",
    ),
    (
        "    assert.equal(active.safeParse({ type: 'JUNIPER_DDOS_MITIGATION' }).success, true);",
        "    assert.equal(active.safeParse({ type: 'JUNIPER_DDOS_MITIGATION' }).success, false);",
    ),
    (
        "    assert.equal(active.safeParse({ type: ['INTERFACE_CRC', 'JUNIPER_DDOS_MITIGATION'] }).success, true);",
        "    assert.equal(active.safeParse({ type: ['INTERFACE_CRC', 'JUNIPER_DDOS_MITIGATION'] }).success, false);",
    ),
]

for antigo, novo in trocas:
    if antigo not in texto:
        print("ERRO: trecho esperado nao encontrado:\n%s" % antigo[:90], file=sys.stderr)
        raise SystemExit(1)
    texto = texto.replace(antigo, novo)

open(destino, "w", encoding="utf-8", newline="\n").write(texto)
print("teste adaptado: %s (%d bytes)" % (destino, len(texto)))
PY
