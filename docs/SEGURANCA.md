# Segurança — credenciais, RBAC, isolamento e checklist de publicação

Este guia consolida as regras de segurança do GMJ-NetVision e o checklist obrigatório antes de qualquer commit/publicação. Documento complementar de infraestrutura histórica: [`deploy/security/README-SEGURANCA.md`](../deploy/security/README-SEGURANCA.md).

## 1. Princípios

1. **Menor privilégio**: utilizadores/serviços recebem somente o necessário; operações administrativas exigem `ADMIN`; leitura/consulta usa contas de leitura; ferramentas administrativas não são expostas no gateway de produção.
2. **Isolamento por operadora**: toda consulta, dashboard, variável, interface virtual, coleta e credencial pertence a uma operadora; IDs de outra instalação são rejeitados ainda que enviados pelo cliente. `operator` autenticado nunca vem do modelo/payload não confiável.
3. **Segredos fora do Git**: senhas, tokens, chaves SSH privadas, secrets HMAC, credenciais de banco, comunidades SNMP, `.env` reais, dumps de produção e dados sensíveis de clientes nunca são versionados, logados ou incluídos em prompts.
4. **Fail-closed**: ausência/invalidez de credencial, RBAC, lease, flag de segurança ou configuração obrigatória resulta em negação, não em fallback inseguro.
5. **Somente leitura por padrão**: coleta SNMP/SSH, MCP read-only, PPPoE summary e diagnóstico VSI não alteram equipamentos nem desconectam sessões.

## 2. Credenciais e criptografia

- **Credenciais de equipamentos/fontes** (`SnmpCredential`, `SshCredential`, tokens Zabbix etc.): armazenadas como `encryptedPayload` com **AES-256-GCM** (`CredentialVault`, IV aleatório, autenticação). A chave `CREDENTIAL_ENCRYPTION_KEY` é base64 de exatamente 32 bytes, fica fora do banco/Git (secret manager/arquivo restrito) e deve ter rotação planejada.
- A API rejeita salvar novos segredos se `CREDENTIAL_ENCRYPTION_KEY` estiver ausente/inválida. DTOs de leitura expõem apenas `credentialConfigured: boolean`; community, senhas SNMPv3, senha SSH e token Zabbix nunca aparecem em respostas, query strings ou erros públicos.
- **Zabbix**: token somente no backend; `AUTH_FIELD` (padrão Zabbix 6.0) ou `BEARER` conforme ambiente; nunca no frontend (`NEXT_PUBLIC_*`).
- **MCP/MCP-VSI**: credenciais/token em arquivos/volumes restritos; MCP-VSI usa conta de serviço dedicada e socket/allowlist; não reutilizar sessão ADMIN de utilizador. Rotacionar tokens de serviço e revisar permissões.
- **n8n/Telegram**: tokens fora do repositório; firewall restrito por origem (`NETVISION_N8N_ALLOWED_SOURCE_IPS` é defesa em profundidade, não autenticação); TLS/túnel entre n8n e NetVision conforme [`deploy/security/README-SEGURANCA.md`](../deploy/security/README-SEGURANCA.md).
- **Boas práticas**: nunca imprimir segredos em logs/terminais; usar `read -rs`/secret files; remover cópias temporárias; não usar `git add -A` sem revisar; não commitar `.env`, dumps, `*.pem`, `id_*`, `*.key`.

## 3. RBAC, autenticação e operadora

- Sessões com `SESSION_TTL_DAYS` (default 7) e cookie seguro; rotas de API autenticadas por sessão/RBAC. Papéis: `ADMIN`, `OPERATOR`, `VIEWER` (conforme módulo).
- **GRÁFICOS**: `ADMIN` cria/edita/remove dashboards compartilhados e gerencia virtuais/conversões; `VIEWER` consulta e pode alterar período/atualização localmente sem persistir; toda query filtrada por operadora.
- **Mitigação/DDoS**: escrita exige `ADMIN`/`OPERATOR` conforme política; `VIEWER` só status/simulação; `MITIGATION_LIVE_WRITE_ENABLED=true` exige `MITIGATION_MANUAL_ALLOWED_PROFILE_IDS`; `MITIGATION_AUTO_EXECUTION_ENABLED` é kill switch global fail-closed; `MITIGATION_AUTO_REMOVE_ENABLED=0`.
- **PPPoE/MCP**: `get_pppoe_summary` é somente leitura e usa apenas contagem já coletada, com classificação explícita (`CONCENTRATOR`/`OTHER`/`UNKNOWN`, nunca inferida por nome); `search_pppoe_sessions` e histórico só são registrados com `NETVISION_MCP_PPPOE_SESSIONS=1` e coleta real comprovada — ausência de dados é `available=false`, nunca “zero sessões”. Dados de assinante/IP/MAC são mascarados na resposta.
- **AION**: `AION_CHARTS_ALLOWED_USERS` obrigatória com provedor `gmj-aion`; apenas `ADMIN` autorizado; `OPERATOR`/`VIEWER` 403; status degrada para `enabled:false` para não autorizados; `NEXT_PUBLIC_AION_CHARTS_UI` não é controle de segurança (é feature flag de build).
- **Coleta SNMP seletiva** (`/api/snmp/collection/*`, área Web **Coleta SNMP**): leitura para qualquer sessão autenticada, escrita somente `ADMIN` (`403 SNMP_COLLECTION_FORBIDDEN`); `operator` divergente → `409 OPERATOR_SCOPE_VIOLATION`; vínculos de política filtrados por `operator` no SQL; corpo limitado (8–128 KiB), schemas estritos (campos desconhecidos → 400), paginação máxima 200, lote máximo 200, notas até 200 caracteres; `Cache-Control: no-store`; `503` quando a migration não está aplicada; **nenhuma rota executa SNMP/SSH nem comando administrativo**; a coleta em si é somente leitura (GET direcionado aos contadores IF-MIB das interfaces configuradas) e só roda com `SNMP_POLL_SELECTIVE_ENABLED=true`; auditoria em log `snmp collection <action>` sem credenciais.

## 4. Segurança AION/HERMES

- **Credenciais separadas**: Bearer (identidade de serviço) e HMAC-SHA256 do corpo são segredos independentes, arquivos distintos (`AION_CHARTS_GMJ_AION_KEY_FILE`, `AION_CHARTS_GMJ_AION_HMAC_KEY_FILE`), fora do repositório/`.env`, `0400/0600`, caminhos proibidos (`hermes`, `gmj-ai`, `aion-agent`, `n8n`). Rotação com até duas chaves por credencial; 401 genérico; bloqueio persistente do provider só por incidente de identidade (401), libertado explicitamente por administrador.
- **Sem segredos no prompt**: o worker recebe apenas skill, envelope, rascunho, seleções, limites e `toolResults` sanitizados; `userSubject` é opaco (`nv-<32hex>`), nunca username/ID interno; guardrails são instruções do servidor, não autoridade de segurança; prompts/resultados não incluem tokens, comunidades, IPs de gestão ou dados de outros módulos.
- **Execução local**: o HERMES só propõe chamadas `charts_*`; o NetVision valida allowlist + Zod + `validateChartDashboard` + inventário da operadora e executa localmente. Sem SSH/SQL/mitigação/escrita de dashboard no worker; rascunho é autoridade local; `draftDigest` obrigatório em `final_draft`; gravação somente com confirmação humana.
- **Quotas/orçamento/kill switch**: limites de ferramentas/voltas/operações/tokens/mensagens; ledger/governador SQLite no worker (reserva conservadora, reconciliação, overrun trava); governador/kill switch no NetVision verificados antes de cada volta; `AION_CHARTS_DISABLED` 503; sem fallback entre provedores; sem downgrade 0.1.0→0.2.0.
- **Rede**: worker sem rede (`--network none`, read-only, não-root, caps zeradas, seccomp); broker/relay isolados via socket Unix; WireGuard privado IMPLANTAR↔HERMES com listener restrito à interface/IP e regra de retorno exata; sem porta pública/wildcard/Docker publish; firewall/WireGuard só mudam em janela autorizada.
- **Gate/janela**: worker/gate pausado por padrão; `AION_ALLOW_CONTINUOUS=0`; janela `window N` com prazo absoluto e fechamento automático; `503 worker_paused` fora da janela; qualquer janela real/modelo pago exige autorização específica e é registrada.
- **G08-A**: candidatos do resolvedor de contexto são **candidatos**, nunca autorização; NetVision deve revalidar cada ID na fonte real de gráficos sob RBAC da sessão, exigir `(deviceId, interfaceId)` e suprimir enlace inteiro se uma ponta não puder ser lida; `resolvedContext` só em versão negociada (0.3.0 proposto), assinado, limitado a 16 KiB; **NO-GO** para injetar candidatos diretamente no worker.

## 5. MCP, ferramentas administrativas e PPPoE

- O gateway MCP de produção expõe ferramentas de consulta/leitura conforme RBAC; ferramentas de desenvolvimento/administração (`repo_write_file`, `run_build`, migrações, etc.) não devem ser publicadas no gateway externo. Validar lista de ferramentas expostas em cada publicação.
- MCP-VSI dedicado roda com socket/allowlist própria e conta de serviço; não compartilha sessão ADMIN; valida escopo/expiração.
- `get_pppoe_summary`: somente leitura, limite ≤ 200/página, offset limitado pela API, nunca aciona SNMP/SSH, `totals.onlineTotal` soma apenas `CONCENTRATOR` confirmado com leitura fresca (Huawei/MikroTik 180 s; Juniper 660 s); leituras antigas/UNKNOWN/OTHER são rotuladas e não entram no total.
- `search_pppoe_sessions`: código existe, mas registro desligado por padrão; quando indisponível retorna `available=false` com motivo (`SESSION_INVENTORY_DISABLED`/`SESSION_INVENTORY_MIGRATION_PENDING`) e lista vazia, nunca “nenhuma sessão”. Quando habilitado, mascara assinante/IP/MAC e é somente leitura; nunca desconecta sessões.
- **SSH somente leitura (`ssh_read_host`, publicado e homologado na IMPLANTAR em 2026-12-21 — desde 19:06 UTC API/MCP consolidados `mcp-consolidado-aeb6dd9f`; `ssh_read_host` exposto ao cliente Hermes da IMPLANTAR pelo gateway v4 no perfil `ssh_readonly` com os limites do §11 de `SSH_READONLY_MCP.md`; `openai-tunel`/`chatgpt-transicao` sem SSH):** uma única tool MCP com enum fechado de 17 operações; a rota da API (`POST /api/hosts/:hostId/ssh/read`) aceita somente `operation` + parâmetros tipados (nenhum texto livre vira comando) e aplica, antes de qualquer SSH, allowlist positiva por fabricante (`ssh-readonly-policy.ts`) + deny de verbos de escrita + rejeição de multilinha/metacaracteres. Credencial SSH só no servidor; RBAC ADMIN/OPERATOR (VIEWER 403; preferir `OPERATOR` para a conta do `netvision-mcp`); limite de 2 leituras SSH simultâneas por processo (excedente → 429 `SSH_READ_BUSY`, sem fila); saída redigida e limitada (32 KiB/seção, 64 KiB total); log sem saída/segredo; OLT Huawei e fabricante desconhecido recusados (fail-closed). Detalhes em [`SSH_READONLY_MCP.md`](./SSH_READONLY_MCP.md); resultados dos 9 testes negativos MCP + 21 de API (inclui `[200,200,429]` e VIEWER 403) em [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md) §2.1.

## 6. Infraestrutura, rede e banco

- **Portas internas**: API `3333` e Web `3000` apenas loopback; nginx `80`/TLS; painéis expostos somente às redes autorizadas; firewall permanente via `deploy/security/netvision-firewall.sh` (quando adotado).
- **TLS**: obrigatório para acesso externo; HTTPS não faz parte do `nginx.conf` mínimo — configurar certificado/túnel por ambiente; n8n/TLS conforme runbook.
- **Backups**: dumps de produção fora do Git e com permissão restrita; nunca restaurar dump de produção em ambiente público; validar `sha256`/`pg_restore --list`.
- **Banco**: não expor PostgreSQL publicamente; credenciais de aplicação com permissão mínima; `connection_limit` configurado; migrations com backup/preflight; nunca `VACUUM FULL`/`DROP` sem autorização.
- **Logs**: sem segredos/corpo de prompt; redaction na API; revisar logs antes de anexar a relatórios; erros públicos omitem detalhes internos/tokens.

## 7. Checklist obrigatório antes de commit/publicação

Executar na árvore/branch a publicar (o comando é ilustrativo; revisar cada ocorrência, não apenas o exit code):

```bash
# 1. Revisar o que será commitado
git status --short
git diff --cached --stat
git diff --cached

# 2. Procurar padrões de segredos/artefatos proibidos nos arquivos alterados
git diff --cached --name-only | grep -Ei '(^|/)(\.env($|\.)|.*\.(pem|key|p12|pfx|dump|sql|bak|log)|id_rsa|id_ed25519|credentials|secrets?)($|/|\.)'
git diff --cached | grep -Eni '(password|passwd|secret|token|api[_-]?key|hmac|community|authorization:|bearer |BEGIN (RSA|OPENSSH|EC|DSA) PRIVATE KEY|DATABASE_URL=postgres(ql)?://[^<])'

# 3. Confirmar que dumps/logs/.env não estão rastreados
git ls-files | grep -Ei '(\.env$|\.dump$|\.sql$|\.log$|id_rsa|id_ed25519|\.pem$|\.key$)'
```

- Verificar também: nenhuma senha/token em docs, fixtures, exemplos ou screenshots; nenhum dump de produção; nenhuma comunidade SNMP; nenhum dado de cliente (login/IP/MAC/nome); nenhuma chave privada/HMAC; nenhum `.env` real; nenhuma configuração privada de operadora incorporada como obrigatória no núcleo.
- Segredos em exemplos devem ser placeholders (`******`, `<SENHA_FORTE>`, `<TOKEN>`) ou variáveis de ambiente sem valor real.
- Se um segredo for exposto: revogar/rotacionar imediatamente, remover do histórico se necessário (com autorização), registrar incidente sem registrar o valor.
- Não fazer force push, não commitar diretamente na `main`, não incluir artefatos de build/logs grandes.

## 8. Resposta a incidentes

1. Conter: acionar kill switch/desabilitar feature flag (`SNMP_POLL_PARALLEL_ENABLED=false`, pausa do worker AION/HERMES, `MITIGATION_AUTO_EXECUTION_ENABLED` ausente/false) conforme o caso; não alterar equipamentos.
2. Preservar evidências (logs sanitizados, hashes, estado dos serviços) sem copiar segredos.
3. Rotacionar credenciais afetadas (Bearer/HMAC/DB/token Zabbix/MCP) e revisar permissões.
4. Restaurar release/schema apenas pelo rollback documentado; após qualquer restart da API, verificar Fast Observer, MCP, MCP-VSI e MCP read-only.
5. Registrar causa, impacto, correção e ação preventiva em [`HISTORICO_IMPLEMENTACOES.md`](../HISTORICO_IMPLEMENTACOES.md) e atualizar runbooks.

## 9. MCP consolidado, schema estrito e conta de servico (2026-12-21)

- **`ssh_read_host` — campo `command` extra:** o schema MCP agora e `.strict()` (`SSH_READ_HOST_INPUT_SCHEMA` em `tools/mcp-netvision/src/server.ts`; `scripts/patch-ssh-readonly.cjs` tambem emite `.strict()`). Qualquer chave fora de `hostId`, `operation` e dos parametros tipados e **rejeitada pelo MCP antes de chamar a API/SSH** (teste de protocolo MCP real em `src/ssh-readonly-strict.test.ts` comprova zero requisicoes). O payload continua sendo montado por allowlist (`buildSshReadHostPayload`).
- **Classificacao por plataforma:** capacidades nao homologadas retornam `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (422) **antes** de abrir SSH (`ssh-readonly-policy.ts`/`ssh-readonly-service.ts`); nao ha comando novo nem texto livre.
- **Auditoria de privilegios das 65 tools:** nenhuma exige ADMIN. 15 sao de desenvolvimento/administracao local do servidor (`repo_*`, `run_*`, `prisma_*`, `env_status`, `api_health`, `service_*`) e 8 disparam coleta/escrita (`test_host_snmp`, `discover_*`, `poll_host`, `preview_lldp_topology`, `apply_lldp_topology`, `set_bgp_monitoring`): **nunca** expor ao gateway operacional. As 42 restantes sao leitura operacional/engenharia/VSI (`ssh_read_host`, `get_interface_brief_ssh` e 4 VSI LIVE abrem SSH somente leitura). Inventario completo em [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md).
- **Conta do MCP (IMPLANTAR) — ATUALIZADO 2026-12-21:** `netvision-mcp.service` roda com **`svc-mcp-operator` (OPERATOR)** via drop-in `EnvironmentFile=/etc/netvision/mcp-operator.env` (`0600 root`; senha aleatoria gerada na criacao, nunca impressa/versionada); `admin` foi preservada sem remover/rebaixar. A conta `svc-mcp-vsi` (OPERATOR) esta em `VSI_MCP_SERVICE_ACCOUNTS` e o bloqueio central so libera `/api/auth/*` e `/api/vsi-mcp/*` — nao usar para o MCP geral. `svc-mcp-operator` fica **fora** de `VSI_MCP_SERVICE_ACCOUNTS`; o guarda `decideMcpRole` continua exigindo OPERATOR para VSI LIVE e recusando ADMIN. Validacao previa: 18 chamadas operacionais sem 403.
- **Gateway AION/HERMES — ATUALIZADO 2026-12-21:** separacao mantida — MCP administrativo/dev e MCP operacional somente leitura; gateway **v4** publicado na IMPLANTAR (`mcp_gateway.py` SHA-256 `74bda933…`; fonte em `tools/mcp-gateway/`): perfil `ssh_readonly` (`ssh_read_host`, `list_hosts`, `get_host`), `ssh_limits` (6/min por usuario+host, rajada 2/10 s, 20/min, 40/h, concorrencia 2, por host 2, PING/TRACEROUTE 1/min) e `BLOCKED` ampliado; `hermes-implantar` = `diagnostico+ssh_readonly` (**35 tools**; token inalterado); `openai-tunel`/`chatgpt-transicao` sem SSH. Toda requisicao fora do perfil, com campo extra (`command`) ou acima dos limites e recusada antes da API/SSH. ITOP/VNT/SPEEDYWAY nao alteradas.
- **Sem segredos:** nenhuma senha/token foi lida, copiada ou registrada nesta etapa; `admin` foi identificada apenas pelo username no `.env`.

## 10. Publicacao consolidada, gateway v4 e evidencias de seguranca (2026-12-21)

- **Publicacao IMPLANTAR:** API/MCP `mcp-consolidado-aeb6dd9f` compilados do fonte `aeb6dd9f` (sem patch manual); 65 tools com contrato identico (`contractDiffs=[]`); backup/rollback preservados; 0 erros >=50; Web/SNMP/coleta/dashboards sem regressao (GO).
- **Negativos revalidados em producao:** `command` extra rejeitado pelo schema MCP (`-32602`, 22–35 ms, **0** `ssh readonly read`); operacao desconhecida/`count`>5 rejeitados; injecao em `interface`/`target`/`prefix` -> 400 `PARAM_INVALID` (0,14–0,34 s, sem SSH); host inexistente 404; 422 de plataforma/vendor sem abrir SSH (precheck com `lastSuccess` e contador de leituras inalterados); gateway recusa 15 ferramentas bloqueadas, rajada/PING/concorrencia com `SSH_RATE_LIMITED_BURST`/`SSH_RATE_LIMITED_PING_TRACEROUTE`/`SSH_BUSY` sem tocar API/SSH.
- **Auditoria:** journal da API (`ssh readonly read`/`refused` com code/status/operation/hostId, sem saida/comando/segredo) e log JSON do gateway por requisicao (cliente, metodo, ferramenta, ids, decisao, duracao; nunca token). Credenciais lidas apenas em processo; `svc-mcp-operator` guardada em arquivo `0600 root`; `gateway.json` fora do Git e com backup.
- **Documentos:** [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md), [`SSH_READONLY_MCP.md`](./SSH_READONLY_MCP.md) §11, [`tools/mcp-gateway/README.md`](../tools/mcp-gateway/README.md), [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md), [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md).
- **Nao realizado:** alteracao de equipamentos, configuracao/skill do Hermes/AION, publicacao ITOP, alteracao VNT/SPEEDYWAY, migration/retencao, permissao de SSH ao `openai-tunel`.
