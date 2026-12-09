# Cross-device gate: layout matrix (3 engines), TV, behaviour, functional e2e (3 engines), platform checks.
# Prints one line per gate and keeps the full output in tests/reports/devices/*.log. Use -Quick for the inner loop.
# Needs `platform/scripts/dev-server.js` running on :8788 for the ayini screens (they are skipped with a notice otherwise):
#   $env:AYINI_PASSWORD='dev-only-password'; node platform/scripts/dev-server.js 8788
param([switch]$Quick, [switch]$SkipE2E, [switch]$SkipPlatform)
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$out = Join-Path $PSScriptRoot 'reports\devices'
New-Item -ItemType Directory -Force $out, (Join-Path $PSScriptRoot 'reports\layout') | Out-Null
$results = @()

function Gate($name, $dir, [string[]]$cmd) {
  $log = (Join-Path $out ($name -replace '[^\w\-]', '_')) + '.log'
  Push-Location (Join-Path $root $dir)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  & $cmd[0] $cmd[1..($cmd.Count - 1)] *> $log
  $code = $LASTEXITCODE
  Pop-Location
  $tail = (Get-Content $log -ErrorAction SilentlyContinue | Where-Object { $_ -match 'passed|failed|ok' } | Select-Object -Last 1)
  $status = if ($code -eq 0) { 'PASS' } else { 'FAIL' }
  $script:results += [pscustomobject]@{ Gate = $name; Result = $status; Secs = [int]$sw.Elapsed.TotalSeconds; Summary = $tail }
  Write-Host ('{0,-24} {1}  {2}s  {3}' -f $name, $status, [int]$sw.Elapsed.TotalSeconds, $tail)
}

$q = if ($Quick) { @('--quick') } else { @() }
foreach ($e in 'chromium', 'webkit', 'firefox') {
  if ($Quick -and $e -ne 'chromium') { continue }
  Gate "layout-$e" '.' (@('node', 'tests/layout/audit.mjs', '--engine', $e) + $q)
}
Gate 'tv' '.' @('node', 'tests/tv/tv.mjs')
foreach ($e in 'chromium', 'webkit', 'firefox') {
  if ($Quick -and $e -ne 'chromium') { continue }
  Gate "behaviour-$e" '.' @('node', 'tests/behaviour/behaviour.mjs', '--engine', $e)
}
if (-not $SkipE2E) {
  # WebKit is left out of the functional suite: the Playwright WebKit build for Windows crashes pages after sign-in (see tests/README.md).
  foreach ($e in 'chromium', 'firefox') {
    if ($Quick -and $e -ne 'chromium') { continue }
    $env:E2E_ENGINE = $e
    Gate "functional-e2e-$e" 'admin' @('node', 'e2e/run.js')
  }
  Remove-Item Env:E2E_ENGINE -ErrorAction SilentlyContinue
}
if (-not $SkipPlatform) { Gate 'platform-check' 'platform' @('npm', 'run', 'check') }

$results | ConvertTo-Json | Set-Content (Join-Path $out 'summary.json')
if ($results | Where-Object { $_.Result -eq 'FAIL' }) { exit 1 }
