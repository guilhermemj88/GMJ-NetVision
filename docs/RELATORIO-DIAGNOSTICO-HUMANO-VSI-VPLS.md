# RELATÓRIO — Diagnóstico humano VSI/VPLS separado do MCP para agentes

Branch local: `feature/diagnostico-humano-vsi-vpls` (base `feature/vsi-mcp-api-update-incremental`, API em produção ee9471b).
Escopo desta entrega: **somente desenvolvimento local**. Nenhum SSH real, deploy, restart, migration ou alteração de produção.
O MCP dedicado em produção (porta 3343, conta `svc-mcp-vsi`, oito ferramentas, políticas) **não foi alterado**: nenhum arquivo de `vsi-mcp/` foi modificado.

---

## 1. Arquitetura dos dois produtos

Decisão de produto: **a aba Diagnóstico VSI/VPLS é para operadores humanos; o MCP dedicado é para agentes de IA.** Os dois compartilham a base técnica, mas têm interfaces, rotas e ciclos de vida independentes.

| | Diagnóstico humano | MCP para agentes |
|---|---|---|
| Quem usa | Operador (ADMIN/OPERATOR) na Web | Agente de IA autorizado |
| Interface | Aba Diagnóstico: equipamento → VSI → **Executar diagnóstico VSI** → etapas → laudo | 8 ferramentas MCP (`list_vsi`, `diagnose_vsi`, …) |
| Rotas | `/api/hosts/:hostId/mpls/vsis/:vsiId/diagnose`, `/diagnostic-approvals`, `/diagnostics/:id` | MCP 3343 e `/api/vsi-mcp/web/*` |
| Motor | `VsiDiagnosticService` (executor direto) | Engine MCP dedicado |
| Autorização | Perfil de diagnóstico + aprovação one-shot (ADMIN) por execução | Política de cobertura + perfis MCP, conta `svc-mcp-vsi` |
| Depende do outro? | **Não** (funciona com o MCP parado) | **Não** (não depende da tela) |

Componentes compartilhados (sem duplicar motor técnico): parsers VSI/MPLS, modelos de evidência, correlação (`correlateVsiEvidence`, `correlateReciprocalVsi`, `selectRemoteCandidate`, `observeMplsLoopback`, `observeHuaweiPing`), políticas de comando somente leitura e a lista de exclusão de equipamentos (F1A).

## 2. Alterações na Web

- `diagnostics-workspace.tsx`: o diagnóstico humano (antes "LEGADO") virou a experiência principal. Removidas as abas "MCP DEDICADO / LEGADO", o banner "LEGADO… será removido", a anotação "MCP autorizado/sem perfil MCP" da lista de equipamentos e qualquer seleção de ferramenta MCP na experiência do operador.
- `vsi-diagnostic-panel.tsx`: botão principal **"Executar diagnóstico VSI"**; "Preparar/Renovar janela" → "Autorizar execução / Renovar autorização" (continua a janela one-shot do ADMIN); aviso ao não-ADMIN de que a autorização é concedida por administrador.
- **Laudo** (`result-view.tsx`, `health-model.ts`): nova seção **"Descoberta do PE remoto"** (índice persistido, peers observados ao vivo e associação ao inventário, resultado da descoberta). Preserva todos os blocos existentes: topologia dos PEs, VSI local/remota, PWs e labels, ACs, loopbacks/underlay, reachability, evidências e comandos, achados com status, limitações, contexto de execução. Resultados sem o campo `discovery` (motor anterior) não mostram a seção.
- **Nova área administrativa do MCP** (`mcp/mcp-admin-area.tsx`): a interface de testes das ferramentas MCP foi movida, sem perder funcionalidade, para um bloco `<details>` "Administração · testes do MCP dedicado (agentes de IA)", **visível só para ADMIN**, com seletores próprios, que **só monta e só consulta a API depois de aberto**.
- Histórico/resultados guardados por serviço (`VsiServiceWorkspace`) permanecem inalterados.

## 3. Correção do bloqueio por PW ausente

**Causa raiz** (`vsi-diagnostic-service.ts`, `execute()`): antes de qualquer SSH exigia `job.vsi.pws.length === 1` e exatamente um host de inventário por `remoteHostId`/IP; caso contrário encerrava com `INSUFFICIENT_DATA — "É necessário um único candidato remoto no inventário antes do SSH."`. No S6750, o SNMP persistido tem 0 PW em todas as 179 VSIs, logo o diagnóstico nunca chegava ao equipamento.

**Correção:** o índice persistido de PW deixou de ser pré-condição universal. Passou a ser uma **limitação de evidência**:

- índice único e resolvido → caminho **indexado** inalterado (precheck de inventário, `ssh.validate` dos dois PEs antes de qualquer CLI);
- índice ausente (0), ambíguo (N) ou não resolvido → registra o aviso `PW_INDEX_*`, valida o PE local e **coleta primeiro o PE local**; o PE remoto só entra depois, a partir da evidência real.

Endurecimento adicional: o IP do peer observado **deve mapear a exatamente um equipamento do inventário**; um `remoteHostId` persistido só confirma, nunca desempata nem sobrepõe um IP duplicado.

## 4. Modelo de diagnóstico progressivo

1. **Persistido:** VSI/PW/AC do inventário (sempre registrado como evidência `PERSISTED_SNMP`).
2. **Evidência faltante:** avalia o índice de PW (`UNIQUE_RESOLVED | ABSENT | AMBIGUOUS | UNRESOLVED`).
3. **PE local autorizado:** SSH somente leitura (`display mpls ldp`, `display ip interface brief`, `display vsi name … verbose`, interface do AC).
4. **Candidatos remotos a partir de evidência real:** peers do `display vsi … verbose` ao vivo (ou, se não houver, peers persistidos).
5. **PE remoto, se autorizado:** só com associação única ao inventário, fora da lista de exclusão e com perfil/autorização de diagnóstico.
6. **Correlação:** reciprocidade de peer e labels, ping entre loopbacks, classificação de underlay, correlação VSI/PW/AC.
7. **Resultado por evidência:** conclusivo ou inconclusivo, sempre com o campo `discovery.outcome`:

| `outcome` | Significado | O que acontece |
|---|---|---|
| `INDEXED_REMOTE_CONFIRMED` | remoto indexado e confirmado | fluxo completo |
| `LIVE_REMOTE_DISCOVERED` | remoto descoberto pelo PE local | fluxo completo |
| `NO_PEER_OBSERVED` | nenhum peer | só PE local; inconclusivo |
| `MULTIPLE_PEERS` | mais de um peer | não escolhe automaticamente; só PE local |
| `REMOTE_NOT_IN_INVENTORY` | peer sem equipamento único | não presume; só PE local |
| `REMOTE_NOT_AUTHORIZED` | remoto sem perfil de diagnóstico | nada enviado ao remoto; só PE local |
| `REMOTE_EXCLUDED` / `LOCAL_EXCLUDED` | na lista de exclusão (F1A) | nada enviado; no local, recusa 403 antes de consumir a aprovação |
| `REMOTE_VSI_NOT_CONFIRMED` | VSI remota ambígua/divergente | só PE local |

Princípios mantidos: **não inventa PE remoto**; **VSI UP não vira "serviço funcional"** (teste: VSI local UP sem remoto confirmado nunca resulta em OK nem em "não indicaram falha"); as evidências do PE local são sempre preservadas; o resumo diz explicitamente que a conclusão ficou limitada ao PE local.

## 5. Componentes reaproveitados

`vsi-diagnostic-parser`, `vsi-diagnostic-observation`, `vsi-diagnostic-reciprocal`, `vsi-diagnostic-inventory` (precheck, só no caminho indexado), `vsi-probe-correlation`, `vsi-probe-observation`, `vsi-diagnostic-policy` (comandos), `collectFresh` (agora aceita VSI não inventariada no remoto), `InventoryVsiDiagnosticRunner`, `RunningStepper`/`VsiDiagnosticResultView`, `vsiMcpDeniedHosts` (exclusão). Nenhum segundo motor foi criado. O diagnóstico humano **não chama o MCP** (executor direto), portanto independe da disponibilidade do MCP.

Mudanças em código compartilhado: tipo `VsiDiagnosticDiscovery` (campo opcional `discovery` em `VsiDiagnosticResult`, `packages/shared`) — aditivo, não altera o contrato do MCP.

## 6. Segurança e autorizações

- Somente comandos de leitura (`screen-length`, `display …`, `ping`); teste prova que o conjunto de comandos do caminho descoberto é **idêntico** ao do caminho indexado.
- Nenhum comando de configuração; nada de BGP ou mitigação; AUTO e mitigações intocados.
- Aprovação one-shot (ADMIN) por execução preservada; **exclusão consultada antes de consumir a aprovação** (`start` → 403).
- **Sem fallback que contorne autorização:** remoto sem perfil recebe `REMOTE_NOT_AUTHORIZED` e nada é enviado; `ssh.validate` do remoto roda antes de qualquer comando.
- **F1A preservada:** a lista `VSI_MCP_DENIED_HOST_IDS` agora também vale para o motor humano (PE local e PE remoto descoberto). Sem ampliação automática de cobertura.
- Credenciais nunca na Web (inalterado); auditoria de comandos (`auditCommand`) e `executionContext` por PE inalterados.
- Concorrência (1 execução + fila de 5), timeout global de 90 s e **cancelamento** preservados; teste prova que cancelar durante a descoberta nunca inicia SSH ao remoto.
- Área do MCP: só ADMIN, só consulta depois de aberta.

## 7. Testes

- **API** — `vsi-diagnostic.test.ts`: 62 testes (50 anteriores + 12 novos de descoberta progressiva; 2 antigos ajustados ao novo regime porque agora o PE local é lido antes de recusar um remoto conflitante). Cobrem: S6750 sem PW indexado (remoto descoberto e correlacionado, OK + underlay alcançável), conjunto de comandos idêntico, N PWs, nenhum peer, dois peers, peer fora do inventário, remoto sem autorização, remoto excluído (descoberto e indexado), local excluído (403 sem consumir aprovação), VSI UP sem remoto não é "funcional", cancelamento durante a descoberta. Os fixtures reais (BHE-VTA S6730/S6750 de 22/10) são reutilizados; transporte 100 % offline.
- Suíte completa da API: **4401 passaram, 76 ignorados, 0 falhas.**
- **Web:** 8 arquivos de diagnóstico, 142 testes verdes (workspace humano sem abas/ferramentas MCP; independência do MCP — falha do MCP não afeta o humano; área admin só ADMIN, fechada e sem consulta até abrir; 8 ferramentas preservadas; `HOST_DENIED`/sem perfil sem requisição de execução; seção "Descoberta do PE remoto" com e sem o campo).
- Suíte completa da Web: 1530 passaram, 1 falha **pré-existente e independente**: `snapshot-view.test.tsx › usa a MESMA serie do dashboard` (fixtures datadas de 08/10/2026 caem fora da janela relativa à data atual; arquivo não tocado).
- `tsc --noEmit` limpo (API e Web). Nenhum arquivo `vsi-mcp/` alterado.

## 8. Plano de implantação e rollback (NÃO executado)

Pré-requisitos: autorização específica do usuário para deploy; esta branch ainda não foi publicada.

1. Build reproduzível a partir do commit desta branch (API + Web); sem migration (nenhuma mudança de schema).
2. API: atualização incremental pelo `81-api-update.sh` (fluxo já homologado: instalação inativa → P2 ativação, ~8,5 s de indisponibilidade). **O MCP dedicado não é reiniciado nem reconfigurado.**
3. Web: build da branch; troca atômica do release.
4. Gates pós-ativação: `/health` 200, Web `/login` 200, MCP 3343 `/health` 200 com o mesmo bundle, hash AUTO `94eaf56c19f3f3c9`, 11/39 perfis, 48 migrations, F1A bloqueada.
5. Antes de usar o fluxo para equipamentos reais, confirmar o **perfil de diagnóstico legado** (`VSI_DIAGNOSTIC_ACCESS_FILE`) de cada PE envolvido — *não verificado nesta entrega*. Sem perfil do S6750, o diagnóstico termina em `REMOTE_NOT_AUTHORIZED` (parcial, só PE local) — comportamento seguro, mas não conclusivo.
6. **A primeira coleta SSH real continua dependendo de autorização específica** (inclui o H2 P4/P5 `display vsi`; política H2 válida até 2026-12-01T14:02:42Z).

**Rollback:** API → `81-api-update.sh rollback --execute` (release ee9471b anterior); Web → release anterior (91ebdf8). Sem migration, nada a reverter no banco. O MCP não muda, portanto não há rollback de MCP.

---

### Limitações conhecidas / próximos passos sugeridos

- Com mais de um peer ao vivo o NetVision não escolhe automaticamente (decisão conservadora); uma evolução possível é consultar cada peer autorizado em sequência, limitado por `limits.remotes`.
- A VSI remota não inventariada é validada apenas pela reciprocidade de peer e labels da coleta real (aviso `REMOTE_VSI_NOT_INVENTORIED`).
- Cache de resultado do legado continua em memória (retenção de 100 execuções), como antes.
