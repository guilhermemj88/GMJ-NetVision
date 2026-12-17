# ifIndex SNMP acima de INT4 — correção preparada (OLT IIE-VSR-X15-OLT-01)

Situação: investigação concluída em 2026-12-17; código, migration e rollback preparados na branch de consolidação. **Nada foi aplicado em produção nem publicado.** Produção permanece na API `b84e58bc` / Web `4cc0de90`.

## Diagnóstico

- Equipamento investigado: `IIE-VSR-X15-OLT-01` (Huawei MA5800-X15, `172.16.214.14:161`), somente leitura via SNMP.
- `ifNumber = 72`; o walk IF-MIB retornou 76 entradas de `ifIndex`, todas únicas.
- 64 interfaces GPON (`GPON 0/1/x`) têm ifIndex acima de 2³¹−1. Exemplo: sufixo OID `4194312192` (`0xFA000000`), com valor de tabela SNMP `INTEGER: -100655104`.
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
- `Interface` e `MplsAc` são pequenas. `MitigationTrafficObservation` tem ~7 milhões de linhas / ~3,4 GB: a alteração reescreve a tabela e mantém `ACCESS EXCLUSIVE` durante a operação. Exige janela aprovada, backup verificado e espaço livre suficiente (a IMPLANTAR tem ~17 GB livres após a limpeza segura de 2026-12-17; ainda assim a janela e o backup são obrigatórios).
- Os relacionamentos continuam apontando para `Interface.id`; o índice único `Interface(deviceId, ifIndex)` é reconstruído pelo PostgreSQL.
- Compatibilidade: Prisma, PostgreSQL, API, Web e MCP recebem `ifIndex` como número JSON; a identidade de interface continua sendo `(deviceId, ifIndex)` e nenhum valor é convertido por módulo.

## Rollback

Arquivo: `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql`.

- Bloco PL/pgSQL verifica `Interface`, `MplsAc` e `MitigationTrafficObservation`; se qualquer ifIndex estiver fora de `[-2147483648, 2147483647]`, lança exceção e **recusa** o rollback (sem truncar).
- Só converte de volta para `INTEGER` quando todos os valores cabem em INT4.
- Rollback de aplicação (voltar o bundle/release da API sem reverter o schema) é compatível: o PostgreSQL continua com BIGINT e o código antigo lê os valores existentes, desde que nenhum valor alto seja consultado pelo código antigo. A migration de ifIndex não deve ser revertida sem backup e autorização específica.

## Validação já executada (sem persistir alterações em produção)

- Testes unitários de normalização e descoberta com ifIndex alto: incluídos em `snmpv2c-discovery-adapter.test.ts`.
- Testes de repositório com armazenamento/leitura de ifIndex alto e preservação de negativos: `prisma-host-repository.test.ts`.
- Suíte API completa: 1937 passaram, 9 falhas preexistentes em 3 arquivos (ver `docs/CONSOLIDACAO_IMPLANTAR.md`).
- Migration testada em transações/scratch schema no PostgreSQL de produção com rollback ao final:
  - Teste A: aplica a migration em tabelas mínimas, confirma tipos `bigint` e preserva `1`, `-2`, `4194312192`, `-2147483648`;
  - Teste B: aplica migration + down, confirma retorno a `integer` preservando `1`, `-2`;
  - Teste C: insere ifIndex alto e executa down; o down foi corretamente recusado pelo guard (exit 3 do psql).
- Nenhum schema/teste temporário permaneceu no banco.

## Publicação futura (aguardando aprovação)

Não há publicação automática nesta etapa. Quando aprovada, a sequência controlada é:

1. Confirmar backup recente/verificável e janela de manutenção; conferir unidades ativas e `/health`.
2. Aplicar `prisma migrate deploy` (ou a migration específica com `ON_ERROR_STOP=1`), validar tipos/índices e registrar o hash do bundle novo.
3. Publicar o bundle da release consolidada mantendo a release anterior para rollback; validar `/health` e as rotas de interface/BGP/GRÁFICOS.
4. Disparar/observar a descoberta do `IIE-VSR-X15-OLT-01` em modo somente leitura e confirmar as 76 interfaces, inclusive `4194312192`.
5. Rollback de aplicação: restaurar release/drop-in anterior (`b84e58bc` ou a release em uso antes da janela). Rollback de schema: somente com backup e o down guardado; nunca remover a tabela ou truncar ifIndex.
