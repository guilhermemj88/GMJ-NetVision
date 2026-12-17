# ifIndex SNMP acima de INT4 — correção preparada (OLT IIE-VSR-X15-OLT-01)

Situação: investigação concluída em 2026-12-17; código, migration e rollback preparados na branch de consolidação. **Nada foi aplicado em produção nem publicado.** Produção permanece na API `b84e58bc` / Web `4cc0de90`.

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

## Publicação preparada (aguardando autorização específica)

O pacote local `C:\projetos\_virtual-publish\api-patch-r6-bigint` contém `server.cjs` e `server.cjs.map` do commit `e34a0103` (base `1f5e334c` + BIGINT), `migration.sql`, `migration.down.sql`, `release.env`, `patch-api.sh` e preflight/backup/rollback app-only. **Nada foi enviado para produção, aplicado ou publicado.**

Comandos previstos no servidor (somente após autorização específica):
- `patch-api.sh status` — estado atual sem alteração;
- `patch-api.sh check` — verifica base `virtual-interfaces-1f5e334c`, hashes, 53 migrations, 3 colunas `integer`, 31 virtuais ativas, ausência de transação longa, >= 8 GiB livres, diretório de backup gravável, unidades ativas;
- `patch-api.sh install` — cria release `virtual-ifindex-bigint-e34a0103` copiando a release atual e adicionando bundle/migration; não altera serviço;
- `NV_ALLOW_BIGINT_MIGRATION=YES patch-api.sh publish` — exige a variável de autorização; executa backup completo verificado, para `netvision-fast-observer` e `netvision-api`, roda `prisma migrate deploy`, valida tipos/migrations/negativos, ativa drop-in novo (100 `z` + `-ifindex-bigint-api.conf`, posterior ao drop-in de 95 `z` do validador), inicia API e FAST observer, valida `/health`, rota virtual 401, 31 virtuais e unidades;
- `patch-api.sh rollback` — remove o drop-in novo e reinicia a API para `virtual-interfaces-1f5e334c`, mantendo o schema BIGINT; **não executa o down SQL**. Funciona depois da entrada de ifIndex > INT4.

Plano de janela e rollback:
1. Escolher janela de 10–15 min; confirmar backup/sha256, >= 8 GiB livres e ausência de locks longos. O dump completo de `netvision` (~1,5 GB comprimido) é criado em `/var/backups/netvision/<ts>-pre-ifindex-bigint.dump` com `.sha256` e `pg_restore --list` validado; drop-ins e `server.cjs` da base também são copiados.
2. Parar `netvision-fast-observer` e `netvision-api` (quiescência de escritores; Web/MCP não escrevem diretamente no schema). A janela de `ACCESS EXCLUSIVE` de `MitigationTrafficObservation` é estimada em 90–150 s; `Interface`/`MplsAc` somam < 1 s.
3. Aplicar `prisma migrate deploy` na release nova (transação; falha reverte a DDL) e verificar 3 colunas `bigint`, 54 migrations, negativos preservados e índices.
4. Ativar o drop-in novo, iniciar API, validar `/health` e `/api/charts/v1/virtual-interfaces` 401, iniciar FAST observer e conferir as unidades. A coleta SNMP continua no ciclo seguinte; observar a próxima descoberta do OLT (76 interfaces, incluindo `4194312192`) e BGP/MPLS/FAST/GRÁFICOS.
5. Rollback de aplicação: `patch-api.sh rollback` (remove drop-in novo, `daemon-reload`, restart API para `1f5e334c`, mantém schema BIGINT; compatível com ifIndex > INT4 conforme teste do cliente antigo). Restaurar o dump só se houver falha de schema comprovada; o down SQL fica guardado e só pode ser usado antes de qualquer valor > INT4, com backup e autorização específica. Nunca truncar/remover ifIndex alto.
6. Após a janela, monitorar duração do lock, WAL/checkpoints, espaço em disco, erros de coleta e integridade das rotas.
