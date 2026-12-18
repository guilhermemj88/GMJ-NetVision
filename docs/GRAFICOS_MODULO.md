# GRÁFICOS — arquitetura e operação do módulo

**Status:** módulo funcionalmente aprovado e encerrado em 2026-12-17; 31 interfaces virtuais ativas, dashboards `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis preservados. Operação e evidências de produção: [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md). Interfaces virtuais em detalhe: [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md). UPLINKS BGP: [`UPLINKS_BGP.md`](./UPLINKS_BGP.md).

## 1. Arquitetura

Fluxo principal:

```text
Web (editor/visualizador) → API /api/charts/v1/* → ChartDashboardService / ChartQueryService
                                                   ├─ inventário da operadora (ChartInventory)
                                                   ├─ catálogo de métricas e disponibilidade
                                                   ├─ agregações multi-interface e virtuais
                                                   └─ séries raw/hourly/bucketizadas (Prisma)
```

- **Domínio compartilhado** (`packages/shared/src/charts.ts`, `chart-dashboard.ts`, `chart-dashboard-editor.ts`, `chart-dashboard-records.ts`): schemas de definição, validação, limites, catálogo de métricas, reducers, unidades, buckets e operações de edição.
- **API** (`apps/api/src/chart-dashboards-routes.ts`, `apps/api/src/charts-routes.ts`, `apps/api/src/infrastructure/charts/*`, `apps/api/src/infrastructure/virtual-interfaces/*`): persistência, catálogo, resolução de seletores, consulta, agregações, virtuais e conversão.
- **Web** (`apps/web/src/components/charts/*`): editor, visualizador, painel uPlot, seletores pesquisáveis, gestão de interfaces virtuais, menu de painel e diálogos de confirmação.
- **Isolamento**: todas as consultas, dashboards, variáveis, virtuais e revisões são filtrados pela operadora autenticada. Nenhum catálogo específico de operadora deve entrar no motor genérico.
- **Persistência**: `ChartDashboard` (metadados, definição base, versão, `catalogOrigin`, escopo privado/compartilhado) + `ChartDashboardSection` (uma seção por registro, com `sectionKey`, posição, `panelCount`, definição e checksum/tamanho). Gravação com concorrência otimista (`version`); unicidade `(operator, uid)`.

## 2. Dashboards, templates e edição

- **Dashboards personalizados**: podem ser privados ou compartilhados; `ADMIN` cria, edita, duplica e remove; `VIEWER` consulta e pode alterar temporariamente período/atualização na sessão sem alterar a configuração persistida.
- **Catálogo nativo**: dashboards/templates de catálogo são inicializados de forma idempotente por `ensureCatalog`; registros nativos podem permanecer protegidos e exibidos como template. Duplicar um dashboard/template remove `catalogOrigin` e etiquetas de catálogo, gerando cópia editável.
- **Operações do editor**: criar, editar, duplicar, remover, copiar/colar painéis entre dashboards, reorganizar seções e painéis, redimensionar, restaurar configuração original (com confirmação), exportar/importar JSON e abrir como rascunho.
- **Organização**: dashboard → seções recolhíveis → painéis. Seções recolhidas não disparam consultas; painéis fora da viewport são virtualizados (desmontados com cache) para conter memória e trabalho de renderização.
- **Persistência de UI**: cores, período, atualização automática, preferências de comparação e layout ficam na definição/expansão; alterações de sessão do `VIEWER` não sobrescrevem o dashboard.
- **Validação**: `validateChartDashboard` verifica schema `schemaVersion` 1/2, limites, métricas do catálogo, variáveis, alvos, séries, repetição e conflitos; importação/edição revalidam antes de salvar.

## 3. Painéis, séries, métricas e comparação histórica

- **Múltiplas séries e métricas**: cada painel pode ter até 12 consultas/alvos, com métricas do catálogo, unidades compatíveis (até duas unidades por painel, sem sobreposição), reducers permitidos, cores, legendas e eixos.
- **Variáveis**: até 4 variáveis por dashboard; seleção múltipla de até 8 valores; variáveis `interface`, `bgpPeer`, `device`, `site` etc. com cascata POP → equipamento → alvo. `repeat` (F3c) expande até 64 valores/320 painéis e só é aceito com variável múltipla declarada e usada por todas as consultas do painel.
- **Agregações multi-interface**: soma apenas para `interface.traffic.rx_bps` e `interface.traffic.tx_bps`; máximo de 12 agregações por pedido, 32 membros por agregação e 60 fontes (consultas + membros) por pedido. Interfaces virtuais são uma entidade própria e não se confundem com agregações ad hoc.
- **Comparação histórica de 24 h**: recurso genérico do motor; série atual em linha contínua e série comparativa em **laranja pontilhado**, alinhada exatamente 24 h antes no mesmo eixo temporal. RX e TX históricos se diferenciam por tracejado/legenda; tooltip e legenda identificam valor/horário atuais e o horário original da amostra histórica alinhada. Ativação global e por painel com preferência persistida; funciona para interfaces, agregações e virtuais.
- **Lacunas e qualidade**: ausência de coleta nunca vira zero; amostras alinhadas por retenção são identificadas como tais; cobertura, resolução e qualidade ficam em detalhes sob demanda, não no rodapé do painel.
- **Padrão visual limpo**: sem círculos sobre amostras, sem descrições/rodapés técnicos no painel; informações de cobertura/resolução/alinhamento apenas em detalhes; expansão individual (modal) preserva o mesmo padrão.

### 3.1 Catálogo de métricas

| Grupo | Métrica | Unidade | Histórico | Reducers | Faixa máxima |
| --- | --- | --- | --- | --- | --- |
| INTERFACE | `interface.traffic.rx_bps` | bps | SERIES | avg, min, max, sum, last | 366 d |
| INTERFACE | `interface.traffic.tx_bps` | bps | SERIES | avg, min, max, sum, last | 366 d |
| INTERFACE | `interface.utilization.rx_percent` | % | SERIES | avg, min, max, sum, last | 366 d |
| INTERFACE | `interface.utilization.tx_percent` | % | SERIES | avg, min, max, sum, last | 366 d |
| INTERFACE | `interface.errors.rx` / `tx` | count | SERIES | avg, min, max, sum, last | 366 d |
| INTERFACE | `interface.discards.rx` / `tx` | count | SERIES | avg, min, max, sum, last | 366 d |
| OPTICAL | `interface.optical.rx_dbm` / `tx_dbm` | dBm | SERIES | avg, min, max | 30 d |
| BGP | `bgp.peer.received_prefixes` | prefixes | SERIES | avg, min, max | 30 d |
| BGP | `bgp.peer.established_percent` | % | SERIES | avg | 30 d |
| DEVICE | `device.uptime.seconds` | seconds | SERIES | max, min | 30 d |
| DEVICE | `device.cpu.percent` | % | CURRENT_ONLY | last | sem histórico |
| PPPOE | `device.ppp.online` | sessions | CURRENT_ONLY | last | sem histórico |
| PPPOE | `device.ppp.online_history` | sessions | SERIES | avg, min, max | 30 d (requer migration/flag de histórico) |
| VIRTUAL_INTERFACE | `virtual_interface.traffic.rx_bps` / `tx_bps` | bps | SERIES | avg, min, max, sum, last | 366 d |

- O catálogo (`GET /api/charts/v1/catalog` ou `POST /api/charts/v1/dashboards/catalog`) expõe disponibilidade e motivo por instalação (`METRIC_NOT_COLLECTED`, `NO_HISTORY_CURRENT_ONLY`, `RANGE_EXCEEDS_METRIC_LIMIT`, `PPPOE_HISTORY_DISABLED`, `VIRTUAL_INTERFACE_UNAVAILABLE`, etc.).
- `interface.utilization.*` é calculada sobre a velocidade **atual** da interface; se a velocidade mudar, o passado é recalculado com o valor novo (nota exibida no catálogo).
- Métricas dBm usam média aritmética (escala logarítmica); para degradação o reducer recomendado é mínimo.

### 3.2 Consultas, buckets e limites

- **Limites de consulta** (`CHART_QUERY_LIMITS`): 60 consultas/pedido, 10–1000 pontos por série, faixa mínima 15 min, faixa máxima 366 dias para tráfego, janela de tráfego bruto garantido 7 dias, 12 agregações/pedido, 32 membros/agregação, 60 fontes/pedido, 256 seletores de resolução.
- **Buckets**: escada de buckets para tráfego (`CHART_BUCKET_LADDER_SECONDS`) e escada horária; `ChartQueryService` escolhe a resolução compatível com a faixa/cadência e retorna `source` (`RAW`, `HOURLY`, `BUCKETED`, `CURRENT`), cobertura, lacunas e qualidade.
- **Concorrência**: o gate do frontend (`chartQueryGate`) limita a **3 consultas simultâneas por cliente**; consultas de painéis virtualizados/recolhidos não são disparadas.
- **Limites de armazenamento/editor**: 512 painéis, 96 seções, 64 KiB por seção, 1 MiB por dashboard, 2 MiB por importação, grade até 640 linhas, até 512 painéis expandidos por expansão/repeat.
- **Limites do AION** (contrato 0.2.0, separados do editor manual): 64 painéis, 76 operações por mensagem, 12 ferramentas por mensagem/rodada, 16 rodadas; ver [`AION_HERMES.md`](./AION_HERMES.md).

## 4. RBAC e isolamento

- `ADMIN`: cria, edita, duplica, remove dashboards compartilhados e gerencia interfaces virtuais/conversões.
- `VIEWER`/utilizadores autorizados: consultam, alteram período/atualização localmente, podem duplicar/editar conforme escopo permitido sem alterar o dashboard compartilhado.
- Toda query é filtrada por operadora; dashboards/variáveis virtuais e alvos são resolvidos dentro do inventário da operadora autenticada. Não há mistura de inventários entre operadoras.
- A rota de query não é pública: sem sessão retorna 401. O backend nunca aceita IDs de outra operadora apenas porque o cliente os enviou.

## 5. Endpoints principais

| Método | Rota | Uso |
| --- | --- | --- |
| GET | `/api/charts/v1/dashboards` | listar dashboards da operadora |
| POST | `/api/charts/v1/dashboards/validate` | validar definição/rascunho |
| POST | `/api/charts/v1/dashboards/catalog` | inicializar/consultar catálogo |
| POST/PUT/DELETE | `/api/charts/v1/dashboards` / `/:id` | criar, salvar (versão otimista), remover |
| POST | `/api/charts/v1/dashboards/:id/duplicate` | duplicar dashboard/template |
| GET | `/api/charts/v1/catalog` | catálogo de métricas e disponibilidade |
| POST | `/api/charts/v1/resolve` | resolver seletores (device/interface/BGP peer) no inventário |
| POST | `/api/charts/v1/query` | consultar séries, agregações e virtuais |
| GET | `/api/charts/v1/variables/:kind` | valores de variáveis (paginado) |
| GET/POST | `/api/charts/v1/virtual-interfaces*` / `conversion/*` | gestão, amostras, backfill, revisão e conversão de virtuais |

A gestão de interfaces virtuais e a conversão assistida estão detalhadas em [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md).

## 6. Instalação, atualização e rollback

- **Migrations**: `20261213120000_chart_dashboards`, `20261216190000_chart_dashboard_sections`, `20261216210000_virtual_interfaces`; todas aditivas. Aplicar com `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma` em janela controlada, após backup.
- **Build**: `npm ci && npm run db:generate && npm run build` (API/Web/shared). O Web consome `NEXT_PUBLIC_API_URL` no build; não colocar URL/token de Zabbix no frontend.
- **Atualização**: releases versionadas + drop-ins systemd na IMPLANTAR; após restart da API, validar e reiniciar dependências (`netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi`, `netvision-mcp-readonly`).
- **Rollback**: trocar release/drop-in (Web `4cc0de90` atual; rollback `33d2499a…`; API releases preservadas). Rollback de aplicação **não** remove tabelas V2 nem personalizações. Não executar `DROP`/down destrutivo sem backup e autorização específica.
- **Instalação genérica**: ver [`INSTALACAO_PORTABILIDADE.md`](./INSTALACAO_PORTABILIDADE.md); nenhum ID/equipamento da IMPLANTAR é obrigatório para outras instalações.

## 7. Referências

- [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md) — operação e estado homologado em produção (31 virtuais, painéis convertidos, exceções e rollback).
- [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md) — arquitetura, regras, evidências e candidatos.
- [`UPLINKS_BGP.md`](./UPLINKS_BGP.md) — dashboard UPLINKS BGP, catálogo por operadora e painéis.
- [`AION_HERMES.md`](./AION_HERMES.md) — edição assistida por IA, tools `charts_*`, limites e segurança.
- [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md) — testes, evidências e limitações.

## 8. Validação na tentativa de expansão SNMP (2026-12-18)

- Durante o Lote 1 (60 min), `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis permaneceram preservados, sem alteração de aparência; 31 interfaces virtuais ativas/READY; o validador independente conferiu 262/262 amostras contra a soma dos membros (0 divergências/zeros artificiais/lacunas >1,6×). As rotas de dashboards/virtuais seguem registradas e protegidas por autenticação (HTTP 401 sem sessão).
- No incidente do Lote 2 (~14:38–15:26 UTC), a falha de coleta SNMP levou as 31 virtuais a `DEGRADED`; o rollback do Lote 2 foi executado, mas no snapshot final de 15:26:42 UTC as 31 virtuais ainda estavam `DEGRADED` e nenhum dashboard/virtual/histórico foi apagado. A recuperação plena depende da normalização da coleta SNMP.
- A cadência AUTO das virtuais não recalculou automaticamente com a aceleração dos membros (permaneceu 378–392 s); ver [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md#8-validação-durante-a-tentativa-de-expansão-snmp-2026-12-18) e [`ROADMAP.md`](../ROADMAP.md). Nenhum formato de gráfico, template ou painel foi alterado.
