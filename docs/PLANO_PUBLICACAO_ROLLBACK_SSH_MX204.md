# Plano de publicacao e rollback — SSH budget/concorrencia Juniper, `resolve_circuit` e integracao Opus (2026-12-22)

**Status:** **NADA PUBLICADO, NADA REINICIADO, NENHUMA MIGRATION, NENHUM EQUIPAMENTO TOCADO.** Todo o codigo desta rodada esta apenas no repositorio local (`prep/integracao-main-20261217`).

## 1. Conteudo do lote (codigo local)

| Item | Arquivos | Efeito em producao | Ordem |
| --- | --- | --- | --- |
| Concorrencia por host e orcamento SSH | `apps/api/src/infrastructure/ssh/ssh-host-gate.ts` (novo), `ssh-client-impl.ts`, `ssh-readonly-service.ts`, `juniper-junos-bgp-ssh.ts`, `ssh-interface-service.ts`, `routes.ts` | Juniper = 1 sessao SSH/host (compartilhada); orcamento total 85 s; `destroy()` em abort | API |
| Protecao de rota e `master` | `ssh-readonly-policy.ts` | `show route summary` (partial) sem prefixo; `routingInstance: master` omitido; plataforma `JUNIPER_MX_JUNOS` | API |
| Classificacao de secao | `ssh-readonly-service.ts` | `status: COMPLETE/PARTIAL/TRUNCATED/ERROR` no JSON | API + MCP (campo adicional, retrocompativel) |
| `resolve_circuit` | `packages/shared/src/circuit-resolver.ts`, `apps/api/src/application/circuit-resolver-service.ts`, `circuit-resolver-routes.ts`, `routes.ts`, `tools/mcp-netvision/src/server.ts`, `scripts/patch-resolve-circuit.cjs` | Nova rota `POST /api/circuits/resolve` e nova tool MCP (65 -> 66); sem SSH; sem banco | API + MCP |
| Integracao Opus | **nao integrada** — ver `PLANO_INTEGRACAO_OPUS_20261222.md` | — | futura |

Nao ha migration, schema, flag de ambiente, mudanca de configuracao de gateway, de conta de servico, de equipamento ou de backend.

## 2. Pre-condicoes para publicar (Gate)

1. Aprovacao explicita do operador para publicar (API e/ou MCP) na IMPLANTAR (e depois VNT/ITOP).
2. Os testes desta rodada verdes no commit a publicar: `infrastructure/ssh` (**450**), `juniper-junos-bgp-ssh` (10), `ssh-readonly-routes` (21), `circuit-resolver-service` (12), `circuit-resolver-routes` (7), `host-routes` (13), MCP `server` (17) + `ssh-readonly-strict` (5), `tsc` API e MCP.
3. Hash dos artefatos calculado no build (`dist/server.cjs` da API; `dist/server.js` do MCP).
4. A integracao com o Opus **nao** e pre-condicao para este lote, mas o PATCH de porta SSH precisaria ser repassado sobre a versao do Opus se ela for publicada antes (ver plano de integracao).
5. Nenhuma das 22 migrations pendentes da VNT e aplicada por este lote.

## 3. Publicacao da API (IMPLANTAR — quando autorizado)

1. Preflight: release ativa, espaco livre, RAM, `node --check` do bundle, backup verificavel da release atual (sem dump pesado).
2. Build oficial da branch (`npm run build -w @gmj/api`) em diretorio novo (release datada), nunca sobrescrevendo a release ativa.
3. Validacoes offline do candidato: rota `/api/circuits/resolve` presente (+1 rota); rota `/api/hosts/:hostId/ssh/read` inalterada no contrato (schema aceita `source`/`routingInstance` e continua `.strict()`); `routes` count conferido.
4. Troca atomica do symlink/release com servico `netvision-api` (sem migrations).
5. Verificacao pos-publicacao:
   - `GET /health` 200; `routes` count;
   - `POST /api/hosts/<MX204>/ssh/read {operation:'VERSION'}` 200 em < 60 s (usa o novo `readyTimeout` 60 s e o orcamento 85 s);
   - `POST /api/hosts/<MX204>/ssh/read {operation:'ROUTING_TABLE'}` sem prefixo -> 200 com `sections[0] = {name:'routing_table', partial:true, status:'PARTIAL'}` (nao mais timeout);
   - `POST /api/circuits/resolve {query:'circuito da ITOP'}` -> `status:'FOUND'`, `routingInstance.name:'master'`, `interface.name:'ae0.3045'`; sem SSH usado;
   - Uma **segunda** chamada concorrente ao MX204 (`ssh_read_host` + `ssh_read_host` simultaneos) -> a segunda recebe 429 `SSH_READ_BUSY` (portao por host), e os coletores BGP Junos nao disparam rajada;
   - `host-routes` PATCH sem `ssh.port` continua preservando 2222.
6. Monitorar 60 min: RSS/CPU/RAM/swap, conexoes PG, tempo de ciclo SNMP, mapas, erros 502/429, `DeviceSourceHealth` SSH.

## 4. Publicacao do MCP (quando autorizado)

1. Backup do bundle ativo (`dist/server.js`) com hash.
2. Aplicar **somente** `node tools/mcp-netvision/scripts/patch-resolve-circuit.cjs <release>/dist/server.js` (idempotente; nao toca nas 65 tools existentes; **nao** usa SSH).
   - Alternativa: publicar o build oficial da branch (`66` tools) — so se a base de producao coincidir com o consolidado do repositorio (verificar `tools/list` diff).
3. `node --check`; reiniciar apenas o servico do MCP; `tools/list` = **66** (65 + `resolve_circuit`); nomes das 65 anteriores identicos.
4. Gateway: **nenhuma** mudanca obrigatoria. `resolve_circuit` **nao** entra automaticamente no perfil `ssh_readonly`; para o Hermes usar, adicionar a um perfil de leitura aprovado (ex.: `diagnostico` ou perfil novo) e reiniciar `netvision-mcp-readonly` com backup do `gateway.json`.
5. Testes reais pelo protocolo MCP: `resolve_circuit {query:'circuito da ITOP'}` -> FOUND; campo extra -> erro de validacao sem HTTP; `ssh_read_host` inalterado; `command` extra continua rejeitado.

## 5. Rollback

| Componente | Procedimento | Verificacao |
| --- | --- | --- |
| API | Repontar o release ativo para a release anterior (backup) e reiniciar `netvision-api` | `/health` 200, `ssh_read_host VERSION` 200, `resolve_circuit` ausente (404) |
| MCP | Restaurar `dist/server.js` do backup e reiniciar o MCP | `tools/list` volta a 65; `ssh_read_host` ok |
| Gateway | Restaurar `gateway.json` do backup e reiniciar `netvision-mcp-readonly` | `tools/list` do Hermes volta ao perfil anterior |
| Banco | Nada a reverter (nenhuma migration/write) | — |
| Equipamentos | Nada a reverter (somente leitura) | — |

Gatilhos de rollback imediato: API com 5xx persistente, CPU/RSS acima do baseline por > 10 min sem explicacao, coletores SNMP/BGP/PPPoE parados, `429 SSH_READ_BUSY` em massa nos coletores, mapas lentos de novo, qualquer escrita de equipamento (nao ha codigo de escrita neste lote).

## 6. Limites e pendencias que NAO esteem cobertos

- **Integracao Opus** (admin-only, reentrada de credencial, alinhamento `SshCredential.port` 22 -> 2222): plano proprio, sem codigo nesta rodada.
- **`ssh_read_host` no MX204 com 14 falhas seguidas** (13:42:40–13:45:23) era o codigo antigo com `readyTimeout` 8 s; apos publicar, validar que uma rajada deixa de ocorrer (portao por host + budget).
- **EX/QFX** continuam sem homologacao; `MAC_TABLE`/`VLAN` no template comum.
- **`prefixLength/mask` do circuito** continuam `null` (sem fonte SNMP homologada).
- **Gateway nao serializa `ssh_read_host` por host**: a serializacao agora e na API (portao em processo). Se houver mais de uma instancia da API no futuro, o portao precisa virar lease no banco (padrao `MplsSshGovernor`) — registrado como pendencia.
