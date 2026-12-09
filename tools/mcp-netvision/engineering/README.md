# MCP de engenharia — artefatos publicados

Cópia versionada do que **roda em produção**, para que o módulo de ferramentas de engenharia
exista no repositório e possa ser revisado e evoluído.

## Origem

| Item | Valor |
|---|---|
| Release | `mcp-a8d9038` |
| Caminho original | `/opt/netvision-mcp/releases/mcp-a8d9038/dist/` |
| Instalação de referência | IMPLANTAR (`45.163.144.8`) |
| SHA-256 de `engineering-tools.js` | `32b038fc49f3053a9a4c170ef962cec4890108fec8cd083cc366b03343ca195f` |
| Serviço | `netvision-mcp.service` (`node dist/server.js`) |

> O hash acima é o do artefato **em produção**. Este diretório agora contém a evolução de
> alarmes (branch `feature/mcp-alarm-center-evolution`), ainda **não publicada** — ver
> "Evolução de alarmes" abaixo antes de comparar hashes.

## Por que não há `.ts` aqui

O módulo `engineering-tools.js` foi desenvolvido e publicado **sem o fonte TypeScript no
repositório**. O que existe em `/opt/GMJ-NetVision/tools/mcp-netvision/src/` é apenas
`server.ts` — a base de 31 ferramentas, não o módulo de engenharia.

Rastreabilidade verificada em 2026-12-09: `find /opt -name 'engineering-tools*'` retorna
**apenas** o `.js` publicado. Não há fonte oculto em nenhum diretório do servidor.

Trazer o artefato para o repositório é melhor do que tê-lo apenas no servidor: agora ele pode
ser revisado, diferenciado e versionado. Reconstruir o `.ts` correspondente seria tradução
manual de 535 linhas, com risco real de divergência silenciosa — pior que a ausência do fonte.

## Como o módulo é carregado

```
server.js:11   import { registerEngineeringTools } from "./engineering-tools.js";
server.js:572  registerEngineeringTools(server, (route, timeoutMs) => apiRequestJson("GET", route, undefined, timeoutMs));
```

`registerEngineeringTools(server, get)` registra as ferramentas usando um helper interno `reg()`
e recebe a função `get` para chamar a API do NetVision. O módulo é **somente leitura**: só usa
`GET`.

## Ferramentas registradas (19 publicadas)

| Domínio | Ferramentas |
|---|---|
| Alarmes | `list_active_alarms`, `get_alarm`, `list_alarm_history` |
| Mapa / topologia | `list_maps`, `get_map`, `list_map_nodes`, `list_map_links`, `list_lldp_neighbors` |
| Interfaces | `search_interfaces`, `get_interface_counters`, `get_interface_optical_history`, `list_interface_error_events`, `get_interface_metrics_range` |
| BGP | `get_bgp_summary` |
| MPLS / VSI | `get_host_mpls`, `list_host_vsis`, `get_host_vsi`, `list_host_pseudowires`, `get_host_pseudowire`, `list_host_mpls_events` |

`get_interface_metrics_range` está no código mas **fora da allowlist** do gateway: depende de
`/api/interfaces/:id/history-range`, que retorna 404 nesta versão da API.

## Evolução de alarmes (branch `feature/mcp-alarm-center-evolution`)

A Central de Alertas (F9.3) já existe na API da IMPLANTAR e não era exposta ao agente. A
evolução usa o que já existe, sem criar coletor, detector nem tabela.

### Ferramentas novas

| Ferramenta | Rota | Para que serve |
|---|---|---|
| `list_alert_events` | `GET /api/alert-center` | Alarmes **e** ocorrências numa página, com filtro de estado, categoria, tipo, severidade, período, busca textual, `deviceId`, `interfaceId`, `limit` (≤100) e `offset`. É a ferramenta de correlação: "o que mais aconteceu neste equipamento/interface". |
| `get_alert_summary` | `GET /api/alert-center/summary` | Contadores operacionais sem carregar itens (ativos por severidade, ACK, ocorrências). |
| `list_alarm_rules` | `GET /api/alarm-rules` | Regras configuradas e cobertura por tipo. Sem regra habilitada **não existe** alarme métrico — não é rede saudável. |

### Ferramentas evoluídas

| Ferramenta | Antes | Depois |
|---|---|---|
| `list_active_alarms` | Baixava tudo e filtrava em memória | Filtros vão para o servidor; `offset`; `ruleId` e `metadata` preservados; envelope com `collection`, `freshness` e `emptyReason` |
| `get_alarm` | Varria ativos + 500 do histórico | Usa `GET /api/alarms/:id` (404 explícito) e só varre se a API não tiver a rota, declarando a janela examinada |
| `list_alarm_history` | Filtro local sobre os N mais recentes | Filtros no servidor + `offset`; diz que `from`/`to` incidem sobre `startedAt` |

### Contrato de vazio (nunca inventar)

Toda ferramenta de alarme devolve:

```jsonc
{
  "ok": true,
  "queriedAt": "2026-10-09T12:00:00.000Z",
  "total": 0,
  "returned": 0,
  "alarms": [],
  "collection": { "demoMode": false, "snmpPolling": true },  // null = desconhecido
  "freshness": { "newestEventAt": null, "ageMinutes": null, "verdict": "UNKNOWN" },
  "emptyReason": "NO_EVENTS" | "FILTERED_OUT" | "COLLECTION_UNAVAILABLE" | null
}
```

`emptyReason` distingue **sem eventos** de **filtro sem resultado** e de **coletor parado**.
`freshness.verdict` (`RECENT`/`STALE`/`UNKNOWN`) descreve a idade do evento mais recente
devolvido — não afirma que a coleta está saudável. Falha de consulta continua saindo por
`apiError` (`ok:false`, `status`, `route`, `message`).

### Testes

```bash
cd tools/mcp-netvision
npm run test:engineering        # 22 testes, node:test, sem rede
```

Cobrem: contrato do envelope, filtros enviados ao servidor, severidades e estados, teto de
paginação, `get_alarm` encontrado / inexistente / rota ausente, e a distinção dos três vazios.

## Como republicar uma alteração

```bash
# 1. editar engineering-tools.js nesta pasta
# 2. enviar para o release ativo na instalação alvo
scp engineering-tools.js root@HOST:/opt/netvision-mcp/releases/mcp-a8d9038/dist/
# 3. reiniciar o motor (o gateway continua de pé)
systemctl restart netvision-mcp
# 4. validar pelo gateway, não pelo processo
curl -s ... -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | ...
```

Pontos de atenção:

- **Reinicie apenas `netvision-mcp`**, não o gateway. O gateway mantém a autenticação e faz
  proxy; reiniciá-lo derruba a conexão do HERMES desnecessariamente.
- O `dist/` é o artefato executado. Alterar `src/` não tem efeito sem build — e não há build
  configurado para este módulo.
- Depois de publicar, confira o número de ferramentas em `tools/list` (deve ser o mesmo que
  antes, mais as novas).

## Verificação de que o artefato publicado é este

```bash
sha256sum /opt/netvision-mcp/releases/mcp-a8d9038/dist/engineering-tools.js
```

Comparar com o hash na tabela acima. Divergência significa que alguém alterou produção sem
atualizar o repositório — e é exatamente o cenário que este arquivo existe para detectar.
