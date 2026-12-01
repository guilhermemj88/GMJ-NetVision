# Seção DoS/DDoS — consulta somente leitura ao `ddos_liberar.py` (Juniper MX204)

Branch `feature/ddos-juniper-liberar-consulta`, base `2c4dd70` (API/Web em produção na IMPLANTAR em 24/11/2026).
Desenvolvimento **local**: sem SSH, sem deploy, sem restart.

## Veredito sobre o script (atualizado 24/11/2026)

**Revisado: a chamada sem argumentos é somente leitura** para a versão
`SHA256 (/var/db/scripts/op/ddos_liberar.py) = 84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b`.

Leitura autorizada pelo operador, feita só com `file checksum sha-256` e `file show` (conta `guilherme`,
`45.168.203.250:2222`, host key verificada). O script **não** foi executado. Cópia da evidência (fora do Git):
`C:\projetos\artifacts\ddos-juniper-liberar\`.

Ramo sem argumentos (`pedido` vazio): `Device()` local → `get_config` do banco **ephemeral** `ddos`
(policy `DDOS-GUARD`) → `get_config` de `interfaces` (macros `DDOS-GUARD`) → `mostrar()` (só `print`) → `return`.
Não lê stdin, não grava arquivo e não chama `Config`. `Config(...).load("delete ... term <cliente>")` +
`commit()` existem **apenas** no ramo com `cliente`, que a allowlist e as rotas recusam.

Formato real da saída: colunas de largura fixa (`{:<20} {:<12} {:<11} SITUACAO`). Valores possíveis:
SITUACAO `normal` ou `DESVIADO (mitigacao)`, MODO `observar`/`desviar`/`desativado`/`sem macro`. Sem clientes,
o script imprime `Nenhum cliente cadastrado.`. O rodapé `Para tirar da mitigacao: ...` fica só na evidência.
Fixtures e testes do parser foram atualizados para esse formato.

Observação: no inventário o MX204 está com porta **22**, que não responde a partir do IMPLANTAR. O SSH atende na
**2222** (por isso o estado `SSH transport failed`). A correção do cadastro é um passo à parte.

A execução continua **BLOQUEADA por padrão no código**.

### Autenticação por chave dedicada (sem cofre de senhas)

A consulta **não usa o inventário nem o cofre de credenciais** do NetVision (`getDecryptedSshCredentials`).
Ela autentica **somente por chave Ed25519 dedicada**, lida de um arquivo no servidor; o cliente ssh2 só oferece
`publickey` (sem senha, sem keyboard-interactive, sem agente), então **não há fallback para senha**. A host key é
obrigatória: só `ssh-ed25519` é negociado e a impressão digital precisa bater com a fixada. Com isso o item F-05
deixa de se aplicar (o consumidor foi retirado do teste de governança).

O SHA-256 revisado também está **fixado no código** (`REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256`); a variável de
ambiente precisa ser igual a ele. Uma nova versão do script exige nova revisão **e** nova release.

| Variável | Valor para o MX204 | Obrigatória |
|---|---|---|
| `DDOS_JUNIPER_LIBERAR_ENABLED` | `true` | sim |
| `DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256` | `84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b` | sim |
| `DDOS_JUNIPER_LIBERAR_SSH_HOST` | `45.168.203.250` | sim |
| `DDOS_JUNIPER_LIBERAR_SSH_PORT` | `2222` (padrão; não usa a porta 22 do inventário) | não |
| `DDOS_JUNIPER_LIBERAR_SSH_USERNAME` | `guilherme` (`root` é recusado) | sim |
| `DDOS_JUNIPER_LIBERAR_SSH_PRIVATE_KEY_PATH` | caminho **absoluto** da chave (só o caminho; conteúdo é recusado) | sim |
| `DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256` | `SHA256:j/Wt/UTm9xujIUPP//bPpRiB1FFrFp8J3aj56Rz7NZs` | sim |
| `DDOS_JUNIPER_LIBERAR_DEVICE_LABEL` | nome exibido (padrão `BHE-VTA-MX204-BGP-01`) | não |
| `DDOS_JUNIPER_LIBERAR_SCRIPT_PATH` | padrão `/var/db/scripts/op/ddos_liberar.py` | não |
| `DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS` | 10–3600, padrão 30 | não |

`DDOS_JUNIPER_LIBERAR_DEVICE_ID` (versão anterior) não existe mais e é ignorada.
Uma variável malformada não derruba a API: a consulta fica bloqueada com `CONFIG_INVALID`.

**Arquivo da chave** (conferido a cada coleta, antes de conectar): caminho absoluto, arquivo regular, **sem link
simbólico**, modo **0600 ou 0400** (nada para grupo/outros), dono = usuário do processo da API (ou root), até
16 KiB, Ed25519 **sem passphrase**. Diretório recomendado 0700. A chave fica em memória só durante a sessão
(o buffer é zerado ao final) e nunca aparece em log, erro ou evidência.

Antes de **cada** execução, a API roda `file checksum sha-256 <script>`. Se o hash for diferente do revisado,
o script **não é executado** (`SCRIPT_CHANGED`).

## O que foi implementado

**API** (`apps/api/src/infrastructure/ddos/`, `juniper-ddos-liberar-routes.ts`):

- allowlist com igualdade exata: só `op ddos_liberar.py` e `file checksum sha-256 <script>`.
  Variantes com `cliente`, pipe, `;`, quebra de linha ou espaço extra são recusadas antes de sair pelo canal;
- canal SSH **exec** (sem PTY e sem shell), com stdin fechado (EOF) logo ao abrir. Nada é digitado no
  equipamento: não há `quit`, `y` nem resposta a prompt, e sem PTY o Junos não pagina;
- `GET /api/bgp/mitigation/juniper-liberar`: devolve estado e último resultado, **nunca** abre SSH;
- `POST /api/bgp/mitigation/juniper-liberar/refresh`: atualização **manual** (ADMIN/OPERATOR).
  O corpo deve ser vazio ou `{}`; qualquer campo (`cliente`, `command` etc.) recebe 400.
  Responde 409 se a consulta estiver bloqueada e 429 durante o intervalo mínimo;
- uma coleta por vez (pedidos simultâneos compartilham a mesma), sem polling e sem execução na subida da API;
- resultado só em memória: sem migration e sem escrita em banco. A evidência fica
  limitada a 64 KiB;
- o parser lê as 4 colunas (tabela com `|`, com moldura ou alinhada por espaço; aceita SITUAÇÃO com acento)
  e preserva os valores. Sem o cabeçalho exato, nada é extraído (`OUTPUT_UNRECOGNIZED`). `error:` ou
  Traceback viram `COMMAND_ERROR`. Linhas fora do padrão continuam visíveis;
- o módulo não importa mitigação, AUTO, executor, MCP nem administração BGP (há teste para isso);
  não está no bundle do observador FAST nem no do worker.

**Web** (painel dentro de BGP → MITIGAÇÃO DDoS, abaixo dos cartões):

- tabela CLIENTE | INTERFACE | MODO | SITUAÇÃO com os valores literais, sem cor ou ícone por situação;
- aviso explícito: “normal” não é tratado como ausência de ataque;
- botão **Atualizar agora** (desabilitado se a consulta estiver bloqueada, para VIEWER, durante uma coleta
  ou no intervalo mínimo);
- mostra última coleta, última tentativa, solicitante, SHA-256 revisado e se a chave SSH está fixada;
- trata os estados bloqueada (com motivos), sem coleta, falha (código, horário e evidência, mantendo o último
  resultado bom) e API indisponível;
- saída original em “Saída original (evidência técnica)”.

## Testes

- API: 85 testes novos. Parser com a fixture do operador em 3 formatos; allowlist com 19 variantes recusadas;
  serviço (bloqueios, hash, falhas, single-flight, intervalo mínimo, redação); canal exec contra servidor SSH
  **loopback** (sem PTY/shell, stdin EOF, zero bytes digitados, pin de chave, timeout, limite); rotas
  (RBAC, 400 para parâmetros, 409, 429); isolamento do código.
  Suíte completa: 4505 ok, 0 falhas (depois do build local exigido pelo teste do observador).
- Web: 11 testes novos. Suíte completa: 1541 ok; 1 falha pré-existente (`snapshot-view.test.tsx`, fixtures
  fora da janela de data).
- Typecheck: Web limpo. API sem erros nos arquivos novos; os erros restantes são pré-existentes (2 testes R3.3)
  ou de ambiente.

## Pontos que exigem decisão

1. **Chave para o processo da API:** a identidade atual está em `/home/guilherme/.netvision-keys/mx204-ddos/`
   (dono `guilherme`). O processo `netvision-api` roda com outro usuário; é preciso instalar uma cópia com dono
   desse usuário (ex.: `/etc/netvision/keys/mx204-ddos/id_ed25519`, dir 0700, arquivo 0600) — ou gerar uma nova
   chave só para a API e autorizá-la no Junos. Essa cópia é uma mudança no servidor e precisa de autorização.
2. **ssh2 × MX204:** o acesso por chave foi comprovado com OpenSSH; a negociação da biblioteca ssh2 (KEX, cifra,
   assinatura Ed25519) ainda não foi testada no equipamento.
3. **Nome do comando:** o script se documenta como `op ddos_liberar`; a chamada permitida é `op ddos_liberar.py`.
   Confirmar na primeira coleta (se o Junos recusar, aparece `COMMAND_ERROR`, sem efeito colateral).
4. **Classe de login:** a conta precisa de permissão para `op` e `file checksum` (já tem `file show`/`file checksum`).
