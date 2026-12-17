# Consolidação no repositório oficial — status em 2026-12-17

## Escopo e estado

- Produção IMPLANTAR: Web `4cc0de90`; API **`virtual-interfaces-1f5e334c`** (validador `1f5e334c` publicado em 2026-12-17 18:48 UTC sobre a base `b84e58bc`, separado da migration BIGINT). Conversões ELETRONET-TOTAL e IX-SP-V4-TOTAL aplicadas em produção (31 interfaces virtuais ativas; CLIENTES v30, UPLINKS BGP v4).
- Branch de integração: `consolidation/graficos-implantar-20261217`, a partir do merge `5cc3e6e5` e dos commits `1f5e334c` (validador) e `e34a0103` (ifIndex BIGINT), agora acrescida das adições exclusivas da linhagem Web, do workspace `tools/mcp-netvision`, configurações de deploy e das correções/classificações de testes e TypeScript; commit consolidado **`e0539bc1`** publicado no repositório oficial `guilhermemj88/GMJ-NetVision`.
- Resolução da integração: `apps/api` e `packages/shared` preservam a linhagem da API (`1f5e334c`/`e34a0103`); `apps/web` vem integralmente da linhagem Web publicada (`4cc0de90`); arquivos exclusivos da Web (scripts, testes, fixtures, docs, ferramentas MCP) foram adicionados sem remover funcionalidades anteriores. `tools/mcp-netvision` virou workspace e o lock root foi atualizado.
- **A migration ifIndex BIGINT continua NÃO aplicada em produção** e aguarda autorização específica; a release `virtual-ifindex-bigint-e34a0103` e o pacote local `api-patch-r6-bigint` estão preparados, não publicados.
- O repositório oficial `C:\projetos\GMJ-NetVision` foi preservado; a branch de trabalho pré-existente (`feature/physical-ne40e-m2k-b` com 115 alterações locais) não foi tocada.
- A funcionalidade de coleta SNMP paralela foi implementada atrás de `SNMP_POLL_PARALLEL_ENABLED=false` (default desligado; comportamento de produção inalterado).

## Validação executada na árvore consolidada

| Verificação                                   | Resultado                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript API (`npm run typecheck -w @gmj/api`) | **0 erros** (após correções de tipos em repositórios, DDoS, AION/LAB e MCP VSI)                                                                  |
| Testes API (`npm test -w @gmj/api`)           | 342 arquivos passaram + 1 com falha de ambiente (Hermes): **5311 passaram**, 7 falhas de laboratório Hermes, 132 skipped em 21 arquivos (364 arquivos) |
| Testes Web (`npm test -w @gmj/web`)           | **162/162 arquivos, 1923/1923 passaram** (uma execução concorrente com a suíte API teve timeout de 5 s no teste de UPLINKS; reexecutado isoladamente: 6/6 passou; suíte Web reexecutada com CPU livre) |
| Build completo (`npm run build`)              | API, shared, snapshot-renderer, Web e `tools/mcp-netvision` concluídos sem erro (MCP com `zod ^4.1.5`, alinhado ao workspace/raiz; a duplicidade zod 3 local × zod 4 hoisted estourava o heap do `tsc`) |
| Testes MCP (`tools/mcp-netvision`)            | **63/63 passaram** (server, VSI dedicado, listen/socket e ferramentas VSI); `*.service`/`*.socket` normalizados para LF em `.gitattributes` |
| Bundle API BIGINT (`e34a0103`)                | 3.574.234 bytes, SHA-256 `1d464f6717d0d6a62de0f0b2747204f2e70bf6c9acf57528b94c55da3c5929c9`; sourcemap `594240f4c38e2a68fd28afa66f0db398428b91781a8a96459540de8729553e31` |
| Bundle API validador (`1f5e334c`, em produção) | 3.571.164 bytes, SHA-256 `f8c3c5d5176ce03b778f63d3090d0268d9adf46a8d5c7b5c10effbf8535b4d33`                                                     |
| Migration ifIndex em PostgreSQL               | aplicada/rollback testados em transações e scratch schema, com guarda de rollback validada; benchmark e compatibilidade do cliente antigo testados; nenhum resíduo persistido |
| Instalação reproduzível                       | `npm ci` + `npm run db:generate` + `npm run build` em árvore limpa extraída do commit `e0539bc1` validados sem erro; `tools/mcp-netvision` incluído no workspace e com `zod ^4.1.5` |

As 7 falhas restantes da suíte API (`hermes-endpoint-g04b.cross.test.ts`) são de **ambiente/laboratório externo**, não regressões de GRÁFICOS/ifIndex e não envolvem contrato operacional AION/HERMES:
- o provider aprovado G07-C2 usa TTL de 310 s (contrato worker/broker até 330 s), mas o worker de laboratório externo `C:\projetos\_f3c\hermes-lab\endpoint.mjs` rejeita TTL > 300 s;
- o snapshot v0.1.0 do laboratório exige `draft.schemaVersion=1` enquanto o fluxo V2 envia `schemaVersion=2`.
O digest do contrato operacional confere; o AION/HERMES operacional e o laboratório externo não foram alterados. As demais falhas preexistentes foram corrigidas na consolidação (batch de 64 painéis ajustado para 14 por lote dentro dos limites homologados, fixtures/rotas BGP e expectativas DDoS alinhadas à linhagem API mais nova).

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

1. **Aplicação API (validador atual)**: remover o drop-in `/etc/systemd/system/netvision-api.service.d/…-virtual-validator-api.conf`, `systemctl daemon-reload && systemctl restart netvision-api`, validar `/health` e rotas; a API volta à base `virtual-interfaces-b84e58bc`. Backups em `/var/backups/netvision/20261217T184839Z-validator-api-dropins.tar.gz` e `20261217T184839Z-validator-api-base-server.cjs`.
2. **Aplicação Web**: `4cc0de90` é a atual; rollback disponível em `/opt/GMJ-NetVision-web-responsive/releases/33d2499a195bf62ecb194803e626f8e30737d21f`, reiniciar `netvision-web` e validar HTTP/estáticos.
3. **Schema V2/GRÁFICOS**: rollback de aplicação não remove `ChartDashboard`/`ChartDashboardSection`/`VirtualInterface*`; não executar `DROP`/down destrutivo sem backup e autorização específica. Conversões ELETRONET/IX-SP-V4: backup pré-conversão `/var/backups/netvision/20261217T184937Z-virtual-pre-conversion-dashboards.dump`; restaurar dashboards e arquivar as virtuais criadas se necessário.
4. **ifIndex BIGINT**: ainda não aplicado. Quando autorizado e publicado com `api-patch-r6-bigint`, o rollback padrão é **somente de aplicação** (`patch-api.sh rollback`: remove o drop-in novo e volta para `virtual-interfaces-1f5e334c`), mantendo schema BIGINT e funcionando mesmo após a entrada de ifIndex > INT4 (validado com o cliente Prisma antigo). O down SQL guardado em `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` recusa converter se houver ifIndex fora de INT4 e só pode ser usado com backup e autorização específica.
5. **Backup**: preservar `/var/backups/netvision` (dumps completos, backups pré-migration e de dashboards) e os tarballs de drop-ins gerados nas publicações.

## Limpeza segura de disco já executada na IMPLANTAR

- Diagnóstico inicial: 94% usados, ~4,5 GB livres. PostgreSQL `netvision` ~15 GB; `MitigationTrafficObservation` 3.466 MB; `InterfaceOpticalSample` 2.924 MB; `InterfaceMetricHourly` 2.192 MB; partições de `InterfaceMetricSample` ~5,2 GB; `/var/backups/netvision` 6,7 GB.
- Recuperado com segurança: journal vacuum para 200 MB (603,8 MB), `apt-get clean` (~134 MB), remoção de 37 releases API antigas não referenciadas (~12 GB) e 16 releases Web antigas (~1 GB), preservando releases ativas e de rollback. Estado final: ~17 GB livres (~78% usados).
- Não foram removidos backups, histórico, releases ativas ou mecanismos de rollback; não foi executado `VACUUM FULL`.
- Inventário detalhado de limpeza definitiva em `docs/LIMPEZA_DEFINITIVA.md` (2026-12-17 19:00 UTC, disco com ~16 GB livres / 79% usados): **nenhuma exclusão adicional foi feita**. Confirmações: `/opt/netvision-snapshot/browsers` (681 MB) é dependência ativa dos snapshot renderers; `/opt/netvision-alarm-preview/preview.env` é EnvironmentFile ativo; `/opt/netvision-web-previas` (318 MB) sustenta 5 previews web ativas; releases API atuais e de rollback são referenciadas por drop-ins; `netvision` 15 GB, `netvision_alarm_preview` 705 MB, `netvision_fast_observe` 436 MB e `netvision_x15_qa` 15 MB têm conexões ativas. Candidatos sem referências ativas: `/root/netvision-g07b` e `/root/netvision-g07c2` (1,5 GB cada), 4 bancos QA inativos (~143 MB), `/opt/GMJ-NetVision-vsi-rc-minimal` (83 MB) e builds antigos em `/root` (~1,4 GB no conjunto); remoção aguarda aprovação e arquivamento de evidências pequenas.

## Ambientes temporários e pendências de aprovação

- Staging (`C:\projetos\_f3c`, `C:\projetos\_virtual-publish`, `/root/netvision-virtual-interfaces`, `/tmp/r4-*`) **permanece até a aprovação definitiva**; antes de remover, transferir os mecanismos de rollback (incluindo `api-patch-r6-bigint`) e backups para a estrutura definitiva.
- Aguardando decisão: autorização específica para a migration ifIndex BIGINT (`NV_ALLOW_BIGINT_MIGRATION=YES` em `patch-api.sh publish`), aprovação da lista de limpeza definitiva, decisão sobre os 9 painéis UNKNOWN e ativação (ou não) do SNMP paralelo após piloto; exceção COMPUTIZE já aceita e documentada, e conversões ELETRONET/IX-SP-V4 já publicadas.
- Implementação SNMP paralela: atrás de feature flag `SNMP_POLL_PARALLEL_ENABLED=false`, com testes; não ativada em produção. A separação de tarefas auxiliares (óptica/MPLS/PPPoE/BGP/alarmes em jobs próprios) permanece proposta para a fase seguinte antes de ligar em produção.
