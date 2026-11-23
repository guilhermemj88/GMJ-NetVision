# Diagnóstico VSI pela Web usando o motor MCP dedicado

A área **Diagnóstico → Diagnóstico VSI** tem dois mecanismos explícitos: **MCP DEDICADO — novo diagnóstico** (padrão) e **LEGADO — diagnóstico anterior** (preservado, nunca selecionado automaticamente).

## Arquitetura

```
Navegador ──(cookie do operador)──▶ Web (proxy /api) ──▶ API  /api/vsi-mcp/web/*
                                                          │  (backend resolve a conta de serviço; sem credencial no navegador)
                                                          ▼
                                       VsiMcpTools.call(...)  ← MESMO motor/política/broker servidos ao MCP dedicado
                                                          ▼
                                       broker (cofre) → SSH somente leitura (`display …`)
```

- Não existe segundo motor, coletor ou política. A Web usa `VsiMcpTools.call` com a identidade da conta de serviço (`VSI_MCP_SERVICE_ACCOUNTS`, papel OPERATOR, vinculada por id), resolvida **no backend**.
- O navegador nunca recebe senha, token do cliente MCP nem acesso à porta do MCP dedicado. A própria conta de serviço continua **fora** destas rotas (bloqueio central R3.3: lista fechada de 4 rotas).
- Nenhuma migration. Estado das execuções em memória (reiniciar a API descarta os resultados consultáveis).

## Rotas (todas exigem sessão humana ADMIN/OPERATOR; VIEWER = 403)

| Rota | Papel | Função |
|---|---|---|
| `GET /api/vsi-mcp/web/status` | ADMIN/OPERATOR | executor (conta de serviço), equipamentos com perfil MCP vigente, limites |
| `GET /api/vsi-mcp/web/hosts/:hostId` | ADMIN/OPERATOR | `AUTHORIZED`/`NO_PROFILE`/`PROFILE_EXPIRED`/`HOST_DENIED` + ferramentas realmente disponíveis |
| `POST /api/vsi-mcp/web/approvals` | ADMIN | aprovação one-shot (host + VSI) **só** para equipamento autorizado |
| `POST /api/vsi-mcp/web/executions` | ADMIN/OPERATOR | inicia a ferramenta (202 + `executionId`); aprovação validada **antes** de qualquer job |
| `GET /api/vsi-mcp/web/executions[/:id]` | solicitante ou ADMIN | estado, comandos enviados, envelope integral |
| `POST /api/vsi-mcp/web/executions/:id/cancel` | solicitante ou ADMIN | cancela e derruba a sessão SSH |

Rotas `/api/vsi-mcp/{status,approvals,tools}` e as rotas do legado **não mudam**.

## Política

- Deny-by-default: equipamento sem perfil vigente (ex.: S6750 fora do piloto), expirado ou em `VSI_MCP_DENIED_HOST_IDS` (F1A) → recusa antes de aprovação/SSH; nada é ampliado automaticamente.
- Ferramentas ao vivo (`get_vsi_mac_table`, `get_vsi_vlan_encapsulation`, `diagnose_vsi` e `source=LIVE`) exigem aprovação ADMIN de uso único do host/VSI; quem aprovou não executa (a execução é da conta de serviço).
- Schema `.strict()`: nenhum comando livre, nenhum `homologation`; 7 das 8 ferramentas (compare exige duas pontas/aprovações).
- 1 execução por equipamento, no máximo 2 simultâneas, prazo duro de 100 s (a ferramenta tem 90 s).

## Resultado (classificação)

`COMPLETED`, `COMPLETED_NO_DATA`, `SSH_NO_CONCLUSIVE_EVIDENCE`, `SSH_NOT_STARTED`, `PARSER_ERROR`, `NOT_SUPPORTED`, `VSI_NOT_FOUND`, `HOST_NOT_FOUND`, `INVALID_REQUEST`, `HOST_DENIED`, `HOST_NOT_AUTHORIZED`, `EXECUTOR_UNAVAILABLE`, `APPROVAL_MISSING|EXPIRED|USED|SCOPE|SELF`, `BUSY`, `TIMEOUT`, `CANCELLED`, `ERROR`. Ausência de dado nunca é apresentada como falha confirmada do equipamento.

Testes: `apps/api/src/vsi-mcp-web-routes.test.ts`, `vsi-mcp-web-policy.test.ts`; `apps/web/src/components/diagnostics/mcp/*.test.tsx`, `diagnostics-workspace-mcp.test.tsx`.
