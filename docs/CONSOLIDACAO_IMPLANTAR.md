# Consolidação no repositório oficial — status em 2026-12-17/18

> **Atualização de 2026-12-18 (continuidade após P0/P1 e Fases 1–4):** API ativa `snmp-metric-separation-55d8cb3b` (bundle `d8742dc8…`) e retenção `55d8cb3b…` (`08060885…`); recuperação histórica aplicada e homologada (3.838 linhas quarentenadas, 1.812 buckets em backup, 937 buckets alterados, 0 alteração em erros/descartes, 2 `SnmpRecoveryRun`); diagnóstico de rede da Fase 2 com 0 % de perda em gateway/hops/18 hosts acessíveis (causa raiz do incidente de 18/12 não confirmada); nova tentativa do Lote 2 (12 hosts) com 642/642 tarefas OK, 620/620 virtuais validadas e governador sem starvation, mas **NO-GO estrito** por p95 de cadência >230 s em 2 hosts (`BHE-VTA-6730-MPLS-03` 239,07 s; `BHE-VTA-NE40-BRAS-01` 230,68 s) e **rollback individual às 23:11:07 UTC para 8 hosts**; Lotes 3–4 e coleta de 60 s não aplicados. Estado detalhado em [`ESTADO_DO_PROJETO.md`](../ESTADO_DO_PROJETO.md) e [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md) §Continuidade 2026-12-18; evidências em `/var/backups/netvision/20261218-snmp-recovery-expansion/`.

> Atualização de 2026-12-18 12:27 UTC: o piloto SNMP paralelo teve avaliação consolidada encerrada antecipadamente (~13 h 58 min) com parecer **GO para expansão progressiva em lotes de 4**; a allowlist permanece com os 4 hosts do piloto e os lotes estão preparados, não aplicados. Detalhes em [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md).

## Escopo e estado

- Produção IMPLANTAR (2026-12-17 22:35 UTC): Web `4cc0de90`; API **`snmp-parallel-pilot-5cae1eff`** (piloto SNMP paralelo ativo em allowlist de 4 hosts, concorrência 4, migration de lease aplicada, schema BIGINT + hotfix Counter64 preservados). 31 interfaces virtuais ativas; CLIENTES v30, UPLINKS BGP v4; OLT X15 com 76 interfaces (64 GPON); 55 migrations. Em 2026-12-18 12:27 UTC a avaliação consolidada do piloto foi encerrada antecipadamente com GO para expansão em lotes de 4 (allowlist inalterada).
- Branch oficial `consolidation/graficos-implantar-20261217`: histórico `1f5e334c` (validador), `e34a0103` (ifIndex BIGINT), merge `5cc3e6e5`, consolidação Web/MCP `e0539bc1`, docs `0e92fa7b`, hotfix `178bc5f2` (Counter64 sentinela), coletor paralelo `3de56e22`, hardening de lease `12bfc979`, correção de descoberta `b84f98ab`, release graciosa de leases/TTL 60 s `5cae1eff`.
- Resolução da integração: `apps/api` e `packages/shared` preservam a linhagem da API; `apps/web` vem da linhagem Web publicada (`4cc0de90`), com arquivos exclusivos Web/MCP adicionados sem remover funcionalidades; `tools/mcp-netvision` é workspace com `zod ^4.1.5`.
- **Migration ifIndex BIGINT APLICADA** na IMPLANTAR (3 colunas `bigint`); rollback app-only exercitado em produção mantendo BIGINT; down SQL guardado e nunca executado.
- **Piloto SNMP paralelo ATIVO**: migration aditiva `20261217193000_snmp_host_lease` aplicada (55 migrations), release `snmp-parallel-pilot-5cae1eff`, 4 equipamentos em allowlist (S6750, NE8000, MX204, NE40 BRAS), 60 min em concorrência 2 com 224/224 tarefas OK e cadência 181–183 s, depois elevado a concorrência 4. Avaliação consolidada encerrada antecipadamente em 2026-12-18 12:27 UTC: 3.085/3.086 tarefas OK, cadência 183–187 s, 0 sobreposição/skips, GO para expansão progressiva em lotes de 4 (preparados, não aplicados). Demais 14 equipamentos ativos seguem no coletor sequencial; `BHE-VTA-6730-MPLS-02` permanece `FAILED` (preexistente). Resultados e plano de lotes em `docs/HOMOLOGACAO_SNMP_PARALELO.md`.
- O repositório oficial `C:\projetos\GMJ-NetVision` foi preservado; a branch de trabalho pré-existente (`feature/physical-ne40e-m2k-b` com 115 alterações locais) não foi tocada e suas alterações foram inventariadas/protegidas fora do repositório (patch + manifest com SHA-256).

## Validação executada na árvore consolidada

| Verificação                                   | Resultado                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript API (`npm run typecheck -w @gmj/api`) | **0 erros** (após correções de tipos em repositórios, DDoS, AION/LAB e MCP VSI)                                                                  |
| Testes API (`npm test -w @gmj/api -- --run`) | **344 arquivos passaram, 5.336 testes passaram**; 0 falhas; 21 arquivos/132 testes skipped (PostgreSQL/labs sem `DATABASE_URL` no host local); os 7 testes Hermes foram corrigidos com fixtures compatíveis (11/11) |
| Testes Web (`npm test -w @gmj/web`)           | **162/162 arquivos, 1923/1923 passaram** |
| Build completo (`npm run build`)              | API, shared, snapshot-renderer, Web e `tools/mcp-netvision` concluídos sem erro (MCP com `zod ^4.1.5`) |
| Testes MCP (`tools/mcp-netvision`)            | **63/63 passaram** (server, VSI dedicado, listen/socket e ferramentas VSI); `*.service`/`*.socket` normalizados para LF em `.gitattributes` |
| Bundle API BIGINT (`e34a0103`)                | 3.574.234 bytes, SHA-256 `1d464f6717d0d6a62de0f0b2747204f2e70bf6c9acf57528b94c55da3c5929c9`; sourcemap `594240f4c38e2a68fd28afa66f0db398428b91781a8a96459540de8729553e31` |
| Bundle API BIGINT r2 (`178bc5f2`, em produção) | 3.588.619 bytes, SHA-256 `4b32b14dffecf6a154ad6cc7e0f7ad5643fe30621b91ead8c2d95706f4dfa3b8`; sourcemap `41f63ca5def93b3da0469adf819c2152ceeb3cce339bfe90455d723cd38ffee6` |
| Migration ifIndex em PostgreSQL               | **aplicada na IMPLANTAR em 2026-12-17 19:37:42 UTC** (2 min); rollback app-only real em produção; down SQL guardado; sem resíduo de scratch |
| Migration SNMP lease em PostgreSQL            | **aplicada na IMPLANTAR em 2026-12-17 21:19 UTC** (55 migrations; `SnmpHostLease` + índice `expiresAt`); backup pré-piloto `20261217T211358Z-pre-snmp-pilot.dump` |
| Testes SNMP paralelo                           | `snmp-parallel-poller.test.ts` 13/13, `snmp-poller.test.ts` 8/8, `snmp-service.test.ts` 56/56, `prisma-host-repository.test.ts` 18/18 (inclui lease/fence/heartbeat/stop) |
| Piloto SNMP paralelo (60 min)                  | **224/224 tarefas OK**, 0 skips/erros/timeouts, cadência 181–183 s (antes 407–413 s), concorrência 2 → 4; detalhes em `docs/HOMOLOGACAO_SNMP_PARALELO.md` |
| Piloto SNMP paralelo — avaliação consolidada (13 h 58 min) | **3.085/3.086 tarefas OK (99,97%)**, 1 erro de POLL (0,09%) no MX204 sem perda de dados, 0 timeouts/skips; cadência 183–187 s (p95 207–209 s, máx 217–225 s), 0 sobreposição; leases máx 3; API RSS p95 1.092 MB, CPU p95 40,8%, WAL máx 160 MB, banco +16,47 MB/h; 31 virtuais ativas; 0 alarmes novos no piloto; 14 hosts sequenciais a ~375 s; **GO para expansão progressiva em lotes de 4**; allowlist de 4 hosts no fechamento do piloto (12:27 UTC) |
| Expansão SNMP — Lote 1 (2026-12-18 12:57:46–13:58:10 UTC) | **8 hosts em allowlist**; **439/439 tarefas OK**; 0 sobreposição/duplicidade; cadência 185,0–200,9 s (OLT 200,9 s, ressalva); 31 virtuais `READY` (262/262 validadas); OLT 76/64; **PASS/GO com ressalva OLT** |
| Expansão SNMP — Lote 2 (2026-12-18 13:59:24–14:59:45 UTC, revertido) | **12 hosts**; incidente de conectividade SNMP/rede a partir de ~14:38:55 UTC; **561 tarefas: 526 OK, 28 ERROR, 7 TIMEOUT**; 31 virtuais `DEGRADED`; Fast Observer `SNMP_ERROR`; **NO-GO; rollback às 15:04:26 UTC para 8 hosts**; API com 8 inicializações falhas por `onReady` timeout até subir no restart #8 (`NRestarts=8`), MCP-VSI recuperado com `reset-failed`; snapshot intermediário 15:26:42 UTC com recuperação parcial; **conectividade normalizada ~15:47 UTC (16:31 UTC: 18 `CONNECTED`/1 `FAILED` preexistente, 31 `READY`, Fast 200, 294/294 tarefas OK desde 15:50)**; diagnóstico somente leitura concluído (`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`), correções P0 aguardam aprovação; **Lotes 3–4 não aplicados** |
| Testes Hermes G04-B                            | **11/11 passaram** com fixtures atualizadas para o contrato atual: TTL do worker de laboratório 330 s (provider 310 s) e schema de dashboard aceitando V2; contratos operacionais AION/HERMES inalterados |
| Instalação reproduzível                       | `npm ci` + `npm run db:generate` + `npm run build` em árvore limpa validados; inclui `tools/mcp-netvision` e migration de lease |

## Instalação e atualização reproduzíveis

O monorepo consolidado usa `deploy/install.sh` e `deploy/update.sh` (ver `README.md` para pré-requisitos de sistema). Em resumo:

```bash
# instalação nova em /opt/GMJ-NetVision (Ubuntu/Linux, Node >= 20, npm >= 10, PostgreSQL, nginx, systemd)
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision
sudo install -m 600 .env.example .env
sudoedit .env
sudo bash deploy/install.sh

# atualização fast-forward no servidor já instalado
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

Sequência equivalente para validação manual:

```bash
npm ci
npm run db:generate
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npm run build
bash deploy/package-standalone.sh
```

- `update.sh` exige árvore Git limpa, usa apenas `git pull --ff-only`, não altera `.env`, não executa `git reset --hard`, aplica migrations existentes, recompila e só então para o Web, reinicia a API e valida `/health` antes de reiniciar o Web.
- A IMPLANTAR publica atualmente por releases versionadas (`/opt/netvision-auto-activate/releases/<release>` para API e `/opt/GMJ-NetVision-web-responsive/releases/<commit>` para Web) com drop-ins systemd; esse layout continua preservado. O rollback de uma publicação consiste em restaurar a release/drop-in anterior, sem remover dados V2.
- Não há dependência de laboratórios, staging ou caminhos locais de desenvolvimento no código consolidado; os scripts de laboratório existentes não são invocados em runtime.
- Compatibilidade multioperadora: as mudanças de GRÁFICOS e ifIndex são aditivas e genéricas; isolamento por operadora permanece em repositórios, consultas e RBAC. Não foram alteradas outras operadoras nem feitas mudanças em equipamentos.

## Procedimento de rollback consolidado

1. **Aplicação API (BIGINT + hotfix atuais)**: o rollback padrão é **somente de aplicação**, mantendo o schema BIGINT: `bash /opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/patch-api.sh rollback` (remove o drop-in BIGINT, `daemon-reload`, restart da API para `virtual-interfaces-1f5e334c` e reinicia FAST/MCPs). Funciona mesmo após ifIndex > INT4 (validado com cliente Prisma antigo e exercitado em produção durante o incidente do primeiro publish). Para voltar antes do validador: remover `/etc/systemd/system/netvision-api.service.d/…-virtual-validator-api.conf` e usar a base `virtual-interfaces-b84e58bc` (backups `/var/backups/netvision/20261217T184839Z-validator-api-*.{tar.gz,cjs}`).
2. **Aplicação Web**: `4cc0de90` é a atual; rollback disponível em `/opt/GMJ-NetVision-web-responsive/releases/33d2499a195bf62ecb194803e626f8e30737d21f`, reiniciar `netvision-web` e validar HTTP/estáticos.
3. **Schema V2/GRÁFICOS**: rollback de aplicação não remove `ChartDashboard`/`ChartDashboardSection`/`VirtualInterface*`; não executar `DROP`/down destrutivo sem backup e autorização específica. Conversões ELETRONET/IX-SP-V4: backup pré-conversão `/var/backups/netvision/20261217T184937Z-virtual-pre-conversion-dashboards.dump`; restaurar dashboards e arquivar as virtuais criadas se necessário.
4. **ifIndex BIGINT**: **aplicado** (54 migrations; 3 colunas BIGINT). O down SQL guardado em `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` (e em `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/migration.down.sql`) recusa converter se houver ifIndex fora de INT4 e **nunca deve ser executado após a entrada de valores > INT4**; restauração de schema somente a partir do dump `20261217T192945Z-pre-ifindex-bigint.dump` com backup/autorização. Rollback de aplicação (item 1) é o caminho seguro.
5. **Piloto SNMP paralelo**: rollback de aplicação em `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/patch-snmp-pilot.sh rollback` (remove o drop-in do piloto e volta à release `virtual-ifindex-bigint-r2-178bc5f2`; mantém schema BIGINT e `SnmpHostLease`, sem `DROP`); `disable` apenas troca `SNMP_POLL_PARALLEL_ENABLED=false`; `set-concurrency N` altera a concorrência. Backup pré-piloto `20261217T211358Z-pre-snmp-pilot.dump` (~1,5 GB, `.sha256`/`.manifest`).
6. **Expansão SNMP por lote (2026-12-18)**: `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/rollback-batch.sh rollback-batch N` restaura `pilot.env.batch(N-1)` (allowlist cumulativa 4/8/12/16/18), reinicia `netvision-api` + dependentes, aguarda health e faz `reset-failed`/start de MCP-VSI; sem DDL/histórico. Usado em 18/12 às 15:04:26 UTC para reverter o Lote 2 (12→8 hosts); API teve **8 inicializações falhas** por timeout de `onReady` (start inicial + 7 restarts) antes de subir no restart #8 (`NRestarts=8`) e MCP-VSI exigiu `reset-failed`+start manual. Estado em 16:31 UTC: 8 hosts em allowlist; Lotes 3–4 não aplicados; conectividade recuperada (~15:47 UTC; 18 SNMP `CONNECTED`/1 `FAILED` preexistente, 31 virtuais `READY`, Fast Observer 200, 294/294 tarefas OK desde 15:50); diagnóstico somente leitura concluído em [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) — correções P0/P1 e correção de histórico aguardam aprovação (não executadas).
7. **Backup**: preservar `/var/backups/netvision` (dumps completos, `20261217T192945Z-pre-ifindex-bigint.*`, `20261217T211358Z-pre-snmp-pilot.*`, backups de dashboards, evidência de limpeza `20261217T194021Z-cleanup-evidence.tar.gz`, `20261218-snmp-expansion-evidence.tar.gz` e tarballs de drop-ins).

## Limpeza segura de disco já executada na IMPLANTAR

- Diagnóstico inicial (antes da primeira limpeza): 94% usados, ~4,5 GB livres. PostgreSQL `netvision` ~15 GB; `MitigationTrafficObservation` 3.466 MB; `InterfaceOpticalSample` 2.924 MB; `InterfaceMetricHourly` 2.192 MB; partições de `InterfaceMetricSample` ~5,2 GB; `/var/backups/netvision` 6,7 GB.
- Primeira limpeza segura: journal vacuum para 200 MB (603,8 MB), `apt-get clean` (~134 MB), remoção de 37 releases API antigas não referenciadas (~12 GB) e 16 releases Web antigas (~1 GB), preservando releases ativas e de rollback; ~17 GB livres.
- Limpeza definitiva autorizada (2026-12-17 19:40 UTC): removidos `/root/netvision-g07b`, `/root/netvision-g07c2`, builds/staging antigos em `/root` (incluindo `netvision-g07c`, `graficos-*`, `g05b`, `f3c`, `uplinks`, `dashboards-v2`, `clientes`, `nv-p03`, `nv-rc7-src`, `rc5-tools`, `migration`, `virtual-interfaces-r2/r3`, staging `/root/netvision-virtual-interfaces`), `/root/.cache` e `/opt/GMJ-NetVision-vsi-rc-minimal`: **4.001.248.131 bytes (~3,8 GiB)** recuperados; disco final **19,19 GB livres (18 GiB; 76% usados)**. Evidências em `/var/backups/netvision/20261217T194021Z-cleanup-evidence.tar.gz` e `.tsv`.
- Não removidos: backups, releases ativas/rollback, bancos de produção/QA (os 4 QA inativos aguardam backup verificado + aprovação específica), `/home/guilherme`, histórico e configurações definitivas; não foi executado `VACUUM FULL`.
- Preservados por dependência ativa: `/opt/netvision-snapshot/browsers` (681 MB), `/opt/netvision-alarm-preview/preview.env`, `/opt/netvision-web-previas` (318 MB), `/opt/netvision-vsi-results` (env da API), releases API/Web ativas e de rollback.

## Ambientes temporários e pendências

- Staging local (`C:\projetos\_f3c`, `C:\projetos\_virtual-publish`) permanece para esta rodada; staging remoto `/root/netvision-virtual-interfaces` foi removido após transferência do rollback para `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`. Remover temporários locais somente após consolidação final.
- Pendências: (a) aprovar/implementar as correções P0 do diagnóstico do incidente SNMP (`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`), corrigir o histórico contaminado após backup e confirmar a causa de rede além do gateway antes de retomar o Lote 2 e os Lotes 3–4; a avaliação consolidada do piloto foi encerrada com GO em `2026-12-18 12:27 UTC`, o Lote 1 está homologado, o Lote 2 foi revertido (allowlist atual 8 hosts) e a expansão permanece pausada; (b) decisão sobre os 4 bancos QA inativos (backup + aprovação); (c) revisão/limpeza da cadeia de drop-ins antigos se desejado; (d) 9 painéis UNKNOWN seguem conforme revisão anterior; (e) comparação Zabbix/Grafana bloqueada por token Zabbix `Not authorized`; (f) integração à `main` aguarda aprovação (candidato `prep/integracao-main-20261217` atualizado, com as 115 alterações locais preservadas/protegidas). Exceção COMPUTIZE aceita; ELETRONET/IX-SP-V4 convertidas; BIGINT publicado e OLT validada.
- Documentação consolidada em 2026-12-18 (commit `3e8480aa`): [`ESTADO_DO_PROJETO.md`](../ESTADO_DO_PROJETO.md), [`HISTORICO_IMPLEMENTACOES.md`](../HISTORICO_IMPLEMENTACOES.md), [`ROADMAP.md`](../ROADMAP.md), [`AGENTS.md`](../AGENTS.md), guias temáticos em `docs/` e índice central no [`README.md`](../README.md). `BHE-VTA-6730-MPLS-02` permanece sem coleta por falha preexistente de conectividade; não é regressão do piloto.
- **SNMP paralelo avaliado (GO para expansão)**: código em `ParallelSnmpPoller` com pool, agendamento por host/tarefa, lease PostgreSQL (`SnmpHostLease`, TTL 60 s, heartbeat 20 s, renovação condicional, fence antes de persistir, cancelamento de sessões SNMP e liberação graciosa no shutdown), allowlist híbrida com `SnmpPoller` sequencial para os demais hosts, descoberta e auxiliares separadas, Counter64 sentinela, logs `snmp_pilot_task` por tarefa e rollback imediato. Piloto ativo na IMPLANTAR com 4 hosts; avaliação consolidada (13 h 58 min) encerrada antecipadamente com GO para expansão progressiva em lotes de 4, ainda não aplicada; resultados e plano em `docs/HOMOLOGACAO_SNMP_PARALELO.md`; arquitetura consolidada em `docs/COLETORES_SNMP.md`.
