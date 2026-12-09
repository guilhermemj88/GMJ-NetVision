# Correção — Alarmes no MCP de engenharia (IMPLANTAR)

| Item | Valor |
|---|---|
| Identificador | `alarm-mcp-53a7e646bfb9` |
| Data | 2026-12-09 |
| Instalação | IMPLANTAR |
| Base | `e0f19d19b084c8d80715d1db3544ae0b77f173a0` |
| Bundle gerado | `53a7e646bfb911d4daee58a2499604c2afa744a08338d7c05a7a92e2a9f108b0` |
| Tarball | `netvision-single-pilot-api-alarm-mcp-53a7e646bfb9.tar.gz` |
| Tarball sha256 | `3474e41e079deade929f5850d4cff004ab3bed2fb118ce436fa5d3638630f6d6` |
| Patch | `PATCH-ALARMES-IMPLANTAR.diff` (6 arquivos, +443/−47) |
| Estado | **publicado e homologado** |

## O que muda

**API** — só leitura, retrocompatível: `GET /api/alarms/:id` (404 `ALARM_NOT_FOUND`), filtros
`deviceId`/`interfaceId`/`severity[]`/`type[]`/`from`/`to` em `/api/alarms` e `/api/alarms/history`,
`offset`; `/api/alarms/occurrences` registrada sempre.

**MCP** — 3 ferramentas evoluídas + 3 novas (`list_alert_events`, `get_alert_summary`,
`list_alarm_rules`). Envelope com `collection`, `freshness` e `emptyReason`.

**Gateway** — perfil `diagnostico` de 30 → 33 ferramentas.

**Não muda:** migrations (nenhuma), configuração, perfis de mitigação, BGP, FlowSpec, firewall,
Web, MCP dedicado VSI. Todo o restante do tarball (`node_modules`, `prisma/`, `catalog/`,
`package.json`) é cópia do release `e0f19d19`.

## Como o release foi obtido

O fonte de `e0f19d19` não existe em nenhum repositório. Foi reconstruído a partir do **sourcemap
do próprio release** (331 módulos) e provado equivalente:

```
produção            b6ae3d3aedf4628cc49cb3affc36ccf82edeebaea544992680e317bc13c80b90
reconstruído (base) b6ae3d3aedf4628cc49cb3affc36ccf82edeebaea544992680e317bc13c80b90
```

3.013.925 bytes, zero diferença. Só então o patch foi aplicado e o bundle gerado.

## Conteúdo desta pasta

```
PATCH-ALARMES-IMPLANTAR.diff   o patch, para auditoria ou reaplicação
engineering-tools.js           o módulo MCP publicado (sha256 d35044c00611f4d2…)
netvision-single-pilot-api-…   symlink para o tarball completo (92 MB)
release.env.sh · SOURCE_SHA · SHA256SUMS.txt
deploy/                        scripts de publicação, aceite e rollback
  rebuild/                     como o release foi reconstruído
MANIFEST.sha256
```

Cópia do patch também em `/opt/GMJ-NetVision-backups/patches/alarm-mcp-2026-12-09.patch`.

## Publicação (já executada em 2026-12-09 16:54Z)

```bash
bash deploy/30-api.sh check   --stage <staging>
bash deploy/30-api.sh install --stage <staging> --execute
bash deploy/30-api.sh activate --execute
bash deploy/10-mcp.sh --execute
bash deploy/20-gateway.sh --execute
bash deploy/90-verify.sh
```

## Rollback

| Camada | Ação |
|---|---|
| API | `bash deploy/30-api.sh rollback --execute` → volta a `e0f19d19` |
| MCP | `bash deploy/10-mcp.sh --rollback` → volta a `32b038fc…ca195f` |
| Gateway | `bash deploy/20-gateway.sh --rollback` → volta a 30 ferramentas |

Backups da publicação: `/root/alarm-mcp-20261209T165407Z` (30 MB, `sha256sum -c` OK),
`/root/alarm-mcp-mcp-backup/`, `/root/mcp-gateway-backup/20261209-165602/`.

## Homologação

28 alarmes ativos (27 CRITICAL / 1 WARNING; 9 equipamentos, 10 interfaces). Central 24 h: 106
eventos = 28 alarmes + 78 ocorrências. `list_active_alarms` 28 = API 28; `list_alert_events` 106 =
Central 106; filtros `deviceId`/`severity`/`type` aplicados de fato; `get_alarm` por id real
retorna o alarme; ID inexistente devolve `ALARM_NOT_FOUND`; `occurrences` não é capturada por `:id`.

## Achado da homologação (fora do escopo desta correção)

**20 dos 24 alarmes ópticos ativos têm a interface fora de mapa**, e a regra tem
`mapLinkedOnly: true` → o motor pula a interface e **nunca reavalia**, deixando o alarme aberto
mesmo após normalização. Dos 20: **16 estão normalizados** (> −13,6 dBm, falso positivo) e 4
seguem abaixo do limiar. Pré-existente, não é regressão desta publicação. Investigação em curso.
