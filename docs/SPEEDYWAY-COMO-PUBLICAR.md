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

---

## 4. Ordem recomendada

1. `check` + `plan` (somente leitura).
2. API: instalar → ativar → aceite da API.
3. MCP: aplicar → gateway → `verify` → aceite do MCP.
4. Monitorar 30 min: PID estável, `restarts=0`, sem erro novo no journal.

Se qualquer etapa falhar, reverter **somente aquele componente** e parar. Não
prosseguir com o MCP se a API não passou no aceite.

---

## 5. Nada disto é feito aqui

- Não há migration: o pacote não altera schema. `prisma migrate status` deve
  continuar "up to date" (36 migrations).
- Não se copia bundle da IMPLANTAR: o bundle SPEEDYWAY é build próprio a partir do
  código instalado, e o hash `c048b93e…` depende do caminho de build
  (`/var/tmp/swpkg/final`) porque o sourcemap grava caminhos relativos.
- Não se toca em `packages/shared/src/types.ts`.
