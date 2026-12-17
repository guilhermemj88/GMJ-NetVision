"""Le o arquivo de alertas (um JSON por linha, gravado pelo webhook de laboratorio) e imprime os codigos entregues,
ordenados; `CODIGO:OK` para as mensagens de NORMALIZADO. Tolerante a codificacao (o travessao pode chegar como '?')."""
import json
import re
import sys

out = set()
for line in open(sys.argv[1], encoding='utf-8', errors='replace'):
    line = line.strip()
    if not line:
        continue
    text = json.loads(line).get('text', '')
    m = re.search(r'AGLINK\s+\S+\s+([A-Z_]+)( NORMALIZADO)?\n', text)
    if m:
        out.add(m.group(1) + (':OK' if m.group(2) else ''))
print(' '.join(sorted(out)))
