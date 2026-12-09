# Regras de alarme — provisionamento

Provisiona as **regras de alarme recomendadas** em uma instalação do GMJ-NetVision.

## Por que isso existe

O NetVision tem um motor de alarmes (`apps/api/src/application/alarm-engine.ts`) que avalia
métricas de interface e de óptica contra regras armazenadas na tabela `AlarmRule`.

**Sem regra, o motor não gera alarme.** Ele não tem conjunto padrão embutido: a instalação nasce
com a tabela vazia. Consequência prática observada:

| Instalação | `AlarmRule` | Alarmes |
|---|---|---|
| IMPLANTAR | 3 (todas habilitadas) | 231 no total, 28 ativos |
| SPEEDYWAY | **0** | 7 no total, **0 ativos** — todas de `INTERFACE_DOWN`, encerradas |

Na SPEEDYWAY o motor, os dados e os enlaces existiam; faltava a regra. O agente lia
`list_active_alarms` e recebia `total: 0` — correto para o dado disponível, e inútil como
monitoração.

## As três regras

Fonte de verdade: as regras habilitadas na IMPLANTAR.

| Tipo | Severidade | Dispara quando | Recupera quando |
|---|---|---|---|
| `INTERFACE_CRC` | WARNING | ≥ 10 FCS/min por 3 amostras | < 2/min por 3 amostras |
| `INTERFACE_DISCARDS` | WARNING | ≥ 20 descartes/min (RX+TX) por 3 amostras | < 5/min por 3 amostras |
| `OPTICAL_RX_DEGRADATION` | WARNING | margem/proximidade/queda de tendência em escada | 85% de proximidade por 3 amostras |

Todas com `mapLinkedOnly = true` e `scope.speedsBps = [40G, 100G]`: só avaliam interfaces que
**estão em um enlace de mapa** e cuja velocidade seja 40 Gbps ou 100 Gbps.

> Se a instalação tiver enlaces de 10G, 20G ou 30G que devam ser monitorados, é preciso **criar
> uma regra própria** com essas velocidades no `scope`. A regra recomendada não os cobre, e isso
> é intencional — é a política herdada da IMPLANTAR.

## Uso

```bash
# no servidor, como root
bash tools/alarm-rules/apply.sh /opt/GMJ-NetVision/.env
```

O script:
1. lê `DATABASE_URL` do `.env` (removendo o `?schema=public` que o `psql` não aceita);
2. mostra o estado atual de `AlarmRule`;
3. aplica o SQL idempotente;
4. mostra o estado final.

**Não reinicia serviço.** O motor relê as regras a cada ciclo.

## Idempotência — por **tipo**, não por `managedKey`

Cada `INSERT` só acontece se **não existir regra do mesmo `type`**. O `managedKey`
(`gmj-recommended:<TYPE>`) serve como rótulo de origem, não como chave de unicidade.

O motivo é um incidente real, em 2026-12-09:

> A primeira versão usava apenas `ON CONFLICT ("managedKey")`. Aplicada na IMPLANTAR, onde as
> três regras existem **manualmente** (`managedKey` nulo), ela não as reconheceu como
> equivalentes e criou **três regras duplicadas** — 6 no total. Duas regras do mesmo tipo
> avaliando a mesma interface duplicam alarmes e confundem a contagem.
>
> Revertido em seguida (`DELETE ... WHERE managedKey LIKE 'gmj-recommended:%'`), sem alarmes
> criados na janela. A lógica passou a ser por `type`.

Com a regra por tipo:

- rodar duas vezes não duplica;
- regra manual existente **bloqueia** a criação da versão provisionada — a política vigente é
  preservada, mesmo que diferente da recomendada;
- se a regra for desabilitada, o script **não** a reabilita — `enabled` é decisão do operador.

Consequência que vale aceitar conscientemente: se a instalação tiver uma regra do tipo com
parâmetros diferentes dos recomendados, o script **não** a corrige. Para adotar a recomendação,
o operador precisa ajustar ou remover a regra existente.

## Verificação

```sql
SELECT type, severity, enabled, scope
FROM "AlarmRule" ORDER BY type;
```

Depois, pela API:

```
GET /api/alarms                    -> alarmes ativos
GET /api/alarms/history?limit=20   -> histórico
```

Ou pelo MCP de engenharia, que é o caminho do agente:

```
list_active_alarms   { limit: 20 }
list_alarm_history   { limit: 20, resolvedOnly: false }
get_alarm            { alarmId: "<id>" }
```

## Limites conhecidos

- **A geração depende de amostras.** O motor precisa de janelas de métricas recentes
  (`triggerSamples`). Instalação recém-criada pode levar alguns ciclos para produzir o primeiro
  alarme.
- **O alarme de interface DOWN é outro caminho.** `INTERFACE_DOWN` é aberto pelo repositório de
  alarmes a partir do estado da interface, não por `AlarmRule`; por isso ele existe mesmo com a
  tabela de regras vazia.
- **Alarme não é notificação.** `mediaEnabled` controla envio por mídia; o alarme existe na base
  independentemente disso.
