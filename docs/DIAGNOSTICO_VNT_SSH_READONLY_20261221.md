# Diagnostico VNT — integracao SSH READ-ONLY no MCP (somente leitura, 2026-12-21)

**Escopo:** diagnostico somente leitura da instalacao VNT (`host netvision`, `186.232.160.198:4544`, login `guilherme` com `sudo`; gateway `10.253.103.2:3345` via cliente Hermes `netvision-vnt`) e plano de publicacao. **Nenhum servico foi reiniciado, nenhum arquivo de configuracao/servico foi alterado, nenhuma migration/banco foi tocado, nenhum equipamento foi acessado ou alterado, nada foi publicado.** O unico resíduo foram arquivos temporarios em `/tmp` (removidos ao final).
**Motivo:** o Hermes reportou 33 ferramentas na VNT, ausencia de `ssh_read_host`, `initialize` `v0.7.0`, API/Web/MCP saudaveis. A VNT recebeu em 21/12 15:07 UTC apenas o backport da correcao SSH MikroTik (release `vnt-ssh-mikrotik-c0b56a5f`), nao o modulo SSH READ-ONLY consolidado.

## 1. Resumo executivo

- **Versoes reais confirmadas (nao confiar no `initialize`):**
  - API: release `/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f`, `dist/server.cjs` 1.745.009 B SHA-256 `c0b56a5f2a5abc4d25ae01aeb96b27073c1d974561a4f943f3aba4c22014530c` (BUILD.json de 21/12 15:07 UTC), PID 570882, `NRestarts=0`, em execucao desde 21/12 15:07 UTC (ELAPSED 04:12:26 no momento da coleta). Linhagem propria `vnt-hosts-perf-1feab410` reconstruida do sourcemap + patch MikroTik `c0b56a5f`.
  - MCP: release `/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213`, `dist/server.js` 45.586 B SHA-256 `53d6c94065181471373ad9e2337ebf6e7a6333faa241fad4e7bb04c401cb1b4f` (mtime 13/12/2026 19:47 UTC; sem `BUILD.json`/`SOURCE_SHA`), PID 570884, `NRestarts=0`. **64 ferramentas** no MCP principal (33 `server.js` + 23 `engineering-tools.js` + 8 VSI).
  - Gateway: `/opt/netvision-mcp-readonly/mcp_gateway.py` **v3** (29.270 B, SHA-256 `122e6e739ab512cc93d8d68c0ae061ec875cae6e77508f30c38266f5916b1a6e`), PID 456786 (usuario `netvision-mcp-gw`), `/healthz` `version: "3"`; config `/etc/netvision/mcp-gateway/gateway.json` (root, 2.592 B) com perfis `leitura` (8) e `diagnostico` (**33**), clientes `hermes` (`profile: diagnostico`, ativo, conc. 4), `openai-tunel` (`diagnostico`, ativo), `chatgpt-transicao` (`diagnostico`, revogado/anonimo). Escuta `10.253.103.2:3345` via `netvision-mcp-tunel.socket` (`BindToDevice=wg-hermes`) → `systemd-socket-proxyd` → gateway `127.0.0.1:3344/3345`; upstream `127.0.0.1:3335/mcp`.
  - Web: `/opt/GMJ-NetVision-responsive-vnt/releases/d38617cdeb5a71aac2991f349f8c59cfc54b45dd/web` (build VNT responsivo, PID 95362); `:3000` e nginx `:80` = 200. PostgreSQL 14.25.
  - **`initialize` reporta `serverInfo.version = "0.7.0"`** tanto no MCP principal (`gmj-netvision`) quanto no gateway (`gmj-netvision-vnt`): e a **constante fixa do codigo** (1 ocorrencia no bundle), igual em todas as instalacoes — **nao identifica a release**. A versao real e release + hash acima.
- **Endpoint SSH READ-ONLY na API: AUSENTE.** O bundle ativo nao contem `ssh/read`, `ssh-readonly`, `ssh_readonly`, `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`, `ssh-readonly-policy`, `device-identity-resolver` (0 ocorrencias); nao existe a rota `POST /api/hosts/:hostId/ssh/read` nem o catalogo das 17 operacoes homologadas na IMPLANTAR. `/ready` responde 404 (rota nao existe nesta linhagem); `/health` = 200 `{"status":"ok","demoMode":false,"snmpPolling":true}` (durante a coleta houve 2 timeouts transitorios de 8 s em `/health`, sem erro no journal; voltou a 1,3 ms — ver §7 memoria).
- **`ssh_read_host` esta ausente do MCP principal, nao apenas do gateway.** O MCP principal (64 tools) nao tem `ssh_read_host` (0 ocorrencias no bundle; lista real via `tools/list` como `netvision-mcp-gw` em `127.0.0.1:3335`). O gateway apenas publica um subconjunto (33 tools, perfil `diagnostico`). Preparar a VNT exige publicar **API + MCP** (codigo), criar conta OPERATOR e atualizar o gateway/config.
- **33 ferramentas atualmente expostas ao Hermes:** todas somente leitura (inventario completo na §3); **devem ser preservadas integralmente**. Das 64 do MCP principal, **31 nao sao expostas** no gateway: 13 administrativas/dev, 9 de disparo/escrita/SSH legado, 8 VSI e 1 de leitura legitima (`get_interface_metrics_range`) que existe no MCP mas nao esta no perfil `diagnostico` da VNT (observacao; nao adicionar sem aprovacao).
- **Codigo-fonte oficial e linhagem:** o repositorio local da VNT `/opt/GMJ-NetVision` esta em `main` `619bc01` (2026-10-08) com **14 arquivos modificados (WIP)** e **nao corresponde a release ativa** (a API ativa foi reconstruida do sourcemap da linhagem `vnt-hosts-perf-1feab410` + backport MikroTik; fontes guardadas no backup `vnt-backport-src.tar.gz`). O MCP consolidado oficial tem **exatamente as 64 tools da VNT + `ssh_read_host` = 65** (nenhuma tool removida/renomeada). O schema do banco da VNT e **ancestral limpo** do consolidado: das 57 migrations do consolidado, a VNT tem aplicadas as **35 primeiras**, todas com **checksum SHA-256 identico ao blob Git**; faltam apenas **22 migrations aditivas** (sem conflitos, sem renomeacoes, sem duplicidade). `DiscoverySource` = `MANUAL,LLDP_SNMP,LLDP_SSH`; `BgpPeer` sem `localAs`/`discoverySource`; nao existem `SnmpCollection*`, `VirtualInterface`, `ChartDashboard`, `SnmpHostLease`, `MplsSsh*`, `JuniperDdos*`.
- **Equipamentos (11):** 5 SSH CONNECTED, 2 SSH FAILED, 4 SSH DISABLED (todos os 4 MikroTik com `sshEnabled=false` — **nao habilitar**), 11 SNMP CONNECTED, 0 sem `vendor`/`model`. Modelos/firmwares: 2× NetEngine 8000 M4 `V800R022C00SPC600`, 2× NE40E-M2K-B `V800R011C10SPC100` (VRP 8.190 — antigo, **nunca homologado**), 2× S5732-H24S6Q `V200R022C00SPC500` (uma SSH auth failed), 1× S5700-28X-LI-AC `V200R008C00SPC500` (SSH transport failed), 4× MikroTik. **A politica consolidada atual classifica `S5732` e `S5700` como `HUAWEI_GENERIC`** (fora do regex V200) — sem bloqueio de capacidade; exige mapeamento explicito/homologacao antes de expor.
- **Recursos/bancos:** banco `netvision` **33 GB** (`InterfaceMetricSample` 32 GB), diretorio PG 34 GB, WAL 81 MB/6; **disco 40.013 MB livres (57 % usado de 96 GB)**; **RAM 5,9 GB totais com apenas ~0,3 GB disponiveis e API com RSS 4,7 GB (78 %)** — risco operacional real para a janela. Nao ha dump atual do banco (ultimos dumps completos sao de 02/10 e 08/10); ha backups de release/drop-ins de 13–21/12.
- **Parecer:** diagnostico concluido; **publicacao NO-GO ate os Gates V1–V3** (ver §9). Recomendacao: convergir a VNT para a **release consolidada oficial** (API + MCP + gateway v4 + conta OPERATOR), preservando Web responsiva, envs (`NETVISION_OPERATOR=VNT`, `PPPOE_FRESHNESS_WINDOW_SECONDS=600`), banco e funcionalidades VNT; com backup independente, validacao de migrations em copia de schema, homologacao real dos modelos VNT e aprovacao especifica. Nada foi alterado.

## 2. Versoes e estado real (evidencias)

| Componente | Evidencia (leitura em 21/12/2026 19:16–19:27 UTC) |
| --- | --- |
| Host | `netvision`, Ubuntu 22.04.5 LTS, kernel 5.15.0-203, uptime 39 d 23 h; 4 vCPU; 5.921 MB RAM (≈5.234 usados, 133 livres, 332 disponiveis); disco `/` 96.186 MB (51.242 usados, **40.013 livres**, 57 %); load 1,00/0,66/0,66 |
| Runtime | Node **v24.19.0**, npm 11.17.0, Python 3.10.12, psql **14.25** (PostgreSQL 14) |
| Units ativas | `netvision-api` (PID 570882, root, `NRestarts=0`, desde 15:07 UTC), `netvision-web` (PID 95362), `netvision-mcp` (PID 570884, root), `netvision-mcp-readonly` (PID 456786, user `netvision-mcp-gw`), `netvision-mcp-tunel.service` + `.socket`, `netvision-mcp3335-fw`, `netvision-tunnel`, `wg-quick@wg-hermes`; `netvision-mcp-vsi`, `netvision-fast-observer` **nao existem** |
| API | `/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f/dist/server.cjs` 1.745.009 B, SHA-256 `c0b56a5f2a5abc4d25ae01aeb96b27073c1d974561a4f943f3aba4c22014530c`, `BUILD.json` release `vnt-ssh-mikrotik-c0b56a5f`; `WorkingDirectory`/`ExecStart` via drop-in `z…-ssh-mikrotik.conf` (cadeia de 7 drop-ins de API); `EnvironmentFiles=/opt/GMJ-NetVision/.env`; `/health` 200; `/ready` **404** |
| MCP | `/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213/dist/server.js` 45.586 B, SHA-256 `53d6c94065181471373ad9e2337ebf6e7a6333faa241fad4e7bb04c401cb1b4f` (sem BUILD.json); drop-in `z…-pppoe-online.conf` com `PPPOE_FRESHNESS_WINDOW_SECONDS=600` e `NETVISION_OPERATOR=VNT`; `tools/list` real (via `runuser -u netvision-mcp-gw` em `127.0.0.1:3335/mcp`) = **64 tools**, `serverInfo {name: gmj-netvision, version: 0.7.0}`; sem `ssh_read_host`; tem `get_pppoe_online` e as 8 VSI |
| Gateway | `mcp_gateway.py` v3 29.270 B SHA-256 `122e6e73…`; `gateway.json` root 2.592 B (perfis `leitura` 8 / `diagnostico` 33; sem `ssh_limits`); `netvision-mcp-tunel.socket` `10.253.103.2:3345` (`BindToDevice=wg-hermes`) → `systemd-socket-proxyd 127.0.0.1:3345`; `netvision-mcp3335-fw` protege 3335; `wg-hermes` 10.253.103.2/32 ↔ Hermes 189.12.112.206/10.253.103.1 |
| Web | `/opt/GMJ-NetVision-responsive-vnt/releases/d38617cdeb5a71aac2991f349f8c59cfc54b45dd/web`; `:3000` 200, nginx `:80` 200 |
| `.env` (chaves) | `DEMO_MODE=false`, `PORT=3333`, `DATABASE_URL`, `CREDENTIAL_ENCRYPTION_KEY`, `ZABBIX_URL/TOKEN/AUTH_MODE`, `OPTICAL_POLL_INTERVAL_SECONDS`, `SESSION_TTL_DAYS`, `DEFAULT_ADMIN_*`/`DEMO_ADMIN_PASSWORD`, `NEXT_PUBLIC_API_URL`, `API_INTERNAL_URL`, `SNMP_POLLING_ENABLED=true`, `SNMP_POLL_INTERVAL_SECONDS=60`, **`NETVISION_MCP_USERNAME=admin`**, `NETVISION_MCP_PASSWORD`, `NEXT_PUBLIC_DDOS_MITIGATION_UI`, `MITIGATION_MODE/EXECUTOR/LIVE_WRITE_ENABLED`; sem flags de coleta seletiva/paralela; `/etc/default/netvision` tambem tem `NETVISION_MCP_USERNAME=admin` |
| Repositorio local | `/opt/GMJ-NetVision` branch `main`, HEAD `619bc01` (`2026-10-08`), **14 arquivos modificados** (WIP de producao: alarm-routes, alarm-engine, host-routes, SNMP profiles, optical, routes, shared…); `origin git@github.com:guilhermemj88/GMJ-NetVision.git`; **nao e a fonte da release ativa** (linhagem reconstruida do sourcemap; fontes do backport em `/opt/GMJ-NetVision-backups/vnt-ssh-mikrotik-20261221T150659Z/vnt-backport-src.tar.gz` + `ssh-mikrotik-backport-vnt.patch`) |
| Banco | `netvision` PostgreSQL 14.25: **33 GB** (dir 34 GB; WAL 81 MB/6 arquivos); 60 tabelas; **35 migrations** aplicadas (todas de 14/08 a 12/10/2026); `InterfaceMetricSample` 32 GB, `DeviceMetricSample` 633 MB, `InterfaceOpticalSample` 272 MB, `BgpPeerSample` 247 MB; amostra mais recente 19:18:44 UTC; 5.877 `DeviceMetricSample` em 24 h |
| Usuarios | `admin:ADMIN:true`, `noc:VIEWER:true` (MCP usa `admin`; nao existe conta OPERATOR) |
| Backups | `/opt/GMJ-NetVision-backups/`: `vnt-ssh-mikrotik-20261221T150659Z` (rollback do backport), `vnt-hosts-perf-20261214T010511Z`, `pppoe-online-20261213T193931Z`, `vnt-pre-update-20261008T223921Z` (1,9 GB, inclui `netvision-before-20261008T223921Z.dump`), `vnt-pre-update-20261002` (1,4 GB, inclui `netvision-before-migrations.dump`), outros; **sem dump atual do banco** |
| Memoria/CPU | API RSS **4.736.012 KB (~4,5 GB; 78,1 % da RAM)**, 56 % CPU no instante da coleta; durante a coleta `/health` teve 2 respostas em timeout de 8 s e voltou a 1,3 ms sem erros no journal — ambiente com pouca folga de memoria |

### 2.1 `initialize` x versao publicada

| Onde | `serverInfo` | Release real | Metodo de verificacao |
| --- | --- | --- | --- |
| MCP principal (3335) | `{"name":"gmj-netvision","version":"0.7.0"}` | release `mcp-pppoe-online-20261213` (`server.js` SHA-256 `53d6c940…`) | `WorkingDirectory`/`ExecStart` do systemd + hash + mtime; `0.7.0` e constante do codigo (1 ocorrencia) |
| Gateway (3345) | `{"name":"gmj-netvision-vnt","version":"0.7.0"}` | gateway v3 (`mcp_gateway.py` SHA-256 `122e6e73…`) + upstream acima | `/healthz` (`version: "3"`), hash do arquivo; a versao 0.7.0 vem do codigo/constante repassada na inicializacao |

Conclusao: **o `initialize` da VNT nao corresponde a nenhuma release** — e o mesmo `0.7.0` fixo das outras instalacoes. Apos a publicacao, a verificacao de versao deve usar release/hash/`SOURCE_SHA` (MCP/API) e `/healthz` (gateway), nunca o `initialize`.

## 3. Inventario das 33 ferramentas expostas ao Hermes (gateway v3, perfil `diagnostico`)

Todas somente leitura; **preservar as 33**. `openai-tunel` usa o mesmo perfil `diagnostico` (tambem recebe as 33); `chatgpt-transicao` esta revogado.

| Grupo | Ferramentas | Qtd |
| --- | --- | --- |
| Infra/diagnostico | `api_health`, `service_status` | 2 |
| Hosts e interfaces | `list_hosts`, `get_host`, `list_interfaces`, `get_interface`, `get_interface_metrics`, `list_lldp_neighbors`, `search_interfaces`, `list_interface_error_events`, `get_interface_counters`, `get_interface_optical_history` | 10 |
| BGP | `list_bgp_peers`, `get_bgp_peer`, `get_bgp_peer_history`, `get_bgp_summary` | 4 |
| Mapas | `list_maps`, `get_map`, `list_map_nodes`, `list_map_links` | 4 |
| MPLS/VSI (consulta armazenada) | `get_host_mpls`, `list_host_vsis`, `get_host_vsi`, `list_host_pseudowires`, `get_host_pseudowire`, `list_host_mpls_events` | 6 |
| Alarmes | `list_active_alarms`, `get_alarm`, `list_alarm_history`, `list_alert_events`, `get_alert_summary`, `list_alarm_rules` | 6 |
| PPPoE online | `get_pppoe_online` | 1 |
| **Total** | | **33** |

**MCP principal (64 tools) x gateway (33):** 31 ferramentas nao expostas ao Hermes — 13 administrativas/dev (`repo_*` 6, `run_*` 4, `env_status`, `prisma_migrate_*` 2, `service_logs`), 9 de disparo/escrita/SSH legado (`test_host_snmp`, `discover_interfaces`, `poll_host`, `discover_lldp_topology`, `preview_lldp_topology`, `apply_lldp_topology`, `discover_bgp`, `set_bgp_monitoring`, `get_interface_brief_ssh`), 8 VSI (`list_vsi`, `get_vsi_details`, `get_vsi_ac_bindings`, `get_vsi_pseudowires`, `get_vsi_mac_table`, `get_vsi_vlan_encapsulation`, `diagnose_vsi`, `compare_vsi_endpoints`) e **`get_interface_metrics_range`** (leitura legitima que existe no MCP principal mas nao esta no perfil `diagnostico` da VNT — apenas registrado; nao remover/adicionar sem aprovacao). O gateway continua sendo a barreira que impede o Hermes de ver admin/dev/escrita; o perfil `diagnostico` da VNT nao inclui `preview_lldp_topology` (o v4 o adiciona ao `BLOCKED`).

**MCP consolidado oficial (65) x VNT (64):** o build do branch consolidado (`aeb6dd9f`) contem exatamente as mesmas 64 ferramentas da VNT **+ `ssh_read_host`** (nenhuma ausente, nenhuma renomeada; `engineering-tools.js`, `vsi-tools.ts` e as 33 de `server.js` conferem). Isso torna a convergencia compativel sem perda de tools.

## 4. Compatibilidade da VNT com o codigo consolidado

### 4.1 Banco e migrations — ancestral limpo (sem conflitos)

- 35 migrations aplicadas na VNT = exatamente as 35 primeiras do consolidado, com **checksum SHA-256 identico ao blob Git em 35/35** (inclusive as duas que aparentavam divergencia por CRLF×LF: `20261010000000_alarm_ack_suppression` = `083fd0ba…` e `20261012000000_alarm_rule_managed_key` = `e57e0443…`; o conteudo confere byte a byte com o blob oficial).
- **22 migrations do consolidado pendentes na VNT:** `20261018020000_mitigation_priority_traffic`, `20261020000000_auto_traffic_direction`, `20261021000000_auto_mode_exempt`, `20261022000000_auto_promotion_provenance`, `20261023000000_mitigation_direction_audit`, `20261024000000_mitigation_fast_bridge`, `20261025000000_interface_mitigation_traffic_direction`, `20261029090000_auto_lifecycle_durable`, `20261117000000_bgp_peer_local_as`, `20261118150000_mpls_ssh_ldp_discovery`, `20261118160000_mpls_ssh_fallback_optin`, `20261118170000_mpls_ssh_session_lease`, `20261118180000_mpls_ssh_fallback_audit`, `20261125000000_snmp_history_trends`, `20261201120000_juniper_ddos_mitigation_monitor`, `20261213120000_chart_dashboards`, `20261216190000_chart_dashboard_sections`, `20261216210000_virtual_interfaces`, `20261217180000_ifindex_bigint`, `20261217193000_snmp_host_lease`, `20261218120000_snmp_counter_integrity`, `20261220120000_snmp_selective_collection`.
- Todas sao **aditivas** (CREATE TABLE/INDEX/ENUM, ADD COLUMN, ALTER TYPE); a VNT nao tem nenhuma delas e nao ha migration VNT-only. `ALTER TYPE "DiscoverySource"`/`localAs` nao conflitam (VNT nao tem `localAs`). A unica alteracao de tabela existente relevante e `20261217180000_ifindex_bigint` (`Interface` ~7 MB — barata). Nao alterar retencao.
- Observacao: a VNT **nao** tem `snmp-select` nem coleta seletiva; aplicar as migrations cria tabelas vazias, sem ativar flags. A coleta SNMP normal (60 s, 11 hosts) e o Zabbix local (`ZABBIX_*`) permanecem.

### 4.2 Equipamentos e expectativa SSH por plataforma (matriz a homologar)

| Host | Modelo / firmware (SNMP) | sshEnabled / saude | Plataforma pelo catalogo consolidado | Expectativa inicial |
| --- | --- | --- | --- | --- |
| RTR-CBF-JDM-NE8000-BGP-01 | Huawei NetEngine 8000 M4 / `V800R022C00SPC600` | true / CONNECTED | `HUAWEI_NE8000_V800` | 16/17 esperado (OPTICAL 422; LLDP conforme estado; ALARMS pode ser lento) — homologar |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 | idem | true / CONNECTED | `HUAWEI_NE8000_V800` | idem |
| RTR-CBF-VNV-NE40-BGP-01 | Huawei NE40E-M2K-B / `V800R011C10SPC100` (VRP 8.190) | true / CONNECTED | `HUAWEI_NE8000_V800` | **Familia/firmware antigo nunca homologado** — validar comandos reais (ARP/BGP/MPLS/recursos); pode divergir |
| RTR-CBF-VNV-NE40-BNG-01 | idem | true / CONNECTED | `HUAWEI_NE8000_V800` | idem |
| SW-SPA-SJO-5732-MPLS-01 | Huawei S5732-H24S6Q / `V200R022C00SPC500` | true / CONNECTED | **`HUAWEI_GENERIC`** (S5732 fora do regex V200) | 17/17 esperado apos homologar; precisa mapear explicitamente S5732→V200 (ou familia propria) no catalogo |
| SW-CBF-VNV-5732-MPLS-01 | Huawei S5732-H24S6Q / `V200R022C00SPC500` | true / **FAILED** ("SSH authentication failed"; ultimo sucesso 24/10) | `HUAWEI_GENERIC` | Inacessivel por autenticacao — reportar; nao alterar equipamento/credencial sem autorizacao |
| SW-RIO-BAR-5700-AGG-01 | Huawei S5700-28X-LI-AC / `V200R008C00SPC500` | true / **FAILED** ("SSH transport failed", sem sucesso) | `HUAWEI_GENERIC` | Inacessivel; modelo antigo (V200R008) provavelmente sem BGP/MPLS/optica — manter fora/fail-closed |
| RTR-CBF-ESC-CCR1016-NOC-01 | MikroTik CCR1016-12G (cadastro `RB1016`) | **false** / DISABLED | `MIKROTIK_ROUTEROS` | Nao habilitar SSH; sem teste ponta a ponta (RouterOS 6, versao nao coletada) |
| RTR-CBF-JDM-CCR1072-CGNAT-01 | MikroTik CCR1072-1G-8S+ | **false** / DISABLED | `MIKROTIK_ROUTEROS` | idem |
| RTR-CBF-VNV-CCR1036-DED-01 | MikroTik CCR1036-8G-2S+ | **false** / DISABLED | `MIKROTIK_ROUTEROS` | idem |
| RTR-RIO-BAR-CCR1036-BNG-01 | MikroTik CCR1036-8G-2S+ | **false** / DISABLED | `MIKROTIK_ROUTEROS` | idem |

- Saude das fontes: SNMP CONNECTED 11; SSH CONNECTED 5 / FAILED 2 / DISABLED 4; ZABBIX DISABLED 11.
- **Risco de catalogo:** `HUAWEI_GENERIC` nao tem lista de capacidades bloqueadas (`assertPlatformCapability` so cobre `HUAWEI_S6750_V600` e `HUAWEI_NE8000_V800`) e usa os templates Huawei genericos (`display arp all`, `display alarm active`, `display mpls ldp …` etc.). Para `S5732`/`S5700` o catalogo precisa de entrada explicita apos homologacao real (ex.: `S5732 → HUAWEI_S_V200`; `S5700` com capacidades reduzidas ou fora do perfil); nao expor `ssh_read_host` a modelos nao homologados.
- `NE40` (VRP 8.190) cai em `HUAWEI_NE8000_V800` pelo regex atual do modelo; a homologacao real decide se os templates V800 valem para o firmware antigo ou se precisa de familia/regra propria (fail-closed ate la).
- Nenhum equipamento sera tocado; nao habilitar SSH nos MikroTik; nao alterar credenciais/ACLs.

## 5. Funcionalidades especificas da VNT a preservar

- Web responsiva VNT (`/opt/GMJ-NetVision-responsive-vnt/releases/d38617c…`) — **nao republicar Web** nesta entrega.
- Variaveis de ambiente da instalacao: `NETVISION_OPERATOR=VNT`, `PPPOE_FRESHNESS_WINDOW_SECONDS=600`, `PORT=3333`, `SNMP_POLL_INTERVAL_SECONDS=60`, `ZABBIX_*`, `MITIGATION_*`, `NEXT_PUBLIC_DDOS_MITIGATION_UI` — a release nova deve herdar o mesmo `.env` e drop-ins equivalentes.
- Drop-ins/tuneis: `netvision-mcp3335-fw` (so o gateway alcanca 3335), `netvision-mcp-tunel.socket/.service` (`10.253.103.2:3345` via `wg-hermes`), `netvision-tunnel` (OpenAI), `netvision-mcp-readonly` (usuario `netvision-mcp-gw`, `ProtectSystem=strict`, `IPAddressAllow=localhost`).
- Funcionalidades VNT no codigo oficial consolidado (verificadas por fonte/arquivos): PPPoE online (`infrastructure/ppp`, `get_pppoe_online`), alarmes/central de alertas, otica, VSI, mapas/map visual, busca global de interfaces, hosts-perf, fisico; o build consolidado tem as 64 tools da VNT + `ssh_read_host`. **Paridade funcional fim-a-fim (rotas usadas pela Web responsiva e respostas) deve ser confirmada no Gate V1 antes de publicar.**
- O repositorio local `/opt/GMJ-NetVision` (14 alteracoes WIP em `main`) **nao sera usado como fonte de build nem modificado**; o build deve sair de checkout limpo do commit oficial (CI/estacao), com hash registrado.

## 6. Plano de publicacao na VNT (proposto — nao executado)

### 6.1 Recomendacao: convergir para a release consolidada oficial (Opcao A)

Publicar **API + MCP + gateway v4** a partir do **codigo-fonte oficial consolidado** (build proprio a partir do commit aprovado; **nao copiar o bundle da IMPLANTAR**), preservando Web, `.env`/drop-ins funcionais e banco; **sem fork permanente**.

**Fases e Gates:**

| Fase | Conteudo | Gate |
| --- | --- | --- |
| **V0 — Preparacao offline** | Confirmar paridade funcional VNT x fonte consolidada (rotas/contratos usados pela Web responsiva, PPPoE online, alarmes, otica, mapas, VSI); decidir commit-alvo (ex.: `aeb6dd9f` ou sucessor com o ajuste de catalogo VNT); construir API e MCP a partir do fonte nao-Windows (mesmo Node v22/v24; registrar `SOURCE_SHA`, hashes, `tools/list` 65 = 64 VNT + `ssh_read_host`); estender o catalogo SSH no repo oficial para `S5732` e `S5700`/`NE40` antigo conforme evidencia (fail-closed ate homologar); validar em copia de schema (`pg_dump --schema-only` -> banco temporario -> `prisma migrate deploy` das 22 pendentes -> `prisma migrate diff` sem diferencas) | **V1** (aprovacao do commit-alvo, paridade e diff de migrations) |
| **V1 — Janela e backup independente** | Janela de baixo trafego (API usa 4,7 GB de 5,9 GB de RAM); baseline (units/PIDs, `/health`, Web 200, 11 SNMP, SSH 5/2/4, usuarios, migrations, tamanho do banco); backup em `/opt/GMJ-NetVision-backups/vnt-mcp-consolidado-<UTC>/` (`0700 root`): `pg_dump -Fc -Z6 netvision` (**medir tamanho antes; banco 33 GB, disco livre 40 GB**; se nao couber com margem, usar destino externo/streaming aprovado — nao apagar backups existentes), `pg_restore --list` + SHA-256; copia de `.env` (600), `gateway.json`, `mcp_gateway.py` v3, releases ativas (`server.cjs`/`server.js`/`.map`/BUILD.json), drop-ins, `device*`/`user*` (JSONL), `_prisma_migrations` (CSV), `README-rollback.txt`; releases novas criadas ao lado das atuais (antigas intactas) | **V2** (backup verificado + rollback escrito) |
| **V2 — Banco** | `prisma migrate deploy` das 22 migrations aditivas (nenhuma remocao/renomeacao; `_prisma_migrations` previsto 35→57; checksums 35/35 ja conferem); conferir tabelas novas vazias e contagens das tabelas existentes; nao mudar retencao | dentro da janela |
| **V3 — API + MCP consolidados** | API: substituir drop-in final por um drop-in limpo para a release nova preservando `EnvironmentFile=/opt/GMJ-NetVision/.env` e `Environment=NETVISION_OPERATOR=VNT` (e `PPPOE_FRESHNESS_WINDOW_SECONDS=600` no MCP); restart `netvision-api`; validar `/health` 200, `/ready` ready (rota nova), Web responsiva 200, 11 SNMP, coleta 60 s, Zabbix, logs de erro >=50 = 0, RSS/RAM sob observacao. MCP: release consolidada (65 tools; = 64 VNT + `ssh_read_host`), restart; `tools/list` real 65. **Sem copiar bundle da IMPLANTAR** | **V3** (API/MCP saudaveis, Web/SNMP sem regressao, `tools/list` 65) |
| **V4 — Conta de servico OPERATOR** | Criar `svc-mcp-operator` (papel OPERATOR, senha aleatoria propria) via API usando sessao admin local (senha lida em processo); gravar `/etc/netvision/mcp-operator.env` (`0600 root`, `NETVISION_MCP_USERNAME/PASSWORD`); adicionar drop-in `EnvironmentFile` no `netvision-mcp`; restart; confirmar por `/proc/<pid>/environ`; manter `admin` e `noc` intactos; validar operacionais representativas sem 403 (inclui `ssh_read_host` VERSION em host autorizado) | dentro da janela |
| **V5 — Gateway v4 + perfil `ssh_readonly`** | Backup de `gateway.json` e `mcp_gateway.py`; publicar `mcp_gateway.py` **v4** (fontes oficiais em `tools/mcp-gateway/`, SHA-256 `74bda933…`, mesmo arquivo homologado na IMPLANTAR; `/healthz` version 4); editar `gateway.json` (root): manter `leitura`/`diagnostico` (33 tools preservadas), criar `profiles.ssh_readonly` = `["ssh_read_host","list_hosts","get_host"]`, `ssh_limits` = §11 (6/min por usuario+host, rajada 2/10 s, 20/min, 40/h, concorrencia 2, por host 2, PING/TRACEROUTE 1/min), `BLOCKED` ampliado (vem do v4); cliente **`hermes`**: `profile: diagnostico` → `profiles: ["diagnostico","ssh_readonly"]` (**token inalterado**; Hermes nao muda); `openai-tunel` inalterado (sem SSH); `chatgpt-transicao` revogado; restart `netvision-mcp-readonly` (socket-proxy/units preservados); validar com cliente temporario via 3345: **34 tools** (33 + `ssh_read_host`), 0 proibida, `command` extra rejeitado, 15+ bloqueadas recusadas, rajada/PING/concorrencia `SSH_RATE_LIMITED_*`/`SSH_BUSY`, nenhuma leitura SSH indevida no journal; remover cliente temporario | **V4** (gateway v4 saudavel, 34 tools ao Hermes, limites/negativos) |
| **V6 — Homologacao SSH real (sequencial)** | Precheck 422 sem SSH (OPTICAL em V800; e o que o catalogo bloquear para S5732/S5700); matriz das 17 operacoes por equipamento alcancavel (**NE8000 x2, NE40E-M2K-B x2, S5732 conectado**), 422 nao conta como funcional; classificar funcional/parcial/nao suportado/inacessivel/erro; nao testar equipamentos com SSH DESLIGADO (MikroTik), nao habilitar SSH; os 2 hosts SSH FAILED ficam reportados; se algum modelo divergir: ajustar catalogo no repo oficial, testes, rebuild e redeploy controlado (fail-closed) | **V5** (matriz GO/NO-GO por modelo; `ssh_read_host` liberado ao Hermes so depois) |
| **V7 — Monitoramento e documentacao** | >=30 min pos-janela: units `NRestarts=0`, `/health`/`/ready`/Web 200, 11 SNMP, SSH health igual ou melhor, amostras novas, memoria/RSS (limite de folga — vigiar OOM), disco, WAL, logs, tools 65/34, ausencia de erros; registrar evidencias e atualizar documentos; limpar temporarios | **V6** final |

**Rollback (cada etapa isolada):** gateway → restaurar `mcp_gateway.py` v3 + `gateway.json` v3 e restart `netvision-mcp-readonly`; MCP/conta → restaurar drop-in anterior (release `mcp-pppoe-online-20261213` intacta) e restart; API → restaurar drop-in `z…-ssh-mikrotik.conf`/`z…-hosts-perf.conf` e restart (release `vnt-ssh-mikrotik-c0b56a5f` intacta); banco → migrations sao aditivas (tabelas novas vazias); restaurar dump somente se necessario e com procedimento proprio. Manter todos os backups/releases.

### 6.2 Alternativa cirurgica (Opcao B — nao recomendada como destino)

Transplantar apenas os arquivos-fonte do modulo SSH READ-ONLY (API `ssh-readonly-*`, `device-identity-resolver`, rota; MCP `ssh_read_host` estrito) sobre a linhagem reconstruida `vnt-hosts-perf-1feab410` + patch MikroTik (fonte disponivel no backup `vnt-backport-src.tar.gz`), sem as 22 migrations (o modulo nao exige schema novo), mantendo tudo o mais intacto.
- Vantagens: janela menor, sem aplicar migrations, sem tocar Web/API existente; menor risco imediato de memoria com bundle novo.
- Desvantagens: **fork temporario adicional** (contra o principio de fonte unica), exige reconstruir/reaplicar o patch sobre fonte nao-oficial e repetir homologacao; nao traz `/ready`, correcoes e ferramentas consolidadas. Usar somente se a janela da Opcao A nao for aprovada.

### 6.3 Fora de escopo / nao fazer

- Nao copiar bundle da IMPLANTAR; nao usar o repo local WIP como fonte; nao alterar Web responsiva, `.env` de producao, retencao, coleta SNMP/Zabbix; nao habilitar SSH em equipamento; nao alterar ACL/credenciais; nao expor ferramentas administrativas/dev/escrita/VSI/`preview_lldp_topology` ao Hermes; nao alterar `config.yaml`/skill do Hermes sem aprovacao especifica; nao mexer em IMPLANTAR/ITOP/SPEEDYWAY; nao apagar backups/releases; nao criar laboratorios/Docker.

## 7. Riscos e pontos de atencao

| Risco | Detalhe / mitigacao |
| --- | --- |
| **Memoria** | 5,9 GB RAM, ~0,3 GB disponiveis, API com RSS 4,7 GB (78 %). Publicar bundle novo/reiniciar API pode falhar por OOM ou causar instabilidade; executar em janela de baixo trafego, sem builds/consultas pesadas no servidor, monitorar `NRestarts`/OOM em tempo real e ter rollback imediato; medir RSS antes/depois. |
| **Disco/backup** | 40 GB livres; banco 33 GB (32 GB em `InterfaceMetricSample`). `pg_dump -Fc -Z6` deve ser medido; se nao couber com margem, usar destino externo/stream aprovado; nao excluir backups antigos. |
| **Migrations** | 22 aditivas, sem conflitos; validar DDL em copia de schema antes; `ALTER TYPE`/enum e `ifIndex BIGINT` sao as unicas mudancas estruturais relevantes; backup obrigatorio. |
| **Paridade funcional VNT** | A VNT roda linhagem reconstruida do sourcemap com patches acumulados; confirmar que a fonte consolidada cobre todas as rotas/comportamentos usados pela Web responsiva VNT e por PPPoE online/alarmes/otica antes do Gate V1. |
| **Catalogo SSH** | `S5732`/`S5700` caem em `HUAWEI_GENERIC` (sem bloqueios de capacidade); `NE40` antigo cai em `HUAWEI_NE8000_V800` sem homologacao previa. Nao expor `ssh_read_host` antes da matriz real; ajustar catalogo no repo oficial se necessario. |
| **Equipamentos inacessiveis** | S5732 `SW-CBF-VNV-5732-MPLS-01` (auth failed) e S5700 `SW-RIO-BAR-5700-AGG-01` (transport failed) — reportar; nao alterar equipamentos/credenciais. 4 MikroTik com SSH desligado — nao habilitar. |
| **Versao/`initialize`** | `0.7.0` e constante; registrar release/hash/`SOURCE_SHA` e `/healthz` do gateway; apos publicar, confirmar que gateway/proxy/upstream sao os novos (PID/hash). |
| **Gateway config** | `gateway.json` e root; editar na janela com backup; `hermes` deve preservar o token atual (so muda o campo de perfil); validar via 10.253.103.2:3345 com cliente temporario antes de liberar. |
| **Hermes** | Nada muda no Hermes: o cliente `netvision-vnt` ja usa o mesmo token (`MCP_NETVISION_VNT_API_KEY` no env do Hermes, interpolado em `config.yaml`); ao ampliar o perfil do cliente `hermes` para `diagnostico+ssh_readonly`, o Hermes passa a ver `ssh_read_host` no proximo `tools/list`. Alterar skill/config do Hermes exige aprovacao especifica. |

## 8. Testes previstos (resumo)

- API/MCP: suite completa do commit oficial + `tools/list` (65 = 64 VNT + `ssh_read_host`) + diff de contrato das 64 existentes; typecheck/build.
- Banco: copia de schema + 22 migrations + `prisma migrate diff` sem diferencas; contagens preservadas.
- Gateway: unitarios (`tools/mcp-gateway/test_gateway.py`) + validacao viva com cliente temporario (34 tools, 0 proibida, `command` extra, bloqueios, rajada, PING, concorrencia 2, `SSH_BUSY`); token do `hermes` inalterado.
- SSH VNT: precheck 422 sem SSH; matriz 17 ops nos 5 hosts alcancaveis; classificacao por modelo/firmware; negativos (MCP/API/gateway); `ssh readonly read`/`refused` no journal sem leitura indevida.
- Operacional: 11 SNMP, coleta 60 s, Zabbix, Web responsiva, memoria/RSS, disco, WAL, logs, `NRestarts`.
- RBAC: `svc-mcp-operator` OPERATOR sem 403; `admin`/`noc` intactos; VIEWER 403 em `ssh_read_host`.

## 9. Gates e decisoes pendentes

| Gate | Conteudo | Status |
| --- | --- | --- |
| **V1** | Aprovacao do commit-alvo/plano (Opcao A x B), paridade funcional VNT x consolidado, ajuste de catalogo S5732/S5700/NE40 no repo oficial + testes | PENDENTE (trabalho offline) |
| **V2** | Backup independente verificado (dump do banco 33 GB + copias + rollback escrito + espaco confirmado) | PENDENTE |
| **V3** | **Aprovacao especifica do usuario para publicar na VNT** e janela de baixo trafego | PENDENTE |
| **V4** | Publicacao + gateway v4 (34 tools ao Hermes) + homologacao real SSH dos 5 hosts alcancaveis | decorre de V3 |
| **V5** | Validacao final pelo mesmo endpoint/perfil do Hermes; documentacao, evidencias e limpeza | decorre de V4 |

**Decisoes pendentes:** (1) Opcao A (convergir API+MCP para o consolidado oficial, recomendada) ou Opcao B (backport cirurgico); (2) commit-alvo e necessidade de ajuste previo do catalogo para S5732/S5700/NE40; (3) janela; (4) destino do dump caso o tamanho comprimido nao caiba nos 40 GB livres; (5) exposicao de `ssh_read_host` ao Hermes da VNT (mesmo token, perfil ampliado) apos homologacao.

## 10. Evidencias e limitacoes

- Coleta somente leitura por SSH (`guilherme` + `sudo -S`, sem alterar nada) e gateway MCP da VNT via cliente Hermes; credenciais nunca impressas; scripts temporarios em `/tmp` removidos ao final.
- Limitacoes: `gateway.json` lido como root (somente estrutura/perfis/clientes, sem hashes de token); versao RouterOS dos 4 MikroTik nao coletada (SSH desligado); `initialize` nao identifica release; paridade funcional VNT x consolidado de API/Web ainda a validar no Gate V1; dump de 33 GB nao executado (somente leitura).
- Documentos relacionados: [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md), [`SSH_READONLY_MCP.md`](./SSH_READONLY_MCP.md), [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md), [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md), [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md).
