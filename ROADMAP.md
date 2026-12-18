# ROADMAP.md — próximos passos e critérios de aprovação

**Base:** estado consolidado em 2026-12-18, branch `consolidation/graficos-implantar-20261217`.  
Itens concluídos estão em [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) e [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md). Nenhum item abaixo autoriza alteração automática em produção, equipamentos ou outras operadoras.

## 1. Concluído e preservado

- [x] Módulo **GRÁFICOS** aprovado funcionalmente: dashboards V2 editáveis, seções/painéis, catálogo de métricas, múltiplas séries, comparação 24 h, templates e persistência.
- [x] **31 interfaces virtuais ativas** na IMPLANTAR; `CLIENTES` v30/115 painéis; `UPLINKS BGP` v4/372 painéis; 25 painéis convertidos; candidatos não equivalentes mantidos pendentes sem flexibilizar critérios.
- [x] Reconciliação de inventário (43 fantasmas → `UNKNOWN`) e proteção de reutilização de `ifIndex`; histórico e referências preservados.
- [x] Correção **ifIndex BIGINT** + hotfix Counter64 na OLT Huawei MA5800-X15 (76 interfaces / 64 GPON), com rollback app-only validado.
- [x] Limpeza definitiva (~3,8 GiB recuperados) preservando backups, releases ativas/rollback, bancos, histórico e `/home/guilherme`.
- [x] Coletor SNMP paralelo implementado com lease PostgreSQL, fencing, heartbeat, cancelamento e tarefas auxiliares separadas; piloto de 60 min em concorrência 2 aprovado (224/224 OK, 181–183 s); **avaliação consolidada encerrada antecipadamente em 2026-12-18 12:27 UTC** (13 h 58 min; 3.085/3.086 tarefas OK, cadência 183–187 s, 0 sobreposição/skips) com **GO para expansão progressiva em lotes de 4**; **Lote 1 aplicado e homologado em 18/12** (439/439 OK; allowlist 8 hosts); **recuperação histórica executada e homologada** (3.838 quarentenadas/1.812 backups/937 buckets; 0 alteração em erros/descartes; `55d8cb3b`/`6f4247b8`); **nova tentativa do Lote 2 (12 hosts, 22:03–23:11 UTC) com 642/642 tarefas OK, mas NO-GO estrito por p95 de cadência >230 s em 2 hosts e rollback individual às 23:11:07 UTC para 8 hosts**; Lotes 3–4 não aplicados.
- [x] Testes Hermes G04-B corrigidos com fixtures compatíveis (11/11).
- [x] Consolidação oficial em árvore única, documentação mestra e candidato de integração à `main` sem merge definitivo.
- [x] AION/HERMES: contrato 0.2.0, provider NetVision, worker de gráficos com inventário real, G07-C2 publicado no consolidado, worker/gate pausado.
- [x] G08-A: prova de viabilidade do resolvedor de contexto em laboratório (somente leitura).

## 2. Piloto e expansão SNMP — Lote 1 homologado; Lote 2 revertido; expansão pausada

### 2.1 Piloto SNMP paralelo — avaliação consolidada encerrada

- **Status:** avaliação encerrada antecipadamente em `2026-12-18 12:27 UTC` (janela de ~13 h 58 min desde `2026-12-17 22:29:16 UTC`), a pedido do responsável. Resultado: 3.085/3.086 tarefas OK (99,97%), POLL 1.090/1.091 OK (99,91%), 0 timeouts/skips, 1 erro de POLL no MX204 sem perda de dados; cadência 183–187 s médios (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤ 4); API RSS p95 1.092 MB, CPU p95 40,8%, memória disp. mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h; 0 resets/negativos de contador; 31 virtuais ativas/READY; 0 alarmes novos nos hosts do piloto; 14 hosts sequenciais ativos (~375 s médios, 0 gaps > 600 s).
- **Parecer do piloto:** **GO para expansão progressiva em lotes de 4**, mantendo concorrência máxima de 4 workers, cadência de 180 s, allowlist explícita, leases/fencing, monitoramento de recursos e rollback imediato.
- **Ressalvas não bloqueantes do piloto:** 1 erro de POLL (0,09%) no MX204 em `12:05:58–12:06:24 UTC` coincidente com warning transitório do PostgreSQL; load1 máximo 3,48 em 2 amostras (limite 3,0; p95 2,15/média 0,61); comparação Zabbix/Grafana pendente de credencial válida.

### 2.2 Lote 1 — aplicado e homologado (2026-12-18 12:57:46–13:58:10 UTC)

- **Aplicação:** `pilot.env.batch1` (8 hosts: 4 do piloto + `IIE-VSR-X15-OLT-01`, `NE8-IXBR`, `RNS-UAY-6720-MPLS-01`, `BHE-VTA-S6750-MPLS-01`), API restart + validação, sem migration/código.
- **Resultado:** **439/439 tarefas OK** (0 erros/timeouts/skips), concorrência máx. 4, 0 sobreposição/duplicidade, lease máx. 4; cadência POLL 185,0–200,9 s médios (p95 206,5–223,8 s, 0 gaps > 240 s); **ressalva:** OLT X15 com média 200,88 s (+0,88 s sobre o teto interno de 200 s) devido ao POLL de 18,79 s, p95 223,76 s dentro do limite e sem impacto operacional; recursos folgados (RSS p95 1.042 MB, load1 p95 1,16/máx. 1,57, banco +22,6 MB/h, 0 erros level ≥ 50); 0 alarmes novos; OLT 76/64 preservados; 31 virtuais READY e **262/262 amostras validadas** contra a soma dos membros; manutenção horária 13:17:24–13:17:41 UTC sem impacto.
- **Parecer:** **PASS/GO para o Lote 1**, com ressalva registrada da cadência da OLT; detalhes em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).

### 2.3 Lote 2 — falhou e foi revertido; incidente de conectividade SNMP/rede

- **Aplicação:** `pilot.env.batch2` (12 hosts; + `BHE-VTA-6730-MPLS-01`, `BHE-VTA-6730-MPLS-03`, `IIE-VSR-6730-MPLS-01`, `RNS-FLOR-6730-MPLS-01`) às 13:59:24 UTC.
- **Falha:** após ~40 min estável, a partir de **~14:38:55 UTC** houve degradação generalizada de SNMP/rede: janela fechou com **561 tarefas: 526 OK, 28 ERROR, 7 TIMEOUT**, delays até 203 s, cadências POLL 197,85–224,04 s (3 hosts com gaps > 300 s), 31 virtuais `DEGRADED`, Fast Observer com `SNMP_ERROR`, hosts sequenciais também afetados e amostras anômalas durante as interrupções. Recursos do servidor (CPU/RAM/load/NIC/PG/WAL) ficaram normais; sondas mostraram perda/latência intermitente aos equipamentos (inclusive TCP).
- **Rollback:** 15:04:26 UTC, `rollback-batch.sh rollback-batch 2` restaurou `pilot.env.batch1` (8 hosts). A API teve **8 inicializações falhas** com timeout de `onReady` (start inicial + 7 restarts; 15:04:30–15:06:32) e subiu às 15:07:02 UTC no restart #8 (`NRestarts=8`); MCP-VSI (`PartOf=netvision-api.service`, `StartLimitBurst=5`) entrou em `start-limit-hit` e precisou de `reset-failed` + start manual. A conectividade normalizou-se às **~15:47 UTC**; em **16:31 UTC**: 18 SNMP `CONNECTED`/1 `FAILED` preexistente, 31 virtuais `READY`, Fast Observer 200/`healthy=true`, 294/294 tarefas OK desde 15:50, API estável em `NRestarts=8`. **Lotes 3–4 não aplicados; expansão pausada.**
- **Parecer:** **NO-GO para o Lote 2 e para ampliar a allowlist** até implementação/validação das correções do diagnóstico e nova autorização. Evidências em `/var/log/netvision-snmp-pilot-24h/expansion-*` e `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/`.

### 2.7 Diagnóstico do incidente — concluído (somente leitura, 16:31 UTC)

- **Relatório:** [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md).
- **Causas confirmadas:** (1) fallback silencioso de contadores 64→32 bits em `collectCounters` (`safeWalk` engole erro HC), origem do valor de 49.152 Gbps do RNS-FLOR em 14:54:10 e de 47 amostras inválidas (3 impossíveis) em 25 polls/11 hosts; 201 buckets horários contaminados; virtuais sem contaminação, 19 a revalidar; (2) `onReady` da API bloqueado por `rehydrateSnapshots()`/`lifecycle.reconcile()` (SSH/descoberta), causando as 8 falhas de inicialização; (3) coletor legado acelerado a 60–112 s nos 6 hosts fora da allowlist durante o Lote 2, sem timeout por host; (4) Fast poller da API (5 s) e Fast Observer dedicado (10 s) duplicados sobre F1A sem lease comum; (5) `AUTO` das virtuais sem recálculo periódico (378–392 s).
- **Hipótese não confirmada:** degradação em caminho compartilhado de gerenciamento/trânsito além do gateway (172.20.0.1 sem perda; equipamentos com perda/latência intermitente; servidor sem saturação). Faltam logs/CPU/CoPP dos saltos intermediários.
- **Propostas (não implementadas):** correções P0/P1/P2 e novo agendamento por vencimento planejado + limite global de PDUs/s descritos no relatório; nenhuma alteração de produção, allowlist ou banco foi feita nesta etapa.

### 2.8 Correções P0/P1 publicadas e homologadas na IMPLANTAR (2026-12-18)

- **Status:** publicadas em 18/12 — API `snmp-counter-integrity-c71fd0e1` (bundle `6778949c…`), Fast Observer `rc-c71fd0e1…` (bundle `dd4ef246…`), migration `20261218120000_snmp_counter_integrity` aplicada às 18:47:11 UTC (56ª), governador compartilhado fail-closed `/run/netvision-snmp/governor-budget.json` (`0660`, grupo `netvision-snmp`), backup verificado e rollback individual. Commits: `b15b7701`, `507fb518`, `bccf0539`, `49d128b3`, `9125efa8`, `8da0feca`, `c71fd0e1` + documentação. Detalhes em [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md).
- **Homologação:** local API 350 arquivos/5.397 testes (132 skipped), Shared 353, Web 162 arquivos/1.923 testes, MCP 12/12, security 25/25, governador 15/15, typecheck/build OK; real de 60 min (`19:07:16–20:07:16 UTC`, reiniciada após o `GRANT SELECT` mínimo do espelho do Fast Observer em 19:05:29 UTC) com evidências em `/var/backups/netvision/20261218-snmp-p0-p1-homolog-final/`; resultado **GO**: 437/437 tarefas OK, cadência média 177,0–180,8 s (0 lacunas >300 s/sobreposições/duplicatas), 58.634 amostras 100% Counter64/HC (0 >1 Tbps), governador 3,42 req/s médios/máx. 8 reservas, Fast Observer com espelho 50→1.125 hits e 0 novos fallbacks, 31/31 virtuais READY a 180 s com 558/558 amostras validadas e dashboards preservados; detalhes no relatório.
- **Recuperação:** (estado desta publicação) dry-run pós-migration em 18:51:42 UTC (`READ ONLY`, capabilities true) confirmou 25 polls/3.179 fallback (3.131+48), 659 pós-fallback (612+47), 3.838 candidatos/1.812 buckets (937 mudariam), 18 virtuais ativas + MUVVI arquivada (19 nomes; 0 contaminação) e 151 linhas com deltas de erros/descartes ≠ 0; ver [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md). A aplicação foi autorizada e executada depois — ver §2.9 e §4 do documento de recuperação (`quarantinedAt=3838`).
- **Próximo passo (superado pela Fase 1/§2.9):** aprovação específica para o `--apply` da recuperação histórica foi concedida; allowlist segue em 8 hosts após o NO-GO estrito do Lote 2.

### 2.9 Continuidade 2026-12-18 — recuperação aplicada, diagnóstico de rede e nova tentativa do Lote 2 (NO-GO estrito)

- **Fase 1 (recuperação) — GO de execução:** código `55d8cb3b` (tráfego × erros/descartes) e `6f4247b8` (lock `::text`/`driftExpr`); API `snmp-metric-separation-55d8cb3b` e retenção `55d8cb3b…`; backup direcionado verificado; `--apply` idempotente: **3.838 linhas quarentenadas**, **1.812 buckets** preservados, **937 buckets** alterados (937 `sampleCount`, 166 taxas), **0 buckets de erros/descartes alterados**, 2 `SnmpRecoveryRun`; máximo visível 169,22 Gbps (0 >1 Tbps/0 >110 % speed); virtuais 1.147/1.147 recente e 271/274 incidente (3 diferenças pequenas); 31 virtuais READY a 180 s; dashboards inalterados. Detalhes em [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) §4.
- **Fase 2 (rede, somente leitura, 21:56 UTC):** 0 % de perda em gateway, 3 hops e 18 hosts SNMP acessíveis (30 pings; RTT médio 0,27–7,64 ms; rota de 8 saltos; NIC/UDP sem erros); única perda 100 % `BHE-VTA-6730-MPLS-02` (preexistente); `DeviceSourceHealth` 18 `CONNECTED`/1 `FAILED`/3 `DISABLED`; logs de falha SNMP apenas do `BHE-02`; **causa raiz do incidente permanece não confirmada**.
- **Fase 3/4 (Lote 2, 12 hosts, 22:03:08–23:05:23 UTC):** **642/642 tarefas OK**, concorrência máx. 4, 0 sobreposição/duplicata, leases máx. 4; **60.639** amostras 100 % Counter64/HC, 0 >1 Tbps/0 >110 % speed; governador 3,25 req/s médios, máx. 8 reservas/2 por host/4 hosts, FAST nunca zerado, 0 erros; Fast Observer 367/367 saudável, `mirror.hits` 3.222→4.299, `fallbacks=309` (0 novos); 31 virtuais 620/620 validadas; OLT 76/64/60 amostradas; dashboards preservados; recursos folgados. **Bloqueio:** 2 hosts excederam o limite objetivo **p95 ≤230 s** (`BHE-VTA-6730-MPLS-03` 239,07 s/máx. 247,15 s; `BHE-VTA-NE40-BRAS-01` 230,68 s/máx. 246,38 s), por jitter aleatório por ciclo (±15 %) + variação de delay de fila; **NO-GO estrito** (não se usou p95 agregado 222,01 s) e **rollback individual às 23:11:07 UTC** para `batch1` (8 hosts), validado (`/ready` `ready`, `NRestarts=0`, serviços ativos, 31 virtuais READY a 180 s). **Lotes 3–4 não executados.**
- **Evidências:** `/var/backups/netvision/20261218-snmp-recovery-expansion/` e `.../lote2/`; relato completo em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) §Continuidade 2026-12-18.

### 2.4 Comparação Zabbix/Grafana

- **Status:** pendente. O token Zabbix configurado retornou `Not authorized` (Zabbix 6.0.33); Grafana não está configurado no servidor.
- **Próximo passo:** obter credencial válida (ou fonte equivalente) e comparar amostras da janela do piloto de forma read-only; registrar limitações sem credenciais.
- **Evidência já existente:** comparação de painéis virtuais com séries Zabbix/Grafana em ciclos anteriores (ex.: 443/443 amostras de virtuais conferidas contra a soma dos membros; divergências relativas documentadas em painéis específicos), sem credenciais nos relatórios.

### 2.5 Falha preexistente de `BHE-VTA-6730-MPLS-02`

- **Status:** equipamento sem coleta desde antes do piloto (`10.100.101.1` inalcançável; `DeviceSourceHealth=FAILED`; 0 interfaces/0 amostras).
- **Próximo passo:** investigação de conectividade/equipamento por equipe responsável; não é bloqueio do piloto. Não alterar inventário/configuração sem autorização.

### 2.6 Coleta seletiva de 60 s — proposta preparada (não implementada)

- **Documento:** [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md) — perfis por equipamento/interface/categoria de métrica, ownership único para não duplicar com a coleta de 180 s, lease/fencing, orçamento de recursos, fases, critérios e rollback. **Nenhum código/flag/migration/perfil foi criado ou ativado.**
- **Dependência:** aprovação explícita, definição dos alvos críticos reais, decisão sobre a cadência AUTO de virtuais e resolução do incidente de rede/SNMP.

## 3. Próximas melhorias (com dependências e aprovação)

| Prioridade | Item | Dependência / critério de aprovação |
| --- | --- | --- |
| Alta | Integração definitiva à `main` | Aprovação do responsável; preservar/commitar as 115 alterações locais de `feature/physical-ne40e-m2k-b`; revalidar candidato `prep/integracao-main-20261217` (typecheck, build, API/Web); PR e merge normal, sem force push |
| Alta | **Publicação P0/P1 na IMPLANTAR — concluída** | Publicada e homologada em 2026-12-18 (API `c71fd0e1`, observer `rc-c71fd0e1…`, migration 56 em 18:47:11 UTC, governador compartilhado fail-closed, homologação real de 60 min); ver [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md). Repetir em outra operadora somente com autorização/pré-requisitos próprios |
| Alta | **Recuperação histórica — concluída** | Aplicada e homologada em 2026-12-18 (`55d8cb3b`/`6f4247b8`): 3.838 quarentenadas, 1.812 buckets em backup, 937 buckets alterados, 0 alteração em erros/descartes, idempotência comprovada, 31 virtuais validadas; ver [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) §4. Qualquer nova execução de `--apply` exige aprovação específica |
| Alta | **Confirmar causa da degradação de rede além do gateway** | Fase 2 (21:56 UTC) encontrou 0 % de perda em gateway/hops/18 hosts acessíveis e RTT baixo; causa raiz do incidente de 18/12 continua **não confirmada**; obter logs/CPU/CoPP dos saltos 172.20.0.1 → 172.16.0.249 → 172.16.0.5 → 10.200.200.253 e monitor contínuo; **não assumir causa externa sem evidência** |
| Alta | **Reduzir a variância de jitter/agendamento antes de retomar lotes** | Nova tentativa do Lote 2 (12 hosts) teve 642/642 tarefas OK e recursos/gráficos preservados, mas 2 hosts excederam p95 ≤230 s (`BHE-VTA-6730-MPLS-03` 239,07 s; `BHE-VTA-NE40-BRAS-01` 230,68 s) por jitter aleatório por ciclo ±15 % + delay de fila; **NO-GO estrito** e rollback às 23:11:07 UTC para 8 hosts. Avaliar com aprovação específica política de jitter/fase estável por host ou ajuste de vencimento sem rajadas, período de calibração e nova homologação de 60 min com os mesmos critérios (160–200 s médios/p95 ≤230 s, 0 sobreposição/skips, erros ≤2 %, recursos/gráficos preservados); não flexibilizar limites |
| Alta | Retomar expansão (Lotes 2–4) | Depende do item anterior e de nova autorização; aplicar preflight/backup, observação mínima de 60 min por lote, critérios sem flexibilização e rollback individual pronto; `BHE-VTA-6730-MPLS-02` fora até corrigir conectividade |
| Média | **Coleta seletiva de 60 s em interfaces críticas** | Proposta em [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md) preparada e **não implementada**; exige aprovação, alvos reais definidos, validação read-only de OIDs/custo, feature flag default `false`, orçamento de recursos, limite global de PDUs/s e piloto controlado; não duplicar coleta de 180 s |
| Média | **Cadência AUTO das interfaces virtuais — concluída** | **Publicada e homologada** (`49d128b3` na release `c71fd0e1`): reavaliação periódica, mediana robusta, escada canônica (inclui 60 s), 3 confirmações/15 %/cooldown 60 min, `effectiveFrom` para buckets futuros, auditoria/DTO; transição 378–392 s → 180 s; validações 558/558, 620/620 (Lote 2), 1.147/1.147 recente e 271/274 incidente pós-recuperação; 31/31 READY a 180 s inclusive após rollback; validar as 19 virtuais afetadas após a correção histórica **concluída** (0 contaminação) |
| Baixa | Pico transitório de load1 e warning recorrente do PostgreSQL/outbox | Na expansão, a manutenção horária de 13:17/14:17 UTC elevou load1 até 1,57 sem impacto; o pico histórico de 3,48 (00:16–00:18 UTC) coincidiu com janela de manutenção diária do sistema (sysstat/dpkg/fwupd) e não teve bloqueio/CPU alta; warning de outbox em 12:06 UTC segue padrão recorrente sem perda de dados; observar sem alterar produção |
| Média | Resolvedor de contexto G08 | Integração em staging sob flag por instalação; validar RBAC/sessão, projeção `resolvedContext` assinada, isolamento por operadora/utilizador, limites de 16 KiB e compatibilidade com clientes 0.2.0; **NO-GO** para injetar candidatos direto no worker |
| Média | AION/HERMES — ativação real controlada | Worker/gate pausados; autorização explícita para janela/modelo pago; credenciais reais provisionadas por canal seguro; manter kill switch, quotas, governador e rollback; sem fallback de provedor |
| Média | Revisão dos 9 painéis / 8 interfaces UNKNOWN | Confirmação do operador com evidência da mesma interface/serviço; não substituir automaticamente por nome, alias ou ifIndex aproximado |
| Média | Política de retenção e crescimento do PostgreSQL | Medir crescimento real após 24 h e expansão; decisão sobre retenção de `InterfaceMetricSample`/agregados; **não excluir histórico** para compensar crescimento; `--allow-drop` só com aprovação e backup |
| Baixa | Bancos QA inativos (4) | `pg_dump -Fc` individual + verificação + aprovação específica antes de `DROP DATABASE`; preservar produção e bancos ativos |
| Baixa | Catálogo de templates/dashboards por operadora | Manter núcleo genérico; novos catálogos específicos só em módulos de operadora, sem IDs obrigatórios da IMPLANTAR |
| Baixa | Revisão da cadeia de drop-ins e releases antigas | Confirmar referências em systemd/nginx/rollback; preservar releases ativas/rollback; não remover backups/histórico |
| Backlog | PPPoE — série temporal agregada por BNG | Avaliar tabela/agregação de contagens online com BNG, qualidade/frescor e operadora; preservar isolamento e não usar valores antigos como atuais; exige migration e aprovação |
| Backlog | PPPoE — sessões individuais (`search_pppoe_sessions`) | Manter **indisponível** até existir coleta real comprovada; investigar somente leitura: Huawei BRAS PPPoX, Juniper Subscriber Management, MikroTik PPP Active, RADIUS Accounting; não inventar OIDs/sessões; nunca desconectar sessões |
| Backlog | Otimização de polling/SSH lento e perfis | Medir hosts lentos (ex.: portas SSH divergentes) em leitura; qualquer alteração de inventário/configuração exige autorização; não aumentar frequência de todas as métricas indiscriminadamente |

## 4. Critérios gerais de aprovação para qualquer avanço

1. **Sem autorização explícita não há deploy, migration, restart de produção, alteração de equipamento, de outra operadora, de firewall/WireGuard ou de worker AION/HERMES.**
2. Toda mudança em produção exige preflight, backup verificado, janela controlada, rollback disponível e verificação pós-publicação da API, Web, MCP, MCP-VSI, Fast Observer, PostgreSQL e demais serviços dependentes.
3. Toda mudança de schema deve ser aditiva; `ifIndex` BIGINT nunca volta para INT4 após valores > INT4; `VACUUM FULL` e descarte de histórico não são permitidos sem política/backup.
4. Toda nova coleta deve preservar continuidade RX/TX, distinguir zero real de ausência de dados e respeitar limites de recursos e isolamento por operadora.
5. Toda funcionalidade de IA deve manter execução local das ferramentas no NetVision, validação/RBAC, rascunho como autoridade local, confirmação humana para gravar, limites de custo/tokens, kill switch e ausência de segredos no prompt.
6. A documentação deve ser atualizada no mesmo commit da alteração e validada contra links/segredos.
