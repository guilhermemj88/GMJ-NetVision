# Plano de implantacao em duas operadoras — IMPLANTAR (referencia) e ITOP

**Data:** 2026-12-21
**Status (atualizado 2026-12-22):** **Fase A concluida na IMPLANTAR** (GO; releases `mcp-consolidado-aeb6dd9f`, conta `svc-mcp-operator`, 10 hosts corrigidos, gateway v4 com perfil `ssh_readonly` para `hermes-implantar`; ver [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md)). **VNT:** backport PPPoE publicado e homologado em 2026-12-21 22:55 UTC (`vnt-pppoe-20261221T225530Z`); convergencia definitiva ao consolidado em planejamento (nada executado) em [`PLANO_CONVERGENCIA_VNT_20261222.md`](./PLANO_CONVERGENCIA_VNT_20261222.md). **Fase B concluida na ITOP (somente leitura)** — [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md) e plano especifico [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) (reconciliacao de migrations/features ITOP atualizada em §11). **Fase C (publicacao na ITOP) NAO iniciada** — aguarda Gates G1-G3 do plano especifico. Hermes/AION e SPEEDYWAY nao alterados; nenhuma migration/deploy nesta etapa.
**Fora de escopo:** VNT e SPEEDYWAY nao sao alteradas. AION/HERMES nao sao alterados (exposicao de `ssh_read_host` no gateway e proposta separada, ver `docs/CATALOGO_MCP_NETVISION.md` §3 e `docs/SSH_READONLY_MCP.md`).

## 1. Principios

1. **Mesmo codigo-fonte oficial** (`guilhermemj88/GMJ-NetVision`): nenhum fork, patch manual em `dist/server.js`, bundle acumulado ou ajuste por operadora. O build normal de `tools/mcp-netvision` (`tsc` + `scripts/copy-assets.cjs`) e o build da API (`tsup`) produzem os artefatos publicados nas duas operadoras.
2. **IMPLANTAR e a instalacao de referencia**: so depois de homologar la (API + MCP consolidados, `ssh_read_host` com classificacao por plataforma e schema estrito, 65 tools identicas ao publicado atual) o mesmo procedimento e autorizado para a ITOP.
3. **Isolamento total entre operadoras**: nada especifico da IMPLANTAR (IDs de hosts, IPs, credenciais, senhas, chaves, contas de servico, `gateway.json`, `.env`, nomes de release locais, allowlists) e copiado para a ITOP. Cada operadora tem banco, credenciais, backup e rollback proprios.
4. **Sem deploy automatico**: cada publicacao exige aprovacao explicita e deixa evidencia em documento proprio.
5. **Nada muda em equipamento**: sem comandos de escrita, sem alterar SSH/ACL/config de rede, sem desconectar sessoes.

## 2. Estado atual da IMPLANTAR (referencia)

| Item | Valor |
| --- | --- |
| API ativa | `mcp-consolidado-aeb6dd9f` (`SOURCE_SHA=aeb6dd9f…`; `server.cjs` `3139929c…`, 19:06 UTC) — 65 tools preservadas, classificacao por plataforma e traducao RouterOS MPLS |
| MCP ativo | `mcp-consolidado-aeb6dd9f` (65 tools, `dist/server.js` `5a3dd0ad…`, build normal do fonte) — `tools/list` identico ao anterior (`contractDiffs=[]`) |
| Inventario | 10 hosts com `vendor`/`model` corrigidos por evidencia SNMP; `BHE-VTA-6730-MPLS-02` UNRESOLVED |
| Conta do MCP | **`svc-mcp-operator` (OPERATOR)** ativa (`/etc/netvision/mcp-operator.env`, `0600 root`); `admin` preservada |
| Gateway read-only | `netvision-mcp-readonly.service` (3344/3345) **v4**: perfil `ssh_readonly` + `ssh_limits` do §11; `hermes-implantar` = `diagnostico+ssh_readonly` (35 tools; token inalterado); `openai-tunel` sem SSH |
| Web | inalterada nesta linha de trabalho |

Pre-requisitos para a publicacao na IMPLANTAR — **cumpridos em 2026-12-21**: backup verificavel + hashes + `tools/list` antes/depois + rollback + homologacao real das 17 operacoes por fabricante + testes negativos via MCP + impacto operacional; resultados em [`PUBLICACAO_MCP_CONSOLIDADO_20261221.md`](./PUBLICACAO_MCP_CONSOLIDADO_20261221.md) e [`HOMOLOGACOES_EVIDENCIAS.md`](./HOMOLOGACOES_EVIDENCIAS.md) §17.

## 3. Fase A — Publicacao na IMPLANTAR (referencia) — CONCLUIDA em 2026-12-21 (GO)

1. Confirmar com o responsavel: aprovacao da release, janela e hash dos artefatos a publicar (build reproduzivel a partir do commit aprovado).
2. Pre-flight somente leitura: versao ativa de API/Web/MCP, `tools/list` atual (65) e hashes; servicos systemd; drop-ins vigentes; `ls /opt/netvision-auto-activate/releases | tail`.
3. Backup verificavel + rollback independente (diretorio proprio `.../rollback/<release>/`) conforme runbook existente.
4. Publicar API e MCP (MCP somente se `tools/list` do build = 65 e `missing=[]`). Web: nao republicar sem mudanca.
5. Migrations: conferir `prisma migrate status`; **nenhuma migration nova** e esperada nesta release; se houver divergencia, parar.
6. Homologar via MCP real: `tools/list` 65 identicas; matriz de 17 operacoes por fabricante (Huawei S6730 17/17, S6750 V600 15/17 com 422 explicito em ARP/OPTICAL, NE8000 V800 16/17, MikroTik 14/17 com erro explicito de MPLS, OLT 422, hosts sem vendor/model 422 ate aplicar a proposta de identidade); testes negativos (campo `command` rejeitado antes de SSH, host de outra operadora, VIEWER, operacao incompativel, injeção); impacto (SNMP paralelo 18 equipamentos, coleta seletiva 60 s, governador SNMP, Fast Observer, interfaces virtuais, dashboards, RBAC).
7. Aplicar (se aprovado) a proposta de identidade dos 10 hosts (secao 3.1 de `COMPATIBILIDADE_SSH_FABRICANTES.md`) e revalidar; BHE-VTA-6730-MPLS-02 fica pendente de coleta SNMP.
8. Registrar evidencias e parecer GO/NO-GO por operacao/fabricante em `docs/HOMOLOGACOES_EVIDENCIAS.md` e doc de publicacao; atualizar `ESTADO_DO_PROJETO.md`, `ROADMAP.md`, `HISTORICO_IMPLEMENTACOES.md`.
9. (Somente com aprovacao especifica e separada) preparar conta `svc-mcp-operator` e perfil restrito do gateway com `ssh_read_host`.

## 4. Fase B — Preparacao da ITOP (somente leitura) — CONCLUIDA em 2026-12-21 (ver `DIAGNOSTICO_ITOP_20261221.md`)

Levantamento obrigatorio na ITOP, sem alterar nada:

| # | Item | Como obter | Criterio de aceite |
| --- | --- | --- | --- |
| 1 | Versao atual do NetVision (API, Web, MCP, commits/releases ativos, servicos systemd, drop-ins) | comandos de leitura no servidor ITOP; hashes dos artefatos | inventario registrado e comparado com o branch oficial |
| 2 | Inventario de todas as ferramentas MCP existentes | `tools/list` real do MCP da ITOP (JSON completo) | lista de nomes/schemas/annotations; diferencas vs 65 da referencia explicitadas (ferramentas especificas da ITOP preservadas) |
| 3 | Fabricantes, modelos e firmwares dos equipamentos | `Device` da ITOP (vendor/model/deviceType/sshEnabled) + ultimo `DeviceMetricSample.sysDescr/sysObjectId` + resolvador deterministico | matriz propria da ITOP; hosts sem vendor/model diagnosticados (nao copiar a lista da IMPLANTAR) |
| 4 | Compatibilidade de API, banco e migrations | `prisma migrate status`, schema/versao do banco, endpoints usados pelo MCP | migrations pendentes listadas; nenhuma migration aplicada na preparacao |
| 5 | Funcionalidades especificas da instalacao | comparacao de `tools/list`, rotas ativas, config da ITOP vs referencia | lista do que precisa ser preservado (sem substituir por config da IMPLANTAR) |
| 6 | Gateway MCP/AION/HERMES da ITOP | `gateway.json` local (leitura), perfis, clientes, blocos | proposta propria da ITOP (nao replicar `gateway.json` da IMPLANTAR) |
| 7 | Conta de servico do MCP da ITOP | username em `.env`/unidade (sem ler senha) + papel no banco | proposta de conta OPERATOR dedicada propria da ITOP |
| 8 | Isolamento de credenciais/dados/permissoes | hosts/IDs/usuarios/segredos da ITOP sao proprios; nenhum segredo da IMPLANTAR sera usado | confirmacao expressa no plano de execucao da ITOP |
| 9 | Backup e rollback independentes | espaco em disco, diretorios de backup/rollback da ITOP, procedimento proprio | runbook da ITOP aprovado antes da publicacao |

Saida da Fase B (concluida): [`DIAGNOSTICO_ITOP_20261221.md`](./DIAGNOSTICO_ITOP_20261221.md) e [`PLANO_PUBLICACAO_ITOP.md`](./PLANO_PUBLICACAO_ITOP.md) com versao-alvo, diferencas encontradas (repo `00d993e`; MCP 63 tools; gateway v3 33 tools; migrations divergentes com `localAs` duplicado e `BGP_TRANSIT` ausente do consolidado; conta `aion-svc` VIEWER; backup recente inexistente), riscos, plano de publicacao, rollback e criterios de GO/NO-GO. **Sem aprovacao sobre esse documento (Gate G3), nada e publicado na ITOP.**

## 5. Fase C — Publicacao na ITOP (somente apos aprovacao da Fase B) — NAO INICIADA (Gate G3 pendente; passos detalhados em `PLANO_PUBLICACAO_ITOP.md`)

1. Pre-flight e backup/rollback da ITOP (independentes; nunca reutilizar backup da IMPLANTAR).
2. Publicar exatamente os mesmos artefatos (mesmo commit, mesmos hashes) da release homologada na IMPLANTAR.
3. Migrations: aplicar somente as que a ITOP precisar e que tenham sido homologadas; se a ITOP estiver em schema diferente, parar e reavaliar.
4. Homologacao na ITOP: `tools/list` (65 + ferramentas proprias preservadas), matriz SSH real por fabricante/modelo/firmware da ITOP (usando apenas equipamentos cadastrados e autorizados da ITOP), testes negativos, isolamento por operadora, impacto nos servicos.
5. Evidencias e parecer GO/NO-GO da ITOP em documento proprio; atualizar `ESTADO_DO_PROJETO.md`/`HOMOLOGACOES_EVIDENCIAS.md`.

## 6. Riscos e controles

| Risco | Controle |
| --- | --- |
| Replicar bundle/patch manual em vez do build oficial | Publicar somente artefato de build do commit aprovado; comparar hashes e `tools/list` |
| Replicar IDs/equipamentos/credenciais/config da IMPLANTAR | Revisao obrigatoria de `.env`, `gateway.json`, allowlists e banco da ITOP antes de publicar; nenhum segredo cruzado |
| Divergencia de schema/migrations entre operadoras | `prisma migrate status` obrigatorio; nenhuma migration nao homologada |
| Perda de ferramenta especifica da ITOP | Comparar `tools/list` antes/depois e contrato por tool (nao apenas contagem) |
| Regressao na coleta SNMP (18 equipamentos, seletiva 60 s, governador, Fast Observer) | Monitoramento de impacto como na homologacao da IMPLANTAR; rollback imediato se houver regressao |
| Trocar conta do MCP sem validar | Manter `admin` intacta; conta OPERATOR dedicada criada e validada em janela propria; rollback por drop-in |

## 7. Gates de aprovacao

- **Gate 1 — CUMPRIDO (2026-12-21):** aprovacao para publicar a release consolidada + compatibilidade SSH na IMPLANTAR (Fase A). Resultado: GO.
- **Gate 2 — CUMPRIDO (2026-12-21):** parecer GO da Fase A e autorizacao para o levantamento somente leitura na ITOP (Fase B). Resultado: diagnostico concluido.
- **Gate 3 — PENDENTE:** aprovacao do `PLANO_PUBLICACAO_ITOP.md` (Gates G1-G2 do doc: merge das features ITOP/reconciliacao de migrations, diff API/Web, backup proprio) e da janela para publicar na ITOP (Fase C).
- **Gate 4 — CUMPRIDO na IMPLANTAR (2026-12-21):** conta de servico dedicada `svc-mcp-operator` (OPERATOR) e perfil restrito `ssh_readonly` (gateway v4) exposto ao cliente Hermes da IMPLANTAR. Nas demais operadoras (ITOP/VNT/SPEEDYWAY) permanece pendente de aprovacao propria; qualquer alteracao da skill/`config.yaml` do Hermes exige autorizacao especifica.
