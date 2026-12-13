# Função PPPoE — inventário e confirmação por operadora

A classificação de função PPPoE **nunca é automática**. `deviceType`, hostname,
modelo e `pppSupported` são apenas evidência; um `router`/`edge`/`core` pode ser
PE ou core sem PPPoE, e um MX pode ser BNG ou apenas PE.

Estados possíveis:

| Estado | Significado | Entra no total padrão? |
|---|---|---|
| `CONCENTRATOR` | confirmado pelo operador como BNG/BRAS que termina sessões | **sim**, se a leitura estiver válida e dentro da janela de frescor |
| `OTHER` | confirmado como não-concentrador (core, PE, switch, OLT…) | não |
| `UNKNOWN` | sem confirmação (ou migration pendente) | não — aparece em `classification.pending` |

## 1. Levantar os candidatos (somente leitura)

```bash
# Opção A — CSV completo com os grupos de candidatos e as evidências
DATABASE_URL=... tools/pppoe/inventario-implantar.sh > inventario.csv

# Opção B — SQL equivalente (3 consultas)
psql "$DATABASE_URL" -f tools/pppoe/inventario-concentradores.sql

# Opção C — pela API, já com a classificação resolvida
curl -s -b cookies.txt "http://127.0.0.1:3333/api/pppoe/classification?role=ALL&limit=200"
```

O CSV traz `grupoCandidato` (`CANDIDATO_CONCENTRATOR`, `CANDIDATO_OTHER`,
`CANDIDATO_INDEFINIDO`, `SEM_EVIDENCIA`) e `evidencias`. Grupo é **evidência**, não
classificação; `papelAtual` só muda por confirmação. A query 2 do SQL (`fallback`)
funciona **antes** da migration de função existir.

Publicação, controle de migrations e rollback: [PUBLICACAO-IMPLANTAR.md](./PUBLICACAO-IMPLANTAR.md).

## 2. Validar com quem opera cada POP

Confirme, para cada equipamento, se ele realmente termina sessões PPPoE:

- NE40/NE8000 **usado como BNG** → `CONCENTRATOR`
- NE8000 **usado apenas como core/trânsito** → `OTHER`
- Juniper MX **usado como BNG** → `CONCENTRATOR`
- Juniper MX **usado apenas como PE** → `OTHER`
- S6730/S6750 (switch) → `OTHER` (o perfil SNMP declara o OID por família, mas o
  contador não significa nada nesses equipamentos)

Registre no CSV a partir de [concentradores-implantar.template.csv](./concentradores-implantar.template.csv).

## 3. Gravar a confirmação (auditável)

Uma chamada por equipamento; `evidence` é obrigatória na prática (fica no histórico):

```bash
curl -s -X PUT \
  -b cookies.txt \
  -H 'content-type: application/json' \
  -d '{"role":"CONCENTRATOR","evidence":"termina PPPoE no POP POA"}' \
  "http://127.0.0.1:3333/api/pppoe/devices/<hostId>/role"
```

- `role: "UNKNOWN"` remove a confirmação e devolve o equipamento à fila de decisão.
- Requer sessão autenticada. Cada alteração grava um evento em
  `PppoeDeviceRoleEvent` (ator, papel, justificativa, horário).
- A rota **não** dispara SNMP, SSH nem altera equipamento.

Sem a migration aplicada, a leitura responde `ROLE_SCHEMA_PENDING` e a confirmação
responde `409` — nada é gravado em lugar nenhum.

## 4. Conferir o resultado

```bash
curl -s -b cookies.txt "http://127.0.0.1:3333/api/pppoe/summary" | jq '{
  available, reason, current,
  totals, classification: {concentrators: .classification.concentrators,
                           other: .classification.other,
                           unknown: .classification.unknown}
}'
```

`totals.onlineTotal` deve conter **somente** `CONCENTRATOR` com leitura válida e
atual. `UNKNOWN` aparece em `classification.pending` com o motivo
(`NOT_CONFIRMED` ou `ROLE_SCHEMA_PENDING`) e as evidências.

## 5. Empacotar o overlay (sem publicar)

```bash
tools/pppoe/empacotar-release.sh                     # bundle da API + ferramenta do MCP
tools/pppoe/empacotar-release.sh --with-migrations   # inclui migrations, sem as 2 adiadas
tools/pppoe/empacotar-release.sh \
  --base-server /caminho/server.cjs --base-tools /caminho/engineering-tools.js
```

O artefato sai em `dist-release/<nome>/` com `MANIFEST.sha256`. Por padrão não leva a
pasta de migrations: a linhagem do branch não cobre as migrations já aplicadas na
IMPLANTAR, e a aplicação é exclusiva por `migration-autorizada.sh`. O script não
publica, não reinicia e não migra nada.

Com `--base-server`/`--base-tools`, roda [verificar-paridade.mjs](./verificar-paridade.mjs)
contra a release ativa e grava `PARIDADE.txt`. Se o candidato perder qualquer rota ou
ferramenta, sai com **4** — publicar nesse estado remove módulos de produção.
