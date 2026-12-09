# Relatório — MCP de Engenharia no NetVision SPEEDYWAY

**Data:** 08/12/2026 · **Escopo:** instalar o MCP de engenharia do GMJ-NetVision no NetVision SPEEDYWAY,
expor somente pelo WireGuard existente e homologar com dados reais.
**Estado:** **CONCLUÍDO — endpoint `http://10.253.101.2:3345/mcp` funcional e autenticado.**

---

## 1. Identificação da implementação (comparação antes da escolha)

O repositório `c:\projetos\GMJ-NetVision\tools\mcp-netvision` tem **31 ferramentas administrativas**
(`prisma_migrate_deploy`, `repo_write_file`, `apply_lldp_topology`, `set_bgp_monitoring`,
`run_build/lint/tests`, `service_logs`, `test_host_snmp`, `poll_host`, `discover_*`, `repo_*`).
**Não é a versão correta** para o agente HERMES — não foi instalada.

Levantamento na `netvision-implantar` (`45.163.144.8:2222`, somente leitura):

| Componente | Caminho | Observação |
|---|---|---|
| MCP principal | `/opt/netvision-mcp/releases/mcp-a8d9038` | 32 ferramentas base + módulo `engineering-tools.js` |
| **Módulo de engenharia** | `.../dist/engineering-tools.js` | **20 ferramentas** de engenharia (MPLS, VSI, óptica, alarmes, LLDP, mapas) |
| Gateway | `/opt/netvision-mcp-readonly/mcp_gateway.py` (**v3**) | Bearer token + *profiles* + denylist rígida `BLOCKED` |
| Proteção do motor | `/usr/local/lib/netvision/proteger-3335.sh` | iptables `owner --uid-owner` |
| Exposição | `netvision-hermes-proxy.socket` | `ListenStream` no IP do WG + `BindToDevice` |
| MCP VSI dedicado | `/opt/netvision-mcp-vsi` (`:3343`) | Instância separada, token próprio — **não replicado** (escopo diferente) |

**Escolha:** replicar a arquitetura homologada `mcp-a8d9038` + gateway v3. O binário transferido é
idêntico ao em produção na IMPLANTAR (mesmo release, sem alteração de código).

### Compatibilidade verificada com a API da SPEEDYWAY

| Verificação | Resultado |
|---|---|
| `/health`, `/api/hosts`, `/api/hosts/:id/interfaces` | OK |
| `/api/hosts/:id/mpls`, `/mpls/vsis`, `/mpls/events` | OK |
| `/api/interfaces/:id/metrics`, `/optical-history` | OK |
| `/api/alarms`, `/alarms/history`, `/api/maps`, `/api/bgp` | OK |
| `/api/operational-occurrences` | OK |
| `/api/interfaces/search` | OK (exige `q` ≥ 2 caracteres) |
| **`/api/interfaces/:id/history-range`** | **404 — não existe nesta versão da API** |

Consequência: a ferramenta `get_interface_metrics_range` (histórico 30/90/180/365 dias) foi **removida do
allowlist** por não ter endpoint correspondente. Nenhum componente da API foi atualizado ou modificado.

---

## 2. Versão instalada

| Item | Valor |
|---|---|
| MCP | **`mcp-a8d9038`** (`package.json` 0.1.0) — release homologado da IMPLANTAR |
| Node | v22.23.4 (SPEEDYWAY) — build validado também em v24 |
| Gateway | `mcp_gateway.py` **v3** (Python 3.14.4) |
| Destino | `/opt/netvision-mcp/releases/mcp-a8d9038` e `/opt/netvision-mcp-readonly` |

---

## 3. Ferramentas autorizadas — **29**

Perfil `diagnostico` (allowlist no gateway). Nenhuma ferramenta de escrita, execução ou SSH.

| Domínio | Ferramentas |
|---|---|
| **Inventário / host** (4) | `list_hosts`, `get_host`, `service_status`, `api_health` |
| **Interfaces / tráfego / óptica** (7) | `list_interfaces`, `get_interface`, `get_interface_metrics`, `get_interface_counters`, `get_interface_optical_history`, `search_interfaces`, `list_interface_error_events` |
| **BGP** (4) | `list_bgp_peers`, `get_bgp_peer`, `get_bgp_peer_history`, `get_bgp_summary` |
| **MPLS / VSI / pseudowires** (6) | `get_host_mpls`, `list_host_vsis`, `get_host_vsi`, `list_host_pseudowires`, `get_host_pseudowire`, `list_host_mpls_events` |
| **Topologia / mapas / LLDP** (5) | `list_maps`, `get_map`, `list_map_nodes`, `list_map_links`, `list_lldp_neighbors` |
| **Alarmes** (3) | `list_active_alarms`, `get_alarm`, `list_alarm_history` |

Perfil adicional `leitura` (8 ferramentas) disponível para um cliente ainda mais restrito.

**Bloqueio de ferramentas administrativas:** dupla camada — o gateway tem a denylist rígida `BLOCKED`
embutida no código (`repo_*`, `run_*`, `prisma_migrate_deploy`, `service_logs`, `test_host_snmp`,
`poll_host`, `discover_*`, `apply_lldp_topology`, `set_bgp_monitoring`, `get_interface_brief_ssh`,
`list_vsi`/`diagnose_vsi` etc.) **e** o *profile* do cliente. Liberar qualquer uma exige alterar o código.

---

## 4. Arquitetura instalada

```
HERMES 10.253.101.1
   │  WireGuard (UDP 51821, túnel já homologado)
   ▼
SPEEDYWAY 10.253.101.2:3345   netvision-hermes-proxy.socket (BindToDevice=wg-hermes)
   │  systemd-socket-proxyd
   ▼
127.0.0.1:3345                mcp_gateway.py  (Bearer token + allowlist + rate limit)
   │  (só o usuário netvision-mcp-gw alcança a porta seguinte)
   ▼
127.0.0.1:3335                MCP mcp-a8d9038 (usuário netvision-mcp, localhost apenas)
   ▼
127.0.0.1:3333                API NetVision existente (inalterada)
```

| Unidade | Função | Estado |
|---|---|---|
| `netvision-mcp.service` | motor MCP em `127.0.0.1:3335` | enabled / active |
| `netvision-mcp-gateway.service` | gateway em `127.0.0.1:3345` | enabled / active |
| `netvision-hermes-proxy.socket` | `10.253.101.2:3345` + `BindToDevice=wg-hermes` (`PartOf=wg-hermes`) | enabled / active |
| `netvision-hermes-proxy.service` | `systemd-socket-proxyd` | static / active |
| `netvision-mcp3335-fw.service` | iptables `owner --uid-owner` na 3335 | enabled / active |

**Firewall da interface `wg-hermes`** (ordem final):
`ACCEPT TCP/3345 de 10.253.101.1` → `ACCEPT ICMP do peer` → `DROP` → `FORWARD DROP`.
Persistido em `/usr/local/sbin/nv-wg-hermes-up` e no `PostUp`/`PostDown` de `wg-hermes.conf`.

**Alteração no HERMES:** liberado apenas o tráfego de retorno do MCP
(`-s 10.253.101.2 -d 10.253.101.1 -i wg-speedyway -p tcp --sport 3345 -m conntrack --ctstate ESTABLISHED -j ACCEPT`),
aplicado a quente e persistido em `/etc/wireguard/wg-speedyway.conf`. Nada mais foi alterado.

---

## 5. Endpoint privado

```
http://10.253.101.2:3345/mcp
```

- Transporte: **HTTP/SSE** (Streamable HTTP), caminho `/mcp`.
- Autenticação: **Bearer token** (obrigatório).
- Nunca publicado na Internet: o socket só existe no IP privado do WireGuard, com `BindToDevice`.
- Nenhuma porta de administração exposta; SSH não é liberado em nenhuma direção.

---

## 6. Resultado dos testes

| Teste | Resultado |
|---|---|
| MCP saudável (`initialize` / `tools/list`) | **OK** |
| Acesso **sem token** | **401** |
| Acesso com **token inválido** | **401** |
| Acesso com **token válido** (a partir do HERMES, pelo WireGuard) | **200** |
| `tools/list` — quantidade exposta | **29** (exatamente o allowlist) |
| `repo_write_file` (escrita) | **bloqueada** — "ferramenta nao autorizada para este cliente" |
| `prisma_migrate_deploy` (migração) | **bloqueada** |
| Motor MCP alcançável por outro usuário (inclusive root) | **bloqueado** (`owner --uid-owner`) |
| Inventário real | **10 hosts** — BORDA-VIANET-NOVA-LIMA, CCR-FIREWALL, SW_CORE_JUST, SW_CORE_OP_01, SW_CORE_SC_01, SW-CORE-CONF-01… |
| Interfaces | **694** no host BORDA-VIANET-NOVA-LIMA |
| Contadores / métricas | **OK** (`get_interface_counters`, `get_interface_metrics` — 43 pontos) |
| Óptica | **OK** (`get_interface_optical_history`, unidade dBm) |
| BGP | **OK** — 19 peers, 19 estabelecidos, 0 down, 8.981.459 prefixes recebidos |
| MPLS | **OK** (`get_host_mpls` retorna estado real do polling SNMP) |
| VSI | **OK** (`get_host_vsi` em SW_CORE_JUST → `ACESSO-FIBER-3335`) |
| LLDP / topologia | **OK** — adjacências reais (`40GE0/0/1`) |
| Alarmes | **OK** (`list_active_alarms`, `list_alarm_history`, `get_alarm`) |
| Idempotência (restart gateway/motor) | **OK** — volta sem duplicar regras |
| Resiliência a restart do `wg-hermes` | **OK** — socket reata por `PartOf` |
| IMPLANTAR preservada | **OK** — handshake ativo, `wg-hermes.conf` original intacto, gateway respondendo 401 sem token |
| WireGuard HERMES ↔ SPEEDYWAY | **OK** — handshake ativo, ping 0% de perda |
| Serviços do NetVision SPEEDYWAY | **OK** — nginx, api, web, postgresql, ssh `active`; HTTP 200 |
| API/banco compartilhados | **inalterados** — nenhuma migração, nenhuma atualização |

Observações de cobertura:
- `get_host_pseudowire` não pôde ser exercitada (nenhum pseudowire persistido nos hosts consultados);
  schema e rota validados, mesma família de `get_host_vsi` (testada com dados reais).
- `get_interface_metrics_range` foi removida do allowlist (endpoint inexistente nesta API).

---

## 7. Como obter o token Bearer com segurança

O token **não** é gravado em `gateway.json` — só o SHA-256. O valor em claro existe apenas em:

```
/etc/netvision/mcp-gateway/hermes.token     (root, modo 0600)
```

No próprio servidor, como root:

```bash
ssh -p 3322 guilherme@167.250.0.1     # depois: su -
cat /etc/netvision/mcp-gateway/hermes.token
```

Cole o valor no campo **Authentication → Bearer** do cliente MCP do HERMES. Não envie o token por
chat, e-mail ou issue; não o registre em documentos.

### Rotação e revogação (sem editar o arquivo à mão)

```bash
export MCP_GATEWAY_CONFIG=/etc/netvision/mcp-gateway/gateway.json
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes trocar-token hermes --saida /root/novo.token
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes listar
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes revogar hermes      # desativa
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes reativar hermes
```

Cliente criado: `hermes` · perfil `diagnostico` · 120 req/min · 4 conexões simultâneas.

---

## 8. Configuração no HERMES Web (manual)

| Campo | Valor |
|---|---|
| Name | `netvision-speedyway` |
| Transport | `HTTP/SSE` |
| URL | `http://10.253.101.2:3345/mcp` |
| Authentication | `Bearer` + token do item 7 |

---

## 9. Backup e rollback

Backup criado antes de qualquer alteração:
**`/root/netvision-mcp-backup-20261208-212455/`** (`portas-antes.txt`, `iptables-antes.txt`, `units-antes.txt`).

Rollback completo na SPEEDYWAY:

```bash
for u in netvision-hermes-proxy.service netvision-hermes-proxy.socket \
         netvision-mcp-gateway.service netvision-mcp.service netvision-mcp3335-fw.service; do
  systemctl disable --now "$u"
done
rm -f /etc/systemd/system/netvision-mcp*.service /etc/systemd/system/netvision-hermes-proxy.*
rm -f /usr/local/lib/netvision/proteger-3335.sh
rm -rf /etc/netvision /opt/netvision-mcp /opt/netvision-mcp-readonly
systemctl daemon-reload
# remove a regra TCP/3345 do script e do PostUp do wg-hermes.conf
iptables -D INPUT -i wg-hermes -s 10.253.101.1/32 -d 10.253.101.2/32 -p tcp --dport 3345 -j ACCEPT
```

O túnel WireGuard e os serviços do NetVision **não são afetados** pelo rollback do MCP
(as regras do MCP referenciam apenas `wg-hermes` e a porta 3345).

No HERMES, para reverter a liberação de retorno do MCP: remover a linha `--sport 3345` do
`/etc/wireguard/wg-speedyway.conf` e a regra correspondente com `iptables -D`.

---

## 10. Incidente registrado — timeout no cadastro do HERMES Web

**Sintoma:** `Connecting to MCP server 'netvision-speedyway' timed out after 30s`.

**Causa raiz:** falha de **forwarding no host HERMES**, não no túnel, no token ou no protocolo.

O HERMES Web roda no container Docker `hermes-agent-quhl-hermes-agent-1` (`172.16.0.2`, bridge
`br-fcbf22e7c5d0`), não no host. A cadeia `FORWARD` do HERMES possuía apenas os `DROP` da interface
`wg-speedyway` — as regras `ACCEPT` que existem para `wg-gmj` (IMPLANTAR) nunca foram criadas para
o túnel novo, de modo que o SYN do container era descartado silenciosamente.

| Evidência | Valor |
|---|---|
| WireGuard / rota | handshake ativo, ping 0% de perda |
| TCP/3345 do **host** HERMES | conecta |
| TCP/3345 do **container** | falha (antes) |
| `FORWARD` regra `DROP -o wg-speedyway` | 66 pacotes / 4008 bytes descartados |
| Gateway na SPEEDYWAY durante a tentativa | **0 eventos** — nada chegou |
| Token (`MCP_NETVISION_SPEEDYWAY_API_KEY`) | SHA-256 idêntico ao do cliente `hermes` — **válido** |
| `initialize` com token válido | **200**, `text/event-stream` (Streamable HTTP/SSE) |
| Comparativo IMPLANTAR | container alcança `10.253.100.2:3345` porque tem as regras `ACCEPT` |

**Categorização:** falha de TCP/roteamento (sim) · HTTP/autenticação (não) · protocolo MCP (não) ·
configuração do cliente (não).

**Correção aplicada** (duas regras `FORWARD`, espelhando a IMPLANTAR):

```bash
iptables -I FORWARD 1 -s 172.16.0.2/32 -d 10.253.101.2/32 \
  -i br-fcbf22e7c5d0 -o wg-speedyway -p tcp --dport 3345 \
  -m conntrack --ctstate NEW,ESTABLISHED -j ACCEPT
iptables -I FORWARD 1 -s 10.253.101.2/32 -d 172.16.0.2/32 \
  -i wg-speedyway -o br-fcbf22e7c5d0 -p tcp --sport 3345 \
  -m conntrack --ctstate ESTABLISHED -j ACCEPT
```

Persistidas como `PostUp`/`PostDown` em `/etc/wireguard/wg-speedyway.conf`.
Backup do arquivo: `wg-speedyway.conf.pre-forward` no diretório de backup do HERMES.

**Validação após a correção (executada de dentro do container do HERMES):**

| Teste | Resultado |
|---|---|
| `initialize` | `gmj-netvision-speedyway` v0.7.0 |
| `tools/list` | 29 ferramentas |
| `list_hosts` | 10 hosts (BORDA-VIANET-NOVA-LIMA, CCR-FIREWALL, SW_CORE_JUST…) |
| `get_host_mpls` | dados reais (`supported: false`) |
| `repo_write_file` | **RECUSADO** |
| Contadores `FORWARD` | 46/36 pacotes aceitos |
| Auditoria do gateway | `client: hermes` · `initialize`/`tools/list`/`list_hosts` `OK` · `repo_write_file` `RECUSADO` |
| IMPLANTAR / túnel / serviços | inalterados |

**Confirmação pelo próprio HERMES:** no ciclo de reconciliação seguinte (23:41:37 UTC) o agente conectou
sozinho e o gateway registrou `initialize`, `notifications/initialized` e `tools/list` do cliente `hermes`.
O log de erros do agente tem 3 falhas (`Failed to connect … CancelledError`), **todas anteriores à
correção** (a última às 23:39:37) e **nenhuma depois**.

Nenhum timeout foi aumentado e nenhum serviço reiniciado.

---

## 11. Pendências e recomendações

1. **Conta de serviço dedicada.** O MCP autentica na API com as credenciais administrativas existentes
   (`/etc/netvision/mcp/api.env`, 0600). Recomenda-se criar um usuário NetVision somente-leitura e
   trocar apenas esse arquivo. A IMPLANTAR usa o `.env` inteiro; aqui já houve redução de exposição.
2. **`get_interface_metrics_range`** pode ser habilitada se/quando a API da SPEEDYWAY receber
   `/api/interfaces/:id/history-range` (histórico longo).
3. **Separação por operadora:** este gateway é dedicado à SPEEDYWAY (`installation: speedyway`,
   `server_name: gmj-netvision-speedyway`), com token, allowlist e auditoria próprios. Nenhuma
   credencial ou configuração da IMPLANTAR foi reutilizada.
4. **Auditoria de chamadas:** os eventos do gateway são registrados no journal
   (`journalctl -u netvision-mcp-gateway`), com cliente, ferramenta, resultado e limites.

**Nenhuma senha, chave privada ou token é registrada neste relatório.**

---

## 12. Leitura de alarmes pelo agente (2026-12-09)

### 12.1 O que já existia

As três ferramentas de alarme já estavam entre as 29 publicadas e **funcionavam**:

| Ferramenta | Rota | Filtros |
|---|---|---|
| `list_active_alarms` | `GET /api/alarms` | `deviceId`, `interfaceId`, `severity`, `type`, `limit` |
| `get_alarm` | `/api/alarms` e depois `/api/alarms/history?limit=500` | `alarmId` |
| `list_alarm_history` | `GET /api/alarms/history` | `resolvedOnly`, `deviceId`, `interfaceId`, `severity`, `type`, `limit` |

Validação na IMPLANTAR: `total=28`, campos completos (`severity`, `type`, `deviceName`,
`interfaceLabel`, `startedAt`, `currentValue`, `thresholdValue`, `unit`).

### 12.2 A causa real: a SPEEDYWAY não tinha regra de alarme

`list_active_alarms` na SPEEDYWAY retornava `total: 0`. Não era falha da ferramenta nem do
MCP — era ausência de configuração:

| Instalação | `AlarmRule` | Alarmes |
|---|---|---|
| IMPLANTAR | 3 habilitadas (manuais) | 231 no total, 28 ativos |
| SPEEDYWAY | **0** | 7 no total, **0 ativos** (todas `INTERFACE_DOWN`, encerradas) |

O motor (`apps/api/src/application/alarm-engine.ts`) roda dentro do ciclo de polling SNMP e
**não tem conjunto de regras padrão embutido**. Sem `AlarmRule`, nenhum alarme de métrica é
possível — só `INTERFACE_DOWN`, que vem de outro caminho.

O motor sempre esteve ativo na SPEEDYWAY: as `OperationalOccurrence` atualizavam normalmente
(252 registros, `lastSeenAt` de segundos antes da análise). Faltava **o que avaliar**.

### 12.3 O que foi implantado

Fonte de verdade: as 3 regras da IMPLANTAR.

| Tipo | Severidade | Dispara | Recupera |
|---|---|---|---|
| `INTERFACE_CRC` | WARNING | ≥ 10 FCS/min por 3 amostras | < 2/min por 3 amostras |
| `INTERFACE_DISCARDS` | WARNING | ≥ 20 descartes/min (RX+TX) por 3 amostras | < 5/min por 3 amostras |
| `OPTICAL_RX_DEGRADATION` | WARNING | escada por margem, proximidade e tendência | 85% de proximidade |

Todas com `mapLinkedOnly = true` e `scope.speedsBps = [40 Gbps, 100 Gbps]`.

Artefatos versionados no repositório:

- `tools/alarm-rules/provision-alarm-rules.sql` — provisionamento idempotente;
- `tools/alarm-rules/apply.sh` — aplica com leitura do `DATABASE_URL`;
- `tools/alarm-rules/README.md` — semântica, limites e histórico do incidente;
- `tools/mcp-netvision/engineering/` — artefato publicado do módulo de engenharia (não havia
  fonte TypeScript em nenhum diretório do servidor; o `.js` publicado é a fonte de verdade).

### 12.4 Incidente durante a implantação — regras duplicadas

A primeira versão do SQL usava **apenas** `ON CONFLICT ("managedKey")`. Aplicada na IMPLANTAR,
onde as três regras existem manualmente com `managedKey` nulo, ela não as reconheceu como
equivalentes e **criou três regras duplicadas** (6 no total).

- Detectado imediatamente após a aplicação;
- revertido com `DELETE FROM "AlarmRule" WHERE "managedKey" LIKE 'gmj-recommended:%'` → voltou a 3;
- **nenhum alarme foi criado na janela** (0 novos), então não houve efeito em dados;
- a lógica passou a ser **idempotente por `type`**: o `INSERT` só ocorre se não existir regra
  do mesmo tipo, qualquer que seja o `managedKey`.

Reaplicação validada nas duas instalações: `INSERT 0 0` em todas, contagem inalterada.

### 12.5 Estado final e limite conhecido

| Instalação | Regras | `list_active_alarms` |
|---|---|---|
| IMPLANTAR | 3 | `total=28`, campos completos |
| SPEEDYWAY | 3 (provisionadas 02:40 UTC) | `total=0` — ferramenta ok, sem condição |

**Limite conhecido e declarado:** na SPEEDYWAY, as ocorrências ativas estão em interfaces de
1 Gbps e 2 Gbps **sem enlace de mapa**. A política herdada cobre apenas 40G/100 Gbps em enlace,
então essas interfaces **não** geram alarme por estas regras. Não é defeito: é a mesma política
da IMPLANTAR. Cobrir outras velocidades exige uma regra própria, com essas velocidades no
`scope` — decisão do operador, não tomada aqui.

### 12.6 Conhecimento publicado no HERMES

`gmj-noc-knowledge/products/GMJ-PRODUCT-KNOWLEDGE/system/gmj-netvision/alarmes.md` — os dois
caminhos de alarme, como o motor avalia, semântica de cada campo do retorno, as quatro
conclusões erradas mais comuns e a regra de ouro: *"antes de dizer que não há alarme, verifique
se existe regra para esse tipo nesta instalação"*.

Validação do pacote no HERMES: 37 arquivos, `Pacote consistente` (modo portátil, 19 checagens).

**Nenhum token, senha ou chave é registrado nesta seção.**
