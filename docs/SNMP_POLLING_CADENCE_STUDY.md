# Estudo técnico — reduzir a cadência efetiva de coleta SNMP de ~380 s para ~180 s

Status (2026-12-18 16:31 UTC): **piloto ativo na IMPLANTAR com 8 equipamentos em allowlist (4 do piloto + 4 do Lote 1), migration `20261217193000_snmp_host_lease` aplicada (55 migrations) e release `snmp-parallel-pilot-5cae1eff`; avaliação consolidada do piloto encerrada antecipadamente com GO (12:27 UTC); Lote 1 aplicado e homologado (PASS com ressalva da OLT); Lote 2 revertido às 15:04:26 UTC após incidente de conectividade SNMP/rede; Lotes 3–4 não aplicados; conectividade recuperada ~15:47 UTC; diagnóstico somente leitura concluído em 16:31 UTC e correções P0 aguardando aprovação (`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`)**. O piloto rodou 60 min em concorrência 2 com 224/224 tarefas OK e cadência efetiva de 181–183 s; após os critérios de aceite foi elevado a concorrência 4, onde acumulou ~13 h 58 min com 3.085/3.086 tarefas OK (1 erro de POLL), cadência de 183–187 s, 0 sobreposição/skips e crescimento de banco de ~16,5 MB/h. A coleta sequencial dos demais 10 equipamentos ativos foi preservada; o diagnóstico mostrou que, durante o Lote 2, a redução de 10 para 6 hosts no laço sequencial de 60 s acelerou esses hosts para 60–112 s (proposta de agendamento por vencimento planejado e limite global de PDUs/s em §7 do diagnóstico, não implementada). O default do código continua `SNMP_POLL_PARALLEL_ENABLED=false`; a ativação é apenas via `/etc/netvision-snmp-pilot/pilot.env` na IMPLANTAR. Resultados completos e plano de lotes em `docs/HOMOLOGACAO_SNMP_PARALELO.md`.

## Implementação definitiva (atrás de feature flag)

- `SnmpPoller` sequencial permanece no caminho default (`SNMP_POLL_PARALLEL_ENABLED=false`), sem alteração de comportamento. O modo paralelo é `ParallelSnmpPoller` em `apps/api/src/infrastructure/snmp/snmp-parallel-poller.ts`, selecionado pela flag em `routes.ts`.
- **Pool e agendamento**: pool configurável `SNMP_POLL_HOST_CONCURRENCY=4` (1–8), agendamento independente por host e por tarefa (`POLL`, `DISCOVERY`, `OPTICAL`, `MPLS`, `PPP`, `BGP`), jitter, priorização por `SNMP_POLL_PRIORITY_HOST_IDS`, timeout por tarefa, retry por backoff exponencial limitado (`SNMP_POLL_HOST_MAX_FAILURES`, `SNMP_POLL_HOST_MAX_BACKOFF_MS`) e isolamento de host lento (o slot é liberado no timeout; o host só é reexecutado depois que o poll bruto terminar).
- **Lease PostgreSQL**: `SnmpHostLease` (`hostId` PK, `ownerId`, `acquiredAt`, `expiresAt`, `updatedAt`) adquirida com `updateMany` condicional (dono atual ou expirado) + `create` (P2002 = ocupado), renovada por heartbeat (`SNMP_POLL_LEASE_TTL_SECONDS=60`, heartbeat a cada 20 s) e liberada pelo dono após o poll bruto; `ownerId` é único por tarefa (um poll antigo nunca libera o lease de uma tarefa nova do mesmo processo). `renewSnmpHostLease` só renova lease vigente do mesmo dono; `SnmpLeaseGuard.assertHeld()` é consultado antes das gravações (`updateInterfaceStatuses`, `saveSnmpPoll`, alarmes, ocorrências, `replaceInterfaces`, óptica, MPLS/PPP/BGP), impedindo persistência de worker cujo lease expirou ou foi perdido. No timeout, o fence é invalidado, as sessões SNMP ativas do host são canceladas (`SnmpClientImpl.cancelHost`) e o lease é liberado. No shutdown gracioso, `ParallelSnmpPoller.stop()` invalida fences, cancela sessões e libera os leases do processo; após queda abrupta, o TTL de 60 s limita a recuperação. Fail-closed (`P2021`/erro = não coleta) se a tabela não existir. Em-processo `state.busy` + `activePolls`/`activeAuxiliary` do `SnmpService` também impedem sobreposição.
- **Separação de tarefas**: `POLL` coleta status/contadores/amostras e persiste em lote (`saveSnmpPoll` já usa `createMany`); `DISCOVERY` roda isolada com concorrência própria (`SNMP_POLL_DISCOVERY_CONCURRENCY=1`) e desativa a descoberta inline no poll; óptica, MPLS, PPP e BGP rodam em jobs próprios (`SnmpService.pollAuxiliaryTask`) com cadência própria `SNMP_POLL_AUX_INTERVAL_SECONDS=360` (óptica ainda respeita `OPTICAL_POLL_INTERVAL_SECONDS=300`), sem herdar 180 s. Alarmes de status/métricas/ocorrências permanecem na tarefa de tráfego **após a persistência** e alarmes ópticos na tarefa óptica, respeitando a dependência das amostras que os disparam; falhas neles são fail-safe e não invalidam a coleta.
- **Continuidade RX/TX**: `evaluateTrafficRate` existente segue sendo a única regra (rebase em descontinuidade/reset, teto de capacidade, intervalo obsoleto >15 min, `.45 s` mínimo entre amostras); `MIN_COUNTER_SAMPLE_SECONDS=45` não interfere na cadência alvo de 180 s. Nenhum OID/coletor novo foi criado.
- **Counter64 fora de int8**: `MAX_PERSISTABLE_COUNTER=9223372036854775807n` descarta sentinelas `2^64-1` (ex.: GPON MA5800) sem truncar e sem virar zero/tráfego falso; status/descoberta continuam.
- **Monitoramento**: `onHostRun` emite `task`, `startedAt`, `durationMs`, `delayMs` (atraso em relação ao prazo), `outcome` (`OK/ERROR/TIMEOUT/SKIPPED`) e `failures`; `snapshot()` expõe por host/tarefa `nextDueAt`, `failures`, `lastOutcome`, `lastDurationMs`, `lastDelayMs`, `lastRunAt`, `activeTask`, `busy`. Logs de timeout/ciclo lento e falha de lease.
- **Flags**: `SNMP_POLL_PARALLEL_ENABLED=false`, `SNMP_POLL_HOST_CONCURRENCY=4`, `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS=180`, `SNMP_POLL_AUX_INTERVAL_SECONDS=360`, `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS=3600`, `SNMP_POLL_HOST_TIMEOUT_MS=90000`, `SNMP_POLL_HOST_MAX_BACKOFF_MS=900000`, `SNMP_POLL_HOST_MAX_FAILURES=3`, `SNMP_POLL_JITTER_RATIO=0.15`, `SNMP_POLL_PRIORITY_HOST_IDS=`, `SNMP_POLL_SEPARATE_DISCOVERY=true`, `SNMP_POLL_DISCOVERY_CONCURRENCY=1`, `SNMP_POLL_SEPARATE_AUXILIARY=true`, `SNMP_POLL_LEASE_ENABLED=true`, `SNMP_POLL_LEASE_TTL_SECONDS=60`, `SNMP_POLL_LEASE_RETRY_SECONDS=5`.
- **Testes**: `snmp-parallel-poller.test.ts` (13: concorrência sem sobreposição, lease negado/reagendado, timeout com cancelamento/fence/liberação, heartbeat de renovação, lease perdido bloqueando persistência, descoberta sem antecipar poll, separação discovery+auxiliares, cadência auxiliar independente, prioridade, allowlist do piloto, snapshot, defaults e stop liberando lease), `snmp-poller.test.ts` (8, caminho sequencial/default), `snmp-service.test.ts` (56, inclui `skipAuxiliary`, `pollAuxiliaryTask` e Counter64 fora de int8), `prisma-host-repository.test.ts` (18, inclui aquisição/renovação condicional e fail-closed). Migration aplicada na IMPLANTAR e validada em scratch schema.
- **Compatibilidade**: Huawei/Juniper/MikroTik e demais equipamentos continuam usando o mesmo `SnmpService`/IF-MIB; a única alteração de coleta é o descarte de Counter64 não persistível. A frequência das métricas auxiliares não é aumentada (360 s vs ~380 s observados).

## Situação atual

- `SnmpPoller` roda em `SNMP_POLL_INTERVAL_SECONDS=60` com uma guarda `running` que impede ciclos sobrepostos, mas percorre os hosts sequencialmente (`await service.pollHost` por host).
- `pollHost` já deduplica polling concorrente do mesmo host (`activePolls`), porém todas as etapas ocorrem inline na mesma volta: status (2 walks), snapshots, sistema, métricas de profile, counters, persistência, alarmes/ocorrências, descoberta de UNKNOWN e `refreshOpticalPower`, `refreshMpls`, `refreshPpp`, `refreshBgp`.
- A descoberta de interfaces acontece a cada `INTERFACE_REFRESH_MILLISECONDS=3600000` (1 h) dentro do mesmo ciclo.
- Medições de referência da IMPLANTAR: 19 hosts SNMP, 3.039 interfaces, ~641.612 linhas de `InterfaceMetricSample`/24 h (~114 MB lógicos; partições diárias observadas de ~150–193 MB), cadência efetiva observada de 378–385 s. A maior parte do tempo é gasta por hosts lentos/bloqueios sequenciais e etapas não-críticas, não por falta de intervalo nominal.

## Arquitetura proposta (bounded host workers + jobs separados)

1. **Scheduler por host com pool limitado**
   - Substituir o laço sequencial por uma fila de hosts com pool de workers `SNMP_POLL_HOST_CONCURRENCY` (sugestão inicial: 4, teto 8) e `SNMP_POLL_INTERVAL_SECONDS=60` como tick mínimo.
   - Cada host recebe jitter determinístico/aleatório para espalhar início; ao terminar, agenda o próximo `nextDue` a partir do término + jitter.
   - Um host só pode ter uma coleta em andamento: manter `activePolls` em memória e, para segurança entre processos, lease/advisory lock no PostgreSQL (por exemplo `pg_try_advisory_lock(hashtext('snmp:' || hostId))` ou tabela de lease no padrão já usado por outros coletores). Se o lease/guarda estiver ativo, o host é pulado neste tick — nunca enfileirar duplicado nem sobrepor ciclos.

2. **Isolar etapas não-críticas em jobs próprios**
   - Coleta de status + counters (tráfego) em uma fila de alta prioridade por host, com deadline curto.
   - Descoberta horária de interfaces em job separado com concorrência própria (sugestão 1), sem bloquear a coleta de counters.
   - Óptica/DDM, MPLS, PPP, BGP e alarmes/ocorrências em jobs independentes com intervalos próprios e prioridade menor, mantendo as mesmas interfaces de repositório e regras de frescor.
   - A separação evita que um `refresh*` lento em um equipamento atrase counters de todos os outros.

3. **Deadline, retry e isolamento de host lento**
   - Orçamento por host e por etapa (`SNMP_HOST_BUDGET_MS`, `SNMP_WALK_TIMEOUT_MS`, `SNMP_GET_TIMEOUT_MS`), com timeout cooperativo no cliente SNMP.
   - Até 2–3 tentativas com backoff exponencial + jitter apenas para operações idempotentes de leitura; falha persistente abre circuit breaker do host por N ciclos e registra estado/idade da última amostra, sem contaminar os demais hosts.
   - Hosts indisponíveis entram em quarentena curta e voltam gradualmente; nunca seguram um worker além do orçamento.

4. **Priorização de interfaces críticas (opcional, sem novas OIDs)**
   - Primeiro coletar counters por walk (como hoje) para todas as interfaces; se necessário, um passe opcional de `GET` apenas para uma lista configurável de interfaces críticas (ex.: uplinks/trânsitos) usando OIDs IF-MIB já existentes, dentro do orçamento. Não criar OIDs nem coletores novos; a lista deve ser configuração operacional, não hardcode.
   - Medir antes de ligar: o passe extra dobra chamadas SNMP para essas interfaces e só se justifica se o walk por si só não atingir a meta.

## Medições de linha de base (IMPLANTAR, 2026-12-17 ~19:52 UTC)

- PostgreSQL `netvision`: 14 GB (15.303.341.759 bytes); 45 partições de `InterfaceMetricSample`; último dia completo ~193 MB/partição (média ~181 MB/dia).
- `InterfaceMetricSample`: **628.866 linhas/24 h**, 3.013 interfaces; ~24.891 linhas na última hora; 132 amostras recentes da OLT (60 interfaces com contadores válidos).
- `InterfaceMetricHourly`: 6.844.405 linhas / 2.194 MB; `InterfaceOpticalSample`: 7.102.485 linhas / 2.925 MB.
- WAL: diretório `pg_wal` ~1,1 GB; `max_wal_size=1 GB`, `wal_level=replica`, arquivamento desligado.
- Processos no momento da medição: API RSS ~674 MB, FAST observer ~107 MB, MCP ~184 MB, MCP-VSI ~74 MB; memória disponível ~5,3 GB de 7,4 GB; disco com ~19 GB livres após limpeza.
- Cadência efetiva atual observada nos ciclos sequenciais: ~378–385 s para 18 hosts SNMP/22 devices; ~19 hosts SNMP.

## Estimativa de recursos para ~180 s

Premissas: taxa de amostras aproximadamente proporcional a `380/180 ≈ 2,1×`; manter retenção atual de 30 dias para amostras brutas e revisar partições antes de mudar a cadência.

| Recurso                            |       Atual (~380 s) | Estimativa (~180 s) | Observação                                                 |
| ---------------------------------- | -------------------: | ------------------: | ---------------------------------------------------------- |
| Linhas `InterfaceMetricSample`/dia |           ~628,9 mil |        ~1,32 milhão | ~2,1×; inclui interfaces existentes                        |
| Volume lógico bruto/dia            |          ~181 MB/dia |          ~380 MB/dia | partições crescem ~2,1×; índices/TOAST podem aproximar ~400–450 MB/dia |
| Retenção raw 30 dias               |       ~5,4 GB atuais |           ~11,4 GB | revisar `netvision-snmp-retention` e espaço em disco antes |
| WAL/IO de escrita                  |                 base |         ~2× inserts | WAL `max_wal_size` atual 1024 MB; monitorar checkpoints    |
| CPU API                            |                 base |       +0,4–0,8 core | pool de 4 workers + serialização; medir em horário de pico |
| RAM API                            |                 base |         +100–300 MB | buffers/concorrência de walks e filas                      |
| SNMP/rede                          |                 base |  ~2× walks por hora | número de hosts/interfaces não muda; jitter reduz rajadas  |

Os valores são estimativas de planejamento; a meta só deve ser considerada homologada após piloto com um subconjunto de hosts medindo latência por etapa, CPU/RAM, taxa de erros, WAL e tamanho das partições. Não alterar a cadência global sem essa medição e sem decisão de retenção; não excluir histórico para compensar crescimento.

## Plano do piloto SNMP (3–5 equipamentos representativos)

1. **Pré-requisitos**: aplicar a migration aditiva `20261217193000_snmp_host_lease` (tabela `SnmpHostLease`) na janela aprovada; manter `SNMP_POLL_PARALLEL_ENABLED=false` no `.env` até a autorização do piloto. A migration não altera tabelas existentes.
2. **Configuração do piloto**: definir `SNMP_POLL_PARALLEL_ENABLED=true`, `SNMP_POLL_HOST_ALLOWLIST=<hostIds de 3–5 equipamentos>` (ex.: um Huawei, um Juniper/MikroTik, um host lento e um crítico; escolher pelos IDs reais da instalação), `SNMP_POLL_HOST_CONCURRENCY=4`, `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS=180`, `SNMP_POLL_AUX_INTERVAL_SECONDS=360`, `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS=3600`, `SNMP_POLL_SEPARATE_DISCOVERY=true`, `SNMP_POLL_SEPARATE_AUXILIARY=true`, `SNMP_POLL_LEASE_ENABLED=true`, `SNMP_POLL_LEASE_TTL_SECONDS=600`. Reiniciar somente a API. Com a allowlist preenchida, a rota sobe o `ParallelSnmpPoller` apenas para os hosts listados e mantém um `SnmpPoller` sequencial excluindo esses IDs para os demais — os 3–5 hosts do piloto ficam em 180 s e o restante continua na cadência atual, sem pausa e sem aumento de frequência.
3. **Métricas a coletar (antes/depois, 30–60 min)**: cadência efetiva por host (`lastPollingAt`), `onHostRun`/`snapshot` (duração, atraso, falhas, timeout, SKIPPED por lease), idade máxima das amostras, contagem de linhas/24 h extrapolada, tamanho das partições/WAL (`pg_stat_wal`, `pg_wal`), CPU/RSS dos processos, erros SNMP e saúde `/health`/Web/MCP/FAST observer.
4. **Critérios de aceite**: nenhuma sobreposição do mesmo host; idade máxima compatível com ~180 s + duração do ciclo; nenhuma amostra inválida/zerada nova; sem regressão de contadores RX/TX; CPU/RAM/IO dentro do orçamento; nenhuma falha de lease/duplicidade; serviços estáveis; nenhum crescimento fora do previsto sem plano de retenção aprovado.
5. **Rollback do piloto**: `SNMP_POLL_PARALLEL_ENABLED=false` (e limpar allowlist), reiniciar a API; o `SnmpPoller` sequencial homologado volta a coletar todos os hosts. A migration de lease pode permanecer (aditiva) ou ser revertida somente com backup/autorização; nenhum histórico é apagado.
6. **Após o piloto**: decidir retenção/partições (30 dias atuais) com base nas medições antes de ampliar para toda a frota; manter a flag desligada até autorização específica.

## Resultado da expansão em lotes (2026-12-18)

- **Lote 1 (8 hosts, 60 min, 12:57:46–13:58:10 UTC)**: **439/439 tarefas OK**; cadência média 185,0–200,9 s (p95 206,5–223,8 s; 0 gaps >240 s); a OLT X15 ficou em **200,88 s** (duração média do POLL 18,79 s) — a cadência efetiva inclui a duração do poll porque o próximo vencimento é `finishedAt + jitter(180 s)`; para cumprir 160–200 s estritos em hosts lentos seria necessário ajustar o agendamento (`startedAt + intervalo`) em mudança de código futura, não feita nesta etapa. Recursos folgados: RSS p95 1.042 MB, load1 p95 1,16/máx. 1,57, banco +22,6 MB/h.
- **Lote 2 (12 hosts, 13:59:24–14:59:45 UTC)**: incidente de conectividade SNMP/rede a partir de ~14:38:55 UTC; 561 tarefas (526 OK, 28 ERROR, 7 TIMEOUT), cadência média 197,85–224,04 s e delays até 203 s; recursos do servidor normais, mas rede/equipamentos com perda/latência intermitente. **Lote 2 revertido às 15:04:26 UTC**; Lotes 3–4 não aplicados; expansão pausada. Detalhes em [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md).
