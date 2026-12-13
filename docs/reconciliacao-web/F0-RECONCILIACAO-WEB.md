# Fase 0 — Reconciliação do Web (base única API + Web)

Data: 13/12/2026 · Branch: `feature/web-reconcile-edd06d1` · Worktree: `C:\projetos\GMJ-NetVision-web-reconcile`

Objetivo: uma base reproduzível com a **API/shared recuperados** (`release/alarm-lifecycle-recovered`, `e99a45f`) e o **Web realmente publicado** na IMPLANTAR (`edd06d1`), sem perder nada de nenhum dos lados.

Nada foi publicado, enviado (push), mesclado ou implantado. Não houve acesso a servidor, banco ou equipamento.

## 1. Origem

| Item | Valor |
|---|---|
| Base API/shared (autoridade da API) | `e99a45f2b88571e2846792d69a8d2dc190a237ce` (`release/alarm-lifecycle-recovered`) |
| Web publicado (autoridade do Web) | `edd06d1febc5f3966954de14aa332fb1be037fad` (01/12/2026 17:22 -0300) |
| Como edd06d1 entrou no repositório | `git fetch C:/projetos/GMJ-NetVision-implantar-integracao fix/fast-lease-reacquire-01-12:refs/imports/web-edd06d1` (fetch local, só leitura do clone de origem) + `refs/imports/edd06d1` apontando para o commit exato |
| Merge-base entre as duas linhas | `4cd04a0dc02386d841dee5193f897c7b8e99e559` |

Observação: o fetch trouxe automaticamente a tag `implantar-prod-api-3ed18fe` (seguimento de tags); ela foi apagada logo em seguida, pois não fazia parte da tarefa. Os refs `refs/imports/*` ficaram para rastreabilidade.

## 2. Inventário

### 2.1 Resumo por área (base `e99a45f` → `edd06d1`)

| Área | Diferença | Decisão |
|---|---|---|
| `apps/web` | 95 A, 37 M (33 em `src/`, 4 de configuração), 0 D | **edd06d1 integral** (fonte publicada) |
| `packages/ui` | nenhuma (árvore `55b62f73ac20` idêntica) | sem ação |
| `package.json` raiz | nenhuma | sem ação |
| `package-lock.json` | só pacotes do Web (abaixo) | **edd06d1** |
| `packages/shared` | 6 A, 4 D (pppoe*), 7 M | **base + acréscimos** (seção 3) |
| `apps/api` | 357 A, 16 D, 81 M | **base** (recuperada da produção) |
| `tools/` | 36 A, 1 D, 1 M | **base** (fora do escopo do Web) |

Não existe `playwright.config` nem pasta `public/` com diferença em nenhuma das árvores; `@playwright/test` aparece só no `apps/web/package.json` (nenhum arquivo do Web o importa hoje).

### 2.2 Os 95 arquivos novos do Web (classificação)

| Grupo | Qtde | Conteúdo |
|---|---|---|
| `app/` | 6 | `installation/route.ts` (+teste: identidade da instalação), `vsi-diagnostic-preview/page.tsx`, `responsive.css`, `responsive-content.css`, `adaptive-ui.test.ts` |
| `components/diagnostics/**` | 46 | Central de Diagnóstico (aba DIAGNOSTICS): `central/` (seleção de host, inventário, nota de autorização MAC), `mcp/` (painel e execução MCP VSI, área admin), `result/` (cartões de saúde, topologia, MAC learning, gaveta de evidências), `service/` (matriz de endpoints, topologia do serviço, fixtures de replay 3072) |
| `components/bgp/**` | 15 | Mitigação DDoS: AUTO-ALL, ponte FAST, telemetria, revisão de direção RX/TX, painel e monitor "liberar" Juniper DDoS, teste de capacidades de admin por plataforma |
| `components/` (raiz) | 10 | **`history-period-picker.tsx`, `history-range-view.tsx`, `metric-charts-range.test.tsx`** (histórico por período), `horizontal-scroll.tsx` (+teste), `vsi-diagnostic-panel.tsx` (+teste, +css), `global-interface-search.test.tsx`, `map-visual-v2-weathermap-styles.test.ts` |
| `lib/` | 17 | **`history-range.ts` (+teste)**, `juniper-ddos-liberar-api.ts`, `mpls-overview.ts`, `ui-density.ts`, `use-ddos-mitigation-ui.ts`, `use-topbar-layout.ts`, `vsi-diagnostic-preview.ts`, `vsi-mcp-status.ts`, `vsi-mcp-web-api.ts`, `vsi-service-api.ts`, `feature-flags.test.ts` e testes correspondentes |
| `src/` (raiz) | 1 | `vsi-homologation-route-absence.test.ts` |

### 2.3 Os 37 arquivos alterados do Web

- Configuração (4): `next.config.ts` (identidade da instalação no build, `images.unoptimized`, `env` NEXT_PUBLIC_*), `package.json` (next ^16.4.6, react/react-dom ^19.2.9, @playwright/test ^1.64.1), `tsconfig.json` e `vitest.config.ts` (alias `@gmj/shared` → fonte do workspace).
- App/estado (4): `globals.css`, `layout.tsx`, `providers.tsx`, `store/map-store.ts` (nova `WorkspaceView` `DIAGNOSTICS`).
- BGP/mitigação (8): `bgp-advertised-routes`, `bgp-mitigation-workspace`, `bgp-peer-detail`, `bgp-peer-table`, `bgp-workspace` (+testes) — capacidades por plataforma (Juniper somente leitura).
- Mapa/infra (13): `map-rail`, `map-status-bar`, `map-v2-legend`, `network-canvas`, `network-workspace`(+teste), `top-bar`(+teste), `hosts-workspace`, `global-interface-search`, `mpls-panel`(+teste), `snapshot-view`(+teste), `physical/physical-workspace`.
- Gráficos (1): `metric-charts.tsx` (seletor de período / intervalo).
- lib (5): `api.ts`, `feature-flags.ts`, `mitigation-api.ts`, `mitigation-labels.ts`, `telemetry-feedback.ts`.

### 2.4 O Web da base perdeu algo?

A base mudou 66 arquivos de `apps/web` desde o merge-base (port do visual v2 de produção, `79d6ec1` etc.). Verificação em três vias (merge-base → base contra edd06d1):

- 60 arquivos: blob idêntico em edd06d1.
- 6 arquivos (`globals.css`, `providers.tsx`, `map-v2-legend.tsx`, `network-canvas.tsx`, `top-bar.tsx`, `top-bar.test.tsx`): diferem só por formatação/reestruturação. Todo trecho do lado da base, sem espaços, está contido em edd06d1, ou é estrutura reorganizada cujos elementos existem em edd06d1 (modo WeatherMap `operational`, `OPERATIONAL_ITEMS`, estado `inconsistent`, `alarmCountByDevice`, `glyphEngine`, `measured`, os botões de navegação).

Conclusão: substituir o Web da base pelo de edd06d1 não perde funcionalidade.

## 3. Recuperado da fonte × reconstruído

### 3.1 Recuperado da fonte (cópia literal de edd06d1, conferida pelo hash do blob)

- `apps/web/**`: 389 arquivos; a árvore `0ed7aae954ac` é idêntica à de edd06d1.
- `package-lock.json`: blob `291e6c257d30`, idêntico ao de edd06d1.
- `packages/shared/src/installation-identity.ts` e `installation-identity.test.ts` (novos; blobs idênticos).
- `packages/shared/src/history-range.test.ts` e `vsi-service-diagnosis.test.ts`: testes da fonte para módulos cujo código é **idêntico** nas duas árvores.
- Trechos literais de edd06d1 inseridos em arquivos da base:
  - `bgp.ts`: `BgpDeviceCapabilities` e `BgpDashboardDevice.capabilities?`.
  - `mitigation.ts`: 9 campos opcionais de tempo (`sampleAt`, `sampleToDecisionMs`, `decisionMs`, `firstAbnormalAt`, `confirmationMs`, `commandMs`, `timingsMs`, `totalResponseMs`, `responseDeadlineExceeded`) e 12 campos opcionais de auditoria (`addressFamily`, `direction`, `directionSource`, `recoveryThresholdBps`, `samplesOver`, `samplesBelow`, `requiredSamples`, `trafficByDirection`, `triggeredDirections`, `sharedPolicy`, `sharedPolicyAutomationBlocked`, `notification`) em `MitigationAutoDecisionDto`; `engine.decisions?` em `MitigationFastBridgeStatusDto`.
  - `mitigation.ts`: o bloco AUTO de `BgpMitigationProfileDto` foi trocado pela definição de edd06d1, com campos opcionais. A versão da base havia sido **reconstruída** a partir do produtor e tornava obrigatórios `autoTrafficDirection`, `autoDesired`, `autoState` etc., o que reprovava a fixture do teste publicado `bgp-mitigation-workspace.test.tsx`. Com a definição da fonte, o typecheck da API continua com 0 erros. `bandwidthSource` passou da união `'DESCRIPTION'|'MANUAL'|'UNKNOWN'|null` para `string | null`, como em edd06d1.
- `index.ts`: uma linha `export * from './installation-identity'`.

### 3.2 Reconstruído

- **Nenhum arquivo foi reconstruído nesta fase.** Só a mescla aditiva nos arquivos da base (`bgp.ts`, `mitigation.ts`, `index.ts`) foi feita à mão, sempre com o texto literal da fonte.
- Os contratos que a base já marcava como reconstruídos continuam como estavam (ex.: tipos de `mitigation.ts` copiados de `2157a59`).

### 3.3 Shared continua superconjunto

| Versão | Exports nomeados (não-teste) |
|---|---|
| base `e99a45f` | 672 |
| reconciliado | 688 (**0 removidos**, 16 acrescentados) |
| edd06d1 | 646 |

Ficaram fora (de edd06d1, não usados pelo Web): `diagnostics.ts` (+teste), com 30 tipos `Diagnostic*`, `concludeDiagnosticRun` e `isDiagnosticBlockReason`. O Web não os importa (typecheck 0) e a API recuperada não os usa. Também foram mantidas as versões da base de `alert-center.test.ts`, `history.test.ts` e `ppp.test.ts`, que acompanham o shared recuperado. Os arquivos `pppoe*.ts` (do DeepSeek) **não foram tocados**.

## 4. Dependências

O `package-lock.json` de edd06d1 difere do da base **só** em pacotes do Web:
next e @next/* 16.3.1 → 16.4.6; react/react-dom 19.2.8 → 19.2.9; sharp/@img/* 0.35.3 → 0.35.5 (libvips 1.3.2 → 1.3.4); novo @playwright/test 1.64.1 (+playwright, playwright-core).
O `package.json` raiz e os da API, do shared e do ui não mudaram. O `apps/api/package.json` da base foi mantido. O de edd06d1 só acrescentava o script `platform:preflight`, cujo arquivo não existe na API recuperada.
O `npm ci` (Node 24.19.0, npm 11.17.0) passou sem alterar o lockfile.

## 5. Contrato Web → API

Varredura estática de todos os literais `/api/...` em `apps/web/src` (exceto testes), com o método inferido, contra todas as rotas registradas em `apps/api/src` (`app.get/post/put/patch/delete` e rotas com `method`/`url`). Script: `contract.js` (escrito para esta fase, não versionado).

- 202 rotas na API recuperada; 146 chamadas distintas do Web.
- 140 batem diretamente.
- 6 foram resolvidas à mão, todas presentes:
  - `/api/bgp${query}` e `/api/hosts${query}`: `GET /api/bgp` e `GET /api/hosts` existem;
  - `/api/vsi-mcp/web` + `/status`, `/coverage`, `/hosts/:id`, `POST /approvals`, `POST /executions`, `GET /executions`, `GET /executions/:id`, `POST /executions/:id/cancel`: todas em `vsi-mcp-web-routes.ts`;
  - `${base}/diagnostic-approvals|diagnose|diagnostics/:id|.../cancel` em `vsi-diagnostic-panel.tsx`: todas em `vsi-diagnostic-routes.ts`;
  - `/api/*` em `app/installation/route.ts` é só um comentário. A rota `/installation` pertence ao próprio Web, sem proxy.
- **Lacunas Web→API: 0.**
- Formato: o typecheck do Web contra o shared reconciliado dá 0 erros. Limite: o Web declara localmente alguns tipos de resposta (`lib/api.ts`). Divergências de formato fora do `@gmj/shared` só aparecem em execução, e a varredura estática não as detecta.

## 6. Resultados

| Verificação | Reconciliado | Baseline edd06d1 (árvore intocada) | Base `e99a45f` |
|---|---|---|---|
| typecheck web | **0 erros** | 0 erros | — |
| typecheck api | **0 erros** | — | 0 |
| typecheck shared | **0 erros** | — | — |
| typecheck ui | **0 erros** | — | — |
| `next build` (web) | **OK** (Next 16.4.6, 10 rotas) | OK (as mesmas 10 rotas) | — |
| testes web (vitest) | **137 arquivos / 1732 testes, 0 falhas** | 137 / 1732, 0 falhas | — |
| testes api | **117 / 1635, 0 falhas** | — | 1635/1635 |
| testes shared | **22 / 253, 0 falhas** (213 da base + 40 dos testes trazidos da fonte) | 222 (o shared próprio de edd06d1) | 213/213 |

Falhas introduzidas: **0**. Falhas pré-existentes no Web: 0.

Na primeira passada, antes dos acréscimos ao shared, o typecheck do Web acusava 26 erros: falta de `resolveInstallationModuleAvailability`, `BgpDeviceCapabilities` e campos de `MitigationAutoDecisionDto`, além da fixture do perfil. Os acréscimos da seção 3.1 zeraram todos.

À parte: `tools/mcp-netvision` não é workspace npm (`workspaces = apps/*, packages/*`), por isso o `@modelcontextprotocol/sdk` não é instalado na raiz e o `tsc` local dá 35 erros. É uma situação anterior a esta fase, e esta fase não mexeu em nada ali.

## 7. Paridade funcional

O Web reconciliado é byte a byte o de edd06d1 (árvore `0ed7aae954ac`), portanto todas as telas existem:

- Rotas do app router (saída do `next build`): `/`, `/_not-found`, `/installation`, `/login`, `/physical/catalog-preview`, `/physical/rack-lab`, `/snapshot/[token]`, `/view/map/[token]`, `/view/noc/[token]`, `/vsi-diagnostic-preview`.
- `WorkspaceView`: `MAP | HOSTS | PHYSICAL | BGP | ALERTS | DIAGNOSTICS`. A barra superior tem botões para as seis: Físico, Mapa, Hosts, BGP, Alertas (com contador), Diagnóstico.
- Histórico por período presente: `components/history-period-picker.tsx`, `components/history-range-view.tsx`, `lib/history-range.ts` (+teste), `metric-charts.tsx` integrado, `metric-charts-range.test.tsx` passando. Também `link-traffic-history`, `optical-history-charts`, `chart-history`. O `packages/shared/src/history-range.ts` é idêntico nas duas árvores e agora tem o teste da fonte.

## 8. Divergências restantes e riscos

1. **Identidade da instalação no build**: `next.config.ts` decide se a aba de mitigação DDoS aparece a partir de `NETVISION_INSTALLATION_ID`, ou do hostname (`netvision-implantar`) se ele faltar. Um build feito fora da IMPLANTAR sem essas variáveis esconde a aba. O comportamento é o da produção, mas é preciso lembrar disso nos ensaios.
2. `diagnostics.ts` de edd06d1 não entrou no shared (não é usado pelo Web nem pela API recuperada).
3. `BgpMitigationProfileDto` passou a ter campos AUTO opcionais (definição da fonte). Só muda o tipo; o runtime é o mesmo.
4. A API de edd06d1 (`2445e9133817`) e a recuperada (`8b50f82dce3a`) são diferentes. Valeu a recuperada, como manda a premissa, e a varredura não encontrou nenhuma chamada do Web sem rota.
5. A checagem de formato das respostas é só estática, pelos tipos do shared.
6. `tools/mcp-netvision`: typecheck fora do workspace (seção 6).

## 9. Hashes

| Item | Hash |
|---|---|
| Commit de importação do Web | `7ea029f9da32170fedd7504e02f6f99ae1c3d47b` |
| Commit de reconciliação do shared | `817a06015914f91b09ba2b7225c761fc4378db69` |
| Árvore `apps/web` (= edd06d1) | `0ed7aae954ac23264bdf4c80b2cdad6828613870` |
| Árvore `apps/api` (= e99a45f) | `8b50f82dce3a` |
| Árvore `packages/ui` (= ambos) | `55b62f73ac20` |
| Árvore `packages/shared` reconciliada | `5e969b5ba6ca` (base `a64d29f5fde8`, edd06d1 `d541fe503b64`) |
| `package-lock.json` (= edd06d1) | `291e6c257d30` |

## 10. Parecer

**GO** para desenvolver a interface do módulo GRÁFICOS sobre esta base (`feature/web-reconcile-edd06d1`). O Web é exatamente o publicado. A API e o shared são os recuperados, com o shared como superconjunto. Typecheck dá 0 erros nos quatro pacotes, o build passa e as suítes web 1732/1732, API 1635/1635 e shared 253/253 também. Não há lacunas Web→API. Condições:

- o histórico por período (`history-range`, `history-period-picker`) já existe e deve ser reaproveitado, não reescrito;
- não publicar a partir desta branch sem a conferência habitual de pré-voo; esta fase não autoriza publicação.
