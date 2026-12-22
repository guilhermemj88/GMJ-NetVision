# Monitoramento PPPoE — definição definitiva, coleta agregada e exclusão de sessões dinâmicas

**Data:** 2026-12-21  
**Escopo:** código-fonte oficial (`consolidation/graficos-implantar-20261217`), padrão para **todas as operadoras** (não é flag exclusiva da VNT).  
**Sem alteração de equipamentos:** nenhuma escrita em equipamento, migration ou limpeza de histórico foi executada. A inspeção em instalações reais foi leitura (SQL somente leitura e SNMP/SSH somente leitura na VNT e na IMPLANTAR); o backport VNT foi publicado e homologado em 2026-12-21 22:55 UTC ([`PUBLICACAO_PPPOE_VNT_20261221.md`](./PUBLICACAO_PPPOE_VNT_20261221.md)). **Homologação real, OIDs validadas, classificador sobre inventários reais, auditoria de histórico e viabilidade do backport VNT:** [`HOMOLOGACAO_PPPOE_VNT_IMPLANTAR_20261221.md`](./HOMOLOGACAO_PPPOE_VNT_IMPLANTAR_20261221.md). **Proposta de histórico agregado:** [`PROPOSTA_HISTORICO_PPPOE_AGREGADO.md`](./PROPOSTA_HISTORICO_PPPOE_AGREGADO.md).

## 1. Definição

1. O NetVision coleta **somente a quantidade total de sessões PPPoE online por equipamento**, por **SNMP GET direcionado** a uma OID escalar agregada validada do fabricante/modelo.
2. **Não** usa contagem de interfaces PPPoE como método de total e **não** executa WALK periódico da tabela de sessões/subscriber table para obter o total.
3. Sem OID agregada compatível, o equipamento é marcado como **não suportado** (`pppSupported=false`), sem inventar valor.
4. Persistência do total: somente os campos já existentes em `Device` — `pppOnline` (quantidade), `pppUpdatedAt` (timestamp), `pppSource` (fonte) e `pppSupported` (capability). Nenhum login, IP, MAC, sessão individual ou histórico de assinante é armazenado.
5. Interfaces **dinâmicas individuais de sessão PPPoE** são excluídas de descoberta para monitoramento permanente, tráfego, erros/descartes, agendamento SNMP, gráficos automáticos, alarmes individuais e gravação de métricas históricas.
6. Interfaces físicas, VLANs, subinterfaces de serviço, LAGs e interfaces de transporte PPPoE são preservadas.
7. Consultas individuais de diagnóstico sob demanda permanecem possíveis quando autorizadas (ex.: `GET /api/interfaces/:interfaceId/history|metrics`, operações SSH read-only do catálogo homologado); `search_pppoe_sessions` continua indisponível.
8. Histórico existente **não é apagado**; linhas legadas de interfaces dinâmicas permanecem no banco, apenas fora do monitoramento.

## 2. Evidência de produção (somente leitura)

Consultas `SELECT` executadas em 2026-12-21 nas bases `netvision` da VNT e da IMPLANTAR:

| Instalação / equipamento | Interfaces no banco | Observação |
| --- | ---: | --- |
| VNT `RTR-RIO-BAR-CCR1036-BNG-01` (MikroTik CCR1036) | **11.549** | 11.125 nomes iniciados por `<`; 10.924 descrições com `pppoe`/`ppp`; amostras `name=description="<pppoe-<login>>"` |
| VNT `RTR-CBF-VNV-CCR1036-DED-01` (MikroTik CCR1036) | 2.090 | 1.996 nomes `<...>` |
| VNT `RTR-CBF-ESC-CCR1016-NOC-01` (MikroTik RB1016) | 774 | 738 `<...>` (inclui `<pptp-...>`/`<l2tp-...>`) |
| VNT `RTR-CBF-VNV-NE40-BNG-01` (Huawei NE40) | 159 | 0 `<...>`; apenas `Virtual-Ethernet*`, `Virtual-Template*`, VLANs, LAGs e físicas |
| VNT `RTR-CBF-JDM-NE8000-BNG-MPLS-01` (Huawei NE8000) | 115 | 0 `<...>`; mesmas classes estáticas |
| IMPLANTAR `BHE-VTA-NE40-BRAS-01` (Huawei NE40) | 141 | 0 interfaces dinâmicas PPPoE no IF-MIB |
| IMPLANTAR `CCR 1036 - SERVIDOR` (MikroTik CCR 1036) | 118 | 47 `<...>` (somente `<pptp-*>` nesta amostra) |
| IMPLANTAR `VTA-MX204-BGP-01` (Juniper MX204) | 604 | 0 `pp0.<unit>`; `pp0` base presente e preservado |

Conclusão da inspeção: a explosão de inventário vem das **sessões dinâmicas do RouterOS** (`<pppoe-login>`); os BNGs Huawei inspecionados não expõem sessões individuais no IF-MIB (as `Virtual-Ethernet*`/`Virtual-Template*` são estáticas/serviço e precisam ser preservadas); o Juniper usa `pp0.<unit>` para unidades de assinante (a base `pp0` é preservada).

### 2.1 Distinção obrigatória: IF-MIB ao vivo × linhas legadas no PostgreSQL

A coluna “Interfaces no banco” da tabela acima é o **inventário histórico acumulado no PostgreSQL** (linhas criadas ao longo de meses, inclusive por sessões já encerradas); **não** é a quantidade de interfaces existentes no IF-MIB agora e **não** é a quantidade de sessões ativas. O WALK somente leitura do IF-MIB ao vivo no mesmo audit mostrou:

| Equipamento | IF-MIB ao vivo | Sessões PPPoE dinâmicas ao vivo (`<pppoe-*>`/`pp0.*`) | Observação |
| --- | ---: | ---: | --- |
| VNT `RTR-RIO-BAR-CCR1036-BNG-01` | 142 | **3** | 11.549 linhas no PostgreSQL são legado histórico |
| VNT `RTR-CBF-VNV-CCR1036-DED-01` | 121 | **27** | 2.090 linhas no PostgreSQL são legado histórico |
| VNT `RTR-CBF-ESC-CCR1016-NOC-01` | 39 | 0 `<pppoe-*>` (2 PPTP + 1 L2TP) | 774 linhas no PostgreSQL |
| VNT `RTR-CBF-JDM-CCR1072-CGNAT-01` | 20 | 0 | — |
| VNT `RTR-CBF-VNV-NE40-BNG-01` | 157 | 0 | `Virtual-Ethernet*`/`Virtual-Template*`/VLANs/LAGs preservadas |
| VNT `RTR-CBF-JDM-NE8000-BNG-MPLS-01` | 111 | 0 | idem |
| IMPLANTAR `CCR 1036 - SERVIDOR` | 80 | 0 `<pppoe-*>` | 47 `<pptp-*>` no IF-MIB |
| IMPLANTAR `BHE-VTA-NE40-BRAS-01` | 140 | 0 | — |
| IMPLANTAR `BHE-VTA-F1A-BGP-01` | 196 | 0 | — |
| IMPLANTAR `VTA-MX204-BGP-01` | 604 | 0 `pp0.<unit>` | `pp0` base preservado |

- **13.136** é o total de **linhas legadas PPPoE dinâmicas armazenadas no PostgreSQL da VNT** (13.134 do audit + 2 criadas pelo código antigo antes do restart de 2026-12-21 22:55 UTC); não significa 13.136 sessões online.
- No audit, as sessões PPPoE dinâmicas observadas no IF-MIB ao vivo eram ~30 (3 no RIO + 27 no DED), enquanto o total de clientes online Huawei medido pelo contador escalar era ~9,7 mil — grandezas diferentes: uma é inventário de interfaces/sessões individuais no equipamento, a outra é contagem agregada de assinantes.
- Após o backport, **novas linhas/amostras PPPoE dinâmicas persistidas = 0**; as sessões dinâmicas ainda retornam no WALK completo da IF-MIB (filtro pós-WALK), mas não são gravadas, monitoradas, alarmadas nem exibidas no inventário operacional. As 2 linhas novas `<l2tp-josenoc>` no NOC são L2TP (não PPPoE) e seguem a regra de preservação.

## 3. Causa raiz da arquitetura anterior

- `SnmpV2cDiscoveryAdapter.discoverIfMib` persiste **todo** `ifIndex` retornado pelo IF-MIB; o OID `ifType` existia no mapa IF-MIB mas nunca era usado para classificar e não havia filtro de padrão dinâmico.
- `PrismaHostRepository.replaceInterfaces` fazia upsert de todas as linhas descobertas; `reconcileMissing` apenas marcava ausentes como `UNKNOWN` (nunca excluía classe dinâmica). `listHosts`/`getHost` carregavam todas as interfaces e métricas recentes de todas elas.
- `SnmpService.pollHost` coletava status/counters de todo o IF-MIB e gerava `InterfaceMetricSample` para toda interface presente no `HostRecord`; `updateInterfaceStatuses` e `AlarmEngine` processavam essas interfaces; `discoverUnknownInterfaces` disparava descoberta completa a cada novo `ifIndex` (churn de sessões a cada ~5 min).
- Inventário de gráficos (`PrismaChartInventory`/`PrismaChartResolver`), coleta seletiva (`PrismaSnmpCollectionRepository.baseCte`, `findInterfaces`) e busca de interfaces não aplicavam nenhum predicado de exclusão.
- Resultado na VNT: 11.549 interfaces no BNG (10.843 UP), ciclo efetivo de poll ~4m48s, dezenas de milhões de linhas históricas e consumo de memória já diagnosticado em [`DIAGNOSTICO_MEMORIA_API_VNT_20261221.md`](./DIAGNOSTICO_MEMORIA_API_VNT_20261221.md).

## 4. Implementação no código

### 4.1 Classificador determinístico

`packages/shared/src/pppoe-interface.ts` → `isDynamicPppoeSessionInterface`:

| Regra | Exemplo | Resultado |
| --- | --- | --- |
| RouterOS sessão dinâmica PPPoE: `^<pppoe-[^>]+>$` (case-insensitive; `name` ou `description`) | `<pppoe-luizalmeida>` | **excluída** |
| Junos unidade lógica de assinante PPPoE: `^pp0\.\d+$` | `pp0.12345` | **excluída** |
| Transporte PPPoE / cliente estático / VLAN / LAG / física / subinterfaces | `pppoe-out1`, `VLAN901-PPPoE-...`, `Eth-Trunk1.2193`, `Virtual-Ethernet0/2/100.100`, `Virtual-Template0`, `pp0`, `<pptp-...>` | **preservada** |

A regra é única para todas as operadoras e não depende de hostname, vendor ou configuração local.

### 4.2 Descoberta e persistência

- `SnmpV2cDiscoveryAdapter.discoverIfMib`: filtra as interfaces dinâmicas antes de devolver o resultado; a completude (`ifNumber` × `ifIndex`) continua sendo avaliada antes do filtro.
- `SnmpService.discoverAndPersist`: reaplica o filtro após enriquecimento SSH antes de `replaceInterfaces`.
- `PrismaHostRepository.replaceInterfaces`: filtra entradas dinâmicas (defesa em profundidade), ignora linhas legadas `<pppoe-*` no carregamento de existentes (exceto colisão de `ifIndex` para preservar a aposentadoria de identidade) e nunca cria/atualiza sessão dinâmica.
- `PrismaHostRepository.createHost`: não persiste interfaces dinâmicas.
- `PrismaHostRepository.listHosts`/`getHost`: exclui `<pppoe-*` no SQL e `pp0.*` em memória; não carrega métricas recentes dessas linhas.
- `PrismaHostRepository.replaceInterfaces` continua sem deletar interfaces; reconciliação marca ausências monitoráveis como `UNKNOWN`.

### 4.3 Coleta, status, erros/descartes e alarmes

- `SnmpService.pollHost`: status e transições são restritos aos `ifIndex` monitorados (`trackedIfIndexes`); `buildTrafficSamples` descarta qualquer interface dinâmica; `processDeviceMetrics` recebe apenas interfaces monitoradas.
- `getLatestCounterSnapshots` filtra dinâmicas no SQL; `getRecentInterfaceMetricSamples` exclui `<pppoe-*` e `pp0.*` (Juniper) no Prisma.
- `discoverUnknownInterfaces`: para MikroTik/Juniper (ou vendor vazio), faz sonda leve `ifName`/`ifDescr` por GET direcionado e só dispara descoberta completa se existir `ifIndex` novo **não** dinâmico; rajadas acima de 64 `ifIndex` são ignoradas (churn de sessões) e a descoberta horária continua reconciliando portas físicas. Cache por host (TTL 1 h, 4.096 entradas) evita repetir a sonda a cada ciclo.
- `pollSelectiveTraffic` filtra alvos e entrada de alarmes.
- `SnmpCollectionRepository.baseCte` exclui dinâmicas de inventário, resumos por equipamento e plano seletivo; `findInterfaces` rejeita interface dinâmica como alvo de política. Políticas legadas não são apagadas, apenas deixam de ser agendadas.
- `PrismaChartInventory` (`getInterface`/`listInterfaces`) e `PrismaChartResolver` excluem dinâmicas de gráficos automáticos e seletores.
- `interfaceSearchWhere` exclui dinâmicas da busca global (paginação e total usam o mesmo filtro). Consultas por ID (`/api/interfaces/:id/history`, `/metrics`, `/optical-history`) permanecem como diagnóstico sob demanda.

### 4.4 Coleta do total PPPoE (sem WALK periódico)

- `PppPollingService` agora é **escalar e somente GET direcionado**:
  - Huawei NE40/NE8000: `HUAWEI_PPP_ONLINE_OID = 1.3.6.1.4.1.2011.5.2.1.14.1.2.0`, declarada somente nos perfis `huawei-ne40` (novo) e `huawei-ne8000`; `huawei-generic`, S5732/S5700/S6720/S6730/S6750 não declaram OID (validação real 2026-12-21: mesmos modelos/famílias podem responder valor ou `NoSuchObject` por dispositivo);
  - MikroTik RouterOS: `1.3.6.1.4.1.9.9.150.1.1.1.0` responde como total de sessões **PPP ativas** (PPPoE + PPTP/L2TP/OVPN/SSTP); não há evidência suficiente de que seja exclusivamente PPPoE (a ausência momentânea de PPTP/L2TP não prova), então o perfil `mikrotik` **não declara `pppOnlineOid`** e o equipamento é marcado não suportado para total PPPoE (`markUnsupported`, sem GET); total PPP não é apresentado como PPPoE;
  - Juniper/Datacom: sem OID agregada validada que conte somente PPPoE (`jnxSubscriberActiveCount` soma PPPoE + DHCP + outros) → `markUnsupported` (`pppSupported=false`), sem valor inventado;
  - perfis `huawei-s6730`/`huawei-s6750` (switches, não concentradores) deixaram de declarar `pppOnlineOid`.
- `SnmpProfile.pppSubscriberTable` foi removido; `juniper-ppp-subscriber-collector.ts` e as constantes `JUNIPER_SUBSCRIBER_*` permanecem apenas como primitiva de diagnóstico sob demanda autorizado, sem instanciação pelo polling.
- `NoSuchObject`/`NoSuchInstance` (lista vazia devolvida pelo `net-snmp` ou texto equivalente) → `markUnsupported`, registrando a limitação e evitando valor antigo como atual; nunca vira zero artificial.
- Falha/timeout continua preservando o último valor válido (`saveFailure` não grava); valor inválido também não sobrescreve; zero é leitura válida.
- Frescor: janela única de 180 s (`PPP_FRESHNESS_WINDOW_MS`); a janela legada de 660 s do Juniper não é mais usada para apresentar leitura antiga como atual. `get_pppoe_online` no MCP reflete a mesma janela e informa Juniper como não suportado.
- Gráficos: valor atual `device.ppp.online` e o contrato `device.ppp.online_history` (avg/min/max) foram preservados. O histórico agregado continua **desabilitado** (`PPPOE_HISTORY_DISABLED` / migration pendente) porque a criação de tabela/migration não foi autorizada nesta etapa.

## 5. Testes adicionados/executados

| Suíte | Arquivo | Cobertura |
| --- | --- | --- |
| shared | `packages/shared/src/pppoe-interface.test.ts` | RouterOS `<pppoe-*>` positivo; `pppoe-out`, VLAN, LAG, `Virtual-Ethernet`, `Virtual-Template`, `pp0` base e `<pptp>/<l2tp>` negativos; `pp0.<unit>` positivo |
| API | `apps/api/src/infrastructure/snmp/snmpv2c-discovery-adapter.test.ts` | descoberta remove dinâmicas e preserva transporte/VLAN/LAG/físicas; completude mantida |
| API | `apps/api/src/infrastructure/persistence/prisma-host-repository.test.ts` | `replaceInterfaces` não persiste dinâmicas; SQL de snapshot de contadores exclui dinâmicas |
| API | `apps/api/src/infrastructure/snmp/snmp-service.test.ts` | status/alarmes/amostras não incluem dinâmicas; sonda RouterOS não dispara descoberta para `<pppoe-*>` e dispara para interface nova real |
| API | `apps/api/src/infrastructure/snmp/prisma-snmp-collection-repository.test.ts` | CTE seletiva exclui `<pppoe-*`/`pp0` em inventário/resumos/plano; `findInterfaces` rejeita dinâmicas |
| API | `apps/api/src/infrastructure/charts/prisma-chart-inventory.test.ts` | `getInterface`/`listInterfaces` excluem dinâmicas |
| API | `apps/api/src/infrastructure/ppp/ppp-polling-service.test.ts` | Huawei GET direcionado; zero válido; `NoSuchObject` vazio/textual → não suportado; valor inválido/timeout preservam último valor; MikroTik → não suportado sem GET; Juniper marca não suportado sem GET/WALK |
| API | `apps/api/src/infrastructure/snmp/profiles/catalog.test.ts` | OIDs Huawei NE40/NE8000; MikroTik/VRP genérico/S5732/S5700/S6720/S6730/S6750/MA5800/Juniper/Datacom sem OID; Juniper sem `pppSubscriberTable` |
| shared | `packages/shared/src/pppoe-interface.test.ts` | Classificador PPPoE (RouterOS `<pppoe-*>`/Junos `pp0.<unit>`); `<pptp>/<l2tp>` preservados |

Resultados (2026-12-21, ambiente local, sem banco de produção):

- `npm test -w @gmj/api -- --run`: **364 arquivos passaram / 21 skipped; 5.748 testes passaram / 132 skipped** (após correções da homologação).
- `npm test -w @gmj/shared -- --run`: **32 arquivos; 367 testes passaram**.
- MCP (`node --import tsx --test ...`): **80 testes passaram**.
- `npm run typecheck -w @gmj/api`, `npm run typecheck -w @gmj/web`, `npm run build -w @gmj/api`, `npm run build -w mcp-netvision`: **OK**.

## 6. Pendências e limites (nada aplicado em produção)

1. **Publicação**: exige autorização específica, backup e rollback; este documento não autoriza deploy.
2. **Migration/histórico agregado**: `PppoeOnlineSample` não existe no schema consolidado; a série temporal (`device.ppp.online_history` com min/max/média) continua indisponível até migration aditiva aprovada. Nenhuma migration foi criada/executada nesta etapa; proposta em [`PROPOSTA_HISTORICO_PPPOE_AGREGADO.md`](./PROPOSTA_HISTORICO_PPPOE_AGREGADO.md).
3. **Linhas legadas**: as 13.134 linhas dinâmicas da VNT (11.138 no RIO + 1.996 no DED; 13.136 após 2 linhas criadas pelo código antigo antes do restart de 2026-12-21 22:55 UTC) não são apagadas nem alteradas por esta entrega; ficam ocultas do monitoramento e do inventário operacional, preservando ~10,8 M amostras históricas estimadas. Há ainda 271 interfaces ambíguas `if<ifIndex>` no RIO (266 UNKNOWN/5 UP) mantidas por segurança; limpeza/compactação exige aprovação e backup.
4. **Equipamentos sem OID agregada / semântica mista**: Juniper (MX), Datacom, switches, BGP Huawei sem OID e todos os MikroTik RouterOS (escalar PPP total, sem prova PPPoE-only) permanecem explicitamente não suportados para total PPPoE; se surgir OID oficial validada em campo que conte somente PPPoE, ela pode ser declarada no perfil correspondente. O backport VNT está em `deploy/vnt-backport-pppoe/` e foi **publicado e homologado na VNT em 2026-12-21 22:55:47 UTC** (release `vnt-pppoe-20261221T225530Z`; 13.136 dinâmicas excluídas do monitoramento, 0 amostras dinâmicas em 60 min; ver [`PUBLICACAO_PPPOE_VNT_20261221.md`](./PUBLICACAO_PPPOE_VNT_20261221.md); memória não declarada resolvida).
5. **MCP `get_pppoe_online`**: mantém o contrato existente; a descrição e a janela de frescor foram atualizadas para refletir Juniper não suportado/180 s. Após publicação, reconciliar `tools/list` conforme procedimento padrão.
6. **Diagnóstico individual**: `search_pppoe_sessions` continua indisponível; a coleta real de sessões individuais não foi implementada (nenhum OID inventado).
