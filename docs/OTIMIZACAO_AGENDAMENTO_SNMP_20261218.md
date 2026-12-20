# Otimização do agendamento SNMP — jitter determinístico por slot e métricas separadas (IMPLANTAR, 2026-12-18)

**Escopo:** exclusivamente a operadora **IMPLANTAR**. Nenhum equipamento de rede, outra operadora, AION/HERMES, política de automação, Fast Observer, MCP/Web, limite do governador ou coleta seletiva de 60 s foi alterado. Sem migration/DDL e sem merge na `main`.

## 1. Contexto e causa raiz

A nova tentativa do Lote 2 (12 hosts, `2026-12-18 22:03:08–23:05:23 UTC`) foi tecnicamente estável — **642/642 tarefas OK**, 0 sobreposição/duplicata, 60.639 amostras 100 % Counter64/HC, governador ocioso, Fast Observer saudável, 31 virtuais validadas — mas foi **NO-GO estrito** porque 2 dos 12 hosts excederam o critério objetivo **p95 de cadência ≤ 230 s por equipamento** (`BHE-VTA-6730-MPLS-03` 239,07 s / máx. 247,15 s; `BHE-VTA-NE40-BRAS-01` 230,68 s / máx. 246,38 s), com rollback individual às `23:11:07 UTC` para `batch1` (8 hosts).

Causas confirmadas no código (`snmp-parallel-poller.ts`, commit `55d8cb3b`):

1. **Jitter aleatório a cada ciclo:** `nextDueAt = nextSlot + jitterOffset(intervalMs, jitterRatio)` usava `Math.random()` com `SNMP_POLL_JITTER_RATIO=0.15` (±27 s em 180 s). Cada coleta sorteava um novo deslocamento, somando variância ciclo a ciclo e produzindo cauda de p95 (até ~245 s) mesmo com o servidor e a rede estáveis.
2. **Ticker bloqueante:** `pollDue()` chamava `dispatchDue(now, true)`, aguardando a conclusão de todas as tarefas em voo antes do próximo tick; o relógio do dispatch ficava congelado no início, adicionando atraso de fila variável (até ~20 s em hosts com POLL longo, como a OLT X15 de ~19 s).
3. **Métricas insuficientes:** existiam apenas `delayMs` (início − vencimento) e `durationMs`; não era possível separar atraso de fila, espera pelo governador e duração efetiva da coleta, nem medir o intervalo real início-a-início.

## 2. Arquitetura anterior × nova

| Aspecto | Antes (`55d8cb3b`) | Depois (`0d5c5744`) |
| --- | --- | --- |
| Vencimento | `nextSlot + Math.random()` a cada ciclo | Grade absoluta determinística: `slot_k = phase(host, interval) + k × interval`; próximo slot é o menor `slot_k ≥ now + 1 ms` |
| Fase inicial | Aleatória | Determinística por host (FNV-1a de `hostId:POLL`); distribuída uniformemente, estável entre reinícios |
| Jitter | ±15 % aleatório por ciclo (`Math.random`) | Residual determinístico por slot: `hash(seed#slotIndex)` → ±1 % default (`SNMP_POLL_JITTER_RATIO=0.01`), reproduzível; teto efetivo de 5 % no poller |
| Deriva acumulada | Sim (cada ciclo recalculava a partir do slot + sorteio) | Nenhuma: o plano avança `slotIndex + 1` sobre a grade absoluta |
| Slots perdidos | — | Descarte seguro: se `finishedAt + guard ≥ nextSlot`, salta `floor((finishedAt + guard − nextSlot)/interval) + 1` slots (sem rajada de compensação) |
| Auxiliares (OPTICAL/MPLS/PPP/BGP) | Fase própria + jitter aleatório | Offsets fixos `(i + 0,5) × (auxInterval / nAux)` relativos à fase do POLL (com 360 s: +45/+135/+225/+315 s); nunca coincidem com o POLL |
| Discovery | Fase/jitter próprio | Separada: `pollPhase + trafficInterval/2`; depois grade `lastDiscoveryAt + discoveryInterval` (3600 s) |
| Ticker | `pollDue()` aguardava `dispatchDue(now, true)` (bloqueante) | `pollDue()` chama `dispatchDue(now, false)`; cada tarefa usa o relógio real (`now` no dispatch) |
| Métricas de tarefa | `delayMs`, `durationMs`, `outcome` | `plannedDueAt`, `dueAt`, `queueDelayMs`, `delayMs` (alias do atraso de fila), `governorWaitMs`, `collectionMs` (= `durationMs − governorWaitMs`), `observedIntervalMs` (início-a-início; `null` no 1º), `durationMs`, `outcome`, `failures` |
| Snapshot/log | Limite | `slotIndex`, `lastGovernorWaitMs`, `lastQueueDelayMs`, `lastObservedIntervalMs`, `lastStartedAt` |
| Default de configuração | `SNMP_POLL_JITTER_RATIO=0.15` | `0.01` (schema aceita 0–0.5 por compatibilidade; poller limita a 0.05) |

**Preservado integralmente:** 4 workers, governador global compartilhado (12 req/s, rajada 24, 8 em voo global, 2 por host, orçamento por categoria), tráfego 180 s, auxiliares 360 s, discovery 3600 s, lease PostgreSQL/fencing/TTL 60 s/retry 5 s, timeout 90 s por host, backoff, Fast Observer + espelho, proteções Counter32/Counter64, cadência AUTO das interfaces virtuais, isolamento por operadora e rollback por lote.

## 3. Código alterado (commit `0d5c5744`)

Branch `consolidation/graficos-implantar-20261217`, commit `0d5c57446e908208b254ec2ae3c75a1e70f1aba6` (`fix(snmp): agendamento deterministico por slot com jitter residual e metricas separadas`). Nenhuma migration/DDL.

- `apps/api/src/infrastructure/snmp/snmp-parallel-poller.ts`: `deterministicPhaseMs`, `nextDeterministicSlot`, `residualJitterMs` (FNV-1a por slot, sem `Math.random`), offsets de auxiliares/discovery, `slotIndex` no plano, `pollDue()` não bloqueante, `runWithSnmpWaitMetrics`, novos campos de métrica e snapshot. Constantes: `DEFAULT_RESIDUAL_JITTER_RATIO=0.01`, `MAX_RESIDUAL_JITTER_RATIO=0.05`.
- `apps/api/src/infrastructure/snmp/snmp-governor.ts`: `SnmpGovernorWaitMetrics`, `runWithSnmpWaitMetrics(metrics, work)`, `recordGovernorWait`; `acquire()` mede o tempo real de espera (corpo anterior em `acquireWithBudget`) e acumula no contexto `AsyncLocalStorage` sem vazar entre tarefas; `runWithSnmpCategory` preserva as métricas do contexto externo.
- `apps/api/src/infrastructure/snmp/snmp-poller.ts`: wrapper do coletor legado amplia `SnmpHostRunMetric` com os novos campos e `getScheduler()` encaminha o snapshot completo; `DEFAULT_JITTER_RATIO=0.01` com clamp de 0.05; `emitMetric` (código morto) preenchido com defaults.
- `apps/api/src/config.ts`: `SNMP_POLL_JITTER_RATIO` default `0.01` (schema 0–0.5).
- `apps/api/src/infrastructure/snmp/snmp-parallel-poller.test.ts` e `snmp-governor.test.ts`: novos testes de regressão.

## 4. Decisões técnicas

- **Fase por hash FNV-1a do host:** distribuição uniforme, determinística entre reinícios e sem dependência do relógio anterior; elimina sincronização entre hosts com mesma cadência e rajadas pós-restart.
- **Jitter residual de 1 % determinístico por slot:** evita coincidência exata de início entre hosts com a mesma fase, sem reintroduzir variância ciclo a ciclo; o valor é reproduzível (`hash(seed#slotIndex)`), o que também facilita testes e auditoria.
- **Limite de 5 % no poller:** mantém compatibilidade do schema (aceita até 0.5) sem permitir que uma configuração antiga reintroduza a cauda de ±15 %.
- **Separação das métricas:** `queueDelayMs = startedAt − dueAt`; `governorWaitMs` medido dentro do `acquire()` do governador via `AsyncLocalStorage`; `collectionMs = durationMs − governorWaitMs`; `observedIntervalMs` entre inícios consecutivos de POLL do mesmo host. `delayMs` foi mantido como alias de `queueDelayMs` para compatibilidade do avaliador e dos consumidores do log.
- **Sem compensação de atraso:** o intervalo nominal não é reduzido e ciclos perdidos são descartados; a cadência é avaliada pelo intervalo real início-a-início.
- **Configuração em produção:** `SNMP_POLL_JITTER_RATIO=0.01` aplicado em `/etc/netvision-snmp-pilot/pilot.env` e nos snapshots `pilot.env.batch0..4` (antes `0.15`).

## 5. Testes executados (local, antes da publicação)

- **Direcionados SNMP:** `src/infrastructure/snmp` — **32 arquivos, 359 testes passaram, 16 skipped** (guardas de PostgreSQL/laboratório). Inclui:
  - fase em grade absoluta e distribuição entre hosts; jitter residual determinístico por slot; nenhuma chamada a `Math.random` no cálculo de vencimento;
  - simulação virtual de 60 min para **4, 8, 12, 16 e 18 hosts** com durações de coleta 1–20 s e OLT com 20 s: 20 POLLs/host, médias 179,8–180,16 s, p95 máximo 183 s, máximo 183 s, concorrência máxima 1–2, 0 sobreposição, 0 erros;
  - host temporariamente inacessível com backoff e retomada sem rajada; reinício de processo sem rajada; descarte de slots perdidos;
  - métricas separadas com governador real (atraso de fila simulado): `queueDelayMs`, `governorWaitMs`, `collectionMs`, `observedIntervalMs`;
  - governador: acúmulo de espera no contexto sem vazar entre tarefas e FAST sem starvation sob rajada de POLL.
- **Suíte completa da API:** `350 arquivos / 5.406 testes passaram`, `21 arquivos / 132 testes skipped` (PostgreSQL/laboratório ausentes no host local), **0 falhas**. Numa execução anterior sob carga, o teste `vsi-mcp-web-e2e.test.ts` (cancelamento, timeout de 5 s) falhou de forma transitória; passou isolado (72/72) e na suíte limpa.
- **Typecheck API:** 0 erros. **Build API:** OK — `server.cjs` SHA-256 `f8c786ae792d2370c3e41e79b075d48614042af821cfa218f550506dc516ff48`; `server.cjs.map` SHA-256 `1d6c1b6f8cac9e9b546af8fb1a1f5fd4bcae37e6d7e5c8003e9dd489adab14e9`; `snmp-retention-main.cjs` inalterado (`08060885…`).
- Nenhum laboratório/ambiente novo foi criado; os skipped permanecem os mesmos de antes.

## 6. Publicação controlada na IMPLANTAR (2026-12-18 23:35 UTC)

- **Backup pré-deploy:** `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/` (`pilot.env.pre`, `batch-pre/pilot.env.batch0..4`, `dropins/`, `governor.env.pre`, `pre-hashes.txt`, `pre-state.txt`, `new-release-hashes.txt`, `jitter-after.txt`, `dropin-order-tail.txt`, `post-deploy.txt`).
- **Release:** `/opt/netvision-auto-activate/releases/snmp-scheduler-0d5c5744/` criada por `cp -al` de `snmp-metric-separation-55d8cb3b`, substituindo `apps/api/dist/server.cjs` e `.map`; `SOURCE_SHA=0d5c57446e908208b254ec2ae3c75a1e70f1aba6`. A release anterior permanece intacta (`server.cjs` `d8742dc8…`).
- **Configuração:** `SNMP_POLL_JITTER_RATIO=0.01` em `pilot.env` e `pilot.env.batch0..4` (modo `600`); novo drop-in `…-snmp-scheduler-api.conf` (último na ordem lexicográfica, apontando para a nova release) e `EnvironmentFile=/etc/netvision-snmp-pilot/governor.env` mantido.
- **Deploy validado:** `/ready` `ready` às `2026-12-18T23:35:53Z` (PID 1471766, `NRestarts=0`); allowlist 8 hosts, concorrência 4, tráfego 180 s, auxiliares 360 s, discovery 3600 s, lease ativo, governador 12/24/8/2; API/Web/MCP-VSI/Fast/nginx 200; PostgreSQL e todas as units ativas; 31 virtuais `READY` a 180 s; OLT 76/64.
- **Rollback individual:** `/opt/netvision-auto-activate/rollback/snmp-scheduler-0d5c5744/README-rollback.txt` (remover o drop-in novo, restaurar `pilot.env` e batches do backup, `daemon-reload`, restart da API, `reset-failed`/start dos dependentes). Sem migration/DDL; nenhum dado é apagado.
- **Evidência imediata dos novos campos:** primeiras tarefas pós-deploy registraram `plannedDueAt`, `dueAt` (residual dentro de ±1 % = ±1,8 s), `queueDelayMs`, `governorWaitMs`, `collectionMs` e `observedIntervalMs`; intervalos reais iniciais de 180,06–180,37 s.

## 7. Investigação das 3 divergências nas 274 amostras virtuais históricas

- **Método:** recomputação das amostras virtuais a partir de `InterfaceMetricSample` válidos (quarentena excluída, Counter64/HC) usando a **cadência histórica** vigente na época de cada amostra, e não a cadência atual de 180 s.
- **Resultado:** as três são diferenças legítimas de alinhamento temporal — amostras materializadas na grade antiga, antes da transição AUTO para 180 s. Recomputadas com a cadência correta e os mesmos filtros de validade, reproduzem exatamente os valores armazenados:
  - `DOS-LINKS-TOTAL` (bucket 15:56:20 → 16:02:40; intervalo 380 s): rx 46.552.592.761,52126 / tx 8.311.854.748,392371 — idêntico;
  - `ELETRONET` (15:57:36 → 16:04:05; 389 s): rx 34.112,13 / tx 34.664,39 — idêntico;
  - `INFINIT-CONFINADO` (15:57:15 → 16:03:36; 381 s): rx 140.811.882,37 / tx 876.996.629,58 — idêntico.
- **Conclusão:** a divergência era metodológica do validador histórico (cadência fixa de 180 s). **Nenhum valor foi alterado**; nenhuma nova quarentena/reagregação é necessária. Evidência: `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/virtual-divergences-investigation.txt`.

## 8. Investigação dos gaps > 15 s do Fast Observer

- **Produtor (fast polling da API → `MitigationTrafficObservation`):** janela `22:00–23:15 UTC` com 8.914 linhas; espaçamento entre `collectedAt` com mediana ~5.026 ms, p95 ~5,2–5,4 s, máximo 11,04 s e **0 gaps > 12 s** — cadência estável de ~5 s.
- **Consumidor (Fast Observer/espelho):** lê o espelho a cada 10 s; a distribuição de `intervalMs` (derivado de timestamps do espelho) observada durante o Lote 2 foi 4–6 s (~80), 9–11 s (~3.535) e 14–15 s (55; 53 > 15 s, máximo 15,259 s). O limiar fixo `FAST_GAP_METRIC_MS=15.000 ms` classifica como gap o **aliasing de fase** entre consumidor (10 s) e produtor (5 s): quando a leitura cruza um tick do produtor, o delta entre coletas consecutivas vira ~3 × 5 s ≈ 15,0–15,3 s.
- **Sem perda de coleta:** `failures=0`, `lateStarts=0`, `rejectedWrites=0`, `fallbacks` do espelho congelados (309), coleta p95 ~188 ms, observer `healthy=true`.
- **Conclusão:** artefato métrico de amostragem/aliasing, não lacuna real de coleta. **Nenhuma alteração de frequência do Fast Observer foi feita.** Recomendação futura (não implementada): tolerância de limiar proporcional ao período do consumidor ou métrica de gap baseada no recebimento local. Evidência: `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/fast-observer-gaps-investigation.txt`.

## 9. Portabilidade entre operadoras

- Nenhum host, IP, ID ou caminho da IMPLANTAR no código: o agendamento deriva fase de hash do `hostId` e das cadências configuradas por instalação (`SNMP_POLL_TRAFFIC_INTERVAL_SECONDS`, `SNMP_POLL_AUX_INTERVAL_SECONDS`, `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS`); os offsets auxiliares são calculados a partir da quantidade de tarefas auxiliares e da cadência configurada.
- `SNMP_POLL_JITTER_RATIO` default `0.01`, ajustável por `.env`/drop-in por operadora (máximo efetivo 5 %); allowlist e concorrência continuam locais de cada instalação, sem compartilhamento de inventário.
- Sem migration: a instalação existente só exige a nova release/binário e a variável de ambiente.

## 10. Pendências e riscos

- Coleta seletiva de 60 s continua **não implementada** (apenas proposta em [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md)).
- Causa raiz do incidente de rede/SNMP de 18/12 permanece **não confirmada** (diagnóstico sem perda/latência nos saltos; faltam evidências de CPU/CoPP dos equipamentos).
- `BHE-VTA-6730-MPLS-02` segue inacessível (preexistente) e fora dos lotes.
- Testes que exigem PostgreSQL/laboratório descartável permanecem skipped; a validação de integração é feita na produção existente (somente leitura) e em testes com fakes.
- Verificação visual autenticada dos dashboards continua não realizada por ausência de credencial de operador; integridade validada por banco/API/validador (`CLIENTES` v30/115, `UPLINKS BGP` v4/372).
- **Vlanif com `speedBps` subestimado (preexistente):** `RNS-FLOR-6730-MPLS-01 Vlanif3048`, `RNS-UAY-6720-MPLS-01 Vlanif3048` e `SPO-EQUINEX-6730-MPLS-01 Vlanif4005` reportam `speedBps=1 Gbps`, mas trafegam ~5 Gbps (interfaces lógicas cuja capacidade real é a soma dos membros). A guarda de capacidade P0/P1 grava a sentinela `-1` (baseline, sem histórico de tráfego) nessas interfaces. Não é regressão do agendamento; exige decisão futura sobre evidência de capacidade de interfaces lógicas, sem inventar velocidade nem afrouxar a guarda.
- **`DISCOVERY` esporádico com erro no `VTA-MX204-BGP-01`:** 2 ocorrências em ~28 h de janelas (0,02 % das tarefas), sem impacto em POLL/dados; observar.
- **Disco e banco:** disco livre 12,89 GB (83 % usado; `/var/backups/netvision` = 12 GB); banco +25–35 MB/h com 18 hosts (~0,6–0,8 GB/dia). Monitorar; retenção/limpeza exige aprovação e backup.

## 11. Homologação real e expansão 8 → 12 → 16 → 18 hosts (2026-12-18 23:35 UTC → 2026-12-20 02:41 UTC)

**Método:** por lote, após aplicar `pilot.env.batchN` e `systemctl restart netvision-api`, aguardar `/ready` `ready` + ~25 s de reconciliação, validar units/HTTP, aguardar ~2 min e monitorar 60 min: monitor próprio a cada 10 s (API `/health`+`/ready`, observer `/health`, Web/MCP-VSI/nginx, systemd units/PIDs/restarts, PostgreSQL conexões/locks/xact/leases/sourceHealth, load/RAM/disco, pings de hops e 21 hosts) e amostrador do arquivo do governador a cada 200 ms; logs `snmpPilot` combinados (`tasks.jsonl` legado + journal da API) avaliados pelo `eval_window.py` oficial (cópia com `--out`/`--tasks`), analisador próprio e `validate_virtuals.py`.

| Lote | Janela (UTC) | Tarefas | Erros | Conc. máx. | Média por host (s) | p95 por host (s) | Máx. (s) | OLT X15 p95 (s) | Governador (req/s / máx. tokens/s) | Virtuais | Veredito |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8 hosts (Lote 1) | 18/12 23:38:10–19/12 00:38:10 | 439 | 1 ERROR (DISCOVERY MX204) | 4 | 179,83–180,09 | **180,62–214,31** | 214,31 | 180,62 | 2,88 / 23,48 | 620/620 | **GO** |
| Lote 2 — 12 hosts | 19/12 00:42:12–01:42:12 | 642 | 0 | 4 | 179,43–180,12 | **180,61–193,10** | 193,10 | 182,26 | 2,70 / 20,72 | 620/620 | **GO** |
| Lote 3 — 16 hosts | 19/12 01:46:00–02:46:00 | 854 | 0 | 4 | 179,15–180,42 | **180,34–200,11** | 200,11 | 188,22 | 2,68 / 21,90 | 620/620 | **GO** |
| Lote 4 — 18 hosts | 20/12 01:41:38–02:41:38 | 948 | 0 | 4 | 179,34–180,91 | **184,41–210,43** | 210,43 | 185,37 | 2,67 / 22,61 | 620/620 | **GO** |
| 24 h (16 hosts) | 19/12 01:46:00–20/12 01:38:00 | 20.197 | 1 ERROR (DISCOVERY MX204) | 4 | 179,96–180,01 | **182,42–193,55** | 223,23 | 190,17 | — | 31/31 READY | Evidência adicional |

- **Critério rígido atendido:** p95 ≤230 s **por equipamento** em todas as janelas (pior host 210,43 s em `BHE-VTA-6730-MPLS-01`), sem uso de p95 agregado; 0 sobreposição/duplicata/lacuna >240 s; 0 intervalo <60 s; planejado exatamente 180000 ms (grade absoluta); jitter residual máximo observado 1,80 s; 0 restarts de API/observer/Web/MCP/MCP-VSI; `NRestarts=0`.
- **Atraso de fila e duração:** fila p95 3,4–19,9 s (máx. 34,8 s na janela de 8 hosts quando `SPO-EQUINIX-6750` coincidiu com descoberta; 30,6 s com 18 hosts); duração POLL p95 ≤19,1 s (OLT) e máx. 21,3 s; espera pelo governador p95 0,01–2,70 s.
- **OLT X15 — ressalva reconciliada:** p95 232,81 s (homologação P0/P1) → 180,62 s (8), 182,26 s (12), 188,22 s (16), **185,37 s** (18) e 190,17 s (24 h).
- **18 hosts — tabela comparativa (janela do Lote 4, 2026-12-20T01:41:38Z–02:41:38Z):**

| Host | n | OK | Média (s) | p50 (s) | p95 (s) | Máx. (s) | Fila p95 (s) | Gov. p95 (s) | Coleta p95 (s) | Residual máx. (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BHE-LIKEE-6730-MPLS-01` | 20 | 20 | 180,28 | 180,25 | 208,47 | 208,47 | 13,77 | 0,82 | 2,04 | 1,77 |
| `BHE-MQT-6730-MPLS-01` | 20 | 20 | 180,44 | 181,21 | 196,37 | 196,37 | 16,10 | 1,85 | 0,82 | 1,40 |
| `BHE-VTA-6730-MPLS-01` | 20 | 20 | 180,29 | 182,35 | 210,43 | 210,43 | 19,90 | 0,01 | 5,44 | 1,01 |
| `BHE-VTA-6730-MPLS-03` | 20 | 20 | 180,02 | 181,22 | 206,42 | 206,42 | 8,60 | 2,70 | 2,02 | 0,40 |
| `BHE-VTA-F1A-BGP-01` | 20 | 20 | 180,23 | 180,24 | 189,73 | 189,73 | 6,80 | 0,01 | 1,70 | 1,38 |
| `BHE-VTA-NE40-BRAS-01` | 20 | 20 | 180,07 | 180,51 | 189,12 | 189,12 | 9,43 | 0,71 | 3,28 | 0,97 |
| `BHE-VTA-S6750-MPLS-01` | 20 | 20 | 180,91 | 180,37 | 199,35 | 199,35 | 17,54 | 1,51 | 4,75 | 1,70 |
| `CEM-CEASA-6730-MPLS-01` | 20 | 20 | 179,34 | 179,43 | 189,31 | 189,31 | 10,04 | 0,01 | 2,13 | 1,12 |
| `CEM-CEN-6730-MPLS-01` | 20 | 20 | 179,98 | 180,25 | 195,41 | 195,41 | 3,47 | 0,01 | 1,54 | 0,67 |
| `IIE-VSR-6730-MPLS-01` | 20 | 20 | 180,66 | 181,29 | 205,40 | 205,40 | 17,48 | 1,16 | 2,22 | 1,70 |
| `IIE-VSR-X15-OLT-01` | 20 | 20 | 180,33 | 180,41 | 185,37 | 185,37 | 5,10 | 0,82 | 19,09 | 1,16 |
| `NE8-IXBR` | 20 | 20 | 180,12 | 180,33 | 184,41 | 184,41 | 3,36 | 2,17 | 0,85 | 1,74 |
| `RNS-FLOR-6730-MPLS-01` | 20 | 20 | 180,33 | 180,28 | 197,31 | 197,31 | 12,30 | 2,35 | 1,09 | 1,43 |
| `RNS-UAY-6720-MPLS-01` | 20 | 20 | 180,70 | 180,51 | 196,28 | 196,28 | 15,72 | 1,50 | 1,46 | 1,15 |
| `SBA-GEN-6730-MPLS-01` | 20 | 20 | 179,86 | 179,35 | 193,40 | 193,40 | 12,01 | 1,03 | 1,62 | 0,81 |
| `SPO-EQUINIX-6730-MPLS-01` | 20 | 20 | 180,07 | 181,22 | 186,40 | 186,40 | 5,29 | 0,40 | 1,60 | 1,62 |
| `SPO-EQUINIX-6750-MPLS-01` | 20 | 20 | 180,12 | 181,22 | 203,42 | 203,42 | 8,04 | 1,75 | 2,27 | 1,45 |
| `VTA-MX204-BGP-01` | 20 | 20 | 179,91 | 179,39 | 191,42 | 191,42 | 14,51 | 0,71 | 6,63 | 1,46 |

- **Controle e recursos (janela de 18 hosts):** governador 2,67 req/s efetivos, máx. 22,61 tokens/1 s (<24), 6 reservas, 2 por host, 4 hosts em voo, 1 PID, FAST 3,63–6 nunca zerado, 0 erros de parse/arquivo; Fast Observer 360/360 saudável (`failures/lateStarts/rejectedWrites=0`; gaps >15 s +45 = aliasing 10 s × 5 s, máx. 15,63 s; coleta p95 29 ms; persistência p95 93 ms); load1 p95 1,22/máx. 1,80; RAM mín. 4,69 GB; disco 12,89 GB; WAL máx. 240 MB; DB +34,96 MB/h; PG locks 0; leases máx. 4; 0 alarmes novos; ping 0 % de perda nos 3 hops e 17 hosts acessíveis (única perda 100 % `BHE-VTA-6730-MPLS-02`, preexistente).
- **Dados e gráficos:** 60.260 amostras novas 100 % Counter64/HC, 0 >1 Tbps (máx. 130,55 Gbps), 0 quarentena nova (as 3.838 da Fase 1 permanecem); 60 linhas `-1` nas 3 Vlanif citadas em §10; **31/31 virtuais READY a 180 s** com **620/620 amostras** conferidas (0 mismatch, 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida, 0 duplicatas, `max_gap_s=180,0`); OLT 76/64; dashboards `CLIENTES` v30/6/115 e `UPLINKS BGP` v4/78/372 preservados; SNMP 18 `CONNECTED`/1 `FAILED`/3 `DISABLED`.
- **Nota do validador de virtuais:** com o fim da janela em `02:46:00Z`, o validador acusou 28 "mismatches" apenas no bucket `02:45:00` do Lote 3, porque os membros desse bucket foram coletados às `02:46:07` (após o fim da janela). Revalidado com fim `02:48:00Z` (uma cadência de folga) → **620/620**. Procedimento: estender a janela do validador em ≥1 cadência além do último bucket.
- **Parecer final:** **GO — expansão concluída com 18 hosts** (Lotes 1–4 homologados). `BHE-VTA-6730-MPLS-02` permanece fora (inacessível, preexistente). Coleta seletiva de 60 s **não implementada**.
- **Evidências:** `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/{hosts8-60min,lote2,lote3,lote4}/` (`monitor/`, `tasks-combined.jsonl`, `eval-60min.json`, `eval-60min.stdout.txt`, `virtuals-60min.json`, `virtuals-60min.txt`, `analyzer.stdout.txt`, `decision.txt`; `lote3/analyzer-24h.txt`); rollback `/opt/netvision-auto-activate/rollback/snmp-scheduler-0d5c5744/README-rollback.txt`.
