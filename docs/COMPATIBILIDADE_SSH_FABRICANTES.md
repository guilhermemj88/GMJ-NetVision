# Compatibilidade SSH por fabricante, familia, modelo e firmware

**Data:** 2026-12-21
**Escopo:** catalogo `ssh_read_host` (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`) e resolvedor de identidade (`apps/api/src/infrastructure/ssh/device-identity-resolver.ts`). Base: homologacao real na IMPLANTAR (ver `docs/HOMOLOGACAO_SSH_READONLY_MCP.md`) e banners SNMP ja coletados (`DeviceMetricSample.sysDescr` / `sysObjectId`). Nenhum comando novo foi inventado: toda capacidade declarada abaixo tem evidencia de campo; o que nao tem evidencia permanece como pendencia.

## 1. Principio: Huawei VRP nao e um unico dialeto

A homologacao real mostrou que a CLI muda dentro do proprio Huawei VRP conforme a familia/firmware:

| Familia / firmware | Modelos na IMPLANTAR | Evidencia | O que muda |
| --- | --- | --- | --- |
| **S6730 / S6720 — V200** (`VRP 5.170`, `V200R019..R022`) | S6730-H24X6C, S6730-H48X6C, S6720S-26Q-EI-24S-AC | S6730 homologado 17/17 em campo | Comandos classicos: `display arp all`, `display transceiver diagnosis interface <if>`, `display transceiver verbose`, `display memory-usage` |
| **S6750 / S6750-H — S6700 V600** (`Huawei YunShan OS 1.24`, `V600R024C00SPC500`) | BHE-VTA-S6750-MPLS-01, SPO-EQUINOX-6750-MPLS-01 | 14/17 em campo | `display arp all` -> "Too many parameters" (so `display arp` existe); `display transceiver verbose` e `display transceiver diagnosis interface <if>` -> "Unrecognized command"; `display memory-usage` -> "Unrecognized command" (`display cpu-usage` funciona) |
| **NE8000 — NetEngine 8000 V800** (`VRP 8.220`, `V800R022C00SPC600`) | NE8-IXBR, BHE-VTA-F1A-BGP-01, NE8000 F1A-8H20Q | 16/17 em campo | `display arp` sem `all` -> "Incomplete command" (`display arp all` funciona); `display transceiver verbose` e `diagnosis` -> "Unrecognized command"; memoria funciona; LLDP responde "Global LLDP is not enabled" quando a feature nao esta habilitada **no equipamento** (estado, nao incompatibilidade de comando) |
| **MA5800 — OLT** (`Huawei Integrated Access Software`) | IIE-VSR-X15-OLT-01 | 422 `VENDOR_NOT_SUPPORTED` | Nao e VRP de roteador/switch: `ssh_read_host` recusa por desenho (fail-closed) |
| Juniper MX204 — JUNOS 23.4R2-S7.4 | VTA-MX204-BGP-01 | SSH inacessivel (TCP 22 timeout, pre-existente) | Catalogo Junos mantido, **nao testado em campo** (NO-GO na homologacao) |
| MikroTik CCR1036 — RouterOS 6.46.1 (v6) | CCR 1036 - SERVIDOR | 14/17 em campo | `/mpls ldp neighbor print` -> "bad command name mpls" (pacote/menu MPLS ausente); `ALARMS`/`OPTICAL_TRANSCEIVERS`/`MPLS_LSP` -> 422 por desenho; RouterOS **v7** (MPLS nativo) nao existe equipamento autorizado na IMPLANTAR -> nao homologado |

## 2. Mudancas implementadas no catalogo

### 2.1 Resolucao de plataforma (`resolveSshReadonlyPlatform`)

`buildSshReadonlyPlan(vendor, operation, params, platform?)` aceita a plataforma resolvida do cadastro do host (`vendor`, `model`, `deviceType`), sem alterar a assinatura para chamadas antigas (default = template historico):

| Regra (por `model`, apos resolver o fabricante) | Plataforma |
| --- | --- |
| `S6750`, `S6750-H` | `HUAWEI_S6750_V600` |
| `NE8000 ...`, `NE8xxx`, `NE40E`, `NE20` | `HUAWEI_NE8000_V800` |
| `S6730*`, `S6720*`, `S5730*`, `S5735*`, `S5720*`, `S12700`, `S7700`, `S9700` | `HUAWEI_S_V200` |
| outro Huawei VRP (ou modelo vazio) | `HUAWEI_GENERIC` (template historico; nao inventa capacidade) |
| Juniper MX | `JUNIPER_JUNOS` |
| MikroTik/RouterOS | `MIKROTIK_ROUTEROS` |

### 2.2 Capacidades por plataforma (`assertPlatformCapability`)

| Operacao | V200 | V600 (S6750) | V800 (NE8000) | Generico Huawei |
| --- | --- | --- | --- | --- |
| `ARP_TABLE` | `display arp all` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | `display arp all` | `display arp all` |
| `OPTICAL_TRANSCEIVERS` | `display transceiver verbose` / `display transceiver diagnosis interface <if>` | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** | template historico |
| `SYSTEM_RESOURCES` | secoes `cpu` + `memory` | **somente `cpu`** (`display cpu-usage`) | secoes `cpu` + `memory` | secoes `cpu` + `memory` |
| `ROUTING_TABLE` | `<ip> <mask-length>` / `display ipv6 routing-table <ipv6> <len>` | igual (homologado) | igual (homologado) | igual |
| Demais 14 operacoes | inalteradas (17/17 homologadas no S6730) | inalteradas (14/17: falhavam justamente ARP, OPTICAL e memoria) | inalteradas (16/17) | inalteradas |

- Novo codigo de erro: `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` -> HTTP **422** na rota `POST /api/hosts/:hostId/ssh/read` (antes a secao voltava `ok=false` com o texto cru do equipamento). A recusa acontece **antes** de abrir SSH.
- `SYSTEM_RESOURCES` no V600 deixa de tentar `display memory-usage` (elimina resposta parcial sistematica nessa familia).
- RouterOS: quando `/mpls ...` responde `bad command name mpls`, a secao passa a retornar o erro explicito **"MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)"** em vez do texto cru de sintaxe. A ausencia de pacote/menu e tratada como funcionalidade nao suportada, nao como falha do template.
- Limites e seguranca preservados: concorrencia 2 (`SSH_READ_BUSY` 429), orcamento 8 s conexao + 20 s/secao (max. 56 s < 90 s do MCP), allowlist estrita, sem comandos novos.

### 2.3 O que permanece pendente de homologacao real

| Item | Situacao | Como fechar |
| --- | --- | --- |
| S6750 V600 com a nova classificacao | Comportamento esperado: 15/17 (ARP e OPTICAL viram 422; SYSTEM_RESOURCES com 1 secao) | Republicar (aprovacao) e repetir a matriz de 17 operacoes via MCP |
| NE8000 V800 com a nova classificacao | 16/17 (OPTICAL 422) + ARP `display arp all` | idem |
| S6720 (RNS-UAY-6720-MPLS-01) | Classificado V200 pela evidencia SNMP (`S6720 V200R019C10SPC500`); SSH esteve `FAILED` na homologacao | Habilitar/validar SSH no equipamento (fora do escopo desta etapa) e testar |
| RouterOS v7 | Sem equipamento autorizado; capacidades v7 (BGP, MPLS nativo) nao testadas | Autorizar um CCR v7 e executar a matriz |
| Juniper MX204 | SSH inacessivel (TCP 22 timeout) – NO-GO; comandos `show ldp ... | no-more`, `show mpls lsp | no-more`, `show route table inet.3 | no-more` nao testados em campo | Resolver alcance SSH (sem alterar ACL/config agora) e homologar |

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
- **ITOP (previsto, nao homologado):** modelos ainda sem teste real — `S6730S-H24X6C-A` (V200R019), `NE40E-M2K-B` (V800R021), `NE8000 M4` (V800R023) — classificados como `HUAWEI_S_V200`/`HUAWEI_NE8000_V800` pela politica atual; homologacao obrigatoria antes de expor `ssh_read_host` (ver [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) §5.6). CCR1072 com SSH desligado permanece fora.
