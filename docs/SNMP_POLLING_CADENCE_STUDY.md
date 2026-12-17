# Estudo técnico — reduzir a cadência efetiva de coleta SNMP de ~380 s para ~180 s

Status: estudo + **implementação inicial atrás de feature flag, desligada por padrão**. A cadência de produção permanece inalterada (`SNMP_POLL_PARALLEL_ENABLED=false`); nenhum schema foi alterado e nada foi ativado na IMPLANTAR.

## Implementação preparada (atrás de feature flag)

- `SnmpPoller` ganhou modo paralelo opt-in em `apps/api/src/infrastructure/snmp/snmp-poller.ts`; com `SNMP_POLL_PARALLEL_ENABLED=false` o caminho sequencial homologado é preservado byte a byte em comportamento (mesma guarda `running`, mesma ordem, `pollHost(host)` sem opções).
- Flags (todas com default seguro): `SNMP_POLL_PARALLEL_ENABLED=false`, `SNMP_POLL_HOST_CONCURRENCY=4` (1–8), `SNMP_POLL_HOST_TIMEOUT_MS=90000`, `SNMP_POLL_HOST_MAX_BACKOFF_MS=900000`, `SNMP_POLL_HOST_MAX_FAILURES=3`, `SNMP_POLL_JITTER_RATIO=0.15`, `SNMP_POLL_PRIORITY_HOST_IDS=`, `SNMP_POLL_SEPARATE_DISCOVERY=true`, `SNMP_POLL_DISCOVERY_CONCURRENCY=1`.
- No modo paralelo: agendamento independente por host (`nextDue` calculado do término + intervalo com jitter), pool bounded (`concurrency`), priorização por lista de IDs críticos, backoff exponencial limitado por falhas, timeout por host com isolamento de host lento, e garantia de no máximo uma coleta por host (`state.busy` + `activePolls` do `SnmpService`) — inclusive após timeout, o poll bruto precisa terminar antes de novo agendamento.
- Separação de descoberta: com `SNMP_POLL_SEPARATE_DISCOVERY=true`, a descoberta IF-MIB roda em tarefa própria (concorrência separada configurável) e o poll de contadores chama `pollHost(host, { skipInterfaceDiscovery: true })`; após descoberta bem-sucedida, o próximo tick coleta contadores. O mesmo host nunca tem descoberta e poll simultâneos.
- Monitoramento: métricas por execução (`task`, `startedAt`, `durationMs`, `outcome`, `failures`) via `onHostRun`, log de timeout/ciclo lento e `snapshot()` em memória com estado por host (`nextDueAt`, `discoveryDueAt`, `busy`, falhas, última duração/resultado).
- Persistência em lote já existente no repositório é reaproveitada; nenhuma nova consulta SNMP/SSH, OID ou tabela foi criada.
- Testes dedicados: `snmp-poller.test.ts` (caminho sequencial default, concorrência limitada sem sobreposição, timeout/backoff isolando host lento, separação de descoberta, prioridade, agendamento independente por prazo, defaults seguros, filtro de hosts sem SNMP/credencial).
- Ainda fora desta primeira implementação (proposta para fase seguinte, antes de ligar em produção): separar óptica/MPLS/PPPoE/BGP/alarmes em jobs próprios com intervalos e orçamentos por etapa, deadline cooperativo dentro do cliente SNMP, lease PostgreSQL entre processos e passe opcional de interfaces críticas. O flag desligado mantém o comportamento atual; ao ativar, medir conforme abaixo.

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

## Estimativa de recursos para ~180 s

Premissas: taxa de amostras aproximadamente proporcional a `380/180 ≈ 2,1×`; manter retenção atual de 30 dias para amostras brutas e revisar partições antes de mudar a cadência.

| Recurso                            |       Atual (~380 s) | Estimativa (~180 s) | Observação                                                 |
| ---------------------------------- | -------------------: | ------------------: | ---------------------------------------------------------- |
| Linhas `InterfaceMetricSample`/dia |           ~641,6 mil |        ~1,35 milhão | ~2,1×; inclui interfaces existentes                        |
| Volume lógico bruto/dia            |              ~114 MB |             ~240 MB | índices/TOAST e partições podem aproximar ~300–350 MB/dia  |
| Retenção raw 30 dias               | ~5,2 GB em partições |            ~10,5 GB | revisar `netvision-snmp-retention` e espaço em disco antes |
| WAL/IO de escrita                  |                 base |         ~2× inserts | WAL `max_wal_size` atual 1024 MB; monitorar checkpoints    |
| CPU API                            |                 base |       +0,4–0,8 core | pool de 4 workers + serialização; medir em horário de pico |
| RAM API                            |                 base |         +100–300 MB | buffers/concorrência de walks e filas                      |
| SNMP/rede                          |                 base |  ~2× walks por hora | número de hosts/interfaces não muda; jitter reduz rajadas  |

Os valores são estimativas de planejamento; a meta só deve ser considerada homologada após piloto com um subconjunto de hosts medindo latência por etapa, CPU/RAM, taxa de erros, WAL e tamanho das partições. Não alterar a cadência global sem essa medição e sem decisão de retenção.

## Plano de ativação e rollback

- Implementar atrás de flags (`SNMP_POLL_HOST_CONCURRENCY`, `SNMP_HOST_BUDGET_MS`, intervalo de jobs), com padrão seguro = comportamento atual (concorrência 1 / fila sequencial) até aprovação.
- Piloto: 3–5 hosts representativos (um lento, um Huawei, um Juniper/MikroTik), medindo taxa efetiva, erros e idade das amostras; comparar com a linha de base de 380 s.
- Critérios de aceite: nenhuma sobreposição de ciclo do mesmo host, idade máxima de amostra compatível com a meta, zero aumento de amostras inválidas/zeradas por falha, CPU/RAM/IO dentro do orçamento e `/health` estável.
- Rollback: restaurar `SNMP_POLL_HOST_CONCURRENCY=1`/flags para o caminho anterior e reiniciar a API; nenhuma migration é necessária para o estudo.
