# Recuperação histórica do incidente SNMP — procedimento e dry-run (2026-12-18)

**Status:** procedimento implementado; a migration aditiva `20261218120000_snmp_counter_integrity` foi aplicada em produção em 2026-12-18 (56ª migration, antes do novo binário), e o **dry-run pós-migration foi executado somente leitura** em `2026-12-18T18:51:42Z` (`capabilities.hasQuarantine/hasHourlyBackup/hasRecoveryRun = true`). **Nenhuma quarentena, reagregação ou `--apply` foi executado** (`quarantinedAt` = 0, `InterfaceMetricHourlyBackup` = 0, `SnmpRecoveryRun` = 0); `--apply` permanece bloqueado até aprovação específica.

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
- A migration aditiva `20261218120000_snmp_counter_integrity` foi aplicada em produção em `2026-12-18 18:47:11 UTC` (56ª migration) e o dry-run pós-migration foi executado em `18:51:42Z` em transação `READ ONLY`; **não houve execução de `--apply`, quarentena, reagregação ou escrita de recuperação** (`quarantinedAt=0`, `InterfaceMetricHourlyBackup=0`, `SnmpRecoveryRun=0`).
