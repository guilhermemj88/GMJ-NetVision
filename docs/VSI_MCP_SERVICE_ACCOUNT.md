# Conta de serviço do MCP VSI dedicado — bloqueio central (R3.3)

**Problema.** O papel OPERATOR limita o que a conta faz no diagnóstico VSI, mas o hook global da API só exige sessão válida e muitas rotas de escrita não checam papel. Uma conta de serviço OPERATOR teria, portanto, alcance de API muito maior que o uso legítimo do MCP.

**Política (deny-by-default).** Uma identidade marcada como *conta de serviço* só alcança, após o login, estas rotas — método e caminho exatos:

| Método | Rota |
|---|---|
| `POST` | `/api/auth/logout` |
| `GET` | `/api/auth/me` |
| `GET` | `/api/vsi-mcp/status` |
| `POST` | `/api/vsi-mcp/tools/:tool` (somente as 8 ferramentas de `VSI_MCP_TOOLS`) |

(`POST /api/auth/login` é público e anterior à sessão.) Qualquer outra coisa → `403 SERVICE_ACCOUNT_ROUTE_DENIED`, **antes** de qualquer handler: rota não listada, método diferente (inclui `HEAD`), valor de `:tool` fora da lista, ou caminho cru diferente do canônico (codificação `%`, `..`, `//`, `/` final, `;`, caixa). Não há WebSocket na aplicação (pedido de upgrade é encerrado).

**Identidade.** O schema `User` não tem atributo de tipo de conta; **nenhuma migration** foi criada. A conta é reconhecida por:
- `VSI_MCP_SERVICE_ACCOUNTS` — `username` (único e **imutável pela API**: `updateUserSchema` não aceita `username`);
- `VSI_MCP_SERVICE_ACCOUNT_IDS` — `User.id` persistente (cuid, imutável). Opcional na política; a ativação configura **os dois**.

Basta um dos dois (união = mais restritivo). Outra conta OPERATOR, mesmo de nome parecido, só é afetada se seu username/id constar nas listas — não há heurística por papel. Os privilégios dos operadores humanos **não mudam**.

**Imediatismo.** A API relê sessão e usuário no banco a cada requisição: conta desabilitada, sessão removida (logout) ou expirada perdem acesso na hora (`401`).

**Observabilidade.** `GET /api/vsi-mcp/status` informa `serviceAccountGuard: { enforced, accounts, ids, callerIsServiceAccount }`. O log de recusa contém apenas evento, método, padrão da rota, motivo e id do usuário (nunca cookie, corpo, query, username ou credencial).

**Fora do escopo.** As rotas de escrita sem checagem de papel para usuários humanos permanecem como estão (achado de segurança em relatório separado).
