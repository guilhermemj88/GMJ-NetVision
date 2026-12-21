# Proposta — histórico agregado de PPPoE online por BNG/BRAS (sem migration nesta etapa)

**Data:** 2026-12-21  
**Status:** proposta documental; **nenhuma migration, tabela, flag ou publicação foi criada/alterada**.  
**Escopo:** série temporal de contagem total de sessões PPPoE online **por equipamento (BNG/BRAS)**, para o GMJ AION detectar quedas coletivas, mudanças de comportamento e tendências de crescimento.

## 1. Estado atual do código

- `PppPollingService` persiste apenas o valor atual em `Device` (`pppOnline`, `pppUpdatedAt`, `pppSource`, `pppSupported`) via SNMP GET direcionado ao contador escalar agregado; **não grava histórico**.
- O contrato de gráfico `device.ppp.online_history` já existe em `chart-query-service`/`prisma-chart-series-source` e consulta `PppoeOnlineSample` (`deviceId`, `bucketStart`, `validSamples`, `onlineLast`, `onlineMin`, `onlineMax`), mas a tabela **não está no schema/migrations** e a flag `PPPOE_HISTORY_ENABLED` está desligada (`PPPOE_HISTORY_DISABLED` / `PPPOE_HISTORY_MIGRATION_PENDING`).
- `device.ppp.online` (valor atual) continua funcionando; `device.ppp.online_history` permanece indisponível até aprovação.

## 2. Modelo de dados proposto (aditivo, uma linha por equipamento/intervalo)

Nunca armazenar sessão individual, login, IP, MAC ou qualquer dado de assinante. Uma única linha agregada por `(deviceId, bucketStart)`:

```prisma
model PppoeOnlineSample {
  id            BigInt   @id @default(autoincrement())
  deviceId      String
  bucketStart   DateTime // início do bucket UTC (ex.: 5 min)
  bucketSeconds Int      @default(300)
  validSamples  Int      @default(0)
  onlineLast    Int      // última leitura válida do bucket
  onlineMin     Int      // menor leitura válida do bucket
  onlineMax     Int      // maior leitura válida do bucket
  onlineSum     BigInt   @default(0) // soma das leituras válidas do bucket (média correta = onlineSum / validSamples)
  source        String   // fonte com capability PPPoE validada (ex.: SNMP_HUAWEI)
  lastSampleAt  DateTime // timestamp da última leitura válida
  createdAt     DateTime @default(now())

  device Device @relation(fields: [deviceId], references: [id], onDelete: Cascade)

  @@unique([deviceId, bucketStart])
  @@index([deviceId, bucketStart])
  @@index([bucketStart])
}
```

- **Identidade do BNG:** `deviceId` preservado; o vínculo com operadora/hostname/modelo/fabricante vem de `Device` (sem duplicar topologia).
- **Qualidade de cada amostra:** `validSamples` conta somente leituras válidas (zero é válido; timeout, `NoSuchObject` e valor inválido **não** entram); `lastSampleAt` registra a última leitura válida. `bucketStart` sem amostras não é criado (lacuna explícita em vez de zero).
- **Semântica:** só gravar quando `saveReading` for chamado (capability PPPoE comprovada e valor não negativo); `NoSuchObject`/timeout e MikroTik (escalar PPP total sem prova PPPoE-only) não geram linha. O `source` é o mesmo de `pppSource` (ex.: `SNMP_HUAWEI`).
- **Média histórica:** `onlineSum` (BigInt) é persistido junto com `validSamples`; a média ponderada correta é `onlineSum / validSamples` (não usar média simples de `onlineLast`). `onlineAvg` pode ser exposto como campo derivado na API de consulta, sem precisar de coluna extra; `onlineMin`/`onlineMax` continuam por leitura válida.
- **Volume:** 288 buckets/dia por equipamento a 5 min (uma linha por equipamento/intervalo). Para 100 equipamentos e retenção de 90 dias: ~2,6 M linhas (muito menor que uma amostra por sessão/interface). O intervalo pode ser configurável por instalação se necessário.

## 3. Escrita e agregação

No ciclo de poll, após `PppPollingService` obter leitura válida (mesma transação lógica ou imediatamente após `saveReading`), executar upsert atômico no bucket atual:

```sql
INSERT INTO "PppoeOnlineSample"
  ("deviceId", "bucketStart", "bucketSeconds", "validSamples", "onlineLast", "onlineMin", "onlineMax", "onlineSum", "source", "lastSampleAt")
VALUES ($deviceId, date_bin($bucketSeconds * interval '1 second', $timestamp, 'epoch'), $bucketSeconds, 1, $online, $online, $online, $online, $source, $timestamp)
ON CONFLICT ("deviceId", "bucketStart") DO UPDATE SET
  "validSamples" = "PppoeOnlineSample"."validSamples" + 1,
  "onlineLast" = EXCLUDED."onlineLast",
  "onlineMin" = LEAST("PppoeOnlineSample"."onlineMin", EXCLUDED."onlineMin"),
  "onlineMax" = GREATEST("PppoeOnlineSample"."onlineMax", EXCLUDED."onlineMax"),
  "onlineSum" = "PppoeOnlineSample"."onlineSum" + EXCLUDED."onlineSum",
  "source" = EXCLUDED."source",
  "lastSampleAt" = EXCLUDED."lastSampleAt";
```

- A agregação é **por equipamento**, nunca por sessão PPPoE.
- Escritas idempotentes por bucket; `onlineMin`/`onlineMax`/`onlineLast` refletem apenas leituras válidas.
- Não fazer backfill a partir de `InterfaceMetricSample`/interfaces dinâmicas antigas (seriam amostras por sessão/interface, não total agregado); a série começa na publicação aprovada.

## 4. Consulta e apresentação

- Reutilizar o contrato existente `device.ppp.online_history` e a tabela proposta; a consulta atual agrupa `date_bin` por janela, filtra `deviceId` (isolamento por operadora) e `validSamples > 0`, retornando `samples`, `avg`, `min`, `max` por bucket. Com `bucketSeconds=300`, 24 h = até 288 pontos por BNG.
- Para a entrega pedida, a API de gráficos/série deve expor, por BNG:
  - **Total atual:** `Device.pppOnline` + `pppUpdatedAt`/idade/frescor (180 s; nunca apresentar valor antigo como atual — `PPP_NOT_SUPPORTED`/indisponível quando não suportado ou sem leitura fresca);
  - **Evolução 24 h:** série de `onlineLast` por bucket (lacunas onde `validSamples=0`);
  - **Mínimo / máximo / média 24 h:** `min(onlineMin)`, `max(onlineMax)` e média ponderada `sum(onlineSum) / sum(validSamples)` (usar `onlineSum`/`validSamples`, nunca média simples de `onlineLast`);
  - **Comparação com o dia anterior:** mesma agregação na janela anterior de 24 h, com delta/percentual e aviso quando a janela anterior tiver lacunas.
- Isolamento: toda consulta filtra `deviceId` do host autorizado e o operador da sessão; nenhuma consulta cruza operadoras. Paginação/limites: limite de buckets por resposta (ex.: 1.000), `limit`/`range` validados, timeouts e rate limit do gateway de gráficos preservados.
- Ocultação: a série contém apenas `deviceId`, timestamp, contagem total e `source`; nenhum login/IP/MAC/sessão individual. `get_pppoe_summary`/MCP continuam somente leitura e com os mesmos filtros de permissão.

## 5. Retenção, qualidade e rollback

- Retenção inicial proposta: 90 dias (ou alinhada à retenção de métricas aprovada); partição mensal ou job de retenção por `bucketStart` (não executar nesta etapa). Sem apagar histórico existente de interfaces.
- Frescor: `Device.pppUpdatedAt` continua sendo a autoridade para “atual”; a série histórica não substitui a checagem de frescor. Amostras com timeout/NoSuch não geram buckets; se um BNG ficar indisponível, a série mostra lacuna e o resumo mostra estado não fresco/indisponível.
- Rollout: aprovação específica → backup → migration **aditiva** (tabela + índices; sem alterar `Device`/`Interface`) → flag `PPPOE_HISTORY_ENABLED` permanece `false` por padrão → ativar gradualmente → validar 24 h. Rollback: desligar a flag; se necessário remover a tabela somente com aprovação e backup (não criar migration agora).
- Testes obrigatórios futuros: agregação de zero válido (não confundir com ausência), timeout/NoSuch sem linha, `min/max/last/validSamples`, concorrência/upsert idempotente, isolamento por operadora, lacunas/idade, 24 h vs dia anterior, limites/paginação, migration em schema separado e verificação de que nenhuma coluna de sessão individual existe.
