# Phase 1 of the OG Box intensive test plan: no credentials needed, nothing written to production.
#   powershell -ExecutionPolicy Bypass -File .\tests\run-phase1.ps1
[CmdletBinding()]
param([switch]$SkipLoad, [int]$Connections = 20, [int]$Seconds = 8)
$ErrorActionPreference = 'Continue'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$reports = Join-Path $root 'tests\reports'
New-Item -ItemType Directory -Force -Path $reports | Out-Null
$script:summary = @()

# Runs a step, lets its output stream to the console/CI log, and records the exit code.
function Step([string]$name, [scriptblock]$block) {
  Write-Output ''
  Write-Output "=== $name"
  & $block
  $code = $LASTEXITCODE
  $script:summary += [pscustomobject]@{ Step = $name; Exit = $code }
}

Step 'Secret scan (tree + git history)' { node (Join-Path $root 'tests\security\secret-scan.mjs') }
Step 'Production probe (read-only)' { node (Join-Path $root 'tests\probe\prod-probe.mjs') }
Step 'Accessibility (axe-core, WCAG 2.1 AA)' { node (Join-Path $root 'tests\a11y\axe-audit.mjs') 'https://ogbox.pages.dev/' 'https://ogbox-admin.pages.dev/' }

if (-not $SkipLoad) {
  Step 'Load smoke: storefront' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox.pages.dev/' --connections $Connections --seconds $Seconds --out (Join-Path $reports 'load-storefront.json') }
  Step 'Load smoke: admin' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox-admin.pages.dev/' --connections ([Math]::Max(5, [int]($Connections / 2))) --seconds $Seconds --out (Join-Path $reports 'load-admin.json') }
  Step 'Load smoke: worker 401 path' { node (Join-Path $root 'tests\load\load-smoke.mjs') --url 'https://ogbox.andrewvijaykumar123.workers.dev/send' --method POST --body '{}' --header 'Content-Type: application/json' --connections 10 --seconds 5 --max-p95 2500 --out (Join-Path $reports 'load-worker.json') }
}

Write-Output ''
Write-Output '=== Summary'
foreach ($s in $script:summary) { Write-Output ('{0,-44} exit={1}' -f $s.Step, $s.Exit) }
Write-Output ("Reports: " + $reports)
$bad = @($script:summary | Where-Object { $_.Exit -ne 0 })
if ($bad.Count) { Write-Output ('FAILED steps: ' + (($bad | ForEach-Object { $_.Step }) -join ', ')); exit 1 }
Write-Output 'PHASE 1: all automated checks passed'
exit 0

