# Correções P0/P1 do coletor SNMP — implementação e homologação local (2026-12-18)

**Status:** implementação concluída em código e testes na branch `consolidation/graficos-implantar-20261217`; **não publicada em produção**, **nenhuma migration aplicada**, **nenhum restart**, **allowlist mantida em 8 hosts**. A publicação e a correção histórica dependem de aprovação explícita. Diagnóstico de referência: [`DIAGNOSTICO_INCIDENTE_SNMP_20261218.md`](./DIAGNOSTICO_INCIDENTE_SNMP_20261218.md).

## 1. Causas e decisões por área

| Área | Arquitetura anterior (defeito confirmado) | Arquitetura nova (implementada) |
| --- | --- | --- |
| Contadores SNMP | `safeWalk` engolia erro dos walks HC e `collectCounters` caía silenciosamente para contadores 32 bits, misturando larguras; `speedBps=0` desativava o teto físico | Walks HC estritos: erro/lista incompleta falha o POLL e nunca faz fallback; fallback legado só quando ambos os walks HC estão vazios e é marcado explicitamente como 32 bits/`LEGACY`; proveniência (`counterWidth`, `counterSource`) persistida por amostra e exigida na comparação; sentinelas/valores inválidos descartados; capacidade resolvida por evidência (`SPEED_BPS` → `PARENT_SPEED_BPS` → token do nome → soma física do equipamento), sem teto arbitrário; suporte preservado a 10/40/100/200/400G+, Eth-Trunks, subinterfaces, OLT com ifIndex BIGINT e virtuais |
| Inicialização da API | `onReady` aguardava `mitigationService.rehydrateSnapshots()`/`lifecycle.reconcile()` (SSH/descoberta); rede degradada causou 8 inicializações falhas | `MitigationStartupReconciler` assíncrono em background com timeout, retry/backoff, estado `DEGRADED`, sem sobreposição após timeout e fail-closed para automações (`lifecycleReady=false` até reconciliar); `GET /health` continua liveness e `GET /ready` separa readiness/DB/lifecycle/reconciler (503 se DB indisponível, 200 `ready`/`degraded`) |
| Controle das coletas | Coletor legado acelerava hosts fora da allowlist (60–112 s) conforme diminuía o número de hosts; sem timeout por host, lease/fencing ou cancelamento | `SnmpPoller` virou fachada de compatibilidade sobre `ParallelSnmpPoller` (1 worker no caminho legado), com cadência explícita por host (`SNMP_POLL_LEGACY_INTERVAL_SECONDS`, default = tráfego 180 s), timeout, lease PostgreSQL + fencing, cancelamento, backoff e proteção contra sobreposição; `HostSlotLimiter` compartilhado entre paralelo e legado garante o teto global de workers do processo |
| Agendamento | `finishedAt + intervalo` deslocava a grade; restart disparava todas as tarefas auxiliares juntas; backoff de erro 180/360/720/900 s | Por host/tarefa: fase inicial determinística em `[0, intervalo)`, `plannedDueAt`/`originAt` ancorando o próximo slot, descarte de ciclos perdidos sem catch-up, jitter ±15 %, backoff curto (base `min(15 s, max(1 s, tráfego/12))`) progressivo até o teto configurado |
| Limite global de requisições SNMP | Sem orçamento entre coletor paralelo, legado, Fast API e Fast Observer | `SnmpRequestGovernor` com token bucket global (taxa/rajada), concorrência em voo global e por host, orçamento por categoria (`POLL` 45%, `AUXILIARY` 20%, `DISCOVERY` 10%, `FAST` 25%, normalizado com piso de 1%) e bucket compartilhado opcional em arquivo (`/run/netvision-snmp-request-budget.json` em produção) com trava atômica; fallback in-process se o arquivo estiver indisponível; defaults derivados das medições reais (~4 req/s com 8+10 hosts + Fast, margem conservadora para 12 req/s e rajada 24) |
| Fast Observer × Fast polling da API | Dois GETs sobre as mesmas interfaces de F1A (API 5 s, observer 10 s), sem lease comum | `ApiObservationMirrorReader` no observer lê a última `MitigationTrafficObservation` fresca do banco operacional em modo read-only (fonte `MITIGATION_FAST_SOURCE_DATABASE_URL`) e a converte em leitura bruta sem executar SNMP; qualquer ausência, atraso (> `MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS`, default 20 s), divergência de identidade, qualidade inválida, contador inválido ou falha de origem cai integralmente para o `FastSnmpReader` local. Isolamento do observer, automações, bridge e política de escrita não foram alterados; o fallback preserva a detecção quando a API está fora |
| Cadência AUTO das interfaces virtuais | `resolveCadence()` só em create/update; avaliador usava `cadenceSeconds` persistido (378–392 s); mediana de 24 h não reagia à mudança | Reavaliação periódica (10 min, configurável) com mediana robusta sobre janela recente (mín. 2 h, 4× cadência atual, máx. 24 h), descartando lacunas > 2,5× a mediana; escada canônica `15,30,60,120,180,240,300,360,600,900,1800,3600 s`; histerese: 3 confirmações consecutivas, variação mínima 15 % entre degraus, cooldown 60 min; membros heterogêneos usam o membro mais lento (ex.: 60/180/360 → 360; todos 60 → 60; 60/180 → 180); lacuna de dados mantém a cadência; troca grava `effectiveFrom` e só se aplica a buckets futuros (histórico e revisões preservados, sem zeros artificiais/duplicatas); auditoria em `lastQuality.cadenceAuto` e DTO/status (`cadenceAuto`, `observedCadenceSeconds`) |
| Recuperação histórica | Correção manual não repetível e sem trilha de auditoria | Script idempotente com dry-run read-only por padrão; quarentena aditiva (sem `DELETE`), backup direcionado dos agregados horários, reagregação com a mesma regra `USABLE_TRAFFIC_SAMPLE_SQL`, auditoria em `SnmpRecoveryRun`, transação única + advisory lock; procedimento em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) |

### 1.1 Precedência de configuração systemd

Investigado e documentado em [`CONFIGURACAO_SYSTEMD_ENV.md`](./CONFIGURACAO_SYSTEMD_ENV.md): `EnvironmentFile=` sobrepõe `Environment=` do mesmo drop-in e de drop-ins distintos; `Environment=` nunca deve ser usado para sobrescrever chave definida em `EnvironmentFile`. A configuração efetiva deve ser conferida em `systemctl show -p Environment -p EnvironmentFiles` e em `/proc/<pid>/environ` (somente chaves, sem segredos). Nenhuma unidade/drop-in de produção foi alterada.

## 2. Commits da implementação (locais até a aprovação de publicação)

| Commit | Conteúdo |
| --- | --- |
| `b15b7701` | Migration aditiva `20261218120000_snmp_counter_integrity` (proveniência, quarentena, `InterfaceMetricHourlyBackup`, `SnmpRecoveryRun`), integridade de contadores, capacidade, filtros de leitura e testes de regressão (inclui 49,15 Tbps) |
| `507fb518` | `MitigationStartupReconciler`, `/ready`, liveness/readiness e testes |
| `bccf0539` | Governador global de requisições SNMP, limite compartilhado de workers, agendamento planejado/fase/backoff, fachada do coletor legado, integração por categoria e `ApiObservationMirrorReader` (deduplicação do Fast Observer) |
| `49d128b3` | Reavaliação periódica da cadência AUTO, escada/histerese/cooldown, transição futura e DTO, com testes de membros heterogêneos |
| `9125efa8` | Script `apps/api/src/scripts/recover-snmp-counter-incident.ts`, testes de argumentos/critérios e script npm `snmp:recover` |
| commit de documentação | Atualização de `AGENTS.md`, `ESTADO_DO_PROJETO.md`, `HISTORICO_IMPLEMENTACOES.md`, `ROADMAP.md`, `README.md` e guias técnicos |

## 3. Configuração (defaults e portabilidade)

Todas as chaves são opcionais; nenhuma instalação precisa de hostname/ID da IMPLANTAR. Exemplos sem segredos em `.env.example` e [`INSTALACAO_PORTABILIDADE.md`](./INSTALACAO_PORTABILIDADE.md).

| Variável | Default | Efeito |
| --- | --- | --- |
| `SNMP_RATE_LIMIT_ENABLED` | `true` fora de teste; `false` em `NODE_ENV=test` | Liga/desliga o governador global |
| `SNMP_MAX_REQUESTS_PER_SECOND` / `SNMP_MAX_BURST` | `12` / `24` | Taxa e rajada globais |
| `SNMP_MAX_IN_FLIGHT_GLOBAL` / `SNMP_MAX_IN_FLIGHT_PER_HOST` | `8` / `2` | Requisições simultâneas globais e por equipamento |
| `SNMP_BUDGET_POLL_PERCENT` / `_AUXILIARY_` / `_DISCOVERY_` / `_FAST_` | `45` / `20` / `10` / `25` | Orçamento por categoria (normalizado, piso 1 %) |
| `SNMP_RATE_LIMIT_BUDGET_FILE` | `/run/netvision-snmp-request-budget.json` em produção; `none` desliga | Bucket compartilhado entre processos; `none`/vazio usa só in-process |
| `SNMP_POLL_LEGACY_INTERVAL_SECONDS` | `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` (180) | Cadência explícita do coletor legado |
| `MITIGATION_FAST_OBSERVER_MIRROR_ENABLED` | `true` | Espelho da observação da API no observer |
| `MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS` | `20000` (1–120 s) | Idade máxima para reutilizar a amostra da API; acima disso, SNMP local |
| `MITIGATION_STARTUP_RECONCILE_TIMEOUT_MS` / `_RETRY_BASE_MS` / `_RETRY_MAX_MS` | `8000` / `15000` / `300000` | Timeout e retry do reconciliador assíncrono da API (já documentado no commit de startup) |

A cadência AUTO usa defaults internos (`10 min` entre avaliações, `3` confirmações, `15 %`, cooldown `60 min`) e é configurável nos testes/avaliador; não altera dashboards nem aparência.

## 4. Homologação local executada

- **API completa:** `npm test -w @gmj/api -- --run` → **350 arquivos passaram, 21 skipped; 5.388 testes passaram, 132 skipped** (testes que exigem PostgreSQL/laboratório externo). Suíte executada em 2026-12-18.
- **Direcionados SNMP/startup/Fast/virtuais/recuperação:** 166 passaram, 1 skipped (167) incluindo `snmp-service` (61), `snmp-parallel-poller` (18), `snmp-poller` (8), `snmp-governor` (6), `fast-traffic` (30), `fast-observation-mirror-reader` (15), startup reconciler (5), virtuais AUTO/serviço/rotas; `security-p0-auth-bypass` 25/25.
- **Shared:** 30 arquivos / 353 testes passaram (inclui `virtual-interfaces.test.ts` 12/12).
- **Web direcionado:** `chart-editor-virtual`, `chart-panel-virtual`, `virtual-interfaces-manager` → 9/9 passaram; `npm run typecheck -w apps/web` e `-w packages/shared` sem erros.
- **Build:** `npm run build -w apps/api` gerou `server.cjs`, `mitigation-worker-main.cjs` e `mitigation-fast-observer-main.cjs`; o teste de bundle do observer (sem engine/SSH/comando) passou (integração real de banco/UDP skipped sem `FAST_TEST_DATABASE_URL`).
- **Limitações:** testes PostgreSQL/loopback completos permanecem skipped por ausência de `DATABASE_URL`/`FAST_TEST_DATABASE_URL` de laboratório; a validação em produção depende de aprovação. Nenhum teste executou escrita em equipamento, AION/HERMES ou outras operadoras.

## 5. Instalação, portabilidade e rollback

- **Migration:** `20261218120000_snmp_counter_integrity` é aditiva (`ALTER TABLE ... ADD COLUMN` nullable; duas tabelas novas) e deve ser aplicada **somente após aprovação**, com backup verificado (`pg_dump -Fc` + `pg_restore --list` + `.sha256`), antes do novo binário que grava proveniência/quarentena. Não há `DROP`/`DELETE`; o código novo tolera linhas históricas com proveniência `NULL` (tratadas como desconhecidas, nunca comparadas com contador conhecido).
- **Rollback de aplicação:** trocar release/drop-in para a versão anterior mantendo a migration aditiva (colunas/tabelas extras não afetam o código antigo); não executar `DROP COLUMN/TABLE` após a quarentena. O governador pode ser desligado por `SNMP_RATE_LIMIT_ENABLED=false`; o espelho do observer por `MITIGATION_FAST_OBSERVER_MIRROR_ENABLED=false`; o coletor legado volta à cadência de tráfego configurada.
- **Rollback da recuperação histórica:** antes do `--apply`, o script grava backup dos agregados horários em `InterfaceMetricHourlyBackup` e registra `SnmpRecoveryRun`; as linhas brutas permanecem com os valores originais nas colunas existentes (apenas `quarantinedAt`/`quarantineReason` são adicionados). Restaurar um bucket é copiar o backup de volta; limpar a quarentena é `UPDATE` das colunas aditivas para `NULL` somente com autorização. Nenhum backup é apagado.
- **Portabilidade:** o script de recuperação recebe `--installation` e `--operator`, janelas ISO e razões versionadas; o coletor não depende de hostnames/IDs da IMPLANTAR; OPERADORA/instalação permanece isolada por banco/configuração. A coleta seletiva de 60 s continua **não implementada**.

## 6. Pendências e portões de aprovação

1. Aprovar a publicação do código (commits acima) e a migration aditiva; após deploy, validar `/ready`, `/health`, amostras recentes/contadores, dashboards e serviços dependentes, com rollback pronto.
2. Confirmar em homologação com PostgreSQL real os testes de integração skipped (migration, lease, retenção, observer isolado).
3. Aplicar a recuperação histórica somente após revisar o dry-run de [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) e aprovar explicitamente; o `--apply` está bloqueado enquanto a migration não existir.
4. Manter allowlist em 8 hosts, Lotes 3–4 não aplicados e coleta seletiva de 60 s não implementada até nova autorização; investigar/confirmar a causa de rede além do gateway.
5. Reavaliar as 19 virtuais com membros afetados após a correção histórica; nenhuma amostra virtual contaminada foi encontrada no dry-run (0/0).
