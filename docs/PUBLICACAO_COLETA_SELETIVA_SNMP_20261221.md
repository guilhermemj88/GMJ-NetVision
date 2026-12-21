# Publicação e homologação real — Coleta SNMP seletiva por interface (IMPLANTAR, 2026-12-21)

Documento de evidência da publicação controlada, exclusivamente na **IMPLANTAR**, da **coleta SNMP seletiva por interface** (perfis 60/120/180/300/600 s e personalizados), do **agendador determinístico**, da **correção SSH MikroTik** e da **evidência de capacidade `Vlanif`/`Vlan`**, com ativação controlada do piloto de 60 s (15 interfaces em 6 hosts) e homologação real de 60 minutos. Arquitetura e critérios: [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md). Publicação anterior preservada: [`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md).

**Parecer: GO — IMPLANTAR (piloto de 15 interfaces em 6 hosts, 60 s).** SPEEDYWAY, VNT e ITOP **não** foram alteradas nesta publicação (a VNT recebeu, em seguida, apenas a correção SSH MikroTik em release própria — ver [`SSH_MIKROTIK_ROUTEROS.md`](./SSH_MIKROTIK_ROUTEROS.md)). Limitações e pendências em §12.

## 1. Resumo

| Item | Valor |
| --- | --- |
| Janela de publicação | 2026-12-21 12:51:48–13:26:00 UTC (Stage A/B, ativação da flag, correções durante a homologação) |
| Janelas de homologação | **Run 1:** 13:42:18–14:45:18 UTC (release `snmp-selective-752ee308`) — revelou 2 defeitos de agendamento; **Run 2 (oficial):** 14:57:43–15:57:43 UTC (release `snmp-selective-41b1cdd1`) |
| Operadora | **IMPLANTAR** (única alterada) |
| Release API final | `/opt/netvision-auto-activate/releases/snmp-selective-41b1cdd1` — `SOURCE_SHA=41b1cdd169e85a9ae5d3e924bf20555851330457` (branch `consolidation/graficos-implantar-20261217`); `server.cjs` SHA-256 `e585d9d02baee2a09c3a4a4e185ae931c6b717766d8ce965b5beffb072d464b3` (3.807.904 B); `server.cjs.map` `5dd06c142ecf8ec9057f974ab02b9e2caecf99c5589ad07d1ebdc3e3d26c4691` |
| Commits da publicação | `c5d66acc` (coleta seletiva + Vlanif, 2026-12-20), `545eda08` (base da release integrada: SSH MikroTik `9123171d` + docs), `752ee308` (fix anti-starvation), `e98d149f` (vaga reservada para POLL/seletivo + auxHold por host), `41b1cdd1` (reancoragem da grade após atraso) |
| Release Web | `/opt/GMJ-NetVision-web-responsive/releases/545eda088f66496f13709e5dd73fc74044d61a11` (`buildId=TCGdk-nw1oNflPho1d5BP`, `artifact-manifest.json` `e8a1751a…`, 1.428 arquivos/64.143.497 B; build Linux na IMPLANTAR 12:46:04–12:48:49 UTC; `sourceArchiveSha256=2b4aaec8…`, `lockfileSha256=d57cbbde…`) |
| Migration | `20261220120000_snmp_selective_collection` (aditiva: `SnmpCollectionSetting`, `SnmpCollectionDevicePolicy`, `SnmpCollectionInterfacePolicy`) aplicada em **2026-12-21 12:51:53 UTC** → **57 migrations** |
| Drop-ins novos | API: `…-snmp-selective-api.conf` (545eda08), `…-snmp-selective-fix1-api.conf` (752ee308), `…-snmp-selective-fix2-api.conf` (e98d149f), `…-snmp-selective-fix3-api.conf` (41b1cdd1, ativo; último na ordem lexicográfica) — todos com `EnvironmentFile=/etc/netvision-snmp-pilot/governor.env` e `/etc/netvision-snmp-pilot/selective.env`. Web: `…-snmp-selective-web.conf` |
| Flag | `/etc/netvision-snmp-pilot/selective.env`: `SNMP_POLL_SELECTIVE_ENABLED=false` às 12:51:48 UTC → `true` às 13:08 UTC (ativação controlada em 2 lotes de perfis) |
| Piloto ativo | **15 interfaces / 6 hosts / 6 grupos / 8 requisições por minuto (0,133 req/s)** |
| Backup | `/var/backups/netvision/20261221-snmp-selective-545eda08/` — `netvision-pre-selective-20261221T124320Z.dump` (1.742.982.872 B, 988 entradas TOC, sha `eaa254a2…`), `netvision_fast_observe-pre-selective-…dump` (34,7 MB, 22 TOC, sha `fc6bfc14…`), `dump-sha256.txt`, `backup-manifest.txt`, `pre-state.txt`, `pilot.env.pre`, `governor.env.pre`, `fast-observer.env.pre`, `api-dotenv.pre`, drop-ins e hashes pré/pós, `homolog/` (Runs 1 e 2) |
| Rollback | `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt` (A: flag `false` → coleta normal 180 s retoma tudo; B: remover drop-in fix3 → release anterior; C: rollback completo para `ssh-mikrotik-340207dd` + Web anterior; migration aditiva pode permanecer) |
| Configuração preservada | 4 workers, governador 12/24/8/2 (categorias 45/20/10/25), tráfego 180 s, auxiliares 360 s, discovery 3600 s, lease TTL 60 s/heartbeat 20 s, jitter residual 1 %, allowlist 18 hosts, SSH MikroTik, Fast Observer, MCP, automações |
| Escopo não incluído | Expansão do piloto para outras interfaces/hosts, outras operadoras, coleta de sessões PPPoE individuais, alterações em equipamentos, AION/HERMES, merge na `main` |

## 2. Correções de agendamento descobertas na homologação real

A coleta seletiva compartilha com o poller normal o mesmo pool global de **4 workers** (`HostSlotLimiter`), a trava por host (`HostBusyLock`), o lease PostgreSQL e o governador SNMP. Em produção (18 hosts) as tarefas **auxiliares** (`OPTICAL`/`MPLS`/`PPP`/`BGP`/`DISCOVERY`) esperam token nas categorias `AUXILIARY`/`DISCOVERY` do governador **segurando o worker** por 10–47 s; a fila normal chega a saturar os 4 slots por minutos (atraso de fila 30–47 s). Três correções mínimas foram necessárias, cada uma com testes e deploy somente da API:

1. **`752ee308` — prioridade por demanda (anti-starvation).** `HostSlotLimiter.freeCount`; `ParallelSnmpPoller` aceita `higherPriorityDemand` (vagas + hosts reservados) e deixa de iniciar tarefa normal em host com grupo seletivo vencido; `SelectiveSnmpPoller.higherPriorityDemand` informa a demanda. Sem isso, o poller seletivo ficava até 222 s sem despacho (todos os 4 slots ocupados por auxiliares; `queueDelay` normal 30–47 s), sem qualquer erro registrado.
2. **`e98d149f` — vaga reservada + auxHold por host.** `ParallelSnmpPoller.auxiliaryConcurrency`: quando a coleta seletiva está habilitada, tarefas longas (tudo que não é `POLL`) usam no máximo **3 das 4 vagas** do pool, mantendo 1 vaga sempre livre para `POLL` (curto) e para a coleta seletiva; as auxiliares são limitadas pelos tokens AUX (~2,4 req/s), não por slots. `higherPriorityDemand.auxHoldHostIds`: hosts com grupo seletivo a vencer em até `auxLeadMs` (30 s) não recebem tarefas longas (POLL continua), para não segurar `hostLock`/lease na hora do grupo vencer. Run 1: 383 tarefas seletivas OK, p95 por grupo 65,1–89,3 s, máximo 69,2–92,1 s — mas o atraso de fila de até 32 s fazia o próximo slot da grade chegar <45 s após a última amostra; o serviço descartava a amostra (`MIN_COUNTER_SAMPLE_SECONDS=45`) e o intervalo entre amostras gravadas dobrava (p95 de amostra 87,0–113,2 s em 8 das 15 interfaces).
3. **`41b1cdd1` — reancoragem da grade após atraso.** No sucesso, se o próximo slot da grade chegar antes do intervalo mínimo de amostra (45 s + 1 s de margem), o slot é descartado e a grade é reancorada em `finishedAt + interval`: a cadência nominal entre amostras é preservada (60 s + jitter residual), sem rajada de recuperação e sem deriva acumulada; atrasos pequenos permanecem na grade absoluta original.

Validação: 3 arquivos de poller/limiter com **46 testes** (+3 novos em `752ee308`, +3 em `e98d149f`, +2 em `41b1cdd1` → 60 com `snmp-service.selective`), suíte SNMP 419–422 testes, suíte API completa **358 arquivos / 5.491 testes** (21/132 skipped por ambiente) em `752ee308`, typecheck 0, build OK. Governador (12/24/8/2), 4 workers, lease/fencing, allowlist e jitter não foram alterados.

## 3. Preflight e backup (2026-12-21, somente leitura)

| Verificação | Resultado |
| --- | --- |
| API ativa (antes) | `ssh-mikrotik-340207dd` (PID 70697); flags: paralelo ativo, allowlist 18, concorrência 4, tráfego 180 s, auxiliares 360 s, discovery 3600 s, timeout 90 s, backoff 900 s, falhas 3, jitter 0,01, discovery conc. 1, lease TTL 60/retry 5; governador 12/24/8/2, shares 45/20/10/25 |
| Web ativa (antes) | release `4cc0de90…` (`next start`, `NETVISION_INSTALLATION_ID=IMPLANTAR`) |
| Units | API, Web, Fast Observer, MCP, MCP-VSI socket, MCP-readonly ativos; 31 virtuais `READY`; `CLIENTES` v30 / `UPLINKS BGP` v4; OLT X15 76/64; SSH do `CCR 1036 - SERVIDOR` `CONNECTED` (último sucesso 00:57:36 UTC) |
| Banco | `netvision` 16 GB, `netvision_fast_observe` 414 MB; 56 migrations; disco ~13 GB livres (84 %); WAL 128 MB; timer de retenção horária ativo |
| Fast Observer | `PERSISTENCE_ERROR` de 01:17:39–46 UTC investigado (ver §11): transitório, sem perda de dados, padrão pré-existente; sem alteração de código |
| Backup | dumps `pg_dump -Fc` verificados (`pg_restore --list`: 988 e 22 entradas TOC) + sha256 + manifesto + cópia de drop-ins/env/hashes em `/var/backups/netvision/20261221-snmp-selective-545eda08/` |

## 4. Publicação controlada

### 4.1 Stage A — release com flag desligada (12:51:48–12:51:53 UTC)

1. Release API `snmp-selective-545eda08` criada por `cp -al` de `ssh-mikrotik-340207dd` com `server.cjs`/`.map`/`schema.prisma` substituídos (novos inodes) e a pasta da migration copiada.
2. Web `545eda08…` publicada a partir de build Linux (`next build` + `deploy/package-standalone.sh`); manifest com identidade `IMPLANTAR`/`netvision-implantar`, `NEXT_PUBLIC_AION_CHARTS_UI=true`.
3. `/etc/netvision-snmp-pilot/selective.env` criado com `SNMP_POLL_SELECTIVE_ENABLED=false` (modo 600).
4. Drop-ins novos (últimos na ordem lexicográfica): API `…-snmp-selective-api.conf` e Web `…-snmp-selective-web.conf`.
5. `prisma migrate deploy` (Prisma 6.19.3): `20261220120000_snmp_selective_collection` aplicada às **12:51:53 UTC** → 57 migrations; 3 tabelas novas criadas; nenhum dado existente alterado.

### 4.2 Stage B — API/Web com flag desligada (12:52:03–12:52:26 UTC)

API reiniciada → `/ready` `ready` 12:52:14 UTC, PID 178025, `NRestarts=0`; dependentes reiniciados; Web no ar 12:52:20 UTC, PID 178111; `/health`, `/ready`, Web, MCP, MCP-VSI, Fast Observer OK; 0 erros level ≥ 50. Endpoints validados: `GET /api/snmp/collection/settings` 200 (`enabled=false`, `operator=IMPLANTAR`, perfis `[60,120,180,300,600]`, limites `60–3600/60 s`, `128/24/2/4`), `devices` 200, `interfaces` 200; `?operator=SPEEDYWAY` → 409 `OPERATOR_SCOPE_VIOLATION`; sem sessão → 401; cadência 61 → 400 `SNMP_COLLECTION_CADENCE_INVALID`.

### 4.3 Incidente de reinicialização do servidor (12:54:42–13:01:32 UTC)

Logo após o Stage B, imediatamente depois de iniciar uma consulta SQL ad-hoc pesada (subconsultas correlacionadas sobre a tabela particionada `InterfaceMetricSample` sem filtro de partição), o servidor ficou inacessível (ping respondia; TCP 80/2222 em timeout). O journal do boot anterior termina abruptamente às 12:54:42 UTC, sem registro de desligamento, OOM ou panic; o novo boot inicia às 13:01:32 UTC. **Causa raiz não confirmada** (não há evidência de relação causal com a release: serviços e banco voltaram íntegros). Após o boot: API subiu sozinha na release nova às 13:02:18 UTC (PID 1415, `NRestarts=0`), 57 migrations intactas, governador e leases recriados, Fast Observer `failures=0`; as interfaces virtuais ficaram `DEGRADED` (28/31) por buckets incompletos dos 7 min de ausência e voltaram a **31/31 `READY`** às ~13:07:53 UTC. Lição operacional: consultas ad-hoc em `InterfaceMetricSample` devem sempre filtrar a partição (`InterfaceMetricSample_pAAAAMMDD`) e os `interfaceId` alvo.

### 4.4 Confirmação do piloto e ativação controlada

- **6 hosts** (todos na allowlist): `BHE-VTA-S6750-MPLS-01`, `SPO-EQUINIX-6750-MPLS-01`, `BHE-VTA-F1A-BGP-01`, `NE8-IXBR`, `VTA-MX204-BGP-01`, `SPO-EQUINIX-6730-MPLS-01`.
- **15 interfaces confirmadas em produção** (IDs, ifIndex, alias, velocidade, `operStatus=UP` e amostras 64 bits/HC reais — tabela em §6). `BHE-VTA-F1A-BGP-01` `Eth-Trunk1.2193` (COMPUTIZE MITIGACAO, ifIndex 309) está `operStatus/adminStatus=UNKNOWN`, 0 amostras em 2 h → **não confirmada e não incluída** (não substituída por outra interface sem evidência).
- **Lote 1** (flag ainda `false`): 10 interfaces (5 de `BHE-VTA-S6750-MPLS-01` + 5 de `SPO-EQUINIX-6750-MPLS-01`) via `POST /api/snmp/collection/assignments` cadência 60 s → 200 `{updated:10, load:{interfaces:10, hosts:2, groups:2, requestsPerMinute:4, requestsPerSecond:0.067}}`.
- Flag `SNMP_POLL_SELECTIVE_ENABLED=true` em `selective.env`; API reiniciada às 13:08:24 UTC (PID 3956); `settings.load` manteve 10/2/2; primeiro ciclo seletivo executado.
- **Lote 2** às 13:12:16 UTC: +5 interfaces (`BHE-VTA-F1A-BGP-01 Eth-Trunk1.1043`, `NE8-IXBR Eth-Trunk1.1244/1245`, `VTA-MX204-BGP-01 ae0.3998`, `SPO-EQUINIX-6730-MPLS-01 100GE0/0/1`) → 200 `{updated:5, load:{interfaces:15, hosts:6, groups:6, requestsPerMinute:8, requestsPerSecond:0.133}}`.

## 5. Homologação da área Web **Coleta SNMP** e da API

Capturas (sessão de homologação, 2026-12-21; cópias em `/var/backups/netvision/20261221-snmp-selective-545eda08/ui/`): `01-coleta-snmp-visao-geral.png` (status: cadência normal 180 s, perfil global, 15 seletivas, 0,133 req/s, limites 128/24/2; tabela de equipamentos com herança e nota), `02-coleta-snmp-somente-seletivas.png` (filtro “Somente seletivas”: 15 interfaces com perfil efetivo, origem, observado e última amostra), `03-coleta-snmp-busca-tuddo.png` (busca por alias/descrição), `04-graficos-pagina-inicial.png`, `05-dashboard-clientes.png` (`CLIENTES` v30, 115 painéis), `06-dashboard-uplinks-bgp.png` (`UPLINKS BGP` v4, 372 painéis, resumo da borda e TUDDO). 0 erros de console/página; apenas rotas `/api/snmp/collection/*` e `/api/charts/v1/*` (somente leitura).

| Item | Resultado |
| --- | --- |
| Selecionar equipamentos / pesquisar interfaces / seleção múltipla / lote | OK — `GET /interfaces` paginado (total 3.201; `limit=12&offset=12` OK), busca `q=TUDDO` (20 resultados), filtro `family=Eth-Trunk` (513), filtros `scope` (Todas/Somente seletivas/Override…), `deviceId`; UI com checkboxes, perfil para o lote, nota e “Aplicar perfil ao lote” / “Voltar ao padrão (remover override)” |
| Perfis 60/120/180/300/600 e intervalo personalizado | OK — `POST assignments` com 240 s aceito (16 interfaces/7 grupos/0,138 req/s), alterado para 120 s (0,142 req/s) e removido (`cadenceSeconds:null` → `{removed:1}`, volta a 15/6/8/0,133); cadência 61 → 400 |
| Retorno ao padrão / herança | OK — `100GE0/0/2` (SPO-EQUINIX-6730, DOWN) testada: `source=INTERFACE → DEFAULT`; `GET devices` com `deviceCadenceSeconds=null`, `inheritedCadenceSeconds=180`, `inheritedSource=DEFAULT` |
| Frequência configurada × observada / atrasadas | OK — por interface: `effectiveCadenceSeconds`, `observedCadenceSeconds` (mediana dos intervalos das amostras válidas dos últimos 2 h), `lastSampleAt`; ao ativar o piloto o observado ainda refletia o histórico de 180 s (ex.: 165–174 s > 60 s, sinalizado em vermelho pela UI como “observado > configurado”); ao final da janela oficial converge para ~60 s (§7) |
| Persistência | OK — 15 políticas persistiram em `SnmpCollectionInterfacePolicy` através de todos os reinícios da API (13:01 reboot, 13:08, 13:18, 13:25, 14:50, 14:57 UTC) e o poller seletivo retomou os 6 grupos sem reconfiguração |
| RBAC | Escrita somente `ADMIN` (`permissions.canManage=true` para a conta usada; testes de rota cobrem `VIEWER`/`OPERATOR` → 403); nenhuma rota executa SNMP/SSH |
| Isolamento por operadora | `?operator=SPEEDYWAY` → 409 `OPERATOR_SCOPE_VIOLATION`; sessão ausente → 401 |
| Override global (instalação) | **Não aplicado em produção de propósito**: `SnmpCollectionSetting.defaultCadenceSeconds` tornaria seletivas todas as 3.201 interfaces sem override (mudaria a cadência de toda a instalação). Caminho positivo coberto por testes automatizados; o estado permanece `globalOverrideSeconds=null` |

Limitação registrada: não há credencial `VIEWER`/`OPERATOR` de produção disponível para teste manual de 403; coberto por testes unitários/de rota.

## 6. Piloto real — 15 interfaces confirmadas (60 s)

| # | Equipamento (fabricante/modelo) | Interface | ifIndex | Alias / descrição | Vel. | `interfaceId` |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | BHE-VTA-S6750-MPLS-01 (Huawei S6750) | Eth-Trunk23 | 232 | TUDDO | 100 G | `cmswitupe00ydss5ofw1yq5al` |
| 2 | BHE-VTA-S6750-MPLS-01 | Eth-Trunk11 | 224 | LACP-CIRION | 200 G | `cmswitunf00xzss5o494khgz2` |
| 3 | BHE-VTA-S6750-MPLS-01 | Eth-Trunk37 | 247 | LACP-SEABORN-BH | 200 G | `cmtoh4v0zze4uss50eurhmqj5` |
| 4 | BHE-VTA-S6750-MPLS-01 | 100GE1/0/12 | 13 | ELETRONET | 100 G | `cmswitu0800n1ss5o7wxwm9ps` |
| 5 | BHE-VTA-S6750-MPLS-01 | 100GE1/0/14 | 15 | ELETRONET | 100 G | `cmswitu0i00n5ss5ocvkm9dn1` |
| 6 | SPO-EQUINIX-6750-MPLS-01 (Huawei S6750-H) | Eth-Trunk2 | 147 | LACP-TUDDO | 100 G | `cmuhaz9m1rw8lssifphje9ewr` |
| 7 | SPO-EQUINIX-6750-MPLS-01 | 100GE1/0/3 | 4 | IX-BR | 100 G | `cmuhaz9dxrw63ssifxoaan9s0` |
| 8 | SPO-EQUINIX-6750-MPLS-01 | Eth-Trunk10 | 148 | IX.SP | 100 G | `cmuhaz9m7rw8nssifjjo9sx5u` |
| 9 | SPO-EQUINIX-6750-MPLS-01 | Eth-Trunk11 | 199 | LACP-SEABORN | 100 G | `cmuhaz9n3rw91ssif4aujjo0a` |
| 10 | SPO-EQUINIX-6750-MPLS-01 | 100GE1/0/2 | 3 | ELETRONET | 100 G | `cmuhaz9dqrw61ssif0ozy30j3` |
| 11 | BHE-VTA-F1A-BGP-01 (Huawei NE8000 F1A-8H20Q) | Eth-Trunk1.1043 | 116 | LEVEL3 | 300 G | `cmsxk21ab03mfssimbam3eswk` |
| 12 | NE8-IXBR (Huawei NE8000 F1A) | Eth-Trunk1.1244 | 179 | IX-RJ-CENTURY-V4 | 300 G | `cmtkchdgvi1l5ss65sqo8scqd` |
| 13 | NE8-IXBR | Eth-Trunk1.1245 | 180 | IX-RJ-CENTURY-V6 | 300 G | `cmtkchdh0i1l7ss653kox3rv5` |
| 14 | VTA-MX204-BGP-01 (JUNIPER MX204) | ae0.3998 | 1003 | CIRION | 400 G | `cmx8no2ya1463l77a4aa2s9zx` |
| 15 | SPO-EQUINIX-6730-MPLS-01 (Huawei S6730) | 100GE0/0/1 | 42 | Computize L2 LIVENET PP13 | 100 G | `cmswiu5vv024rss5or6qoj70d` |

- **Não incluída:** `BHE-VTA-F1A-BGP-01` `Eth-Trunk1.2193` (COMPUTIZE MITIGACAO, ifIndex 309, 300 G) — `operStatus/adminStatus=UNKNOWN`, 0 amostras em 2 h; permanece fora até evidência de coleta. Nenhuma substituição foi feita.
- **Observações:** `NE8-IXBR` `Eth-Trunk1.1244/1245` (IX-RJ IPv4/IPv6) têm tráfego real ~0 na maior parte do tempo (histórico de 257/259 amostras zeradas) — zero legítimo, não é lacuna; `BHE-VTA-S6750-MPLS-01` `Eth-Trunk23` é o agregado de TUDDO (o `Eth-Trunk24` “TUDDO TESTE” ficou fora); todas as 15 têm `counterWidth=64`/`counterSource=HC` e 0 quarentena.

## 7. Homologação real — janelas de 60 minutos

### 7.1 Run 1 (13:42:18–14:45:18 UTC, release `snmp-selective-752ee308`) — diagnósticos que motivaram `e98d149f` e `41b1cdd1`

- 383 tarefas seletivas, todas `OK`; por host: intervalo entre execuções p50 60,05–60,08 s, **p95 65,1–89,3 s**, máximo 69,2–92,1 s; `queueDelay` p50 0,9 s, p95 17,8 s, máx 32,4 s (espera por vaga quando as 4 tarefas auxiliares estavam em voo); `governorWait` p95 ≤ 0,64 s; duração p95 ≤ 1,56 s.
- Porém, no nível da **amostra gravada**, o guarda de 45 s descartou 23 ciclos (`skipped` 40 em BHE-S6750, 20 em SPO-6750, 8 em NE8, 6 em SPO-6730, 1 em BHE-F1A): 8 das 15 interfaces ficaram com p95 de intervalo de amostra 87,0–113,2 s (máx 114,3 s), média 60,2–68,1 s, 56–64 amostras na janela.
- Poller normal sem regressão: 1.007 tarefas, 0 não-OK; POLL por host p95 185,3–197,3 s; auxiliares p50 360 s (OPTICAL 359,9 s, MPLS 359,9 s, PPP 359,9 s, BGP 359,8 s — melhor que a referência pré-janela 367–381 s); virtuais 31/31 READY; 0 erros level ≥ 50.

### 7.2 Run 2 — janela oficial (14:57:43–15:57:43 UTC, release `snmp-selective-41b1cdd1`)

- **Monitor (246 amostras/15 s, 14:57:43–15:58:58 UTC):** `/ready` `ready` e `db=true` em 246/246; `/health`, Web, MCP e MCP-VSI 200 em 246/246; `gov_degraded=false` em 246/246; Fast Observer `healthy=true` em 246/246 (`failures=0`, `lateStarts=0`, `rejectedWrites=0`, `lastError=null`; `gapsOver15Seconds` 23→48 — aliasing conhecido de 10 s × 5 s; produtor sem lacunas: máx. 6,18 s entre linhas de `MitigationTrafficObservation`, 0 > 12 s); PID 33910 único e `NRestarts=0` em 246/246; 9 units `active` em 246/246; SSH do `CCR 1036 - SERVIDOR` `CONNECTED` em 246/246; 15 políticas em 246/246; `CLIENTES:30,UPLINKS BGP:4` em 246/246.
- **Coleta seletiva (journal, 369 tarefas, todas `OK`; 0 `skipped`, 0 falhas, 554 requisições GET, 923 amostras):** por host, intervalo entre execuções **p50 60,05–60,07 s**, **p95 60,19–66,14 s**, **máx. 68,06 s** (`BHE-VTA-S6750-MPLS-01`); `queueDelay` p50 0,44–0,97 s, p95 0,98–6,67 s, máx. 8,49 s (`VTA-MX204-BGP-01`); `governorWait` p95 ≤ 0,43 s; duração p95 ≤ 1,56 s. Conjunto: `observedInterval` n=364, média **60,004 s**, p50 60,063 s, **p95 61,131 s**, máx. 68,063 s; `queueDelay` p50 0,55 s, p95 1,79 s. Slots planejados distintos por host = nº de tarefas (grade preservada, sem rajadas).

| Host (grupo 60 s) | Tarefas | obs p50 (ms) | obs p95 (ms) | obs máx. (ms) | qDelay p95 (ms) | govWait p95 (ms) | dur p95 (ms) | GETs | Amostras |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BHE-VTA-F1A-BGP-01 | 61 | 60.064 | 60.199 | 61.123 | 976 | 205 | 936 | 61 | 61 |
| BHE-VTA-S6750-MPLS-01 | 62 | 60.064 | 63.051 | 68.063 | 3.124 | 430 | 1.119 | 124 | 310 |
| NE8-IXBR | 62 | 60.066 | 60.192 | 61.131 | 962 | 1 | 245 | 62 | 124 |
| SPO-EQUINIX-6730-MPLS-01 | 62 | 60.061 | 61.075 | 61.152 | 1.149 | 2 | 433 | 124 | 62 |
| SPO-EQUINIX-6750-MPLS-01 | 61 | 60.072 | 60.224 | 66.097 | 973 | 2 | 443 | 122 | 305 |
| VTA-MX204-BGP-01 | 61 | 60.049 | 66.135 | 67.106 | 6.674 | 1 | 1.559 | 61 | 61 |

- **Amostras gravadas (15 interfaces, `InterfaceMetricSample_p20261221`):** 923 amostras; todas as 15 com **n=61–62**, média **59,99–60,02 s**, **p95 60,25–66,17 s**, **máx. 61,14–68,08 s**, **0 lacunas > 90 s, 0 > 120 s**, intervalo mínimo 52,0–59,0 s, **0 duplicidades**, 100 % `counterWidth=64`/`counterSource=HC`, **0 quarentena**, **0 valores negativos**, **0 interfaces reprovadas** no crivo por interface (n ≥ 55, p95 ≤ 90 s, máx ≤ 120 s, sem lacuna > 120 s, sem dup/quarentena/negativo). Valores reais conferidos contra o período de 180 s (ex.: `100GE1/0/12` rx máx. 30,25 Gbps; `Eth-Trunk23` rx 9,55 Gbps; `ae0.3998` rx 12,42 Gbps; interfaces de baixo tráfego como `Eth-Trunk2`, `Eth-Trunk1.1043` e IX-RJ mantêm ~0 como no histórico).
- **Evento de dispositivo (não é regressão):** às 15:22–15:28 UTC o `VTA-MX204-BGP-01` (Juniper MX204) apresentou reset de contadores em 10 subinterfaces (`ae0.1136`, `ae0.3036`, `et-0/0/{0,1,2,3}.{1136,3036}`): 10 amostras `-1`/`-1` (baseline) às 15:28:07 UTC, sem taxa inventada; `ae0.1136` e `ae0.3036` ficaram sem amostra em 15:22/15:25 (593 vs 603 interfaces no ciclo). Consequência: a virtual `SAM24H-SAM01-TOTAL` (membro `ae0.3036` + `Eth-Trunk1.3036`, ambos de 180 s, fora do piloto) ficou não-`READY` por 2 buckets (15:24 e 15:27 → 24 amostras do monitor com 30/31 `READY`, 15:27:43–15:33:28 UTC) e voltou a `READY` em 15:30. Comportamento esperado (lacuna real preservada, sem zero artificial); o mesmo tipo de reset já ocorrera em 20/12 (1 amostra `-1` em `ae0.3036`).
- **Poller normal (`snmp_pilot_task`):** 974 tarefas, **0 não-OK** (POLL 368, PPP 193, MPLS 184, OPTICAL 181, BGP 30, DISCOVERY 18); **POLL por host p50 180,10–180,27 s, p95 180,32–196,50 s (pior `RNS-UAY-6720-MPLS-01`), máx. 214,43 s (`IIE-VSR-6730-MPLS-01`) — p95 por equipamento ≤ 196,5 s (critério ≤ 230 s)**; `queueDelay` POLL p95 até 17,4 s. Auxiliares: OPTICAL p50 360,2 s (p95 368,4 s), MPLS p50 359,7 s (p95 382,4 s), PPP p50 360,5 s (p95 404,7 s, máx. 601,9 s), BGP p50 359,7 s (p95 366,5 s); o `queueDelay` das auxiliares subiu (MPLS p95 81,6 s, PPP 89,4 s, BGP 189,3 s) — efeito esperado da vaga reservada/`auxHold`, sem impacto na cadência observada (p50 360 s). `DISCOVERY`: 18 tarefas OK. Pré-janela (13:00–13:26, 8 hosts): POLL p50 180,17 s / p95 197,04 s.
- **Governador (14.715 amostras/250 ms, 0 erros):** global mín. 12,004 / p05 19,44 / máx. 23 tokens (< teto 24; 0 acima, 0 negativo); POLL máx. 10,8 (= teto, 0 acima); AUXILIARY máx. 4,8; DISCOVERY máx. 2,4; **FAST mín. 3,621** (0 abaixo de 2,0; nunca zerado); 5.490 amostras com reservas; máx. simultâneas 6 (≤ 8); máx. por host 2 (≤ 2); 20 hosts vistos; 1 PID (33910); 0 amostras com staleness > 5 s.
- **Recursos (monitor):** load1 médio 0,69 / p95 1,20 / máx. 1,50; RAM disponível mín. 4.317 MB / p50 4.425 MB; API RSS 471–1.036 MB; disco 9.246 → **9.201 MB livres** (–45 MB na janela); WAL 112 MB estável; banco `netvision` 16.439 → 16.476 MB (**+37 MB em 61 min ≈ +36 MB/h**); `netvision_fast_observe` 414 MB estável.
- **Vlanif na janela:** ver §8 (`RNS-FLOR` rx 6,08–6,33 kbps, 0 neg; `RNS-UAY` rx 6,35–6,59 kbps, 0 neg; `SPO-EQUINIX-6730 Vlanif4005` rx 6,99–7,78 Gbps, tx máx. 1,19 Gbps, 0 neg/quarentena).
- **Web após a janela:** capturas recapturadas (`homolog/ui-final/`, 8 imagens, 0 erros de console/página); a tela **Coleta SNMP** (`02-coleta-snmp-somente-seletivas.png`) passa a exibir **“OBSERVADO 61 s”** para as 15 interfaces seletivas (convergência do indicador de 2 h).
- **SSH MikroTik:** `POST /api/hosts/host-a05d2f90-0daf-4d18-849f-e45e806bbdb1/test/ssh` às 16:01:29 UTC → HTTP 200, `state=CONNECTED`, `SSH RouterOS respondeu (identidade: DMZ SERVIDORES E TELEFONIA)`.
- **Parecer Run 2: GO** — todos os critérios do piloto atendidos: média de amostra ≈ 60 s (59,99–60,02 s); p95 de amostra ≤ 66,17 s (critério ≤ 90 s); máximo 68,08 s (critério ≤ 120 s); POLL normal p95 ≤ 196,50 s por equipamento (critério ≤ 230 s); governador sem violação; FAST nunca abaixo de 3,6; sem duplicidade, sem zeros artificiais, sem sobreposição de coletores; virtuais e dashboards preservados; SSH preservado; Vlanif real. Observação não bloqueante: reset de contadores no MX204 com 2 buckets de lacuna em 1 virtual (lacuna real preservada).

## 8. Correção Vlanif — validação em produção

| Interface | Antes (release anterior) | Depois (release nova; Run 1 e Run 2) |
| --- | --- | --- |
| `SPO-EQUINIX-6730-MPLS-01` `Vlanif4005` (`cmswiu5wr0259ss5ol015w3lw`, ifIndex 52, alias `VSI-PNI_GOOGLE_4005`) | 2026-12-20: 222/222 amostras com `rxBps = -1` (sentinela `ABOVE_CAPACITY` pela velocidade nominal de 1 Gbps; lacuna artificial) | 13:03–13:36 UTC: rx 5,92–6,50 Gbps, tx 0,64–0,92 Gbps, `counterWidth=64`/`HC`, 0 quarentena; Run 1: 21 amostras, rx 6,58–7,60 Gbps, tx máx. 1,07 Gbps; **Run 2: 20 amostras, rx 6,99–7,78 Gbps, tx máx. 1,19 Gbps, 0 negativas/quarentena** |
| `RNS-FLOR-6730-MPLS-01` `Vlanif3048` (`cmswiu1c301qlss5o7xelukcd`, ifIndex 65, alias `VLAN3048_L2L_UAY_RBN_CEASA`) | alternava: períodos de tráfego baixo (~4–8 kbps) eram aceitos; períodos de tráfego alto (~5 Gbps no TX; ex.: 19/12 21:00–23:59 UTC e 20/12 00:00–04:00 UTC — ex. 20/12 00:00→00:03 UTC: `outOctets` +114,35e9 em ~180 s ≈ 5,05 Gbps, `inOctets` +15,10e9 ≈ 671 Mbps) gravavam `-1` (104 amostras negativas em 19/12, 90 em 20/12) | Run 1: 21 amostras, rx 4,37–7,94 kbps, tx máx. 8,31 kbps, 0 negativas/quarentena; **Run 2: 20 amostras, rx 6,08–6,33 kbps, tx máx. 6,60 kbps, 0 negativas/quarentena** (as duas janelas caíram em período de tráfego baixo; o teto novo é comprovado na `Vlanif4005` e nos testes) |
| `RNS-UAY-6720-MPLS-01` `Vlanif3048` (`cmswiu2qv01whss5ou47esszm`, ifIndex 174, alias `VLAN3048_L2L_UAY_RBN_CEASA`) | idem: `-1` no período de tráfego alto (89 amostras negativas em 20/12 00:00–04:00 UTC); valores reais (~6,5 kbps) quando o tráfego estava baixo | Run 1: 22 amostras, rx 6,40–6,57 kbps, tx máx. 6,34 kbps, 0 negativas; **Run 2: 21 amostras, rx 6,35–6,59 kbps, tx máx. 6,36 kbps, 0 negativas/quarentena** |

Unidades: `rxBps`/`txBps` em bps. As duas `Vlanif3048` estavam em tráfego baixo (kbps) durante as janelas; o tráfego alto (~5 Gbps) ocorreu em 19–20/12, quando a guarda antiga (teto 1 Gbps) o rejeitava com `-1`. A evidência de que o teto novo aceita tráfego > 1 Gbps em `Vlanif` vem da `Vlanif4005` (7,78 Gbps gravados no Run 2) e dos testes unitários; a regra `VLAN_DEVICE_PHYSICAL_SUM` (teto = soma das capacidades físicas do equipamento, sem tolerância) vale somente para `Vlanif`/`Vlan`, na escrita e na leitura; interfaces físicas/`Eth-Trunk` mantêm a regra anterior e a proteção contra valores fisicamente impossíveis foi preservada (testes `interface-capacity`/`traffic-rate`). O Fast Observer não usa a evidência Vlanif (sem inventário no caminho) e `rxUtilization` continua baseada em `speedBps` — limitações conhecidas. Nenhum dado histórico foi recuperado ou alterado.

## 9. Gráficos e interfaces virtuais

- **Gráficos:** `POST /api/charts/v1/query` para `BHE-VTA-S6750-MPLS-01 · Eth-Trunk23` no Run 1 (13:10–13:45 UTC) retornou `source=RAW`, **`bucketSeconds=60`, `resolutionSeconds=60`**, 29 pontos, com lacunas apenas reais do período anterior às correções (13:13–13:16 e 13:20–13:22 UTC); **no Run 2 (14:58–15:57 UTC): `source=RAW`, `bucketSeconds=60`, `resolutionSeconds=60`, 59 pontos, 0 lacunas, cobertura 100 % (59/59)**. Dashboards `CLIENTES` (v30, 115 painéis) e `UPLINKS BGP` (v4, 372 painéis) abriram e renderizaram valores (capturas em §5 e `homolog/ui-final/`) sem alteração de painéis, layout, legendas, comparação 24 h ou edição; nenhum zero artificial é introduzido (lacunas seguem sombreadas).
- **Interfaces virtuais:** **31/31 `READY` ao final do Run 2**, `cadenceAuto.status=STABLE` com `currentSeconds=180`/`observedSeconds=180`; nenhuma virtual tem todos os membros no piloto 60 s (membros mistos 60/180 permanecem em 180 s conforme o modo AUTO); histórico, revisões, histerese e cooldown preservados; OLT X15 76/64 preservados. **Observação (não bloqueante):** no Run 2 o monitor registrou 24/246 amostras com 30/31 `READY` (15:27:43–15:33:28 UTC) porque a virtual `SAM24H-SAM01-TOTAL` (membros `VTA-MX204-BGP-01 ae0.3036` e `BHE-VTA-F1A-BGP-01 Eth-Trunk1.3036`, ambos de 180 s, fora do piloto) ficou 2 buckets sem amostra válida do membro `ae0.3036` durante o reset de contadores de 10 subinterfaces do MX204 às 15:22–15:28 UTC (§7.2) — lacuna real preservada, sem zero artificial; voltou a `READY` no bucket de 15:30. No Run 1, `vi_bad=0` em todas as amostras.

## 10. Impacto no servidor, SSH MikroTik e Fast Observer

- **Estabilidade e serviços:** no Run 2, 246/246 amostras do monitor com `/health`/`/ready`/Web/MCP/MCP-VSI 200, `degraded=false`, 9 units `active`, PID único 33910 e `NRestarts=0`, **0 erros `level ≥ 50`** no journal da API desde o deploy (14:57:26 UTC). O aviso crônico `falha de coleta SNMP por host` do `VTA-MX204-BGP-01` (≈ 7–12/h; 234 ocorrências em 24 h) é pré-existente e manteve a taxa histórica na janela (8 na hora 15 UTC).
- **Fast Observer:** `healthy=true` em 246/246 amostras (`failures=0`, `lateStarts=0`, `rejectedWrites=0`, `lastError=null`). `gapsOver15Seconds` subiu 23→48 (≈ 0,4/min) — é o **artefato de aliasing 10 s × 5 s** já investigado (§11): o produtor (`MitigationTrafficObservation`) não teve lacuna (máx. 6,18 s entre linhas, 0 > 12 s em 14:58–15:22 UTC); frequência preservada, sem alteração de código.
- **SSH MikroTik:** `CCR 1036 - SERVIDOR` `CONNECTED` em 246/246 amostras; `Testar SSH` revalidado ao final (16:01:29 UTC) → `CONNECTED`, identidade `DMZ SERVIDORES E TELEFONIA`.
- **Recursos do servidor (Run 2, 61 min):** load1 médio 0,69 / p95 1,20 / máx. 1,50 (Run 1: 0,66/1,30/1,71); RAM disponível mín. 4.317 MB (p50 4.425); API RSS máx. 1.036 MB; disco 9.246 → 9.201 MB livres (**–45 MB** — o backup pré-release e o crescimento normal explicam a redução desde os ~12,9 GB anteriores à publicação); WAL 112 MB estável; banco `netvision` **+37 MB/61 min ≈ +36 MB/h** (o piloto seletivo contribui ~+0,4 MB/h; 923 amostras ≈ 0,1 MB/h); `netvision_fast_observe` 414 MB estável.
- **Impacto do piloto:** +0,133 req/s nominais (≈ 8 GET/min, 554 GETs em 61 min), sem aumento de concorrência/limites; o poller normal manteve p95 ≤ 196,5 s por host. **Autonomia de disco:** com ~9,2 GB livres e ~36 MB/h (~0,86 GB/dia) de crescimento total, a autonomia é de ~10 dias sem retenção adicional — **qualquer expansão do piloto exige revisão de retenção aprovada**; nenhuma retenção/limpeza foi alterada nesta etapa.
- **Evento de dispositivo (não bloqueante):** reset de contadores de 10 subinterfaces do `VTA-MX204-BGP-01` às 15:22–15:28 UTC (baseline `-1` registrada; virtual `SAM24H-SAM01-TOTAL` 30/31 por 2 buckets e recuperada em 15:30) — preservação correta da lacuna real.

## 11. Investigação do `PERSISTENCE_ERROR` do Fast Observer (janela SSH MikroTik de 01:17 UTC)

Journal de 01:17:39–46 UTC: os 10 monitores passaram a `UNAVAILABLE/PERSISTENCE_ERROR` (2 falhas, `healthy=false` às 01:18:01 UTC), recuperando no ciclo seguinte. O log do PostgreSQL registra `WARNING: there is no transaction in progress` exatamente em 01:17:39.160 e 01:17:46.232 para `netvision_fast_observer@netvision_fast_observe` e `netvision@netvision`; o mesmo aviso ocorre esporadicamente desde 16/12 (ex.: 18/12 12:06), antes desta publicação. Ambos os stores (`PrismaObserverTrafficStore.append` e `PrismaFastTrafficStore.append`) usam `$transaction(async tx => …)` sem timeout explícito (default interativo do Prisma = 5 s; advisory xact lock + `findFirst` + `create`) — compatível com um timeout transitório de transação durante pico de I/O (checkpoint com `write=128 s` e load1 1,43 no período). Conclusão: **transitório, padrão pré-existente, sem perda de dados e sem alteração de código** (não modificar preventivamente sem causa confirmada). No Run 1 o Fast Observer ficou `healthy=true` em 252/252 amostras (`failures=0`, `lateStarts=0`, `rejectedWrites=0`); no Run 2, ver §7.2.

## 12. Limitações e pendências

- `BHE-VTA-F1A-BGP-01` `Eth-Trunk1.2193` permanece sem coleta (`UNKNOWN`/0 amostras) e fora do piloto; `NE8-IXBR` IX-RJ tem tráfego real ~0 (não é lacuna).
- `observedCadenceSeconds` da API é a mediana dos intervalos das amostras válidas dos últimos **2 h**: logo após ativar um perfil, a UI sinaliza “observado > configurado” até o histórico de 180 s sair da janela (converge para ~60 s em ~1–2 h de coleta seletiva); é um indicador de convergência, não um erro de coleta. No Run 2, ao final da janela, a tela Coleta SNMP já exibia **“OBSERVADO 61 s”** para as 15 interfaces (`homolog/ui-final/02-coleta-snmp-somente-seletivas.png`).
- `Vlanif`: `rxUtilization` continua baseada em `speedBps` (1 Gbps nominal) e o Fast Observer não usa a evidência Vlanif — limitações conhecidas, fora do escopo desta publicação. Nas duas `Vlanif3048` (RNS-FLOR/RNS-UAY) as janelas de 21/12 caíram em período de tráfego baixo (kbps); o tráfego alto (~5 Gbps) ocorreu em 19–20/12 e era rejeitado (`-1`) pela guarda antiga — a aceitação de > 1 Gbps com o teto novo foi comprovada na `Vlanif4005` (7,78 Gbps) e nos testes.
- Disco: **9,2 GB livres** ao final do Run 2 (o servidor tinha ~12,9 GB antes da publicação; o backup pré-release e o crescimento de ~36 MB/h — regime pré-existente de 18 hosts + histórico); após a limpeza do staging (~1,3 GB) ficaram **~10,46 GB livres** — autonomia de ~12 dias sem retenção adicional; a expansão do piloto para muitas interfaces exige plano de retenção aprovado antes. A estimativa do piloto é +~9 MB/dia (≈ +0,4 MB/h), absorvida no regime atual.
- **Evento de dispositivo (não bloqueante):** reset de contadores de 10 subinterfaces do `VTA-MX204-BGP-01` às 15:22–15:28 UTC → baseline `-1` registrada e 2 buckets de lacuna real em `SAM24H-SAM01-TOTAL` (recuperada em 15:30); o aviso crônico `falha de coleta SNMP por host` do MX204 (≈ 7–12/h) é pré-existente e manteve a taxa histórica.
- Teste manual de RBAC 403 (VIEWER/OPERATOR) não foi feito em produção por ausência de credencial; coberto por testes de rota.
- Override global de instalação não foi exercitado em produção de propósito (§5); coberto por testes.
- `PERSISTENCE_ERROR` do Fast Observer: causa provável transitória (timeout de transação), sem ação de código; monitorar.
- Expansão para mais interfaces/hosts e outras operadoras **não** foi feita (aguarda aprovação e revisão de retenção).
- `main` não foi alterada (`79d6ec16`); integração candidata em `prep/integracao-main-20261217`.

## 13. Instalação em outras operadoras (portabilidade)

1. Publicar release da API contendo `c5d66acc`/`545eda08` e os fixes de agendamento (`752ee308`, `e98d149f`, `41b1cdd1`) **ou** fazer cherry-pick dos commits sobre a linha de release da operadora; publicar a Web correspondente.
2. Aplicar a migration aditiva `20261220120000_snmp_selective_collection` (`prisma migrate deploy`) com backup verificado antes.
3. Criar `selective.env` com `SNMP_POLL_SELECTIVE_ENABLED=false`; manter as flags/allowlist/governador da operadora (a coleta seletiva exige poller paralelo ativo e allowlist explícita).
4. Validar a área **Coleta SNMP** (`?view=snmp-coleta`), confirmar IDs/ifIndex/estado das interfaces em produção **antes** de atribuir perfis (não usar inventário antigo), ativar a flag e os perfis gradualmente.
5. Homologar 60 min por grupo/interface com os mesmos critérios de §7 (p95 de amostra ≤ 90 s, máximo ≤ 120 s, POLL normal p95 ≤ 230 s por host, governador sem violação, virtuais/dashboards preservados).
6. Rollback: `README-rollback.txt` no diretório de rollback da operadora (flag → remover drop-ins → restart; migration aditiva pode permanecer).

## 14. Rollback

- `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt`:
  - **A)** desligar somente a coleta seletiva: `SNMP_POLL_SELECTIVE_ENABLED=false` em `/etc/netvision-snmp-pilot/selective.env` + `systemctl restart netvision-api` (dependentes: `reset-failed`/`start` de Fast Observer, MCP, MCP-VSI socket/instância, MCP-readonly) — o POLL normal 180 s retoma todas as interfaces; as 15 políticas permanecem no banco.
  - **B)** remover o drop-in `…-snmp-selective-fix3-api.conf` → volta à release `snmp-selective-e98d149f` (e assim por diante até `ssh-mikrotik-340207dd`).
  - **C)** rollback completo: remover os 4 drop-ins da coleta seletiva e o drop-in Web `…-snmp-selective-web.conf` → API `ssh-mikrotik-340207dd` + Web `4cc0de90…`; migration aditiva (3 tabelas novas) pode permanecer sem afetar a release anterior; nenhum dado histórico é apagado; remoção de políticas/tabelas somente via API (null) ou `DROP` das 3 tabelas com autorização.
- Releases anteriores preservadas intactas: `snmp-selective-545eda08`, `snmp-selective-752ee308`, `snmp-selective-e98d149f`, `ssh-mikrotik-340207dd`, `snmp-scheduler-0d5c5744`; Web anterior `4cc0de90…`.

## 15. Evidências (caminhos)

- Backup e evidências: `/var/backups/netvision/20261221-snmp-selective-545eda08/` — `pre-state.txt`, `pilot.env.pre`, `governor.env.pre`, `fast-observer.env.pre`, `api-dotenv.pre`, `pre-hashes.txt`, `new-release-hashes.txt`, `fix-release-hashes.txt`, `fix2-release-hashes.txt`, `fix3-release-hashes.txt`, `migrate-deploy.log`, `deploy-paths.txt`, `post-deploy.txt`, `dump-sha256.txt`, `backup-manifest.txt`, `*.dump`; `homolog/run1/` (Run 1: `monitor.jsonl`, `governor.jsonl`, `report.txt`) e `homolog/` (Run 2: `monitor.jsonl`, `governor.jsonl`, `report.txt`, `report.stdout`, `window-start.txt`, `window-end.txt`, `final-checks.txt`); `ui/` e `homolog/ui-final/` (capturas PNG e textos extraídos, antes e depois da janela).
- Rollback: `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt`.
- Scripts de homologação arquivados em `homolog/scripts/` (`homolog_monitor.py`, `gov_sampler.py`, `homolog_analyze.py`, `homolog-start.sh`); o staging `/root/netvision-selective-545eda08/` (~1,3 GB: build, `src.tar.gz`, `api-fix*`, `webstage`) foi removido ao final — disco do servidor ~10,46 GB livres após a limpeza.

## 16. Commits e documentação

- Código: `752ee308`, `e98d149f`, `41b1cdd1` (branch `consolidation/graficos-implantar-20261217`; publicados também em `prep/integracao-main-20261217`); base `545eda08` (inclui `c5d66acc` e `9123171d`/`340207dd`).
- Documentação: este documento + atualizações em `AGENTS.md`, `ESTADO_DO_PROJETO.md`, `HISTORICO_IMPLEMENTACOES.md`, `ROADMAP.md`, `README.md`, `COLETA_SELETIVA_SNMP.md`, `COLETORES_SNMP.md`, `INTERFACES_VIRTUAIS.md`, `HOMOLOGACOES_EVIDENCIAS.md`, `BANCO_DE_DADOS.md`, `INSTALACAO_PORTABILIDADE.md`, `CONSOLIDACAO_IMPLANTAR.md`, `SSH_MIKROTIK_ROUTEROS.md`, `PUBLICACAO_SSH_MIKROTIK_20261221.md` — commits `d50d4d15` (consolidation) e `1a0aa9d8` (merge em `prep/integracao-main-20261217`), ambos publicados no GitHub; `main` inalterada (`79d6ec16`); checkout protegido preservado (115 alterações locais de `feature/physical-ne40e-m2k-b`).

## 17. Publicação da correção SSH MikroTik na VNT (2026-12-21 15:07 UTC)

Solicitação do responsável após a homologação da IMPLANTAR: instalar na VNT a mesma correção SSH MikroTik homologada na IMPLANTAR, conferindo o acesso antes.

- **Acesso (verificado antes):** `186.232.160.198:4544` alcançável; login `guilherme` com `sudo` funcional; host `netvision` (uptime 39 dias). Nenhuma senha/segredo foi impresso ou gravado em documento.
- **Estado prévio da VNT:** API em `/opt/GMJ-NetVision-releases/vnt-hosts-perf-1feab410` (`dist/server.cjs` SHA-256 `1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0`, 1.739.846 B; PID 569099, `NRestarts=1`), drop-in `zzz…-hosts-perf.conf`; 6 units `active` (API, Web, MCP, MCP-readonly, PostgreSQL, nginx); `/health` 200 na porta 3333; `/ready` inexistente nessa linhagem; 11 hosts, sendo 4 MikroTik **todos com `sshEnabled=false`**; `DeviceSourceHealth`: SSH 5 CONNECTED / 2 FAILED / 4 DISABLED, SNMP 11 CONNECTED.
- **Por que não foi um deploy direto da consolidação:** a VNT roda uma linhagem própria (`deploy/vnt/vnt-hosts-perf-1feab410`, commit `e19a5f16`) sem os commits da consolidação (`9123171d`/`340207dd`). A fonte exata da release ativa foi **reconstruída a partir do sourcemap** (`sourcesContent`), e um **rebuild de controle** reproduziu o bundle de produção **bit a bit** (`1feab410…`, 1.739.846 B) antes de qualquer alteração. A correção SSH MikroTik foi então aplicada sobre essa fonte (4 arquivos, +197/−13): `src/infrastructure/ssh/mikrotik-routeros.ts` (novo), `ssh-client-impl.ts` (`keepaliveIntervalMs`/`keepaliveCountMax`/`execTimeoutMs`, keepalive desligado por padrão, `executeExec`, `safeError` com `level`/`timed out`), `ssh-interface-service.ts` (`testConnectivity` MikroTik via `system identity print`; `discoverInterfaces` rejeita MikroTik; `enrichOpticalPower` ignora MikroTik) e `snmp-service.ts` (`supportsSshInterfaceDiscovery` em `discoverAndPersistInterfaces`).
- **Build candidato:** `server.cjs` SHA-256 `c0b56a5f2a5abc4d25ae01aeb96b27073c1d974561a4f943f3aba4c22014530c` (1.745.009 B), map `c231f7fc…`; `node --check` OK; marcadores no bundle: `system identity print` ×2, `SSH RouterOS respondeu` ×1, `isMikroTikVendor` ×5, `SSH interface discovery is not supported` ×1, `keepaliveInterval: 2e3` ×0 (o keepalive agora só é configurado condicionalmente em `connectConfig`); conjunto de 120 literais `/api` idêntico ao da release ativa.
- **Publicação (15:06:59–15:07:14 UTC):** backup `/opt/GMJ-NetVision-backups/vnt-ssh-mikrotik-20261221T150659Z/` (hashes prévios, drop-ins, bundle anterior, patch e fonte da correção — `ssh-mikrotik-backport-vnt.patch` `cd3b1b25…`, `vnt-backport-src.tar.gz` `c2139729…`, `README-rollback.txt`); nova release `/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f` (`cp -al` da release ativa com `server.cjs`/`.map` substituídos em novos inodes — a release anterior permanece intacta); drop-in `/etc/systemd/system/netvision-api.service.d/z…-ssh-mikrotik.conf` (último na ordem); `daemon-reload` + restart; `/health` **200** às 15:07:14 UTC (`{"status":"ok","demoMode":false,"snmpPolling":true}`), **PID 570882**, `NRestarts=0`, 6 units `active`, `WorkingDirectory` = nova release, `server.cjs` ativo = `c0b56a5f…`. Sem migration (não há schema novo).
- **Validação pós-publicação:** `/api/hosts` 200 (11 hosts); `POST /api/hosts/<mikrotik>/test/ssh` → HTTP 200 `{"source":"SSH","state":"DISABLED","message":"Fonte desabilitada para este host"}`; `DeviceSourceHealth` inalterado (SSH 5 CONNECTED / 2 FAILED / 4 DISABLED; SNMP 11 CONNECTED; os 2 FAILED são pré-existentes e não são MikroTik); journal `level>=50` desde o restart = **1** ocorrência, o log pré-existente de startup `falha inesperada ao sincronizar o catálogo físico` (`Unique constraint … physicalEquipmentTemplate.name`), que também ocorre na release anterior (13:34:47 UTC) e em 14/12 — benigno, não relacionado.
- **Limitação:** os 4 hosts MikroTik da VNT estão com SSH desabilitado e sem credencial cadastrada; o `Testar SSH` retorna `DISABLED` por desenho. O fluxo `CONNECTED` com `system identity print` só pode ser exercitado habilitando SSH em um host (exige credencial e autorização) — o caminho de código é o mesmo homologado na IMPLANTAR (`9123171d`) e foi validado no bundle (marcadores) e pelos testes da suíte.
- **Rollback:** remover o drop-in `z…-ssh-mikrotik.conf`, `daemon-reload`, `systemctl restart netvision-api` → volta a `vnt-hosts-perf-1feab410` (`1feab410…`); instruções completas em `/opt/GMJ-NetVision-backups/vnt-ssh-mikrotik-20261221T150659Z/README-rollback.txt`. Nenhum equipamento de rede foi alterado; SPEEDYWAY e ITOP não foram tocadas.
