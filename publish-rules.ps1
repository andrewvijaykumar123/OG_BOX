# Publish the Firestore security rules (parking / kids tokens and the rest) to project ogbox-d0c4d.
# First run on a machine: `npx firebase-tools login` once with the Google account that owns the project.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot 'admin')

Write-Host 'Publishing Firestore rules to ogbox-d0c4d...' -ForegroundColor Cyan
& cmd /c "npx --yes firebase-tools@latest deploy --only firestore:rules --project ogbox-d0c4d"
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Deploy failed. Sign in first with:  npx firebase-tools login' -ForegroundColor Yellow
  Write-Host 'Or paste admin\firestore.rules in Firebase Console -> Firestore Database -> Rules -> Publish.' -ForegroundColor Yellow
  exit 1
}
Write-Host 'Rules published. The Perks switches can now be turned on in the admin console.' -ForegroundColor Green
