# VNT — cliente Prisma único (PREPARADO, NÃO APLICADO, NÃO MEDIDO)

Alteração **separada** do pacote mínimo de performance. Não entra na release
`vnt-hosts-perf-1feab410` e não foi publicada.

## Investigação (medida na release ativa)

| Evidência | Como foi obtida | Resultado |
|---|---|---|
| Instanciações de `PrismaClient` | `sourcesContent` do sourcemap do bundle ativo (`7feef326…`) | **21**, em 19 arquivos |
| `connection_limit` na `DATABASE_URL` | `grep` na `/opt/GMJ-NetVision/.env` (sem exibir credencial) | **ausente** → Prisma usa `cpus*2+1` |
| vCPU da instância | `nproc` | 8 → **17 conexões por cliente** |
| Conexões idle no PostgreSQL | `pg_stat_activity` agrupado por `application_name` | **55 idle** (todas com `application_name` vazio), `max_connections=100` |
| RSS da API | `/proc/<pid>/status` | 3,74 GB (heap anon 3,71 GB) |
| `$disconnect()` por repositório | grep na árvore reconstruída | **19 chamadas** |

Conclusão da investigação: existe um conjunto de clientes independentes, cada um com o
próprio pool. **Não está provado que isso cause os 3,7 GB de RSS** — parte da memória é
do `/api/hosts` sob carga (medido: 4,61 GiB com a consulta antiga contra 1,02 GiB com a
corrigida, no mesmo container e mesma base). O efeito do cliente único precisa ser medido
antes de qualquer afirmação.

## Alteração preparada

1. Novo `src/infrastructure/persistence/prisma-client.ts` (neste diretório): cliente único
   via `globalThis` + `disconnectPrismaClient()` para o shutdown do processo.
2. Nos 19 arquivos listados em `sites.txt`, trocar `new PrismaClient()` por `prismaClient`
   (import relativo a `../../infrastructure/persistence/prisma-client.js`).
3. Nos 19 `disconnect()` de repositório, **não** fechar o pool: virar no-op (ou remover o
   método) e deixar o fechamento só no shutdown.
4. `DATABASE_URL` com `connection_limit=10&pool_timeout=20` (mesmo padrão já documentado no
   `.env.example` da base recuperada).

## Riscos identificados

- **19 `$disconnect()`**: sem neutralizá-los, o primeiro repositório que fecha derruba o
  pool compartilhado (erro intermitente em todas as rotas). É a razão de não misturar com
  o pacote mínimo.
- `mitigation-schema-probe` e `media-schema-probe` instanciam o cliente em construtores
  chamados por requisição: hoje isso abre/fecha pools com frequência.
- Serviços que compartilham o processo (worker de mitigação) precisam do mesmo cliente.

## Plano de medição (fase seguinte)

1. Build do bundle com as 3 mudanças, no mesmo pipeline do pacote F30.
2. No mesmo container: 50 requisições a `/api/hosts` + `/api/alarms`, e medir
   `select count(*) from pg_stat_activity where datname='netvision'` e a RSS do processo.
3. Comparar com a release ativa nas mesmas condições (controle: 55 conexões / 3,7 GB no
   host real; no laboratório o número será menor por ter um único serviço).
4. Só então afirmar ganho — com número.

## Compatibilidade a validar antes de aplicar

- `create-admin` e scripts (`tsx src/scripts/*`) continuam funcionando com o singleton.
- Shutdown gracioso (`installGracefulShutdown`) fecha o cliente uma única vez.
- Testes existentes que injetam `PrismaClient` falso continuam válidos (o construtor
  continua aceitando um cliente injetado).
