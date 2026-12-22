# SSH somente leitura para o MCP (`ssh_read_host`)

**Status (2026-12-21, 19:06 UTC): PUBLICADO E HOMOLOGADO NA IMPLANTAR na release consolidada.** API e MCP **`mcp-consolidado-aeb6dd9f`** (`SOURCE_SHA=aeb6dd9fc3e896c4c80cf31c38bfb917fac6abd9`; `server.cjs` `3139929c…`, `dist/server.js` `5a3dd0ad…`, 65 tools, `tools/list` identico ao anterior) — substitui as releases `ssh-readonly-fix2-ea8397c4`/`mcp-ssh-readonly-ce5b1f06` da primeira homologacao. Homologacao real consolidada: **S6730 V200 17/17**; S6750/S6750H V600 **15/17** (ARP/OPTICAL 422 de plataforma); NE8000 V800 **16/17** (OPTICAL 422; LLDP parcial no IXBR; F1A com transitorio resolvido); RouterOS 6.46.1 **13/17** (+3 422 por desenho + MPLS ausente); **Juniper MX204 inacessivel (NO-GO)**; OLT e `BHE-VTA-6730-MPLS-02` 422 fail-closed; 9/10 hosts corrigidos 36/36 OK. **`ssh_read_host` ESTA exposto ao cliente Hermes da IMPLANTAR** pelo gateway v4 no perfil `ssh_readonly`, com os limites do §11 (`hermes-implantar` = `diagnostico+ssh_readonly` = 35 tools; `openai-tunel`/`chatgpt-transicao` sem SSH). Relatorios: [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md) e [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md).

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
| `ROUTING_TABLE` | `prefix` (opcional, IP/CIDR) | sem prefixo: `display ip routing-table`; IPv4: `display ip routing-table <ip> <mask-length>` (CIDR convertido; VRP rejeita `/`); IPv6: `display ipv6 routing-table <ipv6> <prefix-length>` | `show route [<prefix>] \| no-more` | `/ip route print [where dst-address=<prefix>]` |
| `ARP_TABLE` | — | `display arp all` | `show arp \| no-more` | `/ip arp print` |
| `MAC_TABLE` | — | `display mac-address` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** no Juniper (comando de switch EX/QFX; MX204: `syntax error`) | `/interface bridge host print` |
| `LLDP_NEIGHBORS` | — | `display lldp neighbor brief` | `show lldp neighbors \| no-more` | `/ip neighbor print` (vizinhos MNDP/LLDP) |
| `LOGS` | `lines` (opcional, 1–200, default 50) | `display logbuffer` (saída reduzida às últimas N linhas) | `show log messages \| last <N> \| no-more` | `/log print` (últimas N linhas) |
| `ALARMS` | — | `display alarm active` | `show system alarms \| no-more` | — |
| `VLAN` | — | `display vlan` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** no Juniper (idem) | `/interface vlan print` |
| `PING` | `target` (obrigatório), `count` (1–5, default 3), `source` (IP literal opcional; Huawei só IPv4, Junos IPv4/IPv6), `routingInstance` (só Junos; `master` recusado) | `ping [-a <src>] -c <N> <target>` / `ping ipv6 -c <N> <target>` | `ping <target> count <N> [source <ip>] [routing-instance <ri>] \| no-more` / `ping inet6 <target> count <N> [source <ip>] [routing-instance <ri>] \| no-more` | `ping <target> count=<N>` |
| `TRACEROUTE` | `target` (obrigatório), `maxHops` (1–30, default 15; **não suportado em Junos**), `source`/`routingInstance` (como em `PING`) | `tracert [-a <src>] -m <H> <target>` / `tracert ipv6 -m <H> <target>` | `traceroute <target> [source <ip>] [routing-instance <ri>] \| no-more` | `/tool traceroute <target> max-hops=<H> count=1` |

Notas de fabricante:
- **Huawei VRP**: executado em sessão curta de shell com `screen-length 0 temporary` (user view, não é configuração) seguido de **um** comando. OLT Huawei (`MA5xxx`) e modelos não-VRP (`EA/CX/ME`) são recusados (`VENDOR_NOT_SUPPORTED`).
- **Juniper Junos**: `\| no-more` (e `\| last N` em `LOGS`) fazem parte do template; nenhum outro pipe é aceito. `maxHops` em `TRACEROUTE` é recusado (`PARAM_NOT_ALLOWED`) para não enviar opção de CLI não homologada.
- **Huawei VRP**: `MPLS_LDP` abre duas seções (`display mpls ldp peer` e `display mpls ldp session`); se a versão não reconhecer um dos comandos, só aquela seção volta `ok=false`. `MPLS_LSP` usa `display mpls lsp` (rede MPLS/LDP). O anel MPLS da VNT (LDP não exposto pelo SNMP) é o caso de uso principal de `MPLS_LDP`/`MPLS_LSP`. **Evidência real (2026-12-21, IMPLANTAR):** `ROUTING_TABLE` com CIDR (`10.100.101.0/24`) é rejeitado com “Wrong parameter” em V200/V600/V800 — o template converte para `<ip> <mask-length>` (funcionou nos 5 hosts; IPv6 OK no NE8000; tabela completa OK no S6750). `ARP_TABLE` usa `display arp all`: OK em V200 (S6730) e V800 (NE8000), **rejeitado no V600 (S6750/S6750-H)** (“Too many parameters”); `display arp` funciona no V600 mas falha no V800 (“Incomplete command”) — não há comando único entre as famílias. `OPTICAL_TRANSCEIVERS` (`display transceiver verbose` / `display transceiver diagnosis interface <if>`) funciona no S6730 V200R022 e retorna **“Unrecognized command”** no S6700 V600 e no NE8000 V800 (testado com interface existente e up). `display memory-usage` não é reconhecido no V600 (só `cpu` volta ok). O `LLDP` do NE8-IXBR respondeu “Global LLDP is not enabled” (configuração do equipamento, não o comando). Matriz completa em [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md) §4.
- **Juniper Junos**: `MPLS_LDP` usa `show ldp neighbor` + `show ldp session`; `MPLS_LSP` usa `show mpls lsp` + `show route table inet.3` (rotas sinalizadas LDP/RSVP). Em roteador sem MPLS/RSVP configurado, `show mpls lsp` volta erro de CLI como seção `ok=false` e `inet.3` mostra o que houver.
- **MikroTik RouterOS**: executado pelo canal `exec` (um comando por conexão), só comandos `... print` / `ping` / `/tool traceroute`. `OPTICAL_TRANSCEIVERS`, `ALARMS` e `MPLS_LSP` não têm equivalente um-comando seguro no RouterOS e ficam fora. `MPLS_LDP` usa `/mpls ldp neighbor print` (validar em RouterOS v6/v7 no teste real). `BGP_PEERS` usa a sintaxe do RouterOS v6 (`/routing bgp peer print`); versões v7 podem exigir template próprio (ver §7).
- Saídas variam por modelo/versão; comando não reconhecido no equipamento vira **seção `ok=false`** com erro seguro, sem derrubar a resposta.

## 3. Validação de entrada (nada do chamador entra no comando sem validação)

- `operation`: enum fechado (`VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `INTERFACE_DETAIL`, `OPTICAL_TRANSCEIVERS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `ARP_TABLE`, `MAC_TABLE`, `LLDP_NEIGHBORS`, `LOGS`, `ALARMS`, `VLAN`, `PING`, `TRACEROUTE`); corpo com campo desconhecido (ex.: `command`) é recusado (`400 SSH_READ_REQUEST_INVALID`).
- `interfaceName`: `^[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}$`.
- `source` (PING/TRACEROUTE): endereço IPv4/IPv6 literal (≠ `target`); recusado em RouterOS e IPv6 em Huawei; `routingInstance` (PING/TRACEROUTE, só Junos): `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, recusa `master` (padrão do Junos rejeitado pelo equipamento) e verbos de escrita.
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
- **concorrência:** `SSH_READONLY_CONCURRENCY_LIMIT = 2` — no máximo 2 leituras SSH simultâneas no processo da API (a vaga é ocupada só depois de validados host/fabricante/operação/credencial e liberada em `finally`); excedente → `429 SSH_READ_BUSY`, sem abrir SSH. Não há fila: o chamador tenta novamente. **Concorrência por host (2026-12-22):** para **Juniper** o limite é **1 operação SSH por equipamento** (`apps/api/src/infrastructure/ssh/ssh-host-gate.ts`, portão em processo compartilhado com o coletor BGP Junos, descoberta de interfaces e LLDP — fail-fast, sem fila, excedente → `429 SSH_READ_BUSY`); Huawei/MikroTik mantêm os limites que já tinham (o `MplsSshGovernor` com orçamento persistente continua valendo para o CLI de MPLS);
- **orçamento total por operação (2026-12-22):** a API não depende mais de somas por seção: `SSH_READONLY_TOTAL_BUDGET_MS = 85_000` é um `AbortController` que cobre handshake + todas as seções; ao abortar, a conexão é **destruída** (`connection.destroy()`) e a resposta é `502 SSH_TIMEOUT`, liberando socket e vaga do host. Envelope: Huawei/MikroTik 8 s + 20 s = 28 s (PING/TRACEROUTE 8 + 45 = 53 s; 2 seções = 56 s); Juniper `readyTimeout` 60 s + 20 s = 80 s (PING/TRACEROUTE 60 + 45 = 105 s no pior caso teórico, abortado em 85 s pela API). Cadeia verificada: **API 85 s < MCP 90 s (`SSH_READ_HOST_TIMEOUT_MS`) < gateway 120 s (`upstream_timeout_seconds`) < Hermes 300 s** (`_DEFAULT_TOOL_TIMEOUT`); não há retry automático no MCP/gateway para timeout (o MCP só repete uma vez em `401` de sessão expirada). Seções `truncated` ou `partial` carregam `status: "TRUNCATED" | "PARTIAL" | "COMPLETE" | "ERROR"` — saída nunca é apresentada como completa quando foi resumida (ex.: `show route summary`).alth — não cancela operação válida. Sessões são encerradas em `finally` (`connection.end()`) mesmo em timeout. **Juniper Junos (MX204, homologado 2026-12-22):** o banner/KEXINIT leva 0,4–38 s (p90 16,6 s), então o `readyTimeout` é **60 s** só para Junos (seção: 60 s + 20 s = 80 s; PING/TRACEROUTE 60 s + 45 s = 105 s, acima do timeout de 90 s do MCP — o MCP corta antes em caso extremo; evitar rajadas por causa do limite de 20 conexões do sshd). `MAC_TABLE`/`VLAN` são 422 no Junos; `show route` sem prefixo excede 20 s no MX204 (usar `prefix`).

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
  - `ssh-readonly-policy.test.ts` — 156 testes: resolução de fabricante (inclui OLT/contradição/desconhecido), catálogo exaustivo (17 operações × 3 fabricantes) passando na allowlist, templates (inclui `MPLS_LDP`/`MPLS_LSP`, `MPLS_LSP` indisponível no RouterOS, `ROUTING_TABLE` Huawei com `<ip> <mask-length>`/IPv6, `display arp all`), validação de parâmetros, tentativas de injeção/escrita (`;`, `&&`, `|`, `$()`, crases, redirecionamento, multilinha, verbos proibidos, CIDR com `/` recusado no comando Huawei), comando de um fabricante recusado no guard de outro.
  - `ssh-readonly-service.test.ts` — 21 testes: transporte Huawei/Juniper/RouterOS, `screen-length 0 temporary` só no Huawei, `exec` só no RouterOS, recusas antes de qualquer SSH (host/SSH desabilitado/fabricante/operação/parâmetros/credencial), erro de CLI como seção `ok=false`, falhas de transporte mapeadas (sem vazar senha), redação, `LOGS` tail, truncamento por seção e orçamento total, limite de concorrência (2 simultâneas; terceira → `429 SSH_READ_BUSY`; vaga liberada ao terminar).
  - `ssh-readonly-routes.test.ts` — 21 testes: 401/403/200, operação/campo extra/parametro inválido → 400, repasse de `PING`/`MPLS_LDP`/`MPLS_LSP`, mapeamento de erros do serviço (inclui 429 `SSH_READ_BUSY`), `no-store`, ausência de credenciais na resposta.
  - `tools/mcp-netvision/src/server.test.ts` — 16 testes: tool registrada, enum completo (inclui `MPLS_LDP`/`MPLS_LSP`/`PING`/`TRACEROUTE`), sem tools administrativas, `buildSshReadHostPayload` só encaminha parâmetros tipados, prazo upstream explícito de 90 s acima do default de 30 s, patch de produção injeta `ssh_read_host` preservando tools existentes e é idempotente.
  - Suítes existentes revalidadas: `src/infrastructure/ssh/*`, `host-routes.test.ts`, `security-p0-auth-bypass.test.ts` (rota nova nasce protegida pelo hook global) e `vsi-mcp-service-account-guard.test.ts` (conta de serviço do MCP-VSI continua sem acesso à rota nova) — **425 testes passando em 16 arquivos**; typecheck API e MCP sem erros; build `tsup` da API OK.

## 7. Limitações e pendências

- **Publicado e homologado na IMPLANTAR em 2026-12-21** (API `ssh-readonly-fix2-ea8397c4`, MCP `mcp-ssh-readonly-ce5b1f06`; evidências em [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md)). **Juniper MX204 ficou NO-GO** (SSH do equipamento inacessível: TCP 45.168.203.250:22 sem resposta; 5 tentativas → 502 `SSH_TIMEOUT` ~8,3 s) — o catálogo Junos segue sem teste real; repetir a homologação quando o SSH estiver acessível.
- **Incompatibilidades reais por firmware (não são bugs de permissão):** V600 (S6750/S6750-H) sem `OPTICAL_TRANSCEIVERS`, sem `ARP_TABLE` (`display arp all` rejeitado; `display arp` funciona no V600 mas o V800 o rejeita, então não há comando único) e sem `SYSTEM_RESOURCES.memory`; NE8000 V800 sem `OPTICAL_TRANSCEIVERS`; RouterOS 6.46.1 do CCR 1036 sem menu `mpls` (`MPLS_LDP` → “bad command name mpls”); IPv6/MPLS/BGP do Junos não testados em campo. Comando não reconhecido retorna seção `ok=false` sem derrubar a leitura.
- **RouterOS v7** (BGP e MPLS) não foi testado — não há equipamento v7 autorizado com SSH na IMPLANTAR. `show mpls lsp`/`show ldp session` no Junos e `display mpls ldp session` no VRP dependem de MPLS/LDP habilitado e da versão.
- **`ssh_read_host` não está exposto no gateway** `netvision-mcp-readonly` (perfis `leitura`/`diagnostico` não incluem a tool) — AION/HERMES não a veem/chamam até autorização explícita para editar `gateway.json`.
- **Inventário:** hosts sem `vendor`/`model` (11 de 19 `sshEnabled` na IMPLANTAR) retornam 422 `VENDOR_NOT_SUPPORTED` (fail-closed).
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

## 9. Checklist de publicação e homologação real (executado na IMPLANTAR em 2026-12-21 — resultados em `HOMOLOGACAO_SSH_READONLY_MCP.md`; usar como roteiro para outras operadoras)

1. Congelar `tools/list` da instância antes/depois (quantidade de tools varia por release — 33 na VNT na última medição) e confirmar `ssh_read_host` presente, sem tools administrativas.
2. Confirmar o papel da conta do `netvision-mcp` (`GET /api/auth/me`): `OPERATOR` (preferível) ou `ADMIN`; `VIEWER` → 403.
3. Publicar API + MCP (sem migration, sem flag); validar `/health`, `/ready` e restart limpo.
4. Habilitar SSH em pelo menos 1 host por fabricante (MikroTik exige mudança de config — só com autorização); confirmar `Testar SSH` = `CONNECTED`.
5. Sondar barato → caro: `VERSION` → `INTERFACES_STATUS` → `OPTICAL_TRANSCEIVERS` → `MPLS_LDP`/`MPLS_LSP` → `BGP_PEERS` → `PING count=1` → `TRACEROUTE`; cruzar óptica/status com SNMP e saída manual.
6. Controles negativos: host falso (404), SSH desabilitado (409), campo `command` extra (400), operação fora do enum (400), injeção no `target`/`interfaceName` (400), operação não suportada no fabricante (422), `VIEWER` (403), excesso de concorrência (429 `SSH_READ_BUSY`).
7. Evidência sanitizada por operação e parecer GO/NO-GO por fabricante; registrar no `HISTORICO_IMPLEMENTACOES.md` e em `HOMOLOGACOES_EVIDENCIAS.md`.

## 10. Compatibilidade por familia/firmware e identidade deterministica (2026-12-21, publicado na IMPLANTAR)

- **Plataforma:** `resolveSshReadonlyPlatform(device)` deriva do cadastro (`vendor`, `model`, `deviceType`): `HUAWEI_S6750_V600` (S6750/S6750-H), `HUAWEI_NE8000_V800` (NE8000/NE8xxx/NE40E/NE20), `HUAWEI_S_V200` (S6730/S6720/S5730/S5735/S5720/S12700/S7700/S9700), `HUAWEI_GENERIC` (fallback historico), `JUNIPER_JUNOS`, `MIKROTIK_ROUTEROS`.
- **Capacidades** (`assertPlatformCapability`, antes de abrir SSH -> HTTP 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`): V600 recusa `ARP_TABLE` e `OPTICAL_TRANSCEIVERS` e executa `SYSTEM_RESOURCES` so com `display cpu-usage`; V800 recusa `OPTICAL_TRANSCEIVERS` e mantem `ARP_TABLE` = `display arp all`; V200 preserva as 17 operacoes homologadas. Detalhes e evidencia em [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md).
- **RouterOS sem MPLS:** `/mpls ...` respondendo `bad command name mpls` vira erro explicito da secao ("MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)"); nao e falha de sintaxe do template.
- **Identidade:** [`device-identity-resolver.ts`](../apps/api/src/infrastructure/ssh/device-identity-resolver.ts) propoe `vendor`/`model`/familia/firmware a partir de `sysDescr`/`sysObjectId` ja coletados por SNMP (reaproveita `selectSnmpProfile`), fail-closed, sem IA e sem gravar banco. Diagnostico dos 11 hosts: `COMPATIBILIDADE_SSH_FABRICANTES.md` §3.1.
- **MCP consolidado:** `tools/mcp-netvision` agora produz as 65 tools pelo build normal; o schema MCP de `ssh_read_host` e `.strict()` (campo extra `command` rejeitado antes da API/SSH) — ver [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md).
- **Checklist §9 atualizado:** a contagem de tools do MCP da IMPLANTAR consolidado e **65** (nao 33); nas demais operadoras, congelar `tools/list` antes/depois.

## 11. Exposicao de `ssh_read_host` no gateway MCP somente leitura (AION/HERMES) — EXECUTADA na IMPLANTAR em 2026-12-21; proposta original preservada abaixo

**Status (IMPLANTAR, 2026-12-21 19:06 UTC): EXECUTADO com adaptacoes.** `netvision-mcp-readonly.service` (usuario `netvision-mcp-gw`, uid 994) roda o gateway **v4** (`mcp_gateway.py` SHA-256 `74bda933…`, fonte em `tools/mcp-gateway/`), escutas `127.0.0.1:3344/3345`, upstream `127.0.0.1:3335/mcp`, timeout 120 s. `gateway.json` (sha `0d125430…` -> `415faadd…`): `profiles.leitura` e `profiles.diagnostico` preservados; **`profiles.ssh_readonly` = [`ssh_read_host`,`list_hosts`,`get_host`]**; **`ssh_limits`** = os defaults do §11 abaixo (6/min por usuario+host, rajada 2, 20/min, 40/h, concorrencia 2, por host 2, PING/TRACEROUTE 1/min); `BLOCKED` ampliado (`preview_lldp_topology` + 8 tools VSI). Cliente **`hermes-implantar`** passou de `profile: diagnostico` para `profiles: [diagnostico, ssh_readonly]` (**token inalterado; nada mudou no Hermes**), expondo **35 tools** (33 de `diagnostico` + `get_pppoe_online` + `ssh_read_host`); `openai-tunel` e `chatgpt-transicao` **inalterados (sem SSH)**; cliente temporario de validacao removido. Validacao real: 0 ferramenta proibida, `command` extra rejeitado em 0,017 s, 15 bloqueadas recusadas, rajada/PING/concorrencia recusadas com `SSH_RATE_LIMITED_*`/`SSH_BUSY` sem tocar API/SSH, `ssh readonly read` 261->267 so para leituras reais; 20 consultas de homologacao pelo gateway com fonte identificada (SSH x SNMP x banco). Rollback: `/opt/netvision-auto-activate/rollback/mcp-gateway-ssh-readonly-20261221/`. **Desvios em relacao a proposta abaixo:** (a) nao foi criado cliente dedicado novo — o proprio `hermes-implantar` recebeu o perfil adicional (token preservado); (b) concorrencia SSH no gateway ficou em **2** (igual ao limite da API), nao 4; (c) `BLOCKED` foi ampliado com `preview_lldp_topology` e as 8 VSI (nao com `api_health`/`service_status`, que sao usados por clientes de leitura/diagnostico). **ITOP/VNT/SPEEDYWAY:** nao aplicado; ITOP depende do Gate G3 (`PLANO_PUBLICACAO_ITOP.md`); o gateway v3 da ITOP nao tem `ssh_readonly`.

**Proposta (a aplicar somente com aprovacao — Gate 4):**

1. **Perfil novo e fechado `ssh_readonly`** no `gateway.json` da operadora, expondo apenas `ssh_read_host` + `list_hosts` + `get_host` (descoberta do `hostId` e confirmacao de `sshEnabled`/fabricante). Todo o resto continua fora por default-deny (o gateway so publica o que esta na lista do perfil). O perfil **nao** inclui as 15 tools de desenvolvimento/admin (`repo_*`, `run_*`, `env_status`, `prisma_migrate_*`, `api_health`, `service_*`), as 8 de disparo/escrita (`test_host_snmp`, `poll_host`, `discover_interfaces`, `discover_bgp`, `discover_lldp_topology`, `preview_lldp_topology`, `apply_lldp_topology`, `set_bgp_monitoring`), `get_interface_brief_ssh` (legado) nem as 4 VSI LIVE.
2. **Cliente dedicado por operadora**: um cliente novo (ex.: `aion-ssh-readonly-implantar`) com o perfil `ssh_readonly`, separado dos clientes atuais; cada operadora tem o seu proprio `gateway.json`, conta de servico e segredo de cliente (Bearer/HMAC) — nunca compartilhados entre IMPLANTAR e ITOP. A superficie administrativa/desenvolvimento continua em MCP separado, sem rota para o gateway operacional.
3. **Defesa em profundidade:** acrescentar ao `BLOCKED` o que ainda nao esta (`poll_host`, `preview_lldp_topology`, `apply_lldp_topology`, `env_status`, `api_health`, `service_status`) e manter o bloqueio de qualquer rota fora de `/api/hosts/:hostId/ssh/read`, `/api/hosts`, `/api/hosts/:hostId` pelo bloqueio central da API quando a conta for listada em `VSI_MCP_SERVICE_ACCOUNTS` (ver ressalva em `CATALOGO_MCP_NETVISION.md` §3.3 — hoje o bloqueio central so cobre contas VSI; alternativa e manter a conta OPERATOR fora dessa lista e confiar no gateway + no guarda de papel da rota SSH, que ja recusa VIEWER).
4. **Limites propostos (por operadora, configuraveis no gateway):**
   - por usuario + equipamento: **6 chamadas/minuto**, rajada 2, no maximo **1 operacao `PING`/`TRACEROUTE` por minuto por host** (count recomendado 1);
   - por usuario: **20 chamadas/minuto** no total e **40 por hora** em diagnostico multi-host (ex.: correlacao de anel MPLS);
   - por equipamento: **4 chamadas simultaneas** no gateway e **2 em voo** na API (limite ja existente `SSH_READONLY_CONCURRENCY_LIMIT = 2`, que responde `429 SSH_READ_BUSY`);
   - prazos: `upstream_timeout_seconds: 120` (gateway) > 90 s (MCP) > `SSH_READONLY_TOTAL_BUDGET_MS` = 85 s (orçamento total da API, incluindo handshake; `AbortController` destrói o socket ao estourar) — nenhum timeout do gateway cancela operacao valida;
   - tamanho: resposta limitada a 64 KiB na API (orcamento por secao/total ja existente) e o gateway nao deve buferizar acima do limite atual.
5. **Auditoria:** o gateway registra evento sanitizado por chamada (timestamp, usuario/cliente, `hostId`, `operation`, duracao, `ok`, codigo de erro HTTP/SSH) sem corpo de resposta e sem credencial; a API ja registra `SourceHealth` e o `ssh_read_host` nao devolve segredo. Alertar para `429 SSH_READ_BUSY`, `422 OPERATION_NOT_SUPPORTED_FOR_PLATFORM` e picos de `502 SSH_TIMEOUT`.
6. **Ordem de ativacao (apos Gate 1 e Gate 4):** (a) publicar API/MCP consolidados; (b) criar `svc-mcp-operator` e validar via MCP real; (c) adicionar o perfil `ssh_readonly` e o cliente dedicado no `gateway.json` com backup do arquivo e `systemctl restart netvision-mcp-readonly`; (d) testes negativos pelo gateway (tool fora do perfil = 403; `command` extra = erro de validacao; `VIEWER` = 403; host de outra operadora/inexistente = 404); (e) so entao liberar o cliente do AION/HERMES. **Rollback:** restaurar o `gateway.json` anterior (backup datado) e reiniciar o servico; remover o cliente desabilita o acesso sem tocar API/MCP.
7. **Fora de escopo nesta proposta:** qualquer tool de execucao de comando no servidor, alteracao de codigo, administracao de servicos, Prisma/banco generico, deploy, gestao de usuarios ou alteracao de configuracao de equipamento — todas continuam bloqueadas e nao entram em nenhum perfil do gateway operacional.

## 12. Orcamento de tempo, concorrencia por host e `resolve_circuit` (2026-12-22 — codigo local, NAO publicado)

### 12.1 Cadeia de timeouts (orçamento coerente entre camadas)

| Camada | Constante / config | Valor | Observacao |
| --- | --- | --- | --- |
| API — orcamento total | `SSH_READONLY_TOTAL_BUDGET_MS` (`ssh-readonly-service.ts`) | **85 s** | `AbortController` cobre handshake + todas as secoes; ao estourar, `connection.destroy()` e `502 SSH_TIMEOUT` |
| API — handshake Juniper | `JUNIPER_READY_TIMEOUT_MS` | 60 s | **somente** `JUNIPER_JUNOS` (banner medido 0,4–37,9 s); Huawei/MikroTik mantem 8 s |
| API — comando | `DEFAULT_TIMEOUT_MS` / `PING_TRACEROUTE_TIMEOUT_MS` | 20 s / 45 s | por secao; efetivamente limitado pelo orcamento total |
| MCP | `SSH_READ_HOST_TIMEOUT_MS` (`server.ts`) | 90 s | `AbortSignal.timeout`; unico retry e em `401` (relogin de sessao), nunca em timeout |
| Gateway | `upstream_timeout_seconds` (`gateway.json`) | 120 s | `urlopen(..., timeout=...)`; limites `ssh_limits` por usuario/host/minuto e `per_host_max_concurrent` |
| Hermes | `_DEFAULT_TOOL_TIMEOUT` (`tools/mcp/common.py`) | 300 s | configuravel no cliente; nao ha prazo por servidor no `config.yaml` |

Pior caso por fabricante (soma real): Huawei `8 + 20 = 28 s` (PING/TRACEROUTE `8 + 45 = 53 s`; 2 secoes `56 s`); Junos `60 + 20 = 80 s` (PING/TRACEROUTE `60 + 45 = 105 s` teorico -> abortado em **85 s** pela API). Nenhum timeout foi aumentado alem do `readyTimeout` 60 s ja homologado; a API passou a cortar total em vez de depender da soma por secao.

### 12.2 Concorrencia por host (`ssh-host-gate.ts`)

- `sshHostConcurrencyLimit(host)`: **Juniper = 1**, demais = `null` (sem limite novo).
- Portao **global do processo** (`getSharedSshHostGate()`) compartilhado por `SshClientImpl` (`hostGate`), portanto vale para `ssh_read_host`, coletor BGP Junos (`JuniperJunosBgpSshProvider`), descoberta de interfaces (`SshInterfaceService`) e LLDP SSH.
- **Fail-fast, sem fila e sem retry:** ocupado -> `SshHostBusyError` -> `429 SSH_READ_BUSY` no `ssh_read_host`; nos coletores a sessao da rodada falha e o ciclo seguinte tenta de novo. Nao ha tempestade de reconexoes contra o sshd (`connection-limit 20` sob inetd).
- **`SSH_READ_BUSY` nao e falha de saude:** ocupacao e estado de execucao; `SshReadonlyService` nao grava `DeviceSourceHealth` (`FAILED`/`TIMEOUT`/`AUTH_INVALID`) nesse caso, o enriquecimento SSH do `SnmpService` pulado por host ocupado nao marca a fonte SSH como `FAILED` (o SNMP segue e `replaceInterfaces` acontece normalmente) e `SshInterfaceService.testConnectivity` sobe `429 SSH_READ_BUSY` em vez de `AUTH_INVALID`/`TIMEOUT`/`FAILED`.
- Liberacao garantida em `finally` (sucesso, erro, timeout e abort). `signal` externo (orcamento total da API) aborta e **destroi** a conexao (antes `end()`), liberando socket e vaga do sshd.
- `SSH_READONLY_CONCURRENCY_LIMIT` global continua **2** para toda a API (o limite por host do Juniper e adicional).
- **Limitacao entre processos:** o portao e a memoria do processo da API. Outra instancia da API, um cron ou um coletor em processo separado nao compartilham o portao em memoria; para 1 sessao/host entre processos seria preciso lease persistente (padrao `MplsSshGovernor`/`MplsSshSessionLog`), nao implementado nesta etapa.

### 12.3 Protecao de consultas de rota no Juniper e classificacao da saida

| Operacao | Sem parametro | Resultado |
| --- | --- | --- |
| `ROUTING_TABLE` Junos | `show route summary \| no-more` | `partial: true`, `status: "PARTIAL"`, `note` orienta usar `prefix`; `show route` completo (1,1 M destinos no MX204) **saiu da allowlist** |
| `ROUTING_TABLE` Junos com `prefix` | `show route <prefix> \| no-more` | `status: "COMPLETE"` (ou `TRUNCATED` se passar de 32 KiB) |

`SshReadonlySectionResult` ganhou `status: "COMPLETE" | "PARTIAL" | "TRUNCATED" | "ERROR"`, `partial?` e `note?`. Saida nunca e apresentada como completa quando e resumo (`PARTIAL`) ou foi cortada (`TRUNCATED`). Erro de CLI (`error:`) -> `ok:false`, `status:"ERROR"`. Os limites de 32 KiB/secao e 64 KiB/total e a redacao permanecem.

`routingInstance: "master"` e aceito como identidade da tabela padrao e **omitido** do comando (`ping ... count N | no-more`), pois o Junos rejeita `routing-instance master`. Qualquer outro nome continua validado e enviado (`routing-instance <nome>`).

Plataforma: `JUNIPER_MX_JUNOS` (modelo `MX*`) concentra o 422 de `MAC_TABLE`/`VLAN`; `JUNIPER_JUNOS` generico (EX/QFX) preserva o template — a restricao do MX nao se generaliza sem homologacao real.

### 12.4 `resolve_circuit` (MCP) / `POST /api/circuits/resolve` — SOMENTE LEITURA, SEM SSH

> **Atualizado em 2026-12-22 para o contrato v2.** A fonte oficial e [`IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md`](./IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md). O texto abaixo e o resumo operacional; o v1 (`FOUND`, `vlanEvidence: JUNOS_UNIT_TAG`) foi removido.

- Entrada estrita: `{ query?, peerAddress?, deviceId?, family?: 'IPV4'|'IPV6', cacheSeconds?: 0..3600 }` (pelo menos `query` ou `peerAddress`; campo extra -> 400).
- Fontes, em ordem: PostgreSQL (`BgpPeer`, `Device`, `Interface`, `Alarm`, `MplsVsi`, historico BGP) -> cache SNMP em processo (TTL) -> SNMP read-only sob demanda (categoria `AUXILIARY`, teto 20 walks/resolucao): IP-MIB `ipAddressTable` (RFC 4293), IP-MIB `ipAddrTable` (RFC 1213, mascara IPv4), IPV6-MIB `ipv6AddrTable` e `jnxBgpM2PeerState` (so Juniper).
- **Nunca abre SSH**, nem para um candidato unico (`verification.ssh.used = false`). Teste ao vivo e chamada explicita a `ssh_read_host` usando `answer.recommendedTest`.
- Status: `RESOLVED | MULTIPLE_CIRCUITS | AMBIGUOUS | INCOMPLETE | NOT_FOUND | STALE`. `MULTIPLE_CIRCUITS` = redundancia legitima do mesmo rotulo; `AMBIGUOUS` = rotulos divergentes/duplicidade (nao escolhe, nao consulta SNMP); `STALE` = BGP > 900 s, trafego > 600 s ou interface > 3600 s.
- Corretude: unidade logica nunca e VLAN (`vlan.outer/inner.status` so `CONFIRMED` com fonte; unidade vira `vlan.inference` `LOGICAL_UNIT_ONLY`/`LOW`); `qinq`/`encapsulamento` `UNKNOWN` sem fonte; peer BGP so por igualdade de IP; sem BGP, exige todos os tokens no mesmo registro; `IDLE` != falha, `UP` != trafego, trafego zero != indisponibilidade.
- Capacidade: `capacity { physical, lag, logical, contracted, reference }`; **`contracted` sempre `UNKNOWN`** (nao inferida da velocidade fisica/LAG); `traffic.utilizationPercent` com `utilizationBasis` (`LAG`/`PHYSICAL`/`UNKNOWN`); `utilizationOfContractedPercent` sempre `null`; RX/TX absolutos preservados; `answer.limitations[]` registra que BGP/SNMP/trafego nao comprovam ausencia de perda/latencia/degradacao ponta a ponta.
- Exemplo homologado (MX204, circuito ITOP): `ae0.3045` ifIndex 730, unidade 3045 (inferencia, nao VLAN confirmada), peer `10.200.200.230` (AS 264385) / local `10.200.200.229` (AS 268568), routing-instance `master` (id 0), `ESTABLISHED`, `utilizationBasis: LAG` (400 Gbps do `ae0`).
- RBAC: `ADMIN`/`OPERATOR`; `VIEWER` -> 403. `Cache-Control: no-store`. Sem credenciais na resposta.
