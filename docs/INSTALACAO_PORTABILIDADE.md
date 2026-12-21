# Instalação, atualização e portabilidade

**Objetivo:** permitir instalar o GMJ-NetVision em outro servidor, atualizar uma instalação existente e operar/recuperar o sistema usando apenas o repositório oficial e configurações seguras da instalação.

> Este documento descreve o **núcleo genérico**. Equipamentos, hostIds, IPs, comunidades SNMP, credenciais, marcas/ASNs e catálogos de uma operadora específica (como a IMPLANTAR) **não** são configurações obrigatórias para outras instalações. Use placeholders (`<...>`) em exemplos; nunca versionar `.env`, chaves, dumps ou segredos.

## 1. Requisitos e versões

- **Sistema**: Ubuntu/Linux com `systemd`, `nginx` e PostgreSQL 16+ já instalados/configurados (18.7 validado na IMPLANTAR; o instalador não instala pacotes do sistema nem cria o banco).
- **Node.js** ≥ 20 (Node 24 LTS testado), **npm** ≥ 10.
- **PostgreSQL 16+** (18.7 na IMPLANTAR); cliente `psql`/`pg_restore`/`pg_dump` para backup/verificação.
- **Aplicação**: monorepo npm workspaces (`apps/api`, `apps/web`, `packages/shared`, `packages/ui`, `apps/snapshot-renderer`, `tools/mcp-netvision`); Fastify 5 + Prisma 6 + Zod; Next.js 16/React 19; Vitest.
- **Serviços opcionais**: MCP principal/MCP-VSI dedicado, Fast Observer, retenção SNMP, snapshot renderer, previews — cada um tem unit/script próprio em `deploy/` e runbook específico; não são pré-requisito para o mapa/API/Web básicos.
- **Portas padrão**: API `127.0.0.1:3333`; Web `127.0.0.1:3000`; nginx HTTP `80` (HTTPS é configuração adicional por ambiente); MCP-VSI via socket Unix dedicado; MCP gateway atrás de proxy/porta interna conforme instalação.

## 2. Instalação limpa (servidor novo)

```bash
# 1. Clonar o repositório oficial no caminho de instalação
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision

# 2. Criar e editar o .env (o arquivo é ignorado pelo Git)
sudo install -m 600 .env.example .env
sudoedit .env

# 3. Instalar (npm ci, prisma generate, migrate deploy, build, systemd, nginx)
sudo bash deploy/install.sh
```

- O `.env` deve ficar fora do Git e com permissão restrita; `deploy/install.sh` valida pré-requisitos, dependências e arquivos de deploy.
- `install.sh` instala dependências (`npm ci`), gera o Prisma Client, aplica **somente migrations existentes** (`prisma migrate deploy`), compila os workspaces, instala units systemd e ativa o proxy nginx.
- **Nunca** executar `prisma migrate reset`, `db push --force-reset` ou `DROP` em instalação existente.
- O banco deve existir previamente; crie um banco vazio e um utilizador com permissões adequadas:

```sql
CREATE DATABASE netvision;
CREATE USER netvision_app WITH PASSWORD '<SENHA_FORTE>';
GRANT ALL PRIVILEGES ON DATABASE netvision TO netvision_app;
```

- Configure `DATABASE_URL` no `.env` com `postgresql://<usuario>:<senha>@<host>:5432/netvision?schema=public&connection_limit=10&pool_timeout=20` (o `connection_limit` evita esgotar conexões do PostgreSQL com múltiplos serviços).
- Gere `CREDENTIAL_ENCRYPTION_KEY` (32 bytes em base64) e guarde em secret manager/arquivo restrito; a API recusa salvar segredos sem essa chave:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

### 2.1 Build manual reproduzível

```bash
npm ci
npm run db:generate
npm run typecheck
npm run build
# empacotamento standalone, quando aplicável
bash deploy/package-standalone.sh
```

Build inclui API, shared, snapshot-renderer, Web e `tools/mcp-netvision`. Para o MCP isoladamente: `npm run build -w mcp-netvision` (ou `npm run build --workspace tools/mcp-netvision`). O Web consome `NEXT_PUBLIC_API_URL` em tempo de build; nunca coloque tokens/Zabbix/senhas em variáveis `NEXT_PUBLIC_*`.

## 3. Configuração do PostgreSQL e migrations

- Variável principal: `DATABASE_URL`.
- Aplicar migrations: `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma` (ou `npm run db:migrate -- --name <nome>` apenas em desenvolvimento para criar nova migration).
- Estado de referência: **56 migrations** (últimas: dashboards, seções, interfaces virtuais, `ifindex_bigint`, `snmp_host_lease`, `snmp_counter_integrity`); ver [`BANCO_DE_DADOS.md`](./BANCO_DE_DADOS.md).
- A migration `20261218120000_snmp_counter_integrity` é aditiva e foi aplicada na IMPLANTAR em 2026-12-18 18:47:11 UTC; instalações existentes devem aplicar backup verificado + `prisma migrate deploy` antes do binário que grava `counterWidth`/`counterSource`/`quarantinedAt`. A recuperação histórica (`snmp:recover`) permanece dry-run por padrão e exige aprovação para `--apply`.
- `ifIndex` é BIGINT; nunca reverter para INT4 após valores > INT4; down SQL de `20261217180000_ifindex_bigint` é guardado e só pode ser usado antes de qualquer valor alto, com backup/autorização.
- **Particionamento/retenção**: `InterfaceMetricSample` é particionada por dia; mantenha a manutenção de partições e o timer de retenção (`deploy/snmp-retention/`). No modelo atual `RETENTION_MAINTAIN_ARGS` vazio mantém descarte desligado; `--allow-drop` só com política aprovada e backup.
- **Backup**: ver seção 8; o banco de produção deve ter backup completo antes de qualquer migration/upgrade.

## 4. Configuração dos coletores

### 4.1 SNMP/SSH/coleta

- Cadastre hosts, credenciais (SNMP v2c/v3, SSH) e fontes na API/Web; os segredos são criptografados no banco (`CredentialVault`) e nunca retornam em leituras.
- Perfis de fabricante/modelo em `apps/api/src/infrastructure/snmp/profiles`: Huawei, Juniper, MikroTik e genérico. Para novo modelo, criar perfil com MIB oficial, OIDs candidatos, escala/faixa plausível e testes; não inventar OIDs.
- Descubra interfaces via SNMP IF-MIB; descoberta completa (`ifNumber` igual a ifIndex únicos + walks completos) libera reconciliação de ausências como `UNKNOWN`; descoberta parcial não reconcilia. Ver [`INVENTARIO_INTERFACES.md`](./INVENTARIO_INTERFACES.md).
- Coleta sequencial é o default. Para habilitar o coletor paralelo, configurar as flags da seção 5 **somente após autorização/janela**; manter allowlist explícita para pilotos e nunca ampliar automaticamente.
- Coleta PPPoE/PPP online já suporta contadores Huawei/MikroTik/Juniper (`SNMP_HUAWEI`, `SNMP_MIKROTIK`, `SNMP_JUNIPER`). Sessões individuais não são coletadas por padrão; `search_pppoe_sessions` permanece gated (`NETVISION_MCP_PPPOE_SESSIONS=1` só com coleta real comprovada e autorização).
- **SSH em MikroTik RouterOS** (vendor contendo `Mikrotik`, `RouterOS` ou `Routerboard`): o teste de conectividade usa o canal `exec` (`system identity print`) e o keepalive do `ssh2` fica desligado por padrão — o RouterOS ignora `keepalive@openssh.com` e o shell de canal cru não devolve prompt. Interfaces de MikroTik continuam vindo apenas do SNMP (não há descoberta de interfaces por SSH em RouterOS). Nada precisar ser alterado no equipamento; a correção é do lado do NetVision (incluída na release `ssh-mikrotik-340207dd` publicada na IMPLANTAR em 2026-12-21). Diagnóstico, limitações, checklist para outras operadoras e evidências da publicação em [`SSH_MIKROTIK_ROUTEROS.md`](./SSH_MIKROTIK_ROUTEROS.md) e [`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md).
- MCPs: principal em `tools/mcp-netvision` (inclui ferramentas de leitura, PPPoE summary, VSI); MCP-VSI dedicado tem units em `deploy/mcp-vsi/` e configuração de credencial/socket; não expor ferramentas administrativas no gateway de produção. Ver [`SEGURANCA.md`](./SEGURANCA.md).

### 4.1.1 Governador SNMP compartilhado entre API e Fast Observer

- Em instalações com **API (`root`) e Fast Observer (`DynamicUser`) em usuários distintos**, o orçamento compartilhado exige diretório e grupo comuns (validado na IMPLANTAR em 2026-12-18):
  1. criar grupo de sistema `netvision-snmp` (`groupadd --system netvision-snmp`);
  2. instalar `deploy/snmp-governor/netvision-snmp-budget.tmpfiles.conf` em `/etc/tmpfiles.d/` e executar `systemd-tmpfiles --create /etc/tmpfiles.d/netvision-snmp-budget.conf` (diretório `/run/netvision-snmp` `2770 root:netvision-snmp`);
  3. adicionar o arquivo de ambiente da API (`SNMP_RATE_LIMIT_BUDGET_FILE=/run/netvision-snmp/governor-budget.json`, `SNMP_RATE_LIMIT_BUDGET_REQUIRED=true`, `SNMP_RATE_LIMIT_BUDGET_FILE_MODE=0660`, limites explícitos) em `EnvironmentFile=` posterior;
  4. instalar `deploy/snmp-governor/netvision-fast-observer-snmp-governor.conf` em `/etc/systemd/system/netvision-fast-observer.service.d/zz-snmp-governor.conf` (`SupplementaryGroups=netvision-snmp`, `ReadWritePaths=/run/netvision-snmp`, mesmos limites);
  5. confirmar em `/proc/<pid>/environ` que API e observer têm as mesmas chaves e que `/run/netvision-snmp/governor-budget.json` é criado com `0660` no grupo comum.
- O governador é **fail-closed** por padrão quando há arquivo em produção (`budgetFileRequired=true`); falha de arquivo/trava/limites divergentes degrada `/ready` e impede a requisição SNMP, sem fallback local silencioso. Para desligar o compartilhamento (somente em teste/diagnóstico) usar `SNMP_RATE_LIMIT_BUDGET_REQUIRED=false` explicitamente.
- **Privilégios do Fast Observer (somente leitura):** o papel read-only usado em `MITIGATION_FAST_SOURCE_DATABASE_URL` precisa de `SELECT` em `Device`, `Interface`, `SnmpCredential`, `BgpMitigationProfile` e **`MitigationTrafficObservation`**. Sem o `SELECT` nesta última, o `ApiObservationMirrorReader` cai em `SOURCE_UNAVAILABLE` e o observer volta a fazer GETs SNMP duplicados com o Fast polling da API (validado e corrigido na IMPLANTAR em 18/12). Use o template `deploy/snmp-governor/50-fast-observer-read-grants.sql`, mantendo o papel sem escrita e com transação read-only.
- O Fast Observer pode ser empacotado pelo script canônico `deploy/build-fast-observer.mjs` (requer diretório `rc-<commit>/build` e `--mode OBSERVE`; gera `runtime/dist`, `node_modules` mínimos e `release.json` com hash). Ver [`PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md`](./PUBLICACAO_CORRECOES_SNMP_P0_P1_20261218.md).

### 4.2 Retenção SNMP

- Units/scripts em `deploy/snmp-retention/` (`netvision-snmp-retention.service`, `.timer`, `snmp-retention.sh`, `retention-release.sh`).
- Runbook completo: [`SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md`](./SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md); modelo: [`SNMP_RETENCAO_HISTORY_TRENDS.md`](./SNMP_RETENCAO_HISTORY_TRENDS.md).
- O modelo History+Trends prevê bruto recente + agregados horários para longo prazo; migração/cutover e `drop-legacy` exigem backup e autorização.
- **Separação de métricas (release `55d8cb3b…`):** a retenção/agregador e os leitores de GRÁFICOS usam `USABLE_TRAFFIC_SAMPLE_SQL` (tráfego com `quarantinedAt IS NULL`) para taxas/`sampleCount` e `USABLE_TRAFFIC_SAMPLE_BASE_SQL` (sem quarentena) para erros/descartes; taxas ficam nulas quando não há tráfego válido (sem zero artificial). O CLI de retenção é empacotado por `apps/api/tsup.config.ts` (`snmp-retention-main.cjs` + catálogo); instalar com `deploy/snmp-retention/retention-release.sh` (valida `health`/`plan`, normaliza scripts para LF e mantém `previous` para rollback). Não há configuração específica da IMPLANTAR nesse mecanismo — qualquer operadora usa as mesmas migrations/colunas e variáveis.

## 5. Variáveis de ambiente e feature flags

Use `.env.example` como base; os valores abaixo são os defaults seguros de código/exemplo (a produção pode sobrescrever por drop-in/EnvironmentFile, por operadora).

### 5.1 Núcleo

| Variável | Uso / default |
| --- | --- |
| `DEMO_MODE` | `true` no exemplo; `false` em produção real |
| `PORT` | `3333` |
| `DATABASE_URL` | conexão PostgreSQL; sem valor real em docs |
| `CREDENTIAL_ENCRYPTION_KEY` | chave AES-256-GCM (32 bytes base64); obrigatória para salvar segredos |
| `SESSION_TTL_DAYS` | `7` |
| `NEXT_PUBLIC_API_URL` | URL pública da API (build-time do Web) |
| `API_INTERNAL_URL` | `http://127.0.0.1:3333` |
| `ZABBIX_URL`, `ZABBIX_TOKEN`, `ZABBIX_AUTH_MODE` | integração opcional; `AUTH_FIELD` (Zabbix 6.0) ou `BEARER`; token nunca no frontend/Git |
| `OPTICAL_POLL_INTERVAL_SECONDS` | `300` (mínimo 60) |
| `MITIGATION_FAST_POLL_MODE` | `OFF` por padrão |
| `MITIGATION_AUTO_EXECUTION_ENABLED` | ausente/false = fail-closed; nunca habilitar sem autorização |
| `MITIGATION_AUTO_REMOVE_ENABLED` | `0`; AUTO REMOVE desabilitado |
| `MITIGATION_MANUAL_ALLOWED_PROFILE_IDS` | restringe escrita manual; obrigatório se `MITIGATION_LIVE_WRITE_ENABLED=true` |
| `NETVISION_N8N_ALLOWED_SOURCE_IPS` | opcional (defesa em profundidade; não autentica) |
| `NETVISION_MCP_PPPOE_SESSIONS` | ausente/`!=1`: não registra `search_pppoe_sessions` |
| `NETVISION_OPERATOR` / operadora da instalação | identificar a operadora desta instalação; nunca misturar inventários |

### 5.2 Coletor SNMP paralelo

| Variável | Default | Observação |
| --- | --- | --- |
| `SNMP_POLLING_ENABLED` | `false` | serviço de polling SNMP |
| `SNMP_POLL_INTERVAL_SECONDS` | `60` | tick mínimo |
| `SNMP_POLL_PARALLEL_ENABLED` | `false` | modo paralelo atrás de flag |
| `SNMP_POLL_HOST_CONCURRENCY` | `4` | 1–8 hosts simultâneos |
| `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` | `180` | cadência alvo |
| `SNMP_POLL_AUX_INTERVAL_SECONDS` | `360` | auxiliares |
| `SNMP_POLL_DISCOVERY_INTERVAL_SECONDS` | `3600` | descoberta |
| `SNMP_POLL_HOST_TIMEOUT_MS` | `90000` | timeout por tarefa |
| `SNMP_POLL_HOST_MAX_BACKOFF_MS` | `900000` | teto de backoff |
| `SNMP_POLL_HOST_MAX_FAILURES` | `3` | falhas antes do backoff máximo |
| `SNMP_POLL_JITTER_RATIO` | `0.01` | jitter residual determinístico por slot (poller limita a 0,05) |
| `SNMP_POLL_PRIORITY_HOST_IDS` | vazio | prioridade de hosts críticos |
| `SNMP_POLL_SEPARATE_DISCOVERY` | `true` | descoberta separada |
| `SNMP_POLL_DISCOVERY_CONCURRENCY` | `1` | concorrência da descoberta |
| `SNMP_POLL_SEPARATE_AUXILIARY` | `true` | tarefas auxiliares separadas |
| `SNMP_POLL_LEASE_ENABLED` | `true` | lease PostgreSQL |
| `SNMP_POLL_LEASE_TTL_SECONDS` | `60` | TTL do lease |
| `SNMP_POLL_LEASE_RETRY_SECONDS` | `5` | retry de lease |
| `SNMP_POLL_HOST_ALLOWLIST` | vazio (= todos) | usado para piloto; não ampliar automaticamente |
| `SNMP_POLL_SELECTIVE_ENABLED` | `false` | coleta seletiva por interface (perfis 60 s+); exige também `SNMP_POLL_PARALLEL_ENABLED=true` e migration `20261220120000_snmp_selective_collection`. Publicada na IMPLANTAR em 2026-12-21 (`selective.env` com `true`; piloto 15 interfaces/6 hosts); com a flag ativa, o poller normal limita tarefas longas a `SNMP_POLL_HOST_CONCURRENCY-1` vagas (reserva 1 vaga para POLL/seletivo) e adia auxiliares em hosts com grupo seletivo a vencer em 30 s (ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md)) |
| `SNMP_POLL_SELECTIVE_CONCURRENCY` | `2` | workers dedicados (1–4), sempre dentro do pool global `SNMP_POLL_HOST_CONCURRENCY` |
| `SNMP_POLL_SELECTIVE_MAX_INTERFACES` / `_PER_HOST` | `128` / `24` | tetos da instalação (nunca acima de 256 / 48) |
| `SNMP_POLL_SELECTIVE_MAX_REQUESTS_PER_SECOND` | `2` | orçamento de GET/s da coleta seletiva (máx. 4; validado ao salvar perfis) |
| `SNMP_POLL_SELECTIVE_INTERFACES_PER_REQUEST` | `4` | interfaces por GET (1–8; 6 OIDs por interface) |
| `SNMP_POLL_SELECTIVE_PLAN_REFRESH_SECONDS` | `60` | releitura do plano configuração → agendador |
| `SNMP_POLL_LEGACY_INTERVAL_SECONDS` | = `SNMP_POLL_TRAFFIC_INTERVAL_SECONDS` (180) | cadência explícita do coletor legado por host |
| `SNMP_RATE_LIMIT_ENABLED` | `true` (fora de teste) | governador global de requisições SNMP; `false` desliga |
| `SNMP_MAX_REQUESTS_PER_SECOND` / `SNMP_MAX_BURST` | `12` / `24` | taxa/rajada globais |
| `SNMP_MAX_IN_FLIGHT_GLOBAL` / `SNMP_MAX_IN_FLIGHT_PER_HOST` | `8` / `2` | concorrência em voo global e por host |
| `SNMP_BUDGET_POLL_PERCENT` / `_AUXILIARY_` / `_DISCOVERY_` / `_FAST_` | `45` / `20` / `10` / `25` | orçamento por categoria (normalizado, piso 1 %) |
| `SNMP_RATE_LIMIT_BUDGET_FILE` | `/run/netvision-snmp-request-budget.json` (prod) / `none` desliga; IMPLANTAR usa `/run/netvision-snmp/governor-budget.json` | bucket compartilhado entre API e Fast Observer |
| `SNMP_RATE_LIMIT_BUDGET_REQUIRED` | `true` com arquivo em produção | falha fechada sem fallback local se o arquivo estiver indisponível/corrompido |
| `SNMP_RATE_LIMIT_BUDGET_FILE_MODE` | `0600` (use `0660` com grupo comum) | permissão do arquivo compartilhado |
| `SNMP_RATE_LIMIT_RESERVATION_TTL_MS` | `30000` (5 s–600 s) | expiração de reservas de processos encerrados |
| `MITIGATION_FAST_OBSERVER_MIRROR_ENABLED` | `true` | observer reutiliza observação fresca da API sem duplicar SNMP |
| `MITIGATION_FAST_OBSERVER_MIRROR_MAX_AGE_MS` | `20000` | idade máxima da amostra espelhada (1–120 s) |

Detalhes de segurança, lease/fencing e resultados: [`COLETORES_SNMP.md`](./COLETORES_SNMP.md).

- **Portabilidade do coletor paralelo (confirmada em 18/12/2026):** `ParallelSnmpPoller`, `SnmpHostLease`, fencing/cancelamento e flag `SNMP_POLL_PARALLEL_ENABLED` (default `false`) estão no código oficial (`apps/api/src/infrastructure/snmp/`, `config.ts`, migration `20261217193000_snmp_host_lease`); a operação não depende de scripts, diretórios de laboratório ou caminhos pessoais. Cada operadora configura sua própria allowlist/concorrência/cadência por `.env`/drop-in, sem compartilhar inventário; `SNMP_POLL_HOST_ALLOWLIST` vazio no código.
- **Estado na IMPLANTAR (evidência operacional, não obrigatório para outras instalações):** **allowlist de 18 hosts (Lotes 1–4)**, todos homologados com GO em janelas de 60 min (p95 por host ≤210,43 s; 24 h adicionais com 16 hosts com p95 ≤193,55 s); release API ativa `snmp-selective-41b1cdd1` (coleta seletiva por interface + agendador determinístico por slot, jitter residual 1 % via `SNMP_POLL_JITTER_RATIO=0.01` + SSH MikroTik + correção Vlanif; ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md)); `BHE-VTA-6730-MPLS-02` fora (preexistente); coleta seletiva de 60 s **publicada e homologada** com piloto de 15 interfaces em 6 hosts (ver [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md)); rollback `/opt/netvision-auto-activate/rollback/snmp-selective-41b1cdd1/README-rollback.txt`; rollback por lote em `/opt/netvision-auto-activate/rollback/snmp-expansion-20261218/rollback-batch.sh` com snapshots `pilot.env.batch0..4`; rollback da release em `/opt/netvision-auto-activate/rollback/snmp-scheduler-0d5c5744/README-rollback.txt`. Após restart/rollback da API, validar e reiniciar explicitamente Fast Observer, MCP, MCP-VSI e MCP read-only (ver §6). Detalhes em [`OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md`](./OTIMIZACAO_AGENDAMENTO_SNMP_20261218.md).
- **Coleta seletiva de 60 s (publicada e homologada na IMPLANTAR em 2026-12-21; flag default do código `false`; na IMPLANTAR `SNMP_POLL_SELECTIVE_ENABLED=true` em `/etc/netvision-snmp-pilot/selective.env` com piloto de 15 interfaces/6 hosts a 60 s):** perfis 60/120/180/300/600 s e personalizados por interface/equipamento/instalação, GET direcionado sem WALK, ownership único do tráfego, agendador com grade determinística e governador compartilhado. Cada operadora configura seus próprios perfis pela área Web **Coleta SNMP** ou por `/api/snmp/collection/*` (nada específico da IMPLANTAR no código); a migration aditiva é `20261220120000_snmp_selective_collection`. Detalhes, limites, estimativa de carga/armazenamento e plano de publicação em [`COLETA_SELETIVA_SNMP.md`](./COLETA_SELETIVA_SNMP.md). A proposta original em [`PROPOSTA_COLETA_SELETIVA_60S.md`](./PROPOSTA_COLETA_SELETIVA_60S.md) permanece como histórico.

### 5.3 AION/HERMES (opcional, por operadora)

O AION não é necessário para o núcleo. Quando configurado para integração com HERMES:

| Variável | Uso |
| --- | --- |
| `AION_CHARTS_PROVIDER` | `gmj-aion` (produção); `disabled` sem config |
| `AION_CHARTS_GMJ_AION_URL` | URL do endpoint do HERMES pelo túnel privado (ex.: `http://10.253.100.1:8643` em laboratório/WireGuard) |
| `AION_CHARTS_GMJ_AION_KEY_FILE` | arquivo do token Bearer de serviço (fora do repositório, `0600`) |
| `AION_CHARTS_GMJ_AION_HMAC_KEY_FILE` | arquivo JSON `{keyId, secret}` do HMAC (arquivo distinto, `0600`) |
| `AION_CHARTS_ALLOWED_USERS` | allowlist obrigatória com provedor `gmj-aion` (apenas ADMIN autorizado) |
| `AION_CHARTS_DATA_DIR` | diretório de dados do governador/ledger/kill switch (fora do release) |
| `AION_CHARTS_KILL_SWITCH_FILE` | arquivo de kill switch verificado antes de cada volta |
| `AION_CHARTS_MAX_OUTPUT_TOKENS`, `_MODEL_TIMEOUT_MS`, `_TURN_TIMEOUT_MS` | limites (defaults do código; G07-C2: 900 s/300 s no envelope operacional) |
| `NEXT_PUBLIC_AION_CHARTS_UI` | `true` no build Web para habilitar “Criar com AION” (default `false`) |

- O worker/broker/relay/proxy HERMES, WireGuard, volumes SQLite, skill `netvision-graficos` e credencial de modelo ficam no lado HERMES e são operados por `ops.sh` (build/install/status/window/pause/rollback). Não copiar segredos do HERMES para o NetVision.
- Gate inicia **pausado**; `AION_ALLOW_CONTINUOUS=0`; ativação/janela real exige autorização específica. Detalhes completos em [`AION_HERMES.md`](./AION_HERMES.md).

## 6. systemd e nginx

- Units de referência em `deploy/`: `netvision-api.service`, `netvision-web.service`, `netvision-web-preview.service`, `netvision-fast-observer.service`; MCP-VSI em `deploy/mcp-vsi/` (`netvision-mcp-vsi.service` e `.socket`); retenção em `deploy/snmp-retention/`.
- A API/Web são serviços systemd com `EnvironmentFile` apontando para o `.env` da instalação; em produção podem ser usados drop-ins versionados para releases e flags (não editar unidades diretamente sem registrar).
- **Dependências importantes**: `netvision-mcp` tem `Requires=netvision-api` e `netvision-mcp-vsi.socket` tem `PartOf=netvision-api`. Após qualquer `restart/stop` da API, validar e reiniciar explicitamente `netvision-fast-observer`, `netvision-mcp`, `netvision-mcp-vsi.socket`, `netvision-mcp-vsi`, `netvision-mcp-readonly` quando aplicável.
- **Precedência de ambiente:** `EnvironmentFile=` sobrepõe `Environment=` de unidades e drop-ins; entre vários `EnvironmentFile=`, o último vence. Para sobrescrever uma flag por drop-in, usar `EnvironmentFile=` posterior ou o arquivo autoritativo; conferir `systemctl show -p Environment -p EnvironmentFiles` e `/proc/<pid>/environ` (somente chaves, sem segredos). Ver [`CONFIGURACAO_SYSTEMD_ENV.md`](./CONFIGURACAO_SYSTEMD_ENV.md).
- **Readiness:** após o deploy das correções P0/P1, validar `GET /ready` (200 `ready`/`degraded`, 503 se DB indisponível) além de `GET /health` (liveness); `DEGRADED` mantém automações fail-closed.
- **nginx** (`deploy/nginx.conf`): `/api/` e `/health` → `127.0.0.1:3333`; `/media/` → API (snapshot assinado); `/` → `127.0.0.1:3000` com upgrade WebSocket. Rotas longas (AION) exigem timeouts específicos (G07-C2: 960 s) e backup do site antes de alterar.
- Firewall/TLS: ver `deploy/security/` e [`SEGURANCA.md`](./SEGURANCA.md); não expor portas internas (`3333`, `3000`, MCPs/sockets) diretamente.

## 7. Atualização de instalação existente

```bash
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

- `update.sh` verifica o estado do Git e **aborta se houver alterações locais não commitadas**; usa apenas `git pull --ff-only`; não executa `git reset --hard`; não remove arquivos locais; não altera `.env`.
- Em seguida: instala dependências, gera Prisma Client, aplica migrations existentes, recompila, para o Web, reinicia API, valida `/health` e reinicia o Web.
- Em instalações com releases/drop-ins (como a IMPLANTAR), o procedimento é: backup → preflight → instalar release versionada → publicar drop-in → validar serviços/dados → manter rollback de aplicação. Não usar `update.sh` para pular etapas de backup/janela.
- Após atualizar, revalidar: API `/health`, `/ready`, Web, MCP/MCP-VSI, Fast Observer, PostgreSQL, migrations aplicadas, amostras recentes, dashboards/interfaces virtuais, ausência de erros level ≥ 50.
- **Publicação com release versionada + drop-ins (padrão da IMPLANTAR):** o procedimento é genérico e portável — instalar a release em diretório próprio (`/opt/netvision-auto-activate/releases/<nome>/`, preservando a anterior), publicar drop-in `EnvironmentFile=` posterior apontando para a release, `daemon-reload`, reiniciar `netvision-api`, aguardar `/ready` `ready`, reiniciar/validar explicitamente Fast Observer, MCP, MCP-VSI (`reset-failed` se necessário) e MCP-readonly, e manter o rollback de aplicação. A release `snmp-metric-separation-55d8cb3b` inclui a separação de métricas de tráfego × erros/descartes; a release `snmp-counter-integrity-c71fd0e1` (anterior) foi preservada para rollback; a release `snmp-scheduler-0d5c5744` (agendamento determinístico por slot, sem migration) é a ativa desde 2026-12-18 23:35 UTC e mantém as anteriores. Em caso de reinstalação de drop-ins, usar backup próprio por instalação e nunca copiar IDs/credenciais da IMPLANTAR.
- **Recuperação histórica em outra instalação:** o script `snmp:recover` é dry-run por padrão; quando houver incidente equivalente, exige backup direcionado verificado, migration `20261218120000_snmp_counter_integrity`, `--apply` apenas com aprovação específica e validação pós-apply (0 buckets de erros/descartes alterados, originais preservados em `InterfaceMetricHourlyBackup`, idempotência comprovada). A execução na IMPLANTAR está em [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md) §4; o mecanismo não contém hostnames/IPs/IDs de operadora.

## 8. Backup e recuperação

- **Antes de qualquer upgrade/migration/publicação**: `pg_dump -Fc`, `.sha256`, manifesto, `pg_restore --list`, backup dos drop-ins/units/releases; confirmar espaço livre suficiente (dump + WAL + índices + operação simultânea).
- **Restauração**: parar serviços que escrevem, confirmar integridade do dump, preservar o banco atual com dump próprio, restaurar (`pg_restore --clean --if-exists --no-owner ...`) e subir release compatível; validar migrations/health/serviços/dados.
- **Não armazenar dumps/backups de produção no Git**; manter em `/var/backups/netvision` ou storage seguro com retenção aprovada.
- **Rollback de aplicação**: preferir troca de release/drop-in mantendo schema aditivo; nunca fazer down destrutivo de BIGINT após valores > INT4 nem `DROP` de tabelas de dashboards/virtuais sem backup e autorização específica.
- **Rollback de recuperação histórica:** manter `InterfaceMetricHourlyBackup` e os CSVs de backup; para reverter um apply autorizado, restaurar os buckets a partir do backup e limpar `quarantinedAt`/`quarantineReason` somente das linhas aprovadas — sem `DROP` e sem apagar histórico. O procedimento é genérico por instalação.
- **Recuperação de queries/partições**: seguir [`SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md`](./SNMP_RETENCAO_RUNBOOK_IMPLANTACAO.md); não usar `VACUUM FULL`.
- **Recuperação histórica SNMP:** `npm run snmp:recover --workspace @gmj/api -- --json --installation <OPERADORA> --operator <OPERADORA>` é dry-run read-only por padrão; `--apply` exige migration `20261218120000_snmp_counter_integrity` aplicada, backup verificado e aprovação. Ver [`RECUPERACAO_HISTORICA_SNMP_20261218.md`](./RECUPERACAO_HISTORICA_SNMP_20261218.md).

## 9. Verificação pós-instalação (checklist)

1. `systemctl is-active` para `postgresql`, `netvision-api`, `netvision-web` e units MCP/Fast/retention aplicáveis; `NRestarts=0`.
2. `curl -fsS http://127.0.0.1:3333/health` = 200; Web/nginx = 200; MCP/MCP-VSI saudáveis quando instalados.
3. `npx prisma migrate status --schema apps/api/prisma/schema.prisma` sem pendências; contagem de migrations compatível com a release.
4. Login ADMIN; RBAC/isolamento de operadora; criar um host de teste/real; verificar fontes (Zabbix/SNMP/SSH) e credenciais mascaradas.
5. Executar uma coleta SNMP manual/somente leitura e confirmar interfaces, amostras recentes, zero real × ausência de dados e perfis.
6. Verificar GRÁFICOS: catálogo de métricas, dashboard de catálogo, query de tráfego, período/refresh, comparação 24 h e (se houver) interfaces virtuais/backfill.
7. Verificar MCP: ferramentas expostas somente leitura, `get_pppoe_summary` (quando houver dados), `search_pppoe_sessions` ausente/indisponível sem coleta comprovada; ferramentas administrativas bloqueadas no gateway.
8. Verificar ausência de erros `level >= 50` nos logs da API e de segredos em logs/respostas.
9. Registrar versão/release, hashes dos artefatos, backups e resultado do checklist.

## 10. Separação núcleo × operadora

- **Núcleo compartilhado**: código, schema genérico, catálogo de métricas, perfis SNMP genéricos, motor de gráficos, RBAC, segurança, scripts de deploy. Não contém hostnames/IDs/IPs/credenciais obrigatórias da IMPLANTAR.
- **Configuração da operadora**: `.env`/drop-ins, banco/credenciais, hosts e fontes, catálogos declarativos por operadora (ex.: `apps/web/src/components/uplinks/catalogs/<operadora>.ts`), allowlists, feature flags e janelas de ativação.
- **Documentação**: exemplos usam placeholders; evidências históricas podem citar a IMPLANTAR, mas não são pré-requisito de instalação. Ao criar nova instalação, siga apenas este guia e os runbooks genéricos.

## 11. Publicacao em duas operadoras — IMPLANTAR (referencia) → ITOP

- **Mesmo codigo-fonte oficial**: publicar somente artefatos de build do commit aprovado (`apps/api` via `tsup`, `tools/mcp-netvision` via `tsc` + `copy-assets.cjs`, que ja produz as 65 tools sem patch manual). Nao usar fork nem patch em `server.js`.
- **Checklist obrigatorio antes de publicar em outra operadora (somente leitura):** versao ativa de API/Web/MCP e hashes; `tools/list` real e contrato por tool; `vendor`/`model`/`firmware` dos equipamentos (usar `Device` + `DeviceMetricSample.sysDescr/sysObjectId`; resolvedor em `apps/api/src/infrastructure/ssh/device-identity-resolver.ts`); `prisma migrate status` e compatibilidade de schema; funcionalidades especificas da instalacao; conta de servico do MCP e papel; `gateway.json` local; backup e rollback **independentes**.
- **Isolamento:** nunca replicar IDs de hosts, IPs, credenciais, `.env`, `gateway.json`, allowlists ou contas da IMPLANTAR. Cada operadora tem banco, backups e rollback proprios.
- **Homologacao propria:** repetir a matriz de 17 operacoes por fabricante/firmware real da operadora, testes negativos via MCP (incluindo `command` extra rejeitado) e impacto operacional (SNMP paralelo, coleta seletiva, governador, Fast Observer, interfaces virtuais, dashboards).
- **Fora de escopo:** VNT e SPEEDYWAY nao sao alteradas nesta linha; AION/HERMES nao e alterado.
- Procedimento e gates completos: [`PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md`](./PLANO_IMPLANTACAO_IMPLANTAR_ITOP.md). Catalogo de tools: [`CATALOGO_MCP_NETVISION.md`](./CATALOGO_MCP_NETVISION.md). Compatibilidade: [`COMPATIBILIDADE_SSH_FABRICANTES.md`](./COMPATIBILIDADE_SSH_FABRICANTES.md). Execucao: publicacao consolidada + gateway v4 na IMPLANTAR em [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md); diagnostico ITOP em [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md) e plano da ITOP em [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) (Gate G3 pendente).
- No item 7 do checklist §9, ler "ferramentas expostas somente leitura" como o conjunto consolidado de **65 tools**, com `ssh_read_host` presente somente se o perfil/gateway local autorizar (na IMPLANTAR, gateway v4: `hermes-implantar` = `diagnostico+ssh_readonly` = 35 tools; fonte do gateway em `tools/mcp-gateway/`).
- **Cuidados especificos da ITOP (diagnostico 2026-12-21):** reconciliar migrations antes de publicar (`localAs` duplicado entre migration ITOP `20261022000000` e a consolidada `20261117000000`; feature ITOP `BGP_TRANSIT`/`discoverySource` precisa entrar no repo oficial); `gateway.json` e `0640 root:netvision-mcp-gw` (editar com root); a conta atual do MCP e `aion-svc` (VIEWER — nao serve para `ssh_read_host`); backup recente precisa ser criado; modelos S6730S V200R019, NE40E-M2K-B V800R021 e NE8000 M4 V800R023 exigem homologacao real antes de expor SSH; CCR1072 permanece com SSH desligado.
