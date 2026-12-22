# VNT — backport do SSH READ-ONLY (ssh_read_host) sem migrations

**Data:** 2026-12-22  
**Status:** **PREPARAÇÃO HISTÓRICA — BACKPORT PUBLICADO E HOMOLOGADO EM 2026-12-22 01:48 UTC**; resultados reais em [PUBLICACAO_SSH_READONLY_VNT_20261222.md](./PUBLICACAO_SSH_READONLY_VNT_20261222.md). Este documento registra a viabilidade e o desenho aprovados antes da publicação. **Resultado real:** NE40 `OPTICAL_TRANSCEIVERS` nao suportada (200 parcial na VNT; 422 no consolidado `cb51251b`), S5732 10/10 OK, ROUTING_TABLE sem prefixo com timeout em rota cheia (prefixo OK).  
**Escopo:** VNT exclusivamente. IMPLANTAR, ITOP e SPEEDYWAY não são alteradas. A preparação da ITOP segue o [PLANO_PUBLICACAO_ITOP.md](./PLANO_PUBLICACAO_ITOP.md) sem mudanças.  
**Contexto:** [PLANO_CONVERGENCIA_VNT_20261222.md](./PLANO_CONVERGENCIA_VNT_20261222.md), [DIAGNOSTICO_VNT_SSH_READONLY_20261221.md](./DIAGNOSTICO_VNT_SSH_READONLY_20261221.md), [PUBLICACAO_PPPOE_VNT_20261221.md](./PUBLICACAO_PPPOE_VNT_20261221.md).  
**Artefatos:** [deploy/vnt-backport-ssh-readonly/](../deploy/vnt-backport-ssh-readonly/README.md).

## 1. Resumo executivo

O backport é **viável (GO condicionado à autorização explícita)** e **não depende de nenhuma das 22 migrations pendentes**:

- **API:** adiciona `POST /api/hosts/:hostId/ssh/read` sobre o código consolidado oficial, sem alterar schema. O patch são 6 arquivos (5 novos + `routes.ts`) contra a fonte da release ativa.
- **MCP principal:** patch cirúrgico no bundle ativo `server.js` adiciona `ssh_read_host` sem tocar nas ferramentas existentes: **33 → 34** no `server.js`; com engenharia (23) e VSI (8), o `tools/list` real vai de **64 → 65**.
- **Gateway:** código v4 consolidado (SHA-256 `74bda933…`) + `gateway.json` com perfil `ssh_readonly` e `ssh_limits`; o cliente `hermes` passa a `profiles: ["diagnostico","ssh_readonly"]`: **33 → 34** ferramentas. `openai-tunel` continua com 33, `chatgpt-transicao` continua desativado e os hashes dos tokens são preservados.
- **Conta de serviço:** cria `svc-mcp-operator` (papel `OPERATOR`) e `/etc/netvision/mcp-operator.env` (`0600 root`), sobrepondo as credenciais administrativas do `.env` apenas no MCP. `Administrador` e `Operador Noc` não são alterados.
- **Sem alterações em equipamentos, SSH de MikroTik, histórico, banco ou outras operadoras.** Não há migration, `DELETE`, `DROP`, `TRUNCATE` ou `VACUUM FULL`.
- **Publicação e homologação reais ainda não ocorreram.** Após autorização, a publicação é feita por script com backup verificável, rollback independente e pós-verificação 65/34/33; a homologação Huawei é feita por script somente leitura.

A validação offline reproduziu **byte a byte** a release ativa da VNT a partir da fonte + patch PPPoE (`e2f3867a…b74019`) e gerou o bundle candidato determinístico `8d2c7354…7da7b9` (1.787.459 B), com exatamente **+1 rota** (`/api/hosts/:hostId/ssh/read`) e nenhuma removida. Todos os testes offline passaram (15/15 do harness de política/serviço/rota; MCP 33→34; gateway v4 com Hermes 34 e túnel 33; rejeição de ferramenta bloqueada e de limite inválido).

## 2. Estado real da VNT verificado (2026-12-22 01:41 UTC)

| Item | Estado |
| --- | --- |
| API ativa | `/opt/GMJ-NetVision-releases/vnt-pppoe-20261221T225530Z/dist/server.cjs`, SHA-256 `e2f3867a…b74019`; PID 584506; `/health` 200 |
| MCP ativo | `/opt/GMJ-NetVision-releases/mcp-pppoe-online-20261213/dist/server.js`, SHA-256 `53d6c940…cb1b4f`; PID 584508; **64 ferramentas** (33 `server.js` + 23 engenharia + 8 VSI); sem `ssh_read_host` |
| Gateway | v3 (`/healthz` `version: "3"`), PID 456786, código SHA-256 `122e6e73…6b1a6e`; perfis `leitura` 8 e `diagnostico` 33; `hermes` = 33; `openai-tunel` = 33; `chatgpt-transicao` desativado; sem `ssh_limits` |
| Banco | PostgreSQL, **33 GB**, **35 migrations aplicadas**, nenhuma migration nova necessária para este backport |
| Usuários | `admin` (ADMIN) e `noc` (VIEWER) ativos; o MCP usa atualmente `admin` via `/opt/GMJ-NetVision/.env` |
| Recursos | RAM disponível 4,5 GB; disco 39 GB livres em `/opt` |
| Web/túnel | Web responsiva 3000/80 = 200; gateway escuta 3344 (túnel OpenAI) e 3345 (WireGuard Hermes via `10.253.103.2:3345`) |
| Drop-ins | API termina em `…-pppoe-exclusao.conf`; MCP termina em `…-pppoe-online.conf` (`NETVISION_OPERATOR=VNT`, `PPPOE_FRESHNESS_WINDOW_SECONDS=600`) |

Equipamentos (leitura do inventário/`DeviceSourceHealth`):

| Host | Fabricante/modelo | SSH habilitado | Saúde SSH |
| --- | --- | --- | --- |
| RTR-CBF-JDM-NE8000-BGP-01 | Huawei NE8000 | sim | CONNECTED |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 | Huawei NE8000 | sim | CONNECTED |
| RTR-CBF-VNV-NE40-BGP-01 | Huawei NE40 | sim | CONNECTED |
| RTR-CBF-VNV-NE40-BNG-01 | Huawei NE40 | sim | CONNECTED |
| SW-SPA-SJO-5732-MPLS-01 | Huawei S5732 | sim | CONNECTED |
| SW-CBF-VNV-5732-MPLS-01 | Huawei S5732 | sim | FAILED |
| SW-RIO-BAR-5700-AGG-01 | Huawei S5700 | sim | FAILED |
| RTR-CBF-ESC-CCR1016-NOC-01, RTR-CBF-JDM-CCR1072-CGNAT-01, RTR-CBF-VNV-CCR1036-DED-01, RTR-RIO-BAR-CCR1036-BNG-01 | MikroTik RB1016/CCR1072/CCR1036 | não | DISABLED |

## 3. Desenho do backport

### 3.1 API (patch `vnt-ssh-readonly-backport.patch`)

Arquivos contra a fonte ativa (`vnt-backport-src.tar.gz` + patch PPPoE `59daeb0c`/`dc80465b`):

- `src/ssh-readonly-routes.ts` (novo): `POST /api/hosts/:hostId/ssh/read`, body estrito `{ operation: enum(17), params?: { interfaceName?, target?, prefix?, count?, maxHops?, lines? } }`; `Cache-Control: no-store`; RBAC `ADMIN`/`OPERATOR` (VIEWER → 403, sessão ausente → 401); erros 400/404/409/422/429/502 com códigos estáveis.
- `src/infrastructure/ssh/ssh-readonly-policy.ts` (novo): catálogo de 17 operações; allowlist positiva + deny de escrita/metacaracteres; validação regex de parâmetros; limites (`count` 1–5, `maxHops` 1–30, `lines` 1–200, comando ≤ 512); nenhum texto livre vira comando.
- `src/infrastructure/ssh/ssh-readonly-service.ts` (novo): usa `HostRepository.getHost`/`getDecryptedSshCredentials`/`updateSourceHealth`, `SshClientImpl` já existente na VNT; concorrência máxima **2** (`429 SSH_READ_BUSY`), timeout 20 s (PING/TRACEROUTE 45 s), saída limitada a 32 KiB/seção e 64 KiB/total, redação de segredos, log sanitizado `ssh readonly read`/`ssh readonly refused`.
- `src/infrastructure/bgp/bgp-vendor.ts` (novo, helper oficial): classificação de fabricante/plataforma fail-closed (Huawei VRP × Junos × não suportado; OLT e modelo contraditório recusados).
- `src/infrastructure/ssh/ssh-driver-select.ts` (novo, recorte mínimo): apenas `isJuniperVendor`/`isMikroTikVendor`, porque a VNT não tem o driver Junos de descoberta; mesma semântica do arquivo consolidado.
- `src/routes.ts` (modificado, 6 linhas): importa `registerSshReadonlyRoutes`/`SshReadonlyService` e registra com `currentUser: (request) => auth.userForToken(request.cookies.netvision_session)` logo após `registerHostRoutes`.

**Ajuste VNT-específico no catálogo de plataformas** (para incorporar ao consolidado na convergência):

- `NE8000` continua `HUAWEI_NE8000_V800`; `OPTICAL_TRANSCEIVERS` retorna **422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`** (evidência de campo de que `display transceiver …` não existe no NE8000 V800R022).
- `NE40`/`NE40E` passa a `HUAWEI_NE40_V800` (antes caía em `NE8000_V800` e bloquearia óptica indevidamente). A VNT tem evidência de CLI/SNMP óptico no NE40E-M2K-B V800R011C10SPC100 (`perfil huawei-ne40`); `OPTICAL_TRANSCEIVERS` fica permitido (`display transceiver verbose` / `display transceiver diagnosis interface`).
- `S5732` entra em `HUAWEI_S_V200` (V200R022C00SPC500), junto de S6730/S6720/S5730/S5735/S5720; comandos clássicos V200 (`display arp all`, `display memory-usage`, `display transceiver diagnosis interface`).
- `S5700` permanece `HUAWEI_GENERIC`; SSH atual em `FAILED`, sem homologação declarada.
- Nenhuma OID ou sessão nova é inventada; o backport não interfere na coleta PPPoE agregada nem no classificador de interfaces dinâmicas (marcadores preservados no bundle).

### 3.2 MCP (`patch-ssh-readonly.cjs`)

- Patch idempotente aplicado sobre o bundle ativo `server.js`; injeta helpers e `server.registerTool("ssh_read_host", …)` antes do `return server`.
- Schema `.strict()` com `hostId`, `operation` (enum fechado de 17) e parâmetros tipados; **não existe campo `command`**; chamada à API com timeout de 90 s.
- Resultado: `server.js` **33 → 34**; total do MCP **64 → 65** (23 ferramentas de engenharia e 8 VSI preservadas; nenhuma removida/renomeada). O patch só é aplicado em uma cópia/release nova; o release ativo não é editado.

### 3.3 Gateway v4 (`mcp_gateway.py` + `apply-gateway-v4-vnt.py`)

- Código oficial v4 (SHA-256 `74bda933…0c6f`, `VERSION=4`), com multi-perfil, `ssh_limits`, `BLOCKED` ampliado e auditoria por requisição.
- Configuração preserva integralmente `listeners`, `token_sha256`, `openai-tunel` (33), `chatgpt-transicao` (desativado) e `leitura`/`diagnostico` atuais; adiciona:
  - `profiles.ssh_readonly = ["ssh_read_host","list_hosts","get_host"]` (mesmo perfil da IMPLANTAR);
  - `ssh_limits` homologados (6/min por usuário+host, rajada 2, 20/min e 40/h por usuário, concorrência 2, 2 por host, PING/TRACEROUTE 1/min);
  - `hermes`: `profile: "diagnostico"` → `profiles: ["diagnostico","ssh_readonly"]` → união **34**.
- Nenhuma ferramenta administrativa/de desenvolvimento/escrita pode entrar em perfil (`BLOCKED`); `tools/list` do gateway só devolve o que o perfil autoriza e o upstream expõe.

### 3.4 Conta de serviço `OPERATOR`

- Criação via API admin local (`POST /api/users`) de `svc-mcp-operator` (`OPERATOR`, ativo, senha aleatória) — ou redefinição de senha se já existir com papel `OPERATOR`; papel diferente aborta.
- `/etc/netvision/mcp-operator.env` (`0600 root`) com `NETVISION_MCP_USERNAME/PASSWORD`; drop-in `EnvironmentFile=` no `netvision-mcp.service` sobrepõe o `.env` base apenas para o MCP (mesmo padrão homologado na IMPLANTAR).
- `admin` e `noc` não são alterados. A conta OPERATOR cobre as 33 ferramentas de leitura e `ssh_read_host`; ferramentas administrativas continuam bloqueadas no gateway e passam a receber 403 se chamadas direto no MCP.

### 3.5 Dependências de migrations

**Nenhuma.** O endpoint, o serviço, a rota, o MCP patch, o gateway v4 e a conta de serviço usam apenas tabelas/colunas e métodos já existentes na VNT (35 migrations aplicadas). As 22 migrations pendentes continuam pendentes e intocadas.

## 4. Validação offline executada

| Verificação | Resultado |
| --- | --- |
| Fonte ativa reconstruída (tar + patch PPPoE) compilada com esbuild 0.28.2, entrada relativa, Node 24 | SHA-256 `e2f3867ae3a1287c229a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019` — **idêntico à release ativa da VNT** |
| Bundle candidato (mesma fonte + patch SSH) | 1.787.459 B; SHA-256 `8d2c7354cdda71045614e1df0485cccef9972bcc2188e1230ba0a80ecd7da7b9`; `node --check` OK |
| Rotas | baseline 120 / candidato 121 (contagem única por regex); **+1** exatamente `/api/hosts/:hostId/ssh/read`; 0 removidas |
| Marcadores preservados | `executeExec`, `system identity print`, `ssh readonly read`, `SSH_READ_REQUEST_INVALID`, `isDynamicPppoeSessionInterface`, `isHuaweiVrpDevice`, `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` |
| Patch MCP sobre o `server.js` ativo | `registerTool` 33 → 34; `ssh_read_host` presente; 33 nomes anteriores preservados; idempotente; `node --check` OK; SHA-256 `5f2e60cd519beed5fbbc92dd0506e1f86f7bdf59f09e54705adcdb8b02f5fe84` |
| Harness offline (política/serviço/rota/fastify) | **15/15** testes: plataformas VNT (NE8000/NE40/S5732/S5700/S6750), vendor fail-closed, 17 operações, óptica NE8000 422, NE40/S5732 permitidas, MikroTik/VSI, rejeição de escrita/metacaracteres/injeção, templates fixos, SSH desabilitado/credencial/host/vendor, 502 sanitizado, redação/truncamento 32 KiB, concorrência 2→429, RBAC 401/403/400/404/422/429, `no-store` |
| Gateway v4 – dry-run e apply em cópia | `hermes_tools=34`, `hermes_has_ssh=True`, `openai-tunel_tools=33`, `openai-tunel_has_ssh=False`; perfil com ferramenta bloqueada recusado; `ssh_limits` fora de faixa recusado; token preservado; idempotente |
| Sintaxe | `bash -n` OK nos 4 scripts; `py_compile` OK no gateway, no migrador e nos blocos Python embutidos |

Reprodução local:

```bash
deploy/vnt-backport-ssh-readonly/validate-candidate.sh \
  <vnt-backport-src.tar.gz> <pppoe.patch> deploy/vnt-backport-ssh-readonly/vnt-ssh-readonly-backport.patch \
  <esbuild> deploy/vnt-backport-ssh-readonly/patch-ssh-readonly.cjs \
  <mcp-server.js> deploy/vnt-backport-ssh-readonly/test-harness.ts <node_modules>
```

## 5. Matriz de homologação real (após autorização e publicação)

A homologação é **somente leitura** (`homologate-vnt-ssh-readonly.sh`), via MCP upstream como o usuário do gateway, com a conta OPERATOR; não habilita SSH, não altera equipamentos e não desconecta sessões. Nenhum comando foi executado nos equipamentos nesta etapa.

| Host/modelo | Operações gerais (`VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `LLDP_NEIGHBORS`) | `OPTICAL_TRANSCEIVERS` | Observação |
| --- | --- | --- | --- |
| RTR-CBF-JDM-NE8000-BGP-01 (NE8000, V800R022, CONNECTED) | executar e registrar ok/parcial por seção | esperado **422** `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` | óptica indisponível no NE8000 V800R022; 422 explícito não é falha |
| RTR-CBF-JDM-NE8000-BNG-MPLS-01 (NE8000, CONNECTED) | idem | esperado 422 | MPLS LDP/LSP tendem a responder; registrar seção |
| RTR-CBF-VNV-NE40-BGP-01 (NE40E-M2K-B V800R011, CONNECTED) | executar | permitido (`display transceiver verbose`; diagnosis com interface) | evidência de óptica CLI/SNMP no perfil `huawei-ne40` |
| RTR-CBF-VNV-NE40-BNG-01 (NE40, CONNECTED) | executar | permitido | saúde SSH pode oscilar; registrar estado no momento |
| SW-SPA-SJO-5732-MPLS-01 (S5732 V200R022, CONNECTED) | executar | permitido (validar CLI real) | comandos V200 clássicos; MPLS/BGP podem ser parciais/ausentes |
| SW-CBF-VNV-5732-MPLS-01 (S5732, FAILED) | apenas `VERSION` → esperado 502 | não executar | bloqueio de autenticação do equipamento; não alterar credenciais |
| SW-RIO-BAR-5700-AGG-01 (S5700 V200R008, FAILED) | apenas `VERSION` → esperado 502 | não executar | não homologado; SSH em falha de transporte |
| 4 MikroTik (SSH DISABLED) | apenas `VERSION` → esperado 409 `SSH_DISABLED` | não suportado | **não habilitar SSH** |

Critérios: todas as chamadas aos hosts CONNECTED devem retornar 200 com seções coerentes (ou 422 explícito de plataforma); 502/409 nos hosts sem saúde/SSH são registrados como bloqueio do equipamento, não como sucesso; nenhum 500/erro de transporte inesperado; `ssh_read_host` deve constar em `tools/list` (65 no MCP; 34 para o Hermes; 33 no túnel preservado); nenhuma ferramenta removida; nenhum acesso a ferramenta administrativa.

## 6. Backup, publicação e rollback

Detalhes operacionais em [deploy/vnt-backport-ssh-readonly/README.md](../deploy/vnt-backport-ssh-readonly/README.md). Resumo:

- **Backup leve** em `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-<TS>` (`0750 root`): drop-ins da API/MCP/gateway, `mcp_gateway.py` v3, `gateway.json` v3 (`0600`), `dist` do MCP e `server.cjs`/`BUILD.json` da API anterior, catálogo de ferramentas MCP/gateway pré-publicação, hashes e estados systemd. **Sem dump de banco** (não há migration nem alteração de schema); sem cópia do `.env`.
- **Publicação** (`publish-vnt-ssh-readonly.sh --confirm --stage <dir>`): valida hashes/versões/recursos, cria backup, cria releases novas (`/opt/GMJ-NetVision-releases/vnt-ssh-readonly-<TS>` e `mcp-ssh-readonly-<TS>` com `node_modules` compartilhado, sem alterar inodes das releases ativas), cria a conta OPERATOR, instala drop-ins com mais `z` (novos sobrepõem os atuais), instala gateway v4 + migra a config, `daemon-reload` e restart API → MCP → gateway. Pós-verifica: `/health` 200, MCP 65 com `ssh_read_host` e nenhuma ferramenta perdida, túnel 33 inalterado, gateway `/healthz` v4, conta OPERATOR acessa a rota (404 `HOST_NOT_FOUND` em host de sonda), hashes das releases antigas intactos. Falha após início das alterações dispara rollback automático (salvo `--no-auto-rollback`).
- **Rollback** (`rollback-vnt-ssh-readonly.sh <backup>`): restaura diretórios de drop-ins prévios, gateway v3 (código + config), remove `/etc/netvision/mcp-operator.env`, desabilita `svc-mcp-operator` (não apaga o usuário), reinicia API → MCP → gateway e confirma versão 3, hashes anteriores e 33 ferramentas no túnel. Releases novas permanecem para auditoria; limpeza é etapa separada.
- **Não fazer:** migrations, `DELETE`/`DROP`/`TRUNCATE`/`VACUUM FULL`, limpeza de histórico, alteração de equipamentos/credenciais/config SNMP, habilitação de SSH em MikroTik, alteração de Web/túneis/AION/Hermes/outras operadoras.

## 7. Riscos, limitações e pendências

1. **Token do Hermes:** o `gateway.json` guarda apenas o SHA-256; não há plaintext para chamada automatizada como `hermes`. A autorização de 34 ferramentas e o bloqueio de `ssh_read_host` para o túnel são validados offline com o código v4 e, em produção, por `clientes listar`, validação da config e pelo próprio Hermes ao reconectar (logs do gateway). O túnel (`openai-tunel`) é testado de ponta a ponta com o token local.
2. **Óptica em S5732/NE40:** os comandos vêm do catálogo consolidado e do uso SSH já existente na VNT (`display transceiver verbose`/`diagnosis`); a confirmação real é feita na homologação pós-publicação. Se um modelo retornar erro de CLI, a seção é reportada como parcial e o modelo fica NO-GO para óptica até revisão — sem inventar suporte.
3. **NE8000:** óptica permanece bloqueada (422) por evidência de campo; não alterar para “forçar” comando.
4. **S5700 antigo:** SSH em `FAILED` e sem homologação; não é liberado como suportado nesta etapa.
5. **Backport temporário:** o ajuste de plataforma (`HUAWEI_NE40_V800`, `S5732` em `HUAWEI_S_V200`) deve ser incorporado ao catálogo consolidado oficial na convergência para que a futura release não regrida a óptica do NE40/S5732.
6. **Privilégio do MCP:** ao trocar o MCP de `admin` para `OPERATOR`, ferramentas administrativas/de desenvolvimento deixam de funcionar se chamadas direto no MCP (continuam bloqueadas pelo gateway). Isso é desejado; validar as 33 ferramentas de leitura + `ssh_read_host` na janela.
7. **Sem impactos em PPPoE/memória:** o backport não altera o coletor PPPoE, o classificador de interfaces dinâmicas nem o poller SNMP; a release anterior e o histórico permanecem intactos. A janela de restart tem impacto breve de memória (processo novo) que não deve ser confundido com regressão/ganho permanente.

## 8. GO/NO-GO

**GO condicionado para a publicação controlada do backport SSH READ-ONLY na VNT, somente após autorização explícita.**

- **Pré-requisitos atendidos:** viabilidade técnica confirmada; zero dependência das 22 migrations; artefatos com hashes verificados; testes offline completos; backup e rollback independentes preparados; nenhum equipamento ou outra operadora alterado.
- **Pendências obrigatórias pós-publicação:** confirmar `tools/list` real (65/34/33), homologar matriz Huawei (tabela §5) e validar que o Hermes reconectado enxerga 34 ferramentas e executa `ssh_read_host` somente leitura.
- **Não publicar** antes de autorização; não executar migrations; não apagar histórico; não alterar a `main` nem o checkout protegido de `C:\projetos\GMJ-NetVision`.
