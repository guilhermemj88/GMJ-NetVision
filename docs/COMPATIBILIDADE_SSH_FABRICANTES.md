# Compatibilidade SSH por fabricante, familia, modelo e firmware

**Data:** 2026-12-22 (atualizado com a homologacao real na VNT e no Juniper MX204)
**Escopo:** catalogo `ssh_read_host` (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`) e resolvedor de identidade (`apps/api/src/infrastructure/ssh/device-identity-resolver.ts`). Base: homologacao real na IMPLANTAR (ver `docs/HOMOLOGACAO_SSH_READONLY_MCP.md`), homologacao real na VNT em 2026-12-22 (ver §6 e `docs/PUBLICACAO_SSH_READONLY_VNT_20261222.md`), homologacao real do Juniper MX204 em 2026-12-22 (ver §7 e `docs/HOMOLOGACAO_SSH_MX204_20261222.md`) e banners SNMP ja coletados (`DeviceMetricSample.sysDescr` / `sysObjectId`). Nenhum comando novo foi inventado: toda capacidade declarada abaixo tem evidencia de campo; o que nao tem evidencia permanece como pendencia.

## 1. Principio: Huawei VRP nao e um unico dialeto

A homologacao real mostrou que a CLI muda dentro do proprio Huawei VRP conforme a familia/firmware:

| Familia / firmware | Modelos na IMPLANTAR | Evidencia | O que muda |
| --- | --- | --- | --- |
| **S6730 / S6720 — V200** (`VRP 5.170`, `V200R019..R022`) | S6730-H24X6C, S6730-H48X6C, S6720S-26Q-EI-24S-AC | S6730 homologado 17/17 em campo | Comandos classicos: `display arp all`, `display transceiver diagnosis interface <if>`, `display transceiver verbose`, `display memory-usage` |
| **S6750 / S6750-H — S6700 V600** (`Huawei YunShan OS 1.24`, `V600R024C00SPC500`) | BHE-VTA-S6750-MPLS-01, SPO-EQUINOX-6750-MPLS-01 | 14/17 em campo | `display arp all` -> "Too many parameters" (so `display arp` existe); `display transceiver verbose` e `display transceiver diagnosis interface <if>` -> "Unrecognized command"; `display memory-usage` -> "Unrecognized command" (`display cpu-usage` funciona) |
| **NE8000 — NetEngine 8000 V800** (`VRP 8.220`, `V800R022C00SPC600`) | NE8-IXBR, BHE-VTA-F1A-BGP-01, NE8000 F1A-8H20Q; VNT: RTR-CBF-JDM-NE8000-BGP-01 e -BNG-MPLS-01 | 16/17 em campo (IMPLANTAR); VNT: VERSION/recursos/interfaces/BGP/MPLS LDP/LSP/INTERFACE_DETAIL OK, rota com prefixo OK, LLDP desabilitado no equipamento, optica 422 | `display arp` sem `all` -> "Incomplete command" (`display arp all` funciona); `display transceiver verbose` e `diagnosis` -> "Unrecognized command" (422); memoria funciona; LLDP responde "Global LLDP is not enabled" quando a feature nao esta habilitada **no equipamento** (estado, nao incompatibilidade de comando); `display ip routing-table` completo pode exceder o timeout de 20 s em roteador com tabela cheia — usar `prefix` (funciona em <2 s) |
| **NE40E — NetEngine 40E V800** (`V800R011C10SPC100`) | VNT: RTR-CBF-VNV-NE40-BGP-01 e -BNG-01 (modelo cadastrado `NE40`; ITOP `NE40E-M2K-B`) | VNT 2026-12-22: VERSION/recursos/interfaces/BGP/MPLS LDP/LSP/INTERFACE_DETAIL OK (rota com prefixo OK) | `display transceiver verbose` e `display transceiver diagnosis interface <if>` -> "Unrecognized command" (fail-closed **422** no consolidado; o backport VNT publicado ainda respondia 200 parcial — nao contabilizado como sucesso); `display arp all`, `display cpu-usage`, `display memory-usage` classicos V800; tabela cheia com timeout (usar `prefix`) |
| **MA5800 — OLT** (`Huawei Integrated Access Software`) | IIE-VSR-X15-OLT-01 | 422 `VENDOR_NOT_SUPPORTED` | Nao e VRP de roteador/switch: `ssh_read_host` recusa por desenho (fail-closed) |
| **Juniper MX204 — JUNOS 23.4R2-S7.4** | IMPLANTAR: VTA-MX204-BGP-01 (hostname real `BHE-VTA-MX204-BGP-01`) | **Homologado 20/24 na sessao unica 2026-12-22** (ver §7) | Porta SSH `2222` (`port 2222; connection-limit 20; rate-limit 20`). Banner/KEXINIT lento (0,4–38 s; p90 16,6 s) -> `readyTimeout` de **60 s** para Junos (8 s do ssh2 expirava antes do banner). `MAC_TABLE` e `VLAN` (comandos de switch EX/QFX) -> **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`**. `show route` sem prefixo excede 20 s (1,1 M destinos) — usar `prefix`. `traceroute max-hops` invalido no JUNOS 23.4. `PING`/`TRACEROUTE` aceitam `source` (IPv4/IPv6) e `routingInstance` (nome simples; `master` recusado; sem VRF no MX204). `LDP`/`MPLS` nao configurados no equipamento (estado valido). `LLDP : Disabled` (estado) |
| MikroTik CCR1036 — RouterOS 6.46.1 (v6) | CCR 1036 - SERVIDOR | 14/17 em campo | `/mpls ldp neighbor print` -> "bad command name mpls" (pacote/menu MPLS ausente); `ALARMS`/`OPTICAL_TRANSCEIVERS`/`MPLS_LSP` -> 422 por desenho; RouterOS **v7** (MPLS nativo) nao existe equipamento autorizado na IMPLANTAR -> nao homologado |

## 2. Mudancas implementadas no catalogo

### 2.1 Resolucao de plataforma (`resolveSshReadonlyPlatform`)

`buildSshReadonlyPlan(vendor, operation, params, platform?)` aceita a plataforma resolvida do cadastro do host (`vendor`, `model`, `deviceType`), sem alterar a assinatura para chamadas antigas (default = template historico):

| Regra (por `model`, apos resolver o fabricante) | Plataforma |
| --- | --- |
| `S6750`, `S6750-H` | `HUAWEI_S6750_V600` |
| `NE40`, `NE40E-M2K-B` (modelo `NE40E`) | `HUAWEI_NE40_V800` |
| `NE8000 ...`, `NE8xxx`, `NE20` | `HUAWEI_NE8000_V800` |
| `S6730*`, `S6720*`, `S5732*`, `S5730*`, `S5735*`, `S5720*`, `S12700`, `S7700`, `S9700` | `HUAWEI_S_V200` |
| outro Huawei VRP (ou modelo vazio) | `HUAWEI_GENERIC` (template historico; nao inventa capacidade) |
| Juniper MX | `JUNIPER_JUNOS` |
| MikroTik/RouterOS | `MIKROTIK_ROUTEROS` |

### 2.2 Capacidades por plataforma (`assertPlatformCapability`)

| Operacao | V200 | V600 (S6750) | V800 (NE8000) | V800 (NE40E) | Generico Huawei | Juniper Junos (MX204) |
| --- | --- | --- | --- | --- | --- | --- |
| `ARP_TABLE` | `display arp all` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | `display arp all` | `display arp all` | `display arp all` | `show arp` |
| `OPTICAL_TRANSCEIVERS` | `display transceiver verbose` / `display transceiver diagnosis interface <if>` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | template historico | `show interfaces diagnostics optics [<if>]` (OK no MX204) |
| `SYSTEM_RESOURCES` | secoes `cpu` + `memory` | **somente `cpu`** (`display cpu-usage`) | secoes `cpu` + `memory` | secoes `cpu` + `memory` | secoes `cpu` + `memory` | `show chassis routing-engine` + `show system uptime` |
| `ROUTING_TABLE` | `<ip> <mask-length>` / `display ipv6 routing-table <ipv6> <len>` | igual (homologado) | igual (homologado) | igual (homologado com prefixo) | igual | com `prefix`: `show route <prefix>`; **sem prefixo: `show route summary` → `partial:true`, `status:"PARTIAL"`** (`show route` completo no MX204 tem ~1,1 M destinos e estoura 20 s) |
| `MAC_TABLE` | `display mac-address` | `display mac-address` | `display mac-address` | `display mac-address` | `display mac-address` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` só em `JUNIPER_MX_JUNOS`** (comando de switch EX/QFX; MX204: `syntax error`); `JUNIPER_JUNOS` genérico (EX/QFX) mantém o template sem homologação |
| `VLAN` | `display vlan` | `display vlan` | `display vlan` | `display vlan` | `display vlan` | **422 só em `JUNIPER_MX_JUNOS`** (idem `show vlans`) |
| `PING`/`TRACEROUTE` | `ping -a <src> -c N <dst>` (IPv4) / `tracert -a <src> -m H <dst>` | idem | idem | idem | idem | `ping <dst> count N [source <ip>] [routing-instance <ri>]`; `traceroute <dst> [source <ip>] [routing-instance <ri>]` — `source` IPv4/IPv6 homologado; **`routingInstance: "master"` aceito e OMITIDO do comando** (o Junos rejeita `routing-instance master`; `master` = inet.0/inet6.0); `maxHops` não suportado |
| Demais operacoes | inalteradas (17/17 homologadas no S6730 e S5732) | inalteradas (14/17: falhavam justamente ARP, OPTICAL e memoria) | inalteradas (16/17) | inalteradas (VNT: 7 operacoes OK; LLDP depende do equipamento) | inalteradas | homologadas no MX204: VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, INTERFACE_DETAIL, OPTICAL_TRANSCEIVERS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE(prefixo), ARP_TABLE, LLDP_NEIGHBORS, LOGS, ALARMS (LDP/MPLS/LDP sao estado do equipamento) |

- Novo codigo de erro: `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` -> HTTP **422** na rota `POST /api/hosts/:hostId/ssh/read` (antes a secao voltava `ok=false` com o texto cru do equipamento). A recusa acontece **antes** de abrir SSH.
- `SYSTEM_RESOURCES` no V600 deixa de tentar `display memory-usage` (elimina resposta parcial sistematica nessa familia).
- RouterOS: quando `/mpls ...` responde `bad command name mpls`, a secao passa a retornar o erro explicito **"MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)"** em vez do texto cru de sintaxe. A ausencia de pacote/menu e tratada como funcionalidade nao suportada, nao como falha do template.
- Limites e seguranca preservados: concorrencia global 2 (`SSH_READ_BUSY` 429); **concorrencia por host: Juniper = 1 operacao SSH por equipamento** (`ssh-host-gate.ts`, compartilhada entre `ssh_read_host`, coletor BGP Junos, descoberta de interfaces e LLDP; excedente → `429 SSH_READ_BUSY` sem abrir SSH); orcamento **total** da operacao na API = `SSH_READONLY_TOTAL_BUDGET_MS` **85 s** (`AbortController` aborta e destroi o socket; cobre `readyTimeout` 60 s + 20 s, ou 60 s + 45 s em PING/TRACEROUTE) < MCP 90 s < gateway 120 s < Hermes 300 s; `readyTimeout` 60 s **somente Juniper** (Huawei/MikroTik mantem 8 s); `routingInstance: master` omitido; `show route summary` marcado parcial. Ver [`SSH_READONLY_MCP.md`](./SSH_READONLY_MCP.md) §4 e §7.2.ovos parametros tipados (`source`, `routingInstance`) so existem em `PING`/`TRACEROUTE`: `source` e IP literal (RouterOS e Huawei IPv6 recusados; diferente de `target`), `routingInstance` e nome simples so no Junos (`master` recusado). `MAC_TABLE`/`VLAN` viram `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (422) no Juniper; `ARP_TABLE`/`OPTICAL_TRANSCEIVERS` no V600; `OPTICAL_TRANSCEIVERS` no V800 (NE8000/NE40E).

### 2.3 O que permanece pendente de homologacao real

| Item | Situacao | Como fechar |
| --- | --- | --- |
| S6750 V600 com a nova classificacao | Comportamento esperado: 15/17 (ARP e OPTICAL viram 422; SYSTEM_RESOURCES com 1 secao) | Republicar (aprovacao) e repetir a matriz de 17 operacoes via MCP |
| NE8000 V800 com a nova classificacao | 16/17 (OPTICAL 422) + ARP `display arp all` | idem |
| S6720 (RNS-UAY-6720-MPLS-01) | Classificado V200 pela evidencia SNMP (`S6720 V200R019C10SPC500`); SSH esteve `FAILED` na homologacao | Habilitar/validar SSH no equipamento (fora do escopo desta etapa) e testar |
| RouterOS v7 | Sem equipamento autorizado; capacidades v7 (BGP, MPLS nativo) nao testadas | Autorizar um CCR v7 e executar a matriz |
| NE40E (VNT, `HUAWEI_NE40_V800`) | Homologado em 2026-12-22: comandos classicos V800 OK; `display transceiver ...` nao reconhecido -> 422 no consolidado (VNT publicado retorna parcial; alinhar na convergencia) | Repetir apos a convergencia VNT ao consolidado |
| S5732 (VNT, `HUAWEI_S_V200`) | Homologado em 2026-12-22 na VNT (SW-SPA-SJO-5732-MPLS-01): 10/10 operacoes OK, inclusive `OPTICAL_TRANSCEIVERS` | Manter na matriz de regressao |
| ITOP — S6730S-H24X6C-A, NE40E-M2K-B, NE8000 M4 | Ainda sem teste real na ITOP; classificados por modelo (NE40E -> `HUAWEI_NE40_V800`) | Homologar antes de expor `ssh_read_host` na ITOP |
| Juniper MX204 (`VTA-MX204-BGP-01` / `BHE-VTA-MX204-BGP-01`) | **Homologado em 2026-12-22** (§7): 20 comandos OK na sessao unica com `readyTimeout` 60 s; `MAC_TABLE`/`VLAN` 422; `show route` sem prefixo estoura 20 s; `routingInstance` sem VRF no equipamento. Falta publicar API/MCP com `readyTimeout` 60 s e `source`/`routingInstance` | Publicar (aprovacao) e repetir a matriz via MCP; observar o limite de 20 conexoes do sshd sob inetd (evitar rajadas) |
| Junos switch (EX/QFX) | `MAC_TABLE`/`VLAN` mantidos no catalogo generico, sem equipamento autorizado | Homologar antes de liberar; hoje so MX204 tem evidencia |

## 3. Resolvedor deterministico de identidade

`apps/api/src/infrastructure/ssh/device-identity-resolver.ts` (puro, sem banco, sem IA) reaproveita o SNMP que o NetVision ja coleta:

1. Fabricante por enterprise OID do `sysObjectId`: `1.3.6.1.4.1.2011` Huawei, `.2636` Juniper, `.14988` MikroTik; fallback por palavras-chave do `sysDescr` (`Huawei`/`VRP`/`YunShan`, `Juniper`/`JUNOS`, `RouterOS`/`MikroTik`).
2. Modelo/familia/firmware por banner:
   - Huawei VRP: `^<modelo> Huawei Versatile Routing Platform Software` + `VRP (R) software, Version 8.220 (NetEngine 8000 V800R022C00SPC600)` -> modelo `NE8000 F1A-8H20Q` (linha `HUAWEI NetEngine 8000 F1A-8H20Q`), familia `NE8000 V800`, firmware `V800R022C00SPC600`.
   - Huawei YunShan: `Version 1.24.0.1 (S6700 V600R024C00SPC500)` + `HUAWEI CloudEngine S6750-H` -> modelo `S6750-H`, familia `S6700 V600`, firmware `V600R024C00SPC500`.
   - Huawei V200: `S6730-H24X6C ... (S6730 V200R021C00SPC100)` -> modelo `S6730-H24X6C`, familia `S6730 V200`.
   - OID como reforco/fallback: `.2011.2.23.665` -> S6730-H48X6C, `.667` -> S6730-H24X6C, `.354` -> S6720S-26Q-EI-24S-AC, `.360.1.5` -> NE8000 F1A, `.23.1247` -> S6750.
   - Juniper: `[MX204] internet router, kernel JUNOS 23.4R2-S7.4` -> modelo `MX204`, familia `MX204 JUNOS`, firmware `23.4R2-S7.4`.
   - MikroTik: `RouterOS CCR1036-8G-2S+` -> modelo `CCR1036-8G-2S+`, familia `RouterOS`; **firmware nulo** (o `sysDescr` do RouterOS nao traz versao – nao se inventa v6/v7).
   - OLT MA5800: reconhecida, mas sem plataforma SSH (`sshVendor=null`).
3. Fail-closed: OID x `sysDescr` conflitantes, cadastro divergente do SNMP, ausencia de `sysDescr`/`sysObjectId` -> campo nulo + motivo em `ambiguous`. `profileId` e o perfil SNMP ja selecionado por `selectSnmpProfile` (mesma descoberta existente).
4. `buildIdentityProposal` **so preenche campos vazios**; divergencia vira nota para revisao humana (nunca sobrescreve).

### 3.1 Diagnostico dos 11 equipamentos com SSH habilitado e sem vendor/model (IMPLANTAR — aplicado em 2026-12-21)

Fonte: ultimo `DeviceMetricSample.sysDescr`/`sysObjectId` por host (consulta somente leitura, 2026-12-21). Nenhum registro de producao foi alterado.

| Host | sysObjectId | Evidencia sysDescr | Proposta vendor | Proposta model | Familia / firmware | Plataforma SSH | Acao |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BHE-LIKEE-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |
| BHE-MQT-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.665 | S6730-H48X6C, S6730 V200R020C10SPC500 | Huawei | S6730-H48X6C | S6730 V200 / V200R020C10SPC500 | HUAWEI_S_V200 | UPDATE |
| BHE-VTA-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.665 | S6730-H48X6C, S6730 V200R022C00SPC500 | Huawei | S6730-H48X6C | S6730 V200 / V200R022C00SPC500 | HUAWEI_S_V200 | UPDATE |
| BHE-VTA-6730-MPLS-02 | (sem amostra) | sem `DeviceMetricSample` com sysDescr | — | — | — | — | **UNRESOLVED** (falta coleta SNMP; nao inventar) |
| BHE-VTA-6730-MPLS-03 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |
| CEM-CEASA-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |
| CEM-CEN-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R022C00SPC500 | Huawei | S6730-H24X6C | S6730 V200 / V200R022C00SPC500 | HUAWEI_S_V200 | UPDATE |
| IIE-VSR-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |
| RNS-FLOR-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |
| RNS-UAY-6720-MPLS-01 | 1.3.6.1.4.1.2011.2.23.354 | S6720S-26Q-EI-24S-AC, S6720 V200R019C10SPC500 | Huawei | S6720S-26Q-EI-24S-AC | S6720 V200 / V200R019C10SPC500 | HUAWEI_S_V200 | UPDATE |
| SBA-GEN-6730-MPLS-01 | 1.3.6.1.4.1.2011.2.23.667 | S6730-H24X6C, S6730 V200R021C00SPC100 | Huawei | S6730-H24X6C | S6730 V200 / V200R021C00SPC100 | HUAWEI_S_V200 | UPDATE |

Resumo: **10 UPDATE + 1 UNRESOLVED (BHE-VTA-6730-MPLS-02)**. **Aplicado em 2026-12-21:** 10/10 `PATCH /api/hosts/:hostId` HTTP 200 (somente `vendor`/`model`; snapshot antes/depois em `inventory-before.json`/`inventory-patch-result.json` no backup); `BHE-VTA-6730-MPLS-02` mantido `null/null` (UNRESOLVED).

### 3.2 Observacoes em hosts ja preenchidos (somente revisao, sem escrita)

| Host | Cadastro atual | SNMP | Observacao |
| --- | --- | --- | --- |
| BHE-VTA-S6750-MPLS-01 | Huawei / S6750 | S6750-H (YunShan V600) | cadastro e prefixo do modelo SNMP; plataforma ja resolve para HUAWEI_S6750_V600 |
| NE8-IXBR | Huawei / NE8000 F1A | NE8000 F1A-8H20Q | idem (plataforma HUAWEI_NE8000_V800) |
| SPO-EQUINIX-6730-MPLS-01 | Huawei / S6730 | S6730-H24X6C | idem (HUAWEI_S_V200) |
| SPO-EQUINIX-6750-MPLS-01 | Huawei / S6750-H | S6750-H | consistente |
| CCR 1036 - SERVIDOR | Mikrotik / CCR 1036 | CCR1036-8G-2S+ | nome amigavel; sem versao RouterOS no SNMP |
| VTA-MX204-BGP-01 | JUNIPER / MX204 | MX204 JUNOS 23.4R2-S7.4 | consistente |

## 4. Testes desta etapa

- `apps/api/src/infrastructure/ssh/ssh-readonly-policy.test.ts`: resolucao de plataforma (13 casos reais) + capacidades V200/V600/V800 + preservacao do template historico.
- `apps/api/src/infrastructure/ssh/ssh-readonly-service.test.ts`: 422 sem abrir SSH para S6750 ARP/OPTICAL e NE8000 OPTICAL; `SYSTEM_RESOURCES` V600 so `cpu`; V200 inalterado; traducao de `bad command name mpls`.
- `apps/api/src/infrastructure/ssh/device-identity-resolver.test.ts`: 15 casos com banners reais + conflito/ausencia/fail-closed + proposta que nunca sobrescreve.
- `docs/SSH_READONLY_MCP.md`, `docs/SEGURANCA.md`, `docs/HOMOLOGACOES_EVIDENCIAS.md` atualizados com o novo codigo de erro e a matriz.

## 5. Homologacao real pos-publicacao (IMPLANTAR, 2026-12-21)

Matriz das 17 operacoes via MCP de producao (conta `svc-mcp-operator`), sequencial, com o catalogo por plataforma publicado em `mcp-consolidado-aeb6dd9f`. Detalhes e evidencias em [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md) §7.

| Alvo | Plataforma | Funcionais | Nao suportadas / observacoes |
| --- | --- | --- | --- |
| SPO-EQUINEX-6730-MPLS-01 (S6730 V200R022) | `HUAWEI_S_V200` | **17/17** | — |
| BHE-VTA-S6750-MPLS-01 (S6750 V600R024) | `HUAWEI_S6750_V600` | **15/17** | `ARP_TABLE`, `OPTICAL_TRANSCEIVERS` -> 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (precheck sem SSH, 102–172 ms) |
| SPO-EQUINIX-6750-MPLS-01 (S6750-H V600) | `HUAWEI_S6750_V600` | **15/17** | idem |
| NE8-IXBR (NE8000 F1A V800) | `HUAWEI_NE8000_V800` | **16/17** | `OPTICAL_TRANSCEIVERS` 422; `LLDP_NEIGHBORS` parcial ("Global LLDP is not enabled" — estado do equipamento) |
| BHE-VTA-F1A-BGP-01 (NE8000 V800) | `HUAWEI_NE8000_V800` | **16/17** | `OPTICAL_TRANSCEIVERS` 422; 1 transitorio 502 em `ALARMS` (0,101 s) resolvido em reteste 2/2 OK |
| CCR 1036 - SERVIDOR (RouterOS 6.46.1) | `MIKROTIK_ROUTEROS` | **13/17** | 3x 422 por desenho (`ALARMS`, `OPTICAL_TRANSCEIVERS`, `MPLS_LSP`); `MPLS_LDP` 200 com erro explicito "MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)" — nao suportada pelo equipamento |
| VTA-MX204-BGP-01 (Juniper MX204) | `JUNIPER_JUNOS` | **inacessivel** | `VERSION` 502 `SSH_TIMEOUT` (8,2 s); SSH health FAILED — NO-GO |
| IIE-VSR-X15-OLT-01 (OLT MA5800) | — | **422 `VENDOR_NOT_SUPPORTED`** | fail-closed (0,106 s) |
| BHE-VTA-6730-MPLS-02 (sem vendor/model) | — | **422 `VENDOR_NOT_SUPPORTED`** | fail-closed (0,036 s) — UNRESOLVED |

- **10 hosts corrigidos:** 9 alcancaveis -> **36/36 OK** (`VERSION`, `INTERFACES_STATUS`, `BGP_PEERS`, `MPLS_LDP`, 4 por host); `RNS-UAY-6720-MPLS-01` (S6720 V200R019) -> `VERSION` 502 `SSH_READ_FAILED` (SSH health FAILED preexistente; equipamento inacessivel, nao e incompatibilidade de catalogo).
- **Classificacao:** 422 nunca conta como operacao funcional; nenhum erro de implementacao; RouterOS v7 nao existe na IMPLANTAR (nao homologado).
- **ITOP (previsto, nao homologado):** modelos ainda sem teste real — `S6730S-H24X6C-A` (V200R019), `NE40E-M2K-B` (V800R021), `NE8000 M4` (V800R023) — classificados como `HUAWEI_S_V200`/`HUAWEI_NE40_V800`/`HUAWEI_NE8000_V800` pela politica atual; homologacao obrigatoria antes de expor `ssh_read_host` (ver [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) §5.6). CCR1072 com SSH desligado permanece fora.

## 6. Homologacao real na VNT (2026-12-22, release `vnt-ssh-readonly-20261222T014810Z`)

Matriz executada via MCP upstream (`ssh_read_host`, conta `svc-mcp-operator` OPERATOR), sequencial, sem alterar equipamentos. Detalhes completos em [`PUBLICACAO_SSH_READONLY_VNT_20261222.md`](./PUBLICACAO_SSH_READONLY_VNT_20261222.md). Contagem: **42 OK**, **4 parciais**, **2 timeouts nao contabilizados como sucesso**, **2 `OPTICAL` 422 esperados (NE8000)**, **2 bloqueios SSH esperados (502)**, **4 MikroTik 409 esperados**.

| Alvo | Plataforma | Resultado real |
| --- | --- | --- |
| RTR-CBF-JDM-NE8000-BGP-01 (NE8000 V800R022) | `HUAWEI_NE8000_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, INTERFACE_DETAIL **OK**; `ROUTING_TABLE` completo **502 `SSH_TIMEOUT`** (prefixo `0.0.0.0/0` e `8.8.8.0/24` OK em <1,2 s); `LLDP_NEIGHBORS` **parcial** ("Global LLDP is not enabled" — equipamento); `OPTICAL_TRANSCEIVERS` **422** esperado |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 (NE8000 V800R022) | `HUAWEI_NE8000_V800` | 9 operacoes **OK** (VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL); `OPTICAL_TRANSCEIVERS` **422** esperado |
| RTR-CBF-VNV-NE40-BGP-01 (NE40E-M2K-B V800R011) | `HUAWEI_NE40_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, INTERFACE_DETAIL **OK**; `ROUTING_TABLE` completo **502 `SSH_TIMEOUT`** (prefixo OK); `LLDP_NEIGHBORS` **parcial** ("Global LLDP is not enabled"); `OPTICAL_TRANSCEIVERS` **parcial** ("Unrecognized command" com e sem interface — **nao suportada**, 422 no consolidado) |
| RTR-CBF-VNV-NE40-BNG-01 (NE40 V800R011) | `HUAWEI_NE40_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL **OK**; `OPTICAL_TRANSCEIVERS` **parcial** ("Unrecognized command" — nao suportada) |
| SW-SPA-SJO-5732-MPLS-01 (S5732-H24S6Q V200R022) | `HUAWEI_S_V200` | **10/10 OK** — VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL e **OPTICAL_TRANSCEIVERS OK** |
| SW-CBF-VNV-5732-MPLS-01 (S5732 V200R022) | `HUAWEI_S_V200` | SSH health FAILED; `VERSION` **502 `SSH_AUTH_FAILED`** (bloqueio de autenticacao do equipamento; nao alterado) |
| SW-RIO-BAR-5700-AGG-01 (S5700 V200R008) | `HUAWEI_GENERIC` | SSH health FAILED; `VERSION` **502 `SSH_READ_FAILED`** (nao homologado) |
| 4 MikroTik (SSH desligado) | `MIKROTIK_ROUTEROS` | `VERSION` **409 `SSH_DISABLED`** esperado; SSH nao habilitado |

- **Implementacao consolidada (`cb51251b`):** `HUAWEI_NE40_V800` com `OPTICAL_TRANSCEIVERS` em fail-closed 422, `S5732` em `HUAWEI_S_V200`; testes `ssh-readonly-policy.test.ts` 180/180 e suite SSH 407/407.
- **Diferenca temporaria do backport VNT:** o backport publicado na VNT ainda responde 200 parcial para `OPTICAL_TRANSCEIVERS` em NE40 (template generico); nao e contabilizado como sucesso e sera alinhado ao 422 na convergencia ao consolidado.

## 7. Homologacao real do Juniper MX204 (2026-12-22, IMPLANTAR `VTA-MX204-BGP-01`)

Relatorio completo, medicoes e comandos: [`HOMOLOGACAO_SSH_MX204_20261222.md`](./HOMOLOGACAO_SSH_MX204_20261222.md).

| Fato | Evidencia |
| --- | --- |
| Porta SSH | Equipamento configurado com `port 2222` (`protocol-version v2; connection-limit 20; rate-limit 20; root-login deny`); cadastro corrigido de 22 para 2222. TCP/22 = timeout (era a causa do `SSH_TIMEOUT` original); TCP/2222 conecta em 0,00 s, `SSH-2.0-OpenSSH_9.7` |
| Handshake lento | Banner/KEXINIT levam de 0,4 s a 38 s (20 amostras: min 3,11 s, mediana 8,65 s, p90 16,63 s, max 37,88 s). O `readyTimeout` de 8 s do ssh2 expirava em 3/3 tentativas -> **60 s para `JUNIPER_JUNOS`** no codigo novo (`JUNIPER_READY_TIMEOUT_MS`); Huawei/MikroTik mantem 8 s |
| Algoritmos | Modernos e compativeis com ssh2 1.17 (sntrup761x25519/curve25519/ecdh/group14-18-sha256/512; rsa-sha2/ecdsa/ed25519; aes-gcm/ctr/chacha). Nao ha fallback legado usado |
| Limite de conexoes | sshd sob inetd: `Number of 2222 connections at max limit (20)`; a porta 2222 sofre varredura da Internet. Apos uma chamada MCP OK (`VERSION`, 5,82 s), uma matriz sequencial imediata recebeu 14 `502 SSH_TIMEOUT` seguidos (~8,3 s); evitar rajadas (gateway v4 nao serializa `ssh_read_host` por host; API permite 2 simultaneas) |
| Matriz (sessao unica, `readyTimeout` 60 s) | **20 OK**: VERSION, SYSTEM_RESOURCES (2 secoes), INTERFACES_STATUS, INTERFACE_DETAIL `ae0.3045`, OPTICAL_TRANSCEIVERS (sem e com `et-0/0/0`), BGP_PEERS, MPLS_LDP (LDP nao rodando), MPLS_LSP (MPLS nao configurado), ROUTING_TABLE com prefixo, ARP_TABLE, LLDP_NEIGHBORS (LLDP desabilitado), LOGS, ALARMS, PING (3/3), PING `source 10.200.200.229`, TRACEROUTE, TRACEROUTE `source`, PING/TRACEROUTE IPv6 `source`, `show interfaces descriptions`. **2 nao suportadas**: `MAC_TABLE`, `VLAN` (comandos EX/QFX) -> **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** no codigo. **1 timeout**: `show route` sem prefixo (1,1 M destinos). **1 sintaxe invalida**: `traceroute max-hops` |
| Parametros novos | `source` (PING/TRACEROUTE; IP literal; Huawei IPv4 `-a`, Junos IPv4/IPv6 `source`; RouterOS/Huawei IPv6 recusados) e `routingInstance` (Junos; **`master` aceito como tabela padrao e OMITIDO do comando** — o Junos rejeita `routing-instance master`; MX204 sem VRF) |
| `ROUTING_TABLE` sem prefixo | `show route summary` (marcado `partial:true`, `status:"PARTIAL"`, `note` orienta usar `prefix`) — `show route` completo (~1,1 M destinos) nao termina em 20 s e deixou de ser pedido |
| Concorrencia por host | Juniper = **1 operacao SSH por equipamento** (`ssh-host-gate.ts`), compartilhada por todos os consumidores SSH do processo; orcamento total da API 85 s (`SSH_READONLY_TOTAL_BUDGET_MS`) com `destroy()` do socket em abort/timeout |
| Plataforma Junos | `JUNIPER_MX_JUNOS` (MX*) concentra o 422 de `MAC_TABLE`/`VLAN`; `JUNIPER_JUNOS` generico (EX/QFX) mantem o template sem homologacao — a restricao do MX nao se generaliza |
| Circuito ITOP | Peer `10.200.200.230` AS 264385 ESTABLISHED no MX204 (desde 11/12, 1 prefixo recebido), `ae0.3045` (ifIndex 730, VLAN 3045, desc `ITOP`), rede `10.200.200.228/30`, local `10.200.200.229`, remoto `10.200.200.230`, routing-instance `master` (inet.0), IPv6 `2804:532c:0:1::148/126` local `::149`. F1A: mesmo peer **IDLE**. BGP4-V2-MIB confirma indice `0.1.10.200.200.229.1.10.200.200.230` estado 6 |

**Testes:** `ssh-readonly-policy.test.ts` 184/184, `ssh-readonly-service.test.ts` 27/27, `ssh-client-impl.test.ts` 25/25, `ssh-readonly-routes.test.ts` 21/21, suite `infrastructure/ssh` 391/391, `host-routes.test.ts` 13/13 (4 novos de preservacao de porta), `prisma-host-repository.test.ts` + `app.test.ts` 58/58, MCP `server.test.ts` 16/16, `ssh-readonly-strict.test.ts` 4/4, build MCP OK.

**Porta SSH personalizada no PATCH:** `updateHostSchema` do PATCH passou a usar `sshUpdateInput` (`ssh.port` opcional); `PrismaHostRepository.updateHost` grava `sshPort: input.ssh.port ?? existing.sshPort` e a credencial usa a mesma porta; `DemoMapRepository.applySsh` idem. Nenhum fluxo de descoberta, importacao, polling ou health check escreve `sshPort` (unica escrita: `createHost` (default 22) e `updateHost` quando `ssh.port` e enviado). O Formulario Web sempre envia `ssh.port` com o valor atual do host (`host.ssh?.port ?? 22`), portanto salvar outro campo no formulario preserva a porta cadastrada.
