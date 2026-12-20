# Homologação do piloto SNMP paralelo — IMPLANTAR (2026-12-17/18)

Status: **avaliação do piloto encerrada antecipadamente em 2026-12-18 12:27 UTC (janela de ~13 h 58 min) com GO; Lote 1 aplicado e homologado (PASS com ressalva da OLT); Lote 2 aplicado às 13:59:24 UTC, falhou a partir de ~14:39 UTC por incidente de conectividade SNMP/rede e foi revertido às 15:04:26 UTC; conectividade recuperada em ~15:47 UTC; diagnóstico somente leitura concluído em 16:31 UTC; Lotes 3–4 não aplicados; expansão pausada e NO-GO para ampliar até implementação/validação das correções P0 e nova aprovação.** A janela inicial de 60 minutos foi concluída com sucesso em concorrência 2; após aceite, a concorrência foi elevada a 4 e a release foi corrigida para liberar leases no shutdown e usar TTL de 60 s. A allowlist atual tem **8 hosts** (4 do piloto + 4 do Lote 1); o monitor read-only continua registrando até `2026-12-18 22:40:45 UTC` como evidência adicional. A proposta de coleta seletiva de 60 s está em [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md) e **não foi implementada**.

## Autorização e versões

- Branch oficial `consolidation/graficos-implantar-20261217`.
- Commits aplicados: `12bfc979` (lease fencing/heartbeat/cancelamento/logs), `b84f98ab` (descoberta não antecipa POLL), `5cae1eff` (release graciosa de leases no shutdown + TTL 60 s).
- Release ativa: `/opt/netvision-auto-activate/releases/snmp-parallel-pilot-5cae1eff` (`SOURCE_SHA=5cae1eff…`, bundle SHA-256 `9e6aa5bced2c32b8050defcfab32a5490fcec884c4cf3d0c447e9ebfa8c1cca6`).
- Migration aplicada: `20261217193000_snmp_host_lease` — 55 migrations; tabela `SnmpHostLease` + índice `SnmpHostLease_expiresAt_idx`.
- Backup pré-publicação: `/var/backups/netvision/20261217T211358Z-pre-snmp-pilot.dump` (~1,5 GB, `pg_restore --list` OK, `.sha256` e `.manifest`); drop-ins em `20261217T211358Z-snmp-pilot-dropins.tar.gz`.
- Rollback definitivo: `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/` (`patch-snmp-pilot.sh rollback|disable|set-concurrency N|status`), preservando schema BIGINT e `SnmpHostLease` (sem `DROP` automático).
- Produção: API `/opt/netvision-auto-activate/releases/snmp-parallel-pilot-5cae1eff/apps/api`, Web `4cc0de90`, Fast Observer e MCP/MCP-VSI/readonly ativos. Schema BIGINT preservado (3 colunas), 31 interfaces virtuais ativas, 2 dashboards, OLT X15 com 76 interfaces / 64 ifIndex altos.

## Equipamentos selecionados (allowlist explícita)

| Papel no piloto | Equipamento | hostId | Modelo | Interfaces | Cadência média antes (24 h) |
| --- | --- | --- | --- | ---: | ---: |
| Huawei S6750 + historicamente lento | `SPO-EQUINIX-6750-MPLS-01` | `host-55412909-c6fb-428a-b15b-8cbd95e60827` | S6750-H (Huawei) | 94 | 413,1 s (p95 541,8 s) |
| Huawei NE8000 | `BHE-VTA-F1A-BGP-01` | `host-377c554a-8d1e-47c4-baa4-f258693b4d91` | NE8000 F1A-8H20Q (Huawei) | 210 | 407,0 s (p95 540,0 s) |
| Juniper MX204 + maior volume de interfaces | `VTA-MX204-BGP-01` | `host-31edc946-cc8d-49b1-9330-12fb04f4bd37` | MX204 (Juniper) | 604 | 413,1 s (p95 538,2 s) |
| Crítico seguro (BRAS/PPPoE, sem BGP) | `BHE-VTA-NE40-BRAS-01` | `host-f6ce9213-f8be-4a6f-bad5-08e4d59caec0` | NE40 (Huawei) | 141 | 407,0 s (p95 540,4 s) |

Preflight: nenhuma mitigação BGP ativa (somente `DISABLED`/`NORMAL`), 0 ações administrativas BGP em 24 h, 0 automações de mitigação em 24 h, 0 eventos BGP em 24 h, 0 ocorrências operacionais abertas nesses 4 equipamentos. Nenhuma configuração de equipamento foi alterada e nenhuma desconexão foi executada.

Configuração aplicada (`/etc/netvision-snmp-pilot/pilot.env`, drop-in `...-snmp-pilot-api.conf`): `SNMP_POLL_PARALLEL_ENABLED=true`, `SNMP_POLL_HOST_ALLOWLIST=<4 hostIds>`, `SNMP_POLL_HOST_CONCURRENCY=2 → 4`, `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS=180`, `SNMP_POLL_AUX_INTERVAL_SECONDS=360`, `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS=3600`, `SNMP_POLL_HOST_TIMEOUT_MS=90000`, `SNMP_POLL_SEPARATE_DISCOVERY=true`, `SNMP_POLL_DISCOVERY_CONCURRENCY=1`, `SNMP_POLL_SEPARATE_AUXILIARY=true`, `SNMP_POLL_LEASE_ENABLED=true`, `SNMP_POLL_LEASE_TTL_SECONDS=60`, `SNMP_POLL_LEASE_RETRY_SECONDS=5`, jitter 15%. O `SnmpPoller` sequencial continua rodando para os demais hosts com `hostExcludeIds` da allowlist.

## Limites objetivos definidos antes da ativação

| Critério | Limite |
| --- | --- |
| Cadência efetiva (POLL) | média 160–200 s; p95 ≤ 230 s (alvo 180 s ± jitter de 15%) |
| Sobreposição / coleta duplicada | zero sobreposição por host; concorrência máxima ≤ configurada; zero lease duplicado |
| Duração do POLL | p95 ≤ 30 s; timeout > 90 s = falha |
| Espera na fila (delay) | p95 ≤ 60 s; máximo ≤ 120 s |
| Falhas / timeouts | ≤ 2% das tarefas; 0 erros de nível ≥ 50 na API |
| CPU/RAM do servidor | load1 ≤ 3; CPU do processo API p95 ≤ 70%; RSS da API p95 ≤ 1,5 GB (máx. 1,8 GB); RAM disponível ≥ 1,5 GB |
| Disco / WAL | disco livre ≥ 8 GB; diretório WAL ≤ 2 GB; crescimento do banco ≤ 100 MB/h na janela de 60 min |
| Serviços e dados | API/Web/MCP/MCP-VSI/FAST/PG ativos; 31 virtuais; OLT 76/64; dashboards 2; sem alarme novo nos hosts do piloto; BGP sem eventos |
| Sequencial | demais 14 equipamentos ativos e com amostras recentes |

## Resultados — janela de 60 minutos (concorrência 2)

Janela medida: `21:23:01–22:23:01 UTC` (tarefas de `21:23:12` a `22:22:28`), 59,26 min, release `b84f98ab`.

### Tarefas e cadência

- **224/224 tarefas OK** (`outcome=OK`), 0 erros, 0 timeouts, 0 `SKIPPED` no período; concorrência máxima observada = 2.
- Composição: `POLL` 80, `OPTICAL` 40, `MPLS` 40, `PPP` 41, `BGP` 20 (somente os 2 hosts com BGP habilitado), `DISCOVERY` 3.

| Host | POLLs | Intervalo médio | p50 | p95 | mín–máx | Duração p50 / p95 / máx | Delay p50 / p95 / máx | Sobreposições |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| BHE-VTA-F1A-BGP-01 | 20 | 182 s | 178 s | 206 s | 157–208 s | 1,13 / 1,91 / 2,46 s | 0,63 / 4,96 / 6,07 s | 0 |
| BHE-VTA-NE40-BRAS-01 | 20 | 181 s | 173 s | 207 s | 155–209 s | 2,18 / 3,64 / 3,66 s | 0,77 / 1,22 / 3,29 s | 0 |
| SPO-EQUINIX-6750-MPLS-01 | 20 | 183 s | 184 s | 203 s | 156–206 s | 1,95 / 2,21 / 2,41 s | 0,57 / 7,59 / 13,63 s | 0 |
| VTA-MX204-BGP-01 | 20 | 182 s | 182 s | 206 s | 157–206 s | 3,96 / 6,38 / 7,01 s | 0,74 / 3,94 / 6,73 s | 0 |

- Consolidado `POLL`: duração p50 1,98 s / p95 4,28 s / máx 7,01 s; delay p50 0,72 s / p95 4,96 s / máx 13,63 s.
- Auxiliares: `OPTICAL` duração p95 19,8 s (máx 24,1 s), delay p95 9,0 s / máx 14,8 s; `MPLS` delay p95 19,0 s / máx 29,8 s; `PPP` delay p95 18,6 s / máx 31,6 s; `BGP` 20/20 OK, delay p95 19,5 s / máx 20,0 s; `DISCOVERY` 3/3 OK, duração máx 14,0 s.
- **Antes → depois**: os 4 hosts saíram de média ~407–413 s (p50 400–403 s, p95 538–542 s) para **181–183 s** (p50 173–184 s, p95 203–207 s) — ganho de ~2,25× na resolução temporal dos gráficos, com amostras novas a cada ~3 min.
- Cadência confirmada no banco (`DeviceMetricSample`, intervalos): mesmos valores médios/p50/p95 (181,0–183,6 s / 173,4–184,3 s / 203,7–207,6 s).

### RX/TX, zeros e baselines

- **Baselines (contador rebaseado/descontinuidade): 0** nos 4 hosts na janela, contra 163 (SPO-6750) e 604 (MX204) nas 24 h anteriores; nenhum valor negativo, impossível ou truncado; zeros reais permanecem persistidos como zero (proporção equivalente à janela anterior).
- Média RX/TX na janela comparada com a **mesma hora do dia anterior** (evita o efeito do pico noturno sobre a média de 24 h):
  - F1A: 834,7/834,6 Mbps vs 815,2/816,1 Mbps (+2,4%);
  - NE40: 1.682,8/1.478,7 Mbps vs 1.624,9/1.426,8 Mbps (+3,6%);
  - SPO-6750: 1.764,4/1.694,3 Mbps vs 1.778,1/1.716,5 Mbps (−0,8%/−1,3%);
  - MX204: 942,6/942,5 Mbps vs 903,6/903,6 Mbps (+4,3%).
- Máximas pós-piloto dentro da ordem das máximas das 24 h anteriores (ex.: F1A 69,4 Gbps vs 64,3 Gbps; MX204 124,8 Gbps vs 135,6 Gbps; NE40 58,2 Gbps vs 66,5 Gbps). A checagem automática de saltos >50% e >100 Mbps apontou 2 interfaces: `Eth-Trunk3.3935` (NE40, 48,5 → 156,6 Mbps em enlace de 160 Gbps) e `et-0/0/2.3079` (MX204, 155,7 → 253,3 Mbps em enlace de 100 Gbps), dentro da capacidade e compatíveis com variação real de tráfego; nenhum pico artificial ou erro de taxa foi identificado.
- **Sem regressão de alarmes**: 0 alarmes novos nos hosts do piloto; total geral de alarmes novos na hora = 1 (igual à hora anterior, em `BHE-MQT-6730-MPLS-01`, fora do piloto); 0 ocorrências operacionais abertas nos hosts do piloto.

### Demais equipamentos (sequencial preservado)

- 14 equipamentos ativos fora da allowlist (o `BHE-VTA-6730-MPLS-02` já estava sem amostras antes do piloto), todos com amostra nos últimos 10 min e ~9–10 amostras na hora.
- Cadência sequencial durante o piloto: média 367,8 s, p50 360,2 s, p95 417,5 s, máx 440,2 s (antes ~396–413 s de média); a redução decorre apenas de o laço sequencial ter 4 hosts a menos, sem paralelismo adicional.

### Servidor, PostgreSQL e WAL

Monitor read-only a cada 60 s (59 amostras, `21:24:14–22:22:37 UTC`):

| Métrica | Resultado |
| --- | --- |
| RSS API | mín 496 MB, p50 994 MB, p95 1.060 MB, máx 1.080 MB, média 950 MB (baseline pré-restart ~1.041 MB) |
| CPU do processo API (`ps %CPU`) | p50 43,0%, p95 44,8%, máx 51,7% (de 1 core; ~11% dos 4 vCPUs) |
| Load average 1 min | p50 0,4; p95 1,0; máx 1,1 (4 vCPUs) |
| Memória disponível | mín 4.838 MB; p50 4.966 MB |
| Disco livre | mín 16,0 GB (76% → 79% usado; inclui o dump de backup de ~1,5 GB; baseline sem backup: 18 GB/76%) |
| WAL (`pg_ls_waldir`) | mín 160 MB, p50 240 MB, p95 416 MB, máx 480 MB (baseline 576 MB); LSN avançou 585 MB em ~60 min (~9,8 MB/min) |
| Tamanho do banco | +14,0 MB em 58,8 min → **~13,8 MB/h** |
| `InterfaceMetricSample` (partições) | +8,7 MB/h (~9,0 MB/h) |
| `InterfaceOpticalSample` / `DeviceMetricSample` | +0,38 MB / +0,04 MB no período |
| Conexões PostgreSQL | 31–33; 0 transações longas (>5 min); `SnmpHostLease` máx. 1 linha |
| Erros API nível ≥ 50 | 0 no período |
| Saúde | API 200, Web 200, MCP-VSI 200, Fast 200; todas as units ativas; `NRestarts=0` |
| Virtuais / dashboards / OLT | 31 virtuais ativas, 269 amostras de virtuais e 62 agregados horários na janela; 2 dashboards; OLT 76/64 |

### CPU dos equipamentos

Dados existentes no NetVision: somente `BHE-VTA-F1A-BGP-01` expõe `cpuPercent` (10,0% antes e 10,0% depois); os demais modelos do piloto não retornam CPU pelo profile atual. Não houve sinal de aumento de CPU nos dados disponíveis.

### Comparação com Zabbix/Grafana

A API Zabbix está configurada em `/opt/GMJ-NetVision/.env`, mas o token retornou `Not authorized` em `host.get` tanto em `AUTH_FIELD` quanto em `Bearer` (Zabbix 6.0.33 em `http://45.163.144.21/zabbix/api_jsonrpc.php`); não há configuração Grafana no servidor. A comparação direta com o Zabbix/Grafana não pôde ser concluída nesta janela. A validação foi feita contra as amostras brutas, cadência do banco, limites físicos das interfaces e comparação com a mesma hora do dia anterior; revalidar com credencial Zabbix válida quando disponível.

## Achado e correção durante a elevação para concorrência 4

Durante a primeira elevação para concorrência 4 (restart da API às `22:24:53 UTC`), a release anterior (`b84f98ab`) não liberava leases no encerramento: um lease de `OPTICAL` em voo de `BHE-VTA-F1A-BGP-01` permaneceu com TTL 600 s e causou 45 tarefas `SKIPPED` no host por ~86 s, até a remoção manual do lease do processo morto (PID 1153171).

Correção definitiva no commit `5cae1eff` (release `snmp-parallel-pilot-5cae1eff`):

- `ParallelSnmpPoller.stop()` invalida o fence, cancela sessões SNMP ativas e libera todos os leases do processo antes do shutdown;
- TTL padrão do lease reduzido de 600 s para **60 s** com heartbeat a cada **20 s** (recuperação após queda abrupta ≤ 60 s + retry de 5 s);
- renovação condicional só para lease vigente do próprio dono; persistência bloqueada quando o lease expira ou muda de dono.

Validação real: novo restart gracioso às `22:29:16 UTC` gerou **0 tarefas `SKIPPED`**, leases liberados e polling retomado imediatamente.

## Concorrência 4 — validação inicial

Após o restart de `22:29:16 UTC` com `SNMP_POLL_HOST_CONCURRENCY=4`:

- primeiro ciclo de POLL: os 4 hosts iniciaram juntos às `22:29:27.681 UTC`; duração 1,55 s (F1A), 2,48 s (SPO-6750), 3,12 s (NE40), 4,51 s (MX204), delay 1,24 s, todos `OK`;
- segundo ciclo: 4/4 `OK` (duração 1,05–4,51 s), 24/24 tarefas `OK` até `22:35 UTC`, 0 `SKIPPED`;
- serviços, API/Web/MCP-VSI/FAST 200, 31 virtuais ativas, banco 15,34 GB, WAL 160 MB, memória disponível 5,35 GB.

O piloto permaneceu ativo com concorrência 4 e allowlist de 4 hosts; a avaliação consolidada dessa configuração está na seção de encerramento antecipado abaixo. Não houve ampliação automática aos demais equipamentos.

## Equipamento preexistente sem coleta — `BHE-VTA-6730-MPLS-02`

- `hostId` `host-1572d1d5-275c-4ccb-b223-f52e82fcd9e4`, origem ZABBIX, SNMP v2c, credencial já existente; **0 interfaces, 0 amostras**, `lastPollingAt`/`lastSuccess` nulos.
- `DeviceSourceHealth` = `FAILED`, atualizado em `2026-12-17 22:37:15 UTC`, mensagem `Failed to discover interfaces: SNMP error connecting to 10.100.101.1`.
- Verificação read-only: ping do servidor para `10.100.101.1` com 100% de perda; `10.100.101.0` e `10.100.101.11` respondem ~0,5 ms; não há IP duplicado no cadastro.
- Conclusão: falha **preexistente** de conectividade/equipamento, anterior ao piloto; não é regressão do coletor paralelo. Nenhuma alteração de configuração/inventário foi feita.

## Monitoramento da janela de 24 h

- Monitoramento read-only ativo desde `2026-12-17 22:40:45 UTC` até `2026-12-18 22:40:45 UTC` em `/var/log/netvision-snmp-pilot-24h/`: `server.csv` (60 s: PID/RSS/CPU/load/memória/disco/WAL/tamanho do banco/leases/conexões/tamanhos de tabelas), `tasks.jsonl` (todos os `snmp_pilot_task` desde `22:29:16 UTC`, com backfill) e `api-errors.log` (level ≥ 50). Script: `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/monitor-24h.sh`.
- Releases ativas no período: `snmp-parallel-pilot-5cae1eff`; allowlist 4 hosts; concorrência 4; tráfego 180 s; TTL lease 60 s; 55 migrations; rollback e backup preservados.
- O monitor continua em execução até `2026-12-18 22:40:45 UTC`; a avaliação abaixo foi encerrada antecipadamente a pedido do responsável e usa o snapshot de `2026-12-18 12:27:31 UTC` (`tasks.jsonl` 3.086 tarefas / 941.983 bytes; `server.csv` 822 amostras / 112.717 bytes; `api-errors.log` 1 linha).

## Encerramento antecipado — avaliação consolidada (2026-12-18 12:27 UTC)

**Janela avaliada:** `2026-12-17 22:29:16 UTC` → `2026-12-18 12:27:31 UTC` (~13 h 58 min; `server.csv` cobre 13 h 47 min a partir de `22:40:45 UTC`). Release `snmp-parallel-pilot-5cae1eff` (PID API `1167245` constante), allowlist de 4 hosts, concorrência 4, tráfego 180 s, auxiliares 360 s, descoberta 3600 s, lease TTL 60 s/heartbeat 20 s, 55 migrations. **A allowlist não foi alterada.**

### Tarefas, erros, timeouts e skips

| Tipo | OK | Erro | Timeout | Skipped | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| POLL | 1090 | 1 | 0 | 0 | 1091 |
| OPTICAL | 549 | 0 | 0 | 0 | 549 |
| MPLS | 555 | 0 | 0 | 0 | 555 |
| PPP | 556 | 0 | 0 | 0 | 556 |
| BGP | 279 | 0 | 0 | 0 | 279 |
| DISCOVERY | 56 | 0 | 0 | 0 | 56 |
| **Total** | **3085** | **1** | **0** | **0** | **3086** |

- **99,97% OK no total; 99,91% OK em POLL**; 0 timeouts, 0 skips.
- **Único erro:** `VTA-MX204-BGP-01`, `POLL` iniciado em `2026-12-18 12:05:58 UTC`, duração 16,09 s, `failures=1`. Concorrente com warnings transitórios do PostgreSQL `there is no transaction in progress` em três conexões às `12:06:24 UTC` e com o aviso já recorrente `durable mitigation outbox failed` (4 ocorrências desde `2026-12-16`, não específico do piloto). As 604 interfaces dessa coleta foram persistidas (`timestamp` `12:06:02.951`); a coleta seguinte ocorreu 187 s depois e o próximo POLL do host foi `OK` (failures voltou a 0). **Não houve lacuna de dados.**

### Cadência real por equipamento

| Host | POLLs OK | Média | p50 | p95 | mín–máx | Gaps > 300 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SPO-EQUINIX-6750-MPLS-01 | 275 | 183,0 s | 183,2 s | 207,8 s | 155,1–224,9 s | 0 |
| BHE-VTA-F1A-BGP-01 | 274 | 184,2 s | 185,2 s | 207,4 s | 157,0–217,2 s | 0 |
| BHE-VTA-NE40-BRAS-01 | 273 | 184,3 s | 184,2 s | 208,4 s | 155,0–220,3 s | 0 |
| VTA-MX204-BGP-01 | 268 (+1 erro) | 187,0 s | 187,3 s | 209,0 s | 158,2–222,3 s | 0 |

- Valores de `tasks.jsonl` e `DeviceMetricSample` (banco) coincidem; **antes do piloto: 407–413 s médios** (ganho de ~2,2×). Nenhum intervalo de 5 minutos sem coleta nos 4 hosts; amostras de todas as interfaces em todos os ciclos (196/196, 140/140, 93/93, 604/604; 280.812 amostras no período).

### Duração do POLL e espera na fila (delay)

| Host | Duração p50 / p95 / máx | Delay p50 / p95 / máx |
| --- | --- | --- |
| SPO-EQUINIX-6750-MPLS-01 | 1,91 / 2,18 / 4,03 s | 0,50 / 9,82 / 19,68 s |
| BHE-VTA-F1A-BGP-01 | 1,10 / 1,75 / 8,12 s | 0,69 / 7,46 / 23,52 s |
| BHE-VTA-NE40-BRAS-01 | 2,13 / 3,72 / 5,76 s | 0,60 / 8,04 / 19,93 s |
| VTA-MX204-BGP-01 | 4,04 / 7,20 / 22,75 s | 0,58 / 10,34 / 20,89 s |

- Limites: POLL p95 ≤ 30 s; delay p95 ≤ 60 s; máximo ≤ 120 s — **atendidos**. Consolidado POLL: duração p95 4,68 s/máx 22,75 s; delay p95 9,36 s/máx 23,52 s.
- Auxiliares: `OPTICAL` p95 19,4 s/máx 24,73 s; `DISCOVERY` p95 24,23 s/máx 24,73 s; `MPLS` p95 2,94 s; `PPP` p95 0,89 s; `BGP` p95 1,00 s; delays máximos de 24,6 s (`OPTICAL`) a 32,8 s (`PPP`); **0 erros/timeouts** em todas as tarefas auxiliares.

### Sobreposição, leases e heartbeats

- Concorrência máxima observada: **4 tarefas e 4 POLL simultâneos**; **0 sobreposição por host** (0 pares sobrepostos), 0 `SKIPPED`, 0 coleta duplicada.
- `SnmpHostLease` no `server.csv`: 0 linhas em 681/822 amostras, 1 em 138, 2 em 2, 3 em 1 — **máximo 3 leases (≤ 4)**, sem duplicidade por host (`hostId` PK). O número baixo reflete a liberação imediata após cada tarefa curta.
- Sem warnings de perda/expiração de lease no journal (apenas o registro informativo do monitor); heartbeat de 20 s e TTL de 60 s ativos; a tarefa mais longa (24,73 s, `DISCOVERY`) atravessou o intervalo de heartbeat sem falha; `stop()` gracioso, cancelamento e fencing mantidos. Nenhum lease órfão.

### Servidor, PostgreSQL e WAL

| Métrica (822 amostras, 60 s) | Resultado | Limite | Situação |
| --- | --- | --- | --- |
| RSS da API | média 1.053 MB; p50 1.069 MB; p95 1.092 MB; máx 1.106 MB | p95 ≤ 1,5 GB; máx ≤ 1,8 GB | OK |
| CPU do processo API | média 40,3%; p50 40,4%; p95 40,8%; máx 42,4% | p95 ≤ 70% | OK |
| Load average 1 min | média 0,61; p50 0,35; p95 2,15; **máx 3,48** | ≤ 3,0 | **desvio pontual** (2 amostras em 00:16–00:18 UTC, ver observação) |
| Memória disponível | mín 4.641 MB; p50 4.827 MB | ≥ 1,5 GB | OK |
| Disco livre | mín 15,72 GB | ≥ 8 GB | OK |
| WAL (`pg_ls_waldir`) | p50 112 MB; p95 128 MB; máx 160 MB | ≤ 2 GB | OK |
| Conexões PostgreSQL | 31–35 | — | OK; 0 transações > 5 min |
| Tamanho do banco | 15 GB; **+226,9 MB em 13,78 h = 16,47 MB/h** | ≤ 100 MB/h | OK |
| `InterfaceMetricSample` | +158,7 MB = 11,52 MB/h | — | OK |
| `InterfaceMetricHourly` / `InterfaceOpticalSample` / `DeviceMetricSample` | +11,7 MB (0,85 MB/h) / +4,9 MB (0,35 MB/h) / +0,4 MB (0,03 MB/h) | — | OK |
| Erros API nível ≥ 50 no monitor | 0 novos (1 linha em `api-errors.log`, outbox pré-existente) | 0 | OK (ressalva do aviso recorrente) |
| Serviços | API 200, Web 200, MCP-VSI 200, FAST 200; units ativas; `NRestarts=0` | — | OK |

**Observação sobre o load1:** o pico de 3,48 (e 3,30 em 00:18 UTC) ocorreu em duas amostras isoladas no início da madrugada, coincidindo com a manutenção horária (`netvision-snmp-retention.service` às 00:18:03–00:18:20 UTC) e atividade do sistema; a CPU da API permaneceu em ~40,5% e não houve falha de coleta nessas amostras. Fica registrado como desvio pontual a monitorar na expansão; p95 de 2,15 e média de 0,61 ficaram dentro do limite.

### RX/TX, zeros e continuidade

- **0 negativos, 0 resets de contador** (`inOctets`/`outOctets`) nos 4 hosts em todo o período; **0 amostras acima de 120% da capacidade** da interface. No dia anterior, a mesma janela registrou 36/34 resets no SPO-6750 e 604 amostras negativas no MX204 — no piloto não houve nenhum.
- Proporção de zeros reais estável em relação à mesma janela do dia anterior: F1A 88,3% vs 88,2%; NE40 53,7% vs 53,6%; SPO-6750 80,6% vs 80,0%; MX204 17,3% vs 17,7% — zero real preservado, ausência de dados não virou zero.
- Tráfego médio por ciclo (soma das interfaces) 7,2%–13,9% acima da mesma janela do dia anterior, compatível com tráfego real e com a melhor resolução de picos (F1A 111,7 vs 104,2 Gbps RX; NE40 159,4 vs 148,7; SPO-6750 111,8 vs 99,5; MX204 381,5 vs 334,9); máximos por ciclo dentro da capacidade (F1A 232,7/244,0; NE40 326,5/286,6; SPO-6750 218,9/207,6; MX204 704,0/699,8 Gbps). **Sem regressão de RX/TX.**

### Alarmes, ocorrências, interface virtual e tarefas auxiliares

- **Alarmes:** 0 alarmes novos nos 4 hosts do piloto. **1 novo alarme fora do piloto**: `BHE-MQT-6730-MPLS-01`, `INTERFACE_ERRORS` MAJOR em `2026-12-18 10:26:51 UTC` (`Eth-Trunk3` RX errors 13,4/min, limite 10/min) — host do coletor sequencial, não relacionado ao piloto. Havia 20 alarmes abertos pré-existentes; total aberto agora 21. Nenhuma mitigação ativa (`BgpMitigationRuntime`: 17 `DISABLED`, 25 `NORMAL`; 0 `MitigationAutomationRecord` nas últimas 24 h).
- **Ocorrências:** apenas `DISCARDS` (2 no `SPO-EQUINIX-6750-MPLS-01`, 0 nos demais hosts do piloto; distribuição habitual fora do piloto).
- **Interfaces virtuais:** **31 ativas / 4 arquivadas**, todas `READY`, último sucesso `12:29:19 UTC`; 4.077 amostras desde o início, 465 agregados horários, última amostra de virtual `12:22:50 UTC` (cadência ~380 s preservada). Dashboards `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis; OLT X15 76/64 preservados.
- **Auxiliares:** `OPTICAL` 549 OK (F1A 810 amostras, NE40 280, SPO-6750 5.762; MX204 sem linhas ópticas no perfil atual); `BGP` 279 OK (F1A 6.768 amostras/48 peers; MX204 11.178/81; NE40/SPO sem BGP habilitado); `MPLS` 555 OK (SPO-6750 suportado: 19 VSI/18 AC atualizados; F1A/NE40/MX204 sem MPLS suportado — condição preexistente); `PPP` 556 OK (NE40 22.919 online `SNMP_HUAWEI` atualizado `12:26:02 UTC`; F1A/MX204 com 0); `DISCOVERY` 56 OK.

### Demais equipamentos e serviços

- 14 hosts SNMP ativos fora da allowlist continuam no coletor sequencial: média ~375 s, p95 407–442 s, máx 445 s, **0 gaps > 600 s**, todos com amostras recentes; a cadência melhorou em relação a ~407–413 s apenas porque o laço sequencial passou a ter 4 hosts a menos.
- `BHE-VTA-6730-MPLS-02` (`host-1572d1d5-275c-4ccb-b223-f52e82fcd9e4`) permanece `FAILED` (conectividade a `10.100.101.1`; 0 interfaces/0 amostras) — falha preexistente, sem alteração.
- 18 de 19 hosts SNMP estão `CONNECTED`; API, Web, Fast Observer, MCP, MCP-VSI, MCP read-only, PostgreSQL e Nginx ativos com `NRestarts=0`; nenhuma alteração em equipamentos ou outras operadoras.

### Parecer

- **GO para expansão progressiva em lotes de 4**, mantendo concorrência máxima de **4 workers**, cadência de **180 s**, allowlist explícita, leases/fencing, monitoramento de recursos e rollback imediato.
- **Ressalvas registradas (não bloqueiam o GO):** (1) 1 erro de POLL em 1.091 (0,09%) no MX204 em `12:05:58–12:06:24 UTC`, coincidente com warnings transitórios do PostgreSQL e com o mesmo padrão do evento de outbox de `2026-12-16`, sem perda de dados e com recuperação imediata; (2) load1 máximo de 3,48 em duas amostras isoladas às `00:16–00:18 UTC` (limite 3,0), p95 2,15/média 0,61, sem impacto em CPU/RAM/coletas; (3) comparação Zabbix/Grafana continua pendente de credencial válida; (4) a avaliação cobre ~13 h 58 min (encerramento antecipado autorizado), não as 24 h completas.
- **NO-GO** para ampliar automaticamente a allowlist, remover a allowlist, elevar a concorrência acima de 4, ativar a flag no `.env` padrão ou alterar a cadência sem nova aprovação.

## Plano de expansão progressiva — lotes de 4 (referência; executado parcialmente em 18/12)

**Execução real em 18/12/2026:** o Lote 1 foi aplicado e homologado; o Lote 2 foi aplicado, falhou por incidente de conectividade SNMP/rede e foi revertido; **Lotes 3 e 4 não foram aplicados**. A allowlist atual tem **8 hosts** (4 do piloto + Lote 1). O plano original abaixo permanece como referência de composição dos lotes e procedimento; os resultados e o incidente estão nas seções seguintes.

| Lote | Equipamentos (hostId) | Interfaces (inventário) | Justificativa |
| --- | --- | ---: | --- |
| **1** | `IIE-VSR-X15-OLT-01` (`host-deddf2ed-8676-4e03-a34d-182ae0a28d1c`), `NE8-IXBR` (`host-1ffa8377-aa93-4e0f-aeb7-3a0c2c6884c3`), `RNS-UAY-6720-MPLS-01` (`host-9fc0de13-3f66-47e1-975e-da4d00ea00a5`), `BHE-VTA-S6750-MPLS-01` (`host-f995bc3c-1ffa-4f1b-adf5-ffb0578528b4`) | 76 + 37 + 42 + 286 = **441** | Todos sem alarme aberto; cobre a OLT X15 validada com BIGINT/GPON (76/64), um NE8000 com BGP, um 6720 e um S6750; porte moderado |
| **2** | `BHE-VTA-6730-MPLS-01` (`host-fd85f870-8f1c-4ff8-9b3c-e8077b10cf3c`), `BHE-VTA-6730-MPLS-03` (`host-22ee80f0-bd4d-42e6-aa48-8823ecec2640`), `IIE-VSR-6730-MPLS-01` (`host-17341ed0-2785-475f-8ec6-e4efd843cd69`), `RNS-FLOR-6730-MPLS-01` (`host-feb52fc5-2ddc-41f3-b3d0-69f9eb177a90`) | 395 + 191 + 178 + 115 = **879** | Todos sem alarme aberto; lote mais pesado em interfaces, aplicado somente após o lote 1 estável |
| **3** | `CEM-CEASA-6730-MPLS-01` (`host-231a1257-59fa-4b37-8e21-40dce8467364`), `CEM-CEN-6730-MPLS-01` (`host-d9061db8-e177-455b-bd38-e9ef7f0d007b`), `SBA-GEN-6730-MPLS-01` (`host-3099dfc6-dc99-4865-9df4-c6399ebb6ad6`), `BHE-LIKEE-6730-MPLS-01` (`host-57c13918-ec93-4421-9163-54b698751bde`) | 170 + 138 + 120 + 141 = **569** | Alarmes ópticos antigos (out) e ocorrências de descarte, sem mitigação ativa; observar após os lotes 1–2 |
| **4** | `SPO-EQUINIX-6730-MPLS-01` (`host-a28518f8-7ad8-4b74-95b8-69fdcd292da6`), `BHE-MQT-6730-MPLS-01` (`host-03936cbb-85a0-4ab8-9ec9-97424d3cd9f4`) | 76 + 89 = **165** | `BHE-MQT`: alarme novo de `18/12 10:26 UTC` encerrou automaticamente às 13:02:06 UTC; `SPO-6730` tem 2 alarmes antigos de interface down; fecha os 14 hosts ativos. **Não aplicado nesta etapa** |
| Fora | `BHE-VTA-6730-MPLS-02` (`host-1572d1d5-275c-4ccb-b223-f52e82fcd9e4`) | 0 | `FAILED` por conectividade a `10.100.101.1`; incluir somente após restabelecer e validar descoberta/coleta |

**Procedimento por lote (somente com autorização):**

1. Preflight: estado de serviços, banco (55 migrations), `SnmpHostLease`, BGP runtime, alarmes/incidentes, espaço/WAL, allowlist atual; backup dos drop-ins/env; confirmar release `snmp-parallel-pilot-5cae1eff`.
2. Adicionar somente os 4 hostIds do lote a `SNMP_POLL_HOST_ALLOWLIST` em `/etc/netvision-snmp-pilot/pilot.env`, mantendo `SNMP_POLL_PARALLEL_ENABLED=true`, `SNMP_POLL_HOST_CONCURRENCY=4`, `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS=180`, `SNMP_POLL_AUX_INTERVAL_SECONDS=360`, `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS=3600`, `SNMP_POLL_LEASE_ENABLED=true`, `SNMP_POLL_LEASE_TTL_SECONDS=60`, `SNMP_POLL_LEASE_RETRY_SECONDS=5`, jitter 15% e `SNMP_POLL_HOST_TIMEOUT_MS=90000`.
3. Reiniciar apenas `netvision-api` na janela e reiniciar/validar `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi`, `netvision-mcp-readonly`; confirmar `/health`, Web, MCP-VSI, Fast, PostgreSQL.
4. Monitorar no mínimo 60 min por lote (e manter acompanhamento até 24 h): cadência 160–200 s médios/p95 ≤ 230 s; POLL/auxiliares sem erros/timeouts/skips; 0 sobreposição/duplicidade; leases ≤ 4; CPU/RAM/disco/WAL/banco dentro dos limites; 31 virtuais/OLT/dashboards; alarmes sem regressão; RX/TX sem resets/negativos.
5. Avançar ao lote seguinte somente se os critérios forem atendidos e houver nova autorização. **Rollback de lote:** remover os hostIds do lote da allowlist (ou `patch-snmp-pilot.sh rollback`/`disable`) e reiniciar a API + dependentes; leases dos hosts removidos expiram em ≤ 60 s ou são liberados no shutdown gracioso; sem DDL e sem perda de histórico. Não alterar concorrência acima de 4 nem o default do código (`SNMP_POLL_PARALLEL_ENABLED=false`).

## Execução do Lote 1 — aplicado e homologado (2026-12-18 12:57:46–13:58:10 UTC)

- **Aplicação:** `pilot.env.batch1` (8 hosts: 4 do piloto + `IIE-VSR-X15-OLT-01`, `NE8-IXBR`, `RNS-UAY-6720-MPLS-01`, `BHE-VTA-S6750-MPLS-01`); somente allowlist alterada, mesmos parâmetros do piloto; API restart + validação (API/Web/MCP-VSI/Fast 200; unidades ativas; 55 migrations; 31 virtuais; 2 dashboards; OLT 76/64).
- **Tarefas:** **439/439 OK** — POLL 159, OPTICAL 80, MPLS 80, PPP 81, DISCOVERY 8, BGP 30; 0 erros/timeouts/skips; concorrência máxima 4; 0 sobreposição; 0 POLL duplicado <45 s; lease máximo 4.
- **Cadência POLL (início-a-início, 60 min):**

| Host | POLLs | Média (s) | p50 (s) | p95 (s) | Máx (s) | Duração p95 (ms) | Delay p95 (ms) | Gaps >240 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BHE-VTA-F1A-BGP-01` | 19 | 192,11 | 192,33 | 219,83 | 222,15 | 1.794 | 14.570 | 0 |
| `BHE-VTA-NE40-BRAS-01` | 20 | 188,22 | 184,53 | 212,50 | 214,34 | 3.420 | 11.589 | 0 |
| `BHE-VTA-S6750-MPLS-01` | 20 | 189,48 | 192,14 | 207,23 | 207,31 | 2.793 | 13.868 | 0 |
| `IIE-VSR-X15-OLT-01` | 18 | **200,88** | 199,42 | 223,76 | 225,22 | 19.498 | 3.025 | 0 |
| `NE8-IXBR` | 20 | 184,97 | 189,17 | 206,52 | 207,24 | 831 | 17.391 | 0 |
| `RNS-UAY-6720-MPLS-01` | 20 | 188,98 | 195,98 | 209,37 | 216,85 | 1.493 | 18.048 | 0 |
| `SPO-EQUINIX-6750-MPLS-01` | 20 | 187,89 | 185,13 | 216,05 | 216,07 | 2.277 | 16.273 | 0 |
| `VTA-MX204-BGP-01` | 19 | 192,92 | 194,89 | 211,59 | 213,19 | 6.922 | 17.854 | 0 |

- **Ressalva OLT X15:** média **200,88 s** (+0,88 s sobre o teto interno de 200 s), explicada pela duração média do POLL de **18,79 s** (o agendador define o próximo vencimento após o término + 180 s ±15%); p95 223,76 s ≤ 230 s, máx 225,22 s, 0 gaps > 240 s, sem impacto operacional. Registrada sem flexibilizar os demais critérios.
- **Recursos (60 amostras):** API RSS p95 1.042 MB/máx 1.050 MB; `api_cpu` média 50,3%/p95 55,4%/máx 72,4% (média de vida do processo pós-restart); load1 média 0,60/p95 1,16/máx 1,57 (0 amostras >3); memória disponível mín 4.791 MB; disco mín 15,68 GB; WAL 112 MB; lease máx 4; conexões PG máx 34; banco +22,4 MB/60 min = **22,61 MB/h** (`InterfaceMetricSample` +18,27 MB/h); 0 transações longas; 0 erros level ≥ 50; API sem restart dentro da janela.
- **RX/TX e auxiliares:** 0 negativos, 0 resets, 0 >100%/120% de capacidade nos 8 hosts; proporções de zero reais estáveis (ex.: F1A 88,3%, NE40 53,9%, S6750 78,4%, SPO-6750 80,6%, MX204 17,3%); OLT 76 interfaces/64 ifIndex altos/64 GPON preservados, 60 interfaces com amostras na janela (48 GPON ativas + 12 outras; 16 GPON `DISABLED` sem histórico de amostra, condição preexistente). OPTICAL/MPLS/PPP/BGP/DISCOVERY todos OK; BGP F1A 45/NE8 32/MX204 70 peers `ESTABLISHED`; MPLS suportado e atualizado em S6750/RNS-UAY/SPO-6750; PPP NE40 22.917 online atualizado; 0 alarmes novos (o alarme `BHE-MQT` de 10:26 encerrou automaticamente às 13:02:06 UTC).
- **Manutenção horária:** `netvision-snmp-retention.service` em 13:17:24–13:17:41 UTC (17 s, `outcome=ok`, sem partições novas); load1 subiu de ~0,85 para máx 1,57 e voltou, sem erros/timeouts nas coletas.
- **Gráficos/virtuais:** 31 ativas/READY; 259 amostras de virtual na janela; 0 qualidade inválida, 0 `memberCount=0`, 0 `rx=tx=0`; `CLIENTES` v30 e `UPLINKS BGP` v4 preservados; rotas de dashboards/virtuais respondem 401 sem autenticação (presentes e protegidas). Validador independente (`validate_virtuals.py`) conferiu **262/262 amostras** do intervalo contra a soma exata dos membros com `HOLD_WITHIN_CADENCE`: 0 divergências, 0 lacunas >1,6× cadência, 0 zeros artificiais, 0 revisões com membro duplicado. **Limitação observada:** `cadenceSeconds` AUTO permaneceu 378–392 s (não recalcula automaticamente quando os membros aceleram; ver [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md)).
- **Sequenciais:** os 10 hosts ativos restantes continuaram coletando (~194–200 s médios na amostragem de dispositivo, pois o laço sequencial ficou com menos hosts); `BHE-VTA-6730-MPLS-02` seguiu `FAILED` sem amostras.
- **Parecer do Lote 1:** **PASS/GO**, com a ressalva de cadência da OLT registrada.

## Incidente do Lote 2 — falha, rollback, recuperação e diagnóstico (2026-12-18 13:59:24–16:31 UTC)

- **Aplicação:** 13:59:24 UTC, `pilot.env.batch2` (12 hosts; + `BHE-VTA-6730-MPLS-01`, `BHE-VTA-6730-MPLS-03`, `IIE-VSR-6730-MPLS-01`, `RNS-FLOR-6730-MPLS-01`); API restart e validação OK; primeiros ~40 min estáveis.
- **Início da falha:** ~**14:38:55 UTC**; primeira falha registrada às 14:40:25 UTC. A partir daí, tarefas POLL/auxiliares de todos os hosts (inclusive pilotos/Lote 1, hosts sequenciais e Fast Observer em processo separado) passaram a levar 20–80 s e falhar/timeout; `DeviceSourceHealth` SNMP chegou a **11 hosts FAILED**; Fast Observer `/health` retornou **503** com `lastError=SNMP_ERROR`; 31 virtuais ficaram **`DEGRADED`**; amostras de interface durante as interrupções tiveram sentinelas baseline (`-1`) e valores anômalos em RNS-FLOR/IIE-VSR-6730.
- **Resultado da janela 13:59:24–14:59:45 UTC (12 hosts):** **561 tarefas — 526 OK, 28 ERROR, 7 TIMEOUT** (35 falhas, 6,2%). Timeouts de 90 s: `BHE-VTA-6730-MPLS-03` POLL (14:40:25), `BHE-VTA-F1A-BGP-01` DISCOVERY (14:40:25 e 14:58:04), `BHE-VTA-6730-MPLS-01` MPLS (14:45:04 e 14:53:05), `BHE-VTA-6730-MPLS-03` MPLS (14:48:22), `IIE-VSR-6730-MPLS-01` MPLS (14:53:05). Cadência POLL média por host: **197,85–224,04 s** (5 hosts >200 s; 3 com gaps >300 s; p95 287,5–413,3 s); delays até 203 s. Recursos do servidor ficaram **normais**: RSS p95 969 MB/máx 992 MB, load1 p95 1,20/máx 1,45, CPU ociosa ~95%, NIC sem erros/drops, UDP sem `RcvbufErrors`, conntrack 1.941/262.144, PostgreSQL sem ERROR/FATAL/lock, WAL 112 MB, banco +20,0 MB/h.
- **Evidências de rede (15:00–15:21 UTC):** gateway 172.20.0.1 0% perda (RTT 0,9–11,4 ms), porém ICMP aos equipamentos com 5–30% de perda e handshakes TCP com falhas/picos de ~1 s (ex.: 45.163.144.1:2222, 10.100.101.255:2222, 10.100.101.14:2222, 172.16.214.14:22); hosts sequenciais e Fast Observer também falharam, indicando degradação do caminho de rede/gestão SNMP e não causa restrita ao código/config do Lote 2. Causa raiz externa ainda **não confirmada**; nenhum equipamento, firewall ou configuração de rede foi alterado pelo NetVision.
- **Rollback:** **15:04:26 UTC** — `rollback-batch.sh rollback-batch 2` restaurou `pilot.env.batch1` (8 hosts; Lote 1 preservado). A API apresentou **8 inicializações falhas** por `onReady hook timed out` (start inicial + 7 restarts, 15:04:30–15:06:32) e subiu em **15:07:02 UTC** no restart #8 (`NRestarts=8`); `netvision-mcp-vsi.socket`/`netvision-mcp-vsi` (PartOf da API, `StartLimitBurst=5`) entraram em `start-limit-hit` e exigiram `systemctl reset-failed` + start manual; após isso todas as unidades ficaram ativas e API/Web/MCP-VSI responderam 200; o Fast Observer ficou 503 (`SNMP_ERROR`) enquanto houve falhas SNMP. O script de rollback foi endurecido com `reset-failed` antes do start e espera de health de 240 s. `expansion-batches.tsv` registra Lote 1 PASS, Lote 2 FAIL e `2_rollback`.
- **Estado pós-rollback (15:21 UTC) e snapshot intermediário (15:26:42 UTC):** recuperação **parcial** — 14 hosts SNMP `CONNECTED`/5 `FAILED` (incluindo `BHE-VTA-S6750-MPLS-01` e `VTA-MX204-BGP-01` na allowlist), POLLs OK mas ainda com **22–90 s** (vs 1–5 s antes do incidente), 31 virtuais ainda `DEGRADED`, Fast Observer `/health` 503 (`SNMP_ERROR`); API estável em `NRestarts=8`, sem novos restarts; todas as unidades `active`. **Nenhum Lote 3/4 foi aplicado.**
- **Recuperação e estado em 16:31 UTC:** conectividade normalizada às **~15:47 UTC** (últimos erros SNMP ~15:47:04–15:47:11; normalização plena até 15:50). Estado verificado em leitura: **18 hosts SNMP `CONNECTED`/1 `FAILED` preexistente** (`BHE-VTA-6730-MPLS-02`), **31 virtuais `READY`**, Fast Observer 200/`healthy=true` (`failures=272` congelado), API 200 com `NRestarts=8` estável, **294/294 tarefas OK desde 15:50**; ping 18/18 hosts 0% perda (RTT médio 0,36–7,75 ms) e gateway 20/20 0% perda. Cadência pós-recuperação 175,4–205,3 s.
- **Diagnóstico (somente leitura, 16:31 UTC):** relatório completo em [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md). Causas confirmadas: fallback silencioso de contadores 64→32 bits (origem da amostra de **49.152 Gbps** do RNS-FLOR em 14:54:10; 25 polls/11 hosts/3.131 linhas; 47 amostras inválidas usáveis, 3 impossíveis; **201 buckets `InterfaceMetricHourly`** contaminados; virtuais sem contaminação direta, 19 a revalidar); `onReady` da API dependente de `rehydrateSnapshots()`/`lifecycle.reconcile()` (SSH/descoberta; configuração efetiva `MITIGATION_AUTO_LIFECYCLE_ENABLED=1`); coletor legado acelerado para **60–112 s** nos 6 hosts fora da allowlist e sem timeout por host; Fast poller da API (5 s) + Fast Observer dedicado (10 s) duplicados sobre F1A sem lease comum; `AUTO` de virtuais sem recálculo periódico. Causa da degradação de rede além do gateway **não confirmada** (hipótese líder: caminho compartilhado de gerenciamento/trânsito; servidor sem saturação — `ens18` 35–76 pps/<0,2 Mbps, UDP sem erros, PG sem erros/locks). **Correções P0/P1 e correção de histórico propostas no relatório; nenhuma executada — aguardam aprovação.**
- **Parecer:** **NO-GO para o Lote 2 e para ampliar a allowlist**; expansão **interrompida** e Lote 2 **revertido**. Retomar somente após implementação/validação das correções P0, correção do histórico contaminado (com backup/aprovação), confirmação da causa de rede e nova autorização explícita; não flexibilizar critérios.

## Rollback por lote (procedimento usado)

- Artefatos: `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/` — `pilot.env.batch0..4` (allowlist cumulativa 4/8/12/16/18), `pilot.env.applied-*`/cópia de drop-in, `rollback-batch.sh` (`status` | `rollback-batch N`) e `README-rollback.txt`.
- `rollback-batch.sh rollback-batch N` restaura `pilot.env.batch(N-1)` (modo 600), executa `daemon-reload`, reinicia `netvision-api`, aguarda `/health` por até 240 s, faz `reset-failed`/start de `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi`, `netvision-mcp-readonly` e valida health/unidades. Sem DDL, sem perda de histórico; leases expiram em ≤60 s ou são liberados no shutdown gracioso.
- Em caso de novo incidente de inicialização da API, verificar `journalctl -u netvision-api`, aguardar o `NRestarts` estabilizar e então `systemctl reset-failed` + start das unidades MCP/Fast; não apagar leases/histórico. **Causa conhecida (corrigida e publicada em 18/12 — ver abaixo):** o hook `onReady` aguardava descoberta SSH; a inicialização foi desacoplada/assíncrona, mas durante degradação de rede ainda se deve evitar restarts desnecessários e consultar [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) §4.

## Correções P0/P1 — implementação local, publicação e homologação real (2026-12-18)

- **Commits:** `b15b7701` (contadores/proveniência/capacidade + migration aditiva), `507fb518` (startup/readiness), `bccf0539` (governador global, agendamento planejado, coletor legado, deduplicação Fast Observer), `49d128b3` (AUTO de virtuais), `9125efa8` (recuperação com dry-run). Detalhes em [`CORRECOES_SNMP_P0_P1_20261218.md`](./CORRECOES_SNMP_P0_P1_20261218.md).
- **Homologação local:** API completa 350 arquivos/5.388 testes passaram (132 skipped), direcionados SNMP/startup/Fast/virtuais/recuperação 166 passaram/1 skipped, segurança 25/25, shared 353, Web direcionado 9; typechecks e build OK. Testes PostgreSQL/laboratório permanecem skipped sem ambiente.
- **Dry-run read-only da recuperação (17:56 UTC):** 25 polls/3.179 fallback (3.131 não-sentinela + 48 sentinelas), 659 pós-fallback (612 baselines + 47 inválidas), 3.838 candidatos/1.812 buckets (937 mudariam) e 19 nomes de virtuais afetadas (18 ativas + MUVVI arquivada; 0 contaminação). O escopo 201/178 do diagnóstico não foi reproduzido por critério determinístico único; ver [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md). **Nenhuma escrita/migration/deploy foi executada; `--apply` exige aprovação e migration aplicada.**
- **Publicação (18:47–18:48 UTC):** correções P0/P1 publicadas na IMPLANTAR — API `snmp-counter-integrity-c71fd0e1`, Fast Observer `rc-c71fd0e1…`, migration `20261218120000_snmp_counter_integrity` aplicada às 18:47:11 UTC, governador compartilhado `/run/netvision-snmp/governor-budget.json` (`0660`, grupo `netvision-snmp`), backup verificado e rollback individual em `/opt/netvision-auto-activate/rollback/snmp-p0-p1-c71fd0e1/`. Homologação real de 60 min (19:07:16–20:07:16 UTC) concluída com parecer **GO**: 437/437 tarefas OK, cadência média 177,0–180,8 s (0 lacunas >300 s/sobreposições/duplicatas), 58.634 amostras 100% Counter64/HC (0 >1 Tbps), governador 3,42 req/s médios/máx. 8 reservas, Fast Observer saudável com espelho 50→1.125 hits e 0 novos fallbacks, 31/31 virtuais READY a 180 s (558/558 amostras validadas) e dashboards preservados; evidências e parecer em [`PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md).
- **Parecer de expansão permanece:** **NO-GO** para ampliar allowlist/Lote 2 enquanto a correção histórica (`--apply`, dry-run pós-migration pendente de aprovação) e a confirmação da causa de rede não forem aprovadas; allowlist permanece em **8 hosts** e Lotes 3–4 não aplicados. A coleta seletiva de 60 s continua **não implementada**. Precedência `EnvironmentFile` × `Environment` documentada em [`CONFIGURACAO_SYSTEMD_ENV.md`](./CONFIGURACAO_SYSTEMD_ENV.md).

## Evidências

- Remotas: `/var/backups/netvision/20261217T211358Z-pre-snmp-pilot.*`, `/var/log/netvision-snmp-pilot-24h/{server.csv,tasks.jsonl,api-errors.log}` (snapshot de avaliação em 2026-12-18 12:27 UTC: 822/3.086/1 linhas), `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/`, `/etc/netvision-snmp-pilot/pilot.env`.
- Expansão 18/12: `/var/log/netvision-snmp-pilot-24h/{expansion-before.txt,expansion-batch1-eval.json,expansion-batch1-report.txt,expansion-batch2-eval.json,expansion-batch2-report.txt,expansion-incident-batch2.txt,expansion-batches.tsv,expansion-final-state.txt,virtual-validation-20261218T125746Z.json}`; `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/`; pacote `/var/backups/netvision/20261218-snmp-expansion-evidence.tar.gz` (SHA-256 `f1c161f5a6ea795511f5d34574ef373b07c08e9b634776b916b72a313c0a8ce8`, `.sha256` ao lado).
- Locais (`C:\projetos\_virtual-publish`): `snmp-pilot-baseline-server.txt`, `snmp-pilot-check.log`, `snmp-pilot-backup.log`, `snmp-pilot-publish.log`, `snmp-pilot-tasks-60m.jsonl`, `snmp-pilot-analysis-60m.json`, `snmp-pilot-monitor.csv`, `snmp-pilot-sql-60m.txt`, `snmp-pilot-health-60m.txt`, `snmp-pilot-set-concurrency-4.log`, `snmp-pilot-graceful-restart-test.log`, `snmp-pilot-activate-r3.log`, `snmp-pilot-final-test-api.log`.
- A avaliação consolidada usou diretamente os arquivos remotos `/var/log/netvision-snmp-pilot-24h/{server.csv,tasks.jsonl,api-errors.log}` (snapshot de leitura em 2026-12-18 12:27 UTC, não persistido no Git); as consultas SQL foram estritamente somente leitura (`default_transaction_read_only=on`).
- Diagnóstico do incidente (16:31 UTC): [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) — consultas SQL somente leitura, `journalctl`, `sar`, `/proc/<pid>/environ` (apenas chaves não sensíveis), `ip`, `ss`, `ping`/`traceroute`; nenhum arquivo foi criado/alterado em produção nesta etapa. O pacote `20261218-snmp-expansion-evidence.tar.gz` permanece preservado e não contém o relatório de diagnóstico (que está versionado neste repositório).

## Continuidade 2026-12-18 — recuperação aplicada, diagnóstico de rede e tentativa do Lote 2

**Escopo:** continuidade autorizada após a publicação/homologação P0/P1, exclusivamente na IMPLANTAR. A API ativa passou a ser a release `snmp-metric-separation-55d8cb3b` e a retenção `55d8cb3b2856f13cc450d1af5e521933335aeaec` (seção §4 de [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md)); a allowlist inicial e final desta etapa foi a do Lote 1 (**8 hosts**), concorrência 4, tráfego 180 s, auxiliares 360 s, descoberta 3600 s, governador 12 req/s/rajada 24/8 em voo/2 por host e leases 60 s. Nenhum equipamento, outra operadora, AION/HERMES, política de automação ou coleta de 60 s foi alterado.

### 1. Fase 1 — recuperação histórica (executada)

- **Parecer:** **GO de execução** — backup direcionado verificado, `--apply` transacional, quarentena aditiva, preservação integral de erros/descartes e prova de idempotência. Detalhes, classificação e evidências em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4.
- **Resultado:** **3.838 linhas quarentenadas** (3.131 fallback + 48 sentinelas + 612 baselines pós-fallback + 47 inválidas), **1.812 buckets** preservados em `InterfaceMetricHourlyBackup`, **937 buckets** com estatística de tráfego alterada (937 `sampleCount`, 166 taxas), **0 buckets de erros/descartes alterados** (21 linhas/95 buckets não nulos preservados), 2 `SnmpRecoveryRun` (apply `57748342-…` e idempotência `bd5a166d-…`). Máximo visível no incidente: **169,22 Gbps** (0 >1 Tbps; 0 >110 % de `speedBps`); originais brutos byte-idênticos ao backup; virtuals 271/274 na janela observada (3 diferenças pequenas) e 1.147/1.147 na janela recente; 31/31 virtuais READY a 180 s; dashboards inalterados.
- **Código:** commits `55d8cb3b` (separação de validade de tráfego × erros/descartes em agregação/gráficos/recuperação) e `6f4247b8` (lock `::text` e upsert com tolerância `driftExpr`); testes API 350 arquivos/5.399 passaram (132 skipped por ausência de PostgreSQL/laboratório), typecheck 0 erros.
- **Evidências:** `/var/backups/netvision/20261218-snmp-recovery-expansion/{backup-*,apply-result.json,apply-idempotence-result.json,dryrun-*,post-recovery-integrity.txt,virtual-validation-*-post-recovery*.txt,pre-separation-deploy/}`.

### 2. Fase 2 — diagnóstico da rede de gerenciamento (somente leitura, 21:56 UTC)

- **Conectividade:** 30 pings por alvo em gateway (`172.20.0.1`), hops intermediários (`172.16.0.249`, `172.16.0.5`, `10.200.200.253`) e 18 hosts SNMP acessíveis: **0 % de perda** em todos; RTT médio ~0,27–7,64 ms (OLT X15 4,10 ms; MX204 1,23 ms; SPO-EQUINIX ~7,64 ms), jitter baixo. A única perda de 100 % foi `BHE-VTA-6730-MPLS-02` (`10.100.101.1`), condição preexistente. NIC `ens18` com 0 erros; UDP `InErrors=0`.
- **Rota:** gateway `172.20.0.1` → `172.16.0.249` → `172.16.0.5` → `10.200.200.253` → `10.100.100.6` → `10.100.100.34` → `10.100.100.106` → RNS-FLOR (`10.100.101.6`), 8 saltos; nenhum salto adicional observado.
- **Estado operacional:** `DeviceSourceHealth` SNMP **18 CONNECTED / 1 FAILED (preexistente) / 3 DISABLED**; logs de falha SNMP desde 20:07 UTC apenas do `BHE-VTA-6730-MPLS-02` (16 linhas); API/observer saudáveis; governador sem erro; 4 leases; load ~0,9–1,5; RAM ~5,1 GB livre; disco ~14,35 GB livres; CPU exposta pelos equipamentos 4–23 % (demais não expõem CPU no perfil).
- **Conclusão:** rede atual estável, sem indicador de instabilidade que impedisse prosseguir com monitoramento e rollback prontos. **A causa raiz do incidente de 18/12 permanece não confirmada** — não há acesso a logs/CPU/CoPP dos saltos intermediários nem a CPU de todos os equipamentos; não se assume causa externa sem evidência.
- **Evidências:** `network-probes-20261218T215614Z.txt` e `network-stability-phase2.txt` em `/var/backups/netvision/20261218-snmp-recovery-expansion/`.

### 3. Fase 3/4 — tentativa do Lote 2 (12 hosts): aplicação, 60 min e parecer

- **Aplicação:** `pilot.env.batch2` instalado em `2026-12-18T22:03:08Z` (4 novos hosts: `BHE-VTA-6730-MPLS-01`, `BHE-VTA-6730-MPLS-03`, `IIE-VSR-6730-MPLS-01`, `RNS-FLOR-6730-MPLS-01`; allowlist 12; `BHE-VTA-6730-MPLS-02` fora). API `/ready` `ready` em `22:03:18Z`; estabilização de 120 s e início da janela oficial em **`2026-12-18T22:05:23Z`**; monitor de 61 min (367 amostras, 22:05:24–23:06:24 UTC) e amostrador do governador a cada 200 ms (18.140 amostras).
- **Janela homologada:** `22:05:23Z–23:05:23Z` (60 min). Avaliador existente (`eval_window.py` sem `--write`, saída própria em `eval-60min.json`; não sobrescreveu evidências antigas), validador de virtuais e monitor próprio em `/var/backups/netvision/20261218-snmp-recovery-expansion/lote2/`.

#### 3.1 Tarefas, concorrência e cadência real

- **Tarefas:** **642/642 OK (100 %)**, 0 ERROR, 0 TIMEOUT, 0 SKIPPED — POLL 240, PPP 121, MPLS 120, OPTICAL 119, DISCOVERY 12, BGP 30. Concorrência máxima **4** (limite), **0 sobreposição** por host, **0 POLL duplicado <45 s**, leases máx. 4; 0 erros de API level ≥50 no journal.
- **Cadência POLL início-a-início (60 min):**

| Host | POLLs | Média (s) | p50 (s) | p95 (s) | Máx (s) | Gaps >240 s | Duração p95 (ms) | Delay p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BHE-VTA-6730-MPLS-01` | 20 | 178,57 | 181,92 | 213,29 | 222,35 | 0 | 7.641 | 25.551 |
| `BHE-VTA-6730-MPLS-03` | 20 | 181,57 | 173,13 | **239,07** | **247,15** | 1 | 5.258 | 11.178 |
| `BHE-VTA-F1A-BGP-01` | 20 | 180,58 | 182,43 | 217,32 | 234,15 | 0 | 5.622 | 21.196 |
| `BHE-VTA-NE40-BRAS-01` | 20 | 180,83 | 182,24 | **230,68** | **246,38** | 1 | 8.573 | 22.759 |
| `BHE-VTA-S6750-MPLS-01` | 20 | 179,15 | 180,90 | 222,79 | 235,39 | 0 | 7.852 | 20.009 |
| `IIE-VSR-6730-MPLS-01` | 20 | 178,26 | 177,22 | 216,79 | 221,29 | 0 | 6.002 | 23.368 |
| `IIE-VSR-X15-OLT-01` | 20 | 179,16 | 174,15 | 220,03 | 224,53 | 0 | 21.426 | 20.727 |
| `NE8-IXBR` | 20 | 180,90 | 180,28 | 227,74 | 231,50 | 0 | 5.640 | 30.401 |
| `RNS-FLOR-6730-MPLS-01` | 20 | 180,58 | 189,37 | 215,40 | 216,97 | 0 | 4.852 | 17.341 |
| `RNS-UAY-6720-MPLS-01` | 20 | 180,90 | 180,35 | 221,22 | 231,50 | 0 | 6.140 | 24.461 |
| `SPO-EQUINIX-6750-MPLS-01` | 20 | 177,86 | 182,80 | 201,17 | 218,05 | 0 | 6.844 | 17.569 |
| `VTA-MX204-BGP-01` | 20 | 177,59 | 177,26 | 213,86 | 228,29 | 0 | 8.018 | 23.864 |

- **Consolidado (228 gaps):** média **179,66 s**, p50 180,24 s, p95 **222,01 s**, p99 237,42 s, máx 247,15 s. Todas as médias por host ficaram em 177,59–181,57 s (limite 160–200 s) e 0 gaps >300 s; porém o limite objetivo pré-definido **p95 ≤ 230 s por host** foi excedido em **2 hosts** (`BHE-VTA-6730-MPLS-03` p95 239,07 s; `BHE-VTA-NE40-BRAS-01` p95 230,68 s), ambos com 1 gap >240 s. Os outliers são explicados por jitter aleatório por ciclo (`SNMP_POLL_JITTER_RATIO=0.15`, ±27 s no intervalo de 180 s) combinado à variação do delay de fila (próximas tarefas com delay 9–20 s); não houve ciclo perdido, falha, sobreposição ou duplicidade. Não se aplicou critério mais permissivo (p95 agregado 222,01 s não foi usado para aprovar).
- **Duração/delay:** POLL duração p95 máxima 21,43 s (OLT) ≤30 s; p95 de delay por host/tarefa ≤41,21 s; delay máximo observado 48,78 s (MPLS) ≤120 s; timeouts >90 s: 0.

#### 3.2 Recursos, governador, Fast Observer, rede e integridade

- **Recursos (367 amostras / 61 min):** load1 médio 0,60 / p95 1,10 / máx **1,36** (≤3); RSS API p95 1.009 MB / máx 1.010 MB (limite p95 1,5 GB / máx 1,8 GB); CPU de vida do API p95 52,1 % (≤70 %); RAM disponível mín. **4.643 MiB** (≥1,5 GB); disco livre mín. **13,64 GB** (≥8 GB); WAL 144 MB (≤2 GB); PostgreSQL conexões máx. 33, locks não concedidos 0, transação mais longa ≤1 s; banco 15,79→15,82 GB (~25 MB/h ≤100 MB/h); serviços API/Web/MCP/MCP-VSI/Fast/PG ativos 367/367 amostras, 0 restarts; `/ready` `ready` 367/367, governador não degradado 0/367.
- **Governador global:** 17.790 amostras, `parseErrors=0`, `missing=0`, arquivo `0660` uid 0 gid 980; consumo total 11.911,876 tokens ≈ **3,25 req/s** médios; máximo **8 reservas em voo** (limite 8), **2 por host** (limite 2), **4 hosts distintos** (4 workers), pico ~23,13 tokens em 1 s (< rajada 24); TTL máx. de reserva 30 s; `pidsSeen=[1444057]` (API; o observer usa o espelho via DB). Amostrador por categoria (18.140 leituras): `globalMin=8,072` (0 amostras zeradas), `FAST min=3,603` (0 zeradas), `POLL zero=0,30 %`, `AUXILIARY zero=4,69 %`, `DISCOVERY zero=0,66 %` — **sem starvation** (nenhuma categoria esgotada de forma sustentada; `FAST` nunca zerou).
- **Fast Observer × espelho:** `healthy=true` em 367/367 amostras; `failures=0`, `lateStarts=0`, `rejectedWrites=0`, `lastError=null`, `sharedErrors=[]`; `mirror.hits` **3.222 → 4.299** na janela e `mirror.fallbacks` **congelado em 309** (0 novos; `lastFallbackReason=SOURCE_UNAVAILABLE` é histórico pré-GRANT). Intervalo por interface p95 10,459 s / máx. 15,259 s; coleta p95 188 ms / máx. 1.053 ms; persistência p95 94,4 ms; 10 interfaces `ADMIN_DOWN` preexistentes. `gapsOver15Seconds` subiu 53→106 (+53) — todos os gaps ≤15,26 s, logo acima do limiar histórico de 15 s; sem falhas, sem atraso de início e sem impacto nas virtuais; registrado como observação não bloqueante.
- **Rede durante a janela:** 55 varreduras de ping (4 hops + hosts) com **0 falhas**, RTT médio máx. 12,17 ms; hops 0,29–0,42 ms médios.
- **Integridade de contadores/tráfego:** **60.639** amostras novas de `InterfaceMetricSample`, **100 % `counterWidth=64`/`counterSource=HC`** (0 sem proveniência, 0 Counter32, 0 quarentenadas); `rxBps` máx. 126,88 Gbps / `txBps` máx. 127,12 Gbps; **0 >1 Tbps**, **0 >110 % de `speedBps`**, 0 negativas fora das 21 baselines `-1` iniciais; OLT X15 com **76 interfaces / 64 GPON (ifIndex BIGINT)**, 60 interfaces amostradas (baseline preservado); 0 alarmes novos; BGP/MPLS/PPP/OPTICAL/DISCOVERY com tarefas OK; `bgp_runtime_active=0`, `mitigation_records_24h=0`.
- **Virtuais e dashboards:** 31 ativas/READY, todas `cadenceSeconds=180` AUTO; **620 amostras** na janela e **620/620 conferem exatamente** com a soma dos membros (0 mismatch, 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida, 0 revisões duplicadas, 0 timestamps duplicados, `max_gap_s=180,0`); `VirtualInterfaceSample` 0 >1 Tbps/negativas/zero-both; `CLIENTES` v30/6 seções/115 painéis e `UPLINKS BGP` v4/78/372 inalterados. Verificação visual autenticada continua não realizada por ausência de credencial de operador (login 200; integridade validada por banco/API/validador).
- **Sequenciais:** 6 hosts ativos restantes com 20 amostras cada na janela (média 178,8–182,7 s); `BHE-VTA-6730-MPLS-02` segue `FAILED` preexistente (0 amostras).
- **Evidências:** `/var/backups/netvision/20261218-snmp-recovery-expansion/lote2/{apply.json,pre-state.txt,eval-60min.json,eval-60min.stdout.txt,virtuals-60min.txt,analyzer.stdout.json,monitor/,gov-categories/,rollback.txt,post-rollback-state.txt}`.

#### 3.3 Parecer e rollback

- **Parecer do Lote 2: NO-GO estrito.** Os critérios objetivos pré-definidos em "Limites objetivos definidos antes da ativação" (média 160–200 s; **p95 ≤ 230 s**; sem sobreposição/duplicata; duração p95 ≤30 s; delay p95 ≤60 s/máx. ≤120 s; falhas ≤2 %; recursos e dados preservados) foram atendidos em todos os itens, **exceto p95 de cadência em 2 dos 12 hosts** (239,07 s e 230,68 s). Como não é permitido usar critérios mais permissivos, o lote não foi aprovado e não se avançou para os Lotes 3–4.
- **Rollback individual:** executado às **`2026-12-18T23:11:07Z`** por `rollback-batch.sh rollback-batch 2` → `pilot.env.batch1` (**allowlist 8 hosts**; Lote 1 preservado). Validação em `23:11:20Z`/`23:12:26Z`: API `/health` 200 `/ready` `ready`, `NRestarts=0`, PID 1465664 (nova inicialização sem falhas), Web/MCP/MCP-VSI/Fast/PG ativos; leases 2→1; `DeviceSourceHealth` SNMP 18 `CONNECTED`/1 `FAILED` preexistente/3 `DISABLED`; 31/31 virtuais `READY` a 180 s; dashboards `CLIENTES` v30 e `UPLINKS BGP` v4 preservados; tarefas pós-rollback recentes OK. O snapshot `pilot.env.rollback-from-batch2.20261218T231107Z` foi preservado no diretório de rollback.
- **Causa e recomendação:** a cauda de cadência decorre do jitter aleatório por ciclo (±15 %) somado à variação de delay de fila; nenhum equipamento/rede mostrou falha e o governador permaneceu ocioso (máx. 8 reservas, FAST nunca zerou). Antes de nova tentativa do Lote 2/3/4, avaliar com aprovação específica uma política de jitter/agendamento que reduza a variância ciclo a ciclo sem rajadas nem relaxamento dos limites (por exemplo, fase/jitter estável por host ou ajuste do cálculo de próximo vencimento), mantendo governador, leases/fencing e rollback. **Lotes 3–4 não executados; coleta seletiva de 60 s não implementada.**

## Otimização do agendamento SNMP e expansão concluída — 8→12→16→18 hosts (2026-12-18 23:35 UTC → 2026-12-20 02:41 UTC)

**Escopo:** exclusivamente a IMPLANTAR. Correção da cauda de cadência do Lote 2 (jitter aleatório ±15 % por ciclo + ticker bloqueante), testes com 4/8/12/16/18 equipamentos, publicação controlada, homologação de 60 min por lote com o critério rígido **p95 ≤230 s por equipamento** (sem usar p95 agregado), avanço automático Lotes 2→3→4, investigação das 3 divergências virtuais históricas e dos gaps >15 s do Fast Observer. Sem alteração de equipamentos, outras operadoras, AION/HERMES, automações, MCP/Web/Fast Observer, coleta de 60 s ou laboratórios; sem apagar backups/históricos; sem force push/merge na `main`.

### 1. Causa, correção e publicação

- **Causa:** `nextDueAt = nextSlot + jitterOffset(intervalMs, jitterRatio)` com `Math.random()` e `SNMP_POLL_JITTER_RATIO=0.15` (±27 s em 180 s) sorteado a cada ciclo, somado a `pollDue()` bloqueante (`dispatchDue(now, true)`, relógio congelado, atraso de fila variável). Resultado: cauda p95 230–239 s em 2 hosts na tentativa anterior do Lote 2, mesmo com servidor/rede estáveis.
- **Correção (commit `0d5c5744`, branch `consolidation/graficos-implantar-20261217`, sem migration):** grade absoluta determinística `slot_k = phase(host, interval) + k × interval` (fase FNV-1a de `hostId:POLL`), **jitter residual determinístico por slot** (`hash(seed#slotIndex)`, default ±1 %, teto efetivo 5 %), sem `Math.random`; plano avança `slotIndex + 1` sem deriva; slots perdidos descartados com salto de múltiplos do intervalo (sem rajada); auxiliares em offsets fixos `(i+0,5)×spacing` relativos ao POLL; discovery em `pollPhase + traffic/2` e grade de 3600 s; `pollDue()` não bloqueante (`dispatchDue(now, false)`); métricas novas `plannedDueAt`, `dueAt`, `queueDelayMs` (`delayMs` mantido como alias), `governorWaitMs` (medido no `acquire()` via `AsyncLocalStorage`), `collectionMs` (= `durationMs − governorWaitMs`), `observedIntervalMs` (início-a-início; `null` no primeiro); snapshot com `slotIndex`, `lastGovernorWaitMs`, `lastQueueDelayMs`, `lastObservedIntervalMs`, `lastStartedAt`; `SNMP_POLL_JITTER_RATIO` default `0.01` (schema 0–0,5; poller limita a 0,05).
- **Testes locais:** SNMP 32 arquivos/**359 passaram/16 skipped** (inclui simulação virtual de 60 min para 4/8/12/16/18 hosts com POLL 1–20 s e OLT 20 s: 20 POLLs/host, médias 179,8–180,16 s, p95 máx. 183 s, concorrência máx. 1–2, 0 sobreposição; host inacessível com backoff; reinício sem rajada; governador real sem vazamento de espera; FAST sem starvation); API completa **350 arquivos/5.406 passaram/132 skipped** (0 falhas); typecheck 0; build `server.cjs` SHA-256 `f8c786ae…`.
- **Publicação (2026-12-18 23:35 UTC):** release `/opt/netvision-auto-activate/releases/snmp-scheduler-0d5c5744` (`SOURCE_SHA=0d5c57446e908208b254ec2ae3c75a1e70f1aba6`; `cp -al` de `snmp-metric-separation-55d8cb3b` com `server.cjs`/`.map` substituídos), `SNMP_POLL_JITTER_RATIO=0.01` em `/etc/netvision-snmp-pilot/pilot.env` e `pilot.env.batch0..4`, drop-in `…-snmp-scheduler-api.conf` (último na ordem) mantendo `governor.env`; backup `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/`; rollback individual `/opt/netvision-auto-activate/rollback/snmp-scheduler-0d5c5744/README-rollback.txt`. `/ready` `ready` às 23:35:53 UTC, `NRestarts=0`, API/Web/MCP-VSI/Fast/nginx 200, 31 virtuais `READY` a 180 s, OLT 76/64.

### 2. Homologação por lote (60 min cada, critério rígido p95 ≤230 s por equipamento)

| Lote | Janela (UTC) | Tarefas | Erros | Conc. máx. | Média por host (s) | p95 por host (s) | Máx. (s) | OLT X15 p95 (s) | Governador (req/s ef. / máx. tokens/s) | Virtuais | Veredito |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8 hosts (Lote 1) | 18/12 23:38:10–19/12 00:38:10 | 439 | 1 ERROR (DISCOVERY MX204) | 4 | 179,83–180,09 | **180,62–214,31** | 214,31 | 180,62 | 2,88 / 23,48 | 620/620 | **GO** |
| Lote 2 — 12 hosts | 19/12 00:42:12–01:42:12 | 642 | 0 | 4 | 179,43–180,12 | **180,61–193,10** | 193,10 | 182,26 | 2,70 / 20,72 | 620/620 | **GO** |
| Lote 3 — 16 hosts | 19/12 01:46:00–02:46:00 | 854 | 0 | 4 | 179,15–180,42 | **180,34–200,11** | 200,11 | 188,22 | 2,68 / 21,90 | 620/620 | **GO** |
| Lote 4 — 18 hosts | 20/12 01:41:38–02:41:38 | 948 | 0 | 4 | 179,34–180,91 | **184,41–210,43** | 210,43 | 185,37 | 2,67 / 22,61 | 620/620 | **GO** |
| 24 h (16 hosts) | 19/12 01:46:00–20/12 01:38:00 | 20.197 | 1 ERROR (DISCOVERY MX204) | 4 | 179,96–180,01 | **182,42–193,55** | 223,23 | 190,17 | — | 31/31 READY | Evidência adicional |

- **Cadência:** planejado exatamente 180000 ms em todos os hosts (grade absoluta); jitter residual máximo observado 1,80 s; 0 sobreposição, 0 duplicata, 0 lacuna >240 s, 0 intervalo <60 s, 0 restarts; atraso de fila p95 3,4–19,9 s (máx. 34,8 s na janela de 8 hosts quando `SPO-EQUINIX-6750` coincide com descoberta; 30,6 s na de 18 hosts); duração POLL p95 ≤19,1 s (OLT) e máx. 21,3 s.
- **OLT X15 — ressalva reconciliada:** p95 232,81 s na homologação P0/P1 → 180,62 s (8), 182,26 s (12), 188,22 s (16), **185,37 s** (18) e 190,17 s (24 h).
- **Controle e recursos (18 hosts):** governador 2,67 req/s efetivos, máx. 22,61 tokens/1 s (<24), 6 reservas, 2 por host, 4 hosts em voo, 1 PID, FAST 3,63–6 nunca zerado, 0 erros de parse/arquivo; Fast Observer 360/360 saudável (`failures/lateStarts/rejectedWrites=0`; gaps >15 s +45 = aliasing 10 s × 5 s, máx. 15,63 s); load1 p95 1,22/máx. 1,80; RAM mín. 4,69 GB; disco 12,89 GB; WAL máx. 240 MB; DB +34,96 MB/h; PG locks 0; leases máx. 4; 0 alarmes novos; ping 0 % perda nos 3 hops e 17 hosts acessíveis (única perda 100 % `BHE-VTA-6730-MPLS-02`, preexistente).
- **Dados e gráficos:** 60.260 amostras novas 100 % Counter64/HC, 0 >1 Tbps (máx. 130,55 Gbps), 0 quarentena nova; 3 Vlanif (`RNS-FLOR Vlanif3048`, `RNS-UAY Vlanif3048`, `SPO-EQUINEX-6730 Vlanif4005`) com `speedBps=1 Gbps` reportado × tráfego real ~5 Gbps gravam a sentinela `-1` (baseline) pela guarda de capacidade P0/P1 — preexistente, não é regressão; **31/31 virtuais READY a 180 s** com **620/620 amostras** conferidas (0 mismatch, 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida, 0 duplicatas, `max_gap_s=180,0`); OLT 76/64; dashboards `CLIENTES` v30/6 seções/115 painéis e `UPLINKS BGP` v4/78/372 preservados; SNMP 18 `CONNECTED`/1 `FAILED` (`BHE-VTA-6730-MPLS-02`)/3 `DISABLED`.
- **Nota do validador de virtuais:** com o fim da janela em `02:46:00Z`, o validador acusou 28 "mismatches" apenas no bucket `02:45:00` do Lote 3, porque os membros desse bucket foram coletados às `02:46:07` (após o fim da janela) e o validador só enxerga `timestamp < fim`. Revalidado com fim `02:48:00Z` (uma cadência de folga) → **620/620**. Procedimento: estender a janela do validador em ≥1 cadência além do último bucket.
- **Tabela comparativa dos 18 equipamentos (janela do Lote 4, 2026-12-20T01:41:38Z–02:41:38Z):**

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

- **Parecer final:** **GO — expansão concluída com 18 hosts** (Lotes 1–4 homologados; critério rígido p95 ≤230 s por equipamento atendido em todas as janelas, pior host 210,43 s; OLT X15 reconciliada; 24 h adicionais estáveis). `BHE-VTA-6730-MPLS-02` permanece fora (inacessível, preexistente). **Coleta seletiva de 60 s não implementada.**
- **Evidências:** `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/{hosts8-60min,lote2,lote3,lote4}/` (`monitor/`, `tasks-combined.jsonl`, `eval-60min.json`, `eval-60min.stdout.txt`, `virtuals-60min.json`, `virtuals-60min.txt`, `analyzer.stdout.txt`, `decision.txt`; `lote3/analyzer-24h.txt`) e `virtual-divergences-investigation.txt`/`fast-observer-gaps-investigation.txt`; relatório [`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md).