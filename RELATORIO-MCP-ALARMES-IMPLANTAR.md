# GMJ-NetVision — Alarmes no MCP de engenharia (IMPLANTAR)

Branch: `feature/mcp-alarm-center-evolution`
Base: `prodsrv/auto-all-fc790ad` = commit `fc790ad` (espelho da produção da IMPLANTAR)
Data: 2026-12-09
Estado: **implementado e testado; nada publicado em produção**

---

## 0. Onde o código roda de verdade

Antes de qualquer conclusão foi preciso descobrir qual código a API da IMPLANTAR executa. A unit
`netvision-api.service` tem vários drop-ins `zzzz…-*.conf` e o último reescreve o `ExecStart`:

```
/usr/bin/node /opt/netvision-auto-activate/releases/e0f19d19b084c8d80715d1db3544ae0b77f173a0/apps/api/dist/server.cjs
```

| Item | Valor |
|---|---|
| Release em execução | `e0f19d19b084c8d80715d1db3544ae0b77f173a0` |
| Repositório de referência | `/opt/GMJ-NetVision-production-alarm-chart` em `fc790ad` |
| `e0f19d19` existe no repositório? | **Não** — release não foi espelhado no git |
| Camada de alarme bate com `fc790ad`? | **Sim** — `alarm-routes.ts`, `alarm-engine.ts`, `prisma-alarm-repository.ts`, `alert-center*` e `operational-occurrence*` são **idênticos byte a byte**; o bundle em execução contém `ALERT_CENTER_MAX_LIMIT = 100`, `QUIET_24H` e `ACTIVE_UNACKNOWLEDGED` |

> **Achado de auditoria:** existe código em produção (`e0f19d19`) que não está em
> nenhum branch do repositório. Não afeta esta entrega (a camada de alarme confere), mas é um risco de rastreabilidade
> que deve ser corrigido à parte.

### 0.1 Auditoria pré-publicação (2026-12-09)

O release `e0f19d19` publica um **sourcemap com os 331 fontes originais**, o que permitiu
comparação **byte a byte** — não por comportamento. Resultado contra `fc790ad`:

| Situação | Quantidade |
|---|---|
| Fontes idênticos | 112 |
| Divergentes | 74 |
| Só em produção (não existem em `fc790ad`) | 145 |
| **Total de fontes no release** | **331** |

Ou seja: `fc790ad` cobre apenas **um terço** do que roda hoje. Confirmar por tamanho de arquivo
teria sido insuficiente — a checagem foi byte a byte pelo conteúdo do sourcemap.

Dos arquivos que esta entrega altera:

| Arquivo | `fc790ad` × `e0f19d19` |
|---|---|
| `apps/api/src/alarm-routes.ts` | **idêntico** |
| `apps/api/src/infrastructure/alarms/alarm-repository.ts` | **idêntico** |
| `apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts` | **idêntico** |
| `apps/api/src/infrastructure/alarms/demo-alarm-repository.ts` | **idêntico** |
| `packages/shared/src/types.ts` | **DIVERGE** |

**Risco materializado e corrigido.** O `types.ts` de produção traz um `AlarmType` novo —
`JUNIPER_DDOS_MITIGATION` (cliente em desvio no MX204) — mais `PppSource: SNMP_JUNIPER`,
`HistoryPeriod` até `365d` e `JuniperDdosAlarmMetadata`. A primeira versão deste trabalho alterou
o arquivo sobre a base antiga: **publicá-la teria regredido o monitor de DDoS Juniper**.

Correção aplicada (commit `905fb08`):

- `types.ts` passa a ser **o de produção + 19 linhas** (as constantes `ALARM_TYPES` e
  `ALARM_SEVERITIES`), com diff medido em **+19/−0** contra produção;
- o MCP usa um único `ALARM_TYPE_VALUES` com os 6 tipos, consumido por `list_active_alarms`,
  `list_alarm_history` e `list_alert_events` (que ainda aceita `CRC_FCS`/`DISCARDS`, de ocorrência);
- teste passou a cobrir `JUNIPER_DDOS_MITIGATION` nos dois filtros.

**Nenhuma migration é necessária.** O banco de produção já tem o valor no enum
(`20261201120000_juniper_ddos_mitigation_monitor` aplicada, zero pendentes ou com falha). O schema
Prisma deste *checkout* não inclui essa migration — por isso o typecheck local acusa diferença.
Comprovado atualizando o enum temporariamente: os erros nos arquivos de alarme **desaparecem**,
restando apenas 4 em arquivos alheios (`HistoryPeriod`), que em produção já estão atualizados.

### 0.2 Artefato de publicação

[PATCH-ALARMES-IMPLANTAR.diff](tools/mcp-netvision/PATCH-ALARMES-IMPLANTAR.diff) — 6 arquivos,
**+443/−47**, gerado contra a base real de produção:

| Arquivo | + | − |
|---|---|---|
| `apps/api/src/alarm-routes.ts` | 98 | 16 |
| `apps/api/src/infrastructure/alarms/alarm-repository.ts` | 33 | 3 |
| `apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts` | 29 | 3 |
| `apps/api/src/infrastructure/alarms/demo-alarm-repository.ts` | 22 | 5 |
| `packages/shared/src/types.ts` | 19 | **0** |
| `tools/mcp-netvision/engineering/engineering-tools.js` | 241 | 19 |

Validado: `git apply --check` OK e, após aplicar, os seis arquivos ficam **byte a byte idênticos**
aos da branch (comparação normalizando CRLF).

---

## 1. Inventário dos tipos de alarme

O contrato tem **cinco** tipos (`ALARM_TYPES` em `packages/shared/src/types.ts`) e **quatro**
severidades. Não existe tipo para BGP, MPLS ou óptica TX.

| Tipo | Origem da detecção | Precisa de `AlarmRule`? | Como nasce |
|---|---|---|---|
| `INTERFACE_DOWN` | Estado operacional da interface | **Não** | `openInterfaceDownAlarms`, exige que a interface esteja em um `Link` de mapa |
| `INTERFACE_ERRORS` | `ifInErrors`/`ifOutErrors` | **Sim** | `AlarmEngine.evaluateWindow` (janela de 30 min) |
| `INTERFACE_CRC` | `dot3StatsFCSErrors` | **Sim** | idem |
| `INTERFACE_DISCARDS` | `ifInDiscards`/`ifOutDiscards` | **Sim** | idem |
| `OPTICAL_RX_DEGRADATION` | `rxPowerDbm` × limiar | **Sim** | `processOpticalReadings` |

Dois caminhos **independentes**: `INTERFACE_DOWN` vem do repositório de alarmes; todos os outros
saem do motor métrico e **sem regra habilitada não existem**.

### Dados reais da IMPLANTAR (2026-12-09, leitura)

| Tipo | Abertos | Encerrados |
|---|---|---|
| `INTERFACE_DOWN` | 5 | 131 |
| `INTERFACE_DISCARDS` | 1 | 18 |
| `OPTICAL_RX_DEGRADATION` | 24 | 54 |
| `INTERFACE_CRC` | **0** | **0** |
| `INTERFACE_ERRORS` | **0** | **0** |

- Total: 233 alarmes (30 abertos, 203 encerrados), 9 equipamentos e 12 interfaces nos abertos.
- Severidades: `CRITICAL` 195, `WARNING` 32, `MAJOR` 6.
- Faixa de `startedAt`: 2026-09-25 → 2026-12-09. **Zero** incoerências (`endedAt < startedAt`).
- Supressões: 3, todas vigentes.

### Regras configuradas

| `managedKey` | Tipo | Severidade | Habilitada | `mapLinkedOnly` |
|---|---|---|---|---|
| (manual) | `INTERFACE_CRC` | WARNING | sim | sim |
| (manual) | `INTERFACE_DISCARDS` | WARNING | sim | sim |
| (manual) | `OPTICAL_RX_DEGRADATION` | WARNING | sim | sim |

**Não existe regra para `INTERFACE_ERRORS`** — esse tipo não pode ocorrer hoje, independentemente do
estado da rede. E `INTERFACE_CRC` tem regra habilitada mas zero alarmes: o recorte exige interface
em mapa (`mapLinkedOnly`) e nenhuma interface com FCS acima do limiar está nesse recorte.

### Ocorrências operacionais (read model separado)

| Tipo | Vigentes | Encerradas |
|---|---|---|
| `CRC_FCS` | 0 | 101 |
| `DISCARDS` | 73 | 1475 |

Ocorrência **não é alarme**: é episódio derivado das amostras de contador, sem regra e sem
severidade. Nunca recebe severidade inventada.

---

## 2. Superfície real da API de alarmes

Rotas presentes no bundle em execução:

| Rota | Autenticação | Filtros | Paginação |
|---|---|---|---|
| `GET /api/alarms` | sessão | **nenhum** | **nenhuma** |
| `GET /api/alarms/history` | sessão | `limit`, `resolved` | só `limit` |
| `GET /api/alarms/occurrences` | sessão | `minutes`, `limit` | só `limit` |
| `GET /api/alarms/:id` | — | **não existia** | — |
| `GET /api/alert-center` | sessão | `state`, `category`, `type[]`, `severity[]`, `period`, `search`, `deviceId`, `interfaceId` | `limit` ≤100, `offset` |
| `GET /api/alert-center/summary` | sessão | — | — |
| `GET /api/operational-occurrences` | sessão | `active`, `unacknowledged`, `type`, `deviceId`, `interfaceId`, `from`, `to` | `limit` ≤200, `offset` |
| `GET /api/alarm-rules` | sessão | — | — |

**A descoberta que muda o desenho:** a *Central de Alertas* (F9.3) já implementa unificação
alarme + ocorrência, filtro por estado/categoria/severidade/período/busca e paginação com
`hasMore`. O que faltava era **expor** isso ao agente, não construir.

---

## 3. Lacunas das três ferramentas MCP originais

| Ferramenta | Problema real |
|---|---|
| `list_active_alarms` | Baixava `/api/alarms` inteiro e filtrava **em memória**; `compactAlarm` descartava `ruleId` e `metadata` — logo, direção (RX/TX), detalhe óptico (margem, limiar, `triggerReasons`) e `resolutionReason` **nunca chegavam ao agente**. Sem `offset`. |
| `get_alarm` | Varria ativos e depois **os 500 mais recentes** do histórico. Um alarme fora dessa janela era reportado como inexistente — sem distinguir "não existe" de "não olhei até lá". |
| `list_alarm_history` | Filtro aplicado **sobre os N já retornados**: `deviceId`/`severity` podiam devolver vazio mesmo existindo alarmes, porque o filtro rodava depois do corte. |
| (todas) | Nenhuma dizia se a ausência de alarmes era **rede saudável**, **filtro sem resultado** ou **coletor parado**. |
| (todas) | Nenhuma expunha **ocorrências**, **resumo operacional** ou **regras** — impossível saber que `INTERFACE_ERRORS` não tem regra. |
| (todas) | Sem filtro por **categoria** e sem **intervalo de tempo** no histórico. |

---

## 4. Melhorias implementadas

### 4.1 API (retrocompatível)

| Arquivo | Mudança |
|---|---|
| `packages/shared/src/types.ts` | `ALARM_TYPES` e `ALARM_SEVERITIES` canônicos (o enum deixa de ser repetido em cada filtro) |
| `apps/api/src/infrastructure/alarms/alarm-repository.ts` | `AlarmReadFilter` (`deviceId`, `interfaceId`, `severity[]`, `type[]`, `from`, `to`); `listActive(filter?)`; `AlarmHistoryOptions.offset` |
| `apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts` | `readWhere()` traduz o filtro para Prisma; `skip` para `offset` |
| `apps/api/src/infrastructure/alarms/demo-alarm-repository.ts` | Mesmo recorte aplicado em memória (modo DEMO) |
| `apps/api/src/alarm-routes.ts` | `GET /api/alarms/:id` (404 com `ALARM_NOT_FOUND`); filtros em `/api/alarms` e `/api/alarms/history`; `/api/alarms/occurrences` passa a ser registrada **sempre** (404 `OCCURRENCES_UNAVAILABLE` sem provider) |

Sem parâmetro, a resposta é **exatamente** a anterior. `from`/`to` incidem sobre `startedAt`
(primeira ocorrência) — documentado no contrato.

> **Bug encontrado pelo teste:** com a rota `:id` nova, `/api/alarms/occurrences` era capturada
> como id quando o provider não existia (500 por `findById` ausente). Corrigido registrando a rota
> estática sempre — e o teste passou a exigir `OCCURRENCES_UNAVAILABLE`, nunca `ALARM_NOT_FOUND`.

### 4.2 MCP

| Ferramenta | Mudança |
|---|---|
| `list_active_alarms` | Filtros no servidor, `offset`, `ruleId` + `metadata` preservados, envelope de diagnóstico |
| `get_alarm` | `GET /api/alarms/:id` primeiro; 404 explícito não dispara varredura; fallback declara `windowExamined` e avisa que pode haver mais atrás |
| `list_alarm_history` | Filtros no servidor + `offset`; `window.appliedOn = "startedAt"` |
| **`list_alert_events`** *(nova)* | `/api/alert-center`: alarmes **e** ocorrências numa página, com `state`, `category`, `types[]`, `severities[]`, `period`, `search`, `deviceId`, `interfaceId`, `limit` ≤100, `offset` |
| **`get_alert_summary`** *(nova)* | Contadores operacionais sem carregar itens |
| **`list_alarm_rules`** *(nova)* | Regras + `metricCoverage` por tipo: 0 regras habilitadas ⇒ nenhum alarme métrico possível |

### 4.3 Contrato de vazio

```jsonc
{
  "ok": true,
  "queriedAt": "…",
  "collection": { "demoMode": false, "snmpPolling": true },   // null = desconhecido
  "freshness": { "newestEventAt": "…", "ageMinutes": 12, "verdict": "RECENT" }, // RECENT | STALE | UNKNOWN
  "emptyReason": "NO_EVENTS" | "FILTERED_OUT" | "COLLECTION_UNAVAILABLE" | null
}
```

| Situação | Como aparece |
|---|---|
| Sem alarmes | `total: 0`, `emptyReason: "NO_EVENTS"` |
| Filtro sem resultado | `total: 0`, `emptyReason: "FILTERED_OUT"` |
| Coleta indisponível | `emptyReason: "COLLECTION_UNAVAILABLE"`, `collection.snmpPolling: false` |
| Sem dados recentes | `freshness.verdict: "STALE"` + `ageMinutes` |
| Falha de consulta | `ok: false`, `status`, `route`, `message` (via `apiError`) |

`/health` é a única fonte de saúde de coleta que a API expõe (`demoMode`, `snmpPolling`); é lida
com cache de 60 s, compartilhado no módulo como o cache de mapas.

---

## 5. Arquivos alterados

```
apps/api/src/alarm-routes.ts                                   +114
apps/api/src/alarm-read-routes.test.ts                         +225  (novo)
apps/api/src/alarm-occurrence-routes.test.ts                     ±4
apps/api/src/infrastructure/alarms/alarm-repository.ts          +36
apps/api/src/infrastructure/alarms/prisma-alarm-repository.ts   +32
apps/api/src/infrastructure/alarms/demo-alarm-repository.ts     +27
packages/shared/src/types.ts                                    +15
tools/mcp-netvision/engineering/engineering-tools.js          (evoluído)
tools/mcp-netvision/engineering/engineering-tools.test.js     +446  (novo)
tools/mcp-netvision/engineering/README.md                     documentação da evolução
tools/mcp-netvision/gateway/grant-alarm-tools.sh              +129  (novo, não executado em produção)
tools/mcp-netvision/gateway/README.md                          +88  (novo)
tools/mcp-netvision/package.json                                ±3  (scripts de teste)
```

---

## 6. Resultados dos testes

| Suíte | Comando | Resultado |
|---|---|---|
| Rotas de alarme da API | `npx vitest run` (12 arquivos) | **184/184** |
| Módulo MCP | `npm run test:engineering` | **22/22** |
| Servidor MCP (existente) | `tsx --test src/server.test.ts` | **12/12** |
| Typecheck da API | `npx tsc --noEmit` | 0 erros nos arquivos alterados; **25 pré-existentes** em `prisma-mitigation-repository.ts`, `prisma-media-repository.ts`, `prisma-host-repository.ts` (client Prisma desatualizado, fora deste escopo) |

Cobertura dos testes novos:

- **Contrato:** envelope completo, `ok`, `collection`, `freshness`, `emptyReason`.
- **Filtros:** `deviceId`, `interfaceId`, `severity` repetida, `type`, `from`/`to`, `offset`.
- **Severidades:** os 4 valores válidos; valor inventado = 400.
- **Estados:** `ACTIVE`, `UNACKNOWLEDGED`, `ACKNOWLEDGED`, `RESOLVED`, `SUPPRESSED`, `ALL`.
- **Paginação:** teto de 100 em `list_alert_events`, teto de 500 no histórico, `offset` negativo = 400.
- **`get_alarm`:** encontrado por id · inexistente (`ALARM_NOT_FOUND`, sem varredura) · rota ausente (fallback + `windowExamined`) · não encontrado após varredura.
- **Vazios:** `NO_EVENTS` ≠ `FILTERED_OUT` ≠ `COLLECTION_UNAVAILABLE`; `freshness` `RECENT`/`STALE`/`UNKNOWN`.
- **Regras:** `metricCoverage` conta só habilitadas.
- **Somente leitura:** as 23 ferramentas expõem `readOnlyHint: true` e `destructiveHint: false`.

---

## 7. Impacto na API e no gateway

**API:** apenas rotas `GET`. Nenhuma migration, nenhum coletor novo, nenhuma regra de monitoramento
alterada. Clientes atuais não percebem diferença sem os novos parâmetros.

**Gateway:** o MCP upstream expõe 60 ferramentas (inclui `repo_write_file`, `run_build`,
`prisma_migrate_deploy`, `discover_bgp`, SSH para equipamento). O gateway filtra por perfil e
`BLOCKED` é intocável por configuração. As três ferramentas novas precisam entrar no perfil
`diagnostico`.

Validação feita **contra uma cópia** da config (produção intocada):

```
DRY-RUN   perfil diagnostico: 30 hoje → a adicionar: list_alert_events, get_alert_summary, list_alarm_rules
APPLY     33 ferramentas no perfil
2ª exec.  "nada a fazer: perfil ja contem todas as ferramentas"      (idempotente)
produção  sha256 antes == depois (883745e4dd75d8fb…)                  (intocada)
```

O gateway recarrega por `mtime` — **sem reiniciar** e sem derrubar a conexão do HERMES.

**Auditoria de chamadas:** o gateway já grava uma linha JSON por requisição com cliente, método,
ferramenta, identificadores, decisão e duração (nunca o token). `offset`, `category` e `search` não
estão em `ID_ARGS`; incluí-los é mudança de código no `mcp_gateway.py`, documentada e opcional.

---

## 8. Plano de publicação — **GO condicional**

### Veredito

**GO**, com uma condição obrigatória: **aplicar o patch sobre a base `e0f19d19`**, nunca sobre
`fc790ad`. Aplicado sobre a base errada, o `types.ts` regride o monitor de DDoS Juniper
(ver §0.1). O patch já foi gerado contra a base correta e validado.

Sem a condição, é **NO-GO**.

### Pré-requisitos verificados (somente leitura)

| Item | Estado |
|---|---|
| Banco: enum `AlarmType` com `JUNIPER_DDOS_MITIGATION` | ✅ presente |
| Migrations pendentes ou com falha | ✅ nenhuma |
| Release em execução | `e0f19d19` (API) e `mcp-a8d9038` (MCP) |
| `ExecStart` efetivo do MCP | `mcp-a8d9038` — 4 drop-ins, o de 9 `z` vence |
| `netvision-mcp` `disabled` | ✅ intencional: o gateway (`enabled`) tem `Wants=netvision-mcp` |
| Artefato do MCP em produção | SHA-256 `32b038fc…ca195f` (inalterado) |
| Gateway | perfil `diagnostico` com 30 ferramentas, SHA-256 `883745e4…` |
| Disco / memória | 26 GB livres / 4 GB disponíveis |

### Procedimento mínimo

**Etapa 1 — API** (não reiniciar sem confirmar janela)

```bash
# 1.1 baseline e aplicação do patch no fonte de produção
cd /opt/GMJ-NetVision-production-alarm-chart
git status --porcelain                    # deve estar limpo
git apply --check /root/PATCH-ALARMES-IMPLANTAR.diff   # tem de passar
cp -a . /opt/GMJ-NetVision-backups/alarm-mcp-$(date +%Y%m%dT%H%M%S)
git apply /root/PATCH-ALARMES-IMPLANTAR.diff

# 1.2 build + verificação antes de tocar no serviço
npm ci && npm run build --workspace @gmj/api
node -e "require('/opt/.../dist/server.cjs')" || echo build invalido
```

**Etapa 2 — MCP** (a unit roda `mcp-a8d9038`)

```bash
R=/opt/netvision-mcp/releases/mcp-a8d9038/dist
cp -a $R/engineering-tools.js /root/engineering-tools.js.$(date +%s).bak
sha256sum $R/engineering-tools.js     # 32b038fc… antes
cp /caminho/engineering-tools.js $R/
sha256sum $R/engineering-tools.js     # hash novo
systemctl restart netvision-mcp       # NUNCA o gateway
```

**Etapa 3 — Gateway** (recarrega sozinho, sem restart)

```bash
bash grant-alarm-tools.sh            # dry-run: 30 -> 33
bash grant-alarm-tools.sh --apply    # backup em /root/mcp-gateway-backup/<stamp>
```

### Verificações de aceite

```bash
# API: 3 caminhos
curl -s /api/alarms/ID_INEXISTENTE            -> 404 {"code":"ALARM_NOT_FOUND"}
curl -s "/api/alarms?severity=CRITICAL&limit=1" -> 200, array
curl -s /api/alarms/history?offset=1&limit=1  -> 200

# MCP (pelo gateway, com o token do HERMES)
tools/list  -> 33 ferramentas, incluindo list_alert_events/get_alert_summary/list_alarm_rules
tools/call list_alert_events {"period":"24h","limit":5}   -> items + summary + hasMore
tools/call list_alarm_rules                               -> INTERFACE_ERRORS com enabledRules=0
tools/call get_alarm {"alarmId":"x"}                      -> ALARM_NOT_FOUND (e nao 500)
```

Contagens esperadas na IMPLANTAR (levantadas em 2026-12-09): **30 alarmes ativos**
(5 `INTERFACE_DOWN`, 1 `INTERFACE_DISCARDS`, 24 `OPTICAL_RX_DEGRADATION`) e **233 no histórico**.

### Rollback

| Camada | Ação |
|---|---|
| API | Reativar o release `e0f19d19` (o atual) — o diretório não é tocado pelo patch |
| MCP | Restaurar o `.bak` de `engineering-tools.js` (`32b038fc…`) e `systemctl restart netvision-mcp` |
| Gateway | `grant-alarm-tools.sh --rollback /root/mcp-gateway-backup/<stamp>` |
| Dados | **Nenhuma escrita.** Nada em `Alarm`, `AlarmRule`, `AlarmSuppression`, `OperationalOccurrence` |

### Riscos residuais

1. **`fc790ad` não é a base de produção.** Qualquer aplicação manual arquivo-a-arquivo a partir
   desta branch precisa usar o patch, não o `git checkout` de arquivos.
2. **`types.ts` é o de produção + 19 linhas.** Se o arquivo em produção mudar antes da aplicação,
   revalidar com `git apply --check` (falha alto, não em silêncio).
3. **`netvision-mcp` `disabled`.** A subida depende do gateway. Se alguém mascarar
   `netvision-mcp-readonly`, o MCP não volta após reboot.
4. **`offset`, `category` e `search` não entram no log do gateway** (`ID_ARGS`). É auditoria, não
   permissão — pode ser tratado depois, alterando o Python do gateway.
5. **Não publicar antes de homologar na IMPLANTAR.** SPEEDYWAY/VNT só depois, com autorização
   própria.

---

## 9. Rollback consolidado

| Camada | Procedimento |
|---|---|
| API | Reativar o release `e0f19d19b084c8d80715d1db3544ae0b77f173a0` (atual) |
| MCP | Restaurar `engineering-tools.js` com SHA-256 `32b038fc49f3053a9a4c170ef962cec4890108fec8cd083cc366b03343ca195f` e `systemctl restart netvision-mcp` |
| Gateway | `grant-alarm-tools.sh --rollback /root/mcp-gateway-backup/<stamp>` (recarrega sozinho) |
| Dados | **Nenhuma escrita de dados.** Nada em `Alarm`, `AlarmRule`, `AlarmSuppression` ou `OperationalOccurrence` foi criado, alterado ou removido |

---

## 10. Matriz da auditoria pré-publicação

| # | Item pedido | Resultado |
|---|---|---|
| 1 | Comparar arquivos alterados com `e0f19d19` | Feito byte a byte pelo sourcemap: 4 de 6 idênticos, `types.ts` divergia e foi rebasado |
| 2 | Diferença que sobrescreveria funcionalidade | **Encontrada e corrigida**: sem o rebase, `JUNIPER_DDOS_MITIGATION`, `PppSource: SNMP_JUNIPER`, `HistoryPeriod` 30-365d e `JuniperDdosAlarmMetadata` seriam perdidos |
| 3 | Compatibilidade dos endpoints e das 6 ferramentas | `git apply --check` OK; testes 184 (API) + 23 (MCP) + 12 (servidor); typecheck sem erro nos arquivos de alarme quando o esquema reflete produção |
| 4 | Ordem de `/api/alarms/occurrences` × `/api/alarms/:id` | `occurrences` (L159) e `history` (L174) registradas **antes** de `:id` (L201); teste dedicado prova que a rota estática vence e que `occurrences` sem provider devolve `OCCURRENCES_UNAVAILABLE`, nunca `ALARM_NOT_FOUND` |
| 5 | Gateway continua bloqueando administrativas | `BLOCKED` tem 29 ferramentas; nenhuma das 6 de alarme está lá; `validate()` **recusa a config inteira** e mantém a última válida se um perfil citar ferramenta bloqueada (linha 79 do `mcp_gateway.py`) |
| 6 | Backup, rollback e persistência | Backup antes de cada escrita (`cp -a` + `mkstemp`/`os.replace` atômico no gateway); `netvision-api` e `netvision-mcp-readonly` `enabled`; `netvision-mcp` `disabled` **de propósito** (`WantedBy` do gateway); MCP roda `mcp-a8d9038` conforme `ExecStart` efetivo |
| 7 | Integridade dos 57 arquivos da branch do usuário | `git fsck` sem corrupção; WIP preservado em stash; as 57 entradas do `status` expandem para 129 arquivos (o `status` colapsa diretórios) — nada perdido |

---

## 11. O que não foi feito (e por quê)

- **Não** criei detector, regra de monitoramento ou tabela. `INTERFACE_ERRORS` continua sem regra —
  provavelmente desejável (evita alarme em toda interface), mas agora é **visível** ao agente.
- **Não** correlacionei alarme com BGP/MPLS/topologia por join novo: a correlação usa o que já
  existe — `deviceId`, `interfaceId`, `ifIndex`, `linkId` e `mapIds` no item, mais `get_bgp_summary`,
  `get_host_mpls` e `list_maps`. Criar tabela de correlação seria outro projeto.
- **Não** publiquei nada, conforme a restrição da etapa.
- **Não** mexi em SPEEDYWAY, VNT, HERMES ou nos serviços produtivos da IMPLANTAR.
