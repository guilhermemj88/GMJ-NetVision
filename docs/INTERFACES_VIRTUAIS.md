# Interfaces virtuais — arquitetura, operação e evidências

**Estado homologado (IMPLANTAR, 2026-12-17):** 35 registros no total, sendo **31 interfaces virtuais ativas** e 4 arquivadas; `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis; **25 painéis convertidos** para interfaces virtuais; 5 candidatos permanecem pendentes sem flexibilização dos critérios. Operação complementar em [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md) e arquitetura do módulo em [`GRAFICOS_MODULO.md`](./GRAFICOS_MODULO.md).

## 1. Arquitetura e modelo de dados

- `VirtualInterface` é uma entidade separada de `Interface`/`Device`; não interfere em topologia, descoberta SNMP, inventário físico ou mapas. Chave lógica `(operator, uid)`; `calculation=SUM_TRAFFIC`; `cadenceMode=AUTO`; `cadenceSeconds` efetiva; estado (`lastStatus`, `lastQuality`, `lastSuccessAt`, `lastComputedBucketStart`, `lastCompleteBucketStart`), controle de backfill e versão.
- `VirtualInterfaceRevision`: composição de membros versionada (`version`, `effectiveFrom`, `members`, `alignmentMode=HOLD_WITHIN_CADENCE`). Alterar membros cria nova revisão e **não reescreve** o histórico anterior; cada amostra registra `revisionVersion`.
- `VirtualInterfaceSample`: série própria no cadence de cálculo (`virtualInterfaceId`, `timestamp`, `revisionVersion`, `rxBps`, `txBps`, `memberCount`, `membersPresent`, `alignedMembers`, `quality`, `source`, `computedAt`). Partição/retenção equivalente fica na operação.
- `VirtualInterfaceHourly`: agregado horário para histórico longo (`sampleCount`, `rxBpsAvg/Min/Max`, `txBpsAvg/Min/Max`, `quality`, `source`, `firstSampleAt`, `lastSampleAt`). Mínimos/máximos ficam nulos quando o backfill usa apenas médias horárias válidas.
- `VirtualInterfaceBackfillJob`: execuções auditáveis e retomáveis — backfill automático limitado às **últimas 48 h** na criação e backfills manuais do `ADMIN` em lotes limitados.

## 2. Cálculo e alinhamento temporal

- **Soma RX/TX**: o cálculo periódico soma RX e TX dos membros em **uma única execução por bucket**, independentemente da quantidade de dashboards/painéis que usam a virtual. Não realiza SNMP/SSH; lê as séries já coletadas.
- **Sem dupla contagem**: membros são únicos na revisão; interface virtual não é membro de si mesma; painéis convertidos usam a série virtual no lugar dos membros originais (não somam membro + virtual ao mesmo tempo). A conversão só é aplicada após validação de equivalência.
- **Alinhamento**: aceita a última amostra válida do membro dentro da tolerância justificada pela cadência real (`HOLD_WITHIN_CADENCE`); amostra antiga/ausente não gera valor falso. `quality` registra `COMPLETE`, `PARTIAL` etc.; `membersPresent`/`alignedMembers` permitem auditoria.
- **Lacunas e zero real**: lacuna de coleta não é convertida em zero. Zero efetivamente coletado é válido e persiste como zero. O gráfico de virtual tem a mesma aparência de uma interface individual (RX/TX contínuos, comparação 24 h laranja pontilhada).
- **Cadência**: `cadenceMode=AUTO` deriva a cadência da operação; a reavaliação periódica com histerese/cooldown foi **publicada e homologada** em 18/12 (`49d128b3`; ver §9), levando as 31 virtuais ativas a **180 s**. A cadência efetiva e a idade da amostra são exibidas nos detalhes; não há promessa de resolução melhor que a cadência real dos membros.

## 3. Validação de equivalência e conversão de agregações

Critérios vigentes, **sem flexibilização**:

1. divergência média geral de RX/TX até **5%** contra a soma real dos membros;
2. divergência máxima em bucket horário até **12%**;
3. mesma resolução de bucket entre a prévia (`/conversion/validate`) e a consulta da virtual persistida/`apply`.

Problema investigado e corrigido em `1f5e334c`: a prévia antiga comparava buckets de ~380 s (cadência da virtual) contra buckets de 60 s da agregação, enquanto o `apply`, após criar a virtual, revalidava via plano de gráfico com buckets de 600 s (a escada pula 300 s quando a cadência mínima é 380 s) e excluía o bucket iniciado em `toMs` alinhado. A correção reagrupa a prévia no mesmo bucket do plano e estende a prévia por `maxAlignmentToleranceMs` (15 min). `validate` e `apply` passaram a usar a mesma resolução, janela, tratamento de lacunas e critério. Os limites globais não foram alterados.

**Conversão assistida (Web, ADMIN)**:

- lista candidatos e prévia a soma real dos membros;
- `validate` retorna divergências e elegibilidade;
- `apply` cria a virtual, gera revisão 1, agenda backfill e só então converte os painéis selecionados preservando título, posição, legendas, cores e referências (`refId` A/B) — substitui as fontes de agregação por consultas `virtual_interface.traffic.*`;
- painéis não convertidos permanecem como estão; o operador pode reverter a conversão restaurando o backup dos dashboards e arquivando a virtual (rollback de aplicação não remove tabelas nem históricos).

## 4. Backfill, retenção e revisão

- **Backfill automático**: ao criar a virtual, limita-se às últimas 48 h; job registra `processedBuckets`, `insertedBuckets`, `skippedBuckets`, mensagens e timestamps; pode ser retomado.
- **Backfill manual**: `ADMIN` pode solicitar janelas adicionais em lotes limitados; não sobrescreve histórico de revisão anterior.
- **Revisões**: alterar membros cria nova revisão com `effectiveFrom`; amostras antigas permanecem vinculadas à revisão antiga; o gráfico usa a revisão vigente em cada instante.
- **Retenção**: amostras/horários seguem a política operacional de retenção do banco (ver [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md)); o backfill não apaga bruto, apenas deriva séries. Não existe descarte automático de virtuais/histórico sem política aprovada.

## 5. Gestão pela interface Web

- Administração e edição ficam dentro de **GRÁFICOS** (não ocupam a navegação principal): `ADMIN` cria/edita/arquiva/backfilla virtuais, gerencia revisões e converte agregações; utilizadores autorizados consultam.
- Seletores pesquisáveis por equipamento/interface/alias/descrição; isolamento por operadora.
- Indicadores de estado: `READY`/`PENDING`/`ERROR`, frescor, idade da amostra, qualidade, cobertura, `membersPresent`/`alignedMembers`, última execução e backfill.
- O painel do dashboard usa a virtual como qualquer interface (RX/TX, período, refresh, comparação 24 h, expansão individual).

## 6. Estado homologado na IMPLANTAR (2026-12-17 19:55 UTC)

- 31 virtuais ativas, 4 arquivadas; dashboards `CLIENTES` v30 (115 painéis) e `UPLINKS BGP` v4 (372 painéis).
- **25 painéis convertidos** (21 homologados anteriormente + 2 em `UPLINKS BGP` para ELETRONET + 2 em `CLIENTES` para IX-SP-V4).
- Conversões aplicadas com dados reais/atuais:
  - `ELETRONET-TOTAL`: `validate` OK (RX 0,10% / 0,92%; TX 0,05% / 1,14%), `apply` 200, versão 1, `READY`, cadência 389 s; 2 painéis de UPLINKS BGP convertidos.
  - `IX-SP-V4-TOTAL`: `validate` OK (RX 0,51% / 3,19%, máx. abs. 100,067 Mbps; TX 0,52% / 3,40%, máx. abs. 116,825 Mbps), `apply` 200, versão 1, `READY`, cadência 392 s; 2 painéis de CLIENTES convertidos.
- **Candidatos pendentes** (revalidação real com o validador `1f5e334c`; não converter):

| Candidato | Revalidação real | Situação |
| --- | --- | --- |
| `73S-TELECOM-TOTAL` | RX 8,51% médio / 22,03% máx. hora; TX 6,51% / 20,86% | Pendente |
| `ITOP-SETE-LAGOAS-CONFINADO` | RX 13,41% médio / 33,72% máx. hora; TX OK (1,55% / 7,34%) | Pendente |
| `IX-SP-V6-TOTAL` | RX OK (1,01% / 4,49%); TX 0,85% / 12,64% (máx. abs. 64,521 Mbps) | Pendente |
| `MUVVI-TELECOM-TOTAL` | RX 0,05% / 13,52%; TX OK (0,54% / 3,58%) | Pendente |
| `AGLINK-IP-TOTAL` | TX 2,83% médio / 23,30% máx. hora (máx. abs. 18,389 Mbps) | Pendente |

### 6.1 Exceções documentadas

- `SAM24H-SAM02-TOTAL`: membros F1A `Eth-Trunk1.3037` e MX `ae0.3037`, cadência 380 s; revalidado em 2026-12-17: RX OK (0,20% / 1,32%, máx. abs. 1,522 bps); TX OK (2,88% / 10,69%, máx. abs. 0,107 bps), 6 h — passa no critério estrito.
- `COMPUTIZE-TOTAL`: painel `cl-236` com membro único MX `ae0.2193`, cadência 378 s; RX OK (0,14% / 1,18%); TX falha apenas no critério relativo (5,83% geral / 17,92% máx. hora), com desvio absoluto máximo ~100,9 bps e equivalência exata nas amostras brutas 56/56. **Exceção aceita pelo responsável em 2026-12-17**: interface virtual e painel publicados preservados; limite global do validador continua 5% / 12%.

### 6.2 Evidência de amostras e comparação

- Verificação real de amostras armazenadas contra a soma dos membros: **443/443** amostras conferidas em ciclo anterior; **1.612/1.612** amostras das 29 virtuais então ativas (6 h) conferidas exatamente contra a soma bruta (RX+TX), sem amostras ruins ou ausentes.
- Comparação com Grafana/Zabbix feita por consulta read-only ao datasource Grafana/Zabbix existente à época, sem registrar credenciais: divergências medianas de RX ~0,7–1,4% em grande parte dos painéis; painéis com divergência relativa alta (`SEABORN-IP` TX, `NETFLIX-02` TX) foram mantidos sem conversão até evidência conclusiva. A comparação direta da coleta SNMP do piloto com Zabbix/Grafana está pendente por token Zabbix inválido (`Not authorized`) e ausência de Grafana configurado no servidor; ver [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md).

## 7. Rollback

- Migration dos dashboards V2/interfaces virtuais é aditiva; dados V1 e histórico permanecem intactos.
- Validador `1f5e334c`: remover o drop-in `…-virtual-validator-api.conf`, `daemon-reload` e reiniciar a API (volta à base `virtual-interfaces-b84e58bc`); backups `20261217T184839Z-validator-api-dropins.tar.gz` e `20261217T184839Z-validator-api-base-server.cjs`.
- Conversões ELETRONET/IX-SP-V4: backup pré-conversão `20261217T184937Z-virtual-pre-conversion-dashboards.dump` (restaurar dashboards) e arquivar as virtuais; não apagar histórico.
- Rollback de aplicação (API/Web) não remove `ChartDashboard*`/`VirtualInterface*`; `DROP`/down destrutivo exige backup e autorização específica.

## 8. Validação durante a tentativa de expansão SNMP (2026-12-18)

- **Estado base:** 31 interfaces virtuais ativas/READY, 4 arquivadas; `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis preservados; nenhuma aparência/definição de painel foi alterada.
- **Lote 1 (12:57:46–13:58:10 UTC):** 259 amostras de virtual na janela, todas `COMPLETE`, 0 qualidade inválida, 0 `memberCount=0`, 0 `rx=tx=0`; validador independente (mesma regra `USABLE_TRAFFIC_SAMPLE_SQL` + `HOLD_WITHIN_CADENCE`) conferiu **262/262 amostras** contra a soma exata dos membros: 0 divergências, 0 amostras persistidas sem membros esperados, 0 revisões com membro duplicado, 0 lacunas >1,6× a cadência da virtual (`virtual-validation-20261218T125746Z.json`). As rotas de dashboards/virtuais seguem registradas e protegidas (HTTP 401 sem autenticação); o teste de edição/aparência não foi repetido para não alterar produção.
- **AUTO cadence — causa confirmada no diagnóstico de 18/12 (`16:31 UTC`):** permaneceu 378–392 s (distribuição 14×378, 9×380, 1×381, 3×384, 2×385, 1×389, 1×392) mesmo após membros do Lote 1 passarem a ~185–200 s. `resolveCadence()` só roda em create/update; `effectiveCadences()` mede a mediana de espaçamento de timestamps das amostras das últimas 24 h; `chooseVirtualCadenceSeconds()` escolhe a cadência do **membro mais lento** e o avaliador usa apenas `cadenceSeconds` persistido, sem reavaliação periódica. Os buckets continuaram íntegros (2 amostras de membro por bucket em média, `COMPLETE`), sem duplicação nem zeros artificiais. **Solução definitiva proposta (implementada, publicada e homologada em 18/12; ver §9 e relatório de publicação)** em §6 de [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md): cadência robusta por membro (mediana dos gaps recentes, excluindo lacunas >2,5× e amostras inválidas), reavaliação periódica de `AUTO` com histerese (3 confirmações, mudança >15%, ≥60 min entre mudanças, cooldown, manter atual em lacuna), escada discreta (60/120/180/240/300/360/600/900 s) escolhendo a menor ≥ cadência do membro mais lento, transição apenas para o futuro a partir do próximo limite alinhado (sem sobrescrever histórico/duplicar), qualidade inalterada (ausência = lacuna/`DEGRADED`; zero só real) e cadência observada exposta em DTO/Web.
- **Incidente do Lote 2 e integridade:** entre ~14:39 e ~15:47 UTC as 31 virtuais passaram a `lastStatus=DEGRADED` por ausência/atraso de amostras dos membros; a coleta normalizou-se às ~15:47 UTC e em 16:31 UTC todas estavam `READY`. A investigação das amostras de interface com contadores 32 bits (25 polls/3.131 linhas; 47 amostras inválidas usáveis; 201 buckets horários contaminados) **não encontrou contaminação em `VirtualInterfaceSample`**: 0 amostras virtuais >100 Gbps ou negativas e 0 amostras de 15:35–16:00 usando membro inválido. Porém **19 virtuais possuem membros que tiveram amostras inválidas** e devem ser revalidadas após a correção histórica (§5.4 do diagnóstico). Nenhum histórico de virtual foi apagado; a correção de dados não foi executada (aguarda aprovação).
- **Comparação de 24 h e séries:** formato/lógica de consulta e comparação não foram alterados; a continuidade visual depende da coleta regular dos membros (restabelecida após ~15:47 UTC).

## 9. Reavaliação periódica da cadência AUTO — publicada e homologada na IMPLANTAR (2026-12-18)

Implementação no commit `49d128b3` (arquivos `packages/shared/src/virtual-interfaces.ts`, `apps/api/src/infrastructure/virtual-interfaces/virtual-interface-evaluator.ts` e `virtual-interface-service.ts`):

- **Medida robusta:** por membro, mediana dos intervalos entre timestamps válidos em janela recente (mínimo 2 h, 4× a cadência atual, máximo 24 h), descartando lacunas maiores que 2,5× a mediana inicial e amostras inválidas/baseline já excluídas pela fonte (`USABLE_TRAFFIC_SAMPLE_SQL`).
- **Escolha e escada:** `VIRTUAL_CADENCE_LADDER = 15,30,60,120,180,240,300,360,600,900,1800,3600 s` (inclui 60 s para a futura coleta seletiva); membros heterogêneos usam o membro mais lento normalizado para o degrau mais próximo (ex.: 60/180/360 → 360 s; 60/180 → 180 s; todos 60 → 60 s). Os membros mais rápidos entram como média dentro do bucket, sem repetir pontos nem criar zeros.
- **Histerese:** reavaliação a cada 10 min (configurável no avaliador), 3 confirmações consecutivas da mesma proposta, variação mínima de 15 % entre degraus (ou correção de valor fora da escada), cooldown de 60 min após mudança e reset do candidato se a proposta oscilar ou houver lacuna de dados. Em lacuna de dados mantém a cadência atual e registra `status=DATA_GAP`.
- **Histórico preservado:** a troca grava `lastQuality.cadenceAuto.effectiveFrom` no primeiro limite alinhado estritamente após o último bucket materializado; `evaluateLive` só avalia buckets a partir de `effectiveFrom`, preservando o histórico materializado na grade antiga, revisões e `VirtualInterfaceSample`/`VirtualInterfaceHourly`. Upserts continuam idempotentes por timestamp; ausência continua lacuna/`DEGRADED`; zero só quando coletado.
- **Auditoria/DTO:** `lastQuality.cadenceAuto` guarda status (`STABLE`/`CANDIDATE`/`CHANGED`/`DATA_GAP`/`CONFLICT`), cadência observada por membro, proposta, confirmações, janela, avaliações e timestamps; `VirtualInterfaceStatusView` expõe `cadenceAuto` e `observedCadenceSeconds` (campos opcionais; nenhuma aparência de dashboard foi alterada).
- **Testes (`virtual-interface-auto-cadence.test.ts` 4/4 + serviço 8/8 + shared 12/12):** reavaliação 380→180 após 3 confirmações, membros 60/180 → 180, membros 60/180/360 sem duplicação/zeros, confirmações consecutivas/cooldown, lacuna de dados sem alterar cadência nem histórico, preservação de `cadenceAuto` nas atualizações de estado.
- **Publicação (2026-12-18):** código incluído na release API `snmp-counter-integrity-c71fd0e1` (migration 56 aplicada em 18:47:11 UTC); nenhuma aparência de dashboard foi alterada e os dashboards `CLIENTES` v30/115 painéis e `UPLINKS BGP` v4/372 painéis permaneceram intactos.
- **Homologação real:** transição executada em 2026-12-18 — as 31 interfaces virtuais ativas passaram de 378–392 s para **180 s** (`lastChangedAt=2026-12-18T19:09:39.977Z`, `effectiveFrom=2026-12-18T19:12:00Z`); ao final, 31/31 `READY` e `cadenceAuto.status=STABLE` (0 `CANDIDATE`/0 `CHANGED`/0 `DATA_GAP`, 8 avaliações, `observedSeconds=180` com membros em 186–188 s). Na janela oficial de 60 min (`19:07:16–20:07:16 UTC`), **558 amostras** (31 × 18 timestamps, 19:12–20:03) foram conferidas pelo validador independente: **558/558 conferem com a soma dos membros**, 0 divergências, 0 gaps >1,6×, 0 duplicatas/zeros artificiais; `VirtualInterfaceSample` máx. 78,93 Gbps RX/66,51 Gbps TX, 0 >1 Tbps/negativas/`rx=tx=0`. Histórico/revisões preservados; dashboards inalterados (`CLIENTES` v30/115, `UPLINKS BGP` v4/372). A verificação visual autenticada não foi possível sem credencial de operador; integridade validada por banco/API/validador.
- **Após a recuperação histórica (Fase 1 executada em 2026-12-18):** a revalidação das 19 virtuais afetadas encontrou **0 contaminação física 0/0**; na janela do incidente, com cadência observada, 271/274 amostras conferiram (3 diferenças pequenas em 15:56–15:58), 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida; 18 virtuais ativas afetadas com 9 amostras cada (17 com 9/9, `DOS-LINKS-TOTAL` 8/9) e MUVVI arquivada 0/0. Na janela recente pós-recuperação, **1.147/1.147** amostras conferiram. Detalhes em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4.4.
- **Durante a tentativa do Lote 2 (22:05:23–23:05:23 UTC):** 31/31 virtuais permaneceram `READY` a **180 s** AUTO; **620 amostras** na janela, **620/620 conferem exatamente** com a soma dos membros (0 mismatch, 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida, 0 duplicatas, `max_gap_s=180,0`); nenhuma amostra >1 Tbps/negativa/`rx=tx=0`; dashboards inalterados. O Lote 2 foi revertido por critério de cadência do coletor (não por virtuais) e as 31 virtuais seguiram `READY` a 180 s após o rollback (`31/31`, `cadenceSeconds=180`). Evidências em `/var/backups/netvision/20261218-snmp-recovery-expansion/lote2/virtuals-60min.txt`.
- **Investigação das 3 divergências históricas (2026-12-18) — encerrada sem alteração de valores:** as 3 diferenças entre 271/274 amostras da janela do incidente (`DOS-LINKS-TOTAL` 8/9, `ELETRONET`, `INFINIT-CONFINADO`) são **diferenças legítimas de alinhamento temporal**: foram materializadas na grade/cadência antiga, antes da transição AUTO para 180 s (`DOS-LINKS` 380 s, `ELETRONET` 389 s, `INFINIT` 381 s); recomputadas com a cadência histórica correta e os mesmos filtros de validade, reproduzem exatamente os valores armazenados (rx/tx idênticos). A divergência era metodológica do validador histórico, que usava a cadência atual (180 s). **Nenhum valor foi alterado** e nenhuma nova quarentena/reagregação foi necessária. Evidência: `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/virtual-divergences-investigation.txt` e [`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md) §7.

- **Janelas da otimização do agendamento (2026-12-18/20, 8/12/16/18 hosts):** 31/31 virtuais permaneceram `READY` a **180 s AUTO** em todas as janelas, com **620/620 amostras** conferidas por janela contra a soma exata dos membros (0 divergências, 0 `persisted_without_expected`, 0 `zero_bad`, 0 qualidade inválida, 0 duplicatas, `max_gap_s=180,0`), nenhuma amostra >1 Tbps/negativa/`rx=tx=0`; dashboards `CLIENTES` v30/6/115 e `UPLINKS BGP` v4/78/372 preservados; `VirtualInterfaceSample` máximo 97,26 Gbps. **Nota do validador:** a janela precisa estender-se por ≥1 cadência além do último bucket — com fim em `02:46:00Z` (Lote 3) o bucket `02:45:00` acusou 28 falsos mismatches porque seus membros foram coletados às `02:46:07`; com fim `02:48:00Z` → 620/620. Evidências em `/var/backups/netvision/20261218-snmp-scheduler-0d5c5744/{hosts8-60min,lote2,lote3,lote4}/virtuals-60min.json` e [`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md) §11.
## 8. Coleta seletiva por interface (60 s) e modo AUTO — integração

A coleta seletiva de tráfego por interface (perfis 60/120/180/300/600 s e personalizados; ver [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md)) **não exige mudança no motor de virtuais**: o avaliador já mede a cadência real dos membros pela mediana dos intervalos entre amostras válidas (`observedCadenceSeconds`) e escolhe a cadência da virtual pelo membro mais lento (`chooseVirtualCadenceSeconds`).

- **Todos os membros a 60 s** (todos em perfil seletivo 60 s): o modo AUTO converge para **60 s** após 3 confirmações consecutivas (histerese de 15 %, cooldown de 60 min, `effectiveFrom` no próximo bucket alinhado); o histórico anterior não é reescrito e as amostras virtuais passam a acompanhar a resolução de 60 s.
- **Membros com frequências diferentes** (ex.: 60 s e 180 s): a virtual permanece na **menor frequência efetiva (180 s)**, somando os membros no alinhamento temporal existente (`HOLD_WITHIN_CADENCE`).
- **Membros indisponíveis / lacunas reais**: preservadas como ausência (sem zeros artificiais); a cadência atual é mantida em `DATA_GAP` e o histórico não é apagado.
- **Ownership:** a interface membro pertence a um único coletor (seletivo **ou** POLL normal); a virtual apenas lê as amostras gravadas — não há coleta própria da virtual.
- **Revisões/histerese/cooldown/auditoria** (`lastQuality.cadenceAuto`, `VirtualInterfaceRevision`) inalterados.
- **Teste novo:** `apps/api/src/infrastructure/virtual-interfaces/virtual-interface-auto-cadence.test.ts` cobre "todos os membros a 60 s → AUTO converge para 60 s preservando o histórico" (além dos testes existentes de membros mistos 60/180 e lacunas).
- **Dashboards:** com amostras de 60 s disponíveis, `ChartQueryService` usa bucket RAW de 60 s (`min(SNMP_POLL_INTERVAL_SECONDS, 60)`); `assembleChartSeries` adapta a resolução ao espaçamento observado real — `CLIENTES` e `UPLINKS BGP` não precisaram de alteração de painéis.
- **Validação em produção (IMPLANTAR, piloto 60 s de 2026-12-21):** 31/31 virtuais permaneceram `READY` e `cadenceSeconds=180` (`cadenceAuto.status=STABLE`, `observedSeconds=180`) durante toda a janela real de 60 min; nenhuma virtual tem todos os membros no piloto (membros mistos 60/180 → permanecem 180 s conforme projetado); histórico, revisões, histerese e cooldown preservados; OLT X15 76/64 e dashboards `CLIENTES` v30 / `UPLINKS BGP` v4 inalterados. Ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §9.