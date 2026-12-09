#!/bin/bash
# Gera o manifesto SHA-256 do pacote de alarmes (o que publicar em cada operadora).
#
#   bash deploy/alarm-center-manifest.sh            # imprime
#   bash deploy/alarm-center-manifest.sh > MANIFEST.sha256
#
# Somente leitura. Nao toca em servico, banco nem em /etc.
set -uo pipefail
export LC_ALL=C

RAIZ=$(cd "$(dirname "$0")/.." && pwd)
cd "$RAIZ" || exit 1

ARQUIVOS=(
  # Motor de alarmes: correcao do ciclo de vida
  apps/api/src/application/alarm-engine.ts
  apps/api/src/application/alarm-engine.test.ts
  # Contratos compartilhados
  packages/shared/src/types.ts
  packages/shared/src/alert-center.ts
  packages/shared/src/alarm-label.ts
  packages/shared/src/alarm-suppression.ts
  packages/shared/src/operational-occurrence.ts
  # MCP de engenharia (F9.3)
  tools/mcp-netvision/engineering/engineering-tools.js
  tools/mcp-netvision/engineering/engineering-tools.test.js
  tools/mcp-netvision/gateway/grant-alarm-tools.sh
  tools/mcp-netvision/gateway/grant-alarm-tools.test.sh
  # Publicador (correcao do incidente de selecao por mtime)
  deploy/lib/release-selector.sh
  deploy/lib/tests/test-release-selector.sh
  deploy/lib/tests/test-publish-api.sh
  deploy/lib/tests/mock-systemctl
  deploy/lib/tests/mock-curl
  deploy/publish-api.sh
  # Pacote e documentacao
  deploy/CORRECAO-CICLO-VIDA-ALARMES.lf.diff
  deploy/CORRECAO-2026-12-09-CICLO-VIDA-README.md
  deploy/PUBLICACAO-2026-12-09-CICLO-VIDA.md
  # Pacote SPEEDYWAY (build, instalacao, aceite, adaptacao do MCP)
  deploy/speedyw/adapt-engineering-tools.sh
  deploy/speedyw/adapt-engineering-tools-test.sh
  deploy/speedyw/construir.sh
  deploy/speedyw/instalar.sh
  deploy/speedyw/aceite.sh
  # Publicador do MCP (componente separado da API)
  deploy/speedyw/mcp/publicar-mcp.sh
  # Copia do grant para o pacote autossuficiente em /opt. Fonte canonica:
  # tools/mcp-netvision/gateway/grant-alarm-tools.sh (mesmo sha256).
  deploy/speedyw/mcp/grant-alarm-tools.sh
  deploy/speedyw/mcp/grant-alarm-tools.test.sh
  docs/ALARM-CENTER-PACKAGE.md
  docs/SPEEDYWAY-BUILD-STUDY.md
  docs/SPEEDYWAY-PACOTE-ALARMES.md
  docs/SPEEDYWAY-COMO-PUBLICAR.md
  .gitattributes
  # Auto-referencia: o manifesto cobre o proprio gerador, entao qualquer edicao
  # deste script exige regenerar o manifesto (sha256sum -c acusa se esquecer).
  deploy/alarm-center-manifest.sh
)

faltando=0
for f in "${ARQUIVOS[@]}"; do
  if [ -f "$f" ]; then
    # tr -d '\r': o hash e do conteudo logico (LF), igual em qualquer checkout.
    printf '%s  %s\n' "$(tr -d '\r' < "$f" | sha256sum | cut -d' ' -f1)" "$f"
  else
    printf '%s  %s  (AUSENTE)\n' "-" "$f" >&2
    faltando=$((faltando+1))
  fi
done

[ "$faltando" -eq 0 ] || { echo "ERRO: $faltando arquivo(s) do pacote ausentes" >&2; exit 1; }
