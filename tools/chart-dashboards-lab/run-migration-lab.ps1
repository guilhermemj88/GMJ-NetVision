# =============================================================================
# F3b (modulo GRAFICOS): teste da migration 20261213120000_chart_dashboards em PostgreSQL DESCARTAVEL.
# Politica de laboratorios GMJ (lib-lab-docker.ps1): volume nomeado e rotulado, --network none (sem porta),
# gate de espaco, limpeza em finally e prova de encerramento. Nunca toca producao.
#
# Uso: powershell -ExecutionPolicy Bypass -File tools\chart-dashboards-lab\run-migration-lab.ps1 -ResultDir <dir>
# ASCII apenas (Windows PowerShell 5.1).
# =============================================================================
param(
  [Parameter(Mandatory = $true)][string]$ResultDir,
  [string]$Imagem = 'postgres:16',
  [string]$Kit = 'C:\projetos\artifacts\implantar-integracao\preparacao\lib-lab-docker.ps1'
)
$ErrorActionPreference = 'Stop'
. $Kit

$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$api = Join-Path $repo 'apps\api'
New-Item -ItemType Directory -Force -Path $ResultDir | Out-Null
$ref = Join-Path $ResultDir 'prisma-from-empty.sql'

Write-Host '== 0. schema de referencia gerado pelo Prisma (sem banco)'
Push-Location $api
try {
  & npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script | Out-File -Encoding ascii $ref
  if ($LASTEXITCODE -ne 0) { throw 'prisma migrate diff falhou' }
} finally { Pop-Location }

$ctx = New-LabContext -Projeto 'netvision-graficos' -Responsavel 'claude' -Finalidade 'F3b migration ChartDashboard + rollback' `
  -Retencao 'temporario' -Relatorio 'docs/graficos/F3B-EDITOR-E-PERSISTENCIA.md' -Script 'tools/chart-dashboards-lab/run-migration-lab.ps1'
$c = $ctx.ContainerName
$saida = Join-Path $ResultDir 'lab.txt'
try {
  Assert-LabSpace -Ctx $ctx -EstimadoGB 2
  New-LabPostgres -Ctx $ctx -Imagem $Imagem
  & docker exec $c mkdir -p /lab
  & docker cp (Join-Path $api 'prisma\migrations') "${c}:/lab/migrations"
  & docker cp (Join-Path $api 'prisma\rollback\20261213120000_chart_dashboards.down.sql') "${c}:/lab/rollback.sql"
  & docker cp $ref "${c}:/lab/prisma-from-empty.sql"
  & docker cp (Join-Path $PSScriptRoot 'lab.sh') "${c}:/lab/lab.sh"
  if ($LASTEXITCODE -ne 0) { throw 'docker cp falhou' }
  & docker exec $c sh -c "sed -i 's/\r$//' /lab/lab.sh && bash /lab/lab.sh > /lab/lab.txt 2>&1"
  $codigo = $LASTEXITCODE
  & docker cp "${c}:/lab/lab.txt" $saida
  & docker cp "${c}:/lab/out" (Join-Path $ResultDir 'out')
  Get-Content $saida | Write-Host
  if ($codigo -ne 0) { throw "laboratorio com falhas (codigo $codigo)" }
} catch {
  Write-Host ("FALHA: {0}" -f $_.Exception.Message)
  try { & docker cp "${c}:/lab/lab.txt" (Join-Path $ResultDir 'falha-lab.txt') 2>$null | Out-Null } catch { }
  throw
} finally {
  Write-Host '== limpeza (politica 4/8)'
  $ok = Remove-LabResources $ctx
  $limpo = Assert-LabCleaned $ctx
  Write-Host ("   removido={0} limpeza_comprovada={1} lab={2}" -f $ok, $limpo, $ctx.Id)
}
