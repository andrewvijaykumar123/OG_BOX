# enable-emails.ps1 - one-time setup for OG Box order emails (instant + nightly report).
#
# Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File .\enable-emails.ps1
#
# It does the parts that need Cloudflare access:
#   1. stores the Gmail app password as the Worker secret GMAIL_APP_PASSWORD
#   2. optionally stores GMAIL_USER if the shop sends from another mailbox
#   3. redeploys the Worker (worker/relay.js)
#   4. redeploys both Cloudflare Pages sites
# and prints the two steps that can only be done in a browser (Firestore rules, GitHub secrets).
#
# The password is never written to disk or to this script's output.

[CmdletBinding()]
param(
  [switch]$SkipPages,
  [switch]$SkipWorkerDeploy
)

$ErrorActionPreference = 'Stop'
$admin = Split-Path $PSScriptRoot -Parent
$root = Split-Path $admin -Parent
Set-Location $admin

$npx = 'npx.cmd'
$wrangler = @('--yes', 'wrangler@3')

function Say($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "   OK  $text" -ForegroundColor Green }
function Warn($text) { Write-Host "   !   $text" -ForegroundColor Yellow }
function Die($text) { Write-Host "`nFAILED: $text" -ForegroundColor Red; exit 1 }

function Invoke-Wrangler {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$WranglerArgs)
  & $npx @wrangler @WranglerArgs 2>&1
}

Say '1/5 Checking Node and Wrangler'
& node -v | Out-Null
if ($LASTEXITCODE -ne 0) { Die 'Node.js is not installed or not on PATH.' }
Ok ("node " + (& node -v))

$who = (Invoke-Wrangler 'whoami') -join "`n"
if ($who -match 'not authenticated') {
  Warn 'Wrangler is not logged in. A browser window will open; pick the Cloudflare account that owns ogbox.'
  & $npx @wrangler 'login'
  $who = (Invoke-Wrangler 'whoami') -join "`n"
  if ($who -match 'not authenticated') { Die 'Wrangler is still not logged in.' }
}
$whoLine = ($who -split "`n" | Where-Object { $_ -match '@' } | Select-Object -First 1)
Ok ('logged in as ' + (($whoLine -replace '\s+', ' ').Trim()))

Say '2/5 Gmail app password'
Write-Host '   Google Account > Security > App passwords (needs 2-Step Verification on).' -ForegroundColor DarkGray
Write-Host '   It is the 16-character app password, not the Gmail password.' -ForegroundColor DarkGray
$secure = Read-Host '   Paste the app password (hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
$appPw = ($plain -replace '\s', '')
$plain = $null
if ($appPw.Length -ne 16) { Warn ("that is " + $appPw.Length + " characters after removing spaces; Google app passwords are 16") }
if ($appPw.Length -lt 8) { Die 'That does not look like an app password.' }

$mailbox = (Read-Host '   Sender mailbox [andrewvijaykumar123@gmail.com]').Trim()
if (-not $mailbox) { $mailbox = 'andrewvijaykumar123@gmail.com' }
$customMailbox = $mailbox -ne 'andrewvijaykumar123@gmail.com'

Say '3/5 Storing the Worker secrets'
$appPw | & $npx @wrangler 'secret' 'put' 'GMAIL_APP_PASSWORD' | Out-Null
if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put GMAIL_APP_PASSWORD failed (see the message above).' }
Ok 'GMAIL_APP_PASSWORD stored'
if ($customMailbox) {
  $mailbox | & $npx @wrangler 'secret' 'put' 'GMAIL_USER' | Out-Null
  if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put GMAIL_USER failed.' }
  Ok ("GMAIL_USER stored (" + $mailbox + ")")
}

$list = (Invoke-Wrangler 'secret' 'list') -join "`n"
if ($list -notmatch 'GMAIL_APP_PASSWORD') { Warn 'GMAIL_APP_PASSWORD is not listed; run: npx wrangler secret list' } else { Ok 'secret list shows GMAIL_APP_PASSWORD' }

Say '4/5 Deploying the Worker'
if ($SkipWorkerDeploy) { Warn 'skipped (-SkipWorkerDeploy)' }
else {
  $out = (Invoke-Wrangler 'deploy') -join "`n"
  if ($out -match 'Deployed|workers\.dev') { Ok 'Worker redeployed' } else { $out | Select-Object -Last 12; Die 'wrangler deploy failed' }
}

Say '5/5 Deploying the sites'
if ($SkipPages) { Warn 'skipped (-SkipPages)' }
else {
  Push-Location $root
  try {
    & $npx @wrangler 'pages' 'deploy' 'storefront' '--project-name' 'ogbox' 2>&1 | Select-Object -Last 3
    if ($LASTEXITCODE -ne 0) { Warn 'storefront deploy failed; rerun: npx wrangler pages deploy storefront --project-name ogbox' } else { Ok 'https://ogbox.pages.dev updated' }
    & $npx @wrangler 'pages' 'deploy' 'admin' '--project-name' 'ogbox-admin' 2>&1 | Select-Object -Last 3
    if ($LASTEXITCODE -ne 0) { Warn 'admin deploy failed; rerun: npx wrangler pages deploy admin --project-name ogbox-admin' } else { Ok 'https://ogbox-admin.pages.dev updated' }
  } finally { Pop-Location }
}

Say 'Done. Two steps remain (browser only)'
Write-Host @'
   A) Publish the Firestore rules (adds mail/mailq and the OG- order ids)
      https://console.firebase.google.com/project/ogbox-d0c4d/firestore/rules
      Paste the contents of admin/firestore.rules, then Publish.

   B) Repository secrets for the safety-net mailer + nightly report
      https://github.com/andrewvijaykumar123/OG_BOX/settings/secrets/actions
        GMAIL_APP_PASSWORD      = the same 16-character app password
        FIREBASE_SERVICE_ACCOUNT = service-account JSON for ogbox-d0c4d
      (Firebase Console > Project settings > Service accounts > Generate new private key)
      The two workflow files must be on GitHub first: see the links in the handover notes.

   Test: sign in at https://ogbox-admin.pages.dev as andrewvijaykumar123@gmail.com,
   Settings > Email notifications should say "Instant emails are on for this device".
'@ -ForegroundColor Gray
