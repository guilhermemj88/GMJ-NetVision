# GRÁFICOS — operação dos dashboards V2 e interfaces virtuais

> Arquitetura completa do módulo: [`GRAFICOS_MODULO.md`](./GRAFICOS_MODULO.md). Interfaces virtuais em detalhe: [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md). Este documento registra a operação e o estado homologado em produção.

Base de referência: API ativa na IMPLANTAR `virtual-ifindex-bigint-r2-178bc5f2` (base BIGINT + validador `1f5e334c`) e Web `4cc0de90`; a release ativa posterior `snmp-parallel-pilot-5cae1eff` preserva schema BIGINT, dashboards e 31 virtuais. Módulo GRÁFICOS **funcionalmente aprovado e encerrado** em 2026-12-17: 31 interfaces virtuais ativas e dashboards CLIENTES/UPLINKS BGP preservados; os cinco candidatos pendentes não bloqueiam o encerramento e permanecem convertíveis pela gestão de interfaces virtuais, sem flexibilização dos critérios (5% médio / 12% hora).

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

A divergência `conversion/validate` × `conversion/apply` foi investigada: a prévia antiga comparava buckets de ~380 s (cadência da virtual) contra buckets de 60 s da agregação, enquanto o `apply`, após criar a virtual, a validava via plano de gráfico com buckets de 600 s (a escada de buckets pula 300 s quando a cadência mínima é 380 s) e excluía o bucket que começa em `toMs` alinhado. O commit `1f5e334c` reagrupa a prévia no mesmo bucket do plano de gráfico e estende a prévia por `maxAlignmentToleranceMs` (15 min) antes da comparação. `validate` e `apply` passam a usar a mesma resolução, janela, tratamento de lacunas e critério; os limites globais (5% médio / 12% hora) não foram alterados. O validador foi publicado controladamente na IMPLANTAR em 2026-12-17 18:48 UTC na release `virtual-interfaces-1f5e334c`, separado da migration BIGINT.

### Estado homologado em produção (2026-12-17 19:55 UTC)

- API ativa: `/opt/netvision-auto-activate/releases/virtual-ifindex-bigint-r2-178bc5f2` (schema BIGINT, validador `1f5e334c`); base/rollback validadora `virtual-interfaces-1f5e334c` e base `virtual-interfaces-b84e58bc` preservadas. Web: `4cc0de90`.
- 35 registros de interface virtual: 31 ativas e 4 arquivadas.
- CLIENTES: versão 30, 115 painéis; UPLINKS BGP: versão 4, 372 painéis.
- 25 painéis convertidos para interfaces virtuais (21 homologados anteriormente + 2 em UPLINKS BGP para ELETRONET + 2 em CLIENTES para IX-SP-V4).
- Conversões aplicadas com dados reais/atuais após o validador publicado:
  - `ELETRONET-TOTAL` (`cmxrwytxe013jl7brkujtyr9g`): validate OK (RX 0,10% / 0,92%; TX 0,05% / 1,14%), apply 200, versão 1, READY, cadência 389 s; 2 painéis de UPLINKS BGP convertidos.
  - `IX-SP-V4-TOTAL` (`cmxrwyuo8015tl7br4fro0qfd`): validate OK (RX 0,51% / 3,19%, máx. abs. 100,067 Mbps; TX 0,52% / 3,40%, máx. abs. 116,825 Mbps), apply 200, versão 1, READY, cadência 392 s; 2 painéis de CLIENTES convertidos.

### Candidatos pendentes

Revalidação real com o validador `1f5e334c` publicado; os candidatos restantes não atingiram os critérios e permanecem sem conversão.

| Candidato                  | Revalidação real (`1f5e334c`)                                                                                          | Situação |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------- |
| 73S-TELECOM-TOTAL          | MISMATCH: RX 8,51% médio / 22,03% máx. hora; TX 6,51% / 20,86%                                                        | Não converter; permanece pendente |
| ELETRONET-TOTAL            | OK: RX 0,10% / 0,92%; TX 0,05% / 1,14% (6 h; normalizada)                                                              | Convertida em 2026-12-17 |
| ITOP-SETE-LAGOAS-CONFINADO | MISMATCH em RX: 13,41% médio / 33,72% máx. hora; TX OK (1,55% / 7,34%)                                                 | Não converter; permanece pendente |
| IX-SP-V4-TOTAL             | OK: RX 0,51% / 3,19% (máx. abs. 100,067 Mbps); TX 0,52% / 3,40% (máx. abs. 116,825 Mbps)                               | Convertida em 2026-12-17 |
| IX-SP-V6-TOTAL             | RX OK (1,01% / 4,49%); TX MISMATCH (0,85% / 12,64%, máx. abs. 64,521 Mbps)                                             | Não converter; permanece pendente |
| MUVVI-TELECOM-TOTAL        | RX MISMATCH (0,05% / 13,52%); TX OK (0,54% / 3,58%)                                                                     | Não converter; permanece pendente |
| AGLINK-IP-TOTAL            | TX MISMATCH (2,83% / 23,30%, máx. abs. 18,389 Mbps)                                                                     | Não converter; permanece pendente |

### Exceções documentadas

Os painéis foram preservados e nenhuma tolerância global foi alterada.

- `SAM24H-SAM02-TOTAL` (`cmxrku5sg0fmol7pu8hdq6mss`): membros `cmsxk21dt03o1ssim1jujx5vb` (F1A Eth-Trunk1.3037) e `cmx8rnwzi448nl77ana6wau4s` (MX ae0.3037), cadência 380 s. Revalidado em 2026-12-17: RX OK (0,20% / 1,32%, máx. abs. 1,522 bps); TX OK (2,88% / 10,69%, máx. abs. 0,107 bps), 6 h; passa no critério estrito.
- `COMPUTIZE-TOTAL` (`cmxrkfaro02csl7pucjgstbkv`), painel `cl-236`: membro único `cmxitdethu1k8l78m3vqxw4ku` (VTA-MX204-BGP-01 ae0.2193), cadência 378 s. Revalidado: RX OK (0,14% / 1,18%, máx. abs. 220,45 Mbps); TX falha apenas no critério relativo (5,83% geral / 17,92% máx. hora), com desvio absoluto máximo de 100,9309 bps (~0,0001 Mbps) e equivalência nas amostras brutas 56/56 exata. **Exceção aceita pelo responsável em 2026-12-17**: interface virtual e painel publicados preservados; limite global do validador continua 5% / 12%.

### Rollback

- A migration dos dashboards V2/interfaces virtuais é aditiva; dados V1 permanecem intactos.
- Rollback de aplicação do validador: remover `/etc/systemd/system/netvision-api.service.d/…-virtual-validator-api.conf`, `systemctl daemon-reload` e `systemctl restart netvision-api`; a API volta à base `virtual-interfaces-b84e58bc` sem tocar no schema. Backup dos drop-ins/base em `/var/backups/netvision/20261217T184839Z-validator-api-dropins.tar.gz` e `20261217T184839Z-validator-api-base-server.cjs`.
- Rollback das conversões ELETRONET/IX-SP-V4: restaurar o dump pré-conversão `/var/backups/netvision/20261217T184937Z-virtual-pre-conversion-dashboards.dump` (ChartDashboard/ChartDashboardSection) e arquivar as virtuais `cmxrwytxe013jl7brkujtyr9g` / `cmxrwyuo8015tl7br4fro0qfd`; nenhuma tolerância foi alterada e os históricos próprios não são apagados por rollback de aplicação.
- Rollback de aplicação (API/Web para `b84e58bc`/`4cc0de90` ou releases anteriores) não remove as tabelas V2 nem as personalizações.
- Não executar rollback destrutivo das novas tabelas sem backup e autorização específica.
- O down da migration de ifIndex está em `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` e recusa converter se existir qualquer valor fora do intervalo INT4.

### Validação na expansão SNMP (2026-12-18)

- Lote 1 (12:57:46–13:58:10 UTC): dashboards `CLIENTES` v30 e `UPLINKS BGP` v4 preservados sem alteração de aparência; 31 virtuais ativas/READY; 259 amostras de virtual na janela; validação independente **262/262 amostras** contra a soma dos membros (0 divergências, 0 zeros artificiais, 0 lacunas >1,6×, 0 membros duplicados); validador de conversão (5%/12%) não foi alterado. Rotas de gráficos/virtuais presentes e protegidas por autenticação (401 sem sessão); edição não foi exercitada para evitar alteração de produção.
- Incidente do Lote 2 (~14:38–15:26 UTC): com a falha de coleta SNMP, as 31 virtuais ficaram `DEGRADED`; após o rollback do Lote 2 a coleta ainda se recuperava parcialmente às 15:21 UTC e as 31 virtuais permaneciam `DEGRADED` no snapshot final de 15:26:42 UTC. Nenhum dashboard, painel, virtual ou histórico foi alterado/apagado.
- **Cadência AUTO:** não recalculou automaticamente (permaneceu 378–392 s) quando membros do Lote 1 passaram a ~185–200 s; continuou íntegra (buckets com 2 amostras de membro em média, quality `COMPLETE`), sem duplicação/zeros artificiais. A decisão sobre revisão de cadência/código está no [`ROADMAP.md`](../ROADMAP.md) e detalhes em [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md).
