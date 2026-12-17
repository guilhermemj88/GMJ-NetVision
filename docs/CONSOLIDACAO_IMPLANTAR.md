# Consolidação no repositório oficial — status em 2026-12-17

## Escopo e estado

- Base publicada na IMPLANTAR: API `b84e58bc` e Web `4cc0de90`.
- Branch de integração preparada: `consolidation/graficos-implantar-20261217`, commit de merge `5cc3e6e5`.
  - primeiro pai: `e34a0103` (`feat/uplinks-bgp-api`, que contém `b84e58bc` + validador `1f5e334c` + ifIndex BIGINT `e34a0103`);
  - segundo pai: `4cc0de90` (`feat/uplinks-bgp-web`).
- Resolução da integração: `apps/api` e `packages/shared` permanecem da linhagem da API publicada; `apps/web` vem integralmente da linhagem Web publicada; `package-lock.json` incorpora `uplot` exigido pelo Web. A árvore combinada compila e testa os dois workspaces.
- **Nada desta rodada foi publicado na IMPLANTAR e nenhuma migration foi aplicada.** O commit `1f5e334c` (validador) e o commit `e34a0103` (ifIndex BIGINT) estão na branch de integração aguardando aprovação; produção continua `b84e58bc`/`4cc0de90`.
- O repositório oficial `C:\projetos\GMJ-NetVision` foi preservado; a branch de trabalho pré-existente (`feature/physical-ne40e-m2k-b` com alterações locais) não foi tocada.

## Validação executada na árvore consolidada

| Verificação                           | Resultado                                                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm install` na árvore combinada     | concluído; `uplot` presente e lock estável                                                                            |
| Testes API (`npm test -w @gmj/api`)   | 141/144 arquivos, **1937 passaram**, 9 falhas preexistentes em 3 arquivos                                             |
| Testes Web (`npm test -w @gmj/web`)   | **162/162 arquivos, 1923/1923 passaram**                                                                              |
| Build completo (`npm run build`)      | API, shared e Web concluídos sem erro                                                                                 |
| Bundle API `apps/api/dist/server.cjs` | 3.574.218 bytes, SHA-256 `21ccb530b840234327f39e42ded6c4a7076e711bee57ce74096a20f4bf4644f5`                           |
| Migration ifIndex em PostgreSQL       | aplicada/rollback testados em transações e scratch schema, com guarda de rollback validada; nenhum resíduo persistido |

As 9 falhas da suíte API são preexistentes e não foram introduzidas por GRÁFICOS/ifIndex (não corrigidas nesta rodada para não alterar AION/HERMES sem necessidade):

1. `hermes-endpoint-g04b.cross.test.ts` (7): o provider `DEFAULT_TTL_MS` passou de 120 s para 310 s no G07-C2, mas o worker HERMES de laboratório rejeita TTL > 300 s (`expired_or_invalid_ttl`); o digest do contrato confere (`sha256:123df5c1...`), logo é divergência real preexistente de contrato provider × worker.
2. `lab-per-interface.test.ts` (1, “respeita teto 64 painéis”): o teste de laboratório de 64 painéis estima 1760 tokens de saída no primeiro lote de 20 operações, acima do limite por chamada `maxOutputTokensPerCall=1500` adicionado no G07-C; falha preexistente de limite do provedor simulado.
3. `bgp-routes.test.ts` (1): o fixture de peers omite `localAs`, mas a rota chama `peer.localAs.toString()` para `localAs` não nulo; falha preexistente de fixture/rota.

## Instalação e atualização reproduzíveis

O monorepo consolidado usa `deploy/install.sh` e `deploy/update.sh` (ver `README.md` para pré-requisitos de sistema). Em resumo:

```bash
# instalação nova em /opt/GMJ-NetVision (Ubuntu/Linux, Node >= 20, npm >= 10, PostgreSQL, nginx, systemd)
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision
sudo install -m 600 .env.example .env
sudoedit .env
sudo bash deploy/install.sh

# atualização fast-forward no servidor já instalado
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

Sequência equivalente para validação manual:

```bash
npm ci
npm run db:generate
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npm run build
bash deploy/package-standalone.sh
```

- `update.sh` exige árvore Git limpa, usa apenas `git pull --ff-only`, não altera `.env`, não executa `git reset --hard`, aplica migrations existentes, recompila e só então para o Web, reinicia a API e valida `/health` antes de reiniciar o Web.
- A IMPLANTAR publica atualmente por releases versionadas (`/opt/netvision-auto-activate/releases/<release>` para API e `/opt/GMJ-NetVision-web-responsive/releases/<commit>` para Web) com drop-ins systemd; esse layout continua preservado. O rollback de uma publicação consiste em restaurar a release/drop-in anterior, sem remover dados V2.
- Não há dependência de laboratórios, staging ou caminhos locais de desenvolvimento no código consolidado; os scripts de laboratório existentes não são invocados em runtime.
- Compatibilidade multioperadora: as mudanças de GRÁFICOS e ifIndex são aditivas e genéricas; isolamento por operadora permanece em repositórios, consultas e RBAC. Não foram alteradas outras operadoras nem feitas mudanças em equipamentos.

## Procedimento de rollback consolidado

1. **Aplicação API**: restaurar o drop-in/release anterior (atualmente `virtual-interfaces-b84e58bc`; rollback imediato disponível em `/opt/netvision-auto-activate/releases/virtual-interfaces-a89003ee`), `systemctl daemon-reload && systemctl restart netvision-api`, validar `/health` e rotas.
2. **Aplicação Web**: restaurar a release anterior (`4cc0de90` é a atual; rollback disponível em `/opt/GMJ-NetVision-web-responsive/releases/33d2499a195bf62ecb194803e626f8e30737d21f`), reiniciar `netvision-web` e validar HTTP/estáticos.
3. **Schema V2/GRÁFICOS**: rollback de aplicação não remove `ChartDashboard`/`ChartDashboardSection`/`VirtualInterface*`; não executar `DROP`/down destrutivo sem backup e autorização específica.
4. **ifIndex BIGINT**: usar `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` somente com backup e após confirmar que nenhum valor excede INT4; o script recusa o rollback se houver ifIndex alto.
5. **Backup**: preservar `/var/backups/netvision` (dumps completos e direcionados, incluindo o backup pré-migration de dashboards) e os tarballs de drop-ins gerados nas publicações.

## Limpeza segura de disco já executada na IMPLANTAR

- Diagnóstico inicial: 94% usados, ~4,5 GB livres. PostgreSQL `netvision` ~15 GB; `MitigationTrafficObservation` 3.466 MB; `InterfaceOpticalSample` 2.924 MB; `InterfaceMetricHourly` 2.192 MB; partições de `InterfaceMetricSample` ~5,2 GB; `/var/backups/netvision` 6,7 GB.
- Recuperado com segurança: journal vacuum para 200 MB (603,8 MB), `apt-get clean` (~134 MB), remoção de 37 releases API antigas não referenciadas (~12 GB) e 16 releases Web antigas (~1 GB), preservando releases ativas e de rollback. Estado final: ~17 GB livres (~78% usados).
- Não foram removidos backups, histórico, releases ativas ou mecanismos de rollback; não foi executado `VACUUM FULL`.
- Candidatos de recuperação adicional (necessitam aprovação, não removidos): dumps completos antigos em `/var/backups/netvision` (~6,7 GB), `/opt/GMJ-NetVision-backups` (407 MB), `/opt/backups` (40 MB), diretórios de preview inativos sob `/opt` (~5,8 GB), cópias `/root/netvision-g07b` e `/root/netvision-g07c2` (1,5 GB cada), `/home/guilherme` (~4,5 GB, inclui `.npm` 200 MB), `/root/.cache` (101 MB), bancos QA inativos (~143 MB).

## Ambientes temporários e pendências de aprovação

- Staging (`C:\projetos\_f3c`, `C:\projetos\_virtual-publish`, `/root/netvision-virtual-interfaces`, `/tmp/r4-*`) **permanece até a aprovação definitiva**; antes de remover, transferir os mecanismos de rollback e backups para a estrutura definitiva.
- Aguardando decisão: publicação da correção ifIndex BIGINT (migration + release), publicação do validador corrigido, revalidação/conversão dos candidatos virtuais aprovados, decisão sobre a exceção COMPUTIZE e sobre os 9 painéis UNKNOWN; estudo de cadência 180 s sem implementação.
