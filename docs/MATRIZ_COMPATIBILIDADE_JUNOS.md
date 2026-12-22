# Matriz de compatibilidade Junos (2026-12-22)

**Escopo:** comandos do catalogo `ssh_read_host` para Juniper, por familia. **Somente leitura**; nenhuma homologacao nova foi executada nesta etapa (nao houve conexao real).

## 1. Plataformas Junos no catalogo

| Plataforma (`ssh-readonly-policy.ts`) | Modelos | Origem da distincao | Restricoes ativas |
| --- | --- | --- | --- |
| `JUNIPER_MX_JUNOS` | `MX*` (`MX204`, `MX240`, ...) | modelo; `resolveSshReadonlyPlatform` | `MAC_TABLE` e `VLAN` -> **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** |
| `JUNIPER_JUNOS` (generico) | `EX*`, `QFX*`, `SRX*`, `PTX*`, `ACX*`, sem modelo | fallback | nenhum 422 de plataforma: mantem o template comum, **nao homologado** |

`resolveSshReadonlyVendor` continua exigindo fabricante Juniper/Junos + modelo coerente (`bgpPlatformFor` = `JUNIPER_JUNOS`); fabricante ausente ou contradicao (ex.: Huawei + MX204) -> null -> 422 `VENDOR_NOT_SUPPORTED`.

## 2. Matriz de comandos e evidencias

| Operacao | Junos MX204 (homologado, 23.4R2-S7.4) | Junos EX/QFX (sem homologacao real) | Observacoes |
| --- | --- | --- | --- |
| `VERSION` | `show version \| no-more` — OK | mesmo template, nao testado | inclui `Model: mx204` e `Junos: 23.4R2-S7.4` |
| `SYSTEM_RESOURCES` | `show chassis routing-engine` + `show system uptime` — OK | mesmo template, nao testado | 2 secoes |
| `INTERFACES_STATUS` | `show interfaces terse \| no-more` — OK (50 KB, truncado) | mesmo | `truncated:true`/`status:TRUNCATED` |
| `INTERFACE_DETAIL` | `show interfaces <if> \| no-more` — OK (`ae0.3045`) | mesmo | `ae0.3045` mostra `VLAN-Tag [0x8100.3045]`, `SNMP ifIndex 730` |
| `OPTICAL_TRANSCEIVERS` | `show interfaces diagnostics optics [<if>] \| no-more` — OK (sem e com `et-0/0/0`) | mesmo, nao testado | |
| `BGP_PEERS` | `show bgp summary \| no-more` — OK (72 grupos, 81 peers) | mesmo | |
| `MPLS_LDP` | `show ldp neighbor` + `show ldp session` — OK ("LDP instance is not running") | mesmo | ausencia de LDP e estado valido, nao erro |
| `MPLS_LSP` | `show mpls lsp` + `show route table inet.3` — OK ("MPLS not configured") | mesmo | |
| `ROUTING_TABLE` com `prefix` | `show route <prefix> \| no-more` — OK | mesmo | `prefix` validado (IP/CIDR, v4/v6) |
| `ROUTING_TABLE` sem `prefix` | `show route summary \| no-more` — OK; `partial:true`, `status:PARTIAL` | mesmo | `show route` completo saiu da allowlist (MX204: ~1,1 M destinos > 20 s) |
| `ARP_TABLE` | `show arp \| no-more` — OK (256 KB, truncado) | mesmo | |
| `MAC_TABLE` | **422** (MX204: `syntax error`) | `show ethernet-switching table \| no-more` (template comum, nao homologado) | NAO generalizar o 422 do MX para EX/QFX sem homologar |
| `VLAN` | **422** (MX204: `syntax error`) | `show vlans \| no-more` (template comum, nao homologado) | idem |
| `LLDP_NEIGHBORS` | `show lldp neighbors \| no-more` — OK (vazio; LLDP disabled) | mesmo | |
| `LOGS` | `show log messages \| last N \| no-more` — OK | mesmo | N 1–200 |
| `ALARMS` | `show system alarms \| no-more` — OK (PEM 0 Not Powered) | mesmo | |
| `PING` | `ping <target> count N [source <ip>] [routing-instance <ri>] \| no-more` — OK | mesmo | IPv4 e IPv6 (`ping inet6`); `source` IPv4/IPv6; `routing-instance master` aceito e **omitido**; qualquer outro nome validado |
| `TRACEROUTE` | `traceroute <target> [source <ip>] [routing-instance <ri>] \| no-more` — OK | mesmo | `maxHops` recusado (`PARAM_NOT_ALLOWED`, JUNOS 23.4 rejeita `max-hops`); IPv6 homologado (`traceroute inet6 ... source`) |

## 3. Regras especificas do Junos (consolidadas em 2026-12-22)

- **`routingInstance: "master"`**: aceito como identidade da tabela padrao e **omitido** do comando (`ping 10.200.200.230 count 3 source 10.200.200.229 | no-more`). O Junos rejeita `routing-instance master` ("invalid routing instance `master'"). Outro nome segue a regex `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, sem verbos proibidos, e e enviado como `routing-instance <nome>`.
- **`show route` sem prefixo**: proibido na allowlist; substituido por `show route summary` marcado parcial.
- **`max-hops`**: nao existe no Junos 23.4 -> `PARAM_NOT_ALLOWED`.
- **`MAC_TABLE`/`VLAN`**: 422 somente em `JUNIPER_MX_JUNOS`; a plataforma generica preserva o template.
- **Handshake**: `readyTimeout` 60 s somente Juniper (banner 0,4–37,9 s); demais fabricantes mantem 8 s.
- **Concorrencia**: 1 operacao SSH por host Juniper (portao compartilhado); `SSH_READONLY_CONCURRENCY_LIMIT` global continua 2.
- **`routing-instance` no `show route`**: nao suportado pelo parametro atual (`prefix` somente) — nao inventar `routing-instance <ri>` para consultas de rota sem homologacao.

## 4. Pendencias de homologacao (nao executadas)

| Item | Situacao |
| --- | --- |
| Junos EX/QFX (`MAC_TABLE`, `VLAN`, PING/TRACEROUTE) | Template comum mantido; exige equipamento autorizado e homologacao antes de declarar suporte |
| VRF real (routing-instance nomeada) em MX | MX204 atual sem VRF; `routing-instance <ri>` nao exercitado em campo |
| `route table <ri>.inet.0` no `ROUTING_TABLE` | Nao implementado; hoje so `show route <prefix>` (tabela padrao) |
| `ipAddrTable`/prefixo no `resolve_circuit` | Sem fonte SNMP homologada; `prefixLength/mask/network` ficam `null` |
| MX240/MX480 (SPEEDYWAY) com o mesmo codigo | Sem teste real nesta etapa; plataforma `JUNIPER_MX_JUNOS` aplica os mesmos 422 |
