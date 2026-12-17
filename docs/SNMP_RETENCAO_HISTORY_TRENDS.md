# Retenção SNMP — History + Trends (modelo Zabbix)

**Status:** implementação e testes LOCAIS. Nada foi migrado, limpo, implantado ou reiniciado em produção; nenhum dado foi apagado.
Decisão do responsável: **7 dias de amostras originais**, **agregados horários** (RX/TX min, avg, max e quantidade de amostras) para o que é mais antigo, gráficos de longo prazo preservados, crescimento do PostgreSQL limitado.

## 1. Quem consome `InterfaceMetricSample` (investigação)
| Consumidor | Acesso | Janela | Usa | Efeito da retenção |
|---|---|---|---|---|
| Gráfico de interface do host e **enlaces dos mapas** (`/api/interfaces/:id/history`; `link-traffic-history`, `metric-charts`) | `getInterfaceHistory` | 15 min – 7 d | amostras ORIGINAIS (bucket 1 min–1 h) | **inalterado**. Novos períodos 30/90/180/365 d usam agregados |
| Snapshots/PNG de alarme (`snapshot-routes`, `alarm-chart-snapshot`) | `getInterfaceHistory` | ≤ 7 d | originais | inalterado |
| Tráfego atual de hosts/mapa/BGP (`loadLatestMetrics`, `loadInterfaceTraffic`) | `LATERAL … ORDER BY timestamp DESC LIMIT 1` | último sample | original | inalterado (interface sem polling > 8 dias passa a "sem amostra" em vez de mostrar valor antigo) |
| **Painel DDoS / mitigação** (`PrismaInterfaceTrafficReader`, `PrismaMitigationTelemetryReader`) | último sample + anterior | segundos/minutos | original | inalterado |
| **Alarmes e detecção** (`getRecentInterfaceMetricSamples`, `getRecentInterfaceOccurrenceRows`) | por janela | 30 min / 60 min / ≤ 120 min | originais (deltas por par consecutivo) | inalterado |
| Poller SNMP (`getLatestCounterSnapshots`, `saveSnmpPoll`) | último sample / `createMany` | último | original | **não modificado**; sem linha anterior o poller recomeça em baseline (comportamento já existente) |
| Motor AUTO / observador FAST | usam `MitigationTrafficObservation` (tabela própria) | — | — | não tocados |
| `qa-snapshot-charts` | `deleteMany/createMany` (QA) | — | — | não usado em produção |
Conclusão: **nenhum consumidor atual lê mais que 7 dias**; só o gráfico precisa de agregados, e só para períodos novos.

## 2. Arquitetura
```
poller ──createMany──▶ InterfaceMetricSample  (PARTICIONADA por dia UTC, PK física (id,timestamp), DEFAULT de segurança)
                              │ (agregador idempotente, hora a hora, mesma regra de validade da leitura)
                              ▼
                     InterfaceMetricHourly   (interface × hora: rawCount, sampleCount, rx/tx avg/min/max, erros/descartes, first/last)
                              ▲
                     InterfaceMetricRetentionDay (livro-razão por dia: linhas brutas agregadas × verificação)
```
- **History = amostras originais** (7 dias + 24 h de folga, em partições diárias). **Trends = `InterfaceMetricHourly`** (hora UTC).
- **Regra de validade idêntica à leitura:** a estatística de RX/TX e as somas de erros usam só amostras utilizáveis (`USABLE_TRAFFIC_SAMPLE_SQL`: sem sentinela de rebase e sem taxa acima da capacidade). `rawCount` conta todas as linhas da hora. Hora com amostras mas nenhuma utilizável → linha com estatística **NULL** (ausência nunca vira valor); hora sem amostras → **sem linha**. Nada é interpolado.
- **Idempotência:** o agregado de uma hora é recalculado do bruto e substitui a linha (`ON CONFLICT DO UPDATE`), com guarda `rawCount` nunca diminui (reagregar com bruto parcial não corrompe).
- **Verificação do dia:** `count(*)` do bruto do dia == `sum(rawCount)` dos agregados do dia → grava `verifiedAt`. **Só partição expirada, verificada e inalterada desde a verificação pode ser descartada** (a contagem é refeita no momento do descarte; amostra tardia bloqueia o DROP até reagregar).
- **Descarte = `DETACH PARTITION` + `DROP TABLE` (nunca DELETE em massa):** libera o espaço no sistema de arquivos na hora, sem VACUUM FULL e sem WAL de remoção de linhas. (`DETACH CONCURRENTLY` é proibido pelo PostgreSQL com partição DEFAULT; usa-se DETACH comum com `lock_timeout` de 3 s e novas tentativas — a troca de catálogo dura milissegundos.)
- **Leitura:** até 7 d → original (código atual). 30/90/180/365 d → `readLongInterfaceHistory`: horas **anteriores** à fronteira `floor_hour(agora − 7 d)` vêm dos agregados, horas **a partir** dela são calculadas na hora das amostras originais com a mesma regra; dias anteriores à fronteira ainda NÃO verificados no livro-razão (migração em andamento) são agregados na hora do bruto — da tabela legada enquanto existir —, de modo que nunca há buraco no gráfico; as faixas nunca se sobrepõem (`combineHourlyHistory`); depois reduz para o bucket do período (1 h, 3 h, 6 h, 12 h; ≈ 720 pontos) com média **ponderada por amostras**, mínimo e máximo reais e somas.
- **Chaves/flags:** `SNMP_LONG_HISTORY_ENABLED` (padrão `false`) liga os períodos longos na API (400 `LONG_HISTORY_DISABLED` enquanto desligado; Zabbix externo não é servido). O polling SNMP, AUTO, F1A, MCP, mitigação e Diagnóstico VSI não são tocados.

## 3. Código
- Migration **aditiva** `20261125000000_snmp_history_trends` (só cria `InterfaceMetricHourly` e `InterfaceMetricRetentionDay`).
- `apps/api/src/infrastructure/metrics-retention/` — `retention-calendar.ts`, `retention-db.ts`, `retention-service.ts`, `history-reader.ts`.
- `apps/api/src/snmp-retention-main.ts` — CLI (`dist/snmp-retention-main.cjs`, nova entrada do tsup). Tudo que escreve exige `--execute`; uma conexão; `statement_timeout`/`lock_timeout`; trava consultiva; lotes + pausa + limite de WAL/s; **para (rc 75, retomável) abaixo de `--min-free-gb`**; nunca imprime a URL.
- `packages/shared` (`HistoryPeriod` + `LONG_HISTORY_PERIODS`, `combineHourlyHistory`, mínimo nos períodos longos) e Web (seletores de período e rótulos).
- `deploy/snmp-retention-lab/` — PostgreSQL 18 descartável (`pg-lab.sh`) e `perf-measure.ts`; `deploy/snmp-retention/` — units systemd de exemplo (NÃO instaladas).

## 4. Migração da tabela existente (25 GB / 86 M linhas) — sem DELETE
Pré-requisitos: backup lógico recente VERIFICADO (existe rotina D:/H:), **≥ 6 GB livres** (pico extra ≈ 4,2 GB: cópia quente ≈ 1,4 GB + agregados históricos ≈ 2,6 GB + WAL dentro de `max_wal_size`) e janela com poucos diagnósticos. Cada passo é retomável e idempotente:
1. `prisma migrate deploy` (cria as 2 tabelas; aditivo, instantâneo).
2. `snmp-retention prepare --execute` — tabela-sombra particionada + partições (DDL leve; o início da janela quente fica no COMMENT da tabela).
3. `backfill-hot --execute` — **copia** (não move) os últimos 8 dias em lotes de 100 mil ids, 8 MiB/s de WAL, pausa 200 ms, pára se faltar espaço.
4. `cutover --execute` — **uma transação de segundos**: `LOCK ACCESS EXCLUSIVE` (`lock_timeout` 5 s), copia o delta (recusa > 200 mil linhas), renomeia tabelas/índices/FK, passa a posse da sequência `id` para a nova tabela, tudo ou nada. Conexões já abertas (planos em cache) passam a usar a tabela nova (testado). Poller não é alterado.
5. `drain-legacy --execute` — agrega a tabela LEGADA **dia a dia por faixa de id** (varredura sequencial; ids são monotônicos com o relógio — medido em produção: 0 inversões em 20 mil ids), registra cada dia no livro-razão. Retomável; um dia só conta depois de verificado.
6. `verify-legacy` — verificação **independente**: todos os dias verificados, `count(*)` exato da legada == soma do livro-razão, 50+ grupos (interface, hora) recalculados pelo caminho do **índice** (interfaceId, timestamp) == agregados.
7. **Só com autorização explícita:** `drop-legacy --confirm-rows <N exato> --execute` — `DROP TABLE` da legada (recupera ≈ 25 GB de uma vez; a sequência já pertence à tabela nova).
8. `maintain --execute` a cada hora (timer systemd): partições à frente (14 dias), reagrega as últimas 4 h fechadas e fecha/verifica os dias completos. O descarte de partições expiradas só ocorre com `--allow-drop`, sem a tabela legada e sem falha de agregação na rodada (ver runbook §7).
9. Habilitar `SNMP_LONG_HISTORY_ENABLED=true` e publicar a Web com os períodos longos.

## 5. Ativação e rollback
| Fase | Rollback |
|---|---|
| migration (passo 1) | `DROP TABLE` das 2 tabelas novas (nenhum dado existente foi tocado) |
| prepare/backfill (2–3) | `DROP TABLE "InterfaceMetricSample_part" CASCADE` |
| cutover (4), antes do DROP da legada | `cutover-rollback --execute`: devolve as linhas gravadas depois da troca à tabela original e restaura nomes/sequência (testado) |
| após `drop-legacy` | a tabela particionada é plenamente compatível; o histórico bruto > 8 dias existe só como agregado horário (decisão do responsável) — por isso o backup verificado é pré-requisito |
| flag longa | `SNMP_LONG_HISTORY_ENABLED=false` (API volta a recusar períodos longos) |
| descarte contínuo | omitir `--allow-drop` (nada é apagado; partições se acumulam) |
Nada disso altera polling, AUTO, F1A, MCP, mitigação ou Diagnóstico VSI.

## 6. Recuperação e reutilização de espaço
- Hoje: 27,2 GB (heap 16,0 + PK 1,9 + índice (interface,hora) 9,2). `DELETE` + autovacuum **não** devolveria espaço ao SO e geraria picos de WAL; `VACUUM FULL` exigiria ≥ 1,3× o tamanho livre.
- Com partições: o espaço do bruto expirado volta ao SO no `DROP` da partição diária; o agregado fica. A tabela legada some em **um** `DROP` (≈ 1,7 s no laboratório para 1,7 GB).
- Estado estável: ≈ 1,4–1,5 GB de bruto (8,5 dias × 165 MB) + agregados (≈ 17 MB/dia).

### 6.1 Agregados de 365 dias (avaliação; sem descarte implementado)
- Custo medido: ≈ 280 B por linha (dados + PK + índice por hora) × interfaces (2.625) × 24 h ⇒ **≈ 17,5 MiB/dia** na cota superior (toda interface com amostra em toda hora). **365 dias ≈ 6,0–6,4 GiB**; com 101 dias de histórico hoje ≈ 1,7 GiB.
- Regime permanente (7 dias de bruto + 24 h de folga + dia corrente ≈ 1,45 GiB) + 365 dias de agregados ≈ **7,5–8 GiB**, contra 25,3 GiB da tabela legada ⇒ economia ≈ 17,5 GiB. O `preflight` imprime essa projeção.
- **Hoje nada apaga agregados**: `InterfaceMetricHourly` só cresce (≈ 6,4 GiB/ano). Manter 365 dias ou mais é seguro em espaço; a limitação a 365 dias (descarte de agregados > 365 d + margem) **não está implementada** e, por ser irreversível, só será feita com autorização própria — proposta: remover por faixa de `bucketStart` em lotes (ou migrar a tabela para partições mensais e `DROP` de partição), sempre com backup verificado e dry-run que informe as linhas.
- O gráfico de 365 d usa bucket de 12 h (≈ 730 pontos) calculado a partir dos agregados horários; não há interpolação.

## 7. Testes (PostgreSQL 18 real, descartável)
20 testes de retenção (+ unitários do calendário e do shared): agregação == oráculo independente (regra TS); repetição sem duplicar/sem reduzir `rawCount`; dados ausentes (hora vazia, só inválidas); migração completa com histórico longo **idêntico** ao ideal em toda a faixa; virada dos 7 dias sem sobreposição; interrupção no meio da drenagem (queda e falta de espaço) → retomada == execução ininterrupta; backfill retomável; delta/rollback do cutover; recusa de delta grande; descarte só de partição expirada e verificada (amostra tardia bloqueia); verificação detecta agregado adulterado e bloqueia o DROP; Prisma `createMany`/`findMany`/LATERAL/cascata na tabela particionada; conexão pré-existente após o cutover; partição DEFAULT; trava consultiva. Medições em `perf-measure.ts` (relatório de entrega).
