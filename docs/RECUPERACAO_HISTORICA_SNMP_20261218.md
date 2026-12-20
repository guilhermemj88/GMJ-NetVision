# Recuperação histórica do incidente SNMP — procedimento e dry-run (2026-12-18)

**Status (atualizado após a Fase 1 autorizada em 2026-12-18):** procedimento implementado e **executado com sucesso na IMPLANTAR**, com separação entre contadores de tráfego e métricas de erros/descartes (commits `55d8cb3b` e `6f4247b8`), backup direcionado verificado, `--apply` idempotente e validação pós-apply em **§4**. Resultado final: **3.838 linhas quarentenadas** em 1.344 interfaces, **1.812 buckets preservados** em `InterfaceMetricHourlyBackup`, **937 buckets** com estatística de tráfego alterada (937 `sampleCount`, 166 taxas), **0 buckets de erros/descartes alterados** (21 linhas/95 buckets não nulos preservados) e **2 registros** em `SnmpRecoveryRun` (apply + prova de idempotência). As seções §1–§3 preservam o critério determinístico, o procedimento e os dry-runs que antecederam a aprovação; a migration aditiva `20261218120000_snmp_counter_integrity` (56ª) continua aplicada.

- Script: `apps/api/src/scripts/recover-snmp-counter-incident.ts`
- Comando npm: `snmp:recover` em `@gmj/api`
- Auditoria/dry-run pré-migration: executado em `2026-12-18T17:56:11Z` contra o banco operacional da IMPLANTAR em transação `READ ONLY` (schema ainda sem a migration; `hasQuarantine=false`, `hasHourlyBackup=false`, `hasRecoveryRun=false`).
- Dry-run pós-migration: executado em `2026-12-18T18:51:42Z` contra o banco operacional (transação `READ ONLY`), com as três capacidades habilitadas; mesmos totais do pré-migration. JSON preservado fora do Git em `/var/backups/netvision/20261218-snmp-p0-p1-homolog/recovery-dryrun-post-migration.json` (contém identificadores operacionais). Detalhes adicionais de classificação em §1.2.

## 1. Critério determinístico

O manifesto é reconstruído por SQL a partir das amostras brutas, sem depender de listas manuais de IDs:

1. **Polls de fallback 32 bits (`fallback_groups`)**: para cada `(hostname, timestamp)` em `2026-12-18T14:30Z–16:00Z`, todos os contadores daquele poll devem caber em 32 bits (`max(GREATEST(inOctets,outOctets)) <= 4294967295`) e o poll deve ter mais de uma linha. Resultado: **25 polls em 11 hosts**.
2. **Linhas de fallback (`fallback_rows`)**: todas as linhas desses polls (**3.179**) — **3.131 não-sentinela** (1.436 baselines `rxBps=-1`, 1.520 zeros reais, 175 taxas positivas em ao menos um sentido) + **48 sentinelas** (`inOctets` ou `outOctets` = `4294967295`). Motivos: `SNMP_FALLBACK_COUNTER32_20261218` / `SNMP_FALLBACK_SENTINEL_20261218`.
3. **Linhas pós-fallback (`post_fallback`)**: primeira amostra seguinte de cada interface cujo poll anterior era fallback e cujo contador já voltou a exceder 32 bits; **659 linhas** = **612 baselines de transição** (`rxBps=-1`/`txBps=-1`, motivo `SNMP_POST_FALLBACK_BASELINE_20261218`) + **47 amostras usáveis inválidas** (`rxBps>0` ou `txBps>0`, motivo `SNMP_POST_FALLBACK_INVALID_20261218`). Total de candidatos à quarentena: **3.838 linhas**, 1.344 interfaces.
4. **Buckets horários candidatos**: pares `(interfaceId, date_trunc('hour', timestamp))` das linhas candidatas dentro de `14:00–16:00Z` → **1.812 buckets** (1.344 interfaces). A reagregação usa exatamente a regra `USABLE_TRAFFIC_SAMPLE_SQL` da retenção, com `quarantinedAt IS NULL`; `rawCount` continua contando todas as linhas (inclusive quarentenadas), `sampleCount`/médias/mín./máx. usam somente linhas válidas.
5. **Interfaces virtuais afetadas**: virtuais da operadora cujos membros (qualquer revisão) pertencem a interfaces com fallback utilizável ou com uma das 47 amostras inválidas. Resultado: **19 nomes distintos** — **18 virtuais não arquivadas** (CIRION-TOTAL, DOS-LINKS-TOTAL, FALCONNET-CDN-TOTAL, FALCONNET-IP-TOTAL, FAST-TELECOM-TOTAL, GMNET-TELECOM-CEASA-10GB-TOTAL, GMNET-TELECOM-CEASA-IPV6-TOTAL, GTVI-TELECOM-TOTAL, INFINIT-IP-ESMERALDAS-TOTAL, ITOP-BH-TOTAL, ITOP-SETE-LAGOAS-IP-TOTAL, NET-7-FIBRA-TOTAL, REDEWORKS-IP-TOTAL, SAM24H-SAM01-TOTAL, SAM24H-SAM02-TOTAL, SEABORN-IP-TOTAL, TUDDO-TOTAL, UAY-NET-IP-TOTAL) + **MUVVI-TELECOM-TOTAL arquivada**; há 3 registros arquivados entre esses nomes (MUVVI + duas duplicatas arquivadas de SAM24H-SAM02). A validação encontrou **0 amostras virtuais contaminadas** (`>100 Gbps`/negativas) e **0 agregados horários virtuais contaminados** em `14:00–16:00Z`; portanto, o script apenas valida, sem reescrever histórico virtual.

### 1.1 Reconciliação com o diagnóstico

- Confirmado: **25 polls**, **3.131 linhas não-sentinela** (1.436/1.520/175), **48 sentinelas**, **47 amostras usáveis inválidas**, **612 baselines pós-fallback** e **19 nomes de virtuais afetadas** (com a ressalva de 18 ativas + MUVVI arquivada).
- O número preliminar de **201 buckets / 178 interfaces** do diagnóstico **não é reproduzido** por um critério SQL determinístico único. Dependendo do recorte: 29 buckets contêm diretamente as 47 amostras inválidas; 131 buckets contêm taxas positivas de fallback; 1.812 buckets contêm alguma linha candidata; e, ao excluir todos os candidatos, **937 buckets** mudam de estatística (937 de `sampleCount`, 166 de taxas, 21 de erros/discards). O dry-run adota o escopo reproduzível de 1.812 buckets candidatos e informa exatamente os 937 que mudariam; a divergência está registrada para decisão antes do `--apply`, sem flexibilizar critérios.
- Máximos antes/depois no dry-run: `rxBpsMax` 49.152.493.914.086,88 → 106.361.406.324,97 bps; `txBpsMax` 86.258.636.887.822,44 → 106.522.342.423,68 bps. O teto residual ~106 Gbps está dentro da tolerância de 10 % de interfaces de 100 Gbps já existente na regra de validade; não é um valor de 49 Tbps.

### 1.2 Classificação detalhada dos candidatos (dry-run pós-migration, 18:51:42 UTC)

| Origem / motivo | Linhas | Taxa zero (`rx=tx=0`) | Baseline (`-1`) | Taxa positiva | Linhas com delta de erros/descartes ≠ 0 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `FALLBACK` / `SNMP_FALLBACK_COUNTER32_20261218` | 3.131 | 1.520 | 1.436 | 175 | 74 |
| `FALLBACK` / `SNMP_FALLBACK_SENTINEL_20261218` | 48 | 48 | 0 | 0 | 16 |
| `POST_FALLBACK` / `SNMP_POST_FALLBACK_BASELINE_20261218` | 612 | 0 | 612 | 0 | 58 |
| `POST_FALLBACK` / `SNMP_POST_FALLBACK_INVALID_20261218` | 47 | 0 | 0 | 47 | 3 |
| **Total** | **3.838** | **1.568** | **2.048** | **222** | **151** |

- **Comprovadamente inválidos:** 48 sentinelas (`inOctets`/`outOctets = 4294967295`) + 175 linhas de fallback com taxa positiva + 47 amostras pós-fallback usáveis inválidas (taxas fisicamente impossíveis/resets) = **270 linhas**; as duas amostras de 49,15 Tbps e 86,26 Tbps estão nesse grupo.
- **Baselines de transição:** 1.436 baselines de fallback (`rxBps=-1`) + 612 baselines pós-fallback (`rxBps=-1`/`txBps=-1`); não são picos de tráfego, mas pertencem a polls/transições afetados e são separados por motivo próprio. Os 2.480 `-1/-1` observados nas amostras novas após o deploy (baseline inicial de proveniência 64 bits) são baselines legítimos do novo código e não se confundem com estes candidatos históricos.
- **Zeros eventualmente legítimos:** 1.520 linhas de fallback com `rxBps=txBps=0` + 48 sentinelas com taxa zero. O manifesto mantém o motivo `SNMP_FALLBACK_COUNTER32_20261218` por poll (fallback de largura de contador), mas o recorte de zeros está explicitado para decisão; não se deve tratar zero como pico nem ampliar quarentena além do critério determinístico aprovado.
- **Erros/descartes:** 151 linhas candidatas possuem deltas de erros/descartes ≠ 0 e, se a quarentena atual (por linha inteira) for aplicada, **21 buckets horários** terão também a estatística de erros/descartes recalculada (parte dos 937 buckets que mudam). Isso está separado no dry-run (`hourly.bucketsErrorsChanged=21`) para que a aprovação do `--apply` decida explicitamente se essas métricas devem ser preservadas/tratadas à parte, em vez de invalidar métricas válidas indiscriminadamente.
- **Interfaces virtuais:** 18 virtuais ativas + MUVVI arquivada (19 nomes; 3 registros arquivados). Contaminação encontrada: **0 amostras** e **0 agregados horários virtuais** no recorte; nenhuma reescrita virtual é proposta pelo script.
- **Estado do banco:** após a migration, `quarantinedAt=0`, `InterfaceMetricHourlyBackup=0`, `SnmpRecoveryRun=0` e 56 migrations ativas; nenhum `--apply` foi executado.

## 2. Execução

### Dry-run (padrão; não escreve)

```bash
npm run snmp:recover --workspace @gmj/api -- --json --installation IMPLANTAR --operator IMPLANTAR
```

O script abre transação `READ ONLY`, executa somente `SELECT` e imprime o resumo JSON (`mode=DRY_RUN`). Sem a migration aplicada, ele usa exclusão hipotética dos candidatos para calcular o esperado e informa `capabilities.hasQuarantine=false` etc.; `--apply` é recusado com `MIGRATION_REQUIRED`.

### Aplicação (somente após aprovação e migration aplicada)

```bash
# NÃO executar em produção sem aprovação explícita
npm run snmp:recover --workspace @gmj/api -- --apply --installation IMPLANTAR --operator IMPLANTAR
```

Pré-requisitos: backup verificado do banco; migration `20261218120000_snmp_counter_integrity` aplicada; janela aprovada. A aplicação roda em uma única transação com `SET LOCAL TimeZone='UTC'`, `statement_timeout=120s`, `pg_advisory_xact_lock` e timeout de transação de 180 s:

1. **Backup direcionado:** copia os 1.812 buckets candidatos existentes para `InterfaceMetricHourlyBackup` (`ON CONFLICT DO NOTHING`, preserva o primeiro original) com motivo `backup:20261218`.
2. **Quarentena aditiva:** marca `InterfaceMetricSample.quarantinedAt=now()`/`quarantineReason` nos candidatos ainda sem quarentena. Nenhuma linha é apagada ou tem contadores originais alterados.
3. **Reagregação idempotente:** recalcula somente os buckets candidatos a partir das amostras restantes válidas (`USABLE_TRAFFIC_SAMPLE_SQL`), com `ON CONFLICT ... DO UPDATE` condicionado a mudança real (não atualiza `aggregatedAt` se nada mudou; não reduz `rawCount`).
4. **Auditoria:** grava `SnmpRecoveryRun` com resumo JSON, instalação e modo `APPLY`; retorna contadores de backup/quarentena/upsert.
5. **Revalidação:** recalcula o resumo fora da transação; o esperado é `alreadyQuarantined = candidateRows` e `bucketsChanged = 0` após a aplicação.

### Idempotência

- Reexecutar o dry-run após o apply mantém os mesmos candidatos lógicos (critério sobre valores brutos), com `alreadyQuarantined` igual ao total e `bucketsChanged = 0`.
- Reexecutar `--apply` não insere backup duplicado (`ON CONFLICT DO NOTHING`), não altera linhas já quarentenadas e não atualiza buckets cujas estatísticas já coincidem; gera novo registro de auditoria da execução.

## 3. Preservação e rollback

- As linhas brutas permanecem no banco com os valores originais; a quarentena é apenas marcação. Leitores/agregadores passam a ignorá-las via `quarantinedAt IS NULL` (a regra de validade também mantém os filtros de baseline/sentinela/capacidade).
- Para desfazer apenas a quarentena de um conjunto autorizado: `UPDATE "InterfaceMetricSample" SET "quarantinedAt"=NULL, "quarantineReason"=NULL WHERE ...` (não executar sem aprovação; não há script destrutivo).
- Para restaurar um agregado horário: copiar de `InterfaceMetricHourlyBackup` (contém os valores anteriores à reagregação). Nenhum backup é apagado.
- A migration é aditiva e não exige rollback destrutivo; o código anterior continua compatível com as colunas extras.
- Na etapa anterior à aprovação (18/12, 18:47–18:52 UTC), a migration aditiva foi aplicada e o dry-run pós-migration foi executado em `READ ONLY`, sem `--apply` (`quarantinedAt=0`, `InterfaceMetricHourlyBackup=0`, `SnmpRecoveryRun=0`). A execução autorizada da Fase 1 está registrada em §4; ela preservou os registros originais e não apagou históricos ou backups.

## 4. Execução autorizada na IMPLANTAR (Fase 1 — 2026-12-18)

### 4.1 Código e implantação

- **Separação tráfego × erros/descartes (commit `55d8cb3b`):** `USABLE_TRAFFIC_SAMPLE_BASE_SQL` (validade base, sem quarentena) foi separada de `USABLE_TRAFFIC_SAMPLE_SQL` (tráfego, com `quarantinedAt IS NULL`). A agregação horária (`retention-service.ts`), a leitura bruta dos GRÁFICOS (`prisma-chart-series-source.ts` / `chart-query-service.ts`) e o script de recuperação passaram a usar a validade base para erros/descartes e a regra com quarentena apenas para tráfego; taxas anuláveis evitam zeros artificiais em buckets sem tráfego válido.
- **Correção de lock/idempotência (commit `6f4247b8`):** o advisory lock passou a retornar `::text` (o Prisma não desserializa a coluna `void` de `pg_advisory_xact_lock`), e o upsert horário usa a mesma tolerância de deriva (`driftExpr`) do dry-run para não reescrever buckets por ruído de ponto flutuante.
- **Releases na IMPLANTAR:** API `/opt/netvision-auto-activate/releases/snmp-metric-separation-55d8cb3b/` (bundle `server.cjs` SHA-256 `d8742dc8…`), retenção `/opt/netvision-snmp-retention/releases/55d8cb3b2856f13cc450d1af5e521933335aeaec` (bundle `snmp-retention-main.cjs` SHA-256 `08060885…`; anterior `102a5475…` preservada), com backup de drop-ins/env em `…/pre-separation-deploy/` e scripts normalizados para LF.
- **Testes:** typecheck API 0 erros; suíte API completa **350 arquivos / 5.399 testes passaram, 132 skipped** (skipped por ausência de PostgreSQL/laboratório local); testes direcionados do script de recuperação, retenção e gráficos cobrindo separação de erros/descartes e ausência de zero artificial.

### 4.2 Backup pré-apply e comando executado

- Diretório oficial: `/var/backups/netvision/20261218-snmp-recovery-expansion/`.
- **Backup direcionado verificado:** `backup-candidates-raw-20261218.csv.gz` (3.838 linhas + cabeçalho), `backup-candidates-hourly-20261218.csv.gz` (1.812 linhas + cabeçalho) e `backup-manifest.json` com SHA-256; conferidas 3.839/1.813 linhas.
- Dry-run antes do apply (com a separação): **3.838 candidatos**, **1.812 buckets candidatos**, **937 buckets mudariam** (937 `sampleCount`, 166 taxas), `bucketsErrorsChanged=0`, `nonTrafficRowsPreserved=21`, `nonTrafficDeltaPreserved=2.006.784.522`; JSON em `dryrun-before-apply.json`.
- Primeira tentativa de `--apply` falhou no advisory lock (coluna `void`) **sem escrita**; corrigido, o apply foi executado em uma transação com `statement_timeout`/lock e concluiu.

### 4.3 Resultado do apply e prova de idempotência

- `apply-result.json`: `backupRowsInserted=1812`, `quarantinedRows=3838`, `hourlyRowsUpserted=1086`, `auditRunId=57748342-63a5-4fa5-b8a7-a49a2cc06c25`. Dos 1.086 upserts iniciais, 149 buckets eram apenas ruído de ponto flutuante (mesmo `sampleCount`, erros/descartes e timestamps); foram restaurados do backup e o upsert passou a usar `driftExpr`, deixando **exatamente 937 buckets alterados vs. backup** (937 `sampleCount`, 166 taxas, `rawCount` 0, erros/descartes 0).
- `apply-idempotence-result.json` (segunda execução): `backupRowsInserted=0`, `quarantinedRows=0`, `hourlyRowsUpserted=0`, `auditRunId=bd5a166d-0998-468f-8752-008afb4b66aa`. Dry-run pós-apply (`dryrun-after-apply.json`): `alreadyQuarantined=3838`, `bucketsChanged=0`, `bucketsErrorsChanged=0`. Total de **2** registros em `SnmpRecoveryRun`.
- **Classificação final das 3.838 linhas quarentenadas:** 3.131 fallback não-sentinela + 48 sentinelas + 612 baselines pós-fallback + 47 amostras inválidas pós-fallback. `InterfaceMetricHourlyBackup` com **1.812** linhas (originais preservados para auditoria/rollback). Nenhum registro bruto foi apagado ou teve contadores alterados.

### 4.4 Validação pós-apply

- **Integridade bruta:** CSV das 3.838 linhas recalculado após o apply é byte-idêntico ao backup; nenhum histórico ou backup removido.
- **Tráfego visível:** máximo no incidente caiu de 49.152,49 Gbps para **169,22 Gbps** (dentro de capacidade); hora 15:00 UTC com máx. 106,36/106,52 Gbps; **0** amostras >1 Tbps e **0** acima de 110 % da `speedBps` em 24 h (1.036.230 amostras brutas); 72.328 linhas horárias, 0 >1 Tbps; **0** buckets `>1 Tbps`.
- **Erros/descartes preservados:** `hourly_error_diff_vs_backup=0`; 95 buckets com erros/descartes não nulos mantidos; 21 linhas candidatas com delta de erros/descartes diferente de zero não foram invalidadas.
- **Interfaces virtuais:** janela recente 1.147/1.147 amostras conferidas; janela do incidente com cadência observada 271/274 (3 diferenças pequenas em 15:56–15:58), 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida; 18 virtuais ativas afetadas com 9 amostras cada (17 com 9/9 e `DOS-LINKS-TOTAL` 8/9), MUVVI arquivada 0/0; nenhuma contaminação física 0/0. **As 3 divergências foram investigadas em 18/12 e são diferenças legítimas de alinhamento temporal** (amostras na grade antiga de 380–389 s, antes da transição AUTO para 180 s): recomputadas com a cadência histórica vigente, reproduzem exatamente os valores armazenados; nenhum valor foi alterado e nenhuma nova quarentena/reagregação foi necessária ([`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md) §7).
- **Dashboards e estado:** `CLIENTES` v30/6 seções/115 painéis e `UPLINKS BGP` v4/78/372 inalterados; 35 virtuais totais, **31 ativas/READY a 180 s**; `post-recovery-integrity.txt`, `virtual-validation-{recent,incident}-post-recovery*.txt` e `dryrun-*.json` em `/var/backups/netvision/20261218-snmp-recovery-expansion/`.
- **Rollback da recuperação:** manter `InterfaceMetricHourlyBackup` e os CSVs; para reverter, restaurar os buckets a partir do backup e limpar `quarantinedAt`/`quarantineReason` das linhas autorizadas — procedimento não destrutivo, sem `DROP` e sem apagar histórico.
