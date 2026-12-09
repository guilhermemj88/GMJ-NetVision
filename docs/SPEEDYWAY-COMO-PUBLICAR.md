# SPEEDYWAY — como publicar o pacote de alarmes

Tudo aqui roda como **root** (`su -`), a partir do diretório persistente do pacote:

```
cd /opt/GMJ-NetVision-packages/alarm-lifecycle-c048b93e9a76
```

A API e o MCP são **componentes independentes**, com ativação e rollback separados.
Publicar um não exige publicar o outro, e reverter um não toca no outro.

| Componente | Release | Procedimento | Rollback |
|---|---|---|---|
| API | `speedway-lifecycle-c048b93e9a76` | `deploy/publish-api.sh` | `deploy/publish-api.sh rollback` |
| MCP | `mcp-alarm-lifecycle-<sha12>` | `deploy/mcp/publicar-mcp.sh` | `deploy/mcp/publicar-mcp.sh rollback` |
| Gateway | `gateway.json` | `deploy/mcp/publicar-mcp.sh gateway` | backup em `/root/mcp-gateway-backup/<stamp>` |

---

## 0. Conferir antes de tocar em qualquer coisa (somente leitura)

```
bash deploy/instalar.sh check   --stage .
bash deploy/mcp/publicar-mcp.sh plan --modulo deploy/mcp/engineering-tools.js
bash deploy/mcp/publicar-mcp.sh verify
```

Os três devem terminar com GO. O `plan` do MCP não escreve nada: ele só imprime a
release que seria criada, o drop-in e as validações do módulo.

---

## 1. API

### 1.1 Congelar a baseline (uma vez)

A baseline `baseline-c585c564f986` já veio no pacote e corresponde ao bundle em
produção. Se quiser refazê-la a partir do estado atual:

```
bash deploy/instalar.sh install --stage . --execute
```

### 1.2 Instalar a release

```
bash deploy/instalar.sh install --stage . --execute
```

### 1.3 Ativar (release e hash explícitos — nunca por mtime)

```
bash deploy/publish-api.sh apply \
  --base /opt/GMJ-NetVision-releases \
  --release speedway-lifecycle-c048b93e9a76 \
  --bundle-sha c048b93e9a76c8a4e11ab5624eb5b231e112ea1fd4d0ebdcc3b7e9bb799a2746 \
  --previous baseline-c585c564f986 \
  --dropin-dir /etc/systemd/system/netvision-api.service.d \
  --execute
```

O publicador recusa ativar se o `--release` não existir, se o hash não conferir ou
se o `ExecStart` efetivo depois da ativação não apontar para a release pedida.

### 1.4 Rollback da API

```
bash deploy/publish-api.sh rollback \
  --previous baseline-c585c564f986 \
  --dropin-dir /etc/systemd/system/netvision-api.service.d \
  --execute
```

---

## 2. MCP (componente separado)

O módulo `deploy/mcp/engineering-tools.js` é a variante SPEEDYWAY: mesmas 20
ferramentas da instalação, mais as 6 de alarme, **sem** `JUNIPER_DDOS_MITIGATION`
(esta instalação não tem esse tipo).

O publicador **não** sobrescreve o módulo da release em uso. Ele cria uma release
nova em `/opt/netvision-mcp/releases/mcp-alarm-lifecycle-<sha12>` (hardlinks para
`node_modules`), troca só o `dist/engineering-tools.js` e aponta um drop-in
`/etc/systemd/system/netvision-mcp.service.d/zz-alarm-lifecycle.conf`. Remover esse
drop-in é o rollback — a release anterior continua intacta o tempo todo.

### 2.1 Planejar

```
bash deploy/mcp/publicar-mcp.sh plan --modulo deploy/mcp/engineering-tools.js
```

### 2.2 Aplicar

```
bash deploy/mcp/publicar-mcp.sh apply --modulo deploy/mcp/engineering-tools.js --execute
```

O script aborta sem alterar nada se o módulo não expuser as 6 ferramentas, se não
parsear (`node --check`) ou se citar `JUNIPER_DDOS_MITIGATION`. Depois de reiniciar,
ele lê o `ExecStart` efetivo do systemd e, se não for a release nova, **reverte
sozinho**.

### 2.3 Conceder as ferramentas no gateway

```
bash deploy/mcp/publicar-mcp.sh gateway --execute
```

Idempotente. O `grant-alarm-tools.sh` recusa qualquer ferramenta da lista BLOCKED e
preserva modo e dono do `gateway.json` (o `os.replace` troca o inode; sem repor
0644 o gateway fica cego e mantém a config anterior em silêncio).

### 2.4 Verificar

```
bash deploy/mcp/publicar-mcp.sh verify
```

### 2.5 Rollback do MCP

```
bash deploy/mcp/publicar-mcp.sh rollback --execute
```

Remove o drop-in, recarrega o systemd e reinicia. O MCP volta a release original.

---

## 3. Aceite funcional

```
NV_USER=<admin> NV_PASS=<senha> bash deploy/aceite.sh
```

Esperado: as 6 ferramentas de alarme respondendo, filtros de `deviceId` e
`severity` reduzindo o conjunto, `/api/alarms/occurrences` não capturada pela rota
`:id`, e nenhuma ferramenta administrativa exposta.

### O que esperar de cada método (medido na SPEEDYWAY em 09/12)

| Método | Resposta esperada |
|---|---|
| `list_active_alarms` | `[]` enquanto a instalação não tiver alarme aberto |
| `get_alarm` | devolve o alarme; vem com `source: history-window` (não há `GET /api/alarms/:id` aqui) |
| `list_alarm_history` | **`filteredOn: "client"`** — a API aceita só `limit` e `resolved`; o resto é recortado localmente e `windowExamined` diz sobre quantas linhas |
| `list_alert_events` | filtros reais no servidor (`state`, `category`, `severity`, `deviceId`, `search`, `period`) |
| `get_alert_summary` | contadores da TopBar |
| `list_alarm_rules` | 3 regras habilitadas hoje |

## 4. Observação de 30 minutos

Amostra a cada 5 min (t0 … t+30). Se qualquer gatilho disparar, reverter **só a
camada afetada** e preservar os logs.

```
systemctl is-active netvision-api netvision-mcp netvision-mcp-gateway
systemctl show -p NRestarts netvision-api netvision-mcp
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3333/health
journalctl -u netvision-api -u netvision-mcp --since '-5 min' | grep -iE 'error|fatal|unhandled'
bash deploy/mcp/publicar-mcp.sh verify
```

| # | Critério de saúde |
|---|---|
| 1 | os três serviços `active` |
| 2 | `NRestarts` = 0 na API e no MCP |
| 3 | `/health` = 200 |
| 4 | nenhum erro novo no journal |
| 5 | contagem de alarmes ativos estável |
| 6 | 32 ferramentas no perfil `diagnostico` |
| 7 | `ExecStart` da API aponta para `speedway-lifecycle-c048b93e9a76` |

**Reverter imediatamente se:** `NRestarts` > 0, health ≠ 200, erro novo no
journal, ferramenta desaparecendo ou qualquer item do aceite falhando.

## 5. Ordem recomendada

1. `check` e `plan` (somente leitura).
2. API: instalar → ativar → **aceite da API**.
3. MCP: aplicar → `verify` → gateway → `verify`.
4. Aceite final e 30 min de observação.

Se qualquer etapa falhar, reverter **somente aquele componente** e parar. Não
prosseguir com o MCP se a API não passou no aceite.

## 6. Nada disto é feito aqui

- Não há migration: o pacote não altera schema. `prisma migrate status` deve
  continuar "up to date" (36 migrations).
- Não se copia bundle da IMPLANTAR: o bundle SPEEDYWAY é build próprio a partir do
  código instalado, e o hash `c048b93e…` depende do caminho de build
  (`/var/tmp/swpkg/final`) porque o sourcemap grava caminhos relativos.
- Não se toca em `packages/shared/src/types.ts`.
- O `packages/shared/src/types.ts` daqui não tem `JUNIPER_DDOS_MITIGATION`, e o
  módulo MCP é gerado para essa realidade por `deploy/mcp/adapt-engineering-tools.sh`.
