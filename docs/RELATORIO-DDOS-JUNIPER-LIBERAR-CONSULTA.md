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

A execução continua **BLOQUEADA por padrão no código**. Ela só é liberada com as três condições abaixo juntas:

| Variável | Papel |
|---|---|
| `DDOS_JUNIPER_LIBERAR_ENABLED=true` | Liga a função. Qualquer outro valor desliga. |
| `DDOS_JUNIPER_LIBERAR_DEVICE_ID=<id do MX204 no inventário>` | Define o equipamento, que precisa ser Juniper e ter SSH e credencial. |
| `DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256=<64 hex>` | SHA-256 da versão **revisada** do script. |

Opcionais: `DDOS_JUNIPER_LIBERAR_HOST_KEY_SHA256` (pin da chave SSH, `SHA256:<base64>`),
`DDOS_JUNIPER_LIBERAR_SCRIPT_PATH` (só `/var/db|/var/run|/config` + `/scripts/op/ddos_liberar.py`) e
`DDOS_JUNIPER_LIBERAR_COOLDOWN_SECONDS` (10–3600; o padrão é 30).
Uma variável malformada não derruba a API: a consulta fica bloqueada com o motivo `CONFIG_INVALID`.

Antes de **cada** execução, a API roda `file checksum sha-256 <script>`. Se o hash for diferente do revisado,
o script **não é executado** (`SCRIPT_CHANGED`). Assim, a revisão humana vale para a versão exata que roda.

### Como liberar (etapa futura, cada passo com autorização própria)

1. Ler o script no MX204, em sessão manual e só com leitura:
   `file show /var/db/scripts/op/ddos_liberar.py` e `file checksum sha-256 /var/db/scripts/op/ddos_liberar.py`.
   Para conferir o caminho: `show configuration system scripts op`.
2. Revisar o ramo **sem argumentos** e confirmar que ele **não**:
   - usa `jnpr.junos.utils.config.Config`, `load`/`commit`/`rollback`, nem RPCs `load-configuration`,
     `commit-configuration`, `open-configuration` ou `lock-configuration`;
   - chama `request ...`, `clear ...`, `set ...` ou `cli("configure ...")`;
   - grava arquivo (`open(..., 'w'/'a')`, `file copy`/`delete`) nem executa `subprocess`/`os.system`;
   - lê `input()`/`jcs.get_input` (a chamada usa stdin fechado, mas isso precisa ser verificado);
   - escreve community BGP ou policy, nem dispara notificação externa.
3. Gravar o SHA-256 revisado em `DDOS_JUNIPER_LIBERAR_SCRIPT_SHA256` e preencher as demais variáveis num drop-in.
4. Fazer a primeira coleta real só com autorização e, depois dela, substituir a fixture pela saída real
   (o formato exato ainda não foi capturado).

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
- resultado só em memória: sem migration e sem escrita em banco. A senha é removida da evidência, que fica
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

1. **F-05 (governança do cofre de credenciais):** a consulta é um novo consumidor de
   `getDecryptedSshCredentials`. Ela foi registrada em `credential-governance.test.ts`, mas precisa de
   **aprovação consciente**, como nas inclusões anteriores.
2. **KEX/algoritmos do MX204:** não foi testado. O commit de KEX SHA-1 (27d131b) não foi portado; a primeira
   conexão real pode falhar na negociação, e nesse caso o erro aparece como `SSH_UNAVAILABLE`.
3. **Classe de login RADIUS:** precisa permitir `op` (e `file checksum`) ao usuário do NetVision.
4. **Pin da chave SSH:** é opcional. Sem ele vale o mesmo padrão do Juniper BGP atual (sem verificação de host).
5. **Formato real da saída:** a fixture foi reconstruída a partir do exemplo fornecido.
