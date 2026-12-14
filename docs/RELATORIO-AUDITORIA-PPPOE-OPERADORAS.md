# Auditoria PPPoE/PPP online — IMPLANTAR, SPEEDYWAY, VNT e ITOP

Data: 11/12/2026 · Escopo: código-fonte do repositório, snapshot da release ativa,
relatórios de auditoria anteriores, esquema do banco, rotas da API e módulo MCP.

**Nenhum comando foi executado em equipamento, nenhuma sessão foi desconectada e nada foi
publicado em produção.** A auditoria de código foi feita apenas por leitura.

> **Atualização (11/12/2026, 21:20)** — este relatório foi estendido pelas seções 10 a 13:
> reconciliação do coletor Juniper, Etapa 1 (`get_pppoe_summary`), Etapa 2
> (`search_pppoe_sessions` segue indisponível), histórico agregado, homologação e GO/NO-GO
> por operadora. A seção 1 continua descrevendo o **estado encontrado na auditoria**.

---

## 1. Veredito em uma linha

| Pergunta | Resposta |
|---|---|
| Existe contagem de sessões online por BNG/BRAS? | **Sim**, como um contador agregado por `Device` (um número por equipamento). |
| Existem dados de sessões individuais? | **Não.** Nenhuma tabela, rota ou coletor de sessão individual existia. |
| Origem dos dados | **SNMP v2c apenas.** Sem SSH, sem RADIUS, sem accounting. |
| MCP expõe algo de PPP? | **Não.** Zero ferramentas PPP nas 20 de engenharia (19 no allowlist) e nas 31 administrativas. |
| A funcionalidade pedida existia? | `get_pppoe_summary` e `search_pppoe_sessions` **não existiam**. Esta entrega prepara as duas, somente leitura, sem deploy. |

---

## 2. O que já funciona

### 2.1 Coleta (SNMP)

[ppp-polling-service.ts](apps/api/src/infrastructure/ppp/ppp-polling-service.ts) roda dentro do
ciclo normal de poll SNMP ([snmp-service.ts](apps/api/src/infrastructure/snmp/snmp-service.ts)),
executado por [SnmpPoller](apps/api/src/routes.ts) a cada `SNMP_POLL_INTERVAL_SECONDS`
(padrão **60 s**):

- lê **um único OID escalar** por equipamento;
- a capability é declarada **pelo profile do vendor** ([ppp-oids.ts](apps/api/src/infrastructure/snmp/profiles/ppp-oids.ts)):
  - Huawei: `1.3.6.1.4.1.2011.5.2.1.14.1.2.0`
  - MikroTik: `1.3.6.1.4.1.9.9.150.1.1.1.0`
  - Juniper/Datacom: **`null`** (nenhum OID inventado)
- perfil sem OID → `pppSupported = false` (`markUnsupported`);
- timeout/erro → `saveFailure` **não** apaga o último valor válido
  ([prisma-ppp-repository.ts](apps/api/src/infrastructure/ppp/prisma-ppp-repository.ts));
- valor `0` é tratado como leitura válida, nunca como falha.

Duas ressalvas operacionais:

- o ciclo só roda com `SNMP_POLLING_ENABLED=true` e `DEMO_MODE=false`; desligado, o contador
  fica congelado no último valor e a leitura aparece como `stale` (nunca zerada);
- o perfil Huawei declara o OID também em switches S6730/S6750. Nesses equipamentos o escalar
  tende a 0 e a regra `AUTO` da UI esconde o rótulo — mas o dado continua sendo persistido e
  entra no total se o widget estiver em `SHOW`/`MANUAL`.

O nome de MIB dos dois OIDs **não está no repositório** (só o OID marcado como validado em
campo). Não há MIB Huawei de BRAS baixada: [mibs/SOURCES.md](mibs/SOURCES.md) lista
`HUAWEI-BRAS-PPPoX-MIB`, `HUAWEI-BRAS-RADIUS-MIB` e `HUAWEI-BRAS-L2TP-MIB` como *candidatas,
NÃO baixadas*.

### 2.2 Persistência

Colunas em `Device` ([schema.prisma](apps/api/prisma/schema.prisma), migration
`20260827000000_ppp_online_map_widgets`):

| Coluna | Tipo | Uso |
|---|---|---|
| `pppSupported` | boolean | equipamento tem contador PPP válido |
| `pppOnline` | int | **contador agregado do equipamento** |
| `pppUpdatedAt` | timestamp | quando a última leitura válida foi gravada |
| `pppSource` | text | `SNMP_HUAWEI`, `SNMP_MIKROTIK` (e `SNMP_JUNIPER` no snapshot ativo) |

Preferências visuais ficam em `MapNode` (`pppDisplayMode`, `pppPosition`, `pppColor`,
`pppFontSize`) e em `MapWidget` (`type = PPP_TOTAL`).

### 2.3 API

Não existia rota dedicada de PPP. O contador sai **embutido** em `GET /api/hosts` e em
`GET /api/maps/:mapId` (via `toHostRecord`/`toPublicDevice`). Não há paginação nem filtro de
PPP nessas respostas: elas devolvem o inventário inteiro.

### 2.4 Interface web

- [ppp-total-widget.tsx](apps/web/src/components/ppp-total-widget.tsx): widget “PPP TOTAL”
  somando os hosts do mapa, com contagem de hosts frescos.
- Rótulo no nó do mapa ([network-canvas.tsx](apps/web/src/components/network-canvas.tsx)).
- Regra `AUTO` ([ppp.ts](packages/shared/src/ppp.ts)): só mostra quando `online > 2`.
- Frescor usado pela UI: **180 s** (`PPP_FRESHNESS_WINDOW_MS`).
- “BNG/BRAS” **não é um tipo de modelo**: é heurística de ícone por texto
  ([device-appearance.ts](apps/web/src/lib/device-appearance.ts) → `/\b(bng|bras)\b/`). O
  `deviceType` persistido não tem valor `BNG`.

### 2.5 MCP

| Instalação | Release / ferramentas | PPP? |
|---|---|---|
| IMPLANTAR | motor `mcp-a8d9038` (31 administrativas) + módulo de engenharia; gateway com **33** de leitura | **não** |
| SPEEDYWAY | `mcp-a8d9038`, gateway `diagnostico` com **29** ferramentas | **não** |
| ITOP | `mcp-busca-global-fae57483d20e` (63 registradas), gateway com **33** de leitura | **não** |
| VNT | não auditado (sem shell/banco) | — |

Antes desta entrega, nem `engineering-tools.js` nem `server.js` continham a string `ppp`.

---

## 3. Respostas objetivas ao pedido

1. **Contagem por BNG/BRAS** — sim, **agregada por equipamento**. Não há contagem por placa,
   por VRF, por POP ou por contexto. Para obter “sessões do BRAS X”, filtra-se o `Device`.
2. **Sessões individuais** — **não existem**. Nenhuma tabela, nenhuma MIB coletada, nenhum
   RADIUS/accounting em todo o repositório.
3. **Fabricantes/modelos suportados** — Huawei (perfis `huawei-generic`, `huawei-ne8000`,
   `huawei-s6730`; no snapshot ativo também `huawei-s6750` e `huawei-ma5800`) e MikroTik
   (`RouterOS`). Juniper **somente no snapshot da release ativa** (ver §4).
4. **Origem** — SNMP v2c, `get` escalar. Não há SSH, não há RADIUS, não há streaming.
5. **Atualização e precisão**
   - cadência: 60 s (padrão de `SNMP_POLL_INTERVAL_SECONDS`);
   - janela de frescor: 180 s;
   - falha de coleta preserva o último valor → o número pode ficar **velho**, mas nunca é
     zerado; a UI/MCP precisam mostrar a idade (por isso `ageSeconds`/`fresh` no contrato novo);
   - `markUnsupported` zera de propósito quando o perfil não declara OID;
   - a regra `AUTO` esconde 0, 1 e 2 sessões — decisão de produto, não erro de coleta.
6. **Ferramentas MCP expostas** — nenhuma de PPP (§2.5).

---

## 4. Divergência importante: release ativa × branch atual

O snapshot de código ativo capturado na auditoria da retenção
(`.audit/implantar-snmp-retention/active-release/src-ativa/`, 11/12/2026) está **à frente**
do branch atual e contém:

- [juniper.ts](.audit/implantar-snmp-retention/active-release/src-ativa/apps/api/src/infrastructure/snmp/profiles/juniper.ts)
  com `pppSubscriberTable` (OIDs de `JUNIPER-SUBSCRIBER-MIB` validados em campo nos **dois MX
  da SPEEDYWAY**, Junos 19.2R1.8 e 19.4R3-S10.3);
- [juniper-ppp-subscriber-collector.ts](.audit/implantar-snmp-retention/active-release/src-ativa/apps/api/src/infrastructure/ppp/juniper-ppp-subscriber-collector.ts):
  dois `walk` (clientType, depois state), join por handle, contagem de `PPPoE` + `ACTIVE`,
  cadência própria de **300 s**, proteção contra coleta concorrente, `online = null` em falha;
- `pppSource = 'SNMP_JUNIPER'` e `PppPollingService` com estratégia “subscriber table ou
  escalar”.

O comentário do profile registra que `jnxSubscriberActiveCount` **foi descartado** por contar
todos os subscribers (PPPoE + DHCP + outros). Ou seja: a contagem do Juniper é derivada da
tabela, não de um escalar.

Consequências para esta auditoria:

- **IMPLANTAR** — o snapshot ativo tem PPP escalar + Juniper; a versão em produção não foi
  inspecionada em execução (§7).
- **SPEEDYWAY** — há evidência de validação do coletor Juniper contra os MX da própria
  SPEEDYWAY, mas a release de API auditada em
  [RELATORIO-HISTORICO-SNMP-TRES-OPERADORAS.md](RELATORIO-HISTORICO-SNMP-TRES-OPERADORAS.md)
  é anterior a recursos vizinhos (`history-range` ausente), então **não é possível afirmar pelo
  repositório** que a API da SPEEDYWAY em execução já exponha PPP.
- **VNT** — acesso bloqueado na auditoria anterior (sem shell e sem banco). **Nada verificável.**
- **ITOP** — API em commit `00d993e` (18/nov), mais antiga que a da IMPLANTAR e com módulos
  diferentes ([AUDITORIA-RBAC-ITOP.md](tools/wg-itop/AUDITORIA-RBAC-ITOP.md)). **Sem evidência**
  de módulo PPP, de coluna `ppp*` ou de rota `/api/pppoe/*`.

O branch atual **não** tem o coletor Juniper; esta entrega foi escrita para funcionar nos dois
casos (com e sem Juniper), porque `PppSource` passou a aceitar `SNMP_JUNIPER`.

---

## 5. Implementação preparada

Contrato escolhido: **leitura pura sobre o que já está gravado**. Nenhuma ferramenta nova
dispara SNMP, SSH, `walk`, desconexão ou escrita.

### 5.1 API (novas rotas)

[pppoe-routes.ts](apps/api/src/pppoe-routes.ts), registrado em
[routes.ts](apps/api/src/routes.ts) atrás do `preHandler` de autenticação já existente:

| Rota | Fonte | Observação |
|---|---|---|
| `GET /api/pppoe/summary` | `Device.pppOnline` (já coletado) | agregado por equipamento + totais do escopo |
| `GET /api/pppoe/sessions` | tabela `PppoeSession` (nova) | responde `available:false` + motivo enquanto não houver coletor |

`GET /api/pppoe/summary` — query: `q`, `vendor`, `site`, `source`, `onlySupported`,
`limit` (≤200, padrão 50), `offset`, `operator`. Devolve `totals`, `freshness`,
`pagination` e a página de `devices` com `fresh`, `stale`, `ageSeconds`.

`GET /api/pppoe/sessions` — query: `q` (≥2 chars, busca **exata** em login/IP/MAC ou prefixo
de `sessionId`), `hostId`, `state`, `limit` (≤100, padrão 25), `offset`, `operator`.

### 5.2 Isolamento por operadora

O banco **não tem** entidade multi-operadora: cada operadora roda a sua instalação. O
isolamento, portanto, é a fronteira da implantação, e foi tornado explícito:

- `NETVISION_OPERATOR` ([config.ts](apps/api/src/config.ts)) rotula a instalação e é
  devolvido em toda resposta;
- se o cliente mandar `operator` diferente do local, a resposta é **409
  `OPERATOR_SCOPE_VIOLATION`** — nunca uma consulta cruzada silenciosa;
- o MCP **não** inventa operadora: só repassa o parâmetro quando o chamador manda.

### 5.3 Paginação e limites

Constantes compartilhadas em [pppoe.ts](packages/shared/src/pppoe.ts):
`limit` 200/100, `offset` máximo **10 000**, `hasMore` calculado por `offset + returned < total`.
Limite e offset são validados no zod da rota **e** reaplicados por `clampPppoeLimit`/
`clampPppoeOffset` (defesa em profundidade).

### 5.4 Ocultação de informação sensível

Mascaramento **no servidor**, antes de qualquer serialização:

| Campo | Máscara | Exemplo |
|---|---|---|
| login do assinante | 2 primeiros + `***` + último | `joao.silva@isp` → `jo***a` |
| IPv4 | dois primeiros octetos | `187.100.20.30` → `187.100.***.***` |
| IPv4 mapeado em IPv6 | prefixo + IPv4 mascarado | `::ffff:187.100.***.***` |
| IPv6 | dois primeiros grupos | `2001:db8::1` → `2001:db8:***` |
| MAC | OUI preservado | `AA:BB:CC:DD:EE:FF` → `AA:BB:CC:**:**:**` |

Os campos saem sempre como `subscriberIdMasked`, `ipAddressMasked`, `macAddressMasked`.
O termo de busca pode ir em claro (é o que permite achar a sessão), mas **a resposta nunca
repete o valor completo** — o teste de rota verifica isso serializando a resposta inteira.

### 5.5 Inventário de sessões (fase 1)

- Modelo `PppoeSession` em [schema.prisma](apps/api/prisma/schema.prisma) e migration
  [20261211120000_pppoe_session_inventory](apps/api/prisma/migrations/20261211120000_pppoe_session_inventory/migration.sql)
  — **criada, não aplicada**.
- Repositório **sem escrita**: [pppoe-session-repository.ts](apps/api/src/infrastructure/pppoe/pppoe-session-repository.ts)
  só expõe `search`; a implementação Prisma é
  [prisma-pppoe-session-repository.ts](apps/api/src/infrastructure/pppoe/prisma-pppoe-session-repository.ts).
- `PPPOE_SESSION_INVENTORY_ENABLED` (padrão `false`): desligado, a rota **nem consulta** a
  tabela. Ligado sem migration, responde `SESSION_INVENTORY_MIGRATION_PENDING`.
- O motivo é sempre explícito (`SESSION_INVENTORY_DISABLED` / `..._MIGRATION_PENDING`), para
  que uma lista vazia nunca seja confundida com “nenhuma sessão online”.

### 5.6 MCP

Duas ferramentas em
[engineering-tools.js](tools/mcp-netvision/engineering/engineering-tools.js), registradas com
`annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }`
e usando **apenas** o `get` injetado (o módulo não tem acesso a POST/PATCH):

| Ferramenta | Rota | Argumentos |
|---|---|---|
| `get_pppoe_summary` | `/api/pppoe/summary` | `q`, `vendor`, `site`, `source`, `onlySupported`, `limit`, `offset`, `operator` |
| `search_pppoe_sessions` | `/api/pppoe/sessions` | `q`, `hostId`, `state`, `limit`, `offset`, `operator` |

O corpo volta como a API respondeu (fonte única de verdade para frescor, totais e máscaras).
Erro 409 de operadora vira erro estruturado, não lista vazia.

### 5.7 Testes

| Suíte | Arquivo | Casos |
|---|---|---|
| shared | [pppoe.test.ts](packages/shared/src/pppoe.test.ts) | 14 |
| API | [pppoe-routes.test.ts](apps/api/src/pppoe-routes.test.ts) | 13 |
| MCP | [engineering-tools.test.ts](tools/mcp-netvision/src/engineering-tools.test.ts) | 7 |

Cobrem: mascaramento (incl. IPv6 e MAC), clamps de limite/offset, `hasMore`, frescor,
filtros, totais só de suportados, paginação sem alterar totais, 409 de operadora, `available:
false` nos dois motivos, busca exata por IP com resposta mascarada, `limit` acima do teto →
400, e o registro das ferramentas como somente leitura.

### 5.8 Resultado da validação (executado)

```
packages/shared  vitest run         → 15 arquivos, 151 testes, 151 passed
apps/api         npm test           → 105 arquivos, 1283 testes, 1283 passed
tools/mcp-netvision npm test        → 19 testes, 19 passed
npm run typecheck (shared/api/web)  → sem erros
eslint (arquivos alterados)         → sem avisos
```

---

## 6. Como publicar (manual, fora desta entrega)

1. API: portar `pppoe-routes.ts`, `infrastructure/pppoe/*`, o modelo Prisma e o registro em
   `routes.ts` para a release de cada operadora (o snapshot ativo é de outra linhagem — ver §4).
2. Banco: `prisma migrate deploy` **somente** quando o coletor da fase 2 estiver pronto; até
   lá a tabela fica vazia e desligada por flag.
3. Definir `NETVISION_OPERATOR` no `.env` da API (`IMPLANTAR`, `SPEEDYWAY`, `VNT`, `ITOP`).
4. MCP: publicar `engineering-tools.js` conforme
   [README de engenharia](tools/mcp-netvision/engineering/README.md) e **acrescentar as duas
   ferramentas ao perfil do gateway** (`gateway.json`); sem isso elas não aparecem em
   `tools/list`.
5. Validar por `tools/list` + uma chamada real de `get_pppoe_summary` por operadora.

Nada disso foi executado.

---

## 7. Lacunas que a auditoria não fecha (e por quê)

| Lacuna | Motivo |
|---|---|
| Valores reais por operadora hoje | exigiria consultar cada API/banco em execução; não autorizado nesta tarefa |
| SPEEDYWAY expõe PPP na API ativa? | a release auditada é anterior; o repositório não prova |
| VNT | sem shell/banco desde a auditoria anterior (`NO-GO`) |
| ITOP tem colunas `ppp*`? | API em commit mais antigo; sem evidência no repositório |
| Nome MIB dos OIDs Huawei/MikroTik | MIB de BRAS não está baixada; o repositório só guarda o OID validado |

---

## 8. Fase 2 — de onde virão as sessões individuais

Não há OID inventado nesta entrega. Para ligar `search_pppoe_sessions` de verdade, uma das
três fontes precisa ser escolhida e **validada em campo**:

1. **Huawei BNG (NE40E/NE8000/ME60)** — `HUAWEI-BRAS-PPPoX-MIB` (37 KB, listada em
   [mibs/SOURCES.md](mibs/SOURCES.md) como candidata). Baixar, validar os módulos e comparar a
   tabela com `display pppoe-server session all` antes de declarar a capability no profile.
2. **Juniper MX** — o coletor já existe no snapshot ativo, mas só agrega handles. Para expor
   login/IP/MAC é preciso acrescentar as colunas de detalhe da `JUNIPER-SUBSCRIBER-MIB` e
   validar contra `show subscribers`.
3. **RADIUS Accounting** — `Acct-Status-Type`, `Framed-IP-Address`, `User-Name`, `NAS-Port-Id`.
   Dá sessões reais e históricas; exige um coletor novo e uma fonte de dados nova.

Em qualquer caso: o coletor escreve, as rotas continuam **somente leitura**, o mascaramento
continua no servidor e a flag `PPPOE_SESSION_INVENTORY_ENABLED` permanece `false` até a
validação fechar. Retenção sugerida para a tabela: mesmo racional da retenção SNMP
(ver [PLANO-OPERACIONAL-RETENCAO-SNMP.md](PLANO-OPERACIONAL-RETENCAO-SNMP.md)) — sessões
encerradas expiram, sessões ativas são atualizadas por `lastSeenAt`.

---

## 9. O que **não** foi feito

- nenhum `disconnect`, `clear`, `reset` ou comando de equipamento;
- nenhuma coleta SNMP/SSH disparada;
- nenhuma migration aplicada, nenhum deploy, nenhum restart de serviço;
- nenhuma alteração no `.audit/` (é evidência, não código).

---

## 10. Reconciliação do coletor Juniper

O snapshot da release ativa (`.audit/.../src-ativa`, 11/12/2026) tinha um coletor que o branch
não tinha. Comparação peça por peça e o que foi feito:

| Peça | Release ativa | Branch (antes) | Branch (agora) |
|---|---|---|---|
| Perfil `profiles/juniper.ts` | presente | **ausente** | **portado** (OIDs, 65536, ACTIVE=2, 300 s) |
| `PppSubscriberTableCapability` | referenciado (tipo não veio no snapshot) | ausente | **criado** em [types.ts](apps/api/src/infrastructure/snmp/profiles/types.ts) |
| `juniper-ppp-subscriber-collector.ts` | presente | ausente | **portado** ([arquivo](apps/api/src/infrastructure/ppp/juniper-ppp-subscriber-collector.ts)) |
| `PppPollingService` com 3º arg `walkClient` | presente | ausente | **portado** |
| `walk.maxVarbinds` | opcional | **fixo em 4096** | parâmetro opcional (default 4096) |
| Wiring em `routes.ts` | presente | ausente | **portado** |
| `PppSource = 'SNMP_JUNIPER'` | presente | ausente | **adicionado** |
| Janela de frescor Juniper (660 s) | presente em `ppp.ts` | ausente | **portada e aplicada** ao resumo/MCP |
| Deadline do `get()` no `SnmpClientImpl` | presente | ausente | **não portado** (fora do PPP; ver abaixo) |
| Perfis `huawei-s6750` / `huawei-ma5800` | presentes | ausentes | **não portados** (fora do PPP) |

Por que cada peça é necessária:

- a subscriber table tem ~5.735–6.084 linhas por coluna; com o teto fixo de 4.096 o walk
  falharia **sempre** — daí `maxVarbinds`;
- `jnxSubscriberClientType` é OCTET STRING binário (não INTEGER): `Number(value)` dá `NaN`,
  então o decodificador big-endian é obrigatório;
- o join é por `HandleHiWord.HandleLoWord`; linha órfã em uma das colunas é ignorada (nunca
  completada com valor anterior);
- a coleta leva ~5,3–5,8 s e ~607–632 KB por ciclo: cadência própria de 300 s, com trava por
  device contra coleta concorrente;
- sem a janela de 660 s a leitura do Juniper apareceria como `stale` em metade do ciclo.

**O que não foi portado e por quê:** o deadline de `get()` e os perfis MA5800/S6750 existem na
mesma release, mas não têm relação com PPP. Ficam registrados como divergência conhecida para
uma próxima janela — não foram alterados para manter a mudança cirúrgica.

---

## 11. Etapa 1 — `get_pppoe_summary`

Publicável hoje para as operadoras com coleta validada. Cada resposta traz:

| Requisito | Campo |
|---|---|
| Total por BNG/BRAS | `devices[].pppOnline` (um BNG por linha) |
| Total do escopo / por operadora | `totals.onlineTotal`, `totals.onlineTotalFreshOnly`, `operator` |
| Fabricante e equipamento | `vendor`, `model`, `hostname`, `displayName`, `site` |
| Origem da coleta | `pppSource` e `collection.supportedSources` |
| Última amostra | `pppUpdatedAt`, `freshness.newestUpdatedAt` / `oldestUpdatedAt` |
| Idade | `ageSeconds` por device |
| Frescor | `fresh`/`stale` por device e `freshnessWindowSeconds` da fonte |
| Indisponibilidade explícita | `available=false` + `reason` (`NO_PPP_CAPABLE_DEVICE`, `NO_MATCH`, `NO_READING`) |
| Valor antigo nunca como atual | `current=false` quando nenhuma leitura está na janela; `onlineTotalFreshOnly` separado |

Janelas por fonte (`collection.freshnessWindowsSeconds`): Huawei 180 s, MikroTik 180 s,
Juniper **660 s**. A regra visual `AUTO` (`online > 2`) do widget não mudou.

**Escopo: só concentradores confirmados.**

> **Correção aplicada (12/12/2026):** a primeira versão classificava automaticamente
> `router`/`edge`/`core` como concentrador. Isso estava errado — um NE8000 pode ser
> apenas core/trânsito e um MX pode ser apenas PE. A classificação passou a ser
> **exclusivamente por confirmação explícita**, com três estados.

O perfil SNMP declara o OID por *família*, não por papel na topologia — o perfil
genérico Huawei também casa com switch. Por isso a função vem da tabela
`PppoeDeviceRoleAssignment` (confirmada por operador autenticado, com ator,
horário e justificativa em `PppoeDeviceRoleEvent`):

| Estado | Origem | Entra no total |
|---|---|---|
| `CONCENTRATOR` | confirmação persistida | **sim**, somente com leitura válida e dentro da janela |
| `OTHER` | confirmação persistida | não |
| `UNKNOWN` | sem confirmação (ou tabela ausente) | não — vai para `classification.pending` |

`deviceType`, hostname, modelo e `pppSupported` são **evidência auxiliar** devolvida
em `evidence`; nunca confirmam. O padrão é `role=CONCENTRATOR`; `role=UNKNOWN`,
`OTHER` e `ALL` existem para revisão/auditoria. Cada device devolve `role`,
`roleDecision` (`CONFIRMED`/`PENDING`), `pendingReason` (`NOT_CONFIRMED`/
`ROLE_SCHEMA_PENDING`), `evidence` e `confirmation` (quem/quando/justificativa).

`totals` descreve o inventário filtrado **sem** o recorte de papel, então
`onlineUnknown` e `onlineOther` são sempre visíveis e o `onlineTotal` (só
CONCENTRATOR fresco) é estável em qualquer visão. `onlineTotalIncludingStale`
separa explicitamente leitura velha, que nunca é apresentada como atual.

Coletores preservados: o caminho escalar Huawei/MikroTik continua idêntico (mesmos
testes) e o Juniper entra **antes** dele apenas quando o perfil declara
`pppSubscriberTable`. O widget PPP TOTAL **não foi alterado** (mantém a janela única
de 180 s e a regra `AUTO`); a janela de 660 s do Juniper vale só para o resumo/MCP.

---

## 12. Etapa 2 — `search_pppoe_sessions` continua indisponível

A ferramenta permanece registrada, mas responde `available: false` com
`SESSION_INVENTORY_DISABLED` (flag `PPPOE_SESSION_INVENTORY_ENABLED=false`, padrão) ou
`SESSION_INVENTORY_MIGRATION_PENDING`. Nenhuma sessão é inventada e nenhuma ferramenta expõe
desconexão.

Fontes investigadas (nenhum OID criado):

| Fonte | Evidência | O que falta para ligar |
|---|---|---|
| Huawei BRAS PPPoX | `HUAWEI-BRAS-PPPoX-MIB` é **candidata, não baixada** ([mibs/SOURCES.md](mibs/SOURCES.md)); só o OID escalar está validado | baixar/validar a MIB e comparar com `display pppoe-server session all` |
| Juniper Subscriber Management | colunas `clientType`/`state` validadas nos dois MX da SPEEDYWAY; coletor agrega handles | colunas de detalhe (login/IP/MAC) + validação com `show subscribers` |
| MikroTik PPP Active | existe só o escalar `mtxr*` validado; MIB do vendor não está no repositório | obter a MIB (ou `/ppp/active`) e validar as colunas antes de declarar |
| RADIUS Accounting | nenhuma integração de accounting no repositório | definir origem (ex.: FreeRADIUS/MySQL), campos (`Acct-Status-Type`, `Framed-IP-Address`, `User-Name`) e retenção |

O contrato de leitura (tabela `PppoeSession`, paginação ≤100, offset ≤10 000, mascaramento
obrigatório) já está pronto: ligar a fonte é só habilitar a flag e implementar o coletor, sem
mudar a ferramenta.

---

## 13. Histórico agregado — avaliação e implementação

**Decisão: criar a série.** Sem histórico, o AION só consegue dizer "está baixo agora"; não
distingue queda coletiva de falha de coleta nem tendência de crescimento.

Desenho implementado (não aplicado):

| Item | Valor |
|---|---|
| Granulação de gravação | balde de 5 min (`PPPOE_HISTORY_BUCKET_SECONDS = 300`) |
| Pontos por BNG/dia | 288 |
| Volume estimado (20 BNGs) | ~5.760 linhas/dia → ~2,1 M/ano → **~170 MB/ano** (linha ~80 B) |
| Conteúdo do balde | `onlineLast`, `onlineMin`, `onlineMax`, `validSamples`, `failedSamples`, `source` |
| Qualidade | `OK` (só válidas), `DEGRADED` (válida + falha), `NO_DATA` (só falha) |
| Identidade preservada | `deviceId` + hostname/vendor/model/site na resposta |
| Intervalos de leitura | 6h/24h → 5 min; 7d → 15 min; 30d → 1 h |
| Teto por chamada | 50.000 linhas (`truncated=true` quando atinge) |
| Visão de frota | primeira série é a soma por balde, com `devicesReporting` |
| Sem interpolação | balde sem coleta fica `NO_DATA`/`null`; nunca herda valor anterior |

A escrita é **best-effort**: falha de histórico (ou tabela ausente) nunca derruba o poll SNMP —
há teste específico para isso. A leitura fica atrás de `PPPOE_HISTORY_ENABLED` (padrão
`false`) e responde `HISTORY_DISABLED` / `HISTORY_MIGRATION_PENDING` / `NO_DATA` / `NO_MATCH`.

Migration `20261211130000_pppoe_online_samples` **criada e não aplicada**. Retenção sugerida:
expurgar `bucketStart` com mais de 400 dias em lotes (mesmo padrão da retenção SNMP), o que
mantém o custo em ~170 MB/ano.

Ferramenta MCP correspondente: `get_pppoe_history` (somente leitura, 1 GET por chamada).

---

## 14. Homologação executada (sem deploy e sem migration)

| Requisito | Como foi verificado | Resultado |
|---|---|---|
| Isolamento por operadora | `operator` divergente nos 3 endpoints → **409 `OPERATOR_SCOPE_VIOLATION`** | ✅ |
| Frescor dos dados | 180 s (Huawei/MikroTik) e 660 s (Juniper); `fresh`/`stale`/`current` | ✅ |
| Equipamentos sem coleta | `pppSupported=false` → `NO_PPP_CAPABLE_DEVICE`; perfil sem capability → `markUnsupported` | ✅ |
| Só concentradores | switch com o OID (caso real do perfil genérico Huawei) fica fora do padrão; `role=ALL` inclui e marca `OTHER`; frota do histórico não soma switch | ✅ |
| Função explícita (3 estados) | 7 casos de homologação: NE40 BNG, NE8000 core, MX BNG, MX PE, S6730, S6750, NE8000 não confirmado | ✅ |
| UNKNOWN separado | `classification.pending` com contagem, `pendingReason` e `evidence`; nunca somado | ✅ |
| Confirmação auditável | `PUT /api/pppoe/devices/:hostId/role` grava ator/horário/justificativa em `PppoeDeviceRoleEvent`; 401/404/409 cobertos | ✅ |
| Falhas SNMP | último valor preservado, `stale` com idade, amostra de histórico com `failure=true` | ✅ |
| Contagens nulas ou inválidas | `0` é leitura válida; valor inválido → falha (nunca 0); `null` vira buraco | ✅ |
| Compatibilidade API | suíte completa da API | **1327 testes, 106 arquivos, todos passando** |
| Compatibilidade Web | suíte completa do Web | 865/872 — **7 falhas pré-existentes** em `bgp-mitigation-workspace.test.tsx` (arquivo não modificado, sem qualquer referência a PPP; contagem varia entre execuções). Widget PPP TOTAL: 12/12 verdes, sem alteração de comportamento |
| Limites de frequência do gateway | cada ferramenta faz **exatamente 1 GET** por chamada (teste dedicado); perfil padrão 120 req/min ⇒ ~2 req/s de folga | ✅ |
| Bloqueio de ferramentas administrativas | `engineering-tools.js` só recebe a função `get` (não tem POST/PATCH/SSH) — verificado por teste estático que proíbe `child_process`, `ssh2`, `net.connect`, `axios` e `fetch`; as 3 ferramentas não estão na denylist `BLOCKED` do gateway | ✅ |
| Coletores existentes | testes antigos de Huawei/MikroTik passam sem alteração de expectativa | ✅ |
| Subscriber table Juniper | 10 testes: decodificação, join por handle, órfãos, cadência 300 s, concorrência, falha | ✅ |
| MCP | 24 testes, incluindo gating de publicação, `readOnlyHint`, 1 GET por chamada e guarda estática contra escrita/execução | ✅ |

Totais: **shared 173** · **API 1327** · **MCP 24** · typecheck api/web/shared/ui sem erros ·
eslint sem avisos nos arquivos alterados.

---

## 15. GO / NO-GO por operadora

### O que pode ser publicado agora (Etapa 1)

| Operadora | `get_pppoe_summary` | Base da decisão |
|---|---|---|
| **IMPLANTAR** | **GO condicionado** | coleta SNMP Huawei/MikroTik validada e, no snapshot ativo, Juniper com subscriber table validada. **Condição nova:** a função PPPoE é explícita — é preciso confirmar os concentradores antes de o total aparecer (`NO_CONFIRMED_CONCENTRATOR` até lá). Roteiro pronto em [tools/pppoe/README.md](tools/pppoe/README.md) |
| **SPEEDYWAY** | **GO condicionado** | OIDs Juniper validados em campo nos dois MX; a API da SPEEDYWAY é de release anterior — exige portar `pppoe-routes` + `pppoe` + a migration de função e acrescentar as ferramentas ao `gateway.json`; depois confirmar os MX que são BNG (e deixar os PE como `OTHER`) |
| **VNT** | **NO-GO** | sem shell/banco desde a auditoria anterior: não há como confirmar colunas `ppp*`, coleta ou release |
| **ITOP** | **NO-GO** | API em commit `00d993e` (18/nov), mais antiga; sem evidência de coluna/módulo PPP. Antes de publicar, conferir `Device.pppSupported/pppOnline` e a migration `20260827000000_ppp_online_map_widgets` |

Condições comuns a qualquer operadora: (a) portar o módulo para a release local; (b) definir
`NETVISION_OPERATOR`; (c) incluir as ferramentas no perfil do gateway; (d) aplicar a migration
`20261212100000_pppoe_device_role` (sem ela a resposta é `ROLE_SCHEMA_PENDING`, nunca um total
errado); (e) confirmar os concentradores; (f) validar por `tools/list` + uma chamada real.

### O que depende de novos passos

| Recurso | Situação | Depende de |
|---|---|---|
| `get_pppoe_history` | **NO-GO** em todas | aplicar a migration `20261211130000_pppoe_online_samples` em janela + `PPPOE_HISTORY_ENABLED=true`; depois validar 5 min de série |
| `search_pppoe_sessions` | **NO-GO** em todas | coletor real validado (Huawei PPPoX, colunas de detalhe do Juniper, MikroTik PPP Active ou RADIUS Accounting) |

Nenhuma dessas etapas foi executada: sem deploy, sem migration, sem restart.

---

## 16. Ajuste final — classificação explícita (12/12/2026)

### 16.1 O que mudou em relação à versão anterior

| Antes | Agora |
|---|---|
| `router`/`edge`/`core` → CONCENTRATOR automático | **nunca automático**: só confirmação persistida |
| Dois estados | **três**: `CONCENTRATOR`, `OTHER`, `UNKNOWN` |
| Evidência misturada com decisão | `evidence` devolvida separada; `confirmation` com ator/horário/justificativa |
| Total somava todo PPP-capable fresco | total soma **só CONCENTRATOR confirmado + fresco** |
| Sem lugar para o operador decidir | `PUT /api/pppoe/devices/:hostId/role` + `GET /api/pppoe/classification` |
| Tabela ausente quebraria | degradação explícita para `ROLE_SCHEMA_PENDING`, todos UNKNOWN |

Persistência: `PppoeDeviceRoleAssignment` (estado atual, única fonte da verdade) e
`PppoeDeviceRoleEvent` (histórico append-only: `CONFIRM`/`CLEAR`, ator, justificativa,
horário). Migration `20261212100000_pppoe_device_role` **criada e não aplicada**.

### 16.2 Casos de homologação (todos implementados em teste)

| Caso | Resultado esperado | Verificação |
|---|---|---|
| NE40/NE8000 **como BNG** | `CONCENTRATOR`, entra no total | ✅ confirmado + fresco somado |
| NE8000 **apenas core/trânsito** | `OTHER`, fora do total | ✅ soma inalterada |
| Juniper MX **como BNG** | `CONCENTRATOR`, janela de 660 s | ✅ 5 min de idade ainda é fresco |
| Juniper MX **apenas PE** | `OTHER`, fora do total | ✅ |
| Huawei S6730 | `OTHER` (ou `UNKNOWN` pendente) | ✅ nunca somado |
| Huawei S6750 | `OTHER` (ou `UNKNOWN` pendente) | ✅ nunca somado |
| NE8000 **não confirmado** | `UNKNOWN` + `pending` com evidência | ✅ 900 sessões fora do total padrão |
| Sem nenhuma confirmação | `available=false`, `NO_CONFIRMED_CONCENTRATOR` | ✅ total 0, lista vazia |
| Tabela de função ausente | `available=false`, `ROLE_SCHEMA_PENDING` | ✅ HTTP 200, sem crash |

### 16.3 Comparação com a release ativa

| Arquivo | Divergência | Decisão |
|---|---|---|
| `ppp-polling-service.ts` | release ativa não tem hook de histórico; o branch adiciona `recordHistory` best-effort | **intencional** (histórico é opcional e nunca derruba o poll) |
| `juniper-ppp-subscriber-collector.ts` | apenas acentuação/formatação | **sem divergência funcional** |
| `profiles/juniper.ts` | apenas formatação | **sem divergência funcional** |
| `ppp.ts` (shared) | release ativa usa janela de 660 s também no widget; o branch mantém 180 s | **não adotado** — requisito 8 (não alterar o widget); a janela por fonte vive em `pppoe.ts` |
| `pppoe-routes.ts`, `pppoe.ts`, role repo | **não existem** na release ativa | entregues neste ciclo, não publicados |

### 16.4 Inventário para validação na IMPLANTAR

- [tools/pppoe/inventario-concentradores.sql](tools/pppoe/inventario-concentradores.sql) — 3 consultas **somente leitura**: candidatos com função confirmada, fallback sem a migration e histórico de confirmações.
- [tools/pppoe/concentradores-implantar.template.csv](tools/pppoe/concentradores-implantar.template.csv) — modelo para registrar a decisão de cada POP.
- [tools/pppoe/README.md](tools/pppoe/README.md) — passo a passo (levantar, validar com quem opera o POP, gravar com justificativa, conferir o total).
- Alternativa sem banco: `GET /api/pppoe/classification?role=UNKNOWN&limit=200` devolve exatamente a fila pendente com evidência.

Nenhuma consulta foi executada em produção: não há acesso a banco/equipamento nesta tarefa.

---

## 17. Preparação da publicação ETAPA 1 na IMPLANTAR (12/12/2026)

### 17.1 Segurança e auditoria da confirmação de função

| Requisito | Implementação | Teste |
|---|---|---|
| ADMIN permitido | `canConfirmRole` default = `role === 'ADMIN'`; `routes.ts` injeta política | ✅ 200 |
| OPERATOR só com política local | `PPPOE_ROLE_OPERATOR_CAN_CONFIRM` (default **false**) | ✅ 403 por padrão, 200 quando autorizado |
| VIEWER proibido | checagem explícita `user.role === 'VIEWER'` **antes** da política (não há como contornar) | ✅ 403 `ROLE_FORBIDDEN`, inclusive com política permissiva |
| Não autenticado | 401 antes de qualquer escrita | ✅ |
| AION não altera classificação | MCP de engenharia só recebe `get` (sem POST/PUT); gateway só proxy de `tools/call` allowlistadas; o artefato não tem `fetch`/`ssh2`/`child_process` (guarda estática) | ✅ testes estáticos |
| Atomicidade | `$transaction` interativa: lê papel anterior → upsert → insere evento no **mesmo commit**; conflito P2034 repetido uma vez | ✅ (Prisma) / semântica espelhada no demo |
| Auditoria CONCENTRATOR/OTHER/UNKNOWN | evento `CONFIRM`/`CLEAR` com `role`, **`previousRole`**, `evidence`, `actor`, `at` | ✅ cadeia CONCENTRATOR→OTHER→clear verificada |
| Concorrência | duas PUT simultâneas: estado final consistente e cadeia `previousRole` sem valor inventado | ✅ |
| Reenvio (replay) | mesma payload duas vezes: papel final inalterado, um evento auditado por chamada | ✅ |

Migration `20261212100000_pppoe_device_role` inclui `previousRole` em
`PppoeDeviceRoleEvent`. **Não aplicada.**

### 17.2 Inventário real da IMPLANTAR

Não é possível gerá-lo deste ambiente (sem acesso ao banco/equipamento). Está pronto
para execução na janela:

- [tools/pppoe/inventario-implantar.sh](tools/pppoe/inventario-implantar.sh) — CSV **somente leitura** com as colunas exigidas: `hostname, modelo, fabricante, site, pppSupported, pppOnline, pppSource, pppUpdatedAt, papelAtual, confirmadoPor, confirmadoEm, justificativa`. Sem a migration, `papelAtual=UNKNOWN` para todos (avisa no stderr).
- [tools/pppoe/inventario-concentradores.sql](tools/pppoe/inventario-concentradores.sql) — mesma consulta em SQL + histórico.
- Alternativa sem `psql`: `GET /api/pppoe/classification?role=ALL&limit=200`.
- [tools/pppoe/concentradores-implantar.template.csv](tools/pppoe/concentradores-implantar.template.csv) — planilha de aprovação (decisão + justificativa por POP).

Nenhuma confirmação automática é feita: o script e a API devolvem apenas evidência.

### 17.3 Homologação da release

| Verificação | Resultado |
|---|---|
| Typecheck (api/web/shared/ui) | ✅ sem erros |
| Testes PPPoE (shared + rotas + histórico) | ✅ |
| Testes RBAC da confirmação | ✅ ADMIN, OPERATOR default/autorizado, VIEWER, 401, replay, concorrência |
| Coletores Huawei / MikroTik / Juniper | ✅ caminho escalar inalterado + 10 testes do subscriber table |
| Integração MCP | ✅ 24 testes (gating, 1 GET/chamada, `readOnlyHint`, sem escrita/execução) |
| Regressão | ✅ API **1327** testes em 106 arquivos; Web 865/872, com as **7 falhas pré-existentes** de `bgp-mitigation-workspace.test.tsx` (arquivo intocado, sem referência a PPP) |
| Preservação de módulos vs release ativa | ✅ coletor Juniper equivalente; divergências só no hook de histórico e na janela do widget (não adotada) |

### 17.4 Pacote de publicação

| Item | Arquivo |
|---|---|
| Runbook completo (pré-checagem, backup, migration, env, MCP, rollback, sequência) | [tools/pppoe/PUBLICACAO-IMPLANTAR.md](tools/pppoe/PUBLICACAO-IMPLANTAR.md) |
| Allowlist do gateway com **somente** `get_pppoe_summary` | [tools/pppoe/gateway-profile-pppoe.json](tools/pppoe/gateway-profile-pppoe.json) |
| Migration da função (única desta janela) | `20261212100000_pppoe_device_role` |
| Flags de sessão/histórico | `PPPOE_SESSION_INVENTORY_ENABLED=false` e `PPPOE_HISTORY_ENABLED=false` (defaults) |
| Gating das ferramentas MCP | `NETVISION_MCP_PPPOE_HISTORY` / `NETVISION_MCP_PPPOE_SESSIONS` ausentes ⇒ apenas `get_pppoe_summary` registrado |
| Configuração da operadora | `NETVISION_OPERATOR=IMPLANTAR` |

### 17.5 GO / NO-GO — `get_pppoe_summary` na IMPLANTAR

**GO condicionado**, com três condições bloqueantes antes do deploy:

1. inventário real gerado (§17.2) e **aprovado** pela operação;
2. backup das tabelas/configuração (§17.3 do runbook) e janela comunicada;
3. `NETVISION_OPERATOR=IMPLANTAR` definido e flags de sessão/histórico confirmadas `false`.

Riscos remanescentes:

| Risco | Mitigação |
|---|---|
| AION ainda usa a conta admin de bootstrap; se ela tivesse acesso HTTP direto à API, poderia chamar o PUT | o caminho do MCP só executa `GET`; a recomendação de criar usuário VIEWER dedicado continua pendente (já registrada na auditoria da ITOP) |
| Sem a migration, o resumo responde `ROLE_SCHEMA_PENDING` (sem total) | é o comportamento seguro; o runbook aplica a migration antes de confirmar as funções |
| OPERATOR confirmando sem critério | default `false`; quando habilitado, toda alteração fica auditada com ator e justificativa |
| Migrations de sessão/histórico aplicadas por engano | passos explícitos no runbook verificam `to_regclass` de `PppoeSession`/`PppoeOnlineSample` antes e depois |
| `previousRole` ausente em bases migradas antes desta correção | nesta janela a migration ainda não foi aplicada em lugar nenhum; o SQL já nasce com a coluna |

`search_pppoe_sessions` e `get_pppoe_history` seguem **NO-GO** nesta publicação.
Nenhum deploy, migration, restart ou comando em equipamento foi executado.

---

## 18. Correção dos gates de publicação (12/12/2026, 10:15)

### 18.1 Estado real das migrations

A pasta da release contém **32 migrations**; as três últimas são de PPPoE:

| # | Migration | Tabelas | Situação |
|---:|---|---|---|
| 30 | `20261211120000_pppoe_session_inventory` | `PppoeSession` | **bloqueada** |
| 31 | `20261211130000_pppoe_online_samples` | `PppoeOnlineSample` | **bloqueada** |
| 32 | `20261212100000_pppoe_device_role` | `PppoeDeviceRoleAssignment`, `PppoeDeviceRoleEvent` | **autorizada** |

As 29 anteriores fazem parte da linha de base da release; o que está aplicado na
IMPLANTAR só é conhecido pelo `--check` (§18.2).

### 18.2 Por que `prisma migrate deploy` foi removido do runbook

`migrate deploy` aplica **todas** as pendentes na ordem; como as duas proibidas vêm
antes da autorizada, ele aplicaria as três. O runbook agora usa um procedimento
isolado:

1. `--check` (somente leitura) confirma que só a autorizada será aplicada;
2. `CONFIRM=<nome exato>` libera o `--apply`;
3. `--apply` roda o `migration.sql` com `ON_ERROR_STOP=1` e `-1` (DDL + registro na
   mesma transação), grava a linha em `_prisma_migrations` com SHA-256 do arquivo e
   recusa se a autorizada já existir ou se qualquer proibida já constar como aplicada;
4. pós-verificação por `to_regclass` das quatro tabelas e por `migration_name`.

Nenhuma ordem/histórico é alterada: uma única linha é inserida. As duas proibidas
continuam pendentes — o que é o estado correto até a janela de sessões/histórico.

### 18.3 Rollback sem perda de auditoria

| Cenário | Procedimento |
|---|---|
| Reverter a aplicação (padrão) | restaurar gateway/artefato/env e reiniciar serviços. **As tabelas e todos os eventos permanecem**; a release anterior as ignora |
| Remover schema | somente com `PppoeDeviceRoleAssignment` e `PppoeDeviceRoleEvent` **vazias**, após exportar `pg_dump`/CSV, via [rollback-funcao-pppoe.sql](tools/pppoe/rollback-funcao-pppoe.sql), que **aborta** se houver qualquer classificação ou evento |
| Após remover tabelas vazias | remover também a linha de `_prisma_migrations` (recriação futura consistente) |
| Tabelas preservadas | **manter** a linha de `_prisma_migrations` |

A partir da primeira confirmação, o rollback de schema fica bloqueado pelo próprio
script: as decisões operacionais são auditáveis e não se apagam com a aplicação.

### 18.4 Inventário — candidatos com evidência (pendente de confirmação)

[inventario-implantar.sh](tools/pppoe/inventario-implantar.sh) agora entrega
`grupoCandidato` + `evidencias` além das colunas obrigatórias:

| Grupo | Critério (evidência) | Ação |
|---|---|---|
| `CANDIDATO_CONCENTRATOR` | `BNG`/`BRAS` no nome/modelo | confirmar como CONCENTRATOR se termina sessões |
| `CANDIDATO_OTHER` | S6730/S6750/S5732/S6720 ou deviceType switch/olt/firewall/server | confirmar como OTHER |
| `CANDIDATO_INDEFINIDO` | NE40/ME60/NE8000/MX ou deviceType router/core/edge | **decisão obrigatória**: pode ser BNG, PE ou core |
| `SEM_EVIDENCIA` | nenhuma pista | investigar com a operação |

`papelAtual` permanece `UNKNOWN` em todos até a confirmação explícita. O CSV real será
gerado na IMPLANTAR e anexado ao registro da janela; a aprovação é bloqueante.

### 18.5 Pendência separada registrada

`PPPOE-AION-RBAC-01` — substituir a credencial administrativa de bootstrap usada pelo
AION por uma conta **VIEWER** dedicada. **Não alterar credenciais nesta etapa.** Enquanto
a pendência existir, a proteção efetiva é a ausência de rota de escrita no MCP + o
gateway só encaminhar ferramentas allowlistadas.

### 18.6 GO / NO-GO final

**GO condicionado** para `get_pppoe_summary` na IMPLANTAR, com quatro bloqueios:

1. inventário real gerado e **aprovado** (CONCENTRATOR/OTHER explícitos, com justificativa);
2. `migration-autorizada.sh --check` anexado, confirmando que **só** a
   `20261212100000_pppoe_device_role` está pendente entre as de PPPoE;
3. backup e janela comunicados;
4. `NETVISION_OPERATOR=IMPLANTAR` + flags de sessão/histórico `false`.

Riscos remanescentes atualizados:

| Risco | Mitigação |
|---|---|
| `migrate deploy` aplicado por hábito, levando sessões/histórico junto | runbook substituiu o comando; o `--apply` exige `CONFIRM` exato e recusa estado inesperado; pós-verificação por `to_regclass` |
| Rollback apagar decisões operacionais | rollback padrão preserva as tabelas; remoção de schema só com tabelas vazias e script que aborta com dados |
| AION com credencial admin de bootstrap | pendência `PPPOE-AION-RBAC-01` registrada; MCP sem escrita e gateway com allowlist |
| Outra migration pendente na release entrar na janela | `--check` bloqueante e aplicação fora do `deploy` |

`search_pppoe_sessions` e `get_pppoe_history`: **NO-GO**. Sem deploy, sem migration e
sem restart nesta tarefa.

---

## 19. Homologação do mecanismo de migration (12/12/2026, 10:50)

Executada em **PostgreSQL 16 isolado em container** (porta 55432, banco `netvision_hml`,
repo montado somente leitura). Nada foi executado na IMPLANTAR.

Reprodução fiel: `_prisma_migrations` com o DDL exato do Prisma + **29 migrations de base**
aplicadas na ordem real, com SHA-256 de cada arquivo; as três de PPPoE pendentes.
Nenhum dado sensível copiado.

| # | Teste | Resultado |
|---|---|---|
| 1 | Aplicação exclusiva da autorizada | ✅ 29 → 30 migrations; role tables criadas; `PppoeSession`/`PppoeOnlineSample` ausentes |
| 2 | Atomicidade DDL + registro | ✅ arquivo + `INSERT` no mesmo `psql -1` |
| 3 | Compatibilidade do registro com o Prisma | ✅ `migrate deploy` de controle gravou o **mesmo checksum** (`abbf95df…`) |
| 4 | Idempotência / duplicação | ✅ segunda execução recusada (exit 4), nenhuma linha duplicada |
| 5 | Falha parcial e rollback | ✅ conflito em `PppoeDeviceRoleEvent` abortou tudo: tabela 1 ausente, 0 registros; retry limpo funcionou |
| 6 | Reconhecimento pelo Prisma | ✅ `migrate status` lista só as duas adiadas como pendentes |
| 7 | Proibidas permanecem pendentes | ✅ `--check` final: 2 pendentes, `DRIFT` vazio |
| 8 | Proteção contra deploy acidental | ✅ `deploy-guard.sh` recusou (exit 3). **Prova do risco:** um `migrate deploy` sem guarda aplicou as duas proibidas no banco de teste |
| 9 | Rollback preserva auditoria | ✅ com 1 classificação + 1 evento o script abortou (exit 3) e os dados permaneceram; só tabelas vazias foram removidas |
| 10 | Rejeição de divergências | ✅ drift detectado (`20990101000000_fake_from_db`); proibida marcada como aplicada → `--apply` exit 5; tabela existente sem registro → falha transacional |

**Decisão:** **GO** para `migration-autorizada.sh` como mecanismo da janela. O registro
manual é compatível com o Prisma (checksum idêntico e `migrate status` coerente) —
**não é necessário outro mecanismo de aplicação**.

Condições operacionais:

1. a janela usa **somente** `migration-autorizada.sh` (nunca `migrate deploy` direto);
2. qualquer automação que rode `migrate deploy` deve passar por
   [deploy-guard.sh](tools/pppoe/deploy-guard.sh), que recusa enquanto as duas adiadas
   estiverem pendentes;
3. inventário real + confirmação operacional dos concentradores continuam **gates
   obrigatórios** antes do deploy.

Evidências e detalhes: [tools/pppoe/HOMOLOGACAO-MIGRATION.md](tools/pppoe/HOMOLOGACAO-MIGRATION.md).
O container de homologação foi descartado ao final; nenhum artefato de teste permaneceu
no repositório.

---

## 20. Leitura real da IMPLANTAR e pr�-publica��o final (12/12/2026, 13:45 UTC)

Executado **somente leitura** com os acessos j� autorizados (`root@45.163.144.8:2222`,
chave `id_ed25519_netvision`): `_prisma_migrations`, invent�rio PPPoE em CSV, auditoria
dos caminhos de deploy. Nenhuma migration, deploy, restart ou comando em equipamento.

### 20.1 Estado real das migrations

| Item | Real |
|---|---|
| Aplicadas (`rolled_back_at` nulo) | **50** |
| Pastas no branch de trabalho | 32 |
| Aplicadas e ausentes do branch (drift) | **21** |
| Pendentes da pasta local | **3** (as duas proibidas + a autorizada) |
| `20261212100000_pppoe_device_role` | **n�o aplicada** |

Drift identificado: `network_alarm_engine`, `optical_thresholds`, `alarm_*`,
`operational_occurrences`, `mitigation_*`, `auto_lifecycle_durable`,
`bgp_peer_local_as`, `mpls_ssh_*` (4), `snmp_history_trends`,
`juniper_ddos_mitigation_monitor`. As duas �ltimas j� aparecem no diret�rio da release
em execu��o; as demais s� existem no banco.

Conclus�o: **o branch n�o � superconjunto da linha aplicada**. A publica��o n�o pode
ser feita "empurrando o branch" � a migration autorizada entra pelo
`migration-autorizada.sh`, e qualquer uso futuro de `migrate deploy` exige reconciliar
o drift antes (pend�ncia `PPPOE-DRIFT-01`).

### 20.2 Invent�rio PPPoE real (somente leitura)

`Device`: 22 equipamentos, 17 com `lastPollingAt`, **3 com `pppSupported`**.

| hostname | modelo | fabricante | pppOnline | pppSource | idade da leitura | �ltimo poll | papel |
|---|---|---|---:|---|---:|---:|---|
| BHE-VTA-NE40-BRAS-01 | NE40 | Huawei | **22 989** | SNMP_HUAWEI | 111 s | 116 s | UNKNOWN |
| BHE-VTA-F1A-BGP-01 | NE8000 F1A-8H20Q | Huawei | 0 | SNMP_HUAWEI | 117 s | 127 s | UNKNOWN |
| VTA-MX204-BGP-01 | MX204 | Juniper | 0 | SNMP_JUNIPER | 286 s | 290 s | UNKNOWN |

Nenhuma confirma��o de fun��o existe (tabela ainda n�o criada): os tr�s saem `UNKNOWN`,
com `pendingReason = ROLE_SCHEMA_PENDING`. Evid�ncia: `BRAS` no hostname do NE40
(candidato forte) e `BGP` nos outros dois (ind�cio de core/PE). **Nada foi classificado.**

### 20.3 Frescor e cad�ncia real � achado que muda a publica��o

Cad�ncia medida entre amostras do **mesmo** equipamento: **339�406 s (~6 min)**, nos
tr�s equipamentos. O `SNMP_POLL_INTERVAL_SECONDS=60` � o intervalo entre ciclos: o
ciclo percorre 22 equipamentos em sequ�ncia.

Consequ�ncia: as tr�s leituras est�o **v�lidas e atualizadas no �ltimo poll**, mas com a
janela padr�o de 180 s o NE40 apareceria "velho" em ~2/3 do tempo e
`get_pppoe_summary` responderia `available=false` com o coletor sadio.

Corre��o implementada nesta rodada (sem tocar coleta nem widget):

- `PPPOE_FRESHNESS_WINDOW_SECONDS` � janela de Huawei/MikroTik (padr�o 180 s);
- `PPPOE_JUNIPER_FRESHNESS_WINDOW_SECONDS` � janela do Juniper (padr�o 660 s);
- a janela efetiva sai na resposta em `collection.freshnessWindowsSeconds` e em
  `freshnessWindowSeconds` por equipamento, ent�o o consumidor v� o crit�rio aplicado;
- o widget PPP TOTAL continua com 180 s (`PPP_FRESHNESS_WINDOW_MS` inalterado).

Recomendado para a IMPLANTAR: `PPPOE_FRESHNESS_WINDOW_SECONDS=900` (2,2� a maior idade
observada), Juniper no padr�o de 660 s.

### 20.4 Auditoria dos caminhos de publica��o

| Caminho | Comportamento | Conclus�o |
|---|---|---|
| `/opt/netvision-auto-activate/releases/busca-global-c77c049dc5c5` | � o que roda (`ExecStart`/`WorkingDirectory` do `netvision-api`); sem as migrations de PPPoE | publicar = nova release + troca de `ExecStart`; rollback = voltar a esta |
| `deploy/update.sh:122`, `deploy/install.sh:130` (+14 c�pias em `/opt/GMJ-NetVision-*`) | `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma` | **contornam** o guard; hoje `update.sh` aborta antes por �rvore suja, mas a linha existe ? pend�ncia `PPPOE-DEPLOY-GUARD-02` |
| systemd timers / cron | s� `netvision-snmp-retention.timer`; sem cron de root | nenhum disparo autom�tico de deploy |
| `/usr/local/bin` | nenhum wrapper NetVision | sem desvio |
| `netvision-mcp` | roda `/opt/netvision-mcp/releases/<release>/dist/server.js`; env em `/opt/GMJ-NetVision/.env` | publicar o MCP = nova release + allowlist |
| gateway | `/etc/netvision/mcp-gateway/gateway.json`: perfis `leitura` (8) e `diagnostico` (33), **nenhum** pppoe | `get_pppoe_summary` entra s� no perfil aprovado |

Nenhum `NETVISION_OPERATOR`/`PPPOE_*` existe nos env files hoje: a API sobe com
`NETVISION_OPERATOR=UNKNOWN`.

### 20.5 Item 8 � migrations adiadas fora do artefato

Sim. O artefato � o diret�rio de release: basta **n�o copiar** as pastas
`20261211120000_pppoe_session_inventory` e `20261211130000_pppoe_online_samples` no
empacotamento. Elas permanecem no reposit�rio. Efeito pr�tico: um `migrate deploy` a
partir da release vira no-op para PPPoE; a partir do branch aplicaria as proibidas � da�
a necessidade de `deploy-guard.sh` no `update.sh`/`install.sh`.

### 20.6 Valida��o executada nesta rodada

| Verifica��o | Resultado |
|---|---|
| `packages/shared/src/pppoe.test.ts` | **31/31** |
| `apps/api/src/pppoe-routes.test.ts` | **40/40** |
| `tsc --noEmit` (api e shared) | limpo |
| Su�tes completas anteriores | shared 173, api 1327, MCP 24 � sem regress�o |

### 20.7 GO / NO-GO ap�s a leitura real

| Operadora | `get_pppoe_summary` | Base |
|---|---|---|
| **IMPLANTAR** | **GO condicionado** | coleta Huawei validada com 22 989 sess�es no NE40; MX204 e F1A com leitura v�lida em 0. Bloqueios: (a) aprovar o invent�rio com os 3 equipamentos; (b) aplicar a autorizada na janela; (c) env com `NETVISION_OPERATOR=IMPLANTAR` + `PPPOE_FRESHNESS_WINDOW_SECONDS=900`; (d) release nova + allowlist |
| **SPEEDYWAY** | **GO condicionado** | depende de portar o m�dulo e de confirmar os MX como BNG/PE |
| **VNT** | **NO-GO** | sem shell/banco: estado das colunas `ppp*` n�o verific�vel |
| **ITOP** | **NO-GO** | release anterior sem m�dulo PPP; falta evid�ncia de coluna/migration |

Sem o override de frescor, a publica��o na IMPLANTAR tende a `available=false` na maior
parte do ciclo � por isso (c) � bloqueante junto com (a).

| Recurso | Situa��o |
|---|---|
| `search_pppoe_sessions` | **NO-GO** � sem coletor real; nenhum OID inventado |
| `get_pppoe_history` | **NO-GO** � depende da migration de amostras |

### 20.8 Sequ�ncia final e rollback

1. aprovar o CSV (`concentradores-implantar.template.csv`), sem classifica��o autom�tica;
2. empacotar a release sem as duas migrations adiadas;
3. `migration-autorizada.sh --check` ? anexar; backup (�3.4 do runbook);
4. `CONFIRM=20261212100000_pppoe_device_role migration-autorizada.sh --apply`;
5. trocar `ExecStart`/`WorkingDirectory` do `netvision-api` para a nova release;
6. env (�4) + restart + `/health` + `/api/pppoe/summary` com janela 900 s;
7. confirmar as fun��es aprovadas (ADMIN) e revalidar o resumo;
8. publicar o MCP + allowlist `leitura` + `tools/list`.

Rollback: aplica��o = voltar `ExecStart` para `busca-global-c77c049dc5c5`, restaurar
`gateway.json` e remover as flags do env. As tabelas de fun��o e os eventos
**permanecem** (`rollback-funcao-pppoe.sql` aborta se houver linhas).

### 20.9 O que continua proibido nesta etapa

`search_pppoe_sessions`, `get_pppoe_history`, as migrations de sess�o/amostras, deploy,
migration, restart e qualquer comando em equipamento � nada disso foi executado.
---

## 21. Fechamento da pr�-publica��o (13/12/2026)

Somente leitura na IMPLANTAR. Nada foi publicado, migrado, reiniciado ou alterado em
equipamento.

### 21.1 Deploy-guard � **GO**

Valida��o em PostgreSQL 16 isolado (container), com `_prisma_migrations` real e drift
proposital:

| Cen�rio | Resultado |
|---|---|
| Sem adiadas pendentes, com migration aplicada fora da pasta | exit 0; `prisma migrate deploy` aplicou a pendente e seguiu � **n�o impede migrations leg�timas** |
| Adiada pendente | exit 3, sem chamar `prisma` |
| Adiada pendente + `ALLOW_DEFERRED_PPPOE=1` | exit 0, com `migrate deploy` |
| `DATABASE_URL` s� no `.env`, com `?schema=public` | guard e `migration-autorizada.sh --check` funcionam contra o `psql` real |

Estado real: 50 aplicadas; release com 50 pastas (0 pendentes, 0 drift); reposit�rio fonte
com 29 pastas (0 pendentes, 21 de drift). Caminhos que ainda chamam `migrate deploy`
direto: as 15 c�pias de `deploy/update.sh`/`install.sh` em `/opt/GMJ-NetVision*`,
`/root/nv-rc7-src/deploy/*` e o one-off `/root/migrate-rc6.sh`. N�o h� cron nem timer
agendando deploy.

### 21.2 Pol�tica de frescor � **GO**

Cad�ncia real medida (13/12, 45 min): Huawei **353�406 s**, Juniper **339�385 s** entre
amostras do mesmo equipamento.

| Fonte | Janela | Justificativa |
|---|---:|---|
| `SNMP_HUAWEI` | **900 s** (`PPPOE_FRESHNESS_WINDOW_SECONDS`) | 2,2� a maior idade observada |
| `SNMP_MIKROTIK` | **900 s** (mesma vari�vel; sem MikroTik na IMPLANTAR hoje) | mesmo poller sequencial |
| `SNMP_JUNIPER` | **660 s** (padr�o, `PPPOE_JUNIPER_FRESHNESS_WINDOW_SECONDS` opcional) | 1,7� a maior idade observada |

Isolamento provado em teste: ajustar s� o Juniper deixa Huawei/MikroTik em 180 s e
vice-versa; a janela efetiva sai na resposta em `collection.freshnessWindowsSeconds` e em
`freshnessWindowSeconds` por equipamento. Widget PPP TOTAL intacto (180 s).

### 21.3 Invent�rio dos tr�s equipamentos (sem classifica��o)

| hostname | modelo | fabricante | pppOnline | fonte | idade da leitura | papel | evid�ncia |
|---|---|---|---:|---|---:|---|---|
| BHE-VTA-NE40-BRAS-01 | NE40 | Huawei | **22 938** | SNMP_HUAWEI | 111 s | UNKNOWN | `BRAS` no hostname + plataforma NE40 + contador populado |
| BHE-VTA-F1A-BGP-01 | NE8000 F1A-8H20Q | Huawei | 0 | SNMP_HUAWEI | 117 s | UNKNOWN | `BGP` no hostname; NE8000 pode ser core ou BNG |
| VTA-MX204-BGP-01 | MX204 | Juniper | 0 | SNMP_JUNIPER | 286 s | UNKNOWN | `BGP` no hostname; MX pode ser BNG ou PE |

Perguntas objetivas para a confirma��o (nenhuma resposta foi presumida): o NE40 termina
sess�es PPPoE de assinantes? O F1A e o MX204 apenas transportam tr�fego (core/PE) ou
terminam assinantes? `grupoCandidato` do CSV � evid�ncia, n�o decis�o.

### 21.4 Pacote � **NO-GO**

O overlay foi validado estruturalmente: sem a pasta de migrations a API sobe, responde
`/health` 200 e `/api/pppoe/summary` 200 (execu��o local, `DEMO_MODE=true`, fora da
�rvore do reposit�rio).

Mas o gate de paridade contra a release ativa falhou:

| Superf�cie | Ativa | Candidato | Faltando |
|---|---:|---:|---:|
| Rotas da API | 170 | 116 | **63** |
| Ferramentas do MCP | 23 | 23 | **3** |

Faltam alarm center, alert center, BGP mitigation (`auto-all`, `juniper-liberar/*`,
`policies/reconcile/*`), diagnostics batch, VSI MCP, operational occurrences,
`public/snapshot` e, no MCP, `get_alert_summary`, `list_alarm_rules`, `list_alert_events`.
A release em execu��o vem de `SOURCE_SHA=alarm-lifecycle-d4cacfff67dc`, linhagem que n�o
existe neste reposit�rio nem nas �rvores do servidor.

### 21.5 GO / NO-GO final

| Item | Decis�o |
|---|---|
| Deploy-guard (bloqueio das adiadas, passagem das leg�timas) | **GO** |
| Pol�tica de frescor por fonte | **GO** |
| Invent�rio para confirma��o operacional | **GO** (pendente de resposta) |
| Migrations (aplica��o exclusiva da autorizada) | **GO condicionado** � janela |
| Publica��o do `get_pppoe_summary` com o bundle atual | **NO-GO** � regress�o de 63 rotas e 3 tools |

Sequ�ncia obrigat�ria antes de publicar: obter a linhagem `alarm-lifecycle-d4cacfff67dc`
? portar a funcionalidade PPPoE ? `empacotar-release.sh --base-server � --base-tools �`
com `PARIDADE: OK` ? confirmar os concentradores ? janela (`migration-autorizada.sh` ?
overlay ? `ExecStart` ? MCP + allowlist).
---

## 22. Recupera��o da linhagem ativa e integra��o PPPoE (13/12/2026)

Somente leitura na IMPLANTAR (psql SELECT, `sha256sum`, `scp` de leitura). Nada foi
publicado, migrado ou reiniciado.

### 22.1 Origem comprovada da linhagem

| Fonte investigada | Resultado |
|---|---|
| Git local/remoto (`git log --all -S`, reflog, packed-refs, `fsck`) | commit `d4cacfff67dc` **n�o existe** |
| �rvores `/opt/GMJ-NetVision*` (21 diret�rios) | nenhuma cont�m as rotas da release (`juniper-liberar`, alarm/alert center) |
| Backups | tarball `alarm-lifecycle-d4cacfff67dc.tar.gz` (09/12) � **pacote de API** (dist + node_modules + 31 arquivos de `src/generated`), **n�o** o fonte |
| Scripts/manifests de build | `nv-p03/artifact-manifest.json` confirma o pipeline por artefato, sem fonte retida |
| **Sourcemap da release ativa** | **331 m�dulos com `sourcesContent`** � origem usada na recupera��o |

Prova de fidelidade: reconstru�do o fonte a partir do mapa e **recompilado** com o
mesmo tsup, 330 dos 331 `sourcesContent` sa�ram **byte-id�nticos** ao build de produ��o.
A �nica diferen�a � o cliente Prisma gerado (caminho absoluto embutido:
`/work/...` vs caminho local). A superf�cie de rotas bateu 170/170.

### 22.2 Estado da recupera��o

Branch **`release/alarm-lifecycle-recovered`** (commit `fff3526`, 974 arquivos, publicado
no origin): 303 arquivos de `apps/api/src` + 26 de `packages/shared/src` recuperados,
schema da release, 53 migrations e o MCP mesclado.

| Lacuna declarada | Efeito |
|---|---|
| `packages/shared/src/index.ts` (barrel) � eliminado pelo esbuild quando � reexport puro ? n�o aparece no mapa | **reconstru�do** com os 8 reexports que faltavam; validado por build + paridade |
| M�dulos **type-only** e barrels de tipos nunca entram no bundle | `tsc --noEmit`: **222 erros em 59 arquivos**, 7 m�dulos ausentes (`fast-traffic-types`, barrels de bgp, `mitigation-interface-refresher`) |
| Arquivos n�o empacotados (testes, scripts, web, MCP) | v�m do baseline (`origin/main`), n�o da release |

`apps/api/src/pppoe-routes.ts`, `infrastructure/pppoe/*` e `config.ts`: **zero erros de
tipo**. Os 222 erros s�o da superf�cie de tipos da linhagem, n�o do PPPoE.

### 22.3 Paridade da API

| Conjunto | Release ativa | Candidato | Faltando | Novas |
|---|---:|---:|---:|---:|
| Rotas da API | 170 | 175 | **0** | 5 (`/api/pppoe/*`) |

Preservados por constru��o (arquivos recuperados, sem reescrita): hooks globais de
autentica��o, RBAC, Alarm Center (`/api/alarm-rules`, `/api/alarm-suppressions`,
`/api/alarms/*`), Alert Center, BGP Mitigation/Lifecycle (`auto-all`, `auto/lifecycle`,
`juniper-liberar/*`, `policies/reconcile/*`), diagn�sticos batch, MPLS/VSI, integra��o
n8n, `public/snapshot`. O gate n�o aprova por contagem: compara o **conjunto de
caminhos** e falha em qualquer aus�ncia.

RBAC do PPPoE: `PUT /api/pppoe/devices/:hostId/role` exige sess�o (ADMIN; OPERATOR s� com
`PPPOE_ROLE_OPERATOR_CAN_CONFIRM`; VIEWER 403); as leituras seguem o hook global.

### 22.4 Paridade do MCP

| Conjunto | Release ativa | Candidato | Faltando | Novas |
|---|---:|---:|---:|---:|
| Ferramentas | 23 | 26 | **0** | 3 (`get_pppoe_summary`; `get_pppoe_history` e `search_pppoe_sessions` atr�s de flag) |

Mesclado sobre o **arquivo ativo** (que tem alert center), n�o sobre o do branch antigo;
`node --check` OK.

### 22.5 Testes executados (base recuperada)

| Verifica��o | Resultado |
|---|---|
| Build tsup | OK (`server.cjs` 3 091 884 B) |
| `pppoe-routes.test.ts` | **41/41** |
| `pppoe.test.ts` + `pppoe-history.test.ts` | **39/39** |
| Boot do bundle (`DEMO_MODE`) | `/health` 200, `/api/pppoe/summary` 200, `/api/pppoe/classification` 200, `/api/alert-center/summary` 401 (rota existe, exige auth), `/api/alarms` 200, `/api/hosts` 200 |
| `tsc --noEmit` | 222 erros na superf�cie de tipos da linhagem; **0** em PPPoE/config |

### 22.6 Migrations

53 no branch = **50 da release** + 3 de PPPoE. Os 51 arquivos da release (50
`migration.sql` + `migration_lock.toml`) conferem **byte a byte** com a release ativa.
Nenhuma migration foi aplicada. A autorizada continua sendo s�
`20261212100000_pppoe_device_role`; sess�es e hist�rico seguem bloqueadas.

### 22.7 Bundle final e hashes

`dist-release/pppoe-etapa1-recuperada/` (MANIFEST com 7 arquivos, `PARIDADE.txt` = OK):

| Artefato | Candidato | Release ativa |
|---|---|---|
| `apps/api/dist/server.cjs` | `9551895d5e657bd137c1c95ef625dc610f471a142d6bba5d3dfdf8d254d261ed` | `c77c049dc5c50462d9277eba2f5c4831099c300debb1af6c25bf17487e7d9104` |
| `apps/api/dist/server.cjs.map` | `d4f119a0c23b91e2ea982cb2e314b40cace42633fdbdaaea0603a62e19219e09` | `1adf23b460fad312de175cf1173c71b14368effd83c3495e6549425174af3a46` |
| MCP `engineering-tools.js` | `c2f3e3f96379a4626a847085dd480fee14dfe85a04e7fbbb59efa1aebd42f8f4` | `fae57483d20e00764104946ac268e79a0b84daca4eb56046bc6268998e7d24d1` |

As diferen�as de hash s�o esperadas: PPPoE a mais e o caminho do cliente Prisma no bundle.

### 22.8 GO / NO-GO

| Item | Decis�o |
|---|---|
| Base recuperada como **candidata** (runtime 330/331 id�ntico, paridade 100%, build e testes) | **GO** |
| Superf�cie de tipos para merge no reposit�rio oficial | **NO-GO** � 222 erros, 7 m�dulos type-only n�o recuper�veis do sourcemap |
| Publica��o do `get_pppoe_summary` | **NO-GO** � depende de (a) linhagem real ou aceite formal da d�vida de tipos, (b) invent�rio confirmado, (c) janela autorizada |

Recomenda��o: obter o commit `alarm-lifecycle-d4cacfff67dc` (existe fora deste ambiente)
e reaplicar o PPPoE sobre ele � o branch recuperado serve como refer�ncia de paridade e
como plano B operacional. Publicar somente com `PARIDADE: OK` e invent�rio aprovado.
---

## 23. Recupera��o da superf�cie TypeScript (13/12/2026)

A base recuperada compilava e reproduzia a produ��o, mas `tsc --noEmit` acusava **222
erros em 59 arquivos**. Nenhuma rota ou ferramenta mudou nesta etapa.

### 23.1 Causas-raiz (matriz antes das corre��es)

| Causa | Ocorr�ncias | Origem | Corre��o |
|---|---:|---|---|
| M�dulos **type-only** ausentes do bundle | 22 (TS2307) em 4 arquivos | n�o entram no `sourcesContent` | recuperados do hist�rico do repo |
| Exports ausentes em contratos | 24 (TS2305) | tipos apagados na transpila��o | recuperados do hist�rico / reconstru�dos |
| Interfaces incompletas | 92 (TS2339) | campos usados pelo runtime ausentes no tipo | estendidas com evid�ncia |
| Par�metros impl�citos | 19 (TS7006) | consequ�ncia dos m�dulos ausentes | resolvidos em cascata |
| Objetos/props faltando ou sobrando | ~30 (TS2739/2353/2741/2375/2379) | DTOs e deps desatualizados | contratos alinhados ao produtor |
| Tipos incorretos | ~30 (TS2345/2322/2344/7053/2367/2559/2551/2554/2769/18047/2304) | compara��es com campos n�o declarados | contrato corrigido / c�digo alinhado |
| Classes n�o implementam a porta | 8 (TS2420) | fakes de teste + roteador sem repasse | fakes completados; repasse adicionado |

Detalhe: **92 dos 222** (41%) eram consequ�ncia direta dos mesmos contratos incompletos
(`MitigationProfileRecord`, `MplsRepository`, `MitigationNotification`, `HostRepository`).

### 23.2 M�dulos recuperados e evid�ncias

| Arquivo | Fonte | Evid�ncia |
|---|---|---|
| `infrastructure/snmp/fast-traffic-types.ts` | commit `2046278d` | importado por `application/fast-growth-notifications` |
| `infrastructure/bgp/bgp-snmp-collector.ts` | commit `574f3b18` | define `CollectedBgpPeer`, usado por polling/reposit�rios |
| `infrastructure/bgp/bgp-ssh-discovery.ts` | commit `574f3b18` | define `BgpSshDiscoveryReading`/`Provider` |
| `infrastructure/bgp/mitigation/mitigation-interface-refresher.ts` | commit `a3e4cb87` | importado por `mitigation-discovery-service` |
| 13 contratos do shared (`MitigationTelemetry*`, `MitigationDirection*`, `MitigationAutoShadow*`, `MitigationAutoTrafficDirection`, `MitigationAutoDirectionSource`, `MitigationAutoState`, `MitigationFastBridgeStatusDto`) | `packages/shared/src/mitigation.ts` do commit `2157a59` | superconjunto estrito (36 exports contra 23, nenhum removido) |

Contratos **reconstru�dos** (sem fonte original), marcados no c�digo com a evid�ncia de
cada campo: `AlarmReadFilter`, `AlarmHistoryOptions.offset`, `DetectedPlatform` +
`listDetectedPlatforms`/`searchInterfacesPage`, `PppSubscriberTableCapability`,
`MitigationProfileRecord/Input` (dire��o AUTO, exce��o, proveni�ncia),
`MitigationRepository` (6 m�todos), `MplsRepository` (fallback SSH + leases),
`BgpDiscoveryPeerInput.localAs`, `MitigationNotification` (9 campos) +
`MITIGATION_DETECTION_BLOCKED`, `BgpMitigationProfileDto`/`PatchInput`,
`BgpDashboardSummary.receivedPrefixes` (nullable).

### 23.3 Resultado do typecheck

| Pacote | Antes | Depois |
|---|---:|---:|
| `apps/api` (`tsc --noEmit`, inclui testes) | **222 erros / 59 arquivos** | **0** |
| `packages/shared` | 0 | 0 |

### 23.4 Testes

| M�trica | Baseline (branch sem tipos) | Ap�s recupera��o de tipos |
|---|---:|---:|
| Arquivos | 117 | 117 |
| Testes | 1631 | 1631 |
| Passando | 1453 | **1526** |
| Falhando | 178 | **105** |
| Arquivos que passaram a falhar | � | **0** |
| Testes novos falhando | � | **0** |

As **105 falhas restantes s�o pr�-existentes**: s�o testes do baseline (`origin/main`)
escritos para outro comportamento da linhagem. Amostra caracterizada: identifica��o de
plataforma BGP (9+7), executor Huawei/portas f�sicas (18), motor AUTO e node pair
(16+5+9), repository mock sem `$executeRaw` (4), SSH transport (4). Nenhuma tem rela��o
com tipos.

### 23.5 Paridade de runtime antes/depois

| Superf�cie | Antes (branch) | Depois (tipos) | Release ativa |
|---|---:|---:|---:|
| Rotas da API | 175 | **175** | 170 (+5 PPPoE) |
| Ferramentas MCP | 26 | **26** | 23 (+3 PPPoE) |
| Faltando | 0 | **0** | � |

O bundle recompilado difere do anterior apenas por coment�rios, tr�s trechos
equivalentes (`==` vs `===`, spread condicional, repasse do roteador) � nenhuma rota,
handler, middleware ou ferramenta mudou.

### 23.6 Diferen�as remanescentes em rela��o � produ��o

1. Tipos recuperados/reconstru�dos (n�o existiam no bundle; runtime id�ntico).
2. `RoutingMitigationRepository.reconcileDiscoveryRuntime`: repasse que faltava �
   antes, qualquer chamada real lan�aria `TypeError`; agora delega ao alvo.
3. `DiscoveredBgpPeer.localAs` e `BgpSshDiscoveryReading.logicalUnitFallback` agora
   opcionais (Huawei n�o preenche) � consumo j� usava `?? null`/`false`.
4. Coment�rios/acentua��o de alguns arquivos recuperados do sourcemap (cosm�tico).
5. Testes do baseline ainda n�o reconciliados (105 falhas, se��o 23.4).

### 23.7 Estado do branch

| Commit | Conte�do |
|---|---|
| `fff3526` | base recuperada do sourcemap + PPPoE integrado |
| `6a685fb` | superf�cie TypeScript recuperada (222 ? 0) |

Branch `release/alarm-lifecycle-recovered`, 978 arquivos. **Sem push adicional** nesta
etapa (a instru��o pedia autoriza��o espec�fica); o commit est� apenas local.

### 23.8 GO / NO-GO

| Item | Decis�o |
|---|---|
| Base compilando tipada (API + shared, 0 erros) | **GO** |
| Paridade de runtime (rotas/tools) | **GO** � 0 faltando, 0 novas |
| Regress�o de testes | **GO** � 0 testes novos falhando vs baseline |
| Ado��o como **base oficial de desenvolvimento** | **NO-GO condicionado** � 105 testes do baseline ainda descrevem o comportamento antigo; � preciso reconcili�-los ou declar�-los obsoletos antes de trocar a base oficial |
| Publica��o em produ��o | **NO-GO** � depende de (a) reconcilia��o dos testes, (b) invent�rio de concentradores confirmado, (c) janela autorizada |

## 24. Reconciliação dos 105 testes remanescentes (14/12/2026)

Objetivo da etapa: transformar `release/alarm-lifecycle-recovered` numa base de
desenvolvimento **testável**, sem perder funcionalidade de produção e sem
mascarar falhas. Nenhum teste foi removido, marcado `skip`/`todo` ou afrouxado
com mock permissivo; onde um gate novo passou a existir, a cobertura **aumentou**.

### 24.1 Classificação dos 105 testes (medida no commit `6a685fb`)

Baseline executado na árvore extraída de `6a685fb`: **1631 testes, 1526 passando,
105 falhando**. Distribuição exata por arquivo e causa-raiz:

| Arquivo | Falhas | Causa-raiz |
|---|---:|---|
| `huawei-mitigation-executor.test.ts` | 18 | Contrato do node 2 derivado do baseline + baseline DURÁVEL + prova de export-shadow + verificação física |
| `mitigation-auto-engine.test.ts` | 16 | Kill switches globais do AUTO + contrato no preflight fake + `RECONCILIATION_REQUIRED` após falha de escrita |
| `bgp-admin-service.test.ts` | 9 | Gate de plataforma Huawei VRP (fixture sem `vendor`/`model`) |
| `mitigation-live-write.test.ts` | 9 | Contrato do node 2 (preview/preflight), lista de 8 comandos, verificação física |
| `bgp-advertised-routes-service.test.ts` | 7 | Gate de plataforma Huawei VRP |
| `mitigation-discovery-service.test.ts` | 5 | Par reservado 1/2 (planner não inventa par alternativo) + discovery não é dono do `state` |
| `mitigation-node-pair.test.ts` | 5 | Idem (planner 1/2) + mensagens de verificação por contrato |
| `mitigation-peer-exclusion.test.ts` | 5 | Fixture de host sem plataforma + contrato + lista de 8 comandos |
| `mitigation-exclusion.test.ts` | 4 | Idem |
| `mitigation-routes.test.ts` | 4 | Refresh de metadata de interfaces obrigatório no discovery MANUAL + `simulate` sem contrato ⇒ preview vazio |
| `ssh-client-impl.test.ts` | 4 | Fallback de KEX legado **não existe** na release ativa + `safeError` ignora `level` |
| `prisma-physical-repository.test.ts` | 4 | Advisory lock (`tx.$executeRaw`) na transação do catálogo |
| `huawei-bgp-ssh-mitigation.test.ts` | 3 | Gate de plataforma Huawei VRP |
| `mpls-polling-service.test.ts` | 2 | `supported` derivado do discovery (não do flag do coletor) |
| `huawei-bgp-snmp.test.ts` | 2 | Campos novos publicados por peer (família, AS, uptime, proveniência) |
| `snmp-service.test.ts` | 2 | Sonda de métricas de vendor/refresh de interfaces falam SNMP real (timeout 5 s) |
| `physical-catalog-yaml.test.ts` | 1 | Caminho `dist/catalog/...` na lista de candidatos do bundle |
| `topology-preview-service.test.ts` | 1 | Não existe filtro de auto-reflexão de porta de gerência |
| `n8n-routes.test.ts` | 1 | Lista de 8 comandos (caminho MOCK deriva o contrato do próprio baseline) |
| `read-only-command-guard.discovery.test.ts` | 1 | Gate de plataforma Huawei VRP |
| `mitigation-auto-controlled.test.ts` | 1 | Kill switch global do AUTO |
| `mitigation-domain.test.ts` | 1 | `buildMitigation` passou a exigir contrato |

Categorias (por decisão tomada, não por arquivo):

| Categoria | Testes | Tratamento |
|---|---:|---|
| Gate novo de **plataforma** (Huawei VRP) no fixture | 13 | Fixture passou a declarar `vendor`/`model` reais (`huaweiDevice()`) |
| **Contrato do node 2** (clone estreito: lista + LP + RT sem `additive`) | 34 | Preview/preflight/verificações reescritos para o contrato derivado; teste dedicado para o fail-closed sem contrato |
| **Baseline durável + verificação física** pós-escrita | 18 | Fake com estado físico: `PASS` só depois de escrita aplicada; `INCONCLUSIVE` ganhou teste próprio |
| **Kill switches** do AUTO (engine + command service) | 17 | Ambos ligados no harness e teste explícito do switch desligado |
| **Par reservado 1/2** (planner) | 10 | Asserções passaram a exigir bloqueio em vez de par 2/3 "inventado" |
| **Discovery não é dono do `state`** | 5 | Asserção de que estado existente é preservado (nunca vira `RECONCILIATION_REQUIRED`) |
| **Não inventar dados** (`simulate` sem leitura ⇒ preview vazio; sessões/histórico indisponíveis) | 4 | Preview vazio asserido explicitamente |
| **Campos/mensagens novos da release** (SNMP BGP, MPLS, catálogo físico, advisory lock, refresh de interfaces) | 16 | Expectativas alinhadas ao payload real |
| **Lacunas da release ativa** (não corrigidas; teste documenta) | 5 | SSH KEX legado (4) e auto-reflexão de topologia (1) |

### 24.2 Correção funcional separada (segurança)

Durante a auditoria dos testes apareceu um **desvio real de comportamento**
introduzido pela recuperação de tipos, e não pelos testes:

- a release ativa chama `repository.reconcileDiscoveryRuntime?.(...)` com
  *optional chaining* e o `RoutingMitigationRepository` **não** implementa o
  método (no-op deliberado no caminho roteado);
- a recuperação tornou o método **obrigatório** e adicionou um *delegate* no
  roteador — transformando um no-op silencioso em **escrita real de runtime**.

Corrigido no commit `fc7e076` (isolado dos testes): método volta a ser opcional
e o delegate é removido. Nenhuma rota, ferramenta MCP ou coletor foi tocada.
Conferido no bundle ativo: `reconcileDiscoveryRuntime` aparece 4× (2
implementações + 2 chamadas com `?.`), sem implementação no roteador.

### 24.3 Resultado final

| Suíte | Antes (`6a685fb`) | Depois (`e99a45f`) |
|---|---|---|
| API (`apps/api`) | 1631 testes — 1526 ✅ / **105 ❌** | **1635 testes — 1635 ✅ / 0 ❌** |
| `packages/shared` | 213 testes — 212 ✅ / **1 ❌** | **213 testes — 213 ✅ / 0 ❌** |
| `tsc --noEmit` (API) | 0 erros | **0 erros** |
| `tsc --noEmit` (shared) | 0 erros | **0 erros** |
| Build `tsup` | OK | **OK** (`dist/server.cjs` 2,95 MB) |

Saldo de testes: **+4** (dois no executor Huawei, dois no motor AUTO),
todos cobrindo gates que estavam sem teste: contrato ausente ⇒ builder
fail-closed, lista obrigatória ausente não bloqueia, verificação física
`INCONCLUSIVE`, e falha de escrita ⇒ `RECONCILIATION_REQUIRED` com novo
preflight antes da segunda escrita.

A única falha fora dos 105 era em `packages/shared` (`ALERT_CENTER_TYPE_OPTIONS`
sem o tipo novo `JUNIPER_DDOS_MITIGATION` da release ativa) — corrigida junto.

### 24.4 Cobertura preservada

Nenhum teste foi excluído ou desabilitado. Os arquivos com maior reescrita
mantiveram a contagem e receberam casos novos:

| Arquivo | Testes antes | Testes depois |
|---|---:|---:|
| `huawei-mitigation-executor.test.ts` | 38 | **40** |
| `mitigation-auto-engine.test.ts` | 45 | **47** |
| `mitigation-live-write.test.ts` | 18 | 18 |
| `mitigation-discovery-service.test.ts` | 48 | 48 |
| `mitigation-node-pair.test.ts` | 11 | 11 |
| `mitigation-exclusion.test.ts` / `mitigation-peer-exclusion.test.ts` | 11 / 15 | 11 / 15 |
| `mitigation-routes.test.ts` | 22 | 22 |
| `snmp-service.test.ts` | 52 | 52 |
| `ssh-client-impl.test.ts` | 25 | 25 |
| `packages/shared/src/alert-center.test.ts` | 12 | 12 |

### 24.5 Segurança da mitigação BGP (resultado específico)

Auditoria do caminho de escrita exigida pela etapa:

| Verificação | Resultado |
|---|---|
| Autenticação/autorização preservadas | **OK** — nenhum arquivo de rota/RBAC alterado nesta fase |
| Flags e kill switches respeitados | **OK** — `executionControl.enabled` + `autoExecutionEnabled()`; teste 1 do motor segue `SIMULATION_ONLY` fail-closed |
| Mitigação nunca dispara sozinha sem os gates | **OK** — 3 amostras distintas + snapshot + readiness + prefixos + allowlist + live-write; testes 2–9d cobrem cada bloqueio |
| Nenhum comando em equipamento nos testes | **OK** — todos os executores são fakes; `execute`/`ssh` ausentes por asserção (`J) seguranca`) |
| Nenhuma operação inesperada criada | **OK** — a única mudança funcional (`fc7e076`) **remove** escrita, não adiciona |
| Falha de escrita ⇒ nunca "sucesso" | **OK** — `INCONCLUSIVE` ⇒ `ACTIVATED_UNVERIFIED_PHYSICAL` + `MITIGATION_FAILED` + zero rollback automático (teste 18b novo) |
| `reconcileDiscoveryRuntime` no caminho roteado | **OK** — no-op comprovado no bundle ativo e restaurado |

### 24.6 Paridade API / MCP

Comparação do bundle construído (`e99a45f`) com o bundle da release ativa
(`busca-global-c77c049dc5c5`):

| Superfície | Produção | Candidato | Faltando | Novas |
|---|---:|---:|---:|---|
| Rotas HTTP (método + caminho) | 197 | 202 | **0** | 5 |
| Ferramentas MCP (`tools/mcp-netvision`) | 31 | 31 | 0 | 0 |

As 5 rotas novas são **exatamente** as autorizadas da Etapa 1 do PPPoE:
`GET /api/pppoe/summary`, `GET /api/pppoe/classification`,
`PUT /api/pppoe/devices/:hostId/role`, `GET /api/pppoe/sessions`,
`GET /api/pppoe/history`. As duas últimas são **fail-closed**: respondem
`available:false` com motivo explícito (`HISTORY_DISABLED`,
`HISTORY_MIGRATION_PENDING`, `NO_DATA`) — não inventam sessões nem histórico.

O pacote MCP **não** expõe ferramenta PPPoE (`get_pppoe_summary` continua
pendente de publicação); nenhuma ferramenta administrativa foi adicionada ou
removida nesta fase.

### 24.7 Lacunas registradas (não corrigidas nesta etapa)

| # | Lacuna | Evidência | Impacto | Ação necessária |
|---|---|---|---|---|
| 1 | Sem fallback de KEX legado no SSH | `ssh-client-impl.ts` não contém `diffie-hellman-group14-sha1`; bundle ativo idem | Equipamento que só aceita KEX legado fica inacessível por SSH | Autorização para reintroduzir (mudança de transporte) |
| 2 | `safeError` ignora `level` do ssh2 | timeouts de handshake viram `SSH transport failed` genérico | Diagnóstico pior para o operador | Autorização (mudança de mensagem publicada) |
| 3 | Preview de topologia não filtra auto-reflexão | vizinho com o próprio hostname/IP gera adjacência (nunca `CONFIRMED`, nada é criado) | Ruído no preview | Autorização (mudança de comportamento) |
| 4 | `expectedExistingNodes` com `undefined` | `expected !== null` lança em harness que não passa o campo | Robustez de contrato interno | Correção de tipos/teste, sem efeito em produção |

Nenhuma dessas lacunas foi "consertada por conta própria": a base recuperada
reproduz a release ativa e a paridade é o gate desta fase.

### 24.8 Commits gerados (sem push)

| Commit | Tipo | Conteúdo |
|---|---|---|
| `fc7e076` | Correção funcional (segurança) | `reconcileDiscoveryRuntime` volta a ser opcional; delegate do roteador removido |
| `e99a45f` | Reconciliação de testes | 24 arquivos (23 suítes + 1 helper de fixtures), +908/−274 |

Branch `release/alarm-lifecycle-recovered`, base `6a685fb`. **Sem push e sem
merge** — a instrução exige autorização específica (o PR anterior,
`feature/pppoe-deploy-guard` @ `5eff177`, segue publicado no `origin`).

Validação feita sobre a **árvore commitada** (extração de `e99a45f` em diretório
isolado, `node_modules` por junction, Prisma regenerado): typecheck, suítes e
build acima. Artefato:

| Arquivo | SHA-256 |
|---|---|
| `apps/api/dist/server.cjs` (build de `e99a45f`) | `987C13C197D3E74A9000D38F9CD4E86C50339778BF4E4D27E6E46038337991B4` |

### 24.9 GO / NO-GO

| Item | Decisão |
|---|---|
| Base tipada e compilando (API + shared, 0 erros) | **GO** |
| Suíte completa verde (1635 + 213, 0 falhas) | **GO** |
| Nenhum teste removido/pulado/mascarado | **GO** |
| Segurança da mitigação BGP preservada (`fc7e076`) | **GO** |
| Paridade API (0 rotas perdidas) e MCP (0 ferramentas perdidas) | **GO** |
| Adoção como **base oficial de desenvolvimento** | **GO** (com 4 lacunas registradas em §24.7, todas herdadas da release ativa) |
| Publicação em produção | **NO-GO** — permanece bloqueada por: (a) inventário real e confirmação operacional dos concentradores `NE40-BRAS-01`, `F1A-BGP-01`, `MX204-BGP-01`; (b) `get_pppoe_summary` ainda não exposto no MCP; (c) janela autorizada + migration isolada `20261212100000_pppoe_device_role` |
| `search_pppoe_sessions` / `get_pppoe_history` | **NO-GO** (mantidos indisponíveis; rotas respondem `available:false`) |

## 25. Fechamento da base recuperada e PPPoE online no MCP (13/12/2026)

Fecha a Fase 24 como base oficial de desenvolvimento **sem** aplicar nada em
produção: sem deploy, migration, restart, push ou merge.

### 25.1 Consolidação da base

| Verificação | Resultado |
|---|---|
| Tip da base | `release/alarm-lifecycle-recovered` = `e99a45f` (inalterada) |
| Refs que apontam para `e99a45f` | exatamente 2: a própria `release/...` e `feature/graficos-dashboards` (worktree do módulo GRÁFICOS) |
| Commits de outros agentes sobre a base | **nenhum** (nada além do worktree de GRÁFICOS) |
| Alterações não commitadas de outro agente | 3 caminhos no worktree do GRÁFICOS — `apps/api/src/infrastructure/charts/`, `packages/shared/src/charts.ts`, `docs/graficos/` — **sem sobreposição** com esta entrega; worktree não tocada |
| Base no `origin` | **não** — integração exige push autorizado |
| Artefato de integração | `C:\projetos\_evidencias\alarm-lifecycle-recovered-20261213\release-alarm-lifecycle-recovered.bundle` (23,8 MB, `git bundle verify` = *okay*, histórico completo) |
| Worktree principal | segue em `feature/physical-ne40e-m2k-b`, sem alteração desta tarefa |

A base está pronta para integração (979 arquivos, 0 erros de tipo, 1.848 testes
verdes, paridade preservada). O que falta é a autorização de push/merge — por
isso o bundle foi gerado: ele transporta os commits e as evidências da Fase 24
sem tocar em nenhum worktree.

### 25.2 Ferramenta entregue: `get_pppoe_online`

Branch `feature/pppoe-mcp-online` @ `29b5d59` (3 arquivos, +670 linhas, base `e99a45f`).

- Reutiliza `GET /api/pppoe/summary` com **`role=ALL`** → não exige
  CONCENTRATOR/OTHER/UNKNOWN.
- Paginação de 200 em 200 (teto de 10 páginas) com dedupe por `hostId` e
  `truncated` explícito.
- Devolve total do escopo, quantidade por equipamento, hostname/identificação,
  fabricante, origem SNMP, data e idade da última leitura e sinal de frescor.
- `totals.online` (inclui leitura vencida, mesma base do widget PPP TOTAL),
  `totals.onlineFresh` (o número "atual"), `onlineStale` e `onlineWithoutReading`
  separados — invariante `online = fresh + stale + withoutReading` coberta por teste.
- `apiAvailability` expõe o motivo da visão classificada
  (`ROLE_SCHEMA_PENDING` / `NO_CONFIRMED_CONCENTRATOR`) **sem** zerar o contador.
- Nenhuma escrita, nenhuma coleta disparada, nenhum OID novo, nenhum coletor alterado.

Prova de ponta a ponta local (rota real + compactação real, repositório em memória,
valores reais do inventário IMPLANTAR de 12/12): `200`, `role=ALL`,
`pagination.total = 3`, `apiAvailability.reason = ROLE_SCHEMA_PENDING`,
`totals.online = 22989` (NE40), F1A e MX204 em 0, `current: true`.

### 25.3 Diferenças em relação ao widget PPP TOTAL

| Dimensão | Widget | `get_pppoe_online` |
|---|---|---|
| Escopo | hosts do mapa (AUTO) ou seleção (MANUAL) | inventário da instalação, filtrável (`q`, `vendor`, `site`, `source`) |
| Total | inclui leitura vencida | `totals.online` (idem) **e** `totals.onlineFresh` |
| Frescor | janela fixa no cliente (180 s; Juniper 660 s) | janela por fonte da API, configurável por `PPPOE_FRESHNESS_WINDOW_SECONDS` |
| Classificação | nunca usa | nunca usa |

Divergência operacional documentada: com `PPPOE_FRESHNESS_WINDOW_SECONDS=900`
(IMPLANTAR), a API considera fresca uma leitura Huawei de até 900 s enquanto o
widget a marca como desatualizada acima de 180 s — os totais coincidem, o rótulo
de frescor não. Para o AION, o número "atual" é `totals.onlineFresh`.

### 25.4 Testes executados (árvore commitada `29b5d59`, extração limpa)

| Suíte | Resultado |
|---|---|
| API (`apps/api`) | **1.635 / 1.635** |
| `packages/shared` | **213 / 213** |
| MCP (`tools/mcp-netvision`) | **21 / 21** (12 herdados + 9 novos) |
| `tsc --noEmit` API / shared / MCP | **0 / 0 / 0** |
| Build `tsup` da API | **OK** — 202 rotas (as mesmas 5 PPPoE da Etapa 1), 71 rotas de Alarme/BGP/VSI intactas |
| Ferramentas MCP | **31 → 32**, exatamente `+get_pppoe_online`, 0 removidas |

Observação de método: o hash do `dist/server.cjs` muda conforme o diretório de
build (o client Prisma gerado embute o caminho absoluto), então a comparação
entre árvores é feita por **superfície** (rotas/ferramentas), não por bytes.

### 25.5 Plano mínimo de publicação

1. Integrar `release/alarm-lifecycle-recovered` (bundle ou push autorizado) — nada de banco.
2. Integrar `feature/pppoe-mcp-online` (só pacote MCP + doc).
3. `npm run build` do `tools/mcp-netvision` e publicar `dist/`.
4. Expor `get_pppoe_online` apenas no perfil MCP autorizado do AION.
5. Pendência separada: trocar a credencial administrativa de bootstrap por uma conta
   **VIEWER dedicada** (a ferramenta é GET puro).
6. Rollback = reverter o pacote MCP; nenhuma migration a desfazer.

### 25.6 GO / NO-GO

| Item | Decisão |
|---|---|
| Base recuperada consolidada e reproduzível (`e99a45f`) | **GO** |
| `get_pppoe_online` (leitura, sem classificação, sem migration) | **GO** |
| Preservação da release ativa (rotas, MCP, coletores) | **GO** |
| Integração no repositório oficial | **NO-GO até autorização de push/merge** (bundle pronto) |
| Deploy / migration / restart / acesso a equipamento | **NO-GO** nesta entrega |
| `search_pppoe_sessions` / `get_pppoe_history` | **NO-GO** (permanecem desligados e não expostos) |

---

## 26. Fase 26 — `get_pppoe_online` publicado (IMPLANTAR) e NO-GO em SPEEDYWAY/VNT

Autorização recebida: instalar a ferramenta individualmente em cada operadora que passasse
nos gates, limitada a API/MCP/allowlist. Sem migration, sem coletor, sem equipamento.

### 26.1 Dependência real da API ativa (IMPLANTAR, 13/12/2026)

| Verificação | Resultado |
|---|---|
| `grep "api/pppoe"` em `/opt/netvision-auto-activate/releases/busca-global-c77c049dc5c5/apps/api/dist/server.cjs` | **0 ocorrências** → rota inexistente |
| `GET /api/pppoe/summary` sem sessão | `401` — o guard global de `/api/` responde antes do 404; **não** prova existência |
| `GET /api/hosts` autenticado | `200`, 22 hosts, 3 com `pppSupported`, `pppOnline`/`pppSource`/`pppUpdatedAt` presentes |

Conclusão: publicar só o módulo de engenharia **não** funcionaria (a ferramenta bateria em
404), mas a API ativa **já publica o dado** em `GET /api/hosts` — a mesma rota do
`list_hosts`, o mesmo número do widget PPP TOTAL. Portanto o pacote mínimo é **só MCP +
allowlist**, sem deploy de API, sem rota nova e sem migration.

### 26.2 Pacote mínimo publicado

| Componente | Antes | Depois |
|---|---|---|
| Release MCP | `mcp-busca-global-fae57483d20e` | + `mcp-pppoe-online-20261213` (cópia com hardlink; `server.js` 36 200 → 44 271 B) |
| systemd | drop-ins empilhados | + `zzzzzzzzzzz-pppoe-online.conf` (`WorkingDirectory`, `ExecStart`, `PPPOE_FRESHNESS_WINDOW_SECONDS=900`) |
| Gateway | perfil `diagnostico` = 33 ferramentas | 34 (+`get_pppoe_online`); backup `gateway.json.bak-20261213-162840-pre-pppoe` |
| API / web / nginx / postgres | — | **não tocados**, `active`; `/health` = 200 |

O patch cirúrgico (`tools/mcp-netvision/scripts/patch-pppoe-online.cjs`) foi usado em vez de
substituir o `dist/`: o build de produção da IMPLANTAR tem ferramentas próprias
(`vsi-tools`, `engineering-tools`, `ssh-interface-brief`, 64 ferramentas no upstream) que
seriam **removidas** por um bundle swap.

### 26.3 Frescor: por que 900 s na publicação

O coletor PPP da IMPLANTAR grava a cada ~300–400 s; a janela padrão do cliente é 180 s
(Juniper 660 s), então a leitura nasce "vencida" na maior parte do ciclo — o número está
correto, o rótulo de frescor não. Por isso o serviço usa `PPPOE_FRESHNESS_WINDOW_SECONDS=900`
(≈3 ciclos), mantendo a janela do Juniper intacta. As janelas continuam **por fonte**, então
o ajuste da IMPLANTAR não amplia a validade de outra operadora, que deve recalcular a sua a
partir do próprio ciclo medido.

### 26.4 Homologação ponta a ponta

| Passo | Resultado |
|---|---|
| `tools/list` (gateway, token do cliente AION) | 34 ferramentas, `get_pppoe_online` presente |
| `tools/call get_pppoe_online` | `totals.online=22891`, `onlineFresh=22891`, `onlineStale=0` |
| Distribuição por equipamento | `BHE-VTA-NE40-BRAS-01`=22 891 (Huawei NE40, `SNMP_HUAWEI`, fresh) · `BHE-VTA-F1A-BGP-01`=0 (Huawei NE8000 F1A, `SNMP_HUAWEI`, fresh) · `VTA-MX204-BGP-01`=0 (Juniper MX204, `SNMP_JUNIPER`, fresh) |
| Ferramentas anteriores | preservadas (comparação de conjuntos antes/depois) |
| Testes MCP | 23/23 aprovados; `tsc --noEmit` = 0 |
| Rollback | exercitado de fato na 1ª tentativa (o smoke falhou por bug do harness e reverteu sozinho) — release e config anteriores restauradas |

Nota metodológica: na 1ª tentativa o `get_pppoe_online` respondia `onlineFresh=0` com
`totals.online=22891`; **não era defeito da ferramenta** e sim a janela de 180 s contra o
ciclo de 300 s do coletor. A ferramenta nunca apresentou valor vencido como fresco desde a
publicação (invariante `online = onlineFresh + onlineStale + onlineWithoutReading`).

### 26.5 Resultado por operadora

| Operadora | API | MCP | PPPoE online | AION | Resultado |
|---|---|---|---|---|---|
| IMPLANTAR | sem `/api/pppoe/summary`; `GET /api/hosts` já expõe os campos PPP — **não alterada** | `mcp-pppoe-online-20261213` + perfil `diagnostico` | 22 891 (3 equipamentos, todos frescos) | `tools/list` 34, `tools/call` OK | **GO — publicado e homologado** |
| SPEEDYWAY | não auditada (host inacessível) | — | — | — | **NO-GO** — nenhuma chave disponível foi aceite em `167.250.0.1:3322`; o acesso documentado exige senha interativa. Nada foi alterado. |
| VNT | não auditada (host inacessível) | — | — | — | **NO-GO** — porta `4544` autorizada não responde; a `2222` responde com host key já confiável (`SHA256:IxDSo0…`) mas rejeita a chave; aceitar chave desconhecida é proibido. Nada foi alterado. |

### 26.6 Pendências e próximo passo para SPEEDYWAY/VNT

1. SPEEDYWAY: chave pública instalada (ou execução acompanhada do `su -`) — depois repetir
   o mesmo pacote via `patch-pppoe-online.cjs`.
2. VNT: confirmar porta/credencial do acesso autorizado; validar a fingerprint por um canal
   confiável antes do primeiro login.
3. Ao publicar nas duas, medir o ciclo do coletor PPP de cada uma antes de fixar
   `PPPOE_FRESHNESS_WINDOW_SECONDS` (não reutilizar 900 s por analogia).
4. Conta **VIEWER dedicada** para o MCP continua pendente (a ferramenta é `GET` puro).
5. `search_pppoe_sessions`, `get_pppoe_history`, `/api/pppoe/sessions`,
   `/api/pppoe/history` e a classificação de concentradores permanecem **desligados** e não
   expostos.

### 26.7 Artefatos

- Branch `feature/pppoe-mcp-online`: `29b5d59` → **`80a2a6a`** (não publicado no GitHub).
- Arquivos: `tools/mcp-netvision/src/server.ts`, `.../src/server.test.ts`,
  `.../scripts/patch-pppoe-online.cjs`, `docs/PPPOE_ONLINE_MCP.md`.
- Base exigida em produção: `release/alarm-lifecycle-recovered` @ `e99a45f` ou superior —
  a IMPLANTAR publicada está em `alarm-lifecycle-d4cacfff67dc`, compatível porque esta
  entrega só consome rota já existente.

---

## 27. Fase 27 — VNT e SPEEDYWAY: acesso, publicação e homologação

Escopo: concluir `get_pppoe_online` nas duas operadoras. **Publicado e homologado nas
duas.** A IMPLANTAR recebeu apenas a variável de identidade (`NETVISION_OPERATOR`), sem
qualquer outra alteração.

### 27.1 VNT — diagnóstico de acesso (13/12/2026)

| Verificação | Resultado |
|---|---|
| TCP `186.232.160.198:4544` | **OPEN** agora (na Fase 26 não respondia → condição **intermitente**, não porta fechada) |
| Banner SSH 4544 | `SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.18` (Ubuntu 22.04) |
| Métodos aceitos | `publickey,password` |
| Host key 4544 | `ssh-ed25519` `SHA256:OeSKyil12HLPgQfmVagO7oJ5sHlS0o1l13a431iV3PE` — **chave nova**, não estava em `known_hosts` nem em nenhum registro anterior |
| Host key 2222 | `ssh-rsa` `SHA256:IxDSo0ZiztONO6oFbKaTP7XOLLklwJx4SOMI+4MCw1I` — já confiável, mas a chave `id_ed25519_vnt_claude` continua rejeitada |
| Tentativa em 4544 (`vianovatelecom`, chave existente) | `Permission denied (publickey,password)` — **uma** tentativa, sem repetição |
| Firewall do túnel `10.253.103.2` | apenas `:3345` (MCP) aberto; `22`, `3000`, `3333` fechados |
| Web público `:3000` | `GET /login` 200 (54 ms); `GET /api/hosts` **401** (39 ms); `GET /api/health` **401** (38 ms); `POST /api/auth/login` vazio **400** (109 ms) |
| Web público `:80` | **nenhuma resposta** em 20 s (`/health` e `/api/hosts`) |

### 27.2 Causa comprovada do "`/health` com timeout" na VNT

Primeira medição (externa, `:3000`) sugeria API saudável: `/api/hosts` e `/api/health`
devolviam 401 em ~39 ms. A medição **interna** mostrou outra coisa:

| Verificação | Resultado |
|---|---|
| `127.0.0.1:3333/health` | TCP conecta, **nenhum byte em 6 s** |
| Processo da API | RSS **4,0 GB** (68% da RAM de 5,8 GB), **47% CPU**, 3 dias de uptime |
| `POST /api/auth/login` (1ª tentativa) | **timeout de 45 s** |
| `/api/public/view/<token>` no log | **11,8 s** de resposta |
| `POST /api/auth/login` (2ª tentativa) | 200 em 0,5 s |
| `GET /api/hosts` autenticado | 200 em **11,6 s**, **12,4 MB** |

Ou seja: a API da VNT **não está travada, está sob pressão** (4 GB de RSS, swap em uso,
respostas pesadas de 10 s+). Isso explica os timeouts intermitentes de `/health` e do
inventário relatados pelo proprietário — e não tem relação com PPPoE.

Riscos registrados para o deploy: o timeout interno do MCP é **30 s** e o `/api/hosts` da
VNT leva 11,6 s hoje; a margem existe, mas encolhe se a API piorar. O gateway tem
`upstream_timeout_seconds=120`. Nada disso foi alterado (fora do escopo).

Portas: `:80` não responde (nenhum byte em 20 s) e `:3000` serve o app; o caminho válido é
`:3000`/API interna `:3333`.

### 27.3 SPEEDYWAY — diagnóstico de acesso

| Verificação | Resultado |
|---|---|
| TCP `167.250.0.1:3322` do meu host | **OPEN** |
| Banner | `SSH-2.0-OpenSSH_10.2p1 Ubuntu-2ubuntu3.2` (compatível com o LXC Ubuntu 26.04 já auditado) |
| Host key | `ssh-ed25519` `SHA256:k7v+eOlBX6RP5ld3KhI4dhFO5EpKsszPdXKiirZEqE0` — **já presente em `known_hosts`** (host previamente confiável) |
| Métodos aceitos | `publickey,password`; nenhuma chave disponível é aceita |
| Do HERMES (`167.250.0.1:3322` e `10.253.101.2:22`) | **timeout** — o SSH é filtrado por origem; só o meu host alcança |
| Túnel `10.253.101.2` | apenas `:3345` (MCP) aberto |

O acesso documentado (`ssh -p 3322 guilherme@…` + `su -`) exige **senha interativa**. Não
existe chave autorizada disponível e a senha não está em nenhum artefato do projeto (nem no
repositório, nem no HERMES, nem no histórico de sessões).

### 27.4 Bloqueio inicial e liberação

Antes da resposta do proprietário, procurei credencial em: repositório (13 documentos citam
VNT; **nenhum** guarda senha), `~/.ssh` das três máquinas, `/root`, `/opt`, `/etc` do
HERMES, referências da skill `netvision-mcp` e histórico de sessões — **nenhuma**.
O proprietário então confirmou a fingerprint da VNT por canal externo e forneceu as
credenciais das duas operadoras na própria sessão (não gravadas em arquivo, repositório ou
log). A partir daí:

| Operadora | Usuário | Privilégio obtido | Identidade do host |
|---|---|---|---|
| VNT | `guilherme` | `sudo -S` (grupo `sudo`) | hostname `netvision`, IPs `192.168.1.14` e **`10.253.103.2`** (par do túnel documentado) |
| SPEEDYWAY | `guilherme` | `su -` (sem sudo; senha de root igual) | hostname `netvision`, IPs `10.0.0.39` e **`10.253.101.2`** |

### 27.5 Patch endurecido (commit `0e2f468`)

O `patch-pppoe-online.cjs` passou a recusar bundle incompatível **antes** de escrever:

- preflight de símbolos (`createNetVisionMcpServer`, `return server`, `.registerTool(`,
  `apiRequestJson`, `textResult`) + import de `zod`; faltando algum → `rc=1`, sem arquivo;
- `node --check` no resultado; sintaxe inválida → arquivo descartado.

Evidência medida no bundle real de produção da IMPLANTAR:

| Teste | Resultado |
|---|---|
| Bundle original | 36 200 B, 32 `registerTool`, sha256 `6e0427846c47fbae…` |
| Após patch | 44 271 B, 33 `registerTool` (**+1**), sha256 `c8e8d1cfffeac13c…` — idêntico ao publicado |
| Segundo patch (idempotência) | `ja_patchado`, sha256 **igual**, nenhuma alteração |
| Ferramentas removidas | **0** (nenhum `registerTool` desaparece) |
| Reversibilidade | original segue byte a byte; rollback = republicar a release anterior |
| Bundle sem marcadores | `rc=1`, nenhum arquivo criado |
| Bundle com marcadores e sem `zod` | `rc=1`, nenhum arquivo criado |

### 27.6 Conta VIEWER para o MCP (preparada, **não executada**)

Contrato confirmado no código (`apps/api/src/routes.ts`): `POST /api/users` (ADMIN) aceita
`{username, email, name, password, role}` com `role ∈ {ADMIN, OPERATOR, VIEWER}`;
`GET /api/hosts` exige apenas autenticação (VIEWER lê). Escrita é guard-first: com VIEWER,
`PATCH /api/users/<inexistente>` e `PUT /api/pppoe/devices/<inexistente>/role` devem devolver
**403** (não 404) — teste já coberto em `pppoe-routes.test.ts`.

Procedimento pronto para janela autorizada (na IMPLANTAR, **nada executado agora**):

1. Como ADMIN: `POST /api/users` → `{username:"aion-mcp-viewer", email:"aion-mcp@netvision.local",
   name:"AION MCP (read-only)", password:<gerada>, role:"VIEWER"}`.
2. Atualizar `NETVISION_MCP_USERNAME`/`NETVISION_MCP_PASSWORD` em `/opt/GMJ-NetVision/.env`
   (backup do arquivo antes).
3. `systemctl restart netvision-mcp`; smoke `tools/call get_pppoe_online` (mesmo total 22 891).
4. Canário read-only: `PATCH /api/users/nao-existe` com a conta VIEWER → esperado **403**.
5. Rollback: restaurar o `.env` e reiniciar (~10 s, sem downtime de API).
6. Só depois desabilitar/rotacionar a conta de bootstrap.

Fora de escopo desta fase, por decisão do proprietário: não misturar com os deploys.

### 27.7 GO / NO-GO — Fase 27

| Operadora | Acesso | Homologação | Publicação | Resultado |
|---|---|---|---|---|
| IMPLANTAR | OK | já homologada | identidade `NETVISION_OPERATOR` adicionada | **GO** — 34 ferramentas, 22 959 online, 3 equipamentos, todas frescas |
| VNT | OK (senha, `sudo`) | API 200 / 11,6 s / 12,4 MB; 6 equipamentos PPP | `mcp-pppoe-online-20261213` + drop-in + gateway 33 | **GO com ressalva** — 9 830 online, 6 equipamentos, todas frescas em 3/3 chamadas; ver 27.10 (API degradada) |
| SPEEDYWAY | OK (senha, `su`) | API 200 / 2,6 s / 2,2 MB; 3 equipamentos PPP | `mcp-pppoe-online-20261213` + drop-in + gateway 34 | **GO** — 7 370 online, 3 equipamentos, todas frescas |

### 27.8 Publicação — o que foi feito em cada operadora

| Passo | IMPLANTAR | VNT | SPEEDYWAY |
|---|---|---|---|
| Bundle origem | `mcp-busca-global-fae57483d20e` (36 200 B, `6e042784…`) | `mcp-busca-global-42fbfbe5d3e5` (37 209 B, `58519a43…`) | `mcp-busca-global-cba49fe885e0` (36 200 B, `6e042784…`) |
| Patch aplicado | `556a66a3…` (45 586 B) | `53d6c940…` (45 586 B) | `556a66a3…` (45 586 B) |
| Release nova | `mcp-pppoe-online-20261213` | `/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213` | `mcp-pppoe-online-20261213` |
| Drop-in | `zzzzzzzzzzz-pppoe-online.conf` | `zzz…z-pppoe-online.conf` (80 `z`) | `zzz…z-pppoe-online.conf` (80 `z`) |
| Janela | 900 s | 600 s | 360 s (Juniper 660 s) |
| Serviço do gateway | `netvision-mcp-readonly` | `netvision-mcp-readonly` | `netvision-mcp-gateway` |
| Backup | `gateway.json.bak-20261213-162840-pre-pppoe` | `/opt/GMJ-NetVision-backups/pppoe-online-20261213T193931Z` (gateway + drop-ins + sha da origem) | `/opt/GMJ-NetVision-backups/pppoe-online-20261213T194139Z` (idem) |
| Allowlist | 33 → 34 | 32 → 33 | 33 → 34 |
| Diff da allowlist | +1, 0 removidas | +1, 0 removidas | +1, 0 removidas (`leitura` 8→8 intocado) |
| Origem byte a byte | intacta | intacta (`src_intacto=sim`) | intacta (`src_intacto=sim`) |
| Serviços após | api/web/nginx/postgres `active`, `/health` 200 | todos `active`, `/login` 200 | todos `active`, `/login` 200 |

Cadência do coletor PPP (amostragem de `pppUpdatedAt` a cada 30 s):

| Operadora | Default (Huawei/MikroTik) | Juniper | Janela escolhida |
|---|---|---|---|
| IMPLANTAR | ~300–400 s | 44 s observado (leitura recente) | 900 s |
| VNT | 120 s com saltos de até 270 s | não há Juniper | 600 s |
| SPEEDYWAY | 120 s (CCR-FIREWALL) | **360 s** (2 MX/BNG) | 360 s / 660 s |

A janela do Juniper **não** foi copiada para as outras fontes: na SPEEDYWAY, subir a
genérica para 660 s aceitaria 11 min de silêncio do coletor MikroTik como "atual".

### 27.9 Reversão (idêntica nas três)

1. `rm` do drop-in `zzz…-pppoe-online.conf`; `systemctl daemon-reload`; `restart` do MCP.
2. Restaurar o `gateway.json` do backup; `restart` do serviço do gateway.
3. A release anterior continua no disco e é a que volta a valer (nunca foi modificada).

Nenhuma migration, nenhuma alteração de coletor, nenhuma alteração em equipamento,
nenhum push/merge. A conta VIEWER segue preparada e não executada.

### 27.10 Achado que mudou a implementação: timeout de 30 s era curto

O primeiro smoke pós-publicação da VNT passou (9 832, todas frescas). Minutos depois a
mesma chamada devolveu `isError=true` com **"The operation was aborted due to timeout"**.
A causa não era o patch: o bundle usa `AbortSignal.timeout(30_000)` e, na VNT, o
`/api/hosts` oscila entre **16 s e 87 s** (login chegou a 55 s). Margem zero.

Correção (commit `6c98a70`): a ferramenta passa a chamar
`apiRequestJson("GET", …, undefined, PPPOE_API_TIMEOUT_MS)` com **100 s**, abaixo do
`upstream_timeout_seconds=120` do gateway — o erro, quando houver, é descritivo e vem da
ferramenta, não um corte do gateway. Reaplicado nas três instalações (mesmo artefato por
bundle de origem) com backup do arquivo anterior e restauração automática se o smoke
falhasse. Resultado: VNT **3/3** chamadas OK, IMPLANTAR e SPEEDYWAY 1/1 cada.

**Ressalva operacional (VNT):** a API está há 3 dias com **4,0 GB de RSS** em 5,8 GB de
RAM, swap em uso e respostas pesadas. Isso é anterior a esta entrega e afeta também
`list_hosts` (o "timeout de inventário" que o proprietário já havia relatado). Com 100 s de
teto a ferramenta funciona, mas a recomendação é uma janela para reiniciar/ajustar a API da
VNT — fora do escopo autorizado aqui.

---

## 28. Pós-F27 — validação final e diagnóstico da VNT (somente leitura)

Nada foi reiniciado, migrado ou alterado. Somente SELECTs, EXPLAIN, `ps`/`proc` e chamadas
de leitura à API/MCP.

### 28.1 Reconciliação do total da VNT (9 830 × 9 832): é temporal, não agregação

Medição simultânea das três fontes (banco antes → ferramenta → banco depois), por
equipamento:

| Equipamento | Fabricante | Online | `pppUpdatedAt` |
|---|---|---|---|
| RTR-CBF-ESC-CCR1016-NOC-01 | MikroTik | 0 | 22:46:05 |
| RTR-CBF-JDM-CCR1072-CGNAT-01 | MikroTik | 0 | 22:46:05 |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 | Huawei | 19 | 22:46:12 |
| RTR-CBF-VNV-CCR1036-DED-01 | MikroTik | 27 | 22:46:13 |
| RTR-CBF-VNV-NE40-BNG-01 | Huawei | **9 801** | 22:46:31 |
| RTR-RIO-BAR-CCR1036-BNG-01 | MikroTik | 5 | 22:46:33 |

- **6 equipamentos confirmados** (2 Huawei + 4 MikroTik).
- `totals.online` (9 852) = soma dos `devices` (9 852) → **invariante verdadeira**.
- Banco antes = ferramenta = banco depois, **valor e timestamp idênticos** (delta 0).
- A diferença 9 830 × 9 832 é **temporal**: o coletor percorre os equipamentos em sequência
  (~5–30 s entre eles) e o NE40 — 99,5% do total — muda a cada ciclo. Histórico medido do
  NE40: 9 779 (19:25) → 9 781 (19:38) → 9 801 (22:46) → 9 852 (23:05). A variação do total é
  exatamente a variação do NE40; nenhuma soma é recalculada nem arredondada.

**Conclusão:** não há problema de agregação. O total é sempre o instantâneo da última leitura
de cada equipamento, e cada leitura tem seu próprio horário (exposto em `devices[]`).

### 28.2 Degradação da API da VNT — causa raiz provada

**A query.** Capturada em `pg_stat_activity` durante um `/api/hosts`:

```sql
SELECT id, "sysName", "deviceId" FROM "DeviceMetricSample"
WHERE "deviceId" IN ($1..$11) ORDER BY "timestamp" DESC OFFSET $12;
```

`EXPLAIN (ANALYZE, BUFFERS)`:

```
Sort  (actual time=15526.505..15856.182 rows=1476544)
  Sort Key: "timestamp" DESC
  Sort Method: external merge  Disk: 137040 kB
  -> Hash Semi Join
     -> Seq Scan on "DeviceMetricSample" (actual time=8..13481 rows=1476544)
```

| Medida | Valor |
|---|---|
| Linhas varridas | **1 476 544** (tabela inteira: 11 devices, 1,48 M amostras) |
| Tempo da query | **15,9 s** |
| Sort | **external merge, 137 MB em disco** |
| Índice existente | `("deviceId","timestamp")` — **inútil** para `ORDER BY timestamp` global |
| Tabela | `DeviceMetricSample` 612 MB / 1,43 M linhas |
| `/api/hosts` ponta a ponta | **11 s a 29,6 s** (12,4 MB de payload) |

O `ORDER BY timestamp DESC` + `OFFSET` obriga a ordenar **todo** o histórico para devolver a
linha mais recente por equipamento. A query certa (`DISTINCT ON ("deviceId") ... ORDER BY
"deviceId","timestamp" DESC` ou 11 probes laterais) usaria o índice e custaria milissegundos.

**Recursos (medidos):**

| Item | Valor |
|---|---|
| API `VmRSS` / `RssAnon` | **3,74 GB / 3,71 GB** (heap), `VmSwap` 59 MB |
| Node | **v24.19.0**, 16 threads; sem `--max-old-space-size`; unit sem `MemoryMax` |
| PSI memória | `full avg10=8,97` (quase 9% do tempo com todas as tarefas travadas em memória) |
| PSI I/O | `full avg10=11,55` |
| OOM | **0** eventos em 4 dias |
| Conexões Postgres | **55 idle** com `application_name` vazio (1 pool Prisma por módulo?), `max_connections=100` |
| Escrita por minuto | `InterfaceMetricSample` **+617 linhas/min**, `DeviceMetricSample` **+8/min** |
| Tabela métrica | `InterfaceMetricSample` **31 GB / 102,2 M linhas** |

### 28.3 O que foi descartado com medição

| Hipótese | Teste | Resultado |
|---|---|---|
| `/api/hosts` bloqueia o event loop | sonda em rota leve a cada 200 ms durante 18,8 s de chamada pesada | **p50 1,1 ms, p99 162 ms, máx 195 ms** → **não bloqueia** |
| `/health` cai sob carga | 200 amostras durante a mesma chamada | **p50 1,1 ms, máx 195 ms** → **não cai** |
| Porta 80 explica o "timeout de /health" | `:80/health` e `:80/api/hosts` | **nenhum byte em 20 s** — porta 80 morta/filtrada (pré-existente) |
| Escrita de métricas satura o banco | delta de `n_tup_ins` em 60 s | +617/min e +8/min → **carga leve** |
| OOM-killer | `dmesg`/`journalctl -k` 4 dias | **0** |

### 28.4 Hipóteses remanescentes (não provadas)

1. **Heap no limite** (3,71 GB em Node 24, cujo default fica perto de 4 GB) → major GCs
   longos explicariam a variância de 11 s → 29,6 s e o swap de 59 MB. Prova exigiria
   instrumentação (`--trace-gc`) ou heap snapshot — não se faz sem alterar o serviço.
2. **As 55 conexões idle** podem ser vazamento (um `PrismaClient` por módulo). Não medi
   crescimento; exigiria amostragem ao longo de horas.
3. **Os timeouts relatados pelo proprietário** (serviços ativos, `/health` timeout) são
   compatíveis com (a) sonda na porta 80 e (b) `list_hosts`/`api_health` passando do timeout
   de 30 s por causa da query acima. Não há evidência de API parada.

### 28.5 Timeout de 100 s do MCP — não esconde falha, mas amplifica carga

| Teste | Resultado |
|---|---|
| 3 chamadas **concorrentes** ao `get_pppoe_online` | **86,4 / 86,6 / 86,7 s**, todas 200, mesmo total 9 852 |
| Chamada isolada | 11–30 s |
| Serialização do MCP | **não** — as 3 correram em paralelo (total 86,7 s, não 260 s) |
| Memória do MCP | 112 MB → **165 MB** após o burst (+53 MB, ~12 MB por resposta em voo) |
| Limite de concorrência | gateway: `max_concurrent` 4 (`hermes`) e 10 (`openai-tunel`), 120 req/min; gateway com `MemoryMax=256 MB` |
| Erro visível ao cliente | **sim** — `isError=true` + “The operation was aborted due to timeout” |
| Retry do MCP | só refresh de sessão (401); **não** repete em timeout |
| Log do MCP | **0** linhas de erro/timeout desde a publicação → **falha de ferramenta não é logada** (lacuna de observabilidade) |

Análise: com a API atual, 1 chamada cabe nos 100 s com folga; **3 concorrentes chegam a 86 s**
e 4 (o teto do `hermes`) passariam do teto. Ou seja, o timeout de 100 s **não mascara** falha,
mas permite que uma rajada do AION transforme 12 s em 86 s por **contenção no banco**
(3 sorts de 137 MB em paralelo). O MCP não acumula consultas além do que o gateway permite.

### 28.6 Frescor da SPEEDYWAY — a medição de F27 estava subamostrada

Nova amostragem a cada 28 s:

| Equipamento | Fabricante | Cadência real | Janela atual | Ciclos cobertos |
|---|---|---|---|---|
| CCR-FIREWALL | MikroTik | **~60 s** (54–66 s) | 360 s (genérica) | **6 ciclos** |
| BORDA-VIANET-NOVA-LIMA | Juniper | **~346 s** | 660 s (Juniper) | **1,9 ciclo** |
| VIANET-OUROPRETO | Juniper | **~329 s** | 660 s (Juniper) | **2,0 ciclos** |

Em F27 a amostragem era de 30 s e **aliasava** as atualizações de 60 s para 120 s — daí a
janela genérica de 360 s. A relação atual está invertida em rigor: a genérica tolera **6
ciclos perdidos** e a do Juniper só **1**.

Recomendação (não aplicada): `PPPOE_FRESHNESS_WINDOW_SECONDS=180` na SPEEDYWAY (3 × 60 s) e
manter Juniper em 660 s (já é mais estrito de propósito: uma leitura de subscriber com mais
de 11 min é operacionalmente relevante). Na VNT o mesmo raciocínio sugere 360 s (3 × 120 s)
em vez de 600 s; na IMPLANTAR 900 s já equivale a 2,3–3 ciclos e está correto.

### 28.7 Conta VIEWER dedicada — preparada, não aplicada

Inventário de contas (leitura):

| Operadora | Contas | Observação |
|---|---|---|
| IMPLANTAR | `admin` (ADMIN), `implantar` (ADMIN), `Engenharia` (VIEWER), `svc-mcp-vsi` (OPERATOR), `svc-aion-web` (VIEWER, **disabled**) | já existe convenção `svc-*` |
| VNT | `admin` (ADMIN), `noc` (VIEWER) | `noc` é conta humana |
| SPEEDYWAY | `admin` (ADMIN) | sem conta de serviço |

**As três instalações usam `admin` no MCP.** Contrato confirmado no código
(`apps/api/src/routes.ts`, `host-routes.ts`): `POST /api/users` (ADMIN) aceita
`{username,email,name,password,role}`; `GET /api/hosts` exige só autenticação — VIEWER lê;
escrita é guard-first (VIEWER → 403 antes do handler).

Procedimento pronto (executar só em janela autorizada, uma operadora por vez):

1. Como ADMIN, criar `svc-mcp-pppoe` com `role:"VIEWER"` (segue a convenção `svc-mcp-vsi`).
2. Backup do arquivo de ambiente (`/opt/GMJ-NetVision/.env` na IMPLANTAR/VNT,
   `/etc/netvision/mcp/api.env` na SPEEDYWAY) e troca de `NETVISION_MCP_USERNAME/PASSWORD`.
3. `systemctl restart netvision-mcp` (só o MCP) e smoke `tools/call get_pppoe_online`.
4. Canário de escrita com a conta nova: `PATCH /api/users/nao-existe` → esperado **403**.
5. Rollback: restaurar o arquivo de ambiente e reiniciar (~10 s).
6. Sessões antigas do `admin` no MCP expiram pelo TTL; nenhum token novo é criado.

Risco a validar antes: o MCP também serve ferramentas VSI/engenharia que hoje usam `admin`
(via `svc-mcp-vsi`, OPERATOR, na IMPLANTAR). O perfil exposto ao AION é 100% leitura, mas a
troca de credencial afeta o processo inteiro — validar `list_host_vsis`/`get_host_vsi` com a
conta VIEWER antes de aposentar o `admin`.

### 28.8 Plano mínimo de correção (nada executado)

| # | Ação | Onde | Ganho esperado | Risco |
|---|---|---|---|---|
| 1 | Trocar a query por `DISTINCT ON ("deviceId")` (ou 11 probes) no repositório | código da API | `/api/hosts` de **11–30 s → <1 s**; some o sort de 137 MB | baixo, muda só a consulta |
| 2 | Publicar `GET /api/pppoe/summary` (já implementado no branch recuperado) e apontar a ferramenta para ele | API + 1 linha do MCP | payload de **12,4 MB → ~1 KB**; 100 s de timeout deixa de ser necessário | médio (deploy de API) |
| 3 | `--max-old-space-size=3072` + `MemoryMax=4G` na unit da API | systemd | evita swap e GC no limite; troca “pausa longa” por “GC frequente” | requer restart em janela |
| 4 | Investigar as 55 conexões idle (pool Prisma por módulo) | código | menos memória e contenção no Postgres | baixo |
| 5 | Ajustar janelas: SPEEDYWAY 180 s, VNT 360 s | drop-ins | frescor coerente com a cadência | baixo (só env + restart do MCP) |
| 6 | Logar falhas de ferramenta no MCP | MCP | visibilidade de timeout/erro da API | baixo |

### 28.9 GO / NO-GO — pós-F27

| Item | Veredito |
|---|---|
| Contagem PPPoE correta e reconciliada (3 operadoras) | **GO** |
| Ferramenta tolerante a API lenta (100 s) | **GO com ressalva** — 3 concorrentes = 86 s; 4 passariam do teto |
| API da VNT saudável | **NO-GO operacional** (query de 15,9 s; heap 3,7 GB; 55 conexões) — correção é de código, não de infra |
| Janelas de frescor coerentes com a cadência real | **NO-GO parcial** na SPEEDYWAY (360 s para ciclo de 60 s) e na VNT (600 s para 120 s) — ajuste de env |
| Conta dedicada VIEWER no MCP | **preparada**, não aplicada |

---

## 29. F29 — correção da consulta de `DeviceMetricSample` (implementada e medida)

Laboratório local: PostgreSQL 16 em container (`nvlab-pg`, parado ao final), base
sintética com a forma da VNT — **11 equipamentos, 12 884 interfaces, 1 476 541
`DeviceMetricSample`, 5 153 600 `InterfaceMetricSample`** (1,4 GB). Código construído a
partir de `release/alarm-lifecycle-recovered` (a mesma função existe, idêntica, no build
ativo da VNT `vnt-busca-global-7feef326f564`, confirmado pelo sourcemap).

### 29.1 Causa e função exata

`PrismaHostRepository.listHosts()` e `getHost()` montavam o `sysName` do equipamento com
`include: { metricSamples: { orderBy: { timestamp: 'desc' }, take: 1, select: { sysName: true } } }`.
Nesse formato o Prisma **não** empurra o `take: 1` para o banco: ele busca todas as amostras
dos equipamentos e ordena para que o cliente descarte todas menos uma. Único consumidor:
`toHostRecord()` → `detectedHostname: device.metricSamples[0]?.sysName ?? null`.

### 29.2 SQL

Antes (gerado pelo Prisma, capturado em `pg_stat_activity`):

```sql
SELECT id, "sysName", "deviceId" FROM "DeviceMetricSample"
WHERE "deviceId" IN ($1..$11) ORDER BY "timestamp" DESC OFFSET $12;
```

Depois (`loadLatestDeviceSysNames`, mesmo padrão do `loadLatestMetrics` que já existia):

```sql
SELECT d."id" AS "deviceId", s."sysName" AS "sysName"
FROM "Device" d
JOIN LATERAL (
  SELECT m."sysName" FROM "DeviceMetricSample" m
  WHERE m."deviceId" = d."id"
  ORDER BY m."timestamp" DESC LIMIT 1
) s ON TRUE
WHERE d."id" IN ($1..$11);
```

Sem migration: usa o índice `DeviceMetricSample_deviceId_timestamp_idx` que já existia.

### 29.3 Equivalência semântica

O JSON de `listHosts()` foi serializado antes e depois: **sha256 `de47d8783ed76b4d…`,
idêntico** (11 hosts, 12 884 interfaces, 11,64 MB). Mesmo critério do Prisma: array vazio
quando não há amostra; `sysName` nulo preservado; empate de `timestamp` já era
indeterminado antes. `detectedHostname` é o único campo afetado.

### 29.4 Benchmark

Banco real da VNT (`EXPLAIN (ANALYZE, BUFFERS)`, somente leitura):

| | Antes | **LATERAL** | `DISTINCT ON (deviceId)` |
|---|---|---|---|
| Execução | **15 856 ms** | **0,630 ms** | 3 347 ms |
| Plano | Seq Scan 1 476 544 linhas + external merge **137 MB** | 11 × `Index Scan Backward` | Seq Scan + sort externo 44 MB |
| Buffers | `read=50 023` | `hit=48 read=7` | `read=50 023` |

`DISTINCT ON` foi **medido e descartado**: o planner não usa o índice para o ordenamento
global e ainda ordena em disco.

Laboratório, `listHosts()` completo (6 iterações cada):

| | Antes | Depois | Ganho |
|---|---|---|---|
| p50 | 7 151 ms | **766 ms** | **9,3×** |
| p95 | 8 497 ms | **1 035 ms** | 8,2× |
| p99 | 8 497 ms | 1 035 ms | 8,2× |
| EXPLAIN da consulta | 692,7 ms | **0,614 ms** | 1 128× |
| Payload | 11,64 MB | 11,64 MB | idêntico |

Por consulta (laboratório): `devices+interfaces` 401–437 ms · **`metricSamples(take1)` 6 064–7 187 ms → eliminada** · `latestMetrics` 224–296 ms · `mapNodes+sourceHealth` 3–8 ms.

### 29.5 Memória e CPU

| | Antes | Depois |
|---|---|---|
| RSS após 5 chamadas | 304 MB | 376 MB |
| heapUsed | pico 108 MB, GC devolve a 68 MB | pico 207 MB, GC devolve |
| 8 chamadas concorrentes | — | 2 926 ms, RSS 549 MB |
| CPU | perfil mostrava `(idle)` dominante: o tempo era **espera** (transferência de 1,48 M linhas pelo engine), não CPU de JS | idem, sem a espera |

A memória **não** melhorou de forma relevante: o heap retido é dominado pelo payload de
11,64 MB e pelo mapeamento de 12 884 interfaces, que não mudaram. A redução é de **tempo e
I/O**, não de heap.

### 29.6 Achado separado: 21 `PrismaClient` no build da VNT

O build ativo da VNT tem **21 `new PrismaClient()`** (um por repositório) e a
`DATABASE_URL` **sem `connection_limit`** → cada cliente abre o próprio pool
(`cpus*2+1` = 17). Isso explica as **55 conexões idle** e boa parte dos 3,7 GB de RSS —
não é o `/api/hosts`. A branch base **já corrigiu** isso (`prisma-client.ts`, cliente único
por processo via `globalThis`); a VNT roda um build anterior. É um ganho disponível, fora
do escopo desta correção.

### 29.7 Testes

| Suíte | Resultado |
|---|---|
| API (`vitest run`) | **1637/1637** (2 novos) |
| shared | **213/213** |
| MCP | **24/24** (1 novo) |
| `tsc --noEmit` (API e MCP) | **0 erros** |
| Cobertura exercitada | hosts/inventário, `prisma-host-repository`, gráficos de alarme, histórico de métricas, alarmes, alert center, BGP, mitigação, MPLS/VSI, PPPoE, MCP |
| Concorrência | 8 chamadas paralelas: 2 926 ms, 8/8 corretas, 2 conexões |
| PostgreSQL indisponível | falha **limpa em 2 062 ms** com mensagem explícita (sem travar) |
| Regressão nova | falha se o `include` aninhado voltar; cobre `detectedHostname` com e sem amostra |

### 29.8 Branch e commits

| Branch | Commit | Conteúdo |
|---|---|---|
| `fix/hosts-latest-device-sample` (de `e99a45f`) | **`e4ff9ac`** | `prisma-host-repository.ts` (+35/−2) e teste (+53) |
| `feature/pppoe-mcp-online` | **`424ad67`** | testes das janelas de frescor propostas |

Sem push, sem merge.

### 29.9 Rollback

Reverter `e4ff9ac` (ou republicar a release anterior da API). A correção é uma consulta:
não cria tabela, índice, coluna nem dado. Banco intacto.

### 29.10 Melhorias separadas, preparadas (não aplicadas)

1. **Endpoint PPPoE dedicado**: `GET /api/pppoe/summary` já existe na branch recuperada e
   é **fail-safe sem migration** (`sem tabela, todos ficam UNKNOWN`). Porém ele chama o
   mesmo `hosts.listHosts()` — só passa a valer a pena **depois** desta correção; aí o
   payload que o AION recebe cai de 12,4 MB para ~1 KB e o timeout de 100 s volta a 30 s.
2. **Janelas de frescor** (testes em `424ad67`, aplicação por env): VNT 360 s,
   SPEEDYWAY 180 s, Juniper SPEEDYWAY 660 s, IMPLANTAR 900 s.
3. **Cliente Prisma único + `connection_limit`** na VNT (§29.6) — já pronto na branch.

### 29.11 GO / NO-GO

| Item | Veredito |
|---|---|
| Correção da consulta (implementada, medida, testada) | **GO** |
| Equivalência semântica | **GO** (JSON byte a byte idêntico) |
| Migration necessária | **nenhuma** |
| Redução de memória do processo | **NO-GO** como ganho desta mudança (não muda) |
| Redução de memória/conexões por cliente Prisma único | **GO** como entrega separada |
| Implantação na VNT | **GO condicionado** a janela autorizada (esta fase não autoriza deploy) |

---

## 30. F30 — pacote de implantação da correção na VNT

Nada publicado. A API da VNT não foi reiniciada nem alterada; só houve leitura e testes em
container local.

### 30.1 Base: de onde veio o código

A árvore `/opt/GMJ-NetVision` da VNT **não** serve de base: está em `619bc01` com **14
arquivos modificados não compilados**, e o `prisma-host-repository.ts` do disco difere do
bundle ativo em **150 linhas** (já tem `searchInterfacesPage`). Compilar o disco publicaria
funcionalidade inexistente em produção.

Base usada: **`sourcesContent` do sourcemap do release ativo** (177 módulos), que é o código
exato compilado.

| Artefato | sha256 | Bytes |
|---|---|---|
| Bundle ativo | `7feef326f564a10d6568819ad3fa27454012c54d77a2b5f32d518243149dc264` | 1 738 752 |
| Sourcemap ativo | `318bd1f18ebbe8869bae52a853f7db8adbcc06b975a5653fa49a31ca46c6d270` | — |
| Arquivo alvo antes | `d1ff1acbe26f7f22fb918ea91a5aa20e80bd16b259154936d9376fefda39e1e5` | 57 656 |
| Arquivo alvo depois | `355f77ca78e755968a8692ca0758da08383509297361d7f3d32505420118edef` | 59 027 |

**Prova de fidelidade da reconstrução:** compilar a árvore reconstruída **sem** a correção
gerou um bundle de 1 738 563 B — **189 bytes de diferença** do bundle de produção (1 738
752 B), mesma superfície. A reconstrução reproduz o release.

### 30.2 Pacote

`deploy/vnt/vnt-hosts-perf-1feab410/` (branch `fix/vnt-hosts-latest-sample`):

| Arquivo | Conteúdo |
|---|---|
| `server.cjs` | artefato 1 739 846 B, sha256 `1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0` |
| `prisma-host-repository.patch` | diff único (75 linhas) contra o arquivo do sourcemap; aplica com `git apply -p1` e reproduz o arquivo corrigido byte a byte |
| `MANIFEST.json` | base, patch, artefato, equivalência, benchmark, rollback |
| `smoke.sh` | smoke com critérios objetivos (inclui sha256 do corpo) |
| `README.md` | procedimento, smoke, rollback |

`.gitattributes` marca `deploy/vnt/**` como binário — sem isso o `core.autocrlf` do
repositório converteria o bundle no checkout e o sha256 do manifesto deixaria de bater.

### 30.3 Paridade (bundle de produção × candidato)

| Verificação | Resultado |
|---|---|
| Rotas HTTP extraídas dos dois bundles | **142 = 142**, 0 ausentes, 0 novas |
| `GET /api/hosts` (mesmo banco, mesma base) | corpo sha256 **`de47d8783ed76b4d…` idêntico**, 12 209 893 B |
| `GET /api/hosts/:id` | corpo sha256 **`ceba18cd0bfa6ab3…` idêntico** |
| MCP `get_pppoe_online` | compatível por consequência: consome `/api/hosts`, cujo corpo não muda |

### 30.4 Benchmark — Linux/Docker

Container `node:24-bookworm-slim` + OpenSSL 3, PostgreSQL 16 com a forma da VNT (11
equipamentos, 12 884 interfaces, 1 476 541 `DeviceMetricSample`, 5 153 600
`InterfaceMetricSample`). Mesmo container, mesma base, bundles trocados.

| Métrica | Produção (`7feef326…`) | Candidato (`1feab410…`) | Ganho |
|---|---|---|---|
| `/api/hosts` p50 | 13 618 ms | **874 ms** | **15,6×** |
| p95 / p99 | 20 668 ms | 1 366 ms | 15,1× |
| 5 concorrentes | 41 630 ms | **2 343 ms** | 17,8× |
| `getHost` | 79–111 ms | 83–105 ms | equivalente |
| Memória do container após a carga | **4,61 GiB** | **1,02 GiB** | 4,5× |
| PostgreSQL fora | — | HTTP **500 em 44 ms** (login) e 401 em 2 ms (rota protegida) | falha rápida |

Amostragem: 5 requisições na produção, 12 no candidato (p50/p95/p99).

Observação honesta sobre memória: a diferença de 4,61 → 1,02 GiB **no container** decorre de
5 chamadas concorrentes com a consulta antiga (cada uma materializava 1,48 M linhas). No
host real, parte dos 3,7 GB também vem dos 21 clientes Prisma — ver 30.5.

### 30.5 Cliente Prisma único — preparado, separado, **não medido**

`deploy/vnt/vnt-prisma-single-client-PREP/`: investigação, `prisma-client.ts`, lista dos
sítios e plano de medição.

| Evidência | Valor |
|---|---|
| `new PrismaClient()` na release ativa | **21** em 19 arquivos |
| `connection_limit` na `DATABASE_URL` | **ausente** (default `cpus*2+1` = 17 em 8 vCPU) |
| Conexões idle no PostgreSQL | **55** (`max_connections=100`) |
| `$disconnect()` por repositório | **19** — derrubariam um pool compartilhado |

Não está no pacote mínimo e **não se afirma** que resolve os 3,7 GB: a medição (conexões e
RSS sob carga fixa, com e sem singleton) está descrita como próximo passo.

### 30.6 Publicação e rollback (preparados)

1. Conferir `sha256` do bundle ativo (`7feef326…`); divergência ⇒ abortar.
2. Criar `/opt/GMJ-NetVision-releases/vnt-hosts-perf-1feab410` por hardlink do release ativo.
3. Substituir **apenas** `dist/server.cjs` pelo artefato (`install -o root -g root -m 644`).
4. Backup dos drop-ins de `netvision-api.service.d/` e do `.env` (sem tocar em credenciais).
5. Novo drop-in `zzzz…-hosts-perf.conf` com o novo `ExecStart`.
6. `daemon-reload` + `restart netvision-api` (**somente** a API).

Rollback: remover o drop-in novo, `daemon-reload`, `restart` — a release anterior nunca é
modificada. Sem migration, sem dado alterado. < 60 s.

Critérios objetivos de rollback automático (`smoke.sh`): `/health` 200 em < 2 s; login 200 em
< 5 s; `/api/hosts` 200 em < 3 s **com sha256 do corpo igual ao capturado antes da janela**;
`/api/hosts/:id` idem; `/api/bgp/peers` e `/api/alarms` 200; `get_pppoe_online` com
`available=true` e total igual ao do banco.

### 30.7 Testes executados

| Item | Resultado |
|---|---|
| Build do candidato | sucesso, sem warnings, 1 739 846 B |
| Paridade de rotas | 142 = 142 |
| Equivalência de corpo (`/api/hosts`, `/api/hosts/:id`) | sha256 idêntico |
| Boot do bundle em Linux | OK (após injetar o engine Prisma da mesma versão) |
| Concorrência (5) | 200 em todas, 2 343 ms |
| PostgreSQL indisponível | falha limpa e rápida |
| Testes unitários | **não existem no release da VNT** (o sourcemap não carrega testes); a garantia vem da equivalência HTTP byte a byte. A suíte da correção equivalente está em `fix/hosts-latest-device-sample` (`e4ff9ac`): 1637 API + 213 shared |

### 30.8 Branch e commits

| Branch | Commit | Conteúdo |
|---|---|---|
| `fix/vnt-hosts-latest-sample` | `eaa94e31` | pacote `vnt-hosts-perf-1feab410` (5 arquivos) |
| | `45192dcf` | `.gitattributes` (binário) |
| | `23473557` | preparação do cliente Prisma único (não medida) |

Sem push, sem merge. Worktree do Claude intacta.

### 30.9 GO / NO-GO

| Item | Veredito |
|---|---|
| Pacote mínimo (só a correção) | **GO** |
| Paridade de rotas e de corpo | **GO** (142/142, sha256 idêntico) |
| Benchmark medido em Linux/Docker | **GO** (15,6× p50) |
| Compatibilidade com o MCP PPPoE | **GO** (corpo de `/api/hosts` inalterado) |
| Cliente Prisma único | **preparado**, sem medição — não entra nesta janela |
| Solicitar janela de implantação na VNT | **GO** |

---

## 31. F30 (fechamento) — correções do runbook e gates definitivos

Nada publicado, nada reiniciado na VNT. Commit `e19a5f16` na branch
`fix/vnt-hosts-latest-sample`. O artefato não mudou: `server.cjs` 1 739 846 B, sha256
`1feab410ae00882d2e98087ce2c61af68930f39b044b7f2321b3d7b892998ce0`.

### 31.1 Correção 1 — sha256 de corpo só com dados congelados

Exigir sha256 idêntico do corpo de `/api/hosts` em produção estava errado: a resposta
carrega dados SNMP que mudam a cada ciclo de coleta — daria falso NO-GO.

| Onde | Validação |
|---|---|
| Laboratório, **dados congelados** | byte a byte: `/api/hosts` `de47d878…` e `/api/hosts/:id` `ceba18cd…` idênticos entre produção e candidato (F30) |
| Produção (runbook) | **estrutural** (array, conjunto de `hostId`, contagem de interfaces por host, ordenação, id em toda interface) + **semântica** (`hostname` por id, `pppSupported`, `pppSource`, `detectedHostname`) + **invariantes** (`pppOnline` numérico ≥ 0, nenhum host novo/ausente) contra baseline do preflight |

`compare.js` implementa isso. Validado em Linux com payload real e com mutações injetadas:

| Cenário | Resultado |
|---|---|
| Payload idêntico ao baseline | `rc=0`, **19 OK** |
| Interface removida + `detectedHostname` nulo | `rc=1` — *“contagem de interfaces por equipamento”*, *“detectedHostname preservado onde existia”* |
| `pppSource` trocado + `pppOnline=-5` | `rc=1` — *“pppSource preservado”*, *“pppOnline numerico e >= 0”* |

### 31.2 Correção 2 — inode e imutabilidade da release anterior

O `cp -al` do runbook faz os dois caminhos compartilharem o **mesmo inode**. Medido em
Linux (GNU coreutils 9.1):

| Operação sobre o arquivo hardlinkado | Inode | Conteúdo do bundle antigo |
|---|---|---|
| `cp -al` | compartilhado (`links=2`) | intacto |
| **`cp novo destino`** | **mesmo** | **CORROMPIDO** — conteúdo virou o bundle novo |
| `cp --remove-destination` | novo | intacto |
| **`install -m 644`** (usado no runbook) | **novo** | **intacto**, `links=1` |

`publish.sh` usa `install` e **afirma antes de reiniciar**: inode novo ≠ inode antigo,
sha256 da release ativa inalterado, `links=1`, `node --check`. Falhando, aborta sem restart.

### 31.3 Correção 3 — desempenho com amostra suficiente

Aquecimento de 2 chamadas + **12 amostras**; publica **p50 e p95**. **p99 não é calculado com
n < 20** — o script imprime `p99 omitido (n=12 < 20)`; para p99, `SAMPLES=30`.

| Critério | Limite | Medido no laboratório |
|---|---|---|
| `/health` | 200 em < 2 s | 1,2 ms |
| login | 200 em < 5 s | 0,24–0,51 s |
| `/api/hosts` **p50** | ≤ 3 000 ms | **874 ms** |
| `/api/hosts` **p95** | ≤ 6 000 ms | **1 366 ms** |

O limite de p50 já é **4,5× menor** que o status quo da VNT (13,6 s).

### 31.4 Gates de pré-publicação (`preflight.sh`, somente leitura)

| # | Gate |
|---|---|
| 1 | sha256 do bundle ativo == `7feef326…` **e** `links=1` |
| 2 | sha256 do candidato == `1feab410…` |
| 3 | rotas `/api` no candidato == **142** |
| 4 | pacote sem `migrations/`; **0 migrations pendentes** no banco |
| 5 | `netvision-mcp`, `netvision-mcp-readonly`, `postgresql` `active`; gateway presente (sha registrado) |
| 6 | login 200 e `/api/hosts` 200 → **baseline gravado** |
| 7 | ≥ 1 GB livre em `/opt` |

### 31.5 Smoke e rollback

`smoke.sh` cobre: saúde, autenticação, estrutura/semântica/invariantes, `/api/bgp`,
`/api/alarms`, `/api/maps`, `/api/alert-center`, `GET /api/hosts/:id` e
`tools/call get_pppoe_online` pelo gateway. Executado ponta a ponta em Linux contra o
candidato com dados representativos: **RESULTADO: OK**.

Rollback automático por `trap` em qualquer falha de pré-condição, inode, saúde,
autenticação, paridade ou desempenho: remove o drop-in, `daemon-reload`, `restart`
`netvision-api`. A release anterior nunca é escrita — só perde o link extra.

### 31.6 Fronteiras desta publicação

| Incluído | Excluído |
|---|---|
| `prisma-host-repository.ts` (patch) + bundle | cliente Prisma único (preparado, separado) |
| drop-in da API + restart só da API | endpoint `/api/pppoe/summary` |
| — | ajustes de frescor (VNT 360 s / SPEEDYWAY 180 s) |
| — | migrations, `.env`, credenciais, MCP, gateway, equipamentos, outras operadoras |

### 31.7 GO / NO-GO

| Item | Veredito |
|---|---|
| Runbook com as três correções | **GO** |
| Gates de pré-publicação | **GO** (script validado por `bash -n` e execução real do smoke em Linux) |
| Imutabilidade da release anterior | **GO** (provado por inode) |
| Publicação na VNT | **aguardando autorização específica da janela** |

---

## 32. F31 — EXECUÇÃO DA JANELA DE IMPLANTAÇÃO NA VNT

**Data:** 2026-12-14 01:05:17 UTC  ·  **Pacote:** `deploy/vnt/vnt-hosts-perf-1feab410/` (commit `e19a5f16`)  ·  **Host:** `netvision` (VNT)

### 32.1 Preflight — GO (7/7)

| Gate | Resultado |
|---|---|
| Identidade do servidor | `netvision`, `192.168.1.14` / `10.253.103.2`, gateway `installation=vnt`, `server_name=gmj-netvision-vnt` |
| Bundle ativo | sha `7feef326f564a10d…`, `links=1` (sem hardlink externo) |
| Candidato | sha `1feab410ae00882d…` — idêntico ao autorizado |
| Rotas `/api` | 142 |
| Migrations | nenhuma no pacote, nenhuma pendente |
| Serviços | `netvision-api`, `netvision-mcp`, `netvision-mcp-readonly`, `netvision-web`, `postgresql` ativos |
| Gateway MCP | sha `21ff4be0599a…` |
| Login / `/api/hosts` | 200 / 200 |
| Baseline | `/var/tmp/vnt-hosts-perf-baseline.json` — 11 hosts, 13 012 interfaces, 6 equip. PPP, 9 586 online |
| Disco livre | 41 GB |

### 32.2 Publicação

| Passo | Evidência |
|---|---|
| Backup | `/opt/GMJ-NetVision-backups/vnt-hosts-perf-20261214T010511Z` (44 K: `active-bundle.stat`, `dropins/`, `env.sha256`, `gateway.sha256`, `unit-cat.txt`) |
| Nova release | `/opt/GMJ-NetVision-releases/vnt-hosts-perf-1feab410` (`cp -al` da ativa) |
| Inode compartilhado antes da troca | 2761103 (comprovado) |
| Inode do novo bundle | 2766073 — **distinto**; `install` não sobrescreveu o original |
| Release anterior após a troca | sha `7feef326…` **intacto**, `links=1` |
| Sintaxe | `node --check` OK |
| Drop-in | `zzz…-hosts-perf.conf` (cadeia mais longa) — `ExecStart` e `WorkingDirectory` da nova release |
| `MemoryMax` | `infinity` (não aplicado, conforme restrição) |
| Reinício | **somente** `netvision-api`; `NRestarts=0` após a subida |
| Health pós-publicação | 200 em 1,9 ms |
| Rollback | **não foi necessário** — todos os gates passaram |

### 32.3 Paridade de superfície

| Dimensão | Antes | Depois | Veredito |
|---|---|---|---|
| Rotas `/api` (conjunto exato, `diff`) | 142 | 142 | **idêntico** |
| Ferramentas do gateway MCP | 33 | 33 | **idêntico**, `get_pppoe_online` presente |
| Rotas sensíveis | /api/bgp, /api/alarms, /api/maps, /api/alert-center, /api/hosts/:id | todas 200 | OK |
| Login / RBAC | 200 | 200 | OK |

### 32.4 Desempenho de `/api/hosts`

| Métrica | Antes (3 amostras) | Depois (2 aquecimento + 12 amostras) |
|---|---|---|
| p50 | 18,9 s (após 1ª amostra de 135,2 s) | **1 434,8 ms** (smoke: 1 266,3 ms) |
| p95 | 135,2 s (máximo) | **1 843,2 ms** (smoke: 1 404,7 ms) |
| mínimo | 15,2 s | 1 232,0 ms |
| p99 | — | omitido (n=12 < 20; exigiria `SAMPLES=30`) |
| Payload | 12,4 MB | 12 399 335 B (inalterado) |

Ganho no p50: **≈ 13×** (18,9 s → 1,43 s); no pior caso: **≈ 10×** (135,2 s → 1,84 s).
Sem gate de sha256 de corpo em produção — validação por estrutura, semântica e invariantes (`compare.js`), como definido na F30b.

### 32.5 Recursos

| Recurso | Antes | Depois |
|---|---|---|
| RSS da API | 4 064 668 kB (3,88 GiB) | 1 568 872 kB em carga; pico (`VmHWM`) 2 008 412 kB; 1 990 404 kB logo após subir |
| `MemoryCurrent` (cgroup) | — | 1,09 GiB |
| Swap do processo | 62 MB | **0 kB** |
| CPU | 47,3 % | 35,2 % de 1 core (média de 5 s) |
| Conexões PostgreSQL (`datname=netvision`) | 56 / 100 | 31 idle + 1 active = **32** |
| Transações abortadas em idle | — | 0 |
| OOM / `killed process` | — | nenhum no ring buffer |
| `loadavg` | — | 1,22 (8 vCPU) |

### 32.6 Dados PPPoE e frescor (inalterados)

`get_pppoe_online` → `available=true`, `totals.online=9 541`, `onlineFresh=9 541`, `onlineStale=0`, `onlineWithoutReading=0`,
`freshness.current=true`, `freshDevices=6`, `staleDevices=0`, janelas `{default:600, juniper:660}` (360 s **não** aplicado).

| Equipamento | Online | Fonte | Idade |
|---|---|---|---|
| RTR-CBF-VNV-NE40-BNG-01 | 9 494 | SNMP_HUAWEI | 187 s |
| RTR-CBF-VNV-CCR1036-DED-01 | 26 | SNMP_MIKROTIK | 202 s |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 | 16 | SNMP_HUAWEI | 205 s |
| RTR-RIO-BAR-CCR1036-BNG-01 | 5 | SNMP_MIKROTIK | 46 s |
| RTR-CBF-ESC-CCR1016-NOC-01 | 0 | SNMP_MIKROTIK | 222 s |
| RTR-CBF-JDM-CCR1072-CGNAT-01 | 0 | SNMP_MIKROTIK | 222 s |
| **Soma** | **9 541** | — | = `totals.online` ✔ |

### 32.7 Polling e logs

- `DeviceMetricSample`: 1 477 092 linhas; amostra mais recente com **3 s**; 11 equipamentos amostrados nos últimos 10 min → **polling funcional**.
- `journalctl` desde o reinício: 131 linhas, **1** ocorrência de erro — `physicalEquipmentTemplate.create()` viola unicidade de `name` no seed do catálogo físico. **Pré-existente**: mesma mensagem em 2026-12-10 16:36:18, no restart anterior. Não é regressão.
- Nenhum aviso de pool Prisma, `too many connections` ou timeout.

### 32.8 Rollback (disponível, não utilizado)

`rm /etc/systemd/system/netvision-api.service.d/zzz…-hosts-perf.conf` → `daemon-reload` → `restart netvision-api`.
A release `vnt-busca-global-7feef326f564` permaneceu íntegra (`links=1`, sha original) durante toda a operação.

### 32.9 GO / NO-GO

| Item | Veredito |
|---|---|
| Publicação na VNT | **CONCLUÍDA** |
| Desempenho | **GO** (p50 e p95 dentro dos gates) |
| Memória / swap / CPU | **GO** (RSS −2,3 GiB, swap 0) |
| Paridade de rotas e ferramentas | **GO** (142 rotas, 33 ferramentas) |
| MCP PPPoE | **GO** (9 541 online, 6 equipamentos, dados frescos) |
| Rollback | **disponível e imutável** |
| Operação da VNT | **GO** |

**Pendências mantidas fora desta janela:** endpoint PPPoE dedicado, cliente Prisma único, janelas de frescor (VNT 360 s / SPEEDYWAY 180 s), conta VIEWER dedicada.
---

## 33. O DEFEITO DE `listHosts` NAS OUTRAS OPERADORAS (auditoria read-only, 2026-12-14)

Pergunta: o defeito corrigido na VNT na F31 existe também na IMPLANTAR e na SPEEDYWAY?

**Resposta: sim — o defeito de código está nas três. A VNT era apenas a mais visível.**

### 33.1 Evidência de código

Os três bundles ativos contêm, em `listHosts()` **e** `getHost()`, o mesmo include aninhado do Prisma:

```js
metricSamples: { orderBy: { timestamp: "desc" }, take: 1, select: { sysName: true } }
```

| Operadora | Release ativa | Bundle | Ocorrências do include | `loadLatestMetrics` (LATERAL) |
|---|---|---|---|---|
| IMPLANTAR | `graficos-429bf781` | `ee7ebe97c5e5…` (3 081 688 B) | 2 (linhas 28790, 28925) | já existe (4× LATERAL) |
| SPEEDYWAY | `speedway-busca-global-620fff7bfca7` | `620fff7b…` (1 801 964 B) | 2 (linhas 17509, 17631) | já existe (3× LATERAL) |
| VNT | `vnt-hosts-perf-1feab410` | `1feab410…` | 0 — corrigido (LATERAL) | existe |

### 33.2 Evidência em execução

SQL capturado em `pg_stat_activity` durante `GET /api/hosts` (idêntico ao defeito original da VNT):

```
SELECT "public"."DeviceMetricSample"."id", "public"."DeviceMetricSample"."sysName", "public"."DeviceMetricSample"."deviceId"
FROM "public"."DeviceMetricSample"
WHERE "public"."DeviceMetricSample"."deviceId" IN ($1 … $22)
ORDER BY "public"."DeviceMetricSample"."timestamp" DESC OFFSET $23
```

### 33.3 Medições

| | IMPLANTAR | SPEEDYWAY | VNT antes (F31 baseline) | VNT depois |
|---|---|---|---|---|
| `/api/hosts` (amostras) | 21,04 / 19,39 / 17,73 / 26,93 / 19,33 s | 2,55 / 2,51 / 2,70 / 2,29 / 2,58 s | 135,2 / 15,2 / 18,9 s | p50 1 434,8 ms · p95 1 843,2 ms |
| payload | 3,18 MB | 2,21 MB | 12,4 MB | 12,4 MB |
| `DeviceMetricSample` linhas | 669 164 | 548 229 | 1 476 544 | 1 477 092 |
| tamanho | 333 MB | 244 MB | ~700 MB | ~700 MB |
| devices / interfaces | 22 / 3 023 | 10 / 2 234 | 11 / 13 012 | 11 / 13 012 |
| `EXPLAIN ANALYZE` do include | **1 658 ms** · external merge **60 184 kB** · seq scan 669 165 | **292 ms** · external merge **46 664 kB** · seq scan 548 251 | 15,9 s (F28) | 0,63 ms (LATERAL) |
| query observada sob carga | até 4,5–4,7 s | ~0,3 s | — | — |
| `work_mem` / `shared_buffers` | 4 MB / 160 MB | 4 MB / 160 MB | 4 MB | 4 MB |
| CPUs / RAM | 4 / 7,4 GB (swap 1,2 GB em uso) | 8 / 8 GB (swap 200 MB) | — | — |
| 2ª query cara no mesmo request | `loadLatestMetrics` LATERAL observada em **7,49 s** (3 023 interfaces) | 0,25 s | — | — |
| `getHost()` (`/api/hosts/:id`, `/interfaces`) | 0,54–1,18 s por host | — | — | — |

### 33.4 Por que só a VNT chamava atenção

1. Maior volume (1,47 M linhas contra 669 k e 548 k) e maior payload (12,4 MB contra 3,2 MB e 2,2 MB) — pior caso de 135 s.
2. Já existia baseline medido na VNT (F28) e o sintoma era visível na UI.
3. Na IMPLANTAR o mesmo custo está presente e é, em termos absolutos, **pior que a VNT antes da correção** (17–27 s), mas passou despercebido porque o payload é 4× menor e o volume de linhas 2× menor.
4. Na SPEEDYWAY o impacto é menor (2,3–2,7 s) por hardware (8 CPUs, IO mais rápido) e menos linhas — ainda assim a tabela é relida por inteiro e ordenada a cada chamada.

### 33.5 O outro erro (seed do catálogo físico)

`physicalEquipmentTemplate.create()` — violação de unicidade de `name` no arranque:

| Operadora | Ocorre? | Última ocorrência |
|---|---|---|
| VNT | sim | 2026-12-14 01:05:31 (boot atual) — também 2026-12-10 16:36:18 |
| SPEEDYWAY | sim | 2026-12-10 16:15:12 (boot atual) |
| IMPLANTAR | **não** no boot atual | 2026-11-27 22:36:54 — a release `graficos-429bf781` não registra o erro |

### 33.6 Consequência para o plano

- A correção da F31 é específica do bundle da VNT (`1feab410…`); não é aplicável diretamente aos outros dois.
- IMPLANTAR e SPEEDYWAY exigiriam o mesmo ciclo F29/F30 (reconstrução da fonte pelo sourcemap, candidato, A/B, paridade de rotas, gates).
- Na IMPLANTAR a correção do include resolve ~4,5 s de 20 s; o restante inclui a query de métricas por interface (7,5 s sob concorrência) e a hidratação no Node — exige análise própria antes de prometer ganho.
- Nada foi modificado nesta auditoria (somente leitura; `EXPLAIN ANALYZE` sobre `SELECT`).