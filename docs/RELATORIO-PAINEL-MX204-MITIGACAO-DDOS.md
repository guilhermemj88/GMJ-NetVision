# Painel "Juniper MX204 — Clientes e Mitigação DDoS"

Branch `feature/ddos-juniper-painel-mx204`. Base: `5a9a44e` (API de produção). A Web dessa base é idêntica à
`2c4dd70` (Web de produção): nenhum arquivo de `apps/web` ou `packages/shared` muda entre as duas.
Commits: `ac363ab`, `1760941` e `14eb909` (cherry-pick limpo de `be19448`, `e9213cc` e `253d152`), mais o commit
do painel. Desenvolvimento **local**: nenhum SSH, deploy ou restart.

## O que o painel mostra

Fica em BGP → MITIGAÇÃO DDoS, abaixo dos cartões:

| Coluna | Fonte | Observação |
|---|---|---|
| CLIENTE, INTERFACE | script (`op ddos_liberar.py`) | valores literais |
| RX, TX | SNMP (poller existente) | Mbps/Gbps; RX = entra no MX204 pela interface, TX = sai |
| MODO | script | **configurado** na macro (`desviar`, `observar`, `desativado`, `sem macro`) |
| SITUAÇÃO | script | **reportada** na consulta (`normal`, `DESVIADO (mitigacao)`) |
| ÚLTIMA COLETA | SNMP | horário da última amostra válida, idade ("há 2 min 30 s"), estado (recente / desatualizada / sem amostra) e intervalo **observado** entre as últimas amostras da interface |
| Gráfico | SNMP | abre o histórico da interface (componente `MetricCharts` existente: 15m a 7d) |

As duas fontes aparecem em blocos separados:
- **Tráfego (SNMP):** inclui o estado da fonte, a última coleta, o intervalo **observado** entre amostras e o limiar
  de desatualização. O painel não exibe o intervalo configurado do poller;
- **Situação (SSH):** inclui a última consulta, o destino, a host key, o hash e o botão **Atualizar situação**.

Quando a situação muda de uma consulta para a seguinte, o painel avisa: por exemplo,
"CETRO: situação normal → DESVIADO (mitigacao)". A linha correspondente ganha "alterada (antes: …)".
A saída original do script fica em "Saída original do script (evidência técnica)".

Só o literal `DESVIADO (mitigacao)` recebe destaque visual. "normal" não é traduzido como "sem ataque".
Não há campo de cliente nem ação de ativar, liberar ou retirar mitigação.

Evidência visual (dados **fictícios**, página de preview temporária e não versionada):
`C:\projetos\artifacts\ddos-juniper-liberar\painel-mx204-preview.png` e `painel-mx204-evidencia.png`.

## Tráfego SNMP: o que existe e como é reutilizado

- O poller convencional (`SnmpPoller`) já coleta
  `ifHCIn/OutOctets` de **todas** as interfaces descobertas de cada host com SNMP habilitado. Ele grava
  `Interface` (o nome vem de `ifName`) e `InterfaceMetricSample` (rxBps/txBps).
- No Junos, a unidade lógica aparece no IF-MIB com `ifName` igual ao nome impresso pelo script (`ae0.3530`).
- O painel **não cria polling**. A nova rota `GET /api/bgp/mitigation/juniper-liberar/traffic` só lê o banco:
  - o host do inventário, via `getHost`, sem credenciais;
  - a última amostra válida, pelo mesmo caminho da tela de interfaces.

  O histórico usa a rota existente `/api/interfaces/:id/history`.
- **Intervalo observado:** para cada interface associada, a API lê os horários das últimas 7 amostras gravadas.
  O leitor `juniper-ddos-liberar-sample-times.ts` faz só `findMany` pelo índice `(interfaceId, timestamp)`.
  Ela calcula mediana, mínimo e máximo dos intervalos. O histórico agregado do gráfico não serve, porque arredonda
  para baldes de 1 min. Em produção (24/11) o intervalo real foi de 330 a 508 s, mediana 390 s, e não 60 s;
  a investigação futura está em `INVESTIGACAO-FUTURA-INTERVALO-POLLER-SNMP.md`.
- **Associação, conferida antes de mostrar tráfego:**
  1. O host `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID` precisa ser Juniper e ter SNMP habilitado.
  2. O `managementIp`, `ssh.host` ou `snmp.host` desse host precisa ser igual a `DDOS_JUNIPER_LIBERAR_SSH_HOST`.
  3. A interface do script precisa corresponder a **exatamente uma** interface com `name` idêntico.
     Não há aproximação por caixa, descrição, alias, prefixo nem interface física `ae0`.

  Sem correspondência o estado é `NOT_FOUND`; com várias, `AMBIGUOUS`; com `-`, `NO_INTERFACE`. Nesses casos
  nenhum tráfego é exibido.
- **Qualidade** (limiar `DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS`, padrão 1200 s = 20 min):
  - `FRESH` / "recente": idade da última amostra válida **até** o limiar;
  - `STALE` / "desatualizada": acima do limiar. O valor continua visível, esmaecido e com o rótulo "desatualizado";
  - `NO_SAMPLES` / "sem amostra": interface encontrada, sem amostra válida.

### Validação em produção (24/11/2026, somente leitura)

O banco da IMPLANTAR confirmou:
- o MX204 está com SNMP `CONNECTED`;
- `ae0.3530` (ifIndex 623), `ae0.3078` (704) e `ae0.3505` (624) existem, são únicas e têm amostras recentes e
  histórico; há 22 unidades `ae0.*`;
- o vínculo pelo IP confere (todos os campos de endereço são `45.168.203.250`);
- não há expurgo de `InterfaceMetricSample` (25 GB).

Relatório: `C:\projetos\artifacts\ddos-juniper-liberar\RELATORIO-VALIDACAO-SNMP-MX204-20261124.md`.

## Variáveis de ambiente

As da consulta SSH estão em `RELATORIO-DDOS-JUNIPER-LIBERAR-CONSULTA.md`. Para o tráfego há uma nova:

| Variável | Valor |
|---|---|
| `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID` | `host-31edc946-cc8d-49b1-9330-12fb04f4bd37` |
| `DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS` | opcional; padrão `1200` (20 min), faixa 60–86400 |

Valores malformados não derrubam a API:
- um id inválido deixa a fonte `NOT_CONFIGURED`;
- um limiar inválido volta para 1200 s.

Nos dois casos o motivo vai para o log.

## Plano de instalação (cada passo com autorização própria)

1. **Verificação somente leitura**: rodar as consultas SQL acima e confirmar o usuário do serviço `netvision-api`.
2. **Chave**: instalar uma cópia da chave dedicada com dono igual ao usuário da API, por exemplo
   `/etc/netvision/keys/mx204-ddos/id_ed25519` (pasta 0700, arquivo 0600). Nada muda no Junos.
3. **Teste da biblioteca ssh2 no MX204**: com a factory desta branch, só `file checksum sha-256 …`; esperado o hash
   `84b35f1b…`.
4. **Build** da API e da Web desta branch, em releases novas (`cp -al` da release atual, como nas anteriores).
5. **Drop-ins**:
   - API: nova release + variáveis `DDOS_JUNIPER_LIBERAR_*`, inicialmente com `ENABLED=false`;
   - Web: nova release.
6. **Restart** da API e da Web. O MCP reinicia junto com a API (`Requires=`). Verificar:
   - `/api/health`;
   - a aba MITIGAÇÃO DDoS com o painel BLOQUEADO e o tráfego vazio;
   - AUTO, F1A, MCP e Diagnóstico VSI sem alteração.
7. **Ativação**: `ENABLED=true` + restart da API + uma consulta manual ("Atualizar situação").
   Conferir as linhas, a associação SNMP e a evidência. Confirmar se o Junos aceita `op ddos_liberar.py`.

## Rollback

- **Desligar só a consulta SSH:** `DDOS_JUNIPER_LIBERAR_ENABLED=false`, ou remover o drop-in de variáveis, e
  restart da API. O painel fica BLOQUEADO; nada mais muda.
- **Voltar à versão anterior:** remover os drop-ins desta release da API e da Web, `daemon-reload` e restart.
  A API volta à `5a9a44e` e a Web à `2c4dd70`. Não há migration, tabela nem dado gravado: o resultado fica só em
  memória.
- **Chave:** se a chave foi copiada, pode ser apagada no rollback. A chave pública continua autorizada no Junos até
  remoção explícita, que é uma mudança de configuração do MX204 e precisa de autorização própria.

## Testes

- **API** (suíte completa): 4644 ok, 77 pulados, 0 falhas. O módulo DDoS tem 174 testes:
  - associação exata cliente → interface (caixa, descrição, alias, prefixo, física, duplicada);
  - RX/TX, FRESH/STALE/NO_SAMPLES;
  - estados da fonte SNMP;
  - mudança de situação e saída vazia;
  - hash e host key;
  - isolamento (o tráfego não usa cofre, SNMP nem SSH).
- **Web** (suíte completa): 1559 ok, 1 falha antiga (`snapshot-view.test.tsx`). O painel tem 17 testes e o
  formatador de unidades 12. Cobrem:
  - colunas, unidades e "desatualizado";
  - fontes separadas e gráfico da interface certa;
  - tráfego de outra coleta não associado;
  - SNMP indisponível e API de tráfego fora;
  - mudança de situação;
  - ausência de ações;
  - erros de SSH, host key, script e saída;
  - VIEWER e intervalo mínimo.
- Typecheck limpo na Web; na API, sem erros nos arquivos alterados. Lint limpo.
