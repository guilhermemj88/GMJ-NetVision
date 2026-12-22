# Catalogo MCP GMJ-NetVision — 66 ferramentas no codigo-fonte (65 publicadas + `resolve_circuit` local)

**Data:** 2026-12-21
**Escopo:** consolidacao do MCP de producao da IMPLANTAR (`mcp-pppoe-online-20261213` + patch `ssh_read_host` = 65 tools) para o codigo-fonte oficial em `tools/mcp-netvision/`. Nenhuma publicacao, migration ou alteracao de equipamento foi feita nesta etapa. **Atualizacao 2026-12-22:** o codigo-fonte ganhou `resolve_circuit` (**66** ferramentas; NAO publicada), ver `docs/SSH_READONLY_MCP.md` §12.4 e `docs/PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md`.

## 1. Resultado da consolidacao

Antes, o MCP publicado era um **bundle acumulado** que nao podia ser reproduzido pelo build da branch: `dist/server.js` de producao continha 45 KB de codigo sem correspondencia integral em TypeScript, `engineering-tools.js` so existia em uma branch de feature e `ssh_read_host` era injetado por `scripts/patch-ssh-readonly.cjs`.

Agora o build normal (`npm run build` em `tools/mcp-netvision`, que roda `tsc` + `scripts/copy-assets.cjs`) produz **as 65 ferramentas** sem nenhum patch manual:

| Arquivo-fonte | Conteudo | Ferramentas |
| --- | --- | --- |
| `src/server.ts` | servidor consolidado (base do bundle de producao pre-ssh + `ssh_read_host` + helpers exportados + schema estrito) | 34 |
| `src/engineering-tools.js` (+ `.d.ts`, copiado para `dist/` por `scripts/copy-assets.cjs`) | ferramentas de engenharia somente leitura registradas por `reg(...)` | 23 |
| `src/vsi-tools.ts` | `registerVsiMcpTools` (VSI/MPLS via `POST /api/vsi-mcp/tools/:tool`) | 8 |
| **Total** | | **65** |

Outros arquivos consolidados: `src/ssh-interface-brief.ts`, `src/interface-brief-parser.ts` (de `feature/mcp-interface-brief-ssh`), `src/engineering-tools.test.js`, `src/interface-brief.test.ts`, `src/ssh-readonly-strict.test.ts`.
Dependencias fixadas nas mesmas versoes do bundle publicado: `@modelcontextprotocol/sdk 1.30.0`, `zod 3.25.76`, `pg ^8.23.1`, `ssh2 ^1.17.0`.
`src/vsi-dedicated.ts` foi alinhado (`StreamableHTTPServerTransport({ sessionIdGenerator: undefined })`) para ficar byte a byte igual ao bundle publicado.

### 1.1 Comparacao `tools/list`: MCP publicado x build oficial

| Item | Publicado (`mcp-pppoe-online-20261213` + patch) | Build oficial (`npm run build`) | Resultado |
| --- | --- | --- | --- |
| Quantidade de ferramentas | 65 | 65 | igual |
| Nomes (`onlyProd` / `onlyLocal`) | — | `[]` / `[]` | igual |
| Titulos, descricoes e annotations (`readOnlyHint`/`destructiveHint`) | — | diff por campo: `{}` | identico |
| `inputSchema` (propriedades, tipos, enums, defaults, obrigatorios) | — | diff = 0 | identico |
| `ssh_read_host` | schema sem `.strict()` (campo extra `command` era descartado em silencio) | `.strict()` (campo extra `command` **rejeitado antes** de qualquer chamada a API/SSH) | unica diferenca intencional |
| `dist/*.js` | 10 arquivos | 10 arquivos | 9 identicos (byte a byte ou so CRLF); `server.js` difere apenas pelo patch consolidado |

Evidencia reproduzivel: `npm run build` + servidor local apontando para API falsa; `tools/list` comparado JSON a JSON com o `tools/list` capturado de producao (script de comparacao em sessao; resultado `local tools 65 / prod 65 / onlyProd [] / onlyLocal [] / diff count 0`).

## 2. Inventario das 65 ferramentas

Legenda: `*` = parametro obrigatorio; `=valor` = default do schema. A coluna "Papel minimo" descreve o que a rota/guarda da API exige hoje; a coluna "Exposicao AION/HERMES" e a recomendacao para o gateway somente leitura (o `gateway.json` de producao **nao** foi alterado nesta etapa).

Contagem por grupo: 15 desenvolvimento/admin + 8 disparo de coleta/escrita + 10 operacionais somente leitura + 1 `ssh_read_host` + 1 `resolve_circuit` (local, nao publicado) + 23 engenharia somente leitura + 8 VSI = **66**. A publicacao do MCP de 65 tools permanece inalterada ate aprovacao.

## 1. Desenvolvimento / administracao do servidor (15)

Ferramentas que rodam git/npm/prisma/systemd no proprio servidor do MCP. **Nunca** devem ser expostas ao gateway operacional.

| Ferramenta | Entrada (schema MCP) | Contrato / efeito | Papel minimo | Exposicao AION/HERMES | Testes |
|---|---|---|---|---|---|
| `repo_status` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `repo_diff` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `repo_read_file` | `path*`:string | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `repo_write_file` | `path*`:string, `content*`:string | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `repo_search` | `query*`:string | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `run_lint` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `run_typecheck` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `run_tests` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `run_build` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `env_status` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `prisma_migrate_status` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `prisma_migrate_deploy` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `api_health` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `service_status` | — | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |
| `service_logs` | `service*`:string, `lines`:integer=100 | executa comando local no host do MCP (git/npm/prisma/systemd) | ADMIN (fora do MCP operacional) | não expor | sem teste específico |

## 2. Disparo de coleta / escrita de estado (8)

Ferramentas que disparam SNMP/SSH/descoberta ou gravam no banco (apesar de nao haver guarda de papel ADMIN na maioria das rotas). **Nao** entram em perfil somente leitura.

| Ferramenta | Entrada (schema MCP) | Contrato / efeito | Papel minimo | Exposicao AION/HERMES | Testes |
|---|---|---|---|---|---|
| `test_host_snmp` | `hostId*`:string | POST /api/hosts/:hostId/test/snmp — abre sessão SNMP no equipamento | autenticado | não expor | sem teste específico |
| `discover_interfaces` | `hostId*`:string | POST /api/hosts/:hostId/interfaces/discover — grava interfaces | autenticado | não expor | sem teste específico |
| `poll_host` | `hostId*`:string | POST /api/hosts/:hostId/poll — força polling SNMP/óptico fora do ciclo | autenticado | não expor | sem teste específico |
| `discover_lldp_topology` | `mapId*`:string, `deepValidation`:boolean | POST /api/topology/lldp/discover — dispara coleta LLDP e grava preview | autenticado (sem guarda de papel na rota) | não expor | sem teste específico |
| `preview_lldp_topology` | `previewId*`:string | POST /api/topology/lldp/preview — lê preview LLDP armazenado | autenticado | não expor (acoplado ao fluxo de apply) | sem teste específico |
| `apply_lldp_topology` | `previewId*`:string, `mapId*`:string, `selections*`:object[] | POST /api/topology/lldp/apply — GRAVA topologia (links) no banco | autenticado | não expor | sem teste específico |
| `discover_bgp` | `hostId*`:string | POST /api/hosts/:hostId/bgp/discover — coleta BGP por SSH e grava | autenticado | não expor | sem teste específico |
| `set_bgp_monitoring` | `hostId*`:string, `enabled*`:boolean | PATCH /api/hosts/:hostId (bgpMonitoringEnabled) + POST /api/vsi-mcp/tools/:tool | autenticado | não expor | sem teste específico |

## 3. Operacionais somente leitura (10)

Leitura operacional. `ssh_read_host` e `get_interface_brief_ssh` abrem SSH somente leitura; os demais leem dados ja coletados.

| Ferramenta | Entrada (schema MCP) | Contrato / efeito | Papel minimo | Exposicao AION/HERMES | Testes |
|---|---|---|---|---|---|
| `list_hosts` | `q`:string, `source`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `get_host` | `hostId*`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `list_interfaces` | `hostId*`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `get_interface` | `interfaceId*`:string, `hostId`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `get_interface_metrics` | `interfaceId*`:string, `period`:string=1h | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `list_bgp_peers` | `deviceId`:string, `q`:string, `state`:string, `family`:string=ALL, `scope`:string=MONITORED | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | parcial em src/server.test.ts |
| `get_bgp_peer` | `peerId*`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | parcial em src/server.test.ts |
| `get_bgp_peer_history` | `peerId*`:string, `period`:string=1h | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | parcial em src/server.test.ts |
| `get_pppoe_online` | `q`:string, `vendor`:string, `site`:string, `source`:string | GET — leitura de dados armazenados (API) | autenticado | expor em perfil somente leitura | sem teste específico |
| `ssh_read_host` | `hostId*`:string, `operation*`:string, `interfaceName`:string, `target`:string, `prefix`:string, `count`:integer, `maxHops`:integer, `lines`:integer, `source`:string, `routingInstance`:string (Junos) | POST /api/hosts/:hostId/ssh/read — 17 operacoes read-only por allowlist (Huawei VRP/Junos/RouterOS) | ADMIN ou OPERATOR (viewer recusado na rota) | expor em perfil restrito `ssh_readonly` (proposta) | src/server.test.ts + src/ssh-readonly-strict.test.ts + API ssh-readonly-*.test.ts |
| `resolve_circuit` v2 (2026-12-22, NAO publicada) | `query`:string, `peerAddress`:string, `deviceId`:string, `family`:`IPV4`\|`IPV6`, `cacheSeconds`:0..3600 (ao menos `query` ou `peerAddress`; schema `.strict()`) | POST /api/circuits/resolve ? SOMENTE LEITURA, SEM SSH (PostgreSQL + cache + SNMP read-only IP-MIB/IPV6-MIB/`jnxBgpM2PeerState`, teto 20 walks); `RESOLVED`/`MULTIPLE_CIRCUITS`/`AMBIGUOUS`/`INCOMPLETE`/`NOT_FOUND`/`STALE`; unidade logica != VLAN; banda contratada sempre `UNKNOWN`; `answer.recommendedTest` para chamada explicita a `ssh_read_host` | ADMIN ou OPERATOR (VIEWER -> 403) | expor somente a perfil de leitura com aprovacao; nunca libera SSH | src/ssh-readonly-strict.test.ts, src/server.test.ts, circuit-resolver-routes.test.ts, application/circuit-resolver-service.test.ts |

## 4. Engenharia somente leitura (23)

Todas registradas por `reg(...)` em `src/engineering-tools.js`; somente GETs de leitura.

| Ferramenta | Entrada (schema MCP) | Contrato / efeito | Papel minimo | Exposicao AION/HERMES | Testes |
|---|---|---|---|---|---|
| `list_maps` | — | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_map` | `mapId*`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_map_nodes` | `mapId*`:string, `q`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_map_links` | `mapId*`:string, `deviceId`:string, `discoverySource`:string, `status`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_lldp_neighbors` | `q`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `search_interfaces` | `q*`:string, `limit`:integer=20, `offset`:integer=0 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_bgp_summary` | `scope`:string=MONITORED, `family`:string=ALL | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_host_mpls` | `hostId*`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_host_vsis` | `hostId*`:string, `status`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_host_vsi` | `hostId*`:string, `vsi*`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_host_pseudowires` | `hostId*`:string, `vsi`:string, `onlyDown`:boolean=False | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_host_pseudowire` | `hostId*`:string, `pw*`:string, `vsi`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_host_mpls_events` | `hostId*`:string, `limit`:integer=50 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_active_alarms` | `deviceId`:string, `interfaceId`:string, `severity`:any, `type`:any, `from`:string, `to`:string, `limit`:integer=100, `offset`:integer=0 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_alarm` | `alarmId*`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_alarm_history` | `deviceId`:string, `interfaceId`:string, `severity`:any, `type`:any, `from`:string, `to`:string, `resolvedOnly`:boolean=False, `limit`:integer=100, `offset`:integer=0 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_alert_events` | `state`:string, `category`:string, `types`:string[], `severities`:string[], `period`:string, `search`:string, `deviceId`:string, `interfaceId`:string, `limit`:integer=50, `offset`:integer=0 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_alert_summary` | — | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_alarm_rules` | `type`:string, `enabledOnly`:boolean=False | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `list_interface_error_events` | `type`:string, `deviceId`:string, `interfaceId`:string, `active`:boolean, `limit`:integer=50 | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_interface_counters` | `hostId*`:string, `interfaceId*`:string | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_interface_optical_history` | `interfaceId*`:string, `period`:string=24h | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |
| `get_interface_metrics_range` | `interfaceId*`:string, `period`:string=30d | GET /api/... — leitura de dados armazenados (mapas, LLDP, MPLS/VSI, alarmes, contadores, histórico) | autenticado | expor em perfil somente leitura | src/engineering-tools.test.js |

## 5. VSI / MPLS MCP dedicado (8)

Registradas por `registerVsiMcpTools` (`src/vsi-tools.ts`) contra `POST /api/vsi-mcp/tools/:tool`; o guarda `vsiOperationalRoleGuard` exige conta OPERATOR para chamadas LIVE.

| Ferramenta | Entrada (schema MCP) | Contrato / efeito | Papel minimo | Exposicao AION/HERMES | Testes |
|---|---|---|---|---|---|
| `list_vsi` | `hostId*`:string, `source`:string=PERSISTED, `q`:string, `state`:string, `limit`:integer=50, `approvalId`:string, `probe`:string=LIST, `homologation`:boolean=False | POST /api/vsi-mcp/tools/:tool — leitura armazenada; abre SSH so com source=LIVE/approvalId | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura | src/vsi-dedicated.test.ts |
| `get_vsi_details` | `hostId*`:string, `vsiName*`:string, `source`:string=PERSISTED, `approvalId`:string | POST /api/vsi-mcp/tools/:tool — leitura armazenada; abre SSH so com source=LIVE/approvalId | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura | src/vsi-dedicated.test.ts |
| `get_vsi_ac_bindings` | `hostId*`:string, `vsiName*`:string, `source`:string=PERSISTED, `approvalId`:string | POST /api/vsi-mcp/tools/:tool — leitura armazenada; abre SSH so com source=LIVE/approvalId | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura | src/vsi-dedicated.test.ts |
| `get_vsi_pseudowires` | `hostId*`:string, `vsiName*`:string, `source`:string=PERSISTED, `approvalId`:string | POST /api/vsi-mcp/tools/:tool — leitura armazenada; abre SSH so com source=LIVE/approvalId | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura | src/vsi-dedicated.test.ts |
| `get_vsi_mac_table` | `hostId*`:string, `vsiName*`:string, `approvalId*`:string, `homologation`:boolean=False, `maxEntries`:integer=200 | POST /api/vsi-mcp/tools/:tool — SEMPRE abre SSH (LIVE) no equipamento | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura (LIVE — revisar) | src/vsi-dedicated.test.ts |
| `get_vsi_vlan_encapsulation` | `hostId*`:string, `vsiName*`:string, `approvalId*`:string, `interfaces`:string[], `vlanId`:integer, `carrierInterfaces`:string[], `homologation`:boolean=False | POST /api/vsi-mcp/tools/:tool — SEMPRE abre SSH (LIVE) no equipamento | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura (LIVE — revisar) | src/vsi-dedicated.test.ts |
| `diagnose_vsi` | `hostId*`:string, `vsiName*`:string, `approvalId*`:string, `includeMac`:boolean=True, `interfaces`:string[], `vlanId`:integer, `carrierInterfaces`:string[], `eTrunkIds`:integer[], `homologation`:bo... | POST /api/vsi-mcp/tools/:tool — SEMPRE abre SSH (LIVE) no equipamento | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura (LIVE — revisar) | src/vsi-dedicated.test.ts |
| `compare_vsi_endpoints` | `a*`:object, `b*`:any, `includeMac`:boolean=True, `homologation`:boolean=False | POST /api/vsi-mcp/tools/:tool — SEMPRE abre SSH (LIVE) no equipamento | OPERATOR no guarda do MCP (ADMIN recusado em chamada LIVE) | expor em perfil somente leitura (LIVE — revisar) | src/vsi-dedicated.test.ts |

### 2.1 Notas sobre contratos e riscos

- `ssh_read_host`: 17 operacoes (`VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `INTERFACE_DETAIL`, `OPTICAL_TRANSCEIVERS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `ARP_TABLE`, `MAC_TABLE`, `LLDP_NEIGHBORS`, `LOGS`, `ALARMS`, `VLAN`, `PING`, `TRACEROUTE`), parametros tipados (`interfaceName`, `target`, `prefix`, `count`, `maxHops`, `lines`) e `inputSchema` estrito. O comando executado e sempre o template do backend (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`); o MCP nunca envia texto livre.
- `get_interface_brief_ssh`: execucao unica de `display interface brief` (Huawei VRP) limitada por `NETVISION_INTERFACE_BRIEF_ALLOWED_HOSTS`; ja bloqueado no `mcp_gateway.py` (`BLOCKED`).
- Ferramentas VSI (`get_vsi_*`, `diagnose_vsi`, `compare_vsi_endpoints`): `get_vsi_mac_table`, `get_vsi_vlan_encapsulation`, `diagnose_vsi` e `compare_vsi_endpoints` **sempre** abrem SSH ao vivo (`ALWAYS_LIVE` em `src/vsi-tools.ts`); o guarda `vsiOperationalRoleGuard` (`decideMcpRole`) aceita **somente OPERATOR** e recusa ADMIN (separacao aprovacao x execucao). As demais leem dados armazenados, mas abrem SSH se receberem `source=LIVE` ou `approvalId`.
- Disparo de coleta (grupo 2): `test_host_snmp`, `poll_host`, `discover_interfaces`, `discover_bgp` e `discover_lldp_topology` abrem sessao SNMP/SSH nos equipamentos e gravam no banco; `apply_lldp_topology` **grava** topologia; `set_bgp_monitoring` altera cadastro. Nenhuma delas entra no gateway somente leitura.

## 3. Seguranca, RBAC e conta de servico

### 3.1 Correcao do campo `command` extra

- `src/server.ts`: `SSH_READ_HOST_INPUT_SCHEMA = z.object({...}).strict()` usado em `registerTool("ssh_read_host", ...)`.
- `scripts/patch-ssh-readonly.cjs`: schema do patch tambem emite `.strict()` (para bundles legados, quando houver republicacao aprovada).
- Testes (`src/ssh-readonly-strict.test.ts`): alem do teste unitario do schema, um teste **pelo protocolo MCP real** (Cliente + `InMemoryTransport` contra API HTTP falsa que conta requisicoes) envia `{hostId, operation:"VERSION", command:"system-view"}` e comprova `isError: true` e **zero** requisicoes HTTP/SSH; a chamada valida encaminha exatamente `{"operation":"VERSION"}`.

### 3.2 Auditoria de privilegios das 65 ferramentas

| Categoria | Ferramentas | Precisa de ADMIN? | Observacao |
| --- | --- | --- | --- |
| Desenvolvimento/admin local | 15 (`repo_*`, `run_*`, `env_status`, `prisma_migrate_*`, `api_health`, `service_*`) | Sim, na pratica (executam git/npm/prisma/systemd no servidor com o usuario do servico MCP) | **Nao** dependem de papel na API; devem ficar fora de qualquer conta/gateway operacional |
| Disparo de coleta / escrita | 8 | Nao (rotas exigem apenas sessao autenticada) | Risco: qualquer conta autenticada pode chama-las; por isso o gateway deve manter lista fechada de tools |
| Operacionais somente leitura | 10 | Nao | `ssh_read_host` aceita ADMIN ou OPERATOR e recusa VIEWER |
| Engenharia somente leitura | 23 | Nao | somente GETs |
| VSI (via `/api/vsi-mcp/tools/:tool`) | 8 | **Nao — e ADMIN e recusado em chamadas LIVE** | exige OPERATOR no guarda do MCP; rotas de escrita/aprovacao VSI continuam ADMIN-only na API e nao sao expostas como tools |

Conclusao: **nenhuma das 65 ferramentas exige papel ADMIN**. As rotas ADMIN-only da API (gestao de usuarios, regras de alarme, kill switch de graficos, `PUT /api/hosts/:id/mpls/ssh-fallback`, `POST /api/bgp/peers/:peerId/admin-state`, aprovacao em lote VSI, midia) **nao** possuem ferramenta MCP correspondente.

### 3.3 Situacao atual da conta do MCP (IMPLANTAR, somente leitura)

- `netvision-mcp.service` (porta 3335): `EnvironmentFile=/opt/GMJ-NetVision/.env`, `NETVISION_MCP_USERNAME=admin`; a conta `admin` tem papel **ADMIN** no banco. Senha nao foi lida nem exibida.
- Contas existentes: `admin` (ADMIN), `implantar` (ADMIN), `svc-mcp-vsi` (OPERATOR), `svc-aion-web` (VIEWER, desabilitada), `Engenharia` (VIEWER).
- `svc-mcp-vsi` **nao** pode ser reaproveitada para o MCP geral: ela esta em `VSI_MCP_SERVICE_ACCOUNTS` e o bloqueio central `SERVICE_ACCOUNT_ALLOWED_ROUTES` so libera `/api/auth/*` e `/api/vsi-mcp/*` — `ssh_read_host` e as demais tools herdariam 403.
- O `netvision-mcp-readonly.service` (gateway 3344/3345) usa a conta de sistema `netvision-mcp-gw` (uid 994) apenas como processo; a autenticacao na API e feita pelo upstream 3335.

### 3.4 Proposta de conta de servico dedicada (nao executada)

1. Criar via API (ADMIN): `POST /api/users` com `username: "svc-mcp-operator"`, `role: "OPERATOR"`, senha aleatoria de 32+ caracteres gerada no servidor e gravada apenas em um novo `EnvironmentFile` (`0600`, root) do `netvision-mcp.service`; **nao** reutilizar a senha de `admin` nem de `svc-mcp-vsi`.
2. Trocar `NETVISION_MCP_USERNAME/PASSWORD` no drop-in do servico para `svc-mcp-operator` e reiniciar; manter `admin` intacta (nao remover nem rebaixar).
3. **Nao** incluir `svc-mcp-operator` em `VSI_MCP_SERVICE_ACCOUNTS`/`VSI_MCP_SERVICE_ACCOUNT_IDS` (o bloqueio central bloquearia as 65 tools); a restricao de superficie fica no gateway (`gateway.json`) + no guarda `decideMcpRole` (que ja exige OPERATOR para VSI LIVE).
4. Validar apos a troca: `/api/auth/me` via MCP (`role=OPERATOR`), `tools/list` 65, `ssh_read_host VERSION` em 1 host Huawei S6730, 1 host S6750 (espera 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` em `ARP_TABLE`), 1 chamada VSI armazenada e 1 negativa (`VIEWER`/rota admin) — nenhuma delas altera equipamento.
5. Rollback: restaurar `NETVISION_MCP_USERNAME/PASSWORD` do drop-in anterior e reiniciar `netvision-mcp.service`; desabilitar `svc-mcp-operator` via `PATCH /api/users/:id`.

## 4. Validacao executada nesta etapa

| Suite | Comando | Resultado |
| --- | --- | --- |
| MCP (unit + protocolo + contrato) | `cd tools/mcp-netvision && npm test` | **80/80** (inclui `server.test.ts`, `interface-brief.test.ts`, `engineering-tools.test.js`, `ssh-readonly-strict.test.ts`) |
| MCP build | `cd tools/mcp-netvision && npm run build` | ok; `tools/list` = 65 identico ao publicado (diff 0) |
| API SSH (politica/servico/rotas/identidade) + `credential-governance` | `npx vitest run src/infrastructure/ssh/... src/ssh-readonly-routes.test.ts src/credential-governance.test.ts` | **243/243** |
| API typecheck | `cd apps/api && npx tsc --noEmit` | **0 erros** |
| API completa | `cd apps/api && npx vitest run` | **362 arquivos / 5.733 testes passaram**, 132 skipped (ambiente), 0 falhas |

## 5. Pendencias

- ~~Republicar o MCP/API em producao somente apos aprovacao~~ — **RESOLVIDO na IMPLANTAR em 2026-12-21:** API/MCP `mcp-consolidado-aeb6dd9f` publicados do build oficial (65 tools, `contractDiffs=[]`, `ssh_read_host` `.strict()`, classificacao por plataforma homologada em campo). Nas demais operadoras, republicar somente com aprovacao propria (ITOP: Gate G3).
- `src/server.ts` consolidado usa `// @ts-nocheck` (divida tecnica registrada; o bundle JS legado nao tem tipos). Os modulos novos (`ssh-interface-brief.ts`, `interface-brief-parser.ts`, `device-identity-resolver.ts`, `ssh-readonly-policy.ts`, `ssh-readonly-service.ts`) sao tipados e passam em `tsc`.
- `vsi-dedicated.ts` e executavel separado do MCP dedicado; nao faz parte das 65 tools.
- ~~Ajustar o `gateway.json` (proposta em `docs/SSH_READONLY_MCP.md` §11) apenas quando aprovado~~ — **EXECUTADO na IMPLANTAR em 2026-12-21:** gateway v4 com perfil `ssh_readonly` + `ssh_limits` (limites do §11); `hermes-implantar` = `diagnostico+ssh_readonly` (35 tools); `openai-tunel`/`chatgpt-transicao` sem SSH; ITOP/VNT/SPEEDYWAY pendentes de aprovacao propria.

## 6. Estado apos a publicacao consolidada (IMPLANTAR, 2026-12-21)

- **Publicado:** API e MCP release `mcp-consolidado-aeb6dd9f` (`SOURCE_SHA=aeb6dd9fc3e896c4c80cf31c38bfb917fac6abd9`); 65 tools com `tools/list` identico ao anterior (`names_sha=e04c00a7c68360f5`, `contractDiffs=[]`).
- **Conta ativa do MCP:** `svc-mcp-operator` (OPERATOR), credencial em `/etc/netvision/mcp-operator.env` (`0600 root`); `admin` preservada; 18 chamadas operacionais representativas sem 403 antes da troca.
- **Ferramentas expostas ao cliente Hermes da IMPLANTAR (gateway v4, `diagnostico+ssh_readonly`): 35** = 33 do perfil `diagnostico` (as mesmas da ITOP) + `get_pppoe_online` + `ssh_read_host`. Ferramentas administrativas/dev, disparo/escrita, `get_interface_brief_ssh`, `preview_lldp_topology` e as 8 VSI continuam bloqueadas no gateway.
- **Limites do gateway (`ssh_limits`):** por usuario+host 6/min e rajada 2/10 s; por usuario 20/min e 40/h; SSH simultaneo do cliente 2 (= limite da API) e por host 2; `PING`/`TRACEROUTE` 1/min por host. Recusas: `SSH_RATE_LIMITED_BURST`, `SSH_RATE_LIMITED_PING_TRACEROUTE`, `SSH_BUSY` etc., sem tocar API/SSH.
- **Evidencias:** `docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md` (§8) e backup `/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/homolog/gateway-validation.json`.
- **ITOP:** MCP com 63 tools (sem `ssh_read_host`/`get_pppoe_online`), gateway v3 com 33 tools — ver `DIAGNOSTICO_ITOP_20261221.md` e `PLANO_PUBLICACAO_ITOP.md`.
- **VNT:** MCP principal com **64 tools** (33 + 23 + 8 VSI, sem `ssh_read_host`), gateway v3 com **33 tools** no perfil `diagnostico` (inclui `get_pppoe_online`; nao expoe `get_interface_metrics_range` nem as 8 VSI); consolidado oficial = 64 da VNT + `ssh_read_host` = 65. Ver `DIAGNOSTICO_VNT_SSH_READONLY_20261221.md`.
