# Publicação VNT — backport de exclusão de interfaces PPPoE dinâmicas (2026-12-21)

**Status:** **PUBLICADO E HOMOLOGADO** na VNT em **2026-12-21 22:55:47 UTC** (janela de 60 min concluída em 23:57:59 UTC; verificação final em 2026-12-22 00:03–00:04 UTC). **GO para o backport de exclusão PPPoE dinâmica; memória do runtime NÃO declarada resolvida** (ver §5).  
**Release ativa:** `/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z` (`dist/server.cjs` **1.752.470 B**, SHA-256 `e2f3867ae3a1287c229a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019`).  
**Referências:** commit `2d5e6d70` (exclusão PPPoE dinâmica), `59daeb0c` (homologação/OIDs/backport), **`dc80465b`** (MikroTik não exposto como PPPoE sem evidência).  
**Escopo:** somente API VNT (backport). Não foram alterados Web, MCP, gateway, túneis, AION/HERMES, credenciais, configurações SNMP dos equipamentos, banco/schema/migrations, outras operadoras ou o checkout protegido.

## 1. Resultado e GO/NO-GO

| Item | Resultado |
| --- | --- |
| Publicação controlada VNT | **GO** — API reiniciada às 22:55:47 UTC, novo PID **584506**, `NRestarts=0`, `/health` 200, `/ready` 404 (comportamento preexistente da linhagem) |
| Schema/migrations | **35 aplicadas / 0 pendentes**; nenhuma migration aplicada; nenhuma alteração de schema; patch compatível com `Interface.ifIndex integer`, índice único `(deviceId, ifIndex)` e tabelas existentes |
| Correção SSH MikroTik | Preservada (`executeExec`, `system identity print` no bundle); nenhum arquivo SSH alterado |
| Rotas | **124 rotas `/api` idênticas** à release ativa (0 adicionadas/removidas) |
| Exclusão PPPoE dinâmica | **Homologada:** 13.136 linhas dinâmicas legadas preservadas e constantes durante toda a janela; **0 novas linhas/amostras PPPoE dinâmicas**; `Interface` 14.884 → 14.886 apenas por 2 novas `<l2tp-josenoc>` (não PPPoE) no NOC; 1.750 preservadas (1.748 + 2 L2TP) |
| Interface PPPoE total | **Huawei NE40-BNG / NE8000-BNG**: `pppSupported=true` com totais atualizando via SNMP GET direcionado (**9.761** e **39** às 00:03 UTC; 9.767/39 às 23:57); **MikroTik**: `pppSupported=false/pppOnline=0` (escalar RouterOS é PPP total, não apresentado como PPPoE) |
| Homologação de 60 minutos | **CONCLUÍDA** (22:57:59–23:57:59 UTC; 60 amostras a cada 60 s): health/Web 200 em 60/60; 0 erros no journal; 0 amostras dinâmicas; CPU média 5,09 %; mapas p95 330 ms; resultados completos em §5 |
| Memória do runtime | **Atenção / não resolvida:** RSS caiu de 4,76 GB para 391 MB no restart e evoluiu para um patamar de ~495–616 MB após warm-up (média ~543 MB após 23:20; 587 MB em 00:02); não voltou a 4,7 GB em 60 min, mas há retenção residual e leve deriva no fim — ver §5 |
| Rollback | Preparado e verificado; **não acionado** (sem regressão crítica; o backport não introduziu regressão de memória) |

## 2. Pré-publicação — verificações e baseline (22:49–22:55 UTC)

| Verificação | Evidência |
| --- | --- |
| Release ativa anterior | `vnt-ssh-mikrotik-c0b56a5f`; `server.cjs` 1.745.009 B, SHA-256 `c0b56a5f2a5abc4d25ae01aeb96b27073c1d974561a4f943f3aba4c22014530c`; PID 570882 (início 15:07:05 UTC), `NRestarts=0` |
| Schema | `_prisma_migrations`: **35 finalizadas, 0 pendentes**; `Interface.ifIndex integer`; `Interface_deviceId_ifIndex_key` único; nenhuma mudança de schema no patch; **22 migrations do consolidado não aplicadas** |
| Artefatos/hashes | Patch `vnt-pppoe-exclusao-backport.patch` 28.550 B SHA-256 `13a763e5d53671b8de9947ef9f6acf21e823db04a97b3ca202bf079040a0eb5e`; candidato esbuild 0.28.2 1.752.470 B SHA-256 `e2f3867a…`; baseline reconstruído 1.745.122 B |
| Rotas | 124 rotas `/api` no bundle ativo; 124 no candidato; 0 adicionadas, 0 removidas |
| SSH MikroTik | Marcadores `executeExec` e `system identity print` presentes no bundle candidato; `BUILD.json`/patch de 4 arquivos SSH preservados |
| RAM/disco | RAM disponível **~465–480 MB**; swap usado **408 MB**; disco **40 GB livres** (57 % usado); backup leve de **5,1 MB** (sem dump de 33 GB; sem alteração de banco/schema) |
| Backup verificável | `/opt/GMJ-NetVision-backups/vnt-pppoe-20261221T225319Z/` — `release-anterior/` (SHA cópia = SHA ativo `c0b56a5f…`), `dropins-pre/`, `pre-hash.txt`, `BUILD-anterior.json`, `patch-hash.txt`, `vnt-pppoe-exclusao-backport.patch`, `README-rollback.txt` |
| API antes da publicação | RSS **4.760.028 kB**, PSS **4.746.035 kB**, `MemoryCurrent` 4,89 GB; CPU **55,6 %** de um núcleo; **`/health` sem resposta (>8 s)**; 48–49 conexões PostgreSQL (47–48 idle); load 1,05; Web 200; MCP/gateway/túnel ativos |
| MCP principal × gateway | MCP principal (`mcp-pppoe-online-20261213`, 45.586 B): **64 ferramentas** no `tools/list` real (33 `server.js` + 23 engenharia + 8 VSI; sem `ssh_read_host`); gateway v3: **33 ferramentas** no perfil `diagnostico` (`leitura` 8; `hermes` e `openai-tunel` ativos; `chatgpt-transicao` desativado) — catálogo principal e perfil autorizado ao Hermes são distintos |
| Banco | 33 GB; `Interface` 14.884 linhas; `InterfaceMetricSample` `n_live_tup` 108.874.253, `n_tup_ins` 26.520.590, `n_tup_del` 0; `max(id)` 109.532.510; amostras recentes (50k ids) abrangendo ~3 h e 766 interfaces |
| SNMP antes | Polls em pares separados ~1 min e lacunas de ~4,3 min (ciclo efetivo irregular, até ~3,5 min de idade por host); janela de 60 s sem novos `DeviceMetricSample`/`InterfaceMetricSample` (API travada) |
| Total PPP antes | NE40-BNG **9.779** (`SNMP_HUAWEI`), NE8000-BNG **47** (`SNMP_HUAWEI`), DED **28** e RIO **2** (`SNMP_MIKROTIK`), NOC **3** (`SNMP_MIKROTIK`), CGNAT **0** (`SNMP_MIKROTIK`), demais não suportados |
| Rollback | `rollback-vnt-pppoe.sh` preparado; remove o drop-in novo, restaura `vnt-ssh-mikrotik-c0b56a5f`, `daemon-reload`/restart e confere hash/`/health` |

## 3. Publicação controlada

- **Backup:** criado e verificado antes do restart (diretório acima).
- **Build:** fonte `vnt-backport-src.tar.gz` + patch aplicado com `git apply --ignore-whitespace` (fontes da linhagem com CRLF); bundle gerado com esbuild 0.28.2, `node --check` OK, 124 rotas idênticas, marcadores SSH preservados.
- **Drop-in:** `/etc/systemd/system/netvision-api.service.d/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-pppoe-exclusao.conf` (ordena após `ssh-mikrotik.conf`, preservando os demais drop-ins).
- **Ativação:** `systemctl daemon-reload`; `systemctl restart netvision-api` em **22:55:47 UTC**; `/health` 200 a partir de 22:56:00 UTC; `MainPID=584506`, `NRestarts=0`.
- **Log de startup:** apenas o erro preexistente de `physicalEquipmentTemplate.create()` (`Unique constraint failed on name`), já conhecido da release anterior; nenhum erro novo de inicialização.
- **Não alterado:** banco/migrations (35/0), Web, MCP, gateway, túneis, equipamentos, credenciais, SNMP dos equipamentos, AION/HERMES, outras operadoras.

## 4. Homologação real — verificação funcional

- **Dinâmicas legadas:** banco mantém as **13.136** linhas dinâmicas classificadas (13.134 da auditoria + 2 criadas pelo código antigo às 22:03/22:30 UTC antes do restart), preservadas e sem exclusão. No fim da janela `Interface` total era **14.886**: 13.136 dinâmicas + **1.750 preservadas** (1.748 iniciais + 2 novas `<l2tp-josenoc>` no `RTR-CBF-ESC-CCR1016-NOC-01`, ifIndex 15990600/15990756, criadas pelo discovery normal às 23:40:03 e 23:52:03 UTC; são L2TP, não PPPoE).
- **Sem novas amostras dinâmicas:** amostras novas desde 22:55:47 UTC consultadas por `id > 109.534.036` + classificação por interface: **40.055 monitoradas / 0 dinâmicas** até 00:03 UTC (janela de 60 min: 35.663 amostras, todas monitoradas; `max(id)` 109.574.149). Nenhuma amostra em `<pppoe-*>`/`pp0.*`.
- **Novas sessões PPPoE não entram no inventário:** a contagem de interfaces classificadas como dinâmicas permaneceu **13.136** em todas as 60 amostras (`iface.total` variou 14.884 → 14.885 → 14.886 apenas pelas 2 linhas L2TP acima); nenhuma sessão PPPoE dinâmica nova foi persistida.
- **Preservação:** 1.750 preservadas incluem 704 claras + 35 PPPoE estáticas/transporte + 738 PPTP/L2TP + **271 ambíguas `if<ifIndex>` no RIO** + 2 L2TP novas no NOC; VLANs, físicas, LAGs, subinterfaces e transporte permanecem monitorados.
- **Histórico:** `n_tup_del = 0` em `Interface`, `InterfaceMetricSample` e `DeviceMetricSample`; nenhum `DELETE`/`DROP`/`TRUNCATE`/`VACUUM FULL` executado; `max(id)` de amostras avança apenas com novas gravações; banco permaneceu em **33 GB**.
- **Total online:** às 00:03 UTC, `RTR-CBF-VNV-NE40-BNG-01` **9.761** (`pppUpdatedAt` 00:03:29) e `RTR-CBF-JDM-NE8000-BNG-MPLS-01` **39** (`pppUpdatedAt` 00:03:15), ambos `pppSupported=true`, `SNMP_HUAWEI`; às 23:57 estavam 9.767/39, confirmando atualização contínua. MikroTik (RIO, DED, NOC, CGNAT) e os demais BGP/switches ficaram `pppSupported=false/pppOnline=0` (indisponibilidade explícita; não apresentam PPP total como PPPoE); 2 BNGs suportados, 9 não suportados.
- **Escopo residual do WALK:** a exclusão ocorre após o WALK/parse; `collectCounters` ainda percorre as tabelas IF-MIB completas dos equipamentos (incluindo as 13.136 linhas legadas de PPPoE dinâmico) antes de filtrar em `buildTrafficSamples`. Nenhuma linha dinâmica é processada/persistida como amostra ou status, mas o tráfego e as alocações do WALK permanecem — ver §5 (memória).
- **Distinção IF-MIB ao vivo × linhas legadas no PostgreSQL:** 13.136 são **linhas históricas armazenadas no PostgreSQL** (não sessões ativas). No audit de 2026-12-21, o IF-MIB ao vivo mostrava RIO **142** interfaces (3 `<pppoe-*>`), DED **121** (27), NOC 39 (0 `<pppoe-*>`; 2 PPTP + 1 L2TP), CGNAT 20, NE40-BNG 157 e NE8000-BNG 111 (0 dinâmicas); os demais hosts VNT e IMPLANTAR também sem dinâmicas PPPoE ao vivo (exceto 47 `<pptp-*>` no CCR IMPLANTAR). O contador agregado Huawei (~9,7 mil clientes online) é outra grandeza. O backport não persiste novas linhas/amostras PPPoE dinâmicas; o WALK ao vivo continua retornando sessões existentes, mas elas são filtradas antes de qualquer gravação/alarme/inventário operacional. Detalhes na §2.1 de [`PPPOE_MONITORAMENTO.md`](./PPPOE_MONITORAMENTO.md).
- **Coletor:** `PppPollingService` continua escalar e somente SNMP GET direcionado (nenhum WALK de sessões); Huawei NE40/NE8000 usam `1.3.6.1.4.1.2011.5.2.1.14.1.2.0`; MikroTik sem `pppOnlineOid`.

## 5. Baseline × pós-publicação (60 minutos)

**Janela oficial de monitoramento:** início **2026-12-21 22:57:59 UTC** (após o primeiro ciclo completo pós-restart e `/health` 200); duração 60 min (fim ~23:57:59 UTC). Amostras coletadas a cada 60 s em `/opt/GMJ-NetVision-backups/vnt-pppoe-20261221T225319Z/homolog/monitor.jsonl`.

### 5.1 Resultado real da janela de 60 minutos

| Métrica | Baseline (antes de 22:55:47 UTC) | Pós-publicação (22:57:59–23:57:59 UTC) | Leitura |
| --- | --- | --- | --- |
| RSS da API | **4.760.028 kB** (PSS 4.746.035 kB) | Imediato pós-restart **391.060 kB**; última amostra da janela **616.132 kB**; média 528.804 kB; após warm-up (≥23:13) **494.952–616.132 kB**, média 546.424 kB; 00:02 = 587.504 kB / PSS 557.048 kB | Queda inicial em parte é reset do restart; depois há warm-up até ~575 MB (23:12) e patamar oscilante ~495–616 MB. **Não regrediu a 4,7 GB em 60 min, mas não é possível declarar o vazamento resolvido** — ver §5.3 |
| CPU | 55,6 % de um núcleo (média de vida do PID antigo) | **5,09 %** médio (1,40–7,75 %) | Redução forte e sustentada |
| Memória disponível / swap do host | ~465–480 MB livres; swap usado 408 MB | 4.656.572–4.956.308 kB livres; swap 264.244–266.036 kB (estável, sem crescimento); `VmSwap` do processo = 0 | Sem pressão de memória no host durante a janela |
| Conexões PostgreSQL | 48–49 (47–48 idle) | 1–2 ativas / **17–31 idle** (18 no início; 31 no fim) | Pools menores em uso; sem crescimento descontrolado |
| `/health` e Web | `/health` sem resposta (>8 s); Web 200 | **60/60 health 200** (0,0015 s), **60/60 Web 200** (0,0017 s); 00:03: health 0,00095 s, Web 0,00169 s | API responsiva durante toda a janela |
| Latência de mapas (`/api/maps`) | n=134: avg **11.296 ms**, p95 **153.506 ms**, max **164.912 ms** | n=116: avg **245,6 ms**, p50 236,4 ms, p95 **329,6 ms**, max **435,5 ms** | ~46× menor na média e ~466× menor no p95 |
| Latência de public view | n=304: avg **3.000 ms**, p95 **3.379 ms**, max **163.927 ms** | n=11: avg **248,5 ms**, p50 243,6 ms, p95 **297,3 ms**, max **321,4 ms** | ~12× menor na média |
| Cadência de polling SNMP por equipamento | gap médio **154,5 s**, p95 257 s, max 268 s; 4,0 amostras de dispositivo/min | gap médio **74,5 s**, p95 **120 s**, max 125 s; **8,8 amostras/min**; 50 amostras/equipamento em 60 min | ~2,1× mais frequente e com cauda menor; 11/11 equipamentos |
| Amostras `InterfaceMetricSample` | 0 novas em 60 s (API travada); histórico recente ~459/min | **599,9/min** (35.663 na janela; 40.055 desde o restart): **100 % monitoradas, 0 % dinâmicas** | O volume maior reflete a retomada do ciclo regular de ~60–75 s; nenhuma gravação para as 13.136 dinâmicas |
| Total PPPoE online (Huawei) | NE40 9.779 / NE8000 47 | 23:57: **9.767 / 39**; 00:03: **9.761 / 39** (`SNMP_HUAWEI`) | Atualização contínua; valores variam com sessões reais; MikroTik segue indisponível explicitamente |
| Inventário | `Interface` 14.884; dinâmicas 13.136; preservadas 1.748 | 14.886; dinâmicas **13.136** (constante); preservadas **1.750** (2 L2TP novas) | Nenhuma sessão PPPoE dinâmica nova; 2 novas L2TP não-PPPoE |
| Exclusão e histórico | `n_tup_del` 0 | `n_tup_del = 0` em `Interface`, `InterfaceMetricSample`, `DeviceMetricSample`; 0 amostras dinâmicas; banco 33 GB; migrations 35/0 pendentes | Sem exclusão/limpeza/migration |
| Erros no journal | — | **0 linhas de erro** na janela de 60 min; único erro desde o restart é o aviso preexistente de startup `physicalEquipmentTemplate.create()` (`Unique constraint failed on name`) | Sem regressão nova |

### 5.2 Comparativo de desempenho e banco

- **Coleta por equipamento:** a cadência média entre amostras de `DeviceMetricSample` caiu de **154,5 s para 74,5 s** (p95 257 s → 120 s; máximo 268 s → 125 s); cada um dos 11 hosts produziu 50 amostras em 60 min. O ciclo ficou mais curto e previsível, sem timeouts/erros no período.
- **Processamento/gravação:** as 13.136 interfaces dinâmicas não geraram status, amostras, ocorrências, alarmes nem entrada em coleta seletiva; as **40.055** novas amostras desde o restart são todas de interfaces monitoradas. A taxa de ~600 amostras/min é compatível com a retomada do ciclo regular (o baseline estava travado, com 0 amostras em 60 s); o ganho desta etapa é de exclusão de inventário/carga por ciclo, não de redução absoluta de linhas/min ante a média histórica.
- **Banco:** `netvision` permaneceu em **33 GB**; `InterfaceMetricSample` com ~108,9 M linhas vivas; nenhum `DELETE`/`DROP`/`TRUNCATE`/`VACUUM FULL`; nenhuma migration aplicada (**35 aplicadas / 0 pendentes**; as 22 migrations do consolidado continuam não aplicadas).
- **Latência:** mapas e public view caíram de segundos/dezenas de segundos para **~0,25 s** (p95 ≤ 0,33 s) porque o payload/inventário carregado deixou de incluir as 13.136 sessões dinâmicas; `/api/hosts` médio 17,4 ms (n=3).
- **Memória — o que é restart e o que é efeito sustentado:** o reset do restart explica a queda imediata 4,76 GB → 391 MB; o que se observa depois é warm-up do heap até ~575 MB (23:12), seguido de patamar oscilante **495–616 MB** (média ~543 MB após 23:20; 5-min bins finais 564–579 MB; 00:02 = 587 MB). A CPU caiu ~11× e a latência ~46–12× de forma sustentada, mas **a retenção de memória não foi eliminada**: ainda há crescimento lento possível no fim da janela e o processo antigo acumulava 4,7 GB ao longo de ~7h40. Causas estruturais remanescentes desta linhagem antiga: **21+ `PrismaClient`** (pools nativos), **WALKs completos da IF-MIB** que ainda percorrem as 13.136 linhas legadas antes do filtro (o filtro é pós-WALK) e payloads/serialização de mapa. **Conclusão: GO para a exclusão PPPoE e para o backport; NO-GO para declarar o problema de memória resolvido.** O backport não introduziu regressão de memória (o padrão pré-existente era pior), portanto não há motivo para rollback por esse item; a correção definitiva de memória permanece na convergência ao código consolidado (Prisma compartilhado/poller paralelo) e em limitar o WALK na origem.

## 6. Rollback e pendências

- **Rollback preparado (não executado):** remover o drop-in novo, `systemctl daemon-reload`, `systemctl restart netvision-api`, confirmar `WorkingDirectory`/hash `c0b56a5f…` e `/health`; backup em `/opt/GMJ-NetVision-backups/vnt-pppoe-20261221T225319Z/` (script `deploy/vnt-backport-pppoe/rollback-vnt-pppoe.sh`). O backup leve (5,1 MB) permanece íntegro; não houve regressão crítica que justificasse rollback.
- **Serviços:** API PID **584506** (`NRestarts=0`, início 22:55:48 UTC; release `vnt-pppoe-20261221T225530Z`). MCP (`netvision-mcp`, PID 584508) e túnel (`netvision-tunnel`, PID 584590) foram **reiniciados automaticamente pelo systemd como dependentes** (`Requires=netvision-api.service` / `netvision-mcp.service`), sem alteração de bundle/configuração; o MCP principal mantém **64 ferramentas** (mesmo bundle `mcp-pppoe-online-20261213`, 45.586 B, `tools/list` real) e responde na porta 3335; o gateway v3 mantém **33 ferramentas** no perfil `diagnostico` do Hermes. Gateway read-only (`netvision-mcp-readonly`, PID 456786) e Web (PID 95362) **não reiniciaram**; `nginx` e `wg-quick@wg-hermes` ativos; listeners 3000/3333/3335/3344/3345/8080/80 preservados.
- **Migrations:** as 22 migrations pendentes do consolidado **não foram aplicadas** (35 aplicadas / 0 pendentes na tabela de migrations); nenhuma limpeza de histórico; nenhuma retenção alterada.
- **Histórico agregado:** proposta aprovada como arquitetura futura, agora com `onlineSum`/`onlineAvg` (média correta = `onlineSum/validSamples`) em [`PROPOSTA_HISTORICO_PPPOE_AGREGADO.md`](./PROPOSTA_HISTORICO_PPPOE_AGREGADO.md); **sem migration nesta etapa**, `device.ppp.online_history` continua `PPPOE_HISTORY_DISABLED`.
- **`search_pppoe_sessions`:** permanece indisponível; nenhuma sessão individual coletada/armazenada.
- **Memória VNT:** pendência separada de convergência ao código consolidado (Prisma compartilhado/poller paralelo) e limitação do WALK na origem; não foi alterada nesta etapa por restrição de escopo.
- **Outras operadoras:** IMPLANTAR, ITOP e SPEEDYWAY não foram alteradas nesta publicação.
- **Git:** commits `2d5e6d70`, `59daeb0c`, `dc80465b` (código/homologação) e o commit de documentação desta publicação na branch `consolidation/graficos-implantar-20261217`, integrados em `prep/integracao-main-20261217`; `main` e checkout protegido preservados.
