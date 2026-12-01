# Alertas automáticos de mitigação: Juniper MX204

> **Superado em 01/12/2026** por `RELATORIO-JUNIPER-DDOS-RELEASE-01-12.md`. Duas afirmações daqui estavam erradas: saída cortada podia virar recuperação falsa, e alarmes do tipo novo **quebram** a leitura nas versões anteriores (não ficam visíveis nelas).

Branch `feature/ddos-juniper-painel-mx204`, base API `5a9a44e` / Web `2c4dd70`. Desenvolvimento e testes **locais**:
nenhum SSH real, deploy, restart, migration em produção, push ou merge. O MX204 não foi modificado.

> **Preparação para homologação (25/11/2026)**:
> - migration testada em PostgreSQL 18 real (laboratório Docker), com dados preexistentes preservados;
> - monitor com padrão de 60 s, sem execução simultânea e sem fila;
> - compatibilidade confirmada com o workflow n8n publicado;
> - duas correções essenciais (mensagem da resolução e filtro da Central).
>
> Ver as seções 6 a 9.

## 1. Fonte de verdade e detecção de transições

- **Fonte:** a coluna SITUACAO de `op ddos_liberar.py`, sem argumentos. Só dois literais têm significado:
  `normal` → NORMAL e `DESVIADO (mitigacao)` → DIVERTED. Qualquer outro valor é DESCONHECIDO e não gera transição.
- **Chave = cliente**, não a interface:
  - no script, a situação é calculada por nome (`nome in ativos`);
  - um cliente com várias interfaces tem uma situação só;
  - quem perde a macro reaparece como "sem macro" com interface `-`.

  Usar a interface como chave criaria uma falsa recuperação seguida de uma falsa entrada.
- **Regras** (função pura `planTransitions`):

| Situação | Resultado |
|---|---|
| Primeira coleta válida | **Baseline**: grava o estado e o evento `BASELINE`, sem alerta. Cliente já desviado vira `BASELINE_DIVERTED`: alarme na Central **sem** Telegram. |
| `normal` → `DESVIADO (mitigacao)` | **ENTRY** |
| `DESVIADO (mitigacao)` → `normal` | **RECOVERY** (motivo `NORMAL`) |
| Mesmo estado | nada (sem alerta duplicado) |
| Cliente novo já desviado | ENTRY |
| Desviado ausente de uma saída **completa** | RECOVERY (motivo `NOT_LISTED`). O script imprime todo desviado, com ou sem macro. |
| Saída incompleta (linha não interpretada) | ausência **não** vira recuperação |
| Literal desconhecido | mantém a última observação válida |
| Falha de SSH, timeout, host key, hash, saída inválida ou vazia | `COLLECTION_UNAVAILABLE`. **Nenhum** estado muda e nenhuma recuperação é presumida. |

O baseline é um marco explícito (evento `BASELINE`), e não "tabela vazia".

## 2. Integração com a Central de Alertas e o Telegram

- **Tipo de alarme `JUNIPER_DDOS_MITIGATION`.** Fica na tabela `Alarm`, que é a mesma lida pela Central, com o
  rótulo "MITIGAÇÃO DDoS JUNIPER".
  - Há no máximo um alarme aberto por cliente (fingerprint `ddos:<cliente>`), ancorado na interface SNMP e no MX204.
  - O Alarm Engine e as regras não veem este tipo, e todo fechamento existente filtra por tipo ou por id. Isso foi
    validado em Postgres real.
- **Mensagem:** traz o horário da coleta, a transição literal, as interfaces e RX/TX.
  - `currentValue` = RX em **Mbps**, unidade `Mbps (RX)`.
  - Na **resolução** a mensagem é substituída pelo texto da saída, por exemplo
    "CETRO SAIU da mitigação em … (DESVIADO (mitigacao) → normal)".
- **Telegram:** pelo serviço dos alarmes de rede (`AlarmNotificationService` → `NETWORK_ALARMS` → n8n).
  - A deduplicação fica persistida no alarme e há retentativa com cooldown.
  - Chave `DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED`, **desligada por padrão**.
  - **Nunca** usa o canal `BGP_MITIGATION` do Huawei, que tem botão de retirada. Há um teste de isolamento para isso.
- **Persistência:** `JuniperDdosMitigationState` guarda a última observação válida por cliente e
  `JuniperDdosMitigationEvent` guarda as transições. Por isso não há falso alerta depois de restart.

## 3. Coleta periódica

- O monitor agenda `collectScheduled()` da consulta já existente:
  - mesma chave Ed25519 e mesma host key fixada;
  - SHA-256 `84b35f1b…` conferido antes de **cada** execução;
  - só os dois comandos da allowlist.
- **Intervalo padrão: 60 s.** Configurável por `DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS` (15–3600). Isso dá
  60 sessões SSH por hora ao MX204, cada uma com checksum + script.
- **Sem execução simultânea:** a coleta manual e a agendada compartilham a mesma coleta em curso (uma única sessão
  SSH). A agendada não consome o intervalo mínimo do botão manual.
- **Sem fila (backlog):** um disparo que chega com o ciclo anterior ainda rodando é **descartado**, e não empilhado.
  O painel mostra quantos foram descartados (`skippedCycles`).
- **Timeout controlado:** a sessão SSH da API tem 45 s, menos que o intervalo de 60 s (há teste para isso). O timeout
  vira `COLLECTION_UNAVAILABLE`, sem recuperação presumida, e o ciclo seguinte roda normalmente.
- **Primeira coleta:** só baseline, nunca alerta.
- O monitor fica **desligado por padrão** (`DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=true` liga).

## 4. Clientes sem interface SNMP

**Resposta:** a falta de interface impede **apenas** a criação do alarme na Central. O histórico não é afetado
(validado em unidade e em Postgres real):
- o evento é gravado (`ENTRY`/`RECOVERY` com `alertStatus = NO_ALARM_ANCHOR` / `NO_OPEN_ALARM`);
- o estado do cliente é persistido (`DIVERTED`);
- o cliente aparece em **"Em mitigação agora"** e nos eventos recentes do painel;
- o cliente continua na tabela do painel (linha "sem interface");
- nunca é associado a outra interface: nem à física `ae0`, nem a uma interface por aproximação.

**Proposta simples para não sumir da visão operacional** (não implementada; depende de decisão):
- Mostrar no topo do painel e na Central um aviso "**N cliente(s) em mitigação sem interface SNMP**", calculado a
  partir do estado persistido (`present && DIVERTED && sem alarme`), com link para o evento.
- Fica fora da tabela `Alarm` (sem âncora falsa), mas visível. Na Central, isso exigiria uma terceira categoria de
  item ("estado de mitigação") ou um contador no resumo. O contador é mais simples: só leitura das tabelas novas.

## 5. Segurança

- Não há comando de alteração de mitigação, acionamento de BGP, retirada automática nem mudança no script ou na
  configuração do Junos.
- AUTO CONTÍNUO Huawei, F1A, MCP (principal e dedicado) e Diagnóstico Humano VSI/VPLS não foram tocados.
- Nenhuma credencial ou chave foi alterada.
- A allowlist continua com exatamente dois comandos.

## 6. Migration em PostgreSQL real (laboratório Docker)

O script reprodutível está em `C:\projetos\artifacts\ddos-juniper-liberar\lab-migration\run-lab-migration.ps1`.
Ele segue a política de laboratórios:
- labels `gmj.*`, volume **nomeado**, gate de espaço e limpeza em `finally` com prova;
- porta publicada só em `127.0.0.1` e senha descartável;
- dados 100% sintéticos.

Resultado final: **PASS**, em PostgreSQL 18.7. Log em `resultado-20261125T153618Z.log`, sem segredo.

| Passo | Resultado |
|---|---|
| A1 | Todas as migrations **anteriores** aplicadas num banco novo |
| A2 | Seed de 5 alarmes preexistentes, um de cada tipo atual: `5:de6a524d…` (contagem:md5) |
| A3/A4 | Só a migration nova aplicada sobre esses dados. Alarmes **idênticos** depois: `5:de6a524d…` |
| A5 | Enum `AlarmType` = `…, OPTICAL_RX_DEGRADATION, JUNIPER_DDOS_MITIGATION` (valor novo no fim; os existentes não mudam) |
| A6 | `JuniperDdosMitigationEvent` e `JuniperDdosMitigationState` criadas e vazias |
| A7 | INSERT com o tipo novo aceito |
| A8 | `prisma migrate status`: *Database schema is up to date!* |
| B1 | Banco novo com **todas** as migrations |
| B2/B3 | Teste de integração `juniper-ddos-mitigation.pg.test.ts`: **3/3 PASS** |
| Limpeza | **0 containers e 0 volumes** com o `gmj.lab.id` do laboratório |

O teste de integração usa o client Prisma gerado, os repositórios reais de alarmes e da Central, o
`AlarmNotificationService` real (com um transporte que só **captura** o payload `NETWORK_ALARMS`, sem rede) e o
monitor completo. A sequência foi:
1. baseline;
2. entrada (CETRO com âncora, ORFAO sem âncora);
3. repetição;
4. duas falhas de SSH, sem recuperação presumida;
5. **restart**: mesmo estado, nada novo;
6. recuperação;
7. **restart**: nada novo.

Verificado no banco:
- exatamente **1** alarme Juniper, aberto e depois resolvido, com mensagem de saída;
- mídia **exatamente 2x** (OPENED e RESOLVED);
- eventos `BASELINE, ENTRY:CETRO, ENTRY:ORFAO, RECOVERY:CETRO, RECOVERY:ORFAO`;
- estados finais coerentes;
- nenhum `alarmId` órfão e nenhum cliente com dois alarmes abertos;
- o `INTERFACE_DOWN` existente intacto mesmo com `resolveInterfaceDownAlarms` na mesma interface;
- o motor métrico não vê o tipo;
- a Central filtra pelo tipo e acha por "mitigação", e o item resolvido não aparece em ATIVOS.

O teste fica **pulado** na suíte normal: só roda com `JUNIPER_DDOS_PG_URL`.

## 7. Compatibilidade com o n8n

Analisei as exportações em `docs/n8n/`: `PUBLICADO-9a48c712-sanitizado.json`, as candidatas RC7.1.3/RC7.1.4 e o
draft de produção. Nas quatro, o ramo **"Webhook NetVision Alarmes" (`/netvision-alarmes`)** é igual:
- **não filtra por tipo.** Um tipo desconhecido é exibido literalmente (`typeLabel[p.type] ?? p.type`) e a mensagem
  é **entregue**;
- exibe `message`, severidade, equipamento, interface e descrição, além de `currentValue` com a unidade;
- o gráfico só entra quando o payload traz `media.chart`. O tipo novo não é gráfico, então a mensagem sai só em texto;
- **não há botão nem teclado inline** nesse ramo (o botão de retirada existe só no fluxo de mitigação do Huawei).

Conclusão: o workflow publicado **entrega os alertas Juniper sem mudança**. O "Tipo" aparece como
`JUNIPER_DDOS_MITIGATION`. Ajuste **opcional e cosmético**, a aplicar no n8n só com autorização, no nó
"Montar Mensagem Telegram":

```js
const typeLabel = {
  // …existentes…
  JUNIPER_DDOS_MITIGATION: 'Mitigação DDoS (Juniper)',
};
```

Nenhuma notificação real foi enviada nos testes: o transporte só capturou o payload.

## 8. Problemas encontrados e correções essenciais (nesta preparação)

1. **Mensagem errada na resolução.** O n8n reexibe `message` no evento RESOLVED, e o alarme dizia "entrou em
   mitigação" numa mensagem de "ALARME RESOLVIDO". **Corrigido:** a resolução substitui a mensagem pelo texto da
   saída e atualiza o RX.
2. **Valor ilegível no Telegram.** "Valor atual: 39590 bps". **Corrigido:** `currentValue` passa a ser RX em Mbps
   (`0.04 Mbps (RX)`), e a mensagem traz RX/TX formatados.
3. **Central sem o tipo novo no filtro.** `ALERT_CENTER_TYPE_OPTIONS` não incluía o tipo, então o filtro e a busca
   por "mitigação" não o achavam e a rota rejeitava o filtro. **Corrigido** e validado em Postgres real.
4. **Fila de ciclos.** Com o SSH lento, disparos podiam se acumular aguardando. **Corrigido:** um disparo com ciclo
   em andamento é descartado e contado.
5. **Intervalo padrão** ajustado de 30 s para **60 s**.

## 9. Plano de implantação em etapas (cada uma com autorização própria)

**Etapa 0, pré-requisitos (sem mudança funcional):**
- backup do banco;
- confirmar o usuário do serviço `netvision-api` e instalar a chave dedicada para ele (0600, dir 0700), sem mexer
  no Junos.

**Etapa 1, migration:**
- `prisma migrate deploy`. A migration é aditiva, já validada sobre dados existentes.
- Verificar: o enum contém `JUNIPER_DDOS_MITIGATION`, as duas tabelas existem e estão vazias, e `migrate status`
  está em dia.

**Etapa 2, release sem monitor e sem Telegram:**
- Drop-in com as variáveis da consulta (`DDOS_JUNIPER_LIBERAR_ENABLED=true`, SSH por chave, `SNMP_DEVICE_ID`), mais
  `DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED=false` e `DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED=false`.
- Restart de API e Web. Verificar:
  - painel e "Atualizar situação" manual (1ª coleta real);
  - Central sem alteração;
  - AUTO, F1A, MCP e VSI iguais.
- Coletas manuais não geram alertas com o monitor desligado.

**Etapa 3, monitor sem Telegram:**
- `MONITOR_ENABLED=true` e restart. A primeira coleta grava o `BASELINE` sem alerta; desviados aparecem na Central
  sem Telegram.
- Observar por pelo menos 24 h:
  - eventos e alarmes na Central;
  - `COLLECTION_UNAVAILABLE` e `skippedCycles`;
  - carga e logs de login no MX204.

**Etapa 4, Telegram:**
- (Opcional) aplicar o rótulo no n8n.
- `ALERT_MEDIA_ENABLED=true` e restart. A partir daí, cada entrada ou saída gera uma mensagem; o que já estava
  tratado não é reenviado.

## 10. Rollback

| De | Como | Efeito |
|---|---|---|
| Etapa 4 | `ALERT_MEDIA_ENABLED=false` + restart da API | para o Telegram; Central e monitor seguem |
| Etapa 3 | `MONITOR_ENABLED=false` + restart | para a consulta periódica; alarmes abertos continuam na Central (ACK manual) |
| Etapa 2 | remover os drop-ins da release de API/Web + `daemon-reload` + restart | volta à API `5a9a44e` e à Web `2c4dd70` |
| Etapa 1 | **não reverter** | migration aditiva e inerte sem a release; o valor de enum novo não é usado pelo código antigo; as tabelas novas ficam vazias ou órfãs, sem efeito. Para remover de fato, precisaria de migration própria (`DROP TABLE` × 2; valor de enum não sai sem recriar o tipo). Não recomendado. |

Sem a release nova, alarmes `JUNIPER_DDOS_MITIGATION` já criados continuam visíveis na Central antiga (rótulo cru do
tipo) e podem ser reconhecidos ou suprimidos normalmente.

## 11. Variáveis

| Variável | Padrão | Uso |
|---|---|---|
| `DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED` | desligado | liga a consulta periódica e os alertas |
| `DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS` | **60** | 15–3600 |
| `DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY` | MAJOR | CRITICAL, MAJOR, WARNING ou INFO |
| `DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED` | desligado | Telegram pelo canal de alarmes de rede |

Valores inválidos voltam ao padrão, com motivo no log. Continuam valendo as variáveis da consulta (SSH por chave) e
`DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID`, que é a âncora do alarme.

## 12. Testes

**Suítes completas (25/11):**
- **API:** 4728 ok, 80 pulados (inclui os 3 de Postgres, pulados sem banco), **0 falhas**.
- **Web:** 1579 ok, 1 falha antiga e conhecida (`snapshot-view.test.tsx`).
- **Typecheck e lint:** limpos nos arquivos alterados.
- **Laboratório Postgres:** 3/3 PASS.

Principais conjuntos:
- transições (17);
- monitor (28): fluxo completo, falhas, restart, mídia, concorrência, fila e timeout;
- persistência, payload e Central (9);
- integração com Postgres real (3, no laboratório);
- rotas e isolamento;
- Web: painel e bloco de alertas automáticos.
