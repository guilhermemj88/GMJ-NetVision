# SSH somente leitura para o MCP (`ssh_read_host`)

**Status (2026-12-21): implementado em código e testes — NÃO publicado/deployado.** Nenhuma rota nova está ativa em produção; a publicação exige aprovação e os mesmos cuidados de release das demais mudanças de API/MCP.

Documento de referência da evolução do MCP para consultas SSH **estritamente somente leitura** em equipamentos Huawei VRP, Juniper Junos e MikroTik RouterOS, com **lista fechada de comandos** (allowlist positiva por fabricante), sem texto livre, sem modo de configuração e sem qualquer ação administrativa/desconexão.

## 1. Decisão de exposição

- **Uma única tool MCP `ssh_read_host(hostId, operation, ...params)`** com `operation` em **enum fechado** e parâmetros tipados opcionais (`interfaceName`, `target`, `prefix`, `count`, `maxHops`, `lines`).
- O MCP é só o "cardápio": **a trava fica na API** (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`), que é quem tem a credencial SSH. Nenhum comando montado pelo MCP é aceito; o texto do comando nasce exclusivamente de templates fixos do fabricante.
- Por que tool única: um único ponto de guarda/auditoria/versionamento; o enum aparece no schema (o agente vê exatamente o que pode pedir); evita inflar a lista de tools (a quantidade varia por instância/release — 33 na VNT na última medição); schema plano é mais compatível entre clientes MCP do que uniões discriminadas. Tools compostas de alto nível (ex.: `diagnose_device_ssh`) podem ser adicionadas depois sem quebrar o contrato.

## 2. Catálogo de operações e comandos (templates fixos)

`-` = operação não suportada no fabricante (a API responde `422 OPERATION_NOT_SUPPORTED_FOR_VENDOR`, sem abrir SSH).

| Operação | Parâmetros | Huawei VRP | Juniper Junos | MikroTik RouterOS |
| --- | --- | --- | --- | --- |
| `VERSION` | — | `display version` | `show version \| no-more` | `/system identity print` + `/system resource print` |
| `SYSTEM_RESOURCES` | — | `display cpu-usage` + `display memory-usage` | `show chassis routing-engine \| no-more` + `show system uptime \| no-more` | `/system resource print` + `/system health print` |
| `INTERFACES_STATUS` | — | `display interface brief` | `show interfaces terse \| no-more` | `/interface print` |
| `INTERFACE_DETAIL` | `interfaceName` (obrigatório) | `display interface <if>` | `show interfaces <if> \| no-more` | `/interface print detail where name=<if>` |
| `OPTICAL_TRANSCEIVERS` | `interfaceName` (opcional) | `display transceiver verbose` ou `display transceiver diagnosis interface <if>` | `show interfaces diagnostics optics [<if>] \| no-more` | — |
| `BGP_PEERS` | — | `display bgp peer` | `show bgp summary \| no-more` | `/routing bgp peer print` (RouterOS v6) |
| `MPLS_LDP` | — | `display mpls ldp peer` + `display mpls ldp session` | `show ldp neighbor \| no-more` + `show ldp session \| no-more` | `/mpls ldp neighbor print` |
| `MPLS_LSP` | — | `display mpls lsp` | `show mpls lsp \| no-more` + `show route table inet.3 \| no-more` | — |
| `ROUTING_TABLE` | `prefix` (opcional, IP/CIDR) | `display ip routing-table [<prefix>]` | `show route [<prefix>] \| no-more` | `/ip route print [where dst-address=<prefix>]` |
| `ARP_TABLE` | — | `display arp all` | `show arp \| no-more` | `/ip arp print` |
| `MAC_TABLE` | — | `display mac-address` | `show ethernet-switching table \| no-more` | `/interface bridge host print` |
| `LLDP_NEIGHBORS` | — | `display lldp neighbor brief` | `show lldp neighbors \| no-more` | `/ip neighbor print` (vizinhos MNDP/LLDP) |
| `LOGS` | `lines` (opcional, 1–200, default 50) | `display logbuffer` (saída reduzida às últimas N linhas) | `show log messages \| last <N> \| no-more` | `/log print` (últimas N linhas) |
| `ALARMS` | — | `display alarm active` | `show system alarms \| no-more` | — |
| `VLAN` | — | `display vlan` | `show vlans \| no-more` | `/interface vlan print` |
| `PING` | `target` (obrigatório), `count` (1–5, default 3) | `ping -c <N> <target>` / `ping ipv6 -c <N> <target>` | `ping <target> count <N> \| no-more` / `ping inet6 <target> count <N> \| no-more` | `ping <target> count=<N>` |
| `TRACEROUTE` | `target` (obrigatório), `maxHops` (1–30, default 15; **não suportado em Junos**) | `tracert -m <H> <target>` / `tracert ipv6 -m <H> <target>` | `traceroute <target> \| no-more` | `/tool traceroute <target> max-hops=<H> count=1` |

Notas de fabricante:
- **Huawei VRP**: executado em sessão curta de shell com `screen-length 0 temporary` (user view, não é configuração) seguido de **um** comando. OLT Huawei (`MA5xxx`) e modelos não-VRP (`EA/CX/ME`) são recusados (`VENDOR_NOT_SUPPORTED`).
- **Juniper Junos**: `\| no-more` (e `\| last N` em `LOGS`) fazem parte do template; nenhum outro pipe é aceito. `maxHops` em `TRACEROUTE` é recusado (`PARAM_NOT_ALLOWED`) para não enviar opção de CLI não homologada.
- **Huawei VRP**: `MPLS_LDP` abre duas seções (`display mpls ldp peer` e `display mpls ldp session`); se a versão não reconhecer um dos comandos, só aquela seção volta `ok=false`. `MPLS_LSP` usa `display mpls lsp` (rede MPLS/LDP). O anel MPLS da VNT (LDP não exposto pelo SNMP) é o caso de uso principal de `MPLS_LDP`/`MPLS_LSP`. `display transceiver diagnosis interface <if>` pode ter comportamento/saída diferente por modelo VRP (ex.: pedir confirmação) — validar no teste real (ver §7).
- **Juniper Junos**: `MPLS_LDP` usa `show ldp neighbor` + `show ldp session`; `MPLS_LSP` usa `show mpls lsp` + `show route table inet.3` (rotas sinalizadas LDP/RSVP). Em roteador sem MPLS/RSVP configurado, `show mpls lsp` volta erro de CLI como seção `ok=false` e `inet.3` mostra o que houver.
- **MikroTik RouterOS**: executado pelo canal `exec` (um comando por conexão), só comandos `... print` / `ping` / `/tool traceroute`. `OPTICAL_TRANSCEIVERS`, `ALARMS` e `MPLS_LSP` não têm equivalente um-comando seguro no RouterOS e ficam fora. `MPLS_LDP` usa `/mpls ldp neighbor print` (validar em RouterOS v6/v7 no teste real). `BGP_PEERS` usa a sintaxe do RouterOS v6 (`/routing bgp peer print`); versões v7 podem exigir template próprio (ver §7).
- Saídas variam por modelo/versão; comando não reconhecido no equipamento vira **seção `ok=false`** com erro seguro, sem derrubar a resposta.

## 3. Validação de entrada (nada do chamador entra no comando sem validação)

- `operation`: enum fechado (`VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `INTERFACE_DETAIL`, `OPTICAL_TRANSCEIVERS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `ARP_TABLE`, `MAC_TABLE`, `LLDP_NEIGHBORS`, `LOGS`, `ALARMS`, `VLAN`, `PING`, `TRACEROUTE`); corpo com campo desconhecido (ex.: `command`) é recusado (`400 SSH_READ_REQUEST_INVALID`).
- `interfaceName`: `^[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}$`.
- `target` (ping/tracert): IPv4, IPv6 ou hostname RFC-1123 (`[A-Za-z0-9.-]{1,253}`); nada de espaços, `-inicial`, `;`, `|`, `$`, crases, parênteses.
- `prefix`: IP ou CIDR IPv4/IPv6 válido (octetos/prefixo 0–32 ou 0–128).
- `count` 1–5; `maxHops` 1–30; `lines` 1–200 (inteiros).
- Parâmetro não previsto para a operação → `400 PARAM_NOT_ALLOWED`; obrigatório ausente → `400 PARAM_REQUIRED`; formato inválido → `400 PARAM_INVALID`.
- Guarda de defesa em profundidade (`assertReadonlySshCommand`), executada em **todo** comando antes de qualquer conexão:
  - allowlist positiva ancorada por fabricante;
  - deny explícito de verbos de escrita/administração (`system-view`, `configure`, `configuration`, `commit`, `delete`, `undo`, `reset`, `clear`, `reboot`, `shutdown`, `reload`, `restart`, `kill`, `disconnect`, `set`, `edit`, `save`, `rename`, `remove`, `move`, `copy`, `format`, `install`, `upgrade`, `password`, `snmp-agent`, `user-interface`, `enable`, `disable`, `start`, `stop`, `monitor`, `request`, `erase`, `factory`, `backup`, `restore`, `telnet`, `ftp`, `tftp`, `export`, `import`, `diagnose`, `shell`, `bash`, `python`, …);
  - rejeita multilinha (`\r`, `\n`, `\0`), metacaracteres de shell (`` ` ``, `$`, `&`, `;`, `>`, `<`, `(`, `)`, `{`, `}`, `[`, `]`, `!`, `\`, `"`, `'`, `*`, `?`, `~`, `#`, tab), pipes fora do padrão Junos e comando > 512 caracteres.

## 4. API

`POST /api/hosts/:hostId/ssh/read` (`apps/api/src/ssh-readonly-routes.ts`)

Corpo (limite 4 KiB, schema estrito):
```json
{ "operation": "PING", "params": { "target": "8.8.8.8", "count": 3 } }
```
Resposta `200` (`Cache-Control: no-store`):
```json
{
  "hostId": "host-…", "hostname": "BHE-VTA-S6750-MPLS-01", "vendor": "Huawei", "platform": "HUAWEI_VRP",
  "operation": "PING", "collectedAt": "2026-12-21T17:00:00.000Z", "durationMs": 1234,
  "sections": [{ "name": "ping", "ok": true, "exitCode": 0, "output": "…", "truncated": false }]
}
```

| Situação | HTTP | `code` |
| --- | --- | --- |
| Sem sessão | 401 | — |
| `VIEWER` (somente ADMIN/OPERATOR) | 403 | `FORBIDDEN` |
| Corpo inválido (operação/parametro/tipo/campo extra) | 400 | `SSH_READ_REQUEST_INVALID` |
| Parâmetro obrigatório/ inválido/ não permitido | 400 | `PARAM_REQUIRED` / `PARAM_INVALID` / `PARAM_NOT_ALLOWED` |
| Host inexistente | 404 | `HOST_NOT_FOUND` |
| SSH desabilitado no host | 409 | `SSH_DISABLED` |
| Sem credencial SSH cadastrada | 409 | `SSH_CREDENTIAL_NOT_CONFIGURED` |
| Fabricante/modelo não suportado (inclui OLT Huawei e vendor desconhecido) | 422 | `VENDOR_NOT_SUPPORTED` |
| Operação sem template no fabricante | 422 | `OPERATION_NOT_SUPPORTED_FOR_VENDOR` |
| Falha de transporte SSH | 502 | `SSH_TIMEOUT` / `SSH_AUTH_FAILED` / `SSH_UNREACHABLE` / `SSH_READ_FAILED` |
| Limite de 2 leituras SSH simultâneas no processo da API excedido | 429 | `SSH_READ_BUSY` |
| Guarda interna recusou o comando (não deve ocorrer) | 500 | `COMMAND_NOT_ALLOWED` |

Garantias:
- a credencial SSH é lida do vault (`getDecryptedSshCredentials`) só no servidor e **nunca** aparece em resposta, log ou erro; a mensagem de falha é sempre genérica e segura;
- `DeviceSourceHealth` (fonte `SSH`) é atualizada com `CONNECTED` em leitura concluída e com o estado de transporte (`TIMEOUT`, `AUTH_INVALID`, `UNREACHABLE`, `FAILED`) em falha de conexão — erro de CLI do próprio comando não marca a fonte como falha;
- o log estruturado registra apenas `hostId`, `platform`, `operation`, nº de seções, `allOk`, `durationMs` (nunca a saída nem credenciais);
- saída: redação de segredos comuns (`password=…`, `community: …`, `snmp-agent community read/write …`, `password cipher …`, `cipher simple/complex …`), limite de 32 KiB por seção e 64 KiB no total (`truncated=true`), `LOGS` limitado às últimas `lines` linhas;
- **concorrência:** `SSH_READONLY_CONCURRENCY_LIMIT = 2` — no máximo 2 leituras SSH simultâneas no processo da API (a vaga é ocupada só depois de validados host/fabricante/operação/credencial e liberada em `finally`); excedente → `429 SSH_READ_BUSY`, sem abrir SSH. Não há fila: o chamador tenta novamente;
- **prazo total por operação:** cada seção abre uma sessão curta com no máximo `readyTimeout` 8 s (conexão/autenticação) + `shellTimeoutMs`/`execTimeoutMs` de 20 s (comando) = **28 s por seção**; `PING`/`TRACEROUTE` (seção única) 8 s + 45 s = **53 s**; o máximo do catálogo é 2 seções (`MPLS_LDP` Huawei/Junos, `MPLS_LSP` Junos, `SYSTEM_RESOURCES` Huawei/Junos, `VERSION` RouterOS) = **56 s**. O timeout MCP de 90 s é maior que o pior caso (56 s) mais a sobrecarga de API/vault/health — não cancela operação válida. Sessões são encerradas em `finally` (`connection.end()`) mesmo em timeout.

## 5. MCP

Tool `ssh_read_host` em `tools/mcp-netvision/src/server.ts`:
```
ssh_read_host(hostId, operation, interfaceName?, target?, prefix?, count?, maxHops?, lines?)
```
- `buildSshReadHostPayload` encaminha somente `operation` + chaves tipadas da allowlist (qualquer campo extra que chegue ao handler é descartado — nunca vira comando nem é repassado).
- O MCP continua sem guardar credencial SSH; resposta já sanitizada pelo `sanitize` existente (`password/token/secret/...` → `[REDACTED]`).
- **Prazo upstream (não é 30 s nesta tool):** `apiFetchRaw` usa `resolveUpstreamTimeoutMs(timeoutMs)` — o padrão de 30 s só vale para tools que **não** informam prazo; `ssh_read_host` passa `SSH_READ_HOST_TIMEOUT_MS = 90_000` (maior que os 45 s por comando de `PING`/`TRACEROUTE` na API e que os 40 s de 2 seções de 20 s), do mesmo modo que as tools VSI usam 120 s. O corte de 30 s medido em outras tools é o default delas. O cliente MCP (host do agente) pode ter prazo próprio menor — se ocorrer, ajustar no cliente, não no servidor.
- **Conta do `netvision-mcp`:** precisa ser **OPERATOR** (preferível — menor privilégio) ou **ADMIN**; `VIEWER` recebe `403 FORBIDDEN` em toda chamada. Conferir com `GET /api/auth/me` usando a mesma conta (`NETVISION_MCP_USERNAME`) antes de publicar; se a conta da instância for `VIEWER`, promover ou usar outra conta (com aprovação).
- Exemplos:
```json
{ "hostId": "host-…", "operation": "VERSION" }
{ "hostId": "host-…", "operation": "INTERFACE_DETAIL", "interfaceName": "Eth-Trunk23" }
{ "hostId": "host-…", "operation": "BGP_PEERS" }
{ "hostId": "host-…", "operation": "MPLS_LDP" }
{ "hostId": "host-…", "operation": "MPLS_LSP" }
{ "hostId": "host-…", "operation": "PING", "target": "8.8.8.8", "count": 3 }
{ "hostId": "host-…", "operation": "TRACEROUTE", "target": "2001:db8::1", "maxHops": 10 }
```
- Nenhuma ferramenta administrativa (desconexão PPPoE, mitigação, configuração, `system-view`, `set`, `reset`) é exposta; teste garante que não há `ssh_exec`/`run_command`/`shell`/`disconnect` na lista de tools.

## 6. Arquivos e testes

- `apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts` — enum, resolução fail-closed de fabricante (`resolveSshReadonlyVendor`), validação de parâmetros, templates por fabricante, `assertReadonlySshCommand`, `buildSshReadonlyPlan`.
- `apps/api/src/infrastructure/ssh/ssh-readonly-service.ts` — execução, transporte por fabricante, redação/truncamento, saúde da fonte, `redactSshReadonlyOutput`.
- `apps/api/src/ssh-readonly-routes.ts` — rota `POST /api/hosts/:hostId/ssh/read` (RBAC, schema estrito, mapeamento de erros, `no-store`); registrada em `apps/api/src/routes.ts`.
- `tools/mcp-netvision/src/server.ts` — tool `ssh_read_host`, `SSH_READ_HOST_OPERATIONS`, `SSH_READ_HOST_TIMEOUT_MS`, `resolveUpstreamTimeoutMs`, `buildSshReadHostPayload`.
- `tools/mcp-netvision/scripts/patch-ssh-readonly.cjs` — patch cirúrgico para o **bundle de produção** do MCP (a IMPLANTAR roda um bundle acumulado por patches — engenharia, VSI, alarmes, `get_interface_brief_ssh`, `get_pppoe_online` — que não está inteiro na branch de consolidação; trocar o `dist/` pelo build da consolidação removeria ferramentas). O script valida símbolos, é idempotente e injeta apenas helpers + `registerTool("ssh_read_host")` antes de `return server;`, preservando as 64 tools existentes. Uso: `node patch-ssh-readonly.cjs <release>/dist/server.js`.
- Testes (todos locais, sem produção):
  - `ssh-readonly-policy.test.ts` — 152 testes: resolução de fabricante (inclui OLT/contradição/desconhecido), catálogo exaustivo (17 operações × 3 fabricantes) passando na allowlist, templates (inclui `MPLS_LDP`/`MPLS_LSP` e `MPLS_LSP` indisponível no RouterOS), validação de parâmetros, tentativas de injeção/escrita (`;`, `&&`, `|`, `$()`, crases, redirecionamento, multilinha, verbos proibidos), comando de um fabricante recusado no guard de outro.
  - `ssh-readonly-service.test.ts` — 21 testes: transporte Huawei/Juniper/RouterOS, `screen-length 0 temporary` só no Huawei, `exec` só no RouterOS, recusas antes de qualquer SSH (host/SSH desabilitado/fabricante/operação/parâmetros/credencial), erro de CLI como seção `ok=false`, falhas de transporte mapeadas (sem vazar senha), redação, `LOGS` tail, truncamento por seção e orçamento total, limite de concorrência (2 simultâneas; terceira → `429 SSH_READ_BUSY`; vaga liberada ao terminar).
  - `ssh-readonly-routes.test.ts` — 21 testes: 401/403/200, operação/campo extra/parametro inválido → 400, repasse de `PING`/`MPLS_LDP`/`MPLS_LSP`, mapeamento de erros do serviço (inclui 429 `SSH_READ_BUSY`), `no-store`, ausência de credenciais na resposta.
  - `tools/mcp-netvision/src/server.test.ts` — 16 testes: tool registrada, enum completo (inclui `MPLS_LDP`/`MPLS_LSP`/`PING`/`TRACEROUTE`), sem tools administrativas, `buildSshReadHostPayload` só encaminha parâmetros tipados, prazo upstream explícito de 90 s acima do default de 30 s, patch de produção injeta `ssh_read_host` preservando tools existentes e é idempotente.
  - Suítes existentes revalidadas: `src/infrastructure/ssh/*`, `host-routes.test.ts`, `security-p0-auth-bypass.test.ts` (rota nova nasce protegida pelo hook global) e `vsi-mcp-service-account-guard.test.ts` (conta de serviço do MCP-VSI continua sem acesso à rota nova) — 421 testes passando em 16 arquivos; typecheck API e MCP sem erros; build `tsup` da API OK.

## 7. Limitações e pendências

- **Não publicado**: falta release da API + MCP e drop-in/restart (com aprovação). Nada foi alterado em produção.
- Sem teste real em equipamento ainda; homologação sugerida: 1 host Huawei (ex.: IMPLANTAR), 1 Juniper MX204, 1 MikroTik com SSH habilitado (hoje os 4 MikroTik da VNT estão com `sshEnabled=false`) — somente comandos de leitura, comparando com SNMP/saída manual.
- RouterOS v7 (BGP), `/mpls ldp neighbor print` em RouterOS v6/v7 e `display transceiver diagnosis` em alguns modelos VRP podem exigir template/comportamento próprio — só o teste real em equipamento fecha (o restante já está coberto por seção `ok=false`). `show mpls lsp`/`show ldp session` no Junos e `display mpls ldp session` no VRP dependem de MPLS/LDP habilitado e da versão; comando não reconhecido retorna seção `ok=false` (não quebra a leitura).
- `MAC_TABLE` no Junos usa `show ethernet-switching table` (EX/QFX); em MX o comando não existe e volta `ok=false`. `MAC_TABLE` no RouterOS depende de bridge (`/interface bridge host print`).
- `OPTICAL_TRANSCEIVERS`, `ALARMS` e `MPLS_LSP` indisponíveis no MikroTik nesta versão.
- Sem paginação de saída além do corte por bytes/linhas; `display logbuffer`/`/log print` são reduzidos no servidor.
- A conta de serviço do **MCP-VSI dedicado** continua bloqueada para a rota nova (allowlist própria); o `netvision-mcp` usa a conta configurada em `NETVISION_MCP_USERNAME` — deve ser **OPERATOR** (preferível) ou ADMIN; `VIEWER` → 403.
- Limite de concorrência é por processo da API (2 leituras simultâneas) e não há fila: chamadas concorrentes acima disso recebem `429 SSH_READ_BUSY` e devem ser repetidas pelo chamador.
- Operação `TRACEROUTE` no Junos não aceita `maxHops` (opção de CLI não homologada); usar sem o parâmetro.

## 8. Como adicionar uma operação nova

1. Adicionar o nome em `SSH_READONLY_OPERATIONS` (policy) e no enum do MCP (`SSH_READ_HOST_OPERATIONS`).
2. Definir parâmetros em `PARAMS_BY_OPERATION` e validar em `validateSshReadonlyParams`.
3. Criar o template em `huaweiSections`/`juniperSections`/`mikroTikSections` (ou omitir para "não suportado").
4. Adicionar o padrão ancorado correspondente em `ALLOWED_HUAWEI`/`ALLOWED_JUNIPER`/`ALLOWED_MIKROTIK`.
5. Cobrir com teste de template + tentativa de injeção; rodar `ssh-readonly-policy.test.ts`, `ssh-readonly-service.test.ts`, `ssh-readonly-routes.test.ts` e `tools/mcp-netvision` (`npm test`).

## 9. Checklist de publicação e homologação real (quando aprovado)

1. Congelar `tools/list` da instância antes/depois (quantidade de tools varia por release — 33 na VNT na última medição) e confirmar `ssh_read_host` presente, sem tools administrativas.
2. Confirmar o papel da conta do `netvision-mcp` (`GET /api/auth/me`): `OPERATOR` (preferível) ou `ADMIN`; `VIEWER` → 403.
3. Publicar API + MCP (sem migration, sem flag); validar `/health`, `/ready` e restart limpo.
4. Habilitar SSH em pelo menos 1 host por fabricante (MikroTik exige mudança de config — só com autorização); confirmar `Testar SSH` = `CONNECTED`.
5. Sondar barato → caro: `VERSION` → `INTERFACES_STATUS` → `OPTICAL_TRANSCEIVERS` → `MPLS_LDP`/`MPLS_LSP` → `BGP_PEERS` → `PING count=1` → `TRACEROUTE`; cruzar óptica/status com SNMP e saída manual.
6. Controles negativos: host falso (404), SSH desabilitado (409), campo `command` extra (400), operação fora do enum (400), injeção no `target`/`interfaceName` (400), operação não suportada no fabricante (422), `VIEWER` (403), excesso de concorrência (429 `SSH_READ_BUSY`).
7. Evidência sanitizada por operação e parecer GO/NO-GO por fabricante; registrar no `HISTORICO_IMPLEMENTACOES.md` e em `HOMOLOGACOES_EVIDENCIAS.md`.
