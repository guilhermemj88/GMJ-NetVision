# Limpeza definitiva — inventário na IMPLANTAR (2026-12-17 19:00 UTC)

Status: **inventário somente leitura concluído; nenhum diretório, banco, release ou backup foi removido nesta etapa.** A remoção dos itens da seção "Candidatos" depende de aprovação específica do responsável e da transferência prévia de evidências/scripts necessários para estrutura definitiva.

Disco no momento do inventário: `/dev/mapper/ubuntu--vg-ubuntu--lv` 77 GB, 57 GB usados, **16 GB livres (79%)**.

## Preservação obrigatória (dependências ativas ou de rollback)

| Caminho | Tamanho | Dependência |
| --- | ---: | --- |
| `/opt/netvision-auto-activate/releases/virtual-interfaces-1f5e334c` | 324 MB | API ativa (validador `1f5e334c`) |
| `/opt/netvision-auto-activate/releases/virtual-interfaces-b84e58bc` | 324 MB | base/rollback do validador |
| demais releases em `/opt/netvision-auto-activate/releases` (`dashboards-v2-a6efd250`, `a89003ee`, `ccb78e16`, `d5b2e426`) | 4 × 324 MB | todas referenciadas por drop-ins da cadeia de rollback da API; não remover sem limpar/revalidar a cadeia |
| `/opt/GMJ-NetVision/.env` | — | `EnvironmentFile` ativo da API/MCP/WeatherMap/DDOS preview |
| `/opt/GMJ-NetVision-web-responsive/releases/4cc0de90…` | 67 MB | Web ativa |
| `/opt/GMJ-NetVision-web-responsive/releases/33d2499a…` | 66 MB | rollback Web |
| `/opt/netvision-web-previas/3001…3005` | 318 MB | Web previews ativas (`netvision-web-preview`, weathermap, ddos, mapvisualv2, alarm-preview-web) |
| `/opt/GMJ-NetVision-preview` | 966 MB | `WorkingDirectory` base de `netvision-web-preview` (fallback se o drop-in de segurança for removido) |
| `/opt/GMJ-NetVision-mitigation-refresh` | 1,1 GB | API ativa do `netvision-alarm-preview-api` |
| `/opt/GMJ-NetVision-alarm-engine` | 143 MB | base/rollback do alarm preview e `EnvironmentFile` em `/opt/netvision-alarm-preview` |
| `/opt/netvision-alarm-preview/preview.env` | 2,4 MB | `EnvironmentFile` ativo dos previews de alarme |
| `/opt/GMJ-NetVision-production-huawei-profiles` | 1,2 GB | `netvision-alarm-snapshot-prod` ativo |
| `/opt/GMJ-NetVision-warn-optics` | 1,1 GB | `netvision-alarm-snapshot` ativo |
| `/opt/netvision-snapshot/browsers` | 681 MB | `PLAYWRIGHT_BROWSERS_PATH` dos dois snapshot renderers ativos |
| `/opt/GMJ-NetVision-diagnostics-integrated` | 532 MB | serviços ativos diagnostics engine/CLI/web + drop-ins do Web |
| `/opt/GMJ-NetVision-diagnostics-hml` | 101 MB | serviços ativos diagnostics-hml (api, https, web) |
| `/opt/GMJ-NetVision-fisico-preview` | 1,1 GB | preview PortNames/NE40 ativo |
| `/opt/GMJ-NetVision-physical-ne40-preview` | 1,0 GB | preview Physical NE40 ativo (API 3341/Web 3006) |
| `/opt/GMJ-NetVision-map-visual-v2` | 1,0 GB | preview MAP-VISUAL-V2 ativo (API 3342) |
| `/opt/GMJ-NetVision-weathermap` | 1,0 GB | preview WeatherMap ativo (API 3336) |
| `/opt/GMJ-NetVision-ddos-preview` | 1,1 GB | preview DDOS ativo (API 3337) |
| `/opt/GMJ-NetVision-release-mapv2` | 1,0 GB | referenciado por drop-in `zzzz-mapv2-release.conf` do Web (rollback de configuração) |
| `/opt/GMJ-NetVision-production-alarm-chart` | 1,2 GB | referenciado por drop-ins históricos de API/Web/MCP; revisar cadeia antes de qualquer remoção |
| `/opt/GMJ-NetVision-alarm-chart` / `/opt/GMJ-NetVision-huawei-profiles` | 198 MB / 97 MB | bases/drop-ins do alarm preview |
| `/opt/GMJ-NetVision-x15-integration` | 1,0 GB | unit `netvision-x15-preview-web.service` (disabled/inativa); código de preview, avaliar antes |
| `/opt/netvision-fast-observer` | 103 MB | FAST observer ativo |
| `/opt/netvision-fast-bridge` | 32 MB | `EnvironmentFile`/serviços ativos |
| `/opt/netvision-mcp`, `/opt/netvision-mcp-vsi`, `/opt/netvision-mcp-readonly` | 88 MB + 2,6 MB + 48 KB | MCPs ativos |
| `/opt/netvision-snmp-retention` | 89 MB | unidade de retenção SNMP |
| `/opt/openai-tunnel` | 82 MB | túnel ativo |
| `/opt/netvision-vsi-results` | 48 KB | `VSI_SERVICE_RESULTS_DIR` da API ativa; preservar |
| `/opt/netvision-vsi-historico` | 84 KB | histórico VSI; preservar até confirmação |
| `/opt/GMJ-NetVision-backups` | 408 MB | backups/documentação de rollback de drop-ins; revisar antes |
| `/opt/backups` | 41 MB | backups antigos; revisar antes |
| `/var/backups/netvision` | 6,7 GB | backups completos (5 dumps de 1,2–1,4 GB) + direcionados; preservar; retenção só com política aprovada |
| `/home/guilherme` | 4,5 GB | diretório pessoal; **não excluir**; contém processo ativo `/home/guilherme/vsi-dev` |
| `/root/netvision-virtual-interfaces` | 162 MB | staging ativo desta consolidação; preservar até aprovação definitiva |
| `/root/netvision-g07b/log`, `janela` e `/root/netvision-g07c2/log` | ~200 KB | evidências pequenas; arquivar antes de eventual remoção do restante |

## Candidatos a remoção após aprovação específica

Nenhum item abaixo tem processo/WorkingDirectory/EnvironmentFile ativo. Ainda assim, a remoção só deve ocorrer após arquivar evidências pequenas e confirmar que o código correspondente está no repositório oficial.

| Item | Tamanho recuperável | Observação / pré-requisito |
| --- | ---: | --- |
| `/root/netvision-g07b` | 1,5 GB | staging de build de 2026-12-16 (`build` 1,4 GB, `api`/`web` ~43 MB, tarball 31 MB); sem referências em systemd/nginx/cron; arquivar `log/` e `janela/` antes |
| `/root/netvision-g07c2` | 1,5 GB | staging de build de 2026-12-16 (mesma composição); sem referências ativas; arquivar `log/` antes |
| `/root/netvision-g07c`, `netvision-graficos-f3b`, `netvision-graficos-stage`, `netvision-graficos-ux-web`, `netvision-g05b`, `netvision-f3c`, `netvision-uplinks`, `netvision-dashboards-v2`, `netvision-clientes`, `nv-p03`, `nv-rc7-src`, `rc5-tools`, `netvision-deploy-evidence`, `netvision-backups`, `netvision-migration`, `netvision-virtual-interfaces-r2`, `netvision-virtual-interfaces-r3` etc. | ~1,4 GB no conjunto (estimativa; ver inventário ao vivo) | builds/staging antigos em `/root`; preservar o que ainda é evidência ativa (`/root/netvision-virtual-interfaces`) e transferir scripts/rollback antes |
| `/opt/GMJ-NetVision-vsi-rc-minimal` | 83 MB | sem referências ativas; confirmar se código está no repositório (VSI) |
| `/opt/netvision-vsi-historico` | 84 KB | verificar uso antes; ganho irrelevante |
| `/root/.cache` | 101 MB | cache de build/ferramentas; seguro recriar, mas ganho pequeno; remover só após aprovação |
| Bancos QA inativos: `netvision_trends_qa` (107 MB), `netvision_autoall_qa` (13 MB), `netvision_predeploy_qa` (12 MB), `nv_l3_dbg` (11 MB) | ~143 MB | 0 conexões no momento do inventário e sem referências em systemd/envs; fazer `pg_dump` de segurança antes de `DROP DATABASE` |
| `/opt/netvision-snapshot` (fora de `browsers`) | ~0 | `browsers` é dependência ativa dos snapshot renderers; **não remover** |
| `/opt/GMJ-NetVision-backups`, `/opt/backups` | 449 MB | são backups; preservar até revisão de retenção/aprovação |
| `/opt/GMJ-NetVision-x15-integration` | 1,0 GB | unit de preview inativa; confirmar se ainda é necessária antes |
| `/opt/GMJ-NetVision-release-mapv2` | 1,0 GB | depende de limpar drop-in `zzzz-mapv2-release.conf`; não remover isoladamente |
| `/opt/GMJ-NetVision-production-alarm-chart` | 1,2 GB | depende de limpar drop-ins históricos; não remover isoladamente |

Bancos **ativos** que não podem ser removidos: `netvision` (15 GB, 31 conexões), `netvision_alarm_preview` (705 MB, 2), `netvision_fast_observe` (436 MB, 2), `netvision_x15_qa` (15 MB, 6 — preview Physical NE40).

## Procedimento proposto antes de excluir

1. Aprovação explícita do responsável com a lista dos itens escolhidos.
2. Arquivar evidências pequenas (`log/`, `janela/`, manifests) em local definitivo de backup; garantir que código/scripts de instalação e rollback estão no repositório oficial.
3. Confirmar novamente ausência de referências em systemd/nginx/cron e de processos abertos nos caminhos.
4. Para bancos QA inativos: `pg_dump -Fc` individual + verificação `pg_restore --list`, depois `DROP DATABASE`.
5. Remover somente os caminhos aprovados; não tocar `/home/guilherme`, `/var/backups/netvision` (dumps completos), releases ativas/rollback, `/opt/netvision-snapshot/browsers` nem configurações ativas.
6. Registrar tamanho recuperado e estado de `df -h /`.
