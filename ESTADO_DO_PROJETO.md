# ESTADO_DO_PROJETO.md — estado real do GMJ-NetVision

**Última consolidação documental:** 2026-12-18 (branch `consolidation/graficos-implantar-20261217`).  
**Piloto SNMP paralelo:** avaliação consolidada **encerrada antecipadamente em 2026-12-18 12:27 UTC** (~13 h 58 min desde `2026-12-17 22:29:16 UTC`), com parecer **GO para expansão progressiva em lotes de 4**. A allowlist **permanece com os 4 hosts do piloto**; os lotes estão preparados, **não aplicados**, e dependem de autorização. Detalhes em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).

> Fontes canônicas: este arquivo para estado; [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) para cronologia; [`ROADMAP.md`](./ROADMAP.md) para próximos passos; guias temáticos em `docs/` (índice em [`README.md`](./README.md)). Relatórios históricos na raiz e em `docs/` são evidências, não instruções operacionais atuais.

## 1. Resumo executivo

O NetVision consolidado em `consolidation/graficos-implantar-20261217` reúne, em uma única árvore oficial:

- módulo **GRÁFICOS** com dashboards editáveis V2, catálogo de métricas, comparação histórica de 24 h e **31 interfaces virtuais ativas**;
- correção de inventário (reconciliação de interfaces fantasmas e proteção de reutilização de `ifIndex`);
- correção **ifIndex BIGINT** para a OLT Huawei MA5800-X15, com hotfix para Counter64 sentinela e rollback app-only validado;
- **coletor SNMP paralelo** com lease PostgreSQL, fencing, heartbeat e tarefas auxiliares separadas, ativo apenas em piloto controlado na IMPLANTAR;
- integração **AION/HERMES** (contrato 0.2.0, provider `gmj-aion`, worker de gráficos com inventário real, correções G07-C/G07-C2) publicada no código consolidado; worker/gate do HERMES permanece pausado;
- base documental, testes e procedimentos de instalação/atualização/rollback reproduzíveis.

A **produção alterada neste ciclo** foi exclusivamente a operadora **IMPLANTAR**. SPEEDYWAY, VNT e ITOP não foram alteradas. Nenhum equipamento foi reconfigurado e nenhuma sessão foi desconectada.

## 2. Estado publicado na IMPLANTAR (snapshot de 2026-12-17/18)

| Item | Estado atual |
| --- | --- |
| Operadora | **IMPLANTAR** (única alterada) |
| API ativa | `/opt/netvision-auto-activate/releases/snmp-parallel-pilot-5cae1eff` — `SOURCE_SHA=5cae1eff`, bundle `server.cjs` SHA-256 `9e6aa5bced2c32b8050defcfab32a5490fcec884c4cf3d0c447e9ebfa8c1cca6` |
| Web ativa | release `4cc0de90` |
| PostgreSQL | base `netvision`; **55 migrations** aplicadas; schema com `ifIndex` BIGINT em 3 tabelas e `SnmpHostLease` |
| Dashboards | `CLIENTES` versão **30** (115 painéis); `UPLINKS BGP` versão **4** (372 painéis); catálogo/templates nativos protegidos com cópias editáveis |
| Interfaces virtuais | **31 ativas** e 4 arquivadas (35 registros); 25 painéis convertidos; 5 candidatos pendentes sem flexibilização de critérios |
| OLT Huawei MA5800-X15 | `IIE-VSR-X15-OLT-01` com **76 interfaces** coletadas, **64 GPON** com ifIndex alto, 16 DISABLED sem amostra falsa, 48 com contadores válidos e 12 interfaces baixas |
| Coletor SNMP | **piloto paralelo ativo** com allowlist de 4 hosts, concorrência **4**, tráfego **180 s**, auxiliares **360 s**, descoberta **3600 s**, lease TTL **60 s**/heartbeat **20 s**; demais 14 hosts ativos no coletor sequencial; **avaliação consolidada GO para expansão em lotes de 4 (preparados, não aplicados)**; `BHE-VTA-6730-MPLS-02` segue `FAILED` (preexistente) |
| Backups | pré-BIGINT `20261217T192945Z-pre-ifindex-bigint.*`; pré-piloto SNMP `20261217T211358Z-pre-snmp-pilot.*`; pré-conversão virtual `20261217T184937Z-virtual-pre-conversion-dashboards.dump`; evidência de limpeza `20261217T194021Z-cleanup-evidence.tar.gz` |
| Rollback | pacote `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/`; BIGINT app-only em `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`; Web rollback `33d2499a…` |
| MCP | `get_pppoe_summary` disponível somente leitura (contagem PPPoE já coletada por SNMP); `search_pppoe_sessions` e histórico permanecem indisponíveis por ausência de coleta real comprovada; MCP-VSI dedicado ativo via socket |
| AION/HERMES | código G07-C2 incluído no consolidado (`afffa446`/`ab1db378`); worker HERMES `operacional-3`, broker `operacional-2`, proxy `operacional-2` com gate **pausado** (`/readyz` 503) |

Evidências de produção, comandos de verificação e resultados da janela de 60 min: [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) e [`docs/CONSOLIDACAO_IMPLANTAR.md`](./docs/CONSOLIDACAO_IMPLANTAR.md).

## 3. Funcionalidades implementadas e maturidade

| Funcionalidade | Estado | Onde está documentado |
| --- | --- | --- |
| Mapa, inventário global de hosts, fontes Zabbix/SNMP/SSH, LLDP, auth/RBAC, alarmes, mitigação DDoS | Publicado na IMPLANTAR em ciclos anteriores; preservado pela consolidação | [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md), [`docs/HOST_INVENTORY.md`](./docs/HOST_INVENTORY.md), [`docs/DDOS_DETECTION_ALERTS_RC14F.md`](./docs/DDOS_DETECTION_ALERTS_RC14F.md) e relatórios históricos |
| GRÁFICOS V2: dashboards personalizados, seções/painéis, múltiplas séries, comparação 24 h, templates, RBAC, persistência | **Publicado e aprovado funcionalmente** | [`docs/GRAFICOS_MODULO.md`](./docs/GRAFICOS_MODULO.md), [`docs/GRAFICOS_OPERACAO.md`](./docs/GRAFICOS_OPERACAO.md) |
| Interfaces virtuais: revisões, backfill 48 h, retenção, validação 5%/12%, gestão Web | **Publicado e homologado**; 31 ativas | [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md) |
| Reconciliação de inventário e proteção de reutilização de ifIndex | **Publicado** (`b84e58bc`); 43 interfaces fantasmas reconciliadas como `UNKNOWN` | [`docs/INVENTARIO_INTERFACES.md`](./docs/INVENTARIO_INTERFACES.md) |
| ifIndex BIGINT + hotfix Counter64 | **Publicado e validado** na OLT X15 | [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md) |
| Coletor SNMP paralelo com lease PostgreSQL | **Piloto ativo** na IMPLANTAR; avaliação consolidada encerrada antecipadamente com **GO para expansão progressiva em lotes de 4**; allowlist de 4 hosts e lotes preparados (não aplicados); default do código `false` | [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md), [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) |
| AION/HERMES G00–G07-C2 | **Publicado no código consolidado / homologado em laboratório e janela controlada**; worker pausado; ativação permanente exige autorização | [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) |
| Resolvedor de contexto G08-A | **Preparado (prova de viabilidade em laboratório)**; não instalado no worker nem publicado no NetVision; GO apenas para integração em staging | [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) |
| Sessões PPPoE individuais (`search_pppoe_sessions`) | **Indisponível por decisão**: aguarda coleta real comprovada (Huawei PPPoX, Juniper Subscriber Management, MikroTik PPP Active ou RADIUS Accounting); sem OIDs/sessões inventados | [`docs/SEGURANCA.md`](./docs/SEGURANCA.md), histórico do MCP |
| Série temporal agregada de contagens PPPoE por BNG | **Pendente de decisão/implementação**; contagem atual já existe via SNMP | [`ROADMAP.md`](./ROADMAP.md) |

## 4. Feature flags e limites operacionais relevantes

| Flag / parâmetro | Default do código | Estado na IMPLANTAR | Efeito |
| --- | --- | --- | --- |
| `SNMP_POLL_PARALLEL_ENABLED` | `false` | `true` somente via `/etc/netvision-snmp-pilot/pilot.env` | Ativa `ParallelSnmpPoller`; desligar volta ao coletor sequencial |
| `SNMP_POLL_HOST_ALLOWLIST` | vazio (= todos) | 4 hostIds explícitos | Isola o piloto; os demais hosts ficam no sequencial |
| `SNMP_POLL_HOST_CONCURRENCY` | `4` | `4` | Teto de hosts simultâneos (1–8) |
| `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` | `180` | `180` | Cadência alvo de tráfego |
| `SNMP_POLL_AUX_INTERVAL_SECONDS` | `360` | `360` | Cadência de óptica/MPLS/PPP/BGP |
| `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS` | `3600` | `3600` | Descoberta independente |
| `SNMP_POLL_LEASE_ENABLED` / `TTL` / `RETRY` | `true` / `60` / `5` | `true` / `60` / `5` | Lease/fencing PostgreSQL |
| `SNMP_POLLING_ENABLED` | `false` no exemplo | ativo na instalação de produção | Habilita o serviço de polling SNMP |
| `MITIGATION_AUTO_EXECUTION_ENABLED` | fail-closed (`false` se ausente) | conforme configuração de produção | Kill switch global de escrita automática DDoS |
| `MITIGATION_AUTO_REMOVE_ENABLED` | `0` | `0` | AUTO REMOVE desabilitado; retirada é manual |
| `OPTICAL_POLL_INTERVAL_SECONDS` | `300` | conforme produção | Intervalo de enriquecimento óptico |
| `AION_CHARTS_PROVIDER` | `disabled` (produção sem config) | `gmj-aion` quando configurado por operadora | Provedor AION |
| `AION_CHARTS_ALLOWED_USERS` | vazio | obrigatório com provedor `gmj-aion`; somente ADMIN autorizado | Allowlist de utilizadores |
| `AION_CHARTS_GMJ_AION_KEY_FILE` / `_HMAC_KEY_FILE` | vazio | arquivos `0600` fora do repositório/release | Bearer e HMAC separados |
| `AION_CHARTS_KILL_SWITCH_FILE` | vazio | verificado antes de cada volta | Kill switch local |
| `NEXT_PUBLIC_AION_CHARTS_UI` | `false` (build-time) | habilitado no build Web que suporta o fluxo | Exibe “Criar com AION” |
| `AION_MAX_WINDOW_SECONDS` / `AION_ALLOW_CONTINUOUS` (HERMES) | janela 1–3600 / `0` | worker pausado | Gate administrativo do worker |
| `RETENTION_MAINTAIN_ARGS` | vazio = não apaga | vazio/`dropEnabled=false` | Descarte de partições SNMP somente com `--allow-drop` |

Flags completas de instalação e exemplos sem segredos: [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) e [`.env.example`](./.env.example).

## 5. Piloto SNMP — avaliação consolidada e expansão

1. **Piloto SNMP paralelo — avaliação encerrada antecipadamente em `2026-12-18 12:27 UTC`** (janela de ~13 h 58 min, início `2026-12-17 22:29:16 UTC`):
   - **3.085/3.086 tarefas OK (99,97%)**: POLL 1.090/1.091 OK (99,91%), OPTICAL 549, MPLS 555, PPP 556, BGP 279, DISCOVERY 56; 0 timeouts, 0 skips; 1 erro de POLL no MX204 (`12:05:58–12:06:24 UTC`) coincidente com warning transitório do PostgreSQL, sem perda de dados.
   - Cadência 183–187 s médios por host (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤ 4), sem perda/órfãos.
   - API RSS p95 1.092 MB, CPU p95 40,8%, memória disponível mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h, 0 transações longas; 0 resets/negativos de contador; 31 virtuais ativas/READY; 0 alarmes novos nos hosts do piloto; 1 alarme novo fora do piloto (`BHE-MQT-6730-MPLS-01`, RX errors); 14 hosts sequenciais ativos (~375 s médios, 0 gaps > 600 s).
   - **Parecer: GO para expansão progressiva em lotes de 4**, mantendo concorrência 4, 180 s, allowlist explícita, leases/fencing, monitoramento e rollback. **Allowlist permanece com os 4 hosts do piloto**; lotes preparados em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md), não aplicados. Ressalvas não bloqueantes: load1 máx 3,48 em 2 amostras (p95 2,15/média 0,61) e comparação Zabbix/Grafana pendente de credencial.
   - Monitor read-only continua registrando até `2026-12-18 22:40:45 UTC` em `/var/log/netvision-snmp-pilot-24h/` como evidência adicional; o snapshot da avaliação é de `12:27 UTC`.
2. **Comparação com Zabbix/Grafana**: pendente de credencial válida; o token Zabbix configurado retornou `Not authorized` (Zabbix 6.0.33) e não há Grafana configurado no servidor. A validação usou amostras brutas do banco, cadência real, limites de capacidade e comparação com a mesma janela do dia anterior.
3. **`BHE-VTA-6730-MPLS-02`**: falha **preexistente** de coleta (IP de gestão inalcançável; `DeviceSourceHealth` = `FAILED`; 0 interfaces/amostras), não causada pelo piloto; permanece fora do plano de lotes até restabelecer conectividade. Investigação somente leitura registrada em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).

## 6. Pendências reais

- Aplicar a expansão progressiva em lotes de 4 **somente após autorização explícita**, com preflight/backup, acompanhamento por lote e rollback disponível; não ampliar allowlist/concorrência automaticamente.
- Obter credencial Zabbix válida (ou outra fonte) para comparação direta com Zabbix/Grafana.
- Decidir sobre os **4 bancos QA inativos** (`netvision_trends_qa`, `netvision_autoall_qa`, `netvision_predeploy_qa`, `nv_l3_dbg`): exigem `pg_dump -Fc` verificado e aprovação específica antes de qualquer remoção.
- Revisar os **9 painéis / 8 interfaces UNKNOWN** preservados; não há substituta comprovada e não se deve trocar automaticamente.
- Integração definitiva à `main`: candidato `prep/integracao-main-20261217` aguardando aprovação; preservar as 115 alterações locais de `feature/physical-ne40e-m2k-b`.
- AION/HERMES: manter worker/gate pausado; qualquer janela real, ativação permanente ou mudança de contrato exige autorização e homologação específicas.
- G08-A: somente após cumprir os gates de staging (RBAC, isolamento por operadora/utilizador, projeção `resolvedContext` negociada) considerar contexto resolvido no worker; **NO-GO** para injetar candidatos diretamente.
- Evolução PPPoE: manter `search_pppoe_sessions` indisponível até existir coleta real comprovada; avaliar série temporal agregada de contagens online por BNG (ver [`ROADMAP.md`](./ROADMAP.md)).
- Limpeza local/staging: remover temporários locais somente após consolidação final aprovada; nunca remover backups, releases ativas/rollback ou histórico.

## 7. Estado do repositório oficial

- Branch oficial de consolidação: `consolidation/graficos-implantar-20261217` (publicada em `guilhermemj88/GMJ-NetVision`).
- Candidato de integração: `prep/integracao-main-20261217` (merge limpo com `feature/physical-ne40e-m2k-b`; sem merge na `main`).
- Checkout oficial `C:\projetos\GMJ-NetVision`: branch `feature/physical-ne40e-m2k-b` preservada com **115 alterações locais** (37 rastreadas + 78 caminhos não rastreados), protegidas fora do repositório em `C:\Users\g_men\.copilot\session-state\6fa58105-098f-4fc5-99de-750cfb0e847a\files\feature-physical-protection-20261217\`.
- `main` local `d7261827` / remoto `79d6ec16`; nenhum merge definitivo foi executado.
