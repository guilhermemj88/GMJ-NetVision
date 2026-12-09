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

> **Achado de auditoria:** existe código em produção (`e0f19d19`) que não está em nenhum branch do
> repositório. Não afeta esta entrega (a camada de alarme confere), mas é um risco de rastreabilidade
> que deve ser corrigido à parte.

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

## 8. Plano de publicação (aguardando autorização)

Ordem, com ponto de parada em cada etapa:

1. **API da IMPLANTAR** — build do release, `systemctl restart netvision-api`, validar
   `/api/alarms/:id` e `/api/alarms?deviceId=…`. Rollback: reativar o release `e0f19d19` (o atual).
2. **MCP** — copiar `engineering-tools.js` para `/opt/netvision-mcp/releases/mcp-a8d9038/dist/`,
   `systemctl restart netvision-mcp` (**não** o gateway). Validar `tools/list` = 23 ferramentas.
   Rollback: restaurar o `.js` anterior (SHA-256 `32b038fc…`) e reiniciar.
3. **Gateway** — `grant-alarm-tools.sh --apply` como root. Rollback: `--rollback <backup>`.
4. **Homologação na IMPLANTAR** — comparar API × MCP:
   - ativos: **30** (5 down, 1 discards, 24 óptica)
   - histórico: **233**
   - `list_alarm_rules` deve mostrar `INTERFACE_ERRORS` com `enabledRules: 0`
   - `emptyReason: "NO_EVENTS"` só depois de confirmar `snmpPolling: true`
5. **SPEEDYWAY** — só depois da IMPLANTAR homologada e com autorização própria.

Nada disso foi executado: produção segue no release `e0f19d19` com o MCP `mcp-a8d9038` e o perfil
`diagnostico` de 30 ferramentas.

---

## 9. Rollback consolidado

| Camada | Procedimento |
|---|---|
| API | Reativar o release `e0f19d19b084c8d80715d1db3544ae0b77f173a0` (atual) |
| MCP | Restaurar `engineering-tools.js` com SHA-256 `32b038fc49f3053a9a4c170ef962cec4890108fec8cd083cc366b03343ca195f` e `systemctl restart netvision-mcp` |
| Gateway | `grant-alarm-tools.sh --rollback /root/mcp-gateway-backup/<stamp>` (recarrega sozinho) |
| Dados | **Nenhuma escrita de dados.** Nada em `Alarm`, `AlarmRule`, `AlarmSuppression` ou `OperationalOccurrence` foi criado, alterado ou removido |

---

## 10. O que não foi feito (e por quê)

- **Não** criei detector, regra de monitoramento ou tabela. `INTERFACE_ERRORS` continua sem regra —
  provavelmente desejável (evita alarme em toda interface), mas agora é **visível** ao agente.
- **Não** correlacionei alarme com BGP/MPLS/topologia por join novo: a correlação usa o que já
  existe — `deviceId`, `interfaceId`, `ifIndex`, `linkId` e `mapIds` no item, mais `get_bgp_summary`,
  `get_host_mpls` e `list_maps`. Criar tabela de correlação seria outro projeto.
- **Não** publiquei nada, conforme a restrição da etapa.
- **Não** mexi em SPEEDYWAY, VNT, HERMES ou nos serviços produtivos da IMPLANTAR.
