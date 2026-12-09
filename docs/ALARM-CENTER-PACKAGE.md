# Pacote de alarmes do GMJ-NetVision — distribuição multioperadora

**Versão do pacote:** 1.0 · **Homologado em:** IMPLANTAR, 2026-12-09
**Release de referência:** `alarm-lifecycle-d4cacfff67dc`
**Manifesto de hashes:** [`ALARM-CENTER-MANIFEST.sha256`](../ALARM-CENTER-MANIFEST.sha256)

---

## 1. O que este pacote entrega

| Componente | Onde | O que resolve |
|---|---|---|
| Motor de alarmes | `apps/api/src/application/alarm-engine.ts` | Alarmes abertos deixam de virar órfãos quando a interface sai do mapa, muda de velocidade ou sai do `scope` |
| Contratos | `packages/shared/src/{types,alert-center,alarm-label,alarm-suppression,operational-occurrence}.ts` | `ALARM_TYPES`/`ALARM_SEVERITIES` canônicos, Central F9.3, DDoS Juniper preservado |
| MCP de engenharia | `tools/mcp-netvision/engineering/engineering-tools.js` | 6 ferramentas de alarme: ativos, detalhe, histórico, eventos, resumo e regras |
| Gateway | `tools/mcp-netvision/gateway/grant-alarm-tools.sh` | Concede as 6 ferramentas ao perfil, recusa as administrativas, preserva modo/dono |
| Publicador | `deploy/publish-api.sh` + `deploy/lib/release-selector.sh` | Ativa release com prova: nunca por mtime, hash antes, `ExecStart` depois, rollback automático |
| Testes | ver seção 5 | 1.843 casos no total |

## 2. Regra que não se negocia

> **A release nunca é inferida.** Nem por mtime, nem por "a mais nova", nem por
> ordem alfabética. Quem publica diz qual release, e o script prova que é essa.

Isso existe por causa de um incidente real: em 2026-12-09 o publicador escolheu
`ls -1t | primeira diferente da atual`; o `tar` preserva o mtime do diretório de
origem, a release nova ficou datada de outubro e o script ativou a release errada
por 38 segundos. Os testes em `deploy/lib/tests/test-release-selector.sh`
reproduzem esse cenário e falham se alguém reintroduzir seleção automática.

## 3. Matriz de compatibilidade

Inspeção somente leitura em 2026-12-09.

| Dimensão | IMPLANTAR | SPEEDYWAY | VNT / VIANOVA |
|---|---|---|---|
| Acesso | `45.163.144.8:2222`, `guilherme` **com** sudo · **inspecionada ao vivo** | `167.250.0.1:3322`, `guilherme` **sem sudo** · **inspecionada ao vivo** | `netvision` @ **`192.168.1.14`** — rede privada, `No route to host` · **NÃO inspecionada ao vivo** |
| Sistema | Ubuntu 26.04 LTS · kernel 7.0.0-29 · Node **v24.19.0** | Ubuntu 26.04 LTS · Node **v22.23.4** | não verificado |
| Deploy da API | `releases/<sha>` + drop-ins (**58**) | checkout `/opt/GMJ-NetVision`, `ExecStart=npm run start -w @gmj/api`, **0 drop-ins** | `/opt/GMJ-NetVision-releases/api-<sha>` + drop-in `ExecStart` — **mesmo modelo da IMPLANTAR** (relatório de 19/11) |
| Bundle em produção | `d4cacfff…` · 3.018.735 B · 09/12 | `c585c564…` · 1.798.952 B · **22/10** | `api-e864d0c` · commit `e864d0c` (19/11); anterior `api-93b28b1` |
| `GET /api/alarms/:id` | sim | **sim** (versão anterior do patch) | não verificado |
| `GET /api/alarms/occurrences` | sim | **sim** | não verificado |
| `GET /api/alarm-rules` | sim | **não** | não verificado |
| `JUNIPER_DDOS_MITIGATION` | **sim** | **não** | não verificado |
| `LONG_HISTORY_PERIODS` (30–365 d) | **sim** | **não** | não verificado |
| Correção do ciclo de vida | **sim** | **não** — mas o `alarm-engine.ts` é a base exata e o patch **aplica limpo** (estudo feito) | não verificado |
| Módulo MCP | `d35044c0…` · 47.365 B · **23** ferramentas | `32b038fc…` · 33.567 B · **20** ferramentas | não verificado |
| Ferramentas de alarme no MCP | **6** | **3** (só `list_active_alarms`, `get_alarm`, `list_alarm_history`) | não verificado |
| Gateway | dentro de `netvision-mcp`; perfil `diagnostico` com 33 | unit própria `netvision-mcp-gateway`; config `/etc/netvision/mcp-gateway/gateway.json` ilegível sem root | não verificado |
| Publicador deste pacote | **aplicável como está** | **precisa de variante** | **provável aplicação direta** com `RS_BASE=/opt/GMJ-NetVision-releases` — a confirmar ao vivo |

### Conclusões da matriz

1. **Não copiar o bundle da IMPLANTAR para lugar nenhum.** O bundle da IMPLANTAR
   tem DDoS Juniper, `history-range` e `LONG_HISTORY_PERIODS` que a SPEEDYWAY não
   tem; carregá-lo exigiria migrations e mudaria funcionalidades fora do escopo.
2. **SPEEDYWAY precisa de build próprio** — estudo completo em
   [`SPEEDYWAY-BUILD-STUDY.md`](./SPEEDYWAY-BUILD-STUDY.md). Resumo: é repositório
   Git em `main` @ `0b512519`, tem o código-fonte completo e ferramentas de build;
   o `alarm-engine.ts` dela é **idêntico** à base da IMPLANTAR, então o patch da
   correção **aplica limpo e produz o mesmo sha256**. O `types.ts` do pacote
   **não** é portável direto: o enum `AlarmType` de lá não tem
   `JUNIPER_DDOS_MITIGATION`.
3. **SPEEDYWAY sem sudo** significa que `grant-alarm-tools.sh` e o drop-in de
   ativação exigem outro caminho de privilégio (root direto ou política de sudo
   específica) — hoje o publicador não roda lá como está.
4. **Node 22 vs 24**: build testado na SPEEDYWAY com Node 22.23.4, exit 0 em
   254 ms. Compatível.
5. **VNT não foi inspecionada ao vivo** — o host é `192.168.1.14`, rede privada sem
   rota a partir da IMPLANTAR (`No route to host`). Os dados dela na matriz vêm do
   relatório de deploy NE8000 de 19/11, não de verificação direta. O modelo de
   deploy dela (`/opt/GMJ-NetVision-releases/api-<sha>` + drop-in) é o **mesmo da
   IMPLANTAR**, então o publicador tende a aplicar direto trocando `RS_BASE` — mas
   isso precisa ser confirmado ao vivo.

## 4. Procedimento de publicação por instalação

### 4.1 IMPLANTAR (modelo `releases/<sha>` + drop-ins)

```bash
# 1. gerar o pacote a partir da base produtiva (ver deploy/rebuild/04-pacote-ciclo-vida.sh)
# 2. conferir o staging
sudo bash deploy/31-api-lifecycle.sh check --stage <stage>

# 3. ativar — release e hash SEMPRE explicitos
sudo env ESPERA_BUNDLE=<sha256-do-bundle> \
  bash deploy/31-api-lifecycle.sh activate --release <sha-da-release> --execute

# ou pelo publicador generico (equivalente, recomendado)
sudo bash deploy/publish-api.sh apply \
  --release <sha-da-release> \
  --bundle-sha <sha256-do-bundle> \
  --previous <sha-da-release-anterior> \
  --execute

# 4. aceite
sudo bash deploy/90-verify.sh
```

### 4.2 VNT (modelo de releases, prefixo diferente)

A VNT já usa /opt/GMJ-NetVision-releases/api-<sha> com drop-in ExecStart, igual
à IMPLANTAR. O publicador deve aplicar trocando apenas:

`ash
RS_BASE=/opt/GMJ-NetVision-releases \
  bash deploy/publish-api.sh apply --release api-<sha> --bundle-sha <hash> --previous api-<sha-anterior> --execute
`

Confirmar ao vivo antes de usar — a VNT nunca foi inspecionada diretamente.

### 4.3 SPEEDYWAY (checkout)

O modelo `releases/` não existe. Duas opções, ambas a decidir:

- **A (recomendada):** introduzir o modelo de releases + drop-ins primeiro
  (mesmo padrão da IMPLANTAR), depois usar o publicador como está.
- **B:** build no próprio checkout e restart do `netvision-api`, com backup do
  `dist` anterior e o mesmo gate de `ExecStart`/health. Exige adaptar
  `publish-api.sh` — o modo `releases` não se aplica.

Em qualquer caso: **build próprio**, migrations avaliadas, DDoS Juniper decidido
explicitamente, e o aceite `90-verify.sh` rodado com as credenciais da operadora.

### 4.4 Rollback

```bash
sudo bash deploy/publish-api.sh rollback --dropin <caminho-do-drop-in> --execute
```

Volta para a release registrada no próprio drop-in. Nenhum dado precisa ser
desfeito: alarmes já resolvidos permanecem resolvidos — rollback de código não
reabre alarme.

## 5. Testes do pacote

| Suíte | Comando | Resultado |
|---|---|---|
| Motor de alarmes | `npx vitest run apps/api/src/application/alarm-engine.test.ts` | **79/79** |
| API completa | `npm test -w @gmj/api` | **1730 passando, 0 falhando** |
| MCP de engenharia | `node --test tools/mcp-netvision/engineering/engineering-tools.test.js` | **23/23** |
| Gateway | `bash tools/mcp-netvision/gateway/grant-alarm-tools.test.sh` | **11/11** |
| Publicador — seleção | `bash deploy/lib/tests/test-release-selector.sh` | **19/19** |
| Publicador — genérico | `bash deploy/lib/tests/test-publish-api.sh` | **6/6** |

Os 59 arquivos de teste da API que não coletam no ambiente de laboratório são por
dependências ausentes (`fastify`, `zod`, `ssh2`, `net-snmp`, `js-yaml`), **idêntico
ao baseline** — nenhuma regressão introduzida pelo pacote.

## 6. Riscos restantes

| Risco | Impacto | Mitigação |
|---|---|---|
| VNT não inspecionada ao vivo | matriz incompleta; deploy lá é inferido de relatório | obter rota/VPN até `192.168.1.14` e repetir a inspeção da seção 3 |
| SPEEDYWAY sem sudo | publicador não roda como está | definir caminho de privilégio antes de publicar |
| DDoS Juniper ausente na SPEEDYWAY | bundle da IMPLANTAR não serve | build próprio, com decisão explícita |
| Módulo MCP publicado com CRLF | hash do artefato ≠ hash do blob | `.gitattributes` corrige daqui pra frente; republicar o MCP normaliza |
| Correção encerra alarmes reais | 11 alarmes resolvidos de uma vez | previsto e homologado; monitorar 30 min como na IMPLANTAR |
| Seleção automática reintroduzida | incidente de 38 s pode repetir | testes 19/19 falham se alguém reintroduzir |

## 7. Push — executado

**Data:** 2026-12-09 · **Autorizado pelo usuário.**

Verificações feitas imediatamente antes:

| # | Verificação | Resultado |
|---|---|---|
| 1 | HEAD = `8083940` | **OK** |
| 2 | 19 commits, só do pacote | **OK** — áreas: deploy (32), MCP (9), API (8), raiz (2), shared (1), docs (1), relatórios/regras (5) |
| 3 | Manifesto SHA-256 | **23/23 íntegros** |
| 4 | Nenhum WIP de `feature/physical-ne40e-m2k-b` | **OK** — o único arquivo sobreposto (`RELATORIO-MCP-ENGENHARIA-SPEEDYWAY.md`) é **byte-idêntico** ao commitado (blob `cd5aa1b6…`), não havia edição em andamento |
| 5 | Credenciais, tokens, chaves | **0 achados** — varredura por padrões genéricos e pelas senhas/chave reais das operadoras |

```bash
git push -u origin release/alarm-center-v1
```

Resultado:

```
 * [new branch]      release/alarm-center-v1 -> release/alarm-center-v1
branch 'release/alarm-center-v1' set up to track 'origin/release/alarm-center-v1'.
```

Confirmação pós-push:

| Item | Valor |
|---|---|
| HEAD local | `808394080290aa0ac01550f15ddc5140666f5974` |
| `origin/release/alarm-center-v1` | `808394080290aa0ac01550f15ddc5140666f5974` |
| `git ls-remote` (servidor GitHub) | `808394080290aa0ac01550f15ddc5140666f5974` |
| Commits no remoto | 19 |
| `origin/main` | `79d6ec1` — **intocada** |
| Tags criadas | nenhuma |

URL da branch: <https://github.com/guilhermemj88/GMJ-NetVision/tree/release/alarm-center-v1>

Nenhum merge, nenhuma tag, nenhuma alteração em produção.



## 8. Rastreabilidade

| Item | Hash / identificador |
|---|---|
| Release homologada (IMPLANTAR) | `alarm-lifecycle-d4cacfff67dc` |
| Bundle da release | `d4cacfff67dcd31af8f9cf4e2e206cf005d0ec49ec91dab2b374b768323a4d94` |
| Tarball publicado | `d44f5ca2dc4fae4c4799dd7355ba507cfd16d649c37076b40f35debc9977af9f` |
| Release anterior (rollback) | `alarm-mcp-53a7e646bfb9` · `53a7e646bfb911d4daee58a2499604c2afa744a08338d7c05a7a92e2a9f108b0` |
| Engine corrigido | `dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f` |
| Módulo MCP (artefato) | `d35044c00611f4d262c9c80987f8cedadbe9f48fd805c2ed5665a100a1f22895` (CRLF) |
| Módulo MCP (blob Git, LF) | `13c167e8696d5f2333f7d58084b1c5269b538969b97d3f34be879a53347dd407` |

Evidências da publicação: `/opt/GMJ-NetVision-backups/corrections/2026-12-09-ciclo-vida-alarmes/`
