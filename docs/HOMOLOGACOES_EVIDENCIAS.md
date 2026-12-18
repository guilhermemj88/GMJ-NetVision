# Homologações e evidências — índice consolidado

Este documento organiza as evidências essenciais, separando **testes aprovados**, **skipped**, **falhas preexistentes**, **laboratório**, **produção real** e **projeções**. Evidências grandes/logs completos permanecem nos caminhos externos indicados; o Git guarda apenas este índice, resultados resumidos, hashes e procedimentos de reprodução. Nenhuma credencial/segredo é registrada aqui.

## 1. Resultados de testes e build (árvore consolidada)

| Verificação | Resultado | Classificação |
| --- | --- | --- |
| API — suíte completa (`npm run test -w @gmj/api`) após P0/P1 e governador compartilhado | **350 arquivos passaram / 5.397 testes passaram**; 0 falhas; **21 arquivos / 132 testes skipped** | Aprovado; skipped por ausência de PostgreSQL/labs no host local |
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
| Release API ativa (a partir de 2026-12-18 18:47 UTC) | `snmp-counter-integrity-c71fd0e1` (`SOURCE_SHA=c71fd0e1…`); bundle SHA-256 `6778949c4c3afdd25700d585216fd39852ef7f366ccb64e675d456b9dbcd3f6f`; anterior `snmp-parallel-pilot-5cae1eff` preservada para rollback | `/opt/netvision-auto-activate/releases/snmp-counter-integrity-c71fd0e1/` |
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
