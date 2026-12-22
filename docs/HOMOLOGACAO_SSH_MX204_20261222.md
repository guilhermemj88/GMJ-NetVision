# Homologacao SSH do Juniper MX204 (JUNOS 23.4R2-S7.4) — 2026-12-22

**Escopo:** validacao real, somente leitura, do `VTA-MX204-BGP-01` (IMPLANTAR) apos a correcao do cadastro da porta SSH de 22 para **2222**. Nenhum equipamento foi alterado, nenhuma publicacao foi feita nesta etapa e nenhum comando de escrita foi enviado.

## 1. Causa raiz do `SSH_TIMEOUT` anterior

| Evidencia | Medicao (servidor IMPLANTAR, 2026-12-22) |
| --- | --- |
| Porta cadastrada antes | `Device.sshPort = 22` (errado). TCP/22 para `45.168.203.250`: **timeout** (8–15 s, sem banner); ICMP OK (RTT ~0,9 ms). `show configuration system services ssh` no equipamento confirma **`port 2222; connection-limit 20; rate-limit 20; root-login deny; protocol-version v2;`** |
| Porta corrigida | `Device.sshPort = 2222` (PATCH manual do usuario em 2026-12-22 12:40:22 UTC). TCP/2222: conecta em 0,00 s, banner `SSH-2.0-OpenSSH_9.7` |
| Segundo bloqueio (codigo) | Mesmo com a porta correta, o `ssh2` com `readyTimeout` padrao de **8 s** expirava no handshake (`client-timeout: Timed out while waiting for handshake`, 3/3 tentativas; log `ssh readonly refused SSH_TIMEOUT` 12:42:38 UTC). Causa: o sshd do MX204 (OpenSSH 9.7 sob inetd) leva de **0,4 s a 38 s** para emitir o banner/KEXINIT — 20 medias: min 3,11 s, mediana 8,65 s, p90 16,63 s, max 37,88 s. O KEXINIT em si e imediato depois do banner; algoritmos ofertados sao modernos (sntrup761x25519, curve25519, ecdh, group14/16/18-sha256/512; hostkey rsa-sha2/ecdsa/ed25519; aes-gcm/ctr/chacha) — nao havia incompatibilidade de algoritmos |
| Terceiro bloqueio (transporte) | O sshd limita a **20 conexoes simultaneas** sob inetd (`Number of 2222 connections at max limit (20)`) e a internet escaneia/ataca a porta 2222 o tempo todo (log do MX: `Disconnected from authenticating user root 94.125.103.130`, `43.230.5.42`, etc.). Rajadas de conexoes concorrentes do mesmo cliente (o gateway v4 nao serializa `ssh_read_host` por host; a API limita a 2 simultaneas) podem ocupar/estourar o limite e causar handshake lento/timeout. Medido: apos a primeira sessao bem-sucedida em 13:39:24 UTC (`VERSION` via MCP, 5,82 s, HTTP 200), uma matriz sequencial imediata recebeu 502 `SSH_TIMEOUT` em 14 chamadas seguidas (~8,3 s cada) enquanto o limite/estado do sshd se recuperava |

**Conclusao:** a falha original era **dois** problemas somados — porta cadastrada errada (22 em vez de 2222) **e** `readyTimeout` de 8 s insuficiente para o banner lento do MX204. O terceiro efeito (limite de 20 conexoes sob inetd/rajadas) e operacional e deve ser tratado com serializacao/espacamento e `readyTimeout` estendido.

## 2. Correcoes aplicadas no codigo oficial (nao publicadas)

| Arquivo | Mudanca |
| --- | --- |
| `apps/api/src/infrastructure/ssh/ssh-readonly-service.ts` | `JUNIPER_READY_TIMEOUT_MS = 60_000` passado como `readyTimeout` do `SshClientImpl` **somente** para `JUNIPER_JUNOS` (Huawei/MikroTik mantem 8 s). `timeoutMs` da secao permanece 20 s (PING/TRACEROUTE 45 s); teto real ~timeoutMs + 60 s |
| `apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts` | `JUNIPER_JUNOS`: `MAC_TABLE` e `VLAN` viram **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** (comandos de switch EX/QFX; no MX204 dao `syntax error` e o eco pos-comando chega a ser executado como comando); novos parametros tipados `source` (IP literal; Huawei IPv4 `-a`, Junos `source` IPv4/IPv6; RouterOS e Huawei IPv6 recusados) e `routingInstance` (somente Junos, nome `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, `master` recusado — e o padrao e o equipamento o rejeita); allowlists atualizadas |
| `apps/api/src/ssh-readonly-routes.ts` | schema estrito aceita `source` (max 45) e `routingInstance` (max 64) |
| `tools/mcp-netvision/src/server.ts` + `scripts/patch-ssh-readonly.cjs` + `deploy/vnt-backport-ssh-readonly/patch-ssh-readonly.cjs` | `SSH_READ_HOST_PARAM_KEYS` e schema `.strict()` incluem `source`/`routingInstance`; descricao atualizada |
| `apps/api/src/host-routes.ts` | `sshUpdateInput` no PATCH: `ssh.port` **opcional**; ausente preserva a porta atual |
| `apps/api/src/infrastructure/persistence/prisma-host-repository.ts` | `updateHost`: `sshPort: input.ssh.port ?? existing.sshPort` e credencial com `input.ssh.port ?? existing.sshPort`; criacao mantem default 22 |
| `apps/api/src/infrastructure/persistence/demo-map-repository.ts` | `applySsh`: `input.port ?? host.ssh?.port ?? 22` |
| `packages/shared/src/types.ts` | `UpdateHostInput.ssh.port` opcional |

Testes: `ssh-readonly-policy.test.ts` **184/184**, `ssh-readonly-service.test.ts` **27/27**, `ssh-client-impl.test.ts` **25/25**, `ssh-readonly-routes.test.ts` **21/21**, suite `infrastructure/ssh` **391/391**, `host-routes.test.ts` **13/13** (inclui 4 casos novos de preservacao de porta), `prisma-host-repository.test.ts` + `app.test.ts` **58/58**, MCP `server.test.ts` **16/16** e `ssh-readonly-strict.test.ts` **4/4**, `npm run build` do MCP OK.

## 3. Homologacao real do MX204 (JUNOS 23.4R2-S7.4, hostname real `BHE-VTA-MX204-BGP-01`)

Sessao unica via `ssh2` com `readyTimeout` 60 s (equivalente ao codigo novo), sequencial, somente comandos do catalogo. Resultado bruto: `session-state/.../files/mx204-homologacao-20261222/mx204-homolog.json`.

| Operacao | Comando | Resultado | Observacao |
| --- | --- | --- | --- |
| `VERSION` | `show version \| no-more` | **OK** (32,4 s) | `Model: mx204`, `Junos: 23.4R2-S7.4`. Tambem **OK via MCP `ssh_read_host`** (HTTP 200, 2,55 s, `platform: JUNIPER_JUNOS`) apos a correcao da porta |
| `SYSTEM_RESOURCES` | `show chassis routing-engine` + `show system uptime` | **OK** | RE temp 42 C, DRAM 16328 MB, memoria 22%, CPU 5 s: user 10%, kernel 5%, idle 84%; uptime 48d 22h; load 0.97/0.90/0.89 |
| `INTERFACES_STATUS` | `show interfaces terse` | **OK** (50 KB) | saida dentro do limite de 32 KiB/secao (truncada) |
| `INTERFACE_DETAIL` `ae0.3045` | `show interfaces ae0.3045` | **OK** | `Logical interface ae0.3045 (Index 471) (SNMP ifIndex 730)`, `Description: ITOP`, `VLAN-Tag 0x8100.3045`, `inet MTU 9194`, `Destination: 10.200.200.228/30, Local: 10.200.200.229, Broadcast: 10.200.200.231`, IPv6 `2804:532c:0:1::148/126` local `::149`, `fe80::/64` |
| `OPTICAL_TRANSCEIVERS` (sem e com interface `et-0/0/0`) | `show interfaces diagnostics optics [et-0/0/0]` | **OK** (25 KB) | o MX204 suporta optica via SSH (`Module temperature 38 C`, `Module voltage 3.234 V`, alarms Off) |
| `BGP_PEERS` | `show bgp summary \| no-more` | **OK** | 72 grupos, 81 peers, 11 down; `10.200.200.230 AS 264385 ... 1w3d ... Establ`, `inet.0: 1/1/1/0` |
| `MPLS_LDP` | `show ldp neighbor` + `show ldp session` | **OK** | `LDP instance is not running` (LDP nao habilitado no equipamento — estado valido, sem erro) |
| `MPLS_LSP` | `show mpls lsp` + `show route table inet.3` | **OK** | `MPLS not configured`; inet.3 vazio (equipamento sem MPLS) |
| `ROUTING_TABLE` com `prefix` (`10.200.200.228/30`) | `show route 10.200.200.228/30 \| no-more` | **OK** | `Direct via ae0.3045`; `10.200.200.229/32 Local via ae0.3045`; `Local AS: 268568` |
| `ROUTING_TABLE` sem prefixo | `show route \| no-more` | **TIMEOUT** (nao contabilizado) | 1,1 M destinos / 4,8 M rotas — excede 20 s; usar `prefix` (como nos Huawei de tabela cheia) |
| `ARP_TABLE` | `show arp \| no-more` | **OK** (256 KB, truncado) | normal |
| `MAC_TABLE` | `show ethernet-switching table` | **NAO SUPORTADA** | `syntax error, expecting <command>` — comando de EX/QFX; virou **422** de plataforma no codigo |
| `LLDP_NEIGHBORS` | `show lldp neighbors \| no-more` | **OK** (vazio) | `show lldp`: `LLDP : Disabled` (estado do equipamento) |
| `LOGS` `lines 50` | `show log messages \| last 50 \| no-more` | **OK** | normal |
| `ALARMS` | `show system alarms \| no-more` | **OK** | 1 alarme ativo: `PEM 0 Not Powered` (Major, desde 2026-11-03) |
| `VLAN` | `show vlans` | **NAO SUPORTADA** | `syntax error` — comando de EX/QFX; virou **422** de plataforma no codigo |
| `PING` `10.200.200.230` | `ping 10.200.200.230 count 3 \| no-more` | **OK** | 3/3, 0% perda, RTT 1,005/1,811/1,367 ms |
| `PING` com `source 10.200.200.229` | `ping 10.200.200.230 count 3 source 10.200.200.229 \| no-more` | **OK** | 3/3, 0% perda, RTT 1,188–1,239 ms; a primeira linha mostra `PING 10.200.200.230` — a sintaxe aceita `source` na posicao usada |
| `TRACEROUTE` `10.200.200.230` | `traceroute 10.200.200.230 \| no-more` | **OK** | 1 hop: 10.200.200.230 |
| `TRACEROUTE` com `source 10.200.200.229` | `traceroute 10.200.200.230 source 10.200.200.229 \| no-more` | **OK** | `from 10.200.200.229`; 1 hop |
| `PING`/`TRACEROUTE` com `routing-instance` | `... routing-instance mgmt_junos` / `master` | **sintaxe aceita, RT rejeitada** | `ping: invalid routing instance`; `traceroute: setting routing instance ...: No such file or directory` — o MX204 nao tem instancias de roteamento (`show route instance` so `master` e `__juniper_private*`/`mgmt_junos` internos; `show route summary`: `VRF type routing instances: 0`). O parametro fica no schema, mas `master` e recusado em validacao e o uso real depende de RT configurada no equipamento |
| `TRACEROUTE max-hops` | `traceroute ... max-hops 5` | **syntax error** | JUNOS 23.4 nao aceita `max-hops` nessa posicao (mantido `PARAM_NOT_ALLOWED` para Junos) |
| `LOGS`/IPv6 ping | `ping inet6 <v6> count 2 source <v6>` | **OK** | 2/2, `PING6 ... --> ...`; `traceroute inet6 ... source ...` OK |

**Contagem (sessao unica, 24 comandos):** 20 **OK** / 2 **nao suportadas de plataforma** (`MAC_TABLE`, `VLAN`, agora 422) / 1 **timeout por tabela cheia** (`show route` sem prefixo) / 1 **sintaxe invalida de plataforma** (`traceroute max-hops`). Via **MCP `ssh_read_host`** (publicado, `readyTimeout` 8 s): **1 OK** (`VERSION` as 13:39:24 UTC, HTTP 200) e **14 `502 SSH_TIMEOUT`** na sequencia imediata — efeito do limite de conexoes sob inetd + `readyTimeout` curto ainda nao publicado (o codigo novo resolve com `readyTimeout` 60 s; ver §5).

## 4. Circuito ITOP identificado (MX204)

| Item | Valor | Fonte |
| --- | --- | --- |
| Peer BGP | `10.200.200.230`, AS remoto `264385` (ITOP), AS local `268568`, `Peer ID 131.108.151.0`, `Local ID 45.168.203.250` | `show bgp neighbor 10.200.200.230` |
| Descricao/Grupo | `Description: ITOP`, `Group: EBGP-V4`, `Routing-Instance: master`, `Forwarding routing-instance: master` | idem |
| Interface | `ae0.3045` (`Description: ITOP`; `Logical interface ae0.3045 (Index 471) (SNMP ifIndex 730)`; `et-0/0/0.3045` aenet; ae0 = membros `et-0/0/0..3` para S6750) | `show interfaces ae0.3045`, `show bgp neighbor` (`Local Interface: ae0.3045`) |
| Enderecamento | Rede `10.200.200.228/30`, local **`10.200.200.229`**, broadcast `.231`, remoto **`10.200.200.230`** (mascara `255.255.255.252`) | `show interfaces ae0.3045`, `show route 10.200.200.228/30`, SNMP `ipAdEntAddr/IfIndex/NetMask` |
| IPv6 no link | `2804:532c:0:1::148/126`, local `2804:532c:0:1::149` | `show interfaces ae0.3045` |
| Routing-instance | **`master`** (inet.0); `0` VRF configuradas | `show bgp neighbor`, `show route instance`, `show route summary` |
| BGP4-V2-MIB (SNMP) | indice `routingInstance=0.1.10.200.200.229.1.10.200.200.230`, estado 6 (Established) | `jnxBgpM2PeerState`, leitura SNMP read-only; confirma `localAddress 10.200.200.229` e `routingInstance 0` |
| Estado BGP MX204 | **ESTABLISHED** desde 2026-12-11, 5 flaps (ultimo `HoldTime`), 1 prefixo recebido; ultima amostra `2026-12-22 13:54:18 UTC` | `show bgp summary`; `BgpPeerSample` |
| Estado BGP F1A | mesmo peer `10.200.200.230` em **IDLE** (`lastStateChangedAt 2026-11-25`, `establishedSince` vazio; ultima coleta `13:58:34 UTC`) | `BgpPeer` do `BHE-VTA-F1A-BGP-01` |
| Ping/traceroute | `ping 10.200.200.230` 3/3 0% perda (1,0–1,8 ms); com `source 10.200.200.229` 3/3 (1,2 ms); `traceroute` 1 hop | `ssh_read_host`/sessao direta |

**Conclusao do circuito:** o BGP ITOP esta ativo **no MX204**, com sessao `10.200.200.229 <-> 10.200.200.230` em `ae0.3045` (VLAN 3045, `inet`, routing-instance `master`), e a F1A nao tem sessao estabelecida com o mesmo peer (IDLE). O caminho ativo e o MX204.

## 5. Pendencias e o que falta publicar

1. **Legalizar as correcoes no consolidado e publicar a API/MCP na IMPLANTAR** (aprovacao) para que `ssh_read_host` no MX204 use `readyTimeout` 60 s e `source`/`routingInstance`; o MCP so muda o schema (gateway v4 repassa argumentos sem alteracao).
2. **Limite de 20 conexoes do sshd (inetd) do MX204:** evitar rajadas; o gateway v4 nao serializa `ssh_read_host` por host e a API permite 2 simultaneas — um teste concorrente pode saturar o sshd. Opcao futura (aprovacao): serializar `ssh_read_host` por host ou reduzir para 1 concorrente em Juniper.
3. **`ROUTING_TABLE` sem prefixo** em MX204 excede 20 s (1,1 M destinos): usar `prefix`; nao aumentar timeout.
4. **`MAC_TABLE`/`VLAN`** inexistentes no MX204 (422); em Junos switch (EX/QFX) nao homologados — nao liberar sem evidencia.
5. **`routingInstance`** util somente se houver RT configurada; no MX204 atual nao ha VRF. `master` e a tabela padrao: desde 2026-12-22 o codigo aceita `routingInstance: "master"` como identidade e **omite o parametro do comando** (o Junos rejeita `routing-instance master`).
6. **`PING`/`TRACEROUTE` IPv6** no Juniper: homologado `ping inet6 ... source`, `traceroute inet6 ... source` (sem `max-hops`).
7. **`ROUTING_TABLE` sem prefixo** (2026-12-22): o template passou a ser `show route summary | no-more` marcado `partial:true`/`status:"PARTIAL"`; `show route` completo saiu da allowlist.
8. **Concorrencia e orcamento** (2026-12-22): Juniper = 1 operacao SSH por host (`ssh-host-gate.ts`, compartilhado com BGP/LLDP/interfaces) e orcamento total da API = 85 s (`SSH_READONLY_TOTAL_BUDGET_MS`) < MCP 90 s < gateway 120 s < Hermes 300 s; abort/timeout destroi o socket.
9. **Plataforma Junos**: `JUNIPER_MX_JUNOS` (modelos `MX*`) concentra os 422 de `MAC_TABLE`/`VLAN`; `JUNIPER_JUNOS` generico (EX/QFX) mantem o template sem homologacao.

## 6. Evidencias

- `session-state/.../files/mx204-homologacao-20261222/mx204-homolog.json` — respostas completas da sessao unica (24 comandos).
- `mx204-summary.txt`, `mx204-detail.txt`, `mx204-extra.txt`, `mx204-ri.txt` — recortes usados neste relatorio.
- Logs da API/gateway em 2026-12-22 12:38–13:58 UTC (IMPLANTAR) — `ssh readonly read/refused`, `SSH_RATE_LIMITED_PING_TRACEROUTE`.

## 7. Revisao da cronologia dos registros (2026-12-22)

A sequencia abaixo reconcilia o horario do `VERSION` pelo MCP (13:39:24 UTC) com o `Device.updatedAt` (14:07:06 UTC): **sao eventos distintos**, nao uma inconsistencia.

| Hora UTC | Evento | Fonte | E o `sshPort`? |
| --- | --- | --- | --- |
| 12:40:22 | `PATCH /api/hosts/...` (req `req-ene`): `Device.sshPort` 22 -> **2222** | journal da API (`host PATCH`) | **Sim** — unica escrita do campo |
| 12:42:30–12:42:38 | `ssh readonly refused SSH_TIMEOUT` para `VERSION` (codigo ainda com `readyTimeout` 8 s) | journal da API | Nao (leitura falha) |
| 12:57 UTC (09:57 -03) | Sessao SSH direta unica (ssh2, 24 comandos, `readyTimeout` 60 s) — matriz 20 OK / 2 422 / 1 timeout / 1 sintaxe (`mx204-homolog.json`) | evidencia local | Nao (sessao de homologacao) |
| 13:39:24 | **`VERSION` pelo MCP `ssh_read_host`**, HTTP 200, 2,55 s (gateway -> MCP -> API -> Juniper) | journal da API (`ssh readonly read`) | Nao |
| 13:42:30 | `VERSION` pelo MCP, 5,76 s OK | journal da API | Nao |
| 13:42:40–13:45:23 | 14x `502 SSH_TIMEOUT` (mesmo codigo com `readyTimeout` 8 s e sshd sob carga `connection-limit 20`) | journal da API | Nao |
| 14:07:06 | `Device.updatedAt` avancou | **poll SNMP do piloto** (`snmpPilot POLL` as 14:07:07 grava `lastPollingAt`/`status` -> `updatedAt`) | **Nao** — `sshPort` continuou 2222 |
| 15:49:09 | `Device.updatedAt` avancou de novo | outro ciclo `snmpPilot POLL` | Nao |
| 15:49:55 | `VERSION` pelo MCP a partir do cliente `hermes-implantar` (gateway: ~1,85 s; API: 1,79 s) | journal da API + log do gateway | Nao |
| 15:50:03 | `PING` pelo MCP (gateway ~3,47 s; API 3,41 s) | journal da API + log do gateway | Nao |

Conclusoes:

- `Device.updatedAt` e movido por qualquer `device.update` (inclusive `saveSnmpPoll`, que grava `lastPollingAt`/`status` a cada ciclo de 60 s do piloto). O `updatedAt` das 14:07:06 **nao** registra a troca de porta; o unico evento de porta e o PATCH das 12:40:22.
- **Homologacao direta** (sessao SSH unica das 12:57 UTC) e **homologacao ponta a ponta** (Hermes -> gateway -> MCP -> API -> Juniper, 13:39:24 e 15:49:55/15:50:03) sao caminhos distintos: a direta exercita todos os 24 comandos do catalogo; a ponta a ponta exercita apenas `VERSION` e `PING` (e as 14 falhas por `readyTimeout` 8 s sao um artefato do codigo ainda nao publicado, nao da porta).
- **Divergencia de credencial:** `SshCredential.port` continua **22** (`updatedAt 2026-11-18`) enquanto `Device.sshPort = 2222`; o codigo usa `Device.sshPort`, portanto a leitura funciona, mas o cofre guarda a porta antiga. Nao editar o banco diretamente: a reconciliacao entra pelo guard de acesso do Opus (reentrada de credencial ao mudar porta, `HOST_CREDENTIAL_REENTRY_REQUIRED`) — ver `docs/PLANO_INTEGRACAO_OPUS_20261222.md`.


## 8. Baseline real do Hermes ANTES da publicacao (2026-12-22)

O Hermes executou o diagnostico do circuito ITOP usando o MCP **atualmente publicado** na IMPLANTAR (codigo com `readyTimeout` 8 s e schema de `ssh_read_host` sem `source`). Evidencia do agente: `itop-mx204-diag/evidence.jsonl` — **fora do Git** (dados de campo); resumo sanitizado abaixo. Registrado como **baseline para comparacao pos-publicacao**.

| Item | Resultado no baseline |
| --- | --- |
| BGP IPv4 | ESTABLISHED |
| BGP IPv6 | ESTABLISHED |
| Interface `ae0.3045` | UP/UP |
| Trafego | RX 59,3 Mbps; TX 616 Mbps |
| Erros e descartes | zerados |
| `VERSION` | 2 tentativas `SSH_TIMEOUT` em ~8 s |
| `PING` | 2 tentativas `SSH_TIMEOUT` em ~8 s; **nenhum PING executado** |
| Intervalo de retry | 60 s |
| Schema `ssh_read_host` | **sem suporte ao parametro `source`** |
| Utilizacao reportada | 0,15% para 616 Mbps sobre os 400 Gbps do LAG `ae0` — matematicamente correto para o LAG, **nao** representa a banda contratada |

Causa provavel compativel com o `readyTimeout` de 8 s **ainda publicado** e com os tempos de negociacao SSH do Juniper ja medidos (0,4–37,9 s). **Nao repetir a investigacao de firewall sem nova evidencia.**

Checklist pos-publicacao (confirmar versao carregada da API, schema do MCP pelo gateway Hermes, `source`/`routingInstance`, `readyTimeout` 60 s, concorrencia por equipamento, `VERSION`, `PING` com origem `10.200.200.229` para `10.200.200.230`, comparacao antes x depois, ausencia de operacao pendente apos timeout, ausencia de regressao nos coletores): `docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md` §11.2.
