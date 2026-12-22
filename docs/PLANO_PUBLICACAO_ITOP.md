# Plano especifico de publicacao na ITOP (Fase C — depende de aprovacao)

**Data:** 2026-12-21
**Base:** diagnostico somente leitura [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md) e plano geral [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md) (Fase B executada).
**Status:** PLANO — **nada sera publicado na ITOP sem aprovacao especifica (Gate 3)**. Nenhuma alteracao foi feita na ITOP nesta etapa.

**Atualizacao 2026-12-22 (2):** VNT com backport SSH READ-ONLY **publicado e homologado** (`vnt-ssh-readonly-20261222T014810Z` / `mcp-ssh-readonly-20261222T014810Z`: MCP 65, Hermes 34, tunel 33, conta `svc-mcp-operator`, janela 60 min GO com ressalvas; ver [`PUBLICACAO_SSH_READONLY_VNT_20261222.md`](./PUBLICACAO_SSH_READONLY_VNT_20261222.md)). O catalogo consolidado recebeu `cb51251b` (NE40E → `HUAWEI_NE40_V800` com optica 422; S5732 → `HUAWEI_S_V200`), com evidencia real VNT que tambem serve a ITOP (`NE40E-M2K-B` homologado na VNT para comandos classicos; S5732 10/10 OK). A preparacao da ITOP e **retomada** a partir deste ponto (Gate 1 offline: incorporar `feature/vsi-ldp-discovery`/`BGP_TRANSIT` e reconciliar migrations no consolidado; nada publicado ou alterado na ITOP). Reconciliacao de migrations na secao 11 e no plano da VNT [`PLANO_CONVERGENCIA_VNT_20261222.md`](./PLANO_CONVERGENCIA_VNT_20261222.md). Gates G1–G3 continuam pendentes.

## 1. Objetivo

Levar a ITOP ao mesmo codigo-fonte oficial consolidado da IMPLANTAR (API + MCP + gateway v4 + modulo SSH READ-ONLY + `ssh_read_host` no perfil `ssh_readonly` do cliente Hermes), **sem fork permanente**, **sem copiar bundle/credenciais/inventario/dashboards da IMPLANTAR**, preservando as funcionalidades e configuracoes proprias da ITOP, com backup e rollback independentes.

## 2. Principios nao negociaveis

1. Publicar **somente a partir do codigo-fonte oficial** (build normal `npm run build`), nunca copiando `dist` da IMPLANTAR nem editando `server.js` manualmente.
2. A ITOP tem features proprias ausentes do consolidado (`BGP_TRANSIT`/`discoverySource` do branch `feature/vsi-ldp-discovery`) — devem ser incorporadas ao **repositorio oficial** (merge/cherry-pick para a linha de consolidacao) e seguidas por testes; nao serao perdidas nem recriadas como patch local.
3. Banco: reconciliar o historico de migrations **antes** de qualquer `prisma migrate deploy`; toda decisao validada em copia restaurada.
4. Backup verificavel e rollback independentes antes de tocar em qualquer servico. Nao excluir backups nem releases antigas.
5. Credenciais, IDs, inventario, topologia, dashboards e configuracao da IMPLANTAR **nao** sao replicados. A conta de servico, a senha e a configuracao de gateway sao geradas na ITOP.
6. Nao habilitar SSH em equipamento (CCR1072 permanece com SSH desligado). Nao alterar configuracao de equipamento. Nao alterar VNT/SPEEDYWAY.
7. Preservar `netvision-mcp-loopback-fw`, `netvision-hermes-proxy.socket`, tunel `wg-itop`, `SNMP_POLL_INTERVAL_SECONDS=60`, `OPTICAL_POLL_INTERVAL_SECONDS=300`, `ZABBIX_*`, `.env` e `node_modules` locais.
8. Nao alterar retencao do banco; nao expandir coleta seletiva; nao criar laboratorios; nao iniciar Docker Desktop.

## 3. Alvo da publicacao

| Componente | Versao alvo | Observacao |
| --- | --- | --- |
| Codigo-fonte | Commit oficial da linha de consolidacao **apos** incorporar `feature/vsi-ldp-discovery` (features ITOP) e a reconciliacao de migrations — build unico para todas as operadoras | O commit exato sera registrado no relatorio da publicacao (`SOURCE_SHA` de API e MCP) |
| API | `dist/server.cjs` compilado do commit alvo, release propria em `/opt/netvision-auto-activate/releases/<tag>-itop-<sha>` (ou mecanismo equivalente da ITOP, a confirmar no Gate 1) | Copia por hardlink da release atual; nunca sobrescrever a release ativa |
| MCP | `dist/*` compilado do mesmo commit, release propria em `/opt/netvision-mcp/releases/<tag>-itop-<sha>` | Servico `netvision-mcp` ativo com **conta de servico OPERATOR dedicada** |
| Web | Decisao pendente (secao 5.3): recomendado publicar `.next` compilado do mesmo commit, com backup do `.next` atual; alternativa e manter a Web 00d993e se o diff de contrato se provar compativel | Nao replicar dashboards/IDs da IMPLANTAR (tabelas novas nascem vazias) |
| Gateway | `mcp_gateway.py` **v4** (multi-perfil + `ssh_readonly` + `ssh_limits` + `BLOCKED` ampliado), incorporado ao repositorio oficial | Backup do v3 e do `gateway.json` antes; edicao de `gateway.json` exige root |
| Cliente Hermes | Cliente existente da ITOP (`netvision-itop`) passa a `profiles: ["diagnostico","ssh_readonly"]` (uniao = 33 atuais + `ssh_read_host`, `list_hosts`, `get_host`) | Token atual do Hermes nao muda; nenhuma alteracao no Hermes/`config.yaml` sem aprovacao especifica |

## 4. Pre-requisitos (Gate 1 — trabalho offline, sem tocar na ITOP)

### 4.1 Incorporar features da ITOP ao codigo oficial

- Trazer da branch `feature/vsi-ldp-discovery` (`00d993e`) para a linha de consolidacao tudo que a ITOP usa e o consolidado nao tem — no minimo:
  - valor `BGP_TRANSIT` no enum `DiscoverySource` e migration correspondente (`20261118000000_bgp_transit_discovery_source`), com o codigo que grava/lê `BgpPeer.discoverySource` (dashboard/BGP transit);
  - conferir `MplsDiscoveryState`/`memberDiscovery`/descoberta LDP (o consolidado ja tem `20261118150000_mpls_ssh_ldp_discovery`, mas o codigo do branch deve ser comparado arquivo a arquivo com o consolidado);
  - rodar `git log 00d993e ^<consolidado>` para nao deixar nenhum commit/feature ITOP para tras.
- Atualizar `schema.prisma` consolidado com `BGP_TRANSIT` no enum.
- Rodar testes completos (API, MCP, Shared, typecheck, build) e commit na linha de consolidacao.

### 4.2 Reconciliacao de migrations (validar em copias restauradas, sem tocar producao)

Fatos:

- 36 migrations compartilhadas tem checksum SHA-256 identico entre ITOP e consolidado.
- A ITOP tem 2 migrations proprias ja aplicadas: `20261022000000_bgp_peer_local_as` e `20261118000000_bgp_transit_discovery_source`.
- O consolidado tem `20261117000000_bgp_peer_local_as` com o **mesmo** SQL (`ALTER TABLE "BgpPeer" ADD COLUMN "localAs" BIGINT;`).
- O consolidado tem 20 outras migrations pendentes na ITOP (21 menos a duplicidade `localAs`).

Estrategia recomendada (sujeita a teste em copia restaurada):

1. No repositorio consolidado, apos o merge do branch ITOP, manter `20261118000000_bgp_transit_discovery_source` como esta (na ITOP ja esta aplicada com o mesmo checksum → no-op; em implantacoes novas o `ADD VALUE IF NOT EXISTS` e seguro).
2. Para `localAs`: tornar o SQL consolidado `20261117000000_bgp_peer_local_as/migration.sql` idempotente com bloco `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='BgpPeer' AND column_name='localAs') THEN ALTER TABLE ...; END IF; END $$;`. Em implantacoes novas, uma das duas roda e a outra vira no-op. Na ITOP, antes do deploy, confirmar tipo/coluna (`information_schema.columns`) e executar `prisma migrate resolve --applied 20261117000000_bgp_peer_local_as` (registra o nome sem executar o SQL); depois `prisma migrate deploy` aplica as 20 restantes.
3. Testar o comportamento do Prisma com a mudanca de checksum da migration ja aplicada em copia da IMPLANTAR; se houver bloqueio, usar o procedimento equivalente (`resolve`/baseline documentado) apenas quando a IMPLANTAR receber este commit — **a IMPLANTAR nao sera alterada nesta etapa**.
4. Validar em copia restaurada da ITOP: `pg_restore` do dump em banco temporario, simular a sequencia completa (resolve + deploy) e comparar `information_schema` com o schema Prisma (`prisma migrate diff --from-url ... --to-schema-datamodel schema.prisma --exit-code`). Remover o banco temporario ao final.

### 4.3 Revisao de compatibilidade API/Web

- Gerar a lista de rotas/contratos de `00d993e` x consolidado (diff de routers e de tipos compartilhados) e confirmar que a Web atual nao quebra.
- Decidir 5.3 (Web consolidada ou manter Web atual) com base nesse diff.
- Confirmar o mecanismo de ativacao de releases usado na ITOP (`systemctl cat netvision-api netvision-mcp netvision-web`: `WorkingDirectory`/`ExecStart`/drop-ins) — na ITOP o padrao pode ser diferente do `/opt/netvision-auto-activate` da IMPLANTAR.
- Confirmar compatibilidade Node v22.22.1 com o build (build no CI/local usando a mesma versao) e Prisma com PostgreSQL 18.7.

## 5. Fases da publicacao (somente apos Gate 3)

### 5.1 Fase C0 — Janela e backup independente da ITOP (Gate 2)

- Janela combinada; aviso operacional; verificar saude antes (baseline: units, `/health`, Web 200, contagem de amostras, 8 SNMP CONNECTED, 7 SSH CONNECTED, disco/RAM/WAL do PostgreSQL 18).
- Criar `/var/backups/netvision/<UTC>-itop-<tag>/` (`0700 root`):
  - `pg_dump -Fc netvision_itop` + `pg_restore --list` + SHA-256;
  - copia de `/opt/GMJ-NetVision/.env` (protegida, nunca exposta), `apps/api/dist`, `apps/web/.next`, `prisma/migrations`, `package.json`/lockfiles;
  - copias de `mcp_gateway.py` v3, `gateway.json` (root), units/drop-ins, releases ativas de MCP e Web;
  - `devices-before.json`, `users-before.json`, `_prisma_migrations-before.csv`, hashes dos bundles/releases atuais;
  - `README-rollback.txt` com procedimento passo a passo e release/drop-in de retorno.
- Preparar releases novas (hardlink das atuais + substituicao dos arquivos compilados) **sem ativar**: API, MCP (10 js + package.json + `SOURCE_SHA`), gateway v4, e Web se aprovada.
- Gate 2: backup verificado + releases prontas.

### 5.2 Fase C1 — Banco (migrations reconciliadas)

- Aplicar `prisma migrate resolve --applied 20261117000000_bgp_peer_local_as` (apos conferir a coluna) e `prisma migrate deploy` das 20 pendentes; conferir contagem/checksum em `_prisma_migrations` e `prisma migrate status` limpo.
- Conferir que tabelas novas (`SnmpCollection*`, `VirtualInterface`, `ChartDashboard`, `SnmpHostLease`, etc.) existem e estao vazias; nenhum dado existente alterado.
- Nao alterar retencao.

### 5.3 Fase C2 — API + MCP + Web (decisao pendente)

- **Opcao A (recomendada):** publicar API, MCP e Web compilados do mesmo commit oficial.
  - Web nova preserva as telas atuais e acrescenta as novas (interfaces virtuais, GRAFICOS etc. nascem sem dados); validar login, hosts, interfaces, BGP, alarmes, mapas, VSI e as telas novas.
- **Opcao B:** publicar apenas API + MCP e manter a Web `00d993e` — somente se o diff de contrato da secao 4.3 provar compatibilidade total; reduz a janela, mas cria combinacao nao homologada.
- Sequencia: ativar release da API (drop-in/release), reiniciar `netvision-api`, aguardar `/health` 200 e `/ready` ready; ativar release do MCP, reiniciar `netvision-mcp`, validar `tools/list` (esperado **65** ferramentas, contrato identico ao consolidado da IMPLANTAR, nomes/schemas conferidos); ativar Web se Opcao A e validar `:3000`/nginx 200.

### 5.4 Fase C3 — Conta de servico dedicada (RBAC)

- Criar na ITOP `svc-mcp-operator` com papel **OPERATOR** e senha aleatoria propria via API (sessao admin local, senha lida em processo), e gravar `/etc/netvision/mcp-operator.env` (`0600 root`, `NETVISION_MCP_USERNAME/PASSWORD`).
- **Nao remover nem rebaixar** `admin`, `operador` nem `aion-svc`.
- Validar em instancia temporaria do MCP (porta alternativa) com a nova credencial: 65 ferramentas; chamadas representativas de todas as familias sem 403 (list/get hosts, interfaces, BGP, mapas, LLDP, alarmes, PPPoE online, MPLS/VSI, SSH read-only VERSION); `ssh_read_host` autorizado.
- Adicionar drop-in `EnvironmentFile=/etc/netvision/mcp-operator.env` ao `netvision-mcp` e reiniciar; confirmar por `/proc/<pid>/environ` que o processo usa `svc-mcp-operator`; `tools/list` continua 65.
- Confirmar que `ssh_read_host` nao exige ADMIN (validado na IMPLANTAR) e que nenhum operacional retorna 403.

### 5.5 Fase C4 — Gateway v4 + perfil `ssh_readonly`

- Publicar `mcp_gateway.py` v4 (do repositorio oficial; hash registrado) com backup do v3; reiniciar `netvision-mcp-readonly`; `/healthz` deve responder `version: "4"`.
- Editar `gateway.json` (root; backup antes): adicionar perfil `ssh_readonly` com `["ssh_read_host","list_hosts","get_host"]`, bloco `ssh_limits` identico ao §11 (`per_user_per_host_per_minute:6`, `per_user_per_host_burst:2`, `per_user_per_minute:20`, `per_user_per_hour:40`, `max_concurrent:2`, `per_host_max_concurrent:2`, `ping_traceroute_per_host_per_minute:1`), manter `diagnostico` atual do cliente Hermes e alterar o cliente Hermes da ITOP para `profiles: ["diagnostico","ssh_readonly"]` (o identificador do cliente, hoje nao legivel pelo usuario `netvision`, sera confirmado no Gate 1 com root). Token do Hermes permanece o mesmo.
- Validar com cliente temporario (removido ao final): `tools/list` = 33 + `ssh_read_host`/`list_hosts`/`get_host` sem duplicatas = **35** ferramentas; ferramentas administrativas/de desenvolvimento bloqueadas; `command` extra rejeitado pelo schema MCP sem chamada SSH; limites (rajada, por host, concorrencia 2 → `SSH_BUSY`, PING/TRACEROUTE 1/min); `openai-tunel`/demais clientes inalterados e sem SSH.
- **Nao alterar o Hermes** nesta fase; a descoberta do novo perfil pelo Hermes e validada em teste proprio antes de qualquer mudanca de skill (aprovacao especifica).

### 5.6 Fase C5 — Homologacao SSH real na ITOP (sequencial, sem rajadas)

Precheck sem SSH: operacoes que o catalogo classifica como nao suportadas (`ARP_TABLE`/`OPTICAL_TRANSCEIVERS` em V600; `OPTICAL_TRANSCEIVERS` em V800) devem retornar 422 em <1 s sem alterar `lastSuccess` de SSH nem gerar `ssh readonly read` no journal.

Matriz minima (17 operacoes por equipamento, uma por vez):

| Equipamento | Plataforma esperada | Esperado | Observacao |
| --- | --- | --- | --- |
| `6730_ALFENAS_ITOP`, `6730_MACHADO` (S6730-H24X6C V200R022) | `HUAWEI_S_V200` | 17/17 (referencia IMPLANTAR) | Confirmar comandos V200 |
| `6730_ELOI_MENDES`, `6730_PARAGUACU`, `6730_VARGINHA` (S6730S-H24X6C-A V200R019) | `HUAWEI_S_V200` | 17/17 esperado | **Modelo/firmware nao testado em campo** — se divergir, ajustar catalogo no repo antes de expor |
| `NE40-BGP-ITOP` (NE40E-M2K-B V800R021) | `HUAWEI_NE8000_V800` | 15/17 + 422 OPTICAL + LLDP conforme estado | **Familia NE40E nao testada** — validar comandos V800 reais |
| `NE BRAS ITOP` (NE8000 M4 V800R023) | `HUAWEI_NE8000_V800` | 15/17 + 422 OPTICAL + LLDP conforme estado | **M4/R023 nao testado**; ALARMS pode ser lento (transitorio observado na IMPLANTAR — retestar) |
| `CCR 1072 - DMZ SERVIDORES` | RouterOS (SSH DESLIGADO) | Nao testar / nao habilitar | Continua sem SSH; sem RouterOS v7 na ITOP |

- Classificar resultados: funcional / parcialmente funcional (estado do equipamento, ex. LLDP global desligado) / nao suportada pelo equipamento / inacessivel / erro de implementacao. **422 nao conta como operacao funcional.**
- Testes negativos pelo gateway e pelo MCP: `command` extra, operacao desconhecida, contagem >5, host inexistente, injecao em `interface`/`target`/`prefix`, operacao de vendor nao suportado; confirmar em journal que nao houve SSH/leitura.
- Nao executar desconexao, comandos administrativos nem alteracao de configuracao. Falha de SSH por ACL/timeout: apenas reportar (nao alterar equipamento).
- Se algum modelo divergir: corrigir catalogo no repositorio oficial, testes, rebuild e redeploy controlado — fail-closed ate la.

### 5.7 Fase C6 — Monitoramento e criterios de rollback

Apos cada fase e por >=30 min apos a publicacao:

- `netvision-api`, `netvision-web`, `netvision-mcp`, `netvision-mcp-readonly`, `netvision-hermes-proxy.socket`, `netvision-mcp-loopback-fw` ativos, `NRestarts=0`.
- `/health` 200, Web 3000/80 200, gateway `/healthz` v4, MCP 65 ferramentas, logs de erro (>=50) = 0 novos.
- 8 equipamentos SNMP CONNECTED; 1 SSH DISABLED; health SSH = 7 CONNECTED (salvo indisponibilidade real preexistente); amostras SNMP novas dentro de 60 s; `DeviceMetricSample` crescendo normalmente; disco/RAM/WAL sem crescimento anormal; Zabbix sem regressao.
- Web: hosts, interfaces, BGP, alarmes, mapas, VSI, telas novas (se Opcao A).
- **Rollback** (gatilho: erro critico, API nao sobe, contrato quebrado, equipamento afetado): reverter drop-in/release para a release anterior preservada; restaurar `gateway.py`/`gateway.json` do backup; se necessario restaurar `pg_dump` (somente se os dados novos justificarem; migrations sao aditivas e nao exigem rollback para a API antiga funcionar). Registrar tudo.

## 6. Testes/validacoes previstos

- API: suite completa (inclui isencao/contrato MCP, SSH read-only), typecheck, build.
- MCP: suite propria + comparacao `tools/list` (65 nomes/schemas/perfis) com o build da IMPLANTAR.
- Compatibilidade: diff de rotas/tipos `00d993e` x consolidado; testes contra copia restaurada do banco ITOP.
- Gateway: testes unitarios locais (validacao multi-perfil, bloqueios, limites SSH) + testes vivos via cliente temporario.
- SSH ITOP: matriz 17 ops + precheck 422 sem SSH + negativos + concorrencia.
- RBAC: conta `svc-mcp-operator` OPERATOR sem 403 nos operacionais; `aion-svc`/`admin` intactos.

## 7. Riscos e mitigacoes

| Risco | Mitigacao |
| --- | --- |
| Migrations divergentes / coluna `localAs` duplicada / enum `BGP_TRANSIT` | Reconciliacao no repo + `resolve` + teste em copia restaurada antes de producao |
| Perda de feature ITOP (BGP transit discovery, LDP) | Merge do branch `feature/vsi-ldp-discovery` no repo oficial + testes; revisao de diff |
| Web antiga incompativel com API nova (ou Web nova nao homologada) | Diff de contrato + decisao 5.3 + smoke test completo na janela |
| `gateway.json` inacessivel ao usuario `netvision` | Edicao com root (senha/operador privilegiado) na janela; backup previo; validar JSON |
| Modelos ITOP nao testados (S6730S V200R019, NE40E, NE8000 M4) | Homologacao real C5 antes de expor; fail-closed por plataforma; ajuste de catalogo no repo se necessario |
| Sem backup recente visivel na ITOP | Fase C0 obrigatoria: dump proprio + copias + verificacao + restore test em copia |
| `initialize` mascara versao real | Registrar versao por release/hash/`SOURCE_SHA`/`BUILD_ID`; nao confiar em `serverInfo.version` (`0.7.0` fixo no codigo) |
| Concorrencia gateway x API | `max_concurrent` 2 = limite da API; limites por usuario/host do §11 |
| CCR1072 sem SSH | Nao habilitar; permanece fora da matriz |

## 8. Gates

| Gate | Conteudo | Depende de |
| --- | --- | --- |
| G1 | Merge das features ITOP + reconciliacao de migrations no repo oficial + testes verdes; diff API/Web; decisao sobre Web (5.3); confirmacao do mecanismo de ativacao/gateway.json | trabalho offline |
| G2 | Backup verificado da ITOP + releases preparadas + rollback escrito | G1 |
| G3 | **Aprovacao especifica do usuario para publicar na ITOP** | G1, G2 |
| G4 | Publicacao API/MCP/Web + conta OPERATOR + gateway v4 + homologacao SSH real | G3 |
| G5 | Exposicao do perfil ao Hermes/validacao final (sem alterar Hermes sem aprovacao) | G4 |
| G6 | Documentacao final, evidencias, commits e limpeza | G4, G5 |

## 9. Decisoes pendentes do usuario

1. **Web:** publicar a Web consolidada junto (Opcao A, recomendada) ou manter a Web `00d993e` (Opcao B, somente se o contrato se provar compativel)?
2. **Reconciliacao de migrations:** aprovar a estrategia da secao 4.2 (merge de `feature/vsi-ldp-discovery` + `localAs` idempotente + `prisma migrate resolve --applied` na ITOP)?
3. **Janela** de publicacao e disponibilidade de acesso root/sudo na ITOP para `gateway.json` e drop-ins.
4. Apos validar na ITOP, a IMPLANTAR deve receber o mesmo commit de merge (BGP_TRANSIT/idempotencia) em etapa separada?

## 10. Fora de escopo desta etapa

- Publicar na ITOP (Gate 3 pendente), alterar Hermes/AION, alterar VNT/SPEEDYWAY, alterar equipamentos, habilitar SSH no CCR1072, mudar retencao, expandir coleta, criar laboratorios, iniciar Docker Desktop.

## 11. Atualizacao 2026-12-22 — reconciliacao de migrations e features ITOP (planejamento; nada executado)

**Contexto:** a VNT recebeu o backport PPPoE (`vnt-pppoe-20261221T225530Z`) e o plano de convergencia definitiva esta em [`PLANO_CONVERGENCIA_VNT_20261222.md`](./PLANO_CONVERGENCIA_VNT_20261222.md). Nada foi publicado na ITOP; o estado de referencia continua sendo o diagnostico de 2026-12-21 (`00d993e`, 38 migrations aplicadas, 63 tools no MCP principal, gateway v3 com 33 tools, `aion-svc` VIEWER).

**Features ITOP a incorporar ao repositorio oficial antes do Gate G1 (nao copiar configuracao/credenciais):**

- `DiscoverySource.BGP_TRANSIT` no `schema.prisma`/`packages/shared` e `BgpPeer.discoverySource`; modelo de provedores BGP transit como nos cloud, auto-aplicacao de adjacencias descobertas e correlacao por mapa (`topology-auto-apply-service`, `topology-apply-service`).
- Parsing de AS/descricao de peers BGP e robustez de prompts de senha inicial/desconexao SSH.
- Descoberta VSI/VPLS/VPWS/L2VC via CLI Huawei, LDP local ID/remote-peer, `MplsDiscoveryState`/`memberDiscovery`; provedor BGP Junos read-only.
- **Reconciliar** o polling PPPoE Juniper legado da branch ITOP com a regra definitiva do consolidado (`PppPollingService` escalar/GET direcionado; sem WALK periodico de sessoes; `search_pppoe_sessions` indisponivel); nao reintroduzir coleta individual sem validacao e autorizacao.
- Preservar Web/topologia/rede ITOP (`wg-itop`, `netvision-hermes-proxy.socket`, `netvision-mcp-loopback-fw`, `SNMP_POLL_INTERVAL_SECONDS=60`, `OPTICAL_POLL_INTERVAL_SECONDS=300`, `ZABBIX_*`, contas `admin`/`operador`/`aion-svc`, CCR1072 sem SSH); a decisao Web (Opcao A/B) permanece no Gate G1.

**Reconciliacao de migrations (57 do consolidado + 2 ITOP = 59 no repo oficial):**

| Fato | Consolidado | ITOP | Tratamento |
| --- | ---: | ---: | --- |
| Migrations compartilhadas identicas | 36 | 36 | Ja aplicadas nos dois |
| Exclusivas da ITOP | — | 2 (`20261022000000_bgp_peer_local_as`, `20261118000000_bgp_transit_discovery_source`) | Merge no repo oficial (features ITOP) |
| Exclusivas do consolidado ausentes na ITOP | 21 (20 outras + `20261117000000_bgp_peer_local_as`) | — | 20 aplicadas via deploy; `20261117000000` registrada via `resolve --applied` na ITOP |
| Total final | 57 | 38 | 59 em ambas (contando a duplicata resolvida) |

1. `20261117000000_bgp_peer_local_as` permanece a migration canonica (SQL original, checksum preservado na IMPLANTAR): adiciona `localAs` em `BgpPeer`.
2. A duplicata ITOP `20261022000000_bgp_peer_local_as` deve permanecer como **marcador de compatibilidade sem efeito** no diretorio de migrations (ou baseline documentado), para que instancias novas/VNT nao executem `ADD COLUMN` duplicado antes de `20261117000000`. Na ITOP, a coluna ja existe; `20261117000000` e registrada com `prisma migrate resolve --applied 20261117000000_bgp_peer_local_as` apos conferir `information_schema.columns`. **Testar em copia restaurada** o comportamento do Prisma quanto a divergencia de checksum da migration ITOP ja aplicada; se houver bloqueio, usar o procedimento de baseline/resolve documentado, sem editar `_prisma_migrations` manualmente.
3. `20261118000000_bgp_transit_discovery_source` fica inalterada (`ALTER TYPE "DiscoverySource" ADD VALUE IF NOT EXISTS 'BGP_TRANSIT'`): ja aplicada na ITOP; aplicavel sem conflito na VNT/IMPLANTAR.
4. Aplicar as 20 outras migrations ausentes na ITOP; validar em copia restaurada: `prisma migrate deploy`, `prisma migrate diff` sem diferencas, contagens e tabelas novas vazias. Total aplicado: ITOP 38 + 20 + 1 resolve = **59**; VNT 35 + 24 = **59**; IMPLANTAR 57 + 2 = **59** (se o merge ITOP ocorrer antes da VNT, ver §5 do plano da VNT: 24 pendentes na VNT).
5. **Nada disso foi executado na ITOP nesta etapa:** Gate G1 (merge features + migrations reconciliadas + testes + diff Web) continua aberto; Gates G2/G3 (backup e aprovacao) tambem. Nao publicar, nao aplicar migrations, nao alterar gateways/contas/Hermes/equipamentos.

## 12. Atualizacao 2026-12-22 (2) — MX204 homologado; implicacoes para o Gate G1 da ITOP

**Contexto novo (IMPLANTAR):** o Juniper MX204 (`VTA-MX204-BGP-01`) teve a porta SSH corrigida para 2222 e foi homologado em 2026-12-22 (ver `docs/HOMOLOGACAO_SSH_MX204_20261222.md` e `docs/COMPATIBILIDADE_SSH_FABRICANTES.md` §7): `JUNIPER_READY_TIMEOUT_MS = 60_000`, `MAC_TABLE`/`VLAN` -> 422 de plataforma no Junos, `source`/`routingInstance` em `PING`/`TRACEROUTE`, PATCH preservando `ssh.port`. Nada foi publicado.

**O que isso muda no planejamento da ITOP (Gate G1 continua offline, nada executado na ITOP):**

1. **Codigo a levar para o consolidado antes do merge ITOP:** as correcoes do MX204 (acima) e as ja existentes `cb51251b` (NE40E/S5732) e MCP consolidado 65 tools com `source`/`routingInstance`. A branch `feature/vsi-ldp-discovery` (`00d993e`, base `79d6ec16`) tem 20 commits proprios e ~17,4 mil linhas em 119 arquivos (Web responsiva/mobile, BGP transit/cloud, parsers BGP/SSH Junos, descoberta VSI/VPLS/L2VC) — o merge real e maior do que a lista resumida da §11 e precisa de revisao por area.
2. **Conflito potencial de `ssh-client-impl`/`ssh-readonly-*`:** a ITOP e anterior ao modulo SSH READ-ONLY (nao tem `ssh-readonly-policy.ts`, `ssh-readonly-routes.ts`); o backport de SSH READ-ONLY para a ITOP (como o da VNT, sem migrations) precisa incluir estas correcoes de Junos, porque o MX204 da IMPLANTAR e o unico Junos homologado e a ITOP nao tem Junos cadastrado.
3. **Equipamentos ITOP a homologar quando houver SSH READ-ONLY la:** `6730_ALFENAS_ITOP`, `6730_MACHADO` (S6730-H24X6C V200R022 -> `HUAWEI_S_V200`), `6730_ELOI_MENDES`, `6730_PARAGUACU`, `6730_VARGINHA` (S6730S-H24X6C-A V200R019 -> `HUAWEI_S_V200`), `NE40-BGP-ITOP` (NE40E-M2K-B V800R021 -> `HUAWEI_NE40_V800`), `NE BRAS ITOP` (NE8000 M4 V800R023 -> `HUAWEI_NE8000_V800`), `CCR 1072 - DMZ SERVIDORES` (SSH DISABLED — nao habilitar). A homologacao real na VNT de NE40 (optica 422) e S5732 (10/10) serve de evidencia parcial, mas cada firmware ITOP (V800R021, V800R023, V200R019) precisa de teste real.
4. **Conta de servico e gateway:** a ITOP usa `aion-svc` VIEWER (bloqueia POST) e gateway v3 (33 tools, perfil unico). Para `ssh_read_host` e `get_pppoe_online` a ITOP precisara de conta OPERATOR dedicada + gateway v4 (mesmo codigo homologado) + perfil `ssh_readonly`, sem tocar no `gateway.json` sem aprovacao (arquivo e `root:netvision-mcp-gw 0640`).
5. **Migrations:** a contagem da §11 permanece (57 do consolidado + 2 ITOP = 59 no repo oficial, 38 aplicadas na ITOP); a solucao de historico PPPoE agregado (`onlineSum`/`onlineAvg`) e a limpeza de amostras legadas continuam fora desta etapa.
6. **Gates:** G1 (offline: merge de features ITOP + migrations reconciliadas + testes) segue aberto; G2 (backup verificado) e G3 (aprovacao de publicacao) nao iniciados. Nada foi publicado, migrado, alterado em gateway contas ou equipamentos da ITOP.
