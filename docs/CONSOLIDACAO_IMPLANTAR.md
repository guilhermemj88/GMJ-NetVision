# Consolidação no repositório oficial — status em 2026-12-17

## Escopo e estado

- Produção IMPLANTAR (2026-12-17 19:55 UTC): Web `4cc0de90`; API **`virtual-ifindex-bigint-r2-178bc5f2`** (schema BIGINT aplicado + validador `1f5e334c` + hotfix Counter64 `178bc5f2`). 31 interfaces virtuais ativas; CLIENTES v30, UPLINKS BGP v4; OLT X15 com 76 interfaces (64 GPON).
- Branch oficial `consolidation/graficos-implantar-20261217`: histórico `1f5e334c` (validador), `e34a0103` (ifIndex BIGINT), merge `5cc3e6e5`, consolidação Web/MCP `e0539bc1`, docs `0e92fa7b`, hotfix `178bc5f2` (Counter64 sentinela), implementação definitiva do coletor paralelo + migration aditiva `SnmpHostLease` + fixtures Hermes compatíveis (commits finais publicados no repositório oficial).
- Resolução da integração: `apps/api` e `packages/shared` preservam a linhagem da API; `apps/web` vem da linhagem Web publicada (`4cc0de90`), com arquivos exclusivos Web/MCP adicionados sem remover funcionalidades; `tools/mcp-netvision` é workspace com `zod ^4.1.5`.
- **Migration ifIndex BIGINT APLICADA** na IMPLANTAR (54 migrations; 3 colunas `bigint`); rollback app-only exercitado em produção mantendo BIGINT; down SQL guardado e nunca executado.
- **Coletor SNMP paralelo**: implementação definitiva preparada em `ParallelSnmpPoller` + `SnmpService.pollAuxiliaryTask` + `SnmpHostLease`, atrás de `SNMP_POLL_PARALLEL_ENABLED=false`; **não ativado em produção**; migration `20261217193000_snmp_host_lease` preparada e validada em scratch schema (não aplicada). Piloto documentado em `docs/SNMP_POLLING_CADENCE_STUDY.md`.
- O repositório oficial `C:\projetos\GMJ-NetVision` foi preservado; a branch de trabalho pré-existente (`feature/physical-ne40e-m2k-b` com 115 alterações locais) não foi tocada.

## Validação executada na árvore consolidada

| Verificação                                   | Resultado                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript API (`npm run typecheck -w @gmj/api`) | **0 erros** (após correções de tipos em repositórios, DDoS, AION/LAB e MCP VSI)                                                                  |
| Testes API (`npm test -w @gmj/api -- --run`) | **344 arquivos passaram, 5.331 testes passaram**; 0 falhas; 21 arquivos/132 testes skipped (PostgreSQL/labs sem `DATABASE_URL` no host local); os 7 testes Hermes foram corrigidos com fixtures compatíveis (11/11) |
| Testes Web (`npm test -w @gmj/web`)           | **162/162 arquivos, 1923/1923 passaram** |
| Build completo (`npm run build`)              | API, shared, snapshot-renderer, Web e `tools/mcp-netvision` concluídos sem erro (MCP com `zod ^4.1.5`) |
| Testes MCP (`tools/mcp-netvision`)            | **63/63 passaram** (server, VSI dedicado, listen/socket e ferramentas VSI); `*.service`/`*.socket` normalizados para LF em `.gitattributes` |
| Bundle API BIGINT (`e34a0103`)                | 3.574.234 bytes, SHA-256 `1d464f6717d0d6a62de0f0b2747204f2e70bf6c9acf57528b94c55da3c5929c9`; sourcemap `594240f4c38e2a68fd28afa66f0db398428b91781a8a96459540de8729553e31` |
| Bundle API BIGINT r2 (`178bc5f2`, em produção) | 3.588.619 bytes, SHA-256 `4b32b14dffecf6a154ad6cc7e0f7ad5643fe30621b91ead8c2d95706f4dfa3b8`; sourcemap `41f63ca5def93b3da0469adf819c2152ceeb3cce339bfe90455d723cd38ffee6` |
| Migration ifIndex em PostgreSQL               | **aplicada na IMPLANTAR em 2026-12-17 19:37:42 UTC** (2 min); rollback app-only real em produção; down SQL guardado; sem resíduo de scratch |
| Migration SNMP lease em PostgreSQL            | SQL validado em scratch schema (`r6_lease_test`, update condicional/expiração/release/duplicidade) sem aplicar em produção; aguarda piloto |
| Testes SNMP paralelo                           | `snmp-parallel-poller.test.ts` 9/9, `snmp-poller.test.ts` 8/8, `snmp-service.test.ts` 56/56 (inclui aux separadas e Counter64 fora de int8) |
| Testes Hermes G04-B                            | **11/11 passaram** com fixtures atualizadas para o contrato atual: TTL do worker de laboratório 330 s (provider 310 s) e schema de dashboard aceitando V2; contratos operacionais AION/HERMES inalterados |
| Instalação reproduzível                       | `npm ci` + `npm run db:generate` + `npm run build` em árvore limpa validados; inclui `tools/mcp-netvision` e migration de lease |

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

1. **Aplicação API (BIGINT + hotfix atuais)**: o rollback padrão é **somente de aplicação**, mantendo o schema BIGINT: `bash /opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/patch-api.sh rollback` (remove o drop-in BIGINT, `daemon-reload`, restart da API para `virtual-interfaces-1f5e334c` e reinicia FAST/MCPs). Funciona mesmo após ifIndex > INT4 (validado com cliente Prisma antigo e exercitado em produção durante o incidente do primeiro publish). Para voltar antes do validador: remover `/etc/systemd/system/netvision-api.service.d/…-virtual-validator-api.conf` e usar a base `virtual-interfaces-b84e58bc` (backups `/var/backups/netvision/20261217T184839Z-validator-api-*.{tar.gz,cjs}`).
2. **Aplicação Web**: `4cc0de90` é a atual; rollback disponível em `/opt/GMJ-NetVision-web-responsive/releases/33d2499a195bf62ecb194803e626f8e30737d21f`, reiniciar `netvision-web` e validar HTTP/estáticos.
3. **Schema V2/GRÁFICOS**: rollback de aplicação não remove `ChartDashboard`/`ChartDashboardSection`/`VirtualInterface*`; não executar `DROP`/down destrutivo sem backup e autorização específica. Conversões ELETRONET/IX-SP-V4: backup pré-conversão `/var/backups/netvision/20261217T184937Z-virtual-pre-conversion-dashboards.dump`; restaurar dashboards e arquivar as virtuais criadas se necessário.
4. **ifIndex BIGINT**: **aplicado** (54 migrations; 3 colunas BIGINT). O down SQL guardado em `apps/api/prisma/rollback/20261217180000_ifindex_bigint.down.sql` (e em `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/migration.down.sql`) recusa converter se houver ifIndex fora de INT4 e **nunca deve ser executado após a entrada de valores > INT4**; restauração de schema somente a partir do dump `20261217T192945Z-pre-ifindex-bigint.dump` com backup/autorização. Rollback de aplicação (item 1) é o caminho seguro.
5. **Backup**: preservar `/var/backups/netvision` (dumps completos, `20261217T192945Z-pre-ifindex-bigint.*`, backups de dashboards, evidência de limpeza `20261217T194021Z-cleanup-evidence.tar.gz` e tarballs de drop-ins).

## Limpeza segura de disco já executada na IMPLANTAR

- Diagnóstico inicial (antes da primeira limpeza): 94% usados, ~4,5 GB livres. PostgreSQL `netvision` ~15 GB; `MitigationTrafficObservation` 3.466 MB; `InterfaceOpticalSample` 2.924 MB; `InterfaceMetricHourly` 2.192 MB; partições de `InterfaceMetricSample` ~5,2 GB; `/var/backups/netvision` 6,7 GB.
- Primeira limpeza segura: journal vacuum para 200 MB (603,8 MB), `apt-get clean` (~134 MB), remoção de 37 releases API antigas não referenciadas (~12 GB) e 16 releases Web antigas (~1 GB), preservando releases ativas e de rollback; ~17 GB livres.
- Limpeza definitiva autorizada (2026-12-17 19:40 UTC): removidos `/root/netvision-g07b`, `/root/netvision-g07c2`, builds/staging antigos em `/root` (incluindo `netvision-g07c`, `graficos-*`, `g05b`, `f3c`, `uplinks`, `dashboards-v2`, `clientes`, `nv-p03`, `nv-rc7-src`, `rc5-tools`, `migration`, `virtual-interfaces-r2/r3`, staging `/root/netvision-virtual-interfaces`), `/root/.cache` e `/opt/GMJ-NetVision-vsi-rc-minimal`: **4.001.248.131 bytes (~3,8 GiB)** recuperados; disco final **19,19 GB livres (18 GiB; 76% usados)**. Evidências em `/var/backups/netvision/20261217T194021Z-cleanup-evidence.tar.gz` e `.tsv`.
- Não removidos: backups, releases ativas/rollback, bancos de produção/QA (os 4 QA inativos aguardam backup verificado + aprovação específica), `/home/guilherme`, histórico e configurações definitivas; não foi executado `VACUUM FULL`.
- Preservados por dependência ativa: `/opt/netvision-snapshot/browsers` (681 MB), `/opt/netvision-alarm-preview/preview.env`, `/opt/netvision-web-previas` (318 MB), `/opt/netvision-vsi-results` (env da API), releases API/Web ativas e de rollback.

## Ambientes temporários e pendências

- Staging local (`C:\projetos\_f3c`, `C:\projetos\_virtual-publish`) permanece para esta rodada; staging remoto `/root/netvision-virtual-interfaces` foi removido após transferência do rollback para `/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/`. Remover temporários locais somente após consolidação final.
- Pendências: (a) autorização do piloto SNMP paralelo e aplicação da migration aditiva `SnmpHostLease`; (b) decisão sobre os 4 bancos QA inativos (backup + aprovação); (c) revisão/limpeza da cadeia de drop-ins antigos se desejado; (d) 9 painéis UNKNOWN seguem conforme revisão anterior. Exceção COMPUTIZE aceita; ELETRONET/IX-SP-V4 convertidas; BIGINT publicado e OLT validada.
- **SNMP paralelo definitivo**: código e testes prontos atrás de `SNMP_POLL_PARALLEL_ENABLED=false`; inclui pool, agendamento por host/tarefa, lease PostgreSQL (`SnmpHostLease`), proteção contra sobreposição, timeout/backoff/jitter, priorização, allowlist de piloto com fallback legado para os demais hosts, separação de descoberta e auxiliares (óptica/MPLS/PPP/BGP), Counter64 sentinela, persistência em lote existente e monitoramento por tarefa; alarmes permanecem após persistência/na tarefa óptica por dependerem das amostras. Não ativado em produção.
