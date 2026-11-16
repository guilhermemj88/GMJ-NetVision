# Diagnóstico VSI/VPLS — contrato entre o motor VSI/MCP e a aba

Status: PROPOSTA (DEV). Nada aqui está implementado. Referência visual: `index.html` nesta pasta.

## 1. O que existe hoje

| | Legado (em produção) | Motor VSI/MCP (branch `feature/vsi-mcp-diagnostics`) |
|---|---|---|
| Rota | `POST /api/hosts/:hostId/mpls/vsis/:vsiId/diagnose` + `GET .../diagnostics/:id` (job assíncrono) | `POST /api/vsi-mcp/tools/:tool` (síncrono, 8 ferramentas) |
| Tipo | `VsiDiagnosticResult` em `packages/shared/src/vsi-diagnostic.ts` | `ToolEnvelope<{diagnosis: EndpointDiagnosis}>` — só na API, sem tipo compartilhado |
| Escopo | 1 PE local + até 4 remotos | 1 PE por chamada (`diagnose_vsi`) ou 2 (`compare_vsi_endpoints`) |
| Saída bruta | completa (`evidence[].output`) | só `excerpt` truncado + `sha256` |
| Identidade da execução | `diagnosticId`, `operator`, `startedAt` | só `generatedAt` |

### Campos do motor novo já disponíveis (A)

- Envelope: `tool`, `status`, `generatedAt`, `hostId`, `vsiName`, `warnings[]`, `errors[]`, `skipped[]`.
- `evidence[]`: `id`, `source` (`LIVE_SSH` | `PERSISTED_SNMP`), `hostId`, `hostName`, `collectedAt`, `observedAt`, `command`, `sha256`, `bytes`, `complete`, `excerpt`.
- `diagnosis`: `status`, `dimensions` (VSI_STATE, AC_STATE, PW_STATE, AC_BINDING, MAC_LEARNING, ENCAPSULATION → `OK | ISSUE | NOT_EVALUATED`), `coverage`, `macSummary`, `notVerified[]`, `vlanPaths[]`, `pathRoles[]` (papel, mecanismo, `eTrunkId`, `reasons`, `missingEvidence`), `operationalRole`.
- `findings[]`: `code`, `severity`, `certainty`, `impactCertainty`, `title`, `explanation`, `caveat`, `hostId`, `evidence[]` (ids).
- `comparison` (2 pontas): `findings`, `vlanComparison`, `trafficObservation`.

### Campos que faltam (B)

| # | Falta | Onde resolver | Toca o motor? |
|---|---|---|---|
| F1 | Fatos estruturados por PE (estado da VSI, lista de AC/PW com estado e labels, E-Trunk, Eth-Trunk/LACP). O motor os calcula (`EndpointFacts`) mas não os devolve; a tela teria que extrair de frases | acrescentar `facts` ao `data` de `diagnose_vsi` | Sim, **aditivo** em `tools.ts` (sem mudar parser nem regra) |
| F2 | Falha de coleta estruturada. Hoje é `warnings: string[]` | acrescentar `collectionIssues[]` (`code`, `hostId`, `command`, `evidenceId`) ao lado de `warnings` | Sim, aditivo em `tools.ts` |
| F3 | Categoria do achado (falha / risco / inconclusivo / coleta / obsoleto / standby) | tabela `code → kind` no adaptador | Não |
| F4 | Agregação de vários PEs e descoberta de participantes | serviço novo de agregação | Não |
| F5 | Identidade da execução (`runId`, operador, motor, versão) e guarda do resultado | serviço novo | Não |
| F6 | Saída bruta completa da evidência | guardar o `stdout` por `runId` + `GET` por id | Não (o coletor já tem o texto) |
| F7 | Veredito e próximos passos estruturados | adaptador (regras da seção 4) | Não |
| F8 | Tipo compartilhado em `packages/shared` | arquivo novo `vsi-service-diagnosis.ts` | Não |

F1 e F2 são as únicas mudanças em arquivo do motor e precisam de autorização específica.

## 2. Contrato proposto (`packages/shared/src/vsi-service-diagnosis.ts`)

```ts
export type Basis = 'LIVE_SSH' | 'PERSISTED_SNMP' | 'NOT_READ' | 'COLLECTION_FAILED';
export type Freshness = 'CURRENT' | 'AGED' | 'STALE';

/** Todo valor exibido carrega de onde veio. value=null nunca vira "up" nem "down" na tela. */
export interface Observed<T> {
  value: T | null;
  basis: Basis;
  readingId: string | null;   // -> readings[]
  evidenceId: string | null;  // -> evidence[]
  observedAt: string | null;  // ISO
  freshness: Freshness | null;
  /** Valor do inventário mostrado como apoio quando basis != LIVE_SSH. Nunca decide o estado. */
  inventoryHint?: { value: T; observedAt: string; stale: boolean };
}

export type PathRole = 'ACTIVE' | 'STANDBY_EXPECTED' | 'DOWN_UNEXPECTED' | 'ROLE_UNKNOWN';
export type AxisState = 'PROVEN_OK' | 'ISSUE' | 'NOT_CONFIRMED' | 'NOT_READ' | 'STALE' | 'NOT_APPLICABLE';
export type FindingKind = 'FAILURE' | 'RISK' | 'INCONCLUSIVE' | 'COLLECTION' | 'STALE_DATA' | 'STANDBY_EXPECTED' | 'INFO';

export interface VsiServiceDiagnosis {
  schemaVersion: 1;
  engine: 'VSI_MCP' | 'LEGACY';
  engineVersion: string;                 // commit da build
  runId: string;
  vsiName: string;
  operator: { username: string; role: string };
  startedAt: string; completedAt: string;
  verdict: { status: 'OK' | 'WARNING' | 'FAILED' | 'INCONCLUSIVE' | 'NO_CURRENT_READING';
             clauses: Array<{ code: string; params: Record<string, string | number> }> };
  axes: { redundancy: Axis; service: Axis; mac: Axis; evidence: Axis };
  endpoints: EndpointView[];             // TODOS os participantes descobertos, lidos ou não
  links: PwLinkView[];
  findings: FindingView[];
  nextSteps: NextStep[];
  readings: Reading[];
  evidence: EvidenceRef[];
}
export interface Axis { state: AxisState; clause: { code: string; params: Record<string, string | number> }; findingCodes: string[] }

export interface Reading {
  id: string; kind: 'SSH_SESSION' | 'SNMP_CYCLE';
  hostId: string; hostName: string;
  startedAt: string; completedAt: string | null;
  inThisRun: boolean;                    // false = reaproveitado de outra execução; a tela separa
  outcome: 'OK' | 'PARTIAL' | 'FAILED';
}
export interface EvidenceRef {
  id: string; readingId: string; hostId: string; hostName: string;
  source: 'LIVE_SSH' | 'PERSISTED_SNMP';
  command: string | null; collectedAt: string; observedAt: string | null;
  complete: boolean; bytes: number; sha256: string | null;
  usedLines?: number[];                  // linhas que o parser consumiu (destaque no drawer); opcional
  outputUrl: string;                     // GET da saída bruta completa
}

export interface EndpointView {
  hostId: string; hostName: string; platform: string | null; loopback: string | null;
  discoveredBy: 'REQUESTED' | 'INVENTORY_SAME_VSI' | 'PW_PEER';
  collection: 'READ' | 'PARTIAL' | 'NOT_READ' | 'NOT_AUTHORIZED' | 'FAILED';
  accessRole: PathRole | null;           // papel do ACESSO (redundância). Não fala da VSI.
  serviceState: AxisState;               // VSI+AC+PW desta ponta
  vsi: Observed<{ state: 'UP' | 'DOWN'; signaling: string | null; encapsulation: string | null; mtu: number | null; rd: string | null }>;
  acs: Array<{ interfaceName: string; state: Observed<'UP' | 'DOWN'>; blocked: boolean | null;
               role: PathRole | null; carrier: string | null; vlan: string | null }>;
  pws: Array<{ peerAddress: string; peerHostId: string | null; state: Observed<'UP' | 'DOWN'>;
               localLabel: number | null; remoteLabel: number | null; tunnel: string | null; stale: boolean }>;
  ethTrunks: Array<{ name: string; operStatus: Observed<'UP' | 'DOWN'>; workingMode: 'LACP' | 'NORMAL' | null;
                     selected: number | null; members: Array<{ port: string; status: string | null }>;
                     eTrunkId: number | null; remoteEthTrunkId: number | null; role: PathRole }>;
  eTrunks: Array<{ id: number; state: Observed<'MASTER' | 'BACKUP' | 'INITIALIZE'>; causation: string | null;
                   priority: number | null; peerPriority: number | null; peerIp: string | null;
                   members: Array<{ interfaceName: string; state: string | null; causation: string | null; remoteId: number | null }> }>;
  mac: Observed<{ total: number; viaAc: number; viaPw: number; viaUnresolved: number; byLearnedFrom: Record<string, number> }>;
  missingEvidence: string[];             // de pathRoles[].missingEvidence + dimensões NOT_EVALUATED
}
export interface PwLinkView { aHostId: string; bHostId: string | null; bAddress: string;
  state: 'UP_BOTH' | 'UP_ONE_SIDE' | 'DOWN' | 'NOT_CONFIRMED' | 'STALE'; labelsMatch: boolean | null; findingCodes: string[] }

export interface FindingView {
  id: string; code: string; kind: FindingKind;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  certainty: string; impactCertainty: string;
  hostId: string | null; component: 'VSI' | 'AC' | 'PW' | 'MAC' | 'ETH_TRUNK' | 'E_TRUNK' | 'ENCAPSULATION' | 'INVENTORY' | 'COLLECTION';
  title: string; explanation: string; caveat: string | null;   // textos do motor, sem reescrita
  evidenceIds: string[]; nextStepIds: string[];
}
export interface NextStep { id: string; hostId: string; operation: string; command: string | null;
  homologated: boolean; reasonFindingIds: string[]; reasonCode: string }
```

Representação por PE (C): `EndpointView` acima. Eth-Trunk e E-Trunk são listas separadas ligadas por `eTrunkId`/`remoteEthTrunkId`; a relação não é presumida 1:1 (o E-Trunk 4 do VTA-01 tem dois membros).

## 3. Agregação multiponto (D)

1. **Descoberta.** Participantes = PE pedido + PEs do inventário com VSI de mesmo nome + peers dos PWs resolvidos para host pelo IP exato de loopback (critério que o legado já usa). Peer sem host correspondente entra como participante sem `hostId`. Nenhum participante descoberto é omitido; o não lido aparece com `collection: 'NOT_READ'`.
2. **Coleta.** Uma chamada `diagnose_vsi` por PE autorizado (uma aprovação one-shot por host, como hoje). Para cada par de PEs lidos que compartilham PW, uma `compare_vsi_endpoints`. Todas dentro do mesmo `runId`.
3. **Composição.** `findings` = união, deduplicada por `code + hostId + evidenceIds`. Os achados de comparação entram com os dois hosts.
4. **Estado por eixo.**
   - `redundancy`: `PROVEN_OK` só com um caminho `ACTIVE` e os demais `STANDBY_EXPECTED`, todos por leitura direta. Qualquer `DOWN_UNEXPECTED` → `ISSUE`. `ROLE_UNKNOWN` → `NOT_CONFIRMED`.
   - `service`: `PROVEN_OK` só se, em todo PE com acesso `ACTIVE`, VSI/AC/PW estiverem `OK` por leitura direta desta execução. PE em `STANDBY_EXPECTED` com VSI down conta como esperado (`VSI_DOWN_STANDBY_EXPECTED`). Qualquer PE participante sem leitura → `NOT_CONFIRMED`.
   - `mac`, `evidence`: derivados de `macSummary`/`coverage` e de `readings`.
5. **Sem atenuação por redundância.** `DOWN_UNEXPECTED`, `REDUNDANCY_PEER_MEMBER_DOWN`, `ETRUNK_PEER_UNREACHABLE` mantêm a severidade do motor mesmo com outro caminho ativo. O veredito fica `FAILED`; a frase acrescenta, se comprovado, que o outro caminho está ativo.

## 4. Veredito automático (E)

Precedência (a primeira regra que casar decide):

| Ordem | Condição | `verdict.status` |
|---|---|---|
| 1 | Existe achado `kind=FAILURE` com `certainty=CONFIRMED` | `FAILED` |
| 2 | Nenhuma leitura direta nesta execução e a mais recente é `STALE` | `NO_CURRENT_READING` |
| 3 | `service` ≠ `PROVEN_OK` ou algum participante não lido | `INCONCLUSIVE` |
| 4 | Existe achado `kind=RISK` | `WARNING` |
| 5 | Todos os eixos `PROVEN_OK` | `OK` |

A frase é a concatenação de cláusulas com código e parâmetros (`REDUNDANCY_PROVEN {eTrunkId, masterHost, backupHost}`, `SERVICE_NOT_READ {read, total}`, `LAST_DIRECT_READING {ageDays}` …). O frontend só tem o dicionário `código → modelo de frase`. Não há texto livre gerado; cláusula sem modelo é erro de teste.

## 5. Evidência, tempo e tipos de ausência (F, G, H)

- **Vínculo (F):** `FindingView.evidenceIds` e `Observed.evidenceId` apontam para `evidence[]`; cada evidência aponta para o `Reading`. Achado sem evidência só é aceito para `kind=COLLECTION` e `INCONCLUSIVE`.
- **Tempo (G):** `collectedAt` (quando o NetVision leu), `observedAt` (quando o equipamento foi visto, no SNMP), `Reading.inThisRun`. Leituras de execuções diferentes ficam em `readings` distintos e a tela as lista separadas.
- **Validade:** `freshness` calculada na API. Proposta: SSH `CURRENT` até 15 min, `AGED` até 24 h, `STALE` depois. SNMP: `STALE` quando o registro filho é mais de 15 min anterior ao da VSI (constante `PERSISTED_PW_STALE_MS` já existente). **Os limites de SSH são decisão do operador.**
- **Três ausências distintas (H):**

| Situação | `basis` | `FindingKind` | Na tela |
|---|---|---|---|
| Falha operacional lida no equipamento | `LIVE_SSH`, valor DOWN | `FAILURE` | vermelho, ✕ |
| Comando falhou, truncou, não autorizado | `COLLECTION_FAILED` | `COLLECTION` | ciano, "falha de coleta" |
| Nunca foi pedido / PE fora do escopo | `NOT_READ` | `INCONCLUSIVE` | violeta, "NÃO CONFIRMADO" |
| Registro antigo do inventário | `PERSISTED_SNMP` + `stale` | `STALE_DATA` | cinza, relógio |
| Down esperado por Backup comprovado | `LIVE_SSH` | `STANDBY_EXPECTED` | ardósia, ⏸ |

Tabela `code → kind` (adaptador): `VSI_DOWN`, `AC_DOWN`, `ALL_PW_DOWN`, `PW_DOWN`, `VLAN_*DISABLED/DISCARD`, `REDUNDANCY_PEER_MEMBER_DOWN`, `ETRUNK_PEER_UNREACHABLE` → FAILURE · `MTU_MISMATCH`, `PW_STATE_ASYMMETRIC`, `MAC_FLAPPING_REPORTED`, `ETRUNK_FORCED_STATE`, `TRUNK_MEMBER_NOT_SELECTED`, `*_MISMATCH*` → RISK · `*_UNRESOLVED`, `*_NOT_EVALUATED`, `PATH_ROLE_UNKNOWN`, `VSI_DOWN_ROLE_UNKNOWN`, `COMPARISON_INCONCLUSIVE`, `VSI_EVIDENCE_MISSING`, `AC_CONFIG_MISSING` → INCONCLUSIVE · `VLAN_OUTPUT_INCOMPLETE` + `collectionIssues` → COLLECTION · `PERSISTED_*` → STALE_DATA · `VSI_DOWN_STANDBY_EXPECTED`, `STANDBY_PATH_IDLE`, `PW_DOWN_ON_INACTIVE_PATH`, `PW_STATE_ASYMMETRIC_INACTIVE_PATH` → STANDBY_EXPECTED · `*_PROVEN`, `MAC_LEARNED_AT_PW_UP`, `RD_SAME_VALUE_DIFFERENT_NOTATION` → INFO. Código sem entrada na tabela quebra o teste do adaptador.

## 6. Rastreabilidade (I)

- Cabeçalho mostra `engine`, `engineVersion`, `runId`, operador e horário.
- Todo elemento com estado tem `data-finding-code` ou `data-evidence-id`; o drawer mostra comando, host, `collectedAt`, `sha256`, `complete` e a saída bruta.
- Ação "JSON da execução" baixa o `VsiServiceDiagnosis` exatamente como a API devolveu.
- Teste de contrato: para cada fixture, todo `evidenceId`/`readingId`/`nextStepId` referenciado existe.

## 7. Transição do legado (uma aba só)

1. **Frontend DEV contra fixtures.** Componentes novos consomem `VsiServiceDiagnosis`. Duas fixtures (3066, 3072) escritas a partir das capturas reais. Rota operacional intacta.
2. **Adaptador do legado.** `VsiDiagnosticResult → VsiServiceDiagnosis` com `engine: 'LEGACY'`: `checks` viram `findings` (`FAILED→FAILURE`, `INSUFFICIENT_DATA→INCONCLUSIVE`), `local`+`remotes` viram `endpoints`, eixo `redundancy = NOT_APPLICABLE` ("o motor legado não avalia redundância"). A mesma tela passa a servir os dois motores.
3. **Seleção do motor na API**, por família de equipamento: `VSI_MCP` só onde a matriz de capacidades estiver `HOMOLOGATED` e `VSI_MCP_ENABLED=true`; caso contrário `LEGACY`. A resposta sempre diz qual motor rodou. Sem mistura: um `runId` tem um único motor.

Rotas novas propostas (só após GO): `POST /api/vsi-service-diagnostics` (cria execução), `GET /api/vsi-service-diagnostics/:runId`, `GET .../evidence/:id/output`. As rotas atuais não mudam.

## 8. Componentes

| Reaproveitado (`apps/web/src/components/diagnostics`) | Uso |
|---|---|
| `diagnostics-workspace.tsx` (seleção de host/VSI, aprovação, estados de carga) | sem mudança |
| `result/evidence-drawer.tsx` | + destaque de linhas, `sha256`, copiar |
| `result/running-stepper.tsx` | progresso por PE durante a execução |
| `result/health-model.ts` (`freshnessLabel`, tons) | base de `Freshness` e dos tons |
| `Section`/`StatusChip`/`CheckRow` de `result-view.tsx` | seções recolhíveis e selos |
| tokens de `app/globals.css` | substituem as cores fixas de `result-view.module.css` |

Novos: `VerdictHeader` (+ `AxisTile`), `FindingList`/`FindingRow`, `ServiceTopology` (N PEs, gerado dos dados), `EndpointMatrix` (colunas por PE; vira cartões empilhados abaixo de 900 px), `ObservedCell`, `RoleBadge`, `OriginBadge`, `NextSteps`, `ReadingsList`. `health-cards.tsx` e `topology-diagram.tsx` (2 PEs fixos) saem quando o adaptador do legado estiver pronto.

## 9. Testes de aceitação da interface

1. 3066: veredito `NO_CURRENT_READING`; nenhuma célula verde; VSI/AC/PW mostram "UP EM 09/11" com origem SSH e data.
2. 3066: achado do MAC no Eth-Trunk6 aparece como `INCONCLUSIVE`, nunca `FAILURE`; aponta para as 3 evidências.
3. 3072: veredito `INCONCLUSIVE`; eixo redundância `PROVEN_OK`; eixo serviço `NOT_CONFIRMED`.
4. 3072: LIKEE mostra MASTER e "SERVIÇO NÃO CONFIRMADO" ao mesmo tempo; nenhuma célula VSI/AC/PW verde.
5. 3072: VTA-01 em Backup não gera item em "Falha comprovada" nem conta em pendências.
6. 3072: os 3 PEs aparecem; o MQT, não lido, tem coluna própria.
7. 3072: PW de 27/10 aparece como OBSOLETO, não como UP.
8. Config truncada do Eth-Trunk26 aparece em "Falha de coleta", fora de "Falha comprovada".
9. Fixture sintética de teste com `DOWN_UNEXPECTED` + outro caminho ativo: veredito `FAILED`, achado `CRITICAL`.
10. Estado nunca depende só de cor: todo selo tem ícone e palavra (teste por papel/texto acessível).
11. Todo valor exibido tem selo de origem; clicar abre o drawer da evidência certa.
12. 1920, 1280 e 430 px sem rolagem horizontal da página; matriz empilha por PE em 430.
13. Resultado `engine: 'LEGACY'` mostra o selo do motor e o eixo de redundância como não avaliado.
14. Cláusula de veredito sem modelo de frase e `code` sem `kind` falham no teste.
