# VNT — backport SSH READ-ONLY (`ssh_read_host`) — PUBLICADO E HOMOLOGADO

**Status:** **publicado e homologado em 2026-12-22 01:48 UTC** (janela de 60 min concluída 02:56:06 UTC; GO com ressalvas documentadas): API `vnt-ssh-readonly-20261222T014810Z`, MCP `mcp-ssh-readonly-20261222T014810Z` (65 ferramentas), gateway v4 (Hermes 34 / tunel 33), conta `svc-mcp-operator` OPERATOR, 35 migrations (nenhuma aplicada), 0 amostras PPPoE dinâmicas novas.  
**Relatório de publicação:** [docs/PUBLICACAO_SSH_READONLY_VNT_20261222.md](../../docs/PUBLICACAO_SSH_READONLY_VNT_20261222.md)  
**Preparação/viabilidade:** [docs/BACKPORT_SSH_READONLY_VNT_20261222.md](../../docs/BACKPORT_SSH_READONLY_VNT_20261222.md)  
**Plano de convergência:** [docs/PLANO_CONVERGENCIA_VNT_20261222.md](../../docs/PLANO_CONVERGENCIA_VNT_20261222.md)

> Os scripts abaixo foram usados (ou preparados) para a publicação controlada; as seções de procedimento descrevem o runbook executado. O backport VNT ainda retorna 200 parcial para `OPTICAL_TRANSCEIVERS` em NE40; o consolidado (`cb51251b`) já aplica 422 fail-closed.

## 1. Objetivo

Disponibilizar na VNT o endpoint `POST /api/hosts/:hostId/ssh/read` e a ferramenta MCP `ssh_read_host` (somente leitura), com gateway v4, perfil operacional restrito do Hermes e conta de serviço `OPERATOR`, **sem aplicar as 22 migrations pendentes** e preservando a correção PPPoE, o desempenho recuperado e todas as funcionalidades existentes.

Resultado esperado: MCP principal **64 → 65** ferramentas; gateway/Hermes **33 → 34**; túnel OpenAI preservado em 33; nenhuma ferramenta administrativa exposta.

## 2. Conteúdo

| Arquivo | Função |
| --- | --- |
| `vnt-ssh-readonly-backport.patch` | Patch da API contra a fonte da release ativa (`vnt-backport-src.tar.gz` + patch PPPoE): 5 arquivos novos + `src/routes.ts` |
| `patch-ssh-readonly.cjs` | Patch cirúrgico do bundle MCP ativo (`server.js` 33 → 34; total 64 → 65) |
| `mcp_gateway.py` | Gateway v4 oficial (SHA-256 `74bda933…0c6f`), multi-perfil + `ssh_limits` |
| `apply-gateway-v4-vnt.py` | Valida/atualiza `gateway.json` (dry-run por padrão; `--apply` grava backup 0600 e substitui atomicamente) |
| `validate-candidate.sh` | Validação offline completa: aplica patches, compila, confere rotas/marcadores, patch MCP e harness |
| `test-harness.ts` | 15 testes offline de política/serviço/rota (executado por `validate-candidate.sh`) |
| `publish-vnt-ssh-readonly.sh` | Publicação controlada com backup, releases novas, conta OPERATOR, drop-ins, gateway v4, pós-verificação e rollback automático em falha |
| `rollback-vnt-ssh-readonly.sh` | Rollback independente a partir do backup |
| `homologate-vnt-ssh-readonly.sh` | Homologação real SOMENTE LEITURA pós-publicação (matriz Huawei + negativos) |

### Hashes dos artefatos de referência

| Artefato | SHA-256 |
| --- | --- |
| `vnt-ssh-readonly-backport.patch` | `0041a65e73ddd6ad7ca669b60690104064f186a4e5124200c271729769ff27e2` |
| `patch-ssh-readonly.cjs` | `4466dbf4182b28c908f884f815c50b7533200027529757c34b1f98263bb8c2d1` (conteúdo idêntico ao consolidado `e5374093`) |
| `mcp_gateway.py` (v4) | `74bda933e8b1fe0e44b892056170e52589e831071f5f8bb3e4d0b60f75970c6f` |
| `validate-candidate.sh` (referência) | — |
| Bundle API ativo reconstruído | `e2f3867ae3a1287c229a15f0af473fe8d7a83ef1e2181eef23947fbcb1b74019` (idêntico à VNT) |
| Bundle API candidato | `8d2c7354cdda71045614e1df0485cccef9972bcc2188e1230ba0a80ecd7da7b9` (1.787.459 B) |
| MCP `server.js` ativo | `53d6c94065181471373ad9e2337ebf6e7a6333faa241fad4e7bb04c401cb1b4f` |
| MCP `server.js` patchado | `5f2e60cd519beed5fbbc92dd0506e1f86f7bdf59f09e54705adcdb8b02f5fe84` |
| Gateway v3 ativo na VNT | `122e6e739ab512cc93d8d68c0ae061ec875cae6e77508f30c38266f5916b1a6e` |

## 3. Validação offline

Pré-requisitos: fonte `vnt-backport-src.tar.gz` (backup `vnt-ssh-mikrotik-20261221T150659Z`), patch PPPoE do consolidado, esbuild 0.28.2, Node 24, bundle MCP ativo `server.js` e `node_modules` do repositório (fastify/zod/ssh2).

```bash
bash deploy/vnt-backport-ssh-readonly/validate-candidate.sh \
  vnt-backport-src.tar.gz vnt-pppoe-exclusao-backport.patch \
  deploy/vnt-backport-ssh-readonly/vnt-ssh-readonly-backport.patch \
  node_modules/.bin/esbuild \
  deploy/vnt-backport-ssh-readonly/patch-ssh-readonly.cjs \
  <mcp-server.js> deploy/vnt-backport-ssh-readonly/test-harness.ts node_modules
```

Resultado esperado:

- `bundle_active` SHA `e2f3867a…b74019` (idêntico ao ativo) e `bundle_candidate` SHA `8d2c7354…7da7b9`;
- `routes active=120 candidate=121 added=/api/hosts/:hostId/ssh/read removed=0`;
- `mcp_tools=33->34 added=ssh_read_host` e hash `5f2e60cd…fe84`;
- `tests passed=15 failed=0`;
- `VALIDACAO_OFFLINE_OK`.

Validação do migrador de gateway (aplica sobre cópia; preserva tokens):

```bash
python3 deploy/vnt-backport-ssh-readonly/apply-gateway-v4-vnt.py \
  --config /tmp/gateway-copia.json \
  --gateway deploy/vnt-backport-ssh-readonly/mcp_gateway.py
# saída esperada: hermes_tools=34 / hermes_has_ssh=True / openai-tunel_tools=33 / openai-tunel_has_ssh=False
```

## 4. Procedimento de publicação (NÃO EXECUTADO)

Pré-requisito: autorização explícita e janela. Executar como root na VNT, com o stage contendo `server.cjs`, `vnt-ssh-readonly-backport.patch`, `patch-ssh-readonly.cjs`, `mcp_gateway.py`, `apply-gateway-v4-vnt.py` e `rollback-vnt-ssh-readonly.sh`.

```bash
bash publish-vnt-ssh-readonly.sh --confirm --stage <dir>
```

O script:

1. Confere release/hash ativo da API (`vnt-pppoe-20261221T225530Z`, `e2f3867a…`), MCP (`mcp-pppoe-online-20261213`, `53d6c940…`), gateway v3 (`122e6e73…`), `/health`, MCP 64, túnel 33, espaço (≥200 MB) e memória (≥512 MB); aborta se algo divergir.
2. Cria `/opt/GMJ-NetVision-backups/vnt-ssh-readonly-<TS>` (`0750 root`) com drop-ins, gateway v3/config (`0600`), dist do MCP, `server.cjs`/`BUILD.json` da API, catálogos de ferramentas, hashes e estados systemd. **Sem dump de banco** (não há migration/schema).
3. Cria releases novas com `node_modules` compartilhado e `install -m 0644` (inodes novos; releases ativas intactas); MCP com `cp -al` + `server.js` patchado (hash esperado); grava `BUILD.json`.
4. Cria/atualiza a conta `svc-mcp-operator` (OPERATOR) via API admin local, verifica login OPERATOR e a rota SSH (404 `HOST_NOT_FOUND` em sonda), grava `/etc/netvision/mcp-operator.env` (`0600 root`).
5. Instala drop-ins com mais `z` (API, MCP e `EnvironmentFile` da conta OPERATOR).
6. Instala gateway v4 (hash esperado) e aplica a configuração via `apply-gateway-v4-vnt.py --apply` (valida 34/33; backup próprio `gateway.json.bak-*` 0600).
7. `systemctl daemon-reload`; reinicia API → MCP → gateway; valida `/health` 200, MCP upstream 65 (sem ferramenta perdida), túnel 33 idêntico, `/healthz` v4.
8. Registra `post-verify.txt`/`systemd-post.txt` no backup. Qualquer falha após o início das alterações executa o rollback automaticamente (`--no-auto-rollback` desativa).

## 5. Homologação real (após publicação autorizada)

```bash
bash homologate-vnt-ssh-readonly.sh /opt/GMJ-NetVision-backups/vnt-ssh-readonly-<TS>/homologacao
```

- Executa leitura somente leitura via MCP upstream (mesmo caminho MCP → API → SSH) com a conta OPERATOR, sem alterar equipamentos nem habilitar SSH.
- Hosts CONNECTED (Huawei): `VERSION`, `SYSTEM_RESOURCES`, `INTERFACES_STATUS`, `BGP_PEERS`, `MPLS_LDP`, `MPLS_LSP`, `ROUTING_TABLE`, `LLDP_NEIGHBORS`, `OPTICAL_TRANSCEIVERS`.
- NE8000: óptica deve retornar 422 `OPERATION_NOT_SUPPORTED_FOR_PLATFORM`; NE40/S5732: óptica permitida (validar CLI real).
- Hosts em falha de SSH: apenas `VERSION` (esperado 502); MikroTik com SSH desligado: apenas `VERSION` (esperado 409 `SSH_DISABLED`).
- Gera relatório JSON/TXT sem saída bruta de comandos; sai diferente de zero se houver resultado `UNEXPECTED`.

## 6. Rollback (independente)

```bash
bash rollback-vnt-ssh-readonly.sh /opt/GMJ-NetVision-backups/vnt-ssh-readonly-<TS>
```

Restaura drop-ins prévios, `mcp_gateway.py` v3, `gateway.json` v3, remove o env da conta OPERATOR, desabilita `svc-mcp-operator` (não apaga), reinicia API → MCP → gateway e confirma release/hashes anteriores, gateway v3 e 33 ferramentas no túnel. Releases novas ficam preservadas para auditoria.

## 7. O que NÃO fazer nesta etapa

- Não executar o script de publicação nem a homologação antes de autorização.
- Não aplicar migrations (as 22 pendentes continuam pendentes), não executar `DELETE`/`DROP`/`TRUNCATE`/`VACUUM FULL`, não limpar histórico.
- Não alterar equipamentos, credenciais, config SNMP, Web, túneis, Hermes/AION ou outras operadoras.
- Não habilitar SSH em MikroTik; não criar laboratórios; não alterar `main` nem o checkout protegido.
