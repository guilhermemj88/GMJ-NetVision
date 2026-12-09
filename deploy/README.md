# Publicação — alarmes no MCP IMPLANTAR

Pacote de publicação da entrega `feature/mcp-alarm-center-evolution` (commit `7005105`).

**Estado: preparado, NÃO publicado.** Nada aqui roda sozinho: todo script opera em
plano por padrão e só age com `--execute`.

---

## Veredito

| Camada | GO/NO-GO | Motivo |
|---|---|---|
| **Gateway** | **GO** | Só configuração; recarrega por `mtime`, sem restart |
| **MCP** | **GO** | Um arquivo JS; sem build |
| **API** | **GO** | Release reconstruído bit-exact e pacote novo gerado — ver abaixo |

A API é pré-requisito do MCP: as três ferramentas evoluídas enviam filtros que só existem
depois do patch. Publicar o MCP antes faria a API **ignorar os filtros em silêncio** — o agente
pediria `deviceId=dev-1` e receberia tudo. Por isso as ondas são: API → MCP → gateway.

### Evidência (rodada em 09/12 contra a API em produção, sem publicar)

```
PASS  GET /api/alarms                              [200, 30 ativos]
PASS  filtro deviceId ACEITO                       [200]
FALHA filtro deviceId APLICADO                     <- retorna alarmes de outros equipamentos
FALHA filtro severity APLICADO                     [30 itens, nao so CRITICAL]
FALHA filtro type APLICADO
FALHA GET /api/alarms/:id -> 404 ALARM_NOT_FOUND   [404 generico de rota]
```

A rota antiga `/api/alarms` recebe qualquer query string e **descarta**: o schema dela só
declara `limit` e `resolved`, e sem `.strict()` os parâmetros desconhecidos passam calados.
É a razão de a ordem não ser negociável.

---

## O release foi reconstruído (bloqueador resolvido)

O fonte de `e0f19d19` não existe em nenhum repositório, e os releases trazem só o bundle. A
saída foi reconstruí-lo a partir do **sourcemap do próprio release** e provar equivalência:

| Etapa | Resultado |
|---|---|
| Fontes extraídos do `server.cjs.map` | **331 de 331** (305 `apps/api` + 26 `packages/shared`) |
| `packages/shared/src/index.ts` | ausente do sourcemap (o bundler elide reexports); ordem reconstruída pela sequência dos módulos no bundle |
| Configuração de build | `tsup.config.ts`, `tsconfig`s e `package.json` do release/repo; `node_modules` por symlink; Prisma client copiado do release |
| **Rebuild sem patch** | **`b6ae3d3aedf4628cc49cb3affc36ccf82edeebaea544992680e317bc13c80b90`** |
| **Hash do manifesto** | **`b6ae3d3a…c80b90` — idêntico, 3.013.925 bytes, 0 bytes de diferença** |
| Rebuild **com** o patch | `53a7e646bfb911d4…` — **+4.263 bytes** |
| Contratos preservados | `JUNIPER_DDOS_MITIGATION` (7×), `LONG_HISTORY_PERIODS` (2×), `SNMP_JUNIPER`, `JuniperDdosAlarmMetadata` |

O primeiro rebuild divergiu em 12.140 bytes porque a cópia do `generated/prisma` pegou 2 de 19
arquivos; corrigida a cópia, o bundle passou a bater **bit a bit**. A segunda divergência (tamanho
igual, hash diferente) era a **ordem dos reexports** do `shared`: recuperada da sequência de
módulos no bundle de produção.

Scripts em [`rebuild/`](rebuild/): `01-montar.sh`, `02-build.sh`, `03-pacote.sh`.

### Pacote gerado

```
/home/guilherme/alarm-mcp-release/
  netvision-single-pilot-api-alarm-mcp-53a7e646bfb9.tar.gz   96.401.205 bytes
  SHA256SUMS.txt        3474e41e079deade929f5850d4cff004ab3bed2fb118ce436fa5d3638630f6d6
  release.env.sh        SR_SHA=alarm-mcp-53a7e646bfb9, SR_PREV_SHA=e0f19d19…
  SOURCE_SHA
```

`30-api.sh check` → **GO no staging** (tarball, sha256, bundle presente, espaço).

---

## O bloqueador da API, em uma linha

```
$ tar tzf netvision-single-pilot-api-e0f19d19….tar.gz | grep -c 'apps/api/src/alarm-routes.ts'
0
$ git cat-file -t e0f19d19    # em todos os repos do servidor e no repo local
fatal: could not get object info
```

O staging usado em 03/12 (`/home/guilherme/netvision-release-jnpn-e0f19d1-stage`) contém o
tarball **já buildado**, o `artifact-manifest-jnpn-api.json` e o script
`93-juniper-notify-release.sh` — mas não os fontes.

**Entregável necessário:** um novo tarball buildado a partir de `e0f19d19` **com o patch
aplicado**, no formato `montar-staging.py` (tar.gz + `artifact-manifest-*.json` + `release.env.sh`).
Depois disso `30-api.sh` conclui a etapa.

---

## Ordem e comandos

Tudo como **root** na IMPLANTAR. Cada etapa termina em verificação; falhou, para.

### Etapa 0 — backup (obrigatório, ~20 s)

```bash
bash 00-backup.sh                    # plano + hashes atuais
bash 00-backup.sh --execute          # /root/alarm-mcp-<stamp>/
```

Guarda: os 6 arquivos afetados, o release MCP inteiro (`mcp-a8d9038/dist`), o
`gateway.json`, a unit `netvision-mcp` e **os 4 drop-ins** que redefinem seu `ExecStart`, o
drop-in vencedor da API, e `MANIFEST.sha256`.

### Etapa 1 — API

```bash
bash 30-api.sh check  --stage /home/guilherme/alarm-mcp-release            # GO no staging
bash 30-api.sh install  --stage /home/guilherme/alarm-mcp-release --execute
bash 30-api.sh activate --execute                                          # drop-in 60 z's + restart
bash 30-api.sh verify
```

`activate` faz *rollback automático* se `/health` não responder 200 em 90 s.

### Etapa 2 — MCP (~2 s de indisponibilidade)

```bash
bash 10-mcp.sh                       # plano: hashes e diff de contagem de ferramentas
bash 10-mcp.sh --execute             # copia, reinicia netvision-mcp, confere tools/list
```

Só reinicia `netvision-mcp`. **Nunca** o gateway.

### Etapa 3 — Gateway (0 s de impacto)

```bash
bash 20-gateway.sh                   # dry-run: 30 -> 33 ferramentas
bash 20-gateway.sh --execute         # grava e deixa o gateway recarregar sozinho
```

### Etapa 4 — aceite

```bash
bash 90-verify.sh
```

---

## Impacto e indisponibilidade

| Etapa | Indisponibilidade | Observação |
|---|---|---|
| Backup | **0** | Só leitura e cópia |
| API | ~5–15 s | Uma vez; `wait_http` cobre 90 s. SNMP pausa junto com o processo |
| MCP | ~2 s | Só as chamadas MCP; a Web e a coleta continuam |
| Gateway | **0** | Recarrega na próxima requisição |
| Rollback da API | ~5–15 s | Remover o drop-in é instantâneo; o restart é o custo |

Total esperado: **< 30 s** de indisponibilidade das ferramentas MCP e uma janela de ~10 s da API.

---

## Rollback independente

| Camada | Comando | Efeito |
|---|---|---|
| API | `bash 30-api.sh rollback --execute` | Remove o drop-in → volta a `e0f19d19` |
| MCP | `bash 10-mcp.sh --rollback` | Restaura o `.js` (`32b038fc…`) e reinicia |
| Gateway | `bash 20-gateway.sh --rollback` | Restaura o `gateway.json` do backup |
| Tudo | `bash 99-rollback.sh /root/alarm-mcp-<stamp>` | As três camadas, na ordem inversa |

Cada camada volta sozinha: tirar o drop-in da API não afeta o MCP, e restaurar o JS do MCP não
afeta o gateway. **Nenhuma escrita de dados** em nenhuma etapa — `Alarm`, `AlarmRule`,
`AlarmSuppression` e `OperationalOccurrence` não são tocados.

---

## Fail-closed

`validate-patch.py` e os scripts abortam em:

- hash de origem diferente do esperado;
- `git apply --check` falhando;
- patch com CRLF (o working tree no Windows é CRLF; a cópia para o servidor é normalizada);
- contrato DDoS ausente após aplicar (`JUNIPER_DDOS_MITIGATION`, `SNMP_JUNIPER`,
  `JuniperDdosAlarmMetadata`, `LONG_HISTORY_PERIODS`, `30d/90d/180d/365d`);
- arquivo fora do escopo de alarmes;
- ferramenta de alarme presente em `BLOCKED`;
- `tools/list` com contagem inesperada;
- `/health` sem 200 após o restart.

---

## Escopo — o que NÃO é tocado

SPEEDYWAY, VNT e HERMES não aparecem em nenhum comando deste pacote. Na IMPLANTAR, também
intocados: Web, banco e migrations, `/etc/netvision` (exceto `mcp-gateway/gateway.json` na
etapa 3), perfis de mitigação, BGP, FlowSpec, firewall, watchdog, credenciais, MCP dedicado
VSI (`:3343`) e o upstream `:3335`.
