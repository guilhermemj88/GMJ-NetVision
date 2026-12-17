# Diagnóstico VSI por MCP — cobertura por inventário (proposta + implementação local)

Estado: **implementação local, sem deploy**. Nada aqui altera perfis produtivos, abre SSH ou modifica equipamentos.

## 1. Problema

O piloto autoriza **um** equipamento por um arquivo de perfis (`VSI_MCP_ACCESS_FILE`) que repete endpoint, porta, usuário e contexto do
inventário e ainda fixa fingerprint, prompts, família, validade e operações. Ampliar "host a host" nesse formato cria um **cadastro
paralelo** que diverge do inventário. Três camadas decidem hoje o escopo: Web (perfil), MCP dedicado (`MCP_VSI_ALLOWED_HOST_IDS`, estática)
e API (`VSI_MCP_DENIED_HOST_IDS` + perfil + guarda da conta de serviço).

## 2. Credenciais: nenhuma alteração arquitetural necessária

O `SshCredentialBroker` **já** é o único caminho até a senha e **já** reutiliza o cofre do inventário
(`HostRepository.getDecryptedSshCredentials`, AES-256-GCM sobre `SshCredential`). Ele abre o cofre só depois de: finalidade, identidade
resolvida contra inventário + perfil, plano dentro do teto da aprovação, grant de aprovação ADMIN de uso único e sequência estrita.
Esta proposta **não toca** nesse caminho: não cria usuário SSH, não copia senha, não expõe segredo à Web nem ao MCP, e a conta
`svc-mcp-vsi` continua restrita às ferramentas VSI (guard R3.3). A única novidade é **de onde vem o perfil** (seção 3).

## 3. Modelo: perfil DERIVADO do inventário + política de cobertura

`VsiMcpAccessProfile` continua sendo o contrato único consumido pelo broker, pelo coletor e pela Web. Passa a haver duas fontes:

1. **Perfil explícito** (arquivo atual) — continua valendo e **vence** (é assim que o piloto fica exatamente como está).
2. **Perfil derivado** — montado em memória, a cada decisão, por `deriveCoverage()` quando `VSI_MCP_COVERAGE_FILE` existe.

O perfil derivado só nasce se **todas** as portas abaixo passarem (qualquer falha vira um motivo explícito e *nenhum* perfil é criado;
existir credencial SSH **não** autoriza nada):

| # | Porta | Fonte | Falha → status / motivo |
|---|-------|-------|-------------------------|
| 1 | Não está em `VSI_MCP_DENIED_HOST_IDS` | env (soberano) | BLOCKED / HOST_DENIED |
| 2 | **Criticidade** (ver abaixo): AUTO CONTÍNUO ou `criticality.critical` → bloqueado; BGP monitorado só libera se `criticality.standard`; sem classificação ou AUTO desconhecido → fail-closed | motor de mitigação (somente leitura) + política | BLOCKED / CRITICAL_HOST; NEEDS_VALIDATION / CRITICALITY_UNCLASSIFIED |
| 3 | SSH habilitado, credencial configurada, endpoint IPv4 | inventário | NOT_CONFIGURED / SSH_* |
| 4 | Fabricante Huawei e tipo de equipamento compatível | inventário + `sysDescr` SNMP | NOT_SUPPORTED / VENDOR_*, DEVICE_TYPE_* |
| 5 | Família identificada (`classifyHuaweiVersion` sobre o `sysDescr`) e suportada | inventário (SNMP) | NOT_SUPPORTED / FAMILY_* ; NEEDS_VALIDATION / FAMILY_UNIDENTIFIED |
| 6 | Oferece VSI (estado MPLS do host) | `MplsDeviceState` | NOT_APPLICABLE / NO_VSI_SERVICE |
| 7 | Release com captura real validada para a família | política (`allowedReleases`) | NEEDS_VALIDATION / RELEASE_NOT_VALIDATED |
| 8 | Sem contexto/virtual-system não derivável; prompt derivável | inventário (`sysName`/nome) | NEEDS_VALIDATION / CONTEXT_*, PROMPT_* |
| 9 | Política de cobertura presente, vigente e com a família habilitada | `VSI_MCP_COVERAGE_FILE` | NOT_ENROLLED / COVERAGE_* , FAMILY_NOT_ENABLED |
| 10 | Host na allowlist (modo padrão `ALLOWLIST`) | política | NOT_ENROLLED / NOT_IN_ALLOWLIST |
| 11 | **Fingerprint da chave do host fixada** | política (`hostKeyPins`) | NOT_ENROLLED / HOST_KEY_NOT_PINNED |

Operações do perfil derivado = (operações da política para a família) ∩ **HOMOLOGATED** na matriz de capacidades da família.
`CANDIDATE` nunca entra por política: só o modo de homologação (ADMIN + aprovação) as exercita, como hoje.

O que **não muda**: aprovação ADMIN de uso único por operação (consumida só pela API), comandos só `display` por allowlist, `correlationId`
e identidade humana na auditoria, concorrência 1 por equipamento + cancelHold no dedicado, timeout/cancelamento, ausência de fallback,
bloqueio de comandos livres/configuração, fingerprint verificada a cada sessão, família reconfirmada por `display version`.

### Disponibilidade REAL das ferramentas (correção de honestidade da Web)

`hostCapability` considerava "ao vivo disponível" qualquer ferramenta cujas operações constassem **no perfil**, mesmo `CANDIDATE`
(que o motor recusa). Agora a disponibilidade ao vivo = operações no perfil **e** `HOMOLOGATED` para a família; a Web mostra o motivo
(`OPERATION_NOT_HOMOLOGATED`).

### Criticidade (decisão de 23/11)

BGP monitorado **não** bloqueia sozinho. Críticos = (a) lista de exclusão `VSI_MCP_DENIED_HOST_IDS` (F1A; soberana, vence tudo, inclusive perfil explícito), (b) host com mitigação em modo **AUTO** (consultado no motor de mitigação a cada avaliação; falha da consulta = desconhecido), (c) `criticality.critical` da política. Roteador com BGP monitorado só é liberado se um humano o listar em `criticality.standard`; sem classificação confiável → `CRITICALITY_UNCLASSIFIED` (fail-closed, decisão humana). AUTO verdadeiro nunca é liberado por `standard`.
Perfil **explícito** (o piloto) é a única fonte do host que consta no arquivo: válido vence a derivação; expirado continua expirado (`EXPLICIT_PROFILE_EXPIRED`), nunca é substituído por derivado.

## 4. Pins de fingerprint (único dado novo e irredutível)

A chave do host **não existe** no inventário. Fonte única proposta: `hostKeyPins` em `VSI_MCP_COVERAGE_FILE` (somente
`hostId → SHA256:…`). Sem pin, o host fica `NOT_ENROLLED / HOST_KEY_NOT_PINNED` — **nunca** TOFU automático. Os 4 hosts que já têm pin no
perfil do diagnóstico legado podem ter o pin **copiado offline** (script de apoio, sem SSH). Os demais exigem uma captura *handshake-only*
autorizada à parte (não executada nesta rodada).

## 5. MCP dedicado (3ª camada)

`MCP_VSI_ALLOWED_HOST_IDS` continua como camada independente, mas deixa de ser digitada à mão: o script
`vsi-mcp-coverage-report` renderiza a linha a partir da **mesma** avaliação (hosts `ELIGIBLE`), e a ativação compara o valor renderizado
com o do drop-in (divergência = NO-GO). F1A segue sempre negada no dedicado.

## 6. F1A e roteadores críticos (somente proposta)

O bloqueio da F1A **não é removido**. Proposta para análise separada: perfil de *diagnóstico passivo* para hosts com AUTO, com (a) operações
somente `VERSION`/`VSI_LIST` após homologação, (b) janela de manutenção ou horário de baixa carga, (c) teto de 1 sessão/hora e orçamento
compartilhado com o AUTO (`acquireSshLease`), (d) aprovação ADMIN com dupla confirmação, (e) conta de execução distinta sem papel algum
sobre BGP/mitigação, (f) alerta no AUTO enquanto houver sessão. Nada disso é implementado.

## 7. Rollout

Local → lab (inclui capture-replay) → janela com `VSI_MCP_COVERAGE_FILE` **vazio** (comportamento idêntico ao atual) → allowlist de 1 host
adicional + pin → expansão por família após captura validada por release. Rollback = remover o arquivo de cobertura (volta ao piloto).
