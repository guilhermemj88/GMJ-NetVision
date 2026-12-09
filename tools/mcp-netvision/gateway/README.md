# Gateway do MCP — concessão das ferramentas de alarme

O MCP do NetVision expõe **60 ferramentas** no upstream (`127.0.0.1:3335`), incluindo escrita de
repositório, build, migração Prisma, SSH para equipamento e descoberta BGP/LLDP. Quem decide o
que o cliente MCP enxerga é o **gateway** (`/opt/netvision-mcp-readonly/mcp_gateway.py`), não o MCP.

```
cliente MCP  →  gateway (127.0.0.1:3345 / wg:3345)  →  MCP (127.0.0.1:3335)
                 ├─ identidade por token (só SHA-256 gravado)
                 ├─ perfil de ferramentas por cliente
                 ├─ BLOCKED: nunca liberável por configuração
                 └─ tools/list reescrito pelo perfil
```

Duas barreiras impedem o acesso direto ao upstream:

- `netvision-mcp3335-fw.service` → regra `iptables` que só deixa o UID do gateway (`netvision-mcp-gw`)
  alcançar `127.0.0.1:3335`. Nem `root` conecta.
- `BLOCKED` no código do gateway: ferramenta destrutiva **não entra em perfil nenhum**; a
  configuração é recusada na validação.

## Por que isso importa para os alarmes

Uma ferramenta nova no `engineering-tools.js` aparece no `tools/list` do upstream, mas só chega
ao HERMES se o perfil do cliente no `gateway.json` a listar. Sem isso, `tools/call` é recusado
**antes** de sair do gateway.

## O que conceder

Perfil `diagnostico` (usado por `hermes-implantar` e `openai-tunel`):

| Ferramenta | Situação em 2026-12-09 |
|---|---|
| `list_active_alarms` | já publicada |
| `get_alarm` | já publicada |
| `list_alarm_history` | já publicada |
| `list_alert_events` | **novo** — Central de Alertas (alarmes + ocorrências) |
| `get_alert_summary` | **novo** — contadores operacionais |
| `list_alarm_rules` | **novo** — cobertura de regras (explica ausência de alarme) |

Nenhuma delas está em `BLOCKED` (o script recusa se estiver). Todas são `GET` e o módulo recebe
apenas a função de leitura — não existe caminho de escrita.

## Como aplicar (quando autorizado)

```bash
# dry-run: mostra o que mudaria, sem tocar em nada
scp grant-alarm-tools.sh root@HOST:/tmp/
ssh root@HOST 'bash /tmp/grant-alarm-tools.sh'

# aplicar (precisa de root: grava /etc/netvision/mcp-gateway e o backup em /root)
ssh root@HOST 'bash /tmp/grant-alarm-tools.sh --apply'
```

O gateway **não precisa reiniciar**: o `Config.load()` recarrega o arquivo quando `mtime` ou
tamanho mudam, e registra `{"event":"config","outcome":"RECARREGADA"}` no log.

## Rollback

```bash
ssh root@HOST 'bash /tmp/grant-alarm-tools.sh --rollback /root/mcp-gateway-backup/<stamp>'
```

O backup é criado **antes** de qualquer escrita (`cp -a`), e a gravação é atômica
(`mkstemp` + `os.replace`): config inválida nunca substitui a válida.

## Registro de chamadas

O gateway grava uma linha JSON por requisição com **cliente, método, ferramenta, identificadores,
decisão e duração** — nunca o token. Os identificadores vêm de `ID_ARGS` no `mcp_gateway.py`.
`deviceId`, `alarmId`, `severity`, `type`, `status`, `period` e `limit` já são registrados;
`offset`, `category` e `search` **não** são — se o log precisar deles, é uma alteração no Python
do gateway (não na configuração) e deve ser tratada como mudança de código:

```python
ID_ARGS = (..., "offset", "category", "search")
```

Isso não altera permissão alguma; só o que vai para o log de auditoria.

## Validação executada em 2026-12-09 (contra cópia, produção intocada)

```
DRY-RUN   perfil diagnostico: 30 hoje → a adicionar: list_alert_events, get_alert_summary, list_alarm_rules
APPLY     gravado em /tmp/gw-test.json: 33 ferramentas
2ª exec.  "nada a fazer: perfil ja contem todas as ferramentas"   (idempotente)
produção  sha256 antes == depois (883745e4dd75d8fb…)             (intocada)
```
