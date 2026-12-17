# UPLINKS BGP — Fase 1 (histórico) e operação atual

> **Estado atual:** o dashboard `UPLINKS BGP` está publicado dentro do módulo **GRÁFICOS** na IMPLANTAR (versão 4, 372 painéis, operadora IMPLANTAR) e é editável/consultável conforme RBAC. A documentação operacional vigente está em [`GRAFICOS_OPERACAO.md`](./GRAFICOS_OPERACAO.md) e [`GRAFICOS_MODULO.md`](./GRAFICOS_MODULO.md). Este documento preserva a arquitetura da Fase 1 e o catálogo por operadora.

## Objetivo

Centralizar em uma única página a borda BGP externa da operadora: trânsitos IP, IXs
(localidades, route servers e peerings bilaterais), PNIs, peerings privados, tráfego
RX/TX dos enlaces canônicos, prefixos recebidos, estado/uptime das sessões, quedas e
restabelecimentos, óptica e utilização quando disponíveis.

A Fase 1 **não publica** em produção, **não** cria migrations, **não** altera coletores
SNMP, **não** dispara SSH automático, **não** executa ações administrativas e **não**
envolve AION/HERMES.

## Arquitetura

- **Motor genérico** (`apps/web/src/components/uplinks/uplinks-model.ts`):
  classificação, frescor, qualidade, correlação por endpoint e resolução de grupos.
  Não contém IDs da IMPLANTAR nem depende do Grafana.
- **Catálogo declarativo por operadora**
  (`apps/web/src/components/uplinks/catalogs/implantar.ts`): ASNs internos/trânsito,
  route servers, prefixos de alias de IX, termos de PNI, hosts de peering/cliente e
  grupos com enlaces canônicos/membros ópticos. Outras operadoras adicionam um perfil
  próprio; sem perfil o dashboard exibe indisponibilidade explícita e não consulta BGP.
- **Navegação**: UPLINKS BGP e CLIENTES são dashboards independentes dentro do módulo
  **GRÁFICOS**, selecionáveis na barra lateral e no seletor do módulo. Não ocupam a
  navegação principal; os atalhos `?view=uplinks-bgp`/`?view=uplinks` e
  `?view=clientes`/`?view=clients` continuam abrindo o módulo com o dashboard certo
  (`?view=charts&dashboard=uplinks-bgp` também é aceito).
- **Painéis** (`apps/web/src/components/uplinks/uplinks-panels.ts`): tráfego RX/TX,
  utilização (somente quando a capacidade é real), tráfego agregado por operadora
  (soma multi-interface já existente no `ChartQueryService`) e histórico de prefixos
  recebidos por família, por sessão canônica.
- **UI** (`apps/web/src/components/uplinks/uplinks-workspace.tsx`,
  `uplinks-session-table.tsx`, `uplinks.css`): reutiliza `ChartPanel`,
  `ChartTimePicker`, uPlot, React Query e `chartQueryGate` (limite de 3 consultas
  simultâneas), com carregamento sob demanda, ampliação individual, período global
  (padrão 24 h), atualização automática (padrão 1 min), duas colunas no desktop e uma
  no celular, e relação administrativa de pendências restrita a `ADMIN`.
- **API somente leitura**:
  - `GET /api/bgp?scope=all` (já existente): inventário dos peers; o DTO ganhou
    `lastStateChangedAt`, `peerDescription` e campos de status/capacidade/óptica da
    interface correlacionada.
  - `GET /api/bgp/flap-summary?hours=1..168` (novo): agrega quedas
    (`ESTABLISHED -> outro`), restabelecimentos (`outro -> ESTABLISHED`) e última
    transição por peer, consultando `BgpPeerStateEvent` em leitura pura.
  - `GET /api/bgp/peers/:peerId/history` (já existente): detalhe sob demanda.
  - `POST /api/charts/v1/{resolve,query}` (já existentes): séries de tráfego,
    utilização, óptica e prefixos.
  Nenhuma rota administrativa (`admin-state`, `advertised-routes`, discovery SSH) é
  chamada pelo dashboard.

## Organização padrão da página

1. **Trânsitos prioritários** (expandidos): TUDDO, COMPUTIZE/CPTZ, CIRION/LEVEL3 e
   SEABORN.
2. **IXs e route servers** (expandidos): todas as localidades e peerings bilaterais.
3. **Demais trânsitos e enlaces externos** (expandidos): TITAM NET (a validar),
   ELETRONET e CENTURY.
4. **PNIs e CDNs** (seções recolhíveis, recolhidas por padrão).
5. **Peerings privados e clientes** (seções recolhíveis, recolhidas por padrão;
   sessões de clientes disponíveis ao expandir).

O inventário completo continua acessível: grupos recolhidos exibem seus totais no
cabeçalho e podem ser expandidos individualmente. Sessões internas/iBGP **não ocupam a
visão principal** de uplinks externos; ficam em uma seção recolhida própria
(`Inventário interno / iBGP`), preservando os 47 peers internos do snapshot. A relação
administrativa de qualidade (`ADMIN`) continua disponível no rodapé.

## Universo classificado (snapshot IMPLANTAR — 313 peers)

| Categoria | Observações |
| --- | ---: |
| Trânsito IP (TUDDO, COMPUTIZE/CPTZ, CIRION/LEVEL3, SEABORN, TITAM a validar) | 20 |
| IX route server (AS26162) | 12 |
| IX bilateral | 38 |
| PNI (Google, Meta, GGC, OCA Netflix, Globo, CDN UNE) | 19 |
| Peering externo privado (NE8) | 16 |
| Cliente / peering privado (F1A) | 161 |
| Interno (rede própria / iBGP / endereços próprios) | 47 |
| Não classificado | 0 |

- 266 sessões externas observadas correspondem a **194 endpoints únicos**; observações
  do MX204 sem interface/descrição herdam a classificação e o grupo do endpoint
  correlacionado (F1A/NE8), sem dupla contagem.
- **75 grupos** (19 nomeados + 56 grupos automáticos de clientes/peerings privados).
- Enlaces sem sessão BGP localizada são exibidos explicitamente: `ELETRONET` e
  `CENTURY (enlace físico)`.
- `TITAM NET (AS271338)` é marcada como **a validar**: única sessão full-table IPv4
  observada no MX204, sem interface/descrição; não é tratada como capacidade
  contratada.

### Evidências do inventário

- **TUDDO**: três LAGs canônicos — S6750 `Eth-Trunk23` e `Eth-Trunk24` (nomeado
  "TUDDO TESTE" no equipamento) e SPO Equinix `Eth-Trunk2`; membros físicos não são
  somados; agregado calculado apenas sobre esses três LAGs.
- **COMPUTIZE / CPTZ**: sessões full-table no MX204 sem interface correlacionada;
  enlace L2 LIVENET no SPO (`100GE1/0/1`) reportado DOWN.
- **CIRION / LEVEL3**: LAG `Eth-Trunk11` do S6750 (200G); sessões F1A/MX204
  correlacionadas.
- **SEABORN**: enlaces `Eth-Trunk37` (S6750, 200G) e `Eth-Trunk11` (SPO, 100G);
  sessões `IP-SEABORN` e `SEABORN-BH` IPv4/IPv6 na F1A e observações MX204.
- **IX.SP — Vogel**: route servers AS26162 e bilaterais IPv4/IPv6;
  tráfego pelo LAG `Eth-Trunk10` do SPO; subinterfaces do NE8 (`Eth-Trunk1.3893/3894`)
  estão DOWN e não são somadas.
- **IX.RJ — Century**: subinterfaces NE8 `Eth-Trunk1.1244/1245`, com capacidade
  herdada explicitamente ignorada.
- **IX.BH — PIX/SEMPRE**: subinterface NE8 `Eth-Trunk1.1042` DOWN, com sessões route
  server IPv6 Established — divergência exibida como alerta.
- **PNIs**: Meta usa `Eth-Trunk14` do SPO (100G); GGC usa `Eth-Trunk25` do S6750
  (100G); Google tem subinterfaces NE8 DOWN com tráfego amostrado; Netflix/Globo/CDN
  UNE sem tráfego recente ou com divergência de interface.
- **SEMPRE/FALCONNET/VNT**: grupos privados com sessões F1A/NE8; capacidade de
  subinterface/VLAN nunca é usada como capacidade do serviço.

## Regras de qualidade e limites

- **Frescor**: `lastPollingAt` é obrigatório para considerar uma sessão saudável;
  idade > 15 min é `STALE`; ausência de `lastPollingAt` é `NEVER_POLLED`. Sessão
  `ESTABLISHED` sem coleta recente é exibida como **"Established sem coleta recente"**
  (âmbar), nunca como saudável.
- **Divergências**: `operStatus` da interface DOWN com sessão `ESTABLISHED` gera flag
  `INTERFACE_DOWN_SESSION_UP`; MX204 sem interface gera `NO_INTERFACE` /
  `NO_DESCRIPTION`; ausência de AS remoto gera `NO_REMOTE_AS`.
- **Prefixos**: os gráficos históricos têm **uma linha por sessão observada**
  (roteador × família BGP), inclusive quando duas sessões compartilham endereço/ASN em
  roteadores diferentes — nenhuma sessão distinta é ocultada por deduplicação. Os
  totais (resumo e cabeçalho do grupo) usam apenas a **observação canônica por
  endpoint** (`addressFamily | peerAddress | remoteAs`), escolhendo a mais
  saudável/estabelecida e com maior quantidade de prefixos, e somente com
  `lastPollingAt` recente. Observações correlacionadas não são somadas no total;
  valores antigos/sem coleta ficam fora do total atual e aparecem como `N/D`.
- **Cobertura × alinhamento**: painéis de agregação distinguem **Cobertura medida**
  (intervalos em que todos os membros tinham amostra no próprio intervalo, sem contar
  retenção) de **Alinhados** (intervalos completos em que ao menos um membro usou a
  última amostra dentro da cadência observada, retenção máxima de 15 min). O rodapé do
  painel detalha os intervalos alinhados; pontos alinhados não são apresentados como
  cobertura medida.
- **SEABORN**: as seis sessões do snapshot são preservadas — F1A `IP-SEABORN`
  (`Eth-Trunk1.2593`) e `SEABORN-BH` (`Eth-Trunk1.2596`), IPv4 e IPv6, mais as duas
  observações IPv4/IPv6 do MX204 sem interface. O tráfego físico é somado somente nos
  LAGs canônicos `SPO Equinix Eth-Trunk11` e `S6750 Eth-Trunk37`; as VLANs da F1A e o
  MX204 não são somados como enlaces adicionais. O histórico de prefixos é exibido por
  sessão; sessões F1A IPv6 sem amostra recente aparecem como `NO_DATA`/`UNVERIFIED`,
  sem inventar valores.
- **Tráfego**: somado apenas por LAGs canônicos declarados; subinterfaces/VLANs nunca
  somam capacidade e não geram painel de utilização; membros físicos são usados apenas
  para leitura óptica individual.
- **Limites e desempenho**: no máximo 60 consultas por painel e 32 membros por
  agregado, respeitando `CHART_QUERY_LIMITS`; grupos recolhidos não montam painéis até
  serem expandidos; o uPlot e as consultas carregam sob demanda (`useInView`), com
  limite de 3 consultas simultâneas do `chartQueryGate`. Se um grupo tiver mais de 60
  sessões em uma família, o histórico é dividido em painéis "parte N" sem descartar
  sessões.
- **Segurança/RBAC**: rota de leitura autenticada; nenhuma ferramenta administrativa
  exposta; pendências administrativas só para `ADMIN`; dados nunca cruzam operadoras.

## Disponibilidade real das séries (snapshot de 16/12/2026, leitura)

- **Amostras BGP (24h)**: F1A 10.608, NE8 8.658, MX204 17.820. Os
  equipamentos internos BHE-VTA-6730/CEM-CEN/RNS-FLOR não têm amostras BGP
  recentes (6730 parado em 29/09/2026; CEM/RNS sem amostra) — por isso ficam
  fora dos uplinks externos e são contabilizados como internos.
- **Transições de estado BGP (24h)**: NE8 2 quedas de Established; F1A 0; MX204
  526 transições ACTIVE/CONNECT sem queda de Established. O histórico de prefixos
  está disponível para F1A/NE8/MX204 via `BgpPeerSample`; onde não há amostra, o
  gráfico mostra lacuna, não zero.
- **Tráfego de interfaces**: LAGs canônicos S6750/SPO têm ~220 amostras/24h;
  NE8 `Eth-Trunk1.3048` (CDN-UNE) e `Eth-Trunk1.4000` (GGC) não têm amostra desde
  25/11/2026; S6750 `Eth-Trunk14` (META) está UP mas sem amostras; S6750
  `Eth-Trunk18`/SPO `Eth-Trunk18` (Google) estão DOWN com capacidade 0; as
  subinterfaces Google do NE8 estão DOWN, mas têm amostras de tráfego e sessões
  Established (divergência sinalizada).
- Sessões `ESTABLISHED` sem `lastPollingAt` (sobretudo IPv6 descobertas por SSH)
  aparecem como não saudáveis e não entram no total atual de prefixos.

## Testes executados (direcionados)

- Web (Vitest): `uplinks-model.test.ts` (classificação dos 313 peers, grupos, frescor,
  correlação MX204, divergências), `uplinks-panels.test.ts` (agregação sem membros,
  prefixos sem duplicação, limites), `uplinks-workspace.test.tsx` (render, isolamento
  por operadora, ausência de peers, histórico GET, RBAC admin, ausência de ferramentas
  administrativas), mais regressões de navegação (`top-bar`, `network-workspace`,
  `map-store`). Typecheck Web e build de produção com webpack passaram.
- API (Vitest): `bgp-routes.test.ts` — 31/32 (a falha de discovery manual via SSH é
  pré-existente e não relacionada); novos testes de `flap-summary` passam. SQL do
  resumo de quedas validado em leitura no PostgreSQL de produção.
- Capturas locais da tela (dados simulados em memória, sem alterar produção):
  `files/screenshots-uplinks/` na sessão.

## Pendências / NO-GO de publicação

- Publicação **NÃO realizada**; requer aprovação posterior.
- Antes de publicar: build/deploy da API (novo endpoint e campos de DTO) e Web na
  IMPLANTAR, smoke autenticado com dados reais, conferência de rollback e do disjuntor
  de ferramentas administrativas.
- Validar com a operação: se `TITAM NET (AS271338)` é trânsito ou peering; associação
  do enlace físico `CENTURY` com IX.RJ; capacidade/tráfego real de `COMPUTIZE` e dos
  PNIs sem amostras recentes; coleta BGP para ELETRONET.
