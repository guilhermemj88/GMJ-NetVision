# Publicacao do MCP consolidado e integracao AION/HERMES — IMPLANTAR (2026-12-21)

**Escopo:** publicacao definitiva da API e do MCP compilados do codigo-fonte consolidado na IMPLANTAR (sem patch manual em `server.js`), correcao de inventario dos 10 equipamentos com evidencia SNMP, conta de servico dedicada, homologacao SSH real, gateway v4 com perfil `ssh_readonly`, monitoramento operacional e Fase B (diagnostico somente leitura) da ITOP.
**Janela:** 2026-12-21 18:36–19:10 UTC.
**Fonte:** branch `consolidation/graficos-implantar-20261217`, commit **`aeb6dd9f`** (consolidation) + `040dcf6b` (prep) — versoes confirmadas antes de iniciar.
**Parecer:** **GO** para a publicacao na IMPLANTAR. `ssh_read_host` disponivel ao cliente Hermes da IMPLANTAR no perfil `ssh_readonly` (limites do §11). Nada foi publicado na ITOP, nada foi alterado em VNT/SPEEDYWAY, nenhuma configuracao/skill do Hermes foi modificada.

## 1. Resumo executivo

- API e MCP publicados **a partir do build normal do fonte** (`aeb6dd9f`) em releases proprias, preservando as releases anteriores; `tools/list` antes x depois: **65 x 65**, `onlyBefore=[]`, `onlyAfter=[]`, `contractDiffs=[]`, `names_sha=e04c00a7c68360f5` (nomes, schemas, permissoes e contratos identicos).
- Backup verificavel e rollback independentes em `/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/` e `/opt/netvision-auto-activate/rollback/mcp-consolidado-aeb6dd9f/`.
- Inventario: 10 equipamentos com `vendor`/`model` nulos corrigidos pelo resolvedor deterministico (evidencia `sysObjectID`), via PATCH na API; `BHE-VTA-6730-MPLS-02` mantido **UNRESOLVED**; nenhum outro campo alterado.
- Conta `svc-mcp-operator` (OPERATOR) criada com credencial propria em `/etc/netvision/mcp-operator.env` (`0600 root`); MCP passou a usa-la; `admin` intacto; validacao previa sem nenhum 403 nos operacionais.
- Homologacao SSH real (106 chamadas na matriz principal + 37 nos 10 corrigidos + 10 negativos, sequencial): S6730 V200 **17/17**; S6750/S6750H V600 **15/17** (ARP+OPTICAL 422 por plataforma); NE8000 V800 **16/17** (OPTICAL 422; LLDP parcial no IXBR por estado do equipamento; F1A com 1 falha transitoria de transporte em `ALARMS` resolvida em reteste 2/2); MikroTik RouterOS **13/17** (+3 422 por desenho + MPLS_LDP com erro explicito de menu ausente); MX204 **inacessivel** (timeout); OLT e `BHE-VTA-6730-MPLS-02` **422 VENDOR_NOT_SUPPORTED** (fail-closed); 9 dos 10 corrigidos **36/36 OK**, `RNS-UAY-6720-MPLS-01` inacessivel (SSH FAILED preexistente). **422 nao foi contado como funcional.**
- Precheck sem SSH: operacoes 422 responderam em 102–172 ms sem alterar `lastSuccess`, sem `ssh readonly read` no journal e com `ssh readonly refused` registrado.
- Gateway v4 (multi-perfil, `ssh_readonly`, `ssh_limits`, `BLOCKED` ampliado) publicado e validado; cliente `hermes-implantar` passou a `diagnostico+ssh_readonly` = **35 ferramentas** (33 + `get_pppoe_online` + `ssh_read_host`); `openai-tunel` e `chatgpt-transicao` inalterados (sem SSH); cliente temporario removido. Codigo v4 arquivado no repositorio oficial em `tools/mcp-gateway/`.
- Homologacao de consultas pelo gateway (20 consultas, todas como esperado) cobrindo MPLS/LDP/LSP, BGP, interfaces, rotas, recursos, alarmes, logs, optica (422 onde nao suportado), com **origem de cada dado identificada** (SSH x SNMP x banco).
- Monitoramento pos-publicacao: units ativas `NRestarts=0`, API erros >=50 = 0, `/ready` ready, Web 200, 19 SNMP CONNECTED, 15 SSH CONNECTED / 3 FAILED / 1 CONFIGURED / 4 DISABLED (igual ao baseline), 31/35 interfaces virtuais ativas, dashboards CLIENTES v30 e UPLINKS BGP v4 preservados, coleta seletiva p95 60,35–63,07 s (<=90 s), POLL p95 max 195,6 s (<=230 s), governador e Fast Observer saudaveis, WAL estavel, banco +16,4 MB em ~28 min.
- ITOP: Fase B somente leitura executada (ver [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md) e [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md)); **nada publicado na ITOP**.

## 2. Versoes publicadas (antes → depois)

| Item | Antes | Depois |
| --- | --- | --- |
| API — release | `/opt/netvision-auto-activate/releases/ssh-readonly-fix2-ea8397c4` | `/opt/netvision-auto-activate/releases/mcp-consolidado-aeb6dd9f` (`SOURCE_SHA=aeb6dd9fc3e896c4c80cf31c38bfb917fac6abd9`) |
| API — bundle | `apps/api/dist/server.cjs` anterior | `apps/api/dist/server.cjs` SHA-256 `3139929cbaa3b9ab975fe1806ca2bcf662aa70707fd5cadae8b8c806d49ef356` (+ `.map`), compilado com `npm run build -w @gmj/api` |
| API — drop-in | (anterior) | `/etc/systemd/system/netvision-api.service.d/<122 z>-mcp-consolidado-api.conf`; `netvision-api` pid 88995, `/ready` ready |
| MCP — release | `/opt/netvision-mcp/releases/mcp-ssh-readonly-ce5b1f06` | `/opt/netvision-mcp/releases/mcp-consolidado-aeb6dd9f` (`SOURCE_SHA` acima) |
| MCP — bundle | `dist/server.js` anterior | `dist/server.js` 48.264 B SHA-256 `5a3dd0ad7451b2c16bce1d8a6569eeaf4054c70ab5b421fa12ec0ab17257769e` + outros 9 arquivos de `dist` + `package.json` (10 hashes registrados no manifesto de staging); compilado com `npm run build -w mcp-netvision` |
| MCP — drop-ins | (anterior) | `zzzzzzzzzzzzz-mcp-consolidado.conf` + `zzzzzzzzzzzzzz-mcp-consolidado-operator.conf` (`EnvironmentFile=/etc/netvision/mcp-operator.env`); pid 91184 |
| MCP — ferramentas | 65 (`names_sha=e04c00a7c68360f5`) | **65**, mesmo `names_sha`, diff de contrato vazio (34 `server.ts` + 23 `engineering-tools.js` + 8 `vsi-tools.ts`) |
| Gateway | v3 (`mcp_gateway.py` 29.833 B, `122e6e73…`) | **v4** (35.374 B, SHA-256 `74bda933e8b1fe0e44b892056170e52589e831071f5f8bb3e4d0b60f75970c6f`), pid 93850, `/healthz` `version: "4"`; fonte em `tools/mcp-gateway/mcp_gateway.py` |
| Web / banco / coleta | — | **nao alterados** (Web 200; banco, migrations, retencao e coleta SNMP sem mudanca de codigo) |

Releases criadas por copia hardlink da release anterior, com substituicao dos arquivos compilados por novos inodes; as releases antigas permanecem intactas no disco (rollback imediato por drop-in).

### 2.1 Arquivos de codigo do gateway no repositorio oficial

`tools/mcp-gateway/mcp_gateway.py` (byte a byte igual ao publicado, mesmo SHA-256), `tools/mcp-gateway/test_gateway.py` (testes unitarios de configuracao e limites) e `tools/mcp-gateway/README.md` (arquitetura, `BLOCKED`, `ssh_limits`, CLI, instalacao). O `gateway.json` de cada instalacao **nao** vai ao repositorio (contem hashes de tokens e clientes proprios da operadora).

## 3. Backup e rollback

Backup em `/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/` (modo `700`, root):

- `before-state.txt` — estado antes (units, health, versoes, hashes, inventario, usuarios, banco).
- `tools-before.json` — `tools/list` completo das 65 ferramentas antes (schemas), `names_sha=e04c00a7c68360f5`; `tools-after.json` / `tools-after-operator.json` para comparacao.
- `dropins-before/` — lista e copia dos drop-ins de API e MCP; `artifacts/` — copia dos bundles publicados.
- `affected-tables-before.dump` — `pg_dump -Fc` das tabelas `Device` e `User` (15 entradas no TOC, SHA-256 registrado); `devices-before.jsonl`, `users-before.jsonl`.
- `inventory-before.json`, `inventory-proposals.json`, `inventory-patch-result.json`; `account-creation.json`, `account-switch.json`, `account-tools-validation.json`.
- `gateway/mcp_gateway.py.before` (SHA-256 `122e6e73…`) e `gateway/gateway.json.before` (SHA-256 `0d125430…`); `gateway/after-sha256.txt`.
- `homolog/` — `precheck.json`, `precheck-health-*.txt`, `out/summary.json` + JSON por chamada + `progress.log`, `gateway-validation.json`, `gateway-journal.txt`, `gateway-homolog-queries.json`, `gateway-homolog-journal.txt`, `impact-after.csv`, `post-metrics.txt`, `sampler-done.txt`.

Rollback:

- `/opt/netvision-auto-activate/rollback/mcp-consolidado-aeb6dd9f/README-rollback.txt` — remover/renomear o drop-in da API e do MCP (ou apontar para as releases anteriores) e reiniciar; releases anteriores preservadas.
- `/opt/netvision-auto-activate/rollback/mcp-gateway-ssh-readonly-20261221/README-rollback.txt` — restaurar `mcp_gateway.py` v3 e `gateway.json` v3 do backup e reiniciar `netvision-mcp-readonly`.
- Para dados: `pg_restore` do dump de `Device`/`User` ou dos JSONL (somente se necessario; alteracoes foram pontuais: 10 `vendor`/`model` e 1 usuario).

## 4. Publicacao passo a passo (evidencias)

1. Rebuild local do API e do MCP a partir de `aeb6dd9f`; hashes registrados; artefatos enviados para `/tmp/stage-mcp-consolidado/` com manifesto conferido por `scp`.
2. Baseline completo coletado (18:37 UTC): 23 equipamentos, 19 com SSH habilitado, 11 sem `vendor`/`model`, 19 SNMP CONNECTED, 15 politicas seletivas a 60 s, 31/35 virtuais, dashboards v30/v4, 5 usuarios, SSH health 15 CONNECTED / 3 FAILED / 1 CONFIGURED, POLL p95 max 210,2 s, governador/Fast Observer saudaveis, WAL 128 MB/10, disco 10.299 MB livres, RAM 5.141 MB livres.
3. Backup (secao 3).
4. Criacao das releases e drop-ins; restart de API e MCP; verificacao: `/ready` ready, MCP health ok, **65 ferramentas com contrato identico**, 0 erros >=50 na API, Web 200, gateway healthz ok.
5. Testes negativos pelo MCP antes da troca de conta (secao 8).
6. Correcao dos 10 equipamentos (secao 5).
7. Criacao e validacao da conta `svc-mcp-operator` (secao 6).
8. Homologacao SSH real (secao 7).
9. Gateway v4 e validacoes (secao 9).
10. Monitoramento pos-publicacao (secao 10).

## 5. Correcao do inventario (10 equipamentos)

Metodo: resolvedor deterministico (`device-identity-resolver.ts`) a partir de `sysObjectID` do ultimo `DeviceMetricSample`; propostas geradas localmente (`UPDATE` apenas de `vendor` e `model`), conferidas contra o snapshot `inventory-before.json` (todos nulos e evidencia inalterada) e aplicadas via `PATCH /api/hosts/:id` com sessao admin lida em processo do `.env` (nunca impressa). 10/10 HTTP 200. Nenhum IP, credencial, configuracao ou outro campo alterado.

| Hostname | vendor/model antes | vendor/model depois | Familia / firmware (evidencia SNMP) |
| --- | --- | --- | --- |
| BHE-LIKEE-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| BHE-MQT-6730-MPLS-01 | null / null | Huawei / S6730-H48X6C | S6730 V200R020C10SPC500 |
| BHE-VTA-6730-MPLS-01 | null / null | Huawei / S6730-H48X6C | S6730 V200R022C00SPC500 |
| BHE-VTA-6730-MPLS-03 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| CEM-CEASA-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| CEM-CEN-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R022C00SPC500 |
| IIE-VSR-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| RNS-FLOR-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| RNS-UAY-6720-MPLS-01 | null / null | Huawei / S6720S-26Q-EI-24S-AC | S6720 V200R019C10SPC500 |
| SBA-GEN-6730-MPLS-01 | null / null | Huawei / S6730-H24X6C | S6730 V200R021C00SPC100 |
| **BHE-VTA-6730-MPLS-02** | null / null | **mantido null / null (UNRESOLVED)** | sem evidencia SNMP suficiente (fail-closed) |

Todos os 10 resolvidos pela fonte `SYS_OBJECT_ID` com `vendorConfirmed=true`, sem ambiguidade, plataforma SSH `HUAWEI_S_V200`.

## 6. Conta de servico dedicada

- `svc-mcp-operator`, papel **OPERATOR**, id `cmxxmekny02x0l7o3k8u9ci1x`, criada via `POST /api/users` com senha aleatoria; credencial em `/etc/netvision/mcp-operator.env` (`0600 root`, `NETVISION_MCP_USERNAME/PASSWORD`). Senha nunca impressa nem versionada.
- `admin`, `Engenharia`, `implantar`, `svc-aion-web` (VIEWER, desabilitada), `svc-mcp-vsi` (OPERATOR) **nao foram removidos nem alterados**; usuarios agora: 6.
- Validacao previa com instancia temporaria do MCP (porta 3461, mesma release) usando a credencial nova: 65 ferramentas; 18 chamadas representativas de todas as familias **todas OK, nenhum 403** (list_hosts 23, get_host, list_interfaces, list_bgp_peers 292, get_bgp_summary, list_maps, list_lldp_neighbors, search_interfaces, alarms, get_pppoe_online, get_host_mpls, list_host_vsis, list_vsi 200, `ssh_read_host` VERSION 200, S6750 ARP 422 de plataforma em 0,226 s).
- Troca: drop-in `EnvironmentFile=/etc/netvision/mcp-operator.env` no `netvision-mcp`; restart; `/proc/<pid>/environ` confirma `svc-mcp-operator`; `tools/list` continua 65 com mesmo `names_sha`; probes de producao como `netvision-mcp-gw` OK.
- Auditoria: nenhuma ferramenta operacional exige ADMIN (SSH route aceita ADMIN/OPERATOR; VSI LIVE exige OPERATOR e recusa ADMIN).

## 7. Homologacao SSH real (matriz por fabricante/firmware)

Executada pela producao (MCP com `svc-mcp-operator`), sequencial, sem rajadas; saidas em `homolog/out/` (`summary.json` com 106 chamadas na matriz principal, 37 nos corrigidos, 10 negativos).

### 7.1 Precheck sem SSH (antes da matriz)

`ARP_TABLE` e `OPTICAL_TRANSCEIVERS` em S6750 V600 e `OPTICAL_TRANSCEIVERS` em NE8000 V800 retornaram **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` em 102–172 ms**; `lastSuccess` de SSH inalterado; contador de `ssh readonly read` no journal inalterado; `ssh readonly refused` +4. Comprovado que a incompatibilidade e rejeitada **antes** de abrir SSH.

### 7.2 Matriz (17 operacoes)

| Alvo | Plataforma | Resultado | Detalhe |
| --- | --- | --- | --- |
| SPO-EQUINEX-6730-MPLS-01 (S6730 V200) | HUAWEI_S_V200 | **17/17 funcionais** | referencia |
| BHE-VTA-S6750-MPLS-01 (S6750 V600) | HUAWEI_S6750_V600 | **15/17** | 422 por plataforma: `ARP_TABLE`, `OPTICAL_TRANSCEIVERS` (precheck tambem testou OPTICAL full: 422) |
| SPO-EQUINIX-6750-MPLS-01 (S6750-H V600) | HUAWEI_S6750_V600 | **15/17** | idem |
| NE8-IXBR (NE8000 V800) | HUAWEI_NE8000_V800 | **16/17** | `OPTICAL_TRANSCEIVERS` 422; `LLDP_NEIGHBORS` aceito mas secao com erro explicito "Global LLDP is not enabled" (estado do equipamento — parcialmente funcional) |
| BHE-VTA-F1A-BGP-01 (NE8000 V800) | HUAWEI_NE8000_V800 | **16/17** | `OPTICAL_TRANSCEIVERS` 422; 1 falha transitoria `ALARMS` 502 `SSH_READ_FAILED` em 0,101 s → retestado 2x **OK** (2,3–2,5 s) |
| CCR 1036 - SERVIDOR (RouterOS 6.46.1) | MIKROTIK_ROUTEROS | **13/17** | 422 por desenho: `ALARMS`, `OPTICAL_TRANSCEIVERS`, `MPLS_LSP`; `MPLS_LDP` 200 com secao de erro explicita "MPLS nao suportado neste RouterOS (menu/pacote mpls ausente)" — nao suportada pelo equipamento |
| VTA-MX204-BGP-01 (Juniper MX204) | — | **inacessivel** | `VERSION` 502 `SSH_TIMEOUT` em 8,2 s (NO-GO; SSH health FAILED) |
| IIE-VSR-X15-OLT-01 (OLT) | — | **422 VENDOR_NOT_SUPPORTED** | 0,106 s, fail-closed |
| BHE-VTA-6730-MPLS-02 (sem vendor/model) | — | **422 VENDOR_NOT_SUPPORTED** | 0,036 s, fail-closed (UNRESOLVED) |

- RouterOS v7: nenhum equipamento na IMPLANTAR; nao homologado (nao aplicavel).
- Classificacao: **funcional** conforme tabela; **parcialmente funcional** = LLDP no NE8-IXBR (estado); **nao suportada pelo equipamento** = ARP/OPTICAL V600, OPTICAL V800, MPLS_LDP/ALARMS/OPTICAL/MPLS_LSP do RouterOS (3 por desenho + 1 por ausencia de menu); **inacessivel** = MX204 e RNS-UAY; **erro de implementacao** = nenhum (1 transitorio de transporte em ALARMS F1A, resolvido em reteste).
- Contagem total da matriz principal: 106 chamadas = 92 HTTP 200 + 7 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` + 3 422 `OPERATION_NOT_SUPPORTED_FOR_VENDOR` + 2 422 `VENDOR_NOT_SUPPORTED` + 1 502 transitorio + 1 502 timeout. **Nenhum 422 foi contado como operacao funcional.**

### 7.3 Equipamentos corrigidos (progressivo, VERSION → INTERFACES_STATUS → BGP_PEERS → MPLS_LDP)

- 9 dos 10 (8 S6730 + demais alcancaveis): **36/36 OK** (4 operacoes cada, ~20–22 s por host).
- `RNS-UAY-6720-MPLS-01` (S6720 V200R019): `VERSION` → **502 `SSH_READ_FAILED`** em 6,7 s (SSH health FAILED ja existente; mensagem atualizada para "SSH somente leitura: Falha na leitura SSH"). Equipamento inacessivel — investigar acesso/ACL fora desta etapa (sem alterar equipamento).
- SSH health ao final: **15 CONNECTED, 3 FAILED** (OLT, RNS-UAY, MX204), **1 CONFIGURED** (BHE-VTA-6730-MPLS-02), **4 DISABLED** — mesmas contagens do baseline.

### 7.4 Testes negativos (10/10 como esperado)

- Pelo MCP: `command` extra → rejeitado no schema (`MCP error -32602 ... Unrecognized key(s) in object: 'command'`), 22–35 ms, **sem linha `ssh readonly read`** na API; operacao desconhecida e `count` > 5 idem.
- Pela API: host inexistente 404; injecao em `interface`/`target`/`prefix` → 400 `PARAM_INVALID` (0,14–0,34 s, sem SSH); MikroTik `ALARMS`/`OPTICAL`/`MPLS_LSP` → 422 `OPERATION_NOT_SUPPORTED_FOR_VENDOR`.
- Evidencia no journal da API: apenas as chamadas que chegavam a API aparecem como `ssh readonly refused`; as rejeitadas no MCP/gateway nao geram leitura.

## 8. Gateway v4 e integracao AION/HERMES (IMPLANTAR)

### 8.1 Mudancas v3 → v4

- Suporte a `profiles` (lista; uniao) por cliente, mantendo `profile` unico (nunca os dois).
- Novo perfil `ssh_readonly`: `["ssh_read_host","list_hosts","get_host"]`.
- Bloco `ssh_limits` (defaults = §11 de `SSH_READONLY_MCP.md`): por usuario+host 6/min, rajada 2/10 s, por usuario 20/min e 40/h, SSH simultaneo do cliente 2 (= limite da API), por host 2, PING/TRACEROUTE 1/min por host.
- `BLOCKED` ampliado: `preview_lldp_topology` e as 8 ferramentas VSI (`list_vsi`, `get_vsi_details`, `get_vsi_ac_bindings`, `get_vsi_pseudowires`, `get_vsi_mac_table`, `get_vsi_vlan_encapsulation`, `diagnose_vsi`, `compare_vsi_endpoints`).
- CLI `clientes criar ... --perfis diagnostico,ssh_readonly`.
- Recusas novas: `SSH_RATE_LIMITED_BURST`, `SSH_RATE_LIMITED_PING_TRACEROUTE`, `SSH_BUSY`, `SSH_RATE_LIMITED_HOST`, `SSH_RATE_LIMITED_USER_MINUTE/HOUR`.

### 8.2 `gateway.json` (backup antes; sha antes `0d125430…` → depois `415faadd…`)

- `profiles.ssh_readonly` criado; `ssh_limits` criado; `profiles.diagnostico` e `leitura` preservados.
- Cliente `hermes-implantar`: `profile: "diagnostico"` → `profiles: ["diagnostico","ssh_readonly"]`; **token nao alterado** (o Hermes continua usando a mesma credencial; nada foi mudado no Hermes).
- `openai-tunel` (diagnostico) e `chatgpt-transicao` (diagnostico, revogado/anonimo) **inalterados**, sem SSH. Clientes finais: 3 (os mesmos de antes); cliente temporario de validacao removido.

### 8.3 Validacao (cliente temporario via 127.0.0.1:3345, removido ao final)

- `tools/list`: **35 ferramentas**, `ssh_read_host` presente, `presentForbidden: []` (nenhuma administrativa/dev).
- Chamadas: `list_hosts` OK; `ssh_read_host` `VERSION` em S6730 200 (3,6 s); `ARP_TABLE` S6750 422 (0,15 s); `command` extra rejeitado pelo MCP em **0,017 s**.
- 15 ferramentas bloqueadas (`repo_status`, `service_logs`, etc.) recusadas pelo gateway (`-32602 ferramenta nao autorizada para este cliente: …`), 0,003 s.
- Limites: rajada ao mesmo host → 2 OK e 3ª `SSH_RATE_LIMITED_BURST`; `PING` 1ª OK e 2ª no mesmo minuto `SSH_RATE_LIMITED_PING_TRACEROUTE`; 3 concorrentes → 2 OK + 1 `SSH_BUSY`.
- Journal da API: `ssh readonly read` 261 → 267 (+6 leituras reais); nenhuma leitura para chamada com `command` extra, ferramenta bloqueada ou requisicao limitada.
- Testes unitarios do gateway (`tools/mcp-gateway/test_gateway.py`) passaram: validacao (perfil unico, multi-perfil, perfil inexistente, `BLOCKED`, limites invalidos, chaves `profile`+`profiles`), limites SSH (burst, isolamento por host, PING, concorrencia 2, usuario 20/min e 40/h) e nao-SSH inalterado.

### 8.4 Homologacao de consultas pelo gateway (20 consultas, todas como esperado)

Todas pelo perfil `diagnostico+ssh_readonly`; a fonte de cada resposta foi identificada (nao se atribui ao SSH dado obtido por SNMP/banco):

| Consulta | Alvo | Resultado | Fonte |
| --- | --- | --- | --- |
| MPLS_LDP, MPLS_LSP | S6730 SPO-EQUINEX | 200 (7,8 s / 8,3 s) | SSH |
| MPLS_LDP, BGP_PEERS | NE8-IXBR | 200 (4,6 s / 2,3 s) | SSH |
| INTERFACES_STATUS, INTERFACE_DETAIL | S6750 BHE-VTA | 200 (3,6 s / 2,8 s) | SSH |
| INTERFACE_DETAIL, ROUTING_TABLE | S6750-H SPO-EQUINIX | 200 (2,7 s / 2,2 s) | SSH |
| SYSTEM_RESOURCES, ROUTING_TABLE | NE8000 F1A | 200 (5,2 s / 2,7 s) | SSH |
| BGP_PEERS, ROUTING_TABLE | CCR 1036 (RouterOS 6.46.1) | 200 (1,9 s / 2,0 s) | SSH |
| `get_bgp_summary` | — | 200 (0,7 s) | banco (coleta armazenada) |
| `list_active_alarms` | — | 200 (0,04 s) | banco (coleta armazenada) |
| `get_host_mpls` | — | 200 (0,33 s) | SNMP |
| ALARMS, OPTICAL_TRANSCEIVERS | S6730 | 200 (4,0 s / 4,5 s) | SSH |
| LOGS | S6750-H | 200 (3,8 s) | SSH |
| OPTICAL_TRANSCEIVERS | S6750 | **422** `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (0,22 s) | politica (sem SSH) |
| ALARMS | NE8000 F1A | 200 (2,7 s) | SSH |

### 8.5 Proposta de integracao Hermes/AION (nao aplicar sem autorizacao especifica)

- O cliente Hermes da IMPLANTAR ja consegue chamar `ssh_read_host` com o token atual (perfil ampliado para `diagnostico+ssh_readonly`), com os limites do §11. **Nenhuma alteracao foi feita no Hermes** (`config.yaml`, skill operacional ou permissoes).
- Antes de alterar a skill/configuracao do Hermes, apresentar e obter autorizacao especifica. Proposta:
  1. Ordem de consulta obrigatoria na skill: (a) mapas/topologia existentes; (b) informacoes armazenadas no NetVision (ferramentas de leitura do perfil `diagnostico`); (c) historico de metricas/eventos; (d) `ssh_read_host` somente quando a informacao nao estiver atualizada no banco ou nao existir ferramenta armazenada.
  2. Usar apenas as 35 ferramentas do perfil; nunca tentar ferramentas bloqueadas (o gateway recusa, mas a skill deve orientar).
  3. Diagnostico multi-host: consultas sequenciais ou no maximo 2 simultaneas (limite do gateway/API), respeitando rajada 2/10 s por host; para PING/TRACEROUTE, 1/min por host; preferir operacoes de leitura unica.
  4. Sempre registrar/atribuir a fonte (`SSH` x `SNMP` x `banco`) na resposta ao operador; nao atribuir ao SSH dados de SNMP.
  5. Nao incluir no escopo do AION/HERMES nenhuma ferramenta administrativa, de desenvolvimento, Prisma/banco, deploy, servico, topologia ou configuracao (ja bloqueadas no gateway).
  6. `openai-tunel` permanece sem SSH nesta etapa (se necessario no futuro, avaliacao e aprovacao proprias).

## 9. Monitoramento operacional (baseline 18:37 UTC x pos 19:05 UTC + amostrador)

| Metrica | Baseline | Pos-publicacao | Criterio | Situacao |
| --- | --- | --- | --- | --- |
| Units API/Web/MCP/MCP-VSI/gateway/FO | ativas | ativas, `NRestarts=0` (API pid 88995, MCP 91184, gateway 93850) | ativas | OK |
| API `/ready` / erros >=50 | ready / — | ready / **0 desde 18:39** | 0 novos | OK |
| Web | 200 | 200 (`:80` e `:3000`) | 200 | OK |
| MCP ferramentas | 65 (`e04c00a7c68360f5`) | 65 (mesmo hash); conta `svc-mcp-operator` | preservadas | OK |
| Equipamentos SNMP | 19 CONNECTED | **19 CONNECTED**, 3 DISABLED, 1 FAILED (inalterado) | 18+ no SNMP | OK |
| SSH health | 15 CONNECTED / 3 FAILED / 1 CONFIGURED / 4 DISABLED | **15 / 3 / 1 / 4** (mesmos) | sem regressao | OK |
| Coleta seletiva (15 politicas @60 s) | p95 60,19–62,14 s | p95 **60,35–63,07 s** (max 65,21 s, n=24/interface) | p95 <= 90 s | OK |
| POLL normal p95 por host (18 hosts) | max 210,2 s | **max 195,6 s** (todos <= 230 s; p50 ~180 s) | p95 <= 230 s | OK |
| Tarefas (journal desde 18:39) | 18 hosts OK | 18 hosts, todas OK: POLL 160, MPLS 83, OPTICAL 75, PPP 87, BGP 12, DISCOVERY 2 | sem falhas | OK |
| Governador | preservado | habilitado (12 rps, burst 24, in-flight 8/2 por host), budget atualizado 19:05 | preservado | OK |
| Fast Observer | saudavel | `healthy=true`, `failures=0`, `lateStarts=0`, `rejectedWrites=0`, somente observacao | saudavel | OK |
| Interfaces virtuais | 31/35 ativas | **31/35 ativas** | 31 operacionais | OK |
| Dashboards | CLIENTES v30 / UPLINKS BGP v4 | **v30 / v4** | preservados | OK |
| Amostras SNMP / 10 min | 10.744 | 10.140 | estavel | OK |
| Banco | 17.359.394.495 B | 17.375.753.919 B (+16,4 MB em ~28 min) | sem crescimento anormal | OK |
| WAL | 128 MB / 10 arquivos | **128 MB / 10** | estavel | OK |
| Disco livre | 10.299 MB | 10.242 MB (-57 MB; inclui artefatos/backup/logs) | folga | OK |
| RAM disponivel | 5.141 MB | 5.082 MB | folga | OK |
| Load average | 0,59 | 0,81 (1 min) | normal | OK |
| Usuarios | 5 | **6** (inclui `svc-mcp-operator` OPERATOR) | admin intacto | OK |

Amostrador `nv-sampler2` (systemd-run, 80 amostras a cada 10 s, 18:57–19:10 UTC, CSV `homolog/impact-after.csv`):

- **80/80 amostras** entre 18:57:25 e 19:10:58 UTC, PIDs constantes (API 88995, MCP 91184 — sem restart):
  - `ready` = `ready` em **80/80**; Fast Observer `healthy` em **80/80**.
  - load1: 0–2 (média ~1,0; p95 2).
  - RAM disponível: mín. **4.900 MB**, média 5.021 MB, p95 5.089 MB, máx. 5.116 MB.
  - Disco livre: 10.239–10.246 MB (média 10.242,5 MB; estável).
  - WAL: 134.217.728 B em 10 arquivos em **80/80** amostras (sem crescimento).
  - API RSS: 913–999 MB (média 969 MB; p95 989 MB).
  - MCP RSS: 124–259 MB (média 159 MB; p95 259 MB; última amostra 238 MB).

## 10. Testes negativos e seguranca (resumo)

- `command` extra: rejeitado no schema do MCP (antes de qualquer SSH/API) e, se chegar ao gateway, recusado; no gateway, `command` tambem nao integra o schema publicado.
- Allowlist de operacoes: enum fechado de 17 operacoes homologadas; operacao desconhecida rejeitada pelo MCP.
- Injeção: validacao estrita de `interface`/`target`/`prefix` → 400 `PARAM_INVALID`, sem abrir SSH.
- Isolamento: host inexistente 404; sessao de API por operadora/instalacao propria; gateway por cliente/token; perfil `ssh_readonly` nao inclui escrita.
- Limites: por usuario/host, rajada, PING/TRACEROUTE, concorrencia 2 (gateway = API) → sem 429 previsivel; recusas antes da API.
- Auditoria sanitizada: journal da API (`ssh readonly read`/`refused` com code/status/operation/hostId) e log JSON do gateway por requisicao; nenhum token/senha impresso; credenciais lidas apenas em processo.
- RBAC: conta OPERATOR sem 403 nos 18 operacionais testados; ADMIN preservado.
- 422 nunca contabilizado como funcional; operacoes nao suportadas rejeitadas por politica antes do SSH quando pre-determinavel.

## 11. Pendencias reais

1. **`RNS-UAY-6720-MPLS-01`**: SSH inacessivel (FAILED preexistente; `SSH_READ_FAILED`). Requer diagnostico de rede/acesso ao equipamento (fora do escopo; nenhum equipamento foi alterado). Continua classificado como `HUAWEI_S_V200` pelo SNMP, com fail-closed no SSH.
2. **`VTA-MX204-BGP-01`**: SSH timeout/FAILED (NO-GO para SSH read-only). Investigacao de acesso/ACL sem alterar configuracao do equipamento.
3. **`IIE-VSR-X15-OLT-01`** e **`BHE-VTA-6730-MPLS-02`**: sem suporte/vendor nao resolvido (422 fail-closed). O segundo permanece UNRESOLVED (sem evidencia SNMP suficiente).
4. **RouterOS v7**: nao existe equipamento na IMPLANTAR; capacidades v7 nao homologadas em campo.
5. **Hermes/AION**: a skill operacional e a configuracao do Hermes **nao foram alteradas**; a proposta esta na secao 8.5 e depende de autorizacao especifica. O cliente `openai-tunel` nao recebeu SSH.
6. **ITOP**: publicacao depende dos Gates G1–G3 de [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) (merge das features ITOP + reconciliacao de migrations + backup + aprovacao). O `gateway.json` da ITOP nao e legivel pelo usuario `netvision` (edicao exige root).
7. **Gateway no repositorio**: fonte v4 e teste agora versionados em `tools/mcp-gateway/` (SHA-256 identico ao publicado); o pacote de instalacao/deploy do gateway (unit systemd) ainda nao esta no repositorio — item de documentacao operacional futuro.
8. Evidencias desta etapa estao no servidor da IMPLANTAR (`/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/`), nao versionadas por conterem dados operacionais/hashes; os hashes e resumos estao neste documento.

## 12. Referencias

- [`SSH_READONLY_MCP.md`](./SSH_READONLY_MCP.md) (§10 contrato, §11 limites), [`HOMOLOGACAO_SSH_READONLY_MCP.md`](./HOMOLOGACAO_SSH_READONLY_MCP.md), [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md), [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md)
- [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md), [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md), [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md)
- [`SEGURANCA.md`](./SEGURANCA.md), [`INSTALACAO_PORTABILIDADE.md`](./INSTALACAO_PORTABILIDADE.md), [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md)
