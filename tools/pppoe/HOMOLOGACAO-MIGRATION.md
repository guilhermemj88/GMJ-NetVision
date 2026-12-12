# Homologação do mecanismo de migration PPPoE (12/12/2026)

Ambiente: **PostgreSQL 16 isolado em container**, porta 55432, banco `netvision_hml`,
repositório montado somente leitura. **Nada foi executado na IMPLANTAR nem em
equipamento de rede.**

Reprodução fiel: `_prisma_migrations` criada com o DDL exato do Prisma e as **29
migrations anteriores** (todas menos as três de PPPoE) aplicadas na ordem real, com o
SHA-256 de cada arquivo — o mesmo estado de schema/registro que a IMPLANTAR teria antes
desta janela. Nenhum dado sensível foi copiado.

Migration homologada: `20261212100000_pppoe_device_role`
Checksum SHA-256 do `migration.sql`: `abbf95dfe33f425f1a4f30657bb91319a35f379278c56c29ef185abebe40919b`

---

## Resultado por requisito

| # | Requisito | Evidência | Veredito |
|---|---|---|---|
| 1 | Aplicação exclusiva da autorizada | `--apply` imprimiu só `20261212100000_pppoe_device_role`; `to_regclass`: role tables criadas, `PppoeSession`/`PppoeOnlineSample` **NULL**; total de migrations 29 → 30 | **PASS** |
| 2 | Transação atômica DDL + registro | `migration.sql` + `INSERT _prisma_migrations` no mesmo `psql -1` | **PASS** |
| 3 | Compatibilidade do registro manual com o Prisma | `prisma migrate deploy` num banco de controle gravou **exatamente o mesmo checksum** (`abbf95df…`); colunas `id/checksum/finished_at/migration_name/started_at/applied_steps_count` aceitas | **PASS** |
| 4 | Reexecução idempotente / bloqueio de duplicação | segunda execução: `Recusado: … ja esta aplicada` (**exit 4**); contagem de linhas permaneceu 1 | **PASS** |
| 5 | Falha parcial e rollback | conflito pré-existente em `PppoeDeviceRoleEvent` → erro no meio do arquivo; depois do rollback: primeira tabela **ausente** e **0** linhas de migration; removido o conflito, reaplicou com sucesso | **PASS** |
| 6 | Reconhecimento pelo Prisma | `prisma migrate status` lista **apenas as duas adiadas** como pendentes; a autorizada não aparece como pendente/falha | **PASS** |
| 7 | As duas proibidas permanecem pendentes | `--check` após a aplicação: `PENDENTE` só `pppoe_session_inventory` e `pppoe_online_samples`; `DRIFT` vazio | **PASS** |
| 8 | Proteção contra deploy acidental | `deploy-guard.sh` recusou com **exit 3** (`ADIADA_PENDENTE`); um `prisma migrate deploy` **sem guarda** aplicou as duas proibidas no banco de teste — confirma o risco e a necessidade do guard | **PASS (com guarda)** |
| 9 | Rollback preserva tabelas e eventos | com 1 classificação + 1 evento, `rollback-funcao-pppoe.sql` **abortou** (`existem 1 classificacoes e 1 eventos`, exit 3) e os dados permaneceram; só com tabelas vazias a remoção ocorreu | **PASS** |
| 10 | Rejeição de divergências | migration aplicada inexistente na pasta → `DRIFT 20990101000000_fake_from_db`; proibida marcada como aplicada → `--apply` **exit 5**; tabela existente sem registro → falha transacional (item 5) | **PASS** |

## Decisão

**GO** para o mecanismo `migration-autorizada.sh`, com duas condições operacionais:

1. o deploy da janela usa **exclusivamente** esse mecanismo (nunca `prisma migrate
   deploy` direto);
2. qualquer automação que rode `migrate deploy` passa a usar `deploy-guard.sh`, que
   recusa enquanto as duas migrations adiadas estiverem pendentes.

O registro manual é compatível com o Prisma: checksum idêntico ao calculado pelo próprio
Prisma e `migrate status` coerente. Não é necessário outro mecanismo de aplicação.

## Observações

- `applied_steps_count` é gravado como `1` (uma etapa). O Prisma não valida esse campo.
- `--apply` é **fail-closed**: sem `CONFIRM` exato, com a autorizada já aplicada, com
  qualquer adiada já aplicada ou com falha de SQL, nada é gravado.
- O `deploy-guard.sh` não substitui a revisão humana: ele barra o caso conhecido
  (migrations adiadas pendentes) e pode ser liberado com `ALLOW_DEFERRED_PPPOE=1` na
  janela futura autorizada.

## Artefatos

| Arquivo | Papel |
|---|---|
| [migration-autorizada.sh](./migration-autorizada.sh) | `--check` e `--apply` com transação única |
| [deploy-guard.sh](./deploy-guard.sh) | bloqueia `migrate deploy` com adiadas pendentes |
| [rollback-funcao-pppoe.sql](./rollback-funcao-pppoe.sql) | rollback guardado (aborta com dados) |
| [PUBLICACAO-IMPLANTAR.md](./PUBLICACAO-IMPLANTAR.md) | runbook da janela |
