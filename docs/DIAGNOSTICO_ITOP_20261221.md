# Diagnostico ITOP — Fase B do plano IMPLANTAR → ITOP (somente leitura)

**Data:** 2026-12-21 (19:00–19:08 UTC)
**Escopo:** diagnostico somente leitura da instalacao ITOP. Nenhum servico reiniciado, nenhum arquivo alterado, nenhuma migration aplicada, nenhum equipamento tocado, nenhum segredo lido/exibido. Nada foi publicado na ITOP.
**Acesso usado:** SSH administrativo de leitura com o usuario `netvision` (chave dedicada da instalacao) e gateway MCP da ITOP (`10.253.104.2:3345`, v3) atraves do cliente Hermes ja autorizado (credencial usada em processo, nunca impressa). O usuario `netvision` **nao tem sudo sem senha**; `gateway.json` da ITOP e `root:netvision-mcp-gw 0640` e nao foi legivel — nenhuma tentativa de escalar privilegio foi feita.

## 1. Resumo executivo

- A ITOP esta em uma versao **anterior** a linha consolidada: repositorio `/opt/GMJ-NetVision` no branch `feature/vsi-ldp-discovery`, commit **`00d993e`** (18/11/2026). A API nao possui o endpoint SSH read-only nem `ssh_read_host`; o MCP principal tem **63 ferramentas** (sem `ssh_read_host`, sem `get_pppoe_online`) e o gateway v3 expoe **33 ferramentas** no perfil `diagnostico` — as mesmas 33 que o Hermes ve (confirmado em `tools/list` real).
- O `initialize` do MCP informa `serverInfo.version = "0.7.0"` em **todas** as instalacoes (constante fixa em `tools/mcp-netvision/src/server.ts`), portanto **nao identifica a release**. A versao real e dada por: repositorio/commit + hash do bundle da API + diretorio/hash da release do MCP + `BUILD_ID` da Web.
- A conta usada pelo MCP da ITOP e `aion-svc`, papel **VIEWER**. A API ITOP bloqueia qualquer metodo nao-GET para VIEWER (403 global). `ssh_read_host` exige ADMIN/OPERATOR, entao a publicacao exige conta de servico **OPERATOR** dedicada (sem remover/rebaixar `admin`).
- Ha **divergencia de historico de migrations** entre ITOP e o consolidado: 36 migrations compartilhadas sao byte a byte identicas, mas a ITOP tem **2 migrations proprias** (`20261022000000_bgp_peer_local_as`, `20261118000000_bgp_transit_discovery_source`) e o consolidado tem **21 migrations ausentes na ITOP** (uma delas, `20261117000000_bgp_peer_local_as`, adiciona a mesma coluna `BgpPeer.localAs` que a ITOP ja tem pela migration propria). O enum `DiscoverySource` da ITOP tem o valor `BGP_TRANSIT` (feature especifica da ITOP) que **nao existe** no schema consolidado. Publicar o consolidado sem reconciliar isso quebraria a publicacao ou perderia funcionalidade especifica da ITOP.
- A ITOP nao tem as tabelas/features mais novas: `SnmpCollection*` (coleta seletiva), `VirtualInterface` (interfaces virtuais), `ChartDashboard` (GRAFICOS), `SnmpHostLease`; nao tem `/ready` na API; nao tem rotas `/api/vsi-mcp/*` na API (embora o MCP tenha as 8 tools VSI, bloqueadas no gateway).
- Recursos e espaco sao folgados (76 GB livres de 97 GB; 5,2 GB de RAM livre; load 0,01); 8 equipamentos, 7 com SSH CONNECTED (CCR1072 com SSH DESLIGADO — nao habilitar), 0 sem `vendor`/`model`.
- Nenhuma mudanca foi feita. O plano especifico de publicacao esta em [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) e depende de aprovacao (Gate 3).

## 2. Versoes e estado real

| Componente | Evidencia (leitura) |
| --- | --- |
| SO / runtime | Ubuntu 26.04.1 LTS, kernel 7.0.0-43-generic, uptime 33 dias; Node **v22.22.1**, npm 10.9.9, Python 3.14.4; PostgreSQL **18.7**; 7,4 GB RAM (5,2 GB livres); disco 97 GB com **76 GB livres (18 % usado)**; load 0,01 |
| Repositorio | `/opt/GMJ-NetVision`, branch `feature/vsi-ldp-discovery`, HEAD **`00d993e`** (`2026-11-18`), `git status` com 2 arquivos nao rastreados `.env.bak-mcp-20261211-173303/195846`; `node_modules` no root |
| API | `apps/api/dist/server.cjs` 1.862.522 B, SHA-256 `e565a6c0413648897cc20fe2e1fed323d8efc586672ab9cecce0196b5a2fef6b` (build 11/12 19:57 UTC); servico `netvision-api` ativo desde 12/12 06:07 UTC, `NRestarts=0`; `/health` = 200 `ok`; **`/ready` = 404** (rota nao existe nesta versao) |
| Web | `apps/web/.next/BUILD_ID` = `1orBDsJAzRZLfRcPAytXB` (18/11 16:46 UTC); `netvision-web` ativo; `:3000` = 200 e nginx `:80` = 200 |
| MCP | release `/opt/netvision-mcp/releases/mcp-busca-global-fae57483d20e` (`dist/server.js` 30.461 B, SHA-256 `6e0427846c47fbaefa0cc25a85d0ae40d5248429a3f0ffb18c6251cdfea9d61e`); `netvision-mcp` ativo desde 12/12 06:07 UTC, `NRestarts=0`; 127.0.0.1:3335 fechado por `netvision-mcp-loopback-fw` (so o gateway alcanca) |
| Gateway | `/opt/netvision-mcp-readonly/mcp_gateway.py` **v3** (29.833 B, SHA-256 `29789309ea89dc6ef68ebdfd8ba0c4f34e4c9d33e4a81baed9cb3e30d27fd9d4`); `netvision-mcp-readonly` ativo; `netvision-hermes-proxy.socket` publica `10.253.104.2:3345`; `/healthz` = `{"status":"ok","mode":"gateway","version":"3"}` |
| `gateway.json` | `/etc/netvision/mcp-gateway/gateway.json` (`root:netvision-mcp-gw 0640`) — **nao legivel** pelo usuario `netvision`; clientes/perfis observados pelo comportamento: perfil `diagnostico` com 33 tools, cliente Hermes autenticado |
| Banco | `netvision_itop`, **5.684 MB**, PostgreSQL 18.7, 60 tabelas, 38 migrations aplicadas (ultima `20261118150000_mpls_ssh_ldp_discovery`); `DeviceMetricSample` = 257.597 linhas, ultima amostra 19:01:29 UTC |
| Users | `admin` ADMIN ativo, `operador` OPERATOR ativo, **`aion-svc` VIEWER ativo** (conta do MCP: `NETVISION_MCP_USERNAME=aion-svc`) |
| `.env` | `0600 netvision`; chaves presentes: `API_INTERNAL_URL`, `CREDENTIAL_ENCRYPTION_KEY`, `DATABASE_URL`, `DEFAULT_ADMIN_*`, `DEMO_ADMIN_PASSWORD`, `DEMO_MODE=false`, `NETVISION_MCP_PASSWORD/USERNAME`, `NEXT_PUBLIC_API_URL`, `OPTICAL_POLL_INTERVAL_SECONDS=300`, `PORT=3333`, `SESSION_TTL_DAYS=7`, `SNMP_POLLING_ENABLED=true`, `SNMP_POLL_INTERVAL_SECONDS=60`, `ZABBIX_AUTH_MODE=AUTH_FIELD`, `ZABBIX_TOKEN`, `ZABBIX_URL`; **ausentes** flags de coleta seletiva/paralela, VSI MCP e gateway |
| Servicos | ativos: `netvision-api`, `netvision-web`, `netvision-mcp`, `netvision-mcp-readonly`, `netvision-hermes-proxy.socket`, `netvision-mcp-loopback-fw`; **nao existem** nesta instalacao: `netvision-mcp-vsi`, `netvision-fast-observer`, retencao SNMP, coleta seletiva |
| Backups visiveis | apenas `/opt/gmj-backups/topology-20261118T140821Z/` (`api-dist` + `web-next`, 18/11). Nao ha backup visivel das mudancas de MCP/gateway de 11/12 — a publicacao exigira backup proprio e independente |

### 2.1 Versao informada pelo `initialize` x versao real

`netvision-itop` respondeu `initialize` com `serverInfo: {"name":"gmj-netvision-itop","version":"0.7.0"}`. O valor `0.7.0` e uma constante no codigo do MCP (`new McpServer({ name, version: "0.7.0" })`) e nao muda entre releases — a mesma resposta aparece na IMPLANTAR (API/MCP consolidados `aeb6dd9f`) e nas demais operadoras. Portanto:

- **Nao usar `serverInfo.version` como versao publicada.** Usar: diretorio da release + hash de `dist/server.js` + `SOURCE_SHA` quando existir + commit do repo da API + `BUILD_ID` da Web.
- Na ITOP: MCP = release `mcp-busca-global-fae57483d20e` (sem `SOURCE_SHA`), gateway v3, API/Web do commit `00d993e`.

## 3. Endpoint SSH READ-ONLY na API e `ssh_read_host` no MCP/gateway

| Verificacao | Resultado |
| --- | --- |
| Fonte da API (00d993e) tem `ssh-readonly-routes.ts`/`ssh-readonly-policy.ts`/`ssh-readonly-service.ts`? | **Nao** — busca por `ssh/read`, `ssh-readonly`, `SSH_READ`, `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` nao encontra nada no fonte nem em `dist/server.cjs` |
| Rota `POST /api/hosts/:hostId/ssh/read` | **Ausente**. O controle com `aion-svc` (VIEWER) retorna **403** `"Perfil VIEWER nao pode executar operacoes de escrita"` para **qualquer** POST (inclusive `/api/definitely-not-a-route`, `/poll`, `PATCH /api/hosts/x`); GET inexistente = 404. O 403 e do hook global de VIEWER, nao prova existencia da rota |
| Rota `/api/vsi-mcp/status` | 404 — a API ITOP nao tem as rotas do MCP-VSI (as 8 tools VSI existem no bundle MCP da ITOP mas ficam bloqueadas no gateway) |
| MCP principal (release `mcp-busca-global`): ferramentas | **63** = 32 em `server.js` + 23 em `engineering-tools.js` + 8 em `vsi-tools.js`. **Nao tem `ssh_read_host` nem `get_pppoe_online`**. Tem `get_interface_brief_ssh` (SSH antigo, 1 comando) e ferramentas administrativas/de desenvolvimento (`repo_*`, `run_*`, `prisma_*`, `env_status`, `api_health`, `service_*`) |
| Gateway v3: `tools/list` real (cliente Hermes) | **33** ferramentas do perfil `diagnostico`: `api_health, get_alarm, get_alert_summary, get_bgp_peer, get_bgp_peer_history, get_bgp_summary, get_host, get_host_mpls, get_host_pseudowire, get_host_vsi, get_interface, get_interface_counters, get_interface_metrics, get_interface_metrics_range, get_interface_optical_history, get_map, list_active_alarms, list_alarm_history, list_alarm_rules, list_alert_events, list_bgp_peers, list_host_mpls_events, list_host_pseudowires, list_host_vsis, list_hosts, list_interface_error_events, list_interfaces, list_lldp_neighbors, list_map_links, list_map_nodes, list_maps, search_interfaces, service_status`. **`ssh_read_host` ausente** |
| Chamadas seguras pelo gateway (somente leitura) | `list_hosts` 200 (8 hosts); `api_health` 200; `service_status` OK (3 entradas); `list_maps` 1 mapa; `list_active_alarms`, `get_alert_summary`, `list_alarm_rules` OK; `get_pppoe_online` **nao exposto** no perfil |

Conclusao: na ITOP o `ssh_read_host` **nao existe no MCP principal** (o bundle e anterior ao modulo) e **tambem nao esta autorizado no gateway** (o perfil nao o lista). Nao e apenas bloqueio de gateway; falta codigo na API e no MCP.

## 4. Equipamentos, fabricantes, modelos e firmwares (evidencia SNMP)

Fonte: `Device` + ultimo `DeviceMetricSample.sysDescr/sysObjectId` (somente leitura). Firmware/familia derivados pelo resolvedor deterministico (`apps/api/src/infrastructure/ssh/device-identity-resolver.ts`).

| Hostname | Fabricante / modelo (cadastro) | sysObjectId | Firmware (sysDescr) | Familia / plataforma SSH | SSH (health) |
| --- | --- | --- | --- | --- | --- |
| `6730_ALFENAS_ITOP` | Huawei / S6730-H24X6C | 1.3.6.1.4.1.2011.2.23.667 | `S6730 V200R022C00SPC500` | S6730 V200 → `HUAWEI_S_V200` | CONNECTED (21/12) |
| `6730_MACHADO` | Huawei / S6730-H24X6C | 1.3.6.1.4.1.2011.2.23.667 | `S6730 V200R022C00SPC500` | S6730 V200 → `HUAWEI_S_V200` | CONNECTED (21/12) |
| `6730_ELOI_MENDES` | Huawei / S6730S-H24X6C-A | 1.3.6.1.4.1.2011.2.23.763 | `S6730 V200R019C10SPC500` | S6730 V200 → `HUAWEI_S_V200` | CONNECTED (21/12) |
| `6730_PARAGUACU` | Huawei / S6730S-H24X6C-A | 1.3.6.1.4.1.2011.2.23.763 | `S6730 V200R019C10SPC500` | S6730 V200 → `HUAWEI_S_V200` | CONNECTED (21/12) |
| `6730_VARGINHA` | Huawei / S6730S-H24X6C-A | 1.3.6.1.4.1.2011.2.23.763 | `S6730 V200R019C10SPC500` | S6730 V200 → `HUAWEI_S_V200` | CONNECTED (21/12) |
| `NE40-BGP-ITOP` | Huawei / NE40E-M2K-B | 1.3.6.1.4.1.2011.2.62.30 | `NE40E V800R021C00SPC100` (VRP 8.210) | NE40E V800 → `HUAWEI_NE8000_V800` | CONNECTED (21/12) |
| `NE BRAS ITOP` | Huawei / NE8000 M4 | 1.3.6.1.4.1.2011.2.360.1.55 | `NetEngine 8000 V800R023C00SPC500` (VRP 8.230) | NE8000 V800 → `HUAWEI_NE8000_V800` | CONNECTED (21/12) |
| `CCR 1072 - DMZ SERVIDORES` | mikrotik / CCR 1072 | 1.3.6.1.4.1.14988.1 | `RouterOS CCR1072-1G-8S+` (sem versao no sysDescr) | RouterOS (versao desconhecida) | **DISABLED** (SSH desligado; nao habilitar) |

- 8 equipamentos, 8 SNMP `CONNECTED`, 7 SSH `CONNECTED` com `lastSuccess` em 21/12, 1 SSH `DISABLED`, **0 sem vendor/model**.
- Nenhum equipamento RouterOS v7; o CCR1072 tem SSH desabilitado e nao sera habilitado automaticamente.
- Modelos ainda **nao homologados em campo** para `ssh_read_host`: `S6730S-H24X6C-A` (V200R019), `NE40E-M2K-B` (V800R021) e `NE8000 M4` (V800R023). A politica atual classifica os tres como V200/V800, mas a homologacao real na ITOP e obrigatoria antes de expor (ver plano).

## 5. Banco, migrations e compatibilidade com o consolidado

| Item | Consolidado (`aeb6dd9f`) | ITOP (00d993e) | Situacao |
| --- | --- | --- | --- |
| Migrations | 57 | 38 aplicadas | 36 compartilhadas **identicas** (SHA-256 do blob git = checksum Prisma na ITOP); 21 do consolidado ausentes; 2 exclusivas da ITOP |
| Exclusivas da ITOP | — | `20261022000000_bgp_peer_local_as` (`ALTER TABLE "BgpPeer" ADD COLUMN "localAs" BIGINT`) e `20261118000000_bgp_transit_discovery_source` (`ALTER TYPE "DiscoverySource" ADD VALUE IF NOT EXISTS 'BGP_TRANSIT'`) | **Conflito**: o consolidado tem `20261117000000_bgp_peer_local_as` com o mesmo `ADD COLUMN "localAs"` (aplicar em ITOP falharia: coluna ja existe). `BGP_TRANSIT` nao existe no enum `DiscoverySource` do schema consolidado (feature especifica da ITOP a preservar) |
| 21 migrations pendentes | `MitigationTrafficObservation`, `BgpMitigationTrafficDirection`, mitigacao auto/fast-bridge, `MplsSshFallback*`, `InterfaceMetricHourly/RetentionDay`, `JuniperDdos*`, `ChartDashboard*`, `VirtualInterface*`, `ifIndex` BIGINT, `SnmpHostLease`, `snmp_counter_integrity`, `SnmpCollection*` | ausentes | Todas aditivas (CREATE TABLE/ADD COLUMN/ADD VALUE/ALTER TYPE), mas exigem reconciliacao do historico (migrations proprias + duplicidade `localAs`) |
| Tabelas-chave ausentes na ITOP | — | `SnmpCollectionSetting`, `SnmpCollectionDevicePolicy`, `SnmpCollectionInterfacePolicy`, `VirtualInterface`, `ChartDashboard`, `SnmpHostLease` | Publicar o consolidado aplicando as migrations cria essas tabelas (vazias) — nao ha dados a migrar, mas Web/API antigas nao as usam |
| Tabelas presentes | — | 60 tabelas; `DeviceMetricSample` 257.597 linhas; `Interface` 557 | OK |
| Tamanho | ~17,4 GB (IMPLANTAR) | **5.684 MB** (`netvision_itop`) | Backup `-Fc` viavel (disco 76 GB livres) |

Consequencia: nao e possivel publicar o consolidado na ITOP com `prisma migrate deploy` direto. E obrigatorio, antes de qualquer publicacao: (a) incorporar ao codigo oficial a feature ITOP `BGP_TRANSIT`/`discoverySource` (e conferir o codigo do branch `feature/vsi-ldp-discovery` para nao perder funcionalidade); (b) reconciliar o historico de migrations (marcar `20261117000000_bgp_peer_local_as` como aplicada apos provar equivalencia de schema com `20261022000000_bgp_peer_local_as`, ou criar baseline equivalente); (c) revisar o diff de contrato da API entre `00d993e` e o consolidado para confirmar compatibilidade com a Web antiga (ou publicar a Web consolidada junto).

## 6. Funcionalidades especificas da ITOP e diferencas

- Branch de origem: `feature/vsi-ldp-discovery` (HEAD `00d993e`, 18/11/2026) — descoberta LDP/VPWS/VPLS via CLI Huawei, `MplsDiscoveryState`, `memberDiscovery`, `BgpPeer.discoverySource` com `BGP_TRANSIT`; migration `20261118150000_mpls_ssh_ldp_discovery` (presente tambem no consolidado).
- A ITOP nao tem: coleta SNMP seletiva/paralela, interfaces virtuais, GRAFICOS (`ChartDashboard`), Fast Observer, retencao SNMP, MCP-VSI/rotas `/api/vsi-mcp/*`, `get_pppoe_online` exposto, `ssh_read_host`.
- A ITOP tem `netvision-mcp-loopback-fw` e `netvision-hermes-proxy.socket` (acesso ao MCP/gateway somente pelo tunel `wg-itop` do Hermes) — topologia de rede propria que deve ser preservada.
- A ITOP tem `SNMP_POLL_INTERVAL_SECONDS=60` (cadencia normal distinta da IMPLANTAR, que e 180 s com coleta seletiva) e `OPTICAL_POLL_INTERVAL_SECONDS=300` — preservar.
- A ITOP usa `ZABBIX_URL`/`ZABBIX_AUTH_MODE=AUTH_FIELD` — preservar configuracao local.
- Dois `.env.bak-mcp-20261211-*` nao rastreados no repo: nao foram lidos (podem conter segredos); avaliar remocao apenas com aprovacao.

## 7. Gateway MCP/AION/HERMES da ITOP

- Gateway v3 (`mcp_gateway.py` 29.833 B, hash acima), perfil observado `diagnostico` (33 tools), cliente Hermes (`netvision-itop` em `config.yaml` do Hermes com token `nvg_…` literal) autentica e chama ferramentas.
- O arquivo `gateway.json` nao foi legivel pelo usuario `netvision` (0640 `root:netvision-mcp-gw`); clientes/perfis completos nao puderam ser lidos diretamente — a conclusao vem do `tools/list` real, do `healthz` (v3) e das chamadas efetuadas.
- O gateway v3 da ITOP expoe um unico perfil `diagnostico` com 33 ferramentas (o codigo tem hash diferente do v4 homologado na IMPLANTAR, que tem multi-perfil e `ssh_readonly`/`ssh_limits`). Para expor `ssh_read_host` na ITOP sera preciso publicar o gateway **v4** (mesmo codigo ja homologado na IMPLANTAR), com backup proprio e edicao privilegiada do `gateway.json`.
- A conta do MCP na ITOP e `aion-svc` (VIEWER) — nao serve para `ssh_read_host` (a rota exige ADMIN/OPERATOR) nem para VSI LIVE; prever conta OPERATOR dedicada propria da ITOP.

## 8. O que NAO foi possivel verificar (limitacoes do acesso somente leitura)

- Conteudo de `gateway.json` da ITOP (clientes/tokens/perfis completos) — arquivo sem permissao para `netvision`, sem sudo sem senha.
- Versao exata do RouterOS do CCR1072 (nao esta no sysDescr e SSH esta desligado).
- Teste real de SSH a partir da ITOP (nao executado: a Fase B e somente leitura e nao abre SSH em equipamento; a saude `CONNECTED` vem do banco/coletas da propria ITOP).
- Restore test de backup da ITOP (nao ha backup recente visivel; sera criado na Fase C).

## 9. Evidencias

- Coletas somente leitura desta fase: saidas em sessao (resumo neste documento). Chaves e senhas nunca foram impressas; a credencial do MCP/Hermes e `DEFAULT_ADMIN_PASSWORD`/`NETVISION_MCP_PASSWORD`/`DATABASE_URL` foram usadas apenas em processo na ITOP, sem copia para o repositorio.
- Documento relacionado: [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md), [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md).
