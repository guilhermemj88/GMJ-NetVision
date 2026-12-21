# SSH em MikroTik RouterOS — diagnóstico do timeout e suporte read-only via canal `exec`

Documento de conhecimento e portabilidade. Registra o diagnóstico do `TIMEOUT: SSH connection timeout` no host `CCR 1036 - SERVIDOR` da IMPLANTAR (2026-12-21), a correção implementada e **publicada na IMPLANTAR** (release `ssh-mikrotik-340207dd`, 2026-12-21 00:57 UTC, sem migration) e o roteiro para atualizar as demais operadoras (SPEEDYWAY, VNT, ITOP) com a mesma correção.

> **Estado:** publicado e homologado na IMPLANTAR — `Testar SSH` do `CCR 1036 - SERVIDOR` → `CONNECTED` (`SSH RouterOS respondeu (identidade: DMZ SERVIDORES E TELEFONIA)`) em 2026-12-21T00:57:36Z e monitor de 60 min sem regressões. Evidências da publicação em [`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md). Nas demais operadoras (SPEEDYWAY, VNT, ITOP) a correção **ainda não foi aplicada** (checklist §6).

## 1. Sintoma

- Host `CCR 1036 - SERVIDOR` (`vendor=Mikrotik`, `model=CCR 1036`, SSH em `172.20.0.1:2222`, RouterOS 6.46.1) aparece na tela de hosts como `SSH · Configurado · segredo protegido` e o botão **Testar** retorna `TIMEOUT: SSH connection timeout`.
- `DeviceSourceHealth` (fonte `SSH`) fica `FAILED` com `lastErrorSafe = SSH connection timeout`; a fonte `SNMP` do mesmo host fica `CONNECTED`.
- No `/log print` do RouterOS aparecem as tentativas do NetVision como login seguido de logout imediato: `user <usuário> logged out from <IP do servidor NetVision> via ssh`. **A autenticação funciona** — a sessão é encerrada pelo próprio cliente SSH alguns segundos depois do handshake.
- O login interativo humano (cliente OpenSSH) no mesmo host/porta funciona normalmente, o que mascara o problema quando o teste é feito "na unha" no equipamento.

## 2. Causa raiz (evidência somente leitura, 2026-12-21 00:30–00:35 UTC)

Sonda executada no servidor da IMPLANTAR usando o `ssh2` 1.17.0 da release ativa (`snmp-scheduler-0d5c5744`) e a credencial SSH descriptografada apenas em memória (nada foi impresso nem gravado; scripts temporários removidos). Nenhuma alteração em produção, banco ou equipamento.

1. **Keepalive do `ssh2` derrubava a sessão antes de qualquer comando.**
   O `SshClientImpl` criava a conexão com `keepaliveInterval: 2000` e `keepaliveCountMax: 2`. O `ssh2` implementa o keepalive como `GLOBAL_REQUEST keepalive@openssh.com` e só considera a sessão viva quando o servidor responde `REQUEST_SUCCESS`/`REQUEST_FAILURE`. O RouterOS 6.46.1 **ignora** esse pedido: a sonda registrou `ready` em ~1,77 s, pings enviados em ~3,77 s e ~5,77 s sem resposta e erro `Keepalive timeout` (`level: client-timeout`) em ~7,78 s. O `safeError` traduzia a mensagem para `SSH connection timeout` — exatamente o texto exibido pela API (cada `POST /api/hosts/:id/test/ssh` respondia 200 em ~7,9 s).
2. **Shell interativo não serve para o RouterOS.**
   Com o keepalive desligado, o shell de canal cru do `ssh2` (`connection.shell`) recebe o banner/ajuda do RouterOS, sequências de controle (`ESC[9999B…`, `ESC[6n` — consulta de posição de cursor) e **nunca devolve prompt** no formato reconhecido pelo cliente (`<host>`, `[host]`, `user@host>`); comandos enviados depois disso são ignorados. O RouterOS espera um terminal que responda `ESC[<linha>;<coluna>R`, como o OpenSSH faz. O resultado no NetVision seria aguardar até o timeout de shell.
3. **O canal `exec` funciona.**
   `connection.exec('system identity print')` retorna `  name: DMZ SERVIDORES E TELEFONIA\r\n\r\n` com exit code 0 em cerca de 1 s — um comando por processo, com exit-status, sem prompt e sem keepalive.

Estado das fontes SSH na IMPLANTAR no momento do diagnóstico (00:35 UTC): `CONNECTED` 14, `FAILED` 4, `CONFIGURED` 1, `DISABLED` 4. Os outros três hosts com `FAILED` **não são MikroTik** e não são afetados por esta correção: `IIE-VSR-X15-OLT-01` (`SSH command timeout`), `VTA-MX204-BGP-01` e `RNS-UAY-6720-MPLS-01` (`SSH transport failed`).

## 3. Correção implementada em código (commit `9123171d`, 2026-12-21) — publicada na IMPLANTAR na release `ssh-mikrotik-340207dd`

| Arquivo | Mudança |
| --- | --- |
| `apps/api/src/infrastructure/ssh/ssh-client-impl.ts` | (a) keepalive do `ssh2` **desligado por padrão** (`keepaliveIntervalMs`/`keepaliveCountMax` opcionais; a sessão continua limitada por `readyTimeout`, `shellTimeoutMs` e `execTimeoutMs`); (b) novo `executeExec(host, command)` pelo canal `exec` — comando único validado (sem CR/LF/NUL, até 512 caracteres), timeout (`execTimeoutMs`, default `shellTimeoutMs ?? readyTimeout + 7000`), `exitCode` do exit-status, mesma classificação de erro (`safeError`) e as mesmas métricas (`SshExecutionMetrics`) do `execute()`; bloqueado quando `diagnostic` está ativo (`SSH_DIAGNOSTIC_POLICY_BLOCKED`); `contextCommand` não se aplica (cada `exec` é um processo independente); (c) `safeError` passa a considerar também `level` do `ssh2` e `timed out`, de modo que timeout de handshake vira `SSH connection timeout` (estado `TIMEOUT` na Web) em vez de `SSH transport failed`. |
| `apps/api/src/infrastructure/ssh/mikrotik-routeros.ts` (novo) | `MIKROTIK_IDENTITY_COMMAND = 'system identity print'` (verificado no RouterOS 6.46.1) e `parseRouterOsIdentity` — extrai `name:`, remove caracteres de controle e limita a 64 caracteres. |
| `apps/api/src/infrastructure/ssh/ssh-driver-select.ts` | `isMikroTikVendor` (`mikrotik`, `routeros` ou `routerboard`, sem diferenciar caixa) e `supportsSshInterfaceDiscovery` (falso para MikroTik). |
| `apps/api/src/infrastructure/ssh/ssh-interface-service.ts` | `testConnectivity`: para MikroTik usa `executeExec(host, 'system identity print')` e responde `CONNECTED` com `SSH RouterOS respondeu (identidade: <nome>)`; exit code ≠ 0 ou saída sem identidade → `FAILED` (`SSH respondeu, mas o RouterOS não retornou a identidade`); erros seguem a classificação existente (`AUTH_INVALID`, `TIMEOUT`, `UNREACHABLE`, `FAILED`). `discoverInterfaces` (portanto `enrichInterfaceMetadata`/`enrichInterfaces`) rejeita MikroTik com `SSH interface discovery is not supported for MikroTik RouterOS` — nenhum comando Huawei VRP é enviado a um RouterOS. `enrichOpticalPower` não faz nada para MikroTik. |
| `apps/api/src/infrastructure/snmp/snmp-service.ts` | `discoverAndPersist` não chama o enriquecimento SSH de interfaces para vendors sem descoberta SSH (`supportsSshInterfaceDiscovery`), para que um ciclo de descoberta SNMP não sobrescreva para `FAILED` o estado SSH de um MikroTik. |
| `apps/api/src/credential-governance.test.ts` | Inventário fechado de chamadores de `getDecryptedSshCredentials`: `ssh-interface-service.ts` passa de 2 para 3 (o novo ponto é o teste MikroTik via `exec`, somente `system identity print`), revisado explicitamente. |

Não há migration, alteração de schema, endpoint novo, ferramenta MCP nova ou mudança de flags. O coletor SNMP, o Fast Observer, as automações e as interfaces virtuais não são tocados. A descoberta de interfaces continua vindo do SNMP (perfil MikroTik existente).

### O que muda na prática após publicar

- O botão **Testar SSH** de um host MikroTik passa a responder `CONNECTED` com a identidade do equipamento; o estado da fonte SSH deixa de ficar `FAILED` por causa do keepalive.
- Hosts Huawei/Juniper/desconhecidos mantêm exatamente o fluxo anterior (shell + prompt); a única diferença é que o keepalive do `ssh2` deixa de ser enviado por padrão (sessões continuam limitadas pelos timeouts existentes).
- Timeout de handshake passa a aparecer como `TIMEOUT` (antes `FAILED` com `SSH transport failed`).

## 4. O que NÃO foi feito / limitações

- **Sem descoberta de interfaces por SSH em RouterOS**: `enrichInterfaceMetadata`/`enrichInterfaces` rejeitam MikroTik explicitamente; as interfaces continuam vindo do SNMP. Um driver RouterOS via `exec` (`/interface print …`) pode ser avaliado no futuro.
- **Sem coleta adicional por SSH em MikroTik** (óptica, BGP, VSI, PPPoE etc.).
- **Publicação não executada**: a correção está apenas em código/testes/documentação; a release ativa da IMPLANTAR permanece `snmp-scheduler-0d5c5744`.
- Os outros três hosts com SSH `FAILED` (`IIE-VSR-X15-OLT-01`, `VTA-MX204-BGP-01`, `RNS-UAY-6720-MPLS-01`) precisam de investigação própria.

## 5. Validação local (2026-12-21)

| Verificação | Resultado |
| --- | --- |
| Suíte API completa (`npm test -w @gmj/api -- --run`) | **358 arquivos passaram, 21 skipped (379)**; **5.488 testes passaram, 132 skipped**; 0 falhas (skips = PostgreSQL/laboratórios sem `DATABASE_URL`, baseline) |
| Testes novos | `ssh-client-exec.test.ts` 10/10 (exec, exit code, validação do comando, bloqueio em diagnóstico, timeout, classificação auth/handshake/refused, erro de transporte, keepalive default × configurado, métricas); `mikrotik-routeros.test.ts` 5/5 (detecção de vendor, parser da identidade, comando read-only); `snmp-service.ssh-vendor.test.ts` 4/4 (MikroTik não chama enriquecimento SSH; Huawei/Juniper/desconhecido inalterados) |
| Testes estendidos | `ssh-interface-service.test.ts` 20/20 (+7 MikroTik: `CONNECTED` via exec, variantes de vendor, saída inválida/exit ≠ 0, classificação de erros, credencial ausente, bloqueio de comandos VRP, óptica intocada); `ssh-client-impl.test.ts` 25/25 (caso 4 atualizado: timeout de handshake agora é `SSH connection timeout`); `credential-governance.test.ts` 6/6 |
| Typecheck (`npm run typecheck -w @gmj/api`) | 0 erros |
| Build (`npm run build -w @gmj/api`) | concluído |
| Base de produção (`0d5c5744` + cherry-pick `9123171d` = commit `340207dd`, branch `release/ssh-mikrotik-20261221`) | suíte API **353 arquivos / 5.434 testes** passaram (21/132 skipped), typecheck 0 erros, build OK (`server.cjs` SHA-256 `5645a592f904485bc5c1eaaeece94b73bfac59589a225ad724121df9806d193f`) |
| Publicação e homologação real na IMPLANTAR (2026-12-21 00:57 UTC) | `Testar SSH` do `CCR 1036 - SERVIDOR` → HTTP 200 em 1,814 s, `CONNECTED` com identidade `DMZ SERVIDORES E TELEFONIA`; `DeviceSourceHealth` SSH `CONNECTED`; monitor de 60 min sem regressões — ver [`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md) |
| Publicação na VNT (2026-12-21 15:07 UTC) | release `/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f` (backport sobre a linhagem de produção da VNT `vnt-hosts-perf-1feab410`, fonte reconstruída do sourcemap + rebuild bit-exato; bundle `server.cjs` SHA-256 `c0b56a5f…`; drop-in `z…-ssh-mikrotik.conf`); `/health` 200 (porta 3333), PID 570882, `NRestarts=0`, 6 units `active`, `/api/hosts` 200 (11 hosts), `DeviceSourceHealth` SSH 5 CONNECTED/2 FAILED/4 DISABLED (inalterado); **limitação:** os 4 hosts MikroTik da VNT estão com `sshEnabled=false` → `test/ssh` responde `state=DISABLED`, sem teste ponta a ponta — ver [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §17 |
| Não executado | Publicação em SPEEDYWAY e ITOP; migration (não há) |

## 6. Atualização das demais operadoras (SPEEDYWAY, VNT, ITOP)

A correção é **do lado do NetVision** — não exige nenhuma alteração no RouterOS (não habilitar serviço, não criar usuário, não alterar `/ip service`, firewall ou qualquer configuração). Cada operadora é atualizada de forma independente, somente após aprovação específica e com backup/rollback próprios. A IMPLANTAR recebeu a correção na release `ssh-mikrotik-340207dd` (commit `340207dd`, cherry-pick de `9123171d` sobre `0d5c5744`); a **VNT** recebeu a correção em 2026-12-21 15:07 UTC (release `vnt-ssh-mikrotik-c0b56a5f`, backport sobre a linhagem de produção da VNT `vnt-hosts-perf-1feab410` — a linhagem da VNT não contém os commits da consolidação; a fonte foi reconstruída do sourcemap da release ativa e o rebuild de controle reproduziu o bundle de produção bit a bit; detalhes em [`PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md`](./PUBLICACAO_COLETA_SELETIVA_SNMP_20261221.md) §17). Nas demais operadoras (SPEEDYWAY, ITOP) é necessário publicar uma release que contenha o commit `9123171d` (ou `340207dd`) ou aplicar o mesmo backport na linhagem da operadora.

Checklist por operadora:

1. **Publicar a release da API** com este código (mesmo procedimento de publicação/release versionada; **sem migration**), mantendo as flags e a allowlist atuais da operadora.
2. **Conferir o inventário** (somente leitura): hosts cujo `Device.vendor` contenha `Mikrotik`, `RouterOS` ou `Routerboard`; `sshEnabled=true`; `sshHost`/`sshPort` corretos (ex.: porta 2222 em CCR); `sshUsername` e credencial SSH cadastrada (segredo protegido pelo `CredentialVault`).
3. **Confirmar o login humano** a partir do servidor NetVision (sem imprimir segredo): `ssh -p <porta> <usuario>@<host>` deve abrir a CLI do RouterOS. No RouterOS, `/log print` mostra os acessos SSH.
4. **Testar pela Web**: editar o host → SSH → **Testar**. Esperado: `CONNECTED` com a mensagem `SSH RouterOS respondeu (identidade: <nome>)`. Se retornar `TIMEOUT`/`AUTH_INVALID`/`UNREACHABLE`, investigar rede/credencial/porta — o keepalive deixou de ser a causa.
5. **Verificar a saúde das fontes** após um ciclo de descoberta SNMP: a fonte SSH do MikroTik não deve ser sobrescrita para `FAILED` pelo enriquecimento de interfaces (que é pulado para MikroTik).
6. **Rollback**: voltar a release anterior; não há alteração de banco a desfazer. O comportamento antigo (timeout em MikroTik) retorna.
7. **Não executar** nenhum comando administrativo nos equipamentos; toda a verificação é somente leitura.

Observações de portabilidade:

- A detecção é por `vendor` do inventário; se um RouterOS estiver cadastrado com outro fabricante (ex.: vazio/`Generic`), ele continuará no fluxo Huawei VRP — corrigir o cadastro do `vendor` para `Mikrotik` (ou variante) antes do teste.
- Nenhuma configuração específica da IMPLANTAR (IP, host, usuário, porta) está embutida no código: o comando `system identity print` é genérico de RouterOS.

## 7. Pendências e próximos passos

1. ~~Aprovação para publicar na IMPLANTAR~~ — **concluído em 2026-12-21 00:57 UTC**: release `ssh-mikrotik-340207dd` publicada sem migration, `Testar SSH` do `CCR 1036 - SERVIDOR` → `CONNECTED` com identidade, monitor de 60 min sem regressões ([`PUBLICACAO_SSH_MIKROTIK_20261221.md`](./PUBLICACAO_SSH_MIKROTIK_20261221.md)); rollback disponível em `/opt/netvision-auto-activate/rollback/ssh-mikrotik-340207dd/`.
2. **Parcialmente concluído:** ~~VNT~~ — correção instalada em 2026-12-21 15:07 UTC (release `vnt-ssh-mikrotik-c0b56a5f`; itens 1, 2, 5 e 6 do checklist verificados; **item 4 — Testar SSH ponta a ponta — não exercitado** porque os 4 hosts MikroTik da VNT estão com `sshEnabled=false` e sem credencial SSH cadastrada; habilitar exige autorização). **Pendente:** SPEEDYWAY e ITOP, uma por vez, com aprovação específica.
3. **Pendente:** investigar separadamente os demais hosts SSH `FAILED` da IMPLANTAR (`IIE-VSR-X15-OLT-01`, `VTA-MX204-BGP-01`, `RNS-UAY-6720-MPLS-01`), que não são MikroTik.
4. **Pendente (futuro, escopo próprio):** avaliar descoberta de interfaces RouterOS via canal `exec` (não usar a CLI VRP em MikroTik).
