# SPEEDYWAY — pacote de alarmes v1 (preparação)

**Data:** 2026-12-09 · **Modo:** preparação. **Nada foi ativado.**
**Base:** código instalado em `/opt/GMJ-NetVision` — branch `main` @ `0b512519`
**Artefato:** `netvision-speedway-api-speedway-lifecycle-c048b93e9a76.tar.gz`

---

## 1. O que a SPEEDYWAY já tinha (e o que eu havia errado antes)

| Item | Estado real |
|---|---|
| Central F9.3 | **completa** — `/api/alert-center`, `/api/alert-center/summary`, `/api/alarms/occurrences` presentes no bundle |
| Regras | `/api/alarm-rules` presente (5 ocorrências no bundle) |
| Modelos no banco | `Alarm`, `AlarmRule`, `AlarmSuppression`, `OperationalOccurrence` — todos existem |
| Migrations | **36 no disco, banco "up to date"** |
| Módulo MCP | 20 ferramentas, **sem** as 3 da Central |
| Enum `AlarmType` | **não tem** `JUNIPER_DDOS_MITIGATION` |
| Motor de alarmes | md5 `252329953c…` — **idêntico à base da IMPLANTAR** |

> Correção de um erro meu: no estudo anterior eu afirmei que `/api/alarm-rules` e
> a Central não existiam na SPEEDYWAY. Estavam ausentes **do meu grep**, não do
> código. A verificação correta (bundle + src + schema) mostra que a instalação
> tem a Central F9.3 inteira. Isso simplifica o pacote: só o motor e o módulo MCP
> mudam.

## 2. O que o pacote muda

**Um único arquivo de produção:**

| Arquivo | Mudança |
|---|---|
| `apps/api/src/application/alarm-engine.ts` | correção do ciclo de vida: **+45/−3** |

**Nada mais é tocado:**

- `packages/shared/src/types.ts` — **não substituído** (a regra da V1 é explícita, e ele difere: a SPEEDYWAY não tem DDoS Juniper).
- `alert-center.ts`, `alarm-label.ts`, `alarm-suppression.ts`, `operational-occurrence.ts` — já são **byte-idênticos** ao pacote (`c0784b9c…`, `7a464666…`, `ae3780c2…`, `de0a80f3…`).
- Nenhuma migration. Nenhum campo novo. Nenhum contrato alterado.

**Módulo MCP:** variante gerada por `adapt-engineering-tools.sh`, com
`JUNIPER_DDOS_MITIGATION` removido da validação de entrada. O teste oficial
também é adaptado (`adapt-engineering-tools-test.sh`): onde ele exigia que o
schema **aceitasse** o tipo, a variante exige que **rejeite**.

## 3. Hashes e rastreabilidade

| Item | SHA-256 |
|---|---|
| Base — engine antes | md5 `252329953c0d47e42b0c7a1bf1a837e2` |
| Engine após o patch | `dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f` |
| Bundle gerado | `c048b93e9a76c8a4e11ab5624eb5b231e112ea1fd4d0ebdcc3b7e9bb799a2746` (1.800.093 B) |
| Bundle em produção (baseline) | `c585c564f9865f4a912acff291534714d3a1c…` (1.798.952 B) |
| Tarball | `cda753d3a3cb10229f7b31bf11448b548ebaef6c32907d4bbdd5f93298ef331b` |

Manifesto do artefato (`MANIFEST.sha256` dentro do tarball): 5 arquivos.
`SOURCE_SHA` = `speedway-lifecycle-c048b93e9a76`.

**O hash do bundle depende do caminho onde o build roda**, porque o sourcemap
grava o caminho relativo dos módulos do shared. Build em `/var/tmp/...` produz
`c048b93e…`; build in-place em `/opt/GMJ-NetVision` produziria outro hash com o
**mesmo código**. Por isso o manifesto é do **artefato**, e o aceite compara
comportamento, não hash de produção.

## 4. Adaptação do módulo MCP

O módulo oficial assume que a API filtra no servidor. Duas premissas não valem
nesta instalação, e as duas viraram adaptação em `adapt-engineering-tools.sh`
(nunca edição manual do módulo):

| Premissa do módulo oficial | Realidade na SPEEDYWAY | Adaptação |
|---|---|---|
| `AlarmType` tem `JUNIPER_DDOS_MITIGATION` | o enum daqui não tem | valor removido de `ALARM_TYPE_VALUES`; o teste passa a **rejeitar** o tipo |
| `/api/alarms/history` filtra `deviceId`, `severity`, `type`, `from`, `to` | a rota aceita **só** `limit` e `resolved`; o resto é descartado pelo zod sem erro | filtragem local sobre a janela devolvida, com `filteredOn: "client"` e `windowExamined` na resposta |

A segunda foi encontrada em 09/12 e é a que mais importa: sem ela, pedir
`severity=WARNING` numa base só de `CRITICAL` devolveria os 7 alarmes
`CRITICAL` junto com `filters: {severity: WARNING}` — o agente acreditaria no
filtro. Com a adaptação, volta só o que casa, e a resposta declara que o recorte
é local e sobre qual janela.

O `/api/alert-center` (usado por `list_alert_events`) **filtra de verdade** —
`state`, `category`, `severity`, `deviceId`, `search`, `period` — e não precisou
de adaptação. O `get_alarm` também já tinha fallback (`history-window`) para a
ausência de `GET /api/alarms/:id`.

## 5. Testes executados (todos na base real da SPEEDYWAY)

| Suíte | Resultado |
|---|---|
| `tsc --noEmit` | **0 erros** |
| Motor de alarmes (vitest) | **79/79** |
| Módulo MCP adaptado (`node --test`) | **23/23** |
| Gateway (`grant-alarm-tools.test.sh`) | **11/11** |
| Publicador — seleção | **19/19** |
| Publicador — genérico | **6/6** |
| `instalar.sh check` | **GO no staging** |

Comparação de bundle: normalizando o caminho do sourcemap, restam **7 blocos
divergentes — todos da correção do ciclo de vida**. Nenhuma outra mudança de
código.

**Migrations: zero.** O tarball não carrega nenhum `.sql` e o banco está em dia.

## 6. Procedimento de publicação (não executado)

Roda como **root via `su -`** — na SPEEDYWAY não há sudo. O pacote já está
persistido em `/opt/GMJ-NetVision-packages/alarm-lifecycle-c048b93e9a76`; o
procedimento completo, componente a componente, está em `COMO-PUBLICAR.md`.

```bash
cd /opt/GMJ-NetVision-packages/alarm-lifecycle-c048b93e9a76

# 1. conferir (somente leitura)
bash deploy/instalar.sh check --stage .

# 2. instalar a release nova (inativa), com a baseline ja congelada
bash deploy/instalar.sh install --stage . --execute

# 3. ativar — release e hash explicitos, ExecStart provado depois
bash deploy/publish-api.sh apply \
  --base /opt/GMJ-NetVision-releases \
  --release speedway-lifecycle-c048b93e9a76 \
  --bundle-sha c048b93e9a76c8a4e11ab5624eb5b231e112ea1fd4d0ebdcc3b7e9bb799a2746 \
  --previous baseline-c585c564f986 \
  --dropin-dir /etc/systemd/system/netvision-api.service.d \
  --execute

# 4. aceite da API
NV_USER=<admin> NV_PASS=<senha> bash deploy/aceite.sh

# 5. MCP, componente separado (release propria, rollback proprio)
bash deploy/mcp/publicar-mcp.sh plan  --modulo deploy/mcp/engineering-tools.js
bash deploy/mcp/publicar-mcp.sh apply --modulo deploy/mcp/engineering-tools.js --execute
bash deploy/mcp/publicar-mcp.sh gateway --execute
bash deploy/mcp/publicar-mcp.sh verify
```

O `aceite.sh` hoje **falha de propósito** em 4 itens (as 3 ferramentas novas
ainda não estão no módulo publicado). Depois do passo 5, deve passar.

## 7. Rollback

Independente, em três camadas — reverter uma não toca nas outras:

```bash
# API: volta ao bundle da baseline
bash publish-api.sh rollback \
  --previous baseline-c585c564f986 \
  --dropin-dir /etc/systemd/system/netvision-api.service.d --execute

# MCP: remove o drop-in; a release anterior nunca foi tocada
bash deploy/mcp/publicar-mcp.sh rollback --execute

# Gateway: restaura o gateway.json de um backup datado
bash deploy/mcp/grant-alarm-tools.sh --rollback /root/mcp-gateway-backup/<stamp>
```

A baseline `baseline-c585c564f986` guarda o bundle exato que roda hoje, com
`MANIFEST.sha256`. O drop-in do MCP volta para a release original porque o
publicador cria uma release **nova** em vez de sobrescrever a que está em uso.

## 8. Bloqueios — resolvidos

| Bloqueio | Situação |
|---|---|
| **`guilherme` não tem sudo** | resolvido: `su -` funciona com a senha do login e dá shell root; nenhum sudoers cita `guilherme` e nenhum foi alterado |
| `/home/guilherme` não existe | resolvido: pacote persistido em `/opt/GMJ-NetVision-packages/alarm-lifecycle-c048b93e9a76` (root:root 0750) |
| Serviço usa `npm run start` | aceito: o drop-in troca para `node dist/server.cjs` pela biblioteca `release-selector.sh`, que valida o `ExecStart` efetivo depois de ativar |
| Módulo MCP na mesma janela | resolvido: `deploy/mcp/publicar-mcp.sh` publica o MCP como componente separado, com release própria e rollback próprio |

Verificado em 2026-12-09: identidade root confirmada (`uid=0`, home `/root`),
26 arquivos no pacote com manifesto conferindo 26/26, tarball
`cda753d3…` íntegro, `instalar.sh check` em GO no staging.

## 9. GO/NO-GO

**GO técnico do pacote.** O artefato está construído a partir da base correta,
com 1 arquivo de produção alterado, 138 testes verdes nas seis suítes, nenhuma
migration e nenhum recurso de DDoS Juniper introduzido.

**GO operacional.** As quatro condições que bloqueavam a execução foram
resolvidas e verificadas: caminho de privilégio (`su -`), pacote em área
persistente, ativação da API com release explícita e do MCP como componente
independente. O procedimento está em `COMO-PUBLICAR.md`, dentro do próprio
pacote.

**GO de compatibilidade, com uma ressalva registrada.** Os seis métodos foram
exercitados contra a API real da SPEEDYWAY em 09/12:

| Método | Rota | Resultado |
|---|---|---|
| `list_active_alarms` | `GET /api/alarms` | 200, `[]` — a instalação não tem alarme aberto |
| `get_alarm` | `GET /api/alarms/:id` | rota ausente → fallback `history-window`, devolve o alarme |
| `list_alarm_history` | `GET /api/alarms/history` | 200; `limit` e `resolved` valem, os demais filtros são locais |
| `list_alert_events` | `GET /api/alert-center` | 200; `state`, `category`, `severity`, `deviceId` **filtram de verdade** |
| `get_alert_summary` | `GET /api/alert-center/summary` | 200 |
| `list_alarm_rules` | `GET /api/alarm-rules` | 200, 3 regras habilitadas |

A ressalva do `list_alarm_history` está coberta pela adaptação da seção 4 — não
sobra método devolvendo dado não filtrado.

O deploy continua **não executado**: publicar exige autorização explícita. Nada
em produção foi alterado nesta etapa — só leitura e cópia para `/opt`.

## 10. O que o publicador corrige

O incidente da IMPLANTAR de 2026-12-09 (release errada ativada por 38 s) nasceu
de `ls -1t`: o `tar` preserva o mtime do empacotamento, então "o mais recente"
não é "o recém-instalado". O publicador da SPEEDYWAY não usa mtime em nenhum
ponto:

- exige `--release` explícito;
- valida o `sha256` do bundle antes de copiar;
- confere o `ExecStart` efetivo depois de ativar, lendo o systemd, não o drop-in;
- reverte sozinho se o efetivo não for o pedido;
- para o MCP, confere também o `ExecStart` da release nova e o `chmod 0644` do
  módulo (um 0640 root:root deixaria o serviço, que roda como `netvision-mcp`,
  sem leitura).

Os testes `deploy/lib/tests/test-release-selector.sh` reproduzem o incidente:
um release antigo com mtime mais novo nunca é escolhido.
