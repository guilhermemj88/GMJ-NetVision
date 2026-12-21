# VNT — backport cirúrgico da exclusão PPPoE dinâmica (PREPARADO, NÃO PUBLICADO)

**Status:** artefato preparado e validado apenas offline. **Nada foi publicado, reiniciado, migrado ou alterado na VNT.** A publicação depende de autorização específica.

## 1. Objetivo

Aplicar na API atualmente publicada na VNT (`vnt-ssh-mikrotik-c0b56a5f`, linhagem reconstruída do sourcemap + backport SSH MikroTik) a mesma correção aprovada em `2d5e6d70`:

- excluir interfaces dinâmicas de sessão PPPoE RouterOS `<pppoe-login>` (e unidades Junos `pp0.<unit>`) de descoberta, persistência, leitura, status, tráfego, erros/descartes, alarmes, gráficos/busca e histórico;
- não apagar linhas legadas nem histórico existente;
- proteger reuso de `ifIndex` (linha antiga vai para `ifIndex` sintético negativo, preservando id e amostras);
- corrigir capability PPP: somente NE40/NE8000 declaram a OID Huawei; MikroTik não declara OID como PPPoE (o escalar RouterOS é total PPP ativo e não há evidência suficiente de PPPoE-only), ficando não suportado para total PPPoE;
- tratar `NoSuchObject`/`NoSuchInstance` como limitação (não como zero) e manter timeout preservando o último valor válido;
- reduzir churn de descoberta causado por novas sessões (sonda leve por GET de `ifName`/`ifDescr`, cache de dinâmicos).

**Não há migration nem alteração de schema.** A VNT está em 35 migrations aplicadas (o consolidado tem 57); este backport não depende das 22 migrations pendentes.

## 2. Conteúdo

| Arquivo | Função |
| --- | --- |
| `vnt-pppoe-exclusao-backport.patch` | Patch unificado contra `vnt-backport-src.tar.gz` (fonte da release ativa) — 12 arquivos |
| `validate-candidate.sh` | Validação offline: aplica o patch em cópia descartável, compila bundle com esbuild e executa `node --check`/contagem de rotas; **não toca produção** |
| `rollback-vnt-pppoe.sh` | Rollback da publicação (executar somente se autorizado e após publicar; restaura o drop-in anterior) |

Arquivos alterados pelo patch:

- `packages/shared/src/pppoe-interface.ts` (novo classificador) + `packages/shared/src/index.ts`;
- `src/infrastructure/snmp/snmpv2c-discovery-adapter.ts`;
- `src/infrastructure/snmp/snmp-service.ts`;
- `src/infrastructure/persistence/prisma-host-repository.ts`;
- `src/infrastructure/ppp/ppp-polling-service.ts`;
- `src/infrastructure/snmp/profiles/mikrotik.ts`;
- `src/infrastructure/snmp/profiles/huawei/{generic,ne40,s5732,s6730,s6750}.ts`.

## 3. Validação offline já executada

- Patch aplica sem conflito em `vnt-backport-src.tar.gz` (`git apply --check` OK).
- Bundle candidato compilado com esbuild 0.28.2 (`--bundle --platform=node --format=cjs --packages=external --alias:@gmj/shared=...`) e `node --check` OK (1.752.470 bytes; baseline reconstruído 1.745.122 bytes; release ativa 1.745.009 bytes).
- **124 rotas `/api/...` idênticas** ao baseline reconstruído (0 adicionadas/removidas).
- Marcadores do backport SSH MikroTik preservados (`executeExec`, `system identity print`).
- Smoke test offline do `PppPollingService` da linhagem VNT: `NoSuchObject` → `markUnsupported`; `0` → `saveReading`; timeout → `saveFailure` (preserva último valor); MikroTik → `markUnsupported` sem GET (total PPP não é apresentado como PPPoE).
- Limitação: o tar reconstruído não contém arquivos somente-tipo (ex.: `snmp/profiles/types.ts`) nem suíte de testes da linhagem VNT; a validação de runtime na VNT só pode ocorrer na janela autorizada.

## 4. Procedimento proposto (NÃO EXECUTADO)

Pré-requisitos: aprovação explícita; janela; backup independente; confirmar release ativa e hash.

1. **Backup verificável** (exemplo):
   ```bash
   TS=$(date -u +%Y%m%dT%H%M%SZ)
   BK=/opt/GMJ-NetVision-backups/vnt-pppoe-$TS
   install -d -m 0750 "$BK"
   cp -a /opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f "$BK/release-anterior"
   cp -a /etc/systemd/system/netvision-api.service.d "$BK/dropins-pre"
   sha256sum /opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f/dist/server.cjs | tee "$BK/pre-hash.txt"
   ```
2. **Fonte e build** (em diretório temporário, nunca editar a release ativa):
   - extrair `vnt-backport-src.tar.gz` do backup `vnt-ssh-mikrotik-20261221T150659Z`;
   - aplicar `vnt-pppoe-exclusao-backport.patch` com `git apply`;
   - compilar com esbuild (mesmo comando do `validate-candidate.sh`), gerar `dist/server.cjs` e `dist/server.cjs.map`;
   - validar `node --check`, hash, rotas e presença dos marcadores SSH MikroTik.
3. **Publicação controlada (somente após autorização):**
   - criar diretório de release imutável `/opt/GMJ-NetVision-releases/vnt-pppoe-<timestamp>` com `node_modules` symlink para `/opt/GMJ-NetVision/node_modules`;
   - criar drop-in systemd com `WorkingDirectory`/`ExecStart` do novo release (preservando os drop-ins existentes);
   - `systemctl daemon-reload && systemctl restart netvision-api`;
   - validar `/health`, `journalctl` (sem regressão), endpoints existentes, frescor PPP, contagens, e que `RTR-RIO-BAR-CCR1036-BNG-01`/DED não carregam mais as 13.134 interfaces dinâmicas.
4. **Rollback:** executar `rollback-vnt-pppoe.sh` (remove o drop-in novo, mantém o drop-in `ssh-mikrotik` anterior, `daemon-reload`, restart, confirma release/hash e `/health`), ou manualmente restaurar `WorkingDirectory` para `vnt-ssh-mikrotik-c0b56a5f`.

**Não executar** migrations, limpeza de linhas legadas, `DELETE`/`DROP`/`TRUNCATE`, alterações de equipamentos, nem qualquer ação em IMPLANTAR/ITOP/SPEEDYWAY nesta etapa.
