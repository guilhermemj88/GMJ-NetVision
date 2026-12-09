# SPEEDYWAY — estudo do build compatível

**Data:** 2026-12-09 · **Modo:** somente leitura em produção; build em `/var/tmp`, já removido.
**Nenhum deploy, nenhum arquivo de produção alterado.**

---

## 1. O que a SPEEDYWAY é, de fato

| Item | Valor |
|---|---|
| Host | `167.250.0.1:3322` · `guilherme` **sem sudo** |
| SO / Node | Ubuntu 26.04 LTS · **Node v22.23.4** |
| Código | `/opt/GMJ-NetVision` — **repositório Git**, branch **`main`** |
| Commit | `0b512519` — `feat(web): port responsive/mobile interface to Speedway` (30/10/2026) |
| WIP no servidor | 2 entradas (`package-lock.json` modificado, `tools/alarm-rules/` não rastreado) |
| Fontes | `apps/api/src` 326 `.ts` · `packages/shared/src` 41 `.ts` — **completos** |
| Build | `apps/api/tsup.config.ts` presente; `tsup`, `tsc`, `prisma`, `vitest` em `node_modules/.bin` |
| Deploy | `ExecStart=npm run start -w @gmj/api` — sem modelo `releases/`, **0 drop-ins** |
| Bundle em produção | `c585c564…` · 1.798.952 B · 22/10/2026 |
| `/home/guilherme` | **não existe** (gravável apenas `/tmp` e `/var/tmp`) |

## 2. Determinismo do build

Rebuild do código em `/var/tmp/swbuild`, sem patch:

- gerado `b9cf9350…` · 1.799.438 B — **≠** publicado `c585c564…`
- A diferença é **apenas o caminho nos comentários do sourcemap**
  (`// ../../packages/shared/src/x.ts` virou `// ../../../../../opt/GMJ-NetVision/...`),
  porque o build foi feito fora de `/opt/GMJ-NetVision`.
- **Conclusão:** o `src` corresponde ao `dist` publicado; o build **é reproduzível
  bit a bit se feito in-place**. A diferença observada é artefato do ambiente
  isolado, não do código.

## 3. A correção do ciclo de vida é portável

| Verificação | Resultado |
|---|---|
| Base do `alarm-engine.ts` | md5 `252329953c0d47e42b0c7a1bf1a837e2` — **idêntico** à base da IMPLANTAR |
| `git apply --check` do patch | **OK** |
| Após o patch | sha256 `dd03bd4e4a9cef553a09c8a0e23f1a31015f5a66a23e7fd61ad1479a2069116f` — **o mesmo arquivo homologado** |
| Build com a correção | exit 0 em 254 ms · bundle `526cdd51…` · **+547 bytes** |
| `node --check` | OK |
| Marcas no bundle | `hasOpenForRule` 3 · `recoveryOnly` 2 |
| Dependências novas | **nenhuma** — importa só `@gmj/shared` e módulos internos que já existem |
| Migration | **nenhuma** — o enum `AlarmType` não muda |

## 4. O que NÃO é portável direto

| Item do pacote | Por que não | O que fazer |
|---|---|---|
| `packages/shared/src/types.ts` | o enum `AlarmType` da SPEEDYWAY **não tem** `JUNIPER_DDOS_MITIGATION` (nem `LONG_HISTORY_PERIODS`) | porte **seletivo**: só o que a correção usa já existe lá |
| 3 ferramentas MCP novas da Central | dependem de `/api/alarm-rules`, rota que a SPEEDYWAY **não tem** | avaliar trazer a rota antes das ferramentas |
| Módulo MCP do pacote | o da SPEEDYWAY tem 20 ferramentas (`32b038fc…`) contra 23 | substituir o módulo **e** o gateway juntos |
| Publicador | não há `releases/` nem sudo | decidir entre adotar o modelo de releases ou uma variante com backup do `dist` |

## 5. Caminho recomendado para a SPEEDYWAY

**Etapa A — correção do ciclo de vida (baixo risco, ganho imediato)**
1. Backup do `dist` atual (`c585c564…`) e do `src/application/alarm-engine.ts`.
2. Aplicar `CORRECAO-CICLO-VIDA-ALARMES.lf.diff` (aplica limpo, comprovado).
3. Build in-place: `npx tsup` em `apps/api` (Node 22, 254 ms).
4. `node --check dist/server.cjs` e conferir `hasOpenForRule`/`recoveryOnly`.
5. Restart do `netvision-api` e gate funcional com as credenciais da operadora.
6. **Não tocar** no MCP nem no gateway nesta etapa.

Risco: baixo. Não muda contrato, não muda banco, não muda enum. Só afeta quais
alarmes o motor reavalia.

**Etapa B — MCP / Central (médio risco)**
Exige trazer `/api/alarm-rules` e trocar módulo + gateway. Fazer depois, com
build próprio e aceite próprio.

## 6. Bloqueio conhecido

`guilherme` não tem sudo na SPEEDYWAY, e `/home/guilherme` não existe. Publicar
lá exige definir o caminho de privilégio (root direto ou política de sudo) antes
de qualquer alteração.
