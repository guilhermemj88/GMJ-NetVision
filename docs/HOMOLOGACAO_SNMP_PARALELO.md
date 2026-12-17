# Homologação do piloto SNMP paralelo — IMPLANTAR (2026-12-17)

Status: **piloto em andamento (fase de 24 h)**. A janela inicial de 60 minutos foi concluída com sucesso em concorrência 2; após aceite, a concorrência foi elevada a 4 e a release foi corrigida para liberar leases no shutdown e usar TTL de 60 s. A allowlist permanece restrita a 4 equipamentos; não houve ampliação automática.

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

O piloto permanece ativo com concorrência 4 e allowlist de 4 hosts para a fase de **24 h**, sem ampliação automática aos demais equipamentos.

## Equipamento preexistente sem coleta — `BHE-VTA-6730-MPLS-02`

- `hostId` `host-1572d1d5-275c-4ccb-b223-f52e82fcd9e4`, origem ZABBIX, SNMP v2c, credencial já existente; **0 interfaces, 0 amostras**, `lastPollingAt`/`lastSuccess` nulos.
- `DeviceSourceHealth` = `FAILED`, atualizado em `2026-12-17 22:37:15 UTC`, mensagem `Failed to discover interfaces: SNMP error connecting to 10.100.101.1`.
- Verificação read-only: ping do servidor para `10.100.101.1` com 100% de perda; `10.100.101.0` e `10.100.101.11` respondem ~0,5 ms; não há IP duplicado no cadastro.
- Conclusão: falha **preexistente** de conectividade/equipamento, anterior ao piloto; não é regressão do coletor paralelo. Nenhuma alteração de configuração/inventário foi feita.

## Monitoramento da janela de 24 h

- Monitoramento read-only ativo desde `2026-12-17 22:40:45 UTC` até `2026-12-18 22:40:45 UTC` em `/var/log/netvision-snmp-pilot-24h/`: `server.csv` (60 s: PID/RSS/CPU/load/memória/disco/WAL/tamanho do banco/leases/conexões/tamanhos de tabelas), `tasks.jsonl` (todos os `snmp_pilot_task` desde `22:29:16 UTC`, com backfill) e `api-errors.log` (level ≥ 50). Script: `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/monitor-24h.sh`.
- Releases ativas no período: `snmp-parallel-pilot-5cae1eff`; allowlist 4 hosts; concorrência 4; tráfego 180 s; TTL lease 60 s; 55 migrations; rollback e backup preservados.
- **A janela de 24 h ainda não estava concluída na consolidação documental de 2026-12-18**; o relatório final deverá ser emitido após `2026-12-18 22:29:16 UTC` (término real) com os 12 indicadores previstos.

## Parecer GO/NO-GO

- **GO** para manter o piloto em concorrência 4 pelos 24 h e concluir a avaliação de estabilidade e crescimento real do PostgreSQL.
- **GO**, após as 24 h e aprovação específica, para iniciar a ampliação progressiva em lotes pequenos, mantendo allowlist, lease, limites e monitoramento.
- **NO-GO** para ampliar automaticamente para os demais 14 equipamentos, remover a allowlist, elevar concorrência acima de 4 ou ativar a flag no `.env` padrão sem nova aprovação e sem a janela de 24 h.
- **Pendências**: comparação Zabbix/Grafana depende de token Zabbix válido; os 4 bancos QA inativos não foram removidos; integração à `main` permanece aguardando aprovação.

## Evidências

- Remotas: `/var/backups/netvision/20261217T211358Z-pre-snmp-pilot.*`, `/var/log/netvision-snmp-pilot-monitor.csv`, `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/`, `/etc/netvision-snmp-pilot/pilot.env`.
- Locais (`C:\projetos\_virtual-publish`): `snmp-pilot-baseline-server.txt`, `snmp-pilot-check.log`, `snmp-pilot-backup.log`, `snmp-pilot-publish.log`, `snmp-pilot-tasks-60m.jsonl`, `snmp-pilot-analysis-60m.json`, `snmp-pilot-monitor.csv`, `snmp-pilot-sql-60m.txt`, `snmp-pilot-health-60m.txt`, `snmp-pilot-set-concurrency-4.log`, `snmp-pilot-graceful-restart-test.log`, `snmp-pilot-activate-r3.log`, `snmp-pilot-final-test-api.log`.
