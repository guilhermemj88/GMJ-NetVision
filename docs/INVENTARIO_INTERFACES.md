# Inventário de interfaces — reconciliação, UNKNOWN e ifIndex

Este guia consolida inventário, interfaces fantasmas, reconciliação segura, proteção de `ifIndex`, estado `UNKNOWN` e a correção BIGINT da OLT Huawei MA5800-X15. Detalhes complementares: [`HOST_INVENTORY.md`](./HOST_INVENTORY.md), [`UNKNOWN_INTERFACE_PANELS.md`](./UNKNOWN_INTERFACE_PANELS.md), [`INVENTARIO_AC_OBSOLETOS_SNMP.md`](./INVENTARIO_AC_OBSOLETOS_SNMP.md), [`IFINDEX_BIGINT.md`](./IFINDEX_BIGINT.md).

## 1. Modelo e identidade

- `Device` é o inventário global; `HostRecord`/fontes (`useZabbix`, `sshEnabled`, `snmpEnabled`, `DeviceSourceHealth`) registram disponibilidade independente de cada fonte. `MapNode` apenas posiciona o equipamento em um mapa, sem duplicá-lo.
- A identidade da interface é `(deviceId, ifIndex)`; `Interface.id` (cuid) é a referência estável usada por links, alarmes, histórico (`InterfaceMetricSample`, `InterfaceMetricHourly`, `InterfaceOpticalSample`) e configurações.
- IF-MIB é a autoridade para `ifIndex`, nome, descrição, estado, velocidade e contadores. `ifName` é o nome técnico (fallback `ifDescr`, depois `if{index}`); `ifDescr` vai para `description`; `ifAlias` para `alias`. O enriquecimento SSH só complementa alias/descrição e nunca cria interface sem `ifIndex` confiável.
- `detectedHostname` observado via SNMP fica em `DeviceMetricSample` e nunca altera automaticamente `Device.hostname`.

## 2. Interfaces fantasmas e reconciliação

### 2.1 Problema

`replaceInterfaces` apenas fazia upsert das interfaces descobertas e nunca tratava interfaces ausentes do equipamento. Interfaces antigas permaneciam `UP` sem amostras, podendo:
- poluir inventário, painéis e agregações (ex.: `COMPUTIZE` com `Eth-Trunk1.2193` fantasma + MX real);
- bloquear a conversão de interfaces virtuais (membro sem série);
- induzir a leitura de “interface UP sem tráfego” quando a interface não existe mais no equipamento.

### 2.2 Regra adotada (commit `b84e58bc`)

1. **Descoberta completa versus parcial**: `discoverInterfacesDetailed` só retorna `complete=true` quando `ifNumber` > 0 é igual à quantidade de `ifIndex` únicos válidos e todos os walks IF-MIB de metadata (`ifName`, `ifDescr`, `ifAdminStatus`, `ifOperStatus`, `ifHighSpeed`, `ifSpeed`, `ifAlias`, `ifPhysAddress`) terminam sem erro. Falha SNMP, walk incompleto, `ifNumber` divergente ou OLT com `ifNumber=72` × 76 entradas ⇒ `complete=false`.
2. **Reconciliar somente com descoberta completa**: `replaceInterfaces(deviceId, discovered, { reconcileMissing: true })` marca como `UNKNOWN` (`operStatus='UNKNOWN'`, `adminStatus='UNKNOWN'`) as interfaces positivas existentes ausentes da descoberta, **sem deletar**. Com `reconcileMissing: false`, nenhuma ausência é marcada (proteção contra falha SNMP/descoberta parcial).
3. **Recuperação**: quando a interface reaparece, o estado é restaurado a partir da descoberta (`UNKNOWN → estado real`), preservando ID, histórico e referências.
4. **Reutilização de `ifIndex`**: se o mesmo `ifIndex` positivo reaparece com nome válido diferente (não fallback `if<ifIndex>` nem texto inválido), a linha antiga é aposentada com um `ifIndex` sintético negativo único (`-(abs(ifIndex)+1)`, decrementando até ficar livre), mantendo ID/nome/histórico; uma nova linha é criada para a nova identidade. Isso impede herdar histórico de outra interface.
5. **Preservação**: nenhum `DELETE`; links e referências existentes continuam apontando para o ID antigo. Interfaces reconciliadas permanecem disponíveis em estado `UNKNOWN`.

### 2.3 Evidência das 43 interfaces reconciliadas (2026-12-17)

- Diagnóstico: **47 interfaces UP sem amostras em 24 h**; 43 confirmadas ausentes por descoberta completa e marcadas `UNKNOWN`; 8 tinham histórico (preservado), 35 nunca amostraram. Distribuição: `S6750-MPLS-01` 22, `F1A-BGP-01` 13, `6730-MPLS-01` 4, `6730-MPLS-03` 1, `NE8-IXBR` 2, `SPO-EQUINIX-6750-MPLS-01` 1.
- As 4 interfaces restantes eram da OLT X15 e não eram fantasmas: o SNMP estava `FAILED` por overflow INT4 de `ifIndex`, resolvido pela correção BIGINT.
- Nenhuma exclusão; nenhum vínculo de link removido; 9 interfaces reconciliadas continuam referenciadas por painéis existentes (`CLIENTES cl-166`, `cl-42`, `cl-221`; `UPLINKS BGP up-73-1`, `up-20-1`, `up-46-1`, `up-53-1`, `up-65-1`, `up-66-1`) e por virtual arquivada, com referências preservadas.
- Testes: `prisma-host-repository.test.ts` (14, incluindo ausente→UNKNOWN, sem reconciliação em descoberta parcial, recuperação, reutilização de ifIndex sem herdar histórico e fallback `if1`); `snmpv2c-discovery-adapter.test.ts` (15); `snmp-service.test.ts` (52) — 81 direcionados passaram. Backup pré-publicação: `/var/backups/netvision/20261217T125527Z-pre-inventory-reconciliation-tables.dump`. Rollback: remover drop-in da reconciliação e voltar à release anterior (`virtual-interfaces-a89003ee`), sem DDL.

## 3. Interfaces UNKNOWN e painéis

- Fotografia de 2026-12-17 (API `b84e58bc`/Web `4cc0de90`): **74 interfaces UNKNOWN** na IMPLANTAR; **9 painéis referenciam 8 interfaces UNKNOWN distintas** (`cl-166`, `cl-42`, `cl-221`, `up-20-1`, `up-46-1`, `up-53-1`, `up-65-1`, `up-66-1`, `up-73-1`).
- Não há substituta equivalente comprovada no mesmo equipamento; cerca de 22 linhas de `BgpPeer` ainda referenciam essas interfaces. Referências e históricos foram preservados.
- **Não substituir automaticamente** por nome, alias ou `ifIndex` aproximado; qualquer troca exige confirmação do operador com evidência da mesma interface/serviço. Ver [`UNKNOWN_INTERFACE_PANELS.md`](./UNKNOWN_INTERFACE_PANELS.md).
- `INVENTARIO_AC_OBSOLETOS_SNMP.md` registra achado separado: persistência de `MplsAc` só faz upsert e pode manter ACs possivelmente obsoletos (159 linhas antigas em 157 VSIs na fotografia de 2026-11-09). Não é corrigido nesta fase; eventual reconciliação exige `staleSince`/leitura filtrada e coleta completa, sem remoção física.

## 4. OLT Huawei MA5800-X15 — ifIndex signed/unsigned e BIGINT

### 4.1 Problema

- `IIE-VSR-X15-OLT-01` (Huawei MA5800-X15): `ifNumber=72`; walk IF-MIB com **76 entradas** únicas (4 lógicos/gerência + 8 ethernet + 64 GPON).
- As 64 GPON têm ifIndex acima de `2^31-1` (ex.: sufixo OID `4194312192` = `0xFA000000`), mas o varbind SNMP traz `INTEGER: -100655104`. O valor assinado + `2^32` coincide exatamente com o sufixo OID em todas as 76 entradas, sem colisões.
- O adaptador descartava valores negativos e o schema `INT4` causava erro Prisma/PostgreSQL (`Unable to fit integer value '4194312192' into an INT4`), mantendo a coleta falha e apenas 12 interfaces de baixo ifIndex no banco.

### 4.2 Correção

- `normalizeSnmpIfIndex(value, oid)`: aceita inteiro positivo até `2^32-1`; para valor negativo de 32 bits aplica complemento de dois (soma `2^32`) somente quando o resultado é positivo, cabe em 32 bits e coincide exatamente com o sufixo do OID; rejeita divergência, zero, fora de faixa ou não inteiro. Nunca usa truncamento/módulo.
- `ifIndex` passa a `BigInt` em `Interface`, `MplsAc` e `MitigationTrafficObservation` (migration `20261217180000_ifindex_bigint`; `ALTER COLUMN ... TYPE BIGINT USING ...::bigint`), sem truncar nem perder valores; negativos sintéticos existentes são preservados.
- Conversões `toDbIfIndex`/`fromDbIfIndex` nas bordas Prisma/PostgreSQL; API/Web/MCP recebem `ifIndex` como número JSON (testado com `4194312192`; sem vazamento de BigInt em `JSON.stringify`).
- A descoberta da OLT mantém `complete=false` (`ifNumber=72` × 76), portanto **não reconcilia ausências**, mas faz upsert das 76 interfaces.

### 4.3 Counter64 sentinela

- Após a descoberta das 76 interfaces, o primeiro poll retornou HTTP 502 porque as 64 GPON retornam `ifHCInOctets`/`ifHCOutOctets = 18446744073709551615` (`2^64-1`) quando indisponíveis; PostgreSQL BIGINT é assinado (máx. `9223372036854775807`).
- Hotfix `178bc5f2`: `MAX_PERSISTABLE_COUNTER = 9223372036854775807n`; valores acima disso (ou negativos) são descartados em `toBigIntIndexMap` sem truncar e sem gerar amostra de tráfego; status/descoberta continuam sendo persistidos. 16 GPON `DISABLED` não geram amostra falsa; 48 com contador válido geram amostra.

### 4.4 Validação e rollback

- Publicação controlada na IMPLANTAR em 2026-12-17: backup `20261217T192945Z-pre-ifindex-bigint.dump` (1,5 GB, `pg_restore --list` OK); migration executada em ~2 min; janela total ~10 min.
- Incidente controlado no primeiro publish: o pós-check encontrou MCP/MCP-VSI inativos porque `netvision-mcp` tem `Requires=netvision-api` e o socket VSI tem `PartOf=netvision-api`; o rollback app-only automático foi exercitado com sucesso (cliente Prisma antigo lendo BIGINT) e os MCPs passaram a ser reiniciados explicitamente após cada restart/rollback.
- Release ativa inicial `virtual-ifindex-bigint-e34a0103`; release final com hotfix `virtual-ifindex-bigint-r2-178bc5f2` (bundle SHA-256 `4b32b14dffecf6a154ad6cc7e0f7ad5643fe30621b91ead8c2d95706f4dfa3b8`). Schema BIGINT permanece aplicado nas releases posteriores (incluindo o piloto SNMP `5cae1eff`).
- Resultado OLT: **76 interfaces**, 64 GPON, 64 com ifIndex alto, 16 DISABLED sem amostra falsa, 48 com contadores válidos, 12 baixas; SNMP `CONNECTED`; sem reconciliação de ausências.
- **Rollback de aplicação** (recomendado): `bash /opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/patch-api.sh rollback` — troca de release/drop-in mantendo BIGINT e reinicia dependências.
- **Down SQL** (`apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql`): recusa converter se existir qualquer ifIndex fora de `[-2147483648, 2147483647]`; **nunca executar após valores > INT4**. Restauração de schema somente a partir de dump com backup e autorização específica.

## 5. Compatibilidade e limites

- Prisma/PostgreSQL/API/Web/MCP: `ifIndex` BIGINT com serialização numérica; filtros/escritas convertem para `BigInt`; `findUnique` composto `(deviceId, ifIndex)` preservado.
- `MplsAc` e `MitigationTrafficObservation` também usam BIGINT; `MitigationTrafficObservation` é a maior tabela (milhões de linhas), exigindo janela e backup em qualquer alteração futura.
- Não há VLAN como atributo estruturado nem IP por interface; a busca global retorna `vlan: null` e o IP de gerenciamento do equipamento (ver [`HOST_INVENTORY.md`](./HOST_INVENTORY.md)).

## 6. Exclusão de interfaces PPPoE dinâmicas (2026-12-21, em código — não publicado)

- Interfaces dinâmicas individuais de sessão PPPoE **não fazem parte do inventário monitorado**: `<pppoe-login>` (RouterOS; par dinâmico entre `<>`) e `pp0.<unit>` (unidade lógica de assinante Junos). A regra central é `isDynamicPppoeSessionInterface` em `packages/shared/src/pppoe-interface.ts`.
- A exclusão é aplicada em descoberta IF-MIB, persistência (`replaceInterfaces`/`createHost`), leitura de inventário (`listHosts`/`getHost`/busca global), status/alarmes/amostras do poll, snapshot de contadores, coleta seletiva (inventário/plano/políticas), gráficos automáticos e resolução de alvos.
- São preservadas: interfaces físicas, VLANs, subinterfaces de serviço, LAGs e transporte PPPoE (`pppoe-out*`, `Virtual-Ethernet*`, `Virtual-Template*`, `pp0` base, `<pptp-*>`/`<l2tp-*>`).
- Linhas legadas de sessões dinâmicas não são apagadas nem alteradas (preservação de histórico); ficam apenas fora do monitoramento. O histórico agregado `device.ppp.online_history` segue desabilitado por ausência de migration autorizada. Ver [`PPPOE_MONITORAMENTO.md`](./PPPOE_MONITORAMENTO.md).
