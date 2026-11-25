# Retenção SNMP (History + Trends) — runbook de implantação e rollback

**Escopo:** migrar `InterfaceMetricSample` (≈ 27 GB, 86 M linhas) para o modelo History + Trends **sem DELETE**, sem alterar polling, AUTO, F1A, MCP,
mitigação ou Diagnóstico VSI. Nenhum passo abaixo foi executado em produção; cada um exige autorização explícita do responsável.
Arquitetura e decisões: `docs/SNMP_RETENCAO_HISTORY_TRENDS.md`. Todos os comandos rodam como `root` no servidor; o CLI **nunca imprime a URL do banco**.

Convenção: `R=/opt/netvision-snmp-retention/current/deploy/snmp-retention/snmp-retention.sh` (wrapper do CLI) e `REL=…/retention-release.sh`.
Tudo que escreve no banco exige `--execute`; sem ele o CLI só mostra o plano. Cada fase é **idempotente e retomável** (rodar de novo continua de onde parou).

## 0. Pré-requisitos (gates — todos devem ser PASS antes da fase 3)
| Gate | Como verificar | Critério |
|---|---|---|
| Espaço | `$R preflight` | veredito `OK` (rc 0). Retenção de 5 dias, números de 25/11/2026: pico extra ≈ **4,4 GiB** em cota conservadora (cópia quente 1,0 + agregados ≤ 1,8 + WAL 1,1 + crescimento 0,45) ⇒ **≈ 9,8 GiB livres** para iniciar (piso 5 GiB + 10 % de margem); sem ampliar o volume o `preflight` devolve rc 75. Se toda a janela for feita numa sentada, `--window-days 0.25 --other-growth-mb 100` ⇒ ≈ 9,5 GiB |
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
| 4 | `$R backfill-hot --execute` | **copia** os últimos 6 dias (≈ 3,3 M linhas) em lotes; ≤ 8 MiB/s de WAL | + ≈ 1,0 GiB (+ WAL até `max_wal_size`) | 300–314 s com limite de 8 MiB/s (4,6 M linhas; com 6 dias ≈ 3,3 M ⇒ ≈ 4 min) → **5–12 min** | `DROP` da sombra |
| 5 | `$R cutover --execute` | troca as tabelas numa transação (ACCESS EXCLUSIVE de segundos), copia o delta, passa a sequência | ≈ 0 | 2 s (com polling a 40 linhas/s sem erro) → **< 10 s** | `$R cutover-rollback --execute` (antes do `drop-legacy`) |
| 6 | `$R drain-legacy --execute` | agrega a legada dia a dia (ids por faixa), grava o livro-razão | + ≤ 1,8 GiB (agregados; cota superior) | ≈ 45 mil linhas/s ⇒ 86 M linhas ≈ 30 min → **45–90 min** | `DELETE` não é necessário: agregados são aditivos (`TRUNCATE` das 2 tabelas novas se abortar a migração) |
| 7 | `$R verify-legacy` | contagem exata + amostras recalculadas pelo índice (somente leitura) | 0 | minutos | — |
| 8 | `bash $REL timer-enable` | liga `maintain` hora a hora (sem `--allow-drop`) | ≈ 17 MiB/dia | — | `timer-disable` |
| 9 | **só com autorização**: `$R drop-legacy --confirm-rows <N> --execute` | `DROP TABLE` da legada | **− ≈ 25 GiB** | 2 s (devolveu 2,3 GiB no lab) | **não há** (ver §4) |
| 10 | editar `RETENTION_MAINTAIN_ARGS=--allow-drop` | liga o descarte diário de partições expiradas e verificadas | − ≈ 165 MiB/dia | — | voltar o valor a vazio |
| 11 | `SNMP_LONG_HISTORY_ENABLED=true` + Web com períodos longos | habilita 30/90/180/365 d | 0 | restart da API (release com o código; **separada** da MAC) | `false` |

Parada segura por espaço: o CLI aborta com **rc 75** (`DISK_LOW`) quando o livre cai abaixo do piso (`--min-free-gb`, padrão 5); nada fica pela metade — basta liberar/ampliar o disco e repetir o mesmo comando.
Interrupção (queda do processo, `kill`, reinício): repetir o mesmo comando; a trava consultiva é liberada pelo próprio PostgreSQL quando a sessão cai.

## 3. Verificações entre as fases
- Após #4: `status` mostra partições com linhas; `SELECT count(*)` da sombra ≈ legada (6 dias).
- Após #5: o poller continua gravando (contagem de `InterfaceMetricSample` crescendo, API sem erros 5xx); gráficos de 15 min–7 d e tráfego atual dos enlaces/mapas normais; alarmes seguem avaliando janelas de 30/60/120 min.
- Após #6/#7: `verify-legacy` → `ok: true` e `exact == ledgerSum`; `status` → `ledgerVerified == ledgerDays`.
- Após #8: primeira rodada do timer: `journalctl -u netvision-snmp-retention` sem erro; dias quentes fechados/verificados em até 24 h.

## 4. Condições para autorizar o `drop-legacy` (descarte definitivo da tabela antiga)
Todas verdadeiras e registradas no relatório da janela:
1. `verify-legacy` → `ok: true` na **véspera ou no mesmo dia**, com o número exato de linhas informado a `--confirm-rows`.
2. Backup lógico **verificado** (restauração de catálogo/estrutura testada) e cópia fora do servidor; decisão explícita de que o bruto com mais de 6 dias passa a existir **somente como agregado horário** (min/avg/max/contagem).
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
| Após o `drop-legacy` | a tabela particionada é compatível com a API; o bruto > 6 dias só existe como agregado | restaurar do backup se necessário |

## 6. Espaço (números de 25/11/2026; ver relatório de preparação)
Livre medido em 25/11 ≈ 5,0–5,6 GiB, piso 5 GiB → **insuficiente** (a limpeza de ≈ 1,1 GiB não basta). Opção SEM ampliar o disco virtual: **`lvextend -r -L +5G /dev/ubuntu-vg/ubuntu-lv`** (online; usa os 5,00 GiB que já existem no VG) ⇒ livre ≈ 9,7 GiB, menor livre no pico ≈ 5,3–5,6 GiB (acima do piso). **Margem maior:** somar a limpeza de ≈ 1,1 GiB (pico mínimo ≈ 6,4 GiB) ou +10 GiB de disco virtual (≈ 10,2 GiB). Não reduzir a reserva do ext4. Ações do responsável; **não** fazem parte do pacote.
