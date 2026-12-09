# Deploy the OG Box storefront and admin console to Cloudflare Pages.
# First run on a machine: it asks you to sign in to Cloudflare in the browser once.
# Afterwards it deploys both sites in about a minute.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host '1/3 Checking Cloudflare sign-in...' -ForegroundColor Cyan
$who = (& cmd /c "npx --yes wrangler@4.172.1 whoami 2>&1") | Out-String
Write-Host $who.Trim()
if ($who -match 'not authenticated|Not logged in|You are not authenticated|Failed to fetch') {
  Write-Host 'Not signed in. Opening the Cloudflare login in your browser...' -ForegroundColor Yellow
  & cmd /c "npx --yes wrangler@4.172.1 login"
}

Write-Host '2/3 Deploying the storefront -> Cloudflare Pages project "ogbox"' -ForegroundColor Cyan
& cmd /c "npx --yes wrangler@4.172.1 pages deploy storefront --project-name ogbox --branch main --commit-dirty=true"
if ($LASTEXITCODE -ne 0) { throw 'Storefront deploy failed.' }

Write-Host '3/3 Deploying the admin console -> Cloudflare Pages project "ogbox-admin"' -ForegroundColor Cyan
& cmd /c "npx --yes wrangler@4.172.1 pages deploy admin --project-name ogbox-admin --branch main --commit-dirty=true"
if ($LASTEXITCODE -ne 0) { throw 'Admin console deploy failed.' }

Write-Host ''
Write-Host 'Done. Open https://ogbox.pages.dev and https://ogbox-admin.pages.dev and hard-refresh twice.' -ForegroundColor Green
Write-Host 'Next: publish the Firestore rules (publish-rules.ps1), then turn the two Perks switches on.' -ForegroundColor Green
