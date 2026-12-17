# GRÁFICOS — operação dos dashboards V2 e interfaces virtuais

Base de referência: API `b84e58bc` e Web `4cc0de90` publicadas na IMPLANTAR em 2026-12-17. Este documento descreve o comportamento em produção e as mudanças preparadas na branch de consolidação `consolidation/graficos-implantar-20261217` (ainda não publicadas quando indicado).

## Dashboards V2

- O editor F3b/F3c é reaproveitado; os dashboards persistentes (CLIENTES, UPLINKS BGP, criados pelo ADMIN ou pelo AION) usam o mesmo editor.
- `ChartDashboard` guarda metadados e definição base; `ChartDashboardSection` persiste cada seção separadamente (`sectionKey`, `position`, `panelCount`, `definition`).
- Limites aprovados do editor: 512 painéis, 96 seções, 64 KiB por seção, 1 MiB por dashboard e 3 consultas simultâneas por cliente. Os limites operacionais do AION/HERMES não foram ampliados.
- RBAC: `ADMIN` cria, edita e remove dashboards compartilhados; `VIEWER` consulta e pode alterar temporariamente período/atualização na sessão sem alterar a configuração persistida. Toda consulta é isolada por operadora.
- A gravação usa concorrência otimista (`version`) e o identificador `(operator, uid)` é único.
- `ensureCatalog` inicializa os dashboards de catálogo de forma idempotente: a unicidade `(operator, uid)` garante um único registro com dois ADMINs simultâneos; o perdedor relê o vencedor e nunca sobrescreve personalizações.
- Os catálogos nativos podem permanecer protegidos; duplicar remove `catalogOrigin` e etiquetas de catálogo, gerando dashboard editável.
- Seções recolhidas não disparam consultas; a virtualização evita renderizar/consultar painéis fora da área visível.
- Exportação/importação, duplicação, restauração da configuração original (com confirmação), cópia de painéis entre dashboards, menu por painel, seletores pesquisáveis e persistência de cores/período/atualização são suportados pelo editor.

## Comparação temporal de 24 horas

- Implementada no motor de gráficos como recurso genérico, habilitada inicialmente em CLIENTES e UPLINKS BGP.
- Série atual em linha contínua; série comparativa em laranja pontilhado, alinhada exatamente 24 h antes no mesmo eixo temporal.
- RX e TX históricos são diferenciados por tracejado/legenda; tooltip e legenda identificam valor/horário atuais e anteriores, inclusive o horário original da amostra histórica alinhada.
- Ativação/desativação global e por painel, com preferência persistida.
- Funciona também para agregações multi-interface e interfaces virtuais.
- Lacunas não são convertidas em zero; amostras alinhadas por retenção temporal são identificadas como tais e não se confundem com coletas diretas.
- Visual padrão limpo: sem círculos sobre amostras, sem descrições/rodapés técnicos no painel; informações de cobertura/resolução/alinhamento ficam nos detalhes sob demanda.

## Interfaces virtuais

- `VirtualInterface` é uma entidade separada de `Interface`/`Device` e não interfere em topologia, descoberta SNMP ou inventário físico.
- Composição versionada em `VirtualInterfaceRevision` (`members`, `effectiveFrom`); alterar membros cria nova revisão e não reescreve o histórico anterior.
- O cálculo periódico soma RX/TX dos membros em uma única execução por bucket, independentemente da quantidade de dashboards que usam a interface virtual; não realiza SNMP/SSH.
- `VirtualInterfaceSample` guarda amostras no cadence de cálculo; `VirtualInterfaceHourly` guarda agregados horários com `quality`, `sampleCount`, `firstSampleAt`, `lastSampleAt`; mínimos/máximos ficam nulos quando o backfill usa apenas médias horárias válidas.
- `VirtualInterfaceBackfillJob` registra o backfill automático limitado às últimas 48 h na criação e backfills manuais do ADMIN em lotes limitados.
- Alinhamento: aceita a última amostra válida do membro dentro de tolerância justificada pela cadência real; amostra antiga/ausente não gera valor falso. Zero efetivamente coletado é válido; ausência de coleta não é zero.
- O gráfico da interface virtual tem a mesma aparência de uma interface individual (linhas RX/TX contínuas, comparação 24 h pontilhada).
- Administração e edição ficam dentro de GRÁFICOS (ADMIN gerencia; usuários autorizados consultam), com seletores por equipamento/interface/alias/descrição e isolamento por operadora.

## Conversão de agregações e validação

Critérios vigentes (sem flexibilização de tolerâncias):

- divergência média geral de RX/TX até 5% contra a soma real dos membros;
- divergência máxima em bucket horário até 12%;
- mesma resolução de bucket entre a prévia da conversão e a consulta da interface virtual persistida.

A divergência `conversion/validate` × `conversion/apply` foi investigada: a prévia antiga comparava buckets de ~380 s (cadência da virtual) contra buckets de 60 s da agregação, enquanto o `apply`, após criar a virtual, a validava via plano de gráfico com buckets de 600 s (a escada de buckets pula 300 s quando a cadência mínima é 380 s) e excluía o bucket que começa em `toMs` alinhado. O commit `1f5e334c` (preparado, não publicado) reagrupa a prévia no mesmo bucket do plano de gráfico e estende a prévia por `maxAlignmentToleranceMs` (15 min) antes da comparação. `validate` e `apply` passam a usar a mesma resolução e o mesmo critério.

### Estado homologado em produção (2026-12-17 18:01 UTC)

- 33 registros de interface virtual: 29 ativas e 4 arquivadas.
- CLIENTES: versão 29, 115 painéis. UPLINKS BGP: versão 3, 372 painéis.
- 21 painéis convertidos para interfaces virtuais.

### Candidatos pendentes

A tabela distingue o `/validate` da produção (algoritmo antigo) da simulação com o algoritmo corrigido sobre amostras reais exportadas; nenhuma conversão de candidato foi aplicada nesta etapa.

| Candidato                  | Produção (`validate` antigo)                               | Simulação do critério corrigido                                                       | Situação                                                                                         |
| -------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 73S-TELECOM-TOTAL          | MISMATCH (RX 0,98% médio / 44,88% hora; TX 0,65% / 24,51%) | Falha (RX 0,25% / 34,75%; TX 0,11% / 34,17%; máx. abs. 4,203 Mbps RX e 0,324 Mbps TX) | Não converter                                                                                    |
| ELETRONET-TOTAL            | OK (RX 0,09% / 1,45%; TX 0,10% / 1,61%)                    | OK (RX 0,10% / 0,92%; TX 0,05% / 1,14%)                                               | Apto tecnicamente; não bloqueia o projeto; aguarda publicação do validador corrigido e aprovação |
| ITOP-SETE-LAGOAS-CONFINADO | MISMATCH (RX 12,45% médio / 32,51% hora; TX OK)            | Falha em RX (13,41% / 33,72%; máx. abs. 0,632 Mbps); TX OK (1,55% / 7,34%)            | Não converter                                                                                    |
| IX-SP-V4                   | OK (RX 0,67% / 2,27%; TX 0,40% / 1,87%)                    | OK (RX 0,51% / 3,19%, máx. abs. 100,07 Mbps; TX 0,52% / 3,40%, máx. abs. 116,83 Mbps) | Apto tecnicamente; aguarda publicação do validador corrigido e aprovação                         |
| IX-SP-V6                   | OK (RX 1,98% / 7,44%; TX 0,61% / 6,17%)                    | Falha em TX (0,85% / 12,64%, máx. abs. 64,52 Mbps); RX OK (1,01% / 4,49%)             | Não converter                                                                                    |
| MUVVI                      | OK (RX 1,49% / 6,97%; TX 0,50% / 3,69%)                    | Falha em RX (0,68% / 16,85%, máx. abs. 8,474 Mbps); TX OK (1,22% / 3,58%)             | Não converter                                                                                    |
| AGLINK-IP                  | MISMATCH (TX 0,98% / 12,78%)                               | Falha RX (1,84% / 23,84%) e TX (1,92% / 14,45%, máx. abs. 12,528 Mbps)                | Não converter                                                                                    |

### Exceções publicadas em revisão

Os painéis foram preservados e nenhuma tolerância foi alterada.

- `SAM24H-SAM02-TOTAL` (`cmxrku5sg0fmol7pu8hdq6mss`): membros `cmsxk21dt03o1ssim1jujx5vb` (F1A Eth-Trunk1.3037) e `cmx8rnwzi448nl77ana6wau4s` (MX ae0.3037), cadência 380 s. Passa independentemente no critério estrito: RX 0,20% geral / 1,32% máx. hora (máx. abs. 1,52 bps); TX 2,88% / 10,69% (máx. abs. 0,107 bps).
- `COMPUTIZE-TOTAL` (`cmxrkfaro02csl7pucjgstbkv`), painel `cl-236`: membro único `cmxitdethu1k8l78m3vqxw4ku` (VTA-MX204-BGP-01 ae0.2193), cadência 378 s. RX OK (0,14% / 1,18%, máx. abs. 220,45 Mbps). TX falha formalmente no critério relativo (5,83% geral / 17,92% máx. hora), porém o desvio absoluto máximo é 100,93 bps (~0,0001 Mbps) e a equivalência nas amostras brutas foi 56/56 exata. Decisão pendente do responsável; painel e virtual preservados.

### Rollback

- A migration dos dashboards V2/interfaces virtuais é aditiva; dados V1 permanecem intactos.
- Rollback de aplicação (API/Web para `b84e58bc`/`4cc0de90` ou releases anteriores) não remove as tabelas V2 nem as personalizações.
- Não executar rollback destrutivo das novas tabelas sem backup e autorização específica.
- O down da migration de ifIndex está em `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` e recusa converter se existir qualquer valor fora do intervalo INT4.
