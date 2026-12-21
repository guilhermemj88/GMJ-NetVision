# mcp-gateway — gateway de autorizacao do MCP do NetVision

Codigo-fonte oficial do gateway somente leitura que fica entre os clientes (Hermes/AION, tuneis) e o MCP principal do NetVision. O arquivo [`mcp_gateway.py`](./mcp_gateway.py) e o artefato **byte a byte** publicado na IMPLANTAR em 2026-12-21 (SHA-256 `74bda933e8b1fe0e44b892056170e52589e831071f5f8bb3e4d0b60f75970c6f`, 35.374 B, `VERSION = "4"`). O docstring ainda diz "versao 3 do filtro somente-leitura" por heranca textual; a constante `VERSION` e o `/healthz` reportam `4`.

## Arquitetura

- Fica entre os clientes e o MCP existente (que nao muda). Nao conhece credencial de equipamento nem do NetVision; stdlib apenas.
- Escutas: `127.0.0.1:3344` (clientes autenticados por token; na IMPLANTAR e a escuta interna/tunel) e `127.0.0.1:3345` (publicada ao Hermes pelo proxy do tunel).
- Configuracao por instalacao em `/etc/netvision/mcp-gateway/gateway.json` (root:netvision-mcp-gw `0640`; nao versionada — contem hashes de tokens e clientes de cada operadora). Recarregada por `mtime`, sem reiniciar para mudancas de clientes; reiniciar apenas ao trocar o codigo.
- Uma linha JSON de auditoria por requisicao (cliente, metodo, ferramenta, ids, decisao, duracao); **nunca** o token.

## Controles de seguranca (v4)

- Mensagem JSON-RPC validada e **reescrita** antes de seguir ao MCP: um objeto por requisicao, UTF-8 estrito, sem BOM, sem chave duplicada, sem NaN, sem lote, sem `Content-Encoding`/corpo em partes.
- Token proprio por cliente; apenas SHA-256 gravado no `gateway.json`; revogar = desabilitar ou remover o cliente (vale na proxima requisicao).
- Perfis de ferramentas por cliente: `profile` (unico) ou `profiles` (lista; uniao). `tools/list` devolve apenas o que o cliente pode chamar; `tools/call` fora do perfil e recusado antes de chegar ao MCP.
- `BLOCKED` — ferramentas administrativas/de desenvolvimento/execucao nunca entram em nenhum perfil (a configuracao e recusada se tentar): `repo_status`, `repo_diff`, `repo_read_file`, `repo_write_file`, `repo_search`, `run_lint`, `run_typecheck`, `run_tests`, `run_build`, `env_status`, `prisma_migrate_status`, `prisma_migrate_deploy`, `service_logs`, `test_host_snmp`, `discover_interfaces`, `poll_host`, `discover_lldp_topology`, `preview_lldp_topology`, `apply_lldp_topology`, `discover_bgp`, `set_bgp_monitoring`, `get_interface_brief_ssh`, `list_vsi`, `get_vsi_details`, `get_vsi_ac_bindings`, `get_vsi_pseudowires`, `get_vsi_mac_table`, `get_vsi_vlan_encapsulation`, `diagnose_vsi`, `compare_vsi_endpoints`.
- Limites gerais por cliente (`rate_per_minute`, `max_concurrent`) e limite global de concorrencia (fila/`429`).
- **Limites SSH (v4)** — somente para `ssh_read_host`, configurados em `ssh_limits`:

| Chave | Default | Significado |
| --- | --- | --- |
| `per_user_per_host_per_minute` | 6 | chamadas SSH do cliente para o mesmo host por minuto |
| `per_user_per_host_burst` | 2 | rajada: maximo de chamadas ao mesmo host em janela curta (10 s) |
| `per_user_per_minute` | 20 | total SSH do cliente por minuto |
| `per_user_per_hour` | 40 | total SSH do cliente por hora |
| `max_concurrent` | 2 | SSH simultaneo do cliente (igual ao limite da API) |
| `per_host_max_concurrent` | 2 | SSH simultaneo por host |
| `ping_traceroute_per_host_per_minute` | 1 | `PING`/`TRACEROUTE` por host (operacoes mais agressivas) |

  Recusas retornam erro JSON-RPC `SSH_RATE_LIMITED_BURST`, `SSH_RATE_LIMITED_PING_TRACEROUTE`, `SSH_BUSY` etc., sem tocar na API/SSH.

## Configuracao (`gateway.json`) — estrutura

```json
{
  "profiles": {
    "leitura": ["..."],
    "diagnostico": ["..."],
    "ssh_readonly": ["ssh_read_host", "list_hosts", "get_host"]
  },
  "clients": [
    {
      "id": "cliente-operadora",
      "token_sha256": "<sha256 do token; gerado pelo CLI>",
      "profiles": ["diagnostico", "ssh_readonly"],
      "enabled": true,
      "rate_per_minute": 120,
      "max_concurrent": 4
    }
  ],
  "ssh_limits": {
    "per_user_per_host_per_minute": 6,
    "per_user_per_host_burst": 2,
    "per_user_per_minute": 20,
    "per_user_per_hour": 40,
    "max_concurrent": 2,
    "per_host_max_concurrent": 2,
    "ping_traceroute_per_host_per_minute": 1
  }
}
```

- Um cliente pode usar `profile` **ou** `profiles` (nunca os dois).
- `ssh_readonly` nunca deve conter ferramenta de escrita; `ssh_limits` e validado (valores > 0 e `max_concurrent` <= limite da API).
- Nao incluir tokens em texto puro aqui: o CLI grava apenas o hash e emite o token uma unica vez.

## Operacao (root)

```bash
# caminho da config: $MCP_GATEWAY_CONFIG ou /etc/netvision/mcp-gateway/gateway.json (padrao)

# listar clientes e perfis (imprime na saida padrao; nunca imprime token)
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes listar

# criar cliente com multiplos perfis (ex.: diagnostico + ssh_readonly)
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes criar cliente-x --perfis diagnostico,ssh_readonly --saida /tmp/cliente-x.json

# revogar / reativar / remover
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes revogar cliente-x
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes reativar cliente-x

# trocar token (o anterior deixa de valer)
python3 /opt/netvision-mcp-readonly/mcp_gateway.py clientes trocar-token cliente-x --saida /tmp/cliente-x-novo.json
```

`--saida` grava o token em arquivo novo com permissao `0600` (nunca sobrescreve) — entregar ao destinatario e apagar depois. `clientes listar` imprime `cliente perfil=... ATIVO/REVOGADO validade token=sim/anonimo`.

## Instalacao

- IMPLANTAR: servico `netvision-mcp-readonly` (usuario `netvision-mcp-gw`), codigo em `/opt/netvision-mcp-readonly/mcp_gateway.py`, config em `/etc/netvision/mcp-gateway/gateway.json`, upstream `http://127.0.0.1:3335/mcp`, timeouts 120 s.
- Backup do v3 (IMPLANTAR, 2026-12-21) e rollback em `/opt/netvision-auto-activate/rollback/mcp-gateway-ssh-readonly-20261221/`; evidencias em `/var/backups/netvision/20261221-mcp-consolidado-aeb6dd9f/gateway/`.
- ITOP (previsto, nao publicado): gateway v3 ativo; plano em `docs/PLANO_PUBLICACAO_ITOP.md`.

## Testes

[`test_gateway.py`](./test_gateway.py) exercita validacao de configuracao (perfil unico, multi-perfil, bloqueios, limites invalidos), limites SSH com relogio falso (burst, isolamento por host, PING, concorrencia 2, usuario 20/min e 40/h) e nao depende de rede. Uso:

```bash
python3 tools/mcp-gateway/test_gateway.py tools/mcp-gateway/mcp_gateway.py /caminho/para/gateway.json
```

(necessario um `gateway.json` de referencia da instalacao; o teste nao imprime tokens).

## Historico

- v3 (2026-12-11): perfil unico por cliente (`profile`), `BLOCKED` original, limites gerais.
- v4 (2026-12-21, IMPLANTAR): `profiles` (uniao), perfil `ssh_readonly`, `ssh_limits`, `BLOCKED` ampliado (`preview_lldp_topology`, tools VSI), CLI `--perfis`; validado em producao (ver `docs/PUBLICACAO_MCP_CONSOLIDADO_20261221.md`).
