# Deploy Ayini (platform Worker + console site). Run from the repo root in PowerShell.
# Needs: a Cloudflare login (wrangler login), and the password supplied through the environment, never on disk:
#   $env:AYINI_PASSWORD = '<the operator password>'   (optional: $env:AYINI_MFA = '1' to enrol an authenticator app)
#   .\deploy-ayini.ps1 -WorkerUrl https://ogbox-platform.<your-account>.workers.dev
param([Parameter(Mandatory = $true)][string]$WorkerUrl, [switch]$Demo)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not $env:AYINI_PASSWORD) { throw 'Set $env:AYINI_PASSWORD first (it is hashed locally; the clear text is never stored).' }

Write-Host '1/6 Quality gate' -ForegroundColor Cyan
Push-Location platform; npm ci; npm run check; if ($LASTEXITCODE -ne 0) { throw 'platform checks failed' }

Write-Host '2/6 Database migrations (D1)' -ForegroundColor Cyan
npx --yes wrangler@4.172.1 d1 migrations apply ogbox-platform --remote

Write-Host '3/6 Console admin secret (salted PBKDF2 hash) and ingest key' -ForegroundColor Cyan
$mfa = @(); if ($env:AYINI_MFA) { $mfa = @('--mfa') }
$secret = node scripts/console-admin.js @mfa
$secret | npx --yes wrangler@4.172.1 secret put CONSOLE_ADMIN
$ingest = node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
$ingest | npx --yes wrangler@4.172.1 secret put INGEST_KEY
# The key is never printed: hand it straight to GitHub, or fall back to the clipboard.
if (Get-Command gh -ErrorAction SilentlyContinue) {
  $ingest | gh secret set AYINI_INGEST_KEY
  if ($LASTEXITCODE -eq 0) { Write-Host '   Ingest key stored as the GitHub secret AYINI_INGEST_KEY.' -ForegroundColor Yellow }
  else { Set-Clipboard -Value $ingest; Write-Host '   gh failed; ingest key copied to the clipboard - paste it into the GitHub secret AYINI_INGEST_KEY, then clear the clipboard.' -ForegroundColor Yellow }
} else {
  Set-Clipboard -Value $ingest
  Write-Host '   Ingest key copied to the clipboard - paste it into the GitHub secret AYINI_INGEST_KEY, then clear the clipboard.' -ForegroundColor Yellow
}
$ingest = $null

Write-Host '4/6 Deploy the Worker' -ForegroundColor Cyan
npx --yes wrangler@4.172.1 deploy
if ($Demo) {
  Write-Host '   Loading demo data (4 brands, 15 branches)' -ForegroundColor Cyan
  node scripts/seed-demo.js demo.sql
  npx --yes wrangler@4.172.1 d1 execute ogbox-platform --remote --file demo.sql
  Remove-Item demo.sql
}
Pop-Location

Write-Host '5/6 Deploy the site -> Cloudflare Pages project "ayini"' -ForegroundColor Cyan
npx --yes wrangler@4.172.1 pages project create ayini --production-branch main 2>$null
npx --yes wrangler@4.172.1 pages deploy ayini --project-name ayini --branch main --commit-dirty=true
$WorkerUrl | npx --yes wrangler@4.172.1 pages secret put API_ORIGIN --project-name ayini

Write-Host '6/6 Done. Open https://ayini-1q7.pages.dev and sign in as cornerstoneadmin.' -ForegroundColor Green
