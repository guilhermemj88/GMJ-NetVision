# Publicação e homologação real — SSH MikroTik RouterOS via canal `exec` (IMPLANTAR, 2026-12-21)

Documento de evidência da publicação controlada, exclusivamente na **IMPLANTAR**, da correção que faz o **Testar SSH** de hosts MikroTik RouterOS responder via canal `exec` (`system identity print`) com o keepalive do `ssh2` desligado por padrão. Diagnóstico e portabilidade em [`SSH_MIKROTIK_ROUTEROS.md`](./SSH_MIKROTIK_ROUTEROS.md); histórico em [`HISTORICO_IMPLEMENTACOES.md`](../HISTORICO_IMPLEMENTACOES.md) §18.

**Parecer: GO — IMPLANTAR.** SPEEDYWAY, VNT e ITOP **não** foram alteradas nesta publicação (checklist pendente em `SSH_MIKROTIK_ROUTEROS.md` §6, exige aprovação específica). **Atualização posterior (2026-12-21 15:07 UTC):** a **VNT** recebeu a mesma correção em release própria (`vnt-ssh-mikrotik-c0b56a5f`, backport na linhagem de produção da VNT) — ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §17; SPEEDYWAY e ITOP seguem não alteradas.

## 1. Resumo

| Item | Valor |
| --- | --- |
| Janela | 2026-12-21 00:56:47–00:57:14 UTC (publicação) + monitor de 60 min 00:58:04–01:58:24 UTC + reavaliação às 12:22 UTC |
| Operadora | **IMPLANTAR** (única alterada) |
| Release | `/opt/netvision-auto-activate/releases/ssh-mikrotik-340207dd/` (`cp -al` de `snmp-scheduler-0d5c5744` com `server.cjs`/`.map` substituídos) |
| Commit / branch | `340207dd8c4c23b64793a255fd4a9f0be3ba0dc5` — branch `release/ssh-mikrotik-20261221` = **cherry-pick de `9123171d` sobre `0d5c5744`** (`SOURCE_SHA=340207dd…`) |
| Bundle | `server.cjs` SHA-256 `5645a592f904485bc5c1eaaeece94b73bfac59589a225ad724121df9806d193f`; `server.cjs.map` `967901a2ec1c486532ca64f56bf874dc2b0a22b5dd76b31eb3392548dac31078` |
| Retenção | `snmp-retention-main.cjs` inalterado (`08060885…`) |
| Migration | **nenhuma** (56 aplicadas antes e depois; schema intocado) |
| Drop-in novo | `/etc/systemd/system/netvision-api.service.d/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-ssh-mikrotik-api.conf` (último na ordem, `EnvironmentFile=/etc/netvision-snmp-pilot/governor.env`) |
| Backup | `/var/backups/netvision/20261221-ssh-mikrotik-340207dd/` |
| Rollback | `/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/README-rollback.txt` (remover o drop-in novo, `daemon-reload`, restart da API — volta à release `snmp-scheduler-0d5c5744`) |
| Configuração de ambiente | **inalterada** (`pilot.env`, `pilot.env.batch0..4`, `governor.env` não foram tocados; allowlist 18 hosts, concorrência 4, tráfego 180 s, auxiliares 360 s, discovery 3600 s, governador 12/24/8/2 preservados) |
| Escopo não incluído | coleta seletiva/Vlanif de `c5d66acc` **não** entrou nesta release (continua implementada em código, não publicada/migrada/ativada) |

Build feito a partir da base de produção (`0d5c5744` + cherry-pick `9123171d` = `340207dd`) para publicar **somente** a correção SSH: suíte API **353 arquivos / 5.434 testes** passaram (21 arquivos / 132 testes skipped por ambiente, baseline), typecheck 0 erros, build OK. Na consolidação (`4ba8f88e`) a suíte já havia passado com 358 arquivos / 5.488 testes.

## 2. Preflight (00:56:47 UTC, somente leitura)

| Verificação | Resultado |
| --- | --- |
| API ativa | `snmp-scheduler-0d5c5744`, PID 5470, `NRestarts=0`, `server.cjs` `f8c786ae…`, `SOURCE_SHA=0d5c5744…` |
| Units | `netvision-api`, `netvision-web`, `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-readonly`, `netvision-snmp-retention.timer`, `postgresql`, `nginx` = `active` (`netvision-mcp-vsi` inativo por falta de sessão, normal) |
| HTTP | API `/health` 200, `/ready` `ready` (`snmpGovernor.degraded=false`), Web 200, MCP `/health` 200, MCP-VSI `/health` 200, Fast Observer `healthy=true` |
| PostgreSQL | 56 migrations aplicadas; banco `netvision` 16 GB; `DeviceSourceHealth` SNMP 19 CONNECTED / 1 FAILED (`BHE-VTA-6730-MPLS-02`, preexistente) / 3 DISABLED; SSH 14 CONNECTED / 4 FAILED / 1 CONFIGURED / 4 DISABLED |
| Host alvo | `CCR 1036 - SERVIDOR` (`host-a05d2f90-0daf-4d18-849f-e45e806bbdb1`): `vendor=Mikrotik`, `model=CCR 1036`, `sshHost=172.20.0.1`, `sshPort=2222`, `sshEnabled=true`, `sshUsername=guilherme`; SSH `FAILED` `SSH connection timeout` (00:55:42 UTC), SNMP `CONNECTED` |
| Recursos | load1 0,79; RAM disponível 4.321 MB; disco livre 13 GB (83 %); poll SNMP recente (6 hosts nos últimos 90 s) |
| Backup | `/var/backups/netvision/20261221-ssh-mikrotik-340207dd/` com `pre-state.txt`, `dropin-previous.conf`, `dropins-list.pre.txt`, `pilot.env.pre`, `governor.env.pre`, `pre-hashes.txt`, `deploy-paths.txt` (modo `700`) |

## 3. Publicação (00:56:57–00:57:14 UTC)

1. Bundle copiado para `/tmp/nv-ssh-release-340207dd/` (removido ao final) e conferido por SHA-256.
2. `/opt/netvision-auto-activate/releases/ssh-mikrotik-340207dd/` criada por `cp -al` da release ativa; `server.cjs`/`server.cjs.map` substituídos; `SOURCE_SHA=340207dd8c4c23b64793a255fd4a9f0be3ba0dc5`.
3. Drop-in `…-ssh-mikrotik-api.conf` criado (último na ordem lexicográfica), apontando `WorkingDirectory`/`ExecStart` para a nova release e mantendo `EnvironmentFile=/etc/netvision-snmp-pilot/governor.env`.
4. `systemctl daemon-reload && systemctl restart netvision-api`; `/ready` `ready` em **2026-12-21T00:57:09Z** (6ª tentativa, ~10 s); PID **70697**, `NRestarts=0`.
5. `systemctl reset-failed netvision-mcp-vsi.socket netvision-mcp-vsi` e `start` de `netvision-fast-observer netvision-mcp netvision-mcp-vsi.socket netvision-mcp-readonly` (dependentes do restart).
6. Pós-deploy: API `/health` 200 / `/ready` 200, Web 200, MCP `/health` 200, MCP-VSI `/health` 200, Fast Observer `healthy=true`, 9 units `active`, **0 erros level ≥ 50** no journal da API, 56 migrations, `DeviceSourceHealth` SNMP inalterado.
7. Marcadores no bundle publicado: `system identity print` (2), `SSH interface discovery is not supported for MikroTik RouterOS` (1), `executeExec` (4), ausência do literal antigo `keepaliveInterval: 2_000`.

## 4. Homologação real do `Testar SSH` (00:57:36 UTC)

Sessão autenticada com a conta de serviço do MCP (credencial lida de `/opt/GMJ-NetVision/.env` apenas em memória; nenhum segredo impresso; logout ao final) e `POST /api/hosts/host-a05d2f90-0daf-4d18-849f-e45e806bbdb1/test/ssh`:

| Campo | Resultado |
| --- | --- |
| HTTP | **200** em **1.814 ms** (antes: 200 em ~7,9 s → `TIMEOUT`) |
| `state` | **`CONNECTED`** |
| `message` | `SSH RouterOS respondeu (identidade: DMZ SERVIDORES E TELEFONIA)` |
| `checkedAt` | `2026-12-21T00:57:36.763Z` |
| `DeviceSourceHealth` SSH | `CONNECTED`, `lastSuccess=2026-12-21 00:57:36.763`, `lastFailure=null`, `lastErrorSafe=null` |
| Distribuição SSH (antes → depois) | `CONNECTED` 14 → **15**; `FAILED` 4 → **3**; `CONFIGURED` 1; `DISABLED` 4 — os 3 `FAILED` restantes são `IIE-VSR-X15-OLT-01`, `VTA-MX204-BGP-01` e `RNS-UAY-6720-MPLS-01` (não MikroTik, inalterados) |

Evidência: `/var/backups/netvision/20261221-ssh-mikrotik-340207dd/ssh-test-result.json` e `ssh-health-after.txt`.

## 5. Monitor de 60 minutos (00:58:04–01:58:24 UTC, 119 amostras a cada 30 s)

| Critério | Resultado |
| --- | --- |
| API `/health` | 200 em **119/119** amostras; `/ready` `ready` e `snmpGovernor.degraded=false` em 119/119 |
| Web / MCP | 200 em 119/119 cada; MCP-VSI `/health` 200 no pós-deploy e reavaliação |
| PID / restarts da API | PID 70697 único em todas as amostras; `NRestarts=0` em 119/119 |
| Units | `netvision-api`, `netvision-web`, `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-readonly`, `netvision-snmp-retention.timer`, `postgresql`, `nginx` = `active` em 119/119 |
| Fonte SSH do CCR 1036 | `CONNECTED` em **119/119** (sem novo timeout) |
| Fonte SNMP | distribuição constante `CONNECTED=19, FAILED=1, DISABLED=3` em 119/119 |
| Fast Observer | `healthy=true` em 118/119 — 1 amostra `false` às 01:18:01 UTC (ver observação abaixo) |
| Recursos | load1 médio 0,64 / p95 1,08 / máx 1,58; disco livre 12,69–12,73 GB |
| Erros da API | 0 registros level ≥ 50 no journal desde o deploy (inclui 11,5 h após a janela) |
| Coleta SNMP na janela | **970 tarefas, 0 não-OK**: POLL 366, PPP 192, MPLS 183, OPTICAL 181, BGP 30, DISCOVERY 18; 18 hosts com 19–20 POLLs cada, média **179,8–180,6 s**, p95 por host **183,3–204,2 s** (≤230 s), máximo 204,2 s; `collectionMs` p95 6.565 ms / máx 28.711 ms; `governorWaitMs` p95 29.259 ms / máx 45.525 ms; `queueDelayMs` p95 33.908 ms / máx 154.746 ms |
| Integridade | 31/31 interfaces virtuais `READY`; dashboards `CLIENTES` v30 e `UPLINKS BGP` v4 preservados; OLT X15 com 76 interfaces / 64 GPON; 56 migrations; amostras novas gravadas (última `2026-12-21 12:22:46` UTC, 4 s antes da consulta) |

**Observação não bloqueante (Fast Observer):** às 01:17:39–01:17:46 UTC houve uma rajada de transições dos 10 monitores para `UNAVAILABLE`/`PERSISTENCE_ERROR` (logo antes, `load1` 1,43), contabilizando **2 `failures`**; a amostra das 01:18:01 UTC mostrou `healthy=false` com `lastError=PERSISTENCE_ERROR` (latência de persistência máx. 1.735 ms) e o ciclo seguinte já voltou a `healthy=true`. Depois disso `lastError=null`, `lateStarts=0`, `rejectedWrites=0` e `failures` permaneceu em **2** até a reavaliação das 12:22 UTC (`uptimeSeconds=68.694`, 20.541 requisições). O componente não foi tocado por esta release (bundle do Fast Observer segue `rc-c71fd0e1…`, `mode=OBSERVE`); registrar como observação para acompanhamento, sem ação nesta etapa.

**Reavaliação ~11,5 h após o deploy (12:21–12:22 UTC):** API `active`, PID 70697, `NRestarts=0`, `/health` 200, `/ready` `ready`; todas as units `active`; Fast Observer `healthy=true`; SSH do CCR 1036 segue `CONNECTED` desde 00:57:36 UTC; distribuição SSH 15/3/1/4; SNMP 19/1/3; disco 13 GB livres (61 GB usados, 83 %); RAM disponível 4.821 MB; load1 0,73; banco 16 GB; 56 migrations.

## 6. Rollback

`/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/README-rollback.txt`:

1. `rm -f` do drop-in `…-ssh-mikrotik-api.conf`;
2. `systemctl daemon-reload && systemctl restart netvision-api`;
3. aguardar `/ready` `ready`; `systemctl reset-failed netvision-mcp-vsi.socket netvision-mcp-vsi || true`;
4. `systemctl start netvision-fast-observer netvision-mcp netvision-mcp-vsi.socket netvision-mcp-readonly`;
5. validar `/health`, `/ready`, Web/MCP-VSI/Fast e units — a release anterior (`snmp-scheduler-0d5c5744`, `server.cjs` `f8c786ae…`) permanece intacta.

Sem migration/DDL; nenhum dado é apagado; nenhuma variável de ambiente, allowlist ou política de automação foi alterada.

## 7. GO/NO-GO por operadora

| Operadora | Parecer | O que já pode ser publicado | O que depende de ação |
| --- | --- | --- | --- |
| **IMPLANTAR** | **GO** | Correção SSH MikroTik publicada e homologada (release `ssh-mikrotik-340207dd`); `Testar SSH` do `CCR 1036 - SERVIDOR` `CONNECTED` com identidade; monitor de 60 min e reavaliação de 11,5 h sem regressões | Nada para esta correção. Pendências gerais da operadora inalteradas (coleta seletiva/Vlanif aguardando aprovação; 3 hosts SSH `FAILED` não MikroTik; `BHE-VTA-6730-MPLS-02` fora; observação do Fast Observer) |
| **SPEEDYWAY** | **NO-GO nesta etapa** | Nada foi alterado | Publicar release com o commit `9123171d` (ou cherry-pick `340207dd` sobre a base local, sem migration), conferir `vendor` MikroTik no inventário, clicar **Testar SSH**, validar saúde das fontes e manter rollback — [`SSH_MIKROTIK_ROUTEROS.md`](./SSH_MIKROTIK_ROUTEROS.md) §6. Exige aprovação específica; nada precisa ser alterado nos equipamentos |
| **VNT** | **NO-GO nesta etapa** | Nada foi alterado | Idem SPEEDYWAY (§6) |
| **ITOP** | **NO-GO nesta etapa** | Nada foi alterado | Idem SPEEDYWAY (§6) |

## 8. Limitações e pendências

- Descoberta/enriquecimento de **interfaces** por SSH em RouterOS continua não implementada (bloqueada explicitamente; interfaces de MikroTik vêm do SNMP).
- Outros hosts SSH `FAILED` da IMPLANTAR (`IIE-VSR-X15-OLT-01`, `VTA-MX204-BGP-01`, `RNS-UAY-6720-MPLS-01`) não são MikroTik e precisam de investigação própria.
- Coleta seletiva/Vlanif (`c5d66acc`, migration `20261220120000_snmp_selective_collection`) permanece **não publicada/migrada/ativada**.
- Observação do Fast Observer (`PERSISTENCE_ERROR`, 2 falhas em 01:17:39–46 UTC) registrada para acompanhamento; sem alteração de frequência ou de código.
- Nenhum equipamento de rede foi acessado para escrita; nenhuma sessão PPPoE foi desconectada; nenhuma outra operadora, AION/HERMES ou automação foi alterada.
- Arquivos temporários removidos: `/tmp/nv-ssh-release-340207dd/`, `/tmp/nv-ssh-test.js`, `/tmp/nv-monitor.sh`.

## 9. Evidências (servidor IMPLANTAR)

`/var/backups/netvision/20261221-ssh-mikrotik-340207dd/`: `pre-state.txt`, `dropin-previous.conf`, `dropins-list.pre.txt`, `pilot.env.pre`, `governor.env.pre`, `pre-hashes.txt`, `deploy-paths.txt`, `deploy-start-utc.txt`, `new-release-hashes.txt`, `ready-post.json`, `post-deploy.txt`, `ssh-test-result.json`, `ssh-health-after.txt`, `monitor.jsonl` (119 amostras), `monitor-summary.txt`, `tasks-window.jsonl` / `tasks-summary.txt` (970 tarefas SNMP).

Rollback: `/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/README-rollback.txt`. Release: `/opt/netvision-auto-activate/releases/ssh-mikrotik-340207dd/` (`SOURCE_SHA=340207dd8c4c23b64793a255fd4a9f0be3ba0dc5`).
