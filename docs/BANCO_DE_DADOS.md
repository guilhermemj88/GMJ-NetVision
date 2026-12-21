# Banco de dados PostgreSQL — arquitetura, migrations, retenção e backup

**Estado de referência (IMPLANTAR, 2026-12-18):** PostgreSQL 18.7; base `netvision` com **56 migrations aplicadas** (última `20261218120000_snmp_counter_integrity`, aplicada em 18:47:11 UTC); tamanho ~15 GB; WAL em `wal_level=replica`, `archive_mode=off`, `max_wal_size=1 GB`; partições diárias de `InterfaceMetricSample`; `SnmpHostLease`, `InterfaceMetricHourlyBackup` e `SnmpRecoveryRun` criadas; colunas de proveniência/quarentena em `InterfaceMetricSample`. Nenhum dump de produção é versionado no Git.

Documentos especializados: [`SNMP_RETENCAO_HISTORY_TRENDS.md`](./SNMP_RETENCAO_HISTORY_TRENDS.md) (modelo History+Trends), [`SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md`](./SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md) (runbook), [`IFINDEX_BIGINT.md`](./IFINDEX_BIGINT.md) (migration BIGINT/OLT), [`CONSOLIDACAO_IMPLANTAR.md`](./CONSOLIDACAO_IMPLANTAR.md) (backups e rollback de produção).

## 1. Arquitetura e migrations

- **ORM/driver**: Prisma 6 (`apps/api/prisma/schema.prisma`) sobre PostgreSQL (18.7 na IMPLANTAR; compatível com 16+); cliente gerado em build (`prisma generate`); pool único da API limitado por `connection_limit` na `DATABASE_URL` (exemplo: `connection_limit=10&pool_timeout=20`).
- **Migrations**: 56 diretórios em `apps/api/prisma/migrations`, aplicados em ordem por `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma`. Não editar migrations aplicadas; novas alterações são aditivas e testadas em schema/transação separada.
- **Domínios principais**:
  - inventário/topologia: `Device`, `Interface`, `Link`, `Map`, `MapNode`, fontes/credenciais/mapeamentos, `DiscoveryJob/Result`, `LldpTopologyPreview`;
  - métricas/histórico: `InterfaceMetricSample` (particionada), `InterfaceMetricHourly`, `InterfaceMetricRetentionDay`, `InterfaceOpticalSample`, `DeviceMetricSample`, `MitigationTrafficObservation`, `BgpPeerSample`, `BgpPeerStateEvent`;
  - MPLS/VSI: `MplsVsi`, `MplsAc`, `MplsPw`, `MplsStateEvent`, sessões/fallback SSH;
  - SNMP: `SnmpCredential`, `SnmpHostLease`;
  - alarmes/ocorrências: `Alarm`, `AlarmRule`, `AlarmSuppression`, `OperationalOccurrence*`;
  - GRÁFICOS: `ChartDashboard`, `ChartDashboardSection`; virtuais: `VirtualInterface`, `VirtualInterfaceRevision`, `VirtualInterfaceSample`, `VirtualInterfaceHourly`, `VirtualInterfaceBackfillJob`;
  - AION: conversas/auditoria em memória/arquivo de dados (`ChartAionService`), não há tabela Prisma dedicada de conversa nesta versão;
  - físico/rack, mitigação DDoS, mídia, usuários/sessões/RBAC.

### 1.1 Migrations recentes relevantes

| Migration | Efeito | Estado na IMPLANTAR |
| --- | --- | --- |
| `20261213120000_chart_dashboards` | dashboards (`ChartDashboard`) | aplicada |
| `20261216190000_chart_dashboard_sections` | seções V2 | aplicada |
| `20261216210000_virtual_interfaces` | 5 tabelas de interfaces virtuais | aplicada |
| `20261217180000_ifindex_bigint` | `ifIndex` INT4 → BIGINT em `Interface`, `MplsAc`, `MitigationTrafficObservation` | aplicada em 2026-12-17 19:37:42 UTC (54ª) |
| `20261217193000_snmp_host_lease` | `SnmpHostLease` + índice `expiresAt` | aplicada em 2026-12-17 (55ª; piloto SNMP) |
| `20261218120000_snmp_counter_integrity` | `counterWidth`/`counterSource`/`quarantinedAt`/`quarantineReason` em `InterfaceMetricSample`; `InterfaceMetricHourlyBackup`; `SnmpRecoveryRun` | aplicada em 2026-12-18 18:47:11 UTC (56ª; backup verificado; aditiva; sem quarentena/apply) |

### 1.2 ifIndex BIGINT e Counter64

- `ifIndex` é `BigInt` nas 3 tabelas; a migration usa `ALTER COLUMN ... TYPE BIGINT USING ...::bigint`, sem truncar e preservando negativos sintéticos.
- Prisma converte `BigInt` para `bigint` JS; as bordas usam `toDbIfIndex`/`fromDbIfIndex` e a API serializa `ifIndex` como número JSON. O teste com `4194312192` cobre consulta/escrita/JSON.
- **Down SQL** (`apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql`): recusa se qualquer ifIndex estiver fora de `[-2147483648, 2147483647]`; não executar após valores > INT4. Rollback recomendado é o **app-only** (troca de release mantendo BIGINT).
- Counter64 sentinela `18446744073709551615`/valores > `9223372036854775807` são descartados antes da persistência (hotfix `178bc5f2`) para não causar overflow de int8 nem amostra falsa.

### 1.3 `SnmpHostLease`

- `hostId` PK, `ownerId`, `acquiredAt`, `expiresAt`, `updatedAt`; índice em `expiresAt`.
- Aquisição/renovação condicional e liberação pelo dono; `ownerId` único por tarefa; TTL padrão 60 s/heartbeat 20 s; fail-closed se a tabela/consulta falhar (`P2021`). Sem `DROP` automático no rollback do piloto.

## 2. Particionamento, índices e retenção

- **`InterfaceMetricSample`**: particionamento diário (`InterfaceMetricSample_pYYYYMMDD`), com manutenção criando partições futuras; a tabela-mãe lógica não concentra bytes. Partições observadas ~150–193 MB/dia na coleta antiga; ~5,2 GB para ~33 dias no diagnóstico de 2026-12-17.
- **Agregados horários**: `InterfaceMetricHourly` (~2,2 GB) mantém médias/mín/máx/somas por hora para consultas longas; `InterfaceMetricRetentionDay` funciona como livro-razão de retenção.
- **Modelo History+Trends**: bruto recente para gráficos de curto período; agregados horários para 30/90/180/365 dias; retenção recomendada de 7 dias de bruto + 24 h de folga + dia corrente (~1,45 GB) e agregados ~17 MB/dia. O modelo completo e o cutover estão em [`SNMP_RETENCAO_HISTORY_TRENDS.md`](./SNMP_RETENCAO_HISTORY_TRENDS.md).
- **Descarte**: `netvision-snmp-retention.timer` roda manutenção horária; `RETENTION_MAINTAIN_ARGS` vazio/`dropEnabled=false` **não apaga** partições. Descarte exige `--allow-drop`, partição encerrada há mais de 7 dias + 24 h e reconferência bruto == livro-razão == agregados; a fila DEFAULT nunca é movida/apagada automaticamente.
- **Índices**: PKs/FKs e índices por `(interfaceId, timestamp)`, `(timestamp)`, `(deviceId, ifIndex)` único em `Interface`, `(hostId, vsiName, ifIndex)` em `MplsAc`, `expiresAt` em `SnmpHostLease`, `(operator, uid)` em `VirtualInterface`/`ChartDashboard`; índices de partições são criados com cada partição.
- **Retenção de virtuais/histórico**: amostras/horários de virtuais seguem a política operacional; não há descarte automático sem política aprovada. Rollback de aplicação não remove tabelas nem histórico.
- **`VACUUM FULL`**: não executar; o ganho não justifica locks/reescrita e pode comprometer espaço/WAL. Monitorar dead tuples e usar manutenção padrão.

## 3. Crescimento e estimativas

- **Baseline de 2026-12-17**: banco ~15 GB; `MitigationTrafficObservation` ~3,47 GB (maior tabela), `InterfaceOpticalSample` ~2,9 GB, `InterfaceMetricHourly` ~2,2 GB, `BgpPeerSample` ~586 MB, `MitigationFastDecision` ~344 MB, `DeviceMetricSample` ~334 MB; `InterfaceMetricSample` particionado ~5,2 GB.
- **Piloto SNMP (60 min, concorrência 2)**: banco +14,0 MB/58,8 min (**~13,8 MB/h**); `InterfaceMetricSample` +8,7 MB/h; `InterfaceOpticalSample` +0,38 MB; `DeviceMetricSample` +0,04 MB; LSN +585 MB/h; WAL diretório p50 240 MB/pico 480 MB; sem crescimento descontrolado.
- **Avaliação consolidada do piloto (13 h 58 min, até 2026-12-18 12:27 UTC)**: banco **+226,9 MB em 13,78 h = 16,47 MB/h**; `InterfaceMetricSample` +11,52 MB/h; `InterfaceMetricHourly` +0,85 MB/h; `InterfaceOpticalSample` +0,35 MB/h; `DeviceMetricSample` +0,03 MB/h; WAL p50 112 MB/máx 160 MB; 31–35 conexões; 0 transações longas. A cadência de 180 s aumentou a taxa de amostras em relação aos ~400 s, mas o crescimento permaneceu bem abaixo do limite de 100 MB/h; a expansão progressiva em lotes de 4 deve continuar medindo o crescimento real. Não excluir histórico para compensar crescimento; primeiro medir, depois decidir retenção/particionamento com aprovação.
- **Tentativa de expansão (2026-12-18, antes da publicação P0/P1)**: nenhuma migration aplicada naquele momento (permaneceram **55 migrations** até 18:47:11 UTC); Lote 1 (8 hosts, 60 min) cresceu **+22,4 MB/60 min = 22,61 MB/h** (`InterfaceMetricSample` +18,27 MB/h; `InterfaceMetricHourly` 0; `InterfaceOpticalSample` +0,2 MB; `DeviceMetricSample` 0; WAL 112 MB; conexões PG 32–34; 0 transações longas). Lote 2 (12 hosts, janela com incidente de rede) cresceu **+19,8 MB/60 min = 19,99 MB/h** (`InterfaceMetricSample` +16,05 MB/h; WAL 112 MB; PG 32), com menor volume de amostras devido às falhas/timeouts. Nenhuma partição/histórico foi apagado; a manutenção horária (`netvision-snmp-retention.timer`) rodou às 13:17 e 14:17 UTC com `outcome=ok` e `dropEnabled=false`.
- **Monitoramento**: `server.csv` da janela do piloto registra tamanho do banco, WAL, tabelas, conexões e leases; o monitor continua até `2026-12-18 22:40:45 UTC`; o parecer do piloto usa o snapshot de `12:27 UTC` e a expansão tem evidências próprias (`expansion-batch1-eval.json`, `expansion-batch2-eval.json`, `expansion-incident-batch2.txt`); ver [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md).

## 4. Backup, restauração e rollback

### 4.1 Procedimento de backup (antes de qualquer migration/publicação)

1. Verificar espaço livre para dump + WAL + índices + operação simultânea (mínimo de segurança ≥ 8 GiB livres; na IMPLANTAR havia ~16–19 GB).
2. `pg_dump -Fc` da base `netvision` para `/var/backups/netvision/<timestamp>-<motivo>.dump`.
3. Gerar `.sha256`, `.manifest` (tamanho, data, contagem de tabelas/objetos) e validar com `pg_restore --list`.
4. Salvar drop-ins/units/releases envolvidos (tar) e registrar hashes.
5. Confirmar recuperação app-only em schema/transação separada quando a mudança for de schema (como feito para BIGINT/lease).

Backups preservados na IMPLANTAR: `20261217T192945Z-pre-ifindex-bigint.*` (BIGINT), `20261217T211358Z-pre-snmp-pilot.*` (piloto SNMP), `20261217T184937Z-virtual-pre-conversion-dashboards.dump` (conversões), `20261217T184839Z-validator-api-*` (validador), `20261217T194021Z-cleanup-evidence.tar.gz` (limpeza), além dos dumps completos anteriores em `/var/backups/netvision`.

### 4.2 Estratégias de rollback

| Mudança | Rollback recomendado | Observação |
| --- | --- | --- |
| ifIndex BIGINT | app-only: `patch-api.sh rollback` para release anterior mantendo BIGINT | validado com cliente Prisma antigo; **não** executar down SQL após valores > INT4 |
| SnmpHostLease / piloto SNMP | `patch-snmp-pilot.sh rollback` (remove drop-in, volta à release BIGINT r2) ou `disable` (`SNMP_POLL_PARALLEL_ENABLED=false`) | mantém tabela `SnmpHostLease`; sem `DROP` |
| Dashboards V2 / virtuais | rollback de aplicação (release/drop-in) + restaurar dump específico se necessário | não remove tabelas V2/histórico sem backup e autorização |
| Conversões de painéis | restaurar `20261217T184937Z-virtual-pre-conversion-dashboards.dump` e arquivar virtuais | preserva histórico próprio |
| Schema em geral | restauração completa a partir do dump verificado | exige janela, parada coordenada, autorização e verificação pós-restore |

### 4.3 Restauração (procedimento genérico)

```bash
# exemplo genérico — nunca executar em produção sem autorização e janela
pg_restore --clean --if-exists --no-owner --role=<owner> \
  -d "<DATABASE_URL_ALVO>" /var/backups/netvision/<dump>.dump
```

- Antes de restaurar, parar API/Fast Observer/MCPs que escrevem no banco, confirmar integridade do dump (`pg_restore --list`, `.sha256`), preservar o banco atual com dump próprio.
- Após restaurar, subir a release compatível com o schema restaurado, validar migrations (`prisma migrate status`), `/health`, amostras, dashboards, virtuais, OLT, MCP e serviços dependentes.
- Nunca restaurar dump de produção em ambiente público/Git; dados de produção permanecem somente no servidor/backups autorizados.

## 5. Boas práticas e restrições

- Toda migration nova deve ser aditiva, revisada, testada em PostgreSQL real (schema temporário) e acompanhada de plano de rollback e backup.
- Não executar `prisma migrate reset`, `DROP DATABASE`, `DROP TABLE`, `VACUUM FULL` ou descarte de partições sem autorização explícita.
- Não armazenar credenciais/URLs reais em docs; usar placeholders (`<DATABASE_URL_ALVO>`, `<owner>`).
- Preservar os 4 bancos QA inativos (`netvision_trends_qa`, `netvision_autoall_qa`, `netvision_predeploy_qa`, `nv_l3_dbg`) até backup verificado + aprovação específica; bancos ativos (`netvision`, `netvision_alarm_preview`, `netvision_fast_observe`, `netvision_x15_qa`) não podem ser removidos.
- Após restart da API, validar/ reiniciar MCPs dependentes (ver [`INSTALACAO_PORTABILIDADE.md`](./INSTALACAO_PORTABILIDADE.md)).

## 6. Migration aditiva de integridade SNMP e recuperação histórica (aplicada em 2026-12-18)

- **Migration:** `apps/api/prisma/migrations/20261218120000_snmp_counter_integrity/migration.sql` (commit `b15b7701`) — adiciona colunas nullable `InterfaceMetricSample.counterWidth`, `counterSource`, `quarantinedAt`, `quarantineReason`; cria `InterfaceMetricHourlyBackup` (PK `interfaceId,bucketStart`, cópia dos agregados antes da correção, `backedUpAt`/`reason`) e `SnmpRecoveryRun` (`id`, `mode`, `installation`, `startedAt`, `finishedAt`, `summary` JSONB). Nenhum `DROP`/`DELETE`; **56ª migration aplicada em produção às 2026-12-18 18:47:11 UTC**.
- **Leitura (atualizada pela separação de métricas `55d8cb3b`):** `USABLE_TRAFFIC_SAMPLE_SQL` inicia por `m."quarantinedAt" IS NULL` e é usado para tráfego/`sampleCount`/retention/gráficos/virtuais; `USABLE_TRAFFIC_SAMPLE_BASE_SQL` mantém a validade base **sem** quarentena para erros/descartes, preservando métricas válidas mesmo em linhas cujo tráfego foi invalidado. Linhas antigas ficam com proveniência `NULL` (desconhecida) e nunca são comparadas com contador de proveniência conhecido.
- **Recuperação (Fase 1 autorizada e executada):** script `snmp:recover` em dry-run por padrão (`SET TRANSACTION READ ONLY`); `--apply` roda em transação única com advisory lock, backup em `InterfaceMetricHourlyBackup`, quarentena aditiva, reagregação via `USABLE_TRAFFIC_SAMPLE_SQL` e auditoria em `SnmpRecoveryRun`. Resultado na IMPLANTAR: **3.838 linhas quarentenadas**, **1.812 buckets em backup**, **937 buckets alterados**, **0 buckets de erros/descartes alterados**, 2 `SnmpRecoveryRun` (apply + idempotência). Detalhes, classificação, validação pós-apply e rollback em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4. **Nenhuma linha bruta foi apagada e os originais permanecem preservados para auditoria.**

## 7. Coleta seletiva SNMP — migration aditiva `20261220120000_snmp_selective_collection` (APLICADA na IMPLANTAR em 2026-12-21 12:51:53 UTC)

Implementada em código em 2026-12-20 e **publicada na IMPLANTAR em 2026-12-21** (57ª migration aplicada às 12:51:53 UTC; `prisma migrate deploy` sobre release versionada, backup verificado antes; ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md)). Somente criação de tabelas novas; nenhuma tabela existente é alterada. Conteúdo em produção após o piloto: 15 linhas em `SnmpCollectionInterfacePolicy` (perfil 60 s), `SnmpCollectionSetting` e `SnmpCollectionDevicePolicy` vazias. Crescimento medido na janela oficial: ~+30 MB/h no total do banco (regime pré-existente de 18 hosts; a coleta seletiva do piloto contribui ~+0,4 MB/h).

| Tabela | Colunas principais | Chaves/índices |
| --- | --- | --- |
| `SnmpCollectionSetting` | `operator` (PK), `defaultCadenceSeconds` (int, null = sem override), `updatedById`, `createdAt`, `updatedAt` | PK `operator` — um override global por operadora |
| `SnmpCollectionDevicePolicy` | `deviceId` (PK), `operator`, `cadenceSeconds` (int), `note` (text), `updatedById`, `createdAt`, `updatedAt` | PK `deviceId`; FK `deviceId → Device(id) ON DELETE CASCADE`; índice `operator` |
| `SnmpCollectionInterfacePolicy` | `interfaceId` (PK), `operator`, `cadenceSeconds` (int), `note` (text), `updatedById`, `createdAt`, `updatedAt` | PK `interfaceId`; FK `interfaceId → Interface(id) ON DELETE CASCADE`; índice `operator` |

- **Isolamento por operadora:** `operator` em todas as tabelas; as leituras filtram `operator = NETVISION_OPERATOR` e o serviço responde `409 OPERATOR_SCOPE_VIOLATION` para outra operadora.
- **Sem alteração de dados existentes:** nenhuma coluna em `Interface`, `Device`, `InterfaceMetricSample` ou agregados; nenhuma nova categoria de amostra (a coleta seletiva grava `InterfaceMetricSample` com a mesma estrutura e proveniência Counter64/HC).
- **Impacto de armazenamento:** ver [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md) §8.1 (piloto de 16 interfaces 60 s ≈ +640 amostras/h ≈ +0,37 MB/h ≈ +9 MB/dia; ~0,6 KB por amostra derivado de +34,96 MB/h com ~60 mil amostras/h na janela de 18 hosts).
- **Rollback:** a migration é aditiva e não afeta a release anterior; rollback de aplicação (`SNMP_POLL_SELECTIVE_ENABLED=false`) mantém as tabelas. Remover as três tabelas exige backup das configurações e aprovação específica; nunca há `DROP` automático.
- **Convenção Prisma:** os três modelos foram adicionados ao `schema.prisma` com relações opcionais em `Device.collectionPolicy` e `Interface.collectionPolicy`; `prisma generate` executado nos testes locais.