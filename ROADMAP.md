# ROADMAP.md — próximos passos e critérios de aprovação

**Base:** estado consolidado em 2026-12-18, branch `consolidation/graficos-implantar-20261217`.  
Itens concluídos estão em [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) e [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md). Nenhum item abaixo autoriza alteração automática em produção, equipamentos ou outras operadoras.

## 1. Concluído e preservado

- [x] Módulo **GRÁFICOS** aprovado funcionalmente: dashboards V2 editáveis, seções/painéis, catálogo de métricas, múltiplas séries, comparação 24 h, templates e persistência.
- [x] **31 interfaces virtuais ativas** na IMPLANTAR; `CLIENTES` v30/115 painéis; `UPLINKS BGP` v4/372 painéis; 25 painéis convertidos; candidatos não equivalentes mantidos pendentes sem flexibilizar critérios.
- [x] Reconciliação de inventário (43 fantasmas → `UNKNOWN`) e proteção de reutilização de `ifIndex`; histórico e referências preservados.
- [x] Correção **ifIndex BIGINT** + hotfix Counter64 na OLT Huawei MA5800-X15 (76 interfaces / 64 GPON), com rollback app-only validado.
- [x] Limpeza definitiva (~3,8 GiB recuperados) preservando backups, releases ativas/rollback, bancos, histórico e `/home/guilherme`.
- [x] Coletor SNMP paralelo implementado com lease PostgreSQL, fencing, heartbeat, cancelamento e tarefas auxiliares separadas; piloto de 60 min em concorrência 2 aprovado (224/224 OK, 181–183 s); **avaliação consolidada encerrada antecipadamente em 2026-12-18 12:27 UTC** (13 h 58 min; 3.085/3.086 tarefas OK, cadência 183–187 s, 0 sobreposição/skips) com **GO para expansão progressiva em lotes de 4** — allowlist ainda com os 4 hosts do piloto e lotes preparados, não aplicados.
- [x] Testes Hermes G04-B corrigidos com fixtures compatíveis (11/11).
- [x] Consolidação oficial em árvore única, documentação mestra e candidato de integração à `main` sem merge definitivo.
- [x] AION/HERMES: contrato 0.2.0, provider NetVision, worker de gráficos com inventário real, G07-C2 publicado no consolidado, worker/gate pausado.
- [x] G08-A: prova de viabilidade do resolvedor de contexto em laboratório (somente leitura).

## 2. Piloto SNMP — avaliação concluída; expansão pendente de autorização

### 2.1 Piloto SNMP paralelo — avaliação consolidada encerrada

- **Status:** avaliação encerrada antecipadamente em `2026-12-18 12:27 UTC` (janela de ~13 h 58 min desde `2026-12-17 22:29:16 UTC`), a pedido do responsável. Resultado: 3.085/3.086 tarefas OK (99,97%), POLL 1.090/1.091 OK (99,91%), 0 timeouts/skips, 1 erro de POLL no MX204 sem perda de dados; cadência 183–187 s médios (p95 207–209 s, máx 217–225 s, 0 gaps > 300 s); 0 sobreposição; leases máx 3 (≤ 4); API RSS p95 1.092 MB, CPU p95 40,8%, memória disp. mín 4.641 MB, disco mín 15,72 GB, WAL máx 160 MB, banco +16,47 MB/h; 0 resets/negativos de contador; 31 virtuais ativas/READY; 0 alarmes novos nos hosts do piloto; 14 hosts sequenciais ativos (~375 s médios, 0 gaps > 600 s).
- **Parecer:** **GO para expansão progressiva em lotes de 4**, mantendo concorrência máxima de 4 workers, cadência de 180 s, allowlist explícita, leases/fencing, monitoramento de recursos e rollback imediato. **Allowlist atual permanece com os 4 hosts do piloto.**
- **Ressalvas não bloqueantes:** 1 erro de POLL (0,09%) no MX204 em `12:05:58–12:06:24 UTC` coincidente com warning transitório do PostgreSQL; load1 máximo 3,48 em 2 amostras (limite 3,0; p95 2,15/média 0,61); comparação Zabbix/Grafana pendente de credencial válida.
- **Plano de lotes (preparado, não aplicado):** Lote 1 — `IIE-VSR-X15-OLT-01`, `NE8-IXBR`, `RNS-UAY-6720-MPLS-01`, `BHE-VTA-S6750-MPLS-01` (441 interfaces); Lote 2 — `BHE-VTA-6730-MPLS-01`, `BHE-VTA-6730-MPLS-03`, `IIE-VSR-6730-MPLS-01`, `RNS-FLOR-6730-MPLS-01` (879); Lote 3 — `CEM-CEASA-6730-MPLS-01`, `CEM-CEN-6730-MPLS-01`, `SBA-GEN-6730-MPLS-01`, `BHE-LIKEE-6730-MPLS-01` (569); Lote 4 — `SPO-EQUINIX-6730-MPLS-01`, `BHE-MQT-6730-MPLS-01` (165; `BHE-MQT` após tratar o alarme novo de 18/12); `BHE-VTA-6730-MPLS-02` fora dos lotes até restabelecer conectividade. Detalhes, critérios e rollback em [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md).
- **Gate para aplicar cada lote:** autorização explícita, preflight/backup, ausência de operação crítica/BGP em andamento, observação mínima de 60 min por lote (idealmente 24 h) com cadência 160–200 s/p95 ≤ 230 s, 0 sobreposição/duplicidade/skips, erros ≤ 2%, CPU/RAM/disco/WAL/banco dentro dos limites, serviços/31 virtuais/OLT/dashboards preservados e sem regressão de alarmes/RX-TX.

### 2.2 Comparação Zabbix/Grafana

- **Status:** pendente. O token Zabbix configurado retornou `Not authorized` (Zabbix 6.0.33); Grafana não está configurado no servidor.
- **Próximo passo:** obter credencial válida (ou fonte equivalente) e comparar amostras da janela do piloto de forma read-only; registrar limitações sem credenciais.
- **Evidência já existente:** comparação de painéis virtuais com séries Zabbix/Grafana em ciclos anteriores (ex.: 443/443 amostras de virtuais conferidas contra a soma dos membros; divergências relativas documentadas em painéis específicos), sem credenciais nos relatórios.

### 2.3 Falha preexistente de `BHE-VTA-6730-MPLS-02`

- **Status:** equipamento sem coleta desde antes do piloto (`10.100.101.1` inalcançável; `DeviceSourceHealth=FAILED`; 0 interfaces/0 amostras).
- **Próximo passo:** investigação de conectividade/equipamento por equipe responsável; não é bloqueio do piloto. Não alterar inventário/configuração sem autorização.

## 3. Próximas melhorias (com dependências e aprovação)

| Prioridade | Item | Dependência / critério de aprovação |
| --- | --- | --- |
| Alta | Integração definitiva à `main` | Aprovação do responsável; preservar/commitar as 115 alterações locais de `feature/physical-ne40e-m2k-b`; revalidar candidato `prep/integracao-main-20261217` (typecheck, build, API/Web); PR e merge normal, sem force push |
| Alta | Aplicar expansão progressiva do coletor paralelo em lotes de 4 | Avaliação do piloto já encerrada com GO em 2026-12-18 12:27 UTC; exige autorização explícita por lote, preflight/backup, observação mínima de 60 min por lote e rollback pronto; manter concorrência 4, 180 s, allowlist, leases/fencing e monitoramento; não incluir `BHE-VTA-6730-MPLS-02` até corrigir conectividade |
| Baixa | Investigar o pico transitório de load1 (máx 3,48 em 2 amostras) e o padrão recorrente de warning do PostgreSQL/outbox | Observar na expansão; o evento de POLL de 12:06 UTC não teve perda de dados; não alterar produção sem autorização |
| Média | Resolvedor de contexto G08 | Integração em staging sob flag por instalação; validar RBAC/sessão, projeção `resolvedContext` assinada, isolamento por operadora/utilizador, limites de 16 KiB e compatibilidade com clientes 0.2.0; **NO-GO** para injetar candidatos direto no worker |
| Média | AION/HERMES — ativação real controlada | Worker/gate pausados; autorização explícita para janela/modelo pago; credenciais reais provisionadas por canal seguro; manter kill switch, quotas, governador e rollback; sem fallback de provedor |
| Média | Revisão dos 9 painéis / 8 interfaces UNKNOWN | Confirmação do operador com evidência da mesma interface/serviço; não substituir automaticamente por nome, alias ou ifIndex aproximado |
| Média | Política de retenção e crescimento do PostgreSQL | Medir crescimento real após 24 h e expansão; decisão sobre retenção de `InterfaceMetricSample`/agregados; **não excluir histórico** para compensar crescimento; `--allow-drop` só com aprovação e backup |
| Baixa | Bancos QA inativos (4) | `pg_dump -Fc` individual + verificação + aprovação específica antes de `DROP DATABASE`; preservar produção e bancos ativos |
| Baixa | Catálogo de templates/dashboards por operadora | Manter núcleo genérico; novos catálogos específicos só em módulos de operadora, sem IDs obrigatórios da IMPLANTAR |
| Baixa | Revisão da cadeia de drop-ins e releases antigas | Confirmar referências em systemd/nginx/rollback; preservar releases ativas/rollback; não remover backups/histórico |
| Backlog | PPPoE — série temporal agregada por BNG | Avaliar tabela/agregação de contagens online com BNG, qualidade/frescor e operadora; preservar isolamento e não usar valores antigos como atuais; exige migration e aprovação |
| Backlog | PPPoE — sessões individuais (`search_pppoe_sessions`) | Manter **indisponível** até existir coleta real comprovada; investigar somente leitura: Huawei BRAS PPPoX, Juniper Subscriber Management, MikroTik PPP Active, RADIUS Accounting; não inventar OIDs/sessões; nunca desconectar sessões |
| Backlog | Otimização de polling/SSH lento e perfis | Medir hosts lentos (ex.: portas SSH divergentes) em leitura; qualquer alteração de inventário/configuração exige autorização; não aumentar frequência de todas as métricas indiscriminadamente |

## 4. Critérios gerais de aprovação para qualquer avanço

1. **Sem autorização explícita não há deploy, migration, restart de produção, alteração de equipamento, de outra operadora, de firewall/WireGuard ou de worker AION/HERMES.**
2. Toda mudança em produção exige preflight, backup verificado, janela controlada, rollback disponível e verificação pós-publicação da API, Web, MCP, MCP-VSI, Fast Observer, PostgreSQL e demais serviços dependentes.
3. Toda mudança de schema deve ser aditiva; `ifIndex` BIGINT nunca volta para INT4 após valores > INT4; `VACUUM FULL` e descarte de histórico não são permitidos sem política/backup.
4. Toda nova coleta deve preservar continuidade RX/TX, distinguir zero real de ausência de dados e respeitar limites de recursos e isolamento por operadora.
5. Toda funcionalidade de IA deve manter execução local das ferramentas no NetVision, validação/RBAC, rascunho como autoridade local, confirmação humana para gravar, limites de custo/tokens, kill switch e ausência de segredos no prompt.
6. A documentação deve ser atualizada no mesmo commit da alteração e validada contra links/segredos.
