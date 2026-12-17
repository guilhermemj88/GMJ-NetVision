# Correção na Fase 0 do `50-ativar-r33-mcp-vsi.sh` — checagem de `enabled` (23/11/2026)

**O que foi:** na janela de ativação da R3.3 (IMPLANTAR, 23/11/2026) o pré-flight da Fase 0 reprovou (nada foi escrito) porque o script comparava o campo `enabled` da conta de serviço com a letra `t`, e a consulta `select id||'|'||role::text||'|'||enabled …` devolve `true` (concatenação com texto). A conta estava correta (OPERATOR, habilitada).

**Ajuste (1 linha, 86):** o campo passou a ser aceito se for exatamente `t` **ou** `true`. O restante da checagem não mudou: continua exigindo exatamente uma linha (`grep -c .` = 1), papel exatamente `OPERATOR` e id no formato `^[A-Za-z0-9_-]{8,64}$`.

| Versão | SHA256 |
|---|---|
| Original (instalado em 20/11, `…orig-pre-ajuste-enabled`) | `c79b0fd5bac40a352629866111c19904ac7444dc43d1bcda313354e95ad2b6ef` |
| **Executado na janela (14:58:40Z) = este arquivo** | `27fc450ba2c2cea0ff40228815e4ac014ff1e5e4c428dbd606c9f242b05c4a33` |

Diff exato: `CORRECAO-50-ativar-enabled-20261123.patch` (1 linha removida, 1 adicionada).

**Testes locais** (`test-50-ativar-conta-check.sh`; extraem o bloco real do script e simulam o banco; sem rede/banco/systemd): 33 casos, PASS.
- Aprova: `OPERATOR|t`, `OPERATOR|true`.
- Reprova: `f`, `false`, vazio, `TRUE`, `True`, `T`, `1`, `yes`, `on`, `tt`, `trueX`, `true ` / ` true` (espaços), `tr`, NULL (sem linha); papéis `ADMIN`, `VIEWER`, `operator`, `OPERATOR2`, vazio; nenhuma conta; duas contas; linha em branco; id curto, com caractere inválido ou vazio.
- No script **original** o caso `true` é reprovado (documenta o defeito); 3 variantes erradas da correção (`-n`, prefixo `t*`, sem checar `enabled`) fazem o teste FALHAR (sensibilidade comprovada).
- Observação **preexistente** (igual no original, inalcançável com a consulta real de 3 colunas): o script lê só o 3º campo (`cut -f3`); um 4º campo sobrando seria ignorado. Não foi alterado nesta revisão.

**Cosmético não alterado:** a mensagem de falha ainda diz `(esperado OPERATOR/t)`.

**Origem do arquivo:** o ativador e os demais scripts de operação da R3.3 (`lib-ops.sh`, `ops.env.sh`, `20-gates…`, `40-rollback…`) eram mantidos apenas nos artefatos de staging, fora do Git. Esta cópia versionada é a executada em produção.
