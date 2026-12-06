# Phase 1 of the OG Box intensive test plan: no credentials needed, nothing written to production.
#   powershell -ExecutionPolicy Bypass -File .\tests\run-phase1.ps1
[CmdletBinding()]
param([switch]$SkipLoad, [int]$Connections = 20, [int]$Seconds = 8)
$ErrorActionPreference = 'Continue'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$reports = Join-Path $root 'tests\reports'
New-Item -ItemType Directory -Force -Path $reports | Out-Null
$summary = @()
function Step($name, $block) {
  Write-Host "`n=== $name" -ForegroundColor Cyan
  $code = & $block
  $summary += [pscustomobject]@{ Step = $name; Exit = $code }
  return $code
}

$scan = Step 'Secret scan (tree + git history)' { node (Join-Path $root 'tests\security\secret-scan.mjs'); $LASTEXITCODE }
$probe = Step 'Production probe (read-only)' { node (Join-Path $root 'tests\probe\prod-probe.mjs'); $LASTEXITCODE }

if (-not $SkipLoad) {
  $sfLoad = Step 'Load smoke: storefront' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox.pages.dev/' --connections $Connections --seconds $Seconds --out (Join-Path $reports 'load-storefront.json'); $LASTEXITCODE }
  $adLoad = Step 'Load smoke: admin' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox-admin.pages.dev/' --connections ([Math]::Max(5, [int]($Connections / 2))) --seconds $Seconds --out (Join-Path $reports 'load-admin.json'); $LASTEXITCODE }
  $wkLoad = Step 'Load smoke: worker 401 path' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox.andrewvijaykumar123.workers.dev/send' --method POST --body '{}' --header 'Content-Type: application/json' --connections 10 --seconds 5 --max-p95 2500 --out (Join-Path $reports 'load-worker.json'); $LASTEXITCODE }
}

Write-Host "`n=== Summary" -ForegroundColor Cyan
$summary | Format-Table -AutoSize | Out-String -Width 120 | Write-Host
Write-Host ("Reports: " + $reports)
$bad = ($summary | Where-Object { $_.Exit -ne 0 })
if ($bad) { Write-Host ('FAILED steps: ' + (($bad | ForEach-Object { $_.Step }) -join ', ')) -ForegroundColor Red; exit 1 }
Write-Host 'PHASE 1: all automated checks passed' -ForegroundColor Green
exit 0
