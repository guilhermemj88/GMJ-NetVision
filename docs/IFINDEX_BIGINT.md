# ifIndex SNMP acima de INT4 — correção aplicada e validada (OLT IIE-VSR-X15-OLT-01)

Situação (consolidado 2026-12-18): **correção publicada controladamente na IMPLANTAR e preservada nas releases posteriores** (incluindo o piloto SNMP `snmp-parallel-pilot-5cae1eff`, que mantém o schema BIGINT). Migration `20261217180000_ifindex_bigint` aplicada (54ª migration; três colunas `ifIndex` BIGINT; total atual 55 migrations com `SnmpHostLease`), release histórica de referência `virtual-ifindex-bigint-r2-178bc5f2` (base BIGINT `e34a0103` + hotfix `178bc5f2`), Web `4cc0de90`. Recuperação app-only foi exercitada em produção mantendo o schema BIGINT (sem down destrutivo). OLT `IIE-VSR-X15-OLT-01` coletando 76 interfaces (64 GPON, 64 ifIndex altos).

Consolidação de inventário/UNKNOWN/reconciliação: [`INVENTARIO_INTERFACES.md`](./INVENTARIO_INTERFACES.md).

## Diagnóstico

- Equipamento investigado: `IIE-VSR-X15-OLT-01` (Huawei MA5800-X15, `172.16.214.14:161`), somente leitura via SNMP.
- `ifNumber = 72`; o walk IF-MIB retornou 76 entradas de `ifIndex`, todas únicas. Distribuição por `ifType`: 4 lógicos/gerência (`InLoopBack0`, `NULL0`, `MEth0`, `Vlanif100`), 8 ethernet e 64 GPON. O `ifNumber=72` do equipamento corresponde exatamente a 8 ethernet + 64 GPON, excluindo os 4 lógicos; por isso a descoberta continua conservadora (`complete=false`) e **nunca reconcilia ausências** com base nessa descoberta, mas as 76 interfaces são upsertadas normalmente.
- 64 interfaces GPON (`GPON 0/1/x`) têm ifIndex acima de 2³¹−1. Exemplo: sufixo OID `4194312192` (`0xFA000000`), com valor de tabela SNMP `INTEGER: -100655104`; a faixa vai de `4194312192` a `4194340608` (passo 256).
- O fabricante codifica o mesmo valor unsigned de 32 bits como INTEGER assinado no varbind de valor (`-100655104`) e como sufixo OID unsigned (`4194312192`). Para todas as 76 entradas, o valor negativo somado a 2³² coincide exatamente com o sufixo OID; não há colisões.
- Consequências: o adaptador de descoberta descartava valores negativos de ifIndex e a API/Prisma não conseguia consultar `Interface.ifIndex = 4194312192` porque o campo era `INT4` (erro de overflow do PostgreSQL). O servidor possuía apenas 12 interfaces de baixo ifIndex do OLT, e a coleta permanecia falha.

## Correção preparada

Commit `e34a0103`:

- `normalizeSnmpIfIndex(value, oid)`: aceita inteiro positivo até `2³²−1`; para valor negativo de 32 bits aplica complemento de dois (soma `2³²`) **somente** quando o resultado é positivo, cabe em 32 bits e coincide exatamente com o sufixo do OID. Rejeita divergência, zero, fora de faixa ou valor não inteiro; nunca usa truncamento/módulo.
- Descoberta IF-MIB passa a usar o índice normalizado em `discoverIfMib`; a completude (`ifNumber` × ifIndex únicos normalizados) continua exigindo igualdade. No OLT, `72 × 76` resulta `complete = false`, portanto não há reconciliação/remoção de inventário nesse equipamento, mas as 76 interfaces são upsertadas.
- `ifIndex` passa a `BigInt` em `Interface`, `MplsAc` e `MitigationTrafficObservation` (`apps/api/prisma/schema.prisma`).
- Conversões nos limites Prisma/PostgreSQL (`toDbIfIndex`/`fromDbIfIndex`) em repositórios de inventário, MPLS, alarmes, alert center, ocorrências, físico, FAST, observer, bridge reader, telemetria de mitigação e tráfego. Leituras de `ifIndex` voltam como `number` na API; escritas e filtros usam `BigInt`.
- ifIndex sintéticos negativos existentes (usados na reconciliação) são preservados como valores negativos; a normalização só converte para unsigned quando há evidência do sufixo OID.

## Migration e impacto

Migration: `apps/api/prisma/migrations/20261217180000_ifindex_bigint/migration.sql`.

```sql
ALTER TABLE "Interface" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
ALTER TABLE "MplsAc" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
ALTER TABLE "MitigationTrafficObservation" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
```

- A alteração de tipo não trunca nem perde valores; preserva negativos e valores altos.
- Tamanhos medidos na IMPLANTAR (2026-12-17): `Interface` 13 MB (3.039 linhas; faixa observada 1..234.954.944), `MplsAc` 3,5 MB (1.309 linhas), `MitigationTrafficObservation` 3.470 MB (2.183 MB heap + 1.286 MB índices; 6.961.734 linhas). Somente `MitigationTrafficObservation` é grande; `Interface` e `MplsAc` terminam em menos de 1 s.
- Benchmark real em scratch schema `r5_bench` com tabela `LIKE` de `MitigationTrafficObservation` (500.000 linhas, 253 MB): `ALTER COLUMN "ifIndex" TYPE BIGINT` levou **8.509 ms**. Extrapolação linear para 6.961.734 linhas (~13,92×): **~118 s**; com folga para índices, I/O, checkpoint e disputa de lock, estimar **90–150 s** de `ACCESS EXCLUSIVE` em `MitigationTrafficObservation` e reservar **janela de manutenção de 10–15 min** (inclui backup, parada/retomada de API e FAST observer e verificações). `r5_bench` foi removido.
- Espaço: pico de reescrita ~3,5 GB (heap+índices) + WAL/conteúdo de backup; disco atual ~16,9 GB livres (79% usados) é suficiente com margem, mas o preflight exige **>= 8 GiB livres** antes de iniciar e backup completo verificado. `wal_level=replica`, `max_wal_size=1 GB`, `archive_mode=off`.
- Os relacionamentos continuam apontando para `Interface.id`; o índice único `Interface(deviceId, ifIndex)` é reconstruído pelo PostgreSQL. `MitigationTrafficObservation` não possui índice contendo `ifIndex`; seus índices (pkey, interfaceId+collectedAt, collectedAt) não são alterados semanticamente.
- Compatibilidade: Prisma, PostgreSQL, API, Web e MCP recebem `ifIndex` como número JSON (conversão BigInt↔number nas bordas, testada para `4194312192`); a identidade de interface continua sendo `(deviceId, ifIndex)` e nenhum valor é convertido por módulo. `JSON.stringify` de payloads com ifIndex alto foi testado sem vazamento de BigInt.
- **Recuperação/rollback de aplicação após valores > INT4**: validado em scratch schema PostgreSQL com o cliente Prisma da release antiga `b84e58bc` (schema INT4) contra coluna BIGINT contendo `4194312192`: `findMany`, `updateMany` por `id` e por `ifIndex=4194312192`, e `findUnique` composto `(deviceId, ifIndex)` funcionaram. Portanto, após a entrada dos primeiros ifIndex > INT4, voltar a API para `1f5e334c` (ou `b84e58bc`) mantendo o schema BIGINT funciona, sem depender de migration down; `netvision-fast-observer` atual usa cliente Prisma da mesma linhagem e foi validado nesse cenário de leitura/escrita.

## Rollback

Arquivo: `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql`.

- Bloco PL/pgSQL verifica `Interface`, `MplsAc` e `MitigationTrafficObservation`; se qualquer ifIndex estiver fora de `[-2147483648, 2147483647]`, lança exceção e **recusa** o rollback (sem truncar).
- Só converte de volta para `INTEGER` quando todos os valores cabem em INT4.
- Rollback de aplicação (voltar o bundle/release da API sem reverter o schema) é compatível: o PostgreSQL continua com BIGINT e o código antigo lê os valores existentes, desde que nenhum valor alto seja consultado pelo código antigo. A migration de ifIndex não deve ser revertida sem backup e autorização específica.

## Validação já executada (sem persistir alterações em produção)

- Testes unitários de normalização e descoberta com ifIndex alto: `snmpv2c-discovery-adapter.test.ts` (inclui MA5800 `ifNumber=72` × 76 entradas → `complete=false`, 76 interfaces, 64 altas sem truncar).
- Testes de serviço/repositório: descoberta `complete:false` persiste interfaces com `replaceInterfaces(..., { reconcileMissing: false })` (`snmp-service.test.ts`); armazenamento/leitura de ifIndex alto, preservação de negativos e serialização JSON sem vazamento de BigInt (`prisma-host-repository.test.ts`). 87 testes direcionados passaram.
- Compatibilidade do cliente Prisma antigo (`b84e58bc`): `findMany`, `updateMany` por `id` e por `ifIndex=4194312192`, `findUnique` composto `(deviceId, ifIndex)` contra coluna BIGINT em scratch schema — todos passaram; nenhum resíduo persistido.
- Migration testada em transações/scratch schema no PostgreSQL de produção com rollback ao final:
  - Teste A: aplica a migration em tabelas mínimas, confirma tipos `bigint` e preserva `1`, `-2`, `4194312192`, `-2147483648`;
  - Teste B: aplica migration + down, confirma retorno a `integer` preservando `1`, `-2`;
  - Teste C: insere ifIndex alto e executa down; o down foi corretamente recusado pelo guard (exit 3 do psql).
- Suíte API consolidada: 0 erros TypeScript; testes API amplos executados na consolidação (ver `docs/CONSOLIDACAO_IMPLANTAR.md`; as falhas restantes do laboratório Hermes são de ambiente, não regressões).
- Nenhum schema/teste temporário permaneceu no banco (`r5_rollback_test` e `r5_bench` removidos).

## Publicação executada na IMPLANTAR (2026-12-17)

Pacote utilizado: `api-patch-r6-bigint` (release `virtual-ifindex-bigint-e34a0103`), com backups e rollback definitivo transferidos para `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`.

### Preflight e janela

- Preflight `check`: **17/17 PASS** — API na release validadora `virtual-interfaces-1f5e334c`, hashes do bundle/migration, 53 migrations, 3 colunas `integer`, 31 virtuais ativas, sem transação longa, 16 GiB livres, backup gravável, unidades ativas.
- Verificação adicional read-only antes da janela:
  - BGP: apenas `BgpMitigationRuntime` em `DISABLED` (17) e `NORMAL` (25); nenhuma operação em `TRIGGER_PENDING/MITIGATING/RECOVERY_PENDING/RECOVERING/RECONCILIATION_REQUIRED`; `MitigationAutomationRecord` sem `PENDING/SENDING/IN_PROGRESS`; 0 eventos BGP/DDoS nos últimos 30 min.
  - Tabelas: `Interface` 13 MB / 3.039 linhas; `MplsAc` 3.488 kB / 1.309 linhas; `MitigationTrafficObservation` 3.472 MB / 6.966.094 linhas (min 141, max 289).
  - Recuperação app-only com schema BIGINT reconfirmada em scratch schema `r6_rollback_test`: cliente Prisma da release validadora leu `ifIndex=4194312192`, fez `updateMany` por ifIndex e por id e `findUnique` composto; scratch removido.
- Backup: dump completo `20261217T192945Z-pre-ifindex-bigint.dump` (1,5 GB) com `.sha256`, `pg_restore --list` verificado, drop-ins (`...-ifindex-bigint-dropins.tar.gz`) e `server.cjs` base preservados em `/var/backups/netvision`.
- Janela real: backup iniciou 19:29:45 UTC; API/FAST parados para migração; `prisma migrate deploy` executou **19:35:42 → 19:37:42 UTC (2 min exatos)**; a janela completa de manutenção (backup + migrate + ativação) ficou em ~10 min, dentro da estimativa de 10–15 min.
- Incidente controlado no primeiro `publish`: a migration foi aplicada com sucesso e validada (`bigint,bigint,bigint`, 54 migrations), mas o pós-check encontrou `netvision-mcp`, `netvision-mcp-vsi` e `netvision-mcp-vsi.socket` inativos — `netvision-mcp` tem `Requires=netvision-api` e o socket VSI tem `PartOf=netvision-api`, então o stop/restart da API os derruba. O script acionou **rollback app-only automático** para `virtual-interfaces-1f5e334c` mantendo o schema BIGINT; API respondeu `/health` 200 com o cliente antigo sobre BIGINT (comprovação real da recuperação app-only). Em seguida a release BIGINT foi ativada e os MCPs foram reiniciados explicitamente; o script foi corrigido para reiniciar os MCPs após cada restart/rollback da API.

### Publicação e hotfix Counter64

- Release ativa inicial: `virtual-ifindex-bigint-e34a0103`, drop-in de 100 `z` `-ifindex-bigint-api.conf`.
- Após a descoberta das 76 interfaces da OLT, o primeiro poll completo retornou HTTP 502: `InterfaceMetricSample.createMany()` não conseguia converter `18446744073709551615` (`2^64-1`). Investigação SNMP read-only confirmou que as 64 GPON retornam `ifHCInOctets`/`ifHCOutOctets = 18446744073709551615` quando indisponíveis (16 GPON `DISABLED`, 48 com contador válido). PostgreSQL BIGINT é assinado (máx. `9223372036854775807`), portanto o sentinela não pode ser persistido nem deve virar zero/tráfego falso.
- Hotfix `178bc5f2`: `MAX_PERSISTABLE_COUNTER = 9223372036854775807n`; valores acima disso (ou negativos) são descartados em `toBigIntIndexMap` sem truncar e sem gerar amostra de tráfego; status/descoberta continuam sendo persistidos. Release ativa final: **`virtual-ifindex-bigint-r2-178bc5f2`** (drop-in de 105 `z` `-ifindex-bigint-r2-api.conf`; bundle SHA-256 `4b32b14dffecf6a154ad6cc7e0f7ad5643fe30621b91ead8c2d95706f4dfa3b8`).
- Rollback app-only de aplicação: `bash /opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/patch-api.sh rollback` (remove o drop-in novo e volta para `virtual-interfaces-1f5e334c`, mantendo BIGINT; **não executa o down SQL**; também reinicia os MCPs).

### Validação pós-publicação

- Schema: `ifIndex` `bigint` nas 3 tabelas; 54 migrations; histórico preservado (`InterfaceMetricSample` anterior + novas amostras); 64 interfaces com ifIndex > INT4.
- OLT `IIE-VSR-X15-OLT-01`:
  - 76 interfaces no inventário, todas com ifIndex único (`2097152..4194340608`), sendo **64 GPON** e 12 demais (4 lógicos/gerência + 8 ethernet);
  - 64/64 GPON com ifIndex elevado preservado (sem truncamento/colisão); status coletado (16 `DISABLED` com Counter64 sentinela sem amostra falsa; 48 com contadores válidos e amostras; 12 interfaces de baixo ifIndex com amostras);
  - poll manual após hotfix: HTTP 200, `interfacesChecked=76`, `interfaceSamples=60` (12 baixas + 48 GPON com contadores válidos), `telemetry.samples=60`, `skipped=0`, `baselines=0`; `DeviceSourceHealth SNMP = CONNECTED`;
  - sem reconciliação de ausências (`complete=false` permanece; `replaceInterfaces(..., { reconcileMissing: false })`).
- Serviços/rotas: API `/health` 200; Web `http://127.0.0.1:3000/` 200; rota virtual sem autenticação 401; MCP/MCP-VSI/readonly ativos; FAST observer ativo e gravando `MitigationTrafficObservation` (3.230+ amostras recentes, `mto_nonint=0`, sem erros Prisma/BIGINT); 18 hosts com polling recente; nenhuma regressão de contagem de interfaces nos demais equipamentos; 31 virtuais e dashboards `clientes-implantar:30`/`uplinks-bgp-implantar:4` preservados.
- Backup e rollback: dump/manifest em `/var/backups/netvision/20261217T192945Z-pre-ifindex-bigint.*`; pacote/migration/down/README em `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`. Down SQL nunca foi executado e continua guardado para uso somente antes de qualquer valor > INT4, com backup e autorização específica.
