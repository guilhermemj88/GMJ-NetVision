# GMJ NetVision

## IMPLANTAR: AUTO ACTIVATE e REMOVE exclusivamente manual

Piloto candidato: somente AGLINK IPv4, um gatilho FAST e o serviço ACTIVATE existente.
Código, testes, pacote e plano curto: [SINGLE_AUTO_PILOT.md](docs/SINGLE_AUTO_PILOT.md).
Essa implementação não autoriza alterações operacionais.

A implementação candidata automatiza somente a ativação DDoS: Eth-Trunk do cliente, FAST, threshold, amostras novas, preflight Huawei, ACTIVATE, readback e `MITIGATION_VERIFIED` com os botões existentes do Telegram. Tráfego baixo, timer e normalização nunca retiram uma mitigação. O operador decide a retirada pelo Telegram autenticado ou pela UI NetVision. Após REMOVE manual verificado, ownership e episódio anterior são encerrados; cooldown e uma sequência nova de amostras precedem outra ativação.

`MITIGATION_AUTO_REMOVE_ENABLED=0` é obrigatório no IMPLANTAR em produção. Não existe fase para habilitar AUTO REMOVE nem dependência de fonte independente de recuperação. Plano vigente: [AUTO_DDOS_ACTIVATION_PLAN.md](docs/AUTO_DDOS_ACTIVATION_PLAN.md); matriz: [AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md](docs/AUTO_ACTIVATE_MANUAL_REMOVE_HOMOLOGATION.md). Esta branch não autoriza deploy, migration, restart ou escrita Huawei.

GMJ NetVision é uma plataforma map-first para construir, descobrir e observar topologias de rede. A aplicação abre diretamente no mapa: edição, consulta, tráfego e descoberta acontecem sem tirar o operador do contexto da topologia.

Esta primeira versão funcional entrega um backbone ISP demonstrativo com 13 equipamentos, tráfego bidirecional animado, edição manual, drawers contextuais e histórico de interfaces. Ela roda integralmente com `DEMO_MODE=true`, sem Zabbix, SNMP, SSH ou PostgreSQL ativos.

## O que já funciona

- catálogo com múltiplos mapas, seletor na barra superior, CRUD, mapa padrão, mapa vazio e duplicação;
- `Device` global associado a cada mapa por `MapNode`, sem duplicar inventário entre visões;
- modos de node `ICON_2D`, `ICON_3D` e `CARD`, persistidos por mapa;
- estilos de enlace `FLOW`, `WEATHERMAP`, `HYBRID` e `MINIMAL`;
- métricas `A_TO_B` e `B_TO_A` independentes, com throughput, percentual e cor por utilização;
- NOC Rotation Mode com playlist ordenada, intervalos, loop, pausa, navegação, countdown e fullscreen;
- mapa interativo com zoom, pan, fit view, tela cheia e topologia responsiva;
- 13 equipamentos e 16 enlaces de demonstração, incluindo Internet, IX, borda, core, agregação, OLTs e clientes;
- seleção, drag, lock/unlock e persistência local das posições;
- auto-layout Dagre que respeita nodes bloqueados e, no modo `HYBRID`, posições manuais;
- modos conceituais `MANUAL`, `AUTO` e `HYBRID` (preferido);
- modo de edição com inclusão e remoção de equipamentos;
- criação manual de enlace com equipamento e interface em cada ponta, capacidade, label e fonte de métricas;
- edição e exclusão de enlaces;
- tráfego RX/TX animado por direção, intensidade normalizada e espessura por capacidade;
- filtros para tráfego, utilização, labels, equipamentos offline e interfaces;
- drawer de equipamento com identidade, status, uptime, interfaces, throughput, CPU e memória;
- lista de interfaces com `UP`, `DOWN`, `DISABLED`, `WARNING` e `UNKNOWN`;
- detalhe de interface com RX/TX, utilização, erros, discards e gráficos para `15m`, `1h`, `6h`, `24h` e `7d`;
- drawer de enlace com pontas físicas, tráfego, capacidade, erros, discards e fontes;
- fluxo de descoberta com seed device, fallback conceitual, correlação e revisão antes de adicionar;
- API Fastify para mapa, posições, nodes, links, históricos, descoberta e integração Zabbix;
- schema Prisma/PostgreSQL completo para os modelos iniciais;
- contratos e implementações iniciais de LLDP/SNMP, LLDP/SSH, Huawei VRP e Zabbix.

### DDoS FAST — detecção e alerta (RC14-F)

O motor FAST observa o tráfego e registra o gatilho de mitigação, mas a escrita automática no
equipamento fica atrás do kill switch global `MITIGATION_AUTO_EXECUTION_ENABLED` (desligado por padrão,
lido no boot, fail-closed). Com ele desligado **nenhum** perfil inicia ACTIVATE/REMOVE automático — sweep,
AUTO manual, isento legado e allowlist — e o ataque continua gerando o alerta
`MITIGATION_DETECTION_BLOCKED` no Telegram (uma vez por episódio, sem botões de retirada). O comando
manual pela UI/n8n continua funcionando e o motor nunca emite REMOVE.

Detalhes, fluxograma e contrato do payload: [docs/DDOS_DETECTION_ALERTS_RC14F.md](./docs/DDOS_DETECTION_ALERTS_RC14F.md).

## Arquitetura

O monorepo usa npm workspaces:

```text
apps/
  web/                 Next.js, React Flow, TanStack Query, Zustand, Recharts
  api/                 Fastify, adapters, serviços de aplicação e Prisma
packages/
  shared/              domínio normalizado, formatos e dados demo
  ui/                  componentes visuais compartilhados
docs/
  ARCHITECTURE.md       responsabilidades e fluxos internos
  SNMP_COUNTERS.md      regras para a futura coleta de counters
  SNMP_PROFILES_AND_ENRICHMENT.md  perfis, DDM, SSH e smart guides
```

A separação central é:

```text
                         Map Engine
                       /            \
           Topology Engine          Metric Engine
          /               \                |
   LLDP / SNMP       LLDP / SSH          Zabbix
                         |
                 drivers por SO
```

O Topology Engine responde “quem está conectado em quem?”. O Metric Engine responde “como o equipamento ou enlace está se comportando?”. O frontend consome apenas modelos normalizados; não conhece OIDs, comandos SSH, tokens nem communities.

Mais detalhes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Stack

- Next.js 16, React 19 e TypeScript strict;
- React Flow para o canvas;
- TanStack Query para estado remoto e Zustand para a sessão do mapa;
- Recharts para séries históricas;
- Tailwind CSS 4 mais um design system CSS próprio;
- Fastify 5 e Zod;
- Prisma 6 e PostgreSQL 16;
- Vitest, ESLint flat config e Prettier.

## Como executar

Requisitos: Node.js 20+ (Node 24 LTS testado), npm 10+ e, para persistência real, Docker ou PostgreSQL 16.

```bash
cp .env.example .env
npm install
npm run dev
```

No Windows PowerShell:

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

- Web: <http://localhost:3000>
- API: <http://localhost:3333>
- Healthcheck: <http://localhost:3333/health>

O frontend possui fallback local: se a API não estiver ativa, o mapa demo, o histórico, a edição e a persistência de posições continuam funcionando no navegador.

### PostgreSQL e Prisma

```bash
docker compose up -d postgres
npm run db:generate
npm run db:migrate -- --name initial
```

O schema está em `apps/api/prisma/schema.prisma`. O repositório demo em memória é usado nesta entrega para permitir início imediato; conectar o repositório Prisma ao Map Service é o próximo passo de persistência do servidor.

## Variáveis de ambiente

| Variável                    | Uso                                       | Padrão                               |
| --------------------------- | ----------------------------------------- | ------------------------------------ |
| `DEMO_MODE`                 | habilita dados e métricas demonstrativos  | `true`                               |
| `PORT`                      | porta da API Fastify                      | `3333`                               |
| `NEXT_PUBLIC_API_URL`       | URL pública da API GMJ (nunca do Zabbix)  | `http://localhost:3333`              |
| `DATABASE_URL`              | conexão PostgreSQL usada pelo Prisma      | exemplo no `.env.example`            |
| `CREDENTIAL_ENCRYPTION_KEY` | chave base64 de 32 bytes para AES-256-GCM | obrigatória antes de salvar segredos |
| `ZABBIX_URL`                | endpoint base do Zabbix                   | vazio                                |
| `ZABBIX_TOKEN`              | token usado somente pela API              | vazio                                |
| `ZABBIX_AUTH_MODE`          | `AUTH_FIELD` (Zabbix 6.0) ou `BEARER`     | `AUTH_FIELD`                         |
| `OPTICAL_POLL_INTERVAL_SECONDS` | intervalo do enrichment óptico SNMP/SSH | `300` (mínimo `60`)                  |

### Inventário global de Hosts

A navegação principal agora alterna entre **Mapa** e **Hosts**. Hosts é o inventário global: permite pesquisar, filtrar e ordenar equipamentos, cadastrar/editar configurações independentes de Zabbix, SSH e SNMP, inspecionar interfaces normalizadas, testar fontes, excluir e adicionar um Device existente a qualquer mapa sem duplicá-lo.

**Importar do Zabbix** executa primeiro um preview de `host.get`/`item.get`. O operador pesquisa, filtra e seleciona os hosts desejados; somente a seleção entra no inventário e nenhum `MapNode` é criado automaticamente. Segredos digitados no formulário só são aceitos quando `CREDENTIAL_ENCRYPTION_KEY` é válida e nunca reaparecem nos payloads de leitura.

Os endpoints novos usam o prefixo `/api`:

- `GET/POST /api/hosts`, `GET/PATCH/DELETE /api/hosts/:hostId`;
- `POST /api/hosts/import/zabbix/preview` e `POST /api/hosts/import/zabbix`;
- `GET /api/hosts/:hostId/interfaces` e `POST /api/hosts/:hostId/maps`;
- `POST /api/hosts/:hostId/test/{zabbix|ssh|snmp}`;
- `POST /api/hosts/:hostId/discovery/preview` e `POST /api/hosts/:hostId/discovery/apply`.

Preview de importação e de descoberta é somente leitura. A descoberta só altera inventário/mapa no endpoint `apply`, evita Device/MapNode/link duplicados e exige escolha manual quando a correlação é ambígua.

Gere uma chave local com:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Editor manual e Map Engine

Ative **Editar mapa** na barra superior. O toolbar permite adicionar equipamentos, criar enlaces, excluir a seleção, auto-organizar, bloquear/desbloquear, descobrir vizinhos e salvar.

Arrastar um node define `positionSource=MANUAL`. Nodes com `locked=true` nunca são movidos pelo auto-layout. Em `HYBRID`, o layout também preserva posições manuais sempre que possível. Posições, settings e viewport salvos têm o backend como fonte oficial; chaves legadas de geometria em `localStorage` são descartadas ao carregar o mapa.

Durante o arraste em modo de edição, guias temporárias alinham suavemente os centros horizontal e vertical de nodes próximos. A tolerância acompanha o zoom e somente a posição final é persistida.

Um link sempre representa explicitamente:

```text
sourceDevice + sourceInterface <-> targetDevice + targetInterface
```

Topologia e métricas mantêm fontes independentes (`discoverySource` e `metricSource`).

### Visual do mapa e enlaces

O painel **Visual do mapa**, no canto superior direito do canvas, troca entre ícones 2D, ícones 3D discretos e os cards originais. No mesmo painel é possível escolher o estilo global dos enlaces e se o label mostra throughput, utilização, ambos ou nada. As escolhas pertencem ao mapa ativo, são gravadas na API e possuem fallback em `localStorage`.

Em `WEATHERMAP`, os sentidos `A_TO_B` e `B_TO_A` usam faixas, setas, métricas e cores independentes. Em `FLOW` e `MINIMAL`, o pior sentido define a cor resumida. As faixas padrão são: normal abaixo de 40%, atenção de 40% a 70%, alto de 70% a 90%, crítico de 90% a 100% e inconsistente acima de 100%. O cálculo nunca soma os sentidos de um enlace full-duplex.

A capacidade pode vir automaticamente da menor velocidade entre as interfaces ou ser sobrescrita em Mbps/Gbps. Criação e edição de enlace também aceitam estilo e métrica locais, que sobrepõem a preferência global do mapa.

Cada mapa também guarda `nodeScale`, `linkScale` e `labelScale` entre 50% e 200%. Os presets Compacto (80%), Normal (100%) e Grande (130%) ajustam os três valores; sliders e botões permitem refinamento independente. Escala é um multiplicador visual e não altera zoom, coordenadas, capacidade, throughput ou utilização. Mapas duplicados e a rotação NOC preservam os valores próprios de cada mapa.

IDs locais são gerados por `createLocalId`: o helper usa `globalThis.crypto.randomUUID()` quando disponível e cai com segurança para `Date.now()` mais `Math.random()` em browsers antigos ou ambientes restritos.

### Múltiplos mapas e NOC Mode

O botão ao lado do seletor de mapas abre o gerenciador para criar, renomear, descrever, duplicar, excluir, abrir ou definir o mapa padrão. Um equipamento é global; sua presença, posição e lock em cada visão são representados por um `MapNode` próprio.

O botão **NOC** abre a configuração da rotação. Selecione e ordene os mapas, escolha 30 segundos, 1, 2, 5 ou 10 minutos e defina se barra superior e controles devem ser ocultados. A apresentação roda continuamente e oferece anterior, próximo, pausar/retomar, fullscreen, saída e countdown. Quando habilitada, qualquer seleção no mapa pausa a rotação para inspeção.

## Descoberta LLDP via SNMP

`LldpSnmpDiscoveryAdapter` implementa o contrato `TopologyDiscoveryAdapter` e encapsula a LLDP-MIB padrão. A primeira estrutura normaliza chassis ID, system name/description, porta local/remota, descrição de porta e identidade do vizinho sem expor OIDs ao frontend.

O transporte `SnmpClient` é injetável. A implementação concreta de sessão v2c/v3 e IF-MIB ainda não está ligada, portanto consultas reais dependem do próximo adapter de transporte. O schema aceita payload criptografado de credenciais; community, auth password e privacy password não possuem campo plaintext.

## Descoberta LLDP via SSH

`LldpSshDiscoveryAdapter` escolhe um `SshDeviceDriver` por fabricante/SO. `HuaweiVrpDriver` já define comandos e parsing inicial para `display version`, `display interface brief`, `display lldp neighbor brief` e `display lldp neighbor`.

O transporte `SshClient` também é injetável. Cisco IOS, IOS XE, IOS XR, chave SSH e execução SSH real estão preparados pela abstração, mas ainda não implementados. SSH é reservado a identidade, inventário e LLDP — não a polling periódico de tráfego.

## Zabbix

`ZabbixAdapter` usa JSON-RPC exclusivamente no backend. Ele implementa `apiinfo.version`, `host.get`, `item.get`, `history.get`, healthcheck, métricas atuais e agrupamento automático de interfaces por `ifIndex`. Para Zabbix 6.0, o padrão é enviar o API token no campo JSON-RPC `auth`; `BEARER` permanece como estratégia configurável para ambientes que o suportam.

Itens de RX, TX, status, erros e discards são correlacionados pelos padrões `net.if.*[if*.X]`, e seus `itemid` ficam associados à interface normalizada. Erros públicos omitem o token e o campo `data` devolvido pelo Zabbix.

A correlação de identidade usa hostname, IP e nomes normalizados, retornando `MATCHED`, `UNMATCHED` ou `AMBIGUOUS`; resultados ambíguos nunca são aceitos silenciosamente.

## Segurança de credenciais

- o navegador nunca recebe `ZABBIX_TOKEN`, community ou senha SSH/SNMP;
- segredos são modelados como `encryptedPayload Bytes` no PostgreSQL;
- `CredentialVault` usa AES-256-GCM com IV aleatório e autenticação;
- a chave de envelope fica fora do banco e deve vir de secret manager em produção;
- TLS, RBAC, auditoria, rotação de chaves e um vault externo são obrigatórios antes de produção.

## Dados demo

As séries são determinísticas e combinam ondas suaves; não usam valores totalmente aleatórios a cada render. A API em memória persiste durante o processo e o navegador preserva posições entre reloads.

## Deploy Linux

O deploy padronizado considera um servidor Ubuntu/Linux com PostgreSQL já configurado e o repositório disponível em `/opt/GMJ-NetVision`. Antes de iniciar, instale `git`, Node.js 20+, npm 10+, o cliente `psql`, nginx e systemd. O instalador valida esses requisitos; ele não instala pacotes do sistema nem cria o banco.

### Instalação nova

Clone o repositório e crie o `.env` **antes** de executar o instalador:

```bash
sudo git clone <URL_DO_REPOSITORIO> /opt/GMJ-NetVision
cd /opt/GMJ-NetVision
sudo install -m 600 .env.example .env
sudoedit .env
sudo bash deploy/install.sh
```

Configure no `.env` os valores reais do ambiente, incluindo a conexão PostgreSQL e as chaves/credenciais necessárias. O `.env` é ignorado pelo Git, não deve ser commitado e é carregado diretamente pelos dois serviços via `EnvironmentFile=/opt/GMJ-NetVision/.env`.

O `install.sh` instala as dependências npm, gera o Prisma Client, aplica somente as migrations já existentes com `prisma migrate deploy`, compila os workspaces, instala os units systemd e ativa o proxy nginx. Os processos ficam disponíveis em:

- API: `127.0.0.1:3333` (`/health` para healthcheck);
- frontend Next.js: `127.0.0.1:3000`;
- nginx HTTP: porta `80`, encaminhando `/api` à API e as demais rotas ao frontend.

HTTPS não faz parte desta configuração inicial. Restrinja o acesso direto às portas 3000 e 3333 no firewall do servidor conforme a política do ambiente.

### Atualização

Em um servidor já instalado:

```bash
cd /opt/GMJ-NetVision
sudo bash deploy/update.sh
```

O atualizador mostra o estado do Git e aborta se houver alterações locais não commitadas. Em seguida usa apenas `git pull --ff-only`, reinstala dependências, gera o Prisma Client, aplica migrations existentes, recompila e reinicia a API e o frontend. Ele nunca executa `git reset --hard`, não remove arquivos locais e não altera o `.env`.

## GRÁFICOS, interfaces virtuais e consolidação

- [Operação dos dashboards e interfaces virtuais](docs/GRAFICOS_OPERACAO.md)
- [Correção de ifIndex BIGINT (OLT)](docs/IFINDEX_BIGINT.md) — aplicada e validada na IMPLANTAR (hotfix Counter64 sentinela incluído)
- [Estudo e implementação SNMP paralela 380 s → 180 s](docs/SNMP_POLLING_CADENCE_STUDY.md) — atrás de feature flag, desligada por padrão
- [Homologação do piloto SNMP paralelo](docs/HOMOLOGACAO_SNMP_PARALELO.md) — 4 hosts na IMPLANTAR, 60 min validados, concorrência 4 e fase de 24 h em andamento
- [Revisão dos painéis UNKNOWN](docs/UNKNOWN_INTERFACE_PANELS.md)
- [Consolidação IMPLANTAR e rollback](docs/CONSOLIDACAO_IMPLANTAR.md)
- [Preparação da integração à main](docs/INTEGRACAO_MAIN.md) — candidato `prep/integracao-main-20261217`, sem merge na main
- [Inventário de limpeza definitiva](docs/LIMPEZA_DEFINITIVA.md) — executado em 2026-12-17 (3,8 GiB recuperados)

Migrations e configuração da consolidação:
- `20261217180000_ifindex_bigint` — **aplicada** na IMPLANTAR (54 migrations; `ifIndex` BIGINT nas 3 tabelas); rollback padrão é de aplicação, mantendo BIGINT (`/opt/netvision-auto-activate/rollback/ifindex-bigint-e34a0103/patch-api.sh rollback`); nunca executar o down SQL após valores > INT4.
- `20261217193000_snmp_host_lease` — aditiva (`SnmpHostLease`), **aplicada na IMPLANTAR em 2026-12-17** (55 migrations; TTL 60 s + heartbeat 20 s + renovaçao condicional + fence). `SNMP_POLL_PARALLEL_ENABLED=false` permanece o default do código; na IMPLANTAR o piloto ativo usa allowlist de 4 hosts via `/etc/netvision-snmp-pilot/pilot.env` e rollback em `/opt/netvision-auto-activate/rollback/snmp-pilot-5cae1eff/`. Flags e resultados em `docs/HOMOLOGACAO_SNMP_PARALELO.md`.

## Qualidade

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run format:check
```

## Roadmap

1. conectar o Map Service ao repositório Prisma e criar migração de produção;
2. implementar transportes SNMP v2c/v3 e SSH com timeouts, pools, auditoria e secret manager;
3. completar IF-MIB e testes com captures reais multi-vendor;
4. mapear itens, tendências e histórico Zabbix às interfaces importadas;
5. implementar aprovação persistida dos `DiscoveryResult` e criação transacional de links;
6. drivers Cisco IOS/IOS XE/IOS XR e fallback genérico;
7. descoberta recursiva com limites, fila, cancelamento e rate limiting;
8. autenticação, RBAC, playlists nomeadas e auditoria;
9. coleta SNMP futura baseada em tempo real entre amostras, conforme [docs/SNMP_COUNTERS.md](docs/SNMP_COUNTERS.md).

## Limitações conhecidas do MVP

- o CRUD do mapa usa memória na API; o schema PostgreSQL está pronto, mas ainda não é o repositório ativo;
- SNMP e SSH reais exigem a implementação dos transportes injetáveis;
- os transportes concretos SNMP/SSH ainda precisam ser ligados aos contratos injetáveis; em `DEMO_MODE` a descoberta usa o adapter demonstrativo;
- a descoberta é incremental e deliberadamente não recursiva; vizinhos desconhecidos podem ser adicionados como não monitorados;
- não há autenticação/RBAC nesta primeira versão.

## Estabilização IMPLANTAR — Fase 0.1

Correções isoladas, evidências e gates para futura publicação: [relatório da auditoria corretiva](RELATORIO-FASE-0.1-AUDITORIA-CORRETIVA-IMPLANTAR.md) e [procedimentos de estabilização](docs/PHASE01_STABILIZATION.md). Esta documentação não autoriza deploy, restart ou habilitação AUTO.
