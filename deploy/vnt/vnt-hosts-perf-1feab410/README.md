# Pacote VNT — correção de performance de `/api/hosts` (F30)

Pacote **específico da VNT**, gerado a partir do código exato da release ativa.
Não substitui a API por outra operadora nem por versão anterior: aplica uma única
mudança em `PrismaHostRepository` e recompila o mesmo módulo com o mesmo toolchain.

## Base

| Item | Valor |
|---|---|
| Release ativa | `/opt/GMJ-NetVision-releases/vnt-busca-global-7feef326f564` |
| Bundle ativo | `dist/server.cjs` — 1 738 752 B — sha256 `7feef326f564a10d6568819ad3fa27454012c54d77a2b5f32d518243149dc264` |
| Sourcemap | `dist/server.cjs.map` — sha256 `318bd1f18ebbe8869bae52a853f7db8adbcc06b975a5653fa49a31ca46c6d270` |
| Origem do código | `sourcesContent` do sourcemap (177 módulos) — o **código exato compilado** |
| Arquivo alterado no estado original | sha256 `d1ff1acbe26f7f22fb918ea91a5aa20e80bd16b259154936d9376fefda39e1e5` |

Por que não a árvore `/opt/GMJ-NetVision`: ela está no commit `619bc01` **com 14 arquivos
modificados não compilados**, e o `prisma-host-repository.ts` do disco difere do bundle
ativo em 150 linhas (já contém `searchInterfacesPage`). Compilar a árvore do disco
publicaria funcionalidades que não estão em produção — proibido nesta fase.

## Mudança

Um arquivo: `apps/api/src/infrastructure/persistence/prisma-host-repository.ts`
(patch `prisma-host-repository.patch`, sha256 `c881863a379e01f425766fbc2b4383b4ed7dc95fb208e8638e8456a37d842292`).

- Remove o `include: { metricSamples: { orderBy: timestamp desc, take: 1 } }` de
  `listHosts()` e `getHost()`.
- Adiciona `loadLatestDeviceSysNames()` com `JOIN LATERAL … ORDER BY timestamp DESC LIMIT 1`
  usando o índice existente `(deviceId, timestamp)`.
- Nenhuma outra alteração; nenhuma migration; nenhum índice novo.

Estado após o patch: sha256 `355f77ca78e755968a8692ca0758da08383509297361d7f3d32505420118edef`.

## Artefato

| Item | Valor |
|---|---|
| `server.cjs` | 1 739 846 B |
| sha256 | `1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0` |
| Build | tsup 8.5.1 / esbuild, `format=cjs`, `noExternal=@gmj/shared`, Node v24.19.0 |
| Reconstrução de controle (sem a correção) | 1 738 563 B — **189 B de diferença** do bundle de produção |

## Paridade medida (bundle de produção × candidato)

| Verificação | Resultado |
|---|---|
| Rotas HTTP | **142 = 142**, nenhuma ausente, nenhuma nova |
| `GET /api/hosts` (mesmo banco, mesmos dados) | sha256 do corpo **`de47d8783ed76b4d…` idêntico** (12 209 893 B) |
| `GET /api/hosts/:id` | sha256 **`ceba18cd0bfa6ab3…` idêntico** |
| `detectedHostname` (campo afetado) | idêntico por consequência do corpo idêntico |

## Benchmark (Linux/Docker, PostgreSQL 16 com a forma da VNT)

Base do laboratório: 11 equipamentos, 12 884 interfaces, 1 476 541 `DeviceMetricSample`,
5 153 600 `InterfaceMetricSample`.

| Métrica | Produção | Candidato | Ganho |
|---|---|---|---|
| `/api/hosts` p50 | 13 618 ms | **874 ms** | **15,6×** |
| `/api/hosts` p95 / p99 | 20 668 ms | 1 366 ms | 15,1× |
| 5 chamadas concorrentes | 41 630 ms | **2 343 ms** | 17,8× |
| Memória do container após a carga | 4,61 GiB | **1,02 GiB** | 4,5× |
| PostgreSQL indisponível | — | HTTP **500 em 44 ms** (login), 401 em 2 ms (rota protegida) | falha rápida e explícita |

Amostragem: 5 requisições no bundle de produção e 12 no candidato para p50/p95/p99.

## Publicação (janela autorizada, não executada aqui)

1. Conferir o sha256 do bundle ativo (deve ser `7feef326…`); abortar se diferente.
2. `install -d /opt/netvision-mcp-none` não é necessário: novo diretório de release
   `/opt/GMJ-NetVision-releases/vnt-hosts-perf-1feab410`.
3. Copiar `dist/` do release ativo (hardlink) e **substituir apenas** `dist/server.cjs`
   pelo artefato deste pacote (`install -o root -g root -m 644`).
4. Backup das configurações: drop-ins de `netvision-api.service.d/` e o `.env`
   (somente os nomes/versões; nenhuma credencial é alterada).
5. Novo drop-in `zzzz…-hosts-perf.conf` com `ExecStart` para a nova release
   (o padrão de drop-ins já existe com 5 níveis).
6. `systemctl daemon-reload && systemctl restart netvision-api` — **somente** a API.
7. Smoke (abaixo). Falhando qualquer item, rollback imediato.

## Smoke pós-publicação

`smoke.sh` executa: `/health`, login, `/api/hosts` (status + sha256 do corpo + tempo),
`/api/hosts/:id`, `/api/bgp/peers`, `/api/alarms` e a consulta PPPoE pelo gateway MCP
(`tools/call get_pppoe_online`).

Critérios objetivos (qualquer falha ⇒ rollback):

| Critério | Limite |
|---|---|
| `/health` | HTTP 200 em < 2 s |
| login | HTTP 200 em < 5 s |
| `/api/hosts` | HTTP 200, **sha256 do corpo igual ao da release anterior**, < 3 s |
| `/api/hosts/:id` | HTTP 200 e mesmo sha256 do corpo |
| `/api/bgp/peers` | HTTP 200 |
| `/api/alarms` | HTTP 200 |
| `get_pppoe_online` pelo gateway | `available=true` e total igual ao do banco |

O critério do **sha256 do corpo** é o mais forte: prova que a resposta é bit a bit a mesma
da release anterior. Antes da janela, capturar o sha256 de `/api/hosts` e de
`/api/hosts/:id` na release ativa.

## Rollback

1. Restaurar o drop-in anterior (renomear o novo para `.disabled`) e `daemon-reload`.
2. `systemctl restart netvision-api`.
3. A release anterior (`vnt-busca-global-7feef326f564`) nunca é modificada — volta a valer
   com o drop-in anterior.
4. Nenhuma migration a desfazer; nenhum dado alterado.

Tempo esperado de rollback: < 60 s.

## MCP PPPoE

`get_pppoe_online` consome `GET /api/hosts`. Como o corpo é **byte a byte idêntico**
(sha256 medido), a ferramenta publicada continua compatível sem qualquer mudança. O
endpoint dedicado `/api/pppoe/summary` fica para uma fase posterior.
