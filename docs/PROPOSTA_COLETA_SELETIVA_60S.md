# Proposta — coleta seletiva de 60 s em interfaces críticas (superada pela implementação de 2026-12-20)

> **Atualização de 2026-12-20:** esta proposta foi **superada** pela implementação efetiva descrita em [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md): perfis 60/120/180/300/600 s + personalizados, herança global → equipamento → interface, GET direcionado sem WALK, ownership único, `SelectiveSnmpPoller` com grade determinística, API `/api/snmp/collection/*` e área Web **Coleta SNMP**. O código e os testes estão prontos; **nada foi publicado nem ativado** (`SNMP_POLL_SELECTIVE_ENABLED=false`). A proposta original abaixo permanece como registro histórico das decisões de 18/12 (as referências a "SnmpCollectionProfile"/"SnmpCollectionOwnership" foram substituídas pelo modelo de 3 tabelas de políticas e pelo `SelectiveCollectionRegistry`).

**Status original:** **proposta para avaliação/aprovação**; nenhum código, migration, flag ou perfil foi criado/ativado nesta etapa. A coleta paralela em produção permanece em **180 s** para tráfego e **360 s** para auxiliares, com concorrência máxima de 4 workers e allowlist explícita. Este documento atende ao item "Próxima otimização" da expansão de 2026-12-18 e deve ser lido junto de [`COLETORES_SNMP.md`](./COLETORES_SNMP.md), [`INTERFACES_VIRTUAIS.md`](./INTERFACES_VIRTUAIS.md), [`HOMOLOGACAO_SNMP_PARALELO.md`](./HOMOLOGACAO_SNMP_PARALELO.md) e [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md). **Dependência confirmada pelo diagnóstico do incidente do Lote 2:** antes de qualquer coleta de 60 s é necessário implementar/validar o agendamento por vencimento planejado, o limite global de PDUs/s e por host, a consolidação dos Fast pollers e a reavaliação periódica da cadência AUTO das interfaces virtuais (incluindo suporte a membros heterogêneos e eventual perfil FAST com todos os membros a 60 s). A proposta permanece **não implementada** e a expansão está pausada.

## 1. Objetivo e escopo

Permitir cadência de **60 s**, por perfil explícito e somente leitura SNMP, para um subconjunto pequeno de interfaces críticas, sem duplicar a coleta normal de 180 s e sem aumentar a frequência de todo o parque. Alvos iniciais previstos:

- uplinks MPLS;
- IX/PTT;
- trânsito IP;
- TUDDO;
- CIRION/LEVEL3;
- SEABORN;
- COMPUTIZE;
- ELETRONET;
- interfaces críticas de clientes.

**Fora de escopo nesta proposta:** alterar equipamentos, executar desconexões, criar OIDs, alterar o coletor sequencial dos hosts fora da allowlist, mudar a aparência dos gráficos, converter novos painéis ou ativar a cadência de 60 s automaticamente.

## 2. Restrições que o desenho deve preservar

1. **Sem duplicidade nem sobreposição:** cada par `(interfaceId, categoriaMétrica)` tem um único dono de coleta (perfil seletivo **ou** coleta normal 180 s), nunca os dois.
2. **Lease/fencing por host:** o lease PostgreSQL (`SnmpHostLease`, TTL 60 s, heartbeat 20 s) continua sendo a autoridade por host; a coleta seletiva e o `POLL` normal não podem rodar simultaneamente no mesmo equipamento.
3. **Continuidade RX/TX:** `evaluateTrafficRate` continua sendo a única regra de cálculo; zero real é preservado, ausência de coleta não vira zero, reset/descontinuidade não gera pico artificial.
4. **Isolamento por operadora:** perfis, alvos, flags, limites e allowlist são por operadora; nunca misturar inventários.
5. **Somente leitura:** apenas GET/GETBULK/walk SNMP existentes; nenhuma operação administrativa (desconexão, reset, configuração).
6. **OIDs existentes e validados:** reutilizar constantes OID já homologadas nos perfis Huawei/Juniper/MikroTik; qualquer OID novo só entra após validação read-only com evidência no equipamento real.
7. **Sem dependência de laboratório:** configuração e operação pelo código oficial, banco e env da instalação; exemplos versionados sem credenciais.
8. **Rollback imediato:** desligar a flag/perfil restaura a coleta normal 180 s sem apagar histórico e sem DDL destrutivo.

## 3. Modelo de perfis e propriedade da coleta

### 3.1 Entidades propostas (fase de implementação futura)

| Entidade | Campos principais | Finalidade |
| --- | --- | --- |
| `SnmpCollectionProfile` | `id`, `operator`, `name`, `enabled`, `cadenceSeconds` (mín. 60), `priority`, `metricCategories` (array), `selector` (JSON), `version`, `createdById`, `createdAt`, `updatedAt` | Perfil nomeado, versionado e isolado por operadora |
| `SnmpCollectionProfileHost` | `profileId`, `deviceId`, `enabled` | Vínculo explícito equipamento → perfil (allowlist do perfil) |
| `SnmpCollectionProfileTarget` | `profileId`, `interfaceId`, `metricCategories`, `enabled`, `reason`/`category` | Alvo explícito interface + categoria; categoria de negócio: `uplink_mpls`, `ix_ptt`, `transito_ip`, `tuddo`, `cirion_level3`, `seaborn`, `computize`, `eletronet`, `cliente_critico` |
| `SnmpCollectionOwnership` | `operator`, `interfaceId`, `metricCategory`, `profileId`, `assignedAt`, único `(operator, interfaceId, metricCategory)` | Garante um único dono por interface/categoria e permite ao `POLL` normal filtrar o que não lhe pertence |

- **Seleção inicial por ID explícito de interface** (`interfaceId`) e categoria de negócio; seletores por nome/alias/regex são opcionais e limitados (máx. de alvos, validação de conflito e preview read-only). Nunca selecionar interface de outra operadora.
- **Categorias de métrica:** `traffic` (elegível a 60 s), `errors_discards` (opcional, default 180 s), `optical` (permanece 360 s), `status_oper` (180 s), `bgp_mpls_ppp` (auxiliares 360 s). A primeira implementação deve suportar **somente `traffic` a 60 s**; as demais continuam nas tarefas atuais.
- **Conflito:** tentativa de criar dois perfis ativos para o mesmo `(interfaceId, metricCategory)` é rejeitada na transação; desabilitar/remover o dono devolve a interface à coleta normal 180 s.
- **Auditoria:** log estruturado `snmp_selective_task` com `profileId`, `hostId`, `interfaceCount`, `task`, `startedAt`, `durationMs`, `outcome`, `failures`; persistência opcional de `collectionProfileId`/`collectionLane` em `InterfaceMetricSample` somente se a migração for aprovada (particionamento grande; ver §8).

### 3.2 Como evitar duplicidade com a coleta normal

1. **Resolução de propriedade por `(interfaceId, categoria)`**: o `SnmpService`/`ParallelSnmpPoller` carrega o mapa de ownership por host. No `POLL` normal de 180 s, interfaces com `traffic` atribuído a perfil seletivo são **excluídas da coleta de contadores de tráfego** e **não geram `InterfaceMetricSample`** naquele ciclo; os demais OIDs (status/erros/óptica quando aplicável) permanecem no dono definido para a categoria.
2. **Um único escritor por amostra:** somente a tarefa do perfil grava amostras de tráfego do alvo; a tarefa normal nunca calcula taxa para a mesma interface. A persistência usa o timestamp do poll e não mistura intervalos de 60 s e 180 s para a mesma interface.
3. **Retorno ao normal:** ao desabilitar o perfil, a primeira coleta normal volta a ler os contadores e usa o último contador conhecido como baseline; `evaluateTrafficRate` calcula a taxa pelo intervalo real acumulado e aplica reset/descontinuidade, evitando picos; se o intervalo exceder o limite de obsolescência, grava baseline sem taxa artificial.
4. **Lease único por host:** tanto o `POLL` quanto a tarefa seletiva adquirem `SnmpHostLease` do host; não há coleta concorrente de dois caminhos. Em host ocupado, a execução perdida é registrada como `SKIPPED` e não há enfileiramento em rajada.
5. **Sem duplicação em virtuais/painéis:** a soma de tráfego continua sendo responsabilidade da interface virtual sobre as amostras da membro; painéis convertidos já usam a virtual no lugar dos membros. Ao selecionar uma interface que participa de virtual, é obrigatório revisar a cadência AUTO antes da ativação (ver §7).

## 4. Agendamento, workers e segurança

- **Novo tipo de tarefa:** `POLL_SELECTIVE` (ou `FAST_TRAFFIC`) no `ParallelSnmpPoller`, com agenda própria por perfil/host, prioridade sobre auxiliares e **mesmo lease/fencing/cancelamento** do coletor paralelo.
- **Concorrência:** manter o pool de 4 workers existente ou reservar no máximo 1–2 workers dedicados (`SNMP_POLL_SELECTIVE_CONCURRENCY`, default 1, teto 2), com o teto global de concorrência do coletor sempre ≤ 4. A coleta normal e a seletiva compartilham o limite por host (um por host) e o limite global.
- **Sem sobreposição por host:** o agendador verifica `busy/activeTask`; se o host estiver em `POLL` normal quando o tick de 60 s chegar, o tick é pulado (não enfileira) e o próximo ocorre na grade seguinte. O lease continua sendo a barreira entre processos.
- **Jitter e intervalo real:** jitter de no máximo 15% (51–69 s) para 60 s — acima do mínimo de 45 s de `MIN_COUNTER_SAMPLE_SECONDS`; o cálculo usa sempre o intervalo real entre amostras. Sem "catch-up" de ticks perdidos; lacuna é tratada como ausência de coleta, não como zero.
- **Timeout/backoff:** usar o timeout por host já configurado (`SNMP_POLL_HOST_TIMEOUT_MS`, 90 s) e backoff/falhas por host; após falha, o alvo não bloqueia os demais; sessões são canceladas no timeout e o lease é liberado.
- **Feature flags (defaults seguros):**
  - `SNMP_POLL_SELECTIVE_ENABLED=false` (código default; produção só ativa explicitamente);
  - `SNMP_POLL_SELECTIVE_INTERVAL_SECONDS=60`;
  - `SNMP_POLL_SELECTIVE_CONCURRENCY=1` (teto 2);
  - `SNMP_POLL_SELECTIVE_MAX_HOSTS` / `SNMP_POLL_SELECTIVE_MAX_TARGETS_PER_HOST` (ex.: 8 hosts e 16 interfaces por host no piloto);
  - `SNMP_POLL_SELECTIVE_JITTER_RATIO=0.15`;
  - `SNMP_POLL_SELECTIVE_TIMEOUT_MS` (herda 90000 salvo ajuste justificado).
- **Observabilidade:** log por execução, contadores de `OK/ERROR/TIMEOUT/SKIPPED`, lease rows, duração/delay p50/p95/máx, `intervals > 2× cadência`, e conferência de que o `POLL` normal não contém o alvo.

## 5. Estratégia SNMP (sem inventar OIDs)

- **Reutilizar o mapa OID homologado** dos perfis existentes (Huawei NE8000/S6750/S6730/OLT, Juniper MX, MikroTik), por `ifIndex`; para tráfego usar os contadores HC (`ifHCInOctets`/`ifHCOutOctets` e equivalentes já mapeados) com precedência 64 bits e fallback 32 bits somente se o perfil já o fizer.
- **Coleta direcionada:** montar PDUs `GET`/`GETBULK` apenas com as colunas de tráfego dos `ifIndex` selecionados (lote de varbinds por PDU, respeitando limite do perfil/equipamento), em vez de percorrer todas as tabelas de interfaces; se um vendor exigir walk, restringir ao subconjunto e medir custo. Nenhum OID novo é introduzido sem validação read-only no equipamento real em etapa própria (F0).
- **Mesmas invariantes:** `MAX_PERSISTABLE_COUNTER`/sentinela Counter64, `evaluateTrafficRate`, detecção de reset/descontinuidade e teto de capacidade continuam valendo; nenhuma lógica paralela de cálculo.
- **Orçamento por host:** o perfil só pode incluir host com SNMP `CONNECTED`, allowlist explícita e limite de alvos; hosts com falha/backoff não recebem expansão automática.

## 6. Orçamento de recursos e limites propostos

- **Pré-medição:** antes do piloto, medir SNMP ops/min e duração média por host na cadência atual; o piloto deve começar com **1 host, 2–4 interfaces críticas**, 1 worker seletivo e janela de 60 min + 24 h.
- **Limites candidatos (a confirmar com a medição real):**
  - cadência seletiva p50 55–65 s, p95 ≤ 75 s, 0 ticks sobrepostos, 0 amostras duplicadas por `(interfaceId, timestamp)`;
  - erros/timeout/skip ≤ 1% das execuções seletivas, 0 impacto na cadência normal dos 18 hosts (manter 160–200 s médios e p95 ≤ 230 s);
  - CPU/RAM/load/WAL/banco dentro dos limites já usados na expansão (RSS p95 ≤ 1,5 GB, load p95 ≤ 3,0, disco ≥ 8 GB, WAL ≤ 2 GB, crescimento do banco ≤ 100 MB/h);
  - CPU dos equipamentos: comparar leitura existente antes/depois; não elevar degradação; se houver sinal de custo alto no equipamento, interromper e reduzir alvos/concorrência;
  - interfaces virtuais: 31 ativas/READY, sem perda de histórico, sem zeros artificiais, equivalência de soma mantida (validador atual), dashboards preservados.
- **Crescimento de banco:** para uma interface selecionada, 60 s gera ~3× mais amostras de tráfego que 180 s; o impacto deve ser estimado por `nº de alvos × 3× o custo atual` e acompanhado por tabela/partição; não alterar retenção nem apagar histórico para compensar.
- **Critério de parada:** qualquer regressão de cadência normal, erros, duplicidade, sobreposição, alarme, CPU/equipamento ou crescimento fora do limite => desabilitar o perfil/flag no lote afetado, sem tocar nos demais.

## 7. Interfaces virtuais, gráficos e 24 h

- A interface virtual continuará calculando a soma dos membros nas amostras reais; o validador de equivalência (`conversão`/histórico) permanece com os mesmos critérios (5% médio / 12% máx. hora), sem flexibilização.
- **Ponto de atenção (limitação atual):** `cadenceMode=AUTO` grava `cadenceSeconds` na criação/alteração de membros (mediana observada de 24 h) e **não recalcula automaticamente** quando a cadência dos membros muda. Se uma membro for acelerada para 60 s, a virtual continua no bucket armazenado (~378–392 s) até revisão explícita; isso é seguro contra zeros artificiais, mas não melhora a resolução sozinho. Antes de ativar 60 s em membros de virtuais, decidir: (a) manter a virtual na cadência atual, ou (b) criar revisão de cadência AUTO/MANUAL com nova validação e sem alterar aparência dos painéis. Não fazer mudança automática.
- Comparação de 24 h e séries contínuas não mudam de formato; ao final de cada fase, validar CLIENTES/UPLINKS BGP e o validador de virtuais.

## 8. Fases propostas (nenhuma executada agora)

1. **F0 — validação read-only de OIDs e custo:** identificar interfaces candidatas reais por categoria/operadora, conferir OIDs existentes via leitura, medir latência/ops por host. Sem escrita.
2. **F1 — implementação sob flag:** modelo/tabelas de perfil/ownership (migration aditiva), integração no `SnmpService`/`ParallelSnmpPoller`/`SnmpPoller`, exclusão no `POLL` normal, filtro no sequencial, testes unitários/integração (incluindo concorrência, lease, reset, duplicidade, rollback). Opcionalmente `collectionProfileId` em `InterfaceMetricSample` se o custo de migration for aceite.
3. **F2 — piloto controlado:** 1 host, 2–4 interfaces, `SNMP_POLL_SELECTIVE_ENABLED=true` só nesse host, 1 worker, 60 min + 24 h; comparar antes/depois (cadência, CPU/RAM/load/WAL/DB, SNMP do host, virtuais, alarmes).
4. **F3 — expansão por lotes:** ampliar alvos/hosts somente após critérios de F2; cada lote com rollback individual (desabilitar perfis do lote / flag), sem ampliar automaticamente.
5. **F4 — integração com gráficos:** se aprovado, revisar cadência AUTO/virtuais, painéis e retenção; atualizar documentação e homologações.

## 9. Rollback da coleta seletiva (quando implementada)

- `SNMP_POLL_SELECTIVE_ENABLED=false` (ou desabilitar os perfis do lote) e reiniciar `netvision-api`; manter `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi` e `netvision-mcp-readonly` ativos/validados.
- A coleta normal 180 s volta a incluir as interfaces liberadas, com baseline/continuidade via `evaluateTrafficRate`; leases expiram em ≤ 60 s ou são liberados no shutdown.
- Sem `DROP` de tabelas/partições e sem remoção de histórico; rollback de schema, se houver, somente conforme política de [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md) e [`CONSOLIDACAO_IMPLANTAR.md`](./CONSOLIDACAO_IMPLANTAR.md).

## 10. Critérios de aprovação para sair da proposta

- Aprovação explícita do responsável pela operadora e definição de um conjunto inicial pequeno de interfaces críticas (com IDs/nomes reais verificados, sem credenciais em relatórios).
- Orçamento de recursos e limites objetivos aprovados (seção 6), incluindo custo de 60 s no banco e no equipamento.
- Decisão documentada sobre cadência AUTO de virtuais (seção 7).
- Plano de testes/rollback e janela de piloto aprovados; nenhuma ativação automática.
