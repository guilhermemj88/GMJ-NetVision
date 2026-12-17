# Juniper MX204 → NetVision → n8n/Telegram — release pronta (01/12/2026, UTC−3)

**Nada foi publicado.** Sem deploy, migration, restart, SSH ao MX204, mensagem real ou mudança em equipamento. No servidor NetVision só houve leitura. Em laboratório o fluxo completo passa **88/88**; em produção a integração **não existe ainda**.

## 1. Recuperado do projeto anterior
- `1f6f8e2` (branch `feature/ddos-juniper-painel-mx204`), com `be19448`/`e9213cc`/`253d152` já nela como `ac363ab`/`1760941`/`14eb909`.
- Script revisado (SHA-256 `84b35f1b…`), chave Ed25519 no servidor, leitura SNMP validada, laboratório de migration e relatórios.

## 2. Já estava pronto
Parser, consulta SSH só por chave com conferência do hash e da host key, consulta manual, monitor de 60 s, estado no PostgreSQL, entrada e recuperação, baseline, painel com RX/TX e envio pelo canal `NETWORK_ALARMS` (n8n).

Valores de `SITUACAO` confirmados no código do script: `normal` e `DESVIADO (mitigacao)`. `MODO` (`observar`, `desviar`, `desativado`, `sem macro`) não decide nada.

## 3. Corrigido ou acrescentado
| Problema em `1f6f8e2` | Agora |
|---|---|
| **Saída cortada** (só cabeçalho ou parte da tabela) contava como completa e geraria **recuperação falsa** | exige a última linha que o script imprime; testado com corte em cada byte |
| **Alarme do tipo novo quebra leitores antigos do mesmo banco.** Comprovado: `Value 'JUNIPER_DDOS_MITIGATION' not found in enum 'AlarmType'`. Afetaria as prévias ddos-preview, mapvisualv2 e weathermap, o MCP principal e o próprio retorno para `f81158b` | gravação na Central desligada por padrão; o roteiro exige 0 alarmes desse tipo e o retorno os retira, se houver |
| Queda do banco no meio da gravação repetia eventos | estado, evento e notificação na mesma transação |
| Cliente sem interface SNMP não gerava Telegram | gera |
| Timeout do n8n era repetido (mensagem duplicada) | resultado incerto não se repete sozinho; um ADMIN reenvia |
| Falha de coleta só em memória | registrada no histórico, uma vez por período, e sobrevive ao restart |
| Ligar/desligar exigia reiniciar a API | duas chaves independentes na Web (ADMIN, com confirmação), **desligadas por padrão**; o ENV é o teto |
| Mensagem afirmava o horário da entrada | "Detectado em" + última observação anterior; baseline diz "início desconhecido" |
| Primeira coleta cortada viraria baseline | não vira |
| Leitura de amostras varreria todas as partições | limitada a 24 h |
| Teste da Central no `shared` quebrado | corrigido |
| Scripts de publicação inexistentes | `91-juniper-ddos-release.sh` e `publicar.sh` |

A tela mostra: estado do monitor, clientes, modo, situação, última coleta válida, mitigações ativas, histórico paginado, resultado de cada Telegram, chaves e reenvio. A consulta manual funciona com o monitor desligado e, nesse caso, não grava nada.

## 4. Branch e commits
Worktree `D:\netvision-noite\juniper-ddos\src`, branch `release/juniper-ddos-01-12`, sem push. Base: `2905f19` (VSI/MAC sobre `f81158b`/`fb855a4`, com P0-3).

| Commit | Conteúdo |
|---|---|
| `4b4353a` | junção de `1f6f8e2` (sem conflito) |
| `468805a` | correções da tabela acima |
| `141b297` | teste da Central |
| `795be53` | Central desligada por padrão — **commit do pacote** |
| seguinte | scripts, laboratório e documentação (não muda o pacote) |

Em relação a `2905f19`, nada muda em AUTO, F1A, MCP, segurança, SNMP ou worker: no código compartilhado só `routes.ts` (+91 linhas, sem remover) e tipos.

## 5. Testes
| Conjunto | Resultado |
|---|---|
| API completa | 5.007 passam, 0 falhas, 118 pulados |
| Web completa | 1.732/1.732 |
| shared | 222/222 |
| PostgreSQL 18 (dos pulados) | 108 passam, 7 pulados, 1 falha que já existe na base (`fast-poller-lease` exige arquivo externo) |
| Junção com a segurança `fa48998` (descartável) | sem conflito; 5.035 passam, 0 falhas |
| `tsc` | Web e shared 0; API 20 erros antigos, iguais aos da base |
| Lint dos arquivos alterados, builds | sem erros; API reproduzível (2 compilações idênticas) |
| **Ensaio completo** | **88/88** |

Ensaio: container sem rede, pacotes reais de produção e os novos, API em modo real, PostgreSQL 18, MX204 falso (SSH real) e n8n falso (HTTP real). Cobre normal, mitigado, recuperação, vários clientes, modo observar, SSH fora, timeout, saída cortada, script alterado, restart da API e do PostgreSQL, duplicidade, n8n com erro, n8n sem resposta, reenvio, permissões, chaves, sigilo, migration que falha no meio, retorno automático e manual.

Limites: o MX204 e o n8n são falsos; a tela foi testada por componente, sem conferência visual; em produção a saída por SSH do script nunca foi executada (só o checksum).

## 6. Produção agora (leitura, 01/12 10:37)
- API `f81158b`, Web `fb855a4`, 49 migrations, 29 GiB livres. VSI/MAC `2905f19` **não** publicada.
- Integração Juniper: nada instalado (sem tabelas, sem variáveis, sem chave em `/etc/netvision`).
- Pré-requisitos conferidos: chave `CES0BV1e…` válida, MX204 e as três interfaces com amostras frescas, canal `NETWORK_ALARMS` ativo (último envio real 29–30/11), todos os comandos e drop-ins esperados.
- **AUTO continua sem avaliar desde 03:28** (~7 h). Reiniciar a API, inclusive ao publicar esta release, **religa o AUTO**. O defeito é conhecido e não faz parte desta release; pode repetir a cada reinício do PostgreSQL. O monitor Juniper não sofre dele (testado).
- **Lote VSI vence hoje 16:47.** Não renovar na `f81158b`: concede MAC aos 7.
- Último backup: 29/11. O roteiro recusa a migration sem um backup de menos de 24 h.

## 7. Pacote (`D:\netvision-noite\juniper-ddos\pacote\staging`)
| Arquivo | SHA-256 |
|---|---|
| `91-juniper-ddos-release.sh` | `3e6dd30542e8f5ae9a102d4d6adf7ebe61f49dc6db3fdfe298d52ae7eb54d0c8` |
| `netvision-single-pilot-api-795be53….tar.gz` | `e18afd21e7521cd1a4071461febb666152586c9a10ddba02f28c339713df350c` |
| `netvision-web-vsi-readonly-795be53….tar.gz` | `bd5b988ed5995cdfaed446a73fd414c2f510949007e1650250354c64920bf787` |
| `release.env.sh` | `569e2e651ab26c591141d2bacfd31ef8eabc1462f000bc35ea344d9b0d54e71d` |

O pacote **inclui a VSI/MAC**. Aceita duas bases: produção atual (exige `--com-vsi-mac`) ou `2905f19` já publicada. Qualquer outra base é recusada sem escrever. Depois dele, o pacote MAC sozinho não deve mais ser usado.

| Etapa | Comando (`bash publicar.sh …`) | Efeito |
|---|---|---|
| 1 | `conferir` | copia o pacote para `/home` e confere |
| 2 | `backup` | mostra os comandos do backup externo (roteiro restaurado em 29/11) |
| 3 | `instalar --execute` | releases ao lado, sem restart |
| 4 | `config --execute` | cópia da chave (root 0600) e variáveis sem segredo |
| 5 | `migrar --execute` | 4 tabelas + 1 valor de enum, numa transação, API no ar |
| 6 | `publicar --com-vsi-mac --execute` | troca API (~10 s) e Web (~21 s); MCPs reiniciam junto; **monitor e Telegram desligados** |
| 7 | Web: "Atualizar situação" | 1ª execução real do script, sem argumentos |
| 8 | Web: "Ligar monitor" | baseline; consulta a cada 60 s |
| 9 | observar 24 h (`verificar`) | — |
| 10 | Web: "Ligar Telegram" | só os eventos seguintes são enviados |

Sem `--execute` cada etapa só mostra o plano. A etapa 6 volta sozinha se algo reprovar.

## 8. Rollback
| Situação | Ação |
|---|---|
| Só parar | Web "Desligar monitor"/"Desligar Telegram", ou `publicar.sh desligar --execute` (no banco, **sem restart**; vale em até 60 s) |
| Voltar o código | `publicar.sh voltar --execute`: desliga as chaves, remove os drop-ins e volta a `f81158b`/`fb855a4` (ou `2905f19`). Testado duas vezes, inclusive com alarme do tipo novo plantado |
| Migration | fica: só acrescenta e a API antiga não a usa (testado). Não reverter |
| Chave | remover `/etc/netvision/keys/mx204-ddos` (a original não muda) |

## 9. Pendências para a homologação real
1. Primeira execução real de `op ddos_liberar.py` pela tela: confirmar que a saída chega inteira por SSH.
2. Conferência visual da tela.
3. Ver uma mitigação real ponta a ponta. Não há como simulá-la sem o equipamento desviar um cliente.
4. Decidir a Central de Alertas: exige antes atualizar ou desligar ddos-preview, mapvisualv2, weathermap e o MCP principal.
5. Opcional no n8n (não aplicado): `n8n-ajuste-opcional.js` tira o cabeçalho genérico "ALARME ABERTO". Sem ele a mensagem já sai completa, com esse cabeçalho acima do texto.
6. Se a API passar a rodar sem root (`fa48998`), repetir a etapa 4: o dono da chave muda.
7. Se `ddos_liberar.py` mudar no MX204, a consulta para (não executa) até nova revisão.

## 10. Próxima autorização
Etapas 1 a 6, numa janela, com a publicação da VSI/MAC junto e ciente de que o restart religa o AUTO. Depois, uma autorização para cada: etapa 7, etapa 8 e etapa 10.
