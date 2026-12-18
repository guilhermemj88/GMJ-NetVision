# GMJ NetVision

Plataforma ISP map-first para inventário, descoberta de topologia, coleta SNMP/SSH, séries históricas, alarmes, mitigação DDoS, dashboards editáveis (**GRÁFICOS**), interfaces virtuais e edição assistida por IA (**AION/HERMES**).

- **Estado atual, versões publicadas e pendências:** [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md).
- **Regras obrigatórias para agentes:** [`AGENTS.md`](./AGENTS.md).
- **Cronologia e decisões:** [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md).
- **Próximos passos e critérios de aprovação:** [`ROADMAP.md`](./ROADMAP.md).

> **Aviso operacional (IMPLANTAR):** o coletor SNMP paralelo está ativo com **8 equipamentos em allowlist** (4 do piloto + 4 do Lote 1), concorrência 4 e tráfego a cada 180 s. O **Lote 1 foi aplicado e homologado em 2026-12-18** (439/439 tarefas OK; ressalva de cadência da OLT em 200,9 s médios). O **Lote 2 foi aplicado e revertido no mesmo dia** após degradação de conectividade SNMP/rede a partir de ~14:39 UTC (28 erros, 7 timeouts); a conectividade normalizou-se às ~15:47 UTC e o estado em 16:31 UTC é 18 hosts SNMP `CONNECTED`/1 `FAILED` preexistente, 31 virtuais `READY`, Fast Observer saudável e 294/294 tarefas OK desde 15:50. O **diagnóstico somente leitura (16:31 UTC)** confirmou causas de código (fallback 32 bits, startup da API dependente de SSH em `onReady`, aceleração do coletor sequencial, Fast pollers duplicados, `AUTO` de virtuais sem recálculo) e manteve **não confirmada** a causa da degradação de rede além do gateway. As **correções P0/P1 aprovadas para desenvolvimento foram implementadas em código/testes locais** (commits `b15b7701`, `507fb518`, `bccf0539`, `49d128b3`, `9125efa8` + documentação), incluindo o script de recuperação com **dry-run read-only**; **publicação, migration, `--apply` da recuperação, ampliação da allowlist e coleta de 60 s continuam aguardando aprovação explícita**. **Lotes 3–4 não foram aplicados** e a expansão está **pausada**. Detalhes em [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) e [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md). Nada neste repositório autoriza deploy, migration, restart, alteração de equipamento, desconexão PPPoE ou alteração de outras operadoras. O worker/gate AION/HERMES permanece **pausado**.

## 1. Estado resumido (consolidado em 2026-12-18)

- **IMPLANTAR**: API `snmp-parallel-pilot-5cae1eff` (piloto SNMP paralelo), Web `4cc0de90`, PostgreSQL com **55 migrations**, `ifIndex` BIGINT preservado, 31 interfaces virtuais ativas, `CLIENTES` v30/115 painéis, `UPLINKS BGP` v4/372 painéis, OLT Huawei MA5800-X15 com 76 interfaces/64 GPON.
- **Coletor SNMP paralelo**: **8 hosts em allowlist** (4 do piloto + 4 do Lote 1), lease PostgreSQL (`SnmpHostLease`, TTL 60 s/heartbeat 20 s/fencing), descoberta e tarefas auxiliares separadas; demais hosts ativos no coletor sequencial (`BHE-VTA-6730-MPLS-02` segue `FAILED`, preexistente). Piloto (13 h 58 min até `2026-12-18 12:27 UTC`): 3.085/3.086 tarefas OK, cadência 183–187 s, 31 virtuais ativas, 0 alarmes novos. **Lote 1 (60 min): 439/439 tarefas OK, cadência 185,0–200,9 s, 0 sobreposição/skips, RSS p95 1.042 MB, load1 máx. 1,57, banco +22,6 MB/h, 31 virtuais validadas (262/262) — PASS com ressalva da OLT (200,9 s). Lote 2: 526 OK/28 erros/7 timeouts, incidente de conectividade SNMP/rede, revertido para o Lote 1; Lotes 3–4 não aplicados.** Recuperação plena às ~15:47 UTC; estado 16:31: 18 hosts `CONNECTED`/1 `FAILED` preexistente, 31 virtuais `READY`, Fast Observer 200/`healthy=true`, API estável (`NRestarts=8`), 294/294 tarefas OK desde 15:50. Diagnóstico concluído em [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) (somente leitura; correções P0/P1 implementadas em código/testes locais, **não publicadas**, em [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md)). Proposta de coleta seletiva de 60 s preparada e **não implementada** em [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md).
- **AION/HERMES**: contrato 0.2.0, provider `gmj-aion`, UI “Criar com AION” (ADMIN/flag de build), G07-C2 (900 s/300 s, 64 ferramentas/mensagem, 12/rodada); código publicado no consolidado; worker/gate HERMES pausado. G08-A (resolvedor de contexto) apenas preparado em laboratório.
- **MCP/PPPoE**: `get_pppoe_summary` disponível somente leitura (contagem já coletada por SNMP); `search_pppoe_sessions` e histórico **indisponíveis por decisão** até existir coleta real comprovada.
- **Repositório**: branch oficial de consolidação `consolidation/graficos-implantar-20261217`; candidato de integração `prep/integracao-main-20261217` (sem merge na `main`); checkout oficial `C:\projetos\GMJ-NetVision` preservado com as 115 alterações locais de `feature/physical-ne40e-m2k-b`.

## 2. Documentação — índice central

### 2.1 Governança, estado e histórico

| Documento | Conteúdo |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | regras para agentes, restrições de segurança, estrutura, testes, publicação e obrigação de documentar |
| [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) | estado real, versões publicadas, homologações em andamento, pendências e feature flags |
| [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) | evolução cronológica, decisões técnicas, commits, problemas, correções e evidências |
| [`ROADMAP.md`](./ROADMAP.md) | concluído, em homologação, próximas melhorias, dependências e critérios de aprovação |

### 2.2 Módulos e operação

| Documento | Conteúdo |
| --- | --- |
| [`docs/GRAFICOS_MODULO.md`](./docs/GRAFICOS_MODULO.md) | arquitetura completa do módulo GRÁFICOS: dashboards, templates, editor, seções/painéis, séries, catálogo de métricas, 24 h, RBAC, limites, endpoints, instalação |
| [`docs/GRAFICOS_OPERACAO.md`](./docs/GRAFICOS_OPERACAO.md) | operação/homologação em produção: 31 virtuais, painéis convertidos, candidatos, exceções e rollback |
| [`docs/INTERFACES_VIRTUAIS.md`](./docs/INTERFACES_VIRTUAIS.md) | arquitetura de virtuais, revisões, backfill, retenção, alinhamento, equivalência 5%/12%, gestão Web, evidências |
| [`docs/UPLINKS_BGP.md`](./docs/UPLINKS_BGP.md) | dashboard UPLINKS BGP, catálogo por operadora, painéis e API somente leitura |
| [`docs/INVENTARIO_INTERFACES.md`](./docs/INVENTARIO_INTERFACES.md) | interfaces fantasmas, reconciliação completa × parcial, `UNKNOWN`, reutilização de ifIndex, `ifIndex` sintético, OLT X15/BIGINT/Counter64 |
| [`docs/HOST_INVENTORY.md`](./docs/HOST_INVENTORY.md) | modelo de hosts/fontes, importação Zabbix, descoberta incremental, busca global, limitações atuais |
| [`docs/UNKNOWN_INTERFACE_PANELS.md`](./docs/UNKNOWN_INTERFACE_PANELS.md) | revisão dos 9 painéis/8 interfaces UNKNOWN e ausência de substitutas comprovadas |
| [`docs/INVENTARIO_AC_OBSOLETOS_SNMP.md`](./docs/INVENTARIO_AC_OBSOLETOS_SNMP.md) | achado separado de ACs possivelmente obsoletos na persistência MPLS |
| [`docs/IFINDEX_BIGINT.md`](./docs/IFINDEX_BIGINT.md) | detalhe técnico da migration BIGINT, OLT X15, hotfix Counter64, publicação e rollback |

### 2.3 Coletores SNMP, retenção e banco

| Documento | Conteúdo |
| --- | --- |
| [`docs/COLETORES_SNMP.md`](./docs/COLETORES_SNMP.md) | arquitetura sequencial × paralela, lease/fencing/heartbeat, tarefas, perfis/fabricantes, flags, evolução e rollback |
| [`docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./docs/DIAGNOSTICO_INCIDENTE_SNMP_20261218.md) | **diagnóstico somente leitura do incidente do Lote 2 (16:31 UTC)**: estado atual, cronologia/rede, carga dos coletores, API/MCP-VSI/Fast, integridade do tráfego (49.152 Gbps/32 bits), cadência AUTO de virtuais, proposta de agendamento planejado, plano de correção P0/P1/P2 e evidências |
| [`docs/CORRECOES_SNMP_P0_P1_20261218.md`](./docs/CORRECOES_SNMP_P0_P1_20261218.md) | **correções P0/P1 implementadas em código/testes locais (não publicadas)**: proveniência/estrito de contadores, capacidade, startup/readiness, governador global, agendamento planejado, coletor legado, deduplicação Fast Observer, cadência AUTO, configuração, testes e rollback |
| [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md) | procedimento idempotente de quarentena/backup/reagregação e **dry-run read-only** de 2026-12-18T17:56Z; critérios, reconciliação de contagens, preservação e rollback (sem `--apply` executado) |
| [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md) | precedência `EnvironmentFile=` × `Environment=` em systemd, verificação read-only e recomendações para flags de automação |
| [`docs/HOMOLOGACAO_SNMP_PARALELO.md`](./docs/HOMOLOGACAO_SNMP_PARALELO.md) | equipamentos do piloto, limites objetivos, resultados de 60 min, achado/correção de lease, concorrência 4, `BHE-VTA-6730-MPLS-02`, monitoramento, avaliação consolidada de encerramento antecipado (2026-12-18 12:27 UTC), **execução do Lote 1 (PASS/ressalva OLT), falha do Lote 2, rollback, recuperação e incidente de conectividade SNMP/rede (Lotes 3–4 não aplicados)** |
| [`docs/PROPOSTA_COLETA_SELETIVA_60S.md`](./docs/PROPOSTA_COLETA_SELETIVA_60S.md) | **proposta não implementada** de coleta seletiva de 60 s em interfaces críticas: perfis por equipamento/interface/categoria, ownership sem duplicidade com 180 s, lease/fencing, orçamento, fases, critérios e rollback |
| [`docs/SNMP_POLLING_CADENCE_STUDY.md`](./docs/SNMP_POLLING_CADENCE_STUDY.md) | estudo técnico e implementação da cadência ~380 s → ~180 s |
| [`docs/SNMP_COUNTERS.md`](./docs/SNMP_COUNTERS.md) | regras de cálculo de taxa, reset/wrap, Counter64, zero × ausência de dados |
| [`docs/SNMP_PROFILES_AND_ENRICHMENT.md`](./docs/SNMP_PROFILES_AND_ENRICHMENT.md) | perfis por fabricante, óptica Huawei, fallback SSH, erros/descartes |
| [`docs/BANCO_DE_DADOS.md`](./docs/BANCO_DE_DADOS.md) | PostgreSQL/Prisma, 55 migrations, particionamento, índices, retenção, crescimento, backup/restore e rollback |
| [`docs/SNMP_RETENCAO_HISTORY_TRENDS.md`](./docs/SNMP_RETENCAO_HISTORY_TRENDS.md) | modelo History+Trends (bruto + agregados horários) |
| [`docs/SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md`](./docs/SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md) | runbook de implantação/rollback da retenção SNMP |
| [`docs/INVESTIGACAO-FUTURA-INTERVALO-POLLER-SNMP.md`](./docs/INVESTIGACAO-FUTURA-INTERVALO-POLLER-SNMP.md) | diagnóstico histórico de 24/11/2026 (superado pelo coletor paralelo) |

### 2.4 AION/HERMES

| Documento | Conteúdo |
| --- | --- |
| [`docs/AION_HERMES.md`](./docs/AION_HERMES.md) | etapas G00–G08, contrato GMJ-AION 0.2.0, provider NetVision, worker/broker/relay/WireGuard, OpenCode Go/DeepSeek, governador SQLite, Bearer/HMAC/rotação, allowlist/RBAC, quotas, kill switch, timeouts, tokenização, skills/contexto, `charts_*`, `draftDigest`, G08-A, canários, operação/rollback — com distinção entre publicado, homologado, preparado e pendente |

### 2.5 Instalação, portabilidade e segurança

| Documento | Conteúdo |
| --- | --- |
| [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) | instalação limpa, atualização, dependências/versões, build, PostgreSQL, coletores, AION/Hermes, systemd, nginx, flags, backup/recuperação, verificação pós-instalação e separação núcleo × operadora |
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | arquitetura geral (Map/Topology/Metric engines, identidade, persistência, credenciais) |
| [`docs/SEGURANCA.md`](./docs/SEGURANCA.md) | credenciais/criptografia, RBAC, isolamento por operadora, AION/HERMES, MCP/PPPoE, firewall/rede, banco e **checklist de segredos antes de commit** |
| [`docs/CONFIGURACAO_SYSTEMD_ENV.md`](./docs/CONFIGURACAO_SYSTEMD_ENV.md) | precedência `EnvironmentFile=` × `Environment=` no systemd, verificação read-only da configuração efetiva e recomendações para flags |
| [`deploy/security/README-SEGURANCA.md`](./deploy/security/README-SEGURANCA.md) | segurança permanente de API/firewall/TLS/n8n (documento de infraestrutura) |
| [`docs/PREVIEW_ENVIRONMENT.md`](./docs/PREVIEW_ENVIRONMENT.md) | ambiente de preview |
| [`docs/PHYSICAL_POP_RACK_IMPLEMENTATION.md`](./docs/PHYSICAL_POP_RACK_IMPLEMENTATION.md) / [`docs/PHYSICAL_INTERFACE_NAMING.md`](./docs/PHYSICAL_INTERFACE_NAMING.md) | módulo físico (POP/rack e nomes CLI) |

### 2.6 Homologações, consolidação e limpeza

| Documento | Conteúdo |
| --- | --- |
| [`docs/HOMOLOGACOES_EVIDENCIAS.md`](./docs/HOMOLOGACOES_EVIDENCIAS.md) | índice de testes aprovados/skipped/falhas preexistentes, laboratório × produção, projeções, caminhos/hashes de evidências e reprodução |
| [`docs/CONSOLIDACAO_IMPLANTAR.md`](./docs/CONSOLIDACAO_IMPLANTAR.md) | consolidação da árvore oficial, validação, instalação reproduzível, rollback e pendências |
| [`docs/INTEGRACAO_MAIN.md`](./docs/INTEGRACAO_MAIN.md) | preparação da integração à `main`, conflitos resolvidos, candidato `prep/integracao-main-20261217` e proteção das 115 alterações locais |
| [`docs/LIMPEZA_DEFINITIVA.md`](./docs/LIMPEZA_DEFINITIVA.md) | limpeza definitiva (3,8 GiB recuperados), itens preservados, política futura e bancos QA |

### 2.7 Documentos históricos e legados

Relatórios na raiz (`RELATORIO-*.md`, `LLDP_PREVIEW_MPLS_AUTO_TESTE.md`) e documentos em `docs/` sobre AUTO-ALL, DDoS/FAST, mitigação Juniper/Huawei, VSI/MCP, n8n, F1–F4, Fase 0.1, previews e relatórios de auditoria **permanecem como evidência histórica**. Eles não substituem os guias atuais acima; quando houver divergência entre um relatório antigo e `ESTADO_DO_PROJETO.md`/guias temáticos, prevalece o documento atual. Não apagar histórico sem autorização.

## 3. Arquitetura e stack

```text
apps/
  api/                 Fastify 5 + Zod + Prisma 6 (rotas, serviços, coletores)
  web/                 Next.js 16 + React 19 + React Flow + TanStack Query + Zustand + uPlot/Recharts
  snapshot-renderer/   renderização de snapshots/mídia
packages/
  shared/              domínio/contratos: gráficos, dashboards, AION, métricas, DTOs
  ui/                  componentes visuais compartilhados
tools/
  mcp-netvision/       MCP principal e MCP-VSI dedicado (socket)
deploy/                install/update, systemd, nginx, retenção, segurança, pacotes de rollback
docs/                  documentação técnica/operacional e evidências
```

- **Stack**: TypeScript strict, Node.js 20+ (Node 24 LTS testado), npm 10+, PostgreSQL 16, Prisma 6, Next.js 16, Fastify 5, Vitest.
- **Princípios**: isolamento por operadora; núcleo genérico separado de catálogos/configurações de operadora; coleta somente leitura; credenciais criptografadas (AES-256-GCM) e nunca expostas; histórico/referências preservados; feature flags seguras por default.

## 4. Instalação e atualização (resumo)

Pré-requisitos: Linux com `systemd`, `nginx`, PostgreSQL 16, Node.js ≥ 20/npm ≥ 10. O instalador **não** instala pacotes do sistema nem cria o banco.

```bash
# instalação limpa
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision
sudo install -m 600 .env.example .env
sudoedit .env
sudo bash deploy/install.sh

# atualização de instalação existente
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

- `install.sh` executa `npm ci`, `prisma generate`, `prisma migrate deploy`, build dos workspaces, instala units systemd e nginx. `update.sh` exige árvore Git limpa, usa `git pull --ff-only`, não altera `.env` e não faz `reset`/`clean`.
- O `.env` é ignorado pelo Git; use `.env.example` e [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md) para todas as variáveis, flags, MCP, retenção, AION/HERMES, backup e verificação pós-instalação.
- Serviços opcionais (MCP/MCP-VSI, Fast Observer, retenção SNMP, snapshot) têm units/scripts próprios em `deploy/`; após restart da API, reiniciar/validar `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi` e `netvision-mcp-readonly`.
- **Nunca** publicar deploy/migration/restart nem alterar equipamentos/outras operadoras sem autorização específica; o procedimento completo está em [`AGENTS.md`](./AGENTS.md) e [`docs/INSTALACAO_PORTABILIDADE.md`](./docs/INSTALACAO_PORTABILIDADE.md).

## 5. Segurança e limites gerais

- **AUTO ACTIVATE e REMOVE** (DDoS/FAST): `MITIGATION_AUTO_EXECUTION_ENABLED` é kill switch global fail-closed; com ele desligado nenhum perfil inicia ACTIVATE/REMOVE automático. `MITIGATION_AUTO_REMOVE_ENABLED=0` é obrigatório na IMPLANTAR; a retirada é manual. Ver [`docs/DDOS_DETECTION_ALERTS_RC14F.md`](./docs/DDOS_DETECTION_ALERTS_RC14F.md), [`docs/AUTO_DDOS_ACTIVATION_PLAN.md`](./docs/AUTO_DDOS_ACTIVATION_PLAN.md) e [`docs/AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md`](./docs/AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md).
- **PPPoE**: `get_pppoe_summary` é somente leitura e baseado em contagem SNMP já coletada; `search_pppoe_sessions` fica desabilitado até coleta real comprovada; nunca desconectar sessões.
- **AION/HERMES**: worker/gate pausado; credenciais Bearer/HMAC separadas fora do repositório; sem segredos no prompt; execução local das ferramentas; gravação só com confirmação humana; ativação real/janela/modelo pago exigem autorização.
- **Segredos**: nunca commitar `.env`, tokens, senhas, chaves privadas/HMAC, comunidades SNMP, dumps de produção ou dados de clientes. Checklist em [`docs/SEGURANCA.md`](./docs/SEGURANCA.md).

## 6. Qualidade e testes

```bash
npm run typecheck
npm run build
npm test -w @gmj/api -- --run
npm test -w @gmj/web -- --run

# MCP (suíte completa; o script npm padrão roda apenas server.test.ts)
node --import tsx --test tools/mcp-netvision/src/server.test.ts tools/mcp-netvision/src/vsi-dedicated.test.ts tools/mcp-netvision/src/vsi-tools.test.ts tools/mcp-netvision/src/vsi-dedicated-listen.test.ts
```

- **Última homologação local das correções P0/P1 (2026-12-18):** API completa 350 arquivos/5.388 testes passaram (132 skipped por ambiente), shared 353, Web direcionado 9, segurança 25/25, typechecks e build OK; o dry-run read-only da recuperação está em [`docs/RECUPERACAO_HISTORICA_SNMP_20261218.md`](./docs/RECUPERACAO_HISTORICA_SNMP_20261218.md). **Nada foi publicado em produção.**

- Resultados consolidados: API 344 arquivos/5.336 testes (0 falhas; 21/132 skipped por ausência de PostgreSQL/labs), Web 162/1.923, MCP 63/63, typecheck/build OK. Ver [`docs/HOMOLOGACOES_EVIDENCIAS.md`](./docs/HOMOLOGACOES_EVIDENCIAS.md).
- Executar o menor comando que cobre a alteração; não repetir auditorias/suítes completas sem necessidade. Testes skipped devem ser registrados como skipped, nunca como aprovação de produção.

## 7. Documentação — regra de manutenção

Toda alteração relevante deve atualizar, no mesmo commit/PR: [`ESTADO_DO_PROJETO.md`](./ESTADO_DO_PROJETO.md) (se mudar estado/versão/pendência), [`HISTORICO_IMPLEMENTACOES.md`](./HISTORICO_IMPLEMENTACOES.md) (data/commit/decisão/correção/evidência), o guia temático correspondente em `docs/` e este índice. Não criar documentos duplicados/contraditórios; relatórios antigos devem apontar para o documento atual quando superados. Nunca registrar segredos.
