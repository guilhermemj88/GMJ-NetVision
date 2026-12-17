# AION/HERMES — integração de IA para GRÁFICOS (G00 a G08)

**Escopo:** documentos consolidados das etapas G00–G08 conforme o que foi efetivamente desenvolvido/homologado no NetVision e no HERMES. O código NetVision está incluído no consolidado (inclui G07-C2: commits `afffa446`/`ab1db378`); o worker/gate no HERMES permanece **pausado** até autorização específica. G08-A é apenas prova de viabilidade em laboratório, não instalada no worker nem publicada.

> Credenciais, chaves, tokens e segredos **não** são documentados aqui. Arquivos de chave, volumes e caminhos de credencial ficam fora do repositório, com permissões `0400/0600`, e não devem ser copiados para docs, logs ou Git. Documentos de origem externos do HERMES (`NetVision-G01…G06`, `aion-graficos/`) não são copiados para o NetVision; apenas o contrato e o conhecimento operacional são consolidados aqui.

## 1. Arquitetura vigente — «adaptador restrito, ferramentas locais»

```text
Browser (ADMIN autorizado)
  │ sessão NetVision
  ▼
NetVision API /api/charts/v1/aion/*
  ChartAionService: RBAC/allowlist, limites, orçamento, governador, auditoria, kill switch
  │  POST {base}/v1/aion/charts/turn  (HTTP+JSON por WireGuard privado)
  │  Authorization: Bearer <token de serviço>
  │  X-NetVision-Signature: sha256=<HMAC-SHA256 dos bytes exatos>
  │  X-NetVision-Key-Id / Request-Id / Conversation-Id / Turn-Id
  ▼
HERMES — worker de gráficos isolado (sem rede externa; skill netvision-graficos)
  │  propõe apenas chamadas charts_* estruturadas; não executa ferramentas
  ▼
NetVision executa localmente cada charts_* (allowlist + Zod + validação + inventário da operadora)
  │  envia toolResults sanitizados em nova volta (mesmo turnId/round+1)
  ▼
final_draft com draftDigest → rascunho local (autoridade única) → gravação somente com confirmação humana no editor
```

- **Não adotado**: MCP `/mcp/charts`/porta 3346, novo servidor MCP no HERMES, A2A, skill duplicada no NetVision, API Keys de modelos no NetVision, `api_server` genérico do HERMES em produção.
- **Fronteira de segurança**: o HERMES recebe apenas `skill`, `protocolVersion`, `draftRevision`, `intent`, `draft`, `selections`, `limits`, `toolResults` e nomes/schemas das ferramentas permitidas. Não recebem credenciais de modelo, tokens MCP, comunidades SNMP, IPs de gestão, cookies, e-mail ou IDs internos/username do utilizador (`userSubject` é opaco `nv-<32hex>`).
- **Execução local**: somente as 10 ferramentas `charts_*` da allowlist podem ser propostas; o NetVision valida argumentos e alvo dentro do inventário da operadora, recusa ferramenta fora da allowlist/argumentos inválidos/alvo inexistente, e devolve `toolResults` sanitizados. Nenhuma gravação de dashboard ocorre sem confirmação humana no editor.

## 2. Etapas G00–G08 — estado real

| Etapa | O que foi feito | Estado |
| --- | --- | --- |
| **G00** | Base de conhecimento/escopo da skill de gráficos e preparação do contrato de integração | Base preparada; sem artefato de runtime; virou G01 |
| **G01** | Skill `netvision-graficos` v0.1.0 instalada no HERMES (única, mantida pelo HERMES); 178 hashes verificados; 145/145 fixtures; 16/16 casos automáticos + 7 negativos; 9 casos manuais pendentes com modelo real | **GO offline/rascunho; NO-GO integração/produção** |
| **G02** | Revisão/consolidação do contrato v0.1.0 (sem documento G02 independente localizado; consolidado em G03/G04-A) | Histórico superado pelo contrato 0.2.0 |
| **G03** | Pacote de contrato v0.1.0 recebido/verificado (100/100 hashes, vetores, testes, typecheck); laboratório com modelo simulado | Concluído em laboratório; G04 NO-GO até revisão |
| **G04-A** | HERMES: governador SQLite transacional (reserva/reconciliação; overrun trava), worker 0.1.0 standalone com modelo simulado; 19/19 unit + 7/7 cross + 145/145 fixtures; proposta de contrato 0.2.0 (Bearer/HMAC separados, `turnId`/`round`, `limits`, `draftDigest`, erros, retry/cancelamento) | Homologado em laboratório; GO para contrato 0.2.0 |
| **G04-B** | NetVision: provider `gmj-aion` 0.2.0 em laboratório (`5c9b48c`), envelope, HMAC separado/`keyId`, `turnId`/`round`, `limits`, `draftDigest` obrigatório, retry idempotente, simulador 0.2.0; **46/46** unitários + **11/11** cruzados via ponte temporária; contrato v0.2.0 + schemas/vetores transferidos ao HERMES | Homologado em laboratório; nada ativado |
| **G04-C** | HERMES: worker nativo 0.2.0 sem ponte, quota por `turnId`, `X-NetVision-Turn-Id`, limites fechados, rotação 2 chaves; **17/17** nativos + **13/13** cruzados; fixture 57/57 | GO para janela G05; NO-GO ativação |
| **G05-A** | Container isolado `gmj-aion-charts:g05a` (UID 10001, caps zeradas, seccomp, `network=none`, RO, 0,5 vCPU/192 MiB, 32 PIDs); governador SQLite persistente; backup/restore; gate pausado (`/readyz` 503) | GO G05-B; NO-GO publicar porta/rede/IA real |
| **G05-B** | Comunicação privada WireGuard IMPLANTAR↔HERMES; listener `10.253.100.1%wg-gmj:8643` com `SO_BINDTODEVICE`, proxy/relay, worker sem rede; ciclo real `G05B-CICLO-FERRAMENTAS`: 2 voltas, mesmo `turnId`, 1 `charts_apply_operations` executada localmente, revisão 1, painel `trafego` aplicado, `draftDigest` aceito; janela expirou e voltou a `503 worker_paused` | G05-B fechado; GO G06 com autorização |
| **G06** | Canário real com OpenCode Go + `deepseek-v4.1-flash` (reasoning high): RX/TX, óptica e `repeat` **3/3**; ciclo real de ferramenta; latência média ~11 s; sem cobrança extra; worker instalado e mantido pausado | Homologado; GO G07 controlado |
| **G07-A** | NetVision: timeouts 300 s/285 s/TTL 290 s, admin-only, UI sob `NEXT_PUBLIC_AION_CHARTS_UI` (default false), progresso/cancelamento/resultado, confirmação humana; testes API 49/49 e Web 66/66 relacionados | Homologado em laboratório; publicado no G07-B |
| **G07-B** | Publicação controlada na IMPLANTAR: API `graficos-aion-de8b33cf`, Web `96e02dd0…`; config AION por drop-in; credenciais 0600 fora do repositório; Nginx com timeouts da rota AION; smoke base e AION; negações RBAC (ADMIN/OPERATOR/VIEWER), kill switch, worker pausado → 502 controlado; 0 dashboards automáticos | Publicado na IMPLANTAR; GO G07-C manual |
| **G07-C** | Primeira tentativa real falhou `OUTPUT_TRUNCATED` (provider enviava 1500 tokens); corrigido em `4903a07e` (`graficos-aion-4903a07e`): 128k entrada/32768 saída, 16 voltas, tokens/mensagem/dia, feedback estruturado | Publicado na IMPLANTAR; correção validada |
| **G07-C2** | Causa do cancelamento em 44,997 s: timeout de 45 s no proxy legado + orçamento de 12 ferramentas/mensagem; corrigido: API `afffa446` (`graficos-aion-afffa446`), Web `ab1db378`, Nginx 960 s, HERMES worker `operacional-3`/broker `operacional-2`/proxy `operacional-2`; 900 s totais, 300 s/chamada, 64 ferramentas/mensagem, 12/rodada, 16 rodadas, erros diferenciados, ledger conservador em cancelamento; API 136, Web 13/13, HERMES 16/16, broker 4+5 | Publicado no código consolidado; worker/gate **pausado**; ativação permanente exige autorização |
| **G08-A** | HERMES: prova de viabilidade do **resolvedor de contexto** em leitura (`context-resolver/`), com contrato proposto (`CONTRATO-G08-A.md`), captura real de 8 leituras MCP, 4 enlaces e 8 interfaces, 11 candidatos de agregado e 1 parcial excluídos; `resolver.py`/`test_resolver.py` | **Preparado/laboratório**; não instalado no worker nem publicado; GO para staging, **NO-GO** para injetar candidatos diretamente no worker |

## 3. Contrato GMJ-AION v0.2.0

Documento de referência consolidado (origem no HERMES, não copiado para o repositório): `CONTRATO-INTEGRACAO-v0.2.0.md`; schemas JSON Schema 2020-12 `request-envelope-v0.2.0.schema.json`/`response-envelope-v0.2.0.schema.json`; vetores em `fixtures/test-vectors-v0.2.0.json`.

### 3.1 Ligação HTTP e autenticação

- `POST {base}/v1/aion/charts/turn` (base de produção proposta: `http://10.253.100.1:8643`, via WireGuard; em laboratório loopback com `DEMO_MODE`; sem TLS próprio nesta fase).
- Cabeçalhos obrigatórios: `Authorization: Bearer <token identidade de serviço>`; `X-NetVision-Signature: sha256=<HMAC-SHA256(secret HMAC, bytes exatos recebidos)>`; `X-NetVision-Key-Id` (`^[A-Za-z0-9_.-]{1,40}$`); `X-NetVision-Request-Id`, `X-NetVision-Conversation-Id`, `X-NetVision-Turn-Id`; `Content-Type: application/json`; `User-Agent: gmj-netvision-aion-charts/2.0`.
- **Bearer e HMAC são credenciais independentes**: arquivos distintos `AION_CHARTS_GMJ_AION_KEY_FILE` (token) e `AION_CHARTS_GMJ_AION_HMAC_KEY_FILE` (JSON `{keyId, secret}`), fora do repositório/`.env`, caminho sem `hermes`/`gmj-ai`/`aion-agent`/`n8n`, `0400/0600`, ≤ 4096 bytes; token ≥ 20 chars sem espaços; `keyId` válido e segredo ≥ 24 chars; o segredo HMAC nunca viaja no envelope nem é logado.
- **Rotação independente**: até duas chaves aceitas por credencial (ativa + anterior); procedimento: worker aceita `{nova, anterior}` → NetVision atualiza arquivo → confirmar uso da nova nos logs (contagens, sem segredo) → worker retira anterior → revogação imediata em incidente. **Sem downgrade/fallback**; 401 é genérico (`unauthorized`).
- Ordem de validação no worker (sem inferência em falha): método/rota → tamanho ≤ 262 144 B → Bearer + HMAC/`kid` → content-type → JSON/esquema → `operator` → `expiresAt` (TTL máximo 300 s; provider usa 310 s/TTL 290 s conforme release) → `contractDigest`/`allowedToolSchemas` → pausa/overrun → replay → quota → modelo.

### 3.2 Envelope de pedido 0.2.0

Campos obrigatórios: `protocolVersion="0.2.0"`, `requestId` (novo por volta), `conversationId`, `turnId` (UUID estável em todas as voltas/retries da mesma mensagem), `round` (≥1), `expiresAt`, `nonce` (UUID por volta), `operator` (`IMPLANTAR`/`VNT`/`SPEEDYWAY`/`ITOP`), `userSubject` (`^nv-[0-9a-f]{32}$`), `targetRelease="netvision-charts-contract-0.2.0"`, `contractDigest="sha256:<64hex>"`, `draftRevision`, `intent{text ≤ 2000, history ≤ 12}`, `draft` (definição atual ou `null`), `selections`, `allowedToolSchemas` (10 `charts_*`), `guardrails`, `limits` (objeto fechado com perfil e tetos/saldos), `toolResults` (vazio na 1ª volta; nas seguintes `{requestId, stepId, operationId, name, status, output?/error?/message?}`).

- **Canonicalização**: `null`/`undefined` → `null`; primitivos com `JSON.stringify`; arrays pela ordem; objetos com chaves ordenadas (UTF-16), sem `undefined`, sem espaços. `contractDigest = sha256(canonicalJson(allowedToolSchemas))`; `draftDigest = sha256(canonicalJson(draft))`.
- **Não transitam**: credenciais de modelo/aplicação, cookies, tokens MCP, comunidades SNMP, IPs de gestão, e-mails, dados de outros módulos, IDs internos/username, guardrails/identidade como instrução para o modelo.

### 3.3 Resposta 0.2.0 e erros

- Eco obrigatório e exato: `requestId`, `conversationId`, `turnId`, `round`, `draftRevision`, `contractDigest`, `protocolVersion="0.2.0"`; divergência ⇒ `PROVIDER_FAILED` (502), nada é executado.
- `status`: `needs_input` (pergunta, sem ferramenta), `proposes_operations` (1..12 `calls`, executadas localmente pela ordem; recusa individual em `toolResults`), `final_draft` (texto + `draftDigest` obrigatório; ausente/divergente ⇒ 502), `denied` ⇒ 502 sem bloqueio, `cancelled` ⇒ 504, `error{code}` sanitizado ⇒ 502 sem fallback.
- **Harmonização**: 401/HMAC/`kid` inválido ⇒ `PROVIDER_BLOCKED` (503) + kill switch persistente até revisão administrativa; 403/`denied`/429/503/`error` ⇒ 502 sem bloqueio; 504/`cancelled`/timeout ⇒ `AION_CHARTS_TIMEOUT` (504). `503 worker_paused` é pausa administrativa do HERMES, sem bloqueio no NetVision.
- **Retry/idempotência**: chave `(requestId, nonce)`; mesmos bytes ⇒ resposta em cache (`x-hermes-replay: 1`) sem nova inferência; corpo diferente ⇒ 409 `replay_conflict`; `nonce` reutilizado com outro `requestId` ⇒ 409 `nonce_reuse`; retry automático no NetVision opt-in (`maxAttempts` 1..3, omissão 1) só em falha de transporte, nunca em abort/timeout/4xx/5xx/`cancelled`.
- **Cancelamento**: abort fecha a ligação e o worker descarta resposta tardia; `cancelled` não bloqueia.

### 3.4 Quotas e limites (contrato 0.2.0)

| Unidade | F3c (publicada na IMPLANTAR) | F3b (perfil alternativo) |
| --- | ---: | ---: |
| Ferramentas disponíveis | 10 `charts_*` | 10 `charts_*` |
| Chamadas propostas por volta | ≤ 12 (13+ ⇒ 502) | ≤ 12 |
| Chamadas por mensagem | 12 | 12 |
| Voltas por mensagem | 16 | 8 |
| Operações por `charts_apply_operations` | 20 | 20 |
| Operações por mensagem | 76 | 40 |
| Painéis por dashboard | 64 | 24 |
| Consultas por painel | 12 | 12 |
| Variáveis / valores múltiplos | 4 / 8 | 4 / 8 |
| Repeat (valores) / painéis expandidos | 64 / 320 | não suportado |
| Saída por chamada | 1500 (`maxOutputTokens`) | 1500 |
| Tokens por mensagem / por utilizador-dia | 60 000 / 400 000 (ledger) | idem |
| Mensagens/minuto / dia por utilizador | 6 / 120 | idem |
| Pré-visualizações por mensagem | 2 | idem |
| Conversas por utilizador / retenção | 20 / 7 dias | idem |
| Tempo total da mensagem / por chamada | 45 s / 30 s (G07-C2 ajustou envelope operacional para 900 s/300 s e 64 ferramentas/mensagem) | idem |
| Tamanho do corpo | 262 144 B | idem |
| TTL do pedido | 120 s (máx. 300 s; provider 310 s) | idem |

- **G07-C2** ajustou o envelope operacional para **900 s totais**, **300 s por chamada**, **64 chamadas de ferramenta por mensagem** (12 por rodada, 16 rodadas) e preservou os tetos de tokens/segurança; o contrato `0.2.0` em si não foi quebrado (limites são comunicados no envelope e validados no worker/NetVision).
- `userSubject` opaco por operadora/utilizador; conversas isoladas por operadora e utilizador; NetVision recusa uma 2ª mensagem simultânea do mesmo utilizador. O worker mantém quota por `turnId` e governador SQLite próprio (reserva conservadora; cancelamento não subestima consumo; overrun trava o piloto no HERMES).

## 4. Implementação NetVision

- **Provider** (`apps/api/src/infrastructure/chart-aion/gmj-aion-provider.ts`): `name`/`model` `gmj-aion`, protocolo 0.2.0, envelope, HMAC/Bearer separados, `turnId`/`round`, `limits`, `draftDigest` obrigatório, eco alargado, mapeamento de erros, retry idempotente opt-in, `costUsd: null` (custo gerido no HERMES), erros sanitizados, sem fallback.
- **Serviço** (`chart-aion-service.ts`): `ChartAionUser {id, role, username?}`, `CHART_AION_ROLES` (`ADMIN`, `OPERATOR`, `VIEWER`); `isAllowedUser`/`assertAccess`; `status(user)` retorna `enabled`, `provider`, `model`, `reason`, `limits`, `usageToday`, `governance`; `sendMessage` valida RBAC/allowlist/limites, monta contexto, executa o ciclo de voltas com timeout total e por chamada, `AbortController`, incrementa `draftRevision` quando o rascunho muda e audita eventos.
- **Setup/config** (`chart-aion-setup.ts`, `config.ts`): `AION_CHARTS_PROVIDER=gmj-aion`, URL, allowlist obrigatória, arquivos Bearer/HMAC, `AION_CHARTS_DATA_DIR`, kill switch, budgets; validações de caminho/permissões dos arquivos de chave. Providers pagos/OpenCode/lab existem para testes/laboratório, mas o fluxo operacional usa `gmj-aion`; **nenhuma API key de modelo fica no NetVision**.
- **Ferramentas locais** (`tools.ts`): 10 `charts_*` (schemas, `charts_get_draft`, `charts_validate_draft`, `charts_apply_operations`, `charts_set_variable_values`, etc.), allowlist, Zod estrito, `validateChartDashboard`, inventário real da operadora, limites de operações/painéis, feedback estruturado (`ok:false` + `issues`/`version`) e `coveragePercent` 0–100 corrigido.
- **Governador/kill switch**: ledger persistente em `AION_CHARTS_DATA_DIR` (arquivo/instância, orçamento por mensagem/dia, lock de instância), kill switch verificado antes de cada volta; `AION_CHARTS_DISABLED` 503; bloqueio persistente do provider apenas por 401 de identidade; administrador liberta explicitamente.
- **RBAC/allowlist**: `AION_CHARTS_ALLOWED_USERS` obrigatória com provedor `gmj-aion`; `ADMIN` autorizado; `OPERATOR`/`VIEWER` negados (403); status degrada para `enabled:false` para não autorizados. UI `Criar com AION` só aparece para autorizados e com `NEXT_PUBLIC_AION_CHARTS_UI=true` no build.
- **Auditoria**: eventos `aion charts …` em journald/logs sem corpo de prompt/segredo; uso diário/tokens/custo; nenhum dashboard é criado automaticamente.

## 5. Worker, broker, relay e isolamento (HERMES)

- **Worker operacional** (`aion-graficos`, `/docker/hermes-agent-quhl/data/home/workspace/aion-graficos/` no HERMES): container `gmj-aion-g05b-worker` com label `aion-graficos-operacional`, `--network none`, read-only, não-root, sem capacidades, limites de recursos; imagem atual `gmj-aion-charts:operacional-3` (G07-C2); `operacional-2` foi a base do worker real-inventory; imagens/containers antigos preservados para rollback.
- **Sem dependência de laboratório**: o worker operacional não importa `cases.mjs`/inventário sintético nem exige seeds dos canários G00–G06; aceita qualquer pedido real do utilizador. O modelo recebe somente instrução/histórico, rascunho atual sem UID de servidor, `selections`, limites e `toolResults` reais sanitizados (`RESULT_FIELDS` + `safeData` remove `secret/password/token/hmac/managementIp`, limita strings/arrays/profundidade).
- **Skill**: `netvision-graficos` v0.1.0 mantida no HERMES em `/opt/data/skills/netvision-graficos/` (somente leitura no worker); instruções genéricas por operadora, uso de variáveis em vez de IDs literais, recusa de SSH/SQL/mitigação/credenciais, indisponibilidade explícita de métricas, nenhum dado sintético no fluxo operacional.
- **OpenCode Go + DeepSeek**: o worker usa rota de modelo restrita (OpenCode Go, `deepseek-v4.1-flash`, reasoning high) com broker/relay dedicado; sem fallback/MOA nessa modalidade; tokenizer fixado/versionado; Orçamento e governador SQLite no worker.
- **Broker/relay/proxy**: worker sem rede fala com broker via socket Unix em rede interna; o broker (`gmj-aion-charts-broker:operacional-2`) faz saída controlada via relay/proxy para o provedor; o proxy WireGuard (`proxy.py`) prende-se ao IP/interface privada e mantém timeouts alinhados (960 s no G07-C2); o relay mantém timeout próprio (330 s) e o broker calcula deadline com margem. Nenhum segredo de modelo no prompt/worker.
- **WireGuard**: túnel privado `wg-hermes` (IMPLANTAR `10.253.100.2/32`) ↔ `wg-gmj` (HERMES `10.253.100.1/32`), listener 8643 restrito; regra INPUT exata para tráfego de retorno `sport 8643 established`; sem publicação Docker/wildcard; worker sem rede externa.
- **Gate/janela**: `ops.sh window N` (1–3600 s), `pause`, `status`, `rollback`; `AION_ALLOW_CONTINUOUS=0` obrigatório; prazo vencido/arquivo inválido/pausa fecham admissão; worker e broker verificam a política independentemente; `503 worker_paused` fora da janela; overrun do ledger trava o piloto. Tentativas de janela real/modelo pago exigem autorização específica.
- **SQLite/volumes**: estado em volumes dedicados (`gmj-aion-g05a-state`, `gmj-aion-g06-limits`, `gmj-aion-g06-config`, `gmj-aion-g05b-keys`, `gmj-aion-g06-key`, controle `gmj-aion-g05a-control`); backup consistente com admissão pausada; nunca copiar SQLite a quente; não copiar sockets/volumes IPC. Nomes históricos de containers/volumes são compatibilidade, não dependência de laboratório.

## 6. G07-C2 — timeout, orçamento e erros

- **Diagnóstico**: cancelamento em **44,997 s** na rodada 4 causado por `asyncio.timeout(45)` no proxy legado + orçamento de apenas 12 chamadas de ferramenta por mensagem (o modelo gastava as 12 descobrindo métricas/POPs/dispositivos/interfaces antes de criar painel).
- **Correção**: envelope total **900 s**, chamada de modelo **300 s**; 16 rodadas; **64 chamadas de ferramenta por mensagem** e **12 por rodada**; alinhamento de timeouts em frontend/Next/Nginx (960 s na location AION)/API/provider/worker/broker/socket/relay; remoção de constantes legadas conflitantes; erros diferenciados (`AION_CHARTS_TIMEOUT`, `AION_CHARTS_DISABLED`, `PROVIDER_FAILED`, timeout, cancelamento manual, limite de ferramentas, validação, bloqueio de identidade); ledger SQLite conservador em cancelamento (não subestima consumo; reconciliação com `usage` real; overrun trava); otimização de buscas repetidas sem comprometer inventário real.
- **Validação**: API 136 PASS (120 AION + 16 allowlist/rotas); Web 13/13; HERMES Node 16/16; broker Python 4+5 PASS; smoke FAIL=0; sem inferência real na validação final; 51 migrations/118 tabelas/0 dashboards à época; worker/gate pausados (`/readyz` 503).

## 7. G08-A — resolvedor de contexto (preparado)

- **Objetivo**: antes da primeira rodada, obter candidatos de alvo (ex.: enlace MPLS 100G entre S6730/S6750) de forma autenticada e restrita, sem despejar inventário bruto no prompt.
- **Prova de viabilidade no HERMES** (`context-resolver/`): `capture.py` reutiliza somente a classe de transporte read-only do coletor de topologia existente, lê `topology/current/implantar-latest.json` e consultas MCP agrupadas; `resolver.py` projeta candidatos sob autorização injetada; `test_resolver.py` cobre isolamento/negativa; `CONTRATO-G08-A.md` define o contrato proposto.
- **Resultado real**: 8 leituras MCP (mapas, enlaces de um mapa, interfaces de 6 hosts), 4 enlaces, 8 interfaces, 11 candidatos de agregado e 1 parcial excluídos; `mapTelemetryOldestAt` é idade da telemetria, não data de nova descoberta LLDP; `observedAt` herdado não garante instante de descoberta; presença de interface não garante séries na janela.
- **Contrato proposto**:
  - NetVision → resolvedor: `aion-context-request/1` com `requestId`, `turnId`, `operator`, `installationId`, `issuedAt`, `expiresAt`, `scopeRef` autenticada e `selector` tipado (`link`, `interface`, `device`, futuramente `bgpPeer`, `pppoe`, `olt`, `transit`); sem URL/comando/ID de outra instância controlável pelo utilizador.
  - resolvedor → NetVision: `aion-context-candidates/1` com eco de instalação/operadora/request/turn/prazo, fontes, alvos e motivos operacionais; é **sempre candidato, nunca autorização**; cache opcional só no escopo da instância, TTL curto, sem projeção entre utilizadores; sem inferência/agente/banco novo; lacuna para snapshot antigo/ID ambíguo/ponta incompleta.
  - NetVision autoriza antes do prompt: rebusca cada ID na fonte real de gráficos sob a sessão/RBAC, exige `(deviceId, interfaceId)` e correspondência de instalação, verifica catálogo/disponibilidade; se uma ponta não puder ser lida, suprime o enlace inteiro; revalida alvos/revisão na execução das ferramentas.
  - NetVision → worker: negociar `resolvedContext` em versão futura (0.3.0 proposto), no corpo HMAC, vinculado a operadora/instalação/`userSubject`/`turnId`/`expiresAt`, limite inicial 16 KiB, sem IP de gestão/alias bruto/segredos/séries; clientes 0.2.0 continuam inalterados.
- **Alterações NetVision necessárias**: chamar resolvedor externo uma vez antes da 1ª rodada sob flag por instalação e orçamento curto; interpretar somente seletores tipados; fallback para descoberta atual limitada; adaptador de reconciliação em lote sobre `ChartInventory`/executor sob RBAC; carregar disponibilidade do catálogo; não usar credencial MCP como autorização de utilizador; não criar rota de escrita/banco/mapa/serviço paralelo.
- **Gates de staging**: provar amostra positiva `(deviceId, interfaceId)` na fonte de gráficos; utilizador com acesso ao par; utilizador com uma ponta negada; outro operador com ID idêntico; erro de autorização/escopo expirado/ausência de contexto; só então usar dados reais no prompt.
- **Parecer**: **GO** para integração em staging; **NO-GO** para injetar diretamente contexto de candidatos no worker ou considerar ID de MCP como autorização.

## 8. Publicado × homologado × preparado × pendente

| Item | Publicado no código consolidado | Homologado em produção/lab | Pendente / gate |
| --- | --- | --- | --- |
| Contrato 0.2.0, provider `gmj-aion`, sanitização, sem fallback | Sim | Lab: 46/46 + 11/11 | Mudanças de contrato exigem compatibilidade/testes |
| UI `Criar com AION`, RBAC admin-only, confirmação humana | Sim (build com flag) | G07-A/B/C2 | Ativação permanente do worker |
| Worker operacional real-inventory, broker/relay/proxy | Código no HERMES (operacional-3/broker-2/proxy-2) | G05-B/G06/G07-C2 | Gate atual **pausado**; janela/modelo pago exigem autorização |
| G07-C/G07-C2 timeout/tool budget/errors/ledger | Sim (`afffa446`/`ab1db378`) | API 136/Web 13/HERMES 16/broker 4+5 | Acompanhamento de execução real prolongada na janela autorizada |
| G08-A resolvedor de contexto | Não (somente HERMES `context-resolver/`) | Prova de viabilidade local | Integração em staging, contrato 0.3.0, RBAC/fonte de gráficos; **NO-GO** injeção direta |
| Ativação contínua / canário pago | Não | — | NO-GO até autorização escrita/operacional específica |

## 9. Instalação, operação e rollback

- **NetVision (por operadora, opcional)**: configurar `AION_CHARTS_PROVIDER=gmj-aion`, URL via WireGuard, `AION_CHARTS_ALLOWED_USERS`, arquivos Bearer/HMAC `0600` fora do repositório, `AION_CHARTS_DATA_DIR`, limites/timeouts; build Web com `NEXT_PUBLIC_AION_CHARTS_UI=true`; Nginx com timeouts para `/api/charts/v1/aion/` (960 s compatível com 900 s). Sem config, o AION permanece `disabled` e não interfere no núcleo.
- **HERMES**: replicar proxy/relay/redes/volumes/WireGuard antes de usar o instalador; `ops.sh build/install/status/window N/pause/rollback`; preservar imagens de rollback; não copiar segredos no bundle de código; gate inicia pausado.
- **Rollback NetVision**: remover drop-in de config AION, `daemon-reload`, restart da API **e** reiniciar/validar Fast Observer, MCP, MCP-VSI, MCP read-only; AION volta a `disabled`. Rollback de release para `graficos-aion-*` anterior conforme pacote; nenhuma DDL.
- **Rollback HERMES**: `ops.sh pause` e `ops.sh rollback` restauram containers/imagens anteriores fechados, sem zerar SQLite; em migração de host, parar/drenar, backup consistente dos volumes SQLite e restauração com gate `paused`; nunca restaurar saldo antigo sobre instância ativa.
- **Evidências**: relatórios/contratos no HERMES `NetVision-G01…G06` e `aion-graficos/context-resolver/CONTRATO-G08-A.md`; registros locais em `C:\projetos\_g04b`, `_g04c`, `_g05b`, `_g07a` e `C:\projetos\_f34\km\docs\hermes\` (não copiar credenciais/arquivos do HERMES para o Git). Ver [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md).
