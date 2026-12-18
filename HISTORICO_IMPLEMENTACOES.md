# HISTORICO_IMPLEMENTACOES.md — evolução cronológica do GMJ-NetVision

Registro consolidado das decisões técnicas, commits, problemas encontrados, correções e evidências. Documentos temáticos trazem o detalhe operacional; este arquivo preserva a linha do tempo.

> Datas em UTC quando aplicável. Commits abreviados referem-se ao repositório oficial `guilhermemj88/GMJ-NetVision`, salvo indicação contrária. A avaliação do piloto SNMP paralelo foi **encerrada antecipadamente em 2026-12-18 12:27 UTC** (janela de ~13 h 58 min) com parecer GO para expansão progressiva em lotes de 4; ver §5.2 e §9.

## 1. Base do produto e módulos anteriores (até 2026-12-13)

- **Arquitetura map-first** com `Map Engine`, `Topology Engine` e `Metric Engine`; inventário global de hosts (`Device`/`HostRecord`) separado de `MapNode`; fontes Zabbix, SNMP e SSH independentes.
- **Ingestão e métricas**: credenciais criptografadas com AES-256-GCM (`CredentialVault`), importação Zabbix, descoberta LLDP SNMP/SSH, polling SNMP IF-MIB, perfis Huawei/Juniper/MikroTik, óptica, MPLS/VSI, BGP, alarmes, ocorrências operacionais, mitigação DDoS/FAST e integração de snapshot/mídia.
- **Migrações iniciais** até `20261201120000_juniper_ddos_mitigation_monitor`; schema Prisma com dezenas de modelos operacionais.
- **Relatórios históricos** na raiz e em `docs/` (AUTO-ALL, DDoS, VSI/MCP, n8n, FAST, F1–F4, Fase 0.1) permanecem como evidência; o estado atual está em [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md).

## 2. Dashboards GRÁFICOS e interfaces virtuais (2026-12-13 a 2026-12-17)

### 2.1 F3c — dashboards avançados

- **Decisão**: dashboards persistentes com definição JSON versionada, seções e painéis; editor com até 64 painéis por dashboard (AION) e capacidade ampliada para dashboards manuais (512 painéis); repetição por variável (`repeat`) para `interface`/`bgpPeer`; 24 h comparativo como recurso genérico do motor de gráficos.
- **Commits base**: `a6efd250` (dashboards V2 com persistência por seções), `33d2499a` (dashboards editáveis V2 e comparação 24 h), `a3…`/`1f5e334c` (correções do validador de conversão), `d5b2e426` (interfaces virtuais com histórico, backfill e conversão assistida).
- **Migrations**: `20261213120000_chart_dashboards`, `20261216190000_chart_dashboard_sections`, `20261216210000_virtual_interfaces`.
- **Limites aprovados**: 512 painéis, 96 seções, 64 KiB por seção, 1 MiB por dashboard, grade até 640 linhas, 60 consultas por pedido, 1000 pontos por série, até 3 consultas simultâneas por cliente no frontend. Limites operacionais do AION (64 painéis / 76 operações por mensagem) foram preservados separadamente.

### 2.2 Interfaces virtuais

- **Entidades**: `VirtualInterface`, `VirtualInterfaceRevision` (composição versionada com `effectiveFrom`), `VirtualInterfaceSample`, `VirtualInterfaceHourly` e `VirtualInterfaceBackfillJob`.
- **Regras**: soma RX/TX dos membros em uma execução por bucket; histórico próprio; backfill automático das últimas 48 h e backfill manual em lotes; alinhamento temporal com tolerância justificada pela cadência real; zero real diferente de ausência de dados; critérios de equivalência **5% médio / 12% por hora** (sem flexibilização).
- **Problema encontrado**: divergência entre `conversion/validate` e `conversion/apply` porque a prévia comparava buckets de ~380 s contra buckets de 60 s da agregação; o `apply` revalidava a virtual em buckets de 600 s. Corrigido em `1f5e334c` com reagrupamento no mesmo bucket do plano de gráfico e extensão da janela de prévia; critérios mantidos.
- **Exceções documentadas**: `SAM24H-SAM02-TOTAL` passa no critério estrito após revalidação; `COMPUTIZE-TOTAL` tinha divergência formal de TX apenas em critério relativo (desvio absoluto máximo ~100,9 bps; equivalência exata nas amostras brutas 56/56) e foi mantida por decisão explícita do responsável, sem afrouxar o limite global.
- **Estado homologado**: 31 interfaces virtuais ativas, 4 arquivadas; `CLIENTES` v30/115 painéis, `UPLINKS BGP` v4/372 painéis; 25 painéis convertidos; cinco candidatos pendentes (`73S-TELECOM-TOTAL`, `ITOP-SETE-LAGOAS-CONFINADO`, `IX-SP-V6-TOTAL`, `MUVVI-TELECOM-TOTAL`, `AGLINK-IP-TOTAL`). Evidências: [`docs/GRAFICOS_OPERACAO.md`](./docs/GRAFICOS_OPERACAO.md), [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md).

### 2.3 Inventário: fantasmas, ifIndex reutilizado e OLT X15

- **Diagnóstico**: 47 interfaces UP sem amostras em 24 h na IMPLANTAR; 43 confirmadas como ausentes em descoberta IF-MIB completa (S6750-MPLS-01 22, F1A-BGP-01 13, 6730-MPLS-01 4, 6730-MPLS-03 1, NE8-IXBR 2, SPO-EQUINIX-6750 1) e marcadas `UNKNOWN`; 8 tinham histórico preservado, 35 nunca amostraram. 4 interfaces da OLT X15 permaneceram UP por falha de SNMP causada por overflow INT4, não por fantasma.
- **Correção `b84e58bc`**: `replaceInterfaces` só reconcilia quando a descoberta é comprovadamente completa (`ifNumber` × ifIndex únicos); interfaces ausentes viram `UNKNOWN` sem `DELETE`; retorno da interface restaura estado; reutilização de `ifIndex` por identidade diferente aposenta a linha antiga com `ifIndex` sintético negativo único, preservando ID/histórico/referências. 81 testes direcionados passaram; publicação na IMPLANTAR e 43 fantasmas reconciliados.
- **Problema OLT**: `ifIndex` GPON acima de INT4 (`4194312192` etc.) era descartado como negativo e quebrava queries Prisma; `ifNumber=72` contra 76 entradas faz a descoberta continuar `complete=false` (sem reconciliação).
- **Correção `e34a0103`**: normalização validada pelo sufixo OID (complemento de dois) e `ifIndex BIGINT` em `Interface`, `MplsAc` e `MitigationTrafficObservation`; migration `20261217180000_ifindex_bigint` aplicada em 2026-12-17 19:37:42 UTC (54 migrations); rollback app-only validado em produção (cliente Prisma antigo lendo BIGINT).
- **Hotfix `178bc5f2`**: Counter64 sentinela `18446744073709551615` (`2^64-1`) em GPON indisponível era maior que int8 e causava HTTP 502 no poll; hotfix descarta valores acima de `9223372036854775807` sem virar zero/tráfego falso. Release final `virtual-ifindex-bigint-r2-178bc5f2`.
- **Validação**: OLT com 76 interfaces (64 GPON; 16 DISABLED sem amostra falsa, 48 com contadores válidos, 12 baixas); rollback app-only exercitado; down SQL nunca executado. Detalhes em [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md).

## 3. Limpeza definitiva (2026-12-17)

- **Problema**: disco em 94% (~4,5 GB livres), com builds/staging antigos em `/root`, releases API/Web não referenciadas e caches.
- **Ação autorizada**: remoção de 20 itens temporários comprovadamente sem dependências ativas, incluindo `/root/netvision-g07b`, `/root/netvision-g07c2`, builds/staging antigos, `/root/netvision-virtual-interfaces`, `/root/.cache` e `/opt/GMJ-NetVision-vsi-rc-minimal`.
- **Resultado**: **4.001.248.131 bytes (~3,8 GiB) recuperados**; disco final **19,19 GB livres (18 GiB; 76% usados)**.
- **Preservados**: backups em `/var/backups/netvision`, releases ativas/rollback, bancos de produção e QA, `/home/guilherme`, histórico, configurações definitivas, `/opt/netvision-snapshot/browsers` e demais dependências ativas. Nenhum `VACUUM FULL`.
- **Evidências**: `/var/backups/netvision/20261217T194021Z-cleanup-evidence.tar.gz` (112K + `.sha256`) e `.tsv`. Detalhes e política em [`docs/LIMPEZA_DEFINITIVA.md`](./docs/LIMPEZA_DEFINITIVA.md).

## 4. Correção de testes Hermes G04-B e consolidação de árvore

- **Problema**: 7 testes de `hermes-endpoint-g04b.cross.test.ts` falhavam por fixtures desatualizadas (TTL do worker de laboratório 330 s vs provider 310 s e schema de dashboard V1/V2).
- **Correção**: fixtures externas atualizadas para o contrato atual, sem alterar contratos operacionais AION/HERMES; resultado **11/11**.
- **Consolidação**: unificação da linhagem API (`apps/api`/`packages/shared`) com a Web publicada `4cc0de90`, inclusão do workspace `tools/mcp-netvision` com `zod ^4.1.5`, tipagem estrita e build completo; merge `5cc3e6e5`, consolidação `e0539bc1`, docs `9b0ae21e`/`0e92fa7b`.
- **Validação**: API 344 arquivos / 5.336 testes passaram (21 arquivos/132 skipped por ausência de PostgreSQL/labs no host local; 0 falhas); Web 162/1.923; MCP 63/63; typecheck e build OK; `npm ci` + `db:generate` + build validados em árvore limpa.

## 5. Coletor SNMP paralelo (2026-12-17)

### 5.1 Estudo e decisão

- **Problema**: o `SnmpPoller` sequencial levava ~407–413 s por host (p95 ~540 s) porque descoberta, tráfego, óptica, MPLS, PPP e BGP rodavam inline no mesmo laço de hosts.
- **Decisão**: pool de workers configurável por host, agendamento independente por host/tarefa, jitter, prioridade, backoff, timeout, descoberta separada, tarefas auxiliares com cadência própria, lease PostgreSQL e fencing antes de persistir.
- **Commits**: `3de56e22` (coletor paralelo + lease), `12bfc979` (heartbeat, `ownerId` único, `SnmpLeaseGuard`, cancelamento de sessões, logs `snmp_pilot_task`), `b84f98ab` (descoberta independente não antecipa POLL), `5cae1eff` (`stop()` assíncrono libera leases/cancela sessões/invalida fence; TTL 60 s e heartbeat 20 s).

### 5.2 Publicação e homologação

- **Migration**: `20261217193000_snmp_host_lease` aplicada em 2026-12-17 (55 migrations; `SnmpHostLease` + índice `expiresAt`); backup pré-piloto `20261217T211358Z-pre-snmp-pilot.dump` (~1,5 GB) verificado com `pg_restore --list`.
- **Piloto**: 4 equipamentos selecionados (`SPO-EQUINIX-6750-MPLS-01`, `BHE-VTA-F1A-BGP-01`, `VTA-MX204-BGP-01`, `BHE-VTA-NE40-BRAS-01`); preflight 24/24 PASS; allowlist explícita; 14 demais hosts no sequencial.
- **Janela de 60 min (concorrência 2)**: 224/224 tarefas OK; POLL 80, OPTICAL 40, MPLS 40, PPP 41, BGP 20, DISCOVERY 3; cadência 181–183 s; p95 POLL 4,28 s; delay p95 4,96 s; 0 sobreposições; sem regressão RX/TX (±4,3% vs mesma hora do dia anterior); banco +13,8 MB/h; WAL pico 480 MB; API RSS p95 1.060 MB; CPU API p95 44,8%; sem alarmes novos.
- **Incidente na elevação para concorrência 4**: a release anterior deixou um lease `OPTICAL` em voo com TTL 600 s após restart, gerando 45 `SKIPPED` por ~86 s; lease do PID morto removido manualmente. Corrigido definitivamente em `5cae1eff`; restart gracioso em `22:29:16 UTC` com **0 SKIPPED**. A janela de 24 h reiniciou nesse instante (término `2026-12-18 22:29:16 UTC`).
- **Achado preexistente**: `BHE-VTA-6730-MPLS-02` (`10.100.101.1`) sem coleta por inalcançabilidade do IP de gestão (`SNMP error connecting`, ping 100% de perda, `DeviceSourceHealth=FAILED`, 0 interfaces/amostras); não é regressão do piloto e nenhuma alteração foi feita.
- **Comparação Zabbix/Grafana**: bloqueada por token Zabbix `Not authorized` (Zabbix 6.0.33) e ausência de configuração Grafana no servidor; pendente de credencial válida.
- **Parecer inicial (2026-12-17)**: GO para manter o piloto em concorrência 4 durante 24 h e, após aprovação específica, ampliar em lotes pequenos; NO-GO para ampliação automática, remoção de allowlist, concorrência >4 ou ativação no default.
- **Avaliação consolidada e encerramento antecipado (2026-12-18 12:27 UTC)**: a pedido do responsável, a janela de 24 h não foi aguardada; a avaliação cobriu `2026-12-17 22:29:16 UTC` → `2026-12-18 12:27:31 UTC` (~13 h 58 min). Resultado: 3.085/3.086 tarefas OK (99,97%; POLL 1.090/1.091 OK), 0 timeouts/skips, 1 erro de POLL no MX204 (`12:05:58–12:06:24 UTC`) coincidente com warning transitório do PostgreSQL e sem perda de dados; cadência 183–187 s médios (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s), 0 sobreposição; leases máx 3 (≤ 4); API RSS p95 1.092 MB, CPU p95 40,8%, memória disp. mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h; 0 resets/negativos, 31 virtuais ativas/READY; 0 alarmes novos nos hosts do piloto; 14 hosts sequenciais ativos (~375 s médios); `BHE-VTA-6730-MPLS-02` segue `FAILED` (preexistente). **GO para expansão progressiva em lotes de 4**, mantendo concorrência 4, 180 s, allowlist explícita, leases/fencing, monitoramento e rollback; **allowlist não foi ampliada** (continua com 4 hosts) e o plano de lotes ficou preparado em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md). Ressalvas não bloqueantes: load1 máx 3,48 em 2 amostras (p95 2,15/média 0,61) e comparação Zabbix/Grafana pendente de credencial. Detalhes em [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md).

## 6. AION/HERMES (G00 a G08-A) — resumo cronológico

> O detalhe completo, com contrato 0.2.0, credenciais, quotas, kill switch, WireGuard/broker/relay, G08-A e rollback, está em [`docs/AION_HERMES.md`](./docs/AION_HERMES.md).

- **G00–G01**: preparação da base de conhecimento e skill `netvision-graficos` v0.1.0 no HERMES; uso offline/JSON como rascunho com GO local, NO-GO para integração/produção; 178 hashes verificados, 145/145 fixtures, 16/16 casos automáticos, 9 manuais pendentes.
- **G02–G03**: revisão/consolidação do contrato v0.1.0; pacote de contrato recebido e verificado; laboratório com modelo simulado; G04 ainda NO-GO até revisão.
- **G04-A**: governador SQLite transacional e worker 0.1.0 standalone no HERMES (19/19 unit, 7/7 cross, 145/145 fixtures); proposta de separar Bearer/HMAC, `turnId`/`round`, `limits`, `draftDigest`, erros harmonizados e retry idempotente.
- **G04-B (NetVision)**: provider `gmj-aion` 0.2.0 em laboratório (`5c9b48c`); 46/46 testes unitários + 11/11 cruzados via ponte temporária; contrato v0.2.0 e schemas/vetores transferidos ao HERMES.
- **G04-C (HERMES)**: worker nativo 0.2.0 sem ponte; 17/17 testes nativos + 13/13 cruzados; GO para janela G05, NO-GO para ativação.
- **G05-A**: container isolado (`network=none`, capacidades zeradas, RO, limites 0,5 vCPU/192 MiB), governador SQLite, backup/rollback, gate pausado; GO G05-B, NO-GO publicar porta.
- **G05-B**: comunicação privada WireGuard IMPLANTAR (10.253.100.2) ↔ HERMES (10.253.100.1), listener 8643 restrito à interface/peer, proxy/relay e worker sem rede; ciclo real de ferramenta G05B-CICLO-FERRAMENTAS: 2 voltas, mesmo `turnId`, 1 `charts_apply_operations` executada localmente, revisão 1, painel aplicado e `draftDigest` aceito; janela encerrou e voltou a `503 worker_paused`.
- **G06**: canário real com modelo DeepSeek V4.1 Flash (OpenCode Go), reasoning high, RX/TX + óptica + repeat 3/3, ciclo real de ferramenta, latência média ~11 s, sem cobrança extra; worker instalado e pausado; GO para G07 controlado.
- **G07-A**: integração no NetVision — timeouts alinhados (turno 300 s/ chamada 285 s/TTL 290 s), admin-only, UI sob `NEXT_PUBLIC_AION_CHARTS_UI` (default false), progresso/cancelamento/resultado, confirmação humana antes de guardar; testes API 49/49 e Web 66/66 relacionados.
- **G07-B**: publicação controlada na IMPLANTAR (API `graficos-aion-de8b33cf`, Web `96e02dd0…`, config AION por drop-in, credenciais 0600 fora do repositório, Nginx com timeout para a rota AION); smoke e negações RBAC validados; worker pausado.
- **G07-C**: primeira tentativa real falhou com `OUTPUT_TRUNCATED` porque o provider enviava `maxOutputTokens=1500`; corrigido em `4903a07e` (limites efetivos 128k entrada/32768 saída, 16 voltas, tokens por mensagem/dia, feedback estruturado).
- **G07-C2**: causa do cancelamento em 44,997 s era timeout de 45 s no proxy legado do HERMES somado ao orçamento de 12 ferramentas/mensagem; corrigido com API `afffa446`, Web `ab1db378`, Nginx 960 s, HERMES worker `operacional-3`/broker `operacional-2`/proxy `operacional-2`, 900 s totais, 300 s por chamada, 64 ferramentas/mensagem e 12/rodada, 16 rodadas, erros diferenciados e ledger conservador em cancelamento; testes API 136, Web 13/13, HERMES 16/16, broker 4+5; worker/gate mantidos **pausados**.
- **G08-A**: prova de viabilidade do resolvedor de contexto no HERMES (`context-resolver/`), somente leitura, com comunicação autenticada entre serviços; coleta real de 8 leituras MCP, 4 enlaces e 8 interfaces; contrato propõe `aion-context-request/1`, `aion-context-candidates/1` e `resolvedContext` em wire 0.3.0; **não instalado nem publicado**; GO para integração em staging, NO-GO para injetar candidatos diretamente no worker.

## 7. Preparação da integração à `main`

- **Problema**: a branch `feature/physical-ne40e-m2k-b` (7 commits à frente da `main`) conflitava com a consolidação em 4 arquivos: `prisma-physical-repository.ts`, `prisma-physical-repository.test.ts` (add/add), `physical-dcim.test.ts` e `apps/web/src/app/globals.css`.
- **Resolução**: mantida a versão transacional da consolidação em `prisma-physical-repository.ts` com os métodos novos da feature (`replaceModule`, `applyModuleChanges`, `moduleFromInventory`, `modulesFromInventory`, `uniqueModulePortName`); testes unidos (10 + 28); CSS pelo lado da feature. Demais arquivos auto-mergearam.
- **Candidato**: branch `prep/integracao-main-20261217`; validação anterior: API 353 arquivos/5.434 testes, Web 167/1.998, typecheck e build OK; revalidar após os commits finais antes do merge definitivo.
- **Proteção**: 115 alterações locais preservadas no checkout oficial e em `files/feature-physical-protection-20261217/` (`tracked-changes.patch` SHA-256 `7ec0d8fe3a52b96af099eaaf4300e5f97d645f50cf1a45224b790294faa27610`; `manifest.tsv` SHA-256 `97ba3539a7a29d18ed2fe7486206452de6cc7dee2a284bafcc06a572d1ce95fe`). Nenhum descarte, commit ou force push.

## 8. Consolidação documental e versionamento (2026-12-18)

- Criação dos documentos mestres (`AGENTS.md`, `ESTADO_DO_PROJETO.md`, `HISTORICO_IMPLEMENTACOES.md`, `ROADMAP.md`) e guias temáticos em `docs/`.
- Atualização do índice central [`README.md`](./README.md), com separação entre documentos atuais e relatórios históricos.
- Verificação de links internos, segredos e coerência de estado; commits organizados na branch `consolidation/graficos-implantar-20261217` e atualização do candidato `prep/integracao-main-20261217`, sem merge na `main` e sem deploy.

## 9. Encerramento antecipado do piloto SNMP e plano de expansão (2026-12-18)

- **Decisão do responsável:** não aguardar as 24 h completas; realizar avaliação consolidada desde o início em `2026-12-17 22:29:16 UTC` e, se satisfatória, emitir GO para expansão progressiva em lotes de 4, sem ampliar a allowlist antes de apresentar o resultado.
- **Avaliação (corte `2026-12-18 12:27:31 UTC`; ~13 h 58 min):** 3.086 tarefas registradas — 3.085 OK, 1 erro, 0 timeouts, 0 skips; POLL 1.090/1.091 OK (99,91%); OPTICAL 549, MPLS 555, PPP 556, BGP 279, DISCOVERY 56, todas OK; cadência por host 183,0–187,0 s médios (p50 183,2–187,3 s, p95 207,4–209,0 s, mín–máx 155,0–224,9 s, 0 gaps > 300 s); POLL duração p95 1,75–7,20 s/máx 22,75 s; delay p95 7,46–10,34 s/máx 23,52 s; concorrência máxima 4 (POLL 4), 0 sobreposição por host; leases máx 3 (0/1/2/3 linhas em 681/138/2/1 amostras), sem perda/órfãos; API RSS p95 1.092 MB/máx 1.106 MB; CPU API p95 40,8%/máx 42,4%; load1 p95 2,15/média 0,61/máx 3,48 (2 amostras às 00:16–00:18 UTC); memória disp. mín 4.641 MB; disco mín 15,72 GB; WAL p50 112/máx 160 MB; banco +226,9 MB em 13,78 h = 16,47 MB/h; `InterfaceMetricSample` +11,52 MB/h; 0 transações longas; 280.812 amostras de interface (100% das interfaces em cada ciclo), 0 negativos, 0 resets de contador, 0 acima da capacidade; zeros reais estáveis (88,3/53,7/80,6/17,3%); 31 virtuais ativas/READY (4.077 amostras, 465 horários); 0 alarmes novos nos hosts do piloto; 1 alarme novo fora do piloto (`BHE-MQT-6730-MPLS-01`, RX errors 13,4/min às 10:26:51 UTC); 14 hosts sequenciais a ~375 s médios (p95 407–442 s, máx 445 s, 0 gaps > 600 s); `BHE-VTA-6730-MPLS-02` segue `FAILED`; serviços ativos com `NRestarts=0`; 55 migrations; nenhuma alteração em produção/equipamentos/outras operadoras.
- **Único erro de POLL:** `VTA-MX204-BGP-01` em `12:05:58–12:06:24 UTC` (16,09 s), concorrente com warnings `there is no transaction in progress` no PostgreSQL (3 conexões) e com o aviso recorrente de outbox (`2026-12-16` teve o mesmo padrão); as 604 interfaces dessa coleta foram persistidas (`12:06:02.951`) e a coleta seguinte ocorreu 187 s depois; próximo POLL OK. Sem lacuna de dados.
- **Parecer:** **GO para expansão progressiva em lotes de 4** (concorrência máxima 4, 180 s, allowlist explícita, leases/fencing, monitoramento, rollback). **Allowlist permanece com os 4 hosts do piloto**; nenhum lote foi aplicado. Plano preparado (lotes 1–4; `BHE-VTA-6730-MPLS-02` fora até restabelecer conectividade) e procedimento por lote em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).
- **Documentação atualizada:** `docs/HOMOLOGACAO_SNMP_PARALELO.md` (avaliação consolidada + plano de lotes), `docs/COLETORES_SNMP.md`, `docs/HOMOLOGACOES_EVIDENCIAS.md`, `docs/SNMP_POLLING_CADENCE_STUDY.md`, `docs/CONSOLIDACAO_IMPLANTAR.md`, `ESTADO_DO_PROJETO.md`, `ROADMAP.md` e `README.md`; publicado no GitHub oficial via branch `consolidation/graficos-implantar-20261217` e refletido em `prep/integracao-main-20261217`, sem merge na `main`.
