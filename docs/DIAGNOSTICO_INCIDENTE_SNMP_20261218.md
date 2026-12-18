# Diagnóstico do incidente SNMP de 18/12/2026 (Lote 2)

**Status:** diagnóstico concluído em **2026-12-18 16:31 UTC**, exclusivamente **somente leitura** na IMPLANTAR. As propostas P0/P1 foram posteriormente **implementadas em código/testes locais** na branch de consolidação (commits `b15b7701`, `507fb518`, `bccf0539`, `49d128b3`, `9125efa8` + documentação), sem publicação, migration, restart, alteração de allowlist ou mudança em equipamento; ver [`CORRECOES_SNMP_P0_P1_20261218.md`](./CORRECOES_SNMP_P0_P1_20261218.md) e [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md). O dry-run read-only de 17:56 UTC confirmou 25 polls/3.179 linhas de fallback (3.131 não-sentinela + 48 sentinelas), 659 pós-fallback (612 + 47 inválidas) e 19 nomes de virtuais (18 ativas + MUVVI arquivada; 0 contaminação); o valor preliminar **201 buckets/178 interfaces** não foi reproduzido por critério SQL determinístico único (ver reconciliação no documento de recuperação). **Nada foi aplicado em produção.**

**Escopo:** incidente iniciado durante o Lote 2 da expansão do coletor SNMP paralelo, entre **~14:39:30 e 15:47:11 UTC**, com impacto no coletor paralelo, no coletor sequencial, no Fast Observer e em amostras de tráfego. A allowlist permanece em **8 hosts** (4 do piloto + 4 do Lote 1); Lotes 3–4 não foram aplicados.

**Documentos relacionados:** [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md), [`COLETORES_SNMP.md`](./COLETORES_SNMP.md), [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md), [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md), [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md), [`CORRECOES_SNMP_P0_P1_20261218.md`](./CORRECOES_SNMP_P0_P1_20261218.md), [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md).

## 1. Sumário executivo

| Constatação | Estado | Evidência principal |
| --- | --- | --- |
| O incidente não foi causado por falta de recursos do servidor | **Confirmado** | CPU ~80% ociosa, load1 < 1,7, RSS ~1 GB, NIC sem erros/drops novos, UDP `RcvbufErrors=0`, PostgreSQL sem erros/locks, WAL ~112 MB |
| O volume SNMP do servidor não saturou a rede | **Confirmado** | Tráfego do `ens18` entre ~35–65 pps RX e ~39–75 pps TX durante o incidente (~5–19 KB/s, < 0,2 Mbps); ~99–101 pps TX só depois da recuperação plena |
| O incidente atingiu coletores e protocolos independentes ao mesmo tempo | **Confirmado** | Coletor paralelo (8+4 hosts), sequencial (fora da allowlist), Fast Observer em processo separado, ICMP e TCP para equipamentos falharam na mesma janela; gateway 172.20.0.1 permaneceu 0% perda |
| A causa raiz da degradação de conectividade está **além do gateway**, em caminho compartilhado de gerenciamento/trânsito | **Hipótese líder, não confirmada** | ICMP aos equipamentos com 5–30% de perda e TCP intermitente em 15:00–15:21, enquanto gateway respondia 0% perda; rota atual tem 4 saltos (172.20.0.1 → 172.16.0.249 → 172.16.0.5 → 10.200.200.253 → equipamento). Sem acesso a logs/contadores dos saltos intermediários |
| O coletor paralelo respeitou o limite de workers e não duplicou coleta | **Confirmado** | Máximo de 4 tarefas simultâneas, 0 sobreposição/duplicidade, leases ≤ 4; mas o **coletor sequencial acelerou hosts fora da allowlist** (ver §3.3) |
| A amostra de 49.152 Gbps do RNS-FLOR foi causada por **fallback silencioso para contadores 32 bits** | **Confirmado** | 25 polls em 11 hosts persistiram 3.131 linhas com contadores 32 bits (`max = 4.294.967.295`); no poll seguinte o delta contra o contador 64 bits gerou 47 amostras de taxa inválida |
| A API reiniciou 8 vezes porque `onReady` depende de SSH/descoberta de equipamento | **Confirmado** | Hook `onReady` aguarda `mitigationService.rehydrateSnapshots()` (descoberta SSH); com rede degradada passou de ~5,3 s para >10 s e estourou o timeout do Fastify em 8 inicializações; subiu às 15:07:02 UTC |
| MCP-VSI caiu por consequência do loop de reinícios da API | **Confirmado** | `PartOf=netvision-api.service` + `StartLimitBurst=5`; 8 reinícios da API em <3 min levaram o MCP-VSI a `start-limit-hit`; recuperado com `reset-failed` + start |
| Fast Observer voltou sozinho após a rede normalizar | **Confirmado** | Mesmo processo desde 17/12 21:20 UTC; `lastError=SNMP_ERROR` e `/health` 503 durante o incidente; `healthy=true` e 200 a partir de ~15:47, sem restart |
| O modo `AUTO` das interfaces virtuais não recalcula a cadência | **Confirmado** | `resolveCadence()` só roda em create/update; o avaliador usa `cadenceSeconds` armazenado; 31 virtuais permanecem em 378–392 s |

## 2. Estado atual verificado (16:31 UTC)

- **Rede/SNMP:** 18 hosts SNMP `CONNECTED` / 1 `FAILED` (`BHE-VTA-6730-MPLS-02`, falha preexistente). Todos os 18 hosts acessíveis responderam 10/10 pings; RTT médio 0,36–7,75 ms, 0% de perda. Gateway 172.20.0.1: 20/20, 0% de perda, RTT médio 0,33 ms, jitter (mdev) 0,07 ms.
- **Saltos atuais:** 172.20.0.1 (0,33 ms), 172.16.0.249 (0,33 ms), 172.16.0.5 (0,83 ms, mdev 1,75 ms), 10.200.200.253 (0,47 ms), depois o equipamento (ex.: RNS-FLOR 1,67 ms; OLT X15 4,53 ms); todos 20/20 sem perda.
- **Tarefas SNMP:** 294/294 tarefas `OK` desde 15:50 UTC (POLL 104, MPLS 56, PPP 54, OPTICAL 51, BGP 21, DISCOVERY 8); nenhum erro/timeout/skip. Cadência média POLL dos 8 hosts da allowlist: 175,4–205,3 s (OLT X15 205,3 s; ver §3.5).
- **Serviços:** API 200 (`NRestarts=8` estável), Web 200, MCP-VSI 200, Fast Observer 200 (`healthy=true`, `lastError=null`, `failures=272` congelado), MCP/MCP-readonly/PostgreSQL/nginx ativos.
- **Banco:** 55 migrations; 31 interfaces virtuais `READY`; 2 dashboards; 0 leases ativas; 22 alarmes abertos (20 preexistentes + `CEM-CEN` 14:04:57 e `BHE-MQT` 15:58:26, ambos `INTERFACE_ERRORS`/LACP fora do incidente).
- **Amostras:** 0 amostras com tráfego fisicamente impossível após 15:50 UTC; 217 linhas de baseline (`-1`) após 15:50, normais em rebase por intervalo obsoleto na recuperação dos hosts sequenciais.
- **Allowlist:** 8 hosts, concorrência 4, tráfego 180 s, auxiliares 360 s, discovery 3600 s, lease TTL 60 s; **expansão pausada**.

## 3. Linha do tempo e diagnóstico de conectividade

### 3.1 Linha do tempo (UTC)

| Hora | Evento |
| --- | --- |
| 12:57:46 | Lote 1 aplicado (8 hosts); 439/439 tarefas OK; OLT 200,88 s |
| 13:59:24 | Lote 2 aplicado (12 hosts; allowlist 12) |
| 13:59:36–14:00:44 | Após restart, todos os 12 hosts executam POLL, OPTICAL, MPLS, PPP e BGP em sequência (rajada de inicialização; §3.4) |
| 13:59–14:38 | Operação estável; tasks ~47–63/5 min; POLL 1–19 s; 0 erros |
| ~14:38:50–14:39:17 | Últimas tarefas normais: RNS-FLOR DISCOVERY 25,1 s OK; BHE-6730-01 OPTICAL 18,9 s OK; BHE-6730-03 MPLS 7,2 s OK |
| 14:39:40–14:40:23 | POLL da OLT X15 leva **43,1 s** (normal 18,6 s); primeira degradação visível |
| 14:39:55 / 14:40:17 | Primeiros `SNMP_ERROR` no fast-poller embutido da API e no Fast Observer dedicado |
| 14:40:25 | Primeiras 4 tarefas do coletor paralelo falham em sequência (NE8 ERROR, S6750 ERROR, F1A DISCOVERY TIMEOUT, BHE-6730-03 POLL TIMEOUT) |
| 14:41:37–15:47:09 | **25 polls** gravam contadores 32 bits por fallback silencioso em 11 hosts (§5) |
| 14:35–15:50 | Janela do incidente: 3.131 linhas de 32 bits; 47 taxas inválidas; 659 transições pós-32 bits (612 baselines + 47 usáveis) |
| 15:04:26 | Rollback do Lote 2 (`rollback-batch.sh rollback-batch 2`), allowlist volta a 8 hosts |
| 15:04:30–15:07:02 | **8 inicializações falhas da API** por timeout de `onReady` (10 s); sucesso na 9ª tentativa (restart #8), `APP_READY_DONE` 15:07:02,568 |
| 15:04:27–15:07:10 | MCP-VSI reiniciado junto com a API a cada tentativa; após >5 starts em 300 s entra em `start-limit-hit`; `reset-failed` + start manual às 15:07:10 |
| 15:06–15:46 | Falhas continuam mesmo com 8 hosts (incluindo hosts fora da allowlist e Fast Observer); recursos do servidor normais |
| 15:47:00–15:47:11 | Últimos `SNMP_ERROR`/falhas; recuperação plena da conectividade SNMP |
| 15:50–16:31 | 294/294 tarefas OK; 18 `CONNECTED`; 31 virtuais `READY`; Fast `healthy=true` |

### 3.2 Evidências de rede e recursos

| Indicador | Antes do incidente (12:30–14:30) | Durante (14:40–15:40) | Depois (15:50–16:30) |
| --- | --- | --- | --- |
| `ens18` RX / TX (sar, pps) | ~48–65 RX / ~32–44 TX | ~35–51 RX / ~56–76 TX | ~58–82 RX / ~80–102 TX |
| `ens18` RX / TX (kB/s) | ~12–20 / ~4–5,5 | ~5–8 / ~6–8,3 | ~10–19 / ~8,7–11,4 |
| `%ifutil` / erros / `rxdrop/s` | 0,00 / 0 / 2,33–2,38 (baseline constante) | 0,00 / 0 / 1,78–2,11 | 0,00 / 0 / 2,22–2,47 |
| CPU %idle (sar) | 77,6–80,2 | 78,4–84,8 | 77,2–82,6 |
| load1 (sar) | 0,63–0,80 | 0,30–1,66 | 1,28–1,96 (pico pós-recuperação) |
| UDP `RcvbufErrors` / `SndbufErrors` | 0 / 0 | 0 / 0 | 0 / 0 |
| Conntrack | — | 1.657–1.941 / 262.144 | 1.657 / 262.144 |
| PostgreSQL | sem erro/lock; WAL 112 MB | sem erro/lock; +20 MB/h | normal; +22,6 MB/h no Lote 1 |
| Sondas ICMP (15:00–15:21) | — | gateway 0% perda (jitter 0,9–11,4 ms); equipamentos 5–30% perda; TCP com falhas/picos de ~1 s | 18/18 hosts 10/10; 0% perda; RTT médio 0,36–7,75 ms |
| Uptime dos equipamentos do Lote 2 | — | monotônico (sem reboot) em 14:00–16:00 | — |

**Interpretação:** o servidor estava ocioso em CPU, com tráfego de rede desprezível (máximo ~100 pps / ~0,2 Mbps no pico pós-recuperação) e sem erros de NIC, UDP ou banco. O gateway respondeu sem perda durante o incidente, mas o ICMP/TCP/SNMP aos equipamentos além dele falhou de forma generalizada e simultânea, inclusive em coletores independentes (sequencial e Fast Observer em outro processo). Isso torna improvável saturação do link do servidor ou rajada SNMP do NetVision como causa primária.

**Limitação:** não há coleta contínua histórica de perda/jitter por salto, nem acesso a logs/CPU/CoPP dos equipamentos de trânsito (172.20.0.1, 172.16.0.249, 172.16.0.5, 10.200.200.253) ou dos equipamentos. A causa raiz da degradação de rede/gerenciamento **não está confirmada**; a hipótese líder é evento/limitação no caminho compartilhado além do gateway (trânsito, switch/router de gerenciamento, CoPP/CPU de dispositivo intermediário, ou outro coletor SNMP externo não visível do servidor). Confirmar com contadores/logs desses saltos e correlação temporal. Não assumir causa externa definitiva sem esses dados.

### 3.3 Por que equipamentos fora do Lote 2 também falharam

1. **Dependência compartilhada de rede:** o caminho servidor → gateway → trânsito → gerenciamento atende todos os 18 equipamentos. Os logs mostram falhas simultâneas em hosts da allowlist (piloto/Lote 1/Lote 2), nos 6 hosts ativos do sequencial e no Fast Observer (processo separado) — não restritas aos 4 hosts novos.
2. **Aceleração não intencional do coletor sequencial:** o `SnmpPoller` legado roda em laço de 60 s (`SNMP_POLL_INTERVAL_SECONDS=60`) sobre os hosts fora da allowlist, com concorrência 1. Com menos hosts na allowlist, o laço termina mais rápido e passa a repetir mais cedo. Mediana observada de intervalo entre amostras:
   - Lote 1 (8 na allowlist, 10 ativos no sequencial): **179–210 s**;
   - Lote 2 pré-incidente (12 na allowlist, 6 ativos no sequencial): `BHE-LIKEE` **60,2 s**, `BHE-MQT` **76,6 s**, `CEM-CEASA` **89,8 s**, `CEM-CEN` **104,3 s**, `SBA-GEN` **112,4 s**, `SPO-6730` **99,8 s** — ou seja, **60–112 s**, quase o dobro/triplo da carga de polls nesses equipamentos;
   - durante o incidente: 389–1.664 s (timeouts/hang);
   - após rollback: 175–255 s.
   Isso mostra que a expansão da allowlist **aumentou a frequência dos equipamentos que deveriam permanecer inalterados**. Não há evidência de que isso sozinho tenha causado o incidente (tráfego total do servidor continuou baixo), mas é um defeito confirmado do coletor e explica maior exposição dos hosts fora do Lote 2.
3. **Laço sequencial sem timeout por host:** `SnmpPoller.runLegacyOnce()` aguarda `snmp.pollHost(host)` sem `Promise.race`/timeout de host; cada operação SNMP individual tem timeout de 5 s × 2 retries (até ~15 s), mas um host lento com várias walks pode prender o laço e atrasar todos os seguintes (gaps de 389–1.664 s durante o incidente).
4. **Fast Observer e fast-poller embutido da API** continuaram consultando F1A durante todo o incidente; o Fast Observer dedicado usa processo e banco de observação próprios e **não compartilha lease/limite com o coletor principal** (§3.6).

### 3.4 Rajadas, sincronização e disputa no coletor paralelo

- **Concorrência:** máximo de 4 tarefas simultâneas em todas as janelas (pool de 4 workers); nenhuma sobreposição/duplicidade por host; leases máximos 4; 0 `SKIPPED`. O filtro `hostAllowlist` exclui corretamente os hosts do coletor legado.
- **Rajada de inicialização (confirmada):** `ensureStates()` inicializa `POLL`, `OPTICAL`, `MPLS`, `PPP` e `BGP` com `nextDueAt = now`. Em 13:59:36–14:00:44, após o restart, todos os 12 hosts executaram POLL e, em seguida, todas as tarefas auxiliares em sequência (47–63 tarefas por 5 min contra 35–43 antes). Não foi a causa do início do incidente (40 min depois), mas é uma rajada previsível a cada restart e deve ser eliminada com fase inicial distribuída.
- **Disputa entre coletores:** o coletor paralelo e o legado são separados por allowlist no mesmo processo; não há disputa por host. Porém:
  - o **Fast Observer dedicado** (`mitigation-fast-observer-main.cjs`, pid 1152126) consulta F1A a cada 10 s e grava em `netvision_fast_observe`, **sem `SnmpHostLease` e sem rate limit compartilhado**;
  - a **API** também mantém `FastTrafficPoller` embutido sobre F1A a cada **5 s** (`MITIGATION_FAST_NORMAL_SECONDS=5`, `MITIGATION_FAST_MAX_INTERFACES_PER_DEVICE=32`, lotes de 4), com lease próprio (`netvision:fast-poller:IMPLANTAR`) que não coordena com o observer dedicado. Há, portanto, **duas coletas FAST sobre F1A** além do POLL de 180 s.
- **Taxa de requisições:** não há contador de PDUs SNMP por segundo no código/logs; o limite superior medido é o tráfego do `ens18`: 39–44 pps TX antes do Lote 2, 44–47 pps no início do Lote 2, 56–76 pps durante o incidente (retries/timeouts) e 80–102 pps após a recuperação. Isso é ordens de grandeza abaixo de saturação de enlace e não indica rajada de rede. Ainda assim, **não existe limite global de requisições SNMP/PDUs/s**: o teto de 4 workers limita hosts em paralelo, não PDUs por walk nem a soma com o coletor legado e os dois Fast pollers.
- **Retry/backoff:** `ParallelSnmpPoller` em erro agenda `finishedAt + backoffMs`, onde `backoffMs = min(900 s, 180 s × 2^(falhas-1))` → **180 s, 360 s, 720 s, 900 s**. Isso é um **backoff de falha mais longo que a cadência normal**, atrasando a recuperação e criando gaps de até ~28 min observados após o rollback (`VTA-MX204` 1.739 s). Não há retry curto separado.
- **Isolamento de host lento:** `hostTimeoutMs=90 s` encerra a tarefa, invalida fence, cancela sessões SNMP e libera lease; nos dados analisados os hosts retomaram tarefas depois, mas no branch de timeout `state.busy` só é liberado quando a promise bruta assenta (`settled.then`), não imediatamente no timeout — se o cancelamento não liquidar a promise, o host pode ficar ocupado indefinidamente. A validar/endurecer no código.

### 3.5 Cadência real e agendamento

- **Cadência medida (Lote 1):** 185,0–200,9 s médios; OLT X15 **200,88 s** (p95 223,76 s) porque a duração do POLL (18,79 s) entra na cadência. Após a recuperação (15:50–16:30): F1A 187,0 s, NE40 194,0 s, S6750 180,2 s, OLT **205,3 s** (média, com p95 a confirmar), NE8 175,4 s, RNS-UAY 188,0 s, SPO-6750 183,1 s, MX204 190,8 s.
- **Causa:** `nextDueAt = finishedAt + jittered(interval)` em sucesso; a duração do poll + espera na fila + jitter entram na cadência. Para 180 s nominais, hosts com poll de 18–20 s ficam em ~200–205 s.
- **Proposta (não implementada):** agendamento por **vencimento planejado**, descrito em §6.

## 4. Recuperação dos serviços

### 4.1 API — 8 inicializações falhas e `onReady hook timed out`

- **Causa confirmada no código:** em `routes.ts` (hook `onReady` registrado quando `automationStore` existe), com `lifecycleSettings.enabled` verdadeiro, o hook executa:
  1. `await mitigationService.rehydrateSnapshots()` — descoberta **read-only via SSH/Huawei** dos devices com profiles (F1A), gravando snapshot de discovery; se `failed>0` ou `succeeded===0`, lança `PILOT_SNAPSHOT_UNAVAILABLE`;
  2. `await lifecycle.reconcile()` — se houver escopo `ACTIVE`, faz leitura física via SSH (`deps.physical`) antes de concluir; mesmo sem escopo ativo, abre transações no `automationStore` (`pg_advisory_xact_lock(793710029)`).
- **Configuração efetiva:** embora um drop-in declare `MITIGATION_AUTO_LIFECYCLE_ENABLED=0`, os `EnvironmentFile` são aplicados depois e o processo efetivo tem `MITIGATION_AUTO_LIFECYCLE_ENABLED=1`, `MITIGATION_AUTO_EXPANSION_ENABLED=1`, `MITIGATION_AUTO_PERSISTENCE_ENABLED=1`, `MITIGATION_FAST_AUTO_ALL_ENFORCE_ENABLED=1`, `MITIGATION_FAST_NORMAL_SECONDS=5`, `MITIGATION_MODE=AUTO`, `MITIGATION_LIVE_WRITE_ENABLED=true`, `MITIGATION_AUTO_EXECUTION_ENABLED=1` (`/proc/1342008/environ`). O hook de lifecycle, portanto, está ativo. `systemctl show -p Environment` não mostra os valores de `EnvironmentFile`; é preciso conferir o ambiente efetivo do processo.
- **Evidência de tempo:**
  - boot normal (12:57:50): `APP_READY_START` → primeiro log do hook seguinte (`auto: recuperacao...`) = **5,34 s**; `APP_READY_DONE` em 8,4 s;
  - boot normal (13:59:28): **5,43 s**;
  - tentativa pós-rollback (15:06:51): **9,10 s** (rede degradada; SSH concluiu antes de 10 s);
  - 8 tentativas entre 15:04:30 e 15:06:32: `MAIN_ERROR` **“A callback for 'onReady' hook timed out”** exatamente ~10 s após `APP_READY_START`, exit code 1; systemd reiniciou (`NRestarts=8`); 9ª inicialização (15:06:50) completou `APP_READY_DONE` às **15:07:02,568** e `LISTEN_DONE` às 15:07:02,589.
  - **Correção documental:** são **8 inicializações falhas** (start inicial + 7 restarts) e sucesso no restart #8; registros anteriores que citavam “7 tentativas falharam” estavam imprecisos.
- **Problema de arquitetura:** uma falha de comunicação com equipamento **não deveria impedir a inicialização da API**. O startup não pode depender de SSH/descoberta de dispositivo; deve concluir com a API saudável e marcar o subsistema de mitigação como `DEGRADED`/`lifecycleReady=false` (fail-closed para ações, sem derrubar HTTP/MCP/Web). `rehydrateSnapshots()` deve ser assíncrono/não bloqueante ou ter timeout estrito menor que o orçamento de boot, com retry em background; `reconcile()` não deve executar SSH dentro do `onReady`.

### 4.2 MCP-VSI

- Unidade `netvision-mcp-vsi.service` tem `PartOf=netvision-api.service`, `Requires=netvision-mcp-vsi.socket`, `StartLimitIntervalSec=300`, `StartLimitBurst=5`.
- A cada reinício da API, systemd reiniciou socket + serviço; o sandbox-check e bind ocorreram com sucesso em cada ciclo, mas após 5+ starts em 300 s o serviço entrou em `start-limit-hit`. Em 15:07:10, após o sucesso da API, foi necessário `systemctl reset-failed netvision-mcp-vsi` + start manual.
- **Correção recomendada:** não é necessário afrouxar segurança; ajustar a política de restart/limit ou fazer o rollback/restart de API tratar `reset-failed` das unidades dependentes (o script já foi endurecido nesse sentido), e principalmente eliminar o loop de reinícios da API. Avaliar `PartOf` apenas para `stop` ou `Restart=` com orçamento compatível com o número de reinícios da API.

### 4.3 Fast Observer e recuperação automática

- O Fast Observer dedicado permaneceu ativo (mesmo pid 1152126 desde 17/12 21:20 UTC). Durante o incidente, `healthy=false`, `lastError=SNMP_ERROR`, `/health` 503; `failures` subiu de 1 (14:39) para **272** às 15:47:18, e parou de subir depois. Não houve restart; a recuperação foi automática quando a rede normalizou.
- O fast-poller embutido da API também registrou `SNMP_ERROR` de 14:39:55 a 15:47:00 e recuperou sem intervenção.
- O **503** durante o incidente é comportamento coerente do health check (indica observação degradada) e não uma falha do processo; para operação, separar `liveness` (processo/porta) de `readiness`/qualidade SNMP no monitoramento.

## 5. Integridade do tráfego — amostra de 49.152 Gbps

### 5.1 Causa raiz confirmada

1. Em `snmp-service.ts` (`collectCounters`), os walks de `ifHCInOctets`/`ifHCOutOctets` usam `safeWalk()`, que **captura qualquer erro e retorna `[]`**. Se **um** dos dois walks HC falhar/retornar vazio, o código executa fallback para os contadores legados de **32 bits** (`ifInOctets`/`ifOutOctets`) para ambos os sentidos, e persiste esses valores como se fossem contadores de 64 bits.
2. Durante o incidente, **25 polls em 11 hosts** (`14:41:37–15:47:09 UTC`) persistiram **3.131 linhas** com contadores 32 bits; o maior valor gravado em qualquer uma é **4.294.967.295** (2³²−1), confirmando a origem. Distribuição: `CEM-CEASA` (31 linhas, 14:41:37), `RNS-UAY` (7, 14:47:45), `BHE-VTA-NE40` (69 × 4 polls: 14:48:04, 14:56:55, 15:02:16, 15:08:04), `RNS-FLOR` (41, 14:48:56; 41, 15:22:46), `BHE-LIKEE` (33, 14:59:49), `BHE-MQT` (13, 15:08:40), `F1A` (83 × 5 polls: 15:10:59, 15:14:53, 15:19:09, 15:23:55, 15:41:34), `SPO-6750` (18, 15:23:45), `OLT X15` (43 × 3: 15:24:04, 15:32:37, 15:37:00), `NE8` (19, 15:37:42), `BHE-S6750` (52, 15:47:09). Totais: **1.436 baselines (`-1`), 1.520 zeros, 175 taxas positivas usáveis**; destas, **146** estão em interfaces cujo contador já havia ultrapassado 2³² antes do incidente (3 hosts, 96 interfaces) e são claramente inválidas.
3. No poll seguinte com contadores 64 bits, o delta entre o valor real e o baseline 32 bits aleatório produz uma taxa gigantesca. Se a taxa exceder a capacidade conhecida da interface, `evaluateTrafficRate` marca baseline (`-1`); se **não** exceder, ou se **`speedBps` for 0/nulo** (interfaces lógicas/Eth-Trunk), a amostra é aceita como válida.
4. **`speedBps=0` desativa o teto de capacidade:** `acceptedTrafficLimitBps(0)` retorna `null`; `evaluateTrafficRate` não rejeita; `isUsableTrafficSample` com `limitBps=null` só rejeita `-1`. O salto de contador é **para cima** (`current > previous`), então a regra de `DISCONTINUITY` não dispara; o intervalo de 313,7 s é menor que `STALE_COUNTER_SAMPLE_SECONDS=900`, então `STALE_INTERVAL` também não dispara.
5. **Não houve reboot/reset:** uptime dos equipamentos do Lote 2 (incluindo RNS-FLOR, 32.895.019→32.902.006 s) é monotônico em 14:00–16:00; não há troca de ifIndex; o `inOctets`/`outOctets` real do RNS-FLOR já era grande antes (ex.: Eth-Trunk1/100GE0/0/3 = 1.927.522.315.590.187 octetos) e voltou ao valor correto depois.

### 5.2 Amostras fisicamente impossíveis e outras amostras afetadas

**3 amostras visivelmente impossíveis (RNS-FLOR, poll de 14:54:10, `speedBps=0`):**

| Interface | rxBps | txBps | `speedBps` | Valor |
| --- | ---: | ---: | ---: | --- |
| `Eth-Trunk1` | 49.152.493.914.087 | 11.359.202.172.749 | 0 | **49,15 Tbps / 11,36 Tbps** |
| `Eth-Trunk14` | 77.542.449.388 | 381.469.422.626 | 0 | 77,5 Gbps / 381,5 Gbps |
| `Eth-Trunk15` | 13.489.867.159.190 | 86.258.636.887.822 | 0 | **13,49 Tbps / 86,26 Tbps** |

**Todas as 47 amostras usáveis inventadas** (poll 64 bits imediatamente após baseline 32 bits; 6 hosts):

- `RNS-FLOR-6730-MPLS-01` (14:54:10; 7): `Eth-Trunk1` (49,15 T / 11,36 T), `Eth-Trunk14` (77,5 G / 381,5 G), `Eth-Trunk15` (13,49 T / 86,26 T), `100GE0/0/4` (328,6 M / 5,15 G), `Eth-Trunk25` (328,6 M / 5,15 G), `Eth-Trunk23.901` (985,7 M / 1,53 G), `Vlanif162` (0 / 109,5 M);
- `BHE-VTA-NE40-BRAS-01` (15:12:34 e 15:30:51; 17): `Eth-Trunk3.1002` (18,3 G / 67,6 G e 16,5 G / 61,1 G), `Eth-Trunk3.2200` (27,3 G / 49,4 G e 24,6 G / 44,6 G), `Eth-Trunk3.3005` (1,91 G / 16,8 G e 1,72 G / 15,1 G), `Eth-Trunk3.3052` (12,7 G / 80,5 G e 11,5 G / 72,8 G), `Eth-Trunk3.3532` (2,92 G / 36,7 G e 2,64 G / 33,1 G), `Eth-Trunk3.3668` (31,9 G / 32,1 G e 28,8 G / 29,0 G), `Eth-Trunk3.3977` (6,61 G / 44,3 G e 5,96 G / 40,0 G), `Eth-Trunk3.3935` (39,3 G / **159,65 G** em 15:30:51), `GigabitEthernet0/3/5.250` (8,13 G / 254 M e 7,33 G / 229 M);
- `BHE-VTA-F1A-BGP-01` (15:28:20 e 15:45:21; 20): `Eth-Trunk100.602`, `Eth-Trunk1.3023`, `Eth-Trunk1.3031`, `Eth-Trunk1.3050`, `Eth-Trunk1.3054`, `Eth-Trunk1.3071`, `Eth-Trunk1.3675`, `Eth-Trunk2`, `GigabitEthernet0/0/0`, `GigabitEthernet0/1/0` (ambas as rodadas; valores ~0,13–1,82 Gbps);
- `SPO-EQUINIX-6750-MPLS-01` (15:28:29; 1): `Eth-Trunk10.1983` (27,5 G / 0);
- `NE8-IXBR` (15:41:40; 1): `Eth-Trunk1.1505` (288 M / 40,4 G);
- `BHE-VTA-S6750-MPLS-01` (15:49:59; 1): `MEth0/0/0` (404 M / 103 bps).

Além dessas, **659 transições** imediatamente após baseline 32 bits foram gravadas como baseline (`-1`) — 612 delas invisíveis por filtro de sentinela, mas parte do mesmo evento — e as **3.131 linhas dos 25 polls de 32 bits** contêm contadores `inOctets`/`outOctets` incorretos (1.436 `-1`, 1.520 zeros, 175 taxas positivas; 146 em interfaces de contador >32 bits, máx. 127,2 Mbps).

### 5.3 Contaminação de agregados e interfaces virtuais

- **InterfaceMetricHourly:** os 47 samples usáveis inválidos contaminaram **201 buckets interface-hora** (178 interfaces) nos buckets de **14:00 e 15:00 UTC**; exemplos: `RNS-FLOR Eth-Trunk1` 14:00 `rxMax=49.152.493.914.087`, `rxAvg=3.780.961.070.314` (13 amostras); `Eth-Trunk15` 14:00 `txMax=86.258.636.887.822`, `rxAvg=1.037.682.089.168`; `NE40 Eth-Trunk3.3935` 15:00 `txMax=159.654.018.420`; `NE8 Eth-Trunk1.1505` 15:00 `rxMax=40.431.036.011`; `SPO Eth-Trunk10.1983` 15:00 `rxMax=27.529.041.609`. As 175 taxas positivas dos próprios polls de 32 bits também precisam ser excluídas na revisão dos buckets 14:00/15:00.
- **InterfaceMetricSample:** 47 amostras usáveis inválidas + 3.131 linhas de contadores 32 bits + 659 transições; **nenhuma amostra impossível após 15:50 UTC** (verificado até 16:35).
- **Interfaces virtuais:** **não foi encontrada contaminação** em `VirtualInterfaceSample`/`VirtualInterfaceHourly`: nenhuma amostra virtual >100 Gbps ou negativa; a verificação de 15:35–16:00 encontrou **0** amostras virtuais usando amostra membro inválida (nem no bucket nem por `HOLD_WITHIN_CADENCE`). As virtuais ficaram `DEGRADED` durante o incidente e voltaram a `READY` após 15:47. Porém **19 virtuais** têm membros em interfaces que tiveram amostras inválidas (ex.: `UAY-NET-IP-TOTAL`, `GTVI-TELECOM-TOTAL`, `FALCONNET-CDN-TOTAL`, `CIRION-TOTAL`, `DOS-LINKS-TOTAL`, `TUDDO-TOTAL`, `SEABORN-IP-TOTAL`, `ITOP-BH-TOTAL`, `SAM24H-SAM01-TOTAL`); devem ser revalidadas após a correção dos dados.
- **Gráficos/dashboards:** `CLIENTES` v30 e `UPLINKS BGP` v4 não foram alterados; buckets horários contaminados podem aparecer em visões que usam `InterfaceMetricHourly` até a correção aprovada.

### 5.4 Procedimento de correção proposto (não executado — requer aprovação)

1. **Backup verificado** das tabelas envolvidas (`InterfaceMetricSample`, `InterfaceMetricHourly`, `VirtualInterfaceSample`, `VirtualInterfaceHourly`, `VirtualInterfaceBackfillJob`) antes de qualquer escrita; registrar hashes/contagens.
2. **Identificar por ID** (sem apagar) as linhas nas janelas:
   - 25 polls de 32 bits (critério: `inOctets <= 4.294.967.295 AND outOctets <= 4.294.967.295` em hosts/polls identificados, com `pre_max > 4.294.967.295`);
   - 47 amostras usáveis após baseline 32 bits (lista acima);
   - 659 transições (`-1`) e 3.131 linhas de 32 bits.
3. **Quarentena sem exclusão:** adicionar marca de invalidade/auditoria (tabela de quarentena ou coluna aditiva `invalidReason`/`qualityFlag` — migration aditiva futura, se aprovada) ou manter as linhas brutas e passar a excluí-las por regra de leitura; **não apagar histórico**.
4. **Reagregar** `InterfaceMetricHourly` dos buckets 14:00 e 15:00 UTC a partir das amostras brutas, excluindo as linhas inválidas e aplicando validação física (inclusive para `speedBps` desconhecido, com teto global configurável); recalcular `rawCount`/`sampleCount`/min/max/médias.
5. **Validar/rebuildar** as 19 virtuais com membros afetados e seus agregados horários; confirmar 0 contaminação e preservar histórico.
6. **Correções de código (pré-requisitos):**
   - `safeWalk` deve distinguir **erro** de **vazio**; falha de walk HC obrigatório deve falhar o POLL, não cair silenciosamente em 32 bits;
   - persistir/rastrear a **largura do contador** por amostra/baseline; nunca comparar 64 bits contra baseline 32 bits; se fallback 32 bits for legítimo (equipamento sem HC), usar aritmética 32 bits com detecção de wrap e `speedBps` obrigatório;
   - aplicar teto físico global quando `speedBps` for 0/nulo (ex.: máximo configurável por classe/operadora) e rejeitar taxa acima do teto na escrita **e** na leitura (`isUsableTrafficSample`);
   - exigir consistência entre polls consecutivos (2 amostras válidas) antes de publicar taxa após baseline/erro; não persistir valor se a capacidade não for comprovável;
   - testes: fallback 32 bits, `speedBps=0`, salto de contador para cima, baseline 32→64, intervalo 313 s, Counter64 sentinela, agregação horária e virtual.

## 6. Cadência das interfaces virtuais (modo AUTO)

**Causa confirmada:**

- `resolveCadence()` em `virtual-interface-service.ts` só é chamado em `create()` e em `update()` quando membros/cadência mudam; `effectiveCadences()` usa `observedCadenceSeconds()` (mediana dos intervalos dos **timestamps** dos últimos 24 h) e `chooseVirtualCadenceSeconds()` escolhe o **maior** valor entre os membros (o mais lento), com fallback `SNMP_POLL_INTERVAL_SECONDS=60`.
- O avaliador (`evaluateDue`/`evaluateLive`/`evaluateRaw`) usa sempre `record.cadenceSeconds` persistido; **não há recálculo periódico** quando os membros aceleram. Por isso as 31 virtuais permanecem em **378–392 s** (distribuição: 378 s ×14, 380 s ×9, 381 s ×1, 384 s ×3, 385 s ×2, 389 s ×1, 392 s ×1) mesmo com membros em ~180–200 s; na criação/edição, a mediana de 24 h ainda refletia a cadência antiga (~375–385 s).
- O `max` entre membros é conservador contra zeros artificiais, mas impede melhorar a resolução quando parte dos membros acelera; `observedCadenceSeconds` inclui todos os timestamps (inclusive lacunas/backfill) e não é robusto a mudanças recentes.

**Solução definitiva proposta (não implementar sem aprovação):**

1. **Medir cadência por membro** com estimador robusto sobre janela recente (ex.: últimos 6 h ou últimas 50 amostras **válidas**): mediana dos intervalos consecutivos, descartando lacunas > 2,5× a mediana local e amostras inválidas/baseline; calcular `effectiveSeconds` por membro e por **perfil/fonte** (paralelo, sequencial, seletivo 60 s).
2. **Reavaliar AUTO periodicamente** (ex.: a cada 30–60 min ou quando a mediana de um membro mudar >20%), com **histerese**: só trocar se o candidato for estável por 3 avaliações consecutivas e diferir >15% do valor atual; intervalo mínimo entre trocas (ex.: 60 min) e cooldown; se faltar dado (incidente), manter a cadência atual (não oscilar).
3. **Escolher cadência compatível com membros heterogêneos:** usar uma escada discreta (60, 120, 180, 240, 300, 360, 600, 900 s) e selecionar o menor valor ≥ cadência efetiva do **membro mais lento** (cada bucket contém ao menos uma amostra de cada membro; membros mais rápidos são **média** dentro do bucket, sem repetir pontos nem criar zeros). Alternativa opcional futura: perfil `FAST` separado quando **todos** os membros tiverem 60 s; nunca calcular 60 s com membro de 360 s sem regra explícita. Para 60 s seletivo, o mesmo resolvedor já suporta misturas (ex.: 60/180/360 → 360 s; se todos 60 s → 60 s).
4. **Preservar histórico e evitar duplicidade:** troca de cadência vale só para **buckets futuros**; registrar revisão/efetivação (`cadenceEffectiveFrom`/auditoria); não reescrever samples antigos; ao trocar a grade, iniciar no primeiro limite `ceil(now/cadence)` estritamente maior que o último `timestamp` gravado; nunca inserir dois pontos no mesmo timestamp; usar upsert idempotente e `lastComputedBucketStart` para não sobrepor.
5. **Sem zeros artificiais:** manter `HOLD_WITHIN_CADENCE` com tolerância baseada na cadência real do membro (não só na cadência da virtual); bucket sem todos os membros continua lacuna/`DEGRADED`; zero só quando coletado; validar com o validador de equivalência existente (262/262 no Lote 1) e com a comparação Zabbix/Grafana.
6. **Expor** `cadenceMode=AUTO`, `cadenceSeconds` atual, `observedMemberCadenceSeconds` e última avaliação no DTO/Web; registrar auditoria de cada mudança.

## 7. Agendamento SNMP — substituir `finishedAt + intervalo` por vencimento planejado

**Proposta (não implementada):**

- Por host/tarefa, manter `originAt` e `plannedDueAt` (slot planejado), não apenas `nextDueAt = finishedAt + intervalo`.
- **Inicialização:** `plannedDueAt = now + phase(hostId, task)`, com `phase` determinístico em `[0, interval)` (hash) para POLL; auxiliares distribuídos em `[0, auxiliaryInterval)`; DISCOVERY em `lastDiscoveryAt + discoveryInterval` (ou fase se inválido). Elimina a rajada de startup (todas as tarefas auxiliares `dueAt=now`).
- **Sucesso:** `nextSlot = plannedDueAt + interval`; `nextDue = nextSlot + jitter(slot)` com jitter ±15% (hash do slot para reprodutibilidade). Se `nextDue < finishedAt + guard` (ex.: 5 s), **pular** para o primeiro slot futuro (`k = ceil((finishedAt + guard - originAt)/interval)`), sem catch-up e sem rajada. A cadência fica ancorada no slot planejado: poll de 18,8 s não desloca a grade; OLT deve ficar ~180–185 s em vez de ~200–205 s.
- **Ocupado/fila:** se o host estava `busy` ou o worker não estava livre no slot, não enfileirar múltiplos slots; ao liberar, se o slot já passou, avançar para o próximo slot futuro (executar no máximo 1 vez, sem compensar ciclos perdidos).
- **Erro/timeout:** backoff **curto e separado** (ex.: 15, 30, 60, 120, 300 s com jitter, teto configurável) em vez de 180/360/720/900 s; após sucesso, resetar falhas e reancorar ao próximo slot da grade; impedir rajada de retries com jitter + token bucket global.
- **Preservar:** `SnmpHostLease` (TTL 60 s, heartbeat 20 s, fencing antes de persistir), `state.busy` por host (e liberar `busy` explicitamente no timeout/cancelamento), limite de concorrência 4, jitter, prioridade POLL > auxiliares, backoff para hosts indisponíveis, ausência de sobreposição.
- **Limite global de requisições:** adicionar token bucket configurável no cliente SNMP/serviço (`SNMP_MAX_PDUS_PER_SECOND`, `SNMP_MAX_IN_FLIGHT_PER_HOST`), compartilhado entre coletor paralelo, legado e Fast — ou ao menos consolidar Fast embutido + Fast Observer em um único dono/lease e limitar PDU/s por processo; considerar limitador distribuído (PostgreSQL/Redis) se mais de um processo coletar SNMP. O teto de 4 workers não limita PDUs de walks nem a soma dos coletores.
- **Testes:** unidade para slot/jitter/skip sem catch-up, duração > intervalo, host ocupado, timeout/cancelamento, lease/fencing, backoff curto, startup distribuído, limite global; integração com PostgreSQL e homologação em 1 host/4 hosts antes de reativar lotes.

## 8. Plano de correção priorizado (aguardando aprovação)

| Prioridade | Correção | Arquivos principais | Critério de aceite |
| --- | --- | --- | --- |
| **P0** | Fallback 32 bits: não silenciar erro de HC; rastrear largura de contador; teto físico para `speedBps=0`; filtro na escrita e leitura; quarentena/reagregação histórica (§5.4) | `snmp-service.ts`, `snmp-client-impl.ts`, `traffic-rate.ts`, agregação horária, scripts de correção | 0 amostras > capacidade/teto global; nenhuma taxa publicada contra baseline de largura diferente; testes de regressão; histórico 14:00/15:00 corrigido após backup/aprovação |
| **P0** | Startup da API sem dependência de dispositivo: `rehydrateSnapshots`/`reconcile` fora do `onReady` bloqueante; falha de SSH vira `DEGRADED`/`lifecycleReady=false`, API sobe; timeout de boot estrito | `routes.ts`, `mitigation-service.ts`, `auto-lifecycle.ts` | API sobe em <3 s mesmo com 100% de perda SSH/SNMP; `/health` 200; AUTO fail-closed; teste de boot com dispositivo inacessível |
| **P0** | Coletor legado: cadência por host (não acelerar quando allowlist cresce), timeout por host e cancelamento, lease/fencing; sem bloquear o laço | `snmp-poller.ts`, `snmp-service.ts` | 6 hosts fora da allowlist mantêm ~180–200 s (não 60–112 s); um host inacessível não atrasa os demais além do timeout |
| **P0** | Agendamento planejado + backoff curto + jitter/fase inicial + limite global de PDUs/s; consolidar fast pollers/lease | `snmp-parallel-poller.ts`, `snmp-poller.ts`, `fast-traffic-poller.ts`, `snmp-client-impl.ts`, `routes.ts` | OLT ~180–185 s; 0 sobreposição; 0 rajada de startup; retry curto; limite PDU/s respeitado; teste de caos |
| **P0** | `AUTO` de virtuais: reavaliação periódica com histerese, escada de cadência, transição sem sobrepor histórico | `virtual-interface-service.ts`, `virtual-interface-evaluator.ts`, `packages/shared/src/virtual-interfaces.ts` | AUTO acompanha 180 s/60 s sem oscilar; 0 zeros artificiais; histórico preservado; validador 262/262; teste com membros 60/180/360 |
| **P1** | Diagnóstico de rede confirmatório: coletar logs/CPU/CoPP dos saltos 172.20.0.1 → 172.16.0.249 → 172.16.0.5 → 10.200.200.253; monitor contínuo de perda/jitter/SNMP RTT por host | operação/rede (somente leitura) | correlacionar evento de 14:39–15:47 com contadores do caminho; confirmar ou refutar hipótese externa |
| **P1** | Fortalecer recuperação: `reset-failed` de MCP-VSI no rollback (já feito no script), revisar `PartOf`/StartLimit; monitorar liveness vs readiness do Fast; alerta de lease/health | units systemd/rollback | rollback de API sem `start-limit-hit`; Fast 503 visível sem confundir com processo morto |
| **P2** | Após correções e nova autorização: reaplicar Lote 2 (12 hosts) com observação de 60 min e critérios sem flexibilização; depois Lotes 3–4; coleta seletiva de 60 s somente após aprovação | allowlist/lotes | critérios do §5 de `HOMOLOGACAO_SNMP_PARALELO.md`; sem regressão de dados/gráficos/recursos |

**Não faz parte deste plano:** alterar equipamentos, desconexões, novas migrations (exceto aditiva de quarentena se aprovada), mudar AION/HERMES, criar laboratórios, iniciar Docker Desktop, ampliar allowlist ou implementar 60 s.

## 9. Evidências e reprodutibilidade

- Consultas e leituras executadas no servidor IMPLANTAR em 16:18–16:35 UTC (2026-12-18), todas somente leitura (`default_transaction_read_only=on`; `journalctl`, `sar`, `ip`, `ss`, `ping`, `psql`, `python3` apenas leitura). Nenhum arquivo novo foi gravado em produção nesta etapa.
- Fontes: `/var/log/netvision-snmp-pilot-24h/{tasks.jsonl,server.csv}`, `/var/log/sysstat/sa18`, `journalctl -u netvision-api|netvision-fast-observer|netvision-mcp-vsi`, `/proc/1342008/environ`, `pg_stat_activity`/`pg_locks`, banco `netvision` (`InterfaceMetricSample`, `InterfaceMetricHourly`, `VirtualInterfaceSample`, `VirtualInterfaceHourly`, `DeviceSourceHealth`, `DeviceMetricSample`, `Alarm`).
- Pacote de evidências da expansão (etapa anterior): `/var/backups/netvision/20261218-snmp-expansion-evidence.tar.gz` (SHA-256 `f1c161f5a6ea795511f5d34574ef373b07c08e9b634776b916b72a313c0a8ce8`).
- Scripts de apoio preservados (não alterados): `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/{eval_window.py,validate_virtuals.py,rollback-batch.sh}`.
