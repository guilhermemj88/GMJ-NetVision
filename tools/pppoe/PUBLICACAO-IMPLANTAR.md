# Publicação PPPoE — ETAPA 1 na IMPLANTAR (`get_pppoe_summary`)

Escopo: **apenas** `get_pppoe_summary`. Nesta janela **não** entram
`search_pppoe_sessions`, `get_pppoe_history` nem nenhuma migration de sessão/histórico.

Migration autorizada, e somente ela: **`20261212100000_pppoe_device_role`**.

> Nada neste documento foi executado. Deploy, migration e restart dependem da
> aprovação do inventário (seção 1) e da janela.

---

## 0. Estado real medido na IMPLANTAR (leitura 12/12/2026, 13:45 UTC)

Consulta **somente leitura**. Nada foi aplicado, reiniciado ou alterado.

### 0.1 Migrations

| Item | Real |
|---|---|
| Aplicadas em `_prisma_migrations` | **50** |
| Pastas no branch de trabalho | 32 |
| Aplicadas e **ausentes** do branch | **21** (alarm engine, optical thresholds, operational occurrences, mitigation\*, mpls_ssh\*, snmp_history_trends, juniper_ddos_mitigation_monitor, …) |
| Pendentes da pasta local | **3** — apenas as de PPPoE |
| `20261212100000_pppoe_device_role` | **não aplicada** |
| `prisma/migrations` da release em execução | presente; **sem** as 3 de PPPoE |

O branch de trabalho **não é superconjunto** da linha aplicada na IMPLANTAR. Publicar
"empurrando o branch" faria o Prisma encontrar 21 migrations aplicadas fora da pasta.
O `--check` continua sendo a fonte da verdade e a autorizada é aplicada pelo script,
nunca por `migrate deploy`.

### 0.2 Coleta PPPoE e frescor (medido)

22 equipamentos, 17 com `lastPollingAt`, 3 com `pppSupported`. Cadência real entre
amostras do **mesmo** equipamento: **339–406 s (~6 min)**. O
`SNMP_POLL_INTERVAL_SECONDS=60` é o intervalo entre ciclos, não entre amostras de um
mesmo equipamento — o ciclo percorre 22 equipamentos em sequência.

| hostname | modelo | fabricante | pppOnline | fonte | idade da leitura | último poll |
|---|---|---:|---:|---|---:|---:|
| BHE-VTA-NE40-BRAS-01 | NE40 | Huawei | **22 989** | SNMP_HUAWEI | 111 s | 116 s |
| BHE-VTA-F1A-BGP-01 | NE8000 F1A-8H20Q | Huawei | 0 | SNMP_HUAWEI | 117 s | 127 s |
| VTA-MX204-BGP-01 | MX204 | Juniper | 0 | SNMP_JUNIPER | 286 s | 290 s |

As três leituras são **válidas e recentes** (atualizadas no último poll de cada
equipamento). Com a janela padrão de 180 s, o NE40 apareceria "velho" em ~2/3 do
tempo e `get_pppoe_summary` responderia `available=false` com o coletor sadio. Por
isso a janela é configurável: recomendado `PPPOE_FRESHNESS_WINDOW_SECONDS=900` para
Huawei/MikroTik na IMPLANTAR (2,2× a maior idade observada). Juniper mantém 660 s.
O widget PPP TOTAL não muda — continua com 180 s.

### 0.3 Classificação

Nenhum equipamento tem confirmação (a tabela ainda não existe): os 3 saem **UNKNOWN**.
Evidência: `NE40-BRAS-01` traz `BRAS` no hostname (candidato forte, **não** confirmado);
`F1A-BGP-01` e `MX204-BGP-01` trazem `BGP` (indício de core/PE, **não** confirmado).

### 0.4 Caminhos de deploy (auditoria)

| Caminho | O que faz | Risco |
|---|---|---|
| `/opt/netvision-auto-activate/releases/<release>` | é o que roda (`ExecStart`/`WorkingDirectory` do `netvision-api`) | publicar = novo diretório de release + troca do `ExecStart` |
| `deploy/update.sh:122` e `deploy/install.sh:130` (mais 14 cópias em `/opt/GMJ-NetVision-*`) | `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma` | **contorna** o guard; hoje `update.sh` aborta antes por árvore suja, mas a linha existe |
| `/root/nv-rc7-src/deploy/{update,install}.sh` | outra cópia, também com `migrate deploy` direto | mesma pendência `PPPOE-DEPLOY-GUARD-02` |
| `/root/migrate-rc6.sh` | one-off que roda `migrate deploy` de `/opt/netvision-fast-bridge/releases/rc6-2b39dcb` | fora do fluxo atual; não tem as migrations de PPPoE |
| `/root/nv-p03/publicar-p0-3.sh` | publicação por artefato | declara explicitamente que não mexe em banco/migrations |
| cron / systemd timers | nada agenda `update.sh`; só `netvision-snmp-retention.timer` | sem disparo automático |
| `/usr/local/bin` | nenhum wrapper NetVision | sem desvio |

### 0.5 Migrations adiadas no artefato (item 8)

Sim, e o empacotador já faz isso: [empacotar-release.sh](./empacotar-release.sh) gera o
artefato **sem** `apps/api/prisma/migrations`. A pasta não é removida do repositório —
apenas do artefato, porque a linhagem do branch não cobre as 21 migrations já aplicadas
na IMPLANTAR: um `migrate deploy` a partir da release falharia por histórico
incompleto. As migrations são aplicadas exclusivamente por
[migration-autorizada.sh](./migration-autorizada.sh) a partir do checkout.

`--with-migrations` empacota a pasta para ambientes cuja linhagem bata com o branch,
sempre **sem** `20261211120000_pppoe_session_inventory` e
`20261211130000_pppoe_online_samples`.

O que impede o deploy acidental é a guarda: `update.sh`/`install.sh` chamam
[deploy-guard.sh](./deploy-guard.sh) antes de qualquer `migrate deploy`, e ele recusa
(exit 3) enquanto as duas adiadas estiverem pendentes.

### 0.6 Gate de paridade — **resultado atual: FAIL**

[empacotar-release.sh](./empacotar-release.sh) gera um **overlay** (não uma release
completa) e, com `--base-server/--base-tools` da release ativa, roda
[verificar-paridade.mjs](./verificar-paridade.mjs). Comparação feita em 12/12/2026
contra `/opt/netvision-auto-activate/releases/busca-global-c77c049dc5c5`:

| Superfície | Release ativa | Candidato | Faltando |
|---|---:|---:|---:|
| Rotas da API | 170 | 116 | **63** |
| Ferramentas do MCP | 23 | 23 | **3** |

O candidato atual **remove** alarm center/alert center (`/api/alarm-rules`,
`/api/alarm-suppressions`, `/api/alert-center/*`), BGP mitigation
(`auto-all`, `auto/lifecycle`, `juniper-liberar/*`, `policies/reconcile/*`), diagnostics
batch, VSI MCP, operational occurrences, `public/snapshot`, entre outras — e, no MCP,
`get_alert_summary`, `list_alarm_rules`, `list_alert_events`.

Causa: a release em execução foi construída de uma linhagem
(`SOURCE_SHA=alarm-lifecycle-d4cacfff67dc`) que **não existe** neste repositório nem nas
árvores `/opt/GMJ-NetVision*` do servidor. Publicar este overlay **é regressão**.

Condição nova e bloqueante: portar a funcionalidade PPPoE para a linhagem da release
ativa e só publicar quando `verificar-paridade.mjs` sair com `PARIDADE: OK`.

---

## 1. Inventário real — pendente de confirmação

Na IMPLANTAR, com o `DATABASE_URL` da API:

```bash
DATABASE_URL=... tools/pppoe/inventario-implantar.sh > /root/pppoe-inventario.csv
```

Colunas obrigatórias: `hostname, modelo, fabricante, site, pppSupported, pppOnline,
pppSource, pppUpdatedAt, papelAtual`.
Colunas de apoio (**não são classificação**): `grupoCandidato`, `evidencias`.

`grupoCandidato` agrupa candidatos por evidência, para priorizar a revisão:

| Grupo | Critério (evidência, não decisão) |
|---|---|
| `CANDIDATO_CONCENTRATOR` | `BNG`/`BRAS` no hostname, displayName ou modelo |
| `CANDIDATO_OTHER` | modelo S6730/S6750/S5732/S6720 ou deviceType switch/olt/firewall/server |
| `CANDIDATO_INDEFINIDO` | plataforma NE40/ME60/NE8000/MX **ou** deviceType router/core/edge — pode ser BNG, PE ou core |
| `SEM_EVIDENCIA` | nada que ajude a decidir |

`papelAtual` sai `UNKNOWN` até existir confirmação gravada. **Nenhum grupo vira
classificação automaticamente** — inclusive `CANDIDATO_CONCENTRATOR` exige confirmação.

Registro da aprovação: [concentradores-implantar.template.csv](./concentradores-implantar.template.csv)
(hostname, função decidida, justificativa, aprovador, data). Alternativa sem `psql`:
`GET /api/pppoe/classification?role=ALL&limit=200`.

**Aprovação é bloqueante para o deploy.**

---

## 2. Estado real das migrations

### 2.1 Pasta da release (32 migrations)

As três últimas são de PPPoE e **duas são proibidas nesta etapa**:

| Ordem | Migration | Situação nesta janela |
|---:|---|---|
| 30 | `20261211120000_pppoe_session_inventory` | **BLOQUEADA** — cria `PppoeSession` (sessões individuais) |
| 31 | `20261211130000_pppoe_online_samples` | **BLOQUEADA** — cria `PppoeOnlineSample` (histórico) |
| 32 | `20261212100000_pppoe_device_role` | **AUTORIZADA** — `PppoeDeviceRoleAssignment` + `PppoeDeviceRoleEvent` |

As 29 anteriores já fazem parte da linha de base da release (o `--check` confirma o que
está efetivamente aplicado na IMPLANTAR).

### 2.2 Por que `prisma migrate deploy` é proibido aqui

`migrate deploy` aplica **todas** as migrations pendentes na ordem da pasta. Como as
duas proibidas vêm imediatamente antes da autorizada, um deploy aplicaria as três.
O comando não aceita “só esta migration”.

Nenhuma automação deve chamar `prisma migrate deploy` diretamente enquanto as duas
adiadas estiverem pendentes. Use [deploy-guard.sh](./deploy-guard.sh), que recusa o
comando nesse estado:

```bash
DATABASE_URL=... tools/pppoe/deploy-guard.sh   # exit 3 enquanto houver adiadas pendentes
```

Homologação em banco isolado: um `migrate deploy` sem guarda aplicou as duas proibidas;
o guard bloqueou. Ver [HOMOLOGACAO-MIGRATION.md](./HOMOLOGACAO-MIGRATION.md).

### 2.3 Comparação com a IMPLANTAR (executar antes de aplicar)

```bash
DATABASE_URL=... tools/pppoe/migration-autorizada.sh --check
```

Saída esperada:

- `== aplicadas na IMPLANTAR ==` — lista de `_prisma_migrations` (`rolled_back_at` nulo);
- `== pendencias ==` — nomes na pasta que **não** estão no banco. Se aparecer qualquer
  coisa além das três de PPPoE, **parar**: há outra migration pendente na release e ela
  não pode entrar nesta etapa;
- `APLICAVEL 20261212100000_pppoe_device_role` e `BLOQUEADA` para as duas de sessão/histórico.

O estado por operadora não pode ser presumido deste repositório — o `--check` é a
fonte da verdade e deve ser anexado ao registro da janela.

### 2.4 Procedimento que aplica SOMENTE a autorizada

```bash
# 2.4.1 conferir o estado (somente leitura)
DATABASE_URL=... tools/pppoe/migration-autorizada.sh --check

# 2.4.2 aplicar apenas a autorizada, em transação única
DATABASE_URL=... CONFIRM=20261212100000_pppoe_device_role \
  tools/pppoe/migration-autorizada.sh --apply
```

Mecanismo homologado em PostgreSQL 16 isolado (29 migrations de base + as 3 de PPPoE
pendentes): aplicação exclusiva, atomicidade, checksum idêntico ao do Prisma,
idempotência, falha parcial, reconhecimento pelo `migrate status` e rollback guardado.
Evidências em [HOMOLOGACAO-MIGRATION.md](./HOMOLOGACAO-MIGRATION.md).

O script:

1. recusa se `CONFIRM` não for exatamente o nome autorizado;
2. recusa se a autorizada já estiver aplicada;
3. recusa se qualquer migration proibida já constar como aplicada (estado inesperado);
4. executa `migration.sql` com `ON_ERROR_STOP=1` e `-1` (uma transação: DDL + registro);
5. registra em `_prisma_migrations` com o **SHA-256 do arquivo** (`gen_random_uuid()` no `id`);
6. verifica `to_regclass` das quatro tabelas e imprime o esperado.

Não altera ordem nem histórico: a linha nova é a única inserida, com
`applied_steps_count = 1`. Nenhuma outra migration é aplicada.

Verificação pós:

```bash
psql "$DATABASE_URL" -tAc "SELECT to_regclass('public.\"PppoeDeviceRoleAssignment\"'), to_regclass('public.\"PppoeDeviceRoleEvent\"'), to_regclass('public.\"PppoeSession\"'), to_regclass('public.\"PppoeOnlineSample\"')"
# esperado: tabelas de função preenchidas, PppoeSession e PppoeOnlineSample vazias (NULL)

psql "$DATABASE_URL" -tAc "SELECT migration_name, finished_at FROM _prisma_migrations WHERE migration_name LIKE '202612%' ORDER BY migration_name"
# esperado: só 20261212100000_pppoe_device_role com finished_at preenchido
```

As duas proibidas continuarão aparecendo como pendentes em `migrate status` — isso é
**correto** e será resolvido em janela própria.

---

### 2.5 Validação do guard (12/12/2026, PostgreSQL 16 isolado)

| Cenário | Resultado |
|---|---|
| Sem adiadas pendentes, com **drift** (migration aplicada fora da pasta) | exit 0, `migrate deploy` executado; o Prisma aplicou a pendente e ignorou a ausente — **não bloqueia migrations legítimas** |
| Adiada pendente | exit 3, `prisma` **não** é chamado |
| Adiada pendente + `ALLOW_DEFERRED_PPPOE=1` | exit 0, `migrate deploy` executado |
| `DATABASE_URL` só no `ENV_FILE`, com `?schema=public` | guard lê o arquivo, remove `?schema=` e o `psql` conecta; `--check` lista `PENDENTE`/`DRIFT`/`APLICAVEL`/`BLOQUEADA` corretamente |

Estado real: o banco tem 50 aplicadas; a **release** tem 50 pastas (pendentes 0, drift 0)
e o **repositório fonte** (`/opt/GMJ-NetVision`) tem 29 pastas (drift 21, pendentes 0).
Ou seja: um `migrate deploy` disparado a partir do repositório não aplicaria nada hoje —
o risco existe quando a árvore que contém as duas adiadas for atualizada.

## 3. Pré-checagens e backup

```bash
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

# 3.1 release/commit e serviços
sha256sum /opt/netvision-mcp/releases/<release>/dist/engineering-tools.js
systemctl is-active netvision-api netvision-mcp

# 3.2 estado das migrations (§2.3)
DATABASE_URL=... tools/pppoe/migration-autorizada.sh --check | tee /root/$STAMP-migrations.txt

# 3.2b guarda de deploy instalada e ativa (deve recusar)
DATABASE_URL=... tools/pppoe/deploy-guard.sh; echo "guard_exit=$?"   # esperado: 3

# 3.3 as duas tabelas proibidas NÃO podem existir antes da janela
psql "$DATABASE_URL" -tAc "SELECT to_regclass('public.\"PppoeSession\"'), to_regclass('public.\"PppoeOnlineSample\"')"

# 3.4 backup
pg_dump "$DATABASE_URL" --schema-only -t '"Device"' > /root/backup-$STAMP-device.sql
pg_dump "$DATABASE_URL" -t '_prisma_migrations'        > /root/backup-$STAMP-prisma-migrations.sql
cp /etc/netvision/mcp-gateway/gateway.json /root/backup-$STAMP-gateway.json
cp /etc/netvision-mcp/api.env              /root/backup-$STAMP-api.env 2>/dev/null || true
sha256sum /root/backup-$STAMP-* > /root/backup-$STAMP.sha256

psql "$DATABASE_URL" -tAc 'SELECT count(*) FROM "Device" WHERE "pppSupported" = true'
```

---

## 4. Configuração da API

A API **não** usa `/etc/netvision/api.env`: o `netvision-api.service` carrega 16
`EnvironmentFiles` e o primeiro é `/opt/GMJ-NetVision/.env` (o mesmo arquivo lido pelo
`netvision-mcp.service`). Hoje **nenhum** deles define `NETVISION_OPERATOR` ou
`PPPOE_*` — a API sobe, na prática, com `NETVISION_OPERATOR=UNKNOWN`.

Acrescentar em `/opt/GMJ-NetVision/.env` (com backup em §3.4):

```ini
NETVISION_OPERATOR=IMPLANTAR
PPPOE_SESSION_INVENTORY_ENABLED=false
PPPOE_HISTORY_ENABLED=false
PPPOE_ROLE_OPERATOR_CAN_CONFIRM=false
PPPOE_FRESHNESS_WINDOW_SECONDS=900
```

`PPPOE_JUNIPER_FRESHNESS_WINDOW_SECONDS` fica ausente (660 s padrão). Os 900 s de
Huawei/MikroTik cobrem a cadência real de ~6 min medida em §0.2; sem isso o resumo
ficaria indisponível na maior parte do ciclo com o coletor sadio.

```bash
systemctl restart netvision-api && curl -s http://127.0.0.1:3333/health
```

As flags `NETVISION_MCP_PPPOE_*` **não** entram neste arquivo: pertencem ao processo
do MCP e devem permanecer ausentes nesta etapa.

---

## 5. Confirmação das funções (após aprovação do inventário)

```bash
curl -s -X PUT -b cookies.txt -H 'content-type: application/json' \
  -d '{"role":"CONCENTRATOR","evidence":"aprovado por <nome> em <data>: termina PPPoE no POP X"}' \
  "http://127.0.0.1:3333/api/pppoe/devices/<hostId>/role"
```

- ADMIN permitido; OPERATOR só com `PPPOE_ROLE_OPERATOR_CAN_CONFIRM=true`; VIEWER **403**.
- O AION/MCP não alcança essa rota (módulo só faz `GET`).
- Cada chamada grava evento com `previousRole`, ator, justificativa e horário.

---

## 6. Verificação da API

```bash
curl -s -b cookies.txt "http://127.0.0.1:3333/api/pppoe/summary" | jq '{
  available, reason, current, role, totals,
  classification: {concentrators: .classification.concentrators,
                   other: .classification.other,
                   unknown: .classification.unknown}
}'
```

Aceite: `available=true` com ao menos um CONCENTRATOR fresco; `onlineTotal` só com
CONCENTRATOR válido e atual; `unknown` igual ao que falta confirmar; nenhuma leitura
velha apresentada como atual.

---

## 7. Publicação do MCP (somente `get_pppoe_summary`)

O MCP roda empacotado em `/opt/netvision-mcp/releases/<release>/dist/server.js`
(`ExecStart`/`WorkingDirectory` do `netvision-mcp.service`), atrás do filtro
`netvision-mcp-readonly` (127.0.0.1:3344/3345) configurado por
`MCP_GATEWAY_CONFIG=/etc/netvision/mcp-gateway/gateway.json`.

```bash
# 7.1 build do pacote e nova release (nunca sobrescrever a release em execução)
npm --prefix tools/mcp-netvision run build
scp -r tools/mcp-netvision/dist/* root@IMPLANTAR:/opt/netvision-mcp/releases/<nova-release>/dist/
sha256sum /opt/netvision-mcp/releases/<nova-release>/dist/engineering-tools.js

# 7.2 apontar ExecStart/WorkingDirectory para a nova release e reiniciar só o MCP
systemctl cat netvision-mcp            # conferir drop-ins antes de editar
systemctl daemon-reload && systemctl restart netvision-mcp
```

Allowlist: o `gateway.json` real tem os perfis `leitura` (8 ferramentas) e
`diagnostico` (33) e **nenhuma** ferramenta `pppoe`. Acrescentar `get_pppoe_summary`
apenas no perfil aprovado (recomendado: `leitura`) e reiniciar **somente**
`netvision-mcp-readonly`:

```bash
cp /etc/netvision/mcp-gateway/gateway.json /root/backup-$(date -u +%Y%m%dT%H%M%SZ)-gateway.json
# editar profiles.leitura += "get_pppoe_summary"
systemctl restart netvision-mcp-readonly

curl -s ... -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq -r '.result.tools[].name' | grep pppoe
# esperado: somente get_pppoe_summary
```

---

## 8. Rollback **sem perda de auditoria**

Rollback da aplicação ≠ exclusão das decisões operacionais.

### 8.1 Rollback de aplicação (padrão — preserva tudo)

| Passo | Ação |
|---|---|
| 1 | restaurar `gateway.json` do backup e `systemctl restart netvision-mcp-gateway` |
| 2 | reverter `engineering-tools.js` para o artefato anterior e `systemctl restart netvision-mcp` |
| 3 | remover `NETVISION_OPERATOR`/flags de PPPoE do env e `systemctl restart netvision-api` |

As tabelas `PppoeDeviceRoleAssignment` e `PppoeDeviceRoleEvent` **permanecem**, com
todos os dados e eventos. A release anterior convive com elas: o Prisma só consulta os
modelos que conhece, então tabelas extras são inertes.

### 8.2 Rollback de schema (somente se realmente necessário)

Permitido **apenas** com as duas tabelas vazias. O script aborta se houver qualquer
classificação ou evento:

```bash
# exportar a auditoria primeiro (obrigatório)
pg_dump "$DATABASE_URL" -t '"PppoeDeviceRoleAssignment"' -t '"PppoeDeviceRoleEvent"' \
  > /root/pppoe-auditoria-$(date -u +%Y%m%dT%H%M%SZ).sql
psql "$DATABASE_URL" -c 'COPY (SELECT * FROM "PppoeDeviceRoleEvent") TO STDOUT CSV HEADER' \
  > /root/pppoe-events.csv

# remoção guardada (recusa se houver linhas)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -v confirm=20261212100000_pppoe_device_role \
  -f tools/pppoe/rollback-funcao-pppoe.sql
```

Se as tabelas forem **preservadas** (caso normal), **não** remova a linha de
`_prisma_migrations`: no próximo `migrate deploy` ela impede uma recriação duplicada.
Se as tabelas forem removidas com sucesso (estavam vazias), remova também a linha:

```sql
DELETE FROM _prisma_migrations WHERE migration_name = '20261212100000_pppoe_device_role';
```

> A partir do momento em que existir **uma** classificação ou evento, o rollback de
> schema fica proibido por este procedimento — a única reversão é a de aplicação.

O rollback não toca `Device.pppOnline` nem a coleta SNMP: widget e poll de 60 s seguem
inalterados.

---

## 9. Sequência resumida

0. `tools/pppoe/empacotar-release.sh --base-server … --base-tools …` — overlay com o
   bundle da API e a ferramenta do MCP, **sem** a pasta de migrations (§0.5) e com
   `PARIDADE: OK` (§0.6). **Hoje sai FAIL (63 rotas e 3 tools): não publicar**
1. Inventário real + classificação aprovada (bloqueante)
2. `migration-autorizada.sh --check` + backup (§3)
3. `CONFIRM=... migration-autorizada.sh --apply` (só a autorizada) + `to_regclass`
4. Publicar a release: copiar para `/opt/netvision-auto-activate/releases/<nova-release>`
   e trocar `ExecStart`/`WorkingDirectory` do `netvision-api`
   (rollback imediato = voltar para `busca-global-c77c049dc5c5`)
5. Env da API (§4) + `systemctl restart netvision-api` + `/health`
6. Confirmar funções aprovadas (ADMIN)
7. Verificar `/api/pppoe/summary` com a janela de 900 s (§6)
8. Publicar o MCP (§7) e reiniciar `netvision-mcp` + `netvision-mcp-readonly`
9. Verificar `tools/list` (só `get_pppoe_summary`)
10. Registrar: aprovador, hashes, horários, saída do `--check`

---

## 10. Pendências separadas (não executar nesta etapa)

| ID | Pendência | Observação |
|---|---|---|
| PPPOE-AION-RBAC-01 | Substituir a credencial administrativa de bootstrap usada pelo AION por conta **VIEWER** dedicada | Criar usuário só-leitura, trocar apenas o arquivo de credencial do MCP e validar as 30 ferramentas de leitura; **não alterar credenciais nesta janela** |
| PPPOE-SESS-01 | Coletor real de sessões individuais (Huawei PPPoX, colunas de detalhe do Juniper, MikroTik PPP Active ou RADIUS Accounting) | `search_pppoe_sessions` continua indisponível |
| PPPOE-HIST-01 | Série temporal agregada + retenção | migrations `20261211130000_pppoe_online_samples` e flag, em janela própria |
| PPPOE-DEPLOY-GUARD-02 | `deploy/update.sh:122` e `deploy/install.sh:130` (e 14 cópias em `/opt/GMJ-NetVision-*`) chamam `prisma migrate deploy` sem o guard | PR com `deploy-guard.sh` antes do migrate; enquanto não entrar, a proteção é empírica (§0.4/§0.5) |
| PPPOE-DRIFT-01 | 21 migrations aplicadas na IMPLANTAR não existem no branch | reconciliar a linha de base antes de qualquer publicação que use `migrate deploy` |

## 11. Fora de escopo desta janela

- `search_pppoe_sessions` e `get_pppoe_history` (flags ausentes; API responde indisponível)
- migrations `20261211120000_pppoe_session_inventory` e `20261211130000_pppoe_online_samples`
- qualquer comando em equipamento, desconexão de sessão ou mudança de configuração de rede
