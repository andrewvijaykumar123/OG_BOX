#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendAlertEmail } from '../../tools/alert-mail.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.WATCHDOG_STATE_FILE || path.join(__dirname, '..', 'reports', 'watchdog-state.json');
const STOREFRONT_URL = (process.env.STOREFRONT_URL || 'https://ogbox.pages.dev').replace(/\/+$/, '');
const ADMIN_URL = (process.env.ADMIN_URL || 'https://ogbox-admin.pages.dev').replace(/\/+$/, '');
const AYINI_URL = (process.env.AYINI_URL || 'https://ayini-1q7.pages.dev').replace(/\/+$/, '');
const RELAY_URL = (process.env.RELAY_URL || 'https://ogbox.andrewvijaykumar123.workers.dev').replace(/\/+$/, '');
const PLATFORM_URL = (process.env.PLATFORM_URL || 'https://ogbox-platform.andrewvijaykumar123.workers.dev').replace(/\/+$/, '');
const FIREBASE_PROJECT = process.env.FIREBASE_PROJECT_ID || 'ogbox-d0c4d';
const DRY_RUN = process.argv.includes('--dry');

async function fetchWithRetry(url, opts = {}, retries = 2) {
  let lastErr = null;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) });
      return res;
    } catch (e) {
      lastErr = e;
      if (i + 1 < retries) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr;
}

async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, ms: Date.now() - t0, detail: detail || 'ok' };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, error: String((e && e.message) || e).slice(0, 240) };
  }
}

async function checkSite(url, marker) {
  const res = await fetchWithRetry(url);
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  if (marker && !html.includes(marker)) throw new Error(`Missing expected marker "${marker}"`);
  return `HTTP 200 (${html.length}B)`;
}

async function checkRelayHealth(url) {
  const res = await fetchWithRetry(url);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status} non-JSON: ${text.slice(0, 100)}`); }
  if (res.status !== 200 || json.status !== 'ok') throw new Error(`HTTP ${res.status} status=${json.status} kv=${json.kv}`);
  return `ok (v=${String(json.version || 'dev').slice(0, 7)}, zoho=${json.mail?.zoho}, gmail=${json.mail?.gmail})`;
}

async function checkPlatformReady() {
  const res = await fetchWithRetry(`${PLATFORM_URL}/v1/ready`);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status} non-JSON: ${text.slice(0, 100)}`); }
  if (res.status !== 200 || json.status !== 'ready') throw new Error(`HTTP ${res.status} status=${json.status} (${json.error || json.tablesReady})`);
  return `ready (tables=${json.tablesReady})`;
}

async function checkAyiniProxy() {
  const res = await fetchWithRetry(`${AYINI_URL}/v1/console/me`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} non-JSON (${ct}): ${body.slice(0, 100)}`);
  }
  if (res.status !== 401 && res.status !== 200) throw new Error(`Unexpected HTTP ${res.status}`);
  return `proxy ok (HTTP ${res.status})`;
}

async function checkFirebase() {
  const base = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT}/databases/(default)/documents`;
  const [storeRes, menuRes] = await Promise.all([
    fetchWithRetry(`${base}/config/store`),
    fetchWithRetry(`${base}/config/menu`)
  ]);
  if (storeRes.status !== 200 && storeRes.status !== 404) throw new Error(`config/store HTTP ${storeRes.status}`);
  if (menuRes.status !== 200 && menuRes.status !== 404) throw new Error(`config/menu HTTP ${menuRes.status}`);
  const writeProbe = await fetchWithRetry(`${base}/config/store?currentDocument.exists=true`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { open: { booleanValue: false } } })
  }, 1);
  if (writeProbe.status !== 401 && writeProbe.status !== 403) {
    throw new Error(`Firestore security rule probe returned HTTP ${writeProbe.status} (expected 401/403)!`);
  }
  return 'reads 200, unauth write blocked';
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { status: 'UP', since: null, lastAlertAt: 0, lastFailKey: '' }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function main() {
  const checks = await Promise.all([
    check('Storefront (ogbox.pages.dev)', () => checkSite(`${STOREFRONT_URL}/`, 'OG Box')),
    check('Admin Console (ogbox-admin.pages.dev)', () => checkSite(`${ADMIN_URL}/`, 'OG Box')),
    check('Ayini Console (ayini-1q7.pages.dev)', () => checkSite(`${AYINI_URL}/`, 'Ayini')),
    check('Ayini Proxy -> Platform', checkAyiniProxy),
    check('Relay Worker (/health)', () => checkRelayHealth(`${RELAY_URL}/health`)),
    check('Storefront /relay Proxy', () => checkRelayHealth(`${STOREFRONT_URL}/relay/health`)),
    check('Platform Worker + Turso (/v1/ready)', checkPlatformReady),
    check('Firebase Firestore + Rules', checkFirebase)
  ]);

  const failed = checks.filter((c) => !c.ok);
  const now = Date.now();
  const istTime = new Date(now + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' IST';

  for (const c of checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'} [${c.ms}ms] ${c.name}: ${c.ok ? c.detail : c.error}`);
  }

  const prev = loadState();
  const failKey = failed.map((c) => c.name).sort().join('|');
  const next = { ...prev };

  const lines = [
    `Time: ${istTime}`,
    '',
    ...checks.map((c) => `${c.ok ? '[OK]' : '[DOWN]'} ${c.name} (${c.ms}ms) -> ${c.ok ? c.detail : c.error}`),
    '',
    'Dashboards:',
    `- Storefront: ${STOREFRONT_URL}/`,
    `- Admin: ${ADMIN_URL}/`,
    `- Ayini: ${AYINI_URL}/#/overview`,
    `- Relay Health: ${RELAY_URL}/health`,
    `- Platform Ready: ${PLATFORM_URL}/v1/ready`
  ];

  let emailSubject = '';
  if (failed.length > 0) {
    const isNewOutage = prev.status !== 'DOWN' || prev.lastFailKey !== failKey;
    const isReminderDue = now - (prev.lastAlertAt || 0) >= 60 * 60 * 1000;
    if (isNewOutage || isReminderDue) {
      const tag = isNewOutage ? 'ALERT' : 'REMINDER';
      const names = failed.map((c) => c.name.split(' (')[0]).join(', ');
      emailSubject = `[${tag}] OG Box — ${names} ${isNewOutage ? 'DOWN' : 'STILL DOWN'}`;
      next.lastAlertAt = now;
    }
    next.status = 'DOWN';
    next.since = prev.status === 'DOWN' ? prev.since : now;
    next.lastFailKey = failKey;
  } else if (prev.status === 'DOWN') {
    const mins = Math.max(1, Math.round((now - (prev.since || now)) / 60000));
    emailSubject = `[RESOLVED] OG Box — All systems RECOVERED (downtime ~${mins}m)`;
    next.status = 'UP';
    next.since = null;
    next.lastAlertAt = 0;
    next.lastFailKey = '';
  }

  if (!DRY_RUN) {
    saveState(next);
    if (emailSubject) {
      try {
        const via = await sendAlertEmail({ subject: emailSubject, text: lines.join('\n') });
        console.log(`Notification sent: "${emailSubject}" via ${via}`);
      } catch (e) {
        console.error(`Failed to send notification: ${e.message}`);
      }
    }
  } else if (emailSubject) {
    console.log(`[DRY RUN] Would send email: "${emailSubject}"`);
  }

  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
