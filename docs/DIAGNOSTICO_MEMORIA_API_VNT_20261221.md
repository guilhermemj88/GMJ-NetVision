# Diagnostico de consumo de memoria do `netvision-api` da VNT (somente leitura, 2026-12-21)

**Escopo:** investigar o consumo de ~4,7 GB de RSS do processo `netvision-api` da VNT; confirmar se o valor pertence a um unico processo Node ou ao conjunto de processos do servico; levantar PID/tempo de execucao, RSS/PSS/memoria privada, heap (o que for possivel sem inspector), memoria externa/buffers, swap/pressao, evolucao temporal, consultas/caches/tarefas contribuintes e diferencas em relacao a API consolidada da IMPLANTAR; diferenciar vazamento × pico × memoria retida pelo runtime × consumo efetivo da aplicacao.
**Restricoes cumpridas:** nenhuma reinicializacao, nenhum heap dump, nenhuma atualizacao de sistema, nenhuma alteracao de configuracao/servico/banco/equipamento, nenhum `SIGUSR1`/inspector aberto em producao. Coleta por SSH (`guilherme` + `sudo -S`, somente leitura de `/proc`, `systemctl show`, `journalctl`, `psql` SELECT/estatisticas, `ss`) e leitura do bundle/sourcemap da release ativa. Temporarios em `/tmp` removidos ao final.

## 1. Resposta direta

- **O valor pertence a UM unico processo Node.js (PID 570882), nao a um conjunto.** Nao ha processos filhos (`ps --ppid 570882` vazio); o cgroup `netvision-api.service` tem `TasksCurrent=16` (16 threads do mesmo PID) e `MemoryCurrent=4.814.475.264 B` (~4,59 GiB) contra RSS do processo de 4.676.672 kB (19:51:46 UTC) — ou seja, praticamente toda a memoria do cgroup e o proprio processo (os outros servicos ficam em cgroups separados: web 94 MB, MCP 78 MB, gateway 8 MB). As 16 threads sao as padrao de Node 24 + Prisma library engine (`MainThread`, 4 `V8Worker`, 4 `libuv-worker`, 4 `tokio-runtime-w`, `DelayedTaskSche`, `futures-timer`, `SignalInspector`); nao ha `worker_threads` da aplicacao (0 ocorrencias no bundle).
- **Nao e um pico momentaneo isolado, nem o consumo efetivo da aplicacao.** O RSS fica retido entre ~4,4 e 4,9 GB (`VmHWM` 4.934.476 kB = ~4,71 GiB), com serra de GC (subidas de 30–112 MB e quedas de ate ~220 MB) e **+148 MB em 3 min sem nenhuma requisicao de mapa**. O conjunto vivo da aplicacao (14.882 interfaces + payloads) e da ordem de dezenas de MB; nao existe cache JS ilimitado no codigo. **A maior parte e memoria retida pelo runtime/engine nativo** (V8 heap comprometido + ~2,4 GB fora do heap V8 em mapeamentos anonimos do Prisma/alocador/Buffers).
- **Causa provavel (alta confianca nos fatos, media-confianca na atribuicao exata de cada GB):** (1) a VNT mantem **21+ instancias de `PrismaClient`** (uma por repositorio) — 47 conexoes PostgreSQL abertas pelo PID contra 10 na API consolidada da IMPLANTAR, que usa um **unico cliente compartilhado**; (2) **poller SNMP sequencial a cada 60 s** sobre 11 hosts, incluindo `RTR-RIO-BAR-CCR1036-BNG-01` com **11.549 interfaces** e outro com 2.090, com ~11 walks SNMP e persistencia de milhares de amostras por ciclo — o ciclo efetivo leva **~4m48s** e roda continuamente (pico de ~100–108 % de um nucleo em rajadas, `pgfault` 678 milhoes ≈ 39,7 mil faltas/s vs 544/s na IMPLANTAR); (3) endpoints `/api/maps/:id`, `/api/public/view/:token` e `PATCH /api/maps/:id` chamam `listHosts()` e **devolvem todos os hosts com todas as 14.882 interfaces** (sem paginacao), com picos de 159–165 s e 230 chamadas em 4h45, gerando grandes alocacoes/serializacoes que elevam o pico e fragmentam o heap; (4) banco `netvision` com **108,8 milhoes de linhas / 32 GB em `InterfaceMetricSample`** e 4,08 TB de arquivos temporarios desde 11/11. **Nao ha evidencia de vazamento classico em cache JS**; o padrao e retencao/expansao de heap V8 ate o limite default (~2,24 GB) + retencao nativa (Prisma/alocador) sob churn continuo — ou seja, **vazamento/retensao progressiva fora do heap e saturacao do heap**, nao apenas memoria do runtime ociosa.

## 2. Processo, threads e memoria (evidencias)

Coleta principal em 2026-12-21 19:51:46 UTC (amostrador leve de 19:52:32 a 19:55:45 UTC; leituras posteriores em 19:53–19:59 UTC).

| Item | Valor |
| --- | --- |
| Processo | `PID 570882`, `PPID 1`, `/usr/bin/node /opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f/dist/server.cjs` |
| Inicio / tempo de execucao | iniciado **2026-12-21 15:07:05 UTC**; `ELAPSED 04:44:43` na coleta (19:51:46); `NRestarts=0` |
| CPU | `%CPU 56,2` de um nucleo em media desde o inicio; cgroup `usage_usec 9.611.926.058` (≈9.612 s de CPU em ~17.081 s = **56,3 %**; user 7.928 s = 46,4 %, system 1.684 s = 9,9 %) |
| Threads | **16** no mesmo PID: 1 `MainThread`, 4 `V8Worker`, 4 `libuv-worker`, 4 `tokio-runtime-w`, 1 `DelayedTaskSche`, 1 `futures-timer`, 1 `SignalInspector`; `vlwp/16`; nenhum processo filho |
| RSS / PSS / privada | `ps RSS = 4.734.752 kB` (19:51); `VmRSS = 4.676.672 kB`; `smaps_rollup`: **Rss 4.678.924 kB, Pss 4.664.265 kB** (Pss_Anon 4.646.604 kB), **Private_Dirty 4.644.988 kB**, `Anonymous 4.646.604 kB`, `Shared_Clean 20.620 kB`, `RssFile 32.320 kB`, `RssShmem 0` |
| Pico | `VmHWM = 4.934.476 kB` (~4,71 GiB); `VmPeak = 15.372.760 kB` (virtual; reservas); `VmSwap = 65.448 kB`; `[heap]` = apenas 45,7 MB RSS |
| cgroup | `MemoryCurrent = 4.814.475.264 B` (~4,59 GiB); `MemoryAccounting=yes`; `memory.events`: `oom=0`, `oom_kill=0`; `memory.max=max` |
| Mapa de memoria | **41 regioes `rw-p` anonimas com RSS ≥ 32 MB = 4.216,2 MB RSS** (`24 × 128 MB` = 3.126,5 MB RSS + `16 × 64 MB` = 1.043,8 MB RSS), praticamente 100 % residentes; demais ~230 MB em regioes pequenas; bibliotecas/arquivos ≈ 32 MB (`RssFile`); reserva `---p` de 8.176 MB (`7fc115000000-7fc314000000`) mais 128/256 MB |
| Threads do motor nativo | `libquery_engine-debian-openssl-3.0.x.so.node` (Prisma, 4 `tokio-runtime-w` + `futures-timer` + `DelayedTaskSche`), `sshcrypto.node`, `cpufeatures.node`; nenhum outro addon nativo carregado |
| Node / V8 | Node **v24.19.0**, V8 13.6.233.17-node.51; sem `NODE_OPTIONS` no ambiente do processo; `--max-old-space-size` nao configurado |
| Heap (limite) | `heap_size_limit` padrao do binario nesta maquina = **2.240 MB** (`node -e v8.getHeapStatistics()`), mesmo valor na IMPLANTAR (total 7.426 MB) — limite efetivo do heap gerenciado da VNT e ~2,24 GB. **`heapUsed`/`heapTotal` nao disponiveis sem inspector** (nao habilitado no processo; `process.memoryUsage`/`heapSnapshot` nao existem no bundle; nao foi usado `SIGUSR1` para nao abrir porta de debug/alterar estado sem autorizacao) |
| Dedução sobre heap x nativo | Sendo o heap gerenciado limitado a ~2,24 GB, **pelo menos ~2,3–2,4 GB do RSS (4,65 GB anonimos) estao FORA do heap V8** — memoria nativa do Prisma/engine, alocadores (glibc/Rust), Buffers/ArrayBuffers externos e stacks. O heap V8 comprometido pode estar em qualquer ponto ate ~2,24 GB (provavelmente proximo ao limite, pelo GC intenso observado), mas nao foi medido diretamente |

### 2.1 Swap e pressao de memoria

- `free -m`: total 5.921 MB, usados 5.106, livres 130, buff/cache 684, **disponiveis 436 MB** (19:51); durante o amostrador `MemAvailable` variou 555–785 MB; `AnonPages` 5.016.928 kB; `Cached` 623.736 kB.
- Swap: `/swap.img` 4.095 MB, **381,5 MB usados**; processo com `VmSwap` 65 MB (poucas paginas do processo no swap; pressao existe mas nao ha OOM).
- PSI: `memory some avg10=2,53 avg60=1,00 avg300=0,81` e `full avg10=2,35` (19:51); cgroup `memory.pressure some avg60=0,51 avg300=0,60`; `memory.events` sem `high/max/oom`.
- Cgroup `memory.stat`: `anon 4.756.877.312 B`; `pgfault 678.146.950` (~39,7 mil faltas de pagina/s em 17.081 s), `pgscan 2.661.342`, `pgsteal 115.807`, `workingset_refault_anon 86.620`. **Comparacao:** na API consolidada da IMPLANTAR `pgfault = 2.448.010` em ~1h19m (~544/s) — taxa ~73× menor.
- Host: 4 vCPU, 5.921 MB RAM, load 1,00/0,66/0,66; disco 40.013 MB livres (57 % usado de 96 GB).

## 3. Evolucao temporal

| Momento (UTC) | RSS | Observacao |
| --- | --- | --- |
| 15:07:05 | — | inicio do processo (PID 570882; log "Server listening" 15:07:13) |
| 15:16:32 / 15:17:31 | — | 2 erros level 50: `Timed out fetching a new connection from the connection pool` (Prisma) — indicio de esgotamento de pools |
| 19:16:31 (observacao anterior) | 4.736.012 kB | `%CPU 56,3`, 16 threads |
| 19:51:46 | 4.676.672 kB (ps 4.734.752) | `VmHWM 4.934.476 kB` (pico desde o inicio) |
| 19:52:32 → 19:55:45 (amostrador, 20 pontos/10 s) | 4.450.540 → 4.599.164 kB; **max 4.672.868 kB às 19:55:04** | 16 threads e FDs 77–87 constantes; swap 64,7–66,0 MB; `VmHWM` inalterado |
| 19:53:05 | 4.451.792 kB | queda de ~225 MB em relacao a 19:51 (GC) |

- **Tendencia dentro do amostrador:** subiu **+148,6 MB em 193 s** (4.450.540 → 4.599.164 kB, ~46 MB/min) com serra: +28 MB (19:53:33), +49 MB (19:54:24), +31 MB (19:54:44), +112 MB (19:55:04), **−78 MB (19:55:14, GC)** e nova subida de +75 MB ate 19:55:45.
- **CPU no amostrador:** 27,4 % de um nucleo em media no periodo (44,92 s user + 8,06 s system em 193 s), mas com **rajadas de ~100–108 % de um nucleo** entre 19:55:04 e 19:55:45 (ex.: 19:55:04→19:55:14 = 930 jiffies user + 147 system = 10,77 s de CPU em 10 s de parede, com `stime` alto), indicando trabalho intenso multi-thread (alocacao/GC/Prisma) nessa janela.
- **Contexto de requisicoes:** nos mesmos 3 min o journal registrou **apenas 12 chamadas** `/api/alert-center` (2 a cada ~30 s, 12–187 ms) — **nenhuma chamada de mapa/public view**; portanto o crescimento de RSS nesse periodo veio de trabalho interno/background (poller SNMP/Prisma/GC), nao de novos payloads HTTP.
- **Historico disponivel:** nao ha serie historica de RSS (sysstat sem arquivos de 21/12; `memory.peak` do cgroup indisponivel no kernel 5.15 desta VM). O intervalo 19:16→19:51 mostra patamar ~4,73 GB; o `VmHWM` 4,93 GB mostra que o pico ocorreu em algum momento desde 15:07. Nao e possivel afirmar com os dados atuais em que minuto o patamar foi atingido nem separar com precisao "vazou X MB/h" — o que se comprova e que a memoria **nao e liberada de volta ao SO** e volta a crescer apos cada GC.

## 4. Tarefas, consultas, caches e cargas que contribuem

### 4.1 Poller SNMP (trabalho continuo de fundo — principal motor de churn)

- `SnmpPoller.runOnce` (`infrastructure/snmp/snmp-poller.ts`): `setInterval` de `SNMP_POLL_INTERVAL_SECONDS=60` s, com guard `running` (sem sobreposicao), **sequencial** por host (`for (const host of hosts) await pollHost(host)`). Configuracao `.env`: `SNMP_POLLING_ENABLED=true`, `SNMP_POLL_INTERVAL_SECONDS=60`, `OPTICAL_POLL_INTERVAL_SECONDS=300`. Nao ha poller paralelo/governador/coleta seletiva nesta linhagem.
- **Inventario de interfaces por host (DB):** `RTR-RIO-BAR-CCR1036-BNG-01` **11.549** (10.843 UP); `RTR-CBF-VNV-CCR1036-DED-01` **2.090** (2.065 UP); `RTR-CBF-ESC-CCR1016-NOC-01` 774; `RTR-CBF-VNV-NE40-BNG-01` 159; `RTR-CBF-JDM-NE8000-BNG-MPLS-01` 115; `SW-CBF-VNV-5732-MPLS-01` 59; `SW-SPA-SJO-5732-MPLS-01` 50; `SW-RIO-BAR-5700-AGG-01` 37; `CCR1072-CGNAT-01` 20; `NE40-BGP-01` 18; `NE8000-BGP-01` 11; **total 14.882**. Os dois MikroTik de borda respondem por **13.639 (91,6 %)** das interfaces (interfaces dinamicas/PPPoE), apesar de estarem com SSH desligado — o SNMP deles continua ativo.
- Por host, `pollHostUnlocked` executa `collectInterfaceStatuses` (2 walks em paralelo: admin/oper), `collectSystem`, `collectCounters` (**9 walks sequenciais**: hcIn/hcOut, fallback 32 bits, inErrors/outErrors/inDiscards/outDiscards, hcFcs/fallback), `getLatestCounterSnapshots(deviceId)` (le snapshots anteriores de todas as interfaces) e monta `Map`/`Set` + `samples` + `occurrenceSamples`, finalizando com `saveSnmpPoll` (`createMany` de milhares de linhas). Para o host de 11.549 interfaces isso significa **~11 walks × ~11,5 mil varbinds + 11,5 mil objetos de amostra por ciclo**, alem de dezenas de MB de Buffers/objetos transitorios a cada poll.
- **Ciclo efetivo ~4m48s, nao 60 s:** `DeviceMetricSample`/`DeviceSourceHealth` (19:58:32 UTC) mostram os 8 primeiros hosts com ultima amostra as 19:54:19–19:54:57 (idades 216–254 s) e os 3 switches as 19:57:43–19:58:06 (26–50 s); 45 s depois, os 8 hosts avancaram para 19:58:45–19:59:04 e o `SW-CBF-VNV-5732` para 19:59:07 — ou seja, um ciclo completo leva ~4m48s e o poller fica **sempre ocupado, sem alcançar o intervalo de 60 s**. O host de 11,5k interfaces domina a duracao.
- Consequencias: (a) CPU sustentada (~56 % de um nucleo em media), com rajadas >100 %; (b) `pgfault` altissimo; (c) dados SNMP de 8 hosts com 3–4 min de idade apesar do intervalo configurado de 60 s (efeito colateral operacional relevante); (d) pressao continua de alocacao/GC que mantem o heap expandido e disputa CPU com serializacoes de mapa.

### 4.2 `listHosts()` e endpoints de mapa / visualizacao publica (grandes alocacoes e picos)

- `PrismaHostRepository.listHosts()` (`prisma-host-repository.ts:295`) faz `device.findMany({ include: { interfaces: { orderBy: ifIndex }, metricSamples: take 1, mapNodes, sourceHealth } })` + `loadLatestMetrics(todos os interfaceIds)` — **carrega todos os 11 hosts e TODAS as 14.882 interfaces + ultima metrica de cada uma a cada chamada**.
- `GET /api/maps/:mapId` chama `maps.getMap()` → `materialize()` → `hosts.listHosts()` e devolve `devices` completos (com `interfaces`); `GET /api/public/view/:token` (`toPublicMap`/`toPublicDevice`) devolve o mesmo inventario completo; `PATCH /api/maps/:mapId` e varias rotas de mapa tambem chamam `materialize()`. Nao ha paginacao/projecao: cada resposta inclui os 14.882 objetos de interface (payload potencial de dezenas de MB).
- **Journal da API desde 15:07 (1.159 chamadas, 2.480 linhas):**
  - `GET /api/alert-center`: 389 chamadas, avg 74,5 ms, p95 340,5 ms, max 873,7 ms; `GET /api/alarms`: 375, avg 11,7 ms; `GET /api/alert-center/summary`: 85, avg 172,6 ms, max 3,1 s — poll a cada ~30 s do front (12–187 ms no periodo recente).
  - `GET /api/public/view/<token>`: **147 chamadas, avg 4.147,8 ms, p95 4.200,4 ms, max 163.927 ms**; `GET /api/maps/<id>`: **83 chamadas, avg 11.414,3 ms, p95 8.131,3 ms, max 164.912 ms**; `PATCH /api/maps/<id>`: **11 chamadas, avg 31.178,5 ms, max 158.983 ms**; `GET /api/hosts`: 8, avg 1.658 ms; `GET /health` 13 (max 19,7 ms), `/ready` 4 (404).
  - Status: 200×868, **401×285**, 404×4, 500×2 (os 2 500 sao os timeouts de pool Prisma de 15:16/15:17; o erro 500 de 11,7 s em public view tambem e `Timed out fetching a new connection from the connection pool`).
- Esses endpoints explicam picos e a fragmentacao (serializacao de dezenas de MB por chamada, respostas de ate 164 s); porem **nao explicam sozinhos o crescimento observado no amostrador**, pois na janela de 3 min nao houve chamadas de mapa. Eles contribuem para o patamar/pico (`VmHWM`) e para o heap comprometido; o churn continuo e o poller.

### 4.3 Prisma: multiplas instancias de `PrismaClient` (21+) e 47 conexoes

- O codigo ativo da VNT (sourcemap de `server.cjs`) tem **`new PrismaClient()` em 20 arquivos** (21 ocorrencias; `PrismaHostRepository` via `createPrismaHostRepository(new PrismaClient(), ...)` soma mais uma) e `routes.ts` instancia **20 repositorios `Prisma*` distintos** — cada um com seu **proprio `PrismaClient` e proprio pool**. Nao existe cliente compartilhado/singleton na VNT.
- **Evidencia em producao:** `ss -tnp` mostra **47 conexoes TCP ao PostgreSQL (`:5432`) pertencentes ao PID 570882** (mais a sessao psql do diagnostico = 48; `max_connections=100`). A API consolidada da IMPLANTAR (PID 88995) mantem **10 conexoes** com o mesmo PostgreSQL.
- O repositorio consolidado corrige exatamente isso: `apps/api/src/infrastructure/persistence/prisma-client.ts` cria **um unico `PrismaClient` por processo** via `globalThis` ("Cada `new PrismaClient()` abre o PROPRIO pool... uma API com dezenas de repositorios chega ao `max_connections`"), usado por 25 arquivos; a VNT nao tem esse modulo. As 2 falhas `Timed out fetching a new connection from the connection pool` em 15:16/15:17 sao sintoma direto desse desenho.
- Impacto em memoria: cada `PrismaClient` carrega estado/engine nativo (o `.so` e compartilhado no mapeamento, mas cada instancia tem seu pool, buffers de protocolo, cache de plano/consultas e alocacoes Rust). Isso e consistente com a memoria **fora do heap V8** (~2,3–2,4 GB) e com a diferenca de RSS para a IMPLANTAR (4,6 GB × 1,0 GB). A atribuicao exata de quantos GB vem de Prisma × V8 × Buffers nao e mensuravel sem inspector/`heapUsed`/`memoryUsage` (ver §2).

### 4.4 Banco de dados e consultas

- Banco `netvision` (PostgreSQL 14.25): **33 GB** (diretorio 34 GB; WAL 81 MB/6 arquivos); `shared_buffers=16384` (128 MB), `work_mem=4 MB`, `max_connections=100`.
- `InterfaceMetricSample`: **32 GB**, `live=108.824.765` linhas; `n_tup_ins=26.471.721` desde 11/11 (~660 mil/dia ≈ 459/min), `idx_scan=1.036.010.221`, `seq_scan=6`; indice `(interfaceId, timestamp)`. `Interface`: 14.882 linhas, `n_tup_upd=103.571.512` desde 11/11 (atualizacoes frequentes do poller); `DeviceMetricSample` 633 MB (1,51 milhao de linhas); `InterfaceOpticalSample` 272 MB.
- `pg_stat_database`: desde 11/11 `xact_commit=9.270.841`, **`temp_files=102.177`, `temp_bytes=4.082.563.138.240` (4,08 TB)**, sem deadlocks. No teste de 30 s os temp_bytes nao cresceram (102.178 estável) — o acumulado historico indica consultas analiticas com ordenacao/agregacao sobre historico grande (dashboards/alert-center/summary), mas no periodo atual nao havia query pesada em andamento (`pg_stat_activity`: 47 idle + 1 ativa da propria coleta; `idle in transaction=0`).
- `pg_stat_activity` tinha conexoes idle com `query_start` de 4h45 (abertas no boot), 3h12 etc. — pools ociosos dos 20 clientes.
- `InterfaceMetricSample` de 32 GB e o maior objeto do banco (95 % do tamanho) e cresce continuamente (~460 linhas/min), sem sinal de retencao/particao nesta linhagem — nao e a causa direta do RSS, mas aumenta `temp_bytes`, I/O e tempo das consultas que o Prisma executa (inclusive `getLatestCounterSnapshots` de 11,5k linhas por poll).

### 4.5 Caches e outros loops

- Nao ha cache de aplicacao grande/ilimitado: varredura do sourcemap achou apenas `activePolls`/`lastOpticalAttempts`/`lastInterfaceDiscoveryAttempts` (limitados por host), `discoveryCache` do mitigador (limitado por perfil), `decisionsByProfile` (limitado por perfil) e estruturas demo; `mitigation-worker`/`worker_threads` nao sao usados (`new Worker`=0 no bundle).
- `MITIGATION_MODE=SIMULATION_ONLY`, `MITIGATION_EXECUTOR=MOCK`, `MITIGATION_LIVE_WRITE_ENABLED=false` → o runtime AUTO do mitigador **nao foi iniciado** (`start()` só para `mode === "AUTO"`), entao nao ha loop de mitigacao contribuindo.
- `alert-center`/`alarms`: 2 chamadas a cada 30 s do front (provavelmente via nginx em 127.0.0.1); custo baixo (12–187 ms; 85 chamadas de summary com avg 172 ms, max 3,1 s). Nao e o motor do consumo, mas soma alocacoes e consultas.
- O bundle tem `setInterval`=6 no total (2 no codigo da app: `SnmpPoller` e `MitigationAutoRuntime` desligado; o restante vem de bibliotecas/Prisma).

## 5. Diferencas em relacao a API consolidada da IMPLANTAR

| Aspecto | VNT (PID 570882) | IMPLANTAR consolidada (PID 88995) |
| --- | --- | --- |
| Runtime | Node v24.19.0 / V8 13.6.233.17-node.51; 16 threads (mesmo layout) | idem; 16 threads; mesmo `heap_size_limit` default 2.240 MB |
| Release / bundle | `vnt-ssh-mikrotik-c0b56a5f` — `server.cjs` 1.745.009 B (linhagem antiga reconstruida + backport MikroTik) | `mcp-consolidado-aeb6dd9f` — `server.cjs` 3.841.620 B (fonte consolidado) |
| Inicio / uptime | 15:07 UTC; 4h45 | 18:39 UTC; 1h19 |
| RSS / PSS / privada | **RSS 4,68 GB; PSS 4,66 GB; Private_Dirty 4,64 GB; `VmHWM` 4,93 GB** | **RSS 1,04 GB; PSS 0,98 GB; Private_Dirty 0,97 GB; `VmHWM` 1,09 GB** |
| Swap / pressao | 65 MB no processo; 381 MB swap do host; `MemAvailable` 436–785 MB; PSI some avg10 2,53 | 0 swap; `MemAvailable` ~4,9 GB; sem pressao |
| Pools Prisma | **21+ `PrismaClient` (um por repositorio) → 47 conexoes** do PID; erros de timeout de pool em 15:16/15:17 | **1 `PrismaClient` compartilhado** (`prisma-client.ts`, globalThis) → **10 conexoes** do PID |
| `pgfault` / CPU | `pgfault 678.146.950` (~39,7 mil/s); CPU 56,3 % de um nucleo em media | `pgfault 2.448.010` (~544/s); CPU ~51 % de um nucleo (trabalho paralelo) |
| Params. SNMP | `SNMP_POLL_INTERVAL_SECONDS=60`, poller sequencial simples; 11 hosts / **14.882 interfaces** (2 MikroTik = 13.639) | poller paralelo (`SNMP_POLL_PARALLEL_ENABLED=true`, 18 hosts allowlist, concorrencia 4, traffic 180 s/aux 360 s/selective 15@60 s); 23 hosts / **3.221 interfaces** |
| Mapa / public view | `listHosts()` carrega 14.882 interfaces e e devolvido em `/api/maps/:id` e `/api/public/view/:token` (147+83 chamadas; max 164 s) | nao comparado em detalhe; base de interfaces 4,6× menor e payload correspondente menor |
| Banco | 33 GB; `InterfaceMetricSample` 32 GB / 108,8 M linhas; 35 migrations (linhagem antiga) | 16 GB; 57 migrations (inclui particionamento/retencao/coleta seletiva etc.) |
| Memoria por grandeza | **~4,5× o RSS da IMPLANTAR** com menos hosts (11 × 23) e 4,6× mais interfaces; a diferenca principal de arquitetura e **21+ clientes Prisma × 1 compartilhado** + poller sequencial sobre 11,5k interfaces + payloads gigantes de mapa | — |

## 6. Diferenciacao: vazamento × pico × retencao do runtime × consumo efetivo

| Hipotese | Evidencia | Parecer |
| --- | --- | --- |
| Pico temporario | `VmHWM` 4,93 GB e RSS 4,45–4,73 GB sustentado por dezenas de minutos (19:16, 19:51, 19:53–19:55); nao retorna a patamar baixo | **Descartado como explicacao unica** — ha memoria retida alta de forma persistente; picos de +100 MB existem, mas sobre base de ~4,4 GB |
| Consumo efetivo da aplicacao | Dados vivos: 11 hosts, 14.882 interfaces (objetos JS da ordem de dezenas de MB), 24 nos/29 links de mapa; nenhum cache JS grande; payloads de mapa sao transitorios | **Descartado como causa principal** — a ordem de grandeza e ~100× menor que 4,6 GB; o que ha e retencao/overhead de runtime/engine |
| Memoria retida pelo runtime (heap V8 no limite + alocadores) | Heap limit 2.240 MB; RSS anon 4,65 GB → ≥2,3–2,4 GB fora do heap; 41 regioes anonimas grandes (4,2 GB); GC serra; CPU alta e rajadas >100 %; `pgfault` 73× maior que a IMPLANTAR | **Contribui significativamente** — heap V8 provavelmente comprometido perto do limite e nao devolvido ao SO; parte do RSS e alocadores/Prisma |
| Vazamento/retensao progressiva | Crescimento +148 MB em 3 min sem requests de mapa; retencao fora do heap; **21+ PrismaClients** com pools/estado nativo (arquitetura corrigida no consolidado); poller continuo sobre 11,5k interfaces gerando ~11 walks e milhares de amostras por ciclo; respostas de mapa de dezenas de MB (max 164 s) que coincidem com picos/HWM | **Provavel** — o termo correto e retencao progressiva/nao liberacao (heap + engine nativo + alocador) alimentada por churn continuo, nao um unico cache JS vazando |

**Conclusao:** o problema nao e "a aplicacao precisa de 4,7 GB". E um processo Node unico com heap V8 provavelmente no teto (~2,24 GB) e **~2,4 GB de memoria nativa/externa retida** (Prisma com 21+ clientes, alocadores/Buffers), sob **carga continua de polling SNMP sequencial de um host com 11,5 mil interfaces** e **payloads de mapa/public view com todas as 14.882 interfaces**, sobre um banco de 33 GB/108,8 M amostras. Sem inspector nao e possivel separar com precisao `heapUsed` × memória nativa do Prisma; a confirmacao direta exigiria janela aprovada com `process.memoryUsage()`/`v8.getHeapStatistics()` (ou `--inspect`/`--max-old-space-size` controlado), o que **nao foi feito** por restricao.

## 7. Recomendacoes (nao executadas; dependem de aprovacao)

1. **Convergir a VNT para o codigo-fonte consolidado** (ja recomendado em [`DIAGNOSTICO_VNT_SSH_READONLY_20261221.md`](./DIAGNOSTICO_VNT_SSH_READONLY_20261221.md)), o que traz o **`prisma-client.ts` compartilhado** (1 pool em vez de 21+), o poller paralelo/governador/lease e demais correcoes — atacar primeiro a causa estrutural.
2. **Reduzir o escopo/frequencia do poll SNMP do host de 11,5 mil interfaces** (ex.: nao pollar todas as interfaces dinamicas/PPPoE a cada 60 s, intervalos maiores para auxiliares, allowlist/selecao de interfaces como na IMPLANTAR) — sem alterar equipamentos; apenas configuracao/coleta no NetVision (exige aprovacao).
3. **Paginar/projetar `/api/maps/:id` e `/api/public/view/:token`** para nao devolver todas as 14.882 interfaces em cada resposta; cachear apenas o necessario; isso reduz picos, serializacao e tempo de resposta (164 s → segundos).
4. **Revisar retencao/particao de `InterfaceMetricSample` (32 GB)** e o acumulado de `temp_bytes` (4,08 TB) — exige aprovacao e backup previo; nao excluir historico sem decisao.
5. **Instrumentar apos janela aprovada:** coletar `process.memoryUsage()`/`v8.getHeapStatistics()` (endpoint interno autenticado ou inspector temporario), medir RSS/PSS antes/depois de cada mudanca e validar se o RSS cai para a faixa da IMPLANTAR (~1 GB) ou se permanece retencao nativa do Prisma.
6. **Nao reiniciar agora sem plano:** o processo esta estavel (sem OOM, `oom=0`, `NRestarts=0`, API respondendo), porem com pouca folga de RAM (~0,4–0,8 GB disponiveis) e swap de 381 MB; qualquer restart/deploy deve ser em janela de baixo trafego com monitoramento de RSS/OOM e rollback.

## 8. Evidencias e limitacoes

- Coletas somente leitura em 21/12/2026 19:51–19:59 UTC: `/proc/570882/{status,smaps_rollup,smaps,statm,maps,limits,task,fd}`, `ps`, `systemctl show/cat`, `/sys/fs/cgroup/system.slice/netvision-api.service/{memory.*,cpu.stat}`, `free`, `vmstat`, `/proc/pressure/*`, `ss`, `journalctl -u netvision-api` (2.480 linhas), `pg_stat_*` via psql (somente SELECT), sourcemap e bundle da release ativa (copiados localmente apenas para leitura).
- Limitacoes: `heapUsed`/`heapTotal`/`process.memoryUsage()` indisponiveis sem inspector (nao habilitado; nao foi usado `SIGUSR1`); sem serie historica de RSS (sysstat sem dados de 21/12; `memory.peak` indisponivel); atribuicao exata Prisma × V8 × Buffers nao mensuravel sem instrumentacao interna; `pg_stat_statements` nao instalado (apenas `plpgsql`), portanto nao ha ranking de consultas por tempo/memoria; `VmHWM`/cgroup nao registram quando o pico ocorreu.
- Nenhuma alteracao foi feita na VNT, no banco, nos servicos, no Hermes ou em qualquer equipamento.
