# Rollback do release MPLS/VPWS (achado A2)

`MplsSource` ganhou o valor `SSH` na migration `20261118150000_mpls_ssh_ldp_discovery`.
Um cliente Prisma gerado pelo schema **anterior** (`3ed18fe`) não conhece esse valor e
**falha a leitura** de todas as tabelas MPLS:

```
Value 'SSH' not found in enum 'MplsSource'
```

Consequência prática: voltar o código da API sem tratar os dados derruba o painel MPLS
e os endpoints `/api/hosts/:hostId/mpls*` (HTTP 500), mesmo com o banco intacto.

**Nada aqui converte SSH para SNMP.** A linha é guardada inteira (JSON) e devolvida
com a proveniência original.

## 1. Como a falha foi reproduzida (PostgreSQL 18 descartável)

```bash
# 1) banco descartável com TODAS as migrations
export DATABASE_URL=postgresql://postgres:<senha>@127.0.0.1:<porta>/a2_rollback?schema=public
npx prisma migrate deploy

# 2) linha com origem SSH em cada tabela (MplsDeviceState, MplsVsi, MplsAc, MplsPw)

# 3) cliente ANTIGO: schema do commit de produção
git show 3ed18fe:apps/api/prisma/schema.prisma > .a2-schema-antigo.prisma
#    trocar a linha `output` do generator para `./.a2-old-client`
npx prisma generate --schema=.a2-schema-antigo.prisma

# 4) sonda (mesmas consultas que a API antiga faz)
node -e "const {PrismaClient}=require('./.a2-old-client');const p=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});p.mplsVsi.findMany().then(r=>console.log('OK',r.length)).catch(e=>{console.log('FAIL',e.message.split('\n').pop());process.exit(1)})"
```

Resultado observado: **FAIL nas quatro consultas** (`mplsDeviceState`, `mplsVsi`,
`mplsAc`, `mplsPw`) com `Value 'SSH' not found in enum 'MplsSource'`.

## 2. Quarentena (antes de subir um build anterior)

Somente com a **API parada**.

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/prisma/rollback/mpls-ssh-quarantine.sql
```

O script:

1. cria `MplsSshQuarantine` (linha inteira em `jsonb` + motivo + carimbo);
2. grava um **snapshot verificável** em `MplsSshQuarantineSnapshot` (contagem + `md5`
   do conteúdo por tabela) **antes** de qualquer `DELETE`;
3. copia as linhas `source='SSH'` das quatro tabelas;
4. remove essas linhas (filhos antes do pai).

Conferência esperada ao final: `device_state=0, vsi=0, ac=0, pw=0, em_quarentena=N`.

Depois disso o build anterior volta a ler normalmente (verificado com o mesmo cliente
antigo: `OK` nas quatro consultas).

## 3. Restauração (ao voltar ao build novo)

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/prisma/rollback/mpls-ssh-restore.sql
```

Ordem pai → filho (`MplsDeviceState`, `MplsVsi`, `MplsAc`, `MplsPw`), reconstruindo a
linha com `jsonb_populate_record`. É idempotente (`ON CONFLICT (id) DO NOTHING`) e
marca `restored_at` em cada linha da quarentena. As tabelas originais mostram
`source='SSH'` novamente.

> A quarentena **não** é apagada: fica como trilha de auditoria. `MplsSshQuarantine` e
> `MplsSshQuarantineSnapshot` são tabelas operacionais, fora do `schema.prisma`.

## 4. Árvore de decisão do rollback

| Situação | Ação |
| --- | --- |
| Nenhuma linha com `source='SSH'` (contagem 0 nas quatro tabelas) | rollback de código **direto**; não precisa de quarentena |
| Existem linhas `SSH` **e** o build anterior vai subir | rodar `mpls-ssh-quarantine.sql` com a API parada, depois subir o build |
| Voltando ao build novo | rodar `mpls-ssh-restore.sql` (idempotente) |
| Banco perdido/corrompido | restaurar o dump verificado do deploy; a quarentena não substitui backup |

## 5. Alternativa por snapshot completo

Se o operador preferir não tocar nas tabelas, o caminho é: `pg_dump` verificado
imediatamente antes do deploy → em caso de rollback, restaurar o dump inteiro. Custo:
perde-se tudo o que foi coletado/persistido depois do dump. A quarentena existe para
evitar essa perda, preservando a proveniência.

## 6. Evidência do ensaio (18/11/2026, PostgreSQL 18 descartável)

| Passo | Resultado |
| --- | --- |
| Linhas SSH inseridas (4 tabelas) + cliente antigo | **FAIL** nas 4 consultas: `Value 'SSH' not found in enum 'MplsSource'` |
| Quarentena | `em_quarentena=4`, tabelas vivas com 0 linhas SSH |
| Cliente antigo após a quarentena | **OK** nas 4 consultas |
| Restauração | 1 linha por tabela, `restored_at` gravado, snapshot com digest por tabela |
| Cliente novo após a restauração | **OK**: `source=SSH` preservado em `MplsDeviceState`, `MplsVsi`, `MplsAc` e `MplsPw` |
