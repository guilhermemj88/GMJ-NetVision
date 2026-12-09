# Correção — ciclo de vida de alarmes governados por regra (alarmes órfãos)

**Data:** 2026-12-09
**Release de referência:** `alarm-mcp-53a7e646bfb9` (publicado na IMPLANTAR)
**Escopo:** `apps/api/src/application/alarm-engine.ts` — 1 arquivo, +45/−3
**Estado:** desenvolvido e validado em laboratório. **Não publicado.**

---

## 1. Sintoma observado

24 alarmes `OPTICAL_RX_DEGRADATION` ativos na IMPLANTAR, enquanto a coleta SNMP
mostrava potência RX normalizada em boa parte deles. Exemplo: CEM-CEN-6730,
`100GE0/0/6`, lane 0 — alarme aberto com −40 dBm, leitura atual −9,03 dBm,
limiar −13,6 dBm.

## 2. Causa raiz

`AlarmEngine.processOpticalReadings` e `AlarmEngine.processDeviceMetrics`
usavam a **mesma** checagem para decidir duas coisas diferentes:

```ts
if (!ruleMatchesInterface(rule, deviceId, networkInterface, linked)) continue;
```

`ruleMatchesInterface` aplica `scope.devices`, `scope.interfaces`,
`scope.speedsBps` e **`mapLinkedOnly`** — ou seja, critérios de **abertura**.

Consequência: quando a interface saía do mapa (link removido, nó reposicionado)
ou mudava de velocidade, o laço pulava a interface e o alarme **já aberto**
deixava de ser avaliado. Ele nunca era resolvido e nunca expirava — ficava
órfão, mesmo com a condição normalizada e a coleta ativa.

As três regras da IMPLANTAR têm `mapLinkedOnly: true`:

| Regra | Tipo | `mapLinkedOnly` | `scope.speedsBps` |
|---|---|---|---|
| Degradação óptica (recomendado) | `OPTICAL_RX_DEGRADATION` | true | 40G / 100G |
| Discards (recomendado) | `INTERFACE_DISCARDS` | true | 40G / 100G |
| CRC/FCS (recomendado) | `INTERFACE_CRC` | true | 40G / 100G |

Portanto o defeito atinge **as quatro categorias governadas por regra**
(óptica, discards, CRC e errors — esta última sem detector configurado hoje).

`INTERFACE_DOWN` **não** é afetado: não pertence a `METRIC_ALARM_TYPES`, não
passa pelo motor métrico e é tratado pelo `alarm-service` a partir do estado
operacional da interface.

## 3. Correção

Separação explícita das duas elegibilidades:

**Abertura** — inalterada. Continua exigindo `ruleMatchesInterface` completo
(inclusive `mapLinkedOnly`, velocidade e `scope`).

**Recuperação** — passa a valer para alarmes já abertos, independentemente de a
interface continuar no mapa:

- `hasOpenForRule(openAlarms, interfaceId, ruleId)` libera a avaliação quando
  existe alarme aberto daquela regra naquela interface.
- No motor métrico, um guard `if (!eligible && !open) continue;` impede que um
  fingerprint irmão (outra direção) abra alarme em interface fora do escopo.
- No motor óptico, `evaluateOpticalSeries` recebe `recoveryOnly: !eligible` e
  retorna logo após o bloco de resolução — fora do escopo **só resolve, nunca
  abre nem escala**.

Inalterados de propósito:

- `recoverySamples` (histerese) e `recoveryProximityPercent` (85%) — a resolução
  continua exigindo N amostras consecutivas válidas.
- Janela de avaliação (`METRIC_ALARM_WINDOW_MS` 30 min, `OPTICAL_ALARM_WINDOW_MS`
  60 min) — coleta antiga simplesmente não entra na série.
- Ausência de coleta/dispositivo não resolve nada.
- `resolveMetricAlarm` continua **sem** gravar `resolutionReason`: a Central F9.3
  distingue `RESOLVED` de `SUPPRESSED` justamente pela ausência desse motivo.
  Recuperação técnica não é supressão, e nada é gravado como `MAP_REMOVED`.

`firstSeenAt`, ACK, histórico, metadados ópticos e a associação
alarme/interface/lane/regra não são tocados.

## 4. Simulação com dados reais (somente leitura)

Script `sim-alarms.ts`: extrai os dados por `SELECT`, instancia o `AlarmEngine`
real com repositórios que apenas **capturam** as chamadas. Nenhuma escrita.

| | Baseline (produção) | Com a correção |
|---|---|---|
| Alarmes ópticos ativos | 24 | 24 |
| Seriam resolvidos | **0** | **10** |
| Permanecem ativos | 24 | 14 |
| Escaladas indevidas | 0 | 0 |
| Alarmes novos indevidos | 0 | 0 |

Os 10 resolvidos estão todos **fora do mapa**, com proximidade entre 50% e 82%
na janela de recuperação (limite 85%) e ≥ 3 amostras boas na cauda.

Os 14 restantes têm proximidade entre 89% e 106% — **todos ainda degradados de
fato**. Nenhum é falso positivo remanescente. Detalhe importante: 8 deles só
aparecem como degradados quando a proximidade é medida na **janela WARNING**
(`opticalProximityWindow`), não na HARD; medir contra a janela errada
superestimaria a recuperação.

Impacto por categoria (alarmes ativos × presença no mapa):

| Tipo | Ativos | No mapa | Fora do mapa |
|---|---|---|---|
| `OPTICAL_RX_DEGRADATION` | 24 | 4 | 20 |
| `INTERFACE_DOWN` | 3 | 1 | 2 (não afetado) |
| `INTERFACE_DISCARDS` | 1 | 0 | 1 (afetado) |
| `INTERFACE_CRC` | 0 | — | — |
| `INTERFACE_ERRORS` | 0 (sem detector) | — | — |

O único `INTERFACE_DISCARDS` ativo (BHE-VTA-S6750, `100GE1/0/2`, TX) está fora do
mapa. Deltas reais das últimas 6 amostras: 4, 4, 4, 2, 10, 9 discards em
intervalos de ~6,8 min ≈ **1,3–1,5/min**, contra `recoveryThresholdPerMinute: 5`
e `recoverySamples: 3`. Condição normalizada — **seria resolvido pela correção**
e hoje está órfão.

Consolidado: **11 dos 25 alarmes governados por regra** (10 ópticos + 1 discard)
seriam resolvidos com evidência suficiente; 14 permanecem por condição real.

## 5. Testes

15 casos novos em `apps/api/src/application/alarm-engine.test.ts`, cobrindo os 14
requisitos: abertura dentro/fora do mapa, alarme que permanece anormal, alarme
que normaliza após sair do mapa, histerese suficiente e insuficiente, coleta
ausente, coleta antiga, interface removida do inventário, mudança de limiar,
múltiplas lanes, ausência de duplicação de resolução, preservação de
`INTERFACE_DOWN` e compatibilidade F9.3/MCP.

| Verificação | Resultado |
|---|---|
| `tsc --noEmit` | 0 erros |
| `alarm-engine.test.ts` | 79/79 |
| Suíte completa da API | 1730 passando, 0 falhando (baseline: 1715) |
| Arquivos não coletados | 59 (idêntico ao baseline — deps ausentes no ambiente) |

Comparação baseline × correção feita por relatório JSON do vitest: **nenhuma
falha nova, nenhum arquivo que deixou de coletar.**

## 6. Patch

`deploy/CORRECAO-CICLO-VIDA-ALARMES.lf.diff` — 4.706 bytes, +45/−3, um arquivo.

- `git apply --check` contra o release de produção: **OK**.
- Aplicado sobre o release de produção, produz
  `sha256 dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f`
  — o **mesmo** arquivo que foi testado e simulado.

## 7. Rollback

Independente por camada; a correção é só a API.

```bash
# 1. restaurar o bundle anterior
sudo /opt/netvision/deploy/99-rollback.sh --api-only
# 2. conferir
curl -fsS http://127.0.0.1:3333/health
```

Alternativa manual: republicar o release `alarm-mcp-53a7e646bfb9` (preservado em
`/opt/GMJ-NetVision-backups/corrections/2026-12-09-alarm-mcp-53a7e646bfb9/`).
MCP e gateway não são tocados por esta correção, logo não precisam de rollback.

## 8. Limitações conhecidas

- Interface removida do inventário: o alarme é **preservado** (não há evidência
  de recuperação). A limpeza exige decisão humana.
- Lane que deixou de existir (transceiver trocado): a série daquela lane não é
  gerada, então o alarme permanece. Comportamento seguro, documentado.

## 9. Publicação

Não publicar sem autorização. Ver `README.md` deste diretório para o
procedimento em etapas com gate funcional por camada.
