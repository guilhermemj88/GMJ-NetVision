# AGENTS.md — regras para agentes de desenvolvimento do GMJ-NetVision

Este arquivo é obrigatório para qualquer agente (Copilot, Codex, Claude, IDE ou automação) que altere este repositório. Ele descreve o que pode ser feito, o que exige autorização explícita e onde está a verdade atual do projeto.

## 1. Visão geral do projeto

GMJ-NetVision é uma plataforma ISP map-first para inventário, descoberta de topologia, coleta SNMP/SSH, séries históricas, alarmes, mitigação DDoS, dashboards (`GRÁFICOS`), interfaces virtuais e integração de IA para edição assistida de dashboards (`AION`/`HERMES`).

- **Monorepo npm workspaces**: `apps/api` (Fastify + Prisma), `apps/web` (Next.js), `packages/shared` (contratos/domínio), `packages/ui`, `apps/snapshot-renderer`, `tools/mcp-netvision` (MCP e MCP-VSI dedicado).
- **Banco**: PostgreSQL 16+ (18.7 na IMPLANTAR) + Prisma 6; migrations em `apps/api/prisma/migrations` (**57 migrations no repositório**; **57 aplicadas na IMPLANTAR** — a 57ª, `20261220120000_snmp_selective_collection` (aditiva), foi aplicada em 2026-12-21 12:51:53 UTC; ver [`docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md)). Não há dumps de produção no Git.
- **Documentação central**: [`README.md`](./README.md) é o índice oficial. O estado real está em [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md); a cronologia em [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md); o plano em [`ROADMAP.md`](./ROADMAP.md).
- **Guias temáticos**: [`docs/GRAFICOS_MODULO.md`](./docs/GRAFICOS_MODULO.md), [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md), [`docs/INVENTARIO_INTERFACES.md`](./docs/INVENTARIO_INTERFACES.md), [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md), [`docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md), [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md), [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md), [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md), [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md), [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md), [`docs/COLETA_SELETIVA_SNMP.md`](./docs/COLETA_SELETIVA_SNMP.md), [`docs/BANCO_DE_DADOS.md`](./docs/BANCO_DE_DADOS.md), [`docs/AION_HERMES.md`](./docs/AION_HERMES.md), [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md), [`docs/HOMOLOGACOES_EVIDENCIAS.md`](./docs/HOMOLOGACOES_EVIDENCIAS.md), [`docs/SEGURANCA.md`](./docs/SEGURANCA.md), [`docs/SSH_MIKROTIK_ROUTEROS.md`](./docs/SSH_MIKROTIK_ROUTEROS.md).

## 2. Regras absolutas de segurança e preservação

1. **Não alterar produção sem autorização explícita e específica.** Isto inclui deploy, publicação de release, restart de serviços, migration, rollback, alteração de drop-ins systemd/nginx, banco de dados e qualquer escrita em equipamento.
2. **Não executar comandos de desconexão de sessões PPPoE, alterações de configuração, ativação/remoção de mitigação ou qualquer comando administrativo em equipamentos.** Coletas devem ser estritamente somente leitura.
3. **Não alterar outras operadoras** (SPEEDYWAY, VNT, ITOP ou qualquer instalação que não seja o alvo explicitamente autorizado). Isolamento por operadora é requisito de segurança e de contrato.
4. **Não criar novos laboratórios, não iniciar Docker Desktop e não copiar credenciais/segredos para diretórios de trabalho, staging, logs ou Git.**
5. **Preservar o checkout oficial `C:\projetos\GMJ-NetVision` e a branch `feature/physical-ne40e-m2k-b` com suas 115 alterações locais.** Nunca executar `git reset --hard`, `git checkout --`, `git clean` ou descarte dessas alterações. O trabalho de integração é feito em worktree/clone separado.
6. **Não executar force push, merge destrutivo ou merge na `main` sem aprovação.** A branch oficial de consolidação é `consolidation/graficos-implantar-20261217`; o candidato é `prep/integracao-main-20261217`.
7. **Não publicar segredos**: senhas, tokens, chaves SSH privadas, secrets HMAC, credenciais de banco, comunidades SNMP, `.env` reais, dumps de produção, dados sensíveis de clientes ou chaves de API. Use placeholders ou variáveis de ambiente em exemplos.
8. **Preservar histórico e referências.** Nunca apagar interfaces, amostras, dashboards, revisões ou backups para “limpar” dados. Reconciliação de inventário marca ausências comprovadas como `UNKNOWN`, não deleta.
9. **Não executar `VACUUM FULL`** nem descarte de partições/histórico sem política aprovada e backup verificado.
10. **O piloto/expansão SNMP paralelo, a allowlist e a concorrência só podem ser alterados por instrução explícita.** Estado em 2026-12-20 após a otimização do agendamento e a expansão concluída: allowlist de **18 hosts** (Lotes 1–4), concorrência 4, tráfego 180 s, auxiliares 360 s, descoberta 3600 s, governador compartilhado fail-closed 12 req/s/rajada 24/8 em voo/2 por host e lease 60 s; **API ativa `snmp-selective-41b1cdd1`** (2026-12-21; ver abaixo; a release `snmp-scheduler-0d5c5744` continua preservada para rollback), com **`SNMP_POLL_JITTER_RATIO=0.01`** em `pilot.env`/`pilot.env.batch0..4`; retenção `55d8cb3b…` (`08060885…`); Fast Observer `rc-c71fd0e1…` (`dd4ef246…`); **correções P0/P1 publicadas e homologadas com GO** (migration `20261218120000_snmp_counter_integrity` às 18:47:11 UTC; [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md)); **recuperação histórica executada** (`55d8cb3b`/`6f4247b8`): **3.838 linhas quarentenadas**, **1.812 buckets** em backup, **937 buckets** alterados, **0 buckets de erros/descartes alterados**, 2 `SnmpRecoveryRun`, `quarantinedAt=3838`/`InterfaceMetricHourlyBackup=1812`; detalhes em [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) §4. **O diagnóstico de rede da Fase 2** (21:56 UTC) mostrou 0 % de perda em gateway/hops/18 hosts acessíveis e RTT baixo; a **causa raiz do incidente segue não confirmada**. **Agendamento determinístico por slot (commit `0d5c5744`):** grade absoluta com fase FNV-1a por host, jitter residual determinístico ±1 % por slot (teto 5 %), descarte seguro de slots perdidos, offsets fixos de auxiliares/descoberta, `pollDue()` não bloqueante e métricas separadas (`plannedDueAt`/`dueAt`/`queueDelayMs`/`governorWaitMs`/`collectionMs`/`observedIntervalMs`). **Homologação em 4 janelas de 60 min, todas GO** — 8 hosts 438/439 OK p95 180,62–214,31 s; **Lote 2 (12) 642/642 OK p95 180,61–193,10 s**; **Lote 3 (16) 854/854 OK p95 180,34–200,11 s**; **Lote 4 (18) 948/948 OK p95 184,41–210,43 s**; OLT X15 p95 185,37 s (ressalva de 232,81 s reconciliada); 24 h com 16 hosts: 20.196/20.197 OK, p95 182,42–193,55 s; 0 sobreposição/duplicata/lacuna >240 s e 0 restarts; 100 % Counter64/HC; 31/31 virtuais READY a 180 s (620/620 por janela); dashboards `CLIENTES` v30/6 e `UPLINKS BGP` v4/78 preservados; evidências em `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/` e [`docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md). **`BHE-VTA-6730-MPLS-02` permanece fora** (`FAILED` preexistente). O default do código permanece `SNMP_POLL_PARALLEL_ENABLED=false`. **A coleta SNMP seletiva por interface (perfis 60/120/180/300/600 s e personalizados) foi implementada em 2026-12-20 e PUBLICADA E HOMOLOGADA na IMPLANTAR em 2026-12-21** — release API ativa **`snmp-selective-41b1cdd1`** (`SOURCE_SHA=41b1cdd169e85a9ae5d3e924bf20555851330457`; commits `752ee308`/`e98d149f`/`41b1cdd1` sobre `545eda08`; bundle `e585d9d0…`; Web `545eda08…`), migration aditiva `20261220120000_snmp_selective_collection` aplicada às 12:51:53 UTC (**57 migrations**), flag **`SNMP_POLL_SELECTIVE_ENABLED=true`** em `/etc/netvision-snmp-pilot/selective.env`, piloto de **15 interfaces em 6 hosts a 60 s** (6 grupos, 8 req/min, 0,133 req/s; `BHE-VTA-F1A-BGP-01 Eth-Trunk1.2193` fora por `UNKNOWN`/0 amostras — não substituída); flag default do código continua `false`; API `/api/snmp/collection/*`, área Web **Coleta SNMP** (`?view=snmp-coleta`), `SelectiveSnmpPoller`, ownership único (`HostBusyLock`, POLL normal não grava tráfego de interface seletiva), evidência de capacidade `Vlanif`/`Vlan` (`VLAN_DEVICE_PHYSICAL_SUM` — publicada: as 3 Vlanif passaram a coletar tráfego real), governador (12/24/8/2), 4 workers, lease/fencing, allowlist e jitter (1 %) **inalterados**; durante a homologação real foram publicados 3 fixes de agendamento (prioridade por demanda/anti-starvation, vaga reservada + `auxHoldHostIds`, reancoragem da grade após atraso). **Qualquer expansão do piloto para outras interfaces/hosts, ou ativação em outra operadora, exige aprovação explícita**; evidências e parecer em [`docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) (rollback `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt`) e [`docs/COLETA_SELETIVA_SNMP.md`](./docs/COLETA_SELETIVA_SNMP.md). O script `apps/api/src/scripts/recover-snmp-counter-incident.ts` continua **dry-run por padrão** e só pode receber `--apply` com aprovação específica (a migration já está aplicada e a recuperação já foi executada; qualquer nova execução é idempotente, mas não deve ser feita sem autorização). Rollback por lote em `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/rollback-batch.sh` (snapshots `pilot.env.batch0..4`); pendências conhecidas: `DISCOVERY` raro com erro no `VTA-MX204-BGP-01` (não bloqueante), disco livre ~9 GB após a publicação de 2026-12-21 (o servidor partia de 12,89 GB; banco crescendo ~30 MB/h — revisão de retenção antes de expandir o piloto), `rxUtilization` e Fast Observer ainda baseados em `speedBps` nas 3 Vlanif (limitação conhecida), `PERSISTENCE_ERROR` transitório do Fast Observer em investigação (sem alteração de código). **SSH em MikroTik RouterOS (2026-12-21):** o teste de conectividade via canal `exec` (`system identity print`), o keepalive do `ssh2` desligado por padrão, a classificação de timeout de handshake como `TIMEOUT` e o bloqueio de comandos Huawei VRP em MikroTik foram implementados e **publicados na IMPLANTAR** em 2026-12-21 00:57 UTC na release **`ssh-mikrotik-340207dd`** (`SOURCE_SHA=340207dd8c4c23b64793a255fd4a9f0be3ba0dc5`, cherry-pick de `9123171d` sobre `0d5c5744`, sem migration; bundle `server.cjs` `5645a592…`; rollback `/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/README-rollback.txt`); o **Testar SSH** do `CCR 1036 - SERVIDOR` passou a responder `CONNECTED` com a identidade do RouterOS e a fonte SSH permaneceu `CONNECTED` no monitor de 60 min; a coleta seletiva/Vlanif de `c5d66acc` **não** foi incluída nessa release; interfaces de MikroTik continuam vindo apenas do SNMP; ver [`docs/SSH_MIKROTIK_ROUTEROS.md`](./docs/SSH_MIKROTIK_ROUTEROS.md) e [`docs/PUBLICACAO_SSH_MIKROTIK_20261221.md`](./docs/PUBLICACAO_SSH_MIKROTIK_20261221.md). **A VNT recebeu a mesma correção SSH MikroTik em 2026-12-21 15:07 UTC** (release `vnt-ssh-mikrotik-c0b56a5f`, backport na linhagem própria da VNT `vnt-hosts-perf-1feab410`; `/health` 200, `DeviceSourceHealth` inalterado; os 4 hosts MikroTik da VNT estão com `sshEnabled=false` → `test/ssh` responde `DISABLED`, sem teste ponta a ponta; SPEEDYWAY e ITOP não alteradas; ver `PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md` §17). **SSH somente leitura para o MCP (`ssh_read_host`, 2026-12-21):** **publicado e homologado na IMPLANTAR** (API `ssh-readonly-fix2-ea8397c4`, MCP `mcp-ssh-readonly-ce5b1f06`, 65 tools; sem migration; GO com ressalvas — Juniper MX204 NO-GO por SSH inacessível; não exposto nos perfis do gateway AION/HERMES) — tool única com enum fechado de 17 operações read-only (`VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `INTERFACE_DETAIL`, `OPTICAL_TRANSCEIVERS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `ARP_TABLE`, `MAC_TABLE`, `LLDP_NEIGHBORS`, `LOGS`, `ALARMS`, `VLAN`, `PING`, `TRACEROUTE`) para Huawei VRP, Juniper Junos e MikroTik RouterOS (`MPLS_LSP` indisponível no RouterOS; `MPLS_LDP` = `display mpls ldp peer/session`, `show ldp neighbor/session`, `/mpls ldp neighbor print`); a conta do `netvision-mcp` deve ser OPERATOR (preferível) ou ADMIN — VIEWER → 403; o prazo upstream explícito da tool é 90 s (não o default de 30 s; pior caso da API é 56 s = 2 seções × (8 s conexão + 20 s comando)); limite de concorrência 2 leituras SSH simultâneas por processo da API (excedente → `429 SSH_READ_BUSY`); a trava é na API (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`: allowlist positiva por fabricante, deny de verbos de escrita, sem texto livre, parâmetros tipados validados); rota `POST /api/hosts/:hostId/ssh/read` (RBAC ADMIN/OPERATOR, `no-store`, redação/truncamento, saúde SSH atualizada, credencial só no servidor); **nenhuma ferramenta administrativa/desconexão é exposta** — não remover essa garantia; ver [`docs/SSH_READONLY_MCP.md`](./docs/SSH_READONLY_MCP.md), [`docs/HOMOLOGACAO_SSH_READONLY_MCP.md`](./docs/HOMOLOGACAO_SSH_READONLY_MCP.md) e `docs/SEGURANCA.md` §5; rollback `/opt/netvision-auto-activate/rollback/ssh-readonly-{ce5b1f06,fix1-511035a9,fix2-ea8397c4}/README-rollback.txt`; incompatibilidades reais: V600 sem `OPTICAL_TRANSCEIVERS`/`ARP_TABLE`/`display memory-usage`, NE8000 V800 sem `OPTICAL_TRANSCEIVERS`, RouterOS 6.46.1 sem menu `mpls`; a tool só pode ser exposta ao gateway AION/HERMES por instrução explícita.
11. **AION/HERMES**: o worker/gate permanece pausado até autorização; nunca ativar janela, abrir porta, usar modelo real pago ou alterar firewall/WireGuard sem janela autorizada. Não duplicar a skill `netvision-graficos` no NetVision nem mover credenciais para o repositório. O fluxo operacional não pode usar inventário sintético de canários G00–G06.
12. **Ferramentas administrativas do MCP** (quando aplicável) não devem ser expostas no gateway de produção; verificar RBAC e allowlist antes de qualquer publicação.
13. **Configuração efetiva de processos systemd:** `EnvironmentFile=` sobrepõe `Environment=` do mesmo drop-in e de drop-ins distintos; entre vários `EnvironmentFile=`, o último da ordem efetiva vence. Para fixar uma flag por drop-in, usar `EnvironmentFile=` posterior (ou o arquivo autoritativo), nunca apenas `Environment=`. Ao diagnosticar flags (ex.: `MITIGATION_AUTO_*`), ler a configuração efetiva em `systemctl show -p Environment -p EnvironmentFiles` e em `/proc/<pid>/environ` (filtrando apenas chaves, sem imprimir segredos) em vez de confiar no conteúdo dos drop-ins; ver [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md). Diagnósticos de incidente devem ser somente leitura e registrar hipóteses não confirmadas como tais.

## 3. Estrutura e pontos de entrada

```text
apps/api/src/
  routes.ts                      composição HTTP (hosts, SNMP, BGP, MPLS, PPP, GRÁFICOS, AION)
  chart-aion-* / infrastructure/chart-aion/   integração AION/HERMES
  chart-dashboards-routes.ts / charts-routes.ts   dashboards, catálogo, resolve e query
  infrastructure/charts/         motor de consulta, inventário, agregações e séries
  infrastructure/virtual-interfaces/              interfaces virtuais, backfill e conversão
  infrastructure/snmp/           SnmpService, SnmpPoller, ParallelSnmpPoller, perfis, lease
  infrastructure/ppp/            coleta PPPoE/PPP existente
  infrastructure/persistence/    repositórios Prisma/demo e reconciliação de inventário
  infrastructure/mpls/           MPLS/VSI e diagnóstico via MCP dedicado
  infrastructure/ddos/           FAST e mitigação (não alterar sem autorização)
apps/web/src/                    Next.js; componentes charts/, uplinks/, clients/, físicos etc.
packages/shared/src/             contratos de gráficos, editor, AION, métricas e DTOs
tools/mcp-netvision/             MCP principal e MCP-VSI dedicado (socket)
deploy/                          install/update, systemd, nginx, retenção SNMP, segurança, pacotes
docs/                            documentação operacional, arquitetura e evidências
```

- **Núcleo genérico versus operadora**: o código e os documentos de instalação não devem depender de hostnames, IDs, IPs ou credenciais da IMPLANTAR. Catálogos específicos de operadora ficam em módulos de catálogo por operadora (ex.: `apps/web/src/components/uplinks/catalogs/`), nunca em regras genéricas.
- **Idioma**: documentação e mensagens operacionais em português; nomes de código/API conforme o padrão existente.

## 4. Regras de alteração de código

- Fazer mudanças cirúrgicas e completas; não misturar refatorações não relacionadas com correções.
- Respeitar TypeScript strict, Fastify 5, Zod e os padrões de injeção de dependência já existentes.
- Reutilizar ferramentas e scripts existentes antes de criar novos. Não adicionar dependências sem necessidade comprovada; se adicionar, atualizar o manifesto/lockfile.
- Em Prisma/PostgreSQL:
  - migrations devem ser aditivas e reversíveis quando possível; não reescrever migrations aplicadas;
  - `ifIndex` é `BigInt` em `Interface`, `MplsAc` e `MitigationTrafficObservation`; preservar conversões `BigInt ↔ number` nas bordas e nunca truncar valores altos;
  - o down SQL de `20261217180000_ifindex_bigint` **nunca** deve ser executado após existirem valores > INT4;
  - Counter64 sentinela/fora de int8 (`> 9223372036854775807`) deve ser descartado sem virar zero ou tráfego falso;
  - alterações de schema exigem teste em schema/transação separada, backup e autorização.
- Em SNMP:
  - não inventar OIDs, perfis, sessões ou valores; usar perfis e MIBs oficiais já catalogados (`docs/SNMP_PROFILES_AND_ENRICHMENT.md`);
  - preservar continuidade RX/TX, distinção zero real × ausência de dados, tratamento de reset/wrap e limite de capacidade;
  - tarefas auxiliares (óptica, MPLS, PPP, BGP) têm cadência própria e não devem herdar automaticamente a cadência de tráfego;
  - qualquer persistência em modo paralelo precisa do lease válido (`SnmpLeaseGuard`/fence).
- Em GRÁFICOS/interfaces virtuais:
  - não alterar tolerâncias de equivalência (5% médio / 12% hora) para forçar conversões;
  - não converter agregações sem validação e backup; preservar referências, painéis e histórico;
  - limites do editor (512 painéis, 96 seções, 64 KiB/seção, 1 MiB/dashboard) são diferentes dos limites do AION (64 painéis / 76 operações por mensagem); não confundir.
- Em AION/HERMES:
  - contrato vigente `0.2.0` (wire/`targetRelease` `netvision-charts-contract-0.2.0`); Bearer e HMAC são credenciais separadas, com `keyId` e rotação de até duas chaves;
  - o NetVision valida e executa localmente as ferramentas `charts_*` (allowlist + Zod + validador de dashboard + inventário da operadora); nunca executar ferramenta no HERMES;
  - `final_draft` exige `draftDigest`; não há fallback entre provedores nem downgrade para 0.1.0;
  - qualquer mudança de protocolo precisa de compatibilidade explícita e testes cruzados; G08-A é apenas prova de viabilidade, não autorização para injetar contexto no worker.

## 5. Testes, build e validação

Executar o menor comando que cobre a alteração; escalar para a suíte completa apenas quando necessário.

```bash
# API — arquivo direcionado (exemplo; executar via workspace)
npm test -w @gmj/api -- --run src/infrastructure/snmp/snmp-parallel-poller.test.ts

# Typecheck e build dos workspaces
npm run typecheck
npm run build

# API completa (quando a alteração exigir)
npm test -w @gmj/api -- --run

# Web
npm test -w @gmj/web -- --run

# MCP (o script npm padrão roda só server.test.ts; para a suíte completa)
node --import tsx --test tools/mcp-netvision/src/server.test.ts tools/mcp-netvision/src/vsi-dedicated.test.ts tools/mcp-netvision/src/vsi-tools.test.ts tools/mcp-netvision/src/vsi-dedicated-listen.test.ts
```

- Testes que dependem de PostgreSQL/laboratório podem ficar `skipped` quando `DATABASE_URL`/fixtures externas não existem; registrar claramente como skipped, nunca como falha de produto.
- Testes de fixtures externas (ex.: `hermes-endpoint-g04b.cross.test.ts`) devem usar fixtures compatíveis com o contrato atual; não alterar contratos operacionais para satisfazer testes antigos.
- Para alterações em scripts de deploy/rollback, validar sintaxe (`bash -n`) e testar em ambiente controlado; não executar em produção sem autorização.
- Verificar `git diff` e `git status` antes de commitar; não incluir artefatos de build, logs, `.env` ou dumps.

## 6. Publicação e rollback (somente com autorização específica)

Procedimento mínimo para qualquer publicação futura na IMPLANTAR (ou outra instalação):

1. Confirmar branch/commit, ler o estado atual e preparar backup completo verificado (`pg_dump -Fc` + `pg_restore --list` + `.sha256` + manifesto) e backup dos drop-ins.
2. Executar preflight (espaço livre, WAL, locks, serviços, migrations, ausência de operações BGP/mitigação em andamento, allowlist/feature flags).
3. Publicar em release versionada e drop-in systemd; **após restart da API, reiniciar/validar explicitamente** `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi` e `netvision-mcp-readonly`, porque o restart da API pode derrubá-los (`Requires=`/`PartOf=`).
4. Validar `/health` da API, Web, MCP/MCP-VSI, Fast Observer, PostgreSQL, amostras recentes, dashboards/interfaces virtuais, ausência de erros level ≥ 50 e serviços ativos.
5. Manter rollback de aplicação imediatamente disponível (trocar drop-in/release, sem `DROP` de schema). Registrar causa e resultado se acionado.
6. Não executar rollback destrutivo de schema após BIGINT com valores > INT4.
7. Releases/publicações com rollback pronto: exemplos recentes em `/opt/netvision-auto-activate/rollback/` (`ssh-mikrotik-340207dd`, `snmp-selective-41b1cdd1` — coleta SNMP seletiva + Vlanif + SSH MikroTik; desligar a coleta seletiva é `SNMP_POLL_SELECTIVE_ENABLED=false` em `/etc/netvision-snmp-pilot/selective.env` + restart da API). Evidências em `/var/backups/netvision/`; [`docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md).

Detalhes e caminhos da IMPLANTAR estão em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md), [`docs/CONSOLIDACAO_IMPLANTAR.md`](./docs/CONSOLIDACAO_IMPLANTAR.md) e [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md).

## 7. Obrigação de atualizar a documentação

Toda alteração relevante de código, configuração, schema, procedimento operacional ou lição aprendida deve atualizar a documentação no mesmo commit/PR:

- atualizar [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) quando mudar estado, versão publicada, homologação ou pendência;
- atualizar [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) com data, commit, decisão, problema, correção e evidência;
- atualizar o guia temático correspondente (`docs/…`) e o índice [`README.md`](./README.md);
- Não criar documentos duplicados ou contraditórios; reaproveitar e atualizar os existentes. Relatórios históricos não devem ser apagados, mas devem apontar para o documento atual quando estiverem superados;
- Nunca registrar segredos, credenciais ou dados sensíveis em documentação, mesmo em exemplos.

## 8. Restrições específicas deste repositório

- **Branch de trabalho atual**: `consolidation/graficos-implantar-20261217`.
- **Branch de integração candidata**: `prep/integracao-main-20261217` (sem merge automático na `main`).
- **Checkout oficial protegido**: `C:\projetos\GMJ-NetVision` (branch `feature/physical-ne40e-m2k-b`, 115 alterações locais protegidas fora do repositório).
- **Produção IMPLANTAR**: somente leitura salvo autorização; releases ativas e rollback em `/opt/netvision-auto-activate/` e `/opt/GMJ-NetVision-web-responsive/`; evidências em `/var/backups/netvision/`.
- **Não** repetir auditorias já concluídas sem necessidade; consultar os documentos consolidados primeiro.

## 9. MCP consolidado, compatibilidade SSH e duas operadoras (2026-12-21)

- **Fonte oficial do MCP (65 tools):** `tools/mcp-netvision/src/server.ts` (34), `src/engineering-tools.js` (23, copiado para `dist/` por `scripts/copy-assets.cjs`) e `src/vsi-tools.ts` (8). `npm run build` em `tools/mcp-netvision` produz o MCP completo — **nao** usar `scripts/patch-ssh-readonly.cjs` no build normal (ele so existe para eventual bundle legado e ja emite o schema `.strict()`).
- **Versoes fixadas** para reproduzir o contrato publicado: `@modelcontextprotocol/sdk 1.30.0` e `zod 3.25.76` (aninhados em `tools/mcp-netvision/node_modules`); nao atualizar sem revalidar `tools/list` contra o publicado.
- **`ssh_read_host`:** schema MCP estrito (`SSH_READ_HOST_INPUT_SCHEMA`, `.strict()`): campo extra como `command` e rejeitado antes de qualquer chamada a API/SSH. Operacao sempre vira template fixo no backend (`apps/api/src/infrastructure/ssh/ssh-readonly-policy.ts`).
- **Compatibilidade SSH por plataforma:** `resolveSshReadonlyPlatform` classifica Huawei S6750 (V600), NE8000 (V800), S6730/S6720 (V200), generico, Juniper e MikroTik; capacidade nao homologada responde `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (422) antes de abrir SSH. Ver [`docs/COMPATIBILIDADE_SSH_FABRICANTES.md`](./docs/COMPATIBILIDADE_SSH_FABRICANTES.md). Nao adicionar comando sem evidencia de campo/homologacao.
- **Identidade de equipamentos:** `apps/api/src/infrastructure/ssh/device-identity-resolver.ts` e deterministico e fail-closed (sem IA). **Aplicado na IMPLANTAR em 2026-12-21:** 10 hosts com `vendor`/`model` corrigidos por evidencia SNMP (`sysObjectID`), `BHE-VTA-6730-MPLS-02` mantido `UNRESOLVED`. Em outra operadora, aplicar somente com aprovacao propria e evidencia propria.
- **Conta de servico:** nao remover/rebaixar `admin`; `svc-mcp-operator` (OPERATOR) esta **ativa na IMPLANTAR** desde 2026-12-21 via drop-in `EnvironmentFile=/etc/netvision/mcp-operator.env` (`0600 root`) e **nao** entra em `VSI_MCP_SERVICE_ACCOUNTS` (o bloqueio central a restringiria a `/api/vsi-mcp/*`). O MCP operacional nao expoe as 15 tools de desenvolvimento (`repo_*`, `run_*`, `prisma_*`, `env_status`, `api_health`, `service_*`) nem as 8 de disparo/escrita. **Gateway v4** (`tools/mcp-gateway/mcp_gateway.py`, SHA-256 `74bda933...`): perfil `ssh_readonly` (`ssh_read_host`, `list_hosts`, `get_host`) + `ssh_limits` do Sec. 11 de `SSH_READONLY_MCP.md`; `hermes-implantar` = `diagnostico+ssh_readonly` (**35 tools**; token inalterado); `openai-tunel` sem SSH. `gateway.json` so muda com aprovacao; nada disso foi aplicado na ITOP/VNT/SPEEDYWAY.
- **VNT (diagnostico 2026-12-21, nada alterado):** MCP principal com 64 tools sem `ssh_read_host`, gateway v3 com 33 tools, API sem rota SSH read-only; `initialize` `0.7.0` e constante (nao identifica release). Publicar somente depois dos Gates V1–V3 de [`docs/DIAGNOSTICO_VNT_SSH_READONLY_20261221.md`](./docs/DIAGNOSTICO_VNT_SSH_READONLY_20261221.md); preservar as 33 tools atuais, Web responsiva, `NETVISION_OPERATOR=VNT` e `PPPOE_FRESHNESS_WINDOW_SECONDS=600`; nao habilitar SSH nos MikroTik; RAM critica (API RSS 4,7 GB) e banco 33 GB sem dump atual; `S5732`/`S5700`/`NE40` antigo exigem homologacao/ajuste de catalogo.
- **Duas operadoras:** IMPLANTAR e a referencia; a ITOP so recebe publicacao depois de homologacao propria e aprovacao do [`docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md). **Fase A concluida na IMPLANTAR e Fase B somente leitura concluida na ITOP (2026-12-21);** a Fase C (publicacao ITOP) depende dos Gates G1-G3 de [`docs/PLANO_PUBLICACAO_ITOP.md`](./docs/PLANO_PUBLICACAO_ITOP.md) (merge de `feature/vsi-ldp-discovery`/`BGP_TRANSIT` no repo oficial + reconciliacao de migrations `localAs` + diff API/Web + backup proprio + aprovacao). Nunca replicar IDs, equipamentos, credenciais, bundle, `.env` ou `gateway.json` entre operadoras; nao copiar `dist` da IMPLANTAR. VNT e SPEEDYWAY fora do escopo. Relatorio da publicacao: [`docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md); ITOP: [`docs/DIAGNOSTICO_ITOP_20261221.md`](./docs/DIAGNOSTICO_ITOP_20261221.md).

## 10. Identificacao inteligente de circuitos (`resolve_circuit` v2), SSH Fase 6 e baseline Hermes (2026-12-22 — codigo local, NADA publicado)

- **Fonte oficial:** [`docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md`](./docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md) (contrato v2, OIDs, fabricantes, regras de corretude, cache, SSH, exemplos Hermes, limitacoes, propostas de migration, homologacao e GO/NO-GO). O v1 em [`docs/PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md`](./docs/PROPOSTA_IDENTIFICACAO_CIRCUITOS_20261222.md) fica como historico; nao usar `FOUND`/`vlanEvidence` (contrato v1 removido).
- **Implementacao:** `packages/shared/src/circuit-resolver.ts`, `apps/api/src/application/circuit-resolver-service.ts`, `apps/api/src/circuit-resolver-routes.ts`, registro em `apps/api/src/routes.ts`, tool MCP `resolve_circuit` em `tools/mcp-netvision/src/server.ts` (+ `scripts/patch-resolve-circuit.cjs` e copia em `deploy/vnt-backport-ssh-readonly/`). 66 tools locais; publicadas continuam 65.
- **Regras que NAO podem ser quebradas:** unidade logica NUNCA e VLAN (`vlan.outer/inner.status` so vira `CONFIRMED` com fonte comprovada; unidade vira `vlan.inference` `LOGICAL_UNIT_ONLY`/`LOW`); banda contratada e SEMPRE `UNKNOWN` e nunca inferida da velocidade fisica/LAG; `IDLE` != falha; `UP` != trafego; trafego zero != indisponibilidade; `MULTIPLE_CIRCUITS` (redundancia legitima) != `AMBIGUOUS`; o resolvedor NUNCA abre SSH (teste ao vivo e chamada explicita a `ssh_read_host` via `answer.recommendedTest`); SNMP sob demanda so em categoria `AUXILIARY`, com cache, dedupe in-flight, falha nao cacheada e teto de 20 walks por resolucao; `STALE` nunca e apresentado como atual.
- **SSH:** `SSH_READ_BUSY` e estado de execucao (nao grava `DeviceSourceHealth` como FAILED/TIMEOUT/AUTH); `timeoutMs` limitado pelo orcamento restante; secao nao iniciada = `NOT_EXECUTED` + `budgetExhausted` (nunca parcial como completa). Portao por host (`getSharedSshHostGate`) e por processo: documentar a limitacao multi-processo; nao criar lease persistente sem aprovacao.
- **Baseline Hermes (anterior a publicacao):** BGP IPv4/IPv6 ESTABLISHED, `ae0.3045` UP/UP, RX 59,3 Mbps / TX 616 Mbps, `VERSION`/`PING` 2x `SSH_TIMEOUT` ~8 s, retry 60 s, schema sem `source`, nenhum PING executado, 0,15% sobre o LAG de 400 Gbps. Evidencia `itop-mx204-diag/evidence.jsonl` fica FORA do Git. Nao repetir a investigacao de firewall sem nova evidencia.
- **Nao fazer sem aprovacao:** publicar API/MCP, alterar `gateway.json`/Hermes, aplicar as migrations propostas (`BgpPeer.localAddress/routingInstanceId`, `InterfaceAddress`, `InterfaceL2Evidence`, `CircuitIdentityCache`), expor `resolve_circuit` a Hermes/AION, tocar no worktree do Opus (`C:\projetos\GMJ-NetVision-host-credential`) ou no checkout protegido (`C:\projetos\GMJ-NetVision`, 115 alteracoes).
