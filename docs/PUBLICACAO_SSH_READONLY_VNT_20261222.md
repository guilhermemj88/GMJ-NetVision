# VNT — publicacao e homologacao do backport SSH READ-ONLY (`ssh_read_host`)

**Data:** 2026-12-22  
**Status:** **PUBLICADO E HOMOLOGADO NA VNT — GO com ressalvas documentadas** (janela operacional de 60 min concluida em 2026-12-22 02:56:06 UTC; nenhuma regressao critica; rollback nao acionado apos a publicacao).  
**Escopo:** VNT exclusivamente. IMPLANTAR, ITOP e SPEEDYWAY nao foram alteradas; nenhuma migration, alteracao de schema, exclusao de historico, alteracao de equipamento ou habilitacao de SSH em MikroTik.  
**Referencias:** [BACKPORT_SSH_READONLY_VNT_20261222.md](./BACKPORT_SSH_READONLY_VNT_20261222.md) (preparacao/viabilidade), [PLANO_CONVERGENCIA_VNT_20261222.md](./PLANO_CONVERGENCIA_VNT_20261222.md), [COMPATIBILIDADE_SSH_FABRICANTES.md](./COMPATIBILIDADE_SSH_FABRICANTES.md) §6, [deploy/vnt-backport-ssh-readonly/](../deploy/vnt-backport-ssh-readonly/README.md).

## 1. Resultado em uma pagina

| Item | Antes | Depois |
| --- | --- | --- |
| API | `vnt-pppoe-20261221T225530Z` (SHA `e2f3867a…b74019`), 124 rotas | `vnt-ssh-readonly-20261222T014810Z` (SHA `8d2c7354…7da7b9`, 1.787.459 B), **+1 rota** `POST /api/hosts/:hostId/ssh/read` |
| MCP principal | `mcp-pppoe-online-20261213`, `server.js` `53d6c940…`, **64 ferramentas** | `mcp-ssh-readonly-20261222T014810Z`, `server.js` `5f2e60cd…`, **65 ferramentas** (`+ssh_read_host`, 0 removidas) |
| Gateway | v3 (`122e6e73…`), Hermes 33, tunel 33 | v4 (`74bda933…`), **Hermes 34** (`diagnostico+ssh_readonly`), **tunel 33 sem SSH**, `ssh_limits` ativos |
| Conta do MCP | `admin` (ADMIN) via `.env` | **`svc-mcp-operator` (OPERATOR)** via `/etc/netvision/mcp-operator.env` `0600 root`; `admin` e `noc` intactos |
| Migrations | 35 aplicadas | **35 aplicadas** (nenhuma migration; 22 pendentes intactas) |
| Interfaces | 14.886 (13.136 dinamicas legadas) | **14.886 / 13.136** (constante em 62/62 amostras) |
| Amostras novas (60 min) | — | **39.949 novas / 0 dinamicas**; `n_tup_del=0` |
| CPU / RSS API | CPU ~5,1 %; RSS 495–616 MB (pos-PPPoE) | CPU media **5,24 %** (p95 7,07 %, max 8,01 %); RSS 489,6–622,1 MB (media 541,7 MB); PSS medio 509,3 MB |
| Homologacao SSH | — | **42 OK**, 4 parciais, 2 timeouts nao contabilizados, 2 `OPTICAL` 422 esperados, 2 bloqueios SSH 502, 4 MikroTik 409 |
| Hermes real | 33 ferramentas, sem SSH | `tools/list` OK e **`ssh_read_host` executado com sucesso** (VERSION, S5732 `host-75e42ee8…`, `allOk=true`, 2,13 s) em 2026-12-22 02:55:11 UTC |

**Release ativa da API:** `/opt/GMJ-NetVision-releases/vnt-ssh-readonly-20261222T014810Z` (`dist/server.cjs` SHA-256 `8d2c7354cdda71045614e1df0485cccef9972bcc2188e1230ba0a80ecd7da7b9`)  
**Release ativa do MCP:** `/opt/GMJ-NetVision-releases/mcp-ssh-readonly-20261222T014810Z` (`dist/server.js` SHA-256 `5f2e60cd519beed5fbbc92dd0506e1f86f7bdf59f09e54705adcdb8b02f5fe84`)  
**Gateway:** `/opt/netvision-mcp-readonly/mcp_gateway.py` SHA-256 `74bda933e8b1fe0e44b892056170e52589e831071f5f8bb3e4d0b60f75970c6f`, `/healthz` `version: "4"`  
**Backup:** `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z` (backup da publicacao) e `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014732Z` (tentativa abortada antes do cutover; ver §3.1).  
**PIDs:** API 595200, MCP 595264, gateway 595306; `NRestarts=0` nos tres durante toda a janela.

## 2. Pre-requisitos e estado anterior (2026-12-22 01:45 UTC)

- API `vnt-pppoe-20261221T225530Z` (`e2f3867a…b74019`), `/health` 200; MCP `mcp-pppoe-online-20261213` (`53d6c940…`), `tools/list` real 64; gateway v3 (`122e6e73…`), `tools/list` do tunel 33; 35 migrations; 33 GB; RAM disponivel 4,5 GB; disco 39 GB livres.
- Hosts: NE8000 BGP/BNG-MPLS CONNECTED; NE40 BGP/BNG CONNECTED; S5732 SPA-SJO CONNECTED; S5732 CBF-VNV FAILED; S5700 RIO-BAR FAILED; 4 MikroTik SSH DISABLED.
- Artefatos validados offline: bundle ativo reconstruido identico (`e2f3867a…`), candidato `8d2c7354…`, patch MCP `5f2e60cd…`, harness 15/15, gateway `hermes=34`/`tunel=33`, scripts com `bash -n`/`py_compile`.

## 3. Publicacao executada

### 3.1 Tentativa abortada antes do cutover (auto-rollback)

A primeira execucao (`01:47:32 UTC`, backup `vnt-ssh-readonly-20261222T014732Z`) falhou no passo da conta de servico porque o script de publicacao fazia uma sonda da **nova rota SSH** antes de reiniciar a API (a API ativa ainda era a anterior, sem a rota). O tratador de erro executou o **rollback automatico**:

- drop-ins restaurados, gateway v3/codigo/config restaurados, `mcp-operator.env` removido, `svc-mcp-operator` desabilitada, API/MCP/gateway reiniciados e verificados (release/hashes anteriores, gateway v3, 33 ferramentas no tunel);
- **nenhuma alteracao persistiu**; releases candidatas e backup dessa tentativa permanecem em `/opt` apenas para auditoria.

O script foi corrigido (a sonda da rota passou para a pos-verificacao, apos o restart) e revalidado antes da segunda execucao.

### 3.2 Publicacao efetiva (01:48:10–01:48:19 UTC)

`publish-vnt-ssh-readonly.sh --confirm --stage /tmp/vnt-ssh-readonly-stage`:

1. **Preflight OK:** hashes da API/MCP/gateway ativos, 64/33 ferramentas, `/health` 200, 39.918 MB livres, 4.823 MB de RAM disponivel, dry-run do gateway v4 com Hermes 34/tunel 33.
2. **Backup verificavel** em `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z` (`0750 root`): drop-ins da API/MCP/gateway, `mcp_gateway.py` v3, `gateway.json` v3 (`0600`), `dist` do MCP, `server.cjs`/`BUILD.json` da API anterior, catalogos de ferramentas pre-publicacao, hashes e estados systemd. **Sem dump de banco** (nao houve migration/schema); sem copia do `.env`.
3. **Releases novas** criadas com inodes proprios e `node_modules` compartilhado; releases ativas preservadas.
4. **Conta `svc-mcp-operator`** criada via API admin local (papel `OPERATOR`, senha aleatoria), login OPERATOR validado; `/etc/netvision/mcp-operator.env` gravado com modo `0600 root`.
5. **Drop-ins** novos com mais `z`: API `…-ssh-readonly.conf`, MCP `…-ssh-readonly.conf` e `…-mcp-operator.conf` (`EnvironmentFile=/etc/netvision/mcp-operator.env`).
6. **Gateway v4** instalado (SHA `74bda933…`) e `gateway.json` migrado atomicamente (`backup gateway.json.bak-20261222T014813Z` `0600`): perfil `ssh_readonly` `["ssh_read_host","list_hosts","get_host"]`, `ssh_limits` §11, `hermes` `profiles: ["diagnostico","ssh_readonly"]`, tokens/hashes e `openai-tunel` preservados; `chatgpt-transicao` continua desativado.
7. **Cutover:** `daemon-reload`; restart API → MCP → gateway; pos-verificacao automatica: API `/health` 200, MCP upstream 65 (0 ferramentas removidas), tunel 33 identico ao pre, gateway `/healthz` v4, sonda OPERATOR na rota SSH (404 `HOST_NOT_FOUND`).
8. **Evidencia:** `post-verify.txt` (01:48:19 UTC), `pre-hashes.txt`, `backup-hashes.txt`, `systemd-post.txt` no backup.

**Nao executado:** migrations, `DELETE`/`DROP`/`TRUNCATE`/`VACUUM FULL`, limpeza de historico, alteracao de equipamentos/credenciais/config SNMP, habilitacao de SSH em MikroTik, alteracao de Web/tuneis/Hermes/AION/outras operadoras.

## 4. Testes reais de seguranca e compatibilidade

| Teste | Resultado |
| --- | --- |
| MCP principal `tools/list` | **65**; `ssh_read_host` presente; 64 anteriores preservadas, 0 removidas |
| Schema de `ssh_read_host` | chaves `count, hostId, interfaceName, lines, maxHops, operation, prefix, target`; **sem `command`**; `additionalProperties:false`; `operation` enum fechado |
| Argumento extra `command` via MCP | rejeitado pelo schema (`isError`, `-32602`, "Unrecognized key(s)") antes de qualquer SSH |
| Operacao invalida (`REBOOT`) via MCP | rejeitada pelo schema (`Invalid enum value`) |
| Host inexistente via MCP/API | 404 `HOST_NOT_FOUND` |
| API sem sessao | 401 `Não autenticado` |
| API corpo com `command` / operacao invalida | 400 `SSH_READ_REQUEST_INVALID` |
| Host MikroTik (SSH desligado) | 409 `SSH_DISABLED` (sem abrir SSH; SSH nao habilitado) |
| Gateway config v4 | `hermes` 34 (`has_ssh=True`), `openai-tunel` 33 (`has_ssh=False`), `hermes ∩ BLOCKED = ∅`, `ssh_limits` completos |
| Gateway tunel `tools/list` | 33, identico ao pre-publicacao |
| Gateway tunel chama `ssh_read_host` / `discover_interfaces` | recusado (`ferramenta nao autorizada para este cliente`) |
| `openai-tunel` / `chatgpt-transicao` | preservados (33 / desativado); tokens inalterados |
| Logs de auditoria | `ssh readonly read`/`ssh readonly refused` somente com hostId/platform/operation/sections/allOk/durationMs ou code/status; sem comando, saida ou credencial |
| Hermes real (gateway 3345, cliente `hermes`) | `initialize`/`tools/list` OK e `tools/call ssh_read_host` OK em 02:55:11 UTC; API registrou `host-75e42ee8…` `OPERATION=VERSION`, `HUAWEI_VRP`, `allOk=true`, `durationMs=2130` |

Evidencia JSON: `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z/homologacao/seguranca-e-compatibilidade-20261222.json`; log do Hermes: `…/homologacao/hermes-endpoint-20261222.txt`.

## 5. Homologacao operacional Huawei (somente leitura)

Executada via MCP upstream (`ssh_read_host`, conta `svc-mcp-operator`) em 2026-12-22 01:51–01:52 UTC, sequencial, sem alterar equipamentos. Relatorio: `…/homologacao/homologacao-ssh-readonly-20261222T015245Z.json/.txt`.

**Contagem:** 42 `OK`, 4 `PARTIAL`, 2 `UNEXPECTED` (timeout de tabela cheia — **nao contabilizados como sucesso**), 2 `EXPECTED_NOT_SUPPORTED` (422 NE8000), 2 `EXPECTED_BLOCKED_BY_SSH` (502), 4 `EXPECTED_SSH_DISABLED` (409).

| Alvo (modelo/firmware) | Plataforma | Operacoes OK | Parciais / nao suportadas / bloqueios |
| --- | --- | --- | --- |
| RTR-CBF-JDM-NE8000-BGP-01 (NE8000 V800R022) | `HUAWEI_NE8000_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, INTERFACE_DETAIL | `ROUTING_TABLE` completo: **502 `SSH_TIMEOUT`** (20 s; prefixo OK em <1,2 s); `LLDP_NEIGHBORS` parcial ("Global LLDP is not enabled" — equipamento); `OPTICAL_TRANSCEIVERS` **422** esperado |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 (NE8000 V800R022) | `HUAWEI_NE8000_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL | `OPTICAL_TRANSCEIVERS` **422** esperado |
| RTR-CBF-VNV-NE40-BGP-01 (NE40E-M2K-B V800R011) | `HUAWEI_NE40_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, INTERFACE_DETAIL | `ROUTING_TABLE` completo: **502 `SSH_TIMEOUT`** (prefixo OK); `LLDP_NEIGHBORS` parcial (LLDP desabilitado); `OPTICAL_TRANSCEIVERS` **parcial** ("Unrecognized command" com e sem interface — **nao suportada**) |
| RTR-CBF-VNV-NE40-BNG-01 (NE40 V800R011) | `HUAWEI_NE40_V800` | VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL | `OPTICAL_TRANSCEIVERS` **parcial** ("Unrecognized command" — nao suportada) |
| SW-SPA-SJO-5732-MPLS-01 (S5732-H24S6Q V200R022) | `HUAWEI_S_V200` | **10/10 OK**: VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE, LLDP_NEIGHBORS, INTERFACE_DETAIL, **OPTICAL_TRANSCEIVERS** | — |
| SW-CBF-VNV-5732-MPLS-01 (S5732 V200R022) | `HUAWEI_S_V200` | — | SSH health FAILED; `VERSION` **502 `SSH_AUTH_FAILED`** (bloqueio do equipamento; nao alterado) |
| SW-RIO-BAR-5700-AGG-01 (S5700 V200R008) | `HUAWEI_GENERIC` | — | SSH health FAILED; `VERSION` **502 `SSH_READ_FAILED`** (nao homologado) |
| 4 MikroTik (RB1016/CCR1072/CCR1036) | `MIKROTIK_ROUTEROS` | — | `VERSION` **409 `SSH_DISABLED`** esperado; SSH nao habilitado |

**Testes suplementares (somente leitura):**

- `ROUTING_TABLE` com prefixo em NE8000-BGP-01 e NE40-BGP-01 (`0.0.0.0/0` e `8.8.8.0/24`): **200 OK** em <1,2 s — alternativa operacional ao timeout da tabela completa.
- `OPTICAL_TRANSCEIVERS` em NE40 com `interfaceName` (`GigabitEthernet0/3/10` no BGP e `100GE0/3/0` no BNG): **parcial** ("Unrecognized command") — a CLI do NE40E-M2K-B V800R011 nao suporta `display transceiver ...`; **nao contabilizado como sucesso**.
- `LLDP_NEIGHBORS` nos dois BGP: "Global LLDP is not enabled" — estado do equipamento, nao incompatibilidade de comando.

## 6. Janela operacional de 60 minutos

**Janela:** 2026-12-22 01:54:31–02:56:06 UTC (3.695 s; 62 amostras a cada 60 s; PIDs unicos em toda a janela; `NRestarts=0`). Resumo: `…/homologacao/janela-60min-resumo.json`; amostras: `monitor.jsonl`.

| Indicador | Resultado na janela |
| --- | --- |
| API `/health` / Web `/` | 200 em 62/62 amostras |
| Gateway `/healthz` | `version: "4"` em 62/62 amostras |
| CPU da API | media **5,24 %**; p95 7,07 %; max 8,01 %; min 1,8 % (padrao pos-PPPoE ~5,1 %) |
| RSS da API | 489.596–622.148 kB (media 541.670 kB = ~529 MB); PSS medio 509.303 kB; sem tendencia de crescimento |
| RSS do MCP | 98.252–154.504 kB (media 114.788 kB) |
| Memoria disponivel / swap | 4,62–4,76 GB livres; swap usado estavel em 250.932–251.444 kB |
| Conexoes PostgreSQL | 1 ativa + 27 idle (sem crescimento) |
| Erros no journal | **0** em `netvision-api`, `netvision-mcp` e `netvision-mcp-readonly` na janela |
| Inventario | `Interface` 14.886 (13.136 dinamicas) constante em 62/62 amostras; banco 33 GB |
| Amostras novas | **39.949** desde o baseline (`id` 109.641.700 → 109.680.967), **0 dinamicas** |
| Exclusoes | `n_tup_del=0` em `Interface`, `InterfaceMetricSample`, `DeviceMetricSample` |
| Migrations | **35** aplicadas (nenhuma nova) |
| SNMP | 595 amostras de `DeviceMetricSample` na janela; gap medio **67,9 s**, p95 117 s, max 128 s (padrao ~74,5 s pos-PPPoE) |
| Latencia API | `/api/hosts` media 209 ms (p95 254 ms); mapa detalhado media 214 ms (p95 267 ms); `/api/alarms` 0 alarmes ativos |
| PPPoE Online | Huawei fresco via `SNMP_HUAWEI`: NE8000 BNG **52** (02:54:29Z) e NE40 BNG **9.731** (02:54:40Z); MikroTik/demais `pppSupported=false` |
| Auditoria | `ssh readonly read` somente com metadados sanitizados; `ssh readonly refused` com code/status; nenhum comando/saida/credencial |
| Gateway | 1 `ConnectionResetError` benigno de cliente no instante do restart (01:48:18 UTC); 0 erros na janela; `hermes` ativo (logs `ping` OK e chamada real a `ssh_read_host` as 02:55:11 UTC) |

## 7. Correcoes de compatibilidade incorporadas ao consolidado oficial

Commit **`cb51251b`** na linha `consolidation/graficos-implantar-20261217` (e merge em `prep/integracao-main-20261217`):

- `apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`: `NE40`/`NE40E` → `HUAWEI_NE40_V800` com `OPTICAL_TRANSCEIVERS` **422 fail-closed** (comandos classicos V800: `display arp all`, `display cpu-usage`, `display memory-usage`, `display ip routing-table`); `S5732` → `HUAWEI_S_V200`.
- `ssh-readonly-policy.test.ts`: casos NE40/NE40E e S5732; **180/180** testes de politica e **407/407** na suite SSH (`src/infrastructure/ssh` + `ssh-readonly-routes.test.ts`).
- **Diferenca temporaria:** o backport publicado na VNT ainda permite `OPTICAL_TRANSCEIVERS` em NE40 (retorna 200 parcial com "Unrecognized command"); nao e contabilizado como sucesso e sera alinhado ao 422 do consolidado na convergencia definitiva da VNT.

## 8. Backup, rollback e preservacao

- **Backup da publicacao:** `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z` (drop-ins, gateway v3/codigo/config, releases anteriores, catalogos, hashes, `README-rollback.txt`, `homologacao/`). Sem dump de banco (sem migration/schema).
- **Rollback independente:** `rollback-vnt-ssh-readonly.sh <backup>` (restaura drop-ins, gateway v3/codigo/config, remove `mcp-operator.env`, desabilita `svc-mcp-operator`, reinicia API/MCP/gateway e confirma hashes/versao/33 ferramentas no tunel). **Nao foi necessario acionar rollback apos a publicacao**; o auto-rollback da tentativa abortada (§3.1) foi validado na pratica.
- **Preservado:** release anterior da API e do MCP intactas; historico e 13.136 linhas dinamicas legadas intactos; `n_tup_del=0`; Web responsiva, mapas, dashboards, tuneis, credenciais, `admin`/`noc` e 4 MikroTik sem SSH preservados.
- **Releases da tentativa abortada** (`vnt-ssh-readonly-20261222T014732Z`, `mcp-ssh-readonly-20261222T014732Z`) e backup correspondente permanecem para auditoria; limpeza e etapa separada.

## 9. GO/NO-GO por equipamento e operacao (VNT)

| Alvo | Parecer | Observacao |
| --- | --- | --- |
| NE8000 BGP-01 / BNG-MPLS-01 | **GO** para VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, INTERFACE_DETAIL, LLDP (quando habilitado no equipamento) e ROUTING_TABLE com prefixo | `OPTICAL_TRANSCEIVERS` **NO-GO/422** (nao suportada); ROUTING_TABLE sem prefixo estoura 20 s — usar `prefix` |
| NE40E-M2K-B (NE40 BGP-01 / BNG-01) | **GO** para VERSION, SYSTEM_RESOURCES, INTERFACES_STATUS, BGP_PEERS, MPLS_LDP, MPLS_LSP, ROUTING_TABLE com prefixo, INTERFACE_DETAIL e LLDP (quando habilitado) | `OPTICAL_TRANSCEIVERS` **NO-GO/nao suportada** (parcial na VNT; 422 no consolidado); ROUTING_TABLE sem prefixo estoura 20 s |
| S5732 SPA-SJO-5732-MPLS-01 | **GO 10/10** | Inclui OPTICAL_TRANSCEIVERS real; LLDP OK |
| S5732 CBF-VNV-5732-MPLS-01 | **NO-GO** (autenticacao SSH do equipamento) | `VERSION` 502 `SSH_AUTH_FAILED`; nenhuma credencial alterada |
| S5700 RIO-BAR-5700-AGG-01 | **NO-GO** (transporte SSH do equipamento) | `VERSION` 502 `SSH_READ_FAILED`; nao homologado |
| 4 MikroTik | **NO-GO por desenho** | SSH desligado; `VERSION` 409 `SSH_DISABLED`; nao habilitar |
| Hermes VNT | **GO — 34 ferramentas** | `tools/list` OK e `ssh_read_host` real OK; `openai-tunel` 33 sem SSH |
| Gateway/limites/auditoria | **GO** | v4, `ssh_limits`, bloqueio de administrativas/dev, logs sanitizados |

## 10. Pendencias e proximos passos

1. **Convergencia VNT:** incorporar `cb51251b` (NE40E/S5732) ao alvo consolidado; o backport SSH atual sera substituido pelo codigo consolidado (NE40 `OPTICAL` passara a 422).
2. **ROUTING_TABLE sem prefixo** em roteadores com tabela cheia continua sujeito ao timeout de 20 s; documentado o uso de `prefix` (funciona em <1,2 s). Avaliar em etapa propria se o consolidado deve expor orientacao/limite especifico.
3. **NE40 `OPTICAL_TRANSCEIVERS`:** CLI nao suportada no V800R011; dados opticos seguem via SNMP (perfil `huawei-ne40`).
4. **S5732 CBF-VNV / S5700 RIO-BAR:** falhas de SSH preexistentes nos equipamentos; nao alterados.
5. **ITOP:** preparacao retomada conforme [PLANO_PUBLICACAO_ITOP.md](./PLANO_PUBLICACAO_ITOP.md) (Gate 1 offline; nada publicado na ITOP; NE40E/S5732 agora com evidencia VNT para o catalogo).
6. **Limpeza:** remover `/tmp/vnt-ssh-readonly-stage` e artefatos temporarios; manter backup/releases da tentativa abortada para auditoria ate decisao propria.

## 11. Comandos e artefatos de referencia

- Patch API: `deploy/vnt-backport-ssh-readonly/vnt-ssh-readonly-backport.patch` (SHA `0041a65e…7e2`); MCP patch: `patch-ssh-readonly.cjs` (SHA `4466dbf4…c2d1`); gateway: `mcp_gateway.py` (SHA `74bda933…0c6f`).
- Scripts: `publish-vnt-ssh-readonly.sh` (SHA `dd1a8a89…8fcb`), `rollback-vnt-ssh-readonly.sh`, `homologate-vnt-ssh-readonly.sh`, `apply-gateway-v4-vnt.py`, `validate-candidate.sh`, `test-harness.ts`.
- Evidencias VNT: `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-20261222T014810Z/` (`homologacao/` com matriz, `janela-60min-resumo.json`, `monitor.jsonl`, `seguranca-e-compatibilidade-20261222.json`, `hermes-endpoint-20261222.txt`); copia em `session-state/.../files/vnt-ssh-readonly-publicacao-20261222/`.
- Commits: `efae4ac3` (preparacao), `cb51251b` (compatibilidade NE40E/S5732), `cb469915` (correcao dos scripts), merges `35593cae`/`70d6c509` em `prep/integracao-main-20261217`; `main` preservada em `79d6ec16`; checkout protegido com as 115 alteracoes preservadas.
