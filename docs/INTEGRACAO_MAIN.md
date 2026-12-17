# Integração à branch principal — preparação 2026-12-17

Objetivo: preparar a integração do código consolidado (`consolidation/graficos-implantar-20261217`) à `main` sem perder as funcionalidades desenvolvidas em paralelo na `feature/physical-ne40e-m2k-b`, sem merge destrutivo, sem force push e sem tocar nas alterações locais existentes no checkout oficial.

## Referências verificadas

| Ref | Commit | Observação |
| --- | --- | --- |
| `main` oficial | `d7261827` | `feat(physical): complete MA5800 module sync and slot layout` |
| `feature/physical-ne40e-m2k-b` | `04167cd4` | 7 commits à frente de `main`; inclui `d7261827`; foco MA5800/NE40E-M2K-B |
| `consolidation/graficos-implantar-20261217` | `3e8480aa` + atualizações de hashes | BIGINT/GRÁFICOS + coletor paralelo `3de56e22` + hardening `12bfc979` + descoberta `b84f98ab` + shutdown/TTL `5cae1eff` + documentação consolidada `3e8480aa`; HEAD atual: `git rev-parse consolidation/graficos-implantar-20261217` |
| Candidato de integração | `prep/integracao-main-20261217` | merge de `04167cd4` com a consolidação; conflitos resolvidos em `1764076f`; atualizado com merge limpo da consolidação (hash exato: `git rev-parse prep/integracao-main-20261217`) |

O checkout oficial `C:\projetos\GMJ-NetVision` **não foi alterado**: a branch `feature/physical-ne40e-m2k-b` mantém as 115 alterações locais. O candidato foi produzido em worktree separado a partir dos commits da branch remota; essas 115 alterações locais não estão incluídas e devem ser preservadas/commitadas pelo responsável antes de qualquer merge real na `main`.

## Conflitos e resolução

A simulação `git merge-tree` e o merge real no worktree apontaram 4 arquivos em conflito:

1. `apps/api/src/infrastructure/physical/prisma-physical-repository.ts`
   - Ambos os lados criaram `syncModuleTemplates`/`syncModuleTemplatePorts`.
   - Resolvido mantendo a versão transacional da consolidação (advisory lock, `db`, preservação `PhysicalCatalogPreserved`, conflito de nome `MODULE_NAME_CONFLICT`, layout de portas) e removendo as cópias duplicadas da feature.
   - Preservadas da feature: `export { uniqueModulePortName }`, `replaceModule`, `applyModuleChanges`, `moduleFromInventory`, `modulesFromInventory` e imports necessários.
2. `apps/api/src/infrastructure/physical/prisma-physical-repository.test.ts` (add/add)
   - União dos testes: base da consolidação (6 testes de sync/create com tx e preservação) + `uniqueModulePortName` (4 testes) + caso aditivo de slot options/módulos (1 teste) = 10 testes.
3. `apps/api/src/physical-dcim.test.ts`
   - Incorporadas as expectativas da `main`/feature para módulos MA5800 (`huawei-h903pila`, `h906cghf`, `h907cghf`, `h907mplb`) e o teste de instalação aditiva sem remover placas antigas; asserts legados preservados = 28 testes.
4. `apps/web/src/app/globals.css`
   - 5 conflitos resolvidos pelo lado da feature (que já contém a formatação da `main` e os novos estilos `physical-discovery`/ficha técnica); o restante do CSS (GRÁFICOS/Web consolidada) foi auto-mergeado sem perda.

Demais arquivos (rotas, `routes.ts`, `physical-workspace`, `api.ts`, `packages/shared`, catálogo físico, testes de UI) auto-mergearam; a validação abaixo confirma que a API, a Web e os testes de física continuam passando.

## Validação do candidato `1764076f`

Executada em worktree limpo, com instalação reproduzível:

- `npm ci` — OK
- `npm run db:generate` — OK (Prisma Client 6.19.3)
- `npm run typecheck` — OK (api, snapshot-renderer, web, shared, ui)
- `npm run build` — OK (API, Web Next.js, MCP e workspaces)
- `npm test -w @gmj/api -- --run` — **353 arquivos passaram, 5.434 testes passaram**, 22 arquivos/143 testes skipped (PostgreSQL/labs sem `DATABASE_URL` no host local), 0 falhas
- `npm test -w @gmj/web -- --run` — **167 arquivos passaram, 1.998 testes passaram**, 0 falhas
- Testes direcionados dos conflitos: `prisma-physical-repository.test.ts` 10/10 e `physical-dcim.test.ts` 28/28

Evidências locais: `C:\projetos\_virtual-publish\integration-{npm-ci,typecheck,build,test-api-afterbuild,test-web}.log`.

## Procedimento de integração definitiva (aguardando aprovação)

1. Responsável pela `feature/physical-ne40e-m2k-b` preserva as 115 alterações locais (commit ou stash identificado) no checkout oficial; nada foi ou será descartado.
2. Em worktree/clone limpo, criar branch a partir de `prep/integracao-main-20261217` (ou repetir o merge usando este documento).
3. Se houver commits novos das 115 alterações locais, mesclá-los nessa branch de integração e reexecutar a validação (typecheck, build, testes API/Web).
4. Abrir PR para `main`; após revisão e aprovação, merge commit normal (nunca force push). A `main` oficial local está em `d7261827` e o remoto em `79d6ec16`; alinhar antes com `git fetch`.
5. Publicação em produção continua independente e exige aprovação específica; nada deste procedimento foi publicado em produção.

## Proteção das alterações locais (2026-12-17)

Antes de qualquer preparação de merge, as 115 entradas locais (37 arquivos rastreados modificados + 78 caminhos não rastreados) da branch `feature/physical-ne40e-m2k-b` no checkout oficial foram inventariadas e protegidas fora do repositório, sem commit, descarte ou alteração:

- diretório de proteção: `C:\Users\g_men\.copilot\session-state\6fa58105-098f-4fc5-99de-750cfb0e847a\files\feature-physical-protection-20261217\`;
- `tracked-changes.patch` (37 arquivos modificados; SHA-256 `7ec0d8fe3a52b96af099eaaf4300e5f97d645f50cf1a45224b790294faa27610`);
- `manifest.tsv` com 788 arquivos não rastreados (260 copiados para `files/`; 528 de `.audit/` mantidos in-place, não copiados; SHA-256 `97ba3539a7a29d18ed2fe7486206452de6cc7dee2a284bafcc06a572d1ce95fe`);
- `status-porcelain.txt` e `PROTECTION.txt` com contagens e hashes.

Nenhum arquivo pessoal, segredo ou artefato temporário foi commitado; a árvore oficial permanece intocada.

## Estado atual

- `consolidation/graficos-implantar-20261217`: branch publicada no repositório oficial; último commit de código `5cae1eff`, documentação consolidada `3e8480aa` e commits posteriores apenas atualizam hashes/estado deste documento (HEAD atual: `git rev-parse consolidation/graficos-implantar-20261217`). Inclui BIGINT, GRÁFICOS, coletor paralelo, hardening de lease, correção de descoberta e release graciosa de leases; ver `docs/CONSOLIDACAO_IMPLANTAR.md`.
- `prep/integracao-main-20261217`: candidato atualizado com merge limpo da consolidação, sem merge na `main` e sem alteração do checkout oficial. O hash exato do commit de merge deve ser confirmado em `git rev-parse prep/integracao-main-20261217` antes de qualquer integração definitiva.
- Branch `feature/physical-ne40e-m2k-b`: intacta, com suas 115 alterações locais preservadas no checkout oficial e protegidas no diretório acima.
- Validação anterior do candidato (antes dos últimos commits SNMP/docs): API 353 arquivos / 5.434 testes, Web 167 arquivos / 1.998 testes, typecheck e build OK; **revalidar o candidato atual antes do merge definitivo** (typecheck, build, API/Web), pois os últimos commits incluíram coletor SNMP e documentação.
