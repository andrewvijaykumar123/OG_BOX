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
npx wrangler d1 migrations apply ogbox-platform --remote

Write-Host '3/6 Console admin secret (salted PBKDF2 hash) and ingest key' -ForegroundColor Cyan
$mfa = @(); if ($env:AYINI_MFA) { $mfa = @('--mfa') }
$secret = node scripts/console-admin.js @mfa
$secret | npx wrangler secret put CONSOLE_ADMIN
$ingest = node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
$ingest | npx wrangler secret put INGEST_KEY
Write-Host "   Ingest key (store it as the GitHub secret AYINI_INGEST_KEY): $ingest" -ForegroundColor Yellow

Write-Host '4/6 Deploy the Worker' -ForegroundColor Cyan
npx wrangler deploy
if ($Demo) {
  Write-Host '   Loading demo data (4 brands, 15 branches)' -ForegroundColor Cyan
  node scripts/seed-demo.js demo.sql
  npx wrangler d1 execute ogbox-platform --remote --file demo.sql
  Remove-Item demo.sql
}
Pop-Location

Write-Host '5/6 Deploy the site -> Cloudflare Pages project "ayini"' -ForegroundColor Cyan
npx wrangler pages project create ayini --production-branch main 2>$null
npx wrangler pages deploy ayini --project-name ayini --branch main --commit-dirty=true
$WorkerUrl | npx wrangler pages secret put API_ORIGIN --project-name ayini

Write-Host '6/6 Done. Open https://ayini-1q7.pages.dev and sign in as cornerstoneadmin.' -ForegroundColor Green
