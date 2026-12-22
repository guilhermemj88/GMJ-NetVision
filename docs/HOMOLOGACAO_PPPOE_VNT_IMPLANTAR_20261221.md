# Homologação real PPPoE — VNT e IMPLANTAR (2026-12-21, somente leitura; nada publicado)

**Escopo:** validar em campo o commit `2d5e6d70` (total PPPoE agregado por SNMP GET direcionado + exclusão de interfaces dinâmicas), sem deploy, sem restart, sem migration e sem alteração de equipamentos. **Nada foi publicado, migrado, limpo ou alterado em produção.** As únicas ações em produção foram consultas SQL `SELECT`/estatísticas e SNMP/SSH somente leitura nos equipamentos autorizados.

> **Nota de atualização (2026-12-22):** o backport VNT descrito neste relatório foi **publicado e homologado na VNT em 2026-12-21 22:55:47 UTC** (release `vnt-pppoe-20261221T225530Z`; janela de 60 min; 0 amostras dinâmicas; GO com ressalva de memória). Ver [`PUBLICACAO_PPPOE_VNT_20261221.md`](./PUBLICACAO_PPPOE_VNT_20261221.md). As demais operadoras e a publicação do consolidado seguem não executadas.
>
> **Distinção IF-MIB ao vivo × legado PostgreSQL (obrigatória):** os totais de 13.134/13.136 neste relatório referem-se a **linhas dinâmicas legadas armazenadas no PostgreSQL** (inventário histórico acumulado), não a interfaces presentes no IF-MIB no momento nem a sessões ativas. No audit, o IF-MIB ao vivo da VNT tinha RIO 142 (3 `<pppoe-*>`), DED 121 (27), NOC 39 (0 `<pppoe-*>`; 2 PPTP + 1 L2TP), CGNAT 20, NE40-BNG 157 e NE8000-BNG 111 (0 dinâmicas); ver §2.1 de [`PPPOE_MONITORAMENTO.md`](./PPPOE_MONITORAMENTO.md).

**Base de código validada:** `consolidation/graficos-implantar-20261217`, commit `2d5e6d70` + correções desta homologação (ver §9).

## 1. Resumo executivo e GO/NO-GO por operadora

| Operadora / alvo | Estado real da OID / coleta | Parecer |
| --- | --- | --- |
| **VNT — BNGs Huawei NE40/NE8000** | OID agregada responde em `RTR-CBF-VNV-NE40-BNG-01` e `RTR-CBF-JDM-NE8000-BNG-MPLS-01`; **NoSuchObject** em `RTR-CBF-VNV-NE40-BGP-01` e `RTR-CBF-JDM-NE8000-BGP-01` do mesmo modelo/família | **GO** para publicar a correção e expor total somente nos equipamentos cuja OID é suportada; os demais ficam `pppSupported=false` (limitação registrada, sem valor inventado) |
| **VNT — BNGs MikroTik CCR1036 (RIO e DED)** | OID `1.3.6.1.4.1.9.9.150.1.1.1.0` = 2 e 27; tabela de sessões ao vivo = 2 e 27, **todas PPPoE** | **NO-GO para “PPPoE online”**: a OID RouterOS soma sessões PPP ativas (PPPoE + PPTP/L2TP); a ausência momentânea de PPTP/L2TP não prova que o equipamento só oferece PPPoE; o perfil MikroTik deixa de declarar a OID e o equipamento fica não suportado para total PPPoE (total PPP não é apresentado como PPPoE) |
| **VNT — RB1016 NOC** | OID = 3; tabela de sessões = 2 PPTP + 1 L2TP, **0 PPPoE** | **NO-GO para “PPPoE online”**: contador PPP total; perfil MikroTik sem OID; não suportado para total PPPoE |
| **VNT — switches Huawei S5732/S5700 e BGP NE40/NE8000** | OID Huawei ausente (`NoSuchObject`) | **NO-GO / não suportado** para total PPPoE; sem valor inventado |
| **VNT — CCR1072 CGNAT** | OID = 0, nenhuma sessão | **NO-GO para PPPoE-only** pelo mesmo motivo semântico; zero continua sendo valor válido quando houver capability PPPoE comprovada (Huawei) |
| **VNT — backport cirúrgico** | Patch candidato contra a release ativa `vnt-ssh-mikrotik-c0b56a5f`, sem migration; build offline e smoke test OK | **GO técnico para autorização**; **não publicado**; aguarda aprovação específica |
| **IMPLANTAR — NE40 BRAS (`BHE-VTA-NE40-BRAS-01`)** | OID Huawei = 22.128 (DB 22.132 no intervalo de poll) | **GO** para publicação do código; total válido |
| **IMPLANTAR — NE8000 F1A BGP (`BHE-VTA-F1A-BGP-01`)** | OID Huawei = **0** válido | **GO** de capability (zero preservado); é BGP, não concentrador PPPoE |
| **IMPLANTAR — `NE8-IXBR` (NE8000 F1A)** | Mesma família/versão do F1A anterior, mas **NoSuchObject** | **NO-GO / não suportado** naquele equipamento; evidencia que a capability é por dispositivo, não só por modelo/versão |
| **IMPLANTAR — S6730/S6750/S6720/MA5800** | `NoSuchObject` | **NO-GO / não suportado** para total PPPoE |
| **IMPLANTAR — Juniper MX204 (`VTA-MX204-BGP-01`)** | OIDs Huawei/MikroTik ausentes; produção antiga ainda exibe `pppSupported=true, pppOnline=0, SNMP_JUNIPER` | **NO-GO** para OID agregada; o código novo remove o WALK periódico da subscriber table e marca não suportado (sem valor) |
| **IMPLANTAR — CCR 1036 SERVIDOR** | OID = 9; tabela de sessões = 8 PPTP + 1 L2TP, **0 PPPoE** | **NO-GO para “PPPoE online”**: contador PPP total; perfil MikroTik sem OID; não suportado para total PPPoE |
| **IMPLANTAR — `BHE-VTA-6730-MPLS-02`** | Timeout (~4 s; host já FAILED) | **Indisponível**; timeout preserva último valor válido/não gera zero artificial |
| **`search_pppoe_sessions` (VNT e IMPLANTAR)** | Sem coleta real de sessões individuais; nenhum dado individual exposto | **NO-GO / indisponível** até existir coletor real validado e autorizado |

**Conclusão:** o conjunto pode ser publicado (após aprovação) como correção de monitoramento e capability, com **limitações explícitas por equipamento**. Não há fonte PPPoE-only validada para os equipamentos mistos/antigos; nada deve ser preenchido por inferência.

## 2. Validação real das OIDs (SNMP GET direcionado, 2026-12-21 ~21:16–21:27 UTC)

Método: `snmpget -v2c -t 2 -r 1` direcionado para a OID escalar + `sysDescr`/`sysObjectID`; community obtida em memória a partir da credencial criptografada do banco (nunca impressa). Consultas somente leitura; nenhum WALK de sessão periódico.

### 2.1 Huawei `1.3.6.1.4.1.2011.5.2.1.14.1.2.0`

| Operadora | Equipamento | Modelo / sysObjectID | Resultado | Semântica / observação |
| --- | --- | --- | --- | --- |
| VNT | `RTR-CBF-VNV-NE40-BNG-01` | NE40E-M2K-B / `.1.3.6.1.4.1.2011.2.62.30` | **Gauge32 = 9.733** | Contador agregado válido; DB `pppOnline` 9.730→9.781 no intervalo (flutuação normal de sessões). **GO** |
| VNT | `RTR-CBF-JDM-NE8000-BNG-MPLS-01` | NE8000 M4 / `.1.3.6.1.4.1.2011.2.360.1.55` | **Gauge32 = 48** | Válido; DB 48. **GO** |
| VNT | `RTR-CBF-JDM-NE8000-BGP-01` | NE8000 M4 / mesmo sysObjectID | **NoSuchObject** | Não implementa a OID; não é zero. **Não suportado** |
| VNT | `RTR-CBF-VNV-NE40-BGP-01` | NE40 / `.1.3.6.1.4.1.2011.2.62.30` | **NoSuchObject** | Mesmo sysObjectID do BNG que responde; capability é por dispositivo/instância. **Não suportado** |
| VNT | `SW-CBF-VNV-5732-MPLS-01`, `SW-SPA-SJO-5732-MPLS-01`, `SW-RIO-BAR-5700-AGG-01` | S5732 / S5700 | **NoSuchObject** | Switches sem contador PPPoE. **Não suportado** |
| IMPLANTAR | `BHE-VTA-NE40-BRAS-01` | NE40E-M2K-B / `.1.3.6.1.4.1.2011.2.62.30` | **Gauge32 = 22.128** | Válido; DB 22.132 no intervalo. **GO** |
| IMPLANTAR | `BHE-VTA-F1A-BGP-01` | NE8000 F1A-8H20Q / `.1.3.6.1.4.1.2011.2.360.1.5` | **Gauge32 = 0** | **Zero válido** preservado; não confundir com ausência. **GO de capability** |
| IMPLANTAR | `NE8-IXBR` | NE8000 F1A / `.1.3.6.1.4.1.2011.2.360.1.5` | **NoSuchObject** | Mesmo modelo/versão do F1A que responde 0; confirma necessidade de detecção por dispositivo. **Não suportado** |
| IMPLANTAR | S6730/S6750/S6720/MA5800 (9 equipamentos) | S6730-H24X6C/H48X6C, S6750, S6720S, MA5800-X15 | **NoSuchObject** | Sem OID agregada; **não suportado** |
| IMPLANTAR | `BHE-VTA-6730-MPLS-02` | — | **TIMEOUT (~4 s)** | Indisponibilidade; preservar último valor válido, **nunca zero**. Host já FAILED |
| IMPLANTAR | `VTA-MX204-BGP-01` | Juniper MX204 JUNOS 23.4R2-S7.4 | **NoSuchObject** | Juniper não implementa a OID Huawei; perfil Juniper fica sem OID e sem WALK periódico |

### 2.2 MikroTik `1.3.6.1.4.1.9.9.150.1.1.1.0`

| Operadora | Equipamento | Modelo | OID escalar | Tabela de sessões ao vivo (contagem) | Veredito |
| --- | --- | --- | ---: | --- | --- |
| VNT | `RTR-RIO-BAR-CCR1036-BNG-01` | CCR1036 | **2** | 2 sessões, **todas PPPoE** (2/2 casadas por login; 3 interfaces `<pppoe-*>` no IF-MIB, 1 sem par na tabela) | **NO-GO para PPPoE-only**: OID = PPP total; ausência momentânea de PPTP/L2TP não é prova suficiente |
| VNT | `RTR-CBF-VNV-CCR1036-DED-01` | CCR1036 | **27** | 27 sessões, **todas PPPoE** (27/27 casadas; 27 interfaces dinâmicas) | **NO-GO para PPPoE-only**: mesmo motivo |
| VNT | `RTR-CBF-ESC-CCR1016-NOC-01` | RB1016 (CCR1016-12G) | **3** | 3 sessões = **2 PPTP + 1 L2TP, 0 PPPoE** | **NO-GO**: OID é total PPP, não PPPoE; perfil sem OID |
| VNT | `RTR-CBF-JDM-CCR1072-CGNAT-01` | CCR1072 | **0** | 0 sessões | **NO-GO para PPPoE-only**: perfil MikroTik sem OID; zero válido somente quando capability comprovada |
| IMPLANTAR | `CCR 1036 - SERVIDOR` | CCR1036 | **9** | 9 sessões = **8 PPTP + 1 L2TP, 0 PPPoE** | **NO-GO**: OID é total PPP, não PPPoE; perfil sem OID |

**Semântica comprovada:** no RouterOS o escalar `1.3.6.1.4.1.9.9.150.1.1.1.0` (subárvore Cisco-style `1.3.6.1.4.1.9.9.150`, tabela `1.1.3`) conta **sessões PPP ativas**, não exclusivamente PPPoE. Em RIO/DED o valor coincide com PPPoE no instante observado, mas **a ausência momentânea de sessões PPTP/L2TP não comprova que o equipamento ofereça apenas PPPoE**; o perfil `mikrotik` deixou de declarar a OID como capability PPPoE e o equipamento fica não suportado para o total PPPoE (sem publicar PPP total como PPPoE). Não foi inventada outra OID.

### 2.3 Tratamento de zero, timeout e OID ausente

- **Zero é valor válido** (`BHE-VTA-F1A-BGP-01`, `CCR1072-CGNAT`): persiste `saveReading(online=0, supported=true)`; nunca vira “sem dado”.
- **Timeout/erro de leitura**: `saveFailure` sem alterar `pppOnline`/`pppUpdatedAt`; a idade/frescor (180 s) faz o consumidor tratar como antigo/indisponível — não gera zero.
- **NoSuchObject/NoSuchInstance**: o `net-snmp` filtra varbinds com erro e devolve lista vazia; o `PppPollingService` agora detecta `rows.length === 0` (e texto `No Such Object/Instance`) e chama `markUnsupported` — limitação registrada, sem valor artificial. Antes isso era tratado como “valor inválido” e mantinha stale.
- **Perfil Huawei:** `huawei-generic` deixou de declarar a OID; apenas `huawei-ne40` (novo) e `huawei-ne8000` declaram. S6730/S6750/S5732/S5700/S6720/MA5800/Juniper/Datacom ficam sem OID e são marcados não suportados sem GET.
- **Juniper:** `pppSubscriberTable` não existe mais em `SnmpProfile`; não há WALK periódico; a produção VNT/IMPLANTAR antiga ainda mostra `VTA-MX204` com `pppSupported=true, pppOnline=0, SNMP_JUNIPER`, que a próxima coleta do código novo limpa via `markUnsupported`.

## 3. Classificador contra inventários reais (VNT e IMPLANTAR)

Executado o classificador real `isDynamicPppoeSessionInterface` (`packages/shared/src/pppoe-interface.ts`) sobre export somente leitura de `Interface` dos dois bancos. A classificação por nome foi corroborada no IF-MIB ao vivo por `ifName`, `ifDescr`, `ifType` e `ifOperStatus`: nas sessões RouterOS dinâmicas o `ifType` é **23 (ppp)** e `name = description = <pppoe-login>`; as interfaces preservadas de transporte/VLAN aparecem com `ifType` 6/135/209 etc. e não casam o padrão dinâmico.

### 3.1 VNT — 14.882 interfaces em 11 equipamentos

| Equipamento | Vendor/Model | Total | Dinâmicas excluídas | Preservadas | PPPoE estáticas/transporte | PPTP/L2TP preservadas | Ambíguas `if<ifIndex>` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTR-CBF-ESC-CCR1016-NOC-01 | MikroTik RB1016 | 774 | 0 | 774 | 3 | 738 | 0 |
| RTR-CBF-JDM-CCR1072-CGNAT-01 | MikroTik CCR1072 | 20 | 0 | 20 | 0 | 0 | 0 |
| RTR-CBF-JDM-NE8000-BGP-01 | Huawei NE8000 | 11 | 0 | 11 | 0 | 0 | 0 |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 | Huawei NE8000 | 115 | 0 | 115 | 9 | 0 | 0 |
| RTR-CBF-VNV-CCR1036-DED-01 | MikroTik CCR1036 | 2.090 | 1.996 | 94 | 1 | 0 | 0 |
| RTR-CBF-VNV-NE40-BGP-01 | Huawei NE40 | 18 | 0 | 18 | 0 | 0 | 0 |
| RTR-CBF-VNV-NE40-BNG-01 | Huawei NE40 | 159 | 0 | 159 | 20 | 0 | 0 |
| RTR-RIO-BAR-CCR1036-BNG-01 | MikroTik CCR1036 | 11.549 | 11.138 | 411 | 1 | 0 | 271 |
| SW-CBF-VNV-5732-MPLS-01 | Huawei S5732 | 59 | 0 | 59 | 0 | 0 | 0 |
| SW-RIO-BAR-5700-AGG-01 | Huawei S5700 | 37 | 0 | 37 | 0 | 0 | 0 |
| SW-SPA-SJO-5732-MPLS-01 | Huawei S5732 | 50 | 0 | 50 | 1 | 0 | 0 |
| **TOTAL VNT** | | **14.882** | **13.134 (88,25 %)** | **1.748 (11,75 %)** | **35** | **738** | **271** |

- **Preservadas claras:** 704 (1.748 − 35 − 738 − 271) — físicas, VLANs, LAGs, subinterfaces de serviço, `Virtual-Ethernet*`, `Virtual-Template*`, `pppoe-out*`, `pp0` base.
- **PPPoE estáticas/transporte (35):** ex. `pppoe-out1`, `vlan3577-teste-pppoe`, `VLAN901-PPPoE-*`, `Virtual-Ethernet0/2/*.1000`, `GigabitEthernet0/3/6.3000`, `Eth-Trunk18.3046` — **preservadas** (não excluídas).
- **PPTP/L2TP preservadas (738, todas RB1016):** não são PPPoE; preservadas no inventário e usadas como evidência para o guard semântico MikroTik.
- **Ambíguas (271, todas RIO):** nomes fallback `if<ifIndex>` (ex. `if15980191`) criados historicamente quando o nome não foi coletado; 266 `UNKNOWN`, 5 `UP`. **Não foram excluídas automaticamente** (poderiam ser interfaces legítimas sem nome); ficam registradas como pendência de reconciliação/limpeza futura com aprovação. Outras 13 linhas com nome `if<index>` foram classificadas como dinâmicas porque a `description` era `<pppoe-login>` (o classificador usa nome **ou** descrição).
- **Validação ao vivo (IF-MIB WALK, VNT):** RIO 142 interfaces (3 dinâmicas `<pppoe-*>`, 139 preservadas), DED 121 (27 dinâmicas, 94 preservadas), NOC 39 (0 `<pppoe-*>`, 2 PPTP + 1 L2TP), CGNAT 20 (0 dinâmicas), NE40-BNG 157 (0 dinâmicas), NE8000-BNG 111 (0 dinâmicas), S5700 37 (0 dinâmicas). O banco contém **muito mais linhas do que o equipamento ao vivo** (RIO 11.549 vs 142; DED 2.090 vs 121; NOC 774 vs 39) porque as linhas legadas nunca foram apagadas; após a correção elas permanecem no banco (histórico preservado), mas fora de descoberta/leitura/poll.

### 3.2 IMPLANTAR — 3.222 interfaces em 19 equipamentos com interfaces (20 SNMP; `BHE-VTA-6730-MPLS-02` em timeout)

| Equipamento | Vendor/Model | Total | Dinâmicas | Preservadas | PPPoE estáticas/transporte | PPTP/L2TP | Ambíguas |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BHE-LIKEE-6730-MPLS-01 | Huawei S6730-H24X6C | 141 | 0 | 141 | 3 | 0 | 0 |
| BHE-MQT-6730-MPLS-01 | Huawei S6730-H48X6C | 89 | 0 | 89 | 0 | 0 | 0 |
| BHE-VTA-6730-MPLS-01 | Huawei S6730-H48X6C | 395 | 0 | 395 | 6 | 0 | 0 |
| BHE-VTA-6730-MPLS-03 | Huawei S6730-H24X6C | 191 | 0 | 191 | 4 | 0 | 0 |
| BHE-VTA-F1A-BGP-01 | Huawei NE8000 F1A-8H20Q | 210 | 0 | 210 | 0 | 0 | 0 |
| BHE-VTA-NE40-BRAS-01 | Huawei NE40 | 141 | 0 | 141 | 4 | 0 | 0 |
| BHE-VTA-S6750-MPLS-01 | Huawei S6750 | 286 | 0 | 286 | 0 | 0 | 0 |
| CCR 1036 - SERVIDOR | Mikrotik CCR 1036 | 119 | 0 | 119 | 2 | 48 | 0 |
| CEM-CEASA-6730-MPLS-01 | Huawei S6730-H24X6C | 170 | 0 | 170 | 2 | 0 | 0 |
| CEM-CEN-6730-MPLS-01 | Huawei S6730-H24X6C | 138 | 0 | 138 | 1 | 0 | 0 |
| IIE-VSR-6730-MPLS-01 | Huawei S6730-H24X6C | 178 | 0 | 178 | 5 | 0 | 0 |
| IIE-VSR-X15-OLT-01 | Huawei MA5800-X15 | 76 | 0 | 76 | 0 | 0 | 0 |
| NE8-IXBR | Huawei NE8000 F1A | 37 | 0 | 37 | 0 | 0 | 0 |
| RNS-FLOR-6730-MPLS-01 | Huawei S6730-H24X6C | 115 | 0 | 115 | 0 | 0 | 0 |
| RNS-UAY-6720-MPLS-01 | Huawei S6720S-26Q-EI-24S-AC | 42 | 0 | 42 | 0 | 0 | 0 |
| SBA-GEN-6730-MPLS-01 | Huawei S6730-H24X6C | 120 | 0 | 120 | 3 | 0 | 0 |
| SPO-EQUINIX-6730-MPLS-01 | Huawei S6730 | 76 | 0 | 76 | 0 | 0 | 0 |
| SPO-EQUINIX-6750-MPLS-01 | Huawei S6750-H | 94 | 0 | 94 | 0 | 0 | 0 |
| VTA-MX204-BGP-01 | JUNIPER MX204 | 604 | 0 | 604 | 1 | 0 | 0 |
| **TOTAL IMPLANTAR** | | **3.222** | **0** | **3.222** | **31** | **48** | **0** |

- **Ao vivo (IF-MIB WALK):** NE40-BRAS 140 (0 dinâmicas), F1A-BGP 196 (0 dinâmicas), MX204 604 (0 `pp0.<unit>`; `pp0` base preservado), CCR 1036 80 (0 `<pppoe-*>`, 9 sessões PPP).
- **Impacto do classificador na IMPLANTAR:** 0 interfaces dinâmicas PPPoE no inventário atual; nenhuma linha é excluída hoje. A mudança protege contra sessões futuras (MikroTik/Juniper) e corrige semântica/capability sem tocar no inventário existente.
- **Implantar `InterfaceMetricSample`:** tabela particionada (49 partições), ~1,31 M linhas vivas na partição de 2026-12-21; nenhuma interface dinâmica atual → impacto imediato de exclusão = 0 amostras.

### 3.3 Amostras históricas e estimativa de redução na VNT

- `InterfaceMetricSample`: **108.848.760 linhas**, **32 GB** (tabela + índices); `n_distinct(interfaceId)` no planejador = 2.282; há 14.882 linhas em `Interface`.
- Amostragem `TABLESAMPLE SYSTEM (0.2)` (221.937 linhas; leitura ~18 MB, sem varredura completa de 32 GB): **22.022 (9,92 %)** em interfaces dinâmicas → estimativa **~10,8 M linhas (~9,9 %; ~3,2 GB proporcionais)** de histórico associado a interfaces dinâmicas (RIO ~7,2 M; DED ~3,6 M). O restante (~89,1 M) é de interfaces preservadas. Contagem exata exigiria varredura de 32 GB e não foi executada.
- **Redução de carga após o backport:** o conjunto carregado por `getHost`/`listHosts` cai de **14.882** para **1.748** linhas (−88,25 %) — e para 1.477 se as 271 ambíguas forem omitidas numa limpeza futura aprovada; o poll deixa de gravar/processar qualquer `<pppoe-*>`/`pp0.*` (antes, no pico, 13.134 alvos possíveis; 11.138 só no RIO). Em estado atual ao vivo (RIO 142, DED 121), o número de sessões ativas é bem menor, mas o custo de banco/memória vinha das linhas legadas e do histórico; a redução estrutural é de ~88 % do inventário monitorado e elimina a fração dinâmica das novas gravações.

## 4. Caminhos de coleta e limite na origem (WALK)

Confirmado no código oficial (`2d5e6d70` + correções) que as interfaces dinâmicas não entram em:

- **Descoberta/persistência:** `SnmpV2cDiscoveryAdapter.discoverIfMib` filtra antes de retornar; `SnmpService.discoverAndPersist` reaplica após enriquecimento SSH; `PrismaHostRepository.createHost`/`replaceInterfaces` filtram entrada; `replaceInterfaces` não cria/atualiza sessão dinâmica.
- **Leitura/carga:** `listHosts`/`getHost` aplicam `MONITORED_INTERFACE_WHERE` (`name NOT LIKE '<pppoe-%'`) e filtram `isDynamicPppoeSessionInterface` em memória (descrição/`pp0.*`); métricas recentes e snapshots só das visíveis.
- **Status, tráfego, erros/descartes, alarmes e ocorrências:** status restritos aos `trackedIfIndexes` monitorados; `buildTrafficSamples` descarta dinâmicas; `AlarmEngine` recebe somente `currentDevice.interfaces` monitoradas; amostras de status/erro/descarte não são geradas para dinâmicas.
- **Métricas históricas:** `getLatestCounterSnapshots` filtra em SQL; `getRecentInterfaceMetricSamples` filtra `<pppoe-*>`/`pp0.*`; `saveSnmpPoll` recebe apenas amostras monitoradas.
- **Descoberta automática por novo `ifIndex`:** `discoverUnknownInterfaces` sonda `ifName`/`ifDescr` por GET direcionado em MikroTik/Juniper/vazio; índice que casa sessão dinâmica entra em cache (TTL 1 h, máx. 4.096) e não dispara descoberta completa; rajadas >64 índices são ignoradas (churn); descoberta horária continua reconciliando portas físicas.
- **Coleta seletiva (consolidado):** `PrismaSnmpCollectionRepository.baseCte` exclui `<pppoe-*>` e `pp0.<unit>`; `findInterfaces` rejeita alvo dinâmico; inventário, resumos e plano herdam o filtro. A VNT não possui coleta seletiva nesta linhagem antiga (não há caminho a ajustar no backport).
- **Gráficos/busca (consolidado):** `PrismaChartInventory`/`Resolver` excluem dinâmicas; `interfaceSearchWhere` aplica o filtro na contagem e na página (paginação consistente). A VNT antiga não tem módulo de gráficos; busca global recebeu filtro no backport.

**O que os WALKs completos ainda retornam (limite na origem):** o IF-MIB `WALK` de `ifName/ifDescr/ifType/ifOperStatus` e os WALKs de status/contadores (`ifAdminStatus`, `ifOperStatus`, `ifHCInOctets`, etc.) continuam trazendo varbinds de sessões dinâmicas no RouterOS/Juniper — o filtro após o WALK reduz parsing, memória, gravação, alarmes e processamento, mas **não reduz o tráfego SNMP do WALK**. Medições ao vivo em 2026-12-21: RIO 142 varbinds por tabela (3 dinâmicos), DED 121 (27 dinâmicos), NOC 39 (0 PPPoE), CGNAT 20 (0), CCR IMPLANTAR 80 (0 `<pppoe-*>`), NE40 VNT 157 (0), NE8000 VNT 111 (0), NE40 IMPLANTAR 140 (0), F1A 196 (0), MX204 604 (0 `pp0.<unit>`).
**Mitigação na origem avaliada:** (a) filtro no agente por SNMP view/ACL exigiria alterar equipamento — **não autorizado**; (b) substituir WALK por GET direcionado por `ifIndex` monitorado é o modelo da coleta seletiva (15 interfaces atuais) e reduz varbinds, mas aumenta número de requisições e não é padrão para todos os hosts; (c) manter WALK filtrado após leitura é o caminho seguro para esta etapa, com monitoramento do volume de varbinds; (d) não fazer WALK periódico da tabela de sessões (proibido pela definição).

## 5. Segurança do histórico, `replaceInterfaces` e reuso de `ifIndex`

- **Nenhum `DELETE`/`DROP`/`TRUNCATE` foi executado.** Em `2d5e6d70`, `replaceInterfaces` só usa `upsert`, `update` e `create`; não existe `interface.delete`/`deleteMany` em código de descoberta. `reconcileMissing` apenas marca ausências monitoráveis como `operStatus/adminStatus = UNKNOWN` (nunca apaga).
- **Cascata:** no schema/banco, `Interface` tem `ON DELETE CASCADE` para `InterfaceMetricSample`, `InterfaceOpticalSample`, `InterfaceHourly`/retenção, alarmes, ocorrências, mapeamentos e políticas. Como a descoberta não deleta `Interface`, essas cascatas **não são acionadas**. O único caminho de exclusão em massa é a remoção administrativa do host (`DELETE /api/hosts/:id`, que apaga `Device` em cascata) — fora do escopo de descoberta/poll e não executado.
- **Reuso de `ifIndex`:** `interfaceIdentityChanged` compara nome válido; se o mesmo `ifIndex` aparece com outra identidade (ex.: sessão antiga `<pppoe-login>` deu lugar a uma interface física/VLAN), a linha antiga é movida para `ifIndex` sintético negativo, com status `UNKNOWN`, preservando `id` e amostras; uma nova linha é criada sem herdar histórico. Teste de regressão adicionado para colisão de linha legada dinâmica. No banco VNT há 0 linhas com `ifIndex < 0` hoje; a coluna é `integer` e o índice único `(deviceId, ifIndex)` suporta o valor negativo.
- **Linhas legadas:** permanecem no banco (VNT: 13.134 dinâmicas legadas; IMPLANTAR: 0); não são apagadas nem atualizadas por nova descoberta. O histórico de interfaces dinâmicas antigas (~10,8 M amostras estimadas na VNT) é preservado e continua acessível apenas por diagnóstico sob demanda por id autorizado, não por listagens/poll/gráficos automáticos.
- **VNT produção atual (antes do backport):** `replaceInterfaces` antigo faz upsert por `(deviceId, ifIndex)` sem proteção de identidade; se um `ifIndex` for reutilizado por outra interface, a linha legada poderia ter nome atualizado e histórico misturado. O patch candidato inclui a proteção de identidade; a auditoria não executou nenhuma alteração para corrigir dados existentes.

## 6. Viabilidade do backport cirúrgico VNT

- **Release ativa:** `/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f` (`dist/server.cjs` 1.745.009 B, SHA-256 `c0b56a5f…`); base reconstruída do sourcemap + backport SSH MikroTik; `BUILD.json` e `README-rollback.txt` no backup `/opt/GMJ-NetVision-backups/vnt-ssh-mikrotik-20261221T150659Z/`.
- **Schema:** VNT 35 migrations aplicadas; consolidado 57 (22 pendentes). O backport **não cria migration nem usa tabela nova**; usa apenas `Interface`/`InterfaceMetricSample`/`Device` existentes. `Interface.ifIndex` é `integer`; índice único `Interface_deviceId_ifIndex_key` existe. `InterfaceMetricSample` VNT não é particionada; nenhuma mudança de schema é necessária.
- **Patch candidato:** `deploy/vnt-backport-pppoe/vnt-pppoe-exclusao-backport.patch` (11 arquivos; 29.168 B) gerado contra `vnt-backport-src.tar.gz`; aplica limpo (`git apply --check` OK).
- **Arquivos:** classificador shared + export; filtro na descoberta; `snmp-service` (filtro de status/alarmes/tráfego, sonda de `ifIndex` desconhecido, proteção contra churn); `prisma-host-repository` (list/get/search/create/replace, snapshots, amostras recentes, óptica, proteção de reuso de `ifIndex`); `ppp-polling-service` (NoSuchObject, zero, timeout, guard MikroTik misto); perfis Huawei (OID só NE40/NE8000). Não foram alterados arquivos SSH; marcadores `executeExec` e `system identity print` seguem no bundle.
- **Validação offline:** build esbuild 0.28.2 gerou bundle candidato 1.753.431 B (`node --check` OK); baseline reconstruído 1.745.122 B (release ativa 1.745.009 B); **124 rotas `/api/...` idênticas** (0 add/remove); smoke test do `PppPollingService` da linhagem VNT OK (NoSuch→unsupported; 0→reading; timeout→failure; MikroTik misto→unsupported sem GET).
- **Limitações/bloqueios:** o tar reconstruído não contém arquivos somente-tipo (ex.: `src/infrastructure/snmp/profiles/types.ts`) nem suíte de testes da VNT; o build usa esbuild com `import type` apagado. Não há coleta seletiva/gráficos/módulo de retenção nessa linhagem antiga; o backport cobre apenas os caminhos existentes. Não foi executado teste de runtime na VNT. **GO técnico para preparar publicação, condicionado à aprovação e janela; não publicar sem autorização.**
- **Backup/rollback:** procedimento em `deploy/vnt-backport-pppoe/README.md`; `rollback-vnt-pppoe.sh` restaura o drop-in anterior (`vnt-ssh-mikrotik-c0b56a5f`, mantendo o backport SSH MikroTik) e valida `/health`/hash. Backup proposto inclui release anterior, drop-ins e hash; nenhum backup foi alterado/apagado nesta etapa.

## 7. `search_pppoe_sessions` — permanece indisponível

| Fonte potencial | O que existe | Situação para sessões individuais |
| --- | --- | --- |
| Huawei BRAS PPPoX | Nenhuma coleta de sessão individual no código; IF-MIB não expõe sessões; OID agregada validada em NE40/NE8000 | Sem tabela/OID de sessões validada; não inventar OIDs; não habilitar |
| Juniper Subscriber Management | Coletor `juniper-ppp-subscriber-collector` existe somente como diagnóstico sob demanda autorizado (OIDs de subscriber table validados em campo) | WALK periódico proibido para total; não é coleção de sessões individuais do MCP; não expor via `search_pppoe_sessions` |
| MikroTik PPP Active | Tabela observada por SNMP (`1.3.6.1.4.1.9.9.150`, colunas de login/IP) em sonda de leitura; requer WALK e contém dados sensíveis | Não coletar periodicamente; não armazenar; não expor; `search_pppoe_sessions` continua indisponível |
| RADIUS Accounting | Nenhuma integração/credencial/consulta no NetVision ou MCP | Sem fonte real |

Qualquer futura coleta individual exigirá aprovação específica, validação de fonte real, paginação/limites, isolamento por operadora, ocultação de dados sensíveis e política de retenção; nada disso foi implementado nesta etapa.

## 8. Histórico agregado PPPoE — proposta separada

Sem criar migration nesta etapa. A proposta de tabela/agregação por equipamento (uma amostra agregada por BNG/intervalo, nunca por sessão; `deviceId`, `bucketStart`, `validSamples`, `onlineLast`, `onlineMin`, `onlineMax`, `source`, qualidade/frescor; 24 h, mínimo, máximo, média e comparação com dia anterior) está em [`PROPOSTA_HISTORICO_PPPOE_AGREGADO.md`](./PROPOSTA_HISTORICO_PPPOE_AGREGADO.md). `device.ppp.online_history` permanece `PPPOE_HISTORY_DISABLED` até aprovação e migration própria.

## 9. Correções de código desta homologação (não publicadas)

Além do commit `2d5e6d70`, esta homologação corrigiu, em código e testes:

1. `PppPollingService`: `NoSuchObject`/`NoSuchInstance` (lista vazia do `net-snmp` ou texto) → `markUnsupported`, nunca zero; valor inválido continua `saveFailure` preservando o último valor; timeout preserva o último valor; zero continua válido.
2. MikroTik: o perfil `mikrotik` deixou de declarar `pppOnlineOid`; o escalar RouterOS é total PPP ativo e não há evidência suficiente de PPPoE-only (a ausência momentânea de PPTP/L2TP não basta). O equipamento é marcado não suportado para total PPPoE, sem GET e sem publicar PPP total como PPPoE.
3. Perfil `huawei-ne40` explícito; `huawei-generic` e S5732/S5700/S6720/S6730/S6750 deixam de declarar a OID Huawei; apenas `huawei-ne40` e `huawei-ne8000` declaram.
4. Teste de regressão para colisão de `ifIndex` com linha legada dinâmica em `replaceInterfaces`, confirmando preservação do histórico (linha antiga em `ifIndex` negativo).
5. Documentação (`PPPOE_MONITORAMENTO.md`, este relatório, proposta de histórico, evidências, estado/histórico/roadmap) e artefatos de backport em `deploy/vnt-backport-pppoe/`.

Testes locais após as correções (sem banco de produção): API **364 arquivos / 5.748 testes passed** (132 skipped); shared **32 arquivos / 367 testes**; MCP **80 testes**.

## 10. Pendências e autorização

- **Não publicado** em VNT, IMPLANTAR, ITOP ou SPEEDYWAY; nenhuma migration, restart, limpeza de linhas legadas ou alteração de equipamento.
- **Aguardando aprovação:** publicação do consolidado com as correções (IMPLANTAR e/ou VNT), backport VNT (com backup/rollback), e decisão sobre as 271 interfaces ambíguas `if<ifIndex>` da VNT (não excluídas).
- **Depende de novos coletores/fontes:** PPPoE-only para RouterOS com PPTP/L2TP, OID agregada para dispositivos Huawei que responderam NoSuchObject, e qualquer coleta individual para `search_pppoe_sessions`.
- **ITOP/VNT/SPEEDYWAY:** VNT foi inspecionada somente leitura; ITOP/SPEEDYWAY não foram alteradas nesta etapa.
