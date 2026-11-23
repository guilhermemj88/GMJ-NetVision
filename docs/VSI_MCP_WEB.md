# Diagnóstico VSI pela Web usando o MCP dedicado

A área **Diagnóstico → Diagnóstico VSI** tem dois mecanismos explícitos: **MCP DEDICADO — novo diagnóstico** (padrão) e **LEGADO — diagnóstico anterior** (preservado, independente, nunca selecionado automaticamente).

## Arquitetura (fluxo único, sem atalho)

```
Navegador ──(cookie do operador)──▶ Web (proxy /api) ──▶ API /api/vsi-mcp/web/*
                                                           │ valida: sessão humana, papel (ADMIN/OPERATOR),
                                                           │ perfil vigente do host (F1A/sem perfil → recusa),
                                                           │ aprovação ADMIN (peek: confere host/VSI/ferramenta, NÃO consome)
                                                           ▼
                                  McpDedicatedClient ── POST 127.0.0.1:3343/mcp  (Bearer = token do cliente MCP,
                                                           │   só no backend; x-correlation-id: web-<uuid>)
                                                           ▼
                                  MCP dedicado (allowlist, F1A negada, limite de concorrência 1, cancelHold)
                                                           │ login como svc-mcp-vsi → POST /api/vsi-mcp/tools/:tool
                                                           ▼
                                  API: guarda da conta de serviço (R3.3) → VsiMcpTools.call
                                       (executor, perfil, aprovação CONSUMIDA aqui, uma vez) → broker → SSH somente leitura
```

- **A API é só intermediária seguro.** `VsiMcpWebExecutions` não importa motor, coletor nem broker: toda execução nova passa pelo socket 3343. Se o MCP dedicado está fora/sem token/recusa o token → resultado `MCP_UNAVAILABLE`, explícito, **sem fallback** para execução direta pela API.
- O navegador nunca recebe senha, token do cliente MCP nem acesso à porta 3343. O token chega à API por `LoadCredential=mcp-client-token:…` (credencial systemd) ou `VSI_MCP_WEB_CLIENT_TOKEN_FILE`; a porta é validada como **loopback** (`VSI_MCP_WEB_MCP_URL`, padrão `http://127.0.0.1:3343`).
- Nenhuma credencial privilegiada nova: reutiliza o token do cliente MCP e a conta `svc-mcp-vsi` já provisionados.
- **Correlação de auditoria** usuário ↔ aprovação ↔ chamada MCP ↔ comando SSH: `correlationId = web-<uuid>` (mostrado na Web) é enviado ao dedicado, repassado à API (`x-correlation-id`), gravado nos eventos `tool-call`/`slot-held` do MCP, nos eventos de comando do motor e nos logs `vsi-mcp-web:` com `requester` e `approvalId`.
- Cancelamento: aborta a chamada ao MCP; o dedicado mantém a vaga (`slot-held`) até a API reportar 0 sessões e novas execuções recebem `BUSY` (sem coleta duplicada). Timeout duro de 100 s.
- Nenhuma migration. Estado das execuções em memória.

## Rotas (todas exigem sessão humana ADMIN/OPERATOR; VIEWER = 403)

| Rota | Papel | Função |
|---|---|---|
| `GET /api/vsi-mcp/web/status` | ADMIN/OPERATOR | estado do executor (inclui `MCP_NOT_CONFIGURED`/`MCP_UNAVAILABLE`), equipamentos com perfil vigente, limites |
| `GET /api/vsi-mcp/web/hosts/:hostId` | ADMIN/OPERATOR | `AUTHORIZED`/`NO_PROFILE`/`PROFILE_EXPIRED`/`HOST_DENIED` + ferramentas disponíveis |
| `POST /api/vsi-mcp/web/approvals` | ADMIN | aprovação one-shot (host + VSI) só para equipamento autorizado |
| `POST /api/vsi-mcp/web/executions` | ADMIN/OPERATOR | valida e **delega ao MCP dedicado** (202 + `executionId`); 503 `MCP_UNAVAILABLE` se o dedicado não responde |
| `GET /api/vsi-mcp/web/executions[/:id]` | solicitante ou ADMIN | estado, comandos enviados, envelope integral, `correlationId` |
| `POST /api/vsi-mcp/web/executions/:id/cancel` | solicitante ou ADMIN | cancela e derruba a sessão |

As rotas `/api/vsi-mcp/{status,approvals,tools}` (usadas pelo MCP dedicado) e as rotas do legado **não mudam**.

## Política

- Deny-by-default em **três camadas**: Web (perfil/F1A), MCP dedicado (`MCP_VSI_ALLOWED_HOST_IDS` + F1A sempre negada) e API (`VSI_MCP_DENIED_HOST_IDS`, perfil, guarda da conta de serviço). S6750 fora do piloto → `NO_PROFILE` na Web e `HOST_NOT_ALLOWED` no MCP.
- Ferramentas ao vivo exigem aprovação ADMIN de uso único do host/VSI; quem aprova não executa; aprovação ausente/expirada/já usada/de outro escopo → recusa sem chamar o MCP (ou recusa vinda da API).
- Schema `.strict()`: nenhum comando livre; 7 das 8 ferramentas (compare exige duas pontas).
- 1 execução por equipamento, no máximo 2 simultâneas na Web, 1 ao vivo no dedicado.

## Resultado (classificação)

`COMPLETED`, `COMPLETED_NO_DATA`, `SSH_NO_CONCLUSIVE_EVIDENCE`, `SSH_NOT_STARTED`, `PARSER_ERROR`, `NOT_SUPPORTED`, `VSI_NOT_FOUND`, `HOST_NOT_FOUND`, `INVALID_REQUEST`, `HOST_DENIED`, `HOST_NOT_AUTHORIZED`, `EXECUTOR_UNAVAILABLE`, `MCP_UNAVAILABLE`, `APPROVAL_MISSING|EXPIRED|USED|SCOPE|SELF`, `BUSY`, `TIMEOUT`, `CANCELLED`, `ERROR`. Ausência de dado nunca é apresentada como falha confirmada do equipamento.

## Testes

- `apps/api/src/vsi-mcp-web-e2e.test.ts` (53): API de laboratório + `createDedicatedServer` REAL (HTTP real em loopback) + rotas Web reais; cobre os 11 cenários de segurança (socket 3343, MCP fora, API sem SSH direto, sem credencial no navegador, aprovação ausente/expirada/consumida, F1A, S6750, perfil piloto, timeout/cancel, legado independente, concorrência/perda de conexão).
- `apps/api/src/vsi-mcp-web-client.test.ts` (25), `vsi-mcp-web-policy.test.ts`; `tools/mcp-netvision/src/vsi-dedicated.test.ts` (30); `apps/web/src/components/diagnostics/mcp/*.test.tsx` (inclui regressão StrictMode).
- `deploy/webmcp-lab/`: API de laboratório (rotas e motor reais, coletor FALSO, `ssh2` substituído por stub que lança em qualquer tentativa SSH) + `lab-e2e.mjs` contra o MCP dedicado empacotado em 127.0.0.1:3343.
