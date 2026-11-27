# Retenção SNMP (History + Trends) — runbook de implantação e rollback

**Escopo:** migrar `InterfaceMetricSample` (≈ 27 GB, 86 M linhas) para o modelo History + Trends **sem DELETE**, sem alterar polling, AUTO, F1A, MCP,
mitigação ou Diagnóstico VSI. Nenhum passo abaixo foi executado em produção; cada um exige autorização explícita do responsável.
Arquitetura e decisões: `docs/SNMP_RETENCAO_HISTORY_TRENDS.md`. Todos os comandos rodam como `root` no servidor; o CLI **nunca imprime a URL do banco**.

Convenção: `R=/opt/netvision-snmp-retention/current/deploy/snmp-retention/snmp-retention.sh` (wrapper do CLI) e `REL=…/retention-release.sh`.
Tudo que escreve no banco exige `--execute`; sem ele o CLI só mostra o plano. Cada fase é **idempotente e retomável** (rodar de novo continua de onde parou).

## 0. Pré-requisitos (gates — todos devem ser PASS antes da fase 3)
| Gate | Como verificar | Critério |
|---|---|---|
| Espaço | `$R preflight` | veredito `OK` (rc 0). Com os números de 25/11/2026 exige **≈ 10,2 GiB livres** (5 GiB de piso + ≈ 4,7 GiB de pico em cota conservadora [cópia quente 1,4 + agregados ≤ 1,8 + WAL 1,1 + crescimento 0,45] + 10 % de margem); sem ampliar o volume o `preflight` devolve rc 75 |
| Backup lógico recente e verificado | rotina existente (cópia D:/H:) + verificação de restauração do catálogo | backup do dia, hash conferido, fora do servidor |
| Janela | — | poucos diagnósticos em andamento; operador presente no cutover (segundos de bloqueio do poller) |
| Papel do banco | `$R status` | papel da aplicação é dono da tabela e do banco (já verificado: `netvision`, não-superuser) |
| Sem outra execução | trava consultiva do CLI | `ERRO: outra execução…` = aguardar |

## 1. Instalação inativa do pacote (não altera banco nem serviços)
```
REL=/opt/netvision-snmp-retention/releases/<sha>/deploy/snmp-retention/retention-release.sh   # ou extrair só o script do pacote
bash retention-release.sh install netvision-snmp-retention-<sha>.tar.gz <sha256-do-pacote>   # confere hash, checa espaço, extrai em releases/<sha>
bash retention-release.sh link <sha>                                                       # current -> release
bash retention-release.sh units-install                                                    # copia service/timer; NÃO habilita
# arquivo de configuração (modo 0600): copiar a linha DATABASE_URL do ambiente da API SEM imprimir
grep -h '^DATABASE_URL=' <arquivo-env-da-API> > /etc/netvision-snmp-retention/retention.env.tmp && …   # operador; ver nota de segredos
```
Nota: `retention.env` contém `DATABASE_URL` e `RETENTION_MAINTAIN_ARGS=` (vazio = o timer **não descarta** nada). O pacote **não** troca a API nem reinicia serviços.
**Rollback desta fase:** `bash retention-release.sh unlink` e remover `/opt/netvision-snmp-retention` e `/etc/systemd/system/netvision-snmp-retention.*` (nada mais foi tocado).

## 2. Ordem de execução (tempos medidos no laboratório em PostgreSQL 18; produção: planejar o intervalo maior)
| # | Comando | O que faz | Espaço extra | Tempo lab → plano prod | Rollback |
|---|---|---|---|---|---|
| 1 | `$R preflight` | plano de espaço por fase (somente leitura) | 0 | segundos | — |
| 2 | `$R migrate --execute` | cria `InterfaceMetricHourly` e `InterfaceMetricRetentionDay` (aditivo) e registra a migration | ≈ 0 | < 1 s | `DROP TABLE` das 2 tabelas e `DELETE` da linha em `_prisma_migrations` |
| 3 | `$R prepare --execute` | tabela-sombra particionada + partições (vazias) | ≈ 0 | < 1 s | `DROP TABLE "InterfaceMetricSample_part" CASCADE` |
| 4 | `$R backfill-hot --execute` | **copia** os últimos 8 dias (≈ 4,4 M linhas) em lotes; ≤ 8 MiB/s de WAL | + ≈ 1,4 GiB (+ WAL até `max_wal_size`) | 314 s com limite de 8 MiB/s (4,6 M linhas) → **6–15 min** | `DROP` da sombra |
| 5 | `$R cutover --execute` | troca as tabelas numa transação (ACCESS EXCLUSIVE de segundos), copia o delta, passa a sequência | ≈ 0 | 2 s (com polling a 40 linhas/s sem erro) → **< 10 s** | `$R cutover-rollback --execute` (antes do `drop-legacy`) |
| 6 | `$R drain-legacy --execute` | agrega a legada dia a dia (ids por faixa), grava o livro-razão | + ≤ 1,8 GiB (agregados; cota superior) | ≈ 45 mil linhas/s ⇒ 86 M linhas ≈ 30 min → **45–90 min** | **retomar o mesmo comando** (idempotente; preserva os dias já agregados e verificados). Nada é apagado automaticamente; limpar as tabelas novas só por decisão e autorização explícitas |
| 7 | `$R verify-legacy` | contagem exata + amostras recalculadas pelo índice (somente leitura) | 0 | minutos | — |
| 8 | `bash $REL timer-enable` | liga `maintain` hora a hora (sem `--allow-drop`) | ≈ 17 MiB/dia | — | `timer-disable` |
| 9 | **só com autorização**: `$R drop-legacy --confirm-rows <N> --execute` | `DROP TABLE` da legada | **− ≈ 25 GiB** | 2 s (devolveu 2,3 GiB no lab) | **não há** (ver §4) |
| 10 | editar `RETENTION_MAINTAIN_ARGS=--allow-drop` | liga o descarte diário de partições expiradas e verificadas | − ≈ 165 MiB/dia | — | voltar o valor a vazio |
| 11 | `SNMP_LONG_HISTORY_ENABLED=true` + Web com períodos longos | habilita 30/90/180/365 d | 0 | restart da API (release com o código; **separada** da MAC) | `false` |

**Política de rollback/retomada (B2):** nenhum rollback apaga dados automaticamente — **não há `TRUNCATE`, `DELETE` nem `DROP` em fluxo automático ou de rotina**. Se uma fase for interrompida (queda, `kill`, rc 75, falta de espaço, erro), **liberar a causa e repetir o mesmo comando**: `backfill-hot` retoma pela marca-d'água da sombra (`ON CONFLICT DO NOTHING`), `drain-legacy` retoma de onde parou sem duplicar nem reduzir `rawCount`, `cutover` é uma transação (ou foi feito ou não foi). Os dados válidos já gravados (sombra, agregados, livro-razão) são preservados. Desfazer é sempre **manual e com autorização expressa**: antes do cutover, `DROP` da sombra/tabelas novas (só contêm cópias/derivados; a original não foi tocada); depois do cutover e até o `drop-legacy`, `cutover-rollback --execute` (devolve as linhas novas à original). Limpar agregados (`TRUNCATE`/`DELETE`) só se `verify-legacy` provar divergência e o responsável decidir, nunca por padrão.

Parada segura por espaço: o CLI aborta com **rc 75** (`DISK_LOW`) quando o livre cai abaixo do piso (`--min-free-gb`, padrão 5); nada fica pela metade — basta liberar/ampliar o disco e repetir o mesmo comando.
Interrupção (queda do processo, `kill`, reinício): repetir o mesmo comando; a trava consultiva é liberada pelo próprio PostgreSQL quando a sessão cai.

## 3. Verificações entre as fases
- Após #4: `status` mostra partições com linhas; `SELECT count(*)` da sombra ≈ legada (8 dias).
- Após #5: o poller continua gravando (contagem de `InterfaceMetricSample` crescendo, API sem erros 5xx); gráficos de 15 min–7 d e tráfego atual dos enlaces/mapas normais; alarmes seguem avaliando janelas de 30/60/120 min.
- Após #6/#7: `verify-legacy` → `ok: true` e `exact == ledgerSum`; `status` → `ledgerVerified == ledgerDays`.
- Após #8: primeira rodada do timer: `journalctl -u netvision-snmp-retention` sem erro; dias quentes fechados/verificados em até 24 h.

## 4. Condições para autorizar o `drop-legacy` (descarte definitivo da tabela antiga)
Todas verdadeiras e registradas no relatório da janela:
1. `verify-legacy` → `ok: true` na **véspera ou no mesmo dia**, com o número exato de linhas informado a `--confirm-rows`.
2. Backup lógico **verificado** (restauração de catálogo/estrutura testada) e cópia fora do servidor; decisão explícita de que o bruto com mais de 8 dias passa a existir **somente como agregado horário** (min/avg/max/contagem).
3. Cutover concluído há ≥ 24 h sem erro de poller/API; `cutover-rollback` deixou de ser necessário.
4. Pelo menos 1 rodada completa do timer (`maintain`) sem erros e todos os dias quentes com `verifiedAt`.
5. Gráficos de 30/90/180/365 d homologados em laboratório/pré-produção com a flag ligada e comparados ao esperado.
6. Responsável autoriza por escrito o `drop-legacy` e o espaço livre atual ≥ piso (o `DROP` só devolve espaço).

## 5. Rollback por fase (resumo)
| Situação | Ação | Perda de dados |
|---|---|---|
| Qualquer fase antes do cutover | `DROP` da sombra e/ou das 2 tabelas novas | nenhuma (a tabela original não foi tocada) |
| Após o cutover, antes do `drop-legacy` | `$R cutover-rollback --execute` (devolve à original as linhas gravadas depois da troca; restaura nomes e a posse da sequência) | nenhuma |
| Descarte contínuo indesejado | `RETENTION_MAINTAIN_ARGS=` vazio (ou `timer-disable`) | nenhuma (partições se acumulam) |
| Períodos longos | `SNMP_LONG_HISTORY_ENABLED=false` | nenhuma |
| Após o `drop-legacy` | a tabela particionada é compatível com a API; o bruto > 8 dias só existe como agregado | restaurar do backup se necessário |

## 6. Espaço (números de 25/11/2026; ver relatório de preparação)
Livre medido em 25/11 ≈ 5,0–5,6 GiB, piso 5 GiB → **insuficiente**. Política DEFINITIVA: **7 dias de amostras originais** (janela quente 8 dias; pico extra ≈ 4,7 GiB; `preflight` exige ≈ 10,2 GiB). Cenários (livre medido 5,0 GiB; `lvextend -L +5G` usa os 5,00 GiB que já existem no VG e rende ≈ +4,67 GiB): **(a) só LV +5 GiB** ⇒ ≈ 9,7 GiB livres: `preflight` INSUFICIENTE (faltam ≈ 0,5 GiB) e o menor livre no pico seria ≈ 5,0 GiB — **não usar sozinho**; **(b) LV +5 GiB + limpeza de ≈ 1,1 GiB já mapeada** ⇒ ≈ 10,8 GiB livres: `preflight` OK, menor livre no pico ≈ 6,1 GiB (≈ 1,1 GiB acima do piso), ≈ 6,6–7,0 GiB após 24 h de observação (consumo ≈ 0,3–0,45 GiB/dia com as duas tabelas ⇒ o `drop-legacy` deve ocorrer em até ≈ 3 dias; piso de 5 GiB em ≈ 4–5 dias); **(c) +10 GiB de disco virtual** ⇒ ≈ 14,6 GiB, menor livre no pico ≈ 9,9 GiB. **Recomendado: (b)** — não exige ampliar o disco virtual nem mexer na reserva do ext4. Ações do responsável; **não** fazem parte do pacote.

## 7. Operação permanente: manutenção automática (timer)

Cada passo abaixo exige autorização. Nada habilita o descarte sozinho: `RETENTION_MAINTAIN_ARGS` vazio = **nenhuma partição é apagada**.
`R=/opt/netvision-snmp-retention/current/deploy/snmp-retention/snmp-retention.sh`, `REL=…/current/deploy/snmp-retention/retention-release.sh`.

### 7.1 O que cada rodada faz (`maintain`, de hora em hora, minuto 17)
1. Cria as partições que faltam para hoje + 14 dias (um dia em conflito não impede os outros).
2. Reagrega as 4 últimas horas fechadas.
3. Agrega e verifica os dias completos (2 h de folga após a meia-noite UTC = 23:00 local), inclusive linhas que tenham caído na DEFAULT.
4. Só com `--allow-drop`: apaga partições terminadas há mais de 7 dias + 24 h **e** verificadas, uma por transação, reconferindo bruto == livro-razão == agregados.
   O descarte fica bloqueado (`dropBlocked`) se a tabela legada existir, se qualquer agregação da rodada falhar ou **se o espaço livre estiver abaixo do piso**.
   Com pouco espaço nada é apagado automaticamente, até que a política definitiva seja aprovada.

### 7.2 Instalação (sem habilitar)
```
bash <script> install netvision-snmp-retention-<sha>.tar.gz <sha256>   # recusa hash errado, release repetida ou falta de espaço
bash <script> link <sha>              # current -> nova; previous -> anterior
bash <script> units-install           # copia service/timer; NÃO habilita (retention.env existente é preservado)
$R plan  --min-free-gb 1              # somente leitura: o que a primeira rodada fará
$R health --min-free-gb 1             # somente leitura (antes da 1ª rodada, "dias_fechados_verificados" reprova: esperado)
```

### 7.3 Primeiro ciclo (manual, supervisionado)
```
systemctl start netvision-snmp-retention.service        # roda UMA vez, pelo mesmo caminho do timer
journalctl -u netvision-snmp-retention -n 80 --no-pager
cat /var/log/netvision-snmp-retention/last-run.json
bash $REL health                                        # esperado: todas ok (rc 0)
```
Aceite: resultado `ok`; um dia verificado por partição encerrada; partições até hoje + 14; DEFAULT vazia; nenhuma partição apagada; polling sem erro.
Na produção de 27/11 há ~10 dias quentes a fechar (estimativa: poucos minutos). Para dividir: `$R maintain --execute --min-free-gb 1 --max-days 3`.

### 7.4 Habilitar o agendamento
```
bash $REL timer-enable
systemctl list-timers netvision-snmp-retention.timer
```
Conferir depois de 2 rodadas e na manhã seguinte (fechamento do dia anterior).

### 7.5 Ligar o descarte (autorização separada; só depois do `drop-legacy`)
`$R plan` lista as partições expiradas e o motivo de eventual bloqueio. Ao editar `/etc/netvision-snmp-retention/retention.env` para
`RETENTION_MAINTAIN_ARGS=--allow-drop`, a **primeira rodada já apaga todas as partições com mais de 8 dias** que estiverem verificadas.

### 7.6 Resultados e o que fazer
| rc / resultado | Significado | Ação |
|---|---|---|
| 0 `ok` | rodada completa | — |
| 3 `skipped_locked` | outra execução da retenção em andamento | nada; se repetir por horas, procurar o processo/sessão que segura a trava |
| 4 `attention` | concluiu, com pendências em `problems`, `dropBlocked` ou `dropSkipped` | ler `last-run.json`; a unidade aparece em `systemctl --failed` |
| 75 `disk_low` | abaixo do piso: não agregou nem descartou (retomável) | liberar/ampliar espaço (decisão humana); a próxima rodada retoma |
| 1 `failed` | erro (ex.: banco indisponível) | ler `error`; repetir é seguro |
| 143 `interrupted` | parada/timeout | repetir é seguro |

Linhas na DEFAULT: indicam que o agendamento ficou parado além da cobertura. São agregadas, mas **não** são movidas nem apagadas automaticamente.
Se forem do dia corrente, a partição desse dia não pode ser criada; as dos dias seguintes são. A correção (mover linhas) é manual e exige autorização.

### 7.7 Rollback do agendamento
```
bash $REL timer-disable      # para o agendamento (nada se perde; partições se acumulam)
bash $REL units-remove       # remove service/timer; mantém releases, retention.env e registros
bash $REL unlink             # volta "current" para a release anterior
```
Nenhum rollback apaga dados. Partições já descartadas só existem como agregados (e nos backups).
Prazo: o agendamento (ou uma rodada manual) precisa estar ativo antes de **10/12/2026**, fim da cobertura de partições criada na migração.
