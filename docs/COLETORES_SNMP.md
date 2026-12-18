# Coletores SNMP — arquitetura, operação e evolução

**Estado:** coletor sequencial é o caminho default (`SNMP_POLL_PARALLEL_ENABLED=false`). Na IMPLANTAR, o **coletor paralelo** está ativo para **8 equipamentos em allowlist** (4 do piloto + 4 do Lote 1), concorrência 4, tráfego 180 s, auxiliares 360 s, descoberta 3600 s e lease PostgreSQL com TTL 60 s/heartbeat 20 s. O **Lote 1 foi aplicado e homologado em 2026-12-18** (439/439 tarefas OK; cadência 185,0–200,9 s; ressalva da OLT em 200,9 s). O **Lote 2 foi aplicado às 13:59:24 UTC, falhou a partir de ~14:38 UTC por degradação de conectividade SNMP/rede (28 erros, 7 timeouts, virtuais `DEGRADED`) e foi revertido às 15:04:26 UTC**; **Lotes 3–4 não foram aplicados** e a expansão está pausada. Evidências e procedimento em [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md). A arquitetura do coletor paralelo permanece integrada ao código oficial, sem dependência de scripts/laboratório (configuração de allowlist/concorrência/cadência é por instalação, via env). A proposta de coleta seletiva de 60 s está em [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md), **não implementada**.

Detalhes de estudo, flags e resultados: [`SNMP_POLLING_CADENCE_STUDY.md`](./SNMP_POLLING_CADENCE_STUDY.md), [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md), [`SNMP_COUNTERS.md`](./SNMP_COUNTERS.md), [`SNMP_PROFILES_AND_ENRICHMENT.md`](./SNMP_PROFILES_AND_ENRICHMENT.md). Retenção/partições: [`SNMP_RETENCAO_HISTORY_TRENDS.md`](./SNMP_RETENCAO_HISTORY_TRENDS.md) e [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md).

## 1. Arquitetura anterior (sequencial)

- `SnmpPoller` executa um laço por `SNMP_POLL_INTERVAL_SECONDS` (60 s no exemplo) com guarda `running`, percorrendo todos os hosts SNMP em série (`await service.pollHost` por host).
- Em cada host, `SnmpService.pollHost` faz, na mesma volta: status (2 walks IF-MIB), snapshots, sistema, métricas de perfil, counters, persistência em lote, alarmes/ocorrências, descoberta de UNKNOWN e `refreshOpticalPower`, `refreshMpls`, `refreshPpp`, `refreshBgp`.
- A descoberta de interfaces ocorre a cada `INTERFACE_REFRESH_MILLISECONDS=3600000` (1 h) dentro do mesmo ciclo.
- **Consequência medida (IMPLANTAR, 2026-12-17):** 19 hosts SNMP, 3.039 interfaces; cadência efetiva observada de ~378–385 s, chegando a ~407–413 s médios (p95 ~540 s) por causa de hosts lentos e etapas não críticas no mesmo laço. O intervalo nominal de 60 s não determinava a cadência real.
- **Proteções existentes**: `activePolls` deduplica polling concorrente do mesmo host no processo; `evaluateTrafficRate` usa intervalo real, detecta reset/descontinuidade, aplica teto de capacidade, rejeita intervalo obsoleto (>15 min) e intervalo mínimo de 45 s; Counter64 tem precedência sobre 32 bits.

## 2. Arquitetura nova (paralela, atrás de feature flag)

Componentes principais:

- **`ParallelSnmpPoller`** (`apps/api/src/infrastructure/snmp/snmp-parallel-poller.ts`): pool de workers configurável (`SNMP_POLL_HOST_CONCURRENCY`, 1–8), agendamento independente por host e por tarefa (`POLL`, `DISCOVERY`, `OPTICAL`, `MPLS`, `PPP`, `BGP`), prioridade (`POLL` > `DISCOVERY`/auxiliares; `SNMP_POLL_PRIORITY_HOST_IDS`), jitter (`SNMP_POLL_JITTER_RATIO=0.15`), timeout por execução (`SNMP_POLL_HOST_TIMEOUT_MS=90000`), backoff exponencial limitado (`SNMP_POLL_HOST_MAX_FAILURES=3`, `SNMP_POLL_HOST_MAX_BACKOFF_MS=900000`), isolamento de host lento (slot liberado no timeout; host só reexecuta após término da tarefa bruta/cancelada) e snapshot operacional por host/tarefa (`nextDueAt`, `failures`, `lastOutcome`, `lastDurationMs`, `lastDelayMs`, `lastRunAt`, `activeTask`, `busy`).
- **Híbrido com o sequencial**: quando `SNMP_POLL_HOST_ALLOWLIST` está definida, `ParallelSnmpPoller` processa apenas a allowlist e `SnmpPoller` sequencial continua rodando para os demais hosts com `hostExcludeIds` da allowlist. Não há coleta duplicada entre os dois caminhos.
- **`SnmpService`**: preserva IF-MIB, perfis por fabricante/modelo, enriquecimento SSH/óptica e regras de contadores; recebe `skipInterfaceDiscovery`/`skipAuxiliary` para permitir que o paralelo execute essas etapas como tarefas próprias. `pollAuxiliaryTask` executa óptica/MPLS/PPP/BGP isoladamente; alarmes de status/métricas/ocorrências permanecem na tarefa de tráfego após a persistência; alarmes ópticos ficam na tarefa óptica.
- **Continuidade RX/TX**: `evaluateTrafficRate` continua sendo a única regra de cálculo; `MIN_COUNTER_SAMPLE_SECONDS=45` não interfere na cadência de 180 s; baselines (reset/descontinuidade) são registrados e nunca viram picos artificiais. Zero real continua persistido como zero; ausência de coleta não gera zero.
- **Counter64 fora de int8**: `MAX_PERSISTABLE_COUNTER=9223372036854775807n` descarta sentinelas/valores acima do BIGINT assinado (ex.: `2^64-1` em GPON indisponível) sem truncar e sem gerar tráfego falso; status/descoberta continuam.
- **Persistência em lote**: `saveSnmpPoll` usa `createMany`; amostras de interfaces, óptica e métricas de dispositivo seguem os modelos existentes (`InterfaceMetricSample`, `InterfaceOpticalSample`, `DeviceMetricSample` etc.).

### 2.1 Lease PostgreSQL, fencing e cancelamento

Tabela `SnmpHostLease` (`hostId` PK, `ownerId`, `acquiredAt`, `expiresAt`, `updatedAt`, índice `expiresAt`), migration `20261217193000_snmp_host_lease`. A chave de host garante no máximo uma coleta em andamento entre processos.

- **Aquisição**: `acquireSnmpHostLease` tenta `updateMany` condicional (mesmo dono ou expirado) e, se necessário, `create`; conflito de unicidade (P2002) = ocupado. `ownerId` é único por tarefa (`${ownerId}:${taskKind}:${seq}`), impedindo que um poll antigo libere lease de tarefa nova do mesmo processo.
- **Renovação/heartbeat**: TTL padrão **60 s**, heartbeat a cada **20 s** (`min(30 s, TTL/3)`); `renewSnmpHostLease` só renova lease vigente do próprio dono (where hostId + ownerId + expiresAt > now); tabela ausente/erro (`P2021`) é fail-closed (não coleta).
- **Fencing antes de persistir**: `SnmpLeaseGuard.assertHeld()` é consultado em `SnmpService` antes de status, `saveSnmpPoll`, alarmes, ocorrências, descoberta, óptica, thresholds e `updateSourceHealth`, e também nos serviços MPLS/PPP/BGP. Se o lease expirou/mudou de dono, a persistência é bloqueada (`SnmpLeaseLostError`).
- **Timeout/cancelamento**: no timeout, o fence é invalidado, as sessões SNMP ativas do host são canceladas (`SnmpClientImpl.cancelHost`) e o lease é liberado; worker não persiste depois.
- **Shutdown gracioso**: `ParallelSnmpPoller.stop()` assíncrono invalida fences, cancela sessões e libera todos os leases do processo antes de encerrar; `routes.ts` faz `await poller.stop()`. Após queda abrupta, o TTL de 60 s + retry de 5 s limitam a recuperação.
- **Observabilidade**: `onHostRun` emite log `snmp_pilot_task` com `hostId`, `hostname`, `task`, `startedAt`, `durationMs`, `delayMs`, `outcome` (`OK/ERROR/TIMEOUT/SKIPPED`) e `failures`; timeout/ciclo lento/falha de lease geram log de aviso.

### 2.2 Separação de tarefas e cadências

| Tarefa | Conteúdo | Cadência no piloto |
| --- | --- | --- |
| `POLL` | status + counters + amostras de tráfego + persistência + alarmes dependentes | `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS=180` |
| `OPTICAL` | óptica/DDM (SNMP/SSH fallback), respeitando `OPTICAL_POLL_INTERVAL_SECONDS=300` | 360 s |
| `MPLS` | coleta MPLS/VSI/AC/PW | 360 s |
| `PPP` | contagem PPPoE/PPP online (Huawei/MikroTik/Juniper) | 360 s |
| `BGP` | peers BGP; somente hosts com `bgpMonitoringEnabled` | 360 s |
| `DISCOVERY` | descoberta IF-MIB independente; não antecipa `POLL` (correção `b84f98ab`) | 3600 s, concorrência própria 1 |

A frequência das métricas auxiliares **não** aumenta indiscriminadamente: elas saem de inline no ciclo sequencial para jobs próprios com cadência de 360 s. Óptica continua limitada por `OPTICAL_POLL_INTERVAL_SECONDS`.

## 3. Perfis, fabricantes e protocolos

- **Protocolos**: SNMP v2c e v3 conforme cadastro/credencial (`SnmpCredential` criptografada); SSH apenas para enriquecimento de identidade/descrição e fallback óptico quando habilitado; nunca para polling periódico de tráfego.
- **Perfis**: catálogo em `apps/api/src/infrastructure/snmp/profiles`, escolhido por `model`, `sysDescr`, `sysObjectID` e `vendor` (`modelo/família → fabricante → generic`). Perfis cobrem **Huawei** (NE8000, S6730, S6750, genéricos), **Juniper** (MX etc.) e **MikroTik**; demais equipamentos usam IF-MIB genérico e perfis existentes. Não inventar OIDs; novos perfis exigem MIB oficial, candidatos, escala, faixa plausível e testes.
- **Coleta PPPoE/PPP online** (`apps/api/src/infrastructure/ppp/`): `ppp-polling-service.ts` lê contadores por fabricante e persiste a fonte (`SNMP_HUAWEI`, `SNMP_MIKROTIK`, `SNMP_JUNIPER`); `juniper-ppp-subscriber-collector.ts` usa `JUNIPER-SUBSCRIBER-MIB` (cliente PPPoE e estado ativo) para sessões/contagem. O coletor Juniper que existia apenas na release ativa foi reconciliado no branch consolidado. A coleta de **sessões individuais** não está publicada/comprovada em produção; `search_pppoe_sessions` permanece desabilitado por padrão (`NETVISION_MCP_PPPOE_SESSIONS!=1`).
- **MPLS/VSI**: coleta SNMP + fallback SSH opcional (com auditoria e lease próprios); não confundir com MCP-VSI (diagnóstico dedicado).
- **BGP**: coleta apenas em hosts com monitoramento habilitado; perfis Juniper/Huawei; dados usados por UPLINKS BGP e alarmes.

## 4. Configuração e feature flags

Valores padrão no `.env.example` (o default do código permanece seguro):

| Variável | Default | Observação |
| --- | --- | --- |
| `SNMP_POLLING_ENABLED` | `false` | habilita o serviço de polling SNMP |
| `SNMP_POLL_INTERVAL_SECONDS` | `60` | tick mínimo do agendador |
| `SNMP_POLL_PARALLEL_ENABLED` | `false` | liga `ParallelSnmpPoller` |
| `SNMP_POLL_HOST_CONCURRENCY` | `4` | 1–8 hosts simultâneos |
| `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` | `180` | cadência alvo de tráfego |
| `SNMP_POLL_AUX_INTERVAL_SECONDS` | `360` | cadência de auxiliares |
| `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS` | `3600` | descoberta independente |
| `SNMP_POLL_HOST_TIMEOUT_MS` | `90000` | timeout por tarefa/host |
| `SNMP_POLL_HOST_MAX_BACKOFF_MS` | `900000` | teto de backoff |
| `SNMP_POLL_HOST_MAX_FAILURES` | `3` | falhas antes de backoff máximo |
| `SNMP_POLL_JITTER_RATIO` | `0.15` | jitter de agendamento |
| `SNMP_POLL_PRIORITY_HOST_IDS` | vazio | priorização de hosts críticos |
| `SNMP_POLL_SEPARATE_DISCOVERY` | `true` | descoberta fora do poll |
| `SNMP_POLL_DISCOVERY_CONCURRENCY` | `1` | concorrência da descoberta |
| `SNMP_POLL_SEPARATE_AUXILIARY` | `true` | auxiliares em tarefas próprias |
| `SNMP_POLL_LEASE_ENABLED` | `true` | lease PostgreSQL |
| `SNMP_POLL_LEASE_TTL_SECONDS` | `60` | validade do lease |
| `SNMP_POLL_LEASE_RETRY_SECONDS` | `5` | retry de aquisição |
| `SNMP_POLL_HOST_ALLOWLIST` | vazio (= todos) | hostIds separados por vírgula; vazio em código, **8 hostIds na IMPLANTAR** (4 piloto + Lote 1) |
| `OPTICAL_POLL_INTERVAL_SECONDS` | `300` | mínimo 60 |

## 5. Evolução medida e estado do piloto

- **Antes (24 h anteriores ao piloto)**: 4 hosts do piloto com médias ~407–413 s (p50 ~400–403 s, p95 ~538–542 s); demais hosts ~378–413 s.
- **Janela de 60 min (concorrência 2, release `b84f98ab`)**: 224/224 tarefas OK; cadência 181–183 s (p50 173–184 s, p95 203–207 s, mín–máx 155–209 s); POLL duração p50 1,98 s/p95 4,28 s/máx 7,01 s; delay p50 0,72 s/p95 4,96 s/máx 13,63 s; 0 sobreposições; 0 erros/timeouts; 0 baselines; RX/TX sem regressão (±4,3% vs mesma hora do dia anterior); banco +14,0 MB/58,8 min (~13,8 MB/h); WAL pico 480 MB; API RSS p95 1.060 MB; CPU API p95 44,8%; 0 erros level ≥ 50; 31 virtuais ativas; OLT 76/64; BGP 0 eventos; sem alarmes novos no piloto.
- **Concorrência 4 (release `5cae1eff`)**: restart gracioso às `22:29:16 UTC` com **0 SKIPPED**; primeiro ciclo 4/4 POLL OK.
- **Avaliação consolidada (13 h 58 min, 2026-12-17 22:29:16 → 2026-12-18 12:27 UTC)**: **3.085/3.086 tarefas OK (99,97%)**, sendo 1.090/1.091 POLL OK (99,91%), 0 timeouts, 0 skips; 1 erro de POLL no MX204 coincidente com warning transitório do PostgreSQL, sem perda de dados; cadência 183–187 s médios (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤4), sem perda; API RSS p95 1.092 MB, CPU p95 40,8%, memória disponível mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h; 0 resets/negativos de contador, 31 virtuais ativas, 0 alarmes novos nos hosts do piloto; 14 hosts sequenciais ativos (~375 s médios, 0 gaps > 600 s); `BHE-VTA-6730-MPLS-02` segue `FAILED` (preexistente). Desvio pontual de load1 (máx 3,48 em 2 amostras, p95 2,15) registrado como ressalva não bloqueante. **Allowlist não ampliada.**
- **Lote 1 (12:57:46–13:58:10 UTC, 2026-12-18; allowlist 8 hosts):** `pilot.env.batch1` aplicado sem migration/código. **439/439 tarefas OK**, 0 erros/timeouts/skips, concorrência máx. 4, 0 sobreposição/duplicidade, lease máx. 4. Cadência POLL: F1A 192,11 s, NE40 188,22 s, S6750 189,48 s, **OLT 200,88 s** (p95 223,76 s; duração média do POLL 18,79 s — ressalva de +0,88 s sobre o teto interno de 200 s), NE8 184,97 s, RNS-UAY 188,98 s, SPO-6750 187,89 s, MX204 192,92 s; p95 206,5–223,8 s; 0 gaps >240 s. Recursos: RSS p95 1.042 MB, load1 p95 1,16/máx. 1,57, memória mín. 4.791 MB, banco +22,6 MB/h, 0 erros level ≥ 50. Auxiliares todos OK; OLT 76/64 preservados; 31 virtuais READY (validador 262/262 amostras); 0 alarmes novos; manutenção das 13:17:24–13:17:41 UTC sem impacto. **PASS/GO com ressalva da OLT.**
- **Lote 2 (13:59:24–14:59:45 UTC, 2026-12-18; allowlist 12 hosts):** `pilot.env.batch2` aplicado; após ~40 min estável, degradação generalizada de SNMP/rede a partir de ~14:38:55 UTC. Janela: **561 tarefas — 526 OK, 28 ERROR, 7 TIMEOUT**; delays até 203 s; cadência POLL 197,85–224,04 s (3 hosts com gaps >300 s); 31 virtuais `DEGRADED`; Fast Observer com `SNMP_ERROR`; hosts sequenciais também afetados. Recursos do servidor normais (RSS p95 969 MB, load1 p95 1,20/máx. 1,45, PostgreSQL sem erros/locks, WAL 112 MB, banco +20,0 MB/h) e sondas de rede com perda/latência intermitente aos equipamentos (inclusive TCP). **NO-GO; rollback executado às 15:04:26 UTC para `pilot.env.batch1` (8 hosts)**; API teve 7 tentativas com timeout de `onReady` antes de subir (`NRestarts=8`), MCP-VSI precisou de `reset-failed`/start; recuperação parcial às 15:21 UTC e no snapshot final de 15:26:42 UTC (14 SNMP `CONNECTED`/5 `FAILED`, POLLs ainda 10–90 s, 31 virtuais `DEGRADED`, Fast Observer 503). **Lotes 3–4 não aplicados.**
- **Demais hosts (fora da allowlist de 8):** permanecem no sequencial (10 ativos + `BHE-VTA-6730-MPLS-02` `FAILED` preexistente); durante o incidente de rede também apresentaram falhas intermitentes, reforçando a origem externa ao paralelo.
- **Limitações/achados**:
  - `BHE-VTA-6730-MPLS-02` sem coleta por falha preexistente de conectividade com `10.100.101.1` (ping 100% de perda; `DeviceSourceHealth=FAILED`; 0 interfaces/0 amostras; mensagem `SNMP error connecting`). Não é regressão do piloto e está fora do plano de lotes até restabelecer a conectividade.
  - CPU dos equipamentos: apenas `BHE-VTA-F1A-BGP-01` expõe `cpuPercent` no profile atual (10% antes/depois); os demais modelos não retornam CPU.
  - Comparação Zabbix/Grafana do piloto pendente de token válido (Zabbix `Not authorized`; sem Grafana configurado).
  - MPLS: apenas `SPO-EQUINIX-6750-MPLS-01` é suportado no piloto (19 VSI/18 AC); F1A, NE40 e MX204 não têm MPLS suportado (condição preexistente, sem erro de coleta).
- **Expansão progressiva**: Lote 1 homologado; Lote 2 revertido; **expansão pausada** e NO-GO para ampliar enquanto o incidente de rede/SNMP não for diagnosticado/resolvido e houver nova autorização. `BHE-VTA-6730-MPLS-02` permanece fora até corrigir conectividade. Procedimento e evidências em [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md); proposta de 60 s em [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md) (não implementar ainda).

## 6. Testes e rollback

- **Testes direcionados**: `snmp-parallel-poller.test.ts` 13/13 (concorrência sem sobreposição, lease negado/reagendado, timeout com cancelamento/fence/liberação, heartbeat, lease perdido bloqueando persistência, descoberta não antecipa poll, separação discovery/auxiliares, prioridade, allowlist, snapshot, defaults, `stop()` liberando lease); `snmp-poller.test.ts` 8/8 (sequencial/default); `snmp-service.test.ts` 56/56; `prisma-host-repository.test.ts` 18/18 (lease/fence/heartbeat/fail-closed); suíte API consolidada 5.336 testes (0 falhas; 132 skipped por ambiente).
- **Rollback imediato**: `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/patch-snmp-pilot.sh rollback` — remove o drop-in do piloto e volta à release `virtual-ifindex-bigint-r2-178bc5f2`, mantendo schema BIGINT e `SnmpHostLease` (sem `DROP`); `disable` troca apenas `SNMP_POLL_PARALLEL_ENABLED=false`; `set-concurrency N` ajusta concorrência. Após qualquer restart/rollback da API, reiniciar/validar Fast Observer, MCP, MCP-VSI e MCP read-only.
- **Rollback por lote da expansão**: `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/rollback-batch.sh rollback-batch N` restaura `pilot.env.batch(N-1)` (allowlist cumulativa), reinicia API e dependentes, faz `reset-failed` das units MCP-VSI e valida health/unidades; leases expiram em ≤60 s ou são liberados no shutdown; sem DDL/histórico. Foi usado com sucesso para reverter o Lote 2 em 18/12; a API pode levar alguns ciclos de restart por timeout de `onReady` em condição de rede degradada — verificar `NRestarts` e aguardar estabilizar antes de `reset-failed`+start dos MCPs.
- **Portabilidade/arquitetura**: o `ParallelSnmpPoller`, lease/fencing e flags estão no código oficial (`apps/api/src/infrastructure/snmp/` e `config.ts`), com default `SNMP_POLL_PARALLEL_ENABLED=false`; a allowlist/concorrência/cadência são configuração de instalação (env), sem dependência de diretórios de laboratório ou scripts externos. A expansão da IMPLANTAR usou apenas snapshots de env/rollback operacionais.
- **Backup pré-piloto**: `/var/backups/netvision/20261217T211358Z-pre-snmp-pilot.dump` (~1,5 GB, `.sha256`/`.manifest`), drop-ins `20261217T211358Z-snmp-pilot-dropins.tar.gz`.
- **Evidências**: `/var/backups/netvision/20261217-snmp-pilot-evidence.tar.gz`, `/var/log/netvision-snmp-pilot-24h/{server.csv,tasks.jsonl,api-errors.log}` e arquivos em `C:\projetos\_virtual-publish\snmp-pilot-*` (ver [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md)).
