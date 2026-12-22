# Plano definitivo de convergência da VNT ao código consolidado oficial

**Data:** 2026-12-22  
**Status:** **PLANO — NADA EXECUTADO** (nenhuma migration, deploy, restart, limpeza, alteração de equipamento ou de outra operadora nesta etapa). Aguarda aprovação dos Gates V1–V3.  
**Base:** estado real da VNT verificado em 2026-12-22 00:12 UTC, após o backport PPPoE `vnt-pppoe-20261221T225530Z`; código oficial `consolidation/graficos-implantar-20261217` em `3410c44b` (inclui `2d5e6d70`, `59daeb0c`, `dc80465b`); [DIAGNOSTICO_VNT_SSH_READONLY_20261221.md](./DIAGNOSTICO_VNT_SSH_READONLY_20261221.md); [PUBLICACAO_PPPOE_VNT_20261221.md](./PUBLICACAO_PPPOE_VNT_20261221.md); [PLANO_PUBLICACAO_ITOP.md](./PLANO_PUBLICACAO_ITOP.md).

> **Atualização 2026-12-22 (backport SSH READ-ONLY preparado, NÃO publicado):** o módulo SSH READ-ONLY (endpoint `POST /api/hosts/:hostId/ssh/read`, `ssh_read_host` no MCP 64→65, gateway v4 33→34 para o Hermes, perfil `ssh_readonly` e `ssh_limits`, conta `svc-mcp-operator` OPERATOR) foi preparado como **backport independente, sem aplicar as 22 migrations pendentes**, em [BACKPORT_SSH_READONLY_VNT_20261222.md](./BACKPORT_SSH_READONLY_VNT_20261222.md) e [deploy/vnt-backport-ssh-readonly/](../deploy/vnt-backport-ssh-readonly/README.md). Na convergência, o catálogo consolidado deve incorporar o ajuste VNT (`HUAWEI_NE40_V800` com óptica permitida e `S5732` em `HUAWEI_S_V200`); o restante deste plano permanece válido e nada foi executado.

## 1. Estado atual da VNT após o backport

| Item | Estado real (2026-12-22 00:12 UTC) |
| --- | --- |
| API ativa | `/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z/dist/server.cjs`, SHA-256 `e2f3867a…b74019`; PID **584506**; `NRestarts=0`; início 22:55:48 UTC; `/health` 200; `/ready` 404 (preexistente) |
| Recursos | RSS **616.964 kB** (~602 MB), CPU 5,1 %; RAM disponível **4,5 GB** de 5,9 GB; swap 258 MB; disco **40 GB livres** (57 % usado) |
| Web/gateway/túnel | Web responsiva VNT `d38617c…` 3000/80 = 200; gateway read-only v3 (`/healthz` `version: "3"`), PID 456786; `netvision-mcp-tunel.socket` em `10.253.103.2:3345` via `wg-hermes`; túnel OpenAI ativo |
| MCP principal | Release `mcp-pppoe-online-20261213` (`dist/server.js` 45.586 B, SHA-256 `53d6c940…`), PID 584508; **64 ferramentas** em `tools/list` real (33 de `server.js` + 23 de engenharia + 8 VSI); **sem** `ssh_read_host`; `get_pppoe_online` presente |
| Gateway/Hermes | Gateway v3, `gateway.json`: perfis `leitura` 8 e `diagnostico` **33**; cliente `hermes` = `diagnostico` → **33 ferramentas** autorizadas; `openai-tunel` ativo (33); `chatgpt-transicao` desativado; `ssh_limits` ausente |
| Banco | `netvision` PostgreSQL 14.25, **33 GB**; **35 migrations aplicadas / 0 pendentes** (última `20261012000000_alarm_rule_managed_key`); `Interface` **14.886** linhas (13.136 linhas **legadas** PPPoE dinâmicas no PostgreSQL + 1.750 preservadas); `n_tup_del=0`; 1 ativa/33 idle |
| PPPoE Online | `RTR-CBF-VNV-NE40-BNG-01` **9.760** e `RTR-CBF-JDM-NE8000-BNG-MPLS-01` **39** às 00:11 UTC, `SNMP_HUAWEI`, `pppUpdatedAt` fresco; MikroTik e demais `pppSupported=false` (indisponibilidade explícita) |
| Configuração VNT | Drop-in do MCP contém `NETVISION_OPERATOR=VNT` e `PPPOE_FRESHNESS_WINDOW_SECONDS=600`; `.env`/API têm `SNMP_POLL_INTERVAL_SECONDS=60` (API sem `NETVISION_OPERATOR`; default do consolidado é `UNKNOWN`); sem `SNMP_POLL_PARALLEL_ENABLED`/`SNMP_POLL_SELECTIVE_ENABLED`; `MITIGATION_MODE` presente; 4 MikroTik com SSH desligado |
| Usuários | `Administrador` (ADMIN) e `Operador Noc` (VIEWER) ativos; não existe conta de serviço OPERATOR própria do MCP; a conta atual do MCP é `admin` (`NETVISION_MCP_USERNAME=admin`) |
| Repositório local da VNT | `/opt/GMJ-NetVision` em `main` antiga com 14 arquivos WIP — **não é fonte de build e não será tocado**; build sai de checkout limpo do commit oficial |

## 2. Correção PPPoE já incorporada à versão consolidada

- `dc80465b` é ancestral de `3410c44b` (`git merge-base --is-ancestor` = verdadeiro); `2d5e6d70` e `59daeb0c` também.
- O código consolidado contém `PppPollingService` escalar (somente SNMP GET direcionado), OID Huawei declarada apenas em `huawei-ne40`/`huawei-ne8000` (`1.3.6.1.4.1.2011.5.2.1.14.1.2.0`), perfil `mikrotik` sem `pppOnlineOid` (PPP total RouterOS não é exposto como PPPoE), `NoSuchObject` → não suportado, zero válido e timeout preservando o último valor via falha.
- O classificador `isDynamicPppoeSessionInterface` e a exclusão pós-WALK estão no consolidado (`snmp-service.ts`, `prisma-host-repository.ts`, `prisma-snmp-collection-repository.ts`, gráficos/busca). O filtro é aplicado depois do WALK/parse; o custo de tráfego/alocação do WALK completo da IF-MIB permanece e é a causa residual de memória documentada em [PUBLICACAO_PPPOE_VNT_20261221.md](./PUBLICACAO_PPPOE_VNT_20261221.md) §5.
- A correção SSH MikroTik (`9123171d`, `4ba8f88e`, `executeExec`/`system identity print`, keepalive desligado) está no consolidado e preservada na VNT.
- **Alvo proposto:** commit oficial **`3410c44b`** (57 migrations; 22 pendentes na VNT) para a publicação da VNT. Se o Gate V1 decidir incorporar primeiro as features ITOP ao mesmo commit oficial, o alvo passa a ter **59 migrations** e a VNT terá **24 pendentes** (22 + 2 ITOP; ver §8).

## 3. Matriz de funcionalidades a incorporar

| Funcionalidade | Implementação no consolidado | Situação inicial proposta na VNT |
| --- | --- | --- |
| `PrismaClient` compartilhado | `apps/api/src/infrastructure/persistence/prisma-client.ts` (singleton; repositórios usam o cliente compartilhado; pools separados só em scripts/observação) | Publicar; reduzir 21+ clientes/pools da linhagem antiga; validar conexões PG e RSS |
| Agendamento SNMP paralelo | `snmp-parallel-poller.ts`, `snmp-poller.ts` selecionado por `SNMP_POLL_PARALLEL_ENABLED` (default `false`) | Código incluído; **flag desligada na primeira ativação** para preservar o poller sequencial VNT; habilitar só em subfase aprovada (Gate V6) |
| Governador global | `snmp-governor.ts` (`SNMP_RATE_LIMIT_ENABLED`, `SNMP_MAX_REQUESTS_PER_SECOND`, `SNMP_MAX_IN_FLIGHT_*`, orçamentos) | Código incluído; manter defaults seguros; sem Fast Observer/arquivo compartilhado na VNT nesta etapa |
| Coleta seletiva configurável | `snmp-selective-poller.ts`, `snmp-collection-service.ts`, rotas `/api/snmp-collection/*`, migration `20261220120000` | Tabelas criadas vazias; `SNMP_POLL_SELECTIVE_ENABLED=false`; **não expandir automaticamente para 60 s** (item 9); configuração só por autorização explícita |
| Interfaces virtuais | migrations `20261216210000` + serviço/scheduler/rotas `/api/virtual-interfaces` | Tabelas vazias; scheduler sem alvos; validar que não gera carga indevida; Web VNT não republicada |
| Dashboards personalizados | `chart_dashboards`/`chart_dashboard_sections` + `chart-dashboards-routes.ts` + `ChartDashboard` | Tabelas vazias; definir `NETVISION_OPERATOR=VNT` na API para isolamento correto (hoje ausente; default `UNKNOWN`); preservar dashboards atuais da Web |
| Exclusão de PPPoE dinâmicas | commits `2d5e6d70`/`59daeb0c`/`dc80465b`; classificador shared; filtros em descoberta, persistência, poll, alarmes, gráficos, busca e coleta seletiva | Já em produção na VNT via backport; consolidar no código oficial |
| Contador agregado PPPoE online | `PppPollingService` + OID Huawei; `get_pppoe_online` no MCP; `PPPOE_FRESHNESS_WINDOW_SECONDS=600` no drop-in VNT | Preservar totais Huawei; MikroTik explicitamente não suportado; nenhuma sessão individual |
| Correção SSH MikroTik | `ssh-client-impl.ts` (`executeExec`), `mikrotik-routeros.ts`, keepalive desligado | Preservar; 4 MikroTik continuam com SSH desligado (não habilitar) |
| SSH READ-ONLY | `ssh-readonly-policy.ts` (17 operações), `ssh-readonly-service.ts`, `ssh-readonly-routes.ts`, `device-identity-resolver.ts` | Publicar API; homologar catálogo específico VNT antes de liberar ao Hermes (S5732/S5700/NE40E-M2K-B; ver §7) |
| MCP consolidado 65 | `tools/mcp-netvision/src` (build normal; 64 da VNT + `ssh_read_host`) | Publicar release própria; `tools/list` 65 = 64 anteriores + `ssh_read_host`; nenhuma tool removida/renomeada |
| Gateway v4 | `tools/mcp-gateway/mcp_gateway.py` (SHA-256 `74bda933…`, `VERSION=4`), multi-perfil, `ssh_readonly`, `ssh_limits`, `BLOCKED` ampliado | Publicar v4 com backup do v3/config; preservar `leitura` 8 e `diagnostico` 33 |
| Perfil operacional Hermes VNT | Cliente existente `hermes` passa de `profile: diagnostico` para `profiles: ["diagnostico","ssh_readonly"]` | **34 ferramentas** (33 atuais + `ssh_read_host`; `list_hosts`/`get_host` já estão nas 33); token atual inalterado; Hermes/config/skill não alterados sem aprovação específica |
| Conta de serviço OPERATOR | Criar `svc-mcp-operator` (papel `OPERATOR`, senha aleatória própria), `/etc/netvision/mcp-operator.env` `0600 root` | Não remover/rebaixar `Administrador`/`Operador Noc`; validar 65 tools e operacionais sem 403; `ssh_read_host` autorizado |

## 4. MCP principal × gateway do Hermes — contagens separadas

| Momento | MCP principal (`tools/list` no 3335) | Gateway/perfil `hermes` (`10.253.103.2:3345`) |
| --- | ---: | ---: |
| VNT hoje (medido em 00:12–00:14 UTC) | **64** (33 `server.js` + 23 engenharia + 8 VSI); sem `ssh_read_host` | **33** (`diagnostico`; `leitura` 8; `openai-tunel` também 33) |
| VNT após convergência | **65** (64 atuais + `ssh_read_host`) | **34** (33 atuais + `ssh_read_host`; união sem duplicar `list_hosts`/`get_host`) |
| IMPLANTAR (referência) | 65 | 35 (`diagnostico` + `get_pppoe_online` + `ssh_read_host`; composição de perfil diferente da VNT) |

- `initialize` continua reportando `0.7.0` (constante do código) em todas as instalações; a versão real é release + SHA-256 + `SOURCE_SHA`/`/healthz` v4.
- O catálogo interno de 65 ferramentas **não** é o catálogo autorizado ao Hermes. O gateway v4 deve continuar bloqueando admin/dev/escrita/VSI dedicadas e `preview_lldp_topology`; a VNT não expõe `get_interface_metrics_range` no gateway hoje e não a adicionará sem aprovação. `search_pppoe_sessions` permanece indisponível.

## 5. Revisão individual das 22 migrations pendentes na VNT

**Contexto VNT:** PostgreSQL 14.25; 35 migrations aplicadas; banco 33 GB (`InterfaceMetricSample` 32 GB / 108,9 M linhas; `Interface` 7,3 MB / 14.886 linhas; `MplsAc` 168 kB / 34; `BgpPeer` 160 kB / 24; `MplsDeviceState` 88 kB / 11; `MplsVsi` 184 kB / 28; `BgpMitigationProfile` 56 kB / 0; tabelas novas ainda ausentes). Todas as 22 são **aditivas** (sem DELETE/UPDATE de dados existentes). Tempos são estimativas para janela ociosa; devem ser medidos em cópia de schema restaurada.

| # | Migration | Finalidade | Tabelas afetadas | Reescrita de dados | Bloqueios previstos | Disco adicional na VNT | Tempo estimado | Compatibilidade com 33 GB | Rollback |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `20261018020000_mitigation_priority_traffic` | Observações de tráfego para prioridade de mitigação | Nova `MitigationTrafficObservation` + 2 índices | Não (tabela nova vazia) | Nenhum lock em tabela existente | ~0 (catálogo; <1 MB) | <1 s | Total | `DROP TABLE`/índices (tabela vazia) |
| 2 | `20261020000000_auto_traffic_direction` | Direção de telemetria por perfil AUTO | Novo tipo `BgpMitigationTrafficDirection`; coluna anulável em `BgpMitigationProfile` | Não (metadados; tabela 56 kB/0 linhas) | `ACCESS EXCLUSIVE` breve em `BgpMitigationProfile` | ~0 | <1 s | Total | Preferir manter coluna na reversão de código (build antigo ignora); `DROP COLUMN`/`DROP TYPE` só com autorização |
| 3 | `20261021000000_auto_mode_exempt` | Exceção manual do modo AUTO | Coluna `autoModeExempt` (`NOT NULL DEFAULT false`) em `BgpMitigationProfile` | Não (PG 11+ metadado) | `ACCESS EXCLUSIVE` breve | ~0 | <1 s | Total | Manter coluna ou `DROP COLUMN` com autorização |
| 4 | `20261022000000_auto_promotion_provenance` | Proveniência de promoção AUTO | Coluna `autoPromotedBySweep` (`NOT NULL DEFAULT false`) em `BgpMitigationProfile` | Não | `ACCESS EXCLUSIVE` breve | ~0 | <1 s | Total | Manter coluna ou `DROP COLUMN` |
| 5 | `20261023000000_mitigation_direction_audit` | Auditoria de direção de mitigação | Nova `MitigationDirectionAudit` + índice | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` (tabela nova) |
| 6 | `20261024000000_mitigation_fast_bridge` | Estado/decision audit do fast bridge | Novas `MitigationFastShadowState`, `MitigationFastDecision` + índices/check | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE`s (novas) |
| 7 | `20261025000000_interface_mitigation_traffic_direction` | Direção de tráfego por interface | Coluna anulável `mitigationTrafficDirection` em `Interface` | Não (metadado; 7,3 MB) | `ACCESS EXCLUSIVE` breve em `Interface` | ~0 | <1 s | Total | Preferir manter coluna; `DROP COLUMN` só com autorização |
| 8 | `20261029090000_auto_lifecycle_durable` | Persistência do ciclo AUTO | Nova `MitigationAutomationRecord` + índice | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` nova |
| 9 | `20261117000000_bgp_peer_local_as` | AS local por peer BGP | Coluna anulável `localAs` em `BgpPeer` (160 kB/24) | Não | `ACCESS EXCLUSIVE` breve | ~0 | <1 s | Total | Manter coluna; rollback BGP usa `bgpLocalAs` do Device; `DROP COLUMN` só com autorização |
| 10 | `20261118150000_mpls_ssh_ldp_discovery` | Descoberta VSI/VPLS/LDP via SSH e estado explícito | Enum `MplsSource` (+`SSH`); novo `MplsDiscoveryState`; 5 colunas em `MplsDeviceState` (88 kB/11); `memberDiscovery` em `MplsVsi` (184 kB/28) | Não (metadados/defaults) | `ALTER TYPE ADD VALUE` + `ACCESS EXCLUSIVE` breve nas duas tabelas pequenas | ~0 | <1 s | Total | Manter tipos/colunas (não há `DROP VALUE`); reversão de código antigo ignora colunas; down destrutivo só com backup/autorização |
| 11 | `20261118160000_mpls_ssh_fallback_optin` | Opt-in do fallback CLI MPLS por equipamento | Coluna `sshFallbackEnabled` (`NOT NULL DEFAULT false`) em `MplsDeviceState` | Não | `ACCESS EXCLUSIVE` breve | ~0 | <1 s | Total | Manter coluna ou `DROP COLUMN` |
| 12 | `20261118170000_mpls_ssh_session_lease` | Orçamento/log de sessões SSH MPLS | Nova `MplsSshSessionLog` + 2 índices | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` nova |
| 13 | `20261118180000_mpls_ssh_fallback_audit` | Auditoria do opt-in do fallback MPLS | Nova `MplsSshFallbackAudit` + 2 índices | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` nova |
| 14 | `20261125000000_snmp_history_trends` | Agregados horários e livro-razão de retenção SNMP | Novas `InterfaceMetricHourly` (FK `Interface`) e `InterfaceMetricRetentionDay` + índice | Não (tabelas novas) | Nenhum lock relevante; FK em `Interface` pequena | ~0 imediato; crescerá só após agregador/histórico | <1 s | Total (não toca 108,9 M agora) | `DROP TABLE`s novas; **não** alterar retenção |
| 15 | `20261201120000_juniper_ddos_mitigation_monitor` | Monitor de mitigação DDoS Juniper | Enum `AlarmType` (+valor); novas `JuniperDdosMitigationState`, `Event`, `Notification`, `MonitorControl` + índices | Não | `ALTER TYPE ADD VALUE`; nenhum em existentes; feature dormente (sem Juniper na VNT) | ~0 | <1 s | Total | Manter valor de enum; `DROP TABLE`s novas se necessário |
| 16 | `20261213120000_chart_dashboards` | Dashboards personalizados (definição declarativa) | Novo tipo `ChartDashboardVisibility`; nova `ChartDashboard` + 3 índices + FK `User` (`ON DELETE SET NULL`) | Não | Criação nova; FK curta em `User` | ~0 | <1 s | Total | `DROP TABLE`/type (script `apps/api/prisma/rollback/20261213120000_chart_dashboards.down.sql`; apaga dashboards novos — só com autorização) |
| 17 | `20261216190000_chart_dashboard_sections` | Seções dos dashboards V2 | Nova `ChartDashboardSection` + 2 índices + FK `ChartDashboard` | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` (script down existente; só com autorização) |
| 18 | `20261216210000_virtual_interfaces` | Interfaces virtuais: definição, revisões, amostras, agregados e backfill | Novas `VirtualInterface`, `VirtualInterfaceRevision`, `VirtualInterfaceSample`, `VirtualInterfaceHourly`, `VirtualInterfaceBackfillJob` + índices/FKs | Não | Nenhum em existentes | ~0 imediato; volume futuro só se configurar interfaces virtuais | <1 s | Total (tabelas novas vazias) | `DROP TABLE`s novas (nenhum dado VNT); não apagar histórico existente |
| 19 | `20261217180000_ifindex_bigint` | `ifIndex` BIGINT para valores unsigned > INT4 | `Interface`, `MplsAc`, `MitigationTrafficObservation` (coluna `ifIndex`) | **Sim** nessas 3 tabelas; na VNT: `Interface` 7,3 MB + `MplsAc` 168 kB + `MitigationTrafficObservation` **vazia** (criada na #1) | `ACCESS EXCLUSIVE` durante reescrita; bloquear leituras/escritas brevemente; validar ausência de transações longas | Temporário ~10–20 MB; WAL pequeno | ~1–3 s na VNT (não os ~7 M de linhas da IMPLANTAR) | Total; `ifIndex` VNT atual 1..16.072.883 e MplsAc 33..360 (0 valores >INT4) | Manter BIGINT na reversão de código se compatível; reversão para INTEGER só com backup e se nenhum valor >INT4 (hoje seguro) |
| 20 | `20261217193000_snmp_host_lease` | Lease PostgreSQL por host para poller paralelo | Nova `SnmpHostLease` + índice | Não | Nenhum em existentes | ~0 | <1 s | Total | `DROP TABLE` nova |
| 21 | `20261218120000_snmp_counter_integrity` | Proveniência/quarentena de contadores + backup de agregados + auditoria de recuperação | 4 colunas anuláveis em `InterfaceMetricSample` (32 GB/108,9 M); novas `InterfaceMetricHourlyBackup`, `SnmpRecoveryRun` | **Não** (PG 11+ `ADD COLUMN` anulável sem default é metadado; não reescreve 32 GB) | `ACCESS EXCLUSIVE` breve em `InterfaceMetricSample`; risco é esperar lock de consulta/mapa longa; executar em janela ociosa e verificar `pg_stat_activity`/`pg_locks` | ~0 de dados; catálogo/estatísticas; WAL mínimo | Subsegundo a poucos segundos se o lock for obtido; pode esperar se houver consulta longa | Compatível; não muda dados existentes; novas colunas ficam NULL e são preenchidas só por coletas novas | Manter colunas (build antigo ignora); `DROP COLUMN` é metadado, mas perde proveniência de novas amostras; não fazer sem backup/autorização |
| 22 | `20261220120000_snmp_selective_collection` | Configuração de coleta seletiva (global/equipamento/interface) | Novas `SnmpCollectionSetting`, `SnmpCollectionDevicePolicy`, `SnmpCollectionInterfacePolicy` + índices + FKs `Device`/`Interface` | Não | Nenhum lock relevante; FKs em tabelas pequenas | ~0 | <1 s | Total (tabelas vazias; flag desligada) | `DROP TABLE`s novas; **não** ativar coleta seletiva/60 s automaticamente |

**Resumo das 22:** nenhuma remove/renomeia dados; somente a #19 reescreve tabelas (pequenas na VNT: ~7,5 MB no total, pois `MitigationTrafficObservation` está vazia); a #21 altera a maior tabela, mas apenas metadados de 4 colunas anuláveis, sem reescrita. Estimativa total do `prisma migrate deploy` em janela ociosa: **<30–60 s** (medir na cópia restaurada), com WAL adicional pequeno e disco adicional desprezível; o backup completo (33 GB) não deve residir no mesmo disco.

> **Se o commit oficial incorporar as features ITOP antes da VNT (59 migrations; 24 pendentes):** acrescentar `20261022000000_bgp_peer_local_as` (marcador de compatibilidade para a migration duplicada; ver §8; na VNT não deve executar um segundo `ADD COLUMN`) e `20261118000000_bgp_transit_discovery_source` (`ALTER TYPE "DiscoverySource" ADD VALUE IF NOT EXISTS 'BGP_TRANSIT'`, <1 s, sem reescrita). Total estimado continua <60 s.

## 6. Backup verificável, restauração e rollback

### 6.1 Backup (destino externo obrigatório para restauração completa)

- **Não executar nesta etapa.** Na janela aprovada (Gate V2), criar backup independente em destino **externo** aprovado (NAS/SFTP/host de recuperação), com criptografia/ACL restrita; não usar o disco de 40 GB livres para armazenar o dump completo nem apagar backups existentes (`/opt/GMJ-NetVision-backups` já tem 3,3 GB).
- Motivo do destino externo: banco 33 GB; o dump comprimido deve ser medido, mas a **restauração completa** exige espaço para dados + índices/overhead (>40 GB livres atuais), portanto não cabe com segurança no mesmo servidor.
- Conteúdo mínimo do backup: `pg_dump -Fc -Z6 netvision` + `pg_dumpall --globals-only`; `pg_restore --list`; SHA-256 dos arquivos; cópia de `.env` (600, protegida), releases ativas (`vnt-pppoe-20261221T225530Z`, MCP `mcp-pppoe-online-20261213`), drop-ins systemd, `gateway.json` e `mcp_gateway.py` v3, `_prisma_migrations` CSV, contagens de `Interface`/amostras/PPP, hashes dos bundles; `README-rollback.txt`. Nunca expor segredos em logs/documentos.
- Verificação: `sha256sum` no destino e na origem; `pg_restore --list`; `pg_restore` em banco temporário **externo** com PostgreSQL 14.x (mesma major da VNT), conferir `_prisma_migrations` (35), contagens e `prisma migrate status`; validar `prisma migrate deploy` das 22 (ou 24) na cópia restaurada; remover apenas o banco temporário após evidência registrada (sem criar laboratório novo).
- Backup leve adicional do estado atual já existente (`vnt-pppoe-20261221T225319Z`, 5,1 MB + evidência de 60 min) permanece preservado.
- **Procedimento previsto (não executado agora; destino externo aprovado, diretório `0700 root`):**
  1. Conferir `df -h`, `pg_stat_activity` (sem transações longas), WAL e hash da release ativa; registrar baseline.
  2. `pg_dump -Fc -Z6 -d netvision -f <externo>/netvision-<UTC>.dump` (snapshot consistente) e `pg_dumpall --globals-only -f <externo>/globals-<UTC>.sql`; copiar `.env`, drop-ins, releases, `gateway.json`, `mcp_gateway.py` v3, `_prisma_migrations` CSV e contagens em tarball protegido; não deixar cópia do dump no disco de 40 GB da VNT.
  3. `pg_restore --list <dump>` e `sha256sum` origem × destino; registrar tamanhos e hashes; validar que o arquivo externo é legível.
  4. Ensaio de restauração em PostgreSQL 14.x externo: criar banco temporário, `pg_restore -Fc -d <temp> --no-owner <dump>`, conferir `_prisma_migrations` (35), contagens (`Interface` 14.886, `Device` 11, `InterfaceMetricSample` etc.) e executar `prisma migrate status`/`deploy` das 22 (ou 24) na cópia; comparar schema com `prisma migrate diff`; remover somente o banco temporário ao final e guardar evidência.
  5. Só então liberar Gate V2; o rollback de aplicação usa releases/drop-ins antigos preservados, sem tocar no dump; o restore completo fica reservado a falha crítica.

### 6.2 Rollback

- **Padrão (aplicação):** manter as 22 migrations aditivas no banco (o código anterior ignora tabelas/colunas novas); restaurar drop-in da API para `vnt-pppoe-20261221T225530Z`, drop-in do MCP para `mcp-pppoe-online-20261213` (credencial anterior), `mcp_gateway.py` v3 e `gateway.json` v3; `systemctl daemon-reload`/restart API/MCP/gateway; validar `/health`, Web, MCP 64, gateway 33, 11 SNMP, PPPoE. Testar previamente em cópia restaurada a compatibilidade do binário antigo com `ifIndex BIGINT`; se houver incompatibilidade, usar rollback de banco.
- **Rollback de banco (excepcional):** somente com falha crítica de dados/esquema; parar API/MCP/túnel, restaurar dump externo verificado para `netvision` (ou banco novo + troca de `DATABASE_URL`), restaurar papéis/globais, validar contagens e migrations 35; nunca executar `DELETE`/`DROP`/`TRUNCATE` de histórico.
- **Gatilhos:** API não saudável/OOM/restarts repetidos; Web responsiva quebrada; polling SNMP parado ou perda de equipamentos; MCP ≠65/contas sem acesso; gateway expondo ferramenta administrativa ou ≠34 para Hermes; SSH com erro de implementação/regressão; crescimento anormal de disco/WAL/RAM. Registrar hora, evidência e decisão.

## 7. Fases, Gates e homologação

| Fase | Conteúdo | Gate de saída |
| --- | --- | --- |
| V0 — Offline | Build API/MCP do commit `3410c44b` (ou combinado aprovado), hash/SOURCE_SHA; `tools/list` 65; diff de contrato 64; rotas/contratos usados pela Web responsiva VNT; testes API/MCP/Shared/typecheck; catálogo SSH VNT; migrations em cópia restaurada; compatibilidade do binário antigo | **V1** aprovação de commit/alvo, paridade e diff de schema |
| V1 — Janela/backup | Baseline (units, PIDs, `/health`, Web, 11 SNMP, SSH 5/2/4, usuários, migrations, tamanho/RAM/WAL); backup externo verificado; releases candidatas criadas ao lado das atuais; rollback escrito | **V2** backup verificado + rollback aprovado |
| V2 — Migrations | Parar API/MCP (e túnel dependente) na janela; `prisma migrate deploy` 35→57 (ou 59); conferir `_prisma_migrations`, tabelas novas vazias, contagens, `n_tup_del=0`, locks/WAL; abortar em lock/timeout | Janela |
| V3 — API consolidada | Ativar drop-in limpo para release nova com `EnvironmentFile=/opt/GMJ-NetVision/.env`, `NETVISION_OPERATOR=VNT`, `SNMP_POLL_INTERVAL_SECONDS=60`, `SNMP_POLL_PARALLEL_ENABLED=false`, `SNMP_POLL_SELECTIVE_ENABLED=false`; restart; validar `/health` 200, `/ready` ready, Web 200, 11 SNMP, PPPoE, logs >=50 = 0 | **V3** |
| V4 — MCP 65 + conta OPERATOR | Criar `svc-mcp-operator` (OPERATOR) via API/admin local; `/etc/netvision/mcp-operator.env` 0600 root; publicar MCP consolidado com drop-in `EnvironmentFile` + `NETVISION_OPERATOR=VNT` + `PPPOE_FRESHNESS_WINDOW_SECONDS=600`; restart; `tools/list` real 65; validar operacionais sem 403 e `admin`/`Operador Noc` intactos | **V4** |
| V5 — Gateway v4 | Backup v3/config; publicar `mcp_gateway.py` v4; configurar `profiles.ssh_readonly` e `ssh_limits` §11; manter `diagnostico` 33; `hermes` → `profiles:["diagnostico","ssh_readonly"]` (token atual); verificar `/healthz` v4, 34 tools ao Hermes, bloqueios admin/dev/escrita/VSI/`preview_lldp_topology`, limites; `openai-tunel`/`chatgpt-transicao` preservados | **V5** |
| V6 — Homologação Hermes VNT/SSH | Matriz abaixo, via mesmo endpoint `10.253.103.2:3345`/perfil do Hermes; precheck 422 sem SSH; classificação funcional/parcial/não suportado/inacessível/erro; 422 não conta; negativos; nenhuma desconexão/alteração de equipamento | **V6** GO/NO-GO por modelo/família; só então liberar `ssh_read_host` |
| V7 — Estabilização | ≥60 min pós-janela (ou critério aprovado): units `NRestarts=0`, API/Web/MCP/gateway, 11 SNMP, saúde SSH, amostras novas, 0 amostras dinâmicas, 0 `n_tup_del`, RSS/CPU/RAM/swap/WAL/disco, mapas dashboards Web, logs; documentar e limpar temporários | **V7** final |

### 7.1 Homologação operacional solicitada para o Hermes VNT

| Cenário | Como validar | Critério |
| --- | --- | --- |
| VERSION | `ssh_read_host` operação `VERSION` em `RTR-CBF-JDM-NE8000-BGP-01`, `RTR-CBF-JDM-NE8000-BNG-MPLS-01`, `RTR-CBF-VNV-NE40-BGP-01`, `RTR-CBF-VNV-NE40-BNG-01` e `SW-SPA-SJO-5732-MPLS-01` (sequencial, sem rajadas); verificar `ssh readonly read` no journal e fonte SSH | Resposta correta ou 422 explícito por plataforma; `SW-CBF-VNV-5732-MPLS-01` (auth failed) e `SW-RIO-BAR-5700-AGG-01` (transport failed) apenas reportados; 4 MikroTik SSH desligado não testados |
| Interfaces | Ferramentas armazenadas (`list_interfaces`, `get_interface`, `get_interface_counters`) + `ssh_read_host` `INTERFACES_STATUS`/`INTERFACE_DETAIL` onde suportado | Dados SNMP/banco e SSH com fonte identificada; não atribuir SNMP ao SSH; interfaces dinâmicas PPPoE seguem fora do inventário operacional |
| BGP | `list_bgp_peers`, `get_bgp_peer`, `get_bgp_summary`, `get_bgp_peer_history`; `ssh_read_host` `BGP_PEERS` onde suportado | Fonte por resposta; sem alteração de sessão/rota |
| MPLS/LDP | `get_host_mpls`, `list_host_vsis`, `get_host_vsi`, `list_host_pseudowires`, `list_host_mpls_events`; `ssh_read_host` `MPLS_LDP`/`MPLS_LSP` | Fonte armazenada distinguida de SSH; sem comandos de escrita |
| Potência óptica | `get_interface_optical_history` (stored) + `OPTICAL_TRANSCEIVERS` via SSH **somente onde suportado** | NE8000 V800 e V600 recebem 422 por plataforma (não contar como funcional); S5732/NE40E antigo: validar catálogo antes; não converter SNMP em SSH |
| PPPoE Online | `get_pppoe_online` no gateway (`diagnostico`); conferir `pppSupported`, `pppSource`, `pppUpdatedAt` | NE40-BNG/NE8000-BNG com totais Huawei atualizados; MikroTik/demais indisponibilidade explícita; nenhum valor antigo como atual; `search_pppoe_sessions` ausente |
| Correlação SNMP/SSH | Comparar identidade/modelo/firmware, `INTERFACES_STATUS`/`INTERFACE_DETAIL` com status/contadores SNMP no mesmo host/interface | Divergências reportadas, não mascaradas; cada item com fonte (`SNMP`, `SSH`, `banco`) |
| Diagnóstico por mapa/topologia | `list_maps`, `get_map`, `list_map_nodes`, `list_map_links`, `get_host`, `list_hosts` | Mapa/topologia VNT existentes preservados e coerentes; nenhuma alteração de topologia |

### 7.2 Catálogo SSH VNT — ajuste necessário antes de liberar ao Hermes

- O catálogo consolidado classifica `NE40E-M2K-B` (VRP `V800R011C10SPC100`, em 2 hosts VNT) como `HUAWEI_NE8000_V800` por regex `NE40E`, e `S5732-H24S6Q`/`S5700-28X-LI-AC` como `HUAWEI_GENERIC` (sem bloqueios de capacidade). Na VNT: 2× NE8000 M4 `V800R022`, 2× NE40E-M2K-B `V800R011` (firmware antigo nunca homologado), 2× S5732 `V200R022` (um SSH auth failed, um CONNECTED), 1× S5700 `V200R008` (SSH transport failed), 4× MikroTik SSH DISABLED.
- Antes de expor `ssh_read_host`, o Gate V1/V6 deve: homologar `VERSION` etc. nos 5 hosts alcançáveis; ajustar no repositório oficial o mapeamento/bloqueio fail-closed para `S5732`/`S5700`/`NE40E-M2K-B` conforme evidência real (sem alterar equipamentos); manter 422 para operação não suportada; nunca habilitar SSH em MikroTik. Testes negativos (`command` extra, injeção em `interface`/`target`/`prefix`, operação desconhecida, host inexistente, VIEWER) devem ser rejeitados antes de SSH/API.

### 7.3 Critérios gerais de aceite

- API/MCP: build reprodutível do commit aprovado; `tools/list` principal **65** (64 preservadas + `ssh_read_host`), gateway Hermes **34** (33 preservadas + `ssh_read_host`); zero ferramenta admin/dev/escrita/VSI dedicada no perfil Hermes; `get_interface_metrics_range` não adicionada sem aprovação.
- Dados: 11 SNMP conectados; 0 amostras/linhas PPPoE dinâmicas novas; 13.136 linhas legadas preservadas; 271 ambíguas preservadas; 0 `n_tup_del`; histórico/equipamentos/mapas/dashboards/Web/túneis/credenciais preservados; `search_pppoe_sessions` indisponível; nenhuma alteração de retenção.
- Performance: RSS/CPU/RAM/swap estáveis (sem OOM/restarts), mapas e Web responsivos, WAL/disco sem crescimento anormal; coleta SNMP 60 s preservada; **sem expansão automática da coleta seletiva para 60 s**.
- Segurança: serviço MCP com conta OPERATOR própria; `admin`/VIEWER intactos; nenhuma credencial copiada da IMPLANTAR; gateway v4 com `ssh_limits` e `BLOCKED`; logs sem segredos; auditoria sanitizada.

## 8. Preparação da ITOP (retomada, sem alterar a ITOP)

- Estado registrado em [DIAGNOSTICO_ITOP_20261221.md](./DIAGNOSTICO_ITOP_20261221.md): repo `00d993e` (`feature/vsi-ldp-discovery`), API/Web antigas, MCP principal **63** (sem `ssh_read_host`/`get_pppoe_online`), gateway v3 **33**, `aion-svc` VIEWER, banco `netvision_itop` 5,7 GB com 38 migrations aplicadas, PG 18.7, 8 equipamentos, CCR1072 SSH desligado.
- **Funcionalidades específicas a preservar no merge oficial (Gate G1):** `DiscoverySource.BGP_TRANSIT` e `BgpPeer.discoverySource`; `topology-auto-apply-service` / BGP transit como nós cloud e auto-aplicação de adjacências; parsing de descrição/AS de peers BGP; tratamento de prompts de senha inicial/desconexão SSH; descoberta VSI/VPLS/VPWS/L2VC via CLI Huawei, LDP local ID/remote-peer e estado `MplsDiscoveryState`/`memberDiscovery`; provedor BGP Junos read-only; reconciliar o polling PPPoE Juniper legado com a regra definitiva (sem WALK periódico de sessões; `search_pppoe_sessions` indisponível); preservar topologia de rede e Web ITOP conforme decisão de compatibilidade (Opção A/B em [PLANO_PUBLICACAO_ITOP.md](./PLANO_PUBLICACAO_ITOP.md)).
- **Reconciliação do histórico de migrations:** consolidado 57 dirs = 36 compartilhadas + 21 ausentes na ITOP; ITOP 38 aplicadas = 36 compartilhadas + `20261022000000_bgp_peer_local_as` + `20261118000000_bgp_transit_discovery_source`. Após merge das features ITOP, o repositório oficial fica com **59 migrations**. Estratégia recomendada, validada em cópia restaurada:
  1. Manter `20261117000000_bgp_peer_local_as` como migration canônica (já aplicada na IMPLANTAR; adiciona `localAs`).
  2. Para a duplicata ITOP `20261022000000_bgp_peer_local_as`, manter o nome no histórico, mas tornar o SQL um **marcador de compatibilidade sem efeito** (ou documento de baseline) para que instalações novas/VNT não executem `ADD COLUMN` em duplicidade antes de `20261117000000`; na ITOP ela já está aplicada e `20261117000000` é registrada via `prisma migrate resolve --applied` após conferir a coluna. Testar em cópia restaurada se o Prisma aceita a divergência de checksum da migration já aplicada; se bloquear, usar baseline/resolve documentado (nunca editar `_prisma_migrations` manualmente sem procedimento aprovado).
  3. Manter `20261118000000_bgp_transit_discovery_source` (`ADD VALUE IF NOT EXISTS 'BGP_TRANSIT'`): já aplicada na ITOP; aplicável sem conflito na VNT/IMPLANTAR; atualizar `DiscoverySource` no schema/`packages/shared`.
  4. Aplicar as 20 demais migrations do consolidado ausentes na ITOP; total final ITOP/IMPLANTAR/VNT = **59** migrations aplicadas (VNT: 35 → 59 = 24; ITOP: 38 + 20 + 1 resolve = 59).
- Gates ITOP permanecem **G1** (merge das features ITOP + migrations reconciliadas + diff Web), **G2** (backup próprio/restauração em cópia) e **G3** (aprovação específica). Nada será publicado na ITOP nesta etapa; não copiar IDs, inventário, dashboards, credenciais ou `gateway.json` da IMPLANTAR; preservar `wg-itop`, `netvision-hermes-proxy.socket`, `netvision-mcp-loopback-fw`, `SNMP_POLL_INTERVAL_SECONDS=60`, `OPTICAL_POLL_INTERVAL_SECONDS=300`, `ZABBIX_*`, contas `admin`/`operador`/`aion-svc` e CCR1072 sem SSH. Detalhes atualizados em [PLANO_PUBLICACAO_ITOP.md](./PLANO_PUBLICACAO_ITOP.md).

## 9. Decisões pendentes / aprovação

1. Aprovar o commit-alvo da VNT (`3410c44b` com 22 migrations ou commit oficial combinado com ITOP com 24 migrations).
2. Aprovar o destino externo do backup e o ensaio de restauração (PG 14.x).
3. Aprovar a janela de baixo tráfego e a criação da conta `svc-mcp-operator`.
4. Aprovar a ampliação do perfil do cliente `hermes` da VNT para `diagnostico+ssh_readonly` (34 tools) após homologação SSH; alteração de skill/config do Hermes exige aprovação separada.
5. Aprovar (ou não) a ativação posterior de `SNMP_POLL_PARALLEL_ENABLED` e qualquer configuração de coleta seletiva; **não haverá expansão automática para 60 s**.
6. Aprovar o Gate G1 da ITOP separadamente.

**Nada foi executado nesta etapa:** sem migrations, sem deploy, sem restart de produção, sem alteração de equipamentos, sem laboratórios, sem alteração da `main` e com as 115 alterações do checkout protegido preservadas.
