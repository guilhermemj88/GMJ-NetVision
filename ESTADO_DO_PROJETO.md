# ESTADO_DO_PROJETO.md — estado real do GMJ-NetVision

**Última consolidação documental:** 2026-12-18 (branch `consolidation/graficos-implantar-20261217`).  
**Piloto e expansão SNMP paralela (IMPLANTAR):** avaliação do piloto **encerrada antecipadamente em 2026-12-18 12:27 UTC** com **GO**. Em 18/12, o **Lote 1 foi aplicado e homologado por 60 min** (439/439 tarefas OK; allowlist passou a 8 hosts); o **Lote 2 foi aplicado às 13:59:24 UTC e falhou** a partir de ~14:39 UTC por degradação generalizada de conectividade SNMP/rede (28 ERROR, 7 TIMEOUT), sendo **revertido às 15:04:26 UTC para o Lote 1**. A conectividade normalizou-se às **~15:47 UTC**; estado verificado em **16:31 UTC**: 18 hosts SNMP `CONNECTED`/1 `FAILED` preexistente, 31 interfaces virtuais `READY`, Fast Observer `healthy=true`, 294/294 tarefas OK desde 15:50. O **diagnóstico somente leitura (16:31 UTC)** confirmou causas de código: fallback silencioso para contadores 32 bits (origem da amostra de 49.152 Gbps), startup da API dependente de SSH/descoberta em `onReady` (8 inicializações falhas), aceleração não intencional do coletor sequencial (60–112 s em hosts fora da allowlist) e cadência AUTO de virtuais sem recálculo; a causa da degradação de rede além do gateway segue **não confirmada** (hipótese líder em caminho compartilhado de gerenciamento/trânsito). **Lotes 3 e 4 não foram aplicados.** A allowlist atual tem **8 hosts** (4 do piloto + 4 do Lote 1); correções P0 aguardam aprovação e a expansão permanece **pausada/NO-GO** até implementação, validação e nova autorização. Detalhes em [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md), [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) e [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md).

> **Atualização de implementação (2026-12-18, branch de consolidação):** as correções P0/P1 aprovadas para desenvolvimento foram implementadas em código/testes locais (`b15b7701` contadores/proveniência, `507fb518` startup/readiness, `bccf0539` governador global + agendamento planejado + coletor legado + deduplicação Fast Observer, `49d128b3` cadência AUTO de virtuais, `9125efa8` recuperação histórica com dry-run). **Nada foi publicado em produção, nenhuma migration/restart foi executado e a allowlist permanece em 8 hosts**; produção continua na release `5cae1eff` e com 55 migrations. A 56ª migration (`20261218120000_snmp_counter_integrity`) e o script de recuperação aguardam aprovação. Homologação local: API 350 arquivos/5.388 testes passaram (132 skipped), shared 353, Web direcionado 9, typechecks/build OK; dry-run read-only da recuperação executado em 17:56 UTC sem escrita. Ver [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md) e [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md).

> Fontes canônicas: este arquivo para estado; [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) para cronologia; [`ROADMAP.md`](./ROADMAP.md) para próximos passos; guias temáticos em `docs/` (índice em [`README.md`](./README.md)). Relatórios históricos na raiz e em `docs/` são evidências, não instruções operacionais atuais.

## 1. Resumo executivo

O NetVision consolidado em `consolidation/graficos-implantar-20261217` reúne, em uma única árvore oficial:

- módulo **GRÁFICOS** com dashboards editáveis V2, catálogo de métricas, comparação histórica de 24 h e **31 interfaces virtuais ativas**;
- correção de inventário (reconciliação de interfaces fantasmas e proteção de reutilização de `ifIndex`);
- correção **ifIndex BIGINT** para a OLT Huawei MA5800-X15, com hotfix para Counter64 sentinela e rollback app-only validado;
- **coletor SNMP paralelo** com lease PostgreSQL, fencing, heartbeat e tarefas auxiliares separadas, ativo na IMPLANTAR com allowlist de **8 hosts** (4 do piloto + 4 do Lote 1); Lote 2 revertido em 18/12 após incidente de conectividade SNMP/rede; Lotes 3–4 não aplicados; sem dependência de laboratório (código oficial no repositório);
- integração **AION/HERMES** (contrato 0.2.0, provider `gmj-aion`, worker de gráficos com inventário real, correções G07-C/G07-C2) publicada no código consolidado; worker/gate do HERMES permanece pausado;
- base documental, testes e procedimentos de instalação/atualização/rollback reproduzíveis.

A **produção alterada neste ciclo** foi exclusivamente a operadora **IMPLANTAR**. SPEEDYWAY, VNT e ITOP não foram alteradas. Nenhum equipamento foi reconfigurado e nenhuma sessão foi desconectada.

## 2. Estado publicado na IMPLANTAR (snapshot de 2026-12-17/18)

| Item | Estado atual |
| --- | --- |
| Operadora | **IMPLANTAR** (única alterada) |
| API ativa | `/opt/netvision-auto-activate/releases/snmp-parallel-pilot-5cae1eff` — `SOURCE_SHA=5cae1eff`, bundle `server.cjs` SHA-256 `9e6aa5bced2c32b8050defcfab32a5490fcec884c4cf3d0c447e9ebfa8c1cca6` |
| Web ativa | release `4cc0de90` |
| PostgreSQL | base `netvision`; **55 migrations** aplicadas em produção; schema com `ifIndex` BIGINT em 3 tabelas e `SnmpHostLease`; 56ª migration aditiva `20261218120000_snmp_counter_integrity` presente apenas no código local, **não aplicada** |
| Dashboards | `CLIENTES` versão **30** (115 painéis); `UPLINKS BGP` versão **4** (372 painéis); catálogo/templates nativos protegidos com cópias editáveis |
| Interfaces virtuais | **31 ativas** e 4 arquivadas (35 registros); 25 painéis convertidos; 5 candidatos pendentes sem flexibilização de critérios. Na janela do Lote 1: 262/262 amostras validadas contra a soma dos membros; durante o incidente do Lote 2 ficaram `DEGRADED` por falha de coleta dos membros. Reavaliação periódica AUTO implementada em código/testes (`49d128b3`), **não publicada** |
| OLT Huawei MA5800-X15 | `IIE-VSR-X15-OLT-01` com **76 interfaces** coletadas, **64 GPON** com ifIndex alto, 16 DISABLED sem amostra falsa (preexistente, sem histórico de amostra), 48 com contadores válidos e 12 interfaces baixas; Lote 1 manteve 76/64 e 60 interfaces amostradas (48 GPON ativas + 12 outras) |
| Coletor SNMP | **paralelo ativo** na IMPLANTAR com **allowlist de 8 hosts** (4 piloto + Lote 1), concorrência **4**, tráfego **180 s**, auxiliares **360 s**, descoberta **3600 s**, lease TTL **60 s**/heartbeat **20 s**; 11 hosts restantes no sequencial (incluindo `BHE-VTA-6730-MPLS-02`, `FAILED` preexistente). **Lote 1 homologado (60 min); Lote 2 aplicado e revertido no mesmo dia por regressão de conectividade SNMP/rede; Lotes 3–4 não aplicados** |
| Backups | pré-BIGINT `20261217T192945Z-pre-ifindex-bigint.*`; pré-piloto SNMP `20261217T211358Z-pre-snmp-pilot.*`; pré-conversão virtual `20261217T184937Z-virtual-pre-conversion-dashboards.dump`; evidência de limpeza `20261217T194021Z-cleanup-evidence.tar.gz`; snapshots de allowlist por lote em `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/pilot.env.batch0..4` e evidências em `/var/log/netvision-snmp-pilot-24h/expansion-*` |
| Rollback | pacote `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/`; **rollback por lote** `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/rollback-batch.sh` (`status`/`rollback-batch N`), usado para reverter o Lote 2; BIGINT app-only em `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`; Web rollback `33d2499a…` |
| MCP | `get_pppoe_summary` disponível somente leitura (contagem PPPoE já coletada por SNMP); `search_pppoe_sessions` e histórico permanecem indisponíveis por ausência de coleta real comprovada; MCP-VSI dedicado ativo via socket |
| AION/HERMES | código G07-C2 incluído no consolidado (`afffa446`/`ab1db378`); worker HERMES `operacional-3`, broker `operacional-2`, proxy `operacional-2` com gate **pausado** (`/readyz` 503) |

Evidências de produção, comandos de verificação e resultados da janela de 60 min: [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) e [`docs/CONSOLIDACAO_IMPLANTAR.md`](./docs/CONSOLIDACAO_IMPLANTAR.md).

## 3. Funcionalidades implementadas e maturidade

| Funcionalidade | Estado | Onde está documentado |
| --- | --- | --- |
| Mapa, inventário global de hosts, fontes Zabbix/SNMP/SSH, LLDP, auth/RBAC, alarmes, mitigação DDoS | Publicado na IMPLANTAR em ciclos anteriores; preservado pela consolidação | [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md), [`docs/HOST_INVENTORY.md`](./docs/HOST_INVENTORY.md), [`docs/DDOS_DETECTION_ALERTS_RC14F.md`](./docs/DDOS_DETECTION_ALERTS_RC14F.md) e relatórios históricos |
| GRÁFICOS V2: dashboards personalizados, seções/painéis, múltiplas séries, comparação 24 h, templates, RBAC, persistência | **Publicado e aprovado funcionalmente** | [`docs/GRAFICOS_MODULO.md`](./docs/GRAFICOS_MODULO.md), [`docs/GRAFICOS_OPERACAO.md`](./docs/GRAFICOS_OPERACAO.md) |
| Interfaces virtuais: revisões, backfill 48 h, retenção, validação 5%/12%, gestão Web | **Publicado e homologado**; 31 ativas | [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md) |
| Reconciliação de inventário e proteção de reutilização de ifIndex | **Publicado** (`b84e58bc`); 43 interfaces fantasmas reconciliadas como `UNKNOWN` | [`docs/INVENTARIO_INTERFACES.md`](./docs/INVENTARIO_INTERFACES.md) |
| ifIndex BIGINT + hotfix Counter64 | **Publicado e validado** na OLT X15 | [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md) |
| Coletor SNMP paralelo com lease PostgreSQL | **Ativo** na IMPLANTAR: piloto encerrado com **GO para lotes de 4**; **Lote 1 homologado** (60 min, allowlist 8 hosts); **Lote 2 revertido** em 18/12 por incidente de conectividade SNMP/rede; **Lotes 3–4 não aplicados**; default do código `false` | [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md), [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) |
| AION/HERMES G00–G07-C2 | **Publicado no código consolidado / homologado em laboratório e janela controlada**; worker pausado; ativação permanente exige autorização | [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) |
| Resolvedor de contexto G08-A | **Preparado (prova de viabilidade em laboratório)**; não instalado no worker nem publicado no NetVision; GO apenas para integração em staging | [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) |
| Sessões PPPoE individuais (`search_pppoe_sessions`) | **Indisponível por decisão**: aguarda coleta real comprovada (Huawei PPPoX, Juniper Subscriber Management, MikroTik PPP Active ou RADIUS Accounting); sem OIDs/sessões inventados | [`docs/SEGURANCA.md`](./docs/SEGURANCA.md), histórico do MCP |
| Série temporal agregada de contagens PPPoE por BNG | **Pendente de decisão/implementação**; contagem atual já existe via SNMP | [`ROADMAP.md`](./ROADMAP.md) |

## 4. Feature flags e limites operacionais relevantes

| Flag / parâmetro | Default do código | Estado na IMPLANTAR | Efeito |
| --- | --- | --- | --- |
| `SNMP_POLL_PARALLEL_ENABLED` | `false` | `true` somente via `/etc/netvision-snmp-pilot/pilot.env` | Ativa `ParallelSnmpPoller`; desligar volta ao coletor sequencial |
| `SNMP_POLL_HOST_ALLOWLIST` | vazio (= todos) | **8 hostIds explícitos** (4 piloto + Lote 1) | Isola o paralelo; os demais hosts ficam no sequencial |
| `SNMP_POLL_HOST_CONCURRENCY` | `4` | `4` | Teto de hosts simultâneos (1–8) |
| `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` | `180` | `180` | Cadência alvo de tráfego |
| `SNMP_POLL_AUX_INTERVAL_SECONDS` | `360` | `360` | Cadência de óptica/MPLS/PPP/BGP |
| `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS` | `3600` | `3600` | Descoberta independente |
| `SNMP_POLL_LEASE_ENABLED` / `TTL` / `RETRY` | `true` / `60` / `5` | `true` / `60` / `5` | Lease/fencing PostgreSQL |
| `SNMP_POLLING_ENABLED` | `false` no exemplo | ativo na instalação de produção | Habilita o serviço de polling SNMP |
| `MITIGATION_AUTO_EXECUTION_ENABLED` | fail-closed (`false` se ausente) | conforme configuração de produção | Kill switch global de escrita automática DDoS |
| `MITIGATION_AUTO_REMOVE_ENABLED` | `0` | `0` | AUTO REMOVE desabilitado; retirada é manual |
| `OPTICAL_POLL_INTERVAL_SECONDS` | `300` | conforme produção | Intervalo de enriquecimento óptico |
| `AION_CHARTS_PROVIDER` | `disabled` (produção sem config) | `gmj-aion` quando configurado por operadora | Provedor AION |
| `AION_CHARTS_ALLOWED_USERS` | vazio | obrigatório com provedor `gmj-aion`; somente ADMIN autorizado | Allowlist de utilizadores |
| `AION_CHARTS_GMJ_AION_KEY_FILE` / `_HMAC_KEY_FILE` | vazio | arquivos `0600` fora do repositório/release | Bearer e HMAC separados |
| `AION_CHARTS_KILL_SWITCH_FILE` | vazio | verificado antes de cada volta | Kill switch local |
| `NEXT_PUBLIC_AION_CHARTS_UI` | `false` (build-time) | habilitado no build Web que suporta o fluxo | Exibe “Criar com AION” |
| `AION_MAX_WINDOW_SECONDS` / `AION_ALLOW_CONTINUOUS` (HERMES) | janela 1–3600 / `0` | worker pausado | Gate administrativo do worker |
| `RETENTION_MAINTAIN_ARGS` | vazio = não apaga | vazio/`dropEnabled=false` | Descarte de partições SNMP somente com `--allow-drop` |

Flags completas de instalação e exemplos sem segredos: [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) e [`.env.example`](./.env.example).

## 5. Piloto e expansão SNMP — avaliação consolidada e estado atual

1. **Piloto SNMP paralelo — avaliação encerrada antecipadamente em `2026-12-18 12:27 UTC`** (janela de ~13 h 58 min, início `2026-12-17 22:29:16 UTC`):
   - **3.085/3.086 tarefas OK (99,97%)**: POLL 1.090/1.091 OK (99,91%), OPTICAL 549, MPLS 555, PPP 556, BGP 279, DISCOVERY 56; 0 timeouts, 0 skips; 1 erro de POLL no MX204 (`12:05:58–12:06:24 UTC`) coincidente com warning transitório do PostgreSQL, sem perda de dados.
   - Cadência 183–187 s médios por host (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤ 4), sem perda/órfãos.
   - API RSS p95 1.092 MB, CPU p95 40,8%, memória disponível mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h, 0 transações longas; 0 resets/negativos de contador; 31 virtuais ativas/READY; 0 alarmes novos nos hosts do piloto; 1 alarme novo fora do piloto (`BHE-MQT-6730-MPLS-01`, RX errors); 14 hosts sequenciais ativos (~375 s médios, 0 gaps > 600 s).
   - **Parecer: GO para expansão progressiva em lotes de 4**, mantendo concorrência 4, 180 s, allowlist explícita, leases/fencing, monitoramento e rollback. **No fechamento do piloto (12:27 UTC), a allowlist permanecia com os 4 hosts do piloto**; os lotes foram preparados em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) e aplicados somente em parte (Lote 1; Lote 2 revertido; Lotes 3–4 não aplicados). Ressalvas não bloqueantes: load1 máx 3,48 em 2 amostras (p95 2,15/média 0,61) e comparação Zabbix/Grafana pendente de credencial.
   - Monitor read-only continua registrando até `2026-12-18 22:40:45 UTC` em `/var/log/netvision-snmp-pilot-24h/` como evidência adicional; o snapshot da avaliação é de `12:27 UTC`.
2. **Expansão em lotes de 4 — execução parcial em 2026-12-18:**
   - **Lote 1 aplicado às 12:57:46 UTC** (`IIE-VSR-X15-OLT-01`, `NE8-IXBR`, `RNS-UAY-6720-MPLS-01`, `BHE-VTA-S6750-MPLS-01`): janela 12:57:46–13:58:10 UTC com **439/439 tarefas OK**, 0 erros/timeouts/skips, concorrência máx. 4, 0 sobreposição/duplicidade, lease máx. 4; cadência POLL 185,0–200,9 s médios (p95 206,5–223,8 s; 0 gaps > 240 s). **Ressalva:** a OLT X15 teve média **200,9 s** (0,9 s acima do teto interno de 200 s) porque o POLL leva ~18,8 s; p95 223,8 s dentro do limite, sem impacto operacional. Recursos: RSS p95 1.042 MB, load1 p95 1,16/máx. 1,57, banco +22,6 MB/h, 0 erros level ≥ 50; 31 virtuais READY/validadas (262/262 amostras conferidas), OLT 76/64 preservados; 0 alarmes novos. A manutenção horária das 13:17:24–13:17:41 UTC rodou OK (load1 máx. 1,57) e não afetou as coletas. **GO para o Lote 1 com a ressalva de cadência da OLT.**
   - **Lote 2 aplicado às 13:59:24 UTC** (`BHE-VTA-6730-MPLS-01`, `BHE-VTA-6730-MPLS-03`, `IIE-VSR-6730-MPLS-01`, `RNS-FLOR-6730-MPLS-01`; allowlist 12 hosts): 40 min estável e, a partir de **~14:38:55 UTC**, degradação generalizada de SNMP/rede. Janela 13:59:24–14:59:45 UTC terminou com **561 tarefas: 526 OK, 28 ERROR, 7 TIMEOUT**, delays de até 203 s, cadência POLL 197,85–224,04 s (3 hosts com gaps > 300 s), 31 virtuais `DEGRADED`, Fast Observer com `SNMP_ERROR` e hosts sequenciais também afetados. Recursos do servidor ficaram normais (RSS p95 969 MB, load1 p95 1,20/máx. 1,45, PostgreSQL sem erro/lock, UDP sem `RcvbufErrors`), e sondas de rede mostraram perda/latência intermitente aos equipamentos, inclusive em handshakes TCP. **Lote 2: NO-GO.**
   - **Rollback do Lote 2 às 15:04:26 UTC** (`rollback-batch.sh rollback-batch 2`) restaurou `pilot.env.batch1` (8 hosts, Lote 1 preservado). A API teve **8 inicializações falhas** com timeout do hook `onReady` (start inicial + 7 restarts; ~10 s cada) e subiu às 15:07:02 UTC no restart #8 (`NRestarts=8`); `netvision-mcp-vsi.socket`/`netvision-mcp-vsi` entraram em `start-limit-hit` (PartOf da API + `StartLimitBurst=5`) e precisaram de `reset-failed` + start manual. No snapshot de **15:26:42 UTC** a recuperação era parcial (14 SNMP `CONNECTED`/5 `FAILED`, 31 virtuais `DEGRADED`, Fast 503); a conectividade normalizou-se às **~15:47 UTC** e em **16:31 UTC** o estado era: 18 SNMP `CONNECTED`/1 `FAILED` preexistente (`BHE-VTA-6730-MPLS-02`), 31 virtuais `READY`, Fast Observer `/health` 200 (`healthy=true`, `failures=272` congelado), API 200 com `NRestarts=8` estável, 294/294 tarefas OK desde 15:50, allowlist de 8 hosts, 55 migrations, 2 dashboards, 22 alarmes abertos (2 novos fora do incidente). **Lotes 3 e 4 não foram aplicados.**
   - **Diagnóstico do incidente (16:31 UTC, somente leitura):** confirmados (a) fallback silencioso de contadores 32 bits em 25 polls/11 hosts (3.131 linhas; origem das 3 amostras fisicamente impossíveis do RNS-FLOR em 14:54:10 e de 47 taxas inválidas usáveis; 201 buckets horários contaminados; virtuais sem contaminação), (b) startup da API bloqueado por `mitigationService.rehydrateSnapshots()`/`lifecycle.reconcile()` em `onReady` (descoberta SSH; 8 falhas), (c) aceleração do coletor legado para 60–112 s nos 6 hosts fora da allowlist durante o Lote 2 e ausência de timeout por host no laço sequencial, (d) dois Fast pollers sobre F1A (API 5 s + observer dedicado 10 s) sem lease comum, (e) `AUTO` de virtuais sem recálculo periódico. Recursos do servidor e taxa SNMP (~39–102 pps no `ens18`) não indicam saturação; hipótese líder para a degradação de conectividade é caminho compartilhado além do gateway (não confirmada). Plano de correção P0/P1/P2 em [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md).
   - **Evidências:** `/var/log/netvision-snmp-pilot-24h/expansion-{before.txt,batch1-eval.json,batch1-report.txt,batch2-eval.json,batch2-report.txt,incident-batch2.txt,batches.tsv,final-state.txt}`, `virtual-validation-20261218T125746Z.json`, `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/`; pacote `/var/backups/netvision/20261218-snmp-expansion-evidence.tar.gz` (SHA-256 `f1c161f5a6ea795511f5d34574ef373b07c08e9b634776b916b72a313c0a8ce8`). Demais detalhes em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).
3. **Coleta seletiva de 60 s:** **proposta preparada, não implementada** em [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md) (perfis por equipamento/interface/categoria, ownership único sem duplicidade com 180 s, lease/fencing, limites e fases). Depende de aprovação e de resolver o incidente de rede.
4. **Comparação com Zabbix/Grafana**: pendente de credencial válida; o token Zabbix configurado retornou `Not authorized` (Zabbix 6.0.33) e não há Grafana configurado no servidor. A validação usou amostras brutas do banco, cadência real, limites de capacidade e comparação com a mesma janela do dia anterior.
5. **`BHE-VTA-6730-MPLS-02`**: falha **preexistente** de coleta (IP de gestão inalcançável; `DeviceSourceHealth` = `FAILED`; 0 interfaces/amostras), não causada pelo piloto; permanece fora do plano de lotes até restabelecer conectividade. Investigação somente leitura registrada em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).

## 5.1 Correções P0/P1 implementadas (local, aguardando publicação)

| Item | Evidência local | Estado em produção |
| --- | --- | --- |
| Contadores/proveniência/capacidade + migration aditiva | `b15b7701`; testes de regressão 49,15 Tbps, HC estrito, 32 bits explícito, wrap, capacidade | **Não publicado**; 55 migrations aplicadas (56ª pendente) |
| Startup/readiness da API | `507fb518`; `/ready` separado de `/health`, reconciler com timeout/retry/DEGRADED | **Não publicado** |
| Governador global + agendamento planejado + coletor legado | `bccf0539`; testes de taxa/rajada/categoria, fase inicial, sem catch-up, backoff curto, lease/fencing, limite compartilhado | **Não publicado** |
| Deduplicação Fast Observer | `bccf0539`; espelho read-only da amostra fresca da API com fallback SNMP em ausência/atraso/divergência/falha | **Não publicado** |
| Cadência AUTO de virtuais | `49d128b3`; testes 180/60/360, histerese/cooldown, lacuna de dados, histórico preservado | **Não publicado** |
| Recuperação histórica | `9125efa8`; dry-run read-only 17:56 UTC sem escrita | **Não executada**; `--apply` bloqueado sem migration/aprovação |

## 6. Pendências reais

- **Aprovar a publicação das correções P0/P1 já implementadas em código/testes locais** ([`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md)): proveniência/estrito de contadores e capacidade, startup da API desacoplado (`/ready`), coletor legado com cadência própria/timeout/lease/fencing, agendamento planejado + backoff curto + limite global de requisições SNMP, deduplicação Fast Observer (espelho read-only com fallback SNMP), `AUTO` de virtuais com reavaliação periódica/histerese e script de recuperação histórica. **Nada foi publicado em produção; não ampliar allowlist/concorrência; não retomar Lotes 2–4 antes disso.**
- **Aplicar a correção histórica somente após aprovação e backup:** o dry-run read-only (17:56 UTC) confirmou 25 polls/3.179 linhas de fallback (3.131 não-sentinela + 48 sentinelas), 659 linhas pós-fallback (612 baselines + 47 amostras inválidas), 1.812 buckets candidatos (937 mudariam de estatística) e 19 nomes de virtuais afetadas (18 ativas + MUVVI arquivada; 0 contaminação virtual). O escopo 201/178 do diagnóstico não foi reproduzido por critério determinístico único; ver [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md). `--apply` exige migration aplicada e aprovação.
- **Confirmar a causa da degradação de rede (hipótese não comprovada):** obter logs/CPU/CoPP dos saltos 172.20.0.1 → 172.16.0.249 → 172.16.0.5 → 10.200.200.253 e monitor contínuo de perda/jitter/SNMP RTT; somente depois reavaliar Lote 2 e Lotes 3–4 com nova autorização.
- **Cadência AUTO das interfaces virtuais:** implementada em código/testes (`49d128b3`) com escada canônica, mediana robusta em janela recente, 3 confirmações, 15 %, cooldown de 60 min, `effectiveFrom` para buckets futuros e auditoria `lastQuality.cadenceAuto`; membros heterogêneos usam o mais lento (60/180/360 → 360; todos 60 → 60). **Não publicada**; validar com dados reais após aprovação. Não alterar aparência dos gráficos.
- **Configuração efetiva do systemd:** `EnvironmentFile=` sobrepõe `Environment=` (inclusive de drop-ins); usar `EnvironmentFile=` posterior ou o arquivo autoritativo e conferir `systemctl show` + `/proc/<pid>/environ`. Ver [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md); nenhuma unidade foi alterada.
- Avaliar a **proposta de coleta seletiva de 60 s** ([`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md)) somente após o incidente de rede e com aprovação explícita; não implementar ainda.
- Obter credencial Zabbix válida (ou outra fonte) para comparação direta com Zabbix/Grafana.
- Decidir sobre os **4 bancos QA inativos** (`netvision_trends_qa`, `netvision_autoall_qa`, `netvision_predeploy_qa`, `nv_l3_dbg`): exigem `pg_dump -Fc` verificado e aprovação específica antes de qualquer remoção.
- Revisar os **9 painéis / 8 interfaces UNKNOWN** preservados; não há substituta comprovada e não se deve trocar automaticamente.
- Integração definitiva à `main`: candidato `prep/integracao-main-20261217` aguardando aprovação; preservar as 115 alterações locais de `feature/physical-ne40e-m2k-b`.
- AION/HERMES: manter worker/gate pausado; qualquer janela real, ativação permanente ou mudança de contrato exige autorização e homologação específicas.
- G08-A: somente após cumprir os gates de staging (RBAC, isolamento por operadora/utilizador, projeção `resolvedContext` negociada) considerar contexto resolvido no worker; **NO-GO** para injetar candidatos diretamente.
- Evolução PPPoE: manter `search_pppoe_sessions` indisponível até existir coleta real comprovada; avaliar série temporal agregada de contagens online por BNG (ver [`ROADMAP.md`](./ROADMAP.md)).
- Limpeza local/staging: remover temporários locais somente após consolidação final aprovada; nunca remover backups, releases ativas/rollback ou histórico.

## 7. Estado do repositório oficial

- Branch oficial de consolidação: `consolidation/graficos-implantar-20261217` (publicada em `guilhermemj88/GMJ-NetVision`).
- Candidato de integração: `prep/integracao-main-20261217` (merge limpo com `feature/physical-ne40e-m2k-b`; sem merge na `main`).
- Checkout oficial `C:\projetos\GMJ-NetVision`: branch `feature/physical-ne40e-m2k-b` preservada com **115 alterações locais** (37 rastreadas + 78 caminhos não rastreados), protegidas fora do repositório em `C:\Users\g_men\.copilot\session-state\6fa58105-098f-4fc5-99de-750cfb0e847a\files\feature-physical-protection-20261217\`.
- `main` local `d7261827` / remoto `79d6ec16`; nenhum merge definitivo foi executado.
