# Publicação — correção do ciclo de vida dos alarmes (IMPLANTAR)

**Data/hora:** 2026-12-09 · ativação em **18:44:08 UTC**
**Release anterior:** `alarm-mcp-53a7e646bfb9` (bundle `53a7e646bfb911d4daee58a2499604c2afa744a08338d7c05a7a92e2a9f108b0`)
**Release publicado:** `alarm-lifecycle-d4cacfff67dc` (bundle `d4cacfff67dcd31af8f9cf4e2e206cf005d0ec49ec91dab2b374b768323a4d94`, 3.018.735 bytes)
**Tarball:** `netvision-single-pilot-api-alarm-lifecycle-d4cacfff67dc.tar.gz`
**SHA-256 do tarball:** `d44f5ca2dc4fae4c4799dd7355ba507cfd16d649c37076b40f35debc9977af9f`
**Bundle anterior preservado no backup:** `/root/alarm-mcp-20261209T184108Z` (3.832 arquivos, 30 MB)

---

## Incidente durante a publicação (registrado)

A primeira tentativa de `activate` selecionou a release errada (`e0f19d19`) porque o
script escolhia "a release mais nova por mtime" e o `tar` preserva o mtime do
diretório de origem — a release nova ficou com data de 02/12.

- **18:42:47** ativação errada; **18:43:10 → 18:43:25** rollback (remoção do drop-in).
- **Exposição: ~38 segundos** em `e0f19d19`. Nenhuma migration, nenhuma escrita,
  nenhum dado alterado — a release antiga apenas não expõe as rotas de alarme novas.
- Correção do procedimento: `activate` passou a **exigir `--release <sha>`**, a
  conferir o **sha256 do bundle** antes e o **ExecStart efetivo** depois.
- Segunda tentativa: **18:43:56 → 18:44:08** (12 s), com as duas validações PASS.

## Estados antes/depois

| Momento | Ativos | `OPTICAL_RX_DEGRADATION` | `INTERFACE_DOWN` | `INTERFACE_DISCARDS` |
|---|---|---|---|---|
| **Antes** (18:42:41) | 28 | 24 | 3 | 1 |
| **Depois** (19:15:33, fim do monitor) | 17 | 14 | 3 | 0 |

Histórico antes: 233 alarmes · 205 resolvidos · 2 resolvidos nas 24 h anteriores.

### 11 alarmes resolvidos por recuperação comprovada

| Equipamento | Interface | Chave | Tipo | Resolvido |
|---|---|---|---|---|
| BHE-MQT-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_0 | OPTICAL_RX_DEGRADATION | 18:45:10 |
| BHE-MQT-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_1 | OPTICAL_RX_DEGRADATION | 18:45:17 |
| BHE-MQT-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_2 | OPTICAL_RX_DEGRADATION | 18:45:21 |
| BHE-MQT-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_3 | OPTICAL_RX_DEGRADATION | 18:45:25 |
| BHE-VTA-S6750-MPLS-01 | 100GE1/0/2 | TX | INTERFACE_DISCARDS | 18:47:23 |
| CEM-CEASA-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_1 | OPTICAL_RX_DEGRADATION | 18:47:59 |
| CEM-CEASA-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_3 | OPTICAL_RX_DEGRADATION | 18:48:03 |
| RNS-FLOR-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_0 | OPTICAL_RX_DEGRADATION | 18:49:49 |
| RNS-FLOR-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_1 | OPTICAL_RX_DEGRADATION | 18:49:53 |
| RNS-FLOR-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_2 | OPTICAL_RX_DEGRADATION | 18:49:57 |
| RNS-FLOR-6730-MPLS-01 | 100GE0/0/2 | RX_LANE_3 | OPTICAL_RX_DEGRADATION | 18:50:00 |

Todos com **`resolutionReason` ausente** (a Central classifica como `RESOLVED`, não
`SUPPRESSED`), `acknowledgedAt` e `ruleId` preservados. Alarmes abertos desde
08/10/2026 — 62 dias órfãos.

### 14 ópticos mantidos (condição real, não falso positivo)

BHE-LIKEE (4, dentro do mapa), CEM-CEASA lanes 0 e 2, CEM-CEN (4), SBA-GEN (4) —
proximidade entre 89% e 106% na janela de recuperação (limite 85%).

**A simulação havia previsto exatamente 11 resolvidos e 14 mantidos, nos mesmos
equipamentos e lanes.**

## Gate funcional (90-verify.sh + gates adicionais)

| Verificação | Resultado |
|---|---|
| `/health` | PASS 200 |
| `GET /api/alarms` | PASS — 28 ativos no momento do gate |
| filtro `deviceId` / `severity` / `type` aplicado de fato | PASS |
| `GET /api/alarms/:id` com alarme **real** | PASS — metadata óptico (`rxPowerDbm`, `lane`) |
| id inexistente | PASS — 404 `ALARM_NOT_FOUND` |
| `/api/alarms/occurrences` não capturada pela rota `:id` | PASS |
| Central F9.3 (items/total/hasMore/summary/state) | PASS |
| 33 ferramentas no gateway, 0 administrativas | PASS |
| 23 ferramentas no módulo MCP | PASS |
| DDoS: `/mitigation/health`, `/auto/shadow`, `/simulations`, `/events`, `/profiles` | PASS 200 |
| `JUNIPER_DDOS_MITIGATION` no enum `AlarmType` | PRESERVADO |
| Migrations | 51 arquivos, **idênticos** — nenhuma migration aplicada |
| `sourcemap` / `dist` | apenas `server.cjs` e `.map` diferem |

## Monitoramento — 30 minutos (16 amostras, 18:45:26 → 19:15:33)

```
18:45:26 | ativos=24 opt=20 down=3 disc=1 | resolvidos=4  | health=200 | restarts=0 | erros=0
18:47:26 | ativos=23 opt=20 down=3 disc=0 | resolvidos=4  | health=200 | restarts=0 | erros=0
18:49:27 | ativos=21 opt=18 down=3 disc=0 | resolvidos=6  | health=200 | restarts=0 | erros=0
18:51:27 | ativos=17 opt=14 down=3 disc=0 | resolvidos=10 | health=200 | restarts=0 | erros=0
... estável, mesma PID, até 19:15:33
```

PID constante (`3536831`), **nenhum restart**, **nenhum erro nível 50/60**.

## Rollback

```bash
sudo rm -f /etc/systemd/system/netvision-api.service.d/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-alarm-lifecycle.conf
sudo systemctl daemon-reload && sudo systemctl restart netvision-api
```

Volta para `alarm-mcp-53a7e646bfb9`. Nenhum dado precisa ser desfeito — os 11
alarmes resolvidos permanecem resolvidos (rollback do código não reabre alarme).

## Fora de escopo, confirmado intocado

- `gateway.json`: md5 `d9b7447bee0de03da770856dbfeb406d`, mtime 16:56 (antes da sessão)
- `engineering-tools.js`: `d35044c00611f4d262c9c80987f8ceda` (inalterado)
- `netvision-mcp`: active, restarts 0
- Banco: nenhuma migration, nenhum alarme alterado manualmente
- Equipamentos, HERMES, SPEEDYWAY e VNT: não acessados
