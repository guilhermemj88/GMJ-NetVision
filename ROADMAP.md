# ROADMAP.md — próximos passos e critérios de aprovação

**Base:** estado consolidado em 2026-12-18, branch `consolidation/graficos-implantar-20261217`.  
Itens concluídos estão em [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) e [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md). Nenhum item abaixo autoriza alteração automática em produção, equipamentos ou outras operadoras.

## 1. Concluído e preservado

- [x] Módulo **GRÁFICOS** aprovado funcionalmente: dashboards V2 editáveis, seções/painéis, catálogo de métricas, múltiplas séries, comparação 24 h, templates e persistência.
- [x] **31 interfaces virtuais ativas** na IMPLANTAR; `CLIENTES` v30/115 painéis; `UPLINKS BGP` v4/372 painéis; 25 painéis convertidos; candidatos não equivalentes mantidos pendentes sem flexibilizar critérios.
- [x] Reconciliação de inventário (43 fantasmas → `UNKNOWN`) e proteção de reutilização de `ifIndex`; histórico e referências preservados.
- [x] Correção **ifIndex BIGINT** + hotfix Counter64 na OLT Huawei MA5800-X15 (76 interfaces / 64 GPON), com rollback app-only validado.
- [x] Limpeza definitiva (~3,8 GiB recuperados) preservando backups, releases ativas/rollback, bancos, histórico e `/home/guilherme`.
- [x] Coletor SNMP paralelo implementado com lease PostgreSQL, fencing, heartbeat, cancelamento e tarefas auxiliares separadas; piloto de 60 min em concorrência 2 aprovado (224/224 OK, 181–183 s).
- [x] Testes Hermes G04-B corrigidos com fixtures compatíveis (11/11).
- [x] Consolidação oficial em árvore única, documentação mestra e candidato de integração à `main` sem merge definitivo.
- [x] AION/HERMES: contrato 0.2.0, provider NetVision, worker de gráficos com inventário real, G07-C2 publicado no consolidado, worker/gate pausado.
- [x] G08-A: prova de viabilidade do resolvedor de contexto em laboratório (somente leitura).

## 2. Em homologação — bloqueiam expansão

### 2.1 Piloto SNMP paralelo de 24 h

- **Status:** janela ativa de `2026-12-17 22:29:16 UTC` a `2026-12-18 22:29:16 UTC`; não concluída.
- **Critérios de aceite:** cadência efetiva próxima de 180 s (média 160–200 s, p95 ≤ 230 s); zero sobreposição/duplicidade; zero lease duplicado; sem regressão RX/TX; sem regressão de alarmes; serviços e 31 virtuais preservados; CPU/RAM/disco/WAL dentro dos limites (load1 ≤ 3; RSS API p95 ≤ 1,5 GB; disco livre ≥ 8 GB; WAL ≤ 2 GB; crescimento ≤ 100 MB/h na janela); ≤ 2% de falhas/timeouts; 0 erros level ≥ 50.
- **Entregável ao final:** os 12 indicadores definidos na instrução de conclusão do piloto (cadência p50/p95/máx por host, coletas, erros/timeouts/skips, sobreposição, leases/heartbeats, RX/TX e virtuais, BGP/MPLS/PPPoE/óptica, CPU/RAM/disco/I/O/WAL, crescimento do PostgreSQL, estimativa para todos os equipamentos, serviços/alarmes, parecer GO/NO-GO).
- **Gate para ampliar:** somente após término real, relatório aprovado e autorização explícita; ampliar em lotes pequenos mantendo allowlist, lease, limites e monitoramento; concorrência não superior a 4 sem nova autorização.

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
| Alta | Conclusão e relatório do piloto SNMP 24 h | Término da janela em 2026-12-18 22:29:16 UTC e apuração dos indicadores; parecer GO/NO-GO |
| Alta | Expansão progressiva do coletor paralelo | Após GO do piloto e autorização específica; lotes pequenos com allowlist, lease, limites de recursos e rollback prontos |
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
