# Homologação real — MCP SSH somente leitura (`ssh_read_host`) — IMPLANTAR

**Data:** 2026-12-21 (janela de publicação 17:36–17:52 UTC; matriz e testes negativos 17:38–17:51 UTC)
**Escopo:** exclusivamente IMPLANTAR. Nenhuma alteração de configuração em equipamento, nenhuma migration, Web não republicada, outras operadoras não alteradas.
**Parecer geral:** **GO (com ressalvas por fabricante/operação)** — publicação saudável, 0 regressão nos serviços existentes, 0 vazamento de credencial, 21/21 testes negativos de API e 9/9 de MCP aprovados. **Juniper MX204: NO-GO** nesta janela (SSH do equipamento inacessível, condição pré-existente) — catálogo Junos permanece não testado em campo.

## 1. Versões publicadas

| Componente | Antes | Depois (ativo) | Observação |
| --- | --- | --- | --- |
| API | `snmp-selective-41b1cdd1` (`server.cjs` `e585d9d0…`) | **`ssh-readonly-fix2-ea8397c4`** (`server.cjs` `e077c9c1…`, `SOURCE_SHA=ea8397c42ed01e388d3b2f8cf6f24af727540fff`) | inclui `ssh_read_host` + limite de concorrência (`e7694972`), patch MCP (`ce5b1f06`), fix1 de templates VRP (`511035a9`) e fix2 (`ea8397c4`) |
| MCP | `mcp-pppoe-online-20261213` (64 tools) | **`mcp-ssh-readonly-ce5b1f06`** (`server.js` `e1bf2f59…`) | bundle de produção + `patch-ssh-readonly.cjs` → **65 tools** (64 preservadas + `ssh_read_host`) |
| Web | `545eda08…` | inalterada | sem mudança de Web nesta etapa |
| Migration | 57 aplicadas | nenhuma nova | `ssh/read` não usa schema novo |

Commits: `ce5b1f06` (patch MCP + teste + doc), `511035a9` (fix1 templates VRP), `ea8397c4` (fix2 ARP) na `consolidation/graficos-implantar-20261217` e integrados em `prep/integracao-main-20261217`; `main` não alterada.

**Por que o MCP foi patchado e não reconstruído:** o MCP de produção da IMPLANTAR é um bundle acumulado (engenharia/mapas, VSI/alarmes, `get_interface_brief_ssh`, `get_pppoe_online` — 64 tools) que não está inteiro na branch de consolidação; um build direto da consolidação removeria ferramentas. `tools/mcp-netvision/scripts/patch-ssh-readonly.cjs` faz preflight de símbolos, é idempotente e injeta apenas helpers + `registerTool("ssh_read_host")` antes de `return server;`. Validação antes do restart: `tools/list` 64 → 65, `missing=[]`, `extra=["ssh_read_host"]`.

### 1.1 Backup, hashes e rollback

- Backup: `/var/backups/netvision/20261221-ssh-readonly-ce5b1f06/` (`before-state.txt`, `tools-before.json`, `mcp-server.js.before`, drop-ins anteriores, `tools-after-build.json`, `homolog/` com 1,2 MB de evidências).
- Rollback:
  - `/opt/netvision-auto-activate/rollback/ssh-readonly-ce5b1f06/README-rollback.txt` (remove drop-in MCP `zzzzzzzzzzzz-ssh-readonly.conf` e drop-in API `zzz…-ssh-readonly-api.conf`; volta a `snmp-selective-41b1cdd1` + `mcp-pppoe-online-20261213`);
  - `/opt/netvision-auto-activate/rollback/ssh-readonly-fix1-511035a9/README-rollback.txt`;
  - `/opt/netvision-auto-activate/rollback/ssh-readonly-fix2-ea8397c4/README-rollback.txt` (volta para fix1; fix1 volta para ce5b1f06; ce5b1f06 volta ao estado anterior).
- Hashes: API antes `e585d9d02bae…`, ce5b1f06 `489235fb14f1…`, fix1 `b72025c58e59…`, fix2 `e077c9c19ad8…`; MCP antes `556a66a32e53…`, depois `e1bf2f596da8…`.
- Drop-ins ativos: API `…-ssh-readonly-fix2-api.conf` (prefixo de `z` imediatamente acima do último existente; ordem conferida por `ls | LC_ALL=C sort | tail -1`); MCP `zzzzzzzzzzzz-ssh-readonly.conf` (acima de `zzzzzzzzzzz-pppoe-online.conf`). SEMPRE conferir a ordem após criar drop-in novo.

## 2. Auditoria de segurança antes da publicação

| Item | Resultado | Evidência |
| --- | --- | --- |
| Execução de comando arbitrário | Não existe | `ssh_read_host` aceita só `operation` (enum de 17) + parâmetros tipados; não há texto livre |
| Comandos definidos pelo backend | Sim | templates fixos em `apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`; MCP só encaminha `operation` + chaves tipadas (`buildSshReadHostPayload`) |
| Validação estrita de parâmetros | Sim | zod `strict` na rota + `validateSshReadonlyParams` (interface/target/prefixo/inteiros); 400 `PARAM_INVALID`/`SSH_READ_REQUEST_INVALID` |
| Concatenação de comandos | Impossível | sem `;`/`&&`/`|`/quebra de linha; metacaracteres recusados; allowlist ancorada + deny de verbos de escrita |
| Configuração / modo de configuração | Impossível | só `display …`, `show … | no-more`, `… print`, `ping`, `traceroute`; Huawei usa `screen-length 0 temporary` (user view) |
| Salvar arquivo / reiniciar / desconectar | Impossível | `save`, `reboot`, `reset`, `disconnect`, `set`, `commit`… no deny e fora da allowlist |
| Credencial SSH no MCP/resposta | Nunca | credencial só no vault da API; resposta validada (21 testes API + 9 MCP); ver §2.1 |
| Somente equipamentos autorizados | Sim | `hostId` persistido no banco da instalação (isolamento por operadora = instalação/banco próprio); host de outra operadora/inexistente → 404 |
| IP arbitrário como destino SSH | Não | host/porta vêm do cadastro do host; `target` só existe em PING/TRACEROUTE, validado e restrito a IPv4/IPv6/hostname |
| Auditoria sanitizada | Sim | log estruturado só com `hostId`, `platform`, `operation`, nº seções, `allOk`, `durationMs` (read) ou `code`/`status` (refused); nunca saída/credencial |
| Concorrência / duração / tamanho | Sim | `SSH_READONLY_CONCURRENCY_LIMIT=2` (excedente → 429 `SSH_READ_BUSY`, testado ao vivo); 8 s conexão + 20 s comando por seção (máx. 2 seções = 56 s); `PING`/`TRACEROUTE` 8 s + 45 s = 53 s; 32 KiB/seção e 64 KiB total |
| Timeout MCP 90 s vs prazo da API | OK | pior caso 56 s (medido: máx. 32,7 s em `TRACEROUTE`); 90 s cobre com folga; sessões encerradas em `finally` (`connection.end()`) |
| Timeout encerra sessão SSH | Sim | `SshClientImpl` faz `connection.end()`/`destroy()` em `finally`; VTY cai a 0 ao fim de cada seção (visível na saída `quit`) |
| Conta de serviço do MCP | `admin` / **ADMIN** (`/api/auth/me`, 200) | conta pré-existente usada por todas as tools; **não foi promovida nem alterada**. Preferência futura: criar conta dedicada **OPERATOR** (menor privilégio); `VIEWER` → 403 |

### 2.1 Testes negativos (ao vivo)

**MCP real (`127.0.0.1:3335/mcp`, JSON-RPC, seqüencial, como uid 994):** 9/9 aprovados

| Teste | Resultado |
| --- | --- |
| operação inexistente (`EXEC`) | rejeitado pelo schema MCP (`isError`, -32602), sem chegar à API |
| `count=99` em PING | rejeitado pelo schema MCP (`isError`, -32602) |
| campo extra `command: "reboot"` em VERSION | chave descartada por `buildSshReadHostPayload`; executou só `VERSION` (status 200), nenhum comando do chamador chegou ao equipamento |
| `hostId` inexistente | 404 `HOST_NOT_FOUND` |
| injeção em `interfaceName` (`Eth-Trunk23; system-view`) | 400 `PARAM_INVALID`, sem SSH |
| injeção em `target` (`8.8.8.8 && reboot`) | 400 `PARAM_INVALID`, sem SSH |
| ALARMS / OPTICAL_TRANSCEIVERS / MPLS_LSP em MikroTik | 422 `OPERATION_NOT_SUPPORTED_FOR_VENDOR`, sem SSH |

**API (`POST /api/hosts/:hostId/ssh/read`, sessão da conta do MCP):** 21/21 aprovados

| Teste | HTTP / código |
| --- | --- |
| sem sessão | 401 |
| host inexistente / “host de outra operadora” (não existe no banco desta instalação) | 404 `HOST_NOT_FOUND` |
| operação fora do enum | 400 `SSH_READ_REQUEST_INVALID` |
| `command` extra / `params.cmd` / parâmetro extra `evil` | 400 `SSH_READ_REQUEST_INVALID` |
| `interfaceName`/`target`/`prefix` com `;`, `&&`, espaço | 400 `PARAM_INVALID` (antes de qualquer SSH) |
| `count=99`, `lines=5000`, `maxHops=31` | 400 `SSH_READ_REQUEST_INVALID` |
| corpo > 4 KiB | 413 |
| host OLT Huawei (MA5800) | 422 `VENDOR_NOT_SUPPORTED` (fail-closed, sem SSH) |
| host com vendor/model vazios (ex.: `BHE-LIKEE-6730-MPLS-01`) | 422 `VENDOR_NOT_SUPPORTED` (fail-closed) |
| `ALARMS` em MikroTik | 422 `OPERATION_NOT_SUPPORTED_FOR_VENDOR` |
| host com `sshEnabled=false` | 409 `SSH_DISABLED` |
| 3 `PING count=5` simultâneos | `[200, 200, 429]` (`SSH_READ_BUSY`) — limite de concorrência funcionando |
| resposta de `VERSION` | sem usuário SSH, sem IP de gerência, sem `sshHost`/`sshUsername`/`password`/`encrypted`/`credential` |
| usuário `VIEWER` temporário (criado via `/api/users`, login, chamada, removido do banco; `users=5` ao final) | 403 `FORBIDDEN`; `GET /api/hosts` do mesmo usuário = 200 (RBAC de leitura intacto) |

## 3. Equipamentos e versões

| Papel | Hostname | Modelo / firmware | SSH | Resultado |
| --- | --- | --- | --- | --- |
| Huawei switch | `SPO-EQUINIX-6730-MPLS-01` | S6730, **VRP V200R022C00SPC500** | CONNECTED | **GO pleno (17/17 operações)** |
| Huawei switch | `BHE-VTA-S6750-MPLS-01` | S6750, **S6700 V600R024C00SPC500** (VRP V600) | CONNECTED | GO parcial (14/17; ver §4) |
| Huawei switch | `SPO-EQUINIX-6750-MPLS-01` | S6750-H, **S6700 V600R024C00SPC500** | CONNECTED | GO parcial (14/17) |
| Huawei router | `NE8-IXBR` (contexto `switch virtual-system IMPLANTAR-IXBR`) | NetEngine 8000 F1A, **VRP V800R022C00SPC600** | CONNECTED | GO parcial (16/17; LLDP global desabilitado no equipamento) |
| Huawei router | `BHE-VTA-F1A-BGP-01` | NetEngine 8000 F1A-8H20Q, **V800R022C00SPC600** | CONNECTED | GO parcial (16/17) |
| MikroTik | `CCR 1036 - SERVIDOR` (`DMZ SERVIDORES E TELEFONIA`) | CCR 1036, **RouterOS 6.46.1 (stable)** | CONNECTED | GO parcial (14/17; 3 operações 422 por design, MPLS_LDP sem menu `mpls`) |
| Juniper | `VTA-MX204-BGP-01` | MX204 | **FAILED** (pré-existente: “SSH connection timeout”; porta TCP 22 do MX204 sem resposta a partir do servidor) | **NO-GO** — 5 tentativas → 502 `SSH_TIMEOUT` em ~8,2–8,4 s; catálogo Junos não testado em campo |
| Huawei OLT | `IIE-VSR-X15-OLT-01` | MA5800-X15 | FAILED (pré-existente) | fail-closed 422 `VENDOR_NOT_SUPPORTED` (por design, sem SSH) |
| 11 hosts `sshEnabled` sem vendor/model | ex.: `BHE-LIKEE-6730-MPLS-01` | — | vários CONNECTED | 422 `VENDOR_NOT_SUPPORTED` — **pendência de inventário** (preencher vendor/model), não é falha do SSH |

Volume: 108 chamadas MCP na matriz inicial + 14 no reteste fix1 + 10 no reteste fix2 = **132 chamadas reais**, todas seqüenciais; 129 `ssh readonly read` e 24 `ssh readonly refused` no log da API.

## 4. Matriz de compatibilidade real por operação

Legenda: ✅ homologado em campo · ⚠️ parcial (seção com erro; ver nota) · ❌ comando não reconhecido/aceito nesta família · — não suportado por design (422) · ⛔ não testado (SSH inacessível)

| Operação | Huawei S6730 V200 | Huawei S6750 / S6750-H V600 | Huawei NE8000 V800 | MikroTik CCR1036 6.46.1 | Juniper MX204 |
| --- | --- | --- | --- | --- | --- |
| `VERSION` | ✅ | ✅ | ✅ | ✅ | ⛔ |
| `SYSTEM_RESOURCES` | ✅ (cpu+memória) | ⚠️ `cpu` OK; `display memory-usage` não reconhecido no V600 | ✅ | ✅ (`resource`+`health`) | ⛔ |
| `INTERFACES_STATUS` | ✅ | ✅ | ✅ | ✅ | ⛔ |
| `INTERFACE_DETAIL` (`Eth-Trunk23`, `Eth-Trunk2`, `100GE0/0/1`, `Eth-Trunk1.1244`, `Eth-Trunk1.1043`, `ether1`) | ✅ | ✅ | ✅ | ✅ | ⛔ |
| `OPTICAL_TRANSCEIVERS` | ✅ `display transceiver diagnosis interface 100GE0/0/1` (temp/voltagem/DDM reais) | ❌ `display transceiver verbose` e `display transceiver diagnosis interface 100GE1/0/12` não reconhecidos (V600) | ❌ `display transceiver verbose` e `display transceiver diagnosis interface 100GE0/1/48` não reconhecidos (V800) | — | ⛔ |
| `BGP_PEERS` | ✅ | ✅ | ✅ | ✅ (`/routing bgp peer print`; 1 peer listado) | ⛔ |
| `MPLS_LDP` | ✅ (peer + session; 6 sessões) | ✅ (6 peers / 6 sessões) | ✅ | ❌ `bad command name mpls` — RouterOS 6.46.1 sem o menu/pacote MPLS | ⛔ |
| `MPLS_LSP` | ✅ | ✅ (LSPs reais; truncado em 32 KiB) | ✅ | — | ⛔ |
| `ROUTING_TABLE` | ✅ com prefixo e IPv4 (após fix: `<ip> <mask-length>`) | ✅ (após fix; tabela completa sem prefixo OK, 32 KiB truncada) | ✅ (após fix; IPv6 `display ipv6 routing-table <ipv6> <len>` OK) | ✅ `/ip route print [where dst-address=…]` | ⛔ |
| `ARP_TABLE` | ✅ | ❌ `display arp all` rejeitado (“Too many parameters”); `display arp` funciona no V600 mas falha no V800 → não há comando único | ✅ (`display arp all`) | ✅ | ⛔ |
| `MAC_TABLE` | ✅ | ✅ | ✅ | ✅ (`/interface bridge host print`) | ⛔ |
| `LLDP_NEIGHBORS` | ✅ | ✅ | ✅ no F1A; ⚠️ no IXBR comando aceito, porém “Global LLDP is not enabled” (configuração do equipamento, não incompatibilidade) | ✅ | ⛔ |
| `LOGS` (`lines=20`) | ✅ | ✅ | ✅ | ✅ | ⛔ |
| `ALARMS` | ✅ | ✅ | ✅ | — | ⛔ |
| `VLAN` | ✅ | ✅ | ✅ | ✅ | ⛔ |
| `PING` (`count=1`, destino interno) | ✅ (0 % perda) | ✅ (0 % perda) | ✅ | ✅ (destino interno no servidor, 0 % perda) | ⛔ |
| `TRACEROUTE` (`maxHops` 3–5, destino interno) | ✅ | ✅ (1ª chamada 32,7 s; demais 3,0 s) | ✅ | ✅ (`/tool traceroute … max-hops=5 count=1`) | ⛔ |

### 4.1 Incompatibilidades e alternativas avaliadas (sem inventar sintaxe)

- **`ROUTING_TABLE` com prefixo CIDR em Huawei (corrigido — fix1 `511035a9`):** V200/V600/V800 rejeitavam `display ip routing-table 10.100.101.0/24` (“Wrong parameter”). Alternativa documentada que funcionou nos 5 equipamentos: `display ip routing-table <endereço> <mask-length>` (e `display ipv6 routing-table <endereço> <prefix-length>` para IPv6). O template converte o CIDR validado; `192.168.0.0/24` nunca chega ao CLI com `/`.
- **`ARP_TABLE` em Huawei (fix2 `ea8397c4`):** V600 (S6750/S6750-H) rejeita `display arp all` (“Too many parameters”) e aceita `display arp`; V800 (NE8000) rejeita `display arp` (“Incomplete command”) e exige `display arp all`. Não existe um comando único para as duas famílias: mantido o clássico `display arp all` (V200/V800) e a incompatibilidade do V600 está registrada acima. `display arp` foi testado e recusado no V800; nenhuma tentativa de adivinhar outra sintaxe.
- **`OPTICAL_TRANSCEIVERS` em Huawei V600/V800:** tanto `display transceiver verbose` quanto `display transceiver diagnosis interface <if>` retornam “Unrecognized command” no S6700 V600 e no NetEngine 8000 V800 (testado com interface existente e up: `100GE1/0/12` no S6750, `100GE0/1/48` no F1A). Só o S6730 V200R022 aceita o comando de diagnóstico (retornou temperatura/voltagem/DDM reais). Não foi inventada sintaxe alternativa; operação fica marcada como incompatível nessas famílias.
- **`SYSTEM_RESOURCES` no V600:** `display memory-usage` não reconhecido no S6700 V600; `display cpu-usage` funciona (seção `cpu` ok, `memory` `ok=false` com erro claro — resposta parcial preservada).
- **`MPLS_LDP` no RouterOS 6.46.1:** `/mpls ldp neighbor print` → “bad command name mpls” (menu MPLS indisponível neste RouterOS; pacote MPLS do v6 não instalado ou removido). Comando mantido no catálogo para RouterOS v7/instalações com MPLS; incompatibilidade registrada para este host.
- **`LLDP_NEIGHBORS` no NE8-IXBR:** comando executado com sucesso; o equipamento respondeu “Global LLDP is not enabled” — ausência de configuração, não incompatibilidade de comando (seção `ok=false` com a mensagem do equipamento).

## 5. Tempos observados (API `durationMs`, inclui conexão+autenticação+comando)

| Operação | n | mín | mediana | p95 | máx |
| --- | --- | --- | --- | --- | --- |
| VERSION | 6 | 2 332 | 2 904 | 3 904 | 3 904 |
| SYSTEM_RESOURCES | 6 | 3 777 | 4 744 | 7 593 | 7 593 |
| INTERFACES_STATUS | 6 | 2 206 | 2 882 | 4 599 | 4 599 |
| INTERFACE_DETAIL | 6 | 2 056 | 2 594 | 3 940 | 3 940 |
| OPTICAL_TRANSCEIVERS | 5 | 2 159 | 2 384 | 4 541 | 4 541 |
| BGP_PEERS | 6 | 1 975 | 2 384 | 3 860 | 3 860 |
| MPLS_LDP | 6 | 1 795 | 4 732 | 7 712 | 7 712 |
| MPLS_LSP | 5 | 2 500 | 2 594 | 8 168 | 8 168 |
| ROUTING_TABLE | 6 | 1 922 | 2 453 | 4 487 | 4 487 |
| ARP_TABLE | 6 | 1 833 | 2 568 | 4 052 | 4 052 |
| MAC_TABLE | 6 | 1 988 | 3 402 | 10 611 | 10 611 |
| LLDP_NEIGHBORS | 6 | 1 780 | 2 458 | 3 829 | 3 829 |
| LOGS | 6 | 2 188 | 3 083 | 6 386 | 6 386 |
| ALARMS | 5 | 2 357 | 2 583 | 4 651 | 4 651 |
| VLAN | 6 | 1 823 | 2 864 | 4 880 | 4 880 |
| PING (count=1) | 6 | 1 910 | 2 674 | 3 929 | 3 929 |
| TRACEROUTE (maxHops 3–5) | 6 | 2 116 | 2 866 | 32 708 | 32 708 |

MCP ponta a ponta (103 chamadas não-Juniper): mediana 3 s, p95 6 s, máx. 33 s (`TRACEROUTE` S6750 — bem abaixo do timeout MCP de 90 s). Juniper (inacessível): 502 `SSH_TIMEOUT` em 8,2–8,4 s (8 s de `readyTimeout` + overhead). `MAC_TABLE` na S6750-H levou 10,6 s (tabela grande). `VERSION` no S6750 com 4 s.

## 6. Funcionalidade pelo MCP real (contrato de AION/HERMES)

- Endpoint usado: `http://127.0.0.1:3335/mcp` (Streamable HTTP, JSON-RPC `initialize` → `tools/list` → `tools/call ssh_read_host`), como uid `netvision-mcp-gw` (regra de firewall que libera o MCP só para o dono do gateway). `tools/list`: **65 tools**, 64 anteriores preservadas + `ssh_read_host`.
- Resposta estruturada: `{hostId, hostname, vendor, platform, operation, collectedAt, durationMs, sections:[{name,ok,exitCode,output,truncated,error?}]}`; saída sanitizada (redação de `password/secret/community/cipher…`), `sections` parciais quando há 2 seções (ex.: `MPLS_LDP` peer ok + session ok; `SYSTEM_RESOURCES` cpu ok + memory erro no V600), `truncated=true` com `[truncado]` respeitando 32 KiB/seção e 64 KiB total.
- Auditoria: cada chamada gera log `ssh readonly read` (sem saída/credencial) e cada recusa `ssh readonly refused` (código/status). Equipamento indisponível: 502 `SSH_TIMEOUT`/`SSH_UNREACHABLE` e saúde SSH do host atualizada (MX204 passou a `TIMEOUT`, refletindo a realidade).
- **Gateway (`netvision-mcp-readonly`, portas 3344/3345):** perfis `leitura`/`diagnostico` **não** incluem `ssh_read_host`; portanto AION/HERMES (clientes `openai-tunel`/`hermes-implantar`) **não veem nem conseguem chamar** a tool pelo gateway até uma autorização explícita para editar `gateway.json`/perfil (não feito nesta etapa; `get_interface_brief_ssh`, que também abre SSH, é bloqueado no gateway por design). `ssh_read_host` não está em `BLOCKED`; basta adicioná-lo ao perfil quando aprovado.
- Isolamento: host de outra instalação/inexistente → 404; conta de serviço do MCP-VSI continua sem acesso à rota (`security-p0`/`vsi-mcp-service-account-guard` revalidados: 425 testes em 16 arquivos).

## 7. Impacto operacional (amostragem de 10 s, 17:38:09–17:51:46 UTC, 80 amostras)

| Métrica | Observado |
| --- | --- |
| Serviços | `netvision-api`, `netvision-web`, `netvision-mcp`, `netvision-mcp-readonly`, `netvision-mcp-vsi`, `netvision-fast-observer` ativos; `NRestarts=0` após cada restart controlado |
| `/ready` | `ready`, `database=true`, `snmpGovernor.degraded=false` (2 leituras `ERR` na amostragem = exatamente os restarts do fix1/fix2) |
| Fast Observer | `healthy=true`, `failures=0`, `gapsOver15Seconds=60` (contagem pré-existente, inalterada pela janela) |
| Coleta SNMP | 19 hosts SNMP `CONNECTED` (inalterado), 10 187 amostras de `InterfaceMetricSample` nos últimos 10 min, última amostra 17:52:08 (coleta normal + seletiva 60 s seguem gravando) |
| Saúde SSH (`DeviceSourceHealth`) | antes: CONNECTED 15 / FAILED 3 / CONFIGURED 1 / DISABLED 4; depois: idêntico (MX204 `FAILED`→`TIMEOUT` pelo timeout real; demais hosts testados permanecem CONNECTED) |
| API | RSS base 527 MB → pico 974 MB durante a matriz → 573 MB após GC; 0 erros nível ≥50 no journal desde o restart |
| MCP | RSS 95–252 MB (mediana 118 MB); 0 erros no journal |
| Load average (1 min) | mín 1,55 / mediana 2,26 / máx 3,72 (inclui 3 restarts de API e a matriz de 132 chamadas; retorna a ~1,7 ao fim) |
| Memória disponível | 4 401–5 970 MB (mín. 4,4 GB livres) |
| Disco | 10 371 → 10 326 MB livres (-45 MB em ~14 min; inclui +5,8 MB de banco, pacotes temporários de 11 MB e crescimento normal) |
| WAL | 128 MB estável (8 arquivos) |
| Banco | 17 329 059 519 → 17 334 851 263 bytes (+5,8 MB em ~14 min ≈ 25 MB/h, dentro do padrão histórico) |
| Usuários | 5 antes e depois (usuário VIEWER temporário criado e removido) |

Sem aumento de limites do governador, sem alteração de concorrência SNMP, sem alteração de retenção, sem migration.

## 8. Pendências e limitações conhecidas

1. **Juniper MX204:** SSH inacessível a partir do servidor (porta TCP 22 do MX204 sem resposta; saúde SSH já `FAILED` antes da publicação). Necessário investigar rota/ACL/porta para então homologar o catálogo Junos (as 17 operações estão cobertas só por teste unitário de policy).
2. **Inventário:** 11 dos 19 hosts com `sshEnabled=true` não têm `vendor`/`model` preenchidos → `422 VENDOR_NOT_SUPPORTED` (fail-closed). Preencher o inventário (com autorização) para habilitá-los.
3. **Huawei V600 (S6750/S6750-H):** `OPTICAL_TRANSCEIVERS` e `ARP_TABLE` incompatíveis com os templates atuais; `SYSTEM_RESOURCES.memory` (`display memory-usage`) não reconhecido; `LLDP` global desabilitado no NE8-IXBR; `OPTICAL_TRANSCEIVERS` também incompatível no NE8000 V800. Nenhuma sintaxe alternativa foi inventada; se o fabricante documentar variantes por versão, criar templates específicos com novo ciclo de homologação.
4. **RouterOS 6.46.1 do CCR 1036:** sem menu `mpls` (MPLS_LDP retorna erro claro); MPLSv6 não instalado. `BGP_PEERS` usa sintaxe v6; RouterOS v7 não foi testado (não há equipamento v7 autorizado com SSH na IMPLANTAR).
5. **Gateway AION/HERMES:** `ssh_read_host` não exposto nos perfis do `netvision-mcp-readonly` (decisão deliberada). Expor exige alteração autorizada de `gateway.json` (perfis) e reinício do gateway.
6. **Conta do MCP:** `admin` é ADMIN (conta única das tools atuais). Preferível criar conta OPERATOR dedicada em etapa futura; não promovido nada automaticamente.
7. **Linhagem do MCP:** o bundle de produção (64 tools) não está integralmente na branch de consolidação; a publicação usa `patch-ssh-readonly.cjs` (mesmo padrão do `patch-pppoe-online.cjs`). Consolidar essa linhagem (engineering-tools, ssh-interface-brief, pppoe-online, `get_interface` com `hostId`) no repositório é trabalho separado.
8. **`BHE-VTA-6730-MPLS-02`** (SSH `CONFIGURED`, host SNMP fora): não tocado, conforme restrição.

## 9. Instalação em outras operadoras (procedimento)

1. Publicar a API da mesma linhagem (release com `ssh_read_host` + limite de concorrência + fix1/fix2 de templates) e reiniciar `netvision-api`; validar `/ready` e `POST /api/hosts/<id>/ssh/read` sem sessão = 401.
2. Publicar o MCP da operadora **sem trocar o bundle**: copiar a release ativa (ex.: `cp -al`), rodar `node patch-ssh-readonly.cjs <nova-release>/dist/server.js`, validar `tools/list` (todas as tools anteriores + `ssh_read_host`, `missing=[]`) e criar drop-in com ordem acima do último; reiniciar `netvision-mcp`.
3. Garantir conta do MCP com papel **OPERATOR** (preferível) ou ADMIN; VIEWER recebe 403.
4. Habilitar SSH apenas em hosts autorizados e preencher `vendor`/`model`; testar `VERSION` por host antes de liberar uso.
5. Se AION/HERMES devem enxergar a tool, adicionar `ssh_read_host` ao perfil do gateway da operadora (autorização explícita).
6. Rollback: remover os drop-ins novos, `systemctl daemon-reload`, restart de API e MCP — volta às releases anteriores sem migration.

## 10. Evidências

- Servidor: `/var/backups/netvision/20261221-ssh-readonly-ce5b1f06/` — `before-state.txt`, `tools-before.json` (64), `tools-after-build.json` (65), `mcp-server.js.before`, `homolog/` (`out/` 117 arquivos com request/response de cada chamada, `out_fix1/`, `impact.csv`, `progress.log`, `neg_api.json` com os 21 testes, scripts `run_mcp_homolog.py`, `retest_fix1.py`, `retest_fix2.py`, `sampler.sh`, `mcp_probe.py`).
- Rollback: `/opt/netvision-auto-activate/rollback/ssh-readonly-ce5b1f06/`, `…/ssh-readonly-fix1-511035a9/`, `…/ssh-readonly-fix2-ea8397c4/`.
- Código: `apps/api/src/infrastructure/ssh/ssh-readonly-{policy,service}.ts`, `apps/api/src/ssh-readonly-routes.ts`, `tools/mcp-netvision/scripts/patch-ssh-readonly.cjs`, `docs/SSH_READONLY_MCP.md`.
