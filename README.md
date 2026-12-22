# GMJ NetVision

Plataforma ISP map-first para inventário, descoberta de topologia, coleta SNMP/SSH (incluindo perfis de coleta seletiva por interface — ver [`docs/COLETA_SELETIVA_SNMP.md`](./docs/COLETA_SELETIVA_SNMP.md)), séries históricas, alarmes, mitigação DDoS, dashboards editáveis (**GRÁFICOS**), interfaces virtuais e edição assistida por IA (**AION/HERMES**).

- **Estado atual, versões publicadas e pendências:** [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md).
- **Regras obrigatórias para agentes:** [`AGENTS.md`](./AGENTS.md).
- **Cronologia e decisões:** [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md).
- **Próximos passos e critérios de aprovação:** [`ROADMAP.md`](./ROADMAP.md).
- **Monitoramento PPPoE (total agregado por SNMP GET, sem WALK periódico de sessões e exclusão de interfaces dinâmicas):** [`docs/PPPOE_MONITORAMENTO.md`](./docs/PPPOE_MONITORAMENTO.md).

> **Aviso operacional (IMPLANTAR) — histórico de 2026-12-18 (superado pelas atualizações de 19–21/12 registradas em `ESTADO_DO_PROJETO.md` e nos documentos de publicação):** o coletor SNMP paralelo está ativo com **8 equipamentos em allowlist** (4 do piloto + 4 do Lote 1), concorrência 4 e tráfego a cada 180 s. Em **2026-12-18 18:47–18:48 UTC** foram publicadas e homologadas na IMPLANTAR com parecer **GO** as correções P0/P1 (API `snmp-counter-integrity-c71fd0e1`, Fast Observer `rc-c71fd0e1…`, migration `20261218120000_snmp_counter_integrity`, governador compartilhado fail-closed). Na continuidade de 18/12: **recuperação histórica executada e homologada** (API ativa `snmp-metric-separation-55d8cb3b`, retenção `55d8cb3b…`; 3.838 linhas quarentenadas, 1.812 buckets preservados, 937 buckets alterados, **0 alteração em erros/descartes**; ver [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) §4); **diagnóstico de rede da Fase 2** com 0 % de perda em gateway/hops/18 hosts acessíveis, mas causa raiz do incidente de 18/12 **não confirmada**; **nova tentativa do Lote 2** (12 hosts, 22:03–23:11 UTC) com 642/642 tarefas OK, 60.639 amostras 100 % Counter64/HC, governador sem starvation, Fast Observer saudável (espelho, 0 novos fallbacks) e 31 virtuais 620/620 validadas, mas **NO-GO estrito** por p95 de cadência >230 s em 2 hosts (`BHE-VTA-6730-MPLS-03` 239,07 s; `BHE-VTA-NE40-BRAS-01` 230,68 s) e **rollback individual às 23:11:07 UTC** para `batch1` (8 hosts). **Lotes 3–4 não foram aplicados**, a expansão permanece **pausada** até decisão sobre a cauda de jitter/agendamento e a **coleta de 60 s não foi implementada**. Nenhuma outra operadora, equipamento, AION/HERMES, Web ou política de automação foi alterado. Detalhes em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) §Continuidade 2026-12-18 e [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md) §8. Nada neste repositório autoriza deploy, migration, restart, alteração de equipamento, desconexão PPPoE ou alteração de outras operadoras. O worker/gate AION/HERMES permanece **pausado**.

## 1. Estado resumido (consolidado em 2026-12-21)

- **IMPLANTAR (atualizado em 2026-12-21)**: API **`snmp-selective-41b1cdd1`** (bundle `e585d9d0…`; inclui coleta seletiva por interface + agendador determinístico + SSH MikroTik + correção Vlanif; releases anteriores preservadas para rollback), retenção **`55d8cb3b…`** (bundle `08060885…`), Fast Observer `rc-c71fd0e1…` (bundle `dd4ef246…`, `mode=OBSERVE`), Web **`545eda08…`** (com a área **Coleta SNMP**), PostgreSQL 18.7 com **57 migrations** (`20261220120000_snmp_selective_collection` aplicada em 12:51:53 UTC), `ifIndex` BIGINT preservado, **31 interfaces virtuais ativas/READY a 180 s**, `CLIENTES` v30/115 painéis, `UPLINKS BGP` v4/372 painéis, OLT Huawei MA5800-X15 com 76 interfaces/64 GPON, **piloto de coleta seletiva de 60 s ativo em 15 interfaces de 6 hosts** (0,133 req/s). Recuperação histórica aplicada: **3.838 linhas quarentenadas, 1.812 buckets em backup, 937 buckets alterados, 0 alteração em erros/descartes**, 2 `SnmpRecoveryRun`.
- **Coletor SNMP paralelo e governador**: **18 hosts em allowlist** (Lotes 1–4 homologados em 19–20/12/2026; release `snmp-scheduler-0d5c5744`; ver `ESTADO_DO_PROJETO.md`), lease PostgreSQL (`SnmpHostLease`, TTL 60 s/heartbeat 20 s/fencing), descoberta e tarefas auxiliares separadas; `BHE-VTA-6730-MPLS-02` segue `FAILED` (preexistente) e fora da allowlist. Governador global compartilhado API↔Fast Observer em `/run/netvision-snmp/governor-budget.json` (`0660`, grupo `netvision-snmp`), fail-closed (`SNMP_RATE_LIMIT_BUDGET_REQUIRED=true`), 12 req/s, rajada 24, 8 em voo globais/2 por host, categorias 45/20/10/25 (2,67–2,88 req/s efetivos na janela de 18 hosts, FAST nunca zerado). **Coleta SNMP seletiva por interface** (perfis 60/120/180/300/600 s + personalizados, GET direcionado sem WALK, ownership único, área Web **Coleta SNMP**, API `/api/snmp/collection/*`, evidência `Vlanif`/`Vlan`) foi **implementada em 2026-12-20 e publicada e homologada na IMPLANTAR em 2026-12-21** (release API `snmp-selective-41b1cdd1` + Web `545eda08…`, migration aditiva `20261220120000_snmp_selective_collection` aplicada — 57 migrations, `SNMP_POLL_SELECTIVE_ENABLED=true`, piloto de **15 interfaces em 6 hosts a 60 s**; 3 fixes de agendamento descobertos na homologação: `752ee308`, `e98d149f`, `41b1cdd1`; flag default do código continua `false`); ver [`docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) e [`docs/COLETA_SELETIVA_SNMP.md`](./docs/COLETA_SELETIVA_SNMP.md). A VNT recebeu apenas a correção SSH MikroTik em release própria (`vnt-ssh-mikrotik-c0b56a5f`, 2026-12-21 15:07 UTC); SPEEDYWAY e ITOP não foram alteradas. Evidências históricas das correções P0/P1 e expansão em [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md), [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) §4, [`docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md) e [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).
- **AION/HERMES**: contrato 0.2.0, provider `gmj-aion`, UI “Criar com AION” (ADMIN/flag de build), G07-C2 (900 s/300 s, 64 ferramentas/mensagem, 12/rodada); código publicado no consolidado; worker/gate HERMES pausado. G08-A (resolvedor de contexto) apenas preparado em laboratório.
- **MCP/PPPoE**: `get_pppoe_summary` disponível somente leitura (contagem já coletada por SNMP); `search_pppoe_sessions` e histórico **indisponíveis por decisão** até existir coleta real comprovada. **SSH somente leitura no MCP (`ssh_read_host`) — publicado e homologado na IMPLANTAR em 2026-12-21:** tool única com enum fechado de 17 operações read-only para Huawei VRP, Juniper Junos e MikroTik RouterOS (inclui `MPLS_LDP`/`MPLS_LSP`, `PING` e `TRACEROUTE`), allowlist positiva por fabricante + deny de escrita na API (`POST /api/hosts/:hostId/ssh/read`), limite de 2 leituras simultâneas. Release API **`ssh-readonly-fix2-ea8397c4`**, MCP **`mcp-ssh-readonly-ce5b1f06`** (65 tools = 64 anteriores + `ssh_read_host`). Parecer: **GO com ressalvas** (S6730 17/17; S6750/NE8000 com incompatibilidades pontuais; MikroTik parcial; **Juniper MX204 NO-GO** — SSH inacessível); exposto ao cliente Hermes da IMPLANTAR desde a publicação consolidada de 2026-12-21 (gateway v4, perfil `ssh_readonly`: 35 tools = 33 + `get_pppoe_online` + `ssh_read_host`, com os limites do §11; `openai-tunel` sem SSH). Ver [`docs/SSH_READONLY_MCP.md`](./docs/SSH_READONLY_MCP.md) e [`docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md) e [`docs/HOMOLOGACAO_SSH_READONLY_MCP.md`](./docs/HOMOLOGACAO_SSH_READONLY_MCP.md). **Consolidação do MCP — PUBLICADA na IMPLANTAR em 2026-12-21 (releases `mcp-consolidado-aeb6dd9f` de API e MCP):** as 65 tools são produzidas pelo build normal de `tools/mcp-netvision` (sem patch manual em `server.js`), com `tools/list` idêntico ao anterior (`contractDiffs=[]`); conta `svc-mcp-operator` (OPERATOR) ativa; 10 hosts com `vendor`/`model` corrigidos; gateway v4 com `ssh_readonly` e limites do §11; `ssh_read_host` ganhou schema `.strict()` (campo `command` extra rejeitado antes de qualquer SSH); o catálogo SSH passou a diferenciar famílias Huawei (V600/V800/V200) com `OPERATION_NOT_SUPPORTED_FOR_PLATFORM` (422) e resolvedor determinístico de identidade SNMP foi aplicado (10 hosts corrigidos + 1 sem evidência, mantido UNRESOLVED). Homologação SSH real pós-publicação: S6730 V200 17/17; S6750 V600 15/17; NE8000 V800 16/17; RouterOS 6.46.1 13/17 (+3 422 por desenho + MPLS ausente); MX204 inacessível; OLT/UNRESOLVED 422 fail-closed. Ver [`docs/CATALOGO_MCP_NETVISION.md`](./docs/CATALOGO_MCP_NETVISION.md) e [`docs/COMPATIBILIDADE_SSH_FABRICANTES.md`](./docs/COMPATIBILIDADE_SSH_FABRICANTES.md). Plano de publicação em duas operadoras (IMPLANTAR → ITOP): [`docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md).
- **Repositório**: branch oficial de consolidação `consolidation/graficos-implantar-20261217`; candidato de integração `prep/integracao-main-20261217` (sem merge na `main`); checkout oficial `C:\projetos\GMJ-NetVision` preservado com as 115 alterações locais de `feature/physical-ne40e-m2k-b`.

## 2. Documentação — índice central

### 2.1 Governança, estado e histórico

| Documento | Conteúdo |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | regras para agentes, restrições de segurança, estrutura, testes, publicação e obrigação de documentar |
| [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) | estado real, versões publicadas, homologações em andamento, pendências e feature flags |
| [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) | evolução cronológica, decisões técnicas, commits, problemas, correções e evidências |
| [`ROADMAP.md`](./ROADMAP.md) | concluído, em homologação, próximas melhorias, dependências e critérios de aprovação |

### 2.2 Módulos e operação

| Documento | Conteúdo |
| --- | --- |
| [`docs/GRAFICOS_MODULO.md`](./docs/GRAFICOS_MODULO.md) | arquitetura completa do módulo GRÁFICOS: dashboards, templates, editor, seções/painéis, séries, catálogo de métricas, 24 h, RBAC, limites, endpoints, instalação |
| [`docs/GRAFICOS_OPERACAO.md`](./docs/GRAFICOS_OPERACAO.md) | operação/homologação em produção: 31 virtuais, painéis convertidos, candidatos, exceções e rollback |
| [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md) | arquitetura de virtuais, revisões, backfill, retenção, alinhamento, equivalência 5%/12%, gestão Web, evidências |
| [`docs/UPLINKS_BGP.md`](./docs/UPLINKS_BGP.md) | dashboard UPLINKS BGP, catálogo por operadora, painéis e API somente leitura |
| [`docs/INVENTARIO_INTERFACES.md`](./docs/INVENTARIO_INTERFACES.md) | interfaces fantasmas, reconciliação completa × parcial, `UNKNOWN`, reutilização de ifIndex, `ifIndex` sintético, OLT X15/BIGINT/Counter64 |
| [`docs/HOST_INVENTORY.md`](./docs/HOST_INVENTORY.md) | modelo de hosts/fontes, importação Zabbix, descoberta incremental, busca global, limitações atuais |
| [`docs/UNKNOWN_INTERFACE_PANELS.md`](./docs/UNKNOWN_INTERFACE_PANELS.md) | revisão dos 9 painéis/8 interfaces UNKNOWN e ausência de substitutas comprovadas |
| [`docs/INVENTARIO_AC_OBSOLETOS_SNMP.md`](./docs/INVENTARIO_AC_OBSOLETOS_SNMP.md) | achado separado de ACs possivelmente obsoletos na persistência MPLS |
| [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md) | detalhe técnico da migration BIGINT, OLT X15, hotfix Counter64, publicação e rollback |

### 2.3 Coletores SNMP, retenção e banco

| Documento | Conteúdo |
| --- | --- |
| [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md) | arquitetura sequencial × paralela, lease/fencing/heartbeat, tarefas, perfis/fabricantes, flags, evolução e rollback |
| [`docs/SSH_MIKROTIK_ROUTEROS.md`](./docs/SSH_MIKROTIK_ROUTEROS.md) | **SSH em MikroTik RouterOS (publicado na IMPLANTAR em 2026-12-21)**: causa do `SSH connection timeout` (keepalive `keepalive@openssh.com` ignorado pelo RouterOS + shell sem prompt), teste de conectividade via canal `exec` (`system identity print`), keepalive do `ssh2` desligado por padrão, classificação de timeout de handshake, bloqueio de comandos VRP em MikroTik e checklist de atualização das demais operadoras |
| [`docs/SSH_READONLY_MCP.md`](./docs/SSH_READONLY_MCP.md) | **SSH somente leitura para o MCP — `ssh_read_host` (publicado e homologado na IMPLANTAR em 2026-12-21)**: tool única com enum fechado de 17 operações, catálogo de comandos por fabricante (Huawei VRP, Juniper Junos, MikroTik RouterOS; inclui `MPLS_LDP`/`MPLS_LSP`, `PING`/`TRACEROUTE`), API `POST /api/hosts/:hostId/ssh/read`, allowlist + deny de escrita, validação de parâmetros, redação/truncamento, RBAC, concorrência, limitações e testes |
| [`docs/HOMOLOGACAO_SSH_READONLY_MCP.md`](./docs/HOMOLOGACAO_SSH_READONLY_MCP.md) | **Homologação real do `ssh_read_host` — IMPLANTAR (2026-12-21)**: releases (`ssh-readonly-fix2-ea8397c4` / `mcp-ssh-readonly-ce5b1f06`, 65 tools), auditoria de segurança, matriz de compatibilidade por modelo/firmware (S6730 V200, S6750 V600, NE8000 V800, RouterOS 6.46.1, MX204 NO-GO), incompatibilidades e alternativas, tempos, 9+21 testes negativos, impacto operacional, rollback e instalação em outras operadoras |
| [`docs/CATALOGO_MCP_NETVISION.md`](./docs/CATALOGO_MCP_NETVISION.md) | **catálogo das 65 ferramentas MCP consolidadas no código-fonte (2026-12-21) + `resolve_circuit` v2 local (66ª, não publicada)**: origem por arquivo, entrada, contrato, papel mínimo, exposição recomendada ao gateway, comparação `tools/list` build × publicado, auditoria RBAC e proposta de conta de serviço OPERATOR |
| [`docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md`](./docs/IDENTIFICACAO_INTELIGENTE_CIRCUITOS.md) | **`resolve_circuit` v2 (2026-12-22, código local — NÃO publicado)**: arquitetura, contratos HTTP/MCP, fontes e OIDs (IP-MIB RFC 4293/1213, IPV6-MIB, `jnxBgpM2PeerState`), fabricantes, regras de corretude (unidade lógica ≠ VLAN, QinQ, `MULTIPLE_CIRCUITS` × `AMBIGUOUS`, `STALE`), capacidade física/LAG/lógica × banda contratada (`contracted` sempre `UNKNOWN`), cache e orçamento, SSH Fase 6 (`SSH_READ_BUSY` fora da saúde, `NOT_EXECUTED`), exemplos Hermes, limitações, propostas de migration aditivas, baseline real do Hermes e plano de homologação/GO-NO-GO por operadora |
| [`docs/COMPATIBILIDADE_SSH_FABRICANTES.md`](./docs/COMPATIBILIDADE_SSH_FABRICANTES.md) | **compatibilidade SSH por fabricante/família/modelo/firmware**: Huawei V200 × V600 (S6750) × V800 (NE8000), Juniper MX204, MikroTik v6/v7, `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`, resolvedor determinístico de identidade e diagnóstico dos 11 hosts sem vendor/model |
| [`docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./docs/PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md) | **plano de implantação em duas operadoras (IMPLANTAR referência → ITOP)**: pré-requisitos, checklist read-only da ITOP, isolamento, backups/rollback independentes, gates de aprovação; Fase A concluída na IMPLANTAR e Fase B concluída na ITOP em 2026-12-21, ITOP não publicada |
| [`docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md) | **publicação definitiva do MCP consolidado, gateway v4 (`ssh_readonly`), conta `svc-mcp-operator`, identidade dos 10 hosts e homologação SSH real — IMPLANTAR (2026-12-21)**: versões/hashes, backup/rollback, matriz real por fabricante/firmware, testes negativos, limites e validações do gateway, 20 consultas de homologação com fonte identificada, monitoramento pós-publicação, pendências |
| [`docs/DIAGNOSTICO_ITOP_20261221.md`](./docs/DIAGNOSTICO_ITOP_20261221.md) | **diagnóstico ITOP — Fase B somente leitura (2026-12-21)**: versões reais (API/Web/MCP/gateway v3), 33 tools expostas ao Hermes, ausência de `ssh_read_host`/endpoint SSH na API, 63 tools no MCP, inventário/firmwares (S6730/H, S6730S, NE40E-M2K-B, NE8000 M4, CCR1072), banco/migrations (divergências `localAs`/`BGP_TRANSIT`), RBAC (`aion-svc` VIEWER), `initialize` 0.7.0 constante, backups |
| [`docs/PLANO_PUBLICACAO_ITOP.md`](./docs/PLANO_PUBLICACAO_ITOP.md) | **plano específico de publicação na ITOP**: merge de `feature/vsi-ldp-discovery`/`BGP_TRANSIT` no repo oficial, reconciliação de migrations validada em cópia restaurada, decisão Web, backup/rollback independentes, conta OPERATOR, gateway v4, homologação SSH real dos novos modelos, monitoramento e Gates G1–G3 (nada publicado) |
| [`docs/DIAGNOSTICO_VNT_SSH_READONLY_20261221.md`](./docs/DIAGNOSTICO_VNT_SSH_READONLY_20261221.md) | **VNT — diagnóstico somente leitura da integração SSH READ-ONLY no MCP e plano de publicação (2026-12-21, nada alterado)**: versões reais (API `vnt-ssh-mikrotik-c0b56a5f`, MCP `mcp-pppoe-online-20261213` com 64 tools, gateway v3 com 33 tools, `initialize` 0.7.0 constante), ausência de endpoint/tool, inventário das 33 tools, paridade com o consolidado (64 + `ssh_read_host` = 65; 35 migrations idênticas + 22 aditivas), equipamentos/firmwares (S5732/S5700/NE40 antigo), riscos (RAM/disco/sem dump), Opções A/B, Gates V1–V3 |
| [`docs/DIAGNOSTICO_MEMORIA_API_VNT_20261221.md`](./docs/DIAGNOSTICO_MEMORIA_API_VNT_20261221.md) | **VNT — diagnóstico do consumo de ~4,7 GB de RSS do `netvision-api` (2026-12-21, somente leitura)**: processo único PID 570882/16 threads (não é conjunto), RSS/PSS/privada/HWM, swap/PSI, evolução em serra (+148 MB em 3 min sem requests de mapa), heap indisponível sem inspector (limite default 2.240 MB → ≥~2,3–2,4 GB fora do heap), poller SNMP sequencial sobre host de 11.549 interfaces (ciclo ~4m48s), `listHosts`/mapa/public view com 14.882 interfaces (max 164 s), 21+ `PrismaClient`/47 conexões vs singleton/10 na IMPLANTAR, banco 33 GB/108,8 M linhas/4,08 TB temp, diferenciação vazamento × pico × retenção × consumo efetivo e recomendações não executadas |
| [`tools/mcp-gateway/README.md`](./tools/mcp-gateway/README.md) | **gateway MCP somente leitura — código-fonte oficial (v4)**: `mcp_gateway.py` (byte a byte igual ao publicado, SHA-256 `74bda933…`), `test_gateway.py`, perfis (`leitura`, `diagnostico`, `ssh_readonly`), `BLOCKED`, `ssh_limits`, CLI e instalação |
| [`docs/PUBLICACAO_SSH_MIKROTIK_20261221.md`](./docs/PUBLICACAO_SSH_MIKROTIK_20261221.md) | **publicação e homologação real da correção SSH MikroTik na IMPLANTAR (2026-12-21)**: release `ssh-mikrotik-340207dd` (cherry-pick `9123171d` sobre `0d5c5744`, sem migration), preflight/backup, drop-in, `Testar SSH` do `CCR 1036 - SERVIDOR` → `CONNECTED` com identidade, monitor de 60 min e rollback |
| [`docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./docs/OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md) | **agendamento determinístico por slot (jitter residual 1 %), métricas separadas (fila/governador/coleta/intervalo), testes, publicação, investigação das divergências virtuais e dos gaps do Fast Observer, homologação e portabilidade** |
| [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) | **diagnóstico somente leitura do incidente do Lote 2 (16:31 UTC)**: estado atual, cronologia/rede, carga dos coletores, API/MCP-VSI/Fast, integridade do tráfego (49.152 Gbps/32 bits), cadência AUTO de virtuais, proposta de agendamento planejado, plano de correção P0/P1/P2 e evidências |
| [`docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./docs/PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md) | **publicação e homologação real das correções P0/P1 na IMPLANTAR**: preflight, backup verificado, release API/observer, migration 56, governador compartilhado fail-closed, validação em produção, homologação de 60 min, dry-run pós-migration e rollback |
| [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md) | **correções P0/P1 (publicadas na IMPLANTAR em 18/12)**: proveniência/estrito de contadores, capacidade, startup/readiness, governador global compartilhado fail-closed, agendamento planejado, coletor legado, deduplicação Fast Observer, cadência AUTO, configuração, testes e rollback |
| [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) | procedimento idempotente de quarentena/backup/reagregação e **dry-run read-only** de 2026-12-18T17:56Z; critérios, reconciliação de contagens, preservação e rollback (sem `--apply` executado) |
| [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md) | precedência `EnvironmentFile=` × `Environment=` em systemd, verificação read-only e recomendações para flags de automação |
| [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) | equipamentos do piloto, limites objetivos, resultados de 60 min, achado/correção de lease, concorrência 4, `BHE-VTA-6730-MPLS-02`, monitoramento, avaliação consolidada de encerramento antecipado (2026-12-18 12:27 UTC), **execução do Lote 1 (PASS/ressalva OLT), falha do Lote 2, rollback, recuperação e incidente de conectividade SNMP/rede (Lotes 3–4 não aplicados)** |
| [`docs/COLETA_SELETIVA_SNMP.md`](./docs/COLETA_SELETIVA_SNMP.md) | **coleta SNMP seletiva por interface (publicada e homologada na IMPLANTAR em 2026-12-21)**: perfis 60/120/180/300/600 s + personalizados com herança, API `/api/snmp/collection/*`, área Web **Coleta SNMP**, GET direcionado sem WALK, ownership único, `SelectiveSnmpPoller`, evidência de capacidade Vlanif, gráficos 60 s/virtuais AUTO, piloto ativo (15 interfaces/6 hosts), estimativa de carga/armazenamento (~0,13 req/s; ~+9 MB/dia), critérios de homologação, plano de publicação e rollback |
| [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md) | proposta original de 18/12 (superada por `COLETA_SELETIVA_SNMP.md`) de coleta seletiva de 60 s em interfaces críticas |
| [`docs/SNMP_POLLING_CADENCE_STUDY.md`](./docs/SNMP_POLLING_CADENCE_STUDY.md) | estudo técnico e implementação da cadência ~380 s → ~180 s |
| [`docs/SNMP_COUNTERS.md`](./docs/SNMP_COUNTERS.md) | regras de cálculo de taxa, reset/wrap, Counter64, zero × ausência de dados |
| [`docs/SNMP_PROFILES_AND_ENRICHMENT.md`](./docs/SNMP_PROFILES_AND_ENRICHMENT.md) | perfis por fabricante, óptica Huawei, fallback SSH, erros/descartes |
| [`docs/BANCO_DE_DADOS.md`](./docs/BANCO_DE_DADOS.md) | PostgreSQL/Prisma, 55 migrations, particionamento, índices, retenção, crescimento, backup/restore e rollback |
| [`docs/SNMP_RETENCAO_HISTORY_TRENDS.md`](./docs/SNMP_RETENCAO_HISTORY_TRENDS.md) | modelo History+Trends (bruto + agregados horários) |
| [`docs/SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md`](./docs/SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md) | runbook de implantação/rollback da retenção SNMP |
| [`docs/INVESTIGACAO-FUTURA-INTERVALO-POLLER-SNMP.md`](./docs/INVESTIGACAO-FUTURA-INTERVALO-POLLER-SNMP.md) | diagnóstico histórico de 24/11/2026 (superado pelo coletor paralelo) |

### 2.4 AION/HERMES

| Documento | Conteúdo |
| --- | --- |
| [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) | etapas G00–G08, contrato GMJ-AION 0.2.0, provider NetVision, worker/broker/relay/WireGuard, OpenCode Go/DeepSeek, governador SQLite, Bearer/HMAC/rotação, allowlist/RBAC, quotas, kill switch, timeouts, tokenização, skills/contexto, `charts_*`, `draftDigest`, G08-A, canários, operação/rollback — com distinção entre publicado, homologado, preparado e pendente |

### 2.5 Instalação, portabilidade e segurança

| Documento | Conteúdo |
| --- | --- |
| [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) | instalação limpa, atualização, dependências/versões, build, PostgreSQL, coletores, AION/Hermes, systemd, nginx, flags, backup/recuperação, verificação pós-instalação e separação núcleo × operadora |
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | arquitetura geral (Map/Topology/Metric engines, identidade, persistência, credenciais) |
| [`docs/SEGURANCA.md`](./docs/SEGURANCA.md) | credenciais/criptografia, RBAC, isolamento por operadora, AION/HERMES, MCP/PPPoE, firewall/rede, banco e **checklist de segredos antes de commit** |
| [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md) | precedência `EnvironmentFile=` × `Environment=` no systemd, verificação read-only da configuração efetiva e recomendações para flags |
| [`deploy/security/README-SEGURANCA.md`](./deploy/security/README-SEGURANCA.md) | segurança permanente de API/firewall/TLS/n8n (documento de infraestrutura) |
| [`docs/PREVIEW_ENVIRONMENT.md`](./docs/PREVIEW_ENVIRONMENT.md) | ambiente de preview |
| [`docs/PHYSICAL_POP_RACK_IMPLEMENTATION.md`](./docs/PHYSICAL_POP_RACK_IMPLEMENTATION.md) / [`docs/PHYSICAL_INTERFACE_NAMING.md`](./docs/PHYSICAL_INTERFACE_NAMING.md) | módulo físico (POP/rack e nomes CLI) |

### 2.6 Homologações, consolidação e limpeza

| Documento | Conteúdo |
| --- | --- |
| [`docs/HOMOLOGACOES_EVIDENCIAS.md`](./docs/HOMOLOGACOES_EVIDENCIAS.md) | índice de testes aprovados/skipped/falhas preexistentes, laboratório × produção, projeções, caminhos/hashes de evidências e reprodução |
| [`docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./docs/PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) | **publicação e homologação real da coleta SNMP seletiva na IMPLANTAR (2026-12-21)**: release `snmp-selective-41b1cdd1`, migration 57, piloto de 15 interfaces/6 hosts a 60 s, correções de agendamento (`752ee308`, `e98d149f`, `41b1cdd1`), Runs 1 e 2 de 60 min, área Web Coleta SNMP, Vlanif, SSH MikroTik preservado, impacto no servidor, rollback, portabilidade e instalação da correção SSH MikroTik na VNT (§17) |
| [`docs/CONSOLIDACAO_IMPLANTAR.md`](./docs/CONSOLIDACAO_IMPLANTAR.md) | consolidação da árvore oficial, validação, instalação reproduzível, rollback e pendências |
| [`docs/INTEGRACAO_MAIN.md`](./docs/INTEGRACAO_MAIN.md) | preparação da integração à `main`, conflitos resolvidos, candidato `prep/integracao-main-20261217` e proteção das 115 alterações locais |
| [`docs/LIMPEZA_DEFINITIVA.md`](./docs/LIMPEZA_DEFINITIVA.md) | limpeza definitiva (3,8 GiB recuperados), itens preservados, política futura e bancos QA |

### 2.7 Documentos históricos e legados

Relatórios na raiz (`RELATORIO-*.md`, `LLDP_PREVIEW_MPLS_AUTO_TESTE.md`) e documentos em `docs/` sobre AUTO-ALL, DDoS/FAST, mitigação Juniper/Huawei, VSI/MCP, n8n, F1–F4, Fase 0.1, previews e relatórios de auditoria **permanecem como evidência histórica**. Eles não substituem os guias atuais acima; quando houver divergência entre um relatório antigo e `ESTADO_DO_PROJETO.md`/guias temáticos, prevalece o documento atual. Não apagar histórico sem autorização.

## 3. Arquitetura e stack

```text
apps/
  api/                 Fastify 5 + Zod + Prisma 6 (rotas, serviços, coletores)
  web/                 Next.js 16 + React 19 + React Flow + TanStack Query + Zustand + uPlot/Recharts
  snapshot-renderer/   renderização de snapshots/mídia
packages/
  shared/              domínio/contratos: gráficos, dashboards, AION, métricas, DTOs
  ui/                  componentes visuais compartilhados
tools/
  mcp-netvision/       MCP principal e MCP-VSI dedicado (socket)
deploy/                install/update, systemd, nginx, retenção, segurança, pacotes de rollback
docs/                  documentação técnica/operacional e evidências
```

- **Stack**: TypeScript strict, Node.js 20+ (Node 24 LTS testado), npm 10+, PostgreSQL 16, Prisma 6, Next.js 16, Fastify 5, Vitest.
- **Princípios**: isolamento por operadora; núcleo genérico separado de catálogos/configurações de operadora; coleta somente leitura; credenciais criptografadas (AES-256-GCM) e nunca expostas; histórico/referências preservados; feature flags seguras por default.

## 4. Instalação e atualização (resumo)

Pré-requisitos: Linux com `systemd`, `nginx`, PostgreSQL 16, Node.js ≥ 20/npm ≥ 10. O instalador **não** instala pacotes do sistema nem cria o banco.

```bash
# instalação limpa
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision
sudo install -m 600 .env.example .env
sudoedit .env
sudo bash deploy/install.sh

# atualização de instalação existente
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

- `install.sh` executa `npm ci`, `prisma generate`, `prisma migrate deploy`, build dos workspaces, instala units systemd e nginx. `update.sh` exige árvore Git limpa, usa `git pull --ff-only`, não altera `.env` e não faz `reset`/`clean`.
- O `.env` é ignorado pelo Git; use `.env.example` e [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) para todas as variáveis, flags, MCP, retenção, AION/HERMES, backup e verificação pós-instalação.
- Serviços opcionais (MCP/MCP-VSI, Fast Observer, retenção SNMP, snapshot) têm units/scripts próprios em `deploy/`; após restart da API, reiniciar/validar `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi` e `netvision-mcp-readonly`.
- **Nunca** publicar deploy/migration/restart nem alterar equipamentos/outras operadoras sem autorização específica; o procedimento completo está em [`AGENTS.md`](./AGENTS.md) e [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md).

## 5. Segurança e limites gerais

- **AUTO ACTIVATE e REMOVE** (DDoS/FAST): `MITIGATION_AUTO_EXECUTION_ENABLED` é kill switch global fail-closed; com ele desligado nenhum perfil inicia ACTIVATE/REMOVE automático. `MITIGATION_AUTO_REMOVE_ENABLED=0` é obrigatório na IMPLANTAR; a retirada é manual. Ver [`docs/DDOS_DETECTION_ALERTS_RC14F.md`](./docs/DDOS_DETECTION_ALERTS_RC14F.md), [`docs/AUTO_DDOS_ACTIVATION_PLAN.md`](./docs/AUTO_DDOS_ACTIVATION_PLAN.md) e [`docs/AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md`](./docs/AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md).
- **PPPoE**: `get_pppoe_summary` é somente leitura e baseado em contagem SNMP já coletada; `search_pppoe_sessions` fica desabilitado até coleta real comprovada; nunca desconectar sessões.
- **AION/HERMES**: worker/gate pausado; credenciais Bearer/HMAC separadas fora do repositório; sem segredos no prompt; execução local das ferramentas; gravação só com confirmação humana; ativação real/janela/modelo pago exigem autorização.
- **Segredos**: nunca commitar `.env`, tokens, senhas, chaves privadas/HMAC, comunidades SNMP, dumps de produção ou dados de clientes. Checklist em [`docs/SEGURANCA.md`](./docs/SEGURANCA.md).

## 6. Qualidade e testes

```bash
npm run typecheck
npm run build
npm test -w @gmj/api -- --run
npm test -w @gmj/web -- --run

# MCP (suíte completa: server, interface-brief, engineering-tools e ssh-readonly-strict)
npm test -w mcp-netvision

# MCP dedicado VSI (executável separado)
node --import tsx --test tools/mcp-netvision/src/vsi-dedicated.test.ts tools/mcp-netvision/src/vsi-tools.test.ts tools/mcp-netvision/src/vsi-dedicated-listen.test.ts
```

- **Última homologação local das correções P0/P1 (2026-12-18):** API completa 350 arquivos/5.388 testes passaram (132 skipped por ambiente), shared 353, Web direcionado 9, segurança 25/25, typechecks e build OK; o dry-run read-only da recuperação está em [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md). **Nada foi publicado em produção.**

- Resultados consolidados: API 344 arquivos/5.336 testes (0 falhas; 21/132 skipped por ausência de PostgreSQL/labs), Web 162/1.923, MCP 63/63, typecheck/build OK. Ver [`docs/HOMOLOGACOES_EVIDENCIAS.md`](./docs/HOMOLOGACOES_EVIDENCIAS.md).
- **Consolidação MCP + compatibilidade SSH (local, 2026-12-21; nada publicado):** API completa **362 arquivos/5.733 testes passaram** (132 skipped por ambiente), MCP **80/80**, API `tsc --noEmit` = 0, build MCP reproduzindo `tools/list` 65 identico ao publicado, shared 362/362, typecheck raiz 0 e build de todos os workspaces OK.
- Executar o menor comando que cobre a alteração; não repetir auditorias/suítes completas sem necessidade. Testes skipped devem ser registrados como skipped, nunca como aprovação de produção.

## 7. Documentação — regra de manutenção

Toda alteração relevante deve atualizar, no mesmo commit/PR: [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) (se mudar estado/versão/pendência), [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) (data/commit/decisão/correção/evidência), o guia temático correspondente em `docs/` e este índice. Não criar documentos duplicados/contraditórios; relatórios antigos devem apontar para o documento atual quando superados. Nunca registrar segredos.
