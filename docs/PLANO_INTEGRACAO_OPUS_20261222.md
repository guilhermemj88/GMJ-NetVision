# Plano de integracao com as correcoes de seguranca do Opus (2026-12-22)

**Status:** plano apenas — nenhuma alteracao foi feita na worktree do Opus (`C:\projetos\GMJ-NetVision-host-credential`) nem no banco de producao. O worktree protegido `C:\projetos\GMJ-NetVision` (115 alteracoes) nao foi tocado.

## 1. Estado das duas linhas de trabalho

| Linha | Local | Branch / base | Situacao |
| --- | --- | --- | --- |
| Seguranca de credencial/cofre (Opus) | `C:\projetos\GMJ-NetVision-host-credential` | `fix/host-credential-redirect` sobre `aeb6dd9f` | **nao commitada**: 13 arquivos modificados (+492/-189) e 4 novos (`host-access-guard.ts` + 3 testes). Nao contem os commits `ee7c7beb`/`a4b793d6` |
| Evolucao SSH/PPPoE/timeout (esta linha) | `C:\projetos\GMJ-NetVision-graficos-release` | `prep/integracao-main-20261217` em `a4b793d6` | commitada ate `a4b793d6`; mudancas desta rodada sao locais (ver `HISTORICO_IMPLEMENTACOES.md` §33) |

**Diferenca de base:** a worktree do Opus esta sobre `aeb6dd9f` (antes do merge `25d79464` do backport VNT e de `ee7c7beb`/`a4b793d6`). Integrar exige rebase/merge sobre `prep/integracao-main-20261217`, nao o contrario.

## 2. O que a implementacao do Opus faz (resumo lido da worktree)

- `application/host-access-guard.ts` (novo): `HostAccessPolicy { canChangeAccess; audit }`, `enforceHostAccessUpdate(hostId, current, input, policy)`:
  - somente ADMIN (`canChangeAccess`) pode mudar `sshEnabled/host/port/username/secret` e `snmpEnabled/host/port/...`;
  - **destino novo com credencial guardada exige reentrada do segredo** (`HOST_CREDENTIAL_REENTRY_REQUIRED`, 409) ou a remocao explicita da credencial;
  - `evaluateSource` usa `port: (input.port as number | undefined) ?? stored.port` — **porta ausente preserva a gravada** (compativel com a minha preservacao de `ssh.port` no PATCH);
  - auditoria `APPLIED` / `DENIED_NOT_ADMIN` / `DENIED_SECRET_REQUIRED` (nunca carrega segredo).
- `host-routes.ts`: `registerHostRoutes(..., { currentUser, enforcePermissions, auditAccess })`; PATCH passa `access: HostAccessPolicy` e mapeia `HostAccessForbiddenError` -> 403 `HOST_ACCESS_ADMIN_REQUIRED` e `HostCredentialReentryRequiredError` -> 409 `HOST_CREDENTIAL_REENTRY_REQUIRED` com `sources`.
- `infrastructure/persistence/prisma-host-repository.ts`: `updateHost(hostId, input, access)` com transacao `SELECT ... FOR NO KEY UPDATE`, chamada a `enforceHostAccessUpdate`, gravacao da credencial e retorno de `accessChanges` para `audit`.
- `routes.ts`: passa `currentUser: auth.userForToken(...)` a `registerHostRoutes`.
- `packages/shared/src/types.ts`: ajustes de tipo (`UpdateHostInput` para o guard).
- `apps/web/src/components/hosts-workspace.tsx`: campos de reentrada (`secretReentry`/`secretPlaceholder`).

## 3. Arquivos em sobreposicao

| Arquivo | Minha mudanca (prep) | Mudanca do Opus | Estrategia |
| --- | --- | --- | --- |
| `apps/api/src/host-routes.ts` | `sshUpdateInput = sshInput.extend({ port: optional() })` em `updateHostSchema` | assinatura de `registerHostRoutes` (+ `currentUser/enforcePermissions/auditAccess`), PATCH com `access` e `try/catch` dos erros do guard | **compativel**: manter o schema com `port` opcional e chamar `hosts.updateHost(hostId, input, access)`; o PATCH nao envia `port` quando ausente (guard preserva a porta gravada) |
| `apps/api/src/infrastructure/persistence/prisma-host-repository.ts` | `sshPort: input.ssh.port ?? existing.sshPort`; credencial com `input.ssh.port ?? existing.sshPort`; create `?? 22` | `updateHost(hostId, input, access)` com `FOR NO KEY UPDATE` + `enforceHostAccessUpdate` + `accessChanges` | **compativel**: a linha `sshPort: input.ssh.port ?? existing.sshPort` e **necessaria** dentro da transacao do Opus (o guard chama de destino mudado quando a porta muda, e o `??` evita dar `undefined` ao Prisma). Aplicar esta linha sobre a versao do Opus, dentro de `$transaction` |
| `apps/api/src/infrastructure/persistence/demo-map-repository.ts` | `applySsh`: `input.port ?? host.ssh?.port ?? 22`; `assertCredentialEncryption` ssh | `updateHost(..., access)`; `assertCredentialEncryption` ampliado; `updateHost` do adapter delegando com `access` | **compativel**: manter `applySsh` com `?? host.ssh?.port ?? 22` (o meu teste `host-routes.test.ts` usa `DemoMapRepository` via adapter) |
| `apps/api/src/infrastructure/persistence/demo-host-repository-adapter.ts` | — | delega `updateHost(hostId, input, access)` | adotar integralmente |
| `apps/api/src/infrastructure/persistence/host-repository.ts` | — | nova assinatura `updateHost(hostId, input, access)` | adotar integralmente (e corrigir os mocks dos testes existentes) |
| `apps/api/src/routes.ts` | registra `SshReadonlyService`/`CircuitResolverService`, `sshHostGateFor` nos clientes SSH | passa `currentUser` a `registerHostRoutes` | **compativel**: ambos adicionam linhas distintas no mesmo arquivo |
| `apps/api/src/host-routes.test.ts` | 4 testes novos de preservacao de porta no PATCH | ajustes de assinatura do harness | manter os 4 testes e adaptar o harness para o `access` do guard |
| `packages/shared/src/types.ts` | `UpdateHostInput.ssh.port?` | tipo `UpdateHostInput` usado pelo guard | reconciliar: `UpdateHostInput.ssh = Omit<SshHostInput,'port'> & { port?: number }` ja implica `port` opcional para `input.port as number | undefined` |
| `apps/web/src/components/hosts-workspace.tsx` | — | campos de reentrada | adotar integralmente |

Testes novos do Opus (nao commitados): `apps/api/src/host-access-guard.test.ts`, `apps/api/src/infrastructure/persistence/prisma-host-repository-access.test.ts`, `apps/web/src/components/hosts-workspace-access.test.ts`.

## 4. Ordem de integracao proposta (quando autorizada)

1. Commit das mudancas do Opus na propria branch `fix/host-credential-redirect` (nao fazer na worktree dele sem autorizacao).
2. `git rebase`/`merge` de `fix/host-credential-redirect` sobre `prep/integracao-main-20261217` (resolver os 7 arquivos da tabela; o conflito real e apenas `prisma-host-repository.ts` e `demo-map-repository.ts`, onde a linha `?? existing.sshPort`/`?? host.ssh?.port ?? 22` deve ficar **dentro** do metodo do Opus).
3. Porta SSH no PATCH:
   - Schema: `sshUpdateInput` com `port` opcional (mantido).
   - Guard: com `port` ausente nao ha mudanca de destino -> nao exige ADMIN nem reentrada (o `evaluateSource` do Opus ja recebe `input.port === undefined` e usa `stored.port`).
   - Com `port` explicita e credencial guardada: ADMIN + reentrada de segredo (409 `HOST_CREDENTIAL_REENTRY_REQUIRED`); superar com a senha no mesmo PATCH (a credencial e regravada).
   - **Caso real MX204 (`Device.sshPort = 2222` x `SshCredential.port = 22`):** nao editar `SshCredential.port` direto no banco. O `current` que o guard le e `Device.sshPort` (nao `SshCredential.port`); a leitura usa `Device.sshPort`. Para alinhar o cofre: PATCH ADMIN com `ssh.port: 2222` **e** `ssh.password` (reentrada) — a credencial e regravada com a porta 2222. Alternativa sem senha: manter como esta (funcional) e alinhar na proxima troca de senha. Validar antes se o `getDecryptedSshCredentials` do Opus passa a exigir `SshCredential.port === Device.sshPort` (nao e o caso hoje).
4. Rodar: `host-access-guard.test.ts`, `prisma-host-repository-access.test.ts`, `hosts-workspace-access.test.ts`, `host-routes.test.ts` (17), `infrastructure/ssh` (450), `ssh-readonly-routes.test.ts` (21), `host-access` suites, `security-p0-auth-bypass.test.ts`; `apps/web` typecheck/test.
5. Homologacao real na IMPLANTAR antes de publicar: PATCH sem `port` (preserva 2222); PATCH como OPERATOR com mudanca de porta -> 403; PATCH como ADMIN mudando porta sem senha -> 409; com senha -> 200 e cofre alinhado ao 2222.

## 5. Riscos e nao-objetivos

- **Nao** alterar `SshCredential.port` por SQL; **nao** aplicar migrations; **nao** publicar.
- A troca de base (`aeb6dd9f` -> `a4b793d6`) significa que a worktree do Opus nao tem os ultimos testes SSH; o rebase pode revelar conflitos em `host-routes.test.ts` (harness) e `types.ts`.
- O guard do Opus protege `README`/UI/rota, mas **nao** altera os coletores (BGP/PPP/MPLS/SNMP); o portao `ssh-host-gate.ts` desta linha e ortogonal e nao interfere.
- Os testes do Opus usam `Prisma` com `FOR NO KEY UPDATE`; a linha `sshPort ?? existing.sshPort` deve permanecer dentro da mesma transacao para nao reintroduzir escrita fora do lock.
