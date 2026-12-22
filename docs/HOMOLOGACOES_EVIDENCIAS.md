# Homologações e evidências — índice consolidado

Este documento organiza as evidências essenciais, separando **testes aprovados**, **skipped**, **falhas preexistentes**, **laboratório**, **produção real** e **projeções**. Evidências grandes/logs completos permanecem nos caminhos externos indicados; o Git guarda apenas este índice, resultados resumidos, hashes e procedimentos de reprodução. Nenhuma credencial/segredo é registrada aqui.

## 1. Resultados de testes e build (árvore consolidada)

| Verificação | Resultado | Classificação |
| --- | --- | --- |
| API — suíte completa (`npm run test -w @gmj/api`) após P0/P1 e governador compartilhado | **350 arquivos passaram / 5.397 testes passaram**; 0 falhas; **21 arquivos / 132 testes skipped** | Aprovado; skipped por ausência de PostgreSQL/labs no host local |
| API — após separação de métricas de tráfego × erros/descartes (`55d8cb3b`/`6f4247b8`) | **350 arquivos / 5.399 testes passaram**; 0 falhas; **132 skipped**; typecheck API 0 erros | Aprovado; skipped por ausência de PostgreSQL/labs no host local |
| Web — suíte completa (`npm test -w @gmj/web -- --run`) | **162 arquivos / 1.923 testes passaram**; 0 falhas | Aprovado |
| MCP (`tools/mcp-netvision`) | **63/63** (server, VSI dedicado, listen/socket, ferramentas VSI); script npm padrão roda apenas `server.test.ts` (12) | Aprovado |
| Typecheck API/Web/shared | **0 erros** | Aprovado |
| Build completo (`npm run build`) | API, shared, snapshot-renderer, Web e MCP concluídos | Aprovado |
| Instalação reproduzível | `npm ci` + `npm run db:generate` + `npm run build` em árvore limpa | Aprovado |
| Hermes G04-B (`hermes-endpoint-g04b.cross.test.ts`) | **11/11** com fixtures externas compatíveis (TTL worker 330 s vs provider 310 s; schema dashboard V1/V2) | Aprovado; contrato operacional inalterado |
| SNMP paralelo — direcionados | `snmp-parallel-poller.test.ts` 13/13; `snmp-poller.test.ts` 8/8; `snmp-service.test.ts` 56/56; `prisma-host-repository.test.ts` 18/18 (inclui lease/fence/heartbeat/stop) | Aprovado |
| Inventário/ifIndex — direcionados | `prisma-host-repository.test.ts` 14; `snmpv2c-discovery-adapter.test.ts` 15; `snmp-service.test.ts` 52; normalização BIGINT | Aprovado |
| BIGINT/OLT — direcionados | 87 testes direcionados; normalização de ifIndex alto; discovery `complete=false`; serialização JSON sem BigInt | Aprovado |
| AION G07-C2 | API 136 (120 AION + 16 allowlist/rotas); Web 13/13; HERMES Node 16/16; broker Python 4+5; smoke FAIL=0 | Aprovado |
| AION G04-B/G04-C/G05-B/G06 | G04-B 46/46 + 11/11; G04-C 17/17 + 13/13; G05-B ciclo real OK; G06 3/3 (RX/TX, óptica, repeat) | Laboratório/janela controlada |
| Interface virtual — validação | 443/443 amostras armazenadas conferidas contra soma dos membros; 1.612/1.612 amostras (29 virtuais, 6 h) exatas; 56/56 COMPUTIZE; 56/56 SAM02 | Produção real |

**Skipped**: os 21 arquivos/132 testes da API dependem de `DATABASE_URL`/PostgreSQL/laboratórios não disponíveis no host local; não são falhas de produto. O teste cruzado Hermes só roda quando o laboratório externo está presente; em checkout limpo é ignorado/condicional. Rodar em ambiente com banco/lab para cobertura completa quando necessário.

**Falhas preexistentes/corrigidas**: os 7 testes Hermes G04-B foram corrigidos por fixtures (11/11). A suíte API consolidada não tem falhas abertas. A coleta do `BHE-VTA-6730-MPLS-02` é falha operacional preexistente de conectividade, não de teste. A API Zabbix retorna `Not authorized` para o token atual (limitação de credencial, não de código).

## 2. Produção real — IMPLANTAR (2026-12-17/18)

| Item | Evidência / resultado | Caminho externo (preservado) |
| --- | --- | --- |
| Release API ativa (a partir da Fase 1 de 2026-12-18) | `snmp-metric-separation-55d8cb3b` (`SOURCE_SHA=c71fd0e1`; bundle `server.cjs` SHA-256 `d8742dc85a296337ba6d1bdd798ba0a4112105d248d59b564f60d75ace233e47`); releases anteriores `snmp-counter-integrity-c71fd0e1` e `snmp-parallel-pilot-5cae1eff` preservadas para rollback | `/opt/netvision-auto-activate/releases/snmp-metric-separation-55d8cb3b/` |
| Retenção SNMP ativa (Fase 1) | `/opt/netvision-snmp-retention/releases/55d8cb3b2856f13cc450d1af5e521933335aeaec` (bundle `snmp-retention-main.cjs` SHA-256 `080608850d04dc59d2d4a1997056425478412e7508c9e4db457fc75ac1d04c44`); anterior `102a5475…` preservada; scripts LF; `health`/`plan` OK | `/opt/netvision-snmp-retention/releases/`; backup de drop-ins em `/var/backups/netvision/20261218-snmp-recovery-expansion/pre-separation-deploy/` |
| Fast Observer ativo (a partir de 2026-12-18 18:48 UTC) | `rc-c71fd0e1…/runtime`; bundle SHA-256 `dd4ef246a05b8061a38027df155168dbe27eb3c1a697cdf467b712eec7976051`; `mode=OBSERVE`; `MITIGATION_FAST_RELEASE` atualizado; governador compartilhado via grupo `netvision-snmp` | `/opt/netvision-fast-observer/releases/rc-c71fd0e121de2fe9495f58b7fd189d03f219ae89/runtime` |
| Web ativa | release `4cc0de90` (inalterada) | `/opt/GMJ-NetVision-web-responsive/releases/` |
| Migrations | **56 aplicadas** desde 2026-12-18 18:47:11 UTC (`20261218120000_snmp_counter_integrity`: proveniência/quarentena + `InterfaceMetricHourlyBackup` + `SnmpRecoveryRun`); BIGINT em 3 colunas; `SnmpHostLease` + índice | `apps/api/prisma/migrations/`; estado em [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md) |
| BIGINT/OLT | 76 interfaces, 64 GPON, 64 ifIndex altos, 16 DISABLED sem amostra falsa, 48 com contadores válidos, 12 baixas; SNMP `CONNECTED`; rollback app-only exercitado | `/var/backups/netvision/20261217T192945Z-pre-ifindex-bigint.*`; `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/` |
| Interfaces reconciliadas | 43 fantasmas → `UNKNOWN`; 8 com histórico, 35 nunca amostraram; 9 painéis com referências preservadas; 4 IIE não eram fantasmas | `/var/backups/netvision/20261217T125527Z-pre-inventory-reconciliation-tables.dump` |
| Interfaces virtuais/dashboards | 31 ativas/4 arquivadas; `CLIENTES` v30/115; `UPLINKS BGP` v4/372; 25 painéis convertidos; 5 candidatos pendentes | [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md), [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md) |
| Piloto SNMP — janela 60 min | 224/224 tarefas OK; cadência 181–183 s; 0 sobreposição/erros/timeouts/baselines; RX/TX ±4,3% vs mesma hora do dia anterior; banco +13,8 MB/h; API RSS p95 1.060 MB; CPU API p95 44,8%; WAL pico 480 MB; 0 alarmes novos; 31 virtuais/OLT/2 dashboards preservados | `/var/backups/netvision/20261217-snmp-pilot-evidence.tar.gz`; `C:\projetos\_virtual-publish\snmp-pilot-*` |
| Piloto SNMP — avaliação consolidada (13 h 58 min) | Encerramento antecipado em `2026-12-18 12:27 UTC`: **3.085/3.086 tarefas OK (99,97%)**, POLL 1.090/1.091 OK, 0 timeouts/skips; cadência 183–187 s médios (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤4); API RSS p95 1.092 MB, CPU p95 40,8%, memória disp. mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h; 0 resets/negativos; 31 virtuais ativas; 0 alarmes novos no piloto; 14 hosts sequenciais a ~375 s; **GO para expansão em lotes de 4 (ver linhas de execução abaixo)** | `/var/log/netvision-snmp-pilot-24h/{server.csv,tasks.jsonl,api-errors.log}` (snapshot 12:27 UTC: 822/3.086/1 linhas); monitor continua até 22:40:45 UTC |
| Expansão — Lote 1 (60 min, 12:57:46–13:58:10 UTC) | 8 hosts em allowlist; **439/439 tarefas OK** (0 erros/timeouts/skips); concorrência máx. 4; 0 sobreposição/duplicidade; lease máx. 4; cadência POLL 185,0–200,9 s médios (OLT 200,88 s, p95 223,76 s — ressalva), 0 gaps >240 s; RSS p95 1.042 MB, load1 p95 1,16/máx. 1,57, banco +22,6 MB/h; 31 virtuais READY/validadas (262/262); OLT 76/64; 0 alarmes novos; **PASS/GO com ressalva OLT** | `/var/log/netvision-snmp-pilot-24h/expansion-batch1-eval.json`, `expansion-batch1-report.txt`, `virtual-validation-20261218T125746Z.json`, `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/` |
| Expansão — Lote 2 (13:59:24–14:59:45 UTC) | 12 hosts em allowlist; degradação SNMP/rede a partir de ~14:38:55 UTC; **561 tarefas: 526 OK, 28 ERROR, 7 TIMEOUT**; delays até 203 s; cadência 197,85–224,04 s (3 hosts com gaps >300 s); 31 virtuais `DEGRADED`; Fast Observer `SNMP_ERROR`; recursos do servidor normais; **NO-GO; rollback às 15:04:26 UTC para `pilot.env.batch1` (8 hosts)**; API com **8 inicializações falhas** por `onReady` timeout (start inicial + 7 restarts) até subir no restart #8 (`NRestarts=8`, 15:07:02 UTC), MCP-VSI reiniciado após `reset-failed`; recuperação parcial às 15:21 UTC e no snapshot de 15:26:42 UTC (14 SNMP `CONNECTED`/5 `FAILED`, 31 virtuais `DEGRADED`, Fast `/health` 503 `SNMP_ERROR`, API `NRestarts=8` estável, 8 hosts em allowlist); **Lotes 3–4 não aplicados** | `/var/log/netvision-snmp-pilot-24h/expansion-batch2-eval.json`, `expansion-batch2-report.txt`, `expansion-incident-batch2.txt`, `expansion-batches.tsv`, `expansion-final-state.txt`; pacote `/var/backups/netvision/20261218-snmp-expansion-evidence.tar.gz` (SHA-256 `f1c161f5a6ea795511f5d34574ef373b07c08e9b634776b916b72a313c0a8ce8`) |
| Fase 1 — recuperação histórica aplicada (2026-12-18) | **3.838 linhas quarentenadas**, **1.812 buckets** preservados em `InterfaceMetricHourlyBackup`, **937 buckets** alterados (937 `sampleCount`, 166 taxas), **0 buckets de erros/descartes alterados** (21 linhas/95 buckets não nulos preservados), 2 `SnmpRecoveryRun` (apply `57748342-…` + idempotência `bd5a166d-…`); originais brutos byte-idênticos ao backup; máximo visível 169,22 Gbps (0 >1 Tbps/0 >110 % speed); virtuais 271/274 na janela do incidente (3 diferenças pequenas) e 1.147/1.147 na recente; 31 virtuais READY a 180 s; dashboards inalterados; **GO de execução** | `/var/backups/netvision/20261218-snmp-recovery-expansion/{backup-*,apply-result.json,apply-idempotence-result.json,dryrun-*,post-recovery-integrity.txt,virtual-validation-*-post-recovery*.txt,pre-separation-deploy/}`; [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4 |
| Fase 2 — diagnóstico da rede de gerenciamento (somente leitura, 21:56 UTC) | Gateway/hops/18 hosts SNMP acessíveis com **0 % de perda** (30 pings cada; RTT médio 0,27–7,64 ms; OLT 4,10 ms; jitter baixo); única perda 100 % = `BHE-VTA-6730-MPLS-02` (preexistente); rota de 8 saltos via `172.20.0.1 → 172.16.0.249 → 172.16.0.5 → 10.200.200.253 → …`; NIC/UDP sem erros; `DeviceSourceHealth` 18 `CONNECTED`/1 `FAILED`/3 `DISABLED`; logs de falha SNMP apenas do `BHE-02`; API/observer saudáveis; **causa raiz do incidente permanece não confirmada** | `/var/backups/netvision/20261218-snmp-recovery-expansion/{network-probes-20261218T215614Z.txt,network-stability-phase2.txt}` |
| Fase 3/4 — tentativa do Lote 2 (12 hosts, 22:03:08–23:05:23 UTC; rollback 23:11:07 UTC) | **642/642 tarefas OK** (0 erro/timeout/skip; POLL 240, PPP 121, MPLS 120, OPTICAL 119, DISCOVERY 12, BGP 30); concorrência máx. 4; 0 sobreposição/duplicata; leases máx. 4; cadência média 177,59–181,57 s (agregado 179,66 s; p95 agregado 222,01 s; máx. 247,15 s), **mas p95 por host >230 s em 2 hosts** (`BHE-VTA-6730-MPLS-03` 239,07 s/máx. 247,15 s; `BHE-VTA-NE40-BRAS-01` 230,68 s/máx. 246,38 s); POLL duração p95 máx. 21,43 s; delay máx. 48,78 s; **60.639** amostras 100 % Counter64/HC/0 >1 Tbps/0 >110 % speed; governador 3,25 req/s médios, máx. 8 reservas/2 por host/4 hosts, FAST nunca zerado, 0 erros; Fast Observer 367/367 saudável, `mirror.hits` 3.222→4.299, `fallbacks=309` (0 novos); 31 virtuais 620/620 validadas; OLT 76/64/60 amostradas; dashboards inalterados; recursos folgados; **NO-GO estrito** (sem flexibilizar p95≤230); rollback individual para `batch1` (**8 hosts**) validado: API `/ready`, `NRestarts=0`, serviços ativos, 31 virtuais READY a 180 s; **Lotes 3–4 não executados** | `/var/backups/netvision/20261218-snmp-recovery-expansion/lote2/{apply.json,pre-state.txt,monitor/,gov-categories/,eval-60min.json,eval-60min.stdout.txt,analyzer.stdout.json,virtuals-60min.txt,rollback.txt,post-rollback-state.txt}`; [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md) §Continuidade 2026-12-18 |
| Diagnóstico do incidente (somente leitura, 16:31 UTC) | Recuperação plena ~15:47 UTC: **18 SNMP `CONNECTED`/1 `FAILED` preexistente**, 31 virtuais `READY`, Fast Observer 200/`healthy=true`, 294/294 tarefas OK desde 15:50; ping 18/18 0% perda (RTT 0,36–7,75 ms), gateway 20/20 0% perda. Causas confirmadas: fallback 64→32 bits (25 polls/11 hosts/3.131 linhas; **47 amostras inválidas usáveis, 3 fisicamente impossíveis** — RNS-FLOR `Eth-Trunk1` 49.152,49 Gbps em 14:54:10; **201 buckets `InterfaceMetricHourly`** contaminados; virtuais sem contaminação direta, 19 a revalidar); startup da API dependente de SSH em `onReady`; coletor legado acelerado a 60–112 s e sem timeout por host; Fast pollers duplicados (API 5 s + observer 10 s); `AUTO` de virtuais sem recálculo. Causa da degradação de rede além do gateway **não confirmada** (servidor sem saturação: `ens18` 35–76 pps/<0,2 Mbps, UDP sem erros, PG sem erros/locks). Nenhuma correção aplicada; P0/P1/P2 aguardam aprovação | [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) (consultas SQL somente leitura, `journalctl`, `sar`, `/proc/<pid>/environ` filtrado, `ping`/`traceroute`; nenhum arquivo gravado em produção) |
| Limpeza definitiva | 4.001.248.131 bytes (~3,8 GiB) recuperados; disco 19,19 GB livres (18 GiB; 76% usados); 20 itens removidos | `/var/backups/netvision/20261217T194021Z-cleanup-evidence.tar.gz` (112K + `.sha256`); `.tsv` |
| Serviços | Estado em 16:31 UTC: API/Web/MCP-VSI 200, Fast Observer 200 (`healthy=true`), units ativas, PostgreSQL, MCP/MCP-VSI/readonly; API estável com `NRestarts=8` (8 inicializações falhas com `onReady` timeout: start inicial + 7 restarts) e unidades MCP-VSI reativadas com `reset-failed`+start; recuperação automática do Fast Observer às ~15:47 UTC sem restart; sem novos restarts após 15:07 UTC | Verificação registrada em [`CONSOLIDACAO_IMPLANTAR.md`](./CONSOLIDACAO_IMPLANTAR.md) e [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md) |
| AION/HERMES | G07-C2 publicado no consolidado; worker `operacional-3`/broker `operacional-2`/proxy `operacional-2`; gate pausado (`/readyz` 503) | Evidências HERMES em `/docker/hermes-agent-quhl/data/home/workspace/` (não copiadas para o Git) |

**Projeções** (não são resultados medidos): a cadência de 180 s deve aumentar a taxa de amostras de tráfego; a expansão para os demais equipamentos exige medir crescimento real de banco/WAL/CPU/RAM e limites de segurança antes de ampliar. Não usar projeções como homologação.

## 3. Homologação de laboratório (não produção)

- **AION/HERMES**: G01 offline, G03/G04-A laboratório, G04-B 46/46 + 11/11, G04-C 17/17 + 13/13, G05-A isolamento, G05-B ciclo real via WireGuard (janela controlada), G06 canário real 3/3, G07-A/B/C/C2 janela controlada, G08-A prova de viabilidade read-only. Detalhes e distinção publicado/homologado/preparado em [`AION_HERMES.md`](./AION_HERMES.md).
- **GRÁFICOS/interface virtual**: editor, virtualização, browser/Playwright, persistência de edição/duplicação, virtual manager, 3 consultas simultâneas, comparação visual; screenshots e resultados em `C:\Users\g_men\.copilot\session-state\6fa58105-098f-4fc5-99de-750cfb0e847a\files\screenshots-*` (artefatos de sessão, não versionados no Git).
- **Testes de laboratório**: validam lógica/contratos e não substituem a homologação real de produção; não usar dados sintéticos de canários G00–G06 no fluxo operacional.

## 4. Evidências de comparação com Zabbix/Grafana

- **Interface virtual (ciclos anteriores)**: comparação read-only via datasource Grafana/Zabbix existente à época; 443/443 amostras de virtuais conferidas contra a soma real dos membros; divergências medianas de RX ~0,7–1,4% em grande parte dos painéis; painéis `SEABORN-IP` TX e `NETFLIX-02` TX com divergência relativa alta permaneceram sem conversão. Scripts/resultados em `C:\projetos\_virtual-publish\r2\` e `C:\projetos\_f3c\repo\docs\GRAFICOS_OPERACAO.md`.
- **Piloto SNMP (2026-12-17/18)**: **avaliação consolidada encerrada antecipadamente em 2026-12-18 12:27 UTC** (janela de ~13 h 58 min); comparação direta ainda pendente. O token Zabbix configurado retornou `Not authorized` em `host.get` (Zabbix 6.0.33) tanto em `AUTH_FIELD` quanto em `Bearer`; não há Grafana configurado no servidor. Nenhuma credencial foi registrada nos relatórios. Validação alternativa feita contra amostras brutas do banco, cadência real, limites físicos das interfaces e comparação com a mesma janela do dia anterior. Repetir quando houver credencial válida.

## 5. Falhas preexistentes e limitações conhecidas

- **`BHE-VTA-6730-MPLS-02`**: sem coleta; IP de gestão `10.100.101.1` inalcançável (ping 100% de perda), `DeviceSourceHealth=FAILED`, 0 interfaces/0 amostras; mensagem `SNMP error connecting`. Não é regressão do piloto; nenhuma alteração foi feita; fora do plano de lotes até restabelecer a conectividade.
- **Incidente de conectividade SNMP/rede durante o Lote 2 (2026-12-18 ~14:39–15:47 UTC)**: degradação generalizada afetando hosts do piloto/Lote 1/Lote 2, sequenciais e Fast Observer; 28 ERROR/7 TIMEOUT na janela; recursos do servidor normais; rollback do Lote 2 executado (15:04:26 UTC) e recuperação plena ~15:47 UTC. Diagnóstico somente leitura concluído em 16:31 UTC (`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`) com causas de código confirmadas (fallback 32 bits, startup `onReady` dependente de SSH, aceleração do sequencial, Fast duplicado, `AUTO` de virtuais) e hipótese de rede além do gateway não confirmada; Lotes 3–4 não aplicados; expansão pausada até implementação/validação das correções P0 e nova autorização. Evidências em `expansion-incident-batch2.txt`, `expansion-batch2-eval.json` e no relatório de diagnóstico.
- **Cadência AUTO das interfaces virtuais**: valor armazenado (378–392 s) não é recalculado automaticamente quando a cadência real dos membros melhora; permaneceu íntegro e sem zeros artificiais no Lote 1, mas não acompanhou automaticamente a aceleração dos membros. Ver [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md) e [`ROADMAP.md`](../ROADMAP.md).
- **Ressalvas do piloto SNMP**: (1) 1 erro de POLL em 1.091 (0,09%) no `VTA-MX204-BGP-01` em `2026-12-18 12:05:58–12:06:24 UTC`, coincidente com warnings transitórios do PostgreSQL e com o mesmo padrão do evento de outbox de `2026-12-16`, sem lacuna de dados (604 interfaces persistidas; próxima coleta 187 s depois); (2) load1 máximo 3,48 em duas amostras isoladas (`00:16–00:18 UTC`, limite 3,0; p95 2,15/média 0,61), durante manutenção horária/atividade do sistema, sem impacto em CPU/RAM/coletas; (3) 1 alarme novo fora do piloto (`BHE-MQT-6730-MPLS-01`, RX errors 13,4/min, `10:26:51 UTC`), sem relação com o piloto.
- **9 painéis / 8 interfaces UNKNOWN**: sem substituta equivalente comprovada; referências e histórico preservados; não substituir automaticamente (ver [`UNKNOWN_INTERFACE_PANELS.md`](./UNKNOWN_INTERFACE_PANELS.md)).
- **4 bancos QA inativos**: preservados; remoção bloqueada até backup individual verificado + aprovação específica.
- **ACs possivelmente obsoletos (MPLS)**: achado separado de 2026-11-09; persistência só faz upsert; não corrigido nesta fase (ver [`INVENTARIO_AC_OBSOLETOS_SNMP.md`](./INVENTARIO_AC_OBSOLETOS_SNMP.md)).
- **AION/HERMES**: worker/gate pausado; G08-A não instalado; ativação permanente, modelo pago e mudanças de contrato exigem autorização específica.
- **Comparação Zabbix/Grafana**: pendente de credencial válida.
- **Integração à `main`**: candidato `prep/integracao-main-20261217` aguardando aprovação; preservar 115 alterações locais de `feature/physical-ne40e-m2k-b`; revalidar antes do merge.

## 6. Evidências externas essenciais (caminhos e hashes)

### 6.1 IMPLANTAR (servidor)

- Backups completos: `/var/backups/netvision/20261217T192945Z-pre-ifindex-bigint.*` (BIGINT), `/var/backups/netvision/20261217T211358Z-pre-snmp-pilot.*` (piloto), `/var/backups/netvision/20261217T184937Z-virtual-pre-conversion-dashboards.dump` (conversões), `/var/backups/netvision/20261217T184839Z-validator-api-*`, `/var/backups/netvision/20261217T194021Z-cleanup-evidence.tar.gz` e `.tsv`.
- Pacotes de rollback: `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`, `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/` (`patch-snmp-pilot.sh`, `monitor-24h.sh`, `release.env`, bundle/sourcemap, migration), `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/` (`pilot.env.batch0..4`, `rollback-batch.sh`, README, cópia do drop-in).
- Piloto: `/var/log/netvision-snmp-pilot-24h/`, `/var/backups/netvision/20261217-snmp-pilot-evidence.tar.gz`, `/etc/netvision-snmp-pilot/pilot.env`.
- Expansão 18/12: `/var/log/netvision-snmp-pilot-24h/expansion-before.txt`, `expansion-batch1-eval.json` (+ `-report.txt`), `expansion-batch2-eval.json` (+ `-report.txt`), `expansion-incident-batch2.txt`, `expansion-batches.tsv`, `expansion-final-state.txt`, `virtual-validation-20261218T125746Z.json`; pacote de evidência `/var/backups/netvision/20261218-snmp-expansion-evidence.tar.gz` (SHA-256 `f1c161f5a6ea795511f5d34574ef373b07c08e9b634776b916b72a313c0a8ce8`, `.sha256` ao lado; preservado, não versionado).
- Releases: `/opt/netvision-auto-activate/releases/` (ativa + rollback preservados), `/opt/GMJ-NetVision-web-responsive/releases/` (ativa `4cc0de90` + rollback `33d2499a…`).

### 6.2 Desenvolvimento/evidências locais (não versionar logs/dumps)

- `C:\projetos\_virtual-publish\` — evidências e logs de BIGINT, limpeza, piloto SNMP, validações e integração (`integration-*.log`, `snmp-pilot-*`, `r2/`, `r3-*`, `r4-*`, `r5-*`, `r6-*`).
- `C:\projetos\_f34\km\docs\RELATORIO-AUDITORIA-PPPOE-OPERADORAS.md` — relatório histórico consolidado (§1–§55) com decisões/evidências; `km/docs/hermes/` — contrato v0.1.0/v0.2.0, schemas e fixtures.
- `C:\projetos\_g04b`, `_g04c`, `_g05b`, `_g07a` — pacotes/evidências de laboratório AION/HERMES; `C:\projetos\_f34\km\docs\AION-GRAFICOS-ARQUITETURA-GMJ-AION.md`.
- HERMES (host remoto, somente leitura): `/docker/hermes-agent-quhl/data/home/workspace/NetVision-G01…G06`, `aion-graficos/` (worker, broker, `context-resolver/CONTRATO-G08-A.md`), `data/skills/netvision-graficos/`. Não copiar segredos/volumes/arquivos de credencial.
- Sessão Copilot: `C:\Users\g_men\.copilot\session-state\6fa58105-098f-4fc5-99de-750cfb0e847a\files\` (inventários CSV, screenshots, proteção das 115 alterações locais); artefatos de sessão, não parte do Git.

### 6.3 Hashes de referência

- Bundle API BIGINT `e34a0103`: `1d464f6717d0d6a62de0f0b2747204f2e70bf6c9acf57528b94c55da3c5929c9`; sourcemap `594240f4c38e2a68fd28afa66f0db398428b91781a8a96459540de8729553e31`.
- Bundle API BIGINT r2 `178bc5f2`: `4b32b14dffecf6a154ad6cc7e0f7ad5643fe30621b91ead8c2d95706f4dfa3b8`; sourcemap `41f63ca5def93b3da0469adf819c2152ceeb3cce339bfe90455d723cd38ffee6`.
- Bundle API piloto `5cae1eff`: `9e6aa5bced2c32b8050defcfab32a5490fcec884c4cf3d0c447e9ebfa8c1cca6`.
- Proteção das 115 alterações locais: `tracked-changes.patch` `7ec0d8fe3a52b96af099eaaf4300e5f97d645f50cf1a45224b790294faa27610`; `manifest.tsv` `97ba3539a7a29d18ed2fe7486206452de6cc7dee2a284bafcc06a572d1ce95fe`.

## 7. Reprodução dos testes principais

```bash
# árvore limpa
npm ci
npm run db:generate
npm run typecheck
npm run build

# suítes
npm test -w @gmj/api -- --run
npm test -w @gmj/web -- --run
node --import tsx --test tools/mcp-netvision/src/server.test.ts tools/mcp-netvision/src/vsi-dedicated.test.ts tools/mcp-netvision/src/vsi-tools.test.ts tools/mcp-netvision/src/vsi-dedicated-listen.test.ts

# direcionados SNMP/lease/inventário (exemplo; executar via workspace API)
npm test -w @gmj/api -- --run src/infrastructure/snmp/snmp-parallel-poller.test.ts
npm test -w @gmj/api -- --run src/infrastructure/persistence/prisma-host-repository.test.ts
```

- Testes que exigem PostgreSQL/laboratório devem ser executados em ambiente preparado; registrar skipped como skipped, nunca como aprovação de produção.
- Evidências de produção não devem ser reproduzidas por tentativa e erro em produção: seguir preflight, backup, janela e rollback documentados.

## 8. Correções P0/P1 SNMP — homologação local e dry-run (2026-12-18)

| Verificação | Resultado | Classificação |
| --- | --- | --- |
| API completa (`npm run test -w @gmj/api`) após correções P0/P1 + governador compartilhado | **350 arquivos / 5.397 testes passaram**; 0 falhas; **21 arquivos / 132 testes skipped** (PostgreSQL/laboratório ausentes no host local) | Aprovado localmente; skipped não é aprovação de produção |
| Direcionados SNMP/startup/Fast/virtuais/recuperação | **166 passaram, 1 skipped** (167): `snmp-service` 61, `snmp-parallel-poller` 18, `snmp-poller` 8, `snmp-governor` **15**, `fast-traffic` 30, `fast-observation-mirror-reader` 15, startup reconciler 5, virtuais AUTO/serviço/rotas, script de recuperação 4 | Aprovado localmente |
| Segurança/rotas públicas | `security-p0-auth-bypass.test.ts` **25/25** (inclui `GET /ready` na lista pública permitida) | Aprovado |
| Shared | **30 arquivos / 353 testes** passaram (`virtual-interfaces.test.ts` 12/12) | Aprovado |
| Web | suíte completa **162 arquivos / 1.923 testes** passaram; direcionado `chart-editor-virtual`, `chart-panel-virtual`, `virtual-interfaces-manager` 9/9 | Aprovado |
| MCP | `tools/mcp-netvision` script padrão **12/12** | Aprovado |
| Typecheck/build | `typecheck` API/shared/Web sem erros; `npm run build -w apps/api` OK (bundle do observer sem engine/SSH/comando; integração real skipped) | Aprovado localmente |
| Recuperação — dry-run read-only em produção (`2026-12-18T17:56:11Z`, `READ ONLY`, sem migration) | 25 polls/11 hosts; 3.179 fallback (3.131 não-sentinela = 1.436 baselines + 1.520 zeros + 175 positivas; 48 sentinelas); 659 pós-fallback (612 baselines + 47 inválidas); 3.838 candidatos/1.344 interfaces/1.812 buckets; 937 buckets mudariam (937 sampleCount, 166 taxas, 21 erros); máx. 49,15 Tbps/86,26 Tbps → 106,36/106,52 Gbps; 19 nomes de virtuais (18 ativas + MUVVI arquivada; 3 registros arquivados incl. 2 duplicatas SAM02), 0 amostras/0 agregados virtuais contaminados | **Dry-run executado; nenhuma escrita**; `--apply` bloqueado sem migration/aprovação |
| Configuração systemd | Leitura read-only de `EnvironmentFiles`/`Environment`/`/proc`; regra `EnvironmentFile=` > `Environment=` documentada; nenhuma unidade alterada | Investigação concluída |
| Produção (etapa local, antes da publicação) | Release `5cae1eff`, 55 migrations, allowlist 8 hosts, Lotes 3–4 não aplicados, 60 s não implementado; **nenhum deploy/migration/restart/escrita** naquela etapa | Histórico; publicação e homologação em §9 |

- O valor preliminar de **201 buckets / 178 interfaces** do diagnóstico não foi reproduzido por um critério SQL determinístico único; o dry-run de 1.812 buckets candidatos/937 alterações é o escopo reproduzível registrado em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md), sem flexibilização de critérios. Pendente de aprovação antes de qualquer `--apply`.
- Commits locais: `b15b7701`, `507fb518`, `bccf0539`, `49d128b3`, `9125efa8` + documentação; publicados nas branches oficiais de consolidação/integração, sem force push e sem merge na `main`.

## 9. Publicação e homologação real das correções P0/P1 — IMPLANTAR (2026-12-18)

- **Publicação controlada (18:47–18:48 UTC):** API `snmp-counter-integrity-c71fd0e1` (bundle SHA-256 `6778949c…`), Fast Observer `rc-c71fd0e1…` (bundle `dd4ef246…`), migration `20261218120000_snmp_counter_integrity` aplicada às 18:47:11 UTC (56ª), governador compartilhado fail-closed em `/run/netvision-snmp/governor-budget.json` (`0660`, grupo `netvision-snmp`, API + observer), backup verificado `20261218T183939Z-pre-snmp-p0-p1.*` (dump 1,5 GB, 960 entradas TOC, SHA-256 `5a6a2c39…`) e rollback individual em `/opt/netvision-auto-activate/rollback/snmp-p0-p1-c71fd0e1/`. Allowlist mantida em 8 hosts, concorrência 4, tráfego 180 s, auxiliares 360 s, descoberta 3600 s; política efetiva de automações preservada (conferida em `/proc/<pid>/environ`, não apenas em `systemctl show -p Environment`).
- **Validação do governador em produção:** arquivo real criado pelo observer (`netvision-fast-observer:netvision-snmp`, `0660`) e atualizado pela API, com até 2 PIDs em voo (pré-janela; na janela oficial, máx. 1 PID, com `FAST` e `POLL` no mesmo arquivo); teste isolado em `/run/netvision-snmp` confirmou reserva abandonada removida, arquivo corrompido fail-closed (`SNMP_GOVERNOR_BUDGET_CORRUPT`) e 60 aquisições concorrentes root+observer sem erros; evidência `/var/backups/netvision/20261218-snmp-p0-p1-homolog/governor-production-validation.json`.
- **Deduplicação Fast Observer:** o primeiro trecho revelou `mirror.hits=0`/`fallbacks` crescentes por falta de `SELECT` em `MitigationTrafficObservation` para `netvision_fast_observer` (`42501`); corrigido em 19:05:29 UTC com `GRANT SELECT` mínimo (sem escrita/restart), após o qual `mirror.hits` passou a crescer e `mirror.fallbacks` congelou; template `deploy/snmp-governor/50-fast-observer-read-grants.sql`, rollback `REVOKE`.
- **Homologação real de 60 min:** janela oficial `19:07:16–20:07:16 UTC` (reiniciada após a correção de permissão do espelho; pré-janela 18:48–19:05 registrada em `…-homolog/`), evidências em `/var/backups/netvision/20261218-snmp-p0-p1-homolog-final/{samples.jsonl,governor-summary.jsonl,final.json,homologation-summary.json}` e `…-homolog/{governor-production-validation.json,recovery-dryrun-post-migration.json}`; dashboards `CLIENTES` v30/115 e `UPLINKS BGP` v4/372 preservados; 31 virtuais `READY`; OLT 76/64; resultados consolidados no relatório [`PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md).
- **Resultado consolidado (GO):** 437/437 tarefas OK (0 erro/timeout/skip), cadência média 177,0–180,8 s (p95 205,4–232,8 s; máx. 244,0 s; 0 lacunas >300 s/sobreposições/duplicatas), 58.634 amostras 100% Counter64/HC (0 >1 Tbps; 0 negativas fora de baseline), governador 3,42 req/s médios (máx. 8 reservas/2 por host/4 hosts em voo; 0 erros; tokens `FAST` 6→3,75 no mesmo arquivo), Fast Observer 360/360 saudável (`failures=0`, `lateStarts=0`, `rejectedWrites=0`) com `mirror.hits` 50→1.125 e `fallbacks` congelado em 309 (0 novos), 31/31 virtuais `READY` a 180 s (558/558 amostras validadas, 0 divergências/duplicatas/zeros artificiais), OLT 76/64 e dashboards `CLIENTES` v30/115 / `UPLINKS BGP` v4/372 preservados; API/Web/MCP/MCP-VSI sem restart. Evidência: `/var/backups/netvision/20261218-snmp-p0-p1-homolog-final/`.
- **Recuperação histórica:** dry-run pós-migration em 18:51:42 UTC (`READ ONLY`, capabilities true): mesmos 3.838 candidatos/1.812 buckets/937 alterações, 18 virtuais ativas + MUVVI arquivada, 0 contaminação virtual; classificação detalhada em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §1.2; **nenhum `--apply`** (`quarantinedAt=0`, `InterfaceMetricHourlyBackup=0`, `SnmpRecoveryRun=0`).
- **Limitações:** testes PostgreSQL/laboratório continuam skipped (guardas exigem bancos descartáveis em `127.0.0.1:55439/55440`; a janela proíbe novos laboratórios/bancos); verificação visual autenticada dos dashboards não foi possível sem credencial de operador; página de login carregou e a integridade dos dashboards foi validada no banco/API. Servidor não foi reiniciado; recuperação de restart de API/observer foi validada e a persistência de `/run/netvision-snmp` no boot está garantida por tmpfiles.

## 10. Otimização do agendamento SNMP e expansão 8→18 hosts — IMPLANTAR (2026-12-18/20)

| Verificação | Resultado | Classificação |
| --- | --- | --- |
| Testes SNMP direcionados (`src/infrastructure/snmp`) | **32 arquivos / 359 passaram / 16 skipped** — fase em grade absoluta, jitter residual determinístico por slot (sem `Math.random`), simulação virtual de 60 min para 4/8/12/16/18 hosts com POLL 1–20 s e OLT 20 s (médias 179,8–180,16 s; p95 máx. 183 s; 0 sobreposição/erros), host inacessível com backoff, reinício sem rajada, slots perdidos descartados, métricas separadas com governador real, FAST sem starvation | Aprovado localmente |
| API completa | **350 arquivos / 5.406 testes passaram**, 0 falhas, 21 arquivos/132 skipped (PostgreSQL/laboratório ausentes). Numa execução intermediária sob carga, `vsi-mcp-web-e2e.test.ts` (cancelamento, timeout 5 s) falhou transitoriamente; passou isolado (72/72) e na suíte limpa | Aprovado localmente; skipped não é aprovação de produção |
| Typecheck/build | API/shared/Web sem erros; `npm run build -w @gmj/api` OK — `server.cjs` SHA-256 `f8c786ae792d2370c3e41e79b075d48614042af821cfa218f550506dc516ff48`; `snmp-retention-main.cjs` inalterado (`08060885…`) | Aprovado localmente |
| Publicação controlada (2026-12-18 23:35 UTC) | Release `snmp-scheduler-0d5c5744` (`SOURCE_SHA=0d5c5744…`), `SNMP_POLL_JITTER_RATIO=0.01` em `pilot.env`/`batch0..4`, drop-in novo (último na ordem), `governor.env` mantido, backup `20261218-snmp-scheduler-0d5c5744/`, rollback `rollback/snmp-scheduler-0d5c5744/README-rollback.txt`; `/ready` `ready` 23:35:53 UTC, `NRestarts=0`, HTTP 200, 31 virtuais READY, OLT 76/64 | Publicado |
| Janela 8 hosts (23:38:10–00:38:10 UTC, 18/12) | 439 tarefas (438 OK, 1 ERROR `DISCOVERY` MX204), 0 sobreposição/duplicata, conc. máx. 4; **p95 por host 180,62–214,31 s** (médias 179,83–180,09 s); planejado exato 180000 ms; residual máx. 1,33 s; 58.972 amostras 100 % Counter64/HC (0 >1 Tbps); 620/620 virtuais; governador 2,88 req/s/máx. 23,48 tokens/s/6 reservas/2 por host/4 hosts/FAST 3,64–6; Fast Observer 360/360 saudável; load1 p95 2,79/máx. 3,62; RAM 4,73 GB; disco 13,60 GB; WAL 141 MB; DB +22 MB/h | **GO** |
| Janela Lote 2 — 12 hosts (00:42:12–01:42:12 UTC, 19/12) | **642/642 OK**; **p95 por host 180,61–193,10 s** (médias 179,43–180,12 s); OLT X15 p95 182,26 s; 60.143 amostras 100 % HC/64; máx. 138,37 Gbps; 620/620 virtuais; governador 2,70 req/s/máx. 20,72 tokens/s; load1 p95 1,04/máx. 1,56; RAM 4,77 GB; disco 13,58 GB; WAL 128 MB; DB +24,26 MB/h; 0 restarts | **GO** |
| Janela Lote 3 — 16 hosts (01:46:00–02:46:00 UTC, 19/12) | **854/854 OK**; **p95 por host 180,34–200,11 s** (médias 179,15–180,42 s); OLT X15 p95 188,22 s; 60.591 amostras 100 % HC/64; máx. 133,01 Gbps; 620/620 virtuais (janela estendida a 02:48Z para o bucket 02:45:00 cujos membros foram coletados às 02:46:07); governador 2,68 req/s/máx. 21,90 tokens/s; Fast Observer 0 gaps >15 s na janela; load1 p95 1,28/máx. 1,77; RAM 4,69 GB; disco 13,49 GB; WAL 160 MB; DB +20,73 MB/h | **GO** |
| Janela Lote 4 — 18 hosts (01:41:38–02:41:38 UTC, 20/12) | **948/948 OK**; **p95 por host 184,41–210,43 s** (médias 179,34–180,91 s; piores `BHE-VTA-6730-MPLS-01` 210,43 s e `BHE-LIKEE-6730-MPLS-01` 208,47 s); OLT X15 p95 185,37 s; 60.260 amostras 100 % HC/64; máx. 130,55 Gbps; 620/620 virtuais; governador 2,67 req/s/máx. 22,61 tokens/s/6 reservas/2 por host/4 hosts/1 PID/FAST 3,63–6; Fast Observer 360/360 saudável (gaps >15 s +45 = aliasing); load1 p95 1,22/máx. 1,80; RAM 4,69 GB; disco 12,89 GB; WAL 240 MB; DB +34,96 MB/h; 0 restarts; dashboards `CLIENTES` v30/6 e `UPLINKS BGP` v4/78; SNMP 18 `CONNECTED`/1 `FAILED`/3 `DISABLED` | **GO — expansão concluída** |
| Estabilidade de 24 h (16 hosts) | 20.197 tarefas (20.196 OK; 1 ERROR `DISCOVERY` MX204 em 19/12 08:01 UTC); **p95 por host 182,42–193,55 s**, máx. ≤223,23 s, residual máx. 1,80 s, 0 lacunas >240 s; 1.378.671 amostras, 0 >1 Tbps; 31/31 virtuais READY; `NRestarts=0` | Evidência adicional |
| OLT X15 — ressalva anterior | p95 232,81 s (P0/P1) → 180,62 / 182,26 / 188,22 / **185,37** s (8/12/16/18 hosts) e 190,17 s (24 h) | Reconciliada |
| Divergências virtuais históricas (3/274) | `DOS-LINKS-TOTAL` (380 s), `ELETRONET` (389 s), `INFINIT-CONFINADO` (381 s) = amostras na grade antiga; recomputadas com a cadência histórica reproduzem exatamente os valores armazenados; 0 alterações | Investigação encerrada |
| Gaps >15 s do Fast Observer | produtor ~5,03 s estável (0 gaps >12 s em 8.914 linhas); consumidor 10 s → aliasing 15,0–15,6 s; `failures/lateStarts/rejectedWrites=0`, `fallbacks=309` congelados | Investigação encerrada; frequência preservada |
| Observações não bloqueantes | 3 Vlanif (`RNS-FLOR Vlanif3048`, `RNS-UAY Vlanif3048`, `SPO-EQUINEX-6730 Vlanif4005`) com `speedBps=1 Gbps` × tráfego ~5 Gbps → sentinela `-1` (guarda P0/P1, preexistente); `DISCOVERY` raro com erro no `VTA-MX204-BGP-01` (2 em ~28 h); disco livre 12,89 GB; DB +25–35 MB/h | Registrar/observar |

- **Evidências remotas:** `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/` (`pre-state.txt`, `post-deploy.txt`, `jitter-after.txt`, `new-release-hashes.txt`, `dropin-order-tail.txt`, `virtual-divergences-investigation.txt`, `fast-observer-gaps-investigation.txt`, `hosts8-60min/`, `lote2/`, `lote3/` + `analyzer-24h.txt`, `lote4/`; cada lote com `monitor/{samples.jsonl,governor-summary.jsonl,final.json,meta.json,lot-summary.json}`, `tasks-combined.jsonl`, `eval-60min.json`, `eval-60min.stdout.txt`, `virtuals-60min.json`, `virtuals-60min.txt`, `analyzer.stdout.txt`, `decision.txt`); backup/rollback em `/opt/netvision-auto-activate/rollback/snmp-scheduler-0d5c5744/`.
- **Ferramentas de avaliação:** avaliador oficial `eval_window.py` (cópia com `--out`/`--tasks`), `validate_virtuals.py` (cópia com `--out`; janela deve estender-se por uma cadência além do último bucket para incluir os membros coletados após o fim da janela), analisador próprio (tarefas/POLL por host, governador a 200 ms, recursos, PostgreSQL, ping) — scripts temporários em `/tmp/nv-sched-0d5c5744/` removidos ao final; as consultas SQL foram somente leitura (`default_transaction_read_only=on`).
- **Limitações:** testes PostgreSQL/laboratório seguem skipped; verificação visual autenticada dos dashboards não realizada por ausência de credencial de operador (integridade validada por banco/API/validador); causa raiz da rede de 18/12 não confirmada.
## 11. Coleta seletiva SNMP por interface — validação local (2026-12-20)

Implementação em código/testes, **sem deploy/migration/ativação** ([`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md)).

| Verificação | Resultado |
| --- | --- |
| Suíte API completa (`npm test -w @gmj/api`) | **355 arquivos passaram, 21 skipped (376)**; **5.460 testes passaram, 132 skipped** (skips = PostgreSQL/labs sem `DATABASE_URL`, baseline); 0 falhas |
| Suíte Web completa (`npm test -w @gmj/web`) | **163 arquivos, 1.932 testes**; 0 falhas (TopBar atualizado para a nova aba "Coleta SNMP": 8 botões na navegação) |
| `@gmj/shared` | **31 arquivos, 362 testes**; 0 falhas |
| Typecheck (`shared`, `api`, `web`) | 0 erros |
| Build da API (`npm run build -w @gmj/api`) | concluído (`server.cjs` 3,62 MB + workers) |
| Build Web (`npm run build -w @gmj/web`) | concluído (`Compiled successfully`, TypeScript OK, 6 páginas estáticas geradas) |
| Testes novos — coleta seletiva | `snmp-collection.test.ts` 9/9; `snmp-collection-service.test.ts` 10/10; `snmp-selective-poller.test.ts` 13/13; `snmp-service.selective.test.ts` 12/12; `snmp-collection-routes.test.ts` 5/5; `snmp-host-limiter.test.ts` 4/4; `snmp-collection-api.test.ts` 9/9 |
| Testes novos — Vlanif/virtuais/trava | `interface-capacity.test.ts` 9/9 (+5); `traffic-rate.test.ts` (+3); `virtual-interface-auto-cadence.test.ts` (+1: todos os membros a 60 s → AUTO 60 s); `snmp-parallel-poller.test.ts` (+1: `hostLock`) |
| Não executado | Testes PostgreSQL/laboratório (21 arquivos skipped pelo guard existente), homologação real na IMPLANTAR e qualquer deploy/migration (aguardam aprovação) |

## 12. SSH em MikroTik RouterOS — diagnóstico e validação local (2026-12-21)

Diagnóstico somente leitura em produção e correção em código/testes (commit `9123171d`), **sem deploy/migration** ([`SSH_MIKROTIK_ROUTEROS.md`](./SSH_MIKROTIK_ROUTEROS.md)).

| Verificação | Resultado |
| --- | --- |
| Evidência de produção (leitura) | `Device` `CCR 1036 - SERVIDOR`: `vendor=Mikrotik`, `model=CCR 1036`, `sshHost=172.20.0.1`, `sshPort=2222`, `sshEnabled=true`, `sshContextCommand=null`, credencial presente; `DeviceSourceHealth` SSH `FAILED`/`SSH connection timeout` (00:32:12 UTC) e SNMP `CONNECTED` (00:34:53 UTC); 3 `POST /api/hosts/<id>/test/ssh` no log da API (00:30:22/00:31:18/00:32:04 UTC) respondendo 200 em 7,85–7,96 s |
| Sonda SSH (somente leitura) | `ready` em ~1,77 s; keepalive `keepalive@openssh.com` sem resposta em ~3,77 s e ~5,77 s; `Keepalive timeout` (`client-timeout`) em ~7,78 s; shell de canal cru sem prompt (banner + `ESC[6n`); `exec('system identity print')` → `name: DMZ SERVIDORES E TELEFONIA`, exit code 0 |
| Fontes SSH na IMPLANTAR (00:35 UTC) | `CONNECTED` 14, `FAILED` 4 (`CCR 1036 - SERVIDOR`, `IIE-VSR-X15-OLT-01`, `VTA-MX204-BGP-01`, `RNS-UAY-6720-MPLS-01`), `CONFIGURED` 1 (`BHE-VTA-6730-MPLS-02`), `DISABLED` 4 |
| Suíte API completa (`npm test -w @gmj/api -- --run`) | **358 arquivos passaram, 21 skipped (379)**; **5.488 testes passaram, 132 skipped (5.620)**; 0 falhas |
| Typecheck (`npm run typecheck -w @gmj/api`) e build (`npm run build -w @gmj/api`) | 0 erros; build concluído (`server.cjs` 3,63 MB + workers) |
| Testes novos | `ssh-client-exec.test.ts` 10/10; `mikrotik-routeros.test.ts` 5/5; `snmp-service.ssh-vendor.test.ts` 4/4 |
| Testes estendidos | `ssh-interface-service.test.ts` 20/20 (+7 MikroTik); `ssh-client-impl.test.ts` 25/25; `credential-governance.test.ts` 6/6 (inventário revisado: 3 pontos em `ssh-interface-service.ts`) |
| Não executado | Publicação na IMPLANTAR/outras operadoras, homologação real do **Testar SSH** no `CCR 1036` e aplicação nas demais operadoras (aguardam aprovação) |

## 13. Publicação e homologação real do SSH MikroTik RouterOS — IMPLANTAR (2026-12-21)

Relatório completo: [`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md). **Parecer: GO — IMPLANTAR.** SPEEDYWAY, VNT e ITOP **não** alteradas.

| Verificação | Resultado |
| --- | --- |
| Release publicada | `/opt/netvision-auto-activate/releases/ssh-mikrotik-340207dd` — `SOURCE_SHA=340207dd8c4c23b64793a255fd4a9f0be3ba0dc5` (branch `release/ssh-mikrotik-20261221`, cherry-pick de `9123171d` sobre `0d5c5744`, **sem migration**); `server.cjs` SHA-256 `5645a592f904485bc5c1eaaeece94b73bfac59589a225ad724121df9806d193f`; retenção inalterada (`08060885…`) |
| Testes na base de produção (`340207dd`) | Suíte API **353 arquivos / 5.434 testes** passaram (21/132 skipped); typecheck 0 erros; build OK; marker check no bundle (`system identity print` 2, guarda MikroTik 1, `executeExec` 4, sem `keepaliveInterval: 2_000`) |
| Deploy | drop-in `…-ssh-mikrotik-api.conf`; `/ready` `ready` às **2026-12-21T00:57:09Z** (PID 70697, `NRestarts=0`); dependentes iniciados; API `/health`/`/ready` 200, Web/MCP/MCP-VSI 200, Fast Observer `healthy=true`, 9 units `active`, 0 erros level ≥ 50, 56 migrations |
| `Testar SSH` real (CCR 1036) | `POST /api/hosts/host-a05d2f90-0daf-4d18-849f-e45e806bbdb1/test/ssh` → HTTP 200 em **1.814 ms** às `00:57:36.763Z`: `state=CONNECTED`, `SSH RouterOS respondeu (identidade: DMZ SERVIDORES E TELEFONIA)`; `DeviceSourceHealth` SSH `CONNECTED`; distribuição SSH 14→**15** CONNECTED, 4→**3** FAILED |
| Monitor de 60 min (00:58:04–01:58:24 UTC, 119 amostras) | `/health` 200, `/ready` `ready`, `degraded=false`, Web/MCP 200, SSH do CCR `CONNECTED` e SNMP 19/1/3 em **119/119**; PID 70697 e `NRestarts=0` em 119/119; 9 units `active` 119/119; load1 médio 0,64 / p95 1,08 / máx 1,58; disco 12,69–12,73 GB livres. Fast Observer `healthy=true` em 118/119 — 1 amostra `false` às 01:18:01Z por 2 `PERSISTENCE_ERROR` (01:17:39–46Z, rajada de transições, load1 1,43), recuperado no ciclo seguinte (`lastError=null`, `lateStarts=0`, `rejectedWrites=0`, `failures=2` estável até 12:22Z) |
| Coleta SNMP na janela | 970 tarefas, 0 não-OK (POLL 366, PPP 192, MPLS 183, OPTICAL 181, BGP 30, DISCOVERY 18); 18 hosts, POLL n=19–20, média 179,8–180,6 s, p95 por host 183,3–204,2 s (≤230 s), máx 204,2 s; `collectionMs` p95 6,6 s; `governorWaitMs` p95 29,3 s; `queueDelayMs` p95 33,9 s |
| Integridade | 31/31 virtuais `READY`; dashboards `CLIENTES` v30 e `UPLINKS BGP` v4; OLT X15 76 interfaces / 64 GPON; 56 migrations; banco 16 GB; amostras gravadas até 12:22:46Z (4 s antes da reavaliação) |
| Reavaliação ~11,5 h depois (12:21–12:22 UTC) | API `active` PID 70697 `NRestarts=0`, `/health` 200, `/ready` `ready`, units `active`, Fast Observer `healthy=true`, SSH do CCR `CONNECTED` desde 00:57:36Z, disco 13 GB livres, RAM 4.821 MB, load1 0,73, 56 migrations |
| Evidências | `/var/backups/netvision/20261221-ssh-mikrotik-340207dd/` (`pre-state.txt`, `pre-hashes.txt`, `new-release-hashes.txt`, `ready-post.json`, `post-deploy.txt`, `ssh-test-result.json`, `ssh-health-after.txt`, `monitor.jsonl`, `monitor-summary.txt`, `tasks-window.jsonl`, `tasks-summary.txt`); rollback `/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/README-rollback.txt` |
| Não executado | Publicação em SPEEDYWAY/VNT/ITOP (checklist §6 de `SSH_MIKROTIK_ROUTEROS.md`, aguarda aprovação); migration (não há); coleta seletiva/Vlanif (não incluída nesta release — incluída na publicação seguinte, §14; a VNT recebeu apenas esta correção SSH em 2026-12-21 15:07 UTC, ver §14) |

## 14. Publicação e homologação real da coleta SNMP seletiva por interface — IMPLANTAR (2026-12-21)

Relatório completo: [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md). **Parecer: GO — IMPLANTAR (piloto de 15 interfaces em 6 hosts, 60 s).** SPEEDYWAY/ITOP não alteradas; a VNT recebeu somente a correção SSH MikroTik em release própria (`vnt-ssh-mikrotik-c0b56a5f`, 15:07 UTC — §17 do relatório).

| Verificação | Resultado |
| --- | --- |
| Release publicada | API `/opt/netvision-auto-activate/releases/snmp-selective-41b1cdd1` (`SOURCE_SHA=41b1cdd169e85a9ae5d3e924bf20555851330457`; commits `752ee308`/`e98d149f`/`41b1cdd1` sobre `545eda08`; `server.cjs` SHA-256 `e585d9d02baee2a09c3a4a4e185ae931c6b717766d8ce965b5beffb072d464b3`); Web `545eda08…`; drop-ins `…-snmp-selective-api.conf` → `…-fix1` → `…-fix2` → `…-fix3` (ativo) e Web `…-snmp-selective-web.conf`; releases anteriores intactas |
| Migration | `20261220120000_snmp_selective_collection` (aditiva) aplicada às 2026-12-21 12:51:53 UTC → **57 migrations**; 3 tabelas novas; nenhum dado existente alterado; backup verificado (2 dumps + TOC + sha256) |
| Flag e piloto | `SNMP_POLL_SELECTIVE_ENABLED=false` às 12:51:48 → `true` às 13:08 UTC; 15 interfaces em 6 hosts a 60 s (Lote 1 10 interfaces 13:07 UTC; Lote 2 +5 às 13:12:16 UTC) → 6 grupos, 8 req/min, 0,133 req/s; `BHE-VTA-F1A-BGP-01 Eth-Trunk1.2193` fora (`UNKNOWN`/0 amostras) |
| Correções de agendamento na homologação | `752ee308` (anti-starvation), `e98d149f` (1 vaga reservada + `auxHoldHostIds`), `41b1cdd1` (reancoragem da grade) — 60 testes nos 4 arquivos; suíte API 358 arquivos/5.491 testes (21/132 skipped) em `752ee308`; typecheck 0; build OK |
| Run 1 (13:42:18–14:45:18 UTC, `snmp-selective-752ee308`) | 383 tarefas seletivas OK; execução p95 65,1–89,3 s; **mas** 23 ciclos descartados pelo guarda de 45 s → p95 de amostra 87,0–113,2 s em 8/15 interfaces (máx 114,3 s); POLL normal p95 185,3–197,3 s; 0 erros ≥50 |
| Run 2 — janela oficial (14:57:43–15:57:43 UTC, `snmp-selective-41b1cdd1`) | 246 amostras/15 s (14:57:43–15:58:58 UTC): `/ready` `ready` 246/246, `degraded=false`, 9 units `active`, PID 33910 único, `NRestarts=0`, SSH CCR `CONNECTED` 246/246, Fast Observer saudável 246/246, 15 políticas, `CLIENTES` v30/`UPLINKS BGP` v4. **369 tarefas seletivas OK** (0 skipped/0 falhas, 554 GETs, 923 amostras); por interface n=61–62, média 59,99–60,02 s, **p95 60,25–66,17 s**, máx. 68,08 s, 0 lacunas > 90/120 s, 0 dup, 100 % 64/HC, 0 quarentena, 0 negativos, **0 interfaces reprovadas**. **POLL normal 974 tarefas 0 não-OK**, p95 por host 180,32–196,50 s (máx. 214,43 s). Governador 14.715 amostras 0 erros (global máx. 23 < 24; FAST mín. 3,621). `Vlanif4005` rx 6,99–7,78 Gbps, 0 neg. Gráfico RAW 60 s: 59 pontos/0 lacunas/cobertura 100 %. Disco 9.246→9.201 MB; banco +37 MB/61 min. Observação: reset de contadores do MX204 às 15:22–15:28 UTC (10 amostras baseline `-1`; virtual `SAM24H-SAM01-TOTAL` com 2 buckets de lacuna real — 24/246 amostras com 30/31 READY — recuperada em 15:30). Evidências em `homolog/` (Run 2), `homolog/ui-final/`, `homolog/final-checks.txt`. **Parecer: GO.** |
| Web/API — área Coleta SNMP | Seleção de equipamentos, pesquisa, multi-seleção, lote, perfis 60/120/180/300/600 + personalizado (240 s testado/removido), retorno ao padrão, herança, configurada × observada, persistência após reinícios; isolamento por operadora 409; 401 sem sessão; 400 cadência inválida; RBAC coberto por testes; 0 erros de console/página; capturas em `.../20261221-snmp-selective-545eda08/ui/` |
| Vlanif | `SPO-EQUINIX-6730-MPLS-01 Vlanif4005` deixou de gravar `-1` (antes 222/222) e reporta rx reais; RNS-FLOR/RNS-UAY reais; 0 quarentena; nenhum histórico alterado |
| Gráficos / virtuais | `POST /api/charts/v1/query` Eth-Trunk23 → `source=RAW`, `bucketSeconds=60`, `resolutionSeconds=60`, 0 lacunas na janela nova, cobertura 100 %; 31/31 virtuais READY a 180 s; `CLIENTES` v30/115; `UPLINKS BGP` v4/372; OLT X15 76/64 |
| SSH MikroTik | `CCR 1036 - SERVIDOR` `CONNECTED` em toda a janela; `Testar SSH` revalidado ao final |
| VNT | Correção SSH MikroTik instalada em 15:07 UTC (release `vnt-ssh-mikrotik-c0b56a5f`, backport na linhagem `vnt-hosts-perf-1feab410`, bundle `c0b56a5f…`); `/health` 200 (porta 3333), PID 570882, `NRestarts=0`, 6 units `active`, `/api/hosts` 200 (11), `DeviceSourceHealth` inalterado; hosts MikroTik com `sshEnabled=false` → `test/ssh` `DISABLED` |
| Evidências | `/var/backups/netvision/20261221-snmp-selective-545eda08/` (`homolog/run1/`, `homolog/` Run 2, `ui/`, dumps e hashes); rollback `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt`; VNT `/opt/GMJ-NetVision-backups/vnt-ssh-mikrotik-20261221T150659Z/` |

## 15. Publicação e homologação real do MCP SSH somente leitura (`ssh_read_host`) — IMPLANTAR (2026-12-21)

Relatório completo: [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md). **Parecer geral: GO com ressalvas por fabricante/operação; Juniper MX204: NO-GO** (SSH do equipamento inacessível, condição pré-existente). Outras operadoras não alteradas.

| Verificação | Resultado |
| --- | --- |
| Releases publicadas | API **`ssh-readonly-fix2-ea8397c4`** (`SOURCE_SHA=ea8397c42ed01e388d3b2f8cf6f24af727540fff`, `server.cjs` `e077c9c1…`; sequência `ssh-readonly-ce5b1f06` `489235fb…` → `ssh-readonly-fix1-511035a9` `b72025c5…` → fix2); MCP **`mcp-ssh-readonly-ce5b1f06`** (`mcp-pppoe-online-20261213` + `patch-ssh-readonly.cjs`; `server.js` `e1bf2f59…`; **65 tools** = 64 anteriores + `ssh_read_host`, `missing=[]`); Web não alterada; nenhuma migration |
| Rollback | `/opt/netvision-auto-activate/rollback/ssh-readonly-ce5b1f06/`, `…/ssh-readonly-fix1-511035a9/`, `…/ssh-readonly-fix2-ea8397c4/` (README + hashes); backup `/var/backups/netvision/20261221-ssh-readonly-ce5b1f06/` (`before-state.txt`, `tools-before.json` 64 tools, `mcp-server.js.before`, `homolog/`) |
| Matriz real (MCP `127.0.0.1:3335/mcp`, seqüencial) | 132 chamadas (`ssh_read_host`): 5 Huawei VRP (S6730 V200R022 — **17/17 OK**; S6750/S6750-H V600R024 — 14/17; NE8000 F1A/IXBR V800R022 — 16/17; LLDP do IXBR desabilitado no equipamento), MikroTik CCR 1036 RouterOS 6.46.1 (14/17; `ALARMS`/`OPTICAL`/`MPLS_LSP` 422 por design; `MPLS_LDP` sem menu `mpls`), OLT MA5800 422 fail-closed; **Juniper MX204: 5 tentativas → 502 `SSH_TIMEOUT` ~8,3 s (TCP 22 sem resposta)** |
| Correções descobertas e publicadas na janela | `511035a9`: Huawei `ROUTING_TABLE` com prefixo passa a `<ip> <mask-length>` / `display ipv6 routing-table <ipv6> <len>` (5/5 hosts OK; IPv6 OK no F1A; tabela completa OK no S6750). `ea8397c4`: `ARP_TABLE` mantém `display arp all` (V200/V800 OK; V600 rejeita `all` e `display arp` falha no V800 — sem comando único) |
| Testes negativos | MCP 9/9 (operação inexistente/count alto barrados pelo schema; `command` extra descartado; host inexistente 404; injeções 400; operação incompatível 422) e API 21/21 (401; 404; 400 `SSH_READ_REQUEST_INVALID`/`PARAM_INVALID`; 413; 409 SSH_DISABLED; 422 OLT/vendor vazio; concorrência `[200,200,429]` `SSH_READ_BUSY`; VIEWER temporário 403 e removido; 0 vazamento de credencial) |
| Tempos | API `durationMs` mediana 2,4–3,4 s por operação; `TRACEROUTE` máx. 32,7 s (limite 45 s); MCP ponta a ponta mediana 3 s / p95 6 s / máx. 33 s (timeout MCP 90 s > pior caso API 56 s); Juniper inacessível 8,2–8,4 s |
| Impacto | 6 units `active`, `NRestarts=0`; `/ready` `ready` (`snmpGovernor.degraded=false`); Fast Observer `healthy=true` (`failures=0`); SNMP 19 `CONNECTED`, 10 187 amostras/10 min (coleta normal + seletiva 60 s contínuas); SSH health inalterado (15 CONNECTED/3 FAILED/1 CONFIGURED/4 DISABLED; MX204 `FAILED`→`TIMEOUT`); 0 erros ≥50 API/MCP; load1 1,55–3,72 (mediana 2,26); API RSS pico 974 MB → 573 MB; MCP ≤252 MB; disco 10 371→10 326 MB; WAL 128 MB estável; banco +5,8 MB/14 min (~25 MB/h) |
| Pendências | Juniper MX204 SSH inacessível (investigar rede/ACL antes de homologar Junos); 11/19 hosts sem `vendor`/`model` → 422 fail-closed; V600/NE8000 sem `OPTICAL_TRANSCEIVERS` (comando não reconhecido) e V600 sem `ARP_TABLE`/`SYSTEM_RESOURCES.memory`; RouterOS 6.46.1 sem MPLS; `ssh_read_host` não exposto nos perfis do gateway AION/HERMES (decisão deliberada; exige autorização); conta do MCP é `admin`/ADMIN (preferível OPERATOR dedicada no futuro); consolidar linhagem do bundle MCP na branch |
| Evidências | `/var/backups/netvision/20261221-ssh-readonly-ce5b1f06/homolog/` (`out/` 117 arquivos, `out_fix1/`, `impact.csv`, `progress.log`, `neg_api.json`, scripts); testes locais: policy 156, service 21, rotas 21, MCP 16, subset SSH/auth **425 testes em 16 arquivos**; typecheck 0; build OK |

## 16. Consolidacao do MCP (65 tools) e compatibilidade SSH por plataforma — validacao local (2026-12-21, nada publicado)

| Verificacao | Resultado |
| --- | --- |
| Build MCP oficial | `cd tools/mcp-netvision && npm run build` -> 65 tools; `tools/list` comparado JSON a JSON com o `tools/list` real de producao (`mcp-pppoe-online-20261213` + patch): `onlyProd=[]`, `onlyLocal=[]`, `diff count=0` (nomes, titulos, descricoes, annotations, `inputSchema`) |
| Artefatos `dist` | 9/10 `dist/*.js` byte a byte iguais ao bundle publicado (`interface-brief-parser`, `ssh-interface-brief`, `vsi-dedicated*`, `vsi-tools`); `engineering-tools.js` identico em conteudo (782 linhas; so CRLF×LF); `server.js` difere apenas pelas mudancas consolidadas/intencionais |
| `ssh_read_host` estrito | Schema `.strict()`; teste pelo protocolo MCP real (Cliente + `InMemoryTransport` contra API HTTP falsa): `{hostId, operation:"VERSION", command:"system-view"}` -> `isError`, **0 requisoes HTTP/SSH**; chamada valida envia `{"operation":"VERSION"}` |
| Testes MCP | `npm test -w mcp-netvision`: **80/80** (`server.test.ts`, `interface-brief.test.ts`, `engineering-tools.test.js`, `ssh-readonly-strict.test.ts`) |
| Testes API SSH/identidade/governanca | 4 arquivos SSH + `credential-governance.test.ts`: **243/243**; incluem 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` sem abrir SSH (S6750 ARP/OPTICAL; NE8000 OPTICAL), `SYSTEM_RESOURCES` V600 so `cpu`, traducao `bad command name mpls`, 15 testes do resolvedor de identidade |
| API completa | `npx vitest run`: **362 arquivos / 5.733 testes passaram**, 132 skipped (ambiente), 0 falhas |
| API typecheck | `npx tsc --noEmit`: **0 erros** |
| Resolvedor de identidade (19 hosts `sshEnabled` reais, leitura) | 10 dos 11 hosts sem `vendor`/`model` com proposta `UPDATE` (Huawei S6730-H24X6C/S6730-H48X6C/S6720S-26Q-EI-24S-AC); `BHE-VTA-6730-MPLS-02` `UNRESOLVED` (sem `DeviceMetricSample`); nenhum registro alterado |
| Conta do MCP (leitura) | `netvision-mcp.service` -> `NETVISION_MCP_USERNAME=admin` (papel ADMIN no banco); `svc-mcp-vsi` OPERATOR restrita a rotas VSI; senha nao lida |
| Nao executado | deploy/publicacao, migration, `gateway.json`, criacao de conta, escrita em banco de producao, alteracao de equipamento, VNT/SPEEDWAY/ITOP/AION/HERMES |

Relatorios: [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md), [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md), [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md).

## 17. Publicacao do MCP consolidado, gateway v4 (`ssh_readonly`) e homologacao SSH real — IMPLANTAR (2026-12-21)

| Verificacao | Resultado |
| --- | --- |
| Fonte / build | `aeb6dd9f`; API `server.cjs` `3139929c…`, MCP `dist/server.js` `5a3dd0ad…` (48.264 B); releases `mcp-consolidado-aeb6dd9f` (API e MCP) com `SOURCE_SHA`; Web/bancos/migrations/retencao inalterados |
| `tools/list` antes x depois | **65 x 65**, `names_sha=e04c00a7c68360f5`, `onlyBefore=[]`, `onlyAfter=[]`, `contractDiffs=[]` |
| Backup / rollback | `/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/` (tools-before/after, dump Device/User, `homolog/`) e rollback `…/rollback/mcp-consolidado-aeb6dd9f/`; gateway `…/rollback/mcp-gateway-ssh-readonly-20261221/` |
| Inventario | 10/10 `PATCH /api/hosts/:id` HTTP 200 (Huawei S6730-H24X6C/H48X6C/S6720S-26Q-EI-24S-AC); `BHE-VTA-6730-MPLS-02` UNRESOLVED |
| Conta de servico | `svc-mcp-operator` (OPERATOR) criada e ativada por `EnvironmentFile` (`0600`); 18 operacionais sem 403 na validacao previa; `admin` intacta; usuarios 6 |
| Precheck 422 sem SSH | 4 chamadas 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` em 102–172 ms; `lastSuccess` e `ssh readonly read` inalterados; `ssh readonly refused` +4 |
| Matriz SSH (106 chamadas) | 92 HTTP 200; 7 422 plataforma; 3 422 vendor (RouterOS por desenho); 2 422 `VENDOR_NOT_SUPPORTED` (OLT, 6730-02); 1 502 transitorio (`ALARMS` F1A, reteste 2/2 OK); 1 502 timeout (MX204). S6730 V200 **17/17**; S6750/S6750H V600 **15/17**; NE8000 V800 **16/17**; RouterOS 6.46.1 **13/17** (+MPLS_LDP nao suportada pelo equipamento); MX204 inacessivel; 422 nunca contado como funcional |
| 10 hosts corrigidos (37 chamadas) | 9 hosts **36/36 OK** (`VERSION`, `INTERFACES_STATUS`, `BGP_PEERS`, `MPLS_LDP`); `RNS-UAY-6720-MPLS-01` 502 `SSH_READ_FAILED` (inacessivel, FAILED preexistente) |
| Negativos (10/10 esperados) | `command` extra/operacao desconhecida/`count` >5 rejeitados pelo MCP (`-32602`, 22–35 ms, sem `ssh readonly read`); host inexistente 404; injecao 400 `PARAM_INVALID` sem SSH; MikroTik 422 |
| Gateway v4 | `mcp_gateway.py` SHA-256 `74bda933…`; `/healthz` version 4; `hermes-implantar` = `diagnostico+ssh_readonly` -> **35 tools** (0 proibida); 15 bloqueadas recusadas; `command` extra rejeitado em 0,017 s; rajada 2 + `SSH_RATE_LIMITED_BURST`; PING 2a `SSH_RATE_LIMITED_PING_TRACEROUTE`; concorrencia 2 + `SSH_BUSY`; API `ssh readonly read` 261->267 so leituras reais; cliente temporario removido |
| Consultas pelo gateway (20) | Todas como esperado; fonte identificada: SSH (17, inclui 1x 422 sem SSH), banco (2: `get_bgp_summary`, `list_active_alarms`), SNMP (1: `get_host_mpls`) |
| Monitoramento pos-publicacao | units ativas `NRestarts=0`; API erros >=50 = 0; `/ready` ready; Web 200; SNMP 19 CONNECTED; SSH health 15/3/1/4 (igual baseline); seletiva p95 60,35–63,07 s; POLL p95 max 195,6 s; 31/35 virtuais; dashboards v30/v4; amostrador 80 amostras (18:57:25–19:10:58 UTC): `ready` 80/80, Fast Observer saudavel 80/80, API RSS 913–999 MB, MCP RSS 124–259 MB, WAL 128 MB/10 constante, disco 10.239–10.246 MB livres, RAM disp. min. 4.900 MB, load1 0–2, mesmos PIDs; banco 17.359.394.495 -> 17.375.753.919 B |
| Parecer | **GO — IMPLANTAR** (publicacao consolidada + gateway v4 + `ssh_readonly` para o cliente Hermes da IMPLANTAR). ITOP nao publicada; VNT/SPEEDYWAY/AION/HERMES (config/skill) nao alterados |

Relatorio: [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md).

## 18. ITOP — Fase B somente leitura (2026-12-21, nada publicado)

| Item | Resultado |
| --- | --- |
| Acesso | SSH administrativo `netvision` (sem sudo; `gateway.json` 0640 root nao legivel) e gateway v3 (`10.253.104.2:3345`) pelo cliente Hermes autenticado |
| Versoes reais | Repo `/opt/GMJ-NetVision` branch `feature/vsi-ldp-discovery` HEAD `00d993e` (18/11/2026); API `server.cjs` `e565a6c0…` (sem `/ready`, sem rota SSH read-only, sem rotas `/api/vsi-mcp/*`); Web `BUILD_ID=1orBDsJAzRZLfRcPAytXB`; MCP release `mcp-busca-global-fae57483d20e` (`server.js` `6e042784…`, **63 tools**); gateway **v3** (`mcp_gateway.py` `29789309…`), perfil `diagnostico` com **33 tools** (sem `ssh_read_host`); `initialize` = `0.7.0` (constante do codigo) |
| Banco | `netvision_itop` 5.684 MB, 60 tabelas, 38 migrations; 36 compartilhadas identicas; 2 ITOP-only (`20261022000000_bgp_peer_local_as`, `20261118000000_bgp_transit_discovery_source`); 21 do consolidado ausentes; conflito `BgpPeer.localAs` duplicado; `BGP_TRANSIT` especifico da ITOP ausente no schema consolidado; tabelas ausentes: `SnmpCollection*`, `VirtualInterface`, `ChartDashboard`, `SnmpHostLease` |
| Equipamentos | 8 hosts, 8 SNMP CONNECTED, 0 sem vendor/model, 7 SSH CONNECTED + 1 DISABLED (`CCR 1072 - DMZ SERVIDORES`); S6730-H24X6C V200R022 (2), S6730S-H24X6C-A V200R019 (3), NE40E-M2K-B V800R021, NE8000 M4 V800R023, CCR1072 RouterOS |
| RBAC | `admin` ADMIN, `operador` OPERATOR, **`aion-svc` VIEWER** (conta do MCP; API bloqueia qualquer nao-GET para VIEWER com 403 global) |
| Recursos / backups | 76 GB livres (97 GB), RAM 5,2 GB livre, load 0,01; backup visivel apenas `/opt/gmj-backups/topology-20261118T140821Z` |
| Parecer | **Diagnostico concluido; publicacao NO-GO ate Gates G1–G3** (`PLANO_PUBLICACAO_ITOP.md`): merge `feature/vsi-ldp-discovery` no repo oficial, reconciliacao de migrations, diff API/Web, backup proprio, aprovacao |

Relatorios: [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md), [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md).

## 19. VNT — diagnostico SSH READ-ONLY (2026-12-21, somente leitura; nada publicado)

| Verificacao | Resultado |
| --- | --- |
| Gateway via Hermes (`10.253.103.2:3345`) | `healthz` version 3; `initialize` `gmj-netvision-vnt` `0.7.0`; **33 tools**; `ssh_read_host` ausente (chamada recusada: `ferramenta nao autorizada para este cliente`); chamadas de leitura OK (`api_health` 200, `service_status`, `list_hosts`, `list_maps`) |
| MCP principal (127.0.0.1:3335, via `netvision-mcp-gw`) | **64 tools** (33 + 23 + 8 VSI); `serverInfo` `gmj-netvision` `0.7.0`; sem `ssh_read_host`; `get_pppoe_online` e VSI presentes |
| API | release `vnt-ssh-mikrotik-c0b56a5f` (`server.cjs` `c0b56a5f…`); sem `ssh/read`/`ssh-readonly`/`OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (0 marcadores; 0/17 operacoes); `/health` 200 (2 timeouts transitorios de 8 s sob memoria baixa); `/ready` 404; Web responsiva 200 |
| Banco | `netvision` 33 GB (`InterfaceMetricSample` 32 GB), 60 tabelas, 35 migrations (checksum identico ao blob oficial em 35/35), 22 migrations aditivas pendentes, sem conflito; sem tabelas novas; usuarios `admin` ADMIN / `noc` VIEWER |
| Equipamentos | 11 hosts, 0 sem vendor/model; SNMP 11 CONNECTED; SSH 5 CONNECTED (2 NE8000 V800R022, 2 NE40E-M2K-B V800R011, 1 S5732 V200R022) / 2 FAILED (S5732 auth failed, S5700 transport failed) / 4 DISABLED (MikroTik) |
| Recursos | RAM 5,9 GB com ~0,3 GB disponiveis (API RSS 4,7 GB / 78 %); disco 40.013 MB livres; WAL 81 MB/6; sem dump atual do banco |
| Plano | **Opcao A recomendada** (convergir API+MCP ao fonte oficial consolidado + gateway v4 + conta OPERATOR + homologacao real; preservar Web/envs VNT) e Opcao B (backport cirurgico); Gates V1–V3 pendentes. Nada alterado. |

Relatorio: [`DIAGNOSTICO_VNT_SSH_READONLY_20261221.md`](./DIAGNOSTICO_VNT_SSH_READONLY_20261221.md).

## 20. VNT — diagnostico de memoria do `netvision-api` (2026-12-21, somente leitura; nada alterado)

| Verificacao | Resultado |
| --- | --- |
| Escopo do consumo | **Unico processo Node** `PID 570882` (inicio 15:07:05 UTC; 16 threads: MainThread, 4 V8Worker, 4 libuv-worker, 4 tokio-runtime = Prisma, DelayedTaskSche, futures-timer, SignalInspector; sem filhos); cgroup `MemoryCurrent 4.814.475.264 B`, `TasksCurrent=16` -> nao e conjunto de processos |
| Memoria | RSS 4.734.752 kB / `VmRSS 4.676.672 kB`; PSS 4.664.265 kB; Private_Dirty 4.644.988 kB; Anonymous 4.646.604 kB; RssFile 32.320 kB; `VmSwap 65.448 kB`; `VmHWM 4.934.476 kB`; `[heap]` 45,7 MB; 41 regioes anonimas >= 32 MB = 4.216,2 MB RSS (24x128 MB + 16x64 MB) |
| Heap | Node v24.19.0, sem `NODE_OPTIONS`; `heap_size_limit` default do binario = 2.240 MB (igual IMPLANTAR); `heapUsed`/`heapTotal` nao disponiveis sem inspector (nao habilitado; `SIGUSR1` nao usado); >= ~2,3-2,4 GB do RSS fora do heap V8 |
| Swap/pressao | `MemAvailable` 436 MB (19:51; 555-785 MB no amostrador); swap do host 381,5 MB usados (processo 65 MB); PSI memory some avg10 2,53; `memory.events oom=0/oom_kill=0` |
| Evolucao | 19:16 4.736 MB -> 19:51 4.735 MB -> 19:52-19:55 amostrador 4.450->4.599 MB (**+148,6 MB/193 s**, max 4.672,9 MB, queda -78 MB em GC); CPU 27,4 % medio no periodo com rajadas 100-108 %; CPU total 56,3 % de um nucleo; `pgfault` 678.146.950 (~39,7 mil/s) |
| Tarefas/consultas | `SnmpPoller` sequencial 60 s com guard; 11 hosts, 14.882 interfaces (CCR1036-BNG **11.549**, CCR1036-DED 2.090); ~11 walks SNMP + `getLatestCounterSnapshots` + `saveSnmpPoll` por host; **ciclo efetivo ~4m48s** (8 hosts com 216-254 s de idade); `listHosts()`+`/api/maps/:id` (83, avg 11,4 s, max 164,9 s) e `/api/public/view` (147, avg 4,1 s, max 163,9 s) devolvem todas as 14.882 interfaces; alert-center 389 (avg 74,5 ms)/alarms 375 (avg 11,7 ms) a cada ~30 s; sem cache JS grande; mitigacao AUTO desligada (`SIMULATION_ONLY/MOCK`) |
| Prisma / banco | `new PrismaClient()` em 20 arquivos (21+ instancias; 20 repositorios `Prisma*` em `routes.ts` + hosts) -> **47 conexoes do PID** (max_connections=100) e 2 timeouts de pool (15:16/15:17); banco 33 GB (`InterfaceMetricSample` 32 GB, 108.824.765 linhas, `idx_scan` 1,036 bi, `Interface.n_tup_upd` 103,57 M, `temp_bytes` 4,08 TB desde 11/11); sem `pg_stat_statements`; 47 idle + 1 ativa na coleta |
| Comparacao IMPLANTAR | API consolidada PID 88995: RSS 1,04 GB, PSS 0,98 GB, HWM 1,09 GB, swap 0, mesmo Node/V8/16 threads/heap limit 2.240 MB; 1 `PrismaClient` compartilhado e 10 conexoes; poller paralelo 18 hosts/180 s/seletiva 15@60 s; 23 hosts/3.221 interfaces; `pgfault` ~544/s (~73x menor); CPU ~51 % |
| Parecer | **Nao e pico isolado nem consumo efetivo da aplicacao**; e retencao do runtime (heap V8 provavelmente no teto + ~2,3-2,4 GB nativos/externos) com retencao progressiva sob churn continuo (poller de 11,5k interfaces) + payloads gigantes de mapa/public view, agravada por 21+ `PrismaClient` (corrigido no consolidado). Sem OOM; nada alterado/reiniciado. Recomendacoes no doc |

Relatorio: [`DIAGNOSTICO_MEMORIA_API_VNT_20261221.md`](./DIAGNOSTICO_MEMORIA_API_VNT_20261221.md).

## 21. Monitoramento PPPoE — total agregado e exclusão de interfaces dinâmicas (2026-12-21, validação local; nada publicado)

| Verificacao | Resultado |
| --- | --- |
| Evidencia read-only VNT | `RTR-RIO-BAR-CCR1036-BNG-01`: **11.549** interfaces (11.125 nomes `<...>`; 10.924 com descrição PPPoE; amostras `name=description=<pppoe-login>`); `RTR-CBF-VNV-CCR1036-DED-01`: 2.090 (1.996 `<...>`); `RTR-CBF-ESC-CCR1016-NOC-01`: 774 (738 `<...>`, inclui PPTP/L2TP); NE40-BNG 159 e NE8000-BNG 115 sem dinâmicas (Virtual-Ethernet/Virtual-Template estáticas) |
| Evidencia read-only IMPLANTAR | `BHE-VTA-NE40-BRAS-01`: 141 interfaces, 0 dinâmicas PPPoE; `VTA-MX204-BGP-01`: 604, 0 `pp0.<unit>` (`pp0` base preservado); `CCR 1036 - SERVIDOR`: 118 (47 `<pptp-*>`; nenhum `<pppoe-*>` nesta amostra) |
| Coleta total | `PppPollingService` escalar-only via SNMP GET direcionado; Huawei `1.3.6.1.4.1.2011.5.2.1.14.1.2.0`; MikroTik `1.3.6.1.4.1.9.9.150.1.1.1.0`; Juniper/Datacom/S6730/S6750 `markUnsupported`; `pppSubscriberTable` removido de `SnmpProfile`; sem WALK periódico de sessões; frescor único 180 s |
| Exclusão dinâmicas | Classificador `isDynamicPppoeSessionInterface`: exclui `<pppoe-*>` e `pp0.<unit>`; preserva `pppoe-out*`, VLANs, LAGs, subinterfaces, `Virtual-Ethernet*`, `Virtual-Template*`, `pp0` e `<pptp>/<l2tp>`; aplicado em descoberta, persistência, leitura, status, tráfego, alarmes, gráficos, busca, coleta seletiva e snapshots |
| Testes locais | API **364 arquivos / 5.743 testes passed** (132 skipped), shared **32 / 367**, MCP **67**; typecheck API/Web e build API/MCP OK; nenhum teste de produção/banco executado |
| Nao executado | deploy, restart, migration (nenhuma criada), limpeza de linhas legadas, alteração de equipamentos/outras operadoras; `device.ppp.online_history` permanece `PPPOE_HISTORY_DISABLED`; `search_pppoe_sessions` indisponível |

Documento: [`PPPOE_MONITORAMENTO.md`](./PPPOE_MONITORAMENTO.md).

## 22. Homologação real PPPoE — VNT e IMPLANTAR (2026-12-21, somente leitura; nada publicado)

| Verificacao | Resultado |
| --- | --- |
| OIDs Huawei (GET direcionado) | VNT NE40-BNG **9.733** e NE8000-BNG-MPLS **48** (DB 9.730→9.781 e 48); IMPLANTAR NE40-BRAS **22.128** (DB 22.132) e F1A-BGP **0 válido**; NoSuchObject em NE40/NE8000 BGP (VNT), NE8-IXBR, S5732/S5700/S6720/S6730/S6750/MA5800 e MX204; timeout em `BHE-VTA-6730-MPLS-02` |
| OIDs MikroTik (GET direcionado) | VNT RIO CCR1036 **2** (2 sessões PPPoE), DED CCR1036 **27** (27 PPPoE), CGNAT CCR1072 **0**, NOC RB1016 **3** = 2 PPTP + 1 L2TP (0 PPPoE); IMPLANTAR CCR 1036 **9** = 8 PPTP + 1 L2TP (0 PPPoE) |
| Semântica RouterOS | OID `1.3.6.1.4.1.9.9.150.1.1.1.0` soma sessões PPP ativas (PPPoE + PPTP/L2TP); ausência momentânea de PPTP/L2TP não prova PPPoE-only; perfil `mikrotik` não declara `pppOnlineOid` e o equipamento fica não suportado para total PPPoE (total PPP não é apresentado como PPPoE) |
| Classificador VNT (inventário real) | 14.882 interfaces: **13.134 dinâmicas excluídas** (88,25 %; 11.138 RIO + 1.996 DED), 1.748 preservadas: 704 claras + 35 PPPoE estáticas/transporte + 738 PPTP/L2TP + 271 ambíguas `if<ifIndex>` (RIO; 266 UNKNOWN/5 UP, não excluídas) |
| Classificador IMPLANTAR (inventário real) | 3.222 interfaces: **0 dinâmicas**; 3.222 preservadas (31 PPPoE estáticas/transporte, 48 PPTP/L2TP no CCR, 0 ambíguas); MX204 604 sem `pp0.<unit>` |
| WALKs ao vivo (IF-MIB) | VNT RIO 142 (3 dinâmicas), DED 121 (27), NOC 39 (0 `<pppoe-*>`, 2 PPTP + 1 L2TP), CGNAT 20 (0), NE40-BNG 157 (0), NE8000-BNG 111 (0); IMPLANTAR CCR 80 (0 `<pppoe-*>`), NE40 140 (0), F1A 196 (0), MX204 604 (0). Filtro pós-WALK reduz processamento/gravação, não o tráfego SNMP do WALK |
| Histórico VNT | `InterfaceMetricSample` 108.848.760 linhas / 32 GB; amostra `TABLESAMPLE SYSTEM (0.2)` (221.937 linhas): 22.022 (9,92 %) dinâmicas → estimativa ~10,8 M linhas (~3,2 GB proporcionais; RIO ~7,2 M, DED ~3,6 M); nenhuma varredura completa/limpeza executada |
| Segurança do histórico | `replaceInterfaces` só usa upsert/update/create; não deleta; `reconcileMissing` só marca UNKNOWN; cascatas de `Interface` só ocorreriam em delete (não existe em descoberta); reuso de `ifIndex` preserva linha legada em `ifIndex` sintético negativo; 0 linhas negativas na VNT; nenhum DELETE/DROP/TRUNCATE executado |
| Backport VNT | Patch 12 arquivos em `deploy/vnt-backport-pppoe/` contra `vnt-backport-src.tar.gz`; aplica limpo; bundle esbuild 1.752.470 B / `node --check` OK; 124 rotas `/api` idênticas; marcadores SSH MikroTik preservados; smoke test de `PppPollingService` OK; sem migration (VNT 35 vs consolidado 57); **publicado e homologado na VNT em 2026-12-21 22:55:47 UTC — ver §23** |
| Correções de código desta etapa | `PppPollingService` NoSuchObject→`markUnsupported`/texto; perfil `mikrotik` sem `pppOnlineOid`; perfil `huawei-ne40` explícito; `huawei-generic`/S5732/S5700/S6720/S6730/S6750 sem OID; teste de regressão de colisão de `ifIndex` legado dinâmico |
| Documentos | [`HOMOLOGACAO_PPPOE_VNT_IMPLANTAR_20261221.md`](./HOMOLOGACAO_PPPOE_VNT_IMPLANTAR_20261221.md); [`PROPOSTA_HISTORICO_PPPOE_AGREGADO.md`](./PROPOSTA_HISTORICO_PPPOE_AGREGADO.md); [`PPPOE_MONITORAMENTO.md`](./PPPOE_MONITORAMENTO.md) |
| Nao executado | deploy, restart, migration, limpeza de histórico/linhas legadas, alteração de equipamentos, VNT/ITOP/SPEEDYWAY; `search_pppoe_sessions` indisponível; `device.ppp.online_history` segue `PPPOE_HISTORY_DISABLED` |

## 23. VNT — publicação e homologação real do backport de exclusão PPPoE dinâmica (2026-12-21/22)

| Verificacao | Resultado |
| --- | --- |
| Release publicada | `/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z` (`dist/server.cjs` 1.752.470 B, SHA-256 `e2f3867ae3a1287c229a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019`); patch 28.550 B SHA-256 `13a763e5…` (12 arquivos; commits `dc80465b`/`59daeb0c`/`2d5e6d70`); drop-in novo ordenado após `ssh-mikrotik.conf` |
| Ativação | restart acionado 22:55:47 UTC, `ExecMainStartTimestamp=22:55:48 UTC`; PID **584506**, `NRestarts=0`; `/health` 200; `/ready` 404 preexistente; 124 rotas `/api` idênticas; SSH MikroTik preservado; 35 migrations aplicadas/0 pendentes (22 do consolidado não aplicadas); sem alteração de schema/Web/gateway/equipamentos/outras operadoras |
| Backup e rollback | `/opt/GMJ-NetVision-backups/vnt-pppoe-20261221T225319Z/` (5,1 MB, release anterior + drop-ins + hashes + patch + README + script); rollback preparado e **não acionado** |
| Homologação funcional (60 min) | 13.136 interfaces PPPoE dinâmicas preservadas e sem monitoramento; **0 amostras/linhas PPPoE dinâmicas novas** em 40.055 amostras desde o restart (35.663 na janela; `max(id)` 109.574.149); `Interface` 14.884 → 14.886 somente por 2 `<l2tp-josenoc>` não-PPPoE no NOC (23:40:03/23:52:03 UTC), 1.750 preservadas; 271 ambíguas `if<ifIndex>` preservadas; `n_tup_del=0` em `Interface`, `InterfaceMetricSample` e `DeviceMetricSample`; banco 33 GB |
| Total PPPoE online | Huawei via SNMP GET direcionado: NE40-BNG **9.761** e NE8000-BNG **39** às 00:03 UTC (9.767/39 às 23:57), `pppSupported=true`, `SNMP_HUAWEI`, `pppUpdatedAt` fresco; MikroTik/demais `pppSupported=false` (indisponibilidade explícita; RouterOS não exposto como PPPoE) |
| Desempenho antes → depois | CPU 55,6 % → **5,09 %** (1,40–7,75 %); cadência por equipamento 154,5 s → **74,5 s** (p95 257 → 120 s; max 268 → 125 s); 4,0 → 8,8 amostras de dispositivo/min; 50 amostras/equipamento em 60 min; mapas n=116 avg **245,6 ms**/p95 329,6 ms/max 435,5 ms (antes avg 11,3 s/p95 153,5 s/max 164,9 s); public view n=11 avg 248,5 ms/p95 297,3 ms (antes avg 3,0 s/p95 3,38 s/max 163,9 s); `/health` e Web 200 em 60/60 amostras; 0 erros no journal na janela |
| Memória (restart × sustentado) | RSS 4.760.028 → 391.060 kB no restart; warm-up até ~575 MB e patamar **494.952–616.132 kB** (média ~543 MB após 23:20; 616.132 kB no fim da janela; 587.504 kB/PSS 557.048 kB em 00:02; `VmSwap=0`; swap do host 264–266 MB; `MemAvailable` 4,65–4,96 GB; PG 1–2 ativas/17–31 idle). Queda inicial parcialmente reset; retenção residual persiste (21+ `PrismaClient`; WALKs completos IF-MIB ainda percorrem as 13.136 linhas antes do filtro). **GO para o backport; NO-GO para declarar memória resolvida**; sem regressão nova |
| Serviços | API PID 584506; MCP PID 584508 (**33 ferramentas**, bundle `mcp-pppoe-online-20261213` 45.586 B) e `netvision-tunnel` PID 584590 reiniciaram como dependentes systemd (`Requires`), sem alterar bundle/config; gateway read-only PID 456786 e Web PID 95362 não reiniciaram; nginx/wg-quick ativos; portas 3000/3333/3335/3344/3345/8080 preservadas |
| Pendências | 22 migrations não aplicadas; `search_pppoe_sessions` indisponível; histórico agregado (`onlineSum`/`onlineAvg`) só em proposta; limpeza de histórico não executada; memória/correção estrutural da VNT em etapa separada |
| Documento | [`PUBLICACAO_PPPOE_VNT_20261221.md`](./PUBLICACAO_PPPOE_VNT_20261221.md) |

## 24. VNT — publicação e homologação real do backport SSH READ-ONLY (`ssh_read_host`) (2026-12-22)

| Item | Evidência |
| --- | --- |
| Publicação | API `vnt-ssh-readonly-20261222T014810Z` (`dist/server.cjs` `8d2c7354…7da7b9`, 1.787.459 B, +1 rota `/api/hosts/:hostId/ssh/read`); MCP `mcp-ssh-readonly-20261222T014810Z` (`dist/server.js` `5f2e60cd…fe84`, **64→65 ferramentas**); gateway v4 `74bda933…0c6f`; conta `svc-mcp-operator` OPERATOR + `/etc/netvision/mcp-operator.env` `0600`; backup `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z`; `post-verify` 01:48:19 UTC; PIDs 595200/595264/595306, `NRestarts=0` |
| Gateway/perfil | `ssh_readonly` = `ssh_read_host`, `list_hosts`, `get_host`; `hermes` = `diagnostico+ssh_readonly` = **34**; `openai-tunel` = **33 sem SSH**; `chatgpt-transicao` desativado; `hermes ∩ BLOCKED = ∅`; `ssh_limits` §11; tokens preservados |
| Hermes real | 02:55:11 UTC: `initialize`/`tools/list` OK e `tools/call ssh_read_host` OK via gateway 3345 (`host-75e42ee8…`, VERSION, `HUAWEI_VRP`, `allOk=true`, 2.130 ms) — evidência `homologacao/hermes-endpoint-20261222.txt` |
| Segurança | schema `.strict()` sem `command`; `command` extra e operação inválida rejeitados (`-32602`); 404 `HOST_NOT_FOUND`; 401 sem sessão; 400 `SSH_READ_REQUEST_INVALID`; 409 `SSH_DISABLED` em MikroTik; gateway nega `ssh_read_host`/`discover_interfaces` ao tunel; logs sanitizados |
| Homologação Huawei | **42 OK**, 4 parciais, 2 timeouts não contabilizados, 2 `OPTICAL` 422 (NE8000), 2 bloqueios 502 (S5732 CBF-VNV auth; S5700 RIO-BAR transporte), 4 MikroTik 409. NE8000 BNG-MPLS 9 OK + 422; NE40 BGP/BNG 7/9 OK, `OPTICAL` parcial (não suportada), `ROUTING_TABLE` completo timeout (prefixo OK), LLDP desabilitado nos BGP; S5732 SPA-SJO **10/10 OK** incluindo `OPTICAL_TRANSCEIVERS` |
| Janela 60 min (01:54:31–02:56:06 UTC, 62 amostras) | API/Web 200 e gateway v4 62/62; CPU média **5,24 %** (p95 7,07 %, max 8,01 %); RSS 489.596–622.148 kB (média 541.670 kB), PSS 509.303 kB; MCP RSS 98–154 MB; RAM ≥4,62 GB; swap estável; 0 erros no journal; `Interface` 14.886 (13.136 dinâmicas) constante; **39.949 amostras novas / 0 dinâmicas**; `n_tup_del=0`; **35 migrations**; SNMP gap médio **67,9 s** (p95 117 s, max 128 s); mapas ~214 ms; 0 alarmes; PPPoE Online Huawei fresco (52 / 9.731) |
| Código consolidado | `cb51251b`: `HUAWEI_NE40_V800` com `OPTICAL_TRANSCEIVERS` 422 fail-closed; `S5732` em `HUAWEI_S_V200`; `ssh-readonly-policy.test.ts` 180/180; suite SSH 407/407. Backport VNT ainda retorna 200 parcial em óptica NE40 até a convergência |
| Documento | [`PUBLICACAO_SSH_READONLY_VNT_20261222.md`](./PUBLICACAO_SSH_READONLY_VNT_20261222.md) |
## 25. Juniper MX204 — homologacao SSH real (`ssh_read_host`) e preservacao de porta customizada (2026-12-22, somente leitura; nada publicado)

| Fato | Evidencia |
| --- | --- |
| Porta SSH | Equipamento `VTA-MX204-BGP-01` (hostname real `BHE-VTA-MX204-BGP-01`) configurado com `port 2222`; cadastro estava 22 (errado) e foi corrigido pelo usuario as 12:40:22 UTC. TCP/22 = timeout; TCP/2222 conecta em 0,00 s (`SSH-2.0-OpenSSH_9.7`) |
| Handshake lento | Banner/KEXINIT do MX204 levam 0,4–38 s (20 amostras: min 3,11 s, mediana 8,65 s, p90 16,63 s, max 37,88 s) -> `readyTimeout` de 8 s do ssh2 expirava 3/3; `JUNIPER_READY_TIMEOUT_MS = 60_000` no codigo novo (so Juniper) |
| Limite de conexoes | sshd sob inetd: `Number of 2222 connections at max limit (20)`; porta 2222 varrida pela Internet; matriz sequencial imediata apos 1 chamada OK recebeu 14 `502 SSH_TIMEOUT` (~8,3 s) — evitar rajadas |
| MCP publicado (porta 2222, `readyTimeout` 8 s) | `VERSION` via `ssh_read_host` (perfil Hermes, 35 tools) **HTTP 200 em 2,55 s** as 13:39:24 UTC (`platform: JUNIPER_JUNOS`); depois 14/14 `502 SSH_TIMEOUT` |
| Matriz em sessao unica (`readyTimeout` 60 s) | **20 OK** (inclui VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, INTERFACE_DETAIL `ae0.3045`, OPTICAL_TRANSCEIVERS, BGP_PEERS, MPLS_LDP/LSP, ROUTING_TABLE com prefixo, ARP_TABLE, LLDP_NEIGHBORS, LOGS, ALARMS, PING/TRACEROUTE com e sem `source`, IPv6 `source`); **MAC_TABLE e VLAN nao suportadas** (422 de plataforma no codigo); `show route` sem prefixo estoura 20 s; `traceroute max-hops` invalido |
| Circuito ITOP | Peer `10.200.200.230` AS 264385 **ESTABLISHED** no MX204 desde 11/12 (1 prefixo recebido; ultima amostra 13:54:18 UTC); `ae0.3045` (ifIndex 730, VLAN 3045, desc `ITOP`); rede `10.200.200.228/30`, local `10.200.200.229`, remoto `.230`, broadcast `.231`; routing-instance `master` (inet.0); IPv6 `2804:532c:0:1::148/126` local `::149`; BGP4-V2-MIB indice `0.1.10.200.200.229.1.10.200.200.230` estado 6. F1A: mesmo peer **IDLE** (desde 2026-11-25) |
| Codigo (nao publicado) | `JUNIPER_READY_TIMEOUT_MS` 60 s; `MAC_TABLE`/`VLAN` 422 para Junos; `source`/`routingInstance` em `PING`/`TRACEROUTE` (allowlist, validacao, API, MCP e patches); PATCH `ssh.port` opcional preserva a porta atual (`sshUpdateInput`, `existing.sshPort`); shared `UpdateHostInput` |
| Testes | policy 184/184, service 27/27, client 25/25, routes 21/21, infra/ssh 391/391, host-routes 13/13, prisma-host-repo + app 58/58, MCP 16/16 + 4/4, build MCP OK |
| Documentos | [`HOMOLOGACAO_SSH_MX204_20261222.md`](./HOMOLOGACAO_SSH_MX204_20261222.md), [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md) §7 |
| Publicacao | **Nao executada** — aguarda aprovacao. Evidencias em `session-state/.../files/mx204-homologacao-20261222/` |
