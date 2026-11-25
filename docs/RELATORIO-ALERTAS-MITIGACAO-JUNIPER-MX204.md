# Alertas automáticos de mitigação: Juniper MX204

Branch `feature/ddos-juniper-painel-mx204`, base API `5a9a44e` / Web `2c4dd70`. Desenvolvimento **local**: nenhum
SSH real, deploy, restart nem mudança em produção. O painel SNMP + SSH e o botão manual continuam iguais.

## Fonte de verdade e detecção de transições

- **Fonte:** a coluna SITUACAO de `op ddos_liberar.py`, sem argumentos. Só dois literais têm significado:
  `normal` → NORMAL e `DESVIADO (mitigacao)` → DIVERTED. Qualquer outro valor é DESCONHECIDO e não gera
  transição.
- **Chave = cliente**, não a interface:
  - no script, a situação é calculada por nome (`nome in ativos`);
  - um cliente com várias interfaces tem uma situação só;
  - quem perde a macro reaparece como "sem macro" com interface `-`.

  Usar a interface como chave criaria uma falsa recuperação seguida de uma falsa entrada.
- **Regras** (função pura `planTransitions`, em `juniper-ddos-mitigation-transitions.ts`):

| Situação | Resultado |
|---|---|
| Primeira coleta válida | **Baseline**: grava o estado e o evento `BASELINE`, sem alerta. Cliente já desviado vira `BASELINE_DIVERTED`: alarme aberto na Central **sem** Telegram. |
| `normal` → `DESVIADO (mitigacao)` | **ENTRY** (entrada em mitigação) |
| `DESVIADO (mitigacao)` → `normal` | **RECOVERY** (motivo `NORMAL`) |
| Mesmo estado | nada (sem alerta duplicado) |
| Cliente novo já desviado (ex.: "sem macro") | ENTRY |
| Desviado deixa de ser listado numa saída **completa** | RECOVERY (motivo `NOT_LISTED`). O script imprime todo cliente desviado, com macro ou "sem macro". |
| Saída incompleta (linha não interpretada) | ausência **não** vira recuperação |
| SITUACAO com literal desconhecido | mantém a última observação válida |
| Falha de SSH, timeout, host key, hash, saída inválida ou vazia | estado `COLLECTION_UNAVAILABLE`. **Nenhum** estado muda e nenhuma recuperação é presumida. |

O baseline é um **marco explícito** (evento `BASELINE`), e não "tabela vazia". Assim, uma primeira saída sem
clientes não faz a próxima coleta ser tratada de novo como baseline.

## Coleta periódica

- O monitor (`juniper-ddos-mitigation-monitor.ts`) agenda `collectScheduled()` da consulta já existente:
  - mesma chave Ed25519 e mesma host key fixada;
  - mesma conferência obrigatória do SHA-256 `84b35f1b…` antes de cada execução;
  - os mesmos dois comandos da allowlist.
- Intervalo `DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS`, padrão 30 s, faixa 15–3600. Uma coleta por vez.
- A coleta agendada não consome o intervalo mínimo do botão manual. As coletas manuais também alimentam o monitor.
- Desligado por padrão: `DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=true` liga. Com a consulta bloqueada, nada é
  executado.
- Cada coleta abre **uma** conexão SSH com dois canais exec (checksum + script). A 30 s, isso dá 120 conexões por hora
  ao MX204.

## Integração com a Central de Alertas e o Telegram

- **Tipo de alarme novo: `JUNIPER_DDOS_MITIGATION`.** Fica na mesma tabela `Alarm` que a Central lê, com o rótulo
  "MITIGAÇÃO DDoS JUNIPER". Tem estados ativo, reconhecido e resolvido, e histórico.
  - ENTRY abre o alarme; RECOVERY o resolve.
  - O alarme fica ancorado na interface SNMP do cliente (`ae0.3530`…) e no MX204 do inventário.
  - Há no máximo um alarme aberto por cliente (fingerprint `ddos:<cliente>`).
  - O Alarm Engine métrico e as regras **não veem** este tipo: eles filtram por `METRIC_ALARM_TYPES`, e todo
    fechamento existente filtra por tipo ou por id.
- **Telegram:** usa o **mesmo serviço dos alarmes de rede** (`AlarmNotificationService` → canal `NETWORK_ALARMS` →
  n8n):
  - deduplicação persistida no próprio alarme (`notifiedAt` / `resolutionNotifiedAt`);
  - retentativa com cooldown;
  - mídia desligada marca o alarme como tratado, sem disparo retroativo ao ligar depois.

  Chave própria: `DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED`, padrão desligado.
- **Não** usa o canal `BGP_MITIGATION` do Huawei. Esse canal tem botão de retirada no Telegram e é acoplado ao AUTO.
  Um teste garante que o código novo não referencia `NotificationPublisher`, `mitigation-webhook` nem
  `BGP_MITIGATION`.
- **O que cada evento carrega:**
  - cliente, interface(s) e modo;
  - estado anterior e novo, como literais;
  - horário da coleta e o da coleta anterior;
  - interface SNMP associada, RX/TX (bps) e horário da amostra.

  Isso vai no alarme (`metadata.ddos`, mensagem e `currentValue` = RX) e no evento persistido.
- **Clientes sem interface SNMP associada** (ex.: "sem macro" `-`): o evento é registrado (`NO_ALARM_ANCHOR`) e
  aparece no painel, mas o alarme **não** é criado, porque `Alarm` exige uma interface.
- **Persistência:** o ponto de partida da comparação é a **última observação válida gravada**, não a memória do
  processo. Por isso não há falso alerta depois de restart. Ficam em duas tabelas novas:
  - `JuniperDdosMitigationState`: a última observação válida de cada cliente;
  - `JuniperDdosMitigationEvent`: as transições e o baseline.

  Se o estado se perder depois de o alarme já existir, a reabertura devolve o mesmo alarme (`ALARM_ALREADY_OPEN`).
- **Painel:** o bloco "Alertas automáticos" mostra estado do monitor, intervalo, canais, baseline, última coleta
  válida, coleta indisponível (desde quando, motivo, falhas seguidas), clientes em mitigação e eventos recentes com
  tráfego e situação do alerta. É só leitura.

## Segurança

Não há comando de alteração de mitigação, acionamento de BGP, mudança no script ou na configuração do Junos.
AUTO CONTÍNUO, F1A, MCP e Diagnóstico VSI não foram tocados. A allowlist continua com exatamente dois comandos.

## Migration (DDL em produção, aditiva)

`apps/api/prisma/migrations/20261125000000_juniper_ddos_mitigation_monitor/migration.sql`, gerada por
`prisma migrate diff` a partir do schema:
- `ALTER TYPE "AlarmType" ADD VALUE 'JUNIPER_DDOS_MITIGATION'`, no mesmo padrão já aplicado em
  `20261008000000_optical_thresholds`;
- `CREATE TABLE` das duas tabelas e dois índices.

Não há DROP nem ALTER TABLE e nenhuma tabela existente muda. **Não foi aplicada em nenhum banco nesta etapa.**

Neste worktree, o client Prisma foi gerado localmente: a junção para o clone de produção foi removida, e o clone
não foi alterado.

## Variáveis novas

| Variável | Padrão | Uso |
|---|---|---|
| `DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED` | desligado | `true` liga a consulta periódica e os alertas |
| `DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS` | 30 | 15–3600 |
| `DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY` | MAJOR | CRITICAL, MAJOR, WARNING ou INFO |
| `DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED` | desligado | `true` envia ao Telegram pelo canal de alarmes de rede |

Valores inválidos voltam ao padrão, com o motivo no log. Continuam necessárias as variáveis da consulta (SSH por
chave) e `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID`, que é a âncora do alarme.

## Plano de ativação (cada etapa com autorização própria)

1. **Pré-requisitos:**
   - chave dedicada copiada para o usuário do serviço `netvision-api`, com permissão 0600;
   - backup do banco.
2. **Migration**: `prisma migrate deploy` com a migration acima, aditiva. Verificar depois que
   `"AlarmType"` contém o valor novo e que as duas tabelas existem, vazias.
3. **Release** de API e Web desta branch, com drop-in contendo as variáveis da consulta, `ENABLED=true` da consulta,
   `MONITOR_ENABLED=false` e `ALERT_MEDIA_ENABLED=false`. Restart e verificação:
   - painel e consulta manual;
   - Central de Alertas sem alteração;
   - AUTO, F1A, MCP e VSI sem mudança.
4. **Monitor sem Telegram**: `MONITOR_ENABLED=true` e restart.
   - Na primeira coleta deve aparecer o evento `BASELINE`, sem alerta. Clientes já desviados aparecem como alarme
     na Central, sem Telegram.
   - Observar por um período: eventos, falhas de coleta, carga de SSH no MX204 e logs RADIUS ou login, se houver.
5. **Teste do canal Telegram (antes de ligar a mídia):**
   - confirmar que o workflow n8n `NETWORK_ALARMS` entrega e formata um `type` desconhecido;
   - a mensagem vem em `message`, sem gráfico;
   - se o workflow filtrar por tipo, ajustá-lo antes.
6. **Telegram**: `ALERT_MEDIA_ENABLED=true` e restart. A partir daí, cada entrada ou saída gera uma mensagem, sem
   reenvio do que já foi tratado.

**Rollback:**
- `MONITOR_ENABLED=false`, ou `ALERT_MEDIA_ENABLED=false`, e restart. Alarmes abertos continuam na Central e podem
  ser reconhecidos.
- Para voltar a release: remover o drop-in. A migration é aditiva e pode ficar; o valor de enum novo não é usado por
  mais ninguém.

## Testes

- **API completa:** 4722 ok, 77 pulados, 0 falhas. **Web completa:** 1579 ok, 1 falha antiga (`snapshot-view`). Testes novos:
  - transições (17), incluindo baseline, entrada e recuperação, repetição, cliente novo, perda de macro, não
    listado em saída completa e incompleta, literal desconhecido e ciclo completo;
  - monitor (23): fluxo completo com o serviço de consulta real e sessão SSH falsa, baseline com e sem desvio,
    seis tipos de falha sem falsa recuperação, script não executado com hash alterado, saída incompleta, restart sem
    falso alerta, alarme não duplicado, retentativa de mídia, sem âncora, mídia desligada, monitor desligado,
    coleta manual, allowlist, agendamento e configuração;
  - persistência e payload (8): deduplicação do sink, resolução só do próprio tipo, pendências de mídia, store,
    tipo fora dos métricos e payload `NETWORK_ALARMS` sem gráfico e sem campos de ação;
  - rotas e isolamento: endpoint do monitor e ausência do canal `BGP_MITIGATION`, do AUTO e de escrita fora do
    tipo próprio.
- **Web:** 5 testes novos do bloco de alertas automáticos; painel atualizado.

## Pontos de decisão

1. **Carga no MX204:** 30 s significa 120 sessões SSH por hora, cada uma com `file checksum` + script. Ajustável
   pelo intervalo.
2. **Clientes sem interface SNMP** (ex.: "sem macro"): hoje só o evento é registrado, sem alarme. Alternativa:
   ancorar numa interface fixa do MX204.
3. **Severidade padrão:** MAJOR.
4. **Workflow n8n:** confirmar se entrega um `type` desconhecido (passo 5).
5. **Migration:** validada só pelo `prisma migrate diff`; ainda não foi aplicada num Postgres real. É possível testar
   num laboratório Docker isolado antes da janela.
