# Identificacao Inteligente de Circuitos (`resolve_circuit` v2) â€” 2026-12-22

**Status:** **CODIGO LOCAL, TESTADO, NAO PUBLICADO.** `POST /api/circuits/resolve` + tool MCP `resolve_circuit` (66a ferramenta local; o MCP publicado continua com 65 e o gateway da IMPLANTAR nao foi alterado). Sem SSH, sem migration, sem alteracao de equipamento, banco, gateway, Hermes ou `main`.

**Escopo desta entrega:** evolucao do resolvedor para multi-fabricante orientado a evidencia (v2), endurecimento do SSH READ-ONLY (orcamento por comando, `SSH_READ_BUSY` fora da saude da fonte, status `NOT_EXECUTED`), diagnostico de capacidade fisica/LAG/logica x banda contratada, registro do baseline real do Hermes e plano de homologacao pos-publicacao. Substitui o contrato v1 de [`PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md`](./PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md) (preservado como historico).

**Escopo desta entrega:** evolucao do resolvedor para multi-fabricante orientado a evidencia (v2), endurecimento do SSH READ-ONLY (orcamento por comando, `SSH_READ_BUSY` fora da saude da fonte, status `NOT_EXECUTED`), diagnostico de capacidade fisica/LAG/logica x banda contratada, registro do baseline real do Hermes e plano de homologacao pos-publicacao. Substitui o contrato v1 de [`PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md`](./PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md) (preservado como historico).

---

## 1. Arquitetura

```
Hermes / AION / operador
        â”‚  MCP resolve_circuit (schema estrito)
        â–¼
MCP netvision  â”€â”€POST /api/circuits/resolveâ”€â”€â–º  API (rbac ADMIN/OPERATOR, no-store)
                                                   â”‚
                                    CircuitResolverService.resolve()
                                                   â”‚
        â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
        â–¼                      â–¼                   â–¼                   â–¼                      â–¼
 1. BgpRepository      2. HostRepository     3. CircuitSnmpCache   4. SNMP on-demand     5. Alarms / Mpls / History
    listDashboardPeers    getHost,              (TTL, in-flight        IP-MIB ipAddressTable   listActive/listHistory,
    (PostgreSQL)          searchInterfaces,     dedupe, falha nao     (RFC 4293), ipAddrTable  listVsis, getPeerHistory,
                          getDecryptedSnmp      cacheada)             (RFC 1213), IPV6-MIB     listFlapSummary
                          Credentials                                 jnxBgpM2PeerState
                                                   â”‚
                                                   â–¼
                                      runWithSnmpCategory('AUXILIARY') â†’ governador global SNMP
                                      (rate/burst/concorrencia/orcamento do processo)

Saida: CircuitResolution { status, circuits[], candidates[], missing[], notes[], answer{...} }
       answer.recommendedTest â†’ ssh_read_host (chamada EXPLICITA do agente; o resolvedor NUNCA abre SSH)
```

Arquivos:

| Arquivo | Papel |
| --- | --- |
| `packages/shared/src/circuit-resolver.ts` | Contrato v2 (tipos, `CIRCUIT_FRESHNESS_POLICY`, `CircuitCapacityEvidence`, status, `answer`, `limitations`). |
| `apps/api/src/application/circuit-resolver-service.ts` | Resolvedor: matching, evidencia, SNMP sob demanda com cache/orcamento, montagem dos circuitos e da resposta. |
| `apps/api/src/circuit-resolver-routes.ts` | `POST /api/circuits/resolve` (schema estrito, RBAC, `Cache-Control: no-store`). |
| `apps/api/src/routes.ts` | Wires `CircuitResolverService` com `bgpRepository`, `hosts`, `alarmRepository`, `mplsRepository`, `SnmpClientImpl(3000, 0)` e cache compartilhado. |
| `tools/mcp-netvision/src/server.ts` | Tool `resolve_circuit` (schema estrito; `query?`, `peerAddress?`, `deviceId?`, `family?`, `cacheSeconds?`). |
| `tools/mcp-netvision/scripts/patch-resolve-circuit.cjs` + `deploy/vnt-backport-ssh-readonly/patch-resolve-circuit.cjs` | Patch idempotente do bundle de producao (mesmo contrato, sem SSH). |
| `apps/api/src/application/circuit-resolver-service.test.ts` | 43 testes (matriz da Fase 7 + QinQ + portao ocupado). |
| `apps/api/src/circuit-resolver-routes.test.ts` | 8 testes (401/403/400/200, schema estrito, encaminhamento). |

---

## 2. Contratos

### 2.1 HTTP â€” `POST /api/circuits/resolve`

```ts
// Corpo (strict; campo extra -> 400 CIRCUIT_RESOLVE_REQUEST_INVALID)
{
  query?: string;         // 1..160; nome/alias/descricao do cliente ou IP literal
  peerAddress?: string;   // 2..45; IP exato do peer BGP
  deviceId?: string;      // 1..80; restringe a um equipamento (desambigua)
  family?: 'IPV4' | 'IPV6'; // filtra candidatos; NUNCA e sinonimo de VRF
  cacheSeconds?: number;  // 0..3600; TTL do cache SNMP (0 desliga); default 300
}
// Pelo menos query ou peerAddress.
```

- `401` sem sessao; `403 FORBIDDEN` para `VIEWER`; `400 CIRCUIT_RESOLVE_REQUEST_INVALID` para corpo invalido; `200` com `Cache-Control: no-store`.
- Resposta nunca contem credencial, `community`, senha ou token (testado).
- Isolamento: o resolvedor le **somente** o banco/SNMP desta instalacao; `operator: { name, isolated: true, scope: 'INSTALLATION_ONLY' }`.

### 2.2 MCP â€” `resolve_circuit`

Mesmo contrato (`query?`, `peerAddress?`, `deviceId?`, `family?`, `cacheSeconds?`; `.strict()`, exige `query` ou `peerAddress`). Timeout upstream 35 s. Encaminha SOMENTE os campos tipados. Descricao orienta o agente a chamar `ssh_read_host` explicitamente para teste ao vivo.

### 2.3 `CircuitResolution` (resumo)

```ts
{
  status: 'RESOLVED' | 'MULTIPLE_CIRCUITS' | 'AMBIGUOUS' | 'INCOMPLETE' | 'NOT_FOUND' | 'STALE';
  query; intent; operator; resolvedAt; cache: { snmp: 'HIT'|'MISS'|'SKIPPED' };
  circuits: ResolvedCircuit[]; candidates: CircuitCandidateSummary[];
  missing: string[]; notes: string[];
  answer: {
    summary; transportIps[]; delivery[]; activeCircuit; bgpTestOrigin;
    capacity[]; limitations[]; recommendedTest;
  };
}
```

`ResolvedCircuit` (cada campo com fonte e horario):

| Bloco | Conteudo | Fonte/proveniencia |
| --- | --- | --- |
| `client` | `name`, `alias`, `description` | `DB` (`peerDescription` / descricao da interface) |
| `device` | `id`, `hostname`, `displayName`, `vendor`, `model`, `managementIp` | `DB` |
| `interface` | `name`, `alias`, `description`, `roles{physicalName, logicalName, parentName, isLogical, isSubinterface, logicalUnit, ifIndex, logicalIndex}`, `adminStatus`, `operStatus`, `speedBps` | `DB`; `operStatus/adminStatus` como `CircuitEvidence {value, source, at}` |
| `vlan` | `outer{id,status,source,at}`, `inner{...}`, `qinq`, `inference{candidateOuterVlanId,basis:'LOGICAL_UNIT_ONLY',confidence:'LOW'}` | `UNKNOWN` ate existir fonte confirmada; unidade logica e apenas inferencia |
| `encapsulation` | `tagging` (`NONE/DOT1Q/QINQ/UNKNOWN`), `mode`, `basis` | `UNKNOWN` (nao persistido) |
| `transport` | `kind` (`L3/L2/MPLS_L2VPN/UNKNOWN`), `basis[]` | derivado de BGP/L2VC/subinterface com base textual |
| `l2` | `present`, `vsiName`, `vcType`, `status`, `vlanId`, `remoteIp`, `lastSeenAt` | `DB` (`MplsVsi`) |
| `addressing` | `family`, `ipv4{local,remote}`, `ipv6{local,remote}` com `address,prefixLength,mask,network,role,source,at` | `remote`=`DB`; `local`=`SNMP_LIVE/SNMP_CACHED`; `role`=`LOCAL_INTERFACE` (IP-MIB/IPV6-MIB pelo ifIndex) ou `LOCAL_SESSION` (indice `jnxBgpM2Peer`) |
| `routingInstance` | `id`, `name`, `kind` (`DEFAULT_MASTER/NAMED/UNKNOWN_ID/UNKNOWN`), `source`, `note` | indice BGP4-V2-MIB; `0 -> master` inferido pela homologacao MX204 |
| `bgp` | `peerAddress`, `family`, `state`, `stateCode`, `established`, `establishedSince`, `lastPollingAt`, `lastDiscoveryAt`, `localAs`, `remoteAs`, `receivedPrefixes`, `adminState`, `peerDescription` | `DB` |
| `capacity` | `physical`, `lag`, `logical`, `contracted`, `reference{bps,kind,note}` | `DB` (IF-MIB highSpeed); `contracted` sempre `UNKNOWN` |
| `traffic` | `state` (`OBSERVED/ZERO/UNKNOWN`), `rxBps`, `txBps`, `utilizationPercent`, `utilizationBasis`, `utilizationOfContractedPercent` (sempre `null`) | `DB` (`InterfaceMetricSample`) |
| `history` | `windowHours` (24), `peerSamples`, `transitions`, `drops`, `recoveries`, `lastEventAt` | `DB` (`getPeerHistory`, `listFlapSummary`) |
| `alarms` | `active`, `window`, `items[]` | `DB` (`listActive`, `listHistory`) |
| `runtime` | `state` (`ACTIVE/IDLE_OR_STANDBY/DOWN/UNKNOWN`), `basis[]`, `note` | derivado com base explicita |
| `freshness` | `state` (`FRESH/STALE/UNKNOWN`), `oldestEvidenceAt`, `fields[]`, `policy` | `CIRCUIT_FRESHNESS_POLICY` |
| `verification` | `snmp{attempted,fromCache,ok,error,peerStateCode,localAddress,routingInstanceId,checkedAt,ipv4/ipv6...}`, `ssh{used:false,reason}` | `NONE`/`SNMP_LIVE`/`SNMP_CACHED` |
| `evidence[]` | `{field, source, at, detail}` por evidencia usada | â€” |

### 2.4 Politica de frescor (`CIRCUIT_FRESHNESS_POLICY`)

| Campo | Limite | Efeito |
| --- | --- | --- |
| `bgp.lastPollingAt` | 900 s | vencido -> `STALE` |
| `traffic.at` | 600 s | vencido -> `STALE` e nota de valor desatualizado |
| `interface.status.at` | 3600 s | vencido -> `STALE` |
| `snmp.checkedAt` | 300 s x 6 | consulta ao vivo antiga -> `STALE` |
| `snmpCacheSeconds` | 300 s (default) | TTL do cache SNMP; `cacheSeconds: 0` desliga |
| `historyWindowHours` | 24 h | janela de historico BGP e alarmes |

`status = STALE` quando qualquer campo conhecido esta vencido; `FRESH` quando todos os conhecidos estao dentro do limite; `UNKNOWN` quando nao ha campo com horario. Resposta `STALE` nunca descreve o estado como atual.

### 2.5 Status de resolucao

| Status | Quando | `circuits[]` |
| --- | --- | --- |
| `RESOLVED` | Um circuito com todas as evidencias obrigatorias (`missing` vazio). | 1 |
| `MULTIPLE_CIRCUITS` | >1 candidato com **o mesmo** rotulo de cliente, todos com match textual e interface (redundancia/contingencia legitima). Cada um resolvido individualmente; sem teste automatico. | N |
| `AMBIGUOUS` | >1 candidato com rotulos/evidencias divergentes, ou IP exato em mais de um equipamento, ou >1 interface sem BGP. Nunca escolhe; sem SNMP. | 0 + `candidates[]` |
| `INCOMPLETE` | Circuito identificado com evidencia ausente (`missing` lista o que falta: SNMP, endereco local, prefixo, trafego, VRF...). | N |
| `NOT_FOUND` | Sem correspondencia no inventario persistido (nao usa proximidade nem SSH). | 0 |
| `STALE` | Evidencia desatualizada (BGP/trafego/interface). | 1..N |

---

## 3. Fontes de informacao (prioridade)

1. **PostgreSQL / inventario persistido:** `BgpRepository.listDashboardPeers`, `HostRepository.getHost`, `searchInterfaces`, `AlarmRepository`, `MplsRepository.listVsis`, `getPeerHistory` e `listFlapSummary` (opcionais).
2. **Cache compartilhado em processo** (`CircuitSnmpCache`, TTL): hit nao consome orcamento; falha NAO e cacheada; consultas simultaneas da mesma chave compartilham **um** WALK (`inFlightDedup`).
3. **SNMP direcionado sob demanda** (somente leitura), via `runWithSnmpCategory('AUXILIARY')` â€” respeita o governador global (rate, burst, concorrencia, orcamento). Teto de `MAX_SNMP_WALKS_PER_RESOLVE = 20` walks por resolucao (compartilhado entre todos os circuitos da resposta).
4. **SSH READ-ONLY:** **nunca** executado pelo resolvedor. A resposta traz `answer.recommendedTest` (`ssh_read_host`, `PING`, `params{target, source?, routingInstance?, count:3}`, `requiresExplicitExecution: true`) para chamada explicita.

### 3.1 OIDs usados (todos somente leitura, SNMPv2c)

| Constante | OID | Tabela / colunas | Observacao |
| --- | --- | --- | --- |
| `IP_MIB_ADDRESS_ENTRY` | `1.3.6.1.2.1.4.34.1` | IP-MIB `ipAddressTable` (RFC 4293): `.1 addrType`, `.2 addr`, `.3 ifIndex`, `.4 type`; indice = `addrType` + octetos | Unico mapa padrao `ifIndex <-> endereco`, cobre IPv4 e IPv6 |
| `IP_MIB_IP_ADDRESS_ENTRY` | `1.3.6.1.2.1.4.20.1` | `ipAddrTable` (RFC 1213, deprecated): `.1 addr`, `.2 ifIndex`, `.3 netmask`; indice = 4 octetos do IP | Fornece a **mascara IPv4** (nao existe na `ipAddressTable`) |
| `IPV6_MIB_ADDR_ENTRY` | `1.3.6.1.2.1.55.1.8.1` | IPV6-MIB `ipv6AddrTable`: `.1 ipv6AddrAddress`, `.2 ipv6AddrPfxLength`; indice = 16 octetos | **Nao tem ifIndex**; o vinculo vem da `ipAddressTable`; prefixo casado pelo endereco |
| `JUNIPER_PEER_STATE_OID` | `1.3.6.1.4.1.2636.5.1.1.2.1.1.1.2` | `jnxBgpM2PeerState`; indice `routingInstance.localType.localAddr.remoteType.remoteAddr` | Confirma `stateCode`, endereco local e indice de routing-instance do peer (so Juniper) |

Os parsers leem a coluna **primeiro** (`<entry>.<coluna>.<indice>`) â€” o v1 lia o ultimo componente como coluna, o que quebrava `ipAddrTable`/`ipv6AddrTable` reais. `ipv6` e formatado em RFC 5952 (`formatIpv6`). Divergencia entre `ipAddrTable` e `ipAddressTable` para o mesmo ifIndex e reportada como erro (`divergem`), nunca escondida.

---

## 4. Fabricantes suportados

| Fabricante / modelo | Identificacao | Interface/transporte | BGP4-V2-MIB | Observacao |
| --- | --- | --- | --- | --- |
| Juniper MX (Junos 23.4R2) | BGP + interface + SNMP | `ae0.3045` -> pai `ae0`, unidade `3045`, ifIndex persistido | Sim (`jnxBgpM2PeerState`) | Routing-instance `0` -> `master` (inferido); indice != 0 -> `UNKNOWN_ID` + nome exige CLI (nao executado). `MAC_TABLE`/`VLAN` 422 no MX (SSH). |
| Huawei NE40/NE8000 (VRP V800) | BGP + interface + SNMP | `Eth-Trunk1.3045` -> pai `Eth-Trunk1`, unidade `3045` | Nao homologada | Nao consulta `jnxBgpM2PeerState`; endereco local por IP-MIB; `OPTICAL_TRANSCEIVERS` 422 na plataforma. |
| Huawei S6730/S6750 (V200/V600) | Interface + VSI/VPLS (L2) + SNMP | Subinterface/porta; L2VC/VSI via `MplsVsi` | Nao se aplica | Sem BGP: classificado por interface + VSI; `runtime ACTIVE` por VSI UP. |
| MikroTik RouterOS | Interface + metricas | `ether1` etc. | Nao se aplica | Sem BGP: estado pela interface/trafego; trafego zero nao e indisponibilidade. |

Nada e especifico de um cliente ou de um modelo: ITOP/MX204 e apenas o **caso de referencia** (fixture de regressao).

---

## 5. Estrategia de resolucao e regras de corretude

1. **Tokens:** normaliza acentos; remove palavras de comando/stopwords (`pinga`, `circuito`, `da`, `do`, `quais`, ...); exige **tokens inteiros**. Se nada restar, `NOT_FOUND` com nota (nao busca).
2. **IP exato:** `peerAddress` ou `query` IP literal -> igualdade exata (endereco de peer **nunca** casa por prefixo/proximidade de IP).
3. **Pontuacao:** `peerAddress` (5), `peerDescription` (4), `interface.description` (4), `interface.alias` (4), `displayName` (3), `interface.name` (2); bonus por corroboracao e por `ESTABLISHED`. Todos os tokens precisam casar no **mesmo** peer.
4. **Sem peer BGP:** busca em `searchInterfaces` exigindo todos os tokens no mesmo registro (nunca proximidade); 0 -> `NOT_FOUND`; >1 -> `AMBIGUOUS`; 1 -> circuito por interface (+ VSI/VPLS se houver).
5. **>1 peer BGP:** se todos tem o mesmo rotulo de cliente, match textual em rotulo e interface -> `MULTIPLE_CIRCUITS`; caso contrario -> `AMBIGUOUS`.
6. **Unico candidato:** monta o circuito, consulta SNMP (cache/orcamento), agrega alarmes/L2/historico, avalia frescor e `missing` -> `STALE` / `INCOMPLETE` / `RESOLVED`.

### 5.1 Regras de corretude (Fase 2)

- **Unidade logica NAO e VLAN.** `ae0.100` pode transportar VLAN 3045. Campos distintos: `roles.logicalUnit`, `vlan.outer.id`, `vlan.inner.id`, `roles.ifIndex`, `roles.logicalIndex` (`null`: nao persistido), `interface.name`. So existe unidade -> `vlan.outer/inner = { id: null, status: 'UNKNOWN' }` e `vlan.inference = { candidateOuterVlanId: unit, basis: 'LOGICAL_UNIT_ONLY', confidence: 'LOW' }`. Mesmo principio para `Eth-Trunk1.3045` (Huawei) e para QinQ (`qinq: 'UNKNOWN'` sem evidencia).
- **Nao assumir:** peer BGP diretamente conectado; transporte /30; vizinho no mesmo circuito; que todo circuito tem BGP; que `IDLE` e falha; que `UP` implica trafego; que trafego zero implica indisponibilidade.
  - `IDLE`/fora de ESTABLISHED -> `runtime IDLE_OR_STANDBY` + nota "nao comprova falha".
  - `UP` com trafego `ZERO` -> `traffic ZERO` + nota; `ACTIVE`/`IDLE` conforme base.
  - Sem BGP, sem L2 e sem trafego -> `runtime UNKNOWN`.
- **Nada inventado:** campo sem fonte fica `null`/`UNKNOWN` com nota; `missing` lista a evidencia ausente (`endereco local`, `prefixo/mascara`, `routing-instance/VRF`, `trafego`, `SNMP`, `interface correlacionada`). Ausencia de mascara -> `prefixLength: null` (nunca estimado).
- **`BGP IDLE` x falha:** distintos; historico (`drops`/`recoveries`/`transitions`) e alarmes entram como evidencia, nao como veredito.

### 5.2 Capacidade x banda contratada (melhoria Hermes)

O Hermes calculou `0,15%` para `616 Mbps` usando os `400 Gbps` do LAG `ae0`. Matematicamente correto para o LAG, **nao** representa a banda contratada do cliente. O resolvedor passou a separar:

| Campo | Significado | Fonte |
| --- | --- | --- |
| `capacity.physical` | Capacidade de interface fisica (porta membro) | IF-MIB `ifHighSpeed` da propria interface; membros do LAG nao persistidos -> `UNKNOWN` para LAG |
| `capacity.lag` | Capacidade do agregado (`ae`, `Eth-Trunk`, `bonding`/`bond`, `Port-channel`/`po`) | IF-MIB `ifHighSpeed` do agregado (nao a soma dos membros) |
| `capacity.logical` | Capacidade propria da subinterface | Nao existe no IF-MIB/inventario -> `UNKNOWN` (herda do pai/LAG) |
| `capacity.contracted` | **Banda contratada pelo cliente** | **Nao existe no NetVision -> sempre `UNKNOWN`, nunca inferida da velocidade fisica** |
| `capacity.reference` | Capacidade usada no percentual | LAG (agregado) ou fisica; `UNKNOWN` se sem velocidade |
| `traffic.rxBps` / `txBps` | Valores absolutos | Preservados sempre |
| `traffic.utilizationPercent` + `utilizationBasis` | `(rx+tx)/reference` | Base explicita (`LAG`/`PHYSICAL`/`UNKNOWN`) |
| `traffic.utilizationOfContractedPercent` | Percentual sobre banda contratada | Sempre `null` enquanto a contratada for desconhecida |

A base `LAG`/`PHYSICAL` e derivada do **nome base** da interface (`ae0.3045` -> `ae0`). Para `ae0.3045` (subinterface de LAG) a referencia e o LAG; `physical`/`logical`/`contracted` ficam `UNKNOWN` com nota. `answer.limitations[]` registra explicitamente que o percentual nao e sobre a banda contratada e que **BGP/SNMP/trafego nao comprovam ausencia de perda, latencia elevada ou degradacao ponta a ponta** (isso exige teste ativo via `ssh_read_host`, sob autorizacao).

---

## 6. Cache e expiracao

- `CircuitSnmpCache` em processo (`getSharedCircuitSnmpCache()` injetado no `routes.ts`), chave `${deviceId}|${host}:${port}|${keySuffix}|${oid}`, `maxEntries 512` (eviccao FIFO), estatisticas `hits/misses/evictions/inFlightDedup`.
- TTL default `CIRCUIT_FRESHNESS_POLICY.snmpCacheSeconds` (300 s); `cacheSeconds` no pedido (0..3600) sobrescreve; `cacheSeconds: 0` desliga cache.
- `peek()` (leitura sem carga) acontece **antes** do orcamento de walks: hit valido nao consome `MAX_SNMP_WALKS_PER_RESOLVE`.
- Falha de SNMP **nao** e cacheada (proxima chamada tenta de novo); consulta simultanea da mesma chave compartilha o mesmo walk.
- A resposta indica `cache.snmp: 'HIT'|'MISS'|'SKIPPED'` e cada campo derivado de SNMP carrega `source: 'SNMP_CACHED'` ou `'SNMP_LIVE'`.

---

## 7. SSH e controle de concorrencia (Fase 6)

Ajustes em `apps/api/src/infrastructure/ssh/ssh-readonly-service.ts`, `ssh-interface-service.ts` e `snmp-service.ts`:

- **`SSH_READ_BUSY` e estado de execucao, nao saude.** Portao ocupado (`SshHostBusyError`) -> `429 SSH_READ_BUSY` **sem** gravar `DeviceSourceHealth = FAILED/TIMEOUT/AUTH_INVALID`. No coletor SNMP, o enriquecimento SSH pulado por host ocupado **nao** marca a fonte SSH como `FAILED` (registra as interfaces SNMP normalmente). Em `SshInterfaceService.testConnectivity`, ocupacao sobe 429 (`SSH_READ_BUSY`) em vez de virar `AUTH_INVALID`/`TIMEOUT`/`FAILED`.
- **Orcamento por comando:** `timeoutMs` do cliente = `min(timeout da operacao, orcamento restante)` (piso 1 s); antes de cada secao, se restar `< 5 s` (`SSH_READONLY_MIN_SECTION_BUDGET_MS`) ou o `AbortController` ja abortou, a secao **nao** e iniciada e recebe `status: 'NOT_EXECUTED'` com `note`/`error`; a resposta ganha `budgetExhausted: true` e `budgetNote` ("resultado NAO e completo"). Se nenhuma secao foi executada, mantem `502 SSH_TIMEOUT`.
- **Nunca apresentar parcial como completo:** `SshReadonlySectionStatus = 'COMPLETE' | 'PARTIAL' | 'TRUNCATED' | 'ERROR' | 'NOT_EXECUTED'`. `ROUTING_TABLE` Junos sem prefixo continua `show route summary` (`partial:true`, `status:PARTIAL`); `show route` completo fora da allowlist; `routingInstance: "master"` aceito e omitido.
- **Portao por host compartilhado no processo** (`getSharedSshHostGate()`, Juniper = 1): vale para `ssh_read_host`, coletor BGP Junos, `SshInterfaceService` e LLDP dentro da **mesma** instancia da API. **Limitacao conhecida:** processos independentes (outra instancia da API, cron, coleta em processo separado) nao enxergam o portao em memoria; para garantir 1 sessao/host entre processos seria necessario lease persistente (padrao `MplsSshGovernor`/`MplsSshSessionLog`), nao implementado nesta etapa. O limite global `SSH_READONLY_CONCURRENCY_LIMIT = 2` tambem e por processo. Fail-fast, sem fila e sem retry; `connection.destroy()` em abort/timeout.
- **`resolve_circuit` nao abre SSH**; `verification.ssh.used = false` com motivo.

---

## 8. Exemplos MCP / Hermes

| Pedido do usuario | `resolve_circuit` recebe | Resposta (`answer`) |
| --- | --- | --- |
| "Pinga o circuito da ITOP." | `{ query: "Pinga o circuito da ITOP" }` | `intent: 'PING'`, `transportIps[{local, remote}]`, `bgpTestOrigin{address, source}`, `recommendedTest{PING 10.200.200.230 source 10.200.200.229 routingInstance master count 3}`; `summary` orienta chamar `ssh_read_host` explicitamente |
| "Qual o IP de transporte da CIRION?" | `{ query: "Qual o IP de transporte da CIRION?" }` | `intent: 'TRANSPORT_IP'`, `transportIps` com `local/remote` e `localSource/remoteSource` |
| "Quais sÃ£o os circuitos da TUDDO?" | `{ query: "Quais sÃ£o os circuitos da TUDDO?" }` | `intent: 'LIST_CIRCUITS'`, `status: 'MULTIPLE_CIRCUITS'` se houver redundancia legitima; `circuits[]` individuais |
| "Verifica se a ELETRONET estÃ¡ transportando trÃ¡fego." | `{ query: "Verifica se a ELETRONET estÃ¡ transportando trÃ¡fego." }` | `intent: 'TRAFFIC_CHECK'`, `traffic{rxBps, txBps, state, utilizationBasis}` e `capacity{...}`; `limitations` sobre banda contratada |
| "Qual circuito desse cliente estÃ¡ ativo?" | `{ query: "Qual circuito desse cliente estÃ¡ ativo?" }` | `intent: 'ACTIVE_CIRCUIT'`, `activeCircuit` **somente** quando exatamente 1 circuito tem `runtime.state = ACTIVE`; caso contrario `null` |
| "Qual o equipamento e a VLAN de entrega desse cliente?" | `{ query: "Qual o equipamento e a VLAN de entrega desse cliente?" }` | `intent: 'DELIVERY_EQUIPMENT_VLAN'`, `delivery[{deviceHostname, interfaceName, outerVlanId, outerVlanStatus, inference}]`; `outerVlanId` so com `status: 'CONFIRMED'` |
| "Qual Ã© a origem correta para testar o peer BGP?" | `{ query: "Qual Ã© a origem correta para testar o peer BGP?" }` | `intent: 'BGP_TEST_ORIGIN'`, `bgpTestOrigin{address, source, note}` diferenciando `LOCAL_INTERFACE` x `LOCAL_SESSION` |

Fluxo recomendado ao agente: (1) `resolve_circuit`; (2) ler `status`, `missing`, `limitations`; (3) se o operador pedir teste ao vivo, chamar `ssh_read_host` com `answer.recommendedTest`; (4) nunca tratar `STALE`/`INCOMPLETE` como `RESOLVED`.

### 8.1 Integracao Hermes / perfil do gateway (preparado, NAO aplicado)

- O resolvedor nao precisa de `ssh_limits` (nao ha SSH). Para o perfil `diagnostico` do gateway v4, preparar (sem editar o `gateway.json` real):

```json
{
  "profiles": {
    "diagnostico": ["resolve_circuit", "get_bgp_summary", "list_hosts", "get_host"],
    "ssh_readonly": ["ssh_read_host", "list_hosts", "get_host"]
  },
  "clients": {
    "hermes-implantar": { "profiles": ["diagnostico", "ssh_readonly"] }
  }
}
```

- **SNMP sob demanda x dados persistidos:** o gateway so encaminha a chamada; o governador SNMP e o cache vivem na API. Nao ha limite SNMP no gateway. Recomendacao: manter `resolve_circuit` no perfil `diagnostico` (leitura) e, se a operadora quiser separar, criar perfil `diagnostico_snmp`/`diagnostico_persistido`; o parametro `cacheSeconds` e o governador ja limitam custo. Nao publicar nem alterar o gateway real nesta etapa.

---

## 9. Limitacoes

- O modelo persistido nao armazena `Interface.vlan`, `Interface` IP/prefixo, `BgpPeer.localAddress` nem `BgpPeer.routingInstance`; por isso VLAN confirmada, mascara/prefixo (sem SNMP) e routing-instance nomeada ficam `UNKNOWN`.
- `juniper-bgp-snmp.ts` (`JuniperBgpSnmpCollector`) ja faz o parse de `localAddress`/`routingInstance` no indice `jnxBgpM2Peer`, mas **descarta** esses valores antes da persistencia (`CollectedBgpPeer` nao tem os campos). O resolvedor recupera-os por SNMP sob demanda; persistir exigiria migration aditiva (secao 10).
- `roles.logicalIndex` (Junos `Logical interface ... (Index N)`) nao e persistido: `null` com nota.
- Capacidade das portas membro do LAG e associacao membro->LAG nao sao persistidas; banda contratada nao existe no inventario.
- IPV6-MIB `ipv6AddrTable` nao tem `ifIndex`; o vinculo depende da `ipAddressTable` (RFC 4293) estar disponivel no equipamento.
- O portao SSH por host e em processo; ver secao 7.
- BGP/SNMP/trafego nao comprovam ausencia de perda/latencia ponta a ponta.
- Compatibilidade EX/QFX nao homologada; `JUNIPER_MX_JUNOS` (422 de `MAC_TABLE`/`VLAN`) nao foi generalizado para toda a familia Juniper.
- O resolvedor nao faz varredura de inventario nem descoberta; so usa o que ja esta persistido + SNMP pontual (teto de 20 walks/resolucao).

---

## 10. Propostas de migration (NAO aplicadas)

Todas **aditivas**, sem reescrita de dados, compatÃ­veis com o banco de 33 GB da VNT; aplicar somente com aprovacao e backup verificavel:

```prisma
// 1) Enriquecer o peer BGP com o que a MIB ja entrega (evita WALK a cada resolve)
model BgpPeer {
  localAddress          String?   // endereco local do peer no indice jnxBgpM2Peer
  routingInstanceId     Int?      // 0 = master inferido
  routingInstanceName   String?   // somente quando houver fonte CLI (hoje nao ha)
  addressingSource      String?   // 'SNMP' | 'DB' | ...
  addressingUpdatedAt   DateTime?
  // + indice: @@index([deviceId, peerAddress])
}

// 2) Enderecos/prefixos por interface (IP-MIB/IPV6-MIB)
model InterfaceAddress {
  id            String   @id @default(cuid())
  deviceId      String
  interfaceId   String
  family        String   // 'IPV4' | 'IPV6'
  address       String
  prefixLength  Int?
  mask          String?
  role          String   // 'LOCAL_INTERFACE' | 'LOCAL_SESSION'
  source        String   // 'SNMP' | 'DB'
  collectedAt   DateTime @default(now())
  @@unique([interfaceId, family, address])
  @@index([deviceId, family])
}

// 3) VLAN/encapsulamento confirmados por interface (so com fonte comprovada)
model InterfaceL2Evidence {
  id             String   @id @default(cuid())
  interfaceId    String
  outerVlanId    Int?
  innerVlanId    Int?
  qinq           Boolean?
  encapsulation  String?
  source         String   // 'SNMP' | 'CLI_READONLY' | 'VSI'
  evidence       Json?
  collectedAt    DateTime @default(now())
  @@index([interfaceId])
}

// 4) Relacao peer <-> interface <-> proveniencia (opcional; o vinculo atual e derivado do dashboard)
model CircuitIdentityCache {
  id               String   @id @default(cuid())
  deviceId         String
  peerAddress      String
  vrf              String?
  interfaceId      String?
  localAddress     String?
  prefixLength     Int?
  provenance       Json
  collectedAt      DateTime @default(now())
  @@unique([deviceId, peerAddress, vrf])
}
```

Impacto estimado: 2 colunas nulas + indice em `BgpPeer` (baixo custo em 33 GB); 1 a 3 tabelas novas pequenas (por interface/rota, nao por amostra de tempo) â€” sem historico em massa. Rollback: `DROP COLUMN`/`DROP TABLE` das adicoes (nao toca dados existentes). Coleta: estender `JuniperBgpSnmpCollector` para persistir `localAddress`/`routingInstanceId` **apos** ajustar os testes de forma exata (`juniper-bgp-snmp.test.ts` compara `peers` com `toEqual`), e adicionar coletor IP-MIB pontual sob o governador (nao em WALK por requisicao). Nada disso e feito nesta etapa.

---

## 11. Plano de homologacao

### 11.1 Baseline real do Hermes (ANTERIOR a publicacao) â€” registrado

Fonte: `itop-mx204-diag/evidence.jsonl` (evidencia do Hermes, mantida **fora do Git**). Execucao contra o MCP atualmente publicado na IMPLANTAR:

| Item | Resultado no baseline |
| --- | --- |
| BGP IPv4 / IPv6 | ESTABLISHED / ESTABLISHED |
| Interface `ae0.3045` | UP/UP |
| Trafego | RX 59,3 Mbps / TX 616 Mbps; erros e descartes zerados |
| `VERSION` | 2 tentativas `SSH_TIMEOUT` em ~8 s |
| `PING` | 2 tentativas `SSH_TIMEOUT` em ~8 s; **nenhum PING executado** |
| Retry | intervalo de 60 s |
| Schema `ssh_read_host` | **sem suporte a `source`** |
| Utilizacao reportada | 0,15% sobre os 400 Gbps do LAG `ae0` (base = LAG, **nao** banda contratada) |

Causa provavel compativel com `readyTimeout` de 8 s ainda publicado (o novo usa 60 s para Junos) e com o tempo de negociacao do sshd do MX204 (0,4â€“37,9 s). **Nao repetir a investigacao de firewall sem nova evidencia.**

### 11.2 Checklist pos-publicacao (ordenado)

1. Confirmar a versao efetivamente carregada da API (release + hash do artefato; `initialize` do MCP e `0.7.0` constante e nao identifica release).
2. Confirmar o novo schema do MCP **pelo gateway do Hermes** (`tools/list` via gateway): `ssh_read_host` aceita `source`/`routingInstance`; `resolve_circuit` presente.
3. Confirmar suporte a `source` e `routingInstance` em `ssh_read_host` (validacao rejeita campo fora da allowlist).
4. Confirmar `readyTimeout` Junos de 60 s (medir `VERSION` com sucesso apos banner lento).
5. Confirmar controle de concorrencia por equipamento (duas chamadas simultaneas no mesmo Juniper -> a segunda recebe `429 SSH_READ_BUSY`; nenhuma sessao extra no sshd).
6. Executar `VERSION` pelo caminho Hermes -> Gateway -> MCP -> API -> Juniper.
7. Executar `PING` com origem `10.200.200.229` para `10.200.200.230` (3 pacotes; comparar com o PING homologado 3/3, 0% perda, 1,2 ms).
8. Comparar antes x depois (`VERSION`/`PING` deixam de dar `SSH_TIMEOUT` em ~8 s; `error`/timeouts ~0).
9. Verificar que nenhuma operacao ficou pendente apos timeout/encerramento (contagem de sessoes SSH no equipamento volta ao normal; portao `activeFor == 0`).
10. Confirmar ausencia de regressao nos coletores (BGP, SNMP, interfaces, mapas, alarmes, PPPoE Online) e no consumo de CPU/memoria.
11. Rodar `resolve_circuit` para o circuito ITOP e validar `capacity.contracted` `UNKNOWN`, `utilizationBasis: 'LAG'`, `vlan.outer.status: 'UNKNOWN'` e `limitations`.

### 11.3 Criterios GO / NO-GO (por operadora)

| Criterio | GO | NO-GO |
| --- | --- | --- |
| Codigo e testes | `tsc` API OK, build MCP OK, suites verdes (secao 12) | qualquer falha nova |
| Publicacao | aprovacao explicita; backup verificavel; rollback pronto | sem backup/rollback |
| `ssh_read_host` Junos | `VERSION` e `PING` com `source` OK apos 60 s | ainda `SSH_TIMEOUT` em ~8 s |
| Concorrencia | segunda leitura simultanea -> 429; sem sessao extra | mais de uma sessao no sshd/coletor prejudicado |
| `resolve_circuit` | status/limitations corretos; sem SSH; `capacity.contracted UNKNOWN` | resolver abrindo SSH ou inferindo banda contratada |
| Banco/schema | nenhuma migration nesta etapa | qualquer alteracao de schema sem aprovacao |
| Gateway/Hermes | inalterados ate aprovacao | alteracao automatica |
| Coletores/pos-publicacao | sem regressao (CPU/RSS, BGP, mapas, PPPoE) | regressao critica -> rollback imediato |

**Parecer atual:** **GO condicionado** para publicar API/MCP na IMPLANTAR somente com autorizacao explicita; **NO-GO** para publicar sem o portao por host/orcamento e sem a confirmacao do checklist 11.2; **NO-GO** para `resolve_circuit` no gateway antes da decisao de perfil; **NO-GO** para migration nesta etapa.

---

## 12. Testes

| Suite | Resultado |
| --- | --- |
| `src/application/circuit-resolver-service.test.ts` | 43/43 (matriz da Fase 7: ITOP Juniper, Huawei NE8000, S6730/S6750, MikroTik, unidade != VLAN, QinQ/encapsulamento, mesmo peer em VRFs distintas, dois circuitos, sem BGP, IPv6, L2, sem trafego, stale, contraditorio, coleta indisponivel, sem mascara, cache/expiracao/dedupe, orcamento de walks, isolamento por operadora) |
| `src/circuit-resolver-routes.test.ts` | 8/8 |
| `src/infrastructure/ssh/*` | 451+ (inclui `ssh-readonly-service` 39/39 com orcamento por comando, `NOT_EXECUTED` e `SSH_READ_BUSY` sem saude) |
| `src/ssh-readonly-routes.test.ts` | 21/21 |
| `src/infrastructure/bgp/juniper-bgp-snmp.test.ts` | verde |
| API completa (vitest) | 5944 passed, 1 falha pre-existente de ambiente (`fast-observer.test.ts` exige `apps/api/dist/mitigation-fast-observer-main.cjs` de build) |
| `tsc --noEmit` API / shared | OK |
| MCP: `server.test.ts` + `ssh-readonly-strict.test.ts` | 22/22 (66 tools locais; `resolve_circuit` v2 com `family`/`cacheSeconds`; patch de producao) |
| MCP `npm run build` | OK |

Nenhum teste simulado e considerado homologacao real de fabricante.
