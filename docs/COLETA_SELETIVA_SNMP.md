# Coleta SNMP seletiva por interface (60 s / perfis) — implementação, arquitetura e publicação

**Status (2026-12-21):** **publicada e homologada na IMPLANTAR** (release API `snmp-selective-41b1cdd1` / Web `545eda08…`, migration `20261220120000_snmp_selective_collection` aplicada — 57 migrations, flag `SNMP_POLL_SELECTIVE_ENABLED=true`, piloto de **15 interfaces em 6 hosts a 60 s**). Evidências, correções de agendamento descobertas na homologação (`752ee308`, `e98d149f`, `41b1cdd1`), resultados das janelas de 60 min e rollback: [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) e §14. As seções §1–§13 preservam a arquitetura e o plano original (implementação de 2026-12-20); a expansão para outras interfaces/operadoras depende de nova aprovação. SPEEDYWAY, VNT e ITOP não foram alteradas por esta publicação.

Documentos relacionados: [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md), [`COLETORES_SNMP.md`](./COLETORES_SNMP.md), [`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md), [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md), [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md), [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md), [`INSTALACAO_PORTABILIDADE.md`](./INSTALACAO_PORTABILIDADE.md), [`SEGURANCA.md`](./SEGURANCA.md), [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md), [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md) (proposta original de 18/12, superada por este documento na arquitetura final).

---

## 1. O que foi entregue

| Área | Entrega | Onde |
| --- | --- | --- |
| Contrato puro | perfis 60/120/180/300/600 s, intervalos personalizados seguros (múltiplos de 60 s entre 60 e 3600 s), herança `interface → equipamento → global → normal`, família/tipo de interface, estimativa de carga, limites partilhados e DTOs | `packages/shared/src/snmp-collection.ts` (+ `snmp-collection.test.ts`) |
| Banco (aditivo) | `SnmpCollectionSetting` (override global por operadora), `SnmpCollectionDevicePolicy` (override por equipamento), `SnmpCollectionInterfacePolicy` (override por interface); FKs `ON DELETE CASCADE`, índices por `operator` | `apps/api/prisma/schema.prisma`, migration `20261220120000_snmp_selective_collection` |
| Repositório | leitura/escrita escopada por operadora; resolução da cadência efetiva em SQL; inventário paginado/filtrado; cadência observada (mediana dos intervalos das amostras válidas recentes); última amostra; plano efetivo seletivo | `snmp-collection-repository.ts`, `prisma-snmp-collection-repository.ts` |
| Serviço | RBAC (escrita só ADMIN; leitura autenticada), limites da instalação e orçamento de requisições (409), lote idempotente, retorno ao padrão (`null`), herança, auditoria estruturada, plano do agendador | `snmp-collection-service.ts` (+ testes) |
| API | `GET/PUT /api/snmp/collection/settings`, `GET /api/snmp/collection/interfaces`, `GET /api/snmp/collection/devices`, `PUT /api/snmp/collection/devices/:deviceId`, `POST /api/snmp/collection/assignments` | `apps/api/src/snmp-collection-routes.ts` (+ testes) |
| Web | nova área **Coleta SNMP** no menu principal (`?view=snmp-coleta`): perfil global, por equipamento e por interface, seleção múltipla, aplicação em lote, pesquisa por equipamento/alias/descrição/tipo, herança/override/retorno ao padrão, frequência configurada × observada, idade da última amostra | `apps/web/src/components/snmp-collection/…`, `lib/snmp-collection-api.ts`, `lib/snmp-collection-format.ts` (+ testes) |
| Ownership do tráfego | `SelectiveCollectionRegistry` (dono único por interface) + `SnmpService.pollHost` não persiste tráfego de interface seletiva; `HostBusyLock` impede POLL normal e seletivo no mesmo host ao mesmo tempo (mesmo processo) | `selective-collection-registry.ts`, `snmp-service.ts`, `snmp-host-limiter.ts`, `snmp-parallel-poller.ts` |
| Coleta direcionada | `SnmpService.pollSelectiveTraffic`: GET agrupado de 6 OIDs por interface (HC in/out octets + erros/descartes), sem WALK; fallback legado explícito só quando nenhum HC existe; FCS opcional quando o histórico mostra suporte; `evaluateTrafficRate` + evidência de capacidade; grava só `InterfaceMetricSample` | `snmp-service.ts` (+ `snmp-service.selective.test.ts`) |
| Agendador | `SelectiveSnmpPoller`: um grupo por `(host, cadência)`; grade absoluta determinística (FNV-1a), jitter residual 1 % por slot, descarte de slots perdidos, backoff, timeout, lease/heartbeat/fencing, pool global de 4 workers, trava por host, governador global (categoria POLL), allowlist do piloto, reconciliação do plano | `snmp-selective-poller.ts` (+ testes) |
| Evidência de capacidade Vlanif | `VLAN_DEVICE_PHYSICAL_SUM`: `Vlanif`/`Vlan` com `speedBps` nominal usa a soma física do equipamento como teto conservador (sem tolerância), na escrita e na leitura | `interface-capacity.ts`, `traffic-rate.ts`, `prisma-host-repository.ts` (+ testes) |
| Gráficos | bucket RAW de 60 s disponível para tráfego independentemente do poll nominal (`min(SNMP_POLL_INTERVAL_SECONDS, 60)`); a série adapta a resolução ao espaçamento observado — dashboards `CLIENTES`/`UPLINKS BGP` usam a maior resolução disponível sem alteração de painéis | `apps/api/src/routes.ts` (ChartQueryService) |
| Interfaces virtuais | modo AUTO já converge para 60 s quando todos os membros passam a 60 s, mantém 180 s em membros mistos (60/180) e preserva lacunas/histórico; teste novo cobre o cenário de coleta seletiva | `virtual-interface-auto-cadence.test.ts` |

**Flags (todas com default seguro):** `SNMP_POLL_SELECTIVE_ENABLED=false`, `SNMP_POLL_SELECTIVE_MAX_INTERFACES=128`, `SNMP_POLL_SELECTIVE_MAX_INTERFACES_PER_HOST=24`, `SNMP_POLL_SELECTIVE_MAX_REQUESTS_PER_SECOND=2`, `SNMP_POLL_SELECTIVE_INTERFACES_PER_REQUEST=4`, `SNMP_POLL_SELECTIVE_CONCURRENCY=2`, `SNMP_POLL_SELECTIVE_PLAN_REFRESH_SECONDS=60`. O coletor seletivo só nasce com `SNMP_POLL_SELECTIVE_ENABLED=true` **e** `SNMP_POLL_PARALLEL_ENABLED=true` **e** banco disponível.

---

## 2. Modelo de perfis, herança e limites

- **Perfis iniciais:** 60, 120, 180, 300 e 600 s. **Personalizados:** inteiros entre 60 e 3600 s, múltiplos de 60 s (passo alinhado à grade de coleta). Valores fora disso são rejeitados com `400 SNMP_COLLECTION_CADENCE_INVALID`.
- **Herança:** `override da interface` → `override do equipamento` → `override global da instalação` → `cadência normal do coletor` (`SNMP_POLL_TRAFFIC_INTERVAL_SECONDS`, 180 s na IMPLANTAR). A resolução é feita pela mesma função pura (`resolveSnmpCollectionCadence`) no serviço, no SQL do repositório, no coletor e na UI.
- **Faixa seletiva:** a interface pertence à coleta seletiva **somente** quando a cadência efetiva difere da normal. Um override igual à cadência normal (ex.: 180 s) não cria faixa seletiva — a interface continua no POLL normal (evita dono duplicado).
- **Isolamento por operadora:** as tabelas têm `operator`; o serviço usa `NETVISION_OPERATOR`; vínculos de política são filtrados por operadora em todas as leituras. Requisições com `operator` diferente respondem `409 OPERATOR_SCOPE_VIOLATION`. Nenhuma configuração de outra operadora é lida ou alterada.
- **Tetos absolutos (não configuráveis acima):** 256 interfaces seletivas, 48 por equipamento, 4 req/s, 8 interfaces por GET, lote de 200, página de 200, nota de 200 caracteres. A instalação pode configurar valores **menores** pelas flags acima.
- **Orçamento:** antes de gravar qualquer alteração (global, equipamento ou lote), o serviço calcula o plano prospectivo (todas as interfaces da instalação, com a herança aplicada) e recusa com `409 SNMP_COLLECTION_LIMIT_EXCEEDED` / `409 SNMP_COLLECTION_BUDGET_EXCEEDED` se exceder os tetos ou o orçamento `SNMP_POLL_SELECTIVE_MAX_REQUESTS_PER_SECOND`. Nada é persistido quando a validação falha.

### 2.1 Tabelas (migration aditiva `20261220120000_snmp_selective_collection`)

| Tabela | Chave | Campos |
| --- | --- | --- |
| `SnmpCollectionSetting` | `operator` (PK) | `defaultCadenceSeconds` (null = sem override), `updatedById`, `createdAt`, `updatedAt` |
| `SnmpCollectionDevicePolicy` | `deviceId` (PK, FK `Device` `ON DELETE CASCADE`) | `operator`, `cadenceSeconds`, `note`, `updatedById`, `createdAt`, `updatedAt`, índice `operator` |
| `SnmpCollectionInterfacePolicy` | `interfaceId` (PK, FK `Interface` `ON DELETE CASCADE`) | `operator`, `cadenceSeconds`, `note`, `updatedById`, `createdAt`, `updatedAt`, índice `operator` |

Migration somente `CREATE TABLE`/`CREATE INDEX`/`ADD CONSTRAINT`; sem `DROP`, sem alteração de tabelas existentes; rollback = aplicação anterior + (opcionalmente) remover as três tabelas novas, sem perda de dados existentes.

---

## 3. Arquitetura da coleta

### 3.1 Ownership único por interface (sem duplicidade)

1. `SelectiveCollectionRegistry` mantém o plano vigente (carregado de `SnmpCollectionService.buildPlan()`, revalidado a cada `SNMP_POLL_SELECTIVE_PLAN_REFRESH_SECONDS`). Em falha de leitura, **preserva o último plano conhecido** (nunca esvazia a propriedade por erro transitório) — o POLL normal não volta a gravar tráfego de interface seletiva por causa de um erro de banco temporário. O primeiro carregamento acontece antes do primeiro tick do poller seletivo.
2. `SnmpService.pollHost` (POLL normal de 180 s) consulta `ownedInterfaceIds(hostId)` e **não gera amostra de tráfego** (nem altera baseline) para essas interfaces; o WALK normal continua apenas como leitura operacional do ciclo. Status/erros/óptica/auxiliares permanecem exatamente como hoje.
3. `SnmpService.pollSelectiveTraffic` é o **único** escritor do tráfego das interfaces seletivas e grava somente `InterfaceMetricSample` (não cria `DeviceMetricSample`, não atualiza `lastPollingAt`, não altera status).
4. `HostBusyLock` (compartilhada entre `ParallelSnmpPoller` e `SelectiveSnmpPoller` no processo) impede que o mesmo host receba POLL normal e coleta seletiva ao mesmo tempo; o `SnmpHostLease` (TTL 60 s, heartbeat 20 s, fencing em cada persistência) continua sendo a barreira entre processos e instâncias. `pollSelectiveTraffic` também recusa sobrepor um poll/auxiliar do mesmo host no mesmo processo (`SKIPPED`).
5. Troca de perfil/retorno ao padrão: ao remover o override, a interface volta ao POLL normal e o `evaluateTrafficRate` usa o último contador conhecido como baseline; intervalo acima de 15 min vira baseline (sem taxa artificial); descontinuidade/reset viram baseline sentinela `-1` (nunca pico). O caminho inverso (entrar na faixa seletiva) igualmente parte do último contador conhecido.
6. Inclusão/remoção de membros em um grupo existente preserva a grade; a próxima execução do grupo é antecipada para o próximo tick (≤ 1 s). Grupo removido deixa de existir; host sem grupos sai do agendador.

### 3.2 Consulta SNMP direcionada (`pollSelectiveTraffic`)

- Por grupo, as interfaces são divididas em blocos de `SNMP_POLL_SELECTIVE_INTERFACES_PER_REQUEST` (default 4; máx. 8). Cada bloco é **um GET** com 6 OIDs por interface: `ifHCInOctets`, `ifHCOutOctets`, `ifInErrors`, `ifOutErrors`, `ifInDiscards`, `ifOutDiscards` (constantes já homologadas do perfil genérico IF-MIB). **Nenhum WALK** é executado na coleta seletiva.
- **Counter64 primeiro.** Só quando **nenhum** alvo do bloco devolve os dois sentidos HC é feito o fallback legado explícito (`ifInOctets`/`ifOutOctets`, `counterWidth=32`, `counterSource=LEGACY`) — mesma semântica do coletor normal. Interface sem os dois sentidos, ou com valor não persistível (ex.: sentinela `2^64-1` de GPON indisponível, > `MAX_PERSISTABLE_COUNTER`), é ignorada — nunca vira zero nem tráfego.
- **FCS (EtherLike-MIB)** só é consultado quando o histórico da interface mostra que o equipamento suporta a métrica (`fcsErrors` não nulo no último snapshot); HC primeiro, fallback 32 bits se nada vier.
- **Cálculo:** única regra `evaluateTrafficRate` (descontinuidade, acima de capacidade, intervalo obsoleto, mudança de largura/origem) com `capacityLimitBps` vindo de `resolveInterfaceCapacityEvidence` (inclui a regra Vlanif, §6). Deltas de erros/descartes/FCS e ocorrências operacionais seguem o mesmo caminho do POLL normal.
- **Governador global:** cada GET passa pelo `SnmpClientImpl.get` (uma aquisição de governador por GET, categoria `POLL`), portanto respeita o mesmo token bucket global (12 req/s, rajada 24), o teto da categoria POLL, o limite global de 8 requisições em voo e o de 2 por host, incluindo o arquivo compartilhado fail-closed API ↔ Fast Observer.

### 3.3 Agendador (`SelectiveSnmpPoller`)

- **Grupo = `(hostId, cadenceSeconds)`** — todas as interfaces do mesmo host com a mesma cadência efetiva viajam juntas na mesma grade.
- **Grade absoluta determinística:** `slot = phase + k·interval` com `phase = FNV-1a("${hostId}:SELECTIVE:${cadence}") × interval`, idêntica entre ciclos e reinícios; jitter residual determinístico de 1 % por slot (mesmo `SNMP_POLL_JITTER_RATIO`, teto 5 %); **descarte de slots perdidos** (após ciclo lento/host ocupado o próximo slot é o primeiro da grade após `finishedAt + guarda`, sem rajada de recuperação e sem deriva).
- **Sem sobreposição:** o host só executa um grupo por vez; host com trava (`HostBusyLock`, POLL normal em andamento) ou ocupado em outro grupo é pulado e executado no tick seguinte; `concurrency` default 2 workers dedicados, mas sempre dentro do pool global `HostSlotLimiter` (4 workers) compartilhado com o poller paralelo.
- **Falhas:** erro/timeout (60 s) → backoff exponencial (base 5 s, teto 900 s, `maxFailures` 3); timeout invalida o fence, cancela a consulta (`cancelHost`) e libera o lease; lease negado → `SKIPPED` sem contar falha, retenta em `SNMP_POLL_LEASE_RETRY_SECONDS` (5 s); sucesso zera falhas e volta à grade.
- **Allowlist:** quando `SNMP_POLL_HOST_ALLOWLIST` está definida, o poller seletivo **só** agenda hosts da allowlist (a mesma do piloto paralelo). `BHE-VTA-6730-MPLS-02` continua fora.
- **Métricas:** cada execução emite `snmp_selective_task` (log JSON) com `task: 'POLL_SELECTIVE'`, `cadenceSeconds`, `interfaces`, `plannedDueAt`, `dueAt`, `queueDelayMs`, `governorWaitMs`, `collectionMs`, `observedIntervalMs`, `outcome`, `failures`, `requests`, `samples`, `baselines`, `skipped` — mesmas métricas separadas da otimização do agendamento.
- **Snapshot:** `snapshot()` expõe hosts, grupos, próxima execução, última execução, requisições/amostras/baselines e ocupação.

---

## 4. API `/api/snmp/collection/*`

| Método/rota | Papel | Descrição |
| --- | --- | --- |
| `GET /api/snmp/collection/settings` | autenticado | configuração global, flag `enabled`, perfis, limites, carga estimada, permissões (`canManage` = ADMIN) |
| `PUT /api/snmp/collection/settings` | ADMIN | `{ cadenceSeconds: number \| null }` — override global (`null` remove) |
| `GET /api/snmp/collection/interfaces` | autenticado | inventário paginado/filtrado: `q` (equipamento, hostname, interface, alias, descrição, fabricante, modelo), `deviceId`, `cadenceSeconds`, `scope` (`ALL`/`SELECTIVE`/`INTERFACE`/`DEVICE`/`GLOBAL`/`DEFAULT`), `family`, `limit` (1–200, default 50), `offset`; retorna cadência efetiva, origem, seletiva, **cadência observada** e última amostra |
| `GET /api/snmp/collection/devices` | autenticado | resumo por equipamento: interfaces, seletivas, override do equipamento, cadência herdada e origem, carga |
| `PUT /api/snmp/collection/devices/:deviceId` | ADMIN | `{ cadenceSeconds: number \| null, note? }` — override do equipamento |
| `POST /api/snmp/collection/assignments` | ADMIN | `{ items: [{ interfaceId, cadenceSeconds: number \| null, note? }] }` — lote (máx. 200; `null` = voltar a herdar) |

- **Sem SNMP/SSH:** nenhuma rota executa coleta, comando ou alteração em equipamento; somente leitura/escrita de configuração no banco.
- **RBAC:** escrita somente `ADMIN` (`403 SNMP_COLLECTION_FORBIDDEN`); `VIEWER`/`OPERATOR` leem. Sem sessão → `401`.
- **Operadora:** `operator` opcional na query/corpo; divergente → `409 OPERATOR_SCOPE_VIOLATION`.
- **Disponibilidade:** sem banco (`DEMO_MODE`) ou sem a migration aplicada → `503 SNMP_COLLECTION_UNAVAILABLE` (nenhuma query às tabelas ausentes).
- **Erros:** `{ code, message, … }` com `issues` (400), `interfaceIds` (404), `load`/`limits`/`hosts` (409). `Cache-Control: no-store` em todas as respostas.
- **Auditoria:** log estruturado `snmp collection settings|device|assign` com operadora, usuário e resumo (sem credenciais; somente IDs resumidos).

---

## 5. Interface Web (área **Coleta SNMP**)

- Novo botão **Coleta SNMP** na navegação principal (`WorkspaceView = 'SNMP_COLLECTION'`; `?view=snmp-coleta` ou `?view=snmp-collection`; acesso por `GET`/`PUT` acima).
- **Instalação:** badge ativo/desligado (flag do servidor), cadência normal, perfil global atual, nº de interfaces seletivas, demanda estimada (req/s) e limites da instalação; seletor do perfil global com "Seguir a cadência normal".
- **Equipamentos:** tabela com fabricante/modelo, nº de interfaces, seletivas, seletor de perfil do equipamento (herdar / perfis), cadência herdada + origem, nota e salvar. Mostra explicitamente a herança (`Equipamento`, `Global`, `Padrão`).
- **Interfaces:** busca textual, filtro por equipamento e escopo, tabela paginada com caixa de seleção por linha e "selecionar página", perfil efetivo + badge seletiva/normal, origem, **cadência observada** com aviso quando `observado > 1,5 × configurado`, última amostra (idade relativa + horário), seletor individual (herdar / perfis) e nota. Ações em lote: aplicar perfil + nota às selecionadas; voltar ao padrão (remover override).
- **Somente leitura para não-ADMIN:** seletores e botões desabilitados com aviso "Somente ADMIN altera a coleta seletiva".
- **Sem dados:** mensagens explícitas ("sem amostra", "—", "Nenhuma interface encontrada"); o painel nunca apresenta valor antigo como atual.
- Enquanto a flag estiver desligada, a tela avisa que a configuração pode ser preparada, mas nenhuma coleta em 60 s é executada.

---

## 6. Evidência de capacidade em `Vlanif`/`Vlan`

**Problema (pendência registrada):** `RNS-FLOR Vlanif3048`, `RNS-UAY Vlanif3048` e `SPO-EQUINEX-6730 Vlanif4005` reportam `speedBps = 1 Gbps` no IF-MIB, mas transportam tráfego real acima da nominal — nas Vlanif3048 em períodos de pico (~5 Gbps no sentido TX em 19–20/12, ex.: +114,35e9 octetos em ~180 s ≈ 5,05 Gbps) e na Vlanif4005 de forma contínua (~6–7 Gbps); a guarda de capacidade (`ABOVE_CAPACITY`) convertia essas amostras em baseline sentinela `-1` (lacunas artificiais).

**Decisão:** em interfaces `Vlanif`/`Vlan` (nome padronizado `^vlan(if)?\d+`), o `speedBps` do IF-MIB é uma taxa **nominal**, não a capacidade real. A evidência de capacidade passa a usar a **soma das capacidades físicas positivas do equipamento** (mesma soma já usada como teto conservador para lógicas sem `speedBps`) quando ela é maior que o valor explícito:

- Novo tipo de evidência `VLAN_DEVICE_PHYSICAL_SUM` (`evidence: "vlan:sum(physical.speedBps)=…>speedBps=…"`), `toleranceRatio = 0` (teto físico conservador, não velocidade inventada).
- **Proteção preservada:** nada acima da soma física do equipamento é aceito (ex.: 49 Tbps continua rejeitado); interfaces físicas e `Eth-Trunk` com `speedBps` explícito continuam com a regra anterior (teto = `speedBps × 1,10`); descontinuidade, mudança de largura/origem e intervalo obsoleto continuam virando baseline.
- **Leitura consistente:** `getInterfaceHistory`, `getInterfaceHistoryRange` e `getInterfaceMetrics` passam a resolver o mesmo teto por evidência (`trafficLimitForInterface`), então as amostras de ~5 Gbps aparecem nos gráficos/histórico em vez de serem filtradas como "acima da capacidade". Para interface física com `speedBps` explícito o resultado é idêntico ao anterior; para as demais, a soma física é carregada uma vez.
- **Fora do escopo:** o Fast Observer (`fast-traffic-rate.ts`) chama a evidência sem o inventário do equipamento e mantém o teto por `speedBps` (fail-closed para mitigação); a utilização % (`rxUtilization`) continua referenciando `speedBps` (indicador administrativo), o que pode exceder 100 % em Vlanif — documentado como limitação conhecida.
- **Sem alteração de histórico:** nenhuma amostra antiga é reescrita; as três interfaces passam a produzir amostras válidas a partir da próxima coleta após publicação.
- Testes: `interface-capacity.test.ts` (Vlanif com soma física, sem inventário, explícito maior, física/Eth-Trunk inalterados, 49 Tbps rejeitado) e `traffic-rate.test.ts` (leitura com teto de evidência).

---

## 7. Gráficos e interfaces virtuais

- **Dashboards `CLIENTES` e `UPLINKS BGP`:** nenhum painel é alterado. O `ChartQueryService` passa a usar `pollIntervalSeconds = min(SNMP_POLL_INTERVAL_SECONDS, 60)` para permitir bucket RAW de 60 s; `assembleChartSeries` eleva a resolução efetiva ao espaçamento observado real (`max(bucket, minResolution, observedSpacing)`), mantendo linhas contínuas quando há dados, a comparação de 24 h em laranja pontilhado, layout, legendas e a ausência de zeros artificiais (amostras de baseline `-1` continuam filtradas por `rxBps > -1`). Com dados de 60 s a resolução sobe automaticamente para 60 s; com dados de 180 s permanece 180 s (comportamento atual).
- **Interfaces virtuais (modo AUTO):** `VirtualInterfaceEvaluator` já usa a cadência observada dos membros (mediana dos intervalos) e `chooseVirtualCadenceSeconds` (o membro mais lento):
  - todos os membros a 60 s → AUTO converge para 60 s após 3 confirmações (histerese 15 %, cooldown 60 min);
  - membros mistos 60/180 s → virtual em 180 s (menor frequência efetiva);
  - membros indisponíveis/lacunas reais → preservadas, sem zeros artificiais, sem reescrever amostras antigas;
  - revisões, histerese, cooldown e histórico inalterados. Novo teste cobre "todos em 60 s".

---

## 8. Piloto IMPLANTAR — lista inicial de interfaces candidatas

**Base:** inventário exportado da produção em **2026-12-16** (`inventario-uplinks-externos-implantar.csv`, 337 enlaces externos com `hostname`, `interface`, `alias`, `oper_status`, `speed_gbps`) e o mapeamento canônico de [`UPLINKS_BGP.md`](./UPLINKS_BGP.md). Todos os equipamentos abaixo estão na **allowlist de 18 hosts** homologada.

> **Ressalva de confirmação:** o acesso SSH de leitura à IMPLANTAR (`45.163.144.8:2222`) **estava indisponível (timeout/porta fechada) durante esta etapa**; portanto os `interfaceId`/`ifIndex` atuais não puderam ser lidos do banco agora. A lista abaixo fixa `equipamento + interface + alias` (identidade estável). Na aprovação, antes de aplicar, confirmar na nova tela (busca) ou via `GET /api/snmp/collection/interfaces?q=...` os `interfaceId`, `ifIndex`, `alias`, `operStatus` e `speedBps` vigentes; não aplicar em interface que esteja DOWN ou com identidade divergente.

| # | Equipamento (hostname) | Interface | Alias (inventário) | Velocidade | Operadora/alvo | Observação |
| ---: | --- | --- | --- | ---: | --- | --- |
| 1 | `BHE-VTA-S6750-MPLS-01` | `Eth-Trunk23` | TUDDO | 100 Gbps | TUDDO | LAG canônico (UPLINKS_BGP §TUDDO) |
| 2 | `SPO-EQUINIX-6750-MPLS-01` | `Eth-Trunk2` | LACP-TUDDO | 100 Gbps | TUDDO | LAG alternativo no SPO (snapshot 12/16: UP) |
| 3 | `SPO-EQUINIX-6750-MPLS-01` | `100GE1/0/3` | IX-BR | 100 Gbps | IX.BR | PTT/BGP; `SPO-EQUINIX-6730` tem IX-BR DOWN (excluído) |
| 4 | `SPO-EQUINIX-6750-MPLS-01` | `Eth-Trunk10` | IX.SP | 100 Gbps | IX.SP | LAG do route server Vogel |
| 5 | `NE8-IXBR` | `Eth-Trunk1.1244` | IX-RJ-CENTURY-V4 | 300 Gbps | IX.RJ | subinterface IPv4 |
| 6 | `NE8-IXBR` | `Eth-Trunk1.1245` | IX-RJ-CENTURY-V6 | 300 Gbps | IX.RJ | subinterface IPv6 |
| 7 | `BHE-VTA-S6750-MPLS-01` | `Eth-Trunk11` | LACP-CIRION | 200 Gbps | CIRION/LEVEL3 | LAG canônico CIRION |
| 8 | `VTA-MX204-BGP-01` | `ae0.3998` | CIRION | 400 Gbps | CIRION | Juniper MX (Subscriber/BGP) |
| 9 | `BHE-VTA-F1A-BGP-01` | `Eth-Trunk1.1043` | LEVEL3 | 300 Gbps | CIRION/LEVEL3 | sessão full-table LEVEL3 |
| 10 | `BHE-VTA-S6750-MPLS-01` | `Eth-Trunk37` | LACP-SEABORN-BH | 200 Gbps | SEABORN | LAG canônico SEABORN (S6750) |
| 11 | `SPO-EQUINIX-6750-MPLS-01` | `Eth-Trunk11` | LACP-SEABORN | 100 Gbps | SEABORN | LAG canônico SEABORN (SPO) |
| 12 | `BHE-VTA-S6750-MPLS-01` | `100GE1/0/12` | ELETRONET | 100 Gbps | ELETRONET | uplink físico 100G |
| 13 | `BHE-VTA-S6750-MPLS-01` | `100GE1/0/14` | ELETRONET | 100 Gbps | ELETRONET | uplink físico 100G |
| 14 | `SPO-EQUINIX-6750-MPLS-01` | `100GE1/0/2` | ELETRONET | 100 Gbps | ELETRONET | uplink físico 100G |
| 15 | `SPO-EQUINIX-6730-MPLS-01` | `100GE0/0/1` | Computize L2 LIVENET PP13 | 100 Gbps | COMPUTIZE/CPTZ | L2 LIVENET (o doc UPLINKS_BGP registrou DOWN em 12/17; snapshot 12/16 UP — **confirmar estado antes de aplicar**) |
| 16 | `BHE-VTA-F1A-BGP-01` | `Eth-Trunk1.2193` | COMPUTIZE MITIGACAO | 300 Gbps | COMPUTIZE/CPTZ | sessão full-table com a mitigadora |

- **16 interfaces em 6 equipamentos** (todos na allowlist): `BHE-VTA-S6750-MPLS-01` (5), `SPO-EQUINIX-6750-MPLS-01` (5), `BHE-VTA-F1A-BGP-01` (2), `NE8-IXBR` (2), `VTA-MX204-BGP-01` (1), `SPO-EQUINIX-6730-MPLS-01` (1). **Não** foram incluídas `Vlanif` (serão beneficiadas pela correção de capacidade §6, mas não entram no piloto inicial), interfaces DOWN, `Eth-Trunk24` ("TUDDO TESTE"), membros físicos de LAGs já representados pelo agregado, nem qualquer interface de `BHE-VTA-6730-MPLS-02` (inacessível).
- **MPLS de 100 Gbps:** os uplinks MPLS internos de 100 Gbps (pares `100GE` S6750 ↔ 6730 etc.) seguem disponíveis para uma segunda onda; o piloto prioriza os uplinks de trânsito/IX acima, que são os alvos de negócio.

### 8.1 Estimativa de carga e armazenamento (16 interfaces, perfil 60 s)

| Item | Cálculo | Resultado |
| --- | --- | --- |
| Grupos | 1 grupo por (host, cadência) | 6 grupos (5 hosts com 1 grupo 60 s; S6750 e SPO-6750 com 5 interfaces → 2 GETs cada) |
| GETs por tick de 60 s | `ceil(5/4)+ceil(5/4)+1+1+1+1` | **8 GETs/min** |
| Requisições sustentadas | 8 / 60 | **≈ 0,133 req/s** (vs. 2,67–2,88 req/s efetivos atuais; **+~5 %**; orçamento POLL 10,8 req/s; rajada 24 inalterada) |
| Pico por host | ≤ 2 GETs no mesmo tick, ≤ 2 em voo | dentro do limite por host (2) e global (8) |
| Amostras de tráfego | 16 × 60 + demais | **+640 amostras/h** em relação ao 180 s (16×(60−20)) |
| Crescimento do banco | +640 × ~0,6 KB (derivado de +34,96 MB/h na janela de 18 hosts com ~60 mil amostras/h) | **≈ +0,37 MB/h ≈ +9 MB/dia** (+~1,5 % sobre 25–35 MB/h) |
| Disco (12,89 GB livres) | cresce hoje 0,6–0,8 GB/dia | o piloto não muda a autonomia (~16–20 dias); **revisão de retenção é pré-requisito para expandir além do piloto**, sem apagar nada sem aprovação |
| WAL / agregados | linhas adicionais no mesmo particionamento diário | impacto desprezível; agregador horário já processa `InterfaceMetricSample` |

- Escala máxima da instalação (`SNMP_POLL_SELECTIVE_MAX_INTERFACES=128` a 60 s, 4/GET): ~32 GETs/min ≈ 0,53 req/s; +5.120 amostras/h ≈ +3 MB/h ≈ +72 MB/dia — só faz sentido após a revisão de retenção.
- Interfaces virtuais que contenham membros do piloto passam a 60 s **somente** quando todos os membros estiverem a 60 s; caso contrário permanecem em 180 s (comportamento atual).

---

## 9. Critérios de homologação específicos da coleta de 60 s (para a futura janela real)

> **Critérios aprovados para a publicação de 2026-12-21 (prevalecem sobre a meta inicial mais estrita deste §9):** média por interface próxima de 60 s, **p95 seletivo ≤ 90 s**, **intervalo máximo ≤ 120 s** nas interfaces saudáveis, POLL normal p95 ≤ 230 s por equipamento, nenhuma duplicidade, nenhum zero artificial e nenhuma violação do governador. A meta inicial abaixo (p95 ≤ 72 s / máx ≤ 90 s por grupo) foi a referência de projeto do agendador. Resultados em [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §7.

Não usar apenas a média. Janela mínima de 60 min após estabilização, com o mesmo rigor da expansão (p95 por equipamento, não agregado):

1. **Cadência por grupo:** intervalo real entre execuções do mesmo grupo (medido pelas linhas `snmp_selective_task`) com média ≈ 60 s, **p95 ≤ 72 s e máximo ≤ 90 s por (host, cadência)**; nenhum grupo com lacuna > 120 s.
2. **Amostras:** cada interface do piloto com ≥ 50 amostras válidas em 60 min; `observedCadenceSeconds` (mediana pela API) entre 58 e 66 s; 0 amostras de tráfego duplicadas no mesmo timestamp/interface; 0 sobreposição entre POLL normal e seletivo no mesmo host (timestamps e `snmp_pilot_task` × `snmp_selective_task`).
3. **Ownership:** nenhum `InterfaceMetricSample` das interfaces do piloto gerado pelo POLL normal (contagem de amostras por intervalo consistente com 60 s); nenhum `DeviceMetricSample`/`lastPollingAt` alterado pela coleta seletiva.
4. **Governador:** req/s efetivos ≤ 12 (e ≤ 10,8 para POLL); rajada máxima ≤ 24 tokens; em voo global ≤ 8 e por host ≤ 2; FAST nunca zerado; 0 erros de arquivo/parse; sem starvation entre categorias.
5. **Falhas:** 0 erros/timeouts por SNMP nas interfaces do piloto; teste controlado de host inacessível → backoff, sem afetar os demais grupos, sem rajada ao voltar; lease/fencing: 0 gravações após perda de lease.
6. **Dados:** 100 % Counter64/HC; 0 valores > 1 Tbps; 0 valores acima da capacidade por evidência; `baselines` ≤ 1 por interface (primeira amostra); histórico de 24 h comparação coerente; `quarantinedAt` inalterado.
7. **Dashboards:** `CLIENTES` e `UPLINKS BGP` abrindo, painéis das interfaces do piloto com resolução de 60 s na janela curta (RAW) quando aplicável, linhas contínuas, comparação 24 h e legendas preservadas; nenhum zero artificial.
8. **Interfaces virtuais:** 31/31 READY; virtuais com todos os membros a 60 s convergindo para 60 s (ou justificativa registrada); virtuais com membros mistos permanecem em 180 s; revisões/histórico preservados.
9. **Recursos:** CPU/load, RAM, disco, WAL e PostgreSQL sem regressão face à linha de base de 18 hosts (load1 p95, RSS, disco, WAL máx.); `DB/h` consistente com a estimativa (+~0,4 MB/h).
10. **Compatibilidade:** `/health` e `/ready` 200; Web/MCP/MCP-VSI; BGP, MPLS, PPPoE, óptica, OLT X15 (76/64) preservados; automações e política de mitigação inalteradas; isolamento por operadora (consulta com `operator` divergente → 409).
11. **Bloqueio administrativo:** nenhuma rota/tela da coleta seletiva executa SNMP/SSH; testes provam que somente ADMIN escreve; ferramentas administrativas (desconexão etc.) continuam fora do escopo e não foram tocadas.
12. **Rollback:** flag `SNMP_POLL_SELECTIVE_ENABLED=false` + restart do serviço da API → coleta volta integralmente ao regime de 18 hosts/180 s; alternativamente `PUT /settings {cadenceSeconds:null}` + `POST /assignments` com `cadenceSeconds:null` para limpar overrides (sem apagar histórico). Migration aditiva pode permanecer (não afeta a release anterior).

---

## 10. Testes executados (locais, sem produção)

- **Suíte API completa:** `355 arquivos passaram, 21 skipped (376)`; `5.460 testes passaram, 132 skipped` (skips = PostgreSQL/labs sem `DATABASE_URL`, mesmos do baseline; nenhuma falha). O baseline anterior era 350/355 e 5.406 — os novos arquivos são os desta entrega.
- **Suíte Web completa:** 163 arquivos, 1.932 testes (3 ajustes no teste do TopBar para a nova aba; 0 falhas).
- **`@gmj/shared`:** 31 arquivos, 362 testes.
- **Typecheck:** `@gmj/shared`, `@gmj/api`, `@gmj/web` sem erros; `npm run build -w @gmj/api` concluído (bundle `server.cjs` 3,6 MB + workers) e `npm run build -w @gmj/web` concluído (`Compiled successfully`, TypeScript OK, 6 páginas estáticas).
- **Novos testes desta entrega:**
  - `packages/shared/src/snmp-collection.test.ts` (9): perfis, personalizados, herança, override igual ao normal, cadência inválida, famílias, estimativa de carga e orçamento.
  - `snmp-collection-service.test.ts` (10): configuração global, permissões ADMIN/VIEWER, lote idempotente, retorno ao padrão, precedência de herança, resumo por equipamento, filtros/paginação, cadência observada/última amostra, validações (404/400/403), tetos/orçamento (409), auditoria.
  - `snmp-selective-poller.test.ts` (13): registro (recarga/preservação em falha), grade determinística 60 s com fase distribuída, grupos 60+120 s sem sobreposição, `hostLock` com o POLL normal, concorrência pelo pool global, métricas, allowlist, slots perdidos sem rajada, backoff, lease negado/liberado, timeout com cancelamento/fencing, reconciliação de plano (membro incluído/removido/host novo) e estabilidade da grade.
  - `snmp-service.selective.test.ts` (12): agrupamento 4+1 (24+6 OIDs), sem WALK, cálculo de taxa/Counter64/HC, primeira amostra, delta acima da capacidade vira baseline, fallback legado, alvo sem os dois sentidos / sentinela `2^64-1` (sem zero falso), FCS condicional, fence de lease, interface inexistente, e ownership no `pollHost` (sem seletiva / com 1 de 2 / com 2 de 2).
  - `snmp-collection-routes.test.ts` (5): 401, 409 de operadora, 503 (DEMO/migration), leitura VIEWER × escrita ADMIN, herança após global/equipamento, 400/404, `no-store`, sem vazamento de credenciais.
  - `snmp-host-limiter.test.ts` (4) + caso novo em `snmp-parallel-poller.test.ts` (trava por host).
  - `interface-capacity.test.ts` (+5) e `traffic-rate.test.ts` (+3) para a regra Vlanif (escrita e leitura).
  - `virtual-interface-auto-cadence.test.ts` (+1): membros todos a 60 s → AUTO converge para 60 s preservando histórico.
  - Web: `snmp-collection-api.test.ts` (9): rotas, `PUT`/`POST` JSON, query string, erros/`extra`, rede/abort, formatação de cadência/idade/alerta.
- **Não executados nesta fase (local):** testes PostgreSQL/laboratório (21 arquivos skipped pelo guard existente). Publicação, migration, ativação do piloto e homologação real na IMPLANTAR foram executadas em 2026-12-21 — ver §14 e [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md).

---

## 11. Plano de publicação (executado em 2026-12-21 — ver §14 e [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md))

1. **Pré-requisitos:** aprovação explícita; leitura SSH/API à IMPLANTAR para confirmar `interfaceId`/`ifIndex`/`alias`/`operStatus`/`speedBps` dos candidatos (§8); conferir `SNMP_POLL_INTERVAL_SECONDS` efetivo (esperado 60) e o estado das variáveis do `pilot.env`.
2. **Backup verificado** (padrão da casa: dump + manifesto + TOC) e rollback individual preparado (release anterior + cópia do `pilot.env`).
3. **Migration aditiva** `20261220120000_snmp_selective_collection` (3 tabelas novas; sem tocar dados existentes) — aplicação controlada com janela e verificação de `_prisma_migrations`.
4. **Deploy da release da API com as flags desligadas** (`SNMP_POLL_SELECTIVE_ENABLED=false`): a feature fica inerte (poller não nasce; registry vazio), mas rotas e tela já respondem (503 se a migration falhar; 200 com `enabled=false`). Validar `/health`, `/ready`, Web/MCP, 18 hosts/180 s sem regressão.
5. **Ativação controlada:** `SNMP_POLL_SELECTIVE_ENABLED=true` (e `SNMP_POLL_SELECTIVE_CONCURRENCY=2`, demais defaults) em `pilot.env`, restart da API, conferir log `snmpSelectivePoller` e que nenhum host fora da allowlist é agendado.
6. **Configuração do piloto:** na tela **Coleta SNMP** (ou `POST /api/snmp/collection/assignments`), aplicar os perfis 60 s às interfaces confirmadas (lista §8), com nota; conferir o resumo de carga (esperado ~0,13 req/s, 16 interfaces) antes de salvar; salvar é validado pelo orçamento (409 se exceder).
7. **Homologação real de 60 min** com os critérios do §9 (mesmo analisador/evidências da otimização do agendamento, acrescido das checagens de ownership/duplicidade e virtuais). Parecer **GO/NO-GO** por grupo/host.
8. **Rollback:** `SNMP_POLL_SELECTIVE_ENABLED=false` + restart (imediato, preserva configuração e histórico) ou release anterior; opcionalmente limpar overrides via API; **não** reverter a migration com dados de configuração úteis (removê-la só se aprovado e com backup das 3 tabelas).
9. **Depois do piloto aprovado:** avaliar expansão gradual por ondas (mais interfaces 60 s, 120/300/600 s para reduzir custo de interfaces menos críticas), revisão de retenção (§8.1) e então nova homologação. **Não** fazer merge na `main` sem homologação integral.

---

## 12. Riscos e pendências conhecidas

- **SSH/API de produção indisponível durante a implementação (2026-12-20) — resolvido em 2026-12-21:** IDs/ifIndex confirmados em produção (15 interfaces em 6 hosts; `BHE-VTA-F1A-BGP-01 Eth-Trunk1.2193` ficou de fora por `UNKNOWN`/0 amostras; `SPO-EQUINIX-6730-MPLS-01 100GE0/0/1` está UP, 100 Gbps). Ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §6.
- **Disco:** ~9,3 GB livres ao final da publicação (crescimento de ~30 MB/h, regime pré-existente); o piloto é pequeno (+~9 MB/dia), mas a expansão para muitos alvos exige plano de retenção aprovado.
- **Fast Observer** não usa a evidência Vlanif (sem inventário no caminho) e `rxUtilization` continua baseada em `speedBps` — limitações documentadas; não afetam a coleta seletiva.
- **Vlanif — validada em produção em 2026-12-21:** `SPO-EQUINIX-6730-MPLS-01 Vlanif4005` deixou de gravar `-1` (222/222 em 20/12) e passou a gravar valores reais — Run 2: 20 amostras, rx 6,99–7,78 Gbps, tx máx. 1,19 Gbps (`64/HC`), 0 negativas/quarentena. `RNS-FLOR Vlanif3048` e `RNS-UAY Vlanif3048`: os períodos de tráfego alto (ex.: 12-19 21:00–23:59 UTC e 12-20 00:00–04:00 UTC, ~5 Gbps) que gravavam `-1` (104 e 90/89 amostras negativas) passam a ser aceitos pela nova evidência; na janela do Run 2 essas duas interfaces estavam em período de tráfego baixo (rx 6,08–6,59 kbps, tx máx. 6,60 kbps) e gravaram valores reais, 0 negativas/quarentena — a janela não contém amostra > 1 Gbps delas (o teto novo é comprovado em `Vlanif4005` e nos testes). A regra vale só para `Vlanif`/`Vlan`; físicas/`Eth-Trunk` mantêm a regra anterior.
- **Starvation/atraso da coleta seletiva sob saturação do poller normal — corrigido e homologado (commits `752ee308`, `e98d149f`, `41b1cdd1`):** prioridade por demanda (vagas + hosts), vaga reservada (auxiliares limitadas a 3 das 4 vagas quando a coleta seletiva está ativa) + `auxHoldHostIds` (antecedência de 30 s sem tarefas longas em hosts com grupo a vencer) e reancoragem da grade quando um ciclo atrasado faria o próximo slot cair abaixo do mínimo de 45 s entre amostras. Ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §2 e §7.
- **Registry no arranque:** até o primeiro `refresh()` (executado antes do primeiro tick do poller seletivo), `ownedInterfaceIds` é vazio; nesse instante o POLL normal pode gravar uma primeira amostra (baseline) de uma interface que acabou de se tornar seletiva — sem duplicidade de taxa (a primeira amostra é baseline) e sem efeito após o carregamento.
- **`SNMP_POLL_SELECTIVE_ENABLED=true` sem modo paralelo:** o coletor seletivo não é criado (a feature exige o poller paralelo, que é o modo homologado); a configuração continua editável e o estado `enabled` fica `false`.
- **Configuração de um host fora da allowlist:** o poller seletivo respeita a allowlist; interfaces configuradas em hosts fora dela não são coletadas até o host entrar na allowlist (comportamento intencional para o piloto).
- **Testes PostgreSQL/lab** permanecem skipped no host local (sem `DATABASE_URL`), como no baseline.

---

## 13. Arquivos principais

- `packages/shared/src/snmp-collection.ts` (+ teste) e `packages/shared/src/index.ts`
- `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261220120000_snmp_selective_collection/migration.sql`
- `apps/api/src/infrastructure/snmp/snmp-collection-repository.ts`, `prisma-snmp-collection-repository.ts`, `snmp-collection-service.ts` (+ teste)
- `apps/api/src/infrastructure/snmp/selective-collection-registry.ts`, `snmp-selective-poller.ts` (+ teste)
- `apps/api/src/infrastructure/snmp/snmp-service.ts` (+ `snmp-service.selective.test.ts`), `snmp-host-limiter.ts`, `snmp-parallel-poller.ts` (+ testes)
- `apps/api/src/infrastructure/snmp/interface-capacity.ts`, `traffic-rate.ts` (+ testes) e `apps/api/src/infrastructure/persistence/{host-repository,prisma-host-repository,demo-host-repository-adapter}.ts`
- `apps/api/src/snmp-collection-routes.ts` (+ teste), `apps/api/src/config.ts`, `apps/api/src/routes.ts`
- `apps/web/src/components/snmp-collection/snmp-collection-workspace.tsx` (+ `.module.css`), `apps/web/src/lib/snmp-collection-api.ts`, `apps/web/src/lib/snmp-collection-format.ts` (+ testes), `apps/web/src/components/top-bar.tsx`, `apps/web/src/components/network-workspace.tsx`, `apps/web/src/store/map-store.ts`
- `apps/api/src/infrastructure/virtual-interfaces/virtual-interface-auto-cadence.test.ts`
- Publicação/homologação (2026-12-21): `docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`; `snmp-parallel-poller.ts` (`higherPriorityDemand`, `auxiliaryConcurrency`), `snmp-host-limiter.ts` (`freeCount`), `snmp-selective-poller.ts` (`higherPriorityDemand`, `auxLeadMs`, reancoragem da grade), `routes.ts` (ordem de criação do poller seletivo + `auxiliaryConcurrency`), `snmp-service.ts` (`MIN_COUNTER_SAMPLE_SECONDS` exportado).

---

## 14. Publicação e homologação real (IMPLANTAR, 2026-12-21)

- **Release API final:** `/opt/netvision-auto-activate/releases/snmp-selective-41b1cdd1` (`SOURCE_SHA=41b1cdd1…`; commits `752ee308`, `e98d149f`, `41b1cdd1` sobre `545eda08`); **Web** `545eda08…`; **migration** `20261220120000_snmp_selective_collection` aplicada (57 migrations); flag `true` desde 13:08 UTC.
- **Piloto ativo:** 15 interfaces em 6 hosts a 60 s (6 grupos, 8 req/min, 0,133 req/s); `BHE-VTA-F1A-BGP-01 Eth-Trunk1.2193` excluída (`UNKNOWN`, 0 amostras).
- **Correções de agendamento achadas na homologação:** prioridade por demanda (`752ee308`), vaga reservada + `auxHoldHostIds` (`e98d149f`) e reancoragem da grade após atraso (`41b1cdd1`).
- **Run 2 oficial (14:57:43–15:57:43 UTC, release `snmp-selective-41b1cdd1`, 246 amostras de monitor):** 369 tarefas seletivas todas OK (0 skipped, 0 falhas, 554 GETs, 923 amostras); por interface, n=61–62, média 59,99–60,02 s, p95 60,25–66,17 s, máx. 61,14–68,08 s, 0 lacunas > 90 s/120 s, 0 duplicidades, 100 % 64/HC, 0 quarentena; POLL normal 974 tarefas 0 não-OK, p95 por host ≤ 196,5 s (máx. 214,4 s); governador 14.715 amostras 0 erros (global máx. 23 < 24; FAST mín. 3,621); Fast Observer 246/246 saudável; 31/31 virtuais READY ao final (a virtual `SAM24H-SAM01-TOTAL` ficou 2 buckets sem READY por reset de contadores de 10 subinterfaces do `VTA-MX204-BGP-01` às 15:22–15:28 UTC — lacuna real preservada, baseline `-1`); disco 9.246→9.201 MB; banco +37 MB/61 min; SSH do CCR `CONNECTED` 246/246 e `Testar SSH` `CONNECTED` ao final; gráfico RAW 60 s com 59 pontos/0 lacunas/100 % de cobertura.
- **Resultado:** parecer **GO** para o piloto; resultados detalhados (Run 1 e Run 2), governador, recursos, virtuais, gráficos, Vlanif, SSH MikroTik, rollback e pendências em [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md).
