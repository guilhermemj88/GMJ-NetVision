# Performance de `/api/hosts` — include aninhado de `DeviceMetricSample`

**Escopo:** `PrismaHostRepository.listHosts()` e `PrismaHostRepository.getHost()` da API (`apps/api`).
**Operadoras afetadas:** IMPLANTAR, SPEEDYWAY e VNT (a VNT foi corrigida e publicada na F31).
**Data:** 2026-12-14 (F34 — preparação dos candidatos de IMPLANTAR e SPEEDYWAY).
**Estado:** VNT publicada; IMPLANTAR e SPEEDYWAY com fonte reconstruída, patch aplicado, bundle candidato e paridade
validados — **não publicados**.

---

## 1. Resumo

`listHosts()` e `getHost()` pediam ao Prisma a última amostra de cada equipamento com um `include` aninhado
(`metricSamples: { orderBy: { timestamp: 'desc' }, take: 1, select: { sysName: true } }`). Nesse formato o
Prisma **não** empurra o `take` para o SQL: ele lê **todas** as amostras de todos os equipamentos, ordena por
`timestamp`, devolve tudo para o Node e só então descarta — mantendo uma linha por equipamento para preencher
`detectedHostname`.

O resultado é uma leitura em ordem de grandeza de milhões de linhas por chamada de `GET /api/hosts`
(669 164 na IMPLANTAR, 548 229 na SPEEDYWAY, 1 476 544 na VNT) com external merge sort em disco
(`work_mem = 4 MB`) e hidratação desnecessária no processo Node.

A correção troca o include por uma consulta única com `JOIN LATERAL … ORDER BY timestamp DESC LIMIT 1`,
que usa o índice já existente `DeviceMetricSample_deviceId_timestamp_idx (deviceId, timestamp)` — **sem migration**.

---

## 2. Sintoma

- `GET /api/hosts` lentíssimo, com latência proporcional ao histórico acumulado em `DeviceMetricSample`.
- `GET /api/hosts/:id` e `GET /api/hosts/:id/interfaces` herdam o mesmo custo (usam `getHost()`).
- Picos de CPU e RSS na API, swap em uso, conexões PostgreSQL acumuladas.
- `get_pppoe_online` (MCP), que lê `GET /api/hosts`, fica lento na mesma proporção.

Números medidos em produção (somente leitura, 2026-12-14):

| Operadora | `GET /api/hosts` | `DeviceMetricSample` | Tamanho | Equip. / interfaces | Payload |
|---|---|---|---|---|---|
| VNT — antes da correção | 15,2–18,9 s (pior caso 135,2 s) | 1 476 544 linhas | ~700 MB | 11 / 13 012 | 12,4 MB |
| VNT — depois (F31) | **p50 1 434,8 ms · p95 1 843,2 ms** | 1 477 092 linhas | — | 11 / 13 012 | 12,4 MB |
| IMPLANTAR | **17,7–26,9 s** (5 amostras, média 20,9 s) | 669 164 linhas | 333 MB | 22 / 3 023 | 3,18 MB |
| SPEEDYWAY | 2,29–2,70 s (5 amostras, média 2,53 s) | 548 229 linhas | 244 MB | 10 / 2 234 | 2,21 MB |

---

## 3. Causa raiz

### 3.1 Código (antes)

```ts
// apps/api/src/infrastructure/persistence/prisma-host-repository.ts
const devices = await this.prisma.device.findMany({
  include: {
    interfaces: { orderBy: { ifIndex: 'asc' } },
    metricSamples: { orderBy: { timestamp: 'desc' }, take: 1, select: { sysName: true } },
    mapNodes: { select: { mapId: true } },
    sourceHealth: true,
  },
  orderBy: { hostname: 'asc' },
});
```

`toHostRecord()` consome apenas o primeiro elemento:

```ts
detectedHostname: device.metricSamples[0]?.sysName ?? null,
```

### 3.2 SQL realmente gerado

Capturado em `pg_stat_activity` durante `GET /api/hosts` (idêntico nas três operadoras; exemplo com 22 ids):

```sql
SELECT "public"."DeviceMetricSample"."id",
       "public"."DeviceMetricSample"."sysName",
       "public"."DeviceMetricSample"."deviceId"
FROM "public"."DeviceMetricSample"
WHERE "public"."DeviceMetricSample"."deviceId" IN ($1, $2, ..., $22)
ORDER BY "public"."DeviceMetricSample"."timestamp" DESC
OFFSET $23
```

Não há `LIMIT`: o `take: 1` do include vira um `OFFSET` e o filtro "primeira linha por equipamento" é feito
**em memória**, no cliente Prisma (join em memória porque o `include` combina várias relações no mesmo `findMany`).

### 3.3 Plano e custo no PostgreSQL

| Operadora | `EXPLAIN ANALYZE` do include | Sort | Seq Scan |
|---|---|---|---|
| VNT (antes) | 15,9 s (tempo de banco) | external merge **137 MB** | 1,48 M linhas |
| IMPLANTAR | **1 658 ms** (planejamento 3,6 ms) | external merge **60 184 kB**; `temp read 15 041`, `written 15 061` | 669 165 linhas; `shared read 29 596` |
| SPEEDYWAY | **292 ms** | external merge **46 664 kB**; `temp read 11 655`, `written 11 670` | 548 251 linhas; `shared read 20 768` |

Parâmetros iguais nas três: `work_mem = 4 MB`, `shared_buffers = 160 MB`, `jit = on`, PostgreSQL 16/18.

Sob carga concorrente a query do include foi observada em **4,5–4,7 s** na IMPLANTAR e ~0,3 s na SPEEDYWAY.
O restante do tempo de `/api/hosts` na IMPLANTAR vem de outra consulta (`loadLatestMetrics`, LATERAL sobre as
3 023 interfaces, observada em 7,49 s sob concorrência) e da hidratação/serialização no Node.

### 3.4 Por que os números diferem entre operadoras

Mesmo plano e mesmo `work_mem`; a diferença é volume + hardware + concorrência:

- IMPLANTAR: 669 k linhas, 4 CPUs, swap em uso (1,2 GB), `loadLatestMetrics` sobre 3 023 interfaces;
- SPEEDYWAY: 548 k linhas, 8 CPUs, IO mais rápido;
- VNT: 1,48 M linhas e 13 012 interfaces — por isso era a mais visível (pior caso 135 s).

---

## 4. A correção

### 4.1 Novo método

```ts
private async loadLatestDeviceSysNames(deviceIds: string[]): Promise<Map<string, string | null>> {
  if (!deviceIds.length) return new Map();
  const rows = await this.prisma.$queryRaw<Array<{ deviceId: string; sysName: string | null }>>(Prisma.sql`
    SELECT
      d."id" AS "deviceId",
      s."sysName" AS "sysName"
    FROM "Device" d
    JOIN LATERAL (
      SELECT m."sysName"
      FROM "DeviceMetricSample" m
      WHERE m."deviceId" = d."id"
      ORDER BY m."timestamp" DESC
      LIMIT 1
    ) s ON TRUE
    WHERE d."id" IN (${Prisma.join(deviceIds)})
  `);
  return new Map(rows.map((row) => [row.deviceId, row.sysName]));
}
```

### 4.2 `listHosts()` / `getHost()`

- remove-se a linha `metricSamples: { orderBy: { timestamp: 'desc' }, take: 1, select: { sysName: true } },` do `include`;
- depois de `loadLatestMetrics(...)`:

```ts
const latestSysNames = await this.loadLatestDeviceSysNames(devices.map((device) => device.id));
// getHost():  this.loadLatestDeviceSysNames([device.id])
```

- no objeto entregue a `toHostRecord()`:

```ts
metricSamples: latestSysNames.has(device.id) ? [{ sysName: latestSysNames.get(device.id)! }] : [],
```

### 4.3 Contrato preservado (`detectedHostname`)

`detectedHostname = device.metricSamples[0]?.sysName ?? null` continua idêntico:

| Caso | Antes (include) | Depois (LATERAL) |
|---|---|---|
| equipamento com amostras | `[{ sysName: X }]` → `X` | `[{ sysName: X }]` → `X` |
| equipamento sem nenhuma amostra | `[]` → `null` | `[]` → `null` |
| última amostra com `sysName` nulo | `[{ sysName: null }]` → `null` | `[{ sysName: null }]` → `null` |

Empate de `timestamp` resolve do mesmo jeito (ambos `ORDER BY timestamp DESC` sem critério secundário).
O restante de `HostRecord` (interfaces, `metricSamples` por interface via `loadLatestMetrics`, `mapIds`, `ppp*`) não muda.

### 4.4 Sem migration

O índice `DeviceMetricSample_deviceId_timestamp_idx ("deviceId", "timestamp")` já existe nas três operadoras;
o LATERAL faz um *index scan* por equipamento e lê no máximo uma linha. Custo medido no laboratório da VNT: **0,63 ms**.

### 4.5 Alternativa descartada — `DISTINCT ON (deviceId)`

Medida nos dados reais da VNT: **3 347 ms** (Seq Scan + sort externo de 44 MB) contra 0,63 ms do LATERAL. Rejeitada.

---

## 5. Resultado na VNT (F31 — publicada e homologada)

Pacote `deploy/vnt/vnt-hosts-perf-1feab410/` (commit `e19a5f16`), bundle `1feab410ae00882d…`.

| Métrica | Antes | Depois |
|---|---|---|
| `/api/hosts` p50 | 18,9 s (média de 3) | **1 434,8 ms** (12 amostras; smoke 1 266,3 ms) |
| `/api/hosts` p95 | 135,2 s (pior) | **1 843,2 ms** (smoke 1 404,7 ms) |
| RSS da API | 4 064 668 kB (3,88 GiB) | 1 568 872 kB em carga (pico `VmHWM` 2 008 412 kB) |
| Swap do processo | 62 MB | **0 kB** |
| CPU | 47,3 % | 35,2 % de 1 core |
| Conexões PostgreSQL | 56 / 100 | **32** (31 idle + 1 active) |
| Rotas `/api` | 142 | 142 (conjunto idêntico) |
| Ferramentas MCP | 33 | 33 (`get_pppoe_online` presente) |
| `get_pppoe_online` | — | 9 541 online, 6 equipamentos, dados frescos |

Validado em produção por estrutura/semântica/invariantes (não por sha do corpo, que muda a cada coleta SNMP).
A equivalência byte a byte foi provada em laboratório com dados congelados (sha256 `de47d878…` idêntico antes/depois).

---

## 6. Reconstrução da fonte e builds (F34 — IMPLANTAR e SPEEDYWAY)

O método usado na VNT (F30) foi repetido: reconstruir a fonte exata do bundle ativo e provar com um **rebuild de controle**.

| | IMPLANTAR | SPEEDYWAY |
|---|---|---|
| Release ativa | `graficos-429bf781` | `speedway-busca-global-620fff7bfca7` |
| `SOURCE_SHA` | `429bf7814d47b886c0cd6f0af0ce707f59f74bc4` (commit) | `speedway-lifecycle-c048b93e9a76` (hash de release, não é commit) |
| Fonte | commit `429bf781` (o sourcemap tem 337/337 arquivos iguais ao commit) | `sourcesContent` do sourcemap (188 módulos) |
| Bundle ativo | 3 081 688 B — `ee7ebe97c5e5ed9fbfd52d10af05a7f6e45a67e05bfa51ad1c13bcde21040bce` | 1 801 964 B — `620fff7bfca76cc1c44e3e4fa8674f6eab05ab69f60561cea65bc784949127d5` |
| **Rebuild de controle** | **byte-idêntico** (`ee7ebe97…`) | **byte-idêntico** (`620fff7b…`) |
| Arquivo alterado | `prisma-host-repository.ts` 59 023 → 60 516 B | 57 194 → 58 719 B (arquivo original em CRLF) |
| Candidato | 3 083 125 B — `8d26137d56db9062ed58482942793e2b4fd93fa3ebdbb70c25583fd1329d5fef` | 1 803 401 B — `ab9a401c9164c4bdc33ed68ed1f4b36cf90a695a39bb8391799143591457ec71` |
| Delta | +1 437 B | +1 437 B |
| Diff do bundle vs ativo | 7 hunks, todos dentro de `PrismaHostRepository` | 7 hunks, todos dentro de `PrismaHostRepository` |
| Rotas `/api` (conjunto) | 196 = 196, idêntico | 142 = 142, idêntico |

### 6.1 Duas armadilhas do rebuild (para reproduzir)

1. `apps/api/src/generated/prisma/package.json` precisa existir no build (o gerador Prisma grava um `package.json`
   **sem** campo `type`; é isso que faz o esbuild tratar `index.js`/`runtime/library.js` como CommonJS). Sem ele, o
   esbuild usa `"type": "module"` de `apps/api/package.json` e o bundle muda de formato.
2. O `tsconfig.base.json` (`"target": "ES2022"`) precisa estar no build; sem ele o tsup rebaixa *optional chaining*
   e o bundle cresce ~36 kB.

### 6.2 Testes de paridade já executados (F34)

- Conjunto de rotas `/api` extraído dos bundles: idêntico produção × candidato nas duas operadoras.
- IMPLANTAR preserva as três rotas de GRÁFICOS: `GET /api/charts/v1/catalog`, `POST /api/charts/v1/query`,
  `GET /api/charts/v1/variables/:kind`.
- `git apply --check` dos patches: OK; aplicar o patch à fonte reconstruída reproduz exatamente o arquivo corrigido.
- Bancos sintéticos de laboratório criados no formato de cada operadora (22 dev/3 023 interfaces/669 164 amostras;
  10 dev/2 234 interfaces/548 229 amostras) para benchmark e equivalência — **medições de laboratório pendentes**.

### 6.3 Pendências antes de publicar

- Benchmark antes/depois em laboratório (p50/p95/p99, EXPLAIN, RSS, CPU, concorrência).
- Equivalência semântica com dados congelados (resposta de `/api/hosts` e `/api/hosts/:id`).
- Testes das rotas de GRÁFICOS na IMPLANTAR.
- Pacote de deploy por operadora (preflight/publish/smoke/compare + rollback) no molde de `deploy/vnt/vnt-hosts-perf-1feab410/`.

---

## 7. Achados correlatos (fora do patch)

| Achado | Evidência | Situação |
|---|---|---|
| `loadLatestMetrics` (LATERAL por interface) lenta sob concorrência na IMPLANTAR | 7,49 s sob carga / 0,89 s ocioso; 15 230 239 linhas em `InterfaceMetricSample` | a investigar (F34 §1.B) — o patch do include não resolve |
| Erro de seed no boot: `physicalEquipmentTemplate.create()` — unicidade de `name` | VNT 10/12 e 14/12; SPEEDYWAY 10/12 16:15:12; IMPLANTAR não (último 27/11 22:36) | pré-existente; não é regressão |
| 21 `new PrismaClient()` na API da VNT | 31–56 conexões PostgreSQL em uso | cliente único preparado em separado, **não aplicado** |
| `/api/hosts` transfere 12,4 MB por consulta MCP | payload medido | endpoint PPPoE dedicado — melhoria separada, não aplicada |
| Janelas de frescor | VNT 600/660 s; SPEEDYWAY genérica 180 s / Juniper 660 s propostas | não aplicadas |
| Conta VIEWER dedicada para o MCP | bootstrap usa conta administrativa | preparada em `tools/rbac-viewer/` — não aplicada |

---

## 8. Referências

| O que | Onde |
|---|---|
| Correção de referência (repo, com 2 testes) | branch `fix/hosts-latest-device-sample`, commit `e4ff9acc` |
| Pacote VNT publicado (F31) | branch `fix/vnt-hosts-latest-sample`, `deploy/vnt/vnt-hosts-perf-1feab410/` (commit `e19a5f16`) |
| Patch IMPLANTAR | `deploy/implantar/implantar-hosts-perf-8d26137d/prisma-host-repository.patch` |
| Patch SPEEDYWAY | `deploy/speedway/speedway-hosts-perf-ab9a401c/prisma-host-repository.patch` |
| Manifestos (hashes, rotas, pendências) | `deploy/implantar/implantar-hosts-perf-8d26137d/MANIFEST.json`, `deploy/speedway/speedway-hosts-perf-ab9a401c/MANIFEST.json` |
| Auditoria completa (F26–F34) | `docs/RELATORIO-AUDITORIA-PPPOE-OPERADORAS.md` |