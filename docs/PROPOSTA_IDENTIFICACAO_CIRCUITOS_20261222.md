# Proposta — Identificacao automatica de circuitos (`resolve_circuit`) — 2026-12-22

> **SUPERADO em 2026-12-22 pelo contrato v2.** A fonte oficial e [`IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md`](./IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md) (`resolve_circuit` v2 multi-fabricante: `RESOLVED`/`MULTIPLE_CIRCUITS`/`AMBIGUOUS`/`INCOMPLETE`/`NOT_FOUND`/`STALE`, unidade logica nunca e VLAN, capacidade fisica/LAG/logica x banda contratada, `cacheSeconds`/`family`). Este documento permanece como **historico** do v1 (`FOUND`, `vlanEvidence: JUNOS_UNIT_TAG`), removido do codigo; nao usar os campos abaixo como contrato atual.

**Status:** **CODIGO LOCAL PRONTO E TESTADO, NAO PUBLICADO.** `POST /api/circuits/resolve` + tool MCP `resolve_circuit` (66a ferramenta local; registrada so no codigo-fonte, MCP publicado continua com 65). Sem SSH, sem migration, sem alteracao de equipamento.

## 1. Objetivo

Resolver uma solicitacao natural como **"Pinga o circuito da ITOP"** em evidencia estruturada — operadora, cliente, equipamento, interface fisica/logica, VLAN, IP local/remoto, prefixo, familia, routing-instance/VRF, ASN local/remoto, estado BGP, fonte e horario — sem depender de associacao por nome isolado ou proximidade de enderecos.

Referencia homologada (MX204, `VTA-MX204-BGP-01`, IMPLANTAR):
- Peer `10.200.200.230`, AS remoto `264385`; AS local `268568`; ESTABLISHED desde 11/12; 1 prefixo recebido; ultima amostra SNMP 13:54:18 UTC.
- Interface `ae0.3045` (Logical Index 471, SNMP ifIndex **730**, VLAN **3045**, descricao `ITOP`), `et-0/0/0.3045` aenet.
- Rede `10.200.200.228/30` (mascara `255.255.255.252`), local `10.200.200.229`, remoto `10.200.200.230`, broadcast `.231`.
- Routing-instance **`master`** (`inet.0`), 0 VRF configuradas.
- PING com `source 10.200.200.229`: 3/3, 0% perda, 1,2 ms; TRACEROUTE 1 hop.
- F1A `BHE-VTA-F1A-BGP-01`: mesmo peer em **IDLE** desde 2026-11-25 (candidato distinto, mesmo nome de cliente).

## 2. Contrato (`packages/shared/src/circuit-resolver.ts`)

```ts
CircuitResolution = {
  status: 'FOUND' | 'AMBIGUOUS' | 'NOT_FOUND';
  query: string;
  operator: { name: string; isolated: true; scope: 'INSTALLATION_ONLY' };
  resolvedAt: string;
  circuit: ResolvedCircuit | null;
  candidates: CircuitCandidateSummary[]; // ordem por score/estado
  notes: string[];
}

ResolvedCircuit = {
  client: { name: string; evidence: 'DB'; at: string | null };
  device: { id; hostname; displayName; vendor; model };
  interface: {
    id; name; description; alias; ifIndex; adminStatus; operStatus;
    isLogical; parentName; logicalUnit;
    vlan: number | null; vlanEvidence: 'JUNOS_UNIT_TAG' | null;
  } | null;
  addressing: {
    family: 'IPV4' | 'IPV6' | 'UNKNOWN';
    local: { address; prefixLength; mask; network; source: 'DB'|'SNMP'|null; at; note? };
    remote: {...};
  };
  routingInstance: { id: number | null; name: string | null; kind: 'DEFAULT_MASTER'|'UNKNOWN_ID'|'UNKNOWN'; source; note? };
  bgp: { state; stateCode; established; establishedSince; lastPollingAt; lastDiscoveryAt; localAs; remoteAs; receivedPrefixes; peerDescription; source: 'DB' };
  verification: {
    snmp: { attempted; ok; error; peerStateCode; localAddress; routingInstanceId; checkedAt };
    ssh: { used: false; reason: string };
  };
  notes: string[];
}
```

API: `POST /api/circuits/resolve` — corpo estrito `{ query?, peerAddress?, deviceId? }` (pelo menos `query` ou `peerAddress`; campo extra -> 400 `CIRCUIT_RESOLVE_REQUEST_INVALID`); RBAC ADMIN/OPERATOR (VIEWER -> 403); `Cache-Control: no-store`; sem credenciais na resposta; isolamento por instalacao/operadora (le somente o banco desta operadora).
MCP: `resolve_circuit({ query?, peerAddress?, deviceId? })` — timeout upstream 35 s; schema `.strict()`.

## 3. Como resolve (fontes e regras)

1. **Tokens:** normaliza acentos, remove palavras de comando (`pinga`, `circuito`, `da`, `do`, ...), exige **tokens inteiros** (ex.: `itop` casa `ITOP`/`CLIENTE-ITOP`, `top` nao casa `ITOP`). `peerAddress` ou `query` que seja IP literal -> correspondencia exata.
2. **Candidatos persistidos:** `BgpRepository.listDashboardPeers({ scope: 'all', state: 'all' })` (PostgreSQL), opcionalmente filtrado por `deviceId`. Fonte da pontuacao: `peerDescription` (4), `displayName` (4), `interface.description` (4), `interface.alias` (4), `interface.name` (2), `peerAddress` (5); bonus por corroboracao (mesmo termo em mais de um campo) e por sessao `ESTABLISHED`. Todos os tokens precisam casar em algum campo.
3. **Decisao:** 0 candidatos -> `NOT_FOUND`; **>1 -> `AMBIGUOUS`** com a lista (equipamento, interface, estado, ASNs, score, `matchedOn`), **nunca escolhe** e **nunca** dispara SSH; exatamente 1 -> `FOUND`.
4. **Complemento SNMP read-only** (opcional, nunca obrigatorio): 1 WALK de `jnxBgpM2PeerState` (`1.3.6.1.4.1.2636.5.1.1.2.1.1.1.2`) apenas em host Juniper com SNMP habilitado e credencial no vault; casa pelo **indice real** (`routingInstance.localAddrType.localAddr.remoteAddrType.remoteAddr`, `parseJuniperPeerIndex`):
   - 0 entradas -> `ok:false` "Peer nao encontrado na tabela";
   - >1 entradas (routing-instances distintas) -> `ok:false` "ambiguo", nao escolhe;
   - 1 entrada -> `peerStateCode`, `localAddress` (SNMP) e `routingInstanceId`;
   - `routingInstanceId === 0` -> `{ id: 0, name: 'master', kind: 'DEFAULT_MASTER' }` com nota de que o nome e inferido do indice pela homologacao MX204; id != 0 -> `name: null`, `kind: 'UNKNOWN_ID'` (nome exigiria CLI/SSH — **nao executado**);
   - Huawei (BGP4-MIB sem endereco local) -> `attempted: false` com motivo, sem chamar SNMP.
5. **VLAN:** derivada do numero da unidade logica **somente em Junos** (`ae0.3045` -> 3045, `vlanEvidence: 'JUNOS_UNIT_TAG'`, homologado no MX204 `VLAN-Tag 0x8100.3045`); em qualquer outro fabricante/modem sem unidade -> `null`. Nunca inferida por outro meio.
6. **Enderecamento:** `remote.address` = peer persistido; `local.address` = SNMP quando confirmado; `prefixLength/mask/network` = `null` salvo fonte homologada (nao existe hoje leitura SNMP homologada de `ipAddrTable`; nunca estimado). Valida mais tarde por `show route <prefix>` (SSH explicito) se o operador pedir.
7. **SSH:** `verification.ssh.used` e sempre `false`; a resolucao **nao abre SSH**. Para testar ao vivo, o operador chama `ssh_read_host` com `PING` + `source 10.200.200.229` + `routingInstance: 'master'` (o `master` e omitido do comando pelo template), passando pelo portao por host.

## 4. Distincao de papeis de endereco

| Papel | Campo na resolucao | Evidencia |
| --- | --- | --- |
| IP de gerenciamento | `device` + `HostRecord.managementIp` (nao e o endereco do circuito) | cadastro |
| Router ID | nao exposto na camada BGP atual (era `45.168.203.250` no `show bgp neighbor`) | so CLI (nao executada) |
| Peer BGP | `addressing.remote.address` | `BgpPeer.peerAddress` (DB) |
| Endereco de transporte / local da interface | `addressing.local.address` | SNMP `jnxBgpM2Peer` (indice) |
| Loopback | nao inferida; distinta de `local.address` | — |

## 5. Ambiguidade, isolamento e seguranca

- Multiplos candidatos equivalentes -> `AMBIGUOUS`; nao existe "melhor palpite" nem teste automatico.
- Isolamento: o servico le apenas o banco da instalacao (operadora) e uma unica credencial SNMP do host candidato; `operator.name` vem de `NETVISION_OPERATOR`.
- Redacao: resposta nunca contem community/senha (o teste garante que `segredo` e `credential` nao aparecem no JSON).
- A tool e somente leitura: nao ha parametro de comando, nao chama `/ssh/read`, nao ha retry.
- MCP publicado **nao** muda: `resolve_circuit` entra pelo script `tools/mcp-netvision/scripts/patch-resolve-circuit.cjs` (idempotente, sem tocar nas tools existentes) somente com aprovacao.

## 6. Casos de teste (12 no servico + 7 na rota + 2 no MCP)

- Circuito ITOP pelo termo `"Pinga o circuito da ITOP"` (FOUND; `ae0.3045`, ifIndex 730, local `.229`, remoto `.230`, AS 268568/264385, routing-instance master, ESTABLISHED).
- Sem SNMP: FOUND com `local.address: null`, `routingInstance.kind: 'UNKNOWN'`, `ssh.used: false`.
- SNMP timeout: `ok:false` com erro, sem zero artificial.
- Duas entradas SNMP (VRFs distintas) -> `ok:false` ambiguo; id nao-padrao nao recebe nome.
- MX204 + F1A com o mesmo termo -> **AMBIGUOUS** (ambos listados; F1A IDLE).
- Termo inexistente -> NOT_FOUND sem tocar SNMP.
- `peerAddress` + `deviceId` coerentes/incoerentes.
- Interface sem unidade -> VLAN null; descricao de interface isolada resolve; Huawei sem SNMP local.
- Rota: 401/403/400 (corpo vazio, tipo invalido, campo extra), 200 + `no-store` + sem credencial.
- MCP real: `resolve_circuit` rejeita `{}` e campo extra antes de HTTP; encaminha `POST /api/circuits/resolve`.

## 7. Publicacao futura (nao executada)

1. API da operadora com `POST /api/circuits/resolve` (rota autenticada; RBAC ADMIN/OPERATOR).
2. MCP: aplicar `node patch-resolve-circuit.cjs <release>/dist/server.js` (65 -> 66) e reiniciar apenas o MCP com aprovacao.
3. Gateway: **nao** adicionar ao perfil `ssh_readonly` automaticamente; criar/ajustar perfil de leitura conforme decisao operacional. O gateway v4 nao exige mudanca de codigo para aceitar a tool.
4. Homologar: pergunta real pelo Hermes ("pinga o circuito da ITOP") -> `resolve_circuit` -> `FOUND`; depois `ssh_read_host PING ... source ... routingInstance: master`.
5. Rollback: reverter o MCP para a release anterior (bundle sem a tool) e a API para a release anterior; sem schema/banco envolvidos.
