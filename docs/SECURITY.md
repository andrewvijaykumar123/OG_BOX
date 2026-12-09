# Security checklist (console-only steps)

These settings live in vendor consoles, not in the repo. Tick each one after you apply it.

## Firebase / Google Cloud

| Done | Step | Where |
|---|---|---|
| [ ] | Register the web app for **App Check** (reCAPTCHA Enterprise/v3), ship the client, then **Enforce** it for **Cloud Firestore** (watch "verified vs unverified" metrics for a few days before enforcing). | Firebase console > App Check |
| [ ] | **Disable user sign-up** so only existing accounts can sign in. | Google Cloud console > Identity Platform > Settings > User actions (untick "Enable create (sign-up)") |
| [ ] | Set the **admin custom claim** on each admin account: `node tests/tools/grant-admin.mjs --set-claim <email>` (script maintained separately; check its `--help`). Users must sign in again to pick up the claim. | Local, with service-account credentials |
| [ ] | Deploy the latest `admin/firestore.rules` and confirm rules require the admin claim for admin data. | `firebase deploy --only firestore:rules` |
| [ ] | Restrict the web API key to the site's domains and the needed APIs only. | Google Cloud console > APIs & Services > Credentials |

## GitHub

| Done | Step | Where |
|---|---|---|
| [ ] | **Branch protection** on `main`: require a pull request, **at least 1 approving review**, dismiss stale approvals, require status checks (`Security / codeql`, `Security / npm-audit`, `Security / secret-scan`, platform CI), block force-push and deletion. | Settings > Branches (or Rulesets) |
| [ ] | Create an environment named **`production`** with **required reviewers** and deployment branches limited to `main`. The deploy jobs in `ci/*.yml` reference it. | Settings > Environments |
| [ ] | Move `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` from repository secrets to the `production` environment. | Settings > Environments > production |
| [ ] | Enable **Dependabot alerts**, **secret scanning** and **push protection**; enable code scanning (CodeQL results appear here). | Settings > Code security |
| [ ] | Copy `ci/*.yml` to `.github/workflows/` (the push token has no `workflow` scope). | Repo |
| [ ] | Set Actions default token permissions to **read-only**. | Settings > Actions > General |

## Cloudflare

| Done | Step | Notes |
|---|---|---|
| [ ] | **WAF managed rules** on for every zone/hostname (Cloudflare Managed + OWASP Core). | Security > WAF |
| [ ] | **Rate limiting** rules, for example: login/auth endpoints 5 req/min per IP (block 10 min); `/api/*` 100 req/min per IP (challenge); ingest endpoint limited to the Ayini sync source. | Security > WAF > Rate limiting rules |
| [ ] | Enable Bot Fight Mode; set SSL mode **Full (strict)** and **Always Use HTTPS**. | Security / SSL |
| [ ] | Scope the API token used by CI to the minimum (Workers Scripts:Edit, Pages:Edit, D1:Edit on this account only). | My Profile > API Tokens |

## Monitoring and alerting

- **Logpush / Workers Logs:** enable Workers Logs (or Logpush to your storage/SIEM) for the platform Worker and the admin relay Worker.
- **Alerts** (Cloudflare Notifications, or from the log sink):
  - spike in **401/403** responses (e.g. more than 50 in 5 minutes);
  - spike in **failed logins** for a single account or IP;
  - Worker error rate and WAF/rate-limit trigger spikes.
- **Firebase:** budget alert plus App Check unverified-request alert.
- Name an owner for these alerts and review them weekly.

## Secrets hygiene (repo is public)

- Secrets live only in Worker secrets (`wrangler secret put`), GitHub environment secrets, or an untracked `.dev.vars`/`.env`. Templates use `*.example` with blank values.
- Enable the hooks once per clone: `git config core.hooksPath .githooks`. Pre-commit and pre-push run `node tests/security/secret-scan.mjs` (tree plus full history; CI runs it too). `.gitignore` blocks keys, `.env*`, `.dev.vars*`, service-account JSON, `.npmrc`.
- If a secret is ever committed: rotate it first, then purge history (`git filter-repo`), force-push, and ask GitHub support to clear cached views. Treat it as leaked regardless.
- Firebase web API keys are public by design; protect them with HTTP-referrer and API restrictions (table above) plus App Check, not by hiding them.
- Local machine: run `npx firebase-tools logout` and `npx wrangler logout` after deploying, delete downloaded service-account JSON files once uploaded, and never paste keys into chat or issues.
- `.github/CODEOWNERS` routes security-sensitive paths to the owner; turn on "Require review from Code Owners" in branch protection.

## Key rotation

| Secret | Rotate | How |
|---|---|---|
| `INGEST_KEY` (Worker) / `AYINI_INGEST_KEY` (GitHub) | every 90 days or on suspicion | Re-run `deploy-ayini.ps1` (sets both without printing the key) |
| `CONSOLE_ADMIN` | on staff change / 90 days | `deploy-ayini.ps1` with a new `$env:AYINI_PASSWORD` |
| `TRUSTED_IP_SECRET` | every 90 days | See below; update both sides together |
| `FIREBASE_SERVICE_ACCOUNT` | every 90 days | Create a new key in Google Cloud IAM, update the GitHub secret, delete the old key |
| `FB_SA_JSON` (relay Worker, coupons) | every 90 days | Dedicated service account `ogbox-relay@ogbox-d0c4d.iam.gserviceaccount.com` with only **Cloud Datastore User** (done). To rotate: create a new key for it in Google Cloud IAM, `npx wrangler secret put FB_SA_JSON` in `admin/` (pipe the JSON, never save it), then delete the old key. Never commit it. |
| `CLOUDFLARE_API_TOKEN` | every 90 days | Roll the token; update the GitHub environment secret |

## TRUSTED_IP_SECRET (Ayini proxy <-> platform)

> Set this only once the code that reads it has shipped in both the proxy and the platform Worker; the secret name must match.

The Ayini Pages proxy forwards the real client IP; the platform Worker must trust that header only when it is signed with a shared secret, otherwise clients could spoof IPs and bypass per-IP rate limits.

1. Generate once: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (do not paste it into chat, tickets or the repo).
2. Platform Worker: `npx wrangler@4.172.1 secret put TRUSTED_IP_SECRET` (in `platform/`).
3. Ayini Pages project: `npx wrangler@4.172.1 pages secret put TRUSTED_IP_SECRET --project-name ayini` using the same value.
4. Redeploy both, then confirm a request with a forged IP header and no/incorrect secret is ignored.
5. To rotate, repeat steps 1-4.

## Reporting a vulnerability

Email **<SECURITY-CONTACT-EMAIL-PLACEHOLDER>** with details and reproduction steps. Please do not open public issues for security problems. We aim to acknowledge reports within **<N> business days**. Also enable GitHub private vulnerability reporting (Settings > Code security) and replace this placeholder.
