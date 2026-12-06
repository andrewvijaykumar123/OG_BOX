# OG Box — Deployment handoff

The complete app is built and committed locally (commit `23d192d`, 88 files) in
`og-box/`, and the GitHub repo **`andrewvijaykumar123/OG_BOX`** has been created.
The remaining steps need credentials that are not present in this automation
environment (no Node.js, no GitHub/Cloudflare login), so run these on a machine that
has **Node 18+** and your logins.

## A. Push the code to GitHub

```powershell
cd "d:\Testing\OG Box\OG Box\og-box"
git remote add origin https://github.com/andrewvijaykumar123/OG_BOX.git   # if not set
git push -u origin main
```
(If asked, sign in with the account that owns `andrewvijaykumar123/OG_BOX`.)

## B. Deploy fully on Cloudflare

```powershell
# one-time
npx wrangler login
npx wrangler pages project create ogbox --production-branch main
npx wrangler pages project create ogbox-admin --production-branch main

# deploy both static sites (no build step)
npx wrangler pages deploy og-box\storefront --project-name ogbox
npx wrangler pages deploy og-box\admin      --project-name ogbox-admin

# worker (email + push)
cd og-box\admin
npx wrangler kv namespace create PUSH        # put the id in wrangler.toml
node tools/gen-vapid.mjs                     # put public key in both fb-config.js
npx wrangler secret put GMAIL_APP_PASSWORD   # sender Gmail app password (turns instant emails on)
npx wrangler secret put GH_TOKEN
npx wrangler secret put VAPID_PRIVATE_JWK
npx wrangler deploy
```

Emails need three credentials (none are in the repo):

- `GMAIL_APP_PASSWORD` — Google app password for `andrewvijaykumar123@gmail.com`
  (Worker secret **and** GitHub repo secret). Set `GMAIL_USER` too if another mailbox sends.
- `FIREBASE_SERVICE_ACCOUNT` — the `ogbox-d0c4d` service-account JSON key (GitHub repo secret),
  used by `.github/workflows/mailer.yml` and `daily-report.yml`.
- `firestore.rules` republished, so the `mail` and `mailq` collections exist.

## C. Wire the backend (no affect on Laural's Haven)

1. Create a **new** Firebase project `ogbox-cafe`; enable Email/Password auth + Firestore.
2. Paste `admin/firestore.rules`, replacing `REPLACE_ADMIN_UID_1/2` with your admin UIDs.
3. Put the web config (`apiKey`, `messagingSenderId`, `appId`) into
   **both** `storefront/fb-config.js` and `admin/fb-config.js`.
4. Update `admin/worker/relay.js` `ADMIN_UIDS` and set `LH_PUSH.url`/`key` in `fb-config.js`.
5. Add the Pages domains (`ogbox.pages.dev`, `ogbox-admin.pages.dev`) as authorized Firebase domains.

## If you'd rather I finish it

Provide any of these and I can complete it from here:
- a **GitHub fine-grained PAT** (Contents: read/write on `andrewvijaykumar123/OG_BOX`) → I push the commit, and/or
- a **Cloudflare API token** (Account: Pages/Workers/KV edit) + **Account ID** → I deploy both Pages projects (and the Worker) via the Cloudflare API.

Nothing here modifies Laural's Haven (separate repo/project/worker/KV/domains).
