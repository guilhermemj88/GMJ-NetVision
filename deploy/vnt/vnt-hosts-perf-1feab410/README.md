# RUNBOOK — VNT / vnt-hosts-perf-1feab410 (revisão 2)

Correção de performance de `GET /api/hosts` (`PrismaHostRepository.listHosts/getHost`).
Pacote **específico da VNT**; não substitui a API por outra operadora nem por versão anterior.

**Escopo estrito.** Entram: um arquivo de código + o bundle recompilado.
**Não entram:** cliente Prisma único (preparado em `../vnt-prisma-single-client-PREP/`),
endpoint PPPoE dedicado e ajustes de frescor. Nenhuma migration. Nenhuma alteração em
MCP, gateway, `.env`, credenciais ou equipamento.

---

## 1. Base e artefato

| Item | Valor |
|---|---|
| Release ativa | `/opt/GMJ-NetVision-releases/vnt-busca-global-7feef326f564` |
| Bundle ativo | 1 738 752 B — sha256 `7feef326f564a10d6568819ad3fa27454012c54d77a2b5f32d518243149dc264` |
| Sourcemap ativo | sha256 `318bd1f18ebbe8869bae52a853f7db8adbcc06b975a5653fa49a31ca46c6d270` |
| Origem do código | `sourcesContent` do sourcemap (177 módulos) = código exato compilado |
| Arquivo alterado (antes → depois) | `d1ff1acb…` (57 656 B) → `355f77ca…` (59 027 B) |
| Artefato | `server.cjs` 1 739 846 B — sha256 `1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0` |
| Reconstrução de controle (sem a correção) | 1 738 563 B — 189 B de diferença do bundle de produção |

A árvore `/opt/GMJ-NetVision` (commit `619bc01`, **14 arquivos modificados não compilados**)
não foi usada: o `prisma-host-repository.ts` do disco difere do bundle ativo em 150 linhas.

---

## 2. Correção 1 — sem sha256 de corpo em produção

`/api/hosts` carrega dados SNMP dinâmicos: o corpo muda a cada ciclo de coleta. Exigir
sha256 idêntico **em produção** produziria falso NO-GO (ou, pior, rollback de uma release
boa).

| Onde | Como se valida |
|---|---|
| Testes com **dados congelados** (F29/F30, laboratório) | **byte a byte**: sha256 `de47d878…` em `/api/hosts` e `ceba18cd…` em `/api/hosts/:id`, idênticos entre produção e candidato |
| **Produção** (este runbook) | comparação **estrutural, semântica e de invariantes** contra um baseline capturado antes da janela |

Checagens em produção (`smoke.sh` + `compare.js`):

| Tipo | Verificação |
|---|---|
| Estrutural | resposta é array; **conjunto de `hostId` idêntico** ao baseline; mesma **contagem de interfaces por equipamento**; ordenação por `hostname`; toda interface tem `id` |
| Semântica | `hostname` por id inalterado; `pppSupported` inalterado; `pppSource` inalterado onde existia; `detectedHostname` preservado onde existia |
| Invariante | `pppOnline` numérico e ≥ 0 em todos; nenhum host novo/ausente |

O baseline é gerado por `preflight.sh` (somente leitura) antes de qualquer alteração.

---

## 3. Correção 2 — inode e imutabilidade da release anterior

O runbook cria a release nova com `cp -al` (hardlink). Isso significa que, até a
substituição, **os dois caminhos apontam para o mesmo inode**. Medido em laboratório
(GNU coreutils 9.1, Linux):

| Operação sobre o arquivo hardlinkado | Inode do original | Conteúdo do original |
|---|---|---|
| `cp -al` | compartilhado (`links=2`) | intacto |
| **`cp novo destino`** | **mesmo inode** | **CORROMPIDO** (passa a ser o bundle novo) |
| `cp --remove-destination novo destino` | novo inode | intacto |
| **`install -m 644 novo destino`** | **novo inode** | **intacto** (`links=1`) |

Por isso `publish.sh` usa **`install`** e **verifica**, logo após a substituição:

```
OK   novo bundle tem inode proprio (<ino_novo>)
OK   release ativa intacta apos substituicao      (sha256 == 7feef326…)
OK   release ativa com links=1
OK   node --check no novo bundle
```

Se qualquer uma falhar, o script **aborta antes de reiniciar** qualquer serviço. O rollback
é imutável por construção: a release anterior nunca é escrita — só perde o link extra.

---

## 4. Correção 3 — critérios de desempenho

Aquecimento de 2 chamadas + **12 amostras** reais. Publica-se **p50 e p95** apenas.
**p99 não é calculado com n < 20** — o script imprime `p99 omitido (n=12 < 20)` em vez de
inventar um número. Para p99 é preciso rodar com `SAMPLES=30` numa janela mais longa.

| Critério | Limite | Base |
|---|---|---|
| `/health` | 200 em < 2 s | medido 1,2 ms no laboratório |
| login | 200 em < 5 s | medido 0,24–0,51 s na VNT |
| `/api/hosts` **p50** | ≤ 3 000 ms | candidato mediu 874 ms (lab) |
| `/api/hosts` **p95** | ≤ 6 000 ms | candidato mediu 1 366 ms (lab) |
| qualquer amostra | status 200 | — |

Os limites têm folga de ~3,4× sobre o medido para absorver a carga real da VNT (a produção
atual mede 13,6 s de p50; o limite de 3 s já é **4,5× menor** que o status quo).

---

## 5. Gates de pré-publicação (`preflight.sh`, somente leitura)

| # | Gate | Falha ⇒ |
|---|---|---|
| 1 | sha256 do bundle ativo == `7feef326…`; `links=1` | NO-GO |
| 2 | sha256 do candidato == `1feab410…` | NO-GO |
| 3 | rotas `/api` no candidato == **142** | NO-GO |
| 4 | pacote sem `migrations/`; nenhuma migration pendente no banco | NO-GO |
| 5 | `netvision-mcp`, `netvision-mcp-readonly`, `postgresql` `active`; gateway presente (sha registrado) | NO-GO |
| 6 | login 200 e `/api/hosts` 200 → **baseline gravado** | NO-GO |
| 7 | ≥ 1 GB livre em `/opt` | NO-GO |

Saída: `RESULTADO: GO` ou `RESULTADO: NO-GO`.

---

## 6. Publicação (`publish.sh --confirm`)

1. Revalida gates 1–3 e que o diretório de destino não existe.
2. Backup em `/opt/GMJ-NetVision-backups/vnt-hosts-perf-<UTC>/`: drop-ins, `systemctl cat`,
   sha256 do `.env` e do `gateway.json`, `stat` do bundle ativo.
3. `cp -al` da release ativa → `vnt-hosts-perf-1feab410`.
4. `install` do `server.cjs` + as quatro verificações da seção 3.
5. Drop-in `zzz…-hosts-perf.conf` com `WorkingDirectory`/`ExecStart` da nova release.
6. `daemon-reload` + `restart netvision-api` (**somente a API**).
7. Espera `/health` 200 (até 60 s).
8. `smoke.sh` completo.

`publish.sh --dry-run` valida tudo e imprime o plano **sem alterar nada**.

---

## 7. Rollback

Automático (trap no `publish.sh`) em qualquer falha de pré-condição, inode, health,
autenticação, paridade estrutural ou desempenho. Manual:

```
rm /etc/systemd/system/netvision-api.service.d/zzz…-hosts-perf.conf
systemctl daemon-reload && systemctl restart netvision-api
```

A release anterior (`vnt-busca-global-7feef326f564`) volta a valer intacta. Sem migration a
desfazer, sem dado alterado. Tempo medido de restart: < 60 s.

---

## 8. O que NÃO muda

| Componente | Verificação |
|---|---|
| MCP `get_pppoe_online` | consome `/api/hosts`; contrato (ids, contagens, `pppSource`, `detectedHostname`) validado no smoke |
| Gateway MCP | não é reiniciado; sha do `gateway.json` registrado no backup |
| Migrations | nenhuma no pacote; `prisma migrate status` checado |
| `.env` / credenciais | não tocados (apenas sha registrado) |
| Outras operadoras | nenhum comando; pacote é VNT-only |
